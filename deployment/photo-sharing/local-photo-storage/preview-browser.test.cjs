const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { readdir, readFile, writeFile, mkdtemp, rm } = require("node:fs/promises");
const { request } = require("node:http");
const { createServer: createHttpsServer } = require("node:https");
const { tmpdir } = require("node:os");
const { join, resolve, extname } = require("node:path");
const { once } = require("node:events");
const { Readable } = require("node:stream");
const { test } = require("node:test");
const { chromium } = require("playwright");
const { createFoodHarness } = require("../../../tests/helpers/food-browser-harness.cjs");
const { createPhotoServer } = require("./server.cjs");

const repo = resolve(__dirname, "../../..");
const token = "synthetic-test.claim.signature";
const household = "33333333-3333-4333-8333-333333333333";
const eventName = "Example celebration";
const eventTimezone = "Europe/London";
const venues = [
  {
    id: "venue-a",
    name: "Example Assembly Hall",
    address: "12 Orchard Road",
    map_url: "https://example.test/maps/assembly",
    welcome_en: "Can you attend?",
  },
  { id: "venue-b", name: "Example Garden Room", address: "18 Garden Lane", map_url: "https://example.test/maps/garden" },
  { id: "venue-c", name: "Example Riverside Pavilion", address: "24 Riverside Walk", map_url: "https://example.test/maps/riverside" },
];
const sessions = [
  {
    id: "session-a",
    name: "Celebration",
    location_id: venues[0].id,
    description: "Please reply for each guest in your household.",
  },
  { id: "session-b", name: "Garden reception", location_id: venues[1].id },
  { id: "session-c", name: "Riverside brunch", location_id: venues[2].id },
];
const sample = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2kAAAAASUVORK5CYII=",
  "base64",
);
const longPhotoName = "Garden reception overview from the front table.png";

