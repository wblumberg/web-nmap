"""Discover local cycle stores published by the dynamical forecast processor."""
import json
import logging
import os
import re
from pathlib import Path

from .types.filesystem import FilesystemSource
from .types.forecast_model import ForecastModelSource
from backend.ingest_pipelines.forecast_models import SOURCE_ALIASES


def make_dynamical_sources(root=None, *, eager=True, exclude_sources=()):
    root = Path(root or os.environ.get('WEBNMAP_DYNAMICAL_ROOT',
                str(Path(os.environ.get('WEBNMAP_DATA_ROOT', '/data/store')) / 'grid/dynamical')))
    sources = {}
    if not eager:
        # Registration is metadata only. Discovering stores and parsing their
        # manifests must not run while importing the ASGI application.
        for key, label, mode, suite in [
            ('DYNAMICAL_GEFS050', 'GEFS 0.5°', 'MODEL_ENS', 'requested-v1'),
            ('DYNAMICAL_GFS', 'GFS', 'MODEL_DET', 'requested-v1'),
            ('DYNAMICAL_IFS_ENS', 'ECMWF IFS ENS', 'MODEL_ENS', 'requested-v1'),
            ('DYNAMICAL_HRRR', 'HRRR', 'MODEL_DET', 'model-v1'),
            ('DYNAMICAL_RRFS', 'RRFS', 'MODEL_DET', 'model-v1'),
        ]:
            aliases = [alias for alias, canonical in SOURCE_ALIASES.items() if canonical == key]
            source = ForecastModelSource(key, label, [root / name.lower() for name in [key, *aliases]],
                aliases, source_type=mode, product_suite=suite, eager=False)
            if key in ('DYNAMICAL_HRRR', 'DYNAMICAL_RRFS'):
                source.zarr_preserve_native_dtype = True
                source.zarr_cache_decoded = False
            sources[key] = source
        return sources
    excluded_dirs = {name.lower() for name in exclude_sources}
    excluded_dirs.update(alias.lower() for alias, canonical in SOURCE_ALIASES.items() if canonical in exclude_sources)
    if not root.is_dir():
        return sources
    for directory in sorted(root.iterdir()):
        if directory.name in excluded_dirs:
            continue
        if not directory.is_dir():
            continue
        cycles = sorted(directory.glob('*.zarr'), reverse=True)
        if not cycles:
            continue
        try:
            manifest = json.loads((cycles[0] / 'webnmap.json').read_text())
            config = manifest['config']
            key = config['source_id']
            if not re.fullmatch(r'DYNAMICAL_[A-Z0-9_]+', key) or directory.name != key.lower():
                raise ValueError('source ID must match its directory')
            if key in SOURCE_ALIASES or key in ('DYNAMICAL_HRRR','DYNAMICAL_RRFS'):
                continue
            if key in ('DYNAMICAL_IFS_ENS', 'DYNAMICAL_GEFS050', 'DYNAMICAL_GFS'):
                source = ForecastModelSource(key, config.get('label', key), # + ' · dynamical.org',
                    [directory], source_type='MODEL_ENS' if config['mode'] == 'ensemble' else 'MODEL_DET',
                    product_suite=config.get('product_suite'))
                if source.variable_map:
                    sources[key] = source
                continue
            src = FilesystemSource(
                source_id_=key, label_=config.get('label', key), # + ' · dynamical.org', 
                data_dir=directory,
                filename_glob='*.zarr', time_regex='YYYYMMDDHH.zarr',
                cycle_regex='CYYYYCMMCDDCHH.zarr', human_readable=True,
                data_category='gridded_forecast',
                source_type='MODEL_ENS' if config['mode'] == 'ensemble' else 'MODEL_DET',
                zarr_transport=True, default_selected=-9999, timeline_hours=max(manifest.get('lead_hours') or [48]),
                )
            src.variable_map = {field: field for field in manifest['products']}
            src.product_suite = config.get('product_suite')
            src.unavailable_lead_hours = manifest.get('unavailable_lead_hours', {})
            src.unavailable_products = manifest.get('unavailable_products', {})
            sources[key] = src
        except (OSError, KeyError, TypeError, ValueError) as exc:
            logging.getLogger(__name__).warning('Skipping invalid dynamical source %s: %s', directory, exc)
    for model, canonical, label in [('hrrr','DYNAMICAL_HRRR','HRRR'),('rrfs','DYNAMICAL_RRFS','RRFS')]:
        if canonical in exclude_sources:
            continue
        aliases=[key for key,value in SOURCE_ALIASES.items() if value==canonical]
        directories=[root/key.lower() for key in [canonical,*aliases]]
        if not any(list(directory.glob('*.zarr/webnmap.json')) for directory in directories):
            continue
        #source=ForecastModelSource(canonical,label+' · dynamical.org',directories,aliases)
        source=ForecastModelSource(canonical,label,directories,aliases)
        source.zarr_decode_worker = True
        source.zarr_preserve_native_dtype = True
        # Raster frames become GPU-resident after upload; retaining the decoded
        # field cache would keep (or later return) released CPU buffers.
        source.zarr_cache_decoded = False
        if source.variable_map:sources[canonical]=source
    return sources
