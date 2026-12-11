"""Choose one encoding per sampled field, consistently across all its times.

The mixed policy is a proposal: provisional error budgets and unchanged sampled
threshold classifications do not replace scientific/product validation.
"""
from __future__ import annotations
import argparse
from collections import defaultdict
import json
from pathlib import Path
import numpy as np
from numcodecs import Blosc
from .benchmark_model_encoding import encode_values, physical_values


def summarize(manifest):
    groups = defaultdict(list)
    for record in manifest['records']:
        groups[(record['model'], record['field'])].append(record)
    models = {}
    selections = []
    for (model, field), records in groups.items():
        cases = defaultdict(list)
        for record in records:
            cases[record['candidate']].append(record)
        baseline = cases['current']
        samples = {r['sample'] for r in baseline}
        viable = {name: rows for name, rows in cases.items()
                  if {r['sample'] for r in rows} == samples and not any(r['display_nonfinite_count'] for r in rows)}
        # Keep physically tiny mixing ratios in Float32 until the plotter can
        # retain a well-scaled backing field. Equal display output alone does
        # not establish adequate precision for physical sampling/diagnostics.
        hold_reason = None
        if baseline[0]['family'] == 'mixing-ratio':
            hold_reason = 'Keep physical Float32 until scaled backing for tiny mixing ratios is validated; existing display underflow is recorded.'
        if model == 'sfcoa' and field == 'relh_2m':
            hold_reason = 'Units metadata says percent but observed values are approximately 0..1; resolve fraction/percent normalization before lossy packing.'
        if hold_reason:
            viable = {name: rows for name, rows in viable.items() if name == 'current' or rows[0]['mode'] == 'float32'}
        unchanged = {name: rows for name, rows in viable.items()
                     if all(r['max_difference_from_current_display'] == 0 for r in rows)}
        mixed = {name: rows for name, rows in viable.items()
                 if all(r['max_difference_from_current_display'] <= r['additional_display_error_budget'] + 1e-12
                        and not any(r['threshold_changes_from_current_display'].values()) for r in rows)}
        size = lambda rows: sum(r['compressed_bytes'] for r in rows)
        conservative_name = min(unchanged, key=lambda name: size(unchanged[name]))
        mixed_name = min(mixed, key=lambda name: size(mixed[name]))
        summary = {'model': model, 'field': field, 'family': baseline[0]['family'], 'units': baseline[0]['units'],
                   'samples': sorted(samples), 'source_bytes': size(baseline), 'hold_reason': hold_reason}
        for label, name in [('unchanged_display', conservative_name), ('proposed_mixed', mixed_name)]:
            rows = cases[name]
            summary[label] = {'candidate': name, 'compressed_bytes': size(rows),
                'encoding': rows[0].get('encoding', {'dtype': 'float32', 'units': baseline[0]['units']}),
                'compressor': rows[0].get('compressor'),
                'storage_max_error': max(r['storage_max_error'] for r in rows),
                'displayed_max_error': max(r['displayed_max_error'] for r in rows),
                'max_difference_from_current_display': max(r['max_difference_from_current_display'] for r in rows),
                'display_zeroed_nonzero_count': sum(r['display_zeroed_nonzero_count'] for r in rows),
                'current_display_zeroed_nonzero_count': sum(r['current_display_zeroed_nonzero_count'] for r in rows),
                'publisher_extension_required': rows[0]['mode'] == 'scaled_float16'}
        selections.append(summary)
        aggregate = models.setdefault(model, {'field_count': 0, 'field_samples': 0, 'source_bytes': 0,
            'unchanged_display_bytes': 0, 'proposed_mixed_bytes': 0})
        aggregate['field_count'] += 1
        aggregate['field_samples'] += len(samples)
        aggregate['source_bytes'] += size(baseline)
        aggregate['unchanged_display_bytes'] += summary['unchanged_display']['compressed_bytes']
        aggregate['proposed_mixed_bytes'] += summary['proposed_mixed']['compressed_bytes']
    for model in models.values():
        for label in ['unchanged_display', 'proposed_mixed']:
            model[label + '_reduction_percent'] = 100 * (1 - model[label + '_bytes'] / model['source_bytes'])
    return {'method': 'One encoding per field across all sampled times; mixing ratios and SfcOA humidity held as Float32; mixed requires provisional error budget and zero additional sampled threshold changes.',
            'models': models, 'fields': selections, 'rejected_candidates': manifest['rejected']}


