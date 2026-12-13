//! Read-only native perpetual research. All horizons count completed bars.

mod signals;

use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, ParseError, Utc};
use polars::prelude::{DataFrame, DataType, Float64Chunked, PolarsError, StringChunked};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use thiserror::Error;
use tokio::task::{JoinError, spawn_blocking};
use tracing::warn;

use crate::{
    AppState,
    dataframe::{self, DataFrameError},
    funding,
    timeframe::Timeframe,
};
use signals::{blend, score};

const HOUR: i64 = 3_600_000;

type Series = BTreeMap<i64, f64>;
type History = BTreeMap<String, Series>;

#[derive(Deserialize)]
pub(super) struct Settings {
    interval: Timeframe,
    benchmark: String,
    beta: u32,
    momentum: u32,
    reversion: u32,
}

#[derive(Serialize, Debug)]
pub(super) struct Report {
    cutoff: i64,
    lag_bars: i64,
    excluded: usize,
    missing_close: Vec<String>,
    rows: Vec<Row>,
}

#[derive(Serialize, Debug)]
struct Row {
    asset: String,
    beta: f64,
    trend: f64,
    #[serde(rename = "z")]
    path_z_score: f64,
    momentum: f64,
    reversion: f64,
    score: f64,
}

#[derive(Debug, Error)]
enum RankingError {
    #[error(transparent)]
    Archive(#[from] DataFrameError),
    #[error(transparent)]
    Column(#[from] PolarsError),
    #[error(transparent)]
    Worker(#[from] JoinError),
    #[error(transparent)]
    Timestamp(#[from] ParseError),
    #[error("Timestamp outside the supported market history range")]
    InvalidTimestamp,
    #[error("Missing candle or funding archive")]
    MissingArchive,
    #[error("Incomplete benchmark prices or funding. Shorten the beta window or refresh history.")]
    IncompleteHistory,
    #[error(
        "Use a native ticker and 2 <= reversion < momentum <= beta <= 5000 bars on 15m, 1h or 1d."
    )]
    InvalidSettings,
}

impl RankingError {
    fn response(self) -> (StatusCode, String) {
        match self {
            Self::InvalidSettings => (StatusCode::BAD_REQUEST, self.to_string()),
            Self::IncompleteHistory | Self::MissingArchive => {
                (StatusCode::UNPROCESSABLE_ENTITY, self.to_string())
            }
            Self::Archive(_)
            | Self::Column(_)
            | Self::Worker(_)
            | Self::Timestamp(_)
            | Self::InvalidTimestamp => {
                warn!(error = %self, "Could not rank market history");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Failed to process market history".to_owned(),
                )
            }
        }
    }
}

pub(super) async fn picks(
    State(state): State<Arc<AppState>>,
    Json(settings): Json<Settings>,
) -> Result<Json<Report>, (StatusCode, String)> {
    compute(&state.config.data_dir, settings)
        .await
        .map(Json)
        .map_err(RankingError::response)
}

async fn compute(directory: &Path, settings: Settings) -> Result<Report, RankingError> {
    let step = settings.bar_millis()?;
    let load = |file| dataframe::read_csv(directory.join(file));
    let (prices, funding) = tokio::try_join!(
        load(settings.interval.file_name()),
        load(funding::file_name())
    )?;

    let archives = Archives {
        prices: prices.ok_or(RankingError::MissingArchive)?,
        funding: funding.ok_or(RankingError::MissingArchive)?,
    };

    spawn_blocking(move || archives.latest_report(&settings, step, Utc::now().timestamp_millis()))
        .await?
}

impl Settings {
    fn bar_millis(&self) -> Result<i64, RankingError> {
        if self.beta > 5000
            || self.beta < self.momentum
            || self.momentum <= self.reversion
            || self.reversion < 2
            || self.benchmark.is_empty()
            || !self
                .benchmark
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        {
            return Err(RankingError::InvalidSettings);
        }

        match self.interval {
            Timeframe::FifteenMin => Ok(HOUR / 4),
            Timeframe::OneHour => Ok(HOUR),
            Timeframe::OneDay => Ok(24 * HOUR),
            Timeframe::OneWeek => Err(RankingError::InvalidSettings),
        }
    }
}

struct Archives {
    prices: DataFrame,
    funding: DataFrame,
}

struct RankingWindow {
    prices: History,
    rates: History,
    labels: Labels,
    step: i64,
    newest: i64,
}

impl Archives {
    fn latest_report(
        &self,
        settings: &Settings,
        step: i64,
        now: i64,
    ) -> Result<Report, RankingError> {
        // Overlap chunks by a full beta window. Never shorten a requested horizon.
        let chunk = i64::from(settings.beta).max(96);
        let span = step * (chunk + i64::from(settings.beta));
        let mut end = now - step;

        loop {
            let window = self.window(step, end, span)?;
            let first = window.newest - (chunk - 1) * step;

            if let Some(report) = window.rank_latest(settings, first, now) {
                return Ok(report);
            }

            if !window
                .prices
                .values()
                .any(|series| series.range(..first).next().is_some())
            {
                return Err(RankingError::IncompleteHistory);
            }

            end = first - step;
        }
    }

