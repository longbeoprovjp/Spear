/*
SPDX-License-Identifier: AGPL-3.0-only
*/

import { EventEmitter } from "events";
import {
  ConnectionState,
  RoomEvent,
  Track,
  type Room as LivekitRoom,
} from "livekit-client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  onlyWatchedStreams,
  setWatching,
  STREAM_RETURN_MS,
} from "./spearWatchStreams";

type FakePublication = {
  source: Track.Source;
  isDesired: boolean;
  setSubscribed: ReturnType<typeof vi.fn>;
};

type FakeParticipant = {
  identity: string;
  trackPublications: Map<string, FakePublication>;
  getTrackPublication: (source: Track.Source) => FakePublication | undefined;
};

type FakeRoom = EventEmitter & {
  state: ConnectionState;
  remoteParticipants: Map<string, FakeParticipant>;
};

const rooms: FakeRoom[] = [];
const identities = new Set<string>();

function fakePub(source: Track.Source): FakePublication {
  return {
    source,
    isDesired: true,
    setSubscribed: vi.fn(function (this: FakePublication, v: boolean): void {
      this.isDesired = v;
    }),
  };
}

function fakeRoom(participants: FakeParticipant[]): FakeRoom {
  const room = new EventEmitter() as FakeRoom;
  room.state = ConnectionState.Connected;
  room.remoteParticipants = new Map(
    participants.map((participant) => [participant.identity, participant]),
  );
  rooms.push(room);
  for (const participant of participants) identities.add(participant.identity);
  return room;
}

function fakeParticipant(
  identity: string,
  publications: FakePublication[],
): FakeParticipant {
  const trackPublications = new Map(
    publications.map((pub, index) => [String(index), pub]),
  );
  return {
    identity,
    trackPublications,
    getTrackPublication: (source: Track.Source) =>
      [...trackPublications.values()].find((pub) => pub.source === source),
  };
}

function connect(room: FakeRoom): void {
  onlyWatchedStreams(room as unknown as LivekitRoom);
  room.emit(RoomEvent.SignalConnected);
}

beforeEach((): void => {
  vi.useFakeTimers();
});

afterEach((): void => {
  for (const room of rooms.splice(0)) room.emit(RoomEvent.Disconnected);
  for (const identity of identities) setWatching(identity, false);
  identities.clear();
  vi.useRealTimers();
});

test("unsubscribes screen shares but leaves microphones and cameras alone", (): void => {
  const screenShare = fakePub(Track.Source.ScreenShare);
  const screenShareAudio = fakePub(Track.Source.ScreenShareAudio);
  const microphone = fakePub(Track.Source.Microphone);
  const camera = fakePub(Track.Source.Camera);
  const participant = fakeParticipant("alice", [
    screenShare,
    screenShareAudio,
    microphone,
    camera,
  ]);
  const room = fakeRoom([participant]);

  connect(room);

  expect(screenShare.setSubscribed).toHaveBeenCalledWith(false);
  expect(screenShareAudio.setSubscribed).toHaveBeenCalledWith(false);
  expect(microphone.setSubscribed).not.toHaveBeenCalled();
  expect(camera.setSubscribed).not.toHaveBeenCalled();
});

test("unsubscribes a stream published later", (): void => {
  const pub = fakePub(Track.Source.ScreenShare);
  const participant = fakeParticipant("alice", []);
  const room = fakeRoom([participant]);
  connect(room);

  room.emit(RoomEvent.TrackPublished, pub, participant);

  expect(pub.setSubscribed).toHaveBeenCalledWith(false);
});

test("repeats unsubscribe when an unwatched stream is subscribed", (): void => {
  const pub = fakePub(Track.Source.ScreenShare);
  const participant = fakeParticipant("alice", []);
  const room = fakeRoom([participant]);
  connect(room);
  room.emit(RoomEvent.TrackPublished, pub, participant);
  pub.setSubscribed.mockClear();

  room.emit(RoomEvent.TrackSubscribed, {}, pub, participant);

  expect(pub.isDesired).toBe(false);
  expect(pub.setSubscribed).toHaveBeenCalledWith(false);
});

