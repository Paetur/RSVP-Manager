import { Buffer } from "node:buffer";

export function captureExif(date, littleEndian = true) {
  const bytes = Buffer.alloc(76);
  const tiff = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  tiff.setUint16(0, littleEndian ? 0x4949 : 0x4d4d);
  tiff.setUint16(2, 42, littleEndian);
  tiff.setUint32(4, 8, littleEndian);
  tiff.setUint16(8, 2, littleEndian);
  tiff.setUint16(10, 0x0112, littleEndian);
  tiff.setUint16(12, 3, littleEndian);
  tiff.setUint32(14, 1, littleEndian);
  tiff.setUint16(18, 6, littleEndian);
  tiff.setUint16(22, 0x8769, littleEndian);
  tiff.setUint16(24, 4, littleEndian);
  tiff.setUint32(26, 1, littleEndian);
  tiff.setUint32(30, 38, littleEndian);
  tiff.setUint16(38, 1, littleEndian);
  tiff.setUint16(40, 0x9003, littleEndian);
  tiff.setUint16(42, 2, littleEndian);
  tiff.setUint32(44, 20, littleEndian);
  tiff.setUint32(48, 56, littleEndian);
  bytes.write(date, 56, 19, "ascii");
  return bytes;
}

export function jpegWithExif(jpeg, exif) {
  const app1 = Buffer.from("ffe10000457869660000", "hex");
  app1.writeUInt16BE(8 + exif.length, 2);
  return Buffer.concat([jpeg.subarray(0, 2), app1, exif, jpeg.subarray(2)]);
}
