import { displayName } from '../../../plugins/spear/matrix';
// Spear: the play page of a Play together game (playGames.ts). The game's site fills the page in
// an iframe; a call keeps running while you're here (the call bar stays at the bottom). "Share
// invite" posts the game's invite link or room code to a room, the call's room first; clicking such
// a link anywhere in Spear opens this page on it (SpearLinkGuard). In a call, the call shows beside
// the game (below it on phones): the call's iframe is moved over the pane, like the room page does.
import React, { FormEventHandler, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAtomValue, useSetAtom } from 'jotai';
import FocusTrap from 'focus-trap-react';
import {
  Box,
  Button,
  color,
  config,
  Dialog,
  Header,
  Icon,
  IconButton,
  Icons,
  Input,
  Overlay,
  OverlayBackdrop,
  OverlayCenter,
  Spinner,
  Text,
} from 'folds';
import { Page, PageHeader } from '../../../components/page';
import { useClient } from '../../../hooks/useClient';
import { stopPropagation } from '../../../utils/keyboard';
import { callEmbedAtom } from '../../../state/callEmbed';
import { playCallPaneAtom } from '../../../state/playCallPane';
import { useCallEmbedRef, useCallJoined } from '../../../hooks/useCallEmbed';
import { useCallGame } from '../../../hooks/useCallGame';
import { inviteToRoom } from '../../../plugins/spear/callGame';
import { ScreenSize, useScreenSizeContext } from '../../../hooks/useScreenSize';
import { getGamesPath } from '../../pathUtils';
import { useStartGame } from '../../../hooks/useStartGame';
import { ChessGame } from './ChessGame';
import { builtInRoom, cleanInvite, cleanLink, personalLink, PlayGame, playGame } from './playGames';

// What a game's site (and the ads on it) may do in our page. Left out on purpose: downloads, and
// sending the whole page somewhere else, which would end the call. Windows and tabs of their own only
// for sites with a sign-in window: elsewhere they are ads.
const GAME_SANDBOX = [
  'allow-scripts',
  'allow-same-origin',
  'allow-forms',
  'allow-modals',
  'allow-pointer-lock',
  'allow-orientation-lock',
  'allow-storage-access-by-user-activation',
].join(' ');
const SIGN_IN_SANDBOX = `${GAME_SANDBOX} allow-popups allow-popups-to-escape-sandbox`;

