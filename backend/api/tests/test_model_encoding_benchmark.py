"""Scientific invariants for the cross-model encoding analysis tools."""
import json
from pathlib import Path
import numpy as np
import pytest
from numcodecs import Blosc
from tools.zarr.benchmark_model_encoding import run, encode_values, metrics
from tools.zarr.benchmark_ensemble_counts import analyze
from tools.zarr.summarize_model_encoding import summarize


def store_array(directory, name, data, attrs, *, omit_first=False):
    target = directory / name
    target.mkdir(parents=True)
    data = np.asarray(data, dtype='<f4')
    codec = Blosc(cname='zstd', clevel=3, shuffle=Blosc.SHUFFLE)
    meta = {'zarr_format': 2, 'shape': list(data.shape), 'chunks': [1, *data.shape[1:]],
            'dtype': '<f4', 'compressor': codec.get_config(), 'filters': None,
            'fill_value': 'NaN', 'order': 'C'}
    (target / '.zarray').write_text(json.dumps(meta))
    (target / '.zattrs').write_text(json.dumps(attrs))
    for index in range(len(data)):
        if index == 0 and omit_first:
            continue
        (target / f'{index}.0.0').write_bytes(codec.encode(data[index]))


def probability_plan(tmp_path, denominator=31):
    store = tmp_path / 'source'
    store.mkdir()
    (store / '.zattrs').write_text(json.dumps({'selected_member_count': denominator}))
    values = np.array([[[np.nan] * 2] * 2, [[0, 100 / denominator], [100, np.nan]]], dtype='float32')
    count = np.array([[[0] * 2] * 2, [[denominator, denominator], [denominator, 0]]], dtype='float32')
    store_array(store, 'event_prob_gt_1', values, {'units': 'percent', 'source_variable': 'event', 'statistic': 'probability_exceedance'}, omit_first=True)
    store_array(store, 'event_member_count', count, {'units': '1'})
    plan = {'levels': [3], 'samples': [{'model': 'gefs', 'sample': 'F001', 'index': 1, 'store': str(store),
        'fields': {'event_prob_gt_1': {'units': 'percent', 'family': 'probability', 'display_budget': .03125,
            'thresholds': [10, 50], 'packing': {'dtype': 'int16', 'scale_factor': .01}}}}]}
    return store, plan


def test_roundtrip_and_resumption_keep_complete_reference_samples(tmp_path):
    store, plan = probability_plan(tmp_path)
    output = tmp_path / 'candidate'
    report = run(plan, output)
    assert len(report['records']) == 7
    again = run(plan, output, resume=True)
    assert len(again['records']) == len(report['records'])
    changed = json.loads(json.dumps(plan))
    changed['samples'][0]['fields']['event_prob_gt_1']['units'] = '1'
    with pytest.raises(ValueError, match='completed sample'):
        run(changed, output, resume=True)


@pytest.mark.parametrize('members', [31, 51])
def test_event_counts_validate_full_cycle_and_omitted_initial_chunk(tmp_path, members):
    store, plan = probability_plan(tmp_path, members)
    output = tmp_path / 'candidate'
    run(plan, output)
    validations = analyze(output)
    assert validations[0]['valid'] is True
    assert validations[0]['frames'] == 2
    assert validations[0]['changed_display_cells'] == 0
    assert validations[0]['variable_denominator_cells'] == 0
    assert validations[0]['max_reconstruction_error'] < 1e-4
    report = json.loads((output / 'manifest.json').read_text())
    assert any(r['mode'] == 'event_count_packed' for r in report['records'])


def test_variable_effective_denominator_rejects_count_packing(tmp_path):
    store, plan = probability_plan(tmp_path)
    store_array(store, 'different_counts', [[[0, 0], [0, 0]], [[30, 31], [31, 0]]], {'units': '1'})
    source = store / 'different_counts' / '1.0.0'
    (store / 'event_member_count' / '1.0.0').write_bytes(source.read_bytes())
    output = tmp_path / 'candidate'
    run(plan, output)
    validations = analyze(output)
    assert validations[0]['valid'] is False
    assert validations[0]['variable_denominator_cells'] == 1
    report = json.loads((output / 'manifest.json').read_text())
    assert all(r['mode'] != 'event_count_packed' for r in report['records'])


def test_pressure_normalization_and_subnormal_values_are_measured_physically():
    values = np.array([100123, 101325, np.nan])
    with pytest.raises(ValueError, match='overflow'):
        encode_values(values, 'float16', None)
    encoded, attrs, fill = encode_values(values, 'scaled_float16', None)
    physical = encoded.astype('float64') * attrs['scale_factor']
    stats = metrics(values, physical, True, [])
    assert stats['max_difference_from_current_display'] == 0
    assert stats['display_nonfinite_count'] == 0
    tiny = metrics(np.array([1e-10, .01]), np.array([1e-10, .01]), False, [])
    assert tiny['storage_zeroed_nonzero_count'] == 0
    assert tiny['current_display_zeroed_nonzero_count'] == 1


def test_summary_holds_unit_ambiguities_and_requires_unchanged_thresholds():
    def row(candidate, byte_count, difference, changed):
        return {'model': 'sfcoa', 'field': 'relh_2m', 'family': 'humidity', 'units': '%',
            'sample': 'frame', 'candidate': candidate, 'mode': 'packed' if difference else 'float32',
            'compressed_bytes': byte_count, 'display_nonfinite_count': 0, 'max_difference_from_current_display': difference,
            'additional_display_error_budget': .5, 'threshold_changes_from_current_display': {'70': changed},
            'storage_max_error': difference, 'displayed_max_error': difference,
            'display_zeroed_nonzero_count': 0, 'current_display_zeroed_nonzero_count': 0}
    rows = [row('current', 100, 0, 0), row('packed', 1, .4, 0), row('float32-byte-zstd6', 90, 0, 0)]
    selected = summarize({'records': rows, 'rejected': []})['fields'][0]
    assert selected['proposed_mixed']['candidate'] == 'float32-byte-zstd6'
    assert selected['hold_reason']
    # Even small additional errors must not change sampled contour thresholds.
    for item in rows:
        item.update(model='hrrr48', field='temperature_2m')
    rows[1]['threshold_changes_from_current_display'] = {'0': 1}
    selected = summarize({'records': rows, 'rejected': []})['fields'][0]
    assert selected['proposed_mixed']['candidate'] == 'float32-byte-zstd6'
