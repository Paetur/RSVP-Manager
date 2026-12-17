(function () {
  "use strict";

  function create({ R, T, editable, photoSharing, photosHost, uploadButton, notice, activityHost, announceReviewQueue,
    announceStorageQueue = () => {},
    canStartReview, getActor = () => true, getHouseholdName, iconAction, getUploadItems = () => [],
    retryUploadItem, dismissUploadItem, getThumbnailJob = () => null, retryThumbnail, formatBytes,
    repairNotice, canStartRepair, repairPhotos,
    onColumnsChange = () => {} }) {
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
    const approvalStates = { pending: "queued", running: "approving", done: "approved", retry: "failed" };
    const concurrentApprovals = 3;
    const uploadStatus = {
      queued: "upload_queued", preparing: "upload_preparing", uploading: "upload_transferring",
      verifying: "upload_verifying", uploaded: "upload_uploaded", failed: "upload_failed_item",
    };
    const thumbnailStatus = { queued: "thumbnail_queued", building: "thumbnail_building", failed: "thumbnail_failed_item" };
    const storageProgress = { move: "storage_moving", "remove-copy": "storage_removing", delete: "activity_deleting" };
    const storageRetryStates = new Set(["failed", "cleanup-pending", "deletion-pending"]);
    const reviewJobs = new Map();
    const previewImages = new Map();
    const dateLabels = new Map();
    const uploadRows = new Map();
    const preferences = window.RSVP_ADMIN_PREFERENCES;
    const columnOptions = preferences.photoColumns;
    // Keep the saved column key when the section heading already identifies the household.
    const householdGroupColumns = columnOptions.map(column => column[0] === "household" ? ["household", "Guest"] : column);
    const statusGroupColumns = columnOptions.filter(([key]) => key !== "status");
    const screenOptions = [["phone", "Phone"], ["tablet", "Tablet"], ["desktop", "Desktop"]];
    const desktopScreen = matchMedia("(min-width: 1024px)");
    const tabletScreen = matchMedia("(min-width: 512px)");
    const screenSize = () => desktopScreen.matches ? "desktop" : tabletScreen.matches ? "tablet" : "phone";
    const photoViews = new Map();
    let automaticScreen = screenSize(), activeScreen = automaticScreen;
    let renderedColumnView, renderedColumnLanguage, renderedColumnOptions, columnMenu, visibleColumnSignature = "";
    let visibleColumns = [];
    let storageJobs = [], approvalBatches = [];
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

    const selectMode = iconAction("select", T("Select"), null, false, "photo-review-toolbar-action");
    selectMode.dataset.photoSelectionToggle = "";
    selectMode.addEventListener("click", () => {
      if (locked() || !editable()) return;
      selecting = !selecting;
      if (!selecting) selected.clear();
      render();
    });
    const repair = iconAction("repair", tr("repair_action"), null, false, "photo-review-toolbar-action");
    repair.dataset.photoRepair = "";
    repair.setAttribute("aria-haspopup", "dialog");
    repair.addEventListener("click", async () => {
      if (locked() || !canStartRepair()) return;
      const actor = getActor();
      confirming = true;
      let confirmed;
      try {
        confirmed = await window.RSVP_INLINE.confirm(tr("repair_description"), {
          action: tr("repair_action"), trigger: repair,
        });
      } finally {
        confirming = false;
      }
      if (confirmed && actor === getActor() && !locked() && canStartRepair()) void repairPhotos();
    });
    const selectionBar = R.dom("div", { class: "photo-sharing-bulk-bar" });
    const selectionControls = R.dom("div", { class: "photo-sharing-bulk-selection" });
    const selectAllText = T("Select all");
    const selectAll = R.dom("input", { type: "checkbox" });
    selectAll.setAttribute("aria-label", selectAllText);
    const selectAllLabel = R.dom("label", { class: "photo-review-select-all", title: selectAllText });
    selectAllLabel.append(selectAll);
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
    selectionControls.append(clearSelection, selectAllLabel);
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
    const albums = window.RSVP_ADMIN_PHOTO_ALBUMS.create({
      R, T, photoSharing, photosHost, editable, getActor, iconAction, photoBusy,
    });
    const assignSelected = action(T("Albums…"), event => {
      if (!locked()) albums.assign(chosenPhotos(), event.currentTarget);
    });
    const moveSelected = action(tr("storage_move_menu"), event => void openStorage("move", chosenPhotos(), event.currentTarget));
    const deleteSelected = action(tr("storage_delete_menu"), event => void openStorage("delete", chosenPhotos(), event.currentTarget));
    moveSelected.setAttribute("aria-haspopup", "dialog");
    deleteSelected.setAttribute("aria-haspopup", "dialog");
    assignSelected.setAttribute("aria-haspopup", "dialog");
    storageActions.append(assignSelected, moveSelected, deleteSelected);
    selectionActions.append(quickActions, storageActions, selectionControls);
    selectionBar.append(count, selectionActions);
    const header = R.dom("div", { class: "panel-heading photo-review-browser-heading" });
    const summary = R.dom("div", { class: "photo-review-count muted micro" });
    const toolbar = R.dom("div", { class: "photo-review-toolbar" });
    const options = R.dom("div", { class: "photo-review-toolbar-options" });
    const layoutToggle = iconAction("list", T("List view"), null, false, "photo-review-layout-toggle");
    const layoutGlyphs = {
      list: layoutToggle.firstElementChild,
      grid: iconAction("grid", T("Grid view"), null).firstElementChild,
    };
    layoutToggle.addEventListener("click", () => { layout = layout === "grid" ? "list" : "grid"; render(); });
    const columnMenuHost = R.dom("div", { class: "photo-review-column-host" });

    function reviewChoice({ name, className, heading, onChange, options }) {
      const menu = window.RSVP_PHOTO_ALBUM.createGroupMenu({
        R, T, name, className, heading, onChange, options, closeOnChange: true,
        selectionLabel(label, key) {
          // Use the direction after the date label. Custom translations without a separator stay intact.
          const direction = (key === "date" || key === "date-asc") && label.split(" · ")[1];
          return direction ? direction[0].toLocaleUpperCase(window.RSVP_I18N.language) + direction.slice(1) : label;
        },
      });
      menu.node.setAttribute("name", "photoReviewMenu");
      return menu;
    }

    const groupMenu = reviewChoice({
      name: "photoReviewGrouping", className: "photo-review-group-menu",
      onChange: value => { grouping = value; render(); },
      options: [["none", "None"], ["household", "Household"], ["status", "Status"], ["albums", "Albums"]],
    });
    const sortMenu = reviewChoice({
      name: "photoReviewSorting", className: "photo-review-sort-menu",
      onChange: value => { sort = value; render(); }, heading: () => T("Sort by"),
      options: [["date", "Date taken · newest first"], ["date-asc", "Date taken · oldest first"],
        ["name", "Name"], ["none", "None"]],
    });
    options.append(groupMenu.node, sortMenu.node, columnMenuHost);
    const filters = R.dom("div", { class: "photo-review-filters" });
    filters.append(summary, options);
    const toolbarActions = R.dom("div", { class: "photo-review-toolbar-actions" });
    toolbarActions.append(repair);
    const searchHost = R.dom("div", { class: "photo-review-search" });
    const searchLabel = R.dom("label", { class: "search-label" });
    const search = R.dom("input", { type: "search", id: "adminPhotoSearch", placeholder: tr("search_photos") });
    searchLabel.append(R.dom("span", { class: "sr-only" }, tr("search_photos")), search);
    searchHost.append(searchLabel);
    search.addEventListener("input", render);
    const viewTools = R.dom("div", { class: "photo-review-view-tools" });
    viewTools.append(uploadButton, layoutToggle, selectMode, searchHost);
    toolbar.append(filters, toolbarActions, viewTools);
    header.append(toolbar, selectionBar);
    const results = R.dom("div", { class: "photo-review-results" });
    results.id = "photoReviewResults";
    const uploadSection = R.dom("section");
    uploadSection.dataset.photoGroup = "uploads";
    const uploadHeading = R.dom("h3");
    const uploadHeader = R.dom("div", { class: "photo-review-heading" });
    uploadHeader.append(uploadHeading);
    const uploadList = R.dom("ul");
    uploadSection.append(uploadHeader, uploadList);
    const emptyMessage = R.dom("p", { class: "muted" });
    results.append(emptyMessage);
    selectMode.setAttribute("aria-controls", results.id);
    layoutToggle.setAttribute("aria-controls", results.id);
    photosHost.append(header);
    if (notice) photosHost.append(notice);
    if (repairNotice) photosHost.append(repairNotice);
    if (activityHost) photosHost.append(activityHost);
    photosHost.append(results);
    window.RSVP_ADMIN_SEARCH.enhance({ R, T, iconAction, ids: [search.id] });
    desktopScreen.addEventListener("change", refreshScreen);
    tabletScreen.addEventListener("change", refreshScreen);
    document.addEventListener("rsvp:photo-appearance", render);

    function refreshScreen() {
      if (layout === "list" && screenSize() !== automaticScreen) render();
    }

    function updateLastColumn(choices) {
      for (const button of columnMenu.querySelectorAll("button[data-value]")) {
        const required = choices.size === 1 && choices.has(button.dataset.value);
        button.disabled = required;
      }
    }

    function syncColumnMenu() {
      const screen = screenSize();
      if (screen !== automaticScreen) {
        automaticScreen = screen;
        activeScreen = screen;
      }
      const defaults = preferences.getPhotoProfile(activeScreen);
      const signature = defaults.join(",");
      let view = photoViews.get(activeScreen);
      if (view?.signature !== signature) {
        view = { signature, selected: new Set(defaults) };
        photoViews.set(activeScreen, view);
      }
      const options = grouping === "household" ? householdGroupColumns : grouping === "status" ? statusGroupColumns : columnOptions;
      visibleColumns = layout === "list" ? options.filter(([key]) => view.selected.has(key)) : [];
      columnMenuHost.hidden = layout !== "list";
      if (columnMenuHost.hidden) {
        if (columnMenu) columnMenu.open = false;
        return;
      }
      // A status-only profile still needs a column when the group heading supplies the status.
      if (!visibleColumns.length) visibleColumns = [options[0]];
      const language = window.RSVP_I18N.language;
      if (renderedColumnView === view && renderedColumnLanguage === language && renderedColumnOptions === options) return;
      const wasOpen = columnMenu?.open;
      const previousFocus = columnMenu?.contains(document.activeElement) ? document.activeElement : null;
      const presets = R.dom("fieldset", { class: "invite-layout-choices photo-review-screen-choices" });
      presets.append(R.dom("legend", { class: "sr-only" }, T("View")));
      for (const [key, label] of screenOptions) {
        const choice = R.dom("label", { class: "invite-layout-choice" });
        const input = R.dom("input", { type: "radio", name: "photoReviewProfile", value: key });
        input.checked = key === activeScreen;
        input.addEventListener("change", () => {
          if (!input.checked) return;
          activeScreen = key;
          render();
        });
        choice.append(input, R.dom("span", {}, T(label)));
        presets.append(choice);
      }
      const choices = new Set(visibleColumns.map(([key]) => key));
      columnMenu = window.RSVP_INLINE.multiChoice({
        R, T, label: "View", selected: choices, beforeOptions: presets,
        options: options.map(([key, label, secondary]) =>
          [key, secondary ? T(label) + " / " + T(secondary) : label]),
        onChange: () => {
          // Keep choices hidden by grouping so ungrouping restores the original preference.
          for (const [key] of options) {
            if (choices.has(key)) view.selected.add(key);
            else view.selected.delete(key);
          }
          updateLastColumn(choices);
          render();
        }, group: "photoReviewMenu",
        className: "photo-review-column-menu invite-toolbar-choice",
      });
      columnMenu.open = Boolean(wasOpen);
      columnMenuHost.replaceChildren(columnMenu);
      renderedColumnView = view;
      renderedColumnLanguage = language;
      renderedColumnOptions = options;
      updateLastColumn(choices);
      if (previousFocus) {
        const choice = previousFocus.dataset.value &&
          columnMenu.querySelector(`button[data-value="${CSS.escape(previousFocus.dataset.value)}"]:enabled`);
        const replacement = choice || columnMenu.querySelector(previousFocus.matches("input") ? "input:checked" : "summary");
        replacement?.focus({ preventScroll: true });
      }
    }

    function chosenPhotos() {
      return visiblePhotos.filter(photo => selected.has(photo.id));
    }

    function canChangeStorage(photo, kind, provider) {
      if (photoBusy(photo)) return false;
      if (kind === "delete") return true;
      if (photo.deletePending || !provider) return false;
      const settings = photoSharing.getSettings();
      if (kind === "move" && !settings.storagePlan.providers.includes(provider) && moveCleanupDestination(photo) !== provider) return false;
      if (provider === "disk" && !settings.directDisk) return false;
      if (provider === "drive" && !settings.hasDrive) return false;
      const cleanup = cleanupProviders(photo);
      if (cleanup.length) return kind === "remove" ? cleanup.length === 1 && cleanup.includes(provider) :
        moveCleanupDestination(photo) === provider;
      if (photo.storageProviders) {
        const copies = photo.storageProviders;
        if (kind === "remove") return copies.includes(provider) && copies.length > 1;
        if (provider === "drive" && !copies.includes("drive") && !settings.driveFolder) return false;
        return copies.length > 0 && (copies.length > 1 || !copies.includes(provider));
      }
      const location = storageLocation(photo);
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
      selectMode.title = T(selecting ? "Done" : "Select");
      selectMode.setAttribute("aria-label", selectMode.title);
      selectMode.setAttribute("aria-pressed", String(selecting));
      selectionBar.hidden = !available || !selecting;
      count.textContent = T("{count} selected", { count: photos.length });
      clearSelection.disabled = locked() || !photos.length;
      for (const { button, name } of selectionStatusActions) {
        button.disabled = locked() || !photos.some(photo => reviewEligible(photo, name) && !photoBusy(photo));
      }
      moveSelected.disabled = locked() || !photos.some(photo => !photo.deletePending && !photoBusy(photo));
      assignSelected.disabled = locked() || !photoSharing.getSettings().albumPreferences || !photos.length ||
        photos.some(photo => photo.deletePending || photoBusy(photo));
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
        const settings = photoSharing.getSettings();
        choices.replaceChildren(...Object.entries(providers).map(([id, label]) => {
          const count = eligible(id).length;
          let hint;
          if (kind === "move" && !settings.storagePlan.providers.includes(id) &&
              !photos.some(photo => moveCleanupDestination(photo) === id)) hint = tr("storage_move_disabled");
          else if (id === "disk" && !settings.directDisk) hint = tr("plan_disk_unavailable");
          else if (count) {
            hint = tr("storage_eligible", { count });
            if (kind === "remove") hint += " · " + tr("storage_remove_" + id + "_hint");
          }
          else if (id === "drive" && !settings.hasDrive) hint = tr("storage_drive_unavailable");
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
      const actor = getActor();
      confirming = true;
      let decision;
      try {
        const choice = chooseStorage(mode, photos, trigger, popup?.dialog);
        popup?.refresh();
        decision = await choice;
      } finally {
        confirming = false;
      }
      if (!decision || disposed || !editable() || !canStartReview() || actor !== getActor()) {
        if (popup?.dialog.open) popup.refresh({ focusAction: "delete" });
        return;
      }
      const { kind, provider } = decision;
      const candidates = decision.candidates.filter(photo => canChangeStorage(photo, kind, provider));
      if (!candidates.length) return;
      const job = {
        id: R.randomId(), actor, type: kind === "remove" ? "remove-copy" : kind, provider,
        items: candidates.map((photo, index) => {
          const pending = kind === "delete" ? photo.deletePending : cleanupProviders(photo).length;
          return {
            id: photo.id, label: tr("guest_session_photo", { number: index + 1 }), detail: household(photo),
            state: pending ? kind === "delete" ? "deletion-pending" : "cleanup-pending" : "queued",
          };
        }),
      };
      // A newer confirmed action supersedes an older retry for the same photo.
      const confirmed = new Set(job.items.map(item => item.id));
      for (const older of storageJobs) older.items = older.items.filter(item =>
        !confirmed.has(item.id) || !storageRetryStates.has(item.state));
      storageJobs.unshift(job);
      pruneStorageJobs();
      await runBatch(job, job.items, trigger, popup);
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

    function approvalBatchComplete(batch) {
      return batch.items.every(item => item.state === "done");
    }

    function pruneApprovalBatches() {
      // Keep active batches, retryable approvals and the most recent completed batch.
      let keptCompleted = false;
      approvalBatches = approvalBatches.filter(batch => {
        if (!batch.items.length) return false;
        if (!approvalBatchComplete(batch)) return true;
        if (keptCompleted) return false;
        keptCompleted = true;
        return true;
      });
    }

    function removeApprovalItem(item) {
      if (item?.batch) item.batch.items = item.batch.items.filter(candidate => candidate !== item);
    }

    function retryApproval(item) {
      if (getActor() !== reviewActor || reviewJobs.get(item.id) !== item || item.state !== "retry") return;
      const photo = photoSharing.getUploads().find(candidate => candidate.id === item.id);
      if (photo && item.expectedRevision === photo.metadataRevision) queueReviews("approve", [photo]);
    }

    function getApprovalActivity() {
      if (!reviewActor || getActor() !== reviewActor) return [];
      return approvalBatches.map(batch => ({
        id: batch.id, type: "approve",
        running: batch.items.some(item => item.state === "pending" || item.state === "running"),
        items: batch.items.map(item => ({
          id: item.id, label: item.label, detail: item.detail, state: approvalStates[item.state],
          ...(item.state === "retry" && !locked() && photoSharing.getUploads().some(photo =>
            photo.id === item.id && item.expectedRevision === photo.metadataRevision) && { retry: () => retryApproval(item) }),
        })),
      }));
    }

    function renderReviewQueue() {
      if (photosHost.getClientRects().length) render();
      reportReviewQueue();
    }

    function resetReviewQueue() {
      reviewWorker = reviewActor = null;
      if (!reviewJobs.size && !approvalBatches.length) return;
      reviewJobs.clear();
      approvalBatches = [];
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
      const batch = actionName === "approve" ? { id: R.randomId(), items: [] } : null;
      for (const photo of candidates) {
        const { id } = photo;
        const previous = reviewJobs.get(id);
        if (previous?.actionName === actionName) {
          previous.state = "pending";
          if (batch) previous.expectedRevision = photo.metadataRevision;
        } else {
          removeApprovalItem(previous);
          const job = { actionName, state: "pending" };
          if (batch) {
            const label = tr("guest_session_photo", { number: batch.items.length + 1 });
            Object.assign(job, { id, batch, label, detail: household(photo), expectedRevision: photo.metadataRevision });
            batch.items.push(job);
          }
          reviewJobs.set(id, job);
        }
        selected.delete(id);
      }
      if (batch?.items.length) approvalBatches.unshift(batch);
      pruneApprovalBatches();
      renderReviewQueue();
      drainReviews();
    }

    function reviewActive(worker) {
      return reviewWorker === worker && !disposed && editable() && getActor() === worker.actor;
    }

    function drainReviews() {
      const worker = reviewWorker ||= { actor: reviewActor, running: 0, approving: false };
      if (!reviewActive(worker)) {
        resetReviewQueue();
        return;
      }
      let approvalStarted = false;
      for (const [id, job] of reviewJobs) {
        if (job.state !== "pending") continue;
        const approval = job.actionName === "approve";
        // Visibility changes retain their order and run after in-flight approvals.
        if (worker.running >= concurrentApprovals || (worker.running && (!approval || !worker.approving))) break;
        job.state = "running";
        worker.running++;
        worker.approving = approval;
        approvalStarted ||= approval;
        void finishReview(worker, id, job);
      }
      if (!worker.running) reviewWorker = null;
      if (approvalStarted) reportReviewQueue();
    }

    async function finishReview(worker, id, job) {
      const shouldContinue = () => reviewActive(worker);
      let result;
      try {
        result = await photoSharing.reviewPhoto(job.actionName, id, { shouldContinue, expectedRevision: job.expectedRevision });
      } catch (_) {
        // Offer a retry when the result cannot be confirmed.
      }
      if (!shouldContinue()) {
        if (reviewWorker === worker) resetReviewQueue();
        return;
      }
      worker.running--;
      job.state = result?.ok ? "done" : "retry";
      if (result?.ok) reviewJobs.delete(id);
      if (job.batch) pruneApprovalBatches();
      try {
        renderReviewQueue();
      } finally {
        if (reviewWorker === worker) drainReviews();
      }
    }

    function completeStorageState(job) {
      return job.type === "move" ? "moved" : "deleted";
    }

    function storageJobComplete(job) {
      // A batch can have all receipts while its final refresh is still running.
      return !job.running && job.items.every(item => item.state === completeStorageState(job));
    }

    function pruneStorageJobs() {
      // Keep retryable jobs and the most recent completed job for each operation.
      const completed = new Set();
      storageJobs = storageJobs.filter(job => {
        if (!job.items.length) return false;
        if (!storageJobComplete(job)) return true;
        if (completed.has(job.type)) return false;
        completed.add(job.type);
        return true;
      });
    }

    function getStorageActivity() {
      const actor = getActor();
      let pending = 0, failed = 0;
      const jobs = storageJobs.filter(job => job.actor === actor).map(job => ({
        id: job.id, type: job.type, provider: job.provider, running: Boolean(job.running),
        items: job.items.map(item => {
          const retryable = storageRetryStates.has(item.state);
          if (retryable) failed++;
          else if (item.state !== completeStorageState(job)) pending++;
          return { ...item, ...(retryable && !locked() && canRetryStorage(job, item) && { retry: () => retryStorageItem(job, item) }) };
        }),
      }));
      return { pending, failed, jobs };
    }

    function canRetryStorage(job, item) {
      if (job.type !== "move" || photoSharing.getSettings().storagePlan.providers.includes(job.provider)) return true;
      const photo = photoSharing.getUploads().find(candidate => candidate.id === item.id);
      return moveCleanupDestination(photo) === job.provider;
    }

    function retryStorageItem(job, item) {
      if (disposed || !editable() || locked() || job.actor !== getActor() ||
          !storageJobs.includes(job) || !job.items.includes(item) || !storageRetryStates.has(item.state) || !canRetryStorage(job, item)) return;
      const photo = photoSharing.getUploads().find(candidate => candidate.id === item.id);
      if (photo && photoBusy(photo)) return;
      void runBatch(job, [item]);
    }

    async function runBatch(job, items, trigger, popup) {
      busy = true;
      job.running = true;
      const { type, provider } = job;
      const label = provider ? T(providers[provider]) : "";
      const cleanupState = type === "delete" ? "deletion-pending" : "cleanup-pending";
      const completeState = completeStorageState(job);
      const cleanupRetry = new Set(items.filter(item => item.state === cleanupState));
      const shouldContinue = () => !disposed && editable() && canStartReview() &&
        getActor() === job.actor && storageJobs.includes(job);
      const onProgress = (current, total) => {
        const item = items[current - 1];
        item.state = type !== "delete" && cleanupRetry.has(item) ? "cleaning" : type === "move" ? "moving" : "deleting";
        announceStorageQueue();
        if (popup?.dialog.open) popup.announce(tr(storageProgress[type], { current, total, provider: label }));
      };
      for (const item of items) item.state = "queued";
      announceStorageQueue(true);
      render();
      try {
        const ids = items.map(item => item.id);
        const options = { onProgress, shouldContinue, onResult(result, index) {
          if (!shouldContinue()) return;
          const item = items[index];
          const pending = result.pendingCleanup || !result.ok && cleanupRetry.has(item);
          item.state = pending ? cleanupState : result.ok ? completeState : "failed";
          if (item.state === completeState) selected.delete(result.id);
          announceStorageQueue();
        } };
        if (type === "move") await photoSharing.movePhotos(ids, provider, options);
        else if (type === "remove-copy") await photoSharing.removePhotoCopies(ids, provider, options);
        else await photoSharing.deletePhotos(ids, options);
      } catch (_) {
        // Keep the unfinished items in Activity so they can be retried.
      }
      busy = false;
      job.running = false;
      if (!shouldContinue()) {
        if (!disposed) announceStorageQueue(false);
        return;
      }
      for (const item of items) {
        if (item.state !== completeState && item.state !== cleanupState) {
          // The prior verified destination remains authoritative on a cleanup retry.
          item.state = cleanupRetry.has(item) ? cleanupState : "failed";
        }
      }
      pruneStorageJobs();
      announceStorageQueue(false);
      render();
      if (popup) {
        if (popup.dialog.open) {
          const cleanup = items.filter(item => item.state === cleanupState).length;
          const failed = items.filter(item => item.state === "failed").length;
          const messages = [
            cleanup && tr(type === "delete" ? "storage_delete_pending" : "storage_cleanup_pending", { count: cleanup }),
            failed && tr("bulk_failed", { count: failed }),
          ];
          popup.announce(messages.filter(Boolean).join(" "), Boolean(failed || cleanup));
          popup.refresh({ focusAction: trigger.dataset.photoReviewAction });
        }
        return;
      }
      if (!trigger) return;
      if (trigger.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
      else {
        const action = trigger.dataset.photoReviewAction;
        const replacement = action ? results.querySelector(`[data-photo-id="${CSS.escape(items[0].id)}"] ` +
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

    function moveCleanupDestination(photo) {
      return photo?.storageCleanupDestination || (photo?.movePendingCleanup ? "drive" :
        photo?.driveCleanupPending ? "supabase" : null);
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
      const day = window.RSVP_PHOTO_ALBUM?.captureDate(photo.takenAt)?.day;
      if (!day) return "—";
      // A single event day can cover hundreds of rows, including repeat album entries.
      if (!dateLabels.has(day)) dateLabels.set(day, preferences.formatDate(day));
      return dateLabels.get(day);
    }

    function albumSections(photos) {
      const groups = new Map((photoSharing.getSettings().albums || []).map(album =>
        [album.id, { id: "album-" + album.id, label: album.title, photos: [] }]));
      const unassigned = { id: "unassigned", label: T("No album"), photos: [] };
      for (const photo of photos) {
        let assigned = false;
        for (const id of photo.albumIds || []) {
          const group = groups.get(id);
          if (!group) continue;
          group.photos.push(photo);
          assigned = true;
        }
        if (!assigned) unassigned.photos.push(photo);
      }
      return [...groups.values(), unassigned];
    }

    function sections(photos) {
      const alphabet = new Intl.Collator(window.RSVP_I18N?.language, { numeric: true, sensitivity: "base" });
      const byName = (a, b) => alphabet.compare(a.name, b.name) || a.id.localeCompare(b.id);
      const ordered = [...photos];
      if (sort === "name") ordered.sort(byName);
      else if (sort !== "none") {
        const direction = sort === "date-asc" ? 1 : -1;
        const times = new Map(photos.map(photo => {
          const capture = window.RSVP_PHOTO_ALBUM?.captureDate(photo.takenAt);
          return [photo.id, capture ? direction * capture.time : Infinity];
        }));
        ordered.sort((a, b) => times.get(a.id) - times.get(b.id) || byName(a, b));
      } else {
        const positions = new Map((photoSharing.getManualOrder?.() || []).map((id, index) => [id, index]));
        const rank = photo => positions.get(photo.id) ?? Number.MAX_SAFE_INTEGER;
        ordered.sort((a, b) => rank(a) - rank(b));
      }
      if (grouping === "none") return [{ id: "all", label: "", photos: ordered }];
      if (grouping === "albums") return albumSections(ordered);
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
      // Each appearance needs its own mounted image, even when albums share a photo.
      let cache = previewImages.get(photo.id);
      if (!cache) {
        cache = { views: [], used: 0 };
        previewImages.set(photo.id, cache);
      }
      const previous = cache.views[cache.used++] ||= createPreviewImage();
      previous.update(photo);
      if (!photo.src) {
        previous.thumbnail ||= R.dom("span", { class: "photo-review-preview" });
        if (previous.image.parentNode !== previous.thumbnail) previous.thumbnail.append(previous.image);
        return previous.thumbnail;
      }
      previous.open ||= photoPreviewButton(photo.id);
      previous.open.title = T("Preview");
      previous.open.setAttribute("aria-label", T("Preview") + " · " + photo.name);
      if (previous.image.parentNode !== previous.open) previous.open.append(previous.image);
      return previous.open;
    }

    function photoPreviewButton(id, open = R.dom("button", { type: "button", class: "photo-review-preview" })) {
      open.addEventListener("click", () => {
        const group = open.closest("[data-photo-group]");
        const opened = window.RSVP_PHOTO_ALBUM?.openPhoto({
          R, T, photoId: id, getPhotos: () => visiblePhotos, trigger: open, key: previewKey,
          allowDownload: true, preserveAdminImage: true,
          getReviewDetails: item => {
            const fields = [
              ["Household", household(item) || "—"], ["Guest", item.guestName || "—"],
              ["Date taken", photoDate(item)], ["Storage", storageIndicators(item)], ["Status", badge(item)],
            ];
            if (item.comment) {
              const caption = R.dom("span", { class: "photo-viewer-comment" }, item.comment);
              if (item.showCaption === false || !photoSharing.getSettings().albumPreferences?.allowCaptions)
                caption.append(R.dom("small", { class: "muted" }, T("Caption hidden")));
              fields.push(["Caption", caption]);
            }
            fields.push(...albums.details(item));
            return fields;
          },
          getReviewActions: (item, popup) => actionsFor(item, popup),
        });
        if (!opened) return;
        viewer = opened;
        opened.dialog.addEventListener("close", () => {
          if (viewer === opened) viewer = null;
          if (!disposed && (!open.isConnected || opened.photoId !== id)) {
            const selector = `[data-photo-id="${CSS.escape(opened.photoId)}"] button[data-photo-preview]`;
            const replacement = (group?.isConnected && group.querySelector(selector)) || results.querySelector(selector);
            (replacement || layoutToggle).focus({ preventScroll: true });
          }
        }, { once: true });
      });
      open.dataset.photoPreview = "";
      open.setAttribute("aria-haspopup", "dialog");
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
        : queueReviews(name, popup ? visiblePhotos.filter(item => item.id === photo.id) : [photo]));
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
      if ((popup && !popup.dialog.open) || !canEditMetadata(photo) || popups.get(metadataKey)) return;
      const actor = getActor();
      const row = trigger.closest("[data-photo-id]");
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
        showCaption: R.dom("input", { type: "checkbox" }),
      };
      inputs.householdName.maxLength = inputs.guestName.maxLength = 120;
      inputs.takenAt.step = "1";
      inputs.takenAt.dataset.cleanOriginal = inputs.takenAt.value;
      inputs.comment.rows = 3;
      inputs.comment.maxLength = 1000;
      inputs.comment.value = photo.comment || "";
      inputs.showCaption.checked = photo.showCaption !== false;
      for (const [name, label] of [["householdName", "Household"], ["guestName", "Guest"],
        ["takenAt", "Date taken"], ["comment", "Caption"]]) {
        const field = R.dom("label");
        if (name === "comment") field.className = "photo-review-metadata-wide";
        field.append(R.dom("span", {}, T(label)), inputs[name]);
        if (name === "takenAt") {
          // Prepare the date controls before the dialog opens. Replacing a focused
          // native picker on its first input event interrupts the edit.
          const dateRow = R.dom("div", { class: "photo-review-metadata-wide" });
          dateRow.append(field);
          fields.append(dateRow);
          preferences.refreshDatePicker(inputs.takenAt);
        } else fields.append(field);
      }
      const visible = R.dom("label", { class: "checkbox-label photo-review-metadata-wide" });
      visible.append(inputs.showCaption, R.dom("span", {}, T("Show caption to guests")));
      fields.append(visible);
      const feedback = R.dom("p", { class: "micro photo-sharing-error photo-review-metadata-feedback" });
      feedback.setAttribute("role", "status");
      const footer = R.dom("div", { class: "form-actions" });
      const save = R.dom("button", { class: "btn", type: "submit", disabled: true }, T("Save"));
      const cancel = action(T("Cancel"), () => dialog.close());
      footer.append(save, cancel);
      form.append(fields, feedback, footer);
      dialog.append(title, form);

      function value(name, input) {
        if (name === "showCaption") return input.checked;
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
        const dirty = entries.some(([name, input]) => value(name, input) !== initial[name]);
        form.dataset.dirty = String(dirty);
        save.disabled = !dirty || saving || stale || !form.checkValidity();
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
        const controls = fields.querySelectorAll(":enabled");
        for (const input of controls) input.disabled = true;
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
        for (const input of controls) input.disabled = false;
        cancel.disabled = false;
        feedback.textContent = T(stale ? "Photo details changed. Reopen the editor to review the latest details." :
          "Photo details could not be saved.");
        update();
        (save.disabled ? cancel : save).focus({ preventScroll: true });
      });
      const dismiss = () => { if (dialog.open) dialog.close(); };
      popup?.dialog.addEventListener("close", dismiss);
      dialog.addEventListener("close", () => {
        popup?.dialog.removeEventListener("close", dismiss);
        if (disposed || actor !== getActor()) return;
        if (popup?.dialog.open) popup.refresh({ focusAction: "edit-metadata" });
        else if (row && !trigger.isConnected) restoreResultFocus({ focus: trigger, row });
      }, { once: true });
      dialog.openInline();
      inputs.householdName.focus({ preventScroll: true });
    }

    function actionsFor(photo, popup) {
      if (!editable()) return [];
      const stateAction = { pending: "approve", approved: "hide", hidden: "unhide" }[reviewStatus(photo)];
      const buttons = [];
      if (photo.metadataRevision !== undefined && !photo.deletePending) {
        const edit = iconAction("edit", T("Edit photo details"), null, !canEditMetadata(photo), "photo-review-edit");
        edit.dataset.photoReviewAction = "edit-metadata";
        edit.setAttribute("aria-haspopup", "dialog");
        edit.addEventListener("click", () => {
          const current = photoSharing.getUploads().find(item => item.id === photo.id);
          if (current) openMetadata(current, edit, popup);
        });
        buttons.push(edit);
        if (popup && photoSharing.getSettings().albums?.length) {
          const assign = iconAction("grid", T("Assign albums"), null, !canEditMetadata(photo), "photo-review-edit");
          assign.dataset.photoReviewAction = "assign-albums";
          assign.setAttribute("aria-haspopup", "dialog");
          assign.addEventListener("click", () => {
            const current = photoSharing.getUploads().find(item => item.id === photo.id);
            if (canEditMetadata(current)) albums.assign([current], assign, popup);
          });
          buttons.push(assign);
        }
      }
      if (stateAction) buttons.push(photoAction(photo, stateAction, popup));
      buttons.push(photoAction(photo, "delete", popup));
      return buttons;
    }

    function reviewActions(photo, showPreview) {
      const actions = R.dom("div", { class: "photo-review-row-actions" });
      if (showPreview && photo.src) {
        const label = T("Preview");
        const open = iconAction("search", label, null, false, "photo-review-open-image");
        open.setAttribute("aria-label", label + " · " + photo.name);
        open.dataset.iconOnly = "";
        actions.append(photoPreviewButton(photo.id, open));
      }
      actions.append(...actionsFor(photo));
      return actions.childElementCount ? actions : "—";
    }

    function photoActions(photo, showPreview) {
      if (!selecting) return reviewActions(photo, showPreview);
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

    function photoOrderGrip(photo, neighbors) {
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
      return grip;
    }

    function createPhotoRow(tag, id) {
      const row = R.dom(tag);
      row.dataset.photoId = id;
      const after = event => {
        const bounds = row.getBoundingClientRect();
        if (layout === "list") return event.clientY >= bounds.top + bounds.height / 2;
        const right = event.clientX >= bounds.left + bounds.width / 2;
        return getComputedStyle(row).direction === "rtl" ? !right : right;
      };
      row.addEventListener("dragover", event => {
        if (!draggedPhotoId || !canMovePhoto(draggedPhotoId, id)) return;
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
        if (!source || !canMovePhoto(source, id)) return;
        event.preventDefault();
        draggedPhotoId = undefined;
        dismissDropHint();
        void movePhoto(source, id, after(event));
      });
      return row;
    }

    function reconcileChildren(container, children) {
      const retained = new Set(children);
      for (const child of Array.from(container.children)) {
        if (!retained.has(child)) child.remove();
      }
      let position = container.firstElementChild;
      for (const child of children) {
        if (child === position) position = position.nextElementSibling;
        else container.insertBefore(child, position);
      }
    }

    function reconcilePhotoRows(container, photos, tag, update) {
      const previous = new Map(Array.from(container.children, row => [row.dataset.photoId, row]));
      const rows = photos.map(photo => {
        const row = previous.get(photo.id) || createPhotoRow(tag, photo.id);
        update(row, photo);
        return row;
      });
      reconcileChildren(container, rows);
    }

    function gridPhotos(photos, items = R.dom("ul", { class: "photo-review-grid" })) {
      const neighbors = orderNeighbors(photos);
      reconcilePhotoRows(items, photos, "li", (row, photo) => {
        row.className = "photo-review-grid-item";
        const footer = R.dom("div", { class: "photo-review-card-footer" });
        footer.append(badge(photo));
        if (!selecting && editable()) footer.append(reviewActions(photo));
        if (neighbors.has(photo.id)) footer.append(photoOrderGrip(photo, neighbors.get(photo.id)));
        const children = [preview(photo), footer];
        const annotation = albums.summary(photo, grouping !== "albums");
        if (annotation) children.push(annotation);
        if (selecting) children.push(photoActions(photo));
        reconcileChildren(row, children);
      });
      return items;
    }

    function uploadLabel(upload) {
      if (upload.failure) return upload.failure;
      if (upload.phase === "processing") return T("interface.messages.invitation_custom_preparing_photo");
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

    function createUploadRow(upload) {
      const row = R.dom("li");
      row.dataset.photoUpload = upload.id;
      const preview = R.dom("div");
      const details = R.dom("div", { class: "photo-review-upload-details" });
      const readout = R.dom("div", { class: "photo-review-upload-readout" });
      const status = R.dom("span", { class: "photo-review-status" });
      const percent = R.dom("span", { class: "photo-review-upload-percent" });
      const bytes = R.dom("span", { class: "photo-review-upload-bytes" });
      readout.append(status, percent, bytes);
      const progress = R.dom("progress", { class: "photo-review-upload-progress", max: 100 });
      const preparation = R.dom("small", { class: "muted" });
      const actions = R.dom("div", { class: "photo-review-upload-actions" });
      for (const [key, handler] of [["retry_upload", retryUploadItem], ["dismiss_upload", dismissUploadItem]]) {
        if (!handler) continue;
        const control = action(tr(key), () => handler(upload.id));
        control.dataset.photoReviewAction = key;
        control.classList.add("photo-review-work-action");
        actions.append(control);
      }
      details.append(R.dom("span", { class: "sr-only" }, upload.name), readout, progress, preparation, actions);
      row.append(preview, details);
      return { row, preview, status, percent, bytes, progress, preparation, actions };
    }

    function renderUploadRows(tokens) {
      const uploads = editable() && getActor() ? getUploadItems() : [];
      const matching = tokens.length ? uploads.filter(upload => {
        const text = searchable(upload.name + " " + uploadLabel(upload));
        return tokens.every(token => text.includes(token));
      }) : uploads;
      const present = new Set(matching.map(upload => upload.id));
      for (const id of uploadRows.keys()) if (!present.has(id)) uploadRows.delete(id);
      const grid = layout === "grid";
      uploadHeading.textContent = tr("uploads_heading");
      uploadList.className = grid ? "photo-review-grid" : "photo-review-upload-list";
      const rows = matching.map(upload => {
        const entry = uploadRows.get(upload.id) || createUploadRow(upload);
        uploadRows.set(upload.id, entry);
        const { row, preview, status, percent, bytes, progress, preparation, actions } = entry;
        row.className = grid ? "photo-review-grid-item" : "photo-review-upload-row";
        row.dataset.uploadPhase = upload.phase;
        preview.className = grid ? "" : "photo-review-list-preview";
        if (!preview.firstChild || entry.previewUrl !== upload.previewUrl) {
          preview.replaceChildren(uploadPreview(upload));
          entry.previewUrl = upload.previewUrl;
        }
        const failed = upload.phase === "failed";
        const label = uploadLabel(upload);
        if (status.textContent !== label) status.textContent = label;
        status.dataset.status = failed ? "work-failed" : "review-pending";
        const transfer = upload.transfer;
        const formatted = transfer && photoSharing.formatUploadProgress?.(transfer, window.RSVP_I18N?.language);
        percent.textContent = upload.phase === "uploading" ? formatted?.percent || "" : "";
        percent.hidden = !percent.textContent;
        bytes.textContent = formatted?.bytes || "";
        bytes.hidden = !bytes.textContent;
        progress.hidden = !["processing", "uploading"].includes(upload.phase) && !(upload.phase === "verifying" && transfer);
        progress.setAttribute("aria-label", label + " · " + upload.name);
        if (transfer) progress.value = transfer.percent;
        else progress.removeAttribute("value");
        preparation.hidden = !upload.preparation;
        if (upload.preparation) preparation.textContent = tr("upload_preparation_" + upload.preparation);
        actions.classList.toggle("hidden", !failed || !actions.childElementCount);
        for (const control of actions.children) {
          control.textContent = tr(control.dataset.photoReviewAction);
          control.disabled = !!upload.recoveryDisabled;
        }
        return row;
      });
      reconcileChildren(uploadList, rows);
      if (!rows.length) uploadSection.remove();
      else if (uploadSection.parentNode !== results) results.prepend(uploadSection);
      emptyMessage.hidden = visiblePhotos.length > 0 || rows.length > 0;
      if (!emptyMessage.hidden) emptyMessage.textContent = photoSharing.isReady() ?
        tr(tokens.length ? "no_matches" : "no_uploads") : T("Photo sharing is unavailable.");
    }

    function searchable(value) {
      return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    }

    function matches(photo, tokens) {
      const text = searchable([photo.name, household(photo), photo.guestName, storage(photo), statusLabel(photo),
        photo.comment, ...(photo.comments || []).map(comment => comment.text), ...albums.names(photo)].join(" "));
      return tokens.every(token => text.includes(token));
    }

    function stackedValues(first, second) {
      if (!first && !second) return "—";
      const stack = R.dom("div", { class: "photo-review-stack" });
      stack.append(R.dom("span", {}, first || second));
      if (first && second) stack.append(R.dom("small", { class: "muted" }, second));
      return stack;
    }

    function listComments(photo) {
      const titles = grouping === "albums" ? [] : albums.names(photo);
      const stack = R.dom("div", { class: "photo-review-stack photo-review-comments" });
      if (titles.length) stack.append(R.dom("strong", {}, titles.join(" · ")));
      if (photo.comment) stack.append(R.dom("span", {}, photo.comment));
      if (photo.comments?.length) {
        const replies = R.dom("small", { class: "muted" });
        for (const comment of photo.comments) {
          if (replies.childElementCount) replies.append(" · ");
          replies.append(R.dom("q", {}, comment.text));
        }
        stack.append(replies);
      }
      return stack.childElementCount ? stack : "—";
    }

    const columnValues = {
      thumb: preview,
      household: photo => grouping === "household" ? photo.guestName || "—" : stackedValues(household(photo), photo.guestName),
      comments: listComments,
      dateTaken: photoDate,
      resolution: photo => {
        const pixels = photo.width > 0 && photo.height > 0
          ? photo.width.toLocaleString(window.RSVP_I18N.language) + " × " + photo.height.toLocaleString(window.RSVP_I18N.language) : "";
        return stackedValues(pixels, photo.size > 0 ? formatBytes(photo.size) : "");
      },
      storage: storageIndicators,
      status: badge,
      action: photoActions,
      select: photoActions,
    };

    function reconcileColumns(row, columns, tag, update) {
      const previous = new Map(Array.from(row.cells, cell => [cell.dataset.photoColumn, cell]));
      const cells = columns.map(([key, label]) => {
        const cell = previous.get(key) || R.dom(tag);
        cell.dataset.photoColumn = key;
        update(cell, key, T(label));
        return cell;
      });
      reconcileChildren(row, cells);
    }

    function listPhotos(photos, scroll = R.dom("div", { class: "photo-review-list-scroll" })) {
      const neighbors = orderNeighbors(photos);
      const columns = selecting ? visibleColumns.map(([key, label]) => [key, key === "action" ? "Select" : label]) : visibleColumns;
      if (selecting && !columns.some(([key]) => key === "action")) columns.push(["select", "Select"]);
      const hasThumb = columns.some(([key]) => key === "thumb");
      const gripColumn = hasThumb ? "thumb" : columns[0][0];
      const workColumn = columns.find(([key]) => key === "comments")?.[0] || columns[0][0];
      const table = scroll.firstElementChild || R.dom("table", { class: "photo-review-list" });
      if (!table.parentNode) scroll.append(table);
      const header = table.tHead?.rows[0] || table.createTHead().insertRow();
      reconcileColumns(header, columns, "th", (cell, _key, label) => {
        cell.scope = "col";
        if (cell.textContent !== label) cell.textContent = label;
      });
      const tbody = table.tBodies[0] || table.createTBody();
      reconcilePhotoRows(tbody, photos, "tr", (row, photo) => {
        reconcileColumns(row, columns, "td", (cell, key, label) => {
          cell.dataset.label = label;
          const value = columnValues[key](photo, !hasThumb);
          const grip = key === gripColumn && neighbors.has(photo.id)
            ? photoOrderGrip(photo, neighbors.get(photo.id)) : null;
          if (key === "thumb") {
            const thumb = cell.firstElementChild || R.dom("div", { class: "photo-review-list-preview" });
            reconcileChildren(thumb, grip ? [grip, value] : [value]);
            reconcileChildren(cell, [thumb]);
          } else if (grip) {
            const content = R.dom("div", { class: "photo-review-list-reorder" });
            content.append(grip, value);
            cell.replaceChildren(content);
          } else {
            cell.replaceChildren(value);
          }
          // Group headings replace static badges, but work in progress and thumbnail retries remain per photo.
          if (grouping === "status" && key === workColumn && (hasQueuedReview(photo.id) || thumbnailPhase(photo)))
            cell.append(badge(photo));
        });
      });
      return scroll;
    }

    function searchTokens() {
      return searchable(search.value).trim().split(/\s+/).filter(Boolean);
    }

    function activeResult() {
      const focus = document.activeElement;
      const row = results.contains(focus) && focus.closest("[data-photo-id], [data-photo-upload]");
      return { focus, row };
    }

    function renderUploads() {
      if (disposed) return;
      const focus = activeResult();
      renderUploadRows(searchTokens());
      restoreResultFocus(focus);
    }

    function render() {
      if (disposed) return;
      dateLabels.clear();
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
      repair.hidden = !ready || !editable() || !getActor();
      repair.disabled = !canStartRepair();
      const uploads = ready ? photoSharing.getUploads() : [];
      albums.render();
      const tokens = searchTokens();
      const photos = tokens.length ? uploads.filter(photo => matches(photo, tokens)) : uploads;
      const actor = getActor();
      if (actor !== previewActor) {
        previewActor = actor;
        photoViews.clear();
        activeScreen = automaticScreen = screenSize();
        draggedPhotoId = undefined;
        previewImages.clear();
        uploadRows.clear();
        window.RSVP_POPUPS.get(metadataKey)?.close();
        window.RSVP_POPUPS.get(orderKey)?.close();
        viewer?.dialog.close();
      }
      const present = new Set(photos.map(photo => photo.id));
      for (const [id, cache] of previewImages) {
        if (!present.has(id)) previewImages.delete(id);
        else cache.used = 0;
      }
      if (ready) {
        for (const id of selected) if (!present.has(id)) selected.delete(id);
        let changed = false;
        for (const [id, job] of reviewJobs) {
          if (job.state !== "retry") continue;
          const photo = uploads.find(item => item.id === id);
          if (reviewEligible(photo, job.actionName)) continue;
          reviewJobs.delete(id);
          if (job.batch && photo?.status === "approved" && !photo.deletePending) job.state = "done";
          else removeApprovalItem(job);
          changed = true;
        }
        if (changed) {
          pruneApprovalBatches();
          reportReviewQueue();
        }
      }
      const groups = sections(photos);
      // The sections share photo objects. Count, preview and act on each photo only once.
      visiblePhotos = [...new Set(groups.flatMap(group => group.photos))];
      const total = visiblePhotos.length;
      const pending = visiblePhotos.filter(photo => reviewStatus(photo) === "pending").length;
      summary.textContent = ready ? T(total === 1 ? "{count} photo" : "{count} photos", { count: total }) +
        (pending ? " · " + pending + " " + T("Pending").toLocaleLowerCase(window.RSVP_I18N.language) : "") : "";
      const nextLayout = layout === "grid" ? "list" : "grid";
      const label = T(nextLayout === "grid" ? "Grid view" : "List view");
      layoutToggle.title = label;
      layoutToggle.setAttribute("aria-label", label);
      if (layoutToggle.firstElementChild !== layoutGlyphs[nextLayout])
        layoutToggle.replaceChildren(...(layoutGlyphs[nextLayout] ? [layoutGlyphs[nextLayout]] : []));
      groupMenu.render(grouping);
      sortMenu.render(sort);
      syncColumnMenu();
      checks = [];
      const focus = activeResult();
      const previousSections = new Map(Array.from(results.children, section => [section.dataset.photoGroup, section]));
      const content = uploadSection.parentNode === results ? [uploadSection] : [];
      for (const group of groups.filter(item => item.photos.length)) {
        const previous = previousSections.get(group.id);
        const section = previous?.dataset.photoLayout === layout ? previous : R.dom("section");
        section.dataset.photoGroup = group.id;
        section.dataset.photoLayout = layout;
        const children = [];
        if (group.label) {
          const groupHeader = R.dom("div", { class: "photo-review-heading" });
          groupHeader.append(R.dom("h3", {}, group.label));
          if (selecting) {
            const label = R.dom("label", { class: "photo-review-group-controls" });
            label.append(checkbox(group.photos, tr("select_group", { group: group.label })));
            groupHeader.append(label);
          }
          children.push(groupHeader);
        }
        children.push(layout === "grid" ? gridPhotos(group.photos, section.lastElementChild || undefined) :
          listPhotos(group.photos, section.lastElementChild || undefined));
        // Reconcile in place so renewing progress or inserting a new photo keeps loaded media attached.
        reconcileChildren(section, children);
        content.push(section);
      }
      content.push(emptyMessage);
      reconcileChildren(results, content);
      for (const cache of previewImages.values()) cache.views.length = Math.max(1, cache.used);
      renderUploadRows(tokens);
      restoreResultFocus(focus);
      renderSelection();
      if (viewer?.dialog.open) viewer.refresh({ advanceOnRemoval: true });
      const columns = visibleColumns.map(([key]) => key).join(",");
      if (visibleColumnSignature !== columns) {
        visibleColumnSignature = columns;
        onColumnsChange();
      }
    }

    function restoreResultFocus({ focus, row: previousRow }) {
      if (!previousRow || document.activeElement !== document.body) return;
      const { photoId, photoUpload } = previousRow.dataset;
      const attribute = photoId == null ? "data-photo-upload" : "data-photo-id";
      const row = previousRow.isConnected ? previousRow :
        results.querySelector(`[${attribute}="${CSS.escape(photoId ?? photoUpload)}"]`);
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
      albums.clear();
      desktopScreen.removeEventListener("change", refreshScreen);
      tabletScreen.removeEventListener("change", refreshScreen);
      document.removeEventListener("rsvp:photo-appearance", render);
      resetReviewQueue();
      storageJobs = [];
      selected.clear();
      previewImages.clear();
      uploadRows.clear();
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

    return {
      render, renderUploads, clear, hasQueuedReview, getStorageActivity, getApprovalActivity,
      clearCompletedActivity() {
        storageJobs = storageJobs.filter(job => !storageJobComplete(job));
        approvalBatches = approvalBatches.filter(batch => !approvalBatchComplete(batch));
      },
      discardStorageActivity() { storageJobs = []; },
      useListView() { layout = "list"; },
      showsResolution() { return visibleColumns.some(([key]) => key === "resolution"); },
    };
  }

  window.RSVP_ADMIN_PHOTO_REVIEW = Object.freeze({ create });
})();
