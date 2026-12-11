"""Shared pressure-level inputs and display recipes for dynamical composites."""


def extend_suite(config, displays):
    # The 15-minute RRFS surface catalog has no matching pressure-level group.
    if config['dataset_id'] == 'noaa-rrfs-forecast-sub-hourly-virtual':
        return config, displays
    ensemble = config['mode'] == 'ensemble'
    grid_relative = config['dataset_id'].startswith(('noaa-hrrr-', 'noaa-rrfs-'))
    suffix = '_mean' if ensemble else ''
    display_suffix = suffix or ('_grid' if grid_relative else '')
    source_id = config['source_id']

    def field(native, level, units, style):
        name = f'{native}_{level}hpa'
        config['variables'].setdefault(name, {
            'source': native, 'group': 'pressure_level', 'selectors': {'pressure_level': level},
            'input_units': units, 'units': units, 'statistics': ['mean'] if ensemble else ['identity'],
            'label': f'{level}-mb {native.replace("_", " ")}', 'style': style,
        })
        return name + suffix

    for level in (850, 700, 500, 300):
        height = field('geopotential_height', level, 'm', 'height')
        u = field('wind_u', level, 'm s-1', 'wind_component')
        v = field('wind_v', level, 'm s-1', 'wind_component')
        fields = [height, u, v]
        if level != 300:
            fields += [field('temperature', level, 'degree_Celsius', 'temperature'),
                       field('relative_humidity', level, 'percent', 'humidity')]
        displays.append({
            'key': f'dynamical_suite_upper_air_{level}hpa{display_suffix}',
            'fields': fields, 'style': 'upper_air', 'pressure_level': level,
            'label': ('Mean ' if ensemble else '') + f'{level}-mb Heights / ' +
                     ('Winds and Wind Speed' if level == 300 else 'Temperature / Winds / RH ≥70%'),
            'units': 'm / kt' if level == 300 else 'm / °C / kt / percent',
            'height_interval': 120 if level == 300 else 60 if level == 500 else 30,
            'temperature_interval': 5,
            'wind_relative_to': 'grid' if grid_relative else 'earth',
            'group': 'basic', 'ensemble_tags': ['MN'] if ensemble else [],
            'available_for': [source_id],
        })
    return config, displays
