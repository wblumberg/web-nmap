"""Exercise the LDM wrapper with temporary config, stdin and a fake Python."""
import json
import os
from pathlib import Path
import subprocess

from backend.paths import PROJECT_ROOT


WRAPPER = PROJECT_ROOT / 'tools/launchers/run_surface_direct.sh'


def fixture(tmp_path, *, config=''):
    code = tmp_path / 'checkout'
    module = code / 'backend/ingest_pipelines/observations/surface/run.py'
    module.parent.mkdir(parents=True)
    module.write_text('# fixture\n')
    python = tmp_path / 'python'
    python.write_text('''#!/usr/bin/python3
import json,os,sys
print(json.dumps({'args':sys.argv[1:],'cwd':os.getcwd(), 'input':sys.stdin.read(),
 'dsn':os.environ.get('TIMESCALE_CONN'), 'dotenv_disabled':os.environ.get('PYTHON_DOTENV_DISABLED')}))
''')
    python.chmod(0o755)
    log = tmp_path / 'surface.log'
    envfile = tmp_path / 'surface.env'
    envfile.write_text(f'''WEBNMAP_SURFACE_CODE_ROOT='{code}'
WEBNMAP_PYTHON='{python}'
WEBNMAP_SURFACE_LOG='{log}'
XDG_CACHE_HOME='{tmp_path / 'cache'}'
''' + config)
    env = {**os.environ, 'WEBNMAP_ENV_FILE': str(envfile), 'TIMESCALE_CONN': 'inherited-wrong-database'}
    return env, log, code


def test_defaults_to_decode_only_and_passes_raw_stdin(tmp_path):
    env, log, code = fixture(tmp_path)
    result = subprocess.run(['bash', str(WRAPPER), 'metar'], env=env, input='raw bulletin\n', text=True, capture_output=True)
    assert result.returncode == 0, result.stderr
    decoded = json.loads(log.read_text())
    assert decoded['args'] == ['-u', '-m', 'backend.ingest_pipelines.observations.surface.run', 'ingest', '--type', 'metar', '--dry-run', '-']
    assert decoded['input'] == 'raw bulletin\n'
    assert decoded['cwd'] == str(code)
    assert decoded['dsn'] is None  # Never inherit a different database.
    assert decoded['dotenv_disabled'] == '1'


def test_writes_require_the_surface_files_explicit_database(tmp_path):
    env, log, _ = fixture(tmp_path, config='WEBNMAP_SURFACE_DRY_RUN=0\n')
    result = subprocess.run(['bash', str(WRAPPER), 'metar'], env=env, input='', text=True, capture_output=True)
    assert result.returncode == 78
    assert 'Set TIMESCALE_CONN explicitly' in result.stderr
    assert not log.exists()


def test_selects_marine_and_uses_private_connection_and_station_csv(tmp_path):
    stations = tmp_path / 'stations.csv'
    stations.write_text('station_id,latitude,longitude,elevation\n')
    env, log, _ = fixture(tmp_path, config=f'''WEBNMAP_SURFACE_DRY_RUN=0
TIMESCALE_CONN='explicit-test-database'
WEBNMAP_SURFACE_STATIONS='{stations}'
''')
    result = subprocess.run(['bash', str(WRAPPER), 'marine'], env=env, input='BBXX fixture', text=True, capture_output=True)
    assert result.returncode == 0, result.stderr
    decoded = json.loads(log.read_text())
    assert decoded['dsn'] == 'explicit-test-database'
    assert decoded['args'][-5:] == ['--type', 'marine', '--stations', str(stations), '-']
    assert '--dry-run' not in decoded['args']
    assert 'explicit-test-database' not in result.stdout + result.stderr


def test_can_override_write_mode_for_manual_validation(tmp_path):
    env, log, _ = fixture(tmp_path, config='WEBNMAP_SURFACE_DRY_RUN=0\n')
    result = subprocess.run(['bash', str(WRAPPER), 'metar', '--dry-run'], env=env, input='sample', text=True, capture_output=True)
    assert result.returncode == 0, result.stderr
    assert '--dry-run' in json.loads(log.read_text())['args']


def test_rejects_invalid_report_selector_without_loading_config(tmp_path):
    result = subprocess.run(['bash', str(WRAPPER), 'unknown'], env={**os.environ, 'WEBNMAP_ENV_FILE': str(tmp_path/'absent')}, text=True, capture_output=True)
    assert result.returncode == 64
    assert 'Usage:' in result.stderr
