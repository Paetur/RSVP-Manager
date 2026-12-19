// Synthetic, disposable PGlite instance. No event data or network access.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createDatabase, signIn } = require("./helpers/alpha-database.cjs");
const files = require("../js/household-transfer.js");

(async () => {
  const db = await createDatabase({ install: false });
  const value = async (sql, ...params) => (await db.query(sql, params)).rows[0].v;
  const review = rows => value("SELECT public.admin_import_households($1) v", JSON.stringify(rows));
  const apply = rows => value("SELECT public.admin_import_households($1,true) v", JSON.stringify(rows));
  const unchanged = { imported: 0, duplicates: [] };
  const family = (key, extra) => ({ key, household_name: "Family " + key, planning_group_id: "general",
    language: "en", guests: [], contacts: [], ...extra });
  const adult = { key: "g1", first_name: "Alex", last_name: "Example", is_child: false, language: "",
    preferred_contact_method: "email", email: "alex@example.invalid", mobile: "+298 555 555" };
  const child = { key: "g2", first_name: "Kim", is_child: true };
  const contact = { contact_type: "phone", contact_value: "+298 555 555", contact_name: "Alex Example",
    preferred_method: "whatsapp", is_primary: true, is_household_primary: true, language_code: "en", guest_key: "g1" };
  const batch = [
    family("h1", { parent_key: "h2", relation_group: "Friends", guests: [child], contacts: [contact] }),
    family("h2", { relation_group: "Friends", guests: [adult], primary_guest_key: "g1",
      phone: "+298 222 333", postal_address: "Main Street", last_name: "Test" }),
    family("h3", { relation_group: "Shared", primary_guest_key: "g1", invitation_method: "messages" }),
  ];
  const invalid = /Invalid household import/;
  const duplicate = /Household list changed/;
  try {
    const file = fs.readdirSync("supabase/migrations").find(f => f.endsWith("_baseline.sql"));
    await db.exec(fs.readFileSync("supabase/migrations/" + file, "utf8"));
    await signIn(db);
    await db.exec(`RESET ROLE;
      UPDATE public.event_settings SET planning_config=jsonb_set(planning_config,'{groups,1}',
        '{"id":"other","names":{"en":"Other"}}');
      INSERT INTO public.relation_groups(name) VALUES('Shared');
      SET ROLE authenticated;`);
    for (const role of ["anon", "service_role"]) {
      await db.exec("RESET ROLE; SET ROLE " + role);
      await assert.rejects(() => review(batch), /permission denied/);
      await assert.rejects(() => apply(batch), /permission denied/);
    }
    await db.exec(`RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('view');
      SET ROLE authenticated`);
    await assert.rejects(() => review(batch), /not allowed/);
    await assert.rejects(() => apply(batch), /not allowed/);
    await db.exec(`RESET ROLE; UPDATE public.admins SET access_permissions=jsonb_set(app_private.permission_preset('custom'),
      '{sections,households}','"edit"'); SET ROLE authenticated`);
    const csv = files.parse(files.encode(batch, "csv"), "csv");
    const json = files.parse(files.encode(batch, "json"), "json");
    assert.deepEqual(await review(csv), unchanged);
    assert.deepEqual(await review(json), unchanged);
    assert.equal(await value("SELECT count(*)::int v FROM public.households"), 0);
    assert.equal(await value("SELECT count(*)::int v FROM public.relation_groups"), 1);
    assert.deepEqual(await apply(csv), { imported: 3, duplicates: [] });
    assert.deepEqual((await review(json)).duplicates, ["h1", "h2", "h3"]);
    await db.exec("RESET ROLE");
    const original = await value("SELECT to_jsonb(h) v FROM public.households h WHERE household_name='Family h2'");
    assert.equal(original.invite_code, null);
    assert.equal(original.postal_address, "Main Street");
    const target = await value("SELECT to_jsonb(g) v FROM public.guests g WHERE first_name='Alex'");
    assert.equal(target.household_id, original.id);
    assert.equal(target.language, null);
    assert.equal(target.email, adult.email);
    assert.equal(target.rsvp_status, "pending");
    assert.equal(original.primary_guest_id, target.id);
    assert.equal(original.invitation_method, null);
    assert.equal(target.preferred_contact_method, "email");
    assert.equal(await value("SELECT invitation_method v FROM public.households WHERE household_name='Family h3'"), "messages");
    assert.equal(await value("SELECT primary_guest_id v FROM public.households WHERE household_name='Family h3'"), target.id);
    assert.equal(await value("SELECT parent_id v FROM public.households WHERE household_name='Family h1'"), original.id);
    assert.equal(await value("SELECT guest_id v FROM public.household_contacts WHERE is_primary AND is_household_primary"), target.id);
    assert.equal(await value("SELECT count(*)::int v FROM public.relation_groups"), 2);
    assert.equal(await value("SELECT planning_group_id v FROM public.relation_groups WHERE id=$1", original.relation_group_id), "general");
    await db.exec("SET ROLE authenticated");
    await assert.rejects(() => review([family("x", { relation_group: "Friends", planning_group_id: "other" })]), /within this top-level/);
    assert.deepEqual(await review([family("x", { relation_group: "Shared", planning_group_id: "other" })]), unchanged);

    // Archived names count. Shared addresses or numbers alone are insufficient.
    await value("SELECT public.admin_set_archived('households',$1,true) v",
      await value("SELECT id v FROM public.households WHERE household_name='Family h3'"));
    const checks = [
      family("name", { household_name: "  FAMILY   h2 test " }), family("h3"),
      family("legacy", { household_name: "Family h2 Test", last_name: "test" }),
      family("accent", { household_name: "Sørensen og Áki" }),
      family("accent2", { household_name: "SØRENSEN OG A\u0301KI" }),
      family("sameEmail", { guests: [{ ...adult, key: "first", email: adult.email.toUpperCase(), mobile: "" }] }),
      family("sameMobile", { guests: [{ ...adult, key: "second", preferred_contact_method: "", email: "", mobile: "298555555" }] }),
      family("shared", { guests: [{ ...adult, key: "third", first_name: "Sam" }] }),
      family("later", { household_name: "Family shared" }),
    ];
    assert.deepEqual((await review(checks)).duplicates, ["name", "h3", "legacy", "accent2", "sameEmail", "sameMobile", "later"]);
    await assert.rejects(() => apply(checks), duplicate);
    assert.equal(await value("SELECT count(*)::int v FROM public.households"), 3);
    const next = family("next", {
      guests: [{ ...adult, first_name: "Lee", preferred_contact_method: "messages" }],
      contacts: [{ ...contact, contact_name: "Lee", preferred_method: "messages" }],
    });
    assert.deepEqual(await review([next]), unchanged);
    await db.exec("RESET ROLE; UPDATE public.event_settings SET is_published=true; SET ROLE authenticated");
    const snapshot = await value("SELECT to_jsonb(h) v FROM public.households h WHERE id=$1", original.id);
    await apply(files.parse(files.encode([next], "json"), "json"));
    assert.equal(await value("SELECT preferred_contact_method v FROM public.guests WHERE first_name='Lee'"), "messages");
    assert.equal(await value("SELECT preferred_method v FROM public.household_contacts WHERE contact_name='Lee'"), "messages");
    await assert.rejects(() => apply([family("other"), next]), duplicate);
    assert.equal(await value("SELECT count(*)::int v FROM public.households"), 4);
    assert.deepEqual(await value("SELECT to_jsonb(h) v FROM public.households h WHERE id=$1", original.id), snapshot);
    assert.match(await value("SELECT invite_code v FROM public.households WHERE household_name='Family next'"), /^[A-HJ-NP-Z2-9]{8}$/);

    for (const rows of [
      null, [], {}, [family("")], Array(501).fill(family("x")), [family("x", { postal_address: "a".repeat(2097152) })],
      [family("x"), family("x")], [family("x", { guests: [adult, adult] })], [family("x", { guests: Array(5001).fill(child) })],
      [family("x", { parent_key: "y" }), family("y", { parent_key: "x" })], [family("x", { parent_key: original.id })],
      [family("x", { invitation_method: "manual" })], [family("x", { invitation_method: "unknown" })],
      [family("x", { guests: [{ ...adult, preferred_contact_method: "messages", mobile: "" }] })],
      [family("x", { guests: [adult], contacts: [contact], invitation_method: "email" })],
      [family("x", { guests: [{ ...adult, mobile: "" }], primary_guest_key: "g1", invitation_method: "messages" })],
      [family("x", { language: "missing" })], [family("x", { planning_group_id: "missing" })],
      [family("x", { houseHold: true })], [family("x", { invite_code: "ABCDEFGH" })], [family("x", { id: original.id })],
      [family("x", { session_assignments: [] })], [family("x", { postal_address: {} })],
      [family("x", { guests: [{ ...adult, rsvp_status: "attending" }] })], [family("x", { guests: [{ ...adult, is_child: "no" }] })],
      [family("x", { guests: [{ ...adult, email: "invalid" }] })], [family("x", { primary_guest_key: target.id })],
      [family("x", { primary_guest_key: "g2", guests: [child] })], [family("x", { contacts: [{ ...contact, guest_key: target.id }] })],
      [family("x", { contacts: [{ ...contact, guest_id: target.id }], guests: [adult] })],
      [family("x", { contacts: [contact], guests: [adult], primary_guest_key: "g1" })],
    ]) {
      await assert.rejects(() => review(rows), invalid);
      await assert.rejects(() => apply(rows), invalid);
    }

    // A late constraint failure must also unwind new groups, guests, audit rows and reserved codes.
    await db.exec(`RESET ROLE;
      ALTER TABLE public.household_contacts ADD CHECK(contact_name <> 'Blocked');`);
    const counts = () => value(`SELECT jsonb_build_array(
      (SELECT count(*) FROM public.households),(SELECT count(*) FROM public.guests),
      (SELECT count(*) FROM public.relation_groups),(SELECT count(*) FROM public.household_contacts),
      (SELECT count(*) FROM public.management_audit),(SELECT count(*) FROM app_private.invitation_code_registry)) v`);
    const before = await counts();
    await db.exec("SET ROLE authenticated");
    await assert.rejects(() => apply([family("a", { relation_group: "New group", guests: [child] }),
      family("b", { contacts: [{ ...contact, guest_key: "", contact_name: "Blocked" }] })]), /check constraint/);
    await db.exec("RESET ROLE");
    assert.deepEqual(await counts(), before);
    for (const table of ["invitation_send_queue", "household_session_defaults", "guest_session_overrides", "rsvp_submissions"])
      assert.equal(await value("SELECT count(*)::int v FROM public." + table), 0);
    console.log("PASS household import preview, access, references, duplicates, stale selections, publication, validation and atomic rollback.");
  } finally {
    await db.close();
  }
})().catch(error => { console.error(error.message, error.where || error.stack); process.exitCode = 1; });
