//! Relay report: the relay VPS posts its SSH login attempts and WireGuard tunnel status here
//! every 5 minutes (relay/relay-report.py), with the shared key SPEAR_RELAY_REPORT_KEY. The
//! Security page shows the latest one; if none arrives for a while, the page says so (the relay
//! or the tunnel may be down). Kept in memory only: a restart waits for the next report.

use std::{
    env,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::{constant_time_eq, err, ApiError, AppState};

const MAX_REPORT: usize = 256 * 1024;

pub struct Relay {
    key: Option<String>,
    latest: Mutex<Option<(f64, Value)>>,
}

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

impl Relay {
    pub fn from_env() -> Self {
        let key = env::var("SPEAR_RELAY_REPORT_KEY")
            .ok()
            .filter(|k| k.trim().len() >= 16);
        Self {
            key,
            latest: Mutex::new(None),
        }
    }

    /// The latest report with when it arrived, for the Security page.
    pub async fn latest(&self) -> Value {
        if self.key.is_none() {
            return json!({ "enabled": false });
        }
        match &*self.latest.lock().await {
            Some((at, report)) => json!({ "enabled": true, "received": at, "report": report }),
            None => json!({ "enabled": true, "received": null }),
        }
    }
}

pub async fn receive(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let relay = &app.relay;
    let Some(key) = &relay.key else {
        return Err(err(StatusCode::NOT_FOUND, "relay reports are off"));
    };
    let given = headers
        .get("x-relay-key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !constant_time_eq(given.trim().as_bytes(), key.trim().as_bytes()) {
        return Err(err(StatusCode::UNAUTHORIZED, "wrong key"));
    }
    if body.len() > MAX_REPORT {
        return Err(err(StatusCode::PAYLOAD_TOO_LARGE, "report too large"));
    }
    let report: Value =
        serde_json::from_slice(&body).map_err(|_| err(StatusCode::BAD_REQUEST, "not JSON"))?;
    if !report.is_object() {
        return Err(err(StatusCode::BAD_REQUEST, "not a report"));
    }
    *relay.latest.lock().await = Some((now(), report));
    Ok(Json(json!({ "ok": true })))
}
