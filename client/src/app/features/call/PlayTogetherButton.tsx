// Spear: Play together in the call control bar. A small menu of the Play together games
// (pages/client/games/playGames.ts); choosing one opens its play page, with the call beside it.
// Under them the game servers: start one or copy its address. Stopping is on the Games page only.
import React, { MouseEventHandler, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Box,
  Button,
  color,
  config,
  Icon,
  IconButton,
  Icons,
  Line,
  Menu,
  MenuItem,
  PopOut,
  RectCords,
  Scroll,
  Spinner,
  Text,
  toRem,
} from 'folds';
import FocusTrap from 'focus-trap-react';
import { stopPropagation } from '../../utils/keyboard';
import { copyToClipboard } from '../../utils/dom';
import { getGamesPath, getPlayTogetherPath } from '../../pages/pathUtils';
import { PLAY_GAMES, PlayGame } from '../../pages/client/games/playGames';
import { GameKind, GameKindFilter, SearchField } from '../../pages/client/SpearFilter';
import { useCallGame } from '../../hooks/useCallGame';
import { useClient } from '../../hooks/useClient';
import { useStartGame } from '../../hooks/useStartGame';
import {
  BUSY,
  Game,
  listGames,
  pollGames,
  setGameRunning,
  STATUS_LABEL,
} from '../../plugins/spear/games';
import { byName, nameMatches } from '../../plugins/spear/nameFilter';

const sortedGames = [...PLAY_GAMES].sort(byName);

