/*
Spear: live stats overlay for screen-share tiles, ported from the Milestone 1 test page
(web/index.html). Viewers see what they receive (resolution, fps, codec, bitrate, decoder);
the sharer sees each simulcast layer they send and what limits the encoder. Shown while the
"Stats" switch next to the screen-share button is on (see livekit/spearStreamStats.ts).
*/

import { type FC, useEffect, useRef, useState } from "react";
import { type VideoMediaTrack } from "@element-hq/matrixrtc-sdk";

import { useShowStreamStats } from "../livekit/spearStreamStats";
import { useWatching } from "../livekit/spearWatchStreams";

type Prev = Map<string, { bytes: number; ts: number }>;

const mbps = (prev: Prev, key: string, bytes: number, ts: number): string => {
  const p = prev.get(key);
  prev.set(key, { bytes, ts });
  if (!p || ts <= p.ts) return "…";
  return (((bytes - p.bytes) * 8) / ((ts - p.ts) / 1000) / 1e6).toFixed(1);
};

const fpsColor = (fps: number, want: number): string =>
  fps >= want * 0.9 ? "#3fb950" : fps >= want * 0.6 ? "#d29922" : "#f85149";

interface Line {
  text: string;
  color?: string;
}

async function readStats(
  track: VideoMediaTrack,
  prev: Prev
): Promise<{ summary: Line; details: Line[] } | undefined> {
  const report = await track.readStreamReport?.();
  if (!report) return undefined;
  const codecOf = (id?: string): string =>
    (id && report.get(id)?.mimeType?.replace("video/", "")) || "";

  if (!track.localStream) {
    let inb: RTCInboundRtpStreamStats | undefined;
    report.forEach((s) => {
      if (s.type === "inbound-rtp" && s.kind === "video") inb = s;
    });
    if (!inb) return undefined;
    // Fields Chrome reports beyond the TS lib's RTCInboundRtpStreamStats.
    const s = inb as RTCInboundRtpStreamStats & {
      decoderImplementation?: string;
      powerEfficientDecoder?: boolean;
    };
    const fps = Math.round(s.framesPerSecond ?? 0);
    const rate = mbps(prev, "in", s.bytesReceived ?? 0, s.timestamp);
    const jitterMs = s.jitterBufferEmittedCount
      ? Math.round(
          ((s.jitterBufferDelay ?? 0) / s.jitterBufferEmittedCount) * 1000
        )
      : 0;
    return {
      summary: {
        text: `${s.frameWidth ?? 0}×${
          s.frameHeight ?? 0
        } · ${fps} fps · ${rate} Mbps`,
        color: fpsColor(fps, 55),
      },
      details: [
        { text: `codec ${codecOf(s.codecId)}` },
        {
          text: `decoder ${s.decoderImplementation ?? "?"} (${
            s.powerEfficientDecoder ? "HW" : "SW"
          })`,
        },
        {
          text: `dropped ${s.framesDropped ?? 0} · lost ${
            s.packetsLost ?? 0
          } pkts`,
        },
        { text: `jitter buffer ${jitterMs} ms` },
      ],
    };
  }

  // Local screen share: one outbound-rtp per simulcast layer.
  const layers: (RTCOutboundRtpStreamStats & {
    encoderImplementation?: string;
    powerEfficientEncoder?: boolean;
    qualityLimitationReason?: string;
  })[] = [];
  report.forEach((s) => {
    if (s.type === "outbound-rtp" && s.kind === "video") layers.push(s);
  });
  if (!layers.length) return undefined;
  layers.sort((a, b) => (b.frameWidth ?? 0) - (a.frameWidth ?? 0));
  const details: Line[] = layers.map((l) => {
    const key = l.rid ?? String(l.ssrc);
    const rate = mbps(prev, key, l.bytesSent ?? 0, l.timestamp);
    if (!l.frameWidth)
      return { text: `[${l.rid ?? "main"}] paused (nobody watching)` };
    const fps = Math.round(l.framesPerSecond ?? 0);
    return {
      text: `[${l.rid ?? "main"}] ${l.frameWidth}×${
        l.frameHeight
      } @ ${fps} fps · ${rate} Mbps`,
    };
  });
  const top = layers[0];
  const topFps = Math.round(top.framesPerSecond ?? 0);
  details.push({
    text: `encoder ${top.encoderImplementation ?? "?"} (${
      top.powerEfficientEncoder ? "HW" : "SW"
    }) · ${codecOf(top.codecId)}`,
  });
  details.push({
    text: `limited by: ${top.qualityLimitationReason ?? "none"}`,
  });
  return {
    summary: {
      text: `sending ${top.frameWidth ?? 0}×${
        top.frameHeight ?? 0
      } · ${topFps} fps`,
      color: fpsColor(topFps, 55),
    },
    details,
  };
}

export const SpearStreamStats: FC<{
  video: VideoMediaTrack | undefined;
}> = ({ video }) => {
  const show = useShowStreamStats();
  const [stats, setStats] = useState<{ summary: Line; details: Line[] }>();
  const prev = useRef<Prev>(new Map());
  const track = video;
  const isScreenShare = video?.source === "screenShare";
  const watching = useWatching(video?.participantIdentity);
  const receiving = watching || !!video?.localStream;

  useEffect(() => {
    if (
      !show ||
      !isScreenShare ||
      !receiving ||
      !track?.readStreamReport
    ) {
      setStats(undefined);
      return;
    }
    let cancelled = false;
    const tick = (): void => {
      readStats(track, prev.current)
        // Keep the last numbers if one reading comes back empty (e.g. while the receiver
        // switches quality layers), so the overlay doesn't blink out.
        .then((s) => !cancelled && s && setStats(s))
        .catch(() => undefined);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return (): void => {
      cancelled = true;
      window.clearInterval(timer);
      prev.current = new Map();
    };
  }, [track, isScreenShare, receiving, show]);

  if (!show || !isScreenShare || !stats) return null;

  return (
    <div
      aria-label="Stream stats"
      style={{
        gridArea: "content",
        // Top-left: the floating participant tile defaults to top-right in landscape.
        placeSelf: "start start",
        zIndex: 2,
        margin: 8,
        padding: "4px 8px",
        borderRadius: 6,
        background: "rgba(0, 0, 0, 0.65)",
        color: "#e6edf3",
        font: "11px/1.45 ui-monospace, Consolas, monospace",
        whiteSpace: "pre",
        // Clicks go through to the video (e.g. the full-screen button stays usable).
        pointerEvents: "none",
      }}
    >
      <span style={{ color: stats.summary.color }}>{stats.summary.text}</span>
      {stats.details.map((l, i) => (
        <span key={i} style={{ display: "block", color: l.color }}>
          {l.text}
        </span>
      ))}
    </div>
  );
};
