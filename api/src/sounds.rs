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
    index_broken: bool,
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
            let hex = std::str::from_utf8(&b[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok());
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
        let path = dir.join("index.json");
        let (index, index_broken) = match std::fs::read_to_string(&path) {
            Ok(text) => match serde_json::from_str(&text) {
                Ok(index) => (index, false),
                Err(e) => {
                    eprintln!("cannot parse sounds index {}: {e}", path.display());
                    (Vec::new(), true)
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (Vec::new(), false),
            Err(e) => {
                eprintln!("cannot read sounds index {}: {e}", path.display());
                (Vec::new(), true)
            }
        };
        Self {
            dir,
            index: Mutex::new(index),
            index_broken,
        }
    }

    fn check_index(&self) -> Result<(), ApiError> {
        if self.index_broken {
            return Err(err(
                StatusCode::SERVICE_UNAVAILABLE,
                "the soundboard index could not be loaded; uploads and deletions are disabled",
            ));
        }
        Ok(())
    }

    async fn save(&self, index: &[Sound]) -> Result<(), ApiError> {
        self.check_index()?;
        let tmp = self.dir.join("index.json.tmp");
        let text = serde_json::to_vec_pretty(index).expect("serializable");
        tokio::fs::write(&tmp, text).await.map_err(|e| {
            err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("save failed: {e}"),
            )
        })?;
        // Not async on purpose: a request dropped here could otherwise replace the file on disk
        // without its caller getting to publish the same list in memory.
        std::fs::rename(&tmp, self.dir.join("index.json")).map_err(|e| {
            err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("save failed: {e}"),
            )
        })
    }

    /// Store a new sound. `index` is the locked live list; it only changes once the save worked.
    async fn add(
        &self,
        index: &mut Vec<Sound>,
        sound: Sound,
        audio: &[u8],
    ) -> Result<(), ApiError> {
        let file = self.file(&sound.id);
        if let Err(e) = tokio::fs::write(&file, audio).await {
            let _ = tokio::fs::remove_file(&file).await;
            return Err(err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("save failed: {e}"),
            ));
        }
        let mut next = index.clone();
        next.push(sound);
        if let Err(e) = self.save(&next).await {
            let _ = tokio::fs::remove_file(&file).await;
            return Err(e);
        }
        *index = next;
        Ok(())
    }

    /// Remove the sound at `pos`. The live list and the audio only change once the save worked.
    async fn remove(&self, index: &mut Vec<Sound>, pos: usize) -> Result<Sound, ApiError> {
        let mut next = index.clone();
        let sound = next.remove(pos);
        self.save(&next).await?;
        *index = next;
        let _ = tokio::fs::remove_file(self.file(&sound.id)).await;
        Ok(sound)
    }

    fn file(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.bin"))
    }
}

fn valid_id(id: &str) -> bool {
    id.len() == 16 && id.chars().all(|c| c.is_ascii_hexdigit())
}

pub async fn list(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let index = app.sounds.index.lock().await.clone();
    Ok(Json(json!({
        "sounds": index,
        "me": user,
        "admin": app.auth.is_admin(&user),
        "max_bytes": MAX_BYTES,
    })))
}

pub async fn get(
    State(app): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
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
    let data = tokio::fs::read(app.sounds.file(&id))
        .await
        .map_err(|_| err(StatusCode::NOT_FOUND, "no such sound"))?;
    let mut res = data.into_response();
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    Ok(res)
}

/// POST /api/sounds with the raw file as body; name and emoji in x-sound-name / x-sound-emoji.
pub async fn upload(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    app.sounds.check_index()?;
    if body.is_empty() || body.len() > MAX_BYTES {
        return Err(err(
            StatusCode::PAYLOAD_TOO_LARGE,
            "sounds must be under 5 MB",
        ));
    }
    let mime = sniff(&body).ok_or_else(|| {
        err(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "use an mp3, ogg, wav, webm, m4a or flac file",
        )
    })?;
    let name: String = header_text(&headers, "x-sound-name")
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME_CHARS)
        .collect();
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "give the sound a name"));
    }
    let emoji: String = header_text(&headers, "x-sound-emoji")
        .chars()
        .filter(|c| !c.is_control())
        .take(8)
        .collect();

    let mut index = app.sounds.index.lock().await;
    if index.len() >= MAX_SOUNDS {
        return Err(err(
            StatusCode::INSUFFICIENT_STORAGE,
            "the soundboard is full; delete some sounds first",
        ));
    }
    let mut raw = [0u8; 8];
    rand::rng().fill_bytes(&mut raw);
    let id: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    let sound = Sound {
        id,
        name,
        emoji: emoji.trim().to_string(),
        mime: mime.into(),
        size: body.len(),
        uploader: user.clone(),
        created: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    };
    app.sounds.add(&mut index, sound.clone(), &body).await?;
    println!(
        "{user} uploaded sound {:?} ({} bytes)",
        sound.name, sound.size
    );
    Ok(Json(json!(sound)))
}

