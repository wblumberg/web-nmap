"""Render systemd units and inspect ingest services without starting them."""
from __future__ import annotations

import argparse
import getpass
import grp
import json
import os
from pathlib import Path
import pwd
import re
import shlex
import shutil
import subprocess
import sys

from backend.paths import PROJECT_ROOT
from .configuration import expand, load_configuration

_NAME = re.compile(r'^[a-z][a-z0-9_-]*$')


def profile(name, env):
    if not _NAME.fullmatch(name):
        raise ValueError('Invalid pipeline name')
    return load_configuration('services', env)['profiles'][name]


def service_name(name, env):
    if name == 'retention':
        return 'webnmap-retention.service'
    spec = profile(name, env)
    if spec['kind'] == 'handoff':
        raise ValueError(f'{name} is an LDM stdin handoff; manage its consumer instead')
    prefix = 'stream' if spec['kind'] == 'stream' else 'ingest'
    return f'webnmap-{prefix}@{name}.service'


def _unit_quote(value):
    # Unit specifiers and ExecStart environment expansion are different from shell quoting.
    if '\n' in value or '\r' in value:
        raise ValueError('Unit arguments cannot contain newlines')
    return '"' + value.replace('\\','\\\\').replace('"','\\"').replace('%','%%').replace('$','$$') + '"'


def render(output, env, user=None):
    from .cli import interpreter
    config = load_configuration('services', env)
    account = pwd.getpwnam(user or getpass.getuser())
    if account.pw_uid == 0:
        raise ValueError('Choose a non-root ingest account using --user')
    group = grp.getgrgid(account.pw_gid).gr_name
    python = interpreter('backend', env)
    directory = Path(output).expanduser().resolve()
    directory.mkdir(parents=True, exist_ok=True)
    # WorkingDirectory takes one path, rather than an ExecStart argument list;
    # quotes would become part of the path on systemd 252.
    workdir = str(PROJECT_ROOT).replace('%','%%')
    if '\n' in workdir or '\r' in workdir:
        raise ValueError('Checkout path cannot contain newlines')
    command = f'{_unit_quote(python)} -u -m backend.ingest_pipelines.service_runner'
    common = (f'User={account.pw_name}\nGroup={group}\nWorkingDirectory={workdir}\n'
              'Environment=PYTHONUNBUFFERED=1\nStandardOutput=journal\nStandardError=journal\n'
              'SyslogIdentifier=webnmap-%i\nUMask=0027\nNoNewPrivileges=true\n'
              'KillMode=control-group\nTimeoutStopSec=90s\nNice=5\n')
    # Keep the home checkout and /data visible: both paths contain required inputs.
    units = {}
    for kind, prefix in [('batch','ingest'),('stream','stream')]:
        lines = ('[Unit]\nDescription=WebNMAP '+kind+' ingest (%i)\n'
                 'Wants=network-online.target\nAfter=network-online.target\n'
                 + ('StartLimitIntervalSec=0\n' if kind == 'batch' else 'StartLimitIntervalSec=15min\nStartLimitBurst=5\n')
                 + '\n[Service]\n')
        if kind == 'batch':
            lines += 'Type=oneshot\nTimeoutStartSec=6h\n'
        else:
            lines += 'Type=simple\nRestart=on-failure\nRestartSec=30s\n'
        lines += common + f'ExecStart={command} %i --kind {kind}\n'
        if kind == 'stream':
            lines += '\n[Install]\nWantedBy=multi-user.target\n'
        units[f'webnmap-{prefix}@.service'] = lines
    scheduled = []
    for name, spec in config['profiles'].items():
        if not _NAME.fullmatch(name) or spec['pipeline'] != name:
            raise ValueError(f'Invalid service profile: {name}')
        if spec.get('interval') and spec['kind'] == 'batch':
            interval = spec['interval']
            if not re.fullmatch(r'\d+(s|min|h|d)', interval):
                raise ValueError(f'{name}: interval must be e.g. 1min or 1h')
            units[f'webnmap-{name}.timer'] = (
                f'[Unit]\nDescription=Schedule WebNMAP {name} ingest\n\n[Timer]\n'
                f'OnBootSec=2min\nOnUnitInactiveSec={interval}\nRandomizedDelaySec=10s\n'
                f'AccuracySec=1s\nUnit=webnmap-ingest@{name}.service\n\n[Install]\nWantedBy=timers.target\n')
            scheduled.append(name)
    units['webnmap-retention.service'] = (
        '[Unit]\nDescription=Apply explicitly enabled WebNMAP retention policies\n\n[Service]\n'
        'Type=oneshot\nTimeoutStartSec=2h\n' + common.replace('webnmap-%i','webnmap-retention') +
        f'ExecStart={command} --cleanup-all\n')
    interval = config.get('cleanup_interval','1h')
    if not re.fullmatch(r'\d+(s|min|h|d)', interval):
        raise ValueError('Invalid cleanup interval')
    units['webnmap-retention.timer'] = (
        '[Unit]\nDescription=Schedule WebNMAP retention checks\n\n[Timer]\nOnBootSec=10min\n'
        f'OnUnitInactiveSec={interval}\nRandomizedDelaySec=30s\nUnit=webnmap-retention.service\n\n'
        '[Install]\nWantedBy=timers.target\n')
    for name, content in units.items():
        (directory/name).write_text(content)
    inventory = {'root':str(PROJECT_ROOT), 'user':account.pw_name, 'units':sorted(units),
                 'scheduled_pipelines':scheduled,
                 'stream_pipelines':[name for name,spec in config['profiles'].items() if spec['kind']=='stream']}
    (directory/'manifest.json').write_text(json.dumps(inventory,indent=2)+'\n')
    print(f'Rendered {len(units)} unit files in {directory}; nothing installed or started.')
    return inventory


