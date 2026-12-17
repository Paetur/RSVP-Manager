(function () {
  "use strict";

  function create({ R, T, getStore, can, ordered, disclosure, makeTable, adminTime, managementRpc, reload, iconAction, buildGuestEditor }) {
    const popupKey = "invites-rsvp-editor";
    const guestPopupKey = "invites-rsvp-guest-editor";
    const tr = (key, args) => T(`interface.messages.${key}`, args);
    const responseLabels = {
      attending: "attending",
      declined: "not_attending",
      pending: "pending",
    };
    const responseLabel = (value) => tr(responseLabels[value || "pending"]);
    const foodLabel = (value) => tr(value === true ? "food_interest_yes" : value === false ? "food_interest_no" : "food_interest_unanswered");
    const guestName = (g) => [g.first_name, g.last_name].filter(Boolean).join(" ");
    const guestEditLabel = (name) => tr("edit_guest") + name;
    const action = (label, primary = false, type = "button") =>
      R.dom("button", { type, class: primary ? "btn" : "btn secondary" }, label);

    function attendance(h, store) {
      const sessions = ordered(store.sessions, "name").filter(s => s.is_active);
      const defaults = new Map(store.defaults.filter(a => a.household_id === h.id).map(a => [a.session_id, a.is_invited]));
      const pairs = (items) => new Map(items.map(a => [a.guest_id + ":" + a.session_id, a]));
      const overrides = pairs(store.overrides);
      const responses = pairs(store.responses);
      const settled = new Set();
      const guests = store.guests.filter(g => g.household_id === h.id && !g.archived_at);
      const rows = [];
      const blocked = new Set((store.sessionFood || []).filter(row => row.household_id === h.id && !row.enabled)
        .map(row => row.session_id));
      let hasNonRsvp = false, sharedFood = false;
      for (const guest of guests) {
        for (const session of sessions) {
          const key = guest.id + ":" + session.id;
          if (!(overrides.get(key)?.is_invited ?? defaults.get(session.id))) continue;
          if ((!session.food_mode || session.food_mode === "event") && !blocked.has(session.id)) sharedFood = true;
          if (responses.get(key)?.last_submission_id) settled.add(session.id);
          if (session.requires_rsvp) rows.push({ guest, session, status: responses.get(key)?.rsvp_status || null });
          else hasNonRsvp = true;
        }
      }
      const inherited = sessions.filter(s => defaults.get(s.id));
      return {
        rows, settled, hasGuests: guests.length > 0, hasNonRsvp,
        sharedFood: sharedFood || (!defaults.size && !store.overrides.some(o => guests.some(g => g.id === o.guest_id))),
        inherited: inherited.filter(s => s.requires_rsvp),
        inheritsNonRsvp: inherited.some(s => !s.requires_rsvp),
      };
    }

    function attendanceTable(rows, cell) {
      const table = makeTable([tr("guest"), tr("session"), tr("current_response")],
        rows.map(item => [guestName(item.guest), item.session.name, cell(item)]));
      table.classList.add("rsvp-current-responses");
      return table;
    }

    function control(label, input, className = "rsvp-edit-field") {
      const wrap = R.dom("label", { class: className });
      wrap.append(R.dom("span", {}, label), input);
      return wrap;
    }

    function selectResponse(label, status) {
      const select = R.dom("select");
      select.setAttribute("aria-label", label);
      if (!status) select.append(R.dom("option", { value: "" }, responseLabel(null)));
      for (const value of ["attending", "declined"])
        select.append(R.dom("option", { value }, responseLabel(value)));
      select.value = status || "";
      return select;
    }

    function editableGuest(householdId, guestId) {
      if (!can("invites", "edit") || !can("households", "edit")) return;
      const store = getStore();
      if (!store.households.some(h => h.id === householdId && !h.archived_at)) return;
      return store.guests.find(g => g.id === guestId && g.household_id === householdId && !g.archived_at);
    }

    function openGuest(householdId, guestId, trigger, onSave) {
      const popups = window.RSVP_POPUPS;
      const guest = editableGuest(householdId, guestId);
      if (!guest || !trigger.isConnected || !popups.get(popupKey)?.open || popups.get(guestPopupKey)) return;
      const dialog = popups.create(guestPopupKey, { class: "rsvp-guest-dialog" }, trigger);
      dialog.dataset.householdId = householdId;
      dialog.dataset.guestId = guestId;
      const heading = R.dom("h2", { id: guestPopupKey + "-heading" }, guestEditLabel(guestName(guest)));
      dialog.setAttribute("aria-labelledby", heading.id);
      const form = buildGuestEditor(guest, { close: () => { if (dialog.open) dialog.close(); }, onSave });
      dialog.addEventListener("close", () => window.RSVP_I18N.markClean(form));
      dialog.append(heading, form);
      R.byId("adminApp").append(dialog);
      dialog.openInline();
      form.querySelector("input")?.focus({ preventScroll: true });
    }

    function editForm(h, model, { locked, foodEditable, canAddGuests, hasFoodClaims, canDefaultFood }) {
      const group = R.dom("div", { class: "rsvp-dialog-fields" });
      const fields = [];
      if (model.rows.length) {
        const answers = R.dom("div", { class: "rsvp-edit-attendance" });
        answers.classList.toggle("rsvp-edit-with-guest-actions", canAddGuests);
        const headings = R.dom("div", { class: "rsvp-edit-response rsvp-edit-response-heading" });
        headings.setAttribute("aria-hidden", "true");
        for (const key of ["guest", "session", "current_response"]) headings.append(R.dom("span", {}, tr(key)));
        answers.append(headings);
        for (const { guest, session, status } of model.rows) {
          const name = guestName(guest);
          const select = selectResponse(name + " · " + session.name, status);
          const row = R.dom("div", { class: "rsvp-edit-response" });
          const guestLabel = R.dom("span", { class: "rsvp-response-guest" }, name);
          row.append(guestLabel, R.dom("span", { class: "rsvp-response-session" }, session.name), select);
          let edit;
          if (canAddGuests) {
            edit = iconAction("edit", guestEditLabel(name), () => openGuest(h.id, guest.id, edit, saved => {
              const updated = guestName(saved);
              for (const field of fields) {
                if (field.guestId === guest.id) field.rename(updated);
              }
            }), false, "household-rsvp-guest-edit");
            edit.setAttribute("aria-haspopup", "dialog");
            row.append(edit);
          }
          answers.append(row);
          fields.push({ guestId: guest.id, sessionId: session.id, status, select, rename(updated) {
            guestLabel.textContent = updated;
            select.setAttribute("aria-label", updated + " · " + session.name);
            if (edit) {
              edit.title = guestEditLabel(updated);
              edit.setAttribute("aria-label", edit.title);
            }
          } });
        }
        group.append(answers);
      }
      const previousFood = h.food_interest ?? null;
      let food, foodControl, foodHint;
      if (foodEditable) {
        food = R.dom("select");
        if (previousFood === null) food.append(R.dom("option", { value: "" }, foodLabel(null)));
        food.append(R.dom("option", { value: "true" }, foodLabel(true)));
        food.append(R.dom("option", { value: "false", disabled: hasFoodClaims }, foodLabel(false)));
        food.value = previousFood === null ? "" : String(previousFood);
        foodControl = control(tr("food_interest_reporting"), food);
        group.append(foodControl);
        if (hasFoodClaims) {
          foodHint = R.dom("p", { class: "micro rsvp-form-hint" }, T("food.messages.remove_commitments_before_no"));
          group.append(foodHint);
        }
      }

      const guests = new Map();
      if (canAddGuests) {
        const guestHost = R.dom("div", { class: "rsvp-new-guests" });
        const add = action(tr("add_guest"));
        add.addEventListener("click", () => {
          const id = R.randomId();
          const draft = R.dom("fieldset", { class: "rsvp-new-guest" });
          const first = R.dom("input", { type: "text" });
          const last = R.dom("input", { type: "text" });
          const child = R.dom("input", { type: "checkbox" });
          const remove = action(tr("rsvp_remove_guest_draft"));
          first.required = true;
          first.maxLength = last.maxLength = 120;
          draft.append(R.dom("legend", {}, tr("add_guest")), control(tr("first_name"), first),
            control(tr("last_name"), last), control(tr("child_guest"), child, "rsvp-edit-checkbox"));
          const answers = model.inherited.map(session => {
            const select = selectResponse(session.name, null);
            select.required = locked || model.settled.has(session.id);
            draft.append(control(session.name, select));
            return { session, select };
          });
          draft.append(remove);
          guests.set(id, { first, last, child, answers });
          guestHost.append(draft);
          remove.addEventListener("click", () => {
            guests.delete(id);
            draft.remove();
            group.dispatchEvent(new Event("change", { bubbles: true }));
            add.focus({ preventScroll: true });
          });
          group.dispatchEvent(new Event("change", { bubbles: true }));
          first.focus();
        });
        group.append(guestHost, add);
      }

      const foodAvailable = () => model.hasGuests || guests.size > 0;
      const hasRequiredResponses = () => Boolean(fields.length || (guests.size && model.inherited.length));
      function defaultFood() {
        // An invitation to a session without RSVPs leaves attendance unknown.
        return canDefaultFood && food?.value === "" && hasRequiredResponses() &&
          !model.hasNonRsvp && !(guests.size && model.inheritsNonRsvp) &&
          fields.every(({ select }) => select.value === "declined") &&
          [...guests.values()].every(({ answers }) => answers.every(({ select }) => select.value === "declined"));
      }
      if (foodControl) {
        const updateFood = () => {
          const available = foodAvailable();
          foodControl.hidden = !available || defaultFood();
          if (foodHint) foodHint.hidden = !available;
        };
        for (const event of ["input", "change"]) group.addEventListener(event, updateFood);
        updateFood();
      }

      function collect(submit = false) {
        const responses = [];
        const expectedResponses = [];
        const lines = [];
        const changes = {};
        function addResponse(guestId, sessionId, previousStatus, select, label) {
          const status = select.value;
          if (!status) {
            if (submit) {
              select.focus();
              throw Error(tr("rsvp_submit_on_behalf_missing"));
            }
            return;
          }
          const answer = { guest_id: guestId, session_id: sessionId, status };
          if (status !== previousStatus) responses.push({ ...answer, expected_status: previousStatus });
          if (submit) expectedResponses.push(answer);
          if (submit || status !== previousStatus) lines.push(label + " · " + responseLabel(status));
        }
        for (const { guestId, sessionId, status, select } of fields) {
          addResponse(guestId, sessionId, status, select, select.getAttribute("aria-label"));
        }
        if (guests.size) {
          changes.guests = [];
          for (const [id, { first, last, child, answers }] of guests) {
            const guest = { id, first_name: first.value.trim(), last_name: last.value.trim(), is_child: child.checked };
            changes.guests.push(guest);
            lines.push(tr("rsvp_guest_added_for_review", { name: guestName(guest) }));
            for (const { session, select } of answers) {
              addResponse(id, session.id, null, select, guestName(guest) + " · " + session.name);
            }
          }
        }
        if (responses.length) changes.responses = responses;
        if (submit) {
          changes.submit = true;
          changes.expected_responses = expectedResponses;
        }
        if (submit && defaultFood()) {
          changes.default_food = true;
          lines.push(tr("food_interest_no_attendance"));
        } else if (food && foodAvailable()) {
          const interest = food.value === "" ? null : food.value === "true";
          if (interest !== null && interest !== previousFood) changes.food = { interest, expected_interest: previousFood };
          if (submit || changes.food) lines.push(tr("food_interest_reporting") + " · " + foodLabel(interest));
        }
        return { changes, lines };
      }
      return {
        group,
        canSubmit: locked ? null : hasRequiredResponses,
        dirty: () => collect().lines.length > 0,
        review(submit) {
          for (const { first, answers } of guests.values()) {
            if (!first.value.trim()) {
              first.focus();
              throw Error(tr("first_name_is_required"));
            }
            const pending = answers.find(({ select }) => select.required && !select.value);
            if (pending) {
              pending.select.focus();
              throw Error(tr("rsvp_guest_pending"));
            }
          }
          const { changes, lines } = collect(submit);
          return {
            lines,
            confirmLabel: submit ? tr("rsvp_submit_on_behalf_confirm") : null,
            help: submit ? tr("rsvp_submit_on_behalf_help") : tr("rsvp_edit_confirm") + " " + tr(locked ? "rsvp_edit_state_locked" : "rsvp_edit_state_open"),
            args: {
              p_expected_state: h.rsvp_state,
              p_expected_submission_id: h.latest_rsvp_submission_id ?? null,
              p_changes: changes,
            },
          };
        },
      };
    }

    function lateForm(h, zone) {
      const group = R.dom("div", { class: "rsvp-dialog-fields" });
      const until = R.dom("input", { type: "datetime-local" });
      const initial = R.zonedInput(h.late_submission_until, zone);
      until.value = initial;
      group.append(control(tr("allow_responses_until") + zone + ")", until));
      window.RSVP_ADMIN_PREFERENCES.refreshDatePicker(until);
      return {
        group,
        dirty: () => !!until.value && until.value !== initial,
        review() {
          const value = R.zonedInstant(until.value, zone);
          if (!value || Date.parse(value) <= Date.now()) {
            group.querySelector("[data-date-entry]").focus();
            throw Error(T("Choose a valid future expiry"));
          }
          return { help: tr("rsvp_late_confirm", { time: adminTime(value) }), args: { p_until: value } };
        },
      };
    }

    function mountEditor({ dialog, content, heading, householdId, title, rpc, noteArg = "p_note", editor, onCancel, onSaved }) {
      const form = R.dom("form", { class: "rsvp-dialog-form" });
      form.noValidate = true;
      const confirmation = R.dom("section", { class: "rsvp-confirmation" });
      const help = R.dom("p", { class: "small" });
      const differences = R.dom("ul", { class: "rsvp-review-list" });
      const toggleNote = R.dom("input", { type: "checkbox" });
      const note = R.dom("textarea");
      note.maxLength = 2000;
      note.rows = 2;
      const noteControl = control(tr("admin_note"), note);
      noteControl.hidden = true;
      toggleNote.addEventListener("change", () => {
        noteControl.hidden = !toggleNote.checked;
        if (toggleNote.checked) note.focus();
      });
      confirmation.append(help, differences, control(tr("rsvp_add_note"), toggleNote, "rsvp-edit-checkbox"), noteControl);
      const status = R.dom("p", { class: "rsvp-dialog-feedback small" });
      status.setAttribute("role", "status");
      const footer = R.dom("div", { class: "form-actions rsvp-dialog-actions" });
      const review = action(tr("rsvp_review_changes"), true, "submit");
      const submit = editor.canSubmit ? action(tr("rsvp_submit_on_behalf"), false, "submit") : null;
      const confirm = action(tr("inline_confirm_eebdd"), true, "submit");
      const back = action(tr("back"));
      const cancel = action(tr("cancel"));
      footer.append(review);
      if (submit) footer.append(submit);
      footer.append(confirm, back, cancel);
      form.append(editor.group);
      form.append(confirmation, status, footer);
      let pending = null;
      let reviewTrigger = review;
      let saving = false;
      function update() {
        editor.group.hidden = Boolean(pending);
        confirmation.hidden = confirm.hidden = !pending;
        review.hidden = Boolean(pending);
        back.hidden = !pending;
        cancel.hidden = Boolean(pending);
        review.disabled = saving || !editor.dirty();
        if (submit) {
          submit.hidden = Boolean(pending) || !editor.canSubmit();
          submit.disabled = saving;
        }
        confirm.disabled = back.disabled = cancel.disabled = saving;
        toggleNote.disabled = note.disabled = saving;
        form.dataset.dirty = String(editor.dirty() || (toggleNote.checked && !!note.value.trim()));
      }
      function renderReview() {
        heading.textContent = pending ? tr("rsvp_review_changes") : title;
        help.textContent = pending?.help || "";
        confirm.textContent = pending?.confirmLabel || tr("inline_confirm_eebdd");
        differences.hidden = !pending?.lines?.length;
        differences.replaceChildren(...(pending?.lines || []).map(line => R.dom("li", {}, line)));
        update();
      }
      for (const event of ["input", "change"]) form.addEventListener(event, update);
      back.addEventListener("click", () => {
        pending = null;
        status.textContent = "";
        renderReview();
        reviewTrigger.focus();
      });
      cancel.addEventListener("click", async () => {
        if (form.dataset.dirty === "true" && !await window.RSVP_INLINE.confirm(T("Discard unsaved changes?"), {
          action: "Discard changes", trigger: cancel, host: dialog,
        })) return;
        onCancel();
      });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (saving) return;
        status.textContent = "";
        if (!pending) {
          const submitOnBehalf = Boolean(submit && event.submitter === submit);
          if (submitOnBehalf ? submit.hidden : review.disabled) return;
          try {
            pending = editor.review(submitOnBehalf);
            reviewTrigger = submitOnBehalf ? submit : review;
            renderReview();
            back.focus();
          } catch (error) { status.textContent = T(R.safeError(error)); }
          return;
        }
        // Keyboard submission on a note field should never confirm a review.
        if (event.submitter !== confirm) return;
        saving = true;
        update();
        form.setAttribute("aria-busy", "true");
        try {
          const savedNote = toggleNote.checked ? note.value.trim() || null : null;
          await managementRpc(rpc, {
            p_household_id: householdId,
            ...pending.args,
            [noteArg]: savedNote,
          });
        } catch (error) {
          if (!form.isConnected) return;
          status.textContent = T(R.safeError(error));
          saving = false;
          form.removeAttribute("aria-busy");
          update();
          return;
        }
        if (form.isConnected && dialog.open) await onSaved();
        else await reload();
      });
      content.append(form);
      renderReview();
      heading.focus({ preventScroll: true });
    }

    const historyLabels = {
      submitted: "log_household_rsvp_submitted",
      admin_correction: "rsvp_history_corrected",
      late_submission_authorized: "late_response_allowed",
      reopened: "rsvp_reopened",
      admin_locked: "log_rsvp_locked",
      food_interest: "rsvp_history_food_changed",
      guest_added: "rsvp_history_guest_added",
    };

    function historyEntry(entry, { food, privateNotes }, expanded) {
      const detail = entry.details || {};
      const source = detail.source;
      const organizerSubmission = entry.action === "submitted" && source === "admin";
      const label = tr(organizerSubmission ? "rsvp_history_submitted_for_household" : historyLabels[entry.action] || "rsvp_action");
      const context = [detail.guest, detail.session].filter(Boolean);
      const extra = R.dom("div", { class: "rsvp-history-details" });
      function showChange(format) {
        const change = R.dom("p");
        change.append(format(detail.before) + " → ", R.dom("strong", {}, format(detail.after)));
        extra.append(change);
      }
      if (entry.action === "submitted" && Array.isArray(detail.responses)) {
        const attending = detail.responses.filter(response => response.status === "attending").length;
        const declined = detail.responses.filter(response => response.status === "declined").length;
        if (detail.response_count > detail.responses.length) {
          const count = tr("invitation_custom_answered_total_responses", { answered: detail.responses.length, total: detail.response_count });
          context.push(count);
          extra.append(R.dom("p", { class: "small" }, count));
        } else {
          if (attending) context.push(tr("rsvp_history_attending_count", { count: attending }));
          if (declined) context.push(tr("rsvp_history_declined_count", { count: declined }));
        }
        if (detail.responses.length) {
          const list = R.dom("ul");
          const replies = detail.responses.map(response => R.dom("li", {},
            [response.guest, response.session, responseLabel(response.status)].filter(Boolean).join(" · ")));
          list.append(...replies);
          extra.append(list);
        }
        if (food && typeof detail.food_interest === "boolean") {
          context.push(tr(detail.food_interest ? "rsvp_history_food_yes" : "rsvp_history_food_no"));
        }
      }
      if (entry.action === "admin_correction" && Object.hasOwn(detail, "after")) {
        showChange(responseLabel);
      }
      if (entry.action === "food_interest" && Object.hasOwn(detail, "after")) {
        showChange(foodLabel);
        if (typeof detail.after === "boolean") context.push(tr(detail.after ? "rsvp_history_food_yes" : "rsvp_history_food_no"));
      }
      if (entry.action === "late_submission_authorized" && detail.until) {
        extra.append(R.dom("p", {}, tr("rsvp_history_late_until", { time: adminTime(detail.until) })));
      }
      if (privateNotes && detail.reason) {
        const note = R.dom("p");
        note.append(R.dom("strong", {}, tr("rsvp_history_private_note")), " · ", detail.reason);
        extra.append(note);
      }

      const expandable = extra.childElementCount > 0;
      const row = R.dom(expandable ? "details" : "article", { class: "rsvp-history-entry" });
      if (expandable) row.open = expanded;
      const headline = R.dom(expandable ? "summary" : "div", { class: "rsvp-history-entry-summary" });
      const time = R.dom("time", { class: "rsvp-history-time" }, adminTime(entry.occurred_at));
      time.dateTime = entry.occurred_at;
      const title = R.dom("span", { class: "rsvp-history-heading" });
      title.append(R.dom("strong", {}, label));
      if (context.length) title.append(R.dom("span", { class: "rsvp-history-context" }, context.join(" · ")));
      const guest = source === "guest" || (entry.action === "submitted" && !entry.actor && !organizerSubmission);
      const organizer = entry.actor || source === "admin" || !["food_interest", "submitted"].includes(entry.action);
      const role = guest ? tr("guest") : organizer ? tr("compact_organizer") : "";
      headline.append(time, title);
      const actor = [entry.actor, role].filter(Boolean).join(" · ");
      if (actor) headline.append(R.dom("span", { class: "rsvp-history-actor" }, actor));
      row.append(headline);
      if (expandable) row.append(extra);
      return row;
    }

    function historyView(dialog, householdId, scope, expanded) {
      const history = disclosure(tr("rsvp_history"), "rsvp-history");
      const entries = R.dom("div", { class: "rsvp-history-entries" });
      const feedback = R.dom("p", { class: "rsvp-history-status small" });
      feedback.setAttribute("role", "status");
      const more = action(tr("load_older_entries"));
      more.hidden = true;
      history.open = expanded;
      const actions = R.dom("div", { class: "rsvp-history-actions" });
      actions.append(feedback, more);
      history.append(entries, actions);
      const canRead = () => dialog.open && can("invites") && scope.food === can("food") && scope.privateNotes === can("full");
      let cursor = null;
      let loading = false;
      let loaded = false;
      let failed = false;
      async function load() {
        if (loading || !canRead()) return;
        loading = true;
        const moreFocused = more === document.activeElement;
        more.disabled = true;
        feedback.textContent = tr("rsvp_history_loading");
        try {
          const page = await managementRpc("admin_household_rsvp_history", {
            p_household_id: householdId, p_before_at: cursor?.occurred_at ?? null,
            p_before_key: cursor?.event_key ?? null, p_limit: 20,
          });
          if (!canRead()) return;
          if (!Array.isArray(page?.entries) || typeof page.has_more !== "boolean") throw Error();
          const last = page.entries.at(-1);
          if (page.has_more && (!last?.event_key || !last?.occurred_at || last.event_key === cursor?.event_key)) throw Error();
          const nodes = page.entries.filter(entry => scope.food || entry.action !== "food_interest")
            .map((entry, index) => historyEntry(entry, scope, !loaded && index === 0));
          entries.append(...nodes);
          cursor = last || cursor;
          loaded = true;
          failed = false;
          feedback.textContent = entries.childElementCount ? "" : tr("rsvp_history_empty");
          if (!page.has_more && moreFocused && history.getClientRects().length &&
              [more, document.body].includes(document.activeElement)) {
            (nodes[0]?.querySelector("summary") || history.querySelector("summary")).focus({ preventScroll: true });
          }
          more.hidden = !page.has_more;
          more.textContent = tr("load_older_entries");
        } catch {
          if (!canRead()) return;
          failed = true;
          feedback.textContent = tr("rsvp_history_unavailable");
          more.hidden = false;
          more.textContent = tr("manual_send_retry");
        } finally {
          loading = false;
          more.disabled = false;
        }
      }
      history.addEventListener("toggle", () => { if (history.open && !loaded && !failed) void load(); });
      more.addEventListener("click", load);
      return history;
    }

    function summaryView({ dialog, h, store, canEdit, scope, expanded, startEditor }) {
      const model = attendance(h, store);
      const zone = store.settings?.timezone || "Atlantic/Faroe";
      const locked = Boolean(h.latest_rsvp_submission_id) || h.rsvp_state === "locked";
      const partial = !locked && store.submissions.some(s => s.household_id === h.id);
      const foodVisible = store.settings?.food_enabled && scope.food && model.sharedFood && h.food !== false;
      const foodEditable = foodVisible && can("food", "edit");
      const canAddGuests = can("households", "edit");
      const body = R.dom("div", { class: "invite-rsvp-body" });
      const feedback = R.dom("p", { class: "rsvp-popup-save-feedback small" });
      feedback.setAttribute("role", "status");
      feedback.hidden = true;
      const toolbar = R.dom("div", { class: "rsvp-popup-toolbar" });
      toolbar.append(R.dom("span", { class: "invite-rsvp-state" },
        tr(locked ? "rsvp_locked" : partial ? "session_partial_reply" : "invitation_custom_awaiting_reply")));
      const tools = R.dom("div", { class: "invite-rsvp-actions" });
      function tool(key, label, config) {
        const button = action(label);
        button.dataset.rsvpAction = key;
        button.addEventListener("click", () => startEditor(key, config));
        tools.append(button);
      }
      if (canEdit) {
        if (model.rows.length || (foodEditable && model.hasGuests) || canAddGuests) {
          tool("edit", tr("rsvp_edit"), () => {
            const hasFoodClaims = store.claims.some(c => c.household_id === h.id);
            const canDefaultFood = !locked && foodEditable && !h.food_confirmed && !hasFoodClaims;
            return {
              title: tr("rsvp_edit"), rpc: "admin_edit_household_rsvp",
              editor: editForm(h, model, { locked, foodEditable, canAddGuests, hasFoodClaims, canDefaultFood }),
              permissions: [...(foodEditable ? ["food"] : []), ...(canAddGuests ? ["households"] : [])],
            };
          });
        }
        if (!locked) {
          tool("late", tr("allow_a_late_response"), () => ({
            title: tr("allow_a_late_response"), rpc: "admin_authorize_late_rsvp", noteArg: "p_reason", editor: lateForm(h, zone),
          }));
        }
        if (tools.childElementCount) toolbar.append(tools);
      }
      body.append(toolbar, feedback);
      if (model.rows.length) body.append(attendanceTable(model.rows, ({ status }) => responseLabel(status)));
      else body.append(R.dom("p", { class: "micro" }, tr("no_active_rsvp_sessions_are_assigned_to_this_household")));

      if (foodVisible) {
        const food = R.dom("p", { class: "small invite-rsvp-food" });
        food.append(R.dom("strong", {}, tr("food_interest_reporting")), " · ", foodLabel(h.food_interest ?? null));
        body.append(food);
      }
      const reply = window.RSVP_ADMIN_OVERVIEW.replyComment(store, h);
      if (reply) {
        const comment = R.dom("div", { class: "rsvp-comment-preview admin-rsvp-comment" });
        comment.append(R.dom("strong", {}, T("Comment")), R.dom("p", {}, reply));
        body.append(comment);
      }
      const meta = R.dom("div", { class: "invite-rsvp-metadata" });
      if (h.rsvp_submitted_at) meta.append(R.dom("span", {}, tr("last_submission_time", { time: adminTime(h.rsvp_submitted_at) }).replace(/^\s*·\s*/, "")));
      const deadline = store.settings?.rsvp_deadline;
      const late = locked ? null : h.late_submission_until;
      if (deadline || late)
        meta.append(R.dom("span", {}, tr("event_deadline_deadline_late_response_permission_late_zone", {
          deadline: adminTime(deadline), late: adminTime(late), zone,
        })));
      const assigned = new Set(model.rows.map(row => row.session));
      for (const session of assigned) {
        if (!session.rsvp_deadline_mode || session.rsvp_deadline_mode === "event") continue;
        const by = session.rsvp_deadline_mode === "none" ? T("No deadline")
          : T("RSVP by") + " " + adminTime(session.rsvp_deadline) + " · " + zone;
        meta.append(R.dom("span", {}, session.name + " · " + by));
      }
      if (meta.childElementCount) body.append(meta);
      const history = historyView(dialog, h.id, scope, expanded);
      body.append(history);
      return { body, feedback, history };
    }

    function open(householdId, trigger) {
      const popups = window.RSVP_POPUPS;
      if (!can("invites") || !trigger?.isConnected || popups.get(popupKey)) return;
      const findHousehold = () => getStore().households.find(h => h.id === householdId && !h.archived_at);
      const household = findHousehold();
      if (!household) return;

      const dialog = popups.create(popupKey, { class: "rsvp-admin-dialog rsvp-household-dialog rsvp-dialog-with-fields" }, trigger);
      dialog.dataset.householdId = householdId;
      const header = R.dom("header", { class: "rsvp-popup-header" });
      const identity = R.dom("div");
      const name = R.dom("p", { class: "rsvp-popup-household", id: popupKey + "-household" }, R.householdName(household));
      const heading = R.dom("h2", { id: popupKey + "-heading" }, tr("rsvp_action"));
      heading.tabIndex = -1;
      dialog.setAttribute("aria-labelledby", heading.id + " " + name.id);
      const closeButton = R.dom("button", { class: "rsvp-popup-close", type: "button", title: tr("popup_close") }, "×");
      closeButton.setAttribute("aria-label", tr("popup_close"));
      identity.append(name, heading);
      header.append(identity, closeButton);
      const content = R.dom("div", { class: "rsvp-popup-content" });
      dialog.append(header, content);
      let summary = null;
      let summaryInputs = null;
      let editorPermissions = null;
      let waitingForRefresh = false;

      function readContext() {
        const store = getStore();
        const h = store.households.find(row => row.id === householdId && !row.archived_at);
        const canEdit = can("invites", "edit");
        const scope = { food: can("food"), privateNotes: can("full") };
        const inputs = [h, store.settings, store.sessions, store.guests, store.defaults, store.overrides, store.responses,
          store.submissions, store.claims, canEdit, scope.food, scope.privateNotes, can("food", "edit"), can("households", "edit")];
        return { dialog, h, store, canEdit, scope, inputs };
      }

      const summaryOutdated = view => !summaryInputs || summaryInputs.some((value, i) => value !== view.inputs[i]);

      function showSummary({ key, saved = false, focus = true } = {}) {
        const view = readContext();
        if (!view.h || !can("invites")) return dialog.close();
        if (saved || summaryOutdated(view)) {
          summary = summaryView({ ...view, expanded: summary?.history.open || false, startEditor });
          summaryInputs = view.inputs;
        }
        editorPermissions = null;
        waitingForRefresh = false;
        name.textContent = R.householdName(view.h);
        heading.textContent = tr("rsvp_action");
        if (content.firstElementChild !== summary.body) content.replaceChildren(summary.body);
        summary.feedback.hidden = !saved;
        summary.feedback.textContent = saved ? tr("changes_saved") : "";
        const target = key && summary.body.querySelector(`[data-rsvp-action="${key}"]:enabled`);
        if (focus) (target || heading).focus({ preventScroll: true });
      }

      async function refreshSaved(key) {
        editorPermissions = null;
        waitingForRefresh = true;
        closeButton.disabled = true;
        const refreshed = await reload({ showFeedback: false });
        if (!dialog.open) return;
        closeButton.disabled = false;
        if (refreshed) return showSummary({ key, saved: true });

        // The write already succeeded. Retry the read without resending it.
        const feedback = R.dom("div", { class: "rsvp-history-actions" });
        const status = R.dom("p", {}, tr("changes_saved") + " " + tr("event_refresh_retry"));
        status.setAttribute("role", "status");
        const retry = action(tr("refresh_action"));
        retry.addEventListener("click", () => {
          retry.disabled = true;
          feedback.setAttribute("aria-busy", "true");
          void refreshSaved(key);
        });
        feedback.append(status, retry);
        heading.textContent = tr("rsvp_action");
        content.replaceChildren(feedback);
        retry.focus({ preventScroll: true });
      }

      function startEditor(key, config) {
        if (!can("invites", "edit") || waitingForRefresh) return;
        const view = readContext();
        if (!view.h || summaryOutdated(view)) {
          showSummary({ key });
          return;
        }
        const editor = config();
        editorPermissions = ["invites", ...(editor.permissions || [])];
        content.replaceChildren();
        mountEditor({ ...editor, dialog, content, heading, householdId,
          onCancel: () => showSummary({ key }), onSaved: () => refreshSaved(key) });
      }

      closeButton.addEventListener("click", () => {
        if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
      });
      dialog.reconcileRsvp = () => {
        const guestDialog = popups.get(guestPopupKey);
        const view = readContext();
        const visible = can("invites") && view.h;
        const editRevoked = editorPermissions?.some(section => !can(section, "edit"));
        if (guestDialog && (!visible || editRevoked || !editableGuest(householdId, guestDialog.dataset.guestId))) guestDialog.close();
        if (!visible) dialog.close();
        else if (editRevoked) showSummary();
        else if (!editorPermissions && !waitingForRefresh && summaryOutdated(view)) {
          const focused = document.activeElement;
          showSummary({ key: focused?.dataset.rsvpAction, focus: content.contains(focused) });
        }
      };
      dialog.addEventListener("close", () => {
        popups.get(guestPopupKey)?.close();
        if ((trigger.isConnected && !trigger.disabled && trigger.getClientRects().length) || !can("invites")) return;
        const row = document.querySelector(`[data-invite-household="${CSS.escape(householdId)}"]`);
        const expanded = row?.querySelector('[data-rsvp-popup-trigger]:enabled');
        const replacement = expanded?.getClientRects().length ? expanded :
          row?.querySelector(":scope > summary");
        (replacement?.getClientRects().length ? replacement : R.byId("inviteSearchToggle"))?.focus({ preventScroll: true });
      });
      showSummary({ focus: false });
      R.byId("adminApp").append(dialog);
      dialog.openInline();
      heading.focus({ preventScroll: true });
    }

    function reconcile() {
      window.RSVP_POPUPS.get(popupKey)?.reconcileRsvp();
    }

    return { open, reconcile };
  }

  window.RSVP_ADMIN_RSVP = { create };
})();
