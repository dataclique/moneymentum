//! Reconcile the archives on startup and between cron ticks, even with no clients.
use super::{
    IngestionError, IngestionRunStatus, IngestionWork, create_run, latest_for_work,
    orchestration::active_ingestion_units,
};
use crate::{AppState, funding, timeframe::Timeframe};
use chrono::{DateTime, Utc};
use cron::Schedule;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::Weak,
    time::Duration,
};
use tokio::{
    task::spawn_blocking,
    time::{MissedTickBehavior, interval},
};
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

// Archives are sorted by time. Read only the tail, even for multi-GB histories.
fn archive_times(path: &Path) -> Option<(i64, i64)> {
    let mut file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    let modified = DateTime::<Utc>::from(meta.modified().ok()?).timestamp();
    file.seek(SeekFrom::Start(meta.len().saturating_sub(4096)))
        .ok()?;
    let mut tail = String::new();
    file.take(4096).read_to_string(&mut tail).ok()?;
    let (stamp, _) = tail.lines().next_back()?.split_once(',')?;
    Some((
        modified,
        DateTime::parse_from_rfc3339(stamp).ok()?.timestamp(),
    ))
}

fn stale(dir: &Path, work: IngestionWork, now: i64) -> bool {
    let name = match work {
        IngestionWork::Funding => funding::file_name(),
        IngestionWork::Candles { timeframe } => timeframe.file_name(),
    };
    let Some((close, stamp)) = boundary(work, now) else {
        return false;
    };
    archive_times(&dir.join(name)).is_none_or(|(modified, last)| modified < close || last < stamp)
}

pub(crate) async fn needs_update(state: &AppState, work: IngestionWork) -> bool {
    let dir = state.config.data_dir.clone();
    spawn_blocking(move || stale(&dir, work, Utc::now().timestamp()))
        .await
        .unwrap_or_else(|err| {
            error!(?work,%err,"archive check failed");
            true
        })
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
    use std::fs::write;
    use tempfile::tempdir;
    #[test]
    fn missing_empty_stale_and_current_archives() {
        let dir = tempdir().unwrap();
        let work = IngestionWork::candles(Timeframe::OneDay);
        let file = dir.path().join(Timeframe::OneDay.file_name());
        let now = 2 * 86400;
        assert!(stale(dir.path(), work, now));
        write(&file, "timestamp,ticker\n").unwrap();
        assert!(stale(dir.path(), work, now));
        write(&file, "1970-01-01T00:00:00Z,BTC\n").unwrap();
        assert!(stale(dir.path(), work, now));
        write(&file, "1970-01-02T00:00:00Z,BTC\n").unwrap();
        assert!(!stale(dir.path(), work, now));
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
