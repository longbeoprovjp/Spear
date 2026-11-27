// Spear: notification sounds made in the browser with the Web Audio API, so they're our own
// (not recordings from other apps) and need no audio files. 'classic' is Cinny's original sound.
import type { SpearSound } from '../../state/settings';

let ctx: AudioContext | undefined;
const audio = () => {
  ctx = ctx ?? new AudioContext();
  // Browsers start audio suspended until the page has been clicked once.
  if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
  return ctx;
};

/** One soft note: quick attack, exponential fade. */
function note(ac: AudioContext, out: AudioNode, freq: number, start: number, length: number, type: OscillatorType) {
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(1, start + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(out);
  osc.start(start);
  osc.stop(start + length + 0.02);
}

/** Glass chime: a quick rising G-C-E arpeggio. */
function chime(ac: AudioContext, out: AudioNode) {
  const t = ac.currentTime + 0.01;
  [784, 1047, 1319].forEach((f, i) => {
    note(ac, out, f, t + i * 0.07, 0.45, 'triangle');
    note(ac, out, f * 2, t + i * 0.07, 0.18, 'sine'); // a little sparkle on top
  });
}

/** Bubble pop: a short downward sweep. */
function pop(ac: AudioContext, out: AudioNode) {
  const t = ac.currentTime + 0.01;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(1100, t);
  osc.frequency.exponentialRampToValueAtTime(260, t + 0.11);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(1, t + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  osc.connect(gain).connect(out);
  osc.start(t);
  osc.stop(t + 0.2);
}

export const SOUND_LABELS: Record<SpearSound, string> = {
  chime: 'Glass chime',
  pop: 'Bubble pop',
  classic: 'Cinny classic',
};

/** Plays a synthesized sound. Returns false for 'classic' (the caller plays Cinny's file). */
export function playSynthSound(sound: SpearSound, volume = 0.2): boolean {
  if (sound === 'classic') return false;
  try {
    const ac = audio();
    const master = ac.createGain();
    master.gain.value = volume;
    master.connect(ac.destination);
    if (sound === 'pop') pop(ac, master);
    else chime(ac, master);
  } catch {
    // no audio available
  }
  return true;
}
