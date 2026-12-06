const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "state.js"), "utf8");
const storageKey = "rsvp-photo-sharing-preview-v1";
const household = "22222222-2222-4222-8222-222222222222";

function createState({ real, guest = false, saved, request } = {}) {
  const settings = new Map(saved ? [[storageKey, JSON.stringify(saved)]] : []);
  const window = {
    RSVP_REAL_LOCAL_PHOTOS: real,
    RSVP: { randomId: () => "synthetic-category" },
    addEventListener() {},
    setInterval() {},
  };
  runInNewContext(source, {
    window, document: {
      currentScript: { hasAttribute: () => false },
      documentElement: { hasAttribute: name => guest && name === "data-guest-page" },
    },
    localStorage: { getItem: name => settings.get(name), setItem: (name, value) => settings.set(name, value) },
    fetch: request, URL, FormData, structuredClone,
  });
  return window.RSVP_PHOTO_SHARING;
}

test("mock bulk actions update categories, statuses and provider accounting", async () => {
  const store = createState();
  assert.equal(store.saveSettings({
    storageProvider: "local", localDirectory: "/tmp/photo-review", albumEnabled: true,
  }).ok, true);
  assert.equal(store.addUploads({ householdId: household, guestCount: 1, files: [{ size: 32 }] }).ok, true);
  const local = store.getUploads(household)[0];
  const ids = [local.id];
  assert.equal(await store.bulkPhotos({ photoIds: ids, action: "move-to-drive" }).then(result => result.reason),
    "drive-unavailable");

  assert.equal((await store.bulkPhotos({ photoIds: [...ids, "missing"], action: "approve" })).reason, "missing");
  assert.equal(store.getUploads(household)[0].status, "pending");
  assert.deepEqual(structuredClone((await store.bulkPhotos({ photoIds: ids, action: "approve" })).bulk.completedIds), ids);
  assert.equal(store.getAlbum().some(photo => photo.id === local.id), true);
  assert.equal((await store.saveCategory({ id: null, name: "Selected photos" })).ok, true);
  assert.equal((await store.bulkPhotos({ photoIds: ids, action: "category", categoryId: "synthetic-category" })).ok, true);
  assert.equal(store.getUploads(household)[0].categoryName, "Selected photos");

  assert.equal(store.saveSettings({ connected: true, folderId: "wedding" }).ok, true);
  const driveBefore = store.getUsedBytes("drive");
  assert.equal(store.getUsedBytes("local"), 32);
  const moved = await store.bulkPhotos({ photoIds: [...ids, "missing"], action: "move-to-drive" });
  assert.deepEqual(structuredClone(moved.bulk), {
    completedIds: ids, failed: [{ id: "missing", reason: "missing" }], cleanupPendingIds: [],
  });
  assert.equal(store.getUsedBytes("local"), 0);
  assert.equal(store.getUsedBytes("drive"), driveBefore + 32);
  assert.equal(store.getUploads(household)[0].status, "approved");
  assert.equal((await store.bulkPhotos({ photoIds: ids, action: "hide" })).ok, true);
  assert.equal(store.getAlbum().some(photo => photo.id === local.id), false);
});

