"""Publish selected local forecast outputs under a separate immutable output root.

Never point --output-root at a live root. A different root alone does not change
browser URLs: activation requires a new URL namespace or a newly published cycle.
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import dask
import xarray as xr
from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import load_config, publish


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--store', type=Path, required=True)
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--output-root', type=Path, required=True)
    parser.add_argument('--workers', type=int, default=2)
    args = parser.parse_args()
    if args.workers < 1:
        parser.error('--workers must be positive')
    config = load_config(args.config)
    selected = list(config['storage_encoding']['fields'])
    source_manifest = json.loads((args.store / 'webnmap.json').read_text())
    if config['source_id'] != source_manifest['config']['source_id']:
        raise ValueError('local re-encoding must preserve the source identity')
    if config['lead_hours'] != 'all' and config['lead_hours'] != source_manifest['lead_hours']:
        raise ValueError('local re-encoding preserves the complete timeline')
    config = {**config, 'cycle': source_manifest['cycle'], 'lead_hours': source_manifest['lead_hours']}
    with xr.open_zarr(args.store, consolidated=True, decode_times=False, decode_timedelta=False) as source:
        fields = selected + [name + '_member_count' for name in selected]
        out = source[fields].copy(deep=False)
        out.attrs = {**source.attrs, 'products': {name: source_manifest['products'][name] for name in selected},
                     'input_variables': selected, 'unavailable_products': {}}
        with dask.config.set(scheduler='threads', num_workers=args.workers):
            path = publish(out, config, args.output_root)
        print(path)

if __name__ == '__main__':
    main()
