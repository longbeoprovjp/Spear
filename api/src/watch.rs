//! Watch Together cleanup: a Watch Together room is a temporary call, so it is deleted once
//! everyone has left. The Watch page invites the cleanup bot (SPEAR_WATCHBOT_TOKEN, a server
//! admin account) into each watch room. Every 20 seconds the bot looks at the rooms it is in:
//!
//! - someone in the call (an unexpired `org.matrix.msc3401.call.member` state event): keep;
//! - the call was used and has been empty for EMPTY_GRACE: delete;
//! - nobody ever joined the call and the room is older than UNUSED_GRACE: delete.
//!
//! "Delete" = make every person leave (`!admin users force-leave-room`, a normal leave their apps
//! see), then take the room out of its space (if the bot may) and ban it
//! (`!admin rooms moderation ban-room`), which blocks rejoining. continuwuity has no command that
//! erases a room's data; the room's (encrypted) history stays in the server's database.
//! The bot only ever acts on rooms carrying the `io.spear.watch_room` marker. It also stays in
//! spaces it is invited to (made a moderator there, it can take deleted rooms out of the space's
//! room list) and leaves any other room it is invited to. It never touches the admin room.

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::{bots::enc, bots::Matrix, err, ApiError, AppState};

const WATCH_ROOM_STATE: &str = "io.spear.watch_room";
const CALL_MEMBER: &str = "org.matrix.msc3401.call.member";
/// matrix-js-sdk's default when a membership names no expiry.
const DEFAULT_EXPIRES_MS: u64 = 4 * 60 * 60 * 1000;
const EMPTY_GRACE_MS: u64 = 2 * 60 * 1000;
const UNUSED_GRACE_MS: u64 = 30 * 60 * 1000;
const TICK: Duration = Duration::from_secs(20);
/// Don't repeat a ban command for the same room more often than this.
const RETRY: Duration = Duration::from_secs(5 * 60);

/// Most uploads remembered per room (more are still played, just not cleaned up).
const MAX_UPLOADS_PER_ROOM: usize = 200;

pub struct WatchBot {
    pub matrix: Option<Matrix>,
    /// Videos uploaded into each watch room (room id -> mxc URLs), deleted with the room. The Watch
    /// page reports them: in encrypted rooms the bot can't read which files were shared.
    uploads: Mutex<HashMap<String, Vec<String>>>,
    uploads_file: PathBuf,
}

impl WatchBot {
    /// Written next to the real file first: a save that is cut off must not cost us the old list.
    async fn save_uploads(&self, uploads: &HashMap<String, Vec<String>>) {
        if let Ok(text) = serde_json::to_string(uploads) {
            let temp_file = self.uploads_file.with_extension("json.tmp");
            if let Err(e) = tokio::fs::write(&temp_file, text).await {
                eprintln!("watch: can't save {}: {e}", self.uploads_file.display());
                return;
            }
            if let Err(e) = tokio::fs::rename(&temp_file, &self.uploads_file).await {
                eprintln!("watch: can't save {}: {e}", self.uploads_file.display());
            }
        }
    }

    pub async fn load(matrix_addr: &str, dir: &str) -> Arc<Self> {
        let uploads_file = PathBuf::from(dir).join("watch-uploads.json");
        let uploads = read_uploads(&uploads_file);
        let matrix = match std::env::var("SPEAR_WATCHBOT_TOKEN")
            .ok()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
        {
            None => {
                eprintln!("watch: SPEAR_WATCHBOT_TOKEN not set; empty Watch Together rooms are not deleted");
                None
            }
            Some(token) => {
                let mut signed_in = None;
                for attempt in 1..=40 {
                    match Matrix::connect(matrix_addr, token.clone()).await {
                        Ok(m) => {
                            eprintln!("watch: signed in as {}", m.user_id);
                            signed_in = Some(m);
                            break;
                        }
                        // The server answered and doesn't know the token: trying again won't help.
                        Err(e)
                            if e.starts_with("401 ")
                                || e.starts_with("403 ")
                                || e.contains("M_UNKNOWN_TOKEN") =>
                        {
                            eprintln!("watch: bot token refused, cleanup is off: {e}");
                            break;
                        }
                        Err(e) if attempt == 40 => {
                            eprintln!("watch: sign-in failed, cleanup is off: {e}")
                        }
                        Err(_) => tokio::time::sleep(Duration::from_secs(3)).await,
                    }
                }
                signed_in
            }
        };
        Arc::new(Self {
            matrix,
            uploads: Mutex::new(uploads),
            uploads_file,
        })
    }
}

