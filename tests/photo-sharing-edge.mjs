import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { photoSharingHandler } from "../supabase/functions/photo-sharing/handler.ts";
import { createPhotoDisk } from "../supabase/functions/photo-sharing/disk.ts";
import { captureExif, jpegWithExif } from "./helpers/photo-exif.mjs";

const backend = "https://api.rsvp.example.invalid";
const site = "https://site.rsvp.example.invalid";
const alternate = "https://preview.rsvp.example.invalid";
const endpoint = backend + "/functions/v1/photo-sharing";
const serviceKey = "synthetic.service.key";
const capacityUrl = "http://studio-https:8081/rsvp-supabase-capacity.json";
const editToken = "synthetic.edit.token";
const viewToken = "synthetic.view.token";
const inactiveToken = "synthetic.inactive.token";
const invalidToken = "synthetic.invalid.token";
const noSettingsToken = "synthetic.no-settings.token";
const organizer = "4e6efe45-fa80-4baa-a8e0-a8b5b088104a";
const session = "02409846-b3ed-4203-bdfa-9cb003dada17";
const households = {
  ABCDEFGH: "04ec1bd3-90c0-491b-873a-baf6db9b4ffb",
  BCDEFGHJ: "3f82ef3b-e67e-4f1d-baa2-a843951191ac",
};
const oakPhotographers = [
  { id: "c157d629-2275-4766-b49b-8ab935068507", name: "Morgan Oak" },
  { id: "6ac00f55-237d-4a01-b7a5-fb449a4f20e2", name: "Riley Oak" },
];
const pinePhotographers = [{ id: "b552430a-20d3-442b-af90-f2db7f72b9fa", name: "Robin Pine" }];
const householdPhotographers = {
  [households.ABCDEFGH]: oakPhotographers,
  [households.BCDEFGHJ]: pinePhotographers,
};
const driveFolder = { id: "synthetic-folder", name: "Event photo inbox" };
const privateFolder = {
  ...driveFolder, mimeType: "application/vnd.google-apps.folder", appProperties: { rsvpPhotoFolder: "1" },
  ownedByMe: true, shared: false, trashed: false, capabilities: { canAddChildren: true },
};
const driveSession = id => "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=" + id;
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0xff, 0xd9]);
const changedJpeg = jpeg.map((byte, index) => index === 3 ? byte + 1 : byte);
const webp = new TextEncoder().encode("RIFFxxxxWEBPpreview");
const file = { name: "festival.jpg", type: "image/jpeg", size: jpeg.length };
const defaultUploadPreferences = { guestConcurrency: 2, maxBytes: 8 * 1024 * 1024, convertHeic: true, resizeOversized: true };
const albumPreferences = {
  albumsEnabled: true, allowSuggestions: true, allowCaptions: true, allowComments: false, requireCommentApproval: true,
  showPhotographer: false, allowDownloads: false, highlightNew: true,
};
const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
const error = code => ({ error: { code } });

function rig({ disk = false, supabaseMetricsUrl, supabasePublicUrl, supabaseRegion } = {}) {
  let now = 1_800_000_000_000;
  let encrypted = null;
  let nextDriveId = 0;
  const control = { published: true, photosEnabled: true, denyQuota: false, badStorageSignature: false, invalidDriveResult: false,
    submitted: new Set() };
  const preferences = { uploadsOpen: true, guestAlbumVisible: true, maxPerHousehold: 3,
    mode: "supabase", driveFolder: null, manualOrder: [] };
  const rows = new Map();
  const operations = new Map();
  const objects = new Map();
  const diskObjects = new Map();
  const sessions = new Map();
  const originals = new Map();
  const backgroundTasks = [];
  const calls = [];
  const folder = { ...privateFolder };
  const eventData = () => ({ event: { photos_enabled: control.photosEnabled } });
  const canUpload = (householdId, guest = true) => control.photosEnabled && (!guest || (control.published && householdId !== null)) &&
    ((control.submitted.has(householdId) ? preferences.uploadsAfterRsvp : preferences.uploadsBeforeRsvp) ??
      preferences.uploadsOpen);

  async function rpc(name, args) {
    calls.push({ name, args });
    if (name === "guest_gateway_allow_request")
      return { data: !control.denyQuota };
    if (name === "get_invitation_v2")
      return { data: control.published && households[args.p_code]
        ? { eventData: eventData(), household: { id: households[args.p_code] } } : null };
    if (name === "rsvp_photo_bucket_usage")
      return control.usageUnavailable ? error("PGRST202") : { data: { bytes: 134, objects: 3 } };
    assert.equal(name, "rsvp_photo_state");
    const { p_action: action, p_args: params } = args;
    const row = rows.get(params.id);
    let value;
    switch (action) {
      case "settings": {
        if (params.patch) {
          const { uploadPreferences, ...patch } = params.patch;
          if (Object.hasOwn(params.patch, "uploadsOpen")) {
            preferences.uploadsBeforeRsvp = params.patch.uploadsOpen;
            preferences.uploadsAfterRsvp = params.patch.uploadsOpen;
          }
          if (Object.hasOwn(params.patch, "guestAlbumVisible")) {
            preferences.guestAlbumBeforeRsvp = params.patch.guestAlbumVisible;
            preferences.guestAlbumAfterRsvp = params.patch.guestAlbumVisible;
          }
          Object.assign(preferences, patch);
          if (uploadPreferences) {
            preferences.uploadPreferences = { ...defaultUploadPreferences, ...preferences.uploadPreferences, ...uploadPreferences };
          }
        }
        const before = preferences.guestAlbumBeforeRsvp ?? preferences.guestAlbumVisible;
        const after = preferences.guestAlbumAfterRsvp ?? preferences.guestAlbumVisible;
        const uploadsBeforeRsvp = preferences.uploadsBeforeRsvp ?? preferences.uploadsOpen;
        const uploadsAfterRsvp = preferences.uploadsAfterRsvp ?? preferences.uploadsOpen;
        value = { ...preferences, guestAlbumBeforeRsvp: before, guestAlbumAfterRsvp: after,
          guestAlbumVisible: before || after, uploadsBeforeRsvp, uploadsAfterRsvp,
          uploadsOpen: uploadsBeforeRsvp || uploadsAfterRsvp };
        break;
      }
      case "upload_access":
        assert.equal(typeof params.guest, "boolean");
        assert.ok(params.householdId === null || Object.values(households).includes(params.householdId));
        value = canUpload(params.householdId, params.guest);
        break;
      case "album_access":
        assert.equal(typeof params.guest, "boolean");
        assert.ok(params.householdId === null || Object.values(households).includes(params.householdId));
        value = control.photosEnabled && (!params.guest || (control.published && params.householdId !== null))
          && ((control.submitted.has(params.householdId)
            ? preferences.guestAlbumAfterRsvp : preferences.guestAlbumBeforeRsvp) ?? preferences.guestAlbumVisible);
        break;
      case "guest_photographers": {
        assert.equal(typeof params.guest, "boolean");
        const photographers = householdPhotographers[params.householdId] || [];
        value = { photographers, primaryGuestId: photographers[0]?.id ?? null };
        break;
      }
      case "credential":
        if (Object.hasOwn(params, "value")) {
          assert.deepEqual(params.expected, encrypted);
          if (Object.hasOwn(params, "expectedDriveFolder") && params.expectedDriveFolder !== (preferences.driveFolder?.id || null))
            return error("PT409");
          encrypted = params.value;
        }
        value = encrypted;
        break;
      case "drive_disconnect":
        assert.deepEqual(params.expected, encrypted);
        value = ![...rows.values()].some(photo => photo.driveId);
        if (value) {
          encrypted = null;
          Object.assign(preferences, { mode: "supabase", driveFolder: null });
        }
        break;
      case "count":
        value = [...rows.values()].filter(item => item.householdId === params.householdId).length;
        break;
      case "list":
        value = [...rows.values()].filter(item => {
          if (params.householdId && item.householdId !== params.householdId) return false;
          const canIncludeDeleting = !params.householdId && !params.approvedOnly;
          if (params.deletingOnly) return canIncludeDeleting && Boolean(item.trashedAt);
          if (item.trashedAt) return canIncludeDeleting && params.includeDeleting;
          return params.approvedOnly ? item.status === "approved" : params.includeReserved || item.status !== "reserved";
        });
        break;
      case "reserve_named": {
        if ((params.mode === "planned" ? params.storagePlan.providers.includes("drive") : params.mode !== "supabase") &&
            params.driveFolder !== preferences.driveFolder?.id) return error("PT409");
        if (params.householdId && !canUpload(params.householdId)) return error("PT403");
        if (params.householdId && [...rows.values()].filter(item => item.householdId === params.householdId && !item.trashedAt)
          .length >= preferences.maxPerHousehold) return error("PT429");
        assert.equal(params.adminId, params.householdId ? null : organizer);
        assert.equal(Object.hasOwn(params, "name"), false);
        assert.equal(Object.hasOwn(params, "path"), false);
        const householdName = params.householdId ? "Oak family" : "Event name";
        const photographer = householdPhotographers[params.householdId]?.find(guest => guest.id === params.photographerId);
        if (params.photographerId && !photographer) return error("PT403");
        const guestName = params.householdId ? photographer?.name || "Guest" : "Organizer name";
        const name = `${householdName.replaceAll(" ", "-")}_${guestName.replaceAll(" ", "-")}_20270115T080000000000Z.jpg`;
        const path = ["planned", "drive-only"].includes(params.mode) ? null : `${params.id}/${name}`;
        value = { ...params, householdName, guestName, name, path, status: "reserved", uploadedAt: new Date(now).toISOString(),
          displayMetadata: {}, metadataRevision: 0 };
        if (params.mode === "planned")
          value.storageState = { copies: [], staged: [params.storagePlan.primary], autoDone: false, cleanup: null };
        rows.set(params.id, value);
        break;
      }
      case "row":
        value = row && (!row.trashedAt || params.includeDeleting) ? row : null;
        break;
      case "edit_metadata":
        if (!row || row.trashedAt || row.status === "reserved") return error("PT404");
        if (row.metadataRevision !== params.expectedRevision) return error("PT409");
        if (Object.entries(params.metadata).every(([key, value]) => row.displayMetadata[key] === value)) {
          value = row;
          break;
        }
        row.displayMetadata = { ...row.displayMetadata, ...params.metadata };
        row.metadataRevision++;
        value = row;
        break;
      case "guest_edit_details":
        if (!row || row.householdId !== params.householdId || operations.get(params.id) !== params.token)
          return error("PT403");
        if (Object.hasOwn(params, "caption")) row.displayMetadata.comment = params.caption;
        if (Object.hasOwn(params, "albumId")) row.albumIds = params.albumId ? [params.albumId] : [];
        row.metadataRevision++;
        value = { ok: true };
        break;
      case "add_comment":
        if (!row || row.status !== "approved" || !preferences.albumPreferences?.allowComments) return error("PT403");
        (row.comments ||= []).push({ ...params, id: crypto.randomUUID(), status: "pending" });
        value = { ok: true, status: "pending" };
        break;
      case "moderate_comment": {
        const comment = [...rows.values()].flatMap(photo => photo.comments || []).find(note => note.id === params.id);
        if (!comment) return error("PT404");
        comment.status = params.status;
        value = { ok: true };
        break;
      }
      case "save_album":
        preferences.albums = [{ id: crypto.randomUUID(), ...params }];
        value = { ok: true };
        break;
      case "guest_edit_photographer": {
        if (!row || row.householdId !== params.householdId || row.status !== "pending" || row.trashedAt ||
            operations.get(params.id) !== params.token) return error("PT409");
        const photographer = householdPhotographers[params.householdId]?.find(guest => guest.id === params.photographerId);
        if (!photographer) return error("PT403");
        row.displayMetadata = { ...row.displayMetadata, guestName: photographer.name };
        row.metadataRevision++;
        value = row;
        break;
      }
      case "move_photo": {
        const visible = [...rows.values()].filter(photo => photo.status !== "reserved" && !photo.trashedAt);
        const ranked = preferences.manualOrder.filter(id => visible.some(photo => photo.id === id));
        const order = [...ranked, ...visible.map(photo => photo.id).filter(id => !ranked.includes(id))];
        if (!order.includes(params.id) || !order.includes(params.targetId)) return error("PT404");
        const next = order.filter(id => id !== params.id);
        next.splice(next.indexOf(params.targetId) + Number(params.after), 0, params.id);
        preferences.manualOrder = next;
        value = { manualOrder: next };
        break;
      }
      case "lock":
        if (!row || operations.has(params.id)) return error("PT409");
        operations.set(params.id, params.token);
        value = row;
        break;
      case "unlock":
        if (operations.get(params.id) === params.token) operations.delete(params.id);
        value = null;
        break;
      case "thumbnail_ready":
      case "move_ref":
      case "move_commit":
      case "move_clean":
      case "move_supabase_stage":
      case "move_supabase_commit":
      case "move_drive_clean":
      case "delete_mark":
      case "delete_drive_done":
      case "delete_finalize":
      case "sync_finish":
      case "storage_update":
      case "storage_adopt":
        if (!row) return error("PT409");
        assert.equal(operations.get(params.id), params.token);
        if (row.trashedAt && !action.startsWith("delete_")) return error("PT409");
        if (action === "thumbnail_ready") {
          row.thumbnailSize = params.size;
          if (Number.isInteger(params.width) && Number.isInteger(params.height))
            Object.assign(row, { width: params.width, height: params.height });
          if (Object.hasOwn(params, "takenAt")) {
            row.captureChecked = true;
            row.takenAt = params.takenAt ?? row.takenAt;
          }
        }
        if (action === "move_ref") Object.assign(row, { driveId: params.driveId, driveFolder: params.driveFolder });
        if (action === "storage_update") {
          assert.equal(row.mode, "planned");
          Object.assign(row, { storageState: structuredClone(params.storageState) });
          if (Object.hasOwn(params, "driveId")) row.driveId = params.driveId;
          if (Object.hasOwn(params, "driveFolder")) row.driveFolder = params.driveFolder;
        }
        if (action === "storage_adopt") {
          assert.notEqual(row.mode, "planned");
          assert.notEqual(row.status, "reserved");
          const copies = row.path ? ["supabase"] : [];
          if (row.driveId && (row.mode === "drive-only" || row.status !== "pending")) copies.push("drive");
          Object.assign(row, { mode: "planned", storagePlan: null,
            storageState: { copies, staged: [], autoDone: true, cleanup: null } });
        }
        if (action === "move_commit") Object.assign(row, { mode: "drive-only", retiredPath: row.path, path: null, moveChecksum: params.checksum });
        if (action === "move_clean") Object.assign(row, { retiredPath: null, moveChecksum: null });
        if (action === "move_supabase_stage" || action === "move_supabase_commit") {
          assert.equal(params.driveId, row.driveId);
          assert.equal(params.driveFolder, row.driveFolder);
          assert.equal(row.retiredPath || null, null);
          if (action === "move_supabase_stage") {
            assert.equal(row.mode, "drive-only");
            assert.ok(params.path.startsWith(row.id + "/"));
            row.stagedSupabasePath = params.path;
          } else {
            assert.equal(params.path, row.path || row.stagedSupabasePath);
            assert.match(params.checksum, /^[a-f0-9]{64}$/);
            Object.assign(row, { mode: "supabase", path: params.path, stagedSupabasePath: null, driveCleanupChecksum: params.checksum });
          }
        }
        if (action === "move_drive_clean") {
          assert.ok(row.driveCleanupChecksum);
          Object.assign(row, { driveId: null, driveFolder: null, driveCleanupChecksum: null });
        }
        if (action === "delete_mark") {
          if (row.status === "reserved") return error("PT409");
          if (params.householdId && (row.householdId !== params.householdId || row.status !== "pending")) return error("PT409");
          if (!row.trashedAt) Object.assign(row, {
            trashedAt: new Date(now).toISOString(), trashDrivePending: Boolean(row.driveId),
          });
        }
        if (action === "delete_drive_done") {
          if (!row.trashedAt) return error("PT409");
          if (control.rejectDeleteDriveDone) return error("503");
          row.trashDrivePending = false;
        }
        if (action === "delete_finalize") {
          if (!row.trashedAt || row.trashDrivePending) return error("PT409");
          if (control.rejectDeleteFinalize) return error("503");
          rows.delete(params.id);
        }
        if (action === "sync_finish") row.status = "pending";
        value = row;
        break;
      case "finish":
        if (row.mode === "planned") assert.equal(operations.get(params.id), params.token);
        if (row.status === "reserved") {
          if (row.householdId && params.guest !== false && !canUpload(row.householdId)) return error("PT403");
          row.status = "pending";
          row.uploadedAt = new Date(now).toISOString();
        }
        value = row;
        break;
      case "drive_ref":
        assert.equal(row.mode, "drive-copy");
        if (!row.driveId) Object.assign(row, { driveId: params.driveId, driveFolder: params.driveFolder });
        value = row;
        break;
      case "approve":
        if (row.mode === "planned") assert.equal(operations.get(params.id), params.token);
        row.status = "approved";
        value = row;
        break;
      case "hide":
      case "unhide":
        if (!row) return { data: null };
        if (row.trashedAt) return error("PT409");
        if (!["approved", "hidden"].includes(row.status)) return error("PT409");
        row.status = action === "hide" ? "hidden" : "approved";
        value = row;
        break;
      default:
        throw Error("Unexpected photo transition " + action);
    }
    return { data: structuredClone(value) };
  }

  function viewer(token) {
    const level = { [editToken]: "edit", [viewToken]: "view", [inactiveToken]: "edit", [noSettingsToken]: "none" }[token];
    return { rpc: async (name, args) => {
      calls.push(args ? { name, args } : { name });
      if (name === "admin_guest_preview") {
        if (!level || token === inactiveToken || control.denyPreview) return error("PT403");
        if (args.p_sample && args.p_household_id === null)
          return { data: { eventData: eventData(), invitation: { household: { rsvp_state: "open" } } } };
        if (!args.p_sample && Object.values(households).includes(args.p_household_id))
          return { data: { eventData: eventData(), invitation: { household: { id: args.p_household_id } } } };
        return { data: { invitation: null } };
      }
      assert.equal(name, "admin_get_access");
      return level ? { data: {
        state: token === inactiveToken ? "inactive" : "active",
        user_id: organizer, session_id: session, permissions: { sections: { settings: level } },
      } } : error("PT401");
    } };
  }

  const service = { rpc, from: table => {
    assert.equal(table, "event_settings");
    return { select: field => {
      assert.equal(field, "is_published");
      return { eq: (column, value) => {
        assert.equal(column, "id");
        assert.equal(value, 1);
        return { maybeSingle: async () => ({ data: { is_published: control.published } }) };
      } };
    } };
  }, storage: { from: name => {
    assert.equal(name, "rsvp-photos");
    return {
      createSignedUploadUrl: async (path, options) => {
        assert.deepEqual(options, { upsert: false });
        calls.push({ name: "signedUpload", path });
        return { data: { token: "synthetic-upload-token" } };
      },
      remove: async paths => {
        calls.push({ name: "storageRemove", paths });
        if (control.rejectRemoval) return error("503");
        paths.forEach(path => objects.delete(path));
        return { data: true };
      },
      upload: async (path, bytes, options) => {
        const thumbnail = path.endsWith("/thumbnail/preview.webp");
        const bandwidth = path.startsWith("bandwidth/");
        assert.equal(options.contentType, thumbnail ? "image/webp" : bandwidth ? "image/png" : file.type);
        if (thumbnail) assert.equal(options.upsert, true);
        if (!options.upsert && objects.has(path)) return error("409");
        calls.push({ name: "storageWrite", path, thumbnail });
        if (!thumbnail && control.corruptStorageWrite) bytes = changedJpeg;
        objects.set(path, bytes);
        if (bandwidth && control.afterBandwidthWrite) await control.afterBandwidthWrite();
        if (bandwidth && control.rejectBandwidthWrite) return error("503");
        return { data: { path } };
      },
    };
  } } };

  function createClient(url, key, options) {
    assert.equal(url, backend);
    assert.equal(key, serviceKey);
    if (!options.global.headers) return service;
    return viewer(options.global.headers.Authorization.slice("Bearer ".length));
  }

  function uploadedDriveFile(metadata, data) {
    const result = { ...metadata, ownedByMe: true, shared: false, trashed: false, size: String(data.byteLength),
      capabilities: { canTrash: true } };
    originals.set(result.id, { result, data });
    return result;
  }

  async function fetcher(target, options) {
    const destination = new URL(target);
    if (destination.href === capacityUrl)
      return control.capacityUnavailable ? reply({}, 503) : reply({ availableBytes: 90361352192,
        measuredAt: new Date(now - (control.capacityAge || 0)).toISOString() });
    if (destination.origin === backend) {
      assert.equal(options.headers.Authorization, "Bearer " + serviceKey);
      assert.equal(options.headers.apikey, serviceKey);
      const path = destination.pathname.match(/^\/storage\/v1\/object\/authenticated\/rsvp-photos\/(.+)$/)?.[1];
      assert.ok(path);
      const image = objects.get(path);
      calls.push({ name: "storageRead", path });
      if (!image) return new Response(null, { status: 404 });
      const responseBytes = control.badStorageSignature ? new Uint8Array(image.byteLength) : image;
      return new Response(responseBytes, { headers: { "Content-Length": String(image.byteLength) } });
    }
    if (destination.href === "https://oauth2.googleapis.com/device/code") {
      assert.ok(options.body.get("client_id"));
      return reply({ device_code: "synthetic-device", user_code: "ABCD-1234",
        verification_url: "https://www.google.com/device", expires_in: 60, interval: 5 });
    }
    if (destination.href === "https://oauth2.googleapis.com/token") {
      assert.ok(options.body.get("client_secret"));
      const refreshing = options.body.get("grant_type") === "refresh_token";
      const token = refreshing ? options.body.get("refresh_token") :
        (control.reconnectFlow ? "replacement-drive-refresh" : "synthetic-drive-refresh");
      if (refreshing && token === "synthetic-drive-refresh" && control.refreshError)
        return reply({ error: control.refreshError }, control.refreshStatus || 400);
      return reply({ access_token: token === "replacement-drive-refresh" ? "replacement-drive-access" : "synthetic-drive-access",
        expires_in: 3600, token_type: "Bearer", scope: "https://www.googleapis.com/auth/drive.file", refresh_token: token });
    }
    assert.equal(destination.origin, "https://www.googleapis.com");
    if (destination.pathname === "/drive/v3/about") {
      assert.deepEqual([...destination.searchParams], [["fields", "storageQuota(limit,usage)"]]);
      calls.push({ name: "driveStorageQuota" });
      return control.quotaUnavailable ? reply({}, 503) : reply({ storageQuota: control.driveStorageQuota });
    }
    if (options.method === "POST" && destination.pathname === "/upload/drive/v3/files") {
      const metadata = JSON.parse(options.body);
      sessions.set(metadata.id, metadata);
      return new Response(null, { headers: { Location: driveSession(metadata.id) } });
    }
    if (options.method === "PUT" && destination.pathname === "/upload/drive/v3/files") {
      const id = destination.searchParams.get("upload_id");
      assert.ok(sessions.has(id));
      const data = new Uint8Array(await new Response(options.body).arrayBuffer());
      calls.push({ name: "driveWrite", id });
      return reply(uploadedDriveFile(sessions.get(id), data));
    }
    if (destination.pathname.endsWith("/generateIds")) return reply({ ids: ["photo-drive-" + ++nextDriveId] });
    if (destination.pathname.endsWith("/" + folder.id)) return control.folderUnavailable ? reply({}, 404) : reply(folder);
    if (destination.pathname === "/drive/v3/files" && destination.searchParams.get("q")?.includes("rsvpPhotoFolder")) {
      assert.equal(options.headers.Authorization, "Bearer replacement-drive-access");
      if (control.changeFolderDuringReconnect) preferences.driveFolder = null;
      return reply({ files: control.replacementFolders || [folder] });
    }
    if (destination.pathname === "/drive/v3/files")
      return reply({ files: [...originals.values()].map(item => item.result).filter(file => !file.trashed) });
    const id = destination.pathname.split("/").at(-1);
    const existing = originals.get(id);
    if (!existing) return reply({}, 404);
    if (options.method === "DELETE") {
      calls.push({ name: "driveDelete", id });
      originals.delete(id);
      return new Response(null, { status: 204 });
    }
    if (options.method === "PATCH") {
      const patch = JSON.parse(options.body);
      assert.equal(typeof patch.trashed, "boolean");
      assert.deepEqual(Object.keys(patch), ["trashed"]);
      calls.push({ name: "drivePatch", id, trashed: patch.trashed });
      if (control.rejectDrivePatch) return reply({}, 503);
      Object.assign(existing.result, patch);
      return reply(existing.result);
    }
    if (destination.searchParams.get("alt") === "media")
      return new Response(existing.data, { headers: { "Content-Length": existing.result.size } });
    return reply(control.invalidDriveResult ? { ...existing.result, shared: true } : existing.result);
  }

  const handler = photoSharingHandler({
    createClient, url: backend, serviceKey, origin: site, additionalOrigins: alternate,
    keyMaterial: "synthetic-separate-key", fetcher, clock: () => now,
    supabaseMetricsUrl, supabasePublicUrl, supabaseRegion,
    directDisk: disk ? {
      label: "Private test folder",
      available: async () => !control.diskUnavailable,
      status: async check => {
        calls.push({ name: "diskStatus", check });
        return {
          configured: true, writable: !control.diskUnavailable, label: "Private test folder", host: "Mac mini",
          folder: "/fixture/photos", availableBytes: 2147483648, checkedAt: new Date(now).toISOString(),
        };
      },
      read: async (path, size) => {
        const bytes = diskObjects.get(path);
        if (!bytes || bytes.byteLength !== size) throw Error("Synthetic disk file missing");
        return new Response(bytes).body;
      },
      write: async (path, bytes) => {
        const isThumbnail = path.endsWith("/thumbnail/preview.webp");
        calls.push({ name: "diskWrite", path });
        diskObjects.set(path, !isThumbnail && control.corruptDiskWrite ? changedJpeg : bytes);
      },
      remove: async path => {
        if (control.rejectDiskRemoval) throw Error("Synthetic disk remove failed");
        diskObjects.delete(path);
      },
    } : null,
    makeThumbnail: async stream => {
      assert.deepEqual(new Uint8Array(await new Response(stream).arrayBuffer()), jpeg);
      await control.beforeThumbnail?.();
      if (control.thumbnailUnavailable) throw Error("Synthetic resize limit");
      return { bytes: webp, takenAt: null };
    },
    waitUntil: task => backgroundTasks.push(task),
  });
  function post(body, { token, origin = site } = {}) {
    return handler(new Request(endpoint, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body),
    }));
  }
  function get(path) { return handler(new Request(new URL(path, backend))); }
  function put(path, bytes, { origin = site, type = file.type } = {}) {
    return handler(new Request(new URL(path, backend), {
      method: "PUT", headers: { Origin: origin, "Content-Type": type }, body: bytes,
    }));
  }
  function bandwidth(provider, {
    token = editToken, origin = site, body = new Uint8Array(262144), type = "application/octet-stream", signal,
  } = {}) {
    return handler(new Request(endpoint + "?bandwidth=" + provider, {
      method: "POST", headers: { Origin: origin, "Content-Type": type,
        ...(token ? { Authorization: "Bearer " + token } : {}) }, body, signal,
    }));
  }
  async function settleThumbnails() {
    await Promise.all(backgroundTasks.splice(0));
  }
  async function ok(body, options) {
    const result = await post(body, options);
    assert.equal(result.status, 200, await result.clone().text());
    await settleThumbnails();
    return result.json();
  }
  return { post, ok, get, put, bandwidth, settleThumbnails, control, calls, rows, objects, diskObjects, sessions, originals,
    advance: ms => { now += ms; }, prefs: preferences, stored: () => encrypted, uploadedDriveFile };
}

