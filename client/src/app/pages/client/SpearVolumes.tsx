import { useAccountData } from '../../hooks/storage/useAccountData';
import { putAccountData } from '../../plugins/spear/matrix';
// Spear: keeps your call and soundboard volumes in your account, so they're the same on your
// other devices. The sliders are in VolumeButton.tsx and on people's tiles in the call.
import { useEffect, useRef } from 'react';
import { useClient } from '../../hooks/useClient';
import {
  cleanVolumes,
  getVolumes,
  sameVolumes,
  saveVolumes,
  subscribeVolumes,
} from '../../plugins/spear/volumes';

const VOLUMES_EVENT = 'io.spear.volumes';

// Set while this browser has a change that isn't in the account yet, also after a reload.
const UNSENT = 'spear-volumes-unsent';
const isUnsent = () => localStorage.getItem(UNSENT) !== null;

export function SpearVolumes() {
  const mx = useClient();
  const { value } = useAccountData(VOLUMES_EVENT);
  const account = useRef(value);
  useEffect(() => {
    account.current = value;
    if (value && !isUnsent()) saveVolumes(cleanVolumes(value.content));
  }, [value]);

  useEffect(() => {
    let timer: number | undefined;
    let sending = false;
    let stopped = false;

    const inAccount = () => {
      const content = account.current?.content;
      return content && cleanVolumes(content);
    };
    const take = () => {
      const volumes = inAccount();
      if (volumes && !isUnsent()) saveVolumes(volumes);
    };
    // One at a time, so an older change can't arrive last.
    const send = async () => {
      timer = undefined;
      if (sending) return;
      sending = true;
      const volumes = getVolumes();
      try {
        await putAccountData(mx, VOLUMES_EVENT, volumes);
        account.current = {type: VOLUMES_EVENT, content: volumes};
      } catch {
        return; // Stays marked: the next change or the next start tries again.
      } finally {
        sending = false;
      }
      if (sameVolumes(volumes, getVolumes())) localStorage.removeItem(UNSENT);
      if (stopped) return;
      if (!isUnsent()) take();
      else if (timer === undefined) send();
    };
    const changed = () => {
      window.clearTimeout(timer);
      timer = undefined;
      if (!sending && sameVolumes(getVolumes(), inAccount() ?? cleanVolumes({}))) {
        localStorage.removeItem(UNSENT);
        return;
      }
      localStorage.setItem(UNSENT, '1');
      timer = window.setTimeout(send, 500);
    };
    if (isUnsent()) changed();
    else take();
    const unsubscribe = subscribeVolumes(changed);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [mx]);

  return null;
}
