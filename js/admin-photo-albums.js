(function () {
  "use strict";

  function create({ R, T, photoSharing, photosHost, editable, getActor, iconAction, photoBusy }) {
    const host = photosHost.parentNode;
    const heading = R.dom("h2", { id: "photoWorkspaceHeading", class: "section-heading" }, T("Photos"));
    heading.hidden = true;
    const nav = R.dom("nav", { class: "translation-tabs section-tabs photo-collection-tabs" });
    nav.setAttribute("role", "tablist");
    nav.setAttribute("aria-labelledby", heading.id);
    const popups = window.RSVP_POPUPS;
    const popupKey = "admin-photo-album-editor";
    const settings = () => photoSharing.getSettings();
    const albums = () => settings().albums || [];
    const photos = () => photoSharing.getUploads().filter(photo => !photo.deletePending);
    const belongs = (photo, id) => photo.albumIds?.includes(id);
    const members = id => photos().filter(photo => belongs(photo, id));
    const albumRule = view => view?.inherit === false ? view : settings().galleryPreferences;
    const names = photo => albums().filter(album => belongs(photo, album.id)).map(album => album.title);
    const failed = () => T("Could not save changes. Please try again.");
    const stale = () => T("Photos changed. Reopen the editor and try again.");
    const note = text => R.dom("p", { class: "muted micro" }, text);
    const status = R.dom("p", { class: "micro photo-review-notice" });
    status.setAttribute("role", "status");
    let actor = getActor(), active = "review", busy = false, disposed = false, signature;
    const mayEdit = () => !disposed && editable() && actor && getActor() === actor && photoSharing.isReady();

    function button(label, handler, extra = "secondary") {
      const control = R.dom("button", { type: "button", class: "btn " + extra }, T(label));
      control.addEventListener("click", handler);
      return control;
    }

    const tabs = new Map();
    host.prepend(heading, nav, status);
    for (const [id, label] of [["review", "Review"], ["albums", "Albums"], ["comments", "Comments"]]) {
      const tab = R.dom("button", { type: "button", id: "photo-" + id + "-tab" }, T(label));
      const panel = id === "review" ? photosHost : R.dom("section", { class: "panel section-pane photo-collection-panel" });
      tab.setAttribute("role", "tab");
      panel.id = "photo-" + id + "-panel";
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", tab.id);
      // Focus on the review panel would dismiss its radio menus on label clicks.
      if (id !== "review") panel.tabIndex = 0;
      tab.setAttribute("aria-controls", panel.id);
      nav.append(tab);
      if (id !== "review") host.append(panel);
      tabs.set(id, { tab, panel });
      tab.addEventListener("click", () => {
        if (disposed || active === id) return;
        active = id;
        status.textContent = "";
        render();
      });
    }
    const pendingComments = R.dom("span", { class: "photo-collection-count" });
    tabs.get("comments").tab.append(pendingComments);

    function thumbnail(photo) {
      const source = photo?.thumbnailSrc || photo?.src;
      if (!source) return R.dom("span", { class: "photo-collection-thumb" }, "—");
      const image = R.dom("img", { class: "photo-collection-thumb" });
      image.loading = "lazy";
      image.decoding = "async";
      image.alt = "";
      image.src = source;
      return image;
    }

    function summary(photo, showAlbums = true) {
      const items = showAlbums ? names(photo) : [];
      if (!items.length && !photo.comment) return null;
      const box = R.dom("div", { class: "photo-card-caption" });
      if (items.length) box.append(R.dom("strong", {}, items.join(" · ")));
      if (photo.comment) box.append(R.dom("span", {}, photo.comment));
      return box;
    }

    function details(photo) {
      const items = names(photo);
      if (!items.length) return [];
      const suggested = photo.status === "pending" && albums().find(album => album.id === photo.suggestedAlbumId);
      const assignments = items.filter(title => title !== suggested?.title);
      const fields = [];
      if (suggested) fields.push(["Suggested album", R.dom("span", { class: "photo-viewer-comment" }, suggested.title)]);
      if (assignments.length) fields.push(["Albums", R.dom("span", { class: "photo-viewer-comment" }, assignments.join(" · "))]);
      return fields;
    }

    function report(message, error = false) {
      status.textContent = message;
      status.classList.toggle("photo-sharing-error", error);
    }

    async function update(control, operation) {
      if (!mayEdit() || busy) return;
      const owner = actor;
      const key = control.dataset.albumAction;
      busy = true;
      report(T("Saving…"));
      render();
      let result;
      try {
        result = await operation();
      } catch (_) { /* Keep the operation available for retry. */ }
      if (disposed || owner !== actor) return;
      busy = false;
      render();
      if (!mayEdit()) return;
      report(result?.ok ? T("Saved") : failed(), !result?.ok);
      const same = [...host.querySelectorAll("[data-album-action]")].find(item => item.dataset.albumAction === key && !item.disabled);
      if (document.activeElement === document.body) (same || tabs.get(active).tab).focus({ preventScroll: true });
    }

    function listAlbums(panel) {
      const toolbar = R.dom("div", { class: "photo-collection-toolbar" });
      toolbar.append(note(T(albums().length ? "Albums appear in the guest gallery once they contain an approved photo." :
        "No albums yet. Create an album or use All photos.")));
      if (mayEdit()) {
        const add = button("New album", () => editAlbum(add), "");
        add.disabled = busy || albums().length >= 100;
        add.setAttribute("aria-haspopup", "dialog");
        toolbar.append(add);
      }
      panel.append(toolbar);
      if (!settings().albumPreferences.albumsEnabled)
        panel.append(note(T("Albums are off. Enable them in Settings → Photos to show them to guests.")));
      albums().forEach((album, index) => {
        const row = R.dom("article", { class: "photo-collection-row" });
        const approved = members(album.id).filter(photo => photo.status === "approved");
        const rule = albumRule(album.view);
        const cover = approved.find(photo => photo.id === album.coverId) ||
          (rule ? window.RSVP_PHOTO_ALBUM.sortGalleryPhotos(approved, rule, album.photoIds)[0] : approved[0]);
        const content = R.dom("div", { class: "photo-collection-info" });
        content.append(R.dom("h3", {}, album.title));
        if (album.description) content.append(R.dom("p", {}, album.description));
        content.append(note(approved.length ? T("{count} approved", { count: approved.length }) : T("No approved photos")));
        row.append(thumbnail(cover), content);
        if (mayEdit()) {
          const controls = R.dom("div", { class: "photo-collection-actions" });
          function action(glyph, label, disabled, handler) {
            const control = iconAction(glyph, T(label) + " · " + album.title, null, busy || disabled,
              glyph === "delete" ? "danger" : "");
            control.dataset.albumAction = glyph + ":" + album.id;
            control.dataset.iconOnly = "";
            control.addEventListener("click", () => handler(control));
            controls.append(control);
          }
          for (const [direction, label, boundary] of [["up", "Move up", 0], ["down", "Move down", albums().length - 1]]) {
            action(direction, label, index === boundary, control => update(control,
              () => photoSharing.moveAlbum({ id: album.id, direction })));
          }
          action("edit", "Edit album", false, control => editAlbum(control, album));
          action("delete", "Remove album", false, async control => {
            const owner = actor;
            const confirmed = await window.RSVP_INLINE.confirm(T("Remove “{title}”? The photos will be kept.", { title: album.title }),
              { action: "Remove album", trigger: control, host });
            if (confirmed && owner === actor && control.isConnected)
              void update(control, () => photoSharing.deleteAlbum({ id: album.id }));
          });
          row.append(controls);
        }
        panel.append(row);
      });
    }

    function listComments(panel, comments) {
      if (!settings().albumPreferences.allowComments)
        panel.append(note(T("Comments are off. Guests cannot see or add comments.")));
      if (!comments.length) panel.append(note(T("No guest comments yet.")));
      else panel.append(note(T(comments.length === 1 ? "{count} comment" : "{count} comments", { count: comments.length })));
      const statuses = { pending: "Pending", approved: "Approved", hidden: "Hidden" };
      comments.sort((a, b) => Number(b.comment.status === "pending") - Number(a.comment.status === "pending") ||
        String(b.comment.createdAt).localeCompare(String(a.comment.createdAt)));
      for (const { photo, comment } of comments) {
        const row = R.dom("article", { class: "photo-collection-row" });
        const content = R.dom("div", { class: "photo-collection-info" });
        const badge = R.dom("span", { class: "photo-review-status" }, T(statuses[comment.status]));
        badge.dataset.status = comment.status;
        const time = new Date(comment.createdAt);
        const label = [photo.comment, Number.isFinite(time.valueOf()) &&
          window.RSVP_ADMIN_PREFERENCES.formatLocalTimestamp(time)].filter(Boolean).join(" · ");
        content.append(badge, R.dom("p", {}, comment.text), note(label));
        row.append(thumbnail(photo), content);
        if (mayEdit()) {
          const controls = R.dom("div", { class: "photo-collection-actions" });
          function moderate(status, label) {
            const control = button(label, () => update(control,
              () => photoSharing.moderateComment({ id: comment.id, status })), status === "hidden" ? "secondary" : "");
            control.dataset.albumAction = status + ":" + comment.id;
            control.disabled = busy;
            controls.append(control);
          }
          if (comment.status !== "hidden") moderate("hidden", "Hide comment");
          if (comment.status !== "approved") moderate("approved", comment.status === "pending" ? "Approve comment" : "Unhide comment");
          row.append(controls);
        }
        panel.append(row);
      }
    }

    function render() {
      if (disposed) return;
      if (actor !== getActor()) {
        active = "review";
        busy = false;
        status.textContent = "";
        popups.get(popupKey)?.close();
        actor = getActor();
      }
      if (!mayEdit()) popups.get(popupKey)?.close();
      const ready = photoSharing.isReady() && !!settings().albumPreferences;
      if (!ready) active = "review";
      const items = ready ? photos() : [];
      const comments = items.flatMap(photo => (photo.comments || []).map(comment => ({ photo, comment })));
      const count = comments.filter(item => item.comment.status === "pending").length;
      const label = count ? String(count) : "";
      if (pendingComments.textContent !== label) pendingComments.textContent = label;
      for (const [id, { tab, panel }] of tabs) {
        const chosen = id === active;
        tab.disabled = !ready && id !== "review";
        tab.classList.toggle("active", chosen);
        tab.setAttribute("aria-selected", String(chosen));
        tab.tabIndex = chosen ? 0 : -1;
        panel.hidden = !chosen;
        if (!chosen && id !== "review" && panel.childElementCount) panel.replaceChildren();
      }
      if (active === "review") { signature = null; return; }
      // Keep loaded thumbnails and keyboard focus during unrelated upload progress.
      const next = JSON.stringify([active, busy, ready, mayEdit(), settings().albumPreferences, settings().galleryPreferences, albums(),
        items.map(p => [p.id, p.status, p.albumIds, p.comment, p.comments, p.takenAt, p.approvedAt, Boolean(p.thumbnailSrc)])]);
      if (next === signature) return;
      signature = next;
      const panel = tabs.get(active).panel;
      panel.replaceChildren();
      if (!ready) panel.append(note(T("Photo sharing is unavailable.")));
      else if (active === "albums") listAlbums(panel);
      else listComments(panel, comments);
    }

    function editor(trigger, title, popup) {
      const owner = actor;
      const dialog = popups.create(popupKey, { class: "photo-collection-dialog" }, trigger);
      const heading = R.dom("h2", { id: popupKey + "-title" }, T(title));
      if (title === "Edit album") window.RSVP_INLINE.markAction(heading, "edit");
      dialog.setAttribute("aria-labelledby", heading.id);
      const form = R.dom("form", { class: "stacked-form" });
      const feedback = R.dom("p", { class: "micro form-feedback photo-sharing-error" });
      feedback.setAttribute("role", "status");
      const actions = R.dom("div", { class: "form-actions" });
      const cancel = button("Cancel", () => dialog.close());
      const save = R.dom("button", { type: "submit", class: "btn" }, T("Save"));
      actions.append(cancel, save);
      dialog.append(heading, form);
      let saving = false;
      const current = () => owner === actor && mayEdit() && dialog.open;
      if (popup) {
        const dismiss = () => dialog.close();
        popup.dialog.addEventListener("close", dismiss);
        dialog.addEventListener("close", () => {
          popup.dialog.removeEventListener("close", dismiss);
          if (!disposed && popup.dialog.open) popup.refresh({ focusAction: "assign-albums" });
        }, { once: true });
      }
      function open(read, validate, operation) {
        form.append(feedback, actions);
        const initial = JSON.stringify(read());
        function refresh() {
          const values = read();
          const dirty = JSON.stringify(values) !== initial;
          form.dataset.dirty = String(dirty);
          const error = validate(values);
          feedback.textContent = error || "";
          save.disabled = saving || !dirty || error !== undefined;
        }
        form.addEventListener("input", refresh);
        form.addEventListener("change", refresh);
        form.addEventListener("submit", async event => {
          event.preventDefault();
          if (!current() || saving) return;
          refresh();
          if (save.disabled || !form.reportValidity()) return;
          const values = read();
          saving = true;
          form.setAttribute("aria-busy", "true");
          const controls = [...form.elements].filter(input => !input.disabled);
          for (const input of controls) input.disabled = true;
          let result;
          try {
            result = await operation(values);
          } catch (_) { /* Preserve the draft on network failure. */ }
          if (!current()) return;
          if (result?.ok) { dialog.close(); return; }
          for (const input of controls) input.disabled = false;
          saving = false;
          form.removeAttribute("aria-busy");
          feedback.textContent = result?.reason === "upload-conflict" ? stale() : failed();
          save.focus({ preventScroll: true });
        });
        refresh();
        dialog.openInline();
      }
      return { form, open };
    }

    function albumViewEditor(form, album, choices, grid) {
      const { galleryOptions, sortGalleryPhotos, captureDate } = window.RSVP_PHOTO_ALBUM;
      const defaults = settings().galleryPreferences;
      const view = album?.view || { inherit: true, dates: true, sort: defaults.sort, dir: defaults.dir };
      const panel = R.dom("section", { class: "photo-album-view" });
      function toggle(text, checked) {
        const label = R.dom("label", { class: "checkbox-label" });
        const input = R.dom("input", { type: "checkbox" });
        input.checked = checked;
        label.append(input, R.dom("span", {}, T(text)));
        panel.append(label);
        return input;
      }
      function dropdown(text, options, selected) {
        const label = R.dom("label");
        const select = R.dom("select");
        for (const [value, option] of Object.entries(options)) select.append(R.dom("option", { value }, T(option)));
        select.value = selected;
        label.append(R.dom("span", {}, T(text)), select);
        panel.append(label);
        return select;
      }
      const inherit = toggle("Use default sorting", view.inherit);
      const dates = toggle("Show date taken", view.dates);
      const sort = dropdown("Sort photos by", { ...galleryOptions.sort, manual: "Handpicked" }, view.sort);
      const dir = dropdown("Sort direction", galleryOptions.dir, view.dir);
      const hint = note("");
      panel.append(hint);
      form.append(panel);
      const read = () => ({ inherit: inherit.checked, dates: dates.checked, sort: sort.value, dir: dir.value });
      const byId = new Map(choices.map(choice => [choice.photo.id, choice]));
      let order = album?.photoIds || [], photoIds;

      function move(choice, delta) {
        const from = order.indexOf(choice.photo.id);
        const to = from + delta;
        if (from < 0 || !order[to] || !mayEdit() || form.getAttribute("aria-busy") === "true") return;
        [order[from], order[to]] = [order[to], order[from]];
        arrange();
        form.dispatchEvent(new Event("input", { bubbles: true }));
        const controls = [choice.up, choice.down];
        const target = controls[delta < 0 ? 0 : 1];
        (target.disabled ? controls.find(control => !control.disabled) : target)?.focus({ preventScroll: true });
        choice.card.scrollIntoView({ block: "nearest" });
      }

      function addOrderTools(choice) {
        const { photo, card, label } = choice;
        const day = captureDate(photo.takenAt)?.day;
        choice.date = note(day ? window.RSVP_ADMIN_PREFERENCES.formatDate(day) : "—");
        choice.date.classList.add("photo-album-date");
        choice.tools = R.dom("div", { class: "photo-album-order-tools" });
        for (const [key, title, delta] of [["up", "Move up", -1], ["down", "Move down", 1]]) {
          const text = T(title) + " · " + label;
          const control = R.dom("button", { type: "button", class: "btn secondary", title: text }, delta < 0 ? "↑" : "↓");
          control.setAttribute("aria-label", text);
          control.addEventListener("click", () => move(choice, delta));
          choice.tools.append(control);
          choice[key] = control;
        }
        card.append(choice.date, choice.tools);
      }

      // Keep the membership checkboxes, covers and thumbnails on the same cards while reordering.
      function arrange() {
        const rule = albumRule(read());
        const manual = rule.sort === "manual";
        sort.parentElement.hidden = inherit.checked;
        dir.parentElement.hidden = inherit.checked || manual;
        hint.textContent = manual ? T("Use the arrows to set the viewing order.") :
          T(galleryOptions.sort[rule.sort]) + " · " + T(galleryOptions.dir[rule.dir]);
        hint.hidden = !inherit.checked && !manual;
        const selected = choices.filter(c => c.input.checked).map(c => c.photo);
        const sorted = sortGalleryPhotos(selected, rule, order);
        // Keep a handpicked order intact while trying date sorting or inheritance.
        if (manual || !order.length) order = sorted.map(photo => photo.id);
        photoIds = manual ? order : sortGalleryPhotos(selected, { sort: "manual" }, order).map(photo => photo.id);
        for (const choice of choices) {
          choice.card.classList.toggle("photo-album-member", choice.input.checked);
          if (choice.input.checked && !choice.tools) addOrderTools(choice);
          if (choice.tools) {
            choice.tools.hidden = !choice.input.checked || !manual;
            choice.date.hidden = !choice.input.checked || !dates.checked;
          }
        }
        const focused = document.activeElement;
        sorted.forEach((photo, index) => {
          const choice = byId.get(photo.id);
          choice.up.disabled = !index;
          choice.down.disabled = index === sorted.length - 1;
          if (grid.children[index] !== choice.card) grid.insertBefore(choice.card, grid.children[index]);
        });
        if (grid.contains(focused) && focused !== document.activeElement) focused.focus({ preventScroll: true });
      }
      panel.addEventListener("change", arrange);
      grid.addEventListener("change", arrange);
      arrange();
      return () => ({ view: read(), photoIds });
    }

    function editAlbum(trigger, album, selected = []) {
      if (!mayEdit() || busy || popups.get(popupKey)) return;
      const { form, open } = editor(trigger, album ? "Edit album" : "New album");
      const title = R.dom("input", { type: "text", value: album?.title || "" });
      const description = R.dom("textarea");
      title.required = true;
      title.maxLength = 80;
      description.maxLength = 500;
      description.rows = 2;
      description.value = album?.description || "";
      for (const [label, field] of [["Album title", title], ["Description", description]]) {
        const wrapper = R.dom("label");
        wrapper.append(R.dom("span", {}, T(label)), field);
        form.append(wrapper);
      }
      const grid = R.dom("div", { class: "photo-collection-grid" });
      const auto = R.dom("input", { type: "radio", name: "cover" });
      const automatic = R.dom("label", { class: "checkbox-label" });
      auto.checked = !album?.coverId;
      automatic.append(auto, R.dom("span", {}, T("Automatic cover")));
      const choices = photos().map((photo, index) => {
        const card = R.dom("div", { class: "photo-collection-choice" });
        const label = T("Photo {number}", { number: index + 1 });
        const membership = R.dom("label", { class: "checkbox-label" });
        const input = R.dom("input", { type: "checkbox", value: photo.id });
        input.checked = album ? belongs(photo, album.id) : selected.includes(photo.id);
        membership.append(thumbnail(photo), input, R.dom("span", {}, label));
        card.append(membership);
        const cover = R.dom("input", { type: "radio", name: "cover", value: photo.id });
        if (photo.status === "approved") {
          const wrapper = R.dom("label", { class: "checkbox-label" });
          wrapper.append(cover, R.dom("span", {}, T("Cover")));
          cover.setAttribute("aria-label", T("Cover") + " · " + label);
          cover.checked = album?.coverId === photo.id && input.checked;
          cover.addEventListener("change", () => { if (cover.checked) input.checked = true; });
          input.addEventListener("change", () => { if (!input.checked && cover.checked) auto.checked = true; });
          card.append(wrapper);
        } else card.append(note(T(photo.status === "pending" ? "Pending" : "Hidden")));
        grid.append(card);
        return { input, cover, card, label, photo };
      });
      const viewSettings = settings().galleryPreferences && albumViewEditor(form, album, choices, grid);
      if (choices.length) {
        if (!choices.some(choice => choice.cover.checked)) auto.checked = true;
        form.append(R.dom("h3", {}, T("Photos")), note(T("Choose a cover from the approved photos in this album.")), automatic, grid);
      }
      const snapshot = () => JSON.stringify([albums().find(item => item.id === album?.id),
        album && members(album.id).map(photo => photo.id).sort()]);
      const original = snapshot();
      const read = () => ({
        ...(album && { id: album.id }), title: title.value.trim(), description: description.value.trim(),
        coverId: choices.find(choice => choice.cover.checked)?.cover.value || null,
        ...(viewSettings ? viewSettings() : { photoIds: choices.filter(choice => choice.input.checked).map(choice => choice.input.value) }),
      });
      open(read, values => {
        if (!values.title) return "";
        if (albums().some(item => item.id !== album?.id && item.title.toLowerCase() === values.title.toLowerCase()))
          return T("Choose a different album title.");
        if (values.photoIds.length > 5000) return T("The selection is too large. Select up to 5,000 photos.");
        if (original !== snapshot()) return stale();
      }, values => photoSharing.saveAlbum(values));
      title.focus({ preventScroll: true });
    }

    function assign(selection, trigger, popup) {
      if (!mayEdit() || busy || popups.get(popupKey) || !selection.length || selection.some(photo => photoBusy(photo) || photo.deletePending)) return;
      const ids = selection.map(photo => photo.id);
      if (!albums().length) return editAlbum(trigger, null, ids);
      const { form, open } = editor(trigger, "Assign albums", popup);
      const single = ids.length === 1;
      const mode = R.dom("select");
      for (const [key, label] of [["add", "Add to albums"], ["remove", "Remove from albums"], ["replace", "Replace album assignments"]])
        mode.append(R.dom("option", { value: key }, T(label)));
      if (single) mode.value = "replace";
      else {
        const wrapper = R.dom("label");
        wrapper.append(R.dom("span", {}, T("{count} selected", { count: ids.length })), mode);
        form.append(wrapper);
      }
      const choices = albums().map(album => {
        const label = R.dom("label", { class: "photo-storage-choice" });
        const input = R.dom("input", { type: "checkbox", value: album.id });
        input.checked = single && belongs(selection[0], album.id);
        label.append(input, R.dom("span", {}, album.title));
        return { input, label };
      });
      const list = R.dom("div", { class: "photo-collection-choices" });
      list.append(...choices.map(choice => choice.label));
      form.append(note(T("Only album membership changes. Originals stay in place.")), list);
      const read = () => ({ mode: mode.value, ids, albumIds: choices.filter(choice => choice.input.checked).map(choice => choice.input.value) });
      open(read, values => {
        if (ids.length > 5000) return T("The selection is too large. Select up to 5,000 photos.");
        if (!values.albumIds.length && !single) return "";
        const current = new Map(photos().map(photo => [photo.id, photo]));
        if (selection.some(photo => !current.has(photo.id) || photoBusy(current.get(photo.id)) ||
          values.mode === "replace" && JSON.stringify(current.get(photo.id).albumIds) !== JSON.stringify(photo.albumIds))) return stale();
      }, values => photoSharing.assignAlbums(values));
    }

    return {
      assign, summary, names, details, render,
      clear() {
        disposed = true;
        popups.get(popupKey)?.close();
        heading.remove();
        nav.remove();
        status.remove();
        tabs.get("albums").panel.remove();
        tabs.get("comments").panel.remove();
      },
    };
  }

  window.RSVP_ADMIN_PHOTO_ALBUMS = Object.freeze({ create });
})();