test("requires exact frontend origins, a published invitation and live administrator permissions", async () => {
  const setup = rig();
  const payload = { action: "state", code: "ABCDEFGH" };
  assert.equal((await setup.post(payload, { origin: "https://wrong.example.invalid" })).status, 403);
  assert.equal(setup.calls.length, 0);
  const allowed = await setup.post(payload, { origin: alternate });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), alternate);
  assert.equal((await setup.post({ action: "settings", code: "ABCDEFGH", settings: { uploadsOpen: true } },
    { token: editToken })).status, 403);
  for (const token of [undefined, viewToken, inactiveToken, invalidToken, serviceKey]) {
    assert.equal((await setup.post({ action: "settings", settings: { uploadsOpen: true } }, { token })).status, 403);
  }
  assert.equal((await setup.post({ action: "state" }, { token: viewToken })).status, 200);
  setup.control.published = false;
  assert.equal((await setup.post(payload)).status, 403);
  setup.control.published = true;
  setup.control.denyQuota = true;
  assert.equal((await setup.post(payload)).status, 429);
});

test("upload preferences expose safe defaults, allow organizer-only partial updates and enforce the file cap", async () => {
  const setup = rig();
  const guest = { code: "ABCDEFGH" };
  const admin = { token: editToken };
  const uploadState = (await setup.ok({ action: "state", ...guest })).settings;
  assert.deepEqual(uploadState.uploadPreferences, defaultUploadPreferences);
  assert.equal(Object.hasOwn(uploadState, "driveFolder"), false);
  const save = (uploadPreferences, options = admin) => setup.post({
    action: "settings", settings: { uploadPreferences },
  }, options);
  for (const invalid of [null, {}, [], { guestConcurrency: 4 }, { guestConcurrency: "2" }, { maxBytes: 2097153 },
    { convertHeic: null }, { resizeOversized: "true" }, { guestConcurrency: 2, driveCredential: "unexpected" }]) {
    assert.equal((await save(invalid)).status, 400);
  }
  const changed = { maxBytes: 2 * 1024 * 1024, guestConcurrency: 1 };
  assert.equal((await save(changed, { token: viewToken })).status, 403);
  assert.equal((await setup.post({ action: "settings", ...guest, settings: { uploadPreferences: changed } })).status, 403);
  const firstSave = await save(changed);
  assert.equal(firstSave.status, 200);
  assert.deepEqual((await firstSave.json()).settings.uploadPreferences, { ...defaultUploadPreferences, ...changed });
  const secondSave = await save({ convertHeic: false });
  assert.equal(secondSave.status, 200);
  const expected = { ...defaultUploadPreferences, ...changed, convertHeic: false };
  assert.deepEqual((await secondSave.json()).settings.uploadPreferences, expected);
  assert.deepEqual((await setup.ok({ action: "state", ...guest })).settings.uploadPreferences, expected);
  assert.deepEqual((await setup.ok({ action: "state" }, admin)).settings.uploadPreferences, expected);
  for (const [scope, options] of [[guest], [{}, admin]]) {
    const rejected = await setup.post({ action: "reserve", ...scope, ...file, size: expected.maxBytes + 1 }, options);
    assert.equal(rejected.status, 413);
    assert.deepEqual(await rejected.json(), { error: "photo_too_large" });
  }
  assert.equal(setup.rows.size, 0, "oversized files do not open a reservation or consume a slot");
  await setup.ok({ action: "reserve", ...guest, ...file, size: expected.maxBytes });
  assert.equal(setup.rows.size, 1, "the exact configured cap is accepted");
});

test("guest throttling advertises when to retry without treating the household photo limit as temporary", async () => {
  const setup = rig();
  const guest = { code: "ABCDEFGH" };
  setup.prefs.maxPerHousehold = 1;
  await setup.ok({ action: "reserve", ...guest, ...file });
  const overLimit = await setup.post({ action: "reserve", ...guest, ...file });
  assert.equal(overLimit.status, 429);
  assert.equal(overLimit.headers.get("Retry-After"), null);
  assert.deepEqual(await overLimit.json(), { error: "limit_reached" });

  setup.advance(58_100);
  setup.control.denyQuota = true;
  const limited = await setup.post({ action: "finish", ...guest, id: organizer }, { origin: alternate });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Access-Control-Allow-Origin"), alternate);
  assert.equal(limited.headers.get("Access-Control-Expose-Headers"), "Retry-After");
  assert.equal(limited.headers.get("Retry-After"), "2");
  assert.deepEqual(await limited.json(), { error: "rate_limited" });
  assert.equal(setup.calls.some(call => call.args?.p_action === "finish"), false);
});

