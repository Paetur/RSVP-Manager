// Generated Studio entrypoint for RSVP Manager 0.18.0.
// Paste the COMPLETE file into index.ts for photo-sharing.
// Set the function JWT verification toggle to OFF; this handler validates requests itself.
// Source hashes and version are recorded in manifest.json. Do not edit generated files.

// Source: supabase/functions/_shared/site-origin.ts
// Server configuration only: exact origins, no wildcard or request-derived redirects.
export function siteOrigin(value: unknown) {
  if (typeof value !== "string" || !value.trim())
    throw new Error(
      "RSVP_SITE_ORIGIN must be configured for this installation",
    );
  const url = new URL(value);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.origin === "null"
  )
    throw new Error(
      "RSVP_SITE_ORIGIN must be an exact HTTP(S) origin without a path",
    );
  return url.origin;
}
// The allowed origin remains exact; the configured base URL scopes trusted email redirects.
export function siteURL(value: unknown, origin: string) {
  const raw = value === undefined ? origin + "/" : value;
  if (
    typeof raw !== "string" ||
    !raw.trim() ||
    raw.includes("\\") ||
    /%2f|%5c|%2e/i.test(raw) ||
    /\/\.{1,2}(?:\/|$)/.test(raw)
  )
    throw new Error("RSVP_SITE_URL must be an absolute installation base URL");
  const url = new URL(raw);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /%2f|%5c|%2e/i.test(url.pathname) ||
    url.pathname.includes("//")
  )
    throw new Error(
      "RSVP_SITE_URL must be a website base URL on RSVP_SITE_ORIGIN, without credentials, query or fragment",
    );
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
}
export function corsHeaders(origin: string) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info",
    "Vary": "Origin",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
}

// Source: supabase/functions/_shared/request-body.ts
// Enforce byte limits while reading, even without Content-Length.
export async function readLimitedBody(request: Request | Response, maxBytes: number) {
  if (Number(request.headers.get('content-length')) > maxBytes) throw new RangeError('Request too large');
  if (!request.body) return '';

  const reader=request.body.getReader(), decoder = new TextDecoder();

  let size=0, text='';
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done)
        break;

      size+=value.byteLength;
      if (size>maxBytes) {
        await reader.cancel();
        throw new RangeError('Request too large');
      }
      text+=decoder.decode(value,{stream:true});
    }
    return text+decoder.decode();
  } finally { reader.releaseLock(); }
}

// Source: supabase/functions/_shared/photo-drive.ts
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

// Source: supabase/functions/photo-sharing/disk.ts
const diskKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/(?:[A-Za-z0-9][A-Za-z0-9._-]{0,249}|thumbnail\/preview\.webp)$/;
const diskProbeKey = /^probe\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const diskLimit = 8 * 1024 * 1024;
const capacityMaxAge = 600000;

type DiskConfig = {
  url?: string;
  token?: string;
  label?: string;
  host?: string;
  folder?: string;
  fetcher?: typeof fetch;
  clock?: () => number;
};

export async function readPhotoDiskCapacity(response: Response, now: number): Promise<number | null> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const capacity: { measuredAt?: unknown; availableBytes?: unknown } = JSON.parse(await readLimitedBody(response, 2048));
  const measured = typeof capacity?.measuredAt === "string" ? Date.parse(capacity.measuredAt) : NaN;
  if (typeof capacity?.availableBytes !== "number" || !Number.isSafeInteger(capacity.availableBytes) || capacity.availableBytes < 0 ||
      !Number.isFinite(measured) || measured > now + 60000 || now - measured > capacityMaxAge) return null;
  return capacity.availableBytes;
}

function diskDisplay(value: string | undefined, maxLength: number) {
  return typeof value === "string" && value.trim() && value.length <= maxLength &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value) ? value.trim() : null;
}

function privateDiskHost(host: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (!match) return false;
  const [first, second] = match.slice(1).map(Number);
  return first === 10 || (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 100 && second >= 64 && second <= 127) ||
    host === "127.0.0.1";
}

