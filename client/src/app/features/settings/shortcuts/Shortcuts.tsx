// Spear: Settings -> Keyboard Shortcuts. The keys and your changes to them live in
// plugins/spear/keybinds.ts; this page lists them as keycaps and lets you change them. The few
// that can't be changed (Enter, Esc, Tab) live in the code they belong to: if one changes there,
// change it here too. Ctrl+/ opens this page from anywhere (sidebar/SettingsTab.tsx).
import React, { Fragment, ReactNode, useCallback, useEffect, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  color,
  config,
  Icon,
  IconButton,
  Icons,
  Scroll,
  Text,
  toRem,
} from 'folds';
import { Page, PageContent, PageHeader } from '../../../components/page';
import { SequenceCard } from '../../../components/sequence-card';
import { SequenceCardStyle } from '../styles.css';
import { BreakWord } from '../../../styles/Text.css';
import { useSetting } from '../../../state/hooks/settings';
import { useKeys } from '../../../hooks/useKeys';
import {
  alsoUsedBy,
  DEFAULT_KEYS,
  isChanged,
  KEY_ACTIONS,
  KeyAction,
  keyLabels,
  pressedKey,
  refusal,
  saveKeys,
  withKey,
} from '../../../plugins/spear/keybinds';

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** "mod" is Cmd on a Mac and Ctrl elsewhere, for the keys that can't be changed. */
const MOD = IS_MAC ? '⌘' : 'Ctrl';

/** One key, drawn like a physical keycap: a raised bottom edge on the card colour. */
function Key({ children }: { children: string }) {
  return (
    <Text
      as="kbd"
      size="L400"
      style={{
        display: 'inline-block',
        minWidth: toRem(24),
        padding: `${toRem(2)} ${toRem(7)}`,
        textAlign: 'center',
        fontFamily: 'inherit',
        borderRadius: config.radii.R300,
        color: color.Surface.OnContainer,
        backgroundColor: color.Surface.Container,
        border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
        borderBottomWidth: toRem(3),
      }}
    >
      {children}
    </Text>
  );
}

/** "Ctrl+Shift+Enter" style combo: keys separated by a small plus. */
function Combo({ keys }: { keys: string[] }) {
  return (
    <Box alignItems="Center" gap="100">
      {keys.map((k, i) => (
        <Fragment key={k}>
          {i > 0 && (
            <Text as="span" size="T200" priority="300">
              +
            </Text>
          )}
          <Key>{k}</Key>
        </Fragment>
      ))}
    </Box>
  );
}

/** One that can be changed has an action; one that can't lists its keys. */
type Shortcut = { what: string; note?: string } & ({ action: KeyAction } | { keys: string[][] });
type Section = { title: string; note?: string; shortcuts: Shortcut[] };

function useSections(): Section[] {
  // Settings -> General -> "Enter for newline" swaps which key sends.
  const [enterForNewline] = useSetting('enterForNewline');
  const send = enterForNewline ? [[MOD, 'Enter']] : [['Enter'], [MOD, 'Enter']];
  const newline = enterForNewline ? [['Enter']] : [['Shift', 'Enter']];

  return [
    {
      title: 'Anywhere',
      shortcuts: [
        { action: 'shortcuts', what: 'Open or close this list' },
        { action: 'search', what: 'Search for a room or person and jump to it' },
        { action: 'markRead', what: 'Mark the open room as read' },
        { keys: [['Esc']], what: 'Close menus and pop-ups' },
        {
          keys: [['any letter']],
          what: 'Start typing in the message box',
          note: `When nothing else has focus. ${MOD}+V pastes into it the same way.`,
        },
      ],
    },
    {
      title: 'In a call',
      note: 'Keys with Ctrl, Alt or Cmd and keys like F8 work anywhere in Spear. Single letters only work after you click inside the call, so you can still type.',
      shortcuts: [
        { action: 'callMute', what: 'Mute or unmute your microphone' },
        { action: 'callDeafen', what: 'Turn the sound of the call off or on' },
        {
          action: 'callTalk',
          what: 'Push to talk',
          note: 'Hold while muted; release to mute again.',
        },
        { action: 'callVideo', what: 'Turn your camera on or off' },
        { action: 'callScreen', what: 'Share your screen or stop' },
        { action: 'callLeave', what: 'Leave the call' },
        { action: 'callHand', what: 'Raise or lower your hand', note: 'Inside the call only.' },
        { action: 'callReact1', what: 'React 👍' },
        { action: 'callReact2', what: 'React 🎉' },
        { action: 'callReact3', what: 'React 👏' },
        { action: 'callReact4', what: 'React 🐶' },
        { action: 'callReact5', what: 'React 🐱' },
      ],
    },
    {
      title: 'Message box',
      shortcuts: [
        { keys: send, what: 'Send' },
        { keys: newline, what: 'New line' },
        {
          action: 'editLast',
          what: 'Edit your last message',
          note: 'When the message box is empty.',
        },
        { keys: [['Esc']], what: 'Cancel a reply or close suggestions' },
        { keys: [['Tab']], what: 'Pick the suggested person or room' },
      ],
    },
    {
      title: 'Formatting',
      note: 'Select text first, or press before typing.',
      shortcuts: [
        { action: 'bold', what: 'Bold' },
        { action: 'italic', what: 'Italic' },
        { action: 'underline', what: 'Underline' },
        { action: 'strike', what: 'Strikethrough' },
        { action: 'spoiler', what: 'Spoiler' },
        { action: 'code', what: 'Inline code' },
        { action: 'codeBlock', what: 'Code block' },
        { action: 'quote', what: 'Quote' },
        { action: 'orderedList', what: 'Numbered list' },
        { action: 'unorderedList', what: 'Bulleted list' },
        { action: 'heading1', what: 'Large heading' },
        { action: 'heading2', what: 'Medium heading' },
        { action: 'heading3', what: 'Small heading' },
        { action: 'clearFormat', what: 'Clear formatting', note: 'Esc does this too.' },
      ],
    },
  ];
}

