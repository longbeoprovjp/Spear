// Spear: the quick tour. A few small pop-ups that point at the real buttons in the left bar. Offered
// once per browser in a small card, never started by itself; Settings -> Take the Tour starts it any time.
// The buttons are found by the data-tour marks in SidebarNav.tsx; a step whose button isn't there is skipped.
import React, { useCallback, useEffect, useState } from 'react';
import { driver, DriveStep } from 'driver.js';
import 'driver.js/dist/driver.css';
import './SpearTour.css';
import { Box, Button, color, config, Text } from 'folds';
import { useCardsHidden } from '../../hooks/useCardsHidden';

const KEY = 'spear-tour';
const START = 'spear-tour-start';
const OFFER_AFTER_MS = 4000; // let the chats load first

const STEPS: { at: string; title: string; text: string }[] = [
  {
    at: 'home',
    title: 'Your rooms',
    text: 'Rooms you joined are listed here. Click one to open it.',
  },
  {
    at: 'direct',
    title: 'Private chats and calls',
    text: 'Message one person, or start a <b>call</b> with the camera button at the top of the chat. You can share your screen in a call.',
  },
  {
    at: 'spaces',
    title: 'Spaces',
    text: 'A space is a group of rooms, like a server on Discord. Yours are listed here.',
  },
  { at: 'explore', title: 'Find more rooms', text: 'See the rooms and spaces you can join.' },
  {
    at: 'games',
    title: 'Games',
    text: 'See which games are set up and how to join them, or play one together during a call.',
  },
  {
    at: 'soundboard',
    title: 'Soundboard',
    text: 'Short clips that anyone can play in a voice call. You can add your own.',
  },
  {
    at: 'gallery',
    title: 'Gallery',
    text: "Pictures and videos from your chats in one place, so you don't have to scroll back for them.",
  },
  {
    at: 'bots',
    title: 'Bots',
    text: 'Set up a bot to keep an eye on something for you. It posts alerts in its own room.',
  },
  {
    at: 'inbox',
    title: 'Inbox',
    text: 'Messages you missed and invitations from others wait here.',
  },
  {
    at: 'settings',
    title: 'Settings',
    text: 'Change your name, picture, colours and notifications. Under <b>Devices</b>, turn on verification so you can still read your private messages when you sign in somewhere new. This tour is in here too.',
  },
];

const target = (at: string) =>
  document.querySelector(`[data-tour="${at}"] button`) as HTMLElement | null;
const visible = (at: string) => !!target(at)?.getClientRects().length;

const remember = (answer: string) => {
  try {
    localStorage.setItem(KEY, answer);
  } catch {
    // storage is blocked: nothing to remember it in
  }
};
const shouldOffer = () => {
  try {
    if (localStorage.getItem(KEY)) return false;
    localStorage.setItem(`${KEY}-test`, '1'); // can't remember the answer: don't ask every time
    localStorage.removeItem(`${KEY}-test`);
    return true;
  } catch {
    return false;
  }
};

/** Settings calls this after closing itself; SpearTour below does the work. */
export const startSpearTour = () => window.dispatchEvent(new Event(START));

function runTour() {
  const steps: DriveStep[] = STEPS.filter((s) => visible(s.at)).map((s) => ({
    element: () => target(s.at) ?? document.body,
    popover: { title: s.title, description: s.text, side: 'right', align: 'start' },
  }));
  if (!steps.length) return undefined;
  const tour = driver({
    popoverClass: 'spear-tour',
    showProgress: true,
    progressText: '{{current}} of {{total}}',
    nextBtnText: 'Next',
    prevBtnText: 'Back',
    doneBtnText: 'Done',
    animate: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    stagePadding: 4,
    stageRadius: 12,
    disableActiveInteraction: true,
    overlayClickBehavior: () => undefined, // a stray tap neither ends the tour nor opens something
    steps,
  });
  tour.drive();
  return tour;
}

export function SpearTour() {
  const hidden = useCardsHidden();
  const [offer, setOffer] = useState(false);

  const start = useCallback(() => {
    remember('seen');
    setOffer(false);
    return runTour();
  }, []);

  useEffect(() => {
    let tour: ReturnType<typeof runTour>;
    const onStart = () => {
      tour?.destroy();
      tour = start();
    };
    window.addEventListener(START, onStart);
    return () => {
      window.removeEventListener(START, onStart);
      tour?.destroy();
    };
  }, [start]);

  useEffect(() => {
    // Not over a call or a game; afterwards it looks for a good moment again.
    if (hidden) setOffer(false);
    if (hidden || !shouldOffer()) return undefined;
    // On a phone the left bar is hidden while a chat is open: wait until it's back.
    const timer = window.setInterval(() => {
      // Started from Settings in the meantime.
      if (!shouldOffer()) {
        window.clearInterval(timer);
        return;
      }
      if (!visible('home') || document.querySelector('[role="dialog"]')) return;
      window.clearInterval(timer);
      setOffer(true);
    }, OFFER_AFTER_MS);
    return () => window.clearInterval(timer);
  }, [hidden]);

  if (!offer || hidden) return null;
  return (
    <Box
      as="section"
      aria-label="Tour"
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
      <Text size="H5">Want a quick tour?</Text>
      <Text size="T300">It takes about a minute. You can find it in Settings later, too.</Text>
      <Box gap="200" justifyContent="End">
        <Button
          size="300"
          variant="Secondary"
          fill="Soft"
          onClick={() => {
            remember('no');
            setOffer(false);
          }}
        >
          <Text size="B300">No thanks</Text>
        </Button>
        <Button size="300" onClick={startSpearTour}>
          <Text size="B300">Show me</Text>
        </Button>
      </Box>
    </Box>
  );
}
