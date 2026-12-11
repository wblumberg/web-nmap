"""Catalog discovery and watcher installation cannot occupy the serving loop."""
import asyncio
import json
from pathlib import Path
import time
from unittest.mock import patch
from types import SimpleNamespace
import httpx
from backend.api.services import source_startup
from backend.api.sources.dynamical_forecasts import make_dynamical_sources
from backend.api.tests.test_forecast_model_sources import store


def test_model_registration_does_not_touch_the_archive():
    with patch.object(Path, 'glob', side_effect=AssertionError('No discovery during registration')), \
         patch.object(Path, 'iterdir', side_effect=AssertionError('No directory scans during registration')), \
         patch.object(Path, 'read_text', side_effect=AssertionError('No manifests during registration')):
        sources = make_dynamical_sources(Path('/unused'), eager=False)
    assert len(sources) == 5
    assert all(source._records == [] and source._directory_signature is None for source in sources.values())


def test_model_refresh_reuses_unchanged_manifests_and_removes_expired_entries(tmp_path):
    first = store(tmp_path,'DYNAMICAL_HRRR18','2026120300',[0,1],{'height':1})
    manifest = json.loads((first/'webnmap.json').read_text())
    manifest['config']['variables'] = {'height': {'source': 'upstream_height', 'statistics': ['identity']}}
    manifest['products']['height']['provenance'] = {'upstream': 'unneeded in API inventory'}
    (first/'webnmap.json').write_text(json.dumps(manifest))
    source = make_dynamical_sources(tmp_path)['DYNAMICAL_HRRR']
    initial = source._records[0]
    second = store(tmp_path,'DYNAMICAL_HRRR18','2026120301',[0,1],{'height':2})
    read = Path.read_text
    reads = []
    def track(path, *args, **kwargs):
        reads.append(path)
        return read(path, *args, **kwargs)
    with patch.object(Path, 'read_text', track):
        source.refresh_inventory()
    assert reads == [second/'webnmap.json']
    assert any(record is initial for record in source._records)
    assert 'variables' not in initial['config']
    assert initial['products']['height'] == {'units': '1'}
    import shutil
    shutil.rmtree(first)
    source.refresh_inventory()
    assert first not in source._manifest_cache
    assert source.forecast_hours('2026120301') == [0,1]


def test_watcher_startup_is_off_loop_and_cancelled_start_is_owned(monkeypatch):
    class Observer:
        stopped = joined = False
        def stop(self): self.stopped = True
        def join(self): self.joined = True
    observer = Observer()
    async def prepare(): pass
    def watching(loop):
        time.sleep(.08)
        return observer
    monkeypatch.setattr(source_startup, 'prepare_sources', prepare)
    monkeypatch.setattr(source_startup, 'start_watching', watching)
    async def check():
        beats = 0
        task = asyncio.create_task(source_startup.start_source_services())
        while not task.done():
            await asyncio.sleep(.005); beats += 1
        assert await task is observer
        assert beats >= 3
        task = asyncio.create_task(source_startup.start_source_services())
        await asyncio.sleep(.02)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert observer.stopped and observer.joined
    asyncio.run(check())


def test_api_serves_while_source_initialization_is_pending(monkeypatch):
    from backend.api import main
    async def check():
        started, gate = asyncio.Event(), asyncio.Event()
        async def sources():
            started.set()
            await gate.wait()
        async def idle():
            await asyncio.Event().wait()
        monkeypatch.setattr(source_startup, 'start_source_services', sources)
        monkeypatch.setattr(main, 'start_db_polling', lambda **kwargs: [])
        monkeypatch.setattr(main, 'status_refresh_loop', idle)
        monkeypatch.setattr(main.backend_diagnostics, 'monitor_event_loop', idle)
        monkeypatch.setattr(main, 'get_access_verifier', lambda: SimpleNamespace(settings=SimpleNamespace(mode='off')))
        context = main.lifespan(main.app)
        await asyncio.wait_for(context.__aenter__(), .5)
        try:
            await asyncio.wait_for(started.wait(), .5)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url='http://test') as client:
                response = await asyncio.wait_for(client.get('/api/v1/health'), .5)
            assert response.status_code == 200
            assert not gate.is_set()
        finally:
            await context.__aexit__(None, None, None)
    asyncio.run(check())
