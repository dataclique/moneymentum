use event_sorcery::{EventBackend, MaterializedView};
use postgr_es::PostgresBackendError;
use postgr_es::{PostgresBackend, PostgresViewBackend};
use sqlx::PgPool;

pub(crate) type Store<E> = event_sorcery::Store<E, PostgresBackend>;
pub(crate) type Projection<E> = MaterializedView<E, PostgresViewBackend>;

pub(crate) async fn migrate(pool: &PgPool) -> Result<(), PostgresBackendError> {
    PostgresBackend { pool: pool.clone() }.migrate().await?;
    // Event Sorcery manages its own migration history in _sqlx_migrations.
    sqlx::migrate!("./migrations/postgres")
        .dangerous_set_table_name("_moneymentum_migrations")
        .run(pool)
        .await?;
    Ok(())
}

#[cfg(test)]
#[path = "../tests/common/mod.rs"]
mod fixtures;
#[cfg(test)]
pub(crate) use fixtures::test_url;

#[cfg(test)]
pub(crate) async fn test_pool() -> PgPool {
    let pool = PgPool::connect(&test_url().await).await.unwrap();
    migrate(&pool).await.unwrap();
    pool
}
