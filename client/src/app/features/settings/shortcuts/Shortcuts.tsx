// Spear: Settings -> Keyboard Shortcuts. A cheat sheet of the keys that already work, drawn as
// keycaps. Nothing here sets up a shortcut: each one lives in the code it's listed with, so
// if one changes there, change it here too. Ctrl+/ (Cmd+/ on a Mac) opens this page from
// anywhere (sidebar/SettingsTab.tsx).
import React, { Fragment } from 'react';
import { Box, color, config, Icon, IconButton, Icons, Scroll, Text, toRem } from 'folds';
import { Page, PageContent, PageHeader } from '../../../components/page';
import { SequenceCard } from '../../../components/sequence-card';
import { SequenceCardStyle } from '../styles.css';
import { SettingTile } from '../../../components/setting-tile';
import { settingsAtom } from '../../../state/settings';
import { useSetting } from '../../../state/hooks/settings';

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** "mod" is Cmd on a Mac and Ctrl elsewhere, the same rule the shortcuts themselves use (is-hotkey). */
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

type Shortcut = { keys: string[][]; what: string; note?: string };
type Section = { title: string; note?: string; shortcuts: Shortcut[] };

function useSections(): Section[] {
  // Settings -> General -> "Enter for newline" swaps which key sends.
  const [enterForNewline] = useSetting(settingsAtom, 'enterForNewline');
  const send = enterForNewline ? [[MOD, 'Enter']] : [['Enter'], [MOD, 'Enter']];
  const newline = enterForNewline ? [['Enter']] : [['Shift', 'Enter']];

  return [
    {
      title: 'Anywhere',
      shortcuts: [
        { keys: [[MOD, '/']], what: 'Open or close this list' },
        { keys: [[MOD, 'K']], what: 'Search for a room or person and jump to it' },
        {
          keys: [['Esc']],
          what: 'Mark the open room as read',
          note: 'Also closes menus and pop-ups.',
        },
        {
          keys: [['any letter']],
          what: 'Start typing in the message box',
          note: `When nothing else has focus. ${MOD}+V pastes into it the same way.`,
        },
      ],
    },
    {
      title: 'Message box',
      shortcuts: [
        { keys: send, what: 'Send' },
        { keys: newline, what: 'New line' },
        {
          keys: [['↑']],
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
        { keys: [[MOD, 'B']], what: 'Bold' },
        { keys: [[MOD, 'I']], what: 'Italic' },
        { keys: [[MOD, 'U']], what: 'Underline' },
        { keys: [[MOD, 'S']], what: 'Strikethrough' },
        { keys: [[MOD, 'H']], what: 'Spoiler' },
        { keys: [[MOD, '[']], what: 'Inline code' },
        { keys: [[MOD, ';']], what: 'Code block' },
        { keys: [[MOD, "'"]], what: 'Quote' },
        { keys: [[MOD, '7']], what: 'Numbered list' },
        { keys: [[MOD, '8']], what: 'Bulleted list' },
        {
          keys: [
            [MOD, '1'],
            [MOD, '2'],
            [MOD, '3'],
          ],
          what: 'Heading, large to small',
        },
        { keys: [[MOD, 'E'], ['Esc']], what: 'Clear formatting' },
      ],
    },
    {
      title: 'In a call',
      note: 'Click inside the call first: these keys only reach it while it has focus.',
      shortcuts: [
        { keys: [['M']], what: 'Mute or unmute your microphone' },
        {
          keys: [['Space']],
          what: 'Push to talk',
          note: 'Hold while muted; release to mute again.',
        },
        { keys: [['V']], what: 'Turn your camera on or off' },
        { keys: [['H']], what: 'Raise or lower your hand' },
        { keys: [['1'], ['2'], ['3'], ['4'], ['5']], what: 'React: 👍 🎉 👏 🐶 🐱' },
      ],
    },
  ];
}

type ShortcutsProps = {
  requestClose: () => void;
};
export function Shortcuts({ requestClose }: ShortcutsProps) {
  const sections = useSections();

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
                    {section.shortcuts.map((s) => (
                      <SettingTile
                        key={s.what}
                        title={s.what}
                        description={s.note}
                        after={
                          <Box alignItems="Center" gap="200" wrap="Wrap" justifyContent="End">
                            {s.keys.map((combo, i) => (
                              <Fragment key={combo.join('+')}>
                                {i > 0 && (
                                  <Text as="span" size="T200" priority="300">
                                    or
                                  </Text>
                                )}
                                <Combo keys={combo} />
                              </Fragment>
                            ))}
                          </Box>
                        }
                      />
                    ))}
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
