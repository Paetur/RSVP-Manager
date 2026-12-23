// Pure projections: no browser, account, database or mutable application globals.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const context = { window: {} };
vm.runInNewContext(fs.readFileSync("js/household-name.js", "utf8"), context);
vm.runInNewContext(fs.readFileSync("js/admin-overview.js", "utf8"), context);
const { eventCounts, invitationOverview, guestAnswerKey, progressLayout } = context.window.RSVP_ADMIN_OVERVIEW;
const placements = ids => {
  const layout = progressLayout(ids);
  return ids.map(id => [layout.get(id).column, layout.get(id).stack]);
};
assert.deepEqual(placements(["stay", "tasks", "food", "rsvp", "invites"]),
  [[1, "top"], [2, "single"], [1, "bottom"], [3, "top"], [3, "bottom"]], "paired summaries respect custom order");
assert.deepEqual(placements(["tasks", "food", "invites", "stay"]),
  [[1, "single"], [2, "top"], [3, "single"], [2, "bottom"]], "Food pairs with Accommodation if RSVP is hidden");
assert.deepEqual(placements(["tasks", "food", "stay"]),
  [[1, "single"], [2, "single"], [3, "single"]], "three summaries keep separate columns");
const topics = ["rsvp:guest-overview:invites", "rsvp:guest-overview:food"];
const loaded = {
  submissions: [{ id: "reply" }],
  households: [{ id: "one", food_interest: false }, { id: "two", visit_count: 2 }],
  responses: [{ guest_id: "g", session_id: "s", rsvp_status: "attending", last_submission_id: "reply" }],
  accommodation: [{ household_id: "one", venue_id: "v", revision: "before", notes: "test" }],
  sessionFood: [{ household_id: "one", session_id: "s", claims: { a: { quantity: 2, comment: "test" } } }],
  claims: [{ household_id: "one", food_item_id: "b", quantity: 1 }],
};
const answerSnapshot = {
  ...loaded, submissions: 1, households: [{ id: "two", visit_count: 3 }, { id: "one", food_interest: false }],
  responses: [{ guest_id: "g", session_id: "s", rsvp_status: "attending", confirmed: true }],
  accommodation: [{ household_id: "one", venue_id: "v", revision: "before" }],
  sessionFood: [{ household_id: "one", session_id: "s", claims: { a: { quantity: 2 } } }],
};
const baseline = guestAnswerKey(loaded, topics);
assert.equal(guestAnswerKey(answerSnapshot, topics), baseline, "visits, row order and details absent from the live projection are ignored");
for (const change of [
  { submissions: 2 }, { responses: [] }, { households: [] }, { claims: [] },
  { accommodation: [{ ...answerSnapshot.accommodation[0], revision: "after" }] },
  { sessionFood: [{ ...answerSnapshot.sessionFood[0], claims: { a: { quantity: 3 } } }] },
]) assert.notEqual(guestAnswerKey({ ...answerSnapshot, ...change }, topics), baseline);
assert.equal(guestAnswerKey(answerSnapshot, [topics[0]]), guestAnswerKey({ ...answerSnapshot, claims: [] }, [topics[0]]));
const plain = (value) => JSON.parse(JSON.stringify(value));
const h = { id: "h", household_name: "Example", rsvp_state: "open" };
const store = {
  households: [h, { id: "archived", archived_at: "2026-01-01" }],
  guests: [
    { id: "adult", household_id: "h" },
    { id: "child", household_id: "h", is_child: true },
    { id: "gone", household_id: "h", archived_at: "2026-01-01" },
    { id: "hidden", household_id: "archived" },
  ],
  sessions: [
    { id: "s", is_active: true, requires_rsvp: true },
    { id: "optional", is_active: true, requires_rsvp: false },
    { id: "inactive", is_active: false, requires_rsvp: true },
  ],
  defaults: [{ household_id: "h", session_id: "s", is_invited: true }],
  overrides: [{ guest_id: "child", session_id: "s", is_invited: false }],
  responses: [{ guest_id: "adult", session_id: "s", rsvp_status: "attending" }],
  food: [
    { id: "available", active: true, quantity_needed: 3 },
    { id: "full", active: true, quantity_needed: 1 },
    { id: "hidden", active: false, quantity_needed: 5 },
    {
      id: "archived",
      active: true,
      quantity_needed: 1,
      archived_at: "2026-01-01",
    },
  ],
  claims: [
    { food_item_id: "available", household_id: "h", quantity: 1 },
    { food_item_id: "full", household_id: "h", quantity: 1 },
    { food_item_id: "available", household_id: "other", quantity: 0 },
  ],
  queue: [
    {
      id: "sent",
      household_id: "h",
      status: "sent",
      created_at: "2026-01-01",
      updated_at: "2026-01-02",
      channel: "email",
    },
    {
      id: "followup",
      household_id: "h",
      status: "draft",
      created_at: "2026-02-01",
      channel: "sms",
      recipient_snapshot: {
        contact_name: "Snapshot",
        contact_value: "synthetic",
      },
    },
  ],
  deliveries: [{ queue_id: "sent", confirmed_at: "2026-01-03" }],
};
const original = structuredClone(store);
let counts = plain(eventCounts(store, true));
assert.equal(counts.invitedCount, 2);
assert.equal(counts.children, 1);
assert.deepEqual(counts.sessionReplies, {
  attending: 1,
  declined: 0,
  pending: 0,
});
assert.equal(counts.rsvpSessions.length, 1);
assert.deepEqual(
  [counts.available, counts.full, counts.hidden, counts.contributingHouseholds],
  [1, 1, 1, 1],
);
assert.deepEqual(plain(eventCounts(store, false)).sessionReplies, {
  attending: 0,
  declined: 0,
  pending: 0,
});
const contact = {
  primary: { contact_name: "Current", contact_value: "current" },
  guest: { first_name: "Adult", last_name: "Example" },
  contactChannel: "email",
};
let model = plain(invitationOverview(store, h, contact));
const partial = { ...store, submissions: [
  { id: "first", household_id: "h", submission_number: 1, comment: "Early reply",
    is_partial: true, submission_snapshot: [{ guest_id: "adult", session_id: "s", status: "attending" }] },
  { id: "another", household_id: "other", submission_number: 2, comment: "Another household", is_partial: true },
] };
assert.equal(invitationOverview(partial, h, contact).replied, false);
assert.equal(invitationOverview(partial, h, { ...contact, sessionId: "s" }).replied, true);
assert.equal(context.window.RSVP_ADMIN_OVERVIEW.replyComment(partial, h), "Early reply");
assert.equal(model.partial, false, "a draft response has no submission");
assert.equal(invitationOverview(partial, h, contact).partial, true);
const extension = { ...partial,
  sessions: [...store.sessions, { id: "brunch", is_active: true, requires_rsvp: true }],
  defaults: [...store.defaults, { household_id: h.id, session_id: "brunch", is_invited: true }],
  submissions: [{ ...partial.submissions[0], is_partial: false }],
};
assert.equal(invitationOverview(extension, h, contact).partial, true);
assert.equal(invitationOverview(extension, h, { ...contact, sessionId: "s" }).replied, true);
const pending = invitationOverview(extension, h, { ...contact, sessionId: "brunch" });
assert.equal(pending.sessionCount, 2, "filtering to one session retains the household's numbering");
assert.equal(model.sessionCount, 1, "uninvited active sessions do not count");
const exceptions = { ...extension, overrides: [...extension.overrides,
  { guest_id: "adult", session_id: "s", is_invited: false }] };
