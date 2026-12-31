import { request, enc } from '../../plugins/spear/matrix';
import { uploadContent } from '../../plugins/spear/matrix';
// Spear: makes a GIF, an emoji, a sticker or a profile picture out of pictures or a short video.
// Opened from the GIF button (Create) and from Settings -> Emojis & Stickers. Everything happens in
// this browser (plugins/spear/mediaMaker.ts); only the result is uploaded.
import React, { PointerEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import FocusTrap from 'focus-trap-react';
import FileSaver from 'file-saver';
import {
  Box,
  Button,
  Chip,
  color,
  config,
  Dialog,
  Header,
  Icon,
  IconButton,
  Icons,
  Input,
  Overlay,
  OverlayBackdrop,
  OverlayCenter,
  Scroll,
  Text,
  toRem,
} from 'folds';
import { useClient } from '../../hooks/useClient';
import { useFilePicker } from '../../hooks/useFilePicker';
import { stopPropagation } from '../../utils/keyboard';
import { getFileNameWithoutExt } from '../../utils/mimeTypes';
import { ImageUsage } from '../../plugins/custom-emoji';
import { addToPack, packPlaces, toShortcode } from '../../plugins/spear/emojiPacks';
import {
  containedSize,
  Crop,
  makeFile,
  openSource,
  PICTURE_SECONDS,
  Source,
  squareCrop,
} from '../../plugins/spear/mediaMaker';

type Mode = 'gif' | 'emoji' | 'sticker' | 'icon';
type ModeInfo = {
  label: string;
  hint: string;
  square: boolean;
  /** Longer side of the result, in pixels. */
  size: number;
  /** Longest result, in seconds. */
  seconds: number;
  maxBytes: number;
};
const KB = 1024;
const MODES: Record<Mode, ModeInfo> = {
  gif: {
    label: 'GIF',
    hint: 'Up to 10 seconds.',
    square: false,
    size: 480,
    seconds: 10,
    maxBytes: 8 * KB * KB,
  },
  emoji: {
    label: 'Emoji',
    hint: 'Up to 4 seconds. Type :name: to use it.',
    square: true,
    size: 128,
    seconds: 4,
    maxBytes: 512 * KB,
  },
  sticker: {
    label: 'Sticker',
    hint: 'Up to 6 seconds. It goes in your stickers.',
    square: false,
    size: 320,
    seconds: 6,
    maxBytes: 2 * KB * KB,
  },
  icon: {
    label: 'Profile picture',
    hint: 'Up to 6 seconds. Everyone sees it next to your name.',
    square: true,
    size: 256,
    seconds: 6,
    maxBytes: 2 * KB * KB,
  },
};
const FPS = 15;
const PREVIEW = 260;

const wait = (ms: number) =>
  new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });

type SliderProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  text: string;
  disabled?: boolean;
  onChange: (value: number) => void;
};
function Slider({ label, value, min, max, step, text, disabled, onChange }: SliderProps) {
  return (
    <Box as="label" alignItems="Center" gap="300">
      <Text size="T200" style={{ width: toRem(48), flexShrink: 0 }}>
        {label}
      </Text>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={text}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(evt) => onChange(Number(evt.currentTarget.value))}
        style={{ appearance: 'auto', flexGrow: 1, minWidth: 0, accentColor: color.Primary.Main }}
      />
      <Text size="T200" priority="300" style={{ width: toRem(44), textAlign: 'right' }}>
        {text}
      </Text>
    </Box>
  );
}

