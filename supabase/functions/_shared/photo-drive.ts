import { readLimitedBody } from "./request-body.ts";

export type DriveCredentials = { clientId: string; clientSecret: string; refreshToken?: string };
type DriveOptions = { fetcher?: typeof fetch; clock?: () => number };
type DriveToken = {
  error?: string;
  access_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
  refresh_token?: string;
};
type DriveDevice = {
  error?: string;
  device_code?: string;
  user_code?: string;
  verification_url?: string;
  expires_in?: number;
  interval?: number;
};
type DrivePoll =
  | { status: "expired" | "denied"; pollAfter?: never }
  | { status: "connected"; refreshToken: string; pollAfter?: never }
  | { status: "pending"; interval: number; nextPoll: number; pollAfter: number };

export type DrivePhoto = {
  id: string;
  folderId: string;
  photoId: string;
  name?: string;
  type: string;
  size: number;
  sha256Checksum?: string;
  md5Checksum?: string;
};
type DriveUploadBody = Blob | BufferSource | ReadableStream<Uint8Array>;
type DriveFolder = { id: string; name: string };
type DriveFile = {
  id?: string;
  name?: string;
  mimeType?: string;
  parents?: string[];
  size?: string;
  md5Checksum?: string;
  sha256Checksum?: string;
  appProperties?: Record<string, string>;
  ownedByMe?: boolean;
  shared?: boolean;
  trashed?: boolean;
  capabilities?: { canAddChildren?: boolean; canTrash?: boolean };
};
type DrivePage = { files?: DriveFile[]; nextPageToken?: string; incompleteSearch?: boolean };

const googleAccounts = "https://accounts.google.com";
const deviceEndpoint = "https://oauth2.googleapis.com/device/code";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
const apiOrigin = "https://www.googleapis.com";
const fileScope = "https://www.googleapis.com/auth/drive.file";
const folderType = "application/vnd.google-apps.folder";
const folderMarker = "rsvpPhotoFolder";
const photoMarker = "rsvpPhotoId";
const bandwidthMarker = "rsvpBandwidthProbeId";
const folderFields = "id,name,mimeType,appProperties,ownedByMe,shared,trashed,capabilities(canAddChildren)";
const photoFields = "id,parents,mimeType,appProperties,ownedByMe,shared,trashed,size,md5Checksum,sha256Checksum";
const trashFields = photoFields + ",capabilities(canTrash)";
const uploadPath = "/upload/drive/v3/files";
const fileTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/avif", "image/heic", "image/heif"]);
const fileIdPattern = /^[A-Za-z0-9_-]{1,200}$/;
const tokenPattern = /^[A-Za-z0-9._~+/=-]{1,8192}$/;
const photoIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const deviceCodePattern = /^[!-~]{1,8192}$/;
const deviceClientErrors = new Set(["invalid_client", "unauthorized_client", "invalid_scope", "invalid_request"]);
const maxDeviceLifetime = 30 * 60 * 1000;
const maxDriveQuotaBytes = 9_223_372_036_854_775_807n;
export const maxDrivePhotoBytes = 16 * 1024 * 1024;

export class DriveError extends Error {
  readonly reason: string;
  readonly status: number;
  constructor(reason: string, status: number) {
    super(reason);
    this.reason = reason;
    this.status = status;
  }
}

const invalidDeviceClient = () => new DriveError("drive-device-client-invalid", 400);
const invalidConnection = () => new DriveError("drive-connection-invalid", 400);
const notConnected = () => new DriveError("drive-not-connected", 409);
const invalidFolder = () => new DriveError("drive-folder-invalid", 409);
const driveUnavailable = () => new DriveError("drive-unavailable", 502);
const verificationFailed = () => new DriveError("drive-verification", 502);

function oauthClient(client: DriveCredentials) {
  if (typeof client?.clientId !== "string" || client.clientId.length > 200 ||
      !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(client.clientId) ||
      typeof client.clientSecret !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(client.clientSecret))
    throw invalidDeviceClient();
  return { clientId: client.clientId, clientSecret: client.clientSecret };
}

