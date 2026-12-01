// Spear: keeps your presence (the dot on your avatar) honest.
//   green  (online)       while you use Spear, and always while you're in a call
//   yellow (unavailable)  the tab is open but there's been no input for IDLE_MS
//   grey   (offline)      the tab was closed. A crashed tab turns grey on its own after the
//                         server's presence offline timeout (SPEAR_PRESENCE_OFFLINE in .env).
// Sync requests carry the same value (set_presence), so the server doesn't flip it back to
// online on the next sync.
import { useEffect, useRef } from 'react';
import { useAtomValue } from 'jotai';
import { SetPresence } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { callEmbedAtom } from '../../state/callEmbed';

const IDLE_MS = 2 * 60 * 1000;
const CHECK_MS = 15 * 1000;
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

export function SpearPresence() {
  const mx = useMatrixClient();
  const inCall = !!useAtomValue(callEmbedAtom);
  const inCallRef = useRef(inCall);
  inCallRef.current = inCall;

  useEffect(() => {
    let current: SetPresence | undefined;
    let lastInput = Date.now();

    const set = (presence: SetPresence) => {
      if (current === presence) return;
      current = presence;
      mx.setSyncPresence(presence).catch(() => undefined);
      mx.setPresence({ presence }).catch(() => {
        current = undefined; // try again on the next input or check
      });
    };

    const onInput = () => {
      lastInput = Date.now();
      set(SetPresence.Online);
    };
    const check = () => {
      if (inCallRef.current || Date.now() - lastInput < IDLE_MS) set(SetPresence.Online);
      else set(SetPresence.Unavailable);
    };
    // Closing the tab: tell the server right away. keepalive lets the request finish after the
    // page is gone (a normal call through the SDK would be cancelled).
    const onPageHide = () => {
      const userId = mx.getUserId();
      const token = mx.getAccessToken();
      if (!userId || !token) return;
      fetch(
        `${mx.getHomeserverUrl()}/_matrix/client/v3/presence/${encodeURIComponent(userId)}/status`,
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
    set(SetPresence.Online);

    return () => {
      INPUT_EVENTS.forEach((type) => window.removeEventListener(type, onInput));
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.clearInterval(timer);
    };
  }, [mx]);

  // Joining a call counts as activity, so you're green straight away.
  useEffect(() => {
    if (inCall) mx.setPresence({ presence: SetPresence.Online }).catch(() => undefined);
  }, [mx, inCall]);

  return null;
}
