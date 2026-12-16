const thumbnailMaxOriginalBytes = 8 * 1024 * 1024;
// Bound the decoded raster independently of the compressed upload size.
const thumbnailMaxPixels = 13 * 1024 * 1024;
// Use libjpeg's scaled decoder for camera-size baseline and progressive JPEGs.
const thumbnailMinScaledJpegPixels = 8 * 1024 * 1024;
const thumbnailMaxScaledJpegPixels = 24 * 1024 * 1024;
const thumbnailMaxDimension = 8192;
const thumbnailSide = 480;
const thumbnailMaxBytes = 512 * 1024;

const thumbnailCodec = () => import("npm:@cf-wasm/photon@0.4.0/node");
const invalidThumbnailSource = () => new Error("Photo cannot be decoded for a thumbnail");

type ThumbnailStream = ReadableStream<Uint8Array> | null;
type ThumbnailInput = { type: string; size: number };
type ThumbnailExif = { orientation?: number; takenAt?: string };
type ThumbnailSource = ThumbnailExif & {
  width: number;
  height: number;
  encoded?: Uint8Array<ArrayBuffer>;
  scaledJpeg?: boolean;
};
type ThumbnailImage = Awaited<ReturnType<typeof thumbnailCodec>>["PhotonImage"];

async function readThumbnailOriginal(stream: ThumbnailStream, size: number) {
  if (!Number.isSafeInteger(size) || size < 12 || size > thumbnailMaxOriginalBytes || !stream)
    throw invalidThumbnailSource();
  const bytes = new Uint8Array(size);
  let offset = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength > size - offset) throw invalidThumbnailSource();
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (offset !== size) throw invalidThumbnailSource();
  return bytes;
}

function thumbnailDimensions(width: number, height: number, maxPixels = thumbnailMaxPixels) {
  if (!width || !height || width > thumbnailMaxDimension || height > thumbnailMaxDimension ||
      width * height > maxPixels) throw invalidThumbnailSource();
  return { width, height };
}

function exifField(data: DataView, start: number, end: number, offset: number, littleEndian: boolean, tag: number) {
  const directory = start + offset;
  if (offset < 8 || directory > end - 2) return null;
  const count = Math.min(data.getUint16(directory, littleEndian), Math.floor((end - directory - 2) / 12));
  for (let index = 0; index < count; index++) {
    const entry = directory + 2 + index * 12;
    if (data.getUint16(entry, littleEndian) === tag) return entry;
  }
  return null;
}

function exifCaptureTime(data: DataView, start: number, end: number, directory: number, littleEndian: boolean) {
  const subdirectory = exifField(data, start, end, directory, littleEndian, 0x8769);
  if (subdirectory === null || data.getUint16(subdirectory + 2, littleEndian) !== 4 ||
      data.getUint32(subdirectory + 4, littleEndian) !== 1) return;
  const offset = data.getUint32(subdirectory + 8, littleEndian);
  const entry = exifField(data, start, end, offset, littleEndian, 0x9003);
  if (entry === null || data.getUint16(entry + 2, littleEndian) !== 2 ||
      data.getUint32(entry + 4, littleEndian) !== 20) return;
  const value = start + data.getUint32(entry + 8, littleEndian);
  if (value < start + 8 || value > end - 20 || data.getUint8(value + 19) !== 0) return;
  const bytes = new Uint8Array(data.buffer, data.byteOffset + value, 19);
  const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(String.fromCharCode(...bytes));
  if (!match || match[1] === "0000") return;
  // Preserve the camera's local calendar date. EXIF often contains no time zone.
  const captured = `${match[1]}-${match[2]}-${match[3]}T${match[4]}`;
  const date = new Date(captured + "Z");
  if (Number.isFinite(+date) && date.toISOString().slice(0, 19) === captured) return captured;
}

function thumbnailExif(data: DataView, start: number, end: number): ThumbnailExif {
  if (end - start >= 6 && data.getUint32(start) === 0x45786966 && data.getUint16(start + 4) === 0) start += 6;
  if (end - start < 8) return {};
  const tiff = data.getUint16(start);
  if (tiff !== 0x4949 && tiff !== 0x4d4d) return {};
  const littleEndian = tiff === 0x4949;
  if (data.getUint16(start + 2, littleEndian) !== 42) return {};
  const directory = data.getUint32(start + 4, littleEndian);
  const entry = exifField(data, start, end, directory, littleEndian, 0x0112);
  const result: ThumbnailExif = {};
  if (entry !== null && data.getUint16(entry + 2, littleEndian) === 3 &&
      data.getUint32(entry + 4, littleEndian) === 1) {
    const value = data.getUint16(entry + 8, littleEndian);
    if (value >= 1 && value <= 8) result.orientation = value;
  }
  const takenAt = exifCaptureTime(data, start, end, directory, littleEndian);
  if (takenAt) result.takenAt = takenAt;
  return result;
}

