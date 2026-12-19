import { corsHeaders, siteOrigin } from "../_shared/site-origin.ts";
import { readLimitedBody } from "../_shared/request-body.ts";
import { beginDriveDevice, createPhotoDrive, type DriveCredentials, DriveError, pollDriveDevice } from "../_shared/photo-drive.ts";
import { type createPhotoDisk, readPhotoDiskCapacity } from "./disk.ts";
import { makePhotoThumbnail, readPhotoMetadata } from "./thumbnail.ts";

type PhotoHandlerConfig = {
  createClient: typeof import("npm:@supabase/supabase-js@2.50.0").createClient;
  url?: string;
  serviceKey: unknown;
  origin?: string;
  additionalOrigins?: string;
  keyMaterial?: string;
  fetcher?: typeof fetch;
  clock?: () => number;
  makeThumbnail?: typeof makePhotoThumbnail;
  directDisk?: ReturnType<typeof createPhotoDisk>;
  supabaseMetricsUrl?: string;
  supabasePublicUrl?: string;
  supabaseRegion?: string;
  waitUntil?: (task: Promise<unknown>) => void;
};
type PhotoStream = ReadableStream<Uint8Array>;
type PhotoBytes = Uint8Array<ArrayBuffer>;
type PhotoOperation = { id: string; token: string; householdId?: string };
type AlbumViewer = { householdId: string | null; guest: boolean };
type AlbumPreferences = Record<keyof typeof defaultAlbumPreferences, boolean>;
type GalleryPreferences = {
  open: "home" | "all";
  order: "custom" | "alpha" | "recent";
  group: "both" | "album" | "day" | "none";
  sort: "taken" | "upload" | "approve";
  dir: "asc" | "desc";
  size: "small" | "medium" | "large";
  allow: boolean;
};
type AlbumView = { inherit: boolean; sort: GalleryPreferences["sort"] | "manual"; dir: GalleryPreferences["dir"]; dates: boolean };
type UploadPreferences = {
  guestConcurrency: 1 | 2 | 3;
  maxBytes: number;
  convertHeic: boolean;
  resizeOversized: boolean;
};
type PhotoComment = { id: string; text: string; createdAt: string; status: string };
type PhotoAttribution = Partial<Record<typeof displayFields[number], string | null>>;
type StoragePlan = { primary: string; providers: string[]; targets: string[]; approach: string };
type StorageState = {
  staged: string[];
  copies: string[];
  autoDone: boolean;
  cleanup?: { keep: string; remove: string[]; checksum: string } | null;
};
type PhotoSettings = {
  mode: string;
  storagePlan?: StoragePlan | null;
  driveFolder?: { id: string; name: string } | null;
  uploadPreferences?: Partial<UploadPreferences>;
  albumPreferences?: AlbumPreferences;
  galleryPreferences?: GalleryPreferences;
  albums?: { id: string; title: string; description: string; coverId: string | null; view?: AlbumView; photoIds?: string[] }[];
  maxPerHousehold: number;
};

// JSON returned by the service-only rsvp_photo_state RPC. Provider-specific
// references can be absent while a copy or cleanup is in progress.
type PhotoRow = PhotoAttribution & {
  id: string;
  name: string;
  type: string;
  size: number;
  path: string | null;
  mode: string;
  status: string;
  householdId: string | null;
  driveId: string | null;
  driveFolder: string | null;
  storagePlan: StoragePlan | null;
  storageState: StorageState;
  retiredPath?: string | null;
  stagedSupabasePath?: string | null;
  moveChecksum?: string | null;
  driveCleanupChecksum?: string | null;
  trashDrivePending?: boolean;
  trashedAt?: string | null;
  thumbnailSize?: number | null;
  uploadedAt: string;
  approvedAt?: string;
  albumIds?: string[];
  suggestedAlbumId?: string | null;
  comments?: PhotoComment[];
  displayMetadata?: PhotoAttribution & { showCaption?: boolean; comment?: string };
  metadataRevision?: number;
  captureChecked?: boolean;
  width?: number | null;
  height?: number | null;
};
type PhotoDrive = ReturnType<typeof createPhotoDrive>;
type StoredCredential = { iv: string; ciphertext: string };
type DriveSession = {
  link?: DriveCredentials;
  pending?: {
    user: string;
    credentials: DriveCredentials;
    attempt: Awaited<ReturnType<typeof beginDriveDevice>>;
    reconnect: boolean;
  };
};
type PhotoReadResults = {
  settings: PhotoSettings;
  credential: StoredCredential | null;
  guest_photographers: { photographers: unknown[]; primaryGuestId: string | null };
  list: PhotoRow[];
  row: PhotoRow | null;
  add_comment: { status: string };
  finish: PhotoRow | null;
  edit_metadata: PhotoRow | null;
} & Record<"lock" | "reserve_named" | "storage_update" | "storage_adopt" | "drive_ref" |
  "move_commit" | "move_ref" | "move_supabase_stage" | "move_supabase_commit" | "sync_finish" | "delete_mark", PhotoRow>;

const bucketName = "rsvp-photos";
const mib = 1024 * 1024;
const uploadByteLimits = [2, 4, 6, 8].map(value => value * mib);
const maxBytes = Math.max(...uploadByteLimits);
const defaultUploadPreferences: Readonly<UploadPreferences> = Object.freeze({
  guestConcurrency: 2, maxBytes, convertHeic: true, resizeOversized: true,
});
const uploadPreferenceValidators: Record<string, (value: unknown) => boolean> = {
  guestConcurrency: value => typeof value === "number" && [1, 2, 3].includes(value),
  maxBytes: value => typeof value === "number" && uploadByteLimits.includes(value),
  convertHeic: value => typeof value === "boolean",
  resizeOversized: value => typeof value === "boolean",
};
const bandwidthSampleSize = 256 * 1024;
const guestReceiptSeconds = 60 * 60;
const requestWindowMs = 60 * 1000;
const repairBatchSize = 5;
const repairMinAgeMs = 60 * 1000;
const reservationLifetimeMs = 24 * 60 * 60 * 1000;
const types: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const providers = ["disk", "supabase", "drive"];
const approaches = ["keep", "copy-approval", "copy-upload", "move-approval"];
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const codePattern = /^[A-HJ-NP-Z2-9]{8}$/;
const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const driveId = /^[A-Za-z0-9_-]{1,128}$/;
const encoder = new TextEncoder();
const encode64 = (bytes: PhotoBytes | ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode64 = (encoded: string) => Uint8Array.from(atob(encoded), value => value.charCodeAt(0));

class PhotoError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const invalid = () => new PhotoError(400, "invalid_request");
const forbidden = () => new PhotoError(403, "forbidden");
const missing = () => new PhotoError(404, "photo_not_found");
const unavailable = () => new PhotoError(503, "unavailable");
const conflict = () => new PhotoError(409, "conflict");
const thumbnailUnavailable = () => new PhotoError(422, "thumbnail_unavailable");
const bandwidthCleanupFailed = () => new PhotoError(503, "bandwidth_cleanup_failed");
const thumbnailPath = (id: string) => `${id}/thumbnail/preview.webp`;
const displayFields = ["householdName", "guestName", "takenAt"] as const;
const defaultAlbumPreferences = Object.freeze({
  albumsEnabled: true, allowSuggestions: true, allowCaptions: true, allowComments: false,
  requireCommentApproval: true, showPhotographer: false, allowDownloads: false, highlightNew: true,
});
const validId = (id: unknown): id is string => typeof id === "string" && uuid.test(id);
const validIds = (ids: unknown, max: number): ids is string[] => Array.isArray(ids) && ids.length <= max && ids.every(validId) &&
  new Set(ids.map(id => id.toLowerCase())).size === ids.length;
const validText = (s: unknown, max: number): s is string => typeof s === "string" && s.length <= max && !s.includes("\0");

function validAlbumPreferences(value: Record<string, unknown>) {
  const keys = Object.keys(defaultAlbumPreferences);
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => typeof value[key] === "boolean");
}

function validGalleryPreferences(value: GalleryPreferences) {
  return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 7 &&
    ["home", "all"].includes(value.open) && ["custom", "alpha", "recent"].includes(value.order) &&
    ["both", "album", "day", "none"].includes(value.group) && ["taken", "upload", "approve"].includes(value.sort) &&
    ["asc", "desc"].includes(value.dir) && ["small", "medium", "large"].includes(value.size) && typeof value.allow === "boolean";
}

function validAlbumView(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 4) return false;
  const view = value as AlbumView;
  return typeof view.inherit === "boolean" && typeof view.dates === "boolean" && ["asc", "desc"].includes(view.dir) &&
    ["taken", "upload", "approve", "manual"].includes(view.sort);
}

// Only the organizer routes below can change album membership and moderation.
function albumChange(action: string, body: Record<string, unknown>): [string, object] | undefined {
  const { id, title, description, coverId, photoIds, view, ids, albumIds, mode, direction, status } = body;
  switch (action) {
    case "save-album":
      if (id !== undefined && !validId(id) || !validText(title, 80) || !title.trim() ||
          !validText(description, 500) || !validIds(photoIds, 5000) || (view !== undefined && !validAlbumView(view)) ||
          coverId !== null && (!validId(coverId) || !photoIds.includes(coverId))) throw invalid();
      return ["save_album", { ...(id && { id }), title: title.trim(), description: description.trim(), coverId, photoIds,
        ...(view !== undefined && { view }) }];
    case "delete-album":
      if (!validId(id)) throw invalid();
      return ["delete_album", { id }];
    case "move-album":
      if (!validId(id) || (direction !== "up" && direction !== "down")) throw invalid();
      return ["move_album", { id, direction }];
    case "assign-albums":
      if (!validIds(ids, 5000) || !ids.length || !validIds(albumIds, 100) ||
          typeof mode !== "string" || !["add", "remove", "replace"].includes(mode) || !albumIds.length && mode !== "replace") throw invalid();
      return ["assign_albums", { ids, albumIds, mode }];
    case "moderate-comment":
      if (!validId(id) || (status !== "approved" && status !== "hidden")) throw invalid();
      return ["moderate_comment", { id, status }];
  }
}

