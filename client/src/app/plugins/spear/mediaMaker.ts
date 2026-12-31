// Spear: turns pictures and short videos into a GIF, or a small emoji or sticker picture, inside the
// browser. Used by features/room/MediaMaker.tsx. The GIF library is only loaded when it's needed.
// One frame after the other, on purpose: a video can only be at one place at a time.
/* eslint-disable no-await-in-loop, no-restricted-syntax, no-plusplus */
import workerFile from 'modern-gif/worker?url';

// With ?url it is an address; the library's own types say otherwise.
const workerUrl = workerFile as unknown as string;

export type Crop = { x: number; y: number; width: number; height: number };

export type Source = {
  kind: 'video' | 'gif' | 'pictures';
  width: number;
  height: number;
  duration: number; // seconds, 0 for a still
  /** Draws the crop at this time in seconds onto the whole canvas. */
  draw: (
    ctx: CanvasRenderingContext2D,
    time: number,
    crop: Crop,
    pictureSeconds?: number
  ) => Promise<void>;
  close: () => void;
};

export type MakeOptions = {
  name: string;
  start: number;
  end: number;
  fps: number;
  crop: Crop;
  width: number;
  height: number;
  maxBytes: number;
};

export const PICTURE_SECONDS = 0.8;
export const MAX_FRAMES = 300;
/** 3 * 0.8 is a little over 2.4 to a computer: without this a series repeats or skips a picture. */
const HAIR = 1e-6;

export const frameTimes = (start: number, end: number, fps: number): number[] => {
  const length = end - start;
  if (!(length > 0) || !(fps > 0)) return [start];
  const rate = Math.min(fps, MAX_FRAMES / length);
  const times = [start];
  for (let i = 1; i < MAX_FRAMES; i++) {
    const time = start + i / rate;
    if (time >= end - HAIR) break;
    times.push(time);
  }
  return times;
};

