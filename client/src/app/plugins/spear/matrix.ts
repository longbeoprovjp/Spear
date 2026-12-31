import { ObjectReader } from 'neurone/lib/utils';
// Matrix requests used by the Spear tools share Cinny's active session.
import type { ClientContext } from '../../../client/context';
import { ensureEncryptionSession } from '../../hooks/useEnsureRoomEncryptionSession';

export class MatrixError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly data: { error?: string; errcode?: string; session?: string }
  ) {
    super(data.error ?? 'Matrix request failed');
  }

  get errcode() {
    return this.data.errcode;
  }
}

export async function request<T = unknown>(
  ct: ClientContext,
  method: string,
  path: string,
  body?: object
): Promise<T> {
  const url = new URL('/_matrix/client/v3' + path, ct.session.baseUrl);
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: 'Bearer ' + ct.session.accessToken,
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new MatrixError(res.status, await res.json().catch(() => ({})));
  return res.json();
}

export const enc = encodeURIComponent;
export const joined = (ct: ClientContext, id: string) =>
  ct.state.join.create.read.some(({ roomId }) => roomId === id);

export const displayName = (ct: ClientContext, userId: string) => {
  for (const roomId of ct.roomToSummary.read.keys()) {
    const name = ObjectReader.string(
      ct.memberCache.getMember(roomId, userId)?.event.content,
      'displayname'
    );
    if (typeof name === 'string' && name) return name;
  }
  return undefined;
};

export const joinRoom = (ct: ClientContext, id: string) =>
  request<{ room_id: string }>(ct, 'POST', '/join/' + enc(id), {});

export const putState = (ct: ClientContext, id: string, type: string, body: object, key = '') =>
  request(ct, 'PUT', '/rooms/' + enc(id) + '/state/' + enc(type) + '/' + enc(key), body);

export const putAccountData = (ct: ClientContext, type: string, body: object) =>
  request(ct, 'PUT', '/user/' + enc(ct.session.userId) + '/account_data/' + enc(type), body);

export async function sendEvent(ct: ClientContext, roomId: string, type: string, content: object) {
  let wireType = type;
  let wireContent = content;
  if (ct.encryptedRooms.read.has(roomId)) {
    await ensureEncryptionSession(ct, roomId);
    const encrypted = await ct.machine.roomEncryption.encryptMessageEvent(roomId, type, content);
    wireType = 'm.room.encrypted';
    wireContent = JSON.parse(encrypted);
  }
  return request<{ event_id: string }>(
    ct,
    'PUT',
    '/rooms/' + enc(roomId) + '/send/' + enc(wireType) + '/' + enc(ct.getTxnId()),
    wireContent
  );
}

export async function uploadContent(
  ct: ClientContext,
  file: Blob,
  opts: {
    name?: string;
    type?: string;
    includeFilename?: boolean;
    progressHandler?: (p: { loaded: number; total: number }) => void;
  }
) {
  const url = new URL('/_matrix/media/v3/upload', ct.session.baseUrl);
  if (opts.name && opts.includeFilename !== false) url.searchParams.set('filename', opts.name);
  return new Promise<{ content_uri: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', 'Bearer ' + ct.session.accessToken);
    xhr.setRequestHeader('Content-Type', opts.type || file.type || 'application/octet-stream');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) opts.progressHandler?.(event);
    };
    xhr.responseType = 'json';
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && typeof xhr.response?.content_uri === 'string') {
        resolve(xhr.response);
      } else reject(new MatrixError(xhr.status, xhr.response ?? {}));
    };
    xhr.onerror = () => reject(new Error('Upload failed'));
    xhr.send(file);
  });
}

export type TimelineEvent = import('neurone/lib/api/types').ClientEventWithoutRoomId;

/** Decrypted events are kept, with the age they had the first time. Take the age from the copy that just arrived. */
const decrypt = async (ct: ClientContext, id: string, event: TimelineEvent): Promise<TimelineEvent> => {
  const clear = await ct.decryption.tryDecryptEvent(id, event);
  return event.unsigned ? { ...clear, unsigned: event.unsigned } : clear;
};

export async function messages(ct: ClientContext, id: string, limit: number, from?: string) {
  const params = new URLSearchParams({ dir: 'b', limit: String(limit) });
  if (from) params.set('from', from);
  const page = await request<{ chunk: TimelineEvent[]; end?: string }>(
    ct,
    'GET',
    '/rooms/' + enc(id) + '/messages?' + params
  );
  const chunk = await Promise.all(
    page.chunk.map((event) => decrypt(ct, id, event).catch(() => event))
  );
  return { ...page, chunk };
}

export function onTimeline(ct: ClientContext, id: string, receive: (event: TimelineEvent) => void) {
  let active = true;
  const unsubscribe = ct.sync.observable.subscribe((value) => {
    const events = value?.[1]?.rooms?.join?.[id]?.timeline?.events;
    events?.forEach((event) => {
      decrypt(ct, id, event)
        .then((clear) => {
          if (active) receive(clear);
        })
        .catch(console.error);
    });
  });
  return () => {
    active = false;
    unsubscribe();
  };
}
