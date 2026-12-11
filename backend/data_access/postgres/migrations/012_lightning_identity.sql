-- Existing rows without lightning_id remain unchanged and are not deduplicated.
CREATE UNIQUE INDEX IF NOT EXISTS points_lightning_identity_idx
    ON points (source_id, valid_time, (properties->>'lightning_id'))
    WHERE source_id = 'LIGHTNING' AND properties ? 'lightning_id';