const onlyBrunch = invitationOverview(exceptions, h, { ...contact, sessionId: "brunch" });
assert.equal(onlyBrunch.sessionCount, 1, "individual exceptions can leave only one invited session");
assert.equal(onlyBrunch.sessionAnswers[0].number, 3, "the internal event number remains stable");
assert.equal(pending.replied || pending.partial, false, "the new session is awaiting a reply");
assert.equal(context.window.RSVP_ADMIN_OVERVIEW.replyComment(extension, h), "Early reply");
const live = { ...extension, submissions: [], responses: [{ ...store.responses[0], confirmed: true }] };
assert.equal(invitationOverview(live, h, contact).partial, true, "a live confirmation precedes a full reload");
assert.deepEqual(plain(invitationOverview(live, h, contact).sessionAnswers.map(s => [s.number, s.replied])),
  [[1, true], [3, false]], "an invitation extension keeps the confirmed reply and the event's session numbers");
assert.equal(invitationOverview(store, h, contact).sessionAnswers[0].replied, false, "a draft is not a confirmed session");
assert.equal(invitationOverview(live, { ...h, rsvp_state: "locked" }, contact).partial, false);
assert.equal(model.latest.id, "followup");
assert.equal(model.sent, true); // A new draft must not erase prior sending history.
assert.equal(model.ready, false);
assert.equal(model.lastSent, "2026-01-03");
assert.equal(model.channel, "sms");
assert.equal(model.contactName, "Snapshot");
assert.equal(model.contactValue, "synthetic");
assert.deepEqual(model.attendance, { attending: 1, declined: 0, pending: 0 });
assert.deepEqual(
  [model.guests, model.total, model.answers, model.replied],
  [2, 1, 1, false],
);
assert.deepEqual(store, original); // Sorting and projections must not mutate the store.
store.overrides = [];
store.responses.push({
  guest_id: "child",
  session_id: "s",
  rsvp_status: "declined",
});
store.queue[1].status = "ready";
h.rsvp_state = "locked";
model = plain(invitationOverview(store, h, contact));
assert.deepEqual(model.attendance, { attending: 1, declined: 1, pending: 0 });
assert.deepEqual(
  [model.total, model.answers, model.ready, model.replied],
  [2, 2, true, true],
);
counts = plain(eventCounts(store, true));
assert.deepEqual(counts.sessionReplies, {
  attending: 1,
  declined: 1,
  pending: 0,
});
store.responses = [];
assert.deepEqual(plain(eventCounts(store, true)).sessionReplies, {
  attending: 0,
  declined: 0,
  pending: 2,
});
store.queue = [];
model = plain(
  invitationOverview(store, h, {
    guest: {
      first_name: "Fallback",
      email: "example.invalid",
      preferred_contact_method: "email",
    },
  }),
);
assert.deepEqual(
  [model.channel, model.contactName, model.contactValue, model.sent],
  ["email", "Fallback", "example.invalid", false],
);
console.log(
  "PASS overview projections: archive/permission boundaries, invitation overrides, food availability, sent/follow-up separation, recipient snapshots, fresh data and input immutability.",
);

