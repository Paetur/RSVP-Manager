// Application-wide experimental opt-in. Personal Auth preferences stay separate.
(function () {
  "use strict";
  function create({ R, T, getStore, getActor, can, managementRpc, reload, show, onChange }) {
    const form = R.byId("shortcutExperimentalForm");
    const summary = R.byId("shortcutExperimentalSummary");
    const helper = R.byId("shortcutsTestHelper");
    const checkboxes = {
      apple_shortcuts_enabled: R.byId("shortcutExperimentalEnabled"),
      show_database_connection: R.byId("showDatabaseConnectionTab"),
      needs_attention_enabled: R.byId("needsAttentionEnabled"),
    };
    const save = R.byId("saveShortcutExperimental");
    const cancel = R.byId("cancelShortcutExperimental");
    const status = R.byId("shortcutExperimentalStatus");
    let owner = null, baseline = null, draft = null, busy = false, generation = 0;
    const current = () => ({
      apple_shortcuts_enabled: getStore().settings?.apple_shortcuts_enabled === true,
      show_database_connection: getStore().settings?.show_database_connection === true,
      needs_attention_enabled: getStore().settings?.needs_attention_enabled === true,
    });
    const permitted = () => Boolean(getActor()) && can("settings", "edit");
    const matches = (left, right) => Boolean(left && right) &&
      Object.keys(checkboxes).every(key => left[key] === right[key]);
    const dirty = () => Boolean(baseline) && !matches(draft, baseline);
    function feedback(message = "", state = "") {
      status.textContent = message;
      status.hidden = !message;
      status.dataset.state = state;
    }
    function controls() {
      const disabled = busy || !permitted();
      const values = draft || current();
      for (const [key, checkbox] of Object.entries(checkboxes)) {
        if (!checkbox) continue;
        checkbox.checked = values[key];
        checkbox.disabled = disabled;
      }
      save.disabled = disabled || !dirty();
      cancel.disabled = disabled;
      form.dataset.dirty = String(dirty());
      form.setAttribute("aria-busy", String(busy));
    }
    function renderHelper(actor) {
      if (!helper) return;
      // The synthetic helper has its own backend and is configured only on test installations.
      let destination;
      const configured = window.RSVP_CONFIG?.shortcutsTestHelperUrl;
      if (actor && can("settings") && typeof configured === "string") {
        try {
          const url = new URL(configured);
          if (url.protocol === "https:" && url.hostname === window.location.hostname &&
              url.pathname === "/shortcuts-test.html" && !url.username && !url.password &&
              !url.search && !url.hash)
            destination = url.href;
        } catch (_) {}
      }
      helper.hidden = !destination;
      if (destination) helper.href = destination;
      else helper.removeAttribute("href");
    }
    function clear() {
      generation++;
      owner = null; baseline = draft = null; busy = false;
      form.hidden = summary.hidden = true;
      feedback(); controls(); renderHelper(null);
    }
    function render() {
      if (!form) return;
      const actor = getActor();
      if (owner !== actor) {
        clear(); owner = actor;
      }
      const settings = current();
      if (!baseline || (!busy && (!dirty() || matches(draft, settings))))
        baseline = draft = settings;
      if (!permitted() && dirty()) {
        baseline = draft = settings;
        generation++; busy = false; feedback();
      }
      renderHelper(actor);
      form.hidden = !permitted();
      summary.hidden = !form.hidden || !actor || !can("settings");
      if (!summary.hidden) {
        const list = R.dom("dl", { class: "record-read-grid compact-read-grid" });
        list.append(
          R.dom("dt", {}, T("Apple Shortcuts")),
          R.dom("dd", {}, T(settings.apple_shortcuts_enabled ? "Enabled" : "Disabled")),
          R.dom("dt", {}, T("Enable Database Connection tab")),
          R.dom("dd", {}, T(settings.show_database_connection ? "Enabled" : "Disabled")),
          R.dom("dt", {}, T("Needs attention")),
          R.dom("dd", {}, T(settings.needs_attention_enabled ? "Enabled" : "Disabled")),
        );
        summary.replaceChildren(list);
      }
      controls();
    }
    for (const [key, checkbox] of Object.entries(checkboxes))
      checkbox?.addEventListener("change", () => {
        if (busy || !permitted()) { controls(); return; }
        draft = { ...draft, [key]: checkbox.checked }; feedback(); controls();
      });
    cancel?.addEventListener("click", () => {
      if (busy) return;
      baseline = draft = current();
      feedback(); controls(); window.RSVP_I18N?.markClean(form);
    });
    form?.addEventListener("submit", async event => {
      event.preventDefault();
      if (busy || !permitted() || !dirty()) return;
      const ticket = generation, actor = getActor(), requested = draft, expected = baseline;
      const focusAfterSave = document.activeElement === save;
      busy = true; feedback(T("Saving…"), "saving"); controls();
      try {
        const result = await managementRpc("admin_save_experimental_settings", {
          p_apple_shortcuts_enabled: requested.apple_shortcuts_enabled,
          p_show_database_connection: requested.show_database_connection,
          p_needs_attention_enabled: requested.needs_attention_enabled,
          p_expected_apple_shortcuts_enabled: expected.apple_shortcuts_enabled,
          p_expected_show_database_connection: expected.show_database_connection,
          p_expected_needs_attention_enabled: expected.needs_attention_enabled,
        });
        if (generation !== ticket || getActor() !== actor || !permitted()) return;
        if (!matches(result, requested)) throw Error("Invalid setting response");
        const settings = getStore().settings;
        const previous = current();
        settings.apple_shortcuts_enabled = result.apple_shortcuts_enabled;
        settings.show_database_connection = result.show_database_connection;
        settings.needs_attention_enabled = result.needs_attention_enabled;
        baseline = draft = current();
        onChange?.(draft, previous);
        await reload();
        if (generation !== ticket || getActor() !== actor || !permitted()) return;
        window.RSVP_I18N?.markClean(form); feedback(T("Saved"), "saved");
      } catch (_) {
        if (generation === ticket && getActor() === actor) {
          const message = T("Your experimental setting could not be saved. Refresh and try again.");
          feedback(message, "error"); show?.(message, "error");
        }
      } finally {
        if (generation === ticket) {
          busy = false;
          controls();
          if (focusAfterSave && document.activeElement === document.body)
            (save.disabled ? cancel : save).focus({ preventScroll: true });
        }
      }
    });
    if (form) form.cleanSaveUpdate = controls;
    return { render, clear };
  }
  window.RSVP_ADMIN_EXPERIMENTAL = { create };
})();
