"""Small configuration helpers shared by pipeline operations."""
from __future__ import annotations

import copy
from backend.configuration_io import load_document
from pathlib import Path
import re
import warnings

from backend.paths import INGEST_JOBS_ROOT

CONFIGURATION_FILENAMES = {
    'services': 'service_profiles',
    'resources': 'resource_limits',
    'retention': 'retention_policies',
    'ldm': 'delivery_profiles',
}

def merge(base, override):
    result = copy.deepcopy(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge(result[key], value)
        else:
            result[key] = copy.deepcopy(value)
    return result


def load_configuration(name, env):
    filename = CONFIGURATION_FILENAMES[name]
    default = INGEST_JOBS_ROOT / (filename + '.yaml')
    configured = env.get('WEBNMAP_' + name.upper() + '_FILE')
    path = Path(configured).expanduser() if configured else default
    result = load_document(path)
    if not isinstance(result, dict):
        raise ValueError(f'{path}: configuration must be a mapping')
    if not configured:
        local = INGEST_JOBS_ROOT / (filename + '.local.yaml')
        legacy = INGEST_JOBS_ROOT / (filename + '.local.json')
        if local.exists() and legacy.exists():
            raise ValueError(f'Both {local} and {legacy} exist; keep one local overlay')
        if not local.exists() and legacy.exists():
            warnings.warn(f'Migrate {legacy} to {local}; loading the legacy overlay for compatibility',
                          FutureWarning, stacklevel=2)
            local = legacy
        if local.exists():
            override = load_document(local)
            if not isinstance(override, dict):
                raise ValueError(f'{local}: local overlay must be a mapping')
            result = merge(result, override)
    if type(result.get('version')) is not int or result['version'] != 1:
        raise ValueError(f'{path}: unsupported configuration version')
    if name == 'retention':
        for job, targets in result.get('pipelines', {}).items():
            for target, policy in targets.items():
                if 'enabled' in policy and type(policy['enabled']) is not bool:
                    raise ValueError(f'{path}: {job}.{target}.enabled must be true or false')
    return result


def expand(value, env):
    """Expand ${NAME} and nested ${NAME:-default}; never invoke a shell."""
    pattern = re.compile(r'\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^{}]*))?\}')
    for _ in range(20):
        if '${' not in value:
            return value
        def replace(match):
            name, fallback = match.groups()
            found = env.get(name)
            if found:
                return found
            if fallback is not None:
                return fallback
            raise ValueError(f'Set {name} in the project .env or exported environment')
        updated = pattern.sub(replace, value)
        if updated == value:
            break
        value = updated
    raise ValueError('Unresolved or recursive environment reference')
