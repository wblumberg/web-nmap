"""Validate exact event-count probability packing over each sampled store's full cycle.

A constant denominator is accepted only when effective member counts are equal
at every finite probability cell, the count lattice reconstructs the source to
Float32 tolerance, and every displayed Float16 value is unchanged.
"""
from collections import defaultdict
import argparse
import json
from pathlib import Path
from time import perf_counter
import numpy as np
from numcodecs import Blosc
from .benchmark_model_encoding import encode_values, metrics, physical_values


def analyze(directory):
    path = directory / 'manifest.json'
    manifest = json.loads(path.read_text())
    groups = defaultdict(list)
    for record in manifest['records']:
        if record['candidate'] == 'current' and record['family'] == 'probability':
            groups[(record['model'], record['field'], record['source_store'])].append(record)
    validations = []
    for (model, field, source_store), sampled in groups.items():
        store = Path(source_store)
        group = json.loads((store / '.zattrs').read_text())
        n = group['selected_member_count']
        attrs = json.loads((store / field / '.zattrs').read_text())
        meta = json.loads((store / field / '.zarray').read_text())
        count_name = attrs['source_variable'] + '_member_count'
        count_meta = json.loads((store / count_name / '.zarray').read_text())
        count_attrs = json.loads((store / count_name / '.zattrs').read_text())
        report = {'model': model, 'field': field, 'source_store': source_store, 'denominator': n,
                  'frames': meta['shape'][0], 'valid': True, 'max_reconstruction_error': 0.,
                  'changed_display_cells': 0, 'variable_denominator_cells': 0,
                  'source_bytes': 0, 'candidate_bytes': {}, 'finite_probability_cells': 0, 'out_of_probability_range_cells': 0}
        if not isinstance(n, int) or not 0 < n < 255 or attrs.get('statistic') not in ('probability_exceedance','category_probability'):
            report.update(valid=False, reason='unsupported ensemble size or probability statistic')
            validations.append(report)
            continue
        packing = {'dtype': 'uint8', 'scale_factor': 100.0 / n, 'add_offset': 0.0}
        sample_indices = {s['index']: s for s in manifest['plan']['samples'] if s['model'] == model and s['store'] == source_store}
        for index in range(meta['shape'][0]):
            key = f'{index}.0.0'
            chunk = store / field / key
            raw = chunk.read_bytes() if chunk.exists() else b''
            if not raw and meta.get('fill_value') != 'NaN':
                raise ValueError('unsupported missing-chunk fill value')
            values = physical_values(raw, meta, attrs) if raw else np.full(np.prod(meta['shape'][-2:]), np.nan)
            count_chunk = store / count_name / key
            counts = physical_values(count_chunk.read_bytes(), count_meta, count_attrs) if count_chunk.exists() else np.full(values.shape, np.nan)
            finite = np.isfinite(values)
            report['finite_probability_cells'] += int(finite.sum())
            report['out_of_probability_range_cells'] += int(np.count_nonzero(finite & ((values < 0) | (values > 100.0001))))
            report['variable_denominator_cells'] += int(np.count_nonzero(finite & (counts != n)))
            encoded, decode_attrs, fill = encode_values(values, 'event_count_packed', packing)
            restored = np.where(encoded == fill, np.nan, encoded.astype('float64') * packing['scale_factor'])
            error = np.abs(restored[finite] - values[finite])
            report['max_reconstruction_error'] = max(report['max_reconstruction_error'], float(error.max()) if error.size else 0.)
            report['changed_display_cells'] += int(np.count_nonzero(values[finite].astype('float16') != restored[finite].astype('float16')))
            report['source_bytes'] += len(raw)
            for level in [3, 6]:
                for shuffle, code in [('byte', Blosc.SHUFFLE), ('bit', Blosc.BITSHUFFLE)]:
                    codec = Blosc(cname='zstd', clevel=level, shuffle=code)
                    started = perf_counter()
                    compressed = codec.encode(encoded)
                    encode_ms = (perf_counter() - started) * 1000
                    candidate = f'event_count_packed-{shuffle}-zstd{level}'
                    report['candidate_bytes'][candidate] = report['candidate_bytes'].get(candidate, 0) + (len(compressed) if finite.any() else 0)
                    if index in sample_indices:
                        sample = sample_indices[index]
                        base = next(r for r in sampled if r['sample'] == sample['sample'])
                        spec = sample['fields'][field]
                        manifest['records'].append({**base, 'candidate': candidate, 'mode': 'event_count_packed',
                            'reference': False, 'exported': False, 'path': None,
                            'compressed_bytes': len(compressed), 'encode_ms': encode_ms,
                            'encoding': {**packing, 'units': attrs['units']},
                            'compressor': {'cname': 'zstd', 'clevel': level, 'shuffle': shuffle},
                            'denominator': n, 'full_cycle_count_validation': True,
                            **metrics(values, restored, False, spec.get('thresholds', []))})
        report['valid'] = (report['variable_denominator_cells'] == 0 and report['changed_display_cells'] == 0
                           and report['max_reconstruction_error'] < 1e-4 and report['out_of_probability_range_cells'] == 0)
        if not report['valid']:
            manifest['records'] = [r for r in manifest['records'] if not
                (r['model'] == model and r['field'] == field and r['source_store'] == source_store and r['mode'] == 'event_count_packed')]
        validations.append(report)
        print(model, field, 'valid', report['valid'], 'frames', report['frames'], flush=True)
    manifest['ensemble_count_validation'] = validations
    path.write_text(json.dumps(manifest, indent=2, allow_nan=False) + '\n')
    return validations


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    if any(r['mode'] == 'event_count_packed' for r in json.loads((args.directory / 'manifest.json').read_text())['records']):
        raise ValueError('event-count comparison already present; start with an unaugmented manifest')
    result = analyze(args.directory)
    args.report.write_text(json.dumps(result, indent=2) + '\n')

if __name__ == '__main__':
    main()
