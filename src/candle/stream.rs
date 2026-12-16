//! One retained observation stream per Hyperliquid interval. Snapshots keep only
//! the observation time. SQL projects the rows in the event append transaction.
use chrono::{DateTime, Utc};
use event_sorcery::{
    AggregateError, CompactionPolicy, DomainEvent, Effect, EventSourced, Nil, StoreBuilder, fx,
};
use postgr_es::PostgresBackend;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use thiserror::Error;
use tokio::time::{Duration, sleep};

use super::{Candle, CandleError, Timeframe};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct History {
    observed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Observed {
    observed_at: DateTime<Utc>,
    candles: Vec<Candle>,
}

impl DomainEvent for Observed {
    fn event_type(&self) -> String {
        "HyperliquidCandles::Observed".into()
    }
    fn event_version(&self) -> String {
        "1.0".into()
    }
}

#[derive(Debug, Clone, Error, Serialize, Deserialize)]
#[error("empty or non-finite candle batch")]
struct InvalidBatch;

#[async_trait::async_trait]
impl EventSourced for History {
    type Id = String;
    type Event = Observed;
    type Command = Observed;
    type Error = InvalidBatch;
    type Jobs = Nil;
    type Materialized = Nil;
    const MATERIALIZED_VIEW: Nil = Nil;
    const AGGREGATE_TYPE: &'static str = "HyperliquidCandles";
    const COMPACTION_POLICY: CompactionPolicy = CompactionPolicy::Retain;
    const SCHEMA_VERSION: u64 = 1;
    const SNAPSHOT_SIZE: usize = 1;
    fn originate(event: &Observed) -> Option<Self> {
        Some(Self {
            observed_at: event.observed_at,
        })
    }
    fn evolve(_: &Self, event: &Observed) -> Result<Option<Self>, InvalidBatch> {
        Ok(Self::originate(event))
    }
    async fn initialize(batch: Observed) -> Result<Effect<Self>, InvalidBatch> {
        if batch.candles.is_empty()
            || batch.candles.iter().any(|c| {
                ![c.open, c.high, c.low, c.close, c.volume]
                    .into_iter()
                    .all(f64::is_finite)
            })
        {
            return Err(InvalidBatch);
        }
        fx(vec![batch])
    }
    async fn transition(&self, batch: Observed) -> Result<Effect<Self>, InvalidBatch> {
        Self::initialize(batch).await
    }
}

pub(crate) struct CandleStore {
    pub(crate) pool: PgPool,
    store: std::sync::Arc<crate::persistence::Store<History>>,
}

impl CandleStore {
    pub(crate) async fn new(pool: PgPool) -> Result<Self, CandleError> {
        let store =
            StoreBuilder::<History, _>::with_backend(PostgresBackend { pool: pool.clone() })
                .build()
                .await
                .map_err(|err| CandleError::Store(err.to_string()))?;
        Ok(Self { pool, store })
    }

    pub(crate) async fn record(
        &self,
        timeframe: Timeframe,
        rows: Vec<Candle>,
    ) -> Result<(), CandleError> {
        let id = timeframe.interval_string().to_owned();
        let observed_at = Utc::now();
        // Bound JSON and transaction size during initial history backfills.
        for chunk in rows.chunks(5000) {
            // A serializable conflict rolls back the whole append. Reuse the
            // same observation without fetching another exchange snapshot.
            for attempt in 0..=5 {
                let batch = Observed {
                    observed_at,
                    candles: chunk.to_vec(),
                };
                match self.store.send(&id, batch).await {
                    Ok(()) => {
                        if let Some(first) = chunk.first() {
                            tracing::info!(
                                timeframe = %id,
                                ticker = first.ticker.as_str(),
                                rows = chunk.len(),
                                "candle batch committed to PostgreSQL"
                            );
                        }
                        break;
                    }
                    Err(AggregateError::AggregateConflict) if attempt < 5 => {
                        sleep(Duration::from_millis(10 << attempt)).await;
                    }
                    Err(err) => return Err(CandleError::Store(err.to_string())),
                }
            }
        }
        Ok(())
    }
}
