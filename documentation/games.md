# Adding a game

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Adding a game](games.md) · [Developing](development.md)

The **Games** page lets members start and stop game servers that run on your server. It starts empty: you pick
which games are offered. spear-api only ever runs the games listed in [`server/games.json`](../server/games.json),
each as a Docker container named `spear-game-<id>` with its world kept in a volume of the same name.

## From a template

Ready-made templates are in [`server/game-templates/`](../server/game-templates/): Minecraft (Java), Valheim and
Terraria. On the server:

```sh
server/add-game.sh            # lists the templates
server/add-game.sh valheim    # adds Valheim
```

The script:

1. Asks for the settings the game needs, such as a join password (press Enter to have one made up) or accepting
   the Minecraft EULA. They are saved in `server/games.env`, which stays on the server (git-ignored, readable only
   by you). Join passwords are shown to signed-in members on the Games page.
2. Adds the game to `server/games.json`.
3. Restarts spear-api so the game appears, and lists the ports players outside your network need.

**Ports:** forward the listed ports on your router, or add them to the relay
(`sudo ./setup-relay.sh <server tailnet IP> udp:2456 udp:2457`, see [Setting up a server](setup.md)).

**Picture:** put a square image named after the game's id in [`server/game-pictures/`](../server/game-pictures/)
(`valheim.jpg`, `.webp` or `.png`, about 600 × 600). It shows up on the next page refresh.

**Removing:** `server/add-game.sh --remove valheim` takes it off the page; its world stays in the
`spear-game-valheim` volume until you delete it with `docker volume rm spear-game-valheim`.

## Any other game

Any game with a dedicated-server Docker image works. Copy a template to `server/game-templates/<id>.json`, change
it, and run `server/add-game.sh <id>`. The fields:

| Field | What it is |
|---|---|
| `id` | Lowercase letters, digits and `-`; names the container, the volume and the picture |
| `name` | Shown on the tile |
| `image` | The Docker image, with a version tag (avoid `latest`, so a restart never surprises you) |
| `ports` | `[{ "port": 2456, "proto": "udp" }]`; published on the same port on the server |
| `env` | Environment for the container. A value like `"$SPEAR_MYGAME_PASSWORD"` is read from `games.env` |
| `volume` | Path inside the container that holds the world; kept in the `spear-game-<id>` volume |
| `extra_volumes` | More paths to keep between runs (e.g. downloaded server files) |
| `memory_mb` | Memory limit for the container |
| `requires` | `{ "env": "...", "equals"/"min_length": ..., "message": "..." }`: the Start button stays off with `message` until the setting is right |
| `join` | How to join, shown while the server runs. `{host}` becomes your domain, `{$NAME}` a `games.env` value |
| `copy` | Copy buttons: `[{ "label": "Copy address", "value": "{host}:2456" }]` |
| `description` | Your notes about this server, shown in the game's info popup |
| `about`, `link`, `developer`, `publisher`, `released`, `genres` | The info popup: what the game is and a link (https only) to its official or store page |
| `settings` | Template only: what `add-game.sh` asks for. `{ "env": "SPEAR_MYGAME_PASSWORD", "ask": "Join password", "secret": true, "min_length": 5 }`, or `"accept": "<licence URL>"` for a licence to accept |

You can also edit `server/games.json` and `server/games.env` by hand; run
`docker compose up -d --force-recreate api` in `server/` afterwards.

## Requests from members

Members can ask for a game with **Request a game** on the Games page. The request reaches the admins in
`SPEAR_ADMINS` through the bot account (`SPEAR_STEAMBOT_TOKEN`), see [Bots](operations.md#bots).

## Safety

Starting containers needs the Docker socket, which is root-equivalent on the server. That's why games are added
with a file and a script on the server, never from the web app: spear-api runs only the images in
`games.json` and only touches containers named `spear-game-<id>`. Published game ports bypass host firewalls
such as ufw.
