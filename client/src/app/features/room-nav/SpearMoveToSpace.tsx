import { ObjectReader } from 'neurone/lib/utils';
// Spear: "Move to Space" in a room's menu (sidebar ⋯ or right-click). Picks which space the room
// is listed under, or none (then it shows in Home). Cinny can already do this from a space's lobby
// (Add Room → Existing Room, then Remove in the old space), but that's hard to find and takes two steps.
//
// Who may move what (checked here, in the app):
//   - public, not encrypted rooms: anyone, after accepting a warning;
//   - public, encrypted rooms: the room's owner; anyone else asks the owner first (a message in the
//     room that mentions them). The owner accepts or declines in this same dialog, which records the
//     answer as an io.spear.space_move state event in the room (regular members can't write those);
//     then the person who asked can finish the move;
//   - private rooms (invite, knock or space-members only): not for now.
// On top of that, Matrix itself requires permission to change the spaces involved.
//
// A room belongs to a space when the space has an m.space.child event for it (what the sidebar
// reads). Moving = add that event to the new space, then empty it in the old ones. The room's own
// m.space.parent pointer follows when we may change it, so other Matrix apps agree.
//
// The dialog is opened through spearMoveRoomAtom and drawn by SpearMoveToSpaceHost at the app level,
// not inside the room's sidebar entry: that entry disappears the moment the room leaves Home, which
// used to close the dialog halfway and leave the page showing the bare room id.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FocusTrap from 'focus-trap-react';
import { atom, useAtom, useAtomValue } from 'jotai';
import { useLocation } from 'react-router-dom';
import {
  Box,
  Button,
  Dialog,
  Header,
  Icon,
  IconButton,
  Icons,
  MenuItem,
  Overlay,
  OverlayBackdrop,
  OverlayCenter,
  Spinner,
  Text,
  color,
  config,
} from 'folds';
import type { ClientContext as MatrixClient } from '../../../client/context';
import { messages, putState, sendEvent, joined, TimelineEvent } from '../../plugins/spear/matrix';
import { useClient } from '../../hooks/useClient';
import { AsyncStatus, useAsyncCallback } from '../../hooks/useAsyncCallback';
import { stopPropagation } from '../../utils/keyboard';
import { StateEvent } from '../../../types/matrix/room';
import { getPowerLevels, readPowerLevel } from '../../hooks/usePowerLevels';
import { getRoomPermissionsAPI } from '../../hooks/useRoomPermissions';
import { getViaServers } from '../../plugins/via-servers';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { roomToParentsAtom } from '../../state/room/roomToParents';

/** The room whose Move to Space dialog is open, if any. Set from the room's menu. */
export const spearMoveRoomAtom = atom<string | undefined>(undefined);

/** Owner's answer to a move request; state key = the space id, or HOME. */
const APPROVAL = 'io.spear.space_move';
/** Field in the request message (a normal m.text, so the owner gets notified). */
const REQUEST = 'io.spear.move_request';
const HOME = 'home';

type Kind = 'open' | 'encrypted' | 'private';
type Approval = { approved: boolean; for: string; by: string; request?: string };
type MoveRequest = { eventId: string; sender: string; space: string; spaceName: string };

type Room = { roomId: string; name: string; ct: MatrixClient };
const roomInfo = (ct: MatrixClient, roomId: string): Room => ({
  roomId, name: ct.roomToName.read.get(roomId) ?? roomId, ct,
});
const powerLevelsOf = (room: Room) =>
  getPowerLevels(room.ct.state.join.spearPower.read.find((item) => item.roomId === room.roomId && item.event.state_key === ''));
const getSpaceChildren = (room: Room) =>
  (room.ct.roomToChildEvents.read.get(room.roomId) ?? []).map((event) => event.state_key);
const via = (room: Room) => getViaServers(room.ct.roomToCreators.read.get(room.roomId), powerLevelsOf(room));

const canSendState = (mx: MatrixClient, room: Room, type: string, userId: string): boolean =>
  getRoomPermissionsAPI(mx.roomToCreators.read.get(room.roomId), powerLevelsOf(room)).stateEvent(
    type,
    userId
  );

