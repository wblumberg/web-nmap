"""Matched timestamps must describe each source, independently of the loop clock."""
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from backend.api.routers import timematch


class TimematchMetadataTests(unittest.IsolatedAsyncioTestCase):
    async def test_hourly_analysis_and_scan_seconds_are_preserved(self):
        def time(key, iso):
            return SimpleNamespace(key=key, valid_time=datetime.fromisoformat(iso).replace(tzinfo=timezone.utc))

        source = SimpleNamespace(source_id='GOES-E_CONUS_C08')
        sfcoa = time('20261130_2300_final_0123456789abcdef', '2026-11-30T23:00:00')
        scan = time('20261130_2316', '2026-11-30T23:16:36')
        inventories = AsyncMock(side_effect=[[sfcoa], [scan], []])
        with patch.object(timematch, 'get_source', return_value=source), patch.object(
            timematch, '_list_times_with_fhrs', inventories
        ):
            result = await timematch.build_match_map(timematch.BuildMapRequest(
                dominant_source_id='GOES-E_CONUS_C08',
                secondary_source_ids=['SPC_SFCOA_HRRR', 'GOES-W_CONUS_C08', 'EMPTY'],
                dominant_keys=['20261130_231636', '20261201_0300'], window_hours=1,
            ))
        matches = result['matched_times']['20261130_231636']
        self.assertEqual(matches['SPC_SFCOA_HRRR'], '2026-11-30T23:00:00+00:00')
        self.assertEqual(matches['GOES-W_CONUS_C08'], '2026-11-30T23:16:36+00:00')
        self.assertIsNone(matches['EMPTY'])
        self.assertEqual(result['map']['20261130_231636']['SPC_SFCOA_HRRR'], sfcoa.key)
        self.assertTrue(all(value is None for value in result['matched_times']['20261201_0300'].values()))
