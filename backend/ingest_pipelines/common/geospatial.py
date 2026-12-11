"""Locate interpreter-owned PROJ data before GDAL's first CRS lookup."""
import os
from pathlib import Path
import sys


def configure_proj_data():
    """Supply Conda's data directory when Python is used without activation.

    Keep explicitly configured PROJ_DATA/PROJ_LIB paths. Pyogrio's initial
    automatic probe can emit an error before it falls back to this same valid
    directory; configuring the path first avoids that failed probe.
    """
    if os.environ.get('PROJ_DATA') or os.environ.get('PROJ_LIB'):
        return
    directory = Path(sys.prefix) / 'share' / 'proj'
    if (directory / 'proj.db').is_file():
        os.environ['PROJ_DATA'] = str(directory)
