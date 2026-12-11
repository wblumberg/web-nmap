"""Opt-in real TimescaleDB/PostGIS round trip in an isolated disposable schema."""
import asyncio
import copy
import os
from pathlib import Path
import uuid
import pytest
from sqlalchemy.ext.asyncio import create_async_engine
from backend.api.tests.test_model_contours import sample
from backend.ingest_pipelines.forecasts.model_contours import extract_frame
from backend.data_access.postgres.model_contours import connect, write_frame, read_frame, list_cycles
from backend.data_access.postgres.config import get_db_dsn


@pytest.mark.skipif(os.getenv('WEBNMAP_TEST_DB') != '1', reason='Requires explicit local database test opt-in')
def test_timescale_contour_round_trip():
    schema = 'contour_test_' + uuid.uuid4().hex
    conn = connect(); conn.autocommit = True
    try:
        conn.execute(f'CREATE SCHEMA {schema}')
        conn.execute(f'SET search_path TO {schema},public')
        migration = Path(__file__).resolve().parents[2] / 'storage/database/migrations/018_model_contours.sql'
        conn.execute(migration.read_text())
        ds, cfg = sample()
        frame = extract_frame(ds, cfg['source_id'], 'height_500hpa', 0)
        assert write_frame(conn, frame) is True
        assert write_frame(conn, frame) is False
        async def check():
            engine = create_async_engine(get_db_dsn(), connect_args={'server_settings': {'search_path': f'{schema},public'}})
            try:
                fc = await read_frame(cfg['source_id'], 'height_500hpa', '2026120300', 6, engine)
                assert len(fc['features']) == 9
                assert isinstance(fc['features'][0]['geometry'], dict)
                raw = await read_frame(cfg['source_id'], 'height_500hpa', '2026120300', 6, engine, geometry_text=True)
                import json
                assert json.loads(raw['features'][0]['geometry']) == fc['features'][0]['geometry']
                assert {f['properties']['statistic'] for f in fc['features']} == {'member','mean'}
                cycles = await list_cycles(cfg['source_id'], 'height_500hpa', engine=engine)
                assert cycles[0]['fhrs'] == [6]
                assert await read_frame(cfg['source_id'], 'height_500hpa', '2026120300', 9, engine) is None
                empty = copy.deepcopy(frame); empty['signature'] = 'empty'; empty['contours'] = []
                assert write_frame(conn, empty) is True
                fc = await read_frame(cfg['source_id'], 'height_500hpa', '2026120300', 6, engine)
                assert fc is not None and fc['features'] == []
                assert conn.execute('SELECT count(*) FROM model_contours').fetchone()[0] == 0
            finally:
                await engine.dispose()
        asyncio.run(check())
    finally:
        conn.execute('SET search_path TO public')
        conn.execute(f'DROP SCHEMA IF EXISTS {schema} CASCADE')
        conn.close()
