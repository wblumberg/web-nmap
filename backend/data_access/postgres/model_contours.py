"""Transactional TimescaleDB contour publication and exact-run retrieval."""
import json
from datetime import datetime, timezone
from .config import get_db_dsn


def connect():
    import psycopg
    return psycopg.connect(get_db_dsn().replace('postgresql+asyncpg://', 'postgresql://'), connect_timeout=10)


def write_frame(conn, frame):
    identity = (frame['init_time'], frame['source_id'], frame['product_id'], frame['lead_seconds'])
    # All segments and the readiness record commit together, including empty
    # contour frames. Concurrent retries of the same frame serialize here.
    with conn.transaction():
        conn.execute('SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))', ('|'.join(map(str, identity)),))
        old = conn.execute('SELECT signature FROM model_contour_frames WHERE '
            'init_time=%s AND source_id=%s AND product_id=%s AND lead_seconds=%s', identity).fetchone()
        if old and old[0] == frame['signature']:
            return False
        conn.execute('DELETE FROM model_contours WHERE init_time=%s AND source_id=%s AND product_id=%s AND lead_seconds=%s', identity)
        for row in frame['contours']:
            if not row['coordinates']:
                continue
            conn.execute('INSERT INTO model_contours '
                '(init_time,source_id,product_id,lead_seconds,member_id,statistic,level_value,geom) '
                'VALUES (%s,%s,%s,%s,%s,%s,%s,ST_SetSRID(ST_GeomFromGeoJSON(%s),4326))',
                (*identity, row['member_id'], row['statistic'], row['level'],
                 json.dumps({'type': 'MultiLineString', 'coordinates': row['coordinates']}, allow_nan=False)))
        conn.execute('INSERT INTO model_contour_frames '
            '(init_time,source_id,product_id,lead_seconds,valid_time,signature,metadata) '
            'VALUES (%s,%s,%s,%s,%s,%s,%s::jsonb) ON CONFLICT '
            '(init_time,source_id,product_id,lead_seconds) DO UPDATE SET '
            'valid_time=EXCLUDED.valid_time,signature=EXCLUDED.signature,metadata=EXCLUDED.metadata',
            (*identity, frame['valid_time'], frame['signature'], json.dumps(frame['metadata'], allow_nan=False)))
    return True


def parse_cycle(cycle):
    return datetime.strptime(cycle, '%Y%m%d%H').replace(tzinfo=timezone.utc)


async def read_frame(source_id, product_id, cycle, fhr, engine=None, *, geometry_text=False):
    from sqlalchemy import text
    from .engine import get_engine
    params = {'source': source_id, 'product': product_id, 'cycle': parse_cycle(cycle), 'lead': round(fhr * 3600)}
    # A single statement gives both metadata and contours one MVCC snapshot.
    geometry_sql = 'ST_AsGeoJSON(c.geom, 7)' + ('' if geometry_text else '::json')
    sql = text(f'''SELECT f.metadata, f.valid_time, c.member_id, c.statistic, c.level_value,
        {geometry_sql} AS geometry
        FROM model_contour_frames f LEFT JOIN model_contours c USING
            (init_time,source_id,product_id,lead_seconds)
        WHERE f.source_id=:source AND f.product_id=:product AND f.init_time=:cycle AND f.lead_seconds=:lead
        ORDER BY c.statistic,c.member_id,c.level_value''')
    async with (engine or get_engine()).connect() as conn:
        rows = (await conn.execute(sql, params)).mappings().all()
    if not rows:
        return None
    return {'type': 'FeatureCollection', 'source_id': source_id, 'product_id': product_id,
        'cycle': cycle, 'fhr': fhr, 'valid_time': rows[0]['valid_time'].isoformat(),
        'metadata': rows[0]['metadata'], 'features': [
            {'type': 'Feature', 'geometry': row['geometry'], 'properties': {
                'member_id': row['member_id'], 'statistic': row['statistic'],
                'level': row['level_value'], 'units': row['metadata']['units'],
                'pressure_hpa': row['metadata'].get('pressure_hpa'),
            }} for row in rows if row['geometry'] is not None]}


async def list_cycles(source_id, product_id, *, after=None, before=None, limit=100, engine=None):
    from sqlalchemy import text
    from .engine import get_engine
    async with (engine or get_engine()).connect() as conn:
        rows = (await conn.execute(text('''SELECT init_time, array_agg(lead_seconds ORDER BY lead_seconds) AS leads
            FROM model_contour_frames WHERE source_id=:source AND product_id=:product
            AND (CAST(:after AS timestamptz) IS NULL OR init_time>=:after)
            AND (CAST(:before AS timestamptz) IS NULL OR init_time<=:before)
            GROUP BY init_time ORDER BY init_time DESC LIMIT :limit'''),
            {'source': source_id, 'product': product_id, 'after': after, 'before': before, 'limit': limit})).mappings().all()
    result = []
    for row in rows:
        hours = [value / 3600 for value in row['leads']]
        cycle = row['init_time'].strftime('%Y%m%d%H')
        result.append({'cycle': cycle, 'cycle_time': row['init_time'].isoformat(),
            'fhrs': hours, 'fhr_min': min(hours), 'fhr_max': max(hours), 'fhr_count': len(hours),
            'keys': [f'{cycle}_f{h:g}' for h in hours]})
    return result
