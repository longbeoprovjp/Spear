// SPDX-License-Identifier: AGPL-3.0-only
import {
  AutoDiscovery,
  ClientEvent,
  EventType,
  MatrixEvent,
  type MatrixClient,
} from "matrix-js-sdk";
import { KeyTransportEvents } from "matrix-js-sdk/lib/matrixrtc/IKeyTransport";
import { ToDeviceKeyTransport } from "matrix-js-sdk/lib/matrixrtc/ToDeviceKeyTransport";
import { EventEmitter } from "events";
import { UnstableApiVersion } from "matrix-widget-api";
import { afterEach, expect, it, vi } from "vitest";

import { acceptOlderCallKeys, useWidgetTransports } from "./spearTransport";

afterEach(() => {
  vi.restoreAllMocks();
});

const focus = {
  type: "livekit",
  livekit_service_url: "https://media.example.org",
};

function setup(versions: string[]) {
  const fromHost = vi.fn(async () => [focus]);
  const client = { getDomain: () => "example.org", getRTCTransports: fromHost };
  useWidgetTransports(client, { getClientVersions: async () => versions });
  return { client, fromHost };
}

it("keeps transport discovery with a host supporting MSC4515", async () => {
  const lookup = vi
    .spyOn(AutoDiscovery, "getRawClientConfig")
    .mockResolvedValue({});
  const { client, fromHost } = setup([UnstableApiVersion.MSC4515]);
  await expect(client.getRTCTransports()).resolves.toEqual([focus]);
  expect(fromHost).toHaveBeenCalledOnce();
  expect(lookup).not.toHaveBeenCalled();
});

it("uses the legacy LiveKit service without asking an older widget host", async () => {
  const lookup = vi
    .spyOn(AutoDiscovery, "getRawClientConfig")
    .mockResolvedValue({
      "org.matrix.msc4143.rtc_foci": [
        null,
        { ...focus, livekit_service_url: "invalid" },
        { ...focus, livekit_service_url: "http://media.example.org" },
        { ...focus, url: "wss://media.example.org" },
      ],
    });
  const { client, fromHost } = setup([]);
  await expect(client.getRTCTransports()).resolves.toEqual([focus]);
  expect(lookup).toHaveBeenCalledWith("example.org");
  expect(fromHost).not.toHaveBeenCalled();
});

it("leaves the configured fallback available on missing or failed discovery", async () => {
  vi.spyOn(AutoDiscovery, "getRawClientConfig")
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("offline"));
  const { client } = setup([]);
  await expect(client.getRTCTransports()).resolves.toEqual([]);
  await expect(client.getRTCTransports()).resolves.toEqual([]);
});

function receivedMember(
  content: object,
  type: string = EventType.CallEncryptionKeysPrefix,
): unknown {
  const client = new EventEmitter() as unknown as MatrixClient;
  acceptOlderCallKeys(client);
  const transport = new ToDeviceKeyTransport(
    {
      userId: "@me:example.org",
      deviceId: "MINE",
      memberId: "@me:example.org:MINE",
    },
    "!room:example.org",
    client,
    {
      counters: {
        roomEventEncryptionKeysSent: 0,
        roomEventEncryptionKeysReceived: 0,
      },
    } as never,
  );
  const received = vi.fn();
  transport.on(KeyTransportEvents.ReceivedKeys, received);
  transport.start();
  const event = new MatrixEvent({
    type,
    sender: "@friend:example.org",
    content: { room_id: "!room:example.org", ...content },
  });
  event.makeEncrypted(EventType.RoomMessageEncrypted, {}, "", "");
  client.emit(ClientEvent.ToDeviceEvent, event);
  return received.mock.calls[0]?.[0];
}

const mediaKey = { index: 0, key: "AAECAwQFBgcICQoLDA0ODw" };

it("files an older page's key under the member the room lists", () => {
  expect(
    receivedMember({
      keys: mediaKey,
      member: { claimed_device_id: "PHONE", id: "random-uuid" },
    }),
  ).toEqual({
    userId: "@friend:example.org",
    deviceId: "PHONE",
    memberId: "@friend:example.org:PHONE",
  });
});

it("keeps the member id a current page sends", () => {
  expect(
    receivedMember({
      media_key: mediaKey,
      keys: mediaKey,
      member_id: "their-id",
      member: { claimed_device_id: "PHONE", id: "their-id" },
    }),
  ).toMatchObject({ memberId: "their-id" });
});

it("still ignores an older key without a device", () => {
  expect(
    receivedMember({ keys: mediaKey, member: { id: "random-uuid" } }),
  ).toBeUndefined();
  expect(receivedMember({ keys: mediaKey })).toBeUndefined();
});
