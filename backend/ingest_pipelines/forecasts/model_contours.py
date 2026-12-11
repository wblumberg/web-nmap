"""ContourPy extraction of full-precision, archived model member heights."""
from datetime import timedelta
import hashlib
import json
import logging
import math
from pathlib import Path
import numpy as np
import xarray as xr
from backend.contour_products import PRODUCTS, validate_product
from backend.data_access.postgres.model_contours import connect, parse_cycle, write_frame

LOG = logging.getLogger(__name__)


def archive_inputs(selected, config, rename, hours):
    """Archive only requested contour inputs, hidden from the public grid products."""
    arrays = {}
    for product in config.get('stored_contours', []):
        spec = validate_product(config['source_id'], product)
        request = config['variables'].get(spec['field'])
        if request is None:
            raise ValueError(f'{product}: configured height field is unavailable')
        da = selected[request['source']].reset_coords(drop=True)
        units = request.get('units', da.attrs.get('units'))
        if units != spec['units']:
            raise ValueError(f'{product}: expected {spec["units"]}, got {units}')
        da = da.chunk({dim: 1 if dim == 'lead_time' else -1 for dim in da.dims})
        da = da.where(np.isfinite(da)) * request.get('scale', 1) + request.get('offset', 0)
        dims = ['time', *(['ensemble_member'] if 'ensemble_member' in da.dims else []), 'lat', 'lon']
        da = da.rename(rename).transpose(*dims).assign_coords(time=hours).astype('float32')
        da.attrs = {'units': spec['units'], 'contour_input': True, 'long_name': f'Full-precision inputs for {product} contours'}
        da.encoding = {}
        arrays[spec['input']] = da
    return arrays


def extract_frame(ds, source_id, product_id, index):
    import contourpy
    spec = validate_product(source_id, product_id)
    da = ds[spec['input']].isel(time=index).load()
    if ds.attrs.get('grid_type') != 'plate_carree':
        raise ValueError('Stored model contours currently require a regular latitude/longitude grid')
    x, y = np.asarray(ds.lon, dtype='float64'), np.asarray(ds.lat, dtype='float64')
    if not (len(x) >= 2 and len(y) >= 2 and np.isfinite(x).all() and np.isfinite(y).all() and (np.diff(x) > 0).all() and (np.diff(y) > 0).all()
            and x.min() >= -180 and x.max() <= 180 and y.min() > -90 and y.max() < 90):
        raise ValueError('Invalid contour coordinates; expected increasing lon/lat in degrees')
    members = [str(value) for value in da.ensemble_member.values] if 'ensemble_member' in da.dims else []
    fields = [(member, 'member', da.isel(ensemble_member=i).values) for i, member in enumerate(members)]
    if members:
        count = da.count('ensemble_member')
        mean = da.mean('ensemble_member', skipna=True).where(count >= math.ceil(len(members) * ds.attrs['minimum_valid_fraction']))
        fields.append(('mean', 'mean', mean.values))
    else:
        fields.append(('deterministic', 'deterministic', da.values))
    contours = []
    for member, statistic, values in fields:
        generator = contourpy.contour_generator(x=x, y=y, z=np.ma.masked_invalid(values),
            name='serial', line_type='Separate', corner_mask=False)
        for level in spec['levels']:
            lines = [line.tolist() for line in generator.lines(level) if len(line) >= 2]
            contours.append({'member_id': member, 'statistic': statistic, 'level': level, 'coordinates': lines})
    cycle = parse_cycle(ds.attrs['cycle'])
    lead = float(ds.time.values[index])
    signature = hashlib.sha256(json.dumps({'version': 1, 'levels': spec['levels'], 'members': members,
        'shape': list(da.shape), 'minimum_valid_fraction': ds.attrs['minimum_valid_fraction'],
        'contourpy_version': contourpy.__version__}, sort_keys=True).encode()
        + x.astype('<f8').tobytes() + y.astype('<f8').tobytes() + np.asarray(da, dtype='<f4').tobytes()).hexdigest()
    return {'source_id': source_id, 'product_id': product_id, 'init_time': cycle, 'lead_seconds': round(lead * 3600),
        'valid_time': cycle + timedelta(hours=lead), 'signature': signature, 'contours': contours,
        'metadata': {'levels': spec['levels'], 'units': spec['units'], 'pressure_hpa': spec.get('pressure_hpa'), 'members': members,
            'minimum_valid_fraction': ds.attrs['minimum_valid_fraction'], 'algorithm': 'contourpy-serial',
            'missing_members': [m for m, kind, values in fields if kind == 'member' and not np.isfinite(values).any()]}}


