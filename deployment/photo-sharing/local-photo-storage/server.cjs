// Photo sessions separate organizer access, the isolated Sample preview and invitations.
const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { chmod, readFile } = require('node:fs/promises');
const { isAbsolute, join } = require('node:path');
const { pipeline } = require('node:stream/promises');
const { createLocalUploads } = require('../photo-sharing-preview/local-uploads.cjs');

const routePrefix = '/photo-local/';
const localSupabase = 'http://127.0.0.1:54321';
const cookieName = role => '__Secure-rsvp-photo-' + role;
const lifetime = 600;
const sessionLimit = 256;
// A thumbnail fanout shares a short check instead of exhausting the guest gateway budget.
const invitationCheckLifetime = 15_000;
const invitationCheckConcurrency = 12;
const invitationCodePattern = /^[A-HJ-NP-Z2-9]{8}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sampleHousehold = '22222222-2222-4222-8222-222222222222';
const driveCallback = routePrefix + 'admin/drive/callback';
const driveDeviceAttemptId = /^[A-Za-z0-9_-]{43}$/;
const bearerPattern = /^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const commonHeaders = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

class RouteError extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}

function publicKey(value) {
  if (typeof value !== 'string' || value.length > 4096) return false;
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true;
  if (!bearerPattern.test('Bearer ' + value)) return false;
  try {
    return JSON.parse(Buffer.from(value.split('.')[1], 'base64url')).role === 'anon';
  } catch {
    return false;
  }
}

function localOrigin(value) {
  let url;
  try { url = new URL(value); } catch { /* rejected below */ }
  if (!url || url.protocol !== 'https:' || value !== url.origin) {
    throw new Error('RSVP_PHOTO_ORIGIN must be the exact HTTPS origin of the installed site');
  }
  return url;
}

function backendOrigin(value) {
  let url;
  try { url = new URL(value); } catch { /* rejected below */ }
  if (!url || value !== url.origin ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('RSVP_PHOTO_SUPABASE_URL must be an exact HTTPS or HTTP loopback origin');
  }
  return url.origin;
}

function readCookie(req, role) {
  const name = cookieName(role) + '=';
  for (const item of (req.headers.cookie || '').split(';')) {
    const pair = item.trim();
    if (pair.startsWith(name) && /^[a-f0-9]{64}$/.test(pair.slice(name.length))) return pair.slice(name.length);
  }
  return null;
}

function respondsTo(origin, req) {
  const host = req.headers.host;
  const requestOrigin = req.headers.origin;
  return (host === origin.host || (origin.port === '' && host === origin.hostname + ':443')) &&
    (requestOrigin === origin.origin || (req.method === 'GET' && requestOrigin === undefined));
}