async function http(fetcher: typeof fetch, url: string | URL, options: RequestInit & { duplex?: "half" }, timeout = 15_000) {
  try {
    return await fetcher(String(url), { ...options, redirect: "error", signal: AbortSignal.timeout(timeout) });
  } catch {
    throw driveUnavailable();
  }
}

async function json<T>(response: Response, maximum = 128 * 1024): Promise<T> {
  try { return JSON.parse(await readLimitedBody(response, maximum)); }
  catch { throw driveUnavailable(); }
}

async function discard(response: Response) {
  await response.body?.cancel().catch(() => {});
}

async function requestToken(fetcher: typeof fetch, client: DriveCredentials, fields: Record<string, string>) {
  const response = await http(fetcher, tokenEndpoint, {
    method: "POST",
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...fields }),
  });
  return { response, result: await json<DriveToken>(response, 32 * 1024) };
}

function validatedAccess({ response, result }: Awaited<ReturnType<typeof requestToken>>) {
  if (response.status === 400 && result?.error === "invalid_grant") throw notConnected();
  if (!response.ok || typeof result?.access_token !== "string" || !tokenPattern.test(result.access_token) ||
      typeof result.expires_in !== "number" || !Number.isFinite(result.expires_in) || result.expires_in <= 0 ||
      typeof result.token_type !== "string" || result.token_type.toLowerCase() !== "bearer") throw driveUnavailable();
  if (result.scope && result.scope !== fileScope) throw invalidConnection();
  return { ...result, access_token: result.access_token, expires_in: result.expires_in };
}

export async function beginDriveDevice(credentials: DriveCredentials, { fetcher = fetch, clock = Date.now }: DriveOptions = {}) {
  const client = oauthClient(credentials);
  const response = await http(fetcher, deviceEndpoint, {
    method: "POST", body: new URLSearchParams({ client_id: client.clientId, scope: fileScope }),
  });
  const result = await json<DriveDevice>(response, 32 * 1024);
  if (!response.ok && deviceClientErrors.has(result?.error ?? "")) throw invalidDeviceClient();
  const {
    device_code: deviceCode, user_code: userCode, verification_url: verificationUrl,
    expires_in: seconds, interval: intervalSeconds = 5,
  } = result ?? {};
  let verification;
  try {
    if (typeof verificationUrl === "string" && verificationUrl.length <= 2048)
      verification = new URL(verificationUrl);
  } catch {}
  if (!response.ok || !verification || !["https://www.google.com", googleAccounts].includes(verification.origin) ||
      verification.username || verification.password || verification.hash || verification.href !== verificationUrl ||
      typeof deviceCode !== "string" || !deviceCodePattern.test(deviceCode) ||
      typeof userCode !== "string" || !/^[A-Z0-9 -]{1,32}$/i.test(userCode) ||
      typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || !Number.isInteger(intervalSeconds) ||
      intervalSeconds < 1 || intervalSeconds > maxDeviceLifetime / 1000) throw driveUnavailable();

  const now = clock();
  const interval = intervalSeconds * 1000;
  const lifetime = Math.min(seconds * 1000, maxDeviceLifetime);
  // Persist deviceCode only in a protected attempt. Expose just the public code and verification URL.
  return { deviceCode, userCode, verificationUrl, interval, expiresAt: now + lifetime,
    nextPoll: now + interval, pollAfter: Math.min(interval, lifetime) };
}

