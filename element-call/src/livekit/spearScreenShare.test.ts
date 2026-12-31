/*
SPDX-License-Identifier: AGPL-3.0-only
*/

import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  Reflect.deleteProperty(window.parent, "spearDesktop");
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function setup() {
  const sound = {
    start: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
  };
  function makeShare() {
    const video = Object.assign(new EventTarget(), {
      readyState: "live",
      stop: vi.fn(() => {
        video.readyState = "ended";
      }),
    });
    const audio = { stop: vi.fn() };
    const stream = {
      getVideoTracks: () => [video],
      getAudioTracks: () => [],
      addTrack: vi.fn(),
    };
    return { video, audio, stream };
  }
  const first = makeShare();
  const next = makeShare();
  const { video, audio, stream } = first;
  const shares = [first, next];
  const tracks = [audio, next.audio];
  const inputs = [
    { kind: "audioinput", label: "vencord-screen-share", deviceId: "share" },
  ];
  const devices = {
    getDisplayMedia: async () => shares.shift()!.stream,
    enumerateDevices: vi.fn(async () => inputs),
    getUserMedia: vi.fn(async () => ({
      getAudioTracks: () => [tracks.shift()!],
    })),
  };
  Object.assign(window.parent, { spearDesktop: { shareSound: sound } });
  vi.stubGlobal("navigator", { mediaDevices: devices });
  await import("./spearScreenShare");
  const capture = () => navigator.mediaDevices.getDisplayMedia({ audio: true });
  return { capture, sound, video, audio, stream, devices, inputs, next };
}

it("keeps the video share if the desktop audio bridge rejects", async () => {
  const { capture, sound, stream, devices } = await setup();
  sound.start.mockRejectedValueOnce(new Error("IPC unavailable"));
  await expect(capture()).resolves.toBe(stream);
  expect(sound.start).toHaveBeenCalledOnce();
  expect(devices.getUserMedia).not.toHaveBeenCalled();
});

it("skips microphone capture if the share stops during device discovery", async () => {
  const { capture, sound, video, devices, inputs } = await setup();
  devices.enumerateDevices.mockImplementationOnce(async () => {
    video.stop();
    return inputs;
  });
  await capture();
  expect(devices.getUserMedia).not.toHaveBeenCalled();
  expect(sound.stop).toHaveBeenCalledOnce();
});

it("releases a microphone that arrives after the share ends", async () => {
  const { capture, sound, video, audio, devices, stream } = await setup();
  devices.getUserMedia.mockImplementationOnce(async () => {
    video.dispatchEvent(new Event("ended"));
    return { getAudioTracks: () => [audio] };
  });
  await capture();
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(stream.addTrack).not.toHaveBeenCalled();
  expect(sound.stop).toHaveBeenCalledOnce();
});

it("adds sound and releases it once when video stops", async () => {
  const { capture, sound, video, audio, stream } = await setup();
  await capture();
  expect(stream.addTrack).toHaveBeenCalledWith(audio);
  video.stop();
  video.dispatchEvent(new Event("ended"));
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(sound.stop).toHaveBeenCalledOnce();
});

it("unlinks sound if video ended while the bridge was starting", async () => {
  const { capture, sound, video, devices } = await setup();
  sound.start.mockImplementationOnce(async () => {
    video.stop();
    return true;
  });
  await capture();
  expect(devices.enumerateDevices).not.toHaveBeenCalled();
  expect(sound.stop).toHaveBeenCalledOnce();
});

it("does not unlink the replacement while its audio start is pending", async () => {
  const { capture, sound, video, next } = await setup();
  await capture();
  sound.start.mockImplementationOnce(async () => {
    video.stop();
    return true;
  });
  await capture();
  expect(sound.stop).not.toHaveBeenCalled();
  expect(next.stream.addTrack).toHaveBeenCalledWith(next.audio);
  next.video.stop();
  expect(sound.stop).toHaveBeenCalledOnce();
});

it("keeps the previous owner when replacement audio is declined", async () => {
  const { capture, sound, video } = await setup();
  await capture();
  sound.start.mockResolvedValueOnce(false);
  await capture();
  expect(sound.stop).not.toHaveBeenCalled();
  video.stop();
  expect(sound.stop).toHaveBeenCalledOnce();
});

it("unlinks if the previous share ends and the pending start fails", async () => {
  const { capture, sound, video } = await setup();
  await capture();
  sound.start.mockImplementationOnce(async () => {
    video.stop();
    throw new Error("IPC unavailable");
  });
  await capture();
  expect(sound.stop).toHaveBeenCalledOnce();
});
