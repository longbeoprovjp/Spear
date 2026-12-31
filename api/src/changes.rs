//! "Page changes" bot: posts what changed on a web page, using a Changedetection.io instance that
//! runs next to spear-api (server/docker-compose.yml, service `changedetection`).
//!
//! Each tracker is one Changedetection "watch". Changedetection checks the page and, when the text
//! changes, POSTs to spear-api's hook (`/api/bots/changes/hook/{tracker id}`) with a random
//! per-tracker secret in a header. The hook checks the secret and the bot posts the diff in the
//! tracker room. Pause and delete on the Bots page pause and delete the watch.
//!
//! The instance belongs to Spear: every few minutes `spawn` removes watches that no tracker owns
//! (including the two examples Changedetection adds on first start) and reports pages that keep
//! failing to load.
//!
//! Safety: Changedetection only listens on 127.0.0.1 and refuses to fetch private addresses
//! itself (checked at connect time, so redirects and DNS tricks are covered). spear-api also loads
//! the page once with web.rs's public-only client when the tracker is made, for a clear error.
//! Changedetection is allowed to send notifications to private addresses
//! (ALLOW_NOTIFICATION_DESTINATION_IANA_PRIVATE) because only spear-api sets notification URLs.

use std::{collections::HashMap, sync::Arc, time::Duration};

use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::{
    bots::{escape_html, Bots, Tracker},
    constant_time_eq, err, web, ApiError, AppState,
};

const KIND: &str = "changes";
const TITLE_PREFIX: &str = "spear:";
const SECRET_HEADER: &str = "x-spear-secret";
/// How often spear-api tidies the instance and looks for pages that keep failing.
const SWEEP: Duration = Duration::from_secs(15 * 60);
/// Sweeps in a row with an error before the bot says so (4 x 15 min = 1 hour).
const FAILS_BEFORE_ALERT: u32 = 4;
const MAX_SELECTOR_CHARS: usize = 200;
const MAX_DIFF_LINES: usize = 20;
const MAX_LINE_CHARS: usize = 300;
/// Check intervals offered on the Bots page, in minutes.
const EVERY: [u64; 4] = [15, 60, 360, 1440];

/// The JSON Changedetection sends to the hook (Jinja template, values made safe with tojson).
const BODY_TEMPLATE: &str = r#"{"uuid": {{watch_uuid|tojson}}, "diff": {{diff|tojson}}}"#;

pub struct Changes {
    base: String,
    /// changedetection.json, mounted read-only: the API key lives in it (made on first start).
    key_file: String,
    key: Mutex<Option<String>>,
    /// Where Changedetection reaches spear-api's hook.
    hook_base: String,
    http: reqwest::Client,
}

impl Changes {
    /// None when SPEAR_CHANGEDETECTION_URL is set empty (the bot is off).
    pub fn from_env(api_addr: &str) -> Option<Self> {
        let base = std::env::var("SPEAR_CHANGEDETECTION_URL")
            .unwrap_or_else(|_| "http://127.0.0.1:5011".into());
        let base = base.trim().trim_end_matches('/').to_string();
        if base.is_empty() {
            return None;
        }
        let key_file = std::env::var("SPEAR_CHANGEDETECTION_DATASTORE")
            .unwrap_or_else(|_| "/var/lib/changedetection".into());
        let port = api_addr.rsplit(':').next().unwrap_or("8080");
        Some(Self {
            base: format!("{base}/api/v1"),
            key_file: format!("{}/changedetection.json", key_file.trim_end_matches('/')),
            key: Mutex::new(None),
            hook_base: format!("post://127.0.0.1:{port}/api/bots/changes/hook"),
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .build()
                .expect("http client"),
        })
    }

    async fn api_key(&self) -> Result<String, String> {
        let mut key = self.key.lock().await;
        if let Some(k) = key.as_ref() {
            return Ok(k.clone());
        }
        let text = tokio::fs::read_to_string(&self.key_file)
            .await
            .map_err(|_| "the page change service isn't running yet".to_string())?;
        let v: Value = serde_json::from_str(&text)
            .map_err(|_| "the page change service isn't ready yet".to_string())?;
        let k = v["settings"]["application"]["api_access_token"]
            .as_str()
            .filter(|k| !k.is_empty())
            .ok_or("the page change service has no API key yet")?;
        *key = Some(k.to_string());
        Ok(k.to_string())
    }