/// The saved list. A file we can't use is kept as `.broken`, or the next upload would overwrite it.
fn read_uploads(file: &std::path::Path) -> HashMap<String, Vec<String>> {
    match std::fs::read_to_string(file) {
        Ok(text) => match serde_json::from_str(&text) {
            Ok(uploads) => uploads,
            Err(e) => {
                eprintln!("watch: can't parse {}: {e}", file.display());
                let broken_file = file.with_extension("json.broken");
                if let Err(rename_error) = std::fs::rename(file, &broken_file) {
                    eprintln!("watch: can't rename {}: {rename_error}", file.display());
                }
                HashMap::new()
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => HashMap::new(),
        Err(e) => {
            eprintln!("watch: can't read {}: {e}", file.display());
            let broken_file = file.with_extension("json.broken");
            if let Err(rename_error) = std::fs::rename(file, &broken_file) {
                eprintln!("watch: can't rename {}: {rename_error}", file.display());
            }
            HashMap::new()
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// What a watch room's call looks like right now.
#[derive(Debug, PartialEq)]
enum CallState {
    /// Someone is in the call.
    Active,
    /// The call was used; everyone left (or their membership expired) at this time.
    EmptySince(u64),
    /// Nobody ever joined the call; the room was created at this time.
    NeverUsed(u64),
}

/// When one membership (session format, or a legacy entry of a `memberships` list) stops counting.
fn expiry(m: &Value, event_ts: u64) -> u64 {
    let created = m["created_ts"].as_u64().unwrap_or(event_ts);
    created + m["expires"].as_u64().unwrap_or(DEFAULT_EXPIRES_MS)
}

/// Reads a room's full state (`GET /rooms/{id}/state`).
fn call_state(state: &[Value], now: u64) -> CallState {
    let created = state
        .iter()
        .find(|e| e["type"] == "m.room.create")
        .and_then(|e| e["origin_server_ts"].as_u64())
        .unwrap_or(0);
    let mut used = false;
    let mut last = 0;
    for e in state.iter().filter(|e| e["type"] == CALL_MEMBER) {
        used = true;
        let ts = e["origin_server_ts"].as_u64().unwrap_or(0);
        let content = &e["content"];
        let ends = match content["memberships"].as_array() {
            // Legacy format: a list of memberships per user.
            Some(list) => list.iter().map(|m| expiry(m, ts)).max().unwrap_or(ts),
            None if content.as_object().is_some_and(|o| !o.is_empty()) => expiry(content, ts),
            // Empty content = hung up.
            None => ts,
        };
        if ends > now {
            return CallState::Active;
        }
        last = last.max(ends);
    }
    if used {
        CallState::EmptySince(last)
    } else {
        CallState::NeverUsed(created)
    }
}

fn due(state: &CallState, now: u64) -> bool {
    match *state {
        CallState::Active => false,
        CallState::EmptySince(t) => now.saturating_sub(t) >= EMPTY_GRACE_MS,
        CallState::NeverUsed(t) => now.saturating_sub(t) >= UNUSED_GRACE_MS,
    }
}

fn is_watch_room(state: &[Value]) -> bool {
    state
        .iter()
        .any(|e| e["type"] == WATCH_ROOM_STATE && e["state_key"] == "")
}

fn is_space(state: &[Value]) -> bool {
    state
        .iter()
        .any(|e| e["type"] == "m.room.create" && e["content"]["type"] == "m.space")
}

async fn room_state(m: &Matrix, room: &str) -> Result<Vec<Value>, String> {
    let v = m
        .call(Method::GET, &format!("/rooms/{}/state", enc(room)), None)
        .await?;
    Ok(v.as_array().cloned().unwrap_or_default())
}

async fn admin_room(m: &Matrix) -> Result<String, String> {
    let server = m
        .user_id
        .split_once(':')
        .map(|(_, s)| s)
        .unwrap_or_default();
    let v = m
        .call(
            Method::GET,
            &format!("/directory/room/{}", enc(&format!("#admins:{server}"))),
            None,
        )
        .await?;
    v["room_id"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| "no #admins room".into())
}

/// Accept invites to watch rooms and spaces; leave any other room the bot was invited to.
async fn accept_invites(m: &Matrix, admin: Option<&str>) {
    let filter = r#"{"room":{"timeline":{"limit":1},"state":{"types":[]},"ephemeral":{"types":[]},"account_data":{"types":[]}},"presence":{"types":[]},"account_data":{"types":[]}}"#;
    let Ok(sync) = m
        .call(
            Method::GET,
            &format!("/sync?timeout=0&filter={}", enc(filter)),
            None,
        )
        .await
    else {
        return;
    };
    let Some(invites) = sync["rooms"]["invite"].as_object() else {
        return;
    };
    for room in invites.keys() {
        if Some(room.as_str()) == admin {
            // make-user-admin invites the bot here; it needs to be in to send ban-room.
            if let Err(e) = m
                .call(
                    Method::POST,
                    &format!("/join/{}", enc(room)),
                    Some(json!({})),
                )
                .await
            {
                eprintln!("watch: can't join the admin room: {e}");
            }
            continue;
        }
        if let Err(e) = m
            .call(
                Method::POST,
                &format!("/join/{}", enc(room)),
                Some(json!({})),
            )
            .await
        {
            eprintln!("watch: can't join {room}: {e}");
            let _ = m
                .call(
                    Method::POST,
                    &format!("/rooms/{}/leave", enc(room)),
                    Some(json!({})),
                )
                .await;
            continue;
        }
        let state = room_state(m, room).await.unwrap_or_default();
        if is_watch_room(&state) {
            eprintln!("watch: now looking after {room}");
        } else if is_space(&state) {
            eprintln!("watch: joined space {room}");
        } else {
            let _ = m
                .call(
                    Method::POST,
                    &format!("/rooms/{}/leave", enc(room)),
                    Some(json!({})),
                )
                .await;
            let _ = m
                .call(
                    Method::POST,
                    &format!("/rooms/{}/forget", enc(room)),
                    Some(json!({})),
                )
                .await;
        }
    }
}

async fn admin_command(
    m: &Matrix,
    admin: &str,
    txn: &mut u64,
    command: String,
) -> Result<(), String> {
    *txn += 1;
    let body = json!({ "msgtype": "m.text", "body": command });
    m.call(
        Method::PUT,
        &format!(
            "/rooms/{}/send/m.room.message/watchclean{}",
            enc(admin),
            *txn
        ),
        Some(body),
    )
    .await
    .map(|_| ())
}

/// Local users joined to the room, except the bot.
fn joined_people(state: &[Value], bot: &str) -> Vec<String> {
    let local = bot
        .split_once(':')
        .map(|(_, s)| format!(":{s}"))
        .unwrap_or_default();
    state
        .iter()
        .filter(|e| e["type"] == "m.room.member" && e["content"]["membership"] == "join")
        .filter_map(|e| e["state_key"].as_str())
        .filter(|u| *u != bot && u.ends_with(&local))
        .map(str::to_string)
        .collect()
}

/// Step 1: make everyone leave the room. A normal leave reaches their apps, which then drop the
/// room. (ban-room alone also "forgets" the room for each person straight away, so their apps
/// were never told and kept showing it.)
async fn empty_room(m: &Matrix, room: &str, state: &[Value], admin: &str, txn: &mut u64) {
    for user in joined_people(state, &m.user_id) {
        if let Err(e) = admin_command(
            m,
            admin,
            txn,
            format!("!admin users force-leave-room {user} {room}"),
        )
        .await
        {
            eprintln!("watch: couldn't remove {user} from {room}: {e}");
        }
    }
}

/// Step 2: out of its space (if the bot moderates it), then ban: blocks rejoining and removes
/// the bot too.
async fn close_room(
    m: &Matrix,
    room: &str,
    state: &[Value],
    admin: &str,
    txn: &mut u64,
) -> Result<(), String> {
    for parent in state
        .iter()
        .filter(|e| e["type"] == "m.space.parent")
        .filter_map(|e| e["state_key"].as_str())
    {
        let path = format!("/rooms/{}/state/m.space.child/{}", enc(parent), enc(room));
        if let Err(e) = m.call(Method::PUT, &path, Some(json!({}))).await {
            eprintln!("watch: couldn't take {room} out of space {parent}: {e}");
        }
    }
    admin_command(
        m,
        admin,
        txn,
        format!("!admin rooms moderation ban-room {room}"),
    )
    .await
}

/// Time between making everyone leave and banning the room, so the leaves reach people's apps.
const LEAVE_WAIT: Duration = Duration::from_secs(15);

/// Marks a deleted room's leftover files in the uploads list. The bot not being in a room is no proof
/// that the room is gone: its videos may still be playing.
const GONE: &str = "gone ";

fn failed_uploads(results: Vec<(String, Result<(), String>)>) -> Vec<String> {
    results
        .into_iter()
        .filter_map(|(mxc, result)| result.is_err().then_some(mxc))
        .collect()
}

/// Step 3: delete the videos uploaded into the room.
async fn delete_uploads(bot: &WatchBot, m: &Matrix, room: &str, admin: &str, txn: &mut u64) {
    let mut uploads = bot.uploads.lock().await;
    let Some(list) = uploads.remove(room) else {
        return;
    };
    let total = list.len();
    let mut results = Vec::with_capacity(total);
    for mxc in list {
        let result = admin_command(m, admin, txn, format!("!admin media delete --mxc {mxc}")).await;
        if let Err(e) = &result {
            eprintln!("watch: couldn't delete {mxc}: {e}");
        }
        results.push((mxc, result));
    }
    let failed = failed_uploads(results);
    eprintln!(
        "watch: deleted {} uploaded file(s) of {room}",
        total - failed.len()
    );
    if !failed.is_empty() {
        let gone = format!("{GONE}{}", room.trim_start_matches(GONE));
        uploads.entry(gone).or_default().extend(failed);
    }
    bot.save_uploads(&uploads).await;
}

async fn tick(
    bot: &WatchBot,
    m: &Matrix,
    admin: &str,
    leaving: &mut HashMap<String, Instant>,
    tried: &mut HashMap<String, Instant>,
    txn: &mut u64,
) {
    accept_invites(m, Some(admin)).await;
    let Ok(joined) = m.call(Method::GET, "/joined_rooms", None).await else {
        return;
    };
    // Rooms that are gone, with files that couldn't be deleted then.
    let pending: Vec<String> = bot
        .uploads
        .lock()
        .await
        .keys()
        .filter(|key| key.starts_with(GONE))
        .cloned()
        .collect();
    let now = now_ms();
    for room in joined["joined_rooms"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if room == admin {
            continue;
        }
        let Ok(state) = room_state(m, room).await else {
            continue;
        };
        if !is_watch_room(&state) {
            continue;
        }
        let cs = call_state(&state, now);
        if !due(&cs, now) {
            leaving.remove(room);
            continue;
        }
        if tried.get(room).is_some_and(|t| t.elapsed() < RETRY) {
            continue;
        }
        match leaving.get(room) {
            None => {
                eprintln!("watch: empty watch room {room} ({cs:?}), removing everyone");
                empty_room(m, room, &state, admin, txn).await;
                leaving.insert(room.to_string(), Instant::now());
            }
            Some(t) if t.elapsed() >= LEAVE_WAIT => {
                leaving.remove(room);
                tried.insert(room.to_string(), Instant::now());
                match close_room(m, room, &state, admin, txn).await {
                    Ok(()) => {
                        eprintln!("watch: deleting watch room {room}");
                        delete_uploads(bot, m, room, admin, txn).await;
                    }
                    Err(e) => eprintln!("watch: couldn't delete {room}: {e}"),
                }
            }
            Some(_) => {}
        }
    }
    for room in pending {
        delete_uploads(bot, m, &room, admin, txn).await;
    }
}

pub fn spawn(bot: Arc<WatchBot>) {
    tokio::spawn(async move {
        let Some(m) = bot.matrix.as_ref() else { return };
        let mut tried = HashMap::new();
        let mut leaving = HashMap::new();
        let mut txn = now_ms();
        let mut admin = None;
        loop {
            if admin.is_none() {
                match admin_room(m).await {
                    Ok(id) => admin = Some(id),
                    Err(e) => eprintln!("watch: can't find the admin room: {e}"),
                }
            }
            if let Some(a) = admin.as_deref() {
                tick(&bot, m, a, &mut leaving, &mut tried, &mut txn).await;
            }
            tokio::time::sleep(TICK).await;
        }
    });
}

/// GET /api/watch/bot: the account the Watch page invites into watch rooms (null when off).
pub async fn bot(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    app.auth.authorize(&headers).await?;
    Ok(Json(
        json!({ "user_id": app.watch.matrix.as_ref().map(|m| m.user_id.clone()) }),
    ))
}

#[derive(Deserialize)]
pub struct UploadReport {
    room_id: String,
    mxc: String,
}

/// A file must be on this server: `mxc://<our server>/<id>`.
fn local_mxc(mxc: &str, server: &str) -> bool {
    mxc.strip_prefix("mxc://")
        .and_then(|rest| rest.split_once('/'))
        .is_some_and(|(s, id)| {
            s == server
                && !id.is_empty()
                && id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        })
}

/// POST /api/watch/uploads {room_id, mxc}: the Watch page reports a video it uploaded into a
/// watch room, so the file is deleted along with the room. The reporter must be in that room.
pub async fn report_upload(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(r): Json<UploadReport>,
) -> Result<StatusCode, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let bot = &app.watch;
    let Some(m) = bot.matrix.as_ref() else {
        return Ok(StatusCode::NO_CONTENT);
    };
    let server = m
        .user_id
        .split_once(':')
        .map(|(_, s)| s)
        .unwrap_or_default();
    if !local_mxc(&r.mxc, server) {
        return Err(err(StatusCode::BAD_REQUEST, "not a file on this server"));
    }
    let room = enc(&r.room_id);
    let watch = m
        .call(
            Method::GET,
            &format!("/rooms/{room}/state/{}/", enc(WATCH_ROOM_STATE)),
            None,
        )
        .await
        .is_ok();
    let member = m
        .call(
            Method::GET,
            &format!("/rooms/{room}/state/m.room.member/{}", enc(&user)),
            None,
        )
        .await;
    if !watch || !member.is_ok_and(|c| c["membership"] == "join") {
        return Err(err(
            StatusCode::FORBIDDEN,
            "not a watch room you're in, or the cleanup bot isn't in it yet",
        ));
    }
    let mut uploads = bot.uploads.lock().await;
    let list = uploads.entry(r.room_id).or_default();
    if !list.contains(&r.mxc) && list.len() < MAX_UPLOADS_PER_ROOM {
        list.push(r.mxc);
        bot.save_uploads(&uploads).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "watch-uploads-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn watch_bot(uploads_file: PathBuf) -> WatchBot {
        WatchBot {
            matrix: None,
            uploads: Mutex::new(HashMap::new()),
            uploads_file,
        }
    }

    #[test]
    fn missing_uploads_file_returns_empty_map() {
        let dir = test_dir();
        let file = dir.join("watch-uploads.json");
        assert!(read_uploads(&file).is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn valid_uploads_file_is_read() {
        let dir = test_dir();
        let file = dir.join("watch-uploads.json");
        let uploads = HashMap::from([("room".to_string(), vec!["mxc://h/a".to_string()])]);
        std::fs::write(&file, serde_json::to_string(&uploads).unwrap()).unwrap();
        assert_eq!(read_uploads(&file), uploads);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cut_off_uploads_json_is_preserved_as_broken_file() {
        let dir = test_dir();
        let file = dir.join("watch-uploads.json");
        let content = r#"{"room":["mxc://h/a"]"#;
        std::fs::write(&file, content).unwrap();
        assert!(read_uploads(&file).is_empty());
        assert_eq!(
            std::fs::read_to_string(dir.join("watch-uploads.json.broken")).unwrap(),
            content
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wrong_shape_uploads_json_is_preserved_as_broken_file() {
        let dir = test_dir();
        let file = dir.join("watch-uploads.json");
        let content = "[1,2]";
        std::fs::write(&file, content).unwrap();
        assert!(read_uploads(&file).is_empty());
        assert_eq!(
            std::fs::read_to_string(dir.join("watch-uploads.json.broken")).unwrap(),
            content
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn failed_upload_save_leaves_old_file_unchanged() {
        let dir = test_dir();
        let file = dir.join("watch-uploads.json");
        let old_content = r#"{"old":["mxc://h/old"]}"#;
        std::fs::write(&file, old_content).unwrap();
        std::fs::create_dir(file.with_extension("json.tmp")).unwrap();
        let bot = watch_bot(file.clone());
        bot.save_uploads(&HashMap::from([(
            "new".to_string(),
            vec!["mxc://h/new".to_string()],
        )]))
        .await;
        assert_eq!(std::fs::read_to_string(&file).unwrap(), old_content);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn good_upload_save_can_be_read_back() {
        let dir = test_dir();
        let file = dir.join("watch-uploads.json");
        let bot = watch_bot(file.clone());
        let uploads = HashMap::from([("room".to_string(), vec!["mxc://h/a".to_string()])]);
        bot.save_uploads(&uploads).await;
        assert_eq!(read_uploads(&file), uploads);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_failed_uploads_stay() {
        let results = vec![
            ("mxc://h/a".to_string(), Ok(())),
            ("mxc://h/b".to_string(), Err("timeout".to_string())),
            ("mxc://h/c".to_string(), Ok(())),
            ("mxc://h/d".to_string(), Err("unavailable".to_string())),
        ];
        assert_eq!(failed_uploads(results), vec!["mxc://h/b", "mxc://h/d"]);
        assert!(failed_uploads(vec![("mxc://h/a".to_string(), Ok(()))]).is_empty());
    }

    fn member(ts: u64, content: Value) -> Value {
        json!({ "type": CALL_MEMBER, "state_key": "_@a:x_DEV", "origin_server_ts": ts, "content": content })
    }

    #[test]
    fn call_states() {
        let create = json!({ "type": "m.room.create", "state_key": "", "origin_server_ts": 1_000, "content": {} });
        assert_eq!(
            call_state(std::slice::from_ref(&create), 5_000),
            CallState::NeverUsed(1_000)
        );
        // In the call: created at 2000, expires 180 s later.
        let live = member(
            2_000,
            json!({ "created_ts": 2_000, "expires": 180_000, "device_id": "D" }),
        );
        assert_eq!(
            call_state(&[create.clone(), live.clone()], 100_000),
            CallState::Active
        );
        // Tab crashed: expired at 182 000.
        assert_eq!(
            call_state(&[create.clone(), live], 500_000),
            CallState::EmptySince(182_000)
        );
        // Hung up cleanly at 9000.
        let left = member(9_000, json!({}));
        assert_eq!(
            call_state(&[create.clone(), left.clone()], 10_000),
            CallState::EmptySince(9_000)
        );
        assert!(!due(
            &CallState::EmptySince(9_000),
            9_000 + EMPTY_GRACE_MS - 1
        ));
        assert!(due(&CallState::EmptySince(9_000), 9_000 + EMPTY_GRACE_MS));
        assert!(!due(
            &CallState::NeverUsed(1_000),
            1_000 + UNUSED_GRACE_MS - 1
        ));
        // Renewed membership: created long ago, expiry pushed forward.
        let renewed = member(50_000, json!({ "created_ts": 2_000, "expires": 900_000 }));
        assert_eq!(
            call_state(&[create, left, renewed], 800_000),
            CallState::Active
        );
    }

    #[test]
    fn people_to_remove() {
        let m = |u: &str, ms: &str| json!({ "type": "m.room.member", "state_key": u, "content": { "membership": ms } });
        let state = [
            m("@a:h", "join"),
            m("@b:h", "leave"),
            m("@bot:h", "join"),
            m("@r:other", "join"),
        ];
        assert_eq!(joined_people(&state, "@bot:h"), vec!["@a:h".to_string()]);
    }

    #[test]
    fn mxc_check() {
        assert!(local_mxc("mxc://h.example/AbC_12-x", "h.example"));
        assert!(!local_mxc("mxc://other/AbC", "h.example"));
        assert!(!local_mxc("mxc://h.example/", "h.example"));
        assert!(!local_mxc("mxc://h.example/a b\n!admin", "h.example"));
        assert!(!local_mxc("https://h.example/a", "h.example"));
    }

    #[test]
    fn marker() {
        assert!(is_watch_room(&[
            json!({ "type": WATCH_ROOM_STATE, "state_key": "", "content": { "v": 1 } })
        ]));
        assert!(!is_watch_room(&[
            json!({ "type": "m.room.name", "state_key": "", "content": {} })
        ]));
        assert!(is_space(&[
            json!({ "type": "m.room.create", "state_key": "", "content": { "type": "m.space" } })
        ]));
        assert!(!is_space(&[
            json!({ "type": "m.room.create", "state_key": "", "content": {} })
        ]));
    }
}
