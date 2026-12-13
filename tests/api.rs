// Test code: panicking is allowed per project guidelines. Unlike unwrap/expect,
// clippy has no `allow-panic-in-tests` config option.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::panic,
    clippy::manual_assert
)]

use moneymentum::{Config, app};
use reqwest::StatusCode;
use rust_decimal::Decimal;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs::read_to_string;
use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;
use tempfile::TempDir;
use wiremock::matchers::{body_partial_json, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

async fn mount_builder_mock(server: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/info"))
        .and(body_partial_json(json!({"type": "allPerpMetas"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([{"universe": []}])))
        .mount(server)
        .await;
}

async fn mount_meta_mock(server: &MockServer) {
    mount_builder_mock(server).await;
    mount_native_meta(server).await;
}

async fn mount_native_meta(server: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/info"))
        .and(body_partial_json(json!({"type": "meta"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "universe": [{"name": "BTC", "szDecimals": 8, "maxLeverage": 50}]
        })))
        .mount(server)
        .await;
}

async fn mount_candle_mock(server: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/info"))
        .and(body_partial_json(json!({"type": "candleSnapshot"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
            "t": 1_700_000_000_000_u64,
            "T": 1_700_003_600_000_u64,
            "s": "BTC",
            "i": "1h",
            "o": "42000.0",
            "c": "42500.0",
            "h": "43000.0",
            "l": "41500.0",
            "v": "1000.0",
            "n": 500
        }])))
        .mount(server)
        .await;
}

async fn mount_funding_mock(server: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/info"))
        .and(body_partial_json(json!({"type": "fundingHistory"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
            "coin": "BTC",
            "fundingRate": "0.0001",
            "premium": "0.00005",
            "time": 1_700_000_000_000_u64
        }])))
        .mount(server)
        .await;
}

async fn mount_failing_candle_mock(server: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/info"))
        .and(body_partial_json(json!({"type": "candleSnapshot"})))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;
}

async fn mount_failing_funding_mock(server: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/info"))
        .and(body_partial_json(json!({"type": "fundingHistory"})))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;
}

async fn mount_failing_ingestion_mocks(server: &MockServer) {
    mount_meta_mock(server).await;
    mount_failing_candle_mock(server).await;
    mount_failing_funding_mock(server).await;
}

async fn mount_successful_ingestion_mocks(server: &MockServer) {
    mount_meta_mock(server).await;
    mount_candle_mock(server).await;
    mount_funding_mock(server).await;
}

/// A moneymentum backend bound to an ephemeral port, exercised end-to-end over
/// real HTTP exactly as an external consumer would.
struct TestApp {
    base_url: String,
    http: reqwest::Client,
    server: tokio::task::JoinHandle<()>,
}

impl TestApp {
    async fn get(&self, path: &str) -> reqwest::Response {
        self.http
            .get(format!("{}{path}", self.base_url))
            .send()
            .await
            .unwrap()
    }

    async fn shutdown(self) {
        self.server.abort();
        let _ = self.server.await;
    }
}

async fn spawn_test_app(mock_server: &MockServer, data_dir: &TempDir) -> TestApp {
    spawn_test_app_with_retries(mock_server, data_dir, 2).await
}

async fn spawn_test_app_with_retries(
    mock_server: &MockServer,
    data_dir: &TempDir,
    max_retries: usize,
) -> TestApp {
    spawn_test_app_with_networks(mock_server, mock_server, data_dir, max_retries).await
}

async fn spawn_test_app_with_networks(
    mainnet_server: &MockServer,
    testnet_server: &MockServer,
    data_dir: &TempDir,
    max_retries: usize,
) -> TestApp {
    let database_path = data_dir.path().join("moneymentum-test.db");
    let toml_str = format!(
        r#"
        port = 0
        data_dir = "{}"
        database_url = "sqlite://{}?mode=rwc"
        hyperliquid_base_url = "{}"
        hyperliquid_testnet_base_url = "{}"
        log_level = "debug"
        max_concurrent_requests = 3
        max_retries = {max_retries}
        "#,
        data_dir.path().display(),
        database_path.display(),
        mainnet_server.uri(),
        testnet_server.uri()
    );
    let config: Config = toml::from_str(&toml_str).unwrap();
    let router = app(config).await.unwrap();

    let listener = tokio::net::TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
        .await
        .unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

    TestApp {
        base_url,
        http: reqwest::Client::new(),
        server,
    }
}

async fn ingestion_status_body(app: &TestApp) -> String {
    app.get("/ingestion/status").await.text().await.unwrap()
}

async fn poll_for_status(app: &TestApp, status: &str, max_polls: usize, interval_ms: u64) -> bool {
    for _ in 0..max_polls {
        if ingestion_status_body(app).await.contains(status) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(interval_ms)).await;
    }
    false
}

