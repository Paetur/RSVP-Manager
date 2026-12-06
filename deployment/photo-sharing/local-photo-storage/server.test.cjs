const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { once } = require('node:events');
const { request: httpRequest } = require('node:http');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const { createGoogleDrive } = require('./google-drive.cjs');
const { createPhotoServer } = require('./server.cjs');

const origin = 'https://rsvp.example.test';
const siteHost = 'rsvp.example.test';
const localAuth = 'http://127.0.0.1:54321/rest/v1/rpc/admin_get_access';
const anonKey = 'sb_publishable_photo_test';
const bearer = 'Bearer test.token.signature';
const otherBearer = 'Bearer second.valid.organizer';
const userId = '11111111-1111-4111-8111-111111111111';
const sessionId = '33333333-3333-4333-8333-333333333333';
const sampleHouseholdId = '22222222-2222-4222-8222-222222222222';
const sample = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2kAAAAASUVORK5CYII=',
  'base64',
);

function withJpegCapture(jpeg, date, { offset, bigEndian = false } = {}) {
  const payload = Buffer.alloc(83);
  const w16 = (value, at) => bigEndian ? payload.writeUInt16BE(value, at) : payload.writeUInt16LE(value, at);
  const w32 = (value, at) => bigEndian ? payload.writeUInt32BE(value, at) : payload.writeUInt32LE(value, at);
  function tag(at, id, type, count, value) {
    w16(id, at);
    w16(type, at + 2);
    w32(count, at + 4);
    w32(value, at + 8);
  }
  payload.write(bigEndian ? 'MM' : 'II');
  w16(42, 2);
  w32(8, 4);
  w16(1, 8);
  tag(10, 0x8769, 4, 1, 26);
  w16(offset ? 2 : 1, 26);
  tag(28, 0x9003, 2, 20, 56);
  payload.write(date, 56);
  if (offset) {
    tag(40, 0x9011, 2, 7, 76);
    payload.write(offset, 76);
  }
  const segment = Buffer.from([0xff, 0xe1, 0, 0]);
  const identifier = Buffer.from('Exif\0\0');
  segment.writeUInt16BE(2 + identifier.length + payload.length, 2);
  return Buffer.concat([jpeg.subarray(0, 2), segment, identifier, payload, jpeg.subarray(2)]);
}

async function fixture(t, { drive, driveFetcher, driveConfig, invitations, supabaseURL } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'rsvp-local-photo-test-'));
  let level = 'edit';
  let live = true;
  let offline = false;
  let now = 1000;
  let checked = 0;
  let invitationChecks = 0;
  const authURL = supabaseURL ? supabaseURL + '/rest/v1/rpc/admin_get_access' : localAuth;
  const gateway = (supabaseURL ?? 'http://127.0.0.1:54321') + '/functions/v1/guest-gateway';
  const server = createPhotoServer({
    origin,
    anonKey,
    storageRoot: root,
    drive: driveFetcher ? createGoogleDrive({ storageRoot: root, config: driveConfig, fetcher: driveFetcher, clock: () => now }) : drive,
    clock: () => now,
    enableInvitations: !!invitations,
    supabaseURL,
    fetcher: async (url, options) => {
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.apikey, anonKey);
      if (url === gateway) {
        invitationChecks++;
        assert.ok(invitations);
        assert.equal(options.headers.origin, undefined);
        assert.equal(options.headers.authorization, undefined);
        const { action, args } = JSON.parse(options.body);
        assert.equal(action, 'get_invitation_v2');
        assert.deepEqual(Object.keys(args), ['p_code']);
        if (offline) throw new Error('disposable auth offline');
        return Response.json(invitations.get(args.p_code) ?? null);
      }
      ++checked;
      assert.equal(url, authURL);
      assert.equal(options.body, '{}');
      if (offline) throw new Error('disposable auth offline');
      const auth = options.headers.authorization;
      if (!live || (auth !== bearer && auth !== otherBearer)) return new Response(null, { status: 401 });
      return Response.json({
        state: 'active',
        user_id: auth === bearer ? userId : '55555555-5555-4555-8555-555555555555',
        session_id: auth === bearer ? sessionId : '66666666-6666-4666-8666-666666666666',
        permissions: { sections: { settings: level } },
      });
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const address = 'http://127.0.0.1:' + server.address().port;
  async function request(route, { cookie, auth, body, method = 'GET', host = siteHost, site, uploadId, categoryId, householdId } = {}) {
    const headers = { host };
    if (site !== undefined || method === 'POST') headers.origin = site ?? origin;
    if (auth) headers.authorization = auth;
    if (cookie) headers.cookie = cookie;
    if (uploadId) headers['x-upload-id'] = uploadId;
    if (categoryId !== undefined) headers['x-photo-category'] = categoryId;
    if (householdId !== undefined) headers['x-photo-household'] = householdId;
    if (body instanceof FormData) {
      const encoded = new Request(address, { method: 'POST', body });
      headers['content-type'] = encoded.headers.get('content-type');
      body = Buffer.from(await encoded.arrayBuffer());
    } else if (body) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(body);
    }
    if (body) headers['content-length'] = Buffer.byteLength(body);
    return new Promise((resolve, reject) => {
      const req = httpRequest(address + '/photo-local/' + route, { method, headers }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve(new Response(Buffer.concat(chunks), {
          status: res.statusCode, headers: res.headers,
        })));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  function bootstrap(role, options) {
    return request('session', { method: 'POST', auth: bearer, body: { role }, ...options });
  }
  async function cookie(role, options) {
    const response = await bootstrap(role, options);
    assert.equal(response.status, 200);
    const value = response.headers.get('set-cookie');
    assert.match(value, new RegExp('^__Secure-rsvp-photo-' + role + '=[a-f0-9]{64};'));
    assert.match(value, new RegExp('Path=/photo-local/' + role + '/'));
    assert.match(value, /Max-Age=600; Secure; HttpOnly; SameSite=Strict/);
    assert.deepEqual(await response.json(), { ok: true, expiresIn: 600 });
    return value.split(';')[0];
  }
  return {
    root, request, bootstrap, cookie,
    get checked() { return checked; },
    get invitationChecks() { return invitationChecks; },
    changeLevel(value) { level = value; },
    revoke() { live = false; },
    disconnect() { offline = true; },
    advance(value) { now += value; },
  };
}

test('requires the approved HTTPS origin, active settings access, and the matching role session', async t => {
  const app = await fixture(t);
  assert.equal((await app.request('admin/state')).status, 401);
  assert.equal((await app.bootstrap('admin', { host: 'wrong.example.test' })).status, 403);
  assert.equal((await app.bootstrap('admin', { site: 'https://wrong.example.test' })).status, 403);
  assert.equal((await app.bootstrap('admin', { auth: null })).status, 401);
  assert.equal((await app.bootstrap('admin', { auth: 'Bearer other.valid.signature' })).status, 401);
  assert.equal((await app.bootstrap('invalid')).status, 400);
  app.changeLevel('none');
  assert.equal((await app.bootstrap('admin')).status, 403);

  app.changeLevel('view');
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const preview = await app.cookie('preview');
  assert.equal((await app.request('admin/state', { cookie: admin })).status, 200);
  assert.equal((await app.request('guest/state', { cookie: guest })).status, 200);
  const previewState = await app.request('preview/state', { cookie: preview });
  assert.equal(previewState.status, 200);
  assert.deepEqual(await previewState.json(), { ok: true, settings: { albumEnabled: false, destinationReady: false }, uploads: [] });
  assert.equal((await app.request('admin/state', { cookie: guest })).status, 401);
  assert.equal((await app.request('admin/state', { cookie: guest.replace('-guest=', '-admin=') })).status, 401);
  assert.equal((await app.request('guest/state', { cookie: admin })).status, 401);
  assert.equal((await app.request('preview/state', { cookie: guest })).status, 401);
  assert.equal((await app.request('guest/state', { cookie: preview.replace('-preview=', '-guest=') })).status, 401);
  assert.equal((await app.request('admin/state', { cookie: preview.replace('-preview=', '-admin=') })).status, 401);
  assert.equal((await app.request('admin/settings', { method: 'POST', cookie: admin, body: { albumEnabled: true } })).status, 403);

  app.changeLevel('edit');
  assert.equal((await app.request('admin/settings', { method: 'POST', cookie: admin, body: { albumEnabled: true } })).status, 200);
  const checked = app.checked;
  app.revoke();
  assert.equal((await app.request('admin/state', { cookie: admin })).status, 401);
  assert.equal((await app.request('preview/state', { cookie: preview })).status, 401);
  assert.equal(app.checked, checked + 2);
});

test('expires the application session and fails closed when Supabase cannot verify it', async t => {
  const app = await fixture(t);
  const cookie = await app.cookie('admin');
  app.disconnect();
  assert.equal((await app.request('admin/state', { cookie })).status, 503);
  const checked = app.checked;
  app.advance(600001);
  assert.equal((await app.request('admin/state', { cookie })).status, 401);
  assert.equal(app.checked, checked);
});

const firstCode = 'ABCDEFGH';
const secondCode = 'BCDEFGHJ';
const firstHousehold = '77777777-7777-4777-8777-777777777777';
const secondHousehold = '88888888-8888-4888-8888-888888888888';

function invitation(id, guestCount = 1) {
  return {
    household: { id, name: 'Private ' + id },
    guests: Array.from({ length: guestCount }, () => ({ id: randomUUID() })),
    eventData: { event: { event_name: 'Synthetic celebration' } },
  };
}

function bootstrapInvitation(app, code, options) {
  return app.request('session', { method: 'POST', body: { role: 'invitation', code }, ...options });
}

async function invitationCookie(app, code, householdId) {
  const response = await bootstrapInvitation(app, code);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, expiresIn: 600, householdId });
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /^__Secure-rsvp-photo-invitation=[a-f0-9]{64}; Path=\/photo-local\/invitation\/; Max-Age=600; Secure; HttpOnly; SameSite=Strict$/);
  return cookie.split(';')[0];
}

