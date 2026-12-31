//! Bots: trackers that people set up for themselves on the Bots page. Each tracker is a room
//! created by a bot account, named by its owner, either private ("Only me") or shared (listed for
//! everyone and shown in the Bots space). The bot posts alerts there; Cinny notifies as usual.
//!
//! Privacy: tracker rooms are invite-only and only the bot may invite (power level 100), so a
//! private tracker can only ever contain its owner and the bot. Shared trackers are joined
//! through the Bots page (the bot sends the invite). Tracker rooms are not end-to-end encrypted:
//! other users can't read private ones, but the server (its admin) technically can.
//!
//! Storage: one JSON file in SPEAR_BOTS_DIR. Bot account token: SPEAR_STEAMBOT_TOKEN.

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    Json,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::{changes, err, steam, web, ApiError, AppState};

pub const MAX_PER_USER: usize = 10;
/// State event on the Bots space; the web app hides spaces carrying it from the sidebar.
const BOTS_SPACE_MARKER: &str = "io.spear.bots_space";
const MAX_NAME_CHARS: usize = 40;
/// The bot's name in the games room.
const GAMES_BOT_NAME: &str = "Game servers";

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Visibility {
    Private,
    Shared,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Tracker {
    pub id: String,
    pub kind: String,
    pub owner: String,
    pub name: String,
    pub visibility: Visibility,
    pub room_id: String,
    pub paused: bool,
    pub created: u64,
    /// Kind-specific settings. steam: { "steam_id", "persona" }.
    /// web: { "url", "keyword", "when": "appears"|"disappears", "present" }.
    /// changes: { "url", "selector", "every" (minutes), "watch" (Changedetection uuid), "secret" }.
    pub config: Value,
}

impl Tracker {
    /// What the Bots page may see: without the hook secret and watch id of a "changes" tracker.
    fn public(&self) -> Value {
        let mut t = json!(self);
        if let Some(c) = t["config"].as_object_mut() {
            c.remove("secret");
            c.remove("watch");
        }
        t
    }
}

#[derive(Serialize, Deserialize, Default)]
struct Store {
    space_id: Option<String>,
    /// Private room where requests from the Games page go (admins only).
    #[serde(default)]
    requests_room: Option<String>,
    trackers: Vec<Tracker>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Percent-encode one URL path segment (room ids contain '!' and ':').
pub(crate) fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// A link that shows as a mention of this person.
fn user_link(id: &str) -> String {
    let id = escape_html(id);
    format!("<a href=\"https://matrix.to/#/{id}\">{id}</a>")
}

pub fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The bot's Matrix account, talking to continuwuity on localhost.
pub struct Matrix {
    base: String,
    token: String,
    pub user_id: String,
    http: reqwest::Client,
    txn: AtomicU64,
}

impl Matrix {
    pub(crate) async fn connect(addr: &str, token: String) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| e.to_string())?;
        let mut m = Self {
            base: format!("http://{addr}/_matrix/client/v3"),
            token,
            user_id: String::new(),
            http,
            txn: AtomicU64::new(now() * 1000),
        };
        m.user_id = m
            .call(reqwest::Method::GET, "/account/whoami", None)
            .await?["user_id"]
            .as_str()
            .ok_or("whoami: no user_id")?
            .to_string();
        Ok(m)
    }

    pub(crate) async fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, String> {
        let mut req = self
            .http
            .request(method, format!("{}{path}", self.base))
            .bearer_auth(&self.token);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let res = req.send().await.map_err(|e| format!("chat server: {e}"))?;
        let status = res.status();
        let v: Value = res.json().await.unwrap_or(Value::Null);
        if status.is_success() {
            Ok(v)
        } else {
            let code = v["errcode"].as_str().unwrap_or_default();
            Err(format!(
                "{status}: {}{}",
                if code.is_empty() {
                    String::new()
                } else {
                    format!("{code}: ")
                },
                v["error"].as_str().unwrap_or("request failed")
            ))
        }
    }

    async fn create_room(&self, body: Value) -> Result<String, String> {
        let v = self
            .call(reqwest::Method::POST, "/createRoom", Some(body))
            .await?;
        v["room_id"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| "createRoom: no room_id".into())
    }

    async fn put_state(
        &self,
        room: &str,
        typ: &str,
        key: &str,
        content: Value,
    ) -> Result<(), String> {
        self.call(
            reqwest::Method::PUT,
            &format!("/rooms/{}/state/{}/{}", enc(room), enc(typ), enc(key)),
            Some(content),
        )
        .await
        .map(|_| ())
    }

    pub async fn notice(&self, room: &str, text: &str, html: &str) -> Result<(), String> {
        let txn = self.txn.fetch_add(1, Ordering::Relaxed);
        let body = json!({ "msgtype": "m.notice", "body": text, "format": "org.matrix.custom.html", "formatted_body": html });
        self.call(
            reqwest::Method::PUT,
            &format!("/rooms/{}/send/m.room.message/spear{txn}", enc(room)),
            Some(body),
        )
        .await
        .map(|_| ())
    }

    /// A normal message (not a notice: Matrix's default rules never notify for notices) that
    /// mentions `mentions`, so it shows up in their notifications.
    pub async fn message(
        &self,
        room: &str,
        text: &str,
        html: &str,
        mentions: &[String],
    ) -> Result<(), String> {
        let txn = self.txn.fetch_add(1, Ordering::Relaxed);
        let body = json!({
            "msgtype": "m.text", "body": text, "format": "org.matrix.custom.html", "formatted_body": html,
            "m.mentions": { "user_ids": mentions }
        });
        self.call(
            reqwest::Method::PUT,
            &format!("/rooms/{}/send/m.room.message/spear{txn}", enc(room)),
            Some(body),
        )
        .await
        .map(|_| ())
    }

    async fn invite(&self, room: &str, user: &str) -> Result<(), String> {
        self.call(
            reqwest::Method::POST,
            &format!("/rooms/{}/invite", enc(room)),
            Some(json!({ "user_id": user })),
        )
        .await
        .map(|_| ())
    }

    async fn kick(&self, room: &str, user: &str, reason: &str) -> Result<(), String> {
        self.call(
            reqwest::Method::POST,
            &format!("/rooms/{}/kick", enc(room)),
            Some(json!({ "user_id": user, "reason": reason })),
        )
        .await
        .map(|_| ())
    }

    async fn leave(&self, room: &str) -> Result<(), String> {
        self.call(
            reqwest::Method::POST,
            &format!("/rooms/{}/leave", enc(room)),
            Some(json!({})),
        )
        .await
        .map(|_| ())
    }

    /// Removes everyone else from a room. Fails when someone may still be in it because the chat
    /// server didn't answer properly; a room the bot can't manage any more counts as done.
    async fn empty_room(&self, room: &str, reason: &str) -> Result<(), String> {
        let no_access = |e: &str| e.contains("M_FORBIDDEN") || e.contains("M_NOT_FOUND");
        let members = match self.members(room).await {
            Err(e) if no_access(&e) => return Ok(()),
            members => members?,
        };
        for m in members.iter().filter(|m| **m != self.user_id) {
            match self.kick(room, m, reason).await {
                Err(e) if !no_access(&e) => return Err(e),
                _ => {}
            }
        }
        Ok(())
    }

    /// Joined and invited users of a room.
    async fn members(&self, room: &str) -> Result<Vec<String>, String> {
        let v = self
            .call(
                reqwest::Method::GET,
                &format!("/rooms/{}/members", enc(room)),
                None,
            )
            .await?;
        let chunk = v["chunk"].as_array().ok_or("members: no chunk")?;
        let mut members = Vec::new();
        for e in chunk {
            let membership = e["content"]["membership"]
                .as_str()
                .ok_or("members: no membership")?;
            if matches!(membership, "join" | "invite") {
                members.push(
                    e["state_key"]
                        .as_str()
                        .ok_or("members: no state_key")?
                        .to_string(),
                );
            }
        }
        Ok(members)
    }
}

