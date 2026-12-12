import assert from "node:assert/strict";
import test from "node:test";
import {
  beginDriveDevice, pollDriveDevice, refreshDriveAccess, createPhotoDrive, maxDrivePhotoBytes,
} from "../supabase/functions/_shared/photo-drive.mjs";

const client = {
  clientId: "synthetic.apps.googleusercontent.com",
  clientSecret: "synthetic-client-secret",
};
const credential = { ...client, refreshToken: "synthetic-refresh" };
const scope = "https://www.googleapis.com/auth/drive.file";
const token = { access_token: "synthetic-access", token_type: "Bearer", expires_in: 3600 };
const fixture = { id: "synthetic-file", folderId: "synthetic-folder",
  photoId: "5eb9638c-560d-410f-9756-f9efe2604c21", name: "event.jpg", type: "image/jpeg", size: 4 };
const sessionUrl = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=synthetic-session";
const googleFolder = { id: fixture.folderId, name: "Test photos", mimeType: "application/vnd.google-apps.folder",
  appProperties: { rsvpPhotoFolder: "1" }, ownedByMe: true, shared: false, trashed: false,
  capabilities: { canAddChildren: true } };
const googleFile = { id: fixture.id, parents: [fixture.folderId], mimeType: fixture.type, size: "4",
  ownedByMe: true, shared: false, trashed: false, appProperties: { rsvpPhotoId: fixture.photoId },
  capabilities: { canTrash: true } };
const fourByteChecksum = "9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a";
const reply = (value, status = 200) => new Response(JSON.stringify(value), { status });
const errorsWith = reason => error => error.reason === reason && !error.message.includes("synthetic");

test("device codes honor expiry and backoff, and connect with a private refresh token", async () => {
  let now = 10_000;
  let polls = 0;
  const options = {
    clock: () => now,
    fetcher: async (url, request) => {
      assert.equal(request.redirect, "error");
      assert.equal(request.body.get("client_id"), client.clientId);
      if (url.endsWith("/device/code")) {
        assert.equal(request.body.get("scope"), scope);
        assert.equal(request.body.has("client_secret"), false);
        return reply({ device_code: "synthetic-device", user_code: "ABCD-1234",
          verification_url: "https://www.google.com/device", interval: 5, expires_in: 60 });
      }
      assert.equal(url, "https://oauth2.googleapis.com/token");
      assert.equal(request.body.get("client_secret"), client.clientSecret);
      assert.equal(request.body.get("device_code"), "synthetic-device");
      polls++;
      if (polls === 1) return reply({ error: "slow_down" }, 400);
      return reply({ ...token, scope, refresh_token: credential.refreshToken });
    },
  };
  const started = await beginDriveDevice(client, options);
  assert.deepEqual(started, { deviceCode: "synthetic-device", userCode: "ABCD-1234",
    verificationUrl: "https://www.google.com/device", interval: 5000,
    expiresAt: 70_000, nextPoll: 15_000, pollAfter: 5000 });
  assert.equal((await pollDriveDevice(client, started, options)).status, "pending");
  assert.equal(polls, 0);
  now += 5000;
  const slowed = await pollDriveDevice(client, started, options);
  assert.deepEqual(slowed, { status: "pending", interval: 10_000, nextPoll: 25_000, pollAfter: 10_000 });
  now += 10_000;
  const connected = await pollDriveDevice(client, { ...started, ...slowed }, options);
  assert.deepEqual(connected, { status: "connected", refreshToken: credential.refreshToken });
  now = started.expiresAt;
  assert.deepEqual(await pollDriveDevice(client, started, options), { status: "expired" });
  assert.equal(polls, 2);
});

test("rejects foreign verification URLs, excessive response bodies, and broader OAuth scope", async () => {
  await assert.rejects(() => beginDriveDevice(client, {
    fetcher: async () => reply({ device_code: "synthetic-device", user_code: "ABCD",
      verification_url: "https://untrusted.example/device", expires_in: 60 }),
  }), errorsWith("drive-unavailable"));
  await assert.rejects(() => refreshDriveAccess(credential, {
    fetcher: async () => new Response(" ".repeat(32 * 1024 + 1)),
  }), errorsWith("drive-unavailable"));
  await assert.rejects(() => refreshDriveAccess(credential, {
    fetcher: async () => reply({ ...token, scope: "https://www.googleapis.com/auth/drive" }),
  }), errorsWith("drive-connection-invalid"));
});

