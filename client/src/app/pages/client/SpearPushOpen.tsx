import { joined } from '../../plugins/spear/matrix';
// Spear: opens the room a push notification was about. The service worker either messages an open
// Spear window ({type: 'spear.openRoom'}) or opens a new one at /?spear_room=<room id>.
import { useEffect } from 'react';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { useClient } from '../../hooks/useClient';

export function SpearPushOpen() {
  const mx = useClient();
  const { navigateRoom } = useRoomNavigate();

  useEffect(() => {
    const open = (roomId: unknown) => {
      if (typeof roomId === 'string' && roomId.startsWith('!') && joined(mx, roomId)) navigateRoom(roomId);
    };

    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get('spear_room');
    if (fromUrl) {
      params.delete('spear_room');
      const rest = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
      // The room list may still be loading right after startup.
      let tries = 0;
      const t = window.setInterval(() => {
        tries += 1;
        if (joined(mx, fromUrl) || tries > 20) {
          window.clearInterval(t);
          open(fromUrl);
        }
      }, 500);
    }

    const onMessage = (ev: MessageEvent) => {
      if (ev.data?.type === 'spear.openRoom') open(ev.data.roomId);
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, [mx, navigateRoom]);

  return null;
}
