// Spear: true when the small cards (tour, recovery key) must stay away, so they never cover a
// call's buttons or a game on its Play together page.
import { useAtomValue } from 'jotai';
import { useMatch } from 'react-router-dom';
import { PLAY_TOGETHER_PATH } from '../pages/paths';
import { callEmbedAtom } from '../state/callEmbed';

export const useCardsHidden = (): boolean => {
  const inCall = !!useAtomValue(callEmbedAtom);
  const inGame = !!useMatch(PLAY_TOGETHER_PATH);
  return inCall || inGame;
};