function fakeDrive({ redirect = sessionUrl, download = new Uint8Array([1, 2, 3, 4]),
  uploaded = googleFile, photoPage, folder = googleFolder, patchResponse = reply, quotaPayload } = {}) {
  let saved = null;
  const counts = { refreshes: 0, uploads: 0, downloads: 0, deletes: 0, patches: [] };
  const drive = createPhotoDrive(credential, { fetcher: async (target, request) => {
    const url = new URL(target);
    assert.equal(request.redirect, "error");
    if (url.origin === "https://oauth2.googleapis.com") {
      assert.equal(request.body.get("refresh_token"), credential.refreshToken);
      counts.refreshes++;
      return reply(token);
    }
    assert.equal(url.origin, "https://www.googleapis.com");
    if (target === sessionUrl) {
      counts.uploads++;
      assert.equal(request.headers.Authorization, undefined);
      assert.equal(request.method, "PUT");
      const bytes = await new Response(request.body).arrayBuffer();
      assert.deepEqual(new Uint8Array(bytes), new Uint8Array([1, 2, 3, 4]));
      saved = uploaded;
      return reply(saved);
    }
    assert.equal(request.headers.Authorization, "Bearer " + token.access_token);
    if (url.pathname === "/drive/v3/about") {
      assert.deepEqual([...url.searchParams], [["fields", "storageQuota(limit,usage)"]]);
      assert.equal(request.method || "GET", "GET");
      return reply(quotaPayload());
    }
    if (url.pathname === "/drive/v3/files/" + fixture.folderId) return folder ? reply(folder) : reply({}, 404);
    if (url.pathname === "/drive/v3/files/generateIds") return reply({ ids: [fixture.id] });
    if (url.pathname === "/drive/v3/files") {
      if (request.method === "POST") {
        assert.equal(JSON.parse(request.body).appProperties.rsvpPhotoFolder, "1");
        return reply(googleFolder);
      }
      if (photoPage && url.searchParams.get("q")?.includes("in parents")) return reply(photoPage(url));
      return reply({ files: [googleFolder, { ...googleFolder, id: "shared-folder", shared: true }] });
    }
    if (url.pathname === "/upload/drive/v3/files") {
      assert.equal(request.headers["X-Upload-Content-Length"], "4");
      assert.deepEqual(JSON.parse(request.body).appProperties, { rsvpPhotoId: fixture.photoId });
      return new Response(null, { headers: { Location: redirect } });
    }
    assert.equal(url.pathname, "/drive/v3/files/" + fixture.id);
    if (request.method === "DELETE") {
      counts.deletes++;
      saved = null;
      return new Response(null, { status: 204 });
    }
    if (!saved) return reply({}, 404);
    if (request.method === "PATCH") {
      const value = JSON.parse(request.body);
      assert.deepEqual(value, { trashed: true });
      assert.match(url.searchParams.get("fields"), /(^|,)trashed(,|$)/);
      assert.equal(request.headers["Content-Type"], "application/json");
      counts.patches.push(value.trashed);
      saved = { ...saved, trashed: value.trashed };
      return patchResponse(saved);
    }
    if (url.searchParams.get("alt") === "media") {
      counts.downloads++;
      return new Response(download, { headers: { "Content-Length": "4" } });
    }
    return reply(saved);
  } });
  return { drive, counts, save: value => { saved = value; } };
}

test("reads only account quota with the same access token as the folder and preserves int64 precision", async () => {
  let storageQuota;
  const { drive, counts } = fakeDrive({ quotaPayload: () => ({ storageQuota, user: { emailAddress: "synthetic@example.invalid" } }) });
  storageQuota = { usage: "9007199254740993", limit: "9007199254740994", usageInDrive: "6800" };
  const [folder, quota] = await Promise.all([drive.getFolder(fixture.folderId), drive.getStorageQuota()]);
  assert.deepEqual(folder, { id: fixture.folderId, name: "Test photos" });
  assert.deepEqual(quota, { usedBytes: "9007199254740993", availableBytes: "1", limitBytes: "9007199254740994" });
  storageQuota = { usage: "0020", limit: "10" };
  assert.deepEqual(await drive.getStorageQuota(), { usedBytes: "20", availableBytes: "0", limitBytes: "10" });
  storageQuota = { usage: "9223372036854775807" };
  assert.deepEqual(await drive.getStorageQuota(), { usedBytes: "9223372036854775807", availableBytes: null, limitBytes: null });
  for (const record of [undefined, {}, { usage: "-1" }, { usage: 1 }, { usage: "9223372036854775808" }, { usage: "20", limit: null }]) {
    storageQuota = record;
    assert.equal(await drive.getStorageQuota(), null);
  }
  assert.equal(counts.refreshes, 1);
});

