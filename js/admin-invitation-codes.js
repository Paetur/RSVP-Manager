// Full-administrator history. Only an explicit reveal requests an unmasked code.
(function () {
  "use strict";
  function create({ R, T, active, logDateBoundary, logTime, contactMethodLabel, openHousehold }) {
    const $ = R.byId, dom = R.dom;
    const form = $("codeFilters"), rows = $("codeRows"), more = $("codeMore");
    const message = $("codeMessage"), status = $("codeStatus"), search = $("codeSearch");
    const dates = window.RSVP_ADMIN_LOG_DATES;
    const rpc = "admin_invitation_code_history";
    let generation = 0, applied = null, entries = [], revealed = null, maskedSearch = null;

    function labels() {
      return {
        all: T("All"),
        active: T("Current"),
        archived: T("Archived"),
        deleted: T("Deleted"),
        replaced: T("interface.messages.code_history_replaced"),
        retired: T("interface.messages.code_history_retired"),
        unknown: T("Unknown"),
      };
    }
    function refreshLabels() {
      const selected = status.value || "all";
      status.replaceChildren(...Object.entries(labels()).map(([value, label]) => dom("option", { value }, label)));
      status.value = selected;
      if (entries.length && active()) render();
    }

    function conceal() {
      revealed?.mask();
      revealed = null;
    }
    function codeActions(details, entry, code) {
      const actions = dom("div", { class: "code-actions" });
      const reveal = dom("button", { type: "button", class: "btn secondary" });
      const feedback = dom("span", { class: "micro" });
      feedback.setAttribute("role", "status");
      const mask = () => {
        code.textContent = entry.masked_code;
        reveal.textContent = T("interface.messages.code_history_reveal");
        reveal.disabled = false;
      };
      mask();
      code.setAttribute("aria-live", "polite");
      details.addEventListener("toggle", () => {
        if (!details.open && revealed?.details === details) conceal();
      });
      reveal.addEventListener("click", async () => {
        if (!active() || !details.open) return;
        const hide = revealed?.details === details;
        conceal();
        if (hide) return;
        const request = { details, mask };
        revealed = request;
        reveal.disabled = true;
        feedback.textContent = "";
        const { data, error } = await R.adminRpc(rpc, { p_reveal: entry.id });
        if (revealed !== request) return;
        if (!active() || !details.open || !details.isConnected) return conceal();
        const result = data?.entries?.find(item => item.id === entry.id);
        if (error || !result?.code) {
          conceal();
          feedback.textContent = error ? R.safeError(error) : T("The server returned an unreadable response.");
          return;
        }
        code.textContent = result.code;
        reveal.textContent = T("interface.messages.code_history_hide");
        reveal.disabled = false;
      });
      actions.append(reveal);
      if (entry.household_id && ["active", "archived", "deleted"].includes(entry.household_status)) {
        const button = dom("button", { type: "button", class: "btn secondary" },
          entry.household_status === "deleted"
            ? T("interface.messages.code_history_deletion") : T("interface.messages.code_history_household"));
        button.addEventListener("click", () => {
          if (active()) openHousehold(entry.household_id, entry.household_status);
        });
        actions.append(button);
      }
      actions.append(feedback);
      return actions;
    }

    function timeline(entry, states) {
      const pane = dom("div", { class: "log-details" });
      const reasons = {
        archived: T("interface.messages.code_history_archived"),
        deleted: T("interface.messages.code_history_deleted"),
        replaced: states.replaced,
        no_guests: T("interface.messages.code_history_no_guests"),
        other: T("Other"),
      };
      const events = {
        issued: T("interface.messages.code_history_issued"),
        sent: T("Recorded sent"),
        opened: T("Invitation opened"),
        retired: states.retired,
        replaced: states.replaced,
        deleted: reasons.deleted,
      };
      const list = dom("ol", { class: "code-timeline" });
      for (const event of entry.timeline) {
        const row = dom("li");
        const label = [events[event.action] || states.unknown, contactMethodLabel(event.channel)].filter(Boolean);
        row.append(logTime(event.at), dom("strong", {}, label.join(" · ")));
        list.append(row);
      }
      pane.append(list);
      if (entry.status !== "active") {
        pane.append(dom("p", { class: "muted" },
          T("Reason") + " · " + (reasons[entry.reason] || T("Not recorded"))));
      }
      return pane;
    }

    function render() {
      conceal();
      const states = labels();
      const columns = {
        value: T("Invitation code"), household: T("Household"),
        issued: T("interface.messages.code_history_issued"), retired: states.retired, status: T("Status"),
      };
      const heading = dom("div", { class: "code-grid-heading" });
      heading.setAttribute("aria-hidden", "true");
      heading.append(...Object.values(columns).map(label => dom("span", {}, label)));
      rows.replaceChildren(heading);
      for (const entry of entries) {
        const details = dom("details", { class: "log-entry" });
        const summary = dom("summary");
        const code = dom("code");
        const retired = entry.retired_at ? logTime(entry.retired_at)
          : dom("span", {}, entry.status === "active" ? "—" : states.unknown);
        const fields = {
          value: code, household: dom("strong", {}, entry.household_name || states.unknown),
          issued: logTime(entry.issued_at), retired,
          status: dom("span", { class: "tag" }, states[entry.status] || states.unknown),
        };
        for (const [name, field] of Object.entries(fields)) {
          const cell = dom("span", { class: "code-" + name });
          if (name === "status") cell.dataset.state = entry.status;
          const label = ["issued", "retired"].includes(name) ? "code-date-label" : "sr-only";
          cell.append(dom("span", { class: label }, columns[name] + " "), field);
          summary.append(cell);
        }
        const pane = timeline(entry, states);
        pane.append(codeActions(details, entry, code));
        details.append(summary, pane);
        rows.append(details);
      }
      if (!entries.length) rows.replaceChildren(dom("p", { class: "muted" }, T("interface.messages.code_history_empty")));
      $("codeCount").textContent = T("interface.messages.count_entries_shown_newest_first", { count: entries.length });
    }

    function clear() {
      conceal();
      generation++;
      entries = [];
      applied = null;
      maskedSearch = null;
      rows.replaceChildren();
      message.textContent = $("codeCount").textContent = "";
      more.classList.add("hidden");
      more.disabled = $("codeApply").disabled = false;
      form.reset();
    }
    async function load(reset = true) {
      if (!active() || (reset && !form.reportValidity())) return;
      conceal();
      const request = ++generation;
      more.disabled = $("codeApply").disabled = true;
      message.textContent = T("interface.messages.loading_logs");
      try {
        const filters = reset ? {
          p_search: search.value === maskedSearch ? applied.p_search : search.value.trim(),
          p_status: status.value,
          p_from: logDateBoundary(dates.isoValue($("codeFrom"))),
          p_to: logDateBoundary(dates.isoValue($("codeTo")), true),
        } : applied;
        const { data, error } = await R.adminRpc(rpc, {
          ...filters, p_offset: reset ? 0 : entries.length, p_limit: 50,
        });
        if (request !== generation || !active()) return;
        if (error) throw error;
        if (!Array.isArray(data?.entries)) throw Error(T("The server returned an unreadable response."));
        entries = reset ? data.entries : [...entries, ...data.entries];
        applied = filters;
        // Keep the real filter for paging and refresh without leaving a matched code on screen.
        if (reset && search.value.trim() === filters.p_search && /^[A-HJ-NP-Z2-9]{8}$/i.test(filters.p_search)) {
          const masked = "••••" + filters.p_search.slice(-4).toUpperCase();
          if (entries.some(entry => entry.masked_code === masked)) search.value = maskedSearch = masked;
        }
        render();
        more.classList.toggle("hidden", !data.has_more);
        message.textContent = "";
      } catch (error) {
        if (request !== generation || !active()) return;
        if (reset) {
          rows.replaceChildren();
          $("codeCount").textContent = "";
          entries = [];
          more.classList.add("hidden");
        }
        message.textContent = R.safeError(error);
      } finally {
        if (request === generation) more.disabled = $("codeApply").disabled = false;
      }
    }

    refreshLabels();
    dates.attach(form, T);
    search.addEventListener("input", () => { maskedSearch = null; });
    search.addEventListener("focus", () => { if (maskedSearch) search.select(); });
    form.addEventListener("submit", event => {
      event.preventDefault();
      load();
    });
    status.addEventListener("change", () => load());
    more.addEventListener("click", () => load(false));
    $("codeReset").addEventListener("click", () => {
      maskedSearch = null;
      form.reset();
      load();
    });
    document.addEventListener("rsvp:locale-ready", refreshLabels);
    document.addEventListener("rsvp:time-format", refreshLabels);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) conceal();
    });
    return { clear, load };
  }
  window.RSVP_ADMIN_INVITATION_CODES = { create };
})();
