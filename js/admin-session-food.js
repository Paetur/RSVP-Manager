// The event menu still owns dish names, recipes and translations. A session
// edits only its own quantities and household records, never the event claims.
(function () {
  "use strict";
  function create({
    R, T, can, ordered, getStore, getActor, activateFood, foodAccess, foodItemName,
    foodTypeLabel, managementRpc, reload, show,
  }) {
    const $ = R.byId, dom = R.dom;
    const host = $("sessionFoodHost");
    const picker = $("foodAssignmentMenu");
    let selected = "", view = "items", pending = null;
    const button = (label, type = "button") =>
      dom("button", { class: type === "submit" ? "btn" : "btn secondary", type }, T(label));
    const separate = () => ordered(getStore().sessions.filter(s => s.food_mode === "separate"), "name");
    const current = () => separate().find(s => s.id === selected);

    // Individual guest invitations override the household default.
    function invitedHouseholds(sessionId, excluded) {
      const { defaults, overrides, guests } = getStore();
      const invited = new Set(defaults.filter(d => d.is_invited && d.session_id === sessionId)
        .map(d => d.household_id));
      const exceptions = new Map(overrides.filter(o => o.session_id === sessionId)
        .map(o => [o.guest_id, o.is_invited]));
      return new Set(guests.filter(g => !g.archived_at && !excluded?.has(g.id) &&
        (exceptions.get(g.id) ?? invited.has(g.household_id))).map(g => g.household_id));
    }

    // Index invitations once per render, not once per dish and household.
    // A household with no invitations keeps the unrestricted event default.
    function eventEligibility() {
      const { sessions, locations, sessionFood = [], responses = [], defaults, overrides, guests } = getStore();
      const blocked = new Set(sessionFood.filter(row => !row.enabled)
        .map(row => row.household_id + ":" + row.session_id));
      const venues = new Set(locations.filter(v => !v.archived_at).map(v => v.id));
      const assigned = new Set(defaults.map(d => d.household_id));
      const exceptions = new Set(overrides.map(o => o.guest_id));
      for (const guest of guests)
        if (!guest.archived_at && exceptions.has(guest.id)) assigned.add(guest.household_id);
      const shared = new Map();
      for (const session of sessions.filter(s => s.is_active)) {
        if (session.food_mode && session.food_mode !== "event") continue;
        const declined = new Set(responses.filter(r => session.requires_rsvp &&
          r.session_id === session.id && r.rsvp_status === "declined").map(r => r.guest_id));
        for (const id of invitedHouseholds(session.id, declined)) {
          if (blocked.has(id + ":" + session.id)) continue;
          if (!shared.has(id)) shared.set(id, []);
          shared.get(id).push(session);
        }
      }
      return (household, item) => {
        const invited = shared.get(household.id);
        if (!invited) return !assigned.has(household.id) && item.venue_ids == null && item.shared_session_ids == null;
        return invited.some(session =>
          (item.shared_session_ids == null || item.shared_session_ids.includes(session.id)) &&
          (item.venue_ids == null || (venues.has(session.location_id) && item.venue_ids.includes(session.location_id))));
      };
    }

    function switchPane(sessionId, pane) {
      if (pending) {
        picker.value = selected;
        show(T("Save or cancel your food changes first."));
        pending.form.querySelector("button:not(:disabled)")?.focus();
        return false;
      }
      selected = sessionId;
      view = pane;
      render();
      return true;
    }
    picker.addEventListener("change", () => switchPane(picker.value, view));
    function openMenu(sessionId, pane = "items") {
      if (!can("food")) return;
      activateFood();
      const session = separate().find(s => s.id === sessionId);
      $("foodCategoriesTab").click();
      if (!switchPane(session?.id || "", pane)) return;
      if (!session && pane === "households" && foodAccess.canView()) {
        foodAccess.open($("adminFoodAccess"));
        return;
      }
      (session ? host.querySelector(".active") : $("foodSearchToggle") || $("foodSearch")).focus();
    }

    function render() {
      const sessions = can("food") ? separate() : [];
      const session = sessions.find(s => s.id === selected);
      if (pending && pending.owner === getActor() && session && can("food", "edit")) return;
      pending = null;
      if (!session) selected = "";
      $("foodAssignmentPicker").hidden = !sessions.length;
      picker.disabled = false;
      picker.setAttribute("aria-label", T("Food assignments"));
      picker.replaceChildren(dom("option", { value: "" }, T("Event menu")));
      for (const s of sessions) picker.append(dom("option", { value: s.id }, s.name));
      picker.value = selected;
      $("foodEventMenu").hidden = !!session;
      host.replaceChildren();
      host.hidden = !session;
      if (!session) return;

      const store = getStore();
      const location = store.locations.find(v => v.id === session.location_id);
      const zone = location?.timezone || store.settings.timezone;
      const source = session.food_deadline_mode === "none" ? null
        : session.food_deadline_mode === "custom" ? session : store.settings;
      const deadline = source?.food_deadline
        ? [T("Food deadline"), window.RSVP_ADMIN_PREFERENCES.formatDate(source.food_deadline, undefined, zone),
          zone, T(source.food_auto_close ? "Automatic closing" : "Reminder only")].filter(Boolean).join(" · ")
        : T("No deadline");

      const nav = dom("nav", { class: "translation-tabs section-tabs" });
      nav.setAttribute("role", "tablist");
      nav.setAttribute("aria-label", T("Food assignments"));
      for (const [key, label] of [["items", "Menu items"], ["households", "Households"]]) {
        const tab = dom("button", { type: "button", id: "sessionFoodTab-" + key }, T(label));
        tab.classList.toggle("active", view === key);
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(view === key));
        tab.setAttribute("aria-controls", "sessionFoodPanel");
        tab.addEventListener("click", () => {
          if (key !== view && switchPane(selected, key)) $(tab.id).focus({ preventScroll: true });
        });
        nav.append(tab);
      }
      const panel = dom("section", { id: "sessionFoodPanel", class: "panel section-pane" });
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", "sessionFoodTab-" + view);
      panel.append(dom("h2", {}, session.name),
        dom("p", { class: "micro" }, [location?.name, deadline].filter(Boolean).join(" · ")));
      host.append(nav, panel);
      const answers = new Map((store.sessionFood || []).filter(r => r.session_id === selected)
        .map(r => [r.household_id, r]));
      const totals = new Map();
      for (const { claims } of answers.values()) {
        for (const [id, value] of Object.entries(claims))
          totals.set(id, (totals.get(id) || 0) + value.quantity);
      }
      // A grouped commitment always consumes one of every member. Keep the
      // group together in both the dish picker and the household editor.
      const grouped = new Map(), menu = session.food_quantities || {};
      for (const item of ordered(store.food, "name_en")) {
        const id = item.food_group_id || item.id;
        if (!grouped.has(id)) grouped.set(id, []);
        grouped.get(id).push(item);
      }
      const bundles = [];
      for (const [id, items] of grouped) {
        const group = store.foodGroups.find(g => g.id === items[0].food_group_id);
        const active = items.every(item => item.active && !item.archived_at &&
          (item.venue_ids == null || item.venue_ids.includes(session.location_id)));
        const included = items.some(item => menu[item.id] > 0);
        if (!included && (!active || view === "households")) continue;
        bundles.push({ id, items, active, included,
          name: group?.translations?.[window.RSVP_I18N.language] || group?.name || foodItemName(items[0]) });
      }
      if (view === "items") renderItems(panel, session, bundles, totals);
      else renderHouseholds(panel, session, bundles, totals, answers);
    }

    // Keep the expected snapshot captured with the draft. A refresh in
    // another section must neither erase it nor silently rebase it.
    function actions(form, read, request, confirmRemoval, focusId) {
      const owner = getActor(), sessionId = selected;
      form.dataset.formKey = "session-food:" + sessionId + ":" + (form.dataset.foodHousehold || "menu");
      const footer = dom("div", { class: "form-actions" });
      const status = dom("p", { class: "form-feedback status hidden" });
      status.setAttribute("role", "status");
      const save = button("Save", "submit"), cancel = button("Cancel");
      footer.append(cancel, save);
      form.append(status, footer);
      const initial = JSON.stringify(read());
      function update() {
        if (pending?.busy) return;
        const value = read();
        const dirty = initial !== JSON.stringify(value);
        form.dataset.dirty = String(dirty);
        R.showStatus(status, "");
        delete status.dataset.state;
        if (!dirty) queueMicrotask(() => {
          if (form.dataset.dirty === "false") window.RSVP_I18N.markClean(form);
        });
        if (!pending && dirty) {
          pending = { form, owner };
          picker.disabled = true;
          for (const control of host.querySelectorAll("button:enabled, input:enabled")) {
            if (form.contains(control)) continue;
            control.disabled = true;
            control.dataset.foodPaused = "true";
          }
        } else if (!dirty && pending?.form === form) {
          pending = null;
          picker.disabled = false;
          for (const control of host.querySelectorAll("[data-food-paused]")) {
            control.disabled = false;
            delete control.dataset.foodPaused;
          }
        }
        const empty = view === "items" && !Object.keys(value).length;
        if (dirty && empty) R.showStatus(status, T("Choose at least one dish."), "error");
        save.disabled = !dirty || empty || !!form.querySelector(":invalid");
        cancel.disabled = !dirty && view === "items";
      }
      function refocus() {
        ($(focusId) || host.querySelector(".active"))?.focus({ preventScroll: true });
      }
      cancel.addEventListener("click", () => {
        if (pending?.busy) return;
        pending = null;
        render();
        refocus();
      });
      form.addEventListener("input", update);
      form.addEventListener("change", update);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        const allowed = () => owner && getActor() === owner && can("food", "edit") &&
          form.isConnected && pending?.form === form && current()?.id === sessionId;
        if (!allowed() || pending.busy || save.disabled) return;
        const value = read();
        pending.busy = true;
        const enabled = [...form.querySelectorAll("button:enabled,input:enabled")];
        form.setAttribute("aria-busy", "true");
        try {
          const prompt = confirmRemoval?.(value);
          if (prompt && !await window.RSVP_INLINE.confirm(prompt, { trigger: save, action: "Remove assignment" })) return;
          if (!allowed()) return;
          enabled.forEach(control => control.disabled = true);
          await request(value);
          if (!allowed()) return;
          pending = null;
          window.RSVP_I18N.markClean(form);
          const refreshed = await reload({ showFeedback: false });
          if (getActor() !== owner) return;
          if (refreshed) {
            show(T("interface.messages.changes_saved"), "success");
            refocus();
          } else {
            form.removeAttribute("aria-busy");
            render();
            show(T("Changes saved. Refresh to see updated data."), "info");
          }
        } catch (error) {
          if (allowed()) {
            status.dataset.state = "error";
            R.showStatus(status, R.safeError(error), "error");
          }
        } finally {
          if (allowed()) {
            pending.busy = false;
            form.removeAttribute("aria-busy");
            enabled.forEach(control => control.disabled = false);
          }
        }
      });
      update();
    }

    function amount(item, initial, min, max) {
      const input = dom("input", { type: "number", min, max, value: initial });
      input.required = true;
      input.setAttribute("aria-label", T("Quantity for {item}", { item: foodItemName(item) }));
      input.dataset.dish = item.id;
      return input;
    }
    function renderItems(panel, session, bundles, totals) {
      const menu = session.food_quantities || {};
      const form = dom("form", { class: "session-menu-form" }), controls = [];
      const editable = can("food", "edit");
      const heading = dom("div", { class: "session-dish-line micro" });
      for (const key of ["Include dish", "Needed", "Assigned"]) heading.append(dom("strong", {}, T(key)));
      panel.append(dom("p", { class: "muted" }, T(bundles.length
        ? "Choose dishes for this session. Add new dishes in the event menu."
        : "No dishes are available at this venue.")), form);
      if (bundles.length) form.append(heading);
      for (const { id, name, active, included, items } of bundles) {
        const check = dom("input", { type: "checkbox" });
        check.checked = included;
        check.disabled = !editable || items.some(item => totals.has(item.id));
        check.dataset.includeDish = id;
        const label = dom("label", { class: "checkbox-label" });
        label.append(check, dom("strong", {}, name));
        if (items.length > 1) {
          label.classList.add("session-dish-bundle");
          form.append(label);
        }
        for (const item of items) {
          const filled = totals.get(item.id) || 0;
          const row = dom("div", { class: "session-dish-line" });
          const description = dom("div");
          description.append(items.length === 1 ? label : dom("strong", {}, foodItemName(item)));
          description.append(dom("div", { class: "micro" }, [
            item.category, foodTypeLabel(item.quantity_type, menu[item.id] || item.quantity_needed),
            active ? "" : T("Hidden from guests"),
          ].filter(Boolean).join(" · ")));
          const input = amount(item, menu[item.id] || Math.min(9999, item.quantity_needed || 1),
            Math.max(1, filled), 9999);
          const claimed = dom("span", {}, String(filled));
          function toggle() {
            input.disabled = !editable || !check.checked || !active;
            claimed.textContent = check.checked ? String(filled) : "—";
          }
          check.addEventListener("input", toggle);
          toggle();
          controls.push({ check, input, id: item.id });
          row.append(description, input, claimed);
          form.append(row);
        }
      }
      if (!editable || !bundles.length) return;
      const read = () => Object.fromEntries(controls.filter(c => c.check.checked)
        .map(c => [c.id, c.input.valueAsNumber]));
      actions(form, read, value => managementRpc("admin_save_session_food", {
        p_session_id: session.id, p_quantities: value, p_expected: menu,
      }));
    }

    function renderHouseholds(panel, session, bundles, totals, answers) {
      const invited = session.is_active ? invitedHouseholds(session.id) : new Set();
      const store = getStore(), menu = session.food_quantities || {};
      const names = new Map(store.food.map(item => [item.id, foodItemName(item)]));
      const rows = ordered(store.households, "household_name")
        .filter(h => !h.archived_at && (invited.has(h.id) || Object.keys(answers.get(h.id)?.claims || {}).length));
      panel.append(dom("p", { class: "muted" }, T(rows.length
        ? "Only this session’s assignments and food access are shown."
        : "food.messages.food_access_no_session_households")));
      for (const household of rows) {
        const name = R.householdName(household) || T("interface.messages.unnamed_household");
        const saved = answers.get(household.id) || null;
        const claims = saved?.claims || {};
        const assigned = Object.entries(claims);
        const allowed = household.food && saved?.enabled !== false;
        const editable = can("food", "edit") && allowed;
        const included = invited.has(household.id);
        const form = dom("form", { class: "session-food-household" });
        form.dataset.foodHousehold = household.id;
        form.setAttribute("aria-label", name);
        const heading = dom("div", { class: "session-food-heading" });
        const identity = dom("div");
        identity.append(dom("strong", {}, name), dom("div", { class: "micro" }, [
          T(saved?.confirmed_at ? "Food confirmed" : assigned.length ? "Assigned" : included ? "Invited" : "Not invited"),
          !allowed || !included || saved?.interest == null ? "" : T("Food interest") + " · " + T(saved.interest ? "Yes" : "No"),
        ].filter(Boolean).join(" · ")));
        heading.append(identity, dom("span", { class: "tag" },
          T(allowed ? "food.messages.food_access_allowed" : "food.messages.food_access_blocked")));
        if (included && foodAccess.canView() && can("invites")) {
          const manage = button("food.messages.manage_food_access");
          manage.setAttribute("aria-haspopup", "dialog");
          manage.addEventListener("click", () => {
            if (pending) return show(T("Save or cancel your food changes first."));
            foodAccess.open(manage, undefined, new Set([household.id]));
          });
          heading.append(manage);
        }
        panel.append(form);
        form.append(heading);
        if (assigned.length)
          form.append(dom("div", { class: "muted" },
            assigned.map(([id, c]) => c.quantity + " × " + names.get(id)).join(" · ")));
        if (!editable) continue;
        const edit = button(assigned.length ? "Edit assignment" : "Assign food");
        edit.id = "sessionFoodEdit-" + household.id;
        edit.hidden = !bundles.length;
        form.append(edit);
        function expand() {
          if (edit.disabled || form.querySelector(".session-food-choices")) return;
          const choices = dom("div", { class: "session-food-choices" });
          edit.hidden = true;
          const controls = [];
          for (const { items, name: title, active } of bundles) {
            const first = items[0], group = !!first.food_group_id;
            const available = Math.min(...items.map(item =>
              menu[item.id] - (totals.get(item.id) || 0) + (claims[item.id]?.quantity || 0)));
            const old = claims[first.id]?.quantity || 0;
            const max = active && included ? Math.min(1000, available) : old;
            const choice = dom("label");
            const info = dom("span");
            info.append(dom("strong", {}, title),
              dom("span", { class: "micro" }, group ? items.map(foodItemName).join(" · ")
                : foodTypeLabel(first.quantity_type, available)),
              dom("span", { class: "micro" }, T("Available") + " · " + max));
            const input = group ? dom("input", { type: "checkbox" }) : amount(first, old, 0, max);
            if (group) {
              input.checked = !!old;
              input.setAttribute("aria-label", title);
            }
            input.disabled = !max;
            controls.push({ input, group, items });
            choice.append(info, input);
            choices.append(choice);
          }
          form.append(choices);
          function read() {
            const values = {};
            for (const { input, group, items } of controls) {
              const quantity = group ? Number(input.checked) : input.valueAsNumber;
              if (quantity !== 0)
                for (const item of items)
                  values[item.id] = { quantity, notes: claims[item.id]?.notes ?? null };
            }
            return { claims: values };
          }
          actions(form, read, value => managementRpc("admin_set_session_food", {
            p_session_id: session.id,
            p_household_id: household.id,
            p_enabled: true,
            p_claims: value.claims,
            p_expected: saved,
          }), value => saved?.confirmed_at && assigned.length && !Object.keys(value.claims).length
            ? T("Remove all confirmed food assignments for {household} in this session?", { household: name })
            : "", edit.id);
        }
        edit.addEventListener("click", () => {
          expand();
          form.querySelector(".session-food-choices input:enabled")?.focus();
        });
      }
    }
    return { render, openMenu, eventEligibility };
  }
  window.RSVP_ADMIN_SESSION_FOOD = { create };
})();
