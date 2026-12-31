//! Link safety: is a clicked link on a known phishing list? The lists are downloaded here and
//! checked in memory, so the links people click never leave this server.
//!
//!   Phishing.Database ACTIVE domains (MIT, ~400k hosts): whole hosts. A host matches if it or
//!     one of its parent domains is listed.
//!   OpenPhish community feed (non-commercial use, ~300 newest URLs, updated every 12 h):
//!     entries with a path match that URL (and anything under it); bare-host entries match the host.
//!
//! Refreshed at startup and every REFRESH. If a download fails or holds nothing usable, the previous copy stays.

use std::{
    collections::HashSet,
    sync::{Arc, RwLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{err, ApiError, AppState};

// Where github.com/Phishing-Database/Phishing.Database publishes its list (no longer in the repository itself).
const PHISHING_DATABASE: &str = "https://phish.co.za/latest/phishing-domains-ACTIVE.txt";
const OPENPHISH: &str =
    "https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt";
const REFRESH: Duration = Duration::from_secs(6 * 60 * 60);
const RETRY: Duration = Duration::from_secs(10 * 60);

#[derive(Default)]
struct Lists {
    /// From Phishing.Database.
    hosts: HashSet<String>,
    /// From OpenPhish: whole sites.
    feed_hosts: HashSet<String>,
    /// host + path prefixes (no scheme, no trailing slash), from OpenPhish entries with a path.
    url_prefixes: Vec<String>,
    /// When the Phishing.Database list, by far the bigger one, was last loaded.
    updated: Option<u64>,
}

impl Lists {
    /// Replaces the Phishing.Database part; a list that looks cut off is refused.
    fn set_domains(&mut self, text: &str) -> Result<(), String> {
        let hosts: HashSet<String> = text
            .lines()
            .map(|l| l.trim().trim_end_matches('.').to_ascii_lowercase())
            .filter(|l| !l.is_empty() && !l.starts_with('#') && l.contains('.'))
            .collect();
        if hosts.len() < 1000 {
            return Err(format!(
                "domain list looks truncated ({} entries); keeping the old one",
                hosts.len()
            ));
        }
        self.hosts = hosts;
        self.updated = Some(now());
        Ok(())
    }

    /// Replaces the OpenPhish part; a feed without a single usable link is refused.
    fn set_feed(&mut self, text: &str) -> Result<(), String> {
        let mut feed_hosts = HashSet::new();
        let mut url_prefixes = Vec::new();
        for (host, full) in text.lines().filter_map(normalize) {
            if full == host {
                feed_hosts.insert(host);
            } else {
                url_prefixes.push(full);
            }
        }
        if feed_hosts.is_empty() && url_prefixes.is_empty() {
            return Err("OpenPhish feed has no usable entries".into());
        }
        self.feed_hosts = feed_hosts;
        self.url_prefixes = url_prefixes;
        Ok(())
    }
}

pub struct Links {
    lists: RwLock<Lists>,
    client: reqwest::Client,
}

#[derive(Deserialize)]
pub struct CheckParams {
    url: String,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// "https://Evil.example/a/b/?x=1" -> ("evil.example", "evil.example/a/b?x=1")
fn normalize(url: &str) -> Option<(String, String)> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    let host = parsed
        .host_str()?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let mut rest = parsed.path().trim_end_matches('/').to_string();
    if let Some(q) = parsed.query() {
        rest.push('?');
        rest.push_str(q);
    }
    Some((host.clone(), format!("{host}{rest}")))
}

impl Links {
    pub fn new() -> Arc<Self> {
        let client = reqwest::Client::builder()
            .user_agent("Spear/1.0 (link safety lists)")
            .timeout(Duration::from_secs(90))
            .build()
            .expect("http client");
        let me = Arc::new(Self {
            lists: RwLock::new(Lists::default()),
            client,
        });
        let worker = me.clone();
        tokio::spawn(async move {
            loop {
                let wait = match worker.refresh().await {
                    Ok(n) => {
                        eprintln!("links: loaded {n} phishing entries");
                        REFRESH
                    }
                    Err(e) => {
                        eprintln!("links: list refresh failed: {e}");
                        RETRY
                    }
                };
                tokio::time::sleep(wait).await;
            }
        });
        me
    }

    async fn fetch(&self, url: &str) -> Result<String, String> {
        let res = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("{url}: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("{url}: HTTP {}", res.status()));
        }
        res.text().await.map_err(|e| format!("{url}: {e}"))
    }

    async fn refresh(&self) -> Result<usize, String> {
        let (domains, feed) = tokio::join!(self.fetch(PHISHING_DATABASE), self.fetch(OPENPHISH));
        let mut lists = self.lists.write().expect("lists lock");
        // Each list on its own: when one can't be had, the other still counts, and so does its last copy.
        if let Err(e) = feed.and_then(|text| lists.set_feed(&text)) {
            eprintln!("links: {e} (keeping the last OpenPhish list)");
        }
        lists.set_domains(&domains?)?;
        Ok(lists.hosts.len() + lists.feed_hosts.len() + lists.url_prefixes.len())
    }

    fn check(&self, url: &str) -> Value {
        let lists = self.lists.read().expect("lists lock");
        let Some((host, full)) = normalize(url) else {
            return json!({ "listed": false, "ready": lists.updated.is_some(), "error": "not a valid link" });
        };
        // The host itself and each parent domain (a.b.evil.com, b.evil.com, evil.com), never a bare TLD.
        let labels: Vec<&str> = host.split('.').collect();
        let host_hit = (0..labels.len().saturating_sub(1))
            .map(|i| labels[i..].join("."))
            .find(|h| lists.hosts.contains(h) || lists.feed_hosts.contains(h));
        let url_hit = lists.url_prefixes.iter().find(|p| {
            full == **p || full.starts_with(&format!("{p}/")) || full.starts_with(&format!("{p}?"))
        });
        let listed = host_hit.is_some() || url_hit.is_some();
        json!({
            "listed": listed,
            "reason": if listed { "This site is on a list of known phishing sites (Phishing.Database / OpenPhish)." } else { "" },
            "ready": lists.updated.is_some(),
            "updated": lists.updated,
        })
    }
}

pub async fn check(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(p): Query<CheckParams>,
) -> Result<Json<Value>, ApiError> {
    app.auth.authorize(&headers).await?;
    if p.url.len() > 4096 {
        return Err(err(StatusCode::BAD_REQUEST, "link is too long"));
    }
    Ok(Json(app.links.check(&p.url)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(hosts: &[&str], prefixes: &[&str]) -> Links {
        Links {
            lists: RwLock::new(Lists {
                hosts: hosts.iter().map(|s| s.to_string()).collect(),
                feed_hosts: HashSet::new(),
                url_prefixes: prefixes.iter().map(|s| s.to_string()).collect(),
                updated: Some(1),
            }),
            client: reqwest::Client::new(),
        }
    }

    #[test]
    fn matches_hosts_parents_and_prefixes() {
        let l = with(
            &["evil.example", "bad.host.example"],
            &["sites.example/view/phish"],
        );
        let listed = |u: &str| l.check(u)["listed"].as_bool().unwrap();
        assert!(listed("https://evil.example/login"));
        assert!(listed("https://WWW.Evil.Example."));
        assert!(listed("http://a.b.evil.example/x"));
        assert!(listed("https://bad.host.example/"));
        assert!(
            !listed("https://host.example/"),
            "parent of a listed host is not listed"
        );
        assert!(!listed("https://notevil.example/"));
        assert!(listed("https://sites.example/view/phish"));
        assert!(listed("https://sites.example/view/phish/page2"));
        assert!(
            !listed("https://sites.example/view/phishing-tips"),
            "prefix must end at a path boundary"
        );
        assert!(!listed("https://sites.example/view/other"));
        assert!(!listed("not a url"));
    }
}

#[cfg(test)]
mod more_tests {
    use super::*;

    #[test]
    fn normalizes_schemes_host_case_www_paths_and_trailing_slash() {
        assert_eq!(
            normalize(" HTTPS://WWW.Evil.Example/a/b/?x=1 "),
            Some(("www.evil.example".into(), "www.evil.example/a/b?x=1".into()))
        );
        assert_eq!(
            normalize("http://Example.COM./path/"),
            Some(("example.com".into(), "example.com/path".into()))
        );
        assert_eq!(
            normalize("https://example.com/"),
            Some(("example.com".into(), "example.com".into()))
        );
    }

    #[test]
    fn a_bad_list_leaves_the_rest_alone() {
        let mut l = Lists::default();
        l.set_feed("https://feed.example/\nhttps://sites.example/a/\nnot a url\n")
            .unwrap();
        assert!(l.set_domains("404: Not Found").is_err());
        assert!(l.feed_hosts.contains("feed.example") && l.url_prefixes == ["sites.example/a"]);
        assert!(l.updated.is_none());

        let many: String = (0..1000).map(|n| format!("Bad{n}.example\n")).collect();
        l.set_domains(&many).unwrap();
        assert!(l.set_domains("").is_err());
        l.set_feed("https://other.example/").unwrap();
        assert!(l.hosts.contains("bad7.example") && l.hosts.len() == 1000);
        assert!(l.feed_hosts.contains("other.example") && !l.feed_hosts.contains("feed.example"));
    }

    #[test]
    fn a_feed_without_usable_entries_keeps_the_last_one() {
        let links = Links {
            lists: RwLock::new(Lists::default()),
            client: reqwest::Client::new(),
        };
        let set_feed = |text: &str| links.lists.write().unwrap().set_feed(text);
        let listed = |u: &str| links.check(u)["listed"].as_bool().unwrap();

        set_feed("https://feed.example/\nhttps://sites.example/a/\nnot a url\n").unwrap();
        for bad in ["", " \n\t\n", "temporarily unavailable"] {
            assert!(set_feed(bad).is_err(), "{bad:?} is refused");
            assert!(listed("https://feed.example/"), "host kept after {bad:?}");
            assert!(listed("https://sites.example/a"), "path kept after {bad:?}");
        }

        set_feed("https://other.example/\nnot a url\nhttps://sites.example/b\n").unwrap();
        assert!(listed("https://other.example/") && listed("https://sites.example/b"));
        assert!(!listed("https://feed.example/") && !listed("https://sites.example/a"));
    }

    /// The real lists: `cargo test real_lists -- --ignored`
    #[tokio::test]
    #[ignore = "needs the internet"]
    async fn real_lists_load() {
        let links = Links {
            lists: RwLock::new(Lists::default()),
            client: reqwest::Client::new(),
        };
        assert!(links.refresh().await.unwrap() > 100_000);
        assert_eq!(links.check("https://github.com/")["listed"], false);
        assert_eq!(links.check("https://www.google.com/")["listed"], false);
    }

    #[test]
    fn rejects_garbage_and_empty_links() {
        assert_eq!(normalize("not a url"), None);
        assert_eq!(normalize(""), None);
        assert_eq!(normalize("   "), None);
    }
}
