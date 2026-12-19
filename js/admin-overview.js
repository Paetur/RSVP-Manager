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
      ...(snapshot.accommodation ? { accommodation: snapshot.accommodation } : {}),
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
    const claims = (store.claims || []).filter(claim => claim.household_id === household.id && claim.quantity > 0);
    const event = {
      interest: household.food_interest,
      confirmed: household.food_confirmed === true,
      quantity: claims.reduce((sum, claim) => sum + claim.quantity, 0),
      itemIds: claims.map(claim => claim.food_item_id),
    };
    const unavailable = { eligible: false, quantity: 0 };
    if (household.archived_at || !guests.length) return unavailable;
    const sessions = (store.sessions || []).filter(s => s.is_active);
    // Retain an existing answer in reports, but never chase a blocked household for a reply.
    const eligible = household.food !== false || (!sessionId && event.interest != null);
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
      if (!declined || quantity) menus.push({ interest: row?.interest, confirmed: !!row?.confirmed_at, quantity,
        itemIds: Object.keys(row?.claims || {}) });
    }
    if (!independent) {
      if (!invited) {
        const assigned = store.defaults?.some(row => row.household_id === household.id) ||
          store.overrides?.some(row => guests.some(g => g.id === row.guest_id));
        return sessionId || assigned ? unavailable : { ...event, eligible };
      }
      if (!shared || (!sharedAttending && !event.quantity && event.interest == null)) return unavailable;
      return { ...event, eligible };
    }
    if (shared && (sharedAttending || event.quantity || event.confirmed)) menus.push(event);
    if (!menus.length) return unavailable;
    // Count a household once. A partial reply stays pending until all its menus
    // have answers. Declining to bring food is a completed answer for that menu.
    return {
      eligible,
      interest: menus.every(m => typeof m.interest === "boolean") ? menus.some(m => m.interest) : null,
      confirmed: menus.every(m => m.confirmed || (m.interest === false && !m.quantity)),
      quantity: menus.reduce((sum, m) => sum + m.quantity, 0),
      itemIds: [...new Set(menus.flatMap(m => m.itemIds))],
    };
  }
  function accommodationResponses(store, household, guests, sessionId) {
    if (!store.settings?.accommodation_enabled || household.archived_at) return [];
    const venues = new Map();
    for (const session of store.sessions) {
      if (!session.is_active || sessionId && session.id !== sessionId || venues.has(session.location_id)) continue;
      const venue = store.locations?.find(v => v.id === session.location_id && !v.archived_at && v.accommodation_enabled);
      if (!venue || !household.accommodation_venues?.includes(venue.id)) continue;
      // Before RSVP, an invitation is still pending. A declined session never
      // creates a follow-up. Several invitations to the same venue share one answer.
      const invited = guests.some(g => invitedTo(store, g, session) && !store.responses.some(
        r => r.guest_id === g.id && r.session_id === session.id && r.rsvp_status === "declined",
      ));
      if (!invited) continue;
      const answer = store.accommodation?.find(a => a.household_id === household.id && a.venue_id === venue.id && a.eligible);
      const status = !answer ? "pending" : answer.interest === "maybe" && answer.status === "requested"
        ? "maybe" : answer.status || "no";
      venues.set(venue.id, { id: venue.id, name: venue.name, status, revision: answer?.revision });
    }
    // Lead with outstanding requests even when other venues are already arranged.
    const priority = ["requested", "maybe", "contacted", "pending", "arranged", "no"];
    return [...venues.values()].sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status));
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
  // Formats control content and grouping. Routes control handoff and are
  // captured on each delivery, independent of later contact changes.
  function invitationFormat(service) {
    if (service === "whatsapp" || service === "messages") return "messages";
    return service === "email" || service === "sms" ? service : "none";
  }
  function templateMatches(channels, service) {
    return channels.includes(service) || (invitationFormat(service) === "messages" &&
      channels.some(channel => invitationFormat(channel) === "messages"));
  }
  function invitationRecipient(contact, guest, service) {
    if (invitationFormat(service) === "none") return "";
    const type = service === "email" ? "email" : "phone";
    if (contact) return contact.contact_type === type ? contact.contact_value || "" : "";
    return (type === "email" ? guest?.email : guest?.mobile) || "";
  }
  function invitationService(contact, guest, delivery) {
    const preferred = contact ? contact.preferred_method : guest?.preferred_contact_method;
    if (delivery) return invitationFormat(delivery) === "none" ? "none" : delivery;
    if (contact?.contact_type === "email" || (!contact && preferred === "email" && guest?.email)) return "email";
    if (contact?.contact_type === "phone" || (!contact && guest?.mobile)) {
      if (["messages", "whatsapp", "sms"].includes(preferred)) return preferred;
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
    let service = invitationService(primary, guest, latest?.channel || h.invitation_method);
    const channel = latest?.channel || (service === "none" ? contactChannel || "manual" : service);
    const templateService = channel === "postal" ? "manual" : channel;
    const contactName =
      recipient?.contact_name ||
      primary?.contact_name ||
      [guest?.first_name, guest?.last_name].filter(Boolean).join(" ") ||
      window.RSVP_HOUSEHOLD_NAME(h);
    const contactValue = recipient?.contact_value || invitationRecipient(primary, guest, service) ||
      (service === "none" ? primary?.contact_value || (channel === "postal" ? h.postal_address : "") : "") || "";
    // Guest-mobile snapshots can store the delivery channel in place of "phone".
    const snapshotType = recipient?.contact_type;
    const contactType = (["sms", "messages", "whatsapp"].includes(snapshotType) ? "phone" : snapshotType) ||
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
      accommodation: accommodationResponses(store, h, guests, sessionId),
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
      format: invitationFormat(service),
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
    invitedTo,
    replyComment,
    withGuestOverview,
    eventCounts,
    rsvpSessions,
    invitationOverview,
    invitationRecords,
    invitationService,
    invitationFormat,
    invitationRecipient,
    templateMatches,
    foodInterestStatus,
    foodInterestCounts,
  };
})();
