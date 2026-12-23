(() => {
  "use strict";

  const scriptURL = new URL(document.currentScript.src);
  const jpeg = "image/jpeg";
  const png = "image/png";
  const webp = "image/webp";
  const heic = "image/heic";
  const supported = new Set([jpeg, png, webp]);
  const extensions = { jpg: jpeg, jpeg, png, webp, heic, heif: heic };
  const heifMimes = new Set([heic, "image/heif", "image/heic-sequence", "image/heif-sequence"]);
  const acceptNative = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";
  const MiB = 1024 * 1024;
  const hardUploadMax = 8 * MiB;
  const originalMax = 80 * MiB;
  // Match the thumbnail worker's general raster budget for prepared copies.
  const outputMaxPixels = 12 * MiB;
  const outputMaxSide = 8192;
  const nativeMaxPixels = 52 * MiB;
  const jpegScaleThreshold = 24 * MiB;
  const largeJpegMaxPixels = 205 * MiB;
  const jpegFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

  function inputType(file) {
    const type = (file?.type || "").toLowerCase();
    if (heifMimes.has(type)) return heic;
    if (type === "image/jpg" || type === "image/pjpeg") return jpeg;
    if (type === "image/x-png") return png;
    if (type && type !== "application/octet-stream") return type;
    return extensions[(file?.name || "").split(".").at(-1).toLowerCase()];
  }

  function fourCC(data, offset) {
    return String.fromCharCode(data.getUint8(offset), data.getUint8(offset + 1),
      data.getUint8(offset + 2), data.getUint8(offset + 3));
  }

  function inspectJpeg(data) {
    if (data.getUint16(0) !== 0xffd8) return null;
    for (let offset = 2; offset + 4 < data.byteLength;) {
      if (data.getUint8(offset++) !== 0xff) break;
      while (offset < data.byteLength && data.getUint8(offset) === 0xff) offset++;
      if (offset + 3 > data.byteLength) break;
      const marker = data.getUint8(offset++);
      if (marker === 0xda || marker === 0xd9) break;
      const length = data.getUint16(offset);
      if (length < 2 || offset + length > data.byteLength) break;
      if (jpegFrameMarkers.has(marker) && length >= 8) {
        return {
          width: data.getUint16(offset + 5), height: data.getUint16(offset + 3),
          baseline: marker === 0xc0 && data.getUint8(offset + 2) === 8 && [1, 3].includes(data.getUint8(offset + 7)),
        };
      }
      offset += length;
    }
    return null;
  }

  function inspectWebp(data) {
    if (data.byteLength < 25 || fourCC(data, 0) !== "RIFF" || fourCC(data, 8) !== "WEBP") return null;
    const format = fourCC(data, 12);
    if (format === "VP8X" && data.byteLength >= 30 && (data.getUint8(20) & 2) === 0) {
      const size = offset => 1 + data.getUint8(offset) + data.getUint8(offset + 1) * 256 +
        data.getUint8(offset + 2) * 65536;
      return { width: size(24), height: size(27) };
    }
    if (format === "VP8L" && data.getUint8(20) === 0x2f) {
      const bits = data.getUint32(21, true);
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
    }
    if (format === "VP8 " && data.byteLength >= 30 && data.getUint32(22) % 0x1000000 === 0x9d012a) {
      return { width: data.getUint16(26, true) & 0x3fff, height: data.getUint16(28, true) & 0x3fff };
    }
    return null;
  }

  function inspectHeic(data) {
    // Read ispe properties before decoding any HEIF primary image or tile.
    if (fourCC(data, 4) !== "ftyp") return null;
    let largest = null;
    let hasTransform = false;
    let boxes = 0;
    function visit(start, end, level) {
      for (let offset = start; offset + 8 <= end;) {
        if (++boxes > 8192) throw new Error("Too many HEIF boxes");
        let length = data.getUint32(offset);
        let header = 8;
        if (length === 1 && offset + 16 <= end) {
          length = Number(data.getBigUint64(offset + 8));
          header = 16;
        } else if (length === 0) length = end - offset;
        if (length < header || length > end - offset) break;
        const body = offset + header;
        const limit = offset + length;
        const type = fourCC(data, offset + 4);
        if (level === 0 && type === "meta") visit(body + 4, limit, 1);
        if (level === 1 && type === "iprp") visit(body, limit, 2);
        if (level === 2 && type === "ipco") visit(body, limit, 3);
        if (level === 3 && type === "ispe" && limit - body >= 12) {
          const width = data.getUint32(body + 4);
          const height = data.getUint32(body + 8);
          if (!largest || largest.width * largest.height < width * height) largest = { width, height };
        }
        if (level === 3 && (type === "irot" || type === "imir")) hasTransform = true;
        offset = limit;
      }
    }
    visit(0, data.byteLength, 0);
    return largest ? { ...largest, hasTransform } : null;
  }

  function heicExif(bytes) {
    // Some cameras use an iloc base offset that exifr's HEIF reader skips.
    // Locate that TIFF payload by its Exif item ID, without retaining other metadata.
    const data = new DataView(bytes);
    function box(type, start, end) {
      for (let offset = start; offset + 8 <= end;) {
        const size = data.getUint32(offset);
        const header = size === 1 ? 16 : 8;
        const length = size === 1 ? Number(data.getBigUint64(offset + 8)) : size || end - offset;
        if (length < header || length > end - offset) return null;
        if (fourCC(data, offset + 4) === type) return [offset + header, offset + length];
        offset += length;
      }
      return null;
    }
    const meta = box("meta", 0, data.byteLength);
    if (!meta) return null;
    const idat = box("idat", meta[0] + 4, meta[1]);
    const info = box("iinf", meta[0] + 4, meta[1]);
    const location = box("iloc", meta[0] + 4, meta[1]);
    if (!info || !location) return null;
    let id;
    for (let start = info[0] + (data.getUint8(info[0]) ? 8 : 6); start < info[1];) {
      const entry = box("infe", start, info[1]);
      if (!entry) break;
      const version = data.getUint8(entry[0]);
      const field = entry[0] + 4;
      const idBytes = version === 3 ? 4 : 2;
      if ((version === 2 || version === 3) && fourCC(data, field + idBytes + 2) === "Exif") {
        id = idBytes === 4 ? data.getUint32(field) : data.getUint16(field);
        break;
      }
      start = entry[1];
    }
    if (id === undefined) return null;
    const version = data.getUint8(location[0]);
    let cursor = location[0] + 4;
    const read = size => {
      if (size > 8 || cursor + size > location[1]) throw new Error("Invalid HEIF metadata location");
      let value = 0;
      for (let i = 0; i < size; i++) value = value * 256 + data.getUint8(cursor++);
      if (!Number.isSafeInteger(value)) throw new Error("Invalid HEIF metadata offset");
      return value;
    };
    const sizes = read(2);
    const offsetBytes = sizes >> 12;
    const lengthBytes = (sizes >> 8) & 15;
    const baseBytes = (sizes >> 4) & 15;
    const indexBytes = version ? sizes & 15 : 0;
    const idBytes = version === 2 ? 4 : 2;
    const count = read(idBytes);
    for (let i = 0; i < count; i++) {
      const item = read(idBytes);
      const method = version ? read(2) & 15 : 0;
      const reference = read(2);
      const base = read(baseBytes);
      const extents = read(2);
      if (item !== id) {
        cursor += extents * (indexBytes + offsetBytes + lengthBytes);
        continue;
      }
      if (reference || extents !== 1 || !(method === 0 || (method === 1 && idat))) return null;
      read(indexBytes);
      const offset = read(offsetBytes) + base + (method === 1 ? idat[0] : 0);
      const length = read(lengthBytes);
      if (length < 12 || length > 65536 || offset + length > (method === 1 ? idat[1] : data.byteLength)) return null;
      const start = offset + 4 + data.getUint32(offset);
      if (start > offset + length - 8) return null;
      return bytes.slice(start, offset + length);
    }
    return null;
  }

  function inspect(bytes, type) {
    const data = new DataView(bytes);
    if (type === jpeg) return inspectJpeg(data);
    if (type === webp) return inspectWebp(data);
    if (type === heic) return inspectHeic(data);
    if (data.byteLength >= 24 && data.getUint32(0) === 0x89504e47 && data.getUint32(4) === 0x0d0a1a0a &&
        fourCC(data, 12) === "IHDR") return { width: data.getUint32(16), height: data.getUint32(20) };
    return null;
  }

  function webpExif(bytes) {
    const view = new DataView(bytes);
    for (let offset = 12; offset + 8 <= view.byteLength;) {
      const start = offset + 8;
      const length = view.getUint32(offset + 4, true);
      if (length > view.byteLength - start) return null;
      if (fourCC(view, offset) === "EXIF" && length <= 65536) {
        const first = length > 6 && fourCC(view, start) === "Exif" ? start + 6 : start;
        return bytes.slice(first, start + length);
      }
      offset = start + length + length % 2;
    }
    return null;
  }

  async function captureMetadata(bytes, type) {
    try {
      const source = type === webp ? webpExif(bytes) : bytes;
      if (!source) return {};
      const { parse } = await import(new URL("vendor/photo-preparation/exifr-7.1.3/full.esm.js", scriptURL).href);
      const options = {
        ifd0: ["Orientation"], exif: ["DateTimeOriginal"], gps: false,
        xmp: false, iptc: false, icc: false, reviveValues: false, translateValues: false,
      };
      let tags = await parse(source, options);
      if (type === heic && !tags?.DateTimeOriginal) {
        const tiff = heicExif(bytes);
        if (tiff) tags = await parse(tiff, options);
      }
      const date = tags?.DateTimeOriginal;
      return {
        orientation: tags?.Orientation,
        date: typeof date === "string" && /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test(date) ? date : null,
      };
    } catch (_) {
      return {};
    }
  }

  function cameraExif(date) {
    // Minimal TIFF with DateTimeOriginal only. Orientation is applied to pixels.
    const tiff = new Uint8Array(64);
    new TextEncoder().encodeInto(date, tiff.subarray(44, 63));
    const view = new DataView(tiff.buffer);
    view.setUint16(0, 0x4d4d);
    view.setUint16(2, 42);
    view.setUint32(4, 8);
    view.setUint16(8, 1);
    view.setUint16(10, 0x8769);
    view.setUint16(12, 4);
    view.setUint32(14, 1);
    view.setUint32(18, 26);
    view.setUint16(26, 1);
    view.setUint16(28, 0x9003);
    view.setUint16(30, 2);
    view.setUint32(32, 20);
    view.setUint32(36, 44);
    return tiff;
  }

  function jpegWithDate(blob, tiff) {
    const prefix = Uint8Array.of(0xff, 0xe1, 0, tiff.length + 8, 69, 120, 105, 102, 0, 0);
    return new Blob([blob.slice(0, 2), prefix, tiff, blob.slice(2)], { type: jpeg });
  }

  function pngWithDate(blob, tiff) {
    const chunk = new Uint8Array(tiff.length + 12);
    const data = new DataView(chunk.buffer);
    data.setUint32(0, tiff.length);
    data.setUint32(4, 0x65584966); // eXIf
    chunk.set(tiff, 8);
    let crc = -1;
    for (const byte of chunk.subarray(4, chunk.length - 4)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    data.setUint32(chunk.length - 4, ~crc);
    return new Blob([blob.slice(0, 33), chunk, blob.slice(33)], { type: png });
  }

  async function webpWithDate(blob, tiff, width, height) {
    const header = new Uint8Array(await blob.slice(0, 30).arrayBuffer());
    const data = new DataView(header.buffer);
    const extended = fourCC(data, 12) === "VP8X";
    const extra = extended ? new Uint8Array() : Uint8Array.of(86, 80, 56, 88, 10, 0, 0, 0, 8, 0, 0, 0,
      (width - 1) & 255, (width - 1) >> 8, 0, (height - 1) & 255, (height - 1) >> 8, 0);
    // Simple VP8L can carry alpha without an extended header.
    if (!extended && fourCC(data, 12) === "VP8L" && (data.getUint8(24) & 16)) extra[8] |= 16;
    if (extended) header[20] |= 8;
    data.setUint32(4, blob.size + extra.length + tiff.length, true);
    const chunk = Uint8Array.of(69, 88, 73, 70, tiff.length, 0, 0, 0);
    const end = extended ? 30 : 12;
    return new Blob([header.subarray(0, end), extra, blob.slice(end), chunk, tiff], { type: webp });
  }

  function withCaptureDate(blob, date, width, height) {
    if (!date) return blob;
    const tiff = cameraExif(date);
    if (blob.type === jpeg) return jpegWithDate(blob, tiff);
    if (blob.type === png) return pngWithDate(blob, tiff);
    return webpWithDate(blob, tiff, width, height);
  }

  async function readNativeImage(file) {
    try {
      return await createImageBitmap(file);
    } catch (_) {
      const image = new Image();
      const url = URL.createObjectURL(file);
      try {
        image.src = url;
        await image.decode();
        return image;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  }

  function runCodec(options, signal) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL("photo-preparation-worker.js", scriptURL));
      const settle = (error, result) => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
        worker.terminate();
        if (error) reject(error);
        else resolve(result);
      };
      const abort = () => settle(new Error("Preparation cancelled"));
      const timeout = setTimeout(() => settle(new Error("Image decoder timed out")), 45000);
      signal?.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }) => data.failed ? settle(new Error("Image decode failed")) : settle(null, data);
      worker.onerror = () => settle(new Error("Image decoder unavailable"));
      if (signal?.aborted) abort();
      else worker.postMessage(options, [options.bytes]);
    });
  }

  function fitDimensions(width, height, scale = 1) {
    const factor = Math.min(scale, outputMaxSide / Math.max(width, height),
      Math.sqrt(outputMaxPixels / (width * height)));
    return { width: Math.max(1, Math.floor(width * factor)), height: Math.max(1, Math.floor(height * factor)) };
  }

  function draw(context, image, width, height, orientation) {
    const transforms = [
      [1, 0, 0, 1, 0, 0], [-1, 0, 0, 1, width, 0], [-1, 0, 0, -1, width, height], [1, 0, 0, -1, 0, height],
      [0, 1, 1, 0, 0, 0], [0, 1, -1, 0, width, 0], [0, -1, -1, 0, width, height], [0, -1, 1, 0, 0, height],
    ];
    context.setTransform(...transforms[orientation - 1]);
    if (orientation >= 5) context.drawImage(image, 0, 0, height, width);
    else context.drawImage(image, 0, 0, width, height);
  }

  async function encode(image, type, maxBytes, metadata, orientation, allowResize, signal) {
    const width = (orientation >= 5 ? image.height : image.width);
    const height = (orientation >= 5 ? image.width : image.height);
    const canvas = document.createElement("canvas");
    try {
      for (const scale of allowResize ? [1, 0.8, 0.6, 0.45, 0.3, 0.2] : [1]) {
        const target = allowResize ? fitDimensions(width, height, scale) : { width, height };
        canvas.width = target.width;
        canvas.height = target.height;
        const context = canvas.getContext("2d", { alpha: type !== jpeg });
        if (!context) return { reason: "preparation" };
        if (type === jpeg) {
          context.fillStyle = "#fff";
          context.fillRect(0, 0, target.width, target.height);
        }
        draw(context, image, target.width, target.height, orientation);
        for (const quality of allowResize && type !== png ? [0.92, 0.82, 0.72] : [0.92]) {
          if (signal?.aborted) return { reason: "closed" };
          const encoded = await new Promise(resolve => canvas.toBlob(resolve, type, quality));
          if (!encoded || !supported.has(encoded.type) || (type === jpeg && encoded.type !== jpeg))
            return { reason: "preparation" };
          if (encoded.size <= maxBytes) {
            const blob = await withCaptureDate(encoded, metadata.date, target.width, target.height);
            if (blob.size <= maxBytes) return { blob, reduced: quality < 0.92 || target.width < width || target.height < height };
          }
          if (encoded.type === png) break;
        }
      }
      return { reason: "size" };
    } finally {
      canvas.width = canvas.height = 0;
    }
  }

  async function prepare(file, { maxBytes = hardUploadMax, convertHeic = true, resizeOversized = true, signal } = {}) {
    if (signal?.aborted) return { reason: "closed" };
    const type = inputType(file);
    const converted = type === heic;
    if (!file || file.size < 12 || !(supported.has(type) || (converted && convertHeic))) return { reason: "invalid" };
    const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.min(maxBytes, hardUploadMax) : hardUploadMax;
    if (!converted && file.size <= limit) return { file, converted: false, resized: false };
    if (file.size > originalMax || (!converted && file.size > limit && !resizeOversized)) return { reason: "size" };

    let image;
    try {
      const bytes = await file.arrayBuffer();
      if (signal?.aborted) return { reason: "closed" };
      const headers = inspect(bytes, type);
      if (!headers?.width || !headers.height) return { reason: "invalid" };
      const pixels = headers.width * headers.height;
      const largeJpeg = type === jpeg && headers.baseline && pixels > jpegScaleThreshold;
      if (pixels > (largeJpeg ? largeJpegMaxPixels : nativeMaxPixels)) return { reason: "size" };
      if (!resizeOversized && (pixels > jpegScaleThreshold || Math.max(headers.width, headers.height) > outputMaxSide))
        return { reason: "size" };

      const metadata = await captureMetadata(bytes, type);
      const nativeFile = file.type === type ? file : file.slice(0, file.size, type);
      let orientation = 1;
      if (largeJpeg) {
        const target = fitDimensions(headers.width, headers.height);
        const { jpeg: scaled } = await runCodec({ kind: "large-jpeg", bytes, ...target }, signal);
        // The scaling codec carries orientation forward for the browser to apply.
        image = await readNativeImage(scaled);
      } else {
        try {
          image = await readNativeImage(nativeFile);
        } catch (error) {
          if (!converted) throw error;
          ({ bitmap: image } = await runCodec({ kind: "heic", bytes, maxPixels: nativeMaxPixels }, signal));
          // libheif applies HEIF transforms. EXIF-only orientations still need applying.
          if (!headers.hasTransform && Number.isInteger(metadata.orientation) &&
              metadata.orientation >= 1 && metadata.orientation <= 8) orientation = metadata.orientation;
        }
      }
      if (signal?.aborted) return { reason: "closed" };
      const { blob, reduced, reason } = await encode(image, converted ? jpeg : type, limit, metadata, orientation,
        resizeOversized, signal);
      if (signal?.aborted) return { reason: "closed" };
      if (!blob) return { reason };
      const extension = blob.type === jpeg ? "jpg" : blob.type === png ? "png" : "webp";
      const stem = (file.name || "photo").replace(/\.[^.]+$/, "") || "photo";
      return {
        file: new File([blob], stem + "." + extension, { type: blob.type, lastModified: file.lastModified }),
        converted,
        resized: reduced || largeJpeg || (!converted && file.size > limit),
      };
    } catch (_) {
      return { reason: signal?.aborted ? "closed" : "preparation" };
    } finally {
      image?.close?.();
    }
  }

  window.RSVP_PHOTO_PREPARATION = Object.freeze({
    prepare,
    acceptTypes: ({ convertHeic = true } = {}) =>
      acceptNative + (convertHeic ? ",image/heic,image/heif,.heic,.heif" : ""),
    isHeic: file => inputType(file) === heic,
  });
})();
