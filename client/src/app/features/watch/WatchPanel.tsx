import { request, enc } from '../../plugins/spear/matrix';
import { useRoomMembersAPI } from '../../hooks/useRoomMembers';
import { uploadContent } from '../../plugins/spear/matrix';
// Spear: the Watch Together panel shown above the call in watch rooms. Only people in the room's
// call ("watchers") see the player and control it; everyone else is asked to join the call first.
// Watchers control playback:
// play/pause (from our bar or the player's own buttons), seeking (our bar; file and SoundCloud
// players also report their own seeks), skip, and a shared queue. Each browser follows the shared
// state from plugins/spear/watch.ts and nudges itself back in sync when it drifts.
import React, { ChangeEventHandler, FormEventHandler, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, Chip, color, config, Icon, IconButton, Icons, Input, Text } from 'folds';
import { useClient } from '../../hooks/useClient';
import { useCallMembers, useCallSession } from '../../hooks/useCall';
import { encryptFile, getMxIdLocalPart } from '../../utils/matrix';
import { inspectLink } from '../../plugins/spear/linkSafety';
import {
  addItem,
  expectedPosition,
  MAX_QUEUE,
  newItemId,
  parseWatchUrl,
  QUEUE_FULL,
  useWatchSync,
  WatchItem,
} from '../../plugins/spear/watch';
import { PlayerHandle, WatchPlayer } from './WatchPlayers';
import { DeArrowThumb, DeArrowTitle } from './dearrow';

const KIND_LABEL: Record<WatchItem['kind'], string> = {
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
  file: 'Link',
  upload: 'Upload',
};

const clock = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60).toString().padStart(2, '0');
  return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

