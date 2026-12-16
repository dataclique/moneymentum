-- A per-timeframe stream supplies the ordering for corrections and replay.
CREATE TABLE candle_projection (
    timeframe text NOT NULL,
    opened_at timestamptz NOT NULL,
    ticker text NOT NULL,
    symbol text NOT NULL,
    open float8 NOT NULL,
    high float8 NOT NULL,
    low float8 NOT NULL,
    close float8 NOT NULL,
    volume float8 NOT NULL,
    observed_at timestamptz NOT NULL,
    sequence bigint NOT NULL,
    PRIMARY KEY (timeframe, opened_at, ticker)
);
CREATE INDEX candle_latest ON candle_projection (timeframe, ticker, opened_at DESC);

CREATE FUNCTION project_candles(interval_id text, seq bigint, batch jsonb)
RETURNS void LANGUAGE sql SET search_path FROM CURRENT AS $$
    INSERT INTO candle_projection
    SELECT DISTINCT ON (c."timestamp", c.ticker)
        interval_id, c."timestamp", c.ticker, c.market, c.open, c.high, c.low,
        c.close, c.volume, (batch->>'observed_at')::timestamptz, seq
    FROM jsonb_array_elements(batch->'candles') WITH ORDINALITY AS row_data(item, idx)
    CROSS JOIN LATERAL jsonb_to_record(item) AS c(
        "timestamp" timestamptz, ticker text, market text,
        open float8, high float8, low float8, close float8, volume float8)
    ORDER BY c."timestamp", c.ticker, idx DESC
    ON CONFLICT (timeframe, opened_at, ticker) DO UPDATE SET
        symbol = excluded.symbol, open = excluded.open, high = excluded.high,
        low = excluded.low, close = excluded.close, volume = excluded.volume,
        observed_at = excluded.observed_at, sequence = excluded.sequence
    WHERE candle_projection.sequence < excluded.sequence;
$$;

CREATE FUNCTION project_candle_event() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    PERFORM project_candles(NEW.aggregate_id, NEW.sequence, NEW.payload);
    RETURN NEW;
END;
$$;
CREATE TRIGGER project_candle_event AFTER INSERT ON events
FOR EACH ROW WHEN (NEW.aggregate_type = 'HyperliquidCandles')
EXECUTE FUNCTION project_candle_event();

CREATE FUNCTION rebuild_candle_projection() RETURNS void
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    LOCK TABLE candle_projection IN EXCLUSIVE MODE;
    DELETE FROM candle_projection;
    PERFORM project_candles(aggregate_id, sequence, payload)
    FROM events WHERE aggregate_type = 'HyperliquidCandles'
    ORDER BY aggregate_id, sequence;
END;
$$;
