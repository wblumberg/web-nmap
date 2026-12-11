"""Native HRRR/RRFS products verified against dynamical.org surface catalogs.

Keep source species, vertical layers and accumulation periods explicit. Missing
RRFS diagnostics are recorded rather than substituted with a different quantity.
"""
from .upper_air_products import extend_suite

MODELS = {
    'hrrr48': ('noaa-hrrr-forecast-48-hour-virtual', 'DYNAMICAL_HRRR48', 'HRRR · 48-hour', False),
    'hrrr18': ('noaa-hrrr-forecast-18-hour-virtual', 'DYNAMICAL_HRRR18', 'HRRR · 18-hour', False),
    'rrfs84': ('noaa-rrfs-forecast-84-hour-virtual', 'DYNAMICAL_RRFS84', 'RRFS · 84-hour', False),
    'rrfs18': ('noaa-rrfs-forecast-18-hour-virtual', 'DYNAMICAL_RRFS18', 'RRFS · 18-hour', False),
    'rrfs_subhourly': ('noaa-rrfs-forecast-sub-hourly-virtual', 'DYNAMICAL_RRFS_SUBHOURLY', 'RRFS · 15-minute', False),
}


def storm_attribute_subgroup(name):
    if name in ('composite_reflectivity', 'derived_radar_reflectivity_1000m', 'hourly_maximum_reflectivity_1km'):
        return 'reflectivity'
    if 'updraft_helicity' in name:
        return 'updraft_helicity'
    if name == 'maximum_upward_velocity':
        return 'updraft_speed'
    if name == 'maximum_downward_velocity':
        return 'downdraft_speed'
    if name in ('wind_gust', 'maximum_wind_speed_10m'):
        return 'surface_winds'
    if name.startswith('maximum_hail_diameter_'):
        return 'hail'
    return None


