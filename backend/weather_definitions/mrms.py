"""Shared NOAA MRMS v12.2 GRIB identities, units, masks and display metadata.

Reference: https://www.nssl.noaa.gov/projects/mrms/operational/tables.php
Run this module to regenerate the frontend catalog and expanded pqact rule.
"""
import json
from pathlib import Path

DISPLAY_REVISION = 'mrms2'
# Absolute error limits in stored physical units. Integer-like products are exact.
FLOAT16_ERROR_LIMITS = {
    'reflectivity': 0., 'rotation': 0., 'probability': 0., 'precip_flag': 0.,
    'echo_top': .01, 'hail': .05, 'qpe': .05, 'precip_rate': .05,
    'quality': .001, 'vil': .1,
}
PRODUCTS = {}


def add(name, category, parameter, label, style, units, group, missing=(-1, -3), **extra):
    PRODUCTS[name] = dict(name=name, category=category, parameter=parameter,
        label=label, style=style, units=units, group=group, missing=list(missing),
        level='00.00' if category in (6, 8) else '00.50',
        float16_error_limit=FLOAT16_ERROR_LIMITS[style],
        spatial_reduction=2 if style == 'rotation' else 1, **extra)


for name, category, parameter, label in [
    ('MergedBaseReflectivityQC', 11, 0, 'Base Reflectivity QC'),
    ('MergedReflectivityQCComposite', 10, 0, 'Composite Reflectivity QC'),
    ('ReflectivityAtLowestAltitude', 3, 57, 'Reflectivity at Lowest Altitude'),
]:
    add(name, category, parameter, label, 'reflectivity', 'dBZ', 'mrms_reflectivity', (-99, -999))

# Rotation Track Sources
ROTATION_TRACK_TIMES = [30, 60, 120, 240, 360, 1440]
ROTATION_TRACK_TIMES = [60] # WGB Edits to only include 60 minute rotation track for now
for midlevel, first in [(False, 2), (True, 14)]:
    for index, minutes in enumerate(ROTATION_TRACK_TIMES):
        add(f'RotationTrack{"ML" if midlevel else ""}{minutes}min', 3, first + index,
            f'{"3–6" if midlevel else "0–2"} km Rotation Track · {minutes} min · 2×2 Maximum',
            'rotation', '0.001 s-1', 'mrms_rotation', (0,), window_minutes=minutes)

# MESH Max Over the past N minutes
MESH_MAX_TIMES = [30, 60, 120, 240, 360, 1440]
MESH_MAX_TIMES = [] # WGB Edits to not include any MESH Max for now
for index, minutes in enumerate(MESH_MAX_TIMES):
    add(f'MESHMax{minutes}min', 3, 29 + index, f'Maximum Hail Size · {minutes} min',
        'hail', 'mm', 'mrms_hail', window_minutes=minutes)


# MESH/POSH Current
add('MESH', 3, 28, 'Maximum Estimated Hail Size', 'hail', 'mm', 'mrms_hail')
add('POSH', 3, 27, 'Probability of Severe Hail', 'probability', '%', 'mrms_hail')

# Echo Top by different dBZ thresholds
ECHO_TOP_THRESHOLDS = [18, 30, 50, 60]
ECHO_TOP_THRESHOLDS = [30] # WGB Edits to only include 30 dBZ Echo Top for now
for index, threshold in enumerate(ECHO_TOP_THRESHOLDS):
    add(f'EchoTop_{threshold}', 3, 44 + index, f'{threshold} dBZ Echo Top',
        'echo_top', 'km MSL', 'mrms_echo_tops')

# Precipitation Flag and Precipitation Rate
add('PrecipFlag', 6, 0, 'Precipitation Classification', 'precip_flag', 'flag', 'mrms_precipitation')
add('PrecipRate', 6, 1, 'Precipitation Rate', 'precip_rate', 'mm h-1', 'mrms_precipitation')

# RadarOnly and MultiSensor QPE
PRECIP_QPE_TIMES = [1, 3, 6, 12, 24, 48, 72]
PRECIP_QPE_TIMES = [24] # WGB Edits to only include 24 hour QPE for now
for index, hours in enumerate(PRECIP_QPE_TIMES):
    add(f'RadarOnly_QPE_{hours:02d}H', 6, 2 + index, f'Radar-only QPE · {hours} h',
        'qpe', 'mm', 'mrms_precipitation', window_minutes=hours * 60)
    for pass_number, first in [(1, 30), (2, 37)]:
        add(f'MultiSensor_QPE_{hours:02d}H_Pass{pass_number}', 6, first + index,
            f'Multisensor QPE · {hours} h · Pass {pass_number}', 'qpe', 'mm',
            'mrms_precipitation', window_minutes=hours * 60, pass_number=pass_number)

# WGB Edits to not include radar quality index and VIL.  These can be added back in if needed.
# Radar Quality Index
#add('RadarQualityIndex', 8, 0, 'Radar Quality Index', 'quality', '1', 'mrms_quality')

# Vertically Integrated Liquid
#add('VIL', 3, 41, 'Vertically Integrated Liquid', 'vil', 'kg m-2', 'mrms_echo_tops')

# Precipitation flags
PRECIP_FLAGS = {0: 'No precipitation', 1: 'Warm stratiform rain', 3: 'Snow',
    6: 'Convective rain', 7: 'Rain mixed with hail', 10: 'Cold stratiform rain',
    91: 'Tropical / stratiform mix', 96: 'Tropical / convective mix'}


def generate():
    from backend.paths import PROJECT_ROOT
    root = PROJECT_ROOT
    
    # This code will generate the frontend catalog and pqact rule for MRMS products.  It is run as a script from the command line.  So if you comment out some of the products above, it will not be included in the generated files.
    (root / 'frontend/src/config/mrmsProducts.generated.json').write_text(
        json.dumps({'products': list(PRODUCTS.values()), 'precip_flags': PRECIP_FLAGS}, indent=2) + '\n')
    names = '|'.join(PRODUCTS)
    # The frontend uses this list of products to generate the product selection menu and generate product visualization recipes using Autumnplot-GL.
    
    # Construct LDM pqact rule for MRMS products.  This is a tab-separated file with the following columns:
    rule = ('FNEXRAD\t' + r'^/data/ldm/pub/native/radar/MRMS/[^/]+/CONUS/(MRMS_(' + names
        + r')_[0-9]+\.[0-9]+_[0-9]{8}-[0-9]{6}\.grib2(\.gz)?)$' + '\n'
        + '\tFILE\t-close -overwrite /data/incoming/mrms/CONUS/\\1\n')
    (root / 'deploy/ldm_rules/mrms.pqact.conf').write_text('# Generated by backend.ingest_pipelines.imagery.mrms.product_catalog; tab-separated pqact syntax.\n' + rule)
    
    
    print(f'Generated {len(PRODUCTS)} MRMS products and expanded pqact rule')


if __name__ == '__main__':
    generate()
