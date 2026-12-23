// The active tree owns its drafts. History panes only render saved or audited records.
(function () {
  "use strict";
  function create({ R, T, getStore, can, adminTime, managementRpc, reload, show, iconAction,
    archiveButton, deleteRecordButton, renderTree, renderDetails, deliverySection, transfer, directoryTabs, householdCount,
    openHierarchyEditor, addHousehold }) {
    const $ = R.byId;
    const tabs = [...$("householdTabs").querySelectorAll("[data-directory]")];
    const search = $("householdSearch");
    const order = $("householdOrder");
    const rows = $("householdRows"), groupTabs = $("householdGroupTabs");
    const groupNav = directoryTabs(groupTabs, rows, "Top-level groups", householdCount, selectGroup);
    const tools = $("householdGroupTools"), addTools = $("householdAddTools");
    let groups = [], activeGroup = null;

    // Relational groups are siblings under a top-level group. Only a new
    // household also inherits the clicked row's relational group.
    function addMenu(group, relationId = "", toolbar = false) {
      const household = T("interface.messages.add_household"), relation = T("Add group");
      const add = iconAction("add", household + " / " + relation, null, false, "edit-only");
      add.setAttribute("aria-haspopup", "dialog");
      if (toolbar) {
        add.id = "householdAdd";
        add.className = "small-tool edit-only";
      } else {
        add.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
        });
      }
      const choices = R.dom("div", { class: "household-add-options" });
      let target = group || groups[0];
      if (!group && groups.length > 1) {
        const label = R.dom("label", {}, T("Top-level group"));
        const picker = R.dom("select");
        for (const entry of groups) picker.append(R.dom("option", { value: entry.id }, entry.label));
        picker.addEventListener("change", () => { target = groups[picker.selectedIndex]; });
        label.append(picker);
        choices.append(label);
      }
      function option(text, run) {
        const action = R.dom("button", { type: "button", class: "btn secondary" }, text);
        action.addEventListener("click", () => {
          R.closePopups(true);
          if (selected === "active" && can("households", "edit") && groups.includes(target)) run();
        });
        choices.append(action);
      }
      option(household, () => addHousehold(add, { planning_group_id: target.id, relation_group_id: relationId || null }));
      option(relation, () => {
        // A search can leave the selected tab without a matching tree.
        if (!target.body) {
          target.body = R.dom("div");
          rows.prepend(target.body);
        }
        openHierarchyEditor(target.body, "relation:new:" + target.id,
          T("interface.messages.relation_group") + " · " + target.label, "",
          name => managementRpc("admin_manage_relation_group", {
            p_action: "save", p_name: name, p_planning_group_id: target.id,
          }));
      });
      return R.iconPopup(add, choices);
    }
    function selectGroup(id) {
      R.closePopups();
      // Reuse the tree and its editors. A focused group needs neither a duplicate
      // heading nor a second set of actions for the same group.
      const previous = groups.find(group => group.id === activeGroup);
      if (previous?.section) {
        previous.heading.append(previous.actions);
        previous.section.append(previous.body);
      }
      const current = groups.length > 1 && groups.find(group => group.id === id);
      activeGroup = current?.id ?? null;
      for (const group of groups) {
        if (group.section) group.section.hidden = !!current;
        else if (group.body) group.body.hidden = !!current && group !== current;
      }
      tools.hidden = !current?.section || !can("settings", "edit");
      addTools.replaceChildren();
      if (groups.length && can("households", "edit")) addTools.append(addMenu(current, "", true));
      if (current?.section) {
        rows.append(current.body);
        tools.append(current.actions);
      }
      rows.querySelector(":scope > .muted")?.remove();
      if (current ? !current.section : !rows.children.length)
        rows.append(R.dom("p", { class: "muted" }, T("interface.messages.no_matching_households")));
      groupNav.select(activeGroup);
    }
    function renderGroups(entries) {
      groups = entries;
      tools.replaceChildren();
      $("householdGroupBar").hidden = groups.length < 2;
      groupNav.render(groups.length > 1 ? groups : []);
      selectGroup(activeGroup);
    }
    order.addEventListener("click", () => {
      if (selected !== "active" || !can("households", "edit")) return;
      const visible = $("householdRows").classList.toggle("show-order");
      order.setAttribute("aria-pressed", String(visible));
    });
    let selected = "active", deleted = null, loading = null, failure = "", generation = 0, previewVersion = 0;
    const pane = () => $(tabs.find(t => t.dataset.directory === selected).getAttribute("aria-controls"));
    const guestName = guest => [guest.first_name, guest.last_name].filter(Boolean).join(" ");
    const matches = names => names.join(" ").toLowerCase().includes(search.value.trim().toLowerCase());
    function counts() {
      const rows = getStore().households;
      const archived = rows.filter(h => h.archived_at).length;
      const labels = [T("Active"), T("Archived"), T("Deleted"), T("Import/Export")];
      const totals = [rows.length - archived, archived, deleted?.length];
      tabs.forEach((button, i) => {
        button.textContent = labels[i] + (totals[i] == null ? "" : " (" + totals[i] + ")");
      });
      $("householdsDeleted").disabled = !can("full");
      $("householdsDeleted").title = can("full") ? "" : T("Full administrator");
      $("householdsTransfer").disabled = !can("households", "edit");
    }
    function clear({ resetGroup = false } = {}) {
      if (resetGroup) activeGroup = null;
      generation++;
      previewVersion++;
      deleted = loading = null;
      failure = "";
      $("deletedRows").replaceChildren();
      transfer.clear();
    }
    function loadDeleted() {
      if (deleted || loading || !can("full")) return loading;
      const current = ++generation;
      failure = "";
      loading = managementRpc("admin_deleted_households", {}).then(rows => {
        if (generation !== current || !can("full")) return;
        if (!Array.isArray(rows)) throw Error(T("The server returned an unreadable response."));
        deleted = rows;
      }).catch(error => {
        if (generation === current) failure = R.safeError(error);
      }).finally(() => {
        if (generation !== current) return;
        loading = null;
        counts();
        if (selected === "deleted") renderDeleted();
      });
      return loading;
    }
    function card(host, record, meta) {
      const item = R.dom("details", { class: "household-history-row" });
      item.dataset.householdId = record.id;
      const title = R.dom("summary");
      title.append(R.dom("strong", {}, R.householdName(record) || T("interface.messages.unnamed_household")),
        R.dom("small", { class: "muted" }, meta));
      item.append(title);
      host.append(item);
      return item;
    }
    function renderDeleted() {
      const box = $("deletedRows");
      box.replaceChildren();
      if (!can("full")) return;
      if (!deleted) {
        box.append(R.dom("p", { class: "micro" }, failure || T("interface.messages.loading_event_data")));
        if (failure) {
          const retry = R.dom("button", { type: "button", class: "btn secondary" }, T("Retry"));
          retry.addEventListener("click", () => { loadDeleted(); renderDeleted(); });
          box.append(retry);
        }
        return;
      }
      box.append(R.dom("p", { class: "micro" }, T("interface.messages.households_deletion_log")));
      for (const row of deleted) {
        if (!matches([R.householdName(row), ...row.guests, row.actor])) continue;
        const item = card(box, row, [adminTime(row.deleted_at), row.actor].filter(Boolean).join(" · "));
        if (row.guests.length) item.append(R.dom("p", {}, row.guests.join(" · ")));
        item.append(R.dom("p", { class: "micro" }, T("Issued-code reservations") + " · " + row.codes));
      }
      if (!box.querySelector("details")) box.append(R.dom("p", { class: "muted" }, T("No matching households.")));
    }
    function renderArchived() {
      const box = $("archivedRows"), store = getStore();
      box.replaceChildren();
      const separate = R.dom("section", { class: "household-independent-records" });
      separate.append(R.dom("h3", {}, T("interface.messages.households_individual_archive")));
      for (const h of store.households) {
        const guests = store.guests.filter(g => g.household_id === h.id && (h.archived_at || g.archived_at));
        const contacts = store.contacts.filter(c => c.household_id === h.id && (h.archived_at || c.archived_at));
        if (!h.archived_at && !guests.length && !contacts.length) continue;
        if (!matches([R.householdName(h), ...guests.map(guestName), ...contacts.map(c => c.contact_name)])) continue;
        const item = card(h.archived_at ? box : separate, h, h.archived_at
          ? adminTime(h.archived_at) + " · " + T(guests.length === 1 ? "{count} guest" : "{count} guests", { count: guests.length })
          : T("Active"));
        if (h.archived_at) item.append(renderDetails(h, guests));
        for (const person of [...guests, ...contacts]) {
          const guest = guests.includes(person);
          const line = R.dom("div", { class: "household-history-person" });
          const name = guest ? guestName(person) : [person.contact_name, person.contact_value].filter(Boolean).join(" · ");
          line.append(R.dom("span", {}, name), R.dom("small", { class: "muted" },
            [guest ? T("Guest") : T("Contact"), person.archived_at && adminTime(person.archived_at)].filter(Boolean).join(" · ")));
          if (!h.archived_at && can("households", "edit")) {
            if (guest) line.dataset.guestId = person.id;
            line.append(archiveButton(guest ? "guests" : "household_contacts", person));
            if (guest) line.append(deleteRecordButton("guests", person));
          }
          item.append(line);
        }
        if (h.archived_at && can("invites") && store.queue.some(q => q.household_id === h.id))
          item.append(deliverySection(h, { historyOnly: true }));
        if (h.archived_at && can("households", "edit")) {
          const actions = R.dom("div", { class: "form-actions" });
          const restore = archiveButton("households", h);
          restore.className = "btn secondary";
          restore.replaceChildren(T("Restore"));
          const remove = iconAction("delete", T("Delete archived household"), () => preview(h, remove), false, "danger");
          remove.dataset.iconOnly = "true";
          actions.append(restore, remove);
          item.append(actions);
        }
      }
      if (separate.childElementCount > 1) box.append(separate);
      if (!box.children.length) box.append(R.dom("p", { class: "muted" }, T("No matching households.")));
    }
    function select(name) {
      if (name === "deleted" && !can("full")) name = "active";
      if (name === "transfer" && !can("households", "edit")) name = "active";
      previewVersion++;
      selected = name;
      for (const button of tabs) {
        const active = button.dataset.directory === selected;
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", String(active));
        button.tabIndex = active ? 0 : -1;
        $(button.getAttribute("aria-controls")).hidden = !active;
      }
      $("householdView").hidden = name !== "active";
      $("householdTools").hidden = name === "transfer";
      addTools.hidden = order.hidden = name !== "active" || !can("households", "edit");
      if (name === "transfer") transfer.open();
      if (name === "archived") renderArchived();
      if (name === "deleted") { if (!failure) loadDeleted(); renderDeleted(); }
      if (name === "active" && $("householdRows").dataset.search !== search.value) renderTree();
    }
    function refresh(visible) {
      clear();
      $("archivedRows").replaceChildren();
      counts();
      select(selected);
      if (visible) loadDeleted();
      const dialog = window.RSVP_POPUPS.get("household-delete");
      if (dialog && (!can("households", "edit") ||
          !getStore().households.some(h => h.id === dialog.dataset.householdId &&
            !!h.archived_at === (dialog.dataset.directory === "archived")))) dialog.close();
    }
    async function reveal(id, status) {
      const existing = getStore().households.find(h => h.id === id);
      search.value = "";
      select(existing ? existing.archived_at ? "archived" : "active" : status);
      if (selected === "active" && activeGroup && existing?.planning_group_id !== activeGroup)
        selectGroup(existing?.planning_group_id);
      if (selected === "deleted") {
        await loading;
        if (selected !== "deleted" || !can("full") || failure) return;
      }
      const target = pane().querySelector('[data-household-id="' + CSS.escape(id) + '"]');
      if (!target) return show(T("No matching households."), "error");
      for (let current = target; current; current = current.parentElement)
        if (current.tagName === "DETAILS") current.open = true;
      target.querySelector("summary").focus({ preventScroll: true });
      target.scrollIntoView({ block: "center" });
    }
    async function preview(h, trigger, form = null) {
      const version = ++previewVersion;
      const directory = h.archived_at ? "archived" : "active";
      const editor = form?.closest("dialog");
      const changed = () => form && (!editor?.open || form.hasCleanSaveChanges() || form.getAttribute("aria-busy") === "true");
      const params = { p_household_id: h.id };
      const result = await managementRpc("admin_preview_household_delete", params);
      if (version !== previewVersion || selected !== directory || changed() || !trigger.getClientRects().length ||
          window.RSVP_POPUPS.get("household-delete") || !can("households", "edit") || result?.household_id !== h.id) return;
      if (result.archived !== !!h.archived_at)
        throw Error(T("This record changed since you opened it. Refresh to review the latest version."));
      const dialog = window.RSVP_POPUPS.create("household-delete", { class: "admin-confirmation household-delete" }, trigger);
      dialog.dataset.householdId = h.id;
      dialog.dataset.directory = directory;
      dialog.setAttribute("aria-labelledby", "householdDeleteTitle");
      const allowed = result.can_delete && !!result.state && !Object.keys(result.blockers).length;
      const heading = R.dom("h2", { id: "householdDeleteTitle" }, R.householdName(result));
      const breakdown = R.dom("dl");
      function line(label, count) {
        breakdown.append(R.dom("dt", {}, label), R.dom("dd", {}, count));
      }
      dialog.append(heading, R.dom("p", {}, allowed ? T("interface.messages.households_delete_question")
        : T("interface.messages.households_delete_blocked")), breakdown);
      const actions = R.dom("div", { class: "form-actions" });
      const cancel = R.dom("button", { type: "button", class: "btn secondary" }, T(allowed ? "Cancel" : "Close"));
      cancel.autofocus = true;
      cancel.addEventListener("click", () => dialog.close());
      actions.append(cancel);
      if (allowed) {
        line(T("Guests"), result.guests);
        line(T("Contacts"), result.contacts);
        line(T("interface.messages.households_assignments"), result.assignments);
        dialog.append(R.dom("strong", { class: "household-retained" }, T("Issued-code reservations") + " · " + result.codes),
          R.dom("p", { class: "micro" }, T("interface.messages.households_delete_retained")));
        const apply = R.dom("button", { class: "btn danger", type: "button" }, result.guests
          ? T("interface.messages.households_delete_all") : T("Delete household"));
        window.RSVP_INLINE.markAction(apply, "delete");
        const feedback = R.dom("p", { class: "form-feedback" });
        feedback.setAttribute("role", "alert");
        feedback.dataset.state = "error";
        dialog.append(feedback);
        apply.addEventListener("click", async () => {
          if (apply.disabled || !can("households", "edit")) return;
          if (changed()) return dialog.close();
          apply.disabled = cancel.disabled = true;
          actions.setAttribute("aria-busy", "true");
          try {
            await managementRpc("admin_delete_household_with_guests", { ...params, p_expected_state: result.state });
            dialog.close();
            if (editor?.open) editor.close();
            if (await reload()) {
              show(T("Record deleted."), "success");
              $(h.archived_at ? "householdsArchived" : "householdsActive").focus({ preventScroll: true });
            }
          } catch (error) {
            feedback.textContent = T(R.safeError(error));
            cancel.disabled = false;
            cancel.textContent = T("Close");
            cancel.focus();
          } finally { actions.removeAttribute("aria-busy"); }
        });
        actions.append(apply);
      } else {
        const labels = {
          child_households: "Child households", external_contacts: "Contacts in other households",
          rsvp_history: "RSVP history", food: "Food commitments and answers", invitations: "Invitation records",
          visits: "Invitation opens", accommodation: "Accommodation", photos: "Photos", comments: "Photo comments",
        };
        for (const [key, count] of Object.entries(result.blockers)) line(T(labels[key] || "Other"), count);
      }
      dialog.append(actions);
      $("adminApp").append(dialog);
      dialog.openInline();
      cancel.focus();
    }
    for (const button of tabs) button.addEventListener("click", () => select(button.dataset.directory));
    search.addEventListener("input", () => select(selected));
    return { refresh, loadDeleted, reveal, pane, clear, preview, renderGroups, addMenu, activeGroup: () => activeGroup };
  }
  window.RSVP_ADMIN_HOUSEHOLD_RECORDS = { create };
})();
