(function () {
  "use strict";
  const R = window.RSVP;
  if (!R) return;

  const config = R.config();
  let apiOrigin, apiKey;
  try {
    apiOrigin = R.normalizeUrl(config.supabaseUrl, config);
    apiKey = R.validateKey(config.supabaseKey);
  } catch (_) { return; }

  const guest = document.documentElement.hasAttribute("data-guest-page");
  const modes = new Set(["supabase", "drive-copy", "drive-only"]);
  const storageLocations = new Set(["local", "supabase", "drive", "supabase-and-drive"]);
  const providers = ["disk", "supabase", "drive"];
  const approaches = ["keep", "copy-approval", "copy-upload", "move-approval"];
  const uploadTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
  const uploadExtensions = new Map([["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"]]);
  const uploadTypeAliases = new Map([["image/jpg", "image/jpeg"], ["image/pjpeg", "image/jpeg"], ["image/x-png", "image/png"]]);
  const maxUploadBytes = 8 * 1024 * 1024;
  const maxFilesPerBatch = 50;
  const reviewStatuses = new Map([["approve", "approved"], ["hide", "hidden"], ["unhide", "approved"]]);
  const reasons = {
    conflict: "upload-conflict", forbidden: "closed", invalid_request: "invalid",
    invalid_photo: "invalid", limit_reached: "limit", photo_too_large: "size", metadata_conflict: "metadata-conflict",
  };
  const empty = () => ({
    mode: "supabase", storagePlan: readPlan(null, "supabase"), uploadsOpen: false,
    uploadsBeforeRsvp: false, uploadsAfterRsvp: false,
    guestAlbumVisible: false, guestAlbumBeforeRsvp: false, guestAlbumAfterRsvp: false,
    maxPerHousehold: 0, driveFolder: null,
  });
  const listeners = new Set();
  let invitation = null, state = null, pending = null, revision = 0, writes = 0, adminAccessVersion = 0;
  let batch = null;

  function notify() {
    for (const listener of listeners) listener({ settingsChanged: true });
  }

  function safeAssetUrl(value) {
    if (typeof value !== "string" || !value) return "";
    try {
      const url = new URL(value, apiOrigin);
      if (url.origin === apiOrigin && !url.username && !url.password &&
          (url.pathname.startsWith("/storage/v1/object/sign/") ||
           /^\/functions\/v1\/photo-sharing(?:\/|$)/.test(url.pathname))) return url.href;
    } catch (_) {}
    return "";
  }

  function providerList(value) {
    return Array.isArray(value) ? providers.filter(provider => value.includes(provider)) : [];
  }

  function readPlan(plan, mode) {
    if (plan && approaches.includes(plan.approach)) {
      const enabled = providerList(plan.providers);
      const targets = providerList(plan.targets).filter(provider => provider !== plan.primary && enabled.includes(provider));
      if (enabled.includes(plan.primary) &&
          (plan.approach === "keep" ? !targets.length : plan.approach === "move-approval" ? targets.length === 1 : targets.length))
        return { providers: enabled, primary: plan.primary, approach: plan.approach, targets };
    }
    if (mode === "drive-copy")
      return { providers: ["supabase", "drive"], primary: "supabase", approach: "copy-approval", targets: ["drive"] };
    const primary = mode === "drive-only" ? "drive" : "supabase";
    return { providers: [primary], primary, approach: "keep", targets: [] };
  }

  function readAttribution(photo) {
    const text = value => typeof value === "string" || value === null ? value : undefined;
    return {
      householdName: text(photo.householdName), guestName: text(photo.guestName), takenAt: text(photo.takenAt),
    };
  }

  function readManualOrder(ids) {
    return Array.isArray(ids) && ids.every(id => typeof id === "string") ? ids : null;
  }

  function readPhoto(photo) {
    if (typeof photo?.id !== "string" || typeof photo.name !== "string" ||
        !["pending", "approved", "hidden"].includes(photo.status) ||
        (guest && (photo.status !== "approved" || photo.deletePending === true))) return null;
    const deletePending = photo.deletePending === true;
    const record = {
      id: photo.id, name: photo.name, status: photo.status,
      size: Number.isSafeInteger(photo.size) && photo.size >= 0 ? photo.size : 0,
      src: deletePending ? "" : safeAssetUrl(photo.url),
      thumbnailSrc: safeAssetUrl(photo.thumbnailUrl),
      source: photo.source,
      uploadedAt: photo.uploadedAt,
      storageProvider: photo.mode === "drive-only" ? "drive" : "local",
    };
    if (guest) return { ...record, attribution: readAttribution(photo.attribution || {}) };
    const storageLocation = storageLocations.has(photo.storageLocation) ? photo.storageLocation :
      photo.mode === "drive-only" ? "drive" : "supabase";
    return {
      ...record, storageLocation, movePendingCleanup: photo.movePendingCleanup === true,
      ...(Array.isArray(photo.storageProviders) && { storageProviders: providerList(photo.storageProviders) }),
      storageCleanupProviders: providerList(photo.storageCleanupProviders),
      storageCleanupDestination: providers.includes(photo.storageCleanupDestination) ? photo.storageCleanupDestination : null,
      driveCleanupPending: photo.driveCleanupPending === true, deletePending,
      householdId: typeof photo.householdId === "string" || photo.householdId === null ? photo.householdId : undefined,
      ...readAttribution(photo),
      metadataRevision: Number.isInteger(photo.metadataRevision) ? photo.metadataRevision : undefined,
      comment: typeof photo.comment === "string" ? photo.comment : "",
      captureChecked: photo.captureChecked !== false,
    };
  }

  function readSettings(settings, remaining) {
    const uploadsOpen = settings.uploadsOpen === true;
    const albumVisible = settings.guestAlbumVisible === true;
    return {
      mode: settings.mode,
      storagePlan: readPlan(settings.storagePlan, settings.mode),
      uploadsOpen,
      uploadsBeforeRsvp: typeof settings.uploadsBeforeRsvp === "boolean" ? settings.uploadsBeforeRsvp : uploadsOpen,
      uploadsAfterRsvp: typeof settings.uploadsAfterRsvp === "boolean" ? settings.uploadsAfterRsvp : uploadsOpen,
      manualOrder: guest ? null : readManualOrder(settings.manualOrder),
      guestAlbumVisible: albumVisible,
      guestAlbumBeforeRsvp: typeof settings.guestAlbumBeforeRsvp === "boolean" ? settings.guestAlbumBeforeRsvp : albumVisible,
      guestAlbumAfterRsvp: typeof settings.guestAlbumAfterRsvp === "boolean" ? settings.guestAlbumAfterRsvp : albumVisible,
      maxPerHousehold: Number.isSafeInteger(settings.maxPerHousehold) && settings.maxPerHousehold > 0
        ? settings.maxPerHousehold : Math.max(0, Number(remaining) || 0),
      driveFolder: typeof settings.driveFolder === "string" || typeof settings.driveFolder?.id === "string"
        ? settings.driveFolder : null,
    };
  }

  function receive(result) {
    if (!result.ok || !modes.has(result.settings?.mode) || !Array.isArray(result.photos)) {
      state = null;
    } else {
      state = {
        settings: readSettings(result.settings, result.remaining),
        hasDrive: result.hasDrive === true,
        directDisk: typeof result.directDisk?.label === "string" && result.directDisk.label
          ? { label: result.directDisk.label } : null,
        photos: result.photos.map(readPhoto).filter(Boolean),
        remaining: Number.isSafeInteger(result.remaining) && result.remaining >= 0 ? result.remaining : 0,
      };
    }
    notify();
  }

  async function request(action, args = {}, current = invitation, shouldContinue) {
    const preview = guest && current?.scope.preview === true;
    if (guest && (!current || current !== invitation || (preview && action !== "state")))
      return { ok: false, reason: "closed" };
    const headers = { apikey: apiKey, "Content-Type": "application/json" };
    try {
      if (!guest || preview) {
        const { data, error } = await R.getClient().auth.getSession();
        if ((preview && current !== invitation) || (shouldContinue && !shouldContinue()))
          return { ok: false, reason: "closed" };
        if (error || !data?.session?.access_token) return { ok: false, reason: "forbidden" };
        headers.Authorization = "Bearer " + data.session.access_token;
      }
      const body = preview ? { action: "preview-state", householdId: current.scope.householdId } :
        { action, ...args, ...(guest ? { code: current.code } : {}) };
      const response = await fetch(apiOrigin + "/functions/v1/photo-sharing", {
        method: "POST", headers, cache: "no-store", credentials: "omit",
        redirect: "error", referrerPolicy: "no-referrer", signal: current?.life.signal,
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null);
      if (guest && current !== invitation) return { ok: false, reason: "closed" };
      if (!response.ok || result?.ok === false) {
        const reason = result?.reason ?? result?.error;
        return { ok: false, reason: typeof reason === "string" ? reasons[reason] || reason :
          response.status === 401 || response.status === 403 ? "forbidden" : "failed",
          ...(guest && action === "state" && (response.status === 429 || response.status >= 500) && { temporary: true }) };
      }
      return result && typeof result === "object" ? { ...result, ok: true } : { ok: false, reason: "failed" };
    } catch (_) { return { ok: false, reason: "network" }; }
  }

  function refresh() {
    if ((guest && !invitation) || writes) return;
    if (pending) return pending;
    const context = invitation;
    const readRevision = revision;
    const operation = request("state", {}, context).then(result => {
      if (readRevision !== revision || context !== invitation) return;
      // A transient outage can interrupt refresh without changing guest access.
      if (guest && state && (result.temporary || result.reason === "network")) return;
      receive(result);
    }).finally(() => {
      if (pending === operation) pending = null;
    });
    pending = operation;
    return operation;
  }

  function rsvpSubmitted() {
    if (!guest || !invitation || invitation.scope.preview) return;
    // A photo state response that started before submission may use the old RSVP stage.
    revision++;
    pending = null;
    if (state && (state.settings.uploadsOpen || state.settings.guestAlbumVisible)) {
      state = { ...state, photos: [], settings: { ...state.settings, uploadsOpen: false, guestAlbumVisible: false } };
      notify();
    }
    void refresh();
  }

  async function write(work) {
    revision++;
    writes++;
    try { return await work(); }
    finally {
      writes--;
      if (pending) await pending;
      if (!writes) await refresh();
    }
  }

  async function mutate(action, args) {
    if (guest && invitation?.scope.preview) return { ok: false, reason: "closed" };
    return write(() => request(action, args));
  }

  function applyAdminPhotoChange(action, args, applyResult) {
    if (guest) return Promise.resolve({ ok: false, reason: "closed" });
    const currentAccess = adminAccessVersion;
    const active = () => currentAccess === adminAccessVersion;
    return write(async () => {
      const result = await request(action, args, null, active);
      if (!active()) return { ok: false, reason: "closed" };
      if (result.ok && state) {
        applyResult(result);
        notify();
      }
      return result;
    });
  }

  function editMetadata(id, expectedRevision, metadata) {
    return applyAdminPhotoChange("edit-metadata", { id, expectedRevision, metadata }, ({ photo }) => {
      if (photo?.id !== id || !Number.isInteger(photo.metadataRevision)) return;
      state = { ...state, photos: state.photos.map(current => current.id === id &&
        current.metadataRevision <= photo.metadataRevision ? {
          ...current, ...readAttribution(photo), comment: photo.comment, metadataRevision: photo.metadataRevision,
        } : current) };
    });
  }

  function movePhoto(id, targetId, after) {
    return applyAdminPhotoChange("move-photo", { id, targetId, after }, ({ manualOrder }) => {
      const order = readManualOrder(manualOrder);
      if (order) state = { ...state, settings: { ...state.settings, manualOrder: order } };
    });
  }

  function saveRealSettings(settings, { shouldContinue = () => true } = {}) {
    if (guest || !shouldContinue()) return { ok: false, reason: "closed" };
    return write(async () => {
      const result = await request("settings", { settings }, null, shouldContinue);
      if (result.ok && state && shouldContinue() && modes.has(result.settings?.mode)) {
        // A photo transfer can defer the full-state refresh until its own write finishes.
        state = { ...state, settings: readSettings(result.settings, state.remaining) };
        notify();
      }
      return result;
    });
  }

  async function reviewPhoto(action, id, { shouldContinue = () => true } = {}) {
    const status = reviewStatuses.get(action);
    if (guest || !status || !shouldContinue()) return { ok: false };
    const result = await write(() => request(action, { id }, null, shouldContinue));
    if (pending) await pending;
    if (!shouldContinue()) return { ok: false };

    let photo = state?.photos.find(item => item.id === id);
    if (writes || !state) {
      // Another photo operation may still be writing. Verify this result without
      // replacing the full state that operation is about to refresh.
      const before = state;
      const snapshot = await request("state", {}, null, shouldContinue);
      if (!shouldContinue()) return { ok: false };
      if (before !== state) {
        photo = state?.photos.find(item => item.id === id);
      } else if (snapshot.ok && Array.isArray(snapshot.photos)) {
        photo = readPhoto(snapshot.photos.find(item => item.id === id));
        if (state) {
          state = {
            ...state,
            photos: photo ? state.photos.map(item => item.id === id ? photo : item) :
              state.photos.filter(item => item.id !== id),
          };
          notify();
        } else if (!writes) {
          receive(snapshot);
        }
      }
    }
    if (photo?.status === status && !photo.deletePending) return { ok: true };
    return { ok: false, reason: result.reason || "failed" };
  }

  function maintainPhotos(action, entries, { onProgress, onResult, shouldContinue } = {}) {
    return write(async () => {
      const results = [];
      for (const [index, entry] of entries.entries()) {
        if (shouldContinue && !shouldContinue()) break;
        onProgress?.(index + 1, entries.length);
        const result = await request(action, entry, undefined, shouldContinue);
        if (shouldContinue && !shouldContinue()) break;
        const receipt = { ...result, id: entry.id };
        results.push(receipt);
        onResult?.(receipt, index);
      }
      return results;
    });
  }

  function changeInvitation(next) {
    invitation?.life.abort();
    invitation = next ? { ...next, life: new AbortController() } : null;
    revision++;
    pending = batch = state = null;
    notify();
    void refresh();
  }

  function activateInvitation(code, householdId) {
    if (!guest) return;
    const valid = typeof code === "string" && R.codePattern.test(code) &&
      typeof householdId === "string" && householdId.length > 0;
    if ((valid && invitation?.code === code && invitation.scope.householdId === householdId) ||
        (!valid && !invitation)) return;
    changeInvitation(valid ? { code, scope: Object.freeze({ householdId }) } : null);
  }

  function activatePreview(target) {
    if (!guest || !target || target === "landing" || R.guestPreviewTarget() !== target) return;
    const householdId = target === "sample" ? null : target;
    if (invitation?.scope.preview && invitation.scope.householdId === householdId) return;
    changeInvitation({ scope: Object.freeze({ preview: true, householdId }) });
  }

  function prepareUploadFiles(fileList, available = maxFilesPerBatch) {
    const files = [];
    const limit = Math.max(0, Math.min(available, maxFilesPerBatch));
    let reason = null;
    for (const file of fileList) {
      const extension = file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
      const type = !file.type || file.type === "application/octet-stream" ? uploadExtensions.get(extension) :
        uploadTypeAliases.get(file.type) || file.type;
      if (!uploadTypes.has(type) || file.size < 12) reason ||= "invalid";
      else if (file.size > maxUploadBytes) reason ||= "size";
      else if (files.length >= limit) reason ||= "limit";
      else files.push({ file, name: file.name, type });
    }
    return { files, reason };
  }

  async function transfer(reservation, file, type, current) {
    if (reservation.uploadType === "supabase" && reservation.bucket === "rsvp-photos" &&
        typeof reservation.path === "string" && typeof reservation.token === "string") {
      // The signed Storage client takes a multipart file's MIME type from the Blob.
      const body = file.type === type ? file : file.slice(0, file.size, type);
      const { error } = await R.getClient().storage.from(reservation.bucket)
        .uploadToSignedUrl(reservation.path, reservation.token, body, { contentType: type });
      return !error;
    }
    if (reservation.method !== "PUT" || !["drive", "disk"].includes(reservation.uploadType)) return null;
    const url = new URL(reservation.uploadUrl, apiOrigin);
    if (url.username || url.password || url.hash) return null;
    const disk = reservation.uploadType === "disk";
    if (disk ? url.origin !== apiOrigin || url.pathname !== "/functions/v1/photo-sharing" ||
        !url.searchParams.get("upload") || url.searchParams.size !== 1 :
        url.origin !== "https://www.googleapis.com" || url.pathname !== "/upload/drive/v3/files" ||
        !url.searchParams.get("upload_id") || url.searchParams.get("uploadType") !== "resumable") return null;
    try {
      const response = await fetch(url, {
        method: "PUT", body: file, headers: { "Content-Type": type, ...(disk && { apikey: apiKey }) },
        signal: current?.life.signal,
        credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
      });
      return response.ok;
    } catch (_) { return false; }
  }

  async function uploadFiles({ householdId, files, uploadId, onProgress, onFileComplete, shouldContinue = () => true }) {
    const current = invitation;
    if (!shouldContinue() || (guest && (!current || current.scope.preview || current.scope.householdId !== householdId)))
      return { ok: false, reason: "closed" };
    if (!Array.isArray(files) || !files.length || files.length > maxFilesPerBatch) return { ok: false, reason: "invalid" };
    if (!batch || batch.id !== uploadId || batch.context !== current ||
        batch.files.length !== files.length || batch.files.some((entry, index) => entry.file !== (files[index].file || files[index]))) {
      batch = { id: uploadId, context: current, files: files.map(file => ({
        file: file.file || file, name: file.name, type: file.type,
      })) };
    }
    const attempt = batch;
    const continuing = () => batch === attempt && (!guest || current === invitation) && shouldContinue();
    function report(callback, value) {
      if (!continuing() || typeof callback !== "function") return;
      try {
        callback(value);
      } catch (_) {
        // Progress feedback must not interrupt upload confirmation.
      }
    }
    const progress = (phase, index) => report(onProgress, { phase, current: index + 1, total: attempt.files.length });
    revision++;
    writes++;
    try {
      for (const [index, entry] of attempt.files.entries()) {
        if (entry.finished) continue;
        if (!continuing()) return { ok: false, reason: "closed" };
        if (!entry.reservation) {
          progress("preparing", index);
          const reserved = await request("reserve", { name: entry.name, type: entry.type, size: entry.file.size }, current, continuing);
          if (!continuing()) return { ok: false, reason: "closed" };
          if (!reserved.ok) return reserved;
          if (typeof reserved.id !== "string") return { ok: false, reason: "failed" };
          entry.reservation = reserved;
        }
        if (!entry.transferred) {
          progress("uploading", index);
          if (!continuing()) return { ok: false, reason: "closed" };
          const transferred = await transfer(entry.reservation, entry.file, entry.type, current);
          if (!continuing()) return { ok: false, reason: "closed" };
          if (transferred === null || (!transferred && entry.reservation.uploadType !== "drive"))
            return { ok: false, reason: "network" };
          entry.transferred = transferred;
        }
        // A Drive PUT can commit even when the browser cannot read its response.
        // The Edge Function verifies the reserved file before adding it to RSVP.
        progress("verifying", index);
        const result = await request("finish", { id: entry.reservation.id }, current, continuing);
        if (!continuing()) return { ok: false, reason: "closed" };
        if (!result.ok) return result;
        entry.finished = true;
        report(onFileComplete, { index, id: entry.reservation.id });
      }
      if (batch === attempt) batch = null;
      return { ok: true, count: attempt.files.length };
    } catch (_) { return { ok: false, reason: "network" }; }
    finally {
      writes--;
      if (pending) await pending;
      if (!writes) await refresh();
    }
  }

  function getSettings() {
    const settings = state?.settings || empty();
    return {
      ...settings,
      albumEnabled: settings.guestAlbumVisible,
      hasDrive: state?.hasDrive === true,
      directDisk: state?.directDisk || null,
    };
  }

  document.addEventListener("rsvp:admin-access-lost", () => {
    if (guest) {
      if (invitation?.scope.preview) changeInvitation(null);
      return;
    }
    revision++;
    adminAccessVersion++;
    pending = batch = state = null;
    notify();
  });

  window.RSVP_PHOTO_SHARING = Object.freeze({
    get invitationScope() { return invitation?.scope; },
    activateInvitation,
    activatePreview,
    safeAssetUrl,
    refresh,
    rsvpSubmitted,
    getSettings,
    getProviderStatus(provider, { check = false, shouldContinue } = {}) {
      return request("provider-status", { provider, ...(check && { check: true }) }, null, shouldContinue);
    },
    isReady: () => !!state,
    isDestinationReady(settings = getSettings()) {
      if (!state || guest) return !!state;
      const { primary, targets } = settings.storagePlan;
      return [primary, ...targets].every(provider => provider === "supabase" ||
        (provider === "disk" ? !!settings.directDisk : settings.hasDrive && !!settings.driveFolder));
    },
    isAlbumReady: () => !!state,
    acceptTypes: [...uploadTypes, ...Array.from(uploadExtensions.keys(), extension => "." + extension)].join(","),
    maxFilesPerBatch,
    prepareUploadFiles,
    getRemaining: () => state?.remaining ?? 0,
    getAlbum: () => (state?.photos || []).filter(photo => photo.status === "approved" && !photo.deletePending),
    getUploads: () => state?.photos || [],
    getManualOrder: () => state?.settings?.manualOrder ?? null,
    uploadFiles,
    uploadOrganizerFiles: uploadFiles,
    saveRealSettings,
    editMetadata,
    movePhoto,
    approve: id => mutate("approve", { id }),
    hide: id => mutate("hide", { id }),
    unhide: id => mutate("unhide", { id }),
    reviewPhoto,
    buildThumbnails: (ids, options) => maintainPhotos("thumbnail-build", ids.map(id => ({ id })), options),
    moveToGoogleDrive: (ids, options) => maintainPhotos("drive-move", ids.map(id => ({ id })), options),
    movePhotos: (ids, provider, options) => maintainPhotos("move-photos", ids.map(id => ({ id, provider })), options),
    removePhotoCopies: (ids, provider, options) => maintainPhotos("remove-copy", ids.map(id => ({ id, provider })), options),
    deletePhotos: (ids, options) => maintainPhotos("delete", ids.map(id => ({ id, permanent: true })), options),
    changeAlbumVisibility: (ids, visible, options) =>
      maintainPhotos(visible ? "unhide" : "hide", ids.map(id => ({ id })), options),
    scanGoogleDrive: () => request("drive-scan"),
    syncGoogleDrive: (entries, options) => maintainPhotos("drive-sync", entries, options),
    startGoogleDriveSetup: (clientId, clientSecret, { reconnect = false } = {}) =>
      request("drive-start", { clientId, clientSecret, ...(reconnect && { reconnect: true }) }),
    pollGoogleDriveSetup: () => request("drive-poll"),
    listGoogleDriveFolders: () => request("drive-folders"),
    createGoogleDriveFolder: name => request("drive-folder-create", { name }),
    selectGoogleDriveFolder: id => mutate("drive-folder-select", { id }),
    disconnectGoogleDrive: () => mutate("drive-disconnect"),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
})();
