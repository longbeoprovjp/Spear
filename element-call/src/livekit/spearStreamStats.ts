/*
Spear: stream stats switch. The host (our Cinny fork) shows an on/off switch next to the
screen-share button. It is only usable while a screen share is showing, so we tell the host
whenever that changes (`io.spear.streams`, {active}); the host sends the switch position
(`io.spear.stream_stats`, {show}) and SpearStreamStats shows the overlay while it is on.
Off by default, per person, for this call only.

SPDX-License-Identifier: AGPL-3.0-only
*/

import { useSyncExternalStore } from "react";
import { type IWidgetApiRequest } from "matrix-widget-api";
import { type Room as LivekitRoom, RoomEvent, Track } from "livekit-client";

import { widget } from "../widget";

export const SPEAR_STREAM_STATS_ACTION = "io.spear.stream_stats";
export const SPEAR_STREAMS_ACTION = "io.spear.streams";

let show = false;
let active = false;
let room: LivekitRoom | undefined;
const listeners = new Set<() => void>();

function setShow(value: boolean): void {
  if (show === value) return;
  show = value;
  listeners.forEach((l) => l());
}

/** Whether the stats overlay should be on screen (the host's switch). */
export function useShowStreamStats(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return (): void => {
        listeners.delete(l);
      };
    },
    () => show
  );
}

function anyScreenShare(lkRoom: LivekitRoom): boolean {
  const participants = [
    lkRoom.localParticipant,
    ...lkRoom.remoteParticipants.values(),
  ];
  return participants.some(
    (p) => !!p.getTrackPublication(Track.Source.ScreenShare)
  );
}

function update(): void {
  const now = !!room && anyScreenShare(room);
  if (now === active) return;
  active = now;
  widget?.api.transport
    .send(SPEAR_STREAMS_ACTION, { active })
    .catch(() => undefined); // an older host doesn't know the action; nothing to do
}

const EVENTS = [
  RoomEvent.TrackPublished,
  RoomEvent.TrackUnpublished,
  RoomEvent.LocalTrackPublished,
  RoomEvent.LocalTrackUnpublished,
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
] as const;

let listening = false;
function listenForSwitch(): void {
  if (listening || !widget) return; // the widget only exists once initializeWidget() has run
  listening = true;
  const w = widget;
  w.lazyActions.on(
    SPEAR_STREAM_STATS_ACTION,
    (ev: CustomEvent<IWidgetApiRequest>) => {
      const data = ev.detail.data as { show?: unknown };
      if (typeof data.show === "boolean") setShow(data.show);
      // The reply also tells a host that just opened whether a stream is showing.
      w.api.transport.reply(ev.detail, { active });
    }
  );
}

/** Called by Publisher when a call connects. */
export function attachStreamWatcher(lkRoom: LivekitRoom): void {
  room = lkRoom;
  listenForSwitch();
  EVENTS.forEach((e) => lkRoom.on(e, update));
  update();
}

export function detachStreamWatcher(lkRoom: LivekitRoom): void {
  if (room !== lkRoom) return;
  EVENTS.forEach((e) => lkRoom.off(e, update));
  room = undefined;
  setShow(false);
  update();
}
