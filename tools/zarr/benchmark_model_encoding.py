"""Benchmark explicit full-resolution local model/analysis field samples.

Plan entries declare exact stores, time indices, candidate integer packing,
physical units and acceptable additional display error. Never mutates inputs.
"""
from __future__ import annotations
import argparse
import json
import platform
from pathlib import Path
from time import perf_counter
import numpy as np
import numcodecs
from numcodecs import Blosc


def physical_values(raw, meta, attrs):
    values = np.frombuffer(numcodecs.get_codec(meta['compressor']).decode(raw), dtype=meta['dtype']).astype('float64')
    fill = meta.get('fill_value')
    if isinstance(fill, (int, float)):
        values[values == fill] = np.nan
    return values * attrs.get('scale_factor', 1) + attrs.get('add_offset', 0)


def encode_values(values, mode, packing):
    if np.isinf(values).any():
        raise ValueError('infinite input')
    if mode == 'float32':
        return values.astype('<f4'), {}, 'NaN'
    if mode in ('float16', 'scaled_float16'):
        scale = 100.0 if mode == 'scaled_float16' else 1.0
        if (np.abs(values[np.isfinite(values)] / scale) > 65504).any():
            raise ValueError('Float16 overflow')
        return (values / scale).astype('<f2'), ({'scale_factor': scale, 'add_offset': 0.0} if scale != 1 else {}), 'NaN'
    dtype = np.dtype(packing['dtype'])
    limits = np.iinfo(dtype)
    scale, offset = packing['scale_factor'], packing.get('add_offset', 0.0)
    fill = int(limits.min if limits.min < 0 else limits.max)
    low, high = (limits.min + 1, limits.max) if limits.min < 0 else (limits.min, limits.max - 1)
    finite = np.isfinite(values)
    packed = np.rint((values[finite] - offset) / scale)
    if ((packed < low) | (packed > high)).any():
        raise ValueError('integer range/fill collision')
    result = np.full(values.shape, fill, dtype=dtype)
    result[finite] = packed.astype(dtype)
    return result, {'scale_factor': scale, 'add_offset': offset}, fill


def display_values(values, normalize_pressure):
    scale = 100.0 if normalize_pressure else 1.0
    with np.errstate(over='ignore', invalid='ignore'):
        return (values / scale).astype('float16').astype('float64') * scale


def metrics(source, candidate, normalize_pressure, thresholds):
    valid = np.isfinite(source)
    if not np.array_equal(np.isnan(source), np.isnan(candidate)):
        raise ValueError('missing mask changed')
    current_display = display_values(source, normalize_pressure)
    displayed = display_values(candidate, normalize_pressure)
    errors = np.abs(candidate[valid] - source[valid])
    displayed_errors = np.abs(displayed[valid] - source[valid])
    nonzero = valid & (source != 0)
    return {'storage_max_error': float(errors.max()) if errors.size else 0,
        'storage_rmse': float(np.sqrt(np.mean(errors**2))) if errors.size else 0,
        'displayed_max_error': float(displayed_errors.max()) if displayed_errors.size else 0,
        'max_difference_from_current_display': float(np.abs(displayed[valid] - current_display[valid]).max()) if valid.any() else 0,
        'display_nonfinite_count': int(np.count_nonzero(~np.isfinite(displayed[valid]))),
        'storage_zeroed_nonzero_count': int(np.count_nonzero(nonzero & (candidate == 0))),
        'display_zeroed_nonzero_count': int(np.count_nonzero(nonzero & (displayed == 0))),
        'current_display_zeroed_nonzero_count': int(np.count_nonzero(nonzero & (current_display == 0))),
        'threshold_changes_from_current_display': {str(t): int(np.count_nonzero(valid & ((displayed >= t) != (current_display >= t)))) for t in thresholds},
        'threshold_changes_from_source': {str(t): int(np.count_nonzero(valid & ((candidate >= t) != (source >= t)))) for t in thresholds}}


