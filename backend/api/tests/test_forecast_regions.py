"""Bundled CONUS geometry and frozen package region contracts."""
from copy import deepcopy
from datetime import datetime, timezone
import json
from pathlib import Path
import unittest
from uuid import uuid4

from fastapi import HTTPException
from shapely.geometry import Point

from backend.api.services.forecast_collection import definition_document, digest, expand_tasks
from backend.api.services.forecast_packages import prepare_definition
from backend.api.services.forecast_regions import resolve_boundary
from backend.api.services.forecast_validity import region_geometry, validate_package

ROOT = Path(__file__).resolve().parents[3]


class ForecastRegionTests(unittest.TestCase):
    def test_conus_is_valid_land_domain_with_islands(self):
        geometry, source = resolve_boundary('noaa-ncei-conus')
        conus = region_geometry(geometry)
        self.assertTrue(conus.is_valid)
        self.assertEqual(len(conus.geoms), 105)
        self.assertTrue(conus.covers(Point(-97, 38)))
        for point in [(-120, 26), (-75, 30), (-100, 50), (-150, 65)]:
            self.assertFalse(conus.covers(Point(*point)))
        self.assertEqual(len(source['sha256']), 64)
        # Cached reference geometry must not be mutable by a package caller.
        geometry['coordinates'].clear()
        self.assertTrue(resolve_boundary('noaa-ncei-conus')[0]['coordinates'])

    def test_examples_resolve_and_freeze_without_mutating_input(self):
        for filename in ('forecast-spc-day1.json', 'forecast-joint-conditional.json',
                         'forecast-exclusive-exhaustive.json'):
            raw = json.loads((ROOT / 'docs/examples' / filename).read_text())
            original = deepcopy(raw)
            document, count = prepare_definition(raw)
            self.assertGreater(count, 0)
            self.assertEqual(raw, original)
            region = document['definition']['regions'][0]
            self.assertNotIn('boundary', region)
            self.assertEqual(region['boundarySource']['id'], 'noaa-ncei-conus')
            self.assertEqual(digest(document), digest(definition_document(document)))
            self.assertLess(len(json.dumps(document).encode()), 1024 * 1024)

    def test_unknown_or_ambiguous_reference_fails(self):
        raw = json.loads((ROOT / 'docs/examples/forecast-spc-day1.json').read_text())
        raw['definition']['regions'][0]['boundary'] = 'https://example.invalid/region'
        with self.assertRaises(HTTPException):
            prepare_definition(raw)
        raw['definition']['regions'][0].update(boundary='noaa-ncei-conus', geometry={})
        with self.assertRaises(HTTPException):
            prepare_definition(raw)

    def test_event_space_checks_accept_the_multipart_conus_domain(self):
        raw = json.loads((ROOT / 'docs/examples/forecast-exclusive-exhaustive.json').read_text())
        # Exact no-event baseline forms a valid distribution across every island.
        for product in raw['definition']['products']:
            product['forecast']['outsideProbability'] = 0
        raw['definition']['products'][-1]['forecast']['outsideProbability'] = 1
        document, _ = prepare_definition(raw)
        tasks = expand_tasks(document['definition'], uuid4(), datetime(2026, 12, 2, tzinfo=timezone.utc))
        report = validate_package({'definition': document['definition'], 'tasks': tasks},
                                  {task['id']: {'status': 'none'} for task in tasks})
        self.assertTrue(report['valid'], report['issues'])
        self.assertTrue(report['complete'], report['issues'])
