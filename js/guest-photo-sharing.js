(function () {
  "use strict";

  const formats = new Map([
    ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["png", "image/png"],
    ["webp", "image/webp"], ["avif", "image/avif"], ["heic", "image/heic"],
    ["heif", "image/heif"],
  ]);
  const photoTypes = new Set(formats.values());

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

    function photoCaption(photo) {
      return photoAlbum.photoGroupLabel(photo, { eventName: getEventName?.(), fallbackName: t("Guest photos") });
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
      image.src = photo.src;
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener("error", () => {
        const url = new URL(photo.src, location.href);
        if (url.origin !== location.origin) return;
        const download = dom("a", {}, photo.name);
        download.href = url.href;
        download.download = photo.name;
        entry.replaceChildren(download);
      }, { once: true });
      preview.addEventListener("click", () => {
        const opened = photoAlbum.openPhoto({
          R, T: t, photoId: photo.id, getPhotos: () => visiblePhotos, trigger: preview,
          key: previewKey, getCaption: photoCaption, allowDownload: true,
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

    if (store.previewAlbumOnly) {
      host.append(album);
      const render = () => {
        const settings = store.getSettings();
        const visible = store.isAlbumReady(settings) && settings.albumEnabled === true;
        host.classList.toggle("hidden", !visible);
        renderAlbum(visible);
      };
      store.subscribe(render);
      return { render };
    }

    const upload = dom("section", { class: "panel guest-photo-upload" });
    const label = dom("span", { class: "eyebrow" });
    const title = dom("h2", { id: "guestPhotoSharingTitle" });
    const help = dom("p", { class: "muted" });
    const allowance = dom("div", { class: "guest-photo-allowance" });
    const use = dom("strong", { id: "guestPhotoSharingUsage" });
    const remaining = dom("span", { class: "small muted" });
    const meter = dom("progress");
    const controls = dom("div", { class: "guest-photo-controls" });
    const fileInput = dom("input", { type: "file", class: "hidden" });
    const choose = dom("button", { type: "button", class: "btn" });
    const sample = dom("button", { type: "button", class: "btn secondary" });
    const review = dom("div", { class: "guest-photo-controls guest-photo-selection hidden" });
    const count = dom("strong", { class: "small" });
    const share = dom("button", { type: "button", class: "btn" });
    const clear = dom("button", { type: "button", class: "btn secondary" });
    const unavailable = dom("p", { class: "muted small hidden" });
    const previewHelp = dom("p", { class: "muted small" });
    const status = dom("p", { class: "notice hidden" });

    upload.setAttribute("aria-labelledby", title.id);
    meter.setAttribute("aria-labelledby", use.id);
    status.setAttribute("role", "status");
    fileInput.multiple = true;
    fileInput.accept = "image/*,.heic,.heif";
    controls.append(fileInput, choose);
    if (!store.installed) controls.append(sample);
    review.append(count, share, clear);
    allowance.append(use, meter, remaining);
    upload.append(label, title, help, allowance, controls, review, unavailable, status);
    if (!store.installed) upload.append(previewHelp);
    host.append(upload, album);

    let selection = [], message = null, visibleHousehold = null, visibleProvider = null, visibleScope;
    let uploading = false, uploadId = null;

    function current() {
      const settings = store.getSettings();
      const household = getHousehold();
      const limit = (household?.guestCount || 0) * (settings.perGuestLimit || 0);
      const used = household ? store.getUploadCount(household.id) : 0;
      const left = Math.max(0, limit - used);
      return { settings, household, limit, used, left, scope: store.invitationScope, real: store.isRealLocal(settings) };
    }

    function render() {
      const { settings, household, used, limit, left, scope, real } = current();
      const available = !!(household && store.isDestinationReady(settings));
      const albumVisible = !!(household && settings.albumEnabled && store.isAlbumReady(settings));
      if (visibleHousehold !== household?.id || visibleScope !== scope || (!store.installed &&
          (visibleProvider !== settings.storageProvider || !available || !settings.uploadsOpen))) {
        selection = [];
        uploadId = null;
        message = null;
      }
      visibleHousehold = household?.id;
      visibleProvider = settings.storageProvider;
      visibleScope = scope;
      host.classList.toggle("hidden", !available && !albumVisible);
      upload.classList.toggle("hidden", !available);
      if (!available) {
        renderAlbum(albumVisible);
        return;
      }

      const canShare = settings.uploadsOpen && left > 0;
      label.textContent = t("interface.messages.photo_sharing");
      title.textContent = t("interface.messages.photo_sharing_guest_title");
      help.textContent = t("interface.messages.photo_sharing_guest_help");
      use.textContent = t("interface.messages.photo_sharing_guest_limit", { used, limit });
      remaining.textContent = t("interface.messages.photo_sharing_guest_available", { remaining: left });
      meter.max = Math.max(1, limit);
      meter.value = Math.min(used, limit);
      choose.textContent = t("interface.messages.photo_sharing_choose");
      sample.textContent = t("interface.messages.photo_sharing_sample");
      controls.classList.toggle("hidden", !canShare);
      review.classList.toggle("hidden", !canShare || !selection.length);
      fileInput.disabled = choose.disabled = sample.disabled = clear.disabled = uploading;
      count.textContent = t("interface.messages.photo_sharing_selected", { count: selection.length });
      share.textContent = t("interface.messages.photo_sharing_share");
      clear.textContent = t("Cancel");
      share.disabled = uploading || selection.length > left;
      unavailable.classList.toggle("hidden", canShare);
      unavailable.textContent = t(settings.uploadsOpen ? "interface.messages.photo_sharing_guest_full" : "interface.messages.photo_sharing_guest_closed");
      if (!store.installed) previewHelp.textContent = t(real ? "interface.messages.photo_sharing_guest_local_help"
        : "interface.messages.photo_sharing_guest_preview_help");
      showStatus(status, uploading ? t("interface.messages.photo_sharing_guest_uploading") :
        message && t(message.key, message.params), message?.type);
      renderAlbum(albumVisible);
    }

    function select(files) {
      const { left } = current();
      selection = [];
      uploadId = null;
      if (files.some((file) => !file)) {
        message = { key: "interface.messages.photo_sharing_guest_invalid", type: "warning" };
      } else if (files.length > left) {
        message = { key: "interface.messages.photo_sharing_guest_over_limit", params: { remaining: left }, type: "warning" };
      } else {
        selection = files;
        if (files[0]?.file) uploadId = randomId();
        message = null;
      }
      render();
    }

    choose.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      if (!fileInput.files.length) return;
      const { real } = current();
      const files = Array.from(fileInput.files, (file, index) => {
        const extension = file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
        const type = file.type && file.type !== "application/octet-stream" ? file.type : formats.get(extension);
        if (!photoTypes.has(type) || !file.size) return null;
        const suffix = formats.get(extension) === type ? extension : Array.from(formats.keys()).find((format) => formats.get(format) === type);
        // Keep real bytes in the temporary selection while showing generated names.
        return { name: `photo-${index + 1}.${suffix}`, size: file.size, type, ...(real && { file }) };
      });
      fileInput.value = "";
      select(files);
      if (selection.length) share.focus();
    });
    sample.addEventListener("click", () => {
      const numberedSamples = [1, 2, 3].slice(0, current().left);
      select(numberedSamples.map((number) => ({ name: `sample-photo-${number}.jpg`, size: 2400000, type: "image/jpeg" })));
      if (selection.length) share.focus();
    });
    clear.addEventListener("click", () => {
      select([]);
      choose.focus();
    });
    share.addEventListener("click", async () => {
      const { household, settings, scope } = current();
      if (uploading || !household || !selection.length) return;
      const files = selection;
      const real = !!files[0].file;
      let result;
      if (real) {
        uploading = true;
        message = null;
        render();
        try {
          result = await store.uploadFiles({ householdId: household.id, files, uploadId });
        } catch (_) {
          result = { ok: false, reason: "network" };
        } finally {
          uploading = false;
        }
      } else {
        result = store.addUploads({ householdId: household.id, guestCount: household.guestCount, files });
      }
      const latest = current();
      if (latest.household?.id !== household.id || latest.scope !== scope ||
          (!store.installed && latest.settings.storageProvider !== settings.storageProvider)) {
        render();
        return;
      }
      const chooseAgain = real && ["closed", "invalid", "limit", "size", "upload-conflict"].includes(result.reason);
      if (result.ok || chooseAgain) {
        selection = [];
        uploadId = null;
      }
      if (result.ok) {
        message = {
          key: store.installed ? "interface.messages.photo_sharing_guest_saved" : real
            ? "interface.messages.photo_sharing_guest_local_saved" : "interface.messages.photo_sharing_guest_shared",
          params: { count: result.count ?? files.length },
        };
      } else {
        const errorLabels = {
          limit: "interface.messages.photo_sharing_guest_over_limit",
          storage: "interface.messages.photo_sharing_guest_storage",
          closed: "interface.messages.photo_sharing_guest_closed",
          invalid: "interface.messages.photo_sharing_guest_invalid",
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
