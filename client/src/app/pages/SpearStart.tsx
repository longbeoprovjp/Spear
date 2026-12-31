// Spear: a fresh start at / opens the last used account. Moves inside the app to / (Manage Accounts,
// or a second tab with the same account) still show the account page.
import React, { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAtom } from 'jotai';
import { AccountSelector } from './AccountSelector';
import { getHomePath } from './pathUtils';
import { useSessions } from '../hooks/useSessions';
import { sessionUserIdAtom } from '../state/sessions';
import { sessionToOpen } from '../plugins/spear/startSession';

export function SpearStart() {
  const { key } = useLocation();
  const sessions = useSessions();
  const [userId, setUserId] = useAtom(sessionUserIdAtom);
  const openUserId = sessionToOpen(sessions, userId, key)?.userId;

  useEffect(() => {
    if (openUserId && openUserId !== userId) {
      setUserId(openUserId);
    }
  }, [openUserId, setUserId, userId]);

  if (!openUserId) {
    return <AccountSelector />;
  }

  if (openUserId !== userId) {
    return null;
  }

  return <Navigate to={getHomePath()} replace />;
}
