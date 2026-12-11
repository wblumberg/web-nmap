"""Delivery contracts, deployment isolation, overlap and child cleanup."""
from backend.configuration_io import load_document
import argparse
import base64
import fcntl
import json
import os
from pathlib import Path
import signal
import struct
import subprocess
import sys
import time

import pytest

from backend.paths import PROJECT_ROOT
from backend.ingest_pipelines.ldm import prepare


def arguments(profile, **changes):
    return argparse.Namespace(**dict(dict(profile=profile, file=None, plan=False,
        dry_run=False, execute=False), **changes))


@pytest.mark.parametrize('profile,pipeline,ending', [
    ('surface-metar', 'surface', ['ingest', '--type', 'metar', '-', '--dry-run']),
    ('surface-marine', 'surface', ['ingest', '--type', 'marine', '-', '--dry-run']),
    ('lightning-file', 'lightning', ['INPUT', '--dry-run']),
    ('vad', 'vad', ['--files', 'INPUT', '--dry-run']),
    ('goes', 'goes', ['INPUT', '--output-root', '/isolated', '--min-age-seconds', '0']),
    ('mrms', 'mrms', ['INPUT', '--output-root', '/isolated']),
    ('lightning-spool', 'lightning-spool', ['--spool', '/spool', '--group-readable']),
])
def test_profiles_reuse_registered_decoders(tmp_path, profile, pipeline, ending):
    source = tmp_path / 'file with spaces'
    source.write_bytes(b'test')
    file = source if 'INPUT' in ending else None
    _, job, _, command, _ = prepare(arguments(profile, file=file, plan=True), [],
        {'WEBNMAP_BACKEND_PYTHON': '/chosen/python', 'WEBNMAP_DATA_ROOT': '/isolated',
         'WEBNMAP_LIGHTNING_SPOOL': '/spool'})
    assert job['id'] == pipeline
    assert command[:4] == ['/chosen/python', '-u', '-m', job['module']]
    assert command[4:] == [str(source) if value == 'INPUT' else value for value in ending]


def test_input_and_write_guards(tmp_path):
    with pytest.raises(ValueError, match='requires --file'):
        prepare(arguments('vad'), [], {})
    with pytest.raises(ValueError, match='reads stdin'):
        prepare(arguments('surface-metar', file=tmp_path), [], {})
    with pytest.raises(ValueError, match='TIMESCALE_CONN explicitly'):
        prepare(arguments('surface-metar', execute=True), [], {})
    with pytest.raises(ValueError, match='no decoder dry-run'):
        prepare(arguments('lightning-spool'), [], {'WEBNMAP_LIGHTNING_SPOOL': '/spool'})
    # Explicit dry-run remains safe even in a deployment configured for writes.
    assert prepare(arguments('surface-metar', dry_run=True), [], {'WEBNMAP_LDM_DRY_RUN': '0'})[-1]


def delivery_env(tmp_path):
    env = {k: v for k, v in os.environ.items() if not k.startswith('WEBNMAP_') and k != 'TIMESCALE_CONN'}
    env.update(WEBNMAP_STATE_ROOT=str(tmp_path/'state'), WEBNMAP_LDM_LOG_ROOT=str(tmp_path/'logs'),
               XDG_CACHE_HOME=str(tmp_path/'cache'), PYTHON_DOTENV_DISABLED='1')
    return env


def command(profile, *extra):
    return [sys.executable, '-m', 'backend.ingest_pipelines', 'ldm', 'run', profile, *extra]


def fake_decoder(tmp_path, env, body=''):
    decoder = tmp_path / 'fake-python'
    decoder.write_text(f'''#!{sys.executable}
import base64,json,os,sys,time
from pathlib import Path
{body}
print(json.dumps({{'arguments':sys.argv[1:], 'input':base64.b64encode(sys.stdin.buffer.read()).decode(),
 'dotenv':os.environ.get('PYTHON_DOTENV_DISABLED'), 'dsn':os.environ.get('TIMESCALE_CONN'),
 'dry':os.environ.get('WEBNMAP_LDM_DRY_RUN'), 'registry':os.environ.get('WEBNMAP_LDM_FILE'),
 'cwd':os.getcwd()}}))
''')
    decoder.chmod(0o755)
    env['WEBNMAP_BACKEND_PYTHON'] = str(decoder)


def states(tmp_path):
    return [json.loads(p.read_text()) for p in (tmp_path/'state/ldm/status').glob('*.json')]


def wait_for_file(path, process):
    deadline = time.monotonic() + 10
    while not path.exists():
        assert process.poll() is None, process.communicate()
        assert time.monotonic() < deadline, f'No {path}'
        time.sleep(.02)


