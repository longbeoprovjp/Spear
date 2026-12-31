// Spear: opens the GIF, emoji and sticker maker from the settings.
import React, { useMemo, useState } from 'react';
import { Box, Button, Text } from 'folds';
import { useClient } from '../../../hooks/useClient';
import { useGlobalImagePacks } from '../../../hooks/useImagePacks';
import { SequenceCard } from '../../../components/sequence-card';
import { SettingTile } from '../../../components/setting-tile';
import { SequenceCardStyle } from '../styles.css';
import { MediaMaker } from '../../room/MediaMaker';

export function MakeOwn() {
  const mx = useClient();
  const {value: packs = []} = useGlobalImagePacks();
  const [open, setOpen] = useState(false);
  // The packs you use everywhere; those of one room are offered when you make one from its chat.
  const rooms = useMemo(
    () =>
      Array.from(new Set(packs.map((pack) => pack.address?.roomId)))
        .filter((id): id is string => !!id && mx.rooms.join.read.includes(id)),
    [mx, packs]
  );

  return (
    <Box direction="Column" gap="100">
      <Text size="L400">Make Your Own</Text>
      <SequenceCard
        className={SequenceCardStyle}
        variant="SurfaceVariant"
        direction="Column"
        gap="400"
      >
        <SettingTile
          title="From a picture or a short video"
          description="Turn it into an emoji, a sticker, a GIF or your profile picture."
          after={
            <Button
              variant="Secondary"
              fill="Soft"
              size="300"
              radii="300"
              outlined
              onClick={() => setOpen(true)}
            >
              <Text size="B300">Make</Text>
            </Button>
          }
        />
      </SequenceCard>
      {open && <MediaMaker rooms={rooms} requestClose={() => setOpen(false)} />}
    </Box>
  );
}
