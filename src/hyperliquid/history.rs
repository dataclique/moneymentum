//! Plan the first candle or funding settlement to request for each contract.

use chrono::{DateTime, Duration, Utc};
use polars::prelude::{DataFrame, IntoLazy, col};
use std::collections::BTreeMap;
use tokio::task::spawn_blocking;
use tracing::warn;

use crate::dataframe::DataFrameError;
use crate::finance::{Market, Symbol, archive_base_ticker};
use crate::timeframe::Timeframe;

/// Exchange limit for candles and target depth for hourly funding.
const MAX_HISTORY_ENTRIES: i64 = 5000;

#[derive(Clone, Copy, Debug)]
pub(crate) enum HistoryMode {
    Incremental,
    Backfill,
}

#[derive(Clone, Copy)]
pub(super) enum Archive {
    Candles(Timeframe),
    Funding,
}

pub(super) struct FetchPlan {
    earliest: DateTime<Utc>,
    overlap: Duration,
    checkpoints: BTreeMap<Symbol, DateTime<Utc>>,
}

impl FetchPlan {
    pub(super) async fn load(
        archive: Archive,
        mode: HistoryMode,
        existing: Option<&DataFrame>,
        now: DateTime<Utc>,
    ) -> Result<Self, DataFrameError> {
        let interval = archive.interval();
        let history_limit = now - interval.window_duration(MAX_HISTORY_ENTRIES);

        let checkpoints = match (mode, existing) {
            (HistoryMode::Incremental, Some(history)) => {
                archive.checkpoints(history.clone(), now).await?
            }
            (HistoryMode::Backfill, _) | (HistoryMode::Incremental, None) => BTreeMap::new(),
        };

        Ok(Self {
            earliest: history_limit.max(DateTime::<Utc>::UNIX_EPOCH),
            // A late settlement can leave yesterday incomplete even after
            // today's rates arrived. Replay both UTC days in the same request.
            overlap: match archive {
                Archive::Funding => Duration::hours(48),
                Archive::Candles(_) => interval.window_duration(1),
            },
            checkpoints,
        })
    }

    pub(super) fn checkpoint(&self, market: &Market) -> Option<DateTime<Utc>> {
        let ticker = archive_base_ticker(market.as_str());
        self.checkpoints
            .get(&Symbol::from_raw(ticker.as_str()))
            .copied()
    }

    pub(super) fn has_current_bar(
        &self,
        market: &Market,
        timeframe: Timeframe,
        now: DateTime<Utc>,
    ) -> bool {
        self.checkpoint(market)
            .is_some_and(|open| now.signed_duration_since(open) < timeframe.window_duration(1))
    }

    pub(super) fn has_settlement(&self, market: &Market, now: DateTime<Utc>) -> bool {
        self.checkpoint(market).is_some_and(|last| {
            last.timestamp().div_euclid(3600) == now.timestamp().div_euclid(3600)
        })
    }

    pub(super) fn start_for(&self, market: &Market) -> DateTime<Utc> {
        self.checkpoint(market)
            .and_then(|latest| latest.checked_sub_signed(self.overlap))
            .unwrap_or(self.earliest)
            .max(self.earliest)
    }
}

impl Archive {
    fn interval(self) -> Timeframe {
        match self {
            Self::Candles(interval) => interval,
            Self::Funding => Timeframe::OneHour,
        }
    }

