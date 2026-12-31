//! Login guard: Caddy sends password logins (POST /_matrix/client/*/login) here; we pass them to
//! continuwuity and add what it lacks:
//!
//!  * The same answer for an unknown username and a wrong password. continuwuity says
//!    "This account does not exist" (404) for unknown names, which let bots list accounts.
//!  * A per-account slowdown. After FREE_TRIES wrong passwords for one username (from anywhere,
//!    so a botnet spreading guesses over many IPs is slowed too), further attempts are refused
//!    for a while without being checked: 1 min, doubling with each miss, at most MAX_LOCK. A
//!    correct login clears it. Caddy's per-IP limit (10 per 5 min) still applies on top.
//!
//! Someone who knows a friend's username can keep that account locked by guessing wrong; the
//! friend then waits out the lock (at most MAX_LOCK), and the attempts show in the logs:
//! `docker compose logs api | grep login:`.

use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use axum::{
    body::{Body, Bytes},
    extract::{OriginalUri, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::Response,
};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::Mutex;

use crate::AppState;

const FREE_TRIES: u32 = 5;
const FIRST_LOCK: Duration = Duration::from_secs(60);
const MAX_LOCK: Duration = Duration::from_secs(30 * 60);
/// A username's count of misses is forgotten after this long without a new miss.
const FORGET_AFTER: Duration = Duration::from_secs(60 * 60);
const MAX_TRACKED: usize = 10_000;
const MAX_BODY: usize = 64 * 1024;

#[derive(Clone, Copy)]
struct Entry {
    misses: u32,
    last_miss: Instant,
    locked_until: Option<Instant>,
}

pub struct LoginGuard {
    matrix_addr: String,
    client: reqwest::Client,
    entries: Mutex<HashMap<String, Entry>>,
    /// Wrong-password counts per username since spear-api started (for the Security page).
    tried: Mutex<HashMap<String, u64>>,
}

/// The account a login body is for, normalised so "Alice", "@alice" and "@alice:server" are one key.
/// None for logins that aren't by password (tokens, app services): those pass through untouched.
fn account_key(body: &Value) -> Option<String> {
    if body.get("type").and_then(Value::as_str) != Some("m.login.password") {
        return None;
    }
    let id = body.get("identifier");
    let user = match id.and_then(|i| i.get("type")).and_then(Value::as_str) {
        Some("m.id.user") => id.and_then(|i| i.get("user")).and_then(Value::as_str),
        Some("m.id.thirdparty") => {
            let addr = id.and_then(|i| i.get("address")).and_then(Value::as_str)?;
            return Some(format!("3pid:{}", addr.trim().to_lowercase()));
        }
        Some(_) => return Some("unknown-identifier".into()),
        None => body.get("user").and_then(Value::as_str), // legacy top-level "user"
    }?;
    let user = user.trim().trim_start_matches('@');
    let local = user.split(':').next().unwrap_or(user);
    Some(local.to_lowercase())
}

/// How long the account stays locked after its `misses`-th miss (None = not locked yet).
fn lock_for(misses: u32) -> Option<Duration> {
    if misses < FREE_TRIES {
        return None;
    }
    let doublings = (misses - FREE_TRIES).min(10);
    Some((FIRST_LOCK * 2u32.pow(doublings)).min(MAX_LOCK))
}

fn matrix_error(
    status: StatusCode,
    errcode: &str,
    error: &str,
    extra: Option<(&str, Value)>,
) -> Response {
    let mut body = json!({ "errcode": errcode, "error": error });
    if let Some((k, v)) = extra {
        body[k] = v;
    }
    let mut res = Response::new(Body::from(body.to_string()));
    *res.status_mut() = status;
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    res
}

fn invalid_login() -> Response {
    matrix_error(
        StatusCode::FORBIDDEN,
        "M_FORBIDDEN",
        "Invalid username or password.",
        None,
    )
}

impl LoginGuard {
    pub fn new(matrix_addr: String) -> Self {
        Self {
            matrix_addr,
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(30))
                .build()
                .expect("HTTP client"),
            entries: Mutex::new(HashMap::new()),
            tried: Mutex::new(HashMap::new()),
        }
    }

    /// Remaining lock time for this account, if it's locked right now.
    async fn locked(&self, key: &str) -> Option<Duration> {
        let now = Instant::now();
        let entries = self.entries.lock().await;
        let until = entries.get(key)?.locked_until?;
        (until > now).then(|| until - now)
    }

    async fn record_miss(&self, key: &str, ip: &str) {
        {
            let mut tried = self.tried.lock().await;
            if tried.len() < MAX_TRACKED || tried.contains_key(key) {
                *tried.entry(key.to_string()).or_default() += 1;
            }
        }
        let now = Instant::now();
        let mut entries = self.entries.lock().await;
        if entries.len() >= MAX_TRACKED {
            entries.retain(|_, e| now.duration_since(e.last_miss) < FORGET_AFTER);
        }
        let e = entries.entry(key.to_string()).or_insert(Entry {
            misses: 0,
            last_miss: now,
            locked_until: None,
        });
        if now.duration_since(e.last_miss) >= FORGET_AFTER {
            e.misses = 0;
        }
        e.misses += 1;
        e.last_miss = now;
        e.locked_until = lock_for(e.misses).map(|d| now + d);
        if let Some(d) = lock_for(e.misses) {
            println!(
                "login: {key} locked for {} s after {} wrong passwords (last from {ip})",
                d.as_secs(),
                e.misses
            );
        }
    }

    async fn clear(&self, key: &str) {
        self.entries.lock().await.remove(key);
    }

    /// For the Security page: accounts locked right now, and the usernames with the most wrong
    /// passwords since spear-api started.
    pub async fn snapshot(&self) -> (Vec<Value>, Vec<Value>) {
        let now = Instant::now();
        let mut locked: Vec<Value> = self
            .entries
            .lock()
            .await
            .iter()
            .filter_map(|(k, e)| {
                let until = e.locked_until.filter(|u| *u > now)?;
                Some(json!({ "username": k, "misses": e.misses, "seconds_left": (until - now).as_secs() }))
            })
            .collect();
        locked.sort_by_key(|v| std::cmp::Reverse(v["misses"].as_u64().unwrap_or(0)));
        let mut tried: Vec<(String, u64)> = self
            .tried
            .lock()
            .await
            .iter()
            .map(|(k, n)| (k.clone(), *n))
            .collect();
        tried.sort_by_key(|a| std::cmp::Reverse(a.1));
        tried.truncate(30);
        (
            locked,
            tried
                .into_iter()
                .map(|(u, n)| json!({ "username": u, "misses": n }))
                .collect(),
        )
    }
}

