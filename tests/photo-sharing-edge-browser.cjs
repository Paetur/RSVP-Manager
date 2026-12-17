const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, webkit } = require("playwright");

const siteRoot = process.env.RSVP_TEST_SITE_ROOT || path.resolve(__dirname, "..");
const source = name => fs.readFileSync(path.join(siteRoot, "js", name), "utf8");
const html = `<!DOCTYPE html>
  <header class="topbar"><div class="site-width topbar-inner">
    <div id="adminActivity" class="admin-activity" hidden></div>
    <div class="topbar-actions admin-topbar-actions"></div>
  </div></header>
  <main id="adminApp" class="site-width"><div id="settings"></div><div id="photoGuestSettings">
      <p class="muted">Photo sharing is unavailable.</p>
    </div>
    <section id="photoReviewHost"></section></main>`;
const site = "https://pages.example/";
const api = "https://db.example/functions/v1/photo-sharing";
const signedUploads = "https://db.example/storage/v1/object/upload/sign/rsvp-photos/";
const drivePhoto = {
  id: "synthetic-drive-photo", name: "Drive upload.png", mode: "drive-only", status: "pending",
  householdId: "household-rowan", householdName: "Rowan household", guestName: "Iris Rowan",
  takenAt: "2026-06-12T12:40:00", metadataRevision: 0, comment: "", width: 1200, height: 800, size: 1536,
  url: "/functions/v1/photo-sharing?media=synthetic-signed-drive-photo",
  thumbnailUrl: "/functions/v1/photo-sharing?media=synthetic-signed-drive-thumbnail",
};
const gardenThumb = "/functions/v1/photo-sharing?media=synthetic-garden-thumbnail";
const extraPhotos = [
  {
    ...drivePhoto, id: "synthetic-garden", name: "Garden.png", mode: "supabase", guestName: "Ellis Rowan",
    takenAt: "2026-06-12T14:20:00.000Z", thumbnailUrl: gardenThumb,
  },
  {
    ...drivePhoto, id: "synthetic-flowers", name: "Flowers.png", mode: "drive-copy", status: "approved",
    storageLocation: "supabase-and-drive", householdId: "household-oak", householdName: "Oak household",
    guestName: "Marin Oak", takenAt: "2026-06-12T11:20:00.000Z",
  },
  {
    ...drivePhoto, id: "synthetic-arch", name: "Arch.png", mode: "supabase",
    storageLocation: "local", householdId: null, householdName: undefined, guestName: undefined, takenAt: undefined,
    width: undefined, height: undefined, size: undefined,
  },
];
const mediaUrl = new URL(drivePhoto.url, api).href;
const thumbnailUrl = new URL(drivePhoto.thumbnailUrl, api).href;
const mediaBody = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGYAAAKKAQTVKY8NAAAAAElFTkSuQmCC", "base64",
);
const partialBytes = Math.floor(mediaBody.length / 2);
const partialPercent = Math.floor(partialBytes * 100 / mediaBody.length);
const partialReadout = `${partialBytes} / ${mediaBody.length} B`;
const clientsUrl = "https://console.cloud.google.com/auth/clients";
const consentUrl = "https://www.google.com/device";
const usageUrl = "https://supabase.com/dashboard/org/_/usage";
const code = "TEST-1234";
const messages = require("../locales/en/interface.json").messages;
const state = { mode: "supabase", uploadsOpen: false, guestAlbumVisible: false, maxPerHousehold: 10, driveFolder: null,
  albumPreferences: { albumsEnabled: true, allowSuggestions: true, allowCaptions: true, allowComments: false,
    requireCommentApproval: true, showPhotographer: false, allowDownloads: false, highlightNew: true },
  manualOrder: [] };
const calls = [];

async function instrumentPhotoTransfers(page, { hold, diskUploadUrl }) {
  await page.evaluate(({ hold, diskUploadUrl, signedUploads }) => {
    const xhr = window.XMLHttpRequest.prototype;
    const { open, send } = xhr;
    const urls = new WeakMap();
    window.holdPhotoTransfers = hold;
    window.fixtureTransfers = [];
    window.pendingFixtureTransfers = new Map();
    window.fixtureDiskUploads = [];
    window.fixtureJpegTransfers = new Map();
    xhr.open = function (...args) {
      urls.set(this, String(args[1]));
      return open.apply(this, args);
    };
    xhr.send = function (body) {
      const url = urls.get(this);
      if (url === diskUploadUrl) {
        return void body.arrayBuffer().then(bytes => {
          window.fixtureDiskUploads.push(Array.from(new Uint8Array(bytes)));
          send.call(this, body);
        });
      }
      if (!window.holdPhotoTransfers || !url?.startsWith(signedUploads)) return send.call(this, body);
      const path = decodeURIComponent(new URL(url).pathname.slice(new URL(signedUploads).pathname.length));
      const progress = loaded => this.upload.dispatchEvent(new ProgressEvent("progress", {
        loaded, total: body.size, lengthComputable: true,
      }));
      window.fixtureTransfers.push(path);
      window.pendingFixtureTransfers.set(path, {
        progress,
        finish(fail) {
          if (fail) this.request.dispatchEvent(new Event("error"));
          else {
            progress(body.size);
            const request = this.request;
            if (body.type === "image/jpeg") {
              return void body.arrayBuffer().then(bytes => {
                const data = new Uint8Array(bytes);
                window.fixtureJpegTransfers.set(path, { size: data.length, signature: [...data.slice(0, 3)] });
                send.call(request, body);
              });
            }
            send.call(request, body);
          }
        },
        request: this,
      });
    };
    window.advanceFixtureTransfer = (path, loaded) => window.pendingFixtureTransfers.get(path).progress(loaded);
    window.completeFixtureTransfer = (path, fail) => {
      const transfer = window.pendingFixtureTransfers.get(path);
      if (!transfer) throw new Error("No active transfer for " + path);
      window.pendingFixtureTransfers.delete(path);
      transfer.finish(fail);
    };
  }, { hold, diskUploadUrl, signedUploads });
}

