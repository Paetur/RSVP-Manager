import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { makePhotoThumbnail, readPhotoMetadata } from "../supabase/functions/photo-sharing/thumbnail.mjs";
import { captureExif, jpegWithExif } from "./helpers/photo-exif.mjs";

const photoStream = bytes => new Blob([bytes]).stream();

test("capture dates come from valid EXIF DateTimeOriginal in JPEG, PNG and WebP", async () => {
  const exif = captureExif("2024:02:29 13:15:23", false);
  const jpeg = Buffer.from("ffd8ffc00008080001000103ffda", "hex");
  const png = Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001080200000000000000", "hex");
  const pngExif = Buffer.alloc(8);
  pngExif.writeUInt32BE(exif.length);
  pngExif.write("eXIf", 4);
  const iend = Buffer.from("0000000049454e4400000000", "hex");
  const webp = Buffer.from("5249464600000000574542505650384c050000002f00000000004558494600000000", "hex");
  webp.writeUInt32LE(webp.length + exif.length - 8, 4);
  webp.writeUInt32LE(exif.length, webp.length - 4);
  for (const [bytes, type] of [
    [jpegWithExif(jpeg, exif), "image/jpeg"],
    [Buffer.concat([png, pngExif, exif, Buffer.alloc(4), iend]), "image/png"],
    [Buffer.concat([webp, exif]), "image/webp"],
  ]) {
    assert.deepEqual(await readPhotoMetadata(photoStream(bytes), { type, size: bytes.length }),
      { width: 1, height: 1, takenAt: "2024-02-29T13:15:23" });
  }
  const outOfBounds = Buffer.from(exif);
  outOfBounds.writeUInt32BE(0xffffffff, 30);
  for (const bytes of [jpeg, jpegWithExif(jpeg, captureExif("2023:02:29 13:15:23")), jpegWithExif(jpeg, outOfBounds)]) {
    assert.equal((await readPhotoMetadata(photoStream(bytes), { type: "image/jpeg", size: bytes.length })).takenAt, null);
  }
});

test("thumbnail input rejects byte count mismatch, animated WebP and oversized dimensions before decoding", async () => {
  const neverDecode = () => assert.fail("unsafe source reached image decoder");
  const tooLargePng = Buffer.alloc(45);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(tooLargePng);
  tooLargePng.writeUInt32BE(12000, 16);
  tooLargePng.writeUInt32BE(12000, 20);
  tooLargePng.write("IEND", 37);
  const animatedWebp = Buffer.from("524946460c00000057454250414e494d00000000", "hex");
  const largeJpeg = (marker, width, height) => {
    const jpeg = Buffer.from("ffd8ffc00008080001000103ffda", "hex");
    jpeg[3] = marker;
    jpeg.writeUInt16BE(height, 7);
    jpeg.writeUInt16BE(width, 9);
    return jpeg;
  };
  const largeProgressive = largeJpeg(0xc2, 5712, 4284);
  const largeNonInterleaved = Buffer.concat([largeJpeg(0xc0, 5712, 4284), Buffer.from("0008010100003f00", "hex")]);
  const oversizedBaseline = largeJpeg(0xc0, 6000, 4500);
  for (const [bytes, type, size] of [
    [tooLargePng, "image/png", tooLargePng.length],
    [tooLargePng, "image/png", tooLargePng.length - 1],
    [tooLargePng, "image/png", tooLargePng.length + 1],
    [animatedWebp, "image/webp", animatedWebp.length],
    [largeProgressive, "image/jpeg", largeProgressive.length],
    [largeNonInterleaved, "image/jpeg", largeNonInterleaved.length],
    [oversizedBaseline, "image/jpeg", oversizedBaseline.length],
  ]) {
    await assert.rejects(makePhotoThumbnail(photoStream(bytes), { type, size }, neverDecode), /cannot be decoded/);
  }
});

