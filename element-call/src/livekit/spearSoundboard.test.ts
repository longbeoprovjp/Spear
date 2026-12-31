// SPDX-License-Identifier: AGPL-3.0-only
import { EventEmitter } from "events";
import { type Room, RoomEvent } from "livekit-client";
import { expect, it, vi } from "vitest";

import { deafened$ } from "./spearVolumes";
import { attachSoundboardRoom, detachSoundboardRoom, SPEAR_PLAY_SOUND_ACTION } from "./spearSoundboard";

const { on, reply } = vi.hoisted(() => ({ on: vi.fn(), reply: vi.fn() }));
vi.mock("../widget", () => ({
  widget: { lazyActions: { on }, api: { transport: { reply } } },
}));

it("starts despite a refused speaker and follows output changes during a clip", async () => {
  const room = Object.assign(new EventEmitter(), {
    getActiveDevice: () => "headset",
    localParticipant: { publishTrack: async () => ({}) },
  }) as unknown as Room;
  const sink = vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValue(undefined);
  const start = vi.fn();
  const gains = [{ value: 1 }, { value: 1 }];
  let next = 0;
  vi.stubGlobal("AudioContext", class {
    setSinkId = sink;
    createGain = () => ({ gain: gains[next++], connect: vi.fn() });
    createMediaStreamDestination = () => ({ stream: { getAudioTracks: () => [{}] } });
    decodeAudioData = async () => ({ duration: 1 });
    createBufferSource = () => ({ connect: vi.fn(), start });
    close = async () => {};
  });
  try {
    attachSoundboardRoom(room);
    const play = on.mock.calls.find(([action]) => action === SPEAR_PLAY_SOUND_ACTION)![1];
    play({ detail: { data: { audio: "AA==" } } });
    await vi.waitFor(() => expect(start).toHaveBeenCalled());
    room.emit(RoomEvent.ActiveDeviceChanged, "audiooutput", "speakers");
    room.emit(RoomEvent.ActiveDeviceChanged, "audiooutput", "default");
    expect(sink.mock.calls).toEqual([["headset"], ["speakers"], [""]]);

    deafened$.next(true);
    expect(gains.map((gain) => gain.value)).toEqual([0.7, 0]);
    deafened$.next(false);
    expect(gains[1].value).toBe(0.5);
  } finally {
    deafened$.next(false);
    detachSoundboardRoom(room);
    vi.unstubAllGlobals();
  }
});
