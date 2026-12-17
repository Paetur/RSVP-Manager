// Presentation state for one organizer's Invites list. Every view uses the
// same filtered households and the original delivery / RSVP controllers.
(function () {
  "use strict";
  const labels = { combined: "Combined", delivery: "Delivery", responses: "Responses" };
  const quick = {
    combined: ["sent", "seen", "awaiting", "replied", "food-pending"],
    delivery: ["needs-draft", "review", "ready", "sent", "seen", "unseen"],
    responses: ["awaiting", "partial", "replied", "incomplete", "food-pending", "food-confirmed"],
  };
  const compact = { combined: ["seen", "awaiting"], delivery: ["sent", "seen"], responses: ["awaiting", "replied"] };
  const categories = { delivery: "Invitation", visits: "Visits", reply: "RSVP", food: "Food" };
  const fields = {
    delivery: [["recipient", "Recipient"], ["serviceInfo", "Service"], ["delivery", "Invitation"],
      ["visits", "Visits"], ["activity", "Last activity"]],
    responses: [["reply", "RSVP"], ["attending", "Attending"], ["declined", "Declined"],
      ["pending", "Pending"], ["food", "Food"], ["notes", "Notes"]],
  };
  function latestActivity(model) {
    const stamps = [model.h.last_visited_at, model.lastSent, model.latest?.updated_at, model.latest?.created_at];
    return stamps.reduce((latest, value) => Date.parse(value) > (Date.parse(latest) || 0) ? value : latest, null);
  }
  function foodStatus(model, stage) {
    if (!model.food.eligible) return null;
    if (stage === "interest") return typeof model.food.interest === "boolean" ? "food-confirmed" : "food-pending";
    if (stage !== "selection") return null;
    if (model.food.confirmed) return "food-confirmed";
    return model.h.food === true ? "food-pending" : null;
  }

  function create({ R, T, render, resetFilters, counters }) {
    const $ = R.byId;
    const tabs = Array.from($("inviteViewTabs").querySelectorAll("button"));
    const filterToggle = $("inviteMoreFilters"), filterPanel = $("inviteFiltersPanel");
    const quickHost = $("inviteQuickFilters");
    const menus = $("inviteOrderMenus");
    let fieldMenu;
    const active = new Map();
    let view = "combined", owner, grouping, savedGrouping, order = "default";

    function orderMenu(id, heading, options, onChange) {
      const menu = window.RSVP_PHOTO_ALBUM.createGroupMenu({
        R, T, name: id, className: "invite-order-menu", heading: () => T(heading),
        options, closeOnChange: true, selectionLabel: label => label,
        onChange(value) { onChange(value); render(); },
      });
      menu.node.id = id;
      menu.node.setAttribute("name", "inviteOrder");
      return menu;
    }
    const groupMenu = orderMenu("inviteQuickGrouping", "Group by", [
      ["none", "Alphabetic"], ["relational", "Relational"], ["service", "Service"],
    ], value => { grouping = value; });
    const sortMenu = orderMenu("inviteSort", "Sort by", [
      ["default", "Default"], ["az", "A to Z"], ["za", "Z to A"], ["recent", "Last activity"],
    ], value => { order = value; });
    menus.append(groupMenu.node, sortMenu.node);
    menus.addEventListener("toggle", event => {
      if (event.target.open) setFiltersOpen(false);
    }, true);

    function showFields(options, selected) {
      const previousFocus = fieldMenu?.contains(document.activeElement) ? document.activeElement : null;
      const next = window.RSVP_INLINE.multiChoice({
        R, T, label: "View", options, selected, onChange: render,
        group: "inviteOrder", className: "invite-toolbar-choice",
      });
      next.id = "inviteView";
      const summary = next.querySelector("summary");
      summary.id = "inviteViewOptions";
      const list = next.querySelector(".template-choice-menu");
      list.id = "inviteShownFieldsHost";
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", T("Shown fields"));
      next.open = Boolean(fieldMenu?.open);
      if (fieldMenu) fieldMenu.replaceWith(next);
      else menus.append(next);
      fieldMenu = next;
      // Keep keyboard position when the available fields change on resize.
      if (previousFocus) {
        const key = previousFocus.dataset.value;
        const choice = key && list.querySelector('[data-value="' + CSS.escape(key) + '"]');
        (choice || summary).focus({ preventScroll: true });
      }
    }

    function setFiltersOpen(open) {
      filterPanel.hidden = !open;
      filterToggle.setAttribute("aria-expanded", String(open));
    }
    function close() {
      setFiltersOpen(false);
      groupMenu.close();
      sortMenu.close();
      if (fieldMenu) fieldMenu.open = false;
    }
    function dismissFilters() {
      setFiltersOpen(false);
      filterToggle.focus({ preventScroll: true });
    }
    filterToggle.addEventListener("click", () => setFiltersOpen(filterPanel.hidden));
    filterPanel.querySelector("[data-invite-done]").addEventListener("click", dismissFilters);
    function escapeFilters(event) {
      if (event.key !== "Escape" || filterPanel.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      dismissFilters();
    }
    filterToggle.addEventListener("keydown", escapeFilters);
    filterPanel.addEventListener("keydown", escapeFilters);
    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => {
        view = tab.dataset.inviteView;
        close();
        render();
        tab.focus({ preventScroll: true });
      });
      tab.addEventListener("keydown", event => {
        const next = { ArrowLeft: (index + 2) % 3, ArrowRight: (index + 1) % 3, Home: 0, End: 2 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        tabs[next].click();
      });
    });
    function sync(actor, phone, defaultGrouping) {
      if (owner !== actor || savedGrouping !== defaultGrouping) {
        savedGrouping = grouping = defaultGrouping;
      }
      if (owner !== actor) {
        owner = actor;
        resetFilters();
        view = "combined";
        order = "default";
        close();
      }
      groupMenu.render(grouping);
      sortMenu.render(order);
      for (const tab of tabs) {
        const current = tab.dataset.inviteView === view;
        tab.querySelector("span").textContent = T(labels[tab.dataset.inviteView]);
        tab.setAttribute("aria-selected", String(current));
        tab.tabIndex = current ? 0 : -1;
        if (current) $("inviteRows").setAttribute("aria-labelledby", tab.id);
      }
      $("inviteRows").dataset.view = view;
      filterToggle.querySelector("span").textContent = T(phone ? "More" : "Filters");
      if (!phone && filterToggle.parentNode === quickHost) $("inviteSelectionToggle").before(filterToggle);
      return grouping;
    }

    function filters(foodStage) {
      if (!foodStage) active.delete("food");
      const items = [
        ["needs-draft", "No draft", "delivery", r => !r.latest],
        ["review", "Review", "delivery", r => r.latest?.status === "draft"],
        ["ready", "Ready", "delivery", r => r.ready],
        ["sent", "Sent", "delivery", r => r.sent],
        ["unseen", "interface.messages.invites_unseen", "visits", r => !r.seen && (r.ready || r.sent)],
        ["seen", "Seen", "visits", r => r.seen],
        ["awaiting", "Waiting", "reply", r => r.sent && !r.replied && !r.partial && !r.answers],
        ["partial", "interface.messages.session_partial_reply", "reply", r => r.partial],
        ["replied", "Replied", "reply", r => r.replied],
        ["incomplete", "Incomplete", "reply", r => !r.replied && !r.partial && !!r.answers],
        ["not-sent", "Not sent", "reply", r => !r.sent && !r.replied && !r.partial && !r.answers],
      ];
      if (foodStage) for (const [key, label] of [["food-pending", "Food pending"], ["food-confirmed", "Food confirmed"]]) {
        items.push([key, label, "food", r => foodStatus(r, foodStage) === key]);
      }
      return items.map(([key, label, facet, test]) => ({ key, label, facet, test }));
    }
    function change(facet, value) {
      if (!value || value === active.get(facet)) active.delete(facet);
      else active.set(facet, value);
    }
    function draw({ items, models, phone, matches, matchesSearch, extras, hasFilters }) {
      const selected = items.filter(item => active.get(item.facet) === item.key);
      const test = (row, skip) => selected.every(item => item.facet === skip || item.test(row));
      // Counts on a choice describe what replacing that facet would show.
      const count = (item, rows) => rows.filter(row => item
        ? matches(row) && test(row, item.facet) && item.test(row) : matchesSearch(row)).length;
      const keys = (phone ? compact : quick)[view];
      const choices = [null, ...keys.map(key => items.find(item => item.key === key)).filter(Boolean)];
      quickHost.replaceChildren(...choices.map(item => {
        const key = item?.key || "all";
        const button = R.dom("button", { type: "button" }, T(item?.label || "All"));
        button.dataset.inviteQuick = key;
        button.setAttribute("aria-pressed", String(item ? selected.includes(item) : !hasFilters));
        const total = R.dom("b", {}, count(item, models));
        counters.set(total, ({ models }) => count(item, models));
        button.append(total);
        button.addEventListener("click", () => {
          if (item) change(item.facet, item.key);
          else resetFilters(true);
          render();
          quickHost.querySelector('[data-invite-quick="' + key + '"]')?.focus({ preventScroll: true });
        });
        return button;
      }));
      if (phone) quickHost.append(filterToggle);
      const facets = [];
      for (const [facet, label] of Object.entries(categories)) {
        const options = items.filter(item => item.facet === facet).map(item => {
          const caption = T(item.label);
          const text = rows => caption + " (" + count(item, rows) + ")";
          const option = R.dom("option", { value: item.key }, text(models));
          counters.set(option, ({ models }) => text(models));
          return option;
        });
        if (options.length) facets.push([facet, label, options, active.get(facet), value => change(facet, value)]);
      }
      const host = $("inviteFacets");
      host.replaceChildren(...[...facets, ...extras].map(([key, label, options, selected, apply]) => {
        const field = R.dom("label", {}, T(label));
        const select = R.dom("select");
        select.dataset.inviteFacet = key;
        select.append(R.dom("option", { value: "" }, T("All")), ...options);
        select.value = selected || "";
        select.addEventListener("change", () => {
          apply(select.value);
          render();
          host.querySelector('[data-invite-facet="' + key + '"]')?.focus({ preventScroll: true });
        });
        field.append(select);
        return field;
      }));
      return test;
    }

    function sort(models) {
      const names = new Intl.Collator(window.RSVP_I18N.locale(), { sensitivity: "base" });
      const times = order === "recent" ? new Map(models.map(r => [r, Date.parse(latestActivity(r)) || 0])) : null;
      return models.sort((a, b) => (times && times.get(b) - times.get(a)) ||
        names.compare(R.householdName(a.h), R.householdName(b.h)) * (order === "za" ? -1 : 1));
    }
    return {
      get current() { return view; },
      get customSort() { return order !== "default"; },
      get columns() { return fields[view]; },
      active, sync, change, filters, draw, sort, showFields, close,
    };
  }
  window.RSVP_ADMIN_INVITE_VIEWS = Object.freeze({ create, latestActivity, foodStatus });
})();
