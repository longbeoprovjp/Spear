// Spear: screen share quality, next to the Share screen button. The choice is saved in localStorage,
// where Element Call (same site) reads it each time sharing starts (element-call/src/livekit/spearScreenShare.ts;
// keep the ids in sync). Each viewer gets their own copy from the call server, so the menu shows what one
// viewer costs.
import React, { MouseEventHandler, useState } from 'react';
import {
  Box,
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

const KEY = 'spear.screenShareQuality';

const QUALITIES = [
  { id: 'best', name: 'Best', detail: '1440p, up to 120 fps', mbps: 35 },
  { id: 'sharp', name: 'Sharp', detail: '1440p 60 fps', mbps: 16 },
  { id: 'smooth', name: 'Smooth', detail: '1080p 60 fps', mbps: 8 },
  { id: 'light', name: 'Light', detail: '720p 30 fps', mbps: 3 },
];

const readQuality = (): string => {
  try {
    return localStorage.getItem(KEY) ?? 'best';
  } catch {
    return 'best';
  }
};

export function SpearScreenShareQuality({ sharing }: { sharing: boolean }) {
  const [cords, setCords] = useState<RectCords>();
  const [quality, setQuality] = useState(readQuality);

  const handleOpen: MouseEventHandler<HTMLButtonElement> = (evt) => {
    setQuality(readQuality());
    setCords(evt.currentTarget.getBoundingClientRect());
  };
  const choose = (id: string) => {
    try {
      localStorage.setItem(KEY, id);
    } catch {
      // private mode: the choice lasts until the page closes
    }
    setQuality(id);
    setCords(undefined);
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
                Screen share quality
              </Text>
              {QUALITIES.map((q) => (
                <MenuItem
                  key={q.id}
                  size="400"
                  radii="300"
                  aria-pressed={q.id === quality}
                  onClick={() => choose(q.id)}
                  after={q.id === quality ? <Icon size="100" src={Icons.Check} /> : undefined}
                >
                  <Box direction="Column">
                    <Text size="T300">
                      {q.name} · {q.detail}
                    </Text>
                    <Text size="T200" priority="300">
                      up to {q.mbps} Mbps per viewer
                    </Text>
                  </Box>
                </MenuItem>
              ))}
              <Text
                size="T200"
                priority="300"
                style={{ padding: `${config.space.S100} ${config.space.S200}` }}
              >
                {sharing
                  ? 'Applies the next time you share.'
                  : 'The call server sends one copy per viewer.'}
              </Text>
            </Box>
          </Menu>
        </FocusTrap>
      }
    >
      <IconButton
        variant="Surface"
        fill="Soft"
        radii="400"
        size="300"
        onClick={handleOpen}
        outlined
        aria-pressed={!!cords}
        title="Screen share quality"
        aria-label="Screen share quality"
      >
        <Icon size="100" src={Icons.ChevronTop} />
      </IconButton>
    </PopOut>
  );
}
