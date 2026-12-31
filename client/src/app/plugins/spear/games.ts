import type { ClientContext as MatrixClient } from '../../../client/context';
import { apiFetch } from './api';
import { byName } from './nameFilter';

export type GameStatus =
  | 'stopped'
  | 'installing'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'needs_setup'
  | 'error';

export type Game = {
  id: string;
  name: string;
  description: string;
  status: GameStatus;
  /** The container runs, even while starting or failing its health check. */
  up?: boolean;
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

export const STATUS_LABEL: Record<GameStatus, string> = {
  stopped: 'Offline',
  installing: 'Downloading…',
  starting: 'Starting…',
  running: 'Online',
  stopping: 'Stopping…',
  needs_setup: 'Needs setup',
  error: 'Error',
};

export const BUSY: GameStatus[] = ['installing', 'starting', 'stopping'];
const GAMES_POLL_MS = 3000;

export function pollGames(refresh: () => Promise<void>): () => void {
  let timer: number | undefined;
  let running = false;
  let disposed = false;

  const poll = async () => {
    if (disposed || running || document.hidden) return;
    running = true;
    try {
      await refresh();
    } finally {
      running = false;
      if (!disposed && !document.hidden) timer = window.setTimeout(poll, GAMES_POLL_MS);
    }
  };

  const visibilityChanged = () => {
    window.clearTimeout(timer);
    void poll();
  };
  document.addEventListener('visibilitychange', visibilityChanged);
  void poll();
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', visibilityChanged);
  };
}

export async function listGames(mx: MatrixClient): Promise<Game[]> {
  const games: Game[] = await (await apiFetch(mx, '/games')).json();
  return games.sort(byName);
}

export async function setGameRunning(
  mx: MatrixClient,
  id: string,
  action: 'start' | 'stop'
): Promise<void> {
  await apiFetch(mx, `/games/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
}

export async function requestGame(mx: MatrixClient, name: string, url: string): Promise<void> {
  await apiFetch(mx, '/games/requests', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, url }),
  });
}
