//! Hyperliquid API client and data ingesters.
//!
//! Provides market data fetching (candles, funding rates) from Hyperliquid's
//! perpetual futures exchange, with automatic retry and incremental ingestion.

mod history;

use async_trait::async_trait;
use backon::{ExponentialBuilder, Retryable};
use chrono::{DateTime, Utc};
use futures::stream::{self, Stream, StreamExt};
use hyperliquid_rust_sdk::InfoClient;
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::json;
use std::future::ready;
use std::num::TryFromIntError;
use std::path::Path;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;
use tracing::{debug, info, instrument, warn};
use url::Url;

use crate::candle::{Candle, CandleError, candles_to_dataframe};
use crate::dataframe::{self, DataFrameError};
use crate::finance::{self, Market};
use crate::funding::{self, FundingError, FundingRate};
use crate::market_metadata::MarketMetadata;
use crate::timeframe::Timeframe;
pub(crate) use history::HistoryMode;
use history::{Archive, FetchPlan};

/// Funding history is paginated within the 5,000-hour archive window.
const FUNDING_PAGE_SIZE: usize = 500;

#[derive(Debug, Error)]
pub(crate) enum HyperliquidError {
    #[error("funding history cursor did not advance for {0}")]
    FundingCursor(String),
    #[error(transparent)]
    Candle(#[from] CandleError),
    #[error(transparent)]
    Funding(#[from] FundingError),
    #[error(transparent)]
    DataFrame(#[from] DataFrameError),
    #[error(transparent)]
    Sdk(#[from] hyperliquid_rust_sdk::Error),
    #[error(transparent)]
    IntConversion(#[from] TryFromIntError),
    #[error(transparent)]
    Http(#[from] reqwest::Error),
    #[error(transparent)]
    Url(#[from] url::ParseError),
    #[error("exchange returned no {kind} rows for a non-empty market universe ({markets} markets)")]
    EmptyFetch { kind: &'static str, markets: usize },
}

/// Result of one candle or funding ingest pass over a market universe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IngestBatchOutcome {
    /// Rows were fetched from the exchange and written to the dataset.
    Written { fetched_rows: usize },
    /// The market universe was empty, so datasets were left unchanged.
    Unchanged,
}

pub(crate) const HYPERLIQUID_TESTNET_BASE_URL: &str = "https://api.hyperliquid-testnet.xyz";

/// Hyperliquid deployment a request targets, as selected by the frontend
/// wallet's network mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum HyperliquidNetwork {
    Mainnet,
    Testnet,
}

/// Mainnet and testnet Hyperliquid info clients, so the markets endpoint can
/// serve whichever deployment the frontend wallet targets while ingestion
/// keeps using mainnet.
pub(crate) struct HyperliquidClients {
    pub(crate) mainnet: Arc<dyn Hyperliquid>,
    pub(crate) testnet: Arc<dyn Hyperliquid>,
}

impl HyperliquidClients {
    pub(crate) async fn from_config(
        mainnet_base_url: Option<&Url>,
        testnet_base_url: Option<&Url>,
        max_retries: usize,
    ) -> Result<Self, HyperliquidError> {
        let mainnet = Arc::new(HyperliquidClient::new(mainnet_base_url, max_retries).await?)
            as Arc<dyn Hyperliquid>;
        let testnet_url = match testnet_base_url {
            Some(url) => url.clone(),
            None => Url::parse(HYPERLIQUID_TESTNET_BASE_URL)?,
        };
        let testnet = Arc::new(HyperliquidClient::new(Some(&testnet_url), max_retries).await?)
            as Arc<dyn Hyperliquid>;
        Ok(Self { mainnet, testnet })
    }

    pub(crate) fn for_network(&self, network: HyperliquidNetwork) -> &dyn Hyperliquid {
        match network {
            HyperliquidNetwork::Mainnet => self.mainnet.as_ref(),
            HyperliquidNetwork::Testnet => self.testnet.as_ref(),
        }
    }
}

#[derive(Deserialize)]
struct PerpDex {
    universe: Vec<HistoryContract>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryContract {
    name: String,
    is_delisted: Option<bool>,
}

impl HistoryContract {
    fn is_listed(&self) -> bool {
        self.is_delisted != Some(true)
    }
}

fn builder_markets(dexes: Vec<PerpDex>) -> Vec<Market> {
    // allPerpMetas puts the native DEX first. It already has a trading catalog.
    dexes
        .into_iter()
        .skip(1)
        .flat_map(|dex| dex.universe)
        .filter(HistoryContract::is_listed)
        .map(|contract| Market::new(contract.name))
        .collect()
}

/// Abstraction over Hyperliquid's market data API.
///
/// Enables testing with mock implementations.
#[async_trait]
pub(crate) trait Hyperliquid: Send + Sync {
    async fn fetch_market_metadata(&self) -> Result<Vec<MarketMetadata>, HyperliquidError>;

    async fn fetch_builder_markets(&self) -> Result<Vec<Market>, HyperliquidError> {
        Ok(Vec::new())
    }

    async fn fetch_candles(
        &self,
        market: &Market,
        timeframe: Timeframe,
        start: DateTime<Utc>,
    ) -> Result<Vec<Candle>, HyperliquidError>;

    async fn fetch_funding_rates(
        &self,
        market: &Market,
        start: DateTime<Utc>,
    ) -> Result<Vec<FundingRate>, HyperliquidError>;
}

pub(crate) struct HyperliquidClient {
    info: InfoClient,
    /// Timeout-bounded HTTP client shared across raw info requests, so each
    /// fetch reuses pooled connections instead of paying TCP/TLS setup.
    http: reqwest::Client,
    max_retries: usize,
}

impl HyperliquidClient {
    pub(crate) async fn new(
        base_url: Option<&Url>,
        max_retries: usize,
    ) -> Result<Self, HyperliquidError> {
        let mut info = InfoClient::new(None, None).await?;
        if let Some(url) = base_url {
            url.to_string()
                .trim_end_matches('/')
                .clone_into(&mut info.http_client.base_url);
        }
        // Bound each attempt so a hung upstream cannot stall startup or the
        // markets endpoint indefinitely (matches the frontend's 10s guard).
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()?;
        debug!(
            base_url = %info.http_client.base_url,
            max_retries,
            "hyperliquid client ready"
        );
        Ok(Self {
            info,
            http,
            max_retries,
        })
    }
}

#[async_trait]
impl Hyperliquid for HyperliquidClient {
    #[instrument(skip(self))]
    async fn fetch_builder_markets(&self) -> Result<Vec<Market>, HyperliquidError> {
        let url = format!("{}/info", self.info.http_client.base_url);
        let dexes = (|| async {
            self.http
                .post(&url)
                .json(&json!({"type":"allPerpMetas"}))
                .send()
                .await?
                .error_for_status()?
                .json::<Vec<PerpDex>>()
                .await
        })
        .retry(
            ExponentialBuilder::default()
                .with_jitter()
                .with_max_times(self.max_retries),
        )
        .await?;

        Ok(builder_markets(dexes))
    }

    #[instrument(skip(self))]
    async fn fetch_market_metadata(&self) -> Result<Vec<MarketMetadata>, HyperliquidError> {
        // The SDK's typed `meta()` drops `maxLeverage`, so request the raw `meta`
        // info payload and parse the fields we need ourselves.
        #[derive(serde::Serialize)]
        struct MetaRequest {
            #[serde(rename = "type")]
            request_type: &'static str,
        }
        #[derive(Deserialize)]
        struct RawMeta {
            universe: Vec<RawAsset>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct RawAsset {
            name: String,
            max_leverage: u32,
            is_delisted: Option<bool>,
            /// Omitted for cross-capable markets; `true` when cross margin is forbidden.
            only_isolated: Option<bool>,
        }

        let url = format!("{}/info", self.info.http_client.base_url);
        let raw = (|| async {
            self.http
                .post(&url)
                .json(&MetaRequest {
                    request_type: "meta",
                })
                .send()
                .await?
                .error_for_status()?
                .json::<RawMeta>()
                .await
        })
        .retry(
            ExponentialBuilder::default()
                .with_jitter()
                .with_max_times(self.max_retries),
        )
        .notify(|err, dur| {
            debug!(error = %err, delay = ?dur, "retrying market metadata fetch");
        })
        .await?;

        let metadata: Vec<MarketMetadata> = raw
            .universe
            .into_iter()
            .enumerate()
            .filter(|(_, asset)| asset.is_delisted != Some(true))
            .map(
                |(asset_index, asset)| -> Result<MarketMetadata, HyperliquidError> {
                    Ok(MarketMetadata {
                        symbol: Market::new(asset.name),
                        max_leverage: asset.max_leverage,
                        asset_index: u32::try_from(asset_index)
                            .map_err(HyperliquidError::IntConversion)?,
                        only_isolated: asset.only_isolated.unwrap_or(false),
                    })
                },
            )
            .collect::<Result<Vec<_>, _>>()?;
        debug!(count = metadata.len(), "fetched market metadata");
        Ok(metadata)
    }

    #[instrument(skip(self))]
    async fn fetch_candles(
        &self,
        market: &Market,
        timeframe: Timeframe,
        start: DateTime<Utc>,
    ) -> Result<Vec<Candle>, HyperliquidError> {
        let start_ms = u64::try_from(start.timestamp_millis())?;
        let end_ms = u64::try_from(Utc::now().timestamp_millis())?;

        let response = (|| async {
            self.info
                .candles_snapshot(
                    market.as_str().to_string(),
                    timeframe.interval_string().to_string(),
                    start_ms,
                    end_ms,
                )
                .await
        })
        .retry(
            ExponentialBuilder::default()
                .with_jitter()
                .with_max_times(self.max_retries),
        )
        .notify(|err, dur| {
            debug!(error = %err, delay = ?dur, "retrying candle fetch");
        })
        .await?;

        let candles = response
            .into_iter()
            .filter_map(|snapshot| {
                let time_open = snapshot.time_open.cast_signed();
                let timestamp = DateTime::from_timestamp_millis(time_open)?;

                let open = snapshot.open.parse().ok()?;
                let high = snapshot.high.parse().ok()?;
                let low = snapshot.low.parse().ok()?;
                let close = snapshot.close.parse().ok()?;
                let volume = snapshot.vlm.parse().ok()?;

                Some(Candle {
                    timestamp,
                    open,
                    high,
                    low,
                    close,
                    volume,
                    market: finance::hyperliquid_archive_swap_symbol(market.as_str()),
                    ticker: finance::archive_base_ticker(market.as_str()),
                })
            })
            .collect();

        Ok(candles)
    }

    #[instrument(skip(self))]
    async fn fetch_funding_rates(
        &self,
        market: &Market,
        start: DateTime<Utc>,
    ) -> Result<Vec<FundingRate>, HyperliquidError> {
        let start_ms = u64::try_from(start.timestamp_millis())?;
        let end_ms = u64::try_from(Utc::now().timestamp_millis())?;

        let mut cursor = start_ms;
        let mut response = Vec::new();

        while cursor <= end_ms {
            let page = (|| async {
                self.info
                    .funding_history(market.as_str().to_string(), cursor, Some(end_ms))
                    .await
            })
            .retry(
                ExponentialBuilder::default()
                    .with_jitter()
                    .with_max_times(self.max_retries),
            )
            .notify(|error, delay| {
                debug!(%error, ?delay, "retrying funding rate fetch");
            })
            .await?;

            let full = page.len() >= FUNDING_PAGE_SIZE;
            let last = page.iter().map(|entry| entry.time).max();
            response.extend(page);

            if !full {
                break;
            }

            cursor = last
                .filter(|time| *time >= cursor && *time <= end_ms)
                .and_then(|time| time.checked_add(1))
                .ok_or_else(|| HyperliquidError::FundingCursor(market.as_str().to_owned()))?;
        }

        let rates = response
            .into_iter()
            .filter_map(|entry| {
                let timestamp = DateTime::from_timestamp_millis(entry.time.cast_signed())?;
                let rate = Decimal::from_str(&entry.funding_rate).ok()?;

                Some(FundingRate {
                    timestamp,
                    rate,
                    symbol: finance::archive_base_ticker(market.as_str()),
                })
            })
            .collect();

        Ok(rates)
    }
}

struct MarketBatches<Row> {
    rows: Vec<Row>,
    failure: Option<HyperliquidError>,
    empty_markets: usize,
}

impl<Row> MarketBatches<Row> {
    async fn collect(
        kind: &'static str,
        batches: impl Stream<Item = Result<Vec<Row>, HyperliquidError>>,
    ) -> Self {
        let initial = Self {
            rows: Vec::new(),
            failure: None,
            empty_markets: 0,
        };

        let mut collected = batches
            .fold(initial, |mut collected, batch| {
                match batch {
                    Ok(rows) if rows.is_empty() => collected.empty_markets += 1,
                    Ok(rows) => collected.rows.extend(rows),
                    Err(error) => {
                        collected.failure.get_or_insert(error);
                    }
                }

                ready(collected)
            })
            .await;

        if collected.empty_markets > 0 {
            collected
                .failure
                .get_or_insert(HyperliquidError::EmptyFetch {
                    kind,
                    markets: collected.empty_markets,
                });
        }

        collected
    }
}

/// Fetches and persists OHLCV candle data for all markets.
///
/// Both history modes merge and deduplicate fetched rows with the existing CSV.
pub(crate) struct CandleIngester<H: ?Sized> {
    client: Arc<H>,
    max_concurrent_requests: usize,
    history_mode: HistoryMode,
}

impl<H: ?Sized + Hyperliquid> CandleIngester<H> {
    pub(crate) fn new(
        client: Arc<H>,
        max_concurrent_requests: usize,
        history_mode: HistoryMode,
    ) -> Self {
        Self {
            client,
            max_concurrent_requests,
            history_mode,
        }
    }

    #[instrument(skip(self, data_dir, markets), fields(timeframe = ?timeframe))]
    pub(crate) async fn ingest_with_markets(
        &self,
        timeframe: Timeframe,
        data_dir: &Path,
        markets: &[Market],
    ) -> Result<IngestBatchOutcome, HyperliquidError> {
        let path = data_dir.join(timeframe.file_name());
        let existing = dataframe::read_csv(path.clone()).await?;

        info!(
            markets = markets.len(),
            timeframe = %timeframe.interval_string(),
            "starting candle ingestion"
        );

        let plan = FetchPlan::load(
            Archive::Candles(timeframe),
            self.history_mode,
            existing.as_ref(),
            Utc::now(),
        )
        .await?;

        let requests = markets
            .iter()
            .map(|market| self.fetch_market(market, plan.start_for(market), timeframe))
            .collect::<Vec<_>>();

        let batches = stream::iter(requests).buffer_unordered(self.max_concurrent_requests);
        let MarketBatches {
            rows: all_candles,
            failure,
            ..
        } = MarketBatches::collect("candle", batches).await;

        if all_candles.is_empty() {
            if let Some(error) = failure {
                return Err(error);
            }

            info!("no markets to ingest; candle dataset unchanged");
            return Ok(IngestBatchOutcome::Unchanged);
        }

        let market_count = markets.len();
        let candle_count = all_candles.len();

        let fetched = candles_to_dataframe(all_candles).await?;
        let merged = dataframe::merge_and_deduplicate(existing, fetched).await?;
        let row_count = merged.height();

        let csv_path = path.display().to_string();
        dataframe::write_csv(path, merged).await?;
        info!(rows = row_count, path = csv_path, "candles csv written");

        info!(
            markets = market_count,
            candles = candle_count,
            "ingestion complete"
        );

        // Publish healthy markets atomically but mark the partial run failed.
        if let Some(error) = failure {
            return Err(error);
        }
        Ok(IngestBatchOutcome::Written {
            fetched_rows: candle_count,
        })
    }

    async fn fetch_market(
        &self,
        market: &Market,
        start: DateTime<Utc>,
        timeframe: Timeframe,
    ) -> Result<Vec<Candle>, HyperliquidError> {
        debug!(market = market.as_str(), "fetching candles");
        let candles = self
            .client
            .fetch_candles(market, timeframe, start)
            .await
            .inspect_err(|error| {
                warn!(market = market.as_str(), %error, "candle fetch failed");
            })?;

        debug!(
            market = market.as_str(),
            count = candles.len(),
            "fetched candles"
        );

        Ok(candles)
    }
}

/// Fetches and persists funding rate data for all markets.
///
/// Same history modes as [`CandleIngester`].
pub(crate) struct FundingRateIngester<H: ?Sized> {
    client: Arc<H>,
    max_concurrent_requests: usize,
    history_mode: HistoryMode,
}

impl<H: ?Sized + Hyperliquid> FundingRateIngester<H> {
    pub(crate) fn new(
        client: Arc<H>,
        max_concurrent_requests: usize,
        history_mode: HistoryMode,
    ) -> Self {
        Self {
            client,
            max_concurrent_requests,
            history_mode,
        }
    }

    #[instrument(skip(self, data_dir, markets))]
    pub(crate) async fn ingest_with_markets(
        &self,
        data_dir: &Path,
        markets: &[Market],
    ) -> Result<IngestBatchOutcome, HyperliquidError> {
        let path = data_dir.join(funding::file_name());
        let existing = dataframe::read_csv(path.clone()).await?;

        info!(markets = markets.len(), "starting funding rate ingestion");
        let plan = FetchPlan::load(
            Archive::Funding,
            self.history_mode,
            existing.as_ref(),
            Utc::now(),
        )
        .await?;

        let requests = markets
            .iter()
            .map(|market| self.fetch_market(market, plan.start_for(market)))
            .collect::<Vec<_>>();

        let batches = stream::iter(requests).buffer_unordered(self.max_concurrent_requests);
        let MarketBatches {
            rows: all_rates,
            failure,
            ..
        } = MarketBatches::collect("funding", batches).await;

        if all_rates.is_empty() {
            if let Some(error) = failure {
                return Err(error);
            }

            info!("no markets to ingest; funding dataset unchanged");
            return Ok(IngestBatchOutcome::Unchanged);
        }

        let market_count = markets.len();
        let rate_count = all_rates.len();

        let fetched = funding::funding_rates_to_dataframe(all_rates).await?;
        let merged = dataframe::merge_and_deduplicate(existing, fetched).await?;
        let row_count = merged.height();

        let csv_path = path.display().to_string();
        dataframe::write_csv(path, merged).await?;
        info!(
            rows = row_count,
            path = csv_path,
            "funding rates csv written"
        );

        info!(
            markets = market_count,
            rates = rate_count,
            "funding rate ingestion complete"
        );

        // Publish healthy markets atomically but mark the partial run failed.
        if let Some(error) = failure {
            return Err(error);
        }
        Ok(IngestBatchOutcome::Written {
            fetched_rows: rate_count,
        })
    }

    async fn fetch_market(
        &self,
        market: &Market,
        start: DateTime<Utc>,
    ) -> Result<Vec<FundingRate>, HyperliquidError> {
        debug!(market = market.as_str(), "fetching funding rates");
        let rates = self
            .client
            .fetch_funding_rates(market, start)
            .await
            .inspect_err(|error| {
                warn!(market = market.as_str(), %error, "funding fetch failed");
            })?;

        debug!(
            market = market.as_str(),
            count = rates.len(),
            "fetched funding rates"
        );

        Ok(rates)
    }
}

#[cfg(test)]
mod tests {
    use chrono::{TimeDelta, TimeZone};
    use rust_decimal_macros::dec;
    use std::fs::read_to_string;
    use std::sync::Mutex;
    use tempfile::TempDir;
    use tracing::Level;
    use tracing_test::traced_test;
    use wiremock::matchers::{body_partial_json, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::logs_contain_at;

    #[tokio::test]
    async fn partial_empty_fetch_retains_rows_and_reports_missing_markets() {
        let batches = stream::iter([Ok(vec![1]), Ok(vec![])]);
        let collected = MarketBatches::collect("funding", batches).await;

        assert_eq!(collected.rows, vec![1]);
        assert!(matches!(
            collected.failure,
            Some(HyperliquidError::EmptyFetch { markets: 1, .. })
        ));
    }

    #[tokio::test]
    async fn funding_history_continues_after_a_full_page() {
        let server = MockServer::start().await;
        let url = Url::parse(&server.uri()).unwrap();
        let client = HyperliquidClient::new(Some(&url), 0).await.unwrap();
        let start = 1_700_000_000_000_i64;

        let entry = |hour: i64| {
            json!({
                "coin": "xyz:NVDA",
                "fundingRate": "0.0001",
                "premium": "0.0",
                "time": start + hour * 3_600_000
            })
        };

        for (cursor, range) in [(start, 0..500), (start + 499 * 3_600_000 + 1, 500..501)] {
            Mock::given(body_partial_json(
                json!({"type":"fundingHistory","coin":"xyz:NVDA","startTime":cursor}),
            ))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(range.map(entry).collect::<Vec<_>>()),
            )
            .mount(&server)
            .await;
        }

        let rates = client
            .fetch_funding_rates(
                &Market::new("xyz:NVDA".to_owned()),
                DateTime::from_timestamp_millis(start).unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(rates.len(), 501);
        assert_eq!(
            rates[500].timestamp.timestamp_millis(),
            start + 500 * 3_600_000
        );
    }

    #[test]
    fn builder_history_keeps_the_exchange_contract_name() -> Result<(), serde_json::Error> {
        let dexes = serde_json::from_str(
            r#"[
            {"universe":[{"name":"BTC"}]},
            {"universe":[{"name":"xyz:NVDA"},{"name":"xyz:OLD","isDelisted":true}]},
            {"universe":[]},
            {"universe":[{"name":"io:NVDA"},{"name":"para:2Y"}]}
        ]"#,
        )?;
        let markets = builder_markets(dexes);
        assert_eq!(
            markets.iter().map(Market::as_str).collect::<Vec<_>>(),
            ["xyz:NVDA", "io:NVDA", "para:2Y"]
        );
        Ok(())
    }

    struct MockHyperliquid {
        market_metadata: Vec<MarketMetadata>,
        candles: Vec<Candle>,
        funding_rates: Vec<FundingRate>,
        candle_starts: Mutex<Vec<DateTime<Utc>>>,
        funding_starts: Mutex<Vec<DateTime<Utc>>>,
    }

    fn btc_markets() -> Vec<Market> {
        vec![Market::new("BTC".to_string())]
    }

    impl MockHyperliquid {
        fn new() -> Self {
            Self {
                market_metadata: vec![MarketMetadata {
                    symbol: Market::new("BTC".to_string()),
                    max_leverage: 50,
                    asset_index: 0,
                    only_isolated: false,
                }],
                candles: vec![Candle {
                    timestamp: Utc.with_ymd_and_hms(2024, 1, 1, 0, 0, 0).unwrap(),
                    open: 42000.0,
                    high: 43000.0,
                    low: 41000.0,
                    close: 42500.0,
                    volume: 1000.0,
                    market: finance::hyperliquid_archive_swap_symbol("BTC"),
                    ticker: finance::archive_base_ticker("BTC"),
                }],
                funding_rates: vec![FundingRate {
                    timestamp: Utc.with_ymd_and_hms(2024, 1, 1, 0, 0, 0).unwrap(),
                    rate: dec!(0.0001),
                    symbol: finance::archive_base_ticker("BTC"),
                }],
                candle_starts: Mutex::default(),
                funding_starts: Mutex::default(),
            }
        }

        fn with_empty_data(mut self) -> Self {
            self.candles = vec![];
            self.funding_rates = vec![];
            self
        }
    }

    #[async_trait]
    impl Hyperliquid for MockHyperliquid {
        async fn fetch_market_metadata(&self) -> Result<Vec<MarketMetadata>, HyperliquidError> {
            Ok(self.market_metadata.clone())
        }

        async fn fetch_candles(
            &self,
            market: &Market,
            _timeframe: Timeframe,
            start: DateTime<Utc>,
        ) -> Result<Vec<Candle>, HyperliquidError> {
            if market.as_str() == "io:BAD" {
                return Err(HyperliquidError::EmptyFetch {
                    kind: "mock",
                    markets: 1,
                });
            }
            self.candle_starts.lock().unwrap().push(start);
            Ok(self.candles.clone())
        }

        async fn fetch_funding_rates(
            &self,
            market: &Market,
            start: DateTime<Utc>,
        ) -> Result<Vec<FundingRate>, HyperliquidError> {
            if market.as_str() == "io:BAD" {
                return Err(HyperliquidError::EmptyFetch {
                    kind: "mock",
                    markets: 1,
                });
            }
            self.funding_starts.lock().unwrap().push(start);
            Ok(self.funding_rates.clone())
        }
    }

    #[tokio::test]
    async fn healthy_markets_persist_when_a_builder_fails() {
        let archive_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new());
        let markets = [Market::new("io:BAD".into()), Market::new("BTC".into())];
        assert!(
            CandleIngester::new(mock.clone(), 2, HistoryMode::Incremental)
                .ingest_with_markets(Timeframe::OneHour, archive_dir.path(), &markets)
                .await
                .is_err()
        );
        assert!(
            FundingRateIngester::new(mock, 2, HistoryMode::Incremental)
                .ingest_with_markets(archive_dir.path(), &markets)
                .await
                .is_err()
        );
        for file in ["ohlcv_1h.csv", "funding_rate1h.csv"] {
            assert!(
                read_to_string(archive_dir.path().join(file))
                    .unwrap()
                    .contains("BTC")
            );
        }
    }

    #[tokio::test]
    async fn weekly_candle_ingest_clamps_pre_epoch_window_to_unix_epoch() {
        let data_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new());
        let ingester = CandleIngester::new(Arc::clone(&mock), 1, HistoryMode::Incremental);

        ingester
            .ingest_with_markets(Timeframe::OneWeek, data_dir.path(), &btc_markets())
            .await
            .unwrap();

        assert_eq!(
            *mock.candle_starts.lock().unwrap(),
            [DateTime::<Utc>::UNIX_EPOCH],
            "weekly requests must clamp the start to the Unix epoch"
        );
    }

    async fn ingest_hourly_history(client: &Arc<MockHyperliquid>, directory: &Path) {
        let markets = btc_markets();
        CandleIngester::new(Arc::clone(client), 1, HistoryMode::Incremental)
            .ingest_with_markets(Timeframe::OneHour, directory, &markets)
            .await
            .unwrap();
        FundingRateIngester::new(Arc::clone(client), 1, HistoryMode::Incremental)
            .ingest_with_markets(directory, &markets)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn incremental_ingesters_replay_and_replace_corrected_rows() {
        let directory = TempDir::new().unwrap();
        let hour = TimeDelta::hours(1);
        let now = Utc::now();
        let candle_time =
            DateTime::from_timestamp(now.timestamp().div_euclid(3600) * 3600, 0).unwrap() - hour;
        let funding_time = candle_time - hour;

        let mut original = MockHyperliquid::new();
        original.candles[0].timestamp = candle_time;
        original.funding_rates[0].timestamp = funding_time;
        let mut corrected = MockHyperliquid::new();
        corrected.candles.clone_from(&original.candles);
        corrected.funding_rates.clone_from(&original.funding_rates);
        corrected.candles[0].close = 42123.0;
        corrected.funding_rates[0].rate = dec!(0.0003);

        ingest_hourly_history(&Arc::new(original), directory.path()).await;
        let client = Arc::new(corrected);
        ingest_hourly_history(&client, directory.path()).await;

        assert_eq!(*client.candle_starts.lock().unwrap(), [candle_time - hour]);
        assert_eq!(
            *client.funding_starts.lock().unwrap(),
            [funding_time - TimeDelta::hours(48)]
        );

        for (file, column, expected) in [
            ("ohlcv_1h.csv", "close", dec!(42123)),
            ("funding_rate1h.csv", "funding_rate", dec!(0.0003)),
        ] {
            let csv = read_to_string(directory.path().join(file)).unwrap();
            let mut rows = csv.lines();
            let index = rows
                .next()
                .unwrap()
                .split(',')
                .position(|name| name == column)
                .unwrap();
            let values = rows
                .map(|line| {
                    line.split(',')
                        .nth(index)
                        .unwrap()
                        .parse::<Decimal>()
                        .unwrap()
                })
                .collect::<Vec<_>>();
            assert_eq!(
                values,
                [expected],
                "expected one corrected observation in {file}"
            );
        }
    }

    #[traced_test]
    #[tokio::test]
    async fn candle_ingester_writes_csv_and_logs() {
        let data_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new());
        let ingester = CandleIngester::new(mock, 10, HistoryMode::Incremental);

        let outcome = ingester
            .ingest_with_markets(Timeframe::OneHour, data_dir.path(), &btc_markets())
            .await
            .unwrap();

        assert_eq!(outcome, IngestBatchOutcome::Written { fetched_rows: 1 });
        let csv_path = data_dir.path().join("ohlcv_1h.csv");
        assert!(csv_path.exists(), "CSV file should be created");

        assert!(logs_contain_at(Level::DEBUG, &["fetching candles", "BTC"]));
        assert!(logs_contain_at(Level::DEBUG, &["fetched candles", "1"]));
        assert!(logs_contain_at(Level::INFO, &["ingestion complete", "1"]));
    }

    #[traced_test]
    #[tokio::test]
    async fn candle_ingester_rejects_empty_fetch_for_non_empty_universe() {
        let data_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new().with_empty_data());
        let ingester = CandleIngester::new(mock, 10, HistoryMode::Incremental);

        let error = ingester
            .ingest_with_markets(Timeframe::OneHour, data_dir.path(), &btc_markets())
            .await
            .unwrap_err();

        assert!(matches!(
            error,
            HyperliquidError::EmptyFetch {
                kind: "candle",
                markets: 1
            }
        ));
    }

    #[traced_test]
    #[tokio::test]
    async fn candle_ingester_reports_unchanged_when_universe_is_empty() {
        let data_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new().with_empty_data());
        let ingester = CandleIngester::new(mock, 10, HistoryMode::Incremental);

        let outcome = ingester
            .ingest_with_markets(Timeframe::OneHour, data_dir.path(), &[])
            .await
            .unwrap();

        assert_eq!(outcome, IngestBatchOutcome::Unchanged);
        assert!(logs_contain_at(
            Level::INFO,
            &["no markets to ingest; candle dataset unchanged"]
        ));
    }

    #[traced_test]
    #[tokio::test]
    async fn funding_ingester_writes_csv_and_logs() {
        let data_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new());
        let ingester = FundingRateIngester::new(mock, 10, HistoryMode::Incremental);

        ingester
            .ingest_with_markets(data_dir.path(), &btc_markets())
            .await
            .unwrap();

        let csv_path = data_dir.path().join("funding_rate1h.csv");
        assert!(csv_path.exists(), "CSV file should be created");

        assert!(logs_contain_at(
            Level::DEBUG,
            &["fetching funding rates", "BTC"]
        ));
        assert!(logs_contain_at(
            Level::DEBUG,
            &["fetched funding rates", "1"]
        ));
        assert!(logs_contain_at(
            Level::INFO,
            &["funding rate ingestion complete", "1"]
        ));
    }

    #[traced_test]
    #[tokio::test]
    async fn funding_ingester_rejects_empty_fetch_for_non_empty_universe() {
        let data_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new().with_empty_data());
        let ingester = FundingRateIngester::new(mock, 10, HistoryMode::Incremental);

        let error = ingester
            .ingest_with_markets(data_dir.path(), &btc_markets())
            .await
            .unwrap_err();

        assert!(matches!(
            error,
            HyperliquidError::EmptyFetch {
                kind: "funding",
                markets: 1
            }
        ));
    }

    #[traced_test]
    #[tokio::test]
    async fn funding_ingester_reports_unchanged_when_universe_is_empty() {
        let data_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new().with_empty_data());
        let ingester = FundingRateIngester::new(mock, 10, HistoryMode::Incremental);

        let outcome = ingester
            .ingest_with_markets(data_dir.path(), &[])
            .await
            .unwrap();

        assert_eq!(outcome, IngestBatchOutcome::Unchanged);
        assert!(logs_contain_at(
            Level::INFO,
            &["no markets to ingest; funding dataset unchanged"]
        ));
    }

    #[tokio::test]
    async fn candle_ingester_fetches_for_each_market() {
        let data_dir = TempDir::new().unwrap();
        let markets = vec![
            Market::new("BTC".to_string()),
            Market::new("ETH".to_string()),
            Market::new("SOL".to_string()),
        ];
        let mock = Arc::new(MockHyperliquid::new());
        let call_count = Arc::clone(&mock);
        let ingester = CandleIngester::new(mock, 10, HistoryMode::Incremental);

        ingester
            .ingest_with_markets(Timeframe::OneHour, data_dir.path(), &markets)
            .await
            .unwrap();

        assert_eq!(
            call_count.candle_starts.lock().unwrap().len(),
            3,
            "should fetch candles for each market"
        );
    }

    #[tokio::test]
    async fn funding_ingester_fetches_for_each_market() {
        let data_dir = TempDir::new().unwrap();
        let markets = vec![
            Market::new("BTC".to_string()),
            Market::new("ETH".to_string()),
        ];
        let mock = Arc::new(MockHyperliquid::new());
        let call_count = Arc::clone(&mock);
        let ingester = FundingRateIngester::new(mock, 10, HistoryMode::Incremental);

        ingester
            .ingest_with_markets(data_dir.path(), &markets)
            .await
            .unwrap();

        assert_eq!(
            call_count.funding_starts.lock().unwrap().len(),
            2,
            "should fetch funding rates for each market"
        );
    }

    #[tokio::test]
    async fn candle_ingester_merges_with_legacy_python_format() {
        // Copy fixture (8-column legacy format from Python pipeline) to temp dir
        let data_dir = TempDir::new().unwrap();
        let fixture = std::path::Path::new("fixtures/ohlcv_1h.csv");
        let target = data_dir.path().join("ohlcv_1h.csv");
        std::fs::copy(fixture, &target).unwrap();

        // Ingest new candles (should merge with existing legacy data)
        let mock = Arc::new(MockHyperliquid::new());
        let ingester = CandleIngester::new(mock, 10, HistoryMode::Incremental);

        let result = ingester
            .ingest_with_markets(Timeframe::OneHour, data_dir.path(), &btc_markets())
            .await;

        assert!(
            result.is_ok(),
            "should merge with legacy Python format: {:?}",
            result.err()
        );
    }

    #[tokio::test]
    async fn candle_output_matches_python_schema() {
        // Python pipeline produces: timestamp (ISO 8601), open, high, low, close, volume, symbol, ticker
        let data_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new());
        let ingester = CandleIngester::new(mock, 10, HistoryMode::Incremental);

        ingester
            .ingest_with_markets(Timeframe::OneHour, data_dir.path(), &btc_markets())
            .await
            .unwrap();

        let csv_content = read_to_string(data_dir.path().join("ohlcv_1h.csv")).unwrap();
        let header = csv_content.lines().next().unwrap();

        assert_eq!(
            header, "timestamp,open,high,low,close,volume,symbol,ticker",
            "schema must match Python pipeline output"
        );

        // Check timestamp format is ISO 8601, not milliseconds
        let first_row = csv_content.lines().nth(1).unwrap();
        let timestamp = first_row.split(',').next().unwrap();
        assert!(
            timestamp.contains('T') && timestamp.contains('Z'),
            "timestamp should be ISO 8601 format like '2024-01-01T00:00:00.000Z', got: {timestamp}"
        );
    }

