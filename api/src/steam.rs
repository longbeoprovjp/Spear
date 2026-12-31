//! Steam bot: every POLL, asks Steam what each tracked player is doing and posts changes to their
//! tracker rooms: started/stopped a game, opened a lobby (with a Join link), joined a server.
//!
//! Uses the Steam Web API (GetPlayerSummaries, ResolveVanityURL) with SPEAR_STEAM_KEY. Steam only
//! reports the game if the player's profile and "Game details" are public. `lobbysteamid` is not
//! officially documented; it's present for games that use Steam matchmaking lobbies.

use std::{collections::HashMap, sync::Arc, time::Duration};

use axum::http::StatusCode;
use serde_json::Value;

use crate::{
    bots::{escape_html, Bots, Tracker},
    err, ApiError,
};

const API: &str = "https://api.steampowered.com";
const POLL: Duration = Duration::from_secs(60);

pub struct Player {
    pub steam_id: String,
    pub persona: String,
}

#[derive(Clone, Default, PartialEq, Debug)]
struct Activity {
    game_id: String,
    game: String,
    lobby: String,
    server: String,
    since: u64,
}

fn is_steam_id(s: &str) -> bool {
    s.len() == 17 && s.starts_with("7656") && s.bytes().all(|b| b.is_ascii_digit())
}

/// Accepts a profile link (steamcommunity.com/id/name or /profiles/7656...), a custom URL name,
/// or a SteamID64, and checks the profile is public.
pub async fn resolve_player(
    http: &reqwest::Client,
    key: &str,
    input: &str,
) -> Result<Player, ApiError> {
    let bad = |m: &str| err(StatusCode::BAD_REQUEST, m);
    let input = input.trim().trim_end_matches('/');
    if input.is_empty() || input.len() > 200 {
        return Err(bad("paste your Steam profile link"));
    }
    let tail = |marker: &str| {
        input
            .split(marker)
            .nth(1)
            .map(|s| s.split('/').next().unwrap_or("").to_string())
    };
    let steam_id = if is_steam_id(input) {
        input.to_string()
    } else if let Some(id) = tail("/profiles/").filter(|s| is_steam_id(s)) {
        id
    } else {
        let vanity = tail("/id/").unwrap_or_else(|| input.to_string());
        if vanity.is_empty()
            || !vanity
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err(bad("that doesn't look like a Steam profile link"));
        }
        let v: Value = http
            .get(format!("{API}/ISteamUser/ResolveVanityURL/v1/"))
            .query(&[("key", key), ("vanityurl", vanity.as_str())])
            .send()
            .await
            .map_err(|_| err(StatusCode::BAD_GATEWAY, "couldn't reach Steam"))?
            .json()
            .await
            .unwrap_or(Value::Null);
        match v["response"]["steamid"].as_str() {
            Some(id) if is_steam_id(id) => id.to_string(),
            _ => {
                return Err(bad(
                    "Steam doesn't know that profile name; paste the full profile link",
                ))
            }
        }
    };

    let players = summaries(http, key, std::slice::from_ref(&steam_id))
        .await
        .map_err(|_| err(StatusCode::BAD_GATEWAY, "couldn't reach Steam"))?;
    let p = players
        .first()
        .ok_or_else(|| bad("Steam doesn't know that profile"))?;
    if p["communityvisibilitystate"].as_i64() != Some(3) {
        return Err(bad("that Steam profile is private. In Steam: Edit Profile → Privacy Settings → set My profile and Game details to Public"));
    }
    Ok(Player {
        steam_id,
        persona: p["personaname"]
            .as_str()
            .unwrap_or("Steam player")
            .to_string(),
    })
}

/// GetPlayerSummaries for up to 100 ids. Never logs the URL (it contains the key).
async fn summaries(
    http: &reqwest::Client,
    key: &str,
    ids: &[String],
) -> Result<Vec<Value>, String> {
    let res = http
        .get(format!("{API}/ISteamUser/GetPlayerSummaries/v2/"))
        .query(&[("key", key), ("steamids", &ids.join(","))])
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    if !res.status().is_success() {
        return Err(format!("Steam answered {}", res.status()));
    }
    let v: Value = res.json().await.map_err(|e| e.without_url().to_string())?;
    Ok(v["response"]["players"]
        .as_array()
        .cloned()
        .unwrap_or_default())
}

fn activity_of(p: &Value, now: u64) -> Activity {
    let s = |k: &str| p[k].as_str().unwrap_or_default().to_string();
    let server = s("gameserverip");
    Activity {
        game_id: s("gameid"),
        game: s("gameextrainfo"),
        lobby: s("lobbysteamid"),
        server: if server.starts_with("0.0.0.0") {
            String::new()
        } else {
            server
        },
        since: now,
    }
}

fn duration(secs: u64) -> String {
    let m = secs / 60;
    if m < 1 {
        "under a minute".into()
    } else if m < 60 {
        format!("{m} min")
    } else {
        format!("{} h {} min", m / 60, m % 60)
    }
}

