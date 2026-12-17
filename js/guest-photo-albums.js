(function () {
  "use strict";

  // Use an opaque key for the visit marker and display preferences even on
  // LAN installations where crypto.subtle is unavailable. Never use the invite code.
  function visitKey(householdId) {
    let hash = 2166136261;
    for (const character of householdId) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return "rsvp-album-visit:" + (hash >>> 0).toString(36);
  }

  function slideshow({ R, t, trigger, photos, initial, label, caption, date, thumbnail }) {
    const { dom } = R;
    const key = "guest-photo-slideshow";
    const popups = window.RSVP_POPUPS;
    if (!popups || popups.get(key)) return;
    const dialog = popups.create(key, { class: "guest-slides" }, trigger);
    const stage = dom("div", { class: "guest-slides-stage" });
    const header = dom("div", { class: "guest-slides-bar" });
    const title = dom("strong", { id: key + "-title" });
    const count = dom("span", { class: "guest-slides-count" });
    const frame = dom("div", { class: "guest-slides-frame" });
    const image = dom("img");
    const error = dom("p", {}, t("Photo sharing is unavailable."));
    const progress = dom("progress");
    const note = dom("div", { class: "guest-slides-note" });
    const text = dom("span");
    const taken = dom("span");
    const controls = dom("div", { class: "guest-slides-bar" });
    const interval = dom("select");
    const strip = dom("div", { class: "guest-slides-strip" });
    const paths = {
      play: "M6 4v16l13-8z", pause: "M8 5v14M16 5v14",
      close: "M5 5l14 14M19 5 5 19", prev: "m15 5-7 7 7 7", next: "m9 5 7 7-7 7",
      full: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
      exit: "M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5",
      loop: "m14 2 4 4-4 4M18 6H8a5 5 0 0 0-5 5m7 11-4-4 4-4m-4 4h10a5 5 0 0 0 5-5",
      captions: "M2 5h20v14H2zM10 10H6v4h4m8-4h-4v4h4",
    };
    let current = initial, items = [], index = 0, playing = true, loop = true, showCaption = true;
    let timer, start, displayed, expanded = false, stripKey;
    function describe(button, name, icon, visible = false) {
      button.title = t(name);
      button.setAttribute("aria-label", t(name));
      button.replaceChildren(window.RSVP_PHOTO_ALBUM.glyph(paths[icon]));
      if (visible) button.append(dom("span", {}, t(name)));
    }
    function button(name, icon, action) {
      const node = dom("button", { type: "button", class: "guest-slides-" + icon });
      describe(node, name, icon);
      node.addEventListener("click", action);
      return node;
    }
    const previous = button("Previous", "prev", () => move(-1));
    const next = button("Next", "next", () => move(1));
    const close = button("Close", "close", () => dialog.close());
    const full = button("Full screen", "full", async () => {
      if (expanded) {
        if (document.fullscreenElement === stage) await document.exitFullscreen().catch(() => {});
        setExpanded(false);
      } else {
        // A dialog itself cannot enter fullscreen. Phones without the API use the whole viewport.
        setExpanded(true);
        if (document.fullscreenEnabled && stage.requestFullscreen) await stage.requestFullscreen().catch(() => {});
      }
    });
    const play = button("Pause", "play", () => {
      if (!playing && !loop && index === items.length - 1) current = items[0].id;
      playing = !playing;
      refresh();
    });
    const repeat = button("Loop slideshow", "loop", () => {
      loop = !loop;
      refresh();
    });
    const show = button("Show captions", "captions", () => {
      showCaption = !showCaption;
      updateNote();
    });
    function setExpanded(value) {
      expanded = value;
      dialog.classList.toggle("guest-slides-expanded", value);
      describe(full, value ? "Exit full screen" : "Full screen", value ? "exit" : "full");
    }
    function fullscreenChange() { setExpanded(document.fullscreenElement === stage); }
    function schedule() {
      clearTimeout(timer);
      timer = undefined;
      if (document.hidden || !dialog.open || !playing || items.length < 2) return;
      timer = setTimeout(() => {
        if (!loop && index === items.length - 1) {
          playing = false;
          refresh();
        } else move(1);
      }, Number(interval.value) * 1000);
    }
    function move(step) {
      const target = items[index + step] || (loop && items[step < 0 ? items.length - 1 : 0]);
      if (!target) return;
      current = target.id;
      refresh();
    }
    function updateNote() {
      const photo = items[index];
      text.textContent = caption(photo) || "";
      taken.textContent = date(photo) || "";
      note.hidden = !showCaption || !note.textContent;
      show.setAttribute("aria-pressed", String(showCaption));
    }
    function refresh(keepTimer = false) {
      items = photos().filter(photo => photo.src);
      index = items.findIndex(photo => photo.id === current);
      if (index < 0) { dialog.close(); return; }
      const photo = items[index];
      title.textContent = label();
      if (displayed !== current || error.hidden === false && image.getAttribute("src") !== photo.src) {
        displayed = current;
        error.hidden = true;
        image.hidden = false;
        image.src = photo.src;
      }
      image.alt = t("interface.messages.photo_sharing_guest_session_photo", { number: index + 1 });
      count.textContent = (index + 1) + " / " + items.length;
      progress.max = items.length;
      progress.value = index + 1;
      updateNote();
      previous.disabled = items.length < 2 || !loop && !index;
      next.disabled = items.length < 2 || !loop && index === items.length - 1;
      repeat.setAttribute("aria-pressed", String(loop));
      play.disabled = items.length < 2;
      describe(play, playing && !play.disabled ? "Pause" : "Play", playing && !play.disabled ? "pause" : "play", true);
      const offset = Math.max(0, Math.min(index - 3, items.length - 7));
      const visible = items.slice(offset, offset + 7);
      const key = JSON.stringify(visible.map(item => [item.id, item.thumbnailSrc || item.src]));
      if (stripKey !== key) {
        stripKey = key;
        const focusStrip = strip.contains(document.activeElement);
        strip.replaceChildren(...visible.map(item => {
          const tile = dom("button", { type: "button" });
          tile.append(thumbnail(item));
          tile.addEventListener("click", () => { current = item.id; refresh(); });
          return tile;
        }));
        if (focusStrip) strip.children[index - offset].focus({ preventScroll: true });
      }
      visible.forEach((item, i) => {
        const tile = strip.children[i];
        tile.setAttribute("aria-current", String(item.id === current));
        tile.setAttribute("aria-label", t("interface.messages.photo_sharing_guest_session_photo", { number: offset + i + 1 }));
      });
      // Upload progress and signed-link refreshes should not restart the playback clock.
      if (!keepTimer || !timer || items.length < 2) schedule();
    }
    image.addEventListener("error", () => { image.hidden = true; error.hidden = false; });
    interval.setAttribute("aria-label", t("Seconds per photo"));
    for (const seconds of [3, 5, 8, 12])
      interval.append(dom("option", { value: seconds }, t("{count} seconds", { count: seconds })));
    interval.value = "5";
    interval.addEventListener("change", schedule);
    dialog.addEventListener("keydown", event => {
      if (event.altKey || event.metaKey || event.ctrlKey || event.target.closest("select")) return;
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        move(event.key === "ArrowRight" ? 1 : -1);
      }
    });
    frame.addEventListener("touchstart", event => {
      start = event.touches.length === 1 ? event.touches[0] : null;
    }, { passive: true });
    frame.addEventListener("touchend", event => {
      if (!start || !event.changedTouches.length) return;
      const end = event.changedTouches[0], dx = end.clientX - start.clientX;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(end.clientY - start.clientY)) move(dx < 0 ? 1 : -1);
      start = null;
    }, { passive: true });
    dialog.addEventListener("close", () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("fullscreenchange", fullscreenChange);
    }, { once: true });
    dialog.setAttribute("aria-labelledby", title.id);
    progress.setAttribute("aria-label", t("Slideshow"));
    header.append(title, count, full, close);
    frame.append(image, error, previous, next);
    note.append(text, taken);
    controls.append(play, interval, repeat, show);
    stage.append(header, frame, progress, note, controls, strip);
    dialog.append(stage);
    dialog.openInline();
    document.addEventListener("visibilitychange", schedule);
    document.addEventListener("fullscreenchange", fullscreenChange);
    refresh();
    play.focus({ preventScroll: true });
    return { dialog, refresh: () => refresh(true) };
  }

  function create({ R, t, store, getEventTimezone, getLanguage, canShare, onShare }) {
    const { dom } = R;
    const photoAlbum = window.RSVP_PHOTO_ALBUM;
    const album = dom("section", { id: "guestPhotoAlbumPanel", class: "guest-photo-album hidden" });
    const heading = dom("div", { class: "guest-photo-album-heading" });
    const title = dom("h3", { id: "guestPhotoAlbumTitle" });
    const help = dom("p", { class: "muted" });
    const entries = dom("div", { class: "guest-photo-album-groups" });
    const menuHost = dom("div", { class: "guest-photo-album-filters" });
    const previewKey = "guest-photo-album-preview";
    const discussions = new Map();
    const play = dom("button", { type: "button", class: "btn guest-gallery-play" });
    const toolbar = dom("div", { class: "guest-gallery-toolbar" });
    const noDates = new Set();
    let viewer, currentScope, visit, slides, stampSort, optionsOpen = false;
    let slidePhotos = [], showDates = true;
    play.addEventListener("click", () => playSlideshow(play));
    let selection = null, visiblePhotos = [], showAll = false;
    const preferences = () => store.getSettings().albumPreferences || {};
    const firstName = photo => preferences().showPhotographer && photo.attribution?.guestName?.trim().split(/\s+/)[0];
    const caption = photo => preferences().allowCaptions && photo.comment;
    const downloadUrl = photo => preferences().allowDownloads && photo.downloadSrc;
    const countLabel = count => t(count === 1 ? "{count} photo" : "{count} photos", { count });

    heading.append(title, menuHost);
    album.setAttribute("aria-labelledby", title.id);
    title.tabIndex = -1;
    album.append(heading, help, toolbar, entries);

    function newPhotos(photos) {
      if (!preferences().highlightNew || currentScope?.preview || !currentScope?.householdId) return [];
      // Compare every refresh in this invitation with the same previous visit.
      // Approval time catches delayed approvals of older uploads, too.
      try {
        if (!visit) {
          const key = visitKey(currentScope.householdId);
          const previous = localStorage.getItem(key);
          visit = { key, previous: previous === null ? null : Number(previous) };
        }
        const approved = photo => Date.parse(photo.approvedAt) || 0;
        const latest = photos.reduce((mostRecent, photo) => Math.max(mostRecent, approved(photo)), 0);
        if (visit.latest !== latest) {
          const saved = Number(localStorage.getItem(visit.key)) || 0;
          localStorage.setItem(visit.key, String(Math.max(latest, saved)));
          visit.latest = latest;
        }
        return visit.previous === null ? [] : photos.filter(photo => approved(photo) > visit.previous)
          .sort((a, b) => approved(b) - approved(a));
      } catch (_) { return []; }
    }

    function photoDetails(photo) {
      const fields = [];
      if (caption(photo)) fields.push(["Caption", dom("span", { class: "photo-viewer-comment" }, caption(photo))]);
      if (firstName(photo)) fields.push(["Photographer", firstName(photo)]);
      if (showDates) fields.push(["Date taken", photoAlbum.captureDateLabel(photo.attribution?.takenAt, R, getLanguage?.())]);
      return fields;
    }

    // Keep the current editor and draft intact when the signed links refresh
    // or the guest pages through photos. Drafts never leave this invitation.
    function createDiscussion(id) {
      const node = dom("section", { class: "guest-photo-thread" });
      const heading = dom("h3");
      const list = dom("ul");
      const compose = dom("button", { type: "button", class: "btn secondary" });
      const editor = dom("div", { class: "guest-photo-comment-editor hidden" });
      const label = dom("label", { class: "small" });
      const input = dom("textarea");
      const hint = dom("p", { class: "muted small" });
      const actions = dom("div", { class: "form-actions" });
      const submit = dom("button", { type: "button", class: "btn" });
      const cancel = dom("button", { type: "button", class: "btn secondary" });
      const feedback = dom("span", { class: "small" });
      input.id = "guestPhotoComment";
      input.maxLength = 500;
      input.rows = 3;
      label.htmlFor = input.id;
      feedback.setAttribute("role", "status");
      actions.append(cancel, submit);
      editor.append(label, input, hint, actions);
      node.append(heading, list, compose, editor, feedback);
      let editing = false, busy = false, message = "";

      function sync() {
        editor.classList.toggle("hidden", !editing);
        compose.classList.toggle("hidden", editing || currentScope?.preview === true);
        submit.disabled = busy || !input.value.trim();
        input.disabled = cancel.disabled = busy;
        feedback.textContent = message;
        feedback.classList.toggle("hidden", !message);
      }

      function toggle(value) {
        editing = value;
        if (editing) message = "";
        sync();
        (editing ? input : compose).focus({ preventScroll: true });
      }

      compose.addEventListener("click", () => toggle(true));
      cancel.addEventListener("click", () => {
        input.value = "";
        message = "";
        toggle(false);
      });
      input.addEventListener("input", sync);
      submit.addEventListener("click", async () => {
        const text = input.value.trim();
        if (!text || busy || !preferences().allowComments || currentScope?.preview || !node.isConnected) return;
        busy = true;
        message = "";
        sync();
        let result;
        try { result = await store.addPhotoComment({ id, text }); }
        catch (_) { result = { ok: false }; }
        if (discussions.get(id)?.node !== node) return;
        busy = false;
        if (result.ok) {
          input.value = "";
          editing = false;
          message = result.status === "approved" ? t("Comment added.") : t("Your comment is awaiting review.");
        } else message = t("Could not send your comment. Please try again.");
        feedback.classList.toggle("photo-sharing-error", !result.ok);
        sync();
        if (node.isConnected) (editing ? input : compose).focus({ preventScroll: true });
      });
      return {
        node,
        render(photo) {
          heading.textContent = t("Comments");
          const comments = photo.comments || [];
          list.replaceChildren(...comments.map(comment => dom("li", {}, comment.text)));
          list.classList.toggle("hidden", !comments.length);
          compose.textContent = t("Add a comment");
          label.textContent = t("Your comment");
          cancel.textContent = t("Cancel");
          const moderated = preferences().requireCommentApproval;
          hint.textContent = moderated ? t("Other guests can read this after approval.") :
            t("Other guests can read this as soon as you post it.");
          submit.textContent = moderated ? t("Send for review") : t("Post comment");
          sync();
        },
      };
    }

    function discussion(photo) {
      if (!preferences().allowComments) return null;
      if (!discussions.has(photo.id)) discussions.set(photo.id, createDiscussion(photo.id));
      const thread = discussions.get(photo.id);
      thread.render(photo);
      return thread.node;
    }

    function preview(photo, trigger) {
      const opened = photoAlbum.openPhoto({
        R, T: t, photoId: photo.id, getPhotos: () => visiblePhotos, trigger,
        key: previewKey, onSlideshow: (button, id) => playSlideshow(button, id), getReviewDetails: photoDetails, getDownloadSrc: downloadUrl, getDiscussion: discussion,
      });
      if (!opened) return;
      viewer = opened;
      opened.dialog.addEventListener("close", () => {
        if (viewer === opened) viewer = null;
        if (!trigger.isConnected && !album.classList.contains("hidden")) {
          const current = [...entries.querySelectorAll("[data-photo-id]")]
            .find(node => node.dataset.photoId === opened.photoId);
          (current?.querySelector("button") || title).focus({ preventScroll: true });
        }
      }, { once: true });
    }

    function thumbnail(photo) {
      const image = dom("img");
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      let source = photo.thumbnailSrc || photo.src;
      image.addEventListener("error", () => {
        if (source !== photo.src && photo.src) {
          source = photo.src;
          image.src = source;
        } else image.replaceWith(dom("span", { class: "muted small" }, t("Photo sharing is unavailable.")));
      });
      if (source) image.src = source;
      return image;
    }

    function photoTile(photo, index, recent) {
      const entry = dom("li", { class: "guest-photo-album-entry" });
      entry.dataset.photoId = photo.id;
      const open = dom("button", { class: "guest-photo-album-open", type: "button", disabled: !photo.src });
      const label = dom("span", { class: "sr-only" },
        t("Preview") + " · " + t("interface.messages.photo_sharing_guest_session_photo", { number: index + 1 }));
      open.setAttribute("aria-haspopup", "dialog");
      open.append(label, thumbnail(photo));
      if (recent) open.append(dom("span", { class: "guest-photo-badge" }, t("New")));
      if (caption(photo)) open.append(dom("span", { class: "guest-photo-caption" }, caption(photo)));
      const details = dom("span", { class: "guest-photo-byline small muted" });
      if (firstName(photo)) details.append(dom("span", {}, firstName(photo)));
      if (preferences().allowComments && photo.comments?.length) details.append(dom("span", {},
        t(photo.comments.length === 1 ? "{count} comment" : "{count} comments", { count: photo.comments.length })));
      if (stampSort) details.append(dom("span", { class: "guest-photo-date" }, photoStamp(photo, stampSort)));
      if (details.childElementCount) open.append(details);
      open.addEventListener("click", () => preview(photo, open));
      entry.append(open);
      return entry;
    }

    function choose(id) {
      selection = id;
      optionsOpen = false;
      render(true);
      title.focus({ preventScroll: true });
      album.scrollIntoView({ block: "nearest" });
    }

    function albumCard(item, photos, recent) {
      const card = dom("button", { type: "button", class: "guest-photo-album-card" });
      const cover = photos.find(photo => photo.id === item.coverId) ||
        photoAlbum.sortGalleryPhotos(photos, galleryRule(item.id, item, true), item.photoIds)[0];
      const copy = dom("span", { class: "guest-photo-album-copy" });
      copy.append(dom("strong", {}, item.title));
      if (item.description) copy.append(dom("span", { class: "small muted" }, item.description));
      const meta = dom("span", { class: "guest-photo-album-meta small" }, countLabel(photos.length));
      const count = photos.filter(photo => recent.has(photo.id)).length;
      if (count) meta.append(dom("span", { class: "guest-photo-badge" }, t("{count} new", { count })));
      copy.append(meta);
      card.append(thumbnail(cover), copy);
      card.addEventListener("click", () => choose(item.id));
      return card;
    }

    function link(label, id) {
      const button = dom("button", { type: "button", class: "btn secondary" }, label);
      button.addEventListener("click", () => choose(id));
      return button;
    }

    function renderHome(albums, fresh, recent) {
      const grid = dom("div", { class: "guest-photo-album-covers" });
      grid.append(...albums.map(({ item, photos }) => albumCard(item, photos, recent)));
      entries.append(grid);
      if (!fresh.length) return;
      const latest = dom("section", { class: "guest-photo-recent" });
      const header = dom("div", { class: "guest-photo-album-heading" });
      header.append(dom("h3", {}, t("New since your last visit")), link(t("View all"), "new"));
      const cards = dom("div", { class: "guest-photo-recent-cards" });
      for (const photo of fresh.slice(0, 2)) {
        const button = dom("button", { type: "button", class: "guest-photo-recent-entry" });
        const copy = dom("span");
        const owner = albums.find(({ item }) => photo.albumIds?.includes(item.id));
        copy.append(dom("strong", {}, owner?.item.title || t("All photos")));
        if (caption(photo)) copy.append(dom("span", { class: "guest-photo-caption" }, caption(photo)));
        button.append(thumbnail(photo), copy);
        button.setAttribute("aria-haspopup", "dialog");
        button.addEventListener("click", () => preview(photo, button));
        cards.append(button);
      }
      latest.append(header, cards);
      entries.append(latest);
      visiblePhotos = fresh;
    }

    function photoList(photos, recent) {
      const list = dom("ul", { class: "guest-photo-album-entries" });
      for (const photo of photos) {
        list.append(photoTile(photo, visiblePhotos.length, recent.has(photo.id)));
        visiblePhotos.push(photo);
      }
      return list;
    }

    // Save only display choices, never invitation codes, photo metadata or media URLs.
    const choices = new Map();
    const fields = photoAlbum.galleryOptions;
    function viewChoices(id) {
      if (!choices.has(id)) {
        let raw;
        try {
          if (currentScope?.householdId && !currentScope.preview)
            raw = JSON.parse(localStorage.getItem(visitKey(currentScope.householdId + ":" + id)));
        } catch (_) { /* Private browsing can block access to preferences. */ }
        const safe = {};
        for (const [key, values] of Object.entries(fields)) {
          if (key !== "open" && typeof raw?.[key] === "string" && Object.hasOwn(values, raw[key]))
            safe[key] = raw[key];
        }
        choices.set(id, safe);
      }
      return choices.get(id);
    }

    function galleryRule(id, item, organizerOnly = false) {
      const global = store.getSettings().galleryPreferences;
      // Older photo backends group by upload date and keep the incoming order inside an album.
      if (!global) return { ...photoAlbum.galleryDefaults, sort: item ? "manual" : "upload", dir: "desc" };
      const base = { ...global };
      if (item?.view && !item.view.inherit) Object.assign(base, { sort: item.view.sort, dir: item.view.dir });
      if (id === "new") Object.assign(base, { sort: "approve", dir: "desc" });
      if (global.allow && !organizerOnly) Object.assign(base, viewChoices(id));
      return base;
    }

    function viewControls(id, rule, item, hasAlbums) {
      const home = id === "home";
      const selected = viewChoices(id);
      const manual = item?.view?.inherit === false && item.view.sort === "manual";
      const options = dom("div", { class: "guest-gallery-options" });
      const toggle = dom("button", { type: "button", class: "btn secondary guest-gallery-toggle" });
      toggle.append(photoAlbum.glyph("M3 6h9m4 0h5M3 18h4m4 0h10M12 3h4v6h-4zM7 15h4v6H7z"), dom("span", {}, t("View options")));
      const controls = dom("div", { class: "guest-gallery-fields", id: "guestGalleryOptions" });
      toggle.setAttribute("aria-controls", controls.id);
      const expand = open => {
        options.classList.toggle("is-expanded", open);
        toggle.setAttribute("aria-expanded", String(open));
      };
      expand(optionsOpen);
      toggle.addEventListener("click", () => { optionsOpen = !optionsOpen; expand(optionsOpen); });
      options.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !optionsOpen) return;
        optionsOpen = false;
        expand(false);
        toggle.focus();
      });
      function change(key, value) {
        if (!key) choices.set(id, {});
        else if (value === "manual") { delete selected.sort; delete selected.dir; }
        else selected[key] = value;
        if (currentScope?.householdId && !currentScope.preview) {
          try {
            const name = visitKey(currentScope.householdId + ":" + id);
            if (key) localStorage.setItem(name, JSON.stringify(selected));
            else localStorage.removeItem(name);
          } catch (_) { /* Keep in memory for this visit. */ }
        }
        render(true);
        const focus = toolbar.querySelector('[data-gallery-option="' + key + '"]') || toolbar.querySelector("select");
        focus?.focus({ preventScroll: true });
      }
      function select(key, label, values) {
        const field = dom("label", { class: "guest-gallery-field" });
        const input = dom("select");
        input.dataset.galleryOption = key;
        input.setAttribute("aria-label", t(label));
        for (const [value, name] of Object.entries(values)) input.append(dom("option", { value }, t(name)));
        input.value = rule[key];
        input.addEventListener("change", () => change(key, input.value));
        field.append(dom("span", {}, t(label)), dom("strong", {}, t(values[input.value])),
          photoAlbum.glyph("m6 9 6 6 6-6"), input);
        controls.append(field);
      }
      if (home) select("order", "Sort by", fields.order);
      else {
        if (id === "all") select("group", "Group by", hasAlbums ? fields.group : { day: "Date", none: "None" });
        select("sort", "Sort by", manual ? { manual: "Handpicked", ...fields.sort } : fields.sort);
        if (rule.sort !== "manual") {
          const dir = dom("button", { type: "button", class: "btn secondary",
            title: t("Sort direction") + " · " + t(fields.dir[rule.dir]) });
          dir.setAttribute("aria-label", t(fields.dir[rule.dir]));
          dir.dataset.galleryOption = "dir";
          dir.append(photoAlbum.glyph(rule.dir === "asc" ? "M12 20V4m-6 6 6-6 6 6" : "M12 4v16m-6-6 6 6 6-6"),
            dom("span", {}, t(fields.dir[rule.dir])));
          dir.addEventListener("click", () => change("dir", rule.dir === "asc" ? "desc" : "asc"));
          controls.append(dir);
        }
        select("size", "Size", fields.size);
      }
      if (Object.keys(selected).length) {
        const restore = dom("button", { type: "button", class: "btn secondary", title: t("Restore default view") });
        restore.setAttribute("aria-label", t("Restore default view"));
        restore.append(photoAlbum.glyph("M3 11a9 9 0 1 1 2 7M3 4v7h7"));
        restore.addEventListener("click", () => change());
        controls.append(restore);
      }
      options.append(toggle, controls);
      return options;
    }

    function dayOf(photo, sort) {
      if (sort === "taken" || sort === "manual") return photoAlbum.captureDate(photo.attribution?.takenAt)?.day;
      const time = photoAlbum.galleryDate(photo, sort);
      return Number.isFinite(time) ? R.zonedInput(new Date(time).toISOString(), getEventTimezone?.() || "UTC").slice(0, 10) : null;
    }

    function photoStamp(photo, sort) {
      if (sort === "manual" || sort === "taken") {
        const date = photoAlbum.captureDate(photo.attribution?.takenAt);
        if (!date) return t("Unknown date");
        return photo.attribution.takenAt.length === 10 ? R.formatDate(date.day, getLanguage?.()) :
          R.formatDate(new Date(date.time).toISOString(), getLanguage?.(), "UTC");
      }
      const time = photoAlbum.galleryDate(photo, sort);
      return Number.isFinite(time) ? R.formatDate(new Date(time).toISOString(), getLanguage?.(), getEventTimezone?.()) : t("Unknown date");
    }

    function renderAll(photos, albums, recent, rule) {
      const grouped = albums.length && ["album", "both"].includes(rule.group);
      for (const section of photoAlbum.gallerySections(photos, albums, rule, getLanguage?.())) {
        const host = grouped ? dom("section", { class: "guest-photo-album-section" }) : entries;
        if (grouped) {
          host.append(dom("h3", {}, section.item?.title || t("No album")));
          entries.append(host);
        }
        if (!["both", "day"].includes(rule.group)) {
          host.append(photoList(section.photos, recent));
          continue;
        }
        const groups = new Map();
        for (const photo of section.photos) {
          const day = dayOf(photo, rule.sort);
          if (!groups.has(day)) groups.set(day, []);
          groups.get(day).push(photo);
        }
        for (const [date, items] of groups) {
          const day = dom("section", { class: "guest-photo-album-group" });
          const label = date ? R.formatDate(date, getLanguage?.()) : t("Unknown date");
          day.append(dom(grouped ? "h4" : "h3", {}, label), photoList(items, recent));
          host.append(day);
        }
      }
    }

    function playSlideshow(trigger, initial) {
      if (slides || !slidePhotos.length) return;
      const opened = slideshow({
        R, t, trigger, initial: initial || slidePhotos.find(photo => photo.src)?.id,
        photos: () => slidePhotos, label: () => selection ? title.textContent : t("All photos"),
        caption, thumbnail, date: photo => showDates && !noDates.has(photo.id) ? photoStamp(photo, "taken") : "",
      });
      if (!opened) return;
      slides = opened;
      // Renew the five-minute signed media links during long playback, including on return from idle.
      const renew = () => { if (!document.hidden && opened.dialog.open) void store.refreshGalleryLinks(); };
      const rotation = setInterval(renew, 30000);
      opened.dialog.addEventListener("close", () => {
        clearInterval(rotation);
        if (slides === opened) slides = null;
        if (!trigger.isConnected && !album.classList.contains("hidden")) play.focus({ preventScroll: true });
      }, { once: true });
      renew();
    }

    function render(visible, view) {
      const settings = store.getSettings();
      const photos = visible ? store.getAlbum() : [];
      const scope = store.invitationScope;
      if (!visible || currentScope !== scope) {
        slides?.dialog.close();
        slides = null;
        choices.clear();
        optionsOpen = false;
        viewer?.dialog.close();
        viewer = null;
        selection = visit = null;
        showAll = settings.galleryPreferences?.open === "all";
        currentScope = scope;
      }
      if (view) {
        optionsOpen = false;
        showAll = view === "all";
        selection = null;
      }
      const ids = new Set(photos.map(photo => photo.id));
      for (const id of discussions.keys()) {
        if (!ids.has(id) || !preferences().allowComments) discussions.delete(id);
      }
      entries.replaceChildren();
      menuHost.replaceChildren();
      visiblePhotos = [];
      help.textContent = t("interface.messages.photo_sharing_guest_album_empty");
      const fresh = visible ? newPhotos(photos) : [];
      const recent = new Set(fresh.map(photo => photo.id));
      const availableAlbums = preferences().albumsEnabled ? settings.albums || [] : [];
      const homeRule = galleryRule("home");
      const albums = photoAlbum.galleryAlbums(photos, availableAlbums, homeRule.order, getLanguage?.());
      if (visible && !albums.length) showAll = true;
      const active = albums.find(({ item }) => item.id === selection);
      if (selection && !active && !(selection === "new" && fresh.length)) {
        slides?.dialog.close();
        selection = null;
      }
      const detail = selection !== null;
      const albumHome = albums.length && !showAll;
      const viewId = selection || (albumHome ? "home" : "all");
      const rule = galleryRule(viewId, active?.item);
      if (!albums.length && viewId === "all") {
        if (rule.group === "both") rule.group = "day";
        if (rule.group === "album") rule.group = "none";
      }
      entries.dataset.size = rule.size;
      showDates = active?.item.view?.dates !== false;
      stampSort = settings.galleryPreferences && showDates ? rule.sort : null;
      toolbar.replaceChildren();
      if (photos.length && !detail) {
        toolbar.append(dom("span", { class: "small muted" }, countLabel(photos.length)));
      }
      if (visible && photos.length > 1 && rule.allow && selection !== "new")
        toolbar.append(viewControls(viewId, rule, active?.item, albums.length));
      toolbar.hidden = !toolbar.childElementCount;
      noDates.clear();
      if (detail) {
        menuHost.append(link(t(albumHome ? "Albums" : "All photos"), null));
        title.textContent = active ? active.item.title : t("New since your last visit");
        const members = active ? photoAlbum.sortGalleryPhotos(active.photos, rule, active.item.photoIds) : fresh;
        help.textContent = [active?.item.description, countLabel(members.length)].filter(Boolean).join(" · ");
        entries.append(photoList(members, recent));
      } else if (albumHome) {
        title.textContent = t("Albums");
        renderHome(albums, fresh, recent);
      } else {
        title.textContent = t("All photos");
        if (fresh.length) menuHost.append(link(t("New since your last visit") + " (" + fresh.length + ")", "new"));
        renderAll(photos, availableAlbums, recent, rule);
      }
      slidePhotos = visiblePhotos;
      if (albumHome && !detail) {
        // Follow the cards and their individual orders, then include any unassigned photos once.
        const remaining = new Set(photos);
        slidePhotos = [];
        for (const { item, photos: members } of albums) {
          for (const photo of photoAlbum.sortGalleryPhotos(members, galleryRule(item.id, item), item.photoIds)) {
            if (!remaining.delete(photo)) continue;
            if (item.view?.dates === false) noDates.add(photo.id);
            slidePhotos.push(photo);
          }
        }
        slidePhotos.push(...photoAlbum.sortGalleryPhotos([...remaining], galleryRule("all")));
      }
      play.replaceChildren(photoAlbum.glyph("M6 4v16l13-8z"), dom("span", {}, t("Slideshow")));
      play.hidden = !slidePhotos.some(photo => photo.src);
      slides?.refresh();
      if (active && canShare()) {
        const share = dom("button", { type: "button", class: "btn" }, t("interface.messages.photo_sharing_upload_photos"));
        share.addEventListener("click", onShare);
        menuHost.append(share);
      }
      title.classList.toggle("sr-only", !detail);
      heading.classList.toggle("sr-only", !menuHost.childElementCount && !detail);
      help.classList.toggle("hidden", !detail && !!photos.length);
      viewer?.refresh();
      return albums.length > 0;
    }
    return { node: album, play, render };
  }

  window.RSVP_GUEST_PHOTO_ALBUMS = Object.freeze({ create });
})();