function thumbnailJpeg(data: DataView, bytes: Uint8Array) {
  if (data.getUint16(0) !== 0xffd8) throw invalidThumbnailSource();
  let offset = 2, dimensions, baselineComponents = 0, progressive = false;
  const metadata: ThumbnailExif = {};
  for (let index = 0; index < 1024 && offset < bytes.length; index++) {
    if (bytes[offset++] !== 0xff) break;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda && dimensions) {
      const scanLength = 6 + 2 * baselineComponents;
      const interleavedBaseline = baselineComponents > 0 && offset + scanLength <= bytes.length &&
        data.getUint16(offset) === scanLength && bytes[offset + 2] === baselineComponents;
      const pixels = dimensions.width * dimensions.height;
      if (pixels > thumbnailMaxPixels && !interleavedBaseline) throw invalidThumbnailSource();
      const scaledJpeg = interleavedBaseline && pixels >= thumbnailMinScaledJpegPixels ||
        progressive && Math.max(dimensions.width, dimensions.height) > thumbnailSide;
      return { ...dimensions, ...metadata, scaledJpeg };
    }
    if (marker === 0xd9 || offset + 2 > bytes.length) break;
    const length = data.getUint16(offset), end = offset + length;
    if (length < 2 || end > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (dimensions || length < 8) break;
      const components = bytes[offset + 7];
      if (marker === 0xc0 && bytes[offset + 2] === 8 && (components === 1 || components === 3))
        baselineComponents = components;
      progressive = marker === 0xc2 && bytes[offset + 2] === 8 && (components === 1 || components === 3);
      dimensions = thumbnailDimensions(data.getUint16(offset + 5), data.getUint16(offset + 3),
        baselineComponents ? thumbnailMaxScaledJpegPixels : thumbnailMaxPixels);
    } else if (marker === 0xe1) {
      const exif = thumbnailExif(data, offset + 2, end);
      metadata.orientation ??= exif.orientation;
      metadata.takenAt ??= exif.takenAt;
    }
    offset = end;
  }
  throw invalidThumbnailSource();
}

function thumbnailPng(data: DataView, bytes: Uint8Array) {
  if (data.byteLength < 33 || data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a ||
      data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452) throw invalidThumbnailSource();
  const dimensions = thumbnailDimensions(data.getUint32(16), data.getUint32(20));
  let encodedSize = 33, offset = 33;
  const metadata: ThumbnailExif = {};
  const parts = [bytes.subarray(0, offset)];
  for (let index = 0; index < 8192 && offset + 12 <= data.byteLength; index++) {
    const length = data.getUint32(offset), end = offset + length + 12;
    if (end > data.byteLength) throw invalidThumbnailSource();
    const chunk = data.getUint32(offset + 4);
    if (chunk === 0x65584966) Object.assign(metadata, thumbnailExif(data, offset + 8, end - 4));
    // Keep pixel chunks and palette transparency. The decoder does not need
    // compressed text, ICC profiles or other ancillary metadata.
    if (!(chunk & 0x20000000) || chunk === 0x74524e53) {
      parts.push(bytes.subarray(offset, end));
      encodedSize += end - offset;
    }
    if (chunk === 0x49454e44) {
      if (encodedSize === bytes.length) return { ...dimensions, ...metadata };
      const encoded = new Uint8Array(encodedSize);
      let written = 0;
      for (const part of parts) {
        encoded.set(part, written);
        written += part.length;
      }
      return { ...dimensions, ...metadata, encoded };
    }
    offset = end;
  }
  throw invalidThumbnailSource();
}

function thumbnailWebp(data: DataView) {
  if (data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57454250 ||
      data.getUint32(4, true) + 8 !== data.byteLength) throw invalidThumbnailSource();
  let dimensions, canvas;
  const metadata: ThumbnailExif = {};
  for (let offset = 12; offset + 8 <= data.byteLength;) {
    const chunk = data.getUint32(offset), length = data.getUint32(offset + 4, true);
    const start = offset + 8, next = start + length + (length % 2);
    if (next > data.byteLength || chunk === 0x414e494d || chunk === 0x414e4d46) throw invalidThumbnailSource();
    if (chunk === 0x56503858) {
      if (length !== 10 || canvas || (data.getUint8(start) & 2)) throw invalidThumbnailSource();
      canvas = thumbnailDimensions(1 + (data.getUint32(start + 4, true) & 0xffffff),
        1 + (data.getUint32(start + 6, true) >>> 8));
    } else if (chunk === 0x56503820) {
      if (dimensions || length < 10 || (data.getUint8(start) & 1) ||
          (data.getUint32(start + 2) & 0xffffff) !== 0x9d012a) throw invalidThumbnailSource();
      dimensions = thumbnailDimensions(data.getUint16(start + 6, true) & 0x3fff,
        data.getUint16(start + 8, true) & 0x3fff);
    } else if (chunk === 0x5650384c) {
      if (dimensions || length < 5 || data.getUint8(start) !== 0x2f) throw invalidThumbnailSource();
      const dimensionsWord = data.getUint32(start + 1, true);
      dimensions = thumbnailDimensions(1 + (dimensionsWord & 0x3fff), 1 + ((dimensionsWord >>> 14) & 0x3fff));
    } else if (chunk === 0x45584946) {
      Object.assign(metadata, thumbnailExif(data, start, start + length));
    }
    offset = next;
  }
  if (!dimensions || (canvas && (canvas.width !== dimensions.width || canvas.height !== dimensions.height)))
    throw invalidThumbnailSource();
  return { ...dimensions, ...metadata };
}

