"""Bounded timing of Python cyclic collections, including inventory attribution."""
from collections import deque
import gc
import threading
import time

from ..sources.types.inventory_io import current_inventory_operation


class GCDiagnostics:
    def __init__(self):
        # Collection can start while snapshot allocates under this lock.
        self._lock = threading.RLock()
        self._starts = {}
        self._counts = [0, 0, 0]
        self._total_ms = 0.0
        self._maximum_ms = 0.0
        self._recent = deque(maxlen=64)
        self._registered = False

    def start(self):
        if not self._registered:
            gc.callbacks.append(self._on_collection)
            self._registered = True

    def stop(self):
        if self._registered:
            try:
                gc.callbacks.remove(self._on_collection)
            except ValueError:
                pass
            self._registered = False
            with self._lock:
                self._starts.clear()

    def _on_collection(self, phase, info):
        generation = info['generation']
        key = (threading.get_ident(), generation)
        if phase == 'start':
            with self._lock:
                self._starts[key] = (time.perf_counter(), time.time(),
                    threading.current_thread().name, current_inventory_operation())
        elif phase == 'stop':
            ended = time.perf_counter()
            with self._lock:
                started = self._starts.pop(key, None)
                if started is None:
                    return
                duration = (ended - started[0]) * 1000
                self._counts[generation] += 1
                self._total_ms += duration
                self._maximum_ms = max(self._maximum_ms, duration)
                if duration >= 10:
                    self._recent.append({'started_at': started[1], 'timestamp': time.time(),
                        'duration_ms': round(duration, 3), 'generation': generation,
                        'collected': info.get('collected', 0), 'uncollectable': info.get('uncollectable', 0),
                        'thread_id': key[0], 'thread_name': started[2], 'inventory': started[3]})

    def snapshot(self):
        with self._lock:
            return {'enabled': self._registered, 'counts_by_generation': list(self._counts),
                'automatic_gc_enabled': gc.isenabled(), 'thresholds': list(gc.get_threshold()),
                'total_pause_ms': round(self._total_ms, 3), 'maximum_ms': round(self._maximum_ms, 3),
                'slow_threshold_ms': 10, 'recent_capacity': 64, 'recent': list(self._recent),
                'scope': 'process lifetime since monitor startup; recent contains collections of at least 10ms'}
