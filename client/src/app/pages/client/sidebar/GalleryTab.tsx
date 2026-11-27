// Spear: sidebar button for the Gallery page.
import React from 'react';
import { Icon, Icons } from 'folds';
import { useMatch, useNavigate } from 'react-router-dom';
import { SidebarAvatar, SidebarItem, SidebarItemTooltip } from '../../../components/sidebar';
import { getGalleryPath } from '../../pathUtils';

export function GalleryTab() {
  const navigate = useNavigate();
  const selected = !!useMatch({ path: getGalleryPath(), caseSensitive: true, end: false });

  return (
    <SidebarItem active={selected}>
      <SidebarItemTooltip tooltip="Gallery">
        {(triggerRef) => (
          <SidebarAvatar
            as="button"
            ref={triggerRef}
            outlined
            onClick={() => navigate(getGalleryPath())}
          >
            <Icon src={Icons.Photo} filled={selected} />
          </SidebarAvatar>
        )}
      </SidebarItemTooltip>
    </SidebarItem>
  );
}
