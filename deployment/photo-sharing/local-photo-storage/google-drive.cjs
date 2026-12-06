const { constants, promises: fs } = require('node:fs');
const { createHash, randomBytes } = require('node:crypto');
const { isIP } = require('node:net');
const { isAbsolute, join } = require('node:path');
const { Readable } = require('node:stream');

const oauthOrigin = 'https://accounts.google.com';
const deviceEndpoint = 'https://oauth2.googleapis.com/device/code';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
const apiOrigin = 'https://www.googleapis.com';
const fileScope = 'https://www.googleapis.com/auth/drive.file';
const callbackPath = '/photo-local/admin/drive/callback';
const folderType = 'application/vnd.google-apps.folder';
const folderMarker = 'rsvpPhotoFolder';
const photoMarker = 'rsvpPhotoId';
const folderFields = 'id,name,mimeType,appProperties,ownedByMe,shared,trashed,capabilities(canAddChildren)';
const photoFields = 'id,parents,mimeType,appProperties,ownedByMe,shared,trashed,size,md5Checksum,sha256Checksum';
const fileIdPattern = /^[A-Za-z0-9_-]{1,200}$/;
const photoIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const tokenPattern = /^[A-Za-z0-9._~+/=-]{1,8192}$/;
const deviceCodePattern = /^[!-~]{1,8192}$/;
const userCodePattern = /^[ -~]{1,32}$/;
const types = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/heic', 'image/heif']);
const oauthLifetime = 5 * 60 * 1000;
const maxDeviceLifetime = 30 * 60 * 1000;
const minDeviceIdle = 5 * 60 * 1000;
const deviceBackoff = 5000;
const maxPhotoBytes = 16 * 1024 * 1024;

class DriveError extends Error {
  constructor(reason, status) {
    super(reason);
    this.reason = reason;
    this.status = status;
  }
}

const invalidConnection = () => new DriveError('drive-connection-invalid', 400);
const invalidDeviceClient = () => new DriveError('drive-device-client-invalid', 400);
const setupUnavailable = () => new DriveError('drive-connect-unavailable', 409);
const unavailable = () => new DriveError('drive-unavailable', 502);
const notConnected = () => new DriveError('drive-not-connected', 409);
const invalidFolder = () => new DriveError('drive-folder-invalid', 409);
const verificationFailed = () => new DriveError('drive-verification', 502);

function oauthConfig(clientId, clientSecret) {
  if (typeof clientId !== 'string' || clientId.length > 200 ||
      !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId) ||
      typeof clientSecret !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(clientSecret)) {
    throw new Error('Google Drive requires a valid Google OAuth client configuration.');
  }
  return { clientId, clientSecret };
}

function webRedirect(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (!url || url.protocol !== 'https:' || url.href !== value || url.username || url.password ||
      url.search || url.hash || !url.pathname.endsWith(callbackPath) ||
      !url.hostname.includes('.') || url.hostname.endsWith('.local') ||
      url.hostname.endsWith('.localhost') || isIP(url.hostname.replace(/^\[|\]$/g, ''))) {
    throw new Error('Use a registered HTTPS Google OAuth callback or provision a loopback credential on a local VM.');
  }
  return value;
}

function driveConfigFromEnv(env = process.env) {
  const {
    RSVP_GOOGLE_DRIVE_CLIENT_ID: clientId,
    RSVP_GOOGLE_DRIVE_CLIENT_SECRET: clientSecret,
    RSVP_GOOGLE_DRIVE_REDIRECT_URI: redirectUri,
    RSVP_GOOGLE_DRIVE_REFRESH_TOKEN_FILE: refreshTokenFile,
  } = env;
  if (!clientId && !clientSecret && !redirectUri && !refreshTokenFile) return null;
  return { ...oauthConfig(clientId, clientSecret), redirectUri, refreshTokenFile };
}

async function json(response, max = 128 * 1024) {
  const buffers = [];
  let length = 0;
  try {
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > max) throw unavailable();
      buffers.push(Buffer.from(chunk));
    }
    return JSON.parse(Buffer.concat(buffers, length).toString('utf8'));
  } catch {
    throw unavailable();
  }
}

async function http(fetcher, target, options = {}, timeout = 15_000) {
  try {
    return await fetcher(target.toString(), { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) });
  } catch {
    throw unavailable();
  }
}

async function discard(response) {
  await response.body?.cancel().catch(() => {});
}

