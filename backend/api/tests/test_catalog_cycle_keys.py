"""Cycle discovery provides the same frame keys as forecast-hour discovery."""
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import threading

from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend.api.routers import catalog


def test_cycle_frame_keys_match_fhrs_and_inventory_stays_off_loop():
    threads = []
    def forecast_hours(cycle, variables=None):
        return [0, .25, 1] if not variables else [.25, 1]
    def cycle_inventory(cycle, variables=None):
        threads.append(threading.current_thread().name)
        return {'field_hours': {'test': [.25, 1]}}
    source = SimpleNamespace(source_id='KEY_TEST', cycle_regex=True,
        forecast_hours=forecast_hours, cycle_inventory=cycle_inventory)
    times = [SimpleNamespace(cycle='2026120200', fhr=None,
        valid_time=datetime(2026, 12, 2, tzinfo=timezone.utc), key='20261202_0000')]
    app = FastAPI()
    app.include_router(catalog.router, prefix='/catalog')
    with patch.object(catalog, 'get_source', return_value=source), \
         patch.object(catalog, 'list_times_cached', new=AsyncMock(return_value=times)), \
         TestClient(app) as client:
        cycles = client.get('/catalog/KEY_TEST/cycles?variables=test').json()['cycles'][0]
        hours = client.get('/catalog/KEY_TEST/cycles/2026120200/fhrs?variables=test').json()
    assert cycles['fhrs'] == hours['fhrs'] == [.25, 1]
    assert cycles['keys'] == hours['keys'] == ['2026120200_f0.25', '2026120200_f001']
    assert all(name.startswith('inventory') for name in threads)
