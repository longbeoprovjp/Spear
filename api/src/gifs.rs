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
/// People can load this many pages of one search.
const MAX_PAGE: u32 = 50;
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
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// HMAC of `url|expires` under `secret`, base64url without padding.
fn sign_link(secret: &[u8], url: &str, expires: u64) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("any key length");
    mac.update(format!("{url}|{expires}").as_bytes());
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}

/// The parsed URL if it is https on one of MEDIA_HOSTS.
fn allowed_media_url(url: &str) -> Option<reqwest::Url> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if parsed.scheme() != "https" || !MEDIA_HOSTS.contains(&parsed.host_str()?) {
        return None;
    }
    Some(parsed)
}

/// A signed proxy link for `url`, valid for LINK_TTL_SECS from `now`, or None if the host isn't allowed.
fn media_link_at(secret: &[u8], url: &str, now: u64) -> Option<String> {
    allowed_media_url(url)?;
    let e = now + LINK_TTL_SECS;
    let s = sign_link(secret, url, e);
    let u = URL_SAFE_NO_PAD.encode(url);
    Some(format!("/api/gifs/media?u={u}&e={e}&s={s}"))
}

/// Picks one rendition: `sizes` in preference order, gif before webp. The first rendition
/// found decides: if `link` refuses its URL, the result is None.
fn pick_rendition(
    file: &Value,
    sizes: &[&str],
    link: impl Fn(&str) -> Option<String>,
) -> Option<Value> {
    for size in sizes {
        for fmt in ["gif", "webp"] {
            let m = &file[*size][fmt];
            if let Some(url) = m["url"].as_str() {
                let link = link(url)?;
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
        Self {
            key: key.filter(|k| !k.trim().is_empty()),
            client,
            link_secret,
            cache: Mutex::new(HashMap::new()),
        }
    }

    fn sign(&self, url: &str, expires: u64) -> String {
        sign_link(&self.link_secret, url, expires)
    }

    fn media_link(&self, url: &str) -> Option<String> {
        media_link_at(&self.link_secret, url, now())
    }

    /// Picks one rendition: `sizes` in preference order, gif before webp.
    fn pick(&self, file: &Value, sizes: &[&str]) -> Option<Value> {
        pick_rendition(file, sizes, |url| self.media_link(url))
    }

    async fn fetch(&self, kind: &str, q: &str, page: u32) -> Result<Value, ApiError> {
        let key = self.key.as_ref().ok_or_else(|| {
            err(
                StatusCode::SERVICE_UNAVAILABLE,
                "GIF search isn't set up on this server yet",
            )
        })?;
        let cache_key = format!("{kind}|{}|{page}", q.to_lowercase());
        if let Some((v, at)) = self.cache.lock().await.get(&cache_key) {
            if at.elapsed() < CACHE_TTL {
                return Ok(v.clone());
            }
        }

        let mut url =
            reqwest::Url::parse(&format!("{API_BASE}/{key}/gifs/{kind}")).expect("valid base");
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
            return Err(err(
                StatusCode::TOO_MANY_REQUESTS,
                "GIF search limit reached; try again later",
            ));
        }
        if !res.status().is_success() {
            return Err(err(
                StatusCode::BAD_GATEWAY,
                &format!("GIF service error {}", res.status().as_u16()),
            ));
        }
        let body: Value = res
            .json()
            .await
            .map_err(|_| err(StatusCode::BAD_GATEWAY, "GIF service sent bad data"))?;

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
        let out = json!({ "results": results, "has_next": has_next(&body, page), "page": page });

        let mut cache = self.cache.lock().await;
        cache.retain(|_, (_, at)| at.elapsed() < CACHE_TTL);
        if cache.len() < CACHE_MAX {
            cache.insert(cache_key, (out.clone(), Instant::now()));
        }
        Ok(out)
    }
}

/// Whether "Load more" can bring anything new. After the last page we allow, asking again would only
/// repeat it.
fn has_next(body: &Value, page: u32) -> bool {
    page < MAX_PAGE && body["data"]["has_next"].as_bool().unwrap_or(false)
}

pub async fn search(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(p): Query<SearchParams>,
) -> Result<Json<Value>, ApiError> {
    app.auth.authorize(&headers).await?;
    let q = p.q.trim();
    if q.chars().count() > 100 {
        return Err(err(StatusCode::BAD_REQUEST, "search is too long"));
    }
    let page = p.page.clamp(1, MAX_PAGE);
    let kind = if q.is_empty() { "trending" } else { "search" };
    Ok(Json(app.gifs.fetch(kind, q, page).await?))
}

/// Streams one GIF from KLIPY's CDN. No login needed: the signed, expiring link is the permission.
pub async fn media(
    State(app): State<Arc<AppState>>,
    Query(p): Query<MediaParams>,
) -> Result<Response, ApiError> {
    let forbidden = || err(StatusCode::FORBIDDEN, "link expired or invalid");
    if p.e < now() {
        return Err(forbidden());
    }
    let url = URL_SAFE_NO_PAD
        .decode(&p.u)
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .ok_or_else(forbidden)?;
    if !constant_time_eq(app.gifs.sign(&url, p.e).as_bytes(), p.s.as_bytes()) {
        return Err(forbidden());
    }
    // Signed links were only ever issued for allowed hosts, but check again anyway.
    let parsed = allowed_media_url(&url).ok_or_else(forbidden)?;

    let mut res = app
        .gifs
        .client
        .get(parsed)
        .send()
        .await
        .map_err(|_| err(StatusCode::BAD_GATEWAY, "GIF unavailable"))?;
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
    if res
        .content_length()
        .is_some_and(|n| n as usize > MAX_MEDIA_BYTES)
    {
        return Err(err(StatusCode::PAYLOAD_TOO_LARGE, "GIF too large"));
    }
    // Counted while it arrives: the length above may be missing.
    let mut bytes = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| err(StatusCode::BAD_GATEWAY, "GIF unavailable"))?
    {
        if bytes.len() + chunk.len() > MAX_MEDIA_BYTES {
            return Err(err(StatusCode::PAYLOAD_TOO_LARGE, "GIF too large"));
        }
        bytes.extend_from_slice(&chunk);
    }

    let mut out = Response::new(Body::from(bytes));
    let h = out.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("image/gif")),
    );
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=7200"),
    );
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &[u8] = b"test secret";
    const GIF: &str = "https://static.klipy.com/a/b.gif";

    #[test]
    fn the_last_page_never_offers_more() {
        let more = |v: Value| json!({ "data": { "has_next": v } });
        assert!(has_next(&more(json!(true)), MAX_PAGE - 1));
        assert!(!has_next(&more(json!(true)), MAX_PAGE));
        for page in [MAX_PAGE - 1, MAX_PAGE] {
            assert!(!has_next(&more(json!(false)), page));
            assert!(!has_next(&more(json!("yes")), page));
            assert!(!has_next(&json!({ "data": {} }), page));
        }
    }

    #[test]
    fn signing_is_deterministic_and_covers_url_and_expiry() {
        let s = sign_link(SECRET, GIF, 1000);
        assert_eq!(s, sign_link(SECRET, GIF, 1000));
        assert_ne!(
            s,
            sign_link(SECRET, "https://static.klipy.com/a/c.gif", 1000)
        );
        assert_ne!(s, sign_link(SECRET, GIF, 1001));
        assert_ne!(s, sign_link(b"other secret", GIF, 1000));
    }

    #[test]
    fn media_link_accepts_only_allowed_https_hosts() {
        for host in MEDIA_HOSTS {
            assert!(
                media_link_at(SECRET, &format!("https://{host}/x.gif"), 0).is_some(),
                "{host}"
            );
        }
        for bad in [
            "http://static.klipy.com/x.gif",
            "https://evil.example/x.gif",
            "https://static.klipy.com.evil.example/x.gif",
            "https://evil.example/static.klipy.com/x.gif",
            "not a url",
        ] {
            assert!(media_link_at(SECRET, bad, 0).is_none(), "{bad}");
        }
    }

    #[test]
    fn media_link_is_signed_and_expires_after_ttl() {
        let link = media_link_at(SECRET, GIF, 500).unwrap();
        let e = 500 + LINK_TTL_SECS;
        let u = URL_SAFE_NO_PAD.encode(GIF);
        let s = sign_link(SECRET, GIF, e);
        assert_eq!(link, format!("/api/gifs/media?u={u}&e={e}&s={s}"));
    }

    fn link(url: &str) -> Option<String> {
        media_link_at(SECRET, url, 0)
    }

    #[test]
    fn pick_returns_first_size_present_preferring_gif() {
        let file = json!({
            "md": { "webp": { "url": "https://static.klipy.com/md.webp", "width": 3, "height": 4, "size": 5 } },
            "sm": {
                "gif": { "url": "https://static.klipy.com/sm.gif", "width": 1, "height": 2, "size": 9 },
                "webp": { "url": "https://static.klipy.com/sm.webp" },
            },
        });
        let got = pick_rendition(&file, &["xs", "sm", "md"], link).unwrap();
        assert_eq!(got["url"], link("https://static.klipy.com/sm.gif").unwrap());
        assert_eq!(got["mime"], "image/gif");
        assert_eq!(
            (
                got["width"].as_u64(),
                got["height"].as_u64(),
                got["size"].as_u64()
            ),
            (Some(1), Some(2), Some(9))
        );

        let got = pick_rendition(&file, &["md", "sm"], link).unwrap();
        assert_eq!(got["mime"], "image/webp");
        assert_eq!(
            got["url"],
            link("https://static.klipy.com/md.webp").unwrap()
        );
    }

    #[test]
    fn pick_returns_none_when_no_size_present() {
        let file = json!({ "hd": { "gif": { "url": "https://static.klipy.com/hd.gif" } } });
        assert!(pick_rendition(&file, &["sm", "md"], link).is_none());
        assert!(pick_rendition(&json!({}), &["sm"], link).is_none());
    }

    #[test]
    fn pick_returns_none_when_first_found_url_is_refused() {
        let file = json!({
            "sm": { "gif": { "url": "https://evil.example/sm.gif" } },
            "md": { "gif": { "url": "https://static.klipy.com/md.gif" } },
        });
        assert!(pick_rendition(&file, &["sm", "md"], link).is_none());
    }
}