test("provider usage is scoped to active administrators with Settings access", async () => {
  const setup = rig({ disk: true, supabaseMetricsUrl: capacityUrl });
  const supabase = { action: "provider-status", provider: "supabase" };
  for (const identity of [{}, { token: noSettingsToken }, { token: inactiveToken }])
    assert.equal((await setup.post(supabase, identity)).status, 403);
  assert.equal((await setup.post({ ...supabase, code: "ABCDEFGH" })).status, 403);
  assert.equal(setup.calls.some(call => call.name === "rsvp_photo_bucket_usage"), false);
  const viewer = { token: viewToken };
  assert.deepEqual(await setup.ok(supabase, viewer), {
    deployment: "self-hosted", usage: { bytes: 134, objects: 3 }, availableBytes: 90361352192,
  });
  setup.control.capacityAge = 600001;
  assert.deepEqual(await setup.ok(supabase, viewer), {
    deployment: "self-hosted", usage: { bytes: 134, objects: 3 }, availableBytes: null,
  });
  assert.equal((await setup.post({ ...supabase, check: true }, viewer)).status, 400);
  assert.equal((await setup.post({ action: "provider-status", provider: "disk", check: "true" }, viewer)).status, 400);
  const disk = await setup.ok({ action: "provider-status", provider: "disk", check: true }, viewer);
  assert.equal(disk.writable, true);
  assert.equal(disk.host, "Mac mini");
  assert.equal(disk.folder, "/fixture/photos");
  assert.equal(disk.availableBytes, 2147483648);
  assert.deepEqual(setup.calls.at(-1), { name: "diskStatus", check: true });
  setup.control.diskUnavailable = true;
  assert.equal((await setup.ok({ action: "provider-status", provider: "disk" }, viewer)).writable, false);

  const hosted = rig({ supabasePublicUrl: "https://project.example.supabase.co" });
  assert.deepEqual(await hosted.ok(supabase, viewer), {
    deployment: "cloud", usage: { bytes: 134, objects: 3 }, availableBytes: null,
  });
  hosted.control.usageUnavailable = true;
  assert.deepEqual(await hosted.ok(supabase, viewer), { deployment: "cloud", usage: null, availableBytes: null });
  assert.equal((await hosted.ok({ action: "provider-status", provider: "disk" }, viewer)).configured, false);
  const customDomain = rig({ supabaseRegion: "us-east-1", supabasePublicUrl: backend });
  assert.equal((await customDomain.ok(supabase, viewer)).deployment, "cloud");
});

test("the bounded bandwidth probe requires Settings edit and cleans independent synthetic files", async () => {
  const setup = rig({ disk: true });
  for (const token of [null, viewToken, inactiveToken, serviceKey])
    assert.equal((await setup.bandwidth("supabase", { token })).status, 403);
  assert.equal((await setup.bandwidth("supabase", { origin: "https://foreign.example.invalid" })).status, 403);
  assert.equal((await setup.bandwidth("supabase&bandwidth=disk")).status, 400);
  assert.equal((await setup.bandwidth("disk")).status, 409);
  for (const body of [new Uint8Array(262143), new Uint8Array(262145), new Uint8Array(262144).fill(1)])
    assert.equal((await setup.bandwidth("supabase", { body })).status, 400);
  assert.equal((await setup.bandwidth("supabase", { type: "image/png" })).status, 400);
  assert.equal(setup.calls.some(call => call.name === "storageWrite"), false);

  const saved = Promise.withResolvers();
  const release = Promise.withResolvers();
  setup.control.afterBandwidthWrite = async () => {
    if (setup.objects.size === 3) saved.resolve();
    await release.promise;
  };
  const controller = new AbortController();
  const responses = [setup.bandwidth("supabase", { signal: controller.signal }),
    setup.bandwidth("supabase"), setup.bandwidth("supabase")];
  await saved.promise;
  for (const bytes of setup.objects.values()) {
    assert.equal(bytes.byteLength, 262144);
    assert.equal(Buffer.from(bytes.subarray(0, 8)).toString("hex"), "89504e470d0a1a0a");
  }
  controller.abort();
  const cleanup = setup.settleThumbnails();
  release.resolve();
  for (const response of await Promise.all(responses))
    assert.deepEqual(await response.json(), { ok: true, bytes: 262144 });
  await cleanup;
  assert.equal(setup.rows.size, 0);
  assert.equal(setup.objects.size, 0);

  setup.control.rejectBandwidthWrite = true;
  assert.equal((await setup.bandwidth("supabase")).status, 503);
  assert.equal(setup.objects.size, 0, "ambiguous provider writes still get cleaned");
  setup.control.rejectBandwidthWrite = false;
  setup.control.rejectRemoval = true;
  const failedCleanup = await setup.bandwidth("supabase");
  assert.equal(failedCleanup.status, 503);
  assert.deepEqual(await failedCleanup.json(), { error: "bandwidth_cleanup_failed" });
  const [latestCleanup, retryCleanup] = setup.calls.filter(call => call.name === "storageRemove").slice(-2);
  assert.deepEqual(latestCleanup.paths, retryCleanup.paths);
});

test("the bandwidth probe uses the enabled Direct Disk and Drive destinations and removes the marked Drive sample", async () => {
  const setup = rig({ disk: true });
  await linkDrive(setup);
  await setup.ok({ action: "settings", settings: {
    storagePlan: { providers: ["disk", "drive"], primary: "disk", approach: "keep", targets: [] },
  } }, { token: editToken });
  assert.equal((await setup.bandwidth("supabase")).status, 409);
  for (const provider of ["disk", "drive"]) {
    const response = await setup.bandwidth(provider);
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await response.json(), { ok: true, bytes: 262144 });
  }
  const diskWrite = setup.calls.find(call => call.name === "diskWrite");
  assert.match(diskWrite.path, /^probe\/[0-9a-f-]+$/);
  const [driveSample] = setup.sessions.values();
  assert.match(driveSample.name, /^RSVP bandwidth test .*\.png$/);
  assert.deepEqual(driveSample.parents, [driveFolder.id]);
  assert.ok(driveSample.appProperties.rsvpBandwidthProbeId);
  assert.equal(Object.hasOwn(driveSample.appProperties, "rsvpPhotoId"), false);
  assert.equal(setup.calls.filter(call => call.name === "driveDelete").length, 1);
  assert.equal(setup.calls.some(call => call.name === "drivePatch"), false);
  assert.equal(setup.diskObjects.size, 0);
  assert.equal(setup.originals.size, 0);
  assert.equal(setup.rows.size, 0);

  setup.control.invalidDriveResult = true;
  const changed = await setup.bandwidth("drive");
  assert.deepEqual(await changed.json(), { error: "bandwidth_cleanup_failed" });
  assert.equal(setup.calls.filter(call => call.name === "driveDelete").length, 1,
    "permanent deletion requires a private file and the exact probe marker");
});

test("Direct Disk checks verify the write, read, and deletion and refresh on demand", async () => {
  let now = 1_800_000_000_000, mismatch = false, failDelete = false, stale = false;
  const calls = [], probes = new Map();
  const disk = createPhotoDisk({
    url: "http://100.100.100.1:8786/rsvp-photo-disk/",
    token: "just-a-synthetic-token-long-enough",
    label: "Private test folder", host: "Mac mini", folder: "/fixture/photos", clock: () => now,
    fetcher: async (url, options) => {
      assert.equal(options.redirect, "error");
      assert.equal(typeof options.headers.Authorization, "string");
      if (url.pathname.endsWith("/capacity.json"))
        return reply({ availableBytes: 0, measuredAt: new Date(now - (stale ? 600001 : 0)).toISOString() });
      assert.match(url.pathname, /^\/rsvp-photo-disk\/probe\/[a-f0-9-]+$/);
      calls.push(options.method);
      if (options.method === "PUT") {
        probes.set(url.pathname, options.body);
        return new Response(null, { status: 201 });
      }
      if (options.method === "GET") return new Response(mismatch ? "FAIL" : probes.get(url.pathname));
      if (failDelete) return new Response(null, { status: 403 });
      probes.delete(url.pathname);
      return new Response(null, { status: 204 });
    },
  });
  assert.deepEqual(await disk.status(), {
    configured: true, writable: true, label: "Private test folder", host: "Mac mini",
    folder: "/fixture/photos", availableBytes: 0, checkedAt: new Date(now).toISOString(),
  });
  assert.deepEqual(calls, ["PUT", "GET", "DELETE"]);
  now += 1000;
  assert.equal((await disk.status()).checkedAt, new Date(now - 1000).toISOString());
  assert.equal(calls.length, 3, "passive status uses the cached probe");
  mismatch = true;
  stale = true;
  const failed = await disk.status(true);
  assert.equal(failed.checkedAt, new Date(now).toISOString());
  assert.equal(failed.writable, false);
  assert.equal(failed.availableBytes, null);
  assert.deepEqual(calls.slice(3), ["PUT", "GET", "DELETE"]);
  assert.equal(probes.size, 0, "a failed read still cleans up its probe");
  mismatch = false;
  failDelete = true;
  assert.equal((await disk.status(true)).writable, false, "a failed deletion cannot pass a full check");
});

test("guest receipts bind photographer edits and pending deletes to the same photo and invitation", async () => {
  const setup = rig();
  const guest = { code: "ABCDEFGH" };
  const other = { code: "BCDEFGHJ" };
  const admin = { token: editToken };
  const [primary, second] = oakPhotographers;
  const [outsider] = pinePhotographers;
  const roster = await setup.ok({ action: "state", ...guest });
  assert.deepEqual(roster.photographers, oakPhotographers);
  assert.equal(roster.primaryGuestId, primary.id);
  assert.deepEqual((await setup.ok({ action: "state", ...other })).photographers, pinePhotographers);
  assert.equal((await setup.post({ action: "reserve", ...guest, ...file, photographerId: outsider.id })).status, 403);
  assert.equal((await setup.post({ action: "reserve", ...file, photographerId: primary.id }, admin)).status, 400);

  const upload = await setup.ok({ action: "reserve", ...guest, ...file, photographerId: primary.id, guestName: outsider.name });
  const another = await setup.ok({ action: "reserve", ...guest, ...file, photographerId: second.id });
  const proof = { id: upload.id, receiptToken: upload.receiptToken };
  const edit = { action: "guest-edit-photographer", ...guest, ...proof, photographerId: second.id };
  const remove = { action: "guest-delete", ...guest, ...proof, permanent: true };

  assert.equal(setup.rows.get(upload.id).guestName, primary.name);
  assert.equal((await setup.post(edit)).status, 409, "a reservation is not yet editable");
  assert.equal((await setup.post(remove)).status, 409, "a reservation is not eligible for guest deletion");
  for (const photo of [upload, another]) {
    setup.objects.set(photo.path, jpeg);
    await setup.ok({ action: "finish", ...guest, id: photo.id });
  }

  for (const request of [
    { ...edit, ...other }, { ...edit, id: another.id }, { ...edit, receiptToken: null },
    { ...edit, receiptToken: upload.receiptToken.replace(/\.[A-Za-z0-9+/]/, match => match === ".A" ? ".B" : ".A") },
    { ...edit, photographerId: outsider.id }, { ...remove, id: another.id },
  ]) assert.equal((await setup.post(request)).status, 403);
  const { code, ...editWithoutInvitation } = edit;
  assert.equal((await setup.post(editWithoutInvitation, admin)).status, 403);
  assert.equal((await setup.post({ ...edit, name: "Spoofed guest" })).status, 400);
  assert.equal((await setup.post({ ...remove, permanent: false })).status, 400);
  setup.control.published = false;
  assert.equal((await setup.post(edit)).status, 403);
  assert.equal((await setup.post(remove)).status, 403);
  setup.control.published = true;
  assert.deepEqual(await setup.ok(edit), { ok: true });
  const review = await setup.ok({ action: "state" }, admin);
  const edited = review.photos.find(photo => photo.id === upload.id);
  assert.equal(edited.guestName, second.name);
  assert.equal(edited.metadataRevision, 1);
  assert.equal(edited.name, upload.path.split("/")[1]);
  assert.deepEqual(setup.objects.get(upload.path), jpeg);
  assert.deepEqual((await setup.ok({ action: "state", ...guest })).photos, []);

  await setup.ok({ action: "approve", id: another.id }, admin);
  for (const action of [edit, remove]) {
    const response = await setup.post({ ...action, id: another.id, receiptToken: another.receiptToken });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "photo_not_pending" });
  }

  setup.control.rejectRemoval = true;
  assert.deepEqual(await setup.ok(remove), { ok: true, pendingCleanup: true });
  const duringCleanup = await setup.ok({ action: "state", ...guest });
  assert.equal(duringCleanup.remaining, 2);
  assert.deepEqual(duringCleanup.photos.map(photo => photo.id), [another.id]);
  assert.equal((await setup.post(edit)).status, 404);
  setup.control.rejectRemoval = false;
  assert.deepEqual(await setup.ok(remove), { ok: true });
  assert.deepEqual(await setup.ok(remove), { ok: true }, "a finished deletion can be acknowledged again");
  assert.equal(setup.rows.has(upload.id), false);
  assert.equal(setup.objects.has(upload.path), false);
  assert.equal(setup.objects.has(`${upload.id}/thumbnail/preview.webp`), false);
  assert.equal(setup.rows.has(another.id), true);

  setup.advance(60 * 60 * 1000);
  assert.equal((await setup.post(remove)).status, 403, "an expired receipt is rejected even for an absent photo");
});

test("organizer comments become captions while private originals and household labels stay protected", async () => {
  const setup = rig();
  const guest = { code: "ABCDEFGH" };
  const admin = { token: editToken };
  const upload = await setup.ok({ action: "reserve", ...guest, ...file });
  setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", ...guest, id: upload.id });
  const metadata = {
    householdName: "Oak and Alder", guestName: "Morgan Oak", takenAt: "2026-12-11T23:45:02",
    comment: "A sunny day",
  };
  const edit = { action: "edit-metadata", id: upload.id, expectedRevision: 0, metadata };
  for (const token of [undefined, viewToken, inactiveToken, invalidToken, noSettingsToken, serviceKey])
    assert.equal((await setup.post(edit, { token })).status, 403);
  assert.equal((await setup.post({ ...edit, ...guest }, admin)).status, 403);
  for (const invalid of [{}, { path: "different-place.jpg" }, { householdName: true }, { comment: "x".repeat(1001) }])
    assert.equal((await setup.post({ ...edit, metadata: invalid }, admin)).status, 400);

  await setup.ok(edit, admin);
  assert.equal((await setup.post({ ...edit, metadata: { comment: "Outdated edit" } }, admin)).status, 409);
  assert.deepEqual((await setup.ok({ action: "state", ...guest })).photos, []);
  const view = { token: viewToken };
  const [edited] = (await setup.ok({ action: "state" }, view)).photos;
  for (const [name, value] of Object.entries(metadata)) assert.equal(edited[name], value);
  assert.equal(edited.metadataRevision, 1);
  assert.equal(edited.householdId, households.ABCDEFGH);
  assert.equal(edited.name, upload.path.split("/")[1]);
  assert.equal(setup.rows.get(upload.id).path, upload.path);
  assert.equal(setup.rows.get(upload.id).householdName, "Oak family");
  assert.deepEqual(setup.objects.get(upload.path), jpeg);

  await setup.ok({ action: "approve", id: upload.id }, admin);
  const [shared] = (await setup.ok({ action: "state", ...guest })).photos;
  const [preview] = (await setup.ok({ action: "preview-state", householdId: null }, view)).photos;
  for (const photo of [shared, preview]) {
    assert.deepEqual(photo.attribution, { takenAt: metadata.takenAt });
    assert.equal(photo.comment, metadata.comment);
    assert.equal(photo.name, `photo-${upload.id.slice(0, 8)}.jpg`);
    for (const key of ["displayMetadata", "metadataRevision", "householdId", "path"])
      assert.equal(Object.hasOwn(photo, key), false, key);
  }
  const cleared = await setup.ok({ action: "edit-metadata", id: upload.id, expectedRevision: 1,
    metadata: { householdName: null, takenAt: null, comment: "" } }, admin);
  assert.equal(cleared.photo.householdName, null);
  assert.equal(cleared.photo.takenAt, null);
  assert.equal(cleared.photo.comment, "");
  const [sharedCleared] = (await setup.ok({ action: "state", ...guest })).photos;
  assert.deepEqual(sharedCleared.attribution, {});
  assert.equal(sharedCleared.name, shared.name, "clearing a label keeps the guest filename masked");
});