// The private endpoint terminates on the existing web server, outside its public webroot.
// Hosted functions can leave it unconfigured, and never receive a disk capability.
export function createPhotoDisk({ url, token, label, host, folder, fetcher = fetch, clock = Date.now }: DiskConfig) {
  if (typeof url !== "string" || typeof token !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) return null;
  let base: URL;
  try { base = new URL(url); } catch (_) { return null; }
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/rsvp-photo-disk/" ||
      !(base.protocol === "https:" || (base.protocol === "http:" && privateDiskHost(base.hostname))))
    return null;
  const description = diskDisplay(label, 100) || "Private server folder";
  const fileHost = diskDisplay(host, 100);
  const fileFolder = diskDisplay(folder, 300);
  const headers = { Authorization: "Basic " + btoa("rsvp-photo:" + token), "Accept-Encoding": "identity" };
  let availability: Promise<boolean> | undefined, expires = 0, checkedAt: string | null = null;

  function request(method: string, key: string, body?: BodyInit, timeout = 45000) {
    return fetcher(new URL(key, base), {
      method, headers, body, redirect: "error", signal: AbortSignal.timeout(timeout),
    });
  }

  function checkKey(key: string) {
    if (typeof key !== "string" || !(diskKey.test(key) || diskProbeKey.test(key))) throw new Error("Invalid photo disk object");
  }

  async function checked(method: string, key: string, body?: BodyInit, timeout?: number) {
    const response = await request(method, key, body, timeout);
    await response.body?.cancel().catch(() => {});
    if (!response.ok && (method !== "DELETE" || response.status !== 404)) throw new Error("Photo disk unavailable");
  }

  async function probe() {
    const key = "probe/" + crypto.randomUUID();
    const marker = "RSVP";
    try {
      await checked("PUT", key, new TextEncoder().encode(marker), 5000);
      const response = await request("GET", key, undefined, 5000);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error("Photo disk read check failed");
      }
      if (await readLimitedBody(response, marker.length) !== marker) throw new Error("Photo disk read check failed");
    } finally {
      await checked("DELETE", key, undefined, 5000);
    }
    return true;
  }

  function available(force = false) {
    if (!availability || (expires !== Infinity && (force || clock() >= expires))) {
      expires = Infinity;
      availability = probe().catch(() => false).then(ready => {
        checkedAt = new Date(clock()).toISOString();
        expires = clock() + (ready ? 60000 : 5000);
        return ready;
      });
    }
    return availability;
  }

  async function capacity() {
    try {
      return await readPhotoDiskCapacity(await request("GET", "capacity.json", undefined, 5000), clock());
    } catch (_) { return null; }
  }

  return {
    label: description,
    available,
    async status(check = false) {
      const [writable, availableBytes] = await Promise.all([available(check), capacity()]);
      return { configured: true, writable, label: description, host: fileHost, folder: fileFolder, availableBytes, checkedAt };
    },
    async read(key: string, size: number) {
      checkKey(key);
      if (!Number.isSafeInteger(size) || size < 1 || size > diskLimit) throw new Error("Invalid photo disk size");
      const response = await request("GET", key);
      if (response.ok && response.body && Number(response.headers.get("content-length")) === size)
        return response.body;
      await response.body?.cancel().catch(() => {});
      throw new Error("Photo disk object unavailable");
    },
    async write(key: string, bytes: Uint8Array<ArrayBuffer>) {
      checkKey(key);
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > diskLimit)
        throw new Error("Invalid photo disk object");
      await checked("PUT", key, bytes);
    },
    async remove(key: string) {
      checkKey(key);
      await checked("DELETE", key);
    },
  };
}

// Source: supabase/functions/photo-sharing/thumbnail.ts
const thumbnailMaxOriginalBytes = 8 * 1024 * 1024;
// Bound the decoded raster independently of the compressed upload size.
const thumbnailMaxPixels = 13 * 1024 * 1024;
// Use libjpeg's scaled decoder for camera-size baseline and progressive JPEGs.
const thumbnailMinScaledJpegPixels = 8 * 1024 * 1024;
const thumbnailMaxScaledJpegPixels = 24 * 1024 * 1024;
const thumbnailMaxDimension = 8192;
const thumbnailSide = 480;
const thumbnailMaxBytes = 512 * 1024;

