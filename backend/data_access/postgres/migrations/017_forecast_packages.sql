ALTER TABLE forecast_assignments ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE forecast_assignments ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ;
ALTER TABLE forecast_assignments ADD COLUMN IF NOT EXISTS replacement_id UUID REFERENCES forecast_assignments(id);
