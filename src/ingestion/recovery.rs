//! Reconcile the archives on startup and between cron ticks, even with no clients.
use super::{
    IngestionError, IngestionRunStatus, IngestionWork, create_run, latest_for_work,
    orchestration::active_ingestion_units,
};
use crate::{AppState, timeframe::Timeframe};
use chrono::{DateTime, Utc};
use cron::Schedule;
use std::{sync::Weak, time::Duration};
use tokio::time::{MissedTickBehavior, interval};
use tracing::{error, info};

pub(crate) enum Refresh {
    Pending,
    CoolingDown,
}

pub(crate) async fn request(
    state: &AppState,
    work: IngestionWork,
) -> Result<Refresh, IngestionError> {
    if let Some(run) = latest_for_work(&state.database_pool, work).await? {
        if run.status == IngestionRunStatus::Running {
            return Ok(Refresh::Pending);
        }
        if run.status != IngestionRunStatus::Abandoned
            && run.started_at + chrono::Duration::minutes(5) > Utc::now()
        {
            return Ok(Refresh::CoolingDown);
        }
    }
    match create_run(&state.ingestion_store, &state.ingestion_projection, work).await {
        Ok(_) => {
            info!(?work, "queued archive recovery");
            Ok(Refresh::Pending)
        }
        Err(IngestionError::AlreadyRunning) => Ok(Refresh::Pending),
        Err(err) => Err(err),
    }
}

// Derive the latest due tick from the same validated cron expression as
// the scheduler. Funding is stamped at settlement, candles at open.
fn boundary(work: IngestionWork, now: i64) -> Option<(i64, i64)> {
    let schedule = work.production_cron_expression().parse::<Schedule>().ok()?;
    let after = DateTime::<Utc>::from_timestamp(now.checked_add(1)?, 0)?;
    let tick = schedule.after(&after).next_back()?.timestamp();
    let close = tick - tick.rem_euclid(3600);
    match work {
        IngestionWork::Funding => Some((close, close)),
        IngestionWork::Candles { timeframe } => {
            let end = if timeframe == Timeframe::OneWeek {
                tick - tick.rem_euclid(86400)
            } else {
                tick - tick.rem_euclid(60)
            };
            Some((end, end - timeframe.window_duration(1).num_seconds()))
        }
    }
}

async fn funding_stale(pool: &sqlx::PgPool, now: i64) -> Result<bool, sqlx::Error> {
    let Some((_, stamp)) = boundary(IngestionWork::Funding, now) else {
        return Ok(false);
    };
    sqlx::query_scalar("SELECT NOT EXISTS(SELECT FROM funding_projection WHERE settlement_hour=$1)")
        .bind(stamp.div_euclid(3600))
        .fetch_one(pool)
        .await
}

pub(crate) async fn needs_update(state: &AppState, work: IngestionWork) -> bool {
    let now = Utc::now().timestamp();
    match work {
        IngestionWork::Candles { timeframe } => {
            let Some((close, stamp)) = boundary(work, now) else {
                return false;
            };
            sqlx::query_scalar::<_, bool>(
                "SELECT NOT EXISTS (SELECT FROM candle_projection
                 WHERE timeframe=$1 AND opened_at >= $2 AND observed_at >= $3)",
            )
            .bind(timeframe.interval_string())
            .bind(DateTime::<Utc>::from_timestamp(stamp, 0))
            .bind(DateTime::<Utc>::from_timestamp(close, 0))
            .fetch_one(&state.database_pool)
            .await
            .unwrap_or_else(|err| {
                error!(?work,%err,"candle check failed");
                false
            })
        }
        IngestionWork::Funding => funding_stale(&state.database_pool, now)
            .await
            .unwrap_or_else(|err| {
                error!(%err,"funding check failed");
                false
            }),
    }
}

pub(crate) async fn reconcile(state: &AppState, work: IngestionWork) -> Result<(), IngestionError> {
    if let Some(run) = latest_for_work(&state.database_pool, work).await? {
        match run.status {
            IngestionRunStatus::Running => return Ok(()),
            IngestionRunStatus::Failed | IngestionRunStatus::Abandoned => {
                return request(state, work).await.map(drop);
            }
            IngestionRunStatus::Completed => {}
        }
    }
    if needs_update(state, work).await {
        request(state, work).await?;
    }
    Ok(())
}

pub(crate) fn start(state: Weak<AppState>) {
    tokio::spawn(async move {
        let mut units = active_ingestion_units();
        units.sort_by_key(|work| match work {
            IngestionWork::Candles {
                timeframe: Timeframe::OneDay,
            } => 0,
            IngestionWork::Funding => 1,
            IngestionWork::Candles { .. } => 2,
        });
        let mut ticks = interval(Duration::from_secs(60));
        ticks.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            ticks.tick().await;
            let Some(state) = state.upgrade() else { break };
            for &work in &units {
                if let Err(err) = reconcile(&state, work).await {
                    error!(?work,%err,"could not recover archive");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn recovery_uses_projected_settlement_hour() {
        let pool = crate::persistence::test_pool().await;
        assert!(funding_stale(&pool, 3620).await.unwrap());
        crate::funding::fixture(
            &pool,
            "timestamp,symbol,rate\n1970-01-01T01:00:00.009Z,BTC,0.001",
        )
        .await;
        assert!(!funding_stale(&pool, 3620).await.unwrap());
        assert!(funding_stale(&pool, 7220).await.unwrap());
    }
    #[test]
    fn funding_uses_settlement_and_candles_use_open() {
        assert_eq!(boundary(IngestionWork::Funding, 3619), Some((0, 0)));
        assert_eq!(boundary(IngestionWork::Funding, 3620), Some((3600, 3600)));
        assert_eq!(
            boundary(IngestionWork::candles(Timeframe::OneHour), 3610),
            Some((3600, 0))
        );
        assert_eq!(
            boundary(IngestionWork::candles(Timeframe::FifteenMin), 3600),
            Some((3600, 2700))
        );
        let sunday = 10 * 86400;
        assert_eq!(
            boundary(IngestionWork::candles(Timeframe::OneWeek), sunday + 1800),
            Some((sunday, sunday - 7 * 86400))
        );
    }
}