export async function pollDriveDevice(credentials: DriveCredentials, attempt: Awaited<ReturnType<typeof beginDriveDevice>>,
  { fetcher = fetch, clock = Date.now }: DriveOptions = {}): Promise<DrivePoll> {
  const now = clock();
  if (!Number.isFinite(attempt?.expiresAt) || now >= attempt.expiresAt ||
      typeof attempt.deviceCode !== "string" || !deviceCodePattern.test(attempt.deviceCode) ||
      !Number.isFinite(attempt.nextPoll) || !Number.isFinite(attempt.interval) || attempt.interval < 1000)
    return { status: "expired" };

  const pending = (nextPoll: number, interval: number): DrivePoll => ({
    status: "pending", interval, nextPoll, pollAfter: Math.max(0, Math.min(nextPoll, attempt.expiresAt) - clock()),
  });
  if (attempt.nextPoll > now) return pending(attempt.nextPoll, attempt.interval);

  const client = oauthClient(credentials);
  let token;
  try {
    token = await requestToken(fetcher, client, { grant_type: deviceGrant, device_code: attempt.deviceCode });
  } catch (error) {
    if (!(error instanceof DriveError) || error.reason !== "drive-unavailable") throw error;
  }
  if (clock() >= attempt.expiresAt) return { status: "expired" };
  let interval = attempt.interval;
  if (!token || token.response.status >= 500 || token.response.status === 429)
    interval = Math.max(interval, Math.min(interval * 2, 60_000));
  else if (token.response.ok) {
    const result = validatedAccess(token);
    if (result.scope !== fileScope || typeof result.refresh_token !== "string" ||
        !tokenPattern.test(result.refresh_token)) throw invalidConnection();
    return { status: "connected", refreshToken: result.refresh_token };
  } else if (token.result?.error === "slow_down") interval += 5000;
  else if (token.result?.error === "access_denied") return { status: "denied" };
  else if (token.result?.error === "expired_token") return { status: "expired" };
  else if (token.result?.error !== "authorization_pending") {
    if (deviceClientErrors.has(token.result?.error ?? "")) throw invalidDeviceClient();
    throw driveUnavailable();
  }
  return pending(clock() + interval, interval);
}

export async function refreshDriveAccess(credentials: DriveCredentials, { fetcher = fetch }: DriveOptions = {}) {
  const client = oauthClient(credentials);
  if (typeof credentials?.refreshToken !== "string" || !tokenPattern.test(credentials.refreshToken))
    throw notConnected();
  const token = await requestToken(fetcher, client, {
    grant_type: "refresh_token", refresh_token: credentials.refreshToken,
  });
  if (!token.response.ok && ["invalid_client", "unauthorized_client"].includes(token.result?.error ?? ""))
    throw invalidDeviceClient();
  const result = validatedAccess(token);
  return { accessToken: result.access_token, expiresIn: result.expires_in };
}

function endpoint(path: string, params?: Record<string, string>) {
  const url = new URL(path, apiOrigin);
  url.search = new URLSearchParams(params).toString();
  return url;
}

function fileEndpoint(id: string, params?: Record<string, string>) {
  if (typeof id !== "string" || !fileIdPattern.test(id)) throw verificationFailed();
  return endpoint("/drive/v3/files/" + id, params);
}

function quotaBytes(value: unknown) {
  if (typeof value !== "string" || !/^\d{1,19}$/.test(value)) return null;
  const bytes = BigInt(value);
  return bytes <= maxDriveQuotaBytes ? bytes : null;
}

async function expectJson<T = DriveFile>(response: Response): Promise<T> {
  if (response.ok) return json<T>(response);
  if (response.status === 403) {
    const result = await json<{ error?: { errors?: { reason?: string }[] } }>(response).catch(() => null);
    if (Array.isArray(result?.error?.errors) &&
        result.error.errors.some(item => item?.reason === "storageQuotaExceeded"))
      throw new DriveError("drive-quota", 507);
  } else await discard(response);
  if (response.status === 401) throw notConnected();
  throw driveUnavailable();
}

function managedFolder(file: DriveFile): file is DriveFile & DriveFolder {
  return fileIdPattern.test(file?.id || "") && file.mimeType === folderType &&
    file.appProperties?.[folderMarker] === "1" && file.ownedByMe === true && file.shared === false &&
    file.trashed === false && file.capabilities?.canAddChildren === true && typeof file.name === "string";
}

const folderProjection = ({ id, name }: DriveFolder) => ({ id, name });

