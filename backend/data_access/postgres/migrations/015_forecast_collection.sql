CREATE TABLE IF NOT EXISTS forecast_definitions (
    id UUID PRIMARY KEY,
    owner_id UUID NOT NULL REFERENCES app_users(id),
    definition_key TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    title TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    document JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (owner_id, definition_key, version)
);
CREATE TABLE IF NOT EXISTS forecast_assignments (
    id UUID PRIMARY KEY,
    owner_id UUID NOT NULL REFERENCES app_users(id),
    definition_id UUID NOT NULL REFERENCES forecast_definitions(id),
    title TEXT NOT NULL,
    published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deadline TIMESTAMPTZ,
    snapshot JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS forecast_drafts (
    assignment_id UUID NOT NULL REFERENCES forecast_assignments(id),
    user_id UUID NOT NULL REFERENCES app_users(id),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    responses JSONB NOT NULL,
    PRIMARY KEY (assignment_id, user_id)
);
CREATE TABLE IF NOT EXISTS forecast_submissions (
    id UUID PRIMARY KEY,
    assignment_id UUID NOT NULL REFERENCES forecast_assignments(id),
    user_id UUID NOT NULL REFERENCES app_users(id),
    request_key UUID NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    submitted_at TIMESTAMPTZ NOT NULL,
    late BOOLEAN NOT NULL,
    sha256 TEXT NOT NULL,
    payload JSONB NOT NULL,
    UNIQUE (assignment_id, user_id, request_key),
    UNIQUE (assignment_id, user_id, revision)
);
CREATE INDEX IF NOT EXISTS forecast_submissions_assignment_idx
    ON forecast_submissions (assignment_id, submitted_at DESC);
