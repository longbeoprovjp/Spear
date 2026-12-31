// Spear: the three players a watch room can show, behind one small interface so the sync logic
// doesn't care which is active. YouTube uses its official IFrame API (privacy-enhanced
// youtube-nocookie host), SoundCloud its Widget API, and direct links / uploads a plain <video>.
// Private Spear only (never in Spear_Public): in the Spear desktop app with "Ad-free YouTube" switched on,
// YouTube videos play from their streams instead (the app's yt-dlp finds them; hls.js plays them), with
// SponsorBlock's community-marked sponsor reads skipped. Browsers keep YouTube's own player.
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import Hls from 'hls.js';
import { Box, Spinner, Text } from 'folds';
import { useClient } from '../../hooks/useClient';
import { useMediaAuthentication } from '../../hooks/useMediaAuthentication';
import { loadMediaUrl } from '../../plugins/spear/gallery';
import { WatchItem } from '../../plugins/spear/watch';

export type PlayerHandle = {
  play: () => void;
  pause: () => void;
  seek: (seconds: number) => void;
  time: () => number;
  duration: () => number;
  playing: () => boolean;
};

/** Reported by the player when *someone* (maybe this user) changes playback. */
export type PlayerEvents = {
  onReady: () => void;
  onPlay: () => void;
  onPause: () => void;
  /** Only for players that report seeks (file, SoundCloud); YouTube seeks use our bar. */
  onSeek: (seconds: number) => void;
  onEnded: () => void;
  onTitle: (title: string) => void;
  onError: (message: string) => void;
};

type Props = { item: WatchItem } & PlayerEvents;

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    YT?: any;
    SC?: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const scripts = new Map<string, Promise<void>>();
function loadScript(src: string, ready: () => boolean, readyHook?: (done: () => void) => void): Promise<void> {
  if (ready()) return Promise.resolve();
  let p = scripts.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      if (readyHook) readyHook(resolve);
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => {
        if (!readyHook) resolve();
      };
      s.onerror = () => {
        scripts.delete(src);
        reject(new Error(`couldn't load ${new URL(src).host}`));
      };
      document.head.appendChild(s);
    });
    scripts.set(src, p);
  }
  return p;
}

const loadYouTube = () =>
  loadScript(
    'https://www.youtube.com/iframe_api',
    () => !!window.YT?.Player,
    (done) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prev?.();
        done();
      };
    }
  );
const loadSoundCloud = () => loadScript('https://w.soundcloud.com/player/api.js', () => !!window.SC?.Widget);

const frameStyle: React.CSSProperties = { width: '100%', height: '100%', border: 0, display: 'block' };

/** The desktop app's ad-free YouTube bridge (desktop/shell/src/web-preload.js), when there is one. */
type DesktopYouTube = {
  status: () => Promise<{ enabled: boolean; ready: boolean }>;
  resolve: (videoId: string) => Promise<{ type: 'hls' | 'file'; url: string; title?: string }>;
};
const desktopYouTube = (): DesktopYouTube | undefined =>
  (window as unknown as { spearDesktop?: { youtube?: DesktopYouTube } }).spearDesktop?.youtube;

/** Whether this window plays YouTube ad-free: the desktop app, switched on, with yt-dlp there. */
export function useAdFree(): boolean | undefined {
  const [on, setOn] = useState<boolean | undefined>(desktopYouTube() ? undefined : false);
  useEffect(() => {
    const yt = desktopYouTube();
    if (!yt) return;
    yt.status()
      .then((st) => setOn(st.enabled && st.ready))
      .catch(() => setOn(false));
  }, []);
  return on;
}

type Segment = [number, number];
const SKIP = ['sponsor', 'selfpromo', 'interaction'];

/** SponsorBlock's marked segments for a video. Asks by the first 4 hex digits of the video's SHA-256, so
 * SponsorBlock never learns which video it is (k-anonymity: it answers with every video sharing them). */
