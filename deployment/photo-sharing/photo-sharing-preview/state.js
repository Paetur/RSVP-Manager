// Shared by the mock preview and the explicitly enabled local upload tests.
(() => {
  const key = 'rsvp-photo-sharing-preview-v1';
  const household = '22222222-2222-4222-8222-222222222222';
  const real = window.RSVP_REAL_LOCAL_PHOTOS;
  const installed = window.RSVP_LOCAL_PHOTO_INSTALLATION || document.currentScript?.hasAttribute('data-installed-photo-store');
  if (installed && !real?.installed) return;
  const canManage = () => real ? real.role === 'admin' : !document.documentElement.hasAttribute('data-guest-page');
  const previewAlbumOnly = real?.role === 'preview';
  const invitationGuest = real?.role === 'invitation';
  const bulkActions = new Set(['approve', 'hide', 'category', 'move-to-drive', 'delete']);
  const organizerCategoryId = 'organizer-event';
  const bulkLimit = 50;
  const defaults = {
    storageProvider: 'drive', connected: false, folderId: '', localDirectory: '',
    perGuestLimit: 50, storageLimitGb: 10, localStorageLimitGb: 10,
    uploadsOpen: true, albumEnabled: false, collapseCompletedResponses: true,
  };
  const folders = [
    { id: 'wedding', label: 'My Drive / Wedding Photos' },
    { id: 'guest-photos', label: 'My Drive / Events / Wedding / Guest Photos' },
    { id: 'test-uploads', label: 'My Drive / RSVP Manager / Test uploads' },
  ];
  const pictures = [
    { name: 'Reception table.png', src: '/photo-preview/table.png' },
    { name: 'Wedding cake.png', src: '/photo-preview/cake.png' },
    { name: 'Evening dancing.png', src: '/photo-preview/dance.png' },
  ];
  const samples = pictures.map((picture, index) => ({
    ...picture,
    id: `sample-${index + 1}`,
    householdId: '33333333-3333-4333-8333-333333333333',
    householdName: 'Morgan household',
    size: 3_000_000 + index * 485_000,
    takenAt: `2026-06-20T17:${30 + index * 5}:00.000Z`,
    uploadedAt: `2026-06-21T09:${30 - index * 5}:00.000Z`,
    status: index === 0 ? 'approved' : 'pending',
  }));
  const listeners = new Set();
  let remoteSettings, remoteSettingsSignature, remoteUploadsSignature, remoteCategoriesSignature, refreshPending;
  let remoteHousehold;
  let remoteUploads = [], remoteCategories = [], localWrites = 0, localRevision = 0;
  const read = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (saved) return {
        ...saved,
        settings: { ...defaults, ...saved.settings },
        uploads: (Array.isArray(saved.uploads) ? saved.uploads : []).map(photo => Object.hasOwn(photo, 'uploadedAt')
          ? photo
          : { ...photo, uploadedAt: photo.takenAt, takenAt: null }),
      };
    } catch {}
    return { settings: { ...defaults }, uploads: real ? [] : structuredClone(samples) };
  };
  function driveSettings(settings, remote) {
    if (real?.installed) {
      const actual = canManage() ? remote : undefined;
      return {
        configured: actual?.configured === true,
        canConnect: actual?.canConnect === true,
        canSetUp: actual?.canSetUp === true,
        connected: actual?.connected === true,
        folder: typeof actual?.folder?.id === 'string' && typeof actual?.folder?.name === 'string'
          ? { id: actual.folder.id, name: actual.folder.name } : null,
      };
    }
    const folder = folders.find(({ id }) => id === settings.folderId);
    return {
      configured: true, canConnect: canManage(), connected: settings.connected === true,
      folder: folder ? { id: folder.id, name: folder.label } : null,
    };
  }

  const getSettings = () => {
    if (invitationGuest) {
      const storageProvider = remoteSettings?.guestStorageProvider === 'drive' ? 'drive' : 'local';
      return {
        ...remoteSettings, storageProvider,
        collapseCompletedResponses: Boolean(remoteHousehold) && remoteSettings?.collapseCompletedResponses !== false,
      };
    }
    const { settings } = read();
    if (!real) return { ...settings, googleDrive: driveSettings(settings) };
    if (previewAlbumOnly) return {
      collapseCompletedResponses: remoteSettings?.collapseCompletedResponses ?? settings.collapseCompletedResponses,
      albumEnabled: remoteSettings?.albumEnabled === true,
      destinationReady: remoteSettings?.destinationReady === true,
    };
    const { drive, ...remote } = remoteSettings || {};
    const googleDrive = driveSettings(settings, drive);
    const guestStorageProvider = remote.guestStorageProvider === 'drive' ? 'drive' : 'local';
    return {
      ...settings, localDirectory: '', ...remote,
      storageProvider: real.installed && real.role === 'guest' ? guestStorageProvider : 'local', googleDrive,
      ...(real.installed && { guestStorageProvider, connected: googleDrive.connected, folderId: googleDrive.folder?.id || '' }),
    };
  };
  const signal = (change) => {
    for (const listener of listeners) listener(change);
  };
  const save = (state) => {
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      return { ok: false, reason: 'storage' };
    }
    signal();
    return { ok: true };
  };
  const usedBytes = (uploads) => uploads.reduce((total, photo) => total + (Number.isFinite(photo.size) ? photo.size : 0), 0);
  const usedProviderBytes = (uploads, provider, fallback = 'drive') => usedBytes(
    uploads.filter(photo => (photo.storageProvider || fallback) === provider),
  );
  function testLocalDirectory(path) {
    const invalid = { ok: false, reason: 'invalid-directory' };
    if (typeof path !== 'string' || /[\u0000-\u001f\u007f-\u009f\\]/.test(path)) return invalid;
    const value = path.trim();
    if (!value.startsWith('/') || value.startsWith('//') || value.includes('://')) return invalid;
    const parts = value.split('/').filter(Boolean);
    if (!parts.length || parts.some(part => part === '.' || part === '..')) return invalid;
    const directory = '/' + parts.join('/');
    if (directory === '/var/www' || directory.startsWith('/var/www/')) return invalid;
    return { ok: true, directory };
  }
  const isDestinationReady = (settings = getSettings()) => real
    ? settings.destinationReady === true
    : settings.storageProvider === 'local' ? !!settings.localDirectory : !!(settings.connected && settings.folderId);
  const isAlbumReady = (settings = getSettings()) => real?.installed
    ? (settings.albumDestinationReady ?? settings.destinationReady) === true
    : isDestinationReady(settings);
  const getStorageLimitGb = (settings = getSettings(), provider = settings.storageProvider) => provider === 'local'
    ? settings.localStorageLimitGb
    : settings.storageLimitGb;

  function receiveLocal(result) {
    if (!result || result.ok === false || !result.settings || !Array.isArray(result.uploads)) return;
    const settingsSignature = JSON.stringify([result.settings, result.household]);
    const uploadsSignature = JSON.stringify(result.uploads);
    const categories = Array.isArray(result.categories) ? result.categories : [];
    const categoriesSignature = JSON.stringify(categories);
    const settingsChanged = settingsSignature !== remoteSettingsSignature;
    if (!settingsChanged && uploadsSignature === remoteUploadsSignature && categoriesSignature === remoteCategoriesSignature) return;
    remoteSettingsSignature = settingsSignature;
    remoteUploadsSignature = uploadsSignature;
    remoteCategoriesSignature = categoriesSignature;
    remoteSettings = result.settings;
    remoteUploads = result.uploads;
    remoteCategories = categories;
    remoteHousehold = result.household;
    signal({ settingsChanged });
  }

  async function localRequest(route, { method = 'GET', body, uploadId, categoryId } = {}) {
    if (!real) return { ok: false, reason: 'closed' };
    const scope = real.invitationScope;
    if (invitationGuest && !scope) return { ok: false, reason: 'forbidden' };
    const scopeChanged = () => invitationGuest && real.invitationScope !== scope;
    const headers = { Accept: 'application/json' };
    if (uploadId) headers['X-Upload-Id'] = uploadId;
    if (categoryId !== undefined) headers['X-Photo-Category'] = categoryId;
    if (scope) headers['X-Photo-Household'] = scope.householdId;
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    try {
      if (real.authorize && !await real.authorize()) return { ok: false, reason: 'forbidden' };
      if (scopeChanged()) return { ok: false, reason: 'forbidden' };
      const request = () => fetch('/photo-local/' + route, {
        method, headers, body, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
      });
      let response = await request();
      // A different tab may replace the cookie. Reauthorize the same invitation once.
      if (!scopeChanged() && real.authorize && (response.status === 401 || invitationGuest && response.status === 403) &&
          await real.authorize(true) && !scopeChanged()) response = await request();
      if (real.authorize && (response.status === 401 || response.status === 403)) {
        return { ok: false, reason: 'forbidden' };
      }
      const result = await response.json();
      if (scopeChanged() || invitationGuest && result?.ok &&
          (result.household?.id !== scope.householdId || !Number.isSafeInteger(result.household.guestCount) || result.household.guestCount < 1)) {
        return { ok: false, reason: 'forbidden' };
      }
      return result && typeof result === 'object' ? result : { ok: false, reason: 'failed' };
    } catch (_) {
      return { ok: false, reason: 'failed' };
    }
  }

  function refreshLocal() {
    if (!real || real.previewReady === false || localWrites) return;
    if (refreshPending) return refreshPending;
    const revision = localRevision;
    refreshPending = localRequest(real.role + '/state').then(result => {
      if (revision !== localRevision) return;
      if (real.installed && result.reason === 'forbidden' || invitationGuest && result.ok === false) {
        receiveLocal({ settings: {}, uploads: [] });
      } else receiveLocal(result);
    }).finally(() => { refreshPending = null; });
    return refreshPending;
  }

  function activateInvitation(code, householdId) {
    if (!real.activateInvitation(code, householdId)) return;
    ++localRevision;
    receiveLocal({ settings: {}, uploads: [] });
    if (refreshPending) void refreshPending.then(refreshLocal);
    else refreshLocal();
  }

  async function writeLocal(route, body, uploadId, categoryId) {
    const revision = ++localRevision;
    ++localWrites;
    try {
      const result = await localRequest(route, { method: 'POST', body, uploadId, categoryId });
      if (revision === localRevision) {
        if (invitationGuest && result.reason === 'forbidden') receiveLocal({ settings: {}, uploads: [] });
        else receiveLocal(result);
      }
      return result;
    } finally {
      --localWrites;
      refreshLocal();
    }
  }

  function mockOrder({ uploads, manualOrder = [] }) {
    const positions = new Map(manualOrder.map((id, position) => [id, position]));
    return [...uploads]
      .sort((first, second) => Number(second.source === 'organizer') - Number(first.source === 'organizer') ||
        (positions.get(first.id) ?? -1) - (positions.get(second.id) ?? -1))
      .map((photo, order) => ({ ...photo, order }));
  }

  function mockContributor(photo) {
    if (photo.source === 'organizer') return { id: organizerCategoryId, name: '' };
    return {
      id: 'household-' + encodeURIComponent(photo.householdId || photo.householdName || household),
      name: photo.householdName || 'Taylor household',
    };
  }

  const mockOriginalCategory = photo => photo.initialCategory || mockContributor(photo);

  function mockCategoryView(state, { entries = [], order = [], assignments = {}, removedCategoryOrigins = [] } = state.photoCategories || {}) {
    const uploads = mockOrder(state);
    const categories = new Map([[organizerCategoryId, mockContributor({ source: 'organizer' })]]);
    const retained = new Set([organizerCategoryId]);
    const removed = new Set(removedCategoryOrigins);
    for (const photo of uploads) {
      const category = mockOriginalCategory(photo);
      if (!categories.has(category.id)) categories.set(category.id, category);
      if (!removed.has(photo.id)) retained.add(category.id);
    }
    for (const category of entries) {
      categories.set(category.id, category);
      retained.add(category.id);
    }
    const categoryIds = uploads.map(photo => categories.has(assignments[photo.id])
      ? assignments[photo.id] : mockOriginalCategory(photo).id);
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
        return {
          ...photo, ...(photo.source === 'organizer' ? { householdName: 'Admin' } : {}),
          categoryId: category.id, categoryName: category.name, categoryOrder: category.order,
        };
      }),
    };
  }

  function getCategories() {
    return real ? remoteCategories : mockCategoryView(read()).categories;
  }

  function getUploads(householdId) {
    const mock = real?.installed ? [] : mockCategoryView(read()).uploads;
    const uploads = real ? [...remoteUploads, ...mock] : mock;
    return uploads.filter(photo => !householdId || photo.householdId === householdId);
  }

  function setUploadStatus(id, status) {
    if (!canManage() || real?.installed) return { ok: false, reason: 'forbidden' };
    const state = read();
    const entry = state.uploads.find((photo) => photo.id === id);
    if (!entry || !['approved', 'hidden', 'pending'].includes(status)) return { ok: false };
    if (status === 'hidden' && entry.status === 'pending') return { ok: false, reason: 'invalid-status' };
    entry.status = status;
    return save(state);
  }

  async function uploadLocalFiles(role, files, uploadId, provider = 'local', categoryId) {
    const body = new FormData();
    for (const { file, name } of files) body.append('photos', file, name || file.name);
    const route = role + (provider === 'drive' ? '/uploads/drive' : '/uploads');
    const result = await writeLocal(route, body, uploadId, categoryId);
    return result.ok ? { ...result, count: result.uploadedCount } : result;
  }

  function addMockOrganizerFiles(files, provider, categoryId) {
    const state = read();
    const { settings, uploads } = state;
    if (!isDestinationReady({ ...settings, storageProvider: provider })) return { ok: false, reason: 'closed' };
    if (!files.length || files.some(({ size }) => !Number.isSafeInteger(size) || size <= 0)) return { ok: false, reason: 'invalid' };
    if (usedProviderBytes(uploads, provider) + usedBytes(files) > getStorageLimitGb(settings, provider) * 1_000_000_000) {
      return { ok: false, reason: 'storage' };
    }
    const category = mockCategoryView(state).categories.find(item => item.id === categoryId);
    if (!category) return { ok: false, reason: 'missing' };
    const count = state.organizerSequence ?? uploads.filter(photo => photo.source === 'organizer').length;
    state.organizerSequence = count + files.length;
    const uploadedAt = new Date().toISOString();
    const entries = files.map(({ size }, index) => ({
      ...pictures[(count + index) % pictures.length], size,
      id: `photo-organizer-${count + index + 1}`, source: 'organizer', householdId: null, householdName: 'Admin',
      ...(categoryId !== organizerCategoryId && { initialCategory: { id: category.id, name: category.name } }),
      uploadedAt, takenAt: null, status: 'pending', storageProvider: provider,
    }));
    uploads.unshift(...entries);
    const result = save(state);
    return result.ok ? { ...result, count: files.length } : result;
  }

  function moveMockPhoto({ id, targetId, after }) {
    const state = read();
    const photos = mockOrder(state);
    const source = photos.find(photo => photo.id === id);
    const target = photos.find(photo => photo.id === targetId);
    if (!source || !target || id === targetId || typeof after !== 'boolean' ||
      (source.source === 'organizer') !== (target.source === 'organizer')) return { ok: false, reason: 'invalid-order' };
    const manualOrder = photos.map(photo => photo.id).filter(photoId => photoId !== id);
    manualOrder.splice(manualOrder.indexOf(targetId) + Number(after), 0, id);
    state.manualOrder = manualOrder;
    return save(state);
  }

  function editMockCategories(edit) {
    const state = read();
    const metadata = { entries: [], order: [], assignments: {}, ...state.photoCategories };
    const { categories, uploads } = mockCategoryView(state, metadata);
    const failure = edit(metadata, categories, uploads);
    if (failure) return { ok: false, reason: failure };
    state.photoCategories = metadata;
    return save(state);
  }

  function saveMockCategory({ id, name, expectedName }) {
    const label = typeof name === 'string' ? name.trim() : '';
    if (!label || label.length > 120 || /[\u0000-\u001f\u007f-\u009f]/.test(label)) {
      return { ok: false, reason: 'invalid-category' };
    }
    return editMockCategories((metadata, categories) => {
      if (id === null) {
        const newId = window.RSVP.randomId();
        metadata.entries.push({ id: newId, name: label });
        metadata.order = [...categories.map(category => category.id), newId];
        return;
      }
      const category = categories.find(category => category.id === id);
      if (!category) return 'missing';
      if (expectedName !== undefined && category.name !== expectedName) return 'category-conflict';
      if (category.name !== label) metadata.entries = [
        ...metadata.entries.filter(category => category.id !== id), { id, name: label },
      ];
    });
  }

  function moveMockCategory({ id, direction }) {
    if (direction !== -1 && direction !== 1) return { ok: false, reason: 'invalid-order' };
    return editMockCategories((metadata, categories) => {
      const order = categories.map(category => category.id);
      const from = order.indexOf(id);
      if (from < 0) return 'missing';
      const to = from + direction;
      if (to < 0 || to >= order.length) return;
      [order[from], order[to]] = [order[to], order[from]];
      metadata.order = order;
    });
  }

  function deleteMockCategory({ id, expectedName } = {}) {
    if (typeof id !== 'string' || !id || typeof expectedName !== 'string') {
      return { ok: false, reason: 'invalid-category' };
    }
    if (id === organizerCategoryId) return { ok: false, reason: 'category-protected' };
    return editMockCategories((metadata, categories, uploads) => {
      const category = categories.find(item => item.id === id);
      if (!category) return 'missing';
      if (category.name !== expectedName) return 'category-conflict';
      if (!category.deletable) return 'category-not-empty';
      metadata.entries = metadata.entries.filter(item => item.id !== id);
      metadata.order = metadata.order.filter(item => item !== id);
      const removed = new Set(metadata.removedCategoryOrigins || []);
      for (const photo of uploads) if (mockOriginalCategory(photo).id === id) removed.add(photo.id);
      if (removed.size) metadata.removedCategoryOrigins = [...removed];
    });
  }

  function assignMockCategory({ photoId, categoryId }) {
    return editMockCategories((metadata, categories, uploads) => {
      const photo = uploads.find(photo => photo.id === photoId);
      if (!photo || !categories.some(category => category.id === categoryId)) return 'missing';
      applyMockCategory(metadata, photo, categoryId);
    });
  }

  function applyMockCategory(metadata, photo, categoryId) {
    if (mockOriginalCategory(photo).id === categoryId) delete metadata.assignments[photo.id];
    else metadata.assignments[photo.id] = categoryId;
  }

  function bulkResult(result, completedIds, failed = [], cleanupPendingIds = []) {
    return result.ok ? { ...result, bulk: { completedIds, failed, cleanupPendingIds } } : result;
  }

  function bulkMockPhotos({ photoIds, action, categoryId }) {
    if (action === 'category') {
      const result = editMockCategories((metadata, categories, uploads) => {
        if (!categories.some(category => category.id === categoryId)) return 'missing';
        const selected = photoIds.map(id => uploads.find(photo => photo.id === id));
        if (selected.some(photo => !photo)) return 'missing';
        for (const photo of selected) applyMockCategory(metadata, photo, categoryId);
      });
      return bulkResult(result, photoIds);
    }
    const state = read();
    const photos = new Map(state.uploads.map(photo => [photo.id, photo]));
    if (action === 'delete') {
      const completedIds = photoIds.filter(id => photos.has(id));
      const deleted = new Set(completedIds);
      const failed = photoIds.filter(id => !deleted.has(id)).map(id => ({ id, reason: 'missing' }));
      state.organizerSequence ??= state.uploads.filter(photo => photo.source === 'organizer').length;
      state.householdSequence ??= state.uploads.filter(photo => photo.householdId === household).length;
      state.uploads = state.uploads.filter(photo => !deleted.has(photo.id));
      if (state.manualOrder) state.manualOrder = state.manualOrder.filter(id => !deleted.has(id));
      if (state.photoCategories?.assignments) {
        for (const id of deleted) delete state.photoCategories.assignments[id];
      }
      if (state.photoCategories?.removedCategoryOrigins) {
        state.photoCategories.removedCategoryOrigins = state.photoCategories.removedCategoryOrigins.filter(id => !deleted.has(id));
        if (!state.photoCategories.removedCategoryOrigins.length) delete state.photoCategories.removedCategoryOrigins;
      }
      return bulkResult(save(state), completedIds, failed);
    }
    if (action !== 'move-to-drive') {
      if (photoIds.some(id => !photos.has(id))) return { ok: false, reason: 'missing' };
      const status = action === 'approve' ? 'approved' : 'hidden';
      if (status === 'hidden' && photoIds.some(id => photos.get(id).status === 'pending')) {
        return { ok: false, reason: 'invalid-status' };
      }
      for (const id of photoIds) photos.get(id).status = status;
      return bulkResult(save(state), photoIds);
    }
    const destination = driveSettings(state.settings);
    if (!destination.connected || !destination.folder) {
      return { ok: false, reason: 'drive-unavailable' };
    }
    const limit = getStorageLimitGb(state.settings, 'drive') * 1_000_000_000;
    let used = usedProviderBytes(state.uploads, 'drive');
    const completedIds = [], failed = [];
    for (const id of photoIds) {
      const photo = photos.get(id);
      if (!photo) {
        failed.push({ id, reason: 'missing' });
      } else if ((photo.storageProvider || 'drive') === 'drive') {
        completedIds.push(id);
      } else if (used + photo.size > limit) {
        failed.push({ id, reason: 'storage' });
      } else {
        photo.storageProvider = 'drive';
        used += photo.size;
        completedIds.push(id);
      }
    }
    return bulkResult(save(state), completedIds, failed);
  }

  async function bulkStoragePhotos(photoIds, action) {
    // Keep each transfer within its own request window, while returning a single selection result.
    const completedIds = [], failed = [], cleanupPendingIds = [];
    let latest;
    for (const id of photoIds) {
      const result = await writeLocal('admin/photos/bulk', { photoIds: [id], action });
      if (!result.ok || !result.bulk) {
        if (!latest && ['forbidden', 'drive-unavailable'].includes(result.reason)) return result;
        failed.push({ id, reason: result.reason || 'failed' });
        continue;
      }
      latest = result;
      if (result.bulk.completedIds?.includes(id)) completedIds.push(id);
      else failed.push(result.bulk.failed?.find(photo => photo.id === id) || { id, reason: 'failed' });
      if (result.bulk.cleanupPendingIds?.includes(id)) cleanupPendingIds.push(id);
    }
    return bulkResult(latest || { ok: true }, completedIds, failed, cleanupPendingIds);
  }

  function driveRequest(suffix, options) {
    if (!canManage()) return Promise.resolve({ ok: false, reason: 'forbidden' });
    if (!real?.installed) return Promise.resolve({ ok: false, reason: 'drive-unavailable' });
    return localRequest('admin/drive/' + suffix, options);
  }

  const driveDeviceRequest = (action, body) => driveRequest('device/' + action, { method: 'POST', body });

  window.addEventListener('storage', (event) => {
    if (event.key === key) signal();
  });
  if (invitationGuest) {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshLocal();
    });
  } else if (real) {
    refreshLocal();
    window.addEventListener('focus', refreshLocal);
    window.setInterval(() => {
      if (!document.hidden) refreshLocal();
    }, 4_000);
  }

  window.RSVP_PHOTO_SHARING = {
    folders,
    getSettings,
    getUsedBytes(provider = getSettings().storageProvider) {
      const remoteBytes = real ? usedProviderBytes(remoteUploads, provider, 'local') : 0;
      const retainedBytes = provider === 'local' ? usedBytes(remoteUploads.filter(photo =>
        photo.storageProvider === 'drive' && photo.cleanupPending)) : 0;
      return remoteBytes + retainedBytes + (real?.installed ? 0 : usedProviderBytes(read().uploads, provider));
    },
    isRealLocal: () => !!real,
    installed: real?.installed === true,
    installedTestHousehold: real?.household,
    previewAlbumOnly,
    activatePreview: real?.activatePreview,
    activateInvitation: invitationGuest ? activateInvitation : undefined,
    get invitationScope() { return real?.invitationScope; },
    getInvitationHousehold: invitationGuest ? () => remoteHousehold : undefined,
    refresh: refreshLocal,
    get suggestedLocalDirectory() {
      return remoteSettings?.suggestedDirectory || real?.suggestedDirectory;
    },
    saveRealSettings: patch => writeLocal('admin/settings', patch),
    saveDefaultStorage(guestStorageProvider) {
      if (!canManage() || !real?.installed) return Promise.resolve({ ok: false, reason: 'forbidden' });
      return writeLocal('admin/storage/default', { guestStorageProvider });
    },
    testRealDirectory: directory => localRequest('admin/test-directory', { method: 'POST', body: { directory } }),
    listLocalFolders: (directory = '') => localRequest('admin/folders', { method: 'POST', body: { directory } }),
    createLocalFolder: (directory, name) => localRequest('admin/folders/create', { method: 'POST', body: { directory, name } }),
    async uploadFiles({ householdId, files, uploadId }) {
      if (invitationGuest && householdId === real.invitationScope?.householdId && householdId === remoteHousehold?.id) {
        return uploadLocalFiles('invitation', files, uploadId);
      }
      if (!real || real.role !== 'guest' || householdId !== household) return { ok: false, reason: 'closed' };
      return uploadLocalFiles('guest', files, uploadId);
    },
    async uploadOrganizerFiles({ files, uploadId, provider = getSettings().storageProvider, categoryId = organizerCategoryId }) {
      if (!canManage()) return { ok: false, reason: 'forbidden' };
      if (!['local', 'drive'].includes(provider)) return { ok: false, reason: 'invalid' };
      if (typeof categoryId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(categoryId)) {
        return { ok: false, reason: 'invalid-category' };
      }
      if (!real) return addMockOrganizerFiles(files, provider, categoryId);
      if (provider === 'drive' && !real.installed) return { ok: false, reason: 'drive-unavailable' };
      return uploadLocalFiles('admin', files, uploadId, provider, categoryId);
    },
    async movePhoto(args) {
      if (!real) return moveMockPhoto(args);
      if (real.role !== 'admin') return { ok: false, reason: 'forbidden' };
      return writeLocal('admin/order', args);
    },
    getCategories,
    async saveCategory(args) {
      if (!real) return saveMockCategory(args);
      if (real.role !== 'admin') return { ok: false, reason: 'forbidden' };
      return writeLocal('admin/categories', args);
    },
    async moveCategory(args) {
      if (!real) return moveMockCategory(args);
      if (real.role !== 'admin') return { ok: false, reason: 'forbidden' };
      return writeLocal('admin/categories/order', args);
    },
    async deleteCategory(args) {
      if (!canManage()) return { ok: false, reason: 'forbidden' };
      if (!real) return deleteMockCategory(args);
      return writeLocal('admin/categories/delete', args);
    },
    async assignPhotoCategory(args) {
      if (!real) return assignMockCategory(args);
      if (real.role !== 'admin') return { ok: false, reason: 'forbidden' };
      return writeLocal('admin/categories/assign', args);
    },
    async bulkPhotos({ photoIds, action, categoryId } = {}) {
      if (!canManage()) return { ok: false, reason: 'forbidden' };
      if (!bulkActions.has(action) || !Array.isArray(photoIds) || !photoIds.length || photoIds.length > bulkLimit ||
          new Set(photoIds).size !== photoIds.length || photoIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(id)) ||
          (action === 'category' ? typeof categoryId !== 'string' || !categoryId : categoryId !== undefined)) {
        return { ok: false, reason: 'invalid-bulk' };
      }
      const args = action === 'category' ? { photoIds, action, categoryId } : { photoIds, action };
      if (!real) return bulkMockPhotos(args);
      if (real.installed && (action === 'move-to-drive' || action === 'delete')) return bulkStoragePhotos(photoIds, action);
      return writeLocal('admin/photos/bulk', args);
    },
    async connectGoogleDrive() {
      const result = await driveRequest('connect', { method: 'POST', body: {} });
      if (!result.ok) return result;
      try {
        const url = new URL(result.url);
        if (url.origin === 'https://accounts.google.com' && !url.username && !url.password) return { ...result, url: url.href };
      } catch (_) {}
      return { ok: false, reason: 'failed' };
    },
    async startGoogleDriveSetup(clientId, clientSecret) {
      const result = await driveDeviceRequest('start', { clientId, clientSecret });
      if (!result.ok) return result;
      try {
        const url = new URL(result.verificationUrl);
        if (typeof result.attemptId === 'string' && result.attemptId &&
            typeof result.userCode === 'string' && result.userCode &&
            ['https://www.google.com', 'https://accounts.google.com'].includes(url.origin) && !url.username && !url.password) {
          return { ...result, verificationUrl: url.href };
        }
      } catch (_) {}
      if (result.attemptId) void driveDeviceRequest('cancel', { attemptId: result.attemptId });
      return { ok: false, reason: 'failed' };
    },
    async pollGoogleDriveSetup(attemptId) {
      const result = await driveDeviceRequest('poll', { attemptId });
      if (result.ok && result.status === 'connected') {
        if (refreshPending) await refreshPending;
        await refreshLocal();
      }
      return result;
    },
    cancelGoogleDriveSetup: attemptId => driveDeviceRequest('cancel', { attemptId }),
    listGoogleDriveFolders: () => driveRequest('folders'),
    createGoogleDriveFolder: name => driveRequest('folders', { method: 'POST', body: { name } }),
    async selectGoogleDriveFolder(id) {
      if (!canManage()) return { ok: false, reason: 'forbidden' };
      if (!real?.installed) return { ok: false, reason: 'drive-unavailable' };
      return writeLocal('admin/drive/folder', { id });
    },
    setRealUploadStatus(id, status) {
      if (!canManage()) return { ok: false, reason: 'forbidden' };
      if (!real?.installed && !remoteUploads.some(photo => photo.id === id)) return setUploadStatus(id, status);
      return writeLocal('admin/photos/' + encodeURIComponent(id) + '/status', { status });
    },
    isDestinationReady,
    isAlbumReady,
    getStorageLimitGb,
    testLocalDirectory,
    saveSettings(patch) {
      if (!canManage()) return { ok: false, reason: 'forbidden' };
      if (real?.installed && (Object.hasOwn(patch, 'connected') || Object.hasOwn(patch, 'folderId'))) {
        return { ok: false, reason: 'drive-unavailable' };
      }
      const state = read();
      const next = { ...state.settings, ...patch };
      if (!['drive', 'local'].includes(next.storageProvider) ||
          typeof next.collapseCompletedResponses !== 'boolean' ||
          !Number.isInteger(next.perGuestLimit) || next.perGuestLimit < 1 || next.perGuestLimit > 1000 ||
          !Number.isInteger(next.storageLimitGb) || next.storageLimitGb < 1 || next.storageLimitGb > 14 ||
          !Number.isInteger(next.localStorageLimitGb) || next.localStorageLimitGb < 1 || next.localStorageLimitGb > 10_000 ||
          (next.folderId && !folders.some(({ id }) => id === next.folderId))) {
        return { ok: false, reason: 'invalid' };
      }
      if (next.localDirectory !== '') {
        const result = testLocalDirectory(next.localDirectory);
        if (!result.ok) return result;
        next.localDirectory = result.directory;
      }
      state.settings = next;
      return save(state);
    },
    getUploads,
    getUploadCount(householdId) {
      return real
        ? remoteUploads.filter(photo => photo.householdId === householdId).length
        : getUploads(householdId).length;
    },
    getAlbum() {
      const settings = getSettings();
      if (!isAlbumReady(settings) || !settings.albumEnabled) return [];
      const uploads = invitationGuest ? remoteUploads.filter(({ id, src }) =>
        typeof id === 'string' && !!remoteHousehold &&
        src === `/photo-local/invitation/photos/${encodeURIComponent(id)}?household=${remoteHousehold.id}`)
        : previewAlbumOnly ? remoteUploads.filter(photo => photo.src) : getUploads();
      return uploads.filter(({ status, deletionPending }) => status === 'approved' && !deletionPending);
    },
    addUploads({ householdId, guestCount, files }) {
      if (real?.installed) return { ok: false, reason: 'closed' };
      const state = read();
      const { uploads } = state;
      const settings = getSettings();
      if (householdId !== household || !isDestinationReady(settings) || !settings.uploadsOpen) {
        return { ok: false, reason: 'closed' };
      }
      const count = uploads.filter((photo) => photo.householdId === householdId).length;
      if (!files.length || files.length + count > settings.perGuestLimit * guestCount) {
        return { ok: false, reason: 'limit' };
      }
      if (usedProviderBytes(uploads, settings.storageProvider) + usedBytes(files) > getStorageLimitGb(settings) * 1_000_000_000) {
        return { ok: false, reason: 'storage' };
      }
      const timestamp = new Date().toISOString();
      const sequence = state.householdSequence ?? count;
      state.householdSequence = sequence + files.length;
      const entries = files.map(({ size }, index) => ({
        ...pictures[(sequence + index) % pictures.length], size,
        id: `photo-${sequence + index + 1}`, householdId, householdName: 'Taylor household',
        takenAt: null, uploadedAt: timestamp, status: 'pending', storageProvider: settings.storageProvider,
      }));
      state.uploads.unshift(...entries);
      return save(state);
    },
    setUploadStatus,
    subscribe(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  };
})();