test("restricts folders and preserves a retried upload's existing app file", async () => {
  const { drive, counts } = fakeDrive();
  const folder = { id: fixture.folderId, name: "Test photos" };
  assert.deepEqual(await drive.listFolders(), [folder]);
  assert.deepEqual(await drive.createFolder({ name: folder.name }), folder);
  assert.equal(await drive.reserveFileId(), fixture.id);
  const upload = () => drive.putPhoto({
    ...fixture, body: new Response(new Uint8Array([1, 2, 3, 4])).body,
  });
  const written = await upload();
  assert.deepEqual(await upload(), written);
  assert.equal(counts.uploads, 1);
  assert.equal(counts.refreshes, 1);
  const result = await drive.readPhoto(fixture);
  assert.equal(result.type, "image/jpeg");
  assert.deepEqual(new Uint8Array(await new Response(result.stream).arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
});

test("rejects upload URL substitution, oversize transfers and nonprivate or mismatched Drive files", async () => {
  const hostile = fakeDrive({ redirect: "https://example.net/upload/drive/v3/files?uploadType=resumable&upload_id=theft" });
  await assert.rejects(() => hostile.drive.createUploadSession(fixture), errorsWith("drive-verification"));
  await assert.rejects(() => hostile.drive.createUploadSession({ ...fixture, size: maxDrivePhotoBytes + 1 }),
    errorsWith("drive-verification"));
  assert.equal(hostile.counts.uploads, 0);

  const corrupted = fakeDrive({ download: new Uint8Array([1, 2, 3, 4, 5]) });
  corrupted.save({ ...googleFile, shared: true });
  await assert.rejects(() => corrupted.drive.readPhoto(fixture), errorsWith("drive-verification"));
  assert.equal(corrupted.counts.downloads, 0);
  corrupted.save({ ...googleFile, parents: ["wrong-folder"] });
  await assert.rejects(() => corrupted.drive.verifyPhoto(fixture), errorsWith("drive-verification"));
  corrupted.save(googleFile);
  const result = await corrupted.drive.readPhoto(fixture);
  await assert.rejects(() => new Response(result.stream).arrayBuffer(), errorsWith("drive-verification"));
});

test("scans the configured private folder by ID and filters each page to marked, private originals", async () => {
  const pages = [];
  const { drive, counts } = fakeDrive({ photoPage: url => {
    const token = url.searchParams.get("pageToken");
    pages.push(token);
    assert.equal(url.searchParams.get("q"),
      "'" + fixture.folderId + "' in parents and trashed=false and mimeType contains 'image/'");
    assert.equal(url.searchParams.get("pageSize"), "100");
    if (token === "next") return { files: [] };
    if (token === "repeat") return { files: [], nextPageToken: "repeat" };
    if (token === "incomplete") return { files: [], incompleteSearch: true };
    return { files: [
      { ...googleFile, name: "Renamed original.jpg" },
      { ...googleFile, name: fixture.name, appProperties: {} },
      { ...googleFile, name: fixture.name, parents: ["outside-folder"] },
      { ...googleFile, shared: true },
      { ...googleFile, trashed: true },
      { ...googleFile, ownedByMe: false },
      { ...googleFile, size: String(maxDrivePhotoBytes + 1) },
    ], nextPageToken: "next" };
  } });
  const first = await drive.scanFolder(fixture.folderId);
  assert.deepEqual(first, { files: [
    { id: fixture.id, photoId: fixture.photoId, type: fixture.type, size: fixture.size, name: "Renamed original.jpg" },
  ], nextPageToken: "next" });
  assert.deepEqual(await drive.scanFolder(fixture.folderId, { pageToken: first.nextPageToken }),
    { files: [], nextPageToken: null });
  await assert.rejects(() => drive.scanFolder(fixture.folderId, { pageToken: "repeat" }), errorsWith("drive-unavailable"));
  await assert.rejects(() => drive.scanFolder(fixture.folderId, { pageToken: "incomplete" }), errorsWith("drive-unavailable"));
  assert.deepEqual(pages, [null, "next", "repeat", "incomplete"]);
  assert.equal(counts.uploads, 0);
  assert.equal(counts.deletes, 0);
});

test("verified copies recheck the checksum on retry and verify exact bytes when metadata omits it", async () => {
  const body = new Uint8Array([1, 2, 3, 4]);
  const photo = { ...fixture, body };
  const sha256Checksum = fourByteChecksum;
  const checksummed = fakeDrive({ uploaded: { ...googleFile, sha256Checksum } });
  assert.deepEqual(await checksummed.drive.putVerifiedCopy(photo),
    { id: fixture.id, type: fixture.type, size: fixture.size, sha256Checksum });
  assert.equal((await checksummed.drive.putVerifiedCopy(photo)).sha256Checksum, sha256Checksum);
  assert.equal((await checksummed.drive.verifyCopy(fixture, sha256Checksum)).sha256Checksum, sha256Checksum);
  assert.equal(checksummed.counts.uploads, 1);
  assert.equal(checksummed.counts.downloads, 0);

  checksummed.save({ ...googleFile, sha256Checksum: "0".repeat(64) });
  await assert.rejects(() => checksummed.drive.putVerifiedCopy(photo), errorsWith("drive-verification"));
  await assert.rejects(() => checksummed.drive.verifyCopy(fixture, sha256Checksum), errorsWith("drive-verification"));
  assert.equal(checksummed.counts.uploads, 1);
  assert.equal(checksummed.counts.downloads, 0);
  assert.equal(checksummed.counts.deletes, 0);

  const fallback = fakeDrive();
  assert.equal((await fallback.drive.putVerifiedCopy(photo)).sha256Checksum, sha256Checksum);
  assert.equal((await fallback.drive.verifyCopy(fixture, sha256Checksum)).sha256Checksum, sha256Checksum);
  assert.equal(fallback.counts.downloads, 2);
  const corrupted = fakeDrive({ download: new Uint8Array([1, 2, 3, 9]) });
  await assert.rejects(() => corrupted.drive.putVerifiedCopy(photo), errorsWith("drive-verification"));
  assert.equal(corrupted.counts.downloads, 1);
  assert.equal(corrupted.counts.deletes, 0);
});

test("native Drive Trash is idempotent and keeps verified file identity", async () => {
  const { drive, counts, save } = fakeDrive();
  assert.equal(await drive.trashPhoto(fixture), null);
  save(googleFile);
  const expected = { id: fixture.id, type: fixture.type, size: fixture.size };
  assert.deepEqual(await drive.trashPhoto(fixture), { ...expected, trashed: true });
  assert.deepEqual(await drive.trashPhoto(fixture), { ...expected, trashed: true });
  await assert.rejects(() => drive.readPhoto(fixture), errorsWith("drive-verification"));
  assert.deepEqual(counts.patches, [true]);
  assert.equal(counts.deletes, 0);
});

test("refuses Drive Trash with an unavailable app folder, mismatched identity or missing capability", async () => {
  const unavailable = fakeDrive({ folder: null });
  await assert.rejects(() => unavailable.drive.trashPhoto(fixture), errorsWith("drive-folder-invalid"));

  const { drive, counts, save } = fakeDrive();
  for (const change of [{ id: "different-file" }, { appProperties: {} }, { ownedByMe: false },
    { shared: true }, { parents: ["wrong-folder"] }, { mimeType: "image/png" }, { size: "5" }]) {
    save({ ...googleFile, ...change });
    await assert.rejects(() => drive.trashPhoto(fixture), errorsWith("drive-verification"));
    save({ ...googleFile, ...change, trashed: true });
    await assert.rejects(() => drive.trashPhoto(fixture), errorsWith("drive-verification"));
  }
  save({ ...googleFile, capabilities: { canTrash: false } });
  await assert.rejects(() => drive.trashPhoto(fixture), errorsWith("drive-verification"));
  assert.deepEqual(counts.patches, []);
  assert.equal(counts.deletes, 0);
});

test("checksum-gated Drive Trash preserves changed copies and verifies exact-length fallback bytes", async () => {
  const { drive, counts, save } = fakeDrive();
  save({ ...googleFile, sha256Checksum: "0".repeat(64) });
  await assert.rejects(() => drive.trashPhoto(fixture, { checksum: fourByteChecksum }), errorsWith("drive-verification"));
  assert.deepEqual(counts.patches, []);
  assert.equal(counts.downloads, 0);

  save(googleFile);
  assert.equal((await drive.trashPhoto(fixture, { checksum: fourByteChecksum })).trashed, true);
  assert.equal((await drive.trashPhoto(fixture, { checksum: fourByteChecksum })).trashed, true);
  assert.deepEqual(counts.patches, [true]);
  assert.equal(counts.downloads, 2);

  for (const download of [new Uint8Array([1, 2, 3, 9]), new Uint8Array([1, 2, 3, 4, 5])]) {
    const changed = fakeDrive({ download });
    changed.save(googleFile);
    await assert.rejects(() => changed.drive.trashPhoto(fixture, { checksum: fourByteChecksum }), errorsWith("drive-verification"));
    assert.deepEqual(changed.counts.patches, []);
  }
});

test("rechecks Drive PATCH responses before reporting Trash success", async () => {
  const invalid = fakeDrive({ patchResponse: saved => reply({ ...saved, id: "different-file" }) });
  invalid.save(googleFile);
  await assert.rejects(() => invalid.drive.trashPhoto(fixture), errorsWith("drive-verification"));
  assert.equal((await invalid.drive.trashPhoto(fixture)).trashed, true);
  assert.deepEqual(invalid.counts.patches, [true]);

  const denied = fakeDrive({ patchResponse: () => reply({}, 404) });
  denied.save(googleFile);
  await assert.rejects(() => denied.drive.trashPhoto(fixture), errorsWith("drive-unavailable"));
});
