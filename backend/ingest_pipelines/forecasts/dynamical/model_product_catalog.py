"""The requested GEFS, IFS ENS and GFS products, with explicit source recipes.

Regenerate checked-in configs and display metadata with:
  python -m backend.ingest_pipelines.forecasts.dynamical.model_product_catalog
"""
from __future__ import annotations
import json
from pathlib import Path

from . import regional_product_catalog as regional
from .upper_air_products import extend_suite

MS_PER_KNOT = 1852 / 3600
MODELS = {
    'gefs050': ('noaa-gefs-forecast-16-day-0-5-degree-virtual', 'DYNAMICAL_GEFS050', 'GEFS 0.5°', True),
    'ifs_ens': ('ecmwf-ifs-ens-forecast-6-day-0-25-degree-virtual', 'DYNAMICAL_IFS_ENS', 'ECMWF IFS ENS · 6-day virtual', True),
    'gfs': ('noaa-gfs-forecast-virtual', 'DYNAMICAL_GFS', 'GFS · virtual', False),
}
MODELS.update(regional.MODELS)


def source(name, units, level=None, **extra):
    result = {'source': name, 'input_units': units, **extra}
    if level is not None:
        result.update(group='pressure_level', selectors={'pressure_level': level})
    return result


def build_suite(model):
    if model in regional.MODELS:
        return regional.build_suite(model)
    dataset, source_id, label, ensemble = MODELS[model]
    config = {'dataset_id': dataset, 'source_id': source_id, 'label': label,
              'mode': 'ensemble' if ensemble else 'deterministic', 'cycle': 'latest',
              'bbox': [-130, 20, -60, 55], 'lead_hours': 'all',
              'minimum_members': (31 if model == 'gefs050' else 51) if ensemble else 1,
              'minimum_valid_fraction': 0.8, 'max_output_gib': 8,
              'resolve_inputs': True, 'product_suite': 'requested-v1',
              'variables': {}, 'unavailable_products': {}}
    displays = []

    def add(name, recipe, units, title, style, stats=None, scale=1, **display):
        stats = stats or (['mean'] if ensemble else ['identity'])
        config['variables'][name] = {**recipe, 'units': units, 'scale': scale,
                                     'statistics': stats, 'label': title, 'style': style}
        if name in ('precipitation_type', 'precipitation_interval', 'precipitation_rate', 'precipitation_run_total', 'wind_gust'):
            config['variables'][name]['allow_missing_initialization'] = True
        # Keep component fields as vector inputs without scalar menu products.
        if style == 'wind_component':
            return
        for stat in stats:
            spec = {'type': stat} if isinstance(stat, str) else stat
            kind = spec['type']
            suffix = spec.get('name', kind)
            field = name if kind == 'identity' else f'{name}_{suffix}'
            item_style = ('probability' if kind in ('probability_exceedance', 'category_probability') else
                          'ptype' if kind == 'dominant_category' else
                          f'spread_{style}' if kind == 'spread' else style)
            stat_label = {'identity': '', 'mean': 'Mean ', 'max': 'Maximum ', 'spread': 'Spread '}.get(kind, '')
            item_title = spec.get('label', stat_label + title)
            displays.append({'key': 'dynamical_suite_' + field, 'fields': [field], 'style': item_style,
                             'label': item_title, 'units': 'percent' if item_style == 'probability' else units,
                             'available_for': [source_id], **display})
        if ensemble and 'mean' in stats and 'spread' in stats:
            displays.append({'key': f'dynamical_suite_{name}_mean_spread',
                             'fields': [f'{name}_mean', f'{name}_spread'], 'style': 'mean_spread',
                             'base_style': style, 'units': units, 'label': title + ' · Mean and Spread',
                             'available_for': [source_id], **display})

    def probability(name, recipe, units, title, thresholds, suffix, scale=1):
        add(name, recipe, units, title, 'scalar', [
            {'type': 'probability_exceedance', 'threshold': value, 'name': f'prob_gt_{value}{suffix}',
             'label': f'Probability {title} > {value} ' + {'jkg': 'J/kg', 'm2s2': 'm²/s²', 'kt': 'kt', 'in': 'in'}[suffix]} for value in thresholds], scale=scale)

    def bulk(component):
        return {'derive': 'difference', 'inputs': {
            'upper': source('wind_' + component, 'm s-1', 500),
            'lower': source('wind_' + component + '_10m', 'm s-1')}}

    if ensemble:
        for level in (500, 850, 700):
            add(f'geopotential_height_{level}hpa', source('geopotential_height', 'm', level),
                'm', f'{level}-mb Heights', 'height', ['mean', 'spread'], contour_interval=6 if level == 500 else 3)
        add('temperature_850hpa', source('temperature', 'degree_Celsius', 850),
            'degree_Celsius', '850-mb Temperature', 'temperature', ['mean', 'max', 'spread'])
        add('temperature_2m', source('temperature_2m', 'degree_Celsius'),
            'degree_Celsius', '2-m Temperature', 'temperature', ['mean', 'max'])
    else:
        for level in (925, 850, 700, 500, 300, 200):
            add(f'geopotential_height_{level}hpa', source('geopotential_height', 'm', level),
                'm', f'{level}-mb Heights', 'height', contour_interval=6 if level <= 500 else 3)
            if level != 200:
                add(f'temperature_{level}hpa', source('temperature', 'degree_Celsius', level),
                    'degree_Celsius', f'{level}-mb Temperature', 'temperature')
            for component in ('u', 'v'):
                add(f'wind_{component}_{level}hpa', source('wind_' + component, 'm s-1', level),
                    'm s-1', f'{level}-mb {component.upper()} Wind', 'wind_component')
            displays.append({'key': f'dynamical_suite_wind_{level}hpa',
                             'fields': [f'wind_u_{level}hpa', f'wind_v_{level}hpa'],
                             'style': 'wind_vector', 'units': 'm s-1',
                             'label': f'{level}-mb Winds', 'available_for': [source_id]})
        add('temperature_2m', source('temperature_2m', 'degree_Celsius'),
            'degree_Celsius', '2-m Temperature', 'temperature')
        for name, title in [('composite_reflectivity', 'Composite Reflectivity'),
                            ('derived_radar_reflectivity_1000m', 'Derived Reflectivity · 1000 m')]:
            add(name, source(name, 'dBZ'), 'dBZ', title, 'reflectivity')
        add('haines_index', source('haines_index_surface', '1'), '1', 'Surface Haines Index', 'haines')
        for component in ('u', 'v'):
            add(f'storm_motion_{component}', source(f'{component}_component_storm_motion_6000_0m', 'm s-1'),
                'm s-1', f'Storm Motion {component.upper()} · 0–6 km', 'wind_component')
        displays.append({'key': 'dynamical_suite_storm_motion', 'fields': ['storm_motion_u', 'storm_motion_v'],
                         'style': 'wind_vector', 'units': 'm s-1', 'label': 'Storm Motion · 0–6 km', 'available_for': [source_id]})
        for component in ('u', 'v'):
            add(f'bulk_wind_difference_10m_500hpa_{component}', bulk(component), 'm s-1',
                f'10-m to 500-mb Wind Difference {component.upper()}', 'wind_component')
        displays.append({'key': 'dynamical_suite_bulk_wind_difference',
                         'fields': ['bulk_wind_difference_10m_500hpa_u', 'bulk_wind_difference_10m_500hpa_v'],
                         'style': 'wind_vector', 'units': 'm s-1', 'label': '10-m to 500-mb Bulk Wind Difference', 'available_for': [source_id]})

    add('dewpoint_2m', source('dew_point_temperature_2m', 'degree_Celsius'),
        'degree_Celsius', '2-m Dewpoint', 'dewpoint')
    if model == 'ifs_ens':
        ptype = {'derive': 'ptype_ecmwf', 'inputs': {'code': source('categorical_precipitation_type_surface', '1')}}
    else:
        prefix = 'instantaneous_' if model == 'gfs' else ''
        ptype = {'derive': 'ptype_flags', 'inputs': {
            key: source(prefix + value, '1') for key, value in {
                'rain': 'categorical_rain_surface', 'snow': 'categorical_snow_surface',
                'freezing_rain': 'categorical_freezing_rain_surface', 'sleet': 'categorical_ice_pellets_surface'}.items()}}
    ptype_stats = ([{'type': 'category_probability', 'value': value, 'name': 'prob_' + key,
                     'label': 'Probability of ' + title} for key, value, title in
                    [('freezing_rain', 3, 'Freezing Rain'), ('snow', 2, 'Snow'), ('rain', 1, 'Rain'), ('sleet', 4, 'Sleet')]]
                   + [{'type': 'dominant_category', 'name': 'dominant',
                       'label': 'Dominant Precipitation Type · Precipitating Members'}]) if ensemble else ['identity']
    add('precipitation_type', ptype, '1', 'Precipitation Type', 'ptype', ptype_stats)
    cape = source('most_unstable_convective_available_potential_energy_surface' if model == 'ifs_ens' else 'convective_available_potential_energy_surface', 'J kg-1', valid_min=0)
    pwat = source('precipitable_water_atmosphere', 'kg m-2', valid_min=0)
    if ensemble:
        probability('most_unstable_cape' if model == 'ifs_ens' else 'surface_cape', cape, 'J kg-1',
                    'Most-unstable CAPE' if model == 'ifs_ens' else 'Surface-based CAPE', [1000, 2000, 3000, 4000], 'jkg')
        probability('precipitable_water', pwat, 'inch', 'Precipitable Water', [1, 2], 'in', scale=1/25.4)
        probability('bulk_wind_difference_10m_500hpa', {'derive': 'bulk_wind_speed', 'inputs': {
            'u_upper': source('wind_u', 'm s-1', 500), 'u_lower': source('wind_u_10m', 'm s-1'),
            'v_upper': source('wind_v', 'm s-1', 500), 'v_lower': source('wind_v_10m', 'm s-1')}},
            'knots', '10-m to 500-mb Wind Difference', [30, 40, 50], 'kt', scale=1/MS_PER_KNOT)
    else:
        add('surface_cape', cape, 'J kg-1', 'Surface-based CAPE', 'cape')
        add('precipitable_water', pwat, 'inch', 'Precipitable Water', 'pwat', scale=1/25.4)
    if model != 'ifs_ens':
        add('tropopause_pressure', source('pressure_tropopause', 'Pa'), 'hPa', 'Tropopause Pressure', 'tropopause', scale=0.01)
        srh = source('storm_relative_helicity_3000_0m', 'm2 s-2', max_abs=2000)
        if ensemble:
            probability('srh_0_3km', srh, 'm2 s-2', '0–3 km SRH', [100, 200, 300], 'm2s2')
        else:
            add('srh_0_3km', srh, 'm2 s-2', '0–3 km SRH', 'srh')
    else:
        config['unavailable_products'] = {
            'tropopause_pressure_mean': 'The six-day IFS ENS virtual dataset does not provide tropopause pressure.',
            **{f'srh_0_3km_prob_gt_{n}m2s2': 'The six-day IFS ENS virtual dataset does not provide 0–3 km SRH or the matching model storm-motion diagnostic.' for n in (100, 200, 300)}}
    add('pressure_msl', source('pressure_reduced_to_mean_sea_level', 'Pa'), 'hPa', 'Mean Sea Level Pressure',
        'pressure', ['mean', 'spread'] if ensemble else ['identity'], scale=0.01, contour_interval=4)
    rh = ({'derive': 'relative_humidity', 'inputs': {
        'temperature': source('temperature_2m', 'degree_Celsius'), 'dewpoint': source('dew_point_temperature_2m', 'degree_Celsius')}}
        if model == 'ifs_ens' else source('relative_humidity_2m', 'percent', valid_min=0, valid_max=100))
    add('relative_humidity_2m', rh, 'percent', '2-m Relative Humidity', 'humidity')
    swe = source('snow_water_equivalent_surface', 'm', valid_min=0)
    depth = ({'derive': 'snow_depth', 'inputs': {'swe': swe, 'density': source('snow_density_surface', 'kg m-3')}}
             if model == 'ifs_ens' else source('snow_thickness_surface', 'm', valid_min=0))
    add('snow_depth', depth, 'm', 'Snow Depth', 'snow_depth')
    add('snow_water_equivalent', swe, 'm', 'Snow Water Equivalent', 'snow_water')
    native_amount = source('total_precipitation_surface', 'kg m-2', valid_min=0)
    if model == 'gefs050':
        run_total = {'derive': 'ncep_run_total', 'inputs': {'amount': native_amount}}
        interval = native_amount
    else:
        run_total = source('total_precipitation_run_total_surface', 'kg m-2', valid_min=0)
        interval = ({'derive': 'run_total_interval', 'inputs': {'amount': run_total}} if model == 'ifs_ens' else native_amount)
    total_stats = ['mean', 'max'] if ensemble else ['identity']
    add('precipitation_run_total', run_total, 'mm', 'Total Precipitation · Since Initialization', 'precipitation', total_stats)
    add('precipitation_interval', interval, 'mm', 'Precipitation · Native Interval', 'precipitation', total_stats)
    rate_name = 'average_precipitation_rate_surface' if model == 'gefs050' else 'precipitation_rate_surface'
    rate_title = 'Precipitation Rate' + (' · Native-period Average' if model == 'gefs050' else ' · Instantaneous')
    add('precipitation_rate', source(rate_name, 'kg m-2 s-1', valid_min=0), 'mm h-1', rate_title, 'precipitation_rate', scale=3600)
    suffix = '_mean' if ensemble else ''
    for component in ('u', 'v'):
        add(f'wind_{component}_10m', source(f'wind_{component}_10m', 'm s-1'),
            'm s-1', f'10-m {component.upper()} Wind', 'wind_component')
    displays.append({'key': 'dynamical_suite_wind_10m' + ('_mean' if ensemble else ''),
                     'fields': ['wind_u_10m' + suffix, 'wind_v_10m' + suffix], 'style': 'wind_vector',
                     'units': 'm s-1', 'label': ('Mean ' if ensemble else '') + '10-m Winds', 'available_for': [source_id]})
    gust = source('wind_gust_10m' if model == 'ifs_ens' else 'wind_gust_surface', 'm s-1', valid_min=0)
    if ensemble:
        probability('wind_gust', gust, 'knots', 'Surface Wind Gust', [30, 40, 50], 'kt', scale=1/MS_PER_KNOT)
    else:
        add('wind_gust', gust, 'knots', 'Surface Wind Gust', 'wind_speed', scale=1/MS_PER_KNOT)
    for item in displays:
        name = item['key'].removeprefix('dynamical_suite_')
        style = item['style']
        if style in ('height', 'pressure') or style == 'wind_vector':
            group = 'shear' if name.startswith(('bulk_wind', 'storm_motion')) else 'overlays'
        elif name.startswith(('dewpoint', 'relative_humidity', 'precipitable_water')):
            group = 'moisture'
        elif 'cape' in name:
            group = 'instability'
        elif name.startswith(('bulk_wind', 'srh')):
            group = 'shear'
        elif name.startswith(('snow', 'precipitation_type')):
            group = 'winter'
        elif name.startswith(('precipitation', 'composite_reflectivity', 'derived_radar')):
            group = 'precipitation'
        elif name.startswith('haines'):
            group = 'composite'
        else:
            group = 'basic'
        item['group'] = group
        if subgroup := regional.storm_attribute_subgroup(name):
            item.update(group='storm_attributes', subgroup=subgroup)
        item['ensemble_tags'] = ([] if not ensemble else
            ['MNSD'] if style == 'mean_spread' else
            ['PR'] if style == 'probability' else
            ['SD'] if style.startswith('spread_') else
            ['MX'] if name.endswith('_max') else
            ['MN'] if name.endswith('_mean') else
            ['MODE'] if name.endswith('_dominant') else [])
    return extend_suite(config, displays)