const thumbnailCodec = () => import("npm:@cf-wasm/photon@0.4.0/node");
const invalidThumbnailSource = () => new Error("Photo cannot be decoded for a thumbnail");

type ThumbnailStream = ReadableStream<Uint8Array> | null;
type ThumbnailInput = { type: string; size: number };
type ThumbnailExif = { orientation?: number; takenAt?: string };
type ThumbnailSource = ThumbnailExif & {
  width: number;
  height: number;
  encoded?: Uint8Array<ArrayBuffer>;
  scaledJpeg?: boolean;
};
type ThumbnailImage = Awaited<ReturnType<typeof thumbnailCodec>>["PhotonImage"];

async function readThumbnailOriginal(stream: ThumbnailStream, size: number) {
  if (!Number.isSafeInteger(size) || size < 12 || size > thumbnailMaxOriginalBytes || !stream)
    throw invalidThumbnailSource();
  const bytes = new Uint8Array(size);
  let offset = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength > size - offset) throw invalidThumbnailSource();
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (offset !== size) throw invalidThumbnailSource();
  return bytes;
}

function thumbnailDimensions(width: number, height: number, maxPixels = thumbnailMaxPixels) {
  if (!width || !height || width > thumbnailMaxDimension || height > thumbnailMaxDimension ||
      width * height > maxPixels) throw invalidThumbnailSource();
  return { width, height };
}

function exifField(data: DataView, start: number, end: number, offset: number, littleEndian: boolean, tag: number) {
  const directory = start + offset;
  if (offset < 8 || directory > end - 2) return null;
  const count = Math.min(data.getUint16(directory, littleEndian), Math.floor((end - directory - 2) / 12));
  for (let index = 0; index < count; index++) {
    const entry = directory + 2 + index * 12;
    if (data.getUint16(entry, littleEndian) === tag) return entry;
  }
  return null;
}

function exifCaptureTime(data: DataView, start: number, end: number, directory: number, littleEndian: boolean) {
  const subdirectory = exifField(data, start, end, directory, littleEndian, 0x8769);
  if (subdirectory === null || data.getUint16(subdirectory + 2, littleEndian) !== 4 ||
      data.getUint32(subdirectory + 4, littleEndian) !== 1) return;
  const offset = data.getUint32(subdirectory + 8, littleEndian);
  const entry = exifField(data, start, end, offset, littleEndian, 0x9003);
  if (entry === null || data.getUint16(entry + 2, littleEndian) !== 2 ||
      data.getUint32(entry + 4, littleEndian) !== 20) return;
  const value = start + data.getUint32(entry + 8, littleEndian);
  if (value < start + 8 || value > end - 20 || data.getUint8(value + 19) !== 0) return;
  const bytes = new Uint8Array(data.buffer, data.byteOffset + value, 19);
  const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(String.fromCharCode(...bytes));
  if (!match || match[1] === "0000") return;
  // Preserve the camera's local calendar date. EXIF often contains no time zone.
  const captured = `${match[1]}-${match[2]}-${match[3]}T${match[4]}`;
  const date = new Date(captured + "Z");
  if (Number.isFinite(+date) && date.toISOString().slice(0, 19) === captured) return captured;
}

