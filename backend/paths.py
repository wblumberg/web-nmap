"""Repository paths shared by command-line pipelines and API services."""
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
SETTINGS_ROOT = PROJECT_ROOT / 'settings'
INGEST_JOBS_ROOT = SETTINGS_ROOT / 'ingest_jobs'
FIELD_RECIPES_ROOT = SETTINGS_ROOT / 'field_recipes'
GRID_ENCODINGS_ROOT = SETTINGS_ROOT / 'grid_encodings'
PYTHON_RUNTIMES_FILE = SETTINGS_ROOT / 'python_runtimes.yaml'
PYTHON_ENVIRONMENTS_ROOT = PROJECT_ROOT / 'environments' / 'python'
REFERENCE_ROOT = PROJECT_ROOT / 'reference_data'
BASEMAP_CACHE_ROOT = PROJECT_ROOT / '.cache' / 'basemaps'
