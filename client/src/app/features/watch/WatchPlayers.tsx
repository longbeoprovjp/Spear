// Spear: the three players a watch room can show, behind one small interface so the sync logic
// doesn't care which is active. YouTube uses its official IFrame API (privacy-enhanced
// youtube-nocookie host), SoundCloud its Widget API, and direct links / uploads a plain <video>.
// Spear never blocks or skips ads; YouTube's terms forbid that for apps using its player.
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Box, Spinner, Text } from 'folds';
import { useMatrixClient } from '../../hooks/useMatrixClient';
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
  const mx = useMatrixClient();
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
  }, [mx, item, useAuthentication]);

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

export const WatchPlayer = forwardRef<PlayerHandle, Props>((props, ref) => {
  const { item } = props;
  if (item.kind === 'youtube') return <YouTubePlayer key={item.id} ref={ref} {...props} />;
  if (item.kind === 'soundcloud') return <SoundCloudPlayer key={item.id} ref={ref} {...props} />;
  return <FilePlayer key={item.id} ref={ref} {...props} />;
});