async function sponsorSegments(videoId: string): Promise<Segment[]> {
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(videoId))))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const url = `https://sponsor.ajay.app/api/skipSegments/${hash.slice(0, 4)}?categories=${encodeURIComponent(
    JSON.stringify(SKIP)
  )}`;
  const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!res.ok) return [];
  const all = (await res.json()) as { videoID: string; segments: { segment: Segment; category: string }[] }[];
  const mine = all.find((v) => v.videoID === videoId);
  return (mine?.segments ?? [])
    .filter((x) => SKIP.includes(x.category) && x.segment[1] - x.segment[0] >= 1)
    .map((x) => x.segment);
}

const AdFreeYouTubePlayer = forwardRef<PlayerHandle, Props & { onGiveUp: () => void }>(
  ({ item, onGiveUp, ...ev }, ref) => {
    const video = useRef<HTMLVideoElement>(null);
    const [loading, setLoading] = useState(true);
    const segments = useRef<Segment[]>([]);
    const evRef = useRef(ev);
    evRef.current = ev;
    const giveUp = useRef(onGiveUp);
    giveUp.current = onGiveUp;

    useImperativeHandle(ref, () => ({
      play: () => {
        video.current?.play().catch(() => undefined);
      },
      pause: () => video.current?.pause(),
      seek: (s) => {
        if (video.current) video.current.currentTime = s;
      },
      time: () => video.current?.currentTime ?? 0,
      duration: () => (Number.isFinite(video.current?.duration) ? video.current!.duration : 0),
      playing: () => !!video.current && !video.current.paused && !video.current.ended,
    }));

    useEffect(() => {
      const yt = desktopYouTube();
      const el = video.current;
      if (!yt || !el || !item.videoId) return undefined;
      let alive = true;
      let hls: Hls | undefined;
      setLoading(true);
      segments.current = [];
      sponsorSegments(item.videoId)
        .then((s) => {
          if (alive) segments.current = s;
        })
        .catch(() => undefined); // SponsorBlock down: just no skips
      yt.resolve(item.videoId)
        .then((r) => {
          if (!alive) return;
          if (r.title) evRef.current.onTitle(r.title);
          if (r.type === 'hls' && Hls.isSupported()) {
            hls = new Hls({ startPosition: item.start ?? 0, capLevelToPlayerSize: true });
            hls.on(Hls.Events.ERROR, (_e, data) => {
              if (data.fatal && alive) giveUp.current();
            });
            hls.loadSource(r.url);
            hls.attachMedia(el);
          } else {
            el.src = r.url;
            if (item.start) el.currentTime = item.start;
          }
        })
        .catch(() => alive && giveUp.current());
      return () => {
        alive = false;
        hls?.destroy();
        el.removeAttribute('src');
        el.load();
      };
    }, [item.videoId, item.start]);

    const onTime = () => {
      const el = video.current;
      if (!el || el.paused) return;
      const t = el.currentTime;
      const seg = segments.current.find(([a, b]) => t >= a && t < b - 0.5);
      if (!seg) return;
      const [, end] = seg;
      el.currentTime = end; // reported as a seek: the room skips it too
    };

    return (
      <Box style={{ width: '100%', height: '100%', position: 'relative', background: '#000' }}>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video
          ref={video}
          controls
          playsInline
          style={{ ...frameStyle, background: '#000', objectFit: 'contain' }}
          onLoadedMetadata={() => {
            setLoading(false);
            evRef.current.onReady();
          }}
          onPlay={() => evRef.current.onPlay()}
          onPause={() => {
            if (!video.current?.ended) evRef.current.onPause();
          }}
          onSeeked={() => evRef.current.onSeek(video.current?.currentTime ?? 0)}
          onTimeUpdate={onTime}
          onEnded={() => evRef.current.onEnded()}
        />
        {loading && (
          <Box
            style={{ position: 'absolute', inset: 0 }}
            direction="Column"
            alignItems="Center"
            justifyContent="Center"
            gap="200"
          >
            <Spinner size="400" />
            <Text size="T300" style={{ color: '#fff' }}>
              Finding the video (ad-free)…
            </Text>
          </Box>
        )}
      </Box>
    );
  }
);



