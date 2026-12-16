use crate::AppState;
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use chrono::Utc;
use ethers_core::{
    types::{Address, Signature},
    utils::to_checksum,
};
use reqwest::{Client, redirect::Policy};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{SqlitePool, query, query_scalar};
use std::{sync::Arc, time::Duration};
use url::{Url, form_urlencoded};
use uuid::Uuid;

type Reply = Result<Json<Value>, StatusCode>;
const BAD: StatusCode = StatusCode::BAD_REQUEST;
const DENIED: StatusCode = StatusCode::UNAUTHORIZED;
const INTERNAL: StatusCode = StatusCode::INTERNAL_SERVER_ERROR;
const UPSTREAM: StatusCode = StatusCode::BAD_GATEWAY;

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/challenge", post(challenge))
        .route("/login", post(login))
        .route("/sync", post(sync))
        .route("/pear", post(pear))
}
#[derive(Deserialize)]
struct SignIn {
    address: Address,
    chain: u64,
}
#[derive(Deserialize)]
struct Proof {
    message: String,
    signature: String,
}
#[derive(Deserialize)]
struct Update {
    revision: i64,
    book: Value,
}

fn digest(input: &str) -> String {
    format!("{:x}", Sha256::digest(input.as_bytes()))
}
fn origin(headers: &HeaderMap) -> Result<&str, StatusCode> {
    let raw = headers
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .ok_or(DENIED)?;
    let url = Url::parse(raw).map_err(|_| DENIED)?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1")) && url.scheme() == "http";
    let expected = std::env::var("MONEYMENTUM_ORIGIN").ok();
    if !(local || (url.scheme() == "https" && expected.as_deref() == Some(raw)))
        || url.origin().ascii_serialization() != raw
    {
        return Err(DENIED);
    }
    Ok(raw)
}
async fn challenge(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<SignIn>,
) -> Reply {
    let url = origin(&headers)?;
    let host = url.split_once("://").ok_or(BAD)?.1;
    let address = to_checksum(&request.address, None);
    let chain = request.chain;
    let nonce = Uuid::new_v4().simple();
    let now = Utc::now().to_rfc3339();
    let message = format!(
        "{host} wants you to sign in with your Ethereum account:\n{address}\n\nManage Moneymentum sleeve drafts. This does not authorize trades.\n\nURI: {url}/portfolio\nVersion: 1\nChain ID: {chain}\nNonce: {nonce}\nIssued At: {now}"
    );
    let pool = &state.database_pool;
    query("DELETE FROM sleeve_auth WHERE expires<=unixepoch()")
        .execute(pool)
        .await
        .map_err(|_| INTERNAL)?;
    query("INSERT INTO sleeve_auth VALUES(?,?,?,unixepoch()+300)")
        .bind(digest(&message))
        .bind(address)
        .bind(url)
        .execute(pool)
        .await
        .map_err(|_| INTERNAL)?;
    Ok(Json(json!({"message":message})))
}
async fn login(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(proof): Json<Proof>,
) -> Reply {
    let url = origin(&headers)?;
    let wallet = to_checksum(
        &proof
            .signature
            .parse::<Signature>()
            .map_err(|_| DENIED)?
            .recover(proof.message.as_bytes())
            .map_err(|_| DENIED)?,
        None,
    );
    let pool = &state.database_pool;
    let used = query(
        "DELETE FROM sleeve_auth WHERE digest=? AND wallet=?
 AND challenge=? AND expires>unixepoch()",
    )
    .bind(digest(&proof.message))
    .bind(&wallet)
    .bind(url)
    .execute(pool)
    .await
    .map_err(|_| INTERNAL)?;
    if used.rows_affected() != 1 {
        return Err(DENIED);
    }
    let token = Uuid::new_v4().to_string();
    query("INSERT INTO sleeve_auth VALUES(?,?,NULL,unixepoch()+3600)")
        .bind(digest(&token))
        .bind(&wallet)
        .execute(pool)
        .await
        .map_err(|_| INTERNAL)?;
    Ok(Json(json!({"token":token,"wallet":wallet})))
}
async fn owner(pool: &SqlitePool, headers: &HeaderMap) -> Result<String, StatusCode> {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or(DENIED)?;
    query_scalar(
        "SELECT wallet FROM sleeve_auth WHERE digest=?
 AND challenge IS NULL AND expires>unixepoch()",
    )
    .bind(digest(token))
    .fetch_optional(pool)
    .await
    .map_err(|_| INTERNAL)?
    .ok_or(DENIED)
}
async fn save(pool: &SqlitePool, wallet: &str, update: &Update) -> Result<(), StatusCode> {
    if !update.book.get("sleeves").is_some_and(Value::is_array)
        || !update.book.get("gross").is_some_and(Value::is_number)
    {
        return Err(BAD);
    }
    let result = query(
        "INSERT INTO sleeve_books(wallet,revision,book)
 SELECT ?,?+1,? WHERE ?=(
 SELECT coalesce(max(revision),0) FROM sleeve_books WHERE wallet=?)",
    )
    .bind(wallet)
    .bind(update.revision)
    .bind(update.book.to_string())
    .bind(update.revision)
    .bind(wallet)
    .execute(pool)
    .await
    .map_err(|_| INTERNAL)?;
    if result.rows_affected() == 0 {
        return Err(StatusCode::CONFLICT);
    }
    Ok(())
}
async fn sync(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(update): Json<Option<Update>>,
) -> Reply {
    let pool = &state.database_pool;
    let wallet = owner(pool, &headers).await?;
    if let Some(draft) = update {
        save(pool, &wallet, &draft).await?;
        return Ok(Json(
            json!({"revision":draft.revision+1,"book":draft.book,"wallet":wallet}),
        ));
    }
    let row: Option<(i64, String)> = sqlx::query_as(
        "SELECT revision,book FROM sleeve_books WHERE wallet=? ORDER BY revision DESC LIMIT 1",
    )
    .bind(&wallet)
    .fetch_optional(pool)
    .await
    .map_err(|_| INTERNAL)?;
    let (revision, book) = row.unwrap_or_else(|| (0, "null".into()));
    let data: Value = serde_json::from_str(&book).map_err(|_| INTERNAL)?;
    Ok(Json(
        json!({"revision":revision,"book":data,"wallet":wallet}),
    ))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Pear {
    Register,
    Exchange {
        code: String,
        verifier: String,
        client: String,
    },
    Accounts {
        access: String,
    },
    List {
        access: String,
        account: String,
    },
    Save {
        access: String,
        account: String,
        basket: Value,
    },
    Positions {
        access: String,
        account: Uuid,
        cursor: Option<String>,
    },
    Execution {
        access: String,
        account: Uuid,
        id: Uuid,
    },
    Chase {
        access: String,
        account: Uuid,
        position: Option<Uuid>,
        close: bool,
        order: Chase,
    },
    Detail {
        access: String,
        account: Uuid,
        id: Uuid,
    },
    Automate {
        access: String,
        account: Uuid,
        position: Uuid,
        config: Option<Uuid>,
        drift: String,
    },
    Catalog,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Chase {
    #[serde(rename = "type")]
    kind: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    legs: Vec<ChaseLeg>,
    deadline_sec: u16,
    on_deadline: String,
    reprice_threshold_bps: u8,
    reprice_cooldown_sec: u8,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct ChaseLeg {
    symbol: String,
    side: String,
    mode: String,
    amount: String,
}
impl Chase {
    fn valid(&self, adjust: bool) -> bool {
        let mut symbols = std::collections::HashSet::new();
        self.kind == "CHASE_LIMIT"
            && (10..=3600).contains(&self.deadline_sec)
            && matches!(self.on_deadline.as_str(), "CANCEL" | "CROSS")
            && (1..=100).contains(&self.reprice_threshold_bps)
            && (2..=60).contains(&self.reprice_cooldown_sec)
            && self.legs.len() <= 20
            && (adjust || !self.legs.is_empty())
            && self.legs.iter().all(|leg| {
                leg.mode == if adjust { "QUANTITY" } else { "USD" }
                    && matches!(leg.side.as_str(), "BUY" | "SELL")
                    && (1..=64).contains(&leg.symbol.len())
                    && !leg.symbol.contains(char::is_whitespace)
                    && symbols.insert(&leg.symbol)
                    && leg
                        .amount
                        .parse::<rust_decimal::Decimal>()
                        .is_ok_and(|amount| {
                            if adjust {
                                amount > rust_decimal::Decimal::ZERO
                            } else {
                                amount >= rust_decimal::Decimal::TEN && amount.scale() <= 2
                            }
                        })
            })
    }
}

#[cfg(test)]
mod chase_tests {
    #[test]
    fn existing_baskets_allow_only_proportional_changes_or_close() {
        let mut order: super::Chase = serde_json::from_value(serde_json::json!({
            "type":"CHASE_LIMIT","deadlineSec":60,"onDeadline":"CANCEL",
            "repriceThresholdBps":2,"repriceCooldownSec":2,
            "legs":[{"symbol":"BTC","mode":"QUANTITY","side":"SELL","amount":"0.5"},
            {"symbol":"ETH","mode":"QUANTITY","side":"BUY","amount":"2"}]
        }))
        .unwrap();
        let detail = serde_json::json!({
            "status": "OPEN",
            "position": {
                "id": "position1",
                "origin": "PEAR",
                "activeExecution": null,
                "exposure": {"BTC": "+1", "ETH": "-4"}
            },
            "autoRebalance": []
        });
        assert!(order.valid(true) && order.matches_position(&detail));
        let busy = serde_json::json!({
            "status": "OPEN",
            "position": {
                "id": "position1",
                "origin": "PEAR",
                "activeExecution": {"id": "exec1"},
                "exposure": {"BTC": "+1", "ETH": "-4"}
            },
            "autoRebalance": []
        });
        assert!(!order.matches_position(&busy));
        order.legs[1].amount = "3".into();
        assert!(!order.matches_position(&detail));
        order.legs.pop();
        assert!(!order.matches_position(&detail));
        order.legs.clear();
        assert!(order.valid(true) && order.matches_position(&detail));
        assert!(!order.valid(false));
    }

    #[test]
    fn chase_limits_are_checked_before_forwarding() {
        let mut order: super::Chase = serde_json::from_value(serde_json::json!({
            "type":"CHASE_LIMIT","deadlineSec":60,"onDeadline":"CANCEL",
            "repriceThresholdBps":2,"repriceCooldownSec":2,
            "legs":[{"symbol":"BTC","mode":"USD","side":"BUY","amount":"10.00"}]
        }))
        .unwrap();
        assert!(order.valid(false));
        order.legs[0].amount = "9.99".into();
        assert!(!order.valid(false));
        order.legs[0].amount = "15".into();
        order.deadline_sec = 1;
        assert!(!order.valid(false));
    }

    #[test]
    fn minimum_drift_pct_accepts_only_fractional_unit_bounds() {
        assert!(super::is_valid_drift_fraction("0.0500"));
        assert!(super::is_valid_drift_fraction("1.0000"));
        assert!(!super::is_valid_drift_fraction("0"));
        assert!(!super::is_valid_drift_fraction("-0.01"));
        assert!(!super::is_valid_drift_fraction("5"));
        assert!(!super::is_valid_drift_fraction("1.0001"));
    }
}
const PEAR: &str = "https://pro-gateway.pearprotocol.io";

/// Pear's `minimumDriftPct` parameter uses fractional units in `(0, 1]` (e.g. `0.05` = 5%).
fn is_valid_drift_fraction(drift: &str) -> bool {
    drift.parse::<f64>().is_ok_and(|n| n > 0. && n <= 1.)
}

impl Chase {
    fn path(&self, position: Option<Uuid>) -> String {
        match position {
            None => "open".into(),
            Some(id) if self.legs.is_empty() => format!("{id}/close"),
            Some(id) => format!("{id}/adjust"),
        }
    }
    fn matches_position(&self, detail: &Value) -> bool {
        let p = &detail["position"];
        if detail["status"] != "OPEN" || p["origin"] != "PEAR" || !p["activeExecution"].is_null() {
            return false;
        }
        if self.legs.is_empty() {
            return true;
        }
        let Some(exposure) = p["exposure"].as_object() else {
            return false;
        };
        if exposure.len() != self.legs.len() {
            return false;
        }
        let mut ratio = None::<f64>;
        self.legs.iter().all(|l| {
            let Some(q) = exposure
                .get(&l.symbol)
                .and_then(Value::as_str)
                .and_then(|v| v.parse::<f64>().ok())
            else {
                return false;
            };
            let Ok(n) = l.amount.parse::<f64>() else {
                return false;
            };
            let r = if l.side == "BUY" { n / q } else { -n / q };
            r.is_finite()
                && r > -1.
                && r != 0.
                && (r - *ratio.get_or_insert(r)).abs() <= 0.001 * r.abs()
        })
    }
}
async fn trade_request(
    client: &Client,
    action: Pear,
) -> Result<reqwest::RequestBuilder, StatusCode> {
    Ok(match action {
        Pear::Detail {
            access,
            account,
            id,
        } => client
            .get(format!("{PEAR}/positions/{id}"))
            .bearer_auth(access)
            .header("x-trade-account-id", account.to_string()),
        Pear::Automate {
            access,
            account,
            position,
            config,
            drift,
        } => {
            if !is_valid_drift_fraction(&drift) {
                return Err(BAD);
            }
            let initial = json!({"weightSource":"INITIAL_WEIGHT","positionId":position,"minimumDriftPct":drift});
            let update = json!({"status":"ACTIVE","minimumDriftPct":drift});
            let request = config.map_or_else(
                || client.post(format!("{PEAR}/rebalance/auto")).json(&initial),
                |id| {
                    client
                        .patch(format!("{PEAR}/rebalance/auto/{id}"))
                        .json(&update)
                },
            );
            request
                .bearer_auth(access)
                .header("x-trade-account-id", account.to_string())
        }
        Pear::Positions {
            access,
            account,
            cursor,
        } => client
            .get({
                let mut url =
                    Url::parse(&format!("{PEAR}/positions/open")).map_err(|_| INTERNAL)?;
                if let Some(value) = cursor {
                    url.query_pairs_mut().append_pair("cursor", &value);
                }
                url
            })
            .bearer_auth(access)
            .header("x-trade-account-id", account.to_string()),
        Pear::Execution {
            access,
            account,
            id,
        } => client
            .get(format!("{PEAR}/executions/{id}"))
            .bearer_auth(access)
            .header("x-trade-account-id", account.to_string()),
        Pear::Chase {
            access,
            account,
            position,
            close,
            order,
        } => {
            if close != order.legs.is_empty() || !order.valid(position.is_some()) {
                return Err(BAD);
            }
            if let Some(id) = position {
                let detail = client
                    .get(format!("{PEAR}/positions/{id}"))
                    .bearer_auth(&access)
                    .header("x-trade-account-id", account.to_string())
                    .send()
                    .await
                    .map_err(|_| UPSTREAM)?
                    .error_for_status()
                    .map_err(|_| UPSTREAM)?
                    .json::<Value>()
                    .await
                    .map_err(|_| UPSTREAM)?;
                if !order.matches_position(&detail) {
                    return Err(StatusCode::CONFLICT);
                }
            }
            let path = order.path(position);
            client
                .post(format!("{PEAR}/trade/{path}"))
                .bearer_auth(access)
                .header("x-trade-account-id", account.to_string())
                .json(&order)
        }
        _ => return Err(BAD),
    })
}
async fn pear_request(
    client: &Client,
    action: Pear,
    callback: &str,
) -> Result<reqwest::RequestBuilder, StatusCode> {
    let baskets = format!("{PEAR}/baskets/saved");
    let request = match action {
        other @ (Pear::Positions { .. }
        | Pear::Execution { .. }
        | Pear::Chase { .. }
        | Pear::Detail { .. }
        | Pear::Automate { .. }) => return trade_request(client, other).await,
        Pear::Register => client.post(format!("{PEAR}/register")).json(&json!({
            "redirect_uris": [callback],
            "client_name": "Moneymentum",
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code"],
            "response_types": ["code"]
        })),
        Pear::Exchange {
            code,
            verifier,
            client: id,
        } => {
            let body = form_urlencoded::Serializer::new(String::new())
                .extend_pairs([
                    ("grant_type", "authorization_code"),
                    ("client_id", &id),
                    ("redirect_uri", callback),
                    ("code", &code),
                    ("code_verifier", &verifier),
                ])
                .finish();
            client
                .post(format!("{PEAR}/token"))
                .header("content-type", "application/x-www-form-urlencoded")
                .body(body)
        }
        Pear::Accounts { access } => client
            .get(format!("{PEAR}/trade-accounts"))
            .bearer_auth(access),
        Pear::Catalog => client.get(format!("{PEAR}/instruments?connector=hyperliquid")),
        Pear::List { access, account } => client
            .get(baskets)
            .bearer_auth(access)
            .header("x-trade-account-id", account),
        Pear::Save {
            access,
            account,
            basket,
        } => client
            .post(baskets)
            .bearer_auth(access)
            .header("x-trade-account-id", account)
            .json(&basket),
    };
    Ok(request)
}
async fn pear(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(action): Json<Pear>,
) -> Reply {
    owner(&state.database_pool, &headers).await?;
    let callback = format!("{}/portfolio", origin(&headers)?);
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(Policy::none())
        .build()
        .map_err(|_| INTERNAL)?;
    let request = pear_request(&client, action, &callback).await?;
    let response = request.send().await.map_err(|_| UPSTREAM)?;
    if !response.status().is_success() {
        return Err(if response.status().is_client_error() {
            response.status()
        } else {
            UPSTREAM
        });
    }
    let body: Value = response.json().await.map_err(|_| UPSTREAM)?;
    Ok(Json(body))
}
#[cfg(test)]
mod tests {
    use super::{Update, save};
    use axum::http::StatusCode;
    use serde_json::json;
    use sqlx::SqlitePool;
    use tracing_test::traced_test;

    #[tokio::test]
    #[traced_test]
    async fn revisions_are_wallet_scoped_and_reject_stale_writes() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(include_str!(
            "../migrations/20261214023042_wallet_sleeves.sql"
        ))
        .execute(&pool)
        .await
        .unwrap();
        let draft = || Update {
            revision: 0,
            book: json!({"gross":916,"sleeves":[]}),
        };
        save(&pool, "a", &draft()).await.unwrap();
        save(&pool, "b", &draft()).await.unwrap();
        assert_eq!(save(&pool, "a", &draft()).await, Err(StatusCode::CONFLICT));
    }
}
