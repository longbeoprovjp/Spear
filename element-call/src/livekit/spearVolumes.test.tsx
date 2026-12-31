/*
SPDX-License-Identifier: AGPL-3.0-only
*/

import { act, render, type RenderResult } from "@testing-library/react";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { MediaDevicesContext } from "../MediaDevicesContext";
import {
  mockAudioTrack,
  mockMediaDevices,
  mockRemoteMedia,
  mockRTCMember,
  mockRtcMembership,
  type MockTracks,
} from "../utils/test";
import { cleanVolumes, getVolumes, saveVolumes } from "../volumes";
import { MemberAudioRenderer } from "../tracks/MemberAudioRenderer";

let context: {
  state: string;
  onstatechange: (() => void) | null;
  gains: { gain: { value: number } }[];
};

beforeEach(() => {
  context = { state: "running", onstatechange: null, gains: [] };
  vi.stubGlobal(
    "AudioContext",
    class {
      public constructor() {
        return Object.assign(context, {
          createGain: () => {
            const node = { gain: { value: 1 } };
            context.gains.push(node);
            return node;
          },
          createStereoPanner: () => ({ pan: { value: 0 } }),
          setSinkId: vi.fn().mockResolvedValue(undefined),
          resume: vi.fn().mockResolvedValue(undefined),
          close: vi.fn().mockResolvedValue(undefined),
        });
      }
    },
  );
});

function deafen(deafened: boolean): void {
  document.documentElement.toggleAttribute("data-spear-deafened", deafened);
  act(() => {
    document.dispatchEvent(new Event("spear-sound"));
  });
}

afterEach(() => {
  deafen(false);
  saveVolumes({ voices: 100, soundboard: 100, people: {} });
  vi.unstubAllGlobals();
});

const membership = mockRtcMembership("@alice:example.org", "AAAA");

function play(track: ReturnType<typeof mockAudioTrack>): RenderResult {
  const member = mockRTCMember(false, {
    membership,
    tracks$: new BehaviorSubject<MockTracks>([track]),
  });
  return render(
    <MediaDevicesContext.Provider value={mockMediaDevices({})}>
      <MemberAudioRenderer members={[member]} />
    </MediaDevicesContext.Provider>,
  );
}

function alice() {
  const setVolume = vi.fn();
  const track = mockAudioTrack({ setVolume });
  return {
    track,
    setVolume,
    vm: mockRemoteMedia(membership, {}, [track]),
  };
}

it("reads any saved value as whole percent within the limits", () => {
  expect(
    cleanVolumes({
      voices: 250,
      soundboard: 150,
      people: { "@a:x": -3, "@b:x": 100, "@c:x": "loud", "@d:x": 49.6, e: 5 },
    }),
  ).toEqual({
    voices: 200,
    soundboard: 100,
    people: { "@a:x": 0, "@d:x": 50 },
  });
  expect(cleanVolumes("nonsense")).toEqual(cleanVolumes({}));
});

it("never hands LiveKit a volume above 100%, and keeps the slider's value", () => {
  const { vm, setVolume } = alice();
  vm.adjustPlaybackVolume(1.7);
  expect(getVolumes().people).toEqual({});
  vm.commitPlaybackVolume();
  expect(getVolumes().people).toEqual({ "@alice:example.org": 170 });
  expect(alice().vm.playbackVolume$.value).toBe(1.7);
  expect(Math.max(...setVolume.mock.calls.map(([v]) => v))).toBe(1);
});

it("applies everyone's volume on top of a person's, and muting still wins", () => {
  const { vm, setVolume } = alice();
  saveVolumes({ voices: 50, people: { "@alice:example.org": 40 } });
  expect(setVolume).toHaveBeenLastCalledWith(0.2);
  expect(vm.playbackVolume$.value).toBe(0.4);
  vm.togglePlaybackMuted();
  saveVolumes({ voices: 200 });
  expect(setVolume).toHaveBeenLastCalledWith(0);
  expect(getVolumes().people).toEqual({ "@alice:example.org": 40 });
});

