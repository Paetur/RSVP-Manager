(function () {
  "use strict";

  const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

  function create({ host, t, getHousehold, getEventTimezone, getLanguage }) {
    const store = window.RSVP_PHOTO_SHARING;
    if (!host || !store || !window.RSVP_PHOTO_ALBUM || !window.RSVP_GUEST_PHOTO_ALBUMS) return null;

    const R = window.RSVP;
    const { dom, randomId, showStatus } = R;
    const panel = dom("section", { class: "panel guest-photo-panel" });
    const heading = dom("h2", { id: "guestPhotoHeading" });
    const nav = dom("div", { class: "guest-photo-tabs" });
    const upload = dom("section", { id: "guestPhotoUploadPanel", class: "guest-photo-upload" });
    const title = dom("h3", { id: "guestPhotoSharingTitle" });
    const help = dom("p", { id: "guestPhotoSharingHelp", class: "muted" });
    const allowance = dom("div", { class: "guest-photo-allowance" });
    const use = dom("strong", { id: "guestPhotoSharingUsage" });
    const remaining = dom("span", { class: "small muted" });
    const meter = dom("progress");
    const controls = dom("div", { class: "guest-photo-controls" });
    const fileInput = dom("input", { type: "file", class: "hidden" });
    const choose = dom("button", { type: "button", class: "btn" });
    const batchCredit = dom("div", { class: "guest-photo-batch-credit hidden" });
    const batchLabel = dom("label", { class: "small" });
    const batchPhotographer = dom("select", { id: "guestPhotoPhotographer" });
    const review = dom("div", { class: "guest-photo-controls guest-photo-selection hidden" });
    const count = dom("strong", { class: "small" });
    const share = dom("button", { type: "button", class: "btn" });
    const clear = dom("button", { type: "button", class: "btn secondary" });
    const session = dom("section", { class: "guest-photo-session hidden" });
    const sessionTitle = dom("h3", { id: "guestPhotoSessionTitle" });
    const sessionHelp = dom("p", { class: "small muted" });
    const uploadList = dom("ul", { class: "guest-photo-upload-list" });
    const status = dom("p", { id: "guestPhotoSharingStatus", class: "notice hidden" });
    const success = dom("p", { class: "notice hidden" });
    const guestText = (key, params) => t(`interface.messages.photo_sharing_guest_${key}`, params);
    const deleteKey = "guest-upload-delete";
    const progressLabels = {
      queued: "interface.messages.photo_sharing_guest_session_queued",
      processing: "interface.messages.invitation_custom_preparing_photo",
      preparing: "interface.messages.photo_sharing_guest_session_preparing",
      uploading: "interface.messages.photo_sharing_guest_session_uploading",
      verifying: "interface.messages.photo_sharing_guest_session_verifying",
      paused: "interface.messages.photo_sharing_guest_session_waiting",
      uploaded: "interface.messages.photo_sharing_guest_received_for_review",
      failed: "interface.messages.photo_sharing_guest_upload_failed_status",
    };
    const retryBlocked = new Set(["closed", "invalid", "limit", "size", "upload-conflict"]);
    const errorLabels = {
      limit: "interface.messages.photo_sharing_guest_over_limit",
      storage: "interface.messages.photo_sharing_guest_storage",
      closed: "interface.messages.photo_sharing_guest_closed",
      invalid: "Choose JPEG, PNG, or WebP photos.",
      size: "interface.messages.photo_sharing_upload_preparation_over_limit",
      preparation: "interface.messages.photo_sharing_guest_session_prepare_failed",
    };
    const receipts = [];

    panel.setAttribute("aria-labelledby", heading.id);
    nav.setAttribute("role", "tablist");
    nav.setAttribute("aria-labelledby", heading.id);
    session.setAttribute("aria-labelledby", sessionTitle.id);
    meter.setAttribute("aria-labelledby", use.id);
    status.setAttribute("role", "status");
    success.setAttribute("role", "status");
    batchLabel.htmlFor = batchPhotographer.id;
    fileInput.multiple = true;
    fileInput.accept = store.acceptTypes;
    batchCredit.append(batchLabel, batchPhotographer);
    controls.append(fileInput, batchCredit, choose);
    review.append(count, share, clear);
    allowance.append(use, meter, remaining);
    session.append(sessionTitle, sessionHelp, uploadList);
    upload.append(title, help, allowance, controls, review, status, success, session);
    const gallery = window.RSVP_GUEST_PHOTO_ALBUMS.create({
      R, t, store, getEventTimezone, getLanguage,
      canShare: () => !choose.disabled,
      onShare() {
        selectTab("upload");
        choose.focus({ preventScroll: true });
        controls.scrollIntoView({ block: "center" });
      },
    });
    const galleryHeader = dom("div", { class: "guest-photo-header" });
    galleryHeader.append(heading, gallery.play);
    panel.append(galleryHeader, nav, gallery.node, upload);
    host.append(panel);

    const tabs = {
      albums: makeTab("albums", "Albums", "M3 6h18v15H3zM6 3h12M3 17l5-5 4 4 3-3 6 6M15 10h.1"),
      all: makeTab("all", "All photos", "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"),
      upload: makeTab("upload", "interface.messages.photo_sharing_upload_photos", "M12 16V3M6 9l6-6 6 6M4 15v6h16v-6"),
    };
    let enabledTabs = [], selectedTab = null, inlineStatus = false;

    function makeTab(key, label, icon) {
      const button = dom("button", { type: "button", id: "guestPhotoTab-" + key });
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", key === "upload" ? upload.id : gallery.node.id);
      const text = dom("span");
      button.append(photoIcon(icon), text);
      button.addEventListener("click", () => selectTab(key));
      button.addEventListener("keydown", event => {
        const index = enabledTabs.indexOf(key);
        const count = enabledTabs.length;
        const next = {
          ArrowRight: (index + 1) % count, ArrowLeft: (index + count - 1) % count, Home: 0, End: count - 1,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        selectTab(enabledTabs[next]);
        tabs[selectedTab].button.focus();
      });
      nav.append(button);
      return { button, text, label };
    }

    function selectTab(key) {
      if (!enabledTabs.includes(key)) return;
      selectedTab = key;
      if (key !== "upload") gallery.render(true, key);
      showPanels();
    }

    function showPanels() {
      const multiple = enabledTabs.length > 1;
      const active = selectedTab || enabledTabs[0];
      nav.classList.toggle("hidden", !multiple);
      for (const [key, { button, text, label }] of Object.entries(tabs)) {
        text.textContent = t(label);
        button.classList.toggle("hidden", !enabledTabs.includes(key));
        button.setAttribute("aria-selected", String(key === active));
        button.tabIndex = key === active ? 0 : -1;
      }
      function show(node, visible, tab, fallback) {
        node.classList.toggle("hidden", !visible);
        node.setAttribute("role", multiple && tab ? "tabpanel" : "region");
        node.setAttribute("aria-labelledby", multiple && tab ? tabs[tab].button.id : fallback);
      }
      const galleryTab = active === "upload" ? null : active;
      gallery.play.classList.toggle("hidden", !galleryTab);
      show(gallery.node, !!galleryTab, galleryTab, "guestPhotoAlbumTitle");
      show(upload, active === "upload" || inlineStatus, inlineStatus ? null : "upload",
        inlineStatus ? title.id : tabs.upload.button.id);
    }

    function renderPanels(albumVisible, uploadsOpen, canChoose) {
      const hasUpload = uploadsOpen && (canChoose || receipts.length > 0);
      if (!hasUpload && selectedTab === "upload") selectedTab = null;
      const initial = albumVisible && !selectedTab
        ? (store.getSettings().galleryPreferences?.open === "all" ? "all" : "albums") : undefined;
      const hasAlbums = gallery.render(albumVisible, initial);
      enabledTabs = [];
      if (hasAlbums) enabledTabs.push("albums");
      if (albumVisible) enabledTabs.push("all");
      if (hasUpload) enabledTabs.push("upload");
      if (initial) selectedTab = hasAlbums ? initial : "all";
      if (!enabledTabs.includes(selectedTab)) selectedTab = null;
      inlineStatus = uploadsOpen && !hasUpload;
      showPanels();
    }

    let previewCount = 0, photoNumber = 0, warning = null, visibleHousehold = null, visibleScope;
    let activeUpload = null;
    let photographerId = null, notice = null, noticeTimer;

    function current() {
      const settings = store.getSettings();
      const household = getHousehold();
      const limit = settings.maxPerHousehold;
      const left = Math.min(limit, store.getRemaining());
      return { settings, household, limit, used: limit - left, left, scope: store.invitationScope };
    }

    function clearSession() {
      previewCount = photoNumber = 0;
      warning = photographerId = null;
      flashNotice();
      window.RSVP_POPUPS?.get(deleteKey)?.close();
      for (const receipt of receipts) {
        if (receipt.previewUrl) URL.revokeObjectURL(receipt.previewUrl);
      }
      for (const batch of new Set(receipts.map(receipt => receipt.batch))) {
        store.releaseGuestUpload(batch.id);
        batch.files = [];
      }
      receipts.length = 0;
      uploadList.replaceChildren();
    }

    function flashNotice(key, params) {
      clearTimeout(noticeTimer);
      notice = key ? { key, params } : null;
      if (notice) noticeTimer = setTimeout(() => {
        notice = null;
        renderUploadStatus();
      }, 5000);
    }

    function renderUploadStatus() {
      const sending = !!activeUpload && activeUpload.scope === visibleScope;
      const waiting = sending && activeUpload.receipts.some(receipt => receipt.phase === "paused") &&
        activeUpload.receipts.every(receipt => ["paused", "uploaded", "failed"].includes(receipt.phase));
      const text = [
        warning && t(warning.key, warning.params),
        sending && t(waiting ? progressLabels.paused : "interface.messages.photo_sharing_guest_uploading"),
      ].filter(Boolean).join(" ");
      const type = warning ? "warning" : "info";
      if (status.textContent !== text || status.dataset.notificationType !== type) showStatus(status, text, type);
      const announcement = notice ? guestText(notice.key, notice.params) : "";
      if (success.textContent !== announcement) showStatus(success, announcement, "success");
    }

    function canRetry(receipt) {
      return receipt.phase === "failed" && !retryBlocked.has(receipt.reason);
    }

    function credits() {
      return store.getPhotographers?.() || { photographers: [], primaryGuestId: null };
    }

    function selectedPhotographer({ photographers, primaryGuestId }) {
      return photographers.find(person => person.id === photographerId) ||
        photographers.find(person => person.id === primaryGuestId) || photographers[0];
    }

    function setOptions(select, items, selected) {
      const options = Array.from(select.options);
      if (options.length !== items.length || options.some((option, index) =>
        option.value !== items[index].id || option.textContent !== items[index].name)) {
        select.replaceChildren(...items.map(item => dom("option", { value: item.id }, item.name)));
      }
      const value = items.some(item => item.id === selected) ? selected : "";
      if (select.value !== value) select.value = value;
    }

    function createDetails(receipt) {
      const node = dom("div", { class: "guest-photo-upload-info hidden" });
      const description = dom("span", { class: "small guest-photo-caption" });
      const edit = dom("button", { type: "button", class: "text-button" });
      const editor = dom("div", { class: "guest-photo-upload-editor" });
      const caption = dom("textarea", { id: "guestPhotoCaption" + receipt.number });
      caption.rows = 2;
      caption.maxLength = 1000;
      const captionTitle = dom("label", { class: "small" });
      captionTitle.htmlFor = caption.id;
      const hint = dom("span", { class: "small muted" });
      const actions = dom("div", { class: "form-actions" });
      const cancel = dom("button", { type: "button", class: "btn secondary" });
      const save = dom("button", { type: "button", class: "btn" });
      const feedback = dom("span", { class: "small" });
      feedback.setAttribute("role", "status");
      actions.append(cancel, save);
      editor.append(captionTitle, caption, hint, actions);
      node.append(description, edit, editor, feedback);
      let savedCaption = "", message = "";
      let editing = false, queued = false;

      function render() {
        const editable = store.getSettings().albumPreferences?.allowCaptions && !receipt.locked && !receipt.deletePending &&
          (visibleScope?.preview || canManage(receipt) || receipt.phase !== "uploaded" && (receipt.phase !== "failed" || canRetry(receipt)));
        node.classList.toggle("hidden", !editable);
        if (!editable) return;
        description.textContent = savedCaption;
        description.classList.toggle("hidden", editing || !description.textContent);
        edit.textContent = savedCaption ? t("Edit caption") : t("Add a caption");
        edit.setAttribute("aria-label", edit.textContent + " · " + receipt.name.textContent);
        edit.classList.toggle("hidden", editing);
        editor.classList.toggle("hidden", !editing);
        if (editing) {
          captionTitle.textContent = t("Caption (optional)");
          hint.classList.toggle("hidden", !!visibleScope?.preview);
          hint.textContent = t("Other guests can read this after approval.");
          cancel.textContent = t("Cancel");
          save.textContent = t("Save");
          const sending = receipt.busy === "details";
          save.disabled = !!receipt.busy || queued;
          cancel.disabled = sending;
          caption.disabled = sending || queued;
        }
        feedback.textContent = queued ? t("Waiting for upload to finish…") : message;
        feedback.classList.toggle("hidden", !feedback.textContent);
      }

      async function persist() {
        if (!editing || receipt.busy || !receipts.includes(receipt)) return;
        if (!visibleScope?.preview && !canManage(receipt)) {
          queued = true;
          render();
          return;
        }
        queued = false;
        if (!store.getSettings().albumPreferences?.allowCaptions) return;
        const value = caption.value.trim();
        const focused = node.contains(document.activeElement);
        let result = { ok: true };
        if (!visibleScope?.preview && value !== savedCaption)
          result = await mutateReceipt(receipt, "details", details => store.editGuestDetails({ ...details, caption: value }));
        if (!result) return;
        if (result.ok) {
          savedCaption = value;
          editing = false;
          message = visibleScope?.preview ? "" : t("Saved for review.");
        } else message = t("Could not save changes. Please try again.");
        feedback.classList.toggle("photo-sharing-error", !result.ok);
        renderReceipt(receipt, store.getSettings().uploadsOpen, credits().photographers);
        if (focused && !receipt.locked && (document.activeElement === document.body || node.contains(document.activeElement)))
          (editing ? save : edit).focus({ preventScroll: true });
      }

      edit.addEventListener("click", () => {
        editing = true;
        message = "";
        caption.value = savedCaption;
        render();
        caption.focus();
      });
      cancel.addEventListener("click", () => {
        editing = queued = false;
        message = "";
        render();
        edit.focus({ preventScroll: true });
      });
      save.addEventListener("click", () => void persist());
      return { node, render, uploaded() { if (queued) void persist(); } };
    }

    function photoIcon(pathData) {
      const namespace = "http://www.w3.org/2000/svg";
      const icon = document.createElementNS(namespace, "svg");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(namespace, "path");
      path.setAttribute("d", pathData);
      icon.append(path);
      return icon;
    }

    function setPhotoPreview(receipt, file) {
      if (receipt.previewUrl) URL.revokeObjectURL(receipt.previewUrl);
      const url = file ? URL.createObjectURL?.(file) : null;
      receipt.previewUrl = url;
      if (!url) return;
      const image = dom("img");
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.src = url;
      receipt.thumb.replaceChildren(image);
    }

    function createReceipt(batch, index, file) {
      const number = ++photoNumber;
      const row = dom("li", { class: "guest-photo-upload-item" });
      row.dataset.guestPhotoUpload = number - 1;
      const thumb = dom("span", { class: "guest-photo-upload-thumb" });
      const details = dom("div", { class: "guest-photo-upload-details" });
      const name = dom("strong", { id: `guestPhotoUploadName${number}` });
      const transferState = dom("div", { class: "guest-photo-transfer-state" });
      const stage = dom("span", { id: `guestPhotoUploadStage${number}` });
      const byteCount = dom("span", { class: "guest-photo-transfer-bytes hidden" });
      stage.tabIndex = -1;
      const progress = dom("progress", { class: "photo-sharing-upload-progress hidden" });
      progress.max = 100;
      progress.setAttribute("aria-labelledby", `${name.id} ${stage.id}`);
      const retry = dom("button", { type: "button", class: "btn secondary hidden" });
      const photographer = dom("select", { class: "guest-photo-photographer hidden" });
      const remove = dom("button", { type: "button", class: "btn secondary guest-photo-delete hidden" });
      remove.setAttribute("data-icon-only", "");
      const feedback = dom("span", { class: "guest-photo-receipt-feedback hidden" });
      feedback.setAttribute("role", "status");
      const preparation = dom("span", { class: "small muted hidden" });
      remove.append(photoIcon("M3 6h18M8 6V4h8v2M5 6l1 14h12l1-14M10 10v6m4-6v6"));
      const actions = dom("div", { class: "guest-photo-upload-actions" });
      actions.append(retry, remove);
      const receipt = { batch, number, row, name, stage, byteCount, progress, retry, photographer, remove, feedback, preparation, thumb,
        photographerId: batch.photographerId, photographerName: batch.photographerName, phase: "queued" };
      receipt.details = createDetails(receipt);
      setPhotoPreview(receipt, file);
      retry.addEventListener("click", () => void startUpload(batch, index));
      photographer.addEventListener("change", () => void editPhotographer(receipt));
      remove.addEventListener("click", () => {
        if (receipt.deletePending) void deleteReceipt(receipt);
        else confirmDelete(receipt);
      });
      transferState.append(stage, byteCount);
      details.append(name, transferState, progress, preparation, feedback);
      row.append(thumb, details, photographer, actions, receipt.details.node);
      uploadList.append(row);
      receipts.push(receipt);
      return receipt;
    }

    function renderTransfer(receipt) {
      const { stage, byteCount, progress, phase } = receipt;
      const complete = receipt.transfer?.loadedBytes === receipt.transfer?.totalBytes;
      const transfer = phase === "uploading" || ((phase === "verifying" || phase === "paused") && complete) ? receipt.transfer : null;
      const labelKey = phase === "failed" && ["size", "preparation"].includes(receipt.reason)
        ? errorLabels[receipt.reason] : progressLabels[phase];
      const label = visibleScope?.preview ? t("Preview") : receipt.busy === "delete" ? guestText("deleting_photo") :
        receipt.deletePending ? t("interface.messages.photo_sharing_delete_pending") : t(labelKey, {
          limit: store.getSettings().uploadPreferences.maxBytes / (1024 * 1024),
        });
      const display = transfer ? store.formatUploadProgress(transfer, getLanguage?.()) : null;
      const text = phase === "uploading" && display?.percent ? `${label} · ${display.percent}` : label;
      if (stage.textContent !== text) stage.textContent = text;
      byteCount.classList.toggle("hidden", !display?.bytes);
      if (byteCount.textContent !== (display?.bytes || "")) byteCount.textContent = display?.bytes || "";
      progress.classList.toggle("hidden", phase !== "uploading" && phase !== "processing" && !transfer);
      if (transfer) progress.value = 100 * transfer.loadedBytes / transfer.totalBytes;
      else progress.removeAttribute("value");
    }

    function renderReceipt(receipt, uploadsOpen, roster) {
      const { row, name, retry, photographer, remove, feedback, number, phase } = receipt;
      row.dataset.uploadPhase = phase;
      name.textContent = t("interface.messages.photo_sharing_guest_session_photo", { number });
      renderTransfer(receipt);
      if (receipt.prepared) {
        receipt.preparation.textContent = t(receipt.prepared);
        receipt.preparation.classList.remove("hidden");
      }
      retry.textContent = t("Retry");
      retry.setAttribute("aria-label", `${t("interface.messages.photo_sharing_retry_upload")} · ${name.textContent}`);
      retry.classList.toggle("hidden", !canRetry(receipt));
      retry.disabled = !uploadsOpen || !!activeUpload;
      const manageable = canManage(receipt);
      const showPhotographer = manageable && !receipt.deletePending && roster.length > 1;
      photographer.classList.toggle("hidden", !showPhotographer);
      remove.classList.toggle("hidden", !manageable);
      photographer.disabled = remove.disabled = !!activeUpload || !!receipt.busy;
      photographer.setAttribute("aria-label", `${guestText("photographer")} · ${name.textContent}`);
      const deleteLabel = receipt.deletePending ? t("interface.messages.photo_sharing_storage_retry_delete") : guestText("delete_photo");
      remove.title = deleteLabel;
      remove.setAttribute("aria-label", `${deleteLabel} · ${name.textContent}`);
      if (showPhotographer) {
        const people = receipt.photographerId && !roster.some(person => person.id === receipt.photographerId)
          ? [{ id: receipt.photographerId, name: receipt.photographerName || "—" }, ...roster] : roster;
        const selected = receipt.busy === "photographer" ? photographer.value : receipt.photographerId;
        setOptions(photographer, people, selected);
      }
      const text = receipt.error ? guestText(receipt.error) : "";
      feedback.classList.toggle("hidden", !text);
      if (feedback.textContent !== text) feedback.textContent = text;
      receipt.details.render();
    }

    function canManage(receipt) {
      return receipt.phase === "uploaded" && !!receipt.id && !!receipt.token && !receipt.locked;
    }

    async function mutateReceipt(receipt, action, perform) {
      if (!canManage(receipt) || (activeUpload && action !== "details") || receipt.busy || !receipts.includes(receipt)) return null;
      receipt.busy = action;
      receipt.error = null;
      render();
      let result;
      try {
        result = await perform({ id: receipt.id, receiptToken: receipt.token });
      } catch (_) {
        result = { ok: false };
      }
      if (!receipts.includes(receipt)) return null;
      receipt.busy = null;
      if (!result.ok && ["photo_locked", "closed", "forbidden"].includes(result.reason)) {
        receipt.locked = true;
        receipt.error = "photo_locked";
      }
      return result;
    }

    async function editPhotographer(receipt) {
      const person = credits().photographers.find(guest => guest.id === receipt.photographer.value);
      if (!person || person.id === receipt.photographerId) return;
      const result = await mutateReceipt(receipt, "photographer",
        details => store.editGuestPhotographer({ ...details, photographerId: person.id }));
      if (!result) return;
      if (result.ok) {
        receipt.photographerId = person.id;
        receipt.photographerName = person.name;
      } else receipt.error ||= "photographer_failed";
      render();
    }

    function confirmDelete(receipt) {
      if (!canManage(receipt) || activeUpload || receipt.busy || window.RSVP_POPUPS?.get(deleteKey)) return;
      const popup = window.RSVP_POPUPS?.create(deleteKey, { class: "photo-sharing-delete-dialog" }, receipt.remove);
      if (!popup) return;
      const heading = dom("h2", { id: "guestPhotoDeleteHeading" },
        guestText("delete_photo_named", { photo: receipt.name.textContent }));
      const help = dom("p", { id: "guestPhotoDeleteHelp" }, guestText("delete_photo_help"));
      const cancel = dom("button", { type: "button", class: "btn secondary" }, t("Cancel"));
      const remove = dom("button", { type: "button", class: "btn danger" }, guestText("delete_photo"));
      remove.dataset.deleteLabel = t("Delete");
      const actions = dom("div", { class: "form-actions" });
      popup.setAttribute("aria-labelledby", heading.id);
      popup.setAttribute("aria-describedby", help.id);
      actions.append(cancel, remove);
      popup.append(heading, help, actions);
      cancel.addEventListener("click", () => popup.close());
      remove.addEventListener("click", () => {
        popup.close();
        void deleteReceipt(receipt, true);
      });
      popup.openInline();
      cancel.focus({ preventScroll: true });
    }

    async function deleteReceipt(receipt, restoreFocus = document.activeElement === receipt.remove) {
      const result = await mutateReceipt(receipt, "delete", details => store.deleteGuestPhoto(details));
      if (!result) return;
      if (!result.ok || result.pendingCleanup) {
        if (result.pendingCleanup) receipt.deletePending = true;
        if (!result.ok) receipt.error ||= "delete_failed";
        render();
        if (restoreFocus && !receipt.remove.disabled && !receipt.locked) receipt.remove.focus({ preventScroll: true });
        return;
      }
      const index = receipts.indexOf(receipt);
      receipts.splice(index, 1);
      if (receipt.previewUrl) URL.revokeObjectURL(receipt.previewUrl);
      receipt.row.remove();
      flashNotice("photo_deleted", { photo: receipt.name.textContent });
      render();
      if (restoreFocus) {
        const nearest = receipts[index] || receipts[index - 1];
        if (nearest) nearest.stage.focus({ preventScroll: true });
        else if (!choose.disabled) choose.focus({ preventScroll: true });
      }
    }

    function render() {
      const { settings, household, used, limit, left, scope } = current();
      const available = !!(household && store.isDestinationReady(settings));
      const uploadsOpen = available && settings.uploadsOpen;
      const albumVisible = !!(household && settings.albumEnabled && store.isAlbumReady(settings));
      const changed = visibleHousehold !== household?.id || visibleScope !== scope;
      if (changed) selectedTab = null;
      if (changed || !available) clearSession();
      visibleHousehold = household?.id;
      visibleScope = scope;
      host.classList.toggle("hidden", !uploadsOpen && !albumVisible);
      heading.textContent = t("interface.messages.photo_sharing");
      if (!uploadsOpen) {
        // An RSVP stage change can temporarily hide uploads while access refreshes.
        // Keep this invitation's receipts in case uploads reopen during the visit.
        window.RSVP_POPUPS?.get(deleteKey)?.close();
        choose.disabled = fileInput.disabled = true;
        renderPanels(albumVisible, false, false);
        return;
      }

      const preview = scope?.preview === true;
      const canChoose = left > 0;
      fileInput.accept = store.acceptTypes;
      const roster = credits();
      const { photographers } = roster;
      photographerId = selectedPhotographer(roster)?.id || null;
      title.classList.toggle("hidden", canChoose);
      help.classList.toggle("hidden", canChoose && preview);
      allowance.classList.toggle("hidden", !canChoose);
      if (canChoose) {
        help.textContent = preview ? "" : guestText("auto_upload_help");
        use.textContent = guestText("limit", { used, limit });
        remaining.textContent = guestText(left === 1 ? "available_one" : "available", { remaining: left });
        meter.max = Math.max(1, limit);
        meter.value = Math.min(used, limit);
      } else {
        title.textContent = guestText("full");
        help.textContent = guestText(used === 1 ? "household_total_one" : "household_total", { count: used });
        if (warning?.key === errorLabels.limit) warning = null;
      }
      choose.textContent = t("interface.messages.photo_sharing_choose");
      controls.classList.toggle("hidden", !canChoose);
      fileInput.disabled = choose.disabled = !!activeUpload || !canChoose ||
        (preview && previewCount >= Math.min(left, store.maxFilesPerBatch));
      batchCredit.classList.toggle("hidden", preview || photographers.length < 2);
      batchPhotographer.disabled = choose.disabled;
      batchLabel.textContent = guestText("batch_photographer_hint");
      setOptions(batchPhotographer, photographers, photographerId);
      review.classList.toggle("hidden", !preview || !canChoose || !previewCount);
      count.textContent = t("interface.messages.photo_sharing_selected", { count: previewCount });
      share.textContent = t("interface.messages.photo_sharing_share");
      share.disabled = true;
      clear.textContent = t("Cancel");
      session.classList.toggle("hidden", !receipts.length);
      sessionTitle.textContent = t("interface.messages.photo_sharing_guest_session_uploads");
      sessionHelp.textContent = t("interface.messages.photo_sharing_guest_session_help");
      for (const receipt of receipts) renderReceipt(receipt, settings.uploadsOpen, photographers);
      renderUploadStatus();
      renderPanels(albumVisible, true, canChoose);
    }

    function warningFor(reason, remaining) {
      if (!reason) return null;
      return { key: errorLabels[reason] || "interface.messages.photo_sharing_guest_upload_failed", params: {
        remaining, limit: store.getSettings().uploadPreferences.maxBytes / (1024 * 1024),
      } };
    }

    function addFiles(picked) {
      const { left, settings, scope } = current();
      if (!scope || !settings.uploadsOpen || activeUpload) return;
      if (enabledTabs.length === 1 && enabledTabs[0] === "upload") selectedTab = "upload";
      const available = Math.max(0, Math.min(left, store.maxFilesPerBatch) - previewCount);
      const { files, reason } = store.prepareUploadFiles(picked, available);
      warning = warningFor(reason, available);
      if (scope.preview) {
        const batch = { id: randomId(), files: [] };
        for (const [index, { file }] of files.entries()) createReceipt(batch, index, file).phase = "uploaded";
        previewCount += files.length;
        render();
      } else if (files.length) {
        const photographer = selectedPhotographer(credits());
        const batch = { id: randomId(), receipts: [], files: [],
          photographerId: photographer?.id || null, photographerName: photographer?.name };
        for (const [index, { file, type, needsPreparation }] of files.entries()) {
          const receipt = createReceipt(batch, index, needsPreparation ? null : file);
          batch.receipts.push(receipt);
          // The server derives the stored name. Keep the original filename out of the reservation.
          batch.files.push({ file, type, name: `photo-${receipt.number}.${extensions[type] || "heic"}` });
        }
        void startUpload(batch, undefined, warning);
      } else render();
    }

    choose.addEventListener("click", () => fileInput.click());
    batchPhotographer.addEventListener("change", () => { photographerId = batchPhotographer.value; });
    fileInput.addEventListener("change", () => {
      const picked = Array.from(fileInput.files);
      fileInput.value = "";
      if (picked.length) addFiles(picked);
    });
    clear.addEventListener("click", () => {
      clearSession();
      render();
      choose.focus();
    });

    async function startUpload(batch, retryIndex, selectionWarning) {
      const { household, scope, settings } = current();
      if (!scope || scope.preview || activeUpload || !settings.uploadsOpen || !household) return;
      const retryReceipt = retryIndex === undefined ? null : batch.receipts[retryIndex];
      if (retryReceipt && !canRetry(retryReceipt)) return;
      const attempted = retryReceipt ? [retryReceipt] : batch.receipts;
      const active = { scope, receipts: attempted };
      const returnFocus = retryReceipt && retryReceipt.retry === document.activeElement;
      activeUpload = active;
      warning = selectionWarning;
      flashNotice();
      for (const receipt of attempted) {
        receipt.phase = "queued";
        receipt.transfer = null;
      }
      render();
      if (returnFocus) retryReceipt.stage.focus({ preventScroll: true });

      const sameInvitation = () => getHousehold()?.id === household.id && store.invitationScope === scope;
      const shouldContinue = () => activeUpload === active && sameInvitation();
      const showProgress = ({ index, phase, reason, loadedBytes, totalBytes, percent }) => {
        if (!shouldContinue()) return;
        const receipt = batch.receipts[index];
        const samePhase = receipt.phase === phase;
        Object.assign(receipt, { phase, reason });
        if (Number.isSafeInteger(totalBytes) && totalBytes > 0 && Number.isSafeInteger(loadedBytes) &&
            loadedBytes >= 0 && loadedBytes <= totalBytes) {
          receipt.transfer = { loadedBytes, totalBytes, percent };
        }
        if (samePhase && phase === "uploading") renderTransfer(receipt);
        else {
          renderReceipt(receipt, false, credits().photographers);
          if (!samePhase) renderUploadStatus();
        }
      };
      let result;
      try {
        result = await store.uploadFiles({ householdId: household.id, files: batch.files, uploadId: batch.id,
          retryIndex, shouldContinue, photographerId: batch.photographerId,
          onProgress: showProgress,
          onFilePrepared: ({ index, file, converted, resized }) => {
            if (!shouldContinue()) return;
            const receipt = batch.receipts[index];
            setPhotoPreview(receipt, file);
            if (converted || resized) {
              const kind = converted && resized ? "both" : converted ? "converted" : "resized";
              receipt.prepared = `interface.messages.photo_sharing_upload_preparation_${kind}`;
            }
            renderReceipt(receipt, false, credits().photographers);
          },
          onFileComplete: ({ index, id, receiptToken }) => {
            if (!shouldContinue()) return;
            Object.assign(batch.receipts[index], { id, token: receiptToken });
            showProgress({ index, phase: "uploaded" });
            batch.receipts[index].details.uploaded();
          },
        });
      } catch (_) {
        result = { ok: false, reason: "network" };
      } finally {
        if (activeUpload === active) activeUpload = null;
      }
      if (!sameInvitation()) {
        render();
        return;
      }
      for (const receipt of attempted) {
        if (receipt.phase !== "uploaded" && receipt.phase !== "failed") {
          receipt.phase = "failed";
          receipt.reason = result.reason || "network";
        }
      }
      if (!batch.receipts.some(canRetry)) {
        store.releaseGuestUpload(batch.id);
        batch.files = [];
      }
      const failed = receipts.find(receipt => receipt.phase === "failed");
      warning = warningFor(failed?.reason, current().left) || selectionWarning;
      const complete = attempted.filter(receipt => receipt.phase === "uploaded").length;
      if (complete) flashNotice("saved", { count: complete });
      render();
      if (returnFocus && document.activeElement === retryReceipt.stage && canRetry(retryReceipt) && !retryReceipt.retry.disabled)
        retryReceipt.retry.focus({ preventScroll: true });
    }

    store.subscribe(render);
    return { render };
  }

  window.RSVP_GUEST_PHOTO_SHARING = Object.freeze({ create });
})();