    #[tokio::test]
    async fn funding_ingester_merges_with_legacy_python_format() {
        // Copy fixture (legacy format from Python pipeline) to temp dir
        let data_dir = TempDir::new().unwrap();
        let fixture = std::path::Path::new("fixtures/funding_rate1h.csv");
        let target = data_dir.path().join("funding_rate1h.csv");
        std::fs::copy(fixture, &target).unwrap();

        // Ingest new funding rates (should merge with existing legacy data)
        let mock = Arc::new(MockHyperliquid::new());
        let ingester = FundingRateIngester::new(mock, 10, HistoryMode::Incremental);

        let result = ingester
            .ingest_with_markets(data_dir.path(), &btc_markets())
            .await;

        assert!(
            result.is_ok(),
            "should merge with legacy Python format: {:?}",
            result.err()
        );
    }

    #[tokio::test]
    async fn funding_output_matches_python_schema() {
        // Python pipeline produces: timestamp (ISO 8601), funding_rate, symbol
        let data_dir = TempDir::new().unwrap();
        let mock = Arc::new(MockHyperliquid::new());
        let ingester = FundingRateIngester::new(mock, 10, HistoryMode::Incremental);

        ingester
            .ingest_with_markets(data_dir.path(), &btc_markets())
            .await
            .unwrap();

        let csv_content = read_to_string(data_dir.path().join("funding_rate1h.csv")).unwrap();
        let header = csv_content.lines().next().unwrap();

        assert_eq!(
            header, "timestamp,funding_rate,symbol",
            "schema must match Python pipeline output"
        );

        // Check timestamp format is ISO 8601, not milliseconds
        let first_row = csv_content.lines().nth(1).unwrap();
        let timestamp = first_row.split(',').next().unwrap();
        assert!(
            timestamp.contains('T') && timestamp.contains('Z'),
            "timestamp should be ISO 8601 format like '2024-01-01T00:00:00.000Z', got: {timestamp}"
        );
    }

