// Real browser SDK and Studio gateway over an isolated application database.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
const { chromium, webkit } = require("playwright");
const { createGuestJourneyFixture } = require("./helpers/published-guest-journey.cjs");

const origin = "https://published-guest.example.invalid";
const photoRoute = "/functions/v1/photo-sharing";
const signedPhotoPath = /^\/storage\/v1\/object\/upload\/sign\/rsvp-photos\/(guest-\d+)\.(png|jpg)$/;
const signedPhotoToken = "test-signed-token";
const approvedMedia = photoRoute + "?media=synthetic-approved-photo";
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGYAAAKKAQTVKY8NAAAAAElFTkSuQmCC", "base64",
);
const sdkPackage = require.resolve("@supabase/supabase-js/package.json");
const { version: sdkVersion } = require(sdkPackage);
const sdkUrl = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@" + sdkVersion + "/dist/umd/supabase.min.js";
const sdk = readFileSync(join(dirname(sdkPackage), "dist/umd/supabase.js"));
const integrity = 'integrity="sha384-' + createHash("sha384").update(sdk).digest("base64") + '"';
const site = resolve(process.env.RSVP_TEST_SITE_ROOT || join(__dirname, ".."));
const html = readFileSync(join(site, "index.html"), "utf8");
const sdkScript = [...html.matchAll(/<script\b[^>]*>/g)].find(([tag]) =>
  tag.includes('src="' + sdkUrl + '"'),
)?.[0];
assert.match(sdkScript, /\bintegrity="[^"]+"/, "The checkout must use the pinned SDK");

const invite = person => origin + "/?" + person.code;
const choice = (page, index, answer) =>
  page.locator("#rsvpRows fieldset").nth(index).locator("input[value=" + answer + "]");
async function assertPinnedReview(page, buttonId) {
  const footer = page.locator("#guestResponseFooter");
  await footer.locator("#" + buttonId).waitFor();
  assert.deepEqual(await footer.locator("button:visible").evaluateAll(nodes => nodes.map(node => node.id)), [buttonId]);
  assert.equal(await page.locator("#responseFoodCheck").isHidden(), true, "the food status panel clears when Review is available");
  const placement = await footer.evaluate(node => {
    const start = node.getBoundingClientRect();
    const initialY = scrollY;
    const maxY = document.documentElement.scrollHeight - innerHeight;
    window.scrollTo({ top: initialY > 0 ? 0 : Math.min(250, maxY), behavior: "instant" });
    const moved = scrollY !== initialY;
    const end = node.getBoundingClientRect();
    window.scrollTo({ top: initialY, behavior: "instant" });
    return { position: getComputedStyle(node).position, bottom: innerHeight - start.bottom,
      canScroll: maxY > 1, moved, offset: end.top - start.top };
  });
  assert.equal(placement.position, "fixed");
  assert.ok(Math.abs(placement.bottom) <= 1, "Review is pinned to the bottom of the viewport");
  if (placement.canScroll) assert.ok(placement.moved, "the invitation scrolls beneath Review");
  assert.equal(placement.offset, 0, "the Review action stays stationary while scrolling");
}
async function assertCommentReachable(page) {
  const visible = await page.locator("#rsvpCommentLabel").evaluate(label => {
    const box = label.getBoundingClientRect();
    const footer = document.getElementById("guestResponseFooter").getBoundingClientRect();
    return label === document.activeElement && box.top >= 0 && box.bottom <= footer.top;
  });
  assert.ok(visible, "Next focuses the optional comment above the pinned Review action");
}
const completedResponses = page => page.locator("#invitationCard #guestCompletedResponses");
const completedVenue = page => completedResponses(page).locator("#guestCompletedVenue");
const completedRsvp = page => completedResponses(page).locator("#guestCompletedRsvp");
const completedFood = page => completedResponses(page).locator("#guestCompletedFood");
async function openCompletedResponse(disclosure) {
  await disclosure.waitFor();
  assert.equal(await disclosure.evaluate(node => node.open), false, "a completed response starts collapsed");
  await disclosure.locator(":scope > summary").press("Enter");
  assert.equal(await disclosure.evaluate(node => node.open), true, "the keyboard opens the completed response");
}
async function selectPhotoTab(page, name) {
  const sharing = page.locator("#guestPhotoSharing");
  await sharing.getByRole("tab", { name, exact: true }).press("Enter");
  await sharing.getByRole("tab", { name, exact: true, selected: true }).waitFor();
  await sharing.getByRole("tabpanel", { name, exact: true }).waitFor();
}
const openInvite = async (page, person) => {
  await page.goto(invite(person));
  const householdName = page.locator("#householdName").filter({ hasText: person.name });
  await householdName.waitFor();
  assert.equal(await householdName.innerText(), person.name);
  assert.equal(new URL(page.url()).search, "");
};

