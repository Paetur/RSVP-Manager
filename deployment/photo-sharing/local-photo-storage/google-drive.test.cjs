const assert = require('node:assert/strict');
const { constants, promises: fs } = require('node:fs');
const { createHash } = require('node:crypto');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { buffer } = require('node:stream/consumers');
const { test } = require('node:test');
const { authorizeDesktop } = require('./google-drive-authorize.cjs');
const { createGoogleDrive, driveConfigFromEnv } = require('./google-drive.cjs');

const scope = 'https://www.googleapis.com/auth/drive.file';
const config = {
  clientId: 'rsvp-test.apps.googleusercontent.com',
  clientSecret: 'rsvp-test-secret',
  redirectUri: 'https://rsvp.example.com/photo-local/admin/drive/callback',
};
const photoId = '23456789-2345-2345-2345-234567892345';
const photoData = Buffer.from('private synthetic photo bytes');
const md5Checksum = createHash('md5').update(photoData).digest('hex');
const sha256Checksum = createHash('sha256').update(photoData).digest('hex');
const folder = {
  id: 'rsvpFolder', name: 'RSVP photos', mimeType: 'application/vnd.google-apps.folder',
  ownedByMe: true, shared: false, trashed: false, capabilities: { canAddChildren: true },
  appProperties: { rsvpPhotoFolder: '1' },
};

async function privateStore(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'rsvp-google-drive-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function tokenResponse(params) {
  return Response.json({
    access_token: 'synthetic-access', expires_in: 3600, token_type: 'Bearer', scope,
    ...(params.get('grant_type') === 'authorization_code' ? { refresh_token: 'synthetic-refresh' } : {}),
  });
}

test('OAuth binds state to one live editor, uses PKCE and exposes no credential in status', async t => {
  const root = await privateStore(t);
  const authCalls = [];
  let time = 0;
  const drive = createGoogleDrive({ storageRoot: root, config, clock: () => time, async fetcher(target, init) {
    assert.equal(target, 'https://oauth2.googleapis.com/token');
    assert.equal(init.redirect, 'error');
    authCalls.push(init.body);
    return tokenResponse(init.body);
  } });
  assert.deepEqual(await drive.state(), { configured: true, canConnect: true, connected: false });
  const goodEditor = { id: 'local-editor' };
  const login = new URL(drive.beginConnection(goodEditor).url);
  assert.equal(login.origin, 'https://accounts.google.com');
  assert.equal(login.searchParams.get('scope'), scope);
  assert.equal(login.searchParams.get('access_type'), 'offline');
  assert.equal(login.searchParams.get('redirect_uri'), config.redirectUri);
  assert.equal(login.searchParams.get('code_challenge_method'), 'S256');

  const state = login.searchParams.get('state');
  await assert.rejects(drive.finishConnection({ state: 'other', code: 'fake-code' }, () => true), { status: 400 });
  assert.equal(authCalls.length, 0);
  let permissionsRechecked = 0;
  const connected = await drive.finishConnection({ state, code: 'fake-code' }, actor => {
    assert.equal(actor, goodEditor);
    ++permissionsRechecked;
    return true;
  });
  assert.equal(permissionsRechecked, 2);
  assert.deepEqual(connected, { configured: true, canConnect: true, connected: true });
  assert.equal(authCalls[0].get('grant_type'), 'authorization_code');
  const verifier = authCalls[0].get('code_verifier');
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), login.searchParams.get('code_challenge'));
  assert.equal((await fs.stat(join(root, '.google-drive-refresh-token'))).mode & 0o777, 0o600);

  await assert.rejects(drive.finishConnection({ state, code: 'fake-code' }, () => true), { status: 400 });
  const refused = new URL(drive.beginConnection(goodEditor).url).searchParams.get('state');
  await assert.rejects(drive.finishConnection({ state: refused, code: 'fake-code' }, () => false), { status: 400 });
  const expired = new URL(drive.beginConnection(goodEditor).url).searchParams.get('state');
  time = 6 * 60 * 1000;
  await assert.rejects(drive.finishConnection({ state: expired, code: 'fake-code' }, () => true), { status: 400 });
  assert.equal(authCalls.length, 1);
});