test("large baseline camera JPEGs keep their capture dates and orientation when scaled", {
  skip: !globalThis.Deno && "Run with Deno to test the Edge npm codecs",
}, async () => {
  const codec = await import("npm:@cf-wasm/photon@0.4.0/node");
  const { PhotonImage } = codec;
  class ScaledJpegImage extends PhotonImage {
    static new_from_byteslice(input) {
      const image = PhotonImage.new_from_byteslice(input);
      try {
        assert.deepEqual([image.get_width(), image.get_height()], [480, 360],
          "the full camera raster must not reach Photon");
      } catch (error) {
        image.free();
        throw error;
      }
      return image;
    }
  }
  const loadCodec = async () => ({ ...codec, PhotonImage: ScaledJpegImage });
  for (const [width, height] of [[4000, 3000], [4896, 3672], [5712, 4284]]) {
    const rgba = new Uint8Array(width * height * 4);
    for (let offset = 0; offset < rgba.length; offset += 4) {
      rgba[offset + (offset / 4 % width < width / 2 ? 0 : 2)] = 255;
      rgba[offset + 3] = 255;
    }
    const sensor = new PhotonImage(rgba, width, height);
    let jpeg;
    try {
      jpeg = jpegWithExif(sensor.get_bytes_jpeg(80), captureExif("2025:07:03 18:30:14"));
    } finally {
      sensor.free();
    }
    const { bytes, takenAt, width: photoWidth, height: photoHeight } = await makePhotoThumbnail(photoStream(jpeg),
      { type: "image/jpeg", size: jpeg.length }, loadCodec);
    assert.equal(takenAt, "2025-07-03T18:30:14");
    assert.deepEqual([photoWidth, photoHeight], [height, width]);
    assert.equal(Buffer.from(bytes.subarray(8, 12)).toString(), "WEBP");
    const thumbnail = PhotonImage.new_from_byteslice(bytes);
    try {
      assert.deepEqual([thumbnail.get_width(), thumbnail.get_height()], [360, 480]);
      const pixels = thumbnail.get_raw_pixels();
      assert(pixels[0] > 235, "top row retains the red half after rotation");
      assert(pixels[479 * 360 * 4 + 2] > 235, "bottom row retains the blue half after rotation");
    } finally {
      thumbnail.free();
    }
  }
});

test("progressive JPEGs are scaled before thumbnail encoding", {
  skip: !globalThis.Deno && "Run with Deno to test the Edge npm codecs",
}, async () => {
  const codec = await import("npm:@cf-wasm/photon@0.4.0/node");
  const raw = await readFile(new URL("./fixtures/progressive-photo.jpg", import.meta.url));
  const input = jpegWithExif(raw, captureExif("2025:07:03 18:30:14"));
  class ScaledJpegImage extends codec.PhotonImage {
    static new_from_byteslice(bytes) {
      const image = codec.PhotonImage.new_from_byteslice(bytes);
      try {
        assert.deepEqual([image.get_width(), image.get_height()], [480, 360]);
        return image;
      } catch (error) {
        image.free();
        throw error;
      }
    }
  }
  const { bytes, width, height, takenAt } = await makePhotoThumbnail(
    photoStream(input), { type: "image/jpeg", size: input.length }, async () => ({ ...codec, PhotonImage: ScaledJpegImage }),
  );
  assert.deepEqual([width, height, takenAt], [900, 1200, "2025-07-03T18:30:14"]);
  const image = codec.PhotonImage.new_from_byteslice(bytes);
  try {
    assert.deepEqual([image.get_width(), image.get_height()], [360, 480]);
    const pixels = image.get_raw_pixels();
    assert(pixels[0] > 200 && pixels[479 * 360 * 4 + 2] > 200);
  } finally {
    image.free();
  }
});

test("the Edge WASM codec converts JPEG, PNG and WebP and applies phone EXIF orientation", {
  skip: !globalThis.Deno && "Run with Deno to test the Edge npm codec",
}, async () => {
  const { PhotonImage } = await import("npm:@cf-wasm/photon@0.4.0/node");
  const width = 900, height = 600;
  const raw = new Uint8Array(width * height * 4);
  for (let offset = 0; offset < raw.length; offset += 4) {
    raw[offset + (offset / 4 % width < width / 2 ? 0 : 2)] = 255;
    raw[offset + 3] = 255;
  }
  const original = new PhotonImage(raw, width, height);
  let jpeg, png, webp;
  try {
    jpeg = original.get_bytes_jpeg(80);
    png = original.get_bytes();
    webp = original.get_bytes_webp();
  } finally {
    original.free();
  }
  // EXIF orientation 6 rotates a landscape sensor image clockwise.
  const rotatedJpeg = jpegWithExif(jpeg, captureExif("2025:07:03 18:30:14"));
  for (const [bytes, type, dimensions, expectedCapture] of [
    [rotatedJpeg, "image/jpeg", [320, 480], "2025-07-03T18:30:14"],
    [png, "image/png", [480, 320], null],
    [webp, "image/webp", [480, 320], null],
  ]) {
    const { bytes: thumbnail, takenAt } = await makePhotoThumbnail(photoStream(bytes), { type, size: bytes.length });
    assert.equal(takenAt, expectedCapture);
    assert.equal(Buffer.from(thumbnail.subarray(8, 12)).toString(), "WEBP");
    const image = PhotonImage.new_from_byteslice(thumbnail);
    try {
      assert.deepEqual([image.get_width(), image.get_height()], dimensions);
      if (type === "image/jpeg") {
        const pixels = image.get_raw_pixels();
        assert(pixels[0] > 245, "rotated top still shows the red sensor half");
        assert(pixels[(dimensions[1] - 1) * dimensions[0] * 4 + 2] > 245,
          "rotated bottom shows the blue sensor half");
      }
    } finally {
      image.free();
    }
  }
});
