"""Unit rendering and operations never install or start systemd services."""
from backend.configuration_io import load_document
import argparse
import json
from pathlib import Path
import subprocess
from unittest.mock import patch

import pytest

from backend.paths import INGEST_JOBS_ROOT
from backend.ingest_pipelines import cli, services, service_runner
from backend.ingest_pipelines.configuration import load_configuration


def test_profiles_cover_registry_and_native_contracts():
    profiles = load_configuration('services',{})['profiles']
    assert set(profiles) == set(cli.catalog())
    assert profiles['surface']['arguments'][:2] == ['drain','--spool']
    assert profiles['mrms']['kind'] == 'stream' and '--watch' in profiles['mrms']['arguments']
    assert profiles['goes']['kind'] == 'batch'
    assert profiles['lightning-spool']['kind'] == 'handoff'
    assert not any(spec.get('cleanup_after') for spec in profiles.values())


def test_rendered_units_have_runtime_identity_logging_and_schedules(tmp_path):
    with patch.object(services.subprocess,'run') as command:
        inventory = services.render(tmp_path,{'WEBNMAP_BACKEND_PYTHON':'/usr/bin/python3'},user='gblumberg')
    command.assert_not_called()
    batch = (tmp_path/'webnmap-ingest@.service').read_text()
    stream = (tmp_path/'webnmap-stream@.service').read_text()
    retention = (tmp_path/'webnmap-retention.service').read_text()
    for unit in (batch, stream, retention):
        assert ' -m backend.ingest_pipelines.service_runner' in unit
    assert 'User=gblumberg' in batch and 'StandardOutput=journal' in batch
    assert 'Type=oneshot' in batch and 'TimeoutStartSec=6h' in batch
    assert 'StartLimitIntervalSec=0' in batch
    assert 'StartLimitBurst=5' not in batch
    assert 'StartLimitIntervalSec=15min' in stream and 'StartLimitBurst=5' in stream
    assert 'Restart=on-failure' in stream and 'KillMode=control-group' in stream
    assert '--kind stream' in stream and '--kind batch' in batch
    assert 'Unit=webnmap-ingest@hrrr.service' in (tmp_path/'webnmap-hrrr.timer').read_text()
    assert 'OnUnitInactiveSec=15min' in (tmp_path/'webnmap-hrrr.timer').read_text()
    assert '--cleanup-all' in (tmp_path/'webnmap-retention.service').read_text()
    assert set(inventory['stream_pipelines']) == {'mrms','aircraft'}
    assert not (tmp_path/'webnmap-grib.timer').exists()


def test_service_validation_reports_required_keys_without_secret_values():
    with pytest.raises(ValueError,match='ASCAT_FTP_PASSWORD') as error:
        service_runner.configured_arguments('ascat',{'TIMESCALE_CONN':'private-dsn','ASCAT_FTP_USERNAME':'private-user'})
    assert 'private' not in str(error.value)
    with pytest.raises(ValueError,match='native arguments'):
        service_runner.configured_arguments('grib',{})
    with pytest.raises(ValueError,match='input path'):
        service_runner.configured_arguments('goes',{'WEBNMAP_GOES_INPUT_ROOT':'/missing-webnmap-test-input'})


def test_service_adds_imagery_age_filter_only_when_enabled(tmp_path):
    data = load_document(INGEST_JOBS_ROOT/'retention_policies.yaml')
    policy = data['pipelines']['goes']['processed']
    policy.update(enabled=True,max_age='2d')
    config = tmp_path/'retention.json'
    config.write_text(json.dumps(data))
    env = {'WEBNMAP_GOES_INPUT_ROOT':str(tmp_path),'WEBNMAP_RETENTION_FILE':str(config)}
    _, arguments = service_runner.configured_arguments('goes',env)
    assert arguments[-2:] == ['--max-age-hours','48.0']
    policy['enabled'] = False
    config.write_text(json.dumps(data))
    assert '--max-age-hours' not in service_runner.configured_arguments('goes',env)[1]


def test_status_and_logs_use_canonical_units_without_shell():
    result = subprocess.CompletedProcess([],0,'LoadState=loaded\nActiveState=inactive\nResult=success\n','')
    with patch.object(services.subprocess,'run',return_value=result) as run:
        value = services.system_status('hrrr',{})
    assert value['unit'] == 'webnmap-ingest@hrrr.service'
    assert value['timer']['LoadState'] == 'loaded'
    assert run.call_args_list[1].args[0][2] == 'webnmap-hrrr.timer'
    with patch.object(cli,'environment',return_value={}), patch.object(services.subprocess,'call',return_value=0) as call:
        assert services.main(['logs','retention','--lines','20']) == 0
    assert call.call_args.args[0][:3] == ['journalctl','-u','webnmap-retention.service']


@pytest.mark.parametrize('code,dry,expected',[(0,False,True),(0,True,False),(1,False,None)])
def test_post_run_cleanup_only_after_success_and_respects_dry_run(tmp_path,code,dry,expected):
    args = argparse.Namespace(plan=False,preview=True,dry_run=dry,cleanup=True,cleanup_target='all')
    env = {'WEBNMAP_STATE_ROOT':str(tmp_path)}
    report = {'pipeline':'hrrr','apply':not dry,'targets':[]}
    with patch.object(cli,'environment',return_value=env), patch.object(cli,'_run_job',return_value=code), \
         patch('backend.ingest_pipelines.retention.cleanup',return_value=report) as clean:
        assert cli.run_job({'id':'hrrr'},args,['--output-root','/custom/archive']) == code
    if expected is None:
        clean.assert_not_called()
    else:
        assert clean.call_args.kwargs['apply'] is expected
        assert clean.call_args.kwargs['root'] == '/custom/archive'
        assert clean.call_args.kwargs['preview'] is True