test('the desktop helper uses a loopback callback and creates a protected token file', async t => {
  const root = await privateStore(t);
  const clientFile = join(root, 'desktop-client.json');
  const tokenFile = join(root, 'refresh-token');
  await fs.writeFile(clientFile, JSON.stringify({
    installed: { client_id: config.clientId, client_secret: config.clientSecret },
  }), { mode: 0o600 });
  let browser;
  let login;
  await authorizeDesktop({
    clientFile, tokenFile,
    async fetcher(target, init) {
      assert.equal(target, 'https://oauth2.googleapis.com/token');
      assert.equal(init.body.get('redirect_uri'), login.searchParams.get('redirect_uri'));
      return tokenResponse(init.body);
    },
    onConsent(href) {
      login = new URL(href);
      const local = new URL(login.searchParams.get('redirect_uri'));
      assert.equal(local.hostname, '127.0.0.1');
      assert.equal(local.protocol, 'http:');
      assert.equal(login.searchParams.get('code_challenge_method'), 'S256');
      local.search = new URLSearchParams({ state: login.searchParams.get('state'), code: 'sample-code' });
      browser = fetch(local).then(async response => {
        assert.equal(response.status, 200);
        assert.doesNotMatch(await response.text(), /synthetic-refresh/);
      });
    },
  });
  await browser;
  const permissions = (await fs.stat(tokenFile)).mode & 0o777;
  assert.equal(permissions, 0o600);
  const env = {
    RSVP_GOOGLE_DRIVE_CLIENT_ID: config.clientId,
    RSVP_GOOGLE_DRIVE_CLIENT_SECRET: config.clientSecret,
    RSVP_GOOGLE_DRIVE_REFRESH_TOKEN_FILE: tokenFile,
  };
  const drive = createGoogleDrive({ storageRoot: root, config: driveConfigFromEnv(env) });
  assert.deepEqual(await drive.state(), { configured: true, canConnect: false, connected: true });
  assert.throws(() => drive.beginConnection({}), { reason: 'drive-connect-unavailable' });
  assert.throws(() => createGoogleDrive({
    storageRoot: root, config: { ...config, redirectUri: 'https://rsvp.local/photo-local/admin/drive/callback' },
  }), /registered HTTPS/);
  await fs.chmod(tokenFile, 0o644);
  assert.equal((await drive.state()).connected, false);
});

