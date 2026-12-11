"""Build the browser's county selection GeoJSON from the backend NWS shapefile.

Run with the backend Python environment:
    python -m tools.assets.build_county_reference
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import tempfile

import geopandas as gpd
import shapely
from shapely.geometry import mapping, shape

from backend.paths import PROJECT_ROOT, REFERENCE_ROOT
from backend.ingest_pipelines.common.geospatial import configure_proj_data

DEFAULT_SOURCE = REFERENCE_ROOT / 'geography/counties/c_18mr25.shp'
DEFAULT_OUTPUT = PROJECT_ROOT / 'frontend/public/assets/counties_select.geojson'


def _polygonal(geometry):
    geometry = shapely.make_valid(geometry)
    if geometry.geom_type in ('Polygon', 'MultiPolygon'):
        return geometry
    polygons = []
    for part in getattr(geometry, 'geoms', ()):
        if part.geom_type in ('Polygon', 'MultiPolygon'):
            polygons.append(part)
        elif part.geom_type == 'GeometryCollection':
            polygons.append(_polygonal(part))
    if not polygons:
        raise ValueError('County geometry has no polygonal area')
    return shapely.union_all(polygons)


def _rounded_geometry(geometry):
    def coordinates(values):
        if isinstance(values[0], (int, float)):
            return [round(value, 5) for value in values[:2]]
        return [coordinates(value) for value in values]
    original = mapping(geometry)
    rounded = {**original, 'coordinates': coordinates(original['coordinates'])}
    checked = shape(rounded)
    # Preserve full precision for rare slivers that rounding would collapse.
    return rounded if checked.is_valid and not checked.is_empty else original


def build_reference(source=DEFAULT_SOURCE, output=DEFAULT_OUTPUT, *, tolerance=0.0005):
    """Merge forecast-office county parts, reproject to WGS84, and publish atomically.

    Tolerance is in degrees (0 disables simplification). The small default
    reduces coastline detail for interactive picking while retaining topology.
    """
    source, output = Path(source), Path(output)
    if not 0 <= tolerance < 1:
        raise ValueError('Tolerance must be finite and between 0 and 1 degree')
    configure_proj_data()
    counties = gpd.read_file(source)
    required = {'FIPS', 'COUNTYNAME', 'STATE'}
    if not required.issubset(counties.columns):
        raise ValueError(f'County source must contain {sorted(required)}')
    if counties.crs is None:
        raise ValueError('County source is missing its coordinate reference system')
    counties = counties.to_crs('EPSG:4326')
    counties['FIPS'] = counties['FIPS'].astype(str).str.strip().str.zfill(5)
    if not counties['FIPS'].str.fullmatch(r'\d{5}').all():
        raise ValueError('County FIPS codes must contain five digits')
    features = []
    for fips, parts in counties.groupby('FIPS', sort=True):
        if parts['STATE'].nunique() != 1:
            raise ValueError(f'{fips}: conflicting county state codes')
        geometries = [_polygonal(geom) for geom in parts.geometry if geom is not None and not geom.is_empty]
        if not geometries:
            raise ValueError(f'{fips}: no county polygons')
        geometry = _polygonal(shapely.union_all(geometries))
        if tolerance:
            geometry = geometry.simplify(tolerance, preserve_topology=True)
        if geometry.is_empty or not geometry.is_valid:
            raise ValueError(f'{fips}: invalid county polygon after simplification')
        properties = {'FIPS': fips, 'COUNTYNAME': str(parts['COUNTYNAME'].iloc[0]), 'STATE': str(parts['STATE'].iloc[0])}
        if 'CWA' in parts:
            properties['CWA'] = ','.join(sorted(set(parts['CWA'].dropna().astype(str))))
        features.append({'type': 'Feature', 'id': fips, 'properties': properties,
            'geometry': _rounded_geometry(geometry)})
    if not features:
        raise ValueError('County source contains no features')
    result = {'type': 'FeatureCollection', 'features': features}
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=output.parent,
                prefix=f'.{output.name}.', suffix='.tmp', delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(result, stream, separators=(',', ':'), ensure_ascii=False, allow_nan=False)
            stream.write('\n')
        temporary.chmod(0o644)
        os.replace(temporary, output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return {'source_records': len(counties), 'counties': len(features), 'bytes': output.stat().st_size, 'output': str(output)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=DEFAULT_SOURCE)
    parser.add_argument('--output', type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument('--tolerance', type=float, default=0.0005, help='Simplification tolerance in degrees; 0 keeps full detail')
    args = parser.parse_args(argv)
    print(json.dumps(build_reference(args.source, args.output, tolerance=args.tolerance)))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