const YouTubePlayer = forwardRef<PlayerHandle, Props>(({ item, ...ev }, ref) => {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<any>();
  const evRef = useRef(ev);
  evRef.current = ev;

  useImperativeHandle(ref, () => ({
    play: () => player.current?.playVideo?.(),
    pause: () => player.current?.pauseVideo?.(),
    seek: (s) => player.current?.seekTo?.(s, true),
    time: () => player.current?.getCurrentTime?.() ?? 0,
    duration: () => player.current?.getDuration?.() ?? 0,
    playing: () => player.current?.getPlayerState?.() === 1,
  }));

  useEffect(() => {
    let destroyed = false;
    loadYouTube()
      .then(() => {
        if (destroyed || !host.current) return;
        const el = document.createElement('div');
        host.current.replaceChildren(el);
        player.current = new window.YT.Player(el, {
          host: 'https://www.youtube-nocookie.com',
          videoId: item.videoId,
          width: '100%',
          height: '100%',
          playerVars: { playsinline: 1, rel: 0, start: item.start ?? 0 },
          events: {
            onReady: () => {
              const title = player.current?.getVideoData?.()?.title;
              if (title) evRef.current.onTitle(title);
              evRef.current.onReady();
            },
            onStateChange: (e: { data: number }) => {
              if (e.data === 1) evRef.current.onPlay();
              else if (e.data === 2) evRef.current.onPause();
              else if (e.data === 0) evRef.current.onEnded();
            },
            onError: (e: { data: number }) =>
              evRef.current.onError(
                e.data === 101 || e.data === 150
                  ? "This video's owner doesn't allow it to be played outside YouTube (or it's age-restricted)."
                  : "YouTube couldn't play this video."
              ),
          },
        });
      })
      .catch((e) => evRef.current.onError(String(e.message ?? e)));
    return () => {
      destroyed = true;
      player.current?.destroy?.();
      player.current = undefined;
    };
  }, [item.videoId, item.start]);

  return <div ref={host} style={{ width: '100%', height: '100%' }} />;
});

const SoundCloudPlayer = forwardRef<PlayerHandle, Props>(({ item, ...ev }, ref) => {
  const frame = useRef<HTMLIFrameElement>(null);
  const widget = useRef<any>();
  const pos = useRef(0);
  const dur = useRef(0);
  const isPlaying = useRef(false);
  const evRef = useRef(ev);
  evRef.current = ev;

  useImperativeHandle(ref, () => ({
    play: () => widget.current?.play(),
    pause: () => widget.current?.pause(),
    seek: (s) => widget.current?.seekTo(s * 1000),
    time: () => pos.current,
    duration: () => dur.current,
    playing: () => isPlaying.current,
  }));

  useEffect(() => {
    let destroyed = false;
    loadSoundCloud()
      .then(() => {
        if (destroyed || !frame.current) return;
        const w = window.SC.Widget(frame.current);
        widget.current = w;
        const E = window.SC.Widget.Events;
        w.bind(E.READY, () => {
          w.getDuration((ms: number) => {
            dur.current = ms / 1000;
          });
          w.getCurrentSound((s: any) => s?.title && evRef.current.onTitle(s.title));
          evRef.current.onReady();
        });
        w.bind(E.PLAY_PROGRESS, (e: any) => {
          pos.current = e.currentPosition / 1000;
        });
        w.bind(E.PLAY, () => {
          isPlaying.current = true;
          evRef.current.onPlay();
        });
        w.bind(E.PAUSE, () => {
          isPlaying.current = false;
          evRef.current.onPause();
        });
        w.bind(E.SEEK, (e: any) => {
          pos.current = e.currentPosition / 1000;
          evRef.current.onSeek(pos.current);
        });
        w.bind(E.FINISH, () => {
          isPlaying.current = false;
          evRef.current.onEnded();
        });
        w.bind(E.ERROR, () => evRef.current.onError("SoundCloud couldn't play this track."));
      })
      .catch((e) => evRef.current.onError(String(e.message ?? e)));
    return () => {
      destroyed = true;
      widget.current = undefined;
    };
  }, [item.url]);

  const src = `https://w.soundcloud.com/player/?url=${encodeURIComponent(item.url ?? '')}&auto_play=false&visual=true&show_comments=false`;
  return <iframe ref={frame} title={item.title} src={src} style={frameStyle} allow="autoplay; encrypted-media" />;
});

