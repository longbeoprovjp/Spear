// Spear: Settings -> Notifications -> "Popups & sound": where in-app message popups appear,
// whether they show the message text, and which notification sound plays. Saved per device,
// like Cinny's other notification settings.
import React, { useEffect, useState } from 'react';
import { useSetAtom } from 'jotai';
import { Box, Button, Chip, color, Spinner, Switch, Text } from 'folds';
import { SequenceCard } from '../../../components/sequence-card';
import { SequenceCardStyle } from '../styles.css';
import { SettingTile } from '../../../components/setting-tile';
import { useSetting } from '../../../state/hooks/settings';
import { settingsAtom, SpearPopupPosition, SpearSound } from '../../../state/settings';
import { playSynthSound, SOUND_LABELS } from '../../../plugins/spear/notifySound';
import { spearPopupsAtom } from '../../../pages/client/SpearPopups';
import { useMatrixClient } from '../../../hooks/useMatrixClient';
import NotificationSound from '../../../../../public/sound/notification.ogg';
import {
  disablePush,
  enablePush,
  isPushAvailable,
  needsHomeScreen,
  pushEnabled,
} from '../../../plugins/spear/push';

/** Notifications while Spear is closed, for this device (phone or browser). */
function PushNotifications() {
  const mx = useMatrixClient();
  const [available, setAvailable] = useState<boolean>();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [, setDesktop] = useSetting(settingsAtom, 'showNotifications');

  useEffect(() => {
    isPushAvailable().then(setAvailable);
    pushEnabled(mx)
      .then(setOn)
      .catch(() => setOn(false));
  }, [mx]);

  const toggle = async (value: boolean) => {
    setBusy(true);
    setMessage(undefined);
    try {
      if (value) {
        await enablePush(mx);
        // The push notification replaces Cinny's own desktop notification on this device.
        setDesktop(false);
        setMessage({ ok: true, text: 'Push notifications are on for this device.' });
      } else {
        await disablePush(mx);
        setMessage({ ok: true, text: 'Push notifications are off for this device.' });
      }
      setOn(value);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column" gap="400">
      <SettingTile
        title="Push notifications"
        description={
          available === false
            ? "Not available here: this browser can't receive push, or the server hasn't set it up."
            : needsHomeScreen()
              ? 'On iPhone, add Spear to your Home Screen (Share → Add to Home Screen), open it from there and turn this on.'
              : 'Get notified on this device even when Spear is closed. In encrypted rooms the notification says who wrote where, not what.'
        }
        after={
          busy ? (
            <Spinner size="200" />
          ) : (
            <Switch value={on} onChange={toggle} disabled={available === false || available === undefined} />
          )
        }
      />
      {message && (
        <Text size="T200" style={{ color: message.ok ? color.Success.Main : color.Critical.Main }}>
          {message.text}
        </Text>
      )}
    </SequenceCard>
  );
}

const POSITIONS: [SpearPopupPosition, string][] = [
  ['top-left', 'Top left'],
  ['top-right', 'Top right'],
  ['bottom-left', 'Bottom left'],
  ['bottom-right', 'Bottom right'],
  ['off', 'Off'],
];

export function SpearPopupSettings() {
  const mx = useMatrixClient();
  const [position, setPosition] = useSetting(settingsAtom, 'spearPopupPosition');
  const [preview, setPreview] = useSetting(settingsAtom, 'spearPopupPreview');
  const [sound, setSound] = useSetting(settingsAtom, 'spearSound');
  const [soundOn] = useSetting(settingsAtom, 'isNotificationSounds');
  const setPopups = useSetAtom(spearPopupsAtom);

  const play = (s: SpearSound) => {
    if (!playSynthSound(s)) new Audio(NotificationSound).play().catch(() => undefined);
  };

  const test = () => {
    if (soundOn) play(sound);
    if (position === 'off') return;
    const me = mx.getUserId() ?? '';
    const id = `test-${Date.now()}`;
    setPopups((list) => [
      ...list,
      {
        id,
        roomId: '',
        eventId: '',
        title: 'Spear',
        senderId: me,
        senderName: 'Spear',
        avatarUrl: undefined,
        text: preview ? 'This is what a new message looks like.' : 'sent a message',
      },
    ]);
  };

  return (
    <Box direction="Column" gap="100">
      <Text size="L400">Popups & Sound</Text>
      <PushNotifications />
      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column" gap="400">
        <SettingTile
          title="Message popups"
          description="A small card in a corner of the screen when a message arrives in another chat while Spear is open. Click it to jump to the message."
        />
        <Box gap="200" wrap="Wrap">
          {POSITIONS.map(([value, label]) => (
            <Chip
              key={value}
              radii="Pill"
              variant={position === value ? 'Primary' : 'Secondary'}
              aria-pressed={position === value}
              onClick={() => setPosition(value)}
            >
              <Text size="T200">{label}</Text>
            </Chip>
          ))}
        </Box>
        <SettingTile
          title="Show message text"
          description="Turn off to show only who sent something, e.g. when others can see your screen."
          after={<Switch value={preview} onChange={setPreview} />}
        />
      </SequenceCard>
      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column" gap="400">
        <SettingTile
          title="Sound"
          description={
            soundOn
              ? 'Plays when a notification arrives. Click one to hear it.'
              : 'Notification Sound is off above; turn it on to hear these with messages.'
          }
        />
        <Box gap="200" wrap="Wrap" alignItems="Center">
          {(Object.keys(SOUND_LABELS) as SpearSound[]).map((s) => (
            <Chip
              key={s}
              radii="Pill"
              variant={sound === s ? 'Primary' : 'Secondary'}
              aria-pressed={sound === s}
              onClick={() => {
                setSound(s);
                play(s);
              }}
            >
              <Text size="T200">{SOUND_LABELS[s]}</Text>
            </Chip>
          ))}
        </Box>
        <Box>
          <Button size="300" radii="300" variant="Secondary" onClick={test}>
            <Text size="B300">Send a test notification</Text>
          </Button>
        </Box>
      </SequenceCard>
    </Box>
  );
}