def test_raw_pipe_is_unchanged_and_status_is_bounded(tmp_path):
    env = delivery_env(tmp_path)
    env['PYTHON_DOTENV_DISABLED'] = '0'  # Runner must enforce the deployment boundary.
    fake_decoder(tmp_path, env)
    payload = b'\x01\r\r\nSAUS70\r\nraw\x00\xff\x03'
    for _ in range(2):
        result = subprocess.run(command('surface-metar'), input=payload, env=env, capture_output=True)
        assert result.returncode == 0, result.stderr
    records = [json.loads(row) for row in (tmp_path/'logs/surface-metar.log').read_text().splitlines()]
    decoded = [row for row in records if 'input' in row]
    assert len(decoded) == 2
    assert base64.b64decode(decoded[0]['input']) == payload
    assert decoded[0]['dotenv'] == '1'
    assert decoded[0]['dsn'] is None
    assert len(states(tmp_path)) == 1
    assert states(tmp_path)[0]['state'] == 'completed'
    assert states(tmp_path)[0]['mode'] == 'dry-run'


def test_surface_aliases_wait_for_the_same_slot(tmp_path):
    env = delivery_env(tmp_path)
    events = tmp_path / 'events'
    fake_decoder(tmp_path, env, f'''
with open({str(events)!r}, 'a') as stream:
 stream.write('start\\n'); stream.flush()
 time.sleep(.5)
 stream.write('end\\n')
''')
    a = subprocess.Popen(command('surface-metar'), stdin=subprocess.DEVNULL, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    wait_for_file(events, a)
    b = subprocess.Popen(command('surface-marine'), stdin=subprocess.DEVNULL, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    for process in (a, b):
        _, error = process.communicate(timeout=10)
        assert process.returncode == 0, error
    assert events.read_text().splitlines() == ['start', 'end', 'start', 'end']


@pytest.mark.parametrize('termination', ['timeout', 'signal'])
def test_timeout_and_signal_stop_decoder_and_release_slot(tmp_path, termination):
    env = delivery_env(tmp_path)
    config = load_document(PROJECT_ROOT/'settings/ingest_jobs/delivery_profiles.yaml')
    config['limits']['surface']['timeout_seconds'] = 1
    config_path = tmp_path/'profiles.json'
    config_path.write_text(json.dumps(config))
    env['WEBNMAP_LDM_FILE'] = str(config_path)
    marker = tmp_path/'child.pid'
    fake_decoder(tmp_path, env, f'''
import subprocess
child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
Path({str(marker)!r}).write_text(str(child.pid))
time.sleep(60)
''')
    process = subprocess.Popen(command('surface-metar'), stdin=subprocess.DEVNULL, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    wait_for_file(marker, process)
    if termination == 'signal':
        process.send_signal(signal.SIGTERM)
    _, error = process.communicate(timeout=15)
    assert process.returncode == (143 if termination == 'signal' else 124), error
    assert states(tmp_path)[0]['state'] == ('interrupted' if termination == 'signal' else 'timed-out')
    # The descendant may be an unreaped zombie until the container init reaps it.
    child_status = Path('/proc') / marker.read_text() / 'stat'
    assert not child_status.exists() or child_status.read_text().split()[2] == 'Z'
    fake_decoder(tmp_path, env)
    result = subprocess.run(command('surface-metar'), env=env, input=b'', capture_output=True, timeout=10)
    assert result.returncode == 0, result.stderr


def test_launcher_selects_private_environment_and_forwards_stdin(tmp_path):
    code = tmp_path/'checkout'
    module = code/'backend/ingest_pipelines/ldm.py'
    module.parent.mkdir(parents=True)
    module.write_text('# fixture')
    env = delivery_env(tmp_path)
    fake_decoder(tmp_path, env)
    envfile = tmp_path/'dev.env'
    envfile.write_text(f'''WEBNMAP_CODE_ROOT='{code}'
WEBNMAP_BACKEND_PYTHON='{env['WEBNMAP_BACKEND_PYTHON']}'
WEBNMAP_STATE_ROOT='{tmp_path / 'own-state'}'
WEBNMAP_LDM_LOG_ROOT='{tmp_path / 'own-logs'}'
''')
    env.update(WEBNMAP_LDM_CONFIG_DIR=str(tmp_path), TIMESCALE_CONN='inherited-secret',
               WEBNMAP_LDM_DRY_RUN='0', WEBNMAP_LDM_FILE='/wrong/registry')
    result = subprocess.run([str(PROJECT_ROOT/'tools/launchers/run_ldm_ingest.sh'), 'dev', 'surface-metar'],
        env=env, input=b'bulletin', capture_output=True)
    assert result.returncode == 0, result.stderr
    data = json.loads(result.stdout)
    assert data['arguments'] == ['-u', '-m', 'backend.ingest_pipelines', 'ldm', 'run', 'surface-metar']
    assert data['dsn'] is None
    assert data['dotenv'] == '1'
    assert data['dry'] == '1'
    assert data['registry'] is None
    assert data['cwd'] == str(code)
    assert base64.b64decode(data['input']) == b'bulletin'
    assert (tmp_path/'own-state/cache/matplotlib').is_dir()


def test_lightning_metadata_profile_spools_exact_payload(tmp_path):
    env = delivery_env(tmp_path)
    env['WEBNMAP_LIGHTNING_SPOOL'] = str(tmp_path/'spool')
    (tmp_path/'spool').mkdir()  # Deployment provisions the shared spool directory.
    payload = b'a lightning payload\n'
    ident, origin = b'acad.2026.11.11.20.06.txt', b'test'
    metadata = (b'x'*16 + struct.pack('=IQiII', len(payload), 0, 0, 0, 1)
                + struct.pack('=I', len(ident)) + ident + struct.pack('=I', len(origin)) + origin)
    framed = struct.pack('=I', len(metadata)+4) + metadata + payload
    result = subprocess.run(command('lightning-spool', '--execute'), env=env, input=framed, capture_output=True)
    assert result.returncode == 0, result.stderr
    files = list((tmp_path/'spool').glob('*.ready'))
    assert len(files) == 1
    assert files[0].read_bytes() == payload
    assert files[0].stat().st_mode & 0o777 == 0o640


def test_queue_timeout_returns_failure_without_starting_decoder(tmp_path):
    env = delivery_env(tmp_path)
    config = load_document(PROJECT_ROOT/'settings/ingest_jobs/delivery_profiles.yaml')
    config['limits']['surface']['queue_timeout_seconds'] = 1
    path = tmp_path/'ldm.json'
    path.write_text(json.dumps(config))
    env['WEBNMAP_LDM_FILE'] = str(path)
    fake_decoder(tmp_path, env)
    lock = tmp_path/'state/ldm/locks/surface/0.lock'
    lock.parent.mkdir(parents=True)
    with lock.open('a') as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        result = subprocess.run(command('surface-metar'), env=env, input=b'pending', capture_output=True, timeout=5)
    assert result.returncode == 124
    records = [json.loads(row) for row in (tmp_path/'logs/surface-metar.log').read_text().splitlines()]
    assert [row['state'] for row in records] == ['waiting', 'failed']
    assert records[-1]['error'] == 'TimeoutError'
    assert states(tmp_path) == []


def test_file_delivery_does_not_read_stdin_and_propagates_failure(tmp_path):
    env = delivery_env(tmp_path)
    file = tmp_path/'input.txt'
    file.write_bytes(b'archived input')
    fake_decoder(tmp_path, env, 'print(sys.stdin.buffer.read() == b"", flush=True); sys.exit(7)')
    result = subprocess.run(command('lightning-file', '--file', str(file)), env=env,
        input=b'not a second product', capture_output=True)
    assert result.returncode == 7
    assert states(tmp_path)[0]['state'] == 'failed'
    assert states(tmp_path)[0]['exit_code'] == 7
    assert '\nTrue\n' in (tmp_path/'logs/lightning-file.log').read_text()


def test_real_surface_decoder_dry_run_needs_no_database(tmp_path):
    env = delivery_env(tmp_path)
    env['WEBNMAP_SURFACE_STATIONS'] = str(tmp_path/'stations.csv')
    Path(env['WEBNMAP_SURFACE_STATIONS']).write_text('station_id,latitude,longitude,elevation\nKOUN,35.22,-97.45,357\n')
    payload = b'METAR KOUN 111155Z 18010KT 10SM FEW020 20/10 A2992='
    result = subprocess.run(command('surface-metar', '--', '--received', '2026-11-11T12:00:00Z'),
        env=env, input=payload, capture_output=True, timeout=20)
    assert result.returncode == 0, result.stderr + (tmp_path/'logs/surface-metar.log').read_bytes()
    assert states(tmp_path)[0]['state'] == 'completed'


def test_list_requires_no_decoder_dependencies():
    code = ('import sys; from backend.ingest_pipelines.cli import main; '
            'main(["ldm", "list"]); '
            'assert not {"numpy", "xarray", "sqlalchemy", "netCDF4"}.intersection(sys.modules)')
    result = subprocess.run([sys.executable, '-c', code],
        capture_output=True, text=True, cwd=PROJECT_ROOT)
    assert result.returncode == 0, result.stderr
    assert 'surface-metar' in json.loads(result.stdout)
