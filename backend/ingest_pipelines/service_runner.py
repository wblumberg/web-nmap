"""Systemd entry point: validate a named profile, then invoke the normal CLI."""
from __future__ import annotations

import argparse
from pathlib import Path
import sys

from .configuration import expand, load_configuration


def configured_arguments(name, env):
    config = load_configuration('services', env)
    profile = config['profiles'][name]
    if profile['pipeline'] != name or profile['kind'] == 'handoff':
        raise ValueError('This is an LDM stdin handoff, not a scheduled ingest worker')
    for key in profile.get('required_env', []):
        if not env.get(key):
            raise ValueError(f'{name}: set {key} in the project .env')
    if profile.get('manual_arguments') and not profile['arguments']:
        raise ValueError(f'{name}: configure native arguments in settings/ingest_jobs/service_profiles.local.yaml')
    arguments = [expand(value, env) for value in profile['arguments']]
    for value in profile.get('input_paths', []) + profile.get('required_paths', []):
        path = Path(expand(value, env)).expanduser()
        if not path.exists():
            raise ValueError(f'{name}: input path does not exist: {path}')
    # Avoid recreating imagery already expired by a configured retention policy.
    policy = load_configuration('retention', env)['pipelines'].get(name, {}).get('processed', {})
    if name in ('goes', 'mrms') and policy.get('enabled'):
        from .retention import duration
        hours = duration(policy['max_age']).total_seconds() / 3600
        if '--max-age-hours' not in arguments:
            arguments += ['--max-age-hours', str(hours)]
    if profile.get('cleanup_after'):
        arguments.append('--cleanup')
    return profile, arguments


def cleanup_all(env):
    from .retention import cleanup, print_report
    policies = load_configuration('retention', env)['pipelines']
    enabled = [name for name, targets in policies.items() if any(value.get('enabled') for value in targets.values())]
    if not enabled:
        print('Retention disabled for every pipeline; no data deleted.', flush=True)
        return 0
    failures = 0
    for name in enabled:
        try:
            report = cleanup(name, env, apply=True, target='all')
            print_report(report)
            failures += any(target['errors'] for target in report['targets'])
        except (OSError, ValueError, KeyError) as exc:
            print(f'cleanup {name} failed: {exc}', file=sys.stderr, flush=True)
            failures += 1
    return 1 if failures else 0


def main(argv=None):
    from . import cli
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pipeline', nargs='?')
    parser.add_argument('--kind', choices=('batch', 'stream'))
    parser.add_argument('--cleanup-all', action='store_true')
    args = parser.parse_args(argv)
    try:
        env = cli.environment()
        if args.cleanup_all:
            return cleanup_all(env)
        if not args.pipeline:
            parser.error('Specify a pipeline')
        profile, arguments = configured_arguments(args.pipeline, env)
        if args.kind and profile['kind'] != args.kind:
            raise ValueError(f'{args.pipeline}: use the {profile["kind"]} service template')
        print(f'pipeline service start: {args.pipeline}; mode={profile["kind"]}', flush=True)
        return cli.main(['ingest', 'run', args.pipeline, *arguments])
    except (OSError, ValueError, KeyError) as exc:
        print(f'pipeline service configuration error: {exc}', file=sys.stderr, flush=True)
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
