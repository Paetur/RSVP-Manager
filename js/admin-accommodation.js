// One answer per household and venue. Guest replies and organizer follow-up are separate.
(function () {
  "use strict";
  const stages = { requested: "Requested", contacted: "Contacted", arranged: "Arranged" };
  const requestStage = answer => answer.eligible && ["yes", "maybe"].includes(answer.interest)
    ? answer.status || "requested" : null;
  const outstanding = answer => ["requested", "contacted"].includes(requestStage(answer));
  function create({ R, T, can, getStore, getActor, ordered, planningConfiguration, groupLabel,
    managementRpc, reload, show, onSaved, venueName }) {
    const $ = R.byId, dom = R.dom;
    const requestsTab = $("accommodationTabRequests"), manageTab = $("accommodationTabManage");
    const panel = $("accommodationRequestsPanel"), managePanel = $("accommodationManagePanel");
    const permitted = () => can("households") && can("invites") && !!getStore().settings?.accommodation_enabled;
    const canView = () => permitted() && can("venues");
    const canEdit = () => canView() && can("households", "edit") && can("invites", "edit");
    const interest = { yes: "Yes", maybe: "Not sure yet", no: "No" };
    let filter = "outstanding", venue = "", query = "";
    let embedded, popup;
    const date = day => day && window.RSVP_ADMIN_PREFERENCES.formatDate(day, null, "UTC");
    function description(answer) {
      return [venueName(answer), T(interest[answer.interest]),
        answer.status && T(stages[answer.status]), !answer.eligible && T("Inactive")].filter(Boolean).join(" · ");
    }
    function summary(h) {
      if (!permitted()) return "";
      return (getStore().accommodation || []).filter(a => a.household_id === h.id).map(description).join("\n");
    }
    const places = venueId => ordered(getStore().locations.filter(v => !v.archived_at &&
      v.accommodation_enabled && (!venueId || venueId === v.id)), "name");
    const declines = () => new Set(getStore().responses.filter(r => r.rsvp_status === "declined")
      .map(r => r.guest_id + ":" + r.session_id));

    // An unanswered invitation still counts. Several sessions at one location
    // share a single choice, even when only one guest is invited to one session.
    function eligibility(sessions, declined, noGuests = false) {
      const venues = new Map();
      for (const { session, invitedIds, assigned } of sessions) {
        const id = session.location_id;
        if (!session.is_active || !id || venues.get(id) === true) continue;
        if (noGuests) {
          if (assigned()) venues.set(id, true);
          continue;
        }
        const ids = invitedIds();
        if (ids.length) venues.set(id, ids.some(g => !declined.has(g + ":" + session.id)));
      }
      return venues;
    }
    const unavailable = (venues, id) => venues.has(id) ? "Declined" : "Not invited";
    const enabledAt = (h, id) => !!h.accommodation_venues?.includes(id);

    function householdInfo(host, h, sessions) {
      if (!canView()) return;
      const store = getStore();
      const venues = places();
      const answers = (store.accommodation || []).filter(a => a.household_id === h.id);
      if (!answers.length && !venues.length) return;
      const group = dom("fieldset", { class: "food-venue-options household-stays span-2" });
      group.append(dom("legend", {}, T("Accommodation access")));
      const declined = declines();
      const rows = venues.map(({ id, name }) => {
        const expected = enabledAt(h, id);
        let selected = expected;
        const input = dom("input", { type: "checkbox", value: id });
        input.setAttribute("aria-label", T("Accommodation access") + " · " + name);
        const label = dom("label", { class: "checkbox-label" });
        const text = dom("span", {}, name), detail = dom("small", { class: "micro" });
        text.append(detail);
        label.append(input, text);
        group.append(label);
        input.addEventListener("change", () => { if (!input.disabled) selected = input.checked; });
        return {
          refresh(available) {
            input.disabled = !canEdit() || !available.get(id);
            input.checked = !!available.get(id) && selected;
            detail.textContent = available.get(id) ? "" : T(unavailable(available, id));
            detail.hidden = !detail.textContent;
          },
          read: () => !input.disabled && selected !== expected ? [{ venue_id: id, expected, enabled: selected }] : [],
        };
      });
      // Removing access makes an existing answer inactive, not lost.
      if (answers.length) group.append(dom("div", { class: "stay-venues micro" }, answers.map(description).join("\n")));
      function refresh() {
        const available = eligibility(sessions, declined, !h.id);
        for (const row of rows) row.refresh(available);
      }
      host.append(group);
      host.addEventListener("change", refresh);
      refresh();
      return () => canEdit() ? rows.flatMap(row => row.read()) : [];
    }

    // Project the full tree before filtering, just as in Food access. This keeps
    // a child in household order even when its parent is outside the selection.
    function roster(ids, locations) {
      const store = getStore();
      const declined = declines(), guests = new Map();
      for (const g of store.guests) {
        if (g.archived_at) continue;
        if (!guests.has(g.household_id)) guests.set(g.household_id, []);
        guests.get(g.household_id).push(g.id);
      }
      const defaults = new Map(store.defaults.map(d => [d.household_id + ":" + d.session_id, d.is_invited]));
      const overrides = new Map(store.overrides.map(o => [o.guest_id + ":" + o.session_id, o.is_invited]));
      const answers = new Map((store.accommodation || []).map(a => [a.household_id + ":" + a.venue_id, a]));
      const groups = new Map(planningConfiguration().groups.map(g => [g.id, []]));
      groups.set("", []);
      for (const h of store.households)
        if (!h.archived_at) (groups.get(h.planning_group_id) || groups.get("")).push(h);
      const rows = [];
      for (const [group, families] of groups) {
        for (const relation of R.relationGroupOrder(group, families, store.relationGroups)) {
          const members = families.filter(h => (h.relation_group_id || "") === relation);
          for (const h of R.householdTreeOrder(members, ordered)) {
            if (!guests.has(h.id) || (ids && !ids.has(h.id))) continue;
            const invitations = store.sessions.map(session => ({
              session, invitedIds: () => guests.get(h.id).filter(g =>
                overrides.get(g + ":" + session.id) ?? defaults.get(h.id + ":" + session.id)),
            }));
            const eligible = eligibility(invitations, declined);
            const choices = locations.map(({ id, name }) => ({
              id, name, reason: eligible.get(id) ? null : unavailable(eligible, id),
              allowed: enabledAt(h, id), answer: answers.get(h.id + ":" + id),
            }));
            rows.push({ id: h.id, name: R.householdName(h) || T("interface.messages.unnamed_household"),
              group, choices, allowed: choices.some(c => !c.reason && c.allowed) });
          }
        }
      }
      return rows;
    }

    function accessEditor(host, { ids, venueId, title, dialog } = {}) {
      const actor = getActor(), drafts = new Map();
      const current = () => actor && actor === getActor() && canView() && (!dialog || dialog.open);
      const key = dialog ? "stayPopup" : "stayAccess";
      const form = dom("form", { class: "stay-access" });
      const heading = dom("div", { class: "stay-access-head" });
      const intro = dom("div");
      intro.append(dom("h2", {}, T("Accommodation access")), dom("p", { class: "muted small" },
        title || T("Choose which households can request help at each venue.")));
      const search = dom("input", { id: key + "Search", type: "search", placeholder: T("Search households") });
      search.setAttribute("aria-label", T("Search households"));
      heading.append(intro, search);
      const filters = dom("div", { class: "stay-access-filters" });
      const buttons = dom("div"), group = dom("select", { id: key + "Group" });
      buttons.setAttribute("role", "group");
      buttons.setAttribute("aria-label", T("Accommodation access"));
      group.setAttribute("aria-label", T("Group"));
      filters.append(buttons, group);
      const grid = dom("div", { class: "stay-grid" });
      const feedback = dom("p", { class: "status hidden" });
      feedback.setAttribute("role", "alert");
      feedback.tabIndex = -1;
      const footer = dom("div", { class: "form-actions stay-access-footer" });
      const count = dom("span", { class: "micro" });
      count.setAttribute("aria-live", "polite");
      const cancel = dom("button", { id: key + "Cancel", type: "button", class: "btn secondary" });
      const save = dom("button", { id: key + "Save", type: "submit", class: "btn" }, T("Save"));
      footer.append(count, cancel, save);
      form.append(heading, filters, grid, feedback, footer);
      host.replaceChildren(form);
      const categories = [["all", "All"], ["allowed", "Allowed"], ["blocked", "Blocked"]];
      let selected = "all", busy = false, stale = false, entries, locations;
      for (const [value] of categories) {
        const button = dom("button", { type: "button", class: "btn secondary" });
        button.dataset.stayFilter = value;
        button.addEventListener("click", () => { selected = value; draw(); });
        buttons.append(button);
      }
      const groupName = id => id ? groupLabel(id) : T("Ungrouped");
      function refresh() {
        if (!canEdit()) drafts.clear();
        locations = places(venueId);
        entries = roster(ids, locations);
        const groupIds = new Set(entries.map(entry => entry.group));
        const previous = group.value;
        group.replaceChildren(dom("option", { value: "*" }, T("All groups")));
        for (const id of groupIds) group.append(dom("option", { value: id }, groupName(id)));
        if (groupIds.has(previous)) group.value = previous;
        group.hidden = groupIds.size < 2;
        search.hidden = filters.hidden = !locations.length;
        // Never silently rebase a pending grant on changed invitations or access.
        const byId = new Map(entries.map(e => [e.id, e]));
        stale = Array.from(drafts).some(([id, changes]) => [...changes.values()].some(change =>
          !byId.get(id)?.choices.some(c => !c.reason && c.id === change.venue_id && c.allowed === change.expected)));
        if (stale) R.showStatus(feedback, T("This record changed since you opened it. Your edits are still here."), "error");
        else if (!drafts.size) R.showStatus(feedback, "");
        draw();
      }
      function update() {
        form.dataset.dirty = String(!!drafts.size);
        form.setAttribute("aria-busy", String(busy));
        count.textContent = drafts.size ? T("Unsaved") + " · " + drafts.size
          : T("Allowed") + " · " + entries.filter(e => e.allowed).length;
        search.disabled = group.disabled = busy;
        for (const button of buttons.children) button.disabled = busy;
        cancel.textContent = T(dialog && !drafts.size ? "Close" : "Cancel");
        cancel.disabled = busy || (!dialog && !drafts.size);
        save.hidden = !canEdit();
        save.disabled = busy || stale || !canEdit() || !drafts.size;
        footer.hidden = !dialog && !canEdit();
      }
      function draw() {
        const term = search.value.trim().toLocaleLowerCase();
        const matches = entries.filter(e => (group.value === "*" || e.group === group.value)
          && e.name.toLocaleLowerCase().includes(term));
        const allowed = matches.filter(e => e.allowed).length;
        const counts = { all: matches.length, allowed, blocked: matches.length - allowed };
        categories.forEach(([value, label], index) => {
          const button = buttons.children[index];
          button.setAttribute("aria-pressed", String(selected === value));
          button.textContent = T(label) + " " + counts[value];
        });
        const visible = matches.filter(e => selected === "all" || e.allowed === (selected === "allowed"));
        grid.replaceChildren();
        if (!locations.length || !visible.length) {
          grid.append(dom("p", { class: "muted" }, T(locations.length
            ? "No matching households." : "Choose a venue and enable accommodation assistance there.")));
          update();
          return;
        }
        const editable = !busy && !stale && canEdit();
        const bulk = dom("div", { class: "stay-access-row stay-all" });
        const label = dom("strong", {}, T("Select all"));
        label.append(dom("small", { class: "micro" }, T("Shown") + " · " + visible.length));
        grid.style.setProperty("--stay-columns", String(locations.length));
        grid.classList.toggle("stay-many", locations.length > 2);
        bulk.append(label);
        grid.append(bulk);
        const controls = new Map(locations.map(v => [v.id, []]));
        const syncBulk = [];
        function sync() {
          for (const refresh of syncBulk) refresh();
          update();
        }
        function cell(entry, choice, row) {
          const text = dom("span");
          const label = dom("label", { class: "stay-access-choice" });
          const venue = dom("small", { class: "micro stay-choice-name" }, choice.name);
          const value = dom("span");
          text.append(venue, value);
          if (choice.reason) {
            value.textContent = T(choice.reason);
            label.classList.add("muted");
            label.append(dom("span", { class: "stay-skip" }, "–"), text);
            return label;
          }
          const input = dom("input", { type: "checkbox", disabled: !editable });
          input.dataset.stayVenue = choice.id;
          input.setAttribute("aria-label", [T("Accommodation access"), entry.name, choice.name].join(" · "));
          label.append(input, text);
          function display(checked) {
            input.checked = checked;
            const answer = choice.answer;
            value.textContent = T(!checked ? "No access" : !answer ? "Allowed"
              : answer.interest === "maybe" && answer.status === "requested" ? "Not sure yet"
              : stages[answer.status] || interest[answer.interest]);
            row.classList.toggle("stay-changed", drafts.has(entry.id));
          }
          function set(checked) {
            if (busy || input.disabled || !current() || !canEdit()) return;
            const changes = drafts.get(entry.id) || new Map();
            if (checked === choice.allowed) changes.delete(choice.id);
            else changes.set(choice.id, { venue_id: choice.id, enabled: checked, expected: choice.allowed });
            if (changes.size) drafts.set(entry.id, changes);
            else drafts.delete(entry.id);
            display(checked);
          }
          display(drafts.get(entry.id)?.get(choice.id)?.enabled ?? choice.allowed);
          input.addEventListener("change", () => { set(input.checked); sync(); });
          controls.get(choice.id).push({ input, set });
          return label;
        }
        let previousGroup;
        for (const entry of visible) {
          if (entry.group !== previousGroup) {
            grid.append(dom("h3", {}, groupName(entry.group)));
            previousGroup = entry.group;
          }
          const row = dom("div", { class: "stay-access-row" });
          row.dataset.stayHousehold = entry.id;
          row.append(dom("strong", {}, entry.name));
          for (const choice of entry.choices) row.append(cell(entry, choice, row));
          grid.append(row);
        }
        for (const { id, name } of locations) {
          const label = dom("label", { class: "stay-access-choice" });
          const targets = controls.get(id);
          const all = dom("input", { type: "checkbox", disabled: !editable || !targets.length });
          all.dataset.stayAll = id;
          all.setAttribute("aria-label", T("Select all") + " · " + name);
          const text = dom("span", {}, name), total = dom("small", { class: "micro" });
          text.append(total);
          label.append(all, text);
          bulk.append(label);
          all.addEventListener("change", () => {
            for (const target of targets) target.set(all.checked);
            sync();
          });
          syncBulk.push(() => {
            const selected = targets.filter(t => t.input.checked).length;
            all.checked = !!targets.length && selected === targets.length;
            all.indeterminate = selected > 0 && selected < targets.length;
            total.textContent = T("{selected} of {total} eligible", { selected, total: targets.length });
          });
        }
        sync();
      }
      search.addEventListener("input", draw);
      group.addEventListener("change", draw);
      cancel.addEventListener("click", async () => {
        if (busy || !current()) return;
        if (drafts.size && !await window.RSVP_INLINE.confirm(T("Discard unsaved changes?"),
          { trigger: cancel, action: "Discard changes" })) return;
        if (dialog) dialog.close();
        else {
          drafts.clear();
          refresh();
          search.focus({ preventScroll: true });
        }
      });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (busy || stale || !drafts.size || !current() || !canEdit()) return;
        const changes = Array.from(drafts, ([household_id, rows]) => ({ household_id, venues: [...rows.values()] }));
        busy = true;
        R.showStatus(feedback, "");
        draw();
        try {
          await managementRpc("admin_save_accommodation_access", { p_changes: changes });
        } catch (error) {
          busy = false;
          if (!current() || !canEdit()) return;
          draw();
          R.showStatus(feedback, T(R.safeError(error)), "error");
          feedback.focus();
          return;
        }
        if (!current()) return;
        drafts.clear();
        // Reflect the acknowledged change even if a subsequent refresh fails.
        const households = new Map(getStore().households.map(h => [h.id, h]));
        for (const change of changes) {
          const h = households.get(change.household_id);
          if (!h) continue;
          const venues = new Set(h.accommodation_venues);
          for (const v of change.venues) {
            if (v.enabled) venues.add(v.venue_id);
            else venues.delete(v.venue_id);
          }
          h.accommodation_venues = [...venues];
        }
        const refreshed = await reload({ showFeedback: false });
        busy = false;
        if (!current()) return;
        if (dialog) dialog.close();
        else {
          refresh();
          search.focus({ preventScroll: true });
        }
        show(T(refreshed ? "interface.messages.changes_saved" : "Changes saved. Refresh to see updated data."),
          refreshed ? "success" : "info");
      });
      refresh();
      return { refresh, current, dirty: () => !!drafts.size, dialog };
    }
    function openManage({ ids, venueId, title, trigger } = {}) {
      if (!canView() || !getActor()) return false;
      if (popup?.current()) {
        popup.dialog.querySelector("input")?.focus();
        return false;
      }
      const dialog = window.RSVP_POPUPS.create("accommodation-access", { class: "stay-dialog" }, trigger);
      dialog.dataset.requiresHouseholdsView = "true";
      dialog.setAttribute("aria-label", T("Accommodation access"));
      const editor = accessEditor(dialog, { ids, venueId, title, dialog });
      popup = editor;
      dialog.addEventListener("close", () => {
        if (popup === editor) popup = null;
      }, { once: true });
      dialog.openInline();
      dialog.querySelector("input:not([hidden]),button:not([disabled])")?.focus();
      return true;
    }
    function card(answer, name) {
      const row = dom("article", { class: "stay-row" });
      row.dataset.stayHousehold = answer.household_id;
      row.dataset.stayVenue = answer.venue_id;
      const body = dom("div", { class: "stay-body" });
      body.append(dom("strong", {}, name), dom("span", {}, [venueName(answer), T(interest[answer.interest]),
        !answer.eligible && T("Inactive")].filter(Boolean).join(" · ")));
      const dates = [
        answer.people && T("Number of people") + " · " + answer.people,
        answer.arrival && T("Arrival") + " · " + date(answer.arrival),
        answer.departure && T("Departure") + " · " + date(answer.departure),
      ].filter(Boolean);
      if (dates.length) body.append(dom("small", { class: "muted" }, dates.join("  /  ")));
      if (answer.notes) body.append(dom("p", {}, answer.notes));
      row.append(body);
      const actions = dom("div", { class: "stay-response-actions" });
      row.append(actions);
      if (places(answer.venue_id).length) {
        const access = dom("button", { type: "button", class: "btn secondary" }, T("Manage access"));
        access.setAttribute("aria-haspopup", "dialog");
        access.addEventListener("click", () => openManage({ ids: new Set([answer.household_id]),
          venueId: answer.venue_id, title: name, trigger: access }));
        actions.append(access);
      }
      if (!answer.status) return row;
      if (!canEdit() || !answer.eligible) {
        actions.prepend(dom("span", { class: "tag" }, T(stages[answer.status])));
        return row;
      }
      const controls = dom("div", { class: "stay-actions" });
      const select = dom("select");
      select.setAttribute("aria-label", [T("Status"), name, venueName(answer)].join(" · "));
      for (const [key, label] of Object.entries(stages)) select.append(dom("option", { value: key }, T(label)));
      select.value = answer.status;
      const save = dom("button", { type: "button", class: "btn secondary", disabled: true }, T("Save"));
      const feedback = dom("p", { class: "form-feedback micro" });
      feedback.dataset.state = "error";
      feedback.setAttribute("role", "alert");
      select.addEventListener("change", () => {
        save.disabled = select.value === answer.status;
        feedback.textContent = "";
      });
      save.addEventListener("click", async () => {
        if (!canEdit() || save.disabled) return;
        save.disabled = select.disabled = true;
        feedback.textContent = "";
        try {
          const saved = await managementRpc("admin_set_accommodation_status", {
            p_household_id: answer.household_id, p_venue_id: answer.venue_id,
            p_expected_revision: answer.revision, p_status: select.value,
          });
          if (!getStore().accommodation?.includes(answer) || !canEdit()) return;
          if (!saved?.revision || saved.status !== select.value) throw Error(T("The server returned an unreadable response."));
          Object.assign(answer, saved);
          onSaved(answer);
          const focus = row.isConnected;
          render();
          if (focus) $("stayFilter")?.focus({ preventScroll: true });
          show(T("interface.messages.changes_saved"), "success");
        } catch (error) {
          feedback.textContent = T(R.safeError(error));
          save.disabled = select.disabled = false;
        }
      });
      controls.append(select, save, feedback);
      actions.prepend(controls);
      return row;
    }
    manageTab.addEventListener("click", () => {
      if (!canView() || !getActor()) return;
      if (!embedded?.current()) embedded = accessEditor(managePanel);
    });
    function clear() {
      embedded = null;
      popup?.dialog.close();
      popup = null;
      panel.replaceChildren();
      managePanel.replaceChildren();
      requestsTab.replaceChildren(T("Requests"));
      filter = "outstanding"; venue = query = "";
    }
    document.addEventListener("rsvp:admin-access-lost", clear);
    function render() {
      if (!canView()) return clear();
      if (popup?.current()) popup.refresh();
      else popup?.dialog.close();
      if (embedded?.current()) embedded.refresh();
      else {
        embedded = null;
        managePanel.replaceChildren();
        if (!managePanel.hidden) embedded = accessEditor(managePanel);
      }
      panel.replaceChildren();
      const store = getStore();
      const answers = store.accommodation || [];
      const count = answers.filter(outstanding).length;
      requestsTab.replaceChildren(T("Requests"), dom("span", { class: "stay-request-count" }, count));
      const households = new Map(store.households.map(h => [h.id, R.householdName(h)]));
      const venues = new Map(store.locations.filter(v => v.accommodation_enabled && !v.archived_at).map(v => [v.id, v.name]));
      answers.forEach(a => venues.set(a.venue_id, venueName(a)));
      if (!venues.has(venue)) venue = "";
      const head = dom("div", { class: "stay-access-head" });
      const manage = dom("button", { type: "button", class: "btn secondary" }, T("Manage access"));
      manage.addEventListener("click", () => {
        manageTab.click();
        manageTab.focus();
      });
      head.append(dom("h2", {}, T("Accommodation follow-up")), manage);
      panel.append(head);
      if (!venues.size) {
        panel.append(dom("p", {}, T("Choose a venue and enable accommodation assistance there.")));
        return;
      }
      const bar = dom("div", { class: "stay-filters" });
      const results = dom("div", { class: "stay-rows" });
      function field(title, input) {
        const label = dom("label", {}, T(title));
        label.append(input);
        bar.append(label);
        return input;
      }
      const place = field("Venue", dom("select", { id: "stayVenue" }));
      place.append(dom("option", { value: "" }, T("All")));
      for (const [id, name] of venues) place.append(dom("option", { value: id }, name));
      place.value = venue;
      const status = field("Status", dom("select", { id: "stayFilter" }));
      for (const [id, text] of Object.entries({ outstanding: "Needs follow-up", ...stages, maybe: "Not sure yet", no: "No", inactive: "Inactive", all: "All" }))
        status.append(dom("option", { value: id }, T(text)));
      status.value = filter;
      const search = field("Household", dom("input", { type: "search", placeholder: T("Search") }));
      search.value = query;
      function list() {
        filter = status.value; venue = place.value; query = search.value;
        results.replaceChildren();
        const matches = answers.filter(answer => {
          if (venue && answer.venue_id !== venue) return false;
          if (!households.get(answer.household_id)?.toLowerCase().includes(query.trim().toLowerCase())) return false;
          if (filter === "all") return true;
          if (filter === "inactive") return !answer.eligible;
          if (filter === "outstanding") return outstanding(answer);
          if (filter in stages) return requestStage(answer) === filter;
          return answer.eligible && filter === answer.interest;
        });
        matches.sort((a, b) => households.get(a.household_id).localeCompare(households.get(b.household_id)));
        for (const answer of matches) results.append(card(answer, households.get(answer.household_id)));
        if (!matches.length) results.append(dom("p", { class: "muted" }, T("No matching requests.")));
      }
      place.addEventListener("change", list);
      status.addEventListener("change", list);
      search.addEventListener("input", list);
      panel.append(bar, results);
      list();
    }
    function reset(householdId, venueId, status = "outstanding") {
      filter = status;
      venue = venueId || "";
      const household = getStore().households.find(h => h.id === householdId);
      query = household ? R.householdName(household) : "";
      requestsTab.click();
      render();
      if (household) {
        const target = [...panel.querySelectorAll(".stay-row")].find(row =>
          row.dataset.stayHousehold === householdId && row.dataset.stayVenue === venueId);
        if (target) {
          target.tabIndex = -1;
          target.focus();
        }
      }
    }
    return { render, summary, householdInfo, reset, openManage, canView,
      isDirty: () => !!(embedded?.dirty() || popup?.dirty()) };
  }
  window.RSVP_ADMIN_ACCOMMODATION = Object.freeze({ create, outstanding, requestStage, stages });
})();
