//! Who is calling: every Spear page (Games, Soundboard, GIF search) sends the user's Matrix
//! access token, and we ask our own homeserver who it belongs to.

use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use axum::http::{HeaderMap, Method, StatusCode};
use tokio::sync::Mutex;

use crate::{err, http, ApiError};

/// Re-check a token with the homeserver at most this often.
const SESSION_TTL: Duration = Duration::from_secs(300);

pub struct Auth {
    matrix_addr: String,
    host: String,
    /// Matrix user ids allowed to moderate (e.g. delete anyone's sound). From SPEAR_ADMINS.
    admins: Vec<String>,
    /// access token -> (user id, checked at). Saves a whoami round trip per request.
    sessions: Mutex<HashMap<String, (String, Instant)>>,
}

impl Auth {
    pub fn new(matrix_addr: String, host: String, admins: &str) -> Self {
        let admins = admins
            .split([',', ' '])
            .map(str::trim)
            .filter(|s| s.starts_with('@'))
            .map(String::from)
            .collect();
        Self {
            matrix_addr,
            host,
            admins,
            sessions: Mutex::new(HashMap::new()),
        }
    }

    /// The Matrix ids in SPEAR_ADMINS.
    pub fn admins(&self) -> &[String] {
        &self.admins
    }

    pub fn is_admin(&self, user: &str) -> bool {
        self.admins.iter().any(|a| a == user)
    }

    /// Only signed-in users of our own homeserver get in. Returns their Matrix user id.
    pub async fn authorize(&self, headers: &HeaderMap) -> Result<String, ApiError> {
        let token = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .filter(|t| !t.is_empty() && t.len() < 512)
            .ok_or_else(|| err(StatusCode::UNAUTHORIZED, "sign in first"))?
            .to_string();

        if let Some((user, at)) = self.sessions.lock().await.get(&token) {
            if at.elapsed() < SESSION_TTL {
                return Ok(user.clone());
            }
        }

        let auth = format!("Bearer {token}");
        let res = http::local(
            &self.matrix_addr,
            Method::GET,
            "/_matrix/client/v3/account/whoami",
            &[("authorization", &auth)],
        )
        .await
        .map_err(|e| {
            err(
                StatusCode::BAD_GATEWAY,
                &format!("chat server unreachable: {e}"),
            )
        })?;
        if !res.ok() {
            return Err(err(
                StatusCode::UNAUTHORIZED,
                "session expired; sign in again",
            ));
        }
        let user = res.json()["user_id"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        if !user.ends_with(&format!(":{}", self.host)) {
            return Err(err(
                StatusCode::FORBIDDEN,
                "only accounts on this server can use this",
            ));
        }

        let mut sessions = self.sessions.lock().await;
        sessions.retain(|_, (_, at)| at.elapsed() < SESSION_TTL);
        sessions.insert(token, (user.clone(), Instant::now()));
        Ok(user)
    }
}
