const assert = require("node:assert/strict");
const { fromStore, subset, parse, encode, template } = require("../js/household-transfer.js");

// A child household uses a primary guest from the parent and its own separate contact.
const store = {
  households: [
    { id: "original-a", household_name: 'Ása, "Dóttir" 🎉', language: "fo", relation_group_id: "original-r",
      phone: "+12345678", postal_address: "First line\r\nSecond line", planning_group_id: "general",
      invite_code: "SECRET", notes: "private note", food: true, rsvp_state: "locked" },
    { id: "original-b", household_name: "@House", last_name: "Example", parent_id: "original-a", invitation_method: "messages",
      language: "en", relation_group_id: "original-r", primary_guest_id: "original-g", planning_group_id: "general" },
    { id: "original-c", household_name: "Archived", archived_at: "yesterday" },
    { id: "original-d", household_name: "Empty", language: "de" },
  ],
  guests: [
    { id: "original-g", household_id: "original-a", first_name: "'First", last_name: "Guest",
      mobile: "+12345678", email: "example@example.invalid", preferred_contact_method: "whatsapp",
      rsvp_status: "attending", invitation_salutation: { nickname: "private" }, dietary_requirements: "private" },
    { id: "original-k", household_id: "original-b", first_name: "Kid", is_child: true, language: "fo" },
    { id: "original-x", household_id: "original-c", first_name: "Archived household member" },
    { id: "original-y", household_id: "original-a", first_name: "Archived guest", archived_at: "yesterday" },
  ],
  contacts: [
    { id: "original-1", household_id: "original-b", contact_type: "phone", guest_id: "original-g",
      preferred_method: "sms", contact_value: "+12345678", is_primary: true },
    { id: "original-2", household_id: "original-a", contact_type: "email", contact_name: "=1+1",
      preferred_method: "email", contact_value: "other@example.invalid", is_household_primary: true },
    { id: "original-3", household_id: "original-a", contact_value: "Archived", archived_at: "yesterday" },
  ],
  relationGroups: [{ id: "original-r", name: "Friends" }],
  settings: { event_name: "private" },
};
const rows = fromStore(store, new Set(store.households.map(h => h.id)));
assert.equal(rows.length, 3);
assert.equal(rows[0].relation_group, "Friends");
assert.equal(rows[1].parent_key, rows[0].key);
assert.equal(rows[1].primary_guest_key, rows[0].guests[0].key);
assert.equal(rows[1].invitation_method, "messages");
assert.equal(rows[0].guests[0].preferred_contact_method, "whatsapp");
assert.equal(rows[1].contacts[0].guest_key, rows[0].guests[0].key);
assert.equal(rows[0].contacts[0].is_household_primary, true);
const single = subset(rows, new Set([rows[1].key]));
assert.equal(single.length, 1);
assert.equal(single[0].parent_key, "");
assert.equal(single[0].primary_guest_key, "");
assert.equal(single[0].contacts[0].guest_key, "");
assert.equal(single[0].contacts[0].contact_value, "+12345678");
assert.ok(rows[1].parent_key && rows[1].primary_guest_key && rows[1].contacts[0].guest_key);
assert.deepEqual(fromStore(store, new Set()), []);
assert.equal(fromStore(store, new Set(["original-b"]))[0].contacts[0].guest_key, "");

for (const format of ["json", "csv"]) {
  const output = encode(rows, format);
  assert.doesNotMatch(output, /original-|Archived|SECRET|private|rsvp_status|invite_code|food|settings|rsvp_state/);
  assert.deepEqual(parse(output, format), rows);
  assert.deepEqual(parse(encode(single, format), format), single);
}
const csv = encode(rows, "csv");
for (const protectedField of ["'+12345678", "'=1+1", "'@House", "''First"])
  assert.ok(csv.includes('"' + protectedField + '"'));
const templateRows = parse(template(), "csv");
assert.deepEqual(templateRows.map(h => h.guests.length), [2, 1]);
const simple = parse("household_name,first_name,last_name,mobile,is_child\nOne,A,B,+12345,0\nTwo,C,D,,TRUE", "csv");
assert.deepEqual(simple.map(h => h.guests[0].is_child), [false, true]);
assert.equal(simple[0].guests[0].mobile, "+12345");
assert.equal(parse("household_name\nFamily", "csv")[0].guests.length, 0);
assert.equal(parse("household_key,household_name,first_name\nh1,Family,One\nh1,,Two", "csv")[0].guests.length, 2);
assert.deepEqual(parse("\uFEFF" + encode(rows, "json"), "json"), rows);
for (const input of [
  'household_name\n"Unclosed', 'household_name\n"closed"x', 'household_name\na"b',
  "household_name,household_name\na,b", "household_name\na,b", "household_name,notes\na,private",
  "household_name,__proto__\na,b", "household_name,first_name,is_child\na,child,maybe",
  "household_name,first_name,email\na,Person,invalid", "first_name\nOnly", "household_name\n",
]) assert.throws(() => parse(input, "csv"), { code: "invalid" });
assert.throws(() => parse("household_key,household_name\nh1,A\nh1,B", "csv"), { code: "links" });
assert.throws(() => parse("household_name,parent_key\nOne,\nTwo,h1", "csv"), { code: "links" });
assert.throws(() => parse("household_name,first_name,primary_guest_key\nOne,Sam,g1", "csv"), { code: "links" });
assert.equal(parse('{"format":"rsvp-households","version":1,"households":[{"key":"h1","household_name":"One"}]}', "json")[0].contacts.length, 0);
assert.throws(() => parse('{"payload":{"tables":{}}}', "json"), { code: "invalid" });
assert.throws(() => parse("{}", "json"), { code: "invalid" });
assert.throws(() => parse("{", "json"), { code: "invalid" });
assert.throws(() => parse("a".repeat(2097153), "csv"), { code: "limit" });
assert.throws(() => parse("household_name\n" + "A\n".repeat(501), "csv"), { code: "limit" });
assert.throws(() => encode([{ ...rows[0], guests: Array(5001).fill(rows[0].guests[0]) }], "json"), { code: "limit" });
function reject(change, code = "invalid") {
  const file = JSON.parse(encode(rows, "json"));
  change(file.households);
  assert.throws(() => parse(JSON.stringify(file), "json"), { code });
}
reject(([h]) => h.invite_code = "SECRET");
reject(([h]) => h.guests[0].rsvp_status = "attending");
reject(([h]) => h.contacts[0].household_id = "original-a");
reject(([h]) => h.guests[0].is_child = "false");
reject(([h]) => h.guests[0].is_child = null);
reject(([h]) => h.guests[0].first_name = "a".repeat(121));
reject(([h]) => h.household_name = "\0");
reject(([h]) => h.key = "*", "links");
reject(([a, b]) => a.parent_key = b.key, "links");
reject(([a]) => a.parent_key = "missing", "links");
reject(([a, b]) => a.guests[0].key = b.guests[0].key, "links");
reject(([a]) => a.contacts[0].guest_key = "missing", "links");
reject(([a, b]) => b.primary_guest_key = b.guests[0].key, "links");
reject(([a, b]) => b.contacts[0].is_household_primary = true, "links");
console.log("PASS portable household CSV/JSON, privacy allowlists, selected family links, spreadsheet quoting, shape and size limits");