const roomKind = (room: Room): Kind => {
  const joinRule = room.ct.roomToJoinRule.read.get(room.roomId);
  if (joinRule !== 'public') return 'private';
  return room.ct.encryptedRooms.read.has(room.roomId) ? 'encrypted' : 'open';
};

/** The room's owners: its creators, or (older rooms) whoever has the top power level, 100. */
const ownersOf = (mx: MatrixClient, room: Room): string[] => {
  const owners = new Set(mx.roomToCreators.read.get(room.roomId));
  const pl = powerLevelsOf(room);
  Object.keys(pl.users ?? {}).forEach((u) => {
    if (readPowerLevel.user(pl, u) >= 100) owners.add(u);
  });
  return [...owners];
};

const displayName = (room: Room, userId: string) =>
  ObjectReader.string(room.ct.memberCache.getMember(room.roomId, userId)?.event.content, 'displayname') ?? userId.slice(1).split(':')[0];

/** The owner's answer to this person for this destination. Older answers have only the destination as key. */
const approvalFor = (room: Room, space: string, person: string): Approval | undefined => {
  const events = room.ct.state.join.spearMoves.read.filter((item) => item.roomId === room.roomId);
  const content = events.find((item) => item.event.state_key === `${space} ${person}`)?.event.content as Partial<Approval> | undefined;
  if (content && typeof content.approved === 'boolean') return content as Approval;
  const oldContent = events.find((item) => item.event.state_key === space)?.event.content as Partial<Approval> | undefined;
  return oldContent && oldContent.for === person && typeof oldContent.approved === 'boolean' ? oldContent as Approval : undefined;
};

/** Move requests in the loaded part of the room's history that the owner hasn't answered yet. */
const pendingRequests = (room: Room, me: string, events: TimelineEvent[]): MoveRequest[] => {
  const latest = new Map<string, MoveRequest>();
  events.forEach((ev) => {
      const req = (ev.content as Record<string,{space?: string; space_name?:string}>)[REQUEST];
      const sender = ev.sender;
      const eventId = ev.event_id;
      if (!req || !sender || !eventId || sender === me || typeof req.space !== 'string') return;
      latest.set(`${sender} ${req.space}`, {
        eventId,
        sender,
        space: req.space,
        spaceName: String(req.space_name ?? 'a space'),
      });
    });
  return [...latest.values()].filter((r) => approvalFor(room, r.space, r.sender)?.request !== r.eventId);
};

/** Waits (up to 10 s) until our own sync shows the room under its new space, or under none. */
const waitForSync = async (room: Room, target: Room | undefined, leaving: Room[]) => {
  const settled = () =>
    (!target || getSpaceChildren(target).includes(room.roomId)) &&
    leaving.every((s) => !getSpaceChildren(s).includes(room.roomId));
  for (let i = 0; i < 40 && !settled(); i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => {
      setTimeout(r, 250);
    });
  }
};

type Step = 'pick' | 'confirm' | 'done';

