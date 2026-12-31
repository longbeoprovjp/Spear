//! Shares seats, turns and moves for chess during a call.
//! Each client checks the board with chess.js.

use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    extract::{rejection::JsonRejection, Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::{
    sync::{watch, Mutex},
    time::timeout,
};

use crate::{err, ApiError, AppState};

const GAME_LIMIT: usize = 500;
const GAME_LIFETIME: Duration = Duration::from_secs(24 * 60 * 60);
const CREATE_LIMIT: usize = 20;
const CREATE_WINDOW: Duration = Duration::from_secs(10 * 60);
const WAIT: Duration = Duration::from_secs(25);
const MOVE_LIMIT: usize = 600;

pub struct Chess {
    rooms: Mutex<Rooms>,
}

#[derive(Default)]
struct Rooms {
    games: HashMap<String, Room>,
    created: HashMap<String, Vec<Instant>>,
}

struct Room {
    game: Game,
    used: Instant,
    changed: watch::Sender<()>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Side {
    White,
    Black,
}

impl Side {
    fn other(self) -> Self {
        match self {
            Self::White => Self::Black,
            Self::Black => Self::White,
        }
    }
}

#[derive(Debug, PartialEq, Serialize)]
struct Game {
    seq: u64,
    white: Option<String>,
    black: Option<String>,
    moves: Vec<String>,
    over: bool,
    winner: Option<Side>,
    ended: Option<&'static str>,
    offer: Option<Side>,
    round: u32,
}

#[derive(Deserialize)]
pub struct GetParams {
    seen: Option<u64>,
}

#[derive(Deserialize)]
pub struct Action {
    seq: u64,
    action: String,
    side: Option<String>,
    #[serde(rename = "move")]
    mv: Option<String>,
    over: Option<bool>,
}

fn valid_move(mv: &str) -> bool {
    let bytes = mv.as_bytes();
    (bytes.len() == 4 || (bytes.len() == 5 && matches!(bytes[4], b'q' | b'r' | b'b' | b'n')))
        && (b'a'..=b'h').contains(&bytes[0])
        && (b'1'..=b'8').contains(&bytes[1])
        && (b'a'..=b'h').contains(&bytes[2])
        && (b'1'..=b'8').contains(&bytes[3])
}

impl Game {
    fn new() -> Self {
        Self {
            seq: 1,
            white: None,
            black: None,
            moves: Vec::new(),
            over: false,
            winner: None,
            ended: None,
            offer: None,
            round: 1,
        }
    }

    fn side(&self, user: &str) -> Result<Side, &'static str> {
        if self.white.as_deref() == Some(user) {
            Ok(Side::White)
        } else if self.black.as_deref() == Some(user) {
            Ok(Side::Black)
        } else {
            Err("take a seat first")
        }
    }

    fn seat(&mut self, side: Side) -> &mut Option<String> {
        match side {
            Side::White => &mut self.white,
            Side::Black => &mut self.black,
        }
    }

    fn playing(&self, user: &str) -> Result<Side, &'static str> {
        let side = self.side(user)?;
        if self.over {
            return Err("the game is over");
        }
        if self.moves.is_empty() {
            return Err("make a move first");
        }
        Ok(side)
    }

    fn finish(&mut self, ended: &'static str, winner: Option<Side>) {
        self.over = true;
        self.ended = Some(ended);
        self.winner = winner;
        self.offer = None;
    }

    fn restart(&mut self) {
        self.moves.clear();
        self.over = false;
        self.winner = None;
        self.ended = None;
        self.offer = None;
        self.round += 1;
    }

    fn act(&mut self, user: &str, a: &Action) -> Result<(), &'static str> {
        match a.action.as_str() {
            "sit" => {
                let side = match a.side.as_deref() {
                    Some("white") => Side::White,
                    Some("black") => Side::Black,
                    _ => return Err("pick white or black"),
                };
                if self.seat(side).is_some() {
                    return Err("that seat is taken");
                }
                if let Ok(old) = self.side(user) {
                    if !self.moves.is_empty() {
                        return Err("you can't switch sides now");
                    }
                    *self.seat(old) = None;
                }
                // Somebody new after a finished game: a fresh board, not the old result.
                if self.over {
                    self.restart();
                }
                *self.seat(side) = Some(user.to_string());
            }
            "stand" => {
                let side = self.side(user)?;
                if !self.moves.is_empty() && !self.over {
                    return Err("finish the game first");
                }
                *self.seat(side) = None;
            }
            "move" => {
                let side = self.side(user)?;
                if self.over {
                    return Err("the game is over");
                }
                if self.white.is_none() || self.black.is_none() {
                    return Err("wait for the other player");
                }
                let turn = if self.moves.len() % 2 == 0 {
                    Side::White
                } else {
                    Side::Black
                };
                if side != turn {
                    return Err("it's the other player's turn");
                }
                if self.moves.len() >= MOVE_LIMIT {
                    return Err("too many moves");
                }
                let mv =
                    a.mv.as_deref()
                        .filter(|mv| valid_move(mv))
                        .ok_or("bad move")?;
                self.moves.push(mv.to_string());
                self.offer = None;
                if a.over == Some(true) {
                    self.finish("board", None);
                }
            }
            "resign" => {
                let side = self.playing(user)?;
                self.finish("resigned", Some(side.other()));
            }
            "offer" => {
                let side = self.playing(user)?;
                match self.offer {
                    None => self.offer = Some(side),
                    Some(from) if from == side => return Err("you already offered a draw"),
                    Some(_) => self.finish("agreed", None),
                }
            }
            "decline" => {
                let side = self.playing(user)?;
                if self.offer != Some(side.other()) {
                    return Err("no draw offer to decline");
                }
                self.offer = None;
            }
            "again" => {
                self.side(user)?;
                if !self.over {
                    return Err("finish the game first");
                }
                std::mem::swap(&mut self.white, &mut self.black);
                self.restart();
            }
            _ => return Err("unknown action"),
        }
        self.seq += 1;
        Ok(())
    }
}