pub struct Bots {
    pub matrix: Option<Matrix>,
    pub steam_key: Option<String>,
    pub host: String,
    pub http: reqwest::Client,
    /// For links people type in (web page bot): public addresses only, see web.rs.
    pub web: reqwest::Client,
    /// The Changedetection.io instance behind the "Page changes" bot (changes.rs). None = off.
    pub changes: Option<changes::Changes>,
    /// Whether bots.json was read (or didn't exist yet). If it was unreadable, changes.rs must not
    /// treat every watch as unowned and delete them.
    store_ok: bool,
    /// Room (address or id) where the bot says when a game server comes up or goes down:
    /// SPEAR_GAMES_ROOM, default the games room (#games, set up by the web app). None = off.
    games_room: Option<String>,
    /// The games room's id once the bot has joined it and taken its name there (see `announce`).
    games_room_id: Mutex<Option<String>>,
    file: PathBuf,
    store: Mutex<Store>,
}

/// SPEAR_GAMES_ROOM: unset = the games room, empty = off.
fn games_room(setting: Option<String>, host: &str) -> Option<String> {
    match setting {
        None => Some(format!("#games:{host}")),
        Some(s) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
    }
}

impl Bots {
    pub async fn load(dir: &str, matrix_addr: &str, host: String) -> Arc<Self> {
        let dir = PathBuf::from(dir);
        if let Err(e) = std::fs::create_dir_all(&dir) {
            eprintln!("bots: can't create {}: {e}", dir.display());
        }
        let file = dir.join("bots.json");
        let (store, store_ok): (Store, bool) = match std::fs::read_to_string(&file) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (Store::default(), true),
            Err(e) => {
                eprintln!("bots: can't read {}: {e}", file.display());
                (Store::default(), false)
            }
            Ok(t) => match serde_json::from_str(&t) {
                Ok(s) => (s, true),
                Err(e) => {
                    eprintln!("bots: {} is not valid: {e}", file.display());
                    (Store::default(), false)
                }
            },
        };

