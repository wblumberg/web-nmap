"""Revision-aware SPC inventory with optional immutable COZOC-enriched frames."""
import json
import os
from pathlib import Path
import re

from backend.weather_definitions.sfcoa_hrrr import FIELDS, STORE_PATTERN
from .types.filesystem import FilesystemSource
from .types.base import AvailableTime
from .types.inventory_snapshot import list_snapshot_times


class SfcoaHrrrSource(FilesystemSource):
    def __init__(self, root=None, merged_root=None):
        root = root or os.environ.get('WEBNMAP_SFCOA_HRRR_ROOT') or Path(os.environ.get('WEBNMAP_DATA_ROOT', '/data/store'))/'grid/spc/sfcoa-hrrr'
        super().__init__(source_id_='SPC_SFCOA_HRRR', label_='SPC SFCOA-HRRR Analysis',
            data_dir=root, filename_glob='sfcoa_hrrr_*.zarr', time_regex=STORE_PATTERN,
            source_type='ANALYSIS', data_category='gridded_analysis',
            default_selected=10, timeline_hours=24, zarr_transport=True)
        merged_root = merged_root or os.environ.get('WEBNMAP_SFCOA_HRRR_COZOC_ROOT')
        self._merged_root = Path(merged_root) if merged_root else None
        self.watch_directories = tuple(dict.fromkeys([self._data_dir] +
            ([self._merged_root] if self._merged_root else [])))
        self.variable_map = {name: name for name in FIELDS}
        if self._merged_root:
            try:
                self._register_cozoc(json.loads((self._merged_root/'cozoc-catalog.json').read_text())['fields'])
            except (OSError, ValueError, KeyError):
                pass
        self.source_group = 'SPC SfcOA-HRRR'
        self.regions = ['CONUS']
        self.zarr_decode_worker = True
        # Mixed stores retain float32 omega/Q vectors; float16 would erase small Q components.
        self.zarr_preserve_native_dtype = bool(self._merged_root)

    def _register_cozoc(self, fields):
        registered = {name: name for name in fields if re.fullmatch(r'cozoc_[A-Za-z0-9_]+', name)}
        if not registered.keys() <= self.variable_map.keys():
            # Readers may serialize the previous dictionary on the API thread.
            self.variable_map = {**self.variable_map, **registered}

    @staticmethod
    def _key(path):
        return path.name.removeprefix('sfcoa_hrrr_').removesuffix('.zarr')

    def key_for_path(self, path):
        # A stale merge, an older forecast cycle, or a first guess must not
        # displace a newer final SPC frame through an out-of-order SSE event.
        valid = self._extract_time(path.name)
        if valid is None:
            return None
        selected = self._list_times_sync(valid, valid, 1)
        return self._key(path) if selected and selected[0].path == path else None

    async def list_times(self, after=None, before=None, limit=200, params=None):
        return await list_snapshot_times(self, after, before, limit, params)

    def _list_times_sync(self, after=None, before=None, limit=200, params=None):
        originals = {}
        for path in self._data_dir.glob(self._glob):
            match = self._time_re.fullmatch(path.name)
            valid = self._extract_time(path.name)
            if not match or valid is None or not (path/'.zmetadata').is_file():
                continue
            try:
                originals[path.name] = (valid, match['revision'], path.stat().st_mtime_ns, path)
            except FileNotFoundError:
                continue
        candidates = [(valid, (revision == 'final', modified, name, False, 0, 0, name), path)
                      for name, (valid, revision, modified, path) in originals.items()]
        if self._merged_root:
            for path in self._merged_root.glob(self._glob):
                match = self._time_re.fullmatch(path.name)
                valid = self._extract_time(path.name)
                if not match or valid is None or not all((path/n).is_file() for n in ('.zmetadata', '_SUCCESS')):
                    continue
                try:
                    attrs = json.loads((path/'.zattrs').read_text())
                    info = attrs['cozoc_merge']
                    if (info['schema'] != 'sfcoa-cozoc-2d-v1' or
                            attrs['valid_time'] != valid.strftime('%Y-%m-%dT%H:%M:%SZ') or
                            attrs['analysis_revision'] != match['revision']):
                        continue
                    base_name = info['spc_store_name']
                    if base_name in originals:
                        base_valid, revision, modified, _ = originals[base_name]
                        if base_valid != valid or revision != match['revision']:
                            continue
                    else:
                        modified = int(info['spc_store_mtime_ns'])
                    lead = int(info['forecast_hour'])
                    if lead < 0:
                        continue
                    rank = (match['revision'] == 'final', modified, base_name, True,
                            -lead, path.stat().st_mtime_ns, path.name)
                    candidates.append((valid, rank, path))
                    self._register_cozoc(attrs['cozoc_fields'])
                except (OSError, ValueError, KeyError, TypeError):
                    continue
        best = {}
        for valid, rank, path in candidates:
            if (after is not None and valid < after) or (before is not None and valid > before):
                continue
            if valid not in best or rank > best[valid][0]:
                best[valid] = (rank, path)
        return [AvailableTime(valid_time=valid, key=self._key(best[valid][1]), path=best[valid][1])
                for valid in sorted(best, reverse=True)[:limit]]

    async def get_path(self, key):
        # Explicit immutable revision URLs survive newer publications.
        name = f'sfcoa_hrrr_{key}.zarr'
        if re.fullmatch(STORE_PATTERN, name):
            for root in self.watch_directories:
                path = root/name
                if ((path/'.zmetadata').is_file() and
                        (root != self._merged_root or (path/'_SUCCESS').is_file())):
                    return path
            return None
        for frame in await self.list_times(limit=2000):
            if key == self._make_key(frame.valid_time):
                return frame.path
        return None
