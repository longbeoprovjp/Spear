// Spear: sharing your screen from the Share screen button (features/call/SpearScreenShare.tsx) and from its
// keyboard shortcut (hooks/useKeys.ts), with the browser's own share or the desktop app's graphics-card share.
import type { CallEmbed } from '../call';

export type GpuShareState = {
  status: 'idle' | 'joining' | 'pick' | 'starting' | 'live' | 'stopping' | 'signin' | 'error';
  message?: string;
  width?: number;
  height?: number;
  fps?: number;
  mbps?: number;
};

export type Engine = 'cpu' | 'gpu';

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

export const desktop = (): SpearDesktop | undefined =>
  (window as unknown as { spearDesktop?: SpearDesktop }).spearDesktop;

export const ENGINE_KEY = 'spear.screenShareWay';
export const QUALITY_KEY: Record<Engine, string> = {
  cpu: 'spear.screenShareQuality',
  gpu: 'spear.gpuShareQuality',
};

export const read = (key: string, fallback: string): string => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};

export const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode: the choice lasts until the page closes
  }
};

export const readEngine = (hasGpu: boolean): Engine =>
  hasGpu && read(ENGINE_KEY, 'cpu') === 'gpu' ? 'gpu' : 'cpu';

export const gpuIsRunning = (state: GpuShareState): boolean =>
  !['idle', 'signin', 'error'].includes(state.status);

/** Stops whatever is sharing; when nothing is, starts the way chosen in the menu. */
export const toggleShare = async (
  callEmbed: CallEmbed,
  screenshare: boolean
): Promise<GpuShareState | undefined> => {
  const gpuShare = desktop()?.gpuShare;
  let state: GpuShareState | undefined;
  if (gpuShare) {
    try {
      state = await gpuShare.status();
    } catch {
      state = undefined;
    }
  }

  if (gpuShare && state && gpuIsRunning(state)) return gpuShare.stop();
  if (screenshare || !gpuShare || readEngine(true) === 'cpu') {
    callEmbed.control.toggleScreenshare();
    return undefined;
  }
  return gpuShare.start(callEmbed.roomId, read(QUALITY_KEY.gpu, 'best'));
};