const { foodInterestStatus, foodInterestCounts } =
  context.window.RSVP_ADMIN_OVERVIEW;
const interestStore = {
  households: [
    { id: "yes", food_interest: true, food: false },
    { id: "no", food_interest: false },
    { id: "null", food_interest: null },
    { id: "archived", food_interest: true, archived_at: "2026-01-01" },
    { id: "group", food_interest: true },
    { id: "archived-guest", food_interest: true },
  ],
  guests: [
    { household_id: "yes" },
    { household_id: "no" },
    { household_id: "null" },
    { household_id: "archived" },
    { household_id: "archived-guest", archived_at: "2026-01-01" },
  ],
};
assert.deepEqual(plain(foodInterestCounts(interestStore)), {
  yes: 1,
  no: 1,
  unanswered: 1,
});
assert.equal(
  foodInterestStatus(interestStore, interestStore.households[0]),
  "yes",
  "Food access does not change saved interest",
);
assert.equal(
  foodInterestStatus(interestStore, interestStore.households[4]),
  "ineligible",
  "Empty grouping households do not count",
);
console.log(
  "PASS food-interest projection: active households with guests only; Yes/No/null separate from food access and commitments.",
);

vm.runInNewContext(fs.readFileSync("js/admin-invite-views.js", "utf8"), context);
const { foodStatus } = context.window.RSVP_ADMIN_INVITE_VIEWS;
const { withGuestOverview } = context.window.RSVP_ADMIN_OVERVIEW;
const plan = {
  ...original,
  households: [{ ...original.households[0], food: true, food_interest: true, food_confirmed: true }],
  sessions: [
    { id: "s", is_active: true, food_mode: "event" },
    { id: "shared", is_active: true, food_mode: "event" },
    { id: "dinner", is_active: true, food_mode: "separate", requires_rsvp: true },
    { id: "brunch", is_active: true, food_mode: "separate" },
    { id: "ceremony", is_active: true, food_mode: "none" },
  ],
  defaults: ["s", "shared", "dinner", "brunch", "ceremony"].map(session_id =>
    ({ household_id: "h", session_id, is_invited: true })),
  sessionFood: [
    { household_id: "h", session_id: "brunch", enabled: false, claims: {} },
    { household_id: "other", session_id: "dinner", interest: true, claims: { cake: { quantity: 1 } } },
  ],
};
const summary = (data, sessionId) => invitationOverview(data, data.households[0], { ...contact, sessionId });
assert.equal(summary(plan).food.quantity, 2, "Two shared invitations use the same claims once");
assert.equal(foodStatus(summary(plan), "selection"), "food-pending", "Dinner still needs an answer");
assert.equal(foodStatus(summary(plan, "ceremony"), "interest"), null);
assert.equal(foodStatus(summary(plan, "brunch"), "selection"), null);
assert.equal(foodStatus(summary(plan, "shared"), "selection"), "food-confirmed");
assert.deepEqual(plain(foodInterestCounts(plan)), { yes: 0, no: 0, unanswered: 1 });
const updated = withGuestOverview(plan, {
  ...plan, submissions: 1, sessionFood: [
    ...plan.sessionFood,
    { household_id: "h", session_id: "dinner", enabled: true, interest: true,
      confirmed_at: "2030-01-01", claims: { cake: { quantity: 3 } } },
  ],
});
assert.equal(foodStatus(summary(updated), "selection"), "food-confirmed");
assert.equal(summary(updated).food.quantity, 5);
assert.equal(summary(updated, "dinner").food.quantity, 3);
assert.deepEqual(plain(summary(updated, "dinner").food.itemIds), ["cake"]);
const historical = summary({ ...updated, households: [{ ...h, food: false }] }, "dinner");
assert.equal(historical.food.quantity, 3, "A saved assignment survives without current food access");
assert.equal(foodStatus(historical, "selection"), null, "Do not prompt for an ineligible reply");
assert.equal(eventCounts(updated, false).contributingHouseholds, 2, "Deduplicate across all menus");
assert.deepEqual(plain(foodInterestCounts(updated)), { yes: 1, no: 0, unanswered: 0 });
const overrides = ["adult", "child"].map(guest_id => ({ guest_id, session_id: "dinner", is_invited: false }));
assert.equal(foodStatus(summary({ ...plan, overrides }), "selection"), "food-confirmed");
const declined = { ...plan, sessionFood: [...plan.sessionFood,
  { household_id: "h", session_id: "dinner", interest: false, claims: {} }] };
