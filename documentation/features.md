# Features

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Adding a game](games.md) · [Developing](development.md)

Each feature links to the code that implements it.

## Chat and accounts

| Feature | What it does | Code |
|---|---|---|
| Encrypted chat | Channels (rooms), servers (spaces) and direct messages. Each new channel chooses end-to-end encryption (on by default) or open history for newcomers; existing rooms can turn it on in Room settings → General | upstream Cinny + continuwuity, [`CreateRoom.tsx`](../client/patches/src/app/features/create-room/CreateRoom.tsx.patch) |
| Welcome page | On start-up, and in Home when no room is open: **Welcome to Spear**, pick a room or space on the left, with **Open general chat** and **Find more rooms** (Explore) buttons. Replaces Cinny's page with its logo, version and Source Code/Support buttons (the source link stays in Settings → About). A room that moved into a space no longer leaves Home stuck on a "join" card | [`WelcomePage.tsx`](../client/patches/src/app/pages/client/WelcomePage.tsx.patch), [`home/RoomProvider.tsx`](../client/patches/src/app/pages/client/home/RoomProvider.tsx.patch) |
| General chat and joining rooms | New accounts join only the server's **general** chat (`#general`, set up by the web app for the first admin). Other public rooms and call rooms are found in **Explore Community** → **Public rooms**: **View** shows a preview with **Back** at the top left and **Join** at the bottom; messages show in the preview only when the room lets non-members read it | [`SpearGeneralRoom.tsx`](../client/src/app/pages/client/SpearGeneralRoom.tsx), [`SpearRoomPreview.tsx`](../client/src/app/pages/client/explore/SpearRoomPreview.tsx), [`docker-compose.yml`](../server/docker-compose.yml) |
| Move to Space | A room's menu (⋯ next to it in the sidebar, or right-click) has **Move to Space**: pick one of your spaces or **No space (Home)**, then accept a warning; it says **Moved <room> to <space>** when done and the open room follows. Public rooms without encryption: anyone can move them. Public encrypted rooms: the owner can; anyone else sends the owner a request (a message that mentions them), the owner accepts or declines in the same dialog, then the asker finishes the move. Private rooms can't be moved for now. Moving also needs permission to change the spaces involved; members and messages stay | [`SpearMoveToSpace.tsx`](../client/src/app/features/room-nav/SpearMoveToSpace.tsx), [`RoomNavItem.tsx`](../client/patches/src/app/features/room-nav/RoomNavItem.tsx.patch) |
| Your server's domain stays out of sight | Profiles, member lists, Settings → Account, the login page and Explore show names and `@username` without the server's domain | [`UserRoomProfile.tsx`](../client/patches/src/app/components/user-profile/UserRoomProfile.tsx.patch), [`AuthLayout.tsx`](../client/patches/src/app/pages/auth/AuthLayout.tsx.patch), [`MatrixId.tsx`](../client/patches/src/app/features/settings/account/MatrixId.tsx.patch) |
| Invite codes | Admins make signup codes that expire after 2 hours (Settings → Account → Invite codes); there is no permanent code | [`invites.ts`](../client/src/app/plugins/spear/invites.ts), [`SpearAccount.tsx`](../client/src/app/features/settings/account/SpearAccount.tsx) |
| Find people by name | Invite dialog and "new direct message" suggest people by display name or username, and accept a bare username | [`UserSearchInput.tsx`](../client/src/app/components/user-search/UserSearchInput.tsx) |
| Profile extras | Pronouns on profile cards, password change, GIF avatars that animate | [`SpearAccount.tsx`](../client/src/app/features/settings/account/SpearAccount.tsx), [`profile.ts`](../client/src/app/plugins/spear/profile.ts), [`sw.ts`](../client/patches/src/sw.ts.patch) |
| Signup fixes | Usernames are lowercased; a failed signup step gets a fresh session instead of "Invalid request" | [`PasswordRegisterForm.tsx`](../client/patches/src/app/pages/auth/register/PasswordRegisterForm.tsx.patch) |

## Media