function ShareInvite({
  game,
  join,
  onClose,
}: {
  game: PlayGame;
  join?: string;
  onClose: () => void;
}) {
  const mx = useClient();
  const callRoom = useAtomValue(callEmbedAtom)?.roomId;
  const rooms = useMemo(
    () =>
      mx.state.join.create.read
        .filter(({ roomId }) => !mx.spaceRooms.read.has(roomId))
        .map(({ roomId }) => ({ roomId, name: mx.roomToName.read.get(roomId) ?? roomId }))
        .sort((a, b) => {
          if (a.roomId === callRoom) return -1;
          if (b.roomId === callRoom) return 1;
          return a.name.localeCompare(b.name);
        }),
    [mx, callRoom]
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit: FormEventHandler<HTMLFormElement> = async (evt) => {
    evt.preventDefault();
    const form = evt.currentTarget;
    const raw = (form.elements.namedItem('invite') as HTMLInputElement).value;
    const roomId = (form.elements.namedItem('room') as HTMLSelectElement).value;
    const invite = cleanInvite(game, raw);
    if (!invite) {
      setError(
        game.invite === 'code'
          ? 'Room codes are 4 letters.'
          : `That isn't a ${game.name} link. Copy the invite link from the game.`
      );
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await inviteToRoom(mx, roomId, game, invite);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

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
          <Dialog variant="Surface">
            <Header
              size="500"
              style={{ padding: `0 ${config.space.S200} 0 ${config.space.S400}` }}
            >
              <Box grow="Yes">
                <Text size="H4">Share a {game.name} invite</Text>
              </Box>
              <IconButton size="300" radii="300" onClick={onClose} aria-label="Close">
                <Icon src={Icons.Cross} />
              </IconButton>
            </Header>
            <Box
              as="form"
              onSubmit={submit}
              direction="Column"
              gap="400"
              style={{ padding: config.space.S400 }}
            >
              <Text size="T300" priority="300">
                {game.room && 'Anyone with this link can join your room.'}
                {!game.room && game.how}
                {!game.room && game.invite === 'link' && ' Then paste it here.'}
              </Text>
              <Input
                name="invite"
                size="400"
                radii="300"
                variant="SurfaceVariant"
                placeholder={game.invite === 'code' ? 'Room code, e.g. ABCD' : 'Invite link'}
                defaultValue={game.invite === 'link' ? join : undefined}
                maxLength={game.invite === 'code' ? 4 : 300}
                required
                autoFocus
                disabled={busy}
              />
              <Box direction="Column" gap="100">
                <Text size="L400">Post it in</Text>
                <select
                  name="room"
                  disabled={busy}
                  style={{
                    padding: config.space.S200,
                    borderRadius: config.radii.R300,
                    background: color.SurfaceVariant.Container,
                    color: color.SurfaceVariant.OnContainer,
                    border: `${config.borderWidth.B300} solid ${color.SurfaceVariant.ContainerLine}`,
                  }}
                >
                  {rooms.map((r) => (
                    <option key={r.roomId} value={r.roomId}>
                      {r.roomId === callRoom ? `${r.name} (your call)` : r.name}
                    </option>
                  ))}
                </select>
              </Box>
              {error && (
                <Text size="T200" style={{ color: color.Critical.Main }}>
                  {error}
                </Text>
              )}
              <Button
                type="submit"
                size="400"
                radii="300"
                variant="Primary"
                disabled={busy || rooms.length === 0}
                before={busy ? <Spinner size="100" variant="Primary" fill="Solid" /> : undefined}
              >
                <Text size="B400">Share</Text>
              </Button>
            </Box>
          </Dialog>
        </FocusTrap>
      </OverlayCenter>
    </Overlay>
  );
}

/** In a call nobody was invited to this game yet: one button does it. */
function InviteCall({
  game,
  join,
  roomId,
  onShare,
}: {
  game: PlayGame;
  join?: string;
  roomId: string;
  onShare: () => void;
}) {
  const mx = useClient();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();

  const inviteCall = async () => {
    setBusy(true);
    setError(undefined);
    let invite = join;
    if (!invite) {
      try {
        invite = cleanInvite(game, await navigator.clipboard.readText());
      } catch {
        // The browser didn't let us read it: they paste the link instead.
      }
    }
    if (!invite) {
      setBusy(false);
      onShare();
      return;
    }
    try {
      await inviteToRoom(mx, roomId, game, invite);
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box
      alignItems="Center"
      gap="300"
      style={{ padding: `${config.space.S200} ${config.space.S400}`, flexShrink: 0 }}
    >
      <Box grow="Yes" direction="Column" gap="100">
        <Text size="T300">
          {sent && 'Sent. Everyone in the call can join now.'}
          {!sent && join && "The others in the call aren't invited to this room yet."}
          {!sent && !join && `Everyone starts in their own room here. ${game.how} Then press Invite the call.`}
        </Text>
        {error && (
          <Text size="T200" style={{ color: color.Critical.Main }}>
            {error}
          </Text>
        )}
      </Box>
      <Button
        size="300"
        radii="300"
        variant={sent ? 'Secondary' : 'Primary'}
        fill={sent ? 'Soft' : 'Solid'}
        onClick={inviteCall}
        disabled={busy}
        before={busy ? <Spinner size="100" variant="Primary" fill="Solid" /> : undefined}
      >
        <Text size="B300">{sent ? 'Invite again' : 'Invite the call'}</Text>
      </Button>
    </Box>
  );
}

/** Where the call goes: the call's (fixed) iframe container is kept exactly over this box. */
function CallPane({ mobile }: { mobile: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const embedRef = useCallEmbedRef();
  const setPane = useSetAtom(playCallPaneAtom);

  useEffect(() => {
    setPane(true);
    return () => setPane(false);
  }, [setPane]);

  useEffect(() => {
    const sync = () => {
      const el = embedRef.current;
      const r = box.current?.getBoundingClientRect();
      if (!el || !r) return;
      el.style.top = `${r.top}px`;
      el.style.left = `${r.left}px`;
      el.style.width = `${r.width}px`;
      el.style.height = `${r.height}px`;
    };
    sync();
    const ro = new ResizeObserver(sync);
    if (box.current) ro.observe(box.current);
    window.addEventListener('resize', sync);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', sync);
    };
  }, [embedRef]);

  return (
    <div
      ref={box}
      style={
        mobile
          ? { height: '35%', flexShrink: 0 }
          : { width: 'min(34%, 520px)', minWidth: 280, flexShrink: 0 }
      }
    />
  );
}

export function PlayTogether() {
  const navigate = useNavigate();
  const { gameId } = useParams();
  const [params] = useSearchParams();
  const game = playGame(gameId);
  const [sharing, setSharing] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const callEmbed = useAtomValue(callEmbedAtom);
  const inCall = useCallJoined(callEmbed);
  const [showCall, setShowCall] = useState(true);
  const mobile = useScreenSizeContext() === ScreenSize.Mobile;
  const mx = useClient();
  const current = useCallGame();
  const rawJoin = params.get('join');
  const join = game && rawJoin ? cleanLink(game, rawJoin) : undefined;
  const ownRoom = game && join ? builtInRoom(game, join) : undefined;
  const { start, starting, error: startError } = useStartGame();
  const invited = !!join && current?.invite === join;
  // A game we just started: its invitation takes a moment to come back.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    const timer = window.setTimeout(() => setSettled(true), 4000);
    return () => window.clearTimeout(timer);
  }, [join]);
  const src = useMemo(() => {
    if (!game || !join) return game?.url ?? '';
    const userId = mx.session.userId ?? '';
    const name = displayName(mx, userId) || userId.slice(1).split(':')[0];
    const guest = !!current && !current.mine && current.invite === join;
    return personalLink(game, join, name, !guest);
    // A change in the call mustn't reload a game already in progress.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game, join, mx]);

  if (!game) return <Navigate to={getGamesPath()} replace />;
  const popOut = () => window.open(src, '_blank', 'noopener,noreferrer');

  return (
    <Page>
      <PageHeader>
        <Box grow="Yes" alignItems="Center" gap="200">
          <IconButton
            size="300"
            radii="300"
            onClick={() => navigate(getGamesPath())}
            aria-label="Back to Games"
            title="Back to Games"
          >
            <Icon src={Icons.ArrowLeft} />
          </IconButton>
          <Text as="h1" size="H4" truncate>
            {game.name}
          </Text>
        </Box>
        <Box gap="200" alignItems="Center">
          {inCall && (
            <Button
              size="300"
              radii="300"
              variant="Secondary"
              fill="Soft"
              onClick={() => setShowCall((v) => !v)}
              before={<Icon size="100" src={Icons.Phone} />}
            >
              <Text size="B300" style={{ whiteSpace: 'nowrap' }}>
                {showCall ? 'Hide call' : 'Show call'}
              </Text>
            </Button>
          )}
          <Button
            size="300"
            radii="300"
            variant="Primary"
            onClick={() => setSharing(true)}
            before={<Icon size="100" src={Icons.UserPlus} />}
          >
            <Text size="B300">{mobile ? 'Invite' : 'Share invite'}</Text>
          </Button>
          <IconButton
            size="300"
            radii="300"
            onClick={() => setFrameKey((k) => k + 1)}
            aria-label="Reload the game"
            title="Reload the game"
          >
            <Icon src={Icons.Reload} />
          </IconButton>
          {(!game.builtIn || ownRoom) && (
            <IconButton
              size="300"
              radii="300"
              onClick={popOut}
              aria-label="Open in a new tab"
              title="Open in a new tab (if signing in doesn't work here)"
            >
              <Icon src={Icons.External} />
            </IconButton>
          )}
        </Box>
      </PageHeader>
      {inCall && callEmbed && game.invite === 'link' && (join ? settled && !invited : !game.room) && (
        <InviteCall
          key={`${game.id}:${callEmbed.roomId}:${join}`}
          game={game}
          join={join}
          roomId={callEmbed.roomId}
          onShare={() => setSharing(true)}
        />
      )}
      <Box grow="Yes" direction={mobile ? 'Column' : 'Row'} style={{ minHeight: 0 }}>
        {inCall && showCall && mobile && <CallPane mobile />}
      <Box grow="Yes" style={{ position: 'relative', minHeight: 0, minWidth: 0 }}>
        {ownRoom && <ChessGame key={`${ownRoom}:${frameKey}`} id={ownRoom} />}
        {game.builtIn && !ownRoom && (
          <Box grow="Yes" direction="Column" alignItems="Center" justifyContent="Center" gap="300">
            <Button
              size="400"
              radii="300"
              variant="Primary"
              disabled={!!starting}
              onClick={() => start(game)}
            >
              <Text size="B400">Start a new game</Text>
            </Button>
            {startError && (
              <Text size="T200" style={{ color: color.Critical.Main }}>
                {startError}
              </Text>
            )}
          </Box>
        )}
        {!game.builtIn && game.embed && (
          <iframe
            key={frameKey}
            title={game.name}
            src={src}
            sandbox={game.signIn ? SIGN_IN_SANDBOX : GAME_SANDBOX}
            allow="autoplay; fullscreen; clipboard-read; clipboard-write"
            referrerPolicy="no-referrer"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0 }}
          />
        )}
        {!game.embed && (
          <Box
            grow="Yes"
            direction="Column"
            alignItems="Center"
            justifyContent="Center"
            gap="300"
            style={{ padding: config.space.S400 }}
          >
            <Text size="T300">{game.name} can only be played in its own tab.</Text>
            <Button size="400" radii="300" variant="Primary" onClick={popOut}>
              <Text size="B400">Open {game.name}</Text>
            </Button>
          </Box>
        )}
      </Box>
        {inCall && showCall && !mobile && <CallPane mobile={false} />}
      </Box>
      {sharing && <ShareInvite game={game} join={join} onClose={() => setSharing(false)} />}
    </Page>
  );
}