        let matrix = match std::env::var("SPEAR_STEAMBOT_TOKEN")
            .ok()
            .filter(|t| !t.trim().is_empty())
        {
            None => {
                eprintln!("bots: SPEAR_STEAMBOT_TOKEN not set; bots are off");
                None
            }
            // After a reboot the chat server may still be starting; keep trying for ~2 minutes.
            Some(token) => {
                let mut signed_in = None;
                for attempt in 1..=40 {
                    match Matrix::connect(matrix_addr, token.trim().to_string()).await {
                        Ok(m) => {
                            eprintln!("bots: signed in as {}", m.user_id);
                            signed_in = Some(m);
                            break;
                        }
                        Err(e)
                            if e.starts_with("401 ")
                                || e.starts_with("403 ")
                                || e.contains("M_UNKNOWN_TOKEN") =>
                        {
                            eprintln!("bots: bot token refused, bots are off: {e}");
                            break;
                        }
                        Err(e) if attempt == 40 => {
                            eprintln!("bots: bot sign-in failed, bots are off: {e}")
                        }
                        Err(_) => tokio::time::sleep(Duration::from_secs(3)).await,
                    }
                }
                signed_in
            }
        };
        let steam_key = std::env::var("SPEAR_STEAM_KEY")
            .ok()
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty());
        if steam_key.is_none() {
            eprintln!("bots: SPEAR_STEAM_KEY not set; the Steam bot is off");
        }
        let http = reqwest::Client::builder()
            .user_agent("Spear/1.0")
            .timeout(Duration::from_secs(20))
            .build()
            .expect("http client");
        // A Bots space made before these rules gets the marker now and leaves the public room
        // list (people reach shared bots from the Bots page). Doing it again is harmless.
        if let (Some(bot), Some(space)) = (&matrix, &store.space_id) {
            if let Err(e) = bot.put_state(space, BOTS_SPACE_MARKER, "", json!({})).await {
                eprintln!("bots: couldn't mark the Bots space: {e}");
            }
            if let Err(e) = bot
                .call(
                    reqwest::Method::PUT,
                    &format!("/directory/list/room/{}", enc(space)),
                    Some(json!({ "visibility": "private" })),
                )
                .await
            {
                eprintln!("bots: couldn't unlist the Bots space: {e}");
            }
        }
        let games_room = games_room(std::env::var("SPEAR_GAMES_ROOM").ok(), &host);
        let changes = changes::Changes::from_env(
            &std::env::var("SPEAR_API_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".into()),
        );
        if changes.is_none() {
            eprintln!("bots: SPEAR_CHANGEDETECTION_URL is empty; the page change bot is off");
        }
        Arc::new(Self {
            matrix,
            steam_key,
            host,
            http,
            web: web::client(),
            changes,
            store_ok,
            games_room,
            games_room_id: Mutex::new(None),
            file,
            store: Mutex::new(store),
        })
    }

    fn check_store(&self) -> Result<(), ApiError> {
        if !self.store_ok {
            return Err(err(
                StatusCode::SERVICE_UNAVAILABLE,
                "the tracker list couldn't be read, so nothing can be changed",
            ));
        }
        Ok(())
    }

    async fn save(&self, store: &Store) -> Result<(), ApiError> {
        self.check_store()?;
        let tmp = self.file.with_extension("json.tmp");
        let text = serde_json::to_vec_pretty(store).expect("serializable");
        tokio::fs::write(&tmp, text).await.map_err(|e| {
            err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("save failed: {e}"),
            )
        })?;
        tokio::fs::rename(&tmp, &self.file).await.map_err(|e| {
            err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("save failed: {e}"),
            )
        })
    }

    fn bot(&self) -> Result<&Matrix, ApiError> {
        self.matrix.as_ref().ok_or_else(|| {
            err(
                StatusCode::SERVICE_UNAVAILABLE,
                "bots aren't set up on this server yet",
            )
        })
    }

    /// One tracker by id.
    pub async fn tracker(&self, id: &str) -> Option<Tracker> {
        self.store
            .lock()
            .await
            .trackers
            .iter()
            .find(|t| t.id == id)
            .cloned()
    }

    /// All trackers of one kind, paused ones too.
    pub async fn all(&self, kind: &str) -> Vec<Tracker> {
        self.store
            .lock()
            .await
            .trackers
            .iter()
            .filter(|t| t.kind == kind)
            .cloned()
            .collect()
    }

    pub fn store_ok(&self) -> bool {
        self.store_ok
    }

    /// Active (not paused) trackers of one kind, for the workers.
    pub async fn active(&self, kind: &str) -> Vec<Tracker> {
        self.store
            .lock()
            .await
            .trackers
            .iter()
            .filter(|t| t.kind == kind && !t.paused)
            .cloned()
            .collect()
    }

    /// The Bots space (created by the bot the first time it's needed). Anyone may join it, but
    /// it isn't in the public room list. It carries BOTS_SPACE_MARKER so the web app keeps it out of the
    /// sidebar: its rooms are reached from the Bots page instead.
    async fn space(&self, store: &mut Store) -> Result<String, ApiError> {
        if let Some(id) = &store.space_id {
            return Ok(id.clone());
        }
        self.check_store()?;
        let bot = self.bot()?;
        let id = bot
            .create_room(json!({
                "name": "Bots",
                "topic": "Trackers people set up on the Bots page. Shared ones show up here.",
                "creation_content": { "type": "m.space" },
                "preset": "public_chat",
                // Not in the public room list: shared bots are reached from the Bots page.
                "visibility": "private",
                "power_level_content_override": { "users": { bot.user_id.clone(): 100 }, "events_default": 100, "invite": 100 },
                "initial_state": [{ "type": BOTS_SPACE_MARKER, "state_key": "", "content": {} }]
            }))
            .await
            .map_err(|e| err(StatusCode::BAD_GATEWAY, &format!("couldn't create the Bots space: {e}")))?;
        store.space_id = Some(id.clone());
        self.save(store).await?;
        Ok(id)
    }

    /// Show or hide a tracker room inside the Bots space.
    async fn link_space(
        &self,
        store: &mut Store,
        room: &str,
        shared: bool,
    ) -> Result<(), ApiError> {
        let space = self.space(store).await?;
        let bot = self.bot()?;
        let via = json!({ "via": [self.host.clone()] });
        let (child, parent) = if shared {
            (via.clone(), via)
        } else {
            (json!({}), json!({}))
        };
        bot.put_state(&space, "m.space.child", room, child)
            .await
            .map_err(|e| err(StatusCode::BAD_GATEWAY, &e))?;
        bot.put_state(room, "m.space.parent", &space, parent)
            .await
            .map_err(|e| err(StatusCode::BAD_GATEWAY, &e))?;
        Ok(())
    }

    /// Changes one setting of a tracker and saves it (the workers use this to remember state).
    pub async fn set_config(&self, id: &str, key: &str, value: Value) {
        let mut store = self.store.lock().await;
        let Some(t) = store.trackers.iter_mut().find(|t| t.id == id) else {
            return;
        };
        t.config[key] = value;
        if let Err(e) = self.save(&store).await {
            eprintln!("bots: {}", e.1 .0["error"]);
        }
    }

    /// Posts a game request from the Games page to the admins.
    pub async fn game_request(
        &self,
        admins: &[String],
        from: &str,
        name: &str,
        url: &str,
    ) -> Result<(), ApiError> {
        let text = format!("🎮 Game request from {from}: {name} {url}");
        let html = format!(
            "🎮 <b>Game request</b> from {}: <b>{}</b> · <a href=\"{}\">{}</a>",
            user_link(from),
            escape_html(name),
            escape_html(url),
            escape_html(url)
        );
        self.tell_admins(admins, &text, &html).await
    }

    /// Posts to the admins' private "Game requests" room and mentions them, creating the room the
    /// first time. The admins are invited every time (harmless if they're already in), so someone
    /// added to SPEAR_ADMINS later gets the room too.
    pub async fn tell_admins(
        &self,
        admins: &[String],
        text: &str,
        html: &str,
    ) -> Result<(), ApiError> {
        let bot = self.bot()?;
        let room = {
            let mut store = self.store.lock().await;
            match store.requests_room.clone() {
                Some(r) => r,
                None => {
                    self.check_store()?;
                    let r = bot
                        .create_room(json!({
                            "name": "Game requests",
                            "topic": "Games people asked for on the Games page.",
                            "preset": "private_chat",
                            "invite": admins,
                            "power_level_content_override": { "users": { bot.user_id.clone(): 100 }, "invite": 100, "state_default": 100 }
                        }))
                        .await
                        .map_err(|e| err(StatusCode::BAD_GATEWAY, &format!("couldn't create the requests room: {e}")))?;
                    store.requests_room = Some(r.clone());
                    self.save(&store).await?;
                    r
                }
            }
        };
        let send_error = |e: String| {
            err(
                StatusCode::BAD_GATEWAY,
                &format!("couldn't send it to the admins: {e}"),
            )
        };
        for m in bot.members(&room).await.map_err(send_error)? {
            if m != bot.user_id && !admins.contains(&m) {
                bot.kick(&room, &m, "No longer an admin")
                    .await
                    .map_err(send_error)?;
            }
        }
        for a in admins {
            let _ = bot.invite(&room, a).await;
        }
        let pills: Vec<String> = admins.iter().map(|a| user_link(a)).collect();
        let text = format!("{text} ({})", admins.join(", "));
        let html = format!("{html}<br>{}", pills.join(" "));
        bot.message(&room, &text, &html, admins)
            .await
            .map_err(send_error)
    }

    /// Someone's display name, or the username part of their Matrix id.
    pub async fn display_name(&self, user: &str) -> String {
        let local = user
            .trim_start_matches('@')
            .split(':')
            .next()
            .unwrap_or(user)
            .to_string();
        let Some(bot) = &self.matrix else {
            return local;
        };
        let profile = bot
            .call(
                reqwest::Method::GET,
                &format!("/profile/{}/displayname", enc(user)),
                None,
            )
            .await
            .unwrap_or(Value::Null);
        let name: String = profile["displayname"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .filter(|c| !c.is_control())
            .collect();
        if name.trim().is_empty() {
            local
        } else {
            name.trim().to_string()
        }
    }

    /// Posts in the game announcements room (#games unless SPEAR_GAMES_ROOM says otherwise).
    /// The first time (after each spear-api start, or after a post failed) the bot joins the room
    /// and takes the name "Game servers" there. It doesn't join before every post: a repeat join
    /// can rewrite its membership with the account name and undo that.
    /// `notify`: a normal message (people get notified as for any chat message) rather than a
    /// notice (never notifies). Says whether it was posted.
    pub async fn announce(&self, text: &str, html: &str, notify: bool) -> bool {
        let (Some(bot), Some(room)) = (&self.matrix, &self.games_room) else {
            return false;
        };
        let mut joined = self.games_room_id.lock().await;
        if joined.is_none() {
            let room_id = match bot
                .call(
                    reqwest::Method::POST,
                    &format!("/join/{}", enc(room)),
                    Some(json!({})),
                )
                .await
            {
                Ok(v) => v["room_id"].as_str().unwrap_or(room).to_string(),
                Err(e) => {
                    eprintln!("games: can't join {room} to post game server news: {e}");
                    return false;
                }
            };
            // The bot account also runs people's Steam bots ("Kai's Steam"), so it keeps its
            // account name and is called "Game servers" in this room only.
            let member = json!({ "membership": "join", "displayname": GAMES_BOT_NAME });
            if let Err(e) = bot
                .put_state(&room_id, "m.room.member", &bot.user_id, member)
                .await
            {
                eprintln!("games: couldn't set the bot's name in {room}: {e}");
            }
            *joined = Some(room_id);
        }
        let room_id = joined.clone().unwrap_or_default();
        let sent = if notify {
            bot.message(&room_id, text, html, &[]).await
        } else {
            bot.notice(&room_id, text, html).await
        };
        if let Err(e) = sent {
            eprintln!("games: posting in {room} failed: {e}");
            *joined = None; // join again next time (e.g. the bot was removed)
            return false;
        }
        true
    }

    /// Posts a notice; false when it couldn't be sent.
    pub async fn post(&self, room: &str, text: &str, html: &str) -> bool {
        let Some(bot) = &self.matrix else {
            return false;
        };
        if let Err(e) = bot.notice(room, text, html).await {
            eprintln!("bots: posting to {room} failed: {e}");
            return false;
        }
        true
    }
}

