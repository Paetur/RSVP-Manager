(function () {
  "use strict";

  const groupingOptions = [
    ["household", "Household"],
    ["date", "Date"],
    ["admin", "A–Z"],
  ];
  const organizer = photo => photo.source === "organizer";
  const compare = (left, right) => left === right ? 0 : left < right ? -1 : 1;

  function photoGroupLabel(photo, { eventName, fallbackName } = {}) {
    return (organizer(photo) ? eventName : photo.householdName) || fallbackName;
  }

  function uploadDate(photo) {
    const uploaded = Date.parse(photo.uploadedAt);
    return Number.isFinite(uploaded) ? uploaded : Date.parse(photo.takenAt);
  }

  function captureDate(takenAt) {
    if (typeof takenAt !== "string") return null;
    const day = takenAt.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    const date = day && new Date(day);
    const localCapture = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(takenAt);
    const time = Date.parse(localCapture ? takenAt + "Z" : takenAt);
    if (date && Number.isFinite(time) && Number.isFinite(+date) && date.toISOString().startsWith(day))
      return { day, time };
    return null;
  }

  function captureDateLabel(takenAt, R, language) {
    const date = captureDate(takenAt);
    return date ? R.formatDate(date.day, language) : "—";
  }

  const galleryDefaults = Object.freeze({
    open: "home", order: "custom", group: "both", sort: "taken", dir: "asc", size: "medium", allow: false,
  });
  const galleryOptions = {
    open: { home: "Albums", all: "All photos" },
    order: { custom: "Organizer order", alpha: "Alphabetical", recent: "Recently updated" },
    group: { both: "Album and date", album: "Album", day: "Date", none: "None" },
    sort: { taken: "Date taken", upload: "Date uploaded", approve: "Date approved" },
    dir: { asc: "Oldest first", desc: "Newest first" },
    size: { small: "Small", medium: "Medium", large: "Large" },
  };

  function galleryDate(photo, sort) {
    if (sort === "upload" || sort === "approve") return Date.parse(sort === "upload" ? photo.uploadedAt : photo.approvedAt);
    return captureDate(photo.attribution?.takenAt ?? photo.takenAt)?.time ?? NaN;
  }

  function sortGalleryPhotos(photos, rule, photoIds = []) {
    if (rule.sort === "manual") {
      const rank = new Map(photoIds.map((id, index) => [id, index]));
      return [...photos].sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
    }
    // Preserve incoming order for ties and leave undated photos last in either direction.
    const direction = rule.dir === "desc" ? -1 : 1;
    const times = new Map(photos.map(photo => [photo, galleryDate(photo, rule.sort)]));
    return [...photos].sort((a, b) => {
      const x = times.get(a), y = times.get(b);
      return Number.isFinite(x) && Number.isFinite(y) ? direction * compare(x, y)
        : Number(Number.isFinite(y)) - Number(Number.isFinite(x));
    });
  }

  function galleryAlbums(photos, albums, order, language) {
    const byId = new Map(albums.map(item => [item.id, { item, photos: [], recent: 0 }]));
    for (const photo of photos) for (const id of photo.albumIds || []) {
      const group = byId.get(id);
      if (!group) continue;
      group.photos.push(photo);
      group.recent = Math.max(group.recent, Date.parse(photo.approvedAt) || Date.parse(photo.uploadedAt) || 0);
    }
    const groups = [...byId.values()].filter(group => group.photos.length);
    if (order === "alpha") {
      const collator = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
      groups.sort((a, b) => collator.compare(a.item.title, b.item.title));
    } else if (order === "recent") groups.sort((a, b) => b.recent - a.recent);
    return groups;
  }

  function gallerySections(photos, albums, rule, language) {
    const sorted = sortGalleryPhotos(photos, rule);
    if (!albums.length || !["album", "both"].includes(rule.group)) return [{ item: null, photos: sorted }];
    const remaining = new Set(sorted);
    const groups = galleryAlbums(sorted, albums, rule.order, language);
    for (const group of groups) group.photos = group.photos.filter(photo => remaining.delete(photo));
    if (remaining.size) groups.push({ item: null, photos: [...remaining] });
    return groups.filter(group => group.photos.length);
  }

  function groupsByDate(photos, { R, T, language, timeZone }) {
    const dates = photos.map(photo => {
      const timestamp = uploadDate(photo);
      return { photo, timestamp: Number.isFinite(timestamp) ? timestamp : -Infinity };
    });
    dates.sort((left, right) => compare(right.timestamp, left.timestamp));
    const groups = new Map();
    for (const { photo, timestamp } of dates) {
      const day = Number.isFinite(timestamp)
        ? R.zonedInput(new Date(timestamp).toISOString(), timeZone || "UTC").slice(0, 10)
        : "";
      if (!groups.has(day)) groups.set(day, {
        key: day,
        label: day ? R.formatDate(day, language) : T("Unknown date"),
        photos: [],
      });
      groups.get(day).photos.push(photo);
    }
    return [...groups.values()];
  }

  function orderedPhotos(photos, language) {
    const alphabetical = new Intl.Collator(language, { sensitivity: "base", numeric: true });
    return [...photos].sort((left, right) => alphabetical.compare(left.name, right.name));
  }

  function groups(photos, { R, T, grouping = "household", language = "en", timeZone, eventName, fallbackName }) {
    const sorted = orderedPhotos(photos, language);
    const organizerPhotos = sorted.filter(organizer);
    const householdPhotos = sorted.filter(photo => !organizer(photo));
    const pinned = organizerPhotos.length
      ? [{ key: "organizer", label: photoGroupLabel(organizerPhotos[0], { eventName, fallbackName }), photos: organizerPhotos }]
      : [];
    if (grouping === "date") return [...pinned, ...groupsByDate(householdPhotos, { R, T, language, timeZone })];
    if (grouping === "admin")
      return householdPhotos.length ? [...pinned, { key: "", label: "", photos: householdPhotos }] : pinned;

    const byHousehold = new Map();
    for (const photo of householdPhotos) {
      const household = photo.householdId ?? photo.householdName ?? "";
      const key = "household:" + household;
      if (!byHousehold.has(key)) {
        byHousehold.set(key, {
          key,
          label: photoGroupLabel(photo, { eventName, fallbackName }),
          photos: [],
        });
      }
      byHousehold.get(key).photos.push(photo);
    }
    return [...pinned, ...byHousehold.values()];
  }

  function createGroupMenu({ R, T, name, className, onChange, options = groupingOptions,
    heading = () => T("Group by"), closeOnChange = false, selectionLabel }) {
    const node = R.dom("details", { class: "template-choice invite-toolbar-choice photo-album-group-choice " + className });
    const summary = R.dom("summary");
    const title = R.dom("span", { class: "filter-choice-label" });
    const selected = selectionLabel && R.dom("strong", { class: "order-choice-value" });
    const popup = R.dom("div", { class: "template-choice-menu" });
    const fieldset = R.dom("fieldset", { class: "invite-layout-choices invite-grouping-choices" });
    const legend = R.dom("legend", { class: "sr-only" });
    const description = R.dom("small", { id: name + "-admin-description", class: "micro photo-album-order-description" });
    fieldset.append(legend);
    const choices = options.map(([value, label]) => {
      const item = R.dom("label", { class: "invite-layout-choice" });
      const radio = R.dom("input", { type: "radio", name, value });
      const labelBox = R.dom("span");
      const caption = R.dom("span");
      labelBox.append(caption);
      if (value === "admin") {
        caption.id = name + "-admin-label";
        radio.setAttribute("aria-labelledby", caption.id);
        radio.setAttribute("aria-describedby", description.id);
        labelBox.append(description);
      }
      item.append(radio, labelBox);
      fieldset.append(item);
      return { radio, caption, label, value };
    });
    summary.append(title);
    if (selected) {
      node.classList.add("order-choice");
      summary.append(selected);
    }
    popup.append(fieldset);
    node.append(summary, popup);

    function closeOutside(event) {
      if (node.open && !node.contains(event.target)) node.open = false;
    }
    const outsideEvents = ["pointerdown", "focusin"];
    node.addEventListener("toggle", () => {
      for (const event of outsideEvents) {
        if (node.open && node.isConnected) document.addEventListener(event, closeOutside);
        else document.removeEventListener(event, closeOutside);
      }
    });
    node.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !node.open) return;
      event.preventDefault();
      event.stopPropagation();
      node.open = false;
      summary.focus();
    });
    fieldset.addEventListener("change", event => {
      if (closeOnChange) {
        node.open = false;
        summary.focus();
      }
      onChange(event.target.value);
    });
    function render(value) {
      title.textContent = legend.textContent = heading();
      description.textContent = T("Organizer’s saved order");
      for (const { radio, caption, label, value: option } of choices) {
        radio.checked = value === option;
        caption.textContent = T(label);
        if (selected && radio.checked) selected.textContent = selectionLabel(caption.textContent, option);
      }
    }
    function close() {
      node.open = false;
      for (const event of outsideEvents) document.removeEventListener(event, closeOutside);
    }
    return { node, render, close };
  }

  // The same radio menu drives the device profiles and the Food density control.
  function createViewMenu({ R, T, name, group, className, onChange, options }) {
    const menu = createGroupMenu({
      R, T, name, className, onChange,
      heading: () => T("View by"), closeOnChange: true, selectionLabel: label => label,
      options: options || [["phone", "Phone"], ["tablet", "Tablet"], ["desktop", "Desktop"]],
    });
    if (group) menu.node.setAttribute("name", group);
    return menu;
  }

  function createListView({ R, T, name, before, list }) {
    const menu = createViewMenu({
      R, T, name, className: "invite-order-menu list-view",
      options: [["detail", "Details"], ["compact", "Compact"]],
      onChange(value) {
        list.dataset.view = value;
        menu.render(value);
      },
    });
    menu.node.id = name;
    menu.node.firstChild.setAttribute("aria-controls", list.id);
    before.before(menu.node);
    list.dataset.view = "detail";
    return () => menu.render(list.dataset.view);
  }

  function trustedPhotoUrl(src) {
    try {
      const url = new URL(src, location.href);
      if ((url.protocol === "https:" || url.protocol === "http:") &&
          (url.origin === location.origin || window.RSVP_PHOTO_SHARING?.safeAssetUrl?.(url.href))) return url.href;
    } catch {
      return undefined;
    }
  }

  function adminMediaIdentity(src) {
    if (!src) return "";
    const href = trustedPhotoUrl(src);
    if (!href) return src;
    const url = new URL(href);
    if (!url.pathname.endsWith("/functions/v1/photo-sharing")) return href;
    const token = /^([0-9a-f-]{36})\.\d{10}\.(admin(?:-thumb|-delete-thumb)?)\.[A-Za-z0-9+/]{43}=$/
      .exec(url.searchParams.get("media") || "");
    if (!token) return href;
    // The signed URL changes on refresh, while the photo and its access scope stay the same.
    url.searchParams.set("media", `${token[1]}.${token[2]}`);
    return url.href;
  }

  function glyph(path) {
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const drawing = document.createElementNS(ns, "path");
    drawing.setAttribute("d", path);
    icon.append(drawing);
    return icon;
  }

  function openPhoto({ R, T, photoId, getPhotos, trigger, key, allowDownload = false,
    getDownloadSrc, getReviewDetails, getReviewActions, getDiscussion, onSlideshow, preserveAdminImage = false }) {
    const popups = window.RSVP_POPUPS;
    const available = () => getPhotos().filter(photo => photo.src);
    if (!popups || popups.get(key) || !available().some(photo => photo.id === photoId)) return;
    const dialog = popups.create(key, { class: "photo-sharing-photo-view" }, trigger);
    const title = R.dom("h2", { id: key + "-title" }, T("Preview"));
    const frame = R.dom("div", { class: "photo-viewer-frame" });
    const picture = R.dom("div", { class: "photo-viewer-picture" });
    const footer = R.dom("div", { class: "photo-viewer-footer" });
    const position = R.dom("span", { class: "micro" });
    position.setAttribute("role", "status");
    const actions = R.dom("div", { class: "form-actions photo-viewer-actions" });
    const reviewPanel = R.dom("div", { class: "photo-viewer-review-panel" });
    const discussion = getDiscussion && R.dom("div", { class: "guest-photo-discussion" });
    reviewPanel.classList.toggle("photo-viewer-metadata-only", !getReviewActions);
    const reviewDetails = R.dom("dl", { class: "photo-viewer-review-details" });
    const reviewControls = R.dom("div", { class: "photo-viewer-review-controls" });
    const reviewActions = R.dom("div", { class: "photo-viewer-review-actions" });
    reviewPanel.append(reviewDetails);
    if (getReviewActions) {
      reviewControls.append(R.dom("span", { class: "photo-viewer-review-label" }, T("Action")), reviewActions);
      reviewPanel.append(reviewControls);
    }
    const feedback = R.dom("p", { class: "micro" });
    feedback.setAttribute("role", "status");
    feedback.hidden = true;
    const close = R.dom("button", { type: "button", class: "btn secondary" }, T("Close"));
    close.addEventListener("click", () => dialog.close());
    const download = R.dom("a", { class: "btn secondary photo-viewer-download" });
    download.append(glyph("M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"), R.dom("span", {}, T("Download")));
    download.addEventListener("click", async event => {
      const href = download.getAttribute("href");
      if (!href || new URL(href, location.href).origin === location.origin) return;
      event.preventDefault();
      if (!window.RSVP_PHOTO_SHARING?.safeAssetUrl?.(href)) return;
      const filename = download.download;
      try {
        const response = await fetch(href, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (dialog.open && download.getAttribute("href") === href) R.dl(filename, blob, blob.type);
      } catch (_) {
        if (dialog.open && download.getAttribute("href") === href) position.textContent = T("Photo sharing is unavailable.");
      }
    });
    let currentId = photoId, displayedId, displayedSource, displayedIndex = 0, actionKey;
    const popup = {
      dialog, refresh,
      get photoId() { return currentId; },
      announce(message, failed) {
        feedback.textContent = message;
        feedback.classList.toggle("photo-sharing-error", Boolean(failed));
        feedback.hidden = !message;
      },
    };

    function navigation(label, keyName, className, path, step) {
      const button = R.dom("button", { type: "button", class: "photo-viewer-nav " + className, title: T(label) });
      button.setAttribute("aria-label", T(label));
      button.setAttribute("aria-keyshortcuts", keyName);
      button.append(glyph(path));
      button.addEventListener("click", () => move(step));
      return button;
    }
    const previous = navigation("Previous", "ArrowLeft", "photo-viewer-previous", "m15 5-7 7 7 7", -1);
    const next = navigation("Next", "ArrowRight", "photo-viewer-next", "m9 5 7 7-7 7", 1);

    function displayPhoto(photo) {
      const source = preserveAdminImage ? adminMediaIdentity(photo.src) : photo.src;
      const downloadSrc = getDownloadSrc ? getDownloadSrc(photo) : allowDownload && photo.src;
      const href = downloadSrc && trustedPhotoUrl(downloadSrc);
      download.hidden = !href;
      if (href) {
        if (download.getAttribute("href") !== href) download.href = href;
        download.download = photo.name;
      } else {
        download.removeAttribute("href");
        download.removeAttribute("download");
      }
      if (displayedId === photo.id && displayedSource === source &&
          (!preserveAdminImage || picture.firstElementChild?.matches("img"))) return;
      displayedId = photo.id;
      displayedSource = source;
      const image = R.dom("img");
      image.alt = title.textContent;
      image.addEventListener("error", () => {
        if (!picture.contains(image)) return;
        const latestUrl = download.getAttribute("href");
        if (preserveAdminImage && latestUrl && image.src !== latestUrl) {
          image.src = latestUrl;
          return;
        }
        if (!latestUrl) {
          image.replaceWith(R.dom("span", { class: "muted" }, T("Photo sharing is unavailable.")));
          return;
        }
        const fallback = R.dom("a", { class: "btn secondary" }, T("Download"));
        fallback.href = latestUrl;
        fallback.download = photo.name;
        image.replaceWith(fallback);
      });
      picture.replaceChildren(image);
      image.src = photo.src;
    }

    function updateReviewActions(photo, focusAction) {
      const buttons = getReviewActions(photo, popup);
      reviewControls.hidden = !buttons.length;
      const focused = reviewActions.contains(document.activeElement) ? document.activeElement : null;
      const identity = [photo.id, ...buttons.map(button => button.dataset.photoReviewAction)].join(":");
      if (identity !== actionKey) {
        actionKey = identity;
        reviewActions.replaceChildren(...buttons);
      } else {
        buttons.forEach((button, index) => { reviewActions.children[index].disabled = button.disabled; });
      }
      if (focusAction || focused && (!focused.isConnected || focused.disabled)) {
        const preferred = focusAction || focused.dataset.photoReviewAction;
        const enabled = [...reviewActions.children].filter(button => !button.disabled);
        const button = enabled.find(item => item.dataset.photoReviewAction === preferred);
        (button || enabled[0] || close).focus({ preventScroll: true });
      }
    }

    function refresh({ advanceOnRemoval = false, focusAction } = {}) {
      const photos = available();
      let index = photos.findIndex(photo => photo.id === currentId);
      if (index < 0 && advanceOnRemoval && photos.length) {
        index = Math.min(displayedIndex, photos.length - 1);
        currentId = photos[index].id;
      }
      if (index < 0) {
        dialog.close();
        return;
      }
      displayedIndex = index;
      const photo = photos[index];
      displayPhoto(photo);
      if (getReviewDetails) {
        reviewDetails.replaceChildren(...getReviewDetails(photo).map(([label, value]) => {
          const field = R.dom("div");
          const term = R.dom("dt", { class: "photo-viewer-review-label" }, T(label));
          const detail = R.dom("dd");
          detail.append(value);
          field.append(term, detail);
          return field;
        }));
      }
      if (getReviewActions) updateReviewActions(photo, focusAction);
      if (getDiscussion) {
        const thread = getDiscussion(photo);
        discussion.hidden = !thread;
        if (!thread) discussion.replaceChildren();
        else if (discussion.firstElementChild !== thread) discussion.replaceChildren(thread);
      }
      const count = `${index + 1} / ${photos.length}`;
      if (position.textContent !== count) position.textContent = count;
      const focus = document.activeElement;
      previous.disabled = index === 0;
      next.disabled = index === photos.length - 1;
      if (focus === previous && previous.disabled) (next.disabled ? close : next).focus({ preventScroll: true });
      if (focus === next && next.disabled) (previous.disabled ? close : previous).focus({ preventScroll: true });
    }

    function move(step) {
      if (dialog.querySelector(".inline-confirmation[open]")) return;
      const photos = available();
      const index = photos.findIndex(photo => photo.id === currentId);
      const target = index < 0 ? null : photos[index + step];
      if (target) currentId = target.id;
      refresh();
    }

    dialog.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "Escape") {
        const confirmation = dialog.querySelector(".inline-confirmation[open]");
        if (!confirmation) return;
        event.preventDefault();
        event.stopPropagation();
        confirmation.close();
        return;
      }
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step || event.target.closest("textarea, input, select, [contenteditable]")) return;
      event.preventDefault();
      event.stopPropagation();
      move(step);
    }, true);
    if (getReviewActions && !getReviewDetails) actions.append(reviewActions);
    if (onSlideshow) {
      const play = R.dom("button", { type: "button", class: "btn secondary" }, T("Slideshow"));
      play.addEventListener("click", () => onSlideshow(play, currentId));
      actions.append(play);
    }
    if (allowDownload || getDownloadSrc) actions.append(download);
    actions.append(close);
    frame.append(picture, previous, next);
    footer.append(position, actions);
    dialog.setAttribute("aria-labelledby", title.id);
    dialog.append(title, frame);
    if (getReviewDetails) dialog.append(reviewPanel);
    if (discussion) dialog.append(discussion);
    dialog.append(footer);
    if (getReviewActions) dialog.append(feedback);
    refresh();
    dialog.openInline();
    close.focus();
    return popup;
  }

  window.RSVP_PHOTO_ALBUM = Object.freeze({ groups, groupsByDate, orderedPhotos, photoGroupLabel, createGroupMenu, createViewMenu, createListView,
    captureDate, captureDateLabel, openPhoto, adminMediaIdentity, glyph, galleryDefaults, galleryOptions, galleryDate,
    sortGalleryPhotos, galleryAlbums, gallerySections });
})();
