//! spear-api: runs the backends for the Games page (games.rs, which also posts game server news in chat),
//! the soundboard (sounds.rs), GIF search (gifs.rs), the link-safety check (links.rs), the Bots page
//! (bots.rs, steam.rs, web.rs, changes.rs), rooms for the Play together games (play.rs, chess.rs) and
//! Watch Together cleanup (watch.rs). Callers are identified by their Matrix access token (auth.rs).

mod auth;
mod bots;
mod changes;
mod chess;
mod games;
mod gifs;
mod http;
mod links;
mod login;
mod play;
mod relay;
mod security;
mod sounds;
mod steam;
mod watch;
mod web;

use std::{env, net::SocketAddr, sync::Arc};

use axum::{
    extract::DefaultBodyLimit,
    http::StatusCode,
    routing::{get, patch, post},
    Json, Router,
};
use serde_json::{json, Value};

pub struct AppState {
    auth: auth::Auth,
    games: games::Games,
    play: play::Play,
    chess: chess::Chess,
    sounds: sounds::Sounds,
    gifs: gifs::Gifs,
    links: Arc<links::Links>,
    bots: Arc<bots::Bots>,
    login: login::LoginGuard,
    relay: relay::Relay,
    watch: Arc<watch::WatchBot>,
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

async fn health() -> &'static str {
    "ok"
}

#[tokio::main]
async fn main() {
    let app = Arc::new(AppState {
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
        play: play::Play::new(),
        chess: chess::Chess::new(),
        sounds: sounds::Sounds::load(
            &env::var("SPEAR_SOUNDS_DIR").unwrap_or_else(|_| "/var/lib/spear/sounds".into()),
        ),
        gifs: gifs::Gifs::new(env::var("SPEAR_KLIPY_KEY").ok()),
        relay: relay::Relay::from_env(),
        login: login::LoginGuard::new(
            env::var("SPEAR_MATRIX_ADDR").unwrap_or_else(|_| "127.0.0.1:8008".into()),
        ),
        links: links::Links::new(),
        bots: bots::Bots::load(
            &env::var("SPEAR_BOTS_DIR").unwrap_or_else(|_| "/var/lib/spear/bots".into()),
            &env::var("SPEAR_MATRIX_ADDR").unwrap_or_else(|_| "127.0.0.1:8008".into()),
            required_env("SPEAR_HOST"),
        )
        .await,
        watch: watch::WatchBot::load(
            &env::var("SPEAR_MATRIX_ADDR").unwrap_or_else(|_| "127.0.0.1:8008".into()),
            &env::var("SPEAR_BOTS_DIR").unwrap_or_else(|_| "/var/lib/spear/bots".into()),
        )
        .await,
    });
    steam::spawn(app.bots.clone());
    watch::spawn(app.watch.clone());
    web::spawn(app.bots.clone());
    changes::spawn(app.bots.clone());
    games::spawn(app.clone());

    let addr: SocketAddr = env::var("SPEAR_API_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:8080".into())
        .parse()
        .expect("SPEAR_API_ADDR must be host:port");

    let app = Router::new()
        .route("/api/health", get(health))
        // Password logins, sent here by Caddy (login.rs): same answer for unknown users, and a
        // per-account slowdown after repeated wrong passwords.
        .route("/_matrix/client/{version}/login", post(login::login))
        .route("/api/security/report", get(security::report))
        .route("/api/relay/report", post(relay::receive))
        .route("/api/games", get(games::list))
        .route("/api/games/requests", post(games::request))
        .route("/api/games/{id}/picture", get(games::picture))
        .route("/api/games/{id}/start", post(games::start))
        .route("/api/games/{id}/stop", post(games::stop))
        .route("/api/play/rooms", post(play::make_room))
        .route("/api/play/chess", post(chess::create))
        .route("/api/play/chess/{id}", get(chess::get).post(chess::act))
        .route(
            "/api/sounds",
            get(sounds::list)
                .post(sounds::upload)
                .layer(DefaultBodyLimit::max(sounds::MAX_BYTES + 1024)),
        )
        .route("/api/sounds/{id}", get(sounds::get).delete(sounds::delete))
        .route("/api/gifs/search", get(gifs::search))
        .route("/api/gifs/media", get(gifs::media))
        .route("/api/links/check", get(links::check))
        .route("/api/bots", get(bots::list))
        .route("/api/bots/trackers", post(bots::create))
        .route(
            "/api/bots/trackers/{id}",
            patch(bots::update).delete(bots::remove),
        )
        .route("/api/bots/trackers/{id}/join", post(bots::join))
        .route("/api/bots/steam/join", get(bots::steam_join))
        .route("/api/bots/changes/hook/{id}", post(changes::hook))
        .route("/api/watch/bot", get(watch::bot))
        .route("/api/watch/uploads", post(watch::report_upload))
        .with_state(app);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("bind failed");
    println!("spear-api listening on {addr}");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("server error");
}
