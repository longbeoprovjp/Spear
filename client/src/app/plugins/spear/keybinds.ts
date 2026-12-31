// Spear: which keys do what, and your own changes to that (Settings -> Keyboard Shortcuts).
//
// The same file is in both forks: client/src/app/plugins/spear/keybinds.ts and
// element-call/src/keybinds.ts. The call runs in a frame of the same site, so it reads the same
// localStorage entry. Change one, copy it to the other.
//
// A key is written like "ctrl+shift+m", "f8" or "arrowup": modifiers in this order (ctrl, alt,
// shift, meta), then what the key types on your keyboard, in lower case.

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** Cmd on a Mac, Ctrl elsewhere. */
const MOD = IS_MAC ? 'meta' : 'ctrl';
const MOD_SHIFT = IS_MAC ? 'shift+meta' : 'ctrl+shift';

export const DEFAULT_KEYS = {
  shortcuts: [`${MOD}+/`],
  search: [`${MOD}+k`],
  markRead: ['escape'],
  editLast: ['arrowup'],
  bold: [`${MOD}+b`],
  italic: [`${MOD}+i`],
  underline: [`${MOD}+u`],
  strike: [`${MOD}+s`],
  spoiler: [`${MOD}+h`],
  code: [`${MOD}+[`],
  codeBlock: [`${MOD}+;`],
  quote: [`${MOD}+'`],
  orderedList: [`${MOD}+7`],
  unorderedList: [`${MOD}+8`],
  heading1: [`${MOD}+1`],
  heading2: [`${MOD}+2`],
  heading3: [`${MOD}+3`],
  clearFormat: [`${MOD}+e`],
  callMute: ['m', `${MOD_SHIFT}+m`],
  callDeafen: [`${MOD_SHIFT}+d`],
  callTalk: ['space'],
  callVideo: ['v'],
  callScreen: [] as string[],
  callLeave: [] as string[],
  callHand: ['h'],
  callReact1: ['1'],
  callReact2: ['2'],
  callReact3: ['3'],
  callReact4: ['4'],
  callReact5: ['5'],
};
export type KeyAction = keyof typeof DEFAULT_KEYS;
export type Keys = Record<KeyAction, string[]>;
export const KEY_ACTIONS = Object.keys(DEFAULT_KEYS) as KeyAction[];

export const isCallAction = (action: KeyAction): boolean => action.startsWith('call');

/** The parts of a keyboard event used here (the browser's own and React's both have them). */
export type KeyEventLike = {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  getModifierState?: (key: 'AltGraph') => boolean;
};

const MODIFIERS = ['control', 'alt', 'altgraph', 'shift', 'meta', 'os'];
const UNKNOWN = ['dead', 'unidentified', 'process', 'compose', 'capslock', 'numlock', 'fn'];

const SIGNS: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  IntlBackslash: '<',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Space: 'space',
};
/** What a US keyboard has in this key's place: "KeyB" is b, "Digit1" is 1, "F8" is f8. */
const atPlace = (code = ''): string | undefined =>
  SIGNS[code] ?? /^(?:Key|Digit)?([A-Z0-9]|F\d{1,2})$/.exec(code)?.[1].toLowerCase();

/** The pressed key in the form above; undefined for a modifier alone or a key without a name. */
export const pressedKey = (evt: KeyEventLike): string | undefined => {
  let key = evt.key.toLowerCase();
  // An accent key (dead key) has no letter of its own, and while an input method for Vietnamese,
  // Chinese... is on, the browser may not say which key it was: go by the key's place. Plain keys
  // stay with the input method.
  const place = atPlace(evt.code);
  const held = evt.ctrlKey || evt.altKey || evt.metaKey;
  if (place && (key === 'dead' || (key === 'process' && (held || /^f\d/.test(place))))) key = place;
  if (MODIFIERS.includes(key) || UNKNOWN.includes(key)) return undefined;
  if (key === ' ') key = 'space';
  // Keyboards that type other letters (Cyrillic, Greek, or Option+letter on a Mac): go by the key's
  // place, so Ctrl+B is still Ctrl+B there.
  const letter = /^Key([A-Z])$/.exec(evt.code ?? '')?.[1];
  if (letter && key.length === 1 && key.charCodeAt(0) > 127) key = letter.toLowerCase();
  // AltGr counts as Ctrl+Alt on Windows, but it only types characters like @ or [.
  const altGr = evt.getModifierState?.('AltGraph') ?? false;
  return [
    evt.ctrlKey && !altGr && 'ctrl',
    evt.altKey && !altGr && 'alt',
    evt.shiftKey && 'shift',
    evt.metaKey && 'meta',
    key,
  ]
    .filter(Boolean)
    .join('+');
};

/** The key without its modifiers ("ctrl++" is the plus key). */
export const mainKey = (combo: string): string => {
  // From 1: the plus key alone is a key, not a separator.
  const at = combo.slice(1, -1).lastIndexOf('+');
  return at < 0 ? combo : combo.slice(at + 2);
};
const modifiersOf = (combo: string): string[] =>
  combo
    .slice(0, combo.length - mainKey(combo).length)
    .split('+')
    .filter(Boolean);

/** Safe to use while you type: it has Ctrl, Alt or Cmd, or is a key that types nothing (F1-F24, Pause...). */
export const worksWhileTyping = (combo: string): boolean =>
  modifiersOf(combo).some((m) => m !== 'shift') ||
  /^(f\d{1,2}|pause|scrolllock|insert|contextmenu|media\w+|audio\w+|launch\w+)$/.test(
    mainKey(combo)
  );