#[tokio::test(flavor = "multi_thread")]
async fn ingestion_status_is_idle_on_fresh_start() {
    let mock_server = MockServer::start().await;
    mount_meta_mock(&mock_server).await;

    let data_dir = TempDir::new().unwrap();
    let app = spawn_test_app(&mock_server, &data_dir).await;

    let response = app.get("/ingestion/status").await;
    assert!(response.status().is_success());

    let body = response.text().await.unwrap();
    assert_eq!(body, "null");
}

#[tokio::test(flavor = "multi_thread")]
async fn local_ingest_writes_candles() {
    let mock_server = MockServer::start().await;
    mount_successful_ingestion_mocks(&mock_server).await;

    let data_dir = TempDir::new().unwrap();
    let database_path = data_dir.path().join("moneymentum-test.db");
    let toml_str = format!(
        r#"
        port = 0
        data_dir = '{}'
        database_url = 'sqlite://{}?mode=rwc'
        hyperliquid_base_url = "{}"
        hyperliquid_testnet_base_url = "{}"
        log_level = "debug"
        max_concurrent_requests = 3
        max_retries = 2
        "#,
        data_dir.path().display(),
        database_path.display(),
        mock_server.uri(),
        mock_server.uri()
    );
    let config: Config = toml::from_str(&toml_str).unwrap();
    moneymentum::run_local_ingest(config).await.unwrap();

    let candles_csv = read_to_string(data_dir.path().join("ohlcv_1h.csv"))
        .expect("local ingest should write the 1h candle csv");
    let mut candle_lines = candles_csv.lines().filter(|line| !line.is_empty());
    let candle_header = candle_lines
        .next()
        .expect("candle csv should include a header");
    for column in [
        "timestamp",
        "open",
        "high",
        "low",
        "close",
        "volume",
        "symbol",
        "ticker",
    ] {
        assert!(
            candle_header.split(',').any(|name| name == column),
            "candle csv missing column {column}: {candle_header}"
        );
    }
    let candle_row = candle_lines
        .next()
        .expect("candle csv should include at least one data row");
    assert!(
        candle_row.contains("BTC") && candle_row.contains("42000"),
        "candle row should carry BTC open from the mock: {candle_row}"
    );

    let funding_csv = read_to_string(data_dir.path().join("funding_rate1h.csv"))
        .expect("local ingest should write the funding csv");
    let mut funding_lines = funding_csv.lines().filter(|line| !line.is_empty());
    let funding_header = funding_lines
        .next()
        .expect("funding csv should include a header");
    for column in ["timestamp", "funding_rate", "symbol"] {
        assert!(
            funding_header.split(',').any(|name| name == column),
            "funding csv missing column {column}: {funding_header}"
        );
    }
    let funding_row = funding_lines
        .next()
        .expect("funding csv should include at least one data row");
    assert!(
        funding_row.contains("BTC") && funding_row.contains("0.0001"),
        "funding row should carry BTC rate from the mock: {funding_row}"
    );
}