function MoveToSpaceDialog({ room, requestClose }: { room: Room; requestClose: () => void }) {
  const mx = useClient();
  const me = mx.session.userId;
  const { navigateRoom } = useRoomNavigate();
  const location = useLocation();
  const roomToParents = useAtomValue(roomToParentsAtom);

  const kind = roomKind(room);
  const owners = useMemo(() => ownersOf(mx, room), [mx, room]);
  const isOwner = owners.includes(me);
  const ownerNames = owners.map((o) => displayName(room, o)).join(' or ') || 'its owner';

  const spaces = useMemo(
    () =>
      mx.rooms.join.read
        .filter((id) => mx.spaceRooms.read.has(id) && id !== room.roomId)
        .map((id) => roomInfo(mx, id))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [mx, room.roomId]
  );
  const current = useMemo(
    () => spaces.filter((s) => getSpaceChildren(s).includes(room.roomId)),
    [spaces, room.roomId]
  );
  const [choice, setChoice] = useState<string>(current[0]?.roomId ?? HOME);
  const [step, setStep] = useState<Step>('pick');
  const [doneText, setDoneText] = useState('');
  const [requests, setRequests] = useState<MoveRequest[]>([]);
  useEffect(() => {
    if (!isOwner) return undefined;
    let active = true;
    messages(mx, room.roomId, 100).then(({chunk}) => {
      if (active) setRequests(pendingRequests(room, me, chunk.reverse()));
    }).catch(console.error);
    return () => { active = false; };
  }, [mx, room, me, isOwner]);

  const target = spaces.find((s) => s.roomId === choice);
  const targetName = target?.name ?? 'Home';
  const leaving = current.filter((s) => s.roomId !== choice);
  const unchanged =
    choice === HOME
      ? current.length === 0
      : current.some((s) => s.roomId === choice) && leaving.length === 0;
  const blockedSpace = leaving.find((s) => !canSendState(mx, s, StateEvent.SpaceChild, me));

  // Encrypted rooms: does someone other than the owner have the owner's OK for this destination?
  const approval = approvalFor(room, choice, me);
  const approvedForMe = approval?.approved === true && approval.for === me;
  const declinedForMe = approval?.approved === false && approval.for === me;
  const needsOwner = kind === 'encrypted' && !isOwner && !approvedForMe;

  const [moveState, move] = useAsyncCallback<void, Error, []>(
    useCallback(async () => {
      if (target && !current.includes(target)) {
        await putState(mx,
          target.roomId,
          StateEvent.SpaceChild as any,
          { auto_join: false, suggested: false, via: via(room) },
          room.roomId
        );
      }
      // An empty m.space.child is how Matrix takes a room out of a space.
      for (const s of leaving) {
        // eslint-disable-next-line no-await-in-loop
        await putState(mx,s.roomId, StateEvent.SpaceChild as any, {}, room.roomId);
      }
      if (canSendState(mx, room, StateEvent.SpaceParent, me)) {
        try {
          for (const s of leaving) {
            if (mx.roomToParents.read.get(room.roomId)?.has(s.roomId)) {
              // eslint-disable-next-line no-await-in-loop
              await putState(mx,room.roomId, StateEvent.SpaceParent as any, {}, s.roomId);
            }
          }
          if (target) {
            await putState(mx,
              room.roomId,
              StateEvent.SpaceParent as any,
              { canonical: true, via: via(target) },
              target.roomId
            );
          }
        } catch {
          // The move itself worked; this pointer only matters to other apps.
        }
      }
      await waitForSync(room, target, leaving);
      setDoneText(`Moved ${room.name} to ${targetName}.`);
      setStep('done');
    }, [mx, me, room, target, targetName, current, leaving])
  );

  const [askState, ask] = useAsyncCallback<void, Error, []>(
    useCallback(async () => {
      const who = displayName(room, me);
      const body = `${who} asked to move ${room.name} to ${targetName}. ${ownerNames}: open this room's ⋯ menu → Move to Space to accept or decline.`;
      await sendEvent(mx, room.roomId, 'm.room.message', {
        msgtype: 'm.text',
        body,
        'm.mentions': { user_ids: owners },
        [REQUEST]: { space: choice, space_name: targetName },
      } as any);
      setDoneText(
        `Asked ${ownerNames} to accept moving ${room.name} to ${targetName}. You'll be mentioned when they answer.`
      );
      setStep('done');
    }, [mx, me, room, owners, ownerNames, choice, targetName])
  );

  const [answerState, answer] = useAsyncCallback<void, Error, [MoveRequest, boolean]>(
    useCallback(
      async (req, approved) => {
        const content: Approval = { approved, for: req.sender, by: me, request: req.eventId };
        // One answer per person. The destination comes first: Matrix refuses other people's keys that start with @.
        await putState(mx,room.roomId, APPROVAL as any, content, `${req.space} ${req.sender}`).catch((e) => {
          throw new Error(`Couldn't answer. ${e instanceof Error ? e.message : String(e)}`);
        });
        setRequests((rs) => rs.filter((r) => r.eventId !== req.eventId));
        const who = displayName(room, req.sender);
        const body = approved
          ? `${who}: OK to move ${room.name} to ${req.spaceName}. Open this room's ⋯ menu → Move to Space to finish.`
          : `${who}: ${room.name} stays where it is (move to ${req.spaceName} declined).`;
        try {
          await sendEvent(mx, room.roomId, 'm.room.message', {
            msgtype: 'm.text',
            body,
            'm.mentions': { user_ids: [req.sender] },
          } as any);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new Error(`Your answer is saved, but ${who} could not be told: ${reason}`);
        }
      },
      [mx, me, room]
    )
  );

  // After the move, a page open on this room may point at its old place (e.g. Home), which then
  // shows the room id instead of the room. Send it to the new place once our sync shows the move.
  const [navigated, setNavigated] = useState(false);
  const decoded = decodeURIComponent(location.pathname);
  const alias = mx.roomToAlias.read.get(room.roomId);
  const onThisRoom = decoded.includes(room.roomId) || (!!alias && decoded.includes(alias));
  useEffect(() => {
    if (step !== 'done' || moveState.status !== AsyncStatus.Success || navigated || !onThisRoom) {
      return;
    }
    const parents = roomToParents.get(room.roomId);
    const settled = target ? parents?.has(target.roomId) : !parents || parents.size === 0;
    if (settled) {
      setNavigated(true);
      navigateRoom(room.roomId, undefined, { replace: true });
    }
  }, [step, moveState.status, navigated, onThisRoom, roomToParents, room.roomId, target, navigateRoom]);

  const busy =
    moveState.status === AsyncStatus.Loading ||
    askState.status === AsyncStatus.Loading ||
    answerState.status === AsyncStatus.Loading;
  // The dialog stays open while busy, or nobody would see the result. FocusTrap copies its options
  // once, when it mounts, so they read the current value from a ref.
  const busyRef = useRef(busy);
  busyRef.current = busy;
  let error: string | undefined;
  if (moveState.status === AsyncStatus.Error) {
    error = `Couldn't move the room. ${moveState.error.message}`;
  } else if (askState.status === AsyncStatus.Error) {
    error = `Couldn't send the request. ${askState.error.message}`;
  } else if (answerState.status === AsyncStatus.Error) {
    error = answerState.error.message;
  }

  const option = (id: string, label: string, space?: Room) => {
    const allowed = !space || canSendState(mx, space, StateEvent.SpaceChild, me);
    return (
      <MenuItem
        key={id}
        size="300"
        radii="300"
        variant={choice === id ? 'Primary' : 'Surface'}
        aria-pressed={choice === id}
        disabled={!allowed || busy}
        onClick={() => setChoice(id)}
        before={<Icon size="100" src={space ? Icons.Space : Icons.Home} />}
        after={choice === id ? <Icon size="100" src={Icons.Check} /> : undefined}
      >
        <Text style={{ flexGrow: 1 }} as="span" size="T300" truncate>
          {label}
          {!allowed && ' (not allowed)'}
        </Text>
      </MenuItem>
    );
  };

  let ownerNote = `This room is encrypted: ${ownerNames} has to accept a move.`;
  if (declinedForMe) ownerNote = `${ownerNames} declined moving it to ${targetName}. You can ask again.`;
  else if (approvedForMe) ownerNote = `${ownerNames} accepted moving it to ${targetName}.`;

  let body: React.ReactNode;
  if (step === 'done') {
    body = (
      <>
        <Text priority="400">{doneText}</Text>
        <Button variant="Primary" onClick={requestClose}>
          <Text size="B400">OK</Text>
        </Button>
      </>
    );
  } else if (kind === 'private') {
    body = (
      <Text priority="400">
        <b>{room.name}</b> is a private room, and private rooms can&apos;t be moved for now. Only
        public rooms can.
      </Text>
    );
  } else if (step === 'confirm') {
    const from = current.length > 0 ? current.map((s) => s.name).join(', ') : 'Home';
    const where = target
      ? `Everyone in ${targetName} will see it listed there, and can join it since it's public.`
      : 'It will be listed in Home again.';
    body = (
      <>
        <Text priority="400">
          {needsOwner ? (
            <>
              <b>{room.name}</b> is encrypted, so {ownerNames} has to accept before it moves. Send
              them a request to move it from <b>{from}</b> to <b>{targetName}</b>?
            </>
          ) : (
            <>
              Move <b>{room.name}</b> from <b>{from}</b> to <b>{targetName}</b>? {where} Members
              and messages stay the same.
            </>
          )}
        </Text>
        <Box gap="200">
          <Button variant="Secondary" fill="Soft" onClick={() => setStep('pick')} disabled={busy}>
            <Text size="B400">Back</Text>
          </Button>
          <Box grow="Yes" direction="Column">
            <Button
              variant="Primary"
              onClick={() => (needsOwner ? ask() : move())}
              disabled={busy}
              before={busy ? <Spinner fill="Solid" variant="Primary" size="200" /> : undefined}
            >
              <Text size="B400">{needsOwner ? 'Send request' : 'Accept and move'}</Text>
            </Button>
          </Box>
        </Box>
      </>
    );
  } else {
    body = (
      <>
        {requests.length > 0 && (
          <Box direction="Column" gap="200">
            <Text size="L400">Requests to move this room</Text>
            {requests.map((r) => (
              <Box key={r.eventId} alignItems="Center" gap="200">
                <Text size="T300" style={{ flexGrow: 1 }}>
                  {displayName(room, r.sender)} → {r.spaceName}
                </Text>
                <Button
                  size="300"
                  variant="Primary"
                  fill="Soft"
                  disabled={busy}
                  onClick={() => answer(r, true)}
                >
                  <Text size="B300">Accept</Text>
                </Button>
                <Button
                  size="300"
                  variant="Critical"
                  fill="None"
                  disabled={busy}
                  onClick={() => answer(r, false)}
                >
                  <Text size="B300">Decline</Text>
                </Button>
              </Box>
            ))}
          </Box>
        )}
        <Text priority="400">
          Where should <b>{room.name}</b> be listed?
        </Text>
        <Box direction="Column" gap="100">
          {option(HOME, 'No space (Home)')}
          {spaces.map((s) => option(s.roomId, s.name, s))}
        </Box>
        {spaces.length === 0 && (
          <Text size="T300" priority="300">
            You aren&apos;t in any spaces yet. Create one with + in the sidebar.
          </Text>
        )}
        {kind === 'encrypted' && !isOwner && (
          <Text size="T300" priority="300">
            {ownerNote}
          </Text>
        )}
        {blockedSpace && !unchanged && (
          <Text size="T300" style={{ color: color.Critical.Main }}>
            You can&apos;t take rooms out of {blockedSpace.name}.
          </Text>
        )}
        <Button
          variant="Primary"
          onClick={() => setStep('confirm')}
          disabled={busy || unchanged || !!blockedSpace}
        >
          <Text size="B400">Continue</Text>
        </Button>
      </>
    );
  }

  return (
    <Overlay open backdrop={<OverlayBackdrop />}>
      <OverlayCenter>
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: requestClose,
            clickOutsideDeactivates: () => !busyRef.current,
            escapeDeactivates: (evt) => {
              stopPropagation(evt);
              return !busyRef.current;
            },
          }}
        >
          <Dialog variant="Surface">
            <Header
              style={{
                padding: `0 ${config.space.S200} 0 ${config.space.S400}`,
                borderBottomWidth: config.borderWidth.B300,
              }}
              variant="Surface"
              size="500"
            >
              <Box grow="Yes">
                <Text size="H4">Move to Space</Text>
              </Box>
              {/* Keep the button focusable while busy; disabling it can leave FocusTrap with no focus target. */}
              <IconButton
                size="300"
                onClick={busy ? undefined : requestClose}
                aria-disabled={busy}
                radii="300"
              >
                <Icon src={Icons.Cross} />
              </IconButton>
            </Header>
            <Box style={{ padding: config.space.S400 }} direction="Column" gap="400">
              {body}
              {error && (
                <Text style={{ color: color.Critical.Main }} size="T300">
                  {error}
                </Text>
              )}
            </Box>
          </Dialog>
        </FocusTrap>
      </OverlayCenter>
    </Overlay>
  );
}

/** Draws the Move to Space dialog for the room in spearMoveRoomAtom. Mounted once, app-wide. */
export function SpearMoveToSpaceHost() {
  const mx = useClient();
  const [roomId, setRoomId] = useAtom(spearMoveRoomAtom);
  const room = useMemo(() => roomId && joined(mx, roomId) ? roomInfo(mx, roomId) : null, [mx, roomId]);
  if (!room) return null;
  return (
    <MoveToSpaceDialog key={room.roomId} room={room} requestClose={() => setRoomId(undefined)} />
  );
}