    fn window(&self, step: i64, end: i64, span: i64) -> Result<RankingWindow, RankingError> {
        let candles = Observations::candles(&self.prices, step)?;
        let newest = candles
            .readings()
            .try_fold(None, |latest: Option<i64>, reading| {
                let time = reading?.time;
                Ok::<_, RankingError>(latest.max((time <= end).then_some(time)))
            })?
            .ok_or(RankingError::IncompleteHistory)?;

        let (prices, labels) = candles.between(newest - span, end)?;
        let cutoff = newest + step;
        let (rates, _) = Observations::funding(&self.funding)?.between(cutoff - span, cutoff)?;

        Ok(RankingWindow {
            prices,
            rates,
            labels,
            step,
            newest,
        })
    }
}

impl RankingWindow {
    fn rank_latest(&self, settings: &Settings, first: i64, now: i64) -> Option<Report> {
        let benchmark = settings.benchmark.to_ascii_uppercase();
        self.prices
            .get(&benchmark)?
            .range(first..)
            .rev()
            .find_map(|(&open, _)| self.rank_at(settings, &benchmark, open, now))
    }

    fn net_returns(&self, name: &str, cutoff: i64, count: u32) -> Option<Vec<f64>> {
        returns(
            self.prices.get(name)?,
            self.rates.get(name)?,
            self.step,
            cutoff,
            count,
        )
    }

    fn rank_at(&self, settings: &Settings, benchmark: &str, open: i64, now: i64) -> Option<Report> {
        let cutoff = open + self.step;
        let index = self.net_returns(benchmark, cutoff, settings.beta)?;
        let mut rows: Vec<_> = self
            .prices
            .keys()
            .filter(|name| name.as_str() != benchmark)
            .filter_map(|name| {
                let asset = self.net_returns(name, cutoff, settings.beta)?;
                let label = &self.labels.get(name)?.spelling;
                score(label, &asset, &index, settings)
            })
            .collect();

        if rows.len() < 2 {
            return None;
        }

        blend(&mut rows);
        let start = open - self.step * i64::from(settings.beta);
        let observed = self
            .prices
            .iter()
            .filter(|(name, _)| name.as_str() != benchmark)
            .filter_map(|(name, series)| {
                series
                    .range(start..=open)
                    .next_back()
                    .map(|(&latest, _)| (name, latest))
            })
            .collect::<Vec<_>>();
        let missing_close = observed
            .iter()
            .filter(|(_, latest)| *latest < open)
            .map(|(name, _)| name.to_string())
            .collect();

        Some(Report {
            cutoff,
            lag_bars: (now - cutoff) / self.step,
            excluded: observed.len().saturating_sub(rows.len()),
            missing_close,
            rows,
        })
    }
}

struct Label {
    time: i64,
    spelling: String,
}

type Labels = BTreeMap<String, Label>;

struct Reading<'archive> {
    time: i64,
    name: &'archive str,
    measurement: f64,
}

