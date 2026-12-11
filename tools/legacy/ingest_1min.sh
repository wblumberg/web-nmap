#!/bin/bash

source /home/gblumberg/.bashrc
#/home/gblumberg/opt/miniforge3/etc/profile.d/conda.sh
conda activate nmap_api
which python
ingest_repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ingest_repo_root"
export PYTHONPATH="$ingest_repo_root"
pwd
ls *

python -m backend.ingest_pipelines.observations.lightning.run /data/base/lightning/
python -m backend.ingest_pipelines.observations.lsr.run
python -m backend.ingest_pipelines.observations.alerts.run --fetch --shp reference_data/geography/counties/c_18mr25.shp --verbose
python -m backend.ingest_pipelines.observations.vad.run --files-per-station 15 --lookback-minutes 10


