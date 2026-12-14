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
    Catalog,
}

const PEAR: &str = "https://pro-gateway.pearprotocol.io";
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
    let baskets = format!("{PEAR}/baskets/saved");
    let request = match action {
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
                    ("redirect_uri", &callback),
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
            "../migrations/20260618073808_wallet_sleeves.sql"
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
