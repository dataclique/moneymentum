-- One settlement per market and UTC hour. Preserve the exchange timestamp
-- (including its millisecond jitter) while replacing corrections on replay.
CREATE TABLE funding_projection (
    symbol text NOT NULL,
    settlement_hour bigint NOT NULL,
    settled_at timestamptz NOT NULL,
    rate numeric NOT NULL,
    sequence bigint NOT NULL,
    PRIMARY KEY (symbol, settlement_hour)
);
CREATE INDEX funding_by_time ON funding_projection (settlement_hour);

CREATE FUNCTION project_funding(market text, seq bigint, batch jsonb)
RETURNS void LANGUAGE sql SET search_path FROM CURRENT AS $$
    INSERT INTO funding_projection
    SELECT DISTINCT ON (hour_id) market, hour_id, settled_at, rate, seq
    FROM (
        SELECT floor(extract(epoch FROM r."timestamp") / 3600)::bigint AS hour_id,
               r."timestamp" AS settled_at, r.rate, idx
        FROM jsonb_array_elements(batch->'rates') WITH ORDINALITY AS data(item, idx)
        CROSS JOIN LATERAL jsonb_to_record(item) AS r("timestamp" timestamptz, rate numeric)
    ) AS rates
    ORDER BY hour_id, idx DESC
    ON CONFLICT (symbol, settlement_hour) DO UPDATE SET
        settled_at = excluded.settled_at, rate = excluded.rate, sequence = excluded.sequence
    WHERE funding_projection.sequence < excluded.sequence;
$$;

CREATE FUNCTION project_funding_event() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    PERFORM project_funding(NEW.aggregate_id, NEW.sequence, NEW.payload);
    RETURN NEW;
END;
$$;
CREATE TRIGGER project_funding_event AFTER INSERT ON events
FOR EACH ROW WHEN (NEW.aggregate_type = 'HyperliquidFunding')
EXECUTE FUNCTION project_funding_event();

CREATE FUNCTION rebuild_funding_projection() RETURNS void
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    LOCK TABLE funding_projection IN EXCLUSIVE MODE;
    DELETE FROM funding_projection;
    PERFORM project_funding(aggregate_id, sequence, payload)
    FROM events WHERE aggregate_type='HyperliquidFunding'
    ORDER BY aggregate_id, sequence;
END;
$$;
