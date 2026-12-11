-- Identity for the new GEMPAK-independent text surface decoder only.
-- Timescale unique indexes include valid_time (the partition key).
-- Existing GEMPAK imports remain untouched; do not run both ingesters on
-- overlapping feeds unless duplicate historical/live rows are acceptable.
CREATE UNIQUE INDEX IF NOT EXISTS points_python_surface_identity_idx
    ON points (source_id, station_id, valid_time)
    WHERE properties->>'ingest_decoder' = 'python-surface-v1';
