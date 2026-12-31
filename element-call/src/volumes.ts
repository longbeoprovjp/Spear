// Spear: how loud you hear the people in a call and the soundboard. Only what you hear changes.
//
// The same file is in both forks: client/src/app/plugins/spear/volumes.ts and
// element-call/src/volumes.ts. The call runs in a frame of the same site, so it reads the same
// localStorage entry. Change one, copy it to the other. The client also keeps the volumes in your
// account (SpearVolumes.tsx), so they follow you to other devices.
//
// All volumes are whole percent: 100 is the usual loudness.

export const MAX_VOICE = 200;
export const MAX_SOUNDBOARD = 100;

export type Volumes = {
  /** Everyone's voice, 0 to 200. */
  voices: number;
  /** Soundboard sounds, 0 to 100. */
  soundboard: number;
  /** One person's voice on top of that, by user ID, 0 to 200. Only the ones that aren't 100. */
  people: Record<string, number>;
};

const percent = (value: unknown, max: number): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(0, Math.round(value)))
    : 100;

/** Saved volumes, whatever is in there: anything unreadable is 100. */
export const cleanVolumes = (saved: unknown): Volumes => {
  const from = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
  const people = from.people && typeof from.people === 'object' ? from.people : {};
  return {
    voices: percent(from.voices, MAX_VOICE),
    soundboard: percent(from.soundboard, MAX_SOUNDBOARD),
    people: Object.fromEntries(
      Object.entries(people)
        .map(([userId, value]): [string, number] => [userId, percent(value, MAX_VOICE)])
        .filter(([userId, value]) => userId.startsWith('@') && value !== 100)
        .sort(([a], [b]) => (a < b ? -1 : 1))
    ),
  };
};

export const sameVolumes = (a: Volumes, b: Volumes): boolean =>
  JSON.stringify(cleanVolumes(a)) === JSON.stringify(cleanVolumes(b));

const STORE = 'spear-volumes';

const load = (): Volumes => {
  try {
    return cleanVolumes(JSON.parse(localStorage.getItem(STORE) ?? '{}'));
  } catch {
    return cleanVolumes({});
  }
};

let current = load();
const listeners = new Set<() => void>();

export const getVolumes = (): Volumes => current;

export const subscribeVolumes = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const refresh = (): void => {
  const next = load();
  if (sameVolumes(next, current)) return;
  current = next;
  listeners.forEach((listener) => listener());
};
// Changed in another tab, or outside this frame.
window.addEventListener('storage', (evt) => {
  if (evt.key === STORE || evt.key === null) refresh();
});

export const saveVolumes = (change: Partial<Volumes>): void => {
  localStorage.setItem(STORE, JSON.stringify(cleanVolumes({ ...load(), ...change })));
  refresh();
};

export const personVolume = (volumes: Volumes, userId: string): number =>
  volumes.people[userId] ?? 100;

export const savePersonVolume = (userId: string, volume: number): void =>
  saveVolumes({ people: { ...load().people, [userId]: volume } });
