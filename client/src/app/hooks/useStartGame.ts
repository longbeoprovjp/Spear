// Spear: make one game room, invite the call and open the same link for the host.
import { useEffect, useRef, useState } from 'react';
import { atom, useAtomValue, useStore } from 'jotai';
import { useNavigate } from 'react-router-dom';
import { callEmbedAtom } from '../state/callEmbed';
import { getPlayTogetherPath } from '../pages/pathUtils';
import { PlayGame } from '../pages/client/games/playGames';
import { inviteToRoom, makeGameRoom } from '../plugins/spear/callGame';
import { useCallJoined } from './useCallEmbed';
import { useClient } from './useClient';

const startingAtom = atom<string | undefined>(undefined);

export function useStartGame() {
  const mx = useClient();
  const navigate = useNavigate();
  const store = useStore();
  const starting = useAtomValue(startingAtom);
  const [error, setError] = useState<string>();
  const embed = useAtomValue(callEmbedAtom);
  const joined = useCallJoined(embed);
  const roomId = joined ? embed?.roomId : undefined;
  const currentRoom = useRef(roomId);

  useEffect(() => {
    currentRoom.current = roomId;
    return () => {
      currentRoom.current = undefined;
    };
  }, [roomId]);

  const start = async (game: PlayGame) => {
    if (store.get(startingAtom)) return;
    setError(undefined);
    if (!game.room || !game.embed) {
      navigate(getPlayTogetherPath(game.id));
      return;
    }

    store.set(startingAtom, game.id);
    try {
      const invite = await makeGameRoom(mx, game);
      if (roomId && currentRoom.current === roomId) {
        try {
          await inviteToRoom(mx, roomId, game, invite);
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
      navigate(getPlayTogetherPath(game.id, invite));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      store.set(startingAtom, undefined);
    }
  };

  return { start, starting, error };
}
