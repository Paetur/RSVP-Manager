// Household invitations, guest exceptions and food access share one draft.
(function () {
  "use strict";
  // Only add a new household default when nobody is already invited and
  // someone will inherit it. Saved individual exceptions are never changed.
  function canExtend(session, assigned, members, overrides, answered) {
    return session.is_active && !assigned && !answered &&
      !members.some(id => overrides.get(id)) &&
      members.some(id => !overrides.has(id));
  }

  // Both editors use the same saved access and commitment rules. Household
  // details supplies live invitation drafts, the roster uses saved invitations.
  function foodAccess(h, store) {
    const answers = new Map((store.sessionFood || []).filter(a => a.household_id === h.id)
      .map(a => [a.session_id, a]));
    const committed = a => !!a?.confirmed_at || !!Object.keys(a?.claims || {}).length;
    const shared = h.food_confirmed || store.claims.some(c => c.household_id === h.id);
    function choice(session, invited) {
      const expected = answers.get(session.id) || null;
      const separate = session.food_mode === "separate";
      const initial = expected?.enabled !== false;
      return {
        session, expected, initial,
        locked: separate ? committed(expected) : initial && shared,
        available: session.is_active && session.food_mode !== "none" && invited,
        detail: session.food_mode === "none" ? "No food"
          : !invited ? "Not invited" : separate ? "Separate menu" : "Shared event menu",
      };
    }
    return { locked: h.food && (shared || Array.from(answers.values()).some(committed)), choice };
  }

  // Missing session records inherit the household flag. When unlocking a
  // household, explicitly exclude every other eligible menu in the same save.
  function foodSelection(household, choices) {
    const available = choices.filter(choice => choice.available);
    const enabled = available.some(choice => choice.checked);
    const sessions = enabled ? available
      .filter(choice => choice.checked !== choice.initial || (!household.food && choice.checked))
      .map(({ session, checked, expected }) => ({ session_id: session.id, enabled: checked, expected })) : [];
    return { enabled, sessions };
  }

  function appendFood(host, h, sessions, { R, T, getStore, can }) {
    const access = foodAccess(h, getStore());
    const editable = can("households", "edit") && can("food", "edit");
    const choices = R.dom("fieldset", { class: "food-venue-options household-session-food" });
    choices.append(R.dom("legend", {}, T("food.messages.food_access")));
    if (access.locked) choices.append(R.dom("p", { class: "micro" },
      T("food.messages.disabling_access_is_blocked_while_food_commitments_or_a_confirmed")));
    host.append(choices);
    if (!sessions.length) {
      // Events without sessions offer just the event menu.
      const label = R.dom("label", { class: "checkbox-label" });
      const check = R.dom("input", { type: "checkbox", disabled: !editable || access.locked });
      check.checked = !!h.food;
      label.append(check, T("Event menu"));
      choices.append(label);
      return () => !check.disabled && check.checked !== !!h.food ? { enabled: check.checked, sessions: [] } : null;
    }
    const rows = sessions.map(({ session, invited }) => {
      const state = access.choice(session, invited());
      const label = R.dom("label", { class: "checkbox-label" });
      const check = R.dom("input", { type: "checkbox", value: session.id });
      check.setAttribute("aria-label", T("food.messages.food_access") + " · " + session.name);
      const text = R.dom("span", {}, session.name +
        (session.is_active ? "" : T("interface.messages.inactive_2")));
      const detail = R.dom("small", { class: "micro" });
      text.append(detail);
      label.append(check, text);
      choices.append(label);

      // Keep the draft if an invitation is temporarily deselected.
      const initial = !!h.food && state.initial;
      let selected = initial;
      const original = state.available && selected;
      check.addEventListener("change", () => { selected = check.disabled ? initial : check.checked; });
      function refresh() {
        const current = access.choice(session, invited());
        check.checked = current.available && selected;
        check.disabled = !current.available || !editable || current.locked;
        detail.textContent = T(current.detail);
      }
      return { refresh, changed: () => check.checked !== original,
        read: () => ({ ...access.choice(session, invited()), checked: check.checked }) };
    });
    const refresh = () => rows.forEach(row => row.refresh());
    host.addEventListener("change", refresh);
    refresh();
    return () => editable && rows.some(row => row.changed()) ? foodSelection(h, rows.map(row => row.read())) : null;
  }
  function append(form, h, options) {
    const { R, T, getStore, ordered, can } = options;
    if (!can("invites")) return { changed: () => false };
    const store = getStore(),
      guests = store.guests.filter(
        (g) => g.household_id === h.id && !g.archived_at,
      );
    const guestIds = new Set(guests.map((g) => g.id));
    const expected = {
      defaults: store.defaults
        .filter((d) => d.household_id === h.id)
        .map(({ session_id, is_invited }) => ({ session_id, is_invited }))
        .sort((a, b) => a.session_id.localeCompare(b.session_id)),
      overrides: store.overrides
        .filter((o) => guestIds.has(o.guest_id))
        .map(({ guest_id, session_id, is_invited }) => ({
          guest_id,
          session_id,
          is_invited,
        }))
        .sort(
          (a, b) =>
            a.guest_id.localeCompare(b.guest_id) ||
            a.session_id.localeCompare(b.session_id),
        ),
    };
    const locked =
      !!h.id &&
      (h.rsvp_state !== "open" ||
        store.submissions.some((s) => s.household_id === h.id) ||
        (store.sessionInvitationLocks || []).includes(h.id));
    const editable = can("invites", "edit");
    const members = [...guestIds];
    const answered = new Set();
    if (locked && editable) {
      // A response by an archived guest still protects that session.
      const all = new Set(store.guests.filter(g => g.household_id === h.id).map(g => g.id));
      for (const row of store.responses)
        if (all.has(row.guest_id)) answered.add(row.session_id);
    }
    const host = R.dom("section", {
        class: "household-session-selection span-2",
      }),
      choices = R.dom("fieldset", {
        class: "food-venue-options household-session-choices",
      }),
      exceptions = R.dom("details", { class: "household-session-exceptions" });
    const controls = [];
    const sessions = [];
    choices.append(
      R.dom("legend", {}, T("interface.messages.session_invitations")),
    );
    host.append(
      R.dom(
        "p",
        { class: "micro" },
        T(
          "interface.messages.household_defaults_apply_to_each_guest_unless_an_individual_excep",
        ),
      ),
    );
    exceptions.append(R.dom("summary", {}, T("Individual guest exceptions")));
    for (const session of ordered(store.sessions, "name")) {
      const assigned = !!expected.defaults.find(d => d.session_id === session.id)?.is_invited;
      const saved = new Map(expected.overrides
        .filter(o => o.session_id === session.id).map(o => [o.guest_id, o.is_invited]));
      const extension = locked && editable && canExtend(
        session, assigned, members, saved, answered.has(session.id),
      );
      const check = R.dom("input", {
          type: "checkbox",
          value: session.id,
          disabled: !editable || (locked && !extension),
        }),
        label = R.dom("label", { class: "checkbox-label" }),
        text = R.dom("span");
      check.checked = assigned;
      check.setAttribute("aria-label", session.name);
      const venue = store.locations.find((v) => v.id === session.location_id);
      text.append(
        document.createTextNode(
          session.name +
            (session.is_active ? "" : T("interface.messages.inactive_2")),
        ),
      );
      if (venue) text.append(R.dom("small", { class: "micro" }, venue.name));
      if (extension) text.append(R.dom("small", { class: "micro" }, T("interface.messages.extend_invitation")));
      label.append(check, text);
      choices.append(label);
      controls.push({
        session_id: session.id,
        guest_id: null,
        input: check,
        initial: check.checked,
        value: () => check.checked,
      });
      const overrides = [];
      const included = select => select.value === "inherit" ? check.checked : select.value === "true";
      sessions.push({
        session,
        assigned: () => check.checked,
        invited: () => overrides.some(included),
        invitedIds: () => guests.filter((_, i) => included(overrides[i])).map(g => g.id),
      });
      for (const guest of guests) {
        const wrap = R.dom("label"),
          select = R.dom("select", { disabled: !editable || locked });
        const caption =
          [guest.first_name, guest.last_name].filter(Boolean).join(" ") +
          " — " +
          session.name;
        wrap.append(R.dom("span", {}, caption));
        select.setAttribute("aria-label", caption);
        for (const [value, key] of [
          ["inherit", "follow_household"],
          ["true", "invited"],
          ["false", "not_invited"],
        ])
          select.append(
            R.dom("option", { value }, T("interface.messages." + key)),
          );
        select.value = saved.has(guest.id) ? String(saved.get(guest.id)) : "inherit";
        overrides.push(select);
        wrap.append(select);
        exceptions.append(wrap);
        controls.push({
          session_id: session.id,
          guest_id: guest.id,
          input: select,
          initial: select.value,
          value: () => select.value,
        });
      }
    }
    if (controls.length) {
      if (locked) host.append(R.dom("p", { class: "notice" }, T(
        controls.some(c => !c.input.disabled)
          ? "interface.messages.extend_session_invitations"
          : "interface.messages.invitations_are_protected_because_this_household_has_rsvp_history",
      )));
      host.append(choices);
      if (guests.length) host.append(exceptions);
    } else
      host.append(
        R.dom(
          "p",
          { class: "micro" },
          T("interface.messages.create_sessions_in_settings_first"),
        ),
      );
    const foodChanges = h.id && can("food") && can("households")
      ? appendFood(host, h, sessions, options) : null;
    const accommodationChanges = options.accommodation?.householdInfo(host, h, sessions);
    form.append(host);
    const changed = c => !c.input.disabled && c.value() !== c.initial;
    return {
      foodChanges,
      accommodationChanges,
      changed: () => editable && controls.some(changed),
      read: () => ({
        session_assignments_expected: expected,
        session_assignments: controls
          .filter(changed)
          .map((c) => ({
            session_id: c.session_id,
            guest_id: c.guest_id,
            is_invited: c.guest_id
              ? c.value() === "inherit"
                ? null
                : c.value() === "true"
              : c.value(),
          })),
      }),
    };
  }
  window.RSVP_ADMIN_HOUSEHOLD_SESSIONS = Object.freeze({ append, canExtend, foodAccess, foodSelection });
})();