| Feature | What it does | Code |
|---|---|---|
| GIF search | GIF button in the message box; search goes through our server, so the GIF provider never sees users; saved GIFs from sticker packs | [`GifPicker.tsx`](../client/src/app/features/room/GifPicker.tsx), [`api/src/gifs.rs`](../api/src/gifs.rs) |
| Gallery | Every picture, GIF, video and link from your channels, filterable by type, sender and channel; open full size or jump to the message | [`Gallery.tsx`](../client/src/app/pages/client/gallery/Gallery.tsx), [`gallery.ts`](../client/src/app/plugins/spear/gallery.ts) |
| Large uploads | Upload limit set by `SPEAR_MAX_UPLOAD` (default 1 GiB) | [`docker-compose.yml`](../server/docker-compose.yml) |

## Calls

| Feature | What it does | Code |
|---|---|---|
| Voice and video | Element Call embedded in Cinny's call rooms; in encrypted rooms the media is end-to-end encrypted and the server only forwards it | [`element-call/`](../element-call/) |
| HiDPI screen share | 1440p120 H.264 at 35 Mbps with 1080p60 and 720p30 layers for weaker viewers; 4K viewers get the full 1440p | [`spearScreenShare.ts`](../element-call/src/livekit/spearScreenShare.ts) |
| Stream stats | A "Stats" switch next to the screen-share button (off by default, usable while a screen share is showing) puts resolution, fps, bitrate and codec on screen shares, for you only | [`StreamStatsSwitch.tsx`](../client/src/app/features/call/StreamStatsSwitch.tsx), [`SpearStreamStats.tsx`](../element-call/src/tile/SpearStreamStats.tsx), [`spearStreamStats.ts`](../element-call/src/livekit/spearStreamStats.ts) |
| Stream stats | Overlay on screen-share tiles: resolution, frame rate, codec, hardware/software decode | [`SpearStreamStats.tsx`](../element-call/src/tile/SpearStreamStats.tsx) |
| Soundboard | Upload clips (up to 2 min, 5 MB); play them into a call from the speaker button in the call bar, and stop the ones you started. On the Soundboard page each sound is a square tile with a play button | [`Soundboard.tsx`](../client/src/app/pages/client/soundboard/Soundboard.tsx), [`SoundboardButton.tsx`](../client/src/app/features/call/SoundboardButton.tsx), [`spearSoundboard.ts`](../element-call/src/livekit/spearSoundboard.ts), [`api/src/sounds.rs`](../api/src/sounds.rs) |
| Presence dots | Green (online), yellow (tab open, no input for 2 min, unless in a call), grey (offline) on avatars in member lists | [`SpearPresence.tsx`](../client/src/app/pages/client/SpearPresence.tsx), [`MemberPresence.tsx`](../client/src/app/components/presence/MemberPresence.tsx) |
| Security page | Settings → Security (admins only): wrong and blocked logins, locked accounts, usernames bots tried, scans (/wp-admin, /.env, .php...), and the addresses and tools behind them, for the last 24 h, 7 or 30 days | [`Security.tsx`](../client/src/app/features/settings/security/Security.tsx), [`security.rs`](../api/src/security.rs) |
| Watch Together | A room type with a shared player above the voice call: YouTube, SoundCloud, direct video/audio links and uploaded files play in sync for everyone, with a shared queue. Only people in the room's call see the player and can play, pause, seek and skip. Sync messages are encrypted in encrypted rooms. Watch rooms are temporary: once the call has been empty for 2 minutes (or nobody joined within 30), a cleanup bot removes everyone, bans the room and deletes videos uploaded to it | [`WatchPanel.tsx`](../client/src/app/features/watch/WatchPanel.tsx), [`WatchPlayers.tsx`](../client/src/app/features/watch/WatchPlayers.tsx), [`watch.ts`](../client/src/app/plugins/spear/watch.ts), [`api/src/watch.rs`](../api/src/watch.rs) |

## Notifications and safety