test("album writes, receipt edits, caption review, comments and download links are independently scoped", async () => {
  const setup = rig(), guest = { code: "ABCDEFGH" }, admin = { token: editToken };
  const state = async () => setup.ok({ action: "state", ...guest });
  const setPrefs = patch => setup.ok({ action: "settings", settings: { albumPreferences: { ...albumPreferences, ...patch } } }, admin);
  const album = { action: "save-album", title: "Dinner", description: "The toasts", coverId: null, photoIds: [] };
  assert.equal((await setup.post({ ...album, ...guest }, admin)).status, 403);
  assert.equal((await setup.post(album, { token: viewToken })).status, 403);
  assert.equal((await setup.post({ ...album, photoIds: ["not-a-photo"] }, admin)).status, 400);
  assert.equal((await setup.post({ action: "settings", settings: { albumPreferences: { allowDownloads: "true" } } }, admin)).status, 400);
  await setup.ok(album, admin);
  const albumId = setup.prefs.albums[0].id;
  assert.deepEqual((await state()).settings.albums, [{ id: albumId, title: "Dinner" }]);
  await setPrefs({ allowSuggestions: false });
  assert.deepEqual((await state()).settings.albums, []);
  await setPrefs({});
  const upload = await setup.ok({ action: "reserve", ...guest, ...file, albumId });
  const { id, receiptToken } = upload;
  assert.equal(setup.rows.get(id).albumId, albumId);
  setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", ...guest, id });
  const details = { action: "guest-edit-details", ...guest, id, receiptToken, caption: "Cake!", albumId };
  for (const change of [{ code: "BCDEFGHJ" }, { receiptToken: "invalid" }])
    assert.equal((await setup.post({ ...details, ...change })).status, 403);
  for (const change of [{ caption: "x".repeat(1001) }, { albumId: "bad" }, { status: "approved" }])
    assert.equal((await setup.post({ ...details, ...change })).status, 400);
  await setup.ok(details);
  assert.equal((await setup.post({ action: "approve", id, expectedRevision: 0 }, admin)).status, 409);
  assert.deepEqual((await state()).photos, []);
  await setup.ok({ action: "approve", id, expectedRevision: 1 }, admin);
  assert.equal((await setup.post(details)).status, 409);
  const first = (await state()).photos[0];
  assert.deepEqual(first.albumIds, [albumId]);
  assert.equal((await state()).settings.albums[0].description, "The toasts");
  assert.equal(first.comment, "Cake!");
  assert.equal(first.downloadUrl, undefined);
  assert.equal(first.comments, undefined);
  const note = { action: "add-comment", id, ...guest, text: "Wonderful!" };
  assert.equal((await setup.post(note)).status, 403);
  await setup.ok({ action: "edit-metadata", id, expectedRevision: 1,
    metadata: { showCaption: false, guestName: "Jo Oak" } }, admin);
  await setPrefs({ allowComments: true, showPhotographer: true, allowDownloads: true });
  assert.equal((await setup.post({ ...note, status: "approved" })).status, 400);
  assert.equal((await setup.ok(note)).status, "pending");
  const second = (await state()).photos[0];
  assert.deepEqual(second.comments, []);
  assert.equal(second.comment, undefined);
  assert.deepEqual(second.attribution, { guestName: "Jo" });
  assert.match((await setup.get(second.downloadUrl)).headers.get("content-disposition"), /^attachment; filename="photo-[a-f0-9]{8}.jpg"$/);
  const [review] = (await setup.ok({ action: "state" }, admin)).photos;
  assert.equal(review.comment, "Cake!");
  assert.equal(review.showCaption, false);
  const moderate = { action: "moderate-comment", id: review.comments[0].id, status: "approved" };
  assert.equal((await setup.post({ ...moderate, ...guest })).status, 403);
  await setup.ok(moderate, admin);
  assert.deepEqual((await state()).photos[0].comments, [{ id: moderate.id, text: note.text }]);
  await setPrefs({ allowCaptions: false, albumsEnabled: false });
  assert.equal((await setup.get(second.downloadUrl)).status, 404);
  assert.deepEqual((await state()).settings.albums, []);
  assert.equal((await state()).photos[0].comments, undefined);
  await setPrefs({});
  setup.prefs.guestAlbumVisible = false;
  setup.prefs.albums[0].coverId = id;
  assert.deepEqual((await state()).settings.albums, [{ id: albumId, title: "Dinner" }]);
});

test("gallery defaults and per-album viewing order include only photos visible to this guest", async () => {
  const setup = rig(), admin = { token: editToken }, guest = { code: "ABCDEFGH" };
  const prefs = { open: "all", order: "alpha", group: "none", sort: "approve", dir: "desc", size: "small", allow: true };
  const patch = galleryPreferences => ({ action: "settings", settings: { galleryPreferences } });
  assert.equal((await setup.post(patch(prefs), { token: viewToken })).status, 403);
  assert.equal((await setup.post({ ...patch(prefs), ...guest })).status, 403);
  for (const invalid of [null, [], {}, { ...prefs, extra: true }, { ...prefs, open: "new" }, { ...prefs, order: "manual" },
    { ...prefs, group: "photographer" }, { ...prefs, sort: "manual" }, { ...prefs, dir: "newest" },
    { ...prefs, size: null }, { ...prefs, allow: "false" }]) {
    assert.equal((await setup.post(patch(invalid), admin)).status, 400);
  }
  await setup.ok(patch(prefs), admin);

  const [first, other, hidden, pending, last] = Array.from({ length: 5 }, () => crypto.randomUUID());
  const photoIds = [last, hidden, other, first, pending];
  const view = { inherit: false, sort: "manual", dir: "asc", dates: false };
  const album = { action: "save-album", title: "Highlights", description: "Our favourites", coverId: hidden, photoIds };
  for (const invalid of [null, [], {}, { ...view, bad: false }, { ...view, inherit: 1 }, { ...view, dates: "true" },
    { ...view, sort: "shuffle" }, { ...view, dir: false }]) {
    assert.equal((await setup.post({ ...album, view: invalid }, admin)).status, 400);
  }
  await setup.ok({ ...album, view }, admin);
  const albumId = setup.prefs.albums[0].id;
  // The photo list is newer than the settings read. One approved photo
  // has left the album and the saved cover is now hidden.
  for (const id of [first, other, hidden, pending, last]) {
    setup.rows.set(id, { id, ...file, mode: "supabase", uploadedAt: "2026-06-20T12:00:00Z",
      status: id === hidden ? "hidden" : id === pending ? "pending" : "approved",
      albumIds: id === other ? [] : [albumId] });
  }
  const organizerState = await setup.ok({ action: "state" }, admin);
  assert.deepEqual(organizerState.settings.galleryPreferences, prefs);
  assert.deepEqual(organizerState.settings.albums[0].photoIds, photoIds);
  for (const state of [await setup.ok({ action: "state", ...guest }),
    await setup.ok({ action: "preview-state", householdId: null }, admin)]) {
    assert.deepEqual(state.settings.galleryPreferences, prefs);
    assert.deepEqual(state.settings.albums, [{ id: albumId, title: album.title, description: album.description,
      coverId: null, photoIds: [last, first], view }]);
    assert.deepEqual(state.photos.map(p => p.id), [first, other, last]);
    for (const id of [hidden, pending]) assert.ok(!JSON.stringify(state).includes(id));
  }
  setup.prefs.guestAlbumVisible = false;
  const uploadOnly = await setup.ok({ action: "state", ...guest });
  assert.deepEqual(uploadOnly.settings.albums, [{ id: albumId, title: album.title }]);
  assert.equal(Object.hasOwn(uploadOnly.settings, "galleryPreferences"), false);
});

test("a relative manual move persists for organizers and preserves the guest album order", async () => {
  const setup = rig();
  const guest = { code: "ABCDEFGH" };
  const admin = { token: editToken };
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const upload = await setup.ok({ action: "reserve", ...guest, ...file });
    setup.objects.set(upload.path, jpeg);
    await setup.ok({ action: "finish", ...guest, id: upload.id });
    await setup.ok({ action: "approve", id: upload.id }, admin);
    ids.push(upload.id);
  }
  const guestState = await setup.ok({ action: "state", ...guest });
  const [first, second, third] = ids;
  const move = { action: "move-photo", id: third, targetId: first, after: false };
  assert.equal((await setup.post(move, { token: viewToken })).status, 403);
  assert.equal((await setup.post({ ...move, ...guest })).status, 403);
  assert.equal((await setup.post({ ...move, after: "true" }, admin)).status, 400);
  assert.equal((await setup.post({ ...move, targetId: move.id }, admin)).status, 400);

  await setup.ok(move, admin);
  assert.deepEqual((await setup.ok({ action: "state" }, admin)).settings.manualOrder, [third, first, second]);
  await setup.ok({ ...move, id: third, targetId: second, after: true }, admin);
  const nextGuestState = await setup.ok({ action: "state", ...guest });
  assert.deepEqual(nextGuestState.photos.map(photo => photo.id), guestState.photos.map(photo => photo.id));
  assert.equal(Object.hasOwn(nextGuestState.settings, "manualOrder"), false);
  assert.deepEqual((await setup.ok({ action: "state" }, { token: viewToken })).settings.manualOrder, ids);
  assert.equal((await setup.post({ ...move, targetId: organizer }, admin)).status, 404);
  assert.deepEqual((await setup.ok({ action: "state" }, admin)).settings.manualOrder, ids);
});

test("Guest Preview requires album and preview access, returns guest data, and never writes photos", async () => {
  const setup = rig();
  const view = { token: viewToken };
  const admin = { token: editToken };
  const guest = { code: "ABCDEFGH" };
  const sample = { action: "preview-state", householdId: null };
  const named = { action: "preview-state", householdId: households.ABCDEFGH };

  for (const token of [undefined, noSettingsToken, inactiveToken, invalidToken, serviceKey])
    assert.equal((await setup.post(sample, { token })).status, 403);
  setup.control.denyPreview = true;
  assert.equal((await setup.post(sample, view)).status, 403);
  setup.control.denyPreview = false;
  assert.equal((await setup.post({ ...named, householdId: organizer }, view)).status, 403);
  for (const malformed of [{ action: "preview-state" }, { ...sample, householdId: [] }, { ...sample, mode: "supabase" }])
    assert.equal((await setup.post(malformed, view)).status, 400);
  assert.equal((await setup.post({ ...sample, ...guest }, view)).status, 403);

  const upload = await setup.ok({ action: "reserve", ...guest, ...file });
  setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", ...guest, id: upload.id });
  const pending = await setup.ok({ action: "reserve", ...guest, ...file });
  setup.objects.set(pending.path, jpeg);
  await setup.ok({ action: "finish", ...guest, id: pending.id });
  await setup.ok({ action: "approve", id: upload.id }, admin);
  const previouslyPublished = (await setup.ok({ action: "state", ...guest })).photos[0];

  setup.control.published = false;
  const offset = setup.calls.length;
  const samplePreview = await setup.ok(sample, view);
  const namedPreview = await setup.ok(named, view);
  for (const preview of [samplePreview, namedPreview]) {
    assert.deepEqual(preview.settings, {
      mode: "supabase", uploadsOpen: true, guestAlbumVisible: true, maxPerHousehold: 3,
      uploadPreferences: defaultUploadPreferences, albumPreferences, albums: [],
    });
    assert.deepEqual(preview.photos.map(photo => photo.id), [upload.id]);
    assert.equal(preview.photos[0].name, previouslyPublished.name);
    assert.deepEqual(preview.photos[0].attribution, {});
    assert.deepEqual(preview.photos[0].attribution, previouslyPublished.attribution);
    for (const field of ["householdId", "householdName", "guestName", "takenAt", "path", "driveId", "storageLocation"])
      assert.equal(Object.hasOwn(preview.photos[0], field), false);
  }
  assert.equal(samplePreview.remaining, 3);
  assert.equal(namedPreview.remaining, 1);
  assert.deepEqual(setup.calls.slice(offset).filter(call => call.name === "admin_guest_preview").map(call => call.args), [
    { p_household_id: null, p_sample: true }, { p_household_id: households.ABCDEFGH, p_sample: false },
  ]);
  for (const call of setup.calls.slice(offset))
    assert.ok(call.name === "admin_get_access" || call.name === "admin_guest_preview" ||
      call.name === "rsvp_photo_state" && ["settings", "list", "album_access", "upload_access", "guest_photographers"].includes(call.args.p_action), call.name);

  const [{ url, thumbnailUrl }] = namedPreview.photos;
  assert.equal((await setup.post({ action: "state", ...guest })).status, 403);
  assert.equal((await setup.get(previouslyPublished.url)).status, 404);
  assert.deepEqual(new Uint8Array(await (await setup.get(url)).arrayBuffer()), jpeg);
  assert.deepEqual(new Uint8Array(await (await setup.get(thumbnailUrl)).arrayBuffer()), webp);
  await setup.ok({ action: "hide", id: upload.id }, admin);
  assert.equal((await setup.get(url)).status, 404);
  assert.equal((await setup.get(thumbnailUrl)).status, 404);
  await setup.ok({ action: "unhide", id: upload.id }, admin);
  setup.prefs.guestAlbumVisible = false;
  const albumDisabledOffset = setup.calls.length;
  assert.deepEqual((await setup.ok(sample, view)).photos, []);
  assert.ok(!setup.calls.slice(albumDisabledOffset).some(call => call.args?.p_action === "list"));
  assert.equal((await setup.get(url)).status, 404);
  setup.prefs.guestAlbumVisible = true;
  setup.advance(301_000);
  assert.equal((await setup.get(thumbnailUrl)).status, 404);
});

test("the event Photo Sharing switch disables guest actions, previews and previously signed media", async () => {
  const setup = rig();
  const admin = { token: editToken };
  const guest = { code: "ABCDEFGH" };
  const sample = { action: "preview-state", householdId: null };
  const view = { action: "state", ...guest };
  setup.prefs.albumPreferences = { ...albumPreferences, allowDownloads: true };
  const upload = await setup.ok({ action: "reserve", ...guest, ...file });
  setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", ...guest, id: upload.id });
  await setup.ok({ action: "approve", id: upload.id }, admin);
  const access = await setup.ok(view);
  const media = [access.photos[0], (await setup.ok(sample, admin)).photos[0]];
  setup.control.photosEnabled = false;
  const offset = setup.calls.length;
  for (const action of ["state", "reserve", "finish", "add-comment", "guest-edit-details",
    "guest-edit-photographer", "guest-delete"])
    assert.equal((await setup.post({ ...guest, action })).status, 403);
  assert.equal((await setup.post(sample, admin)).status, 403);
  assert.equal((await setup.post({ ...sample, householdId: households.ABCDEFGH }, admin)).status, 403);
  assert.ok(!setup.calls.slice(offset).some(call => call.name === "rsvp_photo_state"));
  for (const row of media) for (const url of [row.url, row.thumbnailUrl, row.downloadUrl]) {
    assert.ok(url);
    assert.equal((await setup.get(url)).status, 404);
  }
  assert.equal((await setup.ok({ action: "state" }, admin)).photos[0].id, upload.id);
  setup.control.photosEnabled = true;
  const restored = await setup.ok(view);
  assert.deepEqual(restored.settings, access.settings);
  assert.equal(restored.photos[0].id, upload.id);
});

