"""Public NOAA fixtures plus isolated PostgreSQL/PostGIS integration contracts."""
import asyncio
from dataclasses import replace
from datetime import datetime, timezone
import gzip
import json
import os
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from backend.weather_definitions.atcf import technique_info
from backend.ingest_pipelines.observations.cyclones import feeds, writer
from backend.data_access.postgres import atcf_sql

FIXTURES = Path(__file__).parent / 'fixtures' / 'atcf'
SOURCES = json.loads((FIXTURES / 'sources.json').read_text())


def fixture_points(record):
    remote = feeds.RemoteFile(record['url'], record.get('family'), record['cycle'], record.get('season'))
    return feeds.parse_document((FIXTURES/record['fixture']).read_bytes(), record['source_id'], remote)[0]


@pytest.mark.parametrize('record', SOURCES, ids=lambda r: r['fixture'])
def test_public_noaa_records_preserve_positions_and_radius_rows(record):
    points = fixture_points(record)
    consolidated = writer.consolidate_points(points)
    assert points and consolidated
    assert sum(len(p.raw_record['records']) for p in consolidated) == len({p.raw_record['line'] for p in points})
    for point in consolidated:
        assert -180 <= point.lon < 180 and -90 <= point.lat <= 90
        assert point.valid_time.timestamp() == point.cycle_time.timestamp() + point.fhr*3600
        assert point.raw_record['origin'] == record['url']
        assert point.raw_record['family'] == record.get('family', point.raw_record['family'])
        assert all(len(radius['radii_nm']) == 4 for radius in point.raw_record['wind_radii'])
        assert point.raw_record['season'] == record.get('season')


@pytest.mark.parametrize('code,family,role,member', [
    ('AC00','gefs','control',0),('AP01','gefs','perturbed',1),('AEMN','gefs','mean',None),
    ('CC00','cmce','control',0),('CP01','cmce','perturbed',1),('NC00','fens','control',0),
    ('NP01','fens','perturbed',1),('A000','aigefs','control',0),('A030','aigefs','perturbed',30),
    ('AHMN','hgefs','mean',None),('AGFS','aigfs','deterministic',None),('OFCL','other','deterministic',None),
])
def test_member_identities(code, family, role, member):
    info = technique_info(code)
    assert (info['family'],info['role'],info['member']) == (family,role,member)


def test_extended_variants_replace_compact_files_without_losing_means():
    names = ['a000.t00z.cyclone.trackatcfunix','a000p.t00z.cyclone.trackatcfunix',
             'aimn.t00z.cyclone.trackatcfunix','aimn.t00z.cyclone.trackspread',
             'agfs.t00z.cyclone.trackatcfunix','agfsp.t00z.cyclone.trackatcfunix']
    assert feeds.track_variants(names) == [names[1], names[5], names[2]]


@pytest.mark.parametrize('mutate', [lambda s:s.rstrip(), lambda s:s.replace(' 53S','999S',1),
                                    lambda s:s.replace('2026120418','2026120412',1)])
def test_incomplete_corrupt_wrong_cycle_files_fail_before_publication(mutate):
    record = next(r for r in SOURCES if r['fixture'].startswith('gefs-ac00'))
    body = (FIXTURES/record['fixture']).read_text()
    remote = feeds.RemoteFile(record['url'], 'gefs', record['cycle'])
    with pytest.raises(ValueError):
        feeds.parse_document(mutate(body).encode(), 'ENSEMBLE_TRACKER', remote)


def test_missing_values_negative_leads_and_longitudes():
    p = writer._parse_line('AL, 90, 2026101918, 01, CARQ, -6, 100N, 1900E, 0, -999', 'TEST')
    assert p.lon == -170 and p.fhr == -6
    assert p.max_wind_kt is None and p.min_pressure_mb is None
    assert p.raw_record['role'] == 'analysis'
    for position in ['999N, 0100E', '100E, 0100E', '100N, NaNE', '100N, 9999W']:
        assert writer._parse_line(f'AL, 90, 2026101918, 01, AP01, 6, {position}', 'TEST') is None


