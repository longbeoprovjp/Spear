// Spear: Games page. Lists the game servers from server/games.json (via spear-api) and
// lets any signed-in member start or stop them. The servers run on the Spear server PC.
// Layout like Explore Community (SpearSidePage): the title in the dark left column, the games as
// square picture tiles in the middle (pictures: server/game-pictures). The (i) button on each
// tile opens a popup with what the game is, store facts and a link to its official page.
import React, { FormEventHandler, useCallback, useEffect, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  color,
  config,
  Header,
  Icon,
  IconButton,
  Icons,
  Input,
  Modal,
  Overlay,
  OverlayBackdrop,
  OverlayCenter,
  Spinner,
  Text,
  toRem,
} from 'folds';
import FocusTrap from 'focus-trap-react';
import { stopPropagation } from '../../../utils/keyboard';
import { SpearSidePage } from '../SpearSidePage';
import { useMatrixClient } from '../../../hooks/useMatrixClient';
import { copyToClipboard } from '../../../utils/dom';

type GameStatus =
  | 'stopped'
  | 'installing'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'needs_setup'
  | 'error';

type Game = {
  id: string;
  name: string;
  description: string;
  status: GameStatus;
  join: string;
  copy?: { label: string; value: string }[];
  message: string | null;
  /** /api/games/<id>/picture?v=..., when server/game-pictures has one. */
  picture: string | null;
  /** Info popup (from games.json). `description` is shown there as notes about our server. */
  about: string;
  link: string;
  developer: string;
  publisher: string;
  released: string;
  genres: string[];
};

const POLL_MS = 3000;

const STATUS_LABEL: Record<GameStatus, string> = {
  stopped: 'Offline',
  installing: 'Downloading…',
  starting: 'Starting…',
  running: 'Online',
  stopping: 'Stopping…',
  needs_setup: 'Needs setup',
  error: 'Error',
};

const BUSY: GameStatus[] = ['installing', 'starting', 'stopping'];
const TITLE = 'Game Servers';
const SUBTITLE = 'Select a game server to play.';
/** Smallest tile width; tiles are square and the grid fits as many as the width allows. */
const TILE_MIN = toRem(260);

/** A colour per game for tiles without a picture, so they still look different. */
function fallbackBackground(id: string): string {
  const hue = Array.from(id).reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 0);
  return `linear-gradient(135deg, hsl(${hue} 45% 32%), hsl(${(hue + 40) % 360} 50% 14%))`;
}

// Text sits on the picture over a dark fade, so it's white in both light and dark themes.
const onPicture: React.CSSProperties = { color: '#fff' };

function statusVariant(status: GameStatus): 'Success' | 'Warning' | 'Critical' | 'Secondary' {
  if (status === 'running') return 'Success';
  if (status === 'error') return 'Critical';
  if (status === 'needs_setup' || BUSY.includes(status)) return 'Warning';
  return 'Secondary';
}

/** "Steam page" for Steam links, otherwise "Official website". */
function linkLabel(link: string): string {
  try {
    return new URL(link).hostname.endsWith('steampowered.com') ? 'Steam page' : 'Official website';
  } catch {
    return 'Official website';
  }
}

function Fact({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <Box direction="Column" gap="100">
      <Text size="L400" priority="300">
        {label}
      </Text>
      <Text size="T300">{value}</Text>
    </Box>
  );
}

function GameInfo({ game, onClose }: { game: Game; onClose: () => void }) {
  return (
    <Overlay open backdrop={<OverlayBackdrop />}>
      <OverlayCenter>
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: onClose,
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Modal
            size="500"
            variant="Surface"
            style={{ display: 'flex', flexDirection: 'column', maxHeight: '90vh', height: 'auto' }}
          >
            <Header
              size="500"
              style={{ padding: `0 ${config.space.S200} 0 ${config.space.S400}`, flexShrink: 0 }}
            >
              <Box grow="Yes">
                <Text size="H4" truncate>
                  {game.name}
                </Text>
              </Box>
              <IconButton size="300" radii="300" onClick={onClose} aria-label="Close">
                <Icon src={Icons.Cross} />
              </IconButton>
            </Header>
            <Box
              direction="Column"
              gap="500"
              style={{ padding: config.space.S400, overflowY: 'auto' }}
            >
              {/* The square tile picture, whole, beside what the game is. */}
              <Box gap="400" alignItems="Start">
                {game.picture && (
                  <div
                    style={{
                      width: toRem(120),
                      height: toRem(120),
                      flexShrink: 0,
                      borderRadius: config.radii.R400,
                      background: `center / cover no-repeat url("${game.picture}")`,
                    }}
                  />
                )}
                {game.about && <Text size="T400">{game.about}</Text>}
              </Box>
              <div
                style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: config.space.S400 }}
              >
                <Fact label="Developer" value={game.developer} />
                <Fact label="Publisher" value={game.publisher} />
                <Fact label="Released" value={game.released} />
                <Fact label="Genres" value={game.genres.join(', ')} />
              </div>
              <Box direction="Column" gap="200">
                <Box alignItems="Center" gap="200">
                  <Text size="L400" priority="300">
                    On our server
                  </Text>
                  <Chip variant={statusVariant(game.status)} radii="Pill" fill="Soft">
                    <Text size="T200">{STATUS_LABEL[game.status]}</Text>
                  </Chip>
                </Box>
                {game.description && <Text size="T300">{game.description}</Text>}
                {/* Like the tile: join details (with any password) only while it's running. */}
                {game.status === 'running' && game.join && (
                  <Text size="T300" style={{ wordBreak: 'break-word' }}>
                    <b>How to join:</b> {game.join}
                  </Text>
                )}
              </Box>
              {game.link && (
                <Box>
                  <Button
                    as="a"
                    href={game.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    size="400"
                    radii="300"
                    variant="Primary"
                    fill="Soft"
                    before={<Icon size="100" src={Icons.External} />}
                  >
                    <Text size="B400">{linkLabel(game.link)}</Text>
                  </Button>
                </Box>
              )}
            </Box>
          </Modal>
        </FocusTrap>
      </OverlayCenter>
    </Overlay>
  );
}

