/*
Spear: how loud each person's voice and the soundboard play for you, from the volumes you saved
(src/volumes.ts). An <audio> element can't go above 100%, so MemberAudioRenderer sends louder
voices through a gain node.

SPDX-License-Identifier: AGPL-3.0-only
*/

import { type AudioMediaTrack } from "@element-hq/matrixrtc-sdk";
import { BehaviorSubject, distinctUntilChanged, map } from "rxjs";

import { type Behavior } from "../state/Behavior";
import { type SavedVolume } from "../state/VolumeControls";
import {
  getVolumes,
  MAX_VOICE,
  personVolume,
  savePersonVolume,
  subscribeVolumes,
  type Volumes,
} from "../volumes";

export const SOUNDBOARD_TRACK = "soundboard";
/** The loudest a voice can get, as a multiplier. */
export const MAX_VOICE_LEVEL = MAX_VOICE / 100;

const isDeafened = (): boolean =>
  document.documentElement.hasAttribute("data-spear-deafened");
export const deafened$ = new BehaviorSubject(isDeafened());
document.addEventListener("spear-sound", () => deafened$.next(isDeafened()));

const volumes$ = new BehaviorSubject<Volumes>(getVolumes());
subscribeVolumes(() => volumes$.next(getVolumes()));

function follow(pick: (volumes: Volumes) => number): Behavior<number> {
  const level$ = new BehaviorSubject(pick(volumes$.value) / 100);
  volumes$
    .pipe(
      map((volumes) => pick(volumes) / 100),
      distinctUntilChanged(),
    )
    .subscribe(level$);
  return level$;
}

/** Everyone's voice, 0 to 2. */
export const voicesLevel$ = follow((volumes) => volumes.voices);
/** Soundboard clips, 0 to 1. */
export const soundboardLevel$ = follow((volumes) => volumes.soundboard);

/** The volume kept for one person, for the slider on their tile. */
export function savedPersonVolume(userId: string): SavedVolume {
  return {
    value$: volumes$.pipe(
      map((volumes) => personVolume(volumes, userId) / 100),
      distinctUntilChanged(),
    ),
    save: (volume) => savePersonVolume(userId, volume * 100),
  };
}

const voiceLevels = new WeakMap<AudioMediaTrack, BehaviorSubject<number>>();

function voiceLevel$(track: AudioMediaTrack): BehaviorSubject<number> {
  let level$ = voiceLevels.get(track);
  if (!level$) {
    level$ = new BehaviorSubject(1);
    voiceLevels.set(track, level$);
  }
  return level$;
}

/** Sets how loud a person's voice plays, 0 to 2 (louder is cut to 2). */
export function setVoiceLevel(track: AudioMediaTrack, level: number): void {
  voiceLevel$(track).next(Math.min(level, MAX_VOICE_LEVEL));
}

const untouched$ = new BehaviorSubject<number | null>(null);

/** How loud this track should play; null for tracks that aren't ours to set (screen shares). */
export function trackLevel$(track: AudioMediaTrack): Behavior<number | null> {
  if (track.source === "microphone") return voiceLevel$(track);
  if (track.trackName === SOUNDBOARD_TRACK) return soundboardLevel$;
  return untouched$;
}

/** iPhones and iPads ignore the volume of an <audio> element: any change there needs a gain node. */
export const elementVolumeWorks = ((): boolean => {
  const audio = document.createElement("audio");
  audio.volume = 0.5;
  return audio.volume === 0.5;
})();
