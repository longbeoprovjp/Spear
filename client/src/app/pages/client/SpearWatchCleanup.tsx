import { useSetAtom } from 'jotai';
import { allRoomsAtom } from '../../state/room-list/roomList';
import { request, enc, MatrixError } from '../../plugins/spear/matrix';
// Spear: drop Watch Together rooms the server has already removed us from. The cleanup bot
// (api/src/watch.rs) makes everyone leave before it bans an empty watch room, but an app that was
// closed at the time can still have the room saved as joined. Shortly after start and every few
// minutes, ask the server about each watch room we think we're in. If it says we're not in it,
// the saved room list is out of date: clear it and reload (like Settings -> About -> Clear Cache;
// encryption keys are kept), so the room is gone for good, not just until the next reload.
// At most once per room, so a room that somehow survives the reload can't cause a reload loop;
// then it is only removed from this session's list.
import { useEffect } from 'react';
import { useClient } from '../../hooks/useClient';

const CHECK_MS = 5 * 60 * 1000;
const RELOADED_KEY = 'spear-watch-cleanup-reloaded';

const reloadedFor = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RELOADED_KEY) ?? '[]');
  } catch {
    return [];
  }
};

export function SpearWatchCleanup() {
  const mx = useClient();
  const setRooms = useSetAtom(allRoomsAtom);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      const rooms = mx.state.join.watchRoom.read;
      const gone: string[] = [];
      await Promise.all(
        rooms.map(async (room) => {
          try {
            await request(mx, 'GET', '/rooms/' + enc(room.roomId) + '/joined_members');
          } catch (e) {
            if (e instanceof MatrixError && e.errcode === 'M_FORBIDDEN') gone.push(room.roomId);
          }
        })
      );
      if (cancelled || gone.length === 0) return;
      const done = reloadedFor();
      const fresh = gone.filter((id) => !done.includes(id));
      if (fresh.length > 0) {
        localStorage.setItem(RELOADED_KEY, JSON.stringify([...done, ...fresh].slice(-50)));
        await mx.clearCacheAndReload();
        return;
      }
      setRooms((rooms) => rooms.filter((id) => !gone.includes(id)));
    };
    const first = window.setTimeout(check, 3 * 1000);
    const timer = window.setInterval(check, CHECK_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [mx, setRooms]);

  return null;
}
