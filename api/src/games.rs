//! Game servers friends can start and stop from the Games page in Cinny.
//!
//! The catalog (server/games.json) is admin-controlled: callers only ever pick a game id,
//! and spear-api runs exactly that image with exactly those settings via the Docker API.
//! Each game gets a container `spear-game-<id>` and a volume `spear-game-<id>` for its
//! world (plus `spear-game-<id>-<path>` for each of `extra_volumes`), so worlds survive
//! stop/start and image upgrades.

use std::{collections::HashMap, env, path::PathBuf, sync::Arc, time::UNIX_EPOCH};

use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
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
    /// For the info popup: what the game is, its official page (https only), and store facts.
    #[serde(default)]
    pub about: String,
    #[serde(default)]
    pub link: String,
    #[serde(default)]
    pub developer: String,
    #[serde(default)]
    pub publisher: String,
    #[serde(default)]
    pub released: String,
    #[serde(default)]
    pub genres: Vec<String>,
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
    /// Tile pictures for the Games page: `<game id>.webp|jpg|jpeg|png|avif` (server/game-pictures).
    pictures: PathBuf,
    busy: Mutex<HashMap<String, Busy>>,
    /// When each person sent their recent game requests, for the daily limit.
    requests: Mutex<HashMap<String, Vec<u64>>>,
    /// Who last pressed Start / Stop on each game, for the chat announcements.
    started_by: Mutex<HashMap<String, String>>,
    stopped_by: Mutex<HashMap<String, String>>,
}

/// How often the announcer checks whether game servers came up or went down.
const WATCH_EVERY: std::time::Duration = std::time::Duration::from_secs(15);

/// Game requests one person can send per day.
const REQUESTS_PER_DAY: usize = 5;

const PICTURE_TYPES: [(&str, &str); 5] =
    [("webp", "image/webp"), ("jpg", "image/jpeg"), ("jpeg", "image/jpeg"), ("png", "image/png"), ("avif", "image/avif")];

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
    /// Link to the tile picture, if there is one. `?v=` changes when the file does, so browsers
    /// can cache each version forever.
    picture: Option<String>,
    about: String,
    link: String,
    developer: String,
    publisher: String,
    released: String,
    genres: Vec<String>,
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

/// Reads games.json. Bad JSON is an error (the caller then shows no games); a game with a bad
/// id is left out on its own, since its id becomes part of a container name.
fn parse_catalog(text: &str) -> Result<Catalog, serde_json::Error> {
    let mut catalog: Catalog = serde_json::from_str(text)?;
    catalog.games.retain(|g| {
        let ok = !g.id.is_empty() && g.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        if !ok {
            eprintln!("skipping game {:?}: its id must be lowercase letters, digits or -", g.id);
        }
        ok
    });
    // The link becomes a clickable button; only plain https pages (no javascript: and the like).
    for g in &mut catalog.games {
        if !g.link.is_empty() && !g.link.starts_with("https://") {
            eprintln!("game {:?}: link must start with https://, leaving it out", g.id);
            g.link.clear();
        }
    }
    Ok(catalog)
}

/// A change the announcer posts about.
#[derive(Debug, PartialEq)]
enum Change {
    Online,
    Offline,
}

/// Compares the last known state with now. Unknown readings (None) never count as a change, and
/// the first reading after spear-api starts only sets the baseline, so a restart of spear-api
/// doesn't announce servers that were already running.
fn change(before: Option<bool>, now: Option<bool>) -> Option<Change> {
    match (before?, now?) {
        (false, true) => Some(Change::Online),
        (true, false) => Some(Change::Offline),
        _ => None,
    }
}