async function main() {
  const fixture = await createGuestJourneyFixture(origin);
  const requests = [];
  const errors = [];
  const interceptedConfigs = new Set();
  const dropNextResponse = new Set();
  const combinedAction = "submit_household_response";
  let failNextCombined = false;
  const calls = (action, person) => requests.filter(request =>
    request.action === action && (!person || request.args.p_code === person.code),
  );
  let browser;
  try {
    const engine = process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium;
    browser = await engine.launch();
    async function guestPage(width, photoResponse, photoUploads, { preparesPhotos = false } = {}) {
      const context = await browser.newContext({
        viewport: { width, height: 1060 },
        serviceWorkers: "block",
      });
      await context.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "en"),
      );
      if (photoUploads) await context.addInitScript(({ origin, pathPattern, token }) => {
        // Capture the native XHR body before route interception, which can omit WebKit's File bytes.
        const signedPath = new RegExp(pathPattern);
        const requests = new WeakMap();
        const xhr = window.XMLHttpRequest.prototype;
        const { open, send } = xhr;
        window.fixturePhotoTransfers = [];
        xhr.open = function (...args) {
          const [method, target] = args;
          const url = new URL(target, window.location.href);
          const match = signedPath.exec(url.pathname);
          if (method === "PUT" && url.origin === origin && match && url.searchParams.size === 1 &&
              url.searchParams.get("token") === token) requests.set(this, match[1]);
          else requests.delete(this);
          return open.apply(this, args);
        };
        xhr.send = function (body) {
          const id = requests.get(this);
          if (id) window.fixturePhotoTransfers.push({
            id, bytes: body instanceof Blob ? body.arrayBuffer().then(bytes => [...new Uint8Array(bytes)]) : null,
          });
          return send.call(this, body);
        };
      }, { origin, pathPattern: signedPhotoPath.source, token: signedPhotoToken });
      // Fulfill all requests in-process. Never continue to a live connection.
      await context.route("**/*", async route => {
        const request = route.request();
        const url = new URL(request.url());
        const method = request.method();
        try {
          if (url.href === sdkUrl && method === "GET") {
            return route.fulfill({
              contentType: "application/javascript",
              headers: { "access-control-allow-origin": "*" },
              body: sdk,
            });
          }
          assert.equal(url.origin, origin, "Unexpected browser origin");
          if (method === "GET" && url.protocol === "blob:") return route.continue();
          if (method === "GET" && url.pathname === "/") {
            return route.fulfill({
              contentType: "text/html",
              body: html.replace(sdkScript, sdkScript.replace(/\bintegrity="[^"]+"/, integrity)),
            });
          }
          if (method === "GET" && ["/js/config.js", "/js/config.production.js"].includes(url.pathname)) {
            interceptedConfigs.add(url.pathname);
            const config = { supabaseUrl: origin, supabaseKey: "sb_publishable_synthetic" };
            return route.fulfill({
              contentType: "application/javascript",
              body: "window.RSVP_CONFIG=" + JSON.stringify(config) + ";",
            });
          }
          if (method === "GET" && /^\/(?:js\/[\w.-]+\.js|css\/[\w.-]+\.css|locales\/[\w/-]+\.json)$/.test(url.pathname)) {
            return route.fulfill({ path: join(site, url.pathname) });
          }
          if (method === "GET" && /^\/js\/vendor\/photo-preparation\/[\w.-]+\/[\w.-]+\.(js|wasm)$/.test(url.pathname)) {
            return route.fulfill({ path: join(site, url.pathname),
              contentType: url.pathname.endsWith(".wasm") ? "application/wasm" : "application/javascript" });
          }
          if (method === "GET" && url.pathname === "/favicon.ico")
            return route.fulfill({ status: 204 });
          if (method === "POST" && url.pathname === "/rest/v1/rpc/get_language_configuration") {
            assert.deepEqual(JSON.parse(request.postData()), {});
            return route.fulfill({ json: await fixture.languageConfiguration() });
          }
          if (method === "GET" && url.pathname + url.search === approvedMedia) {
            return route.fulfill({ contentType: "image/png", body: pixel });
          }
          const signedUpload = url.pathname.match(signedPhotoPath);
          if (method === "PUT" && signedUpload && photoUploads) {
            const photo = photoUploads.get(signedUpload[1]);
            assert(photo, "the browser uses a reservation's signed path");
            assert.deepEqual([...url.searchParams], [["token", signedPhotoToken]]);
            const headers = await request.allHeaders();
            assert.equal(headers["content-type"], photo.type);
            assert.equal(headers.apikey, "sb_publishable_synthetic");
            assert.equal(headers.authorization, undefined);
            photo.transfers++;
            if (photo.failFirst && photo.transfers === 1)
              return route.fulfill({ status: 502, json: { message: "Synthetic transfer failure" } });
            return route.fulfill({ json: { Key: `rsvp-photos/${signedUpload[1]}.${signedUpload[2]}` } });
          }
          if (method === "POST" && url.pathname === photoRoute) {
            const body = request.postDataJSON();
            const headers = await request.allHeaders();
            assert(fixture.households.some(household => household.code === body.code), "Photo state uses the current fixture invitation");
            assert.equal(headers.apikey, "sb_publishable_synthetic");
            assert.equal(headers.authorization, undefined);
            if (photoUploads && body.action === "reserve") {
              assert.match(body.name, preparesPhotos ? /^photo-\d+\.jpg$/ : /^photo-\d+\.png$/);
              assert.equal(body.type, preparesPhotos ? "image/jpeg" : "image/png");
              if (preparesPhotos) assert(body.size > 12 && body.size <= 2 * 1024 * 1024);
              else assert.equal(body.size, pixel.length);
              const id = `guest-${photoUploads.size + 1}`;
              photoUploads.set(id, { transfers: 0, finishes: 0, type: body.type, size: body.size,
                failFirst: !preparesPhotos && photoUploads.size === 1 });
              return route.fulfill({ json: {
                id, uploadType: "supabase", bucket: "rsvp-photos", path: `${id}.${preparesPhotos ? "jpg" : "png"}`, token: signedPhotoToken,
              } });
            }
            if (photoUploads && body.action === "finish") {
              const photo = photoUploads.get(body.id);
              assert(photo && photo.transfers > Number(photo.failFirst), "the selected bytes arrive before the receipt");
              photo.finishes++;
              if (!preparesPhotos && body.id === "guest-3" && photo.finishes === 1)
                return route.fulfill({ status: 429, json: { error: "rate_limited" }, headers: { "Retry-After": "2" } });
              return route.fulfill({ json: { ok: true } });
            }
            assert.deepEqual(body, { action: "state", code: body.code });
            return route.fulfill(await photoResponse?.() || { json: {
              settings: { mode: "supabase", uploadsOpen: true, guestAlbumVisible: false, maxPerHousehold: 20 },
              photos: [], remaining: 20,
            } });
          }
          assert.equal(method, "POST", "Unexpected browser request method");
          assert.equal(url.pathname, "/functions/v1/guest-gateway", "Unexpected browser endpoint");
          const body = request.postData();
          const { action, args } = JSON.parse(body);
          if ((action === combinedAction || action === "submit_guest_review") && failNextCombined) {
            failNextCombined = false;
            requests.push({ action, args, status: 503, dropped: false });
            return route.fulfill({ status: 503, json: { error: "Synthetic request unavailable" } });
          }
          const response = await fixture.gateway(new Request(url, {
            method,
            headers: await request.allHeaders(),
            body,
          }));
          const dropped = response.ok && dropNextResponse.delete(action);
          requests.push({ action, args, status: response.status, dropped });
          return dropped ? route.abort("failed") : route.fulfill({
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: await response.text(),
          });
        } catch (error) {
          errors.push(method + " " + url + "\n" + error.stack);
          return route.abort();
        }
      });
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.stack));
      return page;
    }

    const [primary, competing, bringingFood, decliningFood, answeredFoodFirst] = fixture.households;
    let photoSettings = "disabled";
    let pauseQuotaReads = false;
    let blockedQuotaReads = 0;
    const photoUploads = new Map();
    const guest = await guestPage(390, async () => {
      if (photoSettings === "unavailable") return { status: 503, body: "Temporarily unavailable" };
      if (photoSettings === "forbidden") return { status: 403, body: "Forbidden" };
      if (pauseQuotaReads) {
        blockedQuotaReads++;
        return { status: 429, json: { error: "rate_limited" }, headers: { "Retry-After": "2" } };
      }
      const enabled = photoSettings === "enabled" || photoSettings === "before-only";
      const uploadsOpen = enabled && (photoSettings !== "before-only" || (await fixture.responseState(primary)).submissions === 0);
      return { json: {
        settings: { mode: "drive-copy", uploadsOpen, guestAlbumVisible: enabled, maxPerHousehold: 20,
          uploadPreferences: { guestConcurrency: 2, maxBytes: 8388608, convertHeic: false, resizeOversized: false } },
        photos: enabled ? [{ id: "approved-photo", name: "approved.png", type: "image/png", size: pixel.length,
          mode: "drive-copy", status: "approved", uploadedAt: "2026-12-11T12:00:00Z",
          source: "local", url: approvedMedia, thumbnailUrl: approvedMedia }] : [],
        remaining: 20 - photoUploads.size,
      } };
    }, photoUploads);
    const otherGuest = await guestPage(1160);
    const confirmRsvp = guest.locator("#confirmRsvp");
    const comment = "Synthetic review note";

    await openInvite(guest, primary);
    const weekend = await guest.locator("#eventDate").innerText();
    assert.match(weekend, /12\s*–\s*13 June 2027/, "the headline covers both days of the invitation");
    const sessionDates = await guest.locator("#rsvpRows .guest-session-date").allTextContents();
    assert.equal(sessionDates.length, 2);
    assert.match(sessionDates[0], /Saturday,? 12 June/);
    assert.match(sessionDates[1], /Sunday,? 13 June/);
    const choosePhotos = guest.getByRole("button", { name: "Choose photos" });
    const sharing = guest.locator("#guestPhotoSharing");
    const guestAlbum = sharing.locator(".guest-photo-album");
    const approvedPhoto = guestAlbum.locator('[data-photo-id="approved-photo"]');
    const sharingTitle = sharing.getByRole("heading", { name: "Photo Sharing", exact: true });
    const allowance = guest.locator(".guest-photo-allowance");
    const sessionPhotos = guest.locator("[data-guest-photo-upload]");
    const sessionHeading = guest.getByRole("heading", { name: "Uploads this session", exact: true });
    async function assertUploadsHidden() {
      assert.equal(await sharing.getByRole("tab", { name: "Upload photos", exact: true }).count(), 0);
      assert.equal(await sharing.locator(".guest-photo-upload").isHidden(), true);
      assert.equal(await guest.getByText("Uploads are closed", { exact: true }).isHidden(), true);
      assert.equal(await guest.locator("#guestPhotoSharingHelp").isHidden(), true);
      assert.equal(await guest.locator("#guestPhotoSharingStatus").isHidden(), true);
      assert.equal(await allowance.isHidden(), true);
      assert.equal(await choosePhotos.isHidden(), true);
      assert.equal(await sessionHeading.isHidden(), true);
      assert.equal(await sessionPhotos.filter({ visible: true }).count(), 0);
    }
    async function assertGalleryOnly() {
      await approvedPhoto.waitFor();
      assert.equal(await sharingTitle.isVisible(), true);
      await assertUploadsHidden();
    }
    await guest.waitForFunction(() => window.RSVP_PHOTO_SHARING?.isReady());
    assert.equal(await sharing.isHidden(), true, "a loaded invitation with both photo features disabled has no panel");
    await assertUploadsHidden();
    assert.equal(await guestAlbum.isHidden(), true);
    photoSettings = "before-only";
    await guest.evaluate(() => window.dispatchEvent(new Event("online")));
    await approvedPhoto.waitFor();
    assert.equal(await sharing.locator(".panel").count(), 1, "the gallery and uploads share one panel");
    assert.equal(await sharing.getByRole("tab", { name: "All photos", exact: true, selected: true }).isVisible(), true);
    assert.equal(await choosePhotos.isHidden(), true);
    await selectPhotoTab(guest, "Upload photos");
    await choosePhotos.waitFor();
    assert.equal(await guestAlbum.isHidden(), true);
    photoSettings = "unavailable";
    await guest.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(await choosePhotos.isVisible(), true, "transient refresh failures retain the active invitation controls");
    await selectPhotoTab(guest, "All photos");
    await approvedPhoto.waitFor();
    await selectPhotoTab(guest, "Upload photos");
    photoSettings = "forbidden";
    await guest.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await choosePhotos.waitFor({ state: "hidden" });
    await guestAlbum.waitFor({ state: "hidden" });
    assert.equal(await guest.locator("#guestPhotoSharing").isHidden(), true, "a revoked invitation shows no quota");
    photoSettings = "before-only";
    await guest.evaluate(() => window.dispatchEvent(new Event("focus")));
    await approvedPhoto.waitFor();
    await selectPhotoTab(guest, "Upload photos");
    await choosePhotos.waitFor();
    const photoInput = guest.locator("#guestPhotoSharing input[type=file]");
    const received = sessionPhotos.getByText("Received for review", { exact: true });
    const pickerReady = () => choosePhotos.and(guest.locator(":enabled")).waitFor();
    const samplePhoto = name => ({ name, mimeType: "image/png", buffer: pixel });
    pauseQuotaReads = true;
    const [picker] = await Promise.all([guest.waitForEvent("filechooser"), choosePhotos.click()]);
    await picker.setFiles([samplePhoto("first.png"), samplePhoto("second.png"),
      { ...samplePhoto("oversized.png"), buffer: Buffer.alloc(8 * 1024 * 1024 + 1) }]);
    await sessionHeading.waitFor();
    await received.waitFor();
    const retryUpload = sessionPhotos.getByRole("button", { name: /^Retry upload/ });
    await retryUpload.waitFor();
    await pickerReady();
    assert(blockedQuotaReads > 0, "the post-upload allowance read was throttled");
    await allowance.getByText("1 of 20 photos shared by your household", { exact: true }).waitFor({ timeout: 5000 });
    await allowance.getByText("19 photos left to share", { exact: true }).waitFor();
    assert.equal(photoUploads.size, 2, "oversized files never reserve a household slot");
    await guest.waitForFunction(() => [...document.querySelectorAll("[data-guest-photo-upload] img")]
      .filter(image => image.src.startsWith("blob:") && image.naturalWidth > 0).length === 2);
    await photoInput.setInputFiles(samplePhoto("third.png"));
    const waitingPhoto = sessionPhotos.nth(2);
    await waitingPhoto.getByText("Waiting to retry automatically…", { exact: true }).waitFor();
    assert.equal(await waitingPhoto.getByRole("button", { name: /^Retry upload/ }).count(), 0);
    await received.nth(1).waitFor();
    await pickerReady();
    await retryUpload.click();
    await received.nth(2).waitFor();
    await allowance.getByText("3 of 20 photos shared by your household", { exact: true }).waitFor();
    assert.equal(await allowance.locator("progress").evaluate(meter => meter.value), 3);
    pauseQuotaReads = false;
    await guest.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(await allowance.getByText("3 of 20 photos shared by your household", { exact: true }).isVisible(), true,
      "an authoritative refresh does not count confirmed receipts twice");
    assert.equal(await sessionPhotos.count(), 3, "each selection leaves a receipt in the current invitation session");
    assert.deepEqual([...photoUploads.values()].map(photo => [photo.transfers, photo.finishes]), [[1, 1], [2, 1], [1, 2]],
      "the failed transfer retries after a later upload, and the throttled finish retries without resending bytes");
    const transfers = await guest.evaluate(() => Promise.all(window.fixturePhotoTransfers.map(async ({ id, bytes }) =>
      [id, await bytes],
    )));
    assert.deepEqual(transfers.sort(([left], [right]) => left.localeCompare(right)),
      [...photoUploads].flatMap(([id, photo]) => Array.from({ length: photo.transfers }, () => [id, [...pixel]])),
      "every signed transfer sends the selected raw image bytes to its reserved path");
    await selectPhotoTab(guest, "All photos");
    await approvedPhoto.waitFor();
    assert.equal(await guestAlbum.locator(".guest-photo-album-entry").count(), 1, "pending receipts are separate from the approved album");
    await selectPhotoTab(guest, "Upload photos");
    assert.equal(await received.count(), 3, "switching tabs preserves the session list");
    await assertPinnedReview(guest, "saveRsvp");
    await choice(guest, 0, "attending").check();
    await guest.locator("#saveRsvp").click();
    await guest.locator("#guestStatus.warning").waitFor();
    assert.equal(await confirmRsvp.isVisible(), false);
    assert.equal(calls("submit_household_rsvp").length, 0);

    const companion = guest.locator(".guest-add-person");
    await companion.locator("summary").click();
    await companion.locator("input").nth(0).fill("Synthetic");
    await companion.locator("input").nth(1).fill("Companion");
    const saveCompanion = companion.locator("button[type=submit]");
    dropNextResponse.add("add_household_guest");
    await saveCompanion.click();
    await companion.locator("[role=status]:not(:empty)").waitFor();
    await saveCompanion.click();
    const companionChoices = guest.locator('#rsvpRows fieldset[aria-label="Synthetic Companion"]');
    await companionChoices.nth(1).waitFor();
    assert.equal(await companionChoices.count(), 2, "The companion inherits both sessions");
    assert.equal(await choice(guest, 0, "attending").isChecked(), true);
    const added = calls("add_household_guest", primary);
    assert.deepEqual(added.map(({ status, dropped }) => [status, dropped]), [[200, true], [200, false]]);
    assert.deepEqual(added[0].args, added[1].args, "The companion retry uses the same guest ID");

    for (const [index, answer] of ["attending", "declined", "declined", "attending"].entries())
      await choice(guest, index, answer).check();
    await guest.locator("#rsvpNext").press("Enter");
    await assertCommentReachable(guest);
    await guest.locator("#rsvpCommentDisclosure summary").press("Enter");
    await guest.locator("#rsvpComment").fill(comment);
    await guest.locator("#saveRsvp").click();
    await confirmRsvp.waitFor();
    assert.equal(await completedResponses(guest).isHidden(), true, "an unsubmitted review stays expanded");
    assert.deepEqual(await guest.locator("#rsvpReviewRows .guest-session-date").allTextContents(), sessionDates);
    assert.equal(await guest.locator("#rsvpReviewRows li").count(), 4);
    assert.match(await guest.locator("#rsvpReviewRows").innerText(), /not attending/i);
    assert.equal(await guest.locator("#rsvpCommentPreview p").textContent(), comment);
    assert.equal(calls("submit_household_rsvp").length, 0, "Review only reads local choices");

    dropNextResponse.add("submit_household_rsvp");
    await confirmRsvp.click();
    await guest.locator("#guestStatus.error").waitFor();
    await confirmRsvp.click();
    await guest.locator("#guestStatus.success").waitFor();
    const submitted = calls("submit_household_rsvp", primary);
    assert.deepEqual(submitted.map(({ status, dropped }) => [status, dropped]), [[200, true], [200, false]]);
    assert.deepEqual(submitted[0].args, submitted[1].args, "The RSVP retry uses the same request ID");
    const companionId = added[0].args.p_guest_id;
    const [ceremony, reception] = fixture.sessions;
    const answers = new Map(submitted[1].args.p_responses.map(reply =>
      [reply.guest_id + "/" + reply.session_id, reply.status],
    ));
    assert.deepEqual(answers, new Map([
      [primary.guest + "/" + ceremony, "attending"],
      [companionId + "/" + ceremony, "declined"],
      [primary.guest + "/" + reception, "declined"],
      [companionId + "/" + reception, "attending"],
    ]));
    assert.equal(await confirmRsvp.isVisible(), false);
    await assertGalleryOnly();
    photoSettings = "disabled";
    await guest.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    assert.equal(await sharing.isHidden(), true, "receipts cannot keep disabled Photo Sharing visible");
    await assertUploadsHidden();
    photoSettings = "enabled";
    await guest.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await selectPhotoTab(guest, "Upload photos");
    await received.nth(2).waitFor();
    assert.equal(await received.count(), 3, "reopening uploads in the same invitation restores all session receipts");

    photoSettings = "before-only";
    await guest.reload();
    await guest.locator("#codeCard").waitFor();
    assert.equal(await guest.locator("#invitationCard").isVisible(), false);
    await guest.locator("#inviteCode").fill(primary.code);
    await guest.locator("#codeForm button").click();
    await openCompletedResponse(completedVenue(guest));
    const venueDates = completedVenue(guest).locator("summary time");
    assert.deepEqual(await venueDates.evaluateAll(dates => dates.map(date => date.dateTime)),
      ["2027-06-12", "2027-06-13"], "both session dates are shown even at the same venue");
    assert.equal(await completedVenue(guest).locator("#guestAttendingVenues .guest-confirmed-session").count(), 2);
    assert.equal(await guest.locator("#guestInvitationDate").count(), 0, "the household heading omits the date range");
    assert.deepEqual(await completedVenue(guest).locator("#guestAttendingVenues .guest-session-date").allTextContents(), sessionDates);
    assert.equal(await completedFood(guest).isHidden(), true, "disabled Food does not add a disclosure");
    await openCompletedResponse(completedRsvp(guest));
    await assertGalleryOnly();
    photoSettings = "enabled";
    await guest.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await selectPhotoTab(guest, "Upload photos");
    assert.equal(await sessionHeading.isHidden(), true, "reloading clears the session list");
    const savedComment = guest.locator("#rsvpCommentPreview p");
    await savedComment.waitFor();
    assert.equal(await savedComment.textContent(), comment);
    assert.equal(await guest.locator("#rsvpReviewRows li").count(), 4);
    assert.equal(await confirmRsvp.isVisible(), false);

    await fixture.startNextVisit();
    await fixture.correct(primary, "declined");
    await openInvite(guest, primary);
    await openCompletedResponse(completedVenue(guest));
    assert.deepEqual(await completedVenue(guest).locator(".guest-confirmed-session h3").allTextContents(),
      ["Reception"], "only sessions with an attending household member remain in Venue");
    assert.equal(await venueDates.getAttribute("datetime"), "2027-06-13",
      "the Venue summary drops sessions declined by everyone");
    assert.deepEqual(await completedVenue(guest).locator("#guestAttendingVenues .guest-session-date").allTextContents(), [sessionDates[1]]);
    await openCompletedResponse(completedRsvp(guest));
    assert.match(await guest.locator("#rsvpReviewRows li").first().innerText(), /not attending/i);
    assert.equal(await confirmRsvp.isVisible(), false, "A direct correction keeps the response locked");
    assert.equal(await choice(guest, 0, "declined").isChecked(), true);
    assert.equal(await choice(guest, 0, "attending").isDisabled(), true);
    assert.equal(await guest.locator("#saveRsvp").isVisible(), false);
    assert.equal(await guest.locator("#guestResponseFooter").isHidden(), true, "a locked RSVP has no fixed actions");
    assert.deepEqual(await fixture.responseState(primary), { rsvp: "locked", food: null, submissions: 1 });

    await fixture.expireDeadline();
    await openInvite(otherGuest, competing);
    assert.equal(await choice(otherGuest, 0, "attending").isDisabled(), true, "a freshly loaded closed RSVP is read-only");
    assert.equal(await otherGuest.locator("#saveRsvp").isVisible(), false);
    await fixture.resetDeadline();
    await openInvite(otherGuest, competing);
    await assertPinnedReview(otherGuest, "saveRsvp");
    await choice(otherGuest, 0, "attending").check();
    await choice(otherGuest, 1, "declined").check();
    await otherGuest.locator("#saveRsvp").click();
    const confirmLate = otherGuest.locator("#confirmRsvp");
    await confirmLate.waitFor();
    await fixture.expireDeadline();
    await confirmLate.click();
    await otherGuest.locator("#guestStatus.error").waitFor();
    assert.equal(await confirmLate.isVisible(), true);
    await fixture.allowLate(competing);
    await confirmLate.click();
    await otherGuest.locator("#guestStatus.success").waitFor();
    const late = calls("submit_household_rsvp", competing);
    assert.deepEqual(late.map(request => request.status), [400, 200]);
    assert.deepEqual(late[0].args, late[1].args);

    await fixture.startNextVisit();
    await fixture.enableFood();
    await openInvite(guest, primary);
    await openInvite(otherGuest, competing);
    const foodChoice = page => page.locator("#foodList button[data-item-id]");
    async function assertReturningFood(page) {
      await page.getByRole("heading", { name: "Choose food to bring", exact: true }).waitFor();
      assert.equal(await page.locator("#rsvpReviewTitle").innerText(), "Your RSVP");
      assert.equal(await page.locator("#foodInterestHost").isHidden(), true);
    }
    for (const page of [guest, otherGuest]) {
      await completedRsvp(page).waitFor();
      assert.equal(await completedFood(page).isHidden(), true, "unanswered Food does not collapse with a saved RSVP");
      await page.locator("#foodInterestYes").click();
      await page.locator("#confirmFoodInterest").click();
      await openCompletedResponse(completedFood(page));
      await page.locator('.food-interest-choices[data-confirmed="true"] #foodInterestYes[aria-pressed="true"]:disabled').waitFor();
      assert.equal(await page.locator("#foodList").isHidden(), true);
      assert.equal(await page.locator("#confirmFood").isHidden(), true);
    }
    await fixture.resetDeadline();
    await fixture.saveFoodInterest(answeredFoodFirst, true);
    const foodFirstPage = await guestPage(390);
    await openInvite(foodFirstPage, answeredFoodFirst);
    await completedFood(foodFirstPage).waitFor();
    assert.equal(await completedRsvp(foodFirstPage).isHidden(), true, "an unanswered RSVP stays editable");
    assert.equal(await completedVenue(foodFirstPage).isHidden(), true, "venue details stay with the unanswered RSVP");
    assert.equal(await choice(foodFirstPage, 0, "attending").isEnabled(), true);
    await foodFirstPage.context().close();
    const returning = [[guest, primary, "Alex", "Not attending"], [otherGuest, competing, "Sam", "Attending"]];
    for (const [, person] of returning) {
      const response = await fixture.responseState(person);
      assert.equal(response.rsvp, "locked");
      assert.equal(response.food, true);
    }
    assert.equal(calls("set_household_food_claim").length, 0);

    await fixture.openFoodChoices();
    await fixture.startNextVisit();
    for (const [page, person, firstName, answer] of returning) {
      await openInvite(page, person);
      await openCompletedResponse(completedRsvp(page));
      await assertReturningFood(page);
      await foodChoice(page).waitFor();
      assert.equal(await completedFood(page).isHidden(), true, "Food choices reopen when the selection stage starts");
      const savedRsvp = page.locator("#rsvpReview");
      assert.equal(await savedRsvp.isVisible(), true);
      const guestReply = savedRsvp.locator("li").filter({ hasText: firstName }).first();
      assert.equal(await guestReply.locator("strong").innerText(), answer);
      assert.equal(await savedRsvp.evaluate(node => !!(
        node.compareDocumentPosition(document.getElementById("foodCard")) & Node.DOCUMENT_POSITION_FOLLOWING
      )), true, "the saved RSVP precedes the food menu");
      assert.equal(await page.locator("#confirmRsvp").isVisible(), false);
    }
    // Both pages already display the last unit. Dispatch both clicks without a
    // focus change refreshing one page before it submits the competing claim.
    const claims = [guest, otherGuest].map(page => page.waitForResponse(response =>
      response.url() === origin + "/functions/v1/guest-gateway" &&
      response.request().postDataJSON()?.action === "set_household_food_claim",
    ));
    await Promise.all([
      ...claims,
      foodChoice(guest).evaluate(button => button.click()),
      foodChoice(otherGuest).evaluate(button => button.click()),
    ]);
    const food = calls("set_household_food_claim");
    assert.deepEqual(food.map(request => request.status).sort(), [200, 400]);
    const primaryWon = food.find(request => request.status === 200).args.p_code === primary.code;
    const winningGuest = primaryWon ? guest : otherGuest;
    const winner = primaryWon ? primary : competing;
    const losingGuest = primaryWon ? otherGuest : guest;
    await losingGuest.locator("#guestStatus.error").waitFor();
    assert.equal(await losingGuest.locator("#confirmFood").isVisible(), false);

    await winningGuest.locator("#confirmFood").click();
    assert.match(await winningGuest.locator("#foodReview .food-review-list").innerText(), /1 × Synthetic fruit basket/);
    assert.equal(await completedFood(winningGuest).isHidden(), true, "a Food review remains expanded before confirmation");
    await winningGuest.getByRole("button", { name: "Confirm food choices", exact: true }).click();
    const confirmation = winningGuest.locator("#foodReview [role=status]");
    await openCompletedResponse(completedFood(winningGuest));
    await confirmation.waitFor();
    assert.match(await confirmation.innerText(), /confirmed/i);
    const [confirmed] = calls("confirm_household_food", winner);
    assert.equal(confirmed.status, 200);
    assert.deepEqual(confirmed.args.p_expected_claims, [{ food_item_id: fixture.item, quantity: 1 }]);

    await openInvite(winningGuest, winner);
    await completedFood(winningGuest).waitFor();
    assert.equal(await winningGuest.locator("#guestInvitationDate").count(), 0);
    assert.equal(await winningGuest.locator("#eventDate").isHidden(), true);
    assert.equal(await completedVenue(winningGuest).locator("summary time").first().isVisible(), true,
      "the collapsed Venue row keeps the session date after confirmation");
    assert.deepEqual(await completedResponses(winningGuest).locator("details:not(.hidden) > summary .guest-completed-label").allTextContents(),
      ["Venue", "RSVP", "Food"], "the invitation includes all three disclosures in order");
    assert.equal(await completedRsvp(winningGuest).locator(".guest-completed-status").innerText(), "Attending");
    assert.equal(await completedFood(winningGuest).locator(":scope > summary .guest-answer-value").innerText(), "I can bring food.");
    assert.equal(await winningGuest.getByRole("heading", { name: "Your responses", exact: true }).count(), 0);
    const chooser = winningGuest.getByRole("button", { name: "Choose photos", exact: true });
    if (primaryWon) await selectPhotoTab(winningGuest, "Upload photos");
    await chooser.waitFor();
    assert.equal(await chooser.isEnabled(), true, "Photo Sharing remains available with both responses collapsed");
    assert.equal(await completedResponses(winningGuest).evaluate(node => !!(
      node.compareDocumentPosition(document.getElementById("guestPhotoSharing")) & Node.DOCUMENT_POSITION_FOLLOWING
    )), true, "Personal invitation precedes Photo Sharing");
    await openCompletedResponse(completedVenue(winningGuest));
    await openCompletedResponse(completedRsvp(winningGuest));
    assert.equal(await completedFood(winningGuest).evaluate(node => node.open), false, "opening RSVP leaves Food collapsed");
    await openCompletedResponse(completedFood(winningGuest));
    assert.equal(await winningGuest.locator("#guestAttendingVenues").isVisible(), true, "opening RSVP and Food leaves Venue open");
    await completedVenue(winningGuest).locator(":scope > summary").press("Enter");
    assert.equal(await winningGuest.locator("#guestAttendingVenues").isHidden(), true);
    await confirmation.waitFor();
    assert.equal(await chooser.isVisible(), true, "the invitation disclosures leave photo uploads accessible");
    assert.match(await confirmation.innerText(), /confirmed/i);
    assert.match(await winningGuest.locator("#foodReview .food-review-list").innerText(), /1 × Synthetic fruit basket/);
    assert.equal(await winningGuest.locator("#rsvpReview").isVisible(), true);
    assert.equal(await winningGuest.locator("#foodReviewTitle").innerText(), "You’re bringing");
    assert.equal(await winningGuest.locator("#foodList").isHidden(), true);
    assert.equal(await winningGuest.locator("#foodReviewConfirm").isVisible(), false);

    const final = await fixture.snapshot();
    assert.equal(final.guests, 6);
    for (const person of [primary, competing]) {
      assert.deepEqual(
        final.submissions.filter(row => row.household_id === person.id).map(row => row.submission_number),
        [1],
      );
    }
    assert.deepEqual(final.claims, [{ household_id: winner.id, food_item_id: fixture.item, quantity: 1 }]);
    assert.deepEqual(final.confirmed, [{ id: winner.id }]);
    assert.deepEqual(
      fixture.refusals.map(refusal => refusal.name + ": " + refusal.message).sort(),
      [
        "set_household_food_claim: Insufficient remaining quantity",
        "submit_household_rsvp: RSVP deadline passed",
      ],
    );

    await guest.context().close();
    await otherGuest.context().close();
    async function checkCombinedResponse(page, person, foodInterest) {
      await fixture.startNextVisit();
      await openInvite(page, person);
      const review = page.locator("#reviewResponses");
      const submit = page.locator("#confirmRsvp");
      const edit = page.locator("#editRsvp");
      const error = page.locator("#responseSubmitError");
      const preview = page.locator("#foodInterestPreview");
      const foodYes = page.locator("#foodInterestYes");
      const foodNo = page.locator("#foodInterestNo");
      const selectedFood = foodInterest ? foodYes : foodNo;
      const accommodation = page.locator("#guestAccommodation");
      const reviewedAction = foodInterest ? "submit_guest_review" : combinedAction;
      const reviewNote = "Synthetic combined response";
      const editedNote = reviewNote + " after an edit";
      const commentSummary = page.locator("#rsvpCommentDisclosure summary");
      const commentInput = page.locator("#rsvpComment");
      const nextRsvp = page.locator("#rsvpNext");
      const nextFood = page.locator("#foodNext");
      const narrow = page.viewportSize().width < 700;
      const focusIs = locator => locator.evaluate(node => node === document.activeElement);
      await assertPinnedReview(page, "reviewResponses");
      assert.equal(await accommodation.isVisible(), true, "allowed households can ask before confirming attendance");
      assert.equal(await accommodation.locator(".guest-stay:visible").count(), 1, "one answer per venue");
      if (foodInterest) {
        await accommodation.getByRole("button", { name: "Not sure yet" }).click();
        assert.equal(calls(reviewedAction, person).length, 0);
      }
      assert.equal(await edit.isVisible(), false, "Edit answers is hidden before review");
      assert.equal(await commentSummary.innerText(), "RSVP comment");
      assert.equal(await commentInput.isHidden(), true, "the optional comment starts collapsed");
      assert.equal(await page.locator("#rsvpCommentPanel").evaluate(panel =>
        Boolean(document.getElementById("foodCard").compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
      assert.equal(await page.locator("#saveRsvp").isVisible(), false);
      assert.equal(await page.locator("#confirmFoodInterest").isVisible(), false);
      await choice(page, 0, "attending").check();
      if (narrow) {
        await nextRsvp.press("Enter");
        await page.locator("#rsvpValidation").waitFor();
        assert.equal(await focusIs(choice(page, 1, "attending")), true, "RSVP Next focuses the first unanswered session");
        assert.equal(await submit.isVisible(), false);
      }
      await choice(page, 1, "declined").check();
      await nextRsvp.press("Enter");
      assert.equal(await focusIs(foodYes), true, "RSVP Next goes to the visible Food question");
      if (narrow) {
        await nextFood.press("Enter");
        await page.locator("#foodResponseValidation").waitFor();
        assert.equal(await focusIs(foodYes), true, "Food Next stays at an unanswered Food question");
        assert.equal(await submit.isVisible(), false);
      }

      await foodNo.click();
      await nextFood.press("Enter");
      assert.ok(await accommodation.evaluate(el => el.contains(document.activeElement)));
      await page.locator("#accommodationNext").press("Enter");
      await assertCommentReachable(page);
      if (foodInterest) {
        await commentSummary.press("Enter");
        await commentInput.fill(reviewNote);
      }
      await review.click();
      await submit.waitFor();
      assert.equal(await review.isVisible(), false, "Review is replaced by Submit during confirmation");
      const assertNarrowReviewPlacement = async () => {
        const footer = page.locator("#guestResponseFooter");
        await footer.locator("#editRsvp + #confirmRsvp").waitFor();
        const buttons = await footer.locator("button:visible").evaluateAll(nodes => nodes.map(node => {
          const { left, right, bottom } = node.getBoundingClientRect();
          return { id: node.id, left, right, bottom };
        }));
        assert.deepEqual(buttons.map(({ id }) => id), ["editRsvp", "confirmRsvp"]);
        assert.ok(buttons[0].right <= buttons[1].left && Math.abs(buttons[0].bottom - buttons[1].bottom) <= 1,
          "phone Edit answers sits on the left and Submit on the right of the pinned footer");
        assert.equal(await footer.evaluate(node => getComputedStyle(node).position), "fixed");
      };
      const reviewPlacement = () => page.locator("#rsvpReview").evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const content = box("#rsvpReviewRows"), food = box("#foodInterestPreview");
        const submit = box("#confirmRsvp"), edit = box("#editRsvp");
        const bottom = Math.max(content.bottom, food.bottom, box("#accommodationPreview").bottom);
        return {
          editRightDifference: edit.right - content.right,
          editBelowCards: edit.top >= bottom,
          submitLeftDifference: submit.left - content.left,
          submitBelowCards: submit.top >= bottom,
          baselineDifference: submit.bottom - edit.bottom,
        };
      });
      const assertWideReviewPlacement = async () => {
        await page.locator("#rsvpReviewAction #confirmRsvp + #editRsvp").waitFor();
        assert.equal(await page.locator("#guestResponseFooter").isHidden(), true, "wide confirmation uses inline actions");
        const placement = await reviewPlacement();
        assert.ok(Math.abs(placement.submitLeftDifference) <= 1 && placement.submitBelowCards,
          "wide Submit sits below the review cards on the left");
        assert.ok(Math.abs(placement.editRightDifference) <= 1 && placement.editBelowCards,
          "wide Edit answers sits below the review cards on the right");
        assert.ok(Math.abs(placement.baselineDifference) <= 1, "the wide actions align along their bottom edge");
      };
      if (narrow) {
        await assertNarrowReviewPlacement();
        const viewport = page.viewportSize();
        await page.setViewportSize({ ...viewport, width: 1160 });
        await assertWideReviewPlacement();
        await page.setViewportSize(viewport);
        await assertNarrowReviewPlacement();
      } else {
        await assertWideReviewPlacement();
      }
      assert.equal(await page.locator("#rsvpReviewRows li").count(), 2);
      assert.match(await page.locator("#rsvpReviewRows").innerText(), /not attending/i);
      assert.match(await preview.innerText(), /can’t bring food/i);
      if (foodInterest) assert.equal(await page.locator("#rsvpCommentPreview p").textContent(), reviewNote);
      else assert.equal(await page.locator("#rsvpCommentPreview").isHidden(), true, "a blank comment does not block review");
      assert.equal(calls(reviewedAction, person).length, 0, "Review leaves both answers unsaved");
      assert.deepEqual(await fixture.responseState(person), { rsvp: "open", food: null, submissions: 0 });

      if (foodInterest) {
        await page.locator("#accommodationPreview").getByText("Not sure yet").waitFor();
        assert.equal(await page.locator("#accommodationPreview button").count(), 0);
        await edit.click();
        assert.equal(await foodNo.getAttribute("aria-pressed"), "true");
        assert.equal(await choice(page, 0, "attending").isChecked(), true);
        assert.equal(await commentInput.inputValue(), reviewNote);
        assert.equal(await accommodation.getByRole("button", { name: "Not sure yet" }).getAttribute("aria-pressed"), "true");
        await review.click();
        failNextCombined = true;
        await submit.click();
        await error.waitFor();
        assert.deepEqual(await fixture.responseState(person), { rsvp: "open", food: null, submissions: 0 });
        await edit.click();
        await assertPinnedReview(page, "reviewResponses");
        assert.equal(await edit.isVisible(), false, "Edit answers is hidden on returning to the answers");
        assert.equal(await page.locator("#rsvpComment").inputValue(), reviewNote);
        assert.equal(await choice(page, 0, "attending").isChecked(), true);
        assert.equal(await choice(page, 1, "declined").isChecked(), true);
        assert.equal(await foodNo.getAttribute("aria-pressed"), "true");
        await selectedFood.click();
        await page.locator("#rsvpComment").fill(editedNote);
        await review.click();
        await submit.waitFor();
        assert.match(await preview.innerText(), /can bring food/i);

        dropNextResponse.add(reviewedAction);
        await submit.click();
        await error.waitFor();
        assert.deepEqual(await fixture.responseState(person), { rsvp: "locked", food: true, submissions: 1 },
          "the combined response persisted even when its network result was lost");
      }

      await submit.click();
      await openCompletedResponse(completedRsvp(page));
      await page.locator("#rsvpReviewHelp").filter({ hasText: "Your RSVP and food answer have been saved." }).waitFor();
      async function assertSavedFoodAnswer() {
        if (foodInterest) await assertReturningFood(page);
        else {
          assert.equal(await completedFood(page).locator(":scope > summary .guest-answer-value").innerText(), "I can’t bring food.");
          await openCompletedResponse(completedFood(page));
          await selectedFood.waitFor();
          assert.equal(await selectedFood.getAttribute("aria-pressed"), "true");
          assert.equal(await selectedFood.isDisabled(), true);
        }
      }
      await assertSavedFoodAnswer();
      assert.equal(await submit.isVisible(), false);
      assert.equal(await edit.isVisible(), false, "a submitted response has no Edit answers action");
      assert.equal(await page.locator("#guestResponseFooter").isHidden(), true, "confirmed responses have no fixed actions");
      assert.equal(await page.locator("#rsvpReview").isVisible(), true);
      assert.deepEqual(await fixture.responseState(person), { rsvp: "locked", food: foodInterest, submissions: 1 });
      assert.equal(calls("submit_household_rsvp", person).length, 0);
      assert.equal(calls("set_household_food_interest", person).length, 0);

      const attempts = calls(reviewedAction, person);
      assert.deepEqual(
        attempts.map(({ status, dropped }) => [status, dropped]),
        foodInterest ? [[503, false], [200, true], [200, false]] : [[200, false]],
      );
      const saved = attempts.at(-1).args;
      assert.match(saved.p_request_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      const { p_responses: responses, ...submission } = saved;
      assert.deepEqual(submission, {
        p_code: person.code, p_request_id: saved.p_request_id,
        p_comment: foodInterest ? editedNote : null, p_food_interest: foodInterest,
        ...(foodInterest ? { p_accommodation: [{
          venue_id: await accommodation.locator(".guest-stay").getAttribute("data-venue-id"),
          interest: "maybe", expected_revision: null,
        }] } : {}),
      });
      assert.equal(responses.length, 2);
      assert.deepEqual(new Map(responses.map(reply => [reply.guest_id + "/" + reply.session_id, reply.status])),
        new Map([[person.guest + "/" + ceremony, "attending"], [person.guest + "/" + reception, "declined"]]));
      if (foodInterest) {
        assert.notEqual(attempts[0].args.p_request_id, saved.p_request_id, "changing the reviewed answers uses a new request ID");
        assert.deepEqual(attempts[1].args, saved, "retry after a lost response uses the identical payload and request ID");
      }

      await accommodation.locator(":scope > summary").waitFor();
      assert.equal(await accommodation.locator(".guest-stay").count(), 1);
      assert.equal(await completedResponses(page).locator("#guestAccommodation").isVisible(), foodInterest);
      assert.equal(await page.locator("#accommodationStep").isVisible(), !foodInterest);
      assert.equal(calls("save_accommodation", person).length, 0, "no separate accommodation write");
      if (foodInterest) {
        await openCompletedResponse(accommodation);
        assert.equal(await accommodation.getByRole("button", { name: "Not sure yet" }).getAttribute("aria-pressed"), "true");
        await accommodation.getByRole("button", { name: "Yes, please" }).click();
        await accommodation.getByRole("spinbutton").fill("2");
        await accommodation.locator("textarea").fill("Ground floor, please");
        await review.click();
        await page.locator("#accommodationPreview").getByText("Ground floor, please").waitFor();
        await submit.click();
        await accommodation.locator(":scope > summary").filter({ hasText: "Yes, please" }).waitFor();
        assert.equal(await accommodation.evaluate(node => node.open), false);
        assert.deepEqual(Object.keys(calls(reviewedAction, person).at(-1).args).sort(), ["p_accommodation", "p_code"]);
      }

      await page.reload();
      await page.locator("#codeCard").waitFor();
      await page.locator("#inviteCode").fill(person.code);
      await page.locator("#codeForm button").click();
      await openCompletedResponse(completedRsvp(page));
      await page.locator("#rsvpReview").waitFor();
      await assertSavedFoodAnswer();
      if (foodInterest) {
        assert.equal(await accommodation.locator(":scope > summary .guest-completed-status").innerText(), "Yes, please");
        await openCompletedResponse(accommodation);
        assert.equal(await accommodation.getByRole("spinbutton").inputValue(), "2");
        assert.equal(await accommodation.locator("textarea").inputValue(), "Ground floor, please");
      } else {
        assert.equal(await accommodation.evaluate(node => node.open), true);
        assert.equal(await accommodation.locator("textarea").inputValue(), "");
      }
      assert.equal(await review.isVisible(), false);
      assert.equal(await page.locator("#guestResponseFooter").isHidden(), true, "reopening locked answers keeps the footer hidden");
      assert.equal(await submit.isVisible(), false);
      assert.equal(await edit.isVisible(), false);
      if (saved.p_comment) assert.equal(await page.locator("#rsvpCommentPreview p").textContent(), saved.p_comment);
      else assert.equal(await page.locator("#rsvpCommentPreview").isHidden(), true);
    }

    const bringsFood = await guestPage(390);
    await fixture.enableAccommodation(bringingFood, decliningFood);
    await checkCombinedResponse(bringsFood, bringingFood, true);
    await fixture.denyFoodAccess(bringingFood);
    await fixture.startNextVisit();
    const deniedFood = bringsFood.waitForResponse(response =>
      response.url() === origin + "/functions/v1/guest-gateway" &&
      response.request().postDataJSON()?.action === "get_household_food",
    );
    await openInvite(bringsFood, bringingFood);
    assert.equal(await (await deniedFood).json(), null);
    await openCompletedResponse(completedRsvp(bringsFood));
    await bringsFood.locator("#rsvpReviewRows li").first().waitFor();
    assert.equal(await bringsFood.locator("#foodCard").isHidden(), true, "food access remains required after a saved Yes");
    assert.equal(await completedFood(bringsFood).isHidden(), true, "a revoked Food answer has no summary");
    assert.equal(await bringsFood.locator("#rsvpReviewTitle").isHidden(), true);
    assert.deepEqual(await fixture.responseState(bringingFood), { rsvp: "locked", food: true, submissions: 1 });
    await bringsFood.context().close();
    const noFood = await guestPage(1160);
    await checkCombinedResponse(noFood, decliningFood, false);
    assert.equal(await noFood.locator("#foodList").isHidden(), true, "a saved No never opens the menu");
    assert.equal(await noFood.locator("#confirmFood").isHidden(), true);

    await fixture.setCollapsedResponses(false, true);
    await fixture.startNextVisit();
    await openInvite(noFood, winner);
    await noFood.locator("#rsvpReview").waitFor();
    await noFood.locator("#foodReview [role=status]").waitFor();
    await noFood.locator("#invitationCard #guestAttendingVenues").waitFor();
    assert.equal(await completedResponses(noFood).isHidden(), true, "the event can keep completed answers expanded");
    assert.equal(await noFood.locator("#guestAccommodation").isVisible(), false, "other households have no access by default");

    const preparedUploads = new Map();
    const photoGuest = await guestPage(390, async () => ({ json: {
      settings: { mode: "supabase", uploadsOpen: true, guestAlbumVisible: false, maxPerHousehold: 20,
        uploadPreferences: { guestConcurrency: 1, maxBytes: 2 * 1024 * 1024, convertHeic: true, resizeOversized: true } },
      photos: [], remaining: 20 - preparedUploads.size,
    } }), preparedUploads, { preparesPhotos: true });
    await openInvite(photoGuest, winner);
    await photoGuest.getByRole("button", { name: "Choose photos", exact: true }).waitFor();
    const preparationPicker = photoGuest.locator("#guestPhotoSharing input[type=file]");
    assert.match(await preparationPicker.getAttribute("accept"), /image\/heic/);
    const smallJpeg = readFileSync(join(__dirname, "fixtures/progressive-photo.jpg"));
    // Valid APP15 padding simulates an oversized JPEG while keeping the test fixture small.
    const padding = Buffer.alloc(65534);
    padding.writeUInt16BE(0xffef);
    padding.writeUInt16BE(padding.length - 2, 2);
    const largeJpeg = Buffer.concat([smallJpeg.subarray(0, 2), ...Array(33).fill(padding), smallJpeg.subarray(2)]);
    assert(largeJpeg.length > 2 * 1024 * 1024);
    await preparationPicker.setInputFiles([
      { name: "Phone.heic", mimeType: "image/heic", buffer: readFileSync(join(__dirname, "fixtures/guest-preparation.heic")) },
      { name: "Landscape.jpg", mimeType: "image/jpeg", buffer: largeJpeg },
    ]);
    const preparedReceipts = photoGuest.locator("[data-guest-photo-upload]");
    await preparedReceipts.getByText("Received for review", { exact: true }).nth(1).waitFor();
    await preparedReceipts.getByText("Converted to JPEG", { exact: true }).waitFor();
    await preparedReceipts.getByText("Resized to fit", { exact: true }).waitFor();
    const preparedBytes = await photoGuest.evaluate(() =>
      Promise.all(window.fixturePhotoTransfers.map(async ({ id, bytes }) => [id, await bytes])));
    assert.equal(preparedBytes.length, 2);
    for (const [id, bytes] of preparedBytes) {
      assert.deepEqual(bytes.slice(0, 3), [0xff, 0xd8, 0xff], "the browser sends the converted JPEG payload");
      assert.equal(bytes.length, preparedUploads.get(id).size, "verification uses the prepared byte count");
      assert.equal(preparedUploads.get(id).finishes, 1);
    }

    // Extend a fully submitted invitation with food already confirmed. Returning
    // via the original link must send only the newly invited session.
    await fixture.startNextVisit();
    const brunch = await fixture.extendInvitation(winner);
    await openInvite(noFood, winner);
    const extraSession = noFood.locator('input[data-session-id="' + brunch + '"][value=attending]');
    await extraSession.first().waitFor({ state: "attached" });
    const previousChoices = noFood.locator('#rsvpRows input[type=radio]:not([data-session-id="' + brunch + '"])');
    assert.equal(await previousChoices.count(), 4 * await extraSession.count());
    assert.equal(await previousChoices.evaluateAll(choices => choices.every(c => c.disabled)), true);
    assert.equal(await noFood.locator("#rsvpRows input:checked").count(), 2 * await extraSession.count());
    assert.equal(await noFood.locator(".guest-add-person:visible").count(), 0);
    for (const radio of await extraSession.all()) await radio.check();
    await noFood.locator("#saveRsvp").click();
    assert.deepEqual(await noFood.locator("#rsvpReviewRows h4").allTextContents(), ["Brunch"]);
    await noFood.locator("#confirmRsvp").click();
    await noFood.locator("#guestStatus.success").waitFor();
    const extraAnswers = calls("submit_household_rsvp", winner).at(-1).args.p_responses;
    assert.deepEqual(extraAnswers.map(a => a.session_id), Array(await extraSession.count()).fill(brunch));
    assert.deepEqual(await fixture.responseState(winner), { rsvp: "locked", food: true, submissions: 2 });
    const afterExtension = await fixture.snapshot();
    assert.deepEqual(afterExtension.claims, final.claims);
    assert.deepEqual(afterExtension.confirmed, final.confirmed);
    await fixture.startNextVisit();
    await openInvite(noFood, winner);
    await noFood.locator("#rsvpReview").waitFor();
    assert.equal(await noFood.locator("#rsvpReviewRows h4").count(), 3);
    assert.equal(await noFood.locator("#guestResponseFooter").isHidden(), true);

    // The event-wide reservation already filled the available capacity above.
    // Reuse the same dish with a separate quantity while the shared menu is closed.
    await fixture.startNextVisit();
    await fixture.separateFood(reception);
    await openInvite(noFood, answeredFoodFirst);
    const shared = noFood.locator('.guest-food-menu[data-menu="shared"]');
    const separate = noFood.locator('.guest-food-menu[data-menu="' + reception + '"]');
    await shared.getByText("Food choices are closed.").waitFor();
    assert.equal(await shared.locator("button:enabled:visible").count(), 0);
    await separate.getByRole("button", { name: "I can bring food", exact: true }).click();
    await separate.getByRole("button", { name: "Confirm food answer" }).click();
    await separate.getByRole("spinbutton").fill("2");
    await separate.getByRole("button", { name: "Synthetic fruit basket" }).click();
    await separate.getByRole("button", { name: "Review food selections" }).click();
    await separate.getByRole("button", { name: "Confirm my selections" }).click();
    await separate.getByText("Food confirmed", { exact: true }).waitFor();
    const sessionConfirmation = calls("confirm_session_food", answeredFoodFirst);
    assert.equal(sessionConfirmation.length, 1);
    assert.equal(sessionConfirmation[0].args.p_session_id, reception);
    assert.deepEqual(sessionConfirmation[0].args.p_expected_claims, [{ food_item_id: fixture.item, quantity: 2 }]);
    assert.deepEqual((await fixture.snapshot()).claims, final.claims);
    await fixture.startNextVisit();
    await fixture.closeSessionFood(reception);
    await openInvite(noFood, answeredFoodFirst);
    await separate.getByText(/Closed on/).waitFor();
    assert.match(await separate.locator(".food-review-list").innerText(), /2 × Synthetic fruit basket/);
    assert.equal(await choice(noFood, 0, "attending").isEnabled(), true);
    assert.equal(await choice(noFood, 1, "attending").isEnabled(), true);

    await fixture.startNextVisit();
    await fixture.setPublished(false);
    await noFood.goto(invite(decliningFood));
    await noFood.locator("#guestStatus.warning").waitFor();
    assert.equal(await noFood.locator("#invitationCard").isVisible(), false);
    assert.deepEqual([...interceptedConfigs].sort(), ["/js/config.js", "/js/config.production.js"]);
    assert.deepEqual(errors, []);
    assert.deepEqual(fixture.bridgeErrors, []);
    console.log("PASS published guest journey: RSVP and food flows, independent completed-response disclosures, display preference, Photo Sharing, retries, reload and unpublication.");
  } catch (error) {
    if (errors.length) console.error(errors.join("\n"));
    if (fixture.bridgeErrors.length) console.error(fixture.bridgeErrors.join("\n"));
    throw error;
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      await fixture.close();
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
