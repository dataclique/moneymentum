//! Errors shared by the analytical read models.
#[derive(Debug, thiserror::Error)]
pub(crate) enum DataFrameError {
    #[error(transparent)]
    Polars(#[from] polars::prelude::PolarsError),
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error(transparent)]
    Join(#[from] tokio::task::JoinError),
}
