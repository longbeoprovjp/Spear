//! Game servers friends can start and stop from the Games page in Cinny.
//!
//! The catalog (server/games.json) is admin-controlled: callers only ever pick a game id,
//! and spear-api runs exactly that image with exactly those settings via the Docker API.
//! Each game gets a container `spear-game-<id>` and a volume `spear-game-<id>` for its
//! world (plus `spear-game-<id>-<path>` for each of `extra_volumes`), so worlds survive
//! stop/start and image upgrades.

use std::{collections::HashMap, env, sync::Arc};

use axum::{
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::{err, http, ApiError, AppState};

#[derive(Deserialize, Clone)]
pub struct Catalog {
    pub games: Vec<Game>,
}

#[derive(Deserialize, Clone)]
pub struct Game {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub image: String,
    #[serde(default)]
    pub ports: Vec<Port>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    pub volume: Option<String>,
    /// More container paths to keep between runs (e.g. downloaded server files).
    #[serde(default)]
    pub extra_volumes: Vec<String>,
    pub memory_mb: Option<u64>,
    pub requires: Option<Requirement>,
    #[serde(default)]
    pub join: String,
    /// Values the Games page offers copy buttons for (address, password), filled like `join`.
    #[serde(default)]
    pub copy: Vec<CopyItem>,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct CopyItem {
    pub label: String,
    pub value: String,
}

#[derive(Deserialize, Clone)]
pub struct Port {
    pub port: u16,
    #[serde(default = "default_proto")]
    pub proto: String,
}

fn default_proto() -> String {
    "tcp".into()
}

#[derive(Deserialize, Clone)]
pub struct Requirement {
    pub env: String,
    /// The variable must equal this. Without it, it must just be set (and `min_length` long).
    pub equals: Option<String>,
    #[serde(default)]
    pub min_length: usize,
    pub message: String,
}

/// What a start/stop task is doing right now, or how it failed.
#[derive(Clone)]
enum Busy {
    Installing,
    Starting,
    Stopping,
    Failed(String),
}

pub struct Games {
    catalog: Catalog,
    docker_sock: String,
    host: String,
    busy: Mutex<HashMap<String, Busy>>,
}

#[derive(Serialize)]
pub struct GameStatus {
    id: String,
    name: String,
    description: String,
    /// stopped | installing | starting | running | stopping | needs_setup | error
    status: &'static str,
    join: String,
    copy: Vec<CopyItem>,
    message: Option<String>,
}

fn container(id: &str) -> String {
    format!("spear-game-{id}")
}

/// `valheim` + `/opt/valheim` -> `spear-game-valheim-opt-valheim`.
fn extra_volume(id: &str, path: &str) -> String {
    let p: String = path.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
    format!("{}-{}", container(id), p.trim_matches('-'))
}

/// The join text shown on the Games page: `{host}` becomes SPEAR_HOST and `{$VAR}` the value of
/// that setting (e.g. the server password). Only signed-in members ever see it (`list` checks).
fn fill_join(text: &str, host: &str) -> String {
    let mut out = text.replace("{host}", host);
    while let Some(start) = out.find("{$") {
        let Some(len) = out[start..].find('}') else { break };
        let value = env::var(&out[start + 2..start + len]).unwrap_or_default();
        out.replace_range(start..start + len + 1, value.trim());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_volume_names() {
        assert_eq!(extra_volume("valheim", "/opt/valheim"), "spear-game-valheim-opt-valheim");
    }

    #[test]
    fn join_text_fills_host_and_settings() {
        env::set_var("SPEAR_TEST_JOIN_PW", " hunter22 ");
        assert_eq!(
            fill_join("{host}:2456 pw {$SPEAR_TEST_JOIN_PW} {$SPEAR_TEST_UNSET}.", "chat.example"),
            "chat.example:2456 pw hunter22 ."
        );
        assert_eq!(fill_join("broken {$NO_END", "h"), "broken {$NO_END");
    }
}

impl Games {
    pub fn load(path: &str, docker_sock: String, host: String) -> Self {
        let catalog = match std::fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
                eprintln!("{path} is not valid: {e}");
                std::process::exit(1);
            }),
            Err(_) => {
                println!("no game catalog at {path}; Games page will be empty");
                Catalog { games: vec![] }
            }
        };
        for g in &catalog.games {
            let ok = !g.id.is_empty() && g.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
            if !ok {
                eprintln!("game id {:?} must be lowercase letters, digits or -", g.id);
                std::process::exit(1);
            }
        }
        Self {
            catalog,
            docker_sock,
            host,
            busy: Mutex::new(HashMap::new()),
        }
    }

    fn find(&self, id: &str) -> Option<&Game> {
        self.catalog.games.iter().find(|g| g.id == id)
    }

    fn unmet(game: &Game) -> Option<String> {
        let r = game.requires.as_ref()?;
        let have = env::var(&r.env).unwrap_or_default();
        let ok = match &r.equals {
            Some(want) => have.trim() == want,
            None => have.trim().chars().count() >= r.min_length.max(1),
        };
        (!ok).then(|| r.message.clone())
    }

    async fn status_of(&self, game: &Game) -> GameStatus {
        let busy = self.busy.lock().await.get(&game.id).cloned();
        let mut message = None;

        let docker = http::docker(&self.docker_sock, Method::GET, &format!("/containers/{}/json", container(&game.id)), None).await;
        let running = match &docker {
            Ok(r) if r.ok() => {
                let s = &r.json()["State"];
                let health = s["Health"]["Status"].as_str().unwrap_or("none").to_string();
                s["Running"].as_bool().unwrap_or(false).then_some(health)
            }
            Ok(_) => None,
            Err(e) => {
                message = Some(format!("can't reach Docker: {e}"));
                None
            }
        };

        let status = match (&busy, running.as_deref()) {
            (Some(Busy::Installing), _) => "installing",
            (Some(Busy::Stopping), _) => "stopping",
            (Some(Busy::Starting), _) => "starting",
            (_, Some("starting")) => "starting",
            (_, Some("unhealthy")) => {
                message = Some("server is running but failing its health check".into());
                "error"
            }
            (_, Some(_)) => "running",
            (Some(Busy::Failed(e)), None) => {
                message = Some(e.clone());
                "error"
            }
            (None, None) if message.is_some() => "error",
            (None, None) => match Self::unmet(game) {
                Some(m) => {
                    message = Some(m);
                    "needs_setup"
                }
                None => "stopped",
            },
        };

        GameStatus {
            id: game.id.clone(),
            name: game.name.clone(),
            description: game.description.clone(),
            status,
            join: fill_join(&game.join, &self.host),
            copy: game
                .copy
                .iter()
                .map(|c| CopyItem { label: c.label.clone(), value: fill_join(&c.value, &self.host) })
                .collect(),
            message,
        }
    }

    fn container_spec(&self, game: &Game) -> Value {
        let env: Vec<String> = game
            .env
            .iter()
            .map(|(k, v)| {
                let v = match v.strip_prefix('$') {
                    Some(var) => env::var(var).unwrap_or_default(),
                    None => v.clone(),
                };
                format!("{k}={v}")
            })
            .collect();
        let mut exposed = serde_json::Map::new();
        let mut bindings = serde_json::Map::new();
        for p in &game.ports {
            let key = format!("{}/{}", p.port, p.proto);
            exposed.insert(key.clone(), json!({}));
            bindings.insert(key, json!([{ "HostPort": p.port.to_string() }]));
        }
        let mut binds: Vec<String> = game.volume.iter().map(|path| format!("{}:{path}", container(&game.id))).collect();
        binds.extend(game.extra_volumes.iter().map(|path| format!("{}:{path}", extra_volume(&game.id, path))));
        json!({
            "Image": game.image,
            "Env": env,
            "ExposedPorts": exposed,
            "Labels": { "spear.game": game.id },
            "HostConfig": {
                "PortBindings": bindings,
                "Binds": binds,
                "Memory": game.memory_mb.unwrap_or(0) * 1024 * 1024,
                "RestartPolicy": { "Name": "no" }
            }
        })
    }

    async fn run_start(&self, game: &Game) -> Result<(), String> {
        let sock = &self.docker_sock;
        let name = container(&game.id);
        let e = |what: &str, r: Result<http::Response, http::Error>| -> Result<http::Response, String> {
            match r {
                Ok(r) if r.ok() || r.status == 304 => Ok(r),
                Ok(r) => Err(format!("{what} failed: {}", r.json()["message"].as_str().unwrap_or("unknown error"))),
                Err(err) => Err(format!("{what} failed: {err}")),
            }
        };

        // Download the image the first time (can take a few minutes).
        let have = http::docker(sock, Method::GET, &format!("/images/{}/json", game.image), None).await;
        if !matches!(&have, Ok(r) if r.ok()) {
            self.busy.lock().await.insert(game.id.clone(), Busy::Installing);
            let res = e("download", http::docker(sock, Method::POST, &format!("/images/create?fromImage={}", game.image), None).await)?;
            // The pull endpoint answers 200 even when the pull fails; the error is in the stream.
            if let Some(line) = String::from_utf8_lossy(&res.body).lines().find(|l| l.contains("\"error\"")) {
                return Err(format!("download failed: {line}"));
            }
        }
        self.busy.lock().await.insert(game.id.clone(), Busy::Starting);

        // Recreate the container every start so it always matches the catalog; the world
        // lives in the volume, so nothing is lost.
        let _ = http::docker(sock, Method::DELETE, &format!("/containers/{name}?force=true"), None).await;
        e("create", http::docker(sock, Method::POST, &format!("/containers/create?name={name}"), Some(self.container_spec(game))).await)?;
        e("start", http::docker(sock, Method::POST, &format!("/containers/{name}/start"), None).await)?;
        Ok(())
    }
}

