//! Security report for admins (Settings -> Security): who tried to log in, scan or probe the
//! server, read from Caddy's access log plus the login guard (login.rs).
//!
//! Caddy only logs requests that don't come from a signed-in Spear session (see the Caddyfile
//! `log_skip`), so this is bots, scanners and login pages, not friends chatting. The log lives
//! in the caddy_logs volume (SPEAR_ACCESS_LOG_DIR), rolled at 20 MiB, 10 files kept.

use std::{
    collections::HashMap,
    env,
    fs::File,
    io::{BufRead, BufReader},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{err, ApiError, AppState};

const MAX_IPS: usize = 30;
const MAX_PATHS: usize = 40;
const SAMPLE_PATHS: usize = 6;

/// Paths and file types that only scanners and exploit kits ask for. Nothing in Spear lives
/// under these.
const PROBE_PARTS: &[&str] = &[
    "wp-",
    "wordpress",
    "/.env",
    "/.git",
    "/.svn",
    "/.hg",
    "phpmyadmin",
    "/pma",
    "/cgi-bin",
    "/actuator",
    "/.aws",
    "/.ssh",
    "/.docker",
    "/vendor/phpunit",
    "/boaform",
    "/hnap1",
    "/server-status",
    "/solr",
    "/druid",
    "/owa/",
    "/ecp/",
    "/autodiscover",
    "/manager/html",
    "/console",
    "/telescope",
    "/_ignition",
    "/.ds_store",
    "xmlrpc",
    "/shell",
    "/goform",
    "/geoserver",
    "/.vscode",
    "/.idea",
    "/admin",
    "/administrator",
    "/struts",
    "/jenkins",
    "/remote/login",
    "/sslvpn",
    "/dana-na",
    "/global-protect",
    "/+cscoe+",
    "/mifs",
    "/v2/_catalog",
    "/containers/json",
    "/api/v1/pods",
    "/hudson",
    "/setup.cgi",
    "/cpanel",
    "/webmail",
    "/backup",
    "/phpinfo",
    "/config.php",
    "/info.php",
    "/.well-known/acme-challenge/../",
    "/aaa9",
    "/sdk",
    "/evox",
    "/nmap",
    "/portal",
];
const PROBE_ENDINGS: &[&str] = &[
    ".php", ".asp", ".aspx", ".jsp", ".cgi", ".pl", ".sql", ".bak", ".old", ".swp", ".zip", ".tar",
    ".gz", ".tgz", ".rar", ".7z", ".ini", ".conf", ".cfg", ".yml", ".yaml", ".env", ".log", ".sh",
    ".do", ".action", ".xml",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Wrong username or password.
    LoginFailed,
    /// Login refused by the per-IP limit or the account lock.
    LoginBlocked,
    /// Looked for something only scanners look for.
    Probe,
    /// Tried to talk server-to-server (federation is off).
    Federation,
    /// Hit a rate limit somewhere else.
    RateLimited,
}

/// What a logged request was, or None for ordinary traffic (app pages, logins that worked...).
pub fn classify(method: &str, uri: &str, status: u16) -> Option<Kind> {
    let path = uri.split('?').next().unwrap_or(uri).to_lowercase();
    if method == "POST" && path.starts_with("/_matrix/client/") && path.ends_with("/login") {
        return match status {
            403 => Some(Kind::LoginFailed),
            429 => Some(Kind::LoginBlocked),
            _ => None,
        };
    }
    if path.starts_with("/_matrix/federation") || path.starts_with("/_matrix/key") {
        // The one endpoint lk-jwt-service uses (it doesn't come from outside anyway).
        if path.starts_with("/_matrix/federation/v1/openid/userinfo") {
            return None;
        }
        return Some(Kind::Federation);
    }
    let odd_method = !matches!(
        method,
        "GET" | "HEAD" | "POST" | "PUT" | "DELETE" | "OPTIONS" | "PATCH"
    );
    let traversal = uri.contains("../") || uri.to_lowercase().contains("%2e%2e");
    if odd_method
        || traversal
        || PROBE_PARTS.iter().any(|p| path.contains(p))
        || PROBE_ENDINGS.iter().any(|e| path.ends_with(e))
    {
        return Some(Kind::Probe);
    }
    (status == 429).then_some(Kind::RateLimited)
}

#[derive(Default, Serialize)]
struct IpReport {
    ip: String,
    total: u64,
    kinds: HashMap<Kind, u64>,
    first: f64,
    last: f64,
    user_agent: String,
    paths: Vec<String>,
}

#[derive(Deserialize)]
pub struct ReportParams {
    #[serde(default = "default_hours")]
    hours: u64,
}
fn default_hours() -> u64 {
    24
}

fn log_files(dir: &str) -> Vec<std::path::PathBuf> {
    let mut files: Vec<_> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| {
                    let n = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    n.starts_with("access") && n.contains(".log") && !n.ends_with(".gz")
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
}

fn str_at<'a>(v: &'a Value, path: &[&str]) -> &'a str {
    let mut cur = v;
    for p in path {
        cur = &cur[*p];
    }
    cur.as_str().unwrap_or("")
}

