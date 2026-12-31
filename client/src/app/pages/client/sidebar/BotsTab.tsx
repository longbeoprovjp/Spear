import { useRoomsNotifications, useRoomsTotalNotifications } from '../../../state/hooks/roomNotifications';
import { roomToNotificationsAtom } from '../../../state/room/roomToNotifications';
// Spear: sidebar button for the Bots page. Bot rooms (trackers) aren't in the sidebar, so their
// unread messages show as a badge on this button.
import React, { useMemo } from 'react';
import { Icon, Icons } from 'folds';
import { useAtomValue } from 'jotai';
import { useMatch, useNavigate } from 'react-router-dom';
import {
  SidebarAvatar,
  SidebarItem,
  SidebarItemBadge,
  SidebarItemTooltip,
} from '../../../components/sidebar';
import { UnreadBadge } from '../../../components/unread-badge';
import { useClient } from '../../../hooks/useClient';
import { allRoomsAtom } from '../../../state/room-list/roomList';
import { unreadRoomsAtom } from '../../../state/room/roomToUnread';
import { useRoomsUnread } from '../../../state/hooks/unread';
import { isTrackerRoom } from '../../../plugins/spear/botRooms';
import { getBotsPath } from '../../pathUtils';

export function BotsTab() {
  const navigate = useNavigate();
  const mx = useClient();
  const selected = !!useMatch({ path: getBotsPath(), caseSensitive: true, end: false });
  const allRooms = useAtomValue(allRoomsAtom);
  // Must be the same array between renders: useRoomsUnread builds a new subscription whenever it
  // gets a new array, and a fresh one each render made this button re-render forever (100% CPU).
  const trackerRooms = useMemo(
    () => allRooms.filter((id) => isTrackerRoom(mx, id)),
    [mx, allRooms]
  );
  const unreadRooms = useRoomsUnread(trackerRooms, unreadRoomsAtom);
  const unread = useRoomsTotalNotifications(useRoomsNotifications(trackerRooms, roomToNotificationsAtom));

  return (
    <SidebarItem active={selected}>
      <SidebarItemTooltip tooltip="Bots">
        {(triggerRef) => (
          <SidebarAvatar
            as="button"
            ref={triggerRef}
            outlined
            onClick={() => navigate(getBotsPath())}
          >
            <Icon src={Icons.Terminal} filled={selected} />
          </SidebarAvatar>
        )}
      </SidebarItemTooltip>
      {(unread.count > 0 || unreadRooms.size > 0) && (
        <SidebarItemBadge hasCount={unread.count > 0}>
          <UnreadBadge highlight={unread.highlight} count={unread.count} />
        </SidebarItemBadge>
      )}
    </SidebarItem>
  );
}
