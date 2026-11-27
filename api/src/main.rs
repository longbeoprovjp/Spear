//! spear-api: issues LiveKit access tokens to people who know the invite code.
//!
//! Also runs the backends for the Games page (games.rs), the soundboard (sounds.rs) and GIF
//! search (gifs.rs), the link-safety check (links.rs) and the Bots page (bots.rs, steam.rs). Callers are identified by their Matrix access token (auth.rs).

mod auth;
mod bots;
mod games;
mod gifs;
mod http;
mod links;
mod sounds;
mod steam;

use std::{
    env,
    net::SocketAddr,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::{DefaultBodyLimit, State},
    http::StatusCode,
    routing::{get, patch, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;

/// How long a token stays valid for joining. LiveKit refreshes it while connected.
const TOKEN_TTL_SECS: u64 = 6 * 60 * 60;

struct Config {
    api_key: String,
    api_secret: String,
    invite: String,
}

pub struct AppState {
    cfg: Config,
    auth: auth::Auth,
    games: games::Games,
    sounds: sounds::Sounds,
    gifs: gifs::Gifs,
    links: Arc<links::Links>,
    bots: Arc<bots::Bots>,
}

#[derive(Deserialize)]
struct TokenRequest {
    name: String,
    room: String,
    invite: String,
}

pub type ApiError = (StatusCode, Json<Value>);

pub fn err(code: StatusCode, msg: &str) -> ApiError {
    (code, Json(json!({ "error": msg })))
}

fn required_env(key: &str) -> String {
    match env::var(key) {
        Ok(v) if !v.trim().is_empty() => v,
        _ => {
            eprintln!("missing required environment variable {key}");
            std::process::exit(1);
        }
    }
}

/// Compare without leaking how many leading bytes matched.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn sign_hs256(claims: &Value, secret: &str) -> String {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
    let payload = URL_SAFE_NO_PAD.encode(claims.to_string());
    let signing_input = format!("{header}.{payload}");
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(signing_input.as_bytes());
    let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    format!("{signing_input}.{sig}")
}

async fn health() -> &'static str {
    "ok"
}

async fn token(
    State(app): State<Arc<AppState>>,
    Json(req): Json<TokenRequest>,
) -> Result<Json<Value>, ApiError> {
    let cfg = &app.cfg;
    if !constant_time_eq(req.invite.as_bytes(), cfg.invite.as_bytes()) {
        return Err(err(StatusCode::UNAUTHORIZED, "wrong invite code"));
    }

    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > 32 {
        return Err(err(StatusCode::BAD_REQUEST, "name must be 1-32 characters"));
    }

    let room = req.room.trim();
    let room_ok = !room.is_empty()
        && room.len() <= 64
        && room.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !room_ok {
        return Err(err(StatusCode::BAD_REQUEST, "room must be 1-64 of a-z, 0-9, - or _"));
    }

    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    // A short suffix keeps identities unique, so the same name in two tabs doesn't kick the first one.
    let identity = format!("{name}#{:04x}", now.subsec_nanos() & 0xffff);
    let secs = now.as_secs();

    let claims = json!({
        "iss": cfg.api_key,
        "sub": identity,
        "name": name,
        "nbf": secs.saturating_sub(10),
        "exp": secs + TOKEN_TTL_SECS,
        "video": {
            "room": room,
            "roomJoin": true,
            "canPublish": true,
            "canSubscribe": true,
            "canPublishData": true
        }
    });

    Ok(Json(json!({
        "token": sign_hs256(&claims, &cfg.api_secret),
        "identity": identity
    })))
}

#[tokio::main]
async fn main() {
    let app = Arc::new(AppState {
        cfg: Config {
            api_key: required_env("LIVEKIT_API_KEY"),
            api_secret: required_env("LIVEKIT_API_SECRET"),
            invite: required_env("SPEAR_INVITE"),
        },
        auth: auth::Auth::new(
            env::var("SPEAR_MATRIX_ADDR").unwrap_or_else(|_| "127.0.0.1:8008".into()),
            required_env("SPEAR_HOST"),
            &env::var("SPEAR_ADMINS").unwrap_or_default(),
        ),
        games: games::Games::load(
            &env::var("SPEAR_GAMES").unwrap_or_else(|_| "/etc/spear/games.json".into()),
            env::var("DOCKER_SOCK").unwrap_or_else(|_| "/var/run/docker.sock".into()),
            required_env("SPEAR_HOST"),
        ),
        sounds: sounds::Sounds::load(&env::var("SPEAR_SOUNDS_DIR").unwrap_or_else(|_| "/var/lib/spear/sounds".into())),
        gifs: gifs::Gifs::new(env::var("SPEAR_KLIPY_KEY").ok()),
        links: links::Links::new(),
        bots: bots::Bots::load(
            &env::var("SPEAR_BOTS_DIR").unwrap_or_else(|_| "/var/lib/spear/bots".into()),
            &env::var("SPEAR_MATRIX_ADDR").unwrap_or_else(|_| "127.0.0.1:8008".into()),
            required_env("SPEAR_HOST"),
        )
        .await,
    });
    steam::spawn(app.bots.clone());

    let addr: SocketAddr = env::var("SPEAR_API_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:8080".into())
        .parse()
        .expect("SPEAR_API_ADDR must be host:port");

    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/token", post(token))
        .route("/api/games", get(games::list))
        .route("/api/games/{id}/start", post(games::start))
        .route("/api/games/{id}/stop", post(games::stop))
        .route(
            "/api/sounds",
            get(sounds::list).post(sounds::upload).layer(DefaultBodyLimit::max(sounds::MAX_BYTES + 1024)),
        )
        .route("/api/sounds/{id}", get(sounds::get).delete(sounds::delete))
        .route("/api/gifs/search", get(gifs::search))
        .route("/api/gifs/media", get(gifs::media))
        .route("/api/links/check", get(links::check))
        .route("/api/bots", get(bots::list))
        .route("/api/bots/trackers", post(bots::create))
        .route("/api/bots/trackers/{id}", patch(bots::update).delete(bots::remove))
        .route("/api/bots/trackers/{id}/join", post(bots::join))
        .route("/api/bots/steam/join", get(bots::steam_join))
        .with_state(app);

    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind failed");
    println!("spear-api listening on {addr}");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("server error");
}
