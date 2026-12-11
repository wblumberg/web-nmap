"""Incremental diagnostics must not repeatedly fetch the same regional inputs."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import threading
import time

import numpy as np
import pytest
import xarray as xr
from xarray.backends import BackendArray
from xarray.core import indexing

from backend.ingest_pipelines.forecasts.dynamical.read_cache import ReadCache
from backend.ingest_pipelines.forecasts.dynamical.forecast_diagnostics import ForecastResolver
from backend.ingest_pipelines.forecasts.dynamical import dynamical_forecasts as ingest


class CountingBackend(BackendArray):
    def __init__(self, values, reads):
        self.values, self.reads = values, reads
        self.shape, self.dtype = values.shape, values.dtype

    def __getitem__(self, key):
        return indexing.explicit_indexing_adapter(key, self.shape, indexing.IndexingSupport.BASIC, self._get)

    def __deepcopy__(self, memo):
        # Xarray copies lazy indexing wrappers; all copies represent the same
        # underlying source and must report reads to the shared instrument.
        return self

    def _get(self, key):
        self.reads.append(key)
        return self.values[key]


def products(monkeypatch, size):
    monkeypatch.setenv('WEBNMAP_DYNAMICAL_READ_CACHE_MIB', str(size))
    reads = []
    values = np.arange(1, 5, dtype='f4')[None, :, None, None] * np.ones((1, 4, 2, 3), dtype='f4')
    values[0, 1, 0, 0] = np.nan
    raw = xr.Variable(('init_time', 'lead_time', 'latitude', 'longitude'),
                      indexing.LazilyIndexedArray(CountingBackend(values, reads)), attrs={'units': 'mm'})
    root = xr.Dataset({'amount': raw}, coords={'init_time': [np.datetime64('2026-11-10')],
                       'lead_time': np.array([6, 12, 18, 24], dtype='timedelta64[h]'),
                       'latitude': [30., 31.], 'longitude': [-100., -99., -98.]})
    config = {'dataset_id': 'local-read-cache', 'source_id': 'DYNAMICAL_TEST', 'mode': 'deterministic',
              'cycle': '2026-11-10T00:00:00Z', 'bbox': [-100, 30, -98, 31], 'lead_hours': [6, 12, 18, 24],
              'variables': {'total': {'derive': 'ncep_run_total', 'inputs': {'amount': {'source': 'amount'}},
                                      'units': 'mm', 'statistics': ['identity']}}}
    selected, cycle = ingest.select_forecast(root, config)
    resolver = ForecastResolver(root, config, cycle, None, ingest.select_forecast)
    resolved, effective, _ = resolver.prepare(selected)
    assert not reads, 'Preparing a lazy plan fetched field data'
    return ingest.process_dataset(resolved, cycle, effective), config, resolver, reads, values


def test_run_totals_fetch_each_input_once_and_preserve_missing_values(monkeypatch):
    cached, _, resolver, reads, values = products(monkeypatch, 1)
    for index in range(4):
        result = cached.isel(time=index).compute()
        np.testing.assert_allclose(result.total, values[0, :index + 1].sum(axis=0), equal_nan=True)
    assert len(reads) == 4
    assert resolver.read_cache.misses == 4 and resolver.read_cache.hits == 6
    resolver.close()
    uncached, _, resolver, reads, _ = products(monkeypatch, 0)
    for index in range(4):
        uncached.isel(time=index).compute()
    assert len(reads) == 10
    resolver.close()


def test_publication_and_replay_use_cache_without_fetching_skipped_hours(monkeypatch, tmp_path):
    output, config, resolver, reads, _ = products(monkeypatch, 1)
    ingest.publish_incremental(output, config, tmp_path)
    assert len(reads) == 4
    resolver.close()
    output, config, resolver, reads, _ = products(monkeypatch, 1)
    ingest.publish_incremental(output, config, tmp_path)
    assert not reads
    resolver.close()


def test_cache_is_bounded_and_failed_reads_can_be_retried():
    cache = ReadCache(8)
    for key in range(3):
        cache.get(key, lambda: np.ones(1, dtype='f4'))
    assert cache.bytes == cache.peak_bytes == 8 and cache.evictions == 1
    assert not cache.get(2, lambda: None).flags.writeable
    with pytest.raises(OSError):
        cache.get('failed', lambda: (_ for _ in ()).throw(OSError('read failed')))
    np.testing.assert_equal(cache.get('failed', lambda: np.array([2], dtype='f4')), [2])
    # A frame larger than the budget is returned but never retained.
    cache.get('large', lambda: np.ones(10, dtype='f4'))
    assert cache.bytes <= cache.max_bytes
    cache.close()
    assert cache.bytes == 0


def test_concurrent_requests_share_one_in_flight_read():
    cache = ReadCache(1024)
    calls = Counter()
    lock = threading.Lock()

    def read():
        with lock:
            calls['read'] += 1
        time.sleep(.03)
        return np.arange(5)

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: cache.get('same', read), range(8)))
    assert calls['read'] == 1
    assert all(result is results[0] for result in results)


def test_lead_coordinates_allow_reuse_between_different_selected_lists():
    reads = []
    values = np.arange(18, dtype='f4').reshape(3, 2, 3)
    source = xr.DataArray(xr.Variable(('lead_time', 'latitude', 'longitude'),
                         indexing.LazilyIndexedArray(CountingBackend(values, reads))),
                         coords={'lead_time': np.array([0, 6, 12], dtype='timedelta64[h]')})
    cache = ReadCache(1024)
    all_hours = cache.wrap(source, 'same-source')
    later_hours = cache.wrap(source.isel(lead_time=slice(1, None)), 'same-source')
    np.testing.assert_equal(all_hours.isel(lead_time=slice(2, 3)).compute(), values[2:3])
    np.testing.assert_equal(later_hours.isel(lead_time=slice(1, 2)).compute(), values[2:3])
    assert len(reads) == 1 and cache.hits == 1
    np.testing.assert_equal(later_hours.isel(lead_time=0).compute(), values[1])
    np.testing.assert_equal(all_hours.isel(lead_time=2).compute(), values[2])


def test_cache_scope_and_source_identity_prevent_cross_cycle_or_field_reuse():
    first, second = ReadCache(1024), ReadCache(1024)
    np.testing.assert_equal(first.get('temperature', lambda: np.array([1.])), [1.])
    np.testing.assert_equal(first.get('wind', lambda: np.array([2.])), [2.])
    np.testing.assert_equal(second.get('temperature', lambda: np.array([3.])), [3.])
