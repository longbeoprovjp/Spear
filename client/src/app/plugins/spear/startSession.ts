// Spear: which account a start at / opens. No imports with side effects, so the tests can load it.
import type { Session } from '../../../client/sessions';

export const sessionToOpen = (
  sessions: Session[],
  lastUserId: string | undefined,
  locationKey: string
): Session | undefined => {
  // The router gives only a freshly loaded page this key.
  if (locationKey !== 'default') return undefined;

  const lastSession = sessions.find((session) => session.userId === lastUserId);
  if (lastSession) return lastSession;

  return sessions.length === 1 ? sessions[0] : undefined;
};
