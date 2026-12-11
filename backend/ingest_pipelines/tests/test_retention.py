"""Retention tests use temporary publications; no production data is touched."""
from backend.configuration_io import load_document
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path

import pytest

from backend.paths import INGEST_JOBS_ROOT, PROJECT_ROOT
from backend.ingest_pipelines import retention
from backend.ingest_pipelines.configuration import expand, load_configuration
from backend.ingest_pipelines.runtime import pipeline_lock
from backend.ingest_pipelines.service_runner import cleanup_all

NOW = datetime(2026, 11, 13, 20, tzinfo=timezone.utc)


def setup_policy(tmp_path, kind='forecast', pipeline='hrrr', **changes):
    root = tmp_path/'data'
    root.mkdir()
    policy = dict(enabled=True, max_age='2d', keep_latest=2, kind=kind,
                  root=str(root), patterns=['*/*.zarr'], min_idle='15m')
    policy.update(changes)
    config = tmp_path/'retention.json'
    config.write_text(json.dumps({'version':1, 'pipelines':{pipeline:{'processed':policy}}}))
    env = {'WEBNMAP_RETENTION_FILE':str(config), 'WEBNMAP_STATE_ROOT':str(tmp_path/'state')}
    return root, env


def publication(root, cycle, feed='dynamical_hrrr18'):
    path = root/feed/(cycle+'.zarr')
    path.mkdir(parents=True)
    (path/'.zgroup').write_text('{"zarr_format":2}')
    (path/'webnmap.json').write_text(json.dumps({
        'config':{'source_id':feed.upper()}, 'cycle':cycle, 'products':{'temperature_2m':{}}}))
    os.utime(path, (0,0))
    return path


def test_every_checked_in_policy_disabled_and_service_is_noop(capsys):
    config = load_document(INGEST_JOBS_ROOT/'retention_policies.yaml')
    assert set(config['pipelines'])
    assert all(p['enabled'] is False and p['max_age'] is None
               for targets in config['pipelines'].values() for p in targets.values())
    assert cleanup_all({'WEBNMAP_RETENTION_FILE':str(INGEST_JOBS_ROOT/'retention_policies.yaml')}) == 0
    assert 'no data deleted' in capsys.readouterr().out


def test_plan_then_delete_preserves_two_newest_per_feed(tmp_path):
    root, env = setup_policy(tmp_path)
    old = []
    new = []
    for feed in ('dynamical_hrrr18','dynamical_hrrr48'):
        old += [publication(root,'2026110100',feed)]
        new += [publication(root,'2026110200',feed),publication(root,'2026110300',feed)]
    report = retention.cleanup('hrrr',env,now=NOW)
    assert len(report['targets'][0]['eligible']) == 2
    assert all(p.exists() for p in old+new)
    report = retention.cleanup('hrrr',env,apply=True,now=NOW)
    assert len(report['targets'][0]['deleted']) == 2
    assert not any(p.exists() for p in old)
    assert all(p.exists() for p in new)
    audit = json.loads((tmp_path/'state/cleanup/hrrr.json').read_text())
    assert audit['targets'][0]['deleted_count'] == 2


def test_disabled_policy_never_deletes_even_with_apply(tmp_path):
    root, env = setup_policy(tmp_path, enabled=False, max_age=None, keep_latest=0)
    path = publication(root,'2026110100')
    report = retention.cleanup('hrrr',env,apply=True,now=NOW)
    assert path.exists() and not report['targets'][0]['eligible']
    # Explicit one-off age chooses a policy without persisting it.
    report = retention.cleanup('hrrr',env,age='2d',now=NOW)
    assert len(report['targets'][0]['eligible']) == 1
    assert load_configuration('retention',env)['pipelines']['hrrr']['processed']['enabled'] is False


