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
const progress = (phase, current, total) => ({ phase, current, total });

function page({ guest = false, configured = true, session = deviceToken, route }) {
  const calls = [];
  const uploads = [];
  const window = {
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
  vm.runInNewContext(source, {
    window, URL, AbortController, Blob, File,
    document: { documentElement: { hasAttribute: () => guest }, addEventListener() {} },
    fetch: async (url, options) => {
      const href = String(url);
      const body = href.startsWith(apiOrigin) ? JSON.parse(options.body) : options.body;
      calls.push({ href, options, body });
      const value = await route(href, body, options);
      return { ok: value?.ok !== false, status: value?.status || 200, json: async () => value };
    },
  });
  return { model: window.RSVP_PHOTO_SHARING, calls, uploads };
}

(async () => {
  assert.equal(page({ configured: false }).model, undefined);
  const picker = page({}).model;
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
    { name: "unsupported.heic", type: "image/heic", size: 1024 },
    { name: "unsupported.heif", type: "image/heif", size: 1024 },
    { name: "unsupported.avif", type: "image/avif", size: 1024 },
  ]);
  assert.deepEqual(Array.from(picked.files, ({ name, type }) => [name, type]),
    storageFormats.map(([name, , canonicalType]) => [name, canonicalType]));
  assert.equal(picked.reason, "size", "invalid files do not clear valid images from a selection");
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
  assert.equal(invited.calls.find(call => call.body.action === "reserve").body.name, "photo-1.jpeg");
  assert.equal(invited.calls.find(call => call.body.action === "finish").body.id, "photo-id");
  assert(invited.calls.every(call => !call.options.headers.Authorization && call.options.credentials === "omit"));
  assert.equal((await invited.model.uploadFiles({
    householdId, files: picked.files, uploadId: "normalize-storage-types",
  })).ok, true);
  const normalizedTransfers = invited.uploads.slice(1);
  assert.deepEqual(normalizedTransfers.map(({ body, options }) => [body.type, options.contentType]),
    storageFormats.map(([, , canonicalType]) => [canonicalType, canonicalType]));
  for (const { body } of normalizedTransfers) assert.equal(await body.text(), photoBytes);
  assert.equal(normalizedTransfers.at(-1).body, storageFiles.at(-1));
  invited.model.activateInvitation();
  assert.equal(invited.model.getAlbum().length, 0);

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
  assert.deepEqual(batchSteps, [
    progress("preparing", 1, 2), "reserve " + fixture.name,
    progress("uploading", 1, 2), "PUT " + fixture.name,
    progress("verifying", 1, 2), "finish " + driveReservation.id,
    progress("preparing", 2, 2), "reserve " + secondFile.name,
    progress("uploading", 2, 2), "PUT " + secondFile.name,
    progress("verifying", 2, 2), "finish " + secondReservation.id,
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
  let sameActor = true;
  const actorCompleted = [];
  const actorPage = page({
    route: async (url, body) => {
      if (url === driveUrl) {
        actorTransferStarted.resolve();
        return actorTransfer.promise;
      }
      if (body.action === "reserve") return driveReservation;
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
  assert.equal(actorPage.calls.filter(call => call.body.action === "reserve").length, 1);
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
  console.log("PASS static photo sharing: scoped guest state, signed Storage uploads, private media URLs, and Drive upload progress, verification, retries and cancellation.");
})().catch(error => { console.error(error); process.exitCode = 1; });
