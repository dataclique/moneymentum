//! Funding rate types and conversion to `DataFrame`.
//!
//! This module defines the [`FundingRate`] domain type and converts it to a
//! Polars `DataFrame` for persistence. Generic `DataFrame` operations live in
//! [`crate::dataframe`].

use crate::dataframe::read_csv;
use chrono::{DateTime, Utc};
use polars::prelude::{DataFrame, PolarsError, df};
use rust_decimal::Decimal;
use std::collections::BTreeMap;
use std::path::Path;
use thiserror::Error;
use tracing::{debug, instrument};

use crate::dataframe::DataFrameError;
use crate::finance::ArchiveTicker;

#[derive(Debug, Error)]
pub(crate) enum FundingError {
    #[error(transparent)]
    Polars(#[from] PolarsError),
    #[error(transparent)]
    DataFrame(#[from] DataFrameError),
    #[error(transparent)]
    Join(#[from] tokio::task::JoinError),
}

#[derive(Debug, Clone)]
pub(crate) struct FundingRate {
    pub(crate) timestamp: DateTime<Utc>,
    pub(crate) rate: Decimal,
    /// Exchange-native base ticker for the archive `symbol` column (e.g., "kPEPE")
    pub(crate) symbol: ArchiveTicker,
}

#[instrument(skip_all, fields(count = rates.len()))]
pub(crate) async fn funding_rates_to_dataframe(
    rates: Vec<FundingRate>,
) -> Result<DataFrame, FundingError> {
    tokio::task::spawn_blocking(move || {
        use rust_decimal::prelude::ToPrimitive;

        debug!("converting funding rates to dataframe");
        // ISO 8601 format to match Python pipeline output
        let timestamps: Vec<String> = rates
            .iter()
            .map(|rate| rate.timestamp.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
            .collect();

        // Convert Decimal to f64 for CSV storage (polars doesn't support Decimal natively)
        let funding_rates: Vec<f64> = rates
            .iter()
            .map(|r| r.rate.to_f64().unwrap_or(0.0))
            .collect();
        let symbols: Vec<&str> = rates.iter().map(|rate| rate.symbol.as_str()).collect();

        Ok(df! {
            "timestamp" => timestamps,
            "funding_rate" => funding_rates,
            "symbol" => symbols,
        }?)
    })
    .await?
}

/// Funding for a UTC candle settles at 01:00 through the following midnight.
pub(crate) async fn daily_totals(
    dir: &Path,
    days: u32,
) -> Result<Vec<(String, i64, f64)>, DataFrameError> {
    let Some(frame) = read_csv(dir.join(file_name())).await? else {
        return Ok(Vec::new());
    };
    tokio::task::spawn_blocking(move || {
        let end = Utc::now().timestamp().div_euclid(86400);
        let start = end - i64::from(days.min(5000));
        let cutoff = (Utc::now().date_naive() - chrono::Duration::days(i64::from(days.min(5000))))
            .to_string();
        let stamps = frame.column("timestamp")?.str()?;
        let symbols = frame.column("symbol")?.str()?;
        let rates = frame.column("funding_rate")?.f64()?;
        let mut hours = BTreeMap::new();
        for ((stamp, symbol), rate) in stamps.into_iter().zip(symbols).zip(rates) {
            let (Some(stamp), Some(symbol), Some(rate)) = (stamp, symbol, rate) else {
                continue;
            };
            if stamp < cutoff.as_str() || !rate.is_finite() {
                continue;
            }
            let Ok(time) = DateTime::parse_from_rfc3339(stamp) else {
                continue;
            };
            let hour = time.timestamp().div_euclid(3600) - 1;
            let day = hour.div_euclid(24);
            if (start..end).contains(&day) {
                let bucket = hours.entry((symbol, day)).or_insert([None; 24]);
                if let Ok(index) = usize::try_from(hour.rem_euclid(24))
                    && let Some(slot) = bucket.get_mut(index)
                {
                    *slot = Some(rate);
                }
            }
        }
        Ok(hours
            .into_iter()
            .filter_map(|((symbol, day), values)| {
                Some((
                    symbol.to_owned(),
                    day,
                    values.into_iter().sum::<Option<f64>>()?,
                ))
            })
            .collect())
    })
    .await?
}

pub(crate) fn file_name() -> &'static str {
    "funding_rate1h.csv"
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use rust_decimal_macros::dec;
    use tracing::Level;
    use tracing_test::traced_test;

    use crate::{finance, logs_contain_at};

    fn sample_rates() -> Vec<FundingRate> {
        vec![
            FundingRate {
                timestamp: Utc.with_ymd_and_hms(2024, 1, 1, 0, 0, 0).unwrap(),
                rate: dec!(0.0001),
                symbol: finance::archive_base_ticker("BTC"),
            },
            FundingRate {
                timestamp: Utc.with_ymd_and_hms(2024, 1, 1, 1, 0, 0).unwrap(),
                rate: dec!(0.0002),
                symbol: finance::archive_base_ticker("ETH"),
            },
        ]
    }

    #[traced_test]
    #[tokio::test]
    async fn funding_rates_to_dataframe_produces_correct_output() {
        let rates = sample_rates();
        let df = funding_rates_to_dataframe(rates).await.unwrap();

        let columns = df.get_column_names();
        assert!(columns.iter().any(|column| column.as_str() == "timestamp"));
        assert!(
            columns
                .iter()
                .any(|column| column.as_str() == "funding_rate")
        );
        assert!(columns.iter().any(|column| column.as_str() == "symbol"));
        assert_eq!(df.height(), 2);
        assert!(logs_contain_at(
            Level::DEBUG,
            &["converting funding rates to dataframe"]
        ));
    }
}
