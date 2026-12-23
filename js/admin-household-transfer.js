// Guest lists carry people and their contacts. Event configuration belongs to Backup.
(function () {
  "use strict";
  function create({ R, T, can, getStore, languages, groupLabel, actionGlyph, managementRpc, reload, show }) {
    const files = window.RSVP_HOUSEHOLD_TRANSFER;
    const host = R.byId("householdTransfer");
    const el = R.dom;
    const allowed = () => can("households", "edit");
    let generation = 0;
    function clear() {
      generation++;
      host.replaceChildren();
    }
    function button(title, action, icon) {
      const b = el("button", { type: "button", class: "btn secondary" }, T(title));
      if (icon) b.prepend(actionGlyph(icon));
      b.addEventListener("click", action);
      return b;
    }
    function picker(title, options, initial) {
      const label = el("label", {}, title);
      const select = el("select");
      for (const [id, text] of options) select.append(el("option", { value: id }, text));
      select.value = initial;
      label.append(select);
      return { label, select };
    }
    function download(name, contents, format) {
      const type = format === "csv" ? "text/csv" : "application/json";
      R.dl(name + "." + format, contents, type + ";charset=utf-8");
    }
    function fileError(error) {
      if (error.code === "limit") return T("Use up to 500 households, 5,000 guests and contacts, and 2 MB per file.");
      if (error.code === "links") return T("Check the household and guest references in the file.");
      return T("Invalid household import.");
    }
    function open() {
      if (host.childElementCount || !allowed()) return;
      const modes = el("div", { class: "transfer-modes" });
      const load = button("Import", () => switchTo(true), "upload");
      const save = button("Export", () => switchTo(false), "download");
      const body = el("div", { class: "transfer-content" });
      const message = el("p", { class: "form-feedback" });
      message.setAttribute("role", "status");
      const help = el("p", { class: "micro" });
      modes.append(load, save);
      host.append(modes, help, body, message);
      function feedback(text = "", state = "info") {
        message.dataset.state = state;
        message.textContent = text;
      }
      function switchTo(importing) {
        const version = ++generation;
        const current = () => version === generation && allowed();
        load.setAttribute("aria-pressed", String(importing));
        save.setAttribute("aria-pressed", String(!importing));
        feedback();
        body.replaceChildren();
        if (importing) {
          help.textContent = T("Add households from CSV or JSON. Existing households and event settings stay unchanged.");
          importPanel(body, feedback, current, () => switchTo(true));
        } else {
          help.textContent = T("Export active households, guests and contacts. Keep the downloaded file private.");
          const store = getStore();
          const ids = new Set(store.households.filter(h => !h.archived_at).map(h => h.id));
          const rows = files.fromStore(store, ids);
          const format = picker(T("File format"), [["json", "JSON"], ["csv", "CSV"]], "json");
          const action = button("Export selected", () => {
            if (!current()) return;
            try {
              const type = format.select.value;
              download("rsvp-households", files.encode(files.subset(rows, selected), type), type);
              feedback();
            } catch (error) { feedback(fileError(error), "error"); }
          }, "download");
          const selected = list(body, rows, new Set(), action, format.label);
        }
      }
      switchTo(true);
    }

    // Only references within the chosen set can be recreated with fresh IDs.
    function list(body, rows, duplicates, action, extra, previous) {
      const selected = new Set(rows.filter(h => !duplicates.has(h.key) &&
        (!previous || previous.has(h.key))).map(h => h.key));
      const toolbar = el("div", { class: "transfer-toolbar" });
      const filter = el("input", { type: "search", placeholder: T("Search") });
      filter.setAttribute("aria-label", T("Household or guest"));
      const all = el("input", { type: "checkbox" });
      const allLabel = el("label", { class: "checkbox-label" }, T("Select all"));
      allLabel.prepend(all);
      toolbar.append(allLabel, filter);
      const box = el("div", { class: "transfer-list" });
      const empty = el("p", { class: "micro" }, T("No matching households."));
      const footer = el("div", { class: "transfer-footer" });
      const counts = el("strong");
      counts.setAttribute("role", "status");
      footer.append(counts);
      if (extra) footer.append(extra);
      action.classList.remove("secondary");
      footer.append(action);
      const warning = el("p", { class: "micro" }, T("Links to unselected households or guests will be left unassigned."));
      const items = rows.map(h => {
        const duplicate = duplicates.has(h.key);
        const check = el("input", { type: "checkbox", disabled: duplicate });
        check.checked = selected.has(h.key);
        const name = R.householdName(h);
        check.setAttribute("aria-label", name);
        const row = el("label", { class: "transfer-row" });
        const people = el("span");
        people.append(el("strong", {}, name));
        const names = h.guests.map(g => [g.first_name, g.last_name].filter(Boolean).join(" ")).join(", ");
        if (names) people.append(el("small", { class: "muted" }, names));
        const group = [groupLabel(h.planning_group_id), h.relation_group].filter(Boolean).join(" · ");
        row.append(check, people, el("small", { class: "muted" }, group));
        if (duplicate) row.append(el("span", { class: "tag" }, T("Duplicate")));
        else row.append(el("small", {}, h.language?.toUpperCase() || ""));
        box.append(row);
        check.addEventListener("change", () => { toggle(h.key, check.checked); update(); });
        return { row, key: h.key, check, search: [name, names, group].join(" ").toLowerCase() };
      });
      const visible = () => items.filter(i => !i.row.hidden && !i.check.disabled);
      function toggle(key, checked) {
        if (checked) selected.add(key);
        else selected.delete(key);
      }
      function update() {
        const shown = visible();
        const checked = shown.filter(i => i.check.checked).length;
        all.disabled = !shown.length;
        all.checked = checked > 0 && checked === shown.length;
        all.indeterminate = checked > 0 && !all.checked;
        action.disabled = !selected.size;
        empty.hidden = items.some(i => !i.row.hidden);
        const included = rows.filter(h => selected.has(h.key));
        const guests = new Set(included.flatMap(h => h.guests.map(g => g.key)));
        const contacts = included.reduce((sum, h) => sum + h.contacts.length, 0);
        counts.textContent = [T("Selected") + " " + selected.size + " / " + rows.length,
          T("Guests") + " " + guests.size, T("Contacts") + " " + contacts].join(" · ");
        warning.hidden = !included.some(h => (h.parent_key && !selected.has(h.parent_key)) ||
          (h.primary_guest_key && !guests.has(h.primary_guest_key)) ||
          h.contacts.some(c => c.guest_key && !guests.has(c.guest_key)));
      }
      all.addEventListener("change", () => {
        for (const item of visible()) {
          item.check.checked = all.checked;
          toggle(item.key, all.checked);
        }
        update();
      });
      filter.addEventListener("input", () => {
        const term = filter.value.trim().toLowerCase();
        for (const item of items) item.row.hidden = !item.search.includes(term);
        update();
      });
      box.append(empty);
      body.append(toolbar, box, warning, footer);
      update();
      return selected;
    }

    function importPanel(body, feedback, current, reset) {
      const input = el("input", { type: "file" });
      input.accept = ".csv,.json";
      input.hidden = true;
      const pick = button("Choose file", () => input.click(), "upload");
      const template = button("CSV template", () => download("rsvp-households-example", files.template(), "csv"), "download");
      const bar = el("div", { class: "transfer-toolbar" });
      const name = el("strong");
      const cancel = button("Cancel", reset);
      cancel.hidden = true;
      bar.append(input, pick, template, name, cancel);
      const defaults = el("div", { class: "transfer-defaults" });
      const review = el("div");
      body.append(bar, defaults, review);
      let attempt = 0, selection = null;
      input.addEventListener("change", async () => {
        const file = input.files[0];
        if (!file || !current()) return;
        const request = ++attempt;
        selection = null;
        input.value = "";
        name.textContent = file.name;
        cancel.hidden = false;
        template.hidden = true;
        defaults.replaceChildren();
        review.replaceChildren();
        feedback();
        if (file.size > 2 * 1024 * 1024) return feedback(fileError({ code: "limit" }), "error");
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
          if (!current() || request !== attempt) return;
          const format = file.name.split(".").pop().toLowerCase();
          const source = files.parse(text, format);
          const resolve = mappings(source, defaults);
          defaults.onchange = () => check(resolve);
          check(resolve);
        } catch (error) {
          if (current() && request === attempt) feedback(fileError(error), "error");
        }
      });

      async function check(resolve) {
        const request = ++attempt;
        const valid = () => current() && request === attempt;
        review.replaceChildren();
        feedback(T("Checking households…"));
        const { rows, ungrouped } = resolve();
        const rpc = (batch, apply) => managementRpc("admin_import_households", {
          p_households: batch, p_apply: apply,
        });
        try {
          const report = await rpc(rows, false);
          if (!valid()) return;
          if (!Array.isArray(report?.duplicates) || report.imported !== 0)
            throw Error(T("The server returned an unreadable response."));
          feedback();
          const duplicates = new Set(report.duplicates);
          if (ungrouped) review.append(el("p", { class: "micro" },
            T("Conflicting relational groups are left unassigned.")));
          if (duplicates.size) review.append(el("p", { class: "micro" },
            T("Duplicates skipped · {count}", { count: duplicates.size })));
          const add = button("Import selected", async () => {
            if (!valid() || !selected.size) return;
            const batch = files.subset(rows, selected);
            const prompt = T("Add the selected households ({count}) and their guests? No invitations will be sent.",
              { count: batch.length });
            if (!await window.RSVP_INLINE.confirm(prompt, { action: "Import", trigger: add }) || !valid()) return;
            host.inert = true;
            host.setAttribute("aria-busy", "true");
            feedback(T("Importing households…"));
            try {
              const result = await rpc(batch, true);
              if (!valid()) return;
              if (result?.imported !== batch.length) throw Error(T("The server returned an unreadable response."));
              reset();
              if (await reload()) show(T("Households imported · {count}", { count: batch.length }), "success");
            } catch (error) {
              if (!valid()) return;
              if (error.message === "Household list changed. Review the import again.") await check(resolve);
              if (current()) feedback(T(R.safeError(error)), "error");
            } finally {
              host.inert = false;
              host.removeAttribute("aria-busy");
            }
          }, "upload");
          const selected = list(review, rows, duplicates, add, null, selection);
          selection = selected;
        } catch (error) {
          if (!valid()) return;
          feedback(T(R.safeError(error)), "error");
          review.append(button("Retry", () => check(resolve)));
        }
      }
    }

    function mappings(source, defaults) {
      const store = getStore();
      const groups = store.settings.planning_config.groups.map(g => [g.id, groupLabel(g.id)]);
      const available = languages();
      const known = new Set(groups.map(([id]) => id));
      const enabled = new Set(available.map(([code]) => code));
      const relations = new Map(store.relationGroups.map(g => [g.name, g.planning_group_id]));
      const group = picker(T("Top-level group for unmatched households"), groups, groups[0]?.[0]);
      const language = picker(T("Default language"), available, store.settings.default_language);
      if (source.some(h => !known.has(h.planning_group_id))) defaults.append(group.label);
      const unsupported = code => code && !enabled.has(code);
      if (source.some(h => !enabled.has(h.language) || h.guests.some(g => unsupported(g.language)) ||
          h.contacts.some(c => unsupported(c.language_code)))) defaults.append(language.label);

      return () => {
        const rows = structuredClone(source);
        const targets = new Map();
        let ungrouped = false;
        for (const h of rows) {
          if (!known.has(h.planning_group_id)) h.planning_group_id = group.select.value;
          if (!enabled.has(h.language)) h.language = language.select.value;
          for (const g of h.guests) if (unsupported(g.language)) g.language = language.select.value;
          for (const c of h.contacts) if (unsupported(c.language_code)) c.language_code = language.select.value;
          const name = h.relation_group;
          if (!name) continue;
          if (!targets.has(name)) targets.set(name, new Set());
          targets.get(name).add(h.planning_group_id);
        }
        for (const h of rows) {
          const name = h.relation_group;
          if (!name) continue;
          const scope = relations.get(name);
          if (relations.has(name) ? scope && scope !== h.planning_group_id : targets.get(name).size > 1) {
            h.relation_group = "";
            ungrouped = true;
          }
        }
        return { rows, ungrouped };
      };
    }
    return { open, clear };
  }
  window.RSVP_ADMIN_HOUSEHOLD_TRANSFER = { create };
})();
