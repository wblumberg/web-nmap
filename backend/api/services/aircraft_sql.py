"""Compatibility entry point; implementation: backend.data_access.postgres.aircraft_sql."""
import importlib
import runpy
import sys
from pathlib import Path

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
    runpy.run_module('backend.data_access.postgres.aircraft_sql', run_name='__main__')
else:
    sys.modules[__name__] = importlib.import_module('backend.data_access.postgres.aircraft_sql')