| Feature | What it does | Code |
|---|---|---|
| Push notifications | Notifications on phones and browsers while Spear is closed (Settings → Notifications → Popups & Sound → Push notifications). Uses Web Push through our own [Sygnal](https://github.com/element-hq/sygnal) push gateway; on iPhone it needs the Home Screen app | [`push.ts`](../client/src/app/plugins/spear/push.ts), [`sw.ts`](../client/patches/src/sw.ts.patch), [`sygnal.yaml`](../server/sygnal.yaml) |
| Message popups | Small card in a corner you choose when a message arrives in another chat; click to jump to it | [`SpearPopups.tsx`](../client/src/app/pages/client/SpearPopups.tsx), [`SpearPopupSettings.tsx`](../client/src/app/features/settings/notifications/SpearPopupSettings.tsx) |
| Notification sounds | Two original sounds synthesized in the browser (no audio files), or Cinny's classic | [`notifySound.ts`](../client/src/app/plugins/spear/notifySound.ts) |
| Link safety | Every external link is checked before it opens: look-alike domains, brand impersonation, raw IPs, shorteners, installer downloads, plus known phishing lists checked on our server | [`linkSafety.ts`](../client/src/app/plugins/spear/linkSafety.ts), [`SpearLinkGuard.tsx`](../client/src/app/pages/client/SpearLinkGuard.tsx), [`api/src/links.rs`](../api/src/links.rs) |

Games, Gallery, Bots and Soundboard share one layout ([`SpearSidePage.tsx`](../client/src/app/pages/client/SpearSidePage.tsx)): the title and controls in a dark left column like Explore Community, the content in the middle. Explore opens on your server's public rooms; the empty Featured entry is hidden.

## Games and bots

| Feature | What it does | Code |
|---|---|---|
| Game servers | Games page: any member can start or stop the game servers listed in `games.json`, which starts empty. Add games from ready-made templates with `server/add-game.sh` (Minecraft, Valheim, Terraria), see [Adding a game](games.md). Each game is a square tile with an optional picture from `server/game-pictures/`; the (i) button opens a popup with what the game is, developer, publisher, release date, genres, your notes and a link to its official page | [`Games.tsx`](../client/src/app/pages/client/games/Games.tsx), [`api/src/games.rs`](../api/src/games.rs), [`games.json`](../server/games.json), [`game-templates/`](../server/game-templates/) |
| Game server news | When a game server comes online, the server bot says so in the **games** room ("The Valheim server is online, started by Kai"), as a normal message so people in it get notified; when it stops or crashes, a quiet notice. Join details stay on the Games page. The web app sets up `#games` for the first admin, next to the general chat: public and not encrypted, previewable in Explore; only the host is in it at first, others join it from Explore. Room: `SPEAR_GAMES_ROOM` | [`api/src/games.rs`](../api/src/games.rs), [`bots.rs`](../api/src/bots.rs), [`SpearGeneralRoom.tsx`](../client/src/app/pages/client/SpearGeneralRoom.tsx) |
| Game requests | **Request a game** on the Games page: a game name and its official link go to the admins (`SPEAR_ADMINS`) as a mention in a private **Game requests** room the server bot creates, so they show up in the inbox. 5 per person per day | [`Games.tsx`](../client/src/app/pages/client/games/Games.tsx), [`games.rs`](../api/src/games.rs), [`bots.rs`](../api/src/bots.rs) |
| Bots page | Set up your own trackers: pick a kind of bot from the dropdown on the left; web page watchers get a name and **Only me** or **Everyone can join**, Steam bots are named after you ("Kai's Steam") and open to everyone. Your bots and shared ones are listed in the middle. Each tracker is a room where the bot posts. The Bots space (shared trackers) is kept out of the sidebar; the Bots button shows a badge for unread bot messages, and each bot on the page shows its own | [`Bots.tsx`](../client/src/app/pages/client/bots/Bots.tsx), [`api/src/bots.rs`](../api/src/bots.rs) |
| Steam bot | Posts when a player starts or stops a Steam game, and a **Join lobby** link when they open a Steam lobby | [`api/src/steam.rs`](../api/src/steam.rs) |
| Web page watcher | Checks a page every 15 minutes and posts when a word or phrase shows up or goes away ("in stock", "sold out"). Only loads public internet addresses, never the server's own network | [`api/src/web.rs`](../api/src/web.rs) |
