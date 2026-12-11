"""Concurrent, cached health checks for every registered dataset."""
from __future__ import annotations

import asyncio
import os
import time
from datetime import datetime, timezone
from typing import Any

from ..metrics import (
    DATASET_AGE,
    DATASET_AVAILABLE,
    DATASET_CHECK_DURATION,
    DATASET_HEALTH,
    DATASET_LATEST_TIMESTAMP,
)
from ..sources.registry import SOURCES
from ..sources.types.inventory_io import background_inventory

DEFAULT_TIMEOUT_SECONDS = float(os.getenv("WEBNMAP_STATUS_TIMEOUT_SECONDS", "5"))
DEFAULT_CACHE_SECONDS = float(os.getenv("WEBNMAP_STATUS_CACHE_SECONDS", "30"))
DEFAULT_OBSERVATION_MAX_AGE_MINUTES = int(
    os.getenv("WEBNMAP_STATUS_OBS_MAX_AGE_MINUTES", "180")
)
DEFAULT_FORECAST_MAX_AGE_MINUTES = int(
    os.getenv("WEBNMAP_STATUS_FORECAST_MAX_AGE_MINUTES", "720")
)

_cache: dict[str, Any] | None = None
_cache_monotonic = 0.0
_refresh_lock = asyncio.Lock()
_refresh_task: asyncio.Task | None = None
_refresh_error: str | None = None


async def _latest_for_status(source):
    token = background_inventory.set(True)
    try:
        if getattr(source, 'cycle_regex', None) is not None:
            inventory = await source.list_times(limit=500)
            return max((item for item in inventory if item.cycle is not None),
                key=lambda item: item.cycle, default=None)
        return await source.most_recent()
    finally:
        background_inventory.reset(token)


def _max_age_minutes(source: Any) -> int:
    """Return the freshness threshold configured for a source."""
    configured = getattr(source, "status_max_age_minutes", None)
    if configured is not None:
        return int(configured)
    if getattr(source, "cycle_regex", None) is not None:
        return DEFAULT_FORECAST_MAX_AGE_MINUTES
    return DEFAULT_OBSERVATION_MAX_AGE_MINUTES


def _metric_labels(source: Any) -> dict[str, str]:
    """Build Prometheus labels for a source status metric."""
    return {
        "source_id": source.source_id,
        "label": source.label,
        "data_category": getattr(source, "data_category", "unknown"),
    }


async def _check_source(source: Any, now: datetime) -> dict[str, Any]:
    """Check source."""
    started = time.perf_counter()
    max_age = _max_age_minutes(source)
    labels = _metric_labels(source)
    result: dict[str, Any] = {
        **labels,
        "source_type": getattr(source, "source_type", "unknown"),
        "source_group": getattr(source, "source_group", source.source_id),
        "status": "unavailable",
        "latest_time": None,
        "latest_cycle": None,
        "age_minutes": None,
        "expected_max_age_minutes": max_age,
        "response_ms": None,
        "message": None,
    }

    try:
        latest = await asyncio.wait_for(_latest_for_status(source), timeout=DEFAULT_TIMEOUT_SECONDS)
        if latest is None:
            result["status"] = "empty"
            result["message"] = "Inventory check succeeded, but no data was found."
        else:
            # Forecast valid times can be in the future. The production cycle is
            # the correct signal for whether ingest is still operating.
            valid_time = _as_utc_datetime(latest.valid_time, "valid_time")
            cycle_time = (
                _as_utc_datetime(latest.cycle, "cycle")
                if latest.cycle is not None
                else None
            )
            freshness_time = cycle_time or valid_time
            age_seconds = max(0.0, (now - freshness_time).total_seconds())
            result["latest_time"] = _iso_utc(valid_time)
            result["latest_cycle"] = (
                _iso_utc(cycle_time)
                if cycle_time else None
            )
            result["age_minutes"] = round(age_seconds / 60, 1)
            result["status"] = (
                "healthy" if age_seconds <= max_age * 60 else "stale"
            )
            DATASET_LATEST_TIMESTAMP.labels(**labels).set(freshness_time.timestamp())
            DATASET_AGE.labels(**labels).set(age_seconds)
    except asyncio.TimeoutError:
        result["message"] = f"Inventory check timed out after {DEFAULT_TIMEOUT_SECONDS:g}s."
    except Exception as exc:  # A failed source must not hide all other statuses.
        result["message"] = f"{type(exc).__name__}: {exc}"

    snapshot_status = getattr(source, 'inventory_snapshot_status', None)
    if snapshot_status is not None:
        result['inventory_snapshot'] = snapshot_status()
        inventory = result['inventory_snapshot']
        if inventory and inventory['error'] and result['message'] is None:
            result['message'] = f"Using the last complete inventory; refresh failed: {inventory['error']}"
    duration = time.perf_counter() - started
    result["response_ms"] = round(duration * 1000, 1)
    health = {"healthy": 1.0, "stale": 0.5}.get(result["status"], 0.0)
    available = 1.0 if result["status"] in {"healthy", "stale"} else 0.0
    DATASET_HEALTH.labels(**labels).set(health)
    DATASET_AVAILABLE.labels(**labels).set(available)
    DATASET_CHECK_DURATION.labels(**labels).set(duration)
    return result