def run(plan, output, resume=False):
    output.mkdir(parents=True, exist_ok=resume)
    numcodecs.blosc.set_nthreads(1)
    report = {'source_store': 'multiple local stores; see plan', 'cycle': 'multiple; see records',
        'hours': [], 'plan': plan, 'python': platform.python_version(), 'numpy': np.__version__,
        'numcodecs': numcodecs.__version__, 'records': [], 'rejected': []}
    completed = set()
    if resume:
        previous = json.loads((output / 'manifest.json').read_text())
        old_samples = {(s['model'], s['sample']): s for s in previous['plan']['samples']}
        completed = {r['reference_key'] for r in previous['records'] if r['candidate'] == 'current'}
        for sample in plan['samples']:
            if any(key.startswith(f"{sample['model']}/") and key.endswith(f"/{sample['sample']}") for key in completed):
                if old_samples.get((sample['model'], sample['sample'])) != sample:
                    raise ValueError('resume plan changed a completed sample')
        report = {**previous, 'plan': plan}
    for sample in plan['samples']:
        store = Path(sample['store'])
        for field, spec in sample['fields'].items():
            if f"{sample['model']}/{field}/{sample['sample']}" in completed:
                continue
            directory = store / field
            meta = json.loads((directory / '.zarray').read_text())
            attrs = json.loads((directory / '.zattrs').read_text())
            if attrs.get('units') != spec['units']:
                raise ValueError(f'{field}: unexpected units')
            if meta.get('filters') or len(meta['shape']) not in (2, 3) or meta['chunks'][-2:] != meta['shape'][-2:] or (len(meta['shape']) == 3 and meta['chunks'][0] != 1):
                raise ValueError('requires unfiltered full-grid chunks with time=1')
            if meta['dtype'] != '<f4':
                raise ValueError('reference must be physical Float32')
            key = f"{sample['index']}.0.0" if len(meta['shape']) == 3 else '0.0'
            raw = (directory / key).read_bytes()
            values = physical_values(raw, meta, attrs)
            normalize_pressure = sample['model'] == 'sfcoa' and attrs.get('units') == 'Pa'
            base = {'model': sample['model'], 'source_store': str(store), 'sample': sample['sample'],
                'field': field, 'hour': sample['sample'], 'family': spec['family'],
                'reference_key': f"{sample['model']}/{field}/{sample['sample']}", 'cells': values.size,
                'source_bytes': len(raw), 'units': attrs['units'], 'normalize_pressure': normalize_pressure,
                'additional_display_error_budget': spec['display_budget'],
                'source_min': float(np.nanmin(values)) if np.isfinite(values).any() else None,
                'source_max': float(np.nanmax(values)) if np.isfinite(values).any() else None,
                'finite_cells': int(np.isfinite(values).sum())}
            baseline = {**base, 'candidate': 'current', 'mode': 'current', 'reference': True,
                'compressed_bytes': len(raw), 'encode_ms': None,
                **metrics(values, values, normalize_pressure, spec.get('thresholds', []))}
            cases = [(baseline, raw, meta, attrs)]
            modes = ['float32', 'float16'] + (['packed'] if spec.get('packing') else [])
            if normalize_pressure:
                modes += ['scaled_float16']
            for mode in modes:
                try:
                    encoded, packing, fill = encode_values(values, mode, spec.get('packing'))
                    restored = encoded.astype('float64')
                    if packing:
                        restored = np.where(encoded == fill, np.nan, restored * packing['scale_factor'] + packing['add_offset'])
                    stats = metrics(values, restored, normalize_pressure, spec.get('thresholds', []))
                except ValueError as exc:
                    report['rejected'].append({**base, 'mode': mode, 'reason': str(exc)})
                    continue
                for level in plan.get('levels', [3, 6]):
                    for shuffle, code in [('byte', Blosc.SHUFFLE), ('bit', Blosc.BITSHUFFLE)]:
                        codec = Blosc(cname='zstd', clevel=level, shuffle=code)
                        started = perf_counter()
                        compressed = codec.encode(encoded)
                        elapsed = (perf_counter() - started) * 1000
                        if not np.array_equal(np.frombuffer(codec.decode(compressed), dtype=encoded.dtype), encoded, equal_nan=True):
                            raise ValueError('codec roundtrip failed')
                        candidate_meta = {**meta, 'shape': meta['shape'][-2:], 'chunks': meta['shape'][-2:],
                            'dtype': encoded.dtype.str, 'fill_value': fill, 'compressor': codec.get_config()}
                        candidate_attrs = {**attrs, **packing, '_ARRAY_DIMENSIONS': ['y', 'x']}
                        record = {**base, 'candidate': f'{mode}-{shuffle}-zstd{level}', 'mode': mode,
                            'compressed_bytes': len(compressed), 'encode_ms': elapsed,
                            'encoding': {'dtype': encoded.dtype.name, 'units': attrs['units'], **packing},
                            'compressor': {'cname': 'zstd', 'clevel': level, 'shuffle': shuffle}, **stats}
                        cases.append((record, compressed, candidate_meta, candidate_attrs))
            # Export current, best lossless, best half and best packed for JS timing;
            # all size/error measurements are retained in the manifest.
            exported = [cases[0]]
            for mode in ['float32', 'float16', 'packed', 'scaled_float16']:
                eligible = [c for c in cases[1:] if c[0]['mode'] == mode]
                if eligible:
                    exported.append(min(eligible, key=lambda c: c[0]['compressed_bytes']))
            for record, compressed, candidate_meta, candidate_attrs in cases:
                record['exported'] = any(record is e[0] for e in exported)
                if record['exported']:
                    target = output / sample['model'] / field / sample['sample'] / record['candidate']
                    target.mkdir(parents=True)
                    candidate_meta = {**candidate_meta, 'shape': meta['shape'][-2:], 'chunks': meta['shape'][-2:]}
                    (target / '.zarray').write_text(json.dumps(candidate_meta))
                    (target / '.zattrs').write_text(json.dumps(candidate_attrs))
                    (target / '0.0').write_bytes(compressed)
                    record['path'] = target.relative_to(output).as_posix()
                report['records'].append(record)
        print(sample['model'], sample['sample'], len(sample['fields']), 'fields', flush=True)
        (output / 'manifest.json').write_text(json.dumps(report, indent=2, allow_nan=False) + '\n')
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--plan', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--resume', action='store_true')
    args = parser.parse_args()
    run(json.loads(args.plan.read_text()), args.output, args.resume)

if __name__ == '__main__':
    main()