function GameServers({
  query,
  onCount,
}: {
  query: string;
  onCount: (count: number | undefined) => void;
}) {
  const mx = useClient();
  const [games, setGames] = useState<Game[]>();
  const [error, setError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [starting, setStarting] = useState<string[]>([]);
  const [copied, setCopied] = useState<string>();
  const mounted = useRef(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>();

  const load = useCallback(async () => {
    try {
      const list = await listGames(mx);
      if (!mounted.current) return;
      setGames(list);
      setError(undefined);
    } catch (e) {
      if (!mounted.current) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [mx]);

  useEffect(() => {
    mounted.current = true;
    const stopPolling = pollGames(load);
    return () => {
      mounted.current = false;
      stopPolling();
      clearTimeout(copyTimer.current);
    };
  }, [load]);

  const servers = games?.filter((g) => nameMatches(g.name, query));
  const count = servers?.length;

  useEffect(() => {
    onCount(count);
  }, [count, onCount]);

  const start = async (id: string) => {
    setStarting((ids) => [...ids, id]);
    setActionError(undefined);
    try {
      await setGameRunning(mx, id, 'start');
      if (mounted.current) await load();
    } catch (e) {
      if (mounted.current) setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mounted.current) setStarting((ids) => ids.filter((value) => value !== id));
    }
  };

  const copy = (id: string, value: string) => {
    copyToClipboard(value);
    clearTimeout(copyTimer.current);
    setCopied(id);
    copyTimer.current = setTimeout(() => setCopied(undefined), 1500);
  };

  const problem = actionError ?? error;
  if (count === 0 && !problem) return null;

  return (
    <>
      <Text size="L400" style={{ padding: `${config.space.S100} ${config.space.S200}` }}>
        Game servers
      </Text>
      {!games && !problem && <Spinner size="200" />}
      {problem && (
        <Text size="T200" style={{ color: color.Critical.Main, padding: `0 ${config.space.S200}` }}>
          {problem}
        </Text>
      )}
      {servers?.map((g) => (
        <Box
          key={g.id}
          alignItems="Center"
          gap="200"
          style={{ padding: `${config.space.S100} ${config.space.S200}` }}
        >
          <Box grow="Yes" direction="Column" gap="100" style={{ minWidth: 0 }}>
            <Text size="T300" truncate>
              {g.name}
            </Text>
            <Text size="T200" priority="300">
              {STATUS_LABEL[g.status]}
              {g.message && g.status !== 'needs_setup' ? ` · ${g.message}` : ''}
            </Text>
          </Box>
          {(g.status === 'stopped' || g.status === 'error') && (
            <Button
              size="300"
              radii="300"
              variant="Primary"
              fill="Soft"
              disabled={starting.includes(g.id)}
              onClick={() => start(g.id)}
            >
              <Text size="B300">Start</Text>
            </Button>
          )}
          {g.status === 'running' && g.copy?.[0] && (
            <Button
              size="300"
              radii="300"
              variant="Secondary"
              fill="Soft"
              onClick={() => copy(g.id, g.copy?.[0].value ?? '')}
            >
              <Text size="B300">{copied === g.id ? 'Copied' : 'Copy address'}</Text>
            </Button>
          )}
          {BUSY.includes(g.status) && <Spinner size="100" />}
        </Box>
      ))}
    </>
  );
}

export function PlayTogetherButton() {
  const navigate = useNavigate();
  const location = useLocation();
  const [cords, setCords] = useState<RectCords>();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<GameKind>('all');
  const [serverCount, setServerCount] = useState<number>();
  const current = useCallGame();
  const { start, starting, error } = useStartGame();

  const games = kind === 'servers' ? [] : sortedGames.filter((g) => nameMatches(g.name, query));
  const roomGames = games.filter((g) => g.room);
  const otherGames = games.filter((g) => !g.room);

  useEffect(() => {
    setCords(undefined);
  }, [location]);

  const handleOpen: MouseEventHandler<HTMLButtonElement> = (evt) => {
    setQuery('');
    setServerCount(undefined);
    setCords(evt.currentTarget.getBoundingClientRect());
  };
  const go = (path: string) => {
    setCords(undefined);
    navigate(path);
  };

  const gameItem = (g: PlayGame) => (
    <MenuItem
      key={g.id}
      size="300"
      radii="300"
      onClick={() => start(g)}
      before={
        <Box
          alignItems="Center"
          justifyContent="Center"
          style={{
            width: toRem(26),
            height: toRem(26),
            borderRadius: config.radii.R300,
            color: '#fff',
            background: `linear-gradient(135deg, hsl(${g.hue} 45% 34%), hsl(${
              (g.hue + 40) % 360
            } 50% 16%))`,
          }}
          aria-hidden
        >
          {starting === g.id ? (
            <Spinner size="100" />
          ) : (
            <Text size="T300" style={{ color: '#fff' }}>
              {g.mark}
            </Text>
          )}
        </Box>
      }
    >
      <Text size="T300" truncate>
        {g.name}
      </Text>
    </MenuItem>
  );

  return (
    <PopOut
      anchor={cords}
      position="Top"
      align="Center"
      content={
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: () => setCords(undefined),
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Menu style={{ width: toRem(300) }}>
            {error && (
              <Text
                size="T200"
                style={{
                  padding: `${config.space.S200} ${config.space.S400} 0`,
                  color: color.Critical.Main,
                }}
              >
                {error}
              </Text>
            )}
            <Box direction="Column" gap="200" style={{ padding: config.space.S200 }}>
              <SearchField label="Search games" value={query} onChange={setQuery} />
              <GameKindFilter
                value={kind}
                onChange={(value) => {
                  if (kind === 'play') setServerCount(undefined);
                  setKind(value);
                }}
              />
            </Box>
            <Scroll size="300" style={{ maxHeight: 'min(480px, 70vh)' }}>
              <Box direction="Column" gap="100" style={{ padding: config.space.S200 }}>
                {current && (
                  <>
                    <MenuItem
                      size="300"
                      radii="300"
                      onClick={() => go(getPlayTogetherPath(current.game.id, current.invite))}
                    >
                      <Text size="T300" truncate>
                        {current.mine
                          ? `Back to ${current.game.name}`
                          : `Join ${current.name}'s ${current.game.name}`}
                      </Text>
                    </MenuItem>
                    <Line size="300" />
                  </>
                )}
                {roomGames.length > 0 && (
                  <>
                    <Text
                      size="L400"
                      style={{ padding: `${config.space.S100} ${config.space.S200}` }}
                    >
                      Play together
                    </Text>
                    {roomGames.map(gameItem)}
                  </>
                )}
                {otherGames.length > 0 && (
                  <>
                    <Text
                      size="L400"
                      style={{ padding: `${config.space.S100} ${config.space.S200}` }}
                    >
                      Make the room in the game
                    </Text>
                    {otherGames.map(gameItem)}
                  </>
                )}
                {cords && kind !== 'play' && <GameServers query={query} onCount={setServerCount} />}
                {games.length === 0 && (kind === 'play' || serverCount === 0) && (
                  <Text size="T200" priority="300">
                    No games match.
                  </Text>
                )}
                <Button
                  size="300"
                  radii="300"
                  variant="Secondary"
                  fill="None"
                  onClick={() => go(getGamesPath())}
                >
                  <Text size="B300">All games</Text>
                </Button>
              </Box>
            </Scroll>
          </Menu>
        </FocusTrap>
      }
    >
      <IconButton
        variant="Surface"
        fill="Soft"
        radii="400"
        size="400"
        onClick={handleOpen}
        outlined
        aria-pressed={!!cords}
        title="Play together"
      >
        <Icon size="400" src={Icons.Play} />
      </IconButton>
    </PopOut>
  );
}
