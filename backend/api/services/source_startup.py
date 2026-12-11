"""Prepare catalogs and watchers after serving starts, without loop-side I/O."""
import asyncio
import logging
from ..sources.registry import SOURCES
from ..sources.dynamical_forecasts import make_dynamical_sources
from ..sources.types.inventory_io import background_inventory, run_inventory_io
from ..watcher import start_watching

LOG = logging.getLogger(__name__)


async def prepare_sources():
    # Preserve registered source objects: requests and watchdog handlers keep
    # references to their inventory state and per-source synchronization lock.
    extra = await asyncio.to_thread(make_dynamical_sources, exclude_sources=tuple(SOURCES))
    for key, source in extra.items():
        SOURCES.setdefault(key, source)
    token = background_inventory.set(True)
    try:
        results = await asyncio.gather(*(run_inventory_io(source, source.refresh_inventory)
            for source in list(SOURCES.values()) if hasattr(source, 'refresh_inventory')), return_exceptions=True)
        for result in results:
            if isinstance(result, Exception):
                LOG.warning('Source warmup failed; requests may retry: %s', result)
    finally:
        background_inventory.reset(token)


async def start_source_services():
    try:
        await prepare_sources()
    except Exception:
        LOG.exception('Catalog warmup failed; filesystem watching will still start')
    task = asyncio.create_task(asyncio.to_thread(start_watching, asyncio.get_running_loop()))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        # to_thread cannot cancel inotify installation. Own and stop a watcher
        # that finishes starting during application shutdown.
        observer = await task
        observer.stop()
        await asyncio.to_thread(observer.join)
        for source in getattr(observer, 'inventory_sources', ()):
            source._inventory_watch_active = False
        raise
