// Spear: one Share screen button with one ▴ menu. In the Spear desktop app on Linux (desktop/shell gives the
// page window.spearDesktop.gpuShare) the menu first asks how to share:
// - This app: the browser's own screen share, in the call like any browser. Quality ids are read by
//   Element Call from localStorage each time sharing starts (element-call/src/livekit/spearScreenShare.ts).
// - Graphics card: the app runs spear-stream, which joins the call as your second device and sends the
//   screen with the graphics card's encoder. Quality ids must match desktop/shell/src/gpu-share.js; Custom is
//   set in the app's Settings.
// Browsers and the Windows app share by themselves (with the graphics card where they can): only the first
// list of qualities is shown.
import React, { MouseEventHandler, useEffect, useState } from 'react';
import FocusTrap from 'focus-trap-react';
import {
  Box,
  config,
  Icon,
  IconButton,
  Icons,
  Line,
  Menu,
  MenuItem,
  PopOut,
  RectCords,
  Spinner,
  Text,
  Tooltip,
  TooltipProvider,
  toRem,
} from 'folds';
import { CallEmbed } from '../../plugins/call';
import { stopPropagation } from '../../utils/keyboard';

type GpuShareState = {
  status: 'idle' | 'joining' | 'pick' | 'starting' | 'live' | 'stopping' | 'signin' | 'error';
  message?: string;
  width?: number;
  height?: number;
  fps?: number;
  mbps?: number;
};

type SpearDesktop = {
  /** Linux app with sound in its own share (older ones don't have it); used by Element Call. */
  shareSound?: unknown;
  gpuShare?: {
    start: (roomId: string, quality: string) => Promise<GpuShareState>;
    stop: () => Promise<GpuShareState>;
    status: () => Promise<GpuShareState>;
    onStatus: (callback: (state: GpuShareState) => void) => () => void;
  };
};

const desktop = (): SpearDesktop | undefined =>
  (window as unknown as { spearDesktop?: SpearDesktop }).spearDesktop;

type Engine = 'cpu' | 'gpu';
type Quality = { id: string; name: string; detail: string };

const ENGINE_KEY = 'spear.screenShareWay';
const QUALITY_KEY: Record<Engine, string> = {
  cpu: 'spear.screenShareQuality',
  gpu: 'spear.gpuShareQuality',
};

const QUALITIES: Record<Engine, Quality[]> = {
  cpu: [
    { id: 'uhd', name: '4K', detail: '2160p 60 fps' },
    { id: 'best', name: 'Best', detail: '1440p, up to 120 fps' },
    { id: 'sharp', name: 'Sharp', detail: '1440p 60 fps' },
    { id: 'smooth', name: 'Smooth', detail: '1080p 60 fps' },
    { id: 'light', name: 'Light', detail: '720p 30 fps' },
  ],
  gpu: [
    { id: 'uhd', name: '4K', detail: '2160p 60 fps' },
    { id: 'best', name: 'Best', detail: '1440p, up to 120 fps' },
    { id: 'sharp', name: 'Sharp', detail: '1440p 60 fps' },
    { id: 'smooth', name: 'Smooth', detail: '1080p 60 fps' },
    { id: 'light', name: 'Light', detail: '720p 30 fps' },
    { id: 'custom', name: 'Custom', detail: 'set in Settings (Ctrl+,)' },
  ],
};

const ENGINES: { id: Engine; name: string }[] = [
  { id: 'cpu', name: 'This app' },
  { id: 'gpu', name: 'Graphics card, no sound' },
];

const read = (key: string, fallback: string): string => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};

const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode: the choice lasts until the page closes
  }
};

const readEngine = (hasGpu: boolean): Engine =>
  hasGpu && read(ENGINE_KEY, 'cpu') === 'gpu' ? 'gpu' : 'cpu';

function gpuText(state: GpuShareState): string | undefined {
  switch (state.status) {
    case 'joining':
      return 'GPU share: joining the call…';
    case 'pick':
      return 'GPU share: pick what to share in the system dialog';
    case 'starting':
      return 'GPU share: starting…';
    case 'live':
      return `GPU share live · ${state.width}×${state.height} · ${state.fps} fps · ${(
        state.mbps ?? 0
      ).toFixed(1)} Mbps · click to stop`;
    case 'stopping':
      return 'GPU share: stopping…';
    case 'signin':
    case 'error':
      return state.message ?? 'GPU share failed';
    default:
      return undefined;
  }
}

