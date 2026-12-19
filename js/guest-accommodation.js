// Keep venue drafts here. The main response review owns submission.
(function () {
  "use strict";
  function create({ R, host, t, translated, getLanguage, currentRsvpResponse, canAnswer, onChange }) {
    const { dom } = R;
    const summary = host.querySelector("summary");
    const label = summary.querySelector(".guest-completed-label");
    const check = summary.querySelector(".guest-completed-check");
    const count = summary.querySelector(".guest-completed-status");
    const cards = new Map();
    const answers = { yes: "Yes, please", no: "No, thanks", maybe: "Not sure yet" };
    let householdId, collapse, completed, required;

    function updateSummary() {
      const visible = [...cards.values()].filter(item => !item.card.hidden);
      host.classList.toggle("hidden", !visible.length);
      if (!visible.length) {
        completed = undefined;
        return;
      }
      const saved = visible.filter(item => item.complete()).length;
      const done = saved === visible.length;
      label.textContent = t("Accommodation");
      check.classList.toggle("hidden", !done);
      const progress = saved && !done ? t("{count} of {total} saved", { count: saved, total: visible.length }) : "";
      const needed = visible.some(item => item.needsAnswer());
      count.textContent = done ? t("Saved") : needed
        ? [t("Required"), progress].filter(Boolean).join(" · ") : progress || t("Optional");
      // Preserve manual disclosure choices during language changes and RSVP refreshes.
      if (completed !== done) host.open = !collapse || !done;
      completed = done;
    }

    function createCard(id) {
      const card = dom("section", { class: "guest-stay" });
      card.dataset.venueId = id;
      const header = dom("div", { class: "guest-stay-heading" });
      const name = dom("strong");
      const dates = dom("span");
      const status = dom("span");
      status.setAttribute("role", "status");
      header.append(name, dates, status);
      const form = dom("div", { class: "guest-stay-options" });
      const question = dom("h3", { id: "stay-question-" + id });
      const help = dom("p", { class: "muted small" });
      const choices = dom("div", { class: "food-interest-choices" });
      choices.setAttribute("role", "group");
      choices.setAttribute("aria-labelledby", question.id);
      const warning = dom("p", { class: "notice hidden", id: "stay-missing-" + id, role: "alert" });
      const fields = dom("fieldset", { class: "guest-stay-fields" });
      const people = dom("input", { name: "people", type: "number", min: 1, max: 100 });
      people.required = true;
      const arrival = dom("input", { name: "arrival", type: "date", max: "9999-12-31" });
      const departure = dom("input", { name: "departure", type: "date", max: "9999-12-31" });
      const notes = dom("textarea", { name: "notes" });
      notes.rows = 2;
      notes.maxLength = 1000;
      const labels = [
        [people, "Number of people"], [arrival, "Arrival (optional)"],
        [departure, "Departure (optional)"], [notes, "Accommodation needs or comments (optional)"],
      ].map(([input, text]) => {
        const label = dom("label"), caption = dom("span");
        label.append(caption, input);
        fields.append(label);
        return { caption, text };
      });
      form.append(question, help, choices, warning, fields);
      card.append(header, form);
      let source, sessions, saved, interest, mayAttend, attending;
      const needsAnswer = () => required && mayAttend && !interest;
      const buttons = Object.keys(answers).map(value => {
        const button = dom("button", { type: "button", value, class: "food-interest-choice guest-response" });
        button.addEventListener("click", () => {
          // An optional choice can be cleared again before submitting.
          interest = interest === value ? saved.interest ?? null : value;
          edit();
        });
        choices.append(button);
        return button;
      });

      function changed() {
        return interest !== (saved.interest ?? null) || (interest === "yes" &&
          (people.value !== String(saved.people ?? "") || arrival.value !== (saved.arrival || "") ||
           departure.value !== (saved.departure || "") || notes.value.trim() !== (saved.notes || "")));
      }
      function update() {
        for (const button of buttons) {
          button.textContent = t(answers[button.value]);
          button.setAttribute("aria-pressed", String(interest === button.value));
        }
        fields.hidden = interest !== "yes";
        fields.disabled = fields.hidden;
        departure.setCustomValidity(arrival.value && departure.value && departure.value <= arrival.value
          ? t("Choose a departure date after your arrival.") : "");
        status.textContent = changed() || !interest ? "" : "✓ " + t(answers[interest]);
      }
      function reset(row) {
        saved = row;
        interest = row.interest ?? null;
        people.value = row.people ?? "";
        arrival.value = row.arrival || "";
        departure.value = row.departure || "";
        notes.value = row.notes || "";
        update();
      }
      function clearWarning() {
        R.showStatus(warning, "");
        buttons[0].removeAttribute("aria-describedby");
      }
      function edit() {
        clearWarning();
        update();
        updateSummary();
        onChange();
      }
      form.addEventListener("input", edit);
      function draft() {
        if (card.hidden || !interest || !changed()) return null;
        const values = { venue_id: id, interest, expected_revision: saved.revision ?? null };
        if (interest === "yes") Object.assign(values, {
          people: Number(people.value), arrival: arrival.value || null,
          departure: departure.value || null, notes: notes.value.trim() || null,
        });
        return values;
      }
      function validate(withRsvp) {
        if (card.hidden) return true;
        if (withRsvp && attending && needsAnswer()) {
          host.open = true;
          R.showStatus(warning, t("Choose an accommodation answer for this venue."), "warning");
          buttons[0].setAttribute("aria-describedby", warning.id);
          buttons[0].focus();
          choices.scrollIntoView({ block: "center", behavior: "instant" });
          return false;
        }
        if (!draft()) return true;
        const invalid = form.querySelector("input:invalid, textarea:invalid");
        if (!invalid) return true;
        host.open = true;
        invalid.focus();
        invalid.reportValidity();
        return false;
      }
      function review(values) {
        const item = dom("div", { class: "guest-stay-review" });
        item.append(dom("strong", {}, name.textContent), dom("span", {}, t(answers[values.interest])));
        if (values.interest === "yes") {
          const details = [people, arrival, departure, notes].map(input => values[input.name]);
          details.forEach((value, i) => {
            if (!value) return;
            if (i === 1 || i === 2) value = R.formatDate(value, getLanguage(), "UTC", { dateStyle: "medium" });
            const row = dom("div", { class: "small" });
            row.append(dom("span", { class: "muted" }, t(labels[i].text)), dom("span", {}, String(value)));
            item.append(row);
          });
        }
        return item;
      }
      function attendance(response) {
        // Temporarily hiding a draft must not erase its dates, notes or revision.
        const available = sessions.filter(({ guests }) =>
          guests.some(([, link]) => response(link) !== "declined"));
        card.hidden = !available.length;
        const replies = available.flatMap(entry => entry.guests)
          .filter(([, link]) => canAnswer(link)).map(([, link]) => response(link));
        mayAttend = replies.some(reply => reply !== "declined");
        attending = replies.includes("attending");
        if (!attending || !needsAnswer()) clearWarning();
        else if (!warning.classList.contains("hidden"))
          R.showStatus(warning, t("Choose an accommodation answer for this venue."), "warning");
        const days = new Set(available.map(entry => entry.first).filter(Boolean));
        dates.textContent = [...days].sort().map(date => R.formatDate(date, getLanguage(), "UTC",
          { dateStyle: "medium" })).join(" · ");
      }
      function sync(venue, entries, row) {
        sessions = entries;
        name.textContent = translated("venue:" + id + ":name", { en: venue.name }) || t("Venue");
        question.textContent = t("Would anyone in your household like help finding somewhere to stay near {venue}?",
          { venue: name.textContent });
        help.textContent = t("Asking for help doesn’t reserve a room.");
        for (const { caption, text } of labels) caption.textContent = t(text);
        // A language change or a second RSVP must not replace another venue's draft.
        if (!saved || (row !== source && !changed())) reset(row);
        else update();
        source = row;
      }
      return { card, sync, attendance, draft, validate, review, reset, needsAnswer,
        saved: () => !!saved.interest, complete: () => !!saved.interest && !changed() };
    }
    function refreshAttendance() {
      if (cards.size) {
        const response = currentRsvpResponse();
        for (const item of cards.values()) item.attendance(response);
      }
      updateSummary();
    }
    function render(invitation, event, schedule) {
      if (householdId !== invitation.household?.id) {
        for (const { card } of cards.values()) card.remove();
        cards.clear();
        householdId = invitation.household?.id;
        completed = undefined;
      }
      const rows = new Map((invitation.accommodation || []).map(row => [row.venue_id, row]));
      const venues = new Map();
      collapse = event?.collapse_completed_responses === true;
      required = event?.accommodation_required === true && invitation.household?.rsvp_state !== "locked";
      if (event?.accommodation_enabled) {
        for (const entry of schedule) {
          const { venue } = entry;
          // Both household previews and live invitations use the server's access list.
          if (!venue?.accommodation_enabled || !rows.has(venue.id)) continue;
          if (!venues.has(venue.id)) venues.set(venue.id, []);
          venues.get(venue.id).push(entry);
        }
      }
      for (const [id, { card }] of cards) {
        if (!venues.has(id)) {
          card.remove();
          cards.delete(id);
        }
      }
      for (const [id, entries] of venues) {
        if (!cards.has(id)) cards.set(id, createCard(id));
        const { card, sync } = cards.get(id);
        sync(entries[0].venue, entries, rows.get(id));
        host.append(card);
      }
      refreshAttendance();
    }
    function drafts() {
      return [...cards.values()].map(item => item.draft()).filter(Boolean);
    }
    function validate(withRsvp) {
      return [...cards.values()].every(item => item.validate(withRsvp));
    }
    // Keep saved questions in place when a guest reopens one to edit it.
    function inInvitation() {
      return collapse && completed !== undefined && [...cards.values()].every(item => item.card.hidden || item.saved());
    }
    function review(changes) {
      const preview = R.byId("accommodationPreview");
      preview.classList.toggle("hidden", !changes.length);
      R.byId("accommodationPreviewTitle").textContent = t("Accommodation");
      R.byId("accommodationReviewRows").replaceChildren(...changes.map(row => cards.get(row.venue_id).review(row)));
    }
    function accept(changes, rows) {
      const byId = new Map(rows.map(row => [row.venue_id, row]));
      for (const row of changes) cards.get(row.venue_id)?.reset(byId.get(row.venue_id));
      updateSummary();
    }
    return { render, refreshAttendance, drafts, validate, review, accept, inInvitation,
      visible: () => !host.classList.contains("hidden") };
  }
  window.RSVP_GUEST_ACCOMMODATION = { create };
})();