test("mock organizer uploads use the event category by default, keep chosen attribution and delete selected records", async () => {
  const store = createState();
  assert.equal(store.saveSettings({ storageProvider: "local", localDirectory: "/tmp/photo-review" }).ok, true);
  const eventCategory = store.getCategories().find(category => category.id === "organizer-event");
  assert.equal(eventCategory.name, "");
  assert.equal((await store.uploadOrganizerFiles({ files: [{ size: 12 }], provider: "local" })).ok, true);
  assert.equal((await store.saveCategory({ id: null, name: "Ceremony" })).ok, true);
  assert.equal((await store.uploadOrganizerFiles({ files: [{ size: 34 }], provider: "local", categoryId: "synthetic-category" })).ok, true);
  const organizers = store.getUploads().filter(photo => photo.source === "organizer");
  const defaultPhoto = organizers.find(photo => photo.categoryId === "organizer-event");
  const ceremonyPhoto = organizers.find(photo => photo.categoryId === "synthetic-category");
  assert.equal(defaultPhoto.householdName, "Admin");
  assert.equal(ceremonyPhoto.householdName, "Admin");
  assert.equal(ceremonyPhoto.categoryName, "Ceremony");
  assert.equal((await store.bulkPhotos({ photoIds: [ceremonyPhoto.id], action: "hide" })).reason, "invalid-status");
  assert.deepEqual(structuredClone((await store.bulkPhotos({ photoIds: [ceremonyPhoto.id, "unknown"], action: "delete" })).bulk), {
    completedIds: [ceremonyPhoto.id], failed: [{ id: "unknown", reason: "missing" }], cleanupPendingIds: [],
  });
  assert.equal(store.getUsedBytes("local"), 12);
  assert.equal(store.getUploads().some(photo => photo.id === defaultPhoto.id), true);
  assert.equal(store.getUploads().some(photo => photo.id === ceremonyPhoto.id), false);
});

test("mock review removes empty categories without changing photos or the event default", async () => {
  const store = createState();
  assert.equal(store.saveSettings({ storageProvider: "local", localDirectory: "/tmp/photo-review" }).ok, true);
  const event = store.getCategories()[0];
  const remove = ({ id, name }) => store.deleteCategory({ id, expectedName: name });
  assert.equal((await remove(event)).reason, "category-protected");
  assert.equal((await store.saveCategory({ id: null, name: "Empty" })).ok, true);
  const empty = store.getCategories().find(category => category.name === "Empty");
  assert.equal(empty.deletable, true);
  assert.equal((await store.deleteCategory({ id: empty.id, expectedName: "Stale" })).reason, "category-conflict");
  assert.equal((await remove(empty)).ok, true);
  assert.equal(store.getCategories().some(category => category.id === empty.id), false);

  const add = () => store.addUploads({ householdId: household, guestCount: 1, files: [{ size: 32 }] });
  assert.equal(add().ok, true);
  const photo = store.getUploads(household)[0];
  const contributor = store.getCategories().find(category => category.id === photo.categoryId);
  assert.equal(contributor.deletable, false);
  assert.equal((await remove(contributor)).reason, "category-not-empty");
  assert.equal((await store.assignPhotoCategory({ photoId: photo.id, categoryId: event.id })).ok, true);
  assert.equal((await remove(contributor)).ok, true);
  assert.equal(store.getCategories().some(category => category.id === contributor.id), false);
  assert.equal(store.getUploads(household)[0].categoryId, event.id);
  assert.equal(add().ok, true);
  assert.equal(store.getCategories().find(category => category.id === contributor.id).deletable, false);
  assert.equal(store.getUploads().find(upload => upload.id === photo.id).categoryId, event.id);
});

