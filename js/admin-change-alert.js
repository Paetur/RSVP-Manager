// Check the revision of the administrator's loaded event data without replacing it.
(function () {
  "use strict";
  const key = "admin-event-change";
  const marker = value => typeof value === "string" && value ? value : null;

  function sameVersions(rows, versions) {
    return versions && Object.keys(versions).length === rows.length &&
      rows.every(row => row.updated_at && versions[row.id] === row.updated_at);
  }

  function create({ R, T, getActor, hasOpenWork, readMarker, getStore, refresh,
    preferInline = () => false, setInline = () => {} }) {
    let baseline = null, observed = null, dismissed = null;
    let guestPending = false, tasksPending = false;
    let generation = 0, timer = null, pendingRead = null;

    function loaded(value) {
      generation++;
      baseline = marker(value);
      observed = dismissed = null;
      guestPending = tasksPending = false;
      pendingRead = null;
      clearInterval(timer);
      timer = baseline ? setInterval(check, 30000) : null;
      window.RSVP_POPUPS.get(key)?.close();
      setInline(false);
    }

    const available = () => getActor() && !document.hidden && !hasOpenWork();

    function present() {
      const adminPending = observed && observed !== baseline && observed !== dismissed;
      if ((!adminPending && !guestPending) || !available() || window.RSVP_POPUPS.get(key)) return;
      if (!guestPending && preferInline(observed)) {
        setInline(true);
        return;
      }
      setInline(false);
      const displayedGeneration = generation;
      const dialog = window.RSVP_POPUPS.create(key, { class: "admin-change-alert" });
      const title = R.dom("h2", { id: "adminChangeAlertTitle" }, T("interface.messages.event_data_changed"));
      const detail = R.dom("p", { id: "adminChangeAlertDetail" }, T("interface.messages.refresh_to_see_latest"));
      const actions = R.dom("div", { class: "form-actions" });
      const apply = R.dom("button", { class: "btn", type: "button" }, T("interface.messages.refresh_action"));
      const dismiss = R.dom("button", { class: "btn secondary", type: "button" }, T("interface.messages.dismiss_action"));
      const feedback = R.dom("p", { class: "form-feedback", role: "status" });
      feedback.hidden = true;
      dialog.setAttribute("aria-labelledby", title.id);
      dialog.setAttribute("aria-describedby", detail.id);
      dialog.addEventListener("close", () => {
        if (displayedGeneration === generation) {
          dismissed = observed;
          guestPending = false;
        }
      });
      apply.addEventListener("click", async () => {
        // Recheck immediately before the same reload used by the toolbar.
        if (apply.disabled || !available() || displayedGeneration !== generation) return;
        apply.disabled = dismiss.disabled = true;
        actions.setAttribute("aria-busy", "true");
        feedback.dataset.state = "saving";
        feedback.textContent = T("interface.messages.loading_event_data");
        feedback.hidden = false;
        try {
          if (!await refresh() && dialog.open) {
            feedback.dataset.state = "error";
            feedback.textContent = T("interface.messages.event_refresh_retry");
          }
        } finally {
          actions.removeAttribute("aria-busy");
          apply.disabled = dismiss.disabled = false;
          if (dialog.open) apply.focus({ preventScroll: true });
        }
      });
      dismiss.addEventListener("click", () => dialog.close());
      actions.append(dismiss, apply);
      dialog.append(title, detail, actions, feedback);
      dialog.openInline();
      dismiss.focus({ preventScroll: true });
    }

    function tasksSaved() {
      // The write response updates this tab in place. Ignore a poll already
      // in flight and verify the resulting rows on the next normal check.
      pendingRead = null;
      tasksPending = !!baseline?.includes(":");
    }

    async function check() {
      if (guestPending) present();
      if (!baseline || !available() || pendingRead) return;
      const actor = getActor(), currentGeneration = generation;
      const request = readMarker(tasksPending);
      pendingRead = request;
      try {
        const { data, error } = await request;
        if (pendingRead !== request || actor !== getActor() || currentGeneration !== generation) return;
        // A partial deployment or absent endpoint must not poll repeatedly.
        if (["PGRST202", "42883"].includes(error?.code)) loaded(null);
        if (error) return;
        observed = marker(data?.marker ?? data);
        if (tasksPending && observed) {
          tasksPending = false;
          const store = getStore();
          // A matching Tasks list alone cannot clear another section's alert.
          const prior = dismissed || baseline;
          if (observed.includes(":") && observed.split(":")[0] === prior.split(":")[0] &&
              sameVersions(store.tasks, data.tasks) && sameVersions(store.otherCategories, data.otherCategories)) {
            if (dismissed) dismissed = observed;
            else baseline = observed;
          }
        }
        if (!guestPending && (!observed || observed === baseline)) {
          window.RSVP_POPUPS.get(key)?.close();
          setInline(false);
        }
        else present();
      } finally {
        if (pendingRead === request) pendingRead = null;
      }
    }

    function guestAnswersChanged() {
      guestPending = true;
      present();
    }
    // A reply can arrive while a record popup owns focus. Let its close
    // handlers finish restoring the draft and focus before prompting.
    document.addEventListener("close", event => {
      if (guestPending && event.target.tagName === "DIALOG" && !event.target.classList.contains("admin-change-alert"))
        setTimeout(present, 0);
    }, true);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return { loaded, reconcile: present, guestAnswersChanged, tasksSaved };
  }

  window.RSVP_ADMIN_CHANGE_ALERT = { create };
})();
