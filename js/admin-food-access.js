// Food access for the full roster or only households selected in Invites.
(function () {
  "use strict";

  function create({
    R, T, getStore, getActor, can, ordered, planningConfiguration, groupLabel,
    managementRpc, reload, show, applySavedFoodAccess,
  }) {
    const key = "food-access";
    const label = "food.messages.food_access";
    const commitmentLock = "food.messages.disabling_access_is_blocked_while_food_commitments_or_a_confirmed";
    const permissionError = "interface.messages.access_this_action_is_not_allowed_by_your_administrator_permissions";
    let reconcile = () => {};

    function canView() {
      return Boolean(getActor() && getStore().settings && can("food") && can("households"));
    }

    function householdRows(sessions) {
      const store = getStore();
      const active = new Map();
      for (const guest of store.guests) {
        if (guest.archived_at) continue;
        if (!active.has(guest.household_id)) active.set(guest.household_id, []);
        active.get(guest.household_id).push(guest);
      }
      const defaults = new Map(store.defaults.map(d => [d.household_id + ":" + d.session_id, d.is_invited]));
      const overrides = new Map(store.overrides.map(o => [o.guest_id + ":" + o.session_id, o.is_invited]));
      return store.households.filter(household =>
        !household.archived_at && active.has(household.id) && typeof household.food === "boolean"
      ).map(household => {
        const access = window.RSVP_ADMIN_HOUSEHOLD_SESSIONS.foodAccess(household, store);
        const choices = sessions.map(session => {
          const invited = defaults.get(household.id + ":" + session.id) ?? false;
          const included = active.get(household.id).some(({ id }) =>
            overrides.get(id + ":" + session.id) ?? invited);
          const choice = access.choice(session, included);
          return { ...choice, checked: household.food && choice.available && choice.initial };
        });
        return {
          household, choices, id: household.id,
          name: R.householdName(household) || T("interface.messages.unnamed_household"),
          allowed: choices.length ? choices.some(choice => choice.checked) : household.food,
          interest: household.food_interest,
          menus: sessions.length ? window.RSVP_ADMIN_OVERVIEW.foodResponse(store, household, active.get(household.id)).menus : [],
          locked: access.locked,
        };
      });
    }

    function rosterGroups(entries) {
      const { households, relationGroups } = getStore();
      const ungrouped = T("interface.messages.ungrouped");
      const topGroups = new Map(planningConfiguration().groups.map(({ id }) => [id, []]));
      topGroups.set("", []);
      for (const household of households) {
        if (household.archived_at) continue;
        (topGroups.get(household.planning_group_id) || topGroups.get("")).push(household);
      }
      const byId = new Map(entries.map(entry => [entry.id, entry]));
      const relationNames = new Map(relationGroups.map(({ id, name }) => [id, name]));
      const groups = [];
      for (const [id, households] of topGroups) {
        if (!households.some(household => byId.has(household.id))) continue;
        const subgroups = [];
        for (const relationId of R.relationGroupOrder(id, households, relationGroups)) {
          const members = households.filter(household => (household.relation_group_id || "") === relationId);
          // Resolve saved tree order before filtering so a hidden parent cannot reorder its children.
          const rows = R.householdTreeOrder(members, ordered)
            .map(household => byId.get(household.id)).filter(Boolean);
          if (rows.length) subgroups.push({ name: relationNames.get(relationId), rows });
        }
        const someNamed = subgroups.some(subgroup => subgroup.name);
        if (someNamed)
          for (const subgroup of subgroups) subgroup.name ||= ungrouped;
        groups.push({ name: id ? groupLabel(id) : ungrouped, subgroups });
      }
      return groups;
    }

    function open(trigger, restoreFocus, selectedIds) {
      if (!canView()) return false;
      const existing = window.RSVP_POPUPS.get(key);
      if (existing) {
        existing.querySelector("input")?.focus();
        return true;
      }

      const owner = getActor();
      const sessionMode = getStore().sessions.length > 0;
      const dialog = window.RSVP_POPUPS.create(key, { class: "food-access-dialog" }, trigger);
      dialog.dataset.foodAccess = "view";
      dialog.dataset.requiresHouseholdsView = "true";
      dialog.setAttribute("aria-label", T(label));
      const title = R.dom("h2", {}, T(label));
      const scope = R.dom("p", { id: "foodAccessScope", class: "muted" }, T("food.messages.food_access_scope"));
      if (selectedIds) title.append(" · " + T("interface.messages.invites_count_selected", { count: selectedIds.size }));
      const form = R.dom("form", { class: "food-access-form" });
      const search = R.dom("input", { id: "foodAccessSearch", type: "search",
        placeholder: T("food.messages.food_access_search") });
      search.setAttribute("aria-label", T("food.messages.food_access_search"));
      const filters = R.dom("div", { class: "food-access-filters" });
      filters.setAttribute("role", "group");
      filters.setAttribute("aria-label", T(label));
      const roster = R.dom("div", { class: "food-access-roster" });
      const lockHelp = R.dom("p", { id: "foodAccessLockHelp", class: "micro muted" }, T(commitmentLock));
      const status = R.dom("p", { class: "status hidden" });
      status.setAttribute("role", "status");
      status.tabIndex = -1;
      const actions = R.dom("div", { class: "form-actions" });
      const save = R.dom("button", { type: "submit", class: "btn" }, T("Save"));
      const cancel = R.dom("button", { type: "button", class: "btn secondary" });
      const unsaved = R.dom("span", { class: "food-access-unsaved micro" });
      unsaved.setAttribute("aria-live", "polite");
      actions.append(unsaved, cancel, save);
      form.append(search, filters, roster, lockHelp, status, actions);
      dialog.append(title, scope, form);

      const drafts = new Map();
      const buttons = new Map();
      const current = () => getActor() === owner && canView();
      const canEdit = () => current() && can("households", "edit") &&
        sessionMode === (getStore().sessions.length > 0) && (!sessionMode || can("invites") && can("food", "edit"));

      // Keep the original permissions and menu answers across search, refresh and failed saves.
      function changes() {
        return Array.from(drafts, ([household_id, draft]) => {
          const selection = sessionMode
            ? window.RSVP_ADMIN_HOUSEHOLD_SESSIONS.foodSelection(draft.household, draft.choices)
            : { enabled: draft.enabled, sessions: [] };
          return { household_id, expected: draft.household.food, ...selection };
        });
      }

      let filter = selectedIds ? "all" : "allowed", saving = false, discarding = false;
      for (const [value, name] of [
        ["allowed", "food.messages.food_access_allowed"],
        ["all", "All"],
        ["blocked", "food.messages.food_access_blocked"],
      ]) {
        const button = R.dom("button", { type: "button", class: "btn secondary" });
        button.dataset.foodAccessFilter = value;
        button.addEventListener("click", () => {
          filter = value;
          render();
        });
        filters.append(button);
        buttons.set(value, { button, name });
      }

      function updateForm() {
        const editable = canEdit();
        form.dataset.dirty = String(drafts.size > 0);
        unsaved.hidden = !drafts.size;
        unsaved.textContent = drafts.size ? T("interface.messages.unsaved") + " · " + drafts.size : "";
        form.setAttribute("aria-busy", String(saving));
        save.classList.toggle("hidden", !editable);
        save.disabled = saving || discarding || !drafts.size || !editable;
        search.disabled = saving;
        cancel.disabled = saving || discarding;
        cancel.textContent = T(editable || drafts.size ? "Cancel" : "Close");
      }

      function render() {
        if (!current()) {
          dialog.close();
          return;
        }
        const sessions = can("invites") ? ordered(getStore().sessions, "name") : [];
        scope.hidden = !sessions.length;
        if (scope.hidden) dialog.removeAttribute("aria-describedby");
        else dialog.setAttribute("aria-describedby", scope.id);
        const entries = householdRows(sessions).filter(row => !selectedIds || selectedIds.has(row.id));
        dialog.classList.toggle("has-session-access", !!sessions.length);
        const allowed = entries.filter(row => row.allowed).length;
        const counts = { allowed, all: entries.length, blocked: entries.length - allowed };
        for (const [value, { button, name }] of buttons) {
          button.textContent = T(name) + " " + counts[value];
          button.setAttribute("aria-pressed", String(filter === value));
          button.disabled = saving;
        }

        const term = search.value.trim().toLocaleLowerCase();
        const visible = entries.filter(row => (filter === "all" || row.allowed === (filter === "allowed"))
          && row.name.toLocaleLowerCase().includes(term));
        const editable = canEdit();
        const headings = R.dom("tr");
        const columns = ["Household", "Food interest", sessions.length ? "Sessions" : label];
        for (const label of columns) {
          const cell = R.dom("th", {}, T(label));
          cell.scope = "col";
          headings.append(cell);
        }
        const header = R.dom("thead");
        header.append(headings);

        const focused = roster.contains(document.activeElement) ? document.activeElement : null;
        const focusedId = focused?.closest("tr")?.dataset.foodAccessHousehold;
        const controls = new Map(sessions.map(s => [s.id, []]));
        const bulkUpdates = [];
        let refocus;
        function sync() {
          for (const update of bulkUpdates) update();
          updateForm();
        }

        function drawSession(entry, choice) {
          const { session, locked, available } = choice;
          const option = R.dom("label", { class: "food-access-session" });
          const input = R.dom("input", { type: "checkbox" });
          input.dataset.foodSession = session.id;
          input.setAttribute("aria-label", [T(label), entry.name, session.name].join(" · "));
          if (locked) input.setAttribute("aria-describedby", lockHelp.id);
          const text = R.dom("span", {}, session.name + (session.is_active ? "" : T("interface.messages.inactive_2")));
          text.append(R.dom("small", { class: "micro" }, T(choice.detail)));
          option.append(input, text);
          option.classList.toggle("is-unavailable", !available);
          const findChoice = draft => draft.choices.find(item => item.session.id === session.id);
          const draft = drafts.get(entry.id);
          const saved = draft ? findChoice(draft) : choice;
          input.checked = available && Boolean(saved?.checked);
          input.disabled = !available || !saved || locked || !editable || saving;
          function set(checked) {
            if (input.disabled || saving || !canEdit()) return;
            const edit = drafts.get(entry.id) || {
              household: entry.household, choices: entry.choices.map(item => ({ ...item })),
            };
            const item = findChoice(edit);
            item.checked = input.checked = checked;
            if (edit.choices.some(c => c.checked !== (edit.household.food && c.available && c.initial)))
              drafts.set(entry.id, edit);
            else drafts.delete(entry.id);
          }
          input.addEventListener("change", () => {
            set(input.checked);
            sync();
          });
          controls.get(session.id).push({ input, set });
          if (focusedId === entry.id && focused.dataset.foodSession === session.id) refocus = input;
          return option;
        }

        function drawBulk() {
          const menus = sessions.filter(s => s.is_active && s.food_mode !== "none");
          if (!visible.length || !menus.length || !editable) return;
          const strip = R.dom("div", { class: "food-access-bulk" });
          strip.setAttribute("role", "group");
          strip.setAttribute("aria-label", T("Select all"));
          const title = R.dom("strong", {}, T("Select all"));
          title.append(R.dom("small", { class: "micro" }, T("Shown") + " · " + visible.length));
          strip.append(title);
          for (const session of menus) {
            const label = R.dom("label", { class: "food-access-session" });
            const input = R.dom("input", { type: "checkbox" });
            input.dataset.foodAllSession = session.id;
            input.setAttribute("aria-label", T("Select all") + " · " + session.name);
            const count = R.dom("span", { class: "micro", id: "foodBulkCount-" + session.id });
            input.setAttribute("aria-describedby", count.id);
            label.append(input, R.dom("span", {}, session.name), count);
            strip.append(label);
            const targets = () => controls.get(session.id).filter(row => !row.input.disabled);
            bulkUpdates.push(() => {
              const available = targets();
              const selected = available.filter(row => row.input.checked).length;
              input.disabled = !available.length;
              input.checked = available.length > 0 && selected === available.length;
              input.indeterminate = selected > 0 && selected < available.length;
              count.textContent = selected + "/" + available.length;
            });
            input.addEventListener("change", () => {
              for (const row of targets()) row.set(input.checked);
              sync();
            });
            if (focused?.dataset.foodAllSession === session.id) refocus = input;
          }
          roster.prepend(strip);
        }

        function drawRow(entry) {
          const row = R.dom("tr");
          row.dataset.foodAccessHousehold = entry.id;
          const name = R.dom("th", {}, entry.name);
          name.scope = "row";
          const interest = R.dom("td");
          const labelAnswer = value => T(value === true ? "Yes" : value === false ? "No" : "Unanswered");
          if (entry.menus.length) {
            for (const menu of entry.menus) {
              const line = R.dom("div");
              if (menu.names.length) line.append(R.dom("div", { class: "micro" }, menu.names.join(" · ")));
              line.append(labelAnswer(menu.interest));
              interest.append(line);
            }
          } else interest.textContent = sessionMode ? "—" : labelAnswer(entry.interest);
          const access = R.dom("td");
          if (entry.choices.length) {
            const options = R.dom("div", { class: "food-access-sessions" });
            options.append(...entry.choices.map(choice => drawSession(entry, choice)));
            access.append(options);
          } else if (sessionMode) {
            // Invitation details are unavailable. Never offer an event-wide override.
            access.textContent = T(entry.allowed ? "food.messages.food_access_allowed" : "food.messages.food_access_blocked");
          } else {
            const change = R.dom("label", { class: "food-access-toggle" });
            const checkbox = R.dom("input", { type: "checkbox", disabled: !editable || saving || entry.locked });
            checkbox.checked = drafts.get(entry.id)?.enabled ?? entry.allowed;
            checkbox.setAttribute("aria-label", T(label) + " · " + entry.name);
            if (entry.locked) checkbox.setAttribute("aria-describedby", lockHelp.id);
            checkbox.addEventListener("change", () => {
              if (!canEdit() || saving || entry.locked) return;
              const original = drafts.get(entry.id) || entry;
              if (checkbox.checked === original.household.food) drafts.delete(entry.id);
              else drafts.set(entry.id, { ...original, enabled: checkbox.checked });
              sync();
            });
            change.append(checkbox);
            access.append(change);
            if (entry.id === focusedId) refocus = checkbox;
          }
          row.append(name, interest, access);
          return row;
        }
        roster.replaceChildren();
        for (const { name, subgroups } of rosterGroups(visible)) {
          const group = R.dom("fieldset", { class: "venue-assignment-category food-access-group" });
          const table = R.dom("table", { class: "food-access-table" });
          table.append(header.cloneNode(true));
          for (const subgroup of subgroups) {
            const body = R.dom("tbody");
            if (subgroup.name) {
              const heading = R.dom("tr", { class: "food-access-relational-heading" });
              const name = R.dom("th", {}, subgroup.name);
              name.scope = "rowgroup";
              name.colSpan = columns.length;
              heading.append(name);
              body.append(heading);
            }
            body.append(...subgroup.rows.map(drawRow));
            table.append(body);
          }
          group.append(R.dom("legend", {}, name), table);
          roster.append(group);
        }
        if (!visible.length)
          roster.append(R.dom("p", { class: "muted food-access-empty" }, T("food.messages.food_access_empty")));
        drawBulk();
        lockHelp.classList.toggle("hidden", !visible.some(entry => entry.locked));
        sync();
        refocus?.focus({ preventScroll: true });
      }

      async function requestClose() {
        if (saving || discarding) return;
        if (!drafts.size) {
          dialog.close();
          return;
        }
        discarding = true;
        updateForm();
        try {
          if (await window.RSVP_INLINE.confirm(T("Discard unsaved changes?"), {
            trigger: cancel, host: dialog, action: "Discard changes",
          })) dialog.close();
        } finally {
          discarding = false;
          if (dialog.open) updateForm();
        }
      }

      search.addEventListener("input", render);
      cancel.addEventListener("click", requestClose);
      dialog.addEventListener("cancel", event => {
        if (!saving && !drafts.size) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void requestClose();
      }, true);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        const pending = changes();
        if (saving || discarding || !canEdit() || !pending.length) return;
        saving = true;
        R.showStatus(status, "");
        render();
        let saved = 0, failure = "";
        const reason = T("food.messages.food_access_update_reason");
        function accept(row) {
          applySavedFoodAccess(row.household_id, row.enabled, row.sessions);
          drafts.delete(row.household_id);
          saved++;
        }
        if (sessionMode) {
          try {
            await managementRpc("admin_save_food_access", { p_changes: pending, p_reason: reason });
            if (!current() || !dialog.open) return;
            pending.forEach(accept);
          } catch (error) {
            failure = R.safeError(error);
          }
        } else {
          // Events without sessions retain the event menu and its existing write permission.
          for (const row of pending) {
            if (!current() || !dialog.open) return;
            try {
              if (!canEdit()) throw new Error(T(permissionError));
              await managementRpc("admin_set_food_access", {
                p_household_id: row.household_id, p_expected: row.expected, p_enabled: row.enabled, p_reason: reason,
              });
              if (!current() || !dialog.open) return;
              accept(row);
            } catch (error) {
              failure = drafts.get(row.household_id).name + " · " + R.safeError(error);
              break;
            }
          }
        }
        const refreshed = !saved || await reload({ showFeedback: false });
        if (!current() || !dialog.open) return;
        saving = false;
        if (!failure) {
          dialog.close();
          show(T(refreshed ? "interface.messages.changes_saved" : "food.messages.food_access_saved_refresh_failed"),
            refreshed ? "success" : "info");
          return;
        }
        render();
        R.showStatus(status, failure, "error");
        status.focus();
      });
      dialog.addEventListener("close", () => {
        reconcile = () => {};
        restoreFocus?.();
      }, { once: true });
      reconcile = render;
      render();
      dialog.openInline();
      search.focus();
      return true;
    }

    return { canView, open, reconcile: () => reconcile() };
  }

  window.RSVP_ADMIN_FOOD_ACCESS = { create };
})();
