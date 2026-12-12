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
  <main id="adminApp" class="site-width"><div id="settings"></div><div id="photoGuestSettings"></div>
    <section id="photoReviewHost"></section></main>`;
const site = "https://pages.example/";
const api = "https://db.example/functions/v1/photo-sharing";
const drivePhoto = {
  id: "synthetic-drive-photo", name: "Drive upload.png", mode: "drive-only", status: "pending",
  householdId: "household-rowan", householdName: "Rowan household", guestName: "Iris Rowan",
  takenAt: "2026-06-12T12:40:00", metadataRevision: 0, comment: "",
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
  },
];
const mediaUrl = new URL(drivePhoto.url, api).href;
const thumbnailUrl = new URL(drivePhoto.thumbnailUrl, api).href;
const mediaBody = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGYAAAKKAQTVKY8NAAAAAElFTkSuQmCC", "base64",
);
const clientsUrl = "https://console.cloud.google.com/auth/clients";
const consentUrl = "https://www.google.com/device";
const usageUrl = "https://supabase.com/dashboard/org/_/usage";
const code = "TEST-1234";
const messages = require("../locales/en/interface.json").messages;
const state = { mode: "supabase", uploadsOpen: false, guestAlbumVisible: false, maxPerHousehold: 10, driveFolder: null,
  manualOrder: [] };
const calls = [];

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
        if (++settingsSaveAttempts === 1) {
          await firstSettingsSave.promise;
          return route.fulfill({ status: 503, json: { error: "unavailable" }, headers });
        }
        Object.assign(state, body.settings);
        result = { ok: true, settings: { ...state } };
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
      if (body.action === "approve") {
        if (body.id === "synthetic-arch" && ++archApprovalAttempts === 1) {
          await firstApproval.promise;
          return route.fulfill({ status: 503, json: { error: "unavailable" }, headers });
        }
        reviewPhotos = reviewPhotos.map(photo => photo.id === body.id ? { ...photo, status: "approved" } : photo);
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
          storageLocation: body.provider, movePendingCleanup: pendingCleanup,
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
    await page.goto(site);
    await page.addStyleTag({ path: path.join(siteRoot, "css/app.css") });
    await page.addScriptTag({ content: `
      window.RSVP_CONFIG = {
        supabaseUrl: "https://db.example", supabaseKey: "sb_publishable_test_key",
      };
      window.RSVP_I18N = { t: value => value, language: "en" };
      window.fixtureTransfers = [];
      window.supabase = {
        createClient: () => ({
          auth: { getSession: async () => ({ data: { session: { access_token: "test-token" } } }) },
          storage: { from: () => ({
            uploadToSignedUrl: path => new Promise(resolve => {
              window.fixtureTransfers.push(path);
              window.completeFixtureTransfer = (fail = false) => resolve({ error: fail ? new Error("Fixture storage unavailable") : null });
            }),
          }) },
        }),
      };
    ` });
    for (const name of ["core.js", "inline-ui.js", "admin-search.js", "photo-album.js", "photo-sharing-edge.js",
      "admin-activity.js", "admin-photo-review.js", "admin-photo-sharing.js"])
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
      const activity = window.RSVP_ADMIN_ACTIVITY.create({
        R, T, host: document.getElementById("adminActivity"),
        navigate(source) { if (source === "photos") reviewHost.hidden = false; },
      });
      let canEditPhotoSettings = true;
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
        photoSharing, settingsHost, guestOptionsHost, reviewHost,
        getHouseholdName: id => id === "household-rowan" ? "Canonical Rowan household" : "",
        onQueueChange: counts => activity.update("photos", counts),
      });
      window.setFixturePhotoSettingsEditable = editable => {
        canEditPhotoSettings = editable;
        view.render({ settings: true, guestOptions: true, review: true });
      };
      window.openFixturePhotoProvider = { disk: view.openLocalSetup, drive: view.openDrive };
      window.renderFixtureReview = () => view.render({ review: true });
      view.render({ settings: true, guestOptions: true, review: true });
      await photoSharing.refresh();
    }, messages);

    const review = page.locator("#photoReviewHost");
    const headerActivity = page.locator("#adminActivityToggle");
    const headerCount = label => headerActivity.getByText(label, { exact: true });
    const activityMessage = message => review.locator(".photo-review-notice")
      .and(page.getByText(message, { exact: true }));
    const upload = review.getByRole("button", { name: "Upload photos", exact: true });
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
    await layoutButton("Grid view").click();

    const picker = review.locator("input[type=file]");
    const uploadRows = review.locator("[data-photo-upload]");
    const files = ["organizer-one.png", "organizer-two.png"]
      .map(name => ({ name, mimeType: "image/png", buffer: mediaBody }));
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
      } else await menu.getByText(label, { exact: true }).click();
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
    await chooseViewOption("sort", "Date/time");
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
    await review.getByRole("button", { name: "Select", exact: true }).click();
    await rowanGroup.getByRole("checkbox", { name: "Select all photos in Rowan household" }).check();
    assert.equal(await rowanGroup.locator("[data-photo-id] input:checked").count(), 2);
    const layoutToggle = photosBox.getByRole("button", { name: "List view", exact: true });
    assert.equal(await layoutToggle.locator("svg").count(), 1);
    assert.equal((await layoutToggle.textContent()).trim(), "", "the view switch is an icon-only toggle");
    assert.equal(await photosBox.getByRole("button", { name: "Grid view", exact: true }).count(), 0);
    await layoutToggle.click();
    await photosBox.getByRole("button", { name: "Grid view", exact: true }).waitFor();
    assert.equal(await layoutToggle.count(), 0, "one switch renames itself for the other layout");
    assert.deepEqual(await rowanGroup.getByRole("columnheader").allTextContents(),
      ["Thumb", "Household", "Guest", "Date taken", "Storage", "Status", "Select"]);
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
    for (const text of ["Rowan household", "Iris Rowan", "Pending"])
      await rowFor(drivePhoto.id).getByText(text, { exact: true }).waitFor();
    for (const text of ["Oak household", "Marin Oak", "Approved"])
      await rowFor("synthetic-flowers").getByText(text, { exact: true }).waitFor();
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
    assert.equal(await review.locator("[data-photo-id] input:checked").count(), 2,
      "changing layout and group retains the selected photos");
    const selection = photosBox.locator(".photo-sharing-bulk-bar");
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
      return photos.length === 2 && [...photos].every(photo => photo.textContent.includes("Approved"));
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
    await activityMessage("Deleting photo 1 of 1…").waitFor();
    firstDelete.resolve();
    await rowFor("synthetic-arch").waitFor({ state: "detached" });
    await activityMessage("Photos deleted (1).").waitFor();
    assert.deepEqual(deleteCalls(), ["synthetic-arch"]);
    await photosBox.getByRole("button", { name: "Done", exact: true }).click();
    const approvedGroup = photosBox.locator('[data-photo-group="approved"]');
    assert.deepEqual(await approvedGroup.getByRole("columnheader").allTextContents(),
      ["Thumb", "Household", "Guest", "Date taken", "Storage", "Status", "Action"]);
    const approvedPhoto = rowFor("synthetic-flowers");
    const hide = approvedPhoto.getByRole("button", { name: "Hide from album", exact: true });
    const trash = approvedPhoto.getByRole("button", { name: "Delete", exact: true });
    for (const control of [hide, trash]) {
      assert.equal(await control.locator("svg").evaluate(icon => icon.getBoundingClientRect().width), 16,
        "the photo glyph uses the invitation icon size");
      assert.equal((await control.boundingBox()).width, 44, "photo icons retain a phone-sized touch target");
    }
    await page.setViewportSize({ width: 1280, height: 920 });
    for (const control of [hide, trash])
      assert.equal((await control.boundingBox()).width <= 32, true,
        "photo row icons use compact invitation control dimensions");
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
    await assertTrashBox(trash);
    await openFlowers.click();
    await preview.getByRole("button", { name: "Hide from album", exact: true }).click();
    const hiddenGroup = photosBox.locator('[data-photo-group="hidden"]');
    const hiddenChip = hiddenGroup.locator('[data-photo-id="synthetic-flowers"]').getByText("Hidden", { exact: true });
    await preview.getByRole("button", { name: "Unhide", exact: true }).waitFor();
    assert.equal(await hiddenChip.getAttribute("data-status"), "hidden");
    await preview.getByRole("button", { name: "Unhide", exact: true }).click();
    await preview.getByRole("button", { name: "Hide from album", exact: true }).waitFor();
    await approvedGroup.locator('[data-photo-id="synthetic-flowers"] [data-status="approved"]').waitFor();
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
    await approvedPhoto.locator('.photo-review-status[data-status="delete-pending"]').waitFor();
    await activityMessage("Deletion pending (1). Retry the deletion from Photos.").waitFor();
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
    await confirmDelete.click();
    await approvedPhoto.waitFor({ state: "detached" });
    await activityMessage("Photos deleted (1).").waitFor();
    assert.deepEqual(deleteCalls(), ["synthetic-arch", "synthetic-flowers", "synthetic-flowers"]);
    await layoutToggle.click();
    await selectPhotos(files);
    const firstUpload = uploadRows.nth(0);
    const secondUpload = uploadRows.nth(1);
    await firstUpload.getByText("Preparing photo 1 of 2…", { exact: true }).waitFor();
    await secondUpload.getByText("Photo 2 of 2 queued", { exact: true }).waitFor();
    await headerCount("2 working").waitFor();
    assert.equal(await uploadRows.count(), 2, "every selected file has its own upload row");
    assert.equal(await firstUpload.evaluate(item => item.classList.contains("photo-review-upload-row")), true,
      "uploads use rows in List view");
    assert.equal(await firstUpload.getByRole("checkbox", { name: /Select/ }).count(), 0,
      "an unfinished upload cannot be selected for moderation");
    await review.evaluate(host => { host.hidden = true; });
    await headerCount("2 working").waitFor();
    await headerActivity.click();
    await page.locator("#adminActivityDetails").getByRole("button", { name: /Photos.*2 working/ }).click();
    await review.waitFor();
    firstReservation.resolve();
    await firstUpload.getByText("Uploading photo 1 of 2…", { exact: true }).waitFor();
    const progress = firstUpload.getByRole("progressbar");
    await progress.waitFor();
    assert.equal(await progress.getAttribute("value"), null, "the mocked transfer reports indeterminate progress");
    await page.evaluate(() => window.renderFixtureReview());
    assert.equal(await progress.isVisible(), true, "the per-photo progress bar survives a review rerender");
    assert.equal(await upload.isDisabled(), true);
    await picker.setInputFiles(files[0]);
    assert.equal(calls.filter(call => call.body.action === "reserve").length, 1, "a second selection cannot start another batch");
    assert.equal(calls.some(call => call.body.action === "finish"), false);
    await page.evaluate(() => window.completeFixtureTransfer());
    await firstUpload.getByText("Verifying photo 1 of 2…", { exact: true }).waitFor();
    firstVerification.resolve();
    const uploadingSecond = review.getByText("Uploading photo 2 of 2…", { exact: true });
    await uploadingSecond.waitFor();
    await headerCount("1 working").waitFor();
    await page.evaluate(() => window.completeFixtureTransfer(true));
    const failedUpload = uploadRows.filter({ hasText: "Photo 2 of 2 failed" });
    const retry = failedUpload.getByRole("button", { name: /^Retry upload/ });
    await retry.waitFor();
    await headerCount("1 needs retry").waitFor();
    await rowFor("organizer-one.png").waitFor();
    await retry.click();
    await uploadingSecond.waitFor();
    assert.deepEqual(await page.evaluate(() => window.fixtureTransfers), ["organizer-one.png", "organizer-two.png", "organizer-two.png"]);
    await page.evaluate(() => window.completeFixtureTransfer());
    await rowFor("organizer-two.png").waitFor();
    await uploadRows.first().waitFor({ state: "detached" });
    await headerActivity.waitFor({ state: "hidden" });
    await upload.and(page.locator(":enabled")).waitFor();
    assert.equal(await retry.isVisible(), false);
    assert.deepEqual(calls.filter(call => call.body.action === "reserve").map(call => call.body.name),
      ["organizer-one.png", "organizer-two.png"], "retry uses the same reservations");
    assert.deepEqual(calls.filter(call => call.body.action === "finish").map(call => call.body.id),
      ["organizer-one.png", "organizer-two.png"], "retry skips the photo that already finished");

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
    await page.evaluate(() => window.completeFixtureTransfer());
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
    await garden.getByRole("button", { name: /^Retry thumbnail/ }).click();
    await headerActivity.waitFor({ state: "hidden" });
    await garden.locator(`img[src="${new URL(gardenThumb, api).href}"]`).waitFor();
    assert.deepEqual(calls.filter(call => call.body.action === "thumbnail-build").map(call => call.body.id),
      ["synthetic-garden", "synthetic-garden"], "retry builds the same photo thumbnail without starting another job");
    assert.equal(await review.locator(".photo-review-activity").count(), 0, "the obsolete Photo activity panel is gone");
    reviewPhotos = reviewPhotos.map(photo => photo.id === "synthetic-garden"
      ? { ...photo, captureChecked: false, takenAt: undefined } : photo);
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    const formattedCapture = await page.evaluate(() => window.RSVP.formatDate("2024-02-29", "en"));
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
    const settingsWrites = () => calls.filter(call => call.body.action === "settings").map(call => call.body.settings);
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
      ["Storage plan", "Google Drive", "Direct Disk", "Supabase Storage"]);
    assert.equal(await photoSettings.getByRole("spinbutton", { name: "Maximum photos per household" }).count(), 0);
    assert.equal(await photoSettings.getByRole("checkbox", { name: "Allow guest uploads" }).count(), 0);
    assert.equal(await photoSettings.getByRole("group", { name: "Show approved photos in the guest album" }).count(), 0);
    await guestOptions.getByRole("heading", { name: "Guest access", exact: true }).waitFor();
    assert.equal(await saveGuest.isDisabled(), true, "guest access Save is disabled with no changes");
    assert.equal(await guestOptions.getByRole("group", { name: "Show approved photos in the guest album" })
      .getByRole("checkbox").count(), 2);
    assert.equal(await withinViewport(guestOptions.locator(".photo-guest-access-form")), true,
      "guest access settings fit the mobile viewport");
    const previewGuestAccess = guestOptions.getByText("Preview guest access", { exact: true });
    const previewStage = name => guestOptions.getByRole("heading", { name, exact: true }).locator("..");
    await previewGuestAccess.click();
    assert.equal(await previewStage("Before submission").getByText("Hidden", { exact: true }).isVisible(), true);
    assert.equal(await previewStage("After submission").getByText("Closed", { exact: true }).isVisible(), true);
    await previewGuestAccess.click();
    assert.equal(await withinViewport(photoTabs), true, "the Storage submenu fits the mobile viewport");
    assert.equal(await photoPanel("Storage plan").isVisible(), true);
    assert.equal(await photoTab("Storage plan").getAttribute("aria-selected"), "true");
    assert.equal(await photoTab("Storage plan").evaluate(tab => tab.tabIndex), 0);
    for (const name of ["Google Drive", "Direct Disk", "Supabase Storage"]) {
      assert.equal(await photoPanel(name).count(), 0, "only the selected submenu panel is exposed");
      assert.equal(await photoTab(name).getAttribute("aria-selected"), "false");
      assert.equal(await photoTab(name).evaluate(tab => tab.tabIndex), -1);
    }
    assert.equal(await photoSettings.getByRole("button", { name: /Edit/ }).count(), 0);
    assert.deepEqual(await storagePlanForm.getByRole("button").allTextContents(), ["Cancel", "Save"]);
    assert.equal(await cancelPlan.isEnabled(), true);
    assert.equal(await storagePlanForm.locator("select").count(), 0);
    assert.equal(await enabledProviders.getByRole("checkbox").count(), 3);
    assert.equal(await storageChoices.getByRole("radio").count(), 3);
    assert.equal(await withinViewport(enabledProviders), true, "the provider choices fit the mobile viewport");
    assert.equal(await withinViewport(storageChoices), true, "the default storage choices fit the mobile viewport");
    assert.equal(await enabledProviders.locator("label").evaluateAll(cards =>
      cards.every(card => card.getBoundingClientRect().height >= 44)), true, "each storage card is a phone-sized target");
    assert.equal(await directDiskProvider.isDisabled(), true, "Direct Disk requires a configured writable disk");
    assert.equal(await defaultStorage("Supabase Storage").isChecked(), true);
    assert.equal(await approach("Keep in default storage").isChecked(), true);
    assert.deepEqual(await savedPlan(), supabaseOnly);
    assert.equal(await savePlanButton.isDisabled(), true, "opening Storage plan leaves Save disabled");
    await page.evaluate(() => window.openFixturePhotoProvider.disk());
    assert.equal(await photoTab("Direct Disk").getAttribute("aria-selected"), "true");
    assert.equal(await photoTab("Direct Disk").evaluate(tab => tab === document.activeElement), true);
    await photoPanel("Direct Disk").getByText("Requires a configured writable disk.", { exact: true }).waitFor();
    assert.equal(await storagePlanForm.isVisible(), false);
    await photoTab("Storage plan").click();

    const supabaseStorage = photoPanel("Supabase Storage");
    const cloudUsageLink = supabaseStorage.getByRole("link", { name: "View Supabase usage", exact: true });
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
    assert.match(await lastDiskCheck.textContent(), /2026/);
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
    await driveProvider.check();
    assert.equal(await savePlanButton.isDisabled(), true, "a Drive destination requires a selected folder");
    await storagePlanForm.getByText("Choose a Drive folder first.").waitFor();
    assert.equal(settingsWrites().length, 0);
    await driveProvider.uncheck();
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
    await driveProvider.check();

    assert.equal(await photoSettings.getByRole("button", { name: "Connect Google Drive" }).count(), 0);
    await page.evaluate(() => window.openFixturePhotoProvider.drive());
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
    assert.equal(await driveProvider.isChecked(), true, "connecting Drive and choosing a folder preserve the storage plan draft");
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
    await photoTab("Google Drive").click();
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
    await moveDialog.getByRole("button", { name: "Cancel" }).click();
    assert.equal(calls.some(call => call.body.action === "move-photos"), false);
    await move.click();
    await moveDialog.getByRole("radio", { name: /^Google Drive/ }).check();
    await applyMove.click();
    await activityMessage("Moving photo 1 of 1 to Google Drive…").waitFor();
    assert.equal(await move.isDisabled(), true);
    firstMove.resolve();
    await activityMessage("Copies verified. Storage cleanup can be retried (1).").waitFor();
    assert.equal(await move.isEnabled(), true, "the verified Drive copy can still have its original removed on a retry");
    await garden.getByText("Supabase original still present", { exact: true }).waitFor();
    assert.deepEqual(await markedStorage("synthetic-garden"), ["Supabase", "Google Drive"]);
    await move.click();
    assert.equal(await moveDialog.getByRole("radio", { name: /^Supabase/ }).isDisabled(), true,
      "the reverse move waits for the pending cleanup");
    await moveDialog.getByRole("radio", { name: /^Google Drive/ }).check();
    await applyMove.click();
    await activityMessage("Photos moved to Google Drive (1).").waitFor();
    assert.deepEqual(await markedStorage("synthetic-garden"), ["Google Drive"]);
    assert.equal(await garden.locator("img").getAttribute("src"), new URL(gardenThumb, api).href);
    assert.equal(await move.isDisabled(), true);
    await selectGarden.check();
    await move.click();
    await moveDialog.getByRole("radio", { name: /^Supabase/ }).check();
    await applyMove.click();
    await activityMessage("Photos moved to Supabase (1).").waitFor();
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
    await activityMessage("Copies removed from Google Drive (1).").waitFor();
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
    await editor.getByLabel("Comment").fill("Discard this draft");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    assert.equal(calls.filter(call => call.body.action === "edit-metadata").length, 0);
    await editDetails.click();
    const metadata = { householdName: "Rowan and Moss", guestName: "Iris Moss", takenAt: "2026-12-24T09:14:23",
      comment: "Organizer review note" };
    await editor.getByLabel("Household", { exact: true }).fill(metadata.householdName);
    await editor.getByLabel("Guest", { exact: true }).fill(metadata.guestName);
    await editor.getByLabel("Date taken", { exact: true }).fill(metadata.takenAt);
    await editor.getByLabel("Comment").fill(metadata.comment);
    await saveDetails.click();
    await editor.waitFor({ state: "hidden" });
    await preview.getByText(metadata.comment, { exact: true }).waitFor();
    await preview.getByText(metadata.guestName, { exact: true }).waitFor();
    assert.deepEqual(calls.find(call => call.body.action === "edit-metadata").body,
      { action: "edit-metadata", id: drivePhoto.id, expectedRevision: 0, metadata });
    assert.equal(await preview.getByRole("link", { name: "Download" }).getAttribute("download"), drivePhoto.name);

    await editDetails.click();
    const draft = editor.getByLabel("Comment");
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
    await editDetails.click();
    await editor.getByLabel("Household", { exact: true }).fill("");
    await draft.fill("");
    await saveDetails.click();
    await editor.waitFor({ state: "hidden" });
    const householdDetail = zoomDetails.locator(":scope > div").filter({ hasText: /^Household/ }).locator("dd");
    assert.equal(await householdDetail.textContent(), "—", "clearing a label suppresses the household fallback");
    assert.equal(await preview.getByText(externalComment, { exact: true }).count(), 0);
    await preview.getByRole("button", { name: "Close", exact: true }).click();
    assert.equal(await row.getByText(metadata.comment, { exact: true }).count(), 0, "comments stay out of the review list");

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
    const guestUploadsFinished = [];
    const albumPhoto = {
      id: "synthetic-approved-album", name: "Album photo.png", mode: "drive-only", status: "approved",
      uploadedAt: "2026-06-20T09:00:00.000Z", url: drivePhoto.url, thumbnailUrl: drivePhoto.thumbnailUrl,
      attribution: { householdName: "Rowan household", guestName: "Iris Rowan", takenAt: "2026-06-12T12:40:00.000Z" },
    };
    const legacyAlbumPhoto = {
      id: "synthetic-older-album", name: "Older album photo.png", mode: "supabase", status: "approved",
      uploadedAt: "2026-06-20T09:00:00.000Z", url: drivePhoto.url,
    };
    let guestProvider = "supabase", staleThumbnail = false, diskTransfers = 0;
    let guestAlbumVisible = true, guestUploadsOpen = true, holdGuestState = null;
    await guestPage.route(guestUrl, route => route.fulfill({
      body: '<!DOCTYPE html><html data-guest-page><body><section id="guestPhotos"></section></body></html>',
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
        settings: { ...state, uploadsOpen: guestUploadsOpen, guestAlbumVisible, storagePlan: {
          providers: [guestProvider], primary: guestProvider, approach: "keep", targets: [],
        } }, remaining: 9,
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
      if (body.action === "reserve") result = guestProvider === "disk"
        ? { id: "guest-disk-upload", uploadType: "disk", uploadUrl: diskUpload, method: "PUT" }
        : { id: "guest-upload", uploadType: "supabase", bucket: "rsvp-photos", path: "guest/upload.png", token: "fixture-upload" };
      if (body.action === "finish") {
        assert.equal(body.id, guestProvider === "disk" ? "guest-disk-upload" : "guest-upload");
        if (guestProvider === "disk") assert.equal(diskTransfers, 1);
        guestUploadsFinished.push(body.id);
        result = { ok: true };
      }
      assert(result, JSON.stringify(body));
      return route.fulfill({ json: result, headers });
    });
    await guestPage.goto(guestUrl);
    // Playwright WebKit does not expose the intercepted PUT body for a File.
    await guestPage.evaluate(url => {
      const fetch = window.fetch.bind(window);
      window.fixtureDiskUploads = [];
      window.fetch = async (target, options) => {
        if (String(target) === url)
          window.fixtureDiskUploads.push(Array.from(new Uint8Array(await options.body.arrayBuffer())));
        return fetch(target, options);
      };
    }, diskUploadUrl);
    await guestPage.addStyleTag({ path: path.join(siteRoot, "css/app.css") });
    await guestPage.addScriptTag({ content: `
      window.RSVP_CONFIG = { supabaseUrl: "https://db.example", supabaseKey: "sb_publishable_test_key" };
      window.RSVP_I18N = { t: value => value, language: "en" };
      window.supabase = { createClient: () => ({ storage: { from: () => ({
        uploadToSignedUrl: async () => ({ error: null }),
      }) } }) };
    ` });
    for (const name of ["core.js", "inline-ui.js", "photo-album.js", "photo-sharing-edge.js", "guest-photo-sharing.js"])
      await guestPage.addScriptTag({ content: source(name) });
    await guestPage.evaluate(({ messages, guestCode }) => {
      const household = { id: "guest-household" };
      const t = (key, params = {}) => (messages[key.replace(/^interface\.messages\./, "")] || key)
        .replace(/\{(\w+)\}/g, (match, name) => params[name] ?? match);
      window.RSVP_GUEST_PHOTO_SHARING.create({
        host: document.getElementById("guestPhotos"), t, getHousehold: () => household, getLanguage: () => "en",
      });
      window.RSVP_PHOTO_SHARING.activateInvitation(guestCode, household.id);
    }, { messages, guestCode });
    const guestTileSelector = `.guest-photo-album-entry[data-photo-id="${albumPhoto.id}"]`;
    const guestTile = guestPage.locator(guestTileSelector);
    await guestTile.waitFor();
    const guestProviderStatus = await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.getProviderStatus("disk"));
    assert.equal(guestProviderStatus.ok, false);
    assert.equal(guestCalls.some(call => call.action === "provider-status"), false);
    assert.equal(await guestPage.locator(".guest-photo-album-entry").count(), 2,
      "the guest album excludes photos awaiting review or deletion");
    assert.equal(await guestTile.locator("img").getAttribute("src"), thumbnailUrl);
    await guestTile.getByRole("button").click();
    const guestZoom = guestPage.getByRole("dialog", { name: "Preview", exact: true });
    const photoDetails = guestZoom.locator(".photo-viewer-review-details");
    const detailLabels = ["Household", "Guest", "Date taken"];
    const detailValues = ["Rowan household", "Iris Rowan", "12 June 2026"];
    assert.equal(await guestZoom.getByRole("img", { name: "Preview", exact: true }).getAttribute("src"), mediaUrl);
    assert.deepEqual(await photoDetails.locator("dt").allTextContents(), detailLabels);
    assert.deepEqual(await photoDetails.locator("dd").allTextContents(), detailValues);
    assert.equal(await guestZoom.getByText(albumPhoto.name, { exact: true }).count(), 0);
    assert.equal(await guestZoom.getByText("Action", { exact: true }).isVisible(), false);
    assert.equal(await guestZoom.getByRole("link", { name: "Download" }).getAttribute("download"), albumPhoto.name);
    await guestZoom.getByRole("button", { name: "Next" }).click();
    assert.deepEqual(await photoDetails.locator("dd").allTextContents(), ["—", "—", "—"],
      "opening an older photo clears attribution and does not substitute its upload date");
    assert.equal(await guestZoom.getByText(legacyAlbumPhoto.name, { exact: true }).count(), 0);
    await guestZoom.getByRole("button", { name: "Previous" }).click();
    assert.deepEqual(await photoDetails.locator("dd").allTextContents(), detailValues);
    await guestZoom.getByRole("button", { name: "Close" }).click();
    staleThumbnail = true;
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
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
    const choosePhotos = guestPage.getByRole("button", { name: "Choose photos", exact: true });
    assert.equal(await choosePhotos.isVisible(), false, "an older response cannot reopen uploads after submission");
    guestUploadsOpen = true;
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(await guestPage.getByRole("button", { name: "Choose photos", exact: true }).isEnabled(), true,
      "guest uploads can reopen independently of the album");
    assert.equal(await guestTile.count(), 0);
    await guestPage.locator("input[type=file]").setInputFiles(files[0]);
    await guestPage.getByRole("button", { name: "Share selected photos" }).click();
    await guestPage.getByText("Photos shared with the organizers (1).", { exact: true }).waitFor();
    assert.deepEqual(guestUploadsFinished, ["guest-upload"]);
    guestProvider = "disk";
    await guestPage.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await guestPage.locator("input[type=file]").setInputFiles(files[0]);
    await guestPage.getByRole("button", { name: "Share selected photos" }).click();
    await guestPage.getByText("Photos shared with the organizers (1).", { exact: true }).waitFor();
    assert.deepEqual(guestUploadsFinished, ["guest-upload", "guest-disk-upload"]);
    assert.deepEqual(await guestPage.evaluate(() => window.fixtureDiskUploads), [[...mediaBody]]);
    assert.deepEqual(guestCalls.filter(call => call.action !== "state").map(call => call.action),
      ["reserve", "finish", "reserve", "finish"]);

    assert.deepEqual(errors, []);
    console.log("PASS Edge photos: Storage provider panels, bucket and Google storage usage, disk checks, Drive connection and scan, guest access and storage plan settings, uploads, thumbnails, media review and bulk actions.");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
