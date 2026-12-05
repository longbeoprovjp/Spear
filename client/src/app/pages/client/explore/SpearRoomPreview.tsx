// Spear: preview of a public room before joining, opened with View in Explore Community.
// Back (top left) returns to the list; Join (bottom) joins and opens the room. Messages show
// only when the server lets non-members read the room (history visible to anyone, and not
// end-to-end encrypted, since only members get the keys); otherwise it says to join to read.
// New public rooms without encryption are created readable (create-room/utils.ts).
import React, { useEffect, useState } from 'react';
import {
  Box,
  Button,
  color,
  config,
  Icon,
  IconButton,
  Icons,
  Scroll,
  Spinner,
  Text,
  toRem,
} from 'folds';
import { Direction, IPublicRoomsChunkRoom, MatrixEvent, RoomType } from 'matrix-js-sdk';
import { Page, PageHeader } from '../../../components/page';
import { useMatrixClient } from '../../../hooks/useMatrixClient';
import { useRoomNavigate } from '../../../hooks/useRoomNavigate';
import { getMxIdLocalPart } from '../../../utils/matrix';

type Line = { id: string; sender: string; text: string; ts: number };

type Preview =
  | { state: 'loading' }
  | { state: 'readable'; lines: Line[]; encrypted: number }
  | { state: 'members-only' };

/** One readable line per message: text as is, other kinds named. */
function toLine(ev: MatrixEvent): Line | undefined {
  if (ev.getType() !== 'm.room.message' || ev.isRedacted()) return undefined;
  const c = ev.getContent();
  const kinds: Record<string, string> = {
    'm.image': '🖼 picture',
    'm.video': '🎞 video',
    'm.audio': '🔊 audio',
    'm.file': '📎 file',
  };
  const text = kinds[c.msgtype] ?? (typeof c.body === 'string' ? c.body : '');
  if (!text) return undefined;
  return { id: ev.getId() ?? '', sender: ev.getSender() ?? '', text, ts: ev.getTs() };
}

export function SpearRoomPreview({
  room,
  onBack,
}: {
  room: IPublicRoomsChunkRoom;
  onBack: () => void;
}) {
  const mx = useMatrixClient();
  const { navigateRoom, navigateSpace } = useRoomNavigate();
  const [preview, setPreview] = useState<Preview>({ state: 'loading' });
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string>();
  const isSpace = room.room_type === RoomType.Space;
  const isCall = room.room_type === 'org.matrix.msc3417.call';
  let kind = 'Chat room';
  if (isSpace) kind = 'Space';
  else if (isCall) kind = 'Call room';

  useEffect(() => {
    let alive = true;
    // Members-only rooms answer non-members with an empty list rather than an error, so ask the
    // room list whether this one is readable before fetching.
    if (!room.world_readable) {
      setPreview({ state: 'members-only' });
      return () => {
        alive = false;
      };
    }
    mx.createMessagesRequest(room.room_id, null, 50, Direction.Backward)
      .then((res) => {
        if (!alive) return;
        const events = res.chunk.map((e) => new MatrixEvent(e));
        const encrypted = events.filter((e) => e.getType() === 'm.room.encrypted').length;
        const lines = events
          .map(toLine)
          .filter((l): l is Line => !!l)
          .reverse();
        setPreview({ state: 'readable', lines, encrypted });
      })
      .catch(() => alive && setPreview({ state: 'members-only' }));
    return () => {
      alive = false;
    };
  }, [mx, room.room_id, room.world_readable]);

  // "Knock" rooms can't be joined straight away: you ask, and someone inside lets you in.
  const knock = room.join_rule === 'knock';
  const [asked, setAsked] = useState(false);

  const join = async () => {
    setJoining(true);
    setError(undefined);
    try {
      if (knock) {
        await mx.knockRoom(room.room_id);
        setAsked(true);
        setJoining(false);
        return;
      }
      const joined = await mx.joinRoom(room.canonical_alias ?? room.room_id);
      if (isSpace) navigateSpace(joined.roomId);
      else navigateRoom(joined.roomId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setJoining(false);
    }
  };

  const name = room.name || room.canonical_alias || 'Unnamed room';

  return (
    <Page>
      <PageHeader balance>
        <Box grow="Yes" alignItems="Center" gap="200">
          <IconButton onClick={onBack} aria-label="Back" title="Back">
            <Icon src={Icons.ArrowLeft} />
          </IconButton>
          <Box grow="Yes" direction="Column" style={{ minWidth: 0 }}>
            <Text size="H4" truncate>
              {name}
            </Text>
            <Text size="T200" priority="300" truncate>
              {kind} · {room.num_joined_members}{' '}
              {room.num_joined_members === 1 ? 'member' : 'members'}
            </Text>
          </Box>
        </Box>
      </PageHeader>

      <Box grow="Yes">
        <Scroll hideTrack visibility="Hover">
          <Box
            direction="Column"
            gap="400"
            style={{ padding: config.space.S400, maxWidth: toRem(900) }}
          >
            {room.topic && <Text size="T300">{room.topic}</Text>}
            {preview.state === 'loading' && <Spinner />}
            {preview.state === 'members-only' && (
              <Text size="T300" priority="300">
                Only members can read the messages here. Join to see them.
              </Text>
            )}
            {preview.state === 'readable' && (
              <Box direction="Column" gap="300">
                {preview.lines.length === 0 && preview.encrypted === 0 && (
                  <Text size="T300" priority="300">
                    No messages yet.
                  </Text>
                )}
                {preview.lines.map((l) => (
                  <Box key={l.id} direction="Column" gap="0">
                    <Text size="T200" priority="300">
                      <b>
                        {mx.getUser(l.sender)?.displayName ||
                          getMxIdLocalPart(l.sender) ||
                          l.sender}
                      </b>{' '}
                      ·{' '}
                      {new Date(l.ts).toLocaleString([], {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </Text>
                    <Text size="T300" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {l.text}
                    </Text>
                  </Box>
                ))}
                {preview.encrypted > 0 && (
                  <Text size="T300" priority="300">
                    🔒 {preview.encrypted} encrypted{' '}
                    {preview.encrypted === 1 ? 'message' : 'messages'}: only members can read{' '}
                    {preview.encrypted === 1 ? 'it' : 'them'}.
                  </Text>
                )}
              </Box>
            )}
          </Box>
        </Scroll>
      </Box>

      {/* Join bar at the bottom. */}
      <Box
        shrink="No"
        alignItems="Center"
        gap="300"
        style={{
          padding: config.space.S400,
          borderTop: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
        }}
      >
        <Box grow="Yes">
          {error ? (
            <Text size="T200" style={{ color: color.Critical.Main }}>
              {error}
            </Text>
          ) : (
            <Text size="T300" priority="300">
              {asked && 'Asked to join. Someone in the room has to let you in.'}
              {!asked && knock && `${name} lets people in on request.`}
              {!asked && !knock && `Want to be part of ${name}?`}
            </Text>
          )}
        </Box>
        <Button
          size="400"
          radii="300"
          variant="Primary"
          onClick={join}
          disabled={joining || asked}
          before={joining ? <Spinner size="100" variant="Primary" fill="Solid" /> : undefined}
        >
          <Text size="B400">{knock ? 'Ask to join' : 'Join'}</Text>
        </Button>
      </Box>
    </Page>
  );
}
