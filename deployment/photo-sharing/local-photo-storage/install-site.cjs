// Stages only the installed site's Photo Sharing adapters and entry points.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const adapters = [
  'js/local-photo-installation.js',
  'js/local-photo-installed.js',
  'js/local-photo-store.js',
];
const pageViews = [
  { name: 'admin/index.html', prefix: '../', view: 'js/admin-photo-sharing.js' },
  { name: 'index.html', prefix: '', view: 'js/guest-photo-sharing.js' },
];
const files = [...adapters, ...pageViews.map(page => page.name), 'setup.html'];
const marker = 'data-installed-photo-store';

function filePath(directory, name) {
  const destination = path.join(directory, name);
  const parent = path.dirname(destination);
  assert.equal(fs.realpathSync(parent), parent, 'Website asset directories must be real directories.');
  return destination;
}

function readFile(directory, name) {
  const file = filePath(directory, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  assert.ok(stat.isFile(), `Expected a regular website file at ${name}.`);
  return { bytes: fs.readFileSync(file), uid: stat.uid, gid: stat.gid, mode: stat.mode & 0o777 };
}

function readPage(file) {
  assert.ok(file, 'The website entry point is missing.');
  const text = file.bytes.toString('utf8');
  assert.ok(Buffer.from(text).equals(file.bytes), 'The website entry point must be UTF-8.');
  return text;
}

function scriptTags(html) {
  return [...html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"[^>]*>\s*<\/script>/gi)]
    .map(match => ({ text: match[0], at: match.index, source: match[1].split('?')[0] }));
}

function findScript(html, source) {
  const matches = scriptTags(html).filter(tag => tag.source === source);
  assert.equal(matches.length, 1, `Expected one script entry for ${source}.`);
  return matches[0];
}

function version(bytes) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 12);
}

function patchPhotoPage(html, { prefix, view }, sources) {
  for (const file of adapters) {
    const previous = scriptTags(html).filter(tag => tag.source === prefix + file);
    assert.ok(previous.length <= 1, `Unexpected duplicate photo adapter ${file}.`);
    if (previous.length) html = html.replace(previous[0].text, '');
  }
  const core = findScript(html, prefix + 'js/core.js');
  const feature = findScript(html, prefix + view);
  assert.ok(core.at < feature.at, 'The photo view must load after the core script.');
  const entries = adapters.map(file => {
    const flag = file === adapters[2] ? ` ${marker}` : '';
    return `<script src="${prefix}${file}?v=${version(sources.get(file))}"${flag} defer></script>`;
  });
  return html.slice(0, feature.at) + entries.join('') + html.slice(feature.at);
}

