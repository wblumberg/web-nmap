"""Pipeline discoverability, runtime isolation, forwarding and durable status."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

from backend.paths import PROJECT_ROOT
from backend.ingest_pipelines import cli


def options(**extra):
    return argparse.Namespace(plan=False,preview=False,dry_run=False,**extra)


def test_catalog_has_existing_canonical_implementations_and_lightweight_discovery():
    for job in cli.catalog().values():
        assert (PROJECT_ROOT/(job['module'].replace('.','/')+'.py')).is_file(),job['id']
        assert job['input'] and job['output'] and job['provider'] and job['mode']
        assert (PROJECT_ROOT/job['guide']).exists()
    code = ('import sys; from backend.ingest_pipelines.cli import main; '
            'main(["ingest", "list", "--json"]); '
            'assert not {"numpy", "xarray", "sqlalchemy", "netCDF4"}.intersection(sys.modules)')
    result=subprocess.run([sys.executable,'-c',code],
                          cwd=PROJECT_ROOT,capture_output=True,text=True)
    assert result.returncode==0,result.stderr
    assert {'hrrr','rrfs','surface','lightning','mrms','goes'} <= {j['id'] for j in json.loads(result.stdout)}


def test_native_subcommand_precedes_dry_run_and_environment_selects_runtime():
    args=options();args.dry_run=True
    command=cli.build_command(cli.catalog()['surface'],args,['--','drain','/tmp/spool'],{'WEBNMAP_BACKEND_PYTHON':'/chosen/python'})
    assert command==['/chosen/python','-m','backend.ingest_pipelines.observations.surface.run','drain','/tmp/spool','--dry-run']
    args=options();args.preview=True
    assert cli.build_command(cli.catalog()['hrrr'],args,[],{'WEBNMAP_DYNAMICAL_PYTHON':'/processor/python'})[:3]==['/processor/python','-m','backend.ingest_pipelines.forecasts.dynamical.run']


def test_active_conda_backend_environment_and_explicit_override(tmp_path):
    python = tmp_path / 'bin/python'
    python.parent.mkdir()
    python.symlink_to(sys.executable)
    env = {'CONDA_PREFIX': str(tmp_path)}
    assert cli.interpreter('backend', env) == str(python)
    env['WEBNMAP_BACKEND_PYTHON'] = '/explicit/conda/bin/python'
    assert cli.interpreter('backend', env) == '/explicit/conda/bin/python'
    env['WEBNMAP_DYNAMICAL_PYTHON'] = '/processor/conda/bin/python'
    assert cli.interpreter('dynamical', env) == '/processor/conda/bin/python'
    env['WEBNMAP_MODEL_INGEST_PYTHON'] = '/models/conda/bin/python'
    assert cli.interpreter('dynamical', env) == '/models/conda/bin/python'


def test_plan_writes_no_status_and_run_records_exit_code(tmp_path,capsys):
    job={'id':'test','runtime':'backend','module':'json.tool','arguments':['--help']}
    env={'WEBNMAP_STATE_ROOT':str(tmp_path),'WEBNMAP_BACKEND_PYTHON':sys.executable}
    args=options();args.plan=True
    with patch.object(cli,'environment',return_value=env):assert cli.run_job(job,args,[])==0
    assert not list(tmp_path.iterdir())
    args.plan=False
    with patch.object(cli,'environment',return_value=env):assert cli.run_job(job,args,[])==0
    state=json.loads((tmp_path/'pipelines/test.json').read_text())
    assert state['state']=='completed' and state['exit_code']==0
    assert state['elapsed_seconds'] >= 0
    assert 'command' not in state and 'environment' not in state


def test_database_inspection_help_works_from_another_directory_without_database(tmp_path):
    import os
    env = {**os.environ, 'WEBNMAP_BACKEND_PYTHON': sys.executable,
           'TIMESCALE_CONN': 'postgresql+asyncpg://test:test@127.0.0.1:1/test'}
    result = subprocess.run([str(PROJECT_ROOT/'webnmap'), 'db', 'inspect', '--help'],
                            cwd=tmp_path, env=env, capture_output=True, text=True,
                            timeout=15)
    assert result.returncode == 0, result.stderr
    assert 'tables' in result.stdout and 'timeseries' in result.stdout


def test_repository_launcher_discovers_ingests_from_another_directory(tmp_path):
    import os
    env = {**os.environ, 'WEBNMAP_BACKEND_PYTHON': sys.executable}
    result = subprocess.run([str(PROJECT_ROOT/'webnmap'), 'ingest', 'list', '--json'],
                            cwd=tmp_path, env=env, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    jobs = {job['id']: job for job in json.loads(result.stdout)}
    assert jobs['surface']['module'] == 'backend.ingest_pipelines.observations.surface.run'
    assert jobs['mrms']['module'] == 'backend.ingest_pipelines.imagery.mrms.run'


def test_legacy_shell_launchers_find_checkout_from_another_directory(tmp_path):
    import os
    env={**os.environ,'WEBNMAP_DYNAMICAL_PYTHON':'/bin/echo','WEBNMAP_MRMS_PYTHON':'/bin/echo'}
    result=subprocess.run([str(PROJECT_ROOT/'tools/launchers/run_dynamical_products.sh'),'hrrr18','--preview'],
                          cwd=tmp_path,env=env,capture_output=True,text=True)
    assert result.returncode==0,result.stderr
    assert str(PROJECT_ROOT/'settings/field_recipes/dynamical_org/previews/full_suites/hrrr18_conus.yaml') in result.stdout
    result=subprocess.run([str(PROJECT_ROOT/'tools/launchers/run_mrms_ingest.sh'),'--help'],
                          cwd=tmp_path,env=env,capture_output=True,text=True)
    assert result.returncode==0,result.stderr
    assert 'backend.ingest_pipelines.imagery.mrms.run' in result.stdout


def test_model_launchers_prefer_generic_override_to_legacy_override(tmp_path):
    import os
    env = {**os.environ, 'WEBNMAP_MODEL_INGEST_PYTHON': '/bin/echo',
           'WEBNMAP_DYNAMICAL_PYTHON': '/missing/legacy/python'}
    for launcher, model in [('run_dynamical_products.sh', 'hrrr18'),
                            ('run_dynamical_previews.sh', 'gefs050')]:
        result = subprocess.run([str(PROJECT_ROOT/'tools/launchers'/launcher), model],
                                cwd=tmp_path, env=env, capture_output=True, text=True,
                                timeout=15)
        assert result.returncode == 0, result.stderr
        assert 'backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts' in result.stdout