test('Drive folder restriction, replay-safe uploads, authenticated downloads, and scoped permanent deletion', async t => {
  const root = await privateStore(t);
  await fs.writeFile(join(root, '.google-drive-refresh-token'), 'sample-refresh', { flag: constants.O_CREAT | constants.O_WRONLY | constants.O_EXCL, mode: 0o600 });
  const fakeShared = { ...folder, id: 'sharedFolder', shared: true };
  const fakeForeign = { ...folder, id: 'foreignFolder', appProperties: {} };
  const fakePublicPhoto = { ...folder, id: 'otherPhoto', mimeType: 'image/png', shared: true };
  const fileId = 'generatedId';
  const receipt = { id: fileId, size: photoData.length, md5Checksum };
  let refreshes = 0, uploads = 0, deletes = 0, saved, responseUploadLocation, damageRead = false;
  const drive = createGoogleDrive({
    storageRoot: root, config, async fetcher(target, init) {
      const url = new URL(target);
      assert.equal(init.redirect, 'error');
      if (url.origin === 'https://oauth2.googleapis.com') {
        ++refreshes;
        assert.equal(init.body.get('grant_type'), 'refresh_token');
        return tokenResponse(init.body);
      }
      assert.equal(url.origin, 'https://www.googleapis.com');
      assert.equal(init.headers.Authorization, 'Bearer synthetic-access');
      switch (url.pathname) {
        case '/drive/v3/files':
          if (init.method === 'POST') {
            assert.equal(JSON.parse(init.body).name, folder.name);
            assert.deepEqual(JSON.parse(init.body).appProperties, { rsvpPhotoFolder: '1' });
            return Response.json(folder);
          }
          assert.match(url.searchParams.get('q'), /appProperties has/);
          return Response.json({ files: [folder, fakeShared, fakeForeign, fakePublicPhoto] });
        case '/drive/v3/files/rsvpFolder': return Response.json(folder);
        case '/drive/v3/files/sharedFolder': return Response.json(fakeShared);
        case '/drive/v3/files/foreignFolder': return Response.json(fakeForeign);
        case '/drive/v3/files/generateIds': return Response.json({ ids: [fileId] });
        case '/drive/v3/files/generatedId':
          if (init.method === 'DELETE') {
            assert.equal(init.body, undefined);
            ++deletes;
            saved = undefined;
            return new Response(null, { status: 204 });
          }
          if (!saved) return new Response(null, { status: 404 });
          if (url.searchParams.get('alt') === 'media') {
            assert.equal(init.headers['Accept-Encoding'], 'identity');
            return new Response(damageRead ? Buffer.alloc(photoData.length) : photoData, {
              headers: { 'Content-Length': String(photoData.length) },
            });
          }
          return Response.json(saved);
        case '/upload/drive/v3/files':
          if (init.method === 'POST') {
            const metadata = JSON.parse(init.body);
            assert.deepEqual(metadata.parents, [folder.id]);
            assert.equal(metadata.appProperties.rsvpPhotoId, photoId);
            assert.equal(metadata.id, fileId);
            return new Response(null, {
              headers: { Location: responseUploadLocation || 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=fake-upload-id' },
            });
          }
          assert.equal(init.method, 'PUT');
          assert.deepEqual(init.body, photoData);
          ++uploads;
          saved = { ...receipt, sha256Checksum, parents: [folder.id], mimeType: 'image/png',
            appProperties: { rsvpPhotoId: photoId }, ownedByMe: true, shared: false, trashed: false };
          return Response.json(saved);
        default: assert.fail('Unexpected Drive API endpoint ' + url.pathname);
      }
    },
  });
  assert.deepEqual(await drive.listFolders(), [{ id: folder.id, name: folder.name }]);
  assert.deepEqual(await drive.createFolder({ name: folder.name }), { id: folder.id, name: folder.name });
  await assert.rejects(drive.getFolder('sharedFolder'), { reason: 'drive-folder-invalid' });
  await assert.rejects(drive.getFolder('foreignFolder'), { reason: 'drive-folder-invalid' });
  const id = await drive.reserveFileId();
  assert.equal(id, fileId);
  const parameters = { id, folderId: folder.id, photoId, name: 'sample.png', type: 'image/png', bytes: photoData };
  responseUploadLocation = 'https://unrelated.example/upload/drive/v3/files?upload_id=fake';
  await assert.rejects(drive.putPhoto(parameters), { reason: 'drive-verification' });
  assert.equal(uploads, 0);
  responseUploadLocation = null;
  assert.deepEqual(await drive.putPhoto(parameters), receipt);
  assert.deepEqual(await drive.putPhoto(parameters), receipt);
  assert.equal(uploads, 1);
  assert.equal(refreshes, 1);
  await assert.rejects(drive.putPhoto({ ...parameters, bytes: Buffer.concat([photoData, Buffer.of(1)]) }), { reason: 'drive-verification' });
  const readArguments = { ...receipt, folderId: folder.id, photoId, type: 'image/png' };
  assert.deepEqual(await buffer((await drive.openPhoto(readArguments)).stream), photoData);
  damageRead = true;
  await assert.rejects(buffer((await drive.openPhoto(readArguments)).stream), { reason: 'drive-verification' });
  await assert.rejects(drive.openPhoto({ ...readArguments, folderId: fakeForeign.id }), { reason: 'drive-verification' });
  await assert.rejects(drive.deletePhoto({ ...readArguments, folderId: fakeForeign.id }), { reason: 'drive-folder-invalid' });
  const legitimate = saved;
  saved = { ...legitimate, appProperties: {} };
  await assert.rejects(drive.deletePhoto(readArguments), { reason: 'drive-verification' });
  saved = { ...legitimate, shared: true };
  await assert.rejects(drive.deletePhoto(readArguments), { reason: 'drive-verification' });
  assert.equal(deletes, 0);
  saved = legitimate;
  await drive.deletePhoto(readArguments);
  await drive.deletePhoto(readArguments);
  assert.equal(deletes, 1);
  await assert.rejects(drive.openPhoto(readArguments), { reason: 'drive-verification' });
  assert.equal((await drive.putPhoto(parameters)).id, fileId);
  await assert.rejects(drive.deletePhoto({ ...readArguments, md5Checksum: undefined }), { reason: 'drive-verification' });
  assert.equal(deletes, 1, 'permanent deletion requires a confirmed upload checksum');
});
