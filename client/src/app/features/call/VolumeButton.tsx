// Spear: volume controls for voices and the soundboard in the call control bar.
import React, { MouseEventHandler, useState, useSyncExternalStore } from 'react';
import {
  Box,
  Button,
  config,
  Icon,
  IconButton,
  Icons,
  Menu,
  PopOut,
  RectCords,
  Scroll,
  Text,
  toRem,
} from 'folds';
import FocusTrap from 'focus-trap-react';
import { stopPropagation } from '../../utils/keyboard';
import { useRoomMembers } from '../../hooks/useRoomMembers';
import { getMxIdLocalPart } from '../../utils/matrix';
import { useClient } from '../../hooks/useClient';
import { oneCallMemberPerPerson, useCallMembers, useCallSession } from '../../hooks/useCall';
import { CallEmbed } from '../../plugins/call';
import {
  getVolumes,
  MAX_SOUNDBOARD,
  MAX_VOICE,
  personVolume,
  savePersonVolume,
  saveVolumes,
  subscribeVolumes,
} from '../../plugins/spear/volumes';

type VolumeSliderProps = {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
};
function VolumeSlider({ label, value, max, onChange }: VolumeSliderProps) {
  return (
    <Box direction="Column" gap="100">
      <Box alignItems="Center" justifyContent="SpaceBetween" gap="200">
        <Text size="T300" truncate>
          {label}
        </Text>
        <Text size="T200" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {`${value}%`}
        </Text>
      </Box>
      <input
        type="range"
        min={0}
        max={max}
        step={5}
        value={value}
        aria-label={label}
        aria-valuetext={`${value}%`}
        // index.css takes the bar away from every input; without it there is only a dot.
        style={{ width: '100%', margin: 0, appearance: 'auto', accentColor: 'currentColor' }}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
        onDoubleClick={() => onChange(100)}
      />
    </Box>
  );
}

function VolumeContent({ callEmbed }: { callEmbed: CallEmbed }) {
  const ct = useClient();
  const volumes = useSyncExternalStore(subscribeVolumes, getVolumes);
  const members = useCallMembers(useCallSession(callEmbed.roomId));
  const people = oneCallMemberPerPerson(members)
    .map((membership) => membership.userId)
    .filter((userId): userId is string => !!userId && userId !== ct.session.userId);
  const membersAPI = useRoomMembers(callEmbed.roomId, people);
  // Volumes of people who aren't here stay.
  const others = Object.fromEntries(
    Object.entries(volumes.people).filter(([userId]) => !people.includes(userId))
  );

  return (
    <Box direction="Column" gap="300" style={{ padding: config.space.S300 }}>
      <Text size="L400">Volume</Text>
      <Text size="T200" priority="300">
        Only changes what you hear.
      </Text>
      <VolumeSlider
        label="Everyone's voice"
        value={volumes.voices}
        max={MAX_VOICE}
        onChange={(value) => saveVolumes({ voices: value })}
      />
      <VolumeSlider
        label="Soundboard"
        value={volumes.soundboard}
        max={MAX_SOUNDBOARD}
        onChange={(value) => saveVolumes({ soundboard: value })}
      />
      {people.length > 0 && (
        <>
          <Text size="L400">People in this call</Text>
          <Scroll size="300" hideTrack style={{ maxHeight: toRem(220) }}>
            <Box direction="Column" gap="300">
              {people.map((userId) => (
                <VolumeSlider
                  key={userId}
                  label={
                    membersAPI.getName(userId) ??
                    getMxIdLocalPart(userId) ??
                    userId
                  }
                  value={personVolume(volumes, userId)}
                  max={MAX_VOICE}
                  onChange={(value) => savePersonVolume(userId, value)}
                />
              ))}
            </Box>
          </Scroll>
        </>
      )}
      <Button
        size="300"
        radii="300"
        variant="Secondary"
        fill="None"
        disabled={
          volumes.voices === 100 &&
          volumes.soundboard === 100 &&
          Object.keys(others).length === Object.keys(volumes.people).length
        }
        onClick={() => saveVolumes({ voices: 100, soundboard: 100, people: others })}
      >
        <Text size="B300">Reset to 100%</Text>
      </Button>
    </Box>
  );
}

export function VolumeButton({ callEmbed }: { callEmbed: CallEmbed }) {
  const [cords, setCords] = useState<RectCords>();

  const handleOpen: MouseEventHandler<HTMLButtonElement> = (evt) => {
    setCords(evt.currentTarget.getBoundingClientRect());
  };

  return (
    <PopOut
      anchor={cords}
      position="Top"
      align="Center"
      content={
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: () => setCords(undefined),
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Menu style={{ width: toRem(320) }}>
            <VolumeContent callEmbed={callEmbed} />
          </Menu>
        </FocusTrap>
      }
    >
      <IconButton
        variant="Surface"
        fill="Soft"
        radii="400"
        size="400"
        onClick={handleOpen}
        outlined
        aria-pressed={!!cords}
        title="Volume"
        aria-label="Volume"
      >
        <Icon size="400" src={Icons.Filter} />
      </IconButton>
    </PopOut>
  );
}