def generate():
    from backend.paths import PROJECT_ROOT
    from backend.configuration_io import dump_document
    directory = PROJECT_ROOT / 'settings/field_recipes/dynamical_org/operational'
    directory.mkdir(parents=True, exist_ok=True)
    preview_directory = directory.parent / 'previews/full_suites'
    preview_directory.mkdir(parents=True, exist_ok=True)
    combined = {}
    for model in MODELS:
        config, displays = build_suite(model)
        (directory / (model + '_conus.yaml')).write_text(dump_document(config, kind='recipe'))
        preview = {**config, 'lead_hours': ([.25, .5, .75, 1] if model == 'rrfs_subhourly' else [0, 1, 2] if model in regional.MODELS else [0, 6, 12])}
        (preview_directory / (model + '_conus.yaml')).write_text(dump_document(preview, kind='recipe'))
        from backend.ingest_pipelines.forecast_models import SOURCE_ALIASES
        for item in displays:
            item = {**item, 'available_for': sorted(set(item['available_for']) | {SOURCE_ALIASES[k] for k in item['available_for'] if k in SOURCE_ALIASES})}
            if item['key'] in combined:
                combined[item['key']]['available_for'] = sorted(set(combined[item['key']]['available_for'] + item['available_for']))
            else:
                combined[item['key']] = item
    # Validation inventory only. Hand-maintained frontend plotting dictionaries
    # are deliberately never written by this generator.
    destination = PROJECT_ROOT / 'backend/weather_definitions/dynamical_products.generated.json'
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(list(combined.values()), indent=2) + '\n')
    from backend.ingest_pipelines.forecast_models import SOURCE_ALIASES
    (PROJECT_ROOT / 'frontend/src/config/modelSources.generated.json').write_text(json.dumps(SOURCE_ALIASES, indent=2) + '\n')
    print('Generated', len(combined), 'display products and', len(MODELS), 'processing suites')


if __name__ == '__main__':
    generate()
