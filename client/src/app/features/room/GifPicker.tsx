// Spear: GIF picker for the message composer.
//   Search: KLIPY search through spear-api (KLIPY never sees the user; the GIF is downloaded via
//           our server and handed to the normal upload flow, so it's encrypted in E2EE rooms).
//   Saved:  animated images from the sticker packs available in this room (e.g. a "GIFs" pack
//           in the space's Emojis & Stickers settings); sent as stickers, no outside service.
//   Create: opens MediaMaker.tsx, which makes one from your own pictures or video.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, Chip, config, Input, Icon, Icons, Menu, Scroll, Spinner, Text, toRem } from 'folds';
import FocusTrap from 'focus-trap-react';
import { useClient } from '../../hooks/useClient';
import { useMediaAuthentication } from '../../hooks/useMediaAuthentication';
import { useRelevantImagePacks } from '../../hooks/useImagePacks';
import { ImageUsage, PackImageReader } from '../../plugins/custom-emoji';
import { mxcToHttp } from '../../../client/mxcToHttp';
import { stopPropagation } from '../../utils/keyboard';
import { downloadGif, GifResult, searchGifs } from '../../plugins/spear/api';

type Tab = 'search' | 'saved';

const TILE_HEIGHT = 110;

type GifPickerProps = {
  imagePackRooms: string[];
  onGifFile: (file: File) => void;
  onSavedSelect: (mxc: string, shortcode: string, label: string) => void;
  onCreate: () => void;
  requestClose: () => void;
};
export function GifPicker({
  imagePackRooms,
  onGifFile,
  onSavedSelect,
  onCreate,
  requestClose,
}: GifPickerProps) {
  const mx = useClient();
  const useAuthentication = useMediaAuthentication();
  const [tab, setTab] = useState<Tab>('search');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GifResult[]>([]);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [picking, setPicking] = useState<string>();
  const [error, setError] = useState<string>();
  const searchSeq = useRef(0);

  // Debounced search; empty query shows trending.
  useEffect(() => {
    if (tab !== 'search') return undefined;
    const seq = ++searchSeq.current;
    setHasNext(false);
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await searchGifs(mx, query.trim(), 1);
        if (seq !== searchSeq.current) return;
        setResults(res.results);
        setPage(1);
        setHasNext(res.has_next);
        setError(undefined);
      } catch (e) {
        if (seq === searchSeq.current) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (seq === searchSeq.current) setLoading(false);
      }
    }, 400);
    return () => {
      window.clearTimeout(timer);
      searchSeq.current += 1;
    };
  }, [mx, query, tab]);

  const loadMore = async () => {
    const seq = searchSeq.current;
    setLoading(true);
    try {
      const res = await searchGifs(mx, query.trim(), page + 1);
      if (seq !== searchSeq.current) return;
      setResults((r) => r.concat(res.results));
      setPage(res.page);
      setHasNext(res.has_next);
      setError(undefined);
    } catch (e) {
      if (seq === searchSeq.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === searchSeq.current) setLoading(false);
    }
  };

  const pick = async (gif: GifResult) => {
    setPicking(gif.id);
    try {
      onGifFile(await downloadGif(gif));
      requestClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPicking(undefined);
    }
  };

  const [packs] = useRelevantImagePacks(ImageUsage.Sticker, imagePackRooms);
  const saved: PackImageReader[] = useMemo(
    () =>
      packs
        .flatMap((pack) => pack.getImages(ImageUsage.Sticker))
        .filter((img) => img.info?.mimetype === 'image/gif'),
    [packs]
  );

  return (
    <FocusTrap
      focusTrapOptions={{
        initialFocus: false,
        onDeactivate: requestClose,
        clickOutsideDeactivates: true,
        escapeDeactivates: stopPropagation,
      }}
    >
      <Menu style={{ width: toRem(360) }}>
        <Box direction="Column" gap="200" style={{ padding: config.space.S300 }}>
          <Box gap="100">
            <Chip
              radii="Pill"
              variant={tab === 'search' ? 'Primary' : 'SurfaceVariant'}
              aria-pressed={tab === 'search'}
              onClick={() => setTab('search')}
            >
              <Text size="T200">Search</Text>
            </Chip>
            <Chip
              radii="Pill"
              variant={tab === 'saved' ? 'Primary' : 'SurfaceVariant'}
              aria-pressed={tab === 'saved'}
              onClick={() => setTab('saved')}
            >
              <Text size="T200">Saved</Text>
            </Chip>
            <Chip
              radii="Pill"
              variant="SurfaceVariant"
              before={<Icon size="50" src={Icons.Plus} />}
              onClick={() => {
                requestClose();
                onCreate();
              }}
            >
              <Text size="T200">Create</Text>
            </Chip>
          </Box>

          {tab === 'search' && (
            <>
              <Input
                size="300"
                variant="Background"
                placeholder="Search GIFs"
                value={query}
                autoFocus
                before={<Icon size="100" src={Icons.Search} />}
                after={loading ? <Spinner size="50" /> : undefined}
                onChange={(e) => setQuery(e.currentTarget.value)}
              />
              {error && (
                <Text size="T200" style={{ color: 'var(--tc-critical-normal, #c33)' }}>
                  {error}
                </Text>
              )}
              <Scroll size="300" hideTrack style={{ maxHeight: toRem(340) }}>
                <Box wrap="Wrap" gap="100">
                  {results.map((gif) => (
                    <button
                      key={gif.id}
                      type="button"
                      onClick={() => pick(gif)}
                      disabled={!!picking}
                      title={gif.title}
                      style={{
                        padding: 0,
                        border: 'none',
                        background: 'none',
                        cursor: 'pointer',
                        opacity: picking && picking !== gif.id ? 0.5 : 1,
                      }}
                    >
                      <img
                        src={gif.preview.url}
                        alt={gif.title}
                        loading="lazy"
                        height={TILE_HEIGHT}
                        style={{ height: TILE_HEIGHT, width: 'auto', maxWidth: toRem(330), borderRadius: 6 }}
                      />
                    </button>
                  ))}
                </Box>
                {hasNext && !loading && (
                  <Button size="300" variant="Secondary" fill="None" onClick={loadMore}>
                    <Text size="B300">Load more</Text>
                  </Button>
                )}
              </Scroll>
              <Text size="T200" priority="300">
                Search by KLIPY
              </Text>
            </>
          )}

          {tab === 'saved' && (
            <Scroll size="300" hideTrack style={{ maxHeight: toRem(380) }}>
              {saved.length === 0 ? (
                <Text size="T200" priority="300">
                  No saved GIFs yet. Make one with Create and press Save, or add GIFs to a sticker
                  pack in the space settings → Emojis & Stickers.
                </Text>
              ) : (
                <Box wrap="Wrap" gap="100">
                  {saved.map((img) => {
                    const src = mxcToHttp(mx.session.baseUrl, img.url, useAuthentication).url() ?? undefined;
                    const label = img.body || img.shortcode;
                    return (
                      <button
                        key={img.url + img.shortcode}
                        type="button"
                        title={label}
                        onClick={() => {
                          onSavedSelect(img.url, img.shortcode, label);
                          requestClose();
                        }}
                        style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer' }}
                      >
                        <img
                          src={src}
                          alt={label}
                          loading="lazy"
                          style={{ height: TILE_HEIGHT, width: 'auto', borderRadius: 6 }}
                        />
                      </button>
                    );
                  })}
                </Box>
              )}
            </Scroll>
          )}
        </Box>
      </Menu>
    </FocusTrap>
  );
}