test('isolates invitation quotas and retries, shares only approved media, and keeps Sample originals private', async t => {
  const invitations = new Map([
    [firstCode, invitation(firstHousehold)],
    [secondCode, invitation(secondHousehold, 2)],
    ['CDEFGHJK', invitation(sampleHouseholdId)],
  ]);
  const app = await fixture(t, { invitations, supabaseURL: 'https://supabase.example.test' });
  assert.equal((await bootstrapInvitation(app, firstCode, { site: 'https://foreign.example.test' })).status, 403);
  assert.equal((await bootstrapInvitation(app, 'invalid')).status, 401);
  assert.equal((await bootstrapInvitation(app, 'CDEFGHJK')).status, 401);
  const admin = await app.cookie('admin');
  const sampleCookie = await app.cookie('guest');
  const first = await invitationCookie(app, firstCode, firstHousehold);
  const second = await invitationCookie(app, secondCode, secondHousehold);
  assert.equal((await app.request('admin/state', { cookie: first })).status, 401);
  assert.equal((await app.request('invitation/state', { cookie: admin, householdId: firstHousehold })).status, 401);
  assert.equal((await app.request('invitation/state', { cookie: first, householdId: secondHousehold })).status, 401);
  assert.equal((await app.request('invitation/state', { cookie: first })).status, 401);
  const directory = join(app.root, 'configured');
  assert.equal((await app.request('admin/settings', {
    method: 'POST', cookie: admin, body: { localDirectory: directory, albumEnabled: true, perGuestLimit: 1, collapseCompletedResponses: false },
  })).status, 200);

  const uploadId = randomUUID();
  const upload = (cookie, householdId, id = uploadId) => app.request('invitation/uploads', {
    method: 'POST', cookie, householdId, body: photosForm(), uploadId: id,
  });
  const approve = id => app.request('admin/photos/' + id + '/status', {
    method: 'POST', cookie: admin, body: { status: 'approved' },
  });
  const sampleUpload = await app.request('guest/uploads', { method: 'POST', cookie: sampleCookie, body: photosForm() });
  assert.equal(sampleUpload.status, 201);
  const sampleId = (await sampleUpload.json()).uploads[0].id;
  assert.equal((await approve(sampleId)).status, 200);

  const firstUpload = await upload(first, firstHousehold);
  assert.equal(firstUpload.status, 201);
  const firstState = await firstUpload.json();
  assert.deepEqual(firstState.household, { id: firstHousehold, guestCount: 1 });
  const [firstPhoto] = firstState.uploads;
  assert.equal(firstState.uploads.length, 1);
  assert.equal(firstPhoto.householdId, firstHousehold);
  assert.equal(firstPhoto.status, 'pending');
  assert.equal(firstPhoto.src, undefined);
  assert.equal(firstPhoto.categoryName, undefined);
  assert.equal(firstState.settings.localDirectory, undefined);
  assert.equal(firstState.settings.collapseCompletedResponses, false);
  const retry = await upload(first, firstHousehold);
  assert.equal(retry.status, 201);
  assert.equal((await retry.json()).uploads[0].id, firstPhoto.id);
  assert.equal((await upload(first, firstHousehold, randomUUID())).status, 409);
  assert.equal((await upload(second, firstHousehold)).status, 401);

  // The same client request ID belongs to a different household here.
  const secondUpload = await upload(second, secondHousehold);
  assert.equal(secondUpload.status, 201);
  const secondState = await secondUpload.json();
  assert.equal(secondState.household.guestCount, 2);
  const [secondPhoto] = secondState.uploads;
  assert.equal(secondState.uploads.length, 1);
  assert.equal(secondPhoto.householdId, secondHousehold);
  assert.notEqual(secondPhoto.id, firstPhoto.id);
  assert.equal((await approve(firstPhoto.id)).status, 200);
  const calls = app.invitationChecks;
  const stateRequest = () => app.request('invitation/state', { cookie: second, householdId: secondHousehold });
  const shared = (await (await stateRequest()).json()).uploads.find(photo => photo.id === firstPhoto.id);
  assert.ok(shared);
  assert.equal(shared.householdId, undefined);
  assert.equal(shared.householdName, undefined);
  assert.equal(shared.categoryName, undefined);
  assert.equal(shared.src, `/photo-local/invitation/photos/${firstPhoto.id}?household=${secondHousehold}`);
  const visible = await app.request(shared.src.slice('/photo-local/'.length), { cookie: second });
  assert.equal(visible.status, 200);
  assert.deepEqual(Buffer.from(await visible.arrayBuffer()), sample);
  assert.equal(app.invitationChecks, calls, 'album thumbnails share the recent gateway check');
  assert.equal((await app.request(shared.src.slice('/photo-local/'.length), { cookie: first })).status, 401);
  assert.equal((await app.request(`invitation/photos/${sampleId}?household=${secondHousehold}`, { cookie: second })).status, 404);
  assert.equal((await app.request(`invitation/photos/${secondPhoto.id}?household=${secondHousehold}`, { cookie: second })).status, 404);
  assert.equal((await app.request(`invitation/photos/${firstPhoto.id}/status`, {
    method: 'POST', cookie: second, householdId: secondHousehold, body: { status: 'hidden' },
  })).status, 404);
});

test('requires explicit invitation enablement and rechecks a live invitation before persisting uploads', async t => {
  const disabled = await fixture(t);
  assert.equal((await bootstrapInvitation(disabled, firstCode)).status, 404);
  const invitations = new Map([[firstCode, invitation(firstHousehold)]]);
  const app = await fixture(t, { invitations });
  const admin = await app.cookie('admin');
  assert.equal((await app.request('admin/settings', {
    method: 'POST', cookie: admin, body: { localDirectory: join(app.root, 'configured') },
  })).status, 200);
  const guest = await invitationCookie(app, firstCode, firstHousehold);
  const state = () => app.request('invitation/state', { cookie: guest, householdId: firstHousehold });
  invitations.delete(firstCode);
  // Even while a cached read can complete, writing must recheck the invitation.
  assert.equal((await state()).status, 200);
  assert.equal((await app.request('invitation/uploads', {
    method: 'POST', cookie: guest, householdId: firstHousehold, body: photosForm(), uploadId: randomUUID(),
  })).status, 401);
  assert.equal((await state()).status, 401);
  assert.deepEqual((await (await app.request('admin/state', { cookie: admin })).json()).uploads, []);

  invitations.set(firstCode, invitation(firstHousehold));
  const readOnlyGuest = await invitationCookie(app, firstCode, firstHousehold);
  const read = () => app.request('invitation/state', { cookie: readOnlyGuest, householdId: firstHousehold });
  app.advance(15_001);
  app.disconnect();
  assert.equal((await read()).status, 503);
  app.advance(600_001);
  assert.equal((await read()).status, 401);
});

const deviceClient = {
  clientId: 'synthetic-device.apps.googleusercontent.com',
  clientSecret: 'synthetic-device-secret',
};
const deviceScope = 'https://www.googleapis.com/auth/drive.file';
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
const deviceToken = 'synthetic-device-code';
const refreshToken = 'synthetic-device-refresh-token';
const deviceCredentials = '.google-drive-device-credentials.json';
const consent = { verificationUrl: 'https://www.google.com/device', userCode: 'Rsvp-CODE', pollAfter: 5000 };

function mockGoogleDevice(poll) {
  let starts = 0;
  let polls = 0;
  return {
    get starts() { return starts; },
    get polls() { return polls; },
    async fetcher(url, { body, method, redirect }) {
      assert.equal(method, 'POST');
      assert.equal(redirect, 'error');
      if (url === 'https://oauth2.googleapis.com/device/code') {
        ++starts;
        assert.deepEqual(Object.fromEntries(body), { client_id: deviceClient.clientId, scope: deviceScope });
        return Response.json({
          device_code: deviceToken,
          user_code: consent.userCode,
          verification_url: consent.verificationUrl,
          interval: consent.pollAfter / 1000,
          expires_in: 90,
        });
      }
      assert.equal(url, 'https://oauth2.googleapis.com/token');
      assert.deepEqual(Object.fromEntries(body), {
        client_id: deviceClient.clientId,
        client_secret: deviceClient.clientSecret,
        device_code: deviceToken,
        grant_type: deviceGrant,
      });
      return poll(++polls);
    },
  };
}

function deviceTokenResponse() {
  return Response.json({
    access_token: 'synthetic-device-access', refresh_token: refreshToken,
    expires_in: 3600, token_type: 'Bearer', scope: deviceScope,
  });
}

