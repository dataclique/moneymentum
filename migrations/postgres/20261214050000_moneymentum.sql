CREATE TABLE portfolio_view (
    view_id TEXT PRIMARY KEY,
    version BIGINT NOT NULL,
    payload JSONB NOT NULL,
    name TEXT GENERATED ALWAYS AS (payload #>> '{Live,name}') STORED,
    status TEXT GENERATED ALWAYS AS (payload #>> '{Live,status}') STORED
);

CREATE TABLE market_catalog_view (
    view_id TEXT PRIMARY KEY,
    version BIGINT NOT NULL,
    payload JSONB NOT NULL
);

CREATE TABLE market_enablement_view (
    view_id TEXT PRIMARY KEY,
    version BIGINT NOT NULL,
    payload JSONB NOT NULL,
    status TEXT GENERATED ALWAYS AS (payload #>> '{Live,status}') STORED
);

CREATE TABLE ingestion_run_view (
    view_id TEXT PRIMARY KEY,
    version BIGINT NOT NULL,
    payload JSONB NOT NULL,
    status TEXT GENERATED ALWAYS AS (payload #>> '{Live,status}') STORED,
    schedule_key TEXT GENERATED ALWAYS AS (payload #>> '{Live,schedule_key}') STORED
);

CREATE UNIQUE INDEX one_running_ingestion_run_per_schedule_key
    ON ingestion_run_view(schedule_key) WHERE status = 'Running';
CREATE INDEX portfolio_status ON portfolio_view(status);
CREATE INDEX market_enablement_status ON market_enablement_view(status);

-- Cached venue equity series (and later account events) keyed by public wallet.
-- Private keys never touch this table; Derive series are upserted by the browser.
CREATE TABLE account_performance_cache
(
    wallet_address TEXT NOT NULL,
    venue TEXT NOT NULL CHECK (venue IN ('hyperliquid', 'derive')),
    equity_points_json TEXT NOT NULL,
    events_json TEXT NOT NULL DEFAULT '[]',
    fetched_at TEXT NOT NULL,
    coverage_start_ms BIGINT,
    coverage_end_ms BIGINT,
    PRIMARY KEY (wallet_address, venue)
);

CREATE INDEX account_performance_cache_fetched_at
    ON account_performance_cache (fetched_at);

CREATE TABLE sleeve_auth (
    digest TEXT PRIMARY KEY,
    wallet TEXT NOT NULL,
    challenge TEXT,
    expires BIGINT NOT NULL
);
CREATE TABLE sleeve_books (
    wallet TEXT NOT NULL,
    revision BIGINT NOT NULL,
    book JSONB NOT NULL,
    saved_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM now())::BIGINT),
    PRIMARY KEY(wallet, revision)
);
