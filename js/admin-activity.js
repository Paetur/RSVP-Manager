(function () {
  "use strict";

  const photoJobTypes = {
    upload: { title: "Uploading photos", count: "{count} of {total} verified", glyph: "upload" },
    approve: { title: "Approving…", count: "{count}/{total} photos", glyph: "save" },
    move: { title: "Moving to {provider}", count: "{count} of {total} moved", glyph: "move" },
    delete: { title: "Deleting photos", count: "{count} of {total} deleted", glyph: "delete" },
    "remove-copy": { title: "Removing copies from {provider}", count: "{count} of {total} removed", glyph: "delete" },
  };
  const photoProviders = { drive: "Google Drive", disk: "Direct Disk", supabase: "Supabase Storage" };
  const photoStates = {
    queued: "Queued", processing: "interface.messages.invitation_custom_preparing_photo",
    preparing: "Preparing", uploading: "Uploading", verifying: "Verifying original",
    approving: "Approving…", approved: "Approved",
    verified: "Verified", moving: "Moving", moved: "Moved", "cleanup-pending": "Cleanup pending",
    cleaning: "Removing source", deleting: "Deleting", deleted: "Deleted", "deletion-pending": "Deletion pending",
  };
  const failureLabels = { upload: "Upload failed", approve: "Failed", move: "Move failed", delete: "Deletion failed", "remove-copy": "Could not remove copy" };
  const retryLabels = { upload: "Retry upload", approve: "Retry photo update", move: "Retry move", delete: "Retry deletion", "remove-copy": "Retry removal" };
  const completedStates = new Set(["verified", "approved", "moved", "deleted"]);
  const failedStates = new Set(["failed", "deletion-pending", "cleanup-pending"]);
  const autoClearDelay = 5000;

  function create({ R, T, host, photoHost, navigate, glyph, onClearCompleted }) {
    const idle = { pending: 0, failed: 0 };
    const sources = { invites: "Invites", photos: "Photos" };
    const queues = new Map();
    const toggle = R.dom("button", { id: "adminActivityToggle", class: "admin-activity-toggle", type: "button" });
    const title = R.dom("strong");
    const summary = R.dom("span", { class: "admin-activity-summary" });
    const details = R.dom("ul", { id: "adminActivityDetails", class: "admin-activity-details" });
    const announcement = R.dom("span", { class: "sr-only" });
    announcement.setAttribute("role", "status");
    toggle.setAttribute("aria-controls", details.id);
    toggle.append(title, summary);
    host.append(toggle, details);
    host.after(announcement);
    const photoPanel = R.dom("div", { class: "admin-activity-photo-panel" });
    const photoToolbar = R.dom("div", { class: "admin-activity-photo-toolbar" });
    const photoHeading = R.dom("div", { class: "admin-activity-photo-heading" });
    const photoTitle = R.dom("strong");
    const photoSummary = R.dom("span", { class: "admin-activity-summary" });
    const clearCompleted = R.dom("button", { type: "button", class: "btn secondary admin-activity-clear-completed" });
    const photoJobs = R.dom("ul", { class: "admin-activity-photo-jobs" });
    photoHeading.append(photoTitle, photoSummary);
    photoToolbar.append(photoHeading, clearCompleted);
    photoPanel.append(photoToolbar, photoJobs);
    const jobViews = new Map();
    let photosActive = false, expandedJob = null, jobSequence = 0;
    let clearTimer = null, clearDeadline = 0;

    function setOpen(open, restoreFocus = false) {
      const hadFocus = details.contains(document.activeElement);
      details.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (!open && restoreFocus && hadFocus) toggle.focus({ preventScroll: true });
    }

    const rows = Object.entries(sources).map(([source, label]) => {
      const row = R.dom("li");
      const link = R.dom("button", { class: "admin-activity-section", type: "button" });
      const title = R.dom("strong");
      const summary = R.dom("span");
      link.append(title, summary);
      link.addEventListener("click", () => {
        openMenu(false);
        navigate(source);
      });
      row.append(link);
      if (source === "photos") row.append(photoPanel);
      details.append(row);
      return { source, label, row, title, summary };
    });
    const headerPhotos = rows.find(row => row.source === "photos").row;

    function focusAfterPhotoChange() {
      const job = !photoPanel.hidden && (photosActive || !details.hidden) &&
        photoJobs.querySelector(".admin-activity-job-toggle");
      const target = job || (photosActive && document.getElementById("mainPhotosTab")) ||
        (!host.hidden && toggle) || host.parentElement.querySelector("#refreshButton:enabled");
      target?.focus({ preventScroll: true });
    }

    function cancelAutoClear() {
      clearTimeout(clearTimer);
      clearTimer = null;
      clearDeadline = 0;
    }

    function renderClearLabel() {
      const label = T("Clear completed");
      if (!clearDeadline) {
        clearCompleted.textContent = label;
        return;
      }
      // Keep one deadline across tab changes, queue updates and delayed browser timers.
      const remaining = clearDeadline - performance.now();
      const seconds = Math.max(1, Math.ceil(remaining / 1000));
      clearCompleted.textContent = label + " (" + seconds + ")";
      if (clearTimer !== null) return;
      clearTimer = setTimeout(() => {
        clearTimer = null;
        if (performance.now() < clearDeadline) return renderClearLabel();
        clearDeadline = 0;
        onClearCompleted();
      }, Math.ceil(remaining - (seconds - 1) * 1000));
    }

    clearCompleted.addEventListener("click", () => {
      cancelAutoClear();
      onClearCompleted?.();
      if (clearCompleted.hidden) focusAfterPhotoChange();
    });

    function openMenu(open) {
      setOpen(open, true);
      render();
    }

    toggle.addEventListener("click", () => openMenu(details.hidden));
    host.addEventListener("keydown", event => {
      if (event.key !== "Escape" || details.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      openMenu(false);
    });
    document.addEventListener("click", event => {
      if (!details.hidden && !host.contains(event.target)) openMenu(false);
    });

    function describe({ pending, failed }) {
      return [
        pending && T("{count} working", { count: pending }),
        failed && T("{count} needs retry", { count: failed }),
      ].filter(Boolean).join(" · ");
    }

    function newJobView(job) {
      const config = photoJobTypes[job.type];
      const row = R.dom("li");
      row.dataset.activityJob = job.type;
      const trigger = R.dom("button", { type: "button", class: "admin-activity-job-toggle" });
      const symbol = glyph?.(config.glyph);
      if (symbol) {
        const icon = R.dom("span", { class: "admin-activity-job-icon" });
        icon.append(symbol);
        trigger.append(icon);
      }
      const label = R.dom("strong");
      const count = R.dom("span", { class: "admin-activity-job-count" });
      const status = R.dom("span", { class: "admin-activity-job-summary" });
      const caption = R.dom("span", { class: "admin-activity-job-caption" });
      caption.append(label, status);
      trigger.append(caption, count);
      const progress = R.dom("progress", { class: "admin-activity-job-progress" });
      const files = R.dom("ul", { id: `adminActivityPhotoJob${++jobSequence}`, class: "admin-activity-job-files" });
      trigger.setAttribute("aria-controls", files.id);
      trigger.addEventListener("click", () => {
        expandedJob = expandedJob === job.id ? null : job.id;
        render();
      });
      row.append(trigger, progress, files);
      return { row, trigger, label, count, status, progress, files, items: new Map() };
    }

    function newItemView(trigger) {
      const row = R.dom("li", { class: "admin-activity-job-file" });
      const label = R.dom("strong");
      const detail = R.dom("small");
      const note = R.dom("small");
      const attribution = R.dom("div", { class: "admin-activity-job-attribution" });
      attribution.append(label, detail, note);
      const info = R.dom("div", { class: "admin-activity-job-file-info" });
      const status = R.dom("span", { class: "admin-activity-job-file-status" });
      const complete = R.dom("span", { class: "admin-activity-job-check" }, "✓");
      complete.setAttribute("aria-hidden", "true");
      const state = R.dom("span");
      const percent = R.dom("span", { class: "admin-activity-job-file-percent" });
      const bytes = R.dom("small", { class: "admin-activity-job-file-bytes" });
      status.append(complete, state, percent);
      const bar = R.dom("progress", { max: 100 });
      const retry = R.dom("button", { class: "btn secondary admin-activity-job-retry", type: "button" });
      info.append(status, bytes, bar, retry);
      row.append(attribution, info);
      const itemView = { row, label, detail, note, status, complete, state, percent, bytes, bar, retry };
      retry.addEventListener("click", event => {
        const run = itemView.run;
        if (!run || retry.disabled) return;
        event.stopPropagation();
        trigger.focus({ preventScroll: true });
        run();
      });
      return itemView;
    }

    function putInOrder(list, row, index) {
      const current = list.children[index];
      if (current !== row) list.insertBefore(row, current || null);
    }

    function renderItems(job, view) {
      const ids = new Set(job.items.map(item => item.id));
      for (const [id, item] of view.items) {
        if (ids.has(id)) continue;
        if (item.row.contains(document.activeElement)) view.trigger.focus({ preventScroll: true });
        item.row.remove();
        view.items.delete(id);
      }
      for (const [index, item] of job.items.entries()) {
        const entry = view.items.get(item.id) || newItemView(view.trigger);
        view.items.set(item.id, entry);
        putInOrder(view.files, entry.row, index);
        entry.row.dataset.activityPhoto = item.id;
        const label = item.label || T("Photo {count}", { count: index + 1 });
        entry.label.textContent = label;
        entry.detail.textContent = item.detail || "";
        entry.detail.hidden = !item.detail;
        const cleanup = item.state === "cleanup-pending";
        const deletionPending = item.state === "deletion-pending";
        const note = cleanup ? (job.type === "remove-copy" ? "Storage copy removal needs retry." : "Destination verified. Source removal needs retry.") :
          deletionPending ? "Photo deletion still needs to finish." : "";
        entry.note.hidden = !note;
        entry.note.textContent = note ? T(note) : "";
        const done = completedStates.has(item.state);
        const failed = failedStates.has(item.state);
        entry.status.dataset.phase = cleanup ? "cleanup" : failed ? "failed" : done ? "done" : "working";
        entry.complete.hidden = !done;
        const state = item.state === "failed" ? failureLabels[job.type] :
          job.type === "remove-copy" && item.state === "deleted" ? "Removed" : photoStates[item.state];
        const transfer = item.transfer;
        const formatted = transfer && window.RSVP_PHOTO_SHARING?.formatUploadProgress?.(transfer, window.RSVP_I18N?.language);
        entry.state.textContent = T(state);
        entry.percent.textContent = item.state === "uploading" ? formatted?.percent || "" : "";
        entry.percent.hidden = !entry.percent.textContent;
        entry.bytes.textContent = formatted?.bytes || "";
        entry.bytes.hidden = !entry.bytes.textContent;
        const approving = item.state === "approving";
        entry.bar.hidden = !approving && !["processing", "uploading"].includes(item.state) &&
          !(item.state === "verifying" && transfer);
        entry.bar.setAttribute("aria-label", approving
          ? T("{action} for {photo}", { action: T(state), photo: label })
          : T("Upload progress for {photo}", { photo: label }));
        if (transfer) entry.bar.value = transfer.percent;
        else entry.bar.removeAttribute("value");
        const retryLabel = T(cleanup ? "Retry cleanup" : retryLabels[job.type]);
        entry.run = failed && typeof item.retry === "function" ? item.retry : null;
        if (!entry.run && document.activeElement === entry.retry) view.trigger.focus({ preventScroll: true });
        entry.retry.hidden = !entry.run;
        entry.retry.textContent = retryLabel;
        entry.retry.setAttribute("aria-label", T("{action} for {photo}", { action: retryLabel, photo: label }));
      }
    }

    function renderJobs(jobs) {
      const ids = new Set(jobs.map(job => job.id));
      for (const [id, view] of jobViews) {
        if (ids.has(id)) continue;
        view.row.remove();
        jobViews.delete(id);
      }
      if (!ids.has(expandedJob)) expandedJob = null;
      for (const [index, job] of jobs.entries()) {
        const view = jobViews.get(job.id) || newJobView(job);
        jobViews.set(job.id, view);
        putInOrder(photoJobs, view.row, index);
        const config = photoJobTypes[job.type];
        const provider = T(photoProviders[job.provider] || "");
        view.label.textContent = T(config.title, { provider });
        const complete = job.items.filter(item => completedStates.has(item.state)).length;
        const cleanup = job.items.filter(item => item.state === "cleanup-pending").length;
        const failed = job.items.filter(item => failedStates.has(item.state)).length - cleanup;
        const total = job.items.length;
        const count = T(config.count, { count: complete, total });
        const status = [cleanup && T("{count} cleanup pending", { count: cleanup }),
          failed && T("{count} needs retry", { count: failed })].filter(Boolean).join(" · ");
        view.count.textContent = T("{count}/{total} photos", { count: complete, total });
        view.status.textContent = status;
        view.status.hidden = !status;
        view.status.dataset.phase = failed ? "failed" : "cleanup";
        view.trigger.setAttribute("aria-label", [view.label.textContent, count, status].filter(Boolean).join(" · "));
        view.progress.max = total;
        if (job.type === "approve" && job.running && !complete) view.progress.removeAttribute("value");
        else view.progress.value = complete;
        view.progress.setAttribute("aria-label", view.label.textContent);
        view.progress.setAttribute("aria-valuetext", count);
        const expanded = expandedJob === job.id;
        view.trigger.setAttribute("aria-expanded", String(expanded));
        view.files.hidden = !expanded;
        if (expanded) renderItems(job, view);
      }
    }

    function render() {
      const focused = document.activeElement;
      const photoFocus = photoPanel.contains(focused);
      const photos = queues.get("photos") || idle;
      const invites = queues.get("invites") || idle;
      const jobs = (photos.jobs || []).filter(job => job.items.length > 0);
      const hasJobs = jobs.length > 0;
      const photoMessage = describe(photos);
      const message = describe({
        pending: invites.pending + (photosActive ? 0 : photos.pending),
        failed: invites.failed + (photosActive ? 0 : photos.failed),
      });
      const headerHasPhotos = !photosActive && Boolean(photoMessage || hasJobs);
      const focusedQueue = rows.find(row => row.row.contains(focused));
      for (const row of rows) {
        const queue = queues.get(row.source) || idle;
        row.title.textContent = T(row.label);
        row.summary.textContent = describe(queue);
        row.row.hidden = row.source === "photos" ? !headerHasPhotos : !queue.pending && !queue.failed;
      }
      title.textContent = T("Activity");
      summary.textContent = message || (headerHasPhotos ? T("All caught up") : "");
      const announcementCounts = describe({ pending: invites.pending + photos.pending, failed: invites.failed + photos.failed });
      const announcementMessage = announcementCounts || (hasJobs ? T("All caught up") : "");
      const status = announcementMessage ? title.textContent + " · " + announcementMessage : "";
      if (announcement.textContent !== status) announcement.textContent = status;
      photoPanel.hidden = !(hasJobs || photosActive && photoMessage);
      if (photoHost) photoHost.hidden = !photosActive || photoPanel.hidden;
      photoHeading.hidden = !photosActive;
      photoTitle.textContent = title.textContent;
      photoSummary.textContent = photoMessage;
      const completed = jobs.filter(job => !job.running && job.items.every(item => completedStates.has(item.state)));
      clearCompleted.hidden = !onClearCompleted || !completed.length;
      if (clearCompleted.hidden || photos.pending || photos.failed || completed.length !== jobs.length) cancelAutoClear();
      else if (!clearDeadline) clearDeadline = performance.now() + autoClearDelay;
      renderClearLabel();
      photoToolbar.hidden = photoHeading.hidden && clearCompleted.hidden;
      photoJobs.hidden = !hasJobs;
      details.classList.toggle("has-photo-jobs", headerHasPhotos && hasJobs);
      if (photosActive || !details.hidden || !hasJobs) renderJobs(jobs);
      host.hidden = !message && !headerHasPhotos;
      if (host.hidden) {
        setOpen(false);
      }
      if (photoFocus && (!focused.isConnected || photoPanel.hidden || focused.hidden)) {
        focusAfterPhotoChange();
      } else if (host.contains(focused) && host.hidden) {
        host.parentElement.querySelector("#refreshButton:enabled")?.focus({ preventScroll: true });
      } else if (focusedQueue?.row.hidden) {
        toggle.focus({ preventScroll: true });
      }
    }

    setOpen(false);
    render();
    return {
      render,
      update(source, { pending, failed, jobs = [] }) {
        queues.set(source, { pending, failed, jobs });
        render();
      },
      setPhotosActive(active) {
        const inPhotos = Boolean(active && photoHost);
        if (photosActive === inPhotos) return;
        const focused = document.activeElement;
        const photoFocus = photoPanel.contains(focused);
        photosActive = inPhotos;
        (photosActive ? photoHost : headerPhotos).append(photoPanel);
        if (photoFocus && !photosActive) setOpen(true);
        render();
        if (photoFocus && focused.isConnected && !photoPanel.hidden) focused.focus({ preventScroll: true });
      },
      clear() {
        queues.clear();
        expandedJob = null;
        render();
      },
    };
  }

  window.RSVP_ADMIN_ACTIVITY = Object.freeze({ create });
})();
