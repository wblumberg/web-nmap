"""Local, versioned region references, expanded before definitions are frozen."""
from copy import deepcopy
from functools import lru_cache
import hashlib
import json
from pathlib import Path

CONUS_SOURCE = 'https://www.ncei.noaa.gov/pub/data/nidis/geojson/us/base/conusboundary.json'
CONUS_PATH = Path(__file__).resolve().parents[3] / 'reference_data/forecast_regions/conusboundary.topo.json'


@lru_cache(maxsize=1)
def _conus():
    raw = CONUS_PATH.read_bytes()
    topology = json.loads(raw)
    scale, translate = (topology['transform'][key] for key in ('scale', 'translate'))
    arcs = []
    for deltas in topology['arcs']:
        x = y = 0
        arc = []
        for dx, dy in deltas:
            x += dx
            y += dy
            arc.append([x * scale[0] + translate[0], y * scale[1] + translate[1]])
        arcs.append(arc)

    def ring(indices):
        points = []
        for index in indices:
            arc = arcs[index] if index >= 0 else list(reversed(arcs[~index]))
            points.extend(arc if not points else arc[1:])
        return points

    polygons = []
    for item in topology['objects']['conusboundary']['geometries']:
        if item['type'] not in ('Polygon', 'MultiPolygon'):
            raise ValueError('Unexpected geometry in bundled CONUS boundary')
        groups = [item['arcs']] if item['type'] == 'Polygon' else item['arcs']
        polygons.extend([[ring(indices) for indices in polygon] for polygon in groups])
    return {'type': 'MultiPolygon', 'coordinates': polygons}, {
        'id': 'noaa-ncei-conus', 'url': CONUS_SOURCE,
        'sha256': hashlib.sha256(raw).hexdigest(), 'format': 'TopoJSON',
    }


def resolve_boundary(reference):
    if reference != 'noaa-ncei-conus':
        raise ValueError('Unknown region boundary; supported reference: noaa-ncei-conus')
    return deepcopy(_conus())