function patchSetup(html) {
  assert.ok(html.includes('id="setupLocalPhotoStorage"'), 'The matching Photo Sharing setup screen is missing.');
  const script = findScript(html, 'js/setup.js');
  const updated = script.text.replace(/^<script\b[^>]*>/i, tag =>
    tag.replace(/\sdata-installed-photo-store(?:="[^"]*")?(?=\s|>)/gi, '')
      .replace(/>$/, ` ${marker}>`));
  return html.replace(script.text, updated);
}

function readRequired(site, name) {
  const file = readFile(site, name);
  assert.ok(file, `Install the matching RSVP website first. Missing ${name}.`);
  return file.bytes;
}

function prepare(site, checkpoint) {
  for (const file of ['js/core.js', 'js/photo-album.js', ...pageViews.map(p => p.view)]) readRequired(site, file);
  assert.ok(readRequired(site, 'js/setup.js').includes('setupLocalPhotoStorage'), 'The matching setup script is missing.');
  assert.ok(readRequired(site, 'js/admin.js').includes('photo-storage-setup'), 'The matching admin storage stage is missing.');
  const preview = path.join(__dirname, '../photo-sharing-preview');
  const installation = process.env.RSVP_PHOTO_ENABLE_GUESTS === 'true' ? { invitationUploads: true } : {};
  const sources = new Map([
    [adapters[0], Buffer.from(`window.RSVP_LOCAL_PHOTO_INSTALLATION = ${JSON.stringify(installation)};\n`)],
    [adapters[1], fs.readFileSync(path.join(preview, 'installed.js'))],
    [adapters[2], fs.readFileSync(path.join(preview, 'state.js'))],
  ]);
  const originals = new Map(files.map(name => [name, readFile(site, name)]));
  for (const page of pageViews) {
    sources.set(page.name, Buffer.from(patchPhotoPage(readPage(originals.get(page.name)), page, sources)));
  }
  sources.set('setup.html', Buffer.from(patchSetup(readPage(originals.get('setup.html')))));
  const manifest = files.map((name, i) => {
    const before = originals.get(name);
    const parent = fs.statSync(path.dirname(filePath(site, name)));
    const { uid, gid, mode } = before || { uid: parent.uid, gid: parent.gid, mode: 0o644 };
    if (before) fs.writeFileSync(path.join(checkpoint, `${i}.before`), before.bytes, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(checkpoint, `${i}.after`), sources.get(name), { flag: 'wx', mode: 0o600 });
    return { name, exists: !!before, uid, gid, mode };
  });
  fs.writeFileSync(path.join(checkpoint, 'manifest.json'), JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
}

function sameFile(left, right) {
  if (!left || !right) return left === right;
  return left.mode === right.mode && left.uid === right.uid && left.gid === right.gid && left.bytes.equals(right.bytes);
}

function replaceFile(site, name, value) {
  const destination = filePath(site, name);
  if (!value) return fs.unlinkSync(destination);
  const directory = fs.mkdtempSync(path.join(path.dirname(destination), '.rsvp-photo-site-'));
  const staged = path.join(directory, 'replacement');
  try {
    fs.writeFileSync(staged, value.bytes, { flag: 'wx', mode: 0o600 });
    const stat = fs.statSync(staged);
    if (stat.uid !== value.uid || stat.gid !== value.gid) fs.chownSync(staged, value.uid, value.gid);
    fs.chmodSync(staged, value.mode);
    fs.renameSync(staged, destination);
  } finally {
    if (fs.existsSync(staged)) fs.unlinkSync(staged);
    fs.rmdirSync(directory);
  }
}

function readChanges(checkpoint) {
  const manifest = JSON.parse(fs.readFileSync(path.join(checkpoint, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.map(row => row.name), files, 'Invalid Photo Sharing website checkpoint.');
  return manifest.map(({ name, exists, uid, gid, mode }, i) => {
    const read = ending => ({ uid, gid, mode, bytes: fs.readFileSync(path.join(checkpoint, `${i}.${ending}`)) });
    return { name, before: exists ? read('before') : null, after: read('after') };
  });
}

function update(action, site, checkpoint) {
  if (action === 'prepare') return prepare(site, checkpoint);
  const changes = readChanges(checkpoint);
  if (action === 'apply') {
    for (const { name, before } of changes) {
      assert.ok(sameFile(readFile(site, name), before), `Website file changed before installation. ${name}`);
    }
    for (const { name, before, after } of changes) {
      if (!sameFile(before, after)) replaceFile(site, name, after);
    }
  } else if (action === 'verify') {
    for (const { name, after } of changes) {
      assert.ok(sameFile(readFile(site, name), after), `Unexpected installed website file. ${name}`);
    }
  } else if (action === 'rollback') {
    const retained = [];
    for (const { name, before, after } of changes.reverse()) {
      try {
        const current = readFile(site, name);
        if (sameFile(current, before)) continue;
        if (sameFile(current, after)) replaceFile(site, name, before);
        else retained.push(name);
      } catch {
        retained.push(name);
      }
    }
    assert.equal(retained.length, 0, `Website rollback needs review for ${retained.join(', ')}.`);
  }
}

const [action, siteRoot, checkpointDir] = process.argv.slice(2);
try {
  assert.ok(['prepare', 'apply', 'verify', 'rollback'].includes(action));
  const site = path.resolve(siteRoot), checkpoint = path.resolve(checkpointDir);
  assert.equal(fs.realpathSync(site), site, 'Website directory must be real.');
  assert.equal(fs.realpathSync(checkpoint), checkpoint, 'Checkpoint directory must be real.');
  assert.ok(!checkpoint.startsWith(site + path.sep) && checkpoint !== site &&
    (fs.statSync(checkpoint).mode & 0o077) === 0, 'Use a private checkpoint outside the website.');
  update(action, site, checkpoint);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
