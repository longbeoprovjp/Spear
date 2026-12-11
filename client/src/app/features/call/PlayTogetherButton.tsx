// Spear: Play together in the call control bar. A small menu of the Play together games
// (pages/client/games/playGames.ts); choosing one opens its play page, with the call beside it.
import React, { MouseEventHandler, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box,
  Button,
  config,
  Icon,
  IconButton,
  Icons,
  Menu,
  MenuItem,
  PopOut,
  RectCords,
  Text,
  toRem,
} from 'folds';
import FocusTrap from 'focus-trap-react';
import { stopPropagation } from '../../utils/keyboard';
import { getGamesPath, getPlayTogetherPath } from '../../pages/pathUtils';
import { PLAY_GAMES } from '../../pages/client/games/playGames';

export function PlayTogetherButton() {
  const navigate = useNavigate();
  const [cords, setCords] = useState<RectCords>();

  const handleOpen: MouseEventHandler<HTMLButtonElement> = (evt) => {
    setCords(evt.currentTarget.getBoundingClientRect());
  };
  const go = (path: string) => {
    setCords(undefined);
    navigate(path);
  };

  return (
    <PopOut
      anchor={cords}
      position="Top"
      align="Center"
      content={
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: () => setCords(undefined),
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Menu style={{ width: toRem(260) }}>
            <Box direction="Column" gap="100" style={{ padding: config.space.S200 }}>
              <Text size="L400" style={{ padding: `${config.space.S100} ${config.space.S200}` }}>
                Play together
              </Text>
              {PLAY_GAMES.map((g) => (
                <MenuItem
                  key={g.id}
                  size="300"
                  radii="300"
                  onClick={() => go(getPlayTogetherPath(g.id))}
                  before={
                    <Box
                      alignItems="Center"
                      justifyContent="Center"
                      style={{
                        width: toRem(26),
                        height: toRem(26),
                        borderRadius: config.radii.R300,
                        color: '#fff',
                        background: `linear-gradient(135deg, hsl(${g.hue} 45% 34%), hsl(${(g.hue + 40) % 360} 50% 16%))`,
                      }}
                      aria-hidden
                    >
                      <Text size="T300" style={{ color: '#fff' }}>
                        {g.mark}
                      </Text>
                    </Box>
                  }
                >
                  <Text size="T300" truncate>
                    {g.name}
                  </Text>
                </MenuItem>
              ))}
              <Button
                size="300"
                radii="300"
                variant="Secondary"
                fill="None"
                onClick={() => go(getGamesPath())}
              >
                <Text size="B300">All games</Text>
              </Button>
            </Box>
          </Menu>
        </FocusTrap>
      }
    >
      <IconButton
        variant="Surface"
        fill="Soft"
        radii="400"
        size="400"
        onClick={handleOpen}
        outlined
        aria-pressed={!!cords}
        title="Play together"
      >
        <Icon size="400" src={Icons.Play} />
      </IconButton>
    </PopOut>
  );
}
