import type { ClientContext } from '../../../client/context';
import { TimelineEvent as MatrixEvent, request, joined, enc, sendEvent, onTimeline as listen } from './matrix';
import { getMxIdServer } from '../../utils/matrix';
export type AdminRoom = {roomId: string; name?: string};
// Spear: time-limited invite codes. continuwuity has no HTTP API for registration tokens, only
// admin-room commands, so the admin's own client sends "!admin token issue --max-age 2h" to the
// server's admin room and reads the server bot's answer. Only server admins are members of that
// room, which is also how we decide whether to show the feature at all.
//
// The bot (@conduit:<server>) answers with an m.notice that replies to our command, e.g.
//   New registration token issued: `bsgz6FTLMD8xbXTR` . Expires in 1 hour (2026-11-22T20:59:33Z).
// Expired tokens stop working and are removed by the server.

export const INVITE_MAX_AGE = '2h';
const REPLY_TIMEOUT_MS = 15_000;

export type InviteCode = {
  code: string;
  expires?: Date;
};

export const adminAlias = (mx: ClientContext) => `#admins:${getMxIdServer(mx.session.userId)}`;
export const serverBot = (mx: ClientContext) => `@conduit:${getMxIdServer(mx.session.userId)}`;

/** The admin room if this user is joined to it (= is a server admin), otherwise undefined. */
export async function findAdminRoom(mx: ClientContext): Promise<AdminRoom | undefined> {
  try {
    const {room_id: roomId} = await request<{room_id:string}>(mx, 'GET', '/directory/room/' + enc(adminAlias(mx)));
    return joined(mx, roomId) ? {roomId, name: mx.roomToName.read.get(roomId)} : undefined;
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
export async function issueInviteCode(mx: ClientContext, room: AdminRoom): Promise<InviteCode> {
  if (mx.encryptedRooms.read.has(room.roomId)) {
    throw new Error("The admin room is encrypted, so the server bot can't answer there.");
  }
  const bot = serverBot(mx);

  // Listen before sending: the answer can arrive before sendMessage resolves.
  const seen: MatrixEvent[] = [];
  let commandId: string | undefined;
  let settle: ((ev: MatrixEvent) => void) | undefined;
  const isAnswer = (ev: MatrixEvent) =>
    commandId !== undefined &&
    ev.sender === bot &&
    (ev.content as {'m.relates_to'?: {'m.in_reply_to'?: {event_id?: string}}})['m.relates_to']?.['m.in_reply_to']?.event_id === commandId;

  const onTimeline = (ev: MatrixEvent) => {
    if (isAnswer(ev)) settle?.(ev);
    else seen.push(ev);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = listen(mx, room.roomId, onTimeline);
  try {
    const answer = new Promise<MatrixEvent>((resolve) => {
      settle = resolve;
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('The server did not answer in time. Try again in a moment.')),
        REPLY_TIMEOUT_MS
      );
    });
    const sendAndWait = async () => {
      const res = await sendEvent(mx, room.roomId, 'm.room.message', {
        msgtype: 'm.text',
        body: `!admin token issue --max-age ${INVITE_MAX_AGE}`,
      });
      commandId = res.event_id;
      const early = seen.find(isAnswer);
      if (early) settle?.(early);

      const body: string = ((await answer).content as {body?:string}).body ?? '';
      const parsed = parseInviteReply(body);
      if (!parsed) throw new Error(`Unexpected answer from the server: ${body.slice(0, 200)}`);
      return parsed;
    };
    return await Promise.race([sendAndWait(), timeout]);
  } finally {
    clearTimeout(timer);
    unsubscribe();
  }
}

/** Signup link with the code filled in (Cinny's register page reads ?token=). */
export const inviteLink = (code: string) =>
  `${window.location.origin}/register/?token=${encodeURIComponent(code)}`;
