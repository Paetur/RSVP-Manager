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
  const guestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const modes = new Set(["supabase", "drive-copy", "drive-only"]);
  const storageLocations = new Set(["local", "supabase", "drive", "supabase-and-drive"]);
  const providers = ["disk", "supabase", "drive"];
  const approaches = ["keep", "copy-approval", "copy-upload", "move-approval"];
  const uploadTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
  const uploadExtensions = new Map([["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"]]);
  const uploadTypeAliases = new Map([["image/jpg", "image/jpeg"], ["image/pjpeg", "image/jpeg"], ["image/x-png", "image/png"]]);
  const heicTypes = new Set(["image/heic", "image/heif"]);
  const heicSequences = new Set(["image/heic-sequence", "image/heif-sequence"]);
  const heicExtensions = new Map([["heic", "image/heic"], ["heif", "image/heif"]]);
  const maxUploadBytes = 8 * 1024 * 1024;
  const uploadByteChoices = [2, 4, 6, 8].map(size => size * 1024 * 1024);
  const defaultUploadPreferences = Object.freeze({
    guestConcurrency: 2, maxBytes: maxUploadBytes, convertHeic: true, resizeOversized: true,
  });
  const maxFilesPerBatch = 50;
  const uploadConcurrencyChoices = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const defaultAutomaticConcurrency = 2;
  const uploadConcurrencyKey = "rsvp-photo-upload-concurrency";
  const fallbackUploadRetryDelay = 61000;
  const maxUploadRetryDelay = 120000;
  const maxUploadRetryPauses = 2;
  const bandwidthSampleBytes = 256 * 1024;
  const reviewStatuses = new Map([["approve", "approved"], ["hide", "hidden"], ["unhide", "approved"]]);
  const reasons = {
    conflict: "upload-conflict", forbidden: "closed", invalid_request: "invalid",
    invalid_photo: "invalid", limit_reached: "limit", photo_too_large: "size", metadata_conflict: "metadata-conflict",
    photo_not_pending: "photo_locked",
  };
  const empty = () => ({
    mode: "supabase", storagePlan: readPlan(null, "supabase"), uploadsOpen: false,
    uploadsBeforeRsvp: false, uploadsAfterRsvp: false,
    guestAlbumVisible: false, guestAlbumBeforeRsvp: false, guestAlbumAfterRsvp: false,
    maxPerHousehold: 0, driveFolder: null, uploadPreferences: defaultUploadPreferences,
  });
  const listeners = new Set();
  let invitation = null, state = null, pending = null, revision = 0, writes = 0, adminAccessVersion = 0;
  const uploadBatches = new Map();
  let uploading = false, testingBandwidth = false;
  let photoPreparation = Promise.resolve(), organizerUploadController = null;
  let uploadConcurrency = "auto";
  const providerConcurrency = new Map();
  const automaticConcurrency = new Map();
  if (!guest) {
    try {
      const stored = Number(window.localStorage.getItem(uploadConcurrencyKey));
      if (uploadConcurrencyChoices.includes(stored)) uploadConcurrency = stored;
      for (const provider of providers) {
        const saved = window.localStorage.getItem(`${uploadConcurrencyKey}-${provider}`);
        const value = saved === "auto" ? saved : Number(saved);
        if (value === "auto" || uploadConcurrencyChoices.includes(value)) providerConcurrency.set(provider, value);
        const measured = Number(window.localStorage.getItem(`${uploadConcurrencyKey}-recommendation-${provider}`));
        if (uploadConcurrencyChoices.includes(measured)) automaticConcurrency.set(provider, measured);
      }
    } catch (_) { /* This browser can still use the preference for this session. */ }
  }

  function getUploadConcurrency(provider = state?.settings.storagePlan.primary) {
    if (guest) return getSettings().uploadPreferences.guestConcurrency;
    const preference = getUploadConcurrencyPreference(provider);
    return preference === "auto" ? getAutomaticUploadConcurrency(provider) : preference;
  }

  function getUploadConcurrencyPreference(provider = state?.settings.storagePlan.primary) {
    return providerConcurrency.get(provider) ?? uploadConcurrency;
  }

  function getAutomaticUploadConcurrency(provider = state?.settings.storagePlan.primary) {
    return automaticConcurrency.get(provider) ?? defaultAutomaticConcurrency;
  }

  function setUploadConcurrency(value, provider) {
    if (guest || (value !== "auto" && !uploadConcurrencyChoices.includes(value)) ||
        (provider !== undefined && !providers.includes(provider))) return false;
    if (provider === undefined) uploadConcurrency = value;
    else providerConcurrency.set(provider, value);
    const key = provider === undefined ? uploadConcurrencyKey : `${uploadConcurrencyKey}-${provider}`;
    try { window.localStorage.setItem(key, String(value)); }
    catch (_) { /* Keep the selected value in this session. */ }
    return true;
  }

  function notify() {
    for (const listener of listeners) listener({ settingsChanged: true });
  }

  function formatUploadProgress({ percent, loadedBytes, totalBytes } = {}, language) {
    const locale = language || document.documentElement.lang || undefined;
    const percentage = Number.isFinite(percent) && percent >= 0 && percent <= 100
      ? new Intl.NumberFormat(locale, { style: "percent" }).format(percent / 100) : "";
    if (!Number.isSafeInteger(loadedBytes) || !Number.isSafeInteger(totalBytes) ||
        loadedBytes < 0 || totalBytes < 1 || loadedBytes > totalBytes) return { percent: percentage, bytes: "" };

    const unit = totalBytes >= 1024 ** 2 ? { size: 1024 ** 2, label: "MiB" } :
      totalBytes >= 1024 ? { size: 1024, label: "KiB" } : { size: 1, label: "B" };
    const fractionDigits = unit.size === 1 ? 0 : 1;
    const number = new Intl.NumberFormat(locale, {
      minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits,
    });
    const bytes = `${number.format(loadedBytes / unit.size)} / ${number.format(totalBytes / unit.size)} ${unit.label}`;
    return { percent: percentage, bytes };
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

  function readAlbums(settings) {
    const prefs = settings.albumPreferences;
    if (!prefs || typeof prefs !== "object") return {};
    const albumPreferences = {
      albumsEnabled: prefs.albumsEnabled === true, allowSuggestions: prefs.allowSuggestions === true,
      allowCaptions: prefs.allowCaptions === true, allowComments: prefs.allowComments === true,
      requireCommentApproval: prefs.requireCommentApproval !== false, showPhotographer: prefs.showPhotographer === true,
      allowDownloads: prefs.allowDownloads === true, highlightNew: prefs.highlightNew === true,
    };
    const { galleryDefaults, galleryOptions } = window.RSVP_PHOTO_ALBUM || {};
    let galleryPreferences;
    if (galleryOptions && settings.galleryPreferences) {
      galleryPreferences = { ...galleryDefaults, allow: settings.galleryPreferences.allow === true };
      for (const [key, options] of Object.entries(galleryOptions)) {
        const value = settings.galleryPreferences[key];
        if (typeof value === "string" && Object.hasOwn(options, value)) galleryPreferences[key] = value;
      }
    }
    const albums = (Array.isArray(settings.albums) ? settings.albums : [])
      .filter(album => typeof album?.id === "string" && typeof album.title === "string")
      .map(({ id, title, description, coverId, view, photoIds }) => ({
        id, title, description: typeof description === "string" ? description : "",
        coverId: typeof coverId === "string" ? coverId : null,
        ...(galleryPreferences && {
          photoIds: readManualOrder(photoIds) || [],
          view: {
            inherit: view?.inherit !== false, dates: view?.dates !== false,
            sort: view?.sort === "manual" || Object.hasOwn(galleryOptions.sort, view?.sort) ? view.sort : "taken",
            dir: view?.dir === "desc" ? "desc" : "asc",
          },
        }),
      }));
    return { albumPreferences, albums, galleryPreferences };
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
      approvedAt: typeof photo.approvedAt === "string" ? photo.approvedAt : null,
      albumIds: readManualOrder(photo.albumIds) || [],
      comment: typeof photo.comment === "string" ? photo.comment : "",
      comments: (Array.isArray(photo.comments) ? photo.comments : [])
        .filter(note => typeof note?.id === "string" && typeof note.text === "string" &&
          (!guest || note.status === undefined || note.status === "approved"))
        .map(({ id, text, createdAt, status }) => ({ id, text, createdAt, ...(!guest && { status }) })),
      storageProvider: photo.mode === "drive-only" ? "drive" : "local",
    };
    if (guest) return { ...record, attribution: readAttribution(photo.attribution || {}), downloadSrc: safeAssetUrl(photo.downloadUrl) };
    const storageLocation = storageLocations.has(photo.storageLocation) ? photo.storageLocation :
      photo.mode === "drive-only" ? "drive" : "supabase";
    const dimensions = [photo.width, photo.height].every(value => Number.isSafeInteger(value) && value > 0);
    return {
      ...record, storageLocation, movePendingCleanup: photo.movePendingCleanup === true,
      ...(Object.hasOwn(photo, "width") && {
        width: dimensions ? photo.width : null, height: dimensions ? photo.height : null,
      }),
      ...(Array.isArray(photo.storageProviders) && { storageProviders: providerList(photo.storageProviders) }),
      storageCleanupProviders: providerList(photo.storageCleanupProviders),
      storageCleanupDestination: providers.includes(photo.storageCleanupDestination) ? photo.storageCleanupDestination : null,
      driveCleanupPending: photo.driveCleanupPending === true, deletePending,
      householdId: typeof photo.householdId === "string" || photo.householdId === null ? photo.householdId : undefined,
      ...readAttribution(photo),
      metadataRevision: Number.isInteger(photo.metadataRevision) ? photo.metadataRevision : undefined,
      showCaption: photo.showCaption !== false,
      suggestedAlbumId: typeof photo.suggestedAlbumId === "string" ? photo.suggestedAlbumId : null,
      captureChecked: photo.captureChecked !== false,
    };
  }

  function readSettings(settings, remaining) {
    const uploadsOpen = settings.uploadsOpen === true;
    const albumVisible = settings.guestAlbumVisible === true;
    const preferences = settings.uploadPreferences;
    return {
      ...readAlbums(settings),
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
      uploadPreferences: Object.freeze({
        guestConcurrency: [1, 2, 3].includes(preferences?.guestConcurrency)
          ? preferences.guestConcurrency : defaultUploadPreferences.guestConcurrency,
        maxBytes: uploadByteChoices.includes(preferences?.maxBytes) ? preferences.maxBytes : maxUploadBytes,
        convertHeic: preferences?.convertHeic !== false,
        resizeOversized: preferences?.resizeOversized !== false,
      }),
    };
  }

  function readPhotographers(result) {
    const photographers = (guest && Array.isArray(result.photographers) ? result.photographers : [])
      .filter(person => person && typeof person.id === "string" && guestIdPattern.test(person.id) &&
        typeof person.name === "string" && person.name.trim())
      .map(({ id, name }) => ({ id, name }));
    const primaryGuestId = photographers.some(person => person.id === result.primaryGuestId) ? result.primaryGuestId : null;
    return { photographers, primaryGuestId };
  }

  function receive(result) {
    if (!result.ok || !modes.has(result.settings?.mode) || !Array.isArray(result.photos)) {
      state = null;
    } else {
      state = {
        receivedAt: Date.now(),
        settings: readSettings(result.settings, result.remaining),
        hasDrive: result.hasDrive === true,
        directDisk: typeof result.directDisk?.label === "string" && result.directDisk.label
          ? { label: result.directDisk.label } : null,
        photos: result.photos.map(readPhoto).filter(Boolean),
        remaining: Number.isSafeInteger(result.remaining) && result.remaining >= 0 ? result.remaining : 0,
        guestPhotographers: readPhotographers(result),
      };
      if (guest && invitation) invitation.allowanceSnapshot++;
    }
    notify();
  }

  function uploadRetryDelay(value) {
    const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
    return Number.isNaN(delay) ? fallbackUploadRetryDelay : Math.max(1000, delay);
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
        if (guest && response.status === 429 && (action === "reserve" || action === "finish")) {
          const retryAfter = response.headers.get("Retry-After");
          // Older servers also used limit_reached for throttled finish requests.
          if (reason !== "limit_reached" || retryAfter || action === "finish")
            return { ok: false, reason: "rate-limited", retryDelay: uploadRetryDelay(retryAfter) };
        }
        return { ok: false, reason: typeof reason === "string" ? reasons[reason] || reason :
          response.status === 401 || response.status === 403 ? "forbidden" : "failed",
          ...(guest && action === "state" && (response.status === 429 || response.status >= 500) && { temporary: true }) };
      }
      return result && typeof result === "object" ? { ...result, ok: true } : { ok: false, reason: "failed" };
    } catch (_) { return { ok: false, reason: "network" }; }
  }

  async function testBandwidth(provider, { shouldContinue = () => true, onProgress } = {}) {
    const accessVersion = adminAccessVersion;
    const active = () => accessVersion === adminAccessVersion && !uploading && shouldContinue();
    const results = [];
    const failed = reason => ({ ok: false, provider, reason, results });
    if (guest || !state || !state.settings.storagePlan.providers.includes(provider) || !active())
      return failed("closed");
    if (testingBandwidth) return failed("upload-conflict");

    testingBandwidth = true;
    try {
      const { data, error } = await R.getClient().auth.getSession();
      if (error || !data?.session?.access_token || !active()) return failed("closed");
      const url = new URL("/functions/v1/photo-sharing", apiOrigin);
      url.searchParams.set("bandwidth", provider);
      const headers = {
        apikey: apiKey, "Content-Type": "application/octet-stream", Authorization: "Bearer " + data.session.access_token,
      };
      const body = new Uint8Array(bandwidthSampleBytes);
      async function sample() {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 25000);
        try {
          const response = await fetch(url, {
            method: "POST", headers, body, cache: "no-store", credentials: "omit",
            redirect: "error", referrerPolicy: "no-referrer", signal: controller.signal,
          });
          const result = await response.json();
          if (response.ok && result?.ok === true && result.bytes === bandwidthSampleBytes) return null;
          return result?.error === "bandwidth_cleanup_failed" ? result.error : "failed";
        } catch (_) {
          return "network";
        } finally { clearTimeout(timeout); }
      }

      for (const concurrency of uploadConcurrencyChoices) {
        if (!active()) return failed("closed");
        onProgress?.({ concurrency });
        const start = performance.now();
        // Each round fills every connection once. Compare aggregate bytes per
        // second so different-sized waves can be compared without extra writes.
        const outcomes = await Promise.all(Array.from({ length: concurrency }, sample));
        const failure = outcomes.find(reason => reason === "bandwidth_cleanup_failed") || outcomes.find(Boolean);
        if (failure) return failed(failure);
        results.push({ concurrency, bytes: concurrency * bandwidthSampleBytes, durationMs: Math.max(1, performance.now() - start) });
        if (!active()) return failed("closed");
      }
      const throughput = result => result.bytes / result.durationMs;
      const fastest = Math.max(...results.map(throughput));
      const { concurrency: recommendation } = results.find(result => throughput(result) >= fastest * .9);
      automaticConcurrency.set(provider, recommendation);
      try { window.localStorage.setItem(`${uploadConcurrencyKey}-recommendation-${provider}`, String(recommendation)); }
      catch (_) { /* Auto still uses this result in the current session. */ }
      return { ok: true, recommendation, provider, results };
    } catch (_) {
      return failed("network");
    } finally { testingBandwidth = false; }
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

  async function manageGuestPhoto(action, { id, receiptToken, photographerId, caption }) {
    const current = invitation;
    if (!guest || !current || current.scope.preview || typeof id !== "string" || !guestIdPattern.test(id) ||
        typeof receiptToken !== "string" || !receiptToken || receiptToken.length > 512)
      return { ok: false, reason: "closed" };
    const edit = action === "guest-edit-photographer";
    if (edit && (typeof photographerId !== "string" || !guestIdPattern.test(photographerId)))
      return { ok: false, reason: "invalid" };
    const args = { id, receiptToken, ...(edit ? { photographerId } :
      action === "guest-edit-details" ? { caption } : { permanent: true }) };
    return write(async () => {
      let result = await request(action, args, current);
      // Receiving the original starts a thumbnail job that can briefly hold the photo lease.
      for (const delay of [250, 750, 1500]) {
        if (result.reason !== "upload-conflict" || invitation !== current) break;
        await new Promise(resolve => setTimeout(resolve, delay));
        result = await request(action, args, current);
      }
      return result;
    });
  }

  function applyAdminPhotoChange(action, args, applyResult) {
    if (guest) return Promise.resolve({ ok: false, reason: "closed" });
    const currentAccess = adminAccessVersion;
    const active = () => currentAccess === adminAccessVersion;
    return write(async () => {
      const result = await request(action, args, null, active);
      if (!active()) return { ok: false, reason: "closed" };
      if (result.ok && state && applyResult) {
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
          ...current, ...readAttribution(photo), comment: photo.comment, showCaption: photo.showCaption !== false,
          metadataRevision: photo.metadataRevision,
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

  async function reviewPhoto(action, id, { shouldContinue = () => true, expectedRevision } = {}) {
    const status = reviewStatuses.get(action);
    const accessVersion = adminAccessVersion;
    const active = () => accessVersion === adminAccessVersion && shouldContinue();
    if (guest || !status || !active()) return { ok: false };
    const args = { id, ...(action === "approve" && Number.isInteger(expectedRevision) && { expectedRevision }) };
    const result = await write(() => request(action, args, null, active));
    if (pending) await pending;
    if (!active()) return { ok: false };

    let photo = state?.photos.find(item => item.id === id);
    if (writes || !state) {
      // Another photo operation may still be writing. Verify this result without
      // replacing the full state that operation is about to refresh.
      const snapshot = await request("state", {}, null, active);
      if (!active()) return { ok: false };
      // A concurrent approval can update another row while this read is in flight.
      const current = state?.photos.find(item => item.id === id);
      if (photo !== current) {
        photo = current;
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

  function maintainPhotos(action, entries, { onProgress, onResult, shouldContinue = () => true } = {}) {
    return write(async () => {
      const results = [];
      for (const [index, entry] of entries.entries()) {
        if (!shouldContinue()) break;
        onProgress?.(index + 1, entries.length);
        let result = await request(action, entry, undefined, shouldContinue);
        if (action === "thumbnail-build") {
          // A fresh upload can already have a background thumbnail under its photo lease.
          for (const delay of [250, 750, 1500]) {
            if (result.reason !== "upload-conflict" || !shouldContinue()) break;
            await new Promise(resolve => setTimeout(resolve, delay));
            if (!shouldContinue()) break;
            result = await request(action, entry, undefined, shouldContinue);
          }
        }
        if (!shouldContinue()) break;
        const receipt = { ...result, id: entry.id };
        results.push(receipt);
        onResult?.(receipt, index);
      }
      return results;
    });
  }

  function recoverUploads({ shouldContinue = () => true } = {}) {
    const currentAccess = adminAccessVersion;
    const active = () => currentAccess === adminAccessVersion && shouldContinue();
    const counts = { recovered: 0, skipped: 0, failed: 0 };
    if (guest || !active()) return Promise.resolve({ ok: false, ...counts });
    return write(async () => {
      const seen = new Set();
      let cursor = null;
      do {
        const page = await request("recover-upload", cursor ? { cursor } : {}, null, active);
        if (!active() || !page.ok || !Object.keys(counts).every(key =>
          Number.isSafeInteger(page[key]) && page[key] >= 0)) return { ok: false, ...counts };
        for (const key of Object.keys(counts)) counts[key] += page[key];
        cursor = page.cursor ?? null;
        if (cursor !== null && (typeof cursor !== "string" || !cursor || seen.has(cursor)))
          return { ok: false, ...counts };
        seen.add(cursor);
      } while (cursor !== null);
      return { ok: true, ...counts };
    });
  }

  function changeInvitation(next) {
    invitation?.life.abort();
    invitation = next ? { ...next, life: new AbortController(), allowanceSnapshot: 0 } : null;
    revision++;
    pending = state = null;
    uploadBatches.clear();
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

  function readUploadType(file) {
    const extension = file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
    if (heicSequences.has(file.type)) return "image/heic";
    return !file.type || file.type === "application/octet-stream"
      ? uploadExtensions.get(extension) || heicExtensions.get(extension)
      : uploadTypeAliases.get(file.type) || file.type;
  }

  function prepareUploadFiles(fileList, available = maxFilesPerBatch) {
    const files = [];
    const limit = Math.max(0, Math.min(available, maxFilesPerBatch));
    const preferences = getSettings().uploadPreferences;
    let reason = null;
    for (const file of fileList) {
      const type = readUploadType(file);
      const convert = preferences.convertHeic && heicTypes.has(type);
      const oversized = file.size > preferences.maxBytes;
      if ((!uploadTypes.has(type) && !convert) || file.size < 12) reason ||= "invalid";
      else if (oversized && !convert && !preferences.resizeOversized) reason ||= "size";
      else if (files.length >= limit) reason ||= "limit";
      else files.push({ file, name: file.name, type, ...(convert || oversized ? { needsPreparation: true } : {}) });
    }
    return { files, reason };
  }

  function preparePhoto(file, preferences, signal) {
    const result = photoPreparation.then(() => {
      if (signal.aborted) return { reason: "closed" };
      return window.RSVP_PHOTO_PREPARATION?.prepare(file, { ...preferences, signal }) || { reason: "preparation" };
    }).catch(() => ({ reason: signal.aborted ? "closed" : "preparation" }));
    // Keep one decoder active even when several upload workers start together.
    photoPreparation = result.then(() => {});
    return result;
  }

  function transferWithProgress(xhr, url, file, headers, signal, onBytes) {
    return new Promise(resolve => {
      let settled = false, loaded = -1;
      const finish = result => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", abort);
        resolve(result);
      };
      const abort = () => {
        xhr.abort();
        finish(false);
      };
      const reportBytes = ({ lengthComputable, loaded: next, total }) => {
        if (settled || !lengthComputable || total !== file.size ||
            !Number.isSafeInteger(next) || next < 0 || next <= loaded || next > total) return;
        loaded = next;
        onBytes(loaded, total);
      };

      if (signal?.aborted) return finish(false);
      // Register the upload listeners before opening the request for browser compatibility.
      xhr.upload.addEventListener("progress", reportBytes);
      xhr.upload.addEventListener("load", reportBytes, { once: true });
      xhr.addEventListener("load", () => {
        // XHR follows redirects. Only accept the response from the reserved upload URL.
        if (xhr.responseURL !== url.href) return finish(null);
        finish(xhr.status >= 200 && xhr.status < 300);
      }, { once: true });
      for (const event of ["error", "abort", "timeout"])
        xhr.addEventListener(event, () => finish(false), { once: true });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        xhr.open("PUT", url.href);
        xhr.withCredentials = false;
        for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
        xhr.send(file);
      } catch (_) { finish(false); }
    });
  }

  async function transfer(reservation, file, type, signal, onBytes) {
    const supabase = reservation.uploadType === "supabase";
    const disk = reservation.uploadType === "disk";
    let url;
    if (supabase) {
      const { bucket, path, token } = reservation;
      if (bucket !== "rsvp-photos" || typeof token !== "string" || !token ||
          typeof path !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_./-]{0,299}$/.test(path) ||
          /(^|\/)\.{1,2}(\/|$)|\/\/|\/$/.test(path)) return null;
      url = new URL("/storage/v1/object/upload/sign/rsvp-photos/" + path, apiOrigin);
      url.searchParams.set("token", token);
    } else {
      if (reservation.method !== "PUT" || !(disk || reservation.uploadType === "drive") ||
          typeof reservation.uploadUrl !== "string") return null;
      try { url = new URL(reservation.uploadUrl, apiOrigin); }
      catch (_) { return null; }
      if (url.username || url.password || url.hash) return null;
      if (disk ? url.origin !== apiOrigin || url.pathname !== "/functions/v1/photo-sharing" ||
          !url.searchParams.get("upload") || url.searchParams.size !== 1 :
          url.origin !== "https://www.googleapis.com" || url.pathname !== "/upload/drive/v3/files" ||
          !url.searchParams.get("upload_id") || url.searchParams.get("uploadType") !== "resumable") return null;
    }

    const headers = { "Content-Type": type, ...((disk || supabase) && { apikey: apiKey }) };
    // Signed Storage already uses the SDK's same-origin credentials policy.
    // Keep Drive and Disk on fetch if XHR cannot omit same-origin cookies.
    const xhr = (supabase || url.origin !== window.location?.origin) && typeof window.XMLHttpRequest === "function"
      ? new window.XMLHttpRequest() : null;
    if (xhr?.upload?.addEventListener) return transferWithProgress(xhr, url, file, headers, signal, onBytes);
    if (supabase) {
      // The signed Storage client takes a multipart file's MIME type from the Blob.
      const body = file.type === type ? file : file.slice(0, file.size, type);
      const { error } = await R.getClient().storage.from(reservation.bucket)
        .uploadToSignedUrl(reservation.path, reservation.token, body, { contentType: type });
      return !error;
    }
    try {
      const response = await fetch(url, {
        method: "PUT", body: file, headers, signal,
        credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
      });
      return response.ok;
    } catch (_) { return false; }
  }

  function waitForUploadRetry(delay, signal) {
    if (signal.aborted) return Promise.resolve();
    return new Promise(resolve => {
      function finish() {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      }
      const timer = setTimeout(finish, delay);
      signal.addEventListener("abort", finish, { once: true });
    });
  }

  async function uploadFiles({ householdId, files, uploadId, retryIndex, photographerId, onProgress,
    onFilePrepared, onFileComplete, shouldContinue = () => true }) {
    const current = invitation;
    if (!shouldContinue() || (guest && (!current || current.scope.preview || current.scope.householdId !== householdId)))
      return { ok: false, reason: "closed" };
    if (uploading) return { ok: false, reason: "upload-conflict" };
    if (!Array.isArray(files) || !files.length || files.length > maxFilesPerBatch) return { ok: false, reason: "invalid" };
    if (guest && photographerId != null && (typeof photographerId !== "string" || !guestIdPattern.test(photographerId)))
      return { ok: false, reason: "invalid" };
    if (retryIndex !== undefined && (!Number.isInteger(retryIndex) || retryIndex < 0 || retryIndex >= files.length))
      return { ok: false, reason: "invalid" };
    const controller = guest ? null : new AbortController();
    const signal = guest ? current.life.signal : controller.signal;
    let attempt = uploadBatches.get(uploadId);
    if (!attempt || attempt.context !== current || attempt.files.length !== files.length ||
        attempt.files.some((entry, index) => entry.input !== (files[index].file || files[index]))) {
      if (!guest) uploadBatches.clear();
      attempt = { context: current, photographerId: guest ? photographerId : null, files: files.map(file => ({
        input: file.file || file, file: file.file || file, name: file.name, type: file.type,
      })) };
      uploadBatches.set(uploadId, attempt);
    }
    const indexes = [...attempt.files.keys()].filter(index =>
      !attempt.files[index].finished && (retryIndex === undefined || retryIndex === index));
    const continuing = () => !signal.aborted && uploadBatches.get(uploadId) === attempt &&
      (!guest || current === invitation) && shouldContinue();
    function report(callback, value) {
      if (!continuing() || typeof callback !== "function") return;
      try {
        callback(value);
      } catch (_) {
        // Progress feedback must not interrupt upload confirmation.
      }
    }
    const progress = (phase, index, details) => report(onProgress, {
      phase, index, current: index + 1, total: attempt.files.length, ...details,
    });

    let retryDelay, successfulRequests;
    async function uploadRequest(action, args) {
      if (retryDelay !== null) return { ok: false, reason: "rate-limited" };
      const result = await request(action, args, current, continuing);
      if (result.reason === "rate-limited") retryDelay = Math.max(retryDelay ?? 0, result.retryDelay);
      if (result.ok) successfulRequests++;
      return result;
    }

    async function uploadOne(entry, index) {
      if (!entry.reservation) {
        const preferences = getSettings().uploadPreferences;
        const heic = heicTypes.has(entry.type);
        if (!entry.prepared && (heic || entry.file.size > preferences.maxBytes)) {
          if (heic && !preferences.convertHeic) return "invalid";
          if (!heic && !preferences.resizeOversized) return "size";
          progress("processing", index);
          const prepared = await preparePhoto(entry.input, preferences, signal);
          if (!continuing()) return "closed";
          if (!prepared.file) return prepared.reason || "preparation";
          const type = readUploadType(prepared.file);
          if (!uploadTypes.has(type) || prepared.file.size < 12) return "preparation";
          if (prepared.file.size > preferences.maxBytes) return "size";
          if (type !== entry.type) {
            const extension = [...uploadExtensions].find(([, mime]) => mime === type)[0];
            entry.name = entry.name.replace(/\.[^.]+$/, "") + "." + extension;
          }
          entry.file = prepared.file;
          entry.type = type;
          entry.prepared = true;
          report(onFilePrepared, { index, ...prepared });
        }
        if (entry.file.size > preferences.maxBytes) return "size";
        progress("preparing", index);
        const reserved = await uploadRequest("reserve", {
          name: entry.name, type: entry.type, size: entry.file.size,
          ...(attempt.photographerId && { photographerId: attempt.photographerId }),
        });
        if (!continuing()) return "closed";
        if (!reserved.ok) return reserved.reason || "failed";
        if (typeof reserved.id !== "string") return "failed";
        entry.reservation = reserved;
        if (guest) entry.allowanceSnapshot = current.allowanceSnapshot;
      }
      if (!entry.transferred && !entry.finishPaused) {
        entry.byteProgress = null;
        progress("uploading", index);
        if (!continuing()) return "closed";
        let lastReportedAt = -Infinity;
        const transferred = await transfer(entry.reservation, entry.file, entry.type, signal, (loadedBytes, totalBytes) => {
          entry.byteProgress = { loadedBytes, totalBytes, percent: Math.floor(loadedBytes * 100 / totalBytes) };
          const now = performance.now();
          // Keep all measurements for verification but limit how often the UI repaints.
          if (loadedBytes === totalBytes || now - lastReportedAt >= 100) {
            lastReportedAt = now;
            progress("uploading", index, entry.byteProgress);
          }
        });
        if (!continuing()) return "closed";
        if (transferred === null || (!transferred && entry.reservation.uploadType !== "drive")) return "network";
        entry.transferred = transferred;
      }
      // A Drive PUT can commit even when the browser cannot read its response.
      // The Edge Function verifies the reserved file before adding it to RSVP.
      progress("verifying", index, entry.byteProgress);
      const result = await uploadRequest("finish", { id: entry.reservation.id });
      if (!continuing()) return "closed";
      entry.finishPaused = result.reason === "rate-limited";
      if (!result.ok) return result.reason || "failed";
      entry.finished = true;
      // The latest household snapshot counts open reservations too. Only charge
      // a new receipt locally if that snapshot did not already include its slot.
      if (guest && state?.remaining > 0 && entry.allowanceSnapshot === current.allowanceSnapshot) {
        state = { ...state, remaining: state.remaining - 1 };
        report(notify);
      }
      const receiptToken = guest && entry.reservation.receiptToken;
      report(onFileComplete, { index, id: entry.reservation.id, ...(typeof receiptToken === "string" && { receiptToken }) });
      return null;
    }

    organizerUploadController = controller;
    uploading = true;
    try {
      return await write(async () => {
        let queue = indexes, consecutivePauses = 0;
        while (queue.length && continuing()) {
          retryDelay = null;
          successfulRequests = 0;
          let next = 0;
          const paused = [];
          async function work() {
            while (retryDelay === null && continuing() && next < queue.length) {
              const index = queue[next++];
              const entry = attempt.files[index];
              try {
                entry.reason = await uploadOne(entry, index);
              } catch (_) {
                entry.reason = "network";
              }
              if (entry.reason === "rate-limited") paused.push(index);
              else if (entry.reason) progress("failed", index, { reason: entry.reason });
            }
          }
          await Promise.all(Array.from({ length: Math.min(getUploadConcurrency(), queue.length) }, work));
          if (retryDelay === null || !continuing()) break;
          // Drain in-flight work before waiting once for the whole batch. Resuming
          // keeps each successful reservation and PUT, so finish can retry on its own.
          queue = [...paused.sort((a, b) => a - b), ...queue.slice(next)];
          consecutivePauses = successfulRequests ? 1 : consecutivePauses + 1;
          if (consecutivePauses > maxUploadRetryPauses || retryDelay > maxUploadRetryDelay) {
            for (const index of queue) {
              attempt.files[index].reason = "rate-limited";
              progress("failed", index, { reason: "rate-limited" });
            }
            break;
          }
          for (const index of queue) progress("paused", index, attempt.files[index].byteProgress);
          await waitForUploadRetry(retryDelay, signal);
        }
        const count = attempt.files.filter(entry => entry.finished).length;
        if (!continuing()) return { ok: false, reason: "closed", count };
        if (count < attempt.files.length)
          return { ok: false, reason: attempt.files.find(entry => !entry.finished)?.reason || "failed", count };
        uploadBatches.delete(uploadId);
        return { ok: true, count };
      });
    } finally {
      organizerUploadController = null;
      uploading = false;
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
    organizerUploadController?.abort();
    pending = state = null;
    uploadBatches.clear();
    notify();
  });

  window.RSVP_PHOTO_SHARING = Object.freeze({
    get invitationScope() { return invitation?.scope; },
    activateInvitation,
    activatePreview,
    safeAssetUrl,
    refresh,
    refreshGalleryLinks() {
      // Signed guest URLs expire after five minutes. Avoid refetching a fresh collection on every open.
      if (guest && state && Date.now() - state.receivedAt >= 240000) return refresh();
    },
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
    get acceptTypes() {
      const types = [...uploadTypes, ...Array.from(uploadExtensions.keys(), extension => "." + extension)];
      if (getSettings().uploadPreferences.convertHeic) types.push(...heicTypes, ".heic", ".heif");
      return types.join(",");
    },
    maxFilesPerBatch,
    getUploadConcurrency,
    getUploadConcurrencyPreference,
    getAutomaticUploadConcurrency,
    setUploadConcurrency,
    testBandwidth,
    prepareUploadFiles,
    formatUploadProgress,
    getRemaining: () => state?.remaining ?? 0,
    getPhotographers: () => state?.guestPhotographers || { photographers: [], primaryGuestId: null },
    getAlbum: () => (state?.photos || []).filter(photo => photo.status === "approved" && !photo.deletePending),
    getUploads: () => state?.photos || [],
    getManualOrder: () => state?.settings?.manualOrder ?? null,
    uploadFiles,
    uploadOrganizerFiles: uploadFiles,
    releaseGuestUpload: id => { if (guest) uploadBatches.delete(id); },
    editGuestPhotographer: args => manageGuestPhoto("guest-edit-photographer", args),
    editGuestDetails: args => manageGuestPhoto("guest-edit-details", args),
    addPhotoComment: ({ id, text }) => mutate("add-comment", { id, text }),
    deleteGuestPhoto: args => manageGuestPhoto("guest-delete", args),
    saveRealSettings,
    saveAlbum: args => applyAdminPhotoChange("save-album", args),
    deleteAlbum: args => applyAdminPhotoChange("delete-album", args),
    moveAlbum: args => applyAdminPhotoChange("move-album", args),
    assignAlbums: args => applyAdminPhotoChange("assign-albums", args),
    moderateComment: args => applyAdminPhotoChange("moderate-comment", args),
    editMetadata,
    movePhoto,
    approve: id => mutate("approve", { id }),
    hide: id => mutate("hide", { id }),
    unhide: id => mutate("unhide", { id }),
    reviewPhoto,
    recoverUploads,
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