/** Calls back with the next key pressed; Esc gives undefined. Nothing else on the page sees it. */
const useNextKey = (waiting: boolean, onKey: (combo: string | undefined) => void) => {
  useEffect(() => {
    if (!waiting) return undefined;
    const handleKeyDown = (evt: KeyboardEvent) => {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      if (evt.key === 'Escape') {
        onKey(undefined);
        return;
      }
      const combo = pressedKey(evt);
      if (combo) onKey(combo);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [waiting, onKey]);
};

/** Like SettingTile, but on a narrow screen the keys go under the text instead of squeezing it. */
function Row({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <Box alignItems="Center" gap="200" wrap="Wrap">
      <Box grow="Yes" direction="Column" gap="100" style={{ flexBasis: toRem(140) }}>
        <Text className={BreakWord} size="T300">
          {title}
        </Text>
        {note && (
          <Text className={BreakWord} size="T200" priority="300">
            {note}
          </Text>
        )}
      </Box>
      <Box
        alignItems="Center"
        gap="200"
        wrap="Wrap"
        justifyContent="End"
        style={{ marginLeft: 'auto' }}
      >
        {children}
      </Box>
    </Box>
  );
}

type ChangeableProps = {
  action: KeyAction;
  what: string;
  note?: string;
  nameOf: (action: KeyAction) => string;
  recording: boolean;
  onRecord: (action: KeyAction | undefined) => void;
};
function Changeable({ action, what, note, nameOf, recording, onRecord }: ChangeableProps) {
  const keys = useKeys();
  const [message, setMessage] = useState<string>();

  useNextKey(
    recording,
    useCallback(
      (combo) => {
        if (combo) {
          const no = refusal(action, combo);
          if (no) {
            setMessage(`${keyLabels(combo).join('+')}: ${no}`);
            return; // still waiting for another key
          }
          const others = alsoUsedBy(keys, action, combo);
          saveKeys(withKey(keys, action, combo));
          setMessage(
            others.length > 0
              ? `${keyLabels(combo).join('+')} was "${others.map(nameOf).join('", "')}" before.`
              : undefined
          );
        } else {
          setMessage(undefined);
        }
        onRecord(undefined);
      },
      [action, keys, nameOf, onRecord]
    )
  );

  const remove = (combo: string) =>
    saveKeys({ ...keys, [action]: keys[action].filter((k) => k !== combo) });
  const reset = () => {
    // The usual keys come back here, and leave whatever they were given to meanwhile.
    saveKeys(
      DEFAULT_KEYS[action].reduce((k, combo) => withKey(k, action, combo), {
        ...keys,
        [action]: [],
      })
    );
    setMessage(undefined);
  };

  return (
    <Row
      title={what}
      note={
        message ? (
          <span role="status" style={{ color: color.Warning.Main }}>
            {message}
          </span>
        ) : (
          note
        )
      }
    >
      {keys[action].map((combo) => (
        <Box key={combo} alignItems="Center" gap="100">
          <Combo keys={keyLabels(combo)} />
          <IconButton
            size="300"
            radii="300"
            variant="SurfaceVariant"
            aria-label={`Remove ${keyLabels(combo).join('+')} from ${what}`}
            onClick={() => remove(combo)}
          >
            <Icon size="50" src={Icons.Cross} />
          </IconButton>
        </Box>
      ))}
      {keys[action].length === 0 && !recording && (
        <Text size="T200" priority="300">
          No key
        </Text>
      )}
      <Chip
        variant={recording ? 'Primary' : 'Secondary'}
        radii="300"
        aria-label={recording ? `Press a key for ${what}` : `Add a key for ${what}`}
        onClick={() => {
          setMessage(undefined);
          onRecord(recording ? undefined : action);
        }}
      >
        <Text size="T200">{recording ? 'Press a key (Esc: cancel)' : 'Add'}</Text>
      </Chip>
      {isChanged(keys, action) && (
        <Chip variant="Secondary" radii="300" aria-label={`Usual keys for ${what}`} onClick={reset}>
          <Text size="T200">Reset</Text>
        </Chip>
      )}
    </Row>
  );
}

function Fixed({ what, note, keys }: { what: string; note?: string; keys: string[][] }) {
  return (
    <Row title={what} note={note}>
      {keys.map((combo, i) => (
        <Fragment key={combo.join('+')}>
          {i > 0 && (
            <Text as="span" size="T200" priority="300">
              or
            </Text>
          )}
          <Combo keys={combo} />
        </Fragment>
      ))}
    </Row>
  );
}

type ShortcutsProps = {
  requestClose: () => void;
};
export function Shortcuts({ requestClose }: ShortcutsProps) {
  const sections = useSections();
  const keys = useKeys();
  const [recording, setRecording] = useState<KeyAction>();

  const nameOf = (action: KeyAction): string =>
    sections
      .flatMap((section) => section.shortcuts)
      .find((s) => 'action' in s && s.action === action)?.what ?? action;

  return (
    <Page>
      <PageHeader outlined={false}>
        <Box grow="Yes" gap="200">
          <Box grow="Yes" alignItems="Center" gap="200">
            <Text size="H3" truncate>
              Keyboard Shortcuts
            </Text>
          </Box>
          <Box shrink="No">
            <IconButton onClick={requestClose} variant="Surface">
              <Icon src={Icons.Cross} />
            </IconButton>
          </Box>
        </Box>
      </PageHeader>
      <Box grow="Yes">
        <Scroll hideTrack visibility="Hover">
          <PageContent>
            <Box direction="Column" gap="700">
              <Box alignItems="Center" gap="300">
                <Box grow="Yes">
                  <Text size="T300" priority="300">
                    Set your own keys with Add: press them on your keyboard, in any layout. They are
                    kept in this browser or app, not in your account. If nothing happens when you
                    press one (Ctrl+T, Ctrl+W), the browser keeps it for itself.
                  </Text>
                </Box>
                {KEY_ACTIONS.some((action) => isChanged(keys, action)) && (
                  <Box shrink="No">
                    <Button
                      size="300"
                      radii="300"
                      variant="Secondary"
                      fill="Soft"
                      onClick={() => saveKeys(DEFAULT_KEYS)}
                    >
                      <Text size="B300">Reset All</Text>
                    </Button>
                  </Box>
                )}
              </Box>
              {sections.map((section) => (
                <Box key={section.title} direction="Column" gap="100">
                  <Text size="L400">{section.title}</Text>
                  {section.note && (
                    <Text size="T200" priority="300">
                      {section.note}
                    </Text>
                  )}
                  <SequenceCard
                    className={SequenceCardStyle}
                    variant="SurfaceVariant"
                    direction="Column"
                    gap="400"
                  >
                    {section.shortcuts.map((s) =>
                      'action' in s ? (
                        <Changeable
                          key={s.what}
                          action={s.action}
                          what={s.what}
                          note={s.note}
                          nameOf={nameOf}
                          recording={recording === s.action}
                          onRecord={setRecording}
                        />
                      ) : (
                        <Fixed key={s.what} what={s.what} note={s.note} keys={s.keys} />
                      )
                    )}
                  </SequenceCard>
                </Box>
              ))}
            </Box>
          </PageContent>
        </Scroll>
      </Box>
    </Page>
  );
}
