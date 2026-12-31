// Spear: your keys (plugins/spear/keybinds.ts) in React, and the call keys that work outside the call.
import { useEffect, useSyncExternalStore } from 'react';
import {
  endsHold,
  getKeys,
  isKeyFor,
  KeyAction,
  Keys,
  pressedKey,
  subscribeKeys,
  worksWhileTyping,
} from '../plugins/spear/keybinds';
import { CallEmbed } from '../plugins/call';
import { toggleShare } from '../plugins/spear/gpuShare';

export const useKeys = (): Keys => useSyncExternalStore(subscribeKeys, getKeys);

/**
 * Call keys while the chat has the focus. Only keys that don't type anything count there (Ctrl+Shift+M,
 * not M). While the call itself has the focus, Element Call handles its own keys
 * (element-call/src/useCallViewKeyboardShortcuts.ts); sound, screen and leaving are ours there too.
 */
export const useCallKeys = (embed: CallEmbed, joined: boolean): void => {
  useEffect(() => {
    if (!joined) return undefined;
    const { control } = embed;
    let held: { combo: string; code: string } | undefined; // push to talk: the key being held
    let talk: Promise<unknown> = Promise.resolve();

    const setMicrophone = (on: boolean) => {
      // One after the other: a short press must end muted, however slow the call answers.
      talk = talk
        .then(() => (control.microphone === on ? undefined : control.toggleMicrophone()))
        .catch(() => undefined);
    };

    const run = (evt: KeyboardEvent, action: KeyAction, callback: () => unknown): boolean => {
      if (!isKeyFor(action, evt)) return false;
      evt.preventDefault();
      if (!evt.repeat) callback();
      return true;
    };
    const runOurs = (evt: KeyboardEvent): boolean =>
      run(evt, 'callDeafen', () => control.toggleSound()) ||
      run(evt, 'callScreen', () => toggleShare(embed, control.screenshare).catch(() => undefined)) ||
      run(evt, 'callLeave', () => embed.hangup());

    const handleKeyDown = (evt: KeyboardEvent) => {
      const combo = pressedKey(evt);
      if (!combo || !worksWhileTyping(combo)) return;
      if (runOurs(evt)) return;
      if (run(evt, 'callMute', () => control.toggleMicrophone())) return;
      if (run(evt, 'callVideo', () => control.toggleVideo())) return;
      run(evt, 'callTalk', () => {
        held = { combo, code: evt.code };
        setMicrophone(true);
      });
    };
    const handleRelease = (evt: Event) => {
      if (!held || (evt instanceof KeyboardEvent && !endsHold(held.combo, evt, held.code))) return;
      held = undefined;
      setMicrophone(false);
    };

    const handleInCall = (evt: KeyboardEvent) => {
      const combo = pressedKey(evt);
      // Plain keys are for typing while a text field of the call has the focus.
      const typing = (evt.target as Element | null)?.closest?.('input, textarea, select');
      if (combo && (!typing || worksWhileTyping(combo))) runOurs(evt);
    };

    const callWindow = embed.iframe.contentWindow;
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleRelease);
    window.addEventListener('blur', handleRelease);
    callWindow?.addEventListener('keydown', handleInCall);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleRelease);
      window.removeEventListener('blur', handleRelease);
      callWindow?.removeEventListener('keydown', handleInCall);
    };
  }, [embed, joined]);
};