// Keys the message box can't do without.
const NEEDED = /^(enter|tab|backspace|delete|space|home|end|arrow(left|right|down))$/;

/** Why a key can't be used for an action, as a sentence for the settings page; undefined if it can. */
export const refusal = (action: KeyAction, combo: string): string | undefined => {
  const key = mainKey(combo);
  const mods = modifiersOf(combo);
  if (mods.length === 1 && mods[0] === MOD && /^([acvxyz]|enter)$/.test(key)) {
    return 'That one is needed for copying, pasting, undoing or sending.';
  }
  if (isCallAction(action) || worksWhileTyping(combo)) {
    return key === 'escape' || key === 'tab' ? 'Esc and Tab are needed to get around.' : undefined;
  }
  if (key.length === 1 || NEEDED.test(key) || (key === 'arrowup' && action !== 'editLast')) {
    return `You type with that key. Add ${IS_MAC ? 'Cmd' : 'Ctrl or Alt'}, or use a key like F8.`;
  }
  return undefined;
};

/** The other actions that would answer to this key too. */
export const alsoUsedBy = (keys: Keys, action: KeyAction, combo: string): KeyAction[] =>
  KEY_ACTIONS.filter(
    (other) =>
      other !== action &&
      keys[other].includes(combo) &&
      // A plain key in a call only counts while the call has the focus, so it can't clash with the chat's.
      (isCallAction(other) === isCallAction(action) || worksWhileTyping(combo))
  );

const NAMES: Record<string, string> = {
  ctrl: IS_MAC ? '⌃' : 'Ctrl',
  alt: IS_MAC ? '⌥' : 'Alt',
  shift: IS_MAC ? '⇧' : 'Shift',
  meta: IS_MAC ? '⌘' : 'Super',
  escape: 'Esc',
  space: 'Space',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  pageup: 'Page Up',
  pagedown: 'Page Down',
};
/** A key for people: ["Ctrl", "Shift", "M"]. */
export const keyLabels = (combo: string): string[] =>
  [...modifiersOf(combo), mainKey(combo)].map(
    (k) => NAMES[k] ?? k.charAt(0).toUpperCase() + k.slice(1)
  );

// ---------- your changes, kept in this browser ----------

const STORE = 'spear-keys';

const load = (): Keys => {
  const keys: Keys = { ...DEFAULT_KEYS };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    KEY_ACTIONS.forEach((action) => {
      const own = saved[action];
      if (Array.isArray(own) && own.every((k) => typeof k === 'string' && k)) keys[action] = own;
    });
  } catch {
    // unreadable: the usual keys
  }
  return keys;
};

let current = load();
const listeners = new Set<() => void>();

export const getKeys = (): Keys => current;

export const subscribeKeys = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const refresh = (): void => {
  current = load();
  listeners.forEach((listener) => listener());
};
// Changed in another tab, or outside this frame.
window.addEventListener('storage', (evt) => {
  if (evt.key === STORE || evt.key === null) refresh();
});

const sameKeys = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((k, i) => k === b[i]);

export const saveKeys = (keys: Keys): void => {
  // Only what differs is kept, so better defaults later still reach you.
  const own = KEY_ACTIONS.filter((action) => !sameKeys(keys[action], DEFAULT_KEYS[action]));
  if (own.length === 0) localStorage.removeItem(STORE);
  else
    localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(own.map((a) => [a, keys[a]]))));
  refresh();
};

export const isChanged = (keys: Keys, action: KeyAction): boolean =>
  !sameKeys(keys[action], DEFAULT_KEYS[action]);

/** Gives an action this key; whatever used it before lets go of it. */
export const withKey = (keys: Keys, action: KeyAction, combo: string): Keys => {
  const next = { ...keys, [action]: [...keys[action].filter((k) => k !== combo), combo] };
  alsoUsedBy(keys, action, combo).forEach((other) => {
    next[other] = keys[other].filter((k) => k !== combo);
  });
  return next;
};

export const isKeyFor = (action: KeyAction, evt: KeyEventLike): boolean => {
  const combo = pressedKey(evt);
  if (combo === undefined) return false;
  if (KEY_ACTIONS.some((a) => current[a].includes(combo))) return current[action].includes(combo);
  // Nothing uses what this key types. Where the number row types & or é (French), or [ and ' type
  // letters like ü (German, Russian), the usual shortcuts work by the key's place.
  const place = atPlace(evt.code);
  const typed = mainKey(combo);
  if (!place || typed.length !== 1 || /[a-z0-9+=-]/.test(typed) || /[a-z]/.test(place))
    return false;
  if (typed.charCodeAt(0) < 128 && !/\d/.test(place)) return false;
  if (evt.getModifierState?.('AltGraph')) return false;
  return current[action].includes(combo.slice(0, combo.length - typed.length) + place);
};

/** Whether letting go of this key ends a held combo (its main key, or one of its modifiers). */
export const endsHold = (combo: string, evt: KeyEventLike, heldCode?: string): boolean => {
  const key = evt.key === ' ' ? 'space' : evt.key.toLowerCase();
  const released = key === 'control' ? 'ctrl' : key;
  return (
    (!!heldCode && evt.code === heldCode) ||
    released === mainKey(combo) ||
    modifiersOf(combo).includes(released) ||
    mainKey(pressedKey(evt) ?? '') === mainKey(combo)
  );
};
