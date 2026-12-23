// Organizer-only Tasks. Keep the existing "other" section and RPC identities.
(function () {
  "use strict";
  const today = (R, store) => R.zonedInput(Date.now(), store.settings?.timezone || "Atlantic/Faroe").slice(0, 10);
  const late = (row, day) => row.status !== "done" && row.due_date && row.due_date < day;
  const filters = [
    ["overdue", "Overdue", late],
    ["today", "Due today", (row, day) => row.status !== "done" && row.due_date === day],
    ["unassigned", "Unassigned", row => row.status !== "done" && !row.household_id && !row.assigned_to?.trim()],
    ["in_progress", "In progress", row => row.status === "in_progress"],
    ["done", "Done", row => row.status === "done"],
  ];
  // Both the Overview card and the list use the same session scope and predicates.
  function taskRows(store, session) {
    return store.tasks.filter(row => !row.archived_at && (!session || row.session_id === session.id ||
      (!row.session_id && row.venue_id && row.venue_id === session.location_id)));
  }
  function create(ctx) {
    const { R, T, rpc, can } = ctx, $ = R.byId;
    const editable = () => can("other", "edit");
    const otherOpen = new Map(), saving = new Set();
    const categoryName = category => category?.translations?.[window.RSVP_I18N.language] || category?.name;
    const search = $("taskSearch"), order = $("taskOrder");
    const searchControl = window.RSVP_ADMIN_SEARCH.enhance({ R, T, iconAction: ctx.iconAction, ids: [search.id] });
    const statuses = () => [["open", T("Open")], ["assigned", T("Assigned")],
      ["in_progress", T("In progress")], ["done", T("Done")]];
    const priorities = () => [["high", T("High")], ["normal", T("Normal")], ["low", T("Low")]];
    const label = (options, key) => options.find(([id]) => id === key)?.[1] || "";
    const byId = rows => new Map(rows.map(row => [row.id, row]));
    const compare = (a, b) => a.localeCompare(b, window.RSVP_I18N.language, { numeric: true });
    const format = date => date ? window.RSVP_ADMIN_PREFERENCES.formatDate(date, undefined, "UTC", { dateStyle: "medium" }) : T("No due date");
    const groups = [["category", "Category"], ["session", "Session"], ["status", "Status"],
      ["assignee", "Assignee"], ["venue", "Venue"], ["none", "None"]];
    const sorts = [["due", "Due date"], ["priority", "Priority"], ["title", "Task"]];
    let archived = false;
    const device = () => innerWidth <= 620 ? "phone" : innerWidth <= 1000 ? "tablet" : "desktop";
    let active = false, selection, sessionId, owner, options, profile, popup, dirtyForm;
    let activeCategory = null;
    const tabs = ctx.directoryTabs($("taskCategoryTabs"), $("otherRows"), "Categories",
      count => T(count === 1 ? "interface.messages.1_item" : "interface.messages.count_items", { count }),
      id => {
        activeCategory = id;
        renderTasks({ keepTabs: true });
      });
    function clearFilters() {
      sessionId = selection = null;
    }
    function loadView() {
      if (owner === ctx.getActor() && options) return;
      owner = ctx.getActor();
      activeCategory = null;
      otherOpen.clear();
      order.setAttribute("aria-pressed", "false");
      search.value = "";
      clearFilters();
      archived = false;
      options = {};
      try { options = JSON.parse(localStorage.getItem("rsvp-task-view:" + owner)) || {}; } catch {}
      if (!label(groups, options.group)) options.group = "category";
      if (!label(sorts, options.sort)) options.sort = "due";
      profile = device();
      options.density = (options.density || options[profile]) === "compact" ? "compact" : "details";
    }
    function change(key, value) {
      options[key] = value;
      try { localStorage.setItem("rsvp-task-view:" + owner, JSON.stringify(options)); } catch {}
      renderTasks();
    }
    const menu = (name, heading, entries, key) => {
      const control = window.RSVP_PHOTO_ALBUM.createGroupMenu({
        R, T, name, className: "invite-order-menu", heading, options: entries,
        closeOnChange: true, selectionLabel: text => text, onChange: value => change(key, value),
      });
      control.node.setAttribute("name", "taskOrder");
      $("taskMenus").append(control.node);
      return control;
    };
    const groupMenu = menu("taskGroup", () => T("Group by"), groups, "group");
    const sortMenu = menu("taskSort", () => T("Sort by"), sorts, "sort");
    const viewMenu = menu("taskDensity", () => T("View by"), [["details", "Details"], ["compact", "Compact"]], "density");
    const recordTabs = [$("taskActiveTab"), $("taskArchiveTab")];
    for (const tab of recordTabs) {
      tab.onclick = () => {
        if (archived === (tab === recordTabs[1])) return;
        archived = !archived;
        activeCategory = null;
        clearFilters();
        if (search.value) searchControl.close(search.id);
        renderTasks();
      };
      tab.onkeydown = event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? recordTabs[0] : event.key === "End" ? recordTabs[1] : recordTabs[Number(!archived)];
        next.focus();
        next.click();
      };
    }
    let currentDevice = device();
    window.addEventListener("resize", () => {
      if (currentDevice === device()) return;
      currentDevice = profile = device();
      if (active) renderDensity();
    });

    function links(store) {
      const households = byId(can("households") ? store.households : []);
      const locations = byId(can("venues") ? store.locations : []);
      const sessions = byId(can("venues") ? store.sessions : []);
      const categories = byId(store.otherCategories);
      function describe(row) {
        const session = sessions.get(row.session_id);
        const venueId = row.session_id ? session?.location_id : row.venue_id;
        const household = households.get(row.household_id);
        return {
          category: categoryName(categories.get(row.category_id)),
          assignee: row.household_id ? (household ? R.householdName(household) : T("Household")) : row.assigned_to || T("Unassigned"),
          venueId, venue: venueId ? locations.get(venueId)?.name || T("Venue") : "",
          session: row.session_id ? session?.name || T("Session") : "",
          status: label(statuses(), row.status),
        };
      }
      return { households, locations, sessions, categories, describe };
    }
    function taskGroups(rows, names, categories, filter) {
      const result = new Map(), key = options.group;
      function add(id, title) {
        if (!result.has(id)) result.set(id, { id, title, rows: [] });
        return result.get(id);
      }
      if (key === "category" && !filter) categories.forEach(c => add(c.id, categoryName(c)));
      for (const row of rows) {
        const data = names.describe(row);
        const [id, title] = {
          status: [row.status, data.status],
          category: [row.category_id, data.category],
          session: [row.session_id, data.session || T("No session")],
          venue: [data.venueId, data.venue || T("No venue")],
          assignee: [row.household_id || "helper:" + (row.assigned_to || ""), data.assignee],
          none: ["all", T("Tasks")],
        }[key];
        add(id || "", title).rows.push({ row, data });
      }
      const ordered = [...result.values()];
      if (key === "status") {
        const order = statuses().map(([id]) => id);
        ordered.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      } else if (key !== "category") ordered.sort((a, b) => compare(a.title, b.title));
      const rank = { high: 0, normal: 1, low: 2 };
      for (const group of ordered) group.rows.sort(({ row: a }, { row: b }) => {
        const due = (a.due_date || "z").localeCompare(b.due_date || "z");
        const priority = rank[a.priority || "normal"] - rank[b.priority || "normal"];
        const title = compare(a.item, b.item);
        if (options.sort === "title") return title;
        return options.sort === "due" ? due || priority || title : priority || due || title;
      });
      return ordered;
    }
    function progress(rows, day, session) {
      const done = rows.filter(row => row.status === "done").length;
      const overdue = rows.filter(row => late(row, day)).length;
      const bar = R.dom("progress");
      bar.max = rows.length || 1;
      bar.value = done;
      const text = T("{done} of {total} completed", { done, total: rows.length });
      bar.setAttribute("aria-label", text);
      const title = R.dom("div", { class: "task-heading" });
      title.append(R.dom("h2", {}, T("Tasks")), R.dom("span", { class: "micro" }, text));
      if (!editable()) {
        const lock = R.dom("span", { class: "task-readonly micro" }, T("View only"));
        lock.prepend(ctx.actionGlyph("lock"));
        title.append(lock);
      }
      const host = $("taskProgress");
      host.replaceChildren(title, bar);
      if (selection || session) {
        const label = [session && (can("venues") ? session.name : T("Session")), selection && T(selection[1])].filter(Boolean).join(" · ");
        const clear = R.dom("button", { type: "button", class: "small-tool task-clear" }, label + " ×");
        clear.setAttribute("aria-label", T("Clear") + " · " + label);
        clear.onclick = () => {
          clearFilters();
          renderTasks();
          $("taskProgress").focus();
        };
        host.append(clear);
      }
      if (overdue) {
        const filter = R.dom("button", { type: "button", class: "small-tool task-late" }, T("{count} overdue", { count: overdue }));
        filter.setAttribute("aria-pressed", String(selection?.[0] === "overdue"));
        filter.onclick = () => {
          archived = false;
          selection = selection?.[0] === "overdue" ? null : filters.find(([key]) => key === "overdue");
          renderTasks();
        };
        host.append(filter);
      }
    }
    function select(name, entries, value) {
      const input = R.dom("select", { name });
      for (const [key, text] of entries) input.add(new Option(text, key));
      input.value = value;
      return input;
    }
    async function save(row, values) {
      if (!editable() || saving.has(row.id)) throw Error(T("This action is not allowed by your administrator permissions."));
      saving.add(row.id);
      try {
        const data = await rpc("admin_save_other", {
          p_id: row.id, p_expected_updated_at: row.updated_at || null, p_values: values,
        });
        if (!can("other") || owner !== ctx.getActor()) return;
        const rows = ctx.getStore().tasks;
        const index = rows.findIndex(task => task.id === data.id);
        if (index === -1) rows.push(data);
        else rows[index] = data;
        ctx.onTasksChanged();
        ctx.show(T("Task saved"), "success");
      } finally { saving.delete(row.id); }
    }
    const fields = row => ({
      item: row.item, category_id: row.category_id, status: row.status, notes: row.notes || "",
      assigned_to: row.assigned_to || "", household_id: row.household_id || null,
      session_id: row.session_id || null, venue_id: row.venue_id || null,
      priority: row.priority || "normal", due_date: row.due_date || null, sort_order: row.sort_order ?? 0,
    });
    function taskRow(row, data, day) {
      const line = R.dom("div", { class: "task-row" });
      line.dataset.otherId = row.id;
      const writable = editable() && !row.archived_at;
      const group = options.group;
      const info = R.dom("div", { class: "task-title" });
      info.append(R.dom("strong", {}, row.item));
      const detail = [!activeCategory && group !== "category" && data.category, group !== "session" && data.session,
        group !== "venue" && data.venue].filter(Boolean).join(" · ");
      if (detail) info.append(R.dom("small", {}, detail));
      if (row.notes) info.append(R.dom("small", { class: "task-note" }, row.notes));
      line.append(info);
      if (group !== "assignee") {
        const who = R.dom("div", { class: "task-assignee" }, data.assignee);
        if (row.household_id || row.assigned_to)
          who.append(R.dom("small", {}, row.household_id ? T("Household") : T("Other helper")));
        line.append(who);
      }
      const due = R.dom("div", { class: "task-date" });
      const date = R.dom("span", {}, format(row.due_date));
      if (!row.archived_at && late(row, day)) {
        date.classList.add("task-late");
        date.textContent = T("Overdue") + " · " + date.textContent;
      }
      const priority = R.dom("small", {}, label(priorities(), row.priority || "normal"));
      priority.classList.add("task-priority");
      priority.dataset.priority = row.priority || "normal";
      due.append(date, priority);
      const status = writable ? select("status", statuses(), row.status) : R.dom("span", {}, data.status);
      status.className = "task-status";
      status.dataset.status = row.status;
      status.setAttribute("aria-label", T("Status") + " · " + row.item);
      const open = ctx.iconAction(writable ? "edit" : "show", (writable ? T("Edit task") : T("View task")) + " · " + row.item,
        () => editTask(row, row.category_id, open), saving.has(row.id));
      if (writable) {
        status.disabled = saving.has(row.id);
        status.onchange = async () => {
          status.disabled = open.disabled = true;
          try {
            await save(row, { ...fields(row), status: status.value });
            renderTasks();
          } catch (error) {
            status.value = row.status;
            ctx.show(T(R.safeError(error)), "error");
          } finally { status.disabled = open.disabled = false; }
        };
      }
      line.append(due, status, open);
      return line;
    }
    function editTask(original, categoryId, trigger = document.activeElement) {
      const writable = editable() && !original?.archived_at;
      if (!writable && !original) return;
      const store = ctx.getStore(), names = links(store);
      const row = original || { id: crypto.randomUUID(), item: "", status: "open",
        category_id: categoryId, sort_order: store.tasks.length };
      const dialog = window.RSVP_POPUPS.create("task:" + row.id, { class: "task-dialog" }, trigger);
      popup = dialog;
      dialog.dataset.taskAccess = editable() ? "edit" : "view";
      if (can("venues")) dialog.dataset.taskVenues = "true";
      if (can("households")) dialog.dataset.requiresHouseholdsView = "true";
      const title = original ? (writable ? T("Edit task") : T("View task")) : T("Add task");
      const header = R.dom("div", { class: "task-heading" });
      header.append(R.dom("h2", { id: "taskDialogTitle" }, title));
      if (original && writable) {
        window.RSVP_INLINE.markAction(header.firstChild, "edit");
        dialog.dataset.discardName = row.item;
      }
      dialog.setAttribute("aria-labelledby", "taskDialogTitle");
      const form = R.dom("form", { class: "task-form" });
      const body = R.dom("div", { class: "task-fields" });
      const footer = R.dom("div", { class: "task-footer" });
      const close = R.dom("button", { type: "button", class: "btn secondary" }, writable ? T("Cancel") : T("Close"));
      close.onclick = () => {
        if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
      };
      const lifecycle = original && ctx.lifecycleControls("other_items", row, () => dialog.close());
      if (lifecycle) footer.append(lifecycle);
      footer.append(close);
      form.append(header, body, footer);
      dialog.append(form);
      dialog.addEventListener("close", () => {
        if (popup === dialog) { popup = null; dirtyForm = null; }
      });
      function field(text, control, wide = false) {
        const element = R.dom(writable ? "label" : "div", { class: wide ? "task-wide" : "" });
        element.append(R.dom("span", { class: "micro" }, text), control);
        body.append(element);
        return element;
      }
      if (!writable) {
        const data = names.describe(row);
        field(T("Task"), row.item, true);
        field(T("Category"), data.category);
        field(T("Assignee"), data.assignee);
        field(T("Session"), data.session || "—");
        field(T("Venue"), data.venue || "—");
        field(T("Due date"), format(row.due_date));
        field(T("Priority"), label(priorities(), row.priority || "normal"));
        field(T("Status"), data.status);
        field(T("Notes"), row.notes || "—", true);
        dialog.openInline();
        return;
      }
      const name = R.dom("input", { name: "item" });
      name.value = row.item;
      name.required = true;
      name.maxLength = 1000;
      field(T("Task"), name, true);
      const choices = (map, selected, include = () => true, display = entry => entry.name) =>
        [...map.values()].filter(entry => entry.id === selected || include(entry))
          .map(entry => [entry.id, display(entry)]).sort((a, b) => compare(a[1], b[1]));
      const category = select("category_id", choices(names.categories, null, undefined, categoryName), row.category_id);
      field(T("Category"), category);
      const status = select("status", statuses(), row.status);
      field(T("Status"), status);
      const assignee = select("assignee", [["", T("Unassigned")], ["helper", T("Other helper")],
        ...choices(names.households, row.household_id, h => !h.archived_at, R.householdName)],
        row.household_id || (row.assigned_to ? "helper" : ""));
      const helper = R.dom("input", { name: "assigned_to" });
      helper.maxLength = 300;
      helper.value = row.assigned_to || "";
      const assigneeField = field(T("Assignee"), assignee);
      const helperField = field(T("Helper name"), helper);
      const session = select("session_id", [["", T("No session")],
        ...choices(names.sessions, row.session_id, s => s.is_active && !names.locations.get(s.location_id)?.archived_at)], row.session_id || "");
      const venue = select("venue_id", [["", T("No venue")],
        ...choices(names.locations, row.venue_id, v => !v.archived_at)], row.venue_id || "");
      field(T("Session"), session);
      field(T("Venue"), venue);
      const date = R.dom("input", { type: "date", name: "due_date", value: row.due_date || "" });
      field(T("Due date"), date);
      const priority = select("priority", priorities(), row.priority || "normal");
      field(T("Priority"), priority);
      const notes = R.dom("textarea", { name: "notes" });
      notes.value = row.notes || "";
      notes.maxLength = 4000;
      notes.rows = 3;
      field(T("Organizer notes"), notes, true);
      const feedback = R.dom("p", { class: "task-wide micro task-error" });
      feedback.setAttribute("role", "alert");
      body.append(feedback);
      const submit = R.dom("button", { type: "submit", class: "btn" }, T("Save"));
      footer.append(submit);
      const lockedAssignee = row.household_id && !names.households.has(row.household_id);
      const lockedScope = !can("venues") || (row.session_id && !names.sessions.has(row.session_id)) ||
        (row.venue_id && !names.locations.has(row.venue_id));
      if (lockedAssignee) assignee.add(new Option(T("Household"), row.household_id, true, true));
      if (lockedScope && row.session_id) session.add(new Option(T("Session"), row.session_id, true, true));
      if (lockedScope && row.venue_id) venue.add(new Option(T("Venue"), row.venue_id, true, true));
      assignee.disabled = !!lockedAssignee;
      session.disabled = !!lockedScope;
      const snapshot = () => ({
        ...fields(row), item: name.value.trim(), notes: notes.value.trim(), status: status.value,
        assigned_to: assignee.value === "helper" ? helper.value.trim() : "",
        household_id: assignee.value === "helper" ? null : assignee.value || null,
        category_id: category.value, priority: priority.value, due_date: date.value || null,
        session_id: session.value || null, venue_id: session.value ? null : venue.value || null,
      });
      const baseline = JSON.stringify(snapshot());
      const update = () => {
        const external = assignee.value === "helper";
        assigneeField.classList.toggle("task-wide", !external);
        helperField.hidden = !external;
        helper.required = external;
        venue.disabled = !!lockedScope || !!session.value;
        if (session.value) venue.value = names.sessions.get(session.value)?.location_id || "";
        const incomplete = !!form.querySelector("[data-clock-part]:invalid");
        const dirty = incomplete || JSON.stringify(snapshot()) !== baseline || (external && !row.assigned_to);
        dirtyForm = dirty;
        form.dataset.dirty = String(dirty);
        if (!dirty) window.RSVP_I18N.markClean(form);
        if (lifecycle) lifecycle.hidden = dirty;
        submit.disabled = !dirty || incomplete || !name.value.trim() || !category.value || (external && !helper.value.trim()) || saving.has(row.id);
      };
      assignee.onchange = () => {
        if (assignee.value && status.value === "open") status.value = "assigned";
        if (!assignee.value && status.value === "assigned") status.value = "open";
      };
      form.oninput = form.onchange = update;
      form.onsubmit = async event => {
        event.preventDefault();
        if (submit.disabled || !editable()) return;
        const values = snapshot();
        submit.disabled = close.disabled = true;
        form.setAttribute("aria-busy", "true");
        body.inert = true;
        try {
          await save(row, values);
          clearFilters();
          archived = false;
          if (activeCategory) activeCategory = values.category_id;
          if (search.value) searchControl.close(search.id);
          otherOpen.set("category:" + values.category_id, true);
          dialog.close();
          renderTasks();
          const target = $("otherRows").querySelector('[data-other-id="' + CSS.escape(row.id) + '"] > button');
          if (target) {
            const group = target.closest("details");
            if (group) group.open = true;
            target.focus({ preventScroll: !!original });
          }
        } catch (error) {
          feedback.textContent = T(R.safeError(error));
          feedback.scrollIntoView({ block: "nearest" });
        } finally {
          body.inert = false;
          form.removeAttribute("aria-busy");
          close.disabled = false;
          if (dialog.open) update();
        }
      };
      update();
      dialog.openInline();
      window.RSVP_ADMIN_PREFERENCES.refreshDatePicker(date);
      name.focus();
    }

    function renderDensity() {
      viewMenu.render(options.density);
      const host = $("otherRows");
      host.dataset.density = options.density;
      host.dataset.profile = profile;
      host.dataset.grouping = options.group;
    }

    const addCategory = $("taskCategoryAdd");
    addCategory.append(ctx.actionGlyph("add"));
    addCategory.onclick = () => editCategory(null, addCategory);
    order.prepend(ctx.actionGlyph("order"));
    order.onclick = () => {
      if (!editable() || order.disabled) return;
      order.setAttribute("aria-pressed", String(order.getAttribute("aria-pressed") !== "true"));
      renderTasks({ keepTabs: true });
    };
    search.addEventListener("input", () => renderTasks());
    function matchesSearch(row, names, query) {
      const data = names.describe(row);
      const category = names.categories.get(row.category_id);
      return [row.item, row.notes, data.assignee, data.venue, data.session, data.status,
        category?.name, ...Object.values(category?.translations || {})]
        .some(value => value && value.toLowerCase().includes(query));
    }

    function renderTasks({ keepTabs = false } = {}) {
      if (!active || !can("other")) return;
      loadView();
      const store = ctx.getStore(), names = links(store), day = today(R, store);
      const session = sessionId && store.sessions.find(s => s.id === sessionId);
      const categories = [...store.otherCategories].sort((a, b) => a.sort_order - b.sort_order);
      const rows = taskRows(store, session);
      const history = store.tasks.filter(row => row.archived_at);
      $("taskArchiveCount").textContent = history.length;
      $("taskPanel").setAttribute("aria-labelledby", recordTabs[Number(archived)].id);
      for (const tab of recordTabs) {
        const selected = tab === recordTabs[Number(archived)];
        tab.classList.toggle("active", selected);
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
      const query = search.value.trim().toLowerCase();
      const scoped = archived ? history :
        selection ? rows.filter(row => selection[2](row, day)) : rows;
      const matches = query ? scoped.filter(row => matchesSearch(row, names, query)) : scoped;
      const current = names.categories.get(activeCategory);
      if (!current) activeCategory = null;
      const byCategory = row => row.category_id === activeCategory;
      const visible = current ? matches.filter(byCategory) : matches;
      $("taskProgress").hidden = archived;
      if (!archived) progress(current ? rows.filter(byCategory) : rows, day, session);

      // Keep the clicked tab mounted for arrow-key navigation and horizontal scrolling.
      if (!keepTabs) {
        const counts = new Map();
        for (const row of matches) counts.set(row.category_id, (counts.get(row.category_id) || 0) + 1);
        tabs.render(categories.map(c => ({ id: c.id, label: categoryName(c), count: counts.get(c.id) || 0 })));
        $("taskCategoryTabs").hidden = !categories.length;
        $("taskCategoryBar").hidden = !categories.length && !editable();
      }
      groupMenu.render(options.group);
      sortMenu.render(options.sort);
      renderDensity();
      const host = $("otherRows");
      const focused = current && options.group === "category";
      const grouped = options.group !== "none" && !focused;
      $("expandOther").hidden = $("collapseOther").hidden = !grouped;
      const fragment = document.createDocumentFragment();
      const tools = $("taskCategoryTools");
      const manage = editable() && !archived && !selection && !session;
      addCategory.hidden = order.hidden = archived || !editable();
      addCategory.title = T("Add category");
      addCategory.setAttribute("aria-label", addCategory.title);
      order.disabled = !manage || !!query || categories.length < 2 || (!current && options.group !== "category");
      if (order.disabled) order.setAttribute("aria-pressed", "false");
      tools.replaceChildren();
      tools.hidden = !current || !manage;
      if (!tools.hidden)
        tools.append(categoryActions(current, categories));
      tabs.select(activeCategory);
      const sections = taskGroups(visible, names, categories, current || archived || selection || session || query);
      for (const { id, title, rows: entries } of sections) {
        const group = R.dom("details", { class: "other-category" });
        const key = options.group + ":" + id;
        group.dataset.group = key;
        group.open = !!query || otherOpen.get(key) !== false;
        group.ontoggle = () => { if (group.isConnected && !query) otherOpen.set(key, group.open); };
        const summary = R.dom("summary");
        const text = R.dom("span", { class: "other-category-title" }, title);
        const count = R.dom("small", { class: "micro" }, entries.filter(e => e.row.status === "done").length + " / " + entries.length);
        summary.append(text, count);
        const body = R.dom("div", { class: "other-category-body" });
        if (options.group === "category") {
          group.dataset.otherCategory = id;
          if (manage && !current)
            summary.append(categoryActions(names.categories.get(id), categories));
        }
        for (const { row, data } of entries) body.append(taskRow(row, data, day));
        if (!entries.length) body.append(R.dom("p", { class: "micro" }, T("No tasks")));
        group.append(summary, body);
        fragment.append(grouped ? group : body);
      }
      if (!sections.length) fragment.append(R.dom("p", { class: "micro" },
        archived ? T("No archived records") : !categories.length && editable() ? T("Add a category to create your first task.") : T("No tasks")));
      host.replaceChildren(fragment);
      $("otherStatus").textContent = "";
    }
    function editCategory(category, trigger) {
      if (!editable() || popup?.open) return;
      R.closePopups();
      const title = T(category ? "Edit category" : "Add category");
      const dialog = window.RSVP_POPUPS.create("task-category", { class: "food-category-dialog" }, trigger);
      popup = dialog;
      dialog.dataset.taskAccess = "edit";
      dialog.setAttribute("aria-label", title);
      const heading = R.dom("h2", {}, title);
      if (category) window.RSVP_INLINE.markAction(heading, "edit");
      const form = R.dom("form", { class: "food-category-create" });
      const languages = R.dom("div", { id: "taskCategoryLanguages" });
      const fields = R.dom("div");
      const names = ctx.categoryNameFields(fields, languages, "taskCategory", category,
        new Map(Object.entries(category?.translations || {})));
      const actions = R.dom("div", { class: "food-edit-buttons form-actions" });
      const cancel = R.dom("button", { type: "button", class: "btn secondary" }, T("Cancel"));
      const save = R.dom("button", { type: "submit", class: "btn" }, T("Save"));
      if (category) {
        const lifecycle = R.dom("span", { class: "item-lifecycle-actions" });
        const remove = R.dom("button", { type: "button", class: "btn secondary danger" }, T("Delete category"));
        lifecycle.append(window.RSVP_INLINE.markAction(remove, "delete"));
        actions.append(lifecycle);
        remove.onclick = () => commit(true);
      }
      actions.append(cancel, save);
      form.append(languages, fields, actions);
      dialog.append(heading, form);
      $("adminApp").append(dialog);
      ctx.cleanSave(form);
      window.RSVP_I18N.markClean(form);
      form.oninput = () => { dirtyForm = form.hasCleanSaveChanges() ? form : null; };
      cancel.onclick = () => dialog.close();
      dialog.addEventListener("close", () => {
        if (popup === dialog) { popup = null; dirtyForm = null; }
        if (!trigger.isConnected) ($("taskCategoryTabs").querySelector('[aria-selected="true"]') || addCategory).focus();
      });
      form.onsubmit = event => {
        event.preventDefault();
        if (!save.disabled) commit(false);
      };
      dialog.openInline();
      $("taskCategoryName").focus();

      async function commit(deleting) {
        if (!editable() || !dialog.open || form.hasAttribute("aria-busy")) return;
        const controls = [...form.querySelectorAll(":enabled")];
        const actor = owner;
        try {
          if (deleting) {
            if (ctx.getStore().tasks.some(row => row.category_id === category.id))
              throw Error(T("Move items to another category before deleting this category."));
            if (!await window.RSVP_INLINE.confirmDelete(categoryName(category), { action: "Delete category" })) return;
            if (!dialog.open || !editable()) return;
          }
          form.setAttribute("aria-busy", "true");
          for (const control of controls) control.disabled = true;
          ctx.formFeedback(form, "saving");
          const revision = category?.updated_at || null;
          if (deleting) {
            await rpc("admin_delete_other_category", { p_category_id: category.id, p_expected_updated_at: revision });
            if (actor !== ctx.getActor() || !dialog.open) return;
            const store = ctx.getStore();
            store.otherCategories = store.otherCategories.filter(c => c.id !== category.id);
            otherOpen.delete("category:" + category.id);
          } else {
            const name = names.get("en")?.name.value.trim() ||
              [...names.keys()].sort().map(code => names.get(code).name.value.trim()).find(Boolean);
            if (!name) throw Error(T("Name is required."));
            // Keep translations for disabled languages and leave them untouched on a base-only edit.
            const translations = { ...category?.translations };
            let changed = false;
            for (const [code, row] of names) {
              if (code === "en" || row.name.value === row.name.dataset.cleanOriginal) continue;
              if (row.name.readOnly || !can("languages", "edit"))
                throw Error(T("This action is not allowed by your administrator permissions."));
              const value = row.name.value.trim();
              if (value) translations[code] = value;
              else delete translations[code];
              changed = true;
            }
            const saved = await rpc("admin_save_other_category", {
              p_id: category?.id || null, p_name: name, p_expected_updated_at: revision,
              p_translations: changed ? translations : null,
            });
            if (actor !== ctx.getActor() || !dialog.open) return;
            const categories = ctx.getStore().otherCategories;
            const index = categories.findIndex(c => c.id === saved.id);
            if (index === -1) categories.push(saved);
            else categories[index] = saved;
            if (!category) {
              activeCategory = saved.id;
              clearFilters();
              archived = false;
              if (search.value) searchControl.close(search.id);
            }
          }
          dialog.close();
          renderTasks();
          ctx.show(T(deleting ? "Category deleted" : "Category saved"), "success");
        } catch (error) {
          ctx.formFeedback(form, "error", R.safeError(error));
        } finally {
          form.removeAttribute("aria-busy");
          for (const control of controls) control.disabled = false;
          form.cleanSaveUpdate();
        }
      }
    }
    function categoryActions(category, categories) {
      const actions = R.dom("span", { class: "other-category-actions edit-only" });
      const index = categories.indexOf(category);
      if (order.getAttribute("aria-pressed") === "true") {
        for (const [direction, boundary] of [
          [-1, index === 0],
          [1, index === categories.length - 1],
        ]) {
          const move = ctx.iconAction(
            direction < 0 ? "up" : "down",
            T(direction < 0 ? "Move category up" : "Move category down"),
            async () => {
              const ordered = await rpc("admin_move_other_category", {
                p_category_id: category.id,
                p_direction: direction,
              });
              ctx.getStore().otherCategories = ordered;
              renderTasks();
              ctx.show(T("Category order saved"), "success");
            },
            boundary,
            "edit-only",
          );
          move.dataset.orderBoundary = String(boundary);
          actions.append(move);
        }
      }
      actions.append(
        ctx.iconAction(
          "add",
          T("Add task"),
          () => editTask(null, category.id),
          false,
          "edit-only",
        ),
      );
      const edit = ctx.iconAction("edit", T("Edit category"), () => editCategory(category, edit), false, "edit-only");
      edit.setAttribute("aria-haspopup", "dialog");
      actions.append(edit);
      return actions;
    }

    for (const [id, open] of [
      ["expandOther", true],
      ["collapseOther", false],
    ])
      $(id).addEventListener("click", () => {
        for (const group of $("otherRows").querySelectorAll(
          ".other-category",
        )) {
          group.open = open;
          otherOpen.set(group.dataset.group, open);
        }
      });

    return {
      show(value, scope) {
        active = value;
        if (!active) return;
        if (scope) {
          loadView();
          activeCategory = null;
          if (search.value) searchControl.close(search.id);
          sessionId = scope.sessionId;
          selection = filters.find(([key]) => key === scope.filter);
          archived = false;
          otherOpen.clear();
        }
        renderTasks();
      },
      refresh() {
        if (popup && !can("other", popup.dataset.taskAccess)) popup.close();
        if (active) renderTasks();
      },
      dirty: () => !!dirtyForm,
    };
  }
  window.RSVP_ADMIN_TASKS = { create, filters, today, taskRows };
})();