test("approved album access follows each household’s RSVP while uploads stay independent", async () => {
  const setup = rig();
  const admin = { token: editToken };
  const oak = { code: "ABCDEFGH" };
  const river = { code: "BCDEFGHJ" };
  const oakPreview = { action: "preview-state", householdId: households.ABCDEFGH };
  const state = guest => setup.ok({ action: "state", ...guest });
  const save = settings => setup.ok({ action: "settings", settings }, admin);

  const upload = await setup.ok({ action: "reserve", ...oak, ...file });
  setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", ...oak, id: upload.id });
  await setup.ok({ action: "approve", id: upload.id }, admin);
  const { settings: legacy } = await setup.ok({ action: "state" }, admin);
  assert.equal(legacy.guestAlbumBeforeRsvp, true);
  assert.equal(legacy.guestAlbumAfterRsvp, true);

  const { settings: beforeOnly } = await save({ guestAlbumAfterRsvp: false });
  assert.equal(beforeOnly.guestAlbumBeforeRsvp, true);
  assert.equal(beforeOnly.guestAlbumAfterRsvp, false);
  const [oakBefore] = (await state(oak)).photos;
  const [riverBefore] = (await state(river)).photos;
  const [previewBefore] = (await setup.ok(oakPreview, { token: viewToken })).photos;
  assert.notEqual(oakBefore.url, riverBefore.url, "links are bound to the verified household");
  assert.equal((await setup.get(oakBefore.url)).status, 200);
  assert.equal((await setup.get(oakBefore.thumbnailUrl)).status, 200);

  setup.control.submitted.add(households.ABCDEFGH);
  const oakAfter = await state(oak);
  assert.equal(oakAfter.settings.guestAlbumVisible, false);
  assert.equal(oakAfter.settings.uploadsOpen, true);
  assert.deepEqual(oakAfter.photos, []);
  for (const previous of [oakBefore, previewBefore]) {
    assert.equal((await setup.get(previous.url)).status, 404);
    assert.equal((await setup.get(previous.thumbnailUrl)).status, 404);
  }
  assert.equal((await setup.get(riverBefore.url)).status, 200);
  assert.equal((await state(river)).photos.length, 1);
  assert.ok((await setup.ok({ action: "reserve", ...oak, ...file })).id,
    "album access neither enables nor disables uploads");

  await save({ guestAlbumBeforeRsvp: false, guestAlbumAfterRsvp: true, uploadsOpen: false });
  assert.equal((await state(oak)).photos.length, 1);
  assert.equal((await state(river)).photos.length, 0);
  assert.equal((await setup.get(riverBefore.thumbnailUrl)).status, 404);
  assert.equal((await setup.ok(oakPreview, { token: viewToken })).photos.length, 1);
  assert.equal((await setup.ok({ action: "preview-state", householdId: null }, { token: viewToken })).photos.length, 0);
  assert.equal((await setup.post({ action: "reserve", ...oak, ...file })).status, 403);

  await save({ guestAlbumVisible: true });
  assert.equal((await state(oak)).photos.length, 1);
  assert.equal((await state(river)).photos.length, 1);
});

test("guest upload access follows RSVP independently of the album and shares the household limit", async () => {
  const setup = rig();
  const admin = { token: editToken };
  const oak = { code: "ABCDEFGH" };
  const river = { code: "BCDEFGHJ" };
  const state = guest => setup.ok({ action: "state", ...guest });
  const save = settings => setup.ok({ action: "settings", settings }, admin);
  const preview = householdId => setup.ok({ action: "preview-state", householdId }, { token: viewToken });
  const reserve = guest => setup.ok({ action: "reserve", ...guest, ...file });
  const finish = (guest, upload) => setup.post({ action: "finish", ...guest, id: upload.id });

  const { settings: legacy } = await setup.ok({ action: "state" }, admin);
  assert.equal(legacy.uploadsBeforeRsvp, true);
  assert.equal(legacy.uploadsAfterRsvp, true);
  const { settings: beforeOnly } = await save({ uploadsAfterRsvp: false, maxPerHousehold: 2 });
  assert.equal(beforeOnly.uploadsBeforeRsvp, true);
  assert.equal(beforeOnly.uploadsAfterRsvp, false);

  const finished = await reserve(oak);
  setup.objects.set(finished.path, jpeg);
  assert.equal((await finish(oak, finished)).status, 200);
  const inFlight = await reserve(oak);
  setup.objects.set(inFlight.path, jpeg);

  setup.control.submitted.add(households.ABCDEFGH);
  const oakAfter = await state(oak);
  assert.equal(oakAfter.settings.uploadsOpen, false);
  assert.equal(oakAfter.settings.guestAlbumVisible, true);
  assert.equal((await state(river)).settings.uploadsOpen, true);
  assert.equal((await preview(households.ABCDEFGH)).settings.uploadsOpen, false);
  assert.equal((await preview(null)).settings.uploadsOpen, true);
  assert.equal((await setup.post({ action: "reserve", ...oak, ...file })).status, 403);
  assert.equal((await finish(oak, inFlight)).status, 403, "a pending upload cannot complete after access closes");
  assert.equal((await finish(oak, finished)).status, 200, "a completed upload receipt can still be retried");

  await save({ uploadsBeforeRsvp: false, uploadsAfterRsvp: true });
  assert.equal((await state(river)).settings.uploadsOpen, false);
  assert.equal((await state(oak)).settings.uploadsOpen, true);
  assert.equal((await preview(null)).settings.uploadsOpen, false);
  assert.equal((await finish(oak, inFlight)).status, 200);
  assert.equal((await state(oak)).remaining, 0);
  assert.equal((await setup.post({ action: "reserve", ...oak, ...file })).status, 429,
    "uploads before and after submission count against the same limit");

  await save({ uploadsOpen: false });
  const { settings: disabled } = await setup.ok({ action: "state" }, admin);
  assert.equal(disabled.uploadsBeforeRsvp, false);
  assert.equal(disabled.uploadsAfterRsvp, false);
  const organizerUpload = await setup.ok({ action: "reserve", ...file }, admin);
  setup.objects.set(organizerUpload.path, jpeg);
  await setup.ok({ action: "finish", id: organizerUpload.id }, admin);
});

test("parallel upload receipts confirm both originals before background thumbnails finish", { timeout: 5000 }, async () => {
  const setup = rig();
  const guest = { code: "ABCDEFGH" };
  const admin = { token: editToken };
  const guestUpload = await setup.ok({ action: "reserve", ...guest, ...file });
  await setup.ok({ action: "settings", settings: {
    storagePlan: { providers: ["supabase"], primary: "supabase", approach: "keep", targets: [] },
  } }, admin);
  const adminUpload = await setup.ok({ action: "reserve", ...file }, admin);
  for (const upload of [guestUpload, adminUpload]) setup.objects.set(upload.path, jpeg);

  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let decoderCalls = 0;
  setup.control.beforeThumbnail = async () => {
    decoderCalls++;
    started.resolve();
    await release.promise;
  };
  const guestFinish = { action: "finish", ...guest, id: guestUpload.id };
  const adminFinish = { action: "finish", id: adminUpload.id };
  try {
    const receipts = await Promise.all([setup.post(guestFinish), setup.post(adminFinish, admin)]);
    for (const receipt of receipts) {
      assert.equal(receipt.status, 200);
      assert.deepEqual(await receipt.json(), { ok: true });
    }
    await started.promise;
    assert.equal(decoderCalls, 1, "thumbnail decoders must not compete in one Edge worker");
    for (const { id, path } of [guestUpload, adminUpload]) {
      assert.equal(setup.rows.get(id).status, "pending");
      assert.equal(setup.rows.get(id).thumbnailSize, undefined);
      assert.deepEqual(setup.objects.get(path), jpeg);
    }
    const actions = () => setup.calls.filter(call => call.name === "rsvp_photo_state").map(call => call.args.p_action);
    const operations = actions().filter(action => action === "lock" || action === "finish").length;
    assert.equal((await setup.post(guestFinish)).status, 200);
    assert.equal((await setup.post(adminFinish, admin)).status, 200);
    assert.equal((await setup.post({ ...guestFinish, code: "BCDEFGHJ" })).status, 404);
    assert.equal(actions().filter(action => action === "lock" || action === "finish").length, operations,
      "a duplicate confirmation works during thumbnail generation without another lock or write");
  } finally {
    release.resolve();
    await setup.settleThumbnails();
  }
  assert.equal(decoderCalls, 2);
  for (const { id } of [guestUpload, adminUpload])
    assert.deepEqual(setup.objects.get(`${id}/thumbnail/preview.webp`), webp);
});

