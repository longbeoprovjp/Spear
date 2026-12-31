# Website and live demo

The Spear website (`site/`) and its live demo: the real Spear web app with made-up friends, rooms and
messages, published on GitHub Pages by `.github/workflows/pages.yml`.

The demo needs no server. A small Matrix homeserver written in TypeScript runs inside the visitor's
browser and answers the app's requests from memory, so nothing anyone types or uploads leaves their
browser, and a reload starts over.

## What's here

| Path | What it is |
| --- | --- |
| `site/` | The landing page |
| `src/server.ts` | The in-browser homeserver: rooms, events, sync, pagination, spaces, search |
| `src/routes.ts` | Matrix client-server API routes, plus the Spear extras (`/api/*`: soundboard, games, bots, GIFs) |
| `src/seed.ts` | The made-up people, spaces, rooms and messages |
| `src/replies.ts` | Friends who answer when you write, and drop into your call |
| `src/boot.ts` | Runs before the app: signs you in, routes requests to the server, adds the demo bar |
| `call/index.html` | A stand-in for Element Call: shows who's in the call, plays soundboard clips, and shows your own camera or screen locally |
| `patches/` | Small changes to the web client for the demo build (no service worker, media links into the demo, demo settings) |
| `media/` | Generated pictures, avatars and sound clips |

## Build it

```bash
demo/build.sh            # site and demo in demo/out
cd demo/out && python3 -m http.server 8000 --bind 127.0.0.1
```

The demo expects to be served from `/Spear/demo/`. For a local test, serve `demo/out` as a folder named
`Spear` (or set `SPEAR_DEMO_BASE=/demo/` and serve `demo/out` at the root).

## What doesn't work in the demo

Voice and video don't go anywhere (there's no media server), there are no game servers
to start, and bots don't watch anything real. Everything else is the same app you get on your own server.