function photoMetadataPatch(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
  const entries = Object.entries(input);
  if (!entries.length) throw invalid();
  return Object.fromEntries(entries.map(([field, value]) => {
    if (field === "showCaption" && typeof value === "boolean") return [field, value];
    if (field === "comment") {
      if (typeof value !== "string" || value.length > 1000) throw invalid();
      return [field, value.trim()];
    }
    if (!displayFields.some(name => name === field)) throw invalid();
    if (value === null) return [field, null];
    if (typeof value !== "string" || value.length > 120) throw invalid();
    if (field === "takenAt") {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/.test(value)) throw invalid();
      const date = new Date(value + "Z");
      if (!Number.isFinite(+date) || !date.toISOString().startsWith(value.slice(0, 16))) throw invalid();
      return [field, value];
    }
    return [field, value.trim() || null];
  }));
}

function validStoragePlan(plan: StoragePlan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan) || Object.keys(plan).length !== 4 ||
      !Array.isArray(plan.providers) || !Array.isArray(plan.targets) ||
      new Set(plan.providers).size !== plan.providers.length || new Set(plan.targets).size !== plan.targets.length ||
      !plan.providers.every(provider => providers.includes(provider)) || !plan.providers.includes(plan.primary) ||
      !plan.targets.every(provider => provider !== plan.primary && plan.providers.includes(provider))) return false;
  return approaches.includes(plan.approach) && (plan.approach === "keep" ? plan.targets.length === 0 :
    plan.approach === "move-approval" ? plan.targets.length === 1 : plan.targets.length > 0);
}

function validUploadPreferences(preferences: unknown) {
  if (!preferences || typeof preferences !== "object" || Array.isArray(preferences)) return false;
  const entries = Object.entries(preferences);
  return entries.length > 0 && entries.every(([field, value]) =>
    Object.hasOwn(uploadPreferenceValidators, field) && uploadPreferenceValidators[field](value));
}

function readUploadPreferences(settings: PhotoSettings) {
  const preferences = settings.uploadPreferences;
  return validUploadPreferences(preferences) ? { ...defaultUploadPreferences, ...preferences } : defaultUploadPreferences;
}

function photoMetricsEndpoint(value?: string) {
  if (!value) return null;
  try {
    const endpoint = new URL(value);
    if ((endpoint.protocol === "https:" || endpoint.protocol === "http:") &&
        !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash) return endpoint.href;
  } catch (_) {}
  return null;
}

function checkPhotoInput(body: { name: string; type: string; size: number }) {
  const { name, type, size } = body;
  if (typeof name !== "string" || !name.trim() || name.length > 160 || /[/\\\p{Cc}\p{Bidi_Control}]/u.test(name) ||
      !Object.hasOwn(types, type) || !Number.isSafeInteger(size) || size < 12 || size > maxBytes)
    throw invalid();
  return { type, size };
}

export async function verifyPhotoPrefix(stream: PhotoStream | null, type: string) {
  if (!stream) throw new PhotoError(422, "invalid_photo");
  const reader = stream.getReader();
  const prefix = new Uint8Array(12);
  let length = 0;
  try {
    while (length < prefix.length) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, prefix.length - length);
      prefix.set(chunk, length);
      length += chunk.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const signature = new TextDecoder("latin1").decode(prefix);
  const valid = length === prefix.length && (
    type === "image/jpeg" && prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff ||
    type === "image/png" && prefix.slice(0, 8).every((value, i) => value === [137,80,78,71,13,10,26,10][i]) ||
    type === "image/webp" && signature.startsWith("RIFF") && signature.slice(8) === "WEBP"
  );
  if (!valid) throw new PhotoError(422, "invalid_photo");
}

async function checkBandwidthSample(request: Request) {
  const declaredSize = request.headers.get("content-length");
  if (request.headers.get("content-type") !== "application/octet-stream" || !request.body ||
      (declaredSize !== null && declaredSize !== String(bandwidthSampleSize))) throw invalid();
  const reader = request.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > bandwidthSampleSize || value.some(byte => byte !== 0)) throw invalid();
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (size !== bandwidthSampleSize) throw invalid();
}

function makeBandwidthSample() {
  // Pad a one-pixel PNG with a valid comment chunk for providers that accept images only.
  const pixel = decode64("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==");
  const end = 12; // Empty IEND chunk.
  const bytes = new Uint8Array(bandwidthSampleSize);
  bytes.set(pixel.subarray(0, -end));
  bytes.set(pixel.subarray(-end), bandwidthSampleSize - end);
  const comment = bytes.subarray(pixel.byteLength - end, -end);
  const header = encoder.encode("tEXtComment\0");
  const chunk = new DataView(comment.buffer, comment.byteOffset, comment.byteLength);
  chunk.setUint32(0, comment.byteLength - 12);
  comment.set(header, 4);
  comment.fill(32, 4 + header.byteLength, -4);
  let crc = 0xffffffff;
  for (const byte of comment.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) && 0xedb88320);
  }
  chunk.setUint32(comment.byteLength - 4, crc ^ 0xffffffff);
  return bytes;
}

async function writeAndRemoveBandwidthSample({ write, remove }: { write(): Promise<unknown>; remove(): Promise<unknown> }) {
  try {
    await write();
  } finally {
    // A timeout can happen after the provider saves the object. Attempt removal either way.
    try { await remove(); } catch (_) {
      try { await remove(); } catch (_) { throw bandwidthCleanupFailed(); }
    }
  }
  return { ok: true, bytes: bandwidthSampleSize };
}

