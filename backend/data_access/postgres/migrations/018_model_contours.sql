-- Run identity partitions retention: a 16-day forecast must not live for 16
-- extra days merely because its valid times lie in the future.
CREATE TABLE IF NOT EXISTS model_contour_frames (
    init_time TIMESTAMPTZ NOT NULL,
    source_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    lead_seconds INTEGER NOT NULL CHECK (lead_seconds >= 0),
    valid_time TIMESTAMPTZ NOT NULL,
    signature TEXT NOT NULL,
    metadata JSONB NOT NULL,
    PRIMARY KEY (init_time, source_id, product_id, lead_seconds)
);
SELECT create_hypertable('model_contour_frames', 'init_time',
    chunk_time_interval => INTERVAL '6 hours', if_not_exists => TRUE);
CREATE TABLE IF NOT EXISTS model_contours (
    init_time TIMESTAMPTZ NOT NULL,
    source_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    lead_seconds INTEGER NOT NULL CHECK (lead_seconds >= 0),
    member_id TEXT NOT NULL,
    statistic TEXT NOT NULL CHECK (statistic IN ('member', 'mean', 'deterministic')),
    level_value DOUBLE PRECISION NOT NULL,
    geom geometry(MultiLineString, 4326) NOT NULL,
    PRIMARY KEY (init_time, source_id, product_id, lead_seconds, member_id, statistic, level_value)
);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema()
               AND table_name='model_contours' AND column_name='level_m') THEN
        ALTER TABLE model_contours RENAME COLUMN level_m TO level_value;
    END IF;
END $$;
SELECT create_hypertable('model_contours', 'init_time',
    chunk_time_interval => INTERVAL '6 hours', if_not_exists => TRUE);
SELECT add_retention_policy('model_contours', INTERVAL '48 hours', if_not_exists => TRUE);
SELECT add_retention_policy('model_contour_frames', INTERVAL '48 hours', if_not_exists => TRUE);
