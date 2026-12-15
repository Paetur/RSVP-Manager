const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../js/photo-sharing-edge.js"), "utf8");
const apiOrigin = "https://project.example";
const code = "ABCDEFGH";
const householdId = "22222222-2222-4222-8222-222222222222";
const settings = {
  mode: "supabase", uploadsOpen: true, guestAlbumVisible: true,
  maxPerHousehold: 10, driveFolder: null,
};
const fixture = {
  name: "event.jpeg", size: 12, type: "image/jpeg",
};
const storageToken = "fixture-signed-token";
const deviceToken = "fixture-admin-token";
const progress = (phase, current, total, reason) => ({ phase, index: current - 1, current, total, ...(reason && { reason }) });

function page({ guest = false, configured = true, session = deviceToken, scheduleTimeout = setTimeout,
  preferences = new Map(), now = () => performance.now(), route, uploadRoute, preparePhoto, origin = "https://site.example" }) {
  const calls = [];
  const uploads = [];
  const document = Object.assign(new EventTarget(), { documentElement: { hasAttribute: () => guest } });
  const window = {
    location: { origin },
    localStorage: { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) },
    RSVP: {
      config: () => configured ? { supabaseUrl: apiOrigin, supabaseKey: "fixture-key" } : {},
      normalizeUrl: url => new URL(url).origin,
      validateKey: key => key,
      getClient: () => ({
        auth: { getSession: async () => ({ data: { session: session && { access_token: session } } }) },
        storage: { from: bucket => ({
          uploadToSignedUrl: async (path, token, body, options) => {
            uploads.push({ bucket, path, token, body, options });
            return { error: null };
          },
        }) },
      }),
      codePattern: /^[A-Z]{8}$/,
    },
  };
  if (preparePhoto) window.RSVP_PHOTO_PREPARATION = { prepare: preparePhoto };
  if (uploadRoute) window.XMLHttpRequest = class extends EventTarget {
    upload = new EventTarget();
    headers = {};
    open(method, href) { Object.assign(this, { method, href }); }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send(file) { this.file = file; uploadRoute(this); }
    emitBytes(loaded, total = this.file.size, lengthComputable = true, event = "progress") {
      this.upload.dispatchEvent(Object.assign(new Event(event), { lengthComputable, loaded, total }));
    }
    respond(status, responseURL = this.href) {
      Object.assign(this, { status, responseURL });
      this.dispatchEvent(new Event("load"));
    }
    abort() { this.aborted = true; this.dispatchEvent(new Event("abort")); }
  };
  vm.runInNewContext(source, {
    window, URL, AbortController, Blob, File, clearTimeout, setTimeout: scheduleTimeout,
    performance: { now },
    document,
    fetch: async (url, options) => {
      const href = String(url);
      const body = options.headers?.["Content-Type"] === "application/json" ? JSON.parse(options.body) : options.body;
      calls.push({ href, options, body });
      const value = await route(href, body, options);
      return { ok: value?.ok !== false, status: value?.status || 200,
        headers: new Headers(value?.headers), json: async () => value };
    },
  });
  return { model: window.RSVP_PHOTO_SHARING, calls, uploads, document };
}

