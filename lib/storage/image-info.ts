import { fetchAllowed } from "@/lib/storage/output-source";

// --------------------------------------------------
// IMAGE SIZE (server side)
//
// Reads a PNG, JPEG or WebP's width and height from the
// start of the file, without downloading all of it. Null
// when it can't be read or is another format.
// --------------------------------------------------

export type ImageInfo = { width: number; height: number };

// A JPEG's size can follow a large embedded thumbnail or
// colour profile
const HEAD_BYTES = 512 * 1024;
const TIMEOUT_MS = 10_000;

export function imageSizeOf(bytes: Buffer): ImageInfo | null {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString("latin1", 12, 16) === "IHDR") {
    return size(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  }
  if (bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8) return jpegSize(bytes);
  if (bytes.length >= 30 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    return webpSize(bytes);
  }
  return null;
}

const size = (width: number, height: number): ImageInfo | null => (width > 0 && height > 0 ? { width, height } : null);

function jpegSize(bytes: Buffer): ImageInfo | null {
  let offset = 2;

  while (offset + 9 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    // Padding before a marker
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    // Start of frame (not the tables that share its range)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return size(bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5));
    }
    // Image data or the end, with no frame before it
    if (marker === 0xda || marker === 0xd9) return null;
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) return null;
    offset += 2 + length;
  }
  return null;
}

function webpSize(bytes: Buffer): ImageInfo | null {
  const format = bytes.toString("latin1", 12, 16);
  if (format === "VP8X") return size(bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1);
  if (format === "VP8 ") return size(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
  if (format === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  return null;
}

// `allowed` decides which addresses may be read (also
// after a redirect)
export async function imageInfo(url: URL, allowed: (url: URL) => boolean): Promise<ImageInfo | null> {
  const response = await fetchAllowed(url, allowed, {
    headers: { Range: `bytes=0-${HEAD_BYTES - 1}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response?.ok || !response.body) return null;

  // Stop at the head even if the server ignores the range
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (length < HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
  }
  void reader.cancel().catch(() => {});

  return imageSizeOf(Buffer.concat(chunks));
}