#[cfg(test)]
impl Bots {
    pub fn for_tests(host: &str) -> Self {
        Self {
            matrix: None,
            steam_key: None,
            host: host.into(),
            http: reqwest::Client::new(),
            web: reqwest::Client::new(),
            changes: None,
            store_ok: true,
            games_room: None,
            games_room_id: Mutex::new(None),
            file: PathBuf::from("/nonexistent/bots.json"),
            store: Mutex::new(Store::default()),
        }
    }
}

fn clean_name(name: &str) -> Result<String, ApiError> {
    let name: String = name.trim().chars().filter(|c| !c.is_control()).collect();
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        return Err(err(
            StatusCode::BAD_REQUEST,
            &format!("give the bot a name of 1-{MAX_NAME_CHARS} characters"),
        ));
    }
    Ok(name)
}

/// A Steam bot is named after the person who adds it: "Kai's Steam" (display name, or the
/// username part of their Matrix id), kept within the 40-character limit.
fn steam_bot_name(display: Option<&str>, user: &str) -> String {
    let local = user
        .trim_start_matches('@')
        .split(':')
        .next()
        .unwrap_or(user);
    let who: String = display
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .unwrap_or(local)
        .chars()
        .filter(|c| !c.is_control())
        .collect();
    let who: String = who
        .chars()
        .take(MAX_NAME_CHARS - "'s Steam".len())
        .collect();
    format!("{}'s Steam", who.trim_end())
}