class Response:
    def __init__(self, content=b'', code=200, headers=None):
        self.content, self.status_code, self.headers = content, code, headers or {}
        self.text = content.decode(errors='replace')
    def raise_for_status(self):
        if self.status_code >= 400:
            import requests
            raise requests.HTTPError(str(self.status_code), response=self)
    def iter_content(self, _):
        yield self.content
    def __enter__(self): return self
    def __exit__(self, *args): pass


def test_http_state_only_advances_after_committed_publication(tmp_path, monkeypatch):
    record = next(r for r in SOURCES if r['fixture'].startswith('gefs-ac00'))
    body = (FIXTURES/record['fixture']).read_bytes()
    remote = feeds.RemoteFile(record['url'], 'gefs', record['cycle'])
    args = feeds.parser('tracker').parse_args(['--state-root', str(tmp_path)])
    calls = []
    session = SimpleNamespace(get=lambda *a, **kw: (calls.append(kw) or Response(body, headers={'ETag':'v1'})))
    async def failed(*a, **kw): raise RuntimeError('database unavailable')
    monkeypatch.setattr(feeds, '_ingest_points', failed)
    with pytest.raises(RuntimeError): feeds.ingest_file(session, remote, args, {})
    assert not list(tmp_path.rglob('*.json'))
    async def committed(*a, **kw): return 2, 1
    monkeypatch.setattr(feeds, '_ingest_points', committed)
    assert feeds.ingest_file(session, remote, args, {}) == 2
    assert feeds.ingest_file(session, remote, args, {}) == 0  # provider ignores conditional GET
    assert calls[-1]['headers'] == {'If-None-Match':'v1'}
    assert len(list(tmp_path.rglob('*.json'))) == 1
    session.get = lambda *a, **kw: Response(code=304)
    assert feeds.ingest_file(session, remote, args, {}) == 0


def test_dry_run_does_not_download_or_create_state(tmp_path):
    session = SimpleNamespace(get=lambda *a, **kw: pytest.fail('unexpected download'))
    args = feeds.parser('tracker').parse_args(['--state-root', str(tmp_path/'state'), '--dry-run'])
    assert feeds.ingest_file(session, feeds.RemoteFile('https://example.test/track'), args, {}) == 0
    assert not (tmp_path/'state').exists()


@pytest.fixture
def database():
    """Opt-in database, fresh schema per test. Never use TIMESCALE_CONN implicitly."""
    dsn = os.environ.get('WEBNMAP_ATCF_TEST_DSN')
    if not dsn:
        pytest.skip('Set WEBNMAP_ATCF_TEST_DSN to a disposable PostGIS database')
    import uuid
    schema = 'atcf_test_' + uuid.uuid4().hex
    admin = create_async_engine(dsn, poolclass=NullPool)
    async def setup():
        async with admin.begin() as conn:
            await conn.execute(text(f'CREATE SCHEMA {schema}'))
    asyncio.run(setup())
    engine = create_async_engine(dsn, poolclass=NullPool, connect_args={'server_settings':{'search_path':schema+',public'}})
    async def tables():
        sql = (Path(__file__).parents[2]/'storage/database/migrations/007_create_atcf_tracks.sql').read_text()
        async with engine.begin() as conn:
            for statement in sql.split(';'):
                if 'timescaledb' in statement or 'create_hypertable' in statement:
                    continue
                if statement.strip(): await conn.execute(text(statement))
    asyncio.run(tables())
    yield engine
    async def cleanup():
        await engine.dispose()
        async with admin.begin() as conn: await conn.execute(text(f'DROP SCHEMA {schema} CASCADE'))
        await admin.dispose()
    asyncio.run(cleanup())


