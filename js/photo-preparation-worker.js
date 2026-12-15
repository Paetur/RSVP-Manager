/* Only manipulated photos reach this worker. All codec files are same-origin. */
"use strict";

const codecDirectory = new URL("vendor/photo-preparation/", self.location.href);

async function decodeHeic(bytes, maxPixels) {
  const library = new URL("libheif-1.23.5/", codecDirectory);
  importScripts(new URL("libheif.js", library).href);
  const module = await self.libheif({ locateFile: name => new URL(name, library).href });
  const decoder = new module.HeifDecoder();
  const images = decoder.decode(new Uint8Array(bytes));
  try {
    const image = images.find(item => item.is_primary()) || images[0];
    if (!image) throw new Error("No HEIC image");
    const width = image.get_width();
    const height = image.get_height();
    if (width <= 0 || height <= 0 || width * height > maxPixels)
      throw new Error("HEIC image is too large to decode");
    const pixels = new ImageData(width, height);
    await new Promise((resolve, reject) => image.display(pixels, result => {
      if (result) resolve();
      else reject(new Error("HEIC decode failed"));
    }));
    return await createImageBitmap(pixels);
  } finally {
    for (const image of images) image.free();
    if (decoder.decoder) module.heif_context_free(decoder.decoder);
  }
}

async function scaleJpeg(bytes, width, height) {
  const library = new URL("sip-1.0.1/index.js", codecDirectory);
  const { transform, collect } = await import(library.href);
  const encoded = transform(bytes, { width, height, quality: 92 });
  const { data } = await collect(encoded);
  return new Blob([data], { type: "image/jpeg" });
}

self.onmessage = async ({ data }) => {
  try {
    if (data.kind === "heic") {
      const bitmap = await decodeHeic(data.bytes, data.maxPixels);
      self.postMessage({ bitmap }, [bitmap]);
    } else if (data.kind === "large-jpeg") {
      const jpeg = await scaleJpeg(data.bytes, data.width, data.height);
      self.postMessage({ jpeg });
    }
  } catch (_) {
    self.postMessage({ failed: true });
  }
};
