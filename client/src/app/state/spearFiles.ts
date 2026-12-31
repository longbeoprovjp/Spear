// Spear: hands files to the message box of the open room from elsewhere (a GIF made from a message in
// the chat, features/room/message/MakeItem.tsx). RoomInput takes them and empties this again.
import { atom } from 'jotai';

export const spearFilesAtom = atom<{ composerId: string; files: File[] } | undefined>(undefined);