function GameTile({
  game,
  onAction,
}: {
  game: Game;
  onAction: (id: string, action: 'start' | 'stop') => Promise<void>;
}) {
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
  const [info, setInfo] = useState(false);
  const busy = sending || BUSY.includes(game.status);
  const running = game.status === 'running';

  const act = async () => {
    setSending(true);
    try {
      await onAction(game.id, running ? 'stop' : 'start');
    } finally {
      setSending(false);
    }
  };

  const copy = (i: number, value: string) => {
    copyToClipboard(value);
    setCopied(i);
    setTimeout(() => setCopied((c) => (c === i ? null : c)), 1500);
  };

  return (
    <Box
      direction="Column"
      style={{
        position: 'relative',
        aspectRatio: '1 / 1',
        borderRadius: config.radii.R400,
        overflow: 'hidden',
        background: game.picture
          ? `center / cover no-repeat url("${game.picture}")`
          : fallbackBackground(game.id),
        border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
      }}
    >
      {!game.picture && (
        <Box
          grow="Yes"
          alignItems="Center"
          justifyContent="Center"
          style={{ paddingBottom: '35%' }}
        >
          <Text style={{ ...onPicture, fontSize: toRem(72), fontWeight: 700, opacity: 0.35 }}>
            {game.name.charAt(0).toUpperCase()}
          </Text>
        </Box>
      )}

      {/* Info button top left, status top right, each on a dark pill so they read on any picture. */}
      <Box
        style={{
          position: 'absolute',
          top: config.space.S300,
          left: config.space.S300,
          borderRadius: config.radii.Pill,
          background: 'rgba(0,0,0,0.65)',
        }}
      >
        <IconButton
          size="300"
          radii="Pill"
          variant="Secondary"
          fill="None"
          onClick={() => setInfo(true)}
          aria-label={`About ${game.name}`}
          title="About this game"
          style={{ color: '#fff' }}
        >
          <Icon size="100" src={Icons.Info} />
        </IconButton>
      </Box>
      <Box
        style={{
          position: 'absolute',
          top: config.space.S300,
          right: config.space.S300,
          borderRadius: config.radii.Pill,
          background: 'rgba(0,0,0,0.65)',
        }}
      >
        <Chip
          variant={statusVariant(game.status)}
          radii="Pill"
          fill="Soft"
          before={BUSY.includes(game.status) ? <Spinner size="50" /> : undefined}
        >
          <Text size="T200">{STATUS_LABEL[game.status]}</Text>
        </Chip>
      </Box>

      {/* Name, details and buttons over a dark fade at the bottom of the picture. */}
      <Box
        direction="Column"
        gap="200"
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          maxHeight: '100%',
          overflowY: 'auto',
          padding: `${config.space.S700} ${config.space.S400} ${config.space.S400}`,
          background: 'linear-gradient(to top, rgba(0,0,0,0.88) 55%, rgba(0,0,0,0))',
        }}
      >
        <Text size="H4" truncate style={onPicture}>
          {game.name}
        </Text>
        {game.message && (
          <Text size="T200" style={{ color: game.status === 'error' ? '#ff8a8a' : '#ffd479' }}>
            {game.message}
          </Text>
        )}
        {running && game.join && (
          <Text size="T200" style={{ ...onPicture, wordBreak: 'break-word' }}>
            {game.join}
          </Text>
        )}
        {running && (game.copy?.length ?? 0) > 0 && (
          <Box gap="200" wrap="Wrap">
            {game.copy?.map((c, i) => (
              <Button
                key={c.label}
                size="300"
                radii="300"
                variant="Secondary"
                fill="Solid"
                onClick={() => copy(i, c.value)}
                before={<Icon size="100" src={copied === i ? Icons.Check : Icons.Link} />}
              >
                <Text size="B300">{copied === i ? 'Copied' : c.label}</Text>
              </Button>
            ))}
          </Box>
        )}
        <Button
          size="400"
          radii="300"
          variant={running ? 'Critical' : 'Primary'}
          fill="Solid"
          disabled={busy || game.status === 'needs_setup'}
          onClick={act}
          before={<Icon size="100" src={running ? Icons.Power : Icons.Play} filled />}
        >
          <Text size="B400">{running ? 'Stop' : 'Start'}</Text>
        </Button>
      </Box>
      {info && <GameInfo game={game} onClose={() => setInfo(false)} />}
    </Box>
  );
}