pub async fn login(
    State(app): State<Arc<AppState>>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let guard = &app.login;
    if body.len() > MAX_BODY {
        return matrix_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "M_TOO_LARGE",
            "Request too large.",
            None,
        );
    }
    let parsed: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let key = account_key(&parsed);
    let ip = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .unwrap_or("?")
        .trim()
        .to_string();

    if let Some(k) = &key {
        if let Some(left) = guard.locked(k).await {
            let mins = left.as_secs().div_ceil(60);
            return matrix_error(
                StatusCode::TOO_MANY_REQUESTS,
                "M_LIMIT_EXCEEDED",
                &format!(
                    "Too many wrong passwords for this account. Try again in {mins} minute(s)."
                ),
                Some(("retry_after_ms", json!(left.as_millis() as u64))),
            );
        }
    }

    // Pass it on to continuwuity, keeping the visitor's address for its own logs.
    let path = uri
        .path_and_query()
        .map(|p| p.as_str())
        .unwrap_or("/_matrix/client/v3/login");
    let mut req = guard
        .client
        .post(format!("http://{}{}", guard.matrix_addr, path))
        .header(header::CONTENT_TYPE, "application/json")
        .body(body);
    for name in ["x-forwarded-for", "user-agent"] {
        if let Some(v) = headers.get(name) {
            req = req.header(name, v);
        }
    }
    let res = match req.send().await {
        Ok(r) => r,
        Err(_) => {
            return matrix_error(
                StatusCode::BAD_GATEWAY,
                "M_UNKNOWN",
                "The chat server didn't answer.",
                None,
            )
        }
    };
    let status = res.status();

    if let Some(k) = &key {
        if status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND {
            guard.record_miss(k, &ip).await;
            return invalid_login();
        }
        if status.is_success() {
            guard.clear(k).await;
        }
    }

    forward(
        status,
        res.headers().get(header::CONTENT_TYPE).cloned(),
        res.bytes().await,
    )
}

