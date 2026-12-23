// Read-only reference; insertion remains scoped to the editor's token contract.
(function () {
  "use strict";
  function render({ R, T, iconAction, actionGlyph }) {
    const host = R.byId("placeholderReference"); host.replaceChildren();
    const labels = {
      event_name: T("Event name"),
      event_date: T("Event date"),
      event_time: T("Event time"),
      event_timezone: T("Event timezone"),
      organizer_name: T("Organizer name"),
      organizer_email: T("Organizer email"),
      organizer_phone: T("Organizer phone"),
      rsvp_deadline: T("RSVP deadline"),
      food_deadline: T("Food deadline"),
      food_stage: T("Food stage"),
      household_name: T("Household name"),
      guest_names: T("Guest names"),
      guest_count: T("Guest count"),
      invited_sessions: T("Invited sessions"),
      invited_venues: T("Invited venues"),
      invitation_link: T("Invitation link"),
      rsvp_status: T("RSVP status"),
      unanswered_guest_count: T("Unanswered guest count"),
      venue_name: T("Venue name"),
      venue_address: T("Venue address"),
      venue_map_link: T("Venue map link"),
      session_name: T("Session name"),
      session_date: T("Session date"),
      session_start: T("Session start"),
      session_end: T("Session end"),
      session_timezone: T("Session timezone"),
      contact_salutation: T("Invitation salutation"),
    };
    const entries = Object.values(window.RSVP_PLACEHOLDERS.groups).flat().map(name => ["{" + name + "}", labels[name]]);
    entries.push(["{rsvp_deadline:+5}", T("Five days after the RSVP deadline")], ["{rsvp_deadline:-2}", T("Two days before the RSVP deadline")]);
    const count = R.dom("span", { class: "placeholder-count micro" }),
      status = R.dom("span", { class: "sr-only" });
    count.setAttribute("aria-live", "polite");
    status.setAttribute("role", "status");

    function renderRow({ token, description }) {
      const row = R.dom("div", { class: "placeholder-reference-row" }),
        label = R.dom("span", { class: "placeholder-label" }, description),
        toggle = R.dom("button", { type: "button", class: "placeholder-disclosure" }, description),
        code = R.dom("code", { id: "placeholder-" + token.slice(1, -1) }, token);
      toggle.setAttribute("aria-controls", code.id);
      toggle.setAttribute("aria-expanded", "false");
      toggle.addEventListener("click", () => {
        const open = toggle.getAttribute("aria-expanded") === "true";
        host.querySelector('.placeholder-disclosure[aria-expanded="true"]')?.setAttribute("aria-expanded", "false");
        if (!open) toggle.setAttribute("aria-expanded", "true");
      });
      const title = T("Copy") + " " + token;
      let feedback;
      const copy = iconAction("copy", title, async () => {
        status.textContent = "";
        try {
          await navigator.clipboard.writeText(token);
        } catch (_) {
          // Some browsers block the clipboard. Keep manual copying available.
          let input = row.querySelector("input");
          if (!input) {
            input = R.dom("input", { value: token });
            input.readOnly = true;
            input.setAttribute("aria-label", title);
            row.append(input);
          }
          input.focus();
          input.select();
          return;
        }
        row.querySelector("input")?.remove();
        clearTimeout(feedback);
        copy.replaceChildren(actionGlyph("save"));
        copy.classList.add("copied");
        status.textContent = T("Copied") + " " + token;
        feedback = setTimeout(() => {
          copy.replaceChildren(actionGlyph("copy"));
          copy.classList.remove("copied");
        }, 1500);
      });
      row.append(label, toggle, code, copy);
      return row;
    }
    const browser = window.RSVP_PLACEHOLDER_HELP.browser({
      R, T, entries, renderRow, className: "placeholder-reference-browser",
      onFilter(shown, total) {
        count.replaceChildren(shown + " / " + total, R.dom("span", {}, " " + T("Placeholders")));
      },
    });
    const tabs = browser.querySelector('[role="tablist"]');
    tabs.className = "translation-tabs section-tabs";
    browser.classList.add("panel", "section-pane");
    const tools = R.dom("div", { class: "placeholder-tools" }),
      search = R.dom("div", { class: "placeholder-search" }),
      help = R.dom("div", { class: "placeholder-guidance", id: "placeholderGuidance" }),
      info = iconAction("info", T("Information") + " · " + T("Placeholders"));
    info.setAttribute("aria-controls", help.id);
    info.setAttribute("aria-expanded", "false");
    help.hidden = true;
    info.addEventListener("click", () => {
      help.hidden = !help.hidden;
      info.setAttribute("aria-expanded", String(!help.hidden));
    });
    help.append(
      R.dom("p", { class: "micro" }, T("Use the {…} button beside an editor to insert a supported placeholder.")),
      R.dom("p", { class: "micro" }, T("Change the offset from −366 to +366 calendar days. Without a deadline, the no-deadline reply is used.")),
      R.dom("p", { class: "micro" }, T("Set an RSVP deadline before sharing an invitation with deadline placeholders.")),
      R.dom("p", { class: "micro" }, T("Other wording fields keep the placeholders of their original phrase.")));
    const field = browser.querySelector('input[type="search"]');
    field.placeholder = T("Search");
    search.append(actionGlyph("search"), field);
    tools.append(search, count, info);
    browser.prepend(tools, help, status);
    host.append(tabs, browser);
  }
  window.RSVP_ADMIN_PLACEHOLDERS = Object.freeze({ render });
})();
