// SPDX-License-Identifier: AGPL-3.0-only
import { type Room } from "livekit-client";
import { logger } from "matrix-js-sdk/lib/logger";
import { afterEach, expect, it, vi } from "vitest";

import { buildLiveKitOptions } from "../../sdk/src/media-backend/livekit/livekitOptions";
import { Publisher } from "../../sdk/src/media-backend/livekit/Publisher";
import { LivekitConnectionFactory } from "../../sdk/src/media-backend/livekit/ConnectionFactory";
import { chooseAuthFlow } from "../../sdk/src/media-backend/livekit/auth";
import { exampleTransport } from "../../sdk/src/media-backend/livekit/test";
import { constant } from "../../sdk/src/reactive/Behavior";
import { ownMemberMock, testScope } from "../../sdk/src/utils/test";
import { configureSpearCall } from "./spearCall";
import { SCREEN_SHARE_QUALITY_KEY } from "./spearScreenShare";
import { attachSoundboardRoom, detachSoundboardRoom } from "./spearSoundboard";
import { attachNoiseFilter, detachNoiseFilter } from "./spearNoiseFilter";
import { attachStreamWatcher, detachStreamWatcher } from "./spearStreamStats";
import { onlyWatchedStreams } from "./spearWatchStreams";

vi.mock("./spearSoundboard", () => ({
  attachSoundboardRoom: vi.fn(),
  detachSoundboardRoom: vi.fn(),
}));
vi.mock("./spearNoiseFilter", () => ({
  attachNoiseFilter: vi.fn(),
  detachNoiseFilter: vi.fn(),
}));
vi.mock("./spearStreamStats", () => ({
  attachStreamWatcher: vi.fn(),
  detachStreamWatcher: vi.fn(),
}));
vi.mock("./spearWatchStreams", () => ({ onlyWatchedStreams: vi.fn() }));

const originalUrl = window.location.href;
afterEach(() => {
  localStorage.removeItem(SCREEN_SHARE_QUALITY_KEY);
  history.replaceState(null, "", originalUrl);
});

it("only adapts video to visible tiles in Watch Together", () => {
  history.replaceState(null, "", "/?spearWatch=false");
  configureSpearCall();
  expect(buildLiveKitOptions()).toMatchObject({
    adaptiveStream: false,
    dynacast: false,
  });
  history.replaceState(null, "", "/#room?spearWatch=true");
  configureSpearCall();
  expect(buildLiveKitOptions()).toMatchObject({
    adaptiveStream: { pixelDensity: "screen" },
    dynacast: true,
  });
});

it("follows publisher lifetime and reads quality again for each share", async () => {
  configureSpearCall();
  const setScreenShareEnabled = vi.fn().mockResolvedValue(undefined);
  const room = {
    options: { e2ee: {} },
    setE2EEEnabled: vi.fn().mockResolvedValue(undefined),
    localParticipant: {
      on: vi.fn(),
      off: vi.fn(),
      trackPublications: new Map(),
      setScreenShareEnabled,
    },
  } as unknown as Room;
  const publisher = new Publisher(room, new Map(), logger);
  expect(room.setE2EEEnabled).toHaveBeenCalledWith(true);
  for (const attach of [attachSoundboardRoom, attachNoiseFilter, attachStreamWatcher])
    expect(attach).toHaveBeenCalledWith(room);

  for (const [quality, height, fps] of [
    ["best", 1440, 120],
    ["light", 720, 30],
  ] as const) {
    localStorage.setItem(SCREEN_SHARE_QUALITY_KEY, quality);
    await publisher.publish({ source: "screenShare" });
    expect(setScreenShareEnabled).toHaveBeenLastCalledWith(
      true,
      expect.objectContaining({
        systemAudio: "include",
        resolution: expect.objectContaining({ height, frameRate: fps }),
      }),
      expect.objectContaining({
        videoCodec: "h264",
        screenShareEncoding: expect.objectContaining({ maxFramerate: fps }),
      }),
    );
    await publisher.unpublish("screenShare");
  }
  await publisher.destroy();
  for (const detach of [detachSoundboardRoom, detachNoiseFilter, detachStreamWatcher])
    expect(detach).toHaveBeenCalledWith(room);
});

it("leaves streams to be chosen in every room, also ones we only listen to", () => {
  configureSpearCall();
  const factory = new LivekitConnectionFactory(
    { getOpenIdToken: vi.fn(), getLivekitToken: vi.fn() },
    () => {},
    "!room:example.org",
    "m.call#ROOM",
    [],
    constant(undefined),
    undefined,
    undefined,
  );
  const { livekitRoom } = factory.createConnection(
    testScope(),
    "subscriber",
    exampleTransport,
    "example.org",
    chooseAuthFlow(exampleTransport, true),
    ownMemberMock,
    logger,
  );
  expect(onlyWatchedStreams).toHaveBeenCalledExactlyOnceWith(livekitRoom);
});
