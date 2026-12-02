// Spear: Games page. Lists the game servers from server/games.json (via spear-api) and
// lets any signed-in member start or stop them. The servers run on the Spear server PC.
import React, { useCallback, useEffect, useState } from 'react';
import { Box, Button, Chip, config, Icon, Icons, Scroll, Spinner, Text } from 'folds';
import {
  Page,
  PageContent,
  PageContentCenter,
  PageHero,
  PageHeroSection,
} from '../../../components/page';
import { SequenceCard } from '../../../components/sequence-card';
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

function statusVariant(status: GameStatus): 'Success' | 'Warning' | 'Critical' | 'Secondary' {
  if (status === 'running') return 'Success';
  if (status === 'error') return 'Critical';
  if (status === 'needs_setup' || BUSY.includes(status)) return 'Warning';
  return 'Secondary';
}

function GameCard({
  game,
  onAction,
}: {
  game: Game;
  onAction: (id: string, action: 'start' | 'stop') => Promise<void>;
}) {
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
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
    <SequenceCard
      variant="SurfaceVariant"
      direction="Column"
      gap="300"
      style={{ padding: config.space.S400 }}
    >
      <Box alignItems="Center" gap="300">
        <Box grow="Yes" direction="Column" gap="100">
          <Box alignItems="Center" gap="200">
            <Text size="H5">{game.name}</Text>
            <Chip
              variant={statusVariant(game.status)}
              radii="Pill"
              fill="Soft"
              before={BUSY.includes(game.status) ? <Spinner size="50" /> : undefined}
            >
              <Text size="T200">{STATUS_LABEL[game.status]}</Text>
            </Chip>
          </Box>
          <Text size="T200" priority="300">
            {game.description}
          </Text>
        </Box>
        <Button
          size="300"
          radii="300"
          variant={running ? 'Critical' : 'Primary'}
          fill={running ? 'Soft' : 'Solid'}
          disabled={busy || game.status === 'needs_setup'}
          onClick={act}
          before={<Icon size="100" src={running ? Icons.Power : Icons.Play} filled />}
        >
          <Text size="B300">{running ? 'Stop' : 'Start'}</Text>
        </Button>
      </Box>

      {game.message && (
        <Text
          size="T200"
          style={{ color: game.status === 'error' ? 'var(--tc-critical-normal, #c33)' : undefined }}
        >
          {game.message}
        </Text>
      )}

      {running && (
        <Box direction="Column" gap="200">
          <Text size="T300">{game.join}</Text>
          {(game.copy?.length ?? 0) > 0 && (
            <Box gap="200" wrap="Wrap">
              {game.copy?.map((c, i) => (
                <Button
                  key={c.label}
                  size="300"
                  radii="300"
                  variant="Secondary"
                  fill="Soft"
                  onClick={() => copy(i, c.value)}
                  before={<Icon size="100" src={copied === i ? Icons.Check : Icons.Link} />}
                >
                  <Text size="B300">{copied === i ? 'Copied' : c.label}</Text>
                </Button>
              ))}
            </Box>
          )}
        </Box>
      )}
    </SequenceCard>
  );
}

export function Games() {
  const mx = useMatrixClient();
  const [games, setGames] = useState<Game[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    async (path: string, method: 'GET' | 'POST' = 'GET') => {
      const res = await fetch(`/api/games${path}`, {
        method,
        headers: { Authorization: `Bearer ${mx.getAccessToken() ?? ''}` },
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

  return (
    <Page>
      <Box grow="Yes">
        <Scroll hideTrack visibility="Hover">
          <PageContent>
            <PageContentCenter>
              <PageHeroSection>
                <Box direction="Column" gap="700">
                  <PageHero
                    icon={<Icon size="600" src={Icons.Play} />}
                    title="Game Servers"
                    subTitle="Select a game server to play."
                  />
                  <Box direction="Column" gap="300">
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
                    {games?.map((g) => (
                      <GameCard key={g.id} game={g} onAction={onAction} />
                    ))}
                  </Box>
                </Box>
              </PageHeroSection>
            </PageContentCenter>
          </PageContent>
        </Scroll>
      </Box>
    </Page>
  );
}
