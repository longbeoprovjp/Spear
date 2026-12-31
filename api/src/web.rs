//! Web page bot: every POLL, loads each tracked page and posts when its word or phrase appears
//! (or disappears, if the tracker asked for that), e.g. "in stock" appearing or "sold out" going
//! away. Pages are read as plain text with the HTML tags removed, so pages that only fill in their
//! text with scripts, or that need a login, won't work.
//!
//! Safety: the server loads links that people type in, from inside the home network. So it only
//! talks to public internet addresses. Names that resolve to this machine, the LAN, Tailscale or
//! link-local addresses are refused, both for the link itself and for every redirect. The check
//! runs in the DNS step on the addresses actually connected to, so a name can't pass the check and
//! then switch to a private address. Pages are cut off at MAX_BYTES and TIMEOUT.

use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use axum::http::StatusCode;
use serde_json::{json, Value};

use crate::{
    bots::{escape_html, Bots},
    err, ApiError,
};

const POLL: Duration = Duration::from_secs(15 * 60);
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_BYTES: usize = 3 * 1024 * 1024;
const MAX_URL_CHARS: usize = 2000;
const MAX_KEYWORD_CHARS: usize = 100;
/// Failed checks in a row before the bot says it can't load the page (4 x 15 min = 1 hour).
const FAILS_BEFORE_ALERT: u32 = 4;
const PRIVATE: &str = "that link points to a private or local address";

/// Whether an address is on the public internet (not this machine, the LAN, Tailscale, etc.).
fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || a == 0
                || a >= 240
                || (a == 100 && (b & 0xc0) == 64) // 100.64.0.0/10: carrier NAT, and Tailscale
                || (a == 192 && b == 0 && c == 0)
                || (a == 198 && (b & 0xfe) == 18)) // benchmarking range
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(v4));
            }
            let s = v6.segments();
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // unique local (includes Tailscale's fd7a:...)
                || (s[0] & 0xffc0) == 0xfe80 // link local
                || (s[0] == 0x64 && s[1] == 0xff9b) // NAT64: can reach private IPv4
                || (s[0] == 0x2001 && s[1] == 0xdb8)) // documentation
        }
    }
}

/// DNS lookups that drop every non-public address; a name with only private ones fails.
struct PublicOnly;

impl reqwest::dns::Resolve for PublicOnly {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(lookup_public(name.as_str().to_string()))
    }
}

async fn lookup_public(
    name: String,
) -> Result<reqwest::dns::Addrs, Box<dyn std::error::Error + Send + Sync>> {
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
        .await?
        .filter(|a| is_public(a.ip()))
        .collect();
    if addrs.is_empty() {
        return Err(PRIVATE.into());
    }
    Ok(Box::new(addrs.into_iter()))
}

/// Checks a link before loading it. Addresses typed as numbers (http://192.168.1.1) skip DNS, so
/// they are checked here; names are checked by PublicOnly.
fn check_url(u: &reqwest::Url) -> Result<(), String> {
    if !matches!(u.scheme(), "http" | "https") {
        return Err("only http:// and https:// links work".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("links with a username or password in them aren't supported".into());
    }
    let host = u.host_str().ok_or("that link has no website in it")?;
    if let Ok(ip) = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
    {
        if !is_public(ip) {
            return Err(PRIVATE.into());
        }
    }
    Ok(())
}

/// The HTTP client for user-given links: public addresses only, checked redirects, no proxy.
pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (compatible; Spear page watcher)")
        .timeout(TIMEOUT)
        .no_proxy()
        .dns_resolver(Arc::new(PublicOnly))
        .redirect(redirects())
        .build()
        .expect("http client")
}

/// Follow up to 5 redirects, each checked like the first link.
fn redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        match check_url(attempt.url()) {
            Ok(()) => attempt.follow(),
            Err(e) => attempt.error(e),
        }
    })
}

/// A short reason a page didn't load, for chat and the Bots page.
fn describe(e: &reqwest::Error) -> String {
    let mut src: Option<&dyn std::error::Error> = Some(e);
    while let Some(s) = src {
        let text = s.to_string();
        if text.contains(PRIVATE)
            || text.contains("too many redirects")
            || text.starts_with("only http")
        {
            return text;
        }
        src = s.source();
    }
    if e.is_timeout() {
        "the page took too long to load".into()
    } else if e.is_connect() {
        "couldn't connect to that website".into()
    } else {
        "couldn't load the page".into()
    }
}