test("signed Storage uploads require matching households, sizes, image signatures and review before guests can view", async () => {
  const setup = rig();
  const firstGuest = { code: "ABCDEFGH" };
  const invalidFiles = [
    { ...file, type: "text/html" }, { ...file, size: 8 * 1024 * 1024 + 1 },
    { ...file, name: "../festival.jpg" },
  ];
  for (const input of invalidFiles)
    assert.equal((await setup.post({ action: "reserve", ...firstGuest, ...input })).status, 400);
  const upload = await setup.ok({ action: "reserve", ...firstGuest, ...file, householdName: "Spoofed household",
    guestName: "Spoofed guest", adminId: organizer });
  const { receiptToken, ...destination } = upload;
  assert.match(receiptToken, /^\d{10}\.[A-Za-z0-9+/]{43}=$/);
  assert.deepEqual(destination, { id: upload.id, uploadType: "supabase", bucket: "rsvp-photos",
    path: `${upload.id}/Oak-family_Guest_20270115T080000000000Z.jpg`, token: "synthetic-upload-token" });
  assert.equal((await setup.post({ action: "finish", ...firstGuest, id: upload.id })).status, 422);
  setup.objects.set(upload.path, jpeg.subarray(0, jpeg.length - 1));
  assert.equal((await setup.post({ action: "finish", ...firstGuest, id: upload.id })).status, 422);
  setup.objects.set(upload.path, jpeg);
  setup.control.badStorageSignature = true;
  assert.equal((await setup.post({ action: "finish", ...firstGuest, id: upload.id })).status, 422);
  setup.control.badStorageSignature = false;
  assert.equal((await setup.post({ action: "finish", code: "BCDEFGHJ", id: upload.id })).status, 404);
  await setup.ok({ action: "finish", ...firstGuest, id: upload.id });
  await setup.ok({ action: "finish", ...firstGuest, id: upload.id });
  const privateListing = await setup.ok({ action: "state" }, { token: viewToken });
  assert.equal(privateListing.photos[0].status, "pending");
  assert.equal(privateListing.photos[0].householdId, households.ABCDEFGH);
  assert.equal(privateListing.photos[0].storageLocation, "supabase");
  assert.equal(privateListing.photos[0].householdName, "Oak family");
  assert.equal(privateListing.photos[0].guestName, "Guest");
  assert.equal(privateListing.photos[0].name, upload.path.split("/")[1]);
  assert.equal(privateListing.photos[0].captureChecked, true);
  const thumbnail = await setup.get(privateListing.photos[0].thumbnailUrl);
  assert.equal(thumbnail.headers.get("Content-Type"), "image/webp");
  assert.deepEqual(new Uint8Array(await thumbnail.arrayBuffer()), webp);
  for (const field of ["takenAt", "path", "driveId"])
    assert.equal(Object.hasOwn(privateListing.photos[0], field), false);
  assert.deepEqual((await setup.ok({ action: "state", ...firstGuest })).photos, []);
  assert.equal((await setup.post({ action: "approve", id: upload.id }, { token: viewToken })).status, 403);
  assert.equal((await setup.post({ action: "unhide", id: upload.id }, { token: editToken })).status, 409);
  await setup.ok({ action: "approve", id: upload.id }, { token: editToken });
  const gallery = await setup.ok({ action: "state", ...firstGuest });
  assert.equal(gallery.remaining, 2);
  assert.equal(gallery.photos.length, 1);
  assert.equal(gallery.photos[0].status, "approved");
  assert.equal(gallery.photos[0].name, `photo-${upload.id.slice(0, 8)}.jpg`);
  const attribution = {};
  assert.deepEqual(gallery.photos[0].attribution, attribution);
  const otherHousehold = await setup.ok({ action: "state", code: "BCDEFGHJ" });
  assert.deepEqual(otherHousehold.photos[0].attribution, attribution);
  for (const field of ["path", "driveId", "householdId", "householdName", "guestName", "takenAt", "captureChecked", "storageLocation"])
    assert.equal(Object.hasOwn(gallery.photos[0], field), false);
  const view = await setup.get(gallery.photos[0].url);
  assert.equal(view.status, 200);
  assert.equal(view.headers.get("Content-Type"), "image/jpeg");
  assert.equal(view.headers.get("Content-Length"), String(file.size));
  assert.equal(view.headers.get("Cache-Control"), "private, no-store");
  assert.equal(view.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
  assert.equal(view.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(new Uint8Array(await view.arrayBuffer()), jpeg);
  assert.equal((await setup.get(gallery.photos[0].url.replace(upload.id, organizer))).status, 404);
  for (const action of ["hide", "unhide"]) {
    assert.equal((await setup.post({ action, id: upload.id, ...firstGuest })).status, 403);
    assert.equal((await setup.post({ action, id: upload.id }, { token: viewToken })).status, 403);
  }
  await setup.ok({ action: "hide", id: upload.id }, { token: editToken });
  const hidden = (await setup.ok({ action: "state" }, { token: viewToken })).photos[0];
  assert.equal(hidden.status, "hidden");
  assert.equal((await setup.get(hidden.url)).status, 200);
  const hiddenGallery = await setup.ok({ action: "state", ...firstGuest });
  assert.deepEqual(hiddenGallery.photos, []);
  assert.equal(hiddenGallery.remaining, gallery.remaining);
  assert.equal((await setup.get(gallery.photos[0].url)).status, 404);
  assert.equal((await setup.get(gallery.photos[0].thumbnailUrl)).status, 404);
  await setup.ok({ action: "unhide", id: upload.id }, { token: editToken });
  const restoredGallery = await setup.ok({ action: "state", ...firstGuest });
  assert.equal(restoredGallery.photos[0].status, "approved");
  assert.equal((await setup.get(restoredGallery.photos[0].url)).status, 200);
  setup.control.published = false;
  assert.equal((await setup.get(gallery.photos[0].url)).status, 404);
  setup.control.published = true;
  setup.prefs.guestAlbumVisible = false;
  assert.equal((await setup.get(gallery.photos[0].url)).status, 404);
  setup.prefs.guestAlbumVisible = true;
  setup.advance(301_000);
  assert.equal((await setup.get(gallery.photos[0].url)).status, 404);
});

test("Photo Review recovery confirms intact Supabase originals and preserves attribution and review", async () => {
  const setup = rig(), admin = await linkDrive(setup);
  const guest = { code: "ABCDEFGH", photographerId: oakPhotographers[1].id };
  const storagePlan = { providers: ["supabase", "drive"], primary: "supabase",
    approach: "move-approval", targets: ["drive"] };
  await setup.ok({ action: "settings", settings: { storagePlan } }, admin);
  const saved = await setup.ok({ action: "reserve", ...guest, ...file });
  const absent = await setup.ok({ action: "reserve", ...guest, ...file });
  const corrupt = await setup.ok({ action: "reserve", ...guest, ...file });
  const expired = await setup.ok({ action: "reserve", ...file }, admin);
  setup.rows.get(expired.id).uploadedAt = "2020-01-01T00:00:00Z";
  setup.objects.set(saved.path, jpeg);
  setup.objects.set(corrupt.path, jpeg.subarray(0, -1));
  setup.objects.set(expired.path, jpeg);
  setup.advance(60_000);
  const recent = await setup.ok({ action: "reserve", ...file }, admin);
  setup.objects.set(recent.path, jpeg);
  setup.control.published = false;

  for (const token of [undefined, viewToken, inactiveToken, noSettingsToken])
    assert.equal((await setup.post({ action: "recover-upload" }, { token })).status, 403);
  assert.equal((await setup.post({ action: "recover-upload", code: guest.code }, admin)).status, 403);
  assert.equal((await setup.post({ action: "recover-upload", ids: [saved.id], cursor: recent.id }, admin)).status, 400);
  assert.equal((await setup.post({ action: "recover-upload", ids: [saved.id, saved.id.toUpperCase()] }, admin)).status, 400);
  assert.deepEqual((await setup.ok({ action: "state" }, admin)).photos, []);

  const ids = [saved.id, absent.id, corrupt.id, expired.id, recent.id];
  assert.deepEqual(await setup.ok({ action: "recover-upload", ids }, admin),
    { recovered: 1, skipped: 3, failed: 1, cursor: null });
  assert.equal(setup.rows.get(saved.id).status, "pending");
  assert.equal(setup.rows.get(saved.id).householdId, households.ABCDEFGH);
  assert.equal(setup.rows.get(saved.id).guestName, oakPhotographers[1].name);
  assert.deepEqual(setup.rows.get(saved.id).storageState.copies, ["supabase"]);
  assert.deepEqual(setup.objects.get(saved.path), jpeg);
  assert.equal(setup.originals.size, 0);
  for (const item of [absent, corrupt, expired, recent]) assert.equal(setup.rows.get(item.id).status, "reserved");
  assert.deepEqual(await setup.ok({ action: "recover-upload", ids: [saved.id] }, admin),
    { recovered: 0, skipped: 1, failed: 0, cursor: null });
});

test("Photo Review recovery batches and concurrent requests only confirm each reservation once", async () => {
  const setup = rig();
  const admin = { token: editToken };
  const uploads = await Promise.all(Array.from({ length: 7 }, () => setup.ok({ action: "reserve", ...file }, admin)));
  for (const upload of uploads) setup.objects.set(upload.path, jpeg);
  setup.advance(60_000);

  const firstTwo = await Promise.all(Array.from({ length: 2 }, async () => {
    const response = await setup.post({ action: "recover-upload", ids: [uploads[0].id] }, admin);
    assert.equal(response.status, 200);
    return response.json();
  }));
  assert.equal(firstTwo.reduce((sum, result) => sum + result.recovered, 0), 1);
  assert.equal(firstTwo.reduce((sum, result) => sum + result.skipped, 0), 1);
  const firstPage = await setup.ok({ action: "recover-upload" }, admin);
  assert.equal(firstPage.recovered, 5);
  assert.match(firstPage.cursor, /^[a-f0-9-]{36}$/);
  const secondPage = await setup.ok({ action: "recover-upload", cursor: firstPage.cursor }, admin);
  assert.deepEqual(secondPage, { recovered: 1, skipped: 0, failed: 0, cursor: null });
  assert.equal(setup.calls.filter(call => call.args?.p_action === "finish").length, 7);
  assert.ok([...setup.rows.values()].every(photo => photo.status === "pending"));
});

test("existing thumbnail backfill records the EXIF date and original dimensions once without replacing image bytes", async () => {
  const setup = rig(), admin = { token: editToken };
  const example = Buffer.from("ffd8ffc00008080001000103ffda", "hex");
  for (const [bytes, expected, captureChecked] of [
    [jpegWithExif(example, captureExif("2024:02:29 13:15:23")), "2024-02-29T13:15:23", false],
    [example, undefined, true],
  ]) {
    const upload = await setup.ok({ action: "reserve", ...file, size: bytes.length }, admin);
    const row = setup.rows.get(upload.id);
    const thumbnail = `${upload.id}/thumbnail/preview.webp`;
    Object.assign(row, { status: "approved", thumbnailSize: webp.length, captureChecked, width: null, height: null });
    setup.objects.set(upload.path, bytes);
    setup.objects.set(thumbnail, webp);
    const before = setup.calls.length;
    await setup.ok({ action: "thumbnail-build", id: row.id }, admin);
    await setup.ok({ action: "thumbnail-build", id: row.id }, admin);
    const calls = setup.calls.slice(before);
    assert.equal(calls.filter(call => call.name === "storageRead" && call.path === upload.path).length, 1);
    assert.equal(calls.some(call => call.name === "storageWrite"), false);
    const listed = (await setup.ok({ action: "state" }, admin)).photos.find(photo => photo.id === row.id);
    assert.equal(listed.captureChecked, true);
    assert.equal(listed.takenAt, expected);
    assert.deepEqual([listed.width, listed.height], [1, 1]);
    const attribution = expected ? { takenAt: expected } : {};
    const guest = await setup.ok({ action: "state", code: "ABCDEFGH" });
    const preview = await setup.ok({ action: "preview-state", householdId: null }, { token: viewToken });
    for (const album of [guest, preview]) {
      const photo = album.photos.find(item => item.id === row.id);
      assert.deepEqual(photo.attribution, attribution);
      assert.equal(Object.hasOwn(photo, "captureChecked"), false);
      assert.equal(Object.hasOwn(photo, "width"), false);
      assert.equal(Object.hasOwn(photo, "height"), false);
    }
    assert.equal(setup.objects.get(thumbnail), webp);
  }
});

async function linkDrive(setup) {
  const admin = { token: editToken };
  const started = await setup.ok({ action: "drive-start", clientId: "synthetic.apps.googleusercontent.com",
    clientSecret: "synthetic-secret" }, admin);
  assert.equal(started.verificationUrl, "https://www.google.com/device");
  assert.equal(started.userCode, "ABCD-1234");
  assert.deepEqual(Object.keys(started).sort(), ["pollAfter", "userCode", "verificationUrl"]);
  assert.equal(JSON.stringify(setup.stored()).includes("synthetic"), false);
  setup.advance(started.pollAfter);
  const connected = await setup.ok({ action: "drive-poll" }, admin);
  assert.deepEqual(connected, { status: "connected" });
  assert.equal(JSON.stringify(setup.stored()).includes("synthetic"), false);
  await setup.ok({ action: "drive-folder-select", id: driveFolder.id }, admin);
  return admin;
}

async function finishOriginal(setup, admin, mode, owner = admin) {
  await setup.ok({ action: "settings", settings: { mode } }, admin);
  const { code } = owner;
  const identity = code ? { code } : {};
  const upload = await setup.ok({ action: "reserve", ...identity, ...file }, owner);
  const row = setup.rows.get(upload.id);
  if (mode === "drive-only") setup.uploadedDriveFile(setup.sessions.get(row.driveId), jpeg);
  else setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", ...identity, id: row.id }, owner);
  await setup.ok({ action: "approve", id: row.id }, admin);
  return row;
}

test("Drive provider status distinguishes an expired connection from a missing folder and an outage", async () => {
  const setup = rig(), viewer = { token: viewToken };
  const read = () => setup.ok({ action: "provider-status", provider: "drive" }, viewer);
  assert.deepEqual(await read(), { status: "disconnected" });
  await linkDrive(setup);
  assert.deepEqual(await read(), { status: "connected", folder: driveFolder });
  setup.control.folderUnavailable = true;
  assert.deepEqual(await read(), { status: "folder-unavailable" });
  setup.control.folderUnavailable = false;
  setup.prefs.driveFolder = null;
  assert.deepEqual(await read(), { status: "choose-folder" });
  setup.control.refreshError = "server_error";
  setup.control.refreshStatus = 503;
  assert.deepEqual(await read(), { status: "unavailable" });
  setup.control.refreshError = "invalid_grant";
  setup.control.refreshStatus = 400;
  assert.deepEqual(await read(), { status: "reconnect" });
  setup.control.refreshError = "invalid_client";
  setup.control.refreshStatus = 401;
  assert.deepEqual(await read(), { status: "reconnect" });
});

test("Drive usage is organizer-only and a failed quota request leaves the folder status intact", async () => {
  const setup = rig(), admin = await linkDrive(setup), viewer = { token: viewToken };
  setup.control.driveStorageQuota = { usage: "8400000000", limit: "15000000000" };
  const status = { action: "provider-status", provider: "drive" };
  for (const identity of [{}, { token: noSettingsToken }, { token: inactiveToken }])
    assert.equal((await setup.post(status, identity)).status, 403);
  assert.equal((await setup.post({ ...status, code: "ABCDEFGH" })).status, 403);
  assert.equal((await setup.ok({ action: "state" }, admin)).quota, undefined);
  assert.equal((await setup.ok({ action: "state", code: "ABCDEFGH" })).quota, undefined);
  assert.equal(setup.calls.some(call => call.name === "driveStorageQuota"), false);

  const quota = { usedBytes: "8400000000", availableBytes: "6600000000", limitBytes: "15000000000" };
  assert.deepEqual(await setup.ok(status, viewer), { status: "connected", folder: driveFolder, quota });
  setup.control.folderUnavailable = true;
  assert.deepEqual(await setup.ok(status, viewer), { status: "folder-unavailable", quota });
  setup.control.folderUnavailable = false;
  setup.prefs.driveFolder = null;
  assert.deepEqual(await setup.ok(status, viewer), { status: "choose-folder", quota });

  setup.prefs.driveFolder = driveFolder;
  setup.control.quotaUnavailable = true;
  assert.deepEqual(await setup.ok(status, viewer), { status: "connected", folder: driveFolder });
  setup.control.refreshError = "invalid_grant";
  assert.deepEqual(await setup.ok(status, viewer), { status: "reconnect" });
});

test("Drive reconnect retains the encrypted link until the same OAuth app can access every live folder", async () => {
  const setup = rig(), admin = await linkDrive(setup);
  const original = await finishOriginal(setup, admin, "drive-only");
  const historicFolder = { ...privateFolder, id: "historic-folder", name: "Earlier photo folder" };
  original.driveFolder = historicFolder.id;
  setup.originals.get(original.driveId).result.parents = [historicFolder.id];
  setup.control.reconnectFlow = true;
  setup.control.refreshError = "invalid_grant";
  const driveStatus = () => setup.ok({ action: "provider-status", provider: "drive" }, admin);
  assert.deepEqual(await driveStatus(), { status: "reconnect" });
  const reconnect = { action: "drive-start", reconnect: true, clientId: "synthetic.apps.googleusercontent.com",
    clientSecret: "updated-client-secret" };
  const wrongClient = await setup.post({ ...reconnect, clientId: "different.apps.googleusercontent.com" }, admin);
  assert.equal(wrongClient.status, 409);
  assert.deepEqual(await wrongClient.json(), { error: "drive_reconnect_client_required" });
  const poll = async () => {
    const attempt = await setup.ok(reconnect, admin);
    setup.advance(attempt.pollAfter);
    return setup.post({ action: "drive-poll" }, admin);
  };
  const missing = await poll();
  assert.equal(missing.status, 409);
  assert.deepEqual(await missing.json(), { error: "drive_reconnect_folder_unavailable" });
  assert.deepEqual(await driveStatus(), { status: "reconnect" }, "the previous link still determines status");
  assert.deepEqual(setup.prefs.driveFolder, driveFolder);
  setup.control.replacementFolders = [privateFolder, historicFolder];
  setup.control.changeFolderDuringReconnect = true;
  const raced = await poll();
  assert.equal(raced.status, 409, "a concurrent selected folder change prevents the replacement");
  assert.deepEqual(await driveStatus(), { status: "reconnect" });
  setup.prefs.driveFolder = driveFolder;
  setup.control.changeFolderDuringReconnect = false;
  const connected = await poll();
  assert.equal(connected.status, 200);
  assert.deepEqual(await connected.json(), { status: "connected" });
  assert.deepEqual(await driveStatus(), { status: "connected", folder: driveFolder });
  const listing = await setup.ok({ action: "state" }, admin);
  const media = await setup.get(listing.photos[0].url);
  assert.equal(media.status, 200);
  assert.deepEqual(new Uint8Array(await media.arrayBuffer()), jpeg);
});

test("Drive-copy verifies and creates one private original at approval, using the reserved folder", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  await setup.ok({ action: "settings", settings: { mode: "drive-copy" } }, admin);
  const upload = await setup.ok({ action: "reserve", code: "ABCDEFGH", ...file });
  assert.equal(upload.uploadType, "supabase");
  assert.equal(setup.rows.get(upload.id).driveFolder, driveFolder.id);
  setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", code: "ABCDEFGH", id: upload.id });
  assert.equal(setup.originals.size, 0);
  assert.equal((await setup.ok({ action: "state" }, admin)).photos[0].storageLocation, "supabase");
  await setup.ok({ action: "approve", id: upload.id }, admin);
  await setup.ok({ action: "approve", id: upload.id }, admin);
  assert.equal((await setup.ok({ action: "state" }, admin)).photos[0].storageLocation, "supabase-and-drive");
  await setup.ok({ action: "hide", id: upload.id }, admin);
  const hidden = (await setup.ok({ action: "state" }, admin)).photos[0];
  assert.equal(hidden.status, "hidden");
  assert.equal(hidden.storageLocation, "supabase-and-drive");
  await setup.ok({ action: "unhide", id: upload.id }, admin);
  assert.equal((await setup.ok({ action: "state" }, admin)).photos[0].status, "approved");
  assert.equal(setup.calls.filter(call => call.name === "driveWrite").length, 1);
  const saved = [...setup.originals.values()];
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].result.parents, [driveFolder.id]);
  assert.equal(saved[0].result.appProperties.rsvpPhotoId, upload.id);
  assert.equal(saved[0].result.name, upload.path.split("/")[1]);
  assert.deepEqual(saved[0].data, jpeg);
});

test("Drive-only hands a session URL to guests, verifies the private upload and omits Storage write tokens", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  await setup.ok({ action: "settings", settings: { mode: "drive-only" } }, admin);
  const upload = await setup.ok({ action: "reserve", code: "ABCDEFGH", ...file });
  const row = setup.rows.get(upload.id);
  const { receiptToken, ...destination } = upload;
  assert.match(receiptToken, /^\d{10}\.[A-Za-z0-9+/]{43}=$/);
  assert.deepEqual(destination, {
    id: row.id, uploadUrl: driveSession(row.driveId), method: "PUT",
    headers: { "Content-Type": "image/jpeg" }, uploadType: "drive",
  });
  assert.equal((await setup.post({ action: "finish", code: "ABCDEFGH", id: upload.id })).status, 502);
  setup.uploadedDriveFile(setup.sessions.get(row.driveId), jpeg);
  setup.control.invalidDriveResult = true;
  assert.equal((await setup.post({ action: "finish", code: "ABCDEFGH", id: upload.id })).status, 502);
  setup.control.invalidDriveResult = false;
  await setup.ok({ action: "finish", code: "ABCDEFGH", id: upload.id });
  assert.equal((await setup.ok({ action: "state" }, admin)).photos[0].storageLocation, "drive");
  await setup.ok({ action: "approve", id: upload.id }, admin);
  const approved = (await setup.ok({ action: "state", code: "ABCDEFGH" })).photos[0];
  assert.equal(approved.source, "drive");
  const response = await setup.get(approved.url);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), jpeg);
  assert.deepEqual([...setup.objects.keys()], [row.id + "/thumbnail/preview.webp"]);
  assert.equal(setup.calls.some(call => call.name === "signedUpload"), false);
});

test("Organizer uploads use event and signed-in organizer names in Google Drive", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  await setup.ok({ action: "settings", settings: { mode: "drive-only", uploadsOpen: false } }, admin);
  const upload = await setup.ok({ action: "reserve", ...file, adminId: households.ABCDEFGH }, admin);
  const row = setup.rows.get(upload.id);
  const metadata = setup.sessions.get(row.driveId);
  assert.equal(metadata.name, "Event-name_Organizer-name_20270115T080000000000Z.jpg");
  setup.uploadedDriveFile(metadata, jpeg);
  await setup.ok({ action: "finish", id: upload.id }, admin);
  const { photos: [photo] } = await setup.ok({ action: "state" }, admin);
  assert.equal(photo.householdId, null);
  assert.equal(photo.householdName, "Event name");
  assert.equal(photo.guestName, "Organizer name");
  assert.equal(photo.name, metadata.name);
});

