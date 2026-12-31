// Spear: soundboard in the call control bar. Lists the server's sounds (spear-api) and plays
// the chosen one into the call through our Element Call fork.
import React, { MouseEventHandler, useCallback, useRef, useState } from 'react';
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
import { useClient } from '../../hooks/useClient';
import { CallEmbed } from '../../plugins/call';
import {
  listSounds,
  playSoundInCall,
  savedSounds,
  Sound,
  SoundList,
  stopSoundsInCall,
} from '../../plugins/spear/api';
import { nameMatches, uploadersOf } from '../../plugins/spear/nameFilter';
import { SearchField, UploaderFilter } from '../../pages/client/SpearFilter';
import { getSoundboardPath } from '../../pages/pathUtils';

type SoundboardButtonProps = {
  callEmbed: CallEmbed;
};
export function SoundboardButton({ callEmbed }: SoundboardButtonProps) {
  const mx = useClient();
  const navigate = useNavigate();
  const [cords, setCords] = useState<RectCords>();
  const [data, setData] = useState<SoundList>();
  const [query, setQuery] = useState('');
  const [uploader, setUploader] = useState('');
  const [error, setError] = useState<string>();
  const [playing, setPlaying] = useState<string>();

  const uploaders = uploadersOf(data?.sounds ?? []);
  const selected = uploaders.includes(uploader) ? uploader : '';
  const sounds = data?.sounds.filter(
    (s) => nameMatches(s.name, query) && (!selected || s.uploader === selected)
  );

  // Only the newest answer counts, see the Soundboard page.
  const request = useRef(0);
  const load = useCallback(async () => {
    request.current += 1;
    const ticket = request.current;
    try {
      const list = await listSounds(mx);
      if (ticket !== request.current) return;
      setData(list);
      setError(undefined);
    } catch (e) {
      if (ticket !== request.current) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [mx]);

  const handleOpen: MouseEventHandler<HTMLButtonElement> = (evt) => {
    setQuery('');
    setCords(evt.currentTarget.getBoundingClientRect());
    setData((shown) => savedSounds(mx) ?? shown);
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
              {data && data.sounds.length > 0 && (
                <SearchField label="Search sounds" value={query} onChange={setQuery} />
              )}
              <Text size="L400">Soundboard</Text>
              {data && data.sounds.length > 0 && (
                <UploaderFilter
                  uploaders={uploaders}
                  me={data.me}
                  value={selected}
                  onChange={setUploader}
                />
              )}
              {error && (
                <Text size="T200" style={{ color: 'var(--tc-critical-normal, #c33)' }}>
                  {error}
                </Text>
              )}
              {!data && !error && <Spinner size="200" />}
              {data?.sounds.length === 0 && (
                <Text size="T200" priority="300">
                  No sounds yet. Add some on the Soundboard page.
                </Text>
              )}
              {data && data.sounds.length > 0 && sounds?.length === 0 && (
                <Text size="T200" priority="300">
                  No sounds match.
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
                          {s.name}
                        </Text>
                      </Button>
                    ))}
                  </Box>
                </Scroll>
              )}
              {data && data.sounds.length > 0 && (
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
