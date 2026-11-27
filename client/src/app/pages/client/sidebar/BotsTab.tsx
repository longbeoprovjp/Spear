// Spear: sidebar button for the Bots page.
import React from 'react';
import { Icon, Icons } from 'folds';
import { useMatch, useNavigate } from 'react-router-dom';
import { SidebarAvatar, SidebarItem, SidebarItemTooltip } from '../../../components/sidebar';
import { getBotsPath } from '../../pathUtils';

export function BotsTab() {
  const navigate = useNavigate();
  const selected = !!useMatch({ path: getBotsPath(), caseSensitive: true, end: false });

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
    </SidebarItem>
  );
}
