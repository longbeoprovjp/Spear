import { request, enc } from '../../plugins/spear/matrix';
import { setSyncPresence } from '../../../client/sync';
type SetPresence = 'online' | 'unavailable';
// Spear: keeps your presence (the dot on your avatar) honest.
//   green  (online)       while you use Spear, and always while you're in a call
//   yellow (unavailable)  the tab is open but there's been no input for IDLE_MS
//   grey   (offline)      the tab was closed. A crashed tab turns grey on its own after the
//                         server's presence offline timeout (SPEAR_PRESENCE_OFFLINE in .env).
// Sync requests carry the same value (set_presence), so the server doesn't flip it back to
// online on the next sync.
import { useEffect, useRef } from 'react';
import { useAtomValue } from 'jotai';
import { useClient } from '../../hooks/useClient';
import { callEmbedAtom } from '../../state/callEmbed';

const IDLE_MS = 2 * 60 * 1000;
const CHECK_MS = 15 * 1000;
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

export function SpearPresence() {
  const mx = useClient();
  const inCall = !!useAtomValue(callEmbedAtom);
  const inCallRef = useRef(inCall);
  inCallRef.current = inCall;

  useEffect(() => {
    let current: SetPresence | undefined;
    let lastInput = Date.now();

    const set = (presence: SetPresence) => {
      if (current === presence) return;
      current = presence;
      setSyncPresence(presence);
      request(mx, 'PUT', '/presence/' + enc(mx.session.userId) + '/status', { presence }).catch(() => {
        current = undefined; // try again on the next input or check
      });
    };

    const onInput = () => {
      lastInput = Date.now();
      set('online');
    };
    const check = () => {
      if (inCallRef.current || Date.now() - lastInput < IDLE_MS) set('online');
      else set('unavailable');
    };
    // Closing the tab: tell the server right away. keepalive lets the request finish after the
    // page is gone (a normal call through the SDK would be cancelled).
    const onPageHide = () => {
      const userId = mx.session.userId;
      const token = mx.session.accessToken;
      if (!userId || !token) return;
      fetch(
        `${mx.session.baseUrl}/_matrix/client/v3/presence/${encodeURIComponent(userId)}/status`,
        {
          method: 'PUT',
          keepalive: true,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ presence: 'offline' }),
        }
      ).catch(() => undefined);
    };
    // Back from another tab or the bfcache: count it as activity.
    const onPageShow = () => onInput();

    INPUT_EVENTS.forEach((type) => window.addEventListener(type, onInput, { passive: true }));
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    const timer = window.setInterval(check, CHECK_MS);
    set('online');

    return () => {
      INPUT_EVENTS.forEach((type) => window.removeEventListener(type, onInput));
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.clearInterval(timer);
    };
  }, [mx]);

  // Joining a call counts as activity, so you're green straight away.
  useEffect(() => {
    if (inCall) request(mx, 'PUT', '/presence/' + enc(mx.session.userId) + '/status', { presence: 'online' }).catch(() => undefined);
  }, [mx, inCall]);

  return null;
}
