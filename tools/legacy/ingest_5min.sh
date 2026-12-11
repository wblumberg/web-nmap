#!/bin/bash

source /home/gblumberg/.bashrc
#/home/gblumberg/opt/miniforge3/etc/profile.d/conda.sh
conda activate nmap_api
which python
ingest_repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
export PYTHONPATH="$ingest_repo_root"
cd /home/gblumberg/ingest/satellite

pwd
ls *

python nc2zarr.py /data/base/goes_conus/ /data/store/raster/satellite/ --satellite=GOES-19 --skip-existing
python nc2zarr.py /data/base/goes_conus/ /data/store/raster/satellite/ --satellite=GOES-18 --skip-existing

# We're gonna CD to the webnmap directory
export PYTHONPATH="$ingest_repo_root"
cd "$ingest_repo_root"

python -m backend.ingest_pipelines.observations.recon.run --keep-all --verbose
