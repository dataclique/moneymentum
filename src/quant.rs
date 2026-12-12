//! Read-only native perpetual research. All horizons count completed bars.
use crate::{AppState, dataframe, timeframe::Timeframe};
use axum::{Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Arc;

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
    z: f64,
    momentum: f64,
    reversion: f64,
    score: f64,
}

type Failure = (StatusCode, &'static str);
const BAD_DATA: Failure = (
    StatusCode::UNPROCESSABLE_ENTITY,
    "Missing or invalid market history",
);
const SHORT: Failure = (
    StatusCode::UNPROCESSABLE_ENTITY,
    "Incomplete benchmark prices or funding. Shorten the beta window or refresh history.",
);

pub(super) async fn picks(
    State(state): State<Arc<AppState>>,
    Json(settings): Json<Settings>,
) -> Result<Json<Report>, Failure> {
    let report = compute(&state.config.data_dir, settings).await?;
    Ok(Json(report))
}

async fn compute(dir: &std::path::Path, settings: Settings) -> Result<Report, Failure> {
    let step = match settings.interval {
        Timeframe::FifteenMin => HOUR / 4,
        Timeframe::OneHour => HOUR,
        Timeframe::OneDay => 24 * HOUR,
        Timeframe::OneWeek => return Err(BAD_DATA),
    };
    if settings.beta > 5000
        || settings.beta < settings.momentum
        || settings.momentum <= settings.reversion
        || settings.reversion < 2
        || settings.benchmark.contains(':')
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "Require 2 <= reversion < momentum <= beta <= 5000 bars",
        ));
    }
    let load = |file| dataframe::read_csv(dir.join(file));
    let (prices, funding) = tokio::try_join!(
        load(settings.interval.file_name()),
        load(crate::funding::file_name())
    )
    .map_err(|_| BAD_DATA)?;
    let prices = prices.ok_or(BAD_DATA)?;
    let funding = funding.ok_or(BAD_DATA)?;
    tokio::task::spawn_blocking(move || {
        let now = chrono::Utc::now().timestamp_millis();
        let benchmark = settings.benchmark.to_ascii_uppercase();
        let mut end = now - step;
        // Read bounded chunks with a full lookback overlap, so a delayed settlement
        // or a gap never shortens the requested beta horizon.
        let chunk = i64::from(settings.beta).max(96);
        let window = step * (chunk + i64::from(settings.beta));
        loop {
            let (mut candles, labels) = history(&prices, "ticker", "close", step, end, window)?;
            let newest = candles
                .values()
                .filter_map(|s| s.keys().next_back())
                .max()
                .copied()
                .ok_or(SHORT)?;
            let (rates, _) = history(
                &funding,
                "symbol",
                "funding_rate",
                HOUR,
                newest + step,
                window,
            )?;
            let first = newest - (chunk - 1) * step;
            if let Some(reference) = candles.remove(&benchmark)
                && let Some(settlements) = rates.get(&benchmark)
            {
                for &open in reference.range(first..).rev().map(|(t, _)| t) {
                    let cutoff = open + step;
                    let Some(index) = returns(&reference, settlements, step, cutoff, settings.beta)
                    else {
                        continue;
                    };
                    let mut rows: Vec<_> = candles
                        .iter()
                        .filter_map(|(name, price)| {
                            let values =
                                returns(price, rates.get(name)?, step, cutoff, settings.beta)?;
                            score(&labels.get(name)?.1, &values, &index, &settings)
                        })
                        .collect();
                    if rows.len() < 2 {
                        continue;
                    }
                    blend(&mut rows);
                    return Ok(Report {
                        cutoff,
                        lag_bars: (now - cutoff) / step,
                        missing_close: candles
                            .iter()
                            .filter(|(_, series)| {
                                !series.contains_key(&open)
                                    && series
                                        .range((open - step * i64::from(settings.beta))..open)
                                        .next()
                                        .is_some()
                            })
                            .map(|(name, _)| name.clone())
                            .collect(),
                        excluded: candles
                            .values()
                            .filter(|series| {
                                series
                                    .range((open - step * i64::from(settings.beta))..=open)
                                    .next()
                                    .is_some()
                            })
                            .count()
                            .saturating_sub(rows.len()),
                        rows,
                    });
                }
            }
            if !candles
                .values()
                .any(|s| s.first_key_value().is_some_and(|(t, _)| *t < first))
            {
                return Err(SHORT);
            }
            end = first - step;
        }
    })
    .await
    .map_err(|_| BAD_DATA)?
}