pub async fn delete(
    State(app): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    app.sounds.check_index()?;
    let mut index = app.sounds.index.lock().await;
    let pos = index
        .iter()
        .position(|s| s.id == id)
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "no such sound"))?;
    if index[pos].uploader != user && !app.auth.is_admin(&user) {
        return Err(err(
            StatusCode::FORBIDDEN,
            "only the uploader or an admin can delete this sound",
        ));
    }
    let sound = app.sounds.remove(&mut index, pos).await?;
    println!("{user} deleted sound {:?}", sound.name);
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "spear-sounds-{}-{}",
            std::process::id(),
            rand::rng().next_u64()
        ));
        std::fs::create_dir(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn broken_index_is_not_overwritten() {
        let dir = test_dir();
        let path = dir.join("index.json");
        let broken = r#"[{"id":"unfinished"#;
        std::fs::write(&path, broken).unwrap();
        let sounds = Sounds::load(dir.to_str().unwrap());
        assert!(sounds.check_index().is_err());
        assert!(sounds.save(&[]).await.is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), broken);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn missing_index_starts_empty() {
        let dir = test_dir();
        let sounds = Sounds::load(dir.to_str().unwrap());
        assert!(sounds.index.lock().await.is_empty());
        assert!(sounds.check_index().is_ok());
        assert!(sounds.save(&[]).await.is_ok());
        assert_eq!(
            std::fs::read_to_string(dir.join("index.json")).unwrap(),
            "[]"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn test_sound(id: &str) -> Sound {
        Sound {
            id: id.into(),
            name: "test".into(),
            emoji: String::new(),
            mime: "audio/ogg".into(),
            size: 4,
            uploader: "@someone:test".into(),
            created: 0,
        }
    }

    fn ids(index: &[Sound]) -> Vec<String> {
        index.iter().map(|s| s.id.clone()).collect()
    }

    /// The ids in the live list, after checking that a restart would load the same ones.
    async fn live_ids(sounds: &Sounds) -> Vec<String> {
        let live = ids(&sounds.index.lock().await);
        let reloaded = Sounds::load(sounds.dir.to_str().unwrap());
        assert!(reloaded.check_index().is_ok());
        assert_eq!(ids(&reloaded.index.lock().await), live);
        live
    }

    #[tokio::test]
    async fn failed_save_changes_nothing_and_a_retry_works() {
        const OLD: &str = "0000000000000001";
        const NEW: &str = "0000000000000002";
        let dir = test_dir();
        let sounds = Sounds::load(dir.to_str().unwrap());
        {
            let mut index = sounds.index.lock().await;
            let added = sounds.add(&mut index, test_sound(OLD), b"OggS").await;
            assert!(added.is_ok());
        }
        assert_eq!(live_ids(&sounds).await, [OLD]);

        // A directory in the way makes the index write fail, even for root.
        let obstruction = dir.join("index.json.tmp");
        std::fs::create_dir(&obstruction).unwrap();
        {
            let mut index = sounds.index.lock().await;
            let added = sounds.add(&mut index, test_sound(NEW), b"OggS").await;
            assert!(added.is_err());
        }
        assert_eq!(live_ids(&sounds).await, [OLD]);
        assert!(!sounds.file(NEW).exists());
        {
            let mut index = sounds.index.lock().await;
            assert!(sounds.remove(&mut index, 0).await.is_err());
        }
        assert_eq!(live_ids(&sounds).await, [OLD]);
        assert_eq!(std::fs::read(sounds.file(OLD)).unwrap(), b"OggS");

        std::fs::remove_dir(&obstruction).unwrap();
        {
            let mut index = sounds.index.lock().await;
            let added = sounds.add(&mut index, test_sound(NEW), b"OggS").await;
            assert!(added.is_ok());
        }
        assert_eq!(live_ids(&sounds).await, [OLD, NEW]);
        assert!(sounds.file(NEW).exists());
        {
            let mut index = sounds.index.lock().await;
            assert!(sounds.remove(&mut index, 0).await.is_ok());
        }
        assert_eq!(live_ids(&sounds).await, [NEW]);
        assert!(!sounds.file(OLD).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sniff_recognizes_supported_audio_signatures_and_rejects_other_data() {
        assert_eq!(sniff(b"OggSdata"), Some("audio/ogg"));
        assert_eq!(sniff(b"ID3data"), Some("audio/mpeg"));
        assert_eq!(sniff(&[0xFF, 0xE0, 0x00]), Some("audio/mpeg"));
        assert_eq!(sniff(b"RIFFxxxxWAVEdata"), Some("audio/wav"));
        assert_eq!(sniff(&[0x1A, 0x45, 0xDF, 0xA3]), Some("audio/webm"));
        assert_eq!(sniff(b"xxxxftypM4A data"), Some("audio/mp4"));
        // ftyp and RIFF need more than 12 bytes
        assert_eq!(sniff(b"xxxxftypM4A "), None);
        assert_eq!(sniff(b"fLaCdata"), Some("audio/flac"));
        assert_eq!(sniff(b""), None);
        assert_eq!(sniff(b"nope"), None);
        assert_eq!(sniff(b"RIFFxxxxNOPEdata"), None);
    }

    #[test]
    fn percent_decode_handles_valid_and_invalid_escapes() {
        assert_eq!(percent_decode("plain text"), "plain text");
        assert_eq!(percent_decode("hello%20world"), "hello world");
        assert_eq!(percent_decode("%F0%9F%98%80"), "😀");
        assert_eq!(percent_decode("%zz"), "%zz");
        assert_eq!(percent_decode("end%"), "end%");
    }

    #[test]
    fn valid_id_checks_length_and_ascii_hex_case() {
        assert!(valid_id("0123456789abcdef"));
        assert!(valid_id("0123456789ABCDEF"));
        assert!(!valid_id("0123456789abcde"));
        assert!(!valid_id("0123456789abcdef0"));
        assert!(!valid_id("0123456789abcdeg"));
    }

    #[test]
    fn header_text_trims_and_decodes_values_or_defaults_empty() {
        let mut headers = HeaderMap::new();
        assert_eq!(header_text(&headers, "x-sound-name"), "");
        headers.insert(
            "x-sound-name",
            HeaderValue::from_static("  hello%20world  "),
        );
        assert_eq!(header_text(&headers, "x-sound-name"), "hello world");
    }
}