assert.equal(foodStatus(summary(declined), "selection"), "food-confirmed");
assert.equal(summary(declined, "dinner").foodStatus, "no");
console.log("PASS independent menu status, shared quantities, no-food sessions and live household counts.");

const restricted = {
  ...plan, households: [{ ...h, food: true }], claims: [],
  sessions: ["s", "shared"].map(id => ({ id, food_mode: "event", is_active: true, requires_rsvp: true })),
  sessionFood: [{ household_id: "h", session_id: "shared", enabled: false, claims: {} }],
};
assert.equal(foodStatus(summary(restricted, "shared"), "interest"), null);
const oneMenu = { ...restricted, households: [{ ...h, food: true, food_interest: true }],
  sessions: restricted.sessions.map(s => ({ ...s, name: s.id === "s" ? "Dinner" : "Reception" })) };
assert.deepEqual(plain(summary(oneMenu).food.menus.map(m => m.names)), [["Dinner"]]);
assert.equal(summary(oneMenu, "shared").foodStatus, "ineligible");
assert.equal(summary(oneMenu, "s").foodStatus, "yes");
const noFood = { ...oneMenu, sessionFood: [], sessions: [
  oneMenu.sessions[0], { ...oneMenu.sessions[1], food_mode: "none" }] };
assert.deepEqual(plain(summary(noFood).food.menus.map(m => m.names)), [["Dinner"]]);
assert.deepEqual(plain(foodInterestCounts(noFood)), { yes: 1, no: 0, unanswered: 0 });
assert.equal(summary(noFood, "shared").foodStatus, "ineligible");
assert.deepEqual(plain(summary({ ...oneMenu, sessionFood: [] }).food.menus.map(m => m.names)), [["Dinner", "Reception"]]);
assert.deepEqual(plain(summary({ ...oneMenu, households: [{ ...oneMenu.households[0], food: false }] }).food.menus), []);
assert.equal(foodStatus(summary(restricted), "interest"), "food-pending");
assert.equal(foodStatus(summary({ ...restricted, households: [{ ...h, food: false }] }), "interest"), null);
assert.equal(foodStatus(summary({ ...restricted, responses: ["adult", "child"].map(guest_id =>
  ({ guest_id, session_id: "s", rsvp_status: "declined" })) }), "interest"), null);

