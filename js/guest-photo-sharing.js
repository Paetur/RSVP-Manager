(function () {
  "use strict";

  const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

  function create({ host, t, getHousehold, getEventName, getEventTimezone, getLanguage }) {
    const store = window.RSVP_PHOTO_SHARING;
    const photoAlbum = window.RSVP_PHOTO_ALBUM;
    if (!host || !store || !photoAlbum) return null;

    const R = window.RSVP;
    const { dom, randomId, showStatus } = R;
    const album = dom("section", { class: "panel guest-photo-album hidden" });
    const albumHeading = dom("div", { class: "guest-photo-album-heading" });
    const albumTitle = dom("h2", { id: "guestPhotoAlbumTitle" });
    const albumHelp = dom("p", { class: "muted" });
    const albumEntries = dom("div", { class: "guest-photo-album-groups" });
    const previewKey = "guest-photo-album-preview";
    let visiblePhotos = [], viewer;
    let grouping = "household";
    const groupMenu = photoAlbum.createGroupMenu({
      R, T: t, name: "guestPhotoGrouping", className: "guest-photo-album-choice",
      onChange(value) {
        grouping = value;
        renderAlbum(!album.classList.contains("hidden"));
      },
    });
    albumHeading.append(albumTitle, groupMenu.node);
    album.setAttribute("aria-labelledby", albumTitle.id);
    album.append(albumHeading, albumHelp, albumEntries);

    function photoDetails(photo) {
      const { householdName, guestName, takenAt } = photo.attribution || {};
      return [
        ["Household", householdName || "—"],
        ["Guest", guestName || "—"],
        ["Date taken", photoAlbum.captureDateLabel(takenAt, R, getLanguage?.())],
      ];
    }

    function renderPhoto(photo) {
      const entry = dom("li", { class: "guest-photo-album-entry" });
      entry.dataset.photoId = photo.id;
      if (!photo.src) {
        entry.textContent = photo.name;
        return entry;
      }
      const label = t("interface.messages.pdf_print_preview") + " · " + photo.name;
      const preview = dom("button", {
        class: "guest-photo-album-open", type: "button", title: label,
      });
      preview.setAttribute("aria-label", label);
      preview.setAttribute("aria-haspopup", "dialog");
      const image = dom("img");
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      let source = photo.thumbnailSrc || photo.src;
      image.addEventListener("error", () => {
        if (source !== photo.src) {
          source = photo.src;
          image.src = source;
          return;
        }
        const url = new URL(photo.src, location.href);
        if (url.origin !== location.origin && !store.safeAssetUrl?.(url.href)) return;
        const download = dom("a", {}, photo.name);
        download.href = url.href;
        download.download = photo.name;
        entry.replaceChildren(download);
      });
      image.src = source;
      preview.addEventListener("click", () => {
        const opened = photoAlbum.openPhoto({
          R, T: t, photoId: photo.id, getPhotos: () => visiblePhotos, trigger: preview,
          key: previewKey, getReviewDetails: photoDetails, allowDownload: true,
        });
        if (!opened) return;
        viewer = opened;
        viewer.dialog.addEventListener("close", () => {
          if (viewer === opened) viewer = null;
          if (!preview.isConnected && !album.classList.contains("hidden")) {
            const current = [...albumEntries.querySelectorAll("[data-photo-id]")]
              .find(node => node.dataset.photoId === photo.id);
            (current?.querySelector("button, a") || groupMenu.node.querySelector("summary"))
              ?.focus({ preventScroll: true });
          }
        }, { once: true });
      });
      preview.append(image);
      entry.append(preview);
      return entry;
    }

    function renderAlbum(visible) {
      album.classList.toggle("hidden", !visible);
      const photos = visible ? store.getAlbum() : [];
      visiblePhotos = [];
      albumEntries.replaceChildren();
      groupMenu.node.classList.toggle("hidden", !photos.length);
      if (!photos.length) groupMenu.close();
      if (visible) {
        albumTitle.textContent = t("interface.messages.photo_sharing_album");
        albumHelp.textContent = t(photos.length ? "interface.messages.photo_sharing_guest_album_help" : "interface.messages.photo_sharing_guest_album_empty");
      }
      if (!photos.length) {
        viewer?.refresh();
        return;
      }
      groupMenu.render(grouping);
      const attribution = { eventName: getEventName?.(), fallbackName: t("Guest photos") };
      const groups = photoAlbum.groups(photos, {
        R, T: t, grouping, language: getLanguage?.(), timeZone: getEventTimezone?.(), ...attribution,
      });
      visiblePhotos = groups.flatMap(group => group.photos);
      for (const { label, photos: entries } of groups) {
        const list = dom("ul", { class: "guest-photo-album-entries" });
        list.append(...entries.map(renderPhoto));
        if (label) {
          const group = dom("section", { class: "guest-photo-album-group" });
          group.append(dom("h3", {}, label), list);
          albumEntries.append(group);
        } else {
          albumEntries.append(list);
        }
      }
      viewer?.refresh();
    }

    const upload = dom("section", { class: "panel guest-photo-upload" });
    const label = dom("span", { class: "eyebrow" });
    const title = dom("h2", { id: "guestPhotoSharingTitle" });
    const help = dom("p", { id: "guestPhotoSharingHelp", class: "muted" });
    const allowance = dom("div", { class: "guest-photo-allowance" });
    const use = dom("strong", { id: "guestPhotoSharingUsage" });
    const remaining = dom("span", { class: "small muted" });
    const meter = dom("progress");
    const controls = dom("div", { class: "guest-photo-controls" });
    const fileInput = dom("input", { type: "file", class: "hidden" });
    const choose = dom("button", { type: "button", class: "btn" });
    const review = dom("div", { class: "guest-photo-controls guest-photo-selection hidden" });
    const count = dom("strong", { class: "small" });
    const share = dom("button", { type: "button", class: "btn" });
    const clear = dom("button", { type: "button", class: "btn secondary" });
    const unavailable = dom("p", { class: "muted small hidden" });
    const status = dom("p", { id: "guestPhotoSharingStatus", class: "notice hidden" });
    const uploadProgress = dom("progress", { class: "photo-sharing-upload-progress hidden" });
    const progressLabels = {
      preparing: "interface.messages.photo_sharing_upload_preparing",
      uploading: "interface.messages.photo_sharing_upload_transferring",
      verifying: "interface.messages.photo_sharing_upload_verifying",
    };

    upload.setAttribute("aria-labelledby", title.id);
    share.setAttribute("aria-describedby", help.id);
    meter.setAttribute("aria-labelledby", use.id);
    status.setAttribute("role", "status");
    uploadProgress.setAttribute("aria-labelledby", status.id);
    fileInput.multiple = true;
    fileInput.accept = store.acceptTypes;
    controls.append(fileInput, choose);
    review.append(count, share, clear);
    allowance.append(use, meter, remaining);
    upload.append(label, title, help, allowance, controls, review, unavailable, uploadProgress, status);
    host.append(upload, album);

    let selection = [], message = null, visibleHousehold = null, visibleScope;
    let activeUpload = null, uploadId = null, retrying = false;

    function current() {
      const settings = store.getSettings();
      const household = getHousehold();
      const limit = settings.maxPerHousehold;
      const left = Math.min(limit, store.getRemaining());
      const used = limit - left;
      return { settings, household, limit, used, left, scope: store.invitationScope };
    }

    function resetSelection() {
      selection = [];
      uploadId = null;
      retrying = false;
      message = null;
    }

    function renderUploadStatus(householdId, scope) {
      const attempt = activeUpload?.householdId === householdId && activeUpload?.scope === scope ? activeUpload : null;
      const progress = attempt?.progress;
      const key = progressLabels[progress?.phase];
      const text = attempt
        ? t(key || "interface.messages.photo_sharing_guest_uploading", progress)
        : message && t(message.key, message.params);
      const type = attempt ? "info" : message?.type || "info";
      if (status.textContent !== (text || "") || status.dataset.notificationType !== type)
        showStatus(status, text, type);
      uploadProgress.classList.toggle("hidden", !progress);
    }

    function render() {
      const { settings, household, used, limit, left, scope } = current();
      const available = !!(household && store.isDestinationReady(settings));
      const albumVisible = !!(household && settings.albumEnabled && store.isAlbumReady(settings));
      if (visibleHousehold !== household?.id || visibleScope !== scope) resetSelection();
      visibleHousehold = household?.id;
      visibleScope = scope;
      host.classList.toggle("hidden", !available && !albumVisible);
      upload.classList.toggle("hidden", !available);
      if (!available) {
        renderAlbum(albumVisible);
        return;
      }

      const canChoose = settings.uploadsOpen && left > 0;
      const canShare = canChoose || (settings.uploadsOpen && retrying && selection.length > 0);
      const preview = scope?.preview === true;
      const uploading = !!activeUpload;
      const pickerFull = selection.length >= Math.min(left, store.maxFilesPerBatch);
      label.textContent = t("interface.messages.photo_sharing");
      title.textContent = t("interface.messages.photo_sharing_guest_title");
      help.textContent = t(preview ? "interface.messages.guest_preview_discard" : "interface.messages.photo_sharing_guest_help");
      use.textContent = t("interface.messages.photo_sharing_guest_limit", { used, limit });
      remaining.textContent = t("interface.messages.photo_sharing_guest_available", { remaining: left });
      meter.max = Math.max(1, limit);
      meter.value = Math.min(used, limit);
      choose.textContent = t("interface.messages.photo_sharing_choose");
      controls.classList.toggle("hidden", !canChoose);
      review.classList.toggle("hidden", !canShare || !selection.length);
      fileInput.disabled = choose.disabled = uploading || retrying || pickerFull;
      clear.disabled = uploading;
      count.textContent = t("interface.messages.photo_sharing_selected", { count: selection.length });
      share.textContent = t(retrying ? "Retry" : "interface.messages.photo_sharing_share");
      clear.textContent = t("Cancel");
      share.disabled = preview || uploading || (!retrying && selection.length > left);
      unavailable.classList.toggle("hidden", canShare);
      unavailable.textContent = t(settings.uploadsOpen ? "interface.messages.photo_sharing_guest_full" : "interface.messages.photo_sharing_guest_closed");
      renderUploadStatus(household?.id, scope);
      renderAlbum(albumVisible);
    }

    function addFiles(picked) {
      if (activeUpload || retrying) return;
      const { left } = current();
      const available = Math.max(0, Math.min(left, store.maxFilesPerBatch) - selection.length);
      const { files, reason } = store.prepareUploadFiles(picked, available);
      // Keep selected photos across picker openings and avoid sharing guests' filenames.
      if (files.length) {
        const added = files.map(({ file, type }, index) => ({
          file, type, size: file.size, name: `photo-${selection.length + index + 1}.${extensions[type]}`,
        }));
        selection = [...selection, ...added];
        uploadId = randomId();
      }
      const warning = {
        invalid: "Choose JPEG, PNG, or WebP photos.",
        size: "interface.messages.photo_sharing_guest_upload_too_large",
        limit: "interface.messages.photo_sharing_guest_over_limit",
      }[reason];
      message = warning ? { key: warning, params: { remaining: available }, type: "warning" } : null;
      render();
      if (selection.length && !share.disabled) share.focus();
    }

    choose.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      if (!fileInput.files.length) return;
      const picked = Array.from(fileInput.files);
      fileInput.value = "";
      addFiles(picked);
    });
    clear.addEventListener("click", () => {
      resetSelection();
      render();
      choose.focus();
    });
    share.addEventListener("click", async () => {
      const { household, scope } = current();
      if (scope?.preview || activeUpload || share.disabled || !household || !selection.length) return;
      const files = selection;
      const attempt = {
        householdId: household.id, scope,
        progress: { phase: "preparing", current: 1, total: files.length },
      };
      activeUpload = attempt;
      message = null;
      render();
      let result;
      try {
        const onProgress = progress => {
          if (activeUpload !== attempt || getHousehold()?.id !== household.id || store.invitationScope !== scope) return;
          attempt.progress = progress;
          renderUploadStatus(household.id, scope);
        };
        result = await store.uploadFiles({ householdId: household.id, files, uploadId, onProgress });
      } catch (_) {
        result = { ok: false, reason: "network" };
      } finally {
        activeUpload = null;
      }
      const latest = current();
      if (latest.household?.id !== household.id || latest.scope !== scope) {
        render();
        return;
      }
      const chooseAgain = ["closed", "invalid", "limit", "size", "upload-conflict"].includes(result.reason);
      if (result.ok || chooseAgain) resetSelection();
      retrying = !result.ok && !chooseAgain;
      if (result.ok) {
        message = {
          key: "interface.messages.photo_sharing_guest_saved",
          params: { count: result.count ?? files.length },
        };
      } else {
        const errorLabels = {
          limit: "interface.messages.photo_sharing_guest_over_limit",
          storage: "interface.messages.photo_sharing_guest_storage",
          closed: "interface.messages.photo_sharing_guest_closed",
          invalid: "Choose JPEG, PNG, or WebP photos.",
          size: "interface.messages.photo_sharing_guest_upload_too_large",
        };
        message = {
          key: errorLabels[result.reason] || "interface.messages.photo_sharing_guest_upload_failed",
          params: { remaining: latest.left },
          type: "warning",
        };
      }
      render();
      if (result.ok || chooseAgain) {
        status.tabIndex = -1;
        status.focus();
      }
    });

    store.subscribe(render);
    return { render };
  }

  window.RSVP_GUEST_PHOTO_SHARING = Object.freeze({ create });
})();