def publish_store(path, config, *, connection=None):
    products = config.get('stored_contours', [])
    if not products:
        return 0
    count = 0
    with xr.open_zarr(path, consolidated=True, chunks=None, decode_times=False) as stored:
        if any(PRODUCTS[product]['input'] not in stored for product in products):
            LOG.warning('No archived contour inputs in legacy store %s; a raw-member backfill is required', path)
            return 0
        def publish(conn):
            total = 0
            for index in range(stored.sizes['time']):
                for product in products:
                    frame = extract_frame(stored, config['source_id'], product, index)
                    total += int(write_frame(conn, frame))
            return total
        if connection is not None:
            count = publish(connection)
        else:
            with connect() as conn:
                count = publish(conn)
    LOG.info('Stored contours: %s: %d frame(s) published', Path(path).name, count)
    return count


def main():
    """Explicit bounded backfill for runs published before inputs were archived."""
    import argparse
    import contextlib
    from .dynamical.dynamical_forecasts import load_config, open_remote, select_forecast, process_dataset
    from .dynamical.forecast_diagnostics import ForecastResolver
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--store', type=Path, help='Retry contours from archived member inputs in a published store')
    parser.add_argument('--config', type=Path)
    parser.add_argument('--cycle', help='Exact initialization YYYYMMDDHH')
    parser.add_argument('--lead-hours', type=float, nargs='+')
    args = parser.parse_args()
    if args.store:
        if args.config or args.cycle or args.lead_hours:
            parser.error('--store cannot be combined with upstream backfill arguments')
        config = json.loads((args.store / 'webnmap.json').read_text())['config']
        print(json.dumps({'written': publish_store(args.store, config)}))
        return
    if not (args.config and args.cycle and args.lead_hours):
        parser.error('Provide --store, or --config with --cycle and --lead-hours')
    config = load_config(args.config)
    fields = [PRODUCTS[key]['field'] for key in config.get('stored_contours', [])]
    if not fields:
        parser.error('The recipe must enable stored_contours')
    config = {**config, 'cycle': parse_cycle(args.cycle).isoformat(), 'lead_hours': sorted(set(args.lead_hours)),
        'variables': {name: config['variables'][name] for name in fields}}
    with contextlib.closing(open_remote(config)) as remote:
        selected, cycle = select_forecast(remote, config)
        with contextlib.closing(ForecastResolver(remote, config, cycle, open_remote, select_forecast)) as resolver:
            selected, effective, _ = resolver.prepare(selected)
            output = process_dataset(selected, cycle, effective)
            with connect() as conn:
                for index in range(output.sizes['time']):
                    for product in config['stored_contours']:
                        frame = extract_frame(output, config['source_id'], product, index)
                        frame['metadata']['provenance'] = 'explicit upstream backfill; inputs were not archived with the original grid run'
                        changed = write_frame(conn, frame)
                        print(json.dumps({'source': config['source_id'], 'cycle': args.cycle,
                            'lead_seconds': frame['lead_seconds'], 'written': changed,
                            'members': len(frame['metadata']['members']),
                            'paths': sum(len(row['coordinates']) for row in frame['contours'])}), flush=True)


if __name__ == '__main__':
    main()