def system_status(name, env):
    unit = service_name(name, env)
    command = ['systemctl','show',unit,
        '--property=LoadState,ActiveState,SubState,Result,ExecMainStatus,NRestarts,ExecMainStartTimestamp,ExecMainExitTimestamp']
    result = subprocess.run(command, capture_output=True, text=True)
    properties = dict(line.split('=',1) for line in result.stdout.splitlines() if '=' in line)
    timer = f'webnmap-{name}.timer'
    spec = {'interval': True} if name == 'retention' else profile(name, env)
    if spec.get('interval'):
        response = subprocess.run(['systemctl','show',timer,
            '--property=LoadState,ActiveState,LastTriggerUSec,NextElapseUSecMonotonic'],capture_output=True,text=True)
        timer_state = dict(line.split('=',1) for line in response.stdout.splitlines() if '=' in line)
    else:
        timer_state = None
    return {'pipeline':name,'unit':unit,'service':properties,'timer':timer_state,
            'error':result.stderr.strip() if result.returncode and not properties else None}


def doctor(name, env):
    from .cli import catalog, interpreter
    from .service_runner import configured_arguments
    checks = []
    def add(label, success, detail):
        checks.append({'check':label,'ok':bool(success),'detail':detail})
    spec = profile(name, env)
    if spec['kind'] == 'handoff':
        add('service profile',False,spec.get('note','LDM stdin handoff'))
        return checks
    try:
        _, arguments = configured_arguments(name, env)
        add('profile configuration',True,'Arguments and required environment values are configured (values redacted)')
    except (ValueError, OSError, KeyError) as exc:
        add('profile configuration',False,str(exc))
    try:
        python = interpreter(catalog()[name]['runtime'], env)
        found = shutil.which(python) or (str(Path(python)) if Path(python).is_file() else None)
        add('Python runtime',found is not None and os.access(found,os.X_OK),str(python))
        if found and spec.get('required_modules'):
            code = ('import importlib.util,json; names=' + repr(spec['required_modules']) +
                    '; print(json.dumps({name:importlib.util.find_spec(name) is not None for name in names}))')
            result = subprocess.run([found,'-c',code],cwd=PROJECT_ROOT,capture_output=True,text=True,timeout=30)
            modules = json.loads(result.stdout) if result.returncode==0 else {}
            missing = [key for key in spec['required_modules'] if not modules.get(key)]
            add('runtime dependencies',not missing,'Missing: '+', '.join(missing) if missing else 'Required modules found')
    except (OSError,ValueError,KeyError,subprocess.TimeoutExpired) as exc:
        add('Python runtime',False,str(exc))
    for value in spec.get('executables',[]):
        try:
            executable = shlex.split(expand(value,env))[0]
            path = shutil.which(executable)
            add('upstream executable',path is not None,executable)
        except (ValueError,IndexError) as exc:
            add('upstream executable',False,str(exc))
    state = Path(env.get('WEBNMAP_STATE_ROOT','/data/store/state'))
    ancestor = state
    while not ancestor.exists() and ancestor != ancestor.parent:
        ancestor = ancestor.parent
    add('run-state permissions',os.access(ancestor,os.W_OK|os.X_OK),str(state))
    try:
        retention = load_configuration('retention',env)['pipelines'].get(name,{})
        enabled = [target for target,policy in retention.items() if policy.get('enabled')]
        add('retention policy',True,'Enabled: '+', '.join(enabled) if enabled else 'Disabled; no automatic deletion')
    except (OSError, ValueError) as exc:
        add('retention policy',False,str(exc))
    status = system_status(name, env)
    add('systemd unit installed',status['service'].get('LoadState')=='loaded',status['unit'])
    return checks


