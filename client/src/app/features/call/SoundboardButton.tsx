// Spear: soundboard in the call control bar. Lists the server's sounds (spear-api) and plays
// the chosen one into the call through our Element Call fork.
import React, { MouseEventHandler, useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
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
  Spinner,
  Text,
  toRem,
} from 'folds';
import FocusTrap from 'focus-trap-react';
import { stopPropagation } from '../../utils/keyboard';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { CallEmbed } from '../../plugins/call';
import { listSounds, playSoundInCall, Sound, stopSoundsInCall } from '../../plugins/spear/api';
import { getSoundboardPath } from '../../pages/pathUtils';

type SoundboardButtonProps = {
  callEmbed: CallEmbed;
};
export function SoundboardButton({ callEmbed }: SoundboardButtonProps) {
  const mx = useMatrixClient();
  const navigate = useNavigate();
  const [cords, setCords] = useState<RectCords>();
  const [sounds, setSounds] = useState<Sound[]>();
  const [error, setError] = useState<string>();
  const [playing, setPlaying] = useState<string>();

  const load = useCallback(async () => {
    try {
      setSounds((await listSounds(mx)).sounds);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [mx]);

  const handleOpen: MouseEventHandler<HTMLButtonElement> = (evt) => {
    setCords(evt.currentTarget.getBoundingClientRect());
    load();
  };

  const play = async (sound: Sound) => {
    setPlaying(sound.id);
    try {
      await playSoundInCall(mx, callEmbed, sound);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPlaying(undefined);
    }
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
            <Box direction="Column" gap="200" style={{ padding: config.space.S300 }}>
              <Text size="L400">Soundboard</Text>
              {error && (
                <Text size="T200" style={{ color: 'var(--tc-critical-normal, #c33)' }}>
                  {error}
                </Text>
              )}
              {!sounds && !error && <Spinner size="200" />}
              {sounds?.length === 0 && (
                <Text size="T200" priority="300">
                  No sounds yet. Add some on the Soundboard page.
                </Text>
              )}
              {sounds && sounds.length > 0 && (
                <Scroll size="300" hideTrack style={{ maxHeight: toRem(260) }}>
                  <Box wrap="Wrap" gap="100">
                    {sounds.map((s) => (
                      <Button
                        key={s.id}
                        size="300"
                        radii="300"
                        variant="Secondary"
                        fill="Soft"
                        disabled={playing === s.id}
                        onClick={() => play(s)}
                        before={playing === s.id ? <Spinner size="50" /> : undefined}
                        title={s.name}
                        style={{ maxWidth: toRem(146) }}
                      >
                        <Text size="B300" truncate>
                          {s.emoji ? `${s.emoji} ` : ''}
                          {s.name}
                        </Text>
                      </Button>
                    ))}
                  </Box>
                </Scroll>
              )}
              {sounds && sounds.length > 0 && (
                <Button
                  size="300"
                  radii="300"
                  variant="Critical"
                  fill="Soft"
                  onClick={() => {
                    setPlaying(undefined);
                    stopSoundsInCall(callEmbed).catch((e) =>
                      setError(e instanceof Error ? e.message : String(e))
                    );
                  }}
                  title="Stops the sounds you started, for everyone in the call"
                >
                  <Text size="B300">Stop my sounds</Text>
                </Button>
              )}
              <Button
                size="300"
                radii="300"
                variant="Secondary"
                fill="None"
                onClick={() => {
                  setCords(undefined);
                  navigate(getSoundboardPath());
                }}
              >
                <Text size="B300">Manage sounds</Text>
              </Button>
            </Box>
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
        title="Soundboard"
      >
        <Icon size="400" src={Icons.VolumeHigh} />
      </IconButton>
    </PopOut>
  );
}
