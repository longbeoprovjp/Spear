import { ObjectReader } from 'neurone/lib/utils';
import { useState } from 'react';
import { useObservableValueOptionally } from './useObservableValue';
import {
  TimelineEvent as MatrixEvent,
  messages,
  onTimeline,
  displayName,
} from '../plugins/spear/matrix';
// Spear: the latest game shared by someone still in our call.
import { useEffect, useReducer } from 'react';
import { useAtomValue } from 'jotai';
import { callEmbedAtom } from '../state/callEmbed';
import { readGameInvite } from '../plugins/spear/callGame';
import { useCallJoined } from './useCallEmbed';
import { useClient } from './useClient';

const MAX_AGE = 3 * 60 * 60 * 1000;
const CLOCK_SLACK = 30 * 1000; // people's clocks and the server's differ a little

export function useCallGame() {
  const mx = useClient();
  const embed = useAtomValue(callEmbedAtom);
  const joined = useCallJoined(embed);
  const room = joined ? embed?.roomId : undefined;
  const members = useObservableValueOptionally(
    room ? mx.callSessions.getSession(room).members : undefined
  );
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [history, setHistory] = useState<{ room: string; events: MatrixEvent[] }>();
  useEffect(() => {
    if (!room) return undefined;
    let active = true;
    setHistory({ room, events: [] });
    const unsubscribe = onTimeline(mx, room, (event) => {
      setHistory((prev) => {
        const events = prev?.room === room ? prev.events : [];
        const removed =
          event.type === 'm.room.redaction'
            ? (event.content as { redacts?: string }).redacts
            : undefined;
        return {
          room,
          events: [...events.filter((e) => e.event_id !== removed), event].slice(-200),
        };
      });
    });
    messages(mx, room, 100)
      .then(({ chunk }) => {
        if (active)
          setHistory((prev) => ({ room, events: [...[...chunk].reverse(), ...(prev?.events ?? [])] }));
      })
      .catch(console.error);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [mx, room]);

  const me = mx.session.userId;
  const findGame = () => {
    if (!room || !members || history?.room !== room) return undefined;
    // When each person joined: a game from an earlier call is over, also when they're back.
    const since = new Map<string, number>();
    members.forEach((m) => {
      const at = ObjectReader.number(m.event.content, 'created_ts') ?? m.event.origin_server_ts;
      since.set(m.userId, Math.min(at, since.get(m.userId) ?? at));
    });
    const oldest = Date.now() - MAX_AGE;
    const read = (event: MatrixEvent) => {
      const sender = event.sender;
      const eventId = event.event_id;
      const ts = event.origin_server_ts;
      const joinedAt = sender && since.get(sender);
      if (!sender || !eventId || !joinedAt) return undefined;
      if (ts <= oldest || ts < joinedAt - CLOCK_SLACK) return undefined;
      const invite = readGameInvite(event);
      if (!invite) return undefined;
      const name = displayName(mx, sender) || sender;
      return {
        expires: ts + MAX_AGE,
        value: { eventId, sender, name, ...invite, mine: sender === me },
      };
    };
    const events = history.events;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const found = read(events[i]);
      if (found) return found;
    }
    return undefined;
  };

  const current = findGame();
  const expires = current?.expires;
  useEffect(() => {
    if (expires === undefined) return undefined;
    const timer = window.setTimeout(() => refresh(), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expires]);

  return current?.value;
}