test("backfill and Move to Drive keep the thumbnail and require the exact Drive copy before cleanup", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  const upload = await setup.ok({ action: "reserve", ...file }, admin);
  const ref = { id: upload.id };
  setup.objects.set(upload.path, jpeg);
  setup.control.thumbnailUnavailable = true;
  await setup.ok({ action: "finish", ...ref }, admin);
  assert.equal((await setup.ok({ action: "state" }, admin)).photos[0].thumbnailUrl, undefined);
  for (const action of [{ action: "drive-move", ...ref }, { action: "move-photos", provider: "drive", ...ref }]) {
    const denied = await setup.post(action, admin);
    assert.equal(denied.status, 409);
    assert.deepEqual(await denied.json(), { error: "storage_provider_disabled" });
  }
  assert.equal(setup.originals.size, 0);
  await setup.ok({ action: "settings", settings: { mode: "drive-copy" } }, admin);
  assert.equal((await setup.post({ action: "drive-move", ...ref }, admin)).status, 422);
  assert.equal(setup.originals.size, 0);
  assert.equal(setup.objects.has(upload.path), true);
  setup.control.thumbnailUnavailable = false;
  await setup.ok({ action: "thumbnail-build", ...ref }, admin);
  await setup.ok({ action: "approve", ...ref }, admin);
  await setup.ok({ action: "hide", ...ref }, admin);
  setup.control.rejectRemoval = true;
  assert.deepEqual(await setup.ok({ action: "drive-move", ...ref }, admin), { ok: true, pendingCleanup: true });
  const row = setup.rows.get(upload.id);
  assert.equal(row.retiredPath, upload.path);
  assert.equal(row.status, "hidden");
  const driveCopy = setup.originals.get(row.driveId);
  driveCopy.data = jpeg.map((byte, index) => index === 3 ? byte + 1 : byte);
  setup.control.rejectRemoval = false;
  await setup.ok({ action: "settings", settings: { mode: "supabase" } }, admin);
  const removals = setup.calls.filter(call => call.name === "storageRemove").length;
  assert.equal((await setup.post({ action: "drive-move", ...ref }, admin)).status, 502);
  assert.equal(setup.calls.filter(call => call.name === "storageRemove").length, removals);
  assert.equal(setup.objects.has(upload.path), true);
  driveCopy.data = jpeg;
  await setup.ok({ action: "drive-move", ...ref }, admin);
  const moved = (await setup.ok({ action: "state" }, admin)).photos[0];
  assert.equal(moved.movePendingCleanup, undefined);
  assert.equal(moved.status, "hidden");
  assert.equal(moved.storageLocation, "drive");
  assert.equal(setup.objects.has(upload.path), false);
  assert.deepEqual(new Uint8Array(await (await setup.get(moved.thumbnailUrl)).arrayBuffer()), webp);
  assert.deepEqual(new Uint8Array(await (await setup.get(moved.url)).arrayBuffer()), jpeg);
  assert.equal(setup.calls.filter(call => call.name === "driveWrite").length, 1);
});

test("Drive Scan is read-only and Sync restores an exact app upload to Pending", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  await setup.ok({ action: "settings", settings: { mode: "drive-only" } }, admin);
  const upload = await setup.ok({ action: "reserve", code: "ABCDEFGH", ...file });
  const row = setup.rows.get(upload.id);
  const sync = { action: "drive-sync", id: row.id, fileId: row.driveId };
  const missing = await setup.ok({ action: "drive-scan" }, admin);
  assert.equal(missing.entries[0].status, "missing");
  assert.equal((await setup.post(sync, admin)).status, 502);
  setup.uploadedDriveFile(setup.sessions.get(row.driveId), jpeg);
  assert.equal((await setup.ok({ action: "drive-scan" }, admin)).entries[0].status, "recoverable");
  assert.equal(row.status, "reserved");
  assert.equal((await setup.post(sync, { token: viewToken })).status, 403);
  assert.equal((await setup.post({ ...sync, fileId: "wrong-file-id" }, admin)).status, 409);
  await setup.ok(sync, admin);
  const { photos: [restored] } = await setup.ok({ action: "state" }, admin);
  assert.equal(restored.status, "pending");
  assert.ok(restored.thumbnailUrl);
  assert.equal((await setup.ok({ action: "drive-scan" }, admin)).entries[0].status, "linked");
  assert.deepEqual((await setup.ok({ action: "state", code: "ABCDEFGH" })).photos, []);
});

test("Move to Supabase verifies staged bytes and rechecks the published destination before retrying Drive Trash", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  const row = await finishOriginal(setup, admin, "drive-only");
  const driveId = row.driveId;
  const thumbnailPath = row.id + "/thumbnail/preview.webp";
  const move = { action: "move-photos", id: row.id, provider: "supabase" };
  const original = setup.originals.get(driveId);
  const drivePatches = () => setup.calls.filter(call => call.name === "drivePatch");

  const denied = await setup.post(move, admin);
  assert.equal(denied.status, 409);
  assert.deepEqual(await denied.json(), { error: "storage_provider_disabled" });
  assert.equal(row.stagedSupabasePath, undefined);
  await setup.ok({ action: "settings", settings: { mode: "drive-copy" } }, admin);
  setup.control.corruptStorageWrite = true;
  assert.equal((await setup.post(move, admin)).status, 409);
  const stagedPath = row.stagedSupabasePath;
  assert.deepEqual(setup.objects.get(stagedPath), changedJpeg);
  assert.equal(row.mode, "drive-only");
  assert.equal(row.path, null);
  assert.equal(original.result.trashed, false);
  assert.equal(drivePatches().length, 0);
  assert.deepEqual(setup.objects.get(thumbnailPath), webp);

  setup.control.corruptStorageWrite = false;
  setup.control.rejectDrivePatch = true;
  assert.deepEqual(await setup.ok(move, admin), { ok: true, pendingCleanup: true });
  assert.equal(row.path, stagedPath);
  assert.equal(row.stagedSupabasePath, null);
  assert.equal(row.driveId, driveId);
  assert.equal(original.result.trashed, false);
  const pending = (await setup.ok({ action: "state" }, admin)).photos[0];
  assert.equal(pending.driveCleanupPending, true);
  assert.equal(pending.storageLocation, "supabase");
  assert.deepEqual(new Uint8Array(await (await setup.get(pending.url)).arrayBuffer()), jpeg);

  setup.control.rejectDrivePatch = false;
  await setup.ok({ action: "settings", settings: { mode: "drive-only" } }, admin);
  setup.objects.set(stagedPath, changedJpeg);
  assert.equal((await setup.post(move, admin)).status, 409);
  assert.equal(drivePatches().length, 1);
  assert.equal(original.result.trashed, false);

  setup.objects.set(stagedPath, jpeg);
  await setup.ok(move, admin);
  assert.equal(row.driveId, null);
  assert.equal(row.driveCleanupChecksum, null);
  assert.equal(row.path, stagedPath);
  assert.equal(original.result.trashed, true);
  assert.deepEqual(setup.objects.get(thumbnailPath), webp);
  assert.deepEqual(drivePatches().map(call => call.trashed), [true, true]);
  assert.equal(setup.calls.filter(call => call.name === "storageWrite" && !call.thumbnail).length, 2);
  assert.equal(setup.calls.some(call => call.name === "driveDelete" || call.name === "storageRemove"), false);
});

test("removing one storage copy requires another matching original and preserves the album record", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  const singleSupabase = await finishOriginal(setup, admin, "supabase");
  const singleDrive = await finishOriginal(setup, admin, "drive-only");
  const remove = (row, provider) => ({ action: "remove-copy", id: row.id, provider });

  assert.equal((await setup.post(remove(singleSupabase, "supabase"), admin)).status, 409);
  assert.equal((await setup.post(remove(singleDrive, "drive"), admin)).status, 409);
  assert.equal((await setup.post(remove(singleDrive, "local"), admin)).status, 400);
  assert.equal(setup.objects.has(singleSupabase.path), true);
  assert.equal(setup.originals.get(singleDrive.driveId).result.trashed, false);

  const removingSupabase = await finishOriginal(setup, admin, "drive-copy");
  const removedSupabasePath = removingSupabase.path;
  const retainedDrive = setup.originals.get(removingSupabase.driveId);
  retainedDrive.data = changedJpeg;
  assert.equal((await setup.post(remove(removingSupabase, "supabase"), admin)).status, 502);
  assert.equal(setup.objects.has(removedSupabasePath), true);
  assert.equal(removingSupabase.mode, "drive-copy");
  retainedDrive.data = jpeg;
  await setup.ok(remove(removingSupabase, "supabase"), admin);
  assert.equal(setup.objects.has(removedSupabasePath), false);
  assert.equal(retainedDrive.result.trashed, false);
  assert.equal(removingSupabase.mode, "drive-only");
  assert.equal(removingSupabase.status, "approved");

  const removingDrive = await finishOriginal(setup, admin, "drive-copy");
  const retainedSupabasePath = removingDrive.path;
  const removedDrive = setup.originals.get(removingDrive.driveId);
  setup.objects.set(retainedSupabasePath, changedJpeg);
  assert.equal((await setup.post(remove(removingDrive, "drive"), admin)).status, 409);
  assert.equal(removedDrive.result.trashed, false);
  assert.equal(removingDrive.mode, "drive-copy");
  setup.objects.set(retainedSupabasePath, jpeg);
  await setup.ok(remove(removingDrive, "drive"), admin);
  assert.equal(removedDrive.result.trashed, true);
  assert.equal(removingDrive.mode, "supabase");
  assert.equal(removingDrive.status, "approved");
  assert.equal(removingDrive.path, retainedSupabasePath);
  assert.deepEqual(setup.objects.get(retainedSupabasePath), jpeg);

  const visible = (await setup.ok({ action: "state" }, admin)).photos;
  assert.deepEqual(visible.find(photo => photo.id === removingSupabase.id).storageLocation, "drive");
  assert.deepEqual(visible.find(photo => photo.id === removingDrive.id).storageLocation, "supabase");
  for (const row of [removingSupabase, removingDrive])
    assert.deepEqual(setup.objects.get(row.id + "/thumbnail/preview.webp"), webp);
  assert.equal(setup.calls.filter(call => call.name === "driveWrite").length, 2);
  assert.equal(setup.calls.some(call => call.name === "driveDelete"), false);
});

test("confirmed deletion revokes saved media and retries Drive Trash and Storage cleanup before deleting the row", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  const guest = { code: "ABCDEFGH" };
  const row = await finishOriginal(setup, admin, "drive-copy", guest);
  const { id, path, driveId } = row;
  const thumbnailPath = id + "/thumbnail/preview.webp";
  const original = setup.originals.get(driveId);
  const remove = { action: "delete", id, permanent: true };
  const pending = { ok: true, pendingCleanup: true };
  const { photos: [cachedGuest] } = await setup.ok({ action: "state", ...guest });
  const { photos: [cachedAdmin] } = await setup.ok({ action: "state" }, admin);
  const cleanupSteps = () => setup.calls.flatMap(call => {
    const action = call.args?.p_action;
    if (action?.startsWith("delete_")) return [action];
    return ["drivePatch", "driveDelete", "storageRemove"].includes(call.name) ? [call.name] : [];
  });

  assert.equal((await setup.post({ ...remove, ...guest })).status, 403);
  assert.equal((await setup.post(remove, { token: viewToken })).status, 403);
  assert.equal((await setup.post(remove, { token: inactiveToken })).status, 403);
  for (const request of [{ action: "delete", id }, { action: "trash", id }, { ...remove, permanent: "true" }]) {
    const response = await setup.post(request, admin);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "confirmation_required");
  }
  for (const action of ["trash-list", "restore-trash"]) {
    const response = await setup.post({ action, id }, admin);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "invalid_request");
  }
  assert.deepEqual(cleanupSteps(), []);

  setup.control.rejectDrivePatch = true;
  assert.deepEqual(await setup.ok(remove, admin), pending);
  assert.equal(original.result.trashed, false);
  assert.equal(row.trashDrivePending, true);
  assert.deepEqual(cleanupSteps(), ["delete_mark", "drivePatch"]);
  for (const cached of [cachedGuest, cachedAdmin]) {
    assert.equal((await setup.get(cached.url)).status, 404);
    assert.equal((await setup.get(cached.thumbnailUrl)).status, 404);
  }
  assert.equal((await setup.post({ action: "hide", id }, admin)).status, 404);
  assert.deepEqual((await setup.ok({ action: "state", ...guest })).photos, []);
  assert.deepEqual((await setup.ok({ action: "drive-scan" }, admin)).entries, []);
  const { photos: [deleting] } = await setup.ok({ action: "state" }, admin);
  assert.equal(deleting.id, id);
  assert.equal(deleting.deletePending, true);
  assert.equal(deleting.url, undefined);
  assert.notEqual(deleting.thumbnailUrl, cachedAdmin.thumbnailUrl);
  assert.deepEqual(new Uint8Array(await (await setup.get(deleting.thumbnailUrl)).arrayBuffer()), webp);
  assert.deepEqual(setup.objects.get(path), jpeg);
  assert.deepEqual(setup.objects.get(thumbnailPath), webp);

  setup.control.rejectDrivePatch = false;
  setup.control.rejectDeleteDriveDone = true;
  assert.deepEqual(await setup.ok(remove, admin), pending);
  assert.equal(original.result.trashed, true);
  assert.equal(row.trashDrivePending, true);
  assert.deepEqual(cleanupSteps().slice(2), ["delete_mark", "drivePatch", "delete_drive_done"]);

  setup.control.rejectDeleteDriveDone = false;
  setup.control.rejectRemoval = true;
  assert.deepEqual(await setup.ok(remove, admin), pending);
  assert.ok(setup.rows.has(id));
  assert.equal(row.trashDrivePending, false);
  assert.deepEqual(cleanupSteps().slice(5), ["delete_mark", "delete_drive_done", "storageRemove"]);
  assert.deepEqual(setup.objects.get(path), jpeg);
  assert.deepEqual(setup.objects.get(thumbnailPath), webp);

  setup.control.rejectRemoval = false;
  assert.deepEqual(await setup.ok(remove, admin), { ok: true });
  assert.deepEqual(cleanupSteps().slice(8), ["delete_mark", "storageRemove", "delete_finalize"]);
  assert.equal(setup.rows.has(id), false);
  assert.equal(setup.objects.has(path), false);
  assert.equal(setup.objects.has(thumbnailPath), false);
  assert.equal(setup.originals.get(driveId).result.trashed, true);
  assert.deepEqual(setup.calls.filter(call => call.name === "drivePatch").map(call => call.trashed), [true, true]);
  assert.deepEqual((await setup.ok({ action: "state" }, admin)).photos, []);
  assert.deepEqual((await setup.ok({ action: "state", ...guest })).photos, []);
  assert.deepEqual((await setup.ok({ action: "drive-scan" }, admin)).entries, []);
  assert.equal((await setup.get(deleting.thumbnailUrl)).status, 404);
  assert.deepEqual(await setup.ok(remove, admin), { ok: true });
  assert.deepEqual(cleanupSteps().slice(8), ["delete_mark", "storageRemove", "delete_finalize"]);

  original.result.trashed = false;
  const { entries: [externallyRestored] } = await setup.ok({ action: "drive-scan" }, admin);
  assert.equal(externallyRestored.status, "unmatched");
  assert.equal(externallyRestored.id, null);
  assert.equal((await setup.post({ action: "drive-sync", id, fileId: driveId }, admin)).status, 409);
  assert.deepEqual((await setup.ok({ action: "state" }, admin)).photos, []);
});

test("Storage-only deletion is retryable after an interrupted database delete", async () => {
  const setup = rig();
  const admin = { token: editToken };
  const { id, path } = await finishOriginal(setup, admin, "supabase");
  const thumbnailPath = id + "/thumbnail/preview.webp";
  const remove = { action: "delete", id, permanent: true };
  setup.control.rejectDeleteFinalize = true;
  assert.deepEqual(await setup.ok(remove, admin), { ok: true, pendingCleanup: true });
  assert.equal(setup.objects.has(path), false);
  assert.equal(setup.objects.has(thumbnailPath), false);
  const { photos: [deleting] } = await setup.ok({ action: "state" }, admin);
  assert.equal(deleting.id, id);
  assert.equal(deleting.deletePending, true);
  setup.control.rejectDeleteFinalize = false;
  assert.deepEqual(await setup.ok(remove, admin), { ok: true });
  assert.equal(setup.rows.has(id), false);
  assert.equal(setup.calls.some(call => call.name === "drivePatch" || call.name === "driveDelete"), false);
});

