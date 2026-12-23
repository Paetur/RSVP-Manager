const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium, webkit } = require(process.env.RSVP_TEST_PLAYWRIGHT || "playwright");

const siteRoot = process.env.RSVP_TEST_SITE_ROOT || path.resolve(__dirname, "..");
const fixture = path.join(__dirname, "fixtures", "guest-preparation.heic");
const largeJpeg = process.env.RSVP_TEST_LARGE_JPEG;
const prefix = "/rsvp-test/";

async function run() {
  const server = createServer(async (req, res) => {
    const file = req.url.slice(prefix.length);
    try {
      if (!req.url.startsWith(prefix)) throw new Error("Unknown path");
      if (file === "guest.html") {
        res.writeHead(200, { "Content-Type": "text/html" });
        return res.end('<!doctype html><script src="js/photo-preparation.js" defer></script>');
      }
      if (file === "guest-preparation.heic" || (file === "large.jpg" && largeJpeg)) {
        res.writeHead(200, { "Content-Type": file.endsWith("jpg") ? "image/jpeg" : "image/heic" });
        return res.end(await readFile(file.endsWith("jpg") ? largeJpeg : fixture));
      }
      if (!/^js\/(?:photo-preparation(?:-worker)?\.js|vendor\/photo-preparation\/[a-z.0-9-]+\/[a-z.0-9-]+)$/.test(file))
        throw new Error("Unknown asset");
      const bytes = await readFile(path.join(siteRoot, file));
      res.writeHead(200, { "Content-Type": file.endsWith(".wasm") ? "application/wasm" : "application/javascript" });
      res.end(bytes);
    } catch (_) {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    const engine = process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium;
    browser = await engine.launch({ headless: true });
    const page = await browser.newPage();
    const requests = [];
    page.on("request", request => requests.push(new URL(request.url()).pathname));
    await page.goto(`http://127.0.0.1:${server.address().port}${prefix}guest.html`);
    assert.deepEqual(requests, [prefix + "guest.html", prefix + "js/photo-preparation.js"], "Codecs stay unloaded at launch");

    const results = await page.evaluate(async runLargeJpeg => {
      const { prepare, acceptTypes } = window.RSVP_PHOTO_PREPARATION;
      const canvas = document.createElement("canvas");
      canvas.width = 192;
      canvas.height = 128;
      const context = canvas.getContext("2d");
      const pixels = context.createImageData(192, 128);
      let seed = 477;
      for (let i = 0; i < pixels.data.length; i++) {
        seed = (1664525 * seed + 1013904223) >>> 0;
        pixels.data[i] = i % 4 === 3 ? 128 : seed >>> 24;
      }
      context.putImageData(pixels, 0, 0);
      const png = new File([await new Promise(resolve => canvas.toBlob(resolve, "image/png"))], "pattern.png", { type: "image/png" });
      const smallEnough = await prepare(png, { maxBytes: png.size });
      const resized = await prepare(png, { maxBytes: 8192 });
      const resizedBitmap = await createImageBitmap(resized.file);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(resizedBitmap, 0, 0);
      const alpha = context.getImageData(0, 0, 1, 1).data[3];
      resizedBitmap.close();

      // Force the bundled decoder path on browsers with native HEIC support as well.
      const heicUrls = new Set();
      const createURL = URL.createObjectURL;
      const nativeBitmap = window.createImageBitmap;
      const nativeDecode = HTMLImageElement.prototype.decode;
      URL.createObjectURL = function (blob) {
        const url = createURL.call(this, blob);
        if (blob.type === "image/heic") heicUrls.add(url);
        return url;
      };
      window.createImageBitmap = function (blob, ...rest) {
        if (blob.type === "image/heic") return Promise.reject(new Error("HEIC fallback test"));
        return nativeBitmap.call(this, blob, ...rest);
      };
      HTMLImageElement.prototype.decode = function () {
        if (heicUrls.has(this.src)) return Promise.reject(new Error("HEIC fallback test"));
        return nativeDecode.call(this);
      };

      const sourceHeic = await fetch("guest-preparation.heic").then(reply => reply.blob());
      const freeBox = new Uint8Array(4096);
      const freeData = new DataView(freeBox.buffer);
      freeData.setUint32(0, freeBox.length);
      freeData.setUint32(4, 0x66726565);
      const heic = new File([sourceHeic, freeBox], "Camera.HEIC");
      const converted = await prepare(heic, { maxBytes: 4096, resizeOversized: false });
      if (converted.reason) throw new Error("HEIC preparation rejected: " + converted.reason);
      const oriented = await createImageBitmap(converted.file);
      const { parse } = await import("/rsvp-test/js/vendor/photo-preparation/exifr-7.1.3/full.esm.js");
      const tags = await parse(converted.file, { reviveValues: false });
      const controller = new AbortController();
      controller.abort();
      const large = {};
      if (runLargeJpeg) {
        const source = await fetch("large.jpg").then(reply => reply.blob());
        const prepared = await prepare(new File([source], "Camera.jpg", { type: "image/jpeg" }));
        if (prepared.reason) throw new Error("Large JPEG preparation rejected: " + prepared.reason);
        const bitmap = await createImageBitmap(prepared.file);
        const exif = await parse(prepared.file, { reviveValues: false });
        Object.assign(large, { width: bitmap.width, height: bitmap.height, bytes: prepared.file.size,
          resized: prepared.resized, date: exif.DateTimeOriginal, orientation: exif.Orientation });
        bitmap.close();
      }
      const result = {
        unchanged: smallEnough.file === png,
        resized: resized.resized,
        png: resized.file.type,
        bytes: resized.file.size,
        alpha,
        heic: { flag: converted.converted, file: converted.file.name, bytes: converted.file.size,
          source: heic.size, resized: converted.resized, width: oriented.width, height: oriented.height,
          date: tags.DateTimeOriginal, orientation: tags.Orientation },
        disabled: (await prepare(heic, { convertHeic: false })).reason,
        cancelled: (await prepare(heic, { signal: controller.signal })).reason,
        tooLarge: (await prepare(png, { resizeOversized: false, maxBytes: 8192 })).reason,
        acceptWithoutHeic: acceptTypes({ convertHeic: false }),
        large,
      };
      oriented.close();
      return result;
    }, Boolean(largeJpeg));

    assert.equal(results.unchanged, true);
    assert.equal(results.resized, true);
    assert.equal(results.png, "image/png");
    assert.ok(results.bytes <= 8192);
    assert.equal(results.alpha, 128);
    assert.deepEqual(results.heic, {
      flag: true, file: "Camera.jpg", bytes: results.heic.bytes, source: results.heic.source,
      resized: false, width: 32, height: 64, date: "2026:08:10 17:18:19", orientation: undefined,
    });
    assert.ok(results.heic.source > 4096 && results.heic.bytes <= 4096);
    assert.equal(results.disabled, "invalid");
    assert.equal(results.cancelled, "closed");
    assert.equal(results.tooLarge, "size");
    assert.doesNotMatch(results.acceptWithoutHeic, /heic|heif/);
    assert.ok(requests.some(url => url.endsWith("/libheif.wasm")), "The bundled HEIC codec served from the nested site path");
    if (largeJpeg) {
      assert.ok(requests.some(url => url.endsWith("/sip.wasm")));
      assert.ok(results.large.height > results.large.width && results.large.height * results.large.width <= 12 * 1024 ** 2);
      assert.ok(results.large.bytes <= 8 * 1024 ** 2);
      assert.equal(results.large.resized, true);
      assert.equal(results.large.date, "2026:08:10 17:18:19");
      assert.equal(results.large.orientation, undefined);
    }
    console.log(`${engine.name()} guest photo preparation passed`);
  } finally {
    await browser?.close();
    server.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