/// The chat text (plain, html) for a change. The join details (address, password) stay on the
/// Games page, which only signed-in members see; the chat room may be readable more widely.
fn announcement(game: &str, change: &Change, by: Option<&str>) -> (String, String) {
    let html_by = by.map(crate::bots::escape_html);
    let g = crate::bots::escape_html(game);
    match (change, by, html_by) {
        (Change::Online, Some(by), Some(h)) => (
            format!("🎮 The {game} server is online, started by {by}. Join details are on the Games page."),
            format!("🎮 The <b>{g}</b> server is online, started by {h}. Join details are on the Games page."),
        ),
        (Change::Online, ..) => (
            format!("🎮 The {game} server is online. Join details are on the Games page."),
            format!("🎮 The <b>{g}</b> server is online. Join details are on the Games page."),
        ),
        (Change::Offline, Some(by), Some(h)) => {
            (format!("The {game} server was stopped by {by}."), format!("The <b>{g}</b> server was stopped by {h}."))
        }
        (Change::Offline, ..) => (format!("The {game} server went offline."), format!("The <b>{g}</b> server went offline.")),
    }
}

/// Watches the game servers and posts in the games room when one comes up or goes down (including crashes
/// and servers stopped outside the Games page). "Online" is a normal message, so people get
/// notified as for any chat message; "offline" is a quiet notice.
pub fn spawn(app: Arc<AppState>) {
    if app.bots.matrix.is_none() || app.games.catalog.games.is_empty() {
        return;
    }
    tokio::spawn(async move {
        let mut last: HashMap<String, bool> = HashMap::new();
        loop {
            for game in &app.games.catalog.games {
                let now = app.games.is_up(&game.id).await;
                let Some(up) = now else { continue };
                let before = last.insert(game.id.clone(), up);
                let Some(c) = change(before, now) else { continue };
                // Take who did it, and forget the other one so a stale name can't be blamed later
                // (e.g. a Stop on an already stopped server, then a crash days later).
                let (mut started, mut stopped) = (app.games.started_by.lock().await, app.games.stopped_by.lock().await);
                let (who, stale) = match c {
                    Change::Online => (started.remove(&game.id), stopped.remove(&game.id)),
                    Change::Offline => (stopped.remove(&game.id), started.remove(&game.id)),
                };
                drop((started, stopped, stale));
                let by = who;
                let by = match by {
                    Some(user) => Some(app.bots.display_name(&user).await),
                    None => None,
                };
                let (text, html) = announcement(&game.name, &c, by.as_deref());
                println!("{text}");
                app.bots.announce(&text, &html, c == Change::Online).await;
            }
            tokio::time::sleep(WATCH_EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bad_catalog_is_an_error_not_an_exit() {
        assert!(parse_catalog("{ not json").is_err());
        assert!(parse_catalog(r#"{"games": "wrong type"}"#).is_err());
    }

    #[test]
    fn bad_game_id_skips_only_that_game() {
        let c = parse_catalog(
            r#"{"games": [{"id": "Bad Id", "name": "x", "image": "x"}, {"id": "valheim-2", "name": "Valheim", "image": "v"}]}"#,
        );
        let ids: Vec<String> = c.unwrap().games.into_iter().map(|g| g.id).collect();
        assert_eq!(ids, ["valheim-2"]);
    }

    #[test]
    fn pictures_are_found_by_id() {
        let dir = std::env::temp_dir().join(format!("spear-pictures-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("valheim.png"), b"png").unwrap();
        let games = Games {
            catalog: Catalog { games: vec![] },
            docker_sock: String::new(),
            host: String::new(),
            pictures: dir.clone(),
            busy: Mutex::new(HashMap::new()),
            requests: Mutex::new(HashMap::new()),
            started_by: Mutex::new(HashMap::new()),
            stopped_by: Mutex::new(HashMap::new()),
        };
        let (path, mime, _) = games.picture_of("valheim").unwrap();
        assert_eq!((path, mime), (dir.join("valheim.png"), "image/png"));
        assert!(games.picture_of("minecraft").is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn requests_are_checked() {
        let r = |name: &str, url: &str| check_request(&GameRequest { name: name.into(), url: url.into() });
        assert_eq!(r(" Stardew Valley ", "store.steampowered.com/app/413150").unwrap(), ("Stardew Valley".into(), "https://store.steampowered.com/app/413150".into()));
        assert!(r("", "https://a.com").is_err());
        assert!(r("x", "javascript:alert(1)").is_err());
        assert!(r("x", "not a link at all").is_err());
        assert!(r(&"x".repeat(61), "https://a.com").is_err());
    }

    #[test]
    fn only_https_links() {
        let c = parse_catalog(r#"{"games": [{"id": "a", "name": "A", "image": "x", "link": "javascript:alert(1)"},
                                             {"id": "b", "name": "B", "image": "x", "link": "https://example.com/"}]}"#)
        .unwrap();
        assert_eq!(c.games[0].link, "");
        assert_eq!(c.games[1].link, "https://example.com/");
    }

    /// Every template in server/game-templates (what server/add-game.sh adds) loads as a game.
    #[test]
    fn templates_load() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../server/game-templates");
        let mut n = 0;
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let text = std::fs::read_to_string(&path).unwrap();
            let c = parse_catalog(&format!("{{\"games\": [{text}]}}")).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            assert_eq!(c.games.len(), 1, "{} has a bad id", path.display());
            assert!(!c.games[0].about.is_empty() && c.games[0].link.starts_with("https://"), "{}", path.display());
            n += 1;
        }
        assert!(n > 0);
    }

    #[test]
    fn shipped_catalog_loads_every_game() {
        let text = include_str!("../../server/games.json");
        let all: Value = serde_json::from_str(text).unwrap();
        let loaded = parse_catalog(text).unwrap();
        assert_eq!(loaded.games.len(), all["games"].as_array().unwrap().len());
        for g in &loaded.games {
            assert!(!g.about.is_empty() && g.link.starts_with("https://"), "{} needs about and an https link", g.id);
        }
    }

    #[test]
    fn changes_need_a_known_before_and_after() {
        assert_eq!(change(Some(false), Some(true)), Some(Change::Online));
        assert_eq!(change(Some(true), Some(false)), Some(Change::Offline));
        assert_eq!(change(None, Some(true)), None, "spear-api just started: baseline only");
        assert_eq!(change(Some(false), None), None);
        assert_eq!(change(Some(true), Some(true)), None);
    }

    #[test]
    fn announcements() {
        let (text, html) = announcement("Valheim", &Change::Online, Some("Kai <3"));
        assert_eq!(text, "🎮 The Valheim server is online, started by Kai <3. Join details are on the Games page.");
        assert!(html.contains("<b>Valheim</b>") && html.contains("Kai &lt;3"));
        assert_eq!(announcement("Valheim", &Change::Offline, None).0, "The Valheim server went offline.");
        assert_eq!(announcement("Valheim", &Change::Offline, Some("Kai")).0, "The Valheim server was stopped by Kai.");
    }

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
        // A broken games.json must only turn off games. spear-api also runs the login guard,
        // so exiting here would stop everyone from logging in.
        let catalog = match std::fs::read_to_string(path) {
            Ok(text) => parse_catalog(&text).unwrap_or_else(|e| {
                eprintln!("{path} is not valid, so the Games page is empty until it is fixed: {e}");
                Catalog { games: vec![] }
            }),
            Err(_) => {
                println!("no game catalog at {path}; Games page will be empty");
                Catalog { games: vec![] }
            }
        };
        Self {
            catalog,
            docker_sock,
            host,
            pictures: PathBuf::from(env::var("SPEAR_GAME_PICTURES").unwrap_or_else(|_| "/etc/spear/game-pictures".into())),
            requests: Mutex::new(HashMap::new()),
            busy: Mutex::new(HashMap::new()),
            started_by: Mutex::new(HashMap::new()),
            stopped_by: Mutex::new(HashMap::new()),
        }
    }

    /// Is the game server up for players? Some(true) = running and not still starting or failing
    /// its health check; Some(false) = not running; None = can't tell yet (starting, unhealthy,
    /// Docker unreachable), so the announcer waits.
    async fn is_up(&self, id: &str) -> Option<bool> {
        let r = http::docker(&self.docker_sock, Method::GET, &format!("/containers/{}/json", container(id)), None).await.ok()?;
        if r.status == 404 {
            return Some(false);
        }
        if !r.ok() {
            return None;
        }
        let state = &r.json()["State"];
        if !state["Running"].as_bool().unwrap_or(false) {
            return Some(false);
        }
        match state["Health"]["Status"].as_str().unwrap_or("none") {
            "starting" | "unhealthy" => None,
            _ => Some(true),
        }
    }

    /// The picture file for a game, its content type and when it last changed. Only ids from
    /// games.json get here, and those are checked to be lowercase letters, digits and '-'.
    fn picture_of(&self, id: &str) -> Option<(PathBuf, &'static str, u64)> {
        PICTURE_TYPES.iter().find_map(|(ext, mime)| {
            let path = self.pictures.join(format!("{id}.{ext}"));
            let changed = std::fs::metadata(&path).ok()?.modified().ok()?;
            Some((path, *mime, changed.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)))
        })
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
            picture: self.picture_of(&game.id).map(|(_, _, v)| format!("/api/games/{}/picture?v={v}", game.id)),
            about: game.about.clone(),
            link: game.link.clone(),
            developer: game.developer.clone(),
            publisher: game.publisher.clone(),
            released: game.released.clone(),
            genres: game.genres.clone(),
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

/// A game's tile picture. No sign-in needed: an <img> can't send the access token, and these are
/// just game artwork.
pub async fn picture(State(app): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    let found = app.games.find(&id).and_then(|g| app.games.picture_of(&g.id));
    let Some((path, mime, _)) = found else { return StatusCode::NOT_FOUND.into_response() };
    match tokio::fs::read(&path).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "public, max-age=31536000, immutable")], bytes).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Deserialize)]
pub struct GameRequest {
    name: String,
    url: String,
}

/// Checks a request's game name and official link. Returns them cleaned up.
fn check_request(req: &GameRequest) -> Result<(String, String), ApiError> {
    let name: String = req.name.trim().chars().filter(|c| !c.is_control()).collect();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(err(StatusCode::BAD_REQUEST, "give the game's name (up to 60 characters)"));
    }
    let mut url = req.url.trim().to_string();
    if !url.contains("://") {
        url = format!("https://{url}");
    }
    let parsed = reqwest::Url::parse(&url).map_err(|_| err(StatusCode::BAD_REQUEST, "that isn't a valid link"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() || url.len() > 300 {
        return Err(err(StatusCode::BAD_REQUEST, "paste the game's official page, e.g. its Steam page"));
    }
    Ok((name, parsed.to_string()))
}

/// "Request a game" on the Games page: the bot posts it to the admins' Game requests room.
pub async fn request(State(app): State<Arc<AppState>>, headers: HeaderMap, Json(req): Json<GameRequest>) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let (name, url) = check_request(&req)?;
    if app.auth.admins().is_empty() {
        return Err(err(StatusCode::SERVICE_UNAVAILABLE, "no admin is set up to receive requests"));
    }
    {
        let now = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let mut sent = app.games.requests.lock().await;
        let mine = sent.entry(user.clone()).or_default();
        mine.retain(|t| now.saturating_sub(*t) < 24 * 3600);
        if mine.len() >= REQUESTS_PER_DAY {
            return Err(err(StatusCode::TOO_MANY_REQUESTS, &format!("you can send {REQUESTS_PER_DAY} requests a day; try again tomorrow")));
        }
        mine.push(now);
    }
    app.bots.game_request(app.auth.admins(), &user, &name, &url).await?;
    println!("{user} requested a game: {name} {url}");
    Ok(Json(json!({ "ok": true })))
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
    app.games.started_by.lock().await.insert(id.clone(), user.clone());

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
    app.games.stopped_by.lock().await.insert(id.clone(), user.clone());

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
