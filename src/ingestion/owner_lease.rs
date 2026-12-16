//! A dedicated session holds the ingestion lock across server and CLI writers.
use sqlx::{Connection, PgConnection, query_scalar};
use thiserror::Error;
use tracing::debug;

pub(crate) struct IngestionOwnerLease {
    connection: PgConnection,
}

#[derive(Debug, Error)]
pub enum OwnerLeaseError {
    #[error("another moneymentum process holds the ingestion owner lease")]
    HeldByLiveOwner,
    #[error(transparent)]
    Sqlx(#[from] sqlx::Error),
}

impl IngestionOwnerLease {
    pub(crate) async fn try_acquire(database_url: &str) -> Result<Self, OwnerLeaseError> {
        let mut connection = PgConnection::connect(database_url).await?;
        let acquired: bool = query_scalar("SELECT pg_try_advisory_lock(hashtextextended(current_schema() || '.moneymentum.ingestion', 0))")
            .fetch_one(&mut connection).await?;
        if !acquired {
            return Err(OwnerLeaseError::HeldByLiveOwner);
        }
        debug!("ingestion owner lease acquired");
        Ok(Self { connection })
    }

    pub(crate) async fn release(self) -> Result<(), OwnerLeaseError> {
        self.connection.close().await?;
        debug!("ingestion owner lease released");
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn lock_is_exclusive_until_session_ends() {
        let url = crate::persistence::test_url().await;
        let lease = IngestionOwnerLease::try_acquire(&url).await.unwrap();
        assert!(matches!(
            IngestionOwnerLease::try_acquire(&url).await,
            Err(OwnerLeaseError::HeldByLiveOwner)
        ));
        lease.release().await.unwrap();
        IngestionOwnerLease::try_acquire(&url)
            .await
            .unwrap()
            .release()
            .await
            .unwrap();
    }
}
