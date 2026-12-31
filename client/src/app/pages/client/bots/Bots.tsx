import { joinRoom, joined as isJoined } from '../../../plugins/spear/matrix';
import { displayName } from '../../../plugins/spear/matrix';
// Spear: Bots page (layout: SpearSidePage). In the dark left column, pick a kind of bot from the
// dropdown and fill in its form; in the middle, your bots and the ones others share. Each tracker is its
// own room where the bot posts alerts. "Only me" rooms contain just you and the
// bot (only the bot can invite); shared ones are listed here and in the Bots space for anyone to
// join. Server side: api/src/bots.rs.
import React, { FormEventHandler, useCallback, useEffect, useState } from 'react';
import { Box, Button, Chip, color, config, Icon, Icons, Input, Spinner, Text } from 'folds';
import type { ClientContext as MatrixClient } from '../../../../client/context';
import { SpearSidePage } from '../SpearSidePage';
import { SequenceCard } from '../../../components/sequence-card';
import { ScreenSize, useScreenSizeContext } from '../../../hooks/useScreenSize';
import { optionStyle, selectStyle } from '../gallery/Gallery';
import { useClient } from '../../../hooks/useClient';
import { useRoomNavigate } from '../../../hooks/useRoomNavigate';
import { getMxIdLocalPart } from '../../../utils/matrix';
import { UnreadBadge } from '../../../components/unread-badge';
import { roomToNotificationsAtom } from '../../../state/room/roomToNotifications';
import { getRoomTotalNotifications, useRoomNotifications } from '../../../state/hooks/roomNotifications';

import {
  BotKind,
  BotsOverview,
  BotVisibility,
  createTracker,
  deleteTracker,
  getBots,
  joinTracker,
  Tracker,
  updateTracker,
} from '../../../plugins/spear/api';

