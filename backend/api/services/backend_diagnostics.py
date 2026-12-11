"""Small, bounded request window for the in-app diagnostics panel.

Prometheus remains the durable metrics store.  This module retains only enough
recent request detail to correlate a browser session with backend behavior.
"""

from __future__ import annotations

import asyncio
import itertools
import threading
import time
import uuid
from collections import Counter, deque
from dataclasses import dataclass
from typing import Any

from .grid_cache import CACHE_HITS, CACHE_MISSES, grid_cache
from ..sources.types.inventory_io import inventory_scan_snapshot
from ..sources.types.inventory_snapshot import inventory_snapshots
from .grid_metadata import grid_metadata_snapshot
from .loop_stacks import LoopStackSampler
from .gc_diagnostics import GCDiagnostics

_MAX_REQUESTS = 500


@dataclass(frozen=True)
class RequestToken:
    request_id: str
    started: float


class BackendDiagnostics:
    """Thread-safe bounded request recorder with cheap snapshot aggregation."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._instance_id = uuid.uuid4().hex[:12]
        self._started_at = time.time()
        self._sequence = itertools.count(1)
        self._requests: deque[dict[str, Any]] = deque(maxlen=_MAX_REQUESTS)
        self._active = 0
        self._total_requests = 0
        self._total_errors = 0
        self._total_bytes = 0
        self._loop_lag: deque[dict[str, float]] = deque(maxlen=500)
        self._stack_sampler = None
        self._gc = GCDiagnostics()

    async def monitor_event_loop(self, interval: float = .25, stack_threshold: float = .1) -> None:
        """Measure scheduling delay; each process owns its own rolling window."""
        loop = asyncio.get_running_loop()
        sampler = self._stack_sampler = LoopStackSampler(threading.get_ident(), interval, stack_threshold)
        self._gc.start()
        sampler.thread.start()
        try:
            while True:
                expected = loop.time() + interval
                sampler.expected = time.monotonic() + interval
                await asyncio.sleep(interval)
                lag = max(0, (loop.time() - expected) * 1000)
                with self._lock:
                    self._loop_lag.append({'timestamp': time.time(), 'lag_ms': round(lag, 3)})
        finally:
            self._gc.stop()
            sampler.stop_event.set()
            await asyncio.to_thread(sampler.thread.join, .5)

    def start(self) -> RequestToken:
        with self._lock:
            self._active += 1
        return RequestToken(uuid.uuid4().hex[:12], time.perf_counter())

    def finish(
        self, token: RequestToken, *, method: str, endpoint: str,
        status: int, source_id: str, variable_group: str,
        ttfb_ms: float, response_bytes: int, completed: bool = True,
    ) -> None:
        elapsed_ms = (time.perf_counter() - token.started) * 1000
        with self._lock:
            self._active = max(0, self._active - 1)
            sequence = next(self._sequence)
            record = {
                "sequence": sequence,
                "request_id": token.request_id,
                "timestamp": time.time(),
                "method": method,
                "endpoint": endpoint,
                "status": status,
                "source_id": source_id,
                "variable_group": variable_group,
                "ttfb_ms": round(ttfb_ms, 3),
                "duration_ms": round(elapsed_ms, 3),
                "response_bytes": response_bytes,
                "completed": completed,
            }
            self._requests.append(record)
            self._total_requests += 1
            self._total_bytes += response_bytes
            if status >= 400 or not completed:
                self._total_errors += 1

    def snapshot(self, since_sequence: int = 0, recent_limit: int | None = None) -> dict[str, Any]:
        with self._lock:
            window = list(self._requests)
            if recent_limit is not None:
                recent = [item.copy() for item in window[-max(0, recent_limit):]]
            else:
                recent = [item.copy() for item in window if item["sequence"] > since_sequence]
            active = self._active
            loop_samples = list(self._loop_lag)
            totals = {
                "requests": self._total_requests,
                "errors": self._total_errors,
                "response_bytes": self._total_bytes,
            }

        durations = sorted(item["duration_ms"] for item in window)
        ttfb = sorted(item["ttfb_ms"] for item in window)
        counts = Counter(item["endpoint"] for item in window)

        def percentile(values: list[float], fraction: float) -> float | None:
            if not values:
                return None
            return values[int((len(values) - 1) * fraction)]

        lags = sorted(item['lag_ms'] for item in loop_samples)
        return {
            "instance_id": self._instance_id,
            "started_at": self._started_at,
            "captured_at": time.time(),
            "active_requests": active,
            "event_loop": {
                "sample_count": len(lags), "interval_ms": 250,
                "latest_ms": loop_samples[-1]['lag_ms'] if loop_samples else None,
                "p95_ms": percentile(lags, .95),
                "maximum_ms": lags[-1] if lags else None,
                "recent_stalls": [item for item in loop_samples if item['lag_ms'] >= 50][-30:],
                "stack_samples": self._stack_sampler.snapshot() if self._stack_sampler else [],
                "stack_sampling": {'threshold_ms': self._stack_sampler.threshold * 1000 if self._stack_sampler else 100,
                    'capacity': 24, 'samples_per_episode': 3,
                    'note': 'Python thread sampler; C code holding the GIL can prevent sampling. Sampling gaps reveal this limitation. No locals or source text captured.'},
            },
            "inventory_scans": inventory_scan_snapshot(),
            "inventory_snapshots": inventory_snapshots(),
            "grid_metadata_cache": grid_metadata_snapshot(),
            "garbage_collection": self._gc.snapshot(),
            "latest_sequence": window[-1]["sequence"] if window else since_sequence,
            "totals": totals,
            "window": {
                "capacity": _MAX_REQUESTS,
                "request_count": len(window),
                "error_count": sum(item["status"] >= 400 or not item["completed"] for item in window),
                "response_bytes": sum(item["response_bytes"] for item in window),
                "latency_ms": {
                    "average": sum(durations) / len(durations) if durations else None,
                    "p50": percentile(durations, .5),
                    "p95": percentile(durations, .95),
                    "maximum": durations[-1] if durations else None,
                },
                "ttfb_ms": {
                    "average": sum(ttfb) / len(ttfb) if ttfb else None,
                    "p95": percentile(ttfb, .95),
                },
                "top_endpoints": counts.most_common(8),
            },
            "grid_cache": {
                "entries": grid_cache.entry_count,
                "bytes": grid_cache.current_bytes,
                "max_bytes": grid_cache.max_bytes,
                "hits": int(CACHE_HITS._value.get()),
                "misses": int(CACHE_MISSES._value.get()),
            },
            "requests": recent,
        }


backend_diagnostics = BackendDiagnostics()
