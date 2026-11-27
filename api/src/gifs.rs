//! GIF search through KLIPY (Tenor's API shut down on 2026-06-30), proxied so that:
//!   * the API key stays on the server (SPEAR_KLIPY_KEY),
//!   * KLIPY sees only this server, never friends' IP addresses or browsers,
//!   * the chosen GIF is downloaded by the client through us and re-uploaded to our own
//!     homeserver, so it's sent end-to-end encrypted like any other image.
//!
//! Media links in results are signed and expire, so `<img>` tags can load them without a
//! token while the proxy can't be used to fetch arbitrary URLs.

use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::{
    body::Body,
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::Response,
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;
use tokio::sync::Mutex;

use crate::{constant_time_eq, err, ApiError, AppState};

const API_BASE: &str = "https://api.klipy.com/api/v1";
/// Only these hosts may be fetched through the media proxy.
const MEDIA_HOSTS: [&str; 2] = ["static.klipy.com", "static.klipy.co"];
const PER_PAGE: u32 = 24;
const MAX_MEDIA_BYTES: usize = 15 * 1024 * 1024;
const LINK_TTL_SECS: u64 = 2 * 60 * 60;
/// KLIPY test keys allow ~100 calls/hour, so repeat searches come from a short cache.
const CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const CACHE_MAX: usize = 300;

pub struct Gifs {
    key: Option<String>,
    client: reqwest::Client,
    link_secret: [u8; 32],
    cache: Mutex<HashMap<String, (Value, Instant)>>,
}

#[derive(Deserialize)]
pub struct SearchParams {
    #[serde(default)]
    q: String,
    #[serde(default = "first_page")]
    page: u32,
}

fn first_page() -> u32 {
    1
}

#[derive(Deserialize)]
pub struct MediaParams {
    u: String,
    e: u64,
    s: String,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

impl Gifs {
    pub fn new(key: Option<String>) -> Self {
        let mut link_secret = [0u8; 32];
        rand::rng().fill_bytes(&mut link_secret);
        let client = reqwest::Client::builder()
            .user_agent("Spear/1.0")
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("http client");
        Self { key: key.filter(|k| !k.trim().is_empty()), client, link_secret, cache: Mutex::new(HashMap::new()) }
    }

    fn sign(&self, url: &str, expires: u64) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.link_secret).expect("any key length");
        mac.update(format!("{url}|{expires}").as_bytes());
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    }

    fn media_link(&self, url: &str) -> Option<String> {
        let parsed = reqwest::Url::parse(url).ok()?;
        if parsed.scheme() != "https" || !MEDIA_HOSTS.contains(&parsed.host_str()?) {
            return None;
        }
        let e = now() + LINK_TTL_SECS;
        let s = self.sign(url, e);
        let u = URL_SAFE_NO_PAD.encode(url);
        Some(format!("/api/gifs/media?u={u}&e={e}&s={s}"))
    }

    /// Picks one rendition: `sizes` in preference order, gif before webp.
    fn pick(&self, file: &Value, sizes: &[&str]) -> Option<Value> {
        for size in sizes {
            for fmt in ["gif", "webp"] {
                let m = &file[*size][fmt];
                if let Some(url) = m["url"].as_str() {
                    let link = self.media_link(url)?;
                    return Some(json!({
                        "url": link,
                        "width": m["width"].as_u64().unwrap_or(0),
                        "height": m["height"].as_u64().unwrap_or(0),
                        "size": m["size"].as_u64().unwrap_or(0),
                        "mime": if fmt == "gif" { "image/gif" } else { "image/webp" },
                    }));
                }
            }
        }
        None
    }

    async fn fetch(&self, kind: &str, q: &str, page: u32) -> Result<Value, ApiError> {
        let key = self.key.as_ref().ok_or_else(|| err(StatusCode::SERVICE_UNAVAILABLE, "GIF search isn't set up on this server yet"))?;
        let cache_key = format!("{kind}|{}|{page}", q.to_lowercase());
        if let Some((v, at)) = self.cache.lock().await.get(&cache_key) {
            if at.elapsed() < CACHE_TTL {
                return Ok(v.clone());
            }
        }

        let mut url = reqwest::Url::parse(&format!("{API_BASE}/{key}/gifs/{kind}")).expect("valid base");
        url.query_pairs_mut()
            .append_pair("page", &page.to_string())
            .append_pair("per_page", &PER_PAGE.to_string());
        if kind == "search" {
            url.query_pairs_mut().append_pair("q", q);
        }
        let res = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|_| err(StatusCode::BAD_GATEWAY, "GIF service unreachable"))?;
        if res.status() == StatusCode::TOO_MANY_REQUESTS {
            return Err(err(StatusCode::TOO_MANY_REQUESTS, "GIF search limit reached; try again later"));
        }
        if !res.status().is_success() {
            return Err(err(StatusCode::BAD_GATEWAY, &format!("GIF service error {}", res.status().as_u16())));
        }
        let body: Value = res.json().await.map_err(|_| err(StatusCode::BAD_GATEWAY, "GIF service sent bad data"))?;

        let items = body["data"]["data"].as_array().cloned().unwrap_or_default();
        let results: Vec<Value> = items
            .iter()
            .filter(|it| it["type"].as_str() != Some("ad"))
            .filter_map(|it| {
                let file = &it["file"];
                let preview = self.pick(file, &["sm", "xs", "md"])?;
                let full = self.pick(file, &["md", "hd", "sm"])?;
                Some(json!({
                    "id": it["slug"].as_str().unwrap_or_default(),
                    "title": it["title"].as_str().unwrap_or_default(),
                    "preview": preview,
                    "full": full,
                }))
            })
            .collect();
        let out = json!({ "results": results, "has_next": body["data"]["has_next"].as_bool().unwrap_or(false), "page": page });

        let mut cache = self.cache.lock().await;
        cache.retain(|_, (_, at)| at.elapsed() < CACHE_TTL);
        if cache.len() < CACHE_MAX {
            cache.insert(cache_key, (out.clone(), Instant::now()));
        }
        Ok(out)
    }
}

