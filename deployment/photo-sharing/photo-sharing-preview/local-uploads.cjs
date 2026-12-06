// Private photo manifests keep the same album identity across storage providers.
const { constants, promises: fs } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const mib = 1024 * 1024;
const maxFileBytes = 16 * mib;
const maxRequestBytes = 50 * mib;
const legacyJpegPrefixBytes = mib;
const legacyCaptureLimit = 2048;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex');
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const photoIdPattern = new RegExp(`^${uuid}$`);
const batchPattern = new RegExp(`^batch-${uuid}$`);
const organizerDirectory = '.organizer-photos';
const organizerCategoryId = 'organizer-event';
const driveStagingDirectory = '.drive-uploads';
const invitationDirectory = '.invitation-photos';
const bulkLimit = 50;
const extensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'],
  ['image/avif', 'avif'], ['image/heic', 'heic'], ['image/heif', 'heif'],
]);
const defaults = Object.freeze({
  localDirectory: '', guestStorageProvider: 'local', perGuestLimit: 50, localStorageLimitGb: 10, storageLimitGb: 10,
  uploadsOpen: true, albumEnabled: false,
});

function selectableFolder(name) {
  return typeof name === 'string' && !!name && name === name.trim() && !name.startsWith('.') &&
    !/[\/\\\u0000-\u001f\u007f-\u009f]/.test(name) && Buffer.byteLength(name) <= 255 &&
    !photoIdPattern.test(name.toLowerCase()) && !batchPattern.test(name.toLowerCase());
}

class UploadFailure extends Error {
  constructor(reason, status) {
    super(reason);
    this.reason = reason;
    this.status = status;
  }
}

function identifyImage(bytes) {
  if (bytes.length >= 45 && bytes.subarray(0, 8).equals(pngSignature) &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR' &&
      bytes.readUInt32BE(16) && bytes.readUInt32BE(20) && bytes.subarray(-12).equals(pngEnd)) {
    return { extension: 'png', type: 'image/png' };
  }
  if (bytes.length > 8 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
      bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) {
    return { extension: 'jpg', type: 'image/jpeg' };
  }
  if (bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.readUInt32LE(4) + 8 === bytes.length && bytes.toString('ascii', 8, 12) === 'WEBP' &&
      ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16))) {
    return { extension: 'webp', type: 'image/webp' };
  }
  if (bytes.length < 28 || bytes.toString('ascii', 4, 8) !== 'ftyp') return null;
  const headerBytes = bytes.readUInt32BE(0);
  if (headerBytes < 16 || headerBytes + 8 > bytes.length || headerBytes % 4) return null;
  const brands = new Set([bytes.toString('ascii', 8, 12)]);
  for (let offset = 16; offset < headerBytes; offset += 4) {
    brands.add(bytes.toString('ascii', offset, offset + 4));
  }
  if (brands.has('avif') || brands.has('avis')) return { extension: 'avif', type: 'image/avif' };
  if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs'].some(brand => brands.has(brand))) {
    return { extension: 'heic', type: 'image/heic' };
  }
  if (brands.has('mif1') || brands.has('msf1')) return { extension: 'heif', type: 'image/heif' };
  return null;
}

function exifCaptureDate(bytes) {
  if (bytes.length < 8) return null;
  const order = bytes.toString('ascii', 0, 2);
  if (order !== 'II' && order !== 'MM') return null;
  const u16 = offset => order === 'II' ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset);
  const u32 = offset => order === 'II' ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
  if (u16(2) !== 42) return null;

  function findTag(directory, tag) {
    if (directory < 8 || directory + 2 > bytes.length) return null;
    const first = directory + 2;
    const end = first + u16(directory) * 12;
    if (end > bytes.length) return null;
    for (let entry = first; entry < end; entry += 12) {
      if (u16(entry) === tag) return entry;
    }
    return null;
  }

  function asciiTag(directory, tag, count) {
    const entry = findTag(directory, tag);
    if (entry === null || u16(entry + 2) !== 2 || u32(entry + 4) !== count) return '';
    const offset = u32(entry + 8);
    if (offset < 8 || offset + count > bytes.length || bytes[offset + count - 1] !== 0) return '';
    return bytes.toString('latin1', offset, offset + count - 1);
  }

  const pointer = findTag(u32(4), 0x8769); // Exif IFD pointer.
  if (pointer === null || u16(pointer + 2) !== 4 || u32(pointer + 4) !== 1) return null;
  const exif = u32(pointer + 8);
  const rawDate = asciiTag(exif, 0x9003, 20); // DateTimeOriginal.
  const parts = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(rawDate);
  if (!parts || parts[1] === '0000') return null;
  const wallTime = `${parts[1]}-${parts[2]}-${parts[3]}T${parts[4]}`;
  const date = new Date(wallTime + 'Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== wallTime) return null;
  const offset = asciiTag(exif, 0x9011, 7); // OffsetTimeOriginal.
  // A camera can omit its zone. Preserve its wall-clock order using a zero
  // offset as the sort representation, without guessing from the server zone.
  const zone = /^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(offset) ? offset : 'Z';
  return new Date(wallTime + zone).toISOString();
}

function jpegCaptureDate(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let cursor = 2;
  while (cursor + 1 < bytes.length) {
    if (bytes[cursor++] !== 0xff) return null;
    while (bytes[cursor] === 0xff) cursor++;
    const marker = bytes[cursor++];
    if (marker === 0xda || marker === 0xd9) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (cursor + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(cursor);
    const end = cursor + length;
    if (length < 2 || end > bytes.length) return null;
    if (marker === 0xe1 && length >= 8 &&
        bytes.toString('latin1', cursor + 2, cursor + 8) === 'Exif\0\0') {
      const date = exifCaptureDate(bytes.subarray(cursor + 8, end));
      if (date) return date;
    }
    cursor = end;
  }
  return null;
}

function normalizeDirectory(root, value) {
  const invalid = () => { throw new UploadFailure('invalid-directory', 400); };
  if (typeof value !== 'string' || value.length > 1024 || /[\u0000-\u001f\u007f-\u009f\\]/.test(value)) invalid();
  const directory = value.trim();
  if (!directory || directory.startsWith('//') || directory.includes('://')) invalid();
  const parts = directory.split('/').filter(Boolean);
  if (parts.some(part => part.startsWith('.'))) invalid();
  const target = path.resolve(root, directory);
  const relative = path.relative(root, target);
  if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) invalid();
  return target;
}

