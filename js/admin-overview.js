// Pure overview projections. Callers provide the current permission-filtered store;
// this module never caches event records, renders controls or performs writes.
(function () {
  "use strict";
  // Compare the full load and the smaller live projection using only answer
  // fields visible to this administrator. Link visits and row order are noise.
  function guestAnswerKey(data, topics) {
    const rows = [];
    if (topics.includes("rsvp:guest-overview:invites")) {
      rows.push(["submissions", Array.isArray(data.submissions) ? data.submissions.length : data.submissions]);
      for (const r of data.responses)
        rows.push(["rsvp", r.guest_id, r.session_id, r.rsvp_status]);
      for (const r of data.accommodation || [])
        rows.push(["stay", r.household_id, r.venue_id, r.revision]);
    }
    if (topics.includes("rsvp:guest-overview:food")) {
      for (const h of data.households)
        if (h.food_interest != null || h.food_confirmed)
          rows.push(["interest", h.id, h.food_interest, !!h.food_confirmed]);
      for (const c of data.claims)
        rows.push(["claim", c.household_id, c.food_item_id, c.quantity]);
      for (const a of data.sessionFood || []) {
        if (a.interest != null || a.confirmed_at)
          rows.push(["food", a.household_id, a.session_id, a.interest, a.confirmed_at]);
        for (const [item, claim] of Object.entries(a.claims || {}))
          rows.push(["item", a.household_id, a.session_id, item, claim.quantity]);
      }
    }
    return rows.map(row => JSON.stringify(row)).sort().join("\n");
  }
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

  // A shared menu has one answer even if several invitations give access to it.
  // Keep the applicable session names beside each answer for household-wide views.
  function foodResponse(store, household, guests, sessionId) {
    const unavailable = { eligible: false, quantity: 0, menus: [] };
    if (household.archived_at || !guests.length) return unavailable;
    const claims = (store.claims || []).filter(c => c.household_id === household.id && c.quantity > 0);
    const event = {
      names: [], sessionIds: [], shared: true, interest: household.food_interest,
      confirmed: household.food_confirmed === true,
      quantity: claims.reduce((sum, c) => sum + c.quantity, 0),
      itemIds: claims.map(c => c.food_item_id),
    };
    const menus = [];
    const answers = new Map((store.sessionFood || []).filter(row => row.household_id === household.id)
      .map(row => [row.session_id, row]));
    let invitations = 0;
    const declinedShared = [];
    for (const session of store.sessions || []) {
      if (!session.is_active || sessionId && session.id !== sessionId) continue;
      const participants = guests.filter(g => invitedTo(store, g, session));
      if (!participants.length) continue;
      invitations++;
      const row = answers.get(session.id);
      if (session.food_mode === "none" || row?.enabled === false) continue;
      const declined = session.requires_rsvp && participants.every(g => store.responses.some(
        r => r.guest_id === g.id && r.session_id === session.id && r.rsvp_status === "declined",
      ));
      if (session.food_mode !== "separate") {
        if (declined) {
          declinedShared.push(session);
          continue;
        }
        if (!event.names.length) menus.push(event);
        event.names.push(session.name);
        event.sessionIds.push(session.id);
        continue;
      }
      const quantity = Object.values(row?.claims || {}).reduce((sum, claim) => sum + claim.quantity, 0);
      if (!declined || quantity) menus.push({
        names: [session.name], sessionIds: [session.id], shared: false, interest: row?.interest, confirmed: !!row?.confirmed_at,
        quantity, itemIds: Object.keys(row?.claims || {}), declined,
      });
    }
    if (!invitations) {
      const assigned = store.defaults?.some(row => row.household_id === household.id) ||
        store.overrides?.some(row => guests.some(g => g.id === row.guest_id));
      if (sessionId || assigned) return unavailable;
      // A household without session assignments can use the event menu.
      menus.push(event);
    }
    // Retain the automatic No on a fully declined invitation and the original
    // event-wide commitments. Do not attach either to another session.
    if (!sessionId && !event.names.length && declinedShared.length &&
        (event.quantity || (declinedShared.length === invitations && event.interest === false))) {
      menus.push({ ...event, names: declinedShared.map(s => s.name), sessionIds: declinedShared.map(s => s.id),
        declined: event.interest !== false });
    }
    const historical = !store.sessions?.length && event.interest != null;
    const active = household.food === false && !historical ? [] : menus.filter(menu => !menu.declined);
    for (const menu of active) {
      // Declining to bring food is a complete answer for that menu.
      if (menu.interest === false && !menu.quantity) menu.confirmed = true;
    }
    const eligible = active.length > 0;
    return {
      eligible, menus: active,
      interest: eligible && active.every(m => typeof m.interest === "boolean") ? active.some(m => m.interest) : null,
      confirmed: eligible && active.every(m => m.confirmed),
      quantity: menus.reduce((sum, m) => sum + m.quantity, 0),
      itemIds: [...new Set(menus.flatMap(m => m.itemIds))],
    };
  }
  function accommodationResponses(store, household, guests, sessionId) {
    if (!store.settings?.accommodation_enabled || household.archived_at) return [];
    const venues = new Map();
    for (const session of store.sessions) {
      if (!session.is_active || sessionId && session.id !== sessionId) continue;
      const venue = store.locations?.find(v => v.id === session.location_id && !v.archived_at && v.accommodation_enabled);
      if (!venue || !household.accommodation_venues?.includes(venue.id)) continue;
      // Before RSVP, an invitation is still pending. A declined session never
      // creates a follow-up. Several invitations to the same venue share one answer.
      const invited = guests.some(g => invitedTo(store, g, session) && !store.responses.some(
        r => r.guest_id === g.id && r.session_id === session.id && r.rsvp_status === "declined",
      ));
      if (!invited) continue;
      if (venues.has(venue.id)) {
        venues.get(venue.id).sessionIds.push(session.id);
        continue;
      }
      const answer = store.accommodation?.find(a => a.household_id === household.id && a.venue_id === venue.id && a.eligible);
      const status = !answer ? "pending" : answer.interest === "maybe" && answer.status === "requested"
        ? "maybe" : answer.status || "no";
      venues.set(venue.id, { id: venue.id, name: venue.name, sessionIds: [session.id], status, revision: answer?.revision });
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

  function responseCutoff(settings, h, session, type) {
    const mode = session[type + "_deadline_mode"];
    if (mode === "none") return null;
    const due = (mode === "custom" ? session : settings)[type + "_deadline"];
    return type === "rsvp" && Date.parse(h.late_submission_until) > Date.parse(due)
      ? h.late_submission_until : due;
  }

  function beforeSending(model) {
    // A new draft can follow an earlier send. A visit or reply without a
    // delivery record is not an instruction to invite that household again.
    return model.latest ? model.latest.status !== "sent" :
      !model.sent && !model.seen && !model.replied && !model.partial;
  }

  function invitationChecks(store, model, { sessionId, now, stays, headlines, validMessage }) {
    const { h, latest } = model, settings = store.settings || {};
    const issues = [];
    const block = (label, action) => issues.push({ label, action, blocking: true });
    const warn = (label, action, detail) => issues.push({ label, action, detail });
    if (model.service === "none" || !model.contactValue?.trim())
      block("Missing contact", latest ? "invitation" : "household");

    // A saved invitation owns its own recipient and content. Its original
    // template may since have changed or been removed.
    if (latest) {
      if (latest.status === "failed" || !validMessage) block("Check invitation text and link", "invitation");
    } else if (invitationFormat(model.channel) !== "none") {
      const matches = (store.invitationTemplates || []).filter(template =>
        templateMatches(template.channels, model.channel) && template.language_tags?.includes(h.language));
      if (!matches.length) block("No matching template", "templates");
      if (matches.length > 1) warn("Choose a template", "invitation");
    }
    const guests = store.guests.filter(g => g.household_id === h.id && !g.archived_at);
    const sessions = store.sessions.filter(s => s.is_active && guests.some(g => invitedTo(store, g, s)));
    if (!sessions.length) block("No guests invited to a session", "household");
    for (const session of sessions) {
      if (!session.requires_rsvp || sessionId && session.id !== sessionId) continue;
      const due = responseCutoff(settings, h, session, "rsvp");
      if (Date.parse(due) < now) warn("RSVP deadline passed", "rsvp", { name: session.name, due });
    }
    // Accommodation belongs to the venue. Filtering to a second session
    // must not report valid access at a different venue as a mismatch.
    if (stays && settings.accommodation_enabled && h.accommodation_venues?.length &&
        !sessions.some(s => h.accommodation_venues.includes(s.location_id) &&
          store.locations.some(v => v.id === s.location_id && v.accommodation_enabled && !v.archived_at)))
      warn("No matching accommodation venue", "household");

    // Language tags are explicit template matches. The guest headline uses
    // the event fallback and then English, independent of template metadata.
    const language = h.language || settings.default_language || "en";
    const disabled = code => store.languages?.some(l => l.language_code === code && l.enabled === false);
    if (disabled(language)) warn("Household language is disabled", "household");
    else if (headlines && !headlines.has(language)) {
      const fallback = [settings.fallback_language, "en"].find(code => code && !disabled(code) && headlines.has(code));
      if (fallback) warn("Invitation headline uses {language}", "headline", { language: fallback });
    }
    return issues;
  }

  // One task per session, shared menu or venue. An invitation extension can leave
  // a mixture of submitted and still-open sessions in the same household.
  function attentionItems(store, model, { sessionId, food, stays, now }) {
    const { h } = model, settings = store.settings || {};
    const guests = store.guests.filter(g => g.household_id === h.id && !g.archived_at);
    if (h.archived_at || !guests.length) return [];
    const people = new Set(guests.map(g => g.id));
    const replies = new Map();
    const submitted = new Set();
    for (const row of store.responses) {
      if (!people.has(row.guest_id)) continue;
      if (!replies.has(row.session_id)) replies.set(row.session_id, new Map());
      replies.get(row.session_id).set(row.guest_id, row.rsvp_status);
      if (row.confirmed || row.last_submission_id) submitted.add(row.session_id);
    }
    for (const submission of store.submissions || []) {
      if (submission.household_id !== h.id) continue;
      for (const answer of submission.submission_snapshot || []) submitted.add(answer.session_id);
    }
    const tasks = [], menus = new Map(), venues = new Map();
    const closed = h.rsvp_state === "locked" || !!h.latest_rsvp_submission_id;
    const undelivered = !model.sent && !model.seen && !closed && !submitted.size;
    const add = (kind, name, due, action, follow = false, required = true, venueId) => {
      const overdue = !!(required && due && Date.parse(due) < now);
      tasks.push({ kind, name, due, action, venueId, overdue, organizer: follow || overdue });
    };
    const pendingDelivery = [];
    for (const session of store.sessions) {
      if (!session.is_active || sessionId && session.id !== sessionId) continue;
      const invited = guests.filter(g => invitedTo(store, g, session));
      if (!invited.length) continue;
      const answers = invited.map(g => replies.get(session.id)?.get(g.id));
      const declined = session.requires_rsvp && answers.every(a => a === "declined");
      const due = session.requires_rsvp ? responseCutoff(settings, h, session, "rsvp") : null;
      if (declined) continue;
      if (undelivered) pendingDelivery.push({ name: session.name, due });
      else if (session.requires_rsvp && !closed && !submitted.has(session.id))
        add("RSVP", session.name, due, "rsvp");
      const place = session.location_id;
      if (stays && settings.accommodation_enabled && h.accommodation_venues?.includes(place)) {
        const venue = store.locations?.find(v => v.id === place && v.accommodation_enabled && !v.archived_at);
        if (venue) {
          if (!venues.has(place)) venues.set(place, { venue, accepted: [] });
          if (answers.includes("attending")) venues.get(place).accepted.push(due);
        }
      }
      if (!food || !settings.food_enabled || !h.food || session.food_mode === "none") continue;
      const row = store.sessionFood?.find(r => r.household_id === h.id && r.session_id === session.id);
      if (row?.enabled === false) continue;
      const separate = session.food_mode === "separate";
      const key = separate ? session.id : "shared";
      if (!menus.has(key)) menus.set(key, {
        names: [], due: responseCutoff(settings, h, separate ? session : {}, "food"),
        interest: separate ? row?.interest : h.food_interest,
        confirmed: separate ? !!row?.confirmed_at : h.food_confirmed,
      });
      menus.get(key).names.push(session.name);
    }
    if (pendingDelivery.length) {
      const due = pendingDelivery.map(d => d.due).filter(Boolean).sort((a,b) => Date.parse(a) - Date.parse(b))[0];
      add("Invitation", pendingDelivery.map(d => d.name).join(", "), due, "invitation", true);
    }
    if (!undelivered) for (const [key, menu] of menus) {
      if (menu.confirmed || menu.interest === false || settings.food_stage === "interest" && menu.interest === true) continue;
      add("Food", menu.names.join(", "), menu.due, key === "shared" ? "rsvp" : "invitation");
    }
    for (const [id, { venue, accepted }] of venues) {
      const answer = store.accommodation?.find(a => a.household_id === h.id && a.venue_id === id && a.eligible);
      if (answer?.status === "arranged" || answer?.interest === "no") continue;
      if (answer?.interest === "yes" || answer?.interest === "maybe") {
        add("Accommodation", venue.name, null, "stay", true, false, id);
      } else if (settings.accommodation_required && accepted.length && !closed && !undelivered) {
        // A stay is answered once. A later open session still allows a reply.
        const due = accepted.every(Boolean) ? accepted.sort((a,b) => Date.parse(b) - Date.parse(a))[0] : null;
        add("Accommodation", venue.name, due, "invitation");
      }
    }
    return tasks;
  }

  function attendanceCounts(store, guests, sessions, bySession) {
    const counts = { attending: 0, declined: 0, pending: 0 };
    for (const guest of guests)
      for (const session of sessions) {
        if (!invitedTo(store, guest, session)) continue;
        const answer = store.responses.find(
          row => row.guest_id === guest.id && row.session_id === session.id,
        )?.rsvp_status;
        const status = answer === "attending" || answer === "declined" ? answer : "pending";
        counts[status]++;
        if (bySession) {
          if (!bySession.has(session)) bySession.set(session, { attending: 0, declined: 0, pending: 0 });
          bySession.get(session)[status]++;
        }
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
    const selected = sessionId ? sessions.find(session => session.id === sessionId) : null;
    const people = selected ? guests.filter(g => invitedTo(store, g, selected)) : guests;
    const bySession = new Map();
    const attendance = attendanceCounts(store, people, selected ? [selected] : sessions, bySession);
    const answers = attendance.attending + attendance.declined;
    // An organizer can save draft answers without confirming a session. Only
    // submitted replies qualify for Partially confirmed, even on a live refresh.
    const complete = h.rsvp_state === "locked" || Boolean(h.latest_rsvp_submission_id);
    const submitted = new Set();
    let hasSubmission = false;
    if (!complete) {
      for (const entry of store.submissions || []) {
        if (entry.household_id !== h.id) continue;
        hasSubmission = true;
        for (const answer of entry.submission_snapshot || []) submitted.add(answer.session_id);
      }
      for (const row of store.responses) {
        if ((row.confirmed || row.last_submission_id) && guests.some(g => g.id === row.guest_id))
          submitted.add(row.session_id);
      }
    }
    const confirmed = sessionId ? submitted.has(sessionId) : hasSubmission || submitted.size > 0;
    const food = foodResponse(store, h, guests, sessionId);
    const accommodation = accommodationResponses(store, h, guests, sessionId);
    // A filter narrows the answers, but never changes how many sessions this household is invited to.
    const active = store.sessions.filter(s => s.is_active);
    let sessionCount = 0;
    const sessionAnswers = active.flatMap((s, index) => {
      const counts = bySession.get(s);
      if (!counts && !guests.some(g => invitedTo(store, g, s))) return [];
      sessionCount++;
      if (sessionId && s.id !== sessionId) return [];
      return [{
        id: s.id, number: index + 1, name: s.name, attendance: counts,
        replied: !!counts && !counts.pending && (complete || submitted.has(s.id)),
        menu: food.menus.find(menu => menu.sessionIds.includes(s.id)),
        stay: accommodation.find(answer => answer.sessionIds.includes(s.id)),
      }];
    });
    return {
      h,
      food,
      accommodation,
      sessionAnswers,
      sessionCount,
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
      guests: people.length,
      children: people.filter(g => g.is_child).length,
      total: answers + attendance.pending,
      answers,
      attendance,
      replied: complete || Boolean(sessionId && confirmed && answers && !attendance.pending),
      partial: !sessionId && confirmed,
      ready: latest?.status === "ready",
    };
  }
  // Combine pairs only when needed. The first member in the saved order
  // determines the column position and which summary sits on top.
  function progressLayout(ids) {
    const columns = ids.map(id => [id]);
    for (const pair of [["invites", "rsvp"], ["food", "stay"]]) {
      if (columns.length <= 3) break;
      const [first, second] = pair.map(id => columns.findIndex(column => column.includes(id))).sort((a, b) => a - b);
      if (first < 0) continue;
      columns[first].push(...columns[second]);
      columns.splice(second, 1);
    }
    const layout = new Map();
    columns.forEach((column, index) => column.forEach((id, row) => {
      layout.set(id, { column: index + 1, stack: column.length === 1 ? "single" : row ? "bottom" : "top" });
    }));
    return layout;
  }

  window.RSVP_ADMIN_OVERVIEW = {
    progressLayout,
    invitedTo,
    replyComment,
    guestAnswerKey,
    withGuestOverview,
    eventCounts,
    rsvpSessions,
    attentionItems,
    beforeSending,
    invitationChecks,
    invitationOverview,
    invitationRecords,
    invitationService,
    invitationFormat,
    invitationRecipient,
    templateMatches,
    foodResponse,
    foodInterestStatus,
    foodInterestCounts,
  };
})();
