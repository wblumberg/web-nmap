"""Shared track discovery and GeoJSON delivery for NHC and Ensemble Tracker."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime
import json

from sqlalchemy import text

from backend.weather_definitions.atcf import FAMILIES, technique_info
from .engine import get_engine


def truth(value):
    return value is True or str(value).lower() in {'true', '1', 'yes'}


def track_where(source_id, params=None):
    params = params or {}
    clauses, bind = ['source_id = :source_id', 'geom IS NOT NULL'], {'source_id': source_id}
    for name in ('storm_id', 'basin', 'model'):
        if params.get(name):
            clauses.append(f'{name} = :{name}')
            bind[name] = str(params[name]).upper()
    for name in ('family', 'role', 'storm_uid'):
        if params.get(name):
            clauses.append(f"raw_record->>'{name}' = :{name}")
            bind[name] = params[name]
    if params.get('model_prefix'):
        clauses.append("model LIKE :model_prefix ESCAPE '\\'")
        bind['model_prefix'] = str(params['model_prefix']).upper().replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_') + '%'
    if truth(params.get('exclude_best')):
        clauses.append("model <> 'BEST'")
    if truth(params.get('forecast_only')):
        clauses.extend(["model NOT IN ('BEST', 'CARQ', 'WRNG')", 'fhr >= 0'])
    if truth(params.get('members_only')):
        clauses.append("raw_record->>'role' IN ('control', 'perturbed')")
    if params.get('cycle'):
        cycle = params['cycle']
        if isinstance(cycle, str):
            cycle = datetime.strptime(cycle, '%Y%m%d%H')
            from datetime import timezone
            cycle = cycle.replace(tzinfo=timezone.utc)
        clauses.append('cycle_time = :cycle_time')
        bind['cycle_time'] = cycle
    return ' WHERE ' + ' AND '.join(clauses), bind


def _json(value, default):
    return json.loads(value) if isinstance(value, str) else value if value is not None else default


def point_feature(row):
    row = dict(row)
    metadata = _json(row.pop('metadata', None), {})
    row.update({**technique_info(row['model']), **{k: v for k, v in metadata.items() if v is not None}})
    lon, lat = float(row.pop('lon')), float(row.pop('lat'))
    row['season'] = metadata.get('season')
    for key in ('cycle_time', 'valid_time'):
        if hasattr(row.get(key), 'isoformat'):
            row[key] = row[key].isoformat()
    return {'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [lon, lat]}, 'properties': row}


def _segments(points):
    """Split only rendering geometry at the dateline; actual forecasts stay intact."""
    segments = [[points[0]]]
    for point in points[1:]:
        previous = segments[-1][-1]
        x1, y1 = previous['geometry']['coordinates']
        x2, y2 = point['geometry']['coordinates']
        if abs(x2-x1) > 180:
            unwrapped = x2 + (360 if x2 < x1 else -360)
            boundary = 180 if unwrapped > x1 else -180
            fraction = (boundary-x1)/(unwrapped-x1)
            lat = y1 + fraction*(y2-y1)
            # Seam vertices are map geometry, never forecast-point records.
            a, b = previous['properties'].get('max_wind_kt'), point['properties'].get('max_wind_kt')
            wind = a + fraction*(b-a) if a is not None and b is not None else None
            seam = {'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [boundary, lat]},
                    'properties': {'max_wind_kt': wind, 'fhr': None, 'valid_time': None, 'render_seam': True}}
            segments[-1].append(seam)
            segments.append([{**seam, 'geometry': {'type': 'Point', 'coordinates': [-boundary, lat]}}])
        segments[-1].append(point)
    return segments


def tracks_geojson(rows, *, fhr=None, bbox=None):
    points = [point_feature(row) for row in rows]
    if fhr is not None:
        features = points
    else:
        grouped = defaultdict(dict)
        for point in points:
            p = point['properties']
            key = (p.get('storm_uid') or p['storm_id'], p['basin'], p['model'], p['cycle_time'], p.get('origin'))
            grouped[key][p['fhr']] = point
        features = []
        for group in grouped.values():
            track = sorted(group.values(), key=lambda p: p['properties']['fhr'])
            start, end = track[0]['properties'], track[-1]['properties']
            parts = _segments(track)
            winds = [p['properties']['max_wind_kt'] for p in track if p['properties']['max_wind_kt'] is not None]
            pressures = [p['properties']['min_pressure_mb'] for p in track if p['properties']['min_pressure_mb'] is not None]
            for index, segment in enumerate(parts):
                coords = [p['geometry']['coordinates'] for p in segment]
                props = {**start, 'start_valid_time': start['valid_time'], 'end_valid_time': end['valid_time'],
                         'fhr_min': start['fhr'], 'fhr_max': end['fhr'], 'point_count': len(track),
                         'max_wind_kt': max(winds) if winds else None, 'min_pressure_mb': min(pressures) if pressures else None,
                         'wind_kt_array': [p['properties']['max_wind_kt'] for p in segment],
                         'forecast_points': [{'coordinates': p['geometry']['coordinates'], **p['properties']} for p in segment
                                             if not p['properties'].get('render_seam')],
                         'segment_index': index, 'segment_count': len(parts)}
                features.append({'type': 'Feature', 'geometry': {'type': 'LineString', 'coordinates': coords} if len(coords) > 1
                                 else {'type': 'Point', 'coordinates': coords[0]}, 'properties': props})
    if bbox:
        from shapely.geometry import shape, box
        features = [f for f in features if shape(f['geometry']).intersects(box(*bbox))]
    return {'type': 'FeatureCollection', 'features': features}


async def query_atcf_tracks_geojson(source_id, cycle_time, fhr=None, storm_id=None, basin=None,
                                   model=None, model_prefix=None, exclude_best=False, bbox=None,
                                   engine=None, **filters):
    params = {**filters, 'cycle': cycle_time, 'storm_id': storm_id, 'basin': basin, 'model': model,
              'model_prefix': model_prefix, 'exclude_best': exclude_best}
    where, bind = track_where(source_id, params)
    if fhr is not None:
        where += ' AND fhr = :fhr'
        bind['fhr'] = int(fhr)
    sql = text('''SELECT source_id, cycle_time, valid_time, fhr, basin, storm_id, storm_name, model,
        advisory_num, max_wind_kt, min_pressure_mb, ST_X(geom) AS lon, ST_Y(geom) AS lat,
        jsonb_build_object('family', raw_record->'family', 'role', raw_record->'role',
            'member', raw_record->'member', 'technique_label', raw_record->'technique_label',
            'origin', raw_record->'origin', 'season', raw_record->'season',
            'storm_uid', raw_record->'storm_uid', 'wind_radii', raw_record->'wind_radii') AS metadata
        FROM atcf_tracks''' + where + ' ORDER BY basin, storm_id, model, fhr, id')
    async with (engine or get_engine()).connect() as conn:
        rows = (await conn.execute(sql, bind)).mappings().all()
    return tracks_geojson(rows, fhr=fhr, bbox=bbox)


async def query_track_options(source_id, params=None, engine=None):
    where, bind = track_where(source_id, params)
    sql = text('''SELECT DISTINCT basin, storm_id, storm_name, model,
        raw_record->>'storm_uid' AS storm_uid, raw_record->>'family' AS family,
        raw_record->>'role' AS role, raw_record->>'technique_label' AS technique_label
        FROM atcf_tracks''' + where + ' ORDER BY basin, storm_id, model')
    async with (engine or get_engine()).connect() as conn:
        rows = (await conn.execute(sql, bind)).mappings().all()
    storms, models, families = {}, {}, {}
    for row in rows:
        info = technique_info(row['model'], row['family'])
        family = row['family'] or info['family']
        uid = row['storm_uid'] or row['storm_id']
        name = row['storm_name']
        suffix = ' · '+FAMILIES.get(family, family) if ':' in uid else ''
        storms[uid] = {'id': uid, 'storm_id': row['storm_id'], 'basin': row['basin'],
                       'label': f"{row['storm_id']}{' · '+name if name else ''}{suffix}"}
        models[row['model']] = {'id': row['model'], 'family': family,
                               'role': row['role'] or info['role'],
                               'label': row['technique_label'] or info['technique_label']}
        families[family] = {'id': family, 'label': FAMILIES.get(family, family)}
    return {'source_id': source_id, 'basins': sorted({r['basin'] for r in rows}),
            'tracks': [{**dict(r), 'storm_uid': r['storm_uid'] or r['storm_id'],
                        'family': r['family'] or technique_info(r['model'])['family'],
                        'role': r['role'] or technique_info(r['model'])['role']} for r in rows],
            'storms': sorted(storms.values(), key=lambda s: s['id']),
            'families': sorted(families.values(), key=lambda s: s['label']),
            'models': sorted(models.values(), key=lambda s: s['id'])}