test('connects Drive through a live settings editor and keeps device credentials private across restarts', async t => {
  const google = mockGoogleDevice(calls => {
    if (calls === 1) return Response.json({ error: 'authorization_pending' }, { status: 428 });
    if (calls === 2) return Response.json({ error: 'slow_down' }, { status: 403 });
    return deviceTokenResponse();
  });
  const app = await fixture(t, { driveFetcher: google.fetcher });
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const post = (action, { body = {}, cookie = admin, site } = {}) =>
    app.request('admin/drive/device/' + action, { method: 'POST', body, cookie, site });
  const start = (options = {}) => post('start', { body: deviceClient, ...options });
  const state = async () => (await (await app.request('admin/state', { cookie: admin })).json()).settings.drive;
  const credentialPath = join(app.root, deviceCredentials);
  assert.equal((await state()).canSetUp, true);
  const guestState = await (await app.request('guest/state', { cookie: guest })).json();
  assert.equal(guestState.settings.drive, undefined);
  assert.equal((await start({ cookie: null })).status, 401);
  assert.equal((await start({ cookie: guest })).status, 401);
  assert.equal((await start({ site: 'https://wrong.example.test' })).status, 403);
  app.changeLevel('view');
  assert.equal((await start()).status, 403);
  app.changeLevel('edit');
  assert.equal((await start({ body: { ...deviceClient, clientId: 'invalid' } })).status, 400);
  assert.equal(google.starts, 0);

  const started = await start();
  assert.equal(started.status, 200);
  assert.match(started.headers.get('cache-control'), /\bno-store\b/);
  const { attemptId, ...publicConsent } = await started.json();
  assert.match(attemptId, /^[\w-]{43}$/);
  assert.deepEqual(publicConsent, { ok: true, ...consent });
  const poll = async (cookie = admin) => (await post('poll', { body: { attemptId }, cookie })).json();
  const other = await app.cookie('admin', { auth: otherBearer });
  assert.deepEqual(await poll(other), { ok: true, status: 'expired' });
  assert.equal((await start({ cookie: other })).status, 409);
  assert.equal((await post('cancel', { body: { attemptId }, cookie: other })).status, 200);
  assert.equal(google.starts, 1);
  await assert.rejects(stat(credentialPath), { code: 'ENOENT' });
  assert.equal((await poll()).status, 'pending');
  assert.equal(google.polls, 0, 'an early poll must never reach Google');
  app.advance(consent.pollAfter);
  assert.deepEqual(await poll(), { ok: true, status: 'pending', pollAfter: 5000 });
  app.advance(5000);
  assert.deepEqual(await poll(), { ok: true, status: 'pending', pollAfter: 10000 });
  app.advance(9999);
  assert.equal((await poll()).status, 'pending');
  assert.equal(google.polls, 2, 'slow_down increases the server-enforced poll interval');
  app.advance(1);
  assert.deepEqual(await poll(), { ok: true, status: 'connected' });

  const saved = await readFile(credentialPath, 'utf8');
  assert.deepEqual(JSON.parse(saved), { ...deviceClient, refreshToken });
  assert.equal((await stat(credentialPath)).mode & 0o777, 0o600);
  const connected = await state();
  assert.equal(connected.connected, true);
  assert.equal(Boolean(connected.canSetUp), false);
  assert.doesNotMatch(JSON.stringify(connected), /synthetic-device/);
  assert.equal((await start()).status, 409);
  assert.equal(google.starts, 1, 'an existing Drive connection cannot be replaced by setup');
  assert.equal(await readFile(credentialPath, 'utf8'), saved);

  const restarted = createGoogleDrive({ storageRoot: app.root, async fetcher(url, options) {
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.deepEqual(Object.fromEntries(options.body), {
        client_id: deviceClient.clientId,
        client_secret: deviceClient.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      return deviceTokenResponse();
    }
    assert.equal(new URL(url).hostname, 'www.googleapis.com');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-device-access');
    return Response.json({ files: [] });
  } });
  assert.equal((await restarted.state()).connected, true);
  assert.deepEqual(await restarted.listFolders(), []);
});

test('cancels, expires or refuses unfinished Drive setup without saving credentials', async t => {
  let app;
  const google = mockGoogleDevice(calls => {
    if (calls === 1) return Response.json({ error: 'access_denied' }, { status: 403 });
    app.changeLevel('view');
    return deviceTokenResponse();
  });
  app = await fixture(t, { driveFetcher: google.fetcher });
  const admin = await app.cookie('admin');
  const post = (action, body = {}) => app.request('admin/drive/device/' + action, { method: 'POST', body, cookie: admin });
  let attemptId;
  const start = async () => {
    const response = await post('start', deviceClient);
    assert.equal(response.status, 200);
    ({ attemptId } = await response.json());
  };
  const poll = async () => (await post('poll', { attemptId })).json();
  const absent = () => assert.rejects(stat(join(app.root, deviceCredentials)), { code: 'ENOENT' });
  await start();
  assert.deepEqual(await (await post('cancel', { attemptId })).json(), { ok: true });
  app.advance(consent.pollAfter);
  assert.notEqual((await poll()).status, 'connected');
  assert.equal(google.polls, 0);
  await absent();

  await start();
  app.advance(90001);
  assert.deepEqual(await poll(), { ok: true, status: 'expired' });
  assert.equal(google.polls, 0);
  await absent();

  await start();
  app.advance(consent.pollAfter);
  assert.deepEqual(await poll(), { ok: true, status: 'denied' });
  await absent();

  await start();
  app.advance(consent.pollAfter);
  assert.equal((await post('poll', { attemptId })).status, 403, 'editor permission is checked again after consent');
  await absent();
});

test('preserves an existing operator-managed Google Drive configuration', async t => {
  const app = await fixture(t, { driveConfig: deviceClient, driveFetcher: () => assert.fail('No setup request may reach Google') });
  const admin = await app.cookie('admin');
  const { settings: { drive } } = await (await app.request('admin/state', { cookie: admin })).json();
  assert.equal(drive.configured, true);
  assert.equal(Boolean(drive.canSetUp), false);
  const attempt = await app.request('admin/drive/device/start', { method: 'POST', body: deviceClient, cookie: admin });
  assert.equal(attempt.status, 409);
  await assert.rejects(stat(join(app.root, deviceCredentials)), { code: 'ENOENT' });
});

test('blocks setup when existing Drive transfers depend on the original account', async t => {
  const app = await fixture(t, { driveFetcher: () => assert.fail('No setup request may reach Google') });
  const admin = await app.cookie('admin');
  const statePath = join(app.root, '.photo-sharing.json');
  const storedState = JSON.stringify({
    locations: [], driveTransfers: { [randomUUID()]: { id: 'existing-file', folderId: 'existing-folder' } },
  });
  await writeFile(statePath, storedState, { mode: 0o600 });
  const { settings: { drive } } = await (await app.request('admin/state', { cookie: admin })).json();
  assert.equal(drive.connected, false);
  assert.equal(Boolean(drive.canSetUp), false);
  const attempt = await app.request('admin/drive/device/start', { method: 'POST', body: deviceClient, cookie: admin });
  assert.equal(attempt.status, 409);
  assert.equal(await readFile(statePath, 'utf8'), storedState);
  await assert.rejects(stat(join(app.root, deviceCredentials)), { code: 'ENOENT' });
});

test('browses and creates only private approved folders with an editor session', async t => {
  const app = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), 'rsvp-local-photo-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const preview = await app.cookie('preview');
  const privateFolder = join(app.root, 'Wedding photos');
  const reserved = ['.organizer-photos', '.hidden', randomUUID(), 'batch-' + randomUUID()];
  for (const name of ['Wedding photos', ...reserved]) await mkdir(join(app.root, name), { mode: 0o700 });
  await mkdir(join(app.root, 'Shared permissions'), { mode: 0o755 });
  await symlink(outside, join(app.root, 'Outside alias'));

  const post = (action, cookie, body) => app.request('admin/' + action, { method: 'POST', cookie, body });
  const list = (directory = '', cookie = admin) => post('folders', cookie, { directory });
  const create = (directory, name, cookie = admin) => post('folders/create', cookie, { directory, name });
  assert.equal((await post('folders', undefined, { directory: '' })).status, 401);
  assert.equal((await list('', guest)).status, 401);
  assert.equal((await app.request('preview/folders', { method: 'POST', cookie: preview, body: { directory: '' } })).status, 404);
  app.changeLevel('view');
  assert.equal((await list()).status, 403);
  assert.equal((await create('', 'Denied')).status, 403);
  app.changeLevel('edit');

  assert.deepEqual(await (await list()).json(), {
    ok: true, directory: app.root, parent: null, folders: [{ name: 'Wedding photos', directory: privateFolder }],
  });
  assert.equal((await list(outside)).status, 400);
  assert.equal((await list(join(app.root, 'Outside alias'))).status, 403);
  assert.equal((await list(join(app.root, 'Shared permissions'))).status, 403);
  assert.equal((await list(join(app.root, 'Missing'))).status, 404);
  for (const name of reserved) assert.equal((await list(join(app.root, name))).status, 400);
  for (const name of [...reserved, '../escape', 'nested/folder', 'nested\\folder', ' ']) {
    assert.equal((await create(privateFolder, name)).status, 400);
  }
  assert.equal((await create(outside, 'No permission')).status, 400);
  assert.equal((await create(join(app.root, 'Outside alias'), 'No permission')).status, 403);
  assert.deepEqual(await readdir(outside), []);

  const newFolder = join(privateFolder, 'Móttøka');
  assert.deepEqual(await (await create(privateFolder, ' Móttøka ')).json(), {
    ok: true, directory: newFolder, parent: privateFolder, folders: [],
  });
  assert.equal((await stat(newFolder)).mode & 0o777, 0o700);
  assert.deepEqual(await (await list(privateFolder)).json(), {
    ok: true, directory: privateFolder, parent: app.root, folders: [{ name: 'Móttøka', directory: newFolder }],
  });
  const duplicate = await create(privateFolder, 'Móttøka');
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), { ok: false, reason: 'folder-exists' });
  const state = await (await app.request('admin/state', { cookie: admin })).json();
  assert.equal(state.settings.destinationReady, false, 'creating a folder does not select it in Photo Sharing settings');
});

