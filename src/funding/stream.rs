//! One retained stream per market. Each append projects its settlements atomically.
use chrono::{DateTime, Utc};
use event_sorcery::{
    AggregateError, CompactionPolicy, DomainEvent, Effect, EventSourced, Nil, StoreBuilder, fx,
};
use postgr_es::PostgresBackend;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use thiserror::Error;
use tokio::time::{Duration, sleep};

use super::{FundingError, FundingRate};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct History {
    observed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Observed {
    observed_at: DateTime<Utc>,
    rates: Vec<FundingRate>,
}

impl DomainEvent for Observed {
    fn event_type(&self) -> String {
        "HyperliquidFunding::Observed".into()
    }
    fn event_version(&self) -> String {
        "1.0".into()
    }
}

#[derive(Debug, Clone, Error, Serialize, Deserialize)]
#[error("empty or mixed-market funding batch")]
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
    const AGGREGATE_TYPE: &'static str = "HyperliquidFunding";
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
        if batch
            .rates
            .first()
            .is_none_or(|first| batch.rates.iter().any(|r| r.symbol != first.symbol))
        {
            return Err(InvalidBatch);
        }
        fx(vec![batch])
    }
    async fn transition(&self, batch: Observed) -> Result<Effect<Self>, InvalidBatch> {
        Self::initialize(batch).await
    }
}

pub(crate) struct FundingStore {
    pub(crate) pool: PgPool,
    store: std::sync::Arc<crate::persistence::Store<History>>,
}

impl FundingStore {
    pub(crate) async fn new(pool: PgPool) -> Result<Self, FundingError> {
        let store =
            StoreBuilder::<History, _>::with_backend(PostgresBackend { pool: pool.clone() })
                .build()
                .await
                .map_err(|err| FundingError::Store(err.to_string()))?;
        Ok(Self { pool, store })
    }

    pub(crate) async fn record(&self, rows: Vec<FundingRate>) -> Result<(), FundingError> {
        let Some(first) = rows.first() else {
            return Ok(());
        };
        let id = first.symbol.as_str().to_owned();
        let observed_at = Utc::now();
        // Bound JSON and transaction size during initial history backfills.
        for chunk in rows.chunks(5000) {
            // A serializable conflict rolls back the whole append. Reuse the
            // same observation without fetching another exchange snapshot.
            for attempt in 0..=5 {
                let batch = Observed {
                    observed_at,
                    rates: chunk.to_vec(),
                };
                match self.store.send(&id, batch).await {
                    Ok(()) => {
                        tracing::info!(symbol = %id, rows = chunk.len(), "funding batch committed to PostgreSQL");
                        break;
                    }
                    Err(AggregateError::AggregateConflict) if attempt < 5 => {
                        sleep(Duration::from_millis(10 << attempt)).await;
                    }
                    Err(err) => return Err(FundingError::Store(err.to_string())),
                }
            }
        }
        Ok(())
    }
}
