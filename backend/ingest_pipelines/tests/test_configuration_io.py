"""YAML configuration migration preserves scientific values and fails clearly."""
import json

import pytest

from backend.configuration_io import load_document, dump_document
from backend.ingest_pipelines import configuration


def test_yaml_comments_and_scalar_types(tmp_path):
    path = tmp_path / 'settings.yaml'
    path.write_text('''# operator annotation
cycle: 2026-12-08T00:00:00Z
switch_name: on
enabled: false
age: 2d
unset: null
threshold: 0.01
members: [0, 1, 2]
''')
    assert load_document(path) == {
        'cycle': '2026-12-08T00:00:00Z', 'switch_name': 'on', 'enabled': False,
        'age': '2d', 'unset': None, 'threshold': 0.01, 'members': [0, 1, 2]}


@pytest.mark.parametrize('text', [
    'enabled: false\nenabled: true\n',
    'profiles: {surface: {workers: 1, workers: 2}}',
    'value: .nan', 'value: .inf',
    'value: !!python/object:builtins.object {}',
    '12: value',
])
def test_invalid_yaml_is_rejected_with_filename(tmp_path, text):
    path = tmp_path / 'bad.yaml'
    path.write_text(text)
    with pytest.raises(ValueError, match='bad.yaml'):
        load_document(path)


def test_generated_comments_and_recipe_fingerprint_survive_format_changes(tmp_path):
    from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import fingerprint
    data = {'cycle': 'latest', 'variables': {'temperature': {
        'source': 't', 'units': 'K', 'statistics': ['identity']}},
        'minimum_valid_fraction': 0.8, 'lead_hours': [0, 1, 2]}
    original = tmp_path / 'original.json'
    original.write_text(json.dumps(data))
    converted = tmp_path / 'converted.yaml'
    text = dump_document(data, kind='recipe')
    assert '# Forecast hours from initialization' in text
    assert text == dump_document(data, kind='recipe')
    converted.write_text(text + '# extra operator explanation\n')
    assert load_document(converted) == data
    assert fingerprint(load_document(original)) == fingerprint(load_document(converted))


def test_legacy_overlay_is_retained_and_ambiguous_overlays_fail(tmp_path, monkeypatch):
    monkeypatch.setattr(configuration, 'INGEST_JOBS_ROOT', tmp_path)
    (tmp_path / 'service_profiles.yaml').write_text('version: 1\nvalue: original\n')
    (tmp_path / 'service_profiles.local.json').write_text('{"value": "legacy"}')
    with pytest.warns(FutureWarning, match='Migrate'):
        assert configuration.load_configuration('services', {})['value'] == 'legacy'
    (tmp_path / 'service_profiles.local.yaml').write_text('value: updated\n')
    with pytest.raises(ValueError, match='Both'):
        configuration.load_configuration('services', {})


def test_retention_enabled_requires_explicit_boolean(tmp_path, monkeypatch):
    monkeypatch.setattr(configuration, 'INGEST_JOBS_ROOT', tmp_path)
    (tmp_path / 'retention_policies.yaml').write_text(
        'version: 1\npipelines: {hrrr: {processed: {enabled: "false"}}}\n')
    with pytest.raises(ValueError, match='enabled must be true or false'):
        configuration.load_configuration('retention', {})