/// The chat server's answer for the app. An answer that broke off must not look like a sign-in that
/// worked.
fn forward<E>(
    status: StatusCode,
    content_type: Option<HeaderValue>,
    body: Result<Bytes, E>,
) -> Response {
    let bytes = match body {
        Ok(bytes) => bytes,
        Err(_) => {
            return matrix_error(
                StatusCode::BAD_GATEWAY,
                "M_UNKNOWN",
                "The chat server didn't answer.",
                None,
            )
        }
    };
    let mut out = Response::new(Body::from(bytes));
    *out.status_mut() = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if let Some(ct) = content_type.and_then(|v| HeaderValue::from_bytes(v.as_bytes()).ok()) {
        out.headers_mut().insert(header::CONTENT_TYPE, ct);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_normalised() {
        let k = |v: Value| account_key(&v);
        let pw = |user: &str| json!({"type": "m.login.password", "identifier": {"type": "m.id.user", "user": user}});
        assert_eq!(k(pw("Alice")), Some("alice".into()));
        assert_eq!(k(pw("@alice:spear.example")), Some("alice".into()));
        assert_eq!(k(pw(" alice ")), Some("alice".into()));
        assert_eq!(
            k(json!({"type": "m.login.password", "user": "Legacy"})),
            Some("legacy".into())
        );
        assert_eq!(k(json!({"type": "m.login.token", "token": "x"})), None);
    }

    #[test]
    fn lock_grows_and_caps() {
        assert_eq!(lock_for(4), None);
        assert_eq!(lock_for(5), Some(Duration::from_secs(60)));
        assert_eq!(lock_for(6), Some(Duration::from_secs(120)));
        assert_eq!(lock_for(9), Some(Duration::from_secs(960)));
        assert_eq!(lock_for(10), Some(MAX_LOCK));
        assert_eq!(lock_for(500), Some(MAX_LOCK));
    }
}

#[cfg(test)]
mod more_tests {
    use super::*;

    #[test]
    fn account_key_accepts_identifier_object_and_normalizes_case() {
        let body = json!({
            "type": "m.login.password",
            "identifier": { "type": "m.id.user", "user": "@MiXeD:server.example" }
        });
        assert_eq!(account_key(&body), Some("mixed".into()));
    }

    #[test]
    fn account_key_returns_none_for_missing_user() {
        assert_eq!(account_key(&json!({ "type": "m.login.password" })), None);
        assert_eq!(account_key(&json!({})), None);
    }

    #[test]
    fn invalid_login_uses_forbidden_status() {
        assert_eq!(invalid_login().status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn forward_read_failure_returns_matrix_error_for_success_and_failure_status() {
        for status in [StatusCode::OK, StatusCode::INTERNAL_SERVER_ERROR] {
            let response = forward(status, None, Err::<Bytes, _>("read failed"));
            assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
            let body = axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap();
            let value: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(value["errcode"], "M_UNKNOWN");
        }
    }

    #[tokio::test]
    async fn forward_keeps_status_content_type_and_json_body() {
        let bytes = Bytes::from_static(br#"{"ok":true}"#);
        let response = forward(
            StatusCode::CREATED,
            Some(HeaderValue::from_static("application/json")),
            Ok::<Bytes, ()>(bytes.clone()),
        );
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/json"
        );
        assert_eq!(
            axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap(),
            bytes
        );
    }

    #[tokio::test]
    async fn forward_keeps_a_read_empty_body() {
        let response = forward(StatusCode::OK, None, Ok::<Bytes, ()>(Bytes::new()));
        assert_eq!(response.status(), StatusCode::OK);
        assert!(axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap()
            .is_empty());
    }
}