fn stamp_ms(stamp: &str) -> Result<i64, Failure> {
    stamp
        .parse::<i64>()
        .or_else(|_| chrono::DateTime::parse_from_rfc3339(stamp).map(|d| d.timestamp_millis()))
        .map_err(|_| BAD_DATA)
}

type Labels = BTreeMap<String, (i64, String)>;

fn history(
    df: &polars::prelude::DataFrame,
    key: &str,
    value: &str,
    step: i64,
    end: i64,
    window: i64,
) -> Result<(History, Labels), Failure> {
    use polars::prelude::DataType;
    let strings = |name: &str| {
        df.column(name)
            .and_then(polars::prelude::Column::str)
            .map_err(|_| BAD_DATA)
    };
    let times = df
        .column("timestamp")
        .and_then(|c| c.cast(&DataType::String))
        .map_err(|_| BAD_DATA)?;
    let times = times.str().map_err(|_| BAD_DATA)?;
    let symbols = strings(key)?;
    let values = df
        .column(value)
        .and_then(|c| c.cast(&DataType::Float64))
        .map_err(|_| BAD_DATA)?;
    let values = values.f64().map_err(|_| BAD_DATA)?;
    let mut out = History::new();
    let mut labels = Labels::new();
    let native = |name: &str, v: f64| !name.contains([':', '-']) && v.is_finite();
    // Limit the maps to the requested window even when archives span years.
    let start = if key == "ticker" {
        let latest = times
            .into_iter()
            .zip(symbols)
            .zip(values)
            .filter_map(|((t, s), v)| {
                if !native(s?, v?) {
                    return None;
                }
                stamp_ms(t?).ok().map(|ms| ms.div_euclid(step) * step)
            })
            .filter(|t| *t <= end)
            .max()
            .ok_or(SHORT)?;
        latest - window
    } else {
        end - window
    };
    for ((stamp, name), v) in times.into_iter().zip(symbols).zip(values) {
        let (Some(stamp), Some(name), Some(v)) = (stamp, name, v) else {
            continue;
        };
        // Builder contracts use colons on the wire and hyphens in the archive.
        if !native(name, v) {
            continue;
        }
        let raw = stamp_ms(stamp)?;
        let t = raw.div_euclid(step) * step;
        if t < start || t > end {
            continue;
        }
        let canonical = name.to_ascii_uppercase();
        // Use the latest candle spelling on screen, independent of funding casing.
        if key == "ticker" && labels.get(&canonical).is_none_or(|(latest, _)| t > *latest) {
            labels.insert(canonical.clone(), (t, name.to_owned()));
        }
        let slot = out.entry(canonical).or_default().entry(t);
        slot.and_modify(|old| {
            if old.to_bits() != v.to_bits() {
                *old = f64::NAN;
            }
        })
        .or_insert(v);
    }
    Ok((out, labels))
}

fn returns(prices: &Series, rates: &Series, step: i64, end: i64, count: u32) -> Option<Vec<f64>> {
    (0..count)
        .rev()
        .map(|i| {
            let close = end - i64::from(i) * step;
            let p = *prices.get(&(close - step))?;
            let prior = *prices.get(&(close - 2 * step))?;
            let mut net = p / prior - 1.;
            for hour in ((close - step) / HOUR + 1)..=close / HOUR {
                net -= rates.get(&(hour * HOUR))?;
            }
            (prior > 0. && p > 0. && net.is_finite()).then_some(net)
        })
        .collect()
}

