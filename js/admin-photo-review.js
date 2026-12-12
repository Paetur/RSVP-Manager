(function () {
  "use strict";

  function create({ R, T, editable, photoSharing, photosHost, uploadButton, notice, announceActivity, announceReviewQueue,
    canStartReview, getActor = () => true, getHouseholdName, iconAction, getUploadItems = () => [],
    retryUploadItem, dismissUploadItem, getThumbnailJob = () => null, retryThumbnail }) {
    const tr = (key, params) => T(`interface.messages.photo_sharing_${key}`, params);
    const selected = new Set();
    const previewKey = "admin-photo-review-preview";
    const storageKey = "admin-photo-review-storage";
    const metadataKey = "admin-photo-review-metadata";
    const orderKey = "admin-photo-review-order";
    const providers = { disk: "Direct Disk", supabase: "Supabase", drive: "Google Drive" };
    const cleanupLabels = {
      disk: "storage_disk_cleanup_status", supabase: "move_cleanup_status", drive: "storage_drive_cleanup_status",
    };
    const requiredStatuses = { approve: "pending", hide: "approved", unhide: "hidden" };
    const reviewProgress = { approve: "review_approving", hide: "review_hiding", unhide: "review_unhiding" };
    const uploadStatus = {
      queued: "upload_queued", preparing: "upload_preparing", uploading: "upload_transferring",
      verifying: "upload_verifying", paused: "upload_paused", uploaded: "upload_uploaded", failed: "upload_failed_item",
    };
    const thumbnailStatus = { queued: "thumbnail_queued", building: "thumbnail_building", failed: "thumbnail_failed_item" };
    const reviewJobs = new Map();
    const previewImages = new Map();
    let reviewWorker = null, reviewActor = null;
    let previewActor, draggedPhotoId;
    let layout = "grid", grouping = "none", sort = "date", selecting = false;
    let visiblePhotos = [], checks = [], viewer, busy = false, confirming = false, disposed = false;
    const locked = () => busy || confirming || !canStartReview() || !getActor();

    function action(text, handler) {
      const button = R.dom("button", { class: "btn secondary", type: "button" }, text);
      button.addEventListener("click", handler);
      return button;
    }

    function deleteIcon(photo, handler) {
      const label = photo.deletePending ? tr("storage_retry_delete") : T("Delete");
      const button = iconAction("delete", label, null, false, "danger photo-review-delete");
      button.dataset.iconOnly = "";
      button.addEventListener("click", handler);
      return button;
    }

    function reviewIcon(name, handler, retry = false) {
      const glyph = { approve: "save", hide: "hide", unhide: "show" }[name];
      const style = name === "approve" ? "photo-review-approve" : "photo-review-visibility";
      const button = iconAction(glyph, tr(retry ? "review_retry" : name), null, false, style);
      button.dataset.iconOnly = "";
      button.addEventListener("click", handler);
      return button;
    }

    const selectMode = action(T("Select"), () => {
      if (locked() || !editable()) return;
      selecting = !selecting;
      if (!selecting) selected.clear();
      render();
    });
    selectMode.className = "invite-selection-toggle";
    selectMode.dataset.photoSelectionToggle = "";
    const selectionBar = R.dom("div", { class: "photo-sharing-bulk-bar" });
    const selectionInfo = R.dom("div", { class: "photo-sharing-bulk-selection" });
    const selectAll = R.dom("input", { type: "checkbox" });
    const selectAllLabel = R.dom("label", { class: "checkbox-label photo-review-select-all" });
    selectAllLabel.append(selectAll, R.dom("span", {}, T("Select all")));
    selectAll.addEventListener("change", () => changeSelection(visiblePhotos, selectAll.checked));
    const count = R.dom("output", { class: "bulk-invite-count" });
    count.setAttribute("aria-live", "polite");
    const clearSelection = action(T("Clear"), () => {
      if (locked()) return;
      selected.clear();
      renderSelection();
      selectAll.focus();
    });
    clearSelection.classList.add("photo-storage-clear");
    clearSelection.setAttribute("aria-label", tr("clear_selection"));
    clearSelection.title = tr("clear_selection");
    selectionInfo.append(selectAllLabel, count, clearSelection);
    const selectionActions = R.dom("div", { class: "photo-sharing-review-tools" });
    const selectionStatusActions = Object.keys(requiredStatuses).map(name => ({
      name,
      button: reviewIcon(name, () => queueReviews(name, chosenPhotos())),
    }));
    const quickActions = R.dom("div", { class: "photo-storage-quick-actions" });
    quickActions.setAttribute("role", "group");
    quickActions.setAttribute("aria-label", tr("storage_review_actions"));
    quickActions.append(...selectionStatusActions.map(({ button }) => button));
    const storageActions = R.dom("div", { class: "photo-storage-bar-menus" });
    const moveSelected = action(tr("storage_move_menu"), event => void openStorage("move", chosenPhotos(), event.currentTarget));
    const deleteSelected = action(tr("storage_delete_menu"), event => void openStorage("delete", chosenPhotos(), event.currentTarget));
    moveSelected.setAttribute("aria-haspopup", "dialog");
    deleteSelected.setAttribute("aria-haspopup", "dialog");
    storageActions.append(moveSelected, deleteSelected);
    selectionActions.append(quickActions, storageActions);
    selectionBar.append(selectionInfo, selectionActions);
    const header = R.dom("div", { class: "panel-heading invite-box-heading photo-review-browser-heading" });
    const headingHost = R.dom("div", { class: "invite-heading-title" });
    headingHost.append(R.dom("h2", {}, T("Photos")));
    const toolbar = R.dom("div", { class: "invite-heading-toolbar photo-review-toolbar" });
    const options = R.dom("div", { class: "invite-heading-options photo-review-toolbar-options" });
    const layoutToggle = iconAction("list", T("List view"), null, false, "photo-review-layout-toggle");
    const layoutGlyphs = {
      list: layoutToggle.firstElementChild,
      grid: iconAction("grid", T("Grid view"), null).firstElementChild,
    };
    layoutToggle.addEventListener("click", () => { layout = layout === "grid" ? "list" : "grid"; render(); });

    const groupMenu = window.RSVP_PHOTO_ALBUM.createGroupMenu({
      R, T, name: "photoReviewGrouping", className: "photo-review-group-menu",
      onChange: value => { grouping = value; render(); },
      options: [["none", "None"], ["household", "Household"], ["status", "Status"]], closeOnChange: true,
    });
    const sortMenu = window.RSVP_PHOTO_ALBUM.createGroupMenu({
      R, T, name: "photoReviewSorting", className: "photo-review-sort-menu",
      onChange: value => { sort = value; render(); }, heading: () => T("Sort by"),
      options: [["date", "Date/time"], ["none", "None"]], closeOnChange: true,
    });
    for (const menu of [groupMenu, sortMenu]) menu.node.setAttribute("name", "photoReviewMenu");
    const viewTools = R.dom("div", { class: "photo-review-view-tools" });
    viewTools.append(uploadButton, layoutToggle);
    options.append(groupMenu.node, sortMenu.node, selectMode, viewTools);
    const searchHost = R.dom("div", { class: "invite-heading-search photo-review-search" });
    const searchLabel = R.dom("label", { class: "search-label" });
    const search = R.dom("input", { type: "search", id: "adminPhotoSearch", placeholder: tr("search_photos") });
    searchLabel.append(R.dom("span", { class: "sr-only" }, tr("search_photos")), search);
    searchHost.append(searchLabel);
    search.addEventListener("input", render);
    toolbar.append(options, searchHost);
    header.append(headingHost, toolbar, selectionBar);
    const results = R.dom("div", { class: "photo-review-results" });
    results.id = "photoReviewResults";
    selectMode.setAttribute("aria-controls", results.id);
    layoutToggle.setAttribute("aria-controls", results.id);
    photosHost.append(header);
    if (notice) photosHost.append(notice);
    photosHost.append(results);
    window.RSVP_ADMIN_SEARCH.enhance({ R, T, iconAction, ids: [search.id] });

    function chosenPhotos() {
      return visiblePhotos.filter(photo => selected.has(photo.id));
    }

    function canChangeStorage(photo, kind, provider) {
      if (photoBusy(photo)) return false;
      if (kind === "delete") return true;
      if (photo.deletePending || !provider) return false;
      const settings = photoSharing.getSettings();
      if (provider === "disk" && !settings.directDisk) return false;
      if (provider === "drive" && !settings.hasDrive) return false;
      if (photo.storageProviders) {
        const cleanup = cleanupProviders(photo);
        if (cleanup.length) return kind === "remove" ? cleanup.length === 1 && cleanup.includes(provider) :
          photo.storageCleanupDestination === provider;
        const copies = photo.storageProviders;
        if (kind === "remove") return copies.includes(provider) && copies.length > 1;
        if (provider === "drive" && !copies.includes("drive") && !settings.driveFolder) return false;
        return copies.length > 0 && (copies.length > 1 || !copies.includes(provider));
      }
      const location = storageLocation(photo);
      if (photo.movePendingCleanup) return provider === (kind === "move" ? "drive" : "supabase");
      if (photo.driveCleanupPending) return provider === (kind === "move" ? "supabase" : "drive");
      if (provider === "disk") return kind === "move" && Boolean(location);
      if (!settings.hasDrive) return false;
      if (kind === "remove") return location === "supabase-and-drive";
      if (provider === "supabase") return location === "drive" || location === "supabase-and-drive";
      return location === "supabase-and-drive" || (location === "supabase" && Boolean(settings.driveFolder));
    }

    function updateCheck(field, candidates) {
      const photos = candidates.filter(photo => !photoBusy(photo));
      const matching = photos.filter(photo => selected.has(photo.id)).length;
      field.checked = photos.length > 0 && matching === photos.length;
      field.indeterminate = matching > 0 && matching < photos.length;
      field.disabled = locked() || !photos.length;
    }

    function renderSelection() {
      const available = editable() && Boolean(visiblePhotos.length);
      const photos = chosenPhotos();
      selectMode.hidden = !available;
      selectMode.disabled = locked();
      selectMode.textContent = T(selecting ? "Done" : "Select");
      selectMode.setAttribute("aria-pressed", String(selecting));
      selectionBar.hidden = !available || !selecting;
      count.textContent = T("{count} selected", { count: photos.length });
      clearSelection.disabled = locked() || !photos.length;
      for (const { button, name } of selectionStatusActions) {
        button.disabled = locked() || !photos.some(photo => reviewEligible(photo, name) && !photoBusy(photo));
      }
      moveSelected.disabled = locked() || !photos.some(photo => !photo.deletePending && !photoBusy(photo));
      deleteSelected.disabled = locked() || !photos.some(photo => !photoBusy(photo));
      updateCheck(selectAll, visiblePhotos);
      for (const { field, photos: candidates } of checks) updateCheck(field, candidates);
    }

    function changeSelection(photos, checked) {
      if (!editable() || locked() || !selecting) return;
      for (const photo of photos) {
        if (photoBusy(photo)) continue;
        if (checked) selected.add(photo.id);
        else selected.delete(photo.id);
      }
      renderSelection();
    }

    function checkbox(photos, label) {
      const field = R.dom("input", { type: "checkbox" });
      field.setAttribute("aria-label", label);
      field.addEventListener("change", () => changeSelection(photos, field.checked));
      checks.push({ field, photos });
      return field;
    }

    function storageChoice(name, value, label, hint, { checked = false, disabled = false, change }) {
      const option = R.dom("label", { class: "photo-storage-choice" });
      const input = R.dom("input", { type: "radio", name, value, disabled });
      input.checked = checked;
      input.addEventListener("change", () => { if (input.checked) change(value); });
      const copy = R.dom("span", { class: "photo-storage-choice-copy" });
      copy.append(R.dom("strong", {}, label), R.dom("small", {}, hint));
      option.append(input, copy);
      return option;
    }

    function chooseStorage(mode, photos, trigger, viewerDialog) {
      const moving = mode === "move";
      const dialog = window.RSVP_POPUPS.create(storageKey, {
        class: moving ? "photo-storage-dialog" : "photo-storage-dialog photo-sharing-delete-dialog",
      }, trigger);
      const title = R.dom("h2", { id: storageKey + "-title" }, tr(moving ? "storage_move_title" : "delete_photos"));
      const summary = R.dom("p", { class: "photo-storage-dialog-summary" },
        tr(moving ? "storage_move_description" : "storage_delete_description"));
      const picker = R.dom("fieldset", { class: "photo-storage-options" });
      const choices = R.dom("div", { class: "photo-storage-choices" });
      picker.append(R.dom("legend", {}, tr(moving ? "storage_destination" : "storage_copy")), choices);
      const footer = R.dom("div", { class: "form-actions" });
      const cancel = action(T("Cancel"), () => dialog.close());
      const apply = action("", () => {
        const candidates = eligible(provider);
        if (!candidates.length || !editable()) return;
        decision = { kind, provider, candidates };
        dialog.close();
      });
      footer.append(cancel, apply);
      let kind = moving ? "move" : "delete";
      let provider = null;
      let decision = null;
      const eligible = destination => photos.filter(photo => canChangeStorage(photo, kind, destination));

      function updateAction() {
        const label = kind === "delete" ? T("Delete") : tr(kind === "move" ? "storage_move" : "storage_remove_copy");
        apply.textContent = label;
        apply.setAttribute("aria-label", label);
        delete apply.dataset.deleteLabel;
        apply.className = kind === "move" ? "btn" : "btn danger";
        apply.disabled = !eligible(provider).length;
      }

      function renderProviders() {
        picker.hidden = kind === "delete";
        if (picker.hidden) return;
        choices.replaceChildren(...Object.entries(providers).map(([id, label]) => {
          const count = eligible(id).length;
          let hint;
          if (id === "disk" && !photoSharing.getSettings().directDisk) hint = tr("plan_disk_unavailable");
          else if (count) {
            hint = tr("storage_eligible", { count });
            if (kind === "remove") hint += " · " + tr("storage_remove_" + id + "_hint");
          }
          else if (id === "drive" && !photoSharing.getSettings().hasDrive) hint = tr("storage_drive_unavailable");
          else hint = tr(kind === "remove" ? "storage_remove_unavailable" : "storage_move_unavailable");
          return storageChoice(storageKey + "-provider", id, T(label), hint, {
            checked: provider === id, disabled: !count,
            change(value) {
              provider = value;
              updateAction();
            },
          });
        }));
      }

      dialog.setAttribute("aria-labelledby", title.id);
      dialog.append(title, summary);
      if (!moving) {
        const options = R.dom("fieldset", { class: "photo-storage-options" });
        const actions = R.dom("div", { class: "photo-storage-choices" });
        function change(value) {
          provider = null;
          kind = value;
          renderProviders();
          updateAction();
        }
        actions.append(
          storageChoice(storageKey + "-kind", "delete", tr("delete_photos"), tr("storage_delete_all_description"),
            { checked: true, change }),
          storageChoice(storageKey + "-kind", "remove", tr("storage_remove_option"), tr("storage_remove_description"),
            { disabled: photos.every(photo => photo.deletePending), change }),
        );
        options.append(R.dom("legend", {}, tr("storage_delete_option")), actions);
        dialog.append(options);
      }
      dialog.append(picker, footer);
      renderProviders();
      updateAction();
      return new Promise(resolve => {
        const dismiss = () => { if (dialog.open) dialog.close(); };
        viewerDialog?.addEventListener("close", dismiss);
        dialog.addEventListener("close", () => {
          viewerDialog?.removeEventListener("close", dismiss);
          resolve(viewerDialog && !viewerDialog.open ? null : decision);
        }, { once: true });
        dialog.openInline();
        cancel.focus({ preventScroll: true });
      });
    }

    async function openStorage(mode, photos, trigger, popup) {
      photos = photos.filter(photo => !photoBusy(photo));
      if (disposed || !editable() || locked() || !photos.length) return;
      confirming = true;
      let decision;
      try {
        const choice = chooseStorage(mode, photos, trigger, popup?.dialog);
        popup?.refresh();
        decision = await choice;
      } finally {
        confirming = false;
      }
      if (!decision || disposed || !editable() || !canStartReview()) {
        if (popup?.dialog.open) popup.refresh({ focusAction: "delete" });
        return;
      }
      const { kind, provider } = decision;
      const candidates = decision.candidates.filter(photo => !photoBusy(photo));
      if (!candidates.length) return;
      const label = provider ? T(providers[provider]) : "";
      const progressKey = { move: "storage_moving", remove: "storage_removing", delete: "activity_deleting" }[kind];
      const successKey = { move: "storage_moved", remove: "storage_removed", delete: "bulk_deleted" }[kind];
      await runBatch(candidates, trigger, popup, {
        progress: (current, total) => tr(progressKey, { current, total, provider: label }),
        success: count => tr(successKey, { count, provider: label }),
        pending: kind === "delete" ? "storage_delete_pending" : "storage_cleanup_pending",
        execute(ids, options) {
          if (kind === "move") return photoSharing.movePhotos(ids, provider, options);
          if (kind === "remove") return photoSharing.removePhotoCopies(ids, provider, options);
          return photoSharing.deletePhotos(ids, options);
        },
      });
    }

    function reviewEligible(photo, actionName) {
      return photo && !photo.deletePending && photo.status === requiredStatuses[actionName];
    }

    function hasQueuedReview(id) {
      const job = reviewJobs.get(id);
      return Boolean(job && job.state !== "retry");
    }

    function thumbnailPhase(photo) {
      return photo.deletePending ? null : getThumbnailJob(photo.id);
    }

    function photoBusy(photo) {
      const phase = thumbnailPhase(photo);
      return hasQueuedReview(photo.id) || phase === "queued" || phase === "building";
    }

    function reportReviewQueue() {
      const failed = [...reviewJobs.values()].filter(job => job.state === "retry").length;
      announceReviewQueue({ pending: reviewJobs.size - failed, failed });
    }

    function renderReviewQueue() {
      if (photosHost.getClientRects().length) render();
      reportReviewQueue();
    }

    function resetReviewQueue() {
      reviewWorker = reviewActor = null;
      if (!reviewJobs.size) return;
      reviewJobs.clear();
      reportReviewQueue();
    }

    function queueReviews(actionName, photos) {
      if (disposed || !editable() || locked()) return;
      const actor = getActor();
      if (actor !== reviewActor) {
        resetReviewQueue();
        reviewActor = actor;
      }
      const candidates = photos.filter(photo => reviewEligible(photo, actionName) && !photoBusy(photo));
      if (!candidates.length) return;
      for (const { id } of candidates) {
        reviewJobs.set(id, { actionName, state: "pending" });
        selected.delete(id);
      }
      renderReviewQueue();
      void drainReviews();
    }

    async function drainReviews() {
      if (reviewWorker) return;
      const worker = { actor: reviewActor };
      reviewWorker = worker;
      const shouldContinue = () => reviewWorker === worker && !disposed && editable() && getActor() === worker.actor;
      try {
        while (shouldContinue()) {
          const entry = [...reviewJobs].find(([, job]) => job.state === "pending");
          if (!entry) break;
          const [id, job] = entry;
          job.state = "running";
          let result;
          try {
            result = await photoSharing.reviewPhoto(job.actionName, id, { shouldContinue });
          } catch (_) {
            // Offer a retry when the result cannot be confirmed.
          }
          if (!shouldContinue()) break;
          if (result?.ok) reviewJobs.delete(id);
          else job.state = "retry";
          renderReviewQueue();
        }
      } finally {
        if (shouldContinue()) reviewWorker = null;
        else if (reviewWorker === worker) resetReviewQueue();
      }
    }

    async function runBatch(candidates, trigger, popup, { progress, success, pending, execute }) {
      busy = true;
      const onProgress = (current, total) => {
        const message = progress(current, total);
        announceActivity(message, false, true);
        popup?.announce(message);
      };
      onProgress(1, candidates.length);
      render();
      let completed = 0;
      let cleanup = 0;
      try {
        const results = await execute(candidates.map(photo => photo.id), {
          onProgress, shouldContinue: () => !disposed && editable(),
        });
        for (const result of results) {
          if (result.pendingCleanup) cleanup++;
          else if (result.ok) {
            completed++;
            selected.delete(result.id);
          }
        }
      } catch (_) {
        // The activity notice reports the incomplete batch.
      }
      if (disposed) return;
      busy = false;
      const failed = candidates.length - completed - cleanup;
      const messages = [];
      if (completed) messages.push(success(completed));
      if (cleanup) messages.push(tr(pending, { count: cleanup }));
      if (failed) messages.push(tr("bulk_failed", { count: failed }));
      const message = messages.join(" ");
      announceActivity(message, Boolean(failed || cleanup));
      popup?.announce(message, Boolean(failed || cleanup));
      render();
      if (popup) {
        if (popup.dialog.open) popup.refresh({ focusAction: trigger.dataset.photoReviewAction });
        return;
      }
      if (trigger.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
      else {
        const action = trigger.dataset.photoReviewAction;
        const replacement = action ? results.querySelector(`[data-photo-id="${CSS.escape(candidates[0].id)}"] ` +
          (action === "delete" ? ".photo-review-delete" : ".photo-review-visibility")) : null;
        (replacement || (!selectMode.hidden ? selectMode : layoutToggle)).focus({ preventScroll: true });
      }
    }

    function household(photo) {
      if (photo.householdName === null) return "";
      return photo.householdName || (photo.householdId && getHouseholdName?.(photo.householdId)) || "";
    }

    function statusLabel(photo) {
      if (photo.deletePending) return tr("delete_pending");
      if (photo.status === "approved") return T("Approved");
      if (photo.status === "hidden") return tr("review_hidden");
      return T("Pending");
    }

    function storageLocation(photo) {
      return photo.storageLocation || (photo.storageProvider === "drive" ? "drive" :
        photo.storageProvider === "local" ? "supabase" : "");
    }

    function cleanupProviders(photo) {
      if (photo.storageCleanupProviders?.length) return photo.storageCleanupProviders;
      if (photo.movePendingCleanup) return ["supabase"];
      if (photo.driveCleanupPending) return ["drive"];
      return [];
    }

    function storedProviders(photo) {
      if (photo.storageProviders) return photo.storageProviders;
      const location = storageLocation(photo);
      if (location === "supabase-and-drive") return ["supabase", "drive"];
      if (location === "local") return ["disk"];
      return location ? [location] : [];
    }

    function storage(photo) {
      const label = storedProviders(photo).map(provider => T(provider === "supabase" ? "Supabase Storage" : providers[provider]))
        .join(" + ") || "—";
      return [label, ...cleanupProviders(photo).map(provider => tr(cleanupLabels[provider]))].join(" · ");
    }

    function storageIndicators(photo) {
      const stored = storedProviders(photo);
      const cleanup = cleanupProviders(photo);
      const list = R.dom("ul", { class: "photo-review-storage" });
      list.setAttribute("role", "list");
      for (const [provider, label] of Object.entries(providers)) {
        const pending = cleanup.includes(provider);
        const present = stored.includes(provider) || pending;
        const item = R.dom("li");
        const indicator = R.dom("span", { class: "photo-review-storage-indicator" });
        indicator.setAttribute("role", "checkbox");
        indicator.setAttribute("aria-checked", String(present));
        indicator.setAttribute("aria-disabled", "true");
        const mark = R.dom("span", { class: "photo-review-storage-mark" }, present ? "✓" : "");
        mark.setAttribute("aria-hidden", "true");
        indicator.append(mark, R.dom("span", {}, T(label)));
        item.append(indicator);
        if (pending) item.append(R.dom("small", {}, tr(cleanupLabels[provider])));
        list.append(item);
      }
      return list;
    }

    function photoDate(photo) {
      return window.RSVP_PHOTO_ALBUM?.captureDateLabel(photo.takenAt, R, window.RSVP_I18N?.language) ?? "—";
    }

    function sections(photos) {
      const alphabet = new Intl.Collator(window.RSVP_I18N?.language, { numeric: true, sensitivity: "base" });
      const byName = (a, b) => alphabet.compare(a.name, b.name) || a.id.localeCompare(b.id);
      const ordered = [...photos];
      if (sort === "date") {
        const times = new Map(photos.map(photo => [photo.id, window.RSVP_PHOTO_ALBUM?.captureDate(photo.takenAt)?.time ?? -Infinity]));
        ordered.sort((a, b) => times.get(b.id) - times.get(a.id) || byName(a, b));
      } else {
        const positions = new Map((photoSharing.getManualOrder?.() || []).map((id, index) => [id, index]));
        const rank = photo => positions.get(photo.id) ?? Number.MAX_SAFE_INTEGER;
        ordered.sort((a, b) => rank(a) - rank(b));
      }
      if (grouping === "none") return [{ id: "all", label: "", photos: ordered }];
      const grouped = new Map();
      for (const photo of ordered) {
        const organizer = photo.householdId === null;
        const owner = household(photo);
        const id = grouping === "status" ? reviewStatus(photo) : photo.householdId || owner || (organizer ? "organizer" : "unknown");
        const label = grouping === "status" ? statusLabel(photo) : owner || T(organizer ? "Organizer" : "Unknown");
        if (!grouped.has(id)) grouped.set(id, {
          id, label, photos: [],
        });
        grouped.get(id).photos.push(photo);
      }
      if (grouping === "household") return [...grouped.values()].sort((a, b) => alphabet.compare(a.label, b.label));
      const order = ["delete-pending", "pending", "approved", "hidden"];
      return [...grouped.values()].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    }

    function createPreviewImage() {
      const image = R.dom("img");
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      let identity, source, fallback, usingFallback = false, failed = false;
      function load(url, alternate = false) {
        usingFallback = alternate;
        failed = false;
        image.src = url;
      }
      image.addEventListener("error", () => {
        const latest = usingFallback ? fallback : source;
        if (latest && image.src !== latest) load(latest, usingFallback);
        else if (!usingFallback && fallback) load(fallback, true);
        else failed = true;
      });
      return { image, update(photo) {
        source = photo.thumbnailSrc || photo.src;
        fallback = photo.thumbnailSrc && photo.src !== source ? photo.src : "";
        const identityOf = window.RSVP_PHOTO_ALBUM.adminMediaIdentity;
        const nextIdentity = identityOf(source) + "\n" + identityOf(fallback);
        if (identity !== nextIdentity) {
          identity = nextIdentity;
          load(source);
        } else if (failed) {
          const latest = usingFallback ? fallback : source;
          if (latest && image.src !== latest) load(latest, usingFallback);
        }
      } };
    }

    function preview(photo) {
      if (!photo.thumbnailSrc && !photo.src) return R.dom("span", { class: "photo-review-preview" }, "—");
      let previous = previewImages.get(photo.id);
      if (!previous) {
        previous = createPreviewImage();
        previewImages.set(photo.id, previous);
      }
      previous.update(photo);
      const { image } = previous;
      if (!photo.src) {
        const thumbnail = R.dom("span", { class: "photo-review-preview" });
        thumbnail.append(image);
        return thumbnail;
      }
      const open = action("", () => {
        const opened = window.RSVP_PHOTO_ALBUM?.openPhoto({
          R, T, photoId: photo.id, getPhotos: () => visiblePhotos, trigger: open, key: previewKey,
          allowDownload: true, preserveAdminImage: true,
          getReviewDetails: item => {
            const fields = reviewFields.map(([label, value]) => [label, value(item)]);
            if (item.comment) fields.push(["Comment", R.dom("span", { class: "photo-viewer-comment" }, item.comment)]);
            return fields;
          },
          getReviewActions: (item, popup) => actionsFor(item, popup),
        });
        if (!opened) return;
        viewer = opened;
        opened.dialog.addEventListener("close", () => {
          if (viewer === opened) viewer = null;
          if (!disposed && (!open.isConnected || opened.photoId !== photo.id)) {
            const replacement = results.querySelector(`[data-photo-id="${CSS.escape(opened.photoId)}"] button[data-photo-preview]`);
            (replacement || layoutToggle).focus({ preventScroll: true });
          }
        }, { once: true });
      });
      open.className = "photo-review-preview";
      open.dataset.photoPreview = "";
      open.title = T("Preview");
      open.setAttribute("aria-label", T("Preview") + " · " + photo.name);
      open.setAttribute("aria-haspopup", "dialog");
      open.append(image);
      return open;
    }

    function reviewStatus(photo) {
      return photo.deletePending ? "delete-pending" : photo.status;
    }

    function badge(photo) {
      const status = reviewStatus(photo);
      const job = reviewJobs.get(photo.id);
      const reviewing = hasQueuedReview(photo.id);
      const thumbnail = reviewing ? null : thumbnailPhase(photo);
      const label = reviewing ? tr(reviewProgress[job.actionName]) : thumbnail ? tr(thumbnailStatus[thumbnail]) :
        status === "hidden" ? T("Hidden") : statusLabel(photo);
      const node = R.dom("span", { class: "photo-review-status" }, label);
      node.dataset.status = thumbnail === "failed" ? "work-failed" : reviewing || thumbnail ? "review-pending" : status;
      if (thumbnail) node.dataset.thumbnailPhase = thumbnail;
      if (thumbnail !== "failed" || !editable() || !getActor() || !retryThumbnail) return node;
      const retry = action(tr("retry_thumbnail"), () => retryThumbnail(photo.id));
      retry.dataset.photoReviewAction = "retry-thumbnail";
      retry.classList.add("photo-review-work-action");
      const statusWithAction = R.dom("div", { class: "photo-review-work-status" });
      statusWithAction.append(node, retry);
      return statusWithAction;
    }

    function photoAction(photo, name, popup) {
      const run = event => void (name === "delete"
        ? openStorage("delete", [photo], event.currentTarget, popup)
        : queueReviews(name, [photo]));
      const retry = reviewJobs.get(photo.id)?.state === "retry" && name !== "delete";
      const button = name === "delete" ? deleteIcon(photo, run) : reviewIcon(name, run, retry);
      button.dataset.photoReviewAction = retry ? "retry-" + name : name;
      button.disabled = locked() || !editable() || photoBusy(photo);
      return button;
    }

    function canEditMetadata(photo) {
      return photo && photo.metadataRevision !== undefined && !photo.deletePending && !photoBusy(photo) &&
        editable() && !locked();
    }

    function openMetadata(photo, trigger, popup) {
      const popups = window.RSVP_POPUPS;
      if (!popup.dialog.open || !canEditMetadata(photo) || popups.get(metadataKey)) return;
      const actor = getActor();
      const dialog = popups.create(metadataKey, { class: "photo-review-metadata-popup" }, trigger);
      const title = R.dom("h2", { id: metadataKey + "-title" }, T("Edit photo details"));
      dialog.setAttribute("aria-labelledby", title.id);
      const form = R.dom("form");
      const fields = R.dom("div", { class: "form-grid photo-review-metadata-fields" });
      const taken = photo.takenAt?.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?/)?.[0] || "";
      const inputs = {
        householdName: R.dom("input", { type: "text", value: household(photo) }),
        guestName: R.dom("input", { type: "text", value: photo.guestName || "" }),
        takenAt: R.dom("input", { type: "datetime-local", value: taken, max: "9999-12-31T23:59:59" }),
        comment: R.dom("textarea"),
      };
      inputs.householdName.maxLength = inputs.guestName.maxLength = 120;
      inputs.takenAt.step = "1";
      inputs.comment.rows = 3;
      inputs.comment.maxLength = 1000;
      inputs.comment.value = photo.comment || "";
      for (const [name, label] of [["householdName", "Household"], ["guestName", "Guest"],
        ["takenAt", "Date taken"], ["comment", "Comment"]]) {
        const field = R.dom("label");
        if (name === "comment" || name === "takenAt") field.className = "photo-review-metadata-wide";
        field.append(R.dom("span", {}, T(label)), inputs[name]);
        fields.append(field);
      }
      const feedback = R.dom("p", { class: "micro photo-sharing-error photo-review-metadata-feedback" });
      feedback.setAttribute("role", "status");
      const footer = R.dom("div", { class: "form-actions" });
      const save = R.dom("button", { class: "btn", type: "submit", disabled: true }, T("Save"));
      const cancel = action(T("Cancel"), () => dialog.close());
      footer.append(save, cancel);
      form.append(fields, feedback, footer);
      dialog.append(title, form);

      function value(name, input) {
        const content = input.value.trim();
        if (name === "comment") return content;
        return name === "takenAt" && content.length === 16 ? content + ":00" : content || null;
      }

      const entries = Object.entries(inputs);
      const initial = Object.fromEntries(entries.map(([name, input]) => [name, value(name, input)]));
      let saving = false, stale = false;
      function patch() {
        const current = Object.fromEntries(entries.map(([name, input]) => [name, value(name, input)]));
        return Object.fromEntries(Object.entries(current).filter(([name, content]) => content !== initial[name]));
      }
      function update() {
        const dirty = Object.keys(patch()).length > 0;
        form.dataset.dirty = String(dirty);
        save.disabled = !dirty || !form.checkValidity() || saving || stale;
      }
      form.addEventListener("input", update);
      form.addEventListener("change", update);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        const current = photoSharing.getUploads().find(item => item.id === photo.id);
        if (save.disabled || !form.reportValidity() || disposed || getActor() !== actor) return;
        if (!canEditMetadata(current)) {
          feedback.textContent = T("Photo details could not be saved.");
          return;
        }
        const edits = patch();
        saving = true;
        form.setAttribute("aria-busy", "true");
        feedback.textContent = "";
        for (const input of Object.values(inputs)) input.disabled = true;
        cancel.disabled = true;
        update();
        let outcome;
        try {
          outcome = await photoSharing.editMetadata(photo.id, photo.metadataRevision, edits);
        } catch (_) {
          // Keep the draft available when the request fails.
        }
        if (!dialog.open || disposed || getActor() !== actor) return;
        if (outcome?.ok) { dialog.close(); return; }
        saving = false;
        stale = outcome?.reason === "metadata-conflict";
        form.removeAttribute("aria-busy");
        for (const input of Object.values(inputs)) input.disabled = false;
        cancel.disabled = false;
        feedback.textContent = T(stale ? "Photo details changed. Reopen the editor to review the latest details." :
          "Photo details could not be saved.");
        update();
        (save.disabled ? cancel : save).focus({ preventScroll: true });
      });
      const dismiss = () => { if (dialog.open) dialog.close(); };
      popup.dialog.addEventListener("close", dismiss);
      dialog.addEventListener("close", () => {
        popup.dialog.removeEventListener("close", dismiss);
        if (!disposed && popup.dialog.open) popup.refresh({ focusAction: "edit-metadata" });
      }, { once: true });
      dialog.openInline();
      inputs.householdName.focus({ preventScroll: true });
    }

    function actionsFor(photo, popup) {
      if (!editable()) return [];
      const stateAction = { pending: "approve", approved: "hide", hidden: "unhide" }[reviewStatus(photo)];
      const buttons = [];
      if (popup && photo.metadataRevision !== undefined && !photo.deletePending) {
        const edit = iconAction("edit", T("Edit photo details"), null, !canEditMetadata(photo), "photo-review-edit");
        edit.dataset.photoReviewAction = "edit-metadata";
        edit.setAttribute("aria-haspopup", "dialog");
        edit.addEventListener("click", () => {
          const current = photoSharing.getUploads().find(item => item.id === photo.id);
          if (current) openMetadata(current, edit, popup);
        });
        buttons.push(edit);
      }
      if (stateAction) buttons.push(photoAction(photo, stateAction, popup));
      buttons.push(photoAction(photo, "delete", popup));
      return buttons;
    }

    function reviewActions(photo) {
      const actions = R.dom("div", { class: "photo-review-row-actions" });
      actions.append(...actionsFor(photo));
      return actions;
    }

    function photoActions(photo) {
      if (!selecting) return reviewActions(photo);
      const selection = R.dom("div", { class: "photo-review-row-actions" });
      selection.append(checkbox([photo], T("Select") + " · " + photo.name));
      return selection;
    }

    function manualScope() {
      return sort === "none" && grouping === "none" && !search.value.trim() && !selecting && editable() &&
        Array.isArray(photoSharing.getManualOrder?.());
    }

    function orderNeighbors(photos) {
      const available = manualScope() ? photos.filter(photo => !photo.deletePending) : [];
      if (available.length < 2) return new Map();
      return new Map(available.map(({ id }, index) => [id, [available[index - 1], available[index + 1]]]));
    }

    function canMovePhoto(id, targetId) {
      if (disposed || locked() || !manualScope() || id === targetId) return false;
      const source = visiblePhotos.find(photo => photo.id === id);
      const target = visiblePhotos.find(photo => photo.id === targetId);
      return Boolean(source && target && !source.deletePending && !target.deletePending && !photoBusy(source) && !photoBusy(target));
    }

    async function movePhoto(id, targetId, after) {
      if (!canMovePhoto(id, targetId)) return;
      const actor = getActor();
      const error = T("Photo order could not be saved.");
      if (notice?.textContent === error) {
        notice.textContent = "";
        notice.classList.remove("photo-sharing-error");
      }
      busy = true;
      render();
      let result;
      try {
        result = await photoSharing.movePhoto(id, targetId, after);
      } catch (_) {
        // Keep the existing order if the request did not finish.
      }
      busy = false;
      if (disposed) return;
      if (!result?.ok && notice && getActor() === actor && editable()) {
        notice.textContent = error;
        notice.classList.add("photo-sharing-error");
      }
      render();
      const row = results.querySelector(`[data-photo-id="${CSS.escape(id)}"]`);
      if (getActor() === actor && (document.activeElement === document.body || row?.contains(document.activeElement)))
        row?.querySelector("[data-photo-order-grip]:enabled")?.focus({ preventScroll: true });
    }

    function dismissDropHint() {
      results.querySelector("[data-photo-drop]")?.removeAttribute("data-photo-drop");
    }

    function photoOrderGrip(photo, neighbors, row) {
      const [up, down] = neighbors;
      const moves = [["ArrowUp", "Move up", up, false], ["ArrowDown", "Move down", down, true]]
        .filter(([, , target]) => target);
      const label = T("Drag to reorder");
      const grip = R.dom("button", { type: "button", class: "overview-card-grip photo-review-order-grip", title: label }, "⠿");
      grip.dataset.photoOrderGrip = "";
      grip.setAttribute("aria-label", label);
      grip.setAttribute("aria-haspopup", "dialog");
      grip.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown");
      grip.disabled = locked() || photoBusy(photo);
      grip.draggable = !grip.disabled;
      grip.addEventListener("click", () => {
        const popups = window.RSVP_POPUPS;
        if (popups.get(orderKey) || !moves.some(([, , target]) => canMovePhoto(photo.id, target.id))) return;
        const dialog = popups.create(orderKey, { class: "photo-review-order-popup" }, grip);
        const title = R.dom("h2", { id: orderKey + "-title" }, T("Reorder photo"));
        const controls = R.dom("div", { class: "form-actions" });
        dialog.setAttribute("aria-labelledby", title.id);
        for (const [, title, target, after] of moves) {
          const button = action(T(title), () => { dialog.close(); void movePhoto(photo.id, target.id, after); });
          button.disabled = !canMovePhoto(photo.id, target.id);
          controls.append(button);
        }
        controls.append(action(T("Cancel"), () => dialog.close()));
        dialog.append(title, controls);
        dialog.openInline();
        controls.querySelector("button:enabled")?.focus({ preventScroll: true });
      });
      grip.addEventListener("keydown", event => {
        const move = moves.find(([key]) => key === event.key);
        if (!move) return;
        event.preventDefault();
        void movePhoto(photo.id, move[2].id, move[3]);
      });
      grip.addEventListener("dragstart", event => {
        if (locked() || !manualScope() || photoBusy(photo) || !event.dataTransfer) {
          event.preventDefault();
          return;
        }
        draggedPhotoId = photo.id;
        event.dataTransfer.setData("text/plain", photo.id);
        event.dataTransfer.effectAllowed = "move";
      });
      grip.addEventListener("dragend", () => {
        draggedPhotoId = undefined;
        dismissDropHint();
      });
      const after = event => {
        const bounds = row.getBoundingClientRect();
        if (layout === "list") return event.clientY >= bounds.top + bounds.height / 2;
        const right = event.clientX >= bounds.left + bounds.width / 2;
        return getComputedStyle(row).direction === "rtl" ? !right : right;
      };
      row.addEventListener("dragover", event => {
        if (!draggedPhotoId || !canMovePhoto(draggedPhotoId, photo.id)) return;
        event.preventDefault();
        dismissDropHint();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        row.dataset.photoDrop = after(event) ? "after" : "before";
      });
      row.addEventListener("dragleave", event => {
        if (!(event.relatedTarget instanceof Node) || !row.contains(event.relatedTarget)) row.removeAttribute("data-photo-drop");
      });
      row.addEventListener("drop", event => {
        const source = draggedPhotoId;
        if (!source || !canMovePhoto(source, photo.id)) return;
        event.preventDefault();
        draggedPhotoId = undefined;
        dismissDropHint();
        void movePhoto(source, photo.id, after(event));
      });
      return grip;
    }

    function gridPhotos(photos) {
      const items = R.dom("ul", { class: "photo-review-grid" });
      const neighbors = orderNeighbors(photos);
      for (const photo of photos) {
        const row = R.dom("li", { class: "photo-review-grid-item" });
        row.dataset.photoId = photo.id;
        const footer = R.dom("div", { class: "photo-review-card-footer" });
        footer.append(badge(photo));
        if (!selecting && editable()) footer.append(reviewActions(photo));
        if (neighbors.has(photo.id)) footer.append(photoOrderGrip(photo, neighbors.get(photo.id), row));
        row.append(preview(photo), footer);
        if (selecting) row.append(photoActions(photo));
        items.append(row);
      }
      return items;
    }

    function uploadLabel(upload) {
      return tr(uploadStatus[upload.phase], { current: upload.current, total: upload.total });
    }

    function uploadPreview(upload) {
      const container = R.dom("span", { class: "photo-review-preview" }, upload.previewUrl ? "" : "—");
      if (!upload.previewUrl) return container;
      const image = R.dom("img");
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.src = upload.previewUrl;
      container.append(image);
      return container;
    }

    function displayUploads(uploads) {
      const section = R.dom("section");
      section.dataset.photoGroup = "uploads";
      const heading = R.dom("div", { class: "photo-review-heading" });
      heading.append(R.dom("h3", {}, tr("uploads_heading")));
      const grid = layout === "grid";
      const items = R.dom("ul", { class: grid ? "photo-review-grid" : "photo-review-upload-list" });
      for (const upload of uploads) {
        const row = R.dom("li", { class: grid ? "photo-review-grid-item" : "photo-review-upload-row" });
        row.dataset.photoUpload = upload.id;
        row.dataset.uploadPhase = upload.phase;
        const preview = R.dom("div", { class: grid ? "" : "photo-review-list-preview" });
        preview.append(uploadPreview(upload));
        const details = R.dom("div", { class: "photo-review-upload-details" });
        details.append(R.dom("span", { class: "sr-only" }, upload.name));
        const label = uploadLabel(upload);
        const status = R.dom("span", { class: "photo-review-status" }, label);
        status.dataset.status = upload.phase === "failed" ? "work-failed" : "review-pending";
        details.append(status);
        if (upload.phase === "uploading") {
          const progress = R.dom("progress", { class: "photo-review-upload-progress", max: 100 });
          progress.setAttribute("aria-label", label + " · " + upload.name);
          if (Number.isFinite(upload.progress)) progress.value = Math.min(100, Math.max(0, upload.progress));
          details.append(progress);
        }
        if (upload.phase === "failed") {
          const actions = R.dom("div", { class: "photo-review-upload-actions" });
          for (const [key, handler] of [["retry_upload", retryUploadItem], ["dismiss_upload", dismissUploadItem]]) {
            if (!handler) continue;
            const control = action(tr(key), () => handler(upload.id));
            control.dataset.photoReviewAction = key;
            control.classList.add("photo-review-work-action");
            actions.append(control);
          }
          if (actions.childElementCount) details.append(actions);
        }
        row.append(preview, details);
        items.append(row);
      }
      section.append(heading, items);
      return section;
    }

    function searchable(value) {
      return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    }

    function matches(photo, tokens) {
      const text = searchable([photo.name, household(photo), photo.guestName, storage(photo), statusLabel(photo)].join(" "));
      return tokens.every(token => text.includes(token));
    }

    const reviewFields = [
      ["Household", photo => household(photo) || "—"],
      ["Guest", photo => photo.guestName || "—"],
      ["Date taken", photoDate],
      ["Storage", storageIndicators],
      ["Status", badge],
    ];

    function listPhotos(photos) {
      const neighbors = orderNeighbors(photos);
      const columns = [
        ["Thumb", (photo, row) => {
          const thumb = R.dom("div", { class: "photo-review-list-preview" });
          if (neighbors.has(photo.id)) thumb.append(photoOrderGrip(photo, neighbors.get(photo.id), row));
          thumb.append(preview(photo));
          return thumb;
        }],
        ...reviewFields,
      ];
      if (selecting || editable()) columns.push([selecting ? "Select" : "Action", photoActions]);
      const table = R.dom("table", { class: "photo-review-list" });
      table.classList.toggle("photo-review-list-editable", columns.length === 7);
      const header = table.createTHead().insertRow();
      for (const [label] of columns) {
        const cell = R.dom("th", {}, T(label));
        cell.scope = "col";
        header.append(cell);
      }
      const tbody = table.createTBody();
      for (const photo of photos) {
        const row = tbody.insertRow();
        row.dataset.photoId = photo.id;
        for (const [label, value] of columns) {
          const cell = row.insertCell();
          cell.dataset.label = T(label);
          cell.append(value(photo, row));
        }
      }
      const scroll = R.dom("div", { class: "photo-review-list-scroll" });
      scroll.append(table);
      return scroll;
    }

    function render() {
      if (disposed) return;
      if (reviewActor && getActor() !== reviewActor) resetReviewQueue();
      if (!editable()) {
        selecting = false;
        selected.clear();
        resetReviewQueue();
        window.RSVP_POPUPS.get(storageKey)?.close();
        window.RSVP_POPUPS.get(metadataKey)?.close();
        window.RSVP_POPUPS.get(orderKey)?.close();
      }
      const ready = photoSharing.isReady();
      const uploads = ready ? photoSharing.getUploads() : [];
      const tokens = searchable(search.value).trim().split(/\s+/).filter(Boolean);
      const photos = tokens.length ? uploads.filter(photo => matches(photo, tokens)) : uploads;
      const actor = getActor();
      if (actor !== previewActor) {
        previewActor = actor;
        draggedPhotoId = undefined;
        previewImages.clear();
        window.RSVP_POPUPS.get(orderKey)?.close();
        viewer?.dialog.close();
      }
      const uploadItems = editable() && getActor() ? getUploadItems() : [];
      const matchingUploads = tokens.length ? uploadItems.filter(upload => {
        const text = searchable(upload.name + " " + uploadLabel(upload));
        return tokens.every(token => text.includes(token));
      }) : uploadItems;
      const present = new Set(photos.map(photo => photo.id));
      for (const id of previewImages.keys()) if (!present.has(id)) previewImages.delete(id);
      if (ready) {
        for (const id of selected) if (!present.has(id)) selected.delete(id);
        let changed = false;
        for (const [id, job] of reviewJobs) {
          if (job.state !== "retry" || reviewEligible(uploads.find(photo => photo.id === id), job.actionName)) continue;
          reviewJobs.delete(id);
          changed = true;
        }
        if (changed) reportReviewQueue();
      }
      const groups = sections(photos);
      visiblePhotos = groups.flatMap(group => group.photos);
      const nextLayout = layout === "grid" ? "list" : "grid";
      const label = T(nextLayout === "grid" ? "Grid view" : "List view");
      layoutToggle.title = label;
      layoutToggle.setAttribute("aria-label", label);
      if (layoutToggle.firstElementChild !== layoutGlyphs[nextLayout])
        layoutToggle.replaceChildren(...(layoutGlyphs[nextLayout] ? [layoutGlyphs[nextLayout]] : []));
      groupMenu.render(grouping);
      sortMenu.render(sort);
      groupMenu.node.dataset.active = String(grouping !== "none");
      sortMenu.node.dataset.active = String(sort !== "date");
      checks = [];
      const content = [];
      if (matchingUploads.length) content.push(displayUploads(matchingUploads));
      for (const group of groups.filter(item => item.photos.length)) {
        const section = R.dom("section");
        section.dataset.photoGroup = group.id;
        if (group.label) {
          const groupHeader = R.dom("div", { class: "photo-review-heading" });
          groupHeader.append(R.dom("h3", {}, group.label));
          if (selecting) {
            const label = R.dom("label", { class: "photo-review-group-controls" });
            label.append(checkbox(group.photos, tr("select_group", { group: group.label })));
            groupHeader.append(label);
          }
          section.append(groupHeader);
        }
        section.append(layout === "grid" ? gridPhotos(group.photos) : listPhotos(group.photos));
        content.push(section);
      }
      if (!content.length) content.push(R.dom("p", { class: "muted" },
        ready ? tr(tokens.length ? "no_matches" : "no_uploads") : T("Photo sharing is unavailable.")));
      replaceResults(content);
      renderSelection();
      if (viewer?.dialog.open) viewer.refresh({ advanceOnRemoval: true });
    }

    function replaceResults(content) {
      const focus = document.activeElement;
      const previousRow = results.contains(focus) && focus.closest("[data-photo-id], [data-photo-upload]");
      const expandedScroll = new Map([...results.querySelectorAll(".photo-review-list-scroll")]
        .map(scroller => [scroller.parentElement.dataset.photoGroup, scroller.scrollLeft]));
      results.replaceChildren(...content);
      for (const scroller of results.querySelectorAll(".photo-review-list-scroll"))
        scroller.scrollLeft = expandedScroll.get(scroller.parentElement.dataset.photoGroup) || 0;
      if (!previousRow || document.activeElement !== document.body) return;
      const { photoId, photoUpload } = previousRow.dataset;
      const attribute = photoId == null ? "data-photo-upload" : "data-photo-id";
      const row = results.querySelector(`[${attribute}="${CSS.escape(photoId ?? photoUpload)}"]`);
      const actionName = focus.dataset.photoReviewAction;
      const selector = actionName ? `[data-photo-review-action="${actionName}"]` :
        focus.matches('input[type="checkbox"]') ? 'input[type="checkbox"]' :
          focus.hasAttribute("data-photo-order-grip") ? "[data-photo-order-grip]" : "[data-photo-preview]";
      const replacement = row?.querySelector(selector);
      const target = replacement && !replacement.disabled ? replacement : row?.querySelector("[data-photo-preview]");
      const fallback = photoUpload != null && !uploadButton.disabled ? uploadButton : layoutToggle;
      (target || fallback).focus({ preventScroll: true });
    }

    function clear() {
      disposed = true;
      resetReviewQueue();
      selected.clear();
      previewImages.clear();
      checks = visiblePhotos = [];
      window.RSVP_POPUPS?.get(storageKey)?.close();
      window.RSVP_POPUPS?.get(metadataKey)?.close();
      window.RSVP_POPUPS?.get(orderKey)?.close();
      viewer?.dialog.close();
      viewer = null;
      groupMenu.close();
      sortMenu.close();
      photosHost.replaceChildren();
    }

    return { render, clear, hasQueuedReview };
  }

  window.RSVP_ADMIN_PHOTO_REVIEW = Object.freeze({ create });
})();