    async fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, String> {
        let key = self.api_key().await?;
        let mut req = self
            .http
            .request(method, format!("{}{path}", self.base))
            .header("x-api-key", key);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let res = req
            .send()
            .await
            .map_err(|_| "couldn't reach the page change service".to_string())?;
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
            *self.key.lock().await = None; // a new datastore has a new key: read it again next time
        }
        if !status.is_success() {
            return Err(format!("page change service answered {status}"));
        }
        Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    /// Creates the watch and returns its uuid.
    async fn create(
        &self,
        tracker_id: &str,
        secret: &str,
        url: &str,
        selector: &str,
        every: u64,
        paused: bool,
    ) -> Result<String, String> {
        let mut body = json!({
            "url": url,
            "title": format!("{TITLE_PREFIX}{tracker_id}"),
            "paused": paused,
            "time_between_check": { "minutes": every },
            "time_between_check_use_default": false,
            "notification_urls": [format!("{}/{tracker_id}?+X-Spear-Secret={secret}", self.hook_base)],
            "notification_title": "change",
            "notification_body": BODY_TEMPLATE,
            "notification_format": "text",
        });
        if !selector.is_empty() {
            body["include_filters"] = json!([selector]);
        }
        let v = self
            .call(reqwest::Method::POST, "/watch", Some(body))
            .await?;
        v["uuid"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| "page change service gave no watch id".into())
    }

    pub async fn set_paused(&self, uuid: &str, paused: bool) -> Result<(), String> {
        self.call(
            reqwest::Method::PUT,
            &format!("/watch/{}", crate::bots::enc(uuid)),
            Some(json!({ "paused": paused })),
        )
        .await
        .map(|_| ())
    }

    pub async fn delete(&self, uuid: &str) -> Result<(), String> {
        self.call(
            reqwest::Method::DELETE,
            &format!("/watch/{}", crate::bots::enc(uuid)),
            None,
        )
        .await
        .map(|_| ())
    }

    /// All watches: uuid -> { url, title, paused, last_error, ... }.
    async fn watches(&self) -> Result<serde_json::Map<String, Value>, String> {
        match self.call(reqwest::Method::GET, "/watch", None).await? {
            Value::Object(m) => Ok(m),
            _ => Err("page change service sent an odd watch list".into()),
        }
    }
}