const stays = {
  ...original,
  households: [{ ...h, accommodation_venues: ["hall", "house"] }],
  settings: { accommodation_enabled: true },
  locations: ["hall", "house", "park"].map(id => ({ id, name: id, accommodation_enabled: id !== "park" })),
  sessions: ["s", "brunch", "dinner", "picnic"].map((id, i) => ({
    id, location_id: ["hall", "hall", "house", "park"][i], is_active: true, requires_rsvp: true,
  })),
  defaults: ["s", "brunch", "dinner", "picnic"].map(session_id => ({ household_id: "h", session_id, is_invited: true })),
  accommodation: [
    { household_id: "h", venue_id: "hall", eligible: true, interest: "yes", status: "arranged", notes: "Private" },
    { household_id: "other", venue_id: "house", eligible: true, interest: "yes", status: "arranged" },
  ],
};
const stayStates = (data, session) => plain(summary(data, session).accommodation.map(a => [a.name, a.status]));
assert.deepEqual(stayStates(stays), [["house", "pending"], ["hall", "arranged"]], "One answer per participating venue");
assert.deepEqual(stayStates({ ...stays, households: [h] }), [], "Missing household access does not imply permission");
assert.deepEqual(stayStates({ ...stays, households: [{ ...h, accommodation_venues: ["house"] }] }),
  [["house", "pending"]], "Answers from other venues do not grant access");
assert.deepEqual(stayStates(stays, "brunch"), [["hall", "arranged"]]);
const repeated = { ...stays, sessions: stays.sessions.map(s => ({ ...s, name: "Reception" })),
  sessionFood: [{ session_id: "brunch", household_id: h.id, enabled: false }] };
assert.deepEqual(plain(summary(repeated).sessionAnswers.map(s => [s.number, !!s.menu, s.stay?.status ?? null])),
  [[1, true, "arranged"], [2, false, "arranged"], [3, true, "pending"], [4, true, null]],
  "same-name sessions share only the right venue and permitted menus");