    fn symbol_column(self) -> &'static str {
        match self {
            Self::Candles(_) => "ticker",
            Self::Funding => "symbol",
        }
    }

    async fn checkpoints(
        self,
        history: DataFrame,
        now: DateTime<Utc>,
    ) -> Result<BTreeMap<Symbol, DateTime<Utc>>, DataFrameError> {
        spawn_blocking(move || self.latest_by_symbol(history, now)).await?
    }

    fn latest_by_symbol(
        self,
        history: DataFrame,
        now: DateTime<Utc>,
    ) -> Result<BTreeMap<Symbol, DateTime<Utc>>, DataFrameError> {
        let symbol_column = self.symbol_column();
        let latest = history
            .lazy()
            .group_by([col(symbol_column)])
            .agg([col("timestamp").max()])
            .collect()?;

        let symbols = latest.column(symbol_column)?.str()?;
        let timestamps = latest.column("timestamp")?.str()?;

        // Older archives may contain several spellings of the same contract.
        let checkpoints = symbols
            .into_iter()
            .zip(timestamps)
            .filter_map(|(ticker, timestamp)| {
                let ticker = ticker?;
                let observed_at = timestamp?
                    .parse::<DateTime<Utc>>()
                    .inspect_err(
                        |error| warn!(ticker, %error, "ignoring invalid history checkpoint"),
                    )
                    .ok()?;

                Some((Symbol::from_raw(ticker), observed_at))
            })
            .filter(|(_, observed_at)| *observed_at <= now)
            .fold(BTreeMap::new(), |mut checkpoints, (symbol, observed_at)| {
                let latest = checkpoints.entry(symbol).or_insert(observed_at);
                *latest = (*latest).max(observed_at);
                checkpoints
            });

        Ok(checkpoints)
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;
    use polars::df;

    use super::*;

    #[tokio::test]
    async fn incremental_fetches_replay_open_candles_and_recent_settlements() {
        let now = Utc.with_ymd_and_hms(2026, 12, 12, 12, 0, 0).unwrap();

        for (archive, overlap) in [
            (Archive::Candles(Timeframe::OneHour), 1),
            (Archive::Funding, 48),
        ] {
            let history = sample_history(archive);
            let plan = FetchPlan::load(archive, HistoryMode::Incremental, Some(&history), now)
                .await
                .unwrap();

            assert_eq!(
                plan.start_for(&Market::new("xyz:NVDA".into())),
                now - Duration::hours(1 + overlap)
            );
            assert_eq!(
                plan.start_for(&Market::new("io:NVDA".into())),
                now - Duration::hours(6 + overlap)
            );
            assert_eq!(
                plan.start_for(&Market::new("BTC".into())),
                now - Duration::hours(MAX_HISTORY_ENTRIES)
            );
        }
    }

    #[tokio::test]
    async fn backfills_ignore_checkpoints_and_use_the_archive_interval() {
        let now = Utc.with_ymd_and_hms(2026, 12, 12, 12, 0, 0).unwrap();
        let market = Market::new("xyz:NVDA".into());

        for (archive, window) in [
            (
                Archive::Candles(Timeframe::OneDay),
                Duration::days(MAX_HISTORY_ENTRIES),
            ),
            (Archive::Funding, Duration::hours(MAX_HISTORY_ENTRIES)),
        ] {
            let history = sample_history(archive);
            let plan = FetchPlan::load(archive, HistoryMode::Backfill, Some(&history), now)
                .await
                .unwrap();

            assert_eq!(plan.start_for(&market), now - window);
        }
    }

    #[tokio::test]
    async fn invalid_and_future_checkpoints_fall_back_to_the_exchange_limit() {
        let now = Utc.with_ymd_and_hms(2026, 12, 12, 12, 0, 0).unwrap();
        let history = df!(
            "ticker" => ["BTC", "ETH"],
            "timestamp" => ["invalid", "2026-12-13T00:00:00.000Z"]
        )
        .unwrap();

        let plan = FetchPlan::load(
            Archive::Candles(Timeframe::FifteenMin),
            HistoryMode::Incremental,
            Some(&history),
            now,
        )
        .await
        .unwrap();

        let earliest = now - Duration::minutes(15 * MAX_HISTORY_ENTRIES);
        assert_eq!(plan.start_for(&Market::new("BTC".into())), earliest);
        assert_eq!(plan.start_for(&Market::new("ETH".into())), earliest);
    }

    fn sample_history(archive: Archive) -> DataFrame {
        df!(
            archive.symbol_column() => ["xyz-NVDA", "io-NVDA", "XYZ-NVDA"],
            "timestamp" => [
                "2026-12-12T11:00:00.000Z",
                "2026-12-12T06:00:00.000Z",
                "2026-12-12T03:00:00.000Z",
            ]
        )
        .unwrap()
    }
}