@pytest.mark.parametrize('lock_type',['publisher','worker'])
def test_busy_writer_or_cli_worker_skips_deletion(tmp_path,lock_type):
    root, env = setup_policy(tmp_path,keep_latest=0)
    path = publication(root,'2026110100')
    if lock_type == 'publisher':
        with (path.parent/'.process.lock').open('a') as stream:
            fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB)
            report = retention.cleanup('hrrr',env,apply=True,now=NOW)
    else:
        with pipeline_lock('hrrr',env):
            report = retention.cleanup('hrrr',env,apply=True,now=NOW)
    assert path.exists() and 'active' in report['targets'][0]['reason']


def test_staging_symlinks_invalid_manifests_and_recent_writes_are_safe(tmp_path):
    root, env = setup_policy(tmp_path,keep_latest=0)
    recent = publication(root,'2026110100')
    os.utime(recent,None)
    hidden = publication(root,'2026110200','.processing-stage')
    wrong = publication(root,'2026110300','dynamical_rrfs84')
    linked = root/'dynamical_hrrr18/2026110400.zarr'
    linked.symlink_to(wrong, target_is_directory=True)
    assert not retention.cleanup('hrrr',env,now=NOW)['targets'][0]['eligible']
    assert all(p.exists() for p in (recent,hidden,wrong,linked))


def test_inputs_only_regular_archived_files_not_spools_or_zarr_chunks(tmp_path):
    root, env = setup_policy(tmp_path,kind='files',keep_latest=0,patterns=['**/*'])
    for name in ('archive.grib2','pending.ready','writing.partial','data.zarr/chunk'):
        path = root/name
        path.parent.mkdir(exist_ok=True)
        path.write_text('test')
        os.utime(path,(0,0))
    report = retention.cleanup('hrrr',env,apply=True,now=NOW)
    assert report['targets'][0]['deleted'] == [str(root/'archive.grib2')]
    assert (root/'pending.ready').exists() and (root/'data.zarr/chunk').exists()


@pytest.mark.parametrize('age',['0d','-1h','forever','NaN','1'])
def test_invalid_ages_rejected(age):
    with pytest.raises(ValueError):retention.duration(age)


@pytest.mark.parametrize('root',['/','/home','/var','/tmp',str(PROJECT_ROOT),str(PROJECT_ROOT/'data')])
def test_broad_or_checkout_roots_rejected(root):
    with pytest.raises(ValueError):retention.checked_root(root)


def test_expansion_supports_nested_defaults_without_shell():
    assert expand('${ROOT:-${DATA:-/data/store}/grid}',{}) == '/data/store/grid'
    assert expand('${ROOT:-${DATA:-/data/store}/grid}',{'ROOT':'/custom'}) == '/custom'
    assert expand('$(touch /tmp/never)',{}) == '$(touch /tmp/never)'
    with pytest.raises(ValueError):expand('${MISSING}',{})


@pytest.mark.parametrize('kind',['mrms','goes'])
def test_imagery_publication_metadata_and_writer_locks(tmp_path,kind):
    root, env = setup_policy(tmp_path,kind=kind,pipeline=kind,keep_latest=0)
    parent = root/'frames'
    parent.mkdir()
    name = 'data_20261101.000000_v2.zarr' if kind == 'mrms' else 'CONUS_GOES-19_C13_20261101T000000.zarr'
    path = parent/name
    path.mkdir()
    (path/'.zgroup').write_text('{"zarr_format":2}')
    attrs = {'valid_time':'2026-11-01T00:00:00Z','input_sha256':'test',
             'product':'MESH','input_signature':{'name':'test.nc'},'region':'CONUS'}
    (path/'.zattrs').write_text(json.dumps(attrs))
    os.utime(path,(0,0))
    lockpath = parent/'.ingest.lock' if kind == 'mrms' else root/'.goes-ingest.lock'
    with lockpath.open('a') as stream:
        fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB)
        report = retention.cleanup(kind,env,apply=True,now=NOW)
    assert path.exists() and 'active' in report['targets'][0]['reason']
    report = retention.cleanup(kind,env,apply=True,now=NOW)
    assert report['targets'][0]['deleted'] == [str(path)]