pub(crate) fn new_id() -> String {
    let mut b = [0u8; 8];
    rand::rng().fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn catalog(bots: &Bots) -> Value {
    json!([
        {
            "kind": "steam",
            "name": "Steam",
            "description": "Posts when someone starts or stops a Steam game, and a Join link when they open a lobby (in games that use Steam lobbies).",
            "available": bots.matrix.is_some() && bots.steam_key.is_some(),
        },
        {
            "kind": "web",
            "name": "Web page watcher",
            "description": "Checks a web page every 15 minutes and posts when a word or phrase shows up or goes away, like \"in stock\" or \"sold out\".",
            "available": bots.matrix.is_some(),
        },
        {
            "kind": "changes",
            "name": "Page changes",
            "description": "Checks a web page (or one part of it) and posts what changed: new lines, removed lines, a price that moved.",
            "available": bots.matrix.is_some() && bots.changes.is_some(),
        }
    ])
}

/// What the Bots page shows: the catalog, your trackers, and other people's shared ones.
pub async fn list(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let mut store = app.bots.store.lock().await;
    // First visit after the bot is set up: create the Bots space so everyone gets it.
    if app.bots.store_ok() && app.bots.matrix.is_some() && store.space_id.is_none() {
        if let Err(e) = app.bots.space(&mut store).await {
            eprintln!("bots: {}", e.1 .0["error"]);
        }
    }
    let mine: Vec<Value> = store
        .trackers
        .iter()
        .filter(|t| t.owner == user)
        .map(Tracker::public)
        .collect();
    let shared: Vec<Value> = store
        .trackers
        .iter()
        .filter(|t| t.owner != user && t.visibility == Visibility::Shared)
        .map(Tracker::public)
        .collect();
    Ok(Json(json!({
        "ready": app.bots.matrix.is_some(),
        "bot_user": app.bots.matrix.as_ref().map(|m| m.user_id.clone()),
        "space_id": store.space_id,
        "catalog": catalog(&app.bots),
        "mine": mine,
        "shared": shared,
        "max_per_user": MAX_PER_USER,
    })))
}

#[derive(Deserialize)]
pub struct CreateRequest {
    kind: String,
    name: String,
    visibility: Visibility,
    #[serde(default)]
    config: Value,
}

pub async fn create(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<CreateRequest>,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let bots = &app.bots;
    bots.check_store()?;
    let bot = bots.bot()?;
    // Steam bots are named after whoever adds them and are always open to everyone; other bots
    // take the name and privacy chosen on the Bots page.
    let steam = req.kind == "steam";
    let name = if steam {
        let profile = bot
            .call(
                reqwest::Method::GET,
                &format!("/profile/{}/displayname", enc(&user)),
                None,
            )
            .await
            .unwrap_or(Value::Null);
        steam_bot_name(profile["displayname"].as_str(), &user)
    } else {
        clean_name(&req.name)?
    };
    let visibility = if steam {
        Visibility::Shared
    } else {
        req.visibility
    };
    {
        let store = bots.store.lock().await;
        if store.trackers.iter().filter(|t| t.owner == user).count() >= MAX_PER_USER {
            return Err(err(
                StatusCode::BAD_REQUEST,
                &format!("you can have up to {MAX_PER_USER} trackers; delete one first"),
            ));
        }
    }

    let (config, topic, intro) = match req.kind.as_str() {
        "steam" => {
            let key = bots.steam_key.as_deref().ok_or_else(|| {
                err(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "the Steam bot isn't set up yet",
                )
            })?;
            let input = req.config["profile"].as_str().unwrap_or_default();
            let player = steam::resolve_player(&bots.http, key, input).await?;
            let topic = format!("Steam activity of {}", player.persona);
            let intro = format!(
                "I'll post here when {} starts or stops a Steam game, and a Join link when they open a lobby. \
                 Their Steam profile and game details must stay public for this to work.",
                player.persona
            );
            (
                json!({ "steam_id": player.steam_id, "persona": player.persona }),
                topic,
                intro,
            )
        }
        "web" => web::setup(bots, &req.config).await?,
        "changes" => changes::setup(bots, &req.config).await?,
        _ => return Err(err(StatusCode::BAD_REQUEST, "unknown bot")),
    };

    let room_id = bot
        .create_room(json!({
            "name": name,
            "topic": topic,
            "preset": "private_chat",
            "invite": [user],
            "initial_state": [
                { "type": "m.room.history_visibility", "state_key": "", "content": { "history_visibility": "shared" } },
                { "type": "m.room.guest_access", "state_key": "", "content": { "guest_access": "forbidden" } },
                { "type": "io.spear.tracker", "state_key": "", "content": { "kind": req.kind } }
            ],
            // Only the bot can invite, kick or change settings; the owner can still chat.
            "power_level_content_override": {
                "users": { bot.user_id.clone(): 100, user.clone(): 50 },
                "users_default": 0, "events_default": 0, "state_default": 100,
                "invite": 100, "kick": 100, "ban": 100, "redact": 50
            }
        }))
        .await
        .map_err(|e| err(StatusCode::BAD_GATEWAY, &format!("couldn't create the room: {e}")))?;

    // The name people gave this bot, shown on its messages in this room.
    let _ = bot
        .put_state(
            &room_id,
            "m.room.member",
            &bot.user_id,
            json!({ "membership": "join", "displayname": name }),
        )
        .await;

    let mut tracker = Tracker {
        id: new_id(),
        kind: req.kind.clone(),
        owner: user,
        name: name.clone(),
        visibility,
        room_id: room_id.clone(),
        paused: false,
        created: now(),
        config,
    };
    if tracker.kind == "changes" {
        if let Err(e) = changes::attach(bots, &mut tracker).await {
            let _ = bot.leave(&room_id).await;
            return Err(e);
        }
    }
    {
        let mut store = bots.store.lock().await;
        if tracker.visibility == Visibility::Shared {
            bots.link_space(&mut store, &room_id, true).await?;
        }
        store.trackers.push(tracker.clone());
        bots.save(&store).await?;
    }
    bots.post(
        &room_id,
        &format!("Hi! I'm {name}. {intro}"),
        &format!(
            "Hi! I'm <b>{}</b>. {}",
            escape_html(&name),
            escape_html(&intro)
        ),
    )
    .await;
    Ok(Json(tracker.public()))
}

#[derive(Deserialize)]
pub struct UpdateRequest {
    name: Option<String>,
    visibility: Option<Visibility>,
    paused: Option<bool>,
}

pub async fn update(
    State(app): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<UpdateRequest>,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let bots = &app.bots;
    let bot = bots.bot()?;
    let mut store = bots.store.lock().await;
    let idx = store
        .trackers
        .iter()
        .position(|t| t.id == id)
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "no such tracker"))?;
    if store.trackers[idx].owner != user {
        return Err(err(
            StatusCode::FORBIDDEN,
            "only the person who set up this tracker can change it",
        ));
    }
    let room = store.trackers[idx].room_id.clone();
    // Steam bots keep the name they were given and are shared; one made private before that rule
    // can still be shared, but not renamed or made private again.
    if store.trackers[idx].kind == "steam"
        && (req.name.is_some() || req.visibility == Some(Visibility::Private))
    {
        return Err(err(
            StatusCode::BAD_REQUEST,
            "Steam bots are named after you and open to everyone",
        ));
    }

    if let Some(name) = req.name {
        let name = clean_name(&name)?;
        bot.put_state(&room, "m.room.name", "", json!({ "name": name }))
            .await
            .map_err(|e| err(StatusCode::BAD_GATEWAY, &e))?;
        let _ = bot
            .put_state(
                &room,
                "m.room.member",
                &bot.user_id,
                json!({ "membership": "join", "displayname": name }),
            )
            .await;
        store.trackers[idx].name = name;
    }
    if let Some(vis) = req.visibility {
        if vis != store.trackers[idx].visibility {
            if vis == Visibility::Private {
                // "Only me" from now on: remove everyone except the owner.
                let owner = store.trackers[idx].owner.clone();
                let still_shared = || {
                    err(
                        StatusCode::BAD_GATEWAY,
                        "couldn't remove everyone, still shared: try again",
                    )
                };
                let mut recheck = false;
                for m in bot.members(&room).await.map_err(|_| still_shared())? {
                    if m != owner && m != bot.user_id {
                        if let Err(e) = bot.kick(&room, &m, "This tracker was made private").await {
                            // A person may have left since we listed the room.
                            let message = e.to_ascii_lowercase();
                            if !message.contains("not in room")
                                && !message.contains("not in the room")
                            {
                                recheck = true;
                            }
                        }
                    }
                }
                if recheck {
                    let members = bot.members(&room).await.map_err(|_| still_shared())?;
                    if members.iter().any(|m| m != &owner && m != &bot.user_id) {
                        return Err(still_shared());
                    }
                }
            }
            bots.link_space(&mut store, &room, vis == Visibility::Shared)
                .await?;
            store.trackers[idx].visibility = vis;
        }
    }
    if let Some(p) = req.paused {
        if let (Some(c), Some(uuid)) = (&bots.changes, store.trackers[idx].config["watch"].as_str())
        {
            c.set_paused(uuid, p)
                .await
                .map_err(|e| err(StatusCode::BAD_GATEWAY, &e))?;
        }
        store.trackers[idx].paused = p;
    }
    let t = store.trackers[idx].clone();
    bots.save(&store).await?;
    Ok(Json(t.public()))
}