fn score(name: &str, asset: &[f64], index: &[f64], s: &Settings) -> Option<Row> {
    let mean = index.iter().sum::<f64>() / f64::from(s.beta);
    let variance = index.iter().map(|x| (x - mean).powi(2)).sum::<f64>();
    let beta = asset
        .iter()
        .zip(index)
        .map(|(a, b)| a * (b - mean))
        .sum::<f64>()
        / variance;
    let mut total = 0.;
    let mut length = 0.;
    let mut path = 1.;
    let mut average = 0.;
    let mut squares = 0.;
    for (i, (a, b)) in asset
        .iter()
        .zip(index)
        .rev()
        .take(s.momentum as usize)
        .rev()
        .enumerate()
    {
        let r = a - beta * b;
        if r <= -1. {
            return None;
        }
        let log = r.ln_1p();
        total += log;
        length += log.abs();
        let n = u32::try_from(i).ok()? + 1;
        if n > s.momentum - s.reversion {
            let delta = path - average;
            average += delta / f64::from(n - (s.momentum - s.reversion));
            squares = delta.mul_add(path - average, squares);
            path *= 1. + r;
        }
    }
    let z = (path - average) / (squares / f64::from(s.reversion - 1)).sqrt();
    let trend = total.exp_m1() * total.abs() / length;
    (trend.is_finite() && z.is_finite()).then(|| Row {
        asset: name.to_owned(),
        beta,
        trend,
        z,
        momentum: 0.,
        reversion: 0.,
        score: 0.,
    })
}

fn rank(values: &[f64], x: f64) -> f64 {
    let balance = values
        .iter()
        .map(|v| {
            if *v < x {
                1.
            } else if *v > x {
                -1.
            } else {
                0.
            }
        })
        .sum::<f64>();
    balance / f64::from(u32::try_from(values.len() - 1).unwrap_or(u32::MAX))
}

fn blend(rows: &mut [Row]) {
    let trend: Vec<_> = rows.iter().map(|r| r.trend).collect();
    let z: Vec<_> = rows.iter().map(|r| r.z).collect();
    for r in rows.iter_mut() {
        r.momentum = rank(&trend, r.trend);
        r.reversion = -rank(&z, r.z);
        r.score = r.momentum.midpoint(r.reversion);
    }
    rows.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.asset.cmp(&b.asset)));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn archive_filters_builders_and_incomplete_history() {
        use std::fmt::Write;
        let dir = tempfile::tempdir().unwrap();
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
        std::fs::write(dir.path().join("ohlcv_1h.csv"), candles).unwrap();
        std::fs::write(dir.path().join("funding_rate1h.csv"), funding).unwrap();
        let report = compute(
            dir.path(),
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
                .all(|r| matches!(r.asset.as_str(), "A" | "B"))
        );
    }

    #[test]
    fn opposing_signals_cancel_and_ties_split_rank() {
        assert!((rank(&[1., 2., 2.], 2.) - 0.5).abs() < 1e-12);
        let mut rows = [(1., 1.), (2., 3.), (3., 2.)].map(|(trend, z)| Row {
            asset: String::new(),
            beta: 0.,
            trend,
            z,
            momentum: 0.,
            reversion: 0.,
            score: 0.,
        });
        blend(&mut rows);
        let scores = rows.map(|r| r.score);
        assert!(
            scores
                .iter()
                .zip([0.5, 0., -0.5])
                .all(|(x, y)| (x - y).abs() < 1e-12)
        );
    }

    #[test]
    fn daily_bar_charges_each_hour_once() {
        let prices = Series::from([(0, 100.), (24 * HOUR, 100.)]);
        let funding = (25..=48).map(|h| (h * HOUR, 0.001)).collect::<Series>();
        let net = returns(&prices, &funding, 24 * HOUR, 48 * HOUR, 1).unwrap();
        assert!((net.first().unwrap() + 0.024).abs() < 1e-12);
    }

    #[test]
    fn trend_and_reversion_use_different_windows() {
        let s = Settings {
            interval: Timeframe::OneHour,
            benchmark: "BTC".into(),
            beta: 4,
            momentum: 3,
            reversion: 2,
        };
        let index = [0.01, -0.01, 0., 0.];
        let row = score("X", &[0.01, -0.01, 0.1, -0.05], &index, &s).unwrap();
        assert!((row.beta - 1.).abs() < 1e-12);
        assert!((row.z - (1.045 - 1.05) / 0.005_f64.sqrt()).abs() < 1e-10);
        assert!(
            (row.trend - 0.045 * 1.045_f64.ln() / (1.1_f64.ln() - 0.95_f64.ln())).abs() < 1e-10
        );
    }

    #[test]
    fn funding_hits_only_the_settlement_bar() {
        let prices = (0..=4).map(|i| (i * HOUR / 4, 100.)).collect::<Series>();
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