def test_postgis_idempotent_revisions_feed_isolation_and_rollback(database):
    async def scenario():
        record = next(r for r in SOURCES if r['fixture'].startswith('gefs-ac00'))
        points = fixture_points(record)
        origin = record['url']
        count, _ = await writer._ingest_points(points, False, engine=database, origin=origin)
        assert count == 2
        assert (await writer._ingest_points(points, False, engine=database, origin=origin))[0] == 0
        nhc = [replace(p, source_id='ATCF_TRACKS', raw_record={**p.raw_record,'origin':'nhc'}) for p in points]
        await writer._ingest_points(nhc, False, engine=database, origin='nhc')
        revised = [replace(points[0], max_wind_kt=80, raw_record={**points[0].raw_record,
                   'line':points[0].raw_record['line'].replace(' 72,',' 80,')})]
        assert (await writer._ingest_points(revised, False, engine=database, origin=origin))[0] == 1
        cycle = points[0].cycle_time
        tracker = await atcf_sql.query_atcf_tracks_geojson('ENSEMBLE_TRACKER', cycle, fhr=0, engine=database)
        assert tracker['features'][0]['properties']['max_wind_kt'] == 80
        assert not (await atcf_sql.query_atcf_tracks_geojson('ENSEMBLE_TRACKER', cycle, fhr=6, engine=database))['features']
        assert len((await atcf_sql.query_atcf_tracks_geojson('ATCF_TRACKS', cycle, engine=database))['features']) == 1
        async with database.begin() as conn:
            await conn.execute(text('ALTER TABLE atcf_tracks ADD CHECK(max_wind_kt <= 500)'))
        with pytest.raises(Exception):
            await writer._ingest_points([replace(revised[0], max_wind_kt=1000,
                raw_record={**revised[0].raw_record,'line':'invalid revision'})], False, engine=database, origin=origin)
        tracker = await atcf_sql.query_atcf_tracks_geojson('ENSEMBLE_TRACKER', cycle, fhr=0, engine=database)
        assert tracker['features'][0]['properties']['max_wind_kt'] == 80
    asyncio.run(scenario())


def test_multi_file_cli_batch_uses_one_loop_for_its_connection_pool(database, tmp_path, monkeypatch):
    scopes = []
    class RecordingWork(feeds.telemetry.Work):
        def __enter__(self):
            scopes.append(self)
            return super().__enter__()
    monkeypatch.setattr(feeds.telemetry, 'Work', RecordingWork)
    async def schema_name():
        async with database.connect() as conn:
            return await conn.scalar(text('SELECT current_schema()'))
    schema = asyncio.run(schema_name())
    pooled = create_async_engine(database.url, connect_args={'server_settings': {'search_path': schema+',public'}})
    monkeypatch.setattr(feeds, 'get_engine', lambda: pooled)
    files = [FIXTURES / r['fixture'] for r in SOURCES if r['fixture'].startswith(('gefs-ac00','gefs-ap01'))]
    args = feeds.parser('tracker').parse_args(['--state-root',str(tmp_path), '--family','gefs',
        *[value for path in files for value in ['--input-file', str(path)]]])
    assert feeds.run(args) == 0
    assert feeds.run(args) == 0  # a second batch starts cleanly after pool disposal
    async def count():
        async with database.connect() as conn:
            return await conn.scalar(text('SELECT count(*) FROM atcf_tracks'))
    assert asyncio.run(count()) == 4
    # Database writes must mark the enclosing fetch/parse scope productive,
    # rather than counting only the database portion in a detached context.
    assert sum(scope.changed and scope.parent is not None for scope in scopes) == 2
    assert sum(scope.changed and scope.parent is None for scope in scopes) == 2


def test_extended_file_supersedes_previously_ingested_compact_snapshot(database):
    async def scenario():
        compact = next(r for r in SOURCES if r['fixture'].startswith('aigefs-a000.'))
        extended = next(r for r in SOURCES if r['fixture'].startswith('aigefs-a000p.'))
        for record in [compact, extended]:
            await writer._ingest_points(fixture_points(record), False, engine=database, origin=record['url'])
        async with database.connect() as conn:
            rows = (await conn.execute(text('SELECT raw_record FROM atcf_tracks'))).all()
        assert rows and all(r[0]['origin'] == extended['url'] for r in rows)
        assert len(rows) == len(writer.consolidate_points(fixture_points(extended)))
    asyncio.run(scenario())