def _as_utc_datetime(value: Any, field_name: str = "timestamp") -> datetime:
    """Normalize source timestamps at the health-check boundary.

    ``AvailableTime`` declares datetime fields, but legacy filesystem forecast
    sources return compact cycle strings. Accept the formats used by the source
    registry so one legacy source cannot fail the whole status calculation.
    """
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str):
        raw = value.strip()
        if not raw:
            raise ValueError(f"{field_name} is empty")
        parsed = None
        # Parse known compact catalog formats first. ``fromisoformat`` accepts
        # some separator-free strings but can interpret them unexpectedly.
        compact_formats = {
            10: "%Y%m%d%H",
            12: "%Y%m%d%H%M",
            14: "%Y%m%d%H%M%S",
        }
        if raw.isdigit() and len(raw) in compact_formats:
            parsed = datetime.strptime(raw, compact_formats[len(raw)])
        elif len(raw) == 13 and raw[8] == "_":
            parsed = datetime.strptime(raw, "%Y%m%d_%H%M")
        if parsed is None:
            iso_value = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
            try:
                parsed = datetime.fromisoformat(iso_value)
            except ValueError:
                pass
        if parsed is None:
            raise ValueError(
                f"{field_name} has unsupported datetime value {value!r}"
            )
    else:
        raise TypeError(
            f"{field_name} must be a datetime or string, got {type(value).__name__}"
        )

    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _iso_utc(value: datetime) -> str:
    """Format a datetime as an ISO-8601 UTC timestamp."""
    value = _as_utc_datetime(value)
    return value.isoformat().replace("+00:00", "Z")


async def _refresh_dataset_status() -> None:
    """Build a snapshot in the background; filesystem work uses its own pool."""
    global _cache, _cache_monotonic
    async with _refresh_lock:
        now = datetime.now(timezone.utc)
        sources = await asyncio.gather(
            *(_check_source(source, now) for source in SOURCES.values() if not getattr(source, "catalog_hidden", False))
        )
        order = {"unavailable": 0, "empty": 1, "stale": 2, "healthy": 3}
        sources.sort(key=lambda item: (order[item["status"]], item["label"].lower()))
        counts = {name: 0 for name in ("healthy", "stale", "empty", "unavailable")}
        for item in sources:
            counts[item["status"]] += 1
        _cache = {
            "checked_at": now.isoformat().replace("+00:00", "Z"),
            "summary": {**counts, "total": len(sources)},
            "sources": sources,
        }
        _cache_monotonic = time.monotonic()


def _schedule_refresh() -> asyncio.Task:
    global _refresh_task, _refresh_error
    if _refresh_task is None or _refresh_task.done():
        _refresh_error = None
        _refresh_task = asyncio.create_task(_refresh_dataset_status())
        def finished(task):
            global _refresh_error
            if not task.cancelled() and task.exception() is not None:
                _refresh_error = str(task.exception())
        _refresh_task.add_done_callback(finished)
    return _refresh_task


async def get_dataset_status(force: bool = False) -> dict[str, Any]:
    """Return the last snapshot immediately and coalesce background refreshes."""
    if force or _cache is None or time.monotonic() - _cache_monotonic >= DEFAULT_CACHE_SECONDS:
        _schedule_refresh()
    snapshot = _cache or {'checked_at': None,
        'summary': {'healthy': 0, 'stale': 0, 'empty': 0, 'unavailable': 0,
            'total': sum(not getattr(source, 'catalog_hidden', False) for source in SOURCES.values())},
        'sources': []}
    return {**snapshot, 'refreshing': _refresh_task is not None and not _refresh_task.done(),
        'snapshot_age_seconds': round(time.monotonic() - _cache_monotonic, 1) if _cache else None,
        'refresh_error': _refresh_error}


async def status_refresh_loop(interval_seconds: float = 60) -> None:
    """Keep gauges current even when nobody has the status panel open."""
    try:
        while True:
            try:
                await asyncio.shield(_schedule_refresh())
            except Exception as exc:
                print(f'[dataset-status] refresh failed: {exc}')
            await asyncio.sleep(interval_seconds)
    finally:
        if _refresh_task and not _refresh_task.done():
            _refresh_task.cancel()
            await asyncio.gather(_refresh_task, return_exceptions=True)
