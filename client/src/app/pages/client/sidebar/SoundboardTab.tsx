// Spear: sidebar button for the Soundboard page.
import React from 'react';
import { Icon, Icons } from 'folds';
import { useMatch, useNavigate } from 'react-router-dom';
import { SidebarAvatar, SidebarItem, SidebarItemTooltip } from '../../../components/sidebar';
import { getSoundboardPath } from '../../pathUtils';

export function SoundboardTab() {
  const navigate = useNavigate();
  const selected = !!useMatch({ path: getSoundboardPath(), caseSensitive: true, end: false });

  return (
    <SidebarItem active={selected}>
      <SidebarItemTooltip tooltip="Soundboard">
        {(triggerRef) => (
          <SidebarAvatar
            as="button"
            ref={triggerRef}
            outlined
            onClick={() => navigate(getSoundboardPath())}
          >
            <Icon src={Icons.VolumeHigh} filled={selected} />
          </SidebarAvatar>
        )}
      </SidebarItemTooltip>
    </SidebarItem>
  );
}
