// Spear (private repo only): DeArrow titles and thumbnails for YouTube videos in watch rooms, from the
// SponsorBlock team's community database (dearrow.ajay.app; data under CC BY-NC-SA 4.0). Titles are asked by
// the first 4 hex digits of the video's SHA-256, so DeArrow never learns which video it is; a DeArrow
// thumbnail picture, when there is one, comes from their thumbnail server by video id.
import React, { useEffect, useState } from 'react';

export type Branding = { title?: string; thumb?: string };

const cache = new Map<string, Promise<Branding>>();

type Answer = Record<
  string,
  {
    titles?: { title: string; original: boolean; votes: number; locked: boolean }[];
    thumbnails?: { timestamp: number | null; original: boolean; votes: number; locked: boolean }[];
  }
>;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** DeArrow's pick: the best-ranked submission the community hasn't voted down (or one a moderator locked). */
async function fetchBranding(videoId: string): Promise<Branding> {
  const prefix = (await sha256Hex(videoId)).slice(0, 4);
  const res = await fetch(`https://sponsor.ajay.app/api/branding/${prefix}`, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (!res.ok) return {};
  const mine = ((await res.json()) as Answer)[videoId];
  if (!mine) return {};
  const ok = (x: { votes: number; locked: boolean }) => x.locked || x.votes >= 0;
  // Best first; when the top pick is "YouTube's original is fine", keep the original.
  const top = mine.titles?.find(ok);
  const t = top && !top.original ? top : undefined;
  const topThumb = mine.thumbnails?.find(ok);
  const th =
    topThumb && !topThumb.original && typeof topThumb.timestamp === 'number' ? topThumb : undefined;
  return {
    // A leading ">" tells DeArrow's own extension not to reformat the title; it isn't part of it.
    title: t?.title.replace(/^>\s*/, '').trim() || undefined,
    thumb: th
      ? `https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=${encodeURIComponent(
          videoId
        )}&time=${th.timestamp}`
      : undefined,
  };
}

export function useDeArrow(videoId?: string): Branding {
  const [b, setB] = useState<Branding>({});
  useEffect(() => {
    setB({}); // not the last video's title while this one's is fetched
    if (!videoId) return undefined;
    let alive = true;
    let p = cache.get(videoId);
    if (!p) {
      p = fetchBranding(videoId).catch(() => ({}));
      cache.set(videoId, p);
    }
    p.then((x) => alive && setB(x));
    return () => {
      alive = false;
    };
  }, [videoId]);
  return videoId ? b : {};
}

/** The DeArrow title when the community has one (YouTube's own on hover), else the fallback. */
export function DeArrowTitle({ videoId, fallback }: { videoId?: string; fallback: string }) {
  const { title } = useDeArrow(videoId);
  if (!title) return <span>{fallback}</span>;
  const original = fallback && fallback !== 'YouTube video' ? ` · on YouTube: ${fallback}` : '';
  return <span title={`Title from DeArrow${original}`}>{title}</span>;
}

/** A small thumbnail for a queued YouTube video: DeArrow's, else YouTube's own. */
export function DeArrowThumb({ videoId }: { videoId: string }) {
  const { thumb } = useDeArrow(videoId);
  const [failed, setFailed] = useState(false);
  const src =
    thumb && !failed
      ? thumb
      : `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      style={{
        width: '4.5rem',
        aspectRatio: '16 / 9',
        objectFit: 'cover',
        borderRadius: '4px',
        flexShrink: 0,
      }}
    />
  );
}