function json(res, value, status = 200, headers = {}) {
  res.writeHead(status, { ...commonHeaders, 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(value));
}

async function boundedJson(stream, max, error) {
  const chunks = [];
  let size = 0;
  for await (const input of stream) {
    const chunk = Buffer.from(input);
    size += chunk.length;
    if (size > max) throw error;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

async function input(req) {
  const invalid = () => new RouteError(400, 'invalid');
  const tooLarge = new RouteError(413, 'size');
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw invalid();
  if (Number(req.headers['content-length']) > 8192) throw tooLarge;
  let value;
  try { value = await boundedJson(req.iterator({ destroyOnReturn: false }), 8192, tooLarge); }
  catch (error) { throw error instanceof RouteError ? error : invalid(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value;
}

function fields(value, keys) {
  if (Object.keys(value).sort().join(',') !== keys.join(',')) throw new RouteError(400, 'invalid');
}

function createPhotoServer({
  origin: configuredOrigin, anonKey, storageRoot, fetcher = fetch, clock = Date.now, drive,
  supabaseURL = localSupabase, enableInvitations = false,
}) {
  const origin = localOrigin(configuredOrigin);
  const backend = backendOrigin(supabaseURL);
  const authEndpoint = backend + '/rest/v1/rpc/admin_get_access';
  const invitationEndpoint = backend + '/functions/v1/guest-gateway';
  if (!publicKey(anonKey)) throw new Error('Photo storage requires a Supabase public key');
  if (typeof storageRoot !== 'string' || !isAbsolute(storageRoot)) {
    throw new Error('Photo storage requires an absolute directory');
  }
  const store = createLocalUploads({
    root: storageRoot,
    householdId: sampleHousehold,
    householdName: 'Taylor household',
    guestCount: 4,
    drive,
  });
  const sessions = new Map();
  const invitationSessions = new Map();
  const invitationChecks = new Map();
  let checksInFlight = 0;

  async function authorize(authorization, edit = false) {
    const invalid = new RouteError(401, 'unauthorized');
    const unavailable = new RouteError(503, 'auth-unavailable');
    if (typeof authorization !== 'string' || authorization.length > 8192 || !bearerPattern.test(authorization)) {
      throw invalid;
    }
    let response;
    try {
      response = await fetcher(authEndpoint, {
        method: 'POST',
        headers: { authorization, apikey: anonKey, 'content-type': 'application/json' },
        body: '{}',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw unavailable;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) throw invalid;
      throw unavailable;
    }
    let access;
    try { access = await boundedJson(response.body, 16384, unavailable); } catch { throw unavailable; }
    if (access?.state !== 'active' || !uuid.test(access.session_id) || !uuid.test(access.user_id)) throw invalid;
    const level = access.permissions?.sections?.settings;
    if (level !== 'edit' && (edit || level !== 'view')) throw new RouteError(403, 'forbidden');
    return access;
  }

  async function checkInvitationWithGateway(code) {
    const unavailable = new RouteError(503, 'auth-unavailable');
    const invalid = new RouteError(401, 'unauthorized');
    const headers = { apikey: anonKey, 'content-type': 'application/json' };
    if (!anonKey.startsWith('sb_publishable_')) headers.authorization = 'Bearer ' + anonKey;
    let response;
    try {
      response = await fetcher(invitationEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'get_invitation_v2', args: { p_code: code } }),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw unavailable;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if ([400, 401, 403, 404].includes(response.status)) throw invalid;
      if (response.status === 429) throw new RouteError(429, 'busy');
      throw unavailable;
    }
    let access;
    // The guest gateway also returns the invitation background. Only retain the
    // validated household identity and guest count after reading that response.
    try { access = await boundedJson(response.body, 6 * 1024 * 1024, unavailable); }
    catch { throw unavailable; }
    const id = access?.household?.id;
    const name = access?.household?.name;
    if (!uuid.test(id) || id === sampleHousehold || typeof name !== 'string' ||
        !Array.isArray(access?.guests) || access.guests.some(guest => !uuid.test(guest?.id))) throw invalid;
    const guestCount = new Set(access.guests.map(guest => guest.id)).size;
    if (!guestCount) throw invalid;
    return { id, name, guestCount };
  }

  async function checkInvitation(code, force = false) {
    const now = clock();
    const current = invitationChecks.get(code);
    if (current?.pending) return current.pending;
    if (!force && current?.expires > now) return current.household;
    for (const [key, entry] of invitationChecks) {
      if (!entry.pending && entry.expires <= now) invitationChecks.delete(key);
    }
    if (checksInFlight >= invitationCheckConcurrency) throw new RouteError(429, 'busy');
    if (!invitationChecks.has(code) && invitationChecks.size >= sessionLimit) throw new RouteError(429, 'busy');
    const entry = {};
    checksInFlight++;
    entry.pending = checkInvitationWithGateway(code).then(household => {
      entry.household = household;
      entry.expires = clock() + invitationCheckLifetime;
      return household;
    }).catch(error => {
      invitationChecks.delete(code);
      throw error;
    }).finally(() => {
      checksInFlight--;
      delete entry.pending;
    });
    invitationChecks.set(code, entry);
    return entry.pending;
  }

  function writeSessionCookie(res, role, key, extra = {}) {
    json(res, { ok: true, expiresIn: lifetime, ...extra }, 200, {
      'Set-Cookie': `${cookieName(role)}=${key}; Path=${routePrefix}${role}/; Max-Age=${lifetime}; Secure; HttpOnly; SameSite=Strict`,
    });
  }

  async function establishInvitation(args, res) {
    fields(args, ['code', 'role']);
    if (!enableInvitations) throw new RouteError(404, 'missing');
    if (typeof args.code !== 'string' || !invitationCodePattern.test(args.code)) throw new RouteError(401, 'unauthorized');
    const household = await checkInvitation(args.code, true);
    const now = clock();
    for (const [key, session] of invitationSessions) {
      if (session.expires <= now) invitationSessions.delete(key);
    }
    if (invitationSessions.size >= sessionLimit) invitationSessions.delete(invitationSessions.keys().next().value);
    const key = randomBytes(32).toString('hex');
    invitationSessions.set(key, { code: args.code, id: household.id, expires: now + lifetime * 1000 });
    writeSessionCookie(res, 'invitation', key, { householdId: household.id });
  }

  async function establishSession(req, res) {
    const args = await input(req);
    if (args.role === 'invitation') return establishInvitation(args, res);
    const authorization = req.headers.authorization;
    const { user_id: user, session_id: id } = await authorize(authorization);
    fields(args, ['role']);
    const { role } = args;
    if (!['admin', 'guest', 'preview'].includes(role)) throw new RouteError(400, 'invalid');
    const now = clock();
    for (const [key, session] of sessions) {
      if (session.expires <= now) sessions.delete(key);
    }
    let key = [...sessions].find(([, session]) =>
      session.role === role && session.user === user && session.id === id)?.[0];
    if (!key) {
      if (sessions.size >= sessionLimit) sessions.delete(sessions.keys().next().value);
      key = randomBytes(32).toString('hex');
    }
    sessions.set(key, { authorization, role, user, id, expires: now + lifetime * 1000 });
    writeSessionCookie(res, role, key);
  }

  async function requireSessionKey(key, role, edit) {
    const session = sessions.get(key);
    if (!session || session.role !== role || session.expires <= clock()) {
      if (session?.expires <= clock()) sessions.delete(key);
      throw new RouteError(401, 'unauthorized');
    }
    try {
      const access = await authorize(session.authorization, edit);
      if (session.user !== access.user_id || session.id !== access.session_id) {
        throw new RouteError(401, 'unauthorized');
      }
    } catch (error) {
      if (error.status === 401) sessions.delete(key);
      throw error;
    }
  }

  const requireSession = (req, role, edit) => requireSessionKey(readCookie(req, role), role, edit);

  async function requireInvitation(req, expectedHousehold, force = false) {
    const invalid = new RouteError(401, 'unauthorized');
    const key = readCookie(req, 'invitation');
    const session = invitationSessions.get(key);
    if (!session || session.expires <= clock()) {
      invitationSessions.delete(key);
      throw invalid;
    }
    if (typeof expectedHousehold !== 'string' || expectedHousehold !== session.id) throw invalid;
    try {
      const household = await checkInvitation(session.code, force);
      if (household.id !== session.id || session.expires <= clock() || invitationSessions.get(key) !== session) throw invalid;
      return household;
    } catch (error) {
      if (error.status === 401) invitationSessions.delete(key);
      throw error;
    }
  }

  function requireDrive() {
    if (!drive) throw new RouteError(409, 'drive-unavailable');
    return drive;
  }

  async function requireInitialDriveSetup() {
    if (await store.hasDriveReferences()) throw new RouteError(409, 'drive-connect-unavailable');
  }

  async function snapshot(role, household) {
    const { settings, categories, uploads, driveFolder, hasDriveReferences } = await store.snapshot();
    const admin = role === 'admin';
    const localDestinationReady = !!settings.localDirectory;
    const inAlbum = ({ status, deletionPending, guestDrivePending }) =>
      settings.albumEnabled && status === 'approved' && !deletionPending && !guestDrivePending;
    const approved = uploads.filter(inAlbum);
    const albumDestinationReady = localDestinationReady || !!driveFolder || approved.length > 0;
    const visibleCategories = new Set(approved.map(photo => photo.categoryId));
    const visibleOrder = new Map(categories.filter(category => visibleCategories.has(category.id))
      .map((category, order) => [category.id, order]));
    const categoryFields = ({ categoryId, categoryName, categoryOrder, status }) => {
      if (!categoryId || (!admin && !inAlbum({ status }))) return {};
      return { categoryId, categoryName, categoryOrder: admin ? categoryOrder : visibleOrder.get(categoryId) };
    };
    if (role === 'preview') {
      return {
        ok: true,
        settings: {
          albumEnabled: settings.albumEnabled,
          destinationReady: albumDestinationReady,
          collapseCompletedResponses: settings.collapseCompletedResponses,
        },
        uploads: approved
          .map(({ id, source, name, status, takenAt, uploadedAt, type, ...photo }, order) => ({
            id, source, name, status, takenAt, uploadedAt, type, order,
            ...categoryFields({ ...photo, status }),
            src: `${routePrefix}preview/photos/${id}`,
          })),
      };
    }
    const { localDirectory, storageLimitGb, ...shared } = settings;
    const driveState = (admin || settings.guestStorageProvider === 'drive') &&
      (drive ? await drive.state() : { configured: false, canConnect: false, connected: false });
    const driveDestinationReady = !!(driveState?.connected && driveFolder);
    const guestDestinationReady = settings.guestStorageProvider === 'drive' ? driveDestinationReady : localDestinationReady;
    if (role === 'invitation') {
      const { id: householdId, guestCount } = household;
      const visible = uploads.filter(photo => photo.householdId !== sampleHousehold &&
        !photo.deletionPending && !photo.guestDrivePending && (photo.householdId === householdId || inAlbum(photo)));
      return {
        ok: true,
        household: { id: householdId, guestCount },
        settings: {
          uploadsOpen: settings.uploadsOpen,
          albumEnabled: settings.albumEnabled,
          collapseCompletedResponses: settings.collapseCompletedResponses,
          perGuestLimit: settings.perGuestLimit,
          guestStorageProvider: settings.guestStorageProvider,
          guestStorageLimitGb: settings.guestStorageProvider === 'drive' ? storageLimitGb : settings.localStorageLimitGb,
          destinationReady: guestDestinationReady,
          albumDestinationReady: localDestinationReady || !!driveFolder || visible.some(inAlbum),
        },
        uploads: visible.map(({ id, source, name, size, status, takenAt, uploadedAt, type, ...photo }, order) => ({
          id, source, name, size, status, takenAt, uploadedAt, type, order,
          ...(photo.householdId === householdId ? { householdId } : {}),
          ...(inAlbum({ status }) ? { src: `${routePrefix}invitation/photos/${id}?household=${householdId}` } : {}),
        })),
      };
    }
    return {
      ok: true,
      ...(admin ? { categories } : {}),
      settings: {
        ...(admin ? {
          ...settings,
          suggestedDirectory: join(storageRoot, 'test-event'),
          localDestinationReady,
          drive: {
            ...driveState,
            ...(driveState.canSetUp && hasDriveReferences ? { canSetUp: false } : {}),
            folder: driveFolder,
          },
        } : shared),
        destinationReady: admin ? localDestinationReady || driveDestinationReady : guestDestinationReady,
        albumDestinationReady,
        ...(!admin && { guestStorageLimitGb: settings.guestStorageProvider === 'drive'
          ? storageLimitGb : settings.localStorageLimitGb }),
      },
      uploads: uploads.filter(photo => admin || (!photo.deletionPending && !photo.guestDrivePending &&
        (photo.householdId === sampleHousehold || inAlbum(photo))))
        .map(({ id, source, householdId, householdName, name, size, status, takenAt, uploadedAt, type, ...photo }, order) => ({
          id, source, name, size, status, takenAt, uploadedAt, type, order,
          ...(admin || householdId === sampleHousehold ? { householdId } : {}),
          ...(admin ? {
            householdName,
            storageProvider: photo.storageProvider,
            ...(photo.cleanupPending ? { cleanupPending: true } : {}),
            ...(photo.deletionPending ? { deletionPending: true } : {}),
          } : {}),
          ...categoryFields({ ...photo, status }),
          ...(!photo.deletionPending && (admin || inAlbum({ status })) ? { src: `${routePrefix}${role}/photos/${id}` } : {}),
        })),
    };
  }

  async function serve(req, res) {
    if (!respondsTo(origin, req)) throw new RouteError(403, 'forbidden');
    const url = new URL(req.url, origin);
    const { pathname } = url;
    if (req.method === 'GET' && pathname === driveCallback) {
      const args = {};
      for (const name of ['state', 'code', 'error']) {
        const values = url.searchParams.getAll(name);
        if (values.length > 1 || (values[0]?.length || 0) > 4096) throw new RouteError(400, 'invalid');
        if (values.length) args[name] = values[0];
      }
      await requireDrive().finishConnection(args, async key => {
        await requireSessionKey(key, 'admin', true);
        return true;
      });
      res.writeHead(303, { ...commonHeaders, Location: new URL('/admin/#photo-drive', origin).href });
      return res.end();
    }
    if (pathname === routePrefix + 'session' && req.method === 'POST') return establishSession(req, res);
    const match = /^\/photo-local\/(admin|guest|preview|invitation)\/(.*)$/.exec(pathname);
    if (!match) throw new RouteError(404, 'missing');
    const [, role, action] = match;
    const admin = role === 'admin';
    const photo = action === 'photos/bulk' ? null : /^photos\/([^/]+)(\/status)?$/.exec(action);
    if (role === 'preview' && req.method !== 'GET') throw new RouteError(404, 'missing');
    if (photo && !uuid.test(photo[1])) throw new RouteError(404, 'missing');
    let household;
    if (role === 'invitation') {
      if (!enableInvitations) throw new RouteError(404, 'missing');
      const media = req.method === 'GET' && photo && !photo[2];
      const state = req.method === 'GET' && action === 'state';
      const uploading = req.method === 'POST' && action === 'uploads';
      if (!media && !state && !uploading) throw new RouteError(404, 'missing');
      if (media && url.searchParams.getAll('household').length !== 1) throw new RouteError(401, 'unauthorized');
      household = await requireInvitation(req, media ? url.searchParams.get('household') : req.headers['x-photo-household']);
    } else await requireSession(req, role, req.method === 'POST' || action.startsWith('drive/'));

    if (req.method === 'GET' && action === 'state') return json(res, await snapshot(role, household));
    if (admin && action === 'drive/folders') {
      const googleDrive = requireDrive();
      if (req.method === 'GET') return json(res, { ok: true, folders: await googleDrive.listFolders() });
      if (req.method === 'POST') {
        const args = await input(req);
        fields(args, ['name']);
        return json(res, { ok: true, folder: await googleDrive.createFolder(args) }, 201);
      }
    }
    if (req.method === 'POST' && admin && action === 'drive/folder') {
      const args = await input(req);
      fields(args, ['id']);
      await store.selectDriveFolder(await requireDrive().getFolder(args.id));
      return json(res, await snapshot(role));
    }
    if (req.method === 'POST' && admin && action === 'drive/connect') {
      fields(await input(req), []);
      return json(res, { ok: true, ...await requireDrive().beginConnection(readCookie(req, role)) });
    }
    const deviceAction = /^drive\/device\/(start|poll|cancel)$/.exec(action)?.[1];
    if (req.method === 'POST' && admin && deviceAction) {
      const googleDrive = requireDrive();
      if (!googleDrive.beginDeviceConnection) throw new RouteError(409, 'drive-connect-unavailable');
      const args = await input(req);
      const actor = readCookie(req, role);
      if (deviceAction === 'start') {
        fields(args, ['clientId', 'clientSecret']);
        await requireInitialDriveSetup();
        return json(res, { ok: true, ...await googleDrive.beginDeviceConnection(args, actor) });
      }
      fields(args, ['attemptId']);
      const { attemptId } = args;
      if (typeof attemptId !== 'string' || !driveDeviceAttemptId.test(attemptId)) throw new RouteError(400, 'invalid');
      if (deviceAction === 'cancel') {
        await googleDrive.cancelDeviceConnection(attemptId, actor);
        return json(res, { ok: true });
      }
      const result = await googleDrive.pollDeviceConnection(attemptId, actor, async key => {
        await requireSessionKey(key, 'admin', true);
        await requireInitialDriveSetup();
        return true;
      });
      return json(res, { ok: true, ...result });
    }
    if (req.method === 'POST' && admin && action === 'settings') {
      await store.saveSettings(await input(req));
      return json(res, await snapshot(role));
    }
    if (req.method === 'POST' && admin && action === 'storage/default') {
      const args = await input(req);
      fields(args, ['guestStorageProvider']);
      await store.saveSettings(args);
      return json(res, await snapshot(role));
    }
    if (req.method === 'POST' && admin && action === 'test-directory') {
      const args = await input(req);
      fields(args, ['directory']);
      const { directory } = await store.testDirectory(args.directory);
      return json(res, { ok: true, directory });
    }
    if (req.method === 'POST' && admin && action === 'folders') {
      const args = await input(req);
      fields(args, ['directory']);
      return json(res, { ok: true, ...await store.listFolders(args.directory) });
    }
    if (req.method === 'POST' && admin && action === 'folders/create') {
      const args = await input(req);
      fields(args, ['directory', 'name']);
      return json(res, { ok: true, ...await store.createFolder(args.directory, args.name) });
    }
    if (req.method === 'POST' && action === 'uploads') {
      let invitation;
      if (household) {
        invitation = {
          householdId: household.id,
          async revalidate(force = true) {
            household = await requireInvitation(req, household.id, force);
            return household;
          },
        };
      }
      const { uploads } = await store.upload(req, admin ? 'organizer' : 'household', 'local', invitation);
      return json(res, { ...await snapshot(role, household), uploadedCount: uploads.length }, 201);
    }
    if (req.method === 'POST' && admin && action === 'uploads/drive') {
      const { uploads } = await store.upload(req, 'organizer', 'drive');
      const bulk = uploads.length
        ? await store.bulkPhotos({ photoIds: uploads.map(photo => photo.id), action: 'move-to-drive' })
        : { completedIds: [], failed: [], cleanupPendingIds: [] };
      return json(res, { ...await snapshot(role), uploadedCount: uploads.length, bulk }, 201);
    }
    if (req.method === 'POST' && admin && action === 'photos/bulk') {
      const args = await input(req);
      fields(args, args.action === 'category' ? ['action', 'categoryId', 'photoIds'] : ['action', 'photoIds']);
      const bulk = await store.bulkPhotos(args);
      return json(res, { ...await snapshot(role), bulk });
    }
    if (req.method === 'POST' && admin && action === 'order') {
      const args = await input(req);
      fields(args, ['after', 'id', 'targetId']);
      await store.movePhoto(args);
      return json(res, await snapshot(role));
    }
    if (req.method === 'POST' && admin && action === 'categories') {
      const args = await input(req);
      fields(args, Object.hasOwn(args, 'expectedName') ? ['expectedName', 'id', 'name'] : ['id', 'name']);
      await store.saveCategory(args);
      return json(res, await snapshot(role));
    }
    if (req.method === 'POST' && admin && action === 'categories/order') {
      const args = await input(req);
      fields(args, ['direction', 'id']);
      await store.moveCategory(args);
      return json(res, await snapshot(role));
    }
    if (req.method === 'POST' && admin && action === 'categories/delete') {
      const args = await input(req);
      fields(args, ['expectedName', 'id']);
      await store.deleteCategory(args);
      return json(res, await snapshot(role));
    }
    if (req.method === 'POST' && admin && action === 'categories/assign') {
      const args = await input(req);
      fields(args, ['categoryId', 'photoId']);
      await store.assignPhotoCategory(args);
      return json(res, await snapshot(role));
    }
    if (req.method === 'POST' && admin && photo?.[2]) {
      const args = await input(req);
      fields(args, ['status']);
      await store.setUploadStatus(photo[1], args.status);
      return json(res, await snapshot(role));
    }
    if (req.method === 'GET' && photo && !photo[2]) {
      const file = await store.openPhoto(photo[1], { albumOnly: !admin, invitation: role === 'invitation' });
      if (!file) throw new RouteError(404, 'missing');
      if (household) {
        try { await requireInvitation(req, household.id); }
        catch (error) {
          file.stream.destroy();
          throw error;
        }
      }
      res.writeHead(200, { ...commonHeaders, 'Content-Type': file.type, 'Content-Length': file.size });
      return pipeline(file.stream, res);
    }
    throw new RouteError(404, 'missing');
  }

  const reasons = {
    'invalid-image': 'invalid',
    'too-large': 'size',
    'not-found': 'missing',
  };
  return createServer((req, res) => {
    serve(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (!req.complete) req.resume();
      const status = error.status || 500;
      const reason = reasons[error.reason] || error.reason || 'failed';
      return json(res, { ok: false, reason }, status);
    });
  });
}

async function main() {
  const socket = process.env.RSVP_PHOTO_SOCKET;
  const port = Number(process.env.RSVP_PHOTO_PORT);
  if (socket ? !isAbsolute(socket) : !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Provide an absolute RSVP_PHOTO_SOCKET or a disposable loopback port');
  }
  const keyFile = process.env.RSVP_PHOTO_AUTH_KEY_FILE;
  if (!keyFile || !isAbsolute(keyFile)) throw new Error('Provide RSVP_PHOTO_AUTH_KEY_FILE');
  const { createGoogleDrive, driveConfigFromEnv } = require('./google-drive.cjs');
  const storageRoot = process.env.RSVP_PHOTO_ROOT;
  let drive;
  try {
    const config = driveConfigFromEnv(process.env);
    if (config?.redirectUri && config.redirectUri !== new URL(driveCallback, process.env.RSVP_PHOTO_ORIGIN).href)
      throw new Error('Google Drive redirect must use this RSVP origin and callback path.');
    drive = createGoogleDrive({ storageRoot, config });
  } catch (_) {
    console.error('Google Drive is unavailable. Review the private Photo Sharing configuration.');
  }
  const server = createPhotoServer({
    origin: process.env.RSVP_PHOTO_ORIGIN,
    storageRoot,
    anonKey: (await readFile(keyFile, 'utf8')).trim(),
    drive,
    supabaseURL: process.env.RSVP_PHOTO_SUPABASE_URL || localSupabase,
    enableInvitations: process.env.RSVP_PHOTO_ENABLE_GUESTS === 'true',
  });
  if (socket) {
    server.listen(socket, () => {
      chmod(socket, 0o660).catch(() => {
        console.error('Could not set the local Photo Sharing socket permissions');
        server.close();
        process.exitCode = 1;
      });
    });
  } else {
    server.listen(port, '127.0.0.1');
  }
}

module.exports = { createPhotoServer };
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
