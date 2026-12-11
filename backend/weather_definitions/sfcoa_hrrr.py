"""Native SPC ingestion metadata; plotting is maintained separately in JavaScript."""
from backend.configuration_io import load_document
from backend.paths import PROJECT_ROOT

INPUT_PATTERN = r'spc_post\.t(?P<hour>\d{2})z\.sfcoa_hrrr\.(?P<revision>firstguess|final)\.nc'
STORE_PATTERN = (r'^sfcoa_hrrr_(?P<year>\d{4})(?P<month>\d{2})(?P<day>\d{2})_'
                 r'(?P<hour>\d{2})(?P<minute>\d{2})_(?P<revision>firstguess|final)_(?P<digest>[0-9a-f]{16})\.zarr$')
FIELDS = load_document(PROJECT_ROOT/'backend/weather_definitions/sfcoa_hrrr_fields.yaml')

# The existing browser transport consumes 2D fields. Publish each native
# pressure slice at a stable key while retaining its source and pressure.
ISOBARIC_LEVELS_PA = (92500, 85000, 70000, 50000, 25000)
ISOBARIC_VARIABLES = {
    'uwin': ('m s-1', 'U-Wind Component'),
    'vwin': ('m s-1', 'V-Wind Component'),
    'tmpk': ('K', 'Air Temperature'),
    'mixr': ('kg kg-1', 'Water Vapor Mixing Ratio'),
    'hght': ('m', 'Geopotential Height'),
}
SURFACE_FIELDS = FIELDS.copy()
ISOBARIC_FIELDS = {
    f'{name}_{pressure // 100}mb': {
        'source': name, 'pressure_pa': pressure, 'units': units,
        'label': f'{pressure // 100} hPa {label}',
    }
    for name, (units, label) in ISOBARIC_VARIABLES.items()
    for pressure in ISOBARIC_LEVELS_PA
}
# Keep native vector components unrotated and in m/s. Plotting chooses
# RawVectorField's relative_to option; ingestion does not apply grid rotation.
WIND_FIELDS = load_document(PROJECT_ROOT/'backend/weather_definitions/sfcoa_hrrr_winds.yaml')
# Additional native diagnostics are kept separate from the original plotting
# catalog: adding ingestion fields does not require a frontend plotting recipe.
DIAGNOSTIC_FIELDS = load_document(PROJECT_ROOT/'backend/weather_definitions/sfcoa_hrrr_diagnostics.yaml')
FIELDS = {**SURFACE_FIELDS, **ISOBARIC_FIELDS, **WIND_FIELDS, **DIAGNOSTIC_FIELDS}
