"""Settings file migration preserves local overlays and explicit overrides."""
import json

import pytest

from backend.ingest_pipelines import configuration


@pytest.mark.parametrize('name,filename', [
    ('services', 'service_profiles'),
    ('resources', 'resource_limits'),
    ('retention', 'retention_policies'),
    ('ldm', 'delivery_profiles'),
])
def test_renamed_settings_merge_local_overlays_and_keep_explicit_overrides(
        tmp_path, monkeypatch, name, filename):
    monkeypatch.setattr(configuration, 'INGEST_JOBS_ROOT', tmp_path)
    base = {'version': 1, 'example': {'preserved': True, 'selected': 'base'}}
    (tmp_path / f'{filename}.yaml').write_text(json.dumps(base))
    (tmp_path / f'{filename}.local.yaml').write_text(
        json.dumps({'example': {'selected': 'local'}}))
    assert configuration.load_configuration(name, {})['example'] == {
        'preserved': True, 'selected': 'local'}

    alternate = tmp_path / 'explicit.json'
    alternate.write_text(json.dumps({'version': 1, 'example': {'selected': 'explicit'}}))
    result = configuration.load_configuration(
        name, {f'WEBNMAP_{name.upper()}_FILE': str(alternate)})
    assert result['example'] == {'selected': 'explicit'}