async function requestTokenResult(fetcher, config, params) {
  const response = await http(fetcher, tokenEndpoint, {
    method: 'POST',
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...params }),
  });
  const result = await json(response, 32 * 1024);
  return { response, result };
}

function validateTokenResult(response, result) {
  if (response.status === 400 && result?.error === 'invalid_grant') throw notConnected();
  if (!response.ok || typeof result?.access_token !== 'string' || !tokenPattern.test(result.access_token) ||
      !Number.isFinite(result?.expires_in) || result.expires_in <= 0 ||
      typeof result?.token_type !== 'string' || result.token_type.toLowerCase() !== 'bearer') throw unavailable();
  if (result.scope && String(result.scope).trim() !== fileScope) throw invalidConnection();
  return result;
}

function deviceExpired(attempt, now) {
  return Math.min(attempt.expires ?? Infinity, attempt.idleUntil ?? Infinity) <= now;
}

async function tokenRequest(fetcher, config, params) {
  const { response, result } = await requestTokenResult(fetcher, config, params);
  return validateTokenResult(response, result);
}

const deviceClientErrors = new Set(['invalid_client', 'unauthorized_client', 'invalid_scope', 'invalid_request']);

async function requestDeviceCode(fetcher, config) {
  const response = await http(fetcher, deviceEndpoint, {
    method: 'POST',
    body: new URLSearchParams({ client_id: config.clientId, scope: fileScope }),
  });
  const result = await json(response, 32 * 1024);
  if (!response.ok && deviceClientErrors.has(result?.error)) throw invalidDeviceClient();
  const { device_code: deviceCode, user_code: userCode, verification_url: verificationUrl,
    expires_in: seconds, interval = 5 } = result || {};
  let url;
  if (typeof verificationUrl === 'string' && verificationUrl.length <= 2048) {
    try { url = new URL(verificationUrl); } catch {}
  }
  if (!response.ok || !url || !['https://www.google.com', oauthOrigin].includes(url.origin) ||
      url.username || url.password || url.hash || url.href !== verificationUrl ||
      typeof deviceCode !== 'string' || !deviceCodePattern.test(deviceCode) ||
      typeof userCode !== 'string' || !userCodePattern.test(userCode) ||
      !Number.isInteger(seconds) || seconds < 1 || !Number.isInteger(interval) || interval < 1 ||
      interval > maxDeviceLifetime / 1000) throw unavailable();
  return {
    deviceCode, userCode, verificationUrl, interval: interval * 1000,
    lifetime: Math.min(seconds * 1000, maxDeviceLifetime),
  };
}

function connectionRequest(config, redirectUri) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL('/o/oauth2/v2/auth', oauthOrigin);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: fileScope,
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return { url: url.href, state, verifier, redirectUri };
}

async function exchangeCode(fetcher, config, attempt, code) {
  if (!tokenPattern.test(code || '')) throw invalidConnection();
  const result = await tokenRequest(fetcher, config, {
    grant_type: 'authorization_code',
    redirect_uri: attempt.redirectUri,
    code,
    code_verifier: attempt.verifier,
  });
  if (!tokenPattern.test(result.refresh_token || '')) throw invalidConnection();
  return result.refresh_token;
}

async function readPrivateFile(path) {
  let handle;
  try {
    handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 16 * 1024)
      throw new DriveError('drive-credential-storage', 500);
    return await handle.readFile('utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new DriveError('drive-credential-storage', 500);
  } finally {
    await handle?.close();
  }
}