fn new_secret() -> String {
    use rand::RngCore;
    let mut b = [0u8; 16];
    rand::rng().fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Checks the Bots page form. Returns (url, selector, every in minutes).
fn parse_request(config: &Value) -> Result<(String, String, u64), ApiError> {
    let bad = |m: &str| err(StatusCode::BAD_REQUEST, m);
    let url = web::parse_url(config["url"].as_str().unwrap_or_default())?;
    let selector: String = config["selector"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .collect();
    if selector.chars().count() > MAX_SELECTOR_CHARS {
        return Err(bad(&format!(
            "keep the page part under {MAX_SELECTOR_CHARS} characters"
        )));
    }
    let every = config["every"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .or_else(|| config["every"].as_u64())
        .unwrap_or(60);
    if !EVERY.contains(&every) {
        return Err(bad("pick how often to check from the list"));
    }
    Ok((url, selector, every))
}

fn every_text(minutes: u64) -> String {
    match minutes {
        m if m < 60 => format!("every {m} minutes"),
        60 => "every hour".into(),
        1440 => "once a day".into(),
        m => format!("every {} hours", m / 60),
    }
}

/// Loads the page once (public addresses only) so a bad link is reported on the Bots page, then
/// returns the settings, room topic and first message. The watch itself is made by `attach`,
/// once the tracker has an id and a room.
pub async fn setup(bots: &Bots, config: &Value) -> Result<(Value, String, String), ApiError> {
    if bots.changes.is_none() {
        return Err(err(
            StatusCode::SERVICE_UNAVAILABLE,
            "the page change bot isn't set up on this server",
        ));
    }
    let (url, selector, every) = parse_request(config)?;
    let text = web::fetch_text(&bots.web, &url).await.map_err(|e| {
        err(
            StatusCode::BAD_REQUEST,
            &format!("couldn't check that page: {e}"),
        )
    })?;
    let host = reqwest::Url::parse(&url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default();
    let part = if selector.is_empty() {
        "the page".to_string()
    } else {
        format!("the part of the page matching \"{selector}\"")
    };
    let mut intro = format!(
        "I'll check {url} {} and post here what changed in {part}.",
        every_text(every)
    );
    if text.len() < 200 {
        intro.push_str(" The page shows very little text without running its scripts, so this site may not work with me.");
    }
    let topic = format!("Changes on {host}");
    Ok((
        json!({ "url": url, "selector": selector, "every": every }),
        topic,
        intro,
    ))
}

/// Makes the Changedetection watch for a new tracker and stores its uuid and hook secret in the
/// tracker's config.
pub async fn attach(bots: &Bots, t: &mut Tracker) -> Result<(), ApiError> {
    let changes = bots.changes.as_ref().ok_or_else(|| {
        err(
            StatusCode::SERVICE_UNAVAILABLE,
            "the page change bot isn't set up on this server",
        )
    })?;
    let secret = new_secret();
    let url = t.config["url"].as_str().unwrap_or_default().to_string();
    let selector = t.config["selector"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let every = t.config["every"].as_u64().unwrap_or(60);
    let uuid = changes
        .create(&t.id, &secret, &url, &selector, every, t.paused)
        .await
        .map_err(|e| {
            err(
                StatusCode::BAD_GATEWAY,
                &format!("couldn't start watching the page: {e}"),
            )
        })?;
    t.config["watch"] = json!(uuid);
    t.config["secret"] = json!(secret);
    Ok(())
}

/// Turns Changedetection's diff ("(added) x", "(removed) x", "(changed) old", "(into) new") into
/// "+ x" / "- x" lines, skipping blank ones. Returns the lines and how many were left out.
fn diff_lines(diff: &str) -> (Vec<String>, usize) {
    let mut out = Vec::new();
    for line in diff.lines() {
        let (sign, rest) = if let Some(r) = line
            .strip_prefix("(added)")
            .or_else(|| line.strip_prefix("(into)"))
        {
            ('+', r)
        } else if let Some(r) = line
            .strip_prefix("(removed)")
            .or_else(|| line.strip_prefix("(changed)"))
        {
            ('-', r)
        } else {
            (' ', line)
        };
        let rest: String = rest.trim().chars().filter(|c| !c.is_control()).collect();
        if rest.is_empty() {
            continue;
        }
        let short: String = rest.chars().take(MAX_LINE_CHARS).collect();
        let cut = if short.len() < rest.len() { "…" } else { "" };
        out.push(format!("{sign} {short}{cut}"));
    }
    let extra = out.len().saturating_sub(MAX_DIFF_LINES);
    out.truncate(MAX_DIFF_LINES);
    (out, extra)
}

/// The message for one change, as (plain text, HTML).
fn change_message(url: &str, diff: &str) -> (String, String) {
    let (lines, extra) = diff_lines(diff);
    let more = if extra > 0 {
        format!("\n…and {extra} more lines")
    } else {
        String::new()
    };
    let body = lines.join("\n");
    let text = format!("🔔 The page changed: {url}\n{body}{more}");
    let html = format!(
        "🔔 <b>The page changed</b>: <a href=\"{}\">{}</a><pre><code>{}{}</code></pre>",
        escape_html(url),
        escape_html(url),
        escape_html(&body),
        escape_html(&more)
    );
    (text, html)
}

/// Changedetection's hook. Answers 200 for anything with the right secret, so Changedetection
/// doesn't keep retrying a change for a paused tracker.
pub async fn hook(
    State(app): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let denied = || err(StatusCode::FORBIDDEN, "denied");
    let t = app
        .bots
        .tracker(&id)
        .await
        .filter(|t| t.kind == KIND)
        .ok_or_else(denied)?;
    let given = headers
        .get(SECRET_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let secret = t.config["secret"].as_str().unwrap_or_default();
    if secret.is_empty() || !constant_time_eq(given.as_bytes(), secret.as_bytes()) {
        return Err(denied());
    }
    if body["uuid"].as_str() != t.config["watch"].as_str() || t.paused {
        return Ok(Json(json!({ "posted": false })));
    }
    let url = t.config["url"].as_str().unwrap_or_default();
    let (text, html) = change_message(url, body["diff"].as_str().unwrap_or_default());
    app.bots.post(&t.room_id, &text, &html).await;
    Ok(Json(json!({ "posted": true })))
}

/// A short reason for a page that won't load, without Changedetection's setup hints.
fn error_text(e: &str) -> String {
    let lower = e.to_ascii_lowercase();
    if lower.contains("fetch blocked") || lower.contains("private/reserved") {
        "that link points to a private or local address".into()
    } else if lower.contains("nameresolution") || lower.contains("name or service not known") {
        "couldn't find that website".into()
    } else if lower.contains("timed out") || lower.contains("timeout") {
        "the page took too long to load".into()
    } else if let Some(code) = lower.split("status code").nth(1).and_then(|s| {
        s.split(|c: char| !c.is_ascii_digit())
            .find(|s| !s.is_empty())
    }) {
        format!("the website answered {code}")
    } else if lower.contains("filter") && lower.contains("not") {
        "the page part to watch isn't on the page any more".into()
    } else {
        "couldn't load the page".into()
    }
}

/// Every SWEEP: removes watches no tracker owns, keeps pause in step, reports failing pages.
pub fn spawn(bots: Arc<Bots>) {
    if bots.matrix.is_none() || bots.changes.is_none() {
        return;
    }
    tokio::spawn(async move {
        let fails: Mutex<HashMap<String, u32>> = Mutex::new(HashMap::new());
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await; // let Changedetection start first
            sweep(&bots, &fails).await;
            tokio::time::sleep(SWEEP - Duration::from_secs(60)).await;
        }
    });
}

async fn sweep(bots: &Bots, fails: &Mutex<HashMap<String, u32>>) {
    let Some(changes) = bots.changes.as_ref() else {
        return;
    };
    let watches = match changes.watches().await {
        Ok(w) => w,
        Err(e) => {
            eprintln!("changes: {e}");
            return;
        }
    };
    let trackers = bots.all(KIND).await;
    let owned: HashMap<&str, &Tracker> = trackers
        .iter()
        .filter_map(|t| t.config["watch"].as_str().map(|w| (w, t)))
        .collect();
    if bots.store_ok() {
        for uuid in watches.keys().filter(|u| !owned.contains_key(u.as_str())) {
            match changes.delete(uuid).await {
                Ok(()) => eprintln!("changes: removed watch {uuid} (no tracker owns it)"),
                Err(e) => eprintln!("changes: couldn't remove watch {uuid}: {e}"),
            }
        }
    }
    let mut fails = fails.lock().await;
    fails.retain(|id, _| trackers.iter().any(|t| &t.id == id));
    for (uuid, t) in &owned {
        let Some(w) = watches.get(*uuid) else {
            eprintln!("changes: tracker {} lost its watch", t.id);
            continue;
        };
        if w["paused"].as_bool() != Some(t.paused) {
            let _ = changes.set_paused(uuid, t.paused).await;
        }
        if t.paused {
            continue;
        }
        match w["last_error"].as_str().filter(|e| !e.is_empty()) {
            Some(e) => {
                let n = fails.entry(t.id.clone()).or_default();
                *n += 1;
                if *n == FAILS_BEFORE_ALERT {
                    let msg = format!(
                        "I haven't been able to check the page for an hour: {}. I'll keep trying.",
                        error_text(e)
                    );
                    bots.post(&t.room_id, &msg, &escape_html(&msg)).await;
                }
            }
            None => {
                if fails.remove(&t.id).unwrap_or(0) >= FAILS_BEFORE_ALERT {
                    bots.post(&t.room_id, "The page loads again.", "The page loads again.")
                        .await;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn form_is_checked() {
        let (url, sel, every) = parse_request(
            &json!({ "url": " example.com/item ", "selector": " #price ", "every": "360" }),
        )
        .unwrap();
        assert_eq!(
            (url.as_str(), sel.as_str(), every),
            ("https://example.com/item", "#price", 360)
        );
        assert_eq!(
            parse_request(&json!({ "url": "https://a.com" })).unwrap().2,
            60,
            "an hour by default"
        );
        assert!(parse_request(&json!({ "url": "https://a.com", "every": "1" })).is_err());
        assert!(parse_request(&json!({ "url": "http://10.0.0.1/" })).is_err());
        assert!(
            parse_request(&json!({ "url": "https://a.com", "selector": "x".repeat(201) })).is_err()
        );
    }

    #[test]
    fn diffs_read_well() {
        let d = "(removed) beta\n(removed) \n(added) \n(added) delta <new>\n(changed) 10 dollars\n(into) 12 dollars";
        let (lines, extra) = diff_lines(d);
        assert_eq!(
            lines,
            ["- beta", "+ delta <new>", "- 10 dollars", "+ 12 dollars"]
        );
        assert_eq!(extra, 0);
        let (text, html) = change_message("https://a.com/x", d);
        assert!(text.contains("+ 12 dollars"));
        assert!(html.contains("+ delta &lt;new&gt;"), "page text is escaped");

        let long: String = (0..30).map(|i| format!("(added) line {i}\n")).collect();
        let (lines, extra) = diff_lines(&long);
        assert_eq!((lines.len(), extra), (MAX_DIFF_LINES, 10));
    }

    #[test]
    fn errors_are_short() {
        assert_eq!(error_text("Exception: Fetch blocked: 'http://192.168.1.1/' resolves to a private/reserved IP address. Set ALLOW_IANA_RESTRICTED_ADDRESSES=true"), "that link points to a private or local address");
        assert_eq!(
            error_text("NameResolutionError(...)"),
            "couldn't find that website"
        );
        assert_eq!(
            error_text("Error - Request returned a HTTP error code 404 Status Code 404"),
            "the website answered 404"
        );
    }

    #[test]
    fn intervals() {
        assert_eq!(every_text(15), "every 15 minutes");
        assert_eq!(every_text(60), "every hour");
        assert_eq!(every_text(360), "every 6 hours");
        assert_eq!(every_text(1440), "once a day");
    }
}