impl Rooms {
    fn create(&mut self, user: &str, now: Instant) -> Result<String, ApiError> {
        self.created.retain(|_, times| {
            times.retain(|&at| now.duration_since(at) < CREATE_WINDOW);
            !times.is_empty()
        });
        let times = self.created.entry(user.to_string()).or_default();
        if times.len() >= CREATE_LIMIT {
            return Err(err(
                StatusCode::TOO_MANY_REQUESTS,
                "that's a lot of games, wait a few minutes",
            ));
        }
        times.push(now);

        self.games
            .retain(|_, room| now.duration_since(room.used) < GAME_LIFETIME);
        if self.games.len() >= GAME_LIMIT {
            if let Some(id) = self
                .games
                .iter()
                .min_by_key(|(_, room)| room.used)
                .map(|(id, _)| id.clone())
            {
                self.games.remove(&id);
            }
        }

        let id = loop {
            let id = format!("{:016x}", rand::rng().next_u64());
            if !self.games.contains_key(&id) {
                break id;
            }
        };
        self.games.insert(
            id.clone(),
            Room {
                game: Game::new(),
                used: now,
                changed: watch::channel(()).0,
            },
        );
        Ok(id)
    }

    fn room(&mut self, id: &str) -> Result<&mut Room, ApiError> {
        let room = self
            .games
            .get_mut(id)
            .ok_or_else(|| err(StatusCode::NOT_FOUND, "that game is over"))?;
        room.used = Instant::now();
        Ok(room)
    }
}

impl Chess {
    pub fn new() -> Self {
        Self {
            rooms: Mutex::new(Rooms::default()),
        }
    }

    async fn get(&self, id: &str, seen: Option<u64>) -> Result<Json<Value>, ApiError> {
        let mut changed = {
            let mut rooms = self.rooms.lock().await;
            let room = rooms.room(id)?;
            if seen != Some(room.game.seq) {
                return Ok(Json(json!(room.game)));
            }
            // Subscribe before releasing the lock so a move can't slip past us.
            room.changed.subscribe()
        };
        let _ = timeout(WAIT, changed.changed()).await;
        let mut rooms = self.rooms.lock().await;
        Ok(Json(json!(rooms.room(id)?.game)))
    }

    async fn act(&self, id: &str, user: &str, a: &Action) -> Result<Json<Value>, ApiError> {
        let mut rooms = self.rooms.lock().await;
        let room = rooms.room(id)?;
        if a.seq != room.game.seq {
            return Err((
                StatusCode::CONFLICT,
                Json(json!({
                    "error": "somebody was faster",
                    "state": room.game,
                })),
            ));
        }
        room.game
            .act(user, a)
            .map_err(|msg| err(StatusCode::BAD_REQUEST, msg))?;
        room.changed.send_replace(());
        Ok(Json(json!(room.game)))
    }
}

pub async fn create(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let mut rooms = app.chess.rooms.lock().await;
    let id = rooms.create(&user, Instant::now())?;
    Ok(Json(json!({ "id": id })))
}