type MediaMakerProps = {
  /** Rooms and spaces whose packs can be offered. */
  rooms: string[];
  /** Puts the result in the message being written; without it there is no message. */
  onFile?: (file: File) => void;
  /** What to start with; without it you are asked to choose. */
  files?: File[];
  requestClose: () => void;
};
export function MediaMaker({ rooms, onFile, files, requestClose }: MediaMakerProps) {
  const mx = useClient();
  const [mode, setMode] = useState<Mode>(onFile ? 'gif' : 'emoji');
  const info = MODES[mode];
  const [source, setSource] = useState<Source>();
  const [opening, setOpening] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  const [name, setName] = useState('');
  const [zoom, setZoom] = useState(1);
  const [centre, setCentre] = useState({ x: 0.5, y: 0.5 });
  const [start, setStart] = useState(0);
  const [length, setLength] = useState(3);

  const places = useMemo(() => packPlaces(mx, rooms), [mx, rooms]);
  const [placeId, setPlaceId] = useState('me');
  const place = places.find((p) => p.id === placeId) ?? places[0];

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const abort = useRef<AbortController>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
  }, []);
  useEffect(() => () => source?.close(), [source]);

  const busy = progress !== undefined;
  const trims = source !== undefined && source.duration > 0 && source.kind !== 'pictures';
  const maxLength = source ? Math.min(info.seconds, source.duration) : info.seconds;
  const whole = source ? maxLength : 0;
  const seconds = trims ? Math.min(length, maxLength) : whole;
  const from = trims && source ? Math.min(start, source.duration - seconds) : 0;
  const pictureSeconds =
    source?.kind === 'pictures' && source.duration > 0
      ? seconds / Math.round(source.duration / PICTURE_SECONDS)
      : PICTURE_SECONDS;

  const crop: Crop | undefined = useMemo(() => {
    if (!source) return undefined;
    return info.square
      ? squareCrop(source.width, source.height, zoom, centre.x, centre.y)
      : { x: 0, y: 0, width: source.width, height: source.height };
  }, [source, info.square, zoom, centre]);
  // Always this big, also when you zoom in or the picture is tiny.
  const enlarge = crop ? PREVIEW / Math.max(crop.width, crop.height) : 1;
  const view = crop && {
    width: Math.max(1, Math.round(crop.width * enlarge)),
    height: Math.max(1, Math.round(crop.height * enlarge)),
  };

  // The preview plays the chosen part over and over, drawn the same way as the result.
  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    // Drawn out of sight first: a video takes a moment per frame, and the preview would flicker.
    const next = document.createElement('canvas').getContext('2d');
    if (!source || !crop || !ctx || !next || busy) return undefined;
    next.canvas.width = ctx.canvas.width;
    next.canvas.height = ctx.canvas.height;
    let on = true;
    (async () => {
      let begun = performance.now();
      while (on) {
        const time = seconds > 0 ? (performance.now() - begun) / 1000 : 0;
        if (time > seconds) {
          begun = performance.now();
        } else {
          next.clearRect(0, 0, next.canvas.width, next.canvas.height);
          // eslint-disable-next-line no-await-in-loop
          await source.draw(next, from + time, crop, pictureSeconds);
          if (!on) return;
          ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
          ctx.drawImage(next.canvas, 0, 0);
        }
        if (seconds === 0) return;
        // eslint-disable-next-line no-await-in-loop
        await wait(1000 / FPS);
      }
    })().catch((e) => {
      if (on) setError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      on = false;
    };
  }, [source, crop, from, seconds, pictureSeconds, busy]);

  const open = async (chosen: File[]) => {
    if (chosen.length === 0) return;
    setOpening(true);
    setError(undefined);
    setDone(undefined);
    try {
      const next = await openSource(chosen);
      if (!alive.current) {
        next.close();
        return;
      }
      setSource(next);
      setStart(0);
      setLength(Math.min(3, next.duration || 3));
      setZoom(1);
      setCentre({ x: 0.5, y: 0.5 });
      setName(toShortcode(getFileNameWithoutExt(chosen[0].name)) || 'picture');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setOpening(false);
    }
  };
  const pickFiles = useFilePicker(open, true);
  useEffect(() => {
    if (files) open(files);
    // Only what it was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Makes the file, then hands it on; shows how far it is and what went wrong. */
  const make = async (then: (file: File, size: { width: number; height: number }) => unknown) => {
    if (!source || !crop) return;
    const control = new AbortController();
    abort.current = control;
    setProgress(0);
    setError(undefined);
    setDone(undefined);
    try {
      const size = containedSize(crop.width, crop.height, info.size);
      const file = await makeFile(
        source,
        {
          name: toShortcode(name) || 'picture',
          start: from,
          end: from + seconds,
          fps: source.kind === 'pictures' ? 1 / pictureSeconds : FPS,
          crop,
          ...size,
          maxBytes: info.maxBytes,
        },
        (p) => {
          if (!control.signal.aborted) setProgress(p);
        },
        control.signal
      );
      if (control.signal.aborted) return;
      await then(file, size);
    } catch (e) {
      if (!control.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setProgress(undefined);
    }
  };

  const save = () =>
    make(async (file, size) => {
      const usage = mode === 'emoji' ? ImageUsage.Emoticon : ImageUsage.Sticker;
      const got = await addToPack(mx, place, file, size, toShortcode(name) || 'picture', usage);
      if (mode === 'emoji') setDone(`Saved. Type :${got}: to use it.`);
      else if (file.type === 'image/gif')
        setDone('Saved. It is in GIF → Saved and in your stickers.');
      else setDone('Saved to your stickers.');
    });
  const setAvatar = () =>
    make(async (file) => {
      const { content_uri: url } = await uploadContent(mx, file, {
        name: file.name,
        type: file.type,
        includeFilename: false,
      });
      await request(mx, 'PUT', '/profile/' + enc(mx.session.userId) + '/avatar_url', {avatar_url: url});
      setDone('This is your profile picture now.');
    });
  const send = () =>
    make((file) => {
      onFile?.(file);
      requestClose();
    });

  // Drag the picture to choose what the square shows.
  const drag = useRef<{ x: number; y: number }>();
  const handleDrag = (evt: PointerEvent<HTMLCanvasElement>) => {
    if (!drag.current || !source || !crop || !view || busy) return;
    const perPixel = crop.width / evt.currentTarget.getBoundingClientRect().width;
    const dx = ((evt.clientX - drag.current.x) * perPixel) / source.width;
    const dy = ((evt.clientY - drag.current.y) * perPixel) / source.height;
    drag.current = { x: evt.clientX, y: evt.clientY };
    // Counted from where the square really is, or it would stick after being pushed against an edge.
    const move = (at: number, by: number, half: number) =>
      Math.min(1 - half, Math.max(half, at)) - by;
    setCentre((c) => ({
      x: move(c.x, dx, crop.width / 2 / source.width),
      y: move(c.y, dy, crop.height / 2 / source.height),
    }));
  };

  const named = mode === 'emoji' || mode === 'sticker' || mode === 'gif';
  const button = (label: string, onClick: () => void, main = true): ReactNode => (
    <Button
      size="400"
      radii="300"
      variant={main ? 'Primary' : 'Secondary'}
      fill={main ? 'Solid' : 'Soft'}
      disabled={busy}
      onClick={onClick}
    >
      <Text size="B400">{label}</Text>
    </Button>
  );

  return (
    <Overlay open backdrop={<OverlayBackdrop />}>
      <OverlayCenter>
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: requestClose,
            // A stray click outside shouldn't throw away what you were making.
            clickOutsideDeactivates: () => !source,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Dialog
            variant="Surface"
            role="dialog"
            aria-modal="true"
            aria-label="Make a GIF or emoji"
            style={{ width: toRem(420), maxWidth: '96vw', maxHeight: '94vh', display: 'flex' }}
          >
            <Box grow="Yes" direction="Column" style={{ minWidth: 0 }}>
              <Header
                style={{
                  padding: `0 ${config.space.S200} 0 ${config.space.S400}`,
                  borderBottomWidth: config.borderWidth.B300,
                }}
                variant="Surface"
                size="500"
              >
                <Box grow="Yes">
                  <Text size="H4">Make a GIF or emoji</Text>
                </Box>
                <IconButton size="300" onClick={requestClose} radii="300" aria-label="Close">
                  <Icon src={Icons.Cross} />
                </IconButton>
              </Header>
              <Scroll size="300" hideTrack visibility="Hover">
                <Box style={{ padding: config.space.S400 }} direction="Column" gap="400">
                  <Box gap="100" wrap="Wrap">
                    {(Object.keys(MODES) as Mode[]).map((m) => (
                      <Chip
                        key={m}
                        radii="Pill"
                        variant={mode === m ? 'Primary' : 'SurfaceVariant'}
                        aria-pressed={mode === m}
                        disabled={busy}
                        onClick={() => {
                          setMode(m);
                          setDone(undefined);
                        }}
                      >
                        <Text size="T200">{MODES[m].label}</Text>
                      </Chip>
                    ))}
                  </Box>

                  {source && view ? (
                    <Box direction="Column" alignItems="Center" gap="200">
                      <canvas
                        ref={canvasRef}
                        width={view.width}
                        height={view.height}
                        aria-label="Preview"
                        onPointerDown={(evt) => {
                          if (!info.square) return;
                          evt.currentTarget.setPointerCapture(evt.pointerId);
                          drag.current = { x: evt.clientX, y: evt.clientY };
                        }}
                        onPointerMove={handleDrag}
                        onPointerUp={() => {
                          drag.current = undefined;
                        }}
                        onPointerCancel={() => {
                          drag.current = undefined;
                        }}
                        style={{
                          maxWidth: '100%',
                          borderRadius: config.radii.R400,
                          backgroundColor: color.SurfaceVariant.Container,
                          cursor: info.square ? 'move' : undefined,
                          touchAction: info.square ? 'none' : undefined,
                        }}
                      />
                      {source.kind === 'pictures' && seconds > 0 && (
                        <Text size="T200" priority="300">
                          Length {seconds.toFixed(1)} s
                        </Text>
                      )}
                      <Button
                        size="300"
                        radii="300"
                        variant="Secondary"
                        fill="None"
                        disabled={busy || opening}
                        onClick={() => pickFiles('image/*,video/*')}
                      >
                        <Text size="B300">{opening ? 'Opening…' : 'Choose something else'}</Text>
                      </Button>
                    </Box>
                  ) : (
                    <Box direction="Column" gap="200">
                      {button(opening ? 'Opening…' : 'Choose pictures or a video', () =>
                        pickFiles('image/*,video/*')
                      )}
                      <Text size="T200" priority="300">
                        {info.hint} Several pictures become a moving one.
                      </Text>
                    </Box>
                  )}

                  {source && (info.square || trims) && (
                    <Box direction="Column" gap="200">
                      {info.square && (
                        <Slider
                          label="Zoom"
                          value={zoom}
                          min={1}
                          max={5}
                          step={0.05}
                          text={`${zoom.toFixed(1)}×`}
                          disabled={busy}
                          onChange={setZoom}
                        />
                      )}
                      {trims && (
                        <>
                          <Slider
                            label="Start"
                            value={from}
                            min={0}
                            max={Math.max(0, source.duration - 0.2)}
                            step={0.1}
                            text={`${from.toFixed(1)} s`}
                            disabled={busy}
                            onChange={(value) => {
                              setStart(value);
                              // Near the end there is less left to show.
                              setLength(Math.min(seconds, source.duration - value));
                            }}
                          />
                          <Slider
                            label="Length"
                            value={seconds}
                            min={Math.min(0.2, maxLength)}
                            max={maxLength}
                            step={0.1}
                            text={`${seconds.toFixed(1)} s`}
                            disabled={busy}
                            onChange={setLength}
                          />
                        </>
                      )}
                      <Text size="T200" priority="300">
                        {info.square && 'Drag the picture to move it. '}
                        {info.hint}
                      </Text>
                    </Box>
                  )}

                  {source && named && (
                    <Box direction="Column" gap="200">
                      <Input
                        size="300"
                        variant="Background"
                        aria-label="Name"
                        before={<Text size="T200">Name</Text>}
                        value={name}
                        disabled={busy}
                        onChange={(evt) => setName(evt.currentTarget.value)}
                      />
                      {places.length > 1 && (
                        <Box direction="Column" gap="100">
                          <Text size="T200">Who can use it after saving</Text>
                          <Box gap="100" wrap="Wrap" role="radiogroup">
                            {places.map((p) => (
                              <Chip
                                key={p.id}
                                role="radio"
                                aria-checked={p.id === place.id}
                                radii="Pill"
                                variant={p.id === place.id ? 'Primary' : 'SurfaceVariant'}
                                disabled={busy}
                                onClick={() => setPlaceId(p.id)}
                              >
                                <Text size="T200" truncate>
                                  {p.label}
                                </Text>
                              </Chip>
                            ))}
                          </Box>
                        </Box>
                      )}
                    </Box>
                  )}

                  {error && (
                    <Text role="alert" size="T200" style={{ color: color.Critical.Main }}>
                      {error}
                    </Text>
                  )}
                  {done && (
                    <Text role="status" size="T200" style={{ color: color.Success.Main }}>
                      {done}
                    </Text>
                  )}
                  {busy && (
                    <progress
                      aria-label="Making it"
                      value={progress}
                      max={1}
                      style={{ width: '100%', accentColor: color.Primary.Main }}
                    />
                  )}
                  {source && (
                    <Box gap="200" wrap="Wrap">
                      {onFile && mode !== 'icon' && button('Add to message', send, mode === 'gif')}
                      {named && button('Save', save, mode !== 'gif')}
                      {mode === 'icon' && button('Use as my picture', setAvatar)}
                      {button(
                        'Download',
                        () => make((file) => FileSaver.saveAs(file, file.name)),
                        false
                      )}
                    </Box>
                  )}
                </Box>
              </Scroll>
            </Box>
          </Dialog>
        </FocusTrap>
      </OverlayCenter>
    </Overlay>
  );
}
