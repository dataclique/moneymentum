//! Hyperliquid funding settlement events and their PostgreSQL read models.
mod stream;
use chrono::{DateTime, Utc};
use polars::prelude::{DataFrame, PolarsError, df};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
pub(crate) use stream::FundingStore;

use thiserror::Error;

use crate::dataframe::DataFrameError;
use crate::finance::ArchiveTicker;

#[derive(Debug, Error)]
pub(crate) enum FundingError {
    #[error(transparent)]
    Polars(#[from] PolarsError),
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error("funding event store: {0}")]
    Store(String),
    #[error(transparent)]
    Join(#[from] tokio::task::JoinError),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct FundingRate {
    pub(crate) timestamp: DateTime<Utc>,
    pub(crate) rate: Decimal,
    /// Exchange-native base ticker for the archive `symbol` column (e.g., "kPEPE")
    pub(crate) symbol: ArchiveTicker,
}

pub(crate) async fn checkpoints(pool: &PgPool) -> Result<DataFrame, FundingError> {
    let rows:Vec<(String,DateTime<Utc>)> = sqlx::query_as(
        "SELECT symbol,max(settled_at) FROM funding_projection WHERE settled_at<=now() GROUP BY symbol"
    ).fetch_all(pool).await?;
    let (symbols, timestamps): (Vec<_>, Vec<_>) = rows
        .into_iter()
        .map(|(symbol, t)| (symbol, t.to_rfc3339()))
        .unzip();
    Ok(df! {"symbol"=>symbols,"timestamp"=>timestamps}?)
}

pub(crate) async fn read(
    pool: &PgPool,
    latest_only: bool,
) -> Result<Option<DataFrame>, DataFrameError> {
    let query = if latest_only {
        "SELECT DISTINCT ON (symbol) settled_at,rate::float8,symbol FROM funding_projection ORDER BY symbol,settlement_hour DESC"
    } else {
        "SELECT settled_at,rate::float8,symbol FROM funding_projection ORDER BY settlement_hour,symbol"
    };
    let rows: Vec<(DateTime<Utc>, f64, String)> = sqlx::query_as(query).fetch_all(pool).await?;
    if rows.is_empty() {
        return Ok(None);
    }
    tokio::task::spawn_blocking(move || {
        let mut stamps = Vec::with_capacity(rows.len());
        let mut rates = Vec::with_capacity(rows.len());
        let mut symbols = Vec::with_capacity(rows.len());
        for (t, r, s) in rows {
            stamps.push(t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
            rates.push(r);
            symbols.push(s);
        }
        Ok(Some(
            df! {"timestamp"=>stamps,"funding_rate"=>rates,"symbol"=>symbols}?,
        ))
    })
    .await?
}

/// A UTC day's funding runs from 01:00 through the following midnight.
pub(crate) async fn daily_totals(
    pool: &PgPool,
    days: u32,
) -> Result<Vec<(String, i64, f64)>, sqlx::Error> {
    let end = Utc::now().timestamp().div_euclid(86400) * 24;
    sqlx::query_as(
        "SELECT symbol,(settlement_hour-1)/24 AS day,sum(rate)::float8
        FROM funding_projection WHERE settlement_hour > $1 AND settlement_hour <= $2
        GROUP BY symbol, day HAVING count(*)=24 ORDER BY symbol, day",
    )
    .bind(end - i64::from(days.min(5000)) * 24)
    .bind(end)
    .fetch_all(pool)
    .await
}

#[cfg(test)]
pub(crate) async fn fixture(pool: &PgPool, fixture: &str) {
    let store = FundingStore::new(pool.clone()).await.unwrap();
    for line in fixture.lines().skip(1) {
        let fields: Vec<_> = line.trim().split(',').collect();
        store
            .record(vec![FundingRate {
                timestamp: fields[0].parse().unwrap(),
                symbol: crate::finance::archive_base_ticker(fields[1]),
                rate: fields[2].parse().unwrap(),
            }])
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn daily_projection_requires_all_hours_and_replays_midnight_corrections() {
    let pool = crate::persistence::test_pool().await;
    let store = FundingStore::new(pool.clone()).await.unwrap();
    let day = Utc::now().timestamp().div_euclid(86400) - 2;
    let settlement = |hour: i64| FundingRate {
        timestamp: DateTime::from_timestamp(day * 86400 + hour * 3600, 0).unwrap(),
        symbol: crate::finance::archive_base_ticker("BTC"),
        rate: Decimal::new(1, 4),
    };
    store
        .record((0..24).map(settlement).collect())
        .await
        .unwrap();
    assert_eq!(
        daily_totals(&pool, 3).await.unwrap(),
        Vec::<(String, i64, f64)>::new()
    );
    store.record(vec![settlement(24)]).await.unwrap();
    let mut corrected = settlement(24);
    corrected.timestamp += chrono::Duration::milliseconds(50);
    corrected.rate = Decimal::new(2, 4);
    store.record(vec![corrected]).await.unwrap();
    let expected = vec![("BTC".to_owned(), day, 0.0025)];
    assert_eq!(daily_totals(&pool, 3).await.unwrap(), expected);
    sqlx::query("SELECT rebuild_funding_projection()")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(daily_totals(&pool, 3).await.unwrap(), expected);
}