export const containedSize = (
  width: number,
  height: number,
  max: number
): { width: number; height: number } => {
  const scale = Math.min(1, Math.floor(max) / Math.max(1, width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

export const squareCrop = (
  width: number,
  height: number,
  zoom: number,
  cx: number,
  cy: number
): Crop => {
  const side = Math.min(width, height) / Math.max(1, zoom);
  return {
    x: Math.max(0, Math.min(width - side, cx * width - side / 2)),
    y: Math.max(0, Math.min(height - side, cy * height - side / 2)),
    width: side,
    height: side,
  };
};

export const nextTry = (
  width: number,
  height: number,
  fps: number,
  colors: number,
  bytes: number,
  maxBytes: number
): { width: number; height: number; fps: number; colors: number } | undefined => {
  const scale = Math.max(0.6, Math.sqrt(maxBytes / bytes) * 0.95);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  if (Math.max(w, h) < 32) return undefined;
  return {
    width: w,
    height: h,
    fps: Math.min(fps, Math.max(8, Math.round(fps * 0.8))),
    colors: Math.min(colors, 128),
  };
};

const drawCrop = (ctx: CanvasRenderingContext2D, image: CanvasImageSource, crop: Crop): void => {
  ctx.drawImage(
    image,
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    0,
    0,
    ctx.canvas.width,
    ctx.canvas.height
  );
};

// ---------- video ----------

const videoError = (): Error => new Error("This browser can't play that video. Try an MP4.");

const waitForVideo = (
  video: HTMLVideoElement,
  events: string[],
  timeout: number,
  start: () => void,
  allowTimeout = false
): Promise<void> =>
  new Promise((resolve, reject) => {
    /* eslint-disable no-use-before-define */
    const clean = (): void => {
      clearTimeout(timer);
      events.forEach((event) => video.removeEventListener(event, ready));
      video.removeEventListener('error', failed);
    };
    /* eslint-enable no-use-before-define */
    const ready = (): void => {
      clean();
      resolve();
    };
    const failed = (): void => {
      clean();
      reject(videoError());
    };
    const timer = setTimeout(allowTimeout ? ready : failed, timeout);
    events.forEach((event) => video.addEventListener(event, ready));
    video.addEventListener('error', failed);
    try {
      start();
    } catch {
      failed();
    }
  });

const openVideo = async (file: File): Promise<Source> => {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(file);
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  };

  try {
    await waitForVideo(video, ['loadeddata'], 15000, () => {
      video.src = url;
    });
    // Some recordings only tell us their length once we've looked for the end.
    if (!Number.isFinite(video.duration)) {
      await waitForVideo(
        video,
        ['durationchange', 'seeked'],
        3000,
        () => {
          video.currentTime = 1e7;
        },
        true
      );
      video.currentTime = 0;
    }
    const { duration, videoWidth: width, videoHeight: height } = video;
    if (!Number.isFinite(duration)) throw videoError();

    // A second seek would cancel the first, even when the two draws use different canvases.
    let pending = Promise.resolve();
    const draw: Source['draw'] = (ctx, time, crop) => {
      const result = pending.then(async () => {
        if (closed) throw videoError();
        const target = Math.max(0, Math.min(time, duration - 0.01));
        if (video.seeking || video.readyState < 2 || Math.abs(video.currentTime - target) > 0.001) {
          await waitForVideo(video, ['seeked'], 5000, () => {
            video.currentTime = target;
          });
        }
        if (closed) throw videoError();
        drawCrop(ctx, video, crop);
      });
      pending = result.catch(() => undefined);
      return result;
    };
    return { kind: 'video', width, height, duration, draw, close };
  } catch {
    close();
    throw videoError();
  }
};

// ---------- pictures and GIFs ----------

const pictureError = (file: File): Error => new Error(`This browser can't open ${file.name}.`);

// Each decoded frame takes a whole canvas, even when only a small part changes.
const checkGifSize = (buffer: ArrayBuffer, file: File): void => {
  const bytes = new Uint8Array(buffer);
  const header = String.fromCharCode(...bytes.subarray(0, 6));
  if (bytes.length < 13 || (header !== 'GIF87a' && header !== 'GIF89a')) throw pictureError(file);
  const width = bytes[6] + bytes[7] * 256;
  const height = bytes[8] + bytes[9] * 256;
  if (!width || !height) throw pictureError(file);
  const tableSize = (packed: number) => (packed >= 0x80 ? 3 * 2 ** ((packed % 8) + 1) : 0);
  let at = 13 + tableSize(bytes[10]);
  let frames = 0;

  while (at < bytes.length) {
    const block = bytes[at++];
    if (block === 0x3b && frames > 0) return;
    if (block === 0x21) {
      at += 1;
    } else if (block === 0x2c) {
      if (at + 9 > bytes.length) throw pictureError(file);
      frames += 1;
      if (width * height * frames * 4 > 400 * 1024 * 1024) {
        throw new Error('This GIF is too big to work with here. Try a shorter or smaller one.');
      }
      at += 9 + tableSize(bytes[at + 8]);
      at += 1;
    } else {
      throw pictureError(file);
    }

    // Both extensions and compressed image data end with an empty sub-block.
    while (at < bytes.length && bytes[at] !== 0) at += 1 + bytes[at];
    if (at >= bytes.length) throw pictureError(file);
    at += 1;
  }
  if (frames === 0) throw pictureError(file);
};

const openGif = async (file: File): Promise<Source | undefined> => {
  const pictures: ImageBitmap[] = [];
  const close = (): void => {
    pictures.forEach((picture) => picture.close());
    pictures.length = 0;
  };

  // Some programs leave out the end marker. Browsers play such a GIF, modern-gif reads past its end.
  const buffer = await new Blob([file, new Uint8Array([0x3b])]).arrayBuffer().catch(() => {
    throw pictureError(file);
  });
  checkGifSize(buffer, file);
  try {
    const { decode, decodeFrames } = await import('modern-gif');
    const { width, height, frames } = decode(buffer);
    if (frames.length <= 1) return undefined;

    const decoded = await decodeFrames(buffer, { workerUrl });
    const ends: number[] = [];
    let duration = 0;
    for (const frame of decoded) {
      const image = new ImageData(new Uint8ClampedArray(frame.data), width, height);
      pictures.push(await createImageBitmap(image));
      // Browsers give very short delays a tenth of a second.
      duration += frame.delay < 20 ? 100 : frame.delay;
      ends.push(duration);
    }
    if (!pictures.length) throw pictureError(file);

    return {
      kind: 'gif',
      width,
      height,
      duration: duration / 1000,
      draw: async (ctx, time, crop) => {
        const index = ends.findIndex((end) => time * 1000 < end - HAIR);
        drawCrop(ctx, pictures[index < 0 ? pictures.length - 1 : index], crop);
      },
      close,
    };
  } catch {
    close();
    throw pictureError(file);
  }
};

/** Why these files can't be opened together, if they can't. */
export const selectionProblem = (files: File[]): string | undefined => {
  const videos = files.filter((file) => file.type.startsWith('video/'));
  if (videos.length === 0 || files.length === 1) return undefined;
  if (videos.length === files.length) return 'Pick one video at a time.';
  return 'Pick either one video or pictures, not both.';
};

export const openSource = async (files: File[]): Promise<Source> => {
  const problem = selectionProblem(files);
  if (problem) throw new Error(problem);

  const first = files[0];
  if (!first) throw new Error('Choose a picture or a video.');
  if (first.type.startsWith('video/')) return openVideo(first);
  if (files.some((file) => !file.type.startsWith('image/')))
    throw new Error('Only pictures and videos work here.');

  if (files.length === 1 && first.type === 'image/gif') {
    const gif = await openGif(first);
    if (gif) return gif;
  }

  const pictures: ImageBitmap[] = [];
  const close = (): void => {
    pictures.forEach((picture) => picture.close());
    pictures.length = 0;
  };
  for (const file of files) {
    if (files.length > 1 && file.type === 'image/gif') {
      try {
        checkGifSize(await file.arrayBuffer(), file);
      } catch (e) {
        close();
        throw e;
      }
    }
    try {
      pictures.push(await createImageBitmap(file));
    } catch {
      close();
      throw pictureError(file);
    }
  }

  const { width, height } = pictures[0];
  return {
    kind: 'pictures',
    width,
    height,
    duration: pictures.length === 1 ? 0 : pictures.length * PICTURE_SECONDS,
    draw: async (ctx, time, crop, pictureSeconds = PICTURE_SECONDS) => {
      const index = Math.max(
        0,
        Math.min(pictures.length - 1, Math.floor(time / pictureSeconds + HAIR))
      );
      const picture = pictures[index];
      // Map the crop back through the centred cover, saving an intermediate canvas.
      const scale = Math.max(width / picture.width, height / picture.height);
      drawCrop(ctx, picture, {
        x: (picture.width - width / scale) / 2 + crop.x / scale,
        y: (picture.height - height / scale) / 2 + crop.y / scale,
        width: crop.width / scale,
        height: crop.height / scale,
      });
    },
    close,
  };
};

// ---------- making the file ----------

const tooBig = (): Error => new Error('That stays too big. Choose a shorter part.');

const checkAbort = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
};

const canvasBlob = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("This browser can't save that picture."));
      },
      type,
      quality
    );
  });