pub async fn remove(
    State(app): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let bots = &app.bots;
    let bot = bots.bot()?;
    let mut store = bots.store.lock().await;
    let idx = store
        .trackers
        .iter()
        .position(|t| t.id == id)
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "no such tracker"))?;
    if store.trackers[idx].owner != user && !app.auth.is_admin(&user) {
        return Err(err(
            StatusCode::FORBIDDEN,
            "only the person who set up this tracker can delete it",
        ));
    }
    // Everyone out of the room first: if that fails, the tracker stays, so it can be deleted again.
    let room = store.trackers[idx].room_id.clone();
    bot.empty_room(&room, "This tracker was deleted")
        .await
        .map_err(|e| {
            err(
                StatusCode::BAD_GATEWAY,
                &format!("couldn't close the tracker's room, please try again: {e}"),
            )
        })?;
    let t = store.trackers.remove(idx);
    if t.visibility == Visibility::Shared {
        let _ = bots.link_space(&mut store, &t.room_id, false).await;
    }
    bots.save(&store).await?;
    drop(store);
    // A watch that can't be deleted now is removed by changes.rs's next sweep.
    if let (Some(c), Some(uuid)) = (&bots.changes, t.config["watch"].as_str()) {
        if let Err(e) = c.delete(uuid).await {
            eprintln!("bots: couldn't delete watch of tracker {}: {e}", t.id);
        }
    }
    let _ = bot.leave(&t.room_id).await;
    Ok(Json(json!({ "deleted": t.id })))
}