// The cleanup bot (api/src/watch.rs) deletes the room once everyone has left the call. It has to
// be in the room to see that, so whoever opens a watch room invites it if it isn't there yet.
function useInviteCleanupBot(room: string) {
  const members = useRoomMembersAPI();
  const mx = useClient();
  useEffect(() => {
    let cancelled = false;
    fetch('/api/watch/bot', { headers: { Authorization: `Bearer ${mx.session.accessToken ?? ''}` } })
      .then((res) => (res.ok ? res.json() : undefined))
      .then((body) => {
        const bot: unknown = body?.user_id;
        if (cancelled || typeof bot !== 'string') return;
        const membership = members.getMembership(bot);
        if (membership === 'join' || membership === 'invite') return;
        request(mx, 'POST', '/rooms/' + enc(room) + '/invite', {user_id: bot}).catch(() => undefined);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [mx, room]);
}

function WatchPlayerPanel({ room, isWatcher }: { room: string; isWatcher: (userId: string) => boolean }) {
  const members = useRoomMembersAPI();
  const mx = useClient();
  const me = mx.session.userId;
  const { state, update, latest, catchUp } = useWatchSync(mx, room, isWatcher);
  const player = useRef<PlayerHandle>(null);
  const ready = useRef(false);
  const quietUntil = useRef(0);
  const lastSeekAt = useRef(0);
  const [title, setTitle] = useState<string>();
  const [now, setNow] = useState({ time: 0, duration: 0, playing: false });
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState<string>();
  const [sendError, setSendError] = useState<string>();
  const [scrub, setScrub] = useState<number>();
  const [upload, setUpload] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);

  const item = state?.item ?? null;
  const quiet = () => Date.now() < quietUntil.current;
  const hush = (ms = 1500) => {
    quietUntil.current = Date.now() + ms;
  };
  const name = (userId: string) => members.getName(userId) ?? getMxIdLocalPart(userId) ?? userId;

  // Follow the shared state: play/pause, and seek when more than a little off.
  const follow = useCallback(() => {
    const s = latest.current;
    const p = player.current;
    if (!s?.item || !p || !ready.current) return;
    const want = expectedPosition(s);
    if (s.playing && !p.playing()) {
      hush();
      p.play();
    } else if (!s.playing && p.playing()) {
      hush();
      p.pause();
    }
    const off = Math.abs(p.time() - want);
    if (off > (s.playing ? 1.5 : 0.6) && Date.now() - lastSeekAt.current > 4000) {
      lastSeekAt.current = Date.now();
      hush();
      p.seek(want);
    }
  }, [latest]);

  useEffect(() => {
    setError(undefined);
    follow();
  }, [state, follow]);

  useEffect(() => {
    ready.current = false;
    setTitle(undefined);
  }, [item?.id]);

  // Once a second: keep in sync, update the clock, notice when the browser blocked autoplay.
  useEffect(() => {
    let behindSince = 0;
    const t = window.setInterval(() => {
      follow();
      const p = player.current;
      const s = latest.current;
      if (!p) return;
      const playing = p.playing();
      setNow({ time: p.time(), duration: p.duration(), playing });
      if (s?.playing && ready.current && !playing) {
        behindSince = behindSince || Date.now();
        setBlocked(Date.now() - behindSince > 3000);
      } else {
        behindSince = 0;
        setBlocked(false);
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [follow, latest]);

  const position = () => player.current?.time() ?? (state ? expectedPosition(state) : 0);

  const change = (patch: Parameters<typeof update>[0], onFailure?: () => void) => {
    setSendError(undefined);
    update(patch).catch(() => {
      setSendError("That didn't reach the others: the chat server didn't answer. Please try again.");
      onFailure?.();
    });
  };

  const playItem = (next: WatchItem, queue = latest.current?.queue ?? []) =>
    change({ item: next, queue: queue.filter((q) => q.id !== next.id), position: next.start ?? 0, playing: true });

  const add = (next: WatchItem, now2 = false, onFailure?: () => void) => {
    const patch = addItem(latest.current, next, now2);
    if (!patch) return false;
    change(patch, onFailure);
    return true;
  };

  const skip = () => {
    const [next, ...rest] = state?.queue ?? [];
    if (next) playItem(next, rest);
    else change({ item: null, queue: [], playing: false, position: 0 });
  };

  // Events from the player: anything not caused by us following the shared state is a user action.
  const events = {
    onReady: () => {
      ready.current = true;
      follow();
    },
    onPlay: () => {
      if (!quiet() && latest.current && !latest.current.playing) change({ playing: true, position: position() });
    },
    onPause: () => {
      if (!quiet() && latest.current?.playing) change({ playing: false, position: position() });
    },
    onSeek: (t: number) => {
      const s = latest.current;
      if (!quiet() && s && Math.abs(t - expectedPosition(s)) > 2) change({ position: t });
    },
    onEnded: () => {
      const s = latest.current;
      if (!s?.item) return;
      const { seq } = s;
      const endedId = s.item.id;
      // Everyone notices the end; wait a moment so usually just one person moves the queue on.
      window.setTimeout(() => {
        const cur = latest.current;
        if (cur && cur.seq === seq && cur.item?.id === endedId) {
          const [next, ...rest] = cur.queue;
          // Not undone when sending fails: going back would play the end of this one again and again.
          const patch = next ? addItem({ ...cur, queue: rest }, next, true) : { playing: false, position: 0, item: null };
          if (patch) update(patch, false).catch(() => undefined);
        }
      }, 300 + Math.random() * 1200);
    },
    onTitle: setTitle,
    onError: setError,
  };

  const submitLink: FormEventHandler<HTMLFormElement> = (evt) => {
    evt.preventDefault();
    const form = evt.currentTarget;
    const input = form.elements.namedItem('watchUrl') as HTMLInputElement;
    const playNow = (evt.nativeEvent as SubmitEvent).submitter?.getAttribute('data-now') === '1';
    const parsed = parseWatchUrl(input.value, me);
    if (typeof parsed === 'string') {
      setError(parsed);
      return;
    }
    if (parsed.kind === 'file') {
      const verdict = inspectLink(parsed.url ?? '');
      if (verdict.blocked || verdict.reasons.length > 0) {
        setError(`Not added, the link looks risky: ${verdict.reasons.join(' ')}`);
        return;
      }
    }
    setError(undefined);
    const link = input.value;
    const added = add(parsed, playNow, () => {
      if (!input.value) input.value = link;
    });
    if (added) input.value = '';
    else setError(QUEUE_FULL);
  };

  const pickFile: ChangeEventHandler<HTMLInputElement> = async (evt) => {
    const file = evt.target.files?.[0];
    evt.target.value = '';
    if (!file) return;
    const s = latest.current;
    if (s?.item && s.queue.length >= MAX_QUEUE) {
      setError(QUEUE_FULL);
      return;
    }
    setError(undefined);
    try {
      setUpload('Preparing…');
      const encrypted = mx.encryptedRooms.read.has(room) ? await encryptFile(file) : undefined;
      const res = await uploadContent(mx, encrypted?.file ?? file, {
        name: file.name,
        type: encrypted ? 'application/octet-stream' : file.type,
        includeFilename: false,
        progressHandler: ({ loaded, total }: { loaded: number; total: number }) =>
          setUpload(`Uploading ${Math.round((loaded / total) * 100)}%`),
      });
      const mxc = res.content_uri;
      // So the cleanup bot deletes the file together with the room (it can't read encrypted rooms).
      fetch('/api/watch/uploads', {
        method: 'POST',
        headers: { Authorization: `Bearer ${mx.session.accessToken ?? ''}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ room_id: room, mxc }),
      }).catch(() => undefined);
      await catchUp();
      const added = add({
        id: newItemId(),
        kind: 'upload',
        title: file.name,
        by: me,
        mxc,
        mimetype: file.type || 'video/mp4',
        enc: encrypted ? { ...encrypted.encInfo, url: mxc } : undefined,
      });
      if (!added) setError(QUEUE_FULL);
    } catch (e) {
      setError(`Upload failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setUpload(undefined);
    }
  };

  const shownTime = scrub ?? now.time;

  // Spear: the player takes whatever height is left and shrinks first, so the controls and the
  // link box below it always stay on screen (a fixed 16:9 player pushed them out of view on
  // shorter windows). The players letterbox their content inside it.
  return (
    <Box direction="Column" gap="300" grow="Yes" style={{ padding: config.space.S300, minHeight: 0, overflowY: 'auto' }}>
      <div
        style={{
          position: 'relative',
          width: '100%',
          flex: '1 1 0',
          minHeight: '10rem',
          background: '#000',
          borderRadius: config.radii.R400,
          overflow: 'hidden',
        }}
      >
        {item ? (
          <WatchPlayer ref={player} item={item} {...events} />
        ) : (
          <Box style={{ width: '100%', height: '100%' }} direction="Column" alignItems="Center" justifyContent="Center" gap="200">
            <Icon size="600" src={Icons.Play} style={{ color: '#fff', opacity: 0.6 }} />
            <Text size="T300" style={{ color: '#fff', opacity: 0.8 }} align="Center">
              {state ? 'Paste a YouTube, SoundCloud or video link below to watch together.' : 'Loading…'}
            </Text>
          </Box>
        )}
        {blocked && (
          <Box style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.6)' }} alignItems="Center" justifyContent="Center">
            <Button
              variant="Primary"
              onClick={() => {
                hush();
                player.current?.play();
              }}
            >
              <Text size="B400">Click to join playback</Text>
            </Button>
          </Box>
        )}
      </div>

      {item && (
        <Box direction="Column" gap="100" shrink="No">
          <Box alignItems="Center" gap="200">
            <IconButton
              size="300"
              radii="300"
              variant="Primary"
              aria-label={state?.playing ? 'Pause for everyone' : 'Play for everyone'}
              onClick={() => change({ playing: !state?.playing, position: position() })}
            >
              <Icon size="100" src={state?.playing ? Icons.Pause : Icons.Play} filled />
            </IconButton>
            <Text size="T200" style={{ fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
              {clock(shownTime)} / {clock(now.duration)}
            </Text>
            <input
              type="range"
              aria-label="Seek for everyone"
              min={0}
              max={Math.max(1, Math.floor(now.duration))}
              step={1}
              value={Math.min(Math.floor(shownTime), Math.max(1, Math.floor(now.duration)))}
              disabled={!now.duration}
              onChange={(e) => setScrub(Number(e.currentTarget.value))}
              onPointerUp={() => {
                if (scrub === undefined) return;
                hush();
                player.current?.seek(scrub);
                change({ position: scrub });
                setScrub(undefined);
              }}
              onKeyUp={() => {
                if (scrub === undefined) return;
                change({ position: scrub });
                setScrub(undefined);
              }}
              // index.css takes the bar away from every input; without it there is only a dot.
              style={{ flexGrow: 1, minWidth: 0, appearance: 'auto' }}
            />
            <IconButton size="300" radii="300" variant="Secondary" aria-label="Skip to next" onClick={skip}>
              <Icon size="100" src={Icons.ArrowRight} />
            </IconButton>
          </Box>
          <Text size="T200" priority="300" truncate>
            {KIND_LABEL[item.kind]} ·{' '}
            <b>
              <DeArrowTitle videoId={item.kind === 'youtube' ? item.videoId : undefined} fallback={title ?? item.title} />
            </b>{' '}
            · added by {name(item.by)}
            {state && state.by && state.seq > 0 ? ` · last change by ${name(state.by)}` : ''}
          </Text>
        </Box>
      )}

      {error && (
        <Text size="T200" style={{ color: color.Critical.Main, flexShrink: 0 }}>
          {error}
        </Text>
      )}
      {sendError && (
        <Text size="T200" style={{ color: color.Critical.Main, flexShrink: 0 }}>
          {sendError}
        </Text>
      )}

      <Box as="form" onSubmit={submitLink} gap="200" alignItems="Center" wrap="Wrap" shrink="No">
        {/* Column, so the input stretches across the whole box instead of its natural width. */}
        <Box grow="Yes" direction="Column" style={{ minWidth: '14rem' }}>
          <Input name="watchUrl" size="400" radii="300" variant="Background" outlined placeholder="Paste a YouTube, SoundCloud or video link" autoComplete="off" required />
        </Box>
        <Button type="submit" size="400" radii="300" variant="Primary" data-now="1">
          <Text size="B400">Play now</Text>
        </Button>
        <Button type="submit" size="400" radii="300" variant="Secondary" fill="Soft">
          <Text size="B400">Add to queue</Text>
        </Button>
        <input ref={fileInput} type="file" accept="video/*,audio/*" hidden onChange={pickFile} />
        <Button type="button" size="400" radii="300" variant="Secondary" fill="Soft" disabled={!!upload} onClick={() => fileInput.current?.click()}>
          <Text size="B400">{upload ?? 'Upload a video'}</Text>
        </Button>
      </Box>

      {state && state.queue.length > 0 && (
        <Box direction="Column" gap="100" shrink="No">
          <Text size="L400">Up next</Text>
          {state.queue.map((q, i) => (
            <Box
              key={q.id}
              alignItems="Center"
              gap="200"
              style={{ padding: `${config.space.S100} ${config.space.S200}`, borderRadius: config.radii.R300, background: color.SurfaceVariant.Container }}
            >
              <Text size="T200" style={{ width: '1.5rem', flexShrink: 0 }} priority="300">
                {i + 1}
              </Text>
              {q.kind === 'youtube' && q.videoId && <DeArrowThumb videoId={q.videoId} />}
              <Box grow="Yes" direction="Column" style={{ minWidth: 0 }}>
                <Text size="T300" truncate>
                  <DeArrowTitle videoId={q.kind === 'youtube' ? q.videoId : undefined} fallback={q.title} />
                </Text>
                <Text size="T200" priority="300" truncate>
                  {KIND_LABEL[q.kind]} · added by {name(q.by)}
                </Text>
              </Box>
              <Chip radii="Pill" variant="Secondary" onClick={() => playItem(q)}>
                <Text size="T200">Play now</Text>
              </Chip>
              <IconButton size="300" radii="300" variant="Surface" aria-label="Remove from queue" onClick={() => change({ queue: state.queue.filter((x) => x.id !== q.id) })}>
                <Icon size="50" src={Icons.Cross} />
              </IconButton>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}

export function WatchPanel({ roomId: room }: { roomId: string }) {
  const mx = useClient();
  const callMembers = useCallMembers(useCallSession(room));
  const me = mx.session.userId;
  const myDevice = mx.session.deviceId;
  // Legacy call.member events store the device id in event content.
  const watching = callMembers.some((m) => m.userId === me && myDevice === (m.deviceId ?? (m.event.content as { device_id?: string }).device_id));
  const watcherIds = useMemo(() => new Set(callMembers.map((m) => m.userId)), [callMembers]);
  const isWatcher = useCallback((userId: string) => watcherIds.has(userId), [watcherIds]);
  useInviteCleanupBot(room);

  if (!watching) {
    return (
      <Box grow="Yes" style={{ padding: config.space.S300, minHeight: 0 }}>
        <Box
          grow="Yes"
          direction="Column"
          alignItems="Center"
          justifyContent="Center"
          gap="200"
          style={{ background: '#000', borderRadius: config.radii.R400, minHeight: '10rem' }}
        >
          <Icon size="600" src={Icons.Play} style={{ color: '#fff', opacity: 0.6 }} />
          <Text size="T300" style={{ color: '#fff', opacity: 0.8 }} align="Center">
            Join the call below to watch together.
          </Text>
        </Box>
      </Box>
    );
  }
  return <WatchPlayerPanel key={room} room={room} isWatcher={isWatcher} />;
}