async function requirePrivateDirectory(directory, create) {
  if (create) {
    try {
      await fs.mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const stat = await fs.lstat(directory);
  // A writable parent outside the test account's control could redirect a later open.
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new UploadFailure('invalid-directory', 403);
  }
}

async function prepareDirectory(root, target, create = true) {
  if (await fs.realpath(path.dirname(root)) !== path.dirname(root)) {
    throw new UploadFailure('invalid-directory', 403);
  }
  await requirePrivateDirectory(root, create);
  let directory = root;
  const relative = path.relative(root, target);
  for (const segment of relative ? relative.split(path.sep) : []) {
    directory = path.join(directory, segment);
    await requirePrivateDirectory(directory, create);
  }
  return directory;
}

async function readJson(file) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 || info.size > 4 * mib) {
      throw new UploadFailure('storage', 500);
    }
    return JSON.parse(await handle.readFile('utf8'));
  } finally {
    await handle.close();
  }
}

async function syncDirectory(directory) {
  const handle = await fs.open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); }
  finally { await handle.close(); }
}

async function writeJson(file, data, { durable = false } = {}) {
  const content = JSON.stringify(data);
  if (Buffer.byteLength(content) > 4 * mib) throw new UploadFailure('storage', 507);
  const temporary = path.join(path.dirname(file), `.record-${randomUUID()}`);
  try {
    await fs.writeFile(temporary, content, { flag: 'wx', mode: 0o600, flush: true });
    await fs.rename(temporary, file);
    if (durable) await syncDirectory(path.dirname(file));
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function receiveFiles(req) {
  const type = req.headers['content-type'];
  if (!/^multipart\/form-data\s*;/i.test(type || '')) throw new UploadFailure('invalid-image', 415);
  if (Number(req.headers['content-length']) > maxRequestBytes) throw new UploadFailure('too-large', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxRequestBytes) throw new UploadFailure('too-large', 413);
    chunks.push(chunk);
  }
  let form;
  try {
    form = await new Response(Buffer.concat(chunks, size), { headers: { 'content-type': type } }).formData();
  } catch {
    throw new UploadFailure('invalid-image', 415);
  }
  const files = [...form].map(([name, file]) => {
    if (name !== 'photos' || !(file instanceof File) || !file.size) throw new UploadFailure('invalid-image', 415);
    if (file.size > maxFileBytes) throw new UploadFailure('too-large', 413);
    return file;
  });
  if (!files.length) throw new UploadFailure('invalid-image', 415);
  return files;
}

async function fingerprint(files) {
  const hash = createHash('sha256');
  const length = Buffer.alloc(4);
  for (const file of files) {
    length.writeUInt32BE(file.size);
    hash.update(length);
    for await (const chunk of file.stream()) hash.update(chunk);
  }
  return hash.digest('hex');
}

function createLocalUploads({ root, householdId, householdName, guestCount, drive }) {
  root = path.resolve(root);
  if (!photoIdPattern.test(householdId) || !Number.isSafeInteger(guestCount) || guestCount < 1) {
    throw new TypeError('Invalid local upload household');
  }
  const settingsFile = path.join(root, '.photo-sharing.json');
  const legacyCaptureDates = new Map();
  let queue = Promise.resolve();
  let queuedUploads = 0;
  // A single service owns the storage root. Serialize settings and uploads so a
  // concurrent submission cannot consume the same remaining household allowance.
  function serialize(operation) {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  }

  function location(value) {
    const target = normalizeDirectory(root, value);
    if (path.relative(root, target).split(path.sep).includes(householdId)) {
      throw new UploadFailure('invalid-directory', 400);
    }
    return target;
  }

  async function testDirectory(value) {
    const target = location(value);
    try {
      await prepareDirectory(root, target);
      const probe = path.join(target, `.write-test-${randomUUID()}`);
      const handle = await fs.open(probe, 'wx', 0o600);
      try {
        await handle.writeFile('RSVP photo storage write test\n');
        await handle.sync();
      } finally {
        try { await handle.close(); }
        finally { await fs.unlink(probe); }
      }
    } catch (error) {
      if (error instanceof UploadFailure) throw error;
      throw new UploadFailure(error.code === 'ENOSPC' ? 'storage' : 'invalid-directory', error.code === 'ENOSPC' ? 507 : 403);
    }
    return { directory: target };
  }

  function browseLocation(value) {
    const target = value === '' || value === undefined ? root : location(value);
    if (target !== root && !path.relative(root, target).split(path.sep).every(selectableFolder)) {
      throw new UploadFailure('invalid-directory', 400);
    }
    return target;
  }

  async function listFolders(value) {
    const directory = browseLocation(value);
    try {
      await prepareDirectory(root, directory, directory === root);
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const folders = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || !selectableFolder(entry.name)) continue;
        const child = path.join(directory, entry.name);
        try {
          await requirePrivateDirectory(child, false);
        } catch (error) {
          if (error.code === 'ENOENT' || error instanceof UploadFailure) continue;
          throw error;
        }
        folders.push({ name: entry.name, directory: child });
      }
      folders.sort((first, second) => first.name.localeCompare(second.name));
      return { directory, parent: directory === root ? null : path.dirname(directory), folders };
    } catch (error) {
      if (error.code === 'ENOENT') throw new UploadFailure('invalid-directory', 404);
      if (error.code === 'EACCES' || error.code === 'EPERM') throw new UploadFailure('invalid-directory', 403);
      throw error;
    }
  }

  function createFolder(value, name) {
    return serialize(async () => {
      const parent = browseLocation(value);
      const cleaned = typeof name === 'string' ? name.trim() : '';
      if (!selectableFolder(cleaned)) throw new UploadFailure('invalid-directory', 400);
      const directory = path.join(parent, cleaned);
      try {
        await prepareDirectory(root, parent, parent === root);
        await fs.mkdir(directory, { mode: 0o700 });
      } catch (error) {
        if (error.code === 'EEXIST') throw new UploadFailure('folder-exists', 409);
        if (error.code === 'ENOENT') throw new UploadFailure('invalid-directory', 404);
        if (error.code === 'EACCES' || error.code === 'EPERM') throw new UploadFailure('invalid-directory', 403);
        if (error.code === 'ENOSPC') throw new UploadFailure('storage', 507);
        throw error;
      }
      return listFolders(directory);
    });
  }

  async function loadState() {
    await prepareDirectory(root, root);
    try {
      const saved = await readJson(settingsFile);
      return { ...saved, settings: { ...defaults, ...saved.settings } };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { settings: { ...defaults }, locations: [] };
    }
  }

  function stateReferencesDrive({ driveFolder, driveTransfers }) {
    return Boolean(driveFolder) || Object.keys(driveTransfers ?? {}).length > 0;
  }

  async function readDirectories(directory) {
    try {
      await prepareDirectory(root, directory, false);
      return await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async function collectBatches(batches, source, sourceDirectory, owner) {
    for (const entry of await readDirectories(sourceDirectory)) {
      if (!entry.isDirectory() || !batchPattern.test(entry.name)) continue;
      const directory = path.join(sourceDirectory, entry.name);
      await requirePrivateDirectory(directory, false);
      const file = path.join(directory, 'manifest.json');
      const manifest = await readJson(file);
      batches.push({ directory, file, manifest, source, owner });
    }
  }

  async function collectHouseholdBatches(batches, directory) {
    await collectBatches(batches, 'household', path.join(directory, householdId), householdId);
    const invitations = path.join(directory, invitationDirectory);
    for (const entry of await readDirectories(invitations)) {
      if (!entry.isDirectory() || !photoIdPattern.test(entry.name) || entry.name === householdId) continue;
      await collectBatches(batches, 'household', path.join(invitations, entry.name), entry.name);
    }
  }

  async function readBatches(locations) {
    const batches = [];
    for (const target of locations) {
      const destination = location(target);
      await collectHouseholdBatches(batches, destination);
      await collectBatches(batches, 'organizer', path.join(destination, organizerDirectory));
    }
    await collectBatches(batches, 'organizer', path.join(root, driveStagingDirectory));
    await collectHouseholdBatches(batches, path.join(root, driveStagingDirectory));
    return batches;
  }

  function photoDates(photo, captureDates) {
    if (Object.hasOwn(photo, 'uploadedAt')) return photo;
    // Older manifests recorded the upload timestamp in takenAt.
    return { ...photo, uploadedAt: photo.takenAt, takenAt: captureDates?.get(photo.id) ?? null };
  }

  function photoRows(batches, captureDates) {
    return batches.flatMap(({ manifest }) => manifest.uploads.map(photo => photoDates(photo, captureDates)))
      .sort((first, second) => (second.uploadedAt ?? '').localeCompare(first.uploadedAt ?? '') ||
        second.id.localeCompare(first.id));
  }

  const isGuestDriveBatch = batch => batch.source === 'household' && batch.manifest.requestedProvider === 'drive';

  function pendingGuestDriveBatch(batch, driveTransfers) {
    return isGuestDriveBatch(batch) && batch.manifest.uploads.some(photo => !driveTransfers[photo.id]?.md5Checksum);
  }

  function orderedRows(batches, manualOrder = [], captureDates) {
    const positions = new Map(manualOrder.map((id, position) => [id, position]));
    return photoRows(batches, captureDates)
      .sort((first, second) => Number(second.source === 'organizer') - Number(first.source === 'organizer') ||
        (positions.get(first.id) ?? -1) - (positions.get(second.id) ?? -1))
      .map((photo, order) => ({ ...photo, order }));
  }

  function contributorCategory(photo) {
    if (photo.source === 'organizer') return { id: organizerCategoryId, name: '' };
    const contributor = photo.householdId || photo.householdName || householdId;
    return {
      id: 'household-' + createHash('sha256').update('rsvp-photo-category:' + contributor).digest('base64url'),
      name: photo.householdName || householdName,
    };
  }

  const originalCategory = photo => photo.initialCategory || contributorCategory(photo);

  function categorySnapshot(uploads, { entries = [], order = [], assignments = {}, removedCategoryOrigins = [] } = {}) {
    const categories = new Map([[organizerCategoryId, contributorCategory({ source: 'organizer' })]]);
    const retained = new Set([organizerCategoryId]);
    const removed = new Set(removedCategoryOrigins);
    for (const photo of uploads) {
      const category = originalCategory(photo);
      if (!categories.has(category.id)) categories.set(category.id, category);
      if (!removed.has(photo.id)) retained.add(category.id);
    }
    for (const category of entries) {
      categories.set(category.id, category);
      retained.add(category.id);
    }
    const categoryIds = uploads.map(photo => categories.has(assignments[photo.id])
      ? assignments[photo.id] : originalCategory(photo).id);
    const occupied = new Set(categoryIds);
    const positions = new Map(order.map((id, index) => [id, index]));
    const rank = id => positions.get(id) ?? (id === organizerCategoryId ? -1 : Infinity);
    const ordered = [...categories.values()].filter(category => retained.has(category.id) || occupied.has(category.id))
      .sort((first, second) =>
        rank(first.id) - rank(second.id) || first.name.localeCompare(second.name) || first.id.localeCompare(second.id))
      .map((category, order) => ({ ...category, order, deletable: category.id !== organizerCategoryId && !occupied.has(category.id) }));
    for (const category of ordered) categories.set(category.id, category);
    return {
      categories: ordered,
      uploads: uploads.map((photo, index) => {
        const category = categories.get(categoryIds[index]);
        return { ...photo, categoryId: category.id, categoryName: category.name, categoryOrder: category.order };
      }),
    };
  }

  function findPhoto(batches, id, { includeDeleting = false } = {}) {
    if (typeof id === 'string' && photoIdPattern.test(id)) {
      for (const batch of batches) {
        const photo = batch.manifest.uploads.find(photo => photo.id === id);
        if (photo) {
          if (!includeDeleting && batch.manifest.deleting?.[id]) throw new UploadFailure('delete-pending', 409);
          return { photo, batch };
        }
      }
    }
    throw new UploadFailure('not-found', 404);
  }

  async function snapshot() {
    const state = await loadState();
    const { settings, locations, manualOrder, photoCategories, driveFolder = null, driveTransfers = {} } = state;
    const batches = await readBatches(locations);
    const captureDates = new Map();
    for (const { directory, manifest } of batches) {
      for (const photo of manifest.uploads) {
        if (Object.hasOwn(photo, 'uploadedAt') || photo.type !== 'image/jpeg') continue;
        if (driveTransfers[photo.id]?.md5Checksum) {
          captureDates.set(photo.id, driveTransfers[photo.id].captureDate ?? null);
          continue;
        }
        if (!legacyCaptureDates.has(photo.id) && legacyCaptureDates.size < legacyCaptureLimit) {
          legacyCaptureDates.set(photo.id, readLegacyCaptureDate(directory, photo).catch(() => null));
        }
        if (legacyCaptureDates.has(photo.id)) captureDates.set(photo.id, await legacyCaptureDates.get(photo.id));
      }
    }
    const deleting = new Set(batches.flatMap(({ manifest }) => Object.keys(manifest.deleting || {})));
    const pendingGuestDrive = new Set(batches.filter(batch => pendingGuestDriveBatch(batch, driveTransfers))
      .flatMap(batch => batch.manifest.uploads.map(photo => photo.id)));
    const ordered = orderedRows(batches, manualOrder, captureDates).map(photo => {
      const transfer = driveTransfers[photo.id];
      return {
        ...photo,
        ...(photo.source === 'organizer' ? { householdName: 'Admin' } : {}),
        ...(deleting.has(photo.id) ? { deletionPending: true } : {}),
        ...(pendingGuestDrive.has(photo.id) ? { guestDrivePending: true } : {}),
        status: state.photoStatuses?.[photo.id] ?? photo.status,
        storageProvider: transfer?.md5Checksum ? 'drive' : 'local',
        ...(transfer?.cleanupPending ? { cleanupPending: true } : {}),
      };
    });
    return { settings, driveFolder, hasDriveReferences: stateReferencesDrive(state),
      ...categorySnapshot(ordered, photoCategories) };
  }

  function saveSettings(patch) {
    return serialize(async () => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
          Object.keys(patch).some(key => key !== 'collapseCompletedResponses' && !Object.hasOwn(defaults, key))) {
        throw new UploadFailure('invalid-settings', 400);
      }
      const state = await loadState();
      const { settings, locations } = state;
      const next = { ...settings, ...patch };
      if (!['local', 'drive'].includes(next.guestStorageProvider) ||
          !Number.isInteger(next.perGuestLimit) || next.perGuestLimit < 1 || next.perGuestLimit > 1000 ||
          !Number.isInteger(next.localStorageLimitGb) || next.localStorageLimitGb < 1 || next.localStorageLimitGb > 10_000 ||
          !Number.isInteger(next.storageLimitGb) || next.storageLimitGb < 1 || next.storageLimitGb > 10_000 ||
          typeof next.uploadsOpen !== 'boolean' || typeof next.albumEnabled !== 'boolean' ||
          (Object.hasOwn(next, 'collapseCompletedResponses') && typeof next.collapseCompletedResponses !== 'boolean')) {
        throw new UploadFailure('invalid-settings', 400);
      }
      if (Object.hasOwn(patch, 'localDirectory')) {
        const { directory } = await testDirectory(next.localDirectory);
        next.localDirectory = directory;
        if (!locations.includes(directory)) locations.push(directory);
      }
      if (Object.hasOwn(patch, 'guestStorageProvider')) {
        if (next.guestStorageProvider === 'drive') await requireDriveDestination(state.driveFolder);
        else if (!next.localDirectory) throw new UploadFailure('invalid-directory', 409);
      }
      await writeJson(settingsFile, { ...state, settings: next });
      return snapshot();
    });
  }

  function selectDriveFolder(folder) {
    return serialize(async () => {
      const state = await loadState();
      await writeJson(settingsFile, { ...state, driveFolder: folder }, { durable: true });
    });
  }

  async function requireDriveDestination(folder) {
    if (!drive || !folder || !(await drive.state()).connected) throw new UploadFailure('drive-unavailable', 409);
  }

  async function completeGuestDriveBatch(state, batches, batch) {
    const uploads = batch.manifest.uploads.filter(photo => !batch.manifest.deleting?.[photo.id]);
    const unverified = uploads.filter(photo => !state.driveTransfers?.[photo.id]?.md5Checksum);
    if (!unverified.length) return;
    if (!state.settings.uploadsOpen) throw new UploadFailure('closed', 409);
    await requireDriveDestination(batch.manifest.requestedFolderId);
    let usedBytes = photoRows(batches).reduce((sum, photo) =>
      state.driveTransfers?.[photo.id]?.md5Checksum ? sum + photo.size : sum, 0);
    for (const photo of unverified) {
      try {
        await moveOriginalToDrive(state, batches, photo.id, usedBytes);
      } catch (error) {
        if (error?.reason === 'storage' || error?.code === 'ENOSPC') throw error;
        if (error?.reason === 'drive-quota') throw new UploadFailure('storage', 507);
        throw new UploadFailure('drive-transfer-failed', 502);
      }
      usedBytes += photo.size;
    }
  }

  async function upload(req, source = 'household', destinationProvider = 'local', invitation) {
    const organizer = source === 'organizer';
    const owner = organizer ? undefined : invitation?.householdId ?? householdId;
    if (invitation && (organizer || !photoIdPattern.test(owner) || owner === householdId)) {
      throw new UploadFailure('forbidden', 403);
    }
    const requestId = req.headers['x-upload-id'];
    const organizerToDrive = destinationProvider === 'drive';
    const categoryHeader = req.headers['x-photo-category'];
    if (!organizer && categoryHeader !== undefined) throw new UploadFailure('forbidden', 403);
    if (organizer && categoryHeader !== undefined &&
        (typeof categoryHeader !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(categoryHeader))) {
      throw new UploadFailure('invalid-category', 400);
    }
    const categoryId = organizer ? categoryHeader ?? organizerCategoryId : null;
    if ((requestId !== undefined || organizerToDrive) && !photoIdPattern.test(requestId)) throw new UploadFailure('invalid-upload-id', 400);
    if (organizerToDrive && !organizer) throw new UploadFailure('forbidden', 403);
    if (queuedUploads >= 4) throw new UploadFailure('busy', 429);
    queuedUploads++;
    try {
      return await serialize(async () => {
        const state = await loadState();
        const { settings, locations, driveFolder, photoCategories, driveTransfers = {} } = state;
        const batches = await readBatches(locations);
        const sourceBatches = batches.filter(batch => batch.source === source && batch.owner === owner);
        const existing = requestId && sourceBatches.find(batch => batch.manifest.requestId === requestId);
        const originalProvider = existing?.manifest.requestedProvider ?? 'local';
        const provider = organizer ? destinationProvider : existing ? originalProvider : settings.guestStorageProvider;
        const toDrive = provider === 'drive';
        if (toDrive && !requestId) throw new UploadFailure('invalid-upload-id', 400);
        if (organizerToDrive) await requireDriveDestination(driveFolder);
        if (!existing) {
          if (!organizer && !settings.uploadsOpen) throw new UploadFailure('closed', 409);
          if (!organizer && toDrive) await requireDriveDestination(driveFolder);
          if (!toDrive && !settings.localDirectory) throw new UploadFailure('closed', 409);
        }
        const files = await receiveFiles(req);
        if (toDrive && files.length > bulkLimit) throw new UploadFailure('invalid-bulk', 400);
        const verifiedHousehold = invitation && await invitation.revalidate();
        if (existing) {
          if (originalProvider !== provider ||
              (organizer && (existing.manifest.requestedCategory ?? organizerCategoryId) !== categoryId) ||
              existing.manifest.fingerprint !== await fingerprint(files)) throw new UploadFailure('upload-conflict', 409);
          if (!organizer && toDrive) await completeGuestDriveBatch(state, batches, existing);
          return { uploads: existing.manifest.uploads.filter(photo => !existing.manifest.deleting?.[photo.id])
            .map(photo => photoDates(photo)) };
        }
        let initialCategory;
        if (organizer && categoryId !== organizerCategoryId) {
          const category = categorySnapshot(photoRows(batches), photoCategories).categories.find(item => item.id === categoryId);
          if (!category) throw new UploadFailure('not-found', 404);
          initialCategory = { id: category.id, name: category.name };
        }
        const previous = photoRows(sourceBatches).length;
        const namesUsed = previous + sourceBatches.reduce((sum, batch) => sum + (batch.manifest.deletedIds?.length || 0), 0);
        if (!organizer && previous + files.length > settings.perGuestLimit * (verifiedHousehold?.guestCount ?? guestCount)) {
          throw new UploadFailure('limit', 409);
        }
        const usedBytes = batches.reduce((total, batch) => total + batch.manifest.uploads.reduce((sum, photo) => {
          const transfer = driveTransfers[photo.id];
          const reservedForDrive = !!transfer?.md5Checksum || isGuestDriveBatch(batch);
          return toDrive === reservedForDrive || (!toDrive && transfer?.cleanupPending) ? sum + photo.size : sum;
        }, 0), 0);
        const newBytes = files.reduce((sum, file) => sum + file.size, 0);
        const limitGb = toDrive ? settings.storageLimitGb : settings.localStorageLimitGb;
        if (usedBytes + newBytes > limitGb * 1_000_000_000) throw new UploadFailure('storage', 409);

        const folder = organizer ? organizerDirectory : invitation ? path.join(invitationDirectory, owner) : householdId;
        const target = toDrive ? path.join(root, driveStagingDirectory, organizer ? '' : folder)
          : path.join(location(settings.localDirectory), folder);
        const destination = await prepareDirectory(root, target);
        const id = randomUUID();
        const stage = path.join(destination, `.upload-${id}`);
        await fs.mkdir(stage, { mode: 0o700 });
        try {
          const uploads = [];
          const uploadedAt = new Date().toISOString();
          for (const [index, file] of files.entries()) {
            const bytes = Buffer.from(await file.arrayBuffer());
            const image = identifyImage(bytes);
            if (!image) throw new UploadFailure('invalid-image', 415);
            const photoId = randomUUID();
            const original = path.join(stage, `${photoId}.${image.extension}`);
            await fs.writeFile(original, bytes, { flag: 'wx', mode: 0o600, flush: true });
            uploads.push({
              id: photoId, source, householdId: owner ?? null,
              householdName: organizer ? 'Admin' : verifiedHousehold?.name ?? householdName,
              ...(initialCategory ? { initialCategory } : {}),
              name: `photo-${namesUsed + index + 1}.${image.extension}`,
              size: bytes.length, status: 'pending', uploadedAt, type: image.type,
              takenAt: image.type === 'image/jpeg' ? jpegCaptureDate(bytes) : null,
            });
          }
          // The manifest and all originals become visible in one filesystem rename.
          const manifest = { uploads };
          if (toDrive) manifest.requestedProvider = 'drive';
          if (!organizer && toDrive) manifest.requestedFolderId = driveFolder.id;
          if (organizer && categoryId !== organizerCategoryId) manifest.requestedCategory = categoryId;
          if (requestId) Object.assign(manifest, { requestId, fingerprint: await fingerprint(files) });
          await writeJson(path.join(stage, 'manifest.json'), manifest, { durable: toDrive });
          if (invitation && previous + files.length > settings.perGuestLimit * (await invitation.revalidate(false)).guestCount) {
            throw new UploadFailure('limit', 409);
          }
          const batchDirectory = path.join(destination, `batch-${id}`);
          await fs.rename(stage, batchDirectory);
          if (toDrive) {
            await syncDirectory(destination);
            if (!organizer) {
              await syncDirectory(path.dirname(destination));
              if (invitation) await syncDirectory(path.join(root, driveStagingDirectory));
            }
            await syncDirectory(root);
            if (!organizer) {
              const batch = { directory: batchDirectory, manifest, source };
              await completeGuestDriveBatch(state, [...batches, batch], batch);
            }
          }
          return { uploads };
        } finally {
          await fs.rm(stage, { recursive: true, force: true });
        }
      });
    } catch (error) {
      if (error.code === 'ENOSPC') throw new UploadFailure('storage', 507);
      throw error;
    } finally {
      queuedUploads--;
    }
  }

  function movePhoto(args) {
    return serialize(async () => {
      const { id, targetId, after } = args || {};
      if (typeof after !== 'boolean' || id === targetId) throw new UploadFailure('invalid-order', 400);
      const state = await loadState();
      const batches = await readBatches(state.locations);
      const { batch: source } = findPhoto(batches, id);
      const { batch: target } = findPhoto(batches, targetId);
      if (source.source !== target.source) throw new UploadFailure('invalid-order', 400);
      const manualOrder = orderedRows(batches, state.manualOrder).map(photo => photo.id);
      manualOrder.splice(manualOrder.indexOf(id), 1);
      manualOrder.splice(manualOrder.indexOf(targetId) + Number(after), 0, id);
      await writeJson(settingsFile, { ...state, manualOrder });
    });
  }

  function editCategories(edit, { includeDeleting = false } = {}) {
    return serialize(async () => {
      const state = await loadState();
      const batches = await readBatches(state.locations);
      const metadata = { entries: [], order: [], assignments: {}, ...state.photoCategories };
      const all = categorySnapshot(orderedRows(batches, state.manualOrder), metadata);
      const deleting = new Set(batches.flatMap(({ manifest }) => Object.keys(manifest.deleting || {})));
      const uploads = includeDeleting ? all.uploads : all.uploads.filter(photo => !deleting.has(photo.id));
      const { categories } = all;
      if (edit(metadata, categories, uploads))
        await writeJson(settingsFile, { ...state, photoCategories: metadata });
    });
  }

  function saveCategory({ id, name, expectedName } = {}) {
    const label = typeof name === 'string' ? name.trim() : '';
    if (!label || label.length > 120 || /[\u0000-\u001f\u007f-\u009f]/.test(label) ||
        (id !== null && typeof id !== 'string') || (expectedName !== undefined && typeof expectedName !== 'string')) {
      throw new UploadFailure('invalid-category', 400);
    }
    return editCategories((metadata, categories) => {
      if (id === null) {
        const newId = randomUUID();
        metadata.entries.push({ id: newId, name: label });
        metadata.order = [...categories.map(category => category.id), newId];
        return true;
      }
      const category = categories.find(category => category.id === id);
      if (!category) throw new UploadFailure('not-found', 404);
      if (expectedName !== undefined && category.name !== expectedName) throw new UploadFailure('category-conflict', 409);
      if (category.name === label) return false;
      metadata.entries = [...metadata.entries.filter(category => category.id !== id), { id, name: label }];
      return true;
    });
  }

  function moveCategory({ id, direction } = {}) {
    if (direction !== -1 && direction !== 1) throw new UploadFailure('invalid-order', 400);
    return editCategories((metadata, categories) => {
      const order = categories.map(category => category.id);
      const from = order.indexOf(id);
      if (from < 0) throw new UploadFailure('not-found', 404);
      const to = from + direction;
      if (to < 0 || to >= order.length) return false;
      [order[from], order[to]] = [order[to], order[from]];
      metadata.order = order;
      return true;
    });
  }

  function deleteCategory({ id, expectedName } = {}) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id) || typeof expectedName !== 'string') {
      throw new UploadFailure('invalid-category', 400);
    }
    if (id === organizerCategoryId) throw new UploadFailure('category-protected', 409);
    return editCategories((metadata, categories, uploads) => {
      const category = categories.find(item => item.id === id);
      if (!category) throw new UploadFailure('not-found', 404);
      if (category.name !== expectedName) throw new UploadFailure('category-conflict', 409);
      if (!category.deletable) throw new UploadFailure('category-not-empty', 409);
      metadata.entries = metadata.entries.filter(item => item.id !== id);
      metadata.order = metadata.order.filter(item => item !== id);
      // Existing uploads can remember this category as their origin. A new
      // contribution can recreate its household category with the same ID.
      const removed = new Set(metadata.removedCategoryOrigins || []);
      for (const photo of uploads) if (originalCategory(photo).id === id) removed.add(photo.id);
      if (removed.size) metadata.removedCategoryOrigins = [...removed];
      return true;
    }, { includeDeleting: true });
  }

  function assignPhotoCategory({ photoId, categoryId } = {}) {
    if (typeof photoId !== 'string' || !photoIdPattern.test(photoId) || typeof categoryId !== 'string') {
      throw new UploadFailure('invalid-category', 400);
    }
    return editCategories((metadata, categories, uploads) => {
      const photo = uploads.find(photo => photo.id === photoId);
      if (!photo || !categories.some(category => category.id === categoryId)) throw new UploadFailure('not-found', 404);
      if (photo.categoryId === categoryId) return false;
      if (originalCategory(photo).id === categoryId) delete metadata.assignments[photoId];
      else metadata.assignments[photoId] = categoryId;
      return true;
    });
  }

  function setUploadStatuses(photoIds, status) {
    return serialize(async () => {
      if (!['approved', 'hidden', 'pending'].includes(status)) throw new UploadFailure('invalid-status', 400);
      const state = await loadState();
      const batches = await readBatches(state.locations);
      const photos = photoIds.map(id => findPhoto(batches, id).photo);
      const photoStatuses = { ...state.photoStatuses };
      if (status === 'hidden' && photos.some(photo => (photoStatuses[photo.id] ?? photo.status) === 'pending')) {
        throw new UploadFailure('invalid-status', 409);
      }
      for (const photo of photos) photoStatuses[photo.id] = status;
      await writeJson(settingsFile, { ...state, photoStatuses });
    });
  }

  const setUploadStatus = (id, status) => setUploadStatuses([id], status);

  function assignPhotoCategories(photoIds, categoryId) {
    return editCategories((metadata, categories, uploads) => {
      if (!categories.some(category => category.id === categoryId)) throw new UploadFailure('not-found', 404);
      const byId = new Map(uploads.map(photo => [photo.id, photo]));
      const photos = photoIds.map(id => byId.get(id));
      if (photos.some(photo => !photo)) throw new UploadFailure('not-found', 404);
      for (const photo of photos) {
        if (originalCategory(photo).id === categoryId) delete metadata.assignments[photo.id];
        else metadata.assignments[photo.id] = categoryId;
      }
      return true;
    });
  }

  async function saveDriveTransfer(state, photoId, transfer) {
    const driveTransfers = { ...state.driveTransfers, [photoId]: transfer };
    await writeJson(settingsFile, { ...state, driveTransfers }, { durable: true });
    state.driveTransfers = driveTransfers;
  }

  async function verifyDriveCopy(photo, transfer, bytes) {
    if (bytes.length !== photo.size) throw new UploadFailure('not-found', 404);
    const md5Checksum = createHash('md5').update(bytes).digest('hex');
    const remote = await drive.putPhoto({
      id: transfer.id, folderId: transfer.folderId, photoId: photo.id,
      name: photo.name, type: photo.type, bytes,
    });
    if (remote.id !== transfer.id || Number(remote.size) !== photo.size || remote.md5Checksum !== md5Checksum) {
      throw new UploadFailure('drive-integrity', 502);
    }
    return {
      ...transfer, md5Checksum,
      captureDate: photo.type === 'image/jpeg' ? jpegCaptureDate(bytes) : null,
      cleanupPending: true,
    };
  }

  async function moveOriginalToDrive(state, batches, id, usedBytes) {
    const { batch, photo } = findPhoto(batches, id);
    let transfer = state.driveTransfers?.[id];
    if (transfer?.md5Checksum && !transfer.cleanupPending) return transfer;
    if (!transfer?.md5Checksum && usedBytes + photo.size > state.settings.storageLimitGb * 1_000_000_000)
      throw new UploadFailure('storage', 409);

    let original;
    try { original = await openOriginal(batch.directory, photo); }
    catch (error) {
      if (error.code !== 'ENOENT' || !transfer?.md5Checksum) throw error;
      // A previous attempt may have removed the file before clearing the cleanup flag.
      await syncDirectory(batch.directory);
      transfer = { ...transfer, cleanupPending: false };
      await saveDriveTransfer(state, id, transfer);
      return transfer;
    }

    try {
      const bytes = await original.handle.readFile();
      if (bytes.length !== photo.size) throw new UploadFailure('not-found', 404);
      if (!transfer) {
        transfer = { id: await drive.reserveFileId(), folderId: batch.manifest.requestedFolderId ?? state.driveFolder.id };
        // Record the ID before sending bytes so a retry always addresses the same remote file.
        await saveDriveTransfer(state, id, transfer);
      }
      transfer = await verifyDriveCopy(photo, transfer, bytes);
      // Commit the verified remote location before attempting to remove the original.
      await saveDriveTransfer(state, id, transfer);
      try {
        await fs.unlink(original.path);
        await syncDirectory(batch.directory);
      } catch (_) {
        return transfer;
      }
      const cleaned = { ...transfer, cleanupPending: false };
      await saveDriveTransfer(state, id, cleaned);
      return cleaned;
    } finally {
      await original.handle.close();
    }
  }

  function movePhotosToDrive(photoIds) {
    return serialize(async () => {
      let state = await loadState();
      if (!drive || !state.driveFolder || !(await drive.state()).connected) throw new UploadFailure('drive-unavailable', 409);
      const batches = await readBatches(state.locations);
      const photos = photoRows(batches);
      const bytesInDrive = () => photos.reduce((sum, photo) =>
        state.driveTransfers?.[photo.id]?.md5Checksum ? sum + photo.size : sum, 0);
      const bulk = { completedIds: [], failed: [], cleanupPendingIds: [] };
      for (const id of photoIds) {
        try {
          const transfer = await moveOriginalToDrive(state, batches, id, bytesInDrive());
          bulk.completedIds.push(id);
          if (transfer.cleanupPending) bulk.cleanupPendingIds.push(id);
        } catch (error) {
          const reason = error.reason || (error.code === 'ENOENT' ? 'missing' :
            error.code === 'ENOSPC' ? 'storage' : 'drive-transfer-failed');
          bulk.failed.push({ id, reason: reason === 'not-found' ? 'missing' : reason });
          // A failed fsync can follow a visible rename. Reload before modifying another file.
          state = await loadState();
        }
      }
      return bulk;
    });
  }

  async function saveBatch(batch, manifest) {
    await writeJson(batch.file, manifest, { durable: true });
    batch.manifest = manifest;
  }

  async function eraseLocalOriginal(batch, photo) {
    try {
      const original = await openOriginal(batch.directory, photo);
      await original.handle.close();
      await fs.unlink(original.path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await syncDirectory(batch.directory);
  }

  async function clearDeletedMetadata(state, photo) {
    const { id } = photo;
    const photoStatuses = { ...state.photoStatuses };
    const driveTransfers = { ...state.driveTransfers };
    const photoCategories = { entries: [], assignments: {}, ...state.photoCategories };
    delete photoStatuses[id];
    delete driveTransfers[id];
    delete photoCategories.assignments[id];
    if (photoCategories.removedCategoryOrigins) {
      photoCategories.removedCategoryOrigins = photoCategories.removedCategoryOrigins.filter(originId => originId !== id);
      if (!photoCategories.removedCategoryOrigins.length) delete photoCategories.removedCategoryOrigins;
    }
    const category = originalCategory(photo);
    // A category derived from this upload can still be assigned to other photos.
    if (category.id !== organizerCategoryId && Object.values(photoCategories.assignments).includes(category.id) &&
        !photoCategories.entries.some(entry => entry.id === category.id)) photoCategories.entries.push(category);
    const manualOrder = (state.manualOrder || []).filter(photoId => photoId !== id);
    await writeJson(settingsFile, { ...state, photoStatuses, driveTransfers, photoCategories, manualOrder }, { durable: true });
  }

  function deletePhotos(photoIds) {
    return serialize(async () => {
      const bulk = { completedIds: [], failed: [], cleanupPendingIds: [] };
      for (const id of photoIds) {
        try {
          const state = await loadState();
          const batches = await readBatches(state.locations);
          if (!batches.some(({ manifest }) => manifest.deletedIds?.includes(id))) {
            const { photo, batch } = findPhoto(batches, id, { includeDeleting: true });
            const deleting = { ...batch.manifest.deleting };
            let transfer = state.driveTransfers?.[id];
            if (!deleting[id]) {
              if (transfer && !drive?.deletePhoto) throw new UploadFailure('drive-unavailable', 409);
              // Persist intent before removing either copy. Pending rows are only visible to the organizer for retry.
              deleting[id] = {};
              await saveBatch(batch, { ...batch.manifest, deleting });
            }
            if (transfer && !deleting[id].remoteRemoved) {
              if (!drive?.deletePhoto) throw new UploadFailure('drive-unavailable', 409);
              if (!transfer.md5Checksum) {
                // Settle an earlier uncertain upload with the same reserved ID. A transient
                // missing result while that upload is still in flight cannot complete a delete.
                const original = await openOriginal(batch.directory, photo);
                try {
                  transfer = await verifyDriveCopy(photo, transfer, await original.handle.readFile());
                  await saveDriveTransfer(state, id, transfer);
                } finally {
                  await original.handle.close();
                }
              }
              await drive.deletePhoto({
                id: transfer.id, folderId: transfer.folderId, photoId: id,
                type: photo.type, size: photo.size, md5Checksum: transfer.md5Checksum,
              });
              deleting[id] = { remoteRemoved: true };
              await saveBatch(batch, { ...batch.manifest, deleting });
            }
            await eraseLocalOriginal(batch, photo);
            await clearDeletedMetadata(state, photo);
            delete deleting[id];
            await saveBatch(batch, {
              ...batch.manifest, deleting,
              uploads: batch.manifest.uploads.filter(entry => entry.id !== id),
              deletedIds: [...(batch.manifest.deletedIds || []), id],
            });
            legacyCaptureDates.delete(id);
          }
          bulk.completedIds.push(id);
        } catch (error) {
          const reason = error.reason === 'not-found' ? 'missing' : error.reason ||
            (error.code === 'ENOSPC' ? 'storage' : 'delete-failed');
          bulk.failed.push({ id, reason });
        }
      }
      return bulk;
    });
  }

  async function bulkPhotos({ photoIds, action, categoryId } = {}) {
    if (!Array.isArray(photoIds) || !photoIds.length || photoIds.length > bulkLimit ||
        new Set(photoIds).size !== photoIds.length || !photoIds.every(id => typeof id === 'string' && photoIdPattern.test(id)) ||
        !['approve', 'hide', 'category', 'move-to-drive', 'delete'].includes(action) ||
        (action === 'category' ? typeof categoryId !== 'string' || !categoryId : categoryId !== undefined)) {
      throw new UploadFailure('invalid-bulk', 400);
    }
    if (action === 'move-to-drive') return movePhotosToDrive(photoIds);
    if (action === 'delete') return deletePhotos(photoIds);
    if (action === 'category') await assignPhotoCategories(photoIds, categoryId);
    else await setUploadStatuses(photoIds, action === 'approve' ? 'approved' : 'hidden');
    return { completedIds: photoIds, failed: [], cleanupPendingIds: [] };
  }

  async function openOriginal(directory, photo) {
    const extension = extensions.get(photo.type);
    if (!extension || !photoIdPattern.test(photo.id)) throw new UploadFailure('not-found', 404);
    const original = path.join(directory, `${photo.id}.${extension}`);
    const handle = await fs.open(original, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 || info.size !== photo.size) {
        throw new UploadFailure('not-found', 404);
      }
      return { handle, size: info.size, path: original };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async function readLegacyCaptureDate(directory, photo) {
    const { handle, size } = await openOriginal(directory, photo);
    try {
      const prefix = Buffer.alloc(Math.min(size, legacyJpegPrefixBytes));
      const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
      return jpegCaptureDate(prefix.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  }

  async function openPhoto(id, { albumOnly = false, invitation = false } = {}) {
    const { settings, locations, photoStatuses = {}, driveTransfers = {} } = await loadState();
    const { photo, batch } = findPhoto(await readBatches(locations), id, { includeDeleting: true });
    if (batch.manifest.deleting?.[id] || (invitation && batch.owner === householdId)) {
      throw new UploadFailure('not-found', 404);
    }
    if (albumOnly && (!settings.albumEnabled || (photoStatuses[id] ?? photo.status) !== 'approved' ||
        pendingGuestDriveBatch(batch, driveTransfers)))
      throw new UploadFailure('not-found', 404);
    const transfer = driveTransfers[id];
    if (transfer?.md5Checksum) {
      try {
        if (!drive) throw new UploadFailure('drive-unavailable', 409);
        return await drive.openPhoto({
          id: transfer.id, folderId: transfer.folderId, photoId: id,
          type: photo.type, size: photo.size, md5Checksum: transfer.md5Checksum,
        });
      } catch (error) {
        if (!transfer.cleanupPending) throw error;
      }
    }
    const { handle, size } = await openOriginal(batch.directory, photo);
    return { type: photo.type, size, stream: handle.createReadStream() };
  }

  return {
    testDirectory, listFolders, createFolder, saveSettings, upload, snapshot, movePhoto,
    saveCategory, moveCategory, deleteCategory, assignPhotoCategory, setUploadStatus, openPhoto, bulkPhotos, selectDriveFolder,
    hasDriveReferences: async () => stateReferencesDrive(await loadState()),
  };
}

module.exports = { createLocalUploads };
