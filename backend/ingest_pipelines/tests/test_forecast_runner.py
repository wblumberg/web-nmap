"""Model-oriented jobs keep distinct cycles and skip redundant short HRRR work."""
from pathlib import Path
import json
from unittest.mock import patch
import xarray as xr
import numpy as np
import pytest

from backend.ingest_pipelines.forecasts.dynamical import run as runner
from backend.ingest_pipelines.forecasts.dynamical.feed import latest_run, parse_cycle


def test_latest_hrrr_skips_short_when_extended_cycle_matches():
    with patch.object(runner,'run',return_value=Path('/output/2026111318.zarr')) as run, \
         patch.object(runner,'latest_cycle',return_value='2026-11-13T18:00:00Z'):
        runner.main(['--model','hrrr','--preview'])
    assert run.call_count==1
    assert run.call_args.args[0]['source_id']=='DYNAMICAL_HRRR48'


def test_newer_short_hrrr_cycle_is_published_separately():
    with patch.object(runner,'run',side_effect=[Path('/output/2026111318.zarr'),Path('/output/2026111319.zarr')]) as run, \
         patch.object(runner,'latest_cycle',return_value='2026-11-13T19:00:00Z'):
        runner.main(['--model','hrrr','--preview'])
    assert [call.args[0]['source_id'] for call in run.call_args_list]==['DYNAMICAL_HRRR48','DYNAMICAL_HRRR18']


def test_explicit_short_only_cycle_does_not_request_missing_extended_cycle():
    remote=xr.Dataset(coords={'init_time':np.array(['2026-11-13T18'],dtype='datetime64[ns]')})
    short=xr.Dataset(coords={'init_time':np.array(['2026-11-13T19'],dtype='datetime64[ns]')})
    with patch.object(runner,'open_remote',side_effect=[remote,short]), \
         patch.object(runner,'run',return_value=Path('/output/2026111319.zarr')) as run:
        runner.main(['--model','hrrr','--preview','--cycle','2026-11-13T19:00:00Z'])
    assert run.call_count==1 and run.call_args.args[0]['source_id']=='DYNAMICAL_HRRR18'


def test_rrfs_explicit_cycle_selects_one_native_feed():
    for hour, source, leads in [
        (0, 'DYNAMICAL_RRFS84', [0, 1, 2]),
        (3, 'DYNAMICAL_RRFS18', [0, 1, 2]),
        (4, 'DYNAMICAL_RRFS_SUBHOURLY', [.25, .5, .75, 1]),
        (18, 'DYNAMICAL_RRFS84', [0, 1, 2]),
        (21, 'DYNAMICAL_RRFS18', [0, 1, 2]),
    ]:
        with patch.object(runner, 'run', return_value=Path('/output/cycle.zarr')) as process:
            runner.main(['--model', 'rrfs', '--preview', '--cycle', f'2026-11-13T{hour:02}:00:00Z'])
        assert process.call_count == 1
        assert process.call_args.args[0]['source_id'] == source
        assert process.call_args.args[0]['lead_hours'] == leads


def test_ifs_ensemble_explicit_cycle_selects_matching_forecast_horizon():
    for hour, horizon in [(0, 15), (6, 6), (12, 15), (18, 6)]:
        with patch.object(runner, 'run', return_value=Path('/output/cycle.zarr')) as process:
            runner.main(['--model', 'ifs_ens', '--preview', '--cycle', f'2026-11-13T{hour:02}:00:00Z'])
        assert process.call_count == 1
        config = process.call_args.args[0]
        assert config['source_id'] == 'DYNAMICAL_IFS_ENS'
        assert config['dataset_id'] == f'ecmwf-ifs-ens-forecast-{horizon}-day-0-25-degree-virtual'


def test_latest_rrfs_uses_feed_status_and_excludes_other_feeds_for_cycle():
    feed = {'products': {
        'noaa-rrfs-forecast-84-hour-virtual': {'runs': [
            {'init_time':'2026-11-13T18:00:00Z', 'status':'in_flight', 'leads_available':10, 'leads_expected':170}]},
        'noaa-rrfs-forecast-18-hour-virtual': {'runs': [
            {'init_time':'2026-11-13T18:00:00Z', 'status':'complete', 'leads_available':38, 'leads_expected':38}]},
        'noaa-rrfs-forecast-sub-hourly-virtual': {'runs': [
            {'init_time':'2026-11-13T19:00:00Z', 'status':'pending', 'leads_available':0, 'leads_expected':18}]},
    }}
    with patch.object(runner, 'fetch_feed', return_value=feed), \
         patch.object(runner, 'run', return_value=Path('/output/cycle.zarr')) as process:
        runner.main(['--model', 'rrfs', '--preview'])
    assert process.call_count == 1
    assert process.call_args.args[0]['source_id'] == 'DYNAMICAL_RRFS84'
    assert process.call_args.args[0]['cycle'] == '2026-11-13T18:00:00+00:00'


