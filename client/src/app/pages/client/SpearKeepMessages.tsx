// Spear: offer a recovery key to people who have private chats but haven't set one up. Otherwise
// signing out or losing the browser can cost them their old messages. Wait for the tour to finish
// and give them a week before asking again if they choose Later or leave setup unfinished.
import React, { useEffect, useState } from 'react';
import FocusTrap from 'focus-trap-react';
import { Box, Button, color, config, Overlay, OverlayBackdrop, OverlayCenter, Text } from 'folds';
import { DeviceVerificationSetup } from '../../components/DeviceVerificationSetup';
import { useCardsHidden } from '../../hooks/useCardsHidden';
import { useCrossSigning } from '../../hooks/useCrossSigning';
import { useClient } from '../../hooks/useClient';

const KEY = 'spear-keep-messages';
const OFFER_AFTER_MS = 5000;
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

const snooze = (key: string) => {
  try {
    localStorage.setItem(key, String(Date.now()));
  } catch {
    // storage is blocked: nothing to remember it in
  }
};

const shouldOffer = (key: string) => {
  try {
    if (localStorage.getItem('spear-tour') === null) return false;
    const last = localStorage.getItem(key);
    if (last !== null) {
      const elapsed = Date.now() - Number(last);
      if (elapsed >= 0 && elapsed < SNOOZE_MS) return false;
    }
    localStorage.setItem(`${KEY}-test`, '1'); // can't remember the answer: don't ask every time
    localStorage.removeItem(`${KEY}-test`);
    return true;
  } catch {
    return false;
  }
};

export function SpearKeepMessages() {
  const mx = useClient();
  const active = useCrossSigning();
  const hidden = useCardsHidden();
  const [offer, setOffer] = useState(false);
  const [setup, setSetup] = useState(false);
  const key = `${KEY}:${mx.session.userId}`;

  useEffect(() => {
    // Not over a call or a game; afterwards it looks for a good moment again.
    if (active || hidden) {
      setOffer(false);
      return undefined;
    }
    if (offer || setup) return undefined;
    const timer = window.setInterval(() => {
      // Wait for account data before deciding that recovery hasn't been set up.
      if (mx.sync.controller.initialSync.read) return;
      // On a phone the left bar is hidden while a chat is open: wait until it's back.
      if (!document.querySelector('[data-tour="home"] button')?.getClientRects().length) return;
      if (
        document.querySelector('[role="dialog"]') ||
        document.body.classList.contains('driver-active')
      )
        return;
      if (
        mx.encryptedRooms.read.size === 0
      )
        return;
      if (!shouldOffer(key)) return;
      window.clearInterval(timer);
      setOffer(true);
    }, OFFER_AFTER_MS);
    return () => window.clearInterval(timer);
  }, [mx, active, hidden, offer, setup, key]);

  const close = () => {
    if (!active) snooze(key);
    setSetup(false);
  };

  // Cross-signing becomes active before setup has finished showing the recovery key.
  if (setup) {
    return (
      <Overlay open backdrop={<OverlayBackdrop />}>
        <OverlayCenter>
          <FocusTrap
            focusTrapOptions={{
              initialFocus: false,
              clickOutsideDeactivates: false,
              escapeDeactivates: false,
            }}
          >
            <DeviceVerificationSetup onCancel={close} />
          </FocusTrap>
        </OverlayCenter>
      </Overlay>
    );
  }

  if (!offer || active || hidden) return null;
  return (
    <Box
      as="section"
      aria-label="Keep your messages"
      direction="Column"
      gap="200"
      style={{
        position: 'fixed',
        right: config.space.S400,
        // Above the message box: its Send button is in this corner.
        bottom: 'calc(88px + env(safe-area-inset-bottom))',
        zIndex: 9998,
        width: 'min(320px, calc(100vw - 32px))',
        padding: config.space.S400,
        background: color.Surface.Container,
        color: color.Surface.OnContainer,
        border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
        borderRadius: config.radii.R400,
        boxShadow: '0 8px 30px rgba(0, 0, 0, 0.35)',
      }}
    >
      <Text size="H5">Keep your messages</Text>
      <Text size="T300">
        Private chats can only be read with keys kept in this browser. If you sign out or lose it,
        you can&apos;t read your old ones any more. A recovery key gets them back.
      </Text>
      <Box gap="200" justifyContent="End">
        <Button
          size="300"
          variant="Secondary"
          fill="Soft"
          onClick={() => {
            snooze(key);
            setOffer(false);
          }}
        >
          <Text size="B300">Later</Text>
        </Button>
        <Button
          size="300"
          onClick={() => {
            setOffer(false);
            setSetup(true);
          }}
        >
          <Text size="B300">Set Up</Text>
        </Button>
      </Box>
    </Box>
  );
}
