const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const files = [
  'local-photo-storage/server.cjs',
  'local-photo-storage/google-drive.cjs',
  'local-photo-storage/install-site.cjs',
  'photo-sharing-preview/local-uploads.cjs',
  'photo-sharing-preview/installed.js',
  'photo-sharing-preview/state.js',
];

test('install and roll back Photo Sharing without replacing an existing runtime or storage', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rsvp-photo-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = path.join(dir, 'runtime');
  const photos = path.join(dir, 'private-photos');
  fs.mkdirSync(runtime, { mode: 0o755 });
  fs.mkdirSync(photos, { mode: 0o700 });
  fs.writeFileSync(path.join(photos, 'original.png'), 'private original');
  fs.writeFileSync(path.join(runtime, 'service.env'), 'keep this configuration');
  const server = files[0];

  function release(version, missing) {
    const root = path.join(dir, 'release-' + version);
    const source = path.join(root, 'deployment/photo-sharing');
    fs.mkdirSync(source, { recursive: true });
    fs.copyFileSync(path.join(__dirname, 'install.sh'), path.join(source, 'install.sh'));
    fs.writeFileSync(path.join(root, 'VERSION'), version + '\n');
    for (const file of files) {
      if (file === missing) continue;
      const output = path.join(source, file);
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, version + ' ' + file);
    }
    return source;
  }

  function install(source, ...args) {
    return spawnSync('bash', [path.join(source, 'install.sh'), runtime, ...args], { encoding: 'utf8' });
  }

  const selected = () => fs.readlinkSync(path.join(runtime, 'current'));
  const first = release('0.13.0');
  let result = install(first);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(selected(), 'releases/0.13.0');
  assert.equal(install(first).status, 0);

  const incomplete = release('0.13.1', files[3]);
  result = install(incomplete);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing or unsafe release file/);
  assert.equal(selected(), 'releases/0.13.0');
  assert.deepEqual(fs.readdirSync(path.join(runtime, 'releases')), ['0.13.0']);

  const second = release('0.13.2');
  result = install(second);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(selected(), 'releases/0.13.2');
  assert.equal(fs.readFileSync(path.join(runtime, 'releases/0.13.0', server), 'utf8'), '0.13.0 ' + server);
  assert.equal(fs.readFileSync(path.join(runtime, 'service.env'), 'utf8'), 'keep this configuration');
  assert.equal(fs.readFileSync(path.join(photos, 'original.png'), 'utf8'), 'private original');

  result = install(second, '--activate', '0.13.0');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(selected(), 'releases/0.13.0');
  fs.writeFileSync(path.join(first, server), 'different payload under the same release version');
  result = install(first);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /runtime differs/);
  assert.equal(fs.readFileSync(path.join(runtime, 'current', server), 'utf8'), '0.13.0 ' + server);
});
