// Activity rows and filters use the same translated labels. Invitation codes share the timestamp.
(function () {
  "use strict";
  const logCategories = {
    households: "Households",
    guests: "Guests",
    contacts: "Contacts",
    rsvp: "RSVP",
    invitations: "Invitations",
    login: "Login",
    venues: "Venues",
    sessions: "Sessions",
    food: "Food access",
    administrators: "Administrators",
  };
  const logActions = {
    add: "Added",
    insert: "Added",
    update: "Updated",
    delete: "Deleted",
    move: "Moved",
    archive: "Archived",
    restore: "Restored",
    assign: "Assigned",
    invitations_changed: "Invitation assignments changed",
    submitted: "interface.messages.log_household_rsvp_submitted",
    reopened: "RSVP reopened",
    admin_locked: "interface.messages.log_rsvp_locked",
    late_submission_authorized: "Late response allowed",
    response_submitted: "Guest response submitted",
    response_corrected: "Guest response corrected",
    created: "Delivery created",
    draft: "Draft saved",
    ready: "Ready to send",
    sent: "Recorded sent",
    share_handoff_completed: "Share handoff completed",
    failed: "Failed delivery",
    cancelled: "Cancelled",
    opened: "Invitation opened",
    login: "Sign-in session",
    auth_event: "Auth event",
    logout: "Signed out",
    logout_requested: "Sign-out requested",
    email_requested: "Administrator email requested",
    email_sent: "Administrator email accepted by service",
    email_failed: "Administrator email failed",
    invitation_cancelled: "Administrator invitation cancelled",
    invitation_accepted: "Administrator invitation accepted",
    remove: "Access removed",
    rename: "Renamed",
    token_refreshed: "Token refreshed",
  };
  function actionSource(action) {
    return Object.hasOwn(logActions, action) ? logActions[action] : action.replaceAll("_", " ");
  }

  function create({ R, T, getStore, makeTable }) {
    const categoryName = category => T(Object.hasOwn(logCategories, category) ? logCategories[category] : category);
    const actionName = action => T(actionSource(action));
    function formatLogValue(value) {
      return value == null
        ? "—"
        : typeof value === "object"
          ? JSON.stringify(value, null, 2)
          : String(value);
    }
    const logDetailLabels = {
      before: "interface.messages.before",
      after: "interface.messages.after",
      session: "interface.messages.session",
      visited: "Seen",
      invitation_method: "Preferred delivery method",
      primary_contact_method: "Preferred delivery method",
      can_add_guests: "Can add guests",
      rsvp_state: "RSVP status",
      extension: "interface.messages.extend_invitation",
      is_invited: "interface.messages.invited",
      reason: "interface.messages.log_reason",
      note: "interface.messages.admin_note",
      submission_id: "interface.messages.log_submission_id",
    };
    const logTechnicalFields = new Set(["entity", "subject_id", "submission_id"]);
    const logAttendance = {
      attending: "interface.messages.attending",
      declined: "interface.messages.not_attending",
      pending: "interface.messages.pending",
    };
    function logResponse(value) {
      return Object.hasOwn(logAttendance, value) ? T(logAttendance[value]) : value;
    }
    // Only translate subjects supplied by the log view. A household or guest
    // can have the same name as an interface label.
    function subjectLabel({ category, subject, event_key }, details) {
      if (category === "login" && ["Administrator session", "Authentication"].includes(subject)) return T(subject);
      if (category === "invitations" && subject === "Invitation delivery") return T(subject);
      if (event_key?.startsWith("membership:") && subject === "Administrator access" && !details.details?.name)
        return T(subject);
      if (event_key?.startsWith("access:") && subject === "Former administrator") return T(subject);
      return subject;
    }
    function logSummary(entry, details) {
      const { category, action, subject, household_name: household } = entry;
      const actionLabel = actionSource(action);
      const isHouseholdRsvp = category === "rsvp" && subject === "Household RSVP";
      if (action === "invitations_changed" && details.after?.extension) {
        const session = getStore().sessions.find(s => s.id === details.after.session_id);
        return { title: T(actionLabel), context: [household, session?.name].filter(Boolean).join(" · "), category };
      }
      if (category === "rsvp" && action === "response_submitted") {
        return {
          title: subject || T("interface.messages.unnamed_guest"),
          context: [logResponse(details.after), details.session].filter(Boolean).join(" · "),
          category,
        };
      }
      const primarySubject = isHouseholdRsvp || subject === actionLabel || subject === details.entity
        ? null : subjectLabel(entry, details);
      const context = category === "rsvp" && action === "response_corrected"
        ? [subject, details.session]
        : [primarySubject, household];
      return {
        title: T(actionLabel),
        context: [...new Set(context.filter(Boolean))].join(" · "),
        category: isHouseholdRsvp || (category === "invitations" && action === "opened") ? null : category,
      };
    }
    function appendLogDetail(container, label, value) {
      if (value == null) return;
      const row = R.dom("div", { class: "log-detail-value" });
      row.append(R.dom("strong", {}, label), R.dom("pre", {}, formatLogValue(value)));
      container.append(row);
    }
    function displayValue(key, value) {
      if (typeof value === "boolean") return T(value ? "Yes" : "No");
      if (typeof value !== "string") return value;
      if (["channel", "invitation_method", "primary_contact_method"].includes(key)) {
        const channels = { sms: "Text-Only", messages: "Photo & Text", whatsapp: "Photo & Text", email: "Email" };
        if (Object.hasOwn(channels, value)) return T(channels[value]);
      }
      if (["before_status", "after_status", "status", "rsvp_state"].includes(key)) {
        const states = { ready: "Ready", draft: "Draft", sent: "Sent", pending: "Pending", confirmed: "Confirmed",
          locked: "Locked", declined: "Not attending", attending: "Attending", opened: "Seen", not_sent: "Not sent" };
        if (Object.hasOwn(states, value)) return T(states[value]);
      }
      return value;
    }
    function logFieldName(key) {
      const label = Object.hasOwn(logDetailLabels, key)
        ? logDetailLabels[key]
        : key.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase());
      return T(label);
    }
    function renderLogDetails(entry, details, timestamp) {
      const content = R.dom("div", { class: "log-details" });
      const technical = R.dom("details", { class: "log-technical" });
      technical.append(R.dom("summary", {}, T("interface.messages.log_technical_details")));
      appendLogDetail(technical, T("interface.messages.log_event_reference"), entry.event_key);
      appendLogDetail(technical, T("interface.messages.log_timestamp_utc"), timestamp);
      for (const key of logTechnicalFields) appendLogDetail(technical, logFieldName(key), details[key]);

      const hasRsvpNote = entry.category === "rsvp" || details.entity === "food_interest";
      const adminNote = hasRsvpNote ? (details.note ?? details.reason ?? details.after?.note ?? details.after?.reason) : null;
      const shownAsNote = (key) => hasRsvpNote && (key === "note" || key === "reason");
      if (entry.category === "rsvp" && entry.action === "submitted") {
        content.append(R.dom("p", { class: "log-detail-note" }, T("interface.messages.locked_after_submission")));
      } else if (entry.category === "rsvp" && ["response_submitted", "response_corrected"].includes(entry.action)) {
        if (entry.household_name && entry.household_name !== entry.subject)
          appendLogDetail(content, T("interface.messages.household"), entry.household_name);
        appendLogDetail(content, logFieldName("before"), logResponse(details.before));
        if (entry.action === "response_corrected")
          appendLogDetail(content, logFieldName("after"), logResponse(details.after));
      } else if (entry.category === "invitations" && entry.action === "opened" && details.recording) {
        content.append(R.dom("p", { class: "log-detail-note" }, T("interface.messages.log_invitation_open_recording")));
      } else if (details.before && typeof details.before === "object" && details.after && typeof details.after === "object") {
        const keys = [...new Set([...Object.keys(details.before), ...Object.keys(details.after)])]
          .filter((key) => !shownAsNote(key) && JSON.stringify(details.before[key]) !== JSON.stringify(details.after[key]));
        if (keys.length) content.append(makeTable(
          [T("interface.messages.field"), T("interface.messages.before"), T("interface.messages.after")],
          keys.map((key) => [logFieldName(key), formatLogValue(displayValue(key, details.before[key])), formatLogValue(displayValue(key, details.after[key]))]),
        ));
      } else {
        for (const [key, value] of Object.entries(details)) {
          if (logTechnicalFields.has(key) || shownAsNote(key)) continue;
          const systemSource = entry.category === "login" && key === "source" &&
            ["Auth service", "Verified app session"].includes(value);
          appendLogDetail(content, logFieldName(key), systemSource ? T(value) : displayValue(key, value));
        }
      }
      appendLogDetail(content, logFieldName("note"), adminNote);
      content.append(technical);
      return content;
    }
    function logTime(value) {
      const date = new Date(value);
      const time = R.dom("time", {}, window.RSVP_ADMIN_PREFERENCES.formatDate(
        date,
        window.RSVP_I18N?.language || "en",
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        { timeStyle: "medium" },
      ));
      time.dateTime = date.toISOString();
      return time;
    }
    function render(logEntries) {
      const box = R.byId("logRows");
      box.replaceChildren();
      for (const e of logEntries) {
        const d = R.dom("details", { class: "log-entry" });
        const summary = R.dom("summary");
        const time = logTime(e.occurred_at);
        const details = e.details || {};
        const activity = logSummary(e, details);
        const subject = R.dom("span", { class: "log-subject" });
        subject.append(R.dom("strong", {}, activity.title));
        if (activity.context) subject.append(R.dom("small", { class: "muted" }, activity.context));
        summary.append(time, subject);
        if (activity.category) {
          const kind = R.dom("span", { class: "log-kind" });
          kind.append(R.dom("span", { class: "tag" }, categoryName(activity.category)));
          summary.append(kind);
        }
        if (e.actor && (e.actor_user_id || !["Guest", "Guest / system"].includes(e.actor)))
          summary.append(R.dom("span", { class: "log-actor" }, e.actor));
        d.append(summary, renderLogDetails(e, details, time.dateTime));
        box.append(d);
      }
      if (!logEntries.length)
        box.append(
          R.dom(
            "p",
            { class: "muted" },
            T("interface.messages.no_log_entries_match_these_filters"),
          ),
        );
      R.byId("logCount").textContent = T(
        "interface.messages.count_entries_shown_newest_first",
        { count: logEntries.length },
      );
    }
    return { categories: Object.keys(logCategories), categoryName, actionName, logTime, render };
  }
  window.RSVP_ADMIN_LOG_ENTRIES = { create };
})();