function thumbnailSource(bytes: Uint8Array, type: string): ThumbnailSource {
  const data = new DataView(bytes.buffer);
  if (type === "image/jpeg") return thumbnailJpeg(data, bytes);
  if (type === "image/png") return thumbnailPng(data, bytes);
  if (type === "image/webp") return thumbnailWebp(data);
  throw invalidThumbnailSource();
}

function orientThumbnail(image: InstanceType<ThumbnailImage>, width: number, height: number,
  orientation: number, PhotonImage: ThumbnailImage) {
  const bytes = image.get_raw_pixels();
  const pixels = new Uint32Array(bytes.buffer, bytes.byteOffset, width * height);
  const swap = orientation >= 5;
  const output = new Uint32Array(width * height);
  const stride = swap ? height : width;
  const mirrorX = [2, 3, 7, 8].includes(orientation);
  const mirrorY = [3, 4, 6, 7].includes(orientation);
  for (let y = 0; y < height; y++) {
    const row = (mirrorY ? height - 1 - y : y) * (swap ? 1 : stride);
    for (let x = 0; x < width; x++) {
      const column = (mirrorX ? width - 1 - x : x) * (swap ? stride : 1);
      output[row + column] = pixels[y * width + x];
    }
  }
  return new PhotonImage(new Uint8Array(output.buffer), stride, swap ? width : height);
}

async function decodeCameraJpeg(bytes: Uint8Array<ArrayBuffer>) {
  const { transform, collect } = await import("npm:@standardagents/sip@1.0.1");
  const scaled = transform(bytes, { width: thumbnailSide, height: thumbnailSide, quality: 92 });
  // Observe the metadata and stats promises even when the streaming decode fails.
  const [{ data }] = await Promise.all([collect(scaled), scaled.info, scaled.stats]);
  if (!data.byteLength || data.byteLength > thumbnailMaxBytes) throw invalidThumbnailSource();
  return new Uint8Array(data);
}

function photoMetadata({ width, height, orientation = 1, takenAt: captured }: ThumbnailSource) {
  const takenAt = captured ?? null;
  return orientation >= 5 ? { width: height, height: width, takenAt } : { width, height, takenAt };
}

// The codec types allow shared memory, but Fetch uploads need an ordinary ArrayBuffer.
function hasThumbnailArrayBuffer(bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer;
}

export async function makePhotoThumbnail(stream: ThumbnailStream, { type, size }: ThumbnailInput, loadCodec = thumbnailCodec) {
  const bytes = await readThumbnailOriginal(stream, size);
  const source = thumbnailSource(bytes, type);
  const { width, height, orientation = 1, encoded = bytes, scaledJpeg = false } = source;
  const scale = Math.min(1, thumbnailSide / Math.max(width, height));
  const scaledWidth = Math.max(1, Math.round(width * scale));
  const scaledHeight = Math.max(1, Math.round(height * scale));
  const input = scaledJpeg ? await decodeCameraJpeg(encoded) : encoded;
  const { PhotonImage, SamplingFilter, resize } = await loadCodec();
  let original, scaled, oriented;
  try {
    original = PhotonImage.new_from_byteslice(input);
    if (original.get_width() !== (scaledJpeg ? scaledWidth : width) ||
        original.get_height() !== (scaledJpeg ? scaledHeight : height)) throw invalidThumbnailSource();
    if (!scaledJpeg && scale < 1) scaled = resize(original, scaledWidth, scaledHeight, SamplingFilter.Triangle);
    if (orientation !== 1) oriented = orientThumbnail(scaled || original, scaledWidth, scaledHeight, orientation, PhotonImage);
    const thumbnail = (oriented || scaled || original).get_bytes_webp();
    if (thumbnail.byteLength > thumbnailMaxBytes) throw invalidThumbnailSource();
    return { bytes: hasThumbnailArrayBuffer(thumbnail) ? thumbnail : thumbnail.slice(), ...photoMetadata(source) };
  } finally {
    oriented?.free();
    scaled?.free();
    original?.free();
  }
}

export async function readPhotoMetadata(stream: ThumbnailStream, { type, size }: ThumbnailInput) {
  const bytes = await readThumbnailOriginal(stream, size);
  return photoMetadata(thumbnailSource(bytes, type));
}
