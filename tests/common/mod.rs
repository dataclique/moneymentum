use sqlx::PgPool;
pub async fn test_url() -> String {
    use sqlx::{AssertSqlSafe, query};
    use url::Url;
    use uuid::Uuid;

    let mut url = Url::parse(&std::env::var("TEST_DATABASE_URL").unwrap()).unwrap();
    let pool = PgPool::connect(url.as_str()).await.unwrap();
    let schema = format!("mm_test_{}", Uuid::new_v4().simple());
    query(AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    url.query_pairs_mut()
        .append_pair("options", &format!("-c search_path={schema}"));
    url.into()
}