function serviceRequest(port, host, pathname, method, headers, body) {
  return new Promise((resolveResponse, reject) => {
    const outgoing = request({ hostname: "127.0.0.1", port, path: pathname, method, headers: { ...headers, host } }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => resolveResponse({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

function fixtureSDK(foodStage, foodInterest) {
  const { mock, extra } = createFoodHarness("installed-named-preview", { root: repo });
  return mock + "\n" + extra + `
const namedPreviewOptions = new URL(location.href).searchParams;
fixtures.event_settings[0].event_name = '${eventName}';
fixtures.event_settings[0].timezone = '${eventTimezone}';
client.auth.getSession = client.auth.refreshSession = async () => ({data:{session:
  namedPreviewOptions.has('signed-out') ? null : {access_token:'${token}'}
}});
const priorNamedPreviewRpc = client.rpc;
client.rpc = async (name, args) => {
  if (name !== 'admin_guest_preview') return priorNamedPreviewRpc(name, args);
  const samplePreview = args.p_sample === true && args.p_household_id === null;
  if (namedPreviewOptions.has('denied') || !samplePreview && args.p_household_id !== '${household}') {
    return {error:{code:'42501',message:'Synthetic household preview denied'}};
  }
  const {data: eventData} = await priorNamedPreviewRpc('get_public_event_v2', {});
  eventData.event.default_language = 'en';
  eventData.event.event_name = '${eventName}';
  eventData.event.timezone = '${eventTimezone}';
  eventData.locations = ${JSON.stringify(venues)};
  eventData.sessions = ${JSON.stringify(sessions)};
  const invitation = structuredClone(window.__invite);
  const draft = namedPreviewOptions.has('draft');
  const allDeclined = namedPreviewOptions.has('all-declined');
  Object.assign(invitation.household, {id:'${household}',rsvp_state:draft ? 'open' : 'locked',language:'en'});
  invitation.guests.push({id:'other-synthetic-guest',first_name:'Blair',last_name:'Example'});
  invitation.invitations = eventData.sessions.flatMap((session, sessionIndex) => invitation.guests.map((guest, guestIndex) => {
    const attending = !allDeclined && sessionIndex !== 1 && guestIndex === 0;
    return {
      guest_id:guest.id,
      session_id:session.id,
      requires_rsvp:true,
      response:draft ? null : (attending ? 'attending' : 'declined'),
    };
  }));
  const stage = '${foodStage}';
  const items = stage === 'selection' ? [{...fixtures.food_items.find(item => item.name_en === 'Coffee'),claimed_total:0}] : [];
  const food = {stage,interest:${foodInterest},items,claims:[],groups:[],categories:fixtures.food_categories,confirmed:false};
  return {data:{eventData,invitation,food}};
};
const priorNamedPreviewFetch = window.fetch;
window.fetch = (input, options) => {
  const url = new URL(String(input), location.href);
  if (url.origin === location.origin && url.pathname.startsWith('/photo-local/')) return localeFetch(input, options);
  return priorNamedPreviewFetch(input, options);
};
localStorage.setItem('rsvp-interface-language','en');
`;
}

test("local organizers can review photos at desktop and phone widths, and named previews keep venue, food and approved-album rules", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "rsvp-named-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keyFile = join(root, "test-key.pem"), certFile = join(root, "test-certificate.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=127.0.0.1",
    "-days", "1", "-keyout", keyFile, "-out", certFile], { stdio: "ignore" });
  const site = createHttpsServer({ key: await readFile(keyFile), cert: await readFile(certFile) }, (inbound, response) => {
    // Native Chromium downloads bypass Playwright routing, so serve photo originals over the loopback wire.
    if (inbound.method !== "GET" || !inbound.url?.startsWith("/photo-local/preview/photos/")) {
      response.writeHead(404).end();
      return;
    }
    const upstream = request({ hostname: "127.0.0.1", port, path: inbound.url, headers: inbound.headers }, original => {
      response.writeHead(original.statusCode, original.headers);
      original.pipe(response);
    });
    upstream.on("error", () => response.destroy());
    upstream.end();
  });
  site.listen(0, "127.0.0.1");
  t.after(() => { site.closeAllConnections(); site.close(); });
  await once(site, "listening");
  const host = "127.0.0.1:" + site.address().port;
  const origin = "https://" + host;
  const previewUrl = origin + "/#guest-preview=" + household;
  const folder = { id: "synthetic-drive-folder", name: "Photo review destination" };
  const remotePhotos = new Map();
  let nextRemotePhoto = 0;
  let driveConnected = false;
  const deviceClient = { clientId: "synthetic-browser.apps.googleusercontent.com", clientSecret: "synthetic-browser-secret" };
  const verificationUrl = "https://www.google.com/device";
  const userCode = "Rsvp-CODE";
  const attemptIds = ["A".repeat(43), "B".repeat(43)];
  let deviceStarts = 0;
  let deviceCancels = 0;
  let grantDriveAccess = false;
  const drive = {
    state: async () => ({ configured: driveConnected, canConnect: false, connected: driveConnected, canSetUp: !driveConnected }),
    listFolders: async () => [folder],
    getFolder: async id => {
      assert.equal(id, folder.id);
      return folder;
    },
    reserveFileId: async () => `synthetic-drive-photo-${++nextRemotePhoto}`,
    putPhoto: async ({ id, folderId, photoId, bytes, type }) => {
      assert.equal(folderId, folder.id);
      const md5Checksum = createHash("md5").update(bytes).digest("hex");
      remotePhotos.set(id, { photoId, bytes, type, md5Checksum });
      return { id, size: bytes.length, md5Checksum };
    },
    openPhoto: async ({ id, folderId, photoId, md5Checksum }) => {
      assert.equal(folderId, folder.id);
      const photo = remotePhotos.get(id);
      assert.equal(photo.photoId, photoId);
      assert.equal(photo.md5Checksum, md5Checksum);
      return { type: photo.type, size: photo.bytes.length, stream: Readable.from([photo.bytes]) };
    },
    deletePhoto: async ({ id, folderId, photoId, type, size, md5Checksum }) => {
      assert.equal(folderId, folder.id);
      const photo = remotePhotos.get(id);
      assert.equal(photo.photoId, photoId);
      assert.equal(photo.type, type);
      assert.equal(photo.bytes.length, size);
      assert.equal(photo.md5Checksum, md5Checksum);
      remotePhotos.delete(id);
    },
  };
  const server = createPhotoServer({
    origin, anonKey: "sb_publishable_preview_test", storageRoot: root, drive,
    fetcher: async (_, { headers }) => headers.authorization === "Bearer " + token
      ? Response.json({
        state: "active", user_id: "11111111-1111-4111-8111-111111111111", session_id: "22222222-2222-4222-8222-222222222222",
        permissions: { sections: { settings: "edit" } },
      })
      : new Response(null, { status: 401 }),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise(done => server.close(done));
  });
  const port = server.address().port;
  const api = (route, method, headers, body) => serviceRequest(port, host, "/photo-local/" + route, method, headers, body);
  const json = response => JSON.parse(response.body.toString("utf8"));
  const post = (route, body, headers) => api(route, "POST", { origin, "content-type": "application/json", ...headers }, JSON.stringify(body));
  async function signIn(role) {
    const response = await post("session", { role }, { authorization: "Bearer " + token });
    assert.equal(response.status, 200);
    return response.headers["set-cookie"][0].split(";", 1)[0];
  }
  const [adminCookie, guestCookie] = await Promise.all([signIn("admin"), signIn("guest")]);
  assert.equal((await post("admin/settings", { localDirectory: join(root, "configured"), albumEnabled: true }, { cookie: adminCookie })).status, 200);
  async function submitPhotos(role, cookie, filenames) {
    const form = new FormData();
    for (const name of filenames) form.append("photos", new Blob([sample], { type: "image/png" }), name);
    const upload = new Request(origin, { method: "POST", body: form });
    const result = await api(role + "/uploads", "POST", {
      origin, cookie, "content-type": upload.headers.get("content-type"),
    }, Buffer.from(await upload.arrayBuffer()));
    assert.equal(result.status, 201);
    return json(result).uploads;
  }
  async function approve(photo) {
    assert.equal((await post("admin/photos/" + photo.id + "/status", { status: "approved" }, { cookie: adminCookie })).status, 200);
  }
  const [approved, pending] = await submitPhotos("guest", guestCookie, ["approved.png", "pending.png"]);
  await approve(approved);
  const later = (await submitPhotos("guest", guestCookie, ["later.png"]))
    .find(photo => photo.id !== approved.id && photo.id !== pending.id);
  await approve(later);
  // The fixture uploads cross local midnight but share a UTC day. Give their
  // capture timestamps a different order so Date must use album creation time.
  const fixtureTimes = new Map([
    [approved.id, { uploadedAt: "2030-05-19T21:45:00Z", takenAt: "2030-05-18T14:00:00Z" }],
    [later.id, { uploadedAt: "2030-05-19T23:30:00Z", takenAt: "2030-05-17T14:00:00Z" }],
  ]);
  const contributor = join(root, "configured", approved.householdId);
  for (const batch of await readdir(contributor)) {
    const file = join(contributor, batch, "manifest.json");
    const manifest = JSON.parse(await readFile(file, "utf8"));
    for (const photo of manifest.uploads) {
      if (fixtureTimes.has(photo.id)) Object.assign(photo, fixtureTimes.get(photo.id));
      if (photo.id === pending.id) photo.name = longPhotoName;
    }
    await writeFile(file, JSON.stringify(manifest));
  }

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ignoreHTTPSErrors: true });
  context.setDefaultTimeout(7000);
  const photoViewer = page => page.getByRole("dialog").and(page.locator(".photo-sharing-photo-view"));
  const viewerPhoto = (viewer, role, id) => viewer.locator(`img[src$="/photo-local/${role}/photos/${id}"]`);
  const pageErrors = [];
  context.on("page", page => page.on("pageerror", error => pageErrors.push(error.message)));
  const scripts = [
    '<script defer src="/js/installed-marker.js"></script>',
    '<script defer src="/js/installed-preview.js"></script>',
    '<script defer src="/js/local-photo-state.js" data-installed-photo-store></script>',
  ].join("");
  const [guestHtml, adminHtml] = await Promise.all(["index.html", "admin/index.html"].map(async name =>
    (await readFile(join(repo, name), "utf8")).replaceAll(/ integrity="[^"]*"/g, "")
      .replace(/<script[^>]*data-app-core[^>]*><\/script>/, script => script + scripts)));
  let foodStage = "interest", foodInterest = true;
  const contentTypes = { ".css": "text/css", ".js": "application/javascript", ".json": "application/json" };
  await context.route("**/*", async route => {
    const inbound = route.request(), url = new URL(inbound.url());
    if (url.origin === "https://cdn.jsdelivr.net") return route.fulfill({ contentType: "application/javascript", body: fixtureSDK(foodStage, foodInterest) });
    if (url.origin === "https://maps.google.com" && url.pathname === "/maps") {
      return route.fulfill({ contentType: "text/html", body: '<p>Synthetic embedded map</p>' });
    }
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/photo-local/preview/photos/")) return route.continue();
    if (url.pathname.startsWith("/photo-local/admin/drive/device/")) {
      assert.equal(inbound.method(), "POST");
      const body = inbound.postDataJSON();
      const action = url.pathname.split("/").at(-1);
      if (action === "start") {
        assert.deepEqual(body, deviceClient);
        assert.ok(deviceStarts < 2);
        const attemptId = attemptIds[deviceStarts++];
        return route.fulfill({ json: { ok: true, attemptId, verificationUrl, userCode, pollAfter: 60_000 } });
      }
      assert.deepEqual(body, { attemptId: attemptIds[deviceStarts - 1] });
      if (action === "cancel") {
        deviceCancels++;
        return route.fulfill({ json: { ok: true } });
      }
      assert.equal(action, "poll");
      if (!grantDriveAccess) return route.fulfill({ json: { ok: true, status: "pending", pollAfter: 500 } });
      driveConnected = true;
      return route.fulfill({ json: { ok: true, status: "connected" } });
    }
    if (url.pathname.startsWith("/photo-local/")) {
      const headers = await inbound.allHeaders();
      const proxy = {};
      for (const header of ["authorization", "cookie", "content-type", "origin", "x-upload-id", "x-photo-category"]) {
        if (headers[header]) proxy[header] = headers[header];
      }
      const response = await serviceRequest(port, host, url.pathname, inbound.method(), proxy, inbound.postDataBuffer() ?? undefined);
      const outgoing = {};
      for (const [name, value] of Object.entries(response.headers)) {
        outgoing[name] = Array.isArray(value) ? value.join("\n") : value;
      }
      return route.fulfill({ ...response, headers: outgoing });
    }
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: guestHtml });
    if (url.pathname === "/admin/") return route.fulfill({ contentType: "text/html", body: adminHtml });
    if (url.pathname === "/js/installed-marker.js") {
      return route.fulfill({ contentType: "application/javascript", body: "window.RSVP_LOCAL_PHOTO_INSTALLATION = {};" });
    }
    if (url.pathname === "/js/config.js" || url.pathname === "/js/config.production.js") {
      return route.fulfill({
        contentType: "application/javascript",
        body: 'window.RSVP_CONFIG={supabaseUrl:"https://synthetic.invalid",supabaseKey:"sb_publishable_synthetic"};',
      });
    }
    const installedAssets = {
      "/js/installed-preview.js": "deployment/photo-sharing/photo-sharing-preview/installed.js",
      "/js/local-photo-state.js": "deployment/photo-sharing/photo-sharing-preview/state.js",
    };
    if (contentTypes[extname(url.pathname)] && /^\/(?:css|js|locales)\//.test(url.pathname)) {
      const path = join(repo, installedAssets[url.pathname] ?? url.pathname.slice(1));
      return route.fulfill({ path, contentType: contentTypes[extname(url.pathname)] });
    }
    return route.fulfill({ status: 404 });
  });

  const admin = await context.newPage();
  await admin.goto(origin + "/admin/#photo-storage-setup");
  const localStoragePanel = admin.getByRole("tabpanel", { name: "Local storage", exact: true });
  const localDirectory = localStoragePanel.getByRole("textbox", { name: "Local directory", exact: true });
  await localStoragePanel.getByRole("button", { name: "Install and verify", exact: true }).waitFor({ timeout: 6000 });
  assert.equal(await localDirectory.inputValue(), join(root, "configured"));
  const directoryDraft = join(root, "unsubmitted-storage-draft");
  await localDirectory.fill(directoryDraft);
  const settings = admin.getByRole("tabpanel", { name: "Photo Sharing", exact: true });
  await settings.locator('[data-settings-card="photo-sharing-storage"]').waitFor();
  await settings.locator('[data-settings-card="photo-sharing-collection"]').waitFor();
  assert.equal(await settings.locator('[data-settings-card="photo-sharing-review"]').count(), 0);

  await admin.locator("#mainSectionToggle").click();
  const photosTab = admin.getByRole("tab", { name: "Photos", exact: true });
  await photosTab.click();
  await admin.waitForURL("**/admin/#photos");
  const photosPanel = admin.locator('[data-panel="photos"]');
  const review = photosPanel.locator('[data-settings-card="photo-sharing-review"]');
  await review.waitFor();
  assert.equal(await photosPanel.locator('[data-settings-card="photo-sharing-storage"], [data-settings-card="photo-sharing-collection"]').count(), 0);
  await admin.locator("#settingsToggle").click();
  await localDirectory.waitFor();
  assert.equal(await localDirectory.inputValue(), directoryDraft, "The storage draft survives a trip to Main Photos");
  await localStoragePanel.getByRole("button", { name: "Cancel", exact: true }).click();
  await localStoragePanel.getByText(join(root, "configured"), { exact: true }).waitFor();
  await admin.locator("#mainSectionToggle").click();
  await review.waitFor();
  await admin.reload();
  await review.waitFor();
  assert.equal(await photosTab.getAttribute("aria-selected"), "true");
  const reviewGroupButton = review.locator("summary").filter({ hasText: /^Group$/ });
  const reviewGroupMenu = reviewGroupButton.locator("xpath=parent::details");
  const reviewGroupOption = name => reviewGroupMenu.getByRole("radio", { name, exact: true });
  const reviewFilterButton = review.locator("summary").filter({ hasText: /^Filter$/ });
  const reviewFilterMenu = reviewFilterButton.locator("xpath=parent::details");
  const reviewGroupHeadings = () => review.getByRole("heading", { level: 3 }).allTextContents();
  const reviewPhotoIds = () => review.locator("[data-photo-upload]").evaluateAll(rows => rows.map(row => row.dataset.photoUpload));
  const photoRow = id => review.locator(`[data-photo-upload="${id}"]`);
  const photoGroup = name => review.locator("[data-photo-group]").filter({
    has: admin.getByRole("heading", { name, level: 3, exact: true }),
  });
  const selectGroup = name => review.getByRole("checkbox", { name: `Select all photos in ${name}`, exact: true });
  const showHidden = review.getByRole("checkbox", { name: "Show hidden", exact: true });
  const searchToggle = review.getByRole("button", { name: "Search", exact: true });
  const searchInput = review.locator("#adminPhotoSearch");
  const uploadButton = review.getByRole("button", { name: "Upload photos", exact: true });
  async function setReviewGrouping(name) {
    if (!await reviewGroupMenu.evaluate(menu => menu.open)) await reviewGroupButton.click();
    await reviewGroupOption(name).check();
  }
  async function setReviewFilter(name) {
    if (!await reviewFilterMenu.evaluate(menu => menu.open)) await reviewFilterButton.click();
    await reviewFilterMenu.getByRole("radio", { name, exact: true }).check();
    if (await reviewFilterMenu.evaluate(menu => menu.open)) await reviewFilterButton.click();
  }
  const categoryEdit = admin.getByRole("dialog", { name: "Edit category", exact: true });
  const deleteCategory = categoryEdit.getByRole("button", { name: "Delete category", exact: true });
  async function openCategoryEdit(name) {
    await photoGroup(name).getByRole("button", { name: `Edit category · ${name}`, exact: true }).click();
    await categoryEdit.waitFor();
  }
  async function assertCategoryDeleteUnavailable(message) {
    assert.ok(!await deleteCategory.isVisible() || !await deleteCategory.isEnabled(), message);
  }
  async function cancelCategoryEdit() {
    await categoryEdit.getByRole("button", { name: "Cancel", exact: true }).click();
    await categoryEdit.waitFor({ state: "hidden" });
  }
  await reviewGroupButton.click({ timeout: 5000 });
  assert.equal(await reviewGroupOption("Category").isChecked(), true);
  assert.deepEqual(await reviewGroupHeadings(), [eventName, "Taylor household"]);
  await reviewGroupButton.click();
  assert.equal(await showHidden.isChecked(), false);
  assert.equal(await photoGroup(eventName).locator("[data-photo-upload]").count(), 0);
  await openCategoryEdit(eventName);
  await assertCategoryDeleteUnavailable("The reserved event category is protected even when it is empty");
  await cancelCategoryEdit();
  const pendingRow = photoRow(pending.id);
  const reviewActions = pendingRow.locator(".photo-sharing-review-actions");
  for (const name of ["Move to category", "Approve for album"]) {
    const control = reviewActions.getByRole("button", { name, exact: true });
    assert.ok(await control.locator("svg").isVisible(), name);
  }
  assert.equal(await reviewActions.getByRole("button", { name: "Hide from album", exact: true }).isVisible(), false);
  assert.equal(await photoRow(approved.id).getByRole("button", { name: "Hide from album", exact: true }).isVisible(), true);
  assert.equal(await pendingRow.getByText(longPhotoName, { exact: true }).isVisible(), true);
  assert.equal(await pendingRow.locator('[data-photo-status="pending"]').getAttribute("title"), "Awaiting review");

  await review.getByRole("button", { name: "Collapse all", exact: true }).click();
  assert.equal(await pendingRow.isVisible(), false);
  await review.getByRole("button", { name: "Expand all", exact: true }).click();
  await pendingRow.waitFor();

  await setReviewGrouping("Review");
  assert.deepEqual(await reviewGroupHeadings(), ["Pending", "Approved"]);
  await setReviewFilter("Pending");
  assert.deepEqual(await reviewPhotoIds(), [pending.id]);
  await setReviewFilter("Approved");
  assert.deepEqual(await reviewPhotoIds().then(ids => ids.sort()), [approved.id, later.id].sort());
  await setReviewFilter("All");
  await setReviewGrouping("Category");

  async function inlineSearch() {
    assert.equal(await searchInput.isVisible(), false);
    await searchToggle.click();
    await searchInput.waitFor();
    assert.ok(await searchInput.evaluate(input => document.activeElement === input));
    const close = review.locator("#adminPhotoSearchClose");
    const bounds = await Promise.all([searchToggle.boundingBox(), searchInput.boundingBox(), close.boundingBox()]);
    assert.ok(bounds.every(Boolean));
    const [iconBox, fieldBox, closeBox] = bounds;
    assert.ok(fieldBox.x >= iconBox.x + iconBox.width - 1 && closeBox.x >= fieldBox.x + fieldBox.width - 1,
      "The field sits between the search icon and Close");
    assert.ok(bounds.every(box => Math.abs(box.y + box.height / 2 - (iconBox.y + iconBox.height / 2)) < 8),
      "Search controls share a row");
    await searchInput.fill("front table");
    assert.deepEqual(await reviewPhotoIds(), [pending.id]);
    await close.click();
    await searchInput.waitFor({ state: "hidden" });
    assert.equal(await searchInput.inputValue(), "");
    assert.ok(await searchToggle.evaluate(button => document.activeElement === button));
    await photoRow(approved.id).waitFor();
  }
  await inlineSearch();

  async function reviewGeometry() {
    return pendingRow.evaluate(row => {
      const filename = row.querySelector("strong");
      const name = filename.getBoundingClientRect();
      const status = row.querySelector(".photo-sharing-review-state").getBoundingClientRect();
      const thumbnail = row.querySelector(".photo-sharing-review-preview").getBoundingClientRect();
      const line = document.createRange();
      line.selectNodeContents(filename);
      const visibleLines = [...line.getClientRects()].filter(rect => rect.bottom <= name.bottom + 1);
      const buttons = [...row.querySelectorAll(".photo-sharing-review-actions button")].filter(button => button.checkVisibility()).map(button => {
        const { top, left, right, width, height } = button.getBoundingClientRect();
        return { top, left, right, width, height };
      });
      const rowRect = row.getBoundingClientRect();
      return {
        lineCount: new Set(visibleLines.map(rect => Math.round(rect.top))).size,
        statusBelowName: status.top >= name.bottom - 1,
        statusBesideName: status.top <= name.bottom && status.bottom >= name.top,
        actionsShareLine: buttons.every(button => Math.abs(button.top - buttons[0].top) < 2),
        actionsFitRow: buttons.every(button => {
          const center = button.top + button.height / 2;
          return center >= thumbnail.top - 1 && center <= thumbnail.bottom + 1 &&
            button.left >= rowRect.left - 1 && button.right <= rowRect.right + 1;
        }),
        mobileTouchTargets: buttons.every(button => button.width >= 44 && button.height >= 44),
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
  }

  const phone = await reviewGeometry();
  assert.equal(phone.horizontalOverflow, false);
  assert.ok(phone.actionsShareLine && phone.actionsFitRow, "Phone actions stay beside their photo in one row");
  assert.ok(phone.mobileTouchTargets, "Phone actions keep a 44px minimum touch target");
  assert.ok(phone.statusBelowName, "The status sits below the filename at phone width");
  assert.equal(phone.lineCount, 2, "The long phone filename remains readable across two lines");
  await admin.setViewportSize({ width: 1280, height: 900 });
  const desktop = await reviewGeometry();
  const [headingBox, uploadBox, searchBox, reviewBox] = await Promise.all([
    review.getByRole("heading", { name: "Photo review", exact: true }).boundingBox(), uploadButton.boundingBox(),
    searchToggle.boundingBox(), review.locator("[data-photo-group]").first().boundingBox(),
  ]);
  assert.ok(uploadBox.x > headingBox.x && Math.abs(uploadBox.y + uploadBox.height / 2 - (headingBox.y + headingBox.height / 2)) < 9,
    "The desktop toolbar sits to the right of Photo review on the same row");
  assert.ok(Math.abs(searchBox.x + searchBox.width - (reviewBox.x + reviewBox.width)) < 4,
    "The toolbar ends at the right edge of the content");
  await inlineSearch();
  assert.equal(desktop.horizontalOverflow, false);
  assert.ok(desktop.actionsShareLine && desktop.actionsFitRow && desktop.statusBesideName,
    "Desktop status and actions stay beside the filename in one row");
  await admin.setViewportSize({ width: 320, height: 844 });
  const narrowPhone = await reviewGeometry();
  assert.ok(!narrowPhone.horizontalOverflow && narrowPhone.mobileTouchTargets,
    "Narrow phones still fit the list and keep touch-sized actions");
  await admin.setViewportSize({ width: 390, height: 844 });

  const [guestPopup] = await Promise.all([
    admin.waitForEvent("popup"),
    review.getByRole("link", { name: "Open guest preview", exact: true }).click(),
  ]);
  await guestPopup.waitForURL(origin + "/#guest-preview=sample");
  await guestPopup.close();

  await uploadButton.click();
  const uploadDialog = admin.getByRole("dialog", { name: "Upload photos", exact: true });
  const uploadCategory = uploadDialog.getByRole("combobox", { name: "Category", exact: true });
  assert.equal(await uploadDialog.getByLabel("Household", { exact: true }).inputValue(), "Admin");
  assert.equal(await uploadCategory.inputValue(), "organizer-event");
  assert.equal(await uploadCategory.locator("option:checked").textContent(), eventName);
  await uploadDialog.locator('input[type="file"]').setInputFiles({ name: "organizer.png", mimeType: "image/png", buffer: sample });
  const [uploadReceipt] = await Promise.all([
    admin.waitForResponse(response => new URL(response.url()).pathname === "/photo-local/admin/uploads"),
    uploadDialog.getByRole("button", { name: "Upload photos", exact: true }).click(),
  ]);
  assert.equal(uploadReceipt.status(), 201);
  const organizer = (await uploadReceipt.json()).uploads.find(photo => photo.source === "organizer");
  assert.equal(organizer.householdName, "Admin");
  assert.equal(organizer.categoryId, "organizer-event");
  await uploadDialog.waitFor({ state: "hidden" });
  const organizerRow = photoRow(organizer.id);
  await organizerRow.waitFor();
  assert.deepEqual(await reviewGroupHeadings(), [eventName, "Taylor household"]);
  assert.equal(await organizerRow.locator('[data-photo-status="pending"]').isVisible(), true);
  await organizerRow.locator(".photo-sharing-review-preview").click();
  const adminZoom = admin.getByRole("dialog", { name: organizer.name, exact: true });
  await adminZoom.locator("img").evaluate(image => image.decode());
  assert.equal(await adminZoom.getByRole("button", { name: "Hide from album", exact: true }).isVisible(), false);
  await adminZoom.getByRole("button", { name: "Approve for album", exact: true }).click();
  await adminZoom.getByRole("button", { name: "Hide from album", exact: true }).waitFor();
  assert.equal(await adminZoom.getByRole("button", { name: "Approve for album", exact: true }).isVisible(), false);
  await adminZoom.getByRole("button", { name: "Hide from album", exact: true }).click();
  await organizerRow.waitFor({ state: "hidden" });
  const activeViewer = photoViewer(admin);
  if (await activeViewer.isVisible()) await activeViewer.getByRole("button", { name: "Close", exact: true }).click();
  await activeViewer.waitFor({ state: "hidden" });
  await showHidden.check();
  await organizerRow.locator('[data-photo-status="hidden"]').waitFor();
  assert.equal(await organizerRow.getByRole("button", { name: "Hide from album", exact: true }).isVisible(), false);
  await organizerRow.getByRole("button", { name: "Approve for album", exact: true }).click();
  await organizerRow.locator('[data-photo-status="approved"]').waitFor();
  await showHidden.uncheck();

  const moveGrip = review.locator(`[data-photo-upload="${approved.id}"] [data-photo-order-grip]`);
  const [orderReceipt] = await Promise.all([
    admin.waitForResponse(response => new URL(response.url()).pathname === "/photo-local/admin/order"),
    moveGrip.press("ArrowUp"),
  ]);
  assert.equal(orderReceipt.status(), 200);
  const orderedPhotos = await orderReceipt.json();
  assert.deepEqual(orderedPhotos.uploads.map(photo => photo.id).slice(0, 3), [organizer.id, approved.id, later.id]);

  await setReviewGrouping("Date");
  const reviewDates = await reviewGroupHeadings();
  assert.deepEqual(reviewDates.filter(label => label.endsWith("May 2030")), ["20 May 2030", "19 May 2030"]);
  for (const [day, photoId] of [["20 May 2030", later.id], ["19 May 2030", approved.id]]) {
    assert.equal(await photoGroup(day).locator(`[data-photo-upload="${photoId}"]`).isVisible(), true);
  }
  const photosByDate = await reviewPhotoIds();
  assert.deepEqual(photosByDate.filter(id => [later.id, approved.id].includes(id)),
    [later.id, approved.id], "Date uses upload day in the event time zone");
  assert.ok(photosByDate.includes(organizer.id));
  assert.equal(await moveGrip.count(), 0, "chronological groups leave the manual order intact");
  if (await reviewGroupMenu.evaluate(menu => menu.open)) await reviewGroupOption("Date").press("Escape");
  const datePreview = review.locator(`[data-photo-upload="${photosByDate[0]}"] .photo-sharing-review-preview`);
  await admin.setViewportSize({ width: 1280, height: 900 });
  await datePreview.click();
  const adminViewer = photoViewer(admin);
  const previousInReview = adminViewer.getByRole("button", { name: "Previous", exact: true });
  const nextInReview = adminViewer.getByRole("button", { name: "Next", exact: true });
  await adminViewer.getByText(`1 / ${photosByDate.length}`, { exact: true }).waitFor();
  assert.equal(await previousInReview.isDisabled(), true);
  assert.equal(await adminViewer.getByRole("link", { name: "Download", exact: true }).count(), 0);
  await admin.keyboard.press("ArrowLeft");
  await viewerPhoto(adminViewer, "admin", photosByDate[0]).waitFor();
  for (const id of photosByDate.slice(1)) {
    await nextInReview.click();
    await viewerPhoto(adminViewer, "admin", id).waitFor();
  }
  assert.equal(await nextInReview.isDisabled(), true);
  await admin.keyboard.press("ArrowRight");
  await viewerPhoto(adminViewer, "admin", photosByDate.at(-1)).waitFor();
  await admin.keyboard.press("ArrowLeft");
  await viewerPhoto(adminViewer, "admin", photosByDate.at(-2)).waitFor();
  await adminViewer.getByRole("button", { name: "Close", exact: true }).click();
  await adminViewer.waitFor({ state: "hidden" });
  assert.equal(await datePreview.evaluate(button => button === document.activeElement), true);
  await admin.setViewportSize({ width: 390, height: 844 });

  await setReviewGrouping("A–Z");
  assert.deepEqual(await reviewGroupHeadings(), ["A–Z"]);
  assert.deepEqual(await reviewPhotoIds(), orderedPhotos.uploads.map(photo => photo.id),
    "A–Z follows the administrator's saved photo order");
  if (await reviewGroupMenu.evaluate(menu => menu.open)) await reviewGroupOption("A–Z").press("Escape");
  assert.equal(await reviewGroupMenu.evaluate(menu => menu.open), false);
  assert.equal(await reviewGroupButton.evaluate(button => button === document.activeElement), true);

  await setReviewGrouping("Category");
  if (await reviewGroupMenu.evaluate(menu => menu.open)) await reviewGroupButton.click();

  const householdCategory = orderedPhotos.categories.find(category => category.name === "Taylor household");
  assert.ok(householdCategory);
  const familyLabel = "Family and guests";
  const renamedLabel = "Taylor contributors";
  async function changeCategory(path, body, submit) {
    const [response] = await Promise.all([
      admin.waitForResponse(reply => new URL(reply.url()).pathname === "/photo-local/admin/categories" + path),
      submit(),
    ]);
    assert.equal(response.status(), 200);
    assert.deepEqual(response.request().postDataJSON(), body);
    return response.json();
  }
  const addCategory = review.locator("summary").filter({ hasText: /^Add category$/ });
  const categoryForm = addCategory.locator("xpath=parent::details");
  async function createCategory(name) {
    await addCategory.click();
    await categoryForm.getByRole("textbox", { name: "Category name" }).fill(name);
    const result = await changeCategory("", { id: null, name }, () =>
      categoryForm.getByRole("button", { name: "Save", exact: true }).click());
    await photoGroup(name).waitFor();
    return result;
  }
  const emptyName = "Unused test category";
  const emptySnapshot = await createCategory(emptyName);
  const emptyCategory = emptySnapshot.categories.find(category => category.name === emptyName);
  assert.ok(emptyCategory);
  const categoryDeleteRequests = [];
  const recordCategoryDelete = request => {
    if (new URL(request.url()).pathname === "/photo-local/admin/categories/delete") categoryDeleteRequests.push(request);
  };
  admin.on("request", recordCategoryDelete);
  await openCategoryEdit(emptyName);
  await deleteCategory.click();
  const confirmCategoryDelete = admin.getByRole("dialog", { name: "Delete empty category?", exact: true });
  await confirmCategoryDelete.getByText(`Permanently delete ${emptyName}?`, { exact: true }).waitFor();
  assert.equal(categoryDeleteRequests.length, 0, "Opening confirmation does not delete the category");
  await confirmCategoryDelete.getByRole("button", { name: "Cancel", exact: true }).click();
  await confirmCategoryDelete.waitFor({ state: "hidden" });
  await categoryEdit.waitFor();
  assert.equal(await photoGroup(emptyName).count(), 1);
  assert.equal(categoryDeleteRequests.length, 0, "Cancel leaves the empty category intact");
  await deleteCategory.click();
  const afterDelete = await changeCategory("/delete", { id: emptyCategory.id, expectedName: emptyName }, () =>
    confirmCategoryDelete.getByRole("button", { name: "Delete category", exact: true }).click());
  admin.off("request", recordCategoryDelete);
  assert.equal(categoryDeleteRequests.length, 1);
  assert.deepEqual(afterDelete.categories, emptySnapshot.categories.filter(category => category.id !== emptyCategory.id));
  assert.deepEqual(afterDelete.uploads, emptySnapshot.uploads, "Deleting an empty category preserves photos and their order");
  await confirmCategoryDelete.waitFor({ state: "hidden" });
  await categoryEdit.waitFor({ state: "hidden" });
  await photoGroup(emptyName).waitFor({ state: "detached" });
  await photosPanel.getByText("Category deleted", { exact: true }).waitFor();
  assert.equal(await addCategory.evaluate(node => node === document.activeElement), true);

  const added = await createCategory(familyLabel);
  const familyCategory = added.categories.find(category => category.name === familyLabel);
  assert.ok(familyCategory);
  await openCategoryEdit(householdCategory.name);
  await assertCategoryDeleteUnavailable("A category with photos cannot be deleted");
  await categoryEdit.getByRole("textbox", { name: "Category name" }).fill(renamedLabel);
  const renamed = await changeCategory("", {
    id: householdCategory.id, name: renamedLabel, expectedName: householdCategory.name,
  }, () => categoryEdit.getByRole("button", { name: "Save", exact: true }).click());
  assert.equal(renamed.categories.find(category => category.id === householdCategory.id).name, renamedLabel);
  await categoryEdit.waitFor({ state: "hidden" });
  const moved = await changeCategory("/order", { id: familyCategory.id, direction: -1 }, () =>
    photoGroup(familyLabel).getByRole("button", { name: "Move category up · " + familyLabel, exact: true }).click());
  assert.deepEqual(moved.categories.filter(category => category.id !== "organizer-event").map(category => category.id),
    [familyCategory.id, householdCategory.id]);

  const approvedRow = photoRow(approved.id);
  await approvedRow.getByRole("button", { name: "Move to category", exact: true }).click();
  const assignment = admin.getByRole("dialog", { name: "Move to category", exact: true });
  const categoryChoice = assignment.getByRole("combobox", { name: "Category", exact: true });
  assert.equal(await categoryChoice.inputValue(), householdCategory.id);
  await categoryChoice.selectOption(familyCategory.id);
  const updated = await changeCategory("/assign", { photoId: approved.id, categoryId: familyCategory.id }, () =>
    assignment.getByRole("button", { name: "Save", exact: true }).click());
  await assignment.waitFor({ state: "hidden" });
  const original = orderedPhotos.uploads.find(photo => photo.id === approved.id);
  const reassigned = updated.uploads.find(photo => photo.id === approved.id);
  assert.equal(reassigned.categoryName, familyLabel);
  assert.equal(reassigned.householdId, original.householdId);
  assert.equal(reassigned.householdName, original.householdName);
  assert.equal(reassigned.uploadedAt, original.uploadedAt);
  assert.equal(reassigned.status, "approved");
  assert.equal(updated.uploads.find(photo => photo.id === later.id).categoryName, renamedLabel);
  assert.deepEqual(await reviewGroupHeadings(), [eventName, familyLabel, renamedLabel]);
  assert.deepEqual((await api("admin/photos/" + approved.id, "GET", { cookie: adminCookie })).body, sample);

  await approvedRow.getByRole("button", { name: "Hide from album", exact: true }).click();
  await approvedRow.waitFor({ state: "hidden" });
  if (await photoGroup(familyLabel).isVisible()) {
    await openCategoryEdit(familyLabel);
    await assertCategoryDeleteUnavailable("A category containing a filtered-out photo is protected");
    await cancelCategoryEdit();
  }
  await showHidden.check();
  await approvedRow.locator('[data-photo-status="hidden"]').waitFor();
  assert.equal(await photoGroup(familyLabel).locator("[data-photo-upload]").count(), 1);
  await openCategoryEdit(familyLabel);
  await assertCategoryDeleteUnavailable("Hidden photos count as category contents");
  await cancelCategoryEdit();
  await approvedRow.getByRole("button", { name: "Approve for album", exact: true }).click();
  await approvedRow.locator('[data-photo-status="approved"]').waitFor();
  await showHidden.uncheck();

  const select = review.locator("[data-photo-selection-toggle]");
  const bulkBar = review.locator(".photo-sharing-bulk-bar");
  const clearSelection = bulkBar.getByRole("button", { name: "Clear selection", exact: true });
  const moveToDrive = bulkBar.getByRole("button", { name: "Move to Google Drive", exact: true });
  const checkPhoto = id => review.locator(`[data-photo-select="${id}"]`);
  const bothPhotoIds = [approved.id, later.id];
  const statusFor = (id, status) => photoRow(id).locator(`[data-photo-status="${status}"]`);
  const selectedCount = count => bulkBar.getByText(`${count} selected`, { exact: true });
  await select.click();
  assert.equal(await select.getAttribute("aria-pressed"), "true");
  assert.equal(await bulkBar.isVisible(), false);
  assert.equal(await review.getByRole("checkbox", { name: "Select all", exact: true }).count(), 0);
  const groupCheckbox = selectGroup(renamedLabel);
  assert.ok(await groupCheckbox.evaluate(input => {
    const group = input.closest("[data-photo-group]");
    const pencil = group.querySelector("[data-photo-category-edit]");
    return input.getBoundingClientRect().left >= pencil.getBoundingClientRect().right - 1;
  }), "The group checkbox is placed after the pencil");
  await review.getByRole("button", { name: "Collapse all", exact: true }).click();
  await groupCheckbox.check();
  await selectedCount(2).waitFor();
  assert.equal(await pendingRow.isVisible(), false, "Using a group checkbox does not expand its group");
  await review.getByRole("button", { name: "Expand all", exact: true }).click();
  assert.equal(await checkPhoto(pending.id).isChecked(), true);
  assert.equal(await checkPhoto(later.id).isChecked(), true);
  assert.equal(await checkPhoto(approved.id).isChecked(), false);
  assert.equal(await checkPhoto(organizer.id).isChecked(), false);
  await groupCheckbox.uncheck();
  await bulkBar.waitFor({ state: "hidden" });
  await checkPhoto(pending.id).check();
  await selectedCount(1).waitFor();
  assert.equal(await groupCheckbox.evaluate(input => input.indeterminate), true);
  assert.equal(await bulkBar.getByRole("button", { name: "Hide from album", exact: true }).isVisible(), false);
  await clearSelection.click();
  await bulkBar.waitFor({ state: "hidden" });
  assert.equal(await select.getAttribute("aria-pressed"), "true", "Clear leaves Select mode on");
  assert.ok(await review.locator("[data-photo-group-select]:enabled").first().evaluate(input => input === document.activeElement));
  assert.equal(await checkPhoto(pending.id).isChecked(), false);

  await setReviewGrouping("Review");
  await selectGroup("Approved").check();
  await selectedCount(3).waitFor();
  assert.equal(await checkPhoto(pending.id).isChecked(), false);
  await clearSelection.click();
  await bulkBar.waitFor({ state: "hidden" });
  await setReviewGrouping("Category");
  if (await reviewGroupMenu.evaluate(menu => menu.open)) await reviewGroupButton.click();

  async function selectPhotoPair() {
    for (const id of bothPhotoIds) {
      await checkPhoto(id).click();
      assert.equal(await checkPhoto(id).isChecked(), true);
    }
    await selectedCount(2).waitFor();
  }
  async function moderatePair(action, label, status) {
    const [response] = await Promise.all([
      admin.waitForResponse(reply => new URL(reply.url()).pathname === "/photo-local/admin/photos/bulk"),
      bulkBar.getByRole("button", { name: label, exact: true }).click(),
    ]);
    assert.equal(response.status(), 200);
    const request = response.request().postDataJSON();
    assert.equal(request.action, action);
    assert.deepEqual([...request.photoIds].sort(), [...bothPhotoIds].sort());
    const { bulk } = await response.json();
    assert.deepEqual([...bulk.completedIds].sort(), [...bothPhotoIds].sort());
    for (const id of bothPhotoIds) await statusFor(id, status).waitFor();
    await bulkBar.waitFor({ state: "hidden" });
  }
  await showHidden.check();
  await selectPhotoPair();
  assert.equal(await moveToDrive.isEnabled(), false, "Bulk Drive requires a chosen folder");
  await moderatePair("hide", "Hide from album", "hidden");
  await selectPhotoPair();
  await moderatePair("approve", "Approve for album", "approved");
  await showHidden.uncheck();
  await select.click();

  await admin.goto(origin + "/admin/#photo-drive");
  const driveSettings = settings.getByRole("tabpanel", { name: "Google Drive", exact: true });
  const startDriveSetup = driveSettings.getByRole("button", { name: "Set up Google Drive", exact: true });
  await startDriveSetup.waitFor();
  const editDriveStorage = settings.getByRole("button", { name: "Edit · Storage", exact: true });
  const driveQuota = driveSettings.getByRole("spinbutton", { name: "Event storage limit (GB)", exact: true });
  await editDriveStorage.click();
  const initialLimit = await driveQuota.inputValue();
  const draftLimit = initialLimit === "9" ? "8" : "9";
  await driveQuota.fill(draftLimit);
  const setupDialog = admin.getByRole("dialog", { name: "Set up Google Drive", exact: true });
  const clientIdInput = setupDialog.getByLabel("OAuth client ID", { exact: true });
  const clientSecretInput = setupDialog.getByLabel("OAuth client secret", { exact: true });
  async function beginDriveSetup() {
    await startDriveSetup.click();
    assert.equal(await clientSecretInput.inputValue(), "", "prior attempts leave no secret in the form");
    await clientIdInput.fill(deviceClient.clientId);
    await clientSecretInput.fill(deviceClient.clientSecret);
    await setupDialog.getByRole("button", { name: "Connect Google Drive", exact: true }).click();
    await setupDialog.getByText(userCode, { exact: true }).waitFor();
    assert.equal(await setupDialog.getByRole("link", { name: "Open Google", exact: true }).getAttribute("href"), verificationUrl);
    assert.equal(await clientSecretInput.evaluateAll(inputs => inputs.some(input => input.value)), false);
  }
  await beginDriveSetup();
  await Promise.all([
    admin.waitForResponse(response => new URL(response.url()).pathname.endsWith("/drive/device/cancel")),
    setupDialog.getByRole("button", { name: "Cancel", exact: true }).click(),
  ]);
  assert.equal(deviceCancels, 1);
  await setupDialog.waitFor({ state: "hidden" });
  assert.equal(await driveQuota.inputValue(), draftLimit, "Canceling Drive setup leaves the storage limit draft");
  await driveSettings.getByRole("button", { name: "Cancel", exact: true }).click();
  await editDriveStorage.click();
  assert.equal(await driveQuota.inputValue(), initialLimit, "Canceling the storage editor discards its draft");
  await driveQuota.fill(draftLimit);
  await beginDriveSetup();
  grantDriveAccess = true;
  await Promise.all([
    admin.waitForResponse(reply => new URL(reply.url()).pathname.endsWith("/drive/device/poll") && reply.ok(),
      { timeout: 3000 }),
    admin.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))),
  ]);
  await setupDialog.waitFor({ state: "hidden" });
  assert.equal(await driveQuota.inputValue(), draftLimit, "Connecting Google Drive leaves the storage limit draft");
  await driveSettings.getByRole("button", { name: "Choose folder", exact: true }).click();
  const drivePicker = admin.getByRole("dialog", { name: "Choose folder", exact: true });
  await drivePicker.getByRole("radio", { name: folder.name, exact: true }).check();
  await drivePicker.getByRole("button", { name: "Choose folder", exact: true }).click();
  await drivePicker.waitFor({ state: "hidden" });
  assert.equal(await driveQuota.inputValue(), draftLimit, "Choosing a Drive folder leaves the storage limit draft");
  const [driveQuotaSaved] = await Promise.all([
    admin.waitForResponse(reply => new URL(reply.url()).pathname === "/photo-local/admin/settings" &&
      reply.request().method() === "POST"),
    driveSettings.getByRole("button", { name: "Save", exact: true }).click(),
  ]);
  assert.equal(driveQuotaSaved.status(), 200);
  assert.deepEqual(driveQuotaSaved.request().postDataJSON(), { storageLimitGb: Number(draftLimit) });
  await driveSettings.getByText("Connected", { exact: true }).waitFor();
  await driveSettings.getByText(folder.name, { exact: true }).waitFor();
  const openDrive = driveSettings.getByRole("link", { name: "Open Google Drive", exact: true });
  assert.equal(await openDrive.getAttribute("href"), `https://drive.google.com/drive/folders/${folder.id}`);
  assert.equal(await openDrive.getAttribute("target"), "_blank");
  assert.match(await openDrive.getAttribute("rel"), /\bnoopener\b/);
  assert.equal(await settings.getByText("Local upload test. Photos selected from your device are saved to the VM.", { exact: true }).count(), 0);

  const defaultStorage = settings.locator("#photo-default-storage");
  const editDefault = defaultStorage.getByRole("button", { name: "Edit · Default storage", exact: true });
  const defaultProvider = defaultStorage.getByRole("combobox", { name: "Default storage", exact: true });
  await editDefault.click();
  assert.equal(await defaultProvider.inputValue(), "local");
  await defaultProvider.selectOption("drive");
  await defaultStorage.getByRole("button", { name: "Cancel", exact: true }).click();
  await editDefault.click();
  assert.equal(await defaultProvider.inputValue(), "local", "Cancel leaves the saved guest default unchanged");

  async function saveDefault(provider) {
    await defaultProvider.selectOption(provider);
    const [saved] = await Promise.all([
      admin.waitForResponse(reply => new URL(reply.url()).pathname === "/photo-local/admin/storage/default" &&
        reply.request().method() === "POST"),
      defaultStorage.getByRole("button", { name: "Save", exact: true }).click(),
    ]);
    assert.equal(saved.status(), 200);
    assert.deepEqual(saved.request().postDataJSON(), { guestStorageProvider: provider });
    assert.equal((await saved.json()).settings.guestStorageProvider, provider);
    await defaultProvider.waitFor({ state: "hidden" });
  }
  await saveDefault("drive");

  const uploadGuest = await context.newPage();
  try {
    await uploadGuest.goto(origin + "/#guest-preview=sample");
    const guestSharing = uploadGuest.locator("#guestPhotoSharing");
    await guestSharing.getByRole("button", { name: "Choose photos", exact: true }).waitFor();
    assert.equal(await guestSharing.getByRole("combobox").count(), 0);
    assert.equal(await guestSharing.getByText("Your photos are saved to the private folder on this VM.", { exact: true }).count(), 0);
    await guestSharing.locator("input[type=file]").setInputFiles({ name: "guest.png", mimeType: "image/png", buffer: sample });
    const [receipt] = await Promise.all([
      uploadGuest.waitForResponse(reply => new URL(reply.url()).pathname === "/photo-local/guest/uploads" &&
        reply.request().method() === "POST"),
      guestSharing.getByRole("button", { name: "Share selected photos", exact: true }).click(),
    ]);
    assert.equal(receipt.status(), 201);
    assert.equal((await receipt.json()).uploadedCount, 1);
    await guestSharing.getByText("Photos shared with the organizers (1).", { exact: true }).waitFor();
    const [newPhoto] = [...remotePhotos.values()];
    assert.equal(remotePhotos.size, 1);
    assert.deepEqual(newPhoto.bytes, sample);
    const cleanup = await post("admin/photos/bulk", { action: "delete", photoIds: [newPhoto.photoId] }, { cookie: adminCookie });
    assert.equal(cleanup.status, 200);
    assert.deepEqual(json(cleanup).bulk.completedIds, [newPhoto.photoId]);
    assert.equal(remotePhotos.size, 0);
  } finally {
    await uploadGuest.close();
  }
  await editDefault.click();
  await saveDefault("local");

  await admin.locator("#mainSectionToggle").click();
  await photosTab.click();
  await select.click();
  await selectPhotoPair();

  const driveReceipts = [];
  const recordDriveMoves = response => {
    if (new URL(response.url()).pathname === "/photo-local/admin/photos/bulk" &&
        response.request().postDataJSON().action === "move-to-drive") driveReceipts.push(response);
  };
  admin.on("response", recordDriveMoves);
  await moveToDrive.click();
  const transferConfirm = photosPanel.getByRole("region", { name: "Move to Google Drive", exact: true });
  assert.equal(driveReceipts.length, 0, "Opening confirmation leaves originals in Local storage");
  await transferConfirm.getByRole("button", { name: "Move to Google Drive", exact: true }).click();
  await photosPanel.getByText("Photos moved to Google Drive (2).", { exact: true }).waitFor();
  admin.off("response", recordDriveMoves);
  const results = await Promise.all(driveReceipts.map(async response => {
    assert.equal(response.status(), 200);
    return response.json();
  }));
  assert.deepEqual(results.flatMap(({ bulk }) => bulk.completedIds).sort(), [...bothPhotoIds].sort());
  assert.deepEqual([...remotePhotos.values()].map(({ photoId }) => photoId).sort(), [...bothPhotoIds].sort());
  for (const photo of remotePhotos.values()) assert.deepEqual(photo.bytes, sample);
  const localOriginals = await readdir(contributor, { recursive: true });
  assert.equal(localOriginals.some(name => bothPhotoIds.some(id => name.endsWith(`${id}.png`))), false);
  for (const id of bothPhotoIds) {
    assert.deepEqual((await api("admin/photos/" + id, "GET", { cookie: adminCookie })).body, sample);
  }
  await bulkBar.waitFor({ state: "hidden" });
  await select.click();
  assert.equal(await bulkBar.isVisible(), false);

  await uploadButton.click();
  await uploadDialog.getByRole("combobox", { name: "Storage provider", exact: true }).selectOption("drive");
  await uploadCategory.selectOption(familyCategory.id);
  await uploadDialog.locator('input[type="file"]').setInputFiles({ name: "direct.png", mimeType: "image/png", buffer: sample });
  const [directReceipt] = await Promise.all([
    admin.waitForResponse(response => new URL(response.url()).pathname === "/photo-local/admin/uploads/drive"),
    uploadDialog.getByRole("button", { name: "Upload photos", exact: true }).click(),
  ]);
  assert.equal(directReceipt.status(), 201);
  const directResult = await directReceipt.json();
  assert.equal(directResult.uploadedCount, 1);
  const [directId] = directResult.bulk.completedIds;
  const directPhoto = directResult.uploads.find(photo => photo.id === directId);
  assert.equal(directPhoto.storageProvider, "drive");
  assert.equal(directPhoto.categoryId, familyCategory.id, "The organizer's selected category is saved on Drive upload");
  assert.equal(directPhoto.householdName, "Admin");
  await statusFor(directId, "pending").waitFor();
  assert.deepEqual((await api("admin/photos/" + directId, "GET", { cookie: adminCookie })).body, sample);
  await photoRow(directId).getByRole("button", { name: "Approve for album", exact: true }).click();
  await statusFor(directId, "approved").waitFor();

  const deletionName = "local-original-for-removal.png";
  await uploadButton.click();
  await uploadDialog.getByRole("combobox", { name: "Storage provider", exact: true }).selectOption("local");
  await uploadDialog.locator('input[type="file"]').setInputFiles({ name: deletionName, mimeType: "image/png", buffer: sample });
  const [localRemovalUpload] = await Promise.all([
    admin.waitForResponse(response => new URL(response.url()).pathname === "/photo-local/admin/uploads"),
    uploadDialog.getByRole("button", { name: "Upload photos", exact: true }).click(),
  ]);
  assert.equal(localRemovalUpload.status(), 201);
  const localReceipt = await localRemovalUpload.json();
  assert.equal(localReceipt.uploadedCount, 1);
  const localRemoval = localReceipt.uploads.find(photo => photo.source === "organizer" && photo.id !== organizer.id && photo.id !== directId);
  assert.ok(localRemoval);
  await statusFor(localRemoval.id, "pending").waitFor();
  const localRemovalOriginal = (await readdir(join(root, "configured"), { recursive: true }))
    .find(name => String(name).endsWith(`${localRemoval.id}.png`));
  assert.ok(localRemovalOriginal, "There is a real Local storage original before deletion");
  const previewCookie = await signIn("preview");
  const removedPhotoIds = [localRemoval.id, directId];
  const readOriginal = id => api("admin/photos/" + id, "GET", { cookie: adminCookie });
  const readApproved = () => api("preview/photos/" + directId, "GET", { cookie: previewCookie });
  assert.deepEqual((await readApproved()).body, sample);

  await select.click();
  for (const id of removedPhotoIds) await checkPhoto(id).check();
  await selectedCount(2).waitFor();
  const deletePhotos = bulkBar.getByRole("button", { name: "Delete", exact: true });
  const deletionDialog = admin.getByRole("dialog", { name: "Delete photos", exact: true });
  const deleteRequests = [];
  const isDeletion = request => new URL(request.url()).pathname === "/photo-local/admin/photos/bulk" &&
    request.postDataJSON()?.action === "delete";
  const recordDeletion = request => { if (isDeletion(request)) deleteRequests.push(request); };
  admin.on("request", recordDeletion);
  await deletePhotos.click();
  await deletionDialog.waitFor();
  for (const name of [localRemoval.name, directPhoto.name]) await deletionDialog.getByText(name, { exact: true }).waitFor();
  await deletionDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await deletionDialog.waitFor({ state: "hidden" });
  assert.equal(deleteRequests.length, 0, "Opening and canceling confirmation does not delete any originals");
  for (const id of removedPhotoIds) assert.deepEqual((await readOriginal(id)).body, sample);
  assert.deepEqual((await readApproved()).body, sample);

  const deleteReceipts = [];
  const recordDeleteReceipt = response => { if (isDeletion(response.request())) deleteReceipts.push(response); };
  admin.on("response", recordDeleteReceipt);
  await deletePhotos.click();
  await deletionDialog.getByRole("button", { name: "Delete photos", exact: true }).click();
  await bulkBar.waitFor({ state: "hidden" });
  admin.off("request", recordDeletion);
  admin.off("response", recordDeleteReceipt);
  assert.deepEqual(deleteRequests.flatMap(request => request.postDataJSON().photoIds).sort(), removedPhotoIds.sort());
  assert.equal(deleteReceipts.length, deleteRequests.length);
  const deleteResults = await Promise.all(deleteReceipts.map(async response => {
    assert.equal(response.status(), 200);
    return response.json();
  }));
  assert.deepEqual(deleteResults.flatMap(({ bulk }) => bulk.completedIds).sort(), removedPhotoIds.sort());
  assert.deepEqual(deleteResults.flatMap(({ bulk }) => bulk.failed), []);
  for (const id of removedPhotoIds) {
    await photoRow(id).waitFor({ state: "detached" });
    assert.equal((await readOriginal(id)).status, 404);
  }
  assert.equal((await readApproved()).status, 404);
  assert.equal((await readdir(join(root, "configured"), { recursive: true })).includes(localRemovalOriginal), false);
  assert.deepEqual([...remotePhotos.values()].map(({ photoId }) => photoId).sort(), [...bothPhotoIds].sort());
  assert.deepEqual((await readOriginal(organizer.id)).body, sample, "Unselected originals stay available");

  await admin.evaluate(() => localStorage.setItem("rsvp-photo-sharing-preview-v1", JSON.stringify({
    settings: { collapseCompletedResponses: false },
  })));
  await admin.goto(origin + "/admin/#settings");
  await admin.locator('[data-settings-tab="interface"]').click();
  const responseDisplay = admin.locator("#guestResponseDisplayHost");
  const editDisplay = responseDisplay.getByRole("button", { name: "Edit · Response display", exact: true });
  const collapseResponses = responseDisplay.getByRole("checkbox", { name: "Collapse completed responses" });
  await editDisplay.click();
  assert.equal(await collapseResponses.isChecked(), false, "Preserve the browser's response display preference until an organizer saves it");
  await collapseResponses.check();
  const [responseDisplayReceipt] = await Promise.all([
    admin.waitForResponse(response => new URL(response.url()).pathname === "/photo-local/admin/settings" && response.request().method() === "POST"),
    responseDisplay.getByRole("button", { name: "Save", exact: true }).click(),
  ]);
  assert.equal(responseDisplayReceipt.ok(), true);
  assert.deepEqual(responseDisplayReceipt.request().postDataJSON(), { collapseCompletedResponses: true });
  assert.equal((await responseDisplayReceipt.json()).settings.collapseCompletedResponses, true);
  await editDisplay.waitFor();
  await admin.close();

  const page = await context.newPage();
  const previewRequests = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/photo-local/")) previewRequests.push(request);
  });
  const [initialAlbum] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/photo-local/preview/state" && response.ok()),
    page.goto(previewUrl),
  ]);
  const { settings: previewSettings, uploads: projected } = await initialAlbum.json();
  assert.equal(previewSettings.collapseCompletedResponses, true, "Named previews use the saved organizer preference");
  assert.equal(projected.length, 3);
  assert.equal(projected.some(photo => Object.hasOwn(photo, "householdId")), false);
  const details = page.locator("#guestCompletedRsvp");
  await details.getByText("RSVP confirmed", { exact: true }).waitFor();
  assert.equal(await details.evaluate(node => node.open), false);
  assert.equal(await page.locator("#rsvpReview").isVisible(), false);
  const attendingVenues = page.locator("#invitationCard #guestAttendingVenues");
  const attendedCards = attendingVenues.locator(".guest-confirmed-session");
  await attendingVenues.waitFor();
  assert.deepEqual(await attendingVenues.getByRole("heading").allTextContents(), [sessions[0].name, sessions[2].name]);
  assert.equal(await attendedCards.count(), 2);
  for (const index of [0, 2]) {
    const venue = venues[index];
    const card = attendedCards.filter({ has: page.getByRole("heading", { name: sessions[index].name, exact: true }) });
    await card.getByText(venue.address, { exact: true }).waitFor();
    assert.equal(await card.getByText(venue.name, { exact: true }).isVisible(), true);
    const map = new URL(await card.locator(".guest-mini-map iframe").getAttribute("src"));
    assert.equal(map.origin, "https://maps.google.com");
    assert.equal(map.searchParams.get("q"), `${venue.name}, ${venue.address}`);
    assert.equal(await card.getByRole("link", { name: "Map & directions", exact: true }).getAttribute("href"), venue.map_url);
  }
  assert.equal(await attendingVenues.getByText(venues[1].address, { exact: true }).count(), 0);
  assert.equal(await attendingVenues.getByText(venues[0].welcome_en, { exact: true }).count(), 0);
  assert.equal(await attendingVenues.getByText(sessions[0].description, { exact: true }).count(), 0);
  await details.locator("summary").click();
  await page.locator("#rsvpReview").getByText("Celebration").waitFor();
  await page.locator("#rsvpReview").getByText("Garden reception").waitFor();
  assert.equal(await attendingVenues.isVisible(), true);
  assert.equal(await page.locator("#rsvpReview .guest-mini-map").count(), 0);
  await details.locator("summary").click();
  await page.locator("#rsvpReview").waitFor({ state: "hidden" });
  const completedFood = page.locator("#guestCompletedFood");
  const foodCard = page.locator("#foodCard");
  const foodSummary = completedFood.locator("summary");
  await foodSummary.getByText("Food interest confirmed", { exact: true }).waitFor();
  assert.equal(await completedFood.evaluate(node => node.open), false);

  await page.goto(origin + "/?all-declined=1#guest-preview=" + household);
  await details.getByText("RSVP confirmed", { exact: true }).waitFor();
  assert.equal(await attendingVenues.isVisible(), false);
  assert.equal(await attendedCards.count(), 0);

  await page.goto(origin + "/?draft=1#guest-preview=" + household);
  const editor = page.locator("#rsvpEditor");
  await editor.getByText(venues[0].address, { exact: true }).waitFor();
  const draftSession = editor.locator(".rsvp-session").filter({
    has: page.getByRole("heading", { name: sessions[0].name, exact: true }),
  });
  await draftSession.getByText(venues[0].welcome_en, { exact: true }).waitFor();
  await draftSession.getByText(sessions[0].description, { exact: true }).waitFor();
  assert.equal(await draftSession.locator('input[type="radio"]:enabled').count(), 4);
  assert.equal(await editor.locator(".guest-mini-map").count(), sessions.length);
  assert.equal(await attendingVenues.isVisible(), false);
  assert.equal(await foodCard.isVisible(), false);
  await foodSummary.click();
  await page.locator("#foodInterestReply").waitFor();
  assert.equal(await page.locator("#foodInterestYes").getAttribute("aria-pressed"), "true");

  const album = page.getByRole("region", { name: "Guest album" });
  const groupMenu = album.locator(".guest-photo-album-choice");
  const groupButton = groupMenu.locator("summary");
  const groupOption = name => groupMenu.getByRole("radio", { name, exact: true });
  const photoIds = () => album.locator("[data-photo-id]").evaluateAll(entries => entries.map(entry => entry.dataset.photoId));
  const groupHeadings = () => album.locator(".guest-photo-album-group h3").allTextContents();
  await groupButton.click();
  assert.equal(await groupButton.innerText(), "Group by");
  assert.equal(await groupOption("Household").isChecked(), true);
  assert.deepEqual(await groupHeadings(), [eventName, "Family and guests", "Taylor contributors"]);
  assert.deepEqual(await photoIds(), [organizer.id, approved.id, later.id], "a fresh preview uses the organizer's saved category and photo order");
  await groupOption("Date").check();
  assert.deepEqual(await groupHeadings(), [eventName, "20 May 2030", "19 May 2030"], "Date groups by creation day in the event timezone");
  assert.deepEqual(await photoIds(), [organizer.id, later.id, approved.id]);
  await groupOption("A–Z").check();
  assert.deepEqual(await groupHeadings(), [eventName]);
  assert.deepEqual(await photoIds(), [organizer.id, approved.id, later.id], "A–Z follows the organizer's saved flat photo order");
  await groupOption("A–Z").press("Escape");
  assert.equal(await groupMenu.evaluate(menu => menu.open), false);
  assert.equal(await groupButton.evaluate(button => button === document.activeElement), true);
  await groupButton.click();
  await album.getByRole("heading", { name: "Guest album" }).click();
  assert.equal(await groupMenu.evaluate(menu => menu.open), false);
  await groupButton.click();
  await groupOption("Date").check();
  await groupOption("Date").press("Escape");

  const photo = album.locator(`[data-photo-id="${organizer.id}"]`);
  await photo.locator("img").evaluate(image => image.decode());
  const previewButton = photo.getByRole("button");
  await previewButton.press("Enter");
  const zoom = photoViewer(page);
  const zoomDialog = page.locator("dialog.photo-sharing-photo-view");
  await page.getByRole("dialog", { name: organizer.name, exact: true }).waitFor();
  await viewerPhoto(zoom, "preview", organizer.id).evaluate(image => image.decode());
  assert.equal(await zoom.getByText(eventName, { exact: true }).isVisible(), true);
  const previous = zoom.getByRole("button", { name: "Previous", exact: true });
  const next = zoom.getByRole("button", { name: "Next", exact: true });
  const downloadPhoto = zoom.getByRole("link", { name: "Download", exact: true });
  assert.equal(await previous.isDisabled(), true);
  await next.click();
  await viewerPhoto(zoom, "preview", later.id).waitFor();
  await previous.click();
  await viewerPhoto(zoom, "preview", organizer.id).waitFor();
  await page.keyboard.press("ArrowRight");
  await viewerPhoto(zoom, "preview", later.id).waitFor();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("dialog", { name: approved.name, exact: true }).waitFor();
  await zoom.getByText("3 / 3", { exact: true }).waitFor();
  assert.equal(await next.isDisabled(), true);
  assert.equal(await downloadPhoto.locator("svg").isVisible(), true);
  assert.equal(await downloadPhoto.getAttribute("download"), approved.name);
  const downloadUrl = new URL(await downloadPhoto.getAttribute("href"), origin);
  assert.equal(downloadUrl.origin, origin);
  assert.equal(downloadUrl.pathname, "/photo-local/preview/photos/" + approved.id);
  const [photoDownload] = await Promise.all([page.waitForEvent("download"), downloadPhoto.click()]);
  assert.equal(photoDownload.url(), downloadUrl.href);
  assert.equal(photoDownload.suggestedFilename(), approved.name);
  assert.deepEqual(await readFile(await photoDownload.path()), sample);
  const fetchPhoto = href => page.evaluate(async photoUrl => {
    const response = await fetch(photoUrl, { cache: "no-store" });
    return { status: response.status, type: response.headers.get("content-type"), bytes: [...new Uint8Array(await response.arrayBuffer())] };
  }, href);
  const downloadResource = await fetchPhoto(downloadUrl.href);
  assert.equal(downloadResource.status, 200);
  assert.equal(downloadResource.type, "image/png");
  assert.deepEqual(Buffer.from(downloadResource.bytes), sample);
  await zoom.getByRole("button", { name: "Close", exact: true }).press("Escape");
  await zoomDialog.waitFor({ state: "detached" });
  assert.equal(await previewButton.evaluate(button => button === document.activeElement), true);

  await previewButton.press("Enter");
  await next.click();
  await next.click();
  await page.getByRole("dialog", { name: approved.name, exact: true }).waitFor();
  assert.equal((await post("admin/photos/" + approved.id + "/status", { status: "hidden" }, { cookie: adminCookie })).status, 200);
  await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
  await zoomDialog.waitFor({ state: "detached" });
  assert.deepEqual(await photoIds(), [organizer.id, later.id]);
  assert.equal(await previewButton.evaluate(button => button === document.activeElement), true);
  assert.equal((await fetchPhoto(downloadUrl.href)).status, 404, "Previously approved download URLs stop serving hidden photos");
  await approve(approved);

  assert.equal(await page.locator("#guestPhotoSharing input[type=file]").isVisible(), false);
  assert.equal(await page.locator("#guestPhotoSharingUsage").isVisible(), false);
  assert.equal(previewRequests.some(request => request.url().includes(pending.id)), false);
  const session = previewRequests.find(request => new URL(request.url()).pathname === "/photo-local/session");
  assert.deepEqual(session.postDataJSON(), { role: "preview" });

  foodStage = "selection";
  await page.reload();
  const coffee = foodCard.getByRole("button", { name: "Coffee", exact: true });
  await coffee.waitFor();
  await details.getByText("RSVP confirmed", { exact: true }).waitFor();
  assert.equal(await details.evaluate(node => node.open), false);
  await album.locator(`[data-photo-id="${approved.id}"]`).waitFor();
  assert.deepEqual(await groupHeadings(), [eventName, "Family and guests", "Taylor contributors"]);
  assert.deepEqual(await photoIds(), [organizer.id, approved.id, later.id]);
  assert.equal(await completedFood.isVisible(), false);
  await foodCard.getByRole("spinbutton", { name: "Quantity for Coffee" }).fill("2");
  await coffee.click();
  await page.locator("#confirmFood").click();
  await page.locator("#foodReviewConfirm").click();
  await foodSummary.getByText("Food confirmed", { exact: true }).waitFor();
  assert.equal(await completedFood.evaluate(node => node.open), false);
  assert.equal(await foodCard.isVisible(), false);
  await foodSummary.click();
  await foodCard.getByText("2 × Coffee", { exact: true }).waitFor();

  assert.equal((await post("admin/settings", { albumEnabled: false }, { cookie: adminCookie })).status, 200);
  foodStage = "interest";
  foodInterest = null;
  const disabledState = page.waitForResponse(response => new URL(response.url()).pathname === "/photo-local/preview/state" && response.ok());
  await page.reload();
  assert.equal((await (await disabledState).json()).settings.albumEnabled, false);
  await details.getByText("RSVP confirmed", { exact: true }).waitFor();
  assert.equal(await album.isVisible(), false);
  await page.locator("#foodInterestYes").click();
  assert.equal(await completedFood.isVisible(), false);
  await page.locator("#confirmFoodInterest").click();
  await foodSummary.getByText("Food interest confirmed", { exact: true }).waitFor();
  assert.equal(await completedFood.evaluate(node => node.open), false);

  for (const kind of ["denied", "signed-out", "ordinary"]) {
    const blocked = await context.newPage();
    const photoRequests = [];
    blocked.on("request", request => {
      if (new URL(request.url()).pathname.startsWith("/photo-local/")) photoRequests.push(request.url());
    });
    if (kind === "ordinary") {
      await blocked.goto(origin + "/?EFGHJKLM");
      await blocked.locator("#invitationCard").waitFor();
      assert.equal(await blocked.evaluate(() => typeof window.RSVP_PHOTO_SHARING), "undefined");
    } else {
      await blocked.goto(origin + "/?" + kind + "=1#guest-preview=" + household);
      await blocked.locator("#guestStatus").waitFor();
      assert.equal(await blocked.locator("#invitationCard").isVisible(), false);
    }
    assert.equal(await blocked.getByRole("region", { name: "Guest album" }).isVisible(), false);
    assert.deepEqual(photoRequests, []);
    await blocked.close();
  }
  assert.deepEqual(pageErrors, []);
});