it("plays a voice at 200% through a gain node, together never louder", () => {
  const { track } = alice();
  play(track);
  expect(track.setAudioContext).toHaveBeenLastCalledWith(undefined, []);
  act(() => saveVolumes({ voices: 200 }));
  expect(track.setAudioContext).toHaveBeenLastCalledWith(context, expect.any(Array));
  const boost = vi.mocked(track.setAudioContext).mock.lastCall![1]![0] as GainNode;
  expect(boost.gain.value).toBe(2);
  expect(track.setVolume).toHaveBeenLastCalledWith(1);
  act(() => saveVolumes({ people: { "@alice:example.org": 200 } }));
  expect(boost.gain.value).toBe(2);
  act(() => saveVolumes({ voices: 50, people: {} }));
  expect(boost.gain.value).toBe(1);
  expect(track.setVolume).toHaveBeenLastCalledWith(0.5);
});

it("stays audible at 100% while the browser holds the gain node back", () => {
  context.state = "suspended";
  saveVolumes({ voices: 200 });
  const { track } = alice();
  play(track);
  expect(track.setAudioContext).toHaveBeenLastCalledWith(undefined, []);
  expect(track.setVolume).toHaveBeenLastCalledWith(1);
  act(() => {
    context.state = "running";
    context.onstatechange?.();
  });
  expect(track.setAudioContext).toHaveBeenLastCalledWith(context, expect.any(Array));
});

it("keeps someone turned down to 0 silent when their track is attached", () => {
  saveVolumes({ people: { "@alice:example.org": 0 } });
  const { track } = alice();
  const { getByTestId } = play(track);
  expect((getByTestId("audio") as HTMLAudioElement).muted).toBe(true);
  const volume = vi.mocked(track.setVolume).mock.lastCall![0];
  expect(volume).toBeGreaterThan(0); // LiveKit forgets an exact 0
  expect(volume).toBeLessThan(0.0001);
  act(() => saveVolumes({ people: { "@alice:example.org": 60 } }));
  expect((getByTestId("audio") as HTMLAudioElement).muted).toBe(false);
  expect(track.setVolume).toHaveBeenLastCalledWith(0.6);
});

it("soundboard has its own volume; screen shares are left alone", () => {
  saveVolumes({ voices: 200, soundboard: 30 });
  const clips = mockAudioTrack({ source: "unknown", trackName: "soundboard" });
  play(clips);
  expect(clips.setVolume).toHaveBeenLastCalledWith(0.3);
  expect(clips.setAudioContext).toHaveBeenLastCalledWith(undefined, []);
  const share = mockAudioTrack({ source: "screenShareAudio" });
  play(share);
  expect(share.setVolume).not.toHaveBeenCalled();
});

it("disconnects boosted playback and leaves its element muted on return", () => {
  saveVolumes({ voices: 170 });
  const { track } = alice();
  const audio = play(track).getByTestId("audio") as HTMLAudioElement;
  deafen(true);
  expect(track.detach).toHaveBeenCalledWith(audio);
  deafen(false);
  expect(track.attach).toHaveBeenCalledTimes(2);
  expect(audio.muted).toBe(true);
  const boost = vi.mocked(track.setAudioContext).mock.lastCall![1]![0] as GainNode;
  expect(boost.gain.value).toBe(1.7);
});

it("holds back late tracks even when boosted while deafened", () => {
  deafen(true);
  const { track } = alice();
  const clips = mockAudioTrack({ source: "unknown", trackName: "soundboard" });
  play(track);
  const clip = play(clips).container.querySelector("audio")!;
  act(() => saveVolumes({ voices: 180, soundboard: 40 }));
  expect(track.attach).not.toHaveBeenCalled();
  expect(clips.attach).not.toHaveBeenCalled();
  deafen(false);
  expect(track.attach).toHaveBeenCalledTimes(1);
  const boost = vi.mocked(track.setAudioContext).mock.lastCall![1]![0] as GainNode;
  expect(boost.gain.value).toBe(1.8);
  expect(clips.attach).toHaveBeenCalledWith(clip);
  expect(clip.muted).toBe(false);
  expect(clips.setVolume).toHaveBeenLastCalledWith(0.4);
});