async function writePrivateFile(storageRoot, path, value, { replace = true } = {}) {
  const directory = await fs.lstat(storageRoot);
  if (!directory.isDirectory() || directory.uid !== process.getuid() || (directory.mode & 0o077))
    throw new DriveError('drive-credential-storage', 500);
  const temporary = join(storageRoot, '.drive-credential-' + randomBytes(16).toString('hex'));
  try {
    await fs.writeFile(temporary, value + '\n', { flag: 'wx', mode: 0o600, flush: true });
    if (replace) await fs.rename(temporary, path);
    else await fs.link(temporary, path);
  } catch {
    throw new DriveError('drive-credential-storage', 500);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function createGoogleDrive({ storageRoot, config, fetcher = fetch, clock = Date.now }) {
  if (!isAbsolute(storageRoot)) throw new TypeError('Google Drive requires a private absolute storage root.');
  if (config) oauthConfig(config.clientId, config.clientSecret);
  const redirectUri = config?.redirectUri ? webRedirect(config.redirectUri) : null;
  const externalCredential = config?.refreshTokenFile;
  if (externalCredential && !isAbsolute(externalCredential))
    throw new Error('Google Drive requires an absolute token file path.');
  const credentialFile = join(storageRoot, '.google-drive-refresh-token');
  const deviceCredentialFile = join(storageRoot, '.google-drive-device-credentials.json');
  const attempts = new Map();
  let generation = 0, cached, pending, invalidRefresh, writeCredential = Promise.resolve();
  let deviceAttempt;

  async function deviceCredential() {
    const text = await readPrivateFile(deviceCredentialFile);
    if (text === null) return null;
    try {
      const { clientId, clientSecret, refreshToken } = JSON.parse(text);
      const client = oauthConfig(clientId, clientSecret);
      if (typeof refreshToken !== 'string' || !tokenPattern.test(refreshToken)) throw new Error();
      return { client, refresh: refreshToken };
    } catch {
      throw new DriveError('drive-credential-storage', 500);
    }
  }

  async function credential() {
    if (!config) return deviceCredential();
    const token = (await readPrivateFile(credentialFile) ??
      (externalCredential ? await readPrivateFile(externalCredential) : null))?.trim();
    if (!token) return null;
    if (!tokenPattern.test(token)) throw new DriveError('drive-credential-storage', 500);
    return { client: config, refresh: token };
  }

  async function state() {
    let configured = Boolean(config);
    let connected = false;
    try {
      const current = await credential();
      configured ||= Boolean(current);
      connected = Boolean(current && current.refresh !== invalidRefresh);
      if (!configured && await readPrivateFile(credentialFile) === null)
        return { configured, canConnect: false, connected, canSetUp: true };
    } catch {}
    return { configured, canConnect: Boolean(redirectUri), connected };
  }

  function beginConnection(actor) {
    if (!redirectUri) throw new DriveError('drive-connect-unavailable', 409);
    const now = clock();
    for (const [key, attempt] of attempts) if (attempt.expires <= now) attempts.delete(key);
    if (attempts.size >= 32) attempts.delete(attempts.keys().next().value);
    const result = connectionRequest(config, redirectUri);
    attempts.set(result.state, { ...result, actor, expires: now + oauthLifetime, generation: ++generation });
    return { url: result.url };
  }

  async function finishConnection({ state: requestState, code, error }, checkEditor) {
    if (!redirectUri) throw new DriveError('drive-connect-unavailable', 409);
    const attempt = attempts.get(requestState);
    attempts.delete(requestState);
    const valid = () => attempt.generation === generation && attempt.expires > clock();
    if (!attempt || !valid() || error || !await checkEditor(attempt.actor)) throw invalidConnection();
    const refresh = await exchangeCode(fetcher, config, attempt, code);
    const save = writeCredential.then(async () => {
      if (!valid() || !await checkEditor(attempt.actor)) throw invalidConnection();
      await writePrivateFile(storageRoot, credentialFile, refresh);
      cached = invalidRefresh = null;
    });
    writeCredential = save.catch(() => {});
    await save;
    return state();
  }

  async function beginDeviceConnection({ clientId, clientSecret }, actor) {
    let client;
    try { client = oauthConfig(clientId, clientSecret); } catch { throw invalidDeviceClient(); }
    if (deviceAttempt && !deviceExpired(deviceAttempt, clock())) {
      if (deviceAttempt.status === 'connected') throw setupUnavailable();
      throw new DriveError('drive-device-busy', 409);
    }
    if (deviceAttempt?.committing) throw new DriveError('drive-device-busy', 409);
    const attempt = { actor, id: randomBytes(32).toString('base64url') };
    deviceAttempt = attempt;
    try {
      if (!(await state()).canSetUp) throw setupUnavailable();
      const result = await requestDeviceCode(fetcher, client);
      const now = clock();
      Object.assign(attempt, {
        client, code: result.deviceCode, interval: result.interval,
        expires: now + result.lifetime, nextPoll: now + result.interval,
        idleUntil: now + Math.max(minDeviceIdle, result.interval * 2),
      });
      return {
        attemptId: attempt.id, verificationUrl: result.verificationUrl,
        userCode: result.userCode, pollAfter: Math.min(result.interval, result.lifetime),
      };
    } catch (error) {
      if (deviceAttempt === attempt) deviceAttempt = null;
      throw error;
    }
  }

  function finishDeviceAttempt(attempt, status) {
    if (deviceAttempt === attempt) deviceAttempt = status === 'connected'
      ? { id: attempt.id, actor: attempt.actor, expires: attempt.expires, status } : null;
    return { status };
  }

  async function pollDeviceToken(attempt, checkEditor) {
    let response, result;
    try {
      ({ response, result } = await requestTokenResult(fetcher, attempt.client, {
        grant_type: deviceGrant,
        device_code: attempt.code,
      }));
    } catch (error) {
      if (error.reason !== 'drive-unavailable') throw error;
    }
    const current = () => deviceAttempt === attempt && !deviceExpired(attempt, clock());
    if (!current()) return finishDeviceAttempt(attempt, 'expired');
    if (!response || response.status >= 500 || response.status === 429)
      attempt.interval = Math.max(attempt.interval, Math.min(attempt.interval * 2, 60_000));
    else if (!response.ok && result?.error === 'slow_down') attempt.interval += deviceBackoff;
    else if (!response.ok && result?.error === 'access_denied') return finishDeviceAttempt(attempt, 'denied');
    else if (!response.ok && result?.error === 'expired_token') return finishDeviceAttempt(attempt, 'expired');
    else if (response.ok) {
      validateTokenResult(response, result);
      const refreshToken = result.refresh_token;
      if (typeof refreshToken !== 'string' || !tokenPattern.test(refreshToken) || result.scope !== fileScope)
        throw invalidConnection();
      if (!(await state()).canSetUp) throw setupUnavailable();
      if (!await checkEditor(attempt.actor)) throw invalidConnection();
      if (!current()) return finishDeviceAttempt(attempt, 'expired');
      // At this point a concurrent cancellation waits for the credential write to settle.
      attempt.committing = true;
      await writePrivateFile(storageRoot, deviceCredentialFile,
        JSON.stringify({ ...attempt.client, refreshToken }), { replace: false });
      return finishDeviceAttempt(attempt, 'connected');
    } else if (result?.error !== 'authorization_pending') {
      if (deviceClientErrors.has(result?.error)) throw invalidDeviceClient();
      throw unavailable();
    }
    attempt.nextPoll = clock() + attempt.interval;
    return { status: 'pending', pollAfter: Math.min(attempt.interval, attempt.expires - clock()) };
  }

  async function pollDeviceConnection(id, actor, checkEditor) {
    const attempt = deviceAttempt;
    const now = clock();
    if (!attempt || attempt.id !== id || attempt.actor !== actor || !attempt.expires)
      return { status: 'expired' };
    if (attempt.committing) return attempt.poll;
    if (deviceExpired(attempt, now)) return finishDeviceAttempt(attempt, 'expired');
    if (attempt.status === 'connected') return { status: 'connected' };
    attempt.idleUntil = now + Math.max(minDeviceIdle, attempt.interval * 2);
    if (attempt.poll || attempt.nextPoll > now) {
      const delay = attempt.poll ? attempt.interval : attempt.nextPoll - now;
      return { status: 'pending', pollAfter: Math.min(delay, attempt.expires - now) };
    }
    attempt.poll = pollDeviceToken(attempt, checkEditor)
      .catch(error => { finishDeviceAttempt(attempt, 'expired'); throw error; })
      .finally(() => { attempt.poll = null; });
    return attempt.poll;
  }

  async function cancelDeviceConnection(id, actor) {
    const attempt = deviceAttempt;
    if (!attempt || attempt.id !== id || attempt.actor !== actor || attempt.status === 'connected') return;
    if (attempt.committing) await attempt.poll;
    else deviceAttempt = null;
  }

  async function access(force = false) {
    const { client, refresh } = await credential() ?? {};
    if (!refresh || invalidRefresh === refresh) throw notConnected();
    if (!force && cached?.refresh === refresh && cached.until - 10_000 > clock()) return cached.token;
    if (pending?.refresh === refresh) return pending.request;
    const version = { refresh };
    version.request = tokenRequest(fetcher, client, { grant_type: 'refresh_token', refresh_token: refresh })
      .then(result => {
        cached = { refresh, token: result.access_token, until: clock() + result.expires_in * 1000 };
        return cached.token;
      })
      .catch(error => {
        if (error.reason === 'drive-not-connected') invalidRefresh = refresh;
        throw error;
      })
      .finally(() => {
        if (pending === version) pending = null;
      });
    pending = version;
    return version.request;
  }

  async function authorized(target, options = {}, timeout) {
    const run = async force => http(fetcher, target, {
      ...options,
      headers: { ...options.headers, Authorization: 'Bearer ' + await access(force) },
    }, timeout);
    let response = await run(false);
    if (response.status === 401) {
      await discard(response);
      response = await run(true);
    }
    return response;
  }

  function endpoint(path, params) {
    const url = new URL(path, apiOrigin);
    url.search = new URLSearchParams(params);
    return url;
  }

  function urlForFile(id, fields) {
    if (!fileIdPattern.test(id || '')) throw verificationFailed();
    return endpoint('/drive/v3/files/' + id, { fields });
  }

  async function expectJson(response) {
    if (response.ok) return json(response);
    if (response.status === 403) {
      const result = await json(response).catch(() => null);
      if (result?.error?.errors?.some?.(({ reason }) => reason === 'storageQuotaExceeded'))
        throw new DriveError('drive-quota', 507);
    } else await discard(response);
    if (response.status === 401) throw notConnected();
    throw unavailable();
  }

  function managedFolder(file) {
    return fileIdPattern.test(file?.id || '') && file.mimeType === folderType &&
      file.appProperties?.[folderMarker] === '1' && file.ownedByMe === true &&
      file.shared === false && file.trashed === false && file.capabilities?.canAddChildren === true &&
      typeof file.name === 'string';
  }

  const folderProjection = ({ id, name }) => ({ id, name });

  async function getFolder(id) {
    if (!fileIdPattern.test(id || '')) throw invalidFolder();
    const response = await authorized(urlForFile(id, folderFields));
    if (response.status === 404 || response.status === 403) {
      await discard(response);
      throw invalidFolder();
    }
    const file = await expectJson(response);
    if (file.id !== id || !managedFolder(file)) throw invalidFolder();
    return folderProjection(file);
  }

  async function listFolders() {
    const base = {
      spaces: 'drive',
      q: `mimeType='${folderType}' and trashed=false and appProperties has { key='${folderMarker}' and value='1' }`,
      fields: `nextPageToken,files(${folderFields})`,
      pageSize: '100',
      orderBy: 'name',
    };
    const folders = [];
    let pageToken;
    const pages = new Set();
    do {
      const result = await expectJson(await authorized(endpoint('/drive/v3/files', {
        ...base, ...(pageToken ? { pageToken } : {}),
      })));
      if (!Array.isArray(result?.files)) throw unavailable();
      folders.push(...result.files.filter(managedFolder).map(folderProjection));
      pageToken = result.nextPageToken;
      if (pageToken && (typeof pageToken !== 'string' || pageToken.length > 4096 || pages.has(pageToken) || pages.size >= 100))
        throw unavailable();
      pages.add(pageToken);
    } while (pageToken);
    return folders;
  }

  async function createFolder({ name }) {
    if (typeof name !== 'string' || !name.trim() || name !== name.trim() ||
        /[\u0000-\u001f\u007f]/.test(name) || Buffer.byteLength(name) > 250) throw invalidFolder();
    const folder = await expectJson(await authorized(endpoint('/drive/v3/files', { fields: folderFields }), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: folderType, appProperties: { [folderMarker]: '1' } }),
    }));
    if (!managedFolder(folder)) throw invalidFolder();
    return folderProjection(folder);
  }

  async function reserveFileId() {
    const result = await expectJson(await authorized(endpoint('/drive/v3/files/generateIds', { count: '1', space: 'drive' })));
    if (!Array.isArray(result?.ids) || result.ids.length !== 1 || !fileIdPattern.test(result.ids[0])) throw unavailable();
    return result.ids[0];
  }

  function verifyPhoto(file, { id, folderId, photoId, type, size, md5Checksum, sha256Checksum }) {
    if (!file || file.id !== id || file.ownedByMe !== true || file.shared !== false ||
        file.trashed !== false || file.mimeType !== type || file.appProperties?.[photoMarker] !== photoId ||
        !Array.isArray(file.parents) || file.parents.length !== 1 || file.parents[0] !== folderId ||
        String(file.size) !== String(size) || file.md5Checksum !== md5Checksum ||
        (sha256Checksum && file.sha256Checksum && file.sha256Checksum !== sha256Checksum))
      throw verificationFailed();
  }

  async function photoMetadata(id) {
    const response = await authorized(urlForFile(id, photoFields));
    if (response.status !== 404) return expectJson(response);
    await discard(response);
    return null;
  }

  async function putPhoto({ id, folderId, photoId, name, type, bytes }) {
    if (!fileIdPattern.test(id || '') || !photoIdPattern.test(photoId || '') || !types.has(type) ||
        !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxPhotoBytes ||
        typeof name !== 'string' || !name || Buffer.byteLength(name) > 255 || /[\u0000-\u001f\u007f/\\]/.test(name))
      throw verificationFailed();
    await getFolder(folderId);
    const md5Checksum = createHash('md5').update(bytes).digest('hex');
    const sha256Checksum = createHash('sha256').update(bytes).digest('hex');
    const expected = { id, folderId, photoId, type, size: bytes.length, md5Checksum, sha256Checksum };
    const receipt = { id, size: bytes.length, md5Checksum };
    const existing = await photoMetadata(id);
    if (existing) {
      verifyPhoto(existing, expected);
      return receipt;
    }
    const response = await authorized(endpoint('/upload/drive/v3/files', { uploadType: 'resumable', fields: photoFields }), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Upload-Content-Type': type,
        'X-Upload-Content-Length': String(bytes.length),
      },
      body: JSON.stringify({ id, name, mimeType: type, parents: [folderId], appProperties: { [photoMarker]: photoId } }),
    });
    if (response.status === 409) {
      await discard(response);
      verifyPhoto(await photoMetadata(id), expected);
      return receipt;
    }
    if (!response.ok) await expectJson(response);
    const location = response.headers.get('location');
    await discard(response);
    let uploadUrl;
    try { uploadUrl = new URL(location); } catch {}
    if (!uploadUrl || uploadUrl.origin !== apiOrigin || uploadUrl.username || uploadUrl.password ||
        uploadUrl.hash || uploadUrl.pathname !== '/upload/drive/v3/files' || !uploadUrl.searchParams.get('upload_id'))
      throw verificationFailed();
    const saved = await expectJson(await authorized(uploadUrl, {
      method: 'PUT', headers: { 'Content-Type': type, 'Content-Length': String(bytes.length) }, body: bytes,
    }, 70_000));
    verifyPhoto(saved, expected);
    return receipt;
  }

  async function openPhoto({ id, folderId, photoId, type, size, md5Checksum }) {
    if (!fileIdPattern.test(id || '') || !fileIdPattern.test(folderId || '') ||
        !photoIdPattern.test(photoId || '') || !types.has(type) || !Number.isInteger(size) || size < 1 ||
        size > maxPhotoBytes || !/^[a-f0-9]{32}$/.test(md5Checksum || '')) throw verificationFailed();
    verifyPhoto(await photoMetadata(id), { id, folderId, photoId, type, size, md5Checksum });
    const response = await authorized(endpoint('/drive/v3/files/' + id, { alt: 'media' }), {
      headers: { 'Accept-Encoding': 'identity' },
    }, 70_000);
    const contentLength = response.headers.get('content-length');
    if (!response.ok || !response.body || (contentLength !== null && contentLength !== String(size))) {
      await discard(response);
      throw verificationFailed();
    }
    async function* verifiedBytes() {
      const checksum = createHash('md5');
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.byteLength;
        if (length > size) throw verificationFailed();
        checksum.update(chunk);
        yield Buffer.from(chunk);
      }
      if (length !== size || checksum.digest('hex') !== md5Checksum) throw verificationFailed();
    }
    return { stream: Readable.from(verifiedBytes(), { objectMode: false }), type, size };
  }

  async function deletePhoto({ id, folderId, photoId, type, size, md5Checksum }) {
    if (!fileIdPattern.test(id || '') || !fileIdPattern.test(folderId || '') ||
        !photoIdPattern.test(photoId || '') || !types.has(type) || !Number.isInteger(size) || size < 1 ||
        size > maxPhotoBytes || !/^[a-f0-9]{32}$/.test(md5Checksum || '')) {
      throw verificationFailed();
    }
    // Require the original app-managed folder under the current account. A 404 from a different account cannot complete a deletion.
    await getFolder(folderId);
    const file = await photoMetadata(id);
    if (!file) return;
    verifyPhoto(file, { id, folderId, photoId, type, size, md5Checksum });
    const response = await authorized(endpoint('/drive/v3/files/' + id), { method: 'DELETE' });
    if (!response.ok && response.status !== 404) await expectJson(response);
    await discard(response);
  }

  return {
    state, beginConnection, finishConnection, beginDeviceConnection, pollDeviceConnection, cancelDeviceConnection,
    listFolders, createFolder, getFolder, reserveFileId, putPhoto, openPhoto, deletePhoto,
  };
}

module.exports = { DriveError, createGoogleDrive, driveConfigFromEnv, oauthConfig, connectionRequest, exchangeCode, readPrivateFile };