    /// Hyperliquid's info `coin` field is case-sensitive for both candle and
    /// funding history requests. Record the outbound bodies so a regression that
    /// uppercases exchange-native names (e.g. `kPEPE` -> `KPEPE`) fails here
    /// instead of silently dropping those markets at ingest time.
    ///
    /// Contract references:
    /// - [candleSnapshot](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint#candle-snapshot)
    /// - [fundingHistory](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals#retrieve-historical-funding-rates)
    #[tokio::test]
    async fn candle_and_funding_requests_preserve_exchange_native_coin_casing() {
        let server = MockServer::start().await;
        let base_url = Url::parse(&server.uri()).unwrap();
        let client = HyperliquidClient::new(Some(&base_url), 0).await.unwrap();
        let market = Market::new("kPEPE".to_string());
        let start = Utc.with_ymd_and_hms(2024, 1, 1, 0, 0, 0).unwrap();

        Mock::given(method("POST"))
            .and(path("/info"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "t": 1_700_000_000_000_u64,
                "T": 1_700_003_600_000_u64,
                "s": "kPEPE",
                "i": "1h",
                "o": "0.001",
                "c": "0.002",
                "h": "0.003",
                "l": "0.0009",
                "v": "1000.0",
                "n": 10
            }])))
            .mount(&server)
            .await;
        client
            .fetch_candles(&market, Timeframe::OneHour, start)
            .await
            .unwrap();
        let candle_bodies: Vec<String> = server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|request| String::from_utf8_lossy(&request.body).into_owned())
            .collect();
        assert!(
            candle_bodies
                .iter()
                .any(|body| body.contains("candleSnapshot") && body.contains("kPEPE")),
            "candleSnapshot must send exchange-native coin casing: {candle_bodies:?}"
        );
        assert!(
            candle_bodies.iter().all(|body| !body.contains("\"KPEPE\"")),
            "candleSnapshot must not uppercase the coin: {candle_bodies:?}"
        );

        server.reset().await;
        Mock::given(method("POST"))
            .and(path("/info"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "coin": "kPEPE",
                "fundingRate": "0.0001",
                "premium": "0.00005",
                "time": 1_700_000_000_000_u64
            }])))
            .mount(&server)
            .await;
        client.fetch_funding_rates(&market, start).await.unwrap();
        let funding_bodies: Vec<String> = server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|request| String::from_utf8_lossy(&request.body).into_owned())
            .collect();
        assert!(
            funding_bodies
                .iter()
                .any(|body| body.contains("fundingHistory") && body.contains("kPEPE")),
            "fundingHistory must send exchange-native coin casing: {funding_bodies:?}"
        );
        assert!(
            funding_bodies
                .iter()
                .all(|body| !body.contains("\"KPEPE\"")),
            "fundingHistory must not uppercase the coin: {funding_bodies:?}"
        );
    }
}
