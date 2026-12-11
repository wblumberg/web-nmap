"""County selection asset generation, split counties, and browser URL contract."""
import json
import stat

import geopandas as gpd
import pytest
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.testclient import TestClient
from shapely.geometry import Point, Polygon, shape

from tools.assets.build_county_reference import build_reference


def county_source(tmp_path):
    # A county split between two forecast offices and a second county with a hole.
    data = gpd.GeoDataFrame({
        'FIPS': ['01001', '01001', '01003'],
        'STATE': ['AL', 'AL', 'AL'],
        'COUNTYNAME': ['Example', 'Example', 'Other'],
        'CWA': ['BMX', 'HUN', 'MOB'],
    }, geometry=[
        Polygon([(0,0),(1,0),(1,1),(0,1)]),
        Polygon([(3,0),(4,0),(4,1),(3,1)]),
        Polygon([(5,0),(7,0),(7,2),(5,2)], holes=[[(5.5,.5),(6.5,.5),(6.5,1.5),(5.5,1.5)]]),
    ], crs='EPSG:4326')
    source = tmp_path/'source.geojson'
    data.to_file(source, driver='GeoJSON')
    return source


def test_split_counties_leading_zero_ids_holes_and_static_url(tmp_path):
    source = county_source(tmp_path)
    public = tmp_path/'public'
    output = public/'assets/counties_select.geojson'
    summary = build_reference(source, output, tolerance=0)
    assert summary['source_records'] == 3
    assert summary['counties'] == 2
    collection = json.loads(output.read_text())
    features = {f['properties']['FIPS']: f for f in collection['features']}
    assert set(features) == {'01001', '01003'}
    assert features['01001']['id'] == '01001'
    assert features['01001']['properties']['COUNTYNAME'] == 'Example'
    assert features['01001']['properties']['CWA'] == 'BMX,HUN'
    merged = shape(features['01001']['geometry'])
    assert merged.covers(Point(.5,.5)) and merged.covers(Point(3.5,.5))
    assert not shape(features['01003']['geometry']).covers(Point(6,1))
    assert all(shape(f['geometry']).is_valid for f in features.values())
    assert stat.S_IMODE(output.stat().st_mode) == 0o644
    app = FastAPI()
    app.mount('/', StaticFiles(directory=public), name='public')
    with TestClient(app) as client:
        response = client.get('/assets/counties_select.geojson')
        assert response.status_code == 200
        assert response.json() == collection


def test_generation_reprojects_to_longitude_latitude(tmp_path):
    source = county_source(tmp_path)
    frame = gpd.read_file(source).to_crs('EPSG:3857')
    projected = tmp_path/'projected.gpkg'
    frame.to_file(projected, driver='GPKG')
    output = tmp_path/'counties.geojson'
    build_reference(projected, output, tolerance=0)
    features = json.loads(output.read_text())['features']
    bounds = shape(features[0]['geometry']).bounds
    assert bounds == pytest.approx((0,0,4,1), abs=1e-5)


def test_invalid_source_never_replaces_a_working_asset(tmp_path):
    source = county_source(tmp_path)
    output = tmp_path/'counties.geojson'
    output.write_text('previous asset')
    frame = gpd.read_file(source)
    frame['FIPS'] = 'invalid'
    frame.to_file(source, driver='GeoJSON')
    with pytest.raises(ValueError, match='FIPS'):
        build_reference(source, output)
    assert output.read_text() == 'previous asset'