(async () => {
  const engine = process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    if (engine === webkit) {
      await context.addInitScript(() => {
        let clipboard = "";
        Object.defineProperty(navigator, "clipboard", { value: {
          readText: async () => clipboard,
          writeText: async value => { clipboard = value; },
        } });
      });
    } else {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: site });
    }
    const page = await context.newPage();
    const errors = [];
    const googleVisits = [];
    const mediaRequests = [];
    const renewedMediaRequests = [];
    const renewableIds = {
      [drivePhoto.id]: "00000000-0000-4000-8000-000000000001",
      "synthetic-arch": "00000000-0000-4000-8000-000000000002",
    };
    let renewMediaLinks = false, mediaExpiry = 1797000000;
    const firstReservation = Promise.withResolvers();
    const firstVerification = Promise.withResolvers();
    const firstApproval = Promise.withResolvers();
    const firstHide = Promise.withResolvers();
    const firstDelete = Promise.withResolvers();
    const firstBuild = Promise.withResolvers();
    const firstSync = Promise.withResolvers();
    const firstMove = Promise.withResolvers();
    const firstSettingsSave = Promise.withResolvers();
    const heldApprovals = new Map();
    const approvalsToDisk = new Set();
    const driveFolder = { id: "synthetic-folder", name: "Event photos" };
    const backupDriveFolder = { id: "synthetic-backup-folder", name: "Backup photos" };
    const driveFolders = [driveFolder, backupDriveFolder];
    const diskCapacity = 34 * 1024 ** 3;
    const supabaseCapacity = 84 * 1024 ** 3;
    const finiteDriveQuota = { usedBytes: "8400000000", availableBytes: "6600000000", limitBytes: "15000000000" };
    let driveQuota = finiteDriveQuota;
    let supabaseDeployment = "self-hosted", driveNeedsReconnect = false, driveFolderUnavailable = false;
    let diskCheckFails = false;
    let driveConsentStart = 0;
    let gardenMoveAttempts = 0, gardenBuildAttempts = 0, archApprovalAttempts = 0, delayHide = false;
    let settingsSaveAttempts = 0;
    let scanFiles = [
      { id: drivePhoto.id, fileId: "existing-id", name: drivePhoto.name, status: "linked" },
      { id: "synthetic-recovery", fileId: "recovery-id", name: "Recover me.png", status: "recoverable" },
      { id: "synthetic-incomplete", fileId: "incomplete-id", name: "Recover later.png", status: "recoverable" },
      { id: "synthetic-missing", name: "Missing image.png", status: "missing" },
      { fileId: "unmatched-id", name: "Other Drive file.png", status: "unmatched" },
    ];
    let hasDrive = false, directDisk = null;
    let reviewPhotos = [];
    let photoEndpointAvailable = true;
    page.on("pageerror", error => errors.push(error));
    await page.route(site, route => route.fulfill({ body: html, contentType: "text/html" }));
    await context.route(url => url.href.startsWith(signedUploads), route => {
      const headers = {
        "access-control-allow-origin": "https://pages.example",
        "access-control-allow-methods": "PUT",
        "access-control-allow-headers": "apikey, content-type, cache-control, x-upsert",
      };
      const request = route.request();
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      assert.equal(request.method(), "PUT");
      assert.equal(request.headers().apikey, "sb_publishable_test_key");
      assert.equal(request.headers().authorization, undefined);
      const uploadUrl = new URL(request.url());
      assert.equal(uploadUrl.searchParams.get("token"), "fixture-upload");
      const name = decodeURIComponent(uploadUrl.pathname.split("/").at(-1));
      const bytes = request.postDataBuffer();
      const reservation = request.frame().page() === page
        ? calls.find(({ body }) => body.action === "reserve" && body.name === name)?.body
        : { type: "image/png", size: mediaBody.length };
      assert(reservation, "each organizer transfer uses a reservation");
      assert.equal(request.headers()["content-type"], reservation.type);
      if (bytes) {
        assert.equal(bytes.length, reservation.size);
        if (reservation.type === "image/jpeg") assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
        else assert.deepEqual(bytes, mediaBody);
      }
      return route.fulfill({ json: { Key: "rsvp-photos/fixture" }, headers });
    });
    for (const url of [clientsUrl, consentUrl]) {
      await context.route(url, route => {
        googleVisits.push(url);
        return route.fulfill({ body: "Synthetic Google page", contentType: "text/plain" });
      });
    }
    await context.route(mediaUrl, route => {
      const request = route.request();
      mediaRequests.push({ method: request.method(), type: request.resourceType() });
      return route.fulfill({ contentType: "image/png", body: mediaBody });
    });
    for (const thumb of [thumbnailUrl, new URL(gardenThumb, api).href]) {
      await context.route(thumb, route => route.fulfill({ contentType: "image/png", body: mediaBody }));
    }
    await context.route(url => url.href.startsWith(api + "?media=") &&
      Object.values(renewableIds).includes(url.searchParams.get("media")?.split(".")[0]), route => {
      renewedMediaRequests.push(route.request().url());
      return route.fulfill({ contentType: "image/png", headers: { "cache-control": "private, no-store" }, body: mediaBody });
    });
    await page.route(api, async route => {
      const headers = {
        "access-control-allow-origin": "https://pages.example",
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "apikey, content-type, authorization",
      };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (!photoEndpointAvailable) return route.fulfill({ status: 404, headers, body: "Not found" });
      const body = route.request().postDataJSON();
      calls.push({ body, auth: route.request().headers().authorization });
      let result;
      if (body.action === "state") {
        const expiry = ++mediaExpiry;
        const photos = renewMediaLinks ? reviewPhotos.map(photo => {
          const id = renewableIds[photo.id];
          if (!id) return photo;
          const signed = audience => `/functions/v1/photo-sharing?media=${encodeURIComponent(
            `${id}.${expiry}.${audience}.${"A".repeat(43)}=`,
          )}`;
          return { ...photo, url: signed("admin"), thumbnailUrl: signed("admin-thumb") };
        }) : reviewPhotos;
        result = { settings: state, photos, remaining: 10, hasDrive, directDisk };
      }
      if (body.action === "provider-status") {
        if (body.provider === "supabase") {
          const selfHosted = supabaseDeployment === "self-hosted";
          result = {
            deployment: supabaseDeployment,
            usage: selfHosted ? { bytes: 14 * 1024 ** 2, objects: 14 } : { bytes: 23 * 1024 ** 2, objects: 30 },
            availableBytes: selfHosted ? supabaseCapacity : null,
          };
        } else if (body.provider === "disk") {
          if (body.check && diskCheckFails === "network") return route.abort("connectionfailed");
          result = directDisk ? {
            configured: true, writable: !diskCheckFails,
            label: directDisk.label, host: "Mac mini", folder: "/srv/rsvp/fixture-photos",
            availableBytes: diskCheckFails ? null : diskCapacity,
            checkedAt: "2026-12-12T14:15:00.000Z",
          } : { configured: false, writable: false };
        } else if (body.provider === "drive") {
          const status = !hasDrive ? "disconnected" : driveNeedsReconnect ? "reconnect" :
            driveFolderUnavailable ? "folder-unavailable" :
            state.driveFolder ? "connected" : "choose-folder";
          result = {
            status,
            ...(status === "connected" && { folder: state.driveFolder }),
            ...(["connected", "choose-folder", "folder-unavailable"].includes(status) && { quota: driveQuota }),
          };
        }
      }
      if (body.action === "settings") {
        if (body.settings.uploadPreferences) {
          state.uploadPreferences = { guestConcurrency: 2, maxBytes: 8 * 1024 ** 2, convertHeic: true,
            resizeOversized: true, ...state.uploadPreferences, ...body.settings.uploadPreferences };
          result = { ok: true, settings: { ...state } };
        } else if (++settingsSaveAttempts === 1) {
          await firstSettingsSave.promise;
          return route.fulfill({ status: 503, json: { error: "unavailable" }, headers });
        } else {
          Object.assign(state, body.settings);
          result = { ok: true, settings: { ...state } };
        }
      }
      if (body.action === "reserve") {
        if (body.name === "organizer-one.png") await firstReservation.promise;
        result = {
          id: body.name, uploadType: "supabase", bucket: "rsvp-photos", path: body.name, token: "fixture-upload",
        };
      }
      if (body.action === "finish") {
        if (body.id === "organizer-one.png") await firstVerification.promise;
        reviewPhotos = [...reviewPhotos, { ...drivePhoto, id: body.id, name: body.id, mode: "supabase" }];
        result = { ok: true };
      }
      if (body.action === "recover-upload") {
        if (body.cursor) {
          assert.equal(body.cursor, "next-repair-page");
          reviewPhotos = [...reviewPhotos, { ...drivePhoto, id: "synthetic-repaired-upload", mode: "supabase" }];
          result = { recovered: 1, skipped: 0, failed: 0, cursor: null };
        } else result = { recovered: 0, skipped: 1, failed: 0, cursor: "next-repair-page" };
      }
      if (body.action === "approve") {
        if (body.id === "synthetic-arch" && ++archApprovalAttempts === 1) {
          await firstApproval.promise;
          return route.fulfill({ status: 503, json: { error: "unavailable" }, headers });
        }
        const held = heldApprovals.get(body.id);
        if (held) {
          heldApprovals.delete(body.id);
          if (!await held.promise) return route.fulfill({ status: 503, json: { error: "unavailable" }, headers });
        }
        reviewPhotos = reviewPhotos.map(photo => photo.id === body.id ? {
          ...photo, status: "approved",
          ...(approvalsToDisk.has(photo.id) && { storageLocation: "local", storageProviders: ["disk"] }),
        } : photo);
        result = { ok: true };
      }
      if (body.action === "hide" || body.action === "unhide") {
        if (body.action === "hide" && delayHide) {
          delayHide = false;
          await firstHide.promise;
        }
        const next = body.action === "hide" ? "hidden" : "approved";
        reviewPhotos = reviewPhotos.map(photo => photo.id === body.id ? { ...photo, status: next } : photo);
        result = { ok: true };
      }
      if (body.action === "edit-metadata") {
        const photo = reviewPhotos.find(item => item.id === body.id);
        assert(photo);
        if (body.expectedRevision !== photo.metadataRevision)
          return route.fulfill({ status: 409, json: { error: "metadata_conflict" }, headers });
        const updated = { ...photo, ...body.metadata, metadataRevision: photo.metadataRevision + 1 };
        reviewPhotos = reviewPhotos.map(item => item.id === updated.id ? updated : item);
        result = { photo: updated };
      }
      if (body.action === "move-photo") {
        const ids = reviewPhotos.filter(item => !item.deletePending).map(item => item.id);
        assert(ids.includes(body.id) && ids.includes(body.targetId));
        const saved = state.manualOrder.filter(id => ids.includes(id));
        const order = [...saved, ...ids.filter(id => !saved.includes(id))].filter(id => id !== body.id);
        order.splice(order.indexOf(body.targetId) + Number(body.after), 0, body.id);
        state.manualOrder = order;
        result = { manualOrder: order };
      }
      if (body.action === "delete") {
        assert.equal(body.permanent, true);
        if (body.id === "synthetic-arch") await firstDelete.promise;
        const photo = reviewPhotos.find(photo => photo.id === body.id);
        assert(photo);
        const pendingCleanup = body.id === "synthetic-flowers" && !photo.deletePending;
        reviewPhotos = pendingCleanup
          ? reviewPhotos.map(item => item.id === body.id ? { ...item, deletePending: true } : item)
          : reviewPhotos.filter(item => item.id !== body.id);
        result = { ok: true, pendingCleanup };
      }
      if (body.action === "drive-start") {
        assert.equal(Boolean(body.reconnect), hasDrive, "only reauthorization uses the reconnect operation");
        driveConsentStart = googleVisits.length;
        result = { userCode: code, verificationUrl: consentUrl, pollAfter: 1000 };
      }
      if (body.action === "drive-poll") {
        const connected = googleVisits.slice(driveConsentStart).includes(consentUrl);
        if (connected) {
          hasDrive = true;
          driveNeedsReconnect = false;
        }
        result = { status: connected ? "connected" : "pending", pollAfter: 1000 };
      }
      if (body.action === "drive-folders") result = { folders: driveFolders };
      if (body.action === "drive-folder-select") {
        state.driveFolder = driveFolders.find(folder => folder.id === body.id);
        assert(state.driveFolder);
        result = { ok: true };
      }
      if (body.action === "thumbnail-build") {
        assert.equal(body.id, "synthetic-garden");
        if (++gardenBuildAttempts === 1) {
          await firstBuild.promise;
          return route.fulfill({ status: 503, json: { error: "unavailable" }, headers });
        }
        reviewPhotos = reviewPhotos.map(photo => photo.id === body.id ? {
          ...photo, thumbnailUrl: gardenThumb, captureChecked: true,
          takenAt: photo.captureChecked === false ? "2024-02-29T13:15:23" : photo.takenAt,
        } : photo);
        result = { ok: true };
      }
      if (body.action === "drive-scan") result = { entries: state.driveFolder?.id === driveFolder.id ? scanFiles : [] };
      if (body.action === "drive-sync") {
        assert.equal(body.id, "synthetic-recovery");
        assert.equal(body.fileId, "recovery-id");
        await firstSync.promise;
        scanFiles = scanFiles.map(entry => entry.id === body.id ? { ...entry, status: "linked" } : entry);
        result = { ok: true };
      }
      if (body.action === "move-photos") {
        assert.equal(body.id, "synthetic-garden");
        await firstMove.promise;
        const toDrive = body.provider === "drive";
        const pendingCleanup = toDrive && ++gardenMoveAttempts === 1;
        reviewPhotos = reviewPhotos.map(photo => photo.id === body.id ? {
          ...photo, mode: toDrive ? "drive-only" : "supabase",
          storageLocation: body.provider, storageProviders: [body.provider], movePendingCleanup: pendingCleanup,
        } : photo);
        result = { ok: true, pendingCleanup };
      }
      if (body.action === "remove-copy") {
        assert.deepEqual(body, { action: "remove-copy", id: "synthetic-flowers", provider: "drive" });
        reviewPhotos = reviewPhotos.map(photo => photo.id === body.id ? {
          ...photo, mode: "supabase", storageLocation: "supabase",
        } : photo);
        result = { ok: true };
      }
      assert(result, JSON.stringify(body));
      await route.fulfill({ json: result, headers });
    });
    await page.clock.install();
    await page.goto(site);
    await instrumentPhotoTransfers(page, { hold: true });
    await page.addStyleTag({ path: path.join(siteRoot, "css/app.css") });
    await page.addScriptTag({ content: `
      window.RSVP_CONFIG = {
        supabaseUrl: "https://db.example", supabaseKey: "sb_publishable_test_key",
      };
      window.RSVP_I18N = { t: value => value, language: "en" };
      window.supabase = {
        createClient: () => ({
          auth: { getSession: async () => ({ data: { session: { access_token: "test-token" } } }) },
        }),
      };
    ` });
    for (const name of ["core.js", "inline-ui.js", "admin-search.js", "photo-album.js", "photo-sharing-edge.js",
      "admin-activity.js", "admin-personal-preferences.js", "admin-photo-albums.js", "admin-photo-review.js", "admin-photo-sharing.js"])
      await page.addScriptTag({ content: source(name) });
    // Start the same DOM-ready decoration used by the real page.
    await page.evaluate(() => document.dispatchEvent(new Event("DOMContentLoaded")));
    await page.evaluate(async messages => {
      const R = window.RSVP;
      const photoSharing = window.RSVP_PHOTO_SHARING;
      const settingsHost = document.getElementById("settings");
      const guestOptionsHost = document.getElementById("photoGuestSettings");
      const reviewHost = document.getElementById("photoReviewHost");
      const T = (value, params = {}) => (messages[value.replace(/^interface\.messages\./, "")] || value)
        .replace(/\{(\w+)\}/g, (match, key) => params[key] ?? match);
      const photoHost = R.dom("div");
      const activity = window.RSVP_ADMIN_ACTIVITY.create({
        R, T, photoHost, host: document.getElementById("adminActivity"),
        onClearCompleted: () => view.clearCompletedActivity(),
        navigate(source) {
          if (source !== "photos") return;
          reviewHost.hidden = false;
          activity.setPhotosActive(true);
        },
      });
      let canEditPhotoSettings = true;
      const settingsPhotoSharing = Object.create(photoSharing, {
        testBandwidth: { value: (...args) => (window.testFixtureBandwidth || photoSharing.testBandwidth)(...args) },
      });
      const view = window.RSVP_ADMIN_PHOTO_SHARING.create({
        R,
        T,
        can: (area, access) => area !== "settings" || access !== "edit" || canEditPhotoSettings,
        iconAction: (kind, label, action, disabled, extraClass = "") => {
          const button = R.dom("button", { type: "button", title: label, class: `admin-row-icon ${extraClass}` });
          button.setAttribute("aria-label", label);
          const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          icon.setAttribute("aria-hidden", "true");
          icon.setAttribute("data-fixture-glyph", kind);
          button.append(icon);
          if (action) button.addEventListener("click", action);
          button.disabled = Boolean(disabled);
          return button;
        },
        photoSharing: settingsPhotoSharing, settingsHost, guestOptionsHost, reviewHost, activityHost: photoHost,
        getHouseholdName: id => id === "household-rowan" ? "Canonical Rowan household" : "",
        onQueueChange: counts => activity.update("photos", counts),
      });
      window.setFixturePhotoSettingsEditable = editable => {
        canEditPhotoSettings = editable;
        view.render({ settings: true, guestOptions: true, review: true });
      };
      window.openFixturePhotoProvider = { disk: view.openLocalSetup, drive: view.openDrive };
      window.renderFixtureReview = () => view.render({ review: true });
      window.setFixtureActivityInline = active => activity.setPhotosActive(active);
      view.render({ settings: true, guestOptions: true, review: true });
      await photoSharing.refresh();
    }, messages);

    const review = page.locator("#photoReviewHost");
    const headerActivity = page.locator("#adminActivityToggle");
    const headerCount = label => headerActivity.getByText(label, { exact: true });
    const activityPanel = page.locator("#adminActivityDetails");
    const photoActivity = page.locator(".admin-activity-photo-panel");
    const photoBatch = type => photoActivity.locator(`[data-activity-job="${type}"]`);
    async function showPhotoActivity() {
      if (!await photoActivity.isVisible()) await headerActivity.click();
      await photoActivity.waitFor();
    }
    async function openPhotoJob(name) {
      await showPhotoActivity();
      const job = photoActivity.getByRole("button", { name });
      await job.waitFor();
      if (await job.getAttribute("aria-expanded") !== "true") await job.click();
      const target = await job.getAttribute("aria-controls");
      assert(target);
      return photoActivity.locator(`[id="${target}"]`);
    }
    async function closePhotoActivity() {
      if (await activityPanel.isVisible()) await headerActivity.press("Escape");
      await activityPanel.waitFor({ state: "hidden" });
    }
    async function waitForPhotoProgress(batch, complete, total) {
      await showPhotoActivity();
      await batch.locator(`progress.admin-activity-job-progress[value="${complete}"][max="${total}"]`).waitFor();
      await batch.getByText(`${complete}/${total} photos`, { exact: true }).waitFor();
    }
    const clearCompleted = photoActivity.getByRole("button", { name: /^Clear completed(?: \([1-5]\))?$/ });
    async function clearPhotoHistory() {
      await showPhotoActivity();
      await clearCompleted.click();
    }
    const upload = review.getByRole("button", { name: "Upload photos", exact: true });
    const repair = review.getByRole("button", { name: "Repair", exact: true });
    await upload.waitFor();
    assert.equal(await headerActivity.isVisible(), false, "the header stays hidden when there is no photo work");
    reviewPhotos = [drivePhoto];
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(await headerActivity.isVisible(), false, "a pending photo without a queued action does not count as work");
    const photoRows = review.locator("[data-photo-id]");
    const rowFor = id => review.locator(`[data-photo-id="${id}"]`);
    const deleteCalls = () => calls.filter(call => call.body.action === "delete").map(call => call.body.id);
    const approveName = { name: "Approve", exact: true };
    const deleteConfirmation = page.getByRole("dialog", { name: "Delete photos", exact: true });
    async function assertReviewIcon(button, glyph = "save") {
      assert.equal(await button.locator(`svg[data-fixture-glyph="${glyph}"]`).count(), 1);
      assert.equal((await button.textContent()).trim(), "", "Review actions are icon-only");
    }
    async function assertTrashBox(button) {
      const boxed = await button.evaluate(element => {
        const style = getComputedStyle(element);
        return style.borderTopStyle === "solid" && Number.parseFloat(style.borderTopWidth) > 0 &&
          style.borderTopColor !== "rgba(0, 0, 0, 0)";
      });
      assert.equal(boxed, true, "the red trashcan uses a bordered action button");
    }
    async function deletePosition() {
      return deleteConfirmation.evaluate(dialog => {
        const bounds = dialog.getBoundingClientRect();
        const centered = Math.abs(bounds.left + bounds.width / 2 - innerWidth / 2) <= 2 &&
          Math.abs(bounds.top + bounds.height / 2 - innerHeight / 2) <= 2;
        const footer = Math.abs(bounds.bottom - innerHeight) <= 2 && bounds.width >= innerWidth - 4;
        return { modal: dialog.matches(":modal"), centered, footer };
      });
    }
    const row = rowFor(drivePhoto.id);
    const thumbnail = row.locator("img");
    assert.equal(await thumbnail.getAttribute("src"), thumbnailUrl);
    assert.equal(await thumbnail.getAttribute("alt"), "");
    await thumbnail.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector("#photoReviewHost img")?.naturalWidth === 1);
    assert.equal(await thumbnail.isVisible(), true);
    assert.equal(await row.getByText(drivePhoto.name, { exact: true }).count(), 0, "grid cards omit the filename");
    assert.equal(mediaRequests.length, 0, "the grid renders the thumbnail without loading the original");
    await row.locator('.photo-review-status[data-status="pending"]').filter({ hasText: /^Pending$/ }).waitFor();
    const gridApprove = row.locator(".photo-review-row-actions").getByRole("button", approveName);
    await assertReviewIcon(gridApprove);
    assert.equal((await gridApprove.boundingBox()).width, 44, "Approve has a phone-sized touch target");
    await assertTrashBox(row.getByRole("button", { name: "Delete", exact: true }));
    assert.equal(await upload.locator('svg[data-fixture-glyph="upload"]').count(), 1);
    assert.equal((await upload.textContent()).trim(), "", "the toolbar upload control is icon-only");
    await row.getByRole("button", { name: `Preview · ${drivePhoto.name}` }).click();
    const preview = page.getByRole("dialog", { name: "Preview", exact: true });
    await preview.getByRole("img", { name: "Preview" }).waitFor();
    assert.equal(await preview.getByText(drivePhoto.name).count(), 0);
    const zoomReview = preview.locator(".photo-viewer-review-panel");
    const zoomDetails = zoomReview.locator(".photo-viewer-review-details");
    assert.deepEqual(await zoomDetails.locator("dt").allTextContents(), ["Household", "Guest", "Date taken", "Storage", "Status"]);
    await zoomDetails.getByRole("checkbox", { name: "Google Drive", exact: true, checked: true }).waitFor();
    await zoomDetails.locator('.photo-review-status[data-status="pending"]').filter({ hasText: /^Pending$/ }).waitFor();
    await assertReviewIcon(zoomReview.locator(".photo-viewer-review-actions").getByRole("button", approveName));
    assert.equal(await preview.getByRole("link", { name: "Download" }).getAttribute("href"), mediaUrl);
    assert.equal(await preview.getByRole("link", { name: "Download" }).getAttribute("download"), drivePhoto.name);
    await page.waitForFunction(() => document.querySelector(".photo-viewer-picture img")?.naturalWidth === 1);
    assert(mediaRequests.some(request => request.method === "GET" && request.type === "image"));
    await preview.getByRole("button", { name: "Close" }).click();

    const layoutButton = name => review.getByRole("button", { name, exact: true });
    const nextToolbarButton = () => upload.evaluate(button => button.nextElementSibling?.getAttribute("aria-label"));
    assert.equal(await nextToolbarButton(), "List view", "Upload sits immediately before the layout toggle");
    await layoutButton("List view").click();
    assert.equal(await nextToolbarButton(), "Grid view");
    const pendingCell = row.locator('[data-label="Status"]');
    await pendingCell.getByText("Pending", { exact: true }).waitFor();
    assert.equal(await pendingCell.getByRole("button", approveName).count(), 0);
    await assertReviewIcon(row.locator('[data-label="Action"]').getByRole("button", approveName));
    const phonePhotoHeaders = ["Thumb", "Household", "Comments", "Status", "Action"];
    const tabletPhotoHeaders = ["Thumb", "Household", "Comments", "Date taken", "Storage", "Status", "Action"];
    const desktopPhotoHeaders = ["Thumb", "Household", "Comments", "Date taken", "Resolution", "Storage", "Status", "Action"];
    const viewMenu = review.locator(".photo-review-column-menu");
    const viewSummary = viewMenu.locator("summary");
    const photoHeaders = () => review.getByRole("columnheader").allTextContents();
    const photoColumn = (key) => viewMenu.locator(`button[data-value="${key}"]`);
    const photoPreset = (key) => viewMenu.locator(`input[name="photoReviewProfile"][value="${key}"]`);
    async function choosePhotoPreset(key) {
      await viewSummary.click();
      await photoPreset(key).check();
      if (await viewMenu.evaluate(node => node.open)) await page.keyboard.press("Escape");
    }
    assert.deepEqual(await photoHeaders(), phonePhotoHeaders);
    await viewSummary.click();
    assert.equal(await photoPreset("phone").isChecked(), true);
    const originalListThumb = await thumbnail.elementHandle();
    await photoColumn("comments").click();
    assert.equal(await photoColumn("comments").getAttribute("aria-pressed"), "false");
    const compactHeaders = ["Thumb", "Household", "Status", "Action"];
    assert.deepEqual(await photoHeaders(), compactHeaders);
    await row.locator('[data-photo-column="household"]').getByText(drivePhoto.guestName, { exact: true }).waitFor();
    assert.equal(await thumbnail.evaluate((node, original) => node === original, originalListThumb), true,
      "customizing columns keeps the mounted thumbnail");
    await page.keyboard.press("Escape");
    assert.equal(await viewSummary.evaluate(node => document.activeElement === node), true);
    await page.setViewportSize({ width: 768, height: 900 });
    await row.locator('[data-photo-column="storage"]').waitFor();
    assert.deepEqual(await photoHeaders(), tabletPhotoHeaders);
    await page.setViewportSize({ width: 1280, height: 900 });
    const resolution = row.locator('[data-photo-column="resolution"]');
    const dimensions = resolution.getByText("1,200 × 800", { exact: true });
    const fileSize = resolution.getByText("1.5 KiB", { exact: true });
    await dimensions.waitFor();
    assert((await fileSize.boundingBox()).y > (await dimensions.boundingBox()).y,
      "file size sits below the pixel dimensions in the same cell");
    assert.deepEqual(await photoHeaders(), desktopPhotoHeaders);
    await page.setViewportSize({ width: 390, height: 844 });
    await row.locator('[data-photo-column="resolution"]').waitFor({ state: "hidden" });
    assert.deepEqual(await photoHeaders(), compactHeaders,
      "returning to the phone preset restores its temporary choices");
    await viewSummary.click();
    await photoColumn("comments").click();
    assert.equal(await photoColumn("comments").getAttribute("aria-pressed"), "true");
    assert.deepEqual(await photoHeaders(), phonePhotoHeaders);
    assert.equal(await thumbnail.evaluate((node, original) => node === original, originalListThumb), true,
      "bringing Comments back keeps the mounted thumbnail");
    await page.keyboard.press("Escape");
    await choosePhotoPreset("desktop");
    assert.deepEqual(await photoHeaders(), desktopPhotoHeaders, "the Desktop preset can be selected on a phone");
    await viewSummary.click();
    await photoColumn("action").click();
    if (await viewMenu.evaluate(node => node.open)) await page.keyboard.press("Escape");
    await review.getByRole("button", { name: "Select", exact: true }).click();
    await row.getByRole("checkbox", { name: `Select · ${drivePhoto.name}` }).waitFor();
    assert.deepEqual(await photoHeaders(), [...desktopPhotoHeaders.slice(0, -1), "Select"],
      "bulk selection remains usable when Action is hidden");
    await review.getByRole("button", { name: "Done", exact: true }).click();
    await viewSummary.click();
    await photoColumn("action").click();
    await page.keyboard.press("Escape");
    await viewSummary.click();
    await photoColumn("thumb").click();
    await page.keyboard.press("Escape");
    assert.equal(await thumbnail.count(), 0);
    await row.locator('[data-photo-column="action"]').getByRole("button", { name: `Preview · ${drivePhoto.name}` }).click();
    await preview.getByRole("img", { name: "Preview" }).waitFor();
    await preview.getByRole("button", { name: "Close" }).click();
    await viewSummary.click();
    await photoColumn("thumb").click();
    await page.keyboard.press("Escape");
    await layoutButton("Grid view").click();
    assert.equal(await viewSummary.isVisible(), false, "column choices apply to the list only");

    const picker = review.locator("input[type=file]");
    const uploadRows = review.locator("[data-photo-upload]");
    const files = ["one", "two", "three", "four", "five"].map(number => `organizer-${number}.png`)
      .map(name => ({ name, mimeType: "image/png", buffer: mediaBody }));
    const completeTransfer = (name, fail = false) => page.evaluate(
      ({ name, fail }) => window.completeFixtureTransfer(name, fail), { name, fail },
    );
    async function selectPhotos(chosen) {
      const nextChooser = page.waitForEvent("filechooser");
      await upload.click();
      const chooser = await nextChooser;
      assert.equal(chooser.isMultiple(), true);
      await chooser.setFiles(chosen);
    }
    assert.equal(await uploadRows.count(), 0);
    await selectPhotos([]);
    assert.equal(calls.some(call => call.body.action === "reserve"), false, "closing the picker without files does not start an upload");
    assert.equal(await review.getByRole("button", { name: /^(Choose photos|Upload selected.*)$/ }).count(), 0);

    reviewPhotos = [drivePhoto, ...extraPhotos];
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await rowFor("synthetic-arch").waitFor();
    const photosBox = review.locator(".photo-review-browser-card");
    const selectButton = photosBox.getByRole("button", { name: "Select", exact: true });
    await selectButton.waitFor();
    await assertReviewIcon(selectButton, "select");
    await assertReviewIcon(repair, "repair");
    assert.equal(await selectButton.getAttribute("title"), "Select");
    assert.equal(await selectButton.getAttribute("aria-pressed"), "false");
    assert.equal(await repair.getAttribute("title"), "Repair");
    const searchButton = photosBox.getByRole("button", { name: "Search", exact: true });
    const search = photosBox.locator("#adminPhotoSearch");
    const withinViewport = locator => locator.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.width > 0 && bounds.left >= 0 && bounds.right <= window.innerWidth;
    });
    await searchButton.click();
    assert.equal(await search.evaluate(input => input === document.activeElement), true);
    assert.equal(await withinViewport(search), true, "expanded search fits the mobile viewport");
    await search.fill("Iris Rowan");
    assert.deepEqual(await photoRows.evaluateAll(rows => rows.map(photo => photo.dataset.photoId)), [drivePhoto.id]);
    await search.fill("Rowan household");
    assert.equal(await photoRows.count(), 2);
    await search.fill("Arch.png");
    await rowFor("synthetic-arch").waitFor();
    assert.equal(await photoRows.count(), 1);
    await search.press("Escape");
    assert.equal(await searchButton.getAttribute("aria-expanded"), "false");
    assert.equal(await photoRows.count(), 4);
    const arch = rowFor("synthetic-arch");
    const approveArch = arch.getByRole("button", { name: "Approve", exact: true });
    await arch.getByRole("button", { name: "Preview · Arch.png" }).click();
    await preview.getByRole("button", { name: "Approve", exact: true }).click();
    await zoomDetails.getByText("Approving…", { exact: true }).waitFor();
    assert.equal(await preview.getByRole("button", { name: "Delete", exact: true }).isDisabled(), true);
    await preview.getByRole("button", { name: "Close" }).click();
    await photosBox.getByText("Approving…", { exact: true }).waitFor();
    assert.equal(await row.getByRole("button", approveName).isEnabled(), true, "other photos stay actionable");
    await searchButton.click();
    await search.fill("Iris Rowan");
    firstApproval.resolve();
    await headerCount("1 needs retry").waitFor();
    assert.equal(await search.evaluate(input => input === document.activeElement), true, "settling work preserves search focus");
    await search.press("Escape");
    renewMediaLinks = true;
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    const unchangedThumbnail = row.locator("img");
    await unchangedThumbnail.scrollIntoViewIfNeeded();
    const beforeThumb = await unchangedThumbnail.elementHandle();
    await page.waitForFunction(image => image.naturalWidth > 0, beforeThumb);
    await arch.getByRole("button", { name: "Preview · Arch.png" }).click();
    const zoomImage = preview.locator(".photo-viewer-picture img");
    const beforeZoom = await zoomImage.elementHandle();
    await page.waitForFunction(image => image.naturalWidth > 0, beforeZoom);
    const zoomDownload = preview.getByRole("link", { name: "Download" });
    const previousDownload = await zoomDownload.getAttribute("href");
    const priorMediaRequests = renewedMediaRequests.length;
    await preview.getByRole("button", { name: "Retry photo update", exact: true }).click();
    await zoomDetails.locator('.photo-review-status[data-status="approved"]').filter({ hasText: /^Approved$/ }).waitFor();
    await preview.getByRole("button", { name: "Hide from album" }).waitFor();
    assert.equal(await preview.getByRole("button", { name: "Approve", exact: true }).count(), 0);
    assert.notEqual(await zoomDownload.getAttribute("href"), previousDownload, "the download link uses the latest signature");
    assert.equal(await unchangedThumbnail.evaluate((image, previous) => image === previous && image.naturalWidth > 0, beforeThumb), true,
      "approving another photo keeps the displayed thumbnail node and its pixels");
    assert.equal(await zoomImage.evaluate((image, previous) => image === previous && image.naturalWidth > 0, beforeZoom), true,
      "moderating the open photo keeps its full-size image in the viewer");
    assert.equal(renewedMediaRequests.length, priorMediaRequests, "rotating admin signatures do not reload unchanged images");
    await preview.getByRole("button", { name: "Close" }).click();
    renewMediaLinks = false;
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await arch.getByText("Approved", { exact: true }).waitFor();
    assert.equal(await approveArch.count(), 0, "a successful approval replaces the action with the Approved status");
    const deleteArch = arch.getByRole("button", { name: "Delete", exact: true });
    assert.equal(await deleteArch.locator("svg").count(), 1);
    assert.equal((await deleteArch.textContent()).trim(), "", "per-photo Delete is an icon-only action");
    async function chooseViewOption(menuName, label) {
      const menu = photosBox.locator(`details.photo-review-${menuName}-menu`);
      const option = menu.getByRole("radio", { name: label, exact: true });
      await menu.locator("summary").click();
      assert.equal(await withinViewport(menu.locator(".template-choice-menu")), true, `${menuName} menu fits the mobile viewport`);
      if (await option.isChecked()) {
        await menu.locator("summary").click();
      } else await menu.locator(".template-choice-menu").getByText(label, { exact: true }).click();
    }
    const visibleIds = () => photoRows.evaluateAll(rows => rows.map(photo => photo.dataset.photoId));
    await chooseViewOption("group", "None");
    await chooseViewOption("sort", "None");
    const orderGrip = id => rowFor(id).locator("[data-photo-order-grip]");
    const initialOrder = await visibleIds();
    assert.equal(initialOrder.length, 4);
    const [firstInOrder, secondInOrder, ...restOfOrder] = initialOrder;
    await orderGrip(firstInOrder).press("ArrowDown");
    await page.waitForFunction(first => document.querySelector("#photoReviewHost [data-photo-id]")?.dataset.photoId === first, secondInOrder);
    const reordered = [secondInOrder, firstInOrder, ...restOfOrder];
    assert.deepEqual(await visibleIds(), reordered);
    assert.deepEqual(calls.filter(call => call.body.action === "move-photo").at(-1).body,
      { action: "move-photo", id: firstInOrder, targetId: secondInOrder, after: true });
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.deepEqual(await visibleIds(), reordered, "a refresh retains the saved manual sequence");
    await layoutButton("List view").click();
    await orderGrip(firstInOrder).click();
    const reorderDialog = page.getByRole("dialog", { name: "Reorder photo", exact: true });
    await reorderDialog.getByRole("button", { name: "Move up", exact: true }).click();
    await page.waitForFunction(first => document.querySelector("#photoReviewHost [data-photo-id]")?.dataset.photoId === first, firstInOrder);
    assert.deepEqual(await visibleIds(), initialOrder, "the list's tap-friendly move button restores the order");
    await layoutButton("Grid view").click();
    const dropTarget = rowFor(secondInOrder);
    const dropBounds = await dropTarget.boundingBox();
    await orderGrip(firstInOrder).dragTo(dropTarget, {
      targetPosition: { x: dropBounds.width - 4, y: dropBounds.height / 2 },
    });
    await page.waitForFunction(first => document.querySelector("#photoReviewHost [data-photo-id]")?.dataset.photoId === first, secondInOrder);
    assert.deepEqual(await visibleIds(), reordered, "dragging the grip moves a card after the drop target");
    await chooseViewOption("sort", "Date taken · oldest first");
    assert.deepEqual(await visibleIds(), ["synthetic-flowers", drivePhoto.id, "synthetic-garden", "synthetic-arch"],
      "an unknown capture date stays last when sorting oldest first");
    await chooseViewOption("sort", "None");
    assert.deepEqual(await visibleIds(), reordered, "sorting does not overwrite the saved manual order");
    await chooseViewOption("sort", "Date taken · newest first");
    assert.deepEqual(await visibleIds(), ["synthetic-garden", drivePhoto.id, "synthetic-flowers", "synthetic-arch"]);
    assert.equal(await orderGrip(firstInOrder).count(), 0);
    const firstPhoto = rowFor("synthetic-garden");
    await firstPhoto.getByRole("button", { name: "Preview · Garden.png" }).click();
    await preview.getByText(/Ellis Rowan/).waitFor();
    await page.keyboard.press("ArrowRight");
    await preview.getByText(/Iris Rowan/).waitFor();
    await page.keyboard.press("ArrowLeft");
    await preview.getByText(/Ellis Rowan/).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });

    await chooseViewOption("group", "Household");
    const rowanGroup = review.locator('[data-photo-group="household-rowan"]');
    assert.equal(await rowanGroup.locator("[data-photo-id]").count(), 2);
    await selectButton.click();
    const doneButton = photosBox.getByRole("button", { name: "Done", exact: true });
    await assertReviewIcon(doneButton, "select");
    assert.equal(await doneButton.getAttribute("title"), "Done");
    assert.equal(await doneButton.getAttribute("aria-pressed"), "true");
    const selection = photosBox.locator(".photo-sharing-bulk-bar");
    const selectAll = selection.getByRole("checkbox", { name: "Select all", exact: true });
    const clearPhotos = selection.getByRole("button", { name: "Clear selection", exact: true });
    const selectionOrder = await selection.locator('button, input[type="checkbox"]').evaluateAll(controls =>
      controls.map(control => control.getAttribute("aria-label") || control.textContent.trim()));
    assert.deepEqual(selectionOrder, ["Approve", "Hide from album", "Unhide", "Albums…", "Move…", "Delete…", "Clear selection", "Select all"]);
    assert.equal(await selection.getByText("Select all", { exact: true }).isVisible(), false,
      "the select-all checkbox has an accessible name without visible text");
    const selectionViewport = page.viewportSize();
    for (const width of [320, 1280]) {
      await page.setViewportSize({ ...selectionViewport, width });
      assert.equal(await withinViewport(selection), true, `the selection toolbar fits at ${width}px`);
      assert.equal(await withinViewport(repair), true, `Repair fits in the photo toolbar at ${width}px`);
      assert.equal(await selection.evaluate(toolbar => {
        const checkbox = toolbar.querySelector('input[type="checkbox"]');
        const target = (checkbox.closest("label") || checkbox).getBoundingClientRect();
        const clear = toolbar.querySelector(".photo-storage-clear").getBoundingClientRect();
        const toolbarStyle = getComputedStyle(toolbar);
        const inset = parseFloat(toolbarStyle.paddingRight) + parseFloat(toolbarStyle.borderRightWidth);
        return clear.right <= target.left && clear.top < target.bottom && clear.bottom > target.top &&
          Math.abs(toolbar.getBoundingClientRect().right - inset - target.right) < 2;
      }), true, `Clear sits directly left of the right-aligned checkbox at ${width}px`);
    }
    await page.setViewportSize(selectionViewport);
    await selectAll.press("Space");
    assert.equal(await selectAll.isChecked(), true);
    assert.equal(await review.locator("[data-photo-id] input:checked").count(), 4);
    await clearPhotos.press("Enter");
    assert.equal(await review.locator("[data-photo-id] input:checked").count(), 0);
    assert.equal(await selectAll.evaluate(input => input === document.activeElement), true, "Clear returns focus to Select all");
    await rowanGroup.getByRole("checkbox", { name: "Select all photos in Rowan household" }).check();
    assert.equal(await rowanGroup.locator("[data-photo-id] input:checked").count(), 2);
    assert.equal(await selectAll.evaluate(input => input.indeterminate), true);
    const layoutToggle = photosBox.getByRole("button", { name: "List view", exact: true });
    assert.equal(await layoutToggle.locator("svg").count(), 1);
    assert.equal((await layoutToggle.textContent()).trim(), "", "the view switch is an icon-only toggle");
    assert.equal(await photosBox.getByRole("button", { name: "Grid view", exact: true }).count(), 0);
    await layoutToggle.click();
    await photosBox.getByRole("button", { name: "Grid view", exact: true }).waitFor();
    assert.equal(await layoutToggle.count(), 0, "one switch renames itself for the other layout");
    assert.deepEqual(await rowanGroup.getByRole("columnheader").allTextContents(),
      ["Thumb", "Guest", ...desktopPhotoHeaders.slice(2, -1), "Select"]);
    await rowanGroup.getByRole("heading", { name: "Rowan household", exact: true }).waitFor();
    assert.equal(await rowFor("synthetic-arch").locator('[data-photo-column="resolution"]').textContent(), "—",
      "a single placeholder covers missing dimensions and file size");
    const thumb = rowFor(drivePhoto.id).getByRole("cell").first()
      .getByRole("button", { name: `Preview · ${drivePhoto.name}` });
    assert.equal(await thumb.getAttribute("title"), "Preview");
    assert.equal(await rowFor(drivePhoto.id).getByText(drivePhoto.name).count(), 0,
      "list rows omit the filename");
    assert.equal(await rowanGroup.locator(".photo-review-list-scroll").evaluate(scroll =>
      scroll.scrollWidth > scroll.clientWidth && document.documentElement.scrollWidth === window.innerWidth), true,
      "the mobile list scrolls within its panel");
    await thumb.click();
    await preview.waitFor();
    assert.equal(await withinViewport(preview), true, "the list opens a centered photo preview on mobile");
    await preview.getByRole("button", { name: "Close" }).click();
    for (const [photo, status] of [[drivePhoto, "Pending"], [extraPhotos[1], "Approved"]]) {
      const groupedRow = rowFor(photo.id);
      await groupedRow.getByRole("cell", { name: photo.guestName, exact: true }).waitFor();
      assert.equal(await groupedRow.getByText(photo.householdName, { exact: true }).count(), 0,
        "the household name appears once in the group heading");
      await groupedRow.getByText(status, { exact: true }).waitFor();
    }
    async function markedStorage(id) {
      const storage = rowFor(id).locator(".photo-review-storage");
      const indicators = storage.getByRole("checkbox");
      assert.equal(await indicators.count(), 3);
      const names = ["Direct Disk", "Supabase", "Google Drive"];
      const result = [];
      for (const name of names) {
        const indicator = storage.getByRole("checkbox", { name, exact: true });
        assert.equal(await indicator.getAttribute("aria-disabled"), "true");
        if (await indicator.getAttribute("aria-checked") === "true") result.push(name);
      }
      return result;
    }
    assert.deepEqual(await markedStorage(drivePhoto.id), ["Google Drive"]);
    assert.deepEqual(await markedStorage("synthetic-garden"), ["Supabase"]);
    assert.deepEqual(await markedStorage("synthetic-flowers"), ["Supabase", "Google Drive"]);
    assert.deepEqual(await markedStorage("synthetic-arch"), ["Direct Disk"]);
    await chooseViewOption("group", "Status");
    assert.equal(await review.locator("[data-photo-group]").count(), 2);
    assert.equal(await review.locator('[data-photo-column="status"]').count(), 0,
      "the group heading replaces the status column, including in selection mode");
    await row.getByText(drivePhoto.householdName, { exact: true }).waitFor();
    assert.equal(await review.locator("[data-photo-id] input:checked").count(), 2,
      "changing layout and group retains the selected photos");
    await searchButton.click();
    await search.fill("Iris Rowan");
    assert.equal(await review.locator("[data-photo-id] input:checked").count(), 1);
    await search.press("Escape");
    const selectGarden = rowFor("synthetic-garden").getByRole("checkbox", { name: "Select · Garden.png" });
    assert.equal(await selectGarden.isChecked(), false,
      "clearing search does not restore a hidden selection");
    await selectGarden.check();
    await selection.getByRole("button", { name: "Approve", exact: true }).click();
    await page.waitForFunction(() => {
      const photos = document.querySelectorAll('[data-photo-id="synthetic-drive-photo"], [data-photo-id="synthetic-garden"]');
      return photos.length === 2 && [...photos].every(photo => photo.closest('[data-photo-group="approved"]'));
    });
    assert.deepEqual(calls.filter(call => call.body.action === "approve").map(call => call.body.id).sort(),
      [drivePhoto.id, "synthetic-garden", "synthetic-arch", "synthetic-arch"].sort());

    if (await review.getByRole("button", { name: "Select", exact: true }).count())
      await review.getByRole("button", { name: "Select", exact: true }).click();
    if (await review.getByRole("button", { name: "Clear selection" }).isEnabled())
      await review.getByRole("button", { name: "Clear selection" }).click();
    const selectedForDelete = rowFor("synthetic-arch").getByRole("checkbox", { name: "Select · Arch.png" });
    await selectedForDelete.check();
    const deleteSelected = selection.getByRole("button", { name: "Delete…", exact: true });
    assert.equal(await deleteSelected.getAttribute("aria-haspopup"), "dialog");
    await deleteSelected.click();
    const cancelDelete = deleteConfirmation.getByRole("button", { name: "Cancel", exact: true });
    const confirmDelete = deleteConfirmation.getByRole("button", { name: "Delete", exact: true });
    await cancelDelete.waitFor();
    assert.equal(await deleteConfirmation.getByRole("radio", { name: /^Delete photos Permanently deletes/ }).isChecked(), true);
    await deleteConfirmation.getByText(messages.photo_sharing_storage_delete_all_description, { exact: true }).waitFor();
    await deleteConfirmation.getByRole("radio", { name: /^Remove a storage copy/ }).check();
    assert.equal(await deleteConfirmation.getByRole("radio", { name: /^Supabase/ }).isDisabled(), true);
    assert.equal(await deleteConfirmation.getByRole("radio", { name: /^Google Drive/ }).isDisabled(), true);
    assert.deepEqual(await deletePosition(), { modal: true, centered: false, footer: true });
    await cancelDelete.click();
    assert.equal(calls.some(call => call.body.action === "delete" || call.body.action === "remove-copy"), false);
    await deleteSelected.click();
    await confirmDelete.click();
    await headerCount("1 working").waitFor();
    const deleteBatch = photoBatch("delete");
    await waitForPhotoProgress(deleteBatch, 0, 1);
    const deletionJob = await openPhotoJob(/^Deleting photos/);
    await deletionJob.getByText("Deleting", { exact: true }).waitFor();
    const activityNode = await photoActivity.elementHandle();
    await page.evaluate(() => window.setFixtureActivityInline(true));
    await review.locator(".admin-activity-photo-panel").waitFor();
    await headerActivity.waitFor({ state: "hidden" });
    await deletionJob.getByText("Deleting", { exact: true }).waitFor();
    await page.evaluate(() => window.setFixtureActivityInline(false));
    await headerCount("1 working").waitFor();
    await showPhotoActivity();
    assert.equal(await activityPanel.locator(".admin-activity-photo-panel").evaluate(
      (panel, original) => panel === original, activityNode), true, "the same activity moves between Photos and the header");
    await deletionJob.getByText("Deleting", { exact: true }).waitFor();
    // Control the countdown across deletion, retry and the next upload, even on slow browsers.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    firstDelete.resolve();
    await rowFor("synthetic-arch").waitFor({ state: "detached" });
    await waitForPhotoProgress(deleteBatch, 1, 1);
    await closePhotoActivity();
    await headerCount("All caught up").waitFor();
    assert.equal(await review.getByText("Photos deleted (1).", { exact: true }).count(), 0,
      "compact activity replaces the separate deletion notice");
    assert.deepEqual(deleteCalls(), ["synthetic-arch"]);
    await doneButton.click();
    assert.equal(await selectButton.getAttribute("aria-pressed"), "false");
    const approvedGroup = photosBox.locator('[data-photo-group="approved"]');
    await approvedGroup.getByRole("heading", { name: "Approved", exact: true }).waitFor();
    assert.deepEqual(await approvedGroup.getByRole("columnheader").allTextContents(),
      desktopPhotoHeaders.filter(label => label !== "Status"));
    const approvedPhoto = rowFor("synthetic-flowers");
    const hide = approvedPhoto.getByRole("button", { name: "Hide from album", exact: true });
    const trash = approvedPhoto.getByRole("button", { name: "Delete", exact: true });
    for (const control of [hide, trash]) {
      assert.equal(await control.locator("svg").evaluate(icon => icon.getBoundingClientRect().width), 16,
        "the photo glyph uses the invitation icon size");
      assert.equal((await control.boundingBox()).width, 44, "photo icons retain a phone-sized touch target");
    }
    await page.setViewportSize({ width: 1280, height: 920 });
    await page.waitForFunction(id => {
      const controls = [...document.querySelectorAll(`[data-photo-id="${id}"] [data-photo-column="action"] button`)];
      return controls.length === 3 && controls.every(button => {
        const width = button.getBoundingClientRect().width;
        return width > 0 && width <= 32;
      });
    }, "synthetic-flowers");
    await trash.click();
    await cancelDelete.waitFor();
    assert.deepEqual(await deletePosition(), { modal: true, centered: true, footer: false });
    await cancelDelete.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Escape");
    await deleteConfirmation.waitFor({ state: "hidden" });
    await trash.and(page.locator(":focus")).waitFor();
    assert.equal(deleteCalls().includes("synthetic-flowers"), false);

    const openFlowers = approvedPhoto.getByRole("button", { name: "Preview · Flowers.png" });
    const previewTrash = preview.locator('[data-photo-review-action="delete"]');
    await openFlowers.click();
    await previewTrash.click();
    await cancelDelete.waitFor();
    assert.deepEqual(await deletePosition(), { modal: true, centered: true, footer: false });
    await page.keyboard.press("Escape");
    await deleteConfirmation.waitFor({ state: "hidden" });
    assert.equal(await preview.isVisible(), true, "the desktop confirmation leaves the viewer open on Escape");
    await previewTrash.and(page.locator(":focus")).waitFor();
    assert.equal(deleteCalls().includes("synthetic-flowers"), false);
    await preview.getByRole("button", { name: "Close" }).click();

    await page.setViewportSize({ width: 390, height: 844 });
    await approvedPhoto.locator('[data-photo-column="resolution"]').waitFor({ state: "hidden" });
    await assertTrashBox(trash);
    await choosePhotoPreset("desktop");
    await openFlowers.click();
    await preview.getByRole("button", { name: "Hide from album", exact: true }).click();
    const hiddenGroup = photosBox.locator('[data-photo-group="hidden"]');
    await preview.getByRole("button", { name: "Unhide", exact: true }).waitFor();
    await hiddenGroup.locator('[data-photo-id="synthetic-flowers"]').waitFor();
    assert.equal(await hiddenGroup.locator("h3").textContent(), "Hidden from album");
    await preview.getByRole("button", { name: "Unhide", exact: true }).click();
    await preview.getByRole("button", { name: "Hide from album", exact: true }).waitFor();
    await approvedGroup.locator('[data-photo-id="synthetic-flowers"]').waitFor();
    assert.deepEqual(calls.filter(call => ["hide", "unhide"].includes(call.body.action)).map(call => call.body), [
      { action: "hide", id: "synthetic-flowers" }, { action: "unhide", id: "synthetic-flowers" },
    ]);
    await assertTrashBox(previewTrash);
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await assertTrashBox(previewTrash);
    assert.equal(await previewTrash.evaluate(button => getComputedStyle(button).color), "rgb(255, 155, 148)");
    await page.evaluate(() => { delete document.documentElement.dataset.theme; });
    await previewTrash.click();
    await cancelDelete.waitFor();
    assert.deepEqual(await deletePosition(), { modal: true, centered: false, footer: true });
    await page.keyboard.press("Escape");
    await deleteConfirmation.waitFor({ state: "hidden" });
    assert.equal(await preview.isVisible(), true, "Escape cancels only the delete confirmation");
    await previewTrash.and(page.locator(":focus")).waitFor();
    assert.equal(deleteCalls().includes("synthetic-flowers"), false);
    await previewTrash.click();
    await confirmDelete.click();
    const pendingGroup = photosBox.locator('[data-photo-group="delete-pending"]');
    await pendingGroup.getByRole("heading", { name: "Deletion pending", exact: true }).waitFor();
    await pendingGroup.locator('[data-photo-id="synthetic-flowers"]').waitFor();
    await preview.getByText(/Iris Rowan|Ellis Rowan/).waitFor();
    assert.deepEqual(deleteCalls(), ["synthetic-arch", "synthetic-flowers"]);
    await preview.getByRole("button", { name: "Close" }).click();
    assert.equal(await photosBox.getByRole("button", { name: "Photo Trash", exact: true }).count(), 0);
    const retryDelete = approvedPhoto.getByRole("button", { name: "Retry deletion", exact: true });
    assert.equal(await approvedPhoto.getByRole("button").count(), 1, "deletion is the sole pending action in the list");
    await assertTrashBox(retryDelete);
    assert.equal(await approvedPhoto.locator("img").getAttribute("src"), thumbnailUrl);
    await photosBox.getByRole("button", { name: "Grid view", exact: true }).click();
    await approvedPhoto.getByText("Deletion pending", { exact: true }).waitFor();
    assert.equal(await approvedPhoto.getByRole("button").count(), 1, "deletion is the sole pending action in the grid");
    await review.getByRole("button", { name: "Select", exact: true }).click();
    await approvedPhoto.getByRole("checkbox").check();
    for (const name of ["Approve", "Hide from album", "Unhide", "Move…"])
      assert.equal(await selection.getByRole("button", { name, exact: true }).isDisabled(), true);
    await review.getByRole("button", { name: "Done", exact: true }).click();
    await retryDelete.click();
    assert.equal(await deleteConfirmation.getByRole("radio", { name: /^Remove a storage copy/ }).isDisabled(), true);
    await cancelDelete.click();
    const deletionRetry = await openPhotoJob(/^Deleting photos.*needs retry/);
    await deletionRetry.getByText("Deletion pending", { exact: true }).waitFor();
    await deletionRetry.getByText("Photo deletion still needs to finish.", { exact: true }).waitFor();
    await page.clock.runFor(6000);
    assert.equal(await clearCompleted.textContent(), "Clear completed", "a failed deletion suppresses automatic clearing");
    assert.equal(await deleteBatch.count(), 2, "both completed and retryable activity stay available");
    await clearPhotoHistory();
    assert.equal(await deleteBatch.count(), 1, "clearing completed keeps the failed deletion");
    assert.equal(await clearCompleted.isVisible(), false);
    await page.evaluate(() => {
      window.setFixtureActivityInline(true);
      window.renderFixtureReview();
    });
    await review.locator(".admin-activity-photo-panel").waitFor();
    await waitForPhotoProgress(deleteBatch, 0, 1);
    assert.equal(await deleteBatch.count(), 1, "changing tabs and refreshing does not restore a cleared job");
    await deletionRetry.getByRole("button", { name: /^Retry deletion/ }).click();
    await approvedPhoto.waitFor({ state: "detached" });
    await waitForPhotoProgress(deleteBatch, 1, 1);
    await deletionRetry.getByText("Deleted", { exact: true }).waitFor();
    await clearCompleted.waitFor();
    assert.equal(await clearCompleted.textContent(), "Clear completed (5)", "a successful retry starts a fresh countdown");
    await page.evaluate(() => window.setFixtureActivityInline(false));
    await closePhotoActivity();
    assert.deepEqual(deleteCalls(), ["synthetic-arch", "synthetic-flowers", "synthetic-flowers"]);
    await layoutToggle.waitFor();
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.setUploadConcurrency(3, "supabase"));
    await selectPhotos(files);
    await layoutButton("Grid view").waitFor();
    const firstUpload = uploadRows.first();
    const uploadStage = label => uploadRows.getByText(label, { exact: true });
    const uploading = index => uploadStage(`Uploading photo ${index + 1} of 5…`);
    const reserveCalls = () => calls.filter(call => call.body.action === "reserve").map(call => call.body.name);
    const finishCalls = () => calls.filter(call => call.body.action === "finish").map(call => call.body.id);
    await uploadStage("Preparing photo 1 of 5…").waitFor();
    await uploading(1).waitFor();
    await uploading(2).waitFor();
    await uploadStage("Photo 4 of 5 queued").waitFor();
    await uploadStage("Photo 5 of 5 queued").waitFor();
    assert.deepEqual(reserveCalls().sort(), files.slice(0, 3).map(file => file.name).sort());
    await headerCount("5 working").waitFor();
    const uploadBatch = photoBatch("upload");
    await waitForPhotoProgress(uploadBatch, 0, 5);
    await page.clock.runFor(6000);
    assert.equal(await clearCompleted.textContent(), "Clear completed", "starting more work cancels the countdown");
    await clearPhotoHistory();
    assert.equal(await deleteBatch.count(), 0);
    await waitForPhotoProgress(uploadBatch, 0, 5);
    await closePhotoActivity();
    assert.equal(await uploadRows.count(), 5, "every selected file has its own upload row");
    assert.equal(await firstUpload.evaluate(item => item.classList.contains("photo-review-upload-row")), true,
      "uploads use rows in List view");
    assert.equal(await firstUpload.getByRole("checkbox", { name: /Select/ }).count(), 0,
      "an unfinished upload cannot be selected for moderation");
    const existingUploadThumbnail = rowFor(drivePhoto.id).locator("img");
    const existingImage = await existingUploadThumbnail.elementHandle();
    const provisionalImage = await firstUpload.locator("img").elementHandle();
    await page.evaluate(({ existing, provisional }) => {
      window.fixtureThumbnailDetachments = { existing: 0, provisional: 0 };
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const removed of record.removedNodes) {
            if (removed.contains(existing)) window.fixtureThumbnailDetachments.existing++;
            if (removed.contains(provisional)) window.fixtureThumbnailDetachments.provisional++;
          }
        }
      });
      observer.observe(existing.closest(".photo-review-results"), { childList: true, subtree: true });
    }, { existing: existingImage, provisional: provisionalImage });
    await review.evaluate(host => { host.hidden = true; });
    await headerCount("5 working").waitFor();
    const uploadJob = await openPhotoJob(/^Uploading photos/);
    await uploadJob.getByText("Preparing", { exact: true }).waitFor();
    await uploadJob.getByRole("progressbar").first().waitFor();
    assert.equal(await withinViewport(activityPanel), true, "expanded photo activity fits the mobile viewport");
    await activityPanel.getByRole("button", { name: /Photos.*5 working/, exact: false }).first().click();
    await review.waitFor();
    firstReservation.resolve();
    await uploading(0).waitFor();
    const organizerProgress = firstUpload.getByRole("progressbar");
    await organizerProgress.waitFor();
    assert.equal(await organizerProgress.getAttribute("value"), null, "a transfer waits for a measurable byte event");
    await page.evaluate(({ names, loaded }) => {
      for (const name of names) window.advanceFixtureTransfer(name, loaded);
    }, { names: files.slice(0, 2).map(file => file.name), loaded: partialBytes });
    await firstUpload.getByText(`${partialPercent}%`, { exact: true }).waitFor();
    assert.equal(await firstUpload.locator(".photo-review-upload-bytes").textContent(), partialReadout);
    assert.equal(await organizerProgress.evaluate(bar => bar.value), partialPercent);
    const measuredJob = await openPhotoJob(/^Uploading photos/);
    await measuredJob.getByText(partialReadout, { exact: true }).first().waitFor();
    assert.equal(await measuredJob.getByText(`${partialPercent}%`, { exact: true }).count(), 2);
    await page.evaluate(() => window.setFixtureActivityInline(false));
    await closePhotoActivity();
    await page.evaluate(() => window.renderFixtureReview());
    assert.equal(await organizerProgress.isVisible(), true, "the per-photo progress bar survives a review rerender");
    const activeTransfers = () => page.evaluate(() => window.pendingFixtureTransfers.size);
    assert.equal(await activeTransfers(), 3, "three transfers are active before a worker is freed");
    assert.equal(await upload.isDisabled(), true);
    await picker.setInputFiles(files[0]);
    assert.equal(reserveCalls().length, 3, "a second selection cannot start another batch");
    assert.equal(finishCalls().length, 0);

    await completeTransfer(files[1].name, true);
    await uploading(3).waitFor();
    assert.equal(await activeTransfers(), 3, "the worker that reported a failure continues with the next queued photo");
    await completeTransfer(files[3].name);
    await uploadStage("Photo 4 of 5 uploaded").waitFor();
    await uploading(4).waitFor();
    await waitForPhotoProgress(uploadBatch, 1, 5);
    await closePhotoActivity();
    await completeTransfer(files[4].name, true);
    await completeTransfer(files[2].name);
    await completeTransfer(files[0].name);
    await uploadStage("Verifying photo 1 of 5…").waitFor();
    assert.equal(await firstUpload.locator(".photo-review-upload-bytes").textContent(),
      `${mediaBody.length} / ${mediaBody.length} B`);
    assert.equal(await organizerProgress.evaluate(bar => bar.value), 100);
    assert.equal(await firstUpload.getByText("100%", { exact: true }).count(), 0, "full bytes are still verifying");
    assert.equal(await firstUpload.locator("img").evaluate((image, original) => image === original, provisionalImage), true,
      "upload phase changes keep the same local thumbnail");
    assert.deepEqual(await page.evaluate(() => window.fixtureThumbnailDetachments), { existing: 0, provisional: 0 },
      "progress updates keep both local and existing thumbnails attached");
    firstVerification.resolve();

    const retryFor = index => uploadRows.filter({ hasText: `Photo ${index + 1} of 5 failed` })
      .getByRole("button", { name: /^Retry upload/ });
    const retry = retryFor(1);
    await headerCount("2 needs retry").waitFor();
    for (const index of [0, 2, 3]) await rowFor(files[index].name).waitFor();
    assert.equal(await existingUploadThumbnail.evaluate((image, original) => image === original, existingImage), true,
      "upload confirmation keeps the same existing thumbnail");
    assert.equal(await page.evaluate(() => window.fixtureThumbnailDetachments.existing), 0,
      "adding verified photos keeps existing thumbnails attached");
    await retry.click();
    await uploading(1).waitFor();
    const retryProgress = uploadRows.filter({ hasText: "Uploading photo 2 of 5…" }).getByRole("progressbar");
    assert.equal(await retryProgress.getAttribute("value"), null, "retry clears prior bytes");
    await uploadStage("Photo 5 of 5 failed").waitFor();
    assert.equal(await activeTransfers(), 1, "retry starts only the selected failed transfer");
    await completeTransfer(files[1].name);
    await rowFor(files[1].name).waitFor();
    await headerCount("1 needs retry").waitFor();
    await retryFor(4).click();
    await uploading(4).waitFor();
    await completeTransfer(files[4].name);
    await rowFor(files[4].name).waitFor();
    await uploadRows.first().waitFor({ state: "detached" });
    await waitForPhotoProgress(uploadBatch, 5, 5);
    await clearCompleted.waitFor();
    assert.equal(await clearCompleted.textContent(), "Clear completed (5)");
    await page.clock.runFor(1000);
    assert.equal(await clearCompleted.textContent(), "Clear completed (4)");
    await page.evaluate(() => window.setFixtureActivityInline(true));
    await upload.focus();
    await page.clock.runFor(3999);
    assert.equal(await clearCompleted.textContent(), "Clear completed (1)", "switching to Photos preserves the deadline");
    await page.clock.runFor(1);
    assert.equal(await photoActivity.isVisible(), false, "completed activity disappears at five seconds");
    assert.equal(await upload.evaluate(button => document.activeElement === button), true, "automatic clearing preserves focus");
    await page.evaluate(() => window.setFixtureActivityInline(false));
    assert.equal(await headerActivity.isVisible(), false, "cleared uploads do not return in the header");
    await page.clock.resume();
    await upload.and(page.locator(":enabled")).waitFor();
    assert.equal(await retry.isVisible(), false);
    const originalNames = files.map(file => file.name).sort();
    const attempts = [...originalNames, files[1].name, files[4].name].sort();
    const organizerTransfers = await page.evaluate(() => window.fixtureTransfers);
    assert.deepEqual(organizerTransfers.sort(), attempts, "only failed photos are transferred again");
    assert.deepEqual(reserveCalls().sort(), originalNames, "retry uses the same reservations");
    assert.deepEqual(finishCalls().sort(), originalNames, "each photo is finalized exactly once");

    const garden = rowFor("synthetic-garden");
    reviewPhotos = reviewPhotos.map(photo => photo.id === "synthetic-garden" ? { ...photo, thumbnailUrl: null } : photo);
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    const thumbnailJob = garden.locator('[data-thumbnail-phase="building"]');
    await thumbnailJob.filter({ hasText: /^Building thumbnail…$/ }).waitFor();
    await headerCount("1 working").waitFor();
    assert.equal(await garden.locator("img").getAttribute("src"), mediaUrl,
      "older photos fall back to the original while the automatic thumbnail is built");
    assert.equal(await review.getByRole("button", { name: "Build missing thumbnails", exact: true }).count(), 0);
    await page.evaluate(() => window.renderFixtureReview());
    assert.equal(await thumbnailJob.isVisible(), true);
    const concurrentUpload = "organizer-during-build.png";
    await selectPhotos([{ ...files[0], name: concurrentUpload }]);
    await uploadRows.getByText("Uploading photo 1 of 1…", { exact: true }).waitFor();
    await headerCount("2 working").waitFor();
    await completeTransfer(concurrentUpload);
    await upload.and(page.locator(":enabled")).waitFor();
    await uploadRows.getByText("Photo 1 of 1 uploaded", { exact: true }).waitFor();
    assert.equal(await rowFor(concurrentUpload).count(), 0, "the other write is holding the server refresh");
    await headerCount("1 working").waitFor();
    firstBuild.resolve();
    await rowFor(concurrentUpload).waitFor();
    await uploadRows.first().waitFor({ state: "detached" });
    await thumbnailJob.waitFor({ state: "detached" });
    await headerCount("1 needs retry").waitFor();
    await garden.locator('[data-thumbnail-phase="failed"]').waitFor();
    await page.evaluate(() => window.renderFixtureReview());
    assert.deepEqual(calls.filter(call => call.body.action === "thumbnail-build").map(call => call.body.id),
      ["synthetic-garden"], "refresh schedules a missing thumbnail once without clicking");
    await garden.getByRole("button", { name: /^Retry thumbnail/ }).waitFor();
    const repairDialog = page.getByRole("dialog", { name: "Repair", exact: true });
    await repair.click();
    await repairDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(calls.filter(call => call.body.action === "recover-upload").length, 0, "cancel leaves uploads untouched");
    await repair.click();
    await repairDialog.getByRole("button", { name: "Repair", exact: true }).click();
    const repaired = rowFor("synthetic-repaired-upload");
    await review.locator('[data-photo-group="pending"] [data-photo-id="synthetic-repaired-upload"]').waitFor();
    await review.getByRole("status").filter({
      hasText: "Uploads recovered · 1 · Thumbnail retries queued · 1 · Uploads skipped · 1",
    }).waitFor();
    assert.deepEqual(calls.filter(call => call.body.action === "recover-upload").map(call => [call.auth, call.body.cursor]),
      [["Bearer test-token", undefined], ["Bearer test-token", "next-repair-page"]], "Repair follows the cursor with editor auth");
    await waitForPhotoProgress(uploadBatch, 1, 1);
    await clearPhotoHistory();
    await headerActivity.waitFor({ state: "hidden" });
    await garden.locator(`img[src="${new URL(gardenThumb, api).href}"]`).waitFor();
    assert.deepEqual(calls.filter(call => call.body.action === "thumbnail-build").map(call => call.body.id),
      ["synthetic-garden", "synthetic-garden"], "retry builds the same photo thumbnail without starting another job");
    await chooseViewOption("group", "None");
    await repaired.locator('.photo-review-status[data-status="pending"]').waitFor();
    assert.deepEqual(await photoHeaders(), desktopPhotoHeaders, "leaving status groups restores the saved columns");
    reviewPhotos = reviewPhotos.filter(photo => photo.id !== "synthetic-repaired-upload");
    assert.equal(await review.locator(".photo-review-activity").count(), 0, "the obsolete Photo activity panel is gone");
    reviewPhotos = reviewPhotos.map(photo => photo.id === "synthetic-garden"
      ? { ...photo, captureChecked: false, takenAt: undefined } : photo);
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    const formattedCapture = await page.evaluate(() => new Intl.DateTimeFormat(undefined, {
      day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC",
    }).format(new Date("2024-02-29")));
    await garden.locator('[data-label="Date taken"]').getByText(formattedCapture, { exact: true }).waitFor();
    assert.equal(await garden.locator("img").getAttribute("src"), new URL(gardenThumb, api).href,
      "photo date backfill keeps the existing thumbnail");
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(calls.filter(call => call.body.action === "thumbnail-build").length, 3,
      "photo date backfill completes once for an old photo with an existing thumbnail");

    const photoSettings = page.locator("#settings");
    const photoTabs = photoSettings.getByRole("tablist", { name: "Storage", exact: true });
    const photoTab = name => photoTabs.getByRole("tab", { name, exact: true });
    const photoPanel = name => photoSettings.getByRole("tabpanel", { name, exact: true });
    const storagePlanForm = photoSettings.locator(".photo-plan-form");
    const planGroup = name => storagePlanForm.getByRole("group", { name, exact: true });
    const enabledProviders = planGroup("Enabled storage providers");
    const provider = name => enabledProviders.getByRole("checkbox", { name, exact: true });
    const storageChoices = planGroup("Default storage");
    const defaultStorage = name => storageChoices.getByRole("radio", { name, exact: true });
    const approach = name => planGroup("Storage approach").getByRole("radio", { name, exact: true });
    const copyTarget = name => planGroup("Copy destinations").getByRole("checkbox", { name, exact: true });
    const directDiskProvider = provider("Direct Disk");
    const supabaseProvider = provider("Supabase Storage");
    const driveProvider = provider("Google Drive");
    const setupDrive = enabledProviders.getByRole("button", { name: "Set up Google Drive", exact: true });
    const savePlanButton = storagePlanForm.getByRole("button", { name: "Save", exact: true });
    const cancelPlan = storagePlanForm.getByRole("button", { name: "Cancel", exact: true });
    const guestOptions = page.locator("#photoGuestSettings");
    const limit = guestOptions.getByRole("spinbutton", { name: "Maximum photos per household" });
    const phaseOptions = name => {
      const group = guestOptions.getByRole("group", { name, exact: true });
      return ["Before", "After"].map(stage => group.getByRole("checkbox", { name: stage + " RSVP is submitted", exact: true }));
    };
    const [uploadsBefore, uploadsAfter] = phaseOptions("Allow guest uploads");
    const [albumBefore, albumAfter] = phaseOptions("Show approved photos in the guest album");
    const saveGuest = guestOptions.getByRole("button", { name: "Save", exact: true });
    const cancelGuest = guestOptions.getByRole("button", { name: "Cancel", exact: true });
    const settingsWrites = () => calls.filter(call => call.body.action === "settings" &&
      !call.body.settings.uploadPreferences).map(call => call.body.settings);
    const uploadSettingsWrites = () => calls.filter(call => call.body.action === "settings" &&
      call.body.settings.uploadPreferences).map(call => call.body.settings.uploadPreferences);
    const refreshPhotos = () => page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    const savedPlan = () => page.evaluate(() => window.RSVP_PHOTO_SHARING.getSettings().storagePlan);
    const supabaseOnly = { providers: ["supabase"], primary: "supabase", approach: "keep", targets: [] };
    const supabaseDriveCopy = {
      providers: ["supabase", "drive"], primary: "supabase", approach: "copy-approval", targets: ["drive"],
    };

    const settingsMenuLabel = await page.evaluate(markup => new DOMParser().parseFromString(markup, "text/html")
      .getElementById("settingsMenuPhotoSharing").textContent.trim(),
    fs.readFileSync(path.join(siteRoot, "admin/index.html"), "utf8"));
    assert.equal(settingsMenuLabel, "Storage");
    await savePlanButton.waitFor();
    assert.deepEqual(await photoTabs.getByRole("tab").allTextContents(),
      ["Storage plan", "Uploads", "Google Drive", "Direct Disk", "Supabase Storage"]);
    assert.equal(await photoSettings.getByRole("spinbutton", { name: "Maximum photos per household" }).count(), 0);
    assert.equal(await photoSettings.getByRole("checkbox", { name: "Allow guest uploads" }).count(), 0);
    assert.equal(await photoSettings.getByRole("group", { name: "Show approved photos in the guest album" }).count(), 0);
    await guestOptions.getByRole("heading", { name: "Guest access", exact: true }).waitFor();
    assert.equal(await guestOptions.getByText("Photo sharing is unavailable.", { exact: true }).count(), 0,
      "loading guest access replaces the initial unavailable message");
    assert.equal(await saveGuest.isDisabled(), true, "guest access Save is disabled with no changes");
    assert.equal(await cancelGuest.isDisabled(), true);
    assert.equal(await guestOptions.getByRole("group", { name: "Show approved photos in the guest album" })
      .getByRole("checkbox").count(), 2);
    assert.equal(await withinViewport(guestOptions.locator(".photo-guest-access-form")), true,
      "guest access settings fit the mobile viewport");
    assert.equal(await guestOptions.getByRole("region", { name: "Bandwidth test", exact: true }).count(), 0);
    const previewGuestAccess = guestOptions.getByText("Preview guest access", { exact: true });
    const previewStage = name => guestOptions.getByRole("heading", { name, exact: true }).locator("..");
    await previewGuestAccess.click();
    assert.equal(await previewStage("Before submission").getByText("Hidden", { exact: true }).isVisible(), true);
    assert.equal(await previewStage("After submission").getByText("Closed", { exact: true }).isVisible(), true);
    await previewGuestAccess.click();
    assert.equal(await withinViewport(photoTabs), true, "the Storage submenu fits the mobile viewport");
    assert.equal(await photoTabs.evaluate(nav => nav.scrollWidth > nav.clientWidth &&
      [...nav.children].every(tab => tab.offsetTop === nav.firstElementChild.offsetTop && tab.offsetHeight >= 44)),
    true, "Storage tabs stay on one phone-sized scrolling row");
    assert.equal(await photoPanel("Storage plan").isVisible(), true);
    assert.equal(await photoTab("Storage plan").getAttribute("aria-selected"), "true");
    assert.equal(await photoTab("Storage plan").evaluate(tab => tab.tabIndex), 0);
    for (const name of ["Uploads", "Google Drive", "Direct Disk", "Supabase Storage"]) {
      assert.equal(await photoPanel(name).count(), 0, "only the selected submenu panel is exposed");
      assert.equal(await photoTab(name).getAttribute("aria-selected"), "false");
      assert.equal(await photoTab(name).evaluate(tab => tab.tabIndex), -1);
    }
    assert.equal(await photoSettings.getByRole("button", { name: /Edit/ }).count(), 0);
    assert.deepEqual(await storagePlanForm.locator(".form-actions button").allTextContents(), ["Cancel", "Save"]);
    assert.equal(await cancelPlan.isDisabled(), true);
    assert.equal(await storagePlanForm.locator("select").count(), 0);
    assert.equal(await enabledProviders.getByRole("checkbox").count(), 3);
    assert.equal(await storageChoices.getByRole("radio").count(), 3);
    assert.equal(await withinViewport(enabledProviders), true, "the provider choices fit the mobile viewport");
    assert.equal(await withinViewport(storageChoices), true, "the default storage choices fit the mobile viewport");
    assert.equal(await enabledProviders.locator("label").evaluateAll(cards =>
      cards.every(card => card.getBoundingClientRect().height >= 44)), true, "each storage card is a phone-sized target");
    assert.equal(await directDiskProvider.isDisabled(), true, "Direct Disk requires a configured writable disk");
    assert.equal(await driveProvider.isDisabled(), true, "Drive requires a connection and folder");
    assert.equal(await setupDrive.isEnabled(), true);
    const savePosition = save => save.evaluate(button => button.getBoundingClientRect().right);
    const planRight = await savePosition(savePlanButton);
    assert.equal(await savePosition(saveGuest), planRight, "Photos and Storage plan align their action rows");
    assert.equal(await defaultStorage("Supabase Storage").isChecked(), true);
    assert.equal(await approach("Keep in default storage").isChecked(), true);
    assert.deepEqual(await savedPlan(), supabaseOnly);
    assert.equal(await savePlanButton.isDisabled(), true, "opening Storage plan leaves Save disabled");
    await page.evaluate(() => window.openFixturePhotoProvider.disk());
    assert.equal(await photoTab("Direct Disk").getAttribute("aria-selected"), "true");
    assert.equal(await photoTab("Direct Disk").evaluate(tab => tab === document.activeElement), true);
    assert.equal(await withinViewport(photoTab("Direct Disk")), true, "a shortcut reveals the focused tab");
    await photoPanel("Direct Disk").getByText("Requires a configured writable disk.", { exact: true }).waitFor();
    assert.equal(await storagePlanForm.isVisible(), false);
    await photoTab("Storage plan").click();

    const supabaseStorage = photoPanel("Supabase Storage");
    const cloudUsageLink = supabaseStorage.getByRole("link", { name: "View Supabase usage", exact: true });
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.setUploadConcurrency("auto", "supabase"));
    await photoTab("Uploads").click();
    const uploads = photoPanel("Uploads");
    const uploadSave = uploads.getByRole("button", { name: "Save", exact: true });
    const uploadCancel = uploads.getByRole("button", { name: "Cancel", exact: true });
    const guestParallel = uploads.getByRole("combobox", { name: "Guest parallel uploads", exact: true });
    const fileCap = uploads.getByRole("combobox", { name: "Maximum file size", exact: true });
    const convertHeic = uploads.getByRole("switch", { name: "Convert HEIC to JPEG", exact: true });
    const resizeOversized = uploads.getByRole("switch", { name: "Resize oversized photos", exact: true });
    const uploadProvider = uploads.getByRole("combobox", { name: "Storage provider", exact: true });
    const bandwidth = uploads.getByRole("region", { name: "Bandwidth test", exact: true });
    const concurrency = uploads.getByRole("combobox", { name: "Organizer parallel uploads", exact: true });
    const runBandwidth = bandwidth.getByRole("button", { name: "Run bandwidth test", exact: true });
    const applyBandwidth = bandwidth.getByRole("button", { name: "Use recommendation", exact: true });
    const resultsTable = bandwidth.getByRole("table", { name: "Bandwidth test results" });
    const showMeasurements = count => bandwidth.getByText(`Show all ${count} measurements`, { exact: true }).click();
    assert.equal(await withinViewport(bandwidth), true, "bandwidth settings fit the mobile viewport");
    assert.equal(await guestParallel.inputValue(), "2", "guest concurrency starts at two");
    assert.equal(await fileCap.inputValue(), String(8 * 1024 ** 2));
    assert.equal(await convertHeic.isChecked(), true, "HEIC conversion starts enabled");
    assert.equal(await resizeOversized.isChecked(), true, "oversized photo preparation starts enabled");
    assert.equal(await uploadSave.isDisabled(), true);
    assert.equal(await uploadCancel.isDisabled(), true);
    assert.equal(await savePosition(uploadSave), planRight, "Uploads aligns its action row with Storage plan");
    await guestParallel.selectOption("3");
    await convertHeic.uncheck();
    assert.equal(await uploadSave.isEnabled(), true);
    await uploadCancel.click();
    assert.equal(await guestParallel.inputValue(), "2");
    assert.equal(await convertHeic.isChecked(), true);
    assert.equal(uploadSettingsWrites().length, 0);
    await guestParallel.selectOption("1");
    await fileCap.selectOption({ label: "6 MiB" });
    await resizeOversized.uncheck();
    await uploadSave.click();
    await uploads.getByText("Saved", { exact: true }).waitFor();
    assert.deepEqual(uploadSettingsWrites().at(-1), { guestConcurrency: 1, maxBytes: 6 * 1024 ** 2, resizeOversized: false },
      "only edited event preferences are saved");
    await photoTab("Storage plan").click();
    await photoTab("Uploads").click();
    assert.equal(await guestParallel.inputValue(), "1");
    assert.equal(await resizeOversized.isChecked(), false);
    assert.equal(await uploadProvider.inputValue(), "supabase");
    assert.equal(await concurrency.inputValue(), "auto");
    assert.deepEqual(await concurrency.getByRole("option").allTextContents(),
      ["Auto · 2 at a time", ...Array.from({ length: 9 }, (_, index) => `${index + 1} at a time`)]);
    const previousSettingsWrites = settingsWrites().length;
    await page.evaluate(() => {
      window.testFixtureBandwidth = (provider, { onProgress }) => {
        window.testedBandwidthProvider = provider;
        onProgress({ concurrency: 2 });
        return new Promise(resolve => {
          window.finishFixtureBandwidth = (fail = false) => {
            const results = Array.from({ length: fail ? 2 : 9 }, (_, index) => ({
              concurrency: index + 1, bytes: 256 * 1024 * (index + 1), durationMs: 1000,
            }));
            resolve(fail ? { ok: false, provider, results, reason: "bandwidth_cleanup_failed" }
              : { ok: true, provider, recommendation: 7, results });
          };
        });
      };
    });
    await runBandwidth.click();
    await bandwidth.getByText("Testing 2 at a time…", { exact: true }).waitFor();
    assert.equal(await runBandwidth.isDisabled(), true, "concurrent tests are disabled");
    assert.equal(await page.evaluate(() => window.testedBandwidthProvider), "supabase");
    await page.evaluate(() => window.finishFixtureBandwidth());
    await bandwidth.getByText("For Supabase Storage on this connection, use 7 at a time.", { exact: true }).waitFor();
    await showMeasurements(9);
    assert.equal(await resultsTable.getByRole("row").count(), 10, "all nine settings report timing and throughput");
    assert.deepEqual(await resultsTable.getByRole("row").nth(7).getByRole("cell").allTextContents(),
      ["7", "1 sec", "14.68 Mbps"]);
    assert.equal(await concurrency.inputValue(), "auto", "the test leaves the organizer in Auto");
    await applyBandwidth.click();
    assert.equal(await concurrency.inputValue(), "7");
    await uploadSave.click();
    assert.equal(await page.evaluate(() => window.RSVP_PHOTO_SHARING.getUploadConcurrency("supabase")), 7);
    await concurrency.selectOption("9");
    await uploadSave.click();
    assert.equal(await page.evaluate(() => window.RSVP_PHOTO_SHARING.getUploadConcurrency("supabase")), 9);
    await uploadProvider.selectOption("drive");
    assert.equal(await runBandwidth.isDisabled(), true);
    assert.equal(await concurrency.isDisabled(), true);
    assert.equal(await concurrency.inputValue(), "auto");
    assert.equal(await bandwidth.getByRole("table").count(), 0, "providers keep independent results");
    await uploadProvider.selectOption("disk");
    assert.equal(await runBandwidth.isDisabled(), true);
    await uploadProvider.selectOption("supabase");
    await showMeasurements(9);
    assert.equal(await resultsTable.getByRole("row").count(), 10, "returning to a provider keeps its results");
    assert.equal(await concurrency.inputValue(), "9");
    await concurrency.selectOption("auto");
    await uploadSave.click();
    assert.equal(settingsWrites().length, previousSettingsWrites, "browser concurrency never changes event settings");
    await runBandwidth.click();
    await bandwidth.getByText("Testing 2 at a time…", { exact: true }).waitFor();
    await page.evaluate(() => window.finishFixtureBandwidth(true));
    await bandwidth.getByText("RSVP could not confirm that all test files were removed.", { exact: true }).waitFor();
    await showMeasurements(2);
    assert.equal(await resultsTable.getByRole("row").count(), 3, "failed cleanup keeps earlier completed results");
    assert.equal(await applyBandwidth.count(), 0, "failed cleanup never offers the recommendation");
    await page.evaluate(() => { delete window.testFixtureBandwidth; });

    await photoTab("Supabase Storage").click();
    await supabaseStorage.getByText("Photo bucket usage", { exact: true }).waitFor();
    await supabaseStorage.getByText(/14\s*MiB/).waitFor();
    await supabaseStorage.getByText(/14 objects/).waitFor();
    await supabaseStorage.getByText("Available disk space", { exact: true }).waitFor();
    await supabaseStorage.getByText(/84\s*GiB/).waitFor();
    assert.equal(await cloudUsageLink.count(), 0, "self-hosted Storage has no cloud billing link");
    assert.equal(await withinViewport(supabaseStorage), true, "Supabase settings fit the mobile viewport");
    await supabaseStorage.getByRole("button", { name: "Change in Storage plan" }).click();
    assert.equal(await storagePlanForm.isVisible(), true);
    supabaseDeployment = "cloud";
    await photoTab("Supabase Storage").click();
    assert.equal(await cloudUsageLink.getAttribute("href"), usageUrl);
    assert.equal(await cloudUsageLink.getAttribute("target"), "_blank");
    assert.match(await cloudUsageLink.getAttribute("rel"), /noopener/);
    await supabaseStorage.getByText(/23\s*MiB/).waitFor();
    await supabaseStorage.getByText(/30 objects/).waitFor();
    assert.equal(await supabaseStorage.getByText("Available disk space", { exact: true }).count(), 0,
      "host disk space is omitted for Supabase Cloud");
    assert.equal(await supabaseStorage.getByText(/84\s*GiB/).count(), 0);
    await photoTab("Storage plan").click();

    state.mode = "drive-copy";
    await refreshPhotos();
    assert.deepEqual(await savedPlan(), supabaseDriveCopy);
    assert.equal(await defaultStorage("Supabase Storage").isChecked(), true);
    assert.equal(await approach("Copy on approval").isChecked(), true);
    assert.equal(await copyTarget("Google Drive").isChecked(), true);
    assert.equal(await copyTarget("Google Drive").isDisabled(), true);
    assert.equal(await defaultStorage("Google Drive").isDisabled(), true);
    assert.equal(await driveProvider.isEnabled(), true, "a saved unavailable destination can be removed");
    await driveProvider.uncheck();
    assert.equal(await driveProvider.isDisabled(), true);
    assert.equal(await savePlanButton.isEnabled(), true);
    await cancelPlan.click();
    assert.equal(await driveProvider.isChecked(), true, "Cancel preserves the saved destination");
    assert.equal(await cancelPlan.isDisabled(), true);
    assert.equal(settingsWrites().length, 0);
    state.mode = "drive-only";
    await refreshPhotos();
    assert.deepEqual(await savedPlan(), { providers: ["drive"], primary: "drive", approach: "keep", targets: [] });
    assert.equal(await defaultStorage("Google Drive").isChecked(), true);
    state.mode = "supabase";
    directDisk = { label: "Photo folder on the Mac mini" };
    await refreshPhotos();
    assert.equal(await directDiskProvider.isEnabled(), true);
    await directDiskProvider.check();
    assert.equal(await approach("Copy on approval").isChecked(), true);
    assert.equal(await copyTarget("Direct Disk").isChecked(), true);
    assert.equal(await savePlanButton.isEnabled(), true);
    await defaultStorage("Direct Disk").check();
    await limit.fill("17");
    await uploadsBefore.check();
    await uploadsAfter.check();
    await albumBefore.check();
    await albumAfter.check();
    await photoTab("Direct Disk").click();
    assert.equal(await photoTab("Direct Disk").getAttribute("aria-selected"), "true");
    assert.equal(await photoTab("Storage plan").evaluate(tab => tab.tabIndex), -1);
    const disk = photoPanel("Direct Disk");
    await disk.getByText("Writable", { exact: true }).waitFor();
    await disk.getByText("Mac mini", { exact: true }).waitFor();
    await disk.getByText("/srv/rsvp/fixture-photos", { exact: true }).waitFor();
    await disk.getByText("Available disk space", { exact: true }).waitFor();
    await disk.getByText(/34\s*GiB/).waitFor();
    const lastDiskCheck = disk.getByText("Last checked", { exact: true }).locator("..").locator("dd");
    assert.equal(await lastDiskCheck.textContent(), await page.evaluate(() => {
      const check = new Date("2026-12-12T14:15:00.000Z");
      const date = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "2-digit", day: "2-digit" });
      const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
      return date.format(check) + " · " + time.format(check);
    }));
    const checkDisk = disk.getByRole("button", { name: "Check storage", exact: true });
    const checkCalls = () => calls.filter(call =>
      call.body.action === "provider-status" && call.body.provider === "disk" && call.body.check === true);
    const priorChecks = checkCalls().length;
    diskCheckFails = true;
    await checkDisk.click();
    await disk.getByText("Unavailable", { exact: true }).first().waitFor();
    assert.equal(await disk.getByText(/34\s*GiB/).count(), 0, "failed check clears the old disk space");
    diskCheckFails = false;
    await checkDisk.click();
    await disk.getByText("Writable", { exact: true }).waitFor();
    diskCheckFails = "network";
    await checkDisk.click();
    await disk.getByText("Unavailable", { exact: true }).first().waitFor();
    assert.equal(await disk.getByText("/srv/rsvp/fixture-photos", { exact: true }).isVisible(), true,
      "a failed network check keeps the configured folder visible");
    assert.equal(await disk.getByText(/Test file written, read, and removed successfully/).count(), 0);
    diskCheckFails = false;
    await checkDisk.click();
    await disk.getByText("Writable", { exact: true }).waitFor();
    assert.equal(checkCalls().length, priorChecks + 4, "Check storage requests a new server-side check");
    assert.equal(settingsWrites().length, 0, "checking a provider leaves the storage plan draft unsaved");
    state.maxPerHousehold = 12;
    await refreshPhotos();
    await photoTab("Storage plan").click();
    assert.equal(await limit.inputValue(), "17", "refreshing preserves the guest access draft");
    assert.equal(await defaultStorage("Direct Disk").isChecked(), true);
    await cancelPlan.click();
    assert.equal(await photoTab("Storage plan").getAttribute("aria-selected"), "true", "Cancel stays on Storage plan");
    assert.equal(await limit.inputValue(), "17", "canceling the storage plan leaves the guest access draft intact");
    assert.equal(await saveGuest.isEnabled(), true);
    await cancelGuest.click();
    assert.equal(await limit.inputValue(), "12", "Cancel restores the latest saved household limit");
    assert.equal(await uploadsBefore.isChecked(), false);
    assert.equal(await uploadsAfter.isChecked(), false);
    assert.equal(await albumBefore.isChecked(), false);
    assert.equal(await albumAfter.isChecked(), false);
    assert.equal(await directDiskProvider.isChecked(), false);
    assert.equal(await defaultStorage("Supabase Storage").isChecked(), true);
    assert.equal(await approach("Keep in default storage").isChecked(), true);
    assert.equal(await savePlanButton.isDisabled(), true);
    assert.equal(settingsWrites().length, 0, "Cancel does not save");
    state.maxPerHousehold = 10;
    await refreshPhotos();
    await directDiskProvider.check();
    await directDiskProvider.uncheck();
    assert.equal(await savePlanButton.isDisabled(), true, "returning to the saved storage leaves nothing to save");
    for (const control of [uploadsBefore, uploadsAfter, albumBefore, albumAfter]) {
      await control.check();
      assert.equal(await saveGuest.isEnabled(), true);
      assert.equal(await savePlanButton.isDisabled(), true, "guest access edits leave the storage plan clean");
      await control.uncheck();
      assert.equal(await saveGuest.isDisabled(), true);
    }
    assert.equal(await driveProvider.isDisabled(), true);
    assert.equal(await cancelPlan.isDisabled(), true);
    assert.equal(settingsWrites().length, 0);
    await limit.fill("101");
    assert.equal(await saveGuest.isDisabled(), true, "an unsupported household limit cannot be saved");
    await limit.fill("20");
    await uploadsAfter.check();
    await albumAfter.check();
    await previewGuestAccess.click();
    assert.equal(await previewStage("Before submission").getByText("Hidden", { exact: true }).isVisible(), true);
    assert.equal(await previewStage("After submission").getByText("Visible", { exact: true }).isVisible(), true);
    assert.equal(await previewStage("Before submission").getByText("Closed", { exact: true }).isVisible(), true);
    assert.equal(await previewStage("After submission").getByText("Open", { exact: true }).isVisible(), true);
    await previewGuestAccess.click();
    await saveGuest.click();
    await saveGuest.and(page.locator(":disabled")).waitFor();
    assert.equal(await cancelGuest.isDisabled(), true, "Cancel cannot race a save");
    firstSettingsSave.resolve();
    await guestOptions.getByText("Photo sharing is unavailable.", { exact: true }).waitFor();
    assert.equal(await limit.inputValue(), "20", "a failed save keeps the household limit draft");
    assert.equal(await uploadsBefore.isChecked(), false);
    assert.equal(await uploadsAfter.isChecked(), true, "a failed save keeps the after-submission upload choice");
    assert.equal(await albumAfter.isChecked(), true, "a failed save keeps the after-submission choice");
    assert.equal(state.maxPerHousehold, 10);
    await saveGuest.and(page.locator(":enabled")).click();
    await page.waitForFunction(() => window.RSVP_PHOTO_SHARING.getSettings().maxPerHousehold === 20);
    await saveGuest.and(page.locator(":disabled")).waitFor();
    assert.equal(await limit.inputValue(), "20");
    assert.equal(await albumBefore.isChecked(), false);
    assert(calls.every(call => call.auth === "Bearer test-token"));
    const guestAccessChange = { uploadsAfterRsvp: true, maxPerHousehold: 20, guestAlbumAfterRsvp: true };
    assert.deepEqual(settingsWrites(), [guestAccessChange, guestAccessChange]);

    await page.evaluate(() => window.setFixturePhotoSettingsEditable(false));
    await repair.waitFor({ state: "hidden" });
    await storagePlanForm.waitFor({ state: "detached" });
    const planSummary = photoPanel("Storage plan").locator("dl");
    await planSummary.getByText("Supabase Storage", { exact: true }).first().waitFor();
    assert.equal(await limit.inputValue(), "20", "the guest access pane keeps the household limit for view-only organizers");
    for (const control of [limit, uploadsBefore, uploadsAfter, albumBefore, albumAfter]) assert.equal(await control.isDisabled(), true);
    assert.equal(await saveGuest.count(), 0);
    assert.equal(await cancelGuest.count(), 0);
    assert.equal(await savePlanButton.count(), 0, "view-only organizers keep the saved readout without edit controls");
    assert.equal(await cancelPlan.count(), 0);
    await photoTab("Google Drive").click();
    assert.equal(await photoPanel("Google Drive").getByRole("button", { name: "Connect Google Drive" }).count(), 0);
    await photoTab("Storage plan").click();
    await page.evaluate(() => window.setFixturePhotoSettingsEditable(true));
    await savePlanButton.waitFor();
    assert.equal(await savePlanButton.isDisabled(), true);
    await directDiskProvider.check();

    assert.equal(await photoSettings.getByRole("button", { name: "Connect Google Drive" }).count(), 0);
    await setupDrive.click();
    assert.equal(await photoTab("Google Drive").getAttribute("aria-selected"), "true");
    assert.equal(await photoTab("Google Drive").evaluate(tab => tab === document.activeElement), true);
    const googleDrive = photoPanel("Google Drive");
    const googleStorage = googleDrive.getByRole("region", { name: "Google storage", exact: true });
    const quotaMetric = label => googleStorage.getByText(label, { exact: true }).locator("..").locator("dd");
    const quotaProgress = googleStorage.getByRole("progressbar", { name: "Google storage used", exact: true });
    await googleStorage.getByText("Connect Google Drive to see storage usage.", { exact: true }).waitFor();
    assert.equal(await quotaProgress.count(), 0, "a disconnected account has no usage bar");
    await googleDrive.getByRole("button", { name: "Connect Google Drive" }).click();
    const drive = googleDrive.locator("form");
    const clients = drive.getByRole("link", { name: "OAuth 2.0 Client IDs" });
    assert.equal(await clients.getAttribute("href"), clientsUrl);
    assert.equal(await clients.getAttribute("target"), "_blank");
    const openClients = context.waitForEvent("page");
    await clients.click();
    const clientsPage = await openClients;
    await clientsPage.waitForURL(clientsUrl);
    await clientsPage.close();

    await drive.getByLabel("OAuth client ID").fill("synthetic-client-id");
    await drive.getByLabel("OAuth client secret").fill("synthetic-client-secret");
    await drive.getByRole("button", { name: "Connect Google Drive" }).click();
    const consent = drive.getByRole("link", { name: "Open Google to consent" });
    await consent.waitFor();
    assert.equal(await consent.getAttribute("href"), consentUrl);
    assert.equal(await consent.getAttribute("target"), "_blank");
    assert.equal(await consent.getAttribute("rel"), "noopener noreferrer");
    assert.equal(await drive.getByLabel("OAuth client secret").count(), 0);
    assert.deepEqual(googleVisits, [clientsUrl], "showing the code does not open Google consent automatically");

    await drive.getByRole("button", { name: "Copy code" }).click();
    await drive.getByRole("status").filter({ hasText: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), code);
    await drive.getByRole("button", { name: "Copy link" }).click();
    await page.waitForFunction(async url => await navigator.clipboard.readText() === url, consentUrl);
    const openConsent = context.waitForEvent("page");
    await consent.click();
    const consentPage = await openConsent;
    await consentPage.waitForURL(consentUrl);
    await consentPage.close();
    const chooseDriveFolder = googleDrive.getByRole("button", { name: "Choose folder", exact: true });
    await chooseDriveFolder.waitFor({ timeout: 5000 });
    await googleStorage.getByText(/15\s*GB total/).waitFor();
    assert.match(await quotaMetric("Used").textContent(), /^8\.4\s*GB$/);
    assert.match(await quotaMetric("Available").textContent(), /^6\.6\s*GB$/);
    assert.ok(Math.abs(await quotaProgress.evaluate(progress => progress.value) - 56) < 1e-9);
    assert.match(await quotaProgress.getAttribute("aria-valuetext"), /^8\.4\s*GB of 15\s*GB used$/);
    assert.equal(await withinViewport(googleStorage), true, "Google storage fits the mobile viewport");
    await photoTab("Storage plan").click();
    assert.equal(await driveProvider.isDisabled(), true, "connecting an account still requires a folder");
    assert.equal(await directDiskProvider.isChecked(), true);
    await setupDrive.click();

    const scan = googleDrive.getByRole("button", { name: "Scan folder", exact: true });
    assert.equal(await scan.and(page.locator(":enabled")).count(), 0, "scan requires a selected folder");
    await chooseDriveFolder.click();
    await drive.getByRole("combobox").selectOption(driveFolder.id);
    await drive.getByRole("button", { name: "Save" }).click();
    await scan.and(page.locator(":enabled")).waitFor();
    const driveLink = googleDrive.getByRole("link", { name: "Open in Drive", exact: true });
    assert.equal(await driveLink.getAttribute("href"), "https://drive.google.com/drive/folders/synthetic-folder");
    assert.equal(await driveLink.getAttribute("target"), "_blank");
    assert.match(await driveLink.getAttribute("rel"), /noopener/);
    await photoTab("Storage plan").click();
    assert.equal(await directDiskProvider.isChecked(), true, "Drive setup preserves the storage plan draft");
    assert.equal(await driveProvider.isChecked(), false, "selecting a folder does not enable Drive automatically");
    assert.equal(await setupDrive.count(), 0);
    assert.deepEqual(settingsWrites(), [guestAccessChange, guestAccessChange]);
    await directDiskProvider.uncheck();
    await driveProvider.check();
    assert.equal(await copyTarget("Google Drive").isChecked(), true);
    const savePlan = async plan => {
      assert.equal(await savePlanButton.isEnabled(), true);
      await savePlanButton.click();
      await page.waitForFunction(expected => {
        const actual = window.RSVP_PHOTO_SHARING.getSettings().storagePlan;
        return JSON.stringify(actual) === JSON.stringify(expected);
      }, plan);
      await savePlanButton.and(page.locator(":disabled")).waitFor();
      assert.deepEqual(settingsWrites().at(-1), { storagePlan: plan });
    };
    await savePlan(supabaseDriveCopy);

    await directDiskProvider.check();
    assert.equal(await copyTarget("Direct Disk").isChecked(), true);
    assert.equal(await copyTarget("Google Drive").isChecked(), true);
    await storagePlanForm.getByText("Copy to Direct Disk and Google Drive.", { exact: true }).waitFor();
    await copyTarget("Direct Disk").uncheck();
    await copyTarget("Google Drive").uncheck();
    assert.equal(await savePlanButton.isDisabled(), true, "a copy approach requires a destination");
    await storagePlanForm.getByText("Choose at least one copy destination.", { exact: true }).waitFor();
    await copyTarget("Direct Disk").check();
    await copyTarget("Google Drive").check();
    await savePlan({
      providers: ["disk", "supabase", "drive"], primary: "supabase", approach: "copy-approval", targets: ["disk", "drive"],
    });

    await defaultStorage("Direct Disk").check();
    await approach("Copy after upload").check();
    await storagePlanForm.getByText("Copy to Supabase Storage and Google Drive.", { exact: true }).waitFor();
    await savePlan({
      providers: ["disk", "supabase", "drive"], primary: "disk", approach: "copy-upload", targets: ["supabase", "drive"],
    });

    await defaultStorage("Google Drive").check();
    await approach("Move on approval").check();
    await planGroup("Move destination").getByRole("radio", { name: "Direct Disk", exact: true }).check();
    await storagePlanForm.getByText("Move to Direct Disk.", { exact: true }).waitFor();
    await savePlan({
      providers: ["disk", "supabase", "drive"], primary: "drive", approach: "move-approval", targets: ["disk"],
    });

    await driveProvider.uncheck();
    await directDiskProvider.uncheck();
    assert.equal(await supabaseProvider.isChecked(), true);
    await savePlan(supabaseOnly);
    directDisk = null;
    await refreshPhotos();
    await photoTab("Google Drive").click();
    await scan.click();
    const scanCounts = googleDrive.locator("#photo-storage-drive-scan .photo-provider-scan-counts");
    const scanCount = (label, count) => scanCounts.getByText(label, { exact: true })
      .locator("..").getByText(String(count), { exact: true });
    for (const [label, count] of [["Linked", 1], ["Recoverable", 2], ["Missing or inaccessible", 1], ["Unlinked", 1]])
      await scanCount(label, count).waitFor();
    await googleDrive.getByText(/^Last scan/).waitFor();
    assert.equal(await withinViewport(googleDrive), true);
    assert.equal(calls.some(call => call.body.action === "drive-sync"), false, "scan is read-only");
    const reviewRecoverable = googleDrive.getByRole("button", { name: "Review recoverable", exact: true });
    await reviewRecoverable.click();
    const sync = googleDrive.getByRole("button", { name: "Sync selected", exact: true });
    assert.equal(await sync.isDisabled(), true);
    await googleDrive.getByRole("checkbox", { name: "Recover me.png" }).check();
    await sync.click();
    await googleDrive.getByText("Recovering photo 1 of 1…", { exact: true }).waitFor();
    assert.equal(await sync.isDisabled(), true);
    firstSync.resolve();
    await googleDrive.getByText("Photos recovered for review (1).", { exact: true }).waitFor();
    await scanCount("Recoverable", 1).waitFor();
    await scanCount("Linked", 2).waitFor();
    assert.deepEqual(calls.filter(call => call.body.action === "drive-sync").map(call => call.body),
      [{ action: "drive-sync", id: "synthetic-recovery", fileId: "recovery-id" }]);
    const completedScanCalls = calls.filter(call => call.body.action === "drive-scan").length;
    await photoTab("Storage plan").click();
    await photoTab("Google Drive").click();
    await scanCount("Linked", 2).waitFor();
    assert.equal(calls.filter(call => call.body.action === "drive-scan").length, completedScanCalls,
      "switching tabs preserves the latest report without a new scan");

    const changeDriveFolder = googleDrive.getByRole("button", { name: "Change folder", exact: true });
    const changeFolder = async folder => {
      await changeDriveFolder.click();
      await drive.getByRole("combobox").selectOption(folder.id);
      await drive.getByRole("button", { name: "Save", exact: true }).click();
      await drive.waitFor({ state: "detached" });
      assert.equal(await driveLink.getAttribute("href"), "https://drive.google.com/drive/folders/" + folder.id);
    };
    await changeFolder(backupDriveFolder);
    assert.equal(await scanCount("Linked", 2).count(), 0, "changing folders clears the previous scan");
    await googleStorage.getByText(/6\.6\s*GB/).waitFor();
    await changeFolder(driveFolder);

    const reopenDrive = async () => {
      await photoTab("Storage plan").click();
      await photoTab("Google Drive").click();
    };
    driveQuota = { usedBytes: "12000000000", availableBytes: null, limitBytes: null };
    await reopenDrive();
    await quotaMetric("Available").filter({ hasText: /^Unlimited$/ }).waitFor();
    assert.match(await quotaMetric("Used").textContent(), /^12\s*GB$/);
    assert.equal(await quotaProgress.count(), 0, "unlimited storage has no percentage bar");
    driveQuota = { usedBytes: "18000000000", availableBytes: "0", limitBytes: "15000000000" };
    await reopenDrive();
    await googleStorage.getByText(/18\s*GB/).waitFor();
    assert.match(await quotaMetric("Available").textContent(), /^0\s*B$/);
    assert.equal(await quotaProgress.evaluate(progress => progress.value), 100, "usage above the limit clamps the bar");
    driveQuota = null;
    await reopenDrive();
    await googleStorage.getByText("Storage usage is unavailable.", { exact: true }).waitFor();
    assert.equal(await quotaProgress.count(), 0);
    assert.equal(await scan.isEnabled(), true, "an unavailable quota leaves the connected folder usable");
    driveQuota = finiteDriveQuota;

    driveFolderUnavailable = true;
    await photoTab("Storage plan").click();
    await photoTab("Google Drive").click();
    await googleDrive.getByText("Folder unavailable", { exact: true }).waitFor();
    assert.equal(await scan.isDisabled(), true);
    assert.equal(await driveLink.count(), 0);
    assert.equal(await changeDriveFolder.isEnabled(), true);
    await googleStorage.getByText(/6\.6\s*GB/).waitFor();
    driveFolderUnavailable = false;
    await photoTab("Storage plan").click();
    assert.equal(await driveProvider.isDisabled(), true, "an inaccessible saved folder blocks new Drive plans");
    await setupDrive.click();
    await driveLink.waitFor();

    const disconnectDrive = googleDrive.getByRole("button", { name: "Disconnect Google Drive", exact: true });
    assert.equal(await disconnectDrive.count(), 0, "disconnect is behind Manage connection");
    await googleDrive.getByText("Manage connection", { exact: true }).click();
    await disconnectDrive.click();
    const disconnectDialog = page.getByRole("dialog", { name: "Disconnect Google Drive", exact: true });
    await disconnectDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(calls.some(call => call.body.action === "drive-disconnect"), false);
    assert.equal(await driveLink.isVisible(), true);

    driveNeedsReconnect = true;
    await photoTab("Storage plan").click();
    await photoTab("Google Drive").click();
    await googleStorage.getByText("Reconnect Google Drive to see storage usage.", { exact: true }).waitFor();
    assert.equal(await quotaProgress.count(), 0, "reconnect clears the previous account figures");
    await googleDrive.getByRole("button", { name: "Reconnect Google Drive", exact: true }).click();
    await drive.getByLabel("OAuth client ID").fill("synthetic-client-id");
    await drive.getByLabel("OAuth client secret").fill("synthetic-client-secret");
    await drive.getByRole("button", { name: /^(Connect|Reconnect) Google Drive$/ }).click();
    await consent.waitFor();
    const reopenedConsent = context.waitForEvent("page");
    await consent.click();
    const reauthorization = await reopenedConsent;
    await reauthorization.waitForURL(consentUrl);
    await reauthorization.close();
    await changeDriveFolder.waitFor({ timeout: 5000 });
    assert.equal(await driveLink.getAttribute("href"), "https://drive.google.com/drive/folders/synthetic-folder",
      "reauthorization preserves the chosen folder");
    await googleStorage.getByText(/6\.6\s*GB/).waitFor();
    assert.equal(calls.some(call => call.body.action === "drive-disconnect"), false,
      "reauthorization does not revoke the existing connection");

    await selectButton.click();
    await garden.getByRole("checkbox", { name: "Select · Garden.png" }).check();
    const move = selection.getByRole("button", { name: "Move…", exact: true });
    const moveDialog = page.getByRole("dialog", { name: "Move photos", exact: true });
    const applyMove = moveDialog.getByRole("button", { name: "Move", exact: true });
    await move.click();
    await moveDialog.getByText(/Thumbnails stay available/).waitFor();
    assert.equal(await applyMove.isDisabled(), true, "moving requires an explicit destination");
    assert.equal(await moveDialog.getByRole("radio", { name: /^Direct Disk/ }).isDisabled(), true);
    assert.equal(await moveDialog.getByRole("radio", { name: /^Supabase/ }).isDisabled(), true);
    assert.equal(await moveDialog.getByRole("radio", { name: /^Google Drive.*Disabled in Storage plan/ }).isDisabled(), true,
      "a connected Drive folder is not a destination while its provider is disabled");
    await moveDialog.getByRole("button", { name: "Cancel" }).click();
    assert.equal(calls.some(call => call.body.action === "move-photos"), false);
    state.storagePlan = supabaseDriveCopy;
    await refreshPhotos();
    await move.click();
    await moveDialog.getByRole("radio", { name: /^Google Drive/ }).check();
    await applyMove.click();
    const moveBatch = photoBatch("move");
    await waitForPhotoProgress(moveBatch, 0, 1);
    assert.equal(await move.isDisabled(), true);
    firstMove.resolve();
    await headerCount("1 needs retry").waitFor();
    await move.and(page.locator(":enabled")).waitFor();
    assert.equal(await move.isEnabled(), true, "the verified Drive copy can still have its original removed on a retry");
    await garden.getByText("Supabase original still present", { exact: true }).waitFor();
    assert.deepEqual(await markedStorage("synthetic-garden"), ["Supabase", "Google Drive"]);
    state.storagePlan = supabaseOnly;
    await refreshPhotos();
    await move.click();
    assert.equal(await moveDialog.getByRole("radio", { name: /^Supabase/ }).isDisabled(), true,
      "the reverse move waits for the pending cleanup");
    assert.equal(await moveDialog.getByRole("radio", { name: /^Google Drive/ }).isEnabled(), true,
      "a pending move can finish cleanup of the verified Drive copy after that provider is disabled");
    await moveDialog.getByRole("button", { name: "Cancel" }).click();
    const moveCleanup = await openPhotoJob(/^Moving to Google Drive/);
    await moveCleanup.getByText("Cleanup pending", { exact: true }).waitFor();
    await moveCleanup.getByRole("button", { name: /^Retry cleanup/ }).click();
    await waitForPhotoProgress(moveBatch, 1, 1);
    await moveCleanup.getByText("Moved", { exact: true }).waitFor();
    await closePhotoActivity();
    assert.deepEqual(await markedStorage("synthetic-garden"), ["Google Drive"]);
    assert.equal(await garden.locator("img").getAttribute("src"), new URL(gardenThumb, api).href);
    assert.equal(await move.isDisabled(), true);
    await selectGarden.check();
    await move.click();
    await moveDialog.getByRole("radio", { name: /^Supabase/ }).check();
    await applyMove.click();
    const supabaseMove = moveBatch.filter({
      has: page.getByRole("button", { name: /^Moving to Supabase.*1 of 1 moved/ }),
    });
    await waitForPhotoProgress(supabaseMove, 1, 1);
    await clearPhotoHistory();
    assert.deepEqual(await markedStorage("synthetic-garden"), ["Supabase"]);
    assert.deepEqual(calls.filter(call => call.body.action === "move-photos").map(call => call.body.provider),
      ["drive", "drive", "supabase"]);

    await photosBox.getByRole("button", { name: "Done", exact: true }).click();
    reviewPhotos = [...reviewPhotos.filter(photo => photo.id !== "synthetic-flowers"),
      { ...extraPhotos[1], status: "hidden" }, extraPhotos[2]];
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await selectButton.click();
    const hideSelected = selection.getByRole("button", { name: "Hide from album", exact: true });
    const unhideSelected = selection.getByRole("button", { name: "Unhide", exact: true });
    await assertReviewIcon(selection.getByRole("button", approveName));
    await assertReviewIcon(hideSelected, "hide");
    await assertReviewIcon(unhideSelected, "show");
    const selectPending = arch.getByRole("checkbox", { name: "Select · Arch.png" });
    const selectHidden = approvedPhoto.getByRole("checkbox", { name: "Select · Flowers.png" });
    const selectApproved = row.getByRole("checkbox", { name: `Select · ${drivePhoto.name}` });
    await selectPending.check();
    assert.equal(await hideSelected.isDisabled(), true);
    assert.equal(await unhideSelected.isDisabled(), true, "pending photos cannot be hidden or unhidden");
    await selectApproved.check();
    assert.equal(await hideSelected.isEnabled(), true);
    assert.equal(await unhideSelected.isDisabled(), true, "approved photos enable only Hide");
    await selectHidden.check();
    await selectGarden.check();
    assert.equal(await unhideSelected.isEnabled(), true, "a hidden photo enables Unhide in a mixed selection");

    const beforeBulkHide = calls.length;
    delayHide = true;
    const firstHideRequest = page.waitForRequest(request => request.url() === api &&
      request.method() === "POST" && request.postDataJSON().action === "hide");
    await hideSelected.click();
    assert.equal(await unhideSelected.isEnabled(), true, "the bulk toolbar stays available for unaffected photos");
    await headerCount("2 working").waitFor();
    await review.evaluate(host => { host.hidden = true; });
    await headerCount("2 working").waitFor();
    const firstHideId = (await firstHideRequest).postDataJSON().id;
    const secondHide = page.waitForRequest(request => request.url() === api &&
      request.method() === "POST" && request.postDataJSON().action === "hide" &&
      request.postDataJSON().id !== firstHideId);
    firstHide.resolve();
    await secondHide;
    await review.evaluate(host => { host.hidden = false; window.renderFixtureReview(); });
    await headerActivity.waitFor({ state: "hidden" });
    const bulkHideCalls = calls.slice(beforeBulkHide).map(call => call.body);
    assert.deepEqual(bulkHideCalls.map(body => body.action), ["hide", "state", "hide", "state"],
      "the queue verifies each hidden photo, including if the panel is left");
    assert.deepEqual(
      bulkHideCalls.filter(body => body.action === "hide").map(body => body.id).sort(),
      [drivePhoto.id, "synthetic-garden"].sort(),
    );
    await row.getByText("Hidden", { exact: true }).waitFor();
    await garden.getByText("Hidden", { exact: true }).waitFor();
    assert.equal(await selectApproved.isChecked(), false);
    assert.equal(await selectGarden.isChecked(), false);
    assert.equal(await selectHidden.isChecked(), true, "Hide keeps an already hidden photo selected");
    assert.equal(await selectPending.isChecked(), true, "Hide keeps a pending photo selected");
    assert.equal(await hideSelected.isDisabled(), true);
    assert.equal(await unhideSelected.isEnabled(), true);

    const beforeBulkUnhide = calls.length;
    await unhideSelected.click();
    await approvedPhoto.getByText("Approved", { exact: true }).waitFor();
    await headerActivity.waitFor({ state: "hidden" });
    assert.deepEqual(calls.slice(beforeBulkUnhide).map(call => call.body),
      [{ action: "unhide", id: "synthetic-flowers" }, { action: "state" }]);
    await arch.getByText("Pending", { exact: true }).waitFor();
    assert.equal(await selectHidden.isChecked(), false);
    assert.equal(await selectPending.isChecked(), true);
    assert.equal(await hideSelected.isDisabled(), true);
    assert.equal(await unhideSelected.isDisabled(), true);

    await selectHidden.check();
    await deleteSelected.click();
    await deleteConfirmation.getByRole("radio", { name: /^Remove a storage copy/ }).check();
    await deleteConfirmation.getByRole("radio", { name: /Google Drive Eligible photos \(1\)/ }).check();
    await deleteConfirmation.getByRole("button", { name: "Remove copy", exact: true }).click();
    await waitForPhotoProgress(photoBatch("remove-copy"), 1, 1);
    await clearPhotoHistory();
    assert.deepEqual(await markedStorage("synthetic-flowers"), ["Supabase"]);
    await approvedPhoto.getByText("Approved", { exact: true }).waitFor();
    assert.equal(await selectPending.isChecked(), true, "removing a copy leaves other selections intact");

    await photosBox.getByRole("button", { name: "Done", exact: true }).click();
    await row.getByRole("button", { name: `Preview · ${drivePhoto.name}` }).click();
    const editDetails = preview.getByRole("button", { name: "Edit photo details", exact: true });
    await editDetails.click();
    const editor = page.getByRole("dialog", { name: "Edit photo details", exact: true });
    const saveDetails = editor.getByRole("button", { name: "Save", exact: true });
    await editor.getByLabel("Household", { exact: true }).waitFor();
    assert.equal(await editor.getByLabel("Household", { exact: true }).inputValue(), drivePhoto.householdName);
    assert.equal(await editor.getByLabel("Guest", { exact: true }).inputValue(), drivePhoto.guestName);
    assert.equal(await saveDetails.isDisabled(), true);
    await editor.getByLabel("Caption", { exact: true }).fill("Discard this draft");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    assert.equal(calls.filter(call => call.body.action === "edit-metadata").length, 0);
    await editDetails.click();
    const metadata = { householdName: "Rowan and Moss", guestName: "Iris Moss", takenAt: "2026-12-24T09:14:23",
      comment: "The first dance" };
    await editor.getByLabel("Household", { exact: true }).fill(metadata.householdName);
    await editor.getByLabel("Guest", { exact: true }).fill(metadata.guestName);
    const [day, time] = metadata.takenAt.split("T");
    await editor.locator('input[type="date"][data-clock-part]').fill(day);
    await editor.locator('input[data-clock-part="time"]').fill(time);
    await editor.getByLabel("Caption", { exact: true }).fill(metadata.comment);
    await saveDetails.click();
    await editor.waitFor({ state: "hidden" });
    await preview.getByText(metadata.comment, { exact: true }).waitFor();
    await preview.getByText(metadata.guestName, { exact: true }).waitFor();
    const commentsCell = row.locator('[data-photo-column="comments"]');
    assert.equal(await commentsCell.textContent(), metadata.comment, "saving a caption immediately updates Comments");
    assert.deepEqual(calls.find(call => call.body.action === "edit-metadata").body,
      { action: "edit-metadata", id: drivePhoto.id, expectedRevision: 0, metadata });
    assert.equal(await preview.getByRole("link", { name: "Download" }).getAttribute("download"), drivePhoto.name);

    await editDetails.click();
    const draft = editor.getByLabel("Caption", { exact: true });
    await draft.fill("Keep this unsaved draft visible");
    const externalComment = "Changed by another organizer";
    reviewPhotos = reviewPhotos.map(photo => photo.id === drivePhoto.id ?
      { ...photo, comment: externalComment, metadataRevision: photo.metadataRevision + 1 } : photo);
    await saveDetails.click();
    await editor.getByText("Photo details changed. Reopen the editor to review the latest details.").waitFor();
    assert.equal(await draft.inputValue(), "Keep this unsaved draft visible");
    assert.equal(await saveDetails.isDisabled(), true);
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await preview.getByText(externalComment, { exact: true }).waitFor();
    assert.equal(await commentsCell.textContent(), externalComment, "the list reflects the other organizer's caption");
    await editDetails.click();
    await editor.getByLabel("Household", { exact: true }).fill("");
    await draft.fill("");
    await saveDetails.click();
    await editor.waitFor({ state: "hidden" });
    const householdDetail = zoomDetails.locator(":scope > div").filter({ hasText: /^Household/ }).locator("dd");
    assert.equal(await householdDetail.textContent(), "—", "clearing a label suppresses the household fallback");
    assert.equal(await preview.getByText(externalComment, { exact: true }).count(), 0);
    await preview.getByRole("button", { name: "Close", exact: true }).click();
    assert.equal(await commentsCell.textContent(), "—", "clearing the caption clears the Comments cell");

    const approvalBatch = Array.from({ length: 5 }, (_, index) => ({
      ...extraPhotos[1], id: `parallel-approval-${index + 1}`, name: `Approval ${index + 1}.png`, status: "pending",
      storageLocation: "supabase", storageProviders: ["supabase"],
    }));
    const approvalGates = new Map(approvalBatch.map(({ id }) => [id, Promise.withResolvers()]));
    for (const [id, gate] of approvalGates) {
      heldApprovals.set(id, gate);
      approvalsToDisk.add(id);
    }
    reviewPhotos = [...reviewPhotos, ...approvalBatch];
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    const approvalIds = (await visibleIds()).filter(id => approvalGates.has(id));
    assert.equal(approvalIds.length, approvalBatch.length);
    const [firstApprovalId, failedApprovalId, thirdApprovalId, fourthApprovalId, fifthApprovalId] = approvalIds;
    const waitForApproval = id => page.waitForRequest(request => request.url() === api && request.method() === "POST" &&
      request.postDataJSON().action === "approve" && request.postDataJSON().id === id);
    const beforeApprovalBatch = calls.length;
    const moderationCalls = action => calls.slice(beforeApprovalBatch).map(call => call.body)
      .filter(body => body.action === action).map(body => body.id);
    await selectButton.click();
    for (const id of approvalIds) await rowFor(id).getByRole("checkbox", { name: /^Select · Approval / }).check();
    await page.evaluate(() => window.setFixtureActivityInline(true));
    const initialApprovalRequests = Promise.all(approvalIds.slice(0, 3).map(waitForApproval));
    await selection.getByRole("button", approveName).click();
    await initialApprovalRequests;
    const approvalProgress = photoBatch("approve").filter({ has: page.locator("progress.admin-activity-job-progress[max='5']") });
    const approvalBar = approvalProgress.locator("progress.admin-activity-job-progress");
    await approvalProgress.getByText("0/5 photos", { exact: true }).waitFor();
    assert.equal(await approvalBar.getAttribute("value"), null, "Direct Disk approvals show activity before a transfer completes");
    const approvalDetails = await openPhotoJob(/^Approving….*0\/5 photos/);
    const approvalItem = id => approvalDetails.locator(`[data-activity-photo="${id}"]`);
    await approvalItem(firstApprovalId).getByRole("progressbar").waitFor();
    assert.equal(await approvalItem(firstApprovalId).getByRole("progressbar").getAttribute("value"), null,
      "the server-side transfer has activity without a browser byte count");
    await approvalItem(fourthApprovalId).getByText("Queued", { exact: true }).waitFor();
    assert.equal(await approvalItem(fourthApprovalId).getByRole("progressbar").count(), 0);
    const approvalNode = await approvalProgress.elementHandle();
    await page.evaluate(() => window.setFixtureActivityInline(false));
    await headerCount("5 working").waitFor();
    await showPhotoActivity();
    assert.equal(await approvalProgress.evaluate((batch, original) => batch === original, approvalNode), true,
      "the approval batch follows the organizer into the header");
    await photosBox.getByRole("button", { name: "Done", exact: true }).click();
    for (const id of approvalIds) {
      await rowFor(id).getByText("Approving…", { exact: true }).waitFor();
      assert.equal(await rowFor(id).getByRole("button", { name: "Delete", exact: true }).isDisabled(), true);
    }
    assert.deepEqual(moderationCalls("approve").sort(), approvalIds.slice(0, 3).sort(),
      "only three approval requests start while their responses are held");
    await approvedPhoto.getByRole("button", { name: "Hide from album", exact: true }).click();
    await headerCount("6 working").waitFor();
    assert.deepEqual(moderationCalls("hide"), [], "a visibility change waits for the approval queue");

    const fourthApprovalRequest = waitForApproval(fourthApprovalId);
    approvalGates.get(failedApprovalId).resolve(false);
    await fourthApprovalRequest;
    const retryApproval = rowFor(failedApprovalId).getByRole("button", { name: "Retry photo update", exact: true });
    await retryApproval.waitFor();
    await headerCount("5 working · 1 needs retry").waitFor();
    const fifthApprovalRequest = waitForApproval(fifthApprovalId);
    approvalGates.get(fourthApprovalId).resolve(true);
    await fifthApprovalRequest;
    await rowFor(fourthApprovalId).getByText("Approved", { exact: true }).waitFor();
    await waitForPhotoProgress(approvalProgress, 1, 5);
    assert.deepEqual(await markedStorage(fourthApprovalId), ["Direct Disk"], "the completed approval transferred the photo");
    assert.deepEqual(moderationCalls("hide"), []);

    for (const id of [firstApprovalId, thirdApprovalId, fifthApprovalId]) approvalGates.get(id).resolve(true);
    for (const id of approvalIds.filter(id => id !== failedApprovalId))
      await rowFor(id).getByText("Approved", { exact: true }).waitFor();
    await approvedPhoto.getByText("Hidden", { exact: true }).waitFor();
    await headerCount("1 needs retry").waitFor();
    assert.deepEqual(moderationCalls("hide"), ["synthetic-flowers"]);
    assert.deepEqual(moderationCalls("approve").sort(), [...approvalIds].sort());
    await waitForPhotoProgress(approvalProgress, 4, 5);
    await approvalItem(failedApprovalId).getByRole("button", { name: /^Retry photo update/ }).click();
    await rowFor(failedApprovalId).getByText("Approved", { exact: true }).waitFor();
    await waitForPhotoProgress(approvalProgress, 5, 5);
    await clearPhotoHistory();
    await headerActivity.waitFor({ state: "hidden" });
    assert.deepEqual(moderationCalls("approve").sort(), [...approvalIds, failedApprovalId].sort(),
      "retrying an approval resends only the failed photo");

    const preparationURL = new URL("js/photo-preparation.js", site);
    await context.route(url => url.origin === preparationURL.origin && (
      /^\/js\/photo-preparation(?:-worker)?\.js$/.test(url.pathname) ||
      /^\/js\/vendor\/photo-preparation\/[\w.-]+\/[\w.-]+\.(js|wasm)$/.test(url.pathname)
    ), route => {
      const pathname = new URL(route.request().url()).pathname;
      return route.fulfill({ path: path.join(siteRoot, pathname),
        contentType: pathname.endsWith(".wasm") ? "application/wasm" : "application/javascript" });
    });
    await page.addScriptTag({ url: preparationURL.href });
    await page.evaluate(() => {
      const prepare = window.RSVP_PHOTO_PREPARATION.prepare;
      const gate = new Promise(resolve => { window.releaseFixturePreparation = resolve; });
      window.RSVP_PHOTO_PREPARATION = { async prepare(file, options) {
        await gate;
        return prepare(file, options);
      } };
    });

    const smallJpeg = fs.readFileSync(path.join(__dirname, "fixtures/progressive-photo.jpg"));
    // Valid APP15 padding exceeds the configured cap without a large binary fixture.
    const padding = Buffer.alloc(65534);
    padding.writeUInt16BE(0xffef);
    padding.writeUInt16BE(padding.length - 2, 2);
    const paddedJpeg = Buffer.concat([smallJpeg.subarray(0, 2), ...Array(33).fill(padding), smallJpeg.subarray(2)]);
    const cap = 2 * 1024 ** 2;
    assert(paddedJpeg.length > cap);
    const incomingHeic = { name: "organizer-phone.heic", mimeType: "image/heic",
      buffer: fs.readFileSync(path.join(__dirname, "fixtures/guest-preparation.heic")) };
    const incomingJpeg = { name: "organizer-landscape.jpg", mimeType: "image/jpeg", buffer: paddedJpeg };
    await photoTab("Uploads").click();
    await fileCap.selectOption({ label: "2 MiB" });
    await convertHeic.uncheck();
    await resizeOversized.uncheck();
    await uploadSave.click();
    await uploads.getByText("Saved", { exact: true }).waitFor();
    assert.doesNotMatch(await picker.getAttribute("accept"), /image\/heic/);
    const preparedStart = calls.length;
    await selectPhotos([incomingJpeg]);
    await review.getByText(/(?:upload size limit|over the 2 MiB limit)/i).waitFor();
    await selectPhotos([incomingHeic]);
    assert.equal(await uploadRows.count(), 0);
    assert.equal(calls.slice(preparedStart).filter(({ body }) => body.action === "reserve").length, 0,
      "disabled preparation rejects HEIC and oversized files at the picker");

    await convertHeic.check();
    await resizeOversized.check();
    await uploadSave.click();
    await page.waitForFunction(() => {
      const { convertHeic, resizeOversized } = window.RSVP_PHOTO_SHARING.getSettings().uploadPreferences;
      return convertHeic && resizeOversized;
    });
    assert.match(await picker.getAttribute("accept"), /image\/heic/);
    await selectPhotos([incomingHeic, incomingJpeg]);
    await uploadRows.first().waitFor();
    await review.locator('[data-upload-phase="processing"]').first().waitFor();
    assert.equal(calls.slice(preparedStart).filter(({ body }) => body.action === "reserve").length, 0,
      "organizer preparation is visible before any reservation");
    await page.evaluate(() => window.releaseFixturePreparation());
    await uploadRows.getByText("Converted to JPEG", { exact: true }).waitFor();
    await uploadRows.getByText("Resized to fit", { exact: true }).waitFor();
    await uploadRows.getByText("Uploading photo 1 of 2…", { exact: true }).waitFor();
    await uploadRows.getByText("Uploading photo 2 of 2…", { exact: true }).waitFor();

    const preparedNames = ["organizer-phone.jpg", incomingJpeg.name];
    for (const name of preparedNames) await completeTransfer(name);
    for (const name of preparedNames) await rowFor(name).waitFor();
    await uploadRows.first().waitFor({ state: "detached" });
    const preparedCalls = calls.slice(preparedStart).filter(({ body }) => body.action === "reserve");
    assert.deepEqual(preparedCalls.map(({ body }) => body.name).sort(), [...preparedNames].sort());
    for (const { auth, body } of preparedCalls) {
      const { size, signature } = await page.evaluate(name => window.fixtureJpegTransfers.get(name), body.name);
      assert.equal(auth, "Bearer test-token", "preparing a photo retains the organizer reservation flow");
      assert.equal(body.type, "image/jpeg");
      assert.equal(body.size, size, "the reservation uses the prepared payload size");
      assert(size > 12 && size <= cap, "the actual JPEG fits the configured cap");
      assert.deepEqual(signature, [0xff, 0xd8, 0xff]);
    }

    await photoTab("Storage plan").click();
    await supabaseProvider.click();
    assert.equal(await cancelPlan.isEnabled(), true);
    await photoTab("Google Drive").click();
    photoEndpointAvailable = false;
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await googleDrive.getByText("Photo sharing is unavailable.", { exact: true }).waitFor();
    assert.equal(await changeDriveFolder.count(), 0);
    assert.equal(await driveLink.count(), 0);
    await photoTab("Direct Disk").click();
    await photoPanel("Direct Disk").getByText("Photo sharing is unavailable.", { exact: true }).waitFor();
    await photoTab("Storage plan").click();
    await photoPanel("Storage plan").getByText("Photo sharing is unavailable.", { exact: true }).waitFor();
    assert.equal(await cancelPlan.isEnabled(), true, "an offline editor can still discard a draft");
    assert.equal(await savePlanButton.isDisabled(), true);
    await cancelPlan.click();
    assert.equal(await cancelPlan.isDisabled(), true, "discarding the offline draft leaves no edits");
    await review.getByText("Photo sharing is unavailable.").waitFor();
    assert.equal(await upload.isDisabled(), true, "the organizer cannot upload while photo sharing is unavailable");

    const guestPage = await context.newPage();
    guestPage.on("pageerror", error => errors.push(error));
    const guestUrl = site + "invitation";
    const guestCode = "ABCD2345";
    const guestCalls = [];
    const failedThumb = "/functions/v1/photo-sharing?media=synthetic-expired-thumbnail";
    const diskUpload = "/functions/v1/photo-sharing?upload=synthetic-disk-reservation";
    const diskUploadUrl = new URL(diskUpload, api).href;
    const guestReservations = new Set();
    const guestUploadsFinished = [];
    const guestUploadIds = new Map();
    const guestFinishGates = new Map();
    const primaryGuestId = "00000000-0000-4000-8000-000000000101";
    const otherGuestId = "00000000-0000-4000-8000-000000000102";
    const photographers = [{ id: otherGuestId, name: "Ellis Rowan" }, { id: primaryGuestId, name: "Iris Rowan" }];
    let guestPhotographers = photographers;
    const createGuestReceipt = id => `fixture-receipt-${id}`;
    const albumPhoto = {
      id: "synthetic-approved-album", name: "Album photo.png", mode: "drive-only", status: "approved",
      uploadedAt: "2026-06-20T23:30:00.000Z", url: drivePhoto.url, thumbnailUrl: drivePhoto.thumbnailUrl,
      attribution: { guestName: "Iris", takenAt: "2026-06-12T12:40:00.000Z" },
      downloadUrl: "/functions/v1/photo-sharing?media=synthetic-guest-download",
    };
    const legacyAlbumPhoto = {
      id: "synthetic-older-album", name: "Older album photo.png", mode: "supabase", status: "approved",
      uploadedAt: "2026-06-20T09:00:00.000Z", url: drivePhoto.url,
    };
    let guestProvider = "supabase", staleThumbnail = false, diskTransfers = 0;
    let guestBatchName = null;
    let guestAlbumVisible = true, guestUploadsOpen = true, holdGuestState = null;
    await guestPage.route(guestUrl, route => route.fulfill({
      body: '<!DOCTYPE html><html data-guest-page><body><div id="guestPhotos" class="guest-photo-sharing hidden"></div></body></html>',
      contentType: "text/html",
    }));
    await guestPage.route(new URL(failedThumb, api).href, route => route.fulfill({ status: 404, body: "Unavailable" }));
    await guestPage.route(diskUploadUrl, route => {
      const headers = {
        "access-control-allow-origin": "https://pages.example",
        "access-control-allow-methods": "PUT",
        "access-control-allow-headers": "apikey, content-type",
      };
      const request = route.request();
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      assert.equal(request.method(), "PUT");
      assert.equal(request.headers().authorization, undefined);
      assert.equal(request.headers().apikey, "sb_publishable_test_key");
      assert.equal(request.headers()["content-type"], "image/png");
      const bytes = request.postDataBuffer();
      if (bytes) assert.deepEqual(bytes, mediaBody);
      diskTransfers++;
      return route.fulfill({ status: 204, headers });
    });
    await guestPage.route(api, async route => {
      const headers = {
        "access-control-allow-origin": "https://pages.example",
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "apikey, content-type",
      };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const body = route.request().postDataJSON();
      guestCalls.push(body);
      assert.equal(body.code, guestCode);
      assert.equal(route.request().headers().authorization, undefined);
      let result;
      if (body.action === "state") result = {
        settings: { ...state, uploadsOpen: guestUploadsOpen, guestAlbumVisible,
          albumPreferences: { showPhotographer: true, allowDownloads: true, allowCaptions: true },
          uploadPreferences: { guestConcurrency: 3, maxBytes: 8388608, convertHeic: true, resizeOversized: true },
          storagePlan: {
          providers: [guestProvider], primary: guestProvider, approach: "keep", targets: [],
        } }, remaining: 7 - guestReservations.size, primaryGuestId, photographers: guestPhotographers,
        photos: guestAlbumVisible ? [{ ...albumPhoto, thumbnailUrl: staleThumbnail ? failedThumb : albumPhoto.thumbnailUrl },
          legacyAlbumPhoto,
          { ...extraPhotos[1], deletePending: true },
          { ...extraPhotos[0], name: "Passed to review.png", status: "pending" }] : [],
      };
      if (body.action === "state" && holdGuestState) {
        const hold = holdGuestState;
        holdGuestState = null;
        hold.requested.resolve();
        await hold.release.promise;
      }
      if (body.action === "reserve") {
        assert.match(body.name, /^photo-\d+\.png$/, "guest requests hide local filenames");
        const name = guestProvider === "disk" ? "guest-disk-upload" :
          guestBatchName ? `guest-${guestBatchName}-${body.name}` : "guest-upload";
        const number = body.name.match(/(\d+)\.png$/)[1];
        const id = `00000000-0000-4000-8000-${number.padStart(12, "0")}`;
        assert.equal(guestReservations.has(id), false, `unexpected second reservation for ${id}`);
        guestUploadIds.set(`guest/${name}`, id);
        guestReservations.add(id);
        const receiptToken = createGuestReceipt(id);
        result = guestProvider === "disk"
          ? { id, receiptToken, uploadType: "disk", uploadUrl: diskUpload, method: "PUT" }
          : { id, receiptToken, uploadType: "supabase", bucket: "rsvp-photos", path: `guest/${name}`, token: "fixture-upload" };
      }
      if (body.action === "finish") {
        assert.equal(guestReservations.has(body.id), true);
        if (body.id === guestUploadIds.get("guest/guest-disk-upload")) assert.equal(diskTransfers, 1);
        if (guestFinishGates.has(body.id)) await guestFinishGates.get(body.id).promise;
        guestUploadsFinished.push(body.id);
        result = { ok: true };
      }
      if (["guest-edit-photographer", "guest-delete"].includes(body.action)) {
        assert.equal(guestUploadsFinished.includes(body.id), true);
        assert.equal(body.receiptToken, createGuestReceipt(body.id));
        if (body.action === "guest-delete") {
          assert.equal(body.permanent, true);
          assert.equal(guestReservations.delete(body.id), true);
        }
        result = { ok: true };
      }
      assert(result, JSON.stringify(body));
      return route.fulfill({ json: result, headers });
    });
    await guestPage.goto(guestUrl);
    await instrumentPhotoTransfers(guestPage, { hold: false, diskUploadUrl });
    await guestPage.addStyleTag({ path: path.join(siteRoot, "css/app.css") });
    await guestPage.addScriptTag({ content: `
      window.RSVP_CONFIG = { supabaseUrl: "https://db.example", supabaseKey: "sb_publishable_test_key" };
      window.RSVP_I18N = { t: value => value, language: "en" };
      window.supabase = { createClient: () => ({}) };
    ` });
    for (const name of ["core.js", "inline-ui.js", "photo-album.js", "photo-sharing-edge.js", "guest-photo-albums.js", "guest-photo-sharing.js"])
      await guestPage.addScriptTag({ content: source(name) });
    await guestPage.evaluate(({ messages, guestCode }) => {
      const household = { id: "guest-household" };
      const t = (key, params = {}) => (messages[key.replace(/^interface\.messages\./, "")] || key)
        .replace(/\{(\w+)\}/g, (match, name) => params[name] ?? match);
      window.RSVP_GUEST_PHOTO_SHARING.create({
        host: document.getElementById("guestPhotos"), t, getHousehold: () => household, getLanguage: () => "en",
        getEventTimezone: () => "Atlantic/Faroe",
      });
      window.RSVP_PHOTO_SHARING.activateInvitation(guestCode, household.id);
    }, { messages, guestCode });
    const guestTileSelector = `.guest-photo-album-entry[data-photo-id="${albumPhoto.id}"]`;
    const guestTile = guestPage.locator(guestTileSelector);
    await guestTile.waitFor();
    const sharing = guestPage.locator("#guestPhotos");
    const guestAlbum = sharing.locator(".guest-photo-album");
    const guestUpload = sharing.locator(".guest-photo-upload");
    const allPhotosTab = sharing.getByRole("tab", { name: "All photos", exact: true });
    const uploadTab = sharing.getByRole("tab", { name: "Upload photos", exact: true });
    const choosePhotos = guestPage.getByRole("button", { name: "Choose photos", exact: true });
    assert.equal(await sharing.locator(".panel").count(), 1, "the gallery and uploads share one panel");
    assert.equal(await sharing.getByRole("heading", { name: "Photo Sharing", exact: true }).count(), 1);
    assert.equal(await sharing.getByRole("tab").count(), 2, "no empty Albums tab without named albums");
    assert.equal(await allPhotosTab.getAttribute("aria-selected"), "true");
    assert.equal(await choosePhotos.isVisible(), false);
    await uploadTab.press("Enter");
    await choosePhotos.waitFor();
    assert.equal(await guestAlbum.isVisible(), false);
    assert.equal(await guestUpload.getByRole("heading", { name: "Share your photos of the day" }).count(), 0);
    assert.equal(await guestUpload.getByText("Photos start uploading as soon as you choose them.", { exact: true }).isVisible(), true);
    const guestUsage = remaining => guestUpload.getByText(
      `${state.maxPerHousehold - remaining} of ${state.maxPerHousehold} photos shared by your household`, { exact: true });
    assert.equal(await guestUsage(7).isVisible(), true);
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(await uploadTab.getAttribute("aria-selected"), "true", "a refresh keeps the upload tab selected");
    await allPhotosTab.press("Enter");
    await guestTile.waitFor();
    assert.equal(await choosePhotos.isVisible(), false, "switching to All photos hides the picker");
    const guestProviderStatus = await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.getProviderStatus("disk"));
    assert.equal(guestProviderStatus.ok, false);
    assert.equal(guestCalls.some(call => call.action === "provider-status"), false);
    assert.equal(await guestPage.locator(".guest-photo-album-entry").count(), 2,
      "the guest album excludes photos awaiting review or deletion");
    assert.equal(await guestAlbum.getByText("Group by", { exact: true }).count(), 0);
    assert.deepEqual(await guestAlbum.getByRole("heading", { name: /June 2026/ }).allTextContents(),
      ["21 June 2026", "20 June 2026"], "uploads straddling event midnight form separate groups without a menu");
    assert.equal(await guestTile.locator("img").getAttribute("src"), thumbnailUrl);
    await guestTile.getByRole("button").click();
    const guestZoom = guestPage.getByRole("dialog", { name: "Preview", exact: true });
    const photoDetails = guestZoom.locator(".photo-viewer-review-details");
    const detailLabels = ["Photographer", "Date taken"];
    const detailValues = ["Iris", "12 June 2026"];
    assert.equal(await guestZoom.getByRole("img", { name: "Preview", exact: true }).getAttribute("src"), mediaUrl);
    assert.deepEqual(await photoDetails.locator("dt").allTextContents(), detailLabels);
    assert.deepEqual(await photoDetails.locator("dd").allTextContents(), detailValues);
    assert.equal(await guestZoom.getByText(albumPhoto.name, { exact: true }).count(), 0);
    assert.equal(await guestZoom.getByText("Action", { exact: true }).isVisible(), false);
    assert.equal(await guestZoom.getByRole("link", { name: "Download" }).getAttribute("download"), albumPhoto.name);
    assert.equal(await guestZoom.getByRole("link", { name: "Download" }).getAttribute("href"), new URL(albumPhoto.downloadUrl, api).href);
    await guestZoom.getByRole("button", { name: "Next" }).click();
    assert.deepEqual(await photoDetails.locator("dd").allTextContents(), ["—"],
      "opening an older photo clears attribution and does not substitute its upload date");
    assert.equal(await guestZoom.getByText(legacyAlbumPhoto.name, { exact: true }).count(), 0);
    await guestZoom.getByRole("button", { name: "Previous" }).click();
    assert.deepEqual(await photoDetails.locator("dd").allTextContents(), detailValues);
    await guestZoom.getByRole("button", { name: "Close" }).click();
    staleThumbnail = true;
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(await allPhotosTab.getAttribute("aria-selected"), "true", "renewing links keeps the gallery selected");
    await guestPage.waitForFunction(({ selector, expected }) => {
      const image = document.querySelector(selector + " img");
      return image?.src === expected && image.naturalWidth === 1;
    }, { selector: guestTileSelector, expected: mediaUrl });
    await guestTile.getByRole("button").click();
    await guestZoom.waitFor();
    const beforeSubmission = { requested: Promise.withResolvers(), release: Promise.withResolvers() };
    holdGuestState = beforeSubmission;
    const oldGuestRefresh = guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    try {
      await beforeSubmission.requested.promise;
      const existingStateRequests = guestCalls.filter(call => call.action === "state").length;
      guestAlbumVisible = false;
      guestUploadsOpen = false;
      await guestPage.evaluate(async () => {
        window.RSVP_PHOTO_SHARING.rsvpSubmitted();
        await window.RSVP_PHOTO_SHARING.refresh();
      });
      assert.equal(guestCalls.filter(call => call.action === "state").length, existingStateRequests + 1,
        "submission starts an access refresh without waiting for the old state request");
      assert.equal(await guestTile.count(), 0, "the previous RSVP stage’s album is removed");
      assert.equal(await guestZoom.isVisible(), false, "an open preview closes when album access ends");
    } finally {
      beforeSubmission.release.resolve();
      await oldGuestRefresh;
    }
    assert.equal(await guestTile.count(), 0, "an older response cannot restore revoked album access");
    assert.equal(await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.getSettings().uploadsOpen), false,
      "an older response cannot reopen uploads after submission");
    assert.equal(await choosePhotos.isVisible(), false);
    guestUploadsOpen = true;
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(await sharing.getByRole("tab").count(), 0, "an upload-only invitation needs no tab switcher");
    assert.equal(await choosePhotos.isVisible(), true);
    assert.equal(await choosePhotos.isEnabled(), true,
      "guest uploads can reopen independently of the album");
    assert.equal(await guestTile.count(), 0);
    const sessionHeading = guestPage.getByRole("heading", { name: "Uploads this session", exact: true });
    const guestRows = guestPage.locator("[data-guest-photo-upload]");
    const guestRow = index => guestRows.nth(index);
    const receipt = index => guestRow(index).getByText("Received for review", { exact: true });
    const batchLabel = "Photographer for next upload";
    const batchPhotographer = guestPage.getByRole("combobox", { name: batchLabel, exact: true });
    const photoPhotographer = number => guestPage.getByRole("combobox", { name: `Taken by · Photo ${number}`, exact: true });
    const guestPicker = guestPage.locator("input[type=file]");
    const chooseWhenReady = () => choosePhotos.and(guestPage.locator(":enabled")).waitFor();
    assert.equal(await batchPhotographer.inputValue(), primaryGuestId, "the primary contact defaults even if not first");
    assert.equal(await guestPage.getByText("Taken by", { exact: true }).count(), 0);
    const chooseBounds = await choosePhotos.boundingBox();
    const photographerBounds = await batchPhotographer.boundingBox();
    const labelBounds = await guestPage.getByText(batchLabel, { exact: true }).boundingBox();
    assert(labelBounds.y + labelBounds.height <= photographerBounds.y, "the batch label sits above the picker");
    assert(photographerBounds.y + photographerBounds.height <= chooseBounds.y, "the phone picker precedes Choose photos");
    assert.equal(Math.round(photographerBounds.width), Math.round(chooseBounds.width), "the phone controls align");
    assert(await batchPhotographer.evaluate((select, button) =>
      Boolean(select.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING), await choosePhotos.elementHandle()),
      "the photographer also comes first in keyboard order");
    const [chooser] = await Promise.all([guestPage.waitForEvent("filechooser"), choosePhotos.click()]);
    await chooser.setFiles(files[0]);
    await sessionHeading.waitFor();
    await receipt(0).waitFor();
    await chooseWhenReady();
    assert.equal(await guestUsage(6).isVisible(), true, "the household counter updates after an automatic upload");
    assert.equal(await guestPage.getByRole("button", { name: "Share selected photos" }).count(), 0,
      "a real invitation uploads on file selection");
    const firstGuestThumbnail = await guestRow(0).locator("img").getAttribute("src");
    assert.match(firstGuestThumbnail, /^blob:/, "the upload list uses a local preview");
    await guestPage.waitForFunction(() =>
      document.querySelector("[data-guest-photo-upload] img")?.naturalWidth > 0);
    const firstGuestUpload = guestUploadIds.get("guest/guest-upload");
    assert.deepEqual(guestUploadsFinished, [firstGuestUpload]);
    assert.equal(await photoPhotographer(1).inputValue(), primaryGuestId);
    await batchPhotographer.selectOption(otherGuestId);
    guestProvider = "disk";
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await guestPicker.setInputFiles(files[0]);
    await receipt(1).waitFor();
    await chooseWhenReady();
    const diskGuestUpload = guestUploadIds.get("guest/guest-disk-upload");
    assert.deepEqual(guestUploadsFinished, [firstGuestUpload, diskGuestUpload]);
    assert.deepEqual(guestCalls.filter(call => call.action === "reserve").map(call => call.photographerId),
      [primaryGuestId, otherGuestId]);
    assert.equal(await photoPhotographer(1).inputValue(), primaryGuestId, "a new batch leaves the earlier credit intact");
    assert.equal(await photoPhotographer(2).inputValue(), otherGuestId);
    assert.deepEqual(await guestPage.evaluate(() => window.fixtureDiskUploads), [[...mediaBody]]);
    assert.deepEqual(guestCalls.filter(call => call.action !== "state").map(call => call.action),
      ["reserve", "finish", "reserve", "finish"]);

    guestProvider = "supabase";
    guestBatchName = "parallel";
    const parallelStart = guestCalls.length;
    await guestPage.evaluate(() => {
      window.holdPhotoTransfers = true;
      return window.RSVP_PHOTO_SHARING.refresh();
    });
    const transfers = () => guestPage.evaluate(() => window.pendingFixtureTransfers.size);
    const progress = index => guestRow(index).getByRole("progressbar");
    const failed = index => guestRow(index).getByRole("button", { name: /^Retry upload/ });
    const completeGuestTransfer = (path, fail = false) => guestPage.evaluate(
      ({ path, fail }) => window.completeFixtureTransfer(path, fail), { path, fail },
    );
    await guestPicker.setInputFiles(files.slice(0, 4));
    for (const index of [2, 3, 4]) {
      await guestRow(index).and(guestPage.locator('[data-upload-phase="uploading"]')).waitFor();
      await progress(index).waitFor();
    }
    await guestRow(5).and(guestPage.locator('[data-upload-phase="queued"]')).waitFor();
    assert.equal(await transfers(), 3);
    const startedPaths = await guestPage.evaluate(() => window.fixtureTransfers);
    const orderByPhotoNumber = (first, second) =>
      Number(first.match(/(\d+)\.png$/)[1]) - Number(second.match(/(\d+)\.png$/)[1]);
    const [firstPath, failedPath, thirdPath] = startedPaths.sort(orderByPhotoNumber);
    await guestPage.evaluate(({ path, loaded }) => window.advanceFixtureTransfer(path, loaded),
      { path: firstPath, loaded: partialBytes });
    await guestRow(2).getByText(`Uploading… · ${partialPercent}%`, { exact: true }).waitFor();
    assert.equal(await guestRow(2).locator(".guest-photo-transfer-bytes").textContent(), partialReadout);
    assert.equal(await progress(2).evaluate(bar => bar.value), 100 * partialBytes / mediaBody.length);
    assert.equal(await progress(4).getAttribute("value"), null, "each guest photo has independent byte progress");
    await completeGuestTransfer(failedPath, true);
    await guestRow(3).and(guestPage.locator('[data-upload-phase="failed"]')).waitFor();
    await guestRow(5).and(guestPage.locator('[data-upload-phase="uploading"]')).waitFor();
    const fourthPath = await guestPage.evaluate(() => window.fixtureTransfers.at(-1));
    await completeGuestTransfer(fourthPath);
    await receipt(5).waitFor();
    const guestVerification = Promise.withResolvers();
    guestFinishGates.set(guestUploadIds.get(firstPath), guestVerification);
    await completeGuestTransfer(firstPath);
    await guestRow(2).getByText("Verifying…", { exact: true }).waitFor();
    assert.equal(await progress(2).evaluate(bar => bar.value), 100);
    assert.equal(await guestRow(2).getByText("Received for review").count(), 0, "sent is distinct from received");
    guestVerification.resolve();
    await completeGuestTransfer(thirdPath);
    await chooseWhenReady();

    guestBatchName = "later";
    await batchPhotographer.selectOption(primaryGuestId);
    await guestPicker.setInputFiles(files[4]);
    await guestRow(6).and(guestPage.locator('[data-upload-phase="uploading"]')).waitFor();
    const laterPath = await guestPage.evaluate(() => window.fixtureTransfers.at(-1));
    await completeGuestTransfer(laterPath);
    await receipt(6).waitFor();
    await choosePhotos.waitFor({ state: "hidden" });
    assert(await guestPage.getByRole("heading", { name: "Your household has reached its photo limit." }).isVisible());
    assert(await guestPage.locator(".guest-photo-allowance").isHidden());
    assert.equal(await guestRows.count(), 7, "the household allowance keeps the existing session list visible");
    assert.equal(await guestRow(0).locator("img").getAttribute("src"), firstGuestThumbnail,
      "later uploads retain the original receipt and its local preview");
    await guestPage.setViewportSize({ width: 320, height: 844 });
    assert.equal(await guestPage.evaluate(() => document.documentElement.scrollWidth), 320,
      "a receipt with a thumbnail and Retry fits a narrow phone");

    await failed(3).press("Enter");
    await progress(3).waitFor();
    assert.equal(await guestRow(3).evaluate(row => row.contains(document.activeElement)), true,
      "keyboard Retry keeps focus in the affected receipt while the button is hidden");
    assert.equal(await transfers(), 1);
    await completeGuestTransfer(failedPath);
    await receipt(3).waitFor();
    await guestPage.getByText("Photos shared with the organizers (1).", { exact: true }).waitFor();
    const expectedGuestPaths = [firstPath, failedPath, thirdPath, fourthPath, laterPath].sort();
    const expectedGuestIds = expectedGuestPaths.map(path => guestUploadIds.get(path)).sort();
    const parallelCalls = guestCalls.slice(parallelStart);
    assert.equal(parallelCalls.filter(call => call.action === "reserve").length,
      expectedGuestIds.length, "the earlier failed photo retries its existing reservation after a later batch");
    assert.deepEqual(parallelCalls.filter(call => call.action === "finish").map(call => call.id).sort(),
      expectedGuestIds, "each guest photo is finalized exactly once");
    const guestAttempts = await guestPage.evaluate(() => window.fixtureTransfers);
    assert.deepEqual(guestAttempts.sort(), [...expectedGuestPaths, failedPath].sort(),
      "only the failed guest photo is transferred again");
    assert.equal(await photoPhotographer(4).inputValue(), otherGuestId, "retry uses the original batch credit");
    assert.equal(await photoPhotographer(7).inputValue(), primaryGuestId, "the later batch uses the updated batch credit");
    await guestPage.getByText("Photos shared with the organizers (1).", { exact: true }).waitFor({ state: "hidden", timeout: 6500 });
    assert.equal(await receipt(3).isVisible(), true, "the success message disappears without clearing the receipt");

    await photoPhotographer(1).selectOption(otherGuestId);
    await photoPhotographer(1).and(guestPage.locator(":enabled")).waitFor();
    assert.equal(await photoPhotographer(1).inputValue(), otherGuestId);
    assert.equal(await photoPhotographer(7).inputValue(), primaryGuestId);
    assert.deepEqual(guestCalls.filter(call => call.action === "guest-edit-photographer").map(call => [call.id, call.photographerId]),
      [[firstGuestUpload, otherGuestId]], "changing a single receipt edits that photo only");

    const deletePhoto = guestPage.getByRole("button", { name: "Delete photo · Photo 1", exact: true });
    const deleteDialog = guestPage.getByRole("dialog", { name: "Delete Photo 1?", exact: true });
    await deletePhoto.click();
    await deleteDialog.waitFor();
    const mobileDeleteBounds = await deleteDialog.boundingBox();
    assert(mobileDeleteBounds.y + mobileDeleteBounds.height > 820, "the phone confirmation sits near the bottom");
    await deleteDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await deletePhoto.isVisible(), true);
    assert.equal(guestCalls.filter(call => call.action === "guest-delete").length, 0, "cancel keeps the original");
    await guestPage.setViewportSize({ width: 1040, height: 844 });
    await deletePhoto.click();
    await deleteDialog.waitFor();
    const desktopDeleteBounds = await deleteDialog.boundingBox();
    assert(desktopDeleteBounds.y > 200 && desktopDeleteBounds.y < 425, "the desktop confirmation is centered");
    await deleteDialog.getByRole("button", { name: "Delete photo", exact: true }).click();
    await deletePhoto.waitFor({ state: "hidden" });
    await chooseWhenReady();
    await guestPage.getByText("1 photo left to share", { exact: true }).waitFor();
    const desktopPicker = await batchPhotographer.boundingBox();
    const desktopChoose = await choosePhotos.boundingBox();
    assert(desktopPicker.x + desktopPicker.width <= desktopChoose.x, "the desktop picker precedes Choose photos");
    assert.equal(await guestRows.count(), 6, "only the deleted receipt disappears");
    assert.equal(await photoPhotographer(2).inputValue(), otherGuestId);
    assert.deepEqual(guestCalls.filter(call => call.action === "guest-delete").map(call => call.id), [firstGuestUpload]);
    guestAlbumVisible = true;
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await allPhotosTab.click();
    assert.equal(await guestPage.locator(".guest-photo-album-entry").count(), 2,
      "the guest album remains separate from this session's uploads");
    await uploadTab.click();
    await receipt(5).waitFor();
    guestPhotographers = [photographers[0]];
    guestBatchName = "single";
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(await guestPage.getByRole("combobox").count(), 0, "one guest needs no photographer selectors");
    assert.equal(await guestPage.getByText(batchLabel).isVisible(), false);
    await guestPicker.setInputFiles(files[0]);
    await progress(6).waitFor();
    await guestPage.waitForFunction(() => window.pendingFixtureTransfers.size === 1);
    await allPhotosTab.click();
    assert.equal(await sessionHeading.isVisible(), false);
    await completeGuestTransfer(await guestPage.evaluate(() => window.fixtureTransfers.at(-1)));
    await guestRow(6).and(guestPage.locator('[data-upload-phase="uploaded"]')).waitFor({ state: "attached" });
    assert.equal(await allPhotosTab.getAttribute("aria-selected"), "true", "upload completion keeps the guest browsing");
    await uploadTab.click();
    await receipt(6).waitFor();
    assert.equal(await choosePhotos.isVisible(), false, "the upload tab keeps receipts available at the limit");
    assert.equal(guestCalls.filter(call => call.action === "reserve").at(-1).photographerId, otherGuestId,
      "the sole guest is credited automatically even if the earlier primary guest differs");
    assert.equal(await guestPage.getByRole("combobox").count(), 0);
    assert.equal(await guestPage.getByRole("button", { name: "Delete photo · Photo 8", exact: true }).count(), 1);
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.activateInvitation());
    await sessionHeading.waitFor({ state: "hidden" });
    assert.equal(await guestRows.count(), 0, "leaving the invitation clears its local receipts");
    assert.equal(await sharing.getByRole("tab").count(), 0, "leaving the invitation removes the photo tabs");
    assert.equal(await guestTile.count(), 0, "leaving the invitation removes the gallery");

    assert.deepEqual(errors, []);
    console.log("PASS Edge photos: Storage provider panels, bucket and Google storage usage, disk checks, Drive connection and scan, guest access and storage plan settings, uploads, organizer photo preparation, thumbnails, media review and bulk actions.");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