export function photoSharingHandler({ createClient, url: configuredUrl, serviceKey: configuredKey, origin, additionalOrigins = "",
  keyMaterial, fetcher = fetch, clock = Date.now, makeThumbnail = makePhotoThumbnail, directDisk,
  supabaseMetricsUrl, supabasePublicUrl, supabaseRegion, waitUntil = (_task) => {},
}: PhotoHandlerConfig) {
  const baseOptions = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: fetcher } };
  if (!configuredUrl || typeof configuredKey !== "string" || !configuredKey)
    throw new Error("Photo Sharing backend credentials are missing");
  const url = configuredUrl, serviceKey = configuredKey;
  const primary = siteOrigin(origin);
  const origins = new Set([primary, ...additionalOrigins.split(",").filter(Boolean).map(siteOrigin)]);
  const client = createClient(url, serviceKey, baseOptions);
  const bucket = client.storage.from(bucketName);
  let thumbnailQueue = Promise.resolve();
  let bandwidthSample: PhotoBytes | undefined;
  const metricsEndpoint = photoMetricsEndpoint(supabaseMetricsUrl);
  const publicEndpoint = photoMetricsEndpoint(supabasePublicUrl) || photoMetricsEndpoint(url);
  const hostedSupabase = supabaseRegion || (publicEndpoint && new URL(publicEndpoint).hostname.endsWith(".supabase.co"));
  const supabaseDeployment = metricsEndpoint ? "self-hosted" : hostedSupabase ? "cloud" : "unknown";
  const signingSource = keyMaterial || serviceKey;
  const key = (name: string, algo: string | HmacImportParams, usages: KeyUsage[]) => crypto.subtle.digest("SHA-256", encoder.encode(name + ":" + signingSource))
    .then(bytes => crypto.subtle.importKey("raw", bytes, algo, false, usages));
  const encryption = key("rsvp-photo-oauth", "AES-GCM", ["encrypt", "decrypt"]);
  const signing = key("rsvp-photo-media", { name: "HMAC", hash: "SHA-256" }, ["sign", "verify"]);
  const receiptSigning = key("rsvp-photo-guest-receipt", { name: "HMAC", hash: "SHA-256" }, ["sign", "verify"]);

  async function state<K extends keyof PhotoReadResults>(action: K, args?: object): Promise<PhotoReadResults[K]>;
  async function state(action: string, args?: object): Promise<unknown>;
  async function state(action: string, args: object = {}): Promise<unknown> {
    const { data, error } = await client.rpc("rsvp_photo_state", { p_action: action, p_args: args });
    if (error) {
      if (error.code === "PT403") throw forbidden();
      if (error.code === "PT404") throw missing();
      if (error.code === "PT409") throw new PhotoError(409, "conflict");
      if (error.code === "PT429") throw new PhotoError(429, "limit_reached");
      if (error.code === "PT413") throw new PhotoError(413, "photo_too_large");
      if (error.code === "PT400") throw invalid();
      throw unavailable();
    }
    return data;
  }

  async function readCredential(): Promise<{ stored: StoredCredential | null; data: DriveSession }> {
    const stored = await state("credential");
    if (!stored) return { stored: null, data: {} };
    try {
      const bytes = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decode64(stored.iv) }, await encryption, decode64(stored.ciphertext),
      );
      return { stored, data: JSON.parse(new TextDecoder().decode(bytes)) };
    } catch { throw unavailable(); }
  }

  async function writeCredential(previous: { stored: StoredCredential | null }, data: DriveSession, expectedDriveFolder?: string | null) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = data && await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, await encryption, encoder.encode(JSON.stringify(data)),
    );
    await state("credential", {
      expected: previous.stored,
      value: data ? { iv: encode64(iv), ciphertext: encode64(encrypted) } : null,
      ...(expectedDriveFolder !== undefined && { expectedDriveFolder }),
    });
  }

  async function getDrive() {
    const { data } = await readCredential();
    if (!data.link) throw new PhotoError(409, "drive_not_connected");
    return createPhotoDrive(data.link, { fetcher, clock });
  }

  async function driveProviderStatus() {
    const { data } = await readCredential();
    if (!data.link) return { status: "disconnected" };
    const folderId = (await state("settings")).driveFolder?.id;
    const drive = createPhotoDrive(data.link, { fetcher, clock });
    const [connection, usage] = await Promise.allSettled([
      folderId ? drive.getFolder(folderId) : drive.checkConnection(),
      drive.getStorageQuota(),
    ]);
    const quota = usage.status === "fulfilled" && usage.value ? { quota: usage.value } : {};
    if (connection.status === "fulfilled") {
      return folderId ? { status: "connected", folder: connection.value, ...quota } : { status: "choose-folder", ...quota };
    }
    const error = connection.reason;
    if (error instanceof DriveError) {
      if (["drive-not-connected", "drive-connection-invalid", "drive-device-client-invalid"].includes(error.reason))
        return { status: "reconnect" };
      if (error.reason === "drive-folder-invalid") return { status: "folder-unavailable", ...quota };
    }
    return { status: "unavailable", ...quota };
  }

  async function photoBucketUsage() {
    try {
      const { data, error } = await client.rpc("rsvp_photo_bucket_usage");
      if (!error && Number.isSafeInteger(data?.bytes) && data.bytes >= 0 &&
          Number.isSafeInteger(data?.objects) && data.objects >= 0) return { bytes: data.bytes, objects: data.objects };
    } catch (_) {}
    return null;
  }

  async function supabaseCapacity() {
    if (!metricsEndpoint) return null;
    try {
      const response = await fetcher(metricsEndpoint, { redirect: "error", signal: AbortSignal.timeout(5000) });
      return await readPhotoDiskCapacity(response, clock());
    } catch (_) { return null; }
  }

  async function providerStatus(body: { provider: string; check?: boolean }) {
    if (!providers.includes(body.provider) || Object.keys(body).some(field => !["action", "provider", "check"].includes(field)) ||
        (Object.hasOwn(body, "check") && (body.provider !== "disk" || typeof body.check !== "boolean"))) throw invalid();
    if (body.provider === "drive") return driveProviderStatus();
    if (body.provider === "disk")
      return directDisk ? directDisk.status(body.check === true) : {
        configured: false, writable: false, label: null, host: null, folder: null, availableBytes: null, checkedAt: null,
      };
    const [usage, availableBytes] = await Promise.all([photoBucketUsage(), supabaseCapacity()]);
    return { deployment: supabaseDeployment, usage, availableBytes };
  }

  function authenticatedViewer(request: Request) {
    const token = request.headers.get("authorization")?.replace(/^Bearer +/i, "");
    if (!jwt.test(token || "") || token === serviceKey) throw forbidden();
    return createClient(url, serviceKey, {
      ...baseOptions, global: { fetch: fetcher, headers: { Authorization: "Bearer " + token } },
    });
  }

  async function getAdmin(viewer: ReturnType<typeof authenticatedViewer>, edit: boolean): Promise<string> {
    const { data, error } = await viewer.rpc("admin_get_access");
    const level = data?.permissions?.sections?.settings;
    if (error || data?.state !== "active" || !uuid.test(data.user_id || "") ||
        !uuid.test(data.session_id || "") || level !== "edit" && (edit || level !== "view"))
      throw forbidden();
    return data.user_id;
  }

  async function getHousehold(request: Request, code: unknown): Promise<string> {
    if (typeof code !== "string" || !codePattern.test(code)) throw forbidden();
    const source = request.headers.get("x-real-ip") ||
      request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(source));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const limit = await client.rpc("guest_gateway_allow_request", {
      p_code: code, p_ip_hash: hash, p_action: "get_invitation_v2",
    });
    if (limit.error) throw unavailable();
    if (limit.data !== true) throw new PhotoError(429, "rate_limited");
    const { data, error } = await client.rpc("get_invitation_v2", { p_code: code });
    if (error) throw unavailable();
    if (data?.eventData?.event?.photos_enabled === false || !uuid.test(data?.household?.id || "")) throw forbidden();
    return data.household.id;
  }

  function drivePhoto(row: PhotoRow) {
    if (!row.driveId || !row.driveFolder) throw conflict();
    return {
      id: row.driveId, folderId: row.driveFolder, photoId: row.id,
      name: row.name, type: row.type, size: row.size,
    };
  }

  async function storageFetch(row: Pick<PhotoRow, "size" | "path">, { repair = false } = {}) {
    if (!row.path) throw missing();
    const path = row.path.split("/").map(encodeURIComponent).join("/");
    const response = await fetcher(url + "/storage/v1/object/authenticated/" + bucketName + "/" + path, {
      headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
      redirect: "error", signal: AbortSignal.timeout(repair ? 12000 : 45000),
    });
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) !== row.size) {
      await response.body?.cancel().catch(() => {});
      if (repair && response.status === 404) throw missing();
      if (response.status >= 500 || [401, 403, 429].includes(response.status)) throw unavailable();
      throw new PhotoError(422, "invalid_photo");
    }
    return response.body;
  }

  async function originalBytes(stream: PhotoStream, row: PhotoRow) {
    const reader = stream.getReader();
    const result = new Uint8Array(row.size);
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!(value instanceof Uint8Array) || value.byteLength > result.length - length)
          throw new PhotoError(422, "invalid_photo");
        result.set(value, length);
        length += value.byteLength;
      }
      if (length !== result.length) throw new PhotoError(422, "invalid_photo");
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    await verifyPhotoPrefix(new Response(result).body, row.type);
    return result;
  }

  async function checksum(bytes: PhotoBytes) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async function supabaseChecksum(row: PhotoRow, path: string | null | undefined) {
    const stream = await storageFetch({ path: path ?? null, size: row.size });
    return checksum(await originalBytes(stream, row));
  }

  function diskPath(row: PhotoRow) {
    const name = /^[A-Za-z0-9][A-Za-z0-9._-]{0,249}$/.test(row.name) ? row.name : `original.${types[row.type]}`;
    return `${row.id}/${name}`;
  }

  const plannedPath = (row: PhotoRow) => row.path || diskPath(row);
  const thumbnailOnDisk = (row: PhotoRow) => row.storagePlan?.primary === "disk";
  const diskUnavailable = () => new PhotoError(409, "disk_unavailable");

  async function diskReady() {
    if (!directDisk) return false;
    try { return await directDisk.available(); } catch (_) { return false; }
  }

  function requireDisk() {
    if (!directDisk) throw diskUnavailable();
    return directDisk;
  }

  function enabledStorageProviders(settings: PhotoSettings) {
    return settings.storagePlan?.providers ||
      (settings.mode === "drive-only" ? ["drive"] : settings.mode === "drive-copy" ? ["supabase", "drive"] : ["supabase"]);
  }

  function isCommittedMoveCleanup(row: PhotoRow, provider: string) {
    if (row.mode === "planned") return row.storageState.cleanup?.keep === provider;
    return provider === "drive" && Boolean(row.retiredPath) ||
      provider === "supabase" && Boolean(row.driveCleanupChecksum);
  }

  async function testBandwidth(request: Request, query: URLSearchParams) {
    const provider = query.get("bandwidth");
    if (query.size !== 1 || !provider || !providers.includes(provider)) throw invalid();
    await getAdmin(authenticatedViewer(request), true);
    const settings = await state("settings");
    if (!enabledStorageProviders(settings).includes(provider)) throw conflict();
    await checkBandwidthSample(request);

    const sample = bandwidthSample ??= makeBandwidthSample();
    const id = crypto.randomUUID();
    const type = "image/png";
    let target;
    if (provider === "drive") {
      const folderId = settings.driveFolder?.id;
      if (!folderId) throw new PhotoError(409, "drive_folder_required");
      target = await (await getDrive()).bandwidthTarget({ folderId, photoId: id, type, body: sample });
    } else if (provider === "disk") {
      const disk = requireDisk();
      if (!await diskReady()) throw diskUnavailable();
      const path = "probe/" + id;
      target = { write: () => disk.write(path, sample), remove: () => disk.remove(path) };
    } else {
      const path = `bandwidth/${id}.png`;
      target = {
        async write() {
          const { error } = await bucket.upload(path, sample, { contentType: type, upsert: false });
          if (error) throw unavailable();
        },
        async remove() {
          const { error } = await bucket.remove([path]);
          if (error) throw bandwidthCleanupFailed();
        },
      };
    }
    const job = writeAndRemoveBandwidthSample(target);
    // Keep provider cleanup running if the browser closes after submitting the sample.
    try { waitUntil(job.catch(() => {})); } catch (_) {}
    return job;
  }

  async function plannedRead(row: PhotoRow, provider: string) {
    if (provider === "disk") return requireDisk().read(diskPath(row), row.size);
    if (provider === "supabase") return storageFetch({ path: plannedPath(row), size: row.size });
    return (await (await getDrive()).readPhoto(drivePhoto(row))).stream;
  }

  async function media(row: PhotoRow) {
    if (row.mode === "planned") {
      let lastError;
      for (const provider of row.storageState.copies) {
        try { return await plannedRead(row, provider); } catch (error) { lastError = error; }
      }
      throw lastError || missing();
    }
    if (row.mode === "drive-only") {
      try {
        return (await (await getDrive()).readPhoto(drivePhoto(row))).stream;
      } catch (error) {
        if (!row.retiredPath) throw error;
        return storageFetch({ path: row.retiredPath, size: row.size });
      }
    }
    return storageFetch(row);
  }

  function readThumbnail(row: PhotoRow) {
    if (!row.thumbnailSize) throw missing();
    const path = thumbnailPath(row.id);
    return thumbnailOnDisk(row) ? requireDisk().read(path, row.thumbnailSize) :
      storageFetch({ path, size: row.thumbnailSize });
  }

  async function buildThumbnail(row: PhotoRow, operation: PhotoOperation, {
    readOriginal = () => media(row), backfillDimensions = false,
  }: { readOriginal?: () => PhotoStream | null | Promise<PhotoStream>; backfillDimensions?: boolean } = {}) {
    if (row.status === "reserved") throw conflict();
    const path = thumbnailPath(row.id);
    let size;
    if (row.thumbnailSize) {
      try {
        const stream = await readThumbnail(row);
        await stream.cancel().catch(() => {});
        size = row.thumbnailSize;
      } catch (_) {
        // Regenerate if an existing derivative is unavailable.
      }
    }
    if (size && row.captureChecked !== false && !(backfillDimensions && row.width === null)) return;
    const original = await readOriginal();
    if (!original) throw thumbnailUnavailable();
    let bytes, takenAt, width, height;
    try {
      if (size) ({ takenAt, width, height } = await readPhotoMetadata(original, row));
      else ({ bytes, takenAt, width, height } = await makeThumbnail(original, row));
    } catch (_) {
      throw thumbnailUnavailable();
    } finally {
      if (!original.locked) await original.cancel().catch(() => {});
    }
    if (!size) {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12 || bytes.byteLength > 524288) throw thumbnailUnavailable();
      if (thumbnailOnDisk(row)) await requireDisk().write(path, bytes);
      else {
        const { error } = await bucket.upload(path, bytes, { contentType: "image/webp", upsert: true });
        if (error) throw unavailable();
      }
      size = bytes.byteLength;
    }
    await state("thumbnail_ready", { ...operation, size, takenAt, width, height });
  }

  async function finishThumbnail(row: PhotoRow, operation: PhotoOperation) {
    try { await buildThumbnail(row, operation); } catch (_) {
      // The verified original remains available and organizers can retry generation.
    }
  }

  function queueThumbnail(id: string) {
    // Finish requests share one decoder per worker. Each thumbnail takes a fresh
    // lease after the verified original has been committed and unlocked.
    thumbnailQueue = thumbnailQueue.then(() => withPhotoOperation(id, async (row, operation) => {
      if (row.status !== "reserved" && !row.trashedAt && !row.thumbnailSize) await buildThumbnail(row, operation);
    })).catch(() => {
      // A missing derivative remains available for the organizer's backfill.
    });
    try { waitUntil(thumbnailQueue); } catch (_) {
      // Background work cannot change the result of the completed upload.
    }
  }

  async function signedMediaUrl(id: string, expiry: number, audience: string, albumViewer?: AlbumViewer) {
    const parts = [id, expiry, audience];
    if (albumViewer) parts.push(albumViewer.householdId ?? "sample");
    const payload = parts.join(".");
    const signature = encode64(await crypto.subtle.sign("HMAC", await signing, encoder.encode(payload)));
    return "/functions/v1/photo-sharing?media=" + encodeURIComponent(payload + "." + signature);
  }

  async function photoSummary(row: PhotoRow, audience: string, albumViewer?: AlbumViewer, preferences: AlbumPreferences = defaultAlbumPreferences) {
    const expiry = Math.floor(clock() / 1000) + 300;
    const guest = audience !== "admin";
    const deletePending = Boolean(row.trashedAt);
    const [url, thumbnailUrl] = await Promise.all([
      deletePending ? null : signedMediaUrl(row.id, expiry, audience, albumViewer),
      row.thumbnailSize && !(deletePending && guest)
        ? signedMediaUrl(row.id, expiry, deletePending ? "admin-delete-thumb" : audience + "-thumb", albumViewer) : null,
    ]);
    const summary = {
      ...(row.approvedAt && { approvedAt: row.approvedAt }),
      ...((!guest || preferences.albumsEnabled) && { albumIds: row.albumIds || [] }),
      ...((!guest || preferences.allowComments) && { comments: (row.comments || [])
        .filter(note => !guest || note.status === "approved")
        .map(({ id, text, createdAt, status }) => ({ id, text, createdAt, ...(!guest && { status }) })) }),
      id: row.id, name: guest ? `photo-${row.id.slice(0, 8)}.${types[row.type]}` : row.name,
      type: row.type, size: row.size, mode: row.mode,
      status: row.status, uploadedAt: row.uploadedAt, source: row.mode === "drive-only" ? "drive" : "local",
      ...(url && { url }), ...(thumbnailUrl && { thumbnailUrl }),
    };
    const overrides = row.displayMetadata || {};
    const attribution: PhotoAttribution = {};
    for (const field of displayFields) {
      if (Object.hasOwn(overrides, field)) {
        if (overrides[field] !== null || !guest) attribution[field] = overrides[field];
      } else if (row[field]) attribution[field] = row[field];
    }
    if (guest && (row.status !== "approved" || deletePending)) throw missing();
    if (guest) {
      const firstName = preferences.showPhotographer && attribution.guestName?.trim().split(/\s+/)[0];
      return {
        ...summary,
        attribution: { ...(firstName && { guestName: firstName }), ...(attribution.takenAt && { takenAt: attribution.takenAt }) },
        ...(preferences.allowCaptions && overrides.showCaption !== false && overrides.comment && { comment: overrides.comment }),
        ...(preferences.allowDownloads && { downloadUrl: await signedMediaUrl(row.id, expiry, audience + "-download", albumViewer) }),
      };
    }
    const storageProviders = row.mode === "planned" ? row.storageState.copies :
      row.mode === "drive-only" ? ["drive"] :
      row.mode === "drive-copy" && ["approved", "hidden"].includes(row.status) && row.driveId ? ["supabase", "drive"] : ["supabase"];
    const cleanup = row.mode === "planned" && row.storageState.cleanup;
    const storageLocation = storageProviders.includes("supabase") ?
      (storageProviders.includes("drive") ? "supabase-and-drive" : "supabase") :
      (storageProviders.includes("drive") ? "drive" : "local");
    return {
      ...summary, householdId: row.householdId, storageLocation, storageProviders, showCaption: overrides.showCaption !== false,
      suggestedAlbumId: row.suggestedAlbumId ?? null,
      ...attribution,
      ...(Object.hasOwn(row, "width") && { width: row.width, height: row.height }),
      ...(Number.isInteger(row.metadataRevision) && { metadataRevision: row.metadataRevision, comment: overrides.comment || "" }),
      ...(typeof row.captureChecked === "boolean" && { captureChecked: row.captureChecked }),
      ...(row.retiredPath && { movePendingCleanup: true }),
      ...(row.driveCleanupChecksum && { driveCleanupPending: true }),
      ...(cleanup && { storageCleanupProviders: cleanup.remove, storageCleanupDestination: cleanup.keep }),
      ...(deletePending && { deletePending: true }),
    };
  }

  async function serveMedia(request: Request) {
    const token = new URL(request.url).searchParams.get("media") || "";
    const parts = token.split(".");
    const [id, expiry, audience] = parts;
    const albumViewer = /^(guest|preview)(-thumb|-download)?$/.test(audience);
    const guest = albumViewer && audience.startsWith("guest");
    const download = albumViewer && audience.endsWith("-download");
    const deletionThumbnail = audience === "admin-delete-thumb";
    const scope = albumViewer ? parts[3] : undefined;
    const signature = parts[parts.length - 1];
    if (parts.length !== (albumViewer ? 5 : 4) || token.length > 160 ||
        !uuid.test(id) || !/^\d{10}$/.test(expiry) || Number(expiry) <= clock() / 1000 ||
        (albumViewer ? !uuid.test(scope || "") && (guest || scope !== "sample") :
          !["admin", "admin-thumb", "admin-delete-thumb"].includes(audience)) ||
        !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
        !await crypto.subtle.verify("HMAC", await signing, decode64(signature), encoder.encode(parts.slice(0, -1).join("."))))
      throw missing();
    const row = await state("row", { id, ...(deletionThumbnail && { includeDeleting: true }) });
    if (!row || row.status === "reserved" || Boolean(row.trashedAt) !== deletionThumbnail) throw missing();
    // Recheck the household's stage for both images and thumbnails signed before submission.
    if (albumViewer && (row.status !== "approved" ||
        await state("album_access", { householdId: scope === "sample" ? null : scope, guest }) !== true)) throw missing();
    const thumbnail = audience.endsWith("-thumb");
    if (download && (await state("settings")).albumPreferences?.allowDownloads !== true) throw missing();
    if (thumbnail && !row.thumbnailSize) throw missing();
    const size = thumbnail ? row.thumbnailSize : row.size;
    const stream = thumbnail ? await readThumbnail(row) : await media(row);
    const origin = request.headers.get("origin");
    return new Response(stream, {
      headers: {
        ...(origin && origins.has(origin) ? { "Access-Control-Allow-Origin": origin } : {}),
        "Vary": "Origin",
        ...(download && { "Content-Disposition": `attachment; filename="photo-${row.id.slice(0, 8)}.${types[row.type]}"` }),
        "Content-Type": thumbnail ? "image/webp" : row.type, "Content-Length": String(size), "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  async function requireGuestUploads(householdId: string | null) {
    if (householdId && await state("upload_access", { householdId, guest: true }) !== true) throw forbidden();
  }

  const receiptPayload = (id: string, household: string, code: string, expiry: string | number) => encoder.encode(`${id}.${household}.${code}.${expiry}`);

  async function issueGuestReceipt(id: string, household: string, code: string) {
    const expiry = Math.floor(clock() / 1000) + guestReceiptSeconds;
    const signature = await crypto.subtle.sign("HMAC", await receiptSigning, receiptPayload(id, household, code, expiry));
    return `${expiry}.${encode64(signature)}`;
  }

  async function verifyGuestReceipt(ticket: unknown, id: string, household: string, code: string) {
    if (typeof ticket !== "string" || ticket.length !== 55) return false;
    const [expiry, signature] = ticket.split(".");
    return /^\d{10}$/.test(expiry) && Number(expiry) > clock() / 1000 &&
      /^[A-Za-z0-9+/]{43}=$/.test(signature || "") &&
      await crypto.subtle.verify("HMAC", await receiptSigning, decode64(signature), receiptPayload(id, household, code, expiry));
  }

  async function reserve(body: {
    name: string; size: number; type: string; code: string; photographerId?: string; albumId?: string;
  }, householdId: string | null, adminId: string | null) {
    const photo = checkPhotoInput(body);
    const { photographerId } = body;
    if (Object.hasOwn(body, "albumId") && (!householdId || !validId(body.albumId))) throw invalid();
    if (Object.hasOwn(body, "photographerId") && (!householdId || typeof photographerId !== "string" || !uuid.test(photographerId)))
      throw invalid();
    const [settings] = await Promise.all([state("settings"), requireGuestUploads(householdId)]);
    if (photo.size > readUploadPreferences(settings).maxBytes) throw new PhotoError(413, "photo_too_large");
    const plan = settings.storagePlan;
    const id = crypto.randomUUID(), mode = plan ? "planned" : settings.mode;
    const provider = plan?.primary || (mode === "drive-only" ? "drive" : "supabase");
    const usesDrive = plan ? plan.providers.includes("drive") : mode !== "supabase";
    const folder = usesDrive ? settings.driveFolder?.id : null;
    if (usesDrive && !folder) throw new PhotoError(409, "drive_folder_required");
    const target = { id, householdId, adminId, mode, driveId: null, driveFolder: folder, ...photo,
      ...(plan && { storagePlan: plan }), ...(photographerId && { photographerId }),
      ...(body.albumId && { albumId: body.albumId }) };
    const receipt = householdId ? { receiptToken: await issueGuestReceipt(id, householdId, body.code) } : {};
    if (provider === "drive") {
      const drive = await getDrive();
      const reserved = await state("reserve_named", { ...target, driveId: await drive.reserveFileId() });
      const session = await drive.createUploadSession(drivePhoto(reserved));
      if (!session.url) throw new PhotoError(409, "conflict");
      return { id, uploadUrl: session.url, method: "PUT", headers: { "Content-Type": photo.type }, uploadType: "drive", ...receipt };
    }
    if (provider === "disk") {
      if (!await diskReady()) throw diskUnavailable();
      await state("reserve_named", target);
      const payload = `${id}.${Math.floor(clock() / 1000) + 3600}`;
      const signature = encode64(await crypto.subtle.sign("HMAC", await signing, diskTicketPayload(payload)));
      return { id, uploadUrl: "/functions/v1/photo-sharing?upload=" + encodeURIComponent(payload + "." + signature),
        method: "PUT", headers: { "Content-Type": photo.type }, uploadType: "disk", ...receipt };
    }
    const reserved = await state("reserve_named", target);
    const path = plan ? plannedPath(reserved) : reserved.path;
    if (!path) throw unavailable();
    const { data, error } = await bucket.createSignedUploadUrl(path, { upsert: false });
    if (error || !data?.token) throw unavailable();
    return { id, bucket: bucketName, path, token: data.token, uploadType: "supabase", ...receipt };
  }

  const diskTicketPayload = (payload: string) => encoder.encode("rsvp-disk-upload:" + payload);

  async function uploadToDisk(request: Request) {
    const ticket = new URL(request.url).searchParams.get("upload") || "";
    const [id, expiry, signature, extra] = ticket.split(".");
    if (extra !== undefined || ticket.length > 100 || !uuid.test(id || "") || !/^\d{10}$/.test(expiry || "") ||
        Number(expiry) <= clock() / 1000 || !/^[A-Za-z0-9+/]{43}=$/.test(signature || "") ||
        !await crypto.subtle.verify("HMAC", await signing, decode64(signature), diskTicketPayload(id + "." + expiry)))
      throw missing();
    return withPhotoOperation(id, async (row, operation) => {
      if (row.mode !== "planned" || row.storagePlan?.primary !== "disk" || row.status !== "reserved" || row.trashedAt)
        throw conflict();
      await requireGuestUploads(row.householdId);
      const declaredSize = request.headers.get("content-length");
      if (request.headers.get("content-type") !== row.type || !request.body ||
          declaredSize !== null && declaredSize !== String(row.size)) throw invalid();
      const body = await originalBytes(request.body, row), hash = await checksum(body);
      if (!row.storageState.copies.includes("disk")) {
        await requireDisk().write(diskPath(row), body);
        await verifyStored(row, "disk", hash);
        await writeStorageState(row, operation, {
          copies: ["disk"], staged: row.storageState.staged.filter(provider => provider !== "disk"),
        });
      } else await verifyStored(row, "disk", hash);
      return { ok: true };
    });
  }

  async function approval(row: PhotoRow, revision: { expectedRevision?: number }) {
    if (row.status !== "pending") return;
    if (row.mode === "drive-copy") {
      const drive = await getDrive();
      if (!row.driveId) {
        row = await state("drive_ref", { id: row.id, driveId: await drive.reserveFileId(), driveFolder: row.driveFolder });
        if (!row) throw missing();
      }
      const stream = await storageFetch(row);
      try {
        await drive.putPhoto({ ...drivePhoto(row), body: stream });
      } finally {
        if (!stream.locked) await stream.cancel().catch(() => {});
      }
      if (!await state("approve", { id: row.id, ...revision })) {
        await drive.trashPhoto(drivePhoto(row));
        throw missing();
      }
    } else if (!await state("approve", { id: row.id, ...revision })) {
      throw missing();
    }
  }

  async function withPhotoOperation<T>(id: string, run: (row: PhotoRow, operation: PhotoOperation) => Promise<T>) {
    const operation = { id, token: crypto.randomUUID() };
    const row = await state("lock", operation);
    try {
      return await run(row, operation);
    } finally {
      await state("unlock", operation).catch(() => {});
    }
  }

  function writeStorageState(row: PhotoRow, operation: PhotoOperation, patch: Partial<StorageState>, drive: Partial<Pick<PhotoRow, "driveId" | "driveFolder">> = {}) {
    return state("storage_update", { ...operation, storageState: { ...row.storageState, ...patch }, ...drive });
  }

  async function verifyStored(row: PhotoRow, provider: string, hash: string) {
    if (provider === "drive") {
      await (await getDrive()).verifyCopy(drivePhoto(row), hash);
      return;
    }
    if (await checksum(await originalBytes(await plannedRead(row, provider), row)) !== hash) throw conflict();
  }

  async function copyOriginal(row: PhotoRow, operation: PhotoOperation, provider: string, bytes: PhotoBytes, hash: string) {
    if (row.storageState.copies.includes(provider)) {
      await verifyStored(row, provider, hash);
      return row;
    }
    const staged = row.storageState.staged.includes(provider) ? row.storageState.staged : [...row.storageState.staged, provider];
    if (provider === "drive") {
      const drive = await getDrive();
      if (!row.driveId) {
        const folder = row.driveFolder || (await state("settings")).driveFolder?.id;
        if (!folder) throw new PhotoError(409, "drive_folder_required");
        await drive.getFolder(folder);
        row = await writeStorageState(row, operation, { staged }, { driveFolder: folder, driveId: await drive.reserveFileId() });
      }
      await drive.putVerifiedCopy({ ...drivePhoto(row), body: bytes });
    } else {
      if (!row.storageState.staged.includes(provider)) row = await writeStorageState(row, operation, { staged });
      if (provider === "disk") await requireDisk().write(diskPath(row), bytes);
      else {
        const { error } = await bucket.upload(plannedPath(row), bytes, { contentType: row.type, upsert: false });
        // A retry may encounter the exact private object written before an interrupted RPC.
        if (error) {
          try { await verifyStored(row, provider, hash); } catch (_) { throw unavailable(); }
        }
      }
      await verifyStored(row, provider, hash);
    }
    return writeStorageState(row, operation, {
      copies: [...row.storageState.copies, provider], staged: row.storageState.staged.filter(id => id !== provider),
    });
  }

  async function deleteStoredOriginal(row: PhotoRow, provider: string, hash: string) {
    if (provider === "disk") await requireDisk().remove(diskPath(row));
    else if (provider === "drive") await (await getDrive()).trashPhoto(drivePhoto(row), { checksum: hash });
    else {
      const { error } = await bucket.remove([plannedPath(row)]);
      if (error) throw unavailable();
    }
  }

  async function finishCleanup(row: PhotoRow, operation: PhotoOperation) {
    const intent = row.storageState.cleanup;
    if (!intent) return row;
    await verifyStored(row, intent.keep, intent.checksum);
    for (const provider of intent.remove) {
      if (!row.storageState.cleanup) throw conflict();
      await deleteStoredOriginal(row, provider, intent.checksum);
      const remove = row.storageState.cleanup.remove.filter(id => id !== provider);
      row = await writeStorageState(row, operation, {
        copies: row.storageState.copies.filter(id => id !== provider), cleanup: remove.length ? { ...intent, remove } : null,
      }, provider === "drive" ? { driveId: null } : {});
    }
    return row;
  }

  async function retainCopy(row: PhotoRow, operation: PhotoOperation, keep: string, remove: string[], { create = false, autoDone = false } = {}) {
    if (row.storageState.cleanup) {
      const intent = row.storageState.cleanup;
      if (intent.keep !== keep || intent.remove.some(id => !remove.includes(id))) throw conflict();
      await finishCleanup(row, operation);
      return;
    }
    const bytes = await originalBytes(await media(row), row), hash = await checksum(bytes);
    await buildThumbnail(row, operation, { readOriginal: () => new Response(bytes).body });
    if (create) row = await copyOriginal(row, operation, keep, bytes, hash);
    else await verifyStored(row, keep, hash);
    if (!remove.length) {
      if (autoDone && !row.storageState.autoDone) await writeStorageState(row, operation, { autoDone: true });
      return;
    }
    // Publish the verified survivor and a durable cleanup intent before deleting any original.
    row = await writeStorageState(row, operation, {
      copies: [keep, ...row.storageState.copies.filter(id => id !== keep)],
      autoDone: autoDone || row.storageState.autoDone, cleanup: { keep, remove, checksum: hash },
    });
    await finishCleanup(row, operation);
  }

  async function plannedTransfer(row: PhotoRow, operation: PhotoOperation, action: string, provider: string) {
    if (row.status === "reserved") throw conflict();
    const removing = action === "remove-copy";
    const copies = row.storageState.copies, intent = row.storageState.cleanup;
    const destination = removing ? intent?.keep || copies.find(id => id !== provider) : provider;
    const removal = removing ? copies.filter(id => id === provider) : copies.filter(id => id !== provider);
    if (!destination || removing && intent && (intent.keep === provider || intent.remove.length !== 1 || !intent.remove.includes(provider)))
      throw conflict();
    if (!intent && (removing && !removal.length || !removing && copies.length === 1 && copies[0] === destination))
      return { ok: true };
    try {
      await retainCopy(row, operation, destination, removal, { create: !removing });
      return { ok: true };
    } catch (error) {
      const latest = await state("row", { id: row.id });
      if (!latest?.storageState?.cleanup || latest.storageState.cleanup.keep !== destination) throw error;
      return { ok: true, pendingCleanup: true };
    }
  }

  async function runPlannedCopies(row: PhotoRow, operation: PhotoOperation) {
    if (!row.storagePlan) throw conflict();
    const bytes = await originalBytes(await media(row), row), hash = await checksum(bytes);
    for (const provider of row.storagePlan.targets) row = await copyOriginal(row, operation, provider, bytes, hash);
    return writeStorageState(row, operation, { autoDone: true });
  }

  async function plannedFinish(row: PhotoRow, operation: PhotoOperation, recovery: object, { verifiedSource = false } = {}) {
    const plan = row.storagePlan;
    if (!plan) throw conflict();
    const provider = plan.primary;
    if (!row.storageState.copies.includes(provider)) {
      if (!verifiedSource) await originalBytes(await plannedRead(row, provider), row);
      row = await writeStorageState(row, operation, {
        copies: [provider], staged: row.storageState.staged.filter(id => id !== provider),
      });
    }
    if (plan.approach === "copy-upload" && !row.storageState.autoDone)
      row = await runPlannedCopies(row, operation);
    return state("finish", { ...operation, ...recovery });
  }

  function canRecoverUpload(row: PhotoRow) {
    const age = clock() - Date.parse(row.uploadedAt);
    return row.status === "reserved" && !row.trashedAt &&
      age >= repairMinAgeMs && age < reservationLifetimeMs &&
      (row.mode === "planned" ? row.storagePlan?.primary === "supabase" &&
        (row.storageState?.staged.includes("supabase") || row.storageState?.copies.includes("supabase")) :
        ["supabase", "drive-copy"].includes(row.mode) && Boolean(row.path));
  }

  async function finishUpload(row: PhotoRow, guest: boolean, { repair = false } = {}) {
    if (row.status !== "reserved") return repair ? { recovered: false } : { ok: true };
    const pending = await withPhotoOperation(row.id, async (current, operation) => {
      if (current.trashedAt) throw missing();
      if (current.status !== "reserved") return null;
      if (repair && !canRecoverUpload(current)) return null;
      if (guest) await requireGuestUploads(current.householdId);
      if (repair) {
        const original = await storageFetch({ path: plannedPath(current), size: current.size }, { repair: true });
        await originalBytes(original, current);
      }
      let verified;
      if (current.mode === "planned")
        verified = await plannedFinish(current, operation, { guest }, { verifiedSource: repair });
      else {
        if (!repair) await verifyPhotoPrefix(await media(current), current.type);
        verified = await state("finish", { id: current.id, guest });
      }
      if (!verified) throw missing();
      return verified;
    });
    if (pending && !pending.thumbnailSize) queueThumbnail(pending.id);
    return repair ? { recovered: Boolean(pending) } : { ok: true };
  }

  async function recoverUploads(body: { cursor?: string; ids?: string[] }) {
    const { cursor, ids } = body;
    if (Object.keys(body).some(key => !["action", "cursor", "ids"].includes(key)) ||
        cursor !== undefined && (typeof cursor !== "string" || !uuid.test(cursor) || ids !== undefined) ||
        ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > repairBatchSize ||
          ids.some(id => typeof id !== "string" || !uuid.test(id)) ||
          new Set(ids.map(id => id.toLowerCase())).size !== ids.length)) throw invalid();
    const rows = ids ? await Promise.all(ids.map(id => state("row", { id: id.toLowerCase() }))) :
      await state("list", { includeReserved: true });
    const candidates = rows.filter((row): row is PhotoRow => !!row && canRecoverUpload(row) && (!cursor || row.id > cursor.toLowerCase()))
      .sort((first, second) => first.id < second.id ? -1 : first.id > second.id ? 1 : 0);
    const batch = candidates.slice(0, repairBatchSize);
    const summary = { recovered: 0, skipped: ids ? ids.length - batch.length : 0, failed: 0,
      cursor: candidates.length > batch.length ? batch[batch.length - 1].id : null };
    for (const row of batch) {
      try {
        const { recovered } = await finishUpload(row, false, { repair: true });
        summary[recovered ? "recovered" : "skipped"]++;
      } catch (error) {
        const transient = error instanceof PhotoError && ["photo_not_found", "conflict"].includes(error.code);
        summary[transient ? "skipped" : "failed"]++;
      }
    }
    return summary;
  }

  async function plannedApproval(row: PhotoRow, operation: PhotoOperation, revision: { expectedRevision?: number }) {
    if (row.status !== "pending") return;
    const plan = row.storagePlan;
    if (row.storageState.cleanup) row = await finishCleanup(row, operation);
    if (!row.storageState.autoDone && plan?.approach === "copy-approval") await runPlannedCopies(row, operation);
    if (!row.storageState.autoDone && plan?.approach === "move-approval") {
      const [target] = plan.targets;
      await retainCopy(row, operation, target, row.storageState.copies.filter(id => id !== target),
        { create: true, autoDone: true });
    }
    if (!await state("approve", { ...operation, ...revision })) throw missing();
  }

  async function moveToDrive(row: PhotoRow, operation: PhotoOperation, onlyRemove = false) {
    if (row.status === "reserved" || row.driveCleanupChecksum) throw conflict();
    if (row.mode === "drive-only" && !row.retiredPath) return { ok: true };
    if (onlyRemove && !row.retiredPath && (row.mode !== "drive-copy" || !row.driveId)) throw conflict();
    const folder = row.driveFolder || (await state("settings")).driveFolder?.id;
    if (!folder) throw new PhotoError(409, "drive_folder_required");
    const drive = await getDrive();
    if (row.retiredPath) {
      if (!row.moveChecksum) throw conflict();
      await buildThumbnail(row, operation);
      await drive.verifyCopy(drivePhoto(row), row.moveChecksum);
    } else {
      const original = await originalBytes(await storageFetch(row), row);
      await buildThumbnail(row, operation, { readOriginal: () => new Response(original).body });
      if (!row.driveId) {
        await drive.getFolder(folder);
        row = await state("move_ref", { ...operation, driveId: await drive.reserveFileId(), driveFolder: folder });
      }
      const receipt = onlyRemove ? await drive.verifyCopy(drivePhoto(row), await checksum(original)) :
        await drive.putVerifiedCopy({ ...drivePhoto(row), body: original });
      // Publish the verified Drive source first and retain the old path for cleanup retries.
      row = await state("move_commit", {
        ...operation, driveId: row.driveId, driveFolder: row.driveFolder, checksum: receipt.sha256Checksum,
      });
    }
    try {
      if (!row.retiredPath) throw conflict();
      const { error } = await bucket.remove([row.retiredPath]);
      if (error) throw unavailable();
      await state("move_clean", operation);
    } catch (_) {
      return { ok: true, pendingCleanup: true };
    }
    return { ok: true };
  }

  async function moveToSupabase(row: PhotoRow, operation: PhotoOperation, onlyRemove = false) {
    if (row.status === "reserved" || row.retiredPath) throw conflict();
    if (row.mode === "supabase" && !row.driveCleanupChecksum) return { ok: true };
    if (!row.driveId) {
      if (row.path && !onlyRemove) return { ok: true };
      throw conflict();
    }
    if (onlyRemove && !row.path) throw conflict();
    const drive = await getDrive();
    if (row.driveCleanupChecksum) {
      if (await supabaseChecksum(row, row.path) !== row.driveCleanupChecksum) throw conflict();
      await buildThumbnail(row, operation);
    } else {
      const { stream } = await drive.readPhoto(drivePhoto(row));
      const original = await originalBytes(stream, row);
      const hash = await checksum(original);
      await buildThumbnail(row, operation, { readOriginal: () => new Response(original).body });
      if (!row.path) {
        const safeName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,249}$/.test(row.name) ? row.name : `original.${types[row.type]}`;
        const path = row.stagedSupabasePath || `${row.id}/${safeName}`;
        row = await state("move_supabase_stage", { ...operation, path, driveId: row.driveId, driveFolder: row.driveFolder });
        const { error } = await bucket.upload(path, original, { contentType: row.type, upsert: true });
        if (error) throw unavailable();
      }
      const destination = row.path || row.stagedSupabasePath;
      if (await supabaseChecksum(row, destination) !== hash) throw conflict();
      // Publish the verified Supabase copy before trashing the Drive source.
      row = await state("move_supabase_commit", {
        ...operation, path: destination, driveId: row.driveId, driveFolder: row.driveFolder, checksum: hash,
      });
    }
    try {
      await drive.trashPhoto(drivePhoto(row), { checksum: row.driveCleanupChecksum });
      await state("move_drive_clean", operation);
    } catch (_) {
      return { ok: true, pendingCleanup: true };
    }
    return { ok: true };
  }

  async function deletePhoto(operation: PhotoOperation) {
    const row = await state("delete_mark", operation);
    try {
      if (row.trashDrivePending) {
        await (await getDrive()).trashPhoto(drivePhoto(row));
        await state("delete_drive_done", operation);
      }
      const thumbnail = thumbnailPath(row.id);
      let paths = [row.path, row.retiredPath, row.stagedSupabasePath, thumbnail].filter((path): path is string => !!path);
      if (row.mode === "planned") {
        const stored = [...row.storageState.copies, ...row.storageState.staged];
        paths = [];
        if (stored.includes("supabase")) paths.push(plannedPath(row));
        if (stored.includes("disk")) await requireDisk().remove(diskPath(row));
        if (thumbnailOnDisk(row)) await requireDisk().remove(thumbnail);
        else paths.push(thumbnail);
      }
      if (paths.length) {
        const { error } = await bucket.remove(paths);
        if (error) throw unavailable();
      }
      await state("delete_finalize", operation);
    } catch (_) {
      // Keep the deletion intent and storage paths so cleanup can be retried.
      return { ok: true, pendingCleanup: true };
    }
    return { ok: true };
  }

  async function guestReceiptAction(action: string, body: {
    id: string; receiptToken: string; photographerId?: string; permanent?: boolean; code: string;
    caption?: string; albumId?: string | null;
  }, householdId: string) {
    const { id, receiptToken, photographerId, permanent } = body;
    const deleting = action === "guest-delete";
    const details = action === "guest-edit-details";
    const keys = ["action", "code", "id", "receiptToken", ...(details ? ["caption", "albumId"] :
      [deleting ? "permanent" : "photographerId"])];
    if (Object.keys(body).some(key => !keys.includes(key)) || !validId(id) ||
        (deleting ? permanent !== true : !details && !validId(photographerId))) throw invalid();
    if (details && (body.caption === undefined && body.albumId === undefined ||
        body.caption !== undefined && !validText(body.caption, 1000) ||
        body.albumId !== undefined && body.albumId !== null && !validId(body.albumId))) throw invalid();
    const photoId = id.toLowerCase();
    if (!await verifyGuestReceipt(receiptToken, photoId, householdId, body.code)) throw forbidden();
    const row = await state("row", { id: photoId, ...(deleting && { includeDeleting: true }) });
    if (!row && deleting) return { ok: true };
    if (!row || row.householdId !== householdId) throw missing();
    return withPhotoOperation(photoId, async (current, operation) => {
      if (current.householdId !== householdId) throw missing();
      if (current.status !== "pending" || (!deleting && current.trashedAt))
        throw new PhotoError(409, "photo_not_pending");
      if (deleting) return deletePhoto({ ...operation, householdId });
      if (details) {
        await requireGuestUploads(householdId);
        return state("guest_edit_details", { ...operation, householdId,
          ...(body.caption !== undefined && { caption: body.caption.trim() }),
          ...(body.albumId !== undefined && { albumId: body.albumId }) });
      }
      if (!await state("guest_edit_photographer", { ...operation, householdId, photographerId })) throw missing();
      return { ok: true };
    });
  }

  async function scanDriveFolder(drive: PhotoDrive, folder: string) {
    const [rows, deleting] = await Promise.all([
      state("list", { includeReserved: true }), state("list", { deletingOnly: true }),
    ]);
    const excluded = new Set(deleting.map(row => row.driveId).filter(Boolean));
    const byFile = new Map(rows.filter(row => row.driveFolder === folder && row.driveId).map(row => [row.driveId, row]));
    const seen = new Set();
    const matchedRows = new Set();
    const entries = [];
    let pageToken;
    const pages = new Set();
    do {
      const result = await drive.scanFolder(folder, { pageToken });
      for (const file of result.files) {
        if (seen.has(file.id) || excluded.has(file.id)) continue;
        seen.add(file.id);
        const row = byFile.get(file.id);
        const matched = row && row.id === file.photoId && row.type === file.type && row.size === file.size;
        if (matched) matchedRows.add(row.id);
        const recoverable = matched && row.status === "reserved" &&
          (row.mode === "drive-only" || row.storagePlan?.primary === "drive");
        entries.push({ fileId: file.id, id: matched ? row.id : null, name: matched ? row.name : file.name || null,
          status: !matched ? "unmatched" : recoverable ? "recoverable" : "linked" });
      }
      pageToken = result.nextPageToken;
      if (pageToken && (pages.has(pageToken) || pages.size >= 50)) throw unavailable();
      pages.add(pageToken);
    } while (pageToken);
    for (const row of byFile.values()) {
      if (!matchedRows.has(row.id))
        entries.push({ id: row.id, fileId: row.driveId, name: row.name, status: "missing" });
    }
    return { ok: true, entries };
  }

  async function syncDrivePhoto(drive: PhotoDrive, folder: string, body: { id: string; fileId: string }) {
    if (!uuid.test(body.id || "") || typeof body.fileId !== "string" || !driveId.test(body.fileId)) throw invalid();
    return withPhotoOperation(body.id, async (row, operation) => {
      if (row.trashedAt || row.driveFolder !== folder || row.driveId !== body.fileId ||
          row.mode !== "drive-only" && row.storagePlan?.primary !== "drive") throw conflict();
      if (row.status !== "reserved") return { ok: true };
      if (row.mode === "planned") {
        const pending = await plannedFinish(row, operation, { driveId: row.driveId, driveFolder: folder, guest: false });
        if (!pending) throw missing();
        if (!pending.thumbnailSize) await finishThumbnail(pending, operation);
        return { ok: true };
      }
      const { stream } = await drive.readPhoto(drivePhoto(row));
      await verifyPhotoPrefix(stream, row.type);
      const pending = await state("sync_finish", { ...operation, driveId: row.driveId, driveFolder: folder });
      await finishThumbnail(pending, operation);
      return { ok: true };
    });
  }

  async function verifyDriveReplacement(link: DriveCredentials) {
    const drive = createPhotoDrive(link, { fetcher, clock });
    const [settings, rows, folders] = await Promise.all([
      state("settings"), state("list", { includeReserved: true, includeDeleting: true }), drive.listFolders(),
    ]);
    const selected = settings.driveFolder?.id || null;
    const visible = new Set(folders.map(folder => folder.id));
    const needed = [selected, ...rows.map(row => row.driveFolder)].filter((id): id is string => !!id);
    // The same OAuth client and private folder ownership preserve access to this application's files.
    if (needed.some(id => !visible.has(id))) throw new PhotoError(409, "drive_reconnect_folder_unavailable");
    return selected;
  }

  async function driveAction(action: string, body: {
    id: string; fileId: string; reconnect?: boolean; clientId: string; clientSecret: string; name: string;
  }, user: string) {
    if (action === "drive-start" || action === "drive-poll" || action === "drive-disconnect") {
      const previous = await readCredential();
      if (action === "drive-start") {
        if (Object.hasOwn(body, "reconnect") && typeof body.reconnect !== "boolean") throw invalid();
        const reconnect = body.reconnect === true;
        const credentials = { clientId: body.clientId, clientSecret: body.clientSecret };
        if (reconnect) {
          if (!previous.data.link) throw new PhotoError(409, "drive_not_connected");
          if (previous.data.link.clientId !== credentials.clientId)
            throw new PhotoError(409, "drive_reconnect_client_required");
        } else if (previous.data.link) throw new PhotoError(409, "drive_already_connected");
        const attempt = await beginDriveDevice(credentials, { fetcher, clock });
        await writeCredential(previous, { ...previous.data, pending: { user, credentials, attempt, reconnect } });
        return { userCode: attempt.userCode, verificationUrl: attempt.verificationUrl, pollAfter: attempt.pollAfter };
      }
      if (action === "drive-poll") {
        const { pending } = previous.data;
        if (!pending || pending.user !== user) throw forbidden();
        const result = await pollDriveDevice(pending.credentials, pending.attempt, { fetcher, clock });
        if (result.status === "connected") {
          const link = { ...pending.credentials, refreshToken: result.refreshToken };
          if (pending.reconnect === true) {
            if (previous.data.link?.clientId !== link.clientId)
              throw new PhotoError(409, "drive_reconnect_client_required");
            let selected;
            try { selected = await verifyDriveReplacement(link); }
            catch (error) {
              await writeCredential(previous, { link: previous.data.link }).catch(() => {});
              throw error;
            }
            await writeCredential(previous, { link }, selected);
          } else {
            if (previous.data.link) throw new PhotoError(409, "drive_already_connected");
            await writeCredential(previous, { link });
          }
        } else if (result.status === "pending") {
          await writeCredential(previous, { ...previous.data, pending: { ...pending, attempt: {
            ...pending.attempt, interval: result.interval, nextPoll: result.nextPoll,
          } } });
        } else {
          const { pending: _pending, ...remaining } = previous.data;
          await writeCredential(previous, remaining);
        }
        return { status: result.status, pollAfter: result.pollAfter };
      }
      if (!await state("drive_disconnect", { expected: previous.stored }))
        throw new PhotoError(409, "drive_has_photos");
      return { ok: true };
    }
    const drive = await getDrive();
    if (action === "drive-folders") return { folders: await drive.listFolders() };
    if (action === "drive-folder-create") return { folder: await drive.createFolder({ name: body.name }) };
    if (action === "drive-folder-select" && typeof body.id === "string" && driveId.test(body.id)) {
      const { id, name } = await drive.getFolder(body.id);
      await state("settings", { patch: { driveFolder: { id, name } } });
      return { ok: true };
    }
    if (action === "drive-scan" || action === "drive-sync") {
      const folder = (await state("settings")).driveFolder?.id;
      if (!folder) throw new PhotoError(409, "drive_folder_required");
      return action === "drive-scan" ? scanDriveFolder(drive, folder) : syncDrivePhoto(drive, folder, body);
    }
    throw invalid();
  }

  async function guestState(household: string | null, audience: "guest" | "preview") {
    const albumViewer = { householdId: household, guest: audience === "guest" };
    const [settings, visible, uploadAllowed, own, roster] = await Promise.all([
      state("settings"), state("album_access", albumViewer), state("upload_access", albumViewer),
      household ? state("list", { householdId: household, includeReserved: true }) : [],
      household ? state("guest_photographers", albumViewer) : null,
    ]);
    const album = visible === true ? await state("list", { approvedOnly: true }) : [];
    const prefs = settings.albumPreferences ?? defaultAlbumPreferences;
    // Settings and photos are separate reads. Intersect each saved order and
    // cover with the current visible membership before returning any IDs.
    const members = new Map<string, Set<string>>();
    for (const photo of album) {
      for (const id of photo.albumIds || []) {
        if (!members.has(id)) members.set(id, new Set());
        members.get(id)!.add(photo.id);
      }
    }
    // Upload-only guests need the titles for suggestions, never covers, descriptions or photo IDs.
    const albums = prefs.albumsEnabled ? (settings.albums || [])
      .filter(({ id }) => members.has(id) || uploadAllowed && prefs.allowSuggestions)
      .map(({ id, title, description, coverId, view, photoIds }) => {
        const visibleIds = members.get(id);
        if (!visibleIds) return { id, title };
        return { id, title, description, coverId: coverId && visibleIds.has(coverId) ? coverId : null,
          view, photoIds: photoIds?.filter(photoId => visibleIds.has(photoId)) };
      }) : [];
    return {
      settings: {
        mode: settings.mode, uploadsOpen: uploadAllowed === true, guestAlbumVisible: visible === true,
        maxPerHousehold: settings.maxPerHousehold, uploadPreferences: readUploadPreferences(settings),
        albumPreferences: prefs, albums, ...(visible === true && { galleryPreferences: settings.galleryPreferences }),
      },
      photos: await Promise.all(album.map(row => photoSummary(row, audience, albumViewer, prefs))),
      remaining: Math.max(0, settings.maxPerHousehold - own.length),
      photographers: roster?.photographers ?? [],
      primaryGuestId: roster?.primaryGuestId ?? null,
    };
  }

  async function previewState(request: Request, body: { householdId: string | null }) {
    if (Object.keys(body).length !== 2 ||
        (body.householdId !== null && (typeof body.householdId !== "string" || !uuid.test(body.householdId))))
      throw invalid();
    const household = body.householdId?.toLowerCase() ?? null;
    const viewer = authenticatedViewer(request);
    await getAdmin(viewer, false);
    const { data, error } = await viewer.rpc("admin_guest_preview", {
      p_household_id: household, p_sample: household === null,
    });
    const previewHousehold = data?.invitation?.household;
    if (error || data?.eventData?.event?.photos_enabled === false ||
        !previewHousehold || (household !== null && previewHousehold.id !== household)) throw forbidden();
    return guestState(household, "preview");
  }

  async function handlePost(request: Request) {
    let body;
    // A bulk album assignment can carry up to 5,000 UUIDs. Keep the normal limit for guest requests.
    const limit = request.headers.has("authorization") ? 256 * 1024 : 8192;
    try {
      const raw = await readLimitedBody(request, limit);
      body = JSON.parse(raw);
      if (limit > 8192 && (!["save-album", "assign-albums"].includes(body?.action) || Object.hasOwn(body, "code")) &&
          encoder.encode(raw).length > 8192) throw invalid();
    } catch { throw invalid(); }
    if (!body || Array.isArray(body) || typeof body.action !== "string") throw invalid();
    const action = body.action;
    const isGuest = Object.hasOwn(body, "code");
    const receiptAction = ["guest-edit-photographer", "guest-edit-details", "guest-delete"].includes(action);
    if ((isGuest && !receiptAction && !["state", "reserve", "finish", "add-comment"].includes(action)) ||
        (!isGuest && (receiptAction || action === "add-comment"))) throw forbidden();
    if (action === "preview-state") return previewState(request, body);
    const household = isGuest ? await getHousehold(request, body.code) : null;
    if (receiptAction && household) return guestReceiptAction(action, body, household);
    if (action === "add-comment") {
      if (!validId(body.id) || !validText(body.text, 500) || !body.text.trim() || Object.keys(body).length !== 4) throw invalid();
      const result = await state("add_comment", { id: body.id, householdId: household, text: body.text.trim() });
      return { ok: true, status: result.status };
    }
    const user = isGuest ? null : await getAdmin(authenticatedViewer(request), !["state", "drive-folders", "provider-status"].includes(action));
    if (!isGuest) {
      const change = albumChange(action, body);
      if (change) return state(...change);
    }
    if (action === "recover-upload") return recoverUploads(body);
    if (action === "provider-status") return providerStatus(body);
    if (action === "state") {
      if (isGuest) return guestState(household, "guest");
      const settings = await state("settings");
      const rows = await state("list", { includeDeleting: true });
      const photos = await Promise.all(rows.map(row => photoSummary(row, "admin")));
      return { settings: { ...settings, uploadPreferences: readUploadPreferences(settings) }, photos,
        hasDrive: Boolean((await readCredential()).data.link),
        directDisk: directDisk && await diskReady() ? { label: directDisk.label } : null };
    }
    if (action === "settings") {
      if (!body.settings || typeof body.settings !== "object" || Array.isArray(body.settings) ||
          Object.keys(body.settings).some(field => !["mode", "storagePlan", "uploadsOpen", "uploadsBeforeRsvp",
            "uploadsAfterRsvp", "guestAlbumVisible",
            "guestAlbumBeforeRsvp", "guestAlbumAfterRsvp", "maxPerHousehold", "uploadPreferences", "albumPreferences", "galleryPreferences"].includes(field)) ||
          Object.hasOwn(body.settings, "galleryPreferences") && !validGalleryPreferences(body.settings.galleryPreferences) ||
          Object.hasOwn(body.settings, "albumPreferences") && !validAlbumPreferences(body.settings.albumPreferences) ||
          Object.hasOwn(body.settings, "uploadPreferences") && !validUploadPreferences(body.settings.uploadPreferences) ||
          Object.hasOwn(body.settings, "storagePlan") && (!validStoragePlan(body.settings.storagePlan) || Object.hasOwn(body.settings, "mode")))
        throw invalid();
      const plan = body.settings.storagePlan;
      if (plan?.providers.includes("disk") && !await diskReady()) throw diskUnavailable();
      if (plan?.providers.includes("drive") || body.settings.mode === "drive-only" || body.settings.mode === "drive-copy") {
        if (!(await state("settings")).driveFolder?.id) throw new PhotoError(409, "drive_folder_required");
        await getDrive();
      }
      return { settings: await state("settings", { patch: body.settings }) };
    }
    if (user && action.startsWith("drive-") && action !== "drive-move") return driveAction(action, body, user);
    if (action === "reserve") return reserve(body, household, user);
    if (action === "edit-metadata") {
      if (Object.keys(body).length !== 4 || typeof body.id !== "string" || !uuid.test(body.id) ||
          !Number.isInteger(body.expectedRevision) || body.expectedRevision < 0 || body.expectedRevision > 2147483647)
        throw invalid();
      const metadata = photoMetadataPatch(body.metadata);
      let photo;
      try {
        photo = await state("edit_metadata", { id: body.id, expectedRevision: body.expectedRevision, metadata });
      } catch (error) {
        if (error instanceof PhotoError && error.status === 409) throw new PhotoError(409, "metadata_conflict");
        throw error;
      }
      if (!photo) throw missing();
      return { photo: await photoSummary(photo, "admin") };
    }
    if (action === "move-photo") {
      const { id, targetId, after } = body;
      if (Object.keys(body).length !== 4 || typeof id !== "string" || !uuid.test(id) ||
          typeof targetId !== "string" || !uuid.test(targetId) || id.toLowerCase() === targetId.toLowerCase() ||
          typeof after !== "boolean") throw invalid();
      return state("move_photo", { id, targetId, after });
    }
    const storageChange = action === "move-photos" || action === "remove-copy";
    const deleting = action === "delete";
    // Older tabs promised recovery when they sent these requests.
    if (action === "trash" || (deleting && body.permanent !== true)) throw new PhotoError(409, "confirmation_required");
    if (storageChange && !providers.includes(body.provider)) throw invalid();
    if ((!storageChange && !deleting && !["finish", "approve", "hide", "unhide", "thumbnail-build", "drive-move"].includes(action)) ||
        !uuid.test(body.id || "")) throw invalid();
    const deletionScope = deleting ? { includeDeleting: true } : {};
    const row = await state("row", { id: body.id, ...deletionScope });
    if (!row && deleting) return { ok: true };
    if (!row || isGuest && row.householdId !== household) throw missing();
    if (action === "finish") return finishUpload(row, isGuest);
    if (action === "hide" || action === "unhide") {
      if (!await state(action, { id: row.id })) throw missing();
      return { ok: true };
    }
    return withPhotoOperation(row.id, async (current, operation) => {
      if (deleting) return deletePhoto(operation);
      if (current.trashedAt) throw missing();
      const moveProvider = action === "move-photos" ? body.provider : action === "drive-move" ? "drive" : null;
      // Finish cleanup of an already verified destination even if its provider was disabled later.
      if (moveProvider && !isCommittedMoveCleanup(current, moveProvider) &&
          !enabledStorageProviders(await state("settings")).includes(moveProvider))
        throw new PhotoError(409, "storage_provider_disabled");
      if (storageChange && (current.mode === "planned" || body.provider === "disk")) {
        if (body.provider === "disk" && !await diskReady()) throw diskUnavailable();
        if (current.mode !== "planned") current = await state("storage_adopt", operation);
        return plannedTransfer(current, operation, action, body.provider);
      }
      if (action === "move-photos") return body.provider === "drive"
        ? moveToDrive(current, operation) : moveToSupabase(current, operation);
      if (action === "remove-copy") return body.provider === "supabase"
        ? moveToDrive(current, operation, true) : moveToSupabase(current, operation, true);
      if (action === "approve") {
        if (current.status === "reserved") throw conflict();
        // Verify the caption the organizer actually reviewed before starting provider copies.
        if (body.expectedRevision !== undefined && body.expectedRevision !== current.metadataRevision)
          throw new PhotoError(409, "metadata_conflict");
        const revision = body.expectedRevision === undefined ? {} : { expectedRevision: body.expectedRevision };
        if (current.mode === "planned") await plannedApproval(current, operation, revision);
        else await approval(current, revision);
      } else if (action === "thumbnail-build") {
        await buildThumbnail(current, operation, { backfillDimensions: true });
      } else if (action === "drive-move") {
        return current.mode === "planned" ? plannedTransfer(current, operation, "move-photos", "drive") :
          moveToDrive(current, operation);
      }
      return { ok: true };
    });
  }

  return async (request: Request) => {
    const requestOrigin = request.headers.get("origin") || "";
    const cors = { ...corsHeaders(origins.has(requestOrigin) ? requestOrigin : primary),
      "Access-Control-Allow-Methods": "POST, PUT, OPTIONS", "Access-Control-Expose-Headers": "Retry-After" };
    const json = (body: unknown, status = 200, extraHeaders?: Record<string, string>) => new Response(JSON.stringify(body), {
      status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer", ...extraHeaders },
    });
    try {
      if (request.method === "GET") return await serveMedia(request);
      if (!origins.has(requestOrigin)) throw forbidden();
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method === "PUT") return json(await uploadToDisk(request));
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      const query = new URL(request.url).searchParams;
      if (query.has("bandwidth")) return json(await testBandwidth(request, query));
      return json(await handlePost(request));
    } catch (error) {
      if (error instanceof PhotoError && error.code === "rate_limited")
        return json({ error: error.code }, error.status, { "Retry-After": String(Math.ceil((requestWindowMs - clock() % requestWindowMs) / 1000)) });
      if (error instanceof PhotoError) return json({ error: error.code }, error.status);
      if (error instanceof DriveError) return json({ error: "drive_unavailable" }, error.status);
      return json({ error: "unavailable" }, 503);
    }
  };
}
