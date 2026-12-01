// Spear: Gallery page. Every picture, GIF, video and web link sent in the channels you're in (DMs left
// out), newest first, with filters for type, sender and channel. History is read and decrypted
// in the browser (see plugins/spear/gallery.ts), a page per channel at a time.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Modal,
  Overlay,
  OverlayBackdrop,
  OverlayCenter,
  Scroll,
  Spinner,
  Text,
  toRem,
} from 'folds';
import FocusTrap from 'focus-trap-react';
import { useAtomValue } from 'jotai';
import { Page } from '../../../components/page';
import { ScreenSize, useScreenSizeContext } from '../../../hooks/useScreenSize';
import { useMatrixClient } from '../../../hooks/useMatrixClient';
import { useMediaAuthentication } from '../../../hooks/useMediaAuthentication';
import { useRoomNavigate } from '../../../hooks/useRoomNavigate';
import { allRoomsAtom } from '../../../state/room-list/roomList';
import { mDirectAtom } from '../../../state/mDirectList';
import { useRooms } from '../../../state/hooks/roomList';
import { getMemberDisplayName } from '../../../utils/room';
import { getMxIdLocalPart } from '../../../utils/matrix';
import { stopPropagation } from '../../../utils/keyboard';
import { ModalWide } from '../../../styles/Modal.css';
import { ImageViewer } from '../../../components/image-viewer';
import {
  clearMediaCache,
  fetchMediaPage,
  GalleryItem,
  loadMediaUrl,
  MediaKind,
} from '../../../plugins/spear/gallery';
import { adminAlias, findAdminRoom, serverBot } from '../../../plugins/spear/invites';

type KindFilter = 'all' | MediaKind;
const KIND_LABELS: Record<KindFilter, string> = {
  all: 'All',
  image: 'Pictures',
  gif: 'GIFs',
  video: 'Videos',
  link: 'Links',
};
/** On open, keep loading rounds until we have this many items (or history runs out). */
const INITIAL_TARGET = 40;
const MAX_INITIAL_ROUNDS = 4;

const selectStyle: React.CSSProperties = {
  padding: `${config.space.S100} ${config.space.S200}`,
  borderRadius: config.radii.R300,
  background: color.SurfaceVariant.Container,
  color: color.SurfaceVariant.OnContainer,
  border: `${config.borderWidth.B300} solid ${color.SurfaceVariant.ContainerLine}`,
  font: 'inherit',
  width: '100%',
};

