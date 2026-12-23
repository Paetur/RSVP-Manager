// Read the organizer's permission-filtered snapshot. Keep attendance separate
// from contributions: a diner need not have permission to bring a dish.
(function () {
  "use strict";

  function attendance(store, session, households) {
    const diet = [];
    if (!session?.requires_rsvp) return { people: null, diet };
    const here = row => row.session_id === session.id;
    const invited = new Set(store.defaults.filter(d => here(d) && d.is_invited).map(d => d.household_id));
    const exceptions = new Map(store.overrides.filter(here).map(o => [o.guest_id, o.is_invited]));
    const attending = new Set(store.responses.filter(r => here(r) && r.rsvp_status === "attending")
      .map(r => r.guest_id));
    let people = 0;
    for (const guest of store.guests) {
      const household = households.get(guest.household_id);
      if (!household || guest.archived_at || !attending.has(guest.id)) continue;
      if (!(exceptions.get(guest.id) ?? invited.has(household.id))) continue;
      people++;
      const text = guest.dietary_requirements?.trim();
      if (text) diet.push({ guest, household, text });
    }
    return { people, diet };
  }

  function dishes(store, session, venue, households) {
    if (session?.food_mode === "none") return [];
    const separate = session?.food_mode === "separate";
    const byItem = new Map();
    function add(itemId, householdId, quantity) {
      const household = households.get(householdId);
      if (!household || !(quantity > 0)) return;
      if (!byItem.has(itemId)) byItem.set(itemId, []);
      byItem.get(itemId).push({ household, quantity });
    }
    if (separate) {
      for (const answer of store.sessionFood || []) {
        if (answer.session_id !== session.id) continue;
        for (const [itemId, claim] of Object.entries(answer.claims || {}))
          add(itemId, answer.household_id, claim.quantity);
      }
    } else {
      // Event commitments have no session ID. Each counts once, even for a
      // household invited to several sessions that share the event menu.
      for (const claim of store.claims) add(claim.food_item_id, claim.household_id, claim.quantity);
    }
    const items = [];
    for (const item of store.food) {
      if (session && item.venue_ids != null && (!venue || !item.venue_ids.includes(venue.id))) continue;
      if (!separate && item.shared_session_ids != null && !item.shared_session_ids.includes(session?.id)) continue;
      const needed = separate ? session.food_quantities?.[item.id] : item.quantity_needed;
      if (!(needed > 0)) continue;
      const claims = byItem.get(item.id) || [];
      const retained = !!item.archived_at || !item.active;
      if (retained && !claims.length) continue;
      const assigned = claims.reduce((sum, c) => sum + c.quantity, 0);
      // Archiving a dish preserves its commitments, but ends recruitment.
      const missing = retained ? 0 : Math.max(needed - assigned, 0);
      items.push({ item, needed, assigned, missing, retained, claims });
    }
    return items;
  }

  function project(store, sessionId) {
    const session = store.sessions.find(s => s.is_active && s.id === sessionId) || null;
    if (store.settings?.food_enabled === false || (sessionId && !session))
      return { session: null, venue: null, people: null, diet: [], items: [] };
    const venue = store.locations.find(v => v.id === session?.location_id && !v.archived_at) || null;
    const households = new Map(store.households.filter(h => !h.archived_at).map(h => [h.id, h]));
    return { session, venue, ...attendance(store, session, households),
      items: dishes(store, session, venue, households) };
  }

  function create({ R, T, getStore, can, ordered, foodItemName, foodTypeLabel, foodMenuCategories, actionGlyph }) {
    const $ = name => R.byId("foodPreparation" + name);
    const dom = R.dom;
    const picker = $("Session"), notes = $("Notes"), diet = $("Diet");
    const toggle = $("Toggle");
    const printToggle = $("PrintToggle"), openToggle = $("Open");
    const panel = R.byId("foodCategoriesSection"), article = $("Sheet").querySelector("article");
    const categoryStates = new Map();
    const pageSize = 3;
    let page = 0;
    let sessionId = "";
    const canRead = () => can("food") && getStore().settings?.food_enabled !== false;

    function snapshot() {
      const store = getStore();
      const data = project(store, sessionId);
      if (!can("invites")) data.people = null;
      if (data.people == null || !can("households")) data.diet = [];
      // A new event can have a menu before its first session is scheduled.
      if (!data.session && store.sessions.some(s => s.is_active)) data.items = [];
      const order = new Map(ordered(store.food, "name_en").map((item, i) => [item.id, i]));
      data.items.sort((a, b) => order.get(a.item.id) - order.get(b.item.id));
      return data;
    }

    function scopeParts({ session, venue }) {
      if (!session) return [];
      const time = session.starts_at && window.RSVP_ADMIN_PREFERENCES.formatDate(
        session.starts_at, window.RSVP_I18N.language, venue?.timezone || getStore().settings?.timezone,
      );
      return [venue?.name, time, T(session.food_mode === "separate" ? "Separate menu" : "Shared event menu")]
        .filter(Boolean);
    }

    function showDiet(data) {
      const list = diet.querySelector("ul");
      list.replaceChildren();
      diet.hidden = !data.diet.length;
      if (diet.hidden) diet.open = false;
      diet.querySelector("summary").replaceChildren(actionGlyph("list"),
        dom("span", {}, T("interface.messages.food_preparation_diet")),
        dom("strong", {}, data.diet.length));
      for (const { guest, household, text } of data.diet) {
        const person = [guest.first_name, guest.last_name].filter(Boolean).join(" ");
        const row = dom("li");
        row.append(dom("strong", {}, [person, R.householdName(household)].filter(Boolean).join(" · ")),
          dom("div", {}, text));
        list.append(row);
      }
    }

    function setPrintOptions(open) {
      printToggle.setAttribute("aria-expanded", String(open));
      $("Options").hidden = !open;
      notes.checked = false;
    }

    function setOpenDishes(open) {
      openToggle.setAttribute("aria-expanded", String(open));
      $("Dishes").hidden = !open;
      page = 0;
      $("List").replaceChildren();
    }

    function showDishes(rows) {
      page = Math.max(0, Math.min(page, Math.ceil(rows.length / pageSize) - 1));
      const start = page * pageSize;
      const visible = rows.slice(start, start + pageSize);
      $("List").replaceChildren(...visible.map(({ item, assigned, needed }) => {
        const line = dom("li", { class: "preparation-pair" });
        const unit = foodTypeLabel(item.quantity_type || "Piece(s)", needed);
        line.append(dom("span", {}, foodItemName(item)),
          dom("strong", {}, assigned + " / " + needed + " " + unit));
        return line;
      }));
      $("Pages").hidden = rows.length <= pageSize;
      $("Previous").disabled = !start;
      $("Next").disabled = start + visible.length >= rows.length;
      $("Range").textContent = T("interface.messages.food_preparation_range", {
        first: start + 1, last: start + visible.length, total: rows.length,
      });
    }

    function showSummary(data) {
      const people = $("People"), progress = $("Progress"), label = $("Count");
      people.hidden = data.people == null;
      people.replaceChildren();
      if (!people.hidden)
        people.append(actionGlyph("households"), dom("strong", {}, data.people),
          T("interface.messages.food_preparation_attending"));
      const active = data.items.filter(row => !row.retained);
      const open = active.filter(row => row.missing > 0);
      const total = active.length, count = total - open.length;
      label.replaceChildren();
      progress.hidden = total === 0;
      if (total) {
        progress.max = total;
        progress.value = count;
        const compact = T("interface.messages.food_preparation_compact", { count, total });
        const full = total === 1 ? compact : T("interface.messages.food_preparation_progress", { count, total });
        progress.setAttribute("aria-valuetext", full);
        label.append(dom("span", { class: "preparation-full" }, full),
          dom("span", { class: "preparation-compact" }, compact));
      } else {
        progress.removeAttribute("aria-valuetext");
        label.textContent = T("interface.messages.food_preparation_no_items");
      }
      openToggle.hidden = !open.length;
      openToggle.textContent = T("interface.messages.food_preparation_open", { count: open.length });
      if (!open.length) setOpenDishes(false);
      else if (!$("Dishes").hidden) showDishes(open);
    }

    function dish(row) {
      const { item, assigned, needed, missing, claims, retained } = row;
      const title = foodItemName(item);
      const unit = count => foodTypeLabel(item.quantity_type || "Piece(s)", count);
      const status = retained ? T(item.archived_at ? "Archived" : "Hidden") :
        missing ? T("interface.messages.food_preparation_missing", { count: missing, unit: unit(missing) }) : "✓ " + T("interface.messages.food_preparation_complete");
      const totals = dom("div", { class: "preparation-quantity" });
      const state = retained ? "muted" : missing ? "preparation-short" : "preparation-complete";
      totals.append(dom("span", {}, assigned + " / " + needed + " " + unit(needed)),
        dom("span", { class: state }, status));
      const body = dom("div", { class: "preparation-claims" });
      for (const { household, quantity } of claims) {
        const claim = dom("div");
        claim.append(dom("span", {}, R.householdName(household)), dom("span", {}, quantity + " " + unit(quantity)));
        body.append(claim);
      }
      if (!claims.length) body.append(dom("span", {}, T("interface.messages.food_preparation_unassigned")));
      if (notes.checked) {
        const note = R.resolveRecipe({ ...item.admin_comment_translations, en: item.admin_comment || "" });
        if (note) {
          const text = dom("p", { class: "preparation-private" }, T("Admin note") + " · " + note.text);
          text.lang = note.code;
          body.append(text);
        }
      }
      const entry = dom("section");
      entry.dataset.dish = item.id;
      entry.append(dom("h3", {}, title), totals, body);
      return entry;
    }

    function renderCategory(category, items, index) {
      const name = category.name;
      const group = dom("div", { class: "preparation-category" });
      const toggle = dom("button", { type: "button" });
      const count = T(items.length === 1 ? "interface.messages.1_item" : "interface.messages.count_items", { count: items.length });
      toggle.append(dom("strong", {}, category.path || name || T("interface.messages.uncategorized")),
        dom("span", { class: "micro" }, count));
      if (!categoryStates.has(name)) categoryStates.set(name, categoryStates.size === 0);
      toggle.setAttribute("aria-expanded", String(categoryStates.get(name)));
      const rows = dom("div", { id: "preparation-dishes-" + index });
      toggle.setAttribute("aria-controls", rows.id);
      toggle.addEventListener("click", () => {
        const open = !categoryStates.get(name);
        categoryStates.set(name, open);
        toggle.setAttribute("aria-expanded", String(open));
      });
      rows.append(...items.map(dish));
      group.append(toggle, rows);
      return group;
    }

    function renderSheet(data) {
      // Only the paper copy repeats the session and summarizes diets without names.
      const title = data.session?.name || T("Event menu");
      const header = dom("header", { class: "preparation-print-header" });
      header.append(dom("h2", {}, T("interface.messages.food_preparation_sheet") + " · " + title));
      if (data.session) header.append(dom("p", {}, scopeParts(data).join(" · ")));
      if (data.session && data.session.food_mode !== "separate") header.append(dom("p", {}, T("interface.messages.food_preparation_shared")));
      if (data.people != null) header.append(dom("strong", {}, T("Attendees") + " · " + data.people));
      if (data.diet.length) {
        const counts = new Map();
        for (const { text } of data.diet) counts.set(text, (counts.get(text) || 0) + 1);
        header.append(dom("h3", {}, T("interface.messages.food_preparation_diet")));
        for (const [text, count] of counts) header.append(dom("div", {}, count + " × " + text));
      }
      article.replaceChildren(header);
      if (notes.checked) article.append(dom("p", { class: "preparation-private" }, T("interface.messages.food_preparation_notes_included")));
      const groups = new Map();
      for (const row of data.items) {
        const category = row.item.category || "";
        if (!groups.has(category)) groups.set(category, []);
        groups.get(category).push(row);
      }
      for (const [index, category] of foodMenuCategories().entries()) {
        const items = groups.get(category.name);
        if (items) article.append(renderCategory(category, items, index));
      }
      if (!data.items.length) article.append(dom("p", {}, T("interface.messages.food_preparation_no_items")));
    }

    function closePreview() {
      setPrintOptions(false);
      setOpenDishes(false);
      diet.open = false;
      categoryStates.clear();
      article.replaceChildren();
      diet.querySelector("ul").replaceChildren();
    }
    function collapse() {
      toggle.setAttribute("aria-expanded", "false");
      picker.hidden = $("Overview").hidden = true;
      closePreview();
    }
    function reset() {
      collapse();
      sessionId = "";
      picker.replaceChildren();
      $("Title").replaceChildren();
      $("Scope").replaceChildren();
      showSummary({ people: null, items: [] });
      showDiet({ diet: [] });
    }
    function render() {
      if (!canRead()) return reset();
      if (panel.closest("[hidden], .hidden")) return closePreview();
      const store = getStore();
      const sessions = ordered(store.sessions.filter(s => s.is_active && s.food_mode !== "none"), "name");
      const current = sessions.find(s => s.id === sessionId) || sessions[0];
      const next = current?.id || "";
      if (sessionId !== next) closePreview();
      sessionId = next;
      if (toggle.getAttribute("aria-expanded") !== "true") return;
      const multiple = sessions.length > 1;
      picker.hidden = !multiple;
      const overview = $("Overview");
      overview.hidden = false;
      $("Title").hidden = multiple;
      $("Title").textContent = multiple ? "" : current?.name || T("Event menu");
      if (multiple) {
        overview.setAttribute("role", "tabpanel");
        overview.setAttribute("aria-labelledby", "foodSession-" + sessionId);
      } else {
        overview.removeAttribute("role");
        overview.removeAttribute("aria-labelledby");
      }
      picker.replaceChildren(...(multiple ? sessions : []).map(s => {
        const tab = dom("button", { type: "button", id: "foodSession-" + s.id }, s.name);
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", overview.id);
        tab.setAttribute("aria-selected", String(s === current));
        tab.classList.toggle("active", s === current);
        tab.tabIndex = s === current ? 0 : -1;
        tab.addEventListener("click", () => {
          if (s === current) return;
          closePreview();
          sessionId = s.id;
          render();
          R.byId("foodSession-" + sessionId)?.focus({ preventScroll: true });
        });
        return tab;
      }));
      const data = snapshot();
      $("Scope").replaceChildren(...scopeParts(data).map(text => dom("span", {}, text)));
      if (data.session && data.session.food_mode !== "separate" &&
          sessions.filter(s => s.food_mode !== "separate").length > 1)
        $("Scope").append(dom("div", {}, T("interface.messages.food_preparation_shared")));
      showSummary(data);
      showDiet(data);
      article.replaceChildren();
    }

    toggle.addEventListener("click", () => {
      if (toggle.getAttribute("aria-expanded") === "true") return collapse();
      toggle.setAttribute("aria-expanded", "true");
      render();
    });
    printToggle.prepend(actionGlyph("printer"));
    printToggle.addEventListener("click", () => {
      if (!canRead()) return reset();
      setOpenDishes(false);
      diet.open = false;
      setPrintOptions($("Options").hidden);
    });
    openToggle.addEventListener("click", () => {
      if (!canRead()) return reset();
      setPrintOptions(false);
      diet.open = false;
      setOpenDishes($("Dishes").hidden);
      if (!$("Dishes").hidden) showSummary(snapshot());
    });
    for (const [name, step] of [["Previous", -1], ["Next", 1]]) {
      $(name).addEventListener("click", () => {
        if (!canRead()) return reset();
        page += step;
        showSummary(snapshot());
        if ($(name).disabled) $(step > 0 ? "Previous" : "Next").focus({ preventScroll: true });
      });
    }
    diet.addEventListener("toggle", () => {
      if (!diet.open) return;
      setPrintOptions(false);
      setOpenDishes(false);
    });
    $("Overview").addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      if (!$("Options").hidden) {
        setPrintOptions(false);
        printToggle.focus();
      } else if (!$("Dishes").hidden) {
        setOpenDishes(false);
        openToggle.focus();
      }
    });
    // Build the full kitchen list only for printing. Keep private text out of the
    // screen DOM and release it again when the system print dialog closes.
    function preparePrint() {
      if (canRead() && !panel.closest("[hidden], .hidden")) renderSheet(snapshot());
    }
    window.addEventListener("beforeprint", preparePrint);
    window.addEventListener("afterprint", () => {
      article.replaceChildren();
      setPrintOptions(false);
    });
    $("Print").addEventListener("click", () => {
      if (!canRead()) return reset();
      if (!panel.closest("[hidden], .hidden")) {
        try {
          preparePrint();
          window.print();
        } finally {
          setPrintOptions(false);
          printToggle.focus({ preventScroll: true });
        }
      }
    });
    return { render, reset, closePreview };
  }

  window.RSVP_ADMIN_FOOD_PREPARATION = { project, create };
})();