assert.deepEqual(plain(summary(repeated, "brunch").sessionAnswers.map(s => s.number)), [2]);
assert.deepEqual(plain(summary({ ...repeated, responses: ["adult","child"].map(guest_id =>
  ({ guest_id, session_id: "s", rsvp_status: "declined" })) }).sessionAnswers.map(s => s.stay?.id ?? null)),
  [null, "hall", "house", null], "a declined session cannot inherit a stay from another session at its venue");
assert.deepEqual(stayStates(stays, "picnic"), []);
assert.deepEqual(stayStates({ ...stays, settings: {} }), []);
assert.deepEqual(stayStates({ ...stays, overrides }, "dinner"), [], "Respect individual exceptions");
const request = { household_id: "h", venue_id: "house", eligible: true, interest: "yes", status: "requested", revision: "r1" };
const changed = withGuestOverview(stays, {
  ...stays, submissions: 1, accommodation: [...stays.accommodation, request],
});
assert.deepEqual(stayStates(changed), [["house", "requested"], ["hall", "arranged"]], "Prioritize new requests");
assert.equal(Object.hasOwn(summary(changed).accommodation[1], "notes"), false, "No accommodation notes in the list model");
assert.deepEqual(stayStates({ ...changed, accommodation: [{ ...request, eligible: false }] }, "dinner"), [["house", "pending"]]);
assert.deepEqual(stayStates({ ...changed, responses: ["adult", "child"].map(guest_id =>
  ({ guest_id, session_id: "dinner", rsvp_status: "declined" })) }, "dinner"), []);
console.log("PASS accommodation venue grouping, session filtering, eligibility, guest updates and follow-up priority.");

// A session reply is per household, accommodation is per venue and a shared menu is answered once.
{
  const { attentionItems } = context.window.RSVP_ADMIN_OVERVIEW;
  const event = { ...store, settings: { rsvp_deadline: "2025-01-01", accommodation_enabled: true,
    accommodation_required: false, food_enabled: true, food_stage: "interest", food_deadline: "2025-03-01" },
    locations: [{ id: "hall", name: "Hall", accommodation_enabled: true }],
    sessions: ["Morning", "Dinner"].map((name, index) => ({ id: name, name, is_active: true, requires_rsvp: true,
      location_id: "hall", rsvp_deadline_mode: index ? "custom" : "event", rsvp_deadline: "2025-02-01" })),
    defaults: ["Morning", "Dinner"].map(session_id => ({ session_id, household_id: h.id, is_invited: true })),
    overrides: [], responses: [{ guest_id: "adult", session_id: "Morning", rsvp_status: "attending", last_submission_id: "saved" }],
    submissions: [], accommodation: [], sessionFood: [] };
  const household = { id: h.id, rsvp_state: "open", accommodation_venues: ["hall"], food: true };
  const tasks = (opts = {}) => attentionItems(event, { h: household, sent: true },
    { food: true, stays: true, now: Date.parse("2025-04-01"), ...opts });
  assert.deepEqual(Array.from(tasks(), x => x.name), ["Dinner", "Morning, Dinner"]);
  assert.equal(tasks().filter(x => x.overdue).length, 2);
  household.late_submission_until = "2025-05-01";
  assert.equal(tasks()[0].overdue, false);
  assert.equal(tasks()[0].due, household.late_submission_until);
  event.sessions[1].rsvp_deadline_mode = "none";
  assert.equal(tasks()[0].due, null);
  event.settings.accommodation_required = true;
  assert.equal(tasks().filter(x => x.kind === "Accommodation").length, 1);
  event.accommodation.push({ household_id: h.id, venue_id: "hall", eligible: true, interest: "maybe", status: "requested" });
  const request = tasks().find(x => x.kind === "Accommodation");
  assert.ok(request.organizer && !request.overdue);
  assert.equal(tasks({ food: false, stays: false }).length, 1);
  event.accommodation[0].status = "arranged";
  assert.equal(tasks().some(x => x.kind === "Accommodation"), false);
  event.sessions[1].food_mode = "separate";
  event.sessions[1].food_deadline_mode = "none";
  assert.equal(tasks({ sessionId: "Dinner" }).some(x => x.overdue), false);
  household.food_interest = true;
  assert.equal(tasks({ sessionId: "Morning" }).length, 0);
  event.settings.food_stage = "selection";
  assert.equal(tasks({ sessionId: "Morning" })[0].kind, "Food");
  household.food_confirmed = true;
  assert.equal(tasks({ sessionId: "Morning" }).length, 0);
  event.accommodation[0].status = "requested";
  event.responses = event.sessions.flatMap(session => ["adult","child"].map(guest_id => ({
    guest_id, session_id: session.id, rsvp_status: "declined", last_submission_id: "saved",
  })));
  assert.equal(tasks().length, 0);
  console.log("PASS household attention, session deadlines, extensions, shared menus, declined venues and arranged stays.");
}