function ShareMenu({ hasGpu }: { hasGpu: boolean }) {
  const [cords, setCords] = useState<RectCords>();
  const [engine, setEngine] = useState<Engine>(() => readEngine(hasGpu));
  const [quality, setQuality] = useState(() => read(QUALITY_KEY[engine], 'best'));

  const handleOpen: MouseEventHandler<HTMLButtonElement> = (evt) => {
    const e = readEngine(hasGpu);
    setEngine(e);
    setQuality(read(QUALITY_KEY[e], 'best'));
    setCords(evt.currentTarget.getBoundingClientRect());
  };
  const chooseEngine = (e: Engine) => {
    write(ENGINE_KEY, e);
    setEngine(e);
    setQuality(read(QUALITY_KEY[e], 'best'));
  };
  const chooseQuality = (id: string) => {
    write(QUALITY_KEY[engine], id);
    setQuality(id);
    setCords(undefined);
  };

  const heading = (text: string) => (
    <Text size="L400" style={{ padding: `${config.space.S100} ${config.space.S200}` }}>
      {text}
    </Text>
  );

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
          <Menu style={{ width: toRem(280) }}>
            <Box direction="Column" gap="100" style={{ padding: config.space.S200 }}>
              {hasGpu && (
                <>
                  {heading('Share with')}
                  {ENGINES.map((e) => (
                    <MenuItem
                      key={e.id}
                      size="400"
                      radii="300"
                      aria-pressed={e.id === engine}
                      onClick={() => chooseEngine(e.id)}
                      after={e.id === engine ? <Icon size="100" src={Icons.Check} /> : undefined}
                    >
                      <Text size="T300">
                        {e.id === 'cpu' && desktop()?.shareSound ? `${e.name}, with sound` : e.name}
                      </Text>
                    </MenuItem>
                  ))}
                  <Line variant="Surface" size="300" />
                </>
              )}
              {heading('Quality')}
              {QUALITIES[engine].map((q) => (
                <MenuItem
                  key={q.id}
                  size="400"
                  radii="300"
                  aria-pressed={q.id === quality}
                  onClick={() => chooseQuality(q.id)}
                  after={q.id === quality ? <Icon size="100" src={Icons.Check} /> : undefined}
                >
                  <Text size="T300">
                    {q.name} · {q.detail}
                  </Text>
                </MenuItem>
              ))}
            </Box>
          </Menu>
        </FocusTrap>
      }
    >
      <IconButton
        variant="Surface"
        fill="Soft"
        radii="400"
        size="300"
        onClick={handleOpen}
        outlined
        aria-pressed={!!cords}
        title="Screen share options"
        aria-label="Screen share options"
      >
        <Icon size="100" src={Icons.ChevronTop} />
      </IconButton>
    </PopOut>
  );
}

export function SpearScreenShare({
  callEmbed,
  screenshare,
}: {
  callEmbed: CallEmbed;
  screenshare: boolean;
}) {
  const gpuShare = desktop()?.gpuShare;
  const [gpu, setGpu] = useState<GpuShareState>({ status: 'idle' });

  useEffect(() => {
    if (!gpuShare) return undefined;
    gpuShare
      .status()
      .then(setGpu)
      .catch(() => undefined);
    return gpuShare.onStatus(setGpu);
  }, [gpuShare]);

  const gpuRunning = !['idle', 'signin', 'error'].includes(gpu.status);
  const gpuBusy = ['joining', 'pick', 'starting', 'stopping'].includes(gpu.status);
  const sharing = screenshare || gpuRunning;

  // A click stops whatever is sharing; when nothing is, it starts the chosen way.
  const toggle = () => {
    if (gpuShare && gpuRunning) {
      gpuShare
        .stop()
        .then(setGpu)
        .catch(() => undefined);
    } else if (screenshare || !gpuShare || readEngine(true) === 'cpu') {
      callEmbed.control.toggleScreenshare();
    } else {
      gpuShare
        .start(callEmbed.roomId, read(QUALITY_KEY.gpu, 'best'))
        .then(setGpu)
        .catch(() => undefined);
    }
  };

  let variant: 'Success' | 'Critical' | 'Surface' = 'Surface';
  if (screenshare || gpu.status === 'live') variant = 'Success';
  else if (gpu.status === 'error') variant = 'Critical';
  const tip = gpuText(gpu) ?? (screenshare ? 'Stop Screenshare' : 'Start Screenshare');

  return (
    <>
      <TooltipProvider
        position="Top"
        delay={500}
        tooltip={
          <Tooltip>
            <Text size="T200">{tip}</Text>
          </Tooltip>
        }
      >
        {(anchorRef) => (
          <IconButton
            ref={anchorRef}
            variant={variant}
            fill="Soft"
            radii="400"
            size="400"
            onClick={toggle}
            outlined
          >
            {gpuBusy ? (
              <Spinner variant="Secondary" size="200" />
            ) : (
              <Icon size="400" src={Icons.ScreenShare} filled={sharing} />
            )}
          </IconButton>
        )}
      </TooltipProvider>
      <ShareMenu hasGpu={!!gpuShare} />
    </>
  );
}
