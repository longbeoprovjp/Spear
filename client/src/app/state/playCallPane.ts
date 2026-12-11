// Spear: true while a Play together page shows the call beside the game (PlayTogether.tsx), so
// CallEmbedProvider keeps the call visible although its room isn't the one open.
import { atom } from 'jotai';

export const playCallPaneAtom = atom<boolean>(false);