struct Observations<'archive> {
    timestamps: StringChunked,
    symbols: &'archive StringChunked,
    measurements: Float64Chunked,
    step: i64,
}

impl<'archive> Observations<'archive> {
    fn candles(archive: &'archive DataFrame, step: i64) -> Result<Self, RankingError> {
        Self::load(archive, "ticker", "close", step)
    }

    fn funding(archive: &'archive DataFrame) -> Result<Self, RankingError> {
        Self::load(archive, "symbol", "funding_rate", HOUR)
    }

    fn load(
        archive: &'archive DataFrame,
        symbol_column: &str,
        measurement_column: &str,
        step: i64,
    ) -> Result<Self, RankingError> {
        let timestamps = archive.column("timestamp")?.cast(&DataType::String)?;
        let symbols = archive.column(symbol_column)?.str()?;
        let measurements = archive
            .column(measurement_column)?
            .cast(&DataType::Float64)?;
        Ok(Self {
            timestamps: timestamps.str()?.clone(),
            symbols,
            measurements: measurements.f64()?.clone(),
            step,
        })
    }

    fn readings(&self) -> impl Iterator<Item = Result<Reading<'_>, RankingError>> {
        self.timestamps
            .into_iter()
            .zip(self.symbols)
            .zip(&self.measurements)
            .filter_map(|((timestamp, name), measurement)| {
                let name = name?;
                let measurement = measurement?;
                // Builder contracts use colons on the wire and hyphens in the archive.
                if name.contains([':', '-']) || !measurement.is_finite() {
                    return None;
                }

                Some(stamp_ms(timestamp?).map(|millis| Reading {
                    time: millis.div_euclid(self.step) * self.step,
                    name,
                    measurement,
                }))
            })
    }

    fn between(&self, start: i64, end: i64) -> Result<(History, Labels), RankingError> {
        let mut history = History::new();
        let mut labels = Labels::new();

        for reading in self.readings() {
            let Reading {
                time,
                name,
                measurement,
            } = reading?;
            if !(start..=end).contains(&time) {
                continue;
            }

            let canonical = name.to_ascii_uppercase();
            if labels.get(&canonical).is_none_or(|label| time > label.time) {
                labels.insert(
                    canonical.clone(),
                    Label {
                        time,
                        spelling: name.to_owned(),
                    },
                );
            }

            // Conflicting duplicate readings invalidate the bar.
            history
                .entry(canonical)
                .or_default()
                .entry(time)
                .and_modify(|previous| {
                    if previous.to_bits() != measurement.to_bits() {
                        *previous = f64::NAN;
                    }
                })
                .or_insert(measurement);
        }

        Ok((history, labels))
    }
}

fn stamp_ms(stamp: &str) -> Result<i64, RankingError> {
    let millis = match stamp.parse::<i64>() {
        Ok(value) => value,
        Err(_) => DateTime::parse_from_rfc3339(stamp)?.timestamp_millis(),
    };
    (0..=DateTime::<Utc>::MAX_UTC.timestamp_millis())
        .contains(&millis)
        .then_some(millis)
        .ok_or(RankingError::InvalidTimestamp)
}

