/*
Spear: streams are only downloaded by people who chose to watch them, like on Discord.
Element Call subscribes everybody to every screen share, which costs people who are gaming their
bandwidth. Here a stream (picture and sound) stays unsubscribed until you press "Watch stream"
on its tile (tile/SpearWatchStream.tsx), so the server doesn't send it to you at all.
Microphones and cameras are not touched.

SPDX-License-Identifier: AGPL-3.0-only
*/

import { useSyncExternalStore } from "react";
import {
  ConnectionState,
  type RemoteParticipant,
  type RemoteTrackPublication,
  type Room as LivekitRoom,
  RoomEvent,
  Track,
} from "livekit-client";

/** If a stream comes back this soon (sharer reconnected or switched windows), keep watching. */
export const STREAM_RETURN_MS = 15_000;

const rooms = new Set<LivekitRoom>();
/** LiveKit identities of the people whose stream we want. */
const watched = new Set<string>();
const listeners = new Set<() => void>();

const isStream = (pub: RemoteTrackPublication): boolean =>
  pub.source === Track.Source.ScreenShare ||
  pub.source === Track.Source.ScreenShareAudio;

function apply(pub: RemoteTrackPublication, identity: string): void {
  if (!isStream(pub)) return;
  const want = watched.has(identity);
  if (want && pub.isDesired) return;
  // Repeat "no" even if we said it before: when we join, the server subscribes us to everything at
  // about the same moment, and may have done so after our first message.
  pub.setSubscribed(want);
}

function applyToRoom(room: LivekitRoom): void {
  for (const p of room.remoteParticipants.values())
    for (const pub of p.trackPublications.values())
      apply(pub as RemoteTrackPublication, p.identity);
}

const hasStream = (identity: string): boolean =>
  [...rooms].some((room) =>
    room.remoteParticipants
      .get(identity)
      ?.getTrackPublication(Track.Source.ScreenShare),
  );

export function setWatching(identity: string, watch: boolean): void {
  if (watched.has(identity) === watch) return;
  if (watch) watched.add(identity);
  else watched.delete(identity);
  rooms.forEach(applyToRoom);
  listeners.forEach((l) => l());
}

/** Whether we chose to watch this person's stream. */
export function useWatching(identity: string | undefined): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return (): void => {
        listeners.delete(l);
      };
    },
    () => identity !== undefined && watched.has(identity),
  );
}

/** Call this on every new LiveKit room, before it connects. */
export function onlyWatchedStreams(room: LivekitRoom): void {
  const onTrack = (
    pub: RemoteTrackPublication,
    participant: RemoteParticipant,
  ): void => apply(pub, participant.identity);

  room
    .on(RoomEvent.SignalConnected, () => {
      rooms.add(room);
      applyToRoom(room);
    })
    .on(RoomEvent.Connected, () => applyToRoom(room))
    .on(RoomEvent.Reconnected, () => applyToRoom(room))
    .on(RoomEvent.Disconnected, () => rooms.delete(room))
    .on(RoomEvent.TrackPublished, onTrack)
    .on(RoomEvent.TrackSubscribed, (_track, pub, p) => onTrack(pub, p))
    .on(RoomEvent.TrackUnpublished, (pub, { identity }) => {
      // While we reconnect ourselves, every track goes away for a moment. That is not a stream ending.
      if (
        pub.source !== Track.Source.ScreenShare ||
        room.state !== ConnectionState.Connected
      )
        return;
      // The next stream is a new choice.
      setTimeout(() => {
        if (!hasStream(identity)) setWatching(identity, false);
      }, STREAM_RETURN_MS);
    });
}
