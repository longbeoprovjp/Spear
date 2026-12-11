// Spear: the play page of a Play together game (playGames.ts). The game's site fills the page in
// an iframe; a call keeps running while you're here (the call bar stays at the bottom). "Share
// invite" posts the game's invite link or room code to a room, the call's room first; clicking such
// a link anywhere in Spear opens this page on it (SpearLinkGuard). In a call, the call shows beside
// the game (below it on phones): the call's iframe is moved over the pane, like the room page does.
import React, { FormEventHandler, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAtomValue, useSetAtom } from 'jotai';
import FocusTrap from 'focus-trap-react';
import { Room } from 'matrix-js-sdk';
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
import { useMatrixClient } from '../../../hooks/useMatrixClient';
import { stopPropagation } from '../../../utils/keyboard';
import { isSpace } from '../../../utils/room';
import { callEmbedAtom } from '../../../state/callEmbed';
import { playCallPaneAtom } from '../../../state/playCallPane';
import { useCallEmbedRef, useCallJoined } from '../../../hooks/useCallEmbed';
import { ScreenSize, useScreenSizeContext } from '../../../hooks/useScreenSize';
import { getGamesPath } from '../../pathUtils';
import { cleanInvite, PLAY_INVITE_KEY, PlayGame, playGame, playGameForLink } from './playGames';

function ShareInvite({ game, onClose }: { game: PlayGame; onClose: () => void }) {
  const mx = useMatrixClient();
  const callRoom = useAtomValue(callEmbedAtom)?.roomId;
  const rooms = useMemo(
    () =>
      mx
        .getRooms()
        .filter((r: Room) => r.getMyMembership() === 'join' && !isSpace(r))
        .sort((a: Room, b: Room) => {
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
    const body =
      game.invite === 'code'
        ? `🎮 ${game.name}: room code ${invite}. Join at ${game.url}`
        : `🎮 Playing ${game.name}, join here: ${invite}`;
    setBusy(true);
    setError(undefined);
    try {
      await mx.sendMessage(roomId, {
        msgtype: 'm.text',
        body,
        [PLAY_INVITE_KEY]: { game: game.id, invite },
      } as any);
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
                {game.how}
              </Text>
              <Input
                name="invite"
                size="400"
                radii="300"
                variant="SurfaceVariant"
                placeholder={game.invite === 'code' ? 'Room code, e.g. ABCD' : 'Invite link'}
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
                  {rooms.map((r: Room) => (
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

  if (!game) return <Navigate to={getGamesPath()} replace />;
  const join = params.get('join');
  const src = join && playGameForLink(join)?.id === game.id ? join : game.url;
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
              <Text size="B300">{showCall ? 'Hide call' : 'Show call'}</Text>
            </Button>
          )}
          <Button
            size="300"
            radii="300"
            variant="Primary"
            onClick={() => setSharing(true)}
            before={<Icon size="100" src={Icons.UserPlus} />}
          >
            <Text size="B300">Share invite</Text>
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
          <IconButton
            size="300"
            radii="300"
            onClick={popOut}
            aria-label="Open in a new tab"
            title="Open in a new tab (if signing in doesn't work here)"
          >
            <Icon src={Icons.External} />
          </IconButton>
        </Box>
      </PageHeader>
      <Box grow="Yes" direction={mobile ? 'Column' : 'Row'} style={{ minHeight: 0 }}>
        {inCall && showCall && mobile && <CallPane mobile />}
      <Box grow="Yes" style={{ position: 'relative', minHeight: 0, minWidth: 0 }}>
        {game.embed ? (
          <iframe
            key={frameKey}
            title={game.name}
            src={src}
            allow="autoplay; fullscreen; clipboard-read; clipboard-write"
            referrerPolicy="no-referrer"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0 }}
          />
        ) : (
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
      {sharing && <ShareInvite game={game} onClose={() => setSharing(false)} />}
    </Page>
  );
}
