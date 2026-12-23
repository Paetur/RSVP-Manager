// Synthetic snapshots only. The same dish can have different commitments
// and capacities in a shared event menu and a session's independent menu.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const context = { window: {} };
vm.runInNewContext(fs.readFileSync("js/admin-food-preparation.js", "utf8"), context);
const { project } = context.window.RSVP_ADMIN_FOOD_PREPARATION;
const plain = value => JSON.parse(JSON.stringify(value));
const session = (id, food_mode, location_id = "hall") =>
  ({ id, food_mode, location_id, is_active: true, requires_rsvp: true });
const dish = (id, extra) => ({ id, active: true, quantity_needed: 5, ...extra });
const guest = (id, household_id, dietary_requirements) => ({ id, household_id, dietary_requirements });
const claim = (food_item_id, household_id, quantity) => ({ food_item_id, household_id, quantity });
const store = {
  settings: { food_enabled: true },
  locations: [{ id: "hall" }, { id: "garden" }],
  sessions: [
    session("lunch", "event"),
    session("dinner", "event", "garden"),
    session("supper", "separate"),
    session("brunch", "separate"),
    session("ceremony", "none"),
    { ...session("reception", "event"), requires_rsvp: false },
    { ...session("inactive", "event"), is_active: false },
  ],
  households: [{ id: "a", food: true }, { id: "b", food: false }, { id: "old", archived_at: "2026-07-04" }],
  guests: [
    guest("one", "a", "  Gluten-free  "),
    guest("two", "a", "Excluded"),
    guest("three", "b", "No nuts"),
    guest("four", "a", "Declined"),
    guest("five", "a", "Pending"),
    { ...guest("six", "a", "Archived"), archived_at: "2026-07-04" },
    guest("seven", "old", "Archived household"),
    { ...guest("eight", "a", "   "), is_child: true },
  ],
  defaults: ["lunch", "dinner"].flatMap(session_id =>
    ["a", "old"].map(household_id => ({ session_id, household_id, is_invited: true }))),
  overrides: [
    { session_id: "lunch", guest_id: "two", is_invited: false },
    { session_id: "lunch", guest_id: "three", is_invited: true },
  ],
  responses: [
    ...["one", "two", "three", "six", "seven", "eight"].map(guest_id =>
      ({ guest_id, session_id: "lunch", rsvp_status: "attending" })),
    { guest_id: "four", session_id: "lunch", rsvp_status: "declined" },
    { guest_id: "five", session_id: "dinner", rsvp_status: "attending" },
  ],
  food: [
    dish("bread"),
    dish("cake", { venue_ids: ["hall"] }),
    dish("fruit", { venue_ids: ["garden"] }),
    dish("hidden", { active: false }),
    dish("archived", { archived_at: "2026-07-01" }),
    dish("unused", { quantity_needed: 0 }),
  ],
  claims: [
    claim("bread", "a", 2), claim("bread", "b", 1), claim("cake", "a", 5),
    claim("archived", "a", 1), claim("bread", "old", 1),
  ],
  sessionFood: [
    { session_id: "supper", household_id: "a", claims: { bread: { quantity: 1 } } },
    { session_id: "brunch", household_id: "a", claims: { bread: { quantity: 7 } } },
  ],
};
store.sessions.find(s => s.id === "supper").food_quantities = { bread: 2, fruit: 4, unused: 1 };
store.sessions.find(s => s.id === "brunch").food_quantities = { bread: 7 };
const original = structuredClone(store);
const lunch = project(store, "lunch");
assert.equal(lunch.session, store.sessions[0]);
assert.equal(lunch.venue, store.locations[0]);
assert.equal(lunch.people, 3, "Count attendees regardless of permission to bring food");
assert.deepEqual(plain(lunch.diet.map(r => [r.guest.id, r.household.id, r.text])),
  [["one", "a", "Gluten-free"], ["three", "b", "No nuts"]]);
const quantities = view => plain(view.items.map(r => [r.item.id, r.assigned, r.needed, r.missing]));
assert.deepEqual(quantities(lunch), [["bread", 3, 5, 2], ["cake", 5, 5, 0], ["archived", 1, 5, 0]]);
assert.equal(lunch.items[2].retained, true);
assert.deepEqual(plain(lunch.items[0].claims.map(c => [c.household.id, c.quantity])), [["a", 2], ["b", 1]]);
const dinner = project(store, "dinner");
assert.equal(dinner.people, 1);
assert.deepEqual(quantities(dinner), [["bread", 3, 5, 2], ["fruit", 0, 5, 5], ["archived", 1, 5, 0]],
  "Shared commitments count once, with the catalog filtered by venue");
assert.deepEqual(quantities(project(store, "supper")), [["bread", 1, 2, 1], ["unused", 0, 1, 1]]);
assert.deepEqual(quantities(project(store, "brunch")), [["bread", 7, 7, 0]]);
for (const id of ["ceremony", "inactive", "missing"])
  assert.equal(project(store, id).items.length, 0, "Never substitute the event menu for a missing or disabled session");
assert.equal(project(store, "reception").people, null);
assert.equal(project({ ...store, settings: { food_enabled: false } }, "lunch").items.length, 0);
const standalone = project({ ...store, sessions: [] }, "");
assert.equal(standalone.people, null);
assert.deepEqual(quantities(standalone)[0], ["bread", 3, 5, 2]);
assert.deepEqual(store, original, "The preparation view leaves the organizer snapshot unchanged");
console.log("PASS Food preparation attendance, dietary needs, shared and separate quantities, retained assignments and venue scope.");
