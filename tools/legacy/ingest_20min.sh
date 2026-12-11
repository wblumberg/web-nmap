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

python -m backend.ingest_pipelines.observations.airnow.run --verbose --hours 4

