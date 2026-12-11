"""Versioned, per-output display encodings with lazy range checks.

Unconfigured fields retain the legacy float32/Zstd3/byte-shuffle encoding.
"""
from __future__ import annotations
import math
import numpy as np


def normalize_compressor(options):
    if not isinstance(options, dict):
        raise ValueError('storage_encoding compressor must be an object')
    result = {'cname': 'zstd', 'clevel': 3, 'shuffle': 'byte', **options}
    if (set(result) != {'cname', 'clevel', 'shuffle'} or result['cname'] != 'zstd'
            or type(result['clevel']) is not int or not 1 <= result['clevel'] <= 9
            or result['shuffle'] not in ('byte', 'bit')):
        raise ValueError('invalid storage_encoding compressor')
    return result


def normalize_storage_policy(policy):
    if policy is None:
        return None
    if not isinstance(policy, dict) or type(policy.get('version')) is not int or policy['version'] != 1:
        raise ValueError('storage_encoding requires version=1')
    if set(policy) - {'version', 'compressor', 'fields'}:
        raise ValueError('unknown storage_encoding option')
    compressor = normalize_compressor(policy.get('compressor', {}))
    fields = policy.get('fields')
    if not isinstance(fields, dict) or not fields:
        raise ValueError('storage_encoding.fields must be a nonempty output-name mapping')
    normalized = {}
    for name, spec in fields.items():
        if not isinstance(spec, dict) or set(spec) - {'dtype', 'units', 'scale_factor', 'add_offset', 'compressor', 'preserve_display'}:
            raise ValueError(f'{name}: invalid storage encoding')
        if spec.get('dtype') not in ('float32', 'float16', 'int16', 'uint8') or not isinstance(spec.get('units'), str):
            raise ValueError(f'{name}: supported dtype and physical units are required')
        item = {'dtype': spec['dtype'], 'units': spec['units']}
        if item['dtype'] in ('int16', 'uint8'):
            scale, offset = spec.get('scale_factor'), spec.get('add_offset', 0)
            if (isinstance(scale, bool) or not isinstance(scale, (int, float)) or not math.isfinite(scale) or scale <= 0
                    or isinstance(offset, bool) or not isinstance(offset, (int, float)) or not math.isfinite(offset)):
                raise ValueError(f'{name}: finite positive scale_factor and finite add_offset required')
            item.update(scale_factor=float(scale), add_offset=float(offset))
        elif 'scale_factor' in spec or 'add_offset' in spec:
            # Float16 hPa with physical Pa metadata is supported by the decoder.
            if (item['dtype'] != 'float16' or item['units'] != 'Pa' or
                    spec.get('scale_factor') != 100 or spec.get('add_offset', 0) != 0):
                raise ValueError(f'{name}: only Float16 hPa packing with physical Pa units is supported')
            item.update(scale_factor=100.0, add_offset=0.0)
        if 'compressor' in spec:
            item['compressor'] = normalize_compressor(spec['compressor'])
        if 'preserve_display' in spec:
            if type(spec['preserve_display']) is not bool:
                raise ValueError(f'{name}: preserve_display must be boolean')
            item['preserve_display'] = spec['preserve_display']
        normalized[name] = item
    return {'version': 1, 'compressor': compressor, 'fields': normalized}


def check_storage_values(values, *, spec, field_name):
    """Reject overflow/fill collisions within each full-resolution Dask block."""
    if np.isinf(values).any():
        raise ValueError(f'{field_name}: infinite values cannot be published')
    finite = values[np.isfinite(values)].astype('float64')
    dtype = np.dtype(spec['dtype'])
    if dtype.kind == 'f':
        if (np.abs((finite - spec.get('add_offset', 0)) / spec.get('scale_factor', 1)) > np.finfo(dtype).max).any():
            raise ValueError(f'{field_name}: {dtype} storage overflow')
    else:
        limits = np.iinfo(dtype)
        low, high = (limits.min + 1, limits.max) if dtype.kind == 'i' else (limits.min, limits.max - 1)
        encoded = np.rint((finite - spec['add_offset']) / spec['scale_factor'])
        if ((encoded < low) | (encoded > high)).any():
            raise ValueError(f'{field_name}: packed {dtype} range or missing-value collision '
                             f'(physical range {finite.min():g}..{finite.max():g})')
    if dtype.kind == 'f' and 'scale_factor' in spec:
        packed = ((finite - spec['add_offset']) / spec['scale_factor']).astype(dtype)
        if (packed == -65504).any():
            raise ValueError(f'{field_name}: scaled Float16 missing-value collision')
    if spec.get('preserve_display'):
        scale, offset = spec.get('scale_factor', 1), spec.get('add_offset', 0)
        encoded = (finite - offset) / scale
        if dtype.kind in 'iu':
            encoded = np.rint(encoded)
        restored = encoded.astype(dtype).astype('float64') * scale + offset
        backing_scale = 100.0 if spec['units'] == 'Pa' else 1.0
        if not np.array_equal((finite / backing_scale).astype('float16'), (restored / backing_scale).astype('float16')):
            raise ValueError(f'{field_name}: encoding would change existing displayed values')
    return values


def prepare_storage(ds, config, compression_key):
    from numcodecs import Blosc
    policy = normalize_storage_policy(config.get('storage_encoding'))
    fields = policy['fields'] if policy else {}
    unknown = set(fields) - set(ds.data_vars)
    if unknown:
        raise ValueError(f'storage_encoding names unknown outputs: {sorted(unknown)}')
    ds = ds.copy(deep=False)
    encoding = {}
    for name, variable in ds.data_vars.items():
        spec = fields.get(name)
        compressor = spec.get('compressor', policy['compressor']) if spec else {'clevel': 3, 'shuffle': 'byte'}
        entry = {'chunks': tuple(1 if dim == 'time' else variable.sizes[dim] for dim in variable.dims),
                 compression_key: Blosc(cname='zstd', clevel=compressor['clevel'],
                     shuffle=Blosc.SHUFFLE if compressor['shuffle'] == 'byte' else Blosc.BITSHUFFLE),
                 'dtype': spec['dtype'] if spec else 'float32', '_FillValue': np.nan}
        if spec:
            if variable.attrs.get('units') != spec['units']:
                raise ValueError(f'{name}: storage policy units do not match physical field units')
            ds[name].data = variable.data.map_blocks(check_storage_values, spec=spec, field_name=name, dtype=variable.dtype)
            if 'scale_factor' in spec:
                entry.update(scale_factor=spec['scale_factor'], add_offset=spec['add_offset'])
                if spec['dtype'] == 'float16':
                    # A finite CF fill code forces scientific readers to promote
                    # to Float32/64 before restoring Pa (NaN fill can retain f16).
                    entry['_FillValue'] = -65504.0
            if spec['dtype'] in ('int16', 'uint8'):
                limits = np.iinfo(spec['dtype'])
                entry.update(scale_factor=spec['scale_factor'], add_offset=spec['add_offset'],
                    _FillValue=int(limits.min if limits.min < 0 else limits.max))
        encoding[name] = entry
    return ds, encoding, policy
