const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium, webkit } = require(process.env.RSVP_TEST_PLAYWRIGHT || "playwright");
const siteRoot = process.env.RSVP_TEST_SITE_ROOT || path.resolve(__dirname, "..");
const { messages } = require("../locales/en/interface.json");
const api = "/functions/v1/photo-sharing";
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGYAAAKKAQTVKY8NAAAAAElFTkSuQmCC", "base64",
);
const uid = number => "00000000-0000-4000-8000-" + String(number).padStart(12, "0");
const household = uid(42);
const code = "ABCD2345";
const sample = { name: "private.png", mimeType: "image/png", buffer: pixel };
const prefs = {
  albumsEnabled: true, allowSuggestions: true, allowCaptions: true, allowComments: true,
  requireCommentApproval: true, showPhotographer: false, allowDownloads: false, highlightNew: true,
};
const albums = [
  { id: uid(10), title: "The ceremony", description: "By the sea", coverId: uid(2) },
  { id: uid(11), title: "Dinner", description: "Supper and speeches", coverId: uid(1) },
  { id: uid(12), title: "Empty album" },
];
const settings = {
  mode: "supabase", guestAlbumVisible: true, uploadsOpen: true, maxPerHousehold: 20, albumPreferences: prefs, albums,
};
function photo(id, memberships) {
  return {
    id: uid(id), status: "approved", name: "not-in-guest-ui.png", albumIds: memberships.map(uid),
    url: api + "?media=full-" + id, thumbnailUrl: api + "?media=thumb-" + id, downloadUrl: api + "?media=download-" + id,
    attribution: { householdName: "Private surname", guestName: "Iris Private", takenAt: "2026-02-19T16:30:00Z" },
    approvedAt: "2026-02-20T00:00:0" + id + "Z", uploadedAt: "2026-02-19T16:45:00Z",
  };
}
const photos = [
  { ...photo(1, [11, 10]), comment: "Floral <b>arch</b>", comments: [
    { id: uid(50), text: "So many flowers" }, { id: uid(51), status: "pending", text: "Unreviewed" },
  ] },
  { ...photo(2, [10]), uploadedAt: "2026-02-20T01:30:00Z" },
  photo(3, []),
  { ...photo(7, [11]), approvedAt: "2026-02-19T23:00:00Z" },
  { ...photo(4, [12]), status: "pending" },
];