test('keeps original bytes under the private root and gates organizer and album media independently', async t => {
  const app = await fixture(t);
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const preview = await app.cookie('preview');
  const directory = join(app.root, 'configured');
  const initial = await (await app.request('admin/state', { cookie: admin })).json();
  assert.equal(initial.settings.suggestedDirectory, join(app.root, 'test-event'));
  assert.equal(initial.settings.destinationReady, false);
  const outside = app.root + '-outside';
  const rejected = await app.request('admin/test-directory', {
    method: 'POST', cookie: admin, body: { directory: outside },
  });
  assert.equal(rejected.status, 400);
  await assert.rejects(stat(outside), { code: 'ENOENT' });
  const testResult = await app.request('admin/test-directory', { method: 'POST', cookie: admin, body: { directory } });
  assert.equal(testResult.status, 200);
  assert.deepEqual(await testResult.json(), { ok: true, directory });
  assert.equal((await app.request('admin/settings', {
    method: 'POST', cookie: admin, body: { localDirectory: directory, albumEnabled: true },
  })).status, 200);
  const get = (route, cookie) => app.request(route, { cookie });
  const guestState = await (await get('guest/state', guest)).json();
  assert.equal(guestState.settings.destinationReady, true);
  assert.equal(Object.hasOwn(guestState.settings, 'localDirectory'), false);
  assert.equal(Object.hasOwn(guestState.settings, 'suggestedDirectory'), false);

  const uploadId = randomUUID();
  function upload(cookie) {
    const photos = new FormData();
    photos.append('photos', new Blob([sample], { type: 'image/png' }), 'device-photo.png');
    return app.request('guest/uploads', { method: 'POST', cookie, body: photos, uploadId });
  }
  assert.equal((await upload()).status, 401);
  const response = await upload(guest);
  assert.equal(response.status, 201);
  const sent = await response.json();
  assert.equal(sent.uploadedCount, 1);
  assert.equal(sent.uploads.length, 1);
  const photo = sent.uploads[0];
  assert.equal(photo.householdId, '22222222-2222-4222-8222-222222222222');
  assert.equal(photo.status, 'pending');
  assert.equal(Object.hasOwn(photo, 'src'), false);
  const retry = await (await upload(guest)).json();
  assert.equal(retry.uploads.length, 1);
  assert.equal(retry.uploads[0].id, photo.id);
  const files = (await readdir(directory, { recursive: true })).filter(file => file.endsWith('.png'));
  assert.equal(files.length, 1);
  assert.equal(files[0].includes('device-photo'), false);
  const stored = join(directory, files[0]);
  assert.deepEqual(await readFile(stored), sample);
  assert.equal((await stat(stored)).mode & 0o777, 0o600);

  const adminPath = 'admin/photos/' + photo.id;
  const guestPath = 'guest/photos/' + photo.id;
  const previewPath = 'preview/photos/' + photo.id;
  const previewState = async () => (await get('preview/state', preview)).json();
  assert.deepEqual(await previewState(), { ok: true, settings: { albumEnabled: true, destinationReady: true }, uploads: [] });
  assert.equal((await get(adminPath)).status, 401);
  assert.equal((await get(adminPath, guest)).status, 401);
  assert.equal((await get(guestPath, guest)).status, 404);
  assert.equal((await get(previewPath)).status, 401);
  assert.equal((await get(previewPath, preview)).status, 404);
  const original = await get(adminPath, admin);
  assert.equal(original.status, 200);
  assert.equal(original.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), sample);
  const moderate = status => app.request(adminPath + '/status', { method: 'POST', cookie: admin, body: { status } });
  assert.equal((await moderate('approved')).status, 200);
  const approved = await get(guestPath, guest);
  assert.equal(approved.status, 200);
  assert.deepEqual(Buffer.from(await approved.arrayBuffer()), sample);
  const album = await previewState();
  assert.deepEqual(album.settings, { albumEnabled: true, destinationReady: true });
  assert.equal(album.uploads.length, 1);
  const albumPhoto = album.uploads[0];
  assert.equal(albumPhoto.id, photo.id);
  assert.equal(albumPhoto.name, photo.name);
  assert.equal(albumPhoto.status, 'approved');
  assert.equal(albumPhoto.src, '/photo-local/' + previewPath);
  assert.equal(albumPhoto.order, 0);
  assert.equal(albumPhoto.categoryName, 'Taylor household');
  assert.match(albumPhoto.categoryId, /^household-[A-Za-z0-9_-]{43}$/);
  assert.equal(Object.hasOwn(albumPhoto, 'householdId'), false);
  assert.equal(Object.hasOwn(albumPhoto, 'householdName'), false);
  assert.equal(Object.hasOwn(albumPhoto, 'size'), false);
  const previewPhoto = await get(previewPath, preview);
  assert.equal(previewPhoto.status, 200);
  assert.deepEqual(Buffer.from(await previewPhoto.arrayBuffer()), sample);
  for (const action of ['settings', 'test-directory', 'uploads', 'categories', 'categories/order', 'categories/assign', 'photos/' + photo.id + '/status']) {
    assert.equal((await app.request('preview/' + action, { method: 'POST', cookie: preview, body: {} })).status, 404);
  }
  const toggleAlbum = albumEnabled => app.request('admin/settings', { method: 'POST', cookie: admin, body: { albumEnabled } });
  assert.equal((await toggleAlbum(false)).status, 200);
  assert.deepEqual(await previewState(), { ok: true, settings: { albumEnabled: false, destinationReady: true }, uploads: [] });
  assert.equal((await get(previewPath, preview)).status, 404);
  assert.equal((await toggleAlbum(true)).status, 200);
  assert.equal((await moderate('hidden')).status, 200);
  assert.equal((await get(guestPath, guest)).status, 404);
  assert.equal((await get(previewPath, preview)).status, 404);
  assert.deepEqual(await previewState(), { ok: true, settings: { albumEnabled: true, destinationReady: true }, uploads: [] });
});

test('keeps organizer uploads first and stores editor-only manual order within each source', async t => {
  const app = await fixture(t);
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const preview = await app.cookie('preview');
  const directory = join(app.root, 'configured');
  const settings = body => app.request('admin/settings', { cookie: admin, method: 'POST', body });
  assert.equal((await settings({ localDirectory: directory, albumEnabled: true, perGuestLimit: 1 })).status, 200);
  const post = (route, cookie, body, uploadId) => app.request(route, { method: 'POST', cookie, body, uploadId });
  function upload(role, cookie, count, uploadId) {
    const body = new FormData();
    for (let index = 0; index < count; index++) {
      body.append('photos', new Blob([sample], { type: 'image/png' }), 'device-photo.png');
    }
    return post(role + '/uploads', cookie, body, uploadId);
  }
  const idempotencyKey = randomUUID();
  const householdReceipt = await upload('guest', guest, 4, idempotencyKey);
  assert.equal(householdReceipt.status, 201);
  const household = (await householdReceipt.json()).uploads.map(({ id }) => id);
  assert.equal(household.length, 4);
  assert.equal((await upload('guest', guest, 1)).status, 409, 'household limit remains enforced');
  assert.equal((await settings({ uploadsOpen: false })).status, 200);
  assert.equal((await upload('guest', guest, 1)).status, 409, 'closed guest collection remains enforced');
  const guestAttempt = await upload('admin', guest, 1);
  assert.equal(guestAttempt.status, 401);
  app.changeLevel('view');
  assert.equal((await upload('admin', admin, 2, idempotencyKey)).status, 403);
  app.changeLevel('edit');

  const receipt = await upload('admin', admin, 2, idempotencyKey);
  assert.equal(receipt.status, 201, 'organizer uploads are independent of guest quota and collection');
  const { uploads, uploadedCount } = await receipt.json();
  assert.equal(uploadedCount, 2);
  assert.equal(uploads.length, 6);
  const [first, second, ...householdUploads] = uploads;
  assert.deepEqual(householdUploads.map(photo => photo.id), household);
  for (const photo of [first, second]) {
    assert.equal(photo.source, 'organizer');
    assert.equal(photo.householdId, null);
    assert.equal(photo.householdName, 'Admin');
    assert.equal(photo.categoryId, 'organizer-event');
    assert.equal(photo.categoryName, '');
    assert.equal(photo.status, 'pending');
  }
  const retry = await upload('admin', admin, 2, idempotencyKey);
  assert.equal(retry.status, 201);
  assert.deepEqual((await retry.json()).uploads.map(photo => photo.id), uploads.map(photo => photo.id));
  const savedOriginals = (await readdir(join(directory, '.organizer-photos'), { recursive: true }))
    .filter(file => file.endsWith('.png'));
  assert.equal(savedOriginals.length, 2);
  const getState = async (role, cookie) => (await app.request(role + '/state', { cookie })).json();
  assert.deepEqual((await getState('guest', guest)).uploads.map(photo => photo.id), household);
  const move = { id: second.id, targetId: first.id, after: false };
  assert.equal((await post('admin/order', guest, move)).status, 401);
  app.changeLevel('view');
  assert.equal((await post('admin/order', admin, move)).status, 403);
  app.changeLevel('edit');
  assert.equal((await post('admin/order', admin, { ...move, targetId: household[0] })).status, 400);
  const moved = await post('admin/order', admin, move);
  assert.equal(moved.status, 200);
  assert.deepEqual((await moved.json()).uploads.map(photo => photo.id), [second.id, first.id, ...household]);
  const householdMove = { id: household[3], targetId: household[0], after: false };
  assert.equal((await post('admin/order', admin, householdMove)).status, 200);
  assert.equal((await settings({ uploadsOpen: true })).status, 200);
  assert.deepEqual(
    (await getState('admin', admin)).uploads.map(({ id, order }) => [id, order]),
    [second.id, first.id, household[3], ...household.slice(0, 3)].map((id, order) => [id, order]),
  );
  const extra = await upload('admin', admin, 1);
  assert.equal(extra.status, 201);
  const [newPhoto, ...previousOrder] = (await extra.json()).uploads;
  assert.equal(newPhoto.source, 'organizer');
  assert.deepEqual(previousOrder.slice(0, 2).map(photo => photo.id), [second.id, first.id]);
  for (const id of [first.id, household[1]]) {
    assert.equal((await post(`admin/photos/${id}/status`, admin, { status: 'approved' })).status, 200);
  }
  const previewState = await getState('preview', preview);
  assert.deepEqual(previewState.uploads.map(({ id, order }) => [id, order]), [[first.id, 0], [household[1], 1]]);
  assert.equal(previewState.uploads[0].source, 'organizer');
  assert.equal(Object.hasOwn(previewState.uploads[0], 'householdId'), false);
  assert.equal(Object.hasOwn(previewState.settings, 'manualOrder'), false);
  assert.equal((await post('preview/order', preview, move)).status, 404);
});

