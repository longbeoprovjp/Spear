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
import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import { MatrixClient, MatrixEvent, Room } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { AsyncStatus, useAsyncCallback } from '../../hooks/useAsyncCallback';
import { stopPropagation } from '../../utils/keyboard';
import { getSpaceChildren, getStateEvent, isSpace } from '../../utils/room';
import { StateEvent } from '../../../types/matrix/room';
import { getPowersLevelFromMatrixEvent, readPowerLevel } from '../../hooks/usePowerLevels';
import { getRoomCreatorsForRoomId } from '../../hooks/useRoomCreators';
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

const powerLevelsOf = (room: Room) =>
  getPowersLevelFromMatrixEvent(getStateEvent(room, StateEvent.RoomPowerLevels));

const canSendState = (mx: MatrixClient, room: Room, type: string, userId: string): boolean =>
  getRoomPermissionsAPI(getRoomCreatorsForRoomId(mx, room.roomId), powerLevelsOf(room)).stateEvent(
    type,
    userId
  );

const roomKind = (room: Room): Kind => {
  const joinRule = getStateEvent(room, StateEvent.RoomJoinRules)?.getContent().join_rule;
  if (joinRule !== 'public') return 'private';
  return getStateEvent(room, StateEvent.RoomEncryption) ? 'encrypted' : 'open';
};

/** The room's owners: its creators, or (older rooms) whoever has the top power level, 100. */
const ownersOf = (mx: MatrixClient, room: Room): string[] => {
  const owners = new Set(getRoomCreatorsForRoomId(mx, room.roomId));
  const pl = powerLevelsOf(room);
  Object.keys(pl.users ?? {}).forEach((u) => {
    if (readPowerLevel.user(pl, u) >= 100) owners.add(u);
  });
  return [...owners];
};

const displayName = (room: Room, userId: string) =>
  room.getMember(userId)?.rawDisplayName ?? userId.slice(1).split(':')[0];

const approvalFor = (room: Room, key: string): Approval | undefined => {
  const content = room.currentState.getStateEvents(APPROVAL, key)?.getContent();
  return content && typeof content.approved === 'boolean' ? (content as Approval) : undefined;
};

/** Move requests in the loaded part of the room's history that the owner hasn't answered yet. */
const pendingRequests = (room: Room, me: string): MoveRequest[] => {
  const latest = new Map<string, MoveRequest>();
  room
    .getLiveTimeline()
    .getEvents()
    .forEach((ev: MatrixEvent) => {
      const req = ev.getContent()[REQUEST];
      const sender = ev.getSender();
      const eventId = ev.getId();
      if (!req || !sender || !eventId || sender === me || typeof req.space !== 'string') return;
      latest.set(`${sender} ${req.space}`, {
        eventId,
        sender,
        space: req.space,
        spaceName: String(req.space_name ?? 'a space'),
      });
    });
  return [...latest.values()].filter((r) => approvalFor(room, r.space)?.request !== r.eventId);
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
  const mx = useMatrixClient();
  const me = mx.getSafeUserId();
  const { navigateRoom } = useRoomNavigate();
  const location = useLocation();
  const roomToParents = useAtomValue(roomToParentsAtom);

  const kind = roomKind(room);
  const owners = useMemo(() => ownersOf(mx, room), [mx, room]);
  const isOwner = owners.includes(me);
  const ownerNames = owners.map((o) => displayName(room, o)).join(' or ') || 'its owner';

  const spaces = useMemo(
    () =>
      mx
        .getRooms()
        .filter((r) => isSpace(r) && r.getMyMembership() === 'join' && r.roomId !== room.roomId)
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
  const [requests, setRequests] = useState(() => (isOwner ? pendingRequests(room, me) : []));

  const target = spaces.find((s) => s.roomId === choice);
  const targetName = target?.name ?? 'Home';
  const leaving = current.filter((s) => s.roomId !== choice);
  const unchanged =
    choice === HOME
      ? current.length === 0
      : current.some((s) => s.roomId === choice) && leaving.length === 0;
  const blockedSpace = leaving.find((s) => !canSendState(mx, s, StateEvent.SpaceChild, me));

  // Encrypted rooms: does someone other than the owner have the owner's OK for this destination?
  const approval = approvalFor(room, choice);
  const approvedForMe = approval?.approved === true && approval.for === me;
  const declinedForMe = approval?.approved === false && approval.for === me;
  const needsOwner = kind === 'encrypted' && !isOwner && !approvedForMe;

  const [moveState, move] = useAsyncCallback<void, Error, []>(
    useCallback(async () => {
      if (target && !current.includes(target)) {
        await mx.sendStateEvent(
          target.roomId,
          StateEvent.SpaceChild as any,
          { auto_join: false, suggested: false, via: getViaServers(room) },
          room.roomId
        );
      }
      // An empty m.space.child is how Matrix takes a room out of a space.
      for (const s of leaving) {
        // eslint-disable-next-line no-await-in-loop
        await mx.sendStateEvent(s.roomId, StateEvent.SpaceChild as any, {}, room.roomId);
      }
      if (canSendState(mx, room, StateEvent.SpaceParent, me)) {
        try {
          for (const s of leaving) {
            if (getStateEvent(room, StateEvent.SpaceParent, s.roomId)) {
              // eslint-disable-next-line no-await-in-loop
              await mx.sendStateEvent(room.roomId, StateEvent.SpaceParent as any, {}, s.roomId);
            }
          }
          if (target) {
            await mx.sendStateEvent(
              room.roomId,
              StateEvent.SpaceParent as any,
              { canonical: true, via: getViaServers(target) },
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
      await mx.sendMessage(room.roomId, {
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
        await mx.sendStateEvent(room.roomId, APPROVAL as any, content, req.space);
        const who = displayName(room, req.sender);
        const body = approved
          ? `${who}: OK to move ${room.name} to ${req.spaceName}. Open this room's ⋯ menu → Move to Space to finish.`
          : `${who}: ${room.name} stays where it is (move to ${req.spaceName} declined).`;
        await mx.sendMessage(room.roomId, {
          msgtype: 'm.text',
          body,
          'm.mentions': { user_ids: [req.sender] },
        } as any);
        setRequests((rs) => rs.filter((r) => r.eventId !== req.eventId));
      },
      [mx, me, room]
    )
  );

  // After the move, a page open on this room may point at its old place (e.g. Home), which then
  // shows the room id instead of the room. Send it to the new place once our sync shows the move.
  const [navigated, setNavigated] = useState(false);
  const decoded = decodeURIComponent(location.pathname);
  const alias = room.getCanonicalAlias();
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
  let error: string | undefined;
  if (moveState.status === AsyncStatus.Error) {
    error = `Couldn't move the room. ${moveState.error.message}`;
  } else if (askState.status === AsyncStatus.Error) {
    error = `Couldn't send the request. ${askState.error.message}`;
  } else if (answerState.status === AsyncStatus.Error) {
    error = `Couldn't answer. ${answerState.error.message}`;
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
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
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
              <IconButton size="300" onClick={requestClose} radii="300">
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
  const mx = useMatrixClient();
  const [roomId, setRoomId] = useAtom(spearMoveRoomAtom);
  const room = roomId ? mx.getRoom(roomId) : null;
  if (!room) return null;
  return (
    <MoveToSpaceDialog key={room.roomId} room={room} requestClose={() => setRoomId(undefined)} />
  );
}
