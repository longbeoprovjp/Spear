// Spear: an avatar with a presence dot in its bottom-right corner (green online, yellow away,
// grey offline). People we have no presence for yet count as offline.
import React, { ReactNode } from 'react';
import { ContainerColor } from 'folds';
import { AvatarPresence, PresenceBadge } from './Presence';
import { Presence, useUserPresence } from '../../hooks/useUserPresence';

type MemberPresenceProps = {
  userId: string;
  /** Background behind the dot, so it gets a ring that matches the list it's in. */
  variant?: ContainerColor;
  size?: '200' | '300' | '400' | '500';
  children: ReactNode;
};
export function MemberPresence({ userId, variant, size = '200', children }: MemberPresenceProps) {
  const presence = useUserPresence(userId);
  return (
    <AvatarPresence
      variant={variant}
      badge={
        <PresenceBadge
          presence={presence?.presence ?? Presence.Offline}
          status={presence?.status}
          size={size}
        />
      }
    >
      {children}
    </AvatarPresence>
  );
}