/// The messages for one player's change, as (plain text, HTML).
fn changes(
    bots: &Bots,
    steam_id: &str,
    persona: &str,
    old: &Activity,
    new: &Activity,
    now: u64,
) -> Vec<(String, String)> {
    let p = escape_html(persona);
    let game_name = |a: &Activity| {
        if a.game.is_empty() {
            "a game".to_string()
        } else {
            a.game.clone()
        }
    };
    let mut out = Vec::new();
    if old.game_id != new.game_id {
        if !old.game_id.is_empty() {
            let g = game_name(old);
            let d = duration(now.saturating_sub(old.since));
            out.push((
                format!("{persona} stopped playing {g} ({d})."),
                format!("{p} stopped playing <b>{}</b> ({d}).", escape_html(&g)),
            ));
        }
        if !new.game_id.is_empty() {
            let g = game_name(new);
            out.push((
                format!("🎮 {persona} started playing {g}."),
                format!("🎮 {p} started playing <b>{}</b>.", escape_html(&g)),
            ));
        }
    }
    let base = format!("https://{}/api/bots/steam/join", bots.host);
    if !new.lobby.is_empty() && new.lobby != old.lobby && !new.game_id.is_empty() {
        let link = format!(
            "{base}?app={}&lobby={}&id={steam_id}",
            new.game_id, new.lobby
        );
        let g = game_name(new);
        out.push((
            format!("🟢 {persona} is in a lobby in {g}. Join: {link}"),
            format!(
                "🟢 {p} is in a lobby in <b>{}</b>. <a href=\"{}\">Join lobby</a> (opens Steam)",
                escape_html(&g),
                escape_html(&link)
            ),
        ));
    }
    if !new.server.is_empty() && new.server != old.server {
        let link = format!("{base}?server={}", new.server);
        let g = game_name(new);
        out.push((
            format!("{persona} joined a server in {g}. Join: {link}"),
            format!(
                "{p} joined a server in <b>{}</b>. <a href=\"{}\">Join server</a> (opens Steam)",
                escape_html(&g),
                escape_html(&link)
            ),
        ));
    }
    out
}

pub fn spawn(bots: Arc<Bots>) {
    let (Some(key), true) = (bots.steam_key.clone(), bots.matrix.is_some()) else {
        return;
    };
    tokio::spawn(async move {
        let mut last: HashMap<String, Activity> = HashMap::new();
        loop {
            tokio::time::sleep(POLL).await;
            let trackers = bots.active("steam").await;
            let mut by_player: HashMap<String, Vec<Tracker>> = HashMap::new();
            for t in trackers {
                if let Some(id) = t.config["steam_id"].as_str() {
                    by_player.entry(id.to_string()).or_default().push(t);
                }
            }
            let ids: Vec<String> = by_player.keys().cloned().collect();
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            for chunk in ids.chunks(100) {
                let players = match summaries(&bots.http, &key, chunk).await {
                    Ok(p) => p,
                    Err(e) => {
                        eprintln!("steam: {e}");
                        continue;
                    }
                };
                for p in players {
                    let Some(id) = p["steamid"].as_str() else {
                        continue;
                    };
                    let mut new = activity_of(&p, now);
                    let persona = p["personaname"].as_str().unwrap_or("Steam player");
                    let Some(old) = last.get(id).cloned() else {
                        // First look after a restart or a new tracker: remember, don't announce.
                        last.insert(id.to_string(), new);
                        continue;
                    };
                    if old.game_id == new.game_id {
                        new.since = old.since; // still the same session
                    }
                    for (text, html) in changes(&bots, id, persona, &old, &new, now) {
                        for t in by_player.get(id).into_iter().flatten() {
                            bots.post(&t.room_id, &text, &html).await;
                        }
                    }
                    last.insert(id.to_string(), new);
                }
            }
            last.retain(|id, _| by_player.contains_key(id));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn act(game_id: &str, game: &str, lobby: &str, server: &str, since: u64) -> Activity {
        Activity {
            game_id: game_id.into(),
            game: game.into(),
            lobby: lobby.into(),
            server: server.into(),
            since,
        }
    }

    #[test]
    fn steam_ids() {
        assert!(is_steam_id("76561197960287930"));
        assert!(!is_steam_id("12345"));
        assert!(!is_steam_id("7656119796028793x"));
    }

    #[test]
    fn messages_for_changes() {
        let bots = Bots::for_tests("chat.example");
        let idle = act("", "", "", "", 0);
        let cs = act("730", "Counter-Strike 2", "", "", 100);
        let m = changes(&bots, "76561197960287930", "Kai", &idle, &cs, 100);
        assert_eq!(m.len(), 1);
        assert!(m[0].0.contains("started playing Counter-Strike 2"));

        let lobby = act("730", "Counter-Strike 2", "109775241000000000", "", 100);
        let m = changes(&bots, "76561197960287930", "Kai", &cs, &lobby, 160);
        assert_eq!(m.len(), 1);
        assert!(m[0].1.contains("https://chat.example/api/bots/steam/join?app=730&amp;lobby=109775241000000000&amp;id=76561197960287930")
            || m[0].1.contains("https://chat.example/api/bots/steam/join?app=730&lobby=109775241000000000&id=76561197960287930"));

        let m = changes(
            &bots,
            "76561197960287930",
            "<b>Kai</b>",
            &lobby,
            &idle,
            100 + 3720,
        );
        assert_eq!(m.len(), 1);
        assert!(m[0]
            .0
            .contains("stopped playing Counter-Strike 2 (1 h 2 min)"));
        assert!(
            m[0].1.starts_with("&lt;b&gt;Kai"),
            "persona is escaped in HTML"
        );
    }
}