async fn assert_active_history_requests(mock_server: &MockServer) {
    let mut candles = BTreeSet::new();
    let mut funding = BTreeSet::new();
    for request in mock_server.received_requests().await.unwrap() {
        let body = request.body_json::<Value>().unwrap();
        match body["type"].as_str() {
            Some("candleSnapshot") => {
                candles.insert(body["req"]["coin"].as_str().unwrap().to_owned());
            }
            Some("fundingHistory") => {
                funding.insert(body["coin"].as_str().unwrap().to_owned());
            }
            _ => {}
        }
    }

    let active = BTreeSet::from(["BTC", "xyz:NVDA", "io:NVDA"].map(String::from));
    assert_eq!(
        candles, active,
        "only active contracts should request candles"
    );
    assert_eq!(
        funding, active,
        "only active contracts should request funding"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn builder_history_persists_distinct_same_underlying_contracts() {
    let mock_server = MockServer::start().await;
    mount_native_meta(&mock_server).await;

    Mock::given(body_partial_json(json!({"type": "allPerpMetas"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([
            {"universe": []},
            {"universe": [{"name": "xyz:NVDA"}, {"name": "xyz:OLD", "isDelisted": true}]},
            {"universe": [{"name": "io:NVDA"}]}
        ])))
        .mount(&mock_server)
        .await;

    for (coin, price, rate) in [
        ("BTC", "41000", "0.0001"),
        ("xyz:NVDA", "101", "0.0002"),
        ("io:NVDA", "102", "0.0003"),
    ] {
        Mock::given(body_partial_json(
            json!({"type": "candleSnapshot", "req": {"coin": coin}}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
            "t": 1_700_000_000_000_u64,
            "T": 1_700_003_600_000_u64,
            "s": coin,
            "i": "1h",
            "o": price, "c": price, "h": price, "l": price,
            "v": "5", "n": 1
        }])))
        .mount(&mock_server)
        .await;

        Mock::given(body_partial_json(
            json!({"type": "fundingHistory", "coin": coin}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
            "coin": coin,
            "fundingRate": rate,
            "premium": "0.0",
            "time": 1_700_000_000_000_u64
        }])))
        .mount(&mock_server)
        .await;
    }

    let data_dir = TempDir::new().unwrap();
    let database_path = data_dir.path().join("moneymentum-test.db");
    let toml_str = format!(
        r#"
        port = 0
        data_dir = '{}'
        database_url = 'sqlite://{}?mode=rwc'
        hyperliquid_base_url = "{}"
        hyperliquid_testnet_base_url = "{}"
        log_level = "debug"
        max_concurrent_requests = 3
        max_retries = 2
        "#,
        data_dir.path().display(),
        database_path.display(),
        mock_server.uri(),
        mock_server.uri()
    );
    let config: Config = toml::from_str(&toml_str).unwrap();
    moneymentum::run_local_ingest(config).await.unwrap();

    assert_active_history_requests(&mock_server).await;

    for (file, key, metric, expected) in [
        ("ohlcv_1h.csv", "ticker", "close", ["101", "102"]),
        (
            "funding_rate1h.csv",
            "symbol",
            "funding_rate",
            ["0.0002", "0.0003"],
        ),
    ] {
        let csv = read_to_string(data_dir.path().join(file)).unwrap();
        let header = csv.lines().next().unwrap();
        let column = |name: &str| header.split(',').position(|field| field == name).unwrap();
        let symbol_column = column(key);
        let metric_column = column(metric);

        for (ticker, expected_value) in ["xyz-NVDA", "io-NVDA"].into_iter().zip(expected) {
            let observations = csv
                .lines()
                .skip(1)
                .filter(|row| row.split(',').nth(symbol_column) == Some(ticker))
                .map(|row| {
                    row.split(',')
                        .nth(metric_column)
                        .unwrap()
                        .parse::<Decimal>()
                        .unwrap()
                })
                .collect::<Vec<_>>();
            assert_eq!(
                observations,
                [expected_value.parse::<Decimal>().unwrap()],
                "{file}: {csv}"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn scheduled_ingestion_completes_and_candles_are_queryable() {
    let mock_server = MockServer::start().await;
    mount_successful_ingestion_mocks(&mock_server).await;

    let data_dir = TempDir::new().unwrap();
    let app = spawn_test_app(&mock_server, &data_dir).await;

    let completed = poll_for_status(&app, "Completed", 60, 200).await;
    if !completed {
        let body = ingestion_status_body(&app).await;
        if body.contains("Failed") {
            panic!("scheduled ingestion failed: {body}");
        }
        panic!("scheduled ingestion did not complete within timeout, last status: {body}");
    }

    let candles_response = app.get("/candles/1h").await;
    assert_eq!(candles_response.status(), StatusCode::OK);

    let body = candles_response.text().await.unwrap();
    let candles: Vec<serde_json::Value> = body
        .lines()
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_str(line).expect("each line should be valid JSON"))
        .collect();
    assert!(!candles.is_empty(), "candles should not be empty");

    let btc_candle = candles
        .iter()
        .find(|candle| candle.get("ticker").and_then(|s| s.as_str()) == Some("BTC"))
        .expect("should have a BTC candle");

    let open = btc_candle
        .get("open")
        .and_then(serde_json::Value::as_f64)
        .expect("should have open field");
    assert!(
        (open - 42000.0).abs() < 0.01,
        "open price should be 42000, got {open}"
    );
}

/// After a failed scheduled run, the next scheduler tick must surface `Running`
/// (or `Completed`) rather than leaving the latest status stuck on `Failed`.
#[tokio::test(flavor = "multi_thread")]
async fn status_advances_after_failed_scheduled_run() {
    let mock_server = MockServer::start().await;
    mount_failing_ingestion_mocks(&mock_server).await;

    let data_dir = TempDir::new().unwrap();
    let app = spawn_test_app_with_retries(&mock_server, &data_dir, 0).await;

    let failed = poll_for_status(&app, "Failed", 40, 100).await;
    assert!(
        failed,
        "first scheduled ingestion should fail, last status: {}",
        ingestion_status_body(&app).await
    );

    mock_server.reset().await;
    mount_successful_ingestion_mocks(&mock_server).await;

    let advanced = poll_for_status(&app, "Running", 60, 200).await
        || poll_for_status(&app, "Completed", 60, 200).await;

    assert!(
        advanced,
        "status should advance after a failed run, last status: {}",
        ingestion_status_body(&app).await
    );
}

/// A backend restart abandons any in-flight run so schedulers can enqueue again.
#[tokio::test(flavor = "multi_thread")]
async fn restart_abandons_running_ingestion_and_scheduler_recovers() {
    let mock_server = MockServer::start().await;
    mount_meta_mock(&mock_server).await;
    Mock::given(method("POST"))
        .and(path("/info"))
        .and(body_partial_json(json!({"type": "candleSnapshot"})))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!([{
                    "t": 1_700_000_000_000_u64,
                    "T": 1_700_003_600_000_u64,
                    "s": "BTC",
                    "i": "1h",
                    "o": "42000.0",
                    "c": "42500.0",
                    "h": "43000.0",
                    "l": "41500.0",
                    "v": "1000.0",
                    "n": 500
                }]))
                .set_delay(Duration::from_secs(30)),
        )
        .mount(&mock_server)
        .await;
    mount_funding_mock(&mock_server).await;

    let data_dir = TempDir::new().unwrap();
    let app = spawn_test_app(&mock_server, &data_dir).await;

    let running = poll_for_status(&app, "Running", 60, 200).await;
    assert!(running, "scheduler should enqueue a run");

    app.shutdown().await;
    tokio::time::sleep(Duration::from_millis(500)).await;

    mock_server.reset().await;
    mount_successful_ingestion_mocks(&mock_server).await;

    let restarted = spawn_test_app(&mock_server, &data_dir).await;
    let completed = poll_for_status(&restarted, "Completed", 60, 200).await;
    assert!(
        completed,
        "restarted backend should complete ingestion after abandoning the wedged run, last status: {}",
        ingestion_status_body(&restarted).await
    );
}

async fn mount_meta_mock_with_universe(server: &MockServer, universe: serde_json::Value) {
    mount_builder_mock(server).await;
    Mock::given(method("POST"))
        .and(path("/info"))
        .and(body_partial_json(json!({"type": "meta"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "universe": universe })))
        .mount(server)
        .await;
}

/// The frontend's `fetchHyperliquidMarkets` consumes this response verbatim:
/// ccxt-style tickers, camelCase leverage limits carrying the asset index that
/// routes orders, and a refresh timestamp.
#[tokio::test(flavor = "multi_thread")]
async fn hyperliquid_markets_serves_the_universe_in_ccxt_format() {
    let mock_server = MockServer::start().await;
    mount_meta_mock_with_universe(
        &mock_server,
        json!([
            {"name": "ETH", "szDecimals": 4, "maxLeverage": 25},
            {"name": "DELISTED", "szDecimals": 2, "maxLeverage": 3, "isDelisted": true},
            {"name": "BTC", "szDecimals": 8, "maxLeverage": 50},
            {"name": "BANANA", "szDecimals": 0, "maxLeverage": 5, "onlyIsolated": true}
        ]),
    )
    .await;

    let data_dir = TempDir::new().unwrap();
    let app = spawn_test_app(&mock_server, &data_dir).await;

    let response = app.get("/hyperliquid/markets?network=mainnet").await;
    assert_eq!(response.status(), StatusCode::OK);

    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(
        body["tickers"],
        json!(["BANANA/USDC:USDC", "BTC/USDC:USDC", "ETH/USDC:USDC"]),
        "tickers should be sorted ccxt symbols excluding delisted assets: {body}"
    );
    assert_eq!(
        body["leverageLimits"],
        json!([
            {
                "symbol": "BANANA/USDC:USDC",
                "maxLeverage": 5,
                "assetIndex": 3,
                "onlyIsolated": true
            },
            {
                "symbol": "BTC/USDC:USDC",
                "maxLeverage": 50,
                "assetIndex": 2,
                "onlyIsolated": false
            },
            {
                "symbol": "ETH/USDC:USDC",
                "maxLeverage": 25,
                "assetIndex": 0,
                "onlyIsolated": false
            }
        ]),
        "leverage limits should keep positional asset indexes and onlyIsolated: {body}"
    );
    assert!(
        body["refreshedAt"].is_string(),
        "refreshedAt should be a timestamp: {body}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn hyperliquid_markets_serves_the_testnet_universe() {
    let mainnet_server = MockServer::start().await;
    mount_meta_mock(&mainnet_server).await;

    let testnet_server = MockServer::start().await;
    mount_meta_mock_with_universe(
        &testnet_server,
        json!([{"name": "SOL", "szDecimals": 2, "maxLeverage": 20}]),
    )
    .await;

    let data_dir = TempDir::new().unwrap();
    let app = spawn_test_app_with_networks(&mainnet_server, &testnet_server, &data_dir, 2).await;

    let response = app.get("/hyperliquid/markets?network=testnet").await;
    assert_eq!(response.status(), StatusCode::OK);

    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(
        body["tickers"],
        json!(["SOL/USDC:USDC"]),
        "testnet query should serve the testnet universe: {body}"
    );
}