test("deletion removes private copies from interrupted moves and preserves other photos", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  const retired = await finishOriginal(setup, admin, "supabase");
  await setup.ok({ action: "settings", settings: { mode: "drive-copy" } }, admin);
  setup.control.rejectRemoval = true;
  const moveToDrive = { action: "move-photos", id: retired.id, provider: "drive" };
  assert.deepEqual(await setup.ok(moveToDrive, admin), { ok: true, pendingCleanup: true });
  setup.control.rejectRemoval = false;
  const staged = await finishOriginal(setup, admin, "drive-only");
  await setup.ok({ action: "settings", settings: { mode: "drive-copy" } }, admin);
  setup.control.corruptStorageWrite = true;
  const moveToSupabase = { action: "move-photos", id: staged.id, provider: "supabase" };
  assert.equal((await setup.post(moveToSupabase, admin)).status, 409);
  setup.control.corruptStorageWrite = false;
  const survivor = await finishOriginal(setup, admin, "supabase");

  for (const [row, path] of [[retired, retired.retiredPath], [staged, staged.stagedSupabasePath]]) {
    const thumbnailPath = row.id + "/thumbnail/preview.webp";
    assert.equal(setup.objects.has(path), true);
    assert.equal(setup.objects.has(thumbnailPath), true);
    await setup.ok({ action: "delete", id: row.id, permanent: true }, admin);
    assert.equal(setup.objects.has(path), false);
    assert.equal(setup.objects.has(thumbnailPath), false);
    assert.equal(setup.rows.has(row.id), false);
    assert.equal(setup.originals.get(row.driveId).result.trashed, true);
  }
  assert.deepEqual([...setup.rows.keys()], [survivor.id]);
  assert.deepEqual(setup.objects.get(survivor.path), jpeg);
  assert.deepEqual(setup.objects.get(survivor.id + "/thumbnail/preview.webp"), webp);
  assert.equal(setup.calls.some(call => call.name === "driveDelete"), false);
});

test("a storage plan requires capabilities and only accepts distinct enabled destinations", async () => {
  const setup = rig();
  const admin = { token: editToken };
  const storagePlan = { providers: ["disk", "supabase"], primary: "disk", approach: "copy-approval", targets: ["supabase"] };
  const save = patch => setup.post({ action: "settings", settings: { storagePlan: { ...storagePlan, ...patch } } }, admin);
  assert.equal((await setup.ok({ action: "state" }, admin)).directDisk, null);
  assert.equal((await save({})).status, 409);
  for (const patch of [
    { providers: ["disk", "disk"] }, { targets: ["disk"] }, { targets: ["drive"] },
    { approach: "keep" }, { targets: [] }, { primary: "drive" },
  ]) assert.equal((await save(patch)).status, 400);
  assert.equal((await save({ providers: ["supabase", "drive"], primary: "supabase", targets: ["drive"] })).status, 409);
  assert.equal(setup.prefs.storagePlan, undefined);
});

test("a signed Direct Disk upload URL cannot write after the household enters a closed stage", async () => {
  const setup = rig({ disk: true });
  const guest = { code: "ABCDEFGH" };
  await setup.ok({ action: "settings", settings: {
    uploadsAfterRsvp: false,
    storagePlan: { providers: ["disk"], primary: "disk", approach: "keep", targets: [] },
  } }, { token: editToken });
  const reserved = await setup.ok({ action: "reserve", ...guest, ...file });
  assert.equal(reserved.uploadType, "disk");
  setup.control.submitted.add(households.ABCDEFGH);
  assert.equal((await setup.put(reserved.uploadUrl, jpeg)).status, 403);
  assert.equal(setup.diskObjects.size, 0, "a closed stage prevents writes even with a previously signed URL");
  assert.equal(setup.rows.get(reserved.id).status, "reserved");
});

test("a signed Direct Disk upload can copy verified originals immediately to both other providers", async () => {
  const setup = rig({ disk: true }), admin = await linkDrive(setup), guest = { code: "ABCDEFGH" };
  const storagePlan = { providers: ["disk", "supabase", "drive"], primary: "disk",
    approach: "copy-upload", targets: ["supabase", "drive"] };
  assert.deepEqual((await setup.ok({ action: "state" }, admin)).directDisk, { label: "Private test folder" });
  await setup.ok({ action: "settings", settings: { storagePlan } }, admin);
  const upload = await setup.ok({ action: "reserve", ...guest, ...file });
  const { uploadUrl } = upload;
  const row = setup.rows.get(upload.id);
  const path = row.id + "/" + row.name;
  const thumbnail = row.id + "/thumbnail/preview.webp";
  assert.equal(upload.uploadType, "disk");
  assert.equal(upload.method, "PUT");
  assert.equal((await setup.put(uploadUrl, jpeg, { origin: "https://unexpected.example.invalid" })).status, 403);
  assert.equal((await setup.put(uploadUrl.slice(0, -1), jpeg)).status, 404);
  assert.equal((await setup.put(uploadUrl, jpeg, { type: "image/png" })).status, 400);
  assert.equal((await setup.put(uploadUrl, new Uint8Array(jpeg.length))).status, 422);
  assert.equal((await setup.put(uploadUrl, jpeg)).status, 200);
  assert.equal((await setup.put(uploadUrl, jpeg)).status, 200);
  assert.equal((await setup.put(uploadUrl, changedJpeg)).status, 409);
  assert.deepEqual(setup.diskObjects.get(path), jpeg);
  assert.equal(setup.originals.size, 0);
  assert.equal(setup.objects.size, 0);
  assert.equal((await setup.post({ action: "finish", code: "BCDEFGHJ", id: row.id })).status, 404);
  await setup.ok({ action: "finish", ...guest, id: row.id });
  assert.equal((await setup.put(uploadUrl, jpeg)).status, 409);
  assert.equal(row.status, "pending");
  assert.deepEqual(setup.objects.get(path), jpeg);
  assert.deepEqual(setup.originals.get(row.driveId).data, jpeg);
  assert.deepEqual(setup.diskObjects.get(thumbnail), webp);
  assert.equal(setup.objects.has(thumbnail), false);
  await setup.ok({ action: "finish", ...guest, id: row.id });
  assert.equal(setup.originals.size, 1);
  assert.equal((await setup.ok({ action: "state", ...guest })).photos.length, 0);
  await setup.ok({ action: "approve", id: row.id }, admin);
  const adminState = await setup.ok({ action: "state" }, admin);
  assert.deepEqual(adminState.photos[0].storageProviders, ["disk", "supabase", "drive"]);
  const guestPhoto = (await setup.ok({ action: "state", ...guest })).photos[0];
  assert.equal(guestPhoto.storageProviders, undefined);
  assert.deepEqual(new Uint8Array(await (await setup.get(guestPhoto.url)).arrayBuffer()), jpeg);
  assert.deepEqual(new Uint8Array(await (await setup.get(guestPhoto.thumbnailUrl)).arrayBuffer()), webp);
  setup.advance(3_601_000);
  assert.equal((await setup.put(uploadUrl, jpeg)).status, 404);
});

test("approval copies all selected verified originals and retries without adding a duplicate", async () => {
  const setup = rig({ disk: true }), admin = await linkDrive(setup);
  const storagePlan = { providers: ["disk", "supabase", "drive"], primary: "supabase",
    approach: "copy-approval", targets: ["drive", "disk"] };
  await setup.ok({ action: "settings", settings: { storagePlan } }, admin);
  const upload = await setup.ok({ action: "reserve", ...file }, admin);
  const row = setup.rows.get(upload.id);
  setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", id: row.id }, admin);
  assert.equal(row.status, "pending");
  assert.equal(setup.originals.size, 0);
  assert.equal(setup.diskObjects.size, 0);

  setup.control.corruptDiskWrite = true;
  const approve = { action: "approve", id: row.id };
  assert.equal((await setup.post(approve, admin)).status, 409);
  assert.equal(row.status, "pending");
  assert.deepEqual(row.storageState.copies, ["supabase", "drive"]);
  assert.deepEqual(row.storageState.staged, ["disk"]);
  setup.control.corruptDiskWrite = false;
  await setup.ok(approve, admin);
  await setup.ok(approve, admin);
  assert.equal(row.status, "approved");
  assert.equal(row.storageState.autoDone, true);
  assert.equal(setup.originals.size, 1);
  assert.equal(setup.calls.filter(call => call.name === "driveWrite").length, 1);
  assert.deepEqual(setup.diskObjects.get(upload.path), jpeg);
  assert.deepEqual(setup.objects.get(upload.path), jpeg);
});

test("approval moves originals only after verification and rechecks the destination before cleanup", async () => {
  const setup = rig({ disk: true }), admin = { token: editToken }, guest = { code: "ABCDEFGH" };
  const storagePlan = { providers: ["disk", "supabase"], primary: "supabase", approach: "move-approval", targets: ["disk"] };
  await setup.ok({ action: "settings", settings: { storagePlan } }, admin);
  const upload = await setup.ok({ action: "reserve", ...guest, ...file });
  const row = setup.rows.get(upload.id), thumbnail = row.id + "/thumbnail/preview.webp";
  setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", ...guest, id: row.id });
  const approve = { action: "approve", id: row.id };

  setup.control.rejectRemoval = true;
  assert.equal((await setup.post(approve, admin)).status, 503);
  assert.equal(row.status, "pending");
  assert.deepEqual(row.storageState.cleanup.remove, ["supabase"]);
  const inReview = (await setup.ok({ action: "state" }, admin)).photos[0];
  assert.deepEqual(inReview.storageCleanupProviders, ["supabase"]);
  assert.equal(inReview.storageCleanupDestination, "disk");
  assert.equal((await setup.ok({ action: "state", ...guest })).photos.length, 0);

  setup.control.rejectRemoval = false;
  setup.diskObjects.set(upload.path, changedJpeg);
  assert.equal((await setup.post(approve, admin)).status, 409);
  assert.deepEqual(setup.objects.get(upload.path), jpeg);
  setup.diskObjects.set(upload.path, jpeg);
  await setup.ok(approve, admin);
  assert.equal(row.status, "approved");
  assert.deepEqual(row.storageState.copies, ["disk"]);
  assert.equal(row.storageState.cleanup, null);
  assert.equal(setup.objects.has(upload.path), false);
  assert.deepEqual(setup.objects.get(thumbnail), webp);
  assert.equal((await setup.get((await setup.ok({ action: "state", ...guest })).photos[0].url)).status, 200);

  await setup.ok({ action: "delete", id: row.id, permanent: true }, admin);
  assert.equal(setup.diskObjects.has(upload.path), false);
  assert.equal(setup.objects.has(thumbnail), false);
  assert.equal(setup.rows.has(row.id), false);
});

test("manual moves to Direct Disk can adopt an existing Supabase original and retain its thumbnail", async () => {
  const setup = rig({ disk: true }), admin = { token: editToken };
  const row = await finishOriginal(setup, admin, "supabase");
  const path = row.path, thumbnail = row.id + "/thumbnail/preview.webp";
  row.name = "Legacy photo #1.jpg";
  const diskPath = row.id + "/original.jpg";
  const diskMove = { action: "move-photos", id: row.id, provider: "disk" };
  assert.equal((await setup.post(diskMove, { token: viewToken })).status, 403);
  const denied = await setup.post(diskMove, admin);
  assert.equal(denied.status, 409);
  assert.deepEqual(await denied.json(), { error: "storage_provider_disabled" });
  assert.equal(row.mode, "supabase");
  assert.equal(setup.diskObjects.size, 0);
  await setup.ok({ action: "settings", settings: { storagePlan: {
    providers: ["supabase", "disk"], primary: "supabase", approach: "keep", targets: [],
  } } }, admin);
  setup.control.rejectRemoval = true;
  assert.deepEqual(await setup.ok(diskMove, admin), { ok: true, pendingCleanup: true });
  assert.equal(row.storageState.cleanup.keep, "disk");
  await setup.ok({ action: "settings", settings: { storagePlan: {
    providers: ["supabase"], primary: "supabase", approach: "keep", targets: [],
  } } }, admin);
  setup.control.rejectRemoval = false;
  await setup.ok(diskMove, admin);
  assert.deepEqual(row.storageState.copies, ["disk"]);
  assert.deepEqual(setup.diskObjects.get(diskPath), jpeg);
  assert.deepEqual(setup.objects.get(thumbnail), webp);
  assert.equal(setup.objects.has(path), false);
  assert.equal((await setup.post({ action: "remove-copy", id: row.id, provider: "disk" }, admin)).status, 409);
  await setup.ok({ action: "move-photos", id: row.id, provider: "supabase" }, admin);
  assert.deepEqual(row.storageState.copies, ["supabase"]);
  assert.deepEqual(setup.objects.get(path), jpeg);
  assert.equal(setup.diskObjects.has(diskPath), false);
});

test("manual moves honor the enabled storage plan while reserved approvals and existing copies still work", async () => {
  const setup = rig();
  const admin = await linkDrive(setup);
  const savePlan = storagePlan => setup.ok({ action: "settings", settings: { storagePlan } }, admin);
  await savePlan({ providers: ["supabase", "drive"], primary: "supabase", approach: "copy-approval", targets: ["drive"] });
  const upload = await setup.ok({ action: "reserve", ...file }, admin);
  const row = setup.rows.get(upload.id);
  setup.objects.set(upload.path, jpeg);
  await setup.ok({ action: "finish", id: row.id }, admin);
  await savePlan({ providers: ["supabase"], primary: "supabase", approach: "keep", targets: [] });

  for (const action of [{ action: "move-photos", provider: "drive" }, { action: "drive-move" }]) {
    const denied = await setup.post({ ...action, id: row.id }, admin);
    assert.equal(denied.status, 409);
    assert.deepEqual(await denied.json(), { error: "storage_provider_disabled" });
  }
  assert.deepEqual(row.storageState.copies, ["supabase"]);
  assert.equal(setup.originals.size, 0);

  await setup.ok({ action: "approve", id: row.id }, admin);
  assert.deepEqual(row.storageState.copies, ["supabase", "drive"]);
  const id = row.driveId;
  await setup.ok({ action: "remove-copy", provider: "drive", id: row.id }, admin);
  assert.deepEqual(row.storageState.copies, ["supabase"]);
  assert.equal(setup.originals.get(id).result.trashed, true);
  assert.deepEqual(setup.objects.get(upload.path), jpeg);
});

test("Drive can be the initial provider and recover an unconfirmed upload before making a Direct Disk copy", async () => {
  const setup = rig({ disk: true }), admin = await linkDrive(setup), guest = { code: "ABCDEFGH" };
  const storagePlan = { providers: ["disk", "drive"], primary: "drive", approach: "copy-approval", targets: ["disk"] };
  await setup.ok({ action: "settings", settings: { storagePlan } }, admin);
  const upload = await setup.ok({ action: "reserve", ...guest, ...file });
  assert.equal(upload.uploadType, "drive");
  const row = setup.rows.get(upload.id);
  setup.uploadedDriveFile(setup.sessions.get(row.driveId), jpeg);
  const scan = await setup.ok({ action: "drive-scan" }, admin);
  assert.equal(scan.entries.find(entry => entry.id === row.id)?.status, "recoverable");
  await setup.ok({ action: "drive-sync", id: row.id, fileId: row.driveId }, admin);
  const finish = setup.calls.find(call => call.args?.p_action === "finish");
  assert.equal(finish.args.p_args.driveFolder, driveFolder.id);
  assert.equal(finish.args.p_args.driveId, row.driveId);
  assert.equal(row.status, "pending");
  assert.deepEqual(row.storageState.copies, ["drive"]);
  await setup.ok({ action: "approve", id: row.id }, admin);
  assert.deepEqual(row.storageState.copies, ["drive", "disk"]);
  assert.deepEqual(setup.diskObjects.get(row.id + "/" + row.name), jpeg);
  assert.deepEqual(setup.objects.get(row.id + "/thumbnail/preview.webp"), webp);
});
