"""Bounded, cycle-local reuse of decoded regional inputs across computations.

Incremental publication invokes Dask separately for each forecast hour. Dask
does not retain earlier results between those calls, even when their graphs
share keys. Keep only selected reusable input frames, never global GRIB grids.
"""
from collections import OrderedDict
from concurrent.futures import Future
import logging
import threading
import uuid

import numpy as np

LOG = logging.getLogger('dynamical_forecasts')


class ReadCache:
    def __init__(self, max_bytes):
        if max_bytes < 0:
            raise ValueError('read cache size must be nonnegative')
        self.max_bytes = max_bytes
        self.bytes = self.peak_bytes = self.hits = self.misses = self.evictions = 0
        self._values, self._pending = OrderedDict(), {}
        self._lock = threading.Lock()

    def get(self, key, load):
        with self._lock:
            if key in self._values:
                self.hits += 1
                self._values.move_to_end(key)
                return self._values[key]
            pending = self._pending.get(key)
            producer = pending is None
            if producer:
                pending = self._pending[key] = Future()
                self.misses += 1
            else:
                self.hits += 1
        if not producer:
            return pending.result()
        try:
            # Copy the subset so a small view cannot retain a decoded global
            # GRIB buffer whose size is much larger than this cache's budget.
            value = np.array(load(), copy=True)
            value.setflags(write=False)
            with self._lock:
                if value.nbytes <= self.max_bytes:
                    while self._values and self.bytes + value.nbytes > self.max_bytes:
                        _, old = self._values.popitem(last=False)
                        self.bytes -= old.nbytes
                        self.evictions += 1
                    self._values[key] = value
                    self.bytes += value.nbytes
                    self.peak_bytes = max(self.peak_bytes, self.bytes)
                self._pending.pop(key)
                pending.set_result(value)
            return value
        except BaseException as exc:
            with self._lock:
                self._pending.pop(key, None)
                pending.set_exception(exc)
            raise

    def wrap(self, source, identity):
        import dask
        import dask.array as da
        # Existing Dask inputs already have a scheduler; nesting compute inside
        # another worker can deadlock that pool. Remote chunks=None backends
        # and ordinary NumPy fixtures use the lazy adapter below.
        if not self.max_bytes or dask.is_dask_collection(source.variable._data):
            return source.chunk({dim: 1 if dim == 'lead_time' else -1 for dim in source.dims})
        proxy = _CachedInput(source, self, identity)
        chunks = tuple(1 if dim == 'lead_time' else size for dim, size in source.sizes.items())
        result = source.copy(deep=False)
        result.data = da.from_array(proxy, chunks=chunks, name='regional-input-' + uuid.uuid4().hex,
                                    asarray=False, fancy=False, meta=np.empty((0,) * source.ndim, dtype=source.dtype))
        return result

    def close(self):
        LOG.info('Decoded regional input cache: limit=%.0fMiB peak=%.1fMiB hits=%d reads=%d evictions=%d',
                 self.max_bytes / 1024**2, self.peak_bytes / 1024**2, self.hits, self.misses, self.evictions)
        with self._lock:
            self._values.clear()
            self.bytes = 0


class _CachedInput:
    def __init__(self, source, cache, identity):
        self.source, self.cache, self.identity = source, cache, identity
        self.shape, self.dtype, self.ndim = source.shape, source.dtype, source.ndim
        self.leads = np.asarray(source.lead_time.values, dtype='timedelta64[ns]').astype('int64')

    def __getitem__(self, index):
        indexers = dict(zip(self.source.dims, index))
        key = []
        for dim, size, part in zip(self.source.dims, self.shape, index):
            if dim == 'lead_time':
                # Different diagnostics can select different lead lists. Key
                # by actual forecast time, not its position in a selected list.
                key.append((isinstance(part, slice), tuple(np.atleast_1d(self.leads[part]).tolist())))
            elif isinstance(part, slice):
                key.append(part.indices(size))
            else:
                key.append(int(part))
        return self.cache.get((self.identity, tuple(key)), lambda: self.source.isel(indexers).values)
