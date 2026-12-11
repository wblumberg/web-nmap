"""Alert county geometry must load quietly and reach PostGIS as WGS84."""
import asyncio
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import geopandas as gpd
import pytest
from shapely.geometry import Polygon, shape

from backend.ingest_pipelines.observations.alerts.counties import counties_to_multipolygon
from backend.ingest_pipelines.observations.alerts.ingest import ingest_feature


@pytest.fixture
def projected_counties(tmp_path):
    frame = gpd.GeoDataFrame({'FIPS': ['01001', '01001']}, geometry=[
        Polygon([(0,0), (1,0), (1,1), (0,1)]),
        Polygon([(3,0), (4,0), (4,1), (3,1)]),
    ], crs='EPSG:4326').to_crs('EPSG:3857')
    path = tmp_path / 'counties.gpkg'
    frame.to_file(path, driver='GPKG')
    return path


def test_unactivated_python_loads_projected_counties_without_proj_errors(projected_counties):
    env = {key: value for key, value in os.environ.items() if key not in ('PROJ_DATA', 'PROJ_LIB')}
    result = subprocess.run([sys.executable, '-c', '''
import sys
from backend.ingest_pipelines.observations.alerts.counties import counties_to_multipolygon
geom = counties_to_multipolygon(sys.argv[1], ['01001'])
assert geom.geom_type == 'MultiPolygon'
assert all(abs(a-b) < 1e-6 for a,b in zip(geom.bounds, (0,0,4,1)))
''', str(projected_counties)], cwd=Path(__file__).resolve().parents[3],
        env=env, capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stderr
    assert 'PROJ:' not in result.stderr
    assert 'ERROR 1:' not in result.stderr


def test_alert_writer_receives_reprojected_county_geometry(projected_counties):
    submitted = []

    class CaptureEngine:
        @asynccontextmanager
        async def begin(self):
            yield self

        async def execute(self, sql, params):
            submitted.append(params)
            return SimpleNamespace(rowcount=1)

    feature = {'type': 'Feature', 'geometry': None, 'properties': {
        'id': 'county-projection-test', 'geocode': {'SAME': ['001001']},
        'sent': '2026-11-24T00:00:00Z', 'expires': '2026-11-24T01:00:00Z',
    }}
    assert asyncio.run(ingest_feature(feature, str(projected_counties), CaptureEngine())) == 'county-projection-test'
    params, = submitted
    geometry = shape(json.loads(params['geom_json']))
    assert geometry.bounds == pytest.approx((0,0,4,1), abs=1e-6)
    assert params['source'] == 'counties'
    assert json.loads(params['counties']) == ['01001']


def test_switching_county_references_does_not_reuse_the_previous_file(projected_counties, tmp_path):
    first = counties_to_multipolygon(str(projected_counties), ['01001'])
    other = tmp_path / 'other.geojson'
    gpd.GeoDataFrame({'GEOID': ['01001']}, geometry=[
        Polygon([(10,0), (11,0), (11,1), (10,1)]),
    ], crs='EPSG:4326').to_file(other, driver='GeoJSON')
    second = counties_to_multipolygon(str(other), ['01001'])
    assert first.bounds == pytest.approx((0,0,4,1), abs=1e-6)
    assert second.bounds == pytest.approx((10,0,11,1), abs=1e-6)