test("watching subscribes only the selected person's picture and sound", (): void => {
  const alicePicture = fakePub(Track.Source.ScreenShare);
  const aliceSound = fakePub(Track.Source.ScreenShareAudio);
  const bobPicture = fakePub(Track.Source.ScreenShare);
  const bobSound = fakePub(Track.Source.ScreenShareAudio);
  const room = fakeRoom([
    fakeParticipant("alice", [alicePicture, aliceSound]),
    fakeParticipant("bob", [bobPicture, bobSound]),
  ]);
  connect(room);

  setWatching("alice", true);

  expect(alicePicture.setSubscribed).toHaveBeenLastCalledWith(true);
  expect(aliceSound.setSubscribed).toHaveBeenLastCalledWith(true);
  expect(bobPicture.setSubscribed).toHaveBeenLastCalledWith(false);
  expect(bobSound.setSubscribed).toHaveBeenLastCalledWith(false);

  setWatching("alice", false);

  expect(alicePicture.setSubscribed).toHaveBeenLastCalledWith(false);
  expect(aliceSound.setSubscribed).toHaveBeenLastCalledWith(false);
});

test("keeps a new stream subscribed while its owner is watched", (): void => {
  const participant = fakeParticipant("alice", []);
  const room = fakeRoom([participant]);
  connect(room);
  setWatching("alice", true);
  const pub = fakePub(Track.Source.ScreenShare);

  room.emit(RoomEvent.TrackPublished, pub, participant);

  expect(pub.setSubscribed).not.toHaveBeenCalledWith(false);
});

test("stops watching when the stream does not return in time", (): void => {
  const pub = fakePub(Track.Source.ScreenShare);
  const participant = fakeParticipant("alice", [pub]);
  const room = fakeRoom([participant]);
  connect(room);
  setWatching("alice", true);
  participant.trackPublications.clear();

  room.emit(RoomEvent.TrackUnpublished, pub, participant);
  vi.advanceTimersByTime(STREAM_RETURN_MS);

  const returnedPub = fakePub(Track.Source.ScreenShare);
  participant.trackPublications.set("returned", returnedPub);
  room.emit(RoomEvent.TrackPublished, returnedPub, participant);

  expect(returnedPub.setSubscribed).toHaveBeenCalledWith(false);
});

test("keeps watching when a new stream returns before the timeout", (): void => {
  const pub = fakePub(Track.Source.ScreenShare);
  const participant = fakeParticipant("alice", [pub]);
  const room = fakeRoom([participant]);
  connect(room);
  setWatching("alice", true);
  participant.trackPublications.clear();

  room.emit(RoomEvent.TrackUnpublished, pub, participant);
  const returnedPub = fakePub(Track.Source.ScreenShare);
  participant.trackPublications.set("returned", returnedPub);
  room.emit(RoomEvent.TrackPublished, returnedPub, participant);
  vi.advanceTimersByTime(STREAM_RETURN_MS);

  expect(returnedPub.setSubscribed).not.toHaveBeenCalledWith(false);
});

test("keeps watching when a stream ends during reconnection", (): void => {
  const pub = fakePub(Track.Source.ScreenShare);
  const participant = fakeParticipant("alice", [pub]);
  const room = fakeRoom([participant]);
  connect(room);
  setWatching("alice", true);
  participant.trackPublications.clear();
  room.state = ConnectionState.Reconnecting;

  room.emit(RoomEvent.TrackUnpublished, pub, participant);
  vi.advanceTimersByTime(STREAM_RETURN_MS);

  const returnedPub = fakePub(Track.Source.ScreenShare);
  participant.trackPublications.set("returned", returnedPub);
  room.state = ConnectionState.Connected;
  room.emit(RoomEvent.TrackPublished, returnedPub, participant);

  expect(returnedPub.setSubscribed).not.toHaveBeenCalledWith(false);
});