const FilePlayer = forwardRef<PlayerHandle, Props>(({ item, ...ev }, ref) => {
  const mx = useClient();
  const useAuthentication = useMediaAuthentication();
  const video = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string | undefined>(item.kind === 'file' ? item.url : undefined);
  const evRef = useRef(ev);
  evRef.current = ev;

  useImperativeHandle(ref, () => ({
    play: () => {
      video.current?.play().catch(() => undefined);
    },
    pause: () => video.current?.pause(),
    seek: (s) => {
      if (video.current) video.current.currentTime = s;
    },
    time: () => video.current?.currentTime ?? 0,
    duration: () => (Number.isFinite(video.current?.duration) ? video.current!.duration : 0),
    playing: () => !!video.current && !video.current.paused && !video.current.ended,
  }));

  // Uploads: download and decrypt the whole file first (big files take a while).
  useEffect(() => {
    if (item.kind !== 'upload' || !item.mxc) return;
    let alive = true;
    setSrc(undefined);
    loadMediaUrl(mx, { mxc: item.mxc, mimetype: item.mimetype ?? 'video/mp4', enc: item.enc }, useAuthentication)
      .then((u) => alive && setSrc(u))
      .catch(() => alive && evRef.current.onError("Couldn't load this upload."));
    return () => {
      alive = false;
    };
    // Not `item`: every pause or seek brings a new object for the same video, and loading it again would
    // start it from the beginning.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mx, item.id, useAuthentication]);

  useEffect(() => evRef.current.onTitle(item.title), [item.title]);

  if (!src) {
    return (
      <Box style={{ width: '100%', height: '100%', background: '#000' }} direction="Column" alignItems="Center" justifyContent="Center" gap="200">
        <Spinner size="400" />
        <Text size="T300" style={{ color: '#fff' }}>
          Loading the video…
        </Text>
      </Box>
    );
  }
  return (
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <video
      ref={video}
      src={src}
      controls
      playsInline
      style={{ ...frameStyle, background: '#000', objectFit: 'contain' }}
      onLoadedMetadata={() => evRef.current.onReady()}
      onPlay={() => evRef.current.onPlay()}
      onPause={() => {
        if (!video.current?.ended) evRef.current.onPause();
      }}
      onSeeked={() => evRef.current.onSeek(video.current?.currentTime ?? 0)}
      onEnded={() => evRef.current.onEnded()}
      onError={() => evRef.current.onError("This link didn't load as video or audio.")}
    />
  );
});

/** YouTube in a watch room: ad-free in the desktop app when it can, else YouTube's own player. */
const YouTubeChoice = forwardRef<PlayerHandle, Props>((props, ref) => {
  const adFree = useAdFree();
  const [failed, setFailed] = useState(false);
  if (adFree === undefined) return <Box style={{ width: '100%', height: '100%', background: '#000' }} />;
  if (adFree && !failed) return <AdFreeYouTubePlayer ref={ref} {...props} onGiveUp={() => setFailed(true)} />;
  return <YouTubePlayer ref={ref} {...props} />;
});

export const WatchPlayer = forwardRef<PlayerHandle, Props>((props, ref) => {
  const { item } = props;
  if (item.kind === 'youtube') return <YouTubeChoice key={item.id} ref={ref} {...props} />;
  if (item.kind === 'soundcloud') return <SoundCloudPlayer key={item.id} ref={ref} {...props} />;
  return <FilePlayer key={item.id} ref={ref} {...props} />;
});
