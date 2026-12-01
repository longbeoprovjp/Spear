// Spear: time-limited invite codes. continuwuity has no HTTP API for registration tokens, only
// admin-room commands, so the admin's own client sends "!admin token issue --max-age 2h" to the
// server's admin room and reads the server bot's answer. Only server admins are members of that
// room, which is also how we decide whether to show the feature at all.
//
// The bot (@conduit:<server>) answers with an m.notice that replies to our command, e.g.
//   New registration token issued: `bsgz6FTLMD8xbXTR` . Expires in 1 hour (2026-11-22T20:59:33Z).
// Expired tokens stop working and are removed by the server.
import { MatrixClient, MatrixEvent, Room, RoomEvent } from 'matrix-js-sdk';

export const INVITE_MAX_AGE = '2h';
const REPLY_TIMEOUT_MS = 15_000;

export type InviteCode = {
  code: string;
  expires?: Date;
};

export const adminAlias = (mx: MatrixClient) => `#admins:${mx.getDomain()}`;
export const serverBot = (mx: MatrixClient) => `@conduit:${mx.getDomain()}`;

/** The admin room if this user is joined to it (= is a server admin), otherwise undefined. */
export async function findAdminRoom(mx: MatrixClient): Promise<Room | undefined> {
  try {
    const { room_id: roomId } = await mx.getRoomIdForAlias(adminAlias(mx));
    const room = mx.getRoom(roomId);
    return room?.getMyMembership() === 'join' ? room : undefined;
  } catch {
    return undefined;
  }
}

export function parseInviteReply(body: string): InviteCode | undefined {
  const code = body.match(/token issued:\s*`?([A-Za-z0-9]+)`?/i)?.[1];
  if (!code) return undefined;
  const iso = body.match(/\((\d{4}-\d{2}-\d{2}T[^)]+)\)/)?.[1];
  const expires = iso ? new Date(iso) : undefined;
  return { code, expires: expires && !Number.isNaN(expires.getTime()) ? expires : undefined };
}

/** Asks the server for a new invite code that expires after INVITE_MAX_AGE. */
export async function issueInviteCode(mx: MatrixClient, room: Room): Promise<InviteCode> {
  if (room.hasEncryptionStateEvent()) {
    throw new Error("The admin room is encrypted, so the server bot can't answer there.");
  }
  const bot = serverBot(mx);

  // Listen before sending: the answer can arrive before sendMessage resolves.
  const seen: MatrixEvent[] = [];
  let commandId: string | undefined;
  let settle: ((ev: MatrixEvent) => void) | undefined;
  const isAnswer = (ev: MatrixEvent) =>
    commandId !== undefined &&
    ev.getSender() === bot &&
    ev.getContent()['m.relates_to']?.['m.in_reply_to']?.event_id === commandId;

  const onTimeline = (ev: MatrixEvent, evRoom: Room | undefined) => {
    if (evRoom?.roomId !== room.roomId) return;
    if (isAnswer(ev)) settle?.(ev);
    else seen.push(ev);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  mx.on(RoomEvent.Timeline, onTimeline);
  try {
    const answer = new Promise<MatrixEvent>((resolve, reject) => {
      settle = resolve;
      timer = setTimeout(
        () => reject(new Error('The server did not answer in time. Try again in a moment.')),
        REPLY_TIMEOUT_MS
      );
    });
    const res = await mx.sendMessage(room.roomId, {
      msgtype: 'm.text',
      body: `!admin token issue --max-age ${INVITE_MAX_AGE}`,
    });
    commandId = res.event_id;
    const early = seen.find(isAnswer);
    if (early) settle?.(early);

    const body: string = (await answer).getContent().body ?? '';
    const parsed = parseInviteReply(body);
    if (!parsed) throw new Error(`Unexpected answer from the server: ${body.slice(0, 200)}`);
    return parsed;
  } finally {
    clearTimeout(timer);
    mx.removeListener(RoomEvent.Timeline, onTimeline);
  }
}

/** Signup link with the code filled in (Cinny's register page reads ?token=). */
export const inviteLink = (code: string) =>
  `${window.location.origin}/register/?token=${encodeURIComponent(code)}`;