pub async fn report(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(p): Query<ReportParams>,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    if !app.auth.is_admin(&user) {
        return Err(err(StatusCode::FORBIDDEN, "admins only"));
    }
    let hours = p.hours.clamp(1, 24 * 30);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);
    let since = now - (hours * 3600) as f64;
    let dir = env::var("SPEAR_ACCESS_LOG_DIR").unwrap_or_else(|_| "/var/log/caddy".into());
    let files = log_files(&dir);

    // Reading the log is plain blocking file work; keep it off the async threads.
    let (totals, ips, paths, days, oldest, lines) = tokio::task::spawn_blocking(move || {
        let mut totals: HashMap<Kind, u64> = HashMap::new();
        let mut ips: HashMap<String, IpReport> = HashMap::new();
        let mut paths: HashMap<String, u64> = HashMap::new();
        let mut days: HashMap<String, HashMap<Kind, u64>> = HashMap::new();
        let mut oldest = f64::MAX;
        let mut lines = 0u64;
        for f in files {
            let Ok(file) = File::open(&f) else { continue };
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                let Ok(v) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let ts = v["ts"].as_f64().unwrap_or(0.0);
                if ts > 0.0 && ts < oldest {
                    oldest = ts;
                }
                if ts < since {
                    continue;
                }
                lines += 1;
                let method = str_at(&v, &["request", "method"]);
                let uri = str_at(&v, &["request", "uri"]);
                let status = v["status"].as_u64().unwrap_or(0) as u16;
                let Some(kind) = classify(method, uri, status) else {
                    continue;
                };
                let ip = match str_at(&v, &["request", "client_ip"]) {
                    "" => str_at(&v, &["request", "remote_ip"]),
                    ip => ip,
                }
                .to_string();
                let ua = v["request"]["headers"]["User-Agent"][0]
                    .as_str()
                    .unwrap_or("")
                    .to_string();
                let path: String = uri.chars().take(160).collect();

                *totals.entry(kind).or_default() += 1;
                if matches!(kind, Kind::Probe | Kind::Federation) {
                    *paths
                        .entry(path.split('?').next().unwrap_or(&path).to_string())
                        .or_default() += 1;
                }
                let day = (ts as i64 / 86400).to_string();
                *days.entry(day).or_default().entry(kind).or_default() += 1;

                let r = ips.entry(ip.clone()).or_insert_with(|| IpReport {
                    ip,
                    first: ts,
                    ..Default::default()
                });
                r.total += 1;
                *r.kinds.entry(kind).or_default() += 1;
                r.first = r.first.min(ts);
                r.last = r.last.max(ts);
                if !ua.is_empty() {
                    r.user_agent = ua.chars().take(160).collect();
                }
                if r.paths.len() < SAMPLE_PATHS && !r.paths.contains(&path) {
                    r.paths.push(path);
                }
            }
        }
        (totals, ips, paths, days, oldest, lines)
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "couldn't read the log"))?;

    let mut ips: Vec<IpReport> = ips.into_values().collect();
    ips.sort_by_key(|a| std::cmp::Reverse(a.total));
    let distinct_ips = ips.len();
    ips.truncate(MAX_IPS);
    let mut paths: Vec<(String, u64)> = paths.into_iter().collect();
    paths.sort_by_key(|a| std::cmp::Reverse(a.1));
    paths.truncate(MAX_PATHS);
    let mut days: Vec<(i64, HashMap<Kind, u64>)> = days
        .into_iter()
        .map(|(d, k)| (d.parse::<i64>().unwrap_or(0) * 86400, k))
        .collect();
    days.sort_by_key(|d| d.0);

    let (locked, tried) = app.login.snapshot().await;
    let relay = app.relay.latest().await;
    Ok(Json(json!({
        "hours": hours,
        "log_since": if oldest == f64::MAX { Value::Null } else { json!(oldest) },
        "requests_logged": lines,
        "totals": totals,
        "distinct_ips": distinct_ips,
        "ips": ips,
        "paths": paths.into_iter().map(|(p, n)| json!({ "path": p, "count": n })).collect::<Vec<_>>(),
        "days": days.into_iter().map(|(d, k)| json!({ "day": d, "kinds": k })).collect::<Vec<_>>(),
        "login": { "locked": locked, "usernames_tried": tried },
        "relay": relay,
        "now": now,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies() {
        assert_eq!(classify("GET", "/wp-login.php", 200), Some(Kind::Probe));
        assert_eq!(classify("GET", "/.env", 200), Some(Kind::Probe));
        assert_eq!(
            classify("GET", "/cgi-bin/../../etc/passwd", 400),
            Some(Kind::Probe)
        );
        assert_eq!(classify("PROPFIND", "/", 405), Some(Kind::Probe));
        assert_eq!(
            classify("POST", "/_matrix/client/v3/login", 403),
            Some(Kind::LoginFailed)
        );
        assert_eq!(
            classify("POST", "/_matrix/client/v3/login", 429),
            Some(Kind::LoginBlocked)
        );
        assert_eq!(classify("POST", "/_matrix/client/v3/login", 200), None);
        assert_eq!(
            classify("GET", "/_matrix/federation/v1/version", 403),
            Some(Kind::Federation)
        );
        assert_eq!(
            classify("GET", "/_matrix/federation/v1/openid/userinfo", 200),
            None
        );
        assert_eq!(classify("GET", "/home/", 200), None);
        assert_eq!(classify("GET", "/assets/index-abc.js", 200), None);
        assert_eq!(classify("GET", "/config.json", 200), None);
        assert_eq!(
            classify(
                "GET",
                "/_matrix/client/v3/register/available?username=x",
                429
            ),
            Some(Kind::RateLimited)
        );
    }
}

#[cfg(test)]
mod more_tests {
    use super::*;

    #[test]
    fn reads_nested_string_values() {
        let value = json!({"request": {"method": "GET"}});
        assert_eq!(str_at(&value, &["request", "method"]), "GET");
    }

    #[test]
    fn returns_empty_for_missing_key_and_non_string_value() {
        let value = json!({"request": {"status": 200}});
        assert_eq!(str_at(&value, &["request", "method"]), "");
        assert_eq!(str_at(&value, &["request", "status"]), "");
    }
}