def export_selected(manifest, summary, directory):
    chosen = {(r['model'], r['field']): {'current', r['unchanged_display']['candidate'], r['proposed_mixed']['candidate']}
              for r in summary['fields']}
    samples = {(s['model'], s['sample']): s for s in manifest['plan']['samples']}
    for record in manifest['records']:
        record['exported'] = record['candidate'] in chosen[(record['model'], record['field'])]
        if not record['exported'] or record.get('path'):
            continue
        sample = samples[(record['model'], record['sample'])]
        path = Path(sample['store']) / record['field']
        meta = json.loads((path / '.zarray').read_text())
        attrs = json.loads((path / '.zattrs').read_text())
        key = f"{sample['index']}.0.0" if len(meta['shape']) == 3 else '0.0'
        values = physical_values((path / key).read_bytes(), meta, attrs)
        encoded, packing, fill = encode_values(values, record['mode'], (record['encoding'] if record['mode'] == 'event_count_packed' else sample['fields'][record['field']].get('packing')))
        options = record['compressor']
        codec = Blosc(cname='zstd', clevel=options['clevel'], shuffle=Blosc.SHUFFLE if options['shuffle'] == 'byte' else Blosc.BITSHUFFLE)
        compressed = codec.encode(encoded)
        if len(compressed) != record['compressed_bytes']:
            raise ValueError('export recompression differs from measured size')
        target = directory / record['model'] / record['field'] / record['sample'] / record['candidate']
        target.mkdir(parents=True, exist_ok=True)
        (target / '.zarray').write_text(json.dumps({**meta, 'shape': meta['shape'][-2:], 'chunks': meta['shape'][-2:],
            'dtype': encoded.dtype.str, 'fill_value': fill, 'compressor': codec.get_config()}))
        (target / '.zattrs').write_text(json.dumps({**attrs, **packing, '_ARRAY_DIMENSIONS': ['y', 'x']}))
        (target / '0.0').write_bytes(compressed)
        record['path'] = target.relative_to(directory).as_posix()


def add_timings(summary, paths):
    for runtime, path in paths.items():
        if not path:
            continue
        report = json.loads(Path(path).read_text())
        records = {(r['model'], r['field'], r['sample'], r['candidate']): r for r in report['records']}
        for model, stats in summary['models'].items():
            totals = {label: 0. for label in ['current', 'unchanged_display', 'proposed_mixed']}
            for field in summary['fields']:
                if field['model'] != model:
                    continue
                for sample in field['samples']:
                    for label in totals:
                        candidate = 'current' if label == 'current' else field[label]['candidate']
                        record = records[model, field['field'], sample, candidate]
                        totals[label] += record['decode_ms'] + record['convert_ms']
            stats.setdefault('decoder_totals_ms', {})[runtime] = totals


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--node-report', type=Path)
    parser.add_argument('--browser-report', type=Path)
    args = parser.parse_args()
    path = args.directory / 'manifest.json'
    manifest = json.loads(path.read_text())
    summary = summarize(manifest)
    add_timings(summary, {'node': args.node_report, 'firefox': args.browser_report})
    export_selected(manifest, summary, args.directory)
    path.write_text(json.dumps(manifest, indent=2, allow_nan=False) + '\n')
    args.report.write_text(json.dumps(summary, indent=2, allow_nan=False) + '\n')
    for model, values in summary['models'].items():
        print(model, values)

if __name__ == '__main__':
    main()