pub async fn get(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(p): Query<GetParams>,
) -> Result<Json<Value>, ApiError> {
    app.auth.authorize(&headers).await?;
    app.chess.get(&id, p.seen).await
}

pub async fn act(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Action>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let user = app.auth.authorize(&headers).await?;
    let Json(a) = body.map_err(|_| err(StatusCode::BAD_REQUEST, "bad action"))?;
    app.chess.act(&id, &user, &a).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn action(name: &str) -> Action {
        Action {
            seq: 1,
            action: name.to_string(),
            side: None,
            mv: None,
            over: None,
        }
    }

    fn sit(side: &str) -> Action {
        Action {
            side: Some(side.to_string()),
            ..action("sit")
        }
    }

    fn play(mv: &str) -> Action {
        Action {
            mv: Some(mv.to_string()),
            ..action("move")
        }
    }

    fn seated() -> Game {
        let mut game = Game::new();
        game.act("a", &sit("white")).unwrap();
        game.act("b", &sit("black")).unwrap();
        game
    }

    fn started() -> Game {
        let mut game = seated();
        game.act("a", &play("e2e4")).unwrap();
        game
    }

    fn refused(game: &mut Game, user: &str, a: &Action) {
        let before = json!(&*game);
        assert!(game.act(user, a).is_err());
        assert_eq!(json!(&*game), before);
    }

    #[test]
    fn initial_state() {
        assert_eq!(
            json!(Game::new()),
            json!({
                "seq": 1,
                "white": null,
                "black": null,
                "moves": [],
                "over": false,
                "winner": null,
                "ended": null,
                "offer": null,
                "round": 1,
            })
        );
    }

    #[test]
    fn seats() {
        let mut game = Game::new();
        refused(&mut game, "a", &action("sit"));
        refused(&mut game, "a", &sit("red"));
        refused(&mut game, "a", &action("stand"));
        refused(&mut game, "a", &action("unknown"));
        game.act("a", &sit("white")).unwrap();
        assert_eq!(game.seq, 2);
        refused(&mut game, "a", &sit("white"));
        refused(&mut game, "b", &sit("white"));
        game.act("a", &sit("black")).unwrap();
        assert_eq!(game.white, None);
        assert_eq!(game.black.as_deref(), Some("a"));
        game.act("a", &sit("white")).unwrap();
        assert_eq!(game.black, None);
        game.act("b", &sit("black")).unwrap();
        refused(&mut game, "a", &sit("black"));
        game.act("b", &action("stand")).unwrap();
        assert_eq!(game.black, None);
        assert_eq!(game.white.as_deref(), Some("a"));
        assert_eq!(game.seq, 6);
    }

    #[test]
    fn seats_after_a_move() {
        let mut game = started();
        refused(&mut game, "a", &action("stand"));
        refused(&mut game, "b", &action("stand"));
        game.act("a", &action("resign")).unwrap();
        game.act("b", &action("stand")).unwrap();
        refused(&mut game, "a", &sit("black"));
        game.act("c", &sit("black")).unwrap();
        assert_eq!(game.black.as_deref(), Some("c"));
        game.act("a", &action("stand")).unwrap();
        assert_eq!(game.white, None);
    }

    #[test]
    fn turns() {
        let mut game = Game::new();
        refused(&mut game, "a", &play("e2e4"));
        game.act("a", &sit("white")).unwrap();
        refused(&mut game, "a", &play("e2e4"));
        game.act("b", &sit("black")).unwrap();
        refused(&mut game, "c", &play("e2e4"));
        refused(&mut game, "b", &play("e7e5"));
        refused(&mut game, "a", &action("move"));
        game.act("a", &play("e2e4")).unwrap();
        refused(&mut game, "a", &play("d2d4"));
        game.act("b", &play("e7e5")).unwrap();
        game.act("a", &play("a1a1")).unwrap();
        assert_eq!(game.moves, ["e2e4", "e7e5", "a1a1"]);
        assert_eq!(game.seq, 6);
        assert!(!game.over);
    }

    #[test]
    fn move_format() {
        for mv in ["a1h8", "h8a1", "e7e8q", "e7e8r", "e7e8b", "e7e8n"] {
            assert!(valid_move(mv));
        }
        let mut game = seated();
        for mv in [
            "", "a", "a1", "a1b", "i1a1", "a0a1", "a1i1", "a1a9", "A1a1", "a1A1", "e2-e4", "e7e8Q",
            "e7e8k", "e7e8qq", "e2e4 ", "é2e4",
        ] {
            refused(&mut game, "a", &play(mv));
        }
    }

    #[test]
    fn move_limit() {
        let mut game = seated();
        game.moves = vec!["a1a2".to_string(); MOVE_LIMIT - 1];
        game.act("b", &play("e7e5")).unwrap();
        assert_eq!(game.moves.len(), 600);
        refused(&mut game, "a", &play("e2e4"));
    }

    #[test]
    fn board_ends_the_game() {
        let mut game = started();
        game.act("a", &action("offer")).unwrap();
        let mut last = play("e7e5");
        last.over = Some(true);
        game.act("b", &last).unwrap();
        assert!(game.over);
        assert_eq!(game.ended, Some("board"));
        assert_eq!(game.winner, None);
        assert_eq!(game.offer, None);
        assert_eq!(game.moves, ["e2e4", "e7e5"]);
        refused(&mut game, "a", &play("d2d4"));
        for name in ["resign", "offer", "decline"] {
            refused(&mut game, "a", &action(name));
        }
    }

    #[test]
    fn resign() {
        let mut game = seated();
        refused(&mut game, "a", &action("resign"));
        game.act("a", &play("e2e4")).unwrap();
        refused(&mut game, "c", &action("resign"));
        game.act("b", &action("offer")).unwrap();
        game.act("a", &action("resign")).unwrap();
        assert!(game.over);
        assert_eq!(game.ended, Some("resigned"));
        assert_eq!(game.winner, Some(Side::Black));
        assert_eq!(json!(game)["winner"], "black");
        assert_eq!(game.offer, None);
        refused(&mut game, "b", &action("resign"));

        let mut game = started();
        game.act("b", &action("resign")).unwrap();
        assert_eq!(game.winner, Some(Side::White));
    }

    #[test]
    fn draw_offers() {
        let mut game = seated();
        refused(&mut game, "a", &action("offer"));
        refused(&mut game, "b", &action("decline"));
        game.act("a", &play("e2e4")).unwrap();
        refused(&mut game, "c", &action("offer"));
        refused(&mut game, "a", &action("decline"));
        game.act("a", &action("offer")).unwrap();
        assert_eq!(game.offer, Some(Side::White));
        assert_eq!(json!(game)["offer"], "white");
        refused(&mut game, "a", &action("offer"));
        refused(&mut game, "a", &action("decline"));
        refused(&mut game, "c", &action("decline"));
        game.act("b", &action("decline")).unwrap();
        assert_eq!(game.offer, None);
        assert!(!game.over);

        game.act("a", &action("offer")).unwrap();
        refused(&mut game, "b", &play("bad"));
        game.act("b", &play("e7e5")).unwrap();
        assert_eq!(game.offer, None);
        game.act("b", &action("offer")).unwrap();
        assert_eq!(game.offer, Some(Side::Black));
        game.act("a", &action("offer")).unwrap();
        assert!(game.over);
        assert_eq!(game.ended, Some("agreed"));
        assert_eq!(game.winner, None);
        assert_eq!(game.offer, None);
    }

    #[test]
    fn again() {
        let mut game = seated();
        refused(&mut game, "a", &action("again"));
        game.act("a", &play("e2e4")).unwrap();
        refused(&mut game, "b", &action("again"));
        game.act("b", &action("resign")).unwrap();
        refused(&mut game, "c", &action("again"));
        game.act("a", &action("again")).unwrap();
        assert_eq!(
            game,
            Game {
                seq: 6,
                white: Some("b".to_string()),
                black: Some("a".to_string()),
                round: 2,
                ..Game::new()
            }
        );
        game.act("b", &play("d2d4")).unwrap();
        game.act("a", &action("resign")).unwrap();
        game.act("a", &action("stand")).unwrap();
        game.act("b", &action("again")).unwrap();
        assert_eq!(game.white, None);
        assert_eq!(game.black.as_deref(), Some("b"));
        assert_eq!(game.round, 3);
        assert_eq!(game.seq, 10);
    }

    #[test]
    fn creation_limit() {
        let mut rooms = Rooms::default();
        let now = Instant::now();
        for _ in 0..20 {
            let id = rooms.create("a", now).unwrap();
            assert_eq!(id.len(), 16);
            assert!(id.bytes().all(|b| b.is_ascii_hexdigit()));
        }
        assert_eq!(rooms.games.len(), 20);
        let before = now + CREATE_WINDOW - Duration::from_secs(1);
        let (status, _) = rooms.create("a", before).unwrap_err();
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        rooms.create("b", before).unwrap();
        rooms.create("a", now + CREATE_WINDOW).unwrap();
        assert_eq!(rooms.games.len(), 22);
    }

    #[test]
    fn unused_games_expire() {
        let mut rooms = Rooms::default();
        let now = Instant::now();
        let old = rooms.create("a", now).unwrap();
        let newer = rooms.create("a", now + Duration::from_secs(1)).unwrap();
        rooms.create("b", now + GAME_LIFETIME).unwrap();
        assert!(!rooms.games.contains_key(&old));
        assert!(rooms.games.contains_key(&newer));
    }

    #[tokio::test]
    async fn reading_keeps_a_game_in_use() {
        let chess = Chess::new();
        let now = Instant::now();
        let (first, second) = {
            let mut rooms = chess.rooms.lock().await;
            let first = rooms.create("a", now).unwrap();
            let second = rooms.create("a", now).unwrap();
            for i in 2..GAME_LIMIT {
                rooms.create(&i.to_string(), now).unwrap();
            }
            rooms.games.get_mut(&first).unwrap().used = now - Duration::from_secs(2);
            rooms.games.get_mut(&second).unwrap().used = now - Duration::from_secs(1);
            (first, second)
        };
        let _ = chess.get(&first, None).await.unwrap();
        let mut rooms = chess.rooms.lock().await;
        rooms.create("b", Instant::now()).unwrap();
        assert_eq!(rooms.games.len(), GAME_LIMIT);
        assert!(rooms.games.contains_key(&first));
        assert!(!rooms.games.contains_key(&second));
    }

    #[tokio::test]
    async fn get_wakes_on_a_move() {
        let chess = Chess::new();
        let id = {
            let mut rooms = chess.rooms.lock().await;
            let id = rooms.create("a", Instant::now()).unwrap();
            rooms.games.get_mut(&id).unwrap().game = seated();
            id
        };
        let waiting = chess.get(&id, Some(3));
        tokio::pin!(waiting);
        // Poll the get first so it has subscribed before the move.
        tokio::select! {
            biased;
            _ = &mut waiting => panic!("get returned before the move"),
            _ = tokio::task::yield_now() => {}
        }
        let mut mv = play("e2e4");
        mv.seq = 3;
        let Json(state) = chess.act(&id, "a", &mv).await.unwrap();
        let Json(answer) = timeout(Duration::from_secs(1), waiting)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(answer, state);
        assert_eq!(answer["seq"], 4);
        assert_eq!(answer["moves"], json!(["e2e4"]));
        let Json(current) = chess.get(&id, Some(3)).await.unwrap();
        assert_eq!(current, state);
    }

    #[tokio::test]
    async fn old_seq_gives_conflict() {
        let chess = Chess::new();
        let id = chess
            .rooms
            .lock()
            .await
            .create("a", Instant::now())
            .unwrap();
        let Json(state) = chess.act(&id, "a", &sit("white")).await.unwrap();
        let (status, Json(body)) = chess.act(&id, "b", &sit("black")).await.unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["error"], "somebody was faster");
        assert_eq!(body["state"], state);
        assert_eq!(chess.get(&id, None).await.unwrap().0, state);

        let mut invalid = sit("white");
        invalid.seq = 2;
        let (status, Json(body)) = chess.act(&id, "b", &invalid).await.unwrap_err();
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(body["error"].is_string());
    }

    #[tokio::test]
    async fn unknown_game() {
        let chess = Chess::new();
        let (status, Json(body)) = chess.get("missing", None).await.unwrap_err();
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["error"], "that game is over");
        let (status, Json(body)) = chess.act("missing", "a", &sit("white")).await.unwrap_err();
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["error"], "that game is over");
    }

    #[test]
    fn a_new_player_after_the_end_gets_a_fresh_board() {
        let act = |action: &str, side: Option<&str>| Action {
            seq: 0,
            action: action.into(),
            side: side.map(Into::into),
            mv: None,
            over: None,
        };
        let mut game = started();
        let (white, black) = (game.white.clone().unwrap(), game.black.clone());
        game.act(&white, &act("resign", None)).unwrap();
        game.act(&white, &act("stand", None)).unwrap();
        assert!(game.over);
        game.act("new", &act("sit", Some("white"))).unwrap();
        assert!(!game.over && game.moves.is_empty() && game.winner.is_none());
        assert_eq!(
            (game.white.as_deref(), game.black, game.round),
            (Some("new"), black, 2)
        );
    }
}
