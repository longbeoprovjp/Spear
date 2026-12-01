//! Soundboard: short clips anyone on the server can upload and play into voice calls.
//!
//! Files live in SPEAR_SOUNDS_DIR (a Docker volume) next to an index.json. The client checks
//! length (2 min max) when uploading; here we cap size, count and file type. Uploaders can
//! delete their own sounds; admins (SPEAR_ADMINS) can delete any.

use std::{
    path::PathBuf,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::{err, ApiError, AppState};

/// 5 MB: room for a 2-minute clip as MP3/OGG/M4A (2 min at 320 kbps is about 4.7 MB).
pub const MAX_BYTES: usize = 5 * 1024 * 1024;
const MAX_SOUNDS: usize = 200;
const MAX_NAME_CHARS: usize = 32;

#[derive(Serialize, Deserialize, Clone)]
pub struct Sound {
    id: String,
    name: String,
    emoji: String,
    mime: String,
    size: usize,
    uploader: String,
    created: u64,
}

pub struct Sounds {
    dir: PathBuf,
    index: Mutex<Vec<Sound>>,
}

/// Identify the audio format from its first bytes; never trust the client's claim.
fn sniff(data: &[u8]) -> Option<&'static str> {
    let starts = |p: &[u8]| data.len() >= p.len() && &data[..p.len()] == p;
    if starts(b"OggS") {
        Some("audio/ogg")
    } else if starts(b"ID3") || (data.len() > 2 && data[0] == 0xFF && (data[1] & 0xE0) == 0xE0) {
        Some("audio/mpeg")
    } else if data.len() > 12 && starts(b"RIFF") && &data[8..12] == b"WAVE" {
        Some("audio/wav")
    } else if starts(&[0x1A, 0x45, 0xDF, 0xA3]) {
        Some("audio/webm")
    } else if data.len() > 12 && &data[4..8] == b"ftyp" {
        Some("audio/mp4")
    } else if starts(b"fLaC") {
        Some("audio/flac")
    } else {
        None
    }
}

fn header_text(headers: &HeaderMap, key: &str) -> String {
    headers
        .get(key)
        .and_then(|v| v.to_str().ok())
        .map(|v| percent_decode(v.trim()))
        .unwrap_or_default()
}

/// Names/emoji arrive percent-encoded in headers (headers can't carry raw UTF-8 reliably).
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 3 <= b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok());
            if let Some(v) = hex {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

impl Sounds {
    pub fn load(dir: &str) -> Self {
        let dir = PathBuf::from(dir);
        if let Err(e) = std::fs::create_dir_all(&dir) {
            eprintln!("cannot create sounds dir {}: {e}", dir.display());
        }
        let index = std::fs::read_to_string(dir.join("index.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        Self { dir, index: Mutex::new(index) }
    }

    async fn save(&self, index: &[Sound]) -> Result<(), ApiError> {
        let tmp = self.dir.join("index.json.tmp");
        let text = serde_json::to_vec_pretty(index).expect("serializable");
        tokio::fs::write(&tmp, text).await.map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, &format!("save failed: {e}")))?;
        tokio::fs::rename(&tmp, self.dir.join("index.json"))
            .await
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, &format!("save failed: {e}")))
    }

    fn file(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.bin"))
    }
}

fn valid_id(id: &str) -> bool {
    id.len() == 16 && id.chars().all(|c| c.is_ascii_hexdigit())
}

pub async fn list(State(app): State<Arc<AppState>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let index = app.sounds.index.lock().await.clone();
    Ok(Json(json!({
        "sounds": index,
        "me": user,
        "admin": app.auth.is_admin(&user),
        "max_bytes": MAX_BYTES,
    })))
}

pub async fn get(State(app): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap) -> Result<Response, ApiError> {
    app.auth.authorize(&headers).await?;
    if !valid_id(&id) {
        return Err(err(StatusCode::NOT_FOUND, "no such sound"));
    }
    let mime = app
        .sounds
        .index
        .lock()
        .await
        .iter()
        .find(|s| s.id == id)
        .map(|s| s.mime.clone())
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "no such sound"))?;
    let data = tokio::fs::read(app.sounds.file(&id)).await.map_err(|_| err(StatusCode::NOT_FOUND, "no such sound"))?;
    let mut res = data.into_response();
    res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400"));
    Ok(res)
}

/// POST /api/sounds with the raw file as body; name and emoji in x-sound-name / x-sound-emoji.
pub async fn upload(State(app): State<Arc<AppState>>, headers: HeaderMap, body: Bytes) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    if body.is_empty() || body.len() > MAX_BYTES {
        return Err(err(StatusCode::PAYLOAD_TOO_LARGE, "sounds must be under 5 MB"));
    }
    let mime = sniff(&body).ok_or_else(|| err(StatusCode::UNSUPPORTED_MEDIA_TYPE, "use an mp3, ogg, wav, webm, m4a or flac file"))?;
    let name: String = header_text(&headers, "x-sound-name").chars().filter(|c| !c.is_control()).take(MAX_NAME_CHARS).collect();
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "give the sound a name"));
    }
    let emoji: String = header_text(&headers, "x-sound-emoji").chars().filter(|c| !c.is_control()).take(8).collect();

    let mut index = app.sounds.index.lock().await;
    if index.len() >= MAX_SOUNDS {
        return Err(err(StatusCode::INSUFFICIENT_STORAGE, "the soundboard is full; delete some sounds first"));
    }
    let mut raw = [0u8; 8];
    rand::rng().fill_bytes(&mut raw);
    let id: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    tokio::fs::write(app.sounds.file(&id), &body)
        .await
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, &format!("save failed: {e}")))?;
    let sound = Sound {
        id,
        name,
        emoji: emoji.trim().to_string(),
        mime: mime.into(),
        size: body.len(),
        uploader: user.clone(),
        created: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
    };
    index.push(sound.clone());
    app.sounds.save(&index).await?;
    println!("{user} uploaded sound {:?} ({} bytes)", sound.name, sound.size);
    Ok(Json(json!(sound)))
}

pub async fn delete(State(app): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let mut index = app.sounds.index.lock().await;
    let pos = index.iter().position(|s| s.id == id).ok_or_else(|| err(StatusCode::NOT_FOUND, "no such sound"))?;
    if index[pos].uploader != user && !app.auth.is_admin(&user) {
        return Err(err(StatusCode::FORBIDDEN, "only the uploader or an admin can delete this sound"));
    }
    let sound = index.remove(pos);
    app.sounds.save(&index).await?;
    let _ = tokio::fs::remove_file(app.sounds.file(&sound.id)).await;
    println!("{user} deleted sound {:?}", sound.name);
    Ok(Json(json!({ "ok": true })))
}
