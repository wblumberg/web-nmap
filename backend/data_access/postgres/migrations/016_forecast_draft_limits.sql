ALTER TABLE forecast_drafts ALTER COLUMN revision TYPE BIGINT;
CREATE SEQUENCE IF NOT EXISTS forecast_draft_revision_seq AS BIGINT;
SELECT setval('forecast_draft_revision_seq', GREATEST(
    (SELECT last_value FROM forecast_draft_revision_seq),
    (SELECT COALESCE(MAX(revision), 0) FROM forecast_drafts)), true);
CREATE INDEX IF NOT EXISTS forecast_drafts_updated_idx ON forecast_drafts (updated_at);
