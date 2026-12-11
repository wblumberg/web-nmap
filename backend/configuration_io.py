"""Read commentable settings without changing JSON publication/data contracts."""
from pathlib import Path
import json
import math
import re

import yaml


class SettingsLoader(yaml.SafeLoader):
    """Reject duplicate keys; retain timestamp and YAML 1.1 boolean-like strings."""


SettingsLoader.yaml_implicit_resolvers = {
    key: [(tag, pattern) for tag, pattern in values
          if tag not in ('tag:yaml.org,2002:timestamp', 'tag:yaml.org,2002:bool')]
    for key, values in yaml.SafeLoader.yaml_implicit_resolvers.items()
}
SettingsLoader.add_implicit_resolver(
    'tag:yaml.org,2002:bool', re.compile(r'^(?:true|false)$'), list('tf'))


def _mapping(loader, node):
    result = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=True)
        if not isinstance(key, str):
            raise ValueError(f'Configuration keys must be strings at line {key_node.start_mark.line + 1}')
        if key in result:
            raise ValueError(f'Duplicate configuration key {key!r} at line {key_node.start_mark.line + 1}')
        result[key] = loader.construct_object(value_node, deep=True)
    return result


SettingsLoader.add_constructor('tag:yaml.org,2002:map', _mapping)


def _validate_value(value, active=None):
    active = set() if active is None else active
    if value is None or type(value) in (str, bool, int):
        return
    if type(value) is float and math.isfinite(value):
        return
    if type(value) in (dict, list):
        if id(value) in active:
            raise ValueError('Recursive aliases are not supported in configuration')
        active.add(id(value))
        for child in value.values() if isinstance(value, dict) else value:
            _validate_value(child, active)
        active.remove(id(value))
        return
    raise ValueError(f'Unsupported configuration value: {type(value).__name__}')


def load_document(path):
    """Read YAML settings or an explicitly supplied legacy JSON file."""
    path = Path(path)
    try:
        text = path.read_text()
        value = json.loads(text) if path.suffix == '.json' else yaml.load(text, Loader=SettingsLoader)
        _validate_value(value)
        return value
    except (ValueError, yaml.YAMLError) as exc:
        raise ValueError(f'{path}: {exc}') from exc


COMMENTS = {
    'version': 'Settings schema version; independent of package and weather-data versions.',
    'jobs': 'Executable jobs only. API sources and browser products are registered separately.',
    'profiles': 'Profiles control execution; editing a profile does not install or start services.',
    'limits': 'Delivery waiting slots and timeouts are separate from normal ingest locks.',
    'max_jobs': 'Maximum cooperating heavy jobs; actual capacity is also limited by CPU and RAM.',
    'workers_per_job': 'Upper target per job, further constrained by available shared capacity.',
    'reserved_cpus': 'CPU capacity reserved for the API and other host work.',
    'reserved_memory_gib': 'Host RAM reserve in GiB; not a per-worker allocation.',
    'memory_per_worker_gib': 'Estimated RAM per worker used to calculate the shared budget.',
    'native_threads': 'Native library threads per worker; coordinate with process/worker counts.',
    'kind': 'Service kind, storage layout, or retention target type as defined by this schema.',
    'interval': 'Scheduled service interval; it does not change the upstream data cadence.',
    'arguments': 'Native CLI arguments in order; environment placeholders are expanded without a shell.',
    'input': 'Delivery contract: stdin bytes or a completed file, not an API source identifier.',
    'framing': 'raw, ldm-metadata, and file inputs are distinct delivery protocols.',
    'timeout_seconds': 'Execution timeout after delivery acquires a slot, in seconds.',
    'queue_timeout_seconds': 'Maximum wait for a delivery slot, in seconds.',
    'write_requires': 'Environment keys required for writes; keep credential values outside this file.',
    'enabled': 'Controls this retention policy; this setting alone does not execute deletion.',
    'max_age': 'Age eligibility threshold, not a guarantee of deletion; use null to leave unset.',
    'keep_latest': 'Protect newest eligible-layout stores even if they exceed the age threshold.',
    'min_idle': 'Protect recently modified candidates; duration is separate from data valid-time age.',
    'preview_root': 'Alternate processed-data root used only for preview cleanup.',
    'patterns': 'Candidate patterns within the configured root; review scope before applying cleanup.',
    'cycle': 'Initialization time or latest; keep explicit timestamps quoted.',
    'bbox': 'Geographic bounds in degrees: west, south, east, north.',
    'lead_hours': 'Forecast hours from initialization, not valid timestamps; all requests the full horizon.',
    'minimum_members': 'Minimum source members required by this recipe.',
    'minimum_valid_fraction': 'Required finite-member fraction for ensemble calculations.',
    'variables': 'Output field keys map to native inputs or derived calculations, before plotting.',
    'source': 'Native provider variable; selectors and unit conversions are applied by ingest.',
    'selectors': 'Native coordinate selections; pressure coordinate units must match the source.',
    'statistics': 'identity preserves a field; other statistics derive named output fields.',
    'threshold': 'Threshold is interpreted in the physical units of the associated calculation.',
    'storage_encoding': 'Explicit numeric storage policy; changing precision can affect scientific results.',
    'dtype': 'Stored numeric type; Float16 is lossy unless the field is exactly representable.',
    'units': 'Physical units of this field; preserve spelling and conversion conventions.',
    'scale_factor': 'Physical value = stored value * scale_factor + add_offset.',
    'add_offset': 'Physical offset applied after scaling.',
    'compressor': 'Compression choices are separate from numeric precision and packing.',
    'preserve_display': 'Keep the established display interpretation while applying storage encoding.',
    'stored_contours': 'Independently published contours require archived full-precision inputs.',
}
HEADERS = {
    'recipe': 'Model field recipe. Durable generated comments are maintained in backend/configuration_io.py.\nGenerated operational/preview recipes may be overwritten; maintain lasting changes in their generator.',
    'encoding': 'Numeric display-storage profile. Read dtype, units, scaling and missing-value rules together.',
    'weather': 'Maintained SfcOA native-field definitions; browser rendering is maintained separately.\nWind components retain their documented native orientation and physical units.',
    'settings': 'Operator settings. Exported overrides and local overlays retain their documented precedence.\nThis file contains configuration, not credentials, runtime state or published weather data.',
}


def dump_document(value, *, kind='settings'):
    """Emit readable YAML with reproducible comments, including during generation."""
    _validate_value(value)
    text = yaml.safe_dump(value, sort_keys=False, allow_unicode=True, width=100)
    lines = ['# ' + line for line in HEADERS[kind].splitlines()]
    documented = set()
    for line in text.splitlines():
        match = re.match(r'^(\s*)([A-Za-z_][A-Za-z0-9_]*):', line)
        if match and match[2] in COMMENTS and match[2] not in documented:
            lines.append(match[1] + '# ' + COMMENTS[match[2]])
            documented.add(match[2])
        lines.append(line)
    return '\n'.join(lines) + '\n'