/** Unread count of a bot's room, shown next to its name (its room isn't in the sidebar). */
function RoomUnread({ roomId }: { roomId: string }) {
  const unread = getRoomTotalNotifications(useRoomNotifications(roomId, roomToNotificationsAtom));
  if (!unread || unread.count === 0) return null;
  return <UnreadBadge highlight={unread.highlight} count={unread.count} />;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const KIND_LABEL: Record<string, string> = { steam: 'Steam', web: 'Web page', changes: 'Page changes' };

/** How often the page change bot checks, in minutes (the server accepts only these). */
const CHANGES_EVERY: { minutes: string; label: string }[] = [
  { minutes: '15', label: '15 min' },
  { minutes: '60', label: 'Hourly' },
  { minutes: '360', label: 'Every 6 h' },
  { minutes: '1440', label: 'Daily' },
];

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** One line under a bot's name: what kind it is and what it watches. */
function describe(t: Tracker): string {
  const kind = KIND_LABEL[t.kind] ?? t.kind;
  if (t.kind === 'steam' && t.config.persona) return `${kind} · tracking ${t.config.persona}`;
  if (t.kind === 'web' && t.config.url && t.config.keyword) {
    const when = t.config.when === 'disappears' ? 'gone from' : 'on';
    return `${kind} · “${t.config.keyword}” ${when} ${hostOf(t.config.url)}`;
  }
  if (t.kind === 'changes' && t.config.url) {
    const part = t.config.selector ? ` (${t.config.selector})` : '';
    return `${kind} · ${hostOf(t.config.url)}${part}`;
  }
  return kind;
}

const userName = (mx: MatrixClient, userId: string) =>
  displayName(mx, userId) || getMxIdLocalPart(userId) || userId;

/** Join the tracker's room if needed (asking the bot for an invite), then open it. */
async function openTrackerRoom(mx: MatrixClient, t: Tracker): Promise<void> {
  const membership = isJoined(mx, t.room_id) ? 'join' :
    mx.state.invite.create.read.some(({roomId}) => roomId === t.room_id) ? 'invite' : undefined;
  if (membership === 'join') return;
  if (membership !== 'invite') await joinTracker(mx, t.id);
  await joinRoom(mx, t.room_id);
}

function VisibilityPicker({
  value,
  onChange,
  disabled,
}: {
  value: BotVisibility;
  onChange: (v: BotVisibility) => void;
  disabled?: boolean;
}) {
  return (
    <Box gap="200" wrap="Wrap">
      <Chip
        radii="Pill"
        variant={value === 'private' ? 'Primary' : 'Secondary'}
        aria-pressed={value === 'private'}
        onClick={() => !disabled && onChange('private')}
        before={<Icon size="50" src={Icons.Lock} />}
      >
        <Text size="T200">Only me</Text>
      </Chip>
      <Chip
        radii="Pill"
        variant={value === 'shared' ? 'Primary' : 'Secondary'}
        aria-pressed={value === 'shared'}
        onClick={() => !disabled && onChange('shared')}
        before={<Icon size="50" src={Icons.Globe} />}
      >
        <Text size="T200">Everyone can join</Text>
      </Chip>
    </Box>
  );
}

function SetupForm({ bot, onDone }: { bot: BotKind; onDone: (t: Tracker) => void }) {
  const mx = useClient();
  const [visibility, setVisibility] = useState<BotVisibility>('private');
  const [webWhen, setWebWhen] = useState<'appears' | 'disappears'>('appears');
  const [changesEvery, setChangesEvery] = useState('60');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit: FormEventHandler<HTMLFormElement> = async (evt) => {
    evt.preventDefault();
    const form = evt.currentTarget;
    const field = (n: string) => (form.elements.namedItem(n) as HTMLInputElement | null)?.value.trim() ?? '';
    const steam = bot.kind === 'steam';
    const name = field('botName');
    let kindConfig: Record<string, string> = { profile: field('steamProfile') };
    if (bot.kind === 'web') kindConfig = { url: field('webUrl'), keyword: field('webKeyword'), when: webWhen };
    if (bot.kind === 'changes') kindConfig = { url: field('changesUrl'), selector: field('changesSelector'), every: changesEvery };
    setBusy(true);
    setError(undefined);
    try {
      // Steam bots: the server names them after you and makes them open to everyone.
      const t = await createTracker(mx, {
        kind: bot.kind,
        name: steam ? '' : name,
        visibility: steam ? 'shared' : visibility,
        config: kindConfig,
      });
      await joinRoom(mx, t.room_id).catch(() => undefined);
      onDone(t);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box as="form" onSubmit={submit} direction="Column" gap="300">
      {bot.kind !== 'steam' && (
        <>
          <Box direction="Column" gap="100">
            <Text size="L400">Name your bot</Text>
            <Input name="botName" size="400" radii="300" variant="SurfaceVariant" maxLength={40} placeholder="e.g. GPU restock" required disabled={busy} />
          </Box>
          <Box direction="Column" gap="100">
            <Text size="L400">Who can see it</Text>
            <VisibilityPicker value={visibility} onChange={setVisibility} disabled={busy} />
            <Text size="T200" priority="300">
              {visibility === 'private'
                ? 'A private room with just you and the bot. Nobody else can see or join it.'
                : 'Listed on this page for everyone; anyone on the server can join to see its alerts.'}
            </Text>
          </Box>
        </>
      )}
      {bot.kind === 'steam' && (
        <Box direction="Column" gap="100">
          <Text size="L400">Steam profile to track</Text>
          <Input
            name="steamProfile"
            size="400"
            radii="300"
            variant="SurfaceVariant"
            placeholder="https://steamcommunity.com/id/yourname"
            required
            disabled={busy}
          />
          <Text size="T200" priority="300">
            Paste a Steam profile link. In Steam, the profile and <b>Game details</b> must be set to Public
            (Edit Profile → Privacy Settings).
          </Text>
        </Box>
      )}
      {bot.kind === 'web' && (
        <>
          <Box direction="Column" gap="100">
            <Text size="L400">Page to watch</Text>
            <Input name="webUrl" size="400" radii="300" variant="SurfaceVariant" placeholder="https://shop.example/item" required disabled={busy} />
          </Box>
          <Box direction="Column" gap="100">
            <Text size="L400">Word or phrase</Text>
            <Input name="webKeyword" size="400" radii="300" variant="SurfaceVariant" maxLength={100} placeholder="e.g. in stock" required disabled={busy} />
            <Text size="T200" priority="300">
              Upper and lower case don&apos;t matter.
            </Text>
          </Box>
          <Box direction="Column" gap="100">
            <Text size="L400">Post when it</Text>
            <Box gap="200" wrap="Wrap">
              {(['appears', 'disappears'] as const).map((w) => (
                <Chip
                  key={w}
                  radii="Pill"
                  variant={webWhen === w ? 'Primary' : 'Secondary'}
                  aria-pressed={webWhen === w}
                  onClick={() => !busy && setWebWhen(w)}
                >
                  <Text size="T200">{w === 'appears' ? 'Shows up' : 'Goes away'}</Text>
                </Chip>
              ))}
            </Box>
            <Text size="T200" priority="300">
              Checked every 15 minutes. Works on pages that show their text without logging in; shops that
              load everything with scripts, or block bots, may not work. The bot tells you when you create it.
            </Text>
          </Box>
        </>
      )}
      {bot.kind === 'changes' && (
        <>
          <Box direction="Column" gap="100">
            <Text size="L400">Page to watch</Text>
            <Input name="changesUrl" size="400" radii="300" variant="SurfaceVariant" placeholder="https://shop.example/item" required disabled={busy} />
          </Box>
          <Box direction="Column" gap="100">
            <Text size="L400">Only this part (optional)</Text>
            <Input name="changesSelector" size="400" radii="300" variant="SurfaceVariant" maxLength={200} placeholder="e.g. .price or #stock" disabled={busy} />
            <Text size="T200" priority="300">
              A CSS selector, to ignore ads and dates elsewhere on the page. Leave empty to watch the whole page.
            </Text>
          </Box>
          <Box direction="Column" gap="100">
            <Text size="L400">Check</Text>
            <Box gap="200" wrap="Wrap">
              {CHANGES_EVERY.map((e) => (
                <Chip
                  key={e.minutes}
                  radii="Pill"
                  variant={changesEvery === e.minutes ? 'Primary' : 'Secondary'}
                  aria-pressed={changesEvery === e.minutes}
                  onClick={() => !busy && setChangesEvery(e.minutes)}
                >
                  <Text size="T200">{e.label}</Text>
                </Chip>
              ))}
            </Box>
            <Text size="T200" priority="300">
              The bot posts the lines that changed. Works on pages that show their text without logging in;
              pages that load everything with scripts may not work.
            </Text>
          </Box>
        </>
      )}
      {error && (
        <Text size="T200" style={{ color: color.Critical.Main }}>
          {error}
        </Text>
      )}
      <Box gap="200">
        <Button
          type="submit"
          size="400"
          radii="300"
          variant="Primary"
          disabled={busy}
          before={busy ? <Spinner size="100" variant="Primary" fill="Solid" /> : undefined}
        >
          <Text size="B400">Create</Text>
        </Button>
      </Box>
    </Box>
  );
}

function MyTrackerRow({ t, onChanged }: { t: Tracker; onChanged: () => void }) {
  const mx = useClient();
  const { navigateRoom } = useRoomNavigate();
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const steam = t.kind === 'steam';
  const [error, setError] = useState<string>();

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const rename: FormEventHandler<HTMLFormElement> = (evt) => {
    evt.preventDefault();
    const name = (evt.currentTarget.elements.namedItem('newName') as HTMLInputElement).value;
    run(async () => {
      await updateTracker(mx, t.id, { name });
      setRenaming(false);
    });
  };

  return (
    <Box direction="Column" gap="200" style={{ padding: `${config.space.S300} 0` }}>
      <Box alignItems="Center" gap="300" wrap="Wrap">
        <Box grow="Yes" direction="Column" style={{ minWidth: '10rem' }}>
          <Box alignItems="Center" gap="200">
            <Text size="T400" truncate>
              <b>{t.name}</b>
            </Text>
            <RoomUnread roomId={t.room_id} />
          </Box>
          <Text size="T200" priority="300" truncate>
            {describe(t)}
            {' · '}
            {t.visibility === 'private' ? 'Only me' : 'Shared'}
            {t.paused ? ' · Paused' : ''}
          </Text>
        </Box>
        <Box gap="100" wrap="Wrap">
          <Button size="300" radii="300" variant="Primary" disabled={busy} onClick={() => run(async () => { await openTrackerRoom(mx, t); navigateRoom(t.room_id); })}>
            <Text size="B300">Open</Text>
          </Button>
          {/* Steam bots are named after their owner and open to everyone: no renaming, and only
              Share for one made private before that rule. */}
          {!steam && (
            <Button size="300" radii="300" variant="Secondary" fill="Soft" disabled={busy} onClick={() => setRenaming((v) => !v)}>
              <Text size="B300">Rename</Text>
            </Button>
          )}
          {(!steam || t.visibility === 'private') && (
            <Button
              size="300"
              radii="300"
              variant="Secondary"
              fill="Soft"
              disabled={busy}
              onClick={() => run(() => updateTracker(mx, t.id, { visibility: t.visibility === 'private' ? 'shared' : 'private' }))}
            >
              <Text size="B300">{t.visibility === 'private' ? 'Share' : 'Make private'}</Text>
            </Button>
          )}
          <Button size="300" radii="300" variant="Secondary" fill="Soft" disabled={busy} onClick={() => run(() => updateTracker(mx, t.id, { paused: !t.paused }))}>
            <Text size="B300">{t.paused ? 'Resume' : 'Pause'}</Text>
          </Button>
          <Button size="300" radii="300" variant="Critical" fill="Soft" disabled={busy} onClick={() => setConfirmDelete(true)}>
            <Text size="B300">Delete</Text>
          </Button>
        </Box>
      </Box>
      {renaming && (
        <Box as="form" onSubmit={rename} gap="200" alignItems="Center">
          <Box grow="Yes">
            <Input name="newName" size="300" radii="300" variant="Background" defaultValue={t.name} maxLength={40} required autoFocus />
          </Box>
          <Button type="submit" size="300" radii="300" variant="Primary" disabled={busy}>
            <Text size="B300">Save</Text>
          </Button>
        </Box>
      )}
      {confirmDelete && (
        <Box gap="200" alignItems="Center" wrap="Wrap">
          <Text size="T300">Delete “{t.name}”? Its room closes for everyone.</Text>
          <Button size="300" radii="300" variant="Critical" disabled={busy} onClick={() => run(() => deleteTracker(mx, t.id))}>
            <Text size="B300">Delete</Text>
          </Button>
          <Button size="300" radii="300" variant="Secondary" fill="Soft" onClick={() => setConfirmDelete(false)}>
            <Text size="B300">Keep</Text>
          </Button>
        </Box>
      )}
      {t.visibility === 'shared' && !steam && !busy && (
        <Text size="T200" priority="300">
          Making it private removes everyone else from its room.
        </Text>
      )}
      {error && (
        <Text size="T200" style={{ color: color.Critical.Main }}>
          {error}
        </Text>
      )}
    </Box>
  );
}

function SharedTrackerRow({ t }: { t: Tracker }) {
  const mx = useClient();
  const { navigateRoom } = useRoomNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const joined = isJoined(mx, t.room_id);

  const open = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await openTrackerRoom(mx, t);
      navigateRoom(t.room_id);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box direction="Column" gap="100" style={{ padding: `${config.space.S300} 0` }}>
      <Box alignItems="Center" gap="300">
        <Box grow="Yes" direction="Column" style={{ minWidth: 0 }}>
          <Box alignItems="Center" gap="200">
            <Text size="T400" truncate>
              <b>{t.name}</b>
            </Text>
            <RoomUnread roomId={t.room_id} />
          </Box>
          <Text size="T200" priority="300" truncate>
            {describe(t)} · set up by {userName(mx, t.owner)}
            {t.paused ? ' · Paused' : ''}
          </Text>
        </Box>
        <Button size="300" radii="300" variant={joined ? 'Secondary' : 'Primary'} disabled={busy} onClick={open}>
          <Text size="B300">{joined ? 'Open' : 'Join'}</Text>
        </Button>
      </Box>
      {error && (
        <Text size="T200" style={{ color: color.Critical.Main }}>
          {error}
        </Text>
      )}
    </Box>
  );
}

export function Bots() {
  const mx = useClient();
  const { navigateRoom, navigateSpace } = useRoomNavigate();
  const [openingSpace, setOpeningSpace] = useState(false);
  const mobile = useScreenSizeContext() === ScreenSize.Mobile;
  const [data, setData] = useState<BotsOverview>();
  const [error, setError] = useState<string>();
  const [kind, setKind] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      setData(await getBots(mx));
      setError(undefined);
    } catch (e) {
      setError(errText(e));
    }
  }, [mx]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // The dropdown starts on the first bot that can be set up.
  const chosen: BotKind | undefined =
    data?.catalog.find((b) => b.kind === kind) ?? data?.catalog.find((b) => b.available) ?? data?.catalog[0];
  const full = !!data && data.mine.length >= data.max_per_user;

  const card = (children: React.ReactNode) => (
    <SequenceCard variant="SurfaceVariant" direction="Column" style={{ padding: `${config.space.S200} ${config.space.S400}` }}>
      {children}
    </SequenceCard>
  );

  const addBot = (
    <Box direction="Column" gap="400">
      <Text size="T300" priority="300">
        Set up a bot to keep an eye on something for you. Each one gets its own room where it posts alerts.
      </Text>
      {data && !data.ready && (
        <Text size="T300" priority="300">
          Bots aren&apos;t switched on for this server yet.
        </Text>
      )}
      {/* The Bots space (shared bots' rooms) isn't in the sidebar; this is the way in. Anyone can
          join it, so join first if needed. */}
      {data?.space_id && (
        <Button
          size="400"
          radii="300"
          variant="Secondary"
          fill="Soft"
          disabled={openingSpace}
          before={openingSpace ? <Spinner size="100" /> : <Icon size="100" src={Icons.Space} />}
          onClick={async () => {
            const spaceId = data.space_id as string;
            setOpeningSpace(true);
            try {
              if (!isJoined(mx, spaceId)) await joinRoom(mx, spaceId);
              navigateSpace(spaceId);
            } catch (e) {
              setError(errText(e));
            } finally {
              setOpeningSpace(false);
            }
          }}
          style={{ justifyContent: 'flex-start' }}
        >
          <Text size="B400">Bots space</Text>
        </Button>
      )}
      {data && chosen && (
        <Box direction="Column" gap="300">
          <Box direction="Column" gap="100">
            <Text as="label" htmlFor="bots-kind" size="L400">
              Add a bot
            </Text>
            <select id="bots-kind" value={chosen.kind} onChange={(e) => setKind(e.currentTarget.value)} style={selectStyle}>
              {data.catalog.map((b) => (
                <option style={optionStyle} key={b.kind} value={b.kind}>
                  {b.name}
                  {b.available ? '' : ' (not available)'}
                </option>
              ))}
            </select>
            <Text size="T200" priority="300">
              {chosen.description}
            </Text>
          </Box>
          {!chosen.available && (
            <Text size="T300" priority="300">
              This bot isn&apos;t set up on this server yet.
            </Text>
          )}
          {chosen.available && full && (
            <Text size="T300" priority="300">
              You have {data.max_per_user} bots, the most allowed. Delete one to add another.
            </Text>
          )}
          {chosen.available && !full && (
            <SetupForm
              key={chosen.kind}
              bot={chosen}
              onDone={(t) => {
                refresh();
                navigateRoom(t.room_id);
              }}
            />
          )}
        </Box>
      )}
    </Box>
  );

  const lists = (
    <Box direction="Column" gap="500">
      {error && (
        <Text size="T300" style={{ color: color.Critical.Main }}>
          {error}
        </Text>
      )}
      {!data && !error && <Spinner />}
      {data && (
        <Box direction="Column" gap="200">
          <Text size="L400">
            Your bots ({data.mine.length}/{data.max_per_user})
          </Text>
          {card(
            data.mine.length === 0 ? (
              <Text size="T300" priority="300" style={{ padding: `${config.space.S200} 0` }}>
                You haven&apos;t set up any bots yet. Pick one {mobile ? 'above' : 'on the left'} to start.
              </Text>
            ) : (
              data.mine.map((t) => <MyTrackerRow key={t.id} t={t} onChanged={refresh} />)
            )
          )}
        </Box>
      )}
      {data && data.shared.length > 0 && (
        <Box direction="Column" gap="200">
          <Text size="L400">Shared by others</Text>
          {card(data.shared.map((t) => <SharedTrackerRow key={t.id} t={t} />))}
        </Box>
      )}
    </Box>
  );

  return (
    <SpearSidePage icon={Icons.Terminal} title="Bots" side={addBot}>
      {lists}
    </SpearSidePage>
  );
}