function validPhoto(photo: Partial<DrivePhoto>): asserts photo is DrivePhoto {
  if (!photo || typeof photo.id !== "string" || !fileIdPattern.test(photo.id) ||
      typeof photo.folderId !== "string" || !fileIdPattern.test(photo.folderId) ||
      typeof photo.photoId !== "string" || !photoIdPattern.test(photo.photoId) ||
      !photo.type || !fileTypes.has(photo.type) || typeof photo.size !== "number" || !Number.isSafeInteger(photo.size) || photo.size < 1 ||
      photo.size > maxDrivePhotoBytes ||
      (photo.sha256Checksum != null && !/^[a-f0-9]{64}$/.test(photo.sha256Checksum)) ||
      (photo.md5Checksum != null && !/^[a-f0-9]{32}$/.test(photo.md5Checksum))) throw verificationFailed();
}

function uploadName(name: unknown) {
  if (typeof name !== "string" || !name.trim() || /[\u0000-\u001f\u007f/\\]/.test(name) ||
      new TextEncoder().encode(name).byteLength > 255) throw verificationFailed();
  return name;
}

function photoReceipt(file: DriveFile | null, photo: DrivePhoto, trashed = false, marker = photoMarker) {
  if (!file || file.id !== photo.id || file.ownedByMe !== true || file.shared !== false ||
      file.trashed !== trashed || file.mimeType !== photo.type || file.appProperties?.[marker] !== photo.photoId ||
      !Array.isArray(file.parents) || file.parents.length !== 1 || file.parents[0] !== photo.folderId ||
      String(file.size) !== String(photo.size) ||
      (photo.sha256Checksum && photo.sha256Checksum !== file.sha256Checksum) ||
      (photo.md5Checksum && photo.md5Checksum !== file.md5Checksum)) throw verificationFailed();
  return { id: photo.id, type: photo.type, size: photo.size,
    ...(/^[a-f0-9]{64}$/.test(file.sha256Checksum || "") ? { sha256Checksum: file.sha256Checksum } : {}),
    ...(/^[a-f0-9]{32}$/.test(file.md5Checksum || "") ? { md5Checksum: file.md5Checksum } : {}),
  };
}

function listedPhoto(file: DriveFile, folderId: string) {
  if (typeof file?.size !== "string") return null;
  const photo = {
    id: file.id, photoId: file.appProperties?.[photoMarker], folderId,
    size: Number(file.size), type: file.mimeType,
  };
  try {
    validPhoto(photo);
    const receipt = photoReceipt(file, photo);
    const name = typeof file.name === "string" && file.name.trim() && file.name.length <= 255 ? file.name : null;
    return { ...receipt, photoId: photo.photoId, ...(name ? { name } : {}) };
  } catch (error) {
    if (!(error instanceof DriveError)) throw error;
    return null;
  }
}

function limitedStream(stream: ReadableStream<Uint8Array>, size: number) {
  let length = 0;
  return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (!(chunk instanceof Uint8Array)) throw verificationFailed();
      length += chunk.byteLength;
      if (length > size) throw verificationFailed();
      controller.enqueue(chunk);
    },
    flush() {
      if (length !== size) throw verificationFailed();
    },
  }));
}

function uploadBody(body: DriveUploadBody, size: number) {
  if (body instanceof ReadableStream) return limitedStream(body, size);
  if (body instanceof Blob ? body.size !== size :
      !((body instanceof ArrayBuffer || ArrayBuffer.isView(body)) && body.byteLength === size))
    throw verificationFailed();
  return body;
}

