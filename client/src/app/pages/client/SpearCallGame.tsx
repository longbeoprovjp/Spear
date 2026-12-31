// Spear: offer to join a game started by someone in the call.
import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Box, Button, color, config, Text } from 'folds';
import { useCallGame } from '../../hooks/useCallGame';
import { getPlayTogetherPath } from '../pathUtils';
import { cleanLink } from './games/playGames';

const answered = new Set<string>();

export function SpearCallGame() {
  const current = useCallGame();
  const navigate = useNavigate();
  const location = useLocation();
  const [, setAnswered] = useState<string>();

  // Opened from the menu or the message: that's an answer too.
  const opened =
    !!current &&
    location.pathname.replace(/\/$/, '').endsWith(`/games/play/${current.game.id}`) &&
    cleanLink(current.game, new URLSearchParams(location.search).get('join') ?? '') ===
      current.invite;
  const id = current?.eventId;
  useEffect(() => {
    if (opened && id) answered.add(id);
  }, [opened, id]);

  if (!current || current.mine || opened || answered.has(current.eventId)) return null;
  const { eventId, name, game, invite } = current;

  const answer = (join: boolean) => {
    answered.add(eventId);
    setAnswered(eventId);
    if (join) navigate(getPlayTogetherPath(game.id, invite));
  };

  return (
    <Box
      as="section"
      role="status"
      aria-label="Game in your call"
      direction="Column"
      gap="200"
      style={{
        position: 'fixed',
        top: 'calc(64px + env(safe-area-inset-top))',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 9998,
        width: 'min(320px, calc(100vw - 32px))',
        maxHeight: 'calc(100dvh - 152px - env(safe-area-inset-top) - env(safe-area-inset-bottom))',
        overflowY: 'auto',
        boxSizing: 'border-box',
        padding: config.space.S400,
        background: color.Surface.Container,
        color: color.Surface.OnContainer,
        border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
        borderRadius: config.radii.R400,
        boxShadow: '0 8px 30px rgba(0, 0, 0, 0.35)',
      }}
    >
      <Text size="H5" style={{ overflowWrap: 'anywhere' }}>
        {name} wants to play {game.name}
      </Text>
      <Text size="T300">Join to play in the same room. The call keeps running.</Text>
      <Box gap="200" justifyContent="End">
        <Button size="300" variant="Secondary" fill="Soft" onClick={() => answer(false)}>
          <Text size="B300">Cancel</Text>
        </Button>
        <Button size="300" variant="Primary" onClick={() => answer(true)}>
          <Text size="B300">Join</Text>
        </Button>
      </Box>
    </Box>
  );
}
