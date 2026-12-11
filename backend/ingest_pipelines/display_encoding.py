"""Field-specific display storage defaults and legacy/benchmark overrides."""
from backend.configuration_io import load_document
from backend.paths import GRID_ENCODINGS_ROOT

DEFAULT_ENCODING = 'float16'
ENCODINGS = (DEFAULT_ENCODING, 'legacy', 'display-v1')
DEFAULT_MODEL_ENCODING = 'packed-v1'
MODEL_ENCODINGS = (DEFAULT_MODEL_ENCODING, *ENCODINGS)


def display_policy(feed, encoding):
    if encoding not in MODEL_ENCODINGS:
        raise ValueError(f'unknown encoding profile: {encoding}')
    if encoding == DEFAULT_MODEL_ENCODING and feed == 'sfcoa':
        raise ValueError('packed-v1 is a model publication profile')
    if encoding in ('legacy', DEFAULT_ENCODING, DEFAULT_MODEL_ENCODING):
        return None
    feed = {'gefs050': 'gefs', 'ifs_ens': 'ifs', 'rrfs18': 'rrfs84'}.get(feed, feed)
    path = GRID_ENCODINGS_ROOT / encoding / f'{feed}.yaml'
    if not path.exists():
        if feed == 'rrfs_subhourly':
            return None
        raise ValueError(f'{encoding} has no validated profile for {feed}')
    return load_document(path)


def default_display_policy(fields, *, source_id=''):
    """Use half precision for display variables; retain known precision holds."""
    specs = {}
    for name, attrs in fields.items():
        if name.endswith('_member_count'):
            continue
        units = attrs.get('units', '1')
        held = (units in ('kg kg-1', 'kg m-3') or name.startswith('mixr_')
                or 'mass_density' in name or 'column_mass' in name
                or name == 'pyrocb_firepower_threshold'
                or (source_id == 'SPC_SFCOA_HRRR' and name == 'relh_2m'))
        if held:
            continue
        spec = {'dtype': 'float16', 'units': units, 'preserve_display': True}
        if units == 'Pa':
            spec.update(scale_factor=100.0, add_offset=0.0)
        if '_prob_' in name or units == 'K km-1':
            spec['compressor'] = {'cname': 'zstd', 'clevel': 6, 'shuffle': 'bit'}
        specs[name] = spec
    if not specs:
        return None
    return {'version': 1, 'compressor': {'cname': 'zstd', 'clevel': 6, 'shuffle': 'byte'}, 'fields': specs}


def default_model_storage_policy(fields, *, source_id=''):
    """Pack selected physical fields; retain the existing policy elsewhere.

    Packing is lossy by at most half the configured increment before the GPU's
    Float16 conversion. Units remain physical; CF scale/offset describes storage.
    Probabilities/spreads are intentionally excluded from these rounding budgets.
    """
    policy = default_display_policy(fields, source_id=source_id)
    if policy is None:
        return None
    for name, attrs in fields.items():
        if name not in policy['fields']:
            continue
        statistic = attrs.get('statistic', '')
        if ('probability' in statistic or statistic == 'spread' or '_prob_' in name
                or name.endswith('_spread')):
            continue
        units = attrs.get('units', '1')
        dtype, scale = None, None
        if units in ('degree_Celsius', 'K'):
            dtype, scale = 'int16', 0.1
        elif units == 'm s-1' and (name in ('wind_u', 'wind_v') or name.startswith(('wind_u_', 'wind_v_'))):
            dtype, scale = 'int16', 0.1
        elif units in ('percent', '%') and (name == 'rh' or name.startswith('relative_humidity_')):
            dtype, scale = ('int16' if source_id == 'DYNAMICAL_IFS_ENS' else 'uint8'), 1.0
        if dtype:
            # Do not preserve_display: the explicitly selected increments may
            # change previously displayed values, within the stated error budget.
            policy['fields'][name] = {'dtype': dtype, 'units': units,
                'scale_factor': scale, 'add_offset': 0.0}
    return policy