test('edits and moves album categories independently of upload attribution and moderation', async t => {
  const app = await fixture(t);
  const directory = join(app.root, 'configured');
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const preview = await app.cookie('preview');
  const request = (role, action = 'state', body, cookie = { admin, guest, preview }[role]) =>
    app.request(role + '/' + action, { cookie, method: body ? 'POST' : 'GET', body });
  const post = (action, body) => request('admin', action, body);
  const state = async role => (await request(role)).json();
  assert.equal((await post('settings', { localDirectory: directory, albumEnabled: true })).status, 200);
  function pngs(count) {
    const form = new FormData();
    for (let index = 0; index < count; index++)
      form.append('photos', new Blob([sample], { type: 'image/png' }), 'photo.png');
    return form;
  }
  assert.equal((await request('guest', 'uploads', pngs(3))).status, 201);
  assert.equal((await post('uploads', pngs(1))).status, 201);
  const first = await state('admin');
  const [organizer, approved, moved, pending] = first.uploads;
  const [eventCategory, household] = first.categories;
  assert.deepEqual(eventCategory, { id: 'organizer-event', name: '', order: 0, deletable: false });
  assert.equal(household.name, 'Taylor household');
  assert.equal(household.order, 1);
  assert.equal(approved.categoryId, household.id);
  assert.equal(organizer.categoryId, eventCategory.id);
  assert.equal(organizer.householdName, 'Admin');
  assert.equal(Object.hasOwn(await state('preview'), 'categories'), false);
  assert.equal(Object.hasOwn((await state('guest')).uploads[0], 'categoryId'), false);

  const rename = { id: household.id, name: 'Taylor family', expectedName: household.name };
  assert.equal((await request('admin', 'categories', rename, guest)).status, 401);
  assert.equal((await request('preview', 'categories', rename)).status, 404);
  app.changeLevel('view');
  assert.equal((await post('categories', rename)).status, 403);
  assert.equal((await post('categories/order', { id: household.id, direction: -1 })).status, 403);
  assert.equal((await post('categories/assign', { photoId: moved.id, categoryId: household.id })).status, 403);
  app.changeLevel('edit');
  assert.equal((await post('categories', { id: null, name: '   ' })).status, 400);
  assert.equal((await post('categories', { id: null, name: 'Line\nbreak' })).status, 400);

  for (const id of [organizer.id, approved.id, moved.id]) {
    assert.equal((await post('photos/' + id + '/status', { status: 'approved' })).status, 200);
  }
  const files = (await readdir(directory, { recursive: true }))
    .filter(name => name.endsWith('manifest.json') || name.endsWith('.png'));
  const originalFiles = await Promise.all(files.map(name => readFile(join(directory, name))));
  const receipts = await Promise.all([post('categories', rename), post('categories', { ...rename, name: 'Other name' })]);
  assert.deepEqual(receipts.map(response => response.status).sort(), [200, 409]);
  const renamed = (await state('admin')).categories.find(category => category.id === household.id);
  assert.equal(renamed.id, household.id);
  assert.ok(['Taylor family', 'Other name'].includes(renamed.name));
  assert.equal((await post('categories', { id: null, name: ' Only pending ' })).status, 200);
  assert.equal((await post('categories', { id: null, name: 'Ceremony' })).status, 200);
  const [, , onlyPending, ceremony] = (await state('admin')).categories;
  assert.equal(onlyPending.name, 'Only pending');
  assert.equal((await post('categories/order', { id: ceremony.id, direction: -1 })).status, 200);
  assert.equal((await post('categories/order', { id: ceremony.id, direction: -1 })).status, 200);
  assert.equal((await post('categories/order', { id: onlyPending.id, direction: -1 })).status, 200);
  assert.equal((await post('categories/assign', { photoId: organizer.id, categoryId: ceremony.id })).status, 200);
  assert.equal((await post('categories/assign', { photoId: moved.id, categoryId: 'invalid' })).status, 404);
  assert.equal((await post('categories/assign', { photoId: moved.id, categoryId: ceremony.id })).status, 200);
  assert.equal((await post('categories/assign', { photoId: pending.id, categoryId: onlyPending.id })).status, 200);
  assert.equal((await post('settings', { uploadsOpen: false })).status, 200);

  const stored = await state('admin');
  assert.deepEqual(stored.categories.map(category => category.id), [eventCategory.id, ceremony.id, onlyPending.id, household.id]);
  assert.equal(stored.uploads.find(photo => photo.id === organizer.id).categoryId, ceremony.id);
  assert.equal(stored.uploads.find(photo => photo.id === organizer.id).householdName, 'Admin');
  assert.equal(stored.uploads.find(photo => photo.id === moved.id).householdName, 'Taylor household');
  assert.equal(stored.uploads.find(photo => photo.id === pending.id).status, 'pending');
  for (const role of ['guest', 'preview']) {
    const album = await state(role);
    assert.equal(Object.hasOwn(album, 'categories'), false);
    assert.equal(JSON.stringify(album).includes(onlyPending.name), false);
    const published = album.uploads.filter(photo => photo.status === 'approved');
    assert.equal(published[0].id, organizer.id);
    assert.deepEqual(published.slice(1).map(photo => [photo.id, photo.categoryName, photo.categoryOrder]), [
      [approved.id, renamed.name, 1], [moved.id, 'Ceremony', 0],
    ]);
    assert.equal(published.some(photo => Object.hasOwn(photo, 'householdName')), false);
    if (role === 'preview') assert.equal(published.some(photo => Object.hasOwn(photo, 'householdId')), false);
  }
  assert.deepEqual(await Promise.all(files.map(name => readFile(join(directory, name)))), originalFiles);
});

test('deletes only empty photo categories, including a reassigned household category', async t => {
  const app = await fixture(t);
  const directory = join(app.root, 'configured');
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const preview = await app.cookie('preview');
  const post = (action, body, cookie = admin) =>
    app.request('admin/' + action, { cookie, method: 'POST', body });
  const state = async () => (await app.request('admin/state', { cookie: admin })).json();
  const upload = () => app.request('guest/uploads', { cookie: guest, method: 'POST', body: photosForm() });
  const remove = category => ({ id: category.id, expectedName: category.name });
  const endpoint = 'categories/delete';
  assert.equal((await post('settings', { localDirectory: directory, albumEnabled: true })).status, 200);

  const added = await (await post('categories', { id: null, name: 'Temporary' })).json();
  const [eventCategory, empty] = added.categories;
  assert.equal(empty.deletable, true);
  assert.equal(eventCategory.deletable, false);
  assert.equal((await post(endpoint, remove(eventCategory))).status, 409);
  assert.equal((await post(endpoint, remove(empty), guest)).status, 401);
  assert.equal((await app.request('preview/' + endpoint, { cookie: preview, method: 'POST', body: remove(empty) })).status, 404);
  app.changeLevel('view');
  assert.equal((await post(endpoint, remove(empty))).status, 403);
  app.changeLevel('edit');
  assert.equal((await post(endpoint, { id: empty.id })).status, 400);
  assert.equal((await post(endpoint, { ...remove(empty), expectedName: 'Previous name' })).status, 409);
  const deleted = await (await post(endpoint, remove(empty))).json();
  assert.deepEqual(deleted.categories, [eventCategory]);

  const { uploads: [photo] } = await (await upload()).json();
  const household = (await state()).categories.find(category => category.id !== eventCategory.id);
  assert.equal(household.deletable, false);
  assert.equal((await post(endpoint, remove(household))).status, 409);
  assert.equal((await post('categories/assign', { photoId: photo.id, categoryId: eventCategory.id })).status, 200);
  assert.equal((await post('photos/' + photo.id + '/status', { status: 'approved' })).status, 200);
  assert.equal((await post('photos/' + photo.id + '/status', { status: 'hidden' })).status, 200);
  assert.equal((await post('categories', { id: null, name: 'Hidden photos' })).status, 200);
  const hidden = (await state()).categories.find(category => category.name === 'Hidden photos');
  assert.equal((await post('categories/assign', { photoId: photo.id, categoryId: hidden.id })).status, 200);
  assert.equal((await post(endpoint, remove(hidden))).status, 409);

  assert.equal((await state()).categories.find(category => category.id === household.id).deletable, true);
  assert.equal((await post(endpoint, remove(household))).status, 200);
  const preserved = await state();
  assert.equal(preserved.categories.some(category => category.id === household.id), false);
  assert.equal(preserved.uploads[0].categoryId, hidden.id);
  assert.equal(preserved.uploads[0].status, 'hidden');
  const original = await app.request('admin/photos/' + photo.id, { cookie: admin });
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), sample);

  assert.equal((await upload()).status, 201);
  const newState = await state();
  assert.equal(newState.categories.find(category => category.id === household.id).deletable, false);
  assert.equal(newState.uploads.find(upload => upload.id === photo.id).categoryId, hidden.id);

  const race = await (await post('categories', { id: null, name: 'Concurrent assignment' })).json();
  const target = race.categories.find(category => category.name === 'Concurrent assignment');
  const [assignResult, removeResult] = await Promise.all([
    post('categories/assign', { photoId: photo.id, categoryId: target.id }),
    post(endpoint, remove(target)),
  ]);
  const assigned = assignResult.status === 200;
  assert.equal(assignResult.status, assigned ? 200 : 404);
  assert.equal(removeResult.status, assigned ? 409 : 200);
  const settled = await state();
  assert.equal(settled.categories.some(category => category.id === target.id), assigned);
  assert.equal(settled.uploads.find(upload => upload.id === photo.id).categoryId, assigned ? target.id : hidden.id);
});

function photosForm(count = 1) {
  const form = new FormData();
  for (let index = 0; index < count; index++)
    form.append('photos', new Blob([sample], { type: 'image/png' }), 'photo.png');
  return form;
}