// Spear: the open dropdown list is drawn by the browser; give its rows the theme colours too, or the
// names come out light-on-light (only the selected one showing).
const optionStyle: React.CSSProperties = {
  background: color.SurfaceVariant.Container,
  color: color.SurfaceVariant.OnContainer,
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function useMediaUrl(item: GalleryItem, which: 'thumb' | 'full', enabled: boolean) {
  const mx = useMatrixClient();
  const useAuthentication = useMediaAuthentication();
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const src = which === 'thumb' ? item.thumb : item.full;

  useEffect(() => {
    if (!enabled || !src) return undefined;
    let alive = true;
    loadMediaUrl(mx, src, useAuthentication)
      .then((u) => alive && setUrl(u))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [mx, src, useAuthentication, enabled]);

  return { url, failed };
}

function Tile({ item, onOpen }: { item: GalleryItem; onOpen: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '300px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Pictures and videos show their small thumbnail when the sender's app made one; GIFs need
  // the real file to animate.
  const useThumb = item.kind !== 'gif' && !!item.thumb;
  // Videos without a thumbnail just show a play icon; the video loads in the viewer.
  const { url, failed } = useMediaUrl(
    item,
    useThumb ? 'thumb' : 'full',
    visible && (item.kind !== 'video' || useThumb)
  );

  return (
    <button
      type="button"
      ref={ref}
      onClick={onOpen}
      title={item.name}
      style={{
        position: 'relative',
        aspectRatio: '1 / 1',
        width: '100%',
        padding: 0,
        border: 'none',
        borderRadius: config.radii.R300,
        overflow: 'hidden',
        cursor: 'pointer',
        background: color.SurfaceVariant.Container,
      }}
    >
      {url && (
        <img
          src={url}
          alt={item.name}
          loading="lazy"
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      )}
      {!url && !failed && visible && (item.kind !== 'video' || useThumb) && (
        <Box style={{ position: 'absolute', inset: 0 }} alignItems="Center" justifyContent="Center">
          <Spinner size="200" />
        </Box>
      )}
      {(failed || (item.kind === 'video' && !useThumb)) && (
        <Box style={{ position: 'absolute', inset: 0 }} alignItems="Center" justifyContent="Center">
          <Icon size="400" src={item.kind === 'video' ? Icons.Play : Icons.Warning} />
        </Box>
      )}
      {(item.kind === 'gif' || (item.kind === 'video' && url)) && (
        <Box
          style={{ position: 'absolute', left: config.space.S100, bottom: config.space.S100 }}
          alignItems="Center"
        >
          <Chip size="400" variant="Secondary" radii="Pill" style={{ pointerEvents: 'none' }}>
            <Text size="L400">{item.kind === 'gif' ? 'GIF' : '▶ Video'}</Text>
          </Chip>
        </Box>
      )}
    </button>
  );
}

function LinkRow({
  item,
  senderName,
  roomName,
  onJump,
}: {
  item: GalleryItem;
  senderName: string;
  roomName: string;
  onJump: () => void;
}) {
  const url = item.url ?? '';
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    // keep the raw text
  }
  const when = new Date(item.ts).toLocaleDateString([], { dateStyle: 'medium' });
  return (
    <Box
      alignItems="Center"
      gap="300"
      style={{
        padding: `${config.space.S200} ${config.space.S300}`,
        borderRadius: config.radii.R300,
        background: color.SurfaceVariant.Container,
      }}
    >
      <Icon size="200" src={Icons.Link} />
      <Box grow="Yes" direction="Column" style={{ minWidth: 0 }}>
        {/* Opens through the link-safety check (SpearLinkGuard) like every external link. */}
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          style={{ color: 'inherit', minWidth: 0 }}
        >
          <Text size="T300" truncate>
            <b>{host}</b>
          </Text>
          <Text size="T200" priority="300" truncate>
            {url}
          </Text>
        </a>
        <Text size="T200" priority="300" truncate>
          {senderName} in {roomName} · {when}
        </Text>
      </Box>
      <IconButton
        size="300"
        radii="300"
        variant="SurfaceVariant"
        onClick={onJump}
        title="Jump to message"
      >
        <Icon size="100" src={Icons.ArrowRight} />
      </IconButton>
    </Box>
  );
}

function Viewer({
  item,
  senderName,
  roomName,
  onClose,
  onJump,
}: {
  item: GalleryItem;
  senderName: string;
  roomName: string;
  onClose: () => void;
  onJump: () => void;
}) {
  const { url, failed } = useMediaUrl(item, 'full', true);
  const when = new Date(item.ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

  const footer = (
    <Box
      alignItems="Center"
      gap="200"
      wrap="Wrap"
      style={{ padding: `${config.space.S200} ${config.space.S300}` }}
    >
      <Box grow="Yes" direction="Column">
        <Text size="T300" truncate>
          {senderName} in {roomName}
        </Text>
        <Text size="T200" priority="300">
          {when}
        </Text>
      </Box>
      <Button size="300" radii="300" variant="Primary" onClick={onJump}>
        <Text size="B300">Jump to message</Text>
      </Button>
    </Box>
  );

  let body: React.ReactNode;
  if (failed) {
    body = (
      <Box style={{ padding: config.space.S700 }} justifyContent="Center">
        <Text>Couldn&apos;t load this file.</Text>
      </Box>
    );
  } else if (!url) {
    body = (
      <Box style={{ padding: config.space.S700 }} justifyContent="Center">
        <Spinner size="400" />
      </Box>
    );
  } else if (item.kind === 'video') {
    body = (
      <>
        <Header size="400" style={{ padding: `0 ${config.space.S200}` }}>
          <Box grow="Yes" alignItems="Center" gap="200">
            <IconButton size="300" radii="300" onClick={onClose}>
              <Icon size="50" src={Icons.ArrowLeft} />
            </IconButton>
            <Text size="T300" truncate>
              {item.name}
            </Text>
          </Box>
        </Header>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video
          src={url}
          controls
          autoPlay
          style={{ width: '100%', maxHeight: '75vh', background: '#000' }}
        />
      </>
    );
  } else {
    body = (
      <ImageViewer src={url} alt={item.name} requestClose={onClose} style={{ height: '75vh' }} />
    );
  }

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
            className={ModalWide}
            size="500"
            style={{ display: 'flex', flexDirection: 'column' }}
          >
            {body}
            {footer}
          </Modal>
        </FocusTrap>
      </OverlayCenter>
    </Overlay>
  );
}

export function Gallery() {
  const mx = useMatrixClient();
  const mDirects = useAtomValue(mDirectAtom);
  const allRoomIds = useRooms(mx, allRoomsAtom, mDirects);
  // The server's admin room (server bot output, invite codes) and the server bot's own posts
  // aren't anyone's pictures: leave them out.
  const [adminRoomId, setAdminRoomId] = useState<string>();
  useEffect(() => {
    findAdminRoom(mx).then((r) => setAdminRoomId(r?.roomId));
  }, [mx]);
  const roomIds = useMemo(
    () =>
      allRoomIds.filter(
        (id) => id !== adminRoomId && mx.getRoom(id)?.getCanonicalAlias() !== adminAlias(mx)
      ),
    [allRoomIds, adminRoomId, mx]
  );
  const bot = serverBot(mx);
  const { navigateRoom } = useRoomNavigate();
  const mobile = useScreenSizeContext() === ScreenSize.Mobile;

  const [items, setItems] = useState<GalleryItem[]>([]);
  // Per channel: the token for its next older page, or null once its start is reached.
  const tokens = useRef(new Map<string, string | null>());
  const [loading, setLoading] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const [error, setError] = useState<string>();

  const [kind, setKind] = useState<KindFilter>('all');
  const [sender, setSender] = useState('');
  const [roomFilter, setRoomFilter] = useState('');
  const [open, setOpen] = useState<GalleryItem>();

  useEffect(() => () => clearMediaCache(), []);

  /** Fetches one more page from every channel (or just the filtered one) that has more. */
  const loadRound = useCallback(
    async (only?: string): Promise<number> => {
      const targets = (only ? [only] : roomIds).filter((id) => tokens.current.get(id) !== null);
      if (targets.length === 0) return 0;
      const results = await Promise.all(
        targets.map(async (roomId) => {
          try {
            const page = await fetchMediaPage(mx, roomId, tokens.current.get(roomId) ?? undefined);
            tokens.current.set(roomId, page.next ?? null);
            return page.items;
          } catch (e) {
            setError(errText(e));
            return [];
          }
        })
      );
      const found = results.flat();
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.key));
        return [...prev, ...found.filter((i) => !seen.has(i.key))].sort((a, b) => b.ts - a.ts);
      });
      return found.length;
    },
    [mx, roomIds]
  );

  const updateExhausted = useCallback(() => {
    setExhausted(roomIds.every((id) => tokens.current.get(id) === null));
  }, [roomIds]);

  // First load: a few rounds until there's enough to look at.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || roomIds.length === 0) return;
    started.current = true;
    (async () => {
      setLoading(true);
      let total = 0;
      for (let round = 0; round < MAX_INITIAL_ROUNDS && total < INITIAL_TARGET; round += 1) {
        // eslint-disable-next-line no-await-in-loop
        const n = await loadRound();
        total += n;
        if (roomIds.every((id) => tokens.current.get(id) === null)) break;
      }
      updateExhausted();
      setLoading(false);
    })();
  }, [roomIds, loadRound, updateExhausted]);

  const loadOlder = async () => {
    setLoading(true);
    await loadRound(roomFilter || undefined);
    updateExhausted();
    setLoading(false);
  };

  const roomName = useCallback((roomId: string) => mx.getRoom(roomId)?.name ?? 'channel', [mx]);
  const senderName = useCallback(
    (roomId: string, userId: string) => {
      const room = mx.getRoom(roomId);
      return (room && getMemberDisplayName(room, userId)) ?? getMxIdLocalPart(userId) ?? userId;
    },
    [mx]
  );

  const senders = useMemo(() => {
    const names = new Map<string, string>();
    items.forEach((i) => {
      if (i.sender !== bot && !names.has(i.sender))
        names.set(i.sender, senderName(i.roomId, i.sender));
    });
    return [...names.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [items, senderName, bot]);

  const channels = useMemo(
    () => roomIds.map((id) => [id, roomName(id)] as const).sort((a, b) => a[1].localeCompare(b[1])),
    [roomIds, roomName]
  );

  // Only channels you're in right now: if you leave a private channel while the Gallery is open,
  // its files disappear here too. (The server never sends history from channels you're not in.)
  const joined = useMemo(() => new Set(roomIds), [roomIds]);
  useEffect(() => {
    if (roomFilter && !joined.has(roomFilter)) setRoomFilter('');
  }, [joined, roomFilter]);

  const filtered = items.filter(
    (i) =>
      joined.has(i.roomId) &&
      i.sender !== bot &&
      (kind === 'all' || i.kind === kind) &&
      (!sender || i.sender === sender) &&
      (!roomFilter || i.roomId === roomFilter)
  );
  const shownMedia = filtered.filter((i) => i.kind !== 'link');
  const shownLinks = filtered.filter((i) => i.kind === 'link');
  const shown = filtered;
  const moreAvailable = roomFilter ? tokens.current.get(roomFilter) !== null : !exhausted;

  const filters = (
    <Box direction="Column" gap="400">
      <Box direction="Column" gap="200">
        <Box alignItems="Center" gap="200">
          <Icon size="400" src={Icons.Photo} />
          <Text as="h1" size="H3">
            Gallery
          </Text>
        </Box>
        <Text size="T300" priority="300">
          Pictures, GIFs, videos and links from the channels you&apos;re in. Direct messages
          aren&apos;t included.
        </Text>
      </Box>
      <Box direction="Column" gap="100" role="group" aria-label="Show">
        {(Object.keys(KIND_LABELS) as KindFilter[]).map((k) => (
          <Button
            key={k}
            size="400"
            radii="300"
            variant={kind === k ? 'Primary' : 'Secondary'}
            fill={kind === k ? 'Solid' : 'None'}
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
            style={{ justifyContent: 'flex-start' }}
          >
            <Text size="B400">{KIND_LABELS[k]}</Text>
          </Button>
        ))}
      </Box>
      <Box direction="Column" gap="100">
        <Text as="label" htmlFor="gallery-sender" size="L400">
          Sent by
        </Text>
        <select
          id="gallery-sender"
          value={sender}
          onChange={(e) => setSender(e.currentTarget.value)}
          style={selectStyle}
        >
          <option style={optionStyle} value="">
            Everyone
          </option>
          {senders.map(([id, name]) => (
            <option style={optionStyle} key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </Box>
      <Box direction="Column" gap="100">
        <Text as="label" htmlFor="gallery-channel" size="L400">
          Channel
        </Text>
        <select
          id="gallery-channel"
          value={roomFilter}
          onChange={(e) => setRoomFilter(e.currentTarget.value)}
          style={selectStyle}
        >
          <option style={optionStyle} value="">
            All channels
          </option>
          {channels.map(([id, name]) => (
            <option style={optionStyle} key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </Box>
    </Box>
  );

  const content = (
    <Box direction="Column" gap="500">
      {error && (
        <Text size="T300" style={{ color: color.Critical.Main }}>
          Some history couldn&apos;t be loaded: {error}
        </Text>
      )}
      {shownMedia.length > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
            gap: config.space.S200,
          }}
        >
          {shownMedia.map((item) => (
            <Tile key={item.key} item={item} onOpen={() => setOpen(item)} />
          ))}
        </div>
      )}
      {shownLinks.length > 0 && (
        <Box direction="Column" gap="200">
          {kind === 'all' && <Text size="L400">Links</Text>}
          {shownLinks.map((item) => (
            <LinkRow
              key={item.key}
              item={item}
              senderName={senderName(item.roomId, item.sender)}
              roomName={roomName(item.roomId)}
              onJump={() => navigateRoom(item.roomId, item.eventId)}
            />
          ))}
        </Box>
      )}
      {!loading && shown.length === 0 && (
        <Text size="T300" priority="300">
          {items.length === 0 ? 'Nothing found yet.' : 'Nothing matches these filters yet.'}
          {moreAvailable && ' Older messages may have some: try Load older.'}
        </Text>
      )}
      <Box justifyContent="Center">
        {loading && <Spinner size="400" />}
        {!loading && moreAvailable && (
          <Button size="400" radii="300" variant="Secondary" onClick={loadOlder}>
            <Text size="B400">Load older</Text>
          </Button>
        )}
        {!loading && !moreAvailable && items.length > 0 && (
          <Text size="T200" priority="300">
            That&apos;s everything.
          </Text>
        )}
      </Box>
    </Box>
  );

  const pad = config.space.S400;
  return (
    <Page>
      {/* Filters in a column on the left, the media filling the rest of the width; both scroll
          up and down. On phones the filters sit above the media instead. */}
      {mobile ? (
        <Box grow="Yes">
          <Scroll hideTrack visibility="Hover">
            <Box direction="Column" gap="500" style={{ padding: pad, paddingBottom: toRem(100) }}>
              {filters}
              {content}
            </Box>
          </Scroll>
        </Box>
      ) : (
        <Box grow="Yes" style={{ minHeight: 0 }}>
          <Box
            shrink="No"
            style={{
              width: toRem(240),
              borderRight: `${config.borderWidth.B300} solid ${color.Background.ContainerLine}`,
            }}
          >
            <Scroll hideTrack visibility="Hover">
              <Box direction="Column" style={{ padding: pad }}>
                {filters}
              </Box>
            </Scroll>
          </Box>
          <Box grow="Yes" style={{ minWidth: 0 }}>
            <Scroll hideTrack visibility="Hover">
              <Box direction="Column" style={{ padding: pad, paddingBottom: toRem(100) }}>
                {content}
              </Box>
            </Scroll>
          </Box>
        </Box>
      )}
      {open && (
        <Viewer
          item={open}
          senderName={senderName(open.roomId, open.sender)}
          roomName={roomName(open.roomId)}
          onClose={() => setOpen(undefined)}
          onJump={() => {
            const target = open;
            setOpen(undefined);
            navigateRoom(target.roomId, target.eventId);
          }}
        />
      )}
    </Page>
  );
}