async function run() {
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  const release = Promise.withResolvers();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 840 } });
    page.setDefaultTimeout(6000);
    const errors = [], calls = [];
    page.on("pageerror", error => errors.push(error));
    let failComment = true, failDetails = false;
    const html = '<!doctype html><html lang="en" data-guest-page><body><main class="guest-layout site-width"><aside></aside>' +
      '<div class="guest-main"><div id="guestPhotoSharing" class="guest-photo-sharing"></div></div></main></body></html>';
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
      if (request.method() === "GET" && url.pathname === api) return route.fulfill({ contentType: "image/png", body: pixel });
      if (request.method() === "PUT") {
        await release.promise;
        return route.fulfill({ status: 200, json: {} });
      }
      if (url.pathname !== api) return route.abort();
      const body = request.postDataJSON();
      calls.push(body);
      const reply = json => route.fulfill({ json });
      switch (body.action) {
        case "state": case "preview-state":
          return reply({ settings, remaining: 20, photos });
        case "reserve":
          return reply({ id: uid(6), receiptToken: "sample-proof", uploadType: "supabase", bucket: "rsvp-photos",
            path: "guest/6.png", token: "fixture-upload" });
        case "finish":
          return reply({ ok: true });
        case "guest-edit-details":
          return reply({ ok: !failDetails });
        case "add-comment":
          if (failComment) return reply({ ok: false });
          if (!prefs.requireCommentApproval) photos[0].comments.push({ id: uid(52), text: body.text });
          return reply({ ok: true, status: prefs.requireCommentApproval ? "pending" : "approved" });
        default: return route.abort();
      }
    });

    const load = async (preview = false) => {
      await page.goto("https://photos.example.test/" + (preview ? "#guest-preview=sample" : ""));
      await page.addStyleTag({ path: path.join(siteRoot, "css/app.css") });
      await page.evaluate(() => {
        window.RSVP_CONFIG = { supabaseUrl: location.origin, supabaseKey: "sb_publishable_test_key" };
        window.RSVP_I18N = { t: key => key, language: "en" };
        window.supabase = { createClient: () => ({ auth: {
          getSession: async () => ({ data: { session: { access_token: "synthetic" } } }),
        } }) };
      });
      for (const name of ["core", "inline-ui", "photo-album", "photo-sharing-edge", "guest-photo-albums", "guest-photo-sharing"])
        await page.addScriptTag({ path: path.join(siteRoot, "js", name + ".js") });
      await page.evaluate(({ messages, code, household, preview }) => {
        const t = (key, values = {}) => (messages[key.replace(/^interface\.messages\./, "")] || key)
          .replace(/\{(\w+)\}/g, (match, token) => values[token] ?? match);
        window.RSVP_GUEST_PHOTO_SHARING.create({
          host: document.getElementById("guestPhotoSharing"), t, getLanguage: () => "en",
          getHousehold: () => ({ id: household }),
        });
        if (preview) window.RSVP_PHOTO_SHARING.activatePreview("sample");
        else window.RSVP_PHOTO_SHARING.activateInvitation(code, household);
      }, { messages, code, household, preview });
    };

    const refresh = () => page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    const bounded = async () => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(await page.locator("dialog[open]").evaluateAll(nodes =>
        nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className)), []);
    };
    const button = (name, root = page) => root.getByRole("button", { name, exact: true });
    const covers = page.locator(".guest-photo-album-card"), tiles = page.locator(".guest-photo-album-entry");
    const dialog = page.getByRole("dialog"), comments = dialog.locator(".guest-photo-thread");
    const upload = page.locator(".guest-photo-upload input[type=file]");
    const tab = name => page.getByRole("tab", { name, exact: true });
    const choose = button("Choose photos");
    const row = page.locator("[data-guest-photo-upload]");
    await load();
    await covers.first().waitFor();
    assert.equal(await page.locator("#guestPhotoSharing > .panel").count(), 1);
    assert.deepEqual(await page.getByRole("tab").allTextContents(), ["Albums", "All photos", "Upload photos"]);
    assert.equal(await tab("Albums").getAttribute("aria-selected"), "true");
    assert.equal(await page.getByRole("tabpanel", { name: "Albums" }).count(), 1);
    assert.equal(await covers.count(), 2);
    assert.match(await covers.first().innerText(), /By the sea/);
    assert.match(await covers.first().locator("img").getAttribute("src"), /thumb-2$/);
    assert.equal(await page.locator(".guest-photo-recent").count(), 0, "first visit has no artificial highlights");
    assert.equal(await choose.isVisible(), false);
    let pickerOpened = false;
    page.on("filechooser", () => { pickerOpened = true; });
    await tab("Albums").press("ArrowLeft");
    assert.equal(await tab("Upload photos").getAttribute("aria-selected"), "true");
    assert.equal(await tab("Upload photos").evaluate(el => document.activeElement === el), true);
    assert.equal(await choose.isVisible(), true);
    assert.equal(pickerOpened, false, "entering the upload tab does not open a picker");
    const uploadPanel = page.locator(".guest-photo-upload");
    assert.equal(await uploadPanel.locator(".guest-photo-controls select:visible").count(), 0,
      "no album picker appears even when legacy suggestions are enabled");
    assert.equal(await uploadPanel.locator("#guestPhotoSharingTitle").isHidden(), true);
    await bounded();
    await tab("Upload photos").press("Home");
    assert.equal(await choose.isVisible(), false);
    await tab("All photos").click();
    assert.equal(await page.locator(".guest-photo-album-filters details").count(), 0);
    assert.deepEqual(await page.locator(".guest-photo-album-section > h3").allTextContents(),
      ["The ceremony", "Dinner", "No album"]);
    assert.deepEqual(await page.locator(".guest-photo-album-section").first().locator("h4").allTextContents(),
      ["20 February 2026", "19 February 2026"]);
    assert.deepEqual(await tiles.evaluateAll(nodes => nodes.map(node => node.dataset.photoId)), [2, 1, 7, 3].map(uid),
      "one tile per photo in host album order, newest upload date first, unassigned last");
    await tiles.nth(1).locator("button").click();
    await button("Next").click();
    assert.match(await dialog.getByRole("img", { name: "Preview" }).getAttribute("src"), /full-7$/);
    await button("Close").click();
    assert.doesNotMatch(await page.locator(".guest-photo-album").innerText(), /Private|Iris|not-in-guest/);
    await tab("Albums").click();
    await covers.first().click();
    assert.equal(await tiles.count(), 2);
    await button("Upload photos").click();
    assert.equal(await tab("Upload photos").getAttribute("aria-selected"), "true");
    assert.equal(await button("Choose photos").evaluate(node => node === document.activeElement), true);
    await bounded();
    await tab("Albums").click();
    await covers.first().click();
    await tiles.first().locator("button").click();
    assert.equal(await dialog.locator(".photo-viewer-comment").innerText(), "Floral <b>arch</b>");
    assert.equal(await dialog.locator(".photo-viewer-comment b").count(), 0);
    assert.equal(await dialog.getByRole("link").count(), 0);
    assert.deepEqual(await comments.locator("li").allTextContents(), ["So many flowers"]);
    await button("Add a comment").click();
    const comment = dialog.getByLabel("Your comment");
    await comment.fill("A note for the couple");
    await comment.press("ArrowLeft");
    assert.equal(await comment.inputValue(), "A note for the couple");
    await refresh();
    assert.equal(await comment.inputValue(), "A note for the couple");
    await button("Next").click();
    await button("Previous").click();
    assert.equal(await comment.inputValue(), "A note for the couple", "a draft stays with its photo");
    await bounded();
    await button("Send for review").click();
    await dialog.getByText("Could not send your comment. Please try again.").waitFor();
    failComment = false;
    await button("Send for review").click();
    await dialog.getByText("Your comment is awaiting review.").waitFor();
    assert.deepEqual(calls.filter(body => body.action === "add-comment").at(-1),
      { action: "add-comment", code, id: uid(1), text: "A note for the couple" });
    prefs.allowDownloads = prefs.showPhotographer = true;
    prefs.requireCommentApproval = false;
    await refresh();
    assert.equal(await dialog.getByRole("link").getAttribute("href"), "https://photos.example.test" + api + "?media=download-1");
    assert.match(await dialog.innerText(), /Iris/);
    assert.doesNotMatch(await dialog.innerText(), /Private/);
    await button("Add a comment").click();
    await comment.fill("Beautiful!");
    await button("Post comment").click();
    await dialog.getByText("Comment added.").waitFor();
    assert.deepEqual(await comments.locator("li").allTextContents(), ["So many flowers", "Beautiful!"]);
    prefs.allowDownloads = prefs.showPhotographer = prefs.allowComments = prefs.allowCaptions = false;
    await refresh();
    assert.equal(await dialog.getByRole("link").count(), 0);
    assert.doesNotMatch(await dialog.innerText(), /Iris|Beautiful|Floral/);
    settings.guestAlbumVisible = false;
    await refresh();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await covers.count(), 0);
    assert.equal(await page.getByRole("region", { name: "Upload photos", exact: true }).isVisible(), true);
    prefs.allowCaptions = true;
    await refresh();
    await upload.setInputFiles(sample);
    await button("Add a caption · Photo 1").click();
    await row.getByLabel("Caption (optional)").fill("While uploading");
    assert.equal(await row.locator(".guest-photo-upload-editor select").count(), 0);
    await button("Save", row).click();
    await row.getByText("Waiting for upload to finish…").waitFor();
    await bounded();
    assert.equal(calls.some(call => call.action === "guest-edit-details"), false);
    release.resolve();
    await row.getByText("Saved for review.").waitFor();
    assert.equal(Object.hasOwn(calls.find(call => call.action === "reserve"), "albumId"), false);
    assert.deepEqual(calls.find(call => call.action === "guest-edit-details"),
      { action: "guest-edit-details", id: uid(6), code, receiptToken: "sample-proof", caption: "While uploading" });
    await button("Edit caption · Photo 1").click();
    await row.getByLabel("Caption (optional)").fill("After uploading");
    failDetails = true;
    await button("Save", row).click();
    await row.getByText("Could not save changes. Please try again.").waitFor();
    assert.equal(await row.getByLabel("Caption (optional)").inputValue(), "After uploading");
    failDetails = false;
    await button("Save", row).click();
    await row.getByText("Saved for review.").waitFor();
    assert.equal(calls.filter(call => call.action === "reserve").length, 1, "caption edits never re-upload");

    prefs.allowCaptions = false;
    await refresh();
    assert.equal(await row.locator(".guest-photo-upload-info").isHidden(), true, "no editor when captions are disabled");
    prefs.allowCaptions = true;
    settings.uploadsOpen = false;
    await refresh();
    assert.equal(await page.locator("#guestPhotoSharing").isHidden(), true, "both features are off, even with receipts");
    settings.uploadsOpen = true;
    await refresh();
    assert.equal(await row.isVisible(), true, "reopening uploads in the same invitation restores the receipt");
    settings.uploadsOpen = false;
    settings.guestAlbumVisible = true;
    photos.push({ ...photo(5, [10]), uploadedAt: "2024-01-01T00:00:00Z" });
    await page.setViewportSize({ width: 1200, height: 900 });
    await load();
    await page.getByText("New since your last visit", { exact: true }).waitFor();
    assert.equal(await page.locator(".guest-photo-recent-entry").count(), 1);
    assert.equal(await button("Choose photos").isVisible(), false);
    assert.equal(await button("Upload photos").count(), 0);
    assert.equal(await tab("Upload photos").count(), 0);
    await tab("All photos").click();
    assert.equal(await page.locator(".guest-photo-upload").isHidden(), true, "gallery-only access omits the upload section");
    assert.equal(await tiles.first().isVisible(), true);
    await tab("Albums").click();
    await button("View all").click();
    assert.equal(await tiles.count(), 1);
    assert.equal(await tiles.first().getAttribute("data-photo-id"), uid(5), "newness follows approval time");
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /ABCD2345|00000000-|Private|Beautiful/);
    prefs.albumsEnabled = false;
    await refresh();
    assert.equal(await covers.count(), 0);
    await button("All photos").click();
    assert.equal(await tiles.count(), 5);
    assert.equal(await page.locator(".guest-photo-album-section").count(), 0);
    assert.equal(await page.locator(".guest-photo-album-group").count(), 3);
    assert.doesNotMatch(await page.locator(".guest-photo-album").innerText(), /Private|Iris|The ceremony|Dinner/);
    prefs.showPhotographer = true;
    await refresh();
    assert.equal(await tiles.first().locator(".guest-photo-byline").textContent(), "Iris");
    await bounded();

    await page.evaluate(({ code, household }) => {
      Object.defineProperty(window, "localStorage", { get() { throw new Error("Storage unavailable"); } });
      window.RSVP_PHOTO_SHARING.activateInvitation();
      window.RSVP_PHOTO_SHARING.activateInvitation(code, household);
    }, { code, household });
    await tiles.first().waitFor();
    assert.equal(await tiles.count(), 5, "restricted storage does not prevent gallery access");
    const before = calls.length;
    prefs.albumsEnabled = prefs.allowComments = settings.uploadsOpen = true;
    await page.goto("about:blank");
    await load(true);
    await covers.first().click();
    await tiles.first().locator("button").click();
    assert.equal(await button("Add a comment").isVisible(), false);
    await button("Close").click();
    await button("Upload photos").click();
    await choose.and(page.locator(":focus")).waitFor();
    assert.equal(await uploadPanel.locator("#guestPhotoSharingTitle, #guestPhotoSharingHelp").filter({ visible: true }).count(), 0);
    assert.equal(await uploadPanel.locator("#guestPhotoSharingUsage").isVisible(), true);
    await upload.setInputFiles(sample);
    await button("Add a caption · Photo 1").click();
    assert.doesNotMatch(await uploadPanel.innerText(), /Test changes stay|Suggest an album|Suggested album/);
    await row.getByLabel("Caption (optional)").fill("Local preview");
    await button("Save", row).click();
    await tab("All photos").click();
    assert.equal(await row.isVisible(), false);
    await tab("Upload photos").click();
    assert.match(await row.innerText(), /Local preview/);
    assert.doesNotMatch(await uploadPanel.innerText(), /Test changes stay|Suggest an album|Suggested album/);
    assert.ok(calls.slice(before).every(call => call.action === "preview-state"), "preview is read-only");
    assert.deepEqual(errors, []);
    // Start a separate invitation visit with the new, persisted gallery settings.
    const defaults = settings.galleryPreferences = {
      open: "all", order: "custom", group: "both", sort: "taken", dir: "asc", size: "medium", allow: true,
    };
    const [ceremony] = albums;
    ceremony.view = { inherit: false, sort: "manual", dir: "desc", dates: false };
    ceremony.photoIds = [5, 4, 2, 1].map(uid);
    photos[1].attribution.takenAt = "2026-02-18T14:00:00";
    photos[2].attribution.takenAt = null;
    const option = name => page.locator('[data-gallery-option="' + name + '"]');
    const order = () => tiles.evaluateAll(nodes => nodes.map(node => node.dataset.photoId));
    const slides = page.locator("dialog.guest-slides[open]");
    const snapshot = async name => {
      await bounded();
      if (process.env.RSVP_GALLERY_ARTIFACTS) await (name.startsWith("slides") ? slides : page.locator(".guest-photo-panel"))
        .screenshot({ path: path.join(process.env.RSVP_GALLERY_ARTIFACTS, name + ".png") });
    };
    await page.setViewportSize({ width: 1500, height: 980 });
    await load();
    await tiles.first().waitFor();
    assert.equal(await tab("All photos").getAttribute("aria-selected"), "true");
    assert.deepEqual(await order(), [2, 1, 5, 7, 3].map(uid));
    await snapshot("all-desktop");
    await option("group").selectOption("none");
    await option("dir").click();
    assert.deepEqual(await order(), [1, 7, 5, 2, 3].map(uid), "unknown dates stay last even descending");
    await option("sort").selectOption("approve");
    assert.deepEqual(await order(), [5, 3, 2, 1, 7].map(uid));
    await option("size").selectOption("large");
    await load();
    await tiles.first().waitFor();
    assert.equal(await option("size").inputValue(), "large");
    assert.equal(await option("sort").inputValue(), "approve");
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /ABCD2345|00000000-|Private|Beautiful/);
    await button("Restore default view").click();
    assert.equal(await option("sort").inputValue(), "taken");
    await tab("Albums").click();
    await option("order").selectOption("alpha");
    assert.match(await covers.first().innerText(), /Dinner/);
    await option("order").selectOption("recent");
    assert.match(await covers.first().innerText(), /The ceremony/);
    await snapshot("covers-desktop");
    await covers.first().click();
    assert.deepEqual(await order(), [5, 2, 1].map(uid), "handpicked order includes only approved members");
    assert.equal(await option("sort").inputValue(), "manual");
    assert.equal(await tiles.locator(".guest-photo-date").count(), 0);
    await page.setViewportSize({ width: 320, height: 720 });
    await button("View options").click();
    await option("sort").selectOption("upload");
    assert.deepEqual(await order(), [2, 1, 5].map(uid));
    await snapshot("album-phone");
    await button("Restore default view").click();
    await button("View options").click();
    assert.deepEqual(await order(), [5, 2, 1].map(uid));
    await button("Slideshow").click();
    await button("Pause", slides).click();
    const displayed = () => slides.locator(".guest-slides-frame img").getAttribute("src");
    assert.match(await displayed(), /full-5$/);
    await button("Next", slides).click();
    assert.match(await displayed(), /full-2$/);
    await slides.press("ArrowRight");
    assert.match(await displayed(), /full-1$/);
    assert.doesNotMatch(await slides.innerText(), /February|Private|not-in-guest/);
    await snapshot("slides-phone");
    await button("Loop slideshow", slides).click();
    assert.equal(await button("Next", slides).isDisabled(), true);
    await button("Show captions", slides).click();
    assert.equal(await slides.locator(".guest-slides-note").isVisible(), false);
    await button("Show captions", slides).click();
    await button("Full screen", slides).click();
    await button("Exit full screen", slides).waitFor();
    await bounded();
    await button("Exit full screen", slides).click();
    await page.setViewportSize({ width: 1200, height: 850 });
    await snapshot("slides-desktop");
    await slides.getByLabel("Seconds per photo").selectOption("3");
    await button("Play", slides).click();
    assert.match(await displayed(), /full-5$/);
    await slides.locator('.guest-slides-frame img[src$="full-2"]').waitFor();
    await button("Pause", slides).click();
    await refresh();
    assert.match(await displayed(), /full-2$/);
    photos[1].status = "hidden";
    await refresh();
    await slides.waitFor({ state: "detached" });
    assert.deepEqual(await order(), [5, 1].map(uid));
    defaults.allow = false;
    defaults.open = "home";
    await load();
    await covers.first().waitFor();
    assert.equal(await tab("Albums").getAttribute("aria-selected"), "true");
    assert.equal(await option("order").count(), 0);
    await covers.first().click();
    assert.equal(await option("sort").count(), 0);
    await button("Slideshow").click();
    await slides.waitFor();
    settings.guestAlbumVisible = false;
    await refresh();
    await slides.waitFor({ state: "detached" });
    assert.equal(await button("Slideshow").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS guest gallery defaults, device preferences, album order, slideshow, moderation and revocation.");
    console.log("PASS guest albums, caption-only uploads, preview, comments, settings, download access and return visits.");
  } finally {
    release.resolve();
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