/// Loads a page and returns its visible text.
pub async fn fetch_text(http: &reqwest::Client, url: &str) -> Result<String, String> {
    let u = reqwest::Url::parse(url).map_err(|_| "that isn't a valid link".to_string())?;
    check_url(&u)?;
    let mut res = http.get(u).send().await.map_err(|e| describe(&e))?;
    if !res.status().is_success() {
        return Err(format!("the website answered {}", res.status()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| describe(&e))? {
        let room = MAX_BYTES - body.len();
        body.extend_from_slice(&chunk[..chunk.len().min(room)]);
        if body.len() >= MAX_BYTES {
            break;
        }
    }
    Ok(page_text(&String::from_utf8_lossy(&body)))
}

/// The readable text of an HTML page: tags, scripts, styles and comments removed, the common
/// entities decoded, whitespace squeezed. Plain text passes through unchanged.
fn page_text(html: &str) -> String {
    // ASCII lowercasing keeps every byte offset the same, so `lower` and `html` line up.
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len() / 2);
    let mut i = 0;
    while let Some(lt) = lower[i..].find('<') {
        out.push_str(&html[i..i + lt]);
        let tag = &lower[i + lt..];
        // As in browsers, only a letter, '/', '!' or '?' right after '<' starts a tag: "< $50" is text.
        if !tag[1..].starts_with(|c: char| c.is_ascii_alphabetic() || "/!?".contains(c)) {
            out.push('<');
            i += lt + 1;
            continue;
        }
        out.push(' ');
        let end_marker = if tag.starts_with("<script") {
            "</script"
        } else if tag.starts_with("<style") {
            "</style"
        } else if tag.starts_with("<!--") {
            "-->"
        } else {
            ">"
        };
        let close = if end_marker == ">" {
            // An ordinary tag ends at the first '>' that is not inside a quoted
            // attribute value, so a comparison operator such as `price > sold out`
            // does not end the tag early.
            match tag_end_unquoted(tag) {
                Some(k) => k + 1,
                None => {
                    i = lower.len();
                    break;
                }
            }
        } else {
            let Some(m) = tag.find(end_marker) else {
                i = lower.len();
                break;
            };
            tag[m..].find('>').map(|k| m + k + 1).unwrap_or(tag.len())
        };
        i += lt + close;
    }
    out.push_str(&html[i.min(html.len())..]);
    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&#160;", " ")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Byte index of the `>` that ends `tag`, skipping any inside a quoted attribute value. As in
/// browsers, a quote only opens a value right after `=`. If that quote is never closed, the first
/// `>` counts, so one broken tag doesn't hide the rest of the page from the trackers.
/// Returns `None` when there is no `>` at all (incomplete input).
fn tag_end_unquoted(tag: &str) -> Option<usize> {
    let mut quote: Option<u8> = None;
    let mut after_equals = false;
    for (i, c) in tag.bytes().enumerate() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == b'>' => return Some(i),
            None if after_equals && (c == b'"' || c == b'\'') => quote = Some(c),
            None => {}
        }
        after_equals = quote.is_none() && (c == b'=' || (after_equals && c.is_ascii_whitespace()));
    }
    tag.find('>')
}

/// Where the keyword is in the text (ignoring upper/lower case), with a little text around it.
fn find(text: &str, keyword: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let at = lower.find(&keyword.to_ascii_lowercase())?;
    let mut start = at.saturating_sub(60);
    while !text.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = (at + keyword.len() + 60).min(text.len());
    while !text.is_char_boundary(end) {
        end += 1;
    }
    let pre = if start > 0 { "…" } else { "" };
    let post = if end < text.len() { "…" } else { "" };
    Some(format!("{pre}{}{post}", &text[start..end]))
}

/// Whether to post, given what the tracker waits for and whether the word was there before/now.
fn should_alert(when_gone: bool, was: bool, now: bool) -> bool {
    if when_gone {
        was && !now
    } else {
        !was && now
    }
}

