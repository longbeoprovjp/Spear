import { request, MatrixError, enc } from './matrix';
// Spear: extra profile features.
//   * Pronouns, stored as a custom profile field (Matrix 1.16 extended profiles, which
//     continuwuity supports), so every Spear client can show them on profile cards.
//   * Password change for the signed-in account (user-interactive auth with the current password).
import { useEffect, useState } from 'react';
import type { ClientContext as MatrixClient } from '../../../client/context';
import { useClient } from '../../hooks/useClient';

export const PRONOUNS_FIELD = 'io.spear.pronouns';
export const PRONOUNS_MAX = 24;

const fieldPath = (userId: string) =>
  `/profile/${encodeURIComponent(userId)}/${encodeURIComponent(PRONOUNS_FIELD)}`;

// userId -> pronouns ('' = none). Profiles rarely change; refetch after a few minutes.
const cache = new Map<string, { value: string; at: number }>();
const CACHE_MS = 5 * 60 * 1000;
const listeners = new Set<() => void>();

export async function fetchPronouns(mx: MatrixClient, userId: string): Promise<string> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  try {
    const res = await request<Record<string, unknown>>(mx, 'GET', fieldPath(userId));
    const v = res?.[PRONOUNS_FIELD];
    const value = typeof v === 'string' ? v.slice(0, PRONOUNS_MAX) : '';
    cache.set(userId, { value, at: Date.now() });
    return value;
  } catch (e) {
    if (e instanceof MatrixError && (e.httpStatus === 404 || e.errcode === 'M_NOT_FOUND')) {
      cache.set(userId, { value: '', at: Date.now() }); // none set
      return '';
    }
    if (hit) return hit.value; // the last one we knew
    throw e;
  }
}

export async function setMyPronouns(mx: MatrixClient, pronouns: string): Promise<void> {
  const userId = mx.session.userId;
  if (!userId) throw new Error('Not signed in');
  const value = pronouns.trim().slice(0, PRONOUNS_MAX);
  if (value) {
    await request(mx, 'PUT', fieldPath(userId), { [PRONOUNS_FIELD]: value });
  } else {
    await request(mx, 'DELETE', fieldPath(userId));
  }
  cache.set(userId, { value, at: Date.now() });
  listeners.forEach((l) => l());
}

export function useUserPronouns(userId: string): string {
  const mx = useClient();
  const [pronouns, setPronouns] = useState(() => cache.get(userId)?.value ?? '');

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetchPronouns(mx, userId)
        .then((v) => {
          if (alive) setPronouns(v);
        })
        .catch(() => undefined); // the card is fine without them
    };
    load();
    listeners.add(load);
    return () => {
      alive = false;
      listeners.delete(load);
    };
  }, [mx, userId]);

  return pronouns;
}

/** Changes the account password. Throws with a readable message on failure. */
export async function changePassword(
  mx: MatrixClient,
  currentPassword: string,
  newPassword: string,
  logoutOtherDevices: boolean
): Promise<void> {
  const userId = mx.session.userId;
  if (!userId) throw new Error('Not signed in');
  const body: Record<string, unknown> = {
    new_password: newPassword,
    logout_devices: logoutOtherDevices,
  };

  // Step 1: the server answers 401 with a session id for user-interactive auth.
  let session: string | undefined;
  try {
    await request(mx, 'POST', '/account/password', body);
    return; // no extra auth required
  } catch (e) {
    const err = e as MatrixError;
    if (err.httpStatus !== 401) throw new Error(err.data?.error ?? err.message);
    session = err.data?.session as string | undefined;
  }

  // Step 2: prove it's us with the current password.
  try {
    await request(mx, 'POST', '/account/password', {
      ...body,
      auth: {
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: userId },
        password: currentPassword,
        session,
      },
    });
  } catch (e) {
    const err = e as MatrixError;
    if (err.httpStatus === 401 || err.errcode === 'M_FORBIDDEN') {
      throw new Error('Current password is incorrect.');
    }
    throw new Error(err.data?.error ?? err.message);
  }
}

// The server used to append this flag to every new account's name (continuwuity's default
// new_user_displayname_suffix, now disabled). Remove it once per account.
const OLD_SUFFIX = '🏳️‍⚧️';
const CLEANUP_KEY = 'spear.displayname-flag-cleanup';

export async function removeServerAddedFlag(mx: MatrixClient): Promise<void> {
  const userId = mx.session.userId;
  if (!userId) return;
  const doneKey = `${CLEANUP_KEY}.${userId}`;
  try {
    if (localStorage.getItem(doneKey)) return;
  } catch {
    return;
  }
  try {
    const { displayname } = await request<{displayname?: string}>(mx, 'GET', '/profile/' + enc(userId));
    if (typeof displayname === 'string' && displayname.trimEnd().endsWith(OLD_SUFFIX)) {
      const cleaned = displayname.trimEnd().slice(0, -OLD_SUFFIX.length).trimEnd();
      if (cleaned) await request(mx, 'PUT', '/profile/' + enc(userId) + '/displayname', { displayname: cleaned });
    }
    localStorage.setItem(doneKey, '1');
  } catch {
    // try again next time
  }
}