function fakeDrive() {
  const folders = new Map([['drive-folder-1', { id: 'drive-folder-1', name: 'RSVP photos' }]]);
  const files = new Map();
  const attempts = new Map();
  const disconnectAfterWrite = new Set();
  const invalidDigest = new Set();
  const failDelete = new Set(), disconnectAfterDelete = new Set();
  let initiator;
  const unavailable = () => Object.assign(new Error('disposable Drive failure'), { reason: 'drive-unavailable', status: 503 });
  return {
    files, attempts, disconnectAfterWrite, invalidDigest, failDelete, disconnectAfterDelete,
    async state() { return { configured: true, canConnect: true, connected: true }; },
    async getFolder(id) {
      if (!folders.has(id)) throw Object.assign(new Error('unknown folder'), { reason: 'missing', status: 404 });
      return folders.get(id);
    },
    async listFolders() { return [...folders.values()]; },
    async createFolder({ name }) {
      const folder = { id: `drive-folder-${folders.size + 1}`, name };
      folders.set(folder.id, folder);
      return folder;
    },
    async beginConnection(key) {
      initiator = key;
      return { url: 'https://accounts.example.test/consent' };
    },
    async finishConnection({ code, state }, validate) {
      if (!initiator || code !== 'test-code' || state !== 'test-state') throw unavailable();
      const key = initiator;
      initiator = null;
      assert.equal(await validate(key), true);
    },
    async reserveFileId() { return 'drive-photo-' + randomUUID(); },
    async putPhoto({ id, photoId, folderId, bytes, type }) {
      attempts.set(photoId, [...attempts.get(photoId) || [], id]);
      const md5Checksum = createHash('md5').update(bytes).digest('hex');
      const existed = files.get(id);
      if (existed)
        assert.deepEqual([existed.photoId, existed.folderId, existed.bytes], [photoId, folderId, bytes]);
      files.set(id, { photoId, folderId, type, bytes, md5Checksum });
      if (disconnectAfterWrite.delete(photoId)) throw unavailable();
      return { id, size: bytes.length, md5Checksum: invalidDigest.delete(photoId) ? '0'.repeat(32) : md5Checksum };
    },
    async deletePhoto({ id, photoId, folderId, type, size, md5Checksum }) {
      if (failDelete.delete(photoId)) throw unavailable();
      const file = files.get(id);
      if (!file) return;
      assert.deepEqual([photoId, folderId, type, size, md5Checksum ?? file.md5Checksum],
        [file.photoId, file.folderId, file.type, file.bytes.length, file.md5Checksum]);
      files.delete(id);
      if (disconnectAfterDelete.delete(photoId)) throw unavailable();
    },
    async openPhoto({ id, photoId, folderId, type, size, md5Checksum }) {
      const file = files.get(id);
      assert.ok(file, 'the durable remote pointer resolves an existing file');
      assert.deepEqual([photoId, folderId, type, size, md5Checksum],
        [file.photoId, file.folderId, file.type, file.bytes.length, file.md5Checksum]);
      return { stream: Readable.from([file.bytes]), type, size };
    },
  };
}

test('routes guest uploads only to the saved default and preserves existing originals', async t => {
  const drive = fakeDrive();
  let connected = true;
  const driveState = drive.state;
  drive.state = async () => ({ ...await driveState(), connected });
  const app = await fixture(t, { drive });
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const localDirectory = join(app.root, 'uploads');
  await mkdir(localDirectory, { mode: 0o700 });
  await writeFile(join(app.root, '.photo-sharing.json'), JSON.stringify({
    settings: { localDirectory, perGuestLimit: 1, localStorageLimitGb: 4, storageLimitGb: 6 },
    locations: [localDirectory],
  }), { mode: 0o600 });

  const post = (route, body, cookie = admin) => app.request(route, { method: 'POST', body, cookie });
  const changeDefault = (guestStorageProvider, cookie) => post('admin/storage/default', { guestStorageProvider }, cookie);
  const upload = (suffix = '', count = 1) => app.request('guest/uploads' + suffix, {
    method: 'POST', cookie: guest, body: photosForm(count), uploadId: randomUUID(),
  });
  const state = async (role, cookie) => (await app.request(role + '/state', { cookie })).json();

  const legacy = await state('guest', guest);
  assert.equal(legacy.settings.guestStorageProvider, 'local');
  assert.equal(legacy.settings.guestStorageLimitGb, 4);
  assert.equal(legacy.settings.destinationReady, true);
  assert.equal((await changeDefault('drive', guest)).status, 401);
  app.changeLevel('view');
  assert.equal((await changeDefault('drive')).status, 403);
  app.changeLevel('edit');
  assert.equal((await changeDefault('archive')).status, 400);
  const unready = await changeDefault('drive');
  assert.equal(unready.status, 409);
  assert.equal((await unready.json()).reason, 'drive-unavailable');

  const localUpload = await upload();
  assert.equal(localUpload.status, 201);
  const [local] = (await localUpload.json()).uploads;
  const localImages = (await readdir(localDirectory, { recursive: true })).filter(name => name.endsWith('.png'));
  assert.equal(localImages.length, 1);
  assert.deepEqual(await readFile(join(localDirectory, localImages[0])), sample);

  assert.equal((await post('admin/drive/folder', { id: 'drive-folder-1' })).status, 200);
  assert.equal((await changeDefault('drive')).status, 200);
  const selected = await state('guest', guest);
  assert.equal(selected.settings.guestStorageProvider, 'drive');
  assert.equal(selected.settings.guestStorageLimitGb, 6);
  assert.equal(selected.settings.destinationReady, true);
  assert.equal(Object.hasOwn(selected.settings, 'drive'), false);
  assert.equal(Object.hasOwn(selected.settings, 'localDirectory'), false);
  assert.equal((await app.request('guest/uploads/drive', { method: 'POST', cookie: guest, body: photosForm() })).status, 404);
  const driveUpload = await upload('?storageProvider=local');
  assert.equal(driveUpload.status, 201, 'guest-supplied query parameters do not override the default');
  const [inDrive] = [...drive.files.values()];
  assert.equal(inDrive.folderId, 'drive-folder-1');
  assert.deepEqual(inDrive.bytes, sample);
  const byId = new Map((await state('admin', admin)).uploads.map(photo => [photo.id, photo]));
  assert.equal(byId.get(local.id).storageProvider, 'local');
  assert.equal(byId.get(inDrive.photoId).storageProvider, 'drive');
  assert.equal(byId.get(inDrive.photoId).source, 'household');
  assert.equal(byId.get(inDrive.photoId).status, 'pending');
  assert.deepEqual((await readdir(app.root, { recursive: true })).filter(name => name.endsWith('.png')),
    [join('uploads', localImages[0])], 'only the prior Local upload remains as a local original');

  connected = false;
  assert.equal((await state('guest', guest)).settings.destinationReady, false);
  const disconnected = await upload();
  assert.equal(disconnected.status, 409);
  assert.equal((await disconnected.json()).reason, 'drive-unavailable');
  assert.equal((await state('guest', guest)).uploads.length, 2);
  assert.deepEqual((await readdir(localDirectory, { recursive: true })).filter(name => name.endsWith('.png')), localImages);
  connected = true;

  assert.equal((await post('admin/settings', { uploadsOpen: false })).status, 200);
  const closed = await upload();
  assert.equal(closed.status, 409);
  assert.equal((await closed.json()).reason, 'closed');
  assert.equal((await post('admin/settings', { uploadsOpen: true })).status, 200);
  assert.equal((await upload('', 2)).status, 201);
  const full = await upload();
  assert.equal(full.status, 409);
  assert.equal((await full.json()).reason, 'limit');
  assert.equal(drive.files.size, 3, 'one Local and three Drive originals exhaust the shared household limit');
});

test('retries a guest Drive upload at its original destination after the default and folder change', async t => {
  const drive = fakeDrive();
  const put = drive.putPhoto;
  let writes = 0;
  drive.putPhoto = async args => {
    const receipt = await put(args);
    if (++writes === 2) throw new Error('disposable interruption after Drive wrote the bytes');
    return receipt;
  };
  const app = await fixture(t, { drive });
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const post = (route, body) => app.request(route, { method: 'POST', body, cookie: admin });
  const guests = async () => (await app.request('guest/state', { cookie: guest })).json();
  const upload = (uploadId, count = 1) => app.request('guest/uploads', {
    method: 'POST', cookie: guest, body: photosForm(count), uploadId,
  });

  const localDirectory = join(app.root, 'uploads');
  assert.equal((await post('admin/settings', { localDirectory })).status, 200);
  assert.equal((await post('admin/drive/folder', { id: 'drive-folder-1' })).status, 200);
  assert.equal((await post('admin/storage/default', { guestStorageProvider: 'drive' })).status, 200);
  const firstId = randomUUID();
  const uncertain = await upload(firstId, 2);
  assert.equal(uncertain.status, 502);
  assert.equal((await uncertain.json()).reason, 'drive-transfer-failed');
  assert.equal((await guests()).uploads.length, 0, 'an unverified upload is not presented to guests as delivered');
  assert.equal(drive.files.size, 2);
  const originals = [...drive.files];
  assert.ok(originals.every(([, file]) => file.folderId === 'drive-folder-1'));

  const { folder: another } = await (await post('admin/drive/folders', { name: 'New destination' })).json();
  assert.equal((await post('admin/drive/folder', { id: another.id })).status, 200);
  assert.equal((await post('admin/storage/default', { guestStorageProvider: 'local' })).status, 200);

  const retried = await upload(firstId, 2);
  assert.equal(retried.status, 201);
  const retryBody = await retried.json();
  assert.equal(retryBody.uploadedCount, 2);
  assert.deepEqual(new Set(retryBody.uploads.map(photo => photo.id)), new Set(originals.map(([, file]) => file.photoId)));
  const [[verifiedId, verified], [uncertainId, unverified]] = originals;
  assert.deepEqual(drive.attempts.get(verified.photoId), [verifiedId], 'retry does not rewrite the verified photo');
  assert.deepEqual(drive.attempts.get(unverified.photoId), [uncertainId, uncertainId]);
  assert.deepEqual([...drive.files], originals);
  assert.equal((await upload(firstId)).status, 409, 'a replay cannot substitute a different payload');
  assert.equal((await upload(randomUUID())).status, 201, 'a new upload uses the newly saved Local default');
  assert.equal((await guests()).uploads.length, 3);
  assert.equal(drive.files.size, 2);
});