def main(argv=None):
    from .cli import environment
    parser = argparse.ArgumentParser(prog='webnmap services')
    commands = parser.add_subparsers(dest='action',required=True)
    commands.add_parser('list')
    render_parser = commands.add_parser('render')
    render_parser.add_argument('--output',type=Path,default=PROJECT_ROOT/'deploy/systemd/generated')
    render_parser.add_argument('--user')
    status_parser = commands.add_parser('status')
    status_parser.add_argument('pipeline',nargs='?')
    status_parser.add_argument('--json',action='store_true')
    doctor_parser = commands.add_parser('doctor')
    doctor_parser.add_argument('pipeline')
    doctor_parser.add_argument('--json',action='store_true')
    logs = commands.add_parser('logs')
    logs.add_argument('pipeline')
    logs.add_argument('--lines',type=int,default=100)
    logs.add_argument('--since',default='today')
    logs.add_argument('--follow',action='store_true')
    args = parser.parse_args(argv)
    try:
        env = environment()
        config = load_configuration('services', env)
        if args.action=='render':
            render(args.output,env,args.user)
            return 0
        if args.action=='list':
            for name,spec in config['profiles'].items():
                print(f"{name:<20} {spec['kind']:<9} {spec.get('interval','manual / continuous')}")
            return 0
        if args.action=='logs':
            if args.lines < 1:
                raise ValueError('--lines must be positive')
            command = ['journalctl','-u',service_name(args.pipeline,env),'--no-pager',
                       '-n',str(args.lines),'--since',args.since]
            if args.follow:command.append('-f')
            return subprocess.call(command)
        if args.action=='doctor':
            checks = doctor(args.pipeline, env)
            if args.json:print(json.dumps(checks,indent=2))
            else:
                for check in checks:
                    print(f"{'OK' if check['ok'] else 'CHECK'}  {check['check']}: {check['detail']}")
            return 0 if all(check['ok'] for check in checks) else 1
        names = [args.pipeline] if args.pipeline else [name for name,spec in config['profiles'].items() if spec['kind']!='handoff']
        statuses = [system_status(name, env) for name in names]
        if args.json:print(json.dumps(statuses,indent=2))
        else:
            for status in statuses:
                service = status['service']
                print(f"{status['pipeline']:<20} {service.get('LoadState','unavailable'):<12} "
                      f"{service.get('ActiveState','?')}/{service.get('SubState','?')} "
                      f"result={service.get('Result','?')} exit={service.get('ExecMainStatus','?')} restarts={service.get('NRestarts','?')}")
        return 0
    except (OSError,KeyError,ValueError) as exc:
        parser.error(str(exc))


if __name__=='__main__':
    raise SystemExit(main())