async function sha256(bytes: BufferSource) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function createPhotoDrive(credentials: DriveCredentials, { fetcher = fetch, clock = Date.now }: DriveOptions = {}) {
  let cached: { token: string; until: number } | undefined, pending: Promise<string> | null = null;

  async function access(force = false) {
    if (!force && cached && cached.until > clock() + 10_000) return cached.token;
    if (!pending) pending = refreshDriveAccess(credentials, { fetcher }).then(({ accessToken, expiresIn }) => {
      cached = { token: accessToken, until: clock() + expiresIn * 1000 };
      return accessToken;
    }).finally(() => { pending = null; });
    return pending;
  }

  async function authorized(url: URL, options: RequestInit = {}, timeout?: number) {
    const request = async (force: boolean) => http(fetcher, url, {
      ...options, headers: { ...options.headers, Authorization: "Bearer " + await access(force) },
    }, timeout);
    const response = await request(false);
    if (response.status !== 401) return response;
    await discard(response);
    return request(true);
  }

  async function getFolder(id: string) {
    if (typeof id !== "string" || !fileIdPattern.test(id)) throw invalidFolder();
    const response = await authorized(fileEndpoint(id, { fields: folderFields }));
    if (response.status === 404 || response.status === 403) {
      await discard(response);
      throw invalidFolder();
    }
    const result = await expectJson(response);
    if (result?.id !== id || !managedFolder(result)) throw invalidFolder();
    return folderProjection(result);
  }

  async function checkConnection() {
    await access();
  }

  async function getStorageQuota() {
    const result = await expectJson<{ storageQuota?: { usage?: string; limit?: string } }>(
      await authorized(endpoint("/drive/v3/about", { fields: "storageQuota(limit,usage)" }), {}, 5000));
    const quota = result?.storageQuota;
    const used = quotaBytes(quota?.usage);
    if (!quota || used === null) return null;
    if (!Object.hasOwn(quota, "limit")) return { usedBytes: String(used), availableBytes: null, limitBytes: null };
    const limit = quotaBytes(quota.limit);
    if (limit === null) return null;
    return { usedBytes: String(used), availableBytes: String(limit > used ? limit - used : 0n), limitBytes: String(limit) };
  }

  async function listFolders() {
    const query = {
      spaces: "drive", orderBy: "name", pageSize: "100", fields: "nextPageToken,files(" + folderFields + ")",
      q: "mimeType='" + folderType + "' and trashed=false and appProperties has { key='" + folderMarker + "' and value='1' }",
    };
    const folders: DriveFolder[] = [];
    const pages = new Set<string>();
    let pageToken: string | undefined;
    do {
      const result: DrivePage = await expectJson<DrivePage>(await authorized(endpoint("/drive/v3/files", {
        ...query, ...(pageToken ? { pageToken } : {}),
      })));
      if (!Array.isArray(result?.files)) throw driveUnavailable();
      folders.push(...result.files.filter(managedFolder).map(folderProjection));
      pageToken = result.nextPageToken;
      if (pageToken && (typeof pageToken !== "string" || pageToken.length > 4096 ||
          pages.has(pageToken) || pages.size >= 25)) throw driveUnavailable();
      if (pageToken) pages.add(pageToken);
    } while (pageToken);
    return folders;
  }

  async function scanFolder(folderId: string, { pageToken }: { pageToken?: string | null } = {}) {
    const pageTokenIsValid = (token: unknown) => typeof token === "string" && token.length > 0 && token.length <= 4096;
    if (pageToken != null && !pageTokenIsValid(pageToken)) throw invalidFolder();
    const folder = await getFolder(folderId);
    const query = {
      spaces: "drive",
      q: "'" + folder.id + "' in parents and trashed=false and mimeType contains 'image/'",
      fields: "nextPageToken,incompleteSearch,files(name," + photoFields + ")",
      pageSize: "100",
      ...(pageToken ? { pageToken } : {}),
    };
    const result = await expectJson<DrivePage>(await authorized(endpoint("/drive/v3/files", query)));
    if (!Array.isArray(result?.files) || result.files.length > 100 || result.incompleteSearch === true)
      throw driveUnavailable();
    const next = result.nextPageToken;
    if (next != null && (!pageTokenIsValid(next) || next === pageToken)) throw driveUnavailable();
    return { files: result.files.map(file => listedPhoto(file, folder.id)).filter(photo => photo !== null), nextPageToken: next ?? null };
  }

  async function createFolder({ name }: { name: unknown }) {
    if (typeof name !== "string" || !name.trim() || name !== name.trim() ||
        /[\u0000-\u001f\u007f]/.test(name) || new TextEncoder().encode(name).byteLength > 250)
      throw invalidFolder();
    const result = await expectJson(await authorized(endpoint("/drive/v3/files", { fields: folderFields }), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: folderType, appProperties: { [folderMarker]: "1" } }),
    }));
    if (!managedFolder(result)) throw invalidFolder();
    return folderProjection(result);
  }

  async function reserveFileId() {
    const result = await expectJson<{ ids?: string[] }>(await authorized(endpoint("/drive/v3/files/generateIds", { count: "1", space: "drive" })));
    if (!Array.isArray(result?.ids) || result.ids.length !== 1 || typeof result.ids[0] !== "string" ||
        !fileIdPattern.test(result.ids[0])) throw driveUnavailable();
    return result.ids[0];
  }

  async function photoMetadata(id: string, fields = photoFields) {
    const response = await authorized(fileEndpoint(id, { fields }));
    if (response.status !== 404) return expectJson(response);
    await discard(response);
    return null;
  }

  async function verifyPhoto(photo: DrivePhoto, marker = photoMarker) {
    validPhoto(photo);
    return photoReceipt(await photoMetadata(photo.id), photo, false, marker);
  }

  async function createUploadSession(photo: DrivePhoto, marker = photoMarker) {
    validPhoto(photo);
    const name = uploadName(photo.name);
    await getFolder(photo.folderId);
    const recorded = await photoMetadata(photo.id);
    if (recorded) return { url: null, receipt: photoReceipt(recorded, photo, false, marker) };
    const response = await authorized(endpoint(uploadPath, { uploadType: "resumable", fields: photoFields }), {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "X-Upload-Content-Type": photo.type,
        "X-Upload-Content-Length": String(photo.size),
      },
      body: JSON.stringify({
        id: photo.id, name, mimeType: photo.type, parents: [photo.folderId],
        appProperties: { [marker]: photo.photoId },
      }),
    });
    if (response.status === 409) {
      await discard(response);
      return { url: null, receipt: await verifyPhoto(photo, marker) };
    }
    if (!response.ok) await expectJson(response);
    const location = response.headers.get("location");
    await discard(response);
    let url;
    try { if (location && location.length <= 8192) url = new URL(location); } catch {}
    if (!url || url.origin !== apiOrigin || url.username || url.password || url.hash ||
        url.pathname !== uploadPath || !url.searchParams.get("upload_id") ||
        url.searchParams.get("uploadType") !== "resumable") throw verificationFailed();
    return { url: url.href, receipt: null };
  }

  async function putPhoto(photo: DrivePhoto & { body: DriveUploadBody }, marker = photoMarker) {
    const { url, receipt } = await createUploadSession(photo, marker);
    if (receipt) {
      if (photo.body instanceof ReadableStream) await photo.body.cancel().catch(() => {});
      return receipt;
    }
    const response = await http(fetcher, url, {
      method: "PUT",
      headers: { "Content-Type": photo.type, "Content-Length": String(photo.size) },
      body: uploadBody(photo.body, photo.size),
      duplex: "half",
    }, 70_000);
    return photoReceipt(await expectJson(response), photo, false, marker);
  }

  async function bandwidthTarget({ folderId, photoId, type, body }:
    Pick<DrivePhoto, "folderId" | "photoId" | "type"> & { body: Uint8Array<ArrayBuffer> }) {
    const photo = { id: await reserveFileId(), folderId, photoId,
      name: "RSVP bandwidth test " + photoId + ".png", type, body, size: body.byteLength };
    validPhoto(photo);
    return {
      write: () => putPhoto(photo, bandwidthMarker),
      async remove() {
        const recorded = await photoMetadata(photo.id);
        if (!recorded) return;
        // Only permanently remove the private, marked object generated for this test.
        if (typeof recorded.trashed !== "boolean") throw verificationFailed();
        photoReceipt(recorded, photo, recorded.trashed, bandwidthMarker);
        const response = await authorized(fileEndpoint(photo.id), { method: "DELETE" });
        await discard(response);
        if (!response.ok && response.status !== 404) throw driveUnavailable();
      },
    };
  }

  async function photoContent(photo: DrivePhoto) {
    const response = await authorized(fileEndpoint(photo.id, { alt: "media" }), {
      headers: { "Accept-Encoding": "identity" },
    }, 70_000);
    const length = response.headers.get("content-length");
    if (!response.ok || !response.body || (length !== null && length !== String(photo.size))) {
      await discard(response);
      throw verificationFailed();
    }
    return { stream: limitedStream(response.body, photo.size), type: photo.type, size: photo.size };
  }

  async function readPhoto(photo: DrivePhoto) {
    await verifyPhoto(photo);
    return photoContent(photo);
  }

  async function verifyCopy(photo: DrivePhoto, sourceSha256: string) {
    if (typeof sourceSha256 !== "string" || !/^[a-f0-9]{64}$/.test(sourceSha256)) throw verificationFailed();
    // Read the provider's digest separately to allow a bounded download when Drive omits it.
    const candidate = { ...photo, sha256Checksum: undefined };
    const receipt = await verifyPhoto(candidate);
    let copiedHash = receipt.sha256Checksum;
    if (!copiedHash) {
      const { stream } = await readPhoto(candidate);
      copiedHash = await sha256(await new Response(stream).arrayBuffer());
    }
    if (copiedHash !== sourceSha256) throw verificationFailed();
    return { ...receipt, sha256Checksum: copiedHash };
  }

  async function putVerifiedCopy(photo: DrivePhoto & { body: Uint8Array<ArrayBuffer> }) {
    validPhoto(photo);
    if (!(photo.body instanceof Uint8Array) || photo.body.byteLength !== photo.size) throw verificationFailed();
    const sourceSha256 = await sha256(photo.body);
    await putPhoto(photo);
    // Recheck the stored file, including copies from an earlier request that did not finish.
    return verifyCopy(photo, sourceSha256);
  }

  async function trashPhoto(photo: DrivePhoto, { checksum }: { checksum?: string | null } = {}) {
    validPhoto(photo);
    if (checksum != null && (typeof checksum !== "string" || !/^[a-f0-9]{64}$/.test(checksum)))
      throw verificationFailed();
    // A 404 can also mean that these credentials cannot access the original folder.
    await getFolder(photo.folderId);
    const recorded = await photoMetadata(photo.id, trashFields);
    if (!recorded) return null;
    if (typeof recorded.trashed !== "boolean") throw verificationFailed();
    const receipt = photoReceipt(recorded, photo, recorded.trashed);
    if (checksum) {
      let recordedHash = receipt.sha256Checksum;
      if (!recordedHash) {
        const { stream } = await photoContent(photo);
        recordedHash = await sha256(await new Response(stream).arrayBuffer());
      }
      if (recordedHash !== checksum) throw verificationFailed();
    }
    if (recorded.trashed) return { ...receipt, trashed: true };

    if (recorded.capabilities?.canTrash !== true) throw verificationFailed();
    const response = await authorized(fileEndpoint(photo.id, { fields: photoFields }), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
    if (response.status === 404) {
      await discard(response);
      if (!await photoMetadata(photo.id)) return null;
      throw driveUnavailable();
    }
    const result = photoReceipt(await expectJson(response), photo, true);
    if (checksum && result.sha256Checksum && result.sha256Checksum !== checksum) throw verificationFailed();
    return { ...result, trashed: true };
  }

  return { checkConnection, getStorageQuota, listFolders, createFolder, getFolder, scanFolder, reserveFileId, putPhoto, putVerifiedCopy, bandwidthTarget,
    createUploadSession, verifyPhoto, verifyCopy, readPhoto, trashPhoto };
}
