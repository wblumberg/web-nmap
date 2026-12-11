"""Bound redundant source reads and manifest work without changing published data."""
from collections import Counter
import json
import logging
from pathlib import Path
import threading

import dask.array as da
import dask
from dask import delayed
import numpy as np
import pytest
import xarray as xr

from backend.ingest_pipelines.forecasts.dynamical import dynamical_forecasts as ingest
from backend.ingest_pipelines.common.progress import Stage


def forecast(leads, calls):
    lock = threading.Lock()

    def read(lead):
        with lock:
            calls[lead] += 1
        return np.full((2, 3), lead + 1, dtype='f4')

    values = da.stack([da.from_delayed(delayed(read)(lead), shape=(2, 3), dtype='f4') for lead in leads])
    source = xr.Dataset({'temperature': (('lead_time', 'latitude', 'longitude'), values)},
                        coords={'lead_time': np.asarray(leads, dtype='timedelta64[h]'),
                                'latitude': [30., 31.], 'longitude': [-100., -99.5, -99.]})
    source = source.expand_dims(init_time=[np.datetime64('2026-11-10')])
    config = {'dataset_id': 'local-read-counter', 'source_id': 'DYNAMICAL_TEST', 'mode': 'deterministic',
              'cycle': '2026-11-10T00:00:00Z', 'bbox': [-100, 30, -99, 31], 'lead_hours': list(leads),
              'variables': {'temperature': {'source': 'temperature', 'statistics': ['identity']}}}
    selected, cycle = ingest.select_forecast(source, config)
    return ingest.process_dataset(selected, cycle, config), config


def test_coverage_and_write_share_one_source_read_per_lead(tmp_path):
    calls = Counter()
    output, config = forecast([0, 1, 2], calls)
    ingest.publish_incremental(output, config, tmp_path)
    assert calls == {0: 1, 1: 1, 2: 1}
    for lead in range(3):
        path = tmp_path / 'dynamical_test' / f'2026111000_f{lead * 3600}.zarr'
        with xr.open_zarr(path, consolidated=True) as stored:
            np.testing.assert_allclose(stored.temperature.values, lead + 1)
    calls.clear()
    ingest.publish_incremental(output, config, tmp_path)
    assert not calls


def test_repeat_manifest_validation_is_linear_not_quadratic(tmp_path, monkeypatch):
    calls = Counter()
    output, config = forecast(range(12), calls)
    ingest.publish_incremental(output, config, tmp_path)
    reads, original = [], Path.read_text

    def read(path, *args, **kwargs):
        if path.name == 'webnmap.json':
            reads.append(path)
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, 'read_text', read)
    calls.clear()
    ingest.publish_incremental(output, config, tmp_path)
    assert len(reads) <= 24
    assert not calls


def test_new_concurrent_manifest_is_still_checked(tmp_path, monkeypatch):
    output, config = forecast([0, 1], Counter())
    original = ingest.publish
    count = 0

    def publish(*args, **kwargs):
        nonlocal count
        result = original(*args, **kwargs)
        count += 1
        if count == 1:
            other = result.parent / '2026111000_f999.zarr'
            other.mkdir()
            (other / 'webnmap.json').write_text(json.dumps({'config_sha256': 'different', 'config': {'variables': {}}}))
        return result

    monkeypatch.setattr(ingest, 'publish', publish)
    with pytest.raises(ValueError, match='another configuration'):
        ingest.publish_incremental(output, config, tmp_path)


def test_eta_excludes_fast_published_skips(caplog):
    logger = logging.getLogger('backend.ingest_pipelines.test_eta')
    caplog.set_level(logging.INFO, logger=logger.name)
    with Stage(logger, 'forecast hours', total=209, work_total=28) as stage:
        stage.started -= 60
        stage.record_work(5.8)
        stage.update(182, detail='reused=181 new=1', force=True)
        snapshot = stage._snapshot()
    assert 'processing=1/28' in snapshot
    assert 'ETA~156.6s' in snapshot
    assert 'processing_rate=0.17/s' in snapshot


@pytest.mark.parametrize('workers', [2, 8])
def test_51_member_products_overlap_reads_and_keep_statistics(workers):
    """Exercise real reductions and Dask scheduling, without provider traffic."""
    barrier = threading.Barrier(workers)
    counts = Counter()
    lock = threading.Lock()
    values = np.arange(51 * 3 * 4, dtype='f4').reshape(51, 3, 4)
    values[0, 0, 0] = np.nan

    def read(name):
        with lock:
            counts[name] += 1
        barrier.wait(timeout=5)  # Requires the allocated reads to actually overlap.
        return values.copy()

    data = {f'field{i}': (('ensemble_member', 'lead_time', 'latitude', 'longitude'),
                           da.from_delayed(delayed(read)(f'field{i}'), shape=(51, 3, 4), dtype='f4')[:, None])
            for i in range(8)}
    source = xr.Dataset(data, coords={'ensemble_member': range(51),
                                     'lead_time': np.array([0], dtype='timedelta64[h]'),
                                     'latitude': [30., 31., 32.], 'longitude': [-100., -99., -98., -97.]})
    source = source.expand_dims(init_time=[np.datetime64('2026-11-10')])
    config = {'dataset_id': 'local-51-member', 'source_id': 'DYNAMICAL_TEST', 'mode': 'ensemble',
              'cycle': '2026-11-10T00:00:00Z', 'bbox': [-100, 30, -97, 32], 'lead_hours': [0],
              'variables': {name: {'source': name, 'statistics': ['mean', 'spread', 'max',
                            {'type': 'percentile', 'q': .5, 'name': 'p50'},
                            {'type': 'probability_exceedance', 'threshold': 100, 'name': 'gt100'}]}
                            for name in data}}
    selected, cycle = ingest.select_forecast(source, config)
    with dask.config.set(scheduler='threads', num_workers=workers):
        output = ingest.process_dataset(selected, cycle, config).compute()
    assert counts == {name: 1 for name in data}
    for name in data:
        for suffix, expected in [('mean', np.nanmean(values, axis=0)),
                                  ('spread', np.nanstd(values, axis=0)),
                                  ('max', np.nanmax(values, axis=0)),
                                  ('p50', np.nanquantile(values, .5, axis=0)),
                                  ('gt100', np.nanmean(np.where(np.isfinite(values), values > 100, np.nan), axis=0) * 100)]:
            np.testing.assert_allclose(output[f'{name}_{suffix}'].values[0], expected, rtol=1e-6)