def build_suite(model):
    dataset, source_id, label, _ = MODELS[model]
    hrrr = model.startswith('hrrr')
    subhourly = model == 'rrfs_subhourly'
    config = dict(dataset_id=dataset, source_id=source_id, label=label,
                  mode='deterministic', cycle='latest', bbox=[-130, 20, -60, 55],
                  lead_hours='all', minimum_members=1, minimum_valid_fraction=1,
                  max_output_gib=96 if model == 'rrfs84' else 64, resolve_inputs=True, product_suite='regional-v1',
                  variables={}, unavailable_products={})
    displays = []

    def add(name, native, input_units, title, style, group, *, units=None, scale=1,
            period=False, missing_initialization=False, available=True, reason=None, **extra):
        if subhourly and native not in SUBHOURLY_FIELDS:
            available = False
            reason = 'Not published in the RRFS 15-minute catalog; use the hourly source.'
        if not available:
            config['unavailable_products'][name] = reason
            return
        recipe = {'source': native, 'input_units': input_units, 'units': units or input_units,
                  'statistics': ['identity'], 'label': title, 'style': style, 'scale': scale, **extra}
        if period or missing_initialization:
            recipe['allow_missing_initialization'] = True
        config['variables'][name] = recipe
        displays.append(dict(key='dynamical_suite_'+name, fields=[name], style=style,
                             units=units or input_units, label=title, group=group,
                             ensemble_tags=[], available_for=[source_id]))
        if subgroup := storm_attribute_subgroup(name):
            displays[-1].update(group='storm_attributes', subgroup=subgroup)

    for name, native, title, style, group in [
        ('temperature_2m', 'temperature_2m', '2-m Temperature', 'temperature', 'basic'),
        ('dewpoint_2m', 'dew_point_temperature_2m', '2-m Dewpoint', 'dewpoint', 'moisture'),
        ('composite_reflectivity', 'composite_reflectivity', 'Composite Reflectivity', 'reflectivity', 'precipitation'),
        ('derived_radar_reflectivity_1000m', 'derived_radar_reflectivity_1000m', 'Derived Reflectivity · 1000 m', 'reflectivity', 'precipitation'),
    ]:
        add(name, native, 'degree_Celsius' if 'temperature' in native else 'dBZ', title, style, group)
    add('pressure_msl', 'pressure_reduced_to_mean_sea_level', 'Pa', 'Mean Sea Level Pressure', 'pressure', 'overlays', units='hPa', scale=.01, contour_interval=4)
    add('precipitation_rate', 'precipitation_rate_surface', 'kg m-2 s-1', 'Precipitation Rate · Instantaneous', 'precipitation_rate', 'precipitation', units='mm h-1', scale=3600, period=True)
    add('precipitation_run_total', 'total_precipitation_run_total_surface', 'kg m-2', 'Total Precipitation · Since Initialization', 'precipitation', 'precipitation', units='mm', period=True)
    add('total_snowfall', 'total_snowfall_run_total_surface', 'm', 'Total Snowfall · Since Initialization', 'snow_depth', 'winter', period=True)
    for name, native, title in [
        ('snowfall_water_equivalent', 'snowfall_water_equivalent_surface' if hrrr else 'total_snow_precipitation_surface', 'Snowfall Water Equivalent · Preceding Hour'),
        ('snowfall_water_equivalent_run_total', 'snowfall_water_equivalent_run_total_surface' if hrrr else 'total_snow_precipitation_run_total_surface', 'Snowfall Water Equivalent · Since Initialization'),
    ]:
        add(name, native, 'kg m-2', title, 'snow_water', 'winter', units='m', scale=.001, period=True)
    for name, native, title, style, group in [
        ('relative_humidity_2m','relative_humidity_2m','2-m Relative Humidity','humidity','moisture'),
        ('snow_depth','snow_thickness_surface','Snow Depth','snow_depth','winter'),
        ('snow_water_equivalent','snow_water_equivalent_surface','Snow Water Equivalent','snow_water','winter'),
        ('pbl_height','planetary_boundary_layer_height_surface','Planetary Boundary Layer Height','pbl_height','basic'),
        ('aerosol_optical_thickness','aerosol_optical_thickness_atmosphere','Aerosol Optical Thickness','aerosol','composite'),
    ]:
        unit = 'percent' if style == 'humidity' else '1' if style == 'aerosol' else 'm'
        # HRRR's AOT has no analysis (F000) record, although forecast leads exist.
        add(name, native, unit, title, style, group, valid_min=0,
            missing_initialization=hrrr and name == 'aerosol_optical_thickness')
    # RRFS publishes aerosol species separately, rather than the HRRR smoke tracer.
    add('column_integrated_mass_density', 'column_integrated_mass_density_atmosphere', 'kg m-2', 'Column Integrated Smoke Mass Density', 'column_mass', 'composite',
        available=hrrr, reason='RRFS publishes individual aerosol species; no undifferentiated HRRR smoke column tracer.')
    add('smoke_mass_density_8m', 'mass_density_8m', 'kg m-3', '8-m Smoke Concentration', 'smoke', 'composite', units='µg m-3', scale=1e9,
        available=hrrr, reason='RRFS publishes particulate organic matter and dust, not the HRRR smoke tracer.',
        before_cycle='2021-12-21T14:00:00', before_cycle_scale=1e-9)
    if not hrrr and not subhourly:
        for species, title in [('dust_dry_below_2p5um','Dust <2.5 µm'), ('dust_dry_from_2p5_to_10um','Dust 2.5–10 µm'),
                               ('dust_dry_below_10um','Dust <10 µm'), ('particulate_organic_matter_dry_below_2p5um','Organic Matter <2.5 µm')]:
            add('column_mass_'+species, 'column_integrated_mass_density_atmosphere_'+species, 'kg m-2', 'Column Mass · '+title, 'column_mass', 'composite')
        add('organic_matter_8m', 'mass_density_8m_particulate_organic_matter_dry_below_2p5um', 'kg m-3', '8-m Organic Matter <2.5 µm', 'smoke', 'composite', units='µg m-3', scale=1e9)
    for name, native, title in [
        ('surface_cape','convective_available_potential_energy_surface','Surface-based CAPE'),
        ('most_unstable_cape','convective_available_potential_energy_255_0mb','Most-unstable CAPE · Lowest 300 hPa'),
        ('mixed_layer_cape','convective_available_potential_energy_90_0mb','Mixed-layer CAPE · Lowest 90 hPa'),
        ('cape_0_3km','convective_available_potential_energy_0_3000m','0–3 km CAPE'),
    ]:
        add(name,native,'J kg-1',title,'cape','instability',valid_min=0)
    for name, native, title in [
        ('effective_layer_srh','effective_layer_helicity_surface','Effective Layer Storm Relative Helicity'),
        ('srh_0_1km','storm_relative_helicity_1000_0m','0–1 km SRH'),
        ('srh_0_3km','storm_relative_helicity_3000_0m','0–3 km SRH'),
    ]:
        add(name,native,'m2 s-2',title,'srh','shear')
    add('hourly_maximum_reflectivity_1km','hourly_maximum_radar_reflectivity_1000m','dBZ','Hourly Maximum Reflectivity · 1 km','reflectivity','precipitation',period=True)
    for direction in ('downward','upward'):
        add('maximum_'+direction+'_velocity', 'maximum_'+direction+'_vertical_velocity_100_1000mb', 'm s-1', 'Hourly Maximum '+direction.title()+' Velocity · 100–1000 hPa', 'vertical_velocity', 'instability', period=True)
    for layer, native_layer in [('0_2km','2000_0m'),('0_3km','3000_0m'),('2_5km','5000_2000m')]:
        for extreme in ('maximum','minimum'):
            add(extreme+'_updraft_helicity_'+layer, extreme+'_updraft_helicity_'+native_layer, 'm2 s-2',
                'Hourly '+extreme.title()+' Updraft Helicity · '+layer.replace('_','–'), 'helicity_max' if extreme == 'maximum' else 'helicity_min', 'shear', period=True,
                available=hrrr or layer != '0_2km', reason='RRFS does not publish 0–2 km maximum/minimum updraft helicity.')
        maximum, minimum = (extreme+'_updraft_helicity_'+layer for extreme in ('maximum','minimum'))
        if maximum in config['variables'] and minimum in config['variables']:
            displays.append(dict(key='dynamical_suite_max_min_updraft_helicity_'+layer,
                fields=[maximum,minimum], style='helicity_extrema', units='m2 s-2',
                label='Hourly Max and Min Updraft Helicity · '+layer.replace('_','–'),
                group='storm_attributes', subgroup='updraft_helicity', ensemble_tags=[], available_for=[source_id]))
    for level in ('surface','atmosphere','0p1sigma'):
        add('maximum_hail_diameter_'+level,'maximum_hail_diameter_'+level,'m','Hourly Maximum Hail Diameter · '+{'surface':'Surface','atmosphere':'Column','0p1sigma':'0.1 sigma'}[level], 'hail', 'precipitation', units='inch', scale=1000/25.4, period=True,
            available=hrrr or level=='surface', reason='RRFS publishes maximum surface hail diameter only.')
    add('maximum_wind_speed_10m','maximum_wind_speed_10m','m s-1','Hourly Maximum 10-m Wind Speed','wind_speed','basic',units='knots',scale=3600/1852,period=True)
    # These are native grid-relative vector components. Display them explicitly;
    # do not silently interpret them as earth-relative barbs.
    for depth in (1000,6000):
        for component in ('u','v'):
            name=f'shear_0_{depth//1000}km_{component}'
            add(name,f'vertical_{component}_component_shear_0_{depth}m','m s-1',
                f'0–{depth//1000} km Shear {component.upper()} · Grid-relative','shear_component','shear',
                available=hrrr or depth==6000,reason='RRFS does not publish native 0–1 km U/V shear; its fixed-height winds are above MSL, not AGL.')
    # Ptype uses all four native instantaneous flags, retaining mixed types.
    inputs={key:{'source':'categorical_'+native+'_surface','input_units':'1'} for key,native in
            [('rain','rain'),('snow','snow'),('freezing_rain','freezing_rain'),('sleet','ice_pellets')]}
    config['variables']['precipitation_type']={'derive':'ptype_flags','inputs':inputs,'units':'1','statistics':['identity'],
        'label':'Precipitation Type','style':'ptype','allow_missing_initialization':True}
    displays.append(dict(key='dynamical_suite_precipitation_type',fields=['precipitation_type'],style='ptype',units='1',
                         label='Precipitation Type',group='winter',ensemble_tags=[],available_for=[source_id]))
    if subhourly:
        config['variables']['relative_humidity_2m']={'derive':'relative_humidity','inputs':{
            'temperature':{'source':'temperature_2m','input_units':'degree_Celsius'},
            'dewpoint':{'source':'dew_point_temperature_2m','input_units':'degree_Celsius'}},
            'units':'percent','statistics':['identity'],'label':'2-m Relative Humidity','style':'humidity'}
        config['unavailable_products'].pop('relative_humidity_2m',None)
        displays.append(dict(key='dynamical_suite_relative_humidity_2m',fields=['relative_humidity_2m'],style='humidity',units='percent',
                             label='2-m Relative Humidity',group='moisture',ensemble_tags=[],available_for=[source_id]))
    return extend_suite(config, displays)


SUBHOURLY_FIELDS = {'temperature_2m','dew_point_temperature_2m','composite_reflectivity',
    'derived_radar_reflectivity_1000m','pressure_reduced_to_mean_sea_level','precipitation_rate_surface',
    'total_precipitation_run_total_surface','total_snow_precipitation_run_total_surface','total_snowfall_run_total_surface'}