export const makeFile = async (
  source: Source,
  options: MakeOptions,
  onProgress?: (done: number) => void,
  signal?: AbortSignal
): Promise<File> => {
  checkAbort(signal);
  const { name, start, end, crop, maxBytes } = options;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error("This browser can't draw that picture.");

  let reported = 0;
  const progress = (done: number): void => {
    if (done <= reported) return;
    reported = done;
    onProgress?.(done);
  };
  const resize = (width: number, height: number): void => {
    canvas.width = width;
    canvas.height = height;
    // Changing either dimension resets the context's settings.
    ctx.imageSmoothingQuality = 'high';
  };
  const finish = (blob: Blob, extension: string): File => {
    checkAbort(signal);
    const file = new File([blob], `${name}.${extension}`, { type: `image/${extension}` });
    progress(1);
    return file;
  };

  let { width, height, fps } = options;
  if (source.duration === 0) {
    for (;;) {
      checkAbort(signal);
      resize(width, height);
      await source.draw(ctx, 0, crop);
      progress(0.7);
      checkAbort(signal);
      const png = await canvasBlob(canvas, 'image/png');
      checkAbort(signal);
      if (png.size <= maxBytes) return finish(png, 'png');

      progress(0.85);
      checkAbort(signal);
      const webp = await canvasBlob(canvas, 'image/webp', 0.9);
      checkAbort(signal);
      // Browsers without a WebP encoder can silently give us another PNG.
      if (webp.type === 'image/webp' && webp.size <= maxBytes) return finish(webp, 'webp');
      if (width <= 1 && height <= 1) throw tooBig();
      width = Math.max(1, Math.floor(width * 0.8));
      height = Math.max(1, Math.floor(height * 0.8));
    }
  }

  const pictureSeconds = source.kind === 'pictures' ? 1 / fps : undefined;
  if (
    pictureSeconds !== undefined &&
    (pictureSeconds < 0.02 || (end - start) * fps > MAX_FRAMES + HAIR)
  ) {
    throw new Error('Too many pictures for this length. Choose fewer pictures.');
  }
  const { encode } = await import('modern-gif');
  let colors = 255;
  let frames: { data: ArrayBuffer; delay: number }[] = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    checkAbort(signal);
    if (!frames.length) {
      resize(width, height);
      const times = frameTimes(start, end, fps);
      const realFps = end > start ? Math.min(fps, MAX_FRAMES / (end - start)) : fps;
      // GIFs count in hundredths of a second: 15 a second is 70, 60, 70 ms... so it keeps its speed.
      const mark = (i: number): number => Math.round((i * 100) / realFps) * 10;
      for (const time of times) {
        checkAbort(signal);
        ctx.clearRect(0, 0, width, height);
        await source.draw(ctx, time, crop, pictureSeconds);
        checkAbort(signal);
        const { data } = ctx.getImageData(0, 0, width, height);
        const delay = Math.max(20, mark(frames.length + 1) - mark(frames.length));
        frames.push({ data: data.buffer, delay });
        progress((0.7 * frames.length) / times.length);
      }
    }

    checkAbort(signal);
    const blob = await encode({
      workerUrl,
      width,
      height,
      frames,
      maxColors: colors,
      format: 'blob',
    });
    checkAbort(signal);
    if (blob.size <= maxBytes) return finish(blob, 'gif');
    if (attempt === 4) break;

    const next = nextTry(width, height, fps, colors, blob.size, maxBytes);
    if (!next) break;
    if (source.kind === 'pictures') next.fps = fps;
    // A smaller palette alone can use the same pixels.
    if (next.width !== width || next.height !== height || next.fps !== fps) frames = [];
    ({ width, height, fps, colors } = next);
  }
  throw tooBig();
};
