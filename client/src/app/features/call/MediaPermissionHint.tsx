// Spear: explain blocked microphone/camera before joining. If the browser has blocked the mic for
// this site (Brave never asks again once it's blocked), joining waits forever for a permission
// that never comes and the Join button just spins.
import React, { useEffect, useState } from 'react';
import { Box, color, Text } from 'folds';

type PermissionName = 'microphone' | 'camera';
type State = PermissionStatus['state'] | 'unknown';

/** The browser's permission state for the mic or camera, kept up to date. */
export function useMediaPermission(name: PermissionName): State {
  const [state, setState] = useState<State>('unknown');
  useEffect(() => {
    let status: PermissionStatus | undefined;
    let alive = true;
    const update = () => status && alive && setState(status.state);
    navigator.permissions
      ?.query({ name: name as unknown as globalThis.PermissionName })
      .then((s) => {
        status = s;
        update();
        s.addEventListener('change', update);
      })
      .catch(() => undefined); // not supported (e.g. camera in Firefox): stay 'unknown'
    return () => {
      alive = false;
      status?.removeEventListener('change', update);
    };
  }, [name]);
  return state;
}

const STEPS =
  'Click the icon to the left of the address bar, open Site settings, set it to Allow, then reload the page.';

type MediaPermissionHintProps = {
  micDenied: boolean;
  cameraDenied: boolean;
  /** Joining has been spinning for a while. */
  slow: boolean;
};
export function MediaPermissionHint({ micDenied, cameraDenied, slow }: MediaPermissionHintProps) {
  let text: string | undefined;
  if (micDenied && cameraDenied) {
    text = `Your browser is blocking the microphone and camera for Spear. ${STEPS}`;
  } else if (micDenied) {
    text = `Your browser is blocking the microphone for Spear. ${STEPS} Or turn your mic off above to join without it.`;
  } else if (cameraDenied) {
    text = `Your browser is blocking the camera for Spear. ${STEPS} Or turn your camera off above to join without it.`;
  } else if (slow) {
    text =
      'Still joining? Your browser may be waiting for you to allow the microphone: look for a prompt or a mic icon in the address bar.';
  }
  if (!text) return null;
  return (
    <Box style={{ maxWidth: '28rem', padding: '0 0.5rem' }}>
      <Text size="T200" align="Center" style={{ color: color.Warning.Main }}>
        {text}
      </Text>
    </Box>
  );
}
