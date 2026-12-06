(function () {
  "use strict";

  const groupingOptions = [
    ["household", "Household"],
    ["date", "Date"],
    ["admin", "A–Z"],
  ];
  const organizer = photo => photo.source === "organizer";
  const eventCategoryId = "organizer-event";
  const eventPhoto = photo => organizer(photo) && (!photo.categoryId || photo.categoryId === eventCategoryId);
  const compare = (left, right) => left === right ? 0 : left < right ? -1 : 1;

  function photoGroupLabel(photo, { eventName, fallbackName } = {}) {
    return photo.categoryName || (eventPhoto(photo) ? eventName : photo.householdName) || fallbackName;
  }

  function uploadDate(photo) {
    const uploaded = Date.parse(photo.uploadedAt);
    return Number.isFinite(uploaded) ? uploaded : Date.parse(photo.takenAt);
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
    const position = photo => Number.isSafeInteger(photo.order) && photo.order >= 0 ? photo.order : Infinity;
    return [...photos].sort((left, right) =>
      compare(position(left), position(right)) || alphabetical.compare(left.name, right.name));
  }

  function groups(photos, { R, T, grouping = "household", language = "en", timeZone, eventName, fallbackName }) {
    const sorted = orderedPhotos(photos, language);
    const organizerPhotos = sorted.filter(eventPhoto);
    const householdPhotos = sorted.filter(photo => !eventPhoto(photo));
    const pinned = organizerPhotos.length
      ? [{ key: "organizer", label: photoGroupLabel(organizerPhotos[0], { eventName, fallbackName }), photos: organizerPhotos }]
      : [];
    if (grouping === "date") return [...pinned, ...groupsByDate(householdPhotos, { R, T, language, timeZone })];
    if (grouping === "admin")
      return householdPhotos.length ? [...pinned, { key: "", label: "", photos: householdPhotos }] : pinned;

    const byHousehold = new Map();
    for (const photo of householdPhotos) {
      const household = photo.categoryId ?? photo.householdKey ?? photo.householdId ?? photo.householdName ?? "";
      const key = "household:" + household;
      if (!byHousehold.has(key)) {
        byHousehold.set(key, {
          key,
          label: photoGroupLabel(photo, { eventName, fallbackName }),
          photos: [],
          rank: Number.isSafeInteger(photo.categoryOrder) ? photo.categoryOrder : Infinity,
        });
      }
      byHousehold.get(key).photos.push(photo);
    }
    return [...pinned, ...[...byHousehold.values()].sort((a, b) => compare(a.rank, b.rank))];
  }

  function createGroupMenu({ R, T, name, className, onChange, options = groupingOptions,
    heading = () => T("Group by"), closeOnChange = false }) {
    const node = R.dom("details", { class: "template-choice invite-toolbar-choice photo-album-group-choice " + className });
    const summary = R.dom("summary");
    const title = R.dom("span", { class: "filter-choice-label" });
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
      }
    }
    function close() {
      node.open = false;
      for (const event of outsideEvents) document.removeEventListener(event, closeOutside);
    }
    return { node, render, close };
  }

  function sameOriginPhotoUrl(src) {
    try {
      const url = new URL(src, location.href);
      if (url.origin === location.origin && (url.protocol === "https:" || url.protocol === "http:"))
        return url.href;
    } catch {
      return undefined;
    }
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

  function openPhoto({ R, T, photoId, getPhotos, trigger, key, getCaption, allowDownload = false, reviewAction }) {
    const popups = window.RSVP_POPUPS;
    const available = () => getPhotos().filter(photo => photo.src);
    if (!popups || popups.get(key) || !available().some(photo => photo.id === photoId)) return;
    const dialog = popups.create(key, { class: "photo-sharing-photo-view" }, trigger);
    const title = R.dom("h2", { id: key + "-title" });
    const caption = R.dom("p", { class: "micro photo-viewer-caption" });
    const frame = R.dom("div", { class: "photo-viewer-frame" });
    const picture = R.dom("div", { class: "photo-viewer-picture" });
    const footer = R.dom("div", { class: "photo-viewer-footer" });
    const position = R.dom("span", { class: "micro" });
    position.setAttribute("role", "status");
    const actions = R.dom("div", { class: "form-actions photo-viewer-actions" });
    const reviewActions = R.dom("div", { class: "photo-viewer-review-actions" });
    const close = R.dom("button", { type: "button", class: "btn secondary" }, T("Close"));
    close.addEventListener("click", () => dialog.close());
    const download = R.dom("a", { class: "btn secondary photo-viewer-download" });
    download.append(glyph("M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"), R.dom("span", {}, T("Download")));
    let currentId = photoId, displayedId, displayedSource, displayedIndex = 0, actionKey;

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
      title.textContent = photo.name;
      caption.textContent = getCaption?.(photo) || "";
      if (displayedId === photo.id && displayedSource === photo.src) return;
      displayedId = photo.id;
      displayedSource = photo.src;
      const href = sameOriginPhotoUrl(photo.src);
      download.hidden = !href;
      if (href) {
        download.href = href;
        download.download = photo.name;
      } else {
        download.removeAttribute("href");
        download.removeAttribute("download");
      }
      const image = R.dom("img");
      image.alt = photo.name;
      image.addEventListener("error", () => {
        if (!href || !picture.contains(image)) return;
        const fallback = R.dom("a", { class: "btn secondary" }, T("Download") + " · " + photo.name);
        fallback.href = href;
        fallback.download = photo.name;
        image.replaceWith(fallback);
      }, { once: true });
      picture.replaceChildren(image);
      image.src = photo.src;
    }

    function refresh({ advanceOnRemoval = false } = {}) {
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
      if (reviewAction) {
        const action = reviewAction(photo);
        const identity = action ? photo.id + ":" + photo.status : "";
        if (identity !== actionKey) {
          const focused = reviewActions.contains(document.activeElement);
          actionKey = identity;
          reviewActions.replaceChildren(...(action ? [action] : []));
          if (focused) (action || close).focus({ preventScroll: true });
        }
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
      const photos = available();
      const index = photos.findIndex(photo => photo.id === currentId);
      const target = index < 0 ? null : photos[index + step];
      if (target) currentId = target.id;
      refresh();
    }

    dialog.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      event.stopPropagation();
      move(step);
    });
    if (reviewAction) actions.append(reviewActions);
    if (allowDownload) actions.append(download);
    actions.append(close);
    frame.append(picture, previous, next);
    footer.append(position, actions);
    dialog.setAttribute("aria-labelledby", title.id);
    dialog.append(title, caption, frame, footer);
    refresh();
    dialog.openInline();
    close.focus();
    return { dialog, refresh };
  }

  window.RSVP_PHOTO_ALBUM = Object.freeze({ groups, groupsByDate, orderedPhotos, photoGroupLabel, eventCategoryId, createGroupMenu, openPhoto });
})();