(async () => {
  assert.equal(page({ configured: false }).model, undefined);
  const picker = page({}).model;
  const preferences = new Map();
  const rounds = [];
  const times = [450, 650, 800, 800, 900, 940, 1000, 1000, 1090];
  let elapsed = 0, currentRound, failCleanupAt;
  const bandwidth = page({ preferences, now: () => elapsed, route: async (url, body, options) => {
    if (!new URL(url).search) return { settings, photos: [] };
    assert.equal(url, apiOrigin + "/functions/v1/photo-sharing?bandwidth=supabase");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, `Bearer ${deviceToken}`);
    assert.equal(options.headers["Content-Type"], "application/octet-stream");
    assert.equal(body.byteLength, 256 * 1024);
    currentRound.peak = Math.max(currentRound.peak, ++currentRound.running);
    await Promise.resolve();
    currentRound.running--;
    if (++currentRound.completed === currentRound.concurrency) elapsed += times[currentRound.concurrency - 1];
    return currentRound.concurrency === failCleanupAt
      ? { ok: false, error: "bandwidth_cleanup_failed", status: 503 } : { ok: true, bytes: body.byteLength };
  } });
  await bandwidth.model.refresh();
  const onProgress = ({ concurrency }) => {
    currentRound = { concurrency, peak: 0, running: 0, completed: 0 };
    rounds.push(currentRound);
  };
  assert.equal((await bandwidth.model.testBandwidth("drive", { onProgress })).ok, false);
  const result = await bandwidth.model.testBandwidth("supabase", { onProgress });
  assert.equal(result.ok, true);
  assert.equal(result.provider, "supabase");
  assert.equal(result.recommendation, 8, "eight is within ten percent of the maximum aggregate throughput");
  assert.deepEqual(rounds.map(({ concurrency, peak, completed }) => [concurrency, peak, completed]),
    times.map((_, index) => [index + 1, index + 1, index + 1]));
  assert.deepEqual(Array.from(result.results, row => ({ ...row })), times.map((durationMs, index) => ({
    concurrency: index + 1, durationMs, bytes: (index + 1) * 256 * 1024,
  })));
  assert.equal(bandwidth.model.getUploadConcurrencyPreference(), "auto");
  assert.equal(bandwidth.model.getUploadConcurrency(), 8, "Auto uses the browser's provider recommendation");
  assert.equal(bandwidth.model.setUploadConcurrency(2), true, "existing browser setting remains the fallback");
  assert.equal(bandwidth.model.setUploadConcurrency(result.recommendation, "supabase"), true);
  assert.equal(bandwidth.model.setUploadConcurrency(9, "disk"), true);
  assert.equal(bandwidth.model.setUploadConcurrency(10, "supabase"), false);
  assert.equal(bandwidth.model.setUploadConcurrency(1, "missing"), false);
  const restored = page({ preferences }).model;
  assert.equal(restored.getUploadConcurrency("supabase"), 8);
  assert.equal(restored.getUploadConcurrency("disk"), 9);
  assert.equal(restored.getUploadConcurrency("drive"), 2);
  assert.equal(page({ preferences, guest: true }).model.getUploadConcurrency("supabase"), 2);
  assert.equal(restored.setUploadConcurrency("auto", "drive"), true);
  assert.equal(restored.getUploadConcurrencyPreference("drive"), "auto");
  assert.equal(restored.getAutomaticUploadConcurrency("supabase"), 8);
  failCleanupAt = 4;
  const partial = await bandwidth.model.testBandwidth("supabase", { onProgress });
  assert.equal(partial.ok, false);
  assert.equal(partial.reason, "bandwidth_cleanup_failed");
  assert.deepEqual(Array.from(partial.results, row => row.concurrency), [1, 2, 3]);

  let activeReservations = 0, peakReservations = 0;
  const limitedOrganizer = page({ preferences, route: async (url, body) => {
    if (body.action === "reserve") {
      peakReservations = Math.max(peakReservations, ++activeReservations);
      await Promise.resolve();
      activeReservations--;
      return { id: body.name, uploadType: "supabase", bucket: "rsvp-photos", path: body.name, token: storageToken };
    }
    if (body.action === "finish") return { ok: true };
    return { settings, photos: [] };
  } });
  await limitedOrganizer.model.refresh();
  assert.equal((await limitedOrganizer.model.uploadOrganizerFiles({
    files: Array(10).fill(fixture), uploadId: "saved-concurrency",
  })).count, 10);
  assert.equal(peakReservations, 8, "the default provider's setting limits the next organizer batch");
  const photoBytes = "fixture photo data";
  const storageFormats = [
    ["library-photo.JPG", "", "image/jpeg"],
    ["download.png", "application/octet-stream", "image/png"],
    ["alternate.jpg", "image/jpg", "image/jpeg"],
    ["progressive.jpeg", "image/pjpeg", "image/jpeg"],
    ["alternate.png", "image/x-png", "image/png"],
    ["photo.webp", "image/webp", "image/webp"],
  ];
  const storageFiles = storageFormats.map(([name, type]) => new File([photoBytes], name, { type }));
  const picked = picker.prepareUploadFiles([
    ...storageFiles,
    { name: "large.png", type: "image/png", size: 8 * 1024 * 1024 + 1 },
    { name: "original.heic", type: "image/heic", size: 1024 },
    { name: "original.heif", type: "image/heif", size: 1024 },
    { name: "unsupported.avif", type: "image/avif", size: 1024 },
  ]);
  assert.deepEqual(Array.from(picked.files, ({ name, type }) => [name, type]),
    [...storageFormats.map(([name, , canonicalType]) => [name, canonicalType]),
      ["large.png", "image/png"], ["original.heic", "image/heic"], ["original.heif", "image/heif"]]);
  assert.deepEqual(Array.from(picked.files.filter(file => file.needsPreparation), file => file.name),
    ["large.png", "original.heic", "original.heif"]);
  assert.equal(picked.reason, "invalid", "invalid files do not clear valid images from a selection");
  const limited = picker.prepareUploadFiles([fixture, fixture], 1);
  assert.equal(limited.files.length, 1);
  assert.equal(limited.reason, "limit");
  assert.equal(picker.prepareUploadFiles([fixture], 0).files.length, 0);
  const unavailable = page({ guest: true, route: async () => ({ ok: false, status: 404 }) });
  await unavailable.model.refresh();
  assert.equal(unavailable.calls.length, 0, "photo capability checks require a verified guest invitation");
  unavailable.model.activateInvitation(code, householdId);
  await unavailable.model.refresh();
  assert.equal(unavailable.calls.length, 1);
  assert.equal(unavailable.model.isDestinationReady(), false);
  assert.equal(unavailable.model.isAlbumReady(), false);
  const originImage = apiOrigin + "/storage/v1/object/sign/rsvp-photos/pictures/image?token=fixture";
  const untrusted = "https://other.example/storage/v1/object/sign/rsvp-photos/pictures/image";
  const invited = page({
    guest: true,
    route: async (url, body) => {
      assert.equal(body.code, code);
      if (body.action === "state") return {
        settings, remaining: 8, photos: [
          { id: "approved", name: "approved.jpg", status: "approved", url: originImage },
          { id: "pending", name: "pending.jpg", status: "pending", url: originImage },
          { id: "hidden", name: "hidden.jpg", status: "hidden", url: originImage },
        ],
      };
      if (body.action === "reserve") return {
        id: "photo-id", uploadType: "supabase", bucket: "rsvp-photos", path: "uploads/photo-id",
        token: storageToken,
      };
      if (body.action === "finish") return { ok: true };
      throw new Error("unexpected request");
    },
  });
  assert.equal(invited.model.isReady(), false);
  invited.model.activateInvitation(code, householdId);
  await invited.model.refresh();
  assert.equal(invited.model.getAlbum().length, 1);
  assert.equal(invited.model.getAlbum()[0].src, originImage);
  assert.equal(invited.model.getRemaining(), 8);
  assert.equal(invited.model.safeAssetUrl(untrusted), "");
  assert.equal(invited.model.safeAssetUrl(apiOrigin + "/elsewhere"), "");
  const guestProgress = [];
  const guestUpload = await invited.model.uploadFiles({
    householdId, files: [{ file: fixture, name: "photo-1.jpeg", type: fixture.type }], uploadId: "test",
    onProgress: step => guestProgress.push({ ...step }),
  });
  assert.equal(guestUpload.ok, true);
  assert.deepEqual(guestProgress, [progress("preparing", 1, 1), progress("uploading", 1, 1), progress("verifying", 1, 1)]);
  assert.equal(invited.uploads.length, 1);
  assert.equal(invited.uploads[0].bucket, "rsvp-photos");
  assert.equal(invited.uploads[0].token, storageToken);

  const firstGuest = "f251ce42-1381-4f05-9ad7-d262b384bcb0";
  const secondGuest = "1bcb1212-ef6c-4d57-9de2-bf163772f97b";
  const receiptId = "81f51276-014a-4152-a794-adbe0221789d";
  const receiptToken = "fixture-guest-receipt";
  let reserveAttempts = 0, attributionAttempts = 0, remainingPhotos = 8;
  const guestReceiptPage = page({ guest: true, scheduleTimeout: callback => queueMicrotask(callback),
    route: async (url, body) => {
      assert.equal(body.code, code);
      if (body.action === "state") return { settings, photos: [], remaining: remainingPhotos,
        photographers: [{ id: firstGuest, name: "Alex Example" }, { id: secondGuest, name: "Jamie Example" }], primaryGuestId: firstGuest };
      if (body.action === "reserve") {
        assert.equal(body.photographerId, secondGuest, "a retry keeps the original batch photographer");
        if (++reserveAttempts === 1) return { ok: false, status: 503 };
        return { id: receiptId, receiptToken, uploadType: "supabase", bucket: "rsvp-photos", path: "fixture", token: storageToken };
      }
      if (body.action === "finish") return { ok: true };
      assert.equal(body.id, receiptId);
      assert.equal(body.receiptToken, receiptToken);
      if (body.action === "guest-edit-photographer") {
        assert.equal(body.photographerId, firstGuest);
        return ++attributionAttempts === 1 ? { ok: false, error: "conflict", status: 409 } : { ok: true };
      }
      assert.equal(body.action, "guest-delete");
      assert.equal(body.permanent, true);
      remainingPhotos = 9;
      return { ok: true };
    },
  });
  guestReceiptPage.model.activateInvitation(code, householdId);
  await guestReceiptPage.model.refresh();
  const { photographers, primaryGuestId } = guestReceiptPage.model.getPhotographers();
  assert.equal(primaryGuestId, firstGuest);
  assert.deepEqual(Array.from(photographers, person => person.name), ["Alex Example", "Jamie Example"]);
  const receiptResults = [];
  const attributedBatch = { householdId, files: [fixture], uploadId: "guest-photographer", photographerId: secondGuest,
    onFileComplete: result => receiptResults.push({ ...result }) };
  assert.equal((await guestReceiptPage.model.uploadFiles(attributedBatch)).ok, false);
  assert.equal((await guestReceiptPage.model.uploadFiles({ ...attributedBatch, photographerId: firstGuest, retryIndex: 0 })).ok, true);
  assert.deepEqual(receiptResults, [{ index: 0, id: receiptId, receiptToken }]);
  assert.equal((await guestReceiptPage.model.editGuestPhotographer({ id: receiptId, receiptToken, photographerId: firstGuest })).ok, true);
  assert.equal(attributionAttempts, 2, "a short thumbnail lease does not make the edit fail immediately");
  assert.equal((await guestReceiptPage.model.deleteGuestPhoto({ id: receiptId, receiptToken })).ok, true);
  assert.equal(guestReceiptPage.model.getRemaining(), 9, "guest quota refreshes after deletion");

  assert.equal(invited.calls.find(call => call.body.action === "reserve").body.name, "photo-1.jpeg");
  assert.equal(invited.calls.find(call => call.body.action === "finish").body.id, "photo-id");
  assert(invited.calls.every(call => !call.options.headers.Authorization && call.options.credentials === "omit"));
  assert.equal((await invited.model.uploadFiles({
    householdId, files: picked.files.filter(file => !file.needsPreparation), uploadId: "normalize-storage-types",
  })).ok, true);
  const normalizedTransfers = invited.uploads.slice(1);
  assert.deepEqual(normalizedTransfers.map(({ body, options }) => [body.type, options.contentType]),
    storageFormats.map(([, , canonicalType]) => [canonicalType, canonicalType]));
  for (const { body } of normalizedTransfers) assert.equal(await body.text(), photoBytes);
  assert.equal(normalizedTransfers.at(-1).body, storageFiles.at(-1));
  invited.model.activateInvitation();
  assert.equal(invited.model.getAlbum().length, 0);

  const pausedStages = new Set(["reserve:guest-2.jpeg", "finish:guest-3.jpeg"]);
  const guestBatchFiles = Array.from({ length: 5 }, (_, index) => ({ ...fixture, name: `guest-${index + 1}.jpeg` }));
  const guestBatchProgress = [];
  const guestWaits = [];
  const guestBatchPage = page({ guest: true, scheduleTimeout(fn, delay) {
    guestWaits.push({ delay, reservations: guestReservations() });
    queueMicrotask(fn);
  }, route: async (_url, body) => {
    if (body.action === "state") return { settings: { ...settings, uploadPreferences: { guestConcurrency: 3 } },
      remaining: 8, photos: [] };
    if (pausedStages.delete(`${body.action}:${body.name ?? body.id}`))
      return { ok: false, status: 429, error: "rate_limited", headers: { "Retry-After": "2" } };
    if (body.action === "reserve") {
      return { id: body.name, uploadType: "supabase", bucket: "rsvp-photos", path: body.name, token: storageToken };
    }
    if (body.action === "finish") return { ok: true };
    throw new Error("unexpected request");
  } });
  guestBatchPage.model.activateInvitation(code, householdId);
  await guestBatchPage.model.refresh();
  const guestBatch = {
    householdId, files: guestBatchFiles, uploadId: "guest-rate-limit",
    onProgress: step => guestBatchProgress.push({ ...step }),
  };
  const guestReservations = () => guestBatchPage.calls.filter(call => call.body.action === "reserve").map(call => call.body.name);
  assert.deepEqual({ ...await guestBatchPage.model.uploadFiles(guestBatch) }, { ok: true, count: 5 });
  assert.deepEqual(guestWaits.map(wait => wait.delay), [2000, 2000]);
  assert.deepEqual(guestWaits[0].reservations.sort(), guestBatchFiles.slice(0, 3).map(file => file.name));
  assert.deepEqual(guestBatchProgress.filter(step => step.phase === "paused").slice(0, 5),
    [1, 2, 3, 4, 5].map(index => progress("paused", index, 5)));
  assert(!guestBatchProgress.some(step => step.phase === "failed"));
  assert.equal(guestReservations().filter(name => name === "guest-2.jpeg").length, 2);
  assert.equal(guestBatchPage.calls.filter(call => call.body.action === "finish" && call.body.id === "guest-3.jpeg").length, 2);
  assert.deepEqual(guestBatchPage.uploads.map(entry => entry.path).sort(), guestBatchFiles.map(file => file.name),
    "an already transferred original is only verified again");

  let reservedForRetry = false, readyToFinish = false;
  const alreadyCounted = page({ guest: true, route: async (_url, { action }) => {
    if (action === "state") {
      if (readyToFinish) return { ok: false, status: 429, error: "rate_limited" };
      return { settings, remaining: reservedForRetry ? 9 : 10, photos: [] };
    }
    if (action === "reserve") {
      reservedForRetry = true;
      return { id: "delayed-photo", uploadType: "supabase", bucket: "rsvp-photos", path: "delayed.jpeg", token: storageToken };
    }
    if (action === "finish") return readyToFinish ? { ok: true } : { ok: false, status: 503, error: "unavailable" };
    throw new Error("unexpected quota request");
  } });
  alreadyCounted.model.activateInvitation(code, householdId);
  await alreadyCounted.model.refresh();
  const delayedUpload = { householdId, files: [fixture], uploadId: "delayed-confirmation" };
  assert.equal((await alreadyCounted.model.uploadFiles(delayedUpload)).ok, false);
  assert.equal(alreadyCounted.model.getRemaining(), 9, "the server's next snapshot includes the open reservation");
  readyToFinish = true;
  assert.equal((await alreadyCounted.model.uploadFiles({ ...delayedUpload, retryIndex: 0 })).ok, true);
  assert.equal(alreadyCounted.model.getRemaining(), 9, "retry confirmation doesn't count the same reservation again");

  const quotaPage = page({ guest: true, route: async (_url, body) => {
    if (body.action === "state") return { settings, remaining: 0, photos: [] };
    return { ok: false, status: 429, error: "limit_reached" };
  } });
  quotaPage.model.activateInvitation(code, householdId);
  assert.deepEqual({ ...await quotaPage.model.uploadFiles({ ...guestBatch, files: [fixture] }) },
    { ok: false, reason: "limit", count: 0 }, "the household quota still requires a free slot");

  const legacyWaits = [];
  const legacyThrottle = page({ guest: true, scheduleTimeout(fn, delay) {
    legacyWaits.push(delay);
    queueMicrotask(fn);
  }, route: async (_url, { action }) => {
    if (action === "state") return { settings, remaining: 1, photos: [] };
    if (action === "reserve") return { id: "legacy-photo", uploadType: "supabase", bucket: "rsvp-photos",
      path: "legacy-photo.jpeg", token: storageToken };
    return { ok: false, status: 429, error: "limit_reached" };
  } });
  legacyThrottle.model.activateInvitation(code, householdId);
  assert.deepEqual({ ...await legacyThrottle.model.uploadFiles({ ...guestBatch, files: [fixture] }) },
    { ok: false, reason: "rate-limited", count: 0 });
  assert.deepEqual(legacyWaits, [61000, 61000]);
  assert.equal(legacyThrottle.uploads.length, 1);

  const navigationThrottle = page({ guest: true, scheduleTimeout(fn, delay) {
    queueMicrotask(() => navigationThrottle.model.activateInvitation());
    return setTimeout(fn, delay);
  }, route: async (_url, { action }) => {
    if (action === "state") return { settings, remaining: 8, photos: [] };
    return { ok: false, status: 429, error: "rate_limited", headers: { "Retry-After": "1" } };
  } });
  navigationThrottle.model.activateInvitation(code, householdId);
  assert.deepEqual({ ...await navigationThrottle.model.uploadFiles({ ...guestBatch, files: [fixture] }) },
    { ok: false, reason: "closed", count: 0 });
  assert.equal(navigationThrottle.calls.filter(call => call.body.action === "reserve").length, 1);

  const inputHeic = new File(["original HEIC photo"], "IMG_4821.HEIC", { type: "image/heic" });
  const inputLarge = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "Landscape.jpg", { type: "image/jpeg" });
  const inputSmall = new File(["original small photo"], "Group.jpg", { type: "image/jpeg" });
  const inputCorrupt = new File(["invalid HEIC contents"], "Invalid.heic", { type: "" });
  const outputJpeg = new File(["a prepared JPEG copy"], "IMG_4821.jpg", { type: "image/jpeg" });
  const conversions = [];
  const prepared = [];
  const photoPreferences = { guestConcurrency: 1, maxBytes: 2 * 1024 * 1024, convertHeic: true, resizeOversized: true };
  let deferConvertedFinish = true;
  const preparationPage = page({
    guest: true, scheduleTimeout(fn) { queueMicrotask(fn); },
    preparePhoto: async (file, options) => {
      assert.equal(options.maxBytes, photoPreferences.maxBytes);
      assert.equal(options.signal.aborted, false);
      conversions.push(file);
      if (file === inputCorrupt) return { reason: "preparation" };
      return { file: outputJpeg, converted: file === inputHeic, resized: file === inputLarge };
    },
    route: async (_url, body) => {
      if (body.action === "state") return { settings: { ...settings, uploadPreferences: photoPreferences }, photos: [], remaining: 8 };
      if (body.action === "reserve") return { id: body.name, uploadType: "supabase", bucket: "rsvp-photos",
        path: body.name, token: storageToken };
      if (body.action === "finish" && body.id === "photo-1.jpg" && deferConvertedFinish) {
        deferConvertedFinish = false;
        return { ok: false, status: 429, error: "rate_limited", headers: { "Retry-After": "1" } };
      }
      return { ok: true };
    },
  });
  preparationPage.model.activateInvitation(code, householdId);
  await preparationPage.model.refresh();
  assert.equal(preparationPage.model.getUploadConcurrency(), 1);
  const selection = preparationPage.model.prepareUploadFiles([inputHeic, inputLarge, inputSmall, inputCorrupt], 4);
  assert.deepEqual(Array.from(selection.files, file => Boolean(file.needsPreparation)), [true, true, false, true]);
  const preparationResult = await preparationPage.model.uploadFiles({
    householdId, files: Array.from(selection.files, (file, index) => ({ ...file, name: "photo-" + (index + 1) +
      (file.type === "image/heic" ? ".heic" : ".jpg") })), uploadId: "guest-preparation",
    onFilePrepared: result => prepared.push(result),
  });
  assert.equal(preparationResult.count, 3);
  assert.equal(preparationResult.reason, "preparation");
  assert.deepEqual(conversions, [inputHeic, inputLarge, inputCorrupt], "normal photos and upload retries skip preparation");
  assert.deepEqual(preparationPage.calls.filter(call => call.body.action === "reserve")
    .map(({ body }) => [body.name, body.type, body.size]),
  [["photo-1.jpg", "image/jpeg", outputJpeg.size], ["photo-2.jpg", "image/jpeg", outputJpeg.size],
    ["photo-3.jpg", "image/jpeg", inputSmall.size]]);
  assert.deepEqual(preparationPage.uploads.map(upload => upload.body), [outputJpeg, outputJpeg, inputSmall]);
  assert.deepEqual(prepared.map(({ index, converted, resized }) => [index, converted, resized]),
    [[0, true, false], [1, false, true]]);

  let preparationStarted;
  const preparing = new Promise(resolve => { preparationStarted = resolve; });
  const signedOutOrganizer = page({
    preparePhoto: async (_file, { signal }) => {
      return new Promise(resolve => {
        signal.addEventListener("abort", () => resolve({ reason: "closed" }), { once: true });
        preparationStarted();
      });
    },
    route: async (_url, body) => {
      assert.equal(body.action, "state", "signing out during preparation prevents an upload reservation");
      return { settings: { ...settings, uploadPreferences: photoPreferences }, photos: [] };
    },
  });
  await signedOutOrganizer.model.refresh();
  const interruptedPreparation = signedOutOrganizer.model.uploadOrganizerFiles({
    files: signedOutOrganizer.model.prepareUploadFiles([inputHeic]).files, uploadId: "organizer-signout",
  });
  await preparing;
  signedOutOrganizer.document.dispatchEvent(new Event("rsvp:admin-access-lost"));
  assert.deepEqual({ ...await interruptedPreparation }, { ok: false, reason: "closed", count: 0 });
  assert.equal(signedOutOrganizer.calls.filter(call => call.body.action === "reserve").length, 0);

  const driveUrl = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=fixture";
  const driveReservation = { id: "drive-photo", uploadType: "drive", method: "PUT", uploadUrl: driveUrl };
  const driveState = photos => ({ settings: { ...settings, mode: "drive-only" }, photos });
  const drivePhoto = { id: driveReservation.id, name: fixture.name, status: "pending", url: originImage };
  const organizer = page({
    route: async (url, body) => {
      if (url === driveUrl) return { ok: true };
      if (body.action === "reserve") return driveReservation;
      if (body.action === "finish") return { ok: true };
      if (["approve", "hide", "unhide"].includes(body.action)) {
        assert.equal(body.id, drivePhoto.id);
        drivePhoto.status = body.action === "hide" ? "hidden" : "approved";
        return { ok: true };
      }
      if (body.action === "state") return driveState([drivePhoto]);
      throw new Error("unexpected request");
    },
  });
  const direct = await organizer.model.uploadOrganizerFiles({ files: [fixture], uploadId: "drive-test" });
  assert.equal(direct.ok, true);
  assert.equal(organizer.uploads.length, 0);
  const transfer = organizer.calls.find(call => call.href === driveUrl);
  assert.equal(transfer.options.method, "PUT");
  assert.equal(transfer.options.body, fixture);
  assert.equal(transfer.options.headers.Authorization, undefined);
  const reviewed = await organizer.model.approve("drive-photo");
  assert.equal(reviewed.ok, true);
  assert.equal((await organizer.model.hide("drive-photo")).ok, true);
  assert.equal(organizer.model.getUploads()[0].status, "hidden");
  assert.equal((await organizer.model.unhide("drive-photo")).ok, true);
  assert.equal(organizer.model.getUploads()[0].status, "approved");
  assert(organizer.calls.filter(call => call.href.startsWith(apiOrigin))
    .every(call => call.options.headers.Authorization === "Bearer " + deviceToken));

  const reviewPhoto = { ...drivePhoto, status: "pending", mode: "drive-copy", storageLocation: "supabase" };
  const otherWrite = Promise.withResolvers();
  const queuedSettings = { ...settings };
  let approvalConfirmed = false;
  const queuedReview = page({
    route: async (_url, { action, settings: patch }) => {
      if (action === "state") return { settings: { ...queuedSettings }, photos: [{ ...reviewPhoto }] };
      if (action === "thumbnail-build") {
        await otherWrite.promise;
        return { ok: true };
      }
      if (action === "settings") {
        Object.assign(queuedSettings, patch);
        return { ok: true, settings: { ...queuedSettings } };
      }
      if (action === "approve") {
        if (!approvalConfirmed) return { ok: false, status: 503 };
        Object.assign(reviewPhoto, { status: "approved", storageLocation: "supabase-and-drive" });
        throw new TypeError("Approval response lost after the server saved it");
      }
      throw new Error("unexpected request");
    },
  });
  await queuedReview.model.refresh();
  assert.equal((await queuedReview.model.reviewPhoto("approve", reviewPhoto.id, {
    shouldContinue: () => false,
  })).ok, false);
  assert.equal(queuedReview.calls.length, 1, "an inactive review must not make a write");
  const thumbnail = queuedReview.model.buildThumbnails(["another-photo"]);
  assert.equal((await queuedReview.model.reviewPhoto("approve", reviewPhoto.id)).ok, false);
  assert.equal(queuedReview.model.getUploads()[0].status, "pending");
  approvalConfirmed = true;
  assert.equal((await queuedReview.model.reviewPhoto("approve", reviewPhoto.id)).ok, true);
  assert.equal(queuedReview.model.getUploads()[0].status, "approved");
  assert.equal(queuedReview.model.getUploads()[0].storageLocation, "supabase-and-drive");
  assert.equal((await queuedReview.model.saveRealSettings({ uploadsOpen: false })).ok, true);
  assert.equal(queuedReview.model.getSettings().uploadsOpen, false, "confirmed settings apply while another photo write defers the full refresh");
  assert.equal(queuedReview.model.getUploads()[0].status, "approved", "a settings save leaves the photo list intact");
  otherWrite.resolve();
  await thumbnail;

  const thumbnailDelays = [];
  const thumbnailAttempts = new Map();
  const conflictingThumbnail = page({
    scheduleTimeout(resolve, delay) {
      thumbnailDelays.push(delay);
      queueMicrotask(resolve);
    },
    route: async (_url, { action, id }) => {
      if (action === "state") return { settings, photos: [] };
      assert.equal(action, "thumbnail-build");
      const attempts = (thumbnailAttempts.get(id) || 0) + 1;
      thumbnailAttempts.set(id, attempts);
      if (id === "unavailable") return { ok: false, status: 422, error: "thumbnail_unavailable" };
      if (id === "background" && attempts === 3) return { ok: true };
      return { ok: false, status: 409, error: "conflict" };
    },
  });
  const retryReceipts = await conflictingThumbnail.model.buildThumbnails(["background", "busy", "unavailable"]);
  assert.deepEqual(Array.from(retryReceipts, ({ id, ok, reason }) => [id, ok, reason]), [
    ["background", true, undefined], ["busy", false, "upload-conflict"], ["unavailable", false, "thumbnail_unavailable"],
  ]);
  assert.deepEqual([...thumbnailAttempts], [["background", 3], ["busy", 4], ["unavailable", 1]]);
  assert.deepEqual(thumbnailDelays, [250, 750, 250, 750, 1500]);

  let driveStored = false;
  const pending = { id: driveReservation.id, name: fixture.name, status: "pending", url: originImage };
  const recovered = page({
    route: async (url, body) => {
      if (url === driveUrl) {
        driveStored = true;
        throw new TypeError("Google response could not be read");
      }
      if (body.action === "reserve") return driveReservation;
      if (body.action === "finish") {
        assert.equal(body.id, driveReservation.id);
        assert.equal(driveStored, true);
        return { ok: true };
      }
      if (body.action === "state") return driveState(driveStored ? [pending] : []);
      throw new Error("unexpected request");
    },
  });
  assert.equal((await recovered.model.uploadOrganizerFiles({ files: [fixture], uploadId: "lost-response" })).ok, true);
  assert.equal(recovered.model.getUploads()[0].id, driveReservation.id);

  let puts = 0;
  const retried = page({
    route: async (url, body) => {
      if (url === driveUrl) return ++puts === 1 ? { ok: false, status: 502 } : { ok: true };
      if (body.action === "reserve") return driveReservation;
      if (body.action === "finish") return puts === 1
        ? { ok: false, status: 502, error: "drive_unavailable" } : { ok: true };
      if (body.action === "state") return driveState(puts === 2 ? [pending] : []);
      throw new Error("unexpected request");
    },
  });
  const retry = { files: [fixture], uploadId: "retry" };
  assert.equal((await retried.model.uploadOrganizerFiles(retry)).ok, false);
  assert.equal(retried.model.getUploads().length, 0);
  assert.equal((await retried.model.uploadOrganizerFiles(retry)).ok, true);
  assert.equal(retried.calls.filter(call => call.body.action === "reserve").length, 1);
  assert.equal(retried.calls.filter(call => call.body.action === "finish").length, 2);
  assert.equal(retried.calls.filter(call => call.href === driveUrl).length, 2);

  const secondFile = { ...fixture, name: "second.jpeg" };
  const secondDriveUrl = driveUrl.replace("upload_id=fixture", "upload_id=second");
  const secondReservation = { ...driveReservation, id: "second-photo", uploadUrl: secondDriveUrl };
  const batchSteps = [];
  const completedFiles = [];
  let firstVerificationOfSecond = true;
  const batchPage = page({
    route: async (url, body) => {
      if (url === driveUrl || url === secondDriveUrl) {
        batchSteps.push("PUT " + body.name);
        return { ok: true };
      }
      if (body.action === "reserve") {
        batchSteps.push("reserve " + body.name);
        return body.name === secondFile.name ? secondReservation : driveReservation;
      }
      if (body.action === "finish") {
        batchSteps.push("finish " + body.id);
        if (body.id === secondReservation.id && firstVerificationOfSecond) {
          firstVerificationOfSecond = false;
          return { ok: false, status: 502, error: "drive_unavailable" };
        }
        return { ok: true };
      }
      if (body.action === "state") return driveState([]);
      throw new Error("unexpected request");
    },
  });
  const batchRequest = {
    files: [fixture, secondFile], uploadId: "second-file-verification-retry",
    onProgress: step => batchSteps.push({ ...step }),
    onFileComplete: file => completedFiles.push({ ...file }),
  };
  assert.equal((await batchPage.model.uploadOrganizerFiles(batchRequest)).ok, false);
  const stepsFor = (index, file, reservation) => batchSteps.filter(step =>
    typeof step === "string" ? ["reserve " + file.name, "PUT " + file.name, "finish " + reservation.id].includes(step) :
      step.index === index);
  assert.equal(batchSteps.length, 13);
  assert.deepEqual(stepsFor(0, fixture, driveReservation), [
    progress("preparing", 1, 2), "reserve " + fixture.name,
    progress("uploading", 1, 2), "PUT " + fixture.name,
    progress("verifying", 1, 2), "finish " + driveReservation.id,
  ]);
  assert.deepEqual(stepsFor(1, secondFile, secondReservation), [
    progress("preparing", 2, 2), "reserve " + secondFile.name,
    progress("uploading", 2, 2), "PUT " + secondFile.name,
    progress("verifying", 2, 2), "finish " + secondReservation.id,
    progress("failed", 2, 2, "drive_unavailable"),
  ]);
  assert.deepEqual(completedFiles, [{ index: 0, id: driveReservation.id }]);
  batchSteps.length = 0;
  assert.equal((await batchPage.model.uploadOrganizerFiles(batchRequest)).ok, true);
  assert.deepEqual(batchSteps, [progress("verifying", 2, 2), "finish " + secondReservation.id]);
  assert.deepEqual(completedFiles, [
    { index: 0, id: driveReservation.id }, { index: 1, id: secondReservation.id },
  ]);

  for (const bad of [
    { uploadUrl: driveUrl.replace("www.googleapis.com", "malicious.example") },
    { uploadUrl: driveUrl + "#fragment" },
    { method: "POST" },
  ]) {
    const blocked = page({
      route: async (url, body) => body.action === "reserve" ? { ...driveReservation, ...bad } : driveState([]),
    });
    assert.equal((await blocked.model.uploadOrganizerFiles({ files: [fixture] })).ok, false);
    assert(blocked.calls.every(call => call.href.startsWith(apiOrigin)));
    assert.equal(blocked.calls.some(call => call.body.action === "finish"), false);
  }

  const diskUrl = apiOrigin + "/functions/v1/photo-sharing?upload=signed-disk-ticket";
  const diskReservation = { id: "disk-photo", uploadType: "disk", method: "PUT", uploadUrl: diskUrl };
  const storagePath = "folder/sample.png";
  const storageUpload = new URL("/storage/v1/object/upload/sign/rsvp-photos/" + storagePath, apiOrigin);
  storageUpload.searchParams.set("token", storageToken);
  const storageReservation = { id: "storage-photo", uploadType: "supabase", bucket: "rsvp-photos",
    path: storagePath, token: storageToken };
  const raw = new File([new Uint8Array(12)], "sample.png", { type: "image/x-png" });
  const byteFiles = [
    { file: raw, name: raw.name, type: "image/png" },
    { ...fixture, name: "drive.jpeg" },
    { ...fixture, name: "disk.jpeg" },
  ];
  const destinations = [storageReservation, driveReservation, diskReservation];
  const native = new Map();
  const verifiedPhoto = Promise.withResolvers();
  const measured = [];
  const completed = [];
  let measuredAt = 0, storageVerifying = false;
  const progressUpload = page({
    now: () => measuredAt,
    uploadRoute: xhr => native.set(xhr.href, xhr),
    route: async (_url, body) => {
      if (body.action === "reserve") return destinations[byteFiles.findIndex(file => file.name === body.name)];
      if (body.action === "finish") {
        if (body.id === storageReservation.id) {
          storageVerifying = true;
          await verifiedPhoto.promise;
        }
        return { ok: true };
      }
      if (body.action === "state") return { settings, photos: [] };
      throw new Error("unexpected request");
    },
  });
  progressUpload.model.setUploadConcurrency(3);
  const uploadsWithBytes = progressUpload.model.uploadOrganizerFiles({
    files: byteFiles, uploadId: "per-provider-actual-bytes",
    onProgress: event => measured.push({ ...event }),
    onFileComplete: file => completed.push(file.id),
  });
  await new Promise(setImmediate);
  assert.equal(native.size, 3);
  const storageXhr = native.get(storageUpload.href), driveXhr = native.get(driveUrl), diskXhr = native.get(diskUrl);
  assert.equal(storageXhr.file, raw, "Send the file itself to count its exact bytes, without multipart overhead");
  assert.deepEqual(storageXhr.headers, { "Content-Type": "image/png", apikey: "fixture-key" });
  assert.deepEqual(driveXhr.headers, { "Content-Type": fixture.type });
  assert.deepEqual(diskXhr.headers, { "Content-Type": fixture.type, apikey: "fixture-key" });
  assert([...native.values()].every(xhr => xhr.method === "PUT" && xhr.withCredentials === false));
  storageXhr.emitBytes(3, 3);
  storageXhr.emitBytes(4, raw.size, false);
  storageXhr.emitBytes(3);
  storageXhr.emitBytes(3);
  storageXhr.emitBytes(2);
  storageXhr.emitBytes(raw.size + 1);
  storageXhr.emitBytes(6);
  driveXhr.emitBytes(6);
  diskXhr.emitBytes(3);
  diskXhr.emitBytes(6);
  measuredAt += 100;
  storageXhr.emitBytes(9);
  storageXhr.emitBytes(raw.size, raw.size, true, "load");
  storageXhr.respond(200);
  await new Promise(setImmediate);
  assert.equal(storageVerifying, true);
  assert.deepEqual(completed, [], "A successful PUT must still be separately verified");
  assert.deepEqual(measured.filter(event => event.index === 0).map(event => [event.phase, event.loadedBytes, event.percent]), [
    ["preparing", undefined, undefined], ["uploading", undefined, undefined],
    ["uploading", 3, 25], ["uploading", 9, 75], ["uploading", 12, 100], ["verifying", 12, 100],
  ]);
  assert(measured.filter(event => event.loadedBytes !== undefined).every(event => event.totalBytes === 12 && event.total === 3));
  driveXhr.dispatchEvent(new Event("error"));
  diskXhr.respond(201);
  verifiedPhoto.resolve();
  assert.equal((await uploadsWithBytes).count, 3);
  assert.deepEqual(measured.filter(({ phase }) => phase === "verifying").map(event => [event.index, event.percent]), [
    [0, 100], [1, 50], [2, 50],
  ], "Retain the latest measured bytes even after an ambiguous response or a coalesced progress event");
  assert.equal(progressUpload.uploads.length, 0);
  assert(progressUpload.calls.every(call => call.options.method === "POST"), "Never send a second upload through fetch");

  let redirects = 0;
  const redirected = page({
    uploadRoute(xhr) {
      redirects++;
      xhr.respond(200, driveUrl.replace("www.googleapis.com", "unexpected.example"));
    },
    route: async (_url, { action }) => (action === "reserve" ? driveReservation : driveState([])),
  });
  assert.equal((await redirected.model.uploadOrganizerFiles({ files: [fixture], uploadId: "redirected" })).ok, false);
  assert.equal(redirects, 1);
  assert.equal(redirected.calls.some(call => call.body.action === "finish"), false);

  const sameOrigin = page({
    origin: apiOrigin,
    uploadRoute: () => assert.fail("XHR would automatically send same-origin cookies"),
    route: async (url, body) => url === diskUrl ? { ok: true } :
      body.action === "reserve" ? diskReservation : body.action === "finish" ? { ok: true } : { settings, photos: [] },
  });
  assert.equal((await sameOrigin.model.uploadOrganizerFiles({ files: [fixture], uploadId: "same-origin" })).ok, true);
  const sameOriginPut = sameOrigin.calls.find(call => call.href === diskUrl);
  assert.equal(sameOriginPut.options.credentials, "omit");
  assert.equal(sameOriginPut.options.redirect, "error");

  const sameOriginStorage = page({
    origin: apiOrigin,
    uploadRoute(xhr) { xhr.emitBytes(xhr.file.size); xhr.respond(200); },
    route: async (_url, { action }) => action === "reserve" ? storageReservation :
      action === "finish" ? { ok: true } : { settings, photos: [] },
  });
  const sameOriginBytes = [];
  const sameOriginResult = await sameOriginStorage.model.uploadOrganizerFiles({
    files: [fixture], uploadId: "same-origin-storage",
    onProgress: ({ phase, loadedBytes }) => { if (phase === "verifying") sameOriginBytes.push(loadedBytes); },
  });
  assert.equal(sameOriginResult.ok, true);
  assert.deepEqual(sameOriginBytes, [fixture.size]);

  let guestXhr;
  const nativeCancel = page({
    guest: true,
    uploadRoute: xhr => { guestXhr = xhr; },
    route: async (_url, { action }) => (action === "reserve" ? storageReservation : { settings, photos: [], remaining: 9 }),
  });
  nativeCancel.model.activateInvitation(code, householdId);
  const measuredBeforeCancel = [];
  const cancelledXhr = nativeCancel.model.uploadFiles({
    householdId, files: [fixture], uploadId: "aborted-signed-storage",
    onProgress: event => measuredBeforeCancel.push(event.loadedBytes),
  });
  await new Promise(setImmediate);
  assert(guestXhr);
  guestXhr.emitBytes(3);
  nativeCancel.model.activateInvitation();
  guestXhr.emitBytes(8);
  guestXhr.respond(200);
  assert.equal(guestXhr.aborted, true);
  assert.equal((await cancelledXhr).reason, "closed");
  assert.equal(nativeCancel.calls.some(call => call.body.action === "finish"), false);
  assert.deepEqual(measuredBeforeCancel, [undefined, undefined, 3]);

  let started, finishTransfer;
  const transferStarted = new Promise(resolve => { started = resolve; });
  const cancelled = page({
    guest: true,
    route: async (url, body, options) => {
      if (url === driveUrl) {
        started(options.signal);
        return new Promise(resolve => { finishTransfer = resolve; });
      }
      if (body.action === "reserve") return driveReservation;
      if (body.action === "state") return driveState([]);
      throw new Error("unexpected request");
    },
  });
  cancelled.model.activateInvitation(code, householdId);
  const cancelledProgress = [];
  const interrupted = cancelled.model.uploadFiles({
    householdId, files: [fixture], uploadId: "cancelled",
    onProgress: step => cancelledProgress.push({ ...step }),
  });
  const signal = await transferStarted;
  cancelled.model.activateInvitation();
  assert.equal(signal.aborted, true);
  finishTransfer({ ok: true });
  assert.equal((await interrupted).reason, "closed");
  assert.equal(cancelled.calls.some(call => call.body.action === "finish"), false);
  assert.deepEqual(cancelledProgress, [progress("preparing", 1, 1), progress("uploading", 1, 1)]);

  const actorTransfer = Promise.withResolvers();
  const actorTransferStarted = Promise.withResolvers();
  let actorTransfers = 0;
  let sameActor = true;
  const actorCompleted = [];
  const actorPage = page({
    route: async (url, body) => {
      if (url === driveUrl || url === secondDriveUrl) {
        if (++actorTransfers === 2) actorTransferStarted.resolve();
        return actorTransfer.promise;
      }
      if (body.action === "reserve") return body.name === secondFile.name ? secondReservation : driveReservation;
      if (body.action === "state") return driveState([]);
      throw new Error("unexpected request");
    },
  });
  const actorUpload = actorPage.model.uploadOrganizerFiles({
    files: [fixture, secondFile], uploadId: "actor-changed",
    shouldContinue: () => sameActor, onFileComplete: file => actorCompleted.push(file),
  });
  await actorTransferStarted.promise;
  sameActor = false;
  actorTransfer.resolve({ ok: true });
  assert.equal((await actorUpload).reason, "closed");
  assert.equal(actorPage.calls.filter(call => call.body.action === "reserve").length, 2);
  assert.equal(actorPage.calls.some(call => call.body.action === "finish"), false);
  assert.deepEqual(actorCompleted, []);

  const thumbnailResults = [];
  const thumbnails = page({
    route: async (url, body) => {
      if (body.action === "state") return driveState([]);
      assert.equal(body.action, "thumbnail-build");
      return body.id === "unbuildable" ? { ok: false, status: 422, error: "invalid_photo" } : { ok: true };
    },
  });
  await thumbnails.model.buildThumbnails(["missing-thumbnail", "unbuildable"], {
    onResult: (result, index) => thumbnailResults.push([result.id, result.ok, index]),
  });
  assert.deepEqual(thumbnailResults, [["missing-thumbnail", true, 0], ["unbuildable", false, 1]]);

  const unauthorized = page({ session: null, route: async () => { throw new Error("should not call edge"); } });
  await unauthorized.model.refresh();
  assert.equal(unauthorized.model.isReady(), false);
  assert.equal(unauthorized.calls.length, 0);
  console.log("PASS static photo sharing: scoped guest state, private media URLs, per-provider byte progress, verification, retries and cancellation.");
})().catch(error => { console.error(error); process.exitCode = 1; });
