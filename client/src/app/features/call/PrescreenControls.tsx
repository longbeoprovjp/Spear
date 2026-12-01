import React, { useCallback, useEffect, useState } from 'react';
import { Box, Button, Icon, Icons, Spinner, Text } from 'folds';
import { SequenceCard } from '../../components/sequence-card';
import * as css from './styles.css';
import { ChatButton, ControlDivider, MicrophoneButton, SoundButton, VideoButton } from './Controls';
import { useIsDirectRoom, useRoom } from '../../hooks/useRoom';
import { useCallEmbed, useCallJoined, useCallStart } from '../../hooks/useCallEmbed';
import { useCallPreferences } from '../../state/hooks/callPreferences';
import { MediaPermissionHint, useMediaPermission } from './MediaPermissionHint';

type PrescreenControlsProps = {
  canJoin?: boolean;
};
export function PrescreenControls({ canJoin }: PrescreenControlsProps) {
  const room = useRoom();
  const callEmbed = useCallEmbed();
  const callJoined = useCallJoined(callEmbed);
  const direct = useIsDirectRoom();

  const inOtherCall = callEmbed && callEmbed.roomId !== room.roomId;

  const startCall = useCallStart(direct);
  const joining = callEmbed?.roomId === room.roomId && !callJoined;

  const { microphone, video, sound, toggleMicrophone, toggleVideo, toggleSound } =
    useCallPreferences();

  // Spear: a blocked mic or camera makes joining hang; say so instead (MediaPermissionHint).
  const micDenied = useMediaPermission('microphone') === 'denied' && microphone;
  const cameraDenied = useMediaPermission('camera') === 'denied' && video;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!joining) {
      setSlow(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setSlow(true), 15000);
    return () => window.clearTimeout(timer);
  }, [joining]);

  const disabled = inOtherCall || !canJoin || micDenied || cameraDenied;

  const handleMicrophoneToggle = useCallback(async () => toggleMicrophone(), [toggleMicrophone]);
  const handleVideoToggle = useCallback(async () => toggleVideo(), [toggleVideo]);

  return (
    <Box direction="Column" alignItems="Center" gap="200">
      <SequenceCard
        className={css.ControlCard}
        variant="SurfaceVariant"
        gap="400"
        radii="500"
        alignItems="Center"
        justifyContent="SpaceBetween"
        wrap="Wrap"
      >
        <Box shrink="No" alignItems="Inherit" justifyContent="SpaceBetween" gap="200">
          <MicrophoneButton enabled={microphone} onToggle={handleMicrophoneToggle} />
          <SoundButton enabled={sound} onToggle={toggleSound} />
        </Box>
        <ControlDivider />
        <Box shrink="No" alignItems="Inherit" justifyContent="SpaceBetween" gap="200">
          <VideoButton enabled={video} onToggle={handleVideoToggle} />
          <ChatButton />
        </Box>
        <Box grow="Yes" direction="Column">
          <Button
            variant={disabled ? 'Secondary' : 'Success'}
            fill={disabled ? 'Soft' : 'Solid'}
            onClick={() => startCall(room, { microphone, video, sound })}
            disabled={disabled || joining}
            before={
              joining ? (
                <Spinner variant="Success" fill="Solid" size="200" />
              ) : (
                <Icon src={Icons.Phone} size="200" filled />
              )
            }
          >
            <Text size="B400">Join</Text>
          </Button>
        </Box>
      </SequenceCard>
      <MediaPermissionHint micDenied={micDenied} cameraDenied={cameraDenied} slow={slow} />
    </Box>
  );
}
