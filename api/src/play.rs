//! Makes private game rooms so everyone in a call can open the same link.
//! The idea and the sites' room addresses come from rocketcrab (MIT, github.com/tannerkrewson/rocketcrab).

use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    Json,
};
use rand::RngCore;
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::{err, ApiError, AppState};

const MAX_BYTES: usize = 64 * 1024;
const ROOM_LIMIT: usize = 10;
const ROOM_WINDOW: Duration = Duration::from_secs(10 * 60);

pub struct Play {
    client: reqwest::Client,
    rooms: Mutex<HashMap<String, Vec<Instant>>>,
}

#[derive(Deserialize)]
pub struct RoomParams {
    game: String,
}

enum RoomRequest {
    Post {
        address: &'static str,
        body: Value,
        field: &'static str,
        link: &'static str,
    },
    Netgames(&'static str),
}

fn random_hex() -> String {
    format!("{:016x}", rand::rng().next_u64())
}

fn uuid_v4() -> String {
    let mut bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = format!("{:032x}", u128::from_be_bytes(bytes));
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

/// The caller picks a game. All addresses and room settings come from here.
fn room_request(game: &str) -> Option<(&'static str, RoomRequest)> {
    use RoomRequest::{Netgames, Post};

    Some(match game {
        "doodleguesser" => (
            "DoodleGuesser",
            Post {
                address: "https://doodleguesser.com/api/room",
                body: json!({
                    "visibility": "private",
                    "totalRounds": 3,
                    "wordChoiceCount": 2,
                    "customWords": "",
                }),
                field: "code",
                link: "https://doodleguesser.com/room/",
            },
        ),
        "letterderby" => (
            "Letter Derby",
            Post {
                address: "https://letterderby.com/api/rooms",
                body: json!({ "playerId": uuid_v4() }),
                field: "code",
                link: "https://letterderby.com/room/",
            },
        ),
        "songless" => (
            "Songless",
            Post {
                address: "https://songless.info/api/party/rooms",
                body: json!({ "isPublic": false, "chart": "US" }),
                field: "code",
                link: "https://songless.info/party/",
            },
        ),
        "bombparty" | "popsauce" => (
            "JKLM.fun",
            Post {
                address: "https://jklm.fun/api/startRoom",
                body: json!({
                    "name": "Friends",
                    "isPublic": false,
                    "gameId": game,
                    "creatorUserToken": random_hex(),
                }),
                field: "roomCode",
                link: "https://jklm.fun/",
            },
        ),
        "beanbag" => (
            "Beanbag",
            Post {
                address: "https://bbserver.joinity.site/matchmake/create/beanbag",
                body: json!({
                    "name": "Friends",
                    "avatar": "{\"id\":\"4\"}",
                    "playerId": format!("p_{}", random_hex()),
                    "lobbyLanguage": "en",
                }),
                field: "roomId",
                link: "https://beanbag.joinity.site/?room=",
            },
        ),
        "werewolf" => ("Netgames", Netgames("onu-werewolf")),
        "loveletter" => ("Netgames", Netgames("love-letter")),
        _ => return None,
    })
}

fn valid_code(code: &str) -> bool {
    (1..=32).contains(&code.len())
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn room_code<'a>(body: &'a Value, field: &str) -> Option<&'a str> {
    let value = body.get(field)?.as_str()?;
    let code = if field == "roomId" {
        value.split_once('-')?.0
    } else {
        value
    };
    valid_code(code).then_some(code)
}

/// Check each redirect before sending another request.
fn netgames_redirect(base: &Url, location: &str) -> Option<Url> {
    let url = base.join(location).ok()?;
    if url.scheme() != "https"
        || url.host_str() != Some("netgames.io")
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    Some(url)
}

fn netgames_room(url: &Url, game: &str) -> bool {
    let prefix = format!("/games/{game}/rooms/");
    url.path().strip_prefix(&prefix).is_some_and(valid_code)
}

/// Count attempts before contacting the site so simultaneous calls share the limit.
fn allow_room(rooms: &mut HashMap<String, Vec<Instant>>, user: &str, now: Instant) -> bool {
    rooms.retain(|_, times| {
        times.retain(|&at| now.duration_since(at) < ROOM_WINDOW);
        !times.is_empty()
    });
    let times = rooms.entry(user.to_string()).or_default();
    if times.len() >= ROOM_LIMIT {
        return false;
    }
    times.push(now);
    true
}

/// Count bytes as they arrive even if the site didn't send a length.
async fn read_body(mut res: reqwest::Response) -> Option<Vec<u8>> {
    if res.content_length().is_some_and(|n| n > MAX_BYTES as u64) {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

impl Play {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("Mozilla/5.0 (compatible; Spear games)")
            .build()
            .expect("http client");
        Self {
            client,
            rooms: Mutex::new(HashMap::new()),
        }
    }

    async fn netgames(&self, game: &str) -> Option<String> {
        let mut url = Url::parse(&format!("https://netgames.io/games/{game}/new")).ok()?;
        for redirects in 0..=3 {
            let res = self.client.get(url.clone()).send().await.ok()?;
            if res.status().is_success() {
                if !netgames_room(&url, game) {
                    return None;
                }
                return Some(url.to_string()); // the page itself isn't needed
            }
            if !res.status().is_redirection() || redirects == 3 {
                return None;
            }
            let location = res.headers().get(header::LOCATION)?.to_str().ok()?;
            url = netgames_redirect(&url, location)?;
        }
        None
    }

    async fn create(&self, request: RoomRequest) -> Option<String> {
        match request {
            RoomRequest::Post {
                address,
                body,
                field,
                link,
            } => {
                let res = self.client.post(address).json(&body).send().await.ok()?;
                if !res.status().is_success() {
                    return None;
                }
                let bytes = read_body(res).await?;
                let answer: Value = serde_json::from_slice(&bytes).ok()?;
                let code = room_code(&answer, field)?;
                Some(format!("{link}{code}"))
            }
            RoomRequest::Netgames(game) => self.netgames(game).await,
        }
    }
}

pub async fn make_room(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(p): Json<RoomParams>,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let (site, request) = room_request(&p.game)
        .ok_or_else(|| err(StatusCode::BAD_REQUEST, "that game isn't on the list"))?;
    {
        let mut rooms = app.play.rooms.lock().await;
        if !allow_room(&mut rooms, &user, Instant::now()) {
            return Err(err(
                StatusCode::TOO_MANY_REQUESTS,
                "that's a lot of rooms, wait a few minutes",
            ));
        }
    }
    let url = app.play.create(request).await.ok_or_else(|| {
        err(
            StatusCode::BAD_GATEWAY,
            &format!("{site} couldn't make a room. Try again in a moment."),
        )
    })?;
    Ok(Json(json!({ "url": url })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_short_and_safe_in_links() {
        for code in ["a", "Z9", "Ab-12_x", "-", "_", &"a".repeat(32)] {
            assert!(valid_code(code), "{code}");
        }
        for code in ["", "a/b", "a b", "a?b", "a#b", "a%20", "é", &"a".repeat(33)] {
            assert!(!valid_code(code), "{code}");
        }
    }

    #[test]
    fn picks_the_code_for_each_site() {
        for (game, answer, expected) in [
            ("doodleguesser", json!({ "code": "AB-12" }), "AB-12"),
            ("letterderby", json!({ "code": "X_4" }), "X_4"),
            ("songless", json!({ "code": "song9" }), "song9"),
            ("bombparty", json!({ "roomCode": "ABCD" }), "ABCD"),
            ("popsauce", json!({ "roomCode": "EFGH" }), "EFGH"),
            ("beanbag", json!({ "roomId": "LONDON-Z3AD" }), "LONDON"),
        ] {
            let (_, RoomRequest::Post { field, .. }) = room_request(game).unwrap() else {
                panic!("expected a POST for {game}");
            };
            assert_eq!(room_code(&answer, field), Some(expected), "{game}");
        }
        assert_eq!(
            room_code(&json!({ "roomId": "ABC-DEF-GHI" }), "roomId"),
            Some("ABC")
        );
        assert!(room_code(&json!({ "roomId": "-XYZ" }), "roomId").is_none());
        assert!(room_code(&json!({ "roomId": "ABC" }), "roomId").is_none());
        assert!(room_code(&json!({ "code": "a/b" }), "code").is_none());
        assert!(room_code(&json!({ "code": 123 }), "code").is_none());
        assert!(room_code(&json!({ "code": "ABC" }), "roomCode").is_none());
        assert!(room_request("unknown").is_none());
    }

    #[test]
    fn uuid_has_version_and_variant_bits() {
        let id = uuid_v4();
        assert_eq!(id.len(), 36);
        for (i, b) in id.bytes().enumerate() {
            if matches!(i, 8 | 13 | 18 | 23) {
                assert_eq!(b, b'-');
            } else {
                assert!(b.is_ascii_hexdigit() && !b.is_ascii_uppercase());
            }
        }
        assert_eq!(id.as_bytes()[14], b'4');
        assert!(matches!(id.as_bytes()[19], b'8' | b'9' | b'a' | b'b'));
    }

    #[test]
    fn netgames_redirects_stay_on_the_site() {
        let base = Url::parse("https://netgames.io/games/onu-werewolf/new").unwrap();
        let room = netgames_redirect(&base, "rooms/Ab_9").unwrap();
        assert_eq!(
            room.as_str(),
            "https://netgames.io/games/onu-werewolf/rooms/Ab_9"
        );
        assert!(netgames_room(&room, "onu-werewolf"));
        assert!(!netgames_room(&room, "love-letter"));
        assert!(netgames_redirect(&base, "https://netgames.io:443/x").is_some());
        for bad in [
            "https://evil.example/x",
            "//evil.example/x",
            "https://netgames.io.evil.example/x",
            "http://netgames.io/x",
            "https://netgames.io:8443/x",
            "https://user@netgames.io/x",
            "https://user:pass@netgames.io/x",
            "https://:pass@netgames.io/x",
        ] {
            assert!(netgames_redirect(&base, bad).is_none(), "{bad}");
        }
        for bad in [
            "/games/onu-werewolf/new",
            "/games/onu-werewolf/rooms/",
            "/games/onu-werewolf/rooms/A/B",
            "/games/onu-werewolf/rooms/A%2FB",
            "/games/love-letter/rooms/ABC",
            "/other/rooms/ABC",
        ] {
            let url = netgames_redirect(&base, bad).unwrap();
            assert!(!netgames_room(&url, "onu-werewolf"), "{bad}");
        }
    }

    #[test]
    fn room_limit_is_per_person_and_expires() {
        let mut rooms = HashMap::new();
        let now = Instant::now();
        for _ in 0..10 {
            assert!(allow_room(&mut rooms, "alice", now));
        }
        assert!(!allow_room(&mut rooms, "alice", now));
        assert!(allow_room(&mut rooms, "bob", now));
        assert!(!allow_room(
            &mut rooms,
            "alice",
            now + Duration::from_secs(599)
        ));
        assert!(allow_room(&mut rooms, "alice", now + ROOM_WINDOW));
        assert_eq!(rooms["alice"].len(), 1);
        assert!(!rooms.contains_key("bob"));
    }
}
