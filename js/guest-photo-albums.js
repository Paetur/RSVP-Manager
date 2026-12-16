(function () {
  "use strict";

  // Keep only a time marker in browser storage. Use a stable, opaque key even on
  // LAN installations where crypto.subtle is unavailable. Never use the invite code.
  function visitKey(householdId) {
    let hash = 2166136261;
    for (const character of householdId) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return "rsvp-album-visit:" + (hash >>> 0).toString(36);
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
    let viewer, currentScope, visit;
    let selection = null, visiblePhotos = [], showAll = false;
    const preferences = () => store.getSettings().albumPreferences || {};
    const firstName = photo => preferences().showPhotographer && photo.attribution?.guestName?.trim().split(/\s+/)[0];
    const caption = photo => preferences().allowCaptions && photo.comment;
    const downloadUrl = photo => preferences().allowDownloads && photo.downloadSrc;
    const countLabel = count => t(count === 1 ? "{count} photo" : "{count} photos", { count });

    heading.append(title, menuHost);
    album.setAttribute("aria-labelledby", title.id);
    title.tabIndex = -1;
    album.append(heading, help, entries);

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
      fields.push(["Date taken", photoAlbum.captureDateLabel(photo.attribution?.takenAt, R, getLanguage?.())]);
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
        key: previewKey, getReviewDetails: photoDetails, getDownloadSrc: downloadUrl, getDiscussion: discussion,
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
      if (details.childElementCount) open.append(details);
      open.addEventListener("click", () => preview(photo, open));
      entry.append(open);
      return entry;
    }

    function choose(id) {
      selection = id;
      render(true);
      title.focus({ preventScroll: true });
      album.scrollIntoView({ block: "nearest" });
    }

    function albumCard(item, photos, recent) {
      const card = dom("button", { type: "button", class: "guest-photo-album-card" });
      const cover = photos.find(photo => photo.id === item.coverId) || photos[0];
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
      grid.append(...albums.map(({ item, members }) => albumCard(item, members, recent)));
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

    function renderDates(host, photos, recent) {
      const groups = photoAlbum.groupsByDate(photos, {
        R, T: t, language: getLanguage?.(), timeZone: getEventTimezone?.(),
      });
      for (const { label, photos: items } of groups) {
        const day = dom("section", { class: "guest-photo-album-group" });
        day.append(dom(host === entries ? "h3" : "h4", {}, label), photoList(items, recent));
        host.append(day);
      }
    }

    function renderAll(photos, albums, recent) {
      if (!albums.length) {
        renderDates(entries, photos, recent);
        return;
      }
      // Use the hosts' album order. A photo in multiple albums gets one tile
      // and one stop in the viewer, but remains in each individual album.
      const remaining = new Set(photos);
      function section(label, members) {
        if (!members.length) return;
        const group = dom("section", { class: "guest-photo-album-section" });
        group.append(dom("h3", {}, label));
        renderDates(group, members, recent);
        entries.append(group);
      }
      for (const { item, members } of albums) {
        section(item.title, members.filter(photo => remaining.delete(photo)));
      }
      section(t("No album"), [...remaining]);
    }

    function render(visible, view) {
      const settings = store.getSettings();
      const photos = visible ? store.getAlbum() : [];
      const scope = store.invitationScope;
      if (!visible || currentScope !== scope) {
        viewer?.dialog.close();
        viewer = null;
        selection = visit = null;
        showAll = false;
        currentScope = scope;
      }
      if (view) {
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
      const albums = preferences().albumsEnabled ? (settings.albums || []).map(item => ({
        item, members: photos.filter(photo => photo.albumIds?.includes(item.id)),
      })).filter(({ members }) => members.length) : [];
      const active = albums.find(({ item }) => item.id === selection);
      if (!active && !(selection === "new" && fresh.length)) selection = null;
      const detail = selection !== null;
      const albumHome = albums.length && !showAll;
      if (detail) {
        menuHost.append(link(t(albumHome ? "Albums" : "All photos"), null));
        title.textContent = active ? active.item.title : t("New since your last visit");
        const members = active ? active.members : fresh;
        help.textContent = [active?.item.description, countLabel(members.length)].filter(Boolean).join(" · ");
        entries.append(photoList(members, recent));
      } else if (albumHome) {
        title.textContent = t("Albums");
        renderHome(albums, fresh, recent);
      } else {
        title.textContent = t("All photos");
        if (fresh.length) menuHost.append(link(t("New since your last visit") + " (" + fresh.length + ")", "new"));
        renderAll(photos, albums, recent);
      }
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
    return { node: album, render };
  }

  window.RSVP_GUEST_PHOTO_ALBUMS = Object.freeze({ create });
})();
