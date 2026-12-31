// Spear: Soundboard page. Anyone on the server can upload clips (2 min, 5 MB max) that
// everyone can play into voice calls from the call bar. Uploaders can delete their own;
// admins (SPEAR_ADMINS) can delete any. Layout (SpearSidePage): the upload form in the dark
// left column, every sound as a square tile with a play button in the middle.
import React, { ChangeEventHandler, useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  Button,
  color,
  config,
  Icon,
  IconButton,
  Icons,
  Input,
  Spinner,
  Text,
  toRem,
} from 'folds';
import { SpearSidePage } from '../SpearSidePage';
import { SearchField, UploaderFilter } from '../SpearFilter';
import { useClient } from '../../../hooks/useClient';
import { getMxIdLocalPart } from '../../../utils/matrix';
import { nameMatches, uploadersOf } from '../../../plugins/spear/nameFilter';
import {
  deleteSound,
  getSoundBytes,
  listSounds,
  MAX_SOUND_SECONDS,
  measureAudio,
  savedSounds,
  Sound,
  SoundList,
  uploadSound,
} from '../../../plugins/spear/api';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function UploadForm({ maxBytes, onUploaded }: { maxBytes: number; onUploaded: () => void }) {
  const mx = useClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const pick: ChangeEventHandler<HTMLInputElement> = async (evt) => {
    const f = evt.target.files?.[0];
    setError(undefined);
    setFile(undefined);
    if (!f) return;
    if (f.size > maxBytes) {
      setError(
        `That file is ${(f.size / 1024 / 1024).toFixed(1)} MB; the limit is ${Math.round(
          maxBytes / 1024 / 1024
        )} MB.`
      );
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
      // Sounds no longer have emojis (the field stays in the API, empty).
      await uploadSound(mx, file, name.trim(), '');
      setFile(undefined);
      setName('');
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
    <Box direction="Column" gap="300">
      <Text size="L400">Add a sound</Text>
      {/* The real file input is hidden; the button opens it and shows the chosen file's name. */}
      <input
        ref={fileRef}
        type="file"
        accept="audio/*"
        onChange={pick}
        style={{ display: 'none' }}
      />
      <Button
        size="400"
        radii="300"
        variant="Secondary"
        fill="Soft"
        onClick={() => fileRef.current?.click()}
        disabled={busy}
        before={<Icon size="100" src={Icons.VolumeHigh} />}
        style={{ justifyContent: 'flex-start', minWidth: 0 }}
      >
        <Text size="B400" truncate>
          {file ? file.name : 'Choose a file'}
        </Text>
      </Button>
      <Input
        size="400"
        radii="300"
        variant="SurfaceVariant"
        placeholder="Name"
        aria-label="Name"
        value={name}
        maxLength={32}
        onChange={(e) => setName(e.currentTarget.value)}
      />
      <Button
        size="400"
        radii="300"
        variant="Primary"
        disabled={!file || !name.trim() || busy}
        onClick={upload}
        before={
          busy ? (
            <Spinner size="100" variant="Primary" fill="Solid" />
          ) : (
            <Icon size="100" src={Icons.Plus} />
          )
        }
      >
        <Text size="B400">Upload</Text>
      </Button>
      {error && (
        <Text size="T200" style={{ color: color.Critical.Main }}>
          {error}
        </Text>
      )}
      <Text size="T200" priority="300">
        Up to 2 minutes and {Math.round(maxBytes / 1024 / 1024)} MB (MP3, OGG or M4A).
      </Text>
    </Box>
  );
}

const noHover = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches;

/** The clip playing right now (one at a time), so starting another stops it. */
let current: { audio: HTMLAudioElement; stop: () => void } | undefined;
/** Number of the newest click: a clip that finishes loading after a newer click must not start. */
let latest = 0;

function SoundTile({
  sound,
  canDelete,
  onDeleted,
}: {
  sound: Sound;
  canDelete: boolean;
  onDeleted: () => void;
}) {
  const mx = useClient();
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const mine = useRef<HTMLAudioElement>();
  const ticketRef = useRef(0);
  // The tile shows just the name and play button; delete appears on hover or keyboard focus
  // (always on touch screens, which can't hover).
  const [hovered, setHovered] = useState(false);
  const showDelete = canDelete && (hovered || noHover);

  // Leaving the page (or the sound being deleted) stops this tile's clip, never another tile's.
  useEffect(
    () => () => {
      if (ticketRef.current === latest) latest += 1;
      if (current && current.audio === mine.current) current.stop();
    },
    []
  );

  const toggle = async () => {
    if (playing) {
      if (ticketRef.current === latest) latest += 1;
      current?.stop();
      return;
    }
    current?.stop();
    setError(undefined);
    latest += 1;
    const ticket = latest;
    ticketRef.current = ticket;
    try {
      const buf = await getSoundBytes(mx, sound.id);
      if (ticket !== latest) return;
      const url = URL.createObjectURL(new Blob([buf], { type: sound.mime }));
      const audio = new Audio(url);
      const stop = () => {
        audio.pause();
        URL.revokeObjectURL(url);
        setPlaying(false);
        if (current?.audio === audio) current = undefined;
      };
      audio.onended = stop;
      mine.current = audio;
      current = { audio, stop };
      setPlaying(true);
      await audio.play();
    } catch (e) {
      if (ticket === latest) {
        current?.stop();
        setError(errText(e));
      }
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
    // Name and uploader fill the space above; the play button sits at the bottom, so it's at the
    // same height in every tile however long the name is.
    <Box
      direction="Column"
      alignItems="Center"
      gap="200"
      style={{
        position: 'relative',
        aspectRatio: '1 / 1',
        minWidth: 0,
        padding: config.space.S300,
        borderRadius: config.radii.R400,
        background: color.SurfaceVariant.Container,
        border: `${config.borderWidth.B300} solid ${
          playing ? color.Primary.Main : color.SurfaceVariant.ContainerLine
        }`,
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={(e: React.FocusEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHovered(false);
      }}
    >
      {showDelete && (
        <IconButton
          size="300"
          radii="300"
          variant="Critical"
          fill="None"
          onClick={remove}
          disabled={busy}
          title="Delete"
          aria-label={`Delete ${sound.name}`}
          style={{ position: 'absolute', top: config.space.S100, right: config.space.S100 }}
        >
          <Icon size="100" src={Icons.Delete} />
        </IconButton>
      )}
      <Box
        grow="Yes"
        direction="Column"
        alignItems="Center"
        justifyContent="Center"
        gap="100"
        style={{ maxWidth: '100%', minHeight: 0 }}
      >
        <Text
          size="T400"
          align="Center"
          style={{
            maxWidth: '100%',
            wordBreak: 'break-word',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        >
          <b>{sound.name}</b>
        </Text>
        <Text
          size="T200"
          align="Center"
          priority={error ? undefined : '300'}
          truncate
          style={{ maxWidth: '100%', color: error ? color.Critical.Main : undefined }}
        >
          {error ?? `by ${getMxIdLocalPart(sound.uploader) ?? sound.uploader}`}
        </Text>
      </Box>
      <Button
        size="400"
        radii="Pill"
        variant="Primary"
        fill="Solid"
        onClick={toggle}
        title={playing ? 'Stop' : 'Play'}
        aria-label={`${playing ? 'Stop' : 'Play'} ${sound.name}`}
        style={{ width: toRem(44), height: toRem(44), padding: 0 }}
      >
        <Icon size="400" src={playing ? Icons.Pause : Icons.Play} filled />
      </Button>
    </Box>
  );
}

export function Soundboard() {
  const mx = useClient();
  const [data, setData] = useState<SoundList | undefined>(() => savedSounds(mx));
  const [query, setQuery] = useState('');
  const [uploader, setUploader] = useState('');
  const [error, setError] = useState<string>();

  const uploaders = uploadersOf(data?.sounds ?? []);
  const selected = uploaders.includes(uploader) ? uploader : '';
  const sounds = data?.sounds.filter(
    (s) => nameMatches(s.name, query) && (!selected || s.uploader === selected)
  );

  // Only the newest answer counts: after a delete, an older one would show the sound again.
  const request = useRef(0);
  const refresh = useCallback(async () => {
    request.current += 1;
    const ticket = request.current;
    try {
      const list = await listSounds(mx);
      if (ticket !== request.current) return;
      setData(list);
      setError(undefined);
    } catch (e) {
      if (ticket !== request.current) return;
      setError(errText(e));
    }
  }, [mx]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <SpearSidePage
      icon={Icons.VolumeHigh}
      title="Soundboard"
      side={
        <Box direction="Column" gap="500">
          <Text size="T300" priority="300">
            Short clips anyone can play in voice calls. Open them from the speaker button in the
            call bar.
          </Text>
          {data && <UploadForm maxBytes={data.max_bytes} onUploaded={refresh} />}
        </Box>
      }
    >
      <Box direction="Column" gap="400">
        {error && (
          <Text size="T300" style={{ color: color.Critical.Main }}>
            {error}
          </Text>
        )}
        {!data && !error && <Spinner />}
        {data && data.sounds.length === 0 && (
          <Text size="T300" priority="300">
            No sounds yet. Add one from the column on the left.
          </Text>
        )}
        {data && data.sounds.length > 0 && (
          <Box gap="200" wrap="Wrap" alignItems="Center">
            <Box
              grow="Yes"
              direction="Column"
              style={{ minWidth: toRem(180), maxWidth: toRem(320) }}
            >
              <SearchField label="Search sounds" value={query} onChange={setQuery} />
            </Box>
            <UploaderFilter
              uploaders={uploaders}
              me={data.me}
              value={selected}
              onChange={setUploader}
            />
          </Box>
        )}
        {data && data.sounds.length > 0 && sounds?.length === 0 && (
          <Text size="T200" priority="300">
            No sounds match.
          </Text>
        )}
        {data && sounds && sounds.length > 0 && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(auto-fill, minmax(${toRem(150)}, 1fr))`,
              gap: config.space.S300,
            }}
          >
            {sounds.map((s) => (
              <SoundTile
                key={s.id}
                sound={s}
                canDelete={data.admin || s.uploader === data.me}
                onDeleted={refresh}
              />
            ))}
          </div>
        )}
      </Box>
    </SpearSidePage>
  );
}
