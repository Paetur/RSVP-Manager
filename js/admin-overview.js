// Pure overview projections. Callers provide the current permission-filtered store;
// this module never caches event records, renders controls or performs writes.
(function () {
  "use strict";
  function withGuestOverview(store, snapshot) {
    if (!snapshot) return store;
    const householdActivity = new Map(snapshot.households.map(row => [row.id, row]));
    const householdIds = new Set(store.households.map(row => row.id));
    const guestDetails = new Map(store.guests.map(row => [row.id, row]));
    const households = store.households.map(household => {
      const activity = householdActivity.get(household.id);
      if (!activity) return household;
      const { visit_count, first_visited_at, last_visited_at } = household;
      // A just-opened household can have a newer visit than a concurrent overview request.
      return {
        ...household, ...activity,
        // An extension can reopen a previously complete household between full refreshes.
        ...(activity.rsvp_state === "open" ? { latest_rsvp_submission_id: null } : {}),
        ...(Number(visit_count) > Number(activity.visit_count)
          ? { visit_count, first_visited_at, last_visited_at } : {}),
      };
    });
    return {
      ...store, households,
      guests: snapshot.guests.filter(row => householdIds.has(row.household_id))
        .map(row => ({ ...guestDetails.get(row.id), ...row })),
      responses: snapshot.responses,
      guestSubmissionCount: snapshot.submissions,
      claims: snapshot.claims,
      sessionFood: snapshot.sessionFood ?? store.sessionFood,
      overrides: snapshot.overrides,
    };
  }
  function invitedTo(store, guest, session) {
    const override = store.overrides.find(
      row => row.guest_id === guest.id && row.session_id === session.id,
    );
    return override ? override.is_invited : store.defaults.find(
      row => row.household_id === guest.household_id && row.session_id === session.id,
    )?.is_invited;
  }

  function foodResponse(store, household, guests, sessionId) {
    const event = {
      interest: household.food_interest,
      confirmed: household.food_confirmed === true,
      quantity: (store.claims || []).reduce((sum, claim) =>
        claim.household_id === household.id ? sum + claim.quantity : sum, 0),
    };
    const unavailable = { eligible: false, quantity: 0 };
    if (household.archived_at || !guests.length) return unavailable;
    const sessions = (store.sessions || []).filter(s => s.is_active);
    // Retain an existing answer in reports, but never chase a blocked household for a reply.
    if (household.food === false && (sessionId || event.interest == null)) return unavailable;
    const menus = [];
    let shared = false, sharedAttending = false, invited = false, independent = false;
    const answers = new Map((store.sessionFood || []).filter(row => row.household_id === household.id)
      .map(row => [row.session_id, row]));
    for (const session of sessions) {
      const participants = guests.filter(g => invitedTo(store, g, session));
      if (!participants.length) continue;
      if (session.food_mode && session.food_mode !== "event") independent = true;
      if (sessionId && sessionId !== session.id) continue;
      invited = true;
      const row = answers.get(session.id);
      if (session.food_mode === "none" || row?.enabled === false) continue;
      const declined = session.requires_rsvp && participants.every(g => store.responses.some(
        r => r.guest_id === g.id && r.session_id === session.id && r.rsvp_status === "declined",
      ));
      if (session.food_mode !== "separate") {
        shared = true;
        if (!declined) sharedAttending = true;
        continue;
      }
      const quantity = Object.values(row?.claims || {}).reduce((sum, c) => sum + c.quantity, 0);
      if (!declined || quantity) menus.push({ interest: row?.interest, confirmed: !!row?.confirmed_at, quantity });
    }
    if (!independent) {
      if (!invited) {
        const assigned = store.defaults?.some(row => row.household_id === household.id) ||
          store.overrides?.some(row => guests.some(g => g.id === row.guest_id));
        return sessionId || assigned ? unavailable : { ...event, eligible: true };
      }
      if (!shared || (!sharedAttending && !event.quantity && event.interest == null)) return unavailable;
      return { ...event, eligible: true };
    }
    if (shared && (sharedAttending || event.quantity || event.confirmed)) menus.push(event);
    if (!menus.length) return unavailable;
    // Count a household once. A partial reply stays pending until all its menus
    // have answers. Declining to bring food is a completed answer for that menu.
    return {
      eligible: true,
      interest: menus.every(m => typeof m.interest === "boolean") ? menus.some(m => m.interest) : null,
      confirmed: menus.every(m => m.confirmed || (m.interest === false && !m.quantity)),
      quantity: menus.reduce((sum, m) => sum + m.quantity, 0),
    };
  }
  function interestStatus(food) {
    if (!food.eligible) return "ineligible";
    return food.interest === true ? "yes" : food.interest === false ? "no" : "unanswered";
  }
  function foodInterestStatus(store, household, sessionId) {
    const guests = store.guests.filter(g => g.household_id === household.id && !g.archived_at);
    return interestStatus(foodResponse(store, household, guests, sessionId));
  }
  function foodInterestCounts(store, models) {
    const counts = { yes: 0, no: 0, unanswered: 0 };
    const statuses = models ? models.map(m => m.foodStatus) :
      store.households.map(h => foodInterestStatus(store, h));
    for (const status of statuses) {
      if (status in counts) counts[status]++;
    }
    return counts;
  }
  function rsvpSessions(store) {
    return store.sessions.filter(session => session.is_active && session.requires_rsvp);
  }

  function attendanceCounts(store, guests, sessions) {
    const counts = { attending: 0, declined: 0, pending: 0 };
    for (const guest of guests)
      for (const session of sessions) {
        if (!invitedTo(store, guest, session)) continue;
        const answer = store.responses.find(
          row => row.guest_id === guest.id && row.session_id === session.id,
        )?.rsvp_status;
        counts[answer === "attending" || answer === "declined" ? answer : "pending"]++;
      }
    return counts;
  }

  function eventCounts(store, includeInvites) {
    const invitedGuests = store.guests.filter(
        (g) =>
          !g.archived_at &&
          !store.households.find((h) => h.id === g.household_id)?.archived_at,
      ),
      invitedCount = invitedGuests.length,
      children = invitedGuests.filter((g) => g.is_child).length;
    const sessions = rsvpSessions(store);
    const sessionReplies = attendanceCounts(store, includeInvites ? invitedGuests : [], sessions);
    const foodTotals = new Map();
    for (const claim of store.claims)
      foodTotals.set(
        claim.food_item_id,
        (foodTotals.get(claim.food_item_id) || 0) + claim.quantity,
      );
    const available = store.food.filter(
        (f) =>
          !f.archived_at &&
          f.active &&
          f.quantity_needed > (foodTotals.get(f.id) || 0),
      ).length,
      full = store.food.filter(
        (f) =>
          !f.archived_at &&
          f.active &&
          f.quantity_needed <= (foodTotals.get(f.id) || 0),
      ).length;
    return {
      invitedCount,
      children,
      sessionReplies,
      rsvpSessions: sessions,
      available,
      full,
      hidden: store.food.filter((f) => !f.archived_at && !f.active).length,
      contributingHouseholds: new Set([
        ...store.claims.filter(c => c.quantity > 0).map(c => c.household_id),
        ...(store.sessionFood || []).filter(row => Object.values(row.claims).some(c => c.quantity > 0))
          .map(row => row.household_id),
      ]).size,
    };
  }
  function invitationService(contact, guest, delivery) {
    const preferred = contact ? contact.preferred_method : guest?.preferred_contact_method;
    if (delivery === "email" || delivery === "whatsapp") return delivery;
    if (delivery === "sms") return preferred === "sms" ? "sms" : "messages";
    if (delivery) return "none";
    if (contact?.contact_type === "email" || (!contact && preferred === "email" && guest?.email)) return "email";
    if (contact?.contact_type === "phone" || (!contact && guest?.mobile)) {
      if (preferred === "whatsapp" || preferred === "sms") return preferred;
      if (!preferred) return "messages";
    }
    if (!contact && !preferred && guest?.email) return "email";
    return "none";
  }

  function invitationRecords(store, householdId) {
    return store.queue
      .filter(record => record.household_id === householdId)
      .sort((a, b) =>
        (b.created_at || "").localeCompare(a.created_at || "") ||
        (b.updated_at || "").localeCompare(a.updated_at || "") ||
        b.id.localeCompare(a.id),
      );
  }
  function replyComment(store, h) {
    // The final submission may have no comment when the household left one earlier.
    let latest;
    for (const entry of store.submissions || []) {
      if (entry.household_id !== h.id || !entry.comment) continue;
      if (!latest || entry.submission_number > latest.submission_number) latest = entry;
    }
    return latest?.comment;
  }
  function invitationOverview(store, h, { primary, guest, contactChannel, sessionId }) {
    const records = invitationRecords(store, h.id),
      latest = records.find(record => record.status !== "cancelled");
    const sent = records
      .filter((q) => q.status === "sent")
      .map((q) => ({
        q,
        delivery: store.deliveries.find((d) => d.queue_id === q.id),
      }))
      .sort((a, b) =>
        (b.delivery?.confirmed_at || b.q.updated_at || "").localeCompare(
          a.delivery?.confirmed_at || a.q.updated_at || "",
        ),
      );
    const last = sent[0],
      recipient = latest?.recipient_snapshot;
    const channel =
      latest?.channel ||
      (primary ? contactChannel : guest?.preferred_contact_method) ||
      "manual";
    const preferred = primary ? primary.preferred_method : guest?.preferred_contact_method;
    const phone = primary ? primary.contact_type === "phone" && primary.contact_value : guest?.mobile;
    const templateService = phone && !preferred && (channel === "sms" || (!latest && channel === "manual"))
      ? "messages"
      : channel === "postal" ? "manual" : channel;
    const contactName =
      recipient?.contact_name ||
      primary?.contact_name ||
      [guest?.first_name, guest?.last_name].filter(Boolean).join(" ") ||
      window.RSVP_HOUSEHOLD_NAME(h);
    let service = invitationService(primary, guest, latest?.channel);
    const contactValue = recipient?.contact_value || primary?.contact_value ||
      ({ email: guest?.email, messages: guest?.mobile, sms: guest?.mobile, whatsapp: guest?.mobile }[service]) ||
      guest?.mobile || guest?.email || (channel === "postal" ? h.postal_address : "") || "";
    // Guest-mobile snapshots can store the delivery channel in place of "phone".
    const snapshotType = recipient?.contact_type;
    const contactType = (snapshotType === "sms" || snapshotType === "whatsapp" ? "phone" : snapshotType) ||
      (contactValue && contactValue === primary?.contact_value ? primary.contact_type : null) ||
      (contactValue && contactValue === guest?.email ? "email" : contactValue && contactValue === guest?.mobile ? "phone" : null) ||
      (/^[^\s@]+@[^\s@]+$/.test(contactValue) ? "email" : /^\+?[0-9][0-9 ().-]*$/.test(contactValue) ? "phone" : null);
    const expectedType = service === "email" ? "email" : ["messages", "sms", "whatsapp"].includes(service) ? "phone" : null;
    if (!contactValue || !expectedType || contactType !== expectedType) service = "none";
    const guests = store.guests.filter(
      (g) => g.household_id === h.id && !g.archived_at,
    );
    const sessions = rsvpSessions(store);
    const attendance = attendanceCounts(store, guests,
      sessionId ? sessions.filter(session => session.id === sessionId) : sessions);
    const answers = attendance.attending + attendance.declined;
    // An organizer can save draft answers without confirming a session. Only
    // submitted replies qualify for Partially confirmed, even on a live refresh.
    const complete = h.rsvp_state === "locked" || Boolean(h.latest_rsvp_submission_id);
    const confirmed = !complete && (store.submissions?.some(entry =>
      entry.household_id === h.id && (!sessionId ||
        entry.submission_snapshot?.some(answer => answer.session_id === sessionId))) ||
      store.responses.some(row => (row.confirmed || row.last_submission_id) &&
        (!sessionId || row.session_id === sessionId) && guests.some(g => g.id === row.guest_id)));
    const food = foodResponse(store, h, guests, sessionId);
    return {
      h,
      food,
      foodStatus: interestStatus(food),
      latest,
      sent: !!last,
      seen: Number(h.visit_count) > 0,
      lastSent: last?.delivery?.confirmed_at || last?.q.updated_at,
      channel,
      templateService,
      contactName,
      contactValue,
      contactType,
      service,
      guests: guests.length,
      total: answers + attendance.pending,
      answers,
      attendance,
      replied: complete || Boolean(sessionId && confirmed && answers && !attendance.pending),
      partial: !sessionId && confirmed,
      ready: latest?.status === "ready",
    };
  }
  window.RSVP_ADMIN_OVERVIEW = {
    replyComment,
    withGuestOverview,
    eventCounts,
    rsvpSessions,
    invitationOverview,
    invitationRecords,
    invitationService,
    foodInterestStatus,
    foodInterestCounts,
  };
})();
