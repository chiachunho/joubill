/**
 * Makes a picked photo small enough to upload (issue #199). Vercel Functions refuse a request
 * body over 4.5 MB before the route runs, and phone photos are often larger. Shared by the
 * receipt field and the group picture; browser only, apart from the pure helpers.
 */

/** The most the App sends: under the platform's 4.5 MB, with room for the multipart envelope. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/**
 * Longest edge kept, in pixels. A receipt keeps 2560, the largest size Telegram serves a photo
 * in (`w`, https://core.telegram.org/api/files), so shrinking to it loses no detail that would
 * have been kept. It also stays inside `sendPhoto`'s limit of width + height ≤ 10000, which a
 * 48 MP phone photo exceeds.
 */
const LONG_EDGE = { receipt: 2560, avatar: 1024 } as const;
export type PhotoUse = keyof typeof LONG_EDGE;

/** Tried in order until the result fits. */
const JPEG_QUALITIES = [0.85, 0.7, 0.5];

/** What the server and Telegram take as a photo; anything else is re-encoded. */
const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"];

export class PhotoTooLargeError extends Error {
  constructor() {
    super("photo too large");
    this.name = "PhotoTooLargeError";
  }
}

/** The size scaled down so its longest edge is at most `edge`; never scaled up. */
export function fitWithin(
  { width, height }: { width: number; height: number },
  edge: number,
): { width: number; height: number } {
  const scale = Math.min(1, edge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * The file to upload: the original when it is already small enough, else a smaller JPEG. A photo
 * the browser can't decode (HEIC outside Safari) is sent as it is. Throws `PhotoTooLargeError`
 * when what is left to send is still over `MAX_UPLOAD_BYTES`.
 *
 * One photo at a time, however many are picked: a decoded 48 MP photo takes about 190 MB.
 */
export function shrinkPhoto(file: File, use: PhotoUse): Promise<File> {
  const result = queue.then(() => shrink(file, LONG_EDGE[use]));
  queue = result.catch(() => undefined);
  return result;
}

async function shrink(file: File, edge: number): Promise<File> {
  const photo = await reencode(file, edge).catch(() => file);
  if (photo.size > MAX_UPLOAD_BYTES) throw new PhotoTooLargeError();
  return photo;
}

async function reencode(file: File, edge: number): Promise<File> {
  // Applies the EXIF rotation, which the re-encoded file no longer carries. It is the default, but
  // Safari 15 ignores the rotation; it also refuses this value, so there the original is sent
  // rather than a sideways copy.
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const size = fitWithin(bitmap, edge);
    if (
      size.width === bitmap.width &&
      size.height === bitmap.height &&
      file.size <= MAX_UPLOAD_BYTES &&
      ACCEPTED_TYPES.includes(file.type)
    ) {
      return file;
    }

    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d canvas");
    // JPEG has no transparency; without this a transparent PNG turns black.
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);

    let blob: Blob | null = null;
    for (const quality of JPEG_QUALITIES) {
      blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", quality),
      );
      if (!blob) throw new Error("canvas could not encode a jpeg");
      if (blob.size <= MAX_UPLOAD_BYTES) break;
    }
    return new File([blob!], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}
