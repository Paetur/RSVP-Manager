// Exercise the organizer controls and real browser adapter against an isolated Edge fixture.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, webkit } = require("playwright");

const root = process.env.RSVP_TEST_SITE_ROOT || path.resolve(__dirname, "..");
const messages = require("../locales/en/interface.json").messages;
const site = "https://albums.example/";
const api = site + "functions/v1/photo-sharing";
const defaults = { albumsEnabled: true, allowCaptions: true, allowComments: false,
  requireCommentApproval: true, showPhotographer: false, allowDownloads: false, highlightNew: true };
const galleryDefaults = { open: "home", order: "custom", group: "both", sort: "taken", dir: "asc", size: "medium", allow: false };
const albumDefaults = { inherit: true, dates: true, sort: "taken", dir: "asc" };
const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const thumbnail = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGYAAAKKAQTVKY8NAAAAAElFTkSuQmCC", "base64");
const settings = { mode: "supabase", maxPerHousehold: 20, albumPreferences: { ...defaults, allowSuggestions: true },
  galleryPreferences: { ...galleryDefaults },
  albums: [{ id: id(10), title: "Dinner", description: "", coverId: null, photoIds: [id(1), id(2)], view: albumDefaults }] };
const photos = [1, 2, 3].map(number => ({
  id: id(number), name: "Photo-" + number + ".png", status: number === 2 ? "approved" : "pending",
  householdId: id(30), householdName: "Rowan household", guestName: "Iris Rowan",
  takenAt: ["2026-06-12T18:00:00", "2026-06-12T17:00:27", null][number - 1],
  metadataRevision: 4, comment: ["A toast", "Dessert", ""][number - 1], albumIds: number === 3 ? [] : [id(10)],
  suggestedAlbumId: number === 1 ? id(10) : null,
  comments: number === 2 ? [{ id: id(20), status: "pending", text: "Delicious!", createdAt: "2026-06-12T14:00:00Z" }] : [],
  url: api + "?media=photo-" + number, thumbnailUrl: api + "?media=thumb-" + number,
}));
const calls = [];
let failSave = true, failGallery = true;
function handle(body) {
  const photo = photos.find(photo => photo.id === body.id);
  const albums = settings.albums;
  switch (body.action) {
    case "state": return { settings, photos };
    case "settings":
      if (body.settings.galleryPreferences && failGallery) { failGallery = false; return { ok: false, error: "unavailable" }; }
      Object.assign(settings, body.settings);
      return { settings };
    case "save-album": {
      if (failSave) { failSave = false; return { ok: false, error: "unavailable" }; }
      const album = albums.find(album => album.id === body.id) || { id: id(11) };
      Object.assign(album, { title: body.title, description: body.description, coverId: body.coverId,
        view: body.view, photoIds: body.photoIds });
      if (!body.id) albums.push(album);
      for (const member of photos) {
        member.albumIds = member.albumIds.filter(value => value !== album.id);
        if (body.photoIds.includes(member.id)) member.albumIds.push(album.id);
      }
      return { ok: true };
    }
    case "move-album":
      albums.reverse();
      return { ok: true };
    case "assign-albums":
      for (const item of photos.filter(item => body.ids.includes(item.id))) {
        if (body.mode === "replace") item.albumIds = body.albumIds;
        if (body.mode === "remove") item.albumIds = item.albumIds.filter(value => !body.albumIds.includes(value));
      }
      return { ok: true };
    case "edit-metadata":
      Object.assign(photo, body.metadata);
      photo.metadataRevision++;
      return { photo };
    case "approve":
      photo.status = "approved";
      return { ok: true };
    case "moderate-comment":
      photos[1].comments[0].status = body.status;
      return { ok: true };
    case "delete-album":
      settings.albums = albums.filter(album => album.id !== body.id);
      return { ok: true };
    default: throw new Error("Unexpected action " + body.action);
  }
}