pub async fn search(State(app): State<Arc<AppState>>, headers: HeaderMap, Query(p): Query<SearchParams>) -> Result<Json<Value>, ApiError> {
    app.auth.authorize(&headers).await?;
    let q = p.q.trim();
    if q.chars().count() > 100 {
        return Err(err(StatusCode::BAD_REQUEST, "search is too long"));
    }
    let page = p.page.clamp(1, 50);
    let kind = if q.is_empty() { "trending" } else { "search" };
    Ok(Json(app.gifs.fetch(kind, q, page).await?))
}

/// Streams one GIF from KLIPY's CDN. No login needed: the signed, expiring link is the permission.
pub async fn media(State(app): State<Arc<AppState>>, Query(p): Query<MediaParams>) -> Result<Response, ApiError> {
    let forbidden = || err(StatusCode::FORBIDDEN, "link expired or invalid");
    if p.e < now() {
        return Err(forbidden());
    }
    let url = URL_SAFE_NO_PAD.decode(&p.u).ok().and_then(|b| String::from_utf8(b).ok()).ok_or_else(forbidden)?;
    if !constant_time_eq(app.gifs.sign(&url, p.e).as_bytes(), p.s.as_bytes()) {
        return Err(forbidden());
    }
    // Signed links were only ever issued for allowed hosts, but check again anyway.
    let parsed = reqwest::Url::parse(&url).map_err(|_| forbidden())?;
    if parsed.scheme() != "https" || !parsed.host_str().is_some_and(|h| MEDIA_HOSTS.contains(&h)) {
        return Err(forbidden());
    }

    let res = app.gifs.client.get(parsed).send().await.map_err(|_| err(StatusCode::BAD_GATEWAY, "GIF unavailable"))?;
    if !res.status().is_success() {
        return Err(err(StatusCode::BAD_GATEWAY, "GIF unavailable"));
    }
    let mime = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .filter(|m| m.starts_with("image/"))
        .unwrap_or("image/gif")
        .to_string();
    if res.content_length().is_some_and(|n| n as usize > MAX_MEDIA_BYTES) {
        return Err(err(StatusCode::PAYLOAD_TOO_LARGE, "GIF too large"));
    }
    let bytes = res.bytes().await.map_err(|_| err(StatusCode::BAD_GATEWAY, "GIF unavailable"))?;
    if bytes.len() > MAX_MEDIA_BYTES {
        return Err(err(StatusCode::PAYLOAD_TOO_LARGE, "GIF too large"));
    }

    let mut out = Response::new(Body::from(bytes));
    let h = out.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("image/gif")));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=7200"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    Ok(out)
}
