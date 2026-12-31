// Spear: "Make GIF or Emoji" in the menu of a picture or video: opens the maker with that file.
import React, { useState } from 'react';
import { Icon, Icons, MenuItem, Spinner, Text } from 'folds';
import type { MessageEventWithoutRoomId as MatrixEvent } from 'neurone/lib/api/types';
import { mxcToHttp } from '../../../../client/mxcToHttp';
import { useSetAtom } from 'jotai';
import { useClient } from '../../../hooks/useClient';
import { useMediaAuthentication } from '../../../hooks/useMediaAuthentication';
import {
  decryptFile,
  downloadEncryptedMedia,
  downloadMedia,
} from '../../../utils/matrix';
import { getBlobSafeMimeType } from '../../../utils/mimeTypes';
import { IEncryptedFile } from '../../../../types/matrix/common';
import { getComposerId } from '../../../state/room/roomInputDrafts';
import { spearFilesAtom } from '../../../state/spearFiles';
import { MediaMaker } from '../MediaMaker';
import * as css from './styles.css';

type MediaContent = {
  msgtype?: string;
  body?: string;
  filename?: string;
  url?: string;
  file?: IEncryptedFile;
  info?: { mimetype?: string; size?: number };
};
/** Bigger ones would fill a phone's memory before anything shows. */
const MAX_BYTES = 200 * 1024 * 1024;

/** The picture or video of a message (or sticker); undefined for anything else. */
const mediaOf = (mEvent: MatrixEvent): MediaContent | undefined => {
  const content = mEvent.content as MediaContent;
  const fits =
    mEvent.type === 'm.sticker' ||
    (mEvent.type === 'm.room.message' &&
      (content.msgtype === 'm.image' || content.msgtype === 'm.video'));
  return fits && (content.file?.url || content.url) ? content : undefined;
};

type MakeItemProps = {
  roomId: string;
  threadId?: string;
  mEvent: MatrixEvent;
  imagePackRooms?: string[];
  onClose: () => void;
};
export function MakeItem({ roomId, threadId, mEvent, imagePackRooms, onClose }: MakeItemProps) {
  const mx = useClient();
  const useAuthentication = useMediaAuthentication();
  const setFiles = useSetAtom(spearFilesAtom);
  const [file, setFile] = useState<File>();
  const [state, setState] = useState<'ready' | 'loading' | 'failed'>('ready');

  const media = mediaOf(mEvent);
  if (!media || (media.info?.size ?? 0) > MAX_BYTES) return null;

  const open = async () => {
    setState('loading');
    try {
      const src = mxcToHttp(mx.session.baseUrl, media.file?.url ?? media.url ?? '', useAuthentication).url();
      if (!src) throw new Error('no address');
      const kind = media.msgtype === 'm.video' ? 'video/mp4' : 'image/png';
      const type = getBlobSafeMimeType(media.info?.mimetype ?? kind);
      const encrypted = media.file;
      const blob = encrypted
        ? await downloadEncryptedMedia(src, (data) => decryptFile(data, type, encrypted))
        : await downloadMedia(src);
      const name = media.filename ?? media.body ?? 'picture';
      // The server's own type when there is one: a wrong one in the message would open it as the wrong thing.
      const real = /^(image|video)\//.test(blob.type) ? blob.type : type;
      setFile(new File([blob], name, { type: real }));
      setState('ready');
    } catch {
      setState('failed');
    }
  };

  return (
    <>
      {file && (
        <MediaMaker
          rooms={imagePackRooms ?? []}
          files={[file]}
          onFile={(made) => setFiles({ composerId: getComposerId(roomId, threadId), files: [made] })}
          requestClose={() => {
            setFile(undefined);
            onClose();
          }}
        />
      )}
      <MenuItem
        size="300"
        after={state === 'loading' ? <Spinner size="100" /> : <Icon size="100" src={Icons.Smile} />}
        radii="300"
        disabled={state === 'loading'}
        onClick={open}
      >
        <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
          {state === 'failed' ? "Couldn't load it. Try again" : 'Make GIF or Emoji'}
        </Text>
      </MenuItem>
    </>
  );
}
