"""Reuse ATCF decoding and publication for NOMADS Ensemble Tracker."""
from backend.ingest_pipelines.observations.cyclones.feeds import main

if __name__ == '__main__':
    raise SystemExit(main('tracker'))
