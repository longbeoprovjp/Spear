import { ObjectReader } from 'neurone/lib/utils';
// Spear: in-app message popups. A small card in the corner chosen in Settings -> Notifications
// (per device) when a message arrives in a chat you're not looking at. Click it to jump to the
// message. Triggered from MessageNotifications (ClientNonUIFeatures.tsx), so it follows the same
// rules as Cinny's notifications (muted rooms, your own messages and the open chat are skipped).
import React, { useEffect, useRef } from 'react';
import { atom, useAtom } from 'jotai';
import { Avatar, Box, color, config, Icon, IconButton, Icons, Text } from 'folds';
import { ClientContext } from '../../../client/context';
import { MessageEventWithoutRoomId } from 'neurone/lib/api/types';
import { getJoinRoomMemberId } from '../../../client/storage/collections';
import { MsgType } from '../../../types/matrix/common';
import { mxcToHttp } from '../../../client/mxcToHttp';
import { useSetting } from '../../state/hooks/settings';
import { SpearPopupPosition } from '../../state/settings';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { UserAvatar } from '../../components/user-avatar';
import { getMxIdLocalPart } from '../../utils/matrix';
import { nameInitials } from '../../utils/common';

export type SpearPopup = {
  id: string;
  roomId: string;
  eventId: string;
  title: string;
  senderId: string;
  senderName: string;
  avatarUrl?: string;
  text: string;
};

const SHOW_MS = 6000;
const MAX_SHOWN = 3;
const PREVIEW_CHARS = 140;

export const spearPopupsAtom = atom<SpearPopup[]>([]);

/** What the popup says about a message. Waits for decryption in encrypted chats. */
export async function buildPopup(
  ct: ClientContext,
  roomId: string,
  event: MessageEventWithoutRoomId,
  showText: boolean,
  useAuthentication: boolean
): Promise<SpearPopup | undefined> {
  const mEvent = await ct.decryption.tryDecryptEvent(roomId, event);
  const { sender: senderId, event_id: eventId } = mEvent;
  if (!['m.room.message', 'm.sticker', 'm.room.encrypted'].includes(mEvent.type)) return undefined;
  // The bot's answers: no popup and no sound.
  if ((mEvent.content as Record<string, unknown>)['io.spear.silent'] === true) return undefined;
  const member = await ct.storage.joinRoomMember.read.get(getJoinRoomMemberId(roomId, senderId));
  const name = ObjectReader.string(member?.event.content, 'displayname');
  const senderName = typeof name === 'string' ? name : getMxIdLocalPart(senderId) ?? senderId;
  const c = mEvent.content as { msgtype?: string; body?: string; info?: { mimetype?: string } };
  let text = 'sent a message';
  if (mEvent.type === 'm.sticker') text = 'sent a sticker';
  else if (mEvent.type === 'm.room.encrypted') text = 'sent an encrypted message';
  else if (c.msgtype === MsgType.Image) text = c.info?.mimetype === 'image/gif' ? 'sent a GIF' : 'sent a picture';
  else if (c.msgtype === MsgType.Video) text = 'sent a video';
  else if (c.msgtype === MsgType.Audio) text = 'sent a voice message';
  else if (c.msgtype === MsgType.File) text = 'sent a file';
  else if (typeof c.body === 'string' && showText) {
    // Replies quote the earlier message after "> "; show only the new text.
    const own = c.body
      .split('\n')
      .filter((line: string) => !line.startsWith('> '))
      .join(' ')
      .trim();
    text = own.length > PREVIEW_CHARS ? `${own.slice(0, PREVIEW_CHARS)}…` : own || 'sent a message';
  }

  const avatarMxc = ObjectReader.string(member?.event.content, 'avatar_url');
  return {
    id: `${roomId}|${eventId}`,
    roomId: roomId,
    eventId,
    title: ct.roomToName.read.get(roomId) || 'New message',
    senderId,
    senderName,
    avatarUrl: typeof avatarMxc === 'string' ? mxcToHttp(ct.session.baseUrl, avatarMxc, useAuthentication).thumbnail({width: 96, height: 96, method: 'crop'}) : undefined,
    text,
  };
}

const POSITION_STYLE: Record<Exclude<SpearPopupPosition, 'off'>, React.CSSProperties> = {
  'top-left': { top: 16, left: 16, flexDirection: 'column' },
  'top-right': { top: 16, right: 16, flexDirection: 'column' },
  'bottom-left': { bottom: 16, left: 16, flexDirection: 'column-reverse' },
  'bottom-right': { bottom: 16, right: 16, flexDirection: 'column-reverse' },
};

function PopupCard({ popup, onClose, onOpen }: { popup: SpearPopup; onClose: () => void; onOpen: () => void }) {
  const timer = useRef<number>();
  const start = () => {
    timer.current = window.setTimeout(onClose, SHOW_MS);
  };
  const stop = () => window.clearTimeout(timer.current);
  useEffect(() => {
    start();
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A DM's room name is the other person, so don't repeat it.
  const isDmLike = popup.title === popup.senderName;

  return (
    <Box
      role="status"
      gap="300"
      alignItems="Start"
      onMouseEnter={stop}
      onMouseLeave={start}
      style={{
        width: 'min(22rem, calc(100vw - 32px))',
        padding: config.space.S300,
        borderRadius: config.radii.R400,
        background: color.Surface.Container,
        color: color.Surface.OnContainer,
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
        border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
        pointerEvents: 'auto',
      }}
    >
      <Box
        as="button"
        type="button"
        grow="Yes"
        gap="300"
        alignItems="Start"
        onClick={onOpen}
        style={{ all: 'unset', display: 'flex', gap: config.space.S300, flexGrow: 1, minWidth: 0, cursor: 'pointer' }}
        aria-label={`Open message from ${popup.senderName}`}
      >
        <Avatar size="300" radii="Pill">
          <UserAvatar
            userId={popup.senderId}
            src={popup.avatarUrl}
            alt={popup.senderName}
            renderFallback={() => <Text size="H6">{nameInitials(popup.senderName)}</Text>}
          />
        </Avatar>
        <Box direction="Column" grow="Yes" style={{ minWidth: 0 }}>
          <Text size="T300" truncate>
            <b>{popup.senderName}</b>
            {!isDmLike && <span style={{ opacity: 0.7 }}> in {popup.title}</span>}
          </Text>
          <Text size="T300" style={{ opacity: 0.9, wordBreak: 'break-word' }}>
            {popup.text}
          </Text>
        </Box>
      </Box>
      <IconButton size="300" radii="300" variant="Surface" onClick={onClose} aria-label="Dismiss">
        <Icon size="50" src={Icons.Cross} />
      </IconButton>
    </Box>
  );
}

export function SpearPopups() {
  const [popups, setPopups] = useAtom(spearPopupsAtom);
  const [position] = useSetting('spearPopupPosition');
  const { navigateRoom } = useRoomNavigate();

  if (position === 'off' || popups.length === 0) return null;
  const remove = (id: string) => setPopups((list) => list.filter((p) => p.id !== id));

  return (
    <div
      style={{
        position: 'fixed',
        zIndex: 9999,
        display: 'flex',
        gap: config.space.S200,
        pointerEvents: 'none',
        ...POSITION_STYLE[position],
      }}
    >
      {popups.slice(-MAX_SHOWN).map((p) => (
        <PopupCard
          key={p.id}
          popup={p}
          onClose={() => remove(p.id)}
          onOpen={() => {
            remove(p.id);
            if (p.roomId) navigateRoom(p.roomId, p.eventId || undefined);
          }}
        />
      ))}
    </div>
  );
}