def test_ifs_feed_chooses_latest_started_cycle_not_pending():
    feed = {'products': {
        'external-ecmwf-ifs-ens-long-aws': {'runs': [
            {'init_time':'2026-11-13T12:00:00Z', 'status':'complete', 'leads_available':340, 'leads_expected':340}]},
        'external-ecmwf-ifs-ens-short-aws': {'runs': [
            {'init_time':'2026-11-13T18:00:00Z', 'status':'pending', 'leads_available':0, 'leads_expected':196},
            {'init_time':'2026-11-13T06:00:00Z', 'status':'complete', 'leads_available':196, 'leads_expected':196}]},
    }}
    cycle, kind, _ = latest_run('ifs_ens', feed)
    assert cycle.hour == 12 and kind == 'long'
    feed['products']['external-ecmwf-ifs-ens-short-aws']['runs'][0].update(
        status='in_flight', leads_available=4)
    with patch.object(runner, 'fetch_feed', return_value=feed), \
         patch.object(runner, 'run', return_value=Path('/output/cycle.zarr')) as process:
        runner.main(['--model', 'ifs_ens', '--preview'])
    assert process.call_args.args[0]['dataset_id'] == runner.IFS_DATASETS['short']
    assert process.call_args.args[0]['cycle'] == '2026-11-13T18:00:00+00:00'


def test_feed_errors_and_cycle_validation_are_explicit():
    with pytest.raises(ValueError, match='missing runs'):
        latest_run('rrfs', {'products': {}})
    with pytest.raises(ValueError, match='timezone'):
        parse_cycle('2026-11-13T18:00:00')
    with pytest.raises(ValueError, match='00, 06, 12 or 18'):
        runner.main(['--model', 'ifs_ens', '--cycle', '2026-11-13T03:00:00Z'])


def test_incomplete_coverage_is_reported_as_waiting_with_field_reason(tmp_path, monkeypatch):
    from backend.ingest_pipelines.common import telemetry
    path = tmp_path / 'metrics.json'
    monkeypatch.setenv('WEBNMAP_INGEST_METRICS', str(path))
    reason = '2026120418: geopotential_height_500hpa: maximum valid members=0, required=26'
    def incomplete():
        raise runner.IncompleteCycleError(reason)
    monkeypatch.setattr(runner, 'main', incomplete)
    assert runner.entrypoint() == 75
    value = telemetry.metrics(path)
    assert value['outcome'] == 'waiting' and value['waiting_reason'] == reason
    assert not telemetry.productive(value)


def test_all_missing_leads_keep_the_specific_coverage_reason(tmp_path, monkeypatch):
    from backend.ingest_pipelines.forecasts.dynamical import dynamical_forecasts as processor
    dataset = xr.Dataset({'test': (('time',), np.ones(3))}, coords={'time': [0, 3, 6]},
                         attrs={'cycle': '2026120400'})
    def incomplete(*args, **kwargs):
        raise processor.IncompleteCycleError('geopotential_height_500hpa: maximum valid members=0, required=26')
    monkeypatch.setattr(processor, 'publish', incomplete)
    with pytest.raises(processor.IncompleteCycleError, match=r'3/3 pending.*geopotential_height_500hpa.*required=26'):
        processor.publish_incremental(dataset, {'source_id': 'DYNAMICAL_TEST'}, tmp_path)


def test_scheduled_latest_resumes_started_older_cycle(tmp_path):
    feed = {'products': {
        'noaa-rrfs-forecast-84-hour-virtual': {'runs': [
            {'init_time':'2026-11-13T18:00:00Z', 'status':'in_flight', 'leads_available':10, 'leads_expected':85}]},
        'noaa-rrfs-forecast-18-hour-virtual': {'runs': []},
        'noaa-rrfs-forecast-sub-hourly-virtual': {'runs': [
            {'init_time':'2026-11-13T19:00:00Z', 'status':'in_flight', 'leads_available':1, 'leads_expected':72}]},
    }}
    store = tmp_path / 'dynamical_rrfs84' / '2026111318_f0.zarr'
    store.mkdir(parents=True)
    (store / 'webnmap.json').write_text(json.dumps({
        'cycle': '2026111318', 'lead_hours': [0], 'expected_lead_hours': [0, 1, 2],
    }))
    with patch.object(runner, 'fetch_feed', return_value=feed), \
         patch.object(runner, 'run', return_value=store) as process:
        runner.main(['--model', 'rrfs', '--output-root', str(tmp_path)])
    assert [call.args[0]['source_id'] for call in process.call_args_list] == [
        'DYNAMICAL_RRFS_SUBHOURLY', 'DYNAMICAL_RRFS84',
    ]
    assert all(call.kwargs['incremental'] for call in process.call_args_list)


@pytest.mark.parametrize('model,source', [('gfs', 'DYNAMICAL_GFS'), ('gefs050', 'DYNAMICAL_GEFS050')])
def test_other_model_runners_publish_and_resume(model, source, tmp_path):
    store = tmp_path / source.lower() / '2026111318_f0.zarr'
    store.mkdir(parents=True)
    (store / 'webnmap.json').write_text(json.dumps({
        'cycle': '2026111318', 'lead_hours': [0], 'expected_lead_hours': [0, 1],
    }))
    remote = xr.Dataset(coords={'init_time': np.array(['2026-11-13T18'], dtype='datetime64[ns]')})
    with patch.object(runner, 'open_remote', return_value=remote), \
         patch.object(runner, 'run', side_effect=[Path('/output/2026111400_f0.zarr'), store]) as process:
        runner.main(['--model', model, '--output-root', str(tmp_path)])
    assert process.call_count == 2
    assert process.call_args_list[0].kwargs['incremental']
    assert process.call_args_list[1].kwargs == {
        'target_cycle': '2026-11-13T18:00:00+00:00', 'incremental': True,
    }
