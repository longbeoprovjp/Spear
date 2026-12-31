// Spear demo: where a picture or file (mxc:// address) really lives.
export const MEDIA_BASE = `${import.meta.env.BASE_URL}demo-media/`;

/** What the visitor uploaded, by media id. */
export const uploads = new Map<string, Blob>();
const blobUrls = new Map<string, string>();

/** A file next to the app, or something the visitor uploaded. */
export function mediaUrl(mxc: string): string {
  const id = mxc.slice(mxc.lastIndexOf('/') + 1);
  const up = uploads.get(id);
  if (up) {
    let u = blobUrls.get(id);
    if (!u) {
      u = URL.createObjectURL(up);
      blobUrls.set(id, u);
    }
    return u;
  }
  return MEDIA_BASE + id;
}