test("installed Drive uses server state, sends provider routes and reports partial transfers", async () => {
  const drive = { configured: true, canConnect: true, connected: false, folder: null };
  const uploads = [
    { id: "first", size: 5, status: "pending" },
    { id: "second", size: 7, status: "pending", storageProvider: "local" },
  ];
  const requests = [];
  const snapshot = () => ({ ok: true, settings: { drive, destinationReady: true }, uploads });
  const request = async (path, options) => {
    const data = typeof options.body === "string" ? JSON.parse(options.body) : undefined;
    requests.push({ path, method: options.method, data });
    const respond = content => Response.json(content);
    if (path.endsWith("/state")) return respond(snapshot());
    if (path.endsWith("/drive/connect")) return respond({ ok: true, url: "https://accounts.google.com/o/oauth2/v2/auth" });
    if (path.endsWith("/drive/folder")) {
      drive.connected = true;
      drive.folder = { id: data.id, name: "Private photo folder" };
      return respond(snapshot());
    }
    if (path.endsWith("/photos/bulk")) {
      const { photoIds, action } = data;
      if (action === "move-to-drive") {
        const [id] = photoIds;
        if (id === "second") return respond({
          ...snapshot(), bulk: { completedIds: [], failed: [{ id, reason: "drive-transfer-failed" }], cleanupPendingIds: [] },
        });
        uploads[0].storageProvider = "drive";
        uploads[0].cleanupPending = true;
        return respond({ ...snapshot(), bulk: { completedIds: [id], failed: [], cleanupPendingIds: [id] } });
      }
      return respond({ ...snapshot(), bulk: { completedIds: photoIds, failed: [], cleanupPendingIds: [] } });
    }
    throw new Error("Unexpected synthetic path");
  };
  const store = createState({
    real: { installed: true, role: "admin", authorize: async () => true },
    saved: {
      settings: { connected: true, folderId: "wedding" },
      uploads: [{ id: "simulated", size: 1, storageProvider: "drive" }],
    },
    request,
  });
  await store.refresh();
  assert.deepEqual(structuredClone(store.getSettings().googleDrive), { ...drive, canSetUp: false });
  assert.equal(store.getSettings().connected, false);
  assert.deepEqual(structuredClone(store.getUploads().map(photo => photo.id)), ["first", "second"]);
  assert.equal(store.getUsedBytes("local"), 12);
  assert.equal(store.getUsedBytes("drive"), 0);
  assert.equal((await store.connectGoogleDrive()).ok, true);
  assert.equal((await store.selectGoogleDriveFolder("synthetic-folder")).ok, true);
  assert.equal(store.getSettings().googleDrive.folder.name, "Private photo folder");
  const ids = ["first", "second"];
  assert.equal((await store.bulkPhotos({ photoIds: ids, action: "approve" })).ok, true);
  assert.deepEqual(structuredClone((await store.bulkPhotos({ photoIds: ids, action: "move-to-drive" })).bulk), {
    completedIds: ["first"],
    failed: [{ id: "second", reason: "drive-transfer-failed" }],
    cleanupPendingIds: ["first"],
  });
  assert.deepEqual(requests.filter(({ path }) => path.endsWith("/photos/bulk")).map(({ data }) => data), [
    { photoIds: ids, action: "approve" },
    { photoIds: ["first"], action: "move-to-drive" },
    { photoIds: ["second"], action: "move-to-drive" },
  ]);
  assert.equal(store.getUsedBytes("local"), 12, "A Drive photo awaiting cleanup still occupies Local storage");
  assert.equal(store.getUsedBytes("drive"), 5);
});

test("guest store denies review and Google Drive operations before requesting admin routes", async () => {
  const requests = [];
  const store = createState({
    real: { installed: true, role: "guest", authorize: async () => true },
    guest: true,
    request: async path => {
      requests.push(path);
      return Response.json({ ok: true, settings: {}, uploads: [] });
    },
  });
  await store.refresh();
  assert.equal((await store.bulkPhotos({ photoIds: ["first"], action: "approve" })).reason, "forbidden");
  assert.equal((await store.bulkPhotos({ photoIds: ["first"], action: "delete" })).reason, "forbidden");
  assert.equal((await store.deleteCategory({ id: "synthetic", expectedName: "Empty" })).reason, "forbidden");
  assert.equal((await store.connectGoogleDrive()).reason, "forbidden");
  assert.equal((await store.startGoogleDriveSetup("example-client", "example-secret")).reason, "forbidden");
  assert.equal((await store.pollGoogleDriveSetup("example-attempt")).reason, "forbidden");
  assert.equal((await store.cancelGoogleDriveSetup("example-attempt")).reason, "forbidden");
  assert.equal((await store.selectGoogleDriveFolder("synthetic-folder")).reason, "forbidden");
  assert.deepEqual(requests, ["/photo-local/guest/state"]);
});
