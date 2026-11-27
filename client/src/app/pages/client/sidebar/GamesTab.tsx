// Spear: sidebar button for the Games page.
import React from 'react';
import { Icon, Icons } from 'folds';
import { useMatch, useNavigate } from 'react-router-dom';
import { SidebarAvatar, SidebarItem, SidebarItemTooltip } from '../../../components/sidebar';
import { getGamesPath } from '../../pathUtils';

export function GamesTab() {
  const navigate = useNavigate();
  const selected = !!useMatch({ path: getGamesPath(), caseSensitive: true, end: false });

  return (
    <SidebarItem active={selected}>
      <SidebarItemTooltip tooltip="Game Servers">
        {(triggerRef) => (
          <SidebarAvatar
            as="button"
            ref={triggerRef}
            outlined
            onClick={() => navigate(getGamesPath())}
          >
            <Icon src={Icons.Play} filled={selected} />
          </SidebarAvatar>
        )}
      </SidebarItemTooltip>
    </SidebarItem>
  );
}
