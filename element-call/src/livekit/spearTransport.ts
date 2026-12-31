// SPDX-License-Identifier: AGPL-3.0-only
import {
  AutoDiscovery,
  ClientEvent,
  EventType,
  type MatrixClient,
} from "matrix-js-sdk";
import { logger } from "matrix-js-sdk/lib/logger";
import { UnstableApiVersion, type WidgetApi } from "matrix-widget-api";

// Older widget hosts cannot proxy MSC4515. Retrying an unsupported action
// delays every join, and the new SDK no longer reads the legacy focus list.
export function useWidgetTransports(
  client: Pick<MatrixClient, "getDomain" | "getRTCTransports">,
  api: Pick<WidgetApi, "getClientVersions">,
): void {
  const fromHost = client.getRTCTransports.bind(client);
  client.getRTCTransports = async () => {
    if ((await api.getClientVersions()).includes(UnstableApiVersion.MSC4515))
      return fromHost();

    const domain = client.getDomain();
    if (!domain) return [];
    try {
      const config = await AutoDiscovery.getRawClientConfig(domain);
      const foci: unknown = config["org.matrix.msc4143.rtc_foci"];
      if (Array.isArray(foci)) {
        for (const focus of foci) {
          if (
            focus?.type !== "livekit" ||
            typeof focus.livekit_service_url !== "string"
          )
            continue;
          let url: URL;
          try {
            url = new URL(focus.livekit_service_url);
          } catch {
            continue;
          }
          if (url.protocol === "https:" && !url.username && !url.password) {
            logger.info("Using the homeserver's well-known LiveKit focus");
            return [
              {
                type: "livekit",
                livekit_service_url: focus.livekit_service_url,
              },
            ];
          }
        }
      }
    } catch (error) {
      logger.warn("Could not read the homeserver's RTC configuration", error);
    }
    // Let the SDK try the configured fallback.
    return [];
  };
}

// Older call pages send their key under a random member id, while the room
// lists them as `user:device`. The new SDK then never finds the member and
// their sound stays silent. They also lack `media_key`, which tells them apart.
// Call this before the call session starts listening on the client.
export function acceptOlderCallKeys(client: Pick<MatrixClient, "on">): void {
  client.on(ClientEvent.ToDeviceEvent, (event) => {
    if (event.getType() !== EventType.CallEncryptionKeysPrefix) return;
    const content = event.getContent();
    const device: unknown = content.member?.claimed_device_id;
    if (content.media_key !== undefined || typeof device !== "string") return;
    content.member.id = `${event.getSender()}:${device}`;
  });
}
