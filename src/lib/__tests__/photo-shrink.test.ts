import { afterEach, describe, expect, it, vi } from "vitest";

import { fitWithin, MAX_UPLOAD_BYTES, PhotoTooLargeError, shrinkPhoto } from "@/lib/photo-shrink";

afterEach(() => vi.unstubAllGlobals());

const photo = (bytes: number, type = "image/jpeg", name = "IMG_1.jpeg") =>
  new File([new Uint8Array(bytes)], name, { type });

/** A browser that decodes any file to `width`×`height` and encodes to `sizeAt(quality)` bytes. */
function fakeBrowser(width: number, height: number, sizeAt: (quality: number) => number = () => 9) {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ fillRect: vi.fn(), drawImage: vi.fn() }),
    toBlob: vi.fn((done: (b: Blob) => void, type: string, quality: number) =>
      done(new Blob([new Uint8Array(sizeAt(quality))], { type })),
    ),
  };
  const decode = vi.fn(async () => ({ width, height, close: vi.fn() }));
  vi.stubGlobal("createImageBitmap", decode);
  vi.stubGlobal("document", { createElement: () => canvas });
  return { canvas, decode };
}

describe("fitWithin", () => {
  it("scales the longest edge down and keeps the proportions", () => {
    expect(fitWithin({ width: 8064, height: 6048 }, 2560)).toEqual({ width: 2560, height: 1920 });
    expect(fitWithin({ width: 3000, height: 4000 }, 1024)).toEqual({ width: 768, height: 1024 });
  });

  it("never scales up, and never to nothing", () => {
    expect(fitWithin({ width: 800, height: 600 }, 2560)).toEqual({ width: 800, height: 600 });
    expect(fitWithin({ width: 1, height: 9000 }, 1024)).toEqual({ width: 1, height: 1024 });
  });
});

describe("shrinkPhoto", () => {
  it("sends a photo that is already small enough untouched", async () => {
    fakeBrowser(1600, 1200);
    const file = photo(1000);
    expect(await shrinkPhoto(file, "receipt")).toBe(file);
  });

  it("re-encodes one with too many pixels, each use to its own size", async () => {
    const { canvas } = fakeBrowser(8064, 6048);
    const out = await shrinkPhoto(photo(1000, "image/png", "scan.v2.png"), "receipt");
    expect([canvas.width, canvas.height]).toEqual([2560, 1920]);
    expect([out.name, out.type]).toEqual(["scan.v2.jpg", "image/jpeg"]);
    await shrinkPhoto(photo(1000), "avatar");
    expect([canvas.width, canvas.height]).toEqual([1024, 768]);
  });

  it("re-encodes one with too many bytes, or a type the server refuses", async () => {
    fakeBrowser(1600, 1200);
    expect((await shrinkPhoto(photo(MAX_UPLOAD_BYTES + 1), "receipt")).size).toBe(9);
    const heic = await shrinkPhoto(photo(1000, "image/heic", "a.heic"), "receipt");
    expect(heic.type).toBe("image/jpeg");
  });

  it("lowers the quality until it fits, and gives up when it never does", async () => {
    const { canvas } = fakeBrowser(4000, 3000, (q) => (q > 0.7 ? MAX_UPLOAD_BYTES + 1 : 50));
    expect((await shrinkPhoto(photo(1000), "receipt")).size).toBe(50);
    expect(canvas.toBlob).toHaveBeenCalledTimes(2);

    fakeBrowser(4000, 3000, () => MAX_UPLOAD_BYTES + 1);
    await expect(shrinkPhoto(photo(1000), "receipt")).rejects.toBeInstanceOf(PhotoTooLargeError);
  });

  it("asks for the EXIF rotation, so a browser that can't apply it sends the original", async () => {
    const { decode } = fakeBrowser(4000, 3000);
    const file = photo(1000);
    await shrinkPhoto(file, "receipt");
    expect(decode).toHaveBeenCalledWith(file, { imageOrientation: "from-image" });
  });

  it("falls back to the original when the browser can't decode it, unless it is too large", async () => {
    vi.stubGlobal("createImageBitmap", async () => {
      throw new Error("InvalidStateError");
    });
    const heic = photo(1000, "image/heic", "a.heic");
    expect(await shrinkPhoto(heic, "receipt")).toBe(heic);
    await expect(shrinkPhoto(photo(MAX_UPLOAD_BYTES + 1), "receipt")).rejects.toBeInstanceOf(
      PhotoTooLargeError,
    );
  });

  it("decodes one photo at a time, and a failed one doesn't stop the next", async () => {
    let open = 0;
    let most = 0;
    const pending: Array<() => void> = [];
    vi.stubGlobal("createImageBitmap", async (file: File) => {
      most = Math.max(most, ++open);
      await new Promise<void>((resolve) => pending.push(resolve));
      open -= 1;
      if (file.name === "bad") throw new Error("InvalidStateError");
      return { width: 10, height: 10, close: () => undefined };
    });
    const all = Promise.allSettled([
      shrinkPhoto(photo(MAX_UPLOAD_BYTES + 1, "image/jpeg", "bad"), "receipt"),
      shrinkPhoto(photo(10, "image/jpeg", "good"), "receipt"),
    ]);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending[0]();
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1]();
    expect((await all).map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    expect(most).toBe(1);
  });
});
