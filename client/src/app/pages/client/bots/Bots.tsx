// Spear: Bots page. Pick a bot, name it, choose who can see it, tell it what to track. Each
// tracker is its own room where the bot posts alerts. "Only me" rooms contain just you and the
// bot (only the bot can invite); shared ones are listed here and in the Bots space for anyone to
// join. Server side: api/src/bots.rs.
import React, { FormEventHandler, useCallback, useEffect, useState } from 'react';
import { Box, Button, Chip, color, config, Icon, Icons, Input, Scroll, Spinner, Text } from 'folds';
import { MatrixClient } from 'matrix-js-sdk';
import {
  Page,
  PageContent,
  PageContentCenter,
  PageHero,
  PageHeroSection,
} from '../../../components/page';
import { SequenceCard } from '../../../components/sequence-card';
import { useMatrixClient } from '../../../hooks/useMatrixClient';
import { useRoomNavigate } from '../../../hooks/useRoomNavigate';
import { getMxIdLocalPart } from '../../../utils/matrix';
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

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const KIND_LABEL: Record<string, string> = { steam: 'Steam' };

const userName = (mx: MatrixClient, userId: string) =>
  mx.getUser(userId)?.displayName || getMxIdLocalPart(userId) || userId;

/** Join the tracker's room if needed (asking the bot for an invite), then open it. */
async function openTrackerRoom(mx: MatrixClient, t: Tracker): Promise<void> {
  const membership = mx.getRoom(t.room_id)?.getMyMembership();
  if (membership === 'join') return;
  if (membership !== 'invite') await joinTracker(mx, t.id);
  await mx.joinRoom(t.room_id);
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

function SetupForm({ bot, onDone, onCancel }: { bot: BotKind; onDone: (t: Tracker) => void; onCancel: () => void }) {
  const mx = useMatrixClient();
  const [visibility, setVisibility] = useState<BotVisibility>('private');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit: FormEventHandler<HTMLFormElement> = async (evt) => {
    evt.preventDefault();
    const form = evt.currentTarget;
    const name = (form.elements.namedItem('botName') as HTMLInputElement).value.trim();
    const profile = (form.elements.namedItem('steamProfile') as HTMLInputElement | null)?.value.trim() ?? '';
    setBusy(true);
    setError(undefined);
    try {
      const t = await createTracker(mx, { kind: bot.kind, name, visibility, config: { profile } });
      await mx.joinRoom(t.room_id).catch(() => undefined);
      onDone(t);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box as="form" onSubmit={submit} direction="Column" gap="300">
      <Box direction="Column" gap="100">
        <Text size="L400">Name your bot</Text>
        <Input name="botName" size="400" radii="300" variant="Background" maxLength={40} placeholder="e.g. Kai's Steam" required disabled={busy} />
      </Box>
      <Box direction="Column" gap="100">
        <Text size="L400">Who can see it</Text>
        <VisibilityPicker value={visibility} onChange={setVisibility} disabled={busy} />
        <Text size="T200" priority="300">
          {visibility === 'private'
            ? 'A private room with just you and the bot. Nobody else can see or join it.'
            : 'Listed here and in the Bots space; anyone on the server can join to see its alerts.'}
        </Text>
      </Box>
      {bot.kind === 'steam' && (
        <Box direction="Column" gap="100">
          <Text size="L400">Steam profile to track</Text>
          <Input
            name="steamProfile"
            size="400"
            radii="300"
            variant="Background"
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
        <Button type="button" size="400" radii="300" variant="Secondary" fill="Soft" onClick={onCancel} disabled={busy}>
          <Text size="B400">Cancel</Text>
        </Button>
      </Box>
    </Box>
  );
}

function MyTrackerRow({ t, onChanged }: { t: Tracker; onChanged: () => void }) {
  const mx = useMatrixClient();
  const { navigateRoom } = useRoomNavigate();
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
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
          <Text size="T400" truncate>
            <b>{t.name}</b>
          </Text>
          <Text size="T200" priority="300" truncate>
            {KIND_LABEL[t.kind] ?? t.kind}
            {t.config.persona ? ` · tracking ${t.config.persona}` : ''}
            {' · '}
            {t.visibility === 'private' ? 'Only me' : 'Shared'}
            {t.paused ? ' · Paused' : ''}
          </Text>
        </Box>
        <Box gap="100" wrap="Wrap">
          <Button size="300" radii="300" variant="Primary" disabled={busy} onClick={() => run(async () => { await openTrackerRoom(mx, t); navigateRoom(t.room_id); })}>
            <Text size="B300">Open</Text>
          </Button>
          <Button size="300" radii="300" variant="Secondary" fill="Soft" disabled={busy} onClick={() => setRenaming((v) => !v)}>
            <Text size="B300">Rename</Text>
          </Button>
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
      {t.visibility === 'shared' && !busy && (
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
  const mx = useMatrixClient();
  const { navigateRoom } = useRoomNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const joined = mx.getRoom(t.room_id)?.getMyMembership() === 'join';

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
          <Text size="T400" truncate>
            <b>{t.name}</b>
          </Text>
          <Text size="T200" priority="300" truncate>
            {KIND_LABEL[t.kind] ?? t.kind} · set up by {userName(mx, t.owner)}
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
  const mx = useMatrixClient();
  const { navigateRoom } = useRoomNavigate();
  const [data, setData] = useState<BotsOverview>();
  const [error, setError] = useState<string>();
  const [setup, setSetup] = useState<BotKind>();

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

  const card = (children: React.ReactNode) => (
    <SequenceCard variant="SurfaceVariant" direction="Column" style={{ padding: `${config.space.S200} ${config.space.S400}` }}>
      {children}
    </SequenceCard>
  );

  return (
    <Page>
      <Box grow="Yes">
        <Scroll hideTrack visibility="Hover">
          <PageContent>
            <PageContentCenter>
              <PageHeroSection>
                <Box direction="Column" gap="600">
                  <PageHero
                    icon={<Icon size="600" src={Icons.Terminal} />}
                    title="Bots"
                    subTitle="Set up a bot to keep an eye on something for you. Each one gets its own room where it posts alerts."
                  />
                  {error && (
                    <Text size="T300" style={{ color: color.Critical.Main }}>
                      {error}
                    </Text>
                  )}
                  {!data && !error && <Spinner />}
                  {data && !data.ready && (
                    <Text size="T300" priority="300">
                      Bots aren&apos;t switched on for this server yet.
                    </Text>
                  )}

                  {data && (
                    <Box direction="Column" gap="200">
                      <Text size="L400">Add a bot</Text>
                      {data.catalog.map((bot) => (
                        <React.Fragment key={bot.kind}>
                        {card(
                          <Box direction="Column" gap="300" style={{ padding: `${config.space.S200} 0` }}>
                            <Box alignItems="Center" gap="300">
                              <Box grow="Yes" direction="Column">
                                <Text size="T400">
                                  <b>{bot.name}</b>
                                </Text>
                                <Text size="T200" priority="300">
                                  {bot.description}
                                </Text>
                              </Box>
                              {setup?.kind !== bot.kind && (
                                <Button
                                  size="300"
                                  radii="300"
                                  variant="Primary"
                                  disabled={!bot.available || data.mine.length >= data.max_per_user}
                                  onClick={() => setSetup(bot)}
                                >
                                  <Text size="B300">{bot.available ? 'Set up' : 'Not available'}</Text>
                                </Button>
                              )}
                            </Box>
                            {setup?.kind === bot.kind && (
                              <SetupForm
                                bot={bot}
                                onCancel={() => setSetup(undefined)}
                                onDone={(t) => {
                                  setSetup(undefined);
                                  refresh();
                                  navigateRoom(t.room_id);
                                }}
                              />
                            )}
                          </Box>
                        )}
                        </React.Fragment>
                      ))}
                    </Box>
                  )}

                  {data && (
                    <Box direction="Column" gap="200">
                      <Text size="L400">
                        Your bots ({data.mine.length}/{data.max_per_user})
                      </Text>
                      {card(
                        data.mine.length === 0 ? (
                          <Text size="T300" priority="300" style={{ padding: `${config.space.S200} 0` }}>
                            You haven&apos;t set up any bots yet.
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
              </PageHeroSection>
            </PageContentCenter>
          </PageContent>
        </Scroll>
      </Box>
    </Page>
  );
}
