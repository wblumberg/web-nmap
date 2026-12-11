"""Declare and configure backend data sources for cyclones."""

from .types.db_source import CycloneTrackDBSource

# ATCF forecast tracks ingested into the `atcf_tracks` hypertable.
ATCF_TRACKS_DB = CycloneTrackDBSource(
    source_id_="ATCF_TRACKS",
    label_="ATCF Cyclone Tracks",
    source_type="MISC",
    data_category="cyclone_tracks",
    default_selected=-9999,
    timeline_hours=240,
)

ENSEMBLE_TRACKER_DB = CycloneTrackDBSource(
    source_id_='ENSEMBLE_TRACKER', label_='NCEP Ensemble Tracker',
    source_type='MISC', data_category='cyclone_tracks', default_selected=-9999, timeline_hours=240,
)