/** "Request a game": name + official link; the server bot passes it on to the admins. */
function RequestGame({ send }: { send: (name: string, url: string) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);

  const submit: FormEventHandler<HTMLFormElement> = async (evt) => {
    evt.preventDefault();
    const form = evt.currentTarget;
    const field = (n: string) => (form.elements.namedItem(n) as HTMLInputElement).value.trim();
    setBusy(true);
    setError(undefined);
    try {
      await send(field('gameName'), field('gameUrl'));
      form.reset();
      setOpen(false);
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Box direction="Column" gap="200">
        <Button
          size="400"
          radii="300"
          variant="Secondary"
          fill="Soft"
          onClick={() => {
            setOpen(true);
            setSent(false);
          }}
          before={<Icon size="100" src={Icons.Plus} />}
        >
          <Text size="B400">Request a game</Text>
        </Button>
        {sent && (
          <Text size="T200" priority="300">
            Sent! An admin will take a look.
          </Text>
        )}
      </Box>
    );
  }

  return (
    <Box as="form" onSubmit={submit} direction="Column" gap="300">
      <Text size="L400">Request a game</Text>
      <Input
        name="gameName"
        size="400"
        radii="300"
        variant="SurfaceVariant"
        placeholder="Game name"
        maxLength={60}
        required
        autoFocus
        disabled={busy}
      />
      <Input
        name="gameUrl"
        size="400"
        radii="300"
        variant="SurfaceVariant"
        placeholder="Official link, e.g. its Steam page"
        maxLength={300}
        required
        disabled={busy}
      />
      {error && (
        <Text size="T200" style={{ color: color.Critical.Main }}>
          {error}
        </Text>
      )}
      <Box gap="200">
        <Button
          type="submit"
          size="400"
          radii="300"
          variant="Primary"
          disabled={busy}
          before={busy ? <Spinner size="100" variant="Primary" fill="Solid" /> : undefined}
        >
          <Text size="B400">Send</Text>
        </Button>
        <Button
          type="button"
          size="400"
          radii="300"
          variant="Secondary"
          fill="Soft"
          onClick={() => setOpen(false)}
          disabled={busy}
        >
          <Text size="B400">Cancel</Text>
        </Button>
      </Box>
    </Box>
  );
}

export function Games() {
  const mx = useMatrixClient();
  const [games, setGames] = useState<Game[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    async (path: string, method?: 'GET' | 'POST', json?: unknown) => {
      const res = await fetch(`/api/games${path}`, {
        method: method ?? 'GET',
        headers: {
          Authorization: `Bearer ${mx.getAccessToken() ?? ''}`,
          ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: json !== undefined ? JSON.stringify(json) : undefined,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      return body;
    },
    [mx]
  );

  const refresh = useCallback(async () => {
    try {
      setGames(await call(''));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [call]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const onAction = async (id: string, action: 'start' | 'stop') => {
    try {
      await call(`/${id}/${action}`, 'POST');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    await refresh();
  };

  const tiles = (
    <Box direction="Column" gap="400">
      {error && (
        <Text size="T300" style={{ color: 'var(--tc-critical-normal, #c33)' }}>
          {error}
        </Text>
      )}
      {games === null && !error && <Spinner />}
      {games?.length === 0 && (
        <Text size="T300" priority="300">
          No games are set up yet. An admin can add them in server/games.json.
        </Text>
      )}
      {games && games.length > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(auto-fill, minmax(${TILE_MIN}, 1fr))`,
            gap: config.space.S400,
          }}
        >
          {games.map((g) => (
            <GameTile key={g.id} game={g} onAction={onAction} />
          ))}
        </div>
      )}
    </Box>
  );

  return (
    <SpearSidePage
      icon={Icons.Play}
      title={TITLE}
      side={
        <Box direction="Column" gap="400">
          <Text size="T300" priority="300">
            {SUBTITLE}
          </Text>
          <RequestGame send={(name, url) => call('/requests', 'POST', { name, url })} />
        </Box>
      }
    >
      {tiles}
    </SpearSidePage>
  );
}