/// Join someone's shared tracker (or re-join your own): the bot sends you an invite.
pub async fn join(
    State(app): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let bots = &app.bots;
    let bot = bots.bot()?;
    let t = {
        let store = bots.store.lock().await;
        store
            .trackers
            .iter()
            .find(|t| t.id == id)
            .cloned()
            .ok_or_else(|| err(StatusCode::NOT_FOUND, "no such tracker"))?
    };
    if t.owner != user && t.visibility != Visibility::Shared {
        return Err(err(StatusCode::NOT_FOUND, "no such tracker"));
    }
    // Already in or invited: invite fails, which is fine.
    let invited = bot.invite(&t.room_id, &user).await;
    if t.owner != user {
        // The owner may have made it private or deleted it while the invite was in flight.
        let store = bots.store.lock().await;
        if !store
            .trackers
            .iter()
            .any(|t| t.id == id && t.visibility == Visibility::Shared)
        {
            if let Err(e) = bot
                .kick(&t.room_id, &user, "This tracker is no longer shared")
                .await
            {
                eprintln!("bots: couldn't revoke invite to {}: {e}", t.room_id);
            }
            return Err(err(
                StatusCode::FORBIDDEN,
                "this tracker is no longer shared",
            ));
        }
    }
    if let Err(e) = invited {
        if !bot
            .members(&t.room_id)
            .await
            .is_ok_and(|members| members.contains(&user))
        {
            return Err(err(
                StatusCode::BAD_GATEWAY,
                &format!("couldn't invite you: {e}"),
            ));
        }
    }
    Ok(Json(json!({ "room_id": t.room_id })))
}

#[derive(Deserialize)]
pub struct SteamJoin {
    app: Option<String>,
    lobby: Option<String>,
    id: Option<String>,
    server: Option<String>,
}

