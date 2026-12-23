// Exercise the private register only in disposable installations.
const assert = require("node:assert/strict");
const { createDatabase, signIn } = require("./helpers/alpha-database.cjs");

const scalar = async (db, sql, args = []) => (await db.query(sql, args)).rows[0].v;
const history = (db, search = "", status = "all", from = null, to = null, offset = 0, limit = 50) =>
  scalar(db, "SELECT public.admin_invitation_code_history($1,$2,$3,$4,$5,$6) v", [search, status, from, to, offset, limit]);
const actions = entry => entry.timeline.map(event => event.action);

async function exercise(db) {
  const value = (sql, ...args) => scalar(db, sql, args);
  const find = async (...params) => (await history(db, ...params)).entries;
  const reveal = async id => (await value("SELECT public.admin_invitation_code_history(p_reveal=>$1) v", id)).entries;
  const create = name => value("SELECT public.admin_save_household(null,$1) v",
    { household_name: name, planning_group_id: "general", language: "en" });
  const add = (id, first_name) => value("SELECT public.admin_save_guest_details(null,$1,$2) v",
    id, { first_name, mobile: "+15550101234", preferred_contact_method: "sms" });
  const archive = (entity, id, state = true) => db.query("SELECT public.admin_set_archived($1,$2,$3)", [entity, id, state]);
  const remove = (entity, id) => db.query("SELECT public.admin_delete_archived_record($1,$2)", [entity, id]);
  const current = id => value("SELECT invite_code v FROM public.households WHERE id=$1", id);

  const family = await create("River family"), guest = await add(family, "Morgan");
  await db.query("SELECT public.admin_set_household_primary_guest($1,$2)", [family, guest]);
  assert.deepEqual(await find(), []);
  await db.exec("RESET ROLE; UPDATE public.event_settings SET is_published=true; SET ROLE authenticated");
  const original = await current(family);
  const delivery = await value("SELECT public.admin_save_delivery(null,$1,$2,null) v", family,
    { channel: "sms", status: "ready", message_body: "Example link " + original });
  await db.query("SELECT public.admin_record_delivery_sent($1,1,null)", [delivery]);
  await db.exec("SET ROLE service_role");
  await db.query("SELECT public.get_invitation_logged($1)", [original]);
  await db.exec("SET ROLE authenticated");
  const [first] = await find("mORgaN", "active");
  assert.equal(first.household_name, "River family");
  assert.equal(first.masked_code, "••••" + original.slice(-4));
  assert.equal(first.code, null);
  assert.deepEqual(actions(first), ["issued", "sent", "opened"]);
  assert.equal(first.timeline[1].channel, "sms");
  assert.equal(JSON.stringify(first).includes(original), false);
  assert.deepEqual(await find("river"), [first]);
  assert.deepEqual(await find(original.toLowerCase()), [first]);
  assert.deepEqual(await find(original.slice(0, 7)), [], "partial code lookup is disabled");
  assert.deepEqual(await find("", "all", first.issued_at), [first]);
  assert.deepEqual(await find("", "all", null, first.issued_at), []);
  await assert.rejects(() => find("", "invalid"), /Invalid log filters/);
  await assert.rejects(() => find("", "all", null, null, -1), /Invalid log filters/);
  await assert.rejects(() => find("", "all", null, null, 0, 101), /Invalid log filters/);

  await archive("households", family);
  const [archived] = await find("", "archived");
  assert.equal(archived.id, first.id);
  assert.equal(archived.reason, "archived");
  assert.ok(archived.retired_at);
  assert.equal(await current(family), null);
  await archive("households", family, false);
  const [past] = await find("", "replaced");
  assert.deepEqual(actions(past), ["issued", "sent", "opened", "retired", "replaced"]);
  assert.equal(past.reason, "archived");
  assert.equal(past.household_status, "active");
  const [now] = await find("", "active");
  assert.deepEqual(actions(now), ["issued"], "old sends and opens stay with the original issue");
  assert.deepEqual(await reveal(first.id), [{ ...past, code: original }]);
  assert.notEqual(await current(family), original, "revealing a code cannot reactivate it");
  const page = await history(db, "", "all", null, null, 0, 1);
  assert.deepEqual(page, { entries: [now], has_more: true });
  assert.deepEqual(await history(db, "", "all", null, null, 1, 1), { entries: [past], has_more: false });

  // Multiple lifecycle changes within the same transaction need unique references.
  const empty = await create("Meadow family");
  await db.exec("BEGIN");
  const member = await add(empty, "Quinn");
  await archive("guests", member);
  assert.equal((await find("Quinn", "retired"))[0].reason, "no_guests");
  await archive("guests", member, false);
  await archive("guests", member);
  await db.exec("COMMIT");
  await remove("guests", member);
  await archive("households", empty);
  await remove("households", empty);
  const deleted = await find("Quinn");
  assert.equal(new Set(deleted.map(entry => entry.id)).size, 2);
  assert.ok(deleted.every(entry => entry.reason === "no_guests" && entry.household_status === "deleted"));
  assert.equal(deleted[0].status, "deleted");
  assert.equal(deleted[0].household_name, "Meadow family");
  assert.deepEqual(actions(deleted[0]), ["issued", "retired", "deleted"]);
  assert.deepEqual(await find("Meadow", "deleted"), [deleted[0]]);
  assert.ok((await reveal(deleted[0].id))[0].code);
  const audits = await value("SELECT jsonb_agg(to_jsonb(m)) v FROM public.management_audit m WHERE entity_type='invitation_code'");
  assert.equal(audits.length, 3);
  assert.equal(JSON.stringify(audits).includes(original), false);
  assert.equal((await value("SELECT public.admin_query_logs(p_action=>'retired') v")).entries.length, 0);

  // An unattached reservation is not evidence of deletion. Equal legacy times
  // must never cause a household open to appear on multiple codes.
  await db.exec("RESET ROLE");
  await db.query("INSERT INTO app_private.invitation_code_registry(code, household_id, created_at) VALUES " +
    "('BBCCCCAA',gen_random_uuid(),now()),('CCAAAAAA',$1,'2001-01-01'),('CCBBBBBB',$1,'2001-01-01')", [family]);
  await db.query("INSERT INTO public.invitation_access_audit(household_id,created_at) VALUES ($1,'2001-01-02')", [family]);
  await db.exec("SET ROLE authenticated");
  const [unknown] = await find("", "unknown");
  assert.equal(unknown.household_name, null);
  assert.equal(unknown.retired_at, null);
  const legacy = await find("", "all", null, "2002-01-01");
  assert.equal(new Set(legacy.map(entry => entry.id)).size, 2);
  assert.ok(legacy.every(entry => actions(entry).join() === "issued" && entry.reason === null));
  await db.exec("BEGIN; RESET ROLE");
  await db.query("INSERT INTO app_private.invitation_code_registry(code,household_id) VALUES ('CCDDDDDD',$1)", [family]);
  await db.exec("SET ROLE authenticated");
  assert.deepEqual(actions((await find("", "active"))[0]), ["issued"], "a later reservation cannot replace the current assignment");
  await db.exec("ROLLBACK");
  for (const role of ["anon", "service_role"]) {
    await db.exec("SET ROLE " + role);
    await assert.rejects(() => history(db), /permission denied/);
    await assert.rejects(() => reveal(first.id), /permission denied/);
  }
  await db.exec("SET ROLE authenticated");
  await assert.rejects(() => db.query("SELECT * FROM app_private.invitation_code_issues"), /permission denied/);
  await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('view'); SET ROLE authenticated");
  await assert.rejects(() => history(db), /administrator permissions/);
  await assert.rejects(() => reveal(first.id), /administrator permissions/);
  assert.equal(await value("SELECT count(*)::int v FROM public.management_audit WHERE entity_type='invitation_code'"), 0);
  await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('full'); SET ROLE authenticated");
  const expected = await history(db);
  const backup = await value("SELECT public.admin_export_backup() v");
  const noLogs = await value("SELECT public.admin_export_backup(p_include_logs=>false) v");
  assert.deepEqual(noLogs.payload.tables["app_private.invitation_code_registry"], backup.payload.tables["app_private.invitation_code_registry"]);
  assert.deepEqual(noLogs.payload.tables["public.management_audit"], []);
  await db.exec("RESET ROLE; UPDATE public.event_settings SET is_published=false; SET ROLE authenticated");
  const preview = await value("SELECT public.admin_preview_event_replacement($1) v", noLogs);
  assert.equal(preview.can_restore, true, preview.reason);
  const safety = await value("SELECT public.admin_prepare_event_replacement($1,$2) v", noLogs, preview.destination_state);
  await db.query("SELECT public.admin_replace_event_data($1,$2,$3)", [noLogs, "REPLACE " + preview.event_name, safety.token]);
  const withoutLogs = await find();
  assert.deepEqual(withoutLogs.map(entry => entry.id), expected.entries.map(entry => entry.id));
  assert.ok(withoutLogs.every(entry => entry.retired_at === null && entry.reason === null));
  assert.equal((await reveal(deleted[0].id))[0].status, "unknown", "no deletion audit survived");
  assert.deepEqual(actions((await reveal(first.id))[0]), ["issued", "sent", "replaced"]);
  await db.exec("SET request.jwt.claims='{}'");
  await assert.rejects(() => reveal(first.id), /session revoked or expired/);
  return { backup, expected };
}

(async () => {
  const source = await createDatabase();
  let result;
  try {
    await signIn(source);
    result = await exercise(source);
  } finally {
    await source.close();
  }
  const restored = await createDatabase();
  try {
    await signIn(restored);
    await restored.query("SELECT public.admin_restore_backup($1,'RESTORE My event')", [result.backup]);
    assert.deepEqual(await history(restored), result.expected);
  } finally {
    await restored.close();
  }
  console.log("PASS invitation code history, lifecycle, role boundaries, matching, masking, attribution and Full restore.");
})().catch(error => { console.error(error); process.exitCode = 1; });
