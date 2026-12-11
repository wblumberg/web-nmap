"""Compare full-resolution RRFS encodings without modifying the source store.

Run from the repository root: python -m tools.zarr.benchmark_rrfs_encoding
    --store /path/to/cycle.zarr --output /tmp/rrfs-encoding
The output directory must not already exist. Feed manifest.json to the JS probe.
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import platform
import time
import numpy as np
import numcodecs
from numcodecs import Blosc

FIELDS = {
    'geopotential_height_700hpa': ('int16', 1.0),
    'temperature_700hpa': ('int16', 0.1),
    'wind_u_700hpa': ('int16', 0.1),
    'wind_v_700hpa': ('int16', 0.1),
    'relative_humidity_700hpa': ('uint8', 1.0),
}


def encode_values(values, mode, field):
    if np.isinf(values).any():
        raise ValueError(f'{field}: infinite input')
    if mode != 'packed':
        dtype = np.dtype(mode)
        if (np.abs(values[np.isfinite(values)]) > np.finfo(dtype).max).any():
            raise ValueError(f'{field}: {mode} overflow')
        return values.astype(dtype), {}, 'NaN'
    dtype, scale = FIELDS[field]
    limits = np.iinfo(dtype)
    fill = int(limits.min if limits.min < 0 else limits.max)
    valid = np.isfinite(values)
    rounded = np.rint(values[valid].astype('float64') / scale)
    low, high = (limits.min + 1, limits.max) if fill == limits.min else (limits.min, limits.max - 1)
    if ((rounded < low) | (rounded > high)).any():
        raise ValueError(f'{field}: integer packing overflow')
    out = np.full(values.shape, fill, dtype=dtype)
    out[valid] = rounded.astype(dtype)
    return out, {'scale_factor': scale, 'add_offset': 0.0}, fill


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--store', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--hours', type=int, nargs='+', default=[1, 24, 84])
    parser.add_argument('--levels', type=int, nargs='+', default=[3, 6])
    args = parser.parse_args()
    manifest = json.loads((args.store / 'webnmap.json').read_text())
    args.output.mkdir(parents=True, exist_ok=False)
    # Fix codec thread count for reproducible encode measurements.
    numcodecs.blosc.set_nthreads(1)
    report = {'source_store': str(args.store), 'cycle': manifest['cycle'],
              'hours': args.hours, 'python': platform.python_version(),
              'numpy': np.__version__, 'numcodecs': numcodecs.__version__, 'records': []}
    for field in FIELDS:
        directory = args.store / field
        meta = json.loads((directory / '.zarray').read_text())
        attrs = json.loads((directory / '.zattrs').read_text())
        if meta['chunks'] != [1, *meta['shape'][1:]] or meta['dtype'] != '<f4' or meta.get('filters'):
            raise ValueError('benchmark requires unfiltered float32 full-grid chunks with time=1')
        for hour in args.hours:
            index = manifest['lead_hours'].index(hour)
            source_path = directory / f'{index}.0.0'
            original_bytes = source_path.read_bytes()
            values = np.frombuffer(numcodecs.get_codec(meta['compressor']).decode(original_bytes), dtype='<f4')
            for mode in ['float32', 'float16', 'packed']:
                encoded, packing, fill = encode_values(values, mode, field)
                restored = encoded.astype('float64')
                if packing:
                    restored = np.where(encoded == fill, np.nan, restored * packing['scale_factor'])
                if not np.array_equal(np.isnan(values), np.isnan(restored)):
                    raise ValueError('missing-value mask changed')
                valid = np.isfinite(values)
                error = np.abs(restored[valid] - values[valid])
                for level in args.levels:
                    for shuffle, code in [('byte', Blosc.SHUFFLE), ('bit', Blosc.BITSHUFFLE)]:
                        candidate = f'{mode}-{shuffle}-zstd{level}'
                        target = args.output / candidate / field / str(hour)
                        target.mkdir(parents=True)
                        codec = Blosc(cname='zstd', clevel=level, shuffle=code)
                        started = time.perf_counter()
                        compressed = codec.encode(encoded)
                        encode_ms = (time.perf_counter() - started) * 1000
                        if not np.array_equal(np.frombuffer(codec.decode(compressed), dtype=encoded.dtype), encoded, equal_nan=True):
                            raise ValueError('codec roundtrip mismatch')
                        candidate_meta = {**meta, 'shape': meta['shape'][1:], 'chunks': meta['chunks'][1:],
                                          'dtype': encoded.dtype.str, 'fill_value': fill, 'compressor': codec.get_config()}
                        (target / '.zarray').write_text(json.dumps(candidate_meta))
                        (target / '.zattrs').write_text(json.dumps({**attrs, **packing, '_ARRAY_DIMENSIONS': ['lat', 'lon']}))
                        (target / '0.0').write_bytes(compressed)
                        report['records'].append({'candidate': candidate, 'field': field, 'hour': hour,
                            'path': target.relative_to(args.output).as_posix(), 'cells': values.size,
                            'source_bytes': len(original_bytes), 'compressed_bytes': len(compressed),
                            'storage_max_error': float(error.max()) if error.size else 0,
                            'storage_rmse': float(np.sqrt(np.mean(error**2))) if error.size else 0,
                            'encode_ms': encode_ms, 'units': attrs.get('units')})
            print(f'Encoded {field} F{hour:03d}', flush=True)
    (args.output / 'manifest.json').write_text(json.dumps(report, indent=2) + '\n')
    print(args.output / 'manifest.json')

if __name__ == '__main__':
    main()
