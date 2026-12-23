// Statistics presentation reads the current permission-filtered store on each render.
(function () {
  "use strict";
  const icons = {
    invites: "M3 5h18v14H3z M3 6l9 7 9-7",
    rsvp: "M4 5h16v16H4z M8 3v4m8-4v4M4 10h16m-12 5 3 3 5-5",
    tasks: "M3 3h18v18H3z M7 12l3 3 7-7",
    disclosure: "M5 9l7 7 7-7",
    next: "m9 5 7 7-7 7",
    food: "M4 3v6a3 3 0 0 0 6 0V3M7 3v18m12 0V3c-4 2-5 7-5 11h5",
    stay: "M2 20v-7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v7M2 17h20M4 11V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5M12 4v7",
  };
  function icon(id) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", icons[id]);
    svg.append(path);
    return svg;
  }

  // A populated example lets an organizer plan a layout before replies arrive.
  // Keep it separate from Main's counters, IDs and interactive filters.
  function previewCard(R, T, id, label, showInvites) {
    const card = R.dom("div", { class: "overview-preview-card" });
    const heading = R.dom("strong", {}, label);
    card.dataset.previewCard = id;
    card.append(heading);
    if (!showInvites) return card;
    const examples = {
      invites: [10, 12, "Sent", ["Not sent", "Sent, unseen", "Seen"], [2, 3, 7]],
      rsvp: [16, 24, "guest replies", ["Attending", "Not attending", "Unanswered"], [14, 2, 8]],
      food: [6, 8, "households replied", ["Yes", "No", "Unanswered"], [4, 2, 2]],
      stay: [2, 4, "Accommodation arranged", Object.values(window.RSVP_ADMIN_ACCOMMODATION.stages), [1, 1, 2]],
      tasks: [4, 6, "completed", window.RSVP_ADMIN_TASKS.filters.map(([, title]) => title), [0, 1, 1, 1, 4]],
    };
    const [done, total, unit, labels, counts] = examples[id];
    heading.prepend(icon(id));
    const text = R.dom("div", { class: "overview-preview-total" });
    text.append(R.dom("b", {}, done + " / " + total), " " + T(unit));
    const bar = R.dom("progress", { value: done, max: total });
    bar.setAttribute("aria-hidden", "true");
    const rows = R.dom("div", { class: "overview-preview-statuses" });
    labels.forEach((title, i) => {
      const row = R.dom("div");
      if (["Not sent", "Unanswered", "Requested", "Contacted", "Overdue", "Due today"].includes(title))
        row.className = "waiting";
      row.append(R.dom("span", {}, T(title)), R.dom("b", {}, counts[i]));
      rows.append(row);
    });
    card.append(text, bar, rows);
    return card;
  }

  window.RSVP_ADMIN_STATISTICS = {
    previewCard,
    create({ R, T, getStore, can, planningLabel, planningConfiguration, openAccommodation, openTasks, setOverviewCards }) {
      const $ = R.byId, grid = $("statsGrid"), toggle = $("inviteOverviewToggle");
      toggle.addEventListener("click", () => {
        grid.hidden = !grid.hidden;
        toggle.setAttribute("aria-expanded", String(!grid.hidden));
      });

      const countNodes = new Map();
      const tasks = window.RSVP_ADMIN_TASKS;
      const accommodation = window.RSVP_ADMIN_ACCOMMODATION;
      let currentSessionId, currentVenueId, tasksExpanded = false;
      function metric(key, tag = "b") {
        const node = tag ? R.dom(tag) : document.createTextNode("");
        countNodes.set(node, key);
        return node;
      }
      function progress(id, done, total, label) {
        const block = $(id);
        if (!block) return;
        const bar = block.querySelector("progress");
        bar.max = total || 1;
        bar.value = done;
        bar.setAttribute("aria-label", label);
        bar.setAttribute("aria-valuetext", done + " / " + total + " " + label);
        block.querySelector(".overview-unit").textContent = label;
      }
      function refreshTasks() {
        const block = $("overviewTasks");
        if (!block || !can("other")) return;
        const store = getStore();
        const session = currentSessionId && store.sessions.find(s => s.id === currentSessionId);
        const rows = tasks.taskRows(store, session), day = tasks.today(R, store);
        block.hidden = !rows.length;
        refreshVisibility();
        const counts = { tasksTotal: rows.length };
        for (const [key, , matches] of tasks.filters)
          counts["task_" + key] = rows.filter(row => matches(row, day)).length;
        block.classList.toggle("has-overdue", counts.task_overdue > 0);
        progress("overviewTasks", counts.task_done, counts.tasksTotal, T("completed"));
        updateMetrics(counts);
      }
      function refreshVisibility() {
        const breakdown = $("overviewBreakdown");
        breakdown.hidden = !breakdown.querySelector(".overview-card-columns > :not([hidden])");
        // Keep the saved DOM order and focused controls intact.
        const visible = [...$("overviewProgress").children].filter(node => !node.hidden);
        const layout = window.RSVP_ADMIN_OVERVIEW.progressLayout(visible.map(node => node.dataset.overviewCard));
        for (const node of visible) Object.assign(node.dataset, layout.get(node.dataset.overviewCard));
        // Keep the session picker available even when this session has no work.
        $("overviewPanel").hidden = breakdown.hidden && $("inviteSessionTree").hidden && !visible.length;
      }
      function refreshHospitality(store, session, food, counts) {
        const interest = $("inviteFoodInterest"), stays = $("overviewAccommodation");
        if (interest) {
          counts.foodAnswered = food ? food.yes + food.no : 0;
          counts.foodTotal = food ? counts.foodAnswered + food.unanswered : 0;
          interest.hidden = !counts.foodTotal;
          progress(interest.id, counts.foodAnswered, counts.foodTotal, T("households replied"));
        }
        if (stays) {
          // Requests belong to a venue, even when several sessions share it.
          currentVenueId = session?.location_id;
          const venues = new Set(store.locations.filter(v => v.accommodation_enabled && !v.archived_at)
            .map(v => v.id));
          counts.stay_requested = counts.stay_contacted = counts.stay_arranged = 0;
          for (const answer of store.accommodation || []) {
            if (!venues.has(answer.venue_id) || (session && answer.venue_id !== currentVenueId)) continue;
            const stage = accommodation.requestStage(answer);
            if (stage) counts["stay_" + stage]++;
          }
          counts.stays = counts.stay_requested + counts.stay_contacted;
          counts.staysTotal = counts.stays + counts.stay_arranged;
          stays.hidden = !counts.staysTotal;
          stays.classList.toggle("has-outstanding", counts.stays > 0);
          progress(stays.id, counts.stay_arranged, counts.staysTotal, T("Accommodation arranged"));
        }
      }
      // Count people once per scope. A person invited to two sessions can give two replies.
      function refreshCounts(models, session, food) {
        const store = getStore();
        const counts = window.RSVP_ADMIN_OVERVIEW.eventCounts(store, false);
        counts.guests = counts.invitedCount;
        counts.households = store.households.filter(h => !h.archived_at).length;
        counts.submissions = store.guestSubmissionCount ?? store.submissions.length;
        if ($("overviewInventory")) $("overviewInventory").hidden = Boolean(session) ||
          !(counts.available + counts.full + counts.hidden) ||
          (counts.rsvpSessions.length > 0 && counts.rsvpSessions.every(s => s.food_mode === "none"));
        if (models && can("invites")) {
          counts.households = models.length;
          counts.guests = counts.children = counts.sent = counts.answers = counts.slots = 0;
          for (const model of models) {
            counts.guests += model.guests;
            counts.children += model.children;
            counts.sent += Number(model.sent);
            counts.answers += model.answers;
            counts.slots += model.total;
          }
          progress("overviewInvitations", counts.sent, counts.households, T("Sent"));
          const multiple = !session && counts.rsvpSessions.length > 1;
          progress("overviewAttendance", counts.answers, counts.slots, T(multiple ? "session replies" : "guest replies"));
          refreshHospitality(store, session, food, counts);
          if ($("overviewSubmissions")) $("overviewSubmissions").hidden = Boolean(session);
          if ($("overviewAttendance")) $("overviewAttendance").hidden = !counts.rsvpSessions.length;
          if ($("overviewReplies")) $("overviewReplies").hidden = !counts.rsvpSessions.length;
        }
        currentSessionId = session?.id;
        if ($("overviewTasks")) refreshTasks();
        else refreshVisibility();
        counts.householdLabel = planningLabel("households", counts.households);
        counts.guestLabel = planningLabel("guests", counts.guests);
        counts.peopleBreakdown = (counts.guests - counts.children) + " " + T("Adults") + " · " + counts.children + " " + T("Children");
        updateMetrics(counts);
      }
      function updateMetrics(counts) {
        for (const [node, key] of countNodes) {
          if (node.isConnected && counts[key] != null && node.textContent !== String(counts[key]))
            node.textContent = counts[key];
        }
      }

      function render() {
        const store = getStore(), showInvites = can("invites"), showHouseholds = can("households");
        const cards = new Map();
        countNodes.clear();
        function section(label, id) {
          const node = R.dom("section", { class: "stat-card stat-card-compact" });
          const heading = R.dom("h3", { class: "stat-heading" }, label);
          if (id) {
            node.id = id;
            heading.id = id + "Heading";
            node.setAttribute("aria-labelledby", heading.id);
          }
          node.append(heading);
          return node;
        }
        function choices(id, label) {
          const host = R.dom("div", { id, class: "invite-stat-rows" });
          host.setAttribute("role", "group");
          host.setAttribute("aria-label", label);
          return host;
        }
        function progressSection(key, id, label, done, total, filters) {
          const node = section(label, id);
          if (key !== "tasks") node.classList.add("overview-summary");
          node.firstChild.prepend(icon(key));
          const text = R.dom("div", { class: "overview-progress-text" });
          const denominator = metric(total);
          if (key === "invites") denominator.id = "inviteStatusTotal";
          text.append(metric(done), " / ", denominator, R.dom("span", { class: "overview-unit" }));
          node.append(text, R.dom("progress"), choices(filters, label));
          return node;
        }
        function summary(key, id, label, done, total, filters) {
          cards.set(key, { label, node: progressSection(key, id, label, done, total, filters) });
        }
        function countLink(label, key) {
          const button = R.dom("button", { type: "button", class: "stat-row invite-stat-row" });
          button.append(R.dom("span", {}, T(label)), metric(key));
          return button;
        }
        function stayProgress() {
          const node = progressSection("stay", "overviewAccommodation", T("Accommodation follow-up"),
            "stay_arranged", "staysTotal", "overviewStayCounts");
          const heading = node.firstChild, rows = node.lastChild;
          const open = R.dom("button", { id: "overviewStay", type: "button" });
          open.append(...heading.childNodes, metric("stays"), icon("next"));
          open.onclick = () => openAccommodation(currentVenueId, "outstanding");
          heading.append(open);
          for (const [stage, label] of Object.entries(accommodation.stages)) {
            const button = countLink(label, "stay_" + stage);
            button.dataset.stayFilter = stage;
            button.onclick = () => openAccommodation(currentVenueId, stage);
            rows.append(button);
          }
          return node;
        }
        function inventory() {
          const node = section(T("food.messages.food_items"), "overviewInventory");
          const list = R.dom("dl", { class: "stat-counts" });
          for (const [label, key] of [["interface.messages.available", "available"],
            ["interface.messages.fully_assigned", "full"], ["interface.messages.hidden_status", "hidden"],
            ["Contributing households", "contributingHouseholds"]])
            list.append(R.dom("dt", {}, T(label)), metric(key, "dd"));
          node.append(list);
          return node;
        }
        if (showHouseholds || showInvites) {
          const label = planningLabel("households");
          const node = section(showInvites ? T("Groups") : label, "overviewHouseholds");
          if (showHouseholds) {
            const people = metric("peopleBreakdown", "p");
            people.className = "overview-people-breakdown";
            node.append(people);
          }
          if (showInvites) node.append(R.dom("div", { id: "inviteGroupTrees" }));
          else {
            const groups = R.dom("dl", { class: "stat-counts" });
            groups.append(R.dom("dt", {}, T("Top-level groups")), R.dom("dd", {}, planningConfiguration().groups.length),
              R.dom("dt", {}, T("Relational groups")), R.dom("dd", {}, store.relationGroups.length));
            node.append(groups);
          }
          cards.set("households", { label: showInvites ? T("Groups") : label, node });
        }
        if (showInvites) {
          summary("invites", "overviewInvitations", T("Invitations"), "sent", "households", "inviteOverviewCounts");
          const delivery = section(T("Invitation delivery"), "overviewDelivery");
          delivery.append(choices("inviteDeliveryCounts", T("Invitation delivery")));
          cards.get("invites").detail = delivery;
          summary("rsvp", "overviewAttendance", T("RSVP"), "answers", "slots", "inviteAttendanceCounts");
          const replies = section(T("RSVP status"), "overviewReplies");
          const submissions = R.dom("p", { id: "overviewSubmissions" });
          submissions.append(T("RSVP submissions") + " · ", metric("submissions"));
          replies.append(submissions, choices("inviteReplyCounts", T("RSVP status")));
          cards.get("rsvp").detail = replies;
          for (const [key, id, title] of [["language", "inviteLanguageFilter", "Languages"],
            ["services", "inviteChannelFilter", "Invitation formats"]]) {
            const label = T(title), node = section(label);
            node.append(choices(id, label));
            cards.set(key, { label, node });
          }
        }
        if (can("food") && store.settings?.food_enabled !== false) {
          if (showInvites) {
            summary("food", "inviteFoodInterest", T("Food interest"), "foodAnswered", "foodTotal", "inviteFoodCounts");
            cards.get("food").detail = inventory();
          } else cards.set("food", { label: T("food.messages.food_items"), node: inventory() });
        }

        if (showInvites && showHouseholds && can("venues") && store.settings?.accommodation_enabled) {
          cards.set("stay", { label: T("Accommodation follow-up"), node: stayProgress() });
        }
        if (showInvites && can("other") && store.settings?.other_enabled !== false) {
          const label = T("Tasks");
          summary("tasks", "overviewTasks", label, "task_done", "tasksTotal", "overviewTaskCounts");
          const block = cards.get("tasks").node;
          const heading = block.querySelector("h3"), rows = block.querySelector(".invite-stat-rows");
          const open = R.dom("button", { type: "button", class: "task-overview-link" });
          open.append(...heading.childNodes);
          open.onclick = () => openTasks({ sessionId: currentSessionId });
          const toggleRows = R.dom("button", { type: "button", class: "task-overview-toggle" });
          toggleRows.append(icon("disclosure"));
          toggleRows.setAttribute("aria-label", label + " · " + T("Breakdown"));
          toggleRows.setAttribute("aria-controls", rows.id);
          const expand = value => {
            tasksExpanded = value;
            block.dataset.expanded = String(value);
            toggleRows.setAttribute("aria-expanded", String(value));
          };
          expand(tasksExpanded);
          toggleRows.onclick = () => expand(!tasksExpanded);
          heading.append(open, toggleRows);
          for (const [filter, text] of tasks.filters) {
            const button = countLink(text, "task_" + filter);
            button.dataset.taskFilter = filter;
            button.onclick = () => openTasks({ sessionId: currentSessionId, filter });
            rows.append(button);
          }
        }
        setOverviewCards([...cards].map(([id, { label }]) => ({ id, label })));
        const primary = [], dimensions = [], details = [], labels = [];
        const layout = window.RSVP_ADMIN_PREFERENCES.overviewLayout;
        for (const { id, shown } of layout) {
          const card = cards.get(id);
          if (shown && card) {
            card.node.dataset.overviewCard = id;
            if (card.detail || id === "tasks" || id === "stay" || !showInvites) primary.push(card.node);
            else {
              dimensions.push(card.node);
              labels.push(card.label);
            }
            if (card.detail) details.push(card.detail);
          }
        }
        $("overviewProgress").replaceChildren(...primary);
        $("overviewDimensions").replaceChildren(...dimensions);
        $("overviewDetails").replaceChildren(...details);
        $("overviewBreakdownLabels").textContent = labels.join(" · ");
        $("overviewPanel").hidden = !primary.length && !dimensions.length;
        $("overviewPanelTitle").textContent = T("Overview");
        const totals = $("inviteOverviewTotals");
        totals.replaceChildren();
        if (showHouseholds) totals.append(metric("households", "span"), " ", metric("householdLabel", null), " · ",
          metric("guests", "span"), " ", metric("guestLabel", null));
        if (!showInvites) refreshCounts();
        let hint = $("overviewAccessSummary");
        if (!hint) {
          hint = R.dom("p", { class: "panel", id: "overviewAccessSummary" });
          $("overviewPanel").after(hint);
        }
        hint.textContent = T("Use the available tabs to open the sections you can access.");
        hint.classList.toggle("hidden", cards.size > 0);
      }
      return { render, refreshCounts, refreshTasks };
    },
  };
})();