def test_postgis_catalog_and_geometry_routes(database, monkeypatch):
    from fastapi import FastAPI
    from backend.api.routers import catalog, geometries
    from backend.api.sources.types.db_source import CycloneTrackDBSource
    from backend.api.sources import registry
    source = CycloneTrackDBSource('ENSEMBLE_TRACKER','Fixture tracker')
    source._engine = database
    monkeypatch.setitem(registry.SOURCES, source.source_id, source)
    monkeypatch.setattr(atcf_sql, 'get_engine', lambda: database)
    app = FastAPI()
    app.include_router(catalog.router, prefix='/catalog')
    app.include_router(geometries.router, prefix='/geometries')
    async def scenario():
        records = [r for r in SOURCES if r['fixture'].startswith(('gefs-ac00','gefs-ap01','gefs-aemn'))]
        for record in records:
            await writer._ingest_points(fixture_points(record), False, engine=database, origin=record['url'])
        cycle = records[0]['cycle']
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            r = await client.get('/catalog/ENSEMBLE_TRACKER/cycles?family=gefs&members_only=true')
            assert r.status_code == 200 and r.json()['cycles'][0]['fhrs'] == [0,6]
            r = await client.get(f'/catalog/ENSEMBLE_TRACKER/cycles/{cycle}/fhrs?role=control')
            assert r.status_code == 200 and r.json()['fhrs'] == [0,6]
            r = await client.get(f'/catalog/ENSEMBLE_TRACKER/track_options?cycle={cycle}')
            assert {m['id'] for m in r.json()['models']} == {'AC00','AP01','AEMN'}
            assert {m['role'] for m in r.json()['models']} == {'control','perturbed','mean'}
            r = await client.get('/geometries/ENSEMBLE_TRACKER/features?family=gefs&members_only=true')
            assert r.status_code == 200
            assert {f['properties']['model'] for f in r.json()['features']} == {'AC00','AP01'}
            assert all(f['geometry']['type'] == 'LineString' for f in r.json()['features'])
            r = await client.get(f'/geometries/ENSEMBLE_TRACKER/features?cycle={cycle}&fhr=6&role=mean')
            assert len(r.json()['features']) == 1
            assert r.json()['features'][0]['geometry']['type'] == 'Point'
            assert r.json()['features'][0]['properties']['model'] == 'AEMN'
            r = await client.get('/catalog/ENSEMBLE_TRACKER/cycles?model=MISSING')
            assert r.json()['cycles'] == []
            r = await client.get('/geometries/ENSEMBLE_TRACKER/features?model=MISSING')
            assert r.status_code == 404  # no silent fallback to another model's cycle
            r = await client.get('/geometries/ENSEMBLE_TRACKER/features?cycle=invalid')
            assert r.status_code == 400
            r = await client.get(f'/geometries/ENSEMBLE_TRACKER/features?key={cycle}_fbad')
            assert r.status_code == 400
    asyncio.run(scenario())


def test_dateline_geometry_does_not_invent_forecast_points():
    rows = []
    for h,lon,wind in [(0,179,40),(6,-179,None),(12,-175,55)]:
        rows.append(dict(source_id='TEST', cycle_time=datetime(2026,12,4,tzinfo=timezone.utc),
                         valid_time=datetime(2026,12,4,h,tzinfo=timezone.utc),fhr=h,basin='SP',storm_id='SP06',
                         storm_name=None,model='AP01',advisory_num=3,max_wind_kt=wind,min_pressure_mb=None,
                         lon=lon,lat=-10,metadata={'family':'gefs'}))
    fc = atcf_sql.tracks_geojson(rows)
    assert len(fc['features']) == 2
    assert sum(len(f['properties']['forecast_points']) for f in fc['features']) == 3
    for feature in fc['features']:
        coords = feature['geometry']['coordinates']
        assert all(abs(a[0]-b[0]) <= 180 for a,b in zip(coords,coords[1:]))
        assert len(coords) == len(feature['properties']['wind_kt_array'])
    points = atcf_sql.tracks_geojson(rows[1:2], fhr=6)
    assert len(points['features']) == 1 and points['features'][0]['geometry']['coordinates'][0] == -179
