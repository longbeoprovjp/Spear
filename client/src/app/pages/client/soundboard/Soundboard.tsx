// Spear: Soundboard page. Anyone on the server can upload clips (2 min, 5 MB max) that
// everyone can play into voice calls from the call bar. Uploaders can delete their own;
// admins (SPEAR_ADMINS) can delete any.
import React, { ChangeEventHandler, useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, config, Icon, IconButton, Icons, Input, Scroll, Spinner, Text } from 'folds';
import {
  Page,
  PageContent,
  PageContentCenter,
  PageHero,
  PageHeroSection,
} from '../../../components/page';
import { SequenceCard } from '../../../components/sequence-card';
import { useMatrixClient } from '../../../hooks/useMatrixClient';
import { getMxIdLocalPart } from '../../../utils/matrix';
import {
  deleteSound,
  getSoundBytes,
  listSounds,
  MAX_SOUND_SECONDS,
  measureAudio,
  Sound,
  SoundList,
  uploadSound,
} from '../../../plugins/spear/api';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function UploadCard({ maxBytes, onUploaded }: { maxBytes: number; onUploaded: () => void }) {
  const mx = useMatrixClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const pick: ChangeEventHandler<HTMLInputElement> = async (evt) => {
    const f = evt.target.files?.[0];
    setError(undefined);
    setFile(undefined);
    if (!f) return;
    if (f.size > maxBytes) {
      setError(`That file is ${(f.size / 1024 / 1024).toFixed(1)} MB; the limit is ${Math.round(maxBytes / 1024 / 1024)} MB.`);
      return;
    }
    try {
      const seconds = await measureAudio(f);
      if (seconds > MAX_SOUND_SECONDS + 0.5) {
        setError(`That clip is ${seconds.toFixed(1)} s long; the limit is ${MAX_SOUND_SECONDS} s.`);
        return;
      }
    } catch {
      setError("Couldn't read that file as audio. Try an mp3, ogg, wav or m4a.");
      return;
    }
    setFile(f);
    if (!name) setName(f.name.replace(/\.[^.]+$/, '').slice(0, 32));
  };

  const upload = async () => {
    if (!file || !name.trim()) return;
    setBusy(true);
    try {
      await uploadSound(mx, file, name.trim(), emoji.trim());
      setFile(undefined);
      setName('');
      setEmoji('');
      if (fileRef.current) fileRef.current.value = '';
      setError(undefined);
      onUploaded();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SequenceCard variant="SurfaceVariant" direction="Column" gap="300" style={{ padding: config.space.S400 }}>
      <Text size="H5">Add a sound</Text>
      <input ref={fileRef} type="file" accept="audio/*" onChange={pick} />
      <Box gap="200">
        <Box shrink="No" style={{ width: '5rem' }}>
          <Input
            size="300"
            variant="Background"
            placeholder="😂"
            value={emoji}
            maxLength={8}
            onChange={(e) => setEmoji(e.currentTarget.value)}
          />
        </Box>
        <Box grow="Yes">
          <Input
            size="300"
            variant="Background"
            placeholder="Name"
            value={name}
            maxLength={32}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Box>
        <Button
          size="300"
          radii="300"
          variant="Primary"
          disabled={!file || !name.trim() || busy}
          onClick={upload}
          before={busy ? <Spinner size="50" /> : <Icon size="100" src={Icons.Plus} />}
        >
          <Text size="B300">Upload</Text>
        </Button>
      </Box>
      {error && (
        <Text size="T200" style={{ color: 'var(--tc-critical-normal, #c33)' }}>
          {error}
        </Text>
      )}
      <Text size="T200" priority="300">
        Up to 2 minutes and {Math.round(maxBytes / 1024 / 1024)} MB (MP3, OGG or M4A; WAV files are too big for
        long clips). Everyone on the server can play it in calls.
      </Text>
    </SequenceCard>
  );
}

function SoundRow({
  sound,
  canDelete,
  onDeleted,
}: {
  sound: Sound;
  canDelete: boolean;
  onDeleted: () => void;
}) {
  const mx = useMatrixClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const preview = async () => {
    try {
      const buf = await getSoundBytes(mx, sound.id);
      const url = URL.createObjectURL(new Blob([buf], { type: sound.mime }));
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (e) {
      setError(errText(e));
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete "${sound.name}"?`)) return;
    setBusy(true);
    try {
      await deleteSound(mx, sound.id);
      onDeleted();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  return (
    <Box alignItems="Center" gap="300" style={{ padding: `${config.space.S200} 0` }}>
      <IconButton size="300" radii="300" variant="Secondary" fill="Soft" onClick={preview} title="Preview">
        <Icon size="100" src={Icons.Play} filled />
      </IconButton>
      <Box grow="Yes" direction="Column">
        <Text size="T300" truncate>
          {sound.emoji ? `${sound.emoji} ` : ''}
          {sound.name}
        </Text>
        <Text size="T200" priority="300" truncate>
          by {getMxIdLocalPart(sound.uploader) ?? sound.uploader} · {Math.ceil(sound.size / 1024)} KB
          {error ? ` · ${error}` : ''}
        </Text>
      </Box>
      {canDelete && (
        <IconButton size="300" radii="300" variant="Critical" fill="None" onClick={remove} disabled={busy} title="Delete">
          <Icon size="100" src={Icons.Delete} />
        </IconButton>
      )}
    </Box>
  );
}

export function Soundboard() {
  const mx = useMatrixClient();
  const [data, setData] = useState<SoundList>();
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      setData(await listSounds(mx));
      setError(undefined);
    } catch (e) {
      setError(errText(e));
    }
  }, [mx]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <Page>
      <Box grow="Yes">
        <Scroll hideTrack visibility="Hover">
          <PageContent>
            <PageContentCenter>
              <PageHeroSection>
                <Box direction="Column" gap="700">
                  <PageHero
                    icon={<Icon size="600" src={Icons.VolumeHigh} />}
                    title="Soundboard"
                    subTitle="Short clips anyone can play in voice calls. Open them from the speaker button in the call bar."
                  />
                  <Box direction="Column" gap="300">
                    {error && (
                      <Text size="T300" style={{ color: 'var(--tc-critical-normal, #c33)' }}>
                        {error}
                      </Text>
                    )}
                    {data && <UploadCard maxBytes={data.max_bytes} onUploaded={refresh} />}
                    {!data && !error && <Spinner />}
                    {data && (
                      <SequenceCard
                        variant="SurfaceVariant"
                        direction="Column"
                        style={{ padding: `${config.space.S200} ${config.space.S400}` }}
                      >
                        {data.sounds.length === 0 ? (
                          <Text size="T300" priority="300" style={{ padding: `${config.space.S200} 0` }}>
                            No sounds yet.
                          </Text>
                        ) : (
                          data.sounds.map((s) => (
                            <SoundRow
                              key={s.id}
                              sound={s}
                              canDelete={data.admin || s.uploader === data.me}
                              onDeleted={refresh}
                            />
                          ))
                        )}
                      </SequenceCard>
                    )}
                  </Box>
                </Box>
              </PageHeroSection>
            </PageContentCenter>
          </PageContent>
        </Scroll>
      </Box>
    </Page>
  );
}