function thumbnailExif(data: DataView, start: number, end: number): ThumbnailExif {
  if (end - start >= 6 && data.getUint32(start) === 0x45786966 && data.getUint16(start + 4) === 0) start += 6;
  if (end - start < 8) return {};
  const tiff = data.getUint16(start);
  if (tiff !== 0x4949 && tiff !== 0x4d4d) return {};
  const littleEndian = tiff === 0x4949;
  if (data.getUint16(start + 2, littleEndian) !== 42) return {};
  const directory = data.getUint32(start + 4, littleEndian);
  const entry = exifField(data, start, end, directory, littleEndian, 0x0112);
  const result: ThumbnailExif = {};
  if (entry !== null && data.getUint16(entry + 2, littleEndian) === 3 &&
      data.getUint32(entry + 4, littleEndian) === 1) {
    const value = data.getUint16(entry + 8, littleEndian);
    if (value >= 1 && value <= 8) result.orientation = value;
  }
  const takenAt = exifCaptureTime(data, start, end, directory, littleEndian);
  if (takenAt) result.takenAt = takenAt;
  return result;
}

function thumbnailJpeg(data: DataView, bytes: Uint8Array) {
  if (data.getUint16(0) !== 0xffd8) throw invalidThumbnailSource();
  let offset = 2, dimensions, baselineComponents = 0, progressive = false;
  const metadata: ThumbnailExif = {};
  for (let index = 0; index < 1024 && offset < bytes.length; index++) {
    if (bytes[offset++] !== 0xff) break;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda && dimensions) {
      const scanLength = 6 + 2 * baselineComponents;
      const interleavedBaseline = baselineComponents > 0 && offset + scanLength <= bytes.length &&
        data.getUint16(offset) === scanLength && bytes[offset + 2] === baselineComponents;
      const pixels = dimensions.width * dimensions.height;
      if (pixels > thumbnailMaxPixels && !interleavedBaseline) throw invalidThumbnailSource();
      const scaledJpeg = interleavedBaseline && pixels >= thumbnailMinScaledJpegPixels ||
        progressive && Math.max(dimensions.width, dimensions.height) > thumbnailSide;
      return { ...dimensions, ...metadata, scaledJpeg };
    }
    if (marker === 0xd9 || offset + 2 > bytes.length) break;
    const length = data.getUint16(offset), end = offset + length;
    if (length < 2 || end > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (dimensions || length < 8) break;
      const components = bytes[offset + 7];
      if (marker === 0xc0 && bytes[offset + 2] === 8 && (components === 1 || components === 3))
        baselineComponents = components;
      progressive = marker === 0xc2 && bytes[offset + 2] === 8 && (components === 1 || components === 3);
      dimensions = thumbnailDimensions(data.getUint16(offset + 5), data.getUint16(offset + 3),
        baselineComponents ? thumbnailMaxScaledJpegPixels : thumbnailMaxPixels);
    } else if (marker === 0xe1) {
      const exif = thumbnailExif(data, offset + 2, end);
      metadata.orientation ??= exif.orientation;
      metadata.takenAt ??= exif.takenAt;
    }
    offset = end;
  }
  throw invalidThumbnailSource();
}

function thumbnailPng(data: DataView, bytes: Uint8Array) {
  if (data.byteLength < 33 || data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a ||
      data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452) throw invalidThumbnailSource();
  const dimensions = thumbnailDimensions(data.getUint32(16), data.getUint32(20));
  let encodedSize = 33, offset = 33;
  const metadata: ThumbnailExif = {};
  const parts = [bytes.subarray(0, offset)];
  for (let index = 0; index < 8192 && offset + 12 <= data.byteLength; index++) {
    const length = data.getUint32(offset), end = offset + length + 12;
    if (end > data.byteLength) throw invalidThumbnailSource();
    const chunk = data.getUint32(offset + 4);
    if (chunk === 0x65584966) Object.assign(metadata, thumbnailExif(data, offset + 8, end - 4));
    // Keep pixel chunks and palette transparency. The decoder does not need
    // compressed text, ICC profiles or other ancillary metadata.
    if (!(chunk & 0x20000000) || chunk === 0x74524e53) {
      parts.push(bytes.subarray(offset, end));
      encodedSize += end - offset;
    }
    if (chunk === 0x49454e44) {
      if (encodedSize === bytes.length) return { ...dimensions, ...metadata };
      const encoded = new Uint8Array(encodedSize);
      let written = 0;
      for (const part of parts) {
        encoded.set(part, written);
        written += part.length;
      }
      return { ...dimensions, ...metadata, encoded };
    }
    offset = end;
  }
  throw invalidThumbnailSource();
}