/// Checks the Bots page form for a new web tracker. Returns (url, keyword, when).
pub fn parse_request(config: &Value) -> Result<(String, String, &'static str), ApiError> {
    let bad = |m: &str| err(StatusCode::BAD_REQUEST, m);
    let url = parse_url(config["url"].as_str().unwrap_or_default())?;
    let keyword: String = config["keyword"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .collect();
    if keyword.is_empty() || keyword.chars().count() > MAX_KEYWORD_CHARS {
        return Err(bad(&format!(
            "give a word or phrase to look for, 1-{MAX_KEYWORD_CHARS} characters"
        )));
    }
    let when = if config["when"].as_str() == Some("disappears") {
        "disappears"
    } else {
        "appears"
    };
    Ok((url, keyword, when))
}

/// A link typed on the Bots page: https:// added if missing, then checked like any link.
pub fn parse_url(input: &str) -> Result<String, ApiError> {
    let bad = |m: &str| err(StatusCode::BAD_REQUEST, m);
    let mut url = input.trim().to_string();
    if url.is_empty() || url.chars().count() > MAX_URL_CHARS {
        return Err(bad("paste the link of the page to watch"));
    }
    if !url.contains("://") {
        url = format!("https://{url}");
    }
    let parsed = reqwest::Url::parse(&url).map_err(|_| bad("that isn't a valid link"))?;
    check_url(&parsed).map_err(|e| bad(&e))?;
    Ok(parsed.to_string())
}

/// Builds the new tracker's settings, room topic and first message, after loading the page once
/// so a link that doesn't work is reported on the Bots page instead of in chat later.
pub async fn setup(bots: &Bots, config: &Value) -> Result<(Value, String, String), ApiError> {
    let (url, keyword, when) = parse_request(config)?;
    let text = fetch_text(&bots.web, &url).await.map_err(|e| {
        err(
            StatusCode::BAD_REQUEST,
            &format!("couldn't check that page: {e}"),
        )
    })?;
    let present = find(&text, &keyword).is_some();
    let host = reqwest::Url::parse(&url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default();
    let topic = format!("Watching {host} for \"{keyword}\"");
    let mut intro = format!(
        "I'll check {url} every 15 minutes and post here when \"{keyword}\" {when}. Right now it {} on the page.",
        if present { "is" } else { "isn't" }
    );
    if text.len() < 200 {
        intro.push_str(" The page shows very little text without running its scripts, so this site may not work with me.");
    }
    Ok((
        json!({ "url": url, "keyword": keyword, "when": when, "present": present }),
        topic,
        intro,
    ))
}

pub fn spawn(bots: Arc<Bots>) {
    if bots.matrix.is_none() {
        return;
    }
    tokio::spawn(async move {
        let mut fails: HashMap<String, u32> = HashMap::new();
        loop {
            tokio::time::sleep(POLL).await;
            let trackers = bots.active("web").await;
            fails.retain(|id, _| trackers.iter().any(|t| &t.id == id));
            for t in trackers {
                let (Some(url), Some(keyword)) =
                    (t.config["url"].as_str(), t.config["keyword"].as_str())
                else {
                    continue;
                };
                let text = match fetch_text(&bots.web, url).await {
                    Ok(text) => text,
                    Err(e) => {
                        let n = fails.entry(t.id.clone()).or_default();
                        *n += 1;
                        if *n == FAILS_BEFORE_ALERT {
                            let msg = format!("I haven't been able to load the page for an hour: {e}. I'll keep trying.");
                            bots.post(&t.room_id, &msg, &escape_html(&msg)).await;
                        }
                        continue;
                    }
                };
                if fails.remove(&t.id).unwrap_or(0) >= FAILS_BEFORE_ALERT {
                    bots.post(&t.room_id, "The page loads again.", "The page loads again.")
                        .await;
                }
                let found = find(&text, keyword);
                let was = t.config["present"].as_bool().unwrap_or(false);
                if found.is_some() == was {
                    continue;
                }
                let when_gone = t.config["when"].as_str() == Some("disappears");
                if should_alert(when_gone, was, found.is_some()) {
                    let (text, html) = match &found {
                        Some(snippet) => (
                            format!("🔔 \"{keyword}\" is on the page now: {snippet} {url}"),
                            format!(
                                "🔔 <b>“{}”</b> is on the page now:<br><i>{}</i><br><a href=\"{}\">{}</a>",
                                escape_html(keyword),
                                escape_html(snippet),
                                escape_html(url),
                                escape_html(url)
                            ),
                        ),
                        None => (
                            format!("🔔 \"{keyword}\" is gone from the page: {url}"),
                            format!(
                                "🔔 <b>“{}”</b> is gone from the page.<br><a href=\"{}\">{}</a>",
                                escape_html(keyword),
                                escape_html(url),
                                escape_html(url)
                            ),
                        ),
                    };
                    // Not sent (the chat server is down): the next check tries again.
                    if !bots.post(&t.room_id, &text, &html).await {
                        continue;
                    }
                }
                // Remember the new state either way, so the next change is noticed.
                bots.set_config(&t.id, "present", json!(found.is_some()))
                    .await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_addresses() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "192.168.1.10",
            "172.16.0.1",
            "100.100.1.2",
            "169.254.1.1",
            "0.0.0.0",
            "::1",
            "fd7a:115c:a1e0::1",
            "fe80::1",
            "::ffff:192.168.1.1",
        ] {
            assert!(!is_public(ip.parse().unwrap()), "{ip} should be blocked");
        }
        for ip in ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"] {
            assert!(is_public(ip.parse().unwrap()), "{ip} should be allowed");
        }
    }

    #[test]
    fn link_checks() {
        let ok = |u: &str| check_url(&reqwest::Url::parse(u).unwrap());
        assert!(ok("https://example.com/item?id=1").is_ok());
        assert!(ok("http://192.168.1.1/admin").is_err());
        assert!(ok("http://[::1]:8080/").is_err());
        assert!(
            ok("http://2130706433/").is_err(),
            "127.0.0.1 written as one number"
        );
        assert!(ok("file:///etc/passwd").is_err());
        assert!(ok("https://user:pw@example.com/").is_err());
    }

    #[test]
    fn form_is_checked() {
        let (url, kw, when) =
            parse_request(&json!({ "url": " example.com/shop ", "keyword": " In stock " }))
                .unwrap();
        assert_eq!(
            (url.as_str(), kw.as_str(), when),
            ("https://example.com/shop", "In stock", "appears")
        );
        assert_eq!(
            parse_request(&json!({ "url": "https://a.com", "keyword": "x", "when": "disappears" }))
                .unwrap()
                .2,
            "disappears"
        );
        assert!(parse_request(&json!({ "url": "https://a.com", "keyword": "  " })).is_err());
        assert!(
            parse_request(&json!({ "url": "http://localhost:8080", "keyword": "x" })).is_ok(),
            "names are checked when loading"
        );
        assert!(parse_request(&json!({ "url": "http://127.0.0.1", "keyword": "x" })).is_err());
    }

    #[test]
    fn text_from_html() {
        let html = "<html><head><style>.a{color:red}</style><script>var x = '<b>sold out</b>';</script></head>\
                    <body><!-- sold out --><h1>Widget</h1><p>Back&nbsp;in   <b>STOCK</b> &amp; ready</p></body></html>";
        let text = page_text(html);
        assert_eq!(text, "Widget Back in STOCK & ready");
        assert!(
            find(&text, "sold out").is_none(),
            "script, style and comments are skipped"
        );
        assert_eq!(
            find(&text, "in stock").as_deref(),
            Some("Widget Back in STOCK & ready")
        );
        assert_eq!(page_text("plain text, no tags"), "plain text, no tags");
        assert_eq!(page_text("broken <b"), "broken");
        // A less-than sign that doesn't start a tag is text.
        for text in [
            "Price < $50 — in stock",
            "2 < 3 and 5 > 4",
            "a <",
            "<3 in stock",
        ] {
            assert_eq!(page_text(text), text);
        }
        assert_eq!(
            page_text("<p>Price < $50</p><!-- x --><b>in stock</b>"),
            "Price < $50 in stock"
        );
        // A '>' inside a quoted attribute must not end the tag early: the comparison
        // operator stays hidden and only the visible text after the tag is kept.
        for open_tag in [
            "<p title=\"price > sold out\">",
            "<p title='price > sold out'>",
        ] {
            let text = page_text(&format!("{open_tag}Available</p>"));
            assert_eq!(text, "Available");
            assert!(
                find(&text, "sold out").is_none(),
                "quoted attribute text is not searchable"
            );
            assert!(
                find(&text, "available").is_some(),
                "visible keyword is kept"
            );
        }
        // Stray quotes must not hide the rest of the page.
        for (html, text) in [
            ("<a title=\"x>Available</a> sold out", "Available sold out"),
            ("<a title='x>Available</a> sold out", "Available sold out"),
            ("<p don't>Available</p> sold out", "Available sold out"),
            ("<a title=x\">Available</a> sold out", "Available sold out"),
            ("<p title = \"a > b\">Available</p>", "Available"),
        ] {
            assert_eq!(page_text(html), text, "{html}");
        }
    }

    #[test]
    fn snippet_is_cut_on_character_boundaries() {
        let text = format!("{}keyword{}", "é".repeat(80), "ü".repeat(80));
        let s = find(&text, "KEYWORD").unwrap();
        assert!(s.starts_with('…') && s.ends_with('…') && s.contains("keyword"));
    }

    /// A local server that redirects to a LAN address: the redirect must be refused. (The real
    /// client wouldn't even reach 127.0.0.1, so this one has only the redirect rule.)
    #[tokio::test]
    async fn redirect_to_private_address_is_refused() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (mut s, _) = listener.accept().await.unwrap();
            let _ = s.read(&mut [0u8; 1024]).await;
            let _ = s.write_all(b"HTTP/1.1 302 Found\r\nLocation: http://192.168.1.1/admin\r\nContent-Length: 0\r\n\r\n").await;
        });
        let c = reqwest::Client::builder()
            .no_proxy()
            .redirect(redirects())
            .build()
            .unwrap();
        let e = c.get(format!("http://{addr}/")).send().await.unwrap_err();
        assert_eq!(describe(&e), PRIVATE);
    }

    #[test]
    fn alerts() {
        assert!(should_alert(false, false, true), "appears");
        assert!(
            !should_alert(false, true, false),
            "gone, but waiting for it to appear"
        );
        assert!(should_alert(true, true, false), "disappears");
        assert!(!should_alert(true, false, true));
    }
}