fn returns(prices: &Series, rates: &Series, step: i64, end: i64, count: u32) -> Option<Vec<f64>> {
    (0..count)
        .rev()
        .map(|offset| {
            let close = end - i64::from(offset) * step;
            let price = *prices.get(&(close - step))?;
            let prior = *prices.get(&(close - 2 * step))?;
            let mut net = price / prior - 1.;

            for hour in ((close - step) / HOUR + 1)..=close / HOUR {
                net -= rates.get(&(hour * HOUR))?;
            }

            (prior > 0. && price > 0. && net.is_finite()).then_some(net)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::fmt::Write;
    use std::fs;
    use tempfile::tempdir;

    use super::*;

    #[tokio::test]
    async fn archive_filters_builders_and_incomplete_history() {
        let archive_dir = tempdir().unwrap();
        let mut candles = String::from("timestamp,ticker,close\n");
        let mut funding = String::from("timestamp,symbol,funding_rate\n");

        for (name, last) in [
            ("BTC", 101),
            ("A", 104),
            ("B", 95),
            ("xyz:X", 102),
            ("para-10Y", 105),
            ("C", 108),
        ] {
            for (hour, price) in [100, 101, 100, 103, last].iter().enumerate() {
                writeln!(candles, "2026-01-01T{hour:02}:00:00.000Z,{name},{price}.0").unwrap();
                if name != "C" || hour != 2 {
                    writeln!(funding, "2026-01-01T{:02}:00:00.025Z,{name},0.0", hour + 1).unwrap();
                }
            }
        }
        candles.push_str("2026-01-01T03:00:00.000Z,D,100.0\n");

        // A later builder bar must not push the first native close out of the sample.
        candles.push_str("2026-01-01T05:00:00.000Z,xyz-NVDA,99.0\n");
        // The new native close arrived before the funding settlement.
        candles.push_str("2026-01-01T05:00:00.000Z,BTC,105.0\n");
        candles = candles.replace("00:00:00.000Z,A,", "00:00:00.000Z,a,");
        funding = funding.replace(",B,", ",b,");
        fs::write(archive_dir.path().join("ohlcv_1h.csv"), candles).unwrap();
        fs::write(archive_dir.path().join("funding_rate1h.csv"), funding).unwrap();

        let report = compute(
            archive_dir.path(),
            Settings {
                interval: Timeframe::OneHour,
                benchmark: "BTC".into(),
                beta: 4,
                momentum: 3,
                reversion: 2,
            },
        )
        .await
        .unwrap();

        assert_eq!(report.cutoff, stamp_ms("2026-01-01T05:00:00Z").unwrap());
        assert_eq!(report.excluded, 2);
        assert_eq!(report.missing_close, ["D"]);
        assert_eq!(report.rows.len(), 2);
        assert!(
            report
                .rows
                .iter()
                .all(|row| matches!(row.asset.as_str(), "A" | "B"))
        );
    }

    #[test]
    fn rejects_out_of_range_timestamps_before_bucketing() {
        assert!(stamp_ms(&i64::MIN.to_string()).is_err());
        assert!(stamp_ms(&i64::MAX.to_string()).is_err());
    }

    #[test]
    fn daily_bar_charges_each_hour_once() {
        let prices = Series::from([(0, 100.), (24 * HOUR, 100.)]);
        let funding = (25..=48)
            .map(|hour| (hour * HOUR, 0.001))
            .collect::<Series>();
        let net = returns(&prices, &funding, 24 * HOUR, 48 * HOUR, 1).unwrap();

        assert!((net.first().unwrap() + 0.024).abs() < 1e-12);
    }

    #[test]
    fn trend_and_reversion_use_different_windows() {
        let settings = Settings {
            interval: Timeframe::OneHour,
            benchmark: "BTC".into(),
            beta: 4,
            momentum: 3,
            reversion: 2,
        };
        let index = [0.01, -0.01, 0., 0.];
        let row = score("X", &[0.01, -0.01, 0.1, -0.05], &index, &settings).unwrap();

        assert!((row.beta - 1.).abs() < 1e-12);
        assert!((row.path_z_score - (1.045 - 1.05) / 0.005_f64.sqrt()).abs() < 1e-10);
        assert!(
            (row.trend - 0.045 * 1.045_f64.ln() / (1.1_f64.ln() - 0.95_f64.ln())).abs() < 1e-10
        );
    }

    #[test]
    fn funding_hits_only_the_settlement_bar() {
        let prices = (0..=4)
            .map(|bar| (bar * HOUR / 4, 100.))
            .collect::<Series>();
        let funding = Series::from([(HOUR, 0.01)]);

        assert_eq!(
            returns(&prices, &funding, HOUR / 4, 5 * HOUR / 4, 4),
            Some(vec![0., 0., -0.01, 0.])
        );
        assert_eq!(
            returns(&prices, &Series::new(), HOUR / 4, 5 * HOUR / 4, 4),
            None
        );
    }
}