test("ordinary Photo Sharing stays bound to the validated invitation in each tab", { timeout: 30_000 }, async t => {
  const origin = "https://installed.example.test";
  const firstCode = "ABCDEFGH", secondCode = "JKLMNPQR", invalidCode = "23456789";
  const firstHousehold = "44444444-4444-4444-8444-444444444444";
  const secondHousehold = "55555555-5555-4555-8555-555555555555";
  const ids = { [firstCode]: firstHousehold, [secondCode]: secondHousehold };
  const requests = [], uploads = [], errors = [];
  let currentHousehold, revoked;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  context.setDefaultTimeout(7000);
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  const { mock, extra } = createFoodHarness("installed-invitation-photos", { root: repo });
  const sdk = mock + "\n" + extra + `
const priorInviteApi = client.functions.invoke;
client.functions.invoke = async (name, request) => {
  const { action, args } = request.body;
  if (action !== 'get_invitation_v2') return priorInviteApi(name, request);
  const id = ${JSON.stringify(ids)}[args.p_code];
  if (!id) return { data: null };
  if (args.p_code === '${firstCode}') await new Promise(resolve => { window.finishFixtureRsvp = resolve; });
  return { data: { ...window.__invite, household: { ...window.__invite.household, id } } };
};
const priorFetch = window.fetch;
window.fetch = (input, options) => String(input).startsWith('/photo-local/')
  ? localeFetch(input, options) : priorFetch(input, options);
`;
  const scripts = [
    '<script defer src="/js/photo-option.js"></script>',
    '<script defer src="/js/installed-preview.js"></script>',
    '<script defer src="/js/local-photo-state.js" data-installed-photo-store></script>',
  ].join("");
  const html = (await readFile(join(repo, "index.html"), "utf8")).replaceAll(/ integrity="[^"]*"/g, "")
    .replace(/<script[^>]*data-app-core[^>]*><\/script>/, script => script + scripts);
  const assets = {
    "/js/installed-preview.js": "deployment/photo-sharing/photo-sharing-preview/installed.js",
    "/js/local-photo-state.js": "deployment/photo-sharing/photo-sharing-preview/state.js",
  };
  const contentTypes = { ".css": "text/css", ".js": "application/javascript", ".json": "application/json" };
  function project(id) {
    return {
      ok: true, household: { id, guestCount: 2 },
      settings: { uploadsOpen: true, albumEnabled: true, perGuestLimit: 2, guestStorageProvider: "drive", destinationReady: true },
      uploads: [
        { id: "approved", name: id === firstHousehold ? "First published photo.png" : "Second published photo.png",
          status: "approved", src: `/photo-local/invitation/photos/approved?household=${id}` },
        { id: "pending", name: "Pending photo.png", householdId: id, status: "pending" },
      ],
    };
  }
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === "https://cdn.jsdelivr.net") return route.fulfill({ contentType: "application/javascript", body: sdk });
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
    if (url.pathname === "/js/photo-option.js") {
      return route.fulfill({ contentType: "application/javascript", body: "window.RSVP_LOCAL_PHOTO_INSTALLATION = { invitationUploads: true };" });
    }
    if (/^\/js\/config(?:\.production)?\.js$/.test(url.pathname)) {
      return route.fulfill({ contentType: "application/javascript",
        body: 'window.RSVP_CONFIG={supabaseUrl:"https://synthetic.invalid",supabaseKey:"sb_publishable_synthetic"};' });
    }
    if (url.pathname.startsWith("/photo-local/")) {
      const headers = await request.allHeaders();
      assert.equal(url.href.includes(firstCode) || url.href.includes(secondCode), false);
      assert.equal(headers.authorization, undefined);
      if (url.pathname === "/photo-local/session") {
        const body = request.postDataJSON();
        const id = ids[body.code];
        assert.equal(request.method(), "POST");
        assert.deepEqual(body, { role: "invitation", code: body.code });
        assert.ok(id);
        requests.push(["authorize", id]);
        if (revoked === id) return route.fulfill({ status: 401, json: { ok: false } });
        currentHousehold = id;
        return route.fulfill({ json: { ok: true, householdId: id, expiresIn: 600 } });
      }
      const id = headers["x-photo-household"] || url.searchParams.get("household");
      assert.ok(Object.values(ids).includes(id));
      requests.push([url.pathname.split("/").at(-1), id]);
      if (id !== currentHousehold || revoked === id) return route.fulfill({ status: 403, json: { ok: false } });
      if (url.pathname === "/photo-local/invitation/state") return route.fulfill({ json: project(id) });
      if (url.pathname === "/photo-local/invitation/photos/approved") return route.fulfill({ contentType: "image/png", body: sample });
      assert.equal(url.pathname, "/photo-local/invitation/uploads");
      assert.equal(request.method(), "POST");
      assert.ok(request.postDataBuffer().includes(sample));
      uploads.push(id);
      return route.fulfill({ json: { ...project(id), uploadedCount: 1 } });
    }
    if (contentTypes[extname(url.pathname)] && /^\/(?:css|js|locales)\//.test(url.pathname)) {
      return route.fulfill({ path: join(repo, assets[url.pathname] ?? url.pathname.slice(1)), contentType: contentTypes[extname(url.pathname)] });
    }
    return route.fulfill({ status: 404 });
  });

  const first = await context.newPage();
  await first.goto(origin + "/?" + invalidCode);
  await first.locator("#guestStatus").getByText(/no invitation was found/i).waitFor();
  assert.equal(await first.locator("#inviteCode").inputValue(), invalidCode, "An unrecognized RSVP code can still be corrected in the form");
  assert.deepEqual(requests, []);
  await first.goto(origin + "/?" + firstCode);
  await first.waitForFunction(() => !!window.finishFixtureRsvp);
  assert.deepEqual(requests, [], "Photo authorization waits for the RSVP response");
  await first.evaluate(() => window.finishFixtureRsvp());
  const sharing = first.locator("#guestPhotoSharing");
  const photo = sharing.locator("img").first();
  await photo.waitFor();
  assert.equal(await photo.getAttribute("src"), `/photo-local/invitation/photos/approved?household=${firstHousehold}`);
  assert.match(await sharing.locator("#guestPhotoSharingUsage").innerText(), /1 of 4/);
  assert.equal(await sharing.getByText("Pending photo.png", { exact: true }).count(), 0);
  assert.equal(await first.locator("#inviteCode").inputValue(), "");
  assert.equal(new URL(first.url()).search, "");
  assert.equal(await first.evaluate(code => Object.values(localStorage).some(value => value.includes(code)), firstCode), false);
  await sharing.locator("input[type=file]").setInputFiles({ name: "Guest file.png", mimeType: "image/png", buffer: sample });

  const second = await context.newPage();
  await second.goto(origin + "/?" + secondCode);
  await second.locator("#guestPhotoSharing img").first().waitFor();
  assert.equal(currentHousehold, secondHousehold);
  await sharing.getByRole("button", { name: "Share selected photos", exact: true }).click();
  await sharing.getByText("Photos shared with the organizers (1).", { exact: true }).waitFor();
  assert.deepEqual(uploads, [firstHousehold]);

  revoked = firstHousehold;
  await first.bringToFront();
  await first.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await sharing.waitFor({ state: "hidden" });
  assert.equal(await sharing.locator("img").count(), 0);
  assert.deepEqual(errors, []);
});