test('defaults organizer attribution and binds the selected upload category to an idempotent request', async t => {
  const app = await fixture(t);
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const directory = join(app.root, 'configured');
  const post = (route, body) => app.request('admin/' + route, { cookie: admin, method: 'POST', body });
  assert.equal((await post('settings', { localDirectory: directory })).status, 200);
  const added = await (await post('categories', { id: null, name: 'Ceremony' })).json();
  const category = added.categories.find(item => item.name === 'Ceremony');
  const uploadId = randomUUID();
  const upload = (categoryId, cookie = admin, role = 'admin', id = uploadId) =>
    app.request(role + '/uploads', { cookie, method: 'POST', body: photosForm(), uploadId: id, categoryId });
  assert.equal((await upload(category.id, guest, 'guest')).status, 403);
  assert.equal((await upload(randomUUID())).status, 404);
  const first = await upload(category.id);
  assert.equal(first.status, 201);
  const photo = (await first.json()).uploads[0];
  assert.equal(photo.householdName, 'Admin');
  assert.equal(photo.categoryId, category.id);
  assert.equal(photo.categoryName, 'Ceremony');
  assert.equal((await upload('organizer-event')).status, 409);
  const retry = (await (await upload(category.id)).json()).uploads;
  assert.deepEqual(retry.map(entry => entry.id), [photo.id]);
  const defaultPhoto = (await (await upload(undefined, admin, 'admin', randomUUID())).json()).uploads
    .find(entry => entry.id !== photo.id);
  assert.equal(defaultPhoto.categoryId, 'organizer-event');
  assert.equal(defaultPhoto.categoryName, '');

  const manifests = (await readdir(directory, { recursive: true })).filter(name => name.endsWith('manifest.json'));
  for (const relative of manifests) {
    const target = join(directory, relative);
    const manifest = JSON.parse(await readFile(target));
    if (!manifest.uploads.some(entry => entry.id === defaultPhoto.id)) continue;
    delete manifest.uploads[0].householdName; // Simulate an organizer manifest written by the earlier release.
    await writeFile(target, JSON.stringify(manifest));
  }
  const snapshot = await (await app.request('admin/state', { cookie: admin })).json();
  assert.equal(snapshot.uploads.find(entry => entry.id === defaultPhoto.id).householdName, 'Admin');
  const renamed = await (await post('categories', { id: 'organizer-event', name: 'Reception', expectedName: '' })).json();
  assert.equal(renamed.uploads.find(entry => entry.id === defaultPhoto.id).categoryName, 'Reception');
});

test('moderates and categorizes bulk selections with edit access and full validation before writing', async t => {
  const app = await fixture(t);
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const preview = await app.cookie('preview');
  const directory = join(app.root, 'configured');
  const post = (route, body, cookie = admin) => app.request(route, { method: 'POST', body, cookie });
  const json = async (route, cookie = admin) => (await app.request(route, { cookie })).json();
  assert.equal((await post('admin/settings', { localDirectory: directory, albumEnabled: true })).status, 200);
  for (let index = 0; index < 2; index++) assert.equal((await post('guest/uploads', photosForm(), guest)).status, 201);
  const { uploads } = await json('admin/state');
  const photoIds = uploads.map(photo => photo.id);
  const approve = { action: 'approve', photoIds };
  for (const cookie of [guest, preview]) assert.equal((await post('admin/photos/bulk', approve, cookie)).status, 401);
  app.changeLevel('view');
  assert.equal((await post('admin/photos/bulk', approve)).status, 403);
  app.changeLevel('edit');
  assert.equal((await post('admin/photos/bulk', { ...approve, photoIds: [photoIds[0], randomUUID()] })).status, 404);
  assert.equal((await post('admin/photos/bulk', { ...approve, photoIds: [photoIds[0], photoIds[0]] })).status, 400);
  assert.equal((await post('admin/photos/bulk', { ...approve, photoIds: [] })).status, 400);
  assert.equal((await post('admin/photos/bulk', { ...approve, categoryId: 'unexpected' })).status, 400);
  assert.equal((await json('preview/state', preview)).uploads.length, 0);
  assert.equal((await post('admin/photos/bulk', { action: 'hide', photoIds })).status, 409);
  const approved = await (await post('admin/photos/bulk', approve)).json();
  assert.deepEqual(approved.bulk, { completedIds: photoIds, failed: [], cleanupPendingIds: [] });
  assert.deepEqual((await json('preview/state', preview)).uploads.map(photo => photo.id), photoIds);
  const { categories } = await (await post('admin/categories', { id: null, name: 'Reception' })).json();
  const categoryId = categories.find(category => category.name === 'Reception').id;
  const categorized = await (await post('admin/photos/bulk', { action: 'category', photoIds, categoryId })).json();
  assert.deepEqual(categorized.uploads.map(photo => photo.categoryId), [categoryId, categoryId]);
  assert.ok(categorized.uploads.every(photo => photo.householdName === 'Taylor household'));
  assert.equal((await post('admin/photos/bulk', { action: 'hide', photoIds })).status, 200);
  assert.equal((await json('preview/state', preview)).uploads.length, 0);
});

test('retains originals after uncertain or unverified uploads and retries one Drive file per photo', async t => {
  const drive = fakeDrive();
  const app = await fixture(t, { drive });
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const preview = await app.cookie('preview');
  const directory = join(app.root, 'configured');
  const post = (route, body, cookie = admin) => app.request(route, { method: 'POST', body, cookie });
  const json = async (route, cookie = admin) => (await app.request(route, { cookie })).json();
  const bulk = photoIds => post('admin/photos/bulk', { action: 'move-to-drive', photoIds });
  assert.equal((await post('admin/settings', { localDirectory: directory, albumEnabled: true })).status, 200);
  assert.equal((await post('guest/uploads', photosForm(2), guest)).status, 201);
  const { uploads } = await json('admin/state');
  const ids = uploads.map(photo => photo.id);
  assert.equal((await bulk(ids)).status, 409);
  assert.equal((await post('admin/drive/folder', { id: 'not-my-folder' })).status, 404);
  assert.equal((await post('admin/drive/folder', { id: 'drive-folder-1' })).status, 200);
  assert.equal((await post('admin/photos/bulk', { action: 'approve', photoIds: ids })).status, 200);
  const byUpload = async id => {
    const files = await readdir(directory, { recursive: true });
    return files.find(name => name.endsWith(`${id}.png`));
  };
  const localFiles = await Promise.all(ids.map(async id => join(directory, await byUpload(id))));
  drive.disconnectAfterWrite.add(ids[0]);
  drive.invalidDigest.add(ids[1]);
  const failed = await (await bulk(ids)).json();
  assert.equal(failed.bulk.completedIds.length, 0);
  assert.deepEqual(failed.bulk.failed, [
    { id: ids[0], reason: 'drive-unavailable' },
    { id: ids[1], reason: 'drive-integrity' },
  ]);
  for (const file of localFiles) assert.deepEqual(await readFile(file), sample);
  assert.ok(failed.uploads.every(photo => photo.storageProvider === 'local'));
  assert.equal(drive.files.size, 2, 'Google can accept bytes even when the app must retry verification');
  const newFolder = (await (await post('admin/drive/folders', { name: 'Next uploads' })).json()).folder;
  assert.equal((await post('admin/drive/folder', { id: newFolder.id })).status, 200);
  const moved = await (await bulk(ids)).json();
  assert.deepEqual(moved.bulk, { completedIds: ids, failed: [], cleanupPendingIds: [] });
  assert.equal(drive.files.size, 2);
  for (const id of ids) assert.equal(new Set(drive.attempts.get(id)).size, 1);
  for (const file of localFiles) await assert.rejects(stat(file), { code: 'ENOENT' });
  assert.ok(moved.uploads.every(photo => photo.storageProvider === 'drive' && !photo.cleanupPending));
  assert.deepEqual(await (await bulk(ids)).json().then(result => result.bulk), moved.bulk);
  for (const photo of (await json('preview/state', preview)).uploads) {
    assert.equal(Object.hasOwn(photo, 'storageProvider'), false);
    assert.equal(Object.hasOwn(photo, 'driveFileId'), false);
    const file = await app.request('preview/photos/' + photo.id, { cookie: preview });
    assert.equal(file.status, 200);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), sample);
  }
  assert.equal((await app.request('admin/photos/' + ids[0])).status, 401);
  assert.equal((await post('admin/photos/bulk', { action: 'hide', photoIds: [ids[0]] })).status, 200);
  assert.equal((await app.request('preview/photos/' + ids[0], { cookie: preview })).status, 404);
});

test('retries cleanup of a durable Drive photo without deleting the available original on a failed recheck',
  { skip: process.getuid() === 0 }, async t => {
    const drive = fakeDrive();
    const app = await fixture(t, { drive });
    const admin = await app.cookie('admin');
    const directory = join(app.root, 'configured');
    const post = (route, body) => app.request('admin/' + route, { cookie: admin, method: 'POST', body });
    assert.equal((await post('settings', { localDirectory: directory })).status, 200);
    assert.equal((await post('drive/folder', { id: 'drive-folder-1' })).status, 200);
    const { uploads: [photo] } = await (await post('uploads', photosForm())).json();
    const local = join(directory, (await readdir(directory, { recursive: true })).find(path => path.endsWith(photo.id + '.png')));
    const move = async () => (await post('photos/bulk', { action: 'move-to-drive', photoIds: [photo.id] })).json();
    await chmod(dirname(local), 0o500);
    try {
      const deferred = await move();
      assert.deepEqual(deferred.bulk, { completedIds: [photo.id], failed: [], cleanupPendingIds: [photo.id] });
      assert.equal(deferred.uploads[0].storageProvider, 'drive');
      assert.equal(deferred.uploads[0].cleanupPending, true);
      assert.deepEqual(await readFile(local), sample);
    } finally {
      await chmod(dirname(local), 0o700);
    }
    drive.disconnectAfterWrite.add(photo.id);
    const failed = await move();
    assert.deepEqual(failed.bulk.failed, [{ id: photo.id, reason: 'drive-unavailable' }]);
    assert.deepEqual(await readFile(local), sample);
    const complete = await move();
    assert.deepEqual(complete.bulk, { completedIds: [photo.id], failed: [], cleanupPendingIds: [] });
    assert.equal(Object.hasOwn(complete.uploads[0], 'cleanupPending'), false);
    assert.equal(new Set(drive.attempts.get(photo.id)).size, 1);
    await assert.rejects(stat(local), { code: 'ENOENT' });
  });