{
  const { beforeSending, invitationChecks } = context.window.RSVP_ADMIN_OVERVIEW;
  const household = { ...h, language: "de", accommodation_venues: ["v"] };
  const model = { h: household, service: "whatsapp", channel: "whatsapp", contactValue: "123" };
  const template = { channels: ["messages"], language_tags: ["de"] };
  const event = {
    ...store, invitationTemplates: [template],
    settings: { accommodation_enabled: true, rsvp_deadline: "2026-01-01", fallback_language: "fo" },
    sessions: [{ id: "s", location_id: "v", is_active: true, requires_rsvp: true, name: "Dinner" }],
    locations: [{ id: "v", accommodation_enabled: true }],
    defaults: [{ household_id: "h", session_id: "s", is_invited: true }], overrides: [],
  };
  const snapshot = JSON.stringify(event);
  const check = (changes = {}, view = {}, scope = {}) =>
    plain(invitationChecks({ ...event, ...changes }, { ...model, ...view }, {
      now: Date.parse("2025-01-01"), stays: true, headlines: new Set(["de"]), ...scope,
    }));
  assert.ok(beforeSending(model));
  for (const state of [{sent:true}, {partial:true}, {seen:true}, {replied:true}, {latest:{status:"sent"}}])
    assert.equal(beforeSending(state),false);
  const draft = { sent: true, latest: {status:"draft"} };
  assert.ok(beforeSending(draft));
  assert.deepEqual(check(), []);
  assert.equal(check({ invitationTemplates: [template, template] })[0].label, "Choose a template");
  assert.deepEqual(check({ invitationTemplates: [] }, draft, {validMessage:true}), []);
  assert.equal(check({}, draft, {validMessage:false})[0].blocking,true);
  const blockers = check({
    invitationTemplates: [{ ...template, language_tags: ["en"] }],
    overrides: ["adult","child"].map(guest_id => ({ guest_id, session_id:"s", is_invited:false })),
  }, { contactValue:" " });
  assert.deepEqual(blockers.filter(i => i.blocking).map(i => i.label),
    ["Missing contact","No matching template","No guests invited to a session"]);
  assert.equal(blockers.at(-1).label,"No matching accommodation venue");
  assert.deepEqual(check({locations:[]}, {}, {stays:false}),[]);
  assert.equal(check({}, {}, {headlines:new Set(["en","fo"])})[0].detail.language,"fo");
  assert.equal(check({languages:[{language_code:"de",enabled:false}]})[0].label,"Household language is disabled");
  const later = { now: Date.parse("2027-01-01") };
  assert.equal(check({}, {}, later)[0].detail.name,"Dinner");
  assert.deepEqual(check({}, {h:{...household,late_submission_until:"2028-01-01"}},later),[]);
  assert.deepEqual(check({sessions:[{...event.sessions[0],rsvp_deadline_mode:"none"}]}, {}, later),[]);
  assert.equal(JSON.stringify(event),snapshot);
  console.log("PASS Before sending checks, recipient and format, invitation scope, translation fallback, deadlines and venue access.");
}
