"""Exercise sparse SHEF updates with compressed history on real TimescaleDB.

SURFACE_TEST_DSN enables this test. Its schema, data and compression changes
are isolated in a transaction that is always rolled back.
"""
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import os
from types import SimpleNamespace
import uuid

import pytest


@pytest.mark.skipif(not os.environ.get('SURFACE_TEST_DSN'), reason='requires TimescaleDB/PostGIS')
def test_sparse_shef_updates_prune_unrelated_compressed_history():
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine
    from backend.ingest_pipelines.common.decoders.surface import decode_product
    from backend.ingest_pipelines.observations.surface.run import insert_rows

    async def run():
        engine = create_async_engine(os.environ['SURFACE_TEST_DSN'])
        schema = 'surface_plan_test_' + uuid.uuid4().hex
        try:
            async with engine.connect() as conn:
                transaction = await conn.begin()
                try:
                    await conn.execute(text("SET LOCAL statement_timeout = '20s'"))
                    await conn.execute(text(f'CREATE SCHEMA {schema}'))
                    await conn.execute(text(f'SET LOCAL search_path = {schema}, public'))
                    await conn.execute(text('''
                        CREATE TABLE points (
                            id BIGSERIAL NOT NULL, source_id TEXT NOT NULL,
                            station_id TEXT NOT NULL, valid_time TIMESTAMPTZ NOT NULL,
                            geom GEOMETRY(POINT,4326) NOT NULL, properties JSONB,
                            PRIMARY KEY (id, valid_time)
                        )
                    '''))
                    await conn.execute(text("SELECT create_hypertable('points', 'valid_time', chunk_time_interval => INTERVAL '1 day')"))
                    await conn.execute(text('''
                        CREATE UNIQUE INDEX surface_identity ON points
                        (source_id, station_id, valid_time)
                        WHERE properties->>'ingest_decoder' = 'python-surface-v1'
                    '''))
                    await conn.execute(text('''
                        ALTER TABLE points SET (timescaledb.compress,
                            timescaledb.compress_segmentby = 'source_id',
                            timescaledb.compress_orderby = 'valid_time DESC')
                    '''))
                    await conn.execute(text('''
                        INSERT INTO points (source_id, station_id, valid_time, geom, properties)
                        VALUES ('HISTORY', 'OLD', '2026-10-01', ST_SetSRID(ST_MakePoint(0,0),4326), '{}')
                    '''))
                    await conn.execute(text("SELECT compress_chunk(chunk) FROM show_chunks('points') chunk"))
                    # This deliberately creates the plan that broke marine
                    # batches; the writer must scope its own planning fix.
                    await conn.execute(text('SET LOCAL plan_cache_mode = force_generic_plan'))
                    stations = {'TEST1': SimpleNamespace(latitude=41.0, longitude=-85.0, altitude=None)}
                    rows = decode_product(
                        b'.A TEST1 20261123 Z DH2300/HGIRG 2.5\n'
                        b'.A TEST1 20261123 Z DH2300/TWIRA 48.02\n'
                        b'.AR TEST1 20261123 Z DH2300/HGIRG 3.5\n',
                        'marine', datetime(2026, 11, 23, 23, 5, tzinfo=timezone.utc),
                        shef_stations=stations)
                    # Separate messages in separate bulletins produce sparse
                    # rows, as the real mixed hourly archives do.
                    original, = decode_product(
                        b'.A TEST1 20261123 Z DH2300/HGIRG 2.5\n',
                        'marine', datetime(2026, 11, 23, 23, 5, tzinfo=timezone.utc),
                        shef_stations=stations)

                    class BoundEngine:
                        @asynccontextmanager
                        async def begin(self):
                            yield conn

                    await insert_rows(BoundEngine(), [original, *rows])
                    await insert_rows(BoundEngine(), [original, *rows])
                    result = (await conn.execute(text("SELECT properties FROM points WHERE source_id='SHEF'"))).scalars().all()
                    assert len(result) == 1
                    assert result[0]['stage_ft'] == 3.5
                    assert result[0]['water_tmpf'] == 48.02
                    assert len(result[0]['shef']) == 2
                finally:
                    await transaction.rollback()
        finally:
            await engine.dispose()

    asyncio.run(run())