test('permanently deletes only confirmed IDs, retries interrupted Drive cleanup, and preserves other originals',
  { skip: process.getuid() === 0 }, async t => {
    const drive = fakeDrive();
    const app = await fixture(t, { drive });
    const admin = await app.cookie('admin'), guest = await app.cookie('guest'), preview = await app.cookie('preview');
    const directory = join(app.root, 'configured');
    const post = (route, body, cookie = admin) => app.request('admin/' + route, { cookie, method: 'POST', body });
    const action = (name, photoIds, cookie) => post('photos/bulk', { action: name, photoIds }, cookie);
    const state = async () => (await app.request('admin/state', { cookie: admin })).json();
    const get = (role, id, cookie) => app.request(role + '/photos/' + id, { cookie });
    assert.equal((await post('settings', { localDirectory: directory, albumEnabled: true })).status, 200);
    assert.equal((await post('drive/folder', { id: 'drive-folder-1' })).status, 200);
    const uploadId = randomUUID();
    const upload = () => app.request('admin/uploads', { cookie: admin, method: 'POST', uploadId, body: photosForm(4) });
    const receipt = await (await upload()).json();
    const [local, uncertain, cleanup, survivor] = receipt.uploads.map(photo => photo.id);
    const grouped = await (await post('categories', { id: null, name: 'Awaiting cleanup' })).json();
    const cleanupCategory = grouped.categories.find(category => category.name === 'Awaiting cleanup');
    assert.equal((await post('categories/assign', { photoId: cleanup, categoryId: cleanupCategory.id })).status, 200);
    const filenames = await readdir(directory, { recursive: true });
    const original = id => join(directory, filenames.find(relative => relative.endsWith(id + '.png')));
    assert.equal((await action('approve', [local, uncertain, cleanup, survivor])).status, 200);
    assert.equal((await action('delete', [local], guest)).status, 401);
    app.changeLevel('view');
    assert.equal((await action('delete', [local])).status, 403);
    app.changeLevel('edit');
    assert.equal((await action('delete', [local, local])).status, 400);
    assert.deepEqual(await readFile(original(local)), sample);

    drive.disconnectAfterWrite.add(uncertain);
    assert.deepEqual((await (await action('move-to-drive', [uncertain])).json()).bulk.failed,
      [{ id: uncertain, reason: 'drive-unavailable' }]);
    await chmod(dirname(original(cleanup)), 0o500);
    try {
      assert.deepEqual((await (await action('move-to-drive', [cleanup])).json()).bulk.cleanupPendingIds, [cleanup]);
    } finally {
      await chmod(dirname(original(cleanup)), 0o700);
    }
    assert.equal(drive.files.size, 2);
    drive.disconnectAfterDelete.add(uncertain);
    drive.failDelete.add(cleanup);
    const unknown = randomUUID();
    const removed = await (await action('delete', [local, uncertain, cleanup, unknown])).json();
    assert.deepEqual(removed.bulk, {
      completedIds: [local], failed: [
        { id: uncertain, reason: 'drive-unavailable' }, { id: cleanup, reason: 'drive-unavailable' },
        { id: unknown, reason: 'missing' },
      ], cleanupPendingIds: [],
    });
    await assert.rejects(stat(original(local)), { code: 'ENOENT' });
    assert.deepEqual(await readFile(original(uncertain)), sample);
    assert.deepEqual(await readFile(original(cleanup)), sample);
    assert.equal(drive.files.size, 1);
    assert.equal(drive.attempts.get(uncertain).length, 2, 'deletion settles the previous uncertain upload');
    assert.equal(new Set(drive.attempts.get(uncertain)).size, 1, 'settling uses the original Drive ID');
    const pendingState = await state();
    const pending = pendingState.uploads.filter(photo => photo.deletionPending);
    assert.deepEqual(new Set(pending.map(photo => photo.id)), new Set([uncertain, cleanup]));
    assert.ok(pending.every(photo => !Object.hasOwn(photo, 'src')));
    assert.equal(pendingState.categories.find(category => category.id === cleanupCategory.id).deletable, false);
    assert.equal((await post('categories/delete', { id: cleanupCategory.id, expectedName: cleanupCategory.name })).status, 409);
    for (const id of [local, uncertain, cleanup]) {
      assert.equal((await get('preview', id, preview)).status, 404);
      assert.equal((await get('admin', id, admin)).status, 404);
    }
    assert.deepEqual(Buffer.from(await (await get('preview', survivor, preview)).arrayBuffer()), sample);
    assert.deepEqual((await (await action('delete', [local, uncertain, cleanup])).json()).bulk.completedIds,
      [local, uncertain, cleanup]);
    assert.equal(drive.files.size, 0);
    for (const id of [local, uncertain, cleanup]) await assert.rejects(stat(original(id)), { code: 'ENOENT' });
    assert.deepEqual((await state()).uploads.map(photo => photo.id), [survivor]);
    assert.deepEqual(await readFile(original(survivor)), sample);
    assert.equal((await (await upload()).json()).uploadedCount, 1, 'a retried upload must never revive deleted originals');
  });

test('starts and reauthorizes the Drive callback and uploads directly with local storage unconfigured', async t => {
  const drive = fakeDrive();
  const app = await fixture(t, { drive });
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  const post = (route, body, cookie = admin) => app.request(route, { method: 'POST', body, cookie });
  const callback = () => app.request('admin/drive/callback?state=test-state&code=test-code');
  assert.equal((await post('admin/drive/connect', {}, guest)).status, 401);
  assert.equal((await post('admin/drive/connect', {})).status, 200);
  app.changeLevel('view');
  assert.equal((await callback()).status, 403);
  assert.equal((await post('admin/drive/folders', { name: 'Not permitted' })).status, 403);
  app.changeLevel('edit');
  assert.equal((await post('admin/drive/connect', {})).status, 200);
  const connected = await callback();
  assert.equal(connected.status, 303);
  assert.equal(connected.headers.get('location'), origin + '/admin/#photo-drive');
  assert.equal((await callback()).status, 503);
  assert.equal((await post('admin/drive/folder', { id: 'drive-folder-1' })).status, 200);
  const uploadId = randomUUID();
  const direct = cookie => app.request('admin/uploads/drive', {
    method: 'POST', cookie, uploadId, body: photosForm(),
  });
  assert.equal((await direct(guest)).status, 401);
  assert.equal((await post('admin/uploads/drive', photosForm())).status, 400, 'a replay-safe upload ID is required');
  const original = await direct(admin);
  assert.equal(original.status, 201);
  const receipt = await original.json();
  assert.equal(receipt.settings.localDirectory, '');
  assert.equal(receipt.settings.destinationReady, true);
  assert.equal(receipt.settings.localDestinationReady, false);
  assert.equal(receipt.uploads[0].storageProvider, 'drive');
  assert.deepEqual(receipt.bulk, { completedIds: [receipt.uploads[0].id], failed: [], cleanupPendingIds: [] });
  assert.deepEqual((await (await direct(admin)).json()).bulk, receipt.bulk);
  assert.equal(drive.files.size, 1);
  assert.ok(!(await readdir(app.root, { recursive: true })).some(name => name.endsWith('.png')));
  const originalResponse = await app.request('admin/photos/' + receipt.uploads[0].id, { cookie: admin });
  assert.deepEqual(Buffer.from(await originalResponse.arrayBuffer()), sample);
});

test('records JPEG capture dates and reads existing capture metadata without rewriting originals', async t => {
  const app = await fixture(t);
  const directory = join(app.root, 'capture-dates');
  const admin = await app.cookie('admin');
  const guest = await app.cookie('guest');
  assert.equal((await app.request('admin/settings', {
    method: 'POST', cookie: admin, body: { localDirectory: directory },
  })).status, 200);

  const jpeg = await readFile(join(__dirname, '../../../tests/fixtures/customization.jpg'));
  const examples = [
    [withJpegCapture(jpeg, '2026:06:20 17:25:04', { offset: '+02:30', bigEndian: true }), '2026-06-20T14:55:04.000Z'],
    [withJpegCapture(jpeg, '2026:06:20 18:00:00'), '2026-06-20T18:00:00.000Z'],
    [withJpegCapture(jpeg, '2026:02:31 18:00:00'), null],
  ];
  const photos = new FormData();
  for (const [image] of examples) photos.append('photos', new Blob([image], { type: 'image/jpeg' }), 'sample.jpg');
  const response = await app.request('guest/uploads', { method: 'POST', cookie: guest, body: photos });
  assert.equal(response.status, 201);
  const { uploads } = await response.json();
  assert.equal(uploads.length, examples.length);
  for (const [index, [, captured]] of examples.entries()) {
    const photo = uploads.find(entry => entry.name === `photo-${index + 1}.jpg`);
    assert.equal(photo.takenAt, captured);
    assert.ok(Number.isFinite(Date.parse(photo.uploadedAt)));
  }

  const paths = await readdir(directory, { recursive: true });
  const manifestPath = join(directory, paths.find(file => file.endsWith('manifest.json')));
  const manifest = JSON.parse(await readFile(manifestPath));
  const oldPhoto = manifest.uploads.find(photo => photo.name === 'photo-1.jpg');
  const uploadedAt = '2026-06-25T08:25:04.000Z';
  delete oldPhoto.uploadedAt;
  oldPhoto.takenAt = uploadedAt;
  const oldManifest = JSON.stringify(manifest);
  await writeFile(manifestPath, oldManifest);

  const snapshot = await (await app.request('admin/state', { cookie: admin })).json();
  const current = snapshot.uploads.find(photo => photo.id === oldPhoto.id);
  assert.equal(current.takenAt, examples[0][1]);
  assert.equal(current.uploadedAt, uploadedAt);
  assert.equal(await readFile(manifestPath, 'utf8'), oldManifest);
  assert.deepEqual(await readFile(join(directory, paths.find(file => file.endsWith(oldPhoto.id + '.jpg')))), examples[0][0]);
});
