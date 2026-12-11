-- Application identity and immutable product-export records. No procedure storage.
CREATE TABLE IF NOT EXISTS app_users (
    id UUID PRIMARY KEY,
    issuer TEXT NOT NULL,
    email TEXT NOT NULL,
    cloudflare_subject TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (issuer, email)
);

CREATE TABLE IF NOT EXISTS product_exports (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES app_users(id),
    created_at TIMESTAMPTZ NOT NULL,
    feature_count INTEGER NOT NULL CHECK (feature_count >= 0),
    sha256 TEXT NOT NULL,
    payload JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS product_exports_user_created_idx
    ON product_exports (user_id, created_at DESC);