/// "Join lobby" links in chat point here (chat only links http/https); this hands off to Steam.
pub async fn steam_join(Query(q): Query<SteamJoin>) -> Response {
    fn digits(s: &Option<String>) -> Option<&str> {
        s.as_deref()
            .filter(|v| !v.is_empty() && v.len() <= 20 && v.bytes().all(|b| b.is_ascii_digit()))
    }
    if let (Some(app), Some(lobby), Some(id)) = (digits(&q.app), digits(&q.lobby), digits(&q.id)) {
        return Redirect::to(&format!("steam://joinlobby/{app}/{lobby}/{id}")).into_response();
    }
    if let Some(server) = q.server.as_deref().filter(|s| {
        s.len() <= 32
            && s.bytes()
                .all(|b| b.is_ascii_digit() || b == b'.' || b == b':')
    }) {
        return Redirect::to(&format!("steam://connect/{server}")).into_response();
    }
    (StatusCode::BAD_REQUEST, "not a valid Steam join link").into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// A chat server that answers each request with what `answer` gives for its first line, and
    /// passes those lines on.
    fn chat_server(
        answer: fn(&str) -> (u16, &'static str),
    ) -> (String, std::sync::mpsc::Receiver<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut buf = [0; 8192];
                let n = stream.read(&mut buf).unwrap();
                let text = String::from_utf8_lossy(&buf[..n]).to_string();
                let line = text.lines().next().unwrap_or_default().to_string();
                let (status, body) = answer(&line);
                let _ = tx.send(line); // before the answer, so the test sees every request
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} x\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        (addr, rx)
    }

    const MEMBERS: &str = r#"{"chunk":[
        {"state_key":"@bot:chat.example","content":{"membership":"join"}},
        {"state_key":"@kai:chat.example","content":{"membership":"join"}},
        {"state_key":"@mia:chat.example","content":{"membership":"leave"}},
        {"state_key":"@lee:chat.example","content":{"membership":"invite"}}]}"#;
    const WHOAMI: (u16, &str) = (200, r#"{"user_id":"@bot:chat.example"}"#);
    const DOWN: (u16, &str) = (503, r#"{"errcode":"M_UNKNOWN","error":"down"}"#);
    const DENIED: (u16, &str) = (403, r#"{"errcode":"M_FORBIDDEN","error":"no"}"#);

    async fn empty_room(answer: fn(&str) -> (u16, &'static str)) -> (Result<(), String>, usize) {
        let (addr, lines) = chat_server(answer);
        let bot = Matrix::connect(&addr, "t".into()).await.unwrap();
        let result = bot.empty_room("!room:chat.example", "gone").await;
        let kicks = lines.try_iter().filter(|l| l.contains("/kick")).count();
        (result, kicks)
    }

    #[tokio::test]
    async fn empties_a_room() {
        let (result, kicks) = empty_room(|line| match line {
            l if l.contains("whoami") => WHOAMI,
            l if l.contains("/members") => (200, MEMBERS),
            _ => (200, "{}"),
        })
        .await;
        assert_eq!((result, kicks), (Ok(()), 2));
    }

    #[tokio::test]
    async fn an_outage_while_emptying_a_room_is_an_error() {
        let (result, kicks) = empty_room(|line| match line {
            l if l.contains("whoami") => WHOAMI,
            _ => DOWN,
        })
        .await;
        assert!(result.is_err());
        assert_eq!(kicks, 0);
        let (result, _) = empty_room(|line| match line {
            l if l.contains("whoami") => WHOAMI,
            l if l.contains("/members") => (200, MEMBERS),
            _ => DOWN,
        })
        .await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn a_room_the_bot_is_not_in_counts_as_empty() {
        let (result, _) = empty_room(|line| match line {
            l if l.contains("whoami") => WHOAMI,
            _ => DENIED,
        })
        .await;
        assert_eq!(result, Ok(()));
        // Someone who left in the meantime can't be removed any more.
        let (result, kicks) = empty_room(|line| match line {
            l if l.contains("whoami") => WHOAMI,
            l if l.contains("/members") => (200, MEMBERS),
            _ => DENIED,
        })
        .await;
        assert_eq!((result, kicks), (Ok(()), 2));
    }

    #[tokio::test]
    async fn post_says_whether_it_was_sent() {
        let mut bots = Bots::for_tests("chat.example");
        assert!(!bots.post("!room:chat.example", "hi", "hi").await);
        for (answer, sent) in [
            (
                (|l| if l.contains("whoami") { WHOAMI } else { DOWN }) as fn(&str) -> _,
                false,
            ),
            (
                |l| {
                    if l.contains("whoami") {
                        WHOAMI
                    } else {
                        (200, "{}")
                    }
                },
                true,
            ),
        ] {
            let (addr, _lines) = chat_server(answer);
            bots.matrix = Some(Matrix::connect(&addr, "t".into()).await.unwrap());
            assert_eq!(bots.post("!room:chat.example", "hi", "hi").await, sent);
        }
    }

    #[tokio::test]
    async fn save_refuses_unreadable_store() {
        let mut bots = Bots::for_tests("chat.example");
        bots.store_ok = false;
        let e = bots.save(&Store::default()).await.unwrap_err();
        assert_eq!(e.0, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            e.1 .0["error"],
            "the tracker list couldn't be read, so nothing can be changed"
        );
    }

    #[tokio::test]
    async fn unreadable_store_preserves_existing_file() {
        let mut bots = Bots::for_tests("chat.example");
        bots.store_ok = false;
        bots.file = std::env::temp_dir().join(format!("bots-{}.json", new_id()));
        std::fs::write(&bots.file, "{invalid").unwrap();
        let result = bots.save(&Store::default()).await;
        let contents = std::fs::read_to_string(&bots.file).unwrap();
        std::fs::remove_file(&bots.file).unwrap();
        assert_eq!(result.unwrap_err().0, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(contents, "{invalid");
    }

    #[tokio::test]
    async fn space_refuses_unreadable_store() {
        let mut bots = Bots::for_tests("chat.example");
        bots.store_ok = false;
        let mut store = Store::default();
        let e = bots.space(&mut store).await.unwrap_err();
        assert_eq!(e.0, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            e.1 .0["error"],
            "the tracker list couldn't be read, so nothing can be changed"
        );
        assert!(store.space_id.is_none());
    }

    #[test]
    fn games_room_setting() {
        assert_eq!(
            games_room(None, "chat.example").as_deref(),
            Some("#games:chat.example")
        );
        assert_eq!(
            games_room(Some(" #games:chat.example ".into()), "chat.example").as_deref(),
            Some("#games:chat.example")
        );
        assert_eq!(games_room(Some("".into()), "chat.example"), None);
    }

    #[test]
    fn steam_bot_names() {
        assert_eq!(
            steam_bot_name(Some("Kai"), "@kai:chat.example"),
            "Kai's Steam"
        );
        assert_eq!(
            steam_bot_name(Some("  "), "@kai:chat.example"),
            "kai's Steam"
        );
        assert_eq!(steam_bot_name(None, "@kai:chat.example"), "kai's Steam");
        let long = steam_bot_name(Some(&"é".repeat(60)), "@x:y");
        assert!(long.chars().count() <= MAX_NAME_CHARS && long.ends_with("'s Steam"));
    }
}

#[cfg(test)]
mod more_tests {
    use super::*;

    #[test]
    fn enc_percent_encodes_non_unreserved_bytes() {
        assert_eq!(enc("!room:one"), "%21room%3Aone");
        assert_eq!(enc("Az09-_.~"), "Az09-_.~");
        assert_eq!(enc("é"), "%C3%A9");
    }

    #[test]
    fn clean_name_trims_and_removes_control_characters() {
        assert_eq!(clean_name("  Watch\u{0007}list  ").unwrap(), "Watchlist");
        assert_eq!(clean_name("  Tracker Name  ").unwrap(), "Tracker Name");
    }

    #[test]
    fn clean_name_rejects_empty_whitespace_and_names_over_limit() {
        assert!(clean_name("").is_err());
        assert!(clean_name(" \t\n ").is_err());
        assert!(clean_name(&"x".repeat(MAX_NAME_CHARS + 1)).is_err());
    }
}
