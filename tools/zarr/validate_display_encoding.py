"""Compare every full-grid chunk in an isolated re-encoding with its source."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import numpy as np
from numcodecs import get_codec
import zarr


def read_values(path, meta, attrs):
    raw = path.read_bytes()
    values = np.frombuffer(get_codec(meta['compressor']).decode(raw), dtype=meta['dtype'])
    missing = ~np.isfinite(values)
    fill = meta.get('fill_value')
    if isinstance(fill, (int, float)):
        missing |= values == fill
    physical = values.astype('float64') * attrs.get('scale_factor', 1) + attrs.get('add_offset', 0)
    physical[missing] = np.nan
    return raw, physical


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--candidate', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    source_manifest = json.loads((args.source / 'webnmap.json').read_text())
    manifest = json.loads((args.candidate / 'webnmap.json').read_text())
    if manifest['lead_hours'] != source_manifest['lead_hours'] or manifest['grid'] != source_manifest['grid']:
        raise ValueError('timeline or grid changed')
    old, new = zarr.open_group(str(args.source), mode='r'), zarr.open_group(str(args.candidate), mode='r')
    for coord in ['time', 'lat', 'lon']:
        np.testing.assert_array_equal(old[coord][:], new[coord][:])
    report = {'source': str(args.source), 'candidate': str(args.candidate), 'cycle': manifest['cycle'],
              'hours': manifest['lead_hours'], 'grid': manifest['grid'], 'fields': {}}
    for name in manifest['storage_encoding']['fields']:
        sm = json.loads((args.source / name / '.zarray').read_text())
        cm = json.loads((args.candidate / name / '.zarray').read_text())
        sa = json.loads((args.source / name / '.zattrs').read_text())
        ca = json.loads((args.candidate / name / '.zattrs').read_text())
        if sm['shape'] != cm['shape'] or sm['chunks'] != cm['chunks'] or sa['units'] != ca['units']:
            raise ValueError('field shape, chunks or units changed')
        stats = {'source_bytes': 0, 'compressed_bytes': 0, 'storage_max_error': 0,
                 'displayed_max_error': 0, 'max_difference_from_current_display': 0,
                 'missing_mask_mismatches': 0, 'rh_70_threshold_mismatches': 0, 'units': sa['units']}
        squares = 0.0
        count = 0
        for index, hour in enumerate(manifest['lead_hours']):
            key = f'{index}.0.0'
            before, source = read_values(args.source / name / key, sm, sa)
            after, candidate = read_values(args.candidate / name / key, cm, ca)
            if not np.array_equal(np.isnan(source), np.isnan(candidate)):
                raise ValueError(f'{name} F{hour}: missing mask changed')
            valid = np.isfinite(source)
            displayed = candidate.astype('float16').astype('float64')
            current = source.astype('float16').astype('float64')
            if not np.isfinite(displayed[valid]).all():
                raise ValueError('finite source became nonfinite after display conversion')
            errors = np.abs(candidate[valid] - source[valid])
            stats['source_bytes'] += len(before)
            stats['compressed_bytes'] += len(after)
            if errors.size:
                stats['storage_max_error'] = max(stats['storage_max_error'], float(errors.max()))
                stats['displayed_max_error'] = max(stats['displayed_max_error'], float(np.abs(displayed[valid] - source[valid]).max()))
                stats['max_difference_from_current_display'] = max(stats['max_difference_from_current_display'], float(np.abs(displayed[valid] - current[valid]).max()))
                squares += float(np.sum(errors**2))
                count += errors.size
            if name.startswith('relative_humidity'):
                stats['rh_70_threshold_mismatches'] += int(np.count_nonzero((source >= 70) != (candidate >= 70)))
        stats['storage_rmse'] = float(np.sqrt(squares / max(count, 1)))
        report['fields'][name] = stats
        print(name, stats, flush=True)
    report['source_bytes'] = sum(s['source_bytes'] for s in report['fields'].values())
    report['compressed_bytes'] = sum(s['compressed_bytes'] for s in report['fields'].values())
    report['reduction_percent'] = 100 * (1 - report['compressed_bytes'] / report['source_bytes'])
    args.report.write_text(json.dumps(report, indent=2) + '\n')
    print(f"Total reduction: {report['reduction_percent']:.2f}%")

if __name__ == '__main__':
    main()
