# Developing

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Adding a game](games.md) · [Developing](development.md)

- **Forks:** `client/` and `element-call/` hold only our files and patches. `scripts/fork.sh prepare client` builds
  the full source in `.forks/client` (pinned upstream commit from `client/UPSTREAM` + `patches/` + our files).
  Edit there, then `scripts/fork.sh save client` writes the changes back; `scripts/fork.sh status client` shows
  whether anything is unsaved. Same for `element-call`.
- **Client:** `cd .forks/client && npm ci && npm start` runs Cinny's dev server. The production build, including our
  Element Call fork, is `docker build -f client/spear.Dockerfile .` from the repository root.
- **Type checks:** upstream Cinny reports about 800 TypeScript errors from how matrix-js-sdk resolves; judge only
  the files you changed. Run `npx tsc --noEmit -p .` in `.forks/client`.
- **Updating upstream:** change `TAG` and `COMMIT` in the fork's `UPSTREAM`, delete `.forks/<fork>`, run `prepare`.
  A patch that no longer applies is named; fix that file by hand and `save`.
- **spear-api:** `cd api && cargo test` (or inside `rust:1.99.1-slim-bookworm` if Rust isn't installed).
- **Style:** mark changes to upstream files with a `Spear:` comment and keep new code in separate files where
  possible, so upstream updates merge cleanly.