function thumbnailWebp(data: DataView) {
  if (data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57454250 ||
      data.getUint32(4, true) + 8 !== data.byteLength) throw invalidThumbnailSource();
  let dimensions, canvas;
  const metadata: ThumbnailExif = {};
  for (let offset = 12; offset + 8 <= data.byteLength;) {
    const chunk = data.getUint32(offset), length = data.getUint32(offset + 4, true);
    const start = offset + 8, next = start + length + (length % 2);
    if (next > data.byteLength || chunk === 0x414e494d || chunk === 0x414e4d46) throw invalidThumbnailSource();
    if (chunk === 0x56503858) {
      if (length !== 10 || canvas || (data.getUint8(start) & 2)) throw invalidThumbnailSource();
      canvas = thumbnailDimensions(1 + (data.getUint32(start + 4, true) & 0xffffff),
        1 + (data.getUint32(start + 6, true) >>> 8));
    } else if (chunk === 0x56503820) {
      if (dimensions || length < 10 || (data.getUint8(start) & 1) ||
          (data.getUint32(start + 2) & 0xffffff) !== 0x9d012a) throw invalidThumbnailSource();
      dimensions = thumbnailDimensions(data.getUint16(start + 6, true) & 0x3fff,
        data.getUint16(start + 8, true) & 0x3fff);
    } else if (chunk === 0x5650384c) {
      if (dimensions || length < 5 || data.getUint8(start) !== 0x2f) throw invalidThumbnailSource();
      const dimensionsWord = data.getUint32(start + 1, true);
      dimensions = thumbnailDimensions(1 + (dimensionsWord & 0x3fff), 1 + ((dimensionsWord >>> 14) & 0x3fff));
    } else if (chunk === 0x45584946) {
      Object.assign(metadata, thumbnailExif(data, start, start + length));
    }
    offset = next;
  }
  if (!dimensions || (canvas && (canvas.width !== dimensions.width || canvas.height !== dimensions.height)))
    throw invalidThumbnailSource();
  return { ...dimensions, ...metadata };
}

function thumbnailSource(bytes: Uint8Array, type: string): ThumbnailSource {
  const data = new DataView(bytes.buffer);
  if (type === "image/jpeg") return thumbnailJpeg(data, bytes);
  if (type === "image/png") return thumbnailPng(data, bytes);
  if (type === "image/webp") return thumbnailWebp(data);
  throw invalidThumbnailSource();
}

function orientThumbnail(image: InstanceType<ThumbnailImage>, width: number, height: number,
  orientation: number, PhotonImage: ThumbnailImage) {
  const bytes = image.get_raw_pixels();
  const pixels = new Uint32Array(bytes.buffer, bytes.byteOffset, width * height);
  const swap = orientation >= 5;
  const output = new Uint32Array(width * height);
  const stride = swap ? height : width;
  const mirrorX = [2, 3, 7, 8].includes(orientation);
  const mirrorY = [3, 4, 6, 7].includes(orientation);
  for (let y = 0; y < height; y++) {
    const row = (mirrorY ? height - 1 - y : y) * (swap ? 1 : stride);
    for (let x = 0; x < width; x++) {
      const column = (mirrorX ? width - 1 - x : x) * (swap ? stride : 1);
      output[row + column] = pixels[y * width + x];
    }
  }
  return new PhotonImage(new Uint8Array(output.buffer), stride, swap ? width : height);
}

async function decodeCameraJpeg(bytes: Uint8Array<ArrayBuffer>) {
  const { transform, collect } = await import("npm:@standardagents/sip@1.0.1");
  const scaled = transform(bytes, { width: thumbnailSide, height: thumbnailSide, quality: 92 });
  // Observe the metadata and stats promises even when the streaming decode fails.
  const [{ data }] = await Promise.all([collect(scaled), scaled.info, scaled.stats]);
  if (!data.byteLength || data.byteLength > thumbnailMaxBytes) throw invalidThumbnailSource();
  return new Uint8Array(data);
}