pub async fn list(State(app): State<Arc<AppState>>, headers: HeaderMap) -> Result<Json<Vec<GameStatus>>, ApiError> {
    let games = &app.games;
    app.auth.authorize(&headers).await?;
    let mut out = Vec::new();
    for g in &games.catalog.games {
        out.push(games.status_of(g).await);
    }
    Ok(Json(out))
}

pub async fn start(State(app): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let game = app.games.find(&id).cloned().ok_or_else(|| err(StatusCode::NOT_FOUND, "no such game"))?;
    if let Some(m) = Games::unmet(&game) {
        return Err(err(StatusCode::CONFLICT, &m));
    }
    {
        let mut busy = app.games.busy.lock().await;
        if matches!(busy.get(&id), Some(Busy::Installing | Busy::Starting | Busy::Stopping)) {
            return Err(err(StatusCode::CONFLICT, "already working on it"));
        }
        busy.insert(id.clone(), Busy::Starting);
    }
    println!("{user} started {id}");

    let app2 = app.clone();
    tokio::spawn(async move {
        let result = app2.games.run_start(&game).await;
        let mut busy = app2.games.busy.lock().await;
        match result {
            Ok(()) => busy.remove(&game.id),
            Err(e) => {
                eprintln!("starting {} failed: {e}", game.id);
                busy.insert(game.id.clone(), Busy::Failed(e))
            }
        };
    });
    Ok(Json(json!({ "ok": true })))
}

pub async fn stop(State(app): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    if app.games.find(&id).is_none() {
        return Err(err(StatusCode::NOT_FOUND, "no such game"));
    }
    app.games.busy.lock().await.insert(id.clone(), Busy::Stopping);
    println!("{user} stopped {id}");

    let app2 = app.clone();
    tokio::spawn(async move {
        // Give the game 30s to save the world before Docker kills it.
        let path = format!("/containers/{}/stop?t=30", container(&id));
        let res = http::docker(&app2.games.docker_sock, Method::POST, &path, None).await;
        let mut busy = app2.games.busy.lock().await;
        match res {
            Ok(r) if r.ok() || r.status == 304 || r.status == 404 => busy.remove(&id),
            Ok(r) => busy.insert(id.clone(), Busy::Failed(format!("stop failed: HTTP {}", r.status))),
            Err(e) => busy.insert(id.clone(), Busy::Failed(format!("stop failed: {e}"))),
        };
    });
    Ok(Json(json!({ "ok": true })))
}