(async () => {
  const engine = process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: "Europe/Copenhagen" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const request = route.request(), url = request.url();
      if (url === site) return route.fulfill({ contentType: "text/html", body:
        '<!doctype html><main id="adminApp" class="site-width"><section id="photoReviewHost"></section><section id="photoGuestSettings"></section></main>' });
      if (url.startsWith(api + "?media=")) return route.fulfill({ contentType: "image/png", body: thumbnail });
      assert.equal(url, api);
      assert.equal(request.headers().authorization, "Bearer test-session");
      const body = request.postDataJSON();
      if (body.action !== "state") calls.push(body);
      return route.fulfill({ json: handle(body) });
    });
    await page.goto(site);
    await page.addStyleTag({ path: path.join(root, "css/app.css") });
    await page.evaluate(() => {
      window.RSVP_CONFIG = { supabaseUrl: location.origin, supabaseKey: "sb_publishable_test_key" };
      window.RSVP_I18N = { t: value => value, language: "en", defaultLanguage: "en",
        enabled: code => code === "en", setLanguage() {}, markClean() {} };
      window.RSVP_THEME = { setAdminPreference() {} };
      window.supabase = { createClient: () => ({ auth: {
        getSession: async () => ({ data: { session: { access_token: "test-session" } } }),
      } }) };
    });
    for (const file of ["core.js", "inline-ui.js", "admin-search.js", "photo-album.js", "photo-sharing-edge.js",
      "admin-personal-preferences.js", "admin-photo-albums.js", "admin-photo-review.js", "admin-photo-sharing.js"])
      await page.addScriptTag({ content: fs.readFileSync(path.join(root, "js", file), "utf8") });
    await page.evaluate(async messages => {
      const R = window.RSVP, photoSharing = window.RSVP_PHOTO_SHARING;
      document.dispatchEvent(new Event("DOMContentLoaded"));
      await window.RSVP_ADMIN_PREFERENCES.load({ id: "organizer", user_metadata: {
        rsvp_interface_date_format: "dots", rsvp_interface_time_format: "24",
      } });
      const T = (key, params = {}) => (messages[key.replace(/^interface\.messages\./, "")] || key)
        .replace(/\{(\w+)\}/g, (match, name) => params[name] ?? match);
      let edit = true;
      const view = window.RSVP_ADMIN_PHOTO_SHARING.create({
        R, T, photoSharing, can: (_area, access) => access !== "edit" || edit,
        settingsHost: R.dom("div"), guestOptionsHost: document.querySelector("#photoGuestSettings"),
        reviewHost: document.querySelector("#photoReviewHost"),
        iconAction(kind, title, handler, disabled, extra = "") {
          const button = R.dom("button", { type: "button", class: "admin-row-icon " + extra, title, disabled });
          button.setAttribute("aria-label", title);
          if (handler) button.addEventListener("click", handler);
          return button;
        },
      });
      window.readOnly = () => { edit = false; view.render({ guestOptions: true, review: true }); };
      view.render({ guestOptions: true, review: true });
      await photoSharing.refresh();
    }, messages);
    const button = (name, host = page) => host.getByRole("button", { name, exact: true });
    const workspace = page.locator("#photoReviewHost");
    const navigation = workspace.getByRole("tablist", { name: "Photos" });
    const tab = async name => {
      await navigation.getByRole("tab", { name, exact: true }).click();
      await workspace.getByRole("tabpanel", { name, exact: true }).waitFor();
      assert.equal(await workspace.getByRole("tabpanel").count(), 1);
      assert.equal(await workspace.getByRole("heading", { level: 2 }).count(), 0);
      assert.equal(await navigation.evaluate(nav => Boolean(nav.closest(".panel"))), false,
        "the Photos submenu sits outside the active panel");
    };
    const dialog = name => page.getByRole("dialog", { name, exact: true });
    const save = async host => { await button("Save", host).click(); await host.waitFor({ state: "hidden" }); };
    const options = page.locator("#photoGuestSettings .photo-guest-access-form");
    const gallery = page.locator("#photoGuestSettings .photo-gallery-settings");
    const setting = key => options.locator('input[name="photo-album-options"][value="' + key + '"]');
    const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const [key, checked] of Object.entries(defaults)) assert.equal(await setting(key).isChecked(), checked);
    assert.equal(await setting("allowSuggestions").count(), 0, "guest album suggestions are no longer configurable");
    assert(await button("Save", options).isDisabled());
    await setting("albumsEnabled").uncheck();
    await button("Cancel", options).click();
    assert(await setting("albumsEnabled").isChecked());
    assert(await button("Save", options).isDisabled());
    assert(await setting("requireCommentApproval").isDisabled());
    await setting("allowComments").check();
    await setting("requireCommentApproval").uncheck();
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await button("Save", options).click();
    await options.getByText("Saved", { exact: true }).waitFor();
    const saved = { ...defaults, allowSuggestions: true, allowComments: true, requireCommentApproval: false };
    assert.deepEqual(calls.at(-1).settings, { albumPreferences: saved });
    assert(await button("Save", options).isDisabled());
    await setting("highlightNew").uncheck();
    settings.albumPreferences.allowSuggestions = false;
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await button("Save", options).click();
    await options.getByText("Saved", { exact: true }).waitFor();
    assert.deepEqual(calls.at(-1).settings, { albumPreferences: { ...saved, allowSuggestions: false, highlightNew: false } },
      "saving a draft preserves the latest stored suggestion flag");
    const allow = gallery.getByRole("checkbox", { name: "Allow guests to change their view" });
    const previewPhotos = gallery.locator(".photo-gallery-strip img");
    assert.equal(await previewPhotos.count(), 1, "preview only includes approved photos");
    assert.match(await previewPhotos.first().getAttribute("src"), /thumb-2$/);
    assert(await button("Save", gallery).isDisabled());
    await allow.check();
    await button("Cancel", gallery).click();
    assert(!await allow.isChecked());
    await setting("showPhotographer").check();
    await allow.check();
    await gallery.getByRole("radio", { name: "All photos", exact: true }).check();
    await gallery.getByRole("radio", { name: "Large" }).check();
    await gallery.getByRole("radio", { name: "Newest first" }).check();
    await gallery.getByLabel("Sort photos by").selectOption("approve");
    await gallery.getByLabel("Group all photos by").selectOption("day");
    settings.galleryPreferences.order = "alpha";
    await page.evaluate(() => window.RSVP_PHOTO_SHARING.refresh());
    await button("Save", gallery).click();
    await gallery.getByText("Photo sharing is unavailable.", { exact: true }).waitFor();
    assert(await allow.isChecked(), "unsaved settings survive a failed save");
    await button("Save", gallery).click();
    await gallery.getByText("Saved", { exact: true }).waitFor();
    assert.deepEqual(calls.at(-1).settings, { galleryPreferences: {
      allow: true, open: "all", order: "alpha", sort: "approve", group: "day", dir: "desc", size: "large",
    } }, "gallery saves only its own settings and preserves another organizer's changes");
    assert(await setting("showPhotographer").isChecked());
    assert(await button("Save", options).isEnabled(), "the guest access draft remains independent");
    await button("Cancel", options).click();
    assert(await button("Save", gallery).isDisabled());
    await fits();
    await tab("Albums");
    await button("New album").click();
    const editor = dialog("New album");
    await editor.getByLabel("Album title").fill("Dinner");
    assert(await button("Save", editor).isDisabled());
    await editor.getByLabel("Album title").fill("Evening");
    await editor.getByLabel("Description").fill("Our evening");
    assert.equal(await editor.getByRole("radio", { name: /Cover · Photo/ }).count(), 1, "only approved covers");
    await editor.getByLabel("Cover · Photo 2").check();
    assert(await editor.getByRole("checkbox", { name: "Photo 2" }).isChecked());
    await button("Save", editor).click();
    await editor.getByText(/Could not save changes/).waitFor();
    assert.equal(await editor.getByLabel("Description").inputValue(), "Our evening");
    await save(editor);
    const inherited = { ...albumDefaults, sort: "approve", dir: "desc" };
    assert.deepEqual(calls.at(-1), { action: "save-album", title: "Evening", description: "Our evening",
      coverId: id(2), photoIds: [id(2)], view: inherited });
    await button("Move up · Evening").click();
    const panel = page.locator("#photo-albums-panel");
    await panel.getByRole("article").first().getByText("Evening", { exact: true }).waitFor();
    assert.deepEqual(calls.at(-1), { action: "move-album", id: id(11), direction: "up" });
    await fits();
    await button("Edit album · Evening").click();
    const edit = dialog("Edit album");
    assert(await edit.getByLabel("Use default sorting").isChecked());
    assert(await edit.getByLabel("Sort photos by").isHidden());
    await edit.getByRole("checkbox", { name: "Photo 1" }).check();
    await edit.getByLabel("Use default sorting").uncheck();
    const initialViewport = page.viewportSize();
    for (const width of [390, 1200]) {
      await page.setViewportSize({ ...initialViewport, width });
      const title = await edit.getByLabel("Album title").boundingBox();
      assert(title.height >= 44);
      for (const label of ["Sort photos by", "Sort direction"]) {
        const field = await edit.getByLabel(label).boundingBox();
        assert(Math.abs(field.height - title.height) < 1,
          label + " matches the title field height at " + width + "px (" + field.height + " vs " + title.height + ")");
      }
    }
    await page.setViewportSize(initialViewport);
    await edit.getByLabel("Show date taken").uncheck();
    await edit.getByLabel("Sort photos by").selectOption("manual");
    const orderedPhotos = () => edit.locator(".photo-album-member input[type=checkbox]").evaluateAll(list => list.map(c => c.value));
    assert.deepEqual(await orderedPhotos(), [id(2), id(1)]);
    await button("Move up · Photo 1", edit).click();
    assert.deepEqual(await orderedPhotos(), [id(1), id(2)]);
    assert(await button("Move up · Photo 1", edit).isDisabled());
    assert(await edit.getByLabel("Cover · Photo 2").isChecked(), "reordering keeps the chosen cover");
    await fits();
    await save(edit);
    assert.deepEqual(calls.at(-1).photoIds, [id(1), id(2)]);
    assert.deepEqual(calls.at(-1).view, { inherit: false, dates: false, sort: "manual", dir: "desc" });
    await button("Edit album · Evening").click();
    assert.deepEqual(await orderedPhotos(), [id(1), id(2)]);
    assert.equal(await edit.getByLabel("Sort photos by").inputValue(), "manual");
    assert(!await edit.getByLabel("Show date taken").isChecked());
    await edit.getByLabel("Use default sorting").check();
    await save(edit);
    assert.equal(calls.at(-1).view.inherit, true);
    assert.equal(calls.at(-1).coverId, id(2));
    await tab("Review");
    await page.setViewportSize({ width: 1200, height: 844 });
    const [count, ...tools] = await Promise.all([
      workspace.getByText("3 photos · 2 pending", { exact: true }),
      workspace.locator(".photo-review-group-menu summary"), workspace.locator(".photo-review-sort-menu summary"),
      button("Repair", workspace), button("Upload photos", workspace), button("List view", workspace),
      button("Select", workspace), button("Search", workspace),
    ].map(control => control.boundingBox()));
    const middle = box => box.y + box.height / 2;
    assert(count && tools.every(box => box && Math.abs(middle(box) - middle(count)) < 2),
      "the photo count, icons, menus and actions share one desktop row");
    for (const [index, tool] of tools.entries()) {
      const previous = index ? tools[index - 1] : count;
      const gap = tool.x - (previous.x + previous.width);
      assert(gap > 0 && (!index || gap < tool.width), "toolbar controls stay in order with compact gaps");
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await fits();
    await button("Select", workspace).focus();
    await page.keyboard.press("Tab");
    assert(await button("Search", workspace).evaluate(node => node === document.activeElement),
      "Search follows Select in keyboard order on a phone");
    const chooseReviewOption = async (menuName, option) => {
      const menu = page.locator(".photo-review-" + menuName + "-menu");
      await menu.locator("summary").click();
      await menu.getByRole("radio", { name: option, exact: true }).check();
      assert.equal(await menu.evaluate(node => node.open), false);
    };
    const menuValue = name => workspace.locator(".photo-review-" + name + "-menu summary strong").innerText();
    assert.equal(await menuValue("group"), "None");
    assert.equal(await menuValue("sort"), "Newest first");
    const results = page.locator("#photoReviewResults");
    const groupTitles = () => results.getByRole("heading").allTextContents();
    const visibleIds = () => results.locator("[data-photo-id]").evaluateAll(rows => rows.map(row => row.dataset.photoId));
    const dinner = results.locator("section").filter({ has: page.getByRole("heading", { name: "Dinner" }) });
    const preview = dialog("Preview");
    const metadata = dialog("Edit photo details");
    const toastCard = results.locator(`li[data-photo-id="${id(1)}"]`);
    const titledCaption = /Evening.*Dinner\n+A toast/;
    assert.match(await toastCard.innerText(), titledCaption, "Grid shows both album titles above the caption");
    const gridEdit = button("Edit photo details", results.locator(`li[data-photo-id="${id(3)}"]`));
    await gridEdit.click();
    assert.equal(await preview.count(), 0);
    await metadata.getByLabel("Caption", { exact: true }).fill("On the dance floor");
    await save(metadata);
    await gridEdit.and(page.locator(":focus")).waitFor();
    await results.getByText("On the dance floor", { exact: true }).waitFor();
    await chooseReviewOption("group", "Albums");
    assert.equal(await menuValue("group"), "Albums");
    assert.deepEqual(await groupTitles(), ["Evening", "Dinner", "No album"]);
    assert.deepEqual(await visibleIds(), [1, 2, 1, 2, 3].map(id));
    assert.deepEqual(await toastCard.locator(".photo-card-caption").allTextContents(), ["A toast", "A toast"],
      "each grid appearance keeps the caption but omits album names under its album heading");
    await workspace.getByText("3 photos · 2 pending", { exact: true }).waitFor();
    await chooseReviewOption("sort", "Date taken · oldest first");
    assert.equal(await menuValue("sort"), "Oldest first");
    assert.deepEqual(await visibleIds(), [2, 1, 2, 1, 3].map(id));
    await button("Preview · Photo-2.png", dinner).click();
    await preview.getByText("12.06.2026", { exact: true }).waitFor();
    await preview.getByText("1 / 3", { exact: true }).waitFor();
    await button("Next", preview).click();
    await preview.getByText("A toast", { exact: true }).waitFor();
    await button("Close", preview).click();
    await button("Preview · Photo-1.png", dinner).and(page.locator(":focus")).waitFor();
    await button("List view").click();
    assert.deepEqual(await visibleIds(), [2, 1, 2, 1, 3].map(id));
    assert.equal(await results.locator("[data-photo-id] img").count(), 5, "each album keeps its own thumbnail");
    await page.setViewportSize({ width: 1200, height: 844 });
    await chooseReviewOption("group", "None");
    const toastRow = results.locator(`tr[data-photo-id="${id(1)}"]`);
    const attribution = toastRow.locator('[data-photo-column="household"]');
    const comments = toastRow.locator('[data-photo-column="comments"]');
    assert.equal(await results.getByRole("columnheader", { name: "Guest", exact: true }).count(), 0);
    assert.equal(await results.getByRole("columnheader", { name: "Comments", exact: true }).count(), 1);
    assert.match(await attribution.innerText(), /Rowan household\n+Iris Rowan/, "the guest appears beneath the household");
    assert.match(await comments.innerText(), titledCaption, "album titles appear above the caption");
    assert.equal(await toastRow.locator('[data-photo-column="status"]').innerText(), "Pending");
    await results.locator('[data-photo-column="comments"]').getByText("Delicious!", { exact: true }).waitFor();
    await chooseReviewOption("group", "Household");
    assert.deepEqual(await groupTitles(), ["Rowan household"]);
    assert.equal(await results.getByRole("columnheader", { name: "Guest", exact: true }).count(), 1);
    assert.equal(await results.getByRole("cell", { name: "Iris Rowan", exact: true }).count(), photos.length);
    assert.equal(await results.locator("tbody").getByText("Rowan household").count(), 0,
      "the household appears only in the group heading");
    await chooseReviewOption("group", "None");
    assert.equal(await results.getByRole("columnheader", { name: "Household", exact: true }).count(), 1);
    assert.match(await attribution.innerText(), /Rowan household\n+Iris Rowan/, "ungrouping restores both attribution lines");
    await chooseReviewOption("group", "Status");
    assert.deepEqual(await groupTitles(), ["Pending", "Approved"]);
    assert.equal(await results.locator('[data-photo-column="status"]').count(), 0);
    const columns = workspace.locator(".photo-review-column-menu");
    await columns.locator("summary").click();
    assert.equal(await columns.locator('button[data-value="status"]').count(), 0);
    await columns.locator('button[data-value="storage"]').click();
    await page.keyboard.press("Escape");
    await chooseReviewOption("group", "None");
    assert.equal(await toastRow.locator('[data-photo-column="status"]').innerText(), "Pending",
      "ungrouping restores Status even after editing other columns");
    assert.equal(await results.locator('[data-photo-column="storage"]').count(), 0);
    await chooseReviewOption("sort", "Name");
    assert.equal(await menuValue("sort"), "Name");
    assert.deepEqual(await visibleIds(), [1, 2, 3].map(id));
    await chooseReviewOption("sort", "Date taken · oldest first");
    await button("Grid view").click();
    assert.match(await toastCard.innerText(), titledCaption, "returning to Grid preserves the album and caption order");
    await button("List view").click();
    await chooseReviewOption("group", "Albums");
    assert.deepEqual(await comments.allTextContents(), ["A toast", "A toast"],
      "each album shows the caption without repeating the album titles");
    const listEdit = button("Edit photo details", dinner.locator(`tr[data-photo-id="${id(2)}"]`));
    await listEdit.click();
    const day = metadata.locator("input[data-date-entry]");
    assert.equal(await day.inputValue(), "12.06.2026", "the formatted date is editable before the first input");
    const originalField = await day.elementHandle();
    await metadata.getByLabel("Caption", { exact: true }).fill("Dessert table");
    await day.fill("31.02.2026");
    assert.ok(await button("Save", metadata).isDisabled(), "an invalid date blocks a partial save");
    await day.fill("11.06.2026");
    assert.ok(await originalField.evaluate(input => input.isConnected && document.activeElement === input),
      "changing the date keeps the original field and focus");
    await save(metadata);
    assert.deepEqual(calls.at(-1).metadata, { takenAt: "2026-06-11T17:00:27", comment: "Dessert table" },
      "changing the calendar day preserves the camera time including seconds");
    await listEdit.and(page.locator(":focus")).waitFor();
    assert.equal(await results.getByText("11.06.2026", { exact: true }).count(), 2);
    assert.equal(await results.getByText("Dessert table", { exact: true }).count(), 2,
      "editing from one album updates both appearances of the photo");
    await page.setViewportSize({ width: 760, height: 844 });
    await button("Search", workspace).click();
    const search = workspace.getByRole("searchbox");
    assert((await search.boundingBox()).width >= 100, "the list toolbar leaves room to type on narrow tablets");
    await search.fill("Dessert");
    await workspace.getByText("1 photo", { exact: true }).waitFor();
    assert.deepEqual(await visibleIds(), [id(2), id(2)], "the count is unique across matching album rows");
    await fits();
    await search.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    await chooseReviewOption("sort", "Date taken · newest first");
    assert.deepEqual(await visibleIds(), [1, 2, 1, 2, 3].map(id));
    await fits();
    await button("Select").click();
    assert.equal(await button("Edit photo details", results).count(), 0);
    await page.getByLabel("Select all", { exact: true }).check();
    await page.getByText("3 selected", { exact: true }).waitFor();
    await button("Clear selection").click();
    await page.getByLabel("Select all photos in Evening").check();
    await page.getByText("2 selected", { exact: true }).waitFor();
    await button("Grid view").click();
    assert.equal(await dinner.locator("[data-photo-id] input:checked").count(), 2,
      "both occurrences track selection across layouts");
    await button("Albums…").click();
    const assignment = dialog("Assign albums");
    await assignment.getByRole("combobox").selectOption("remove");
    await assignment.getByLabel("Evening").check();
    await save(assignment);
    assert.deepEqual(calls.at(-1), { action: "assign-albums", mode: "remove", ids: [id(1), id(2)], albumIds: [id(11)] });
    assert.deepEqual(await groupTitles(), ["Dinner", "No album"], "empty albums no longer appear in the review");
    await button("Done").click();
    await chooseReviewOption("group", "None");
    await button("Preview · Photo-1.png").click();
    await preview.getByText("Suggested album").waitFor();
    await button("Assign albums", preview).click();
    await assignment.getByLabel("Evening").check();
    await save(assignment);
    assert.deepEqual(calls.at(-1), { action: "assign-albums", mode: "replace", ids: [id(1)], albumIds: [id(11), id(10)] });
    await button("Edit photo details", preview).click();
    await metadata.getByLabel("Show caption to guests").uncheck();
    await save(metadata);
    assert.deepEqual(calls.at(-1).metadata, { showCaption: false });
    await preview.getByText("Caption hidden").waitFor();
    await button("Approve", preview).click();
    await preview.getByText("Approved", { exact: true }).waitFor();
    assert.deepEqual(calls.at(-1), { action: "approve", id: id(1), expectedRevision: 5 });
    await button("Close", preview).click();
    await tab(/^Comments\s*1$/);
    assert.match(await workspace.locator(".photo-collection-info").innerText(), /12\.06\.2026 · 16:00/,
      "the comment timestamp uses the organizer's dot date and 24-hour preferences");
    await button("Approve comment").click();
    await navigation.getByRole("tab", { name: "Comments", exact: true, selected: true }).waitFor();
    await button("Hide comment").click();
    await button("Unhide comment").click();
    await button("Hide comment").waitFor();
    assert.deepEqual(calls.filter(item => item.action === "moderate-comment").map(item => item.status), ["approved", "hidden", "approved"]);
    await fits();
    await page.setViewportSize({ width: 1280, height: 900 });
    await tab("Albums");
    await button("Remove album · Evening").click();
    await button("Remove album", dialog("Remove album")).click();
    await button("Edit album · Evening").waitFor({ state: "detached" });
    assert.equal(photos.length, 3);
    await button("Edit album · Dinner").click();
    await page.evaluate(() => window.readOnly());
    await edit.waitFor({ state: "detached" });
    assert.equal(await button("New album").count(), 0);
    await tab("Review");
    assert.equal(await button("Edit photo details", results).count(), 0, "read-only reviewers cannot edit photos");
    assert(await setting("allowCaptions").isDisabled());
    assert(await allow.isDisabled());
    assert.equal(await button("Save", gallery).count(), 0);
    await button("List view").click();
    await columns.locator("summary").click();
    for (const choice of await columns.locator('button[data-value]:not([data-value="status"])').all())
      if (await choice.getAttribute("aria-pressed") === "true") await choice.click();
    await page.keyboard.press("Escape");
    assert.deepEqual(await results.getByRole("columnheader").allTextContents(), ["Status"]);
    await chooseReviewOption("group", "Status");
    assert.equal(await results.locator('[data-photo-column="status"]').count(), 0);
    assert.equal(await results.locator('td[data-photo-column="thumb"] img').count(), photos.length,
      "grouping a status-only view leaves a thumbnail for each photo");
    await chooseReviewOption("group", "None");
    assert.deepEqual(await results.getByRole("columnheader").allTextContents(), ["Status"]);
    assert.deepEqual(errors, []);
    console.log("PASS Organizer albums, grouping, date sorting, bulk membership, approval, captions, moderation and settings.");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