function photoMetadata({ width, height, orientation = 1, takenAt: captured }: ThumbnailSource) {
  const takenAt = captured ?? null;
  return orientation >= 5 ? { width: height, height: width, takenAt } : { width, height, takenAt };
}

// The codec types allow shared memory, but Fetch uploads need an ordinary ArrayBuffer.
function hasThumbnailArrayBuffer(bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer;
}

export async function makePhotoThumbnail(stream: ThumbnailStream, { type, size }: ThumbnailInput, loadCodec = thumbnailCodec) {
  const bytes = await readThumbnailOriginal(stream, size);
  const source = thumbnailSource(bytes, type);
  const { width, height, orientation = 1, encoded = bytes, scaledJpeg = false } = source;
  const scale = Math.min(1, thumbnailSide / Math.max(width, height));
  const scaledWidth = Math.max(1, Math.round(width * scale));
  const scaledHeight = Math.max(1, Math.round(height * scale));
  const input = scaledJpeg ? await decodeCameraJpeg(encoded) : encoded;
  const { PhotonImage, SamplingFilter, resize } = await loadCodec();
  let original, scaled, oriented;
  try {
    original = PhotonImage.new_from_byteslice(input);
    if (original.get_width() !== (scaledJpeg ? scaledWidth : width) ||
        original.get_height() !== (scaledJpeg ? scaledHeight : height)) throw invalidThumbnailSource();
    if (!scaledJpeg && scale < 1) scaled = resize(original, scaledWidth, scaledHeight, SamplingFilter.Triangle);
    if (orientation !== 1) oriented = orientThumbnail(scaled || original, scaledWidth, scaledHeight, orientation, PhotonImage);
    const thumbnail = (oriented || scaled || original).get_bytes_webp();
    if (thumbnail.byteLength > thumbnailMaxBytes) throw invalidThumbnailSource();
    return { bytes: hasThumbnailArrayBuffer(thumbnail) ? thumbnail : thumbnail.slice(), ...photoMetadata(source) };
  } finally {
    oriented?.free();
    scaled?.free();
    original?.free();
  }
}

export async function readPhotoMetadata(stream: ThumbnailStream, { type, size }: ThumbnailInput) {
  const bytes = await readThumbnailOriginal(stream, size);
  return photoMetadata(thumbnailSource(bytes, type));
}

// Source: supabase/functions/photo-sharing/handler.ts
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

// Source: supabase/functions/photo-sharing/index.ts
import { createClient } from "npm:@supabase/supabase-js@2.50.0";
declare const EdgeRuntime: { waitUntil(task: Promise<unknown>): void };

Deno.serve(photoSharingHandler({
  createClient,
  waitUntil: task => EdgeRuntime.waitUntil(task),
  url: Deno.env.get("SUPABASE_URL"),
  serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
    Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"))[0],
  origin: Deno.env.get("RSVP_SITE_ORIGIN"),
  additionalOrigins: Deno.env.get("RSVP_PHOTO_SITE_ORIGINS"),
  keyMaterial: Deno.env.get("RSVP_PHOTO_ENCRYPTION_KEY"),
  supabaseMetricsUrl: Deno.env.get("RSVP_PHOTO_SUPABASE_METRICS_URL"),
  supabasePublicUrl: Deno.env.get("SUPABASE_PUBLIC_URL"),
  supabaseRegion: Deno.env.get("SB_REGION"),
  directDisk: createPhotoDisk({
    url: Deno.env.get("RSVP_PHOTO_DISK_URL"),
    token: Deno.env.get("RSVP_PHOTO_DISK_TOKEN"),
    label: Deno.env.get("RSVP_PHOTO_DISK_LABEL"),
    host: Deno.env.get("RSVP_PHOTO_DISK_HOST"),
    folder: Deno.env.get("RSVP_PHOTO_DISK_FOLDER"),
  }),
}));
