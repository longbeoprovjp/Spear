import { ObjectReader } from 'neurone/lib/utils';
import type { ClientContext } from '../../../client/context';
import { TimelineEvent as MatrixEvent, sendEvent } from './matrix';
import { MsgType } from '../../../types/matrix/common';
// Spear: make a shared game room and send or read its invitation in Matrix.
import {
  cleanLink,
  PLAY_INVITE_KEY,
  PlayGame,
  playGame,
  randomRoomName,
} from '../../pages/client/games/playGames';
import { apiFetch } from './api';

export async function makeGameRoom(mx: ClientContext, game: PlayGame): Promise<string> {
  if (typeof game.room === 'function') {
    return new URL(game.room(randomRoomName())).href;
  }
  if (game.builtIn) {
    const made = await (await apiFetch(mx, `/play/${game.id}`, { method: 'POST' })).json();
    const link = typeof made?.id === 'string' && cleanLink(game, made.id);
    if (!link) throw new Error("The game couldn't be started.");
    return link;
  }
  if (game.room !== 'server') throw new Error('Make the room in the game.');

  const res = await apiFetch(mx, '/play/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game: game.id }),
  });
  const data: unknown = await res.json();
  const url = data && typeof data === 'object' && 'url' in data ? data.url : undefined;
  const link = typeof url === 'string' && cleanLink(game, url);
  if (!link) {
    throw new Error('The game sent back a link Spear does not know.');
  }
  return link;
}

export function inviteToRoom(mx: ClientContext, roomId: string, game: PlayGame, invite: string) {
  const body =
    game.invite === 'code'
      ? `🎮 ${game.name}: room code ${invite}. Join at ${game.url}`
      : `🎮 Playing ${game.name}, join here: ${invite}`;
  const content = {
    msgtype: MsgType.Text as const,
    body,
    [PLAY_INVITE_KEY]: { game: game.id, invite },
  };
  return sendEvent(mx, roomId, 'm.room.message', content);
}

export function readGameInvite(event: MatrixEvent): { game: PlayGame; invite: string } | undefined {
  if (ObjectReader.object(event.unsigned, 'redacted_because')) return undefined;
  const content: unknown = event.content;
  if (!content || typeof content !== 'object' || !(PLAY_INVITE_KEY in content)) return undefined;
  const value = content[PLAY_INVITE_KEY];
  if (!value || typeof value !== 'object' || !('game' in value) || !('invite' in value)) {
    return undefined;
  }
  if (typeof value.game !== 'string' || typeof value.invite !== 'string') return undefined;
  const game = playGame(value.game);
  const invite = game?.invite === 'link' && cleanLink(game, value.invite);
  return game && invite ? { game, invite } : undefined;
}
