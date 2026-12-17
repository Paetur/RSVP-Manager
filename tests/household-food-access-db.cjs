// Real household saves and guest reads in a disposable database.
const assert = require("node:assert/strict");
const { createDatabase, signIn, withRecordRevision } = require("./helpers/alpha-database.cjs");

(async () => {
  const db = await createDatabase();
  const q = (sql, args = []) => db.query(sql, args);
  const value = async (sql, args) => (await q(sql, args)).rows[0].v;
  try {
    await signIn(db);
    await db.exec("RESET ROLE");
    const venue = await value("INSERT INTO public.event_locations(name) VALUES('Garden') RETURNING id v");
    const cake = await value("INSERT INTO public.food_items(name_en,quantity_needed) VALUES('Cake',5) RETURNING id v");
    const tea = await value(
      "INSERT INTO public.food_items(name_en,quantity_needed,venue_ids) VALUES('Tea',5,ARRAY[$1]::uuid[]) RETURNING id v", [venue]);
    const session = (name, mode, location = null, items = {}) => value(
      "INSERT INTO public.event_sessions(session_key,name,food_mode,location_id,food_quantities) VALUES($1,$1,$2,$3,$4) RETURNING id v",
      [name, mode, location, items]);
    const garden = await session("garden", "event", venue), dinner = await session("dinner", "event");
    const breakfast = await session("breakfast", "separate", null, { [cake]: 4 });
    const walk = await session("walk", "none"), privateMeal = await session("private", "event");
    const home = await value("INSERT INTO public.households(household_name,planning_group_id) VALUES('Family','general') RETURNING id v");
    const guest = await value("INSERT INTO public.guests(household_id,first_name) VALUES($1,'Alex') RETURNING id v", [home]);
    await q("INSERT INTO public.household_session_defaults SELECT $1,id,true FROM public.event_sessions", [home]);
    await q("INSERT INTO public.guest_session_overrides VALUES($1,$2,false)", [guest, privateMeal]);
    await db.exec("UPDATE public.event_settings SET is_published=true");
    const code = await value("SELECT invite_code v FROM public.households WHERE id=$1", [home]);
    const data = () => value("SELECT public.admin_load_data(true) v");
    const access = async id => (await data()).sessionFood.find(row => row.session_id === id);
    const change = (session_id, enabled = false, expected = null) => ({ session_id, enabled, expected });
    const save = async (changes, master = null, name = "Family") => {
      const draft = await withRecordRevision(db, "households", home, {
        household_name: name, planning_group_id: "general", language: "en", session_food_access: changes,
      });
      await q("SELECT public.admin_save_household_with_food($1,$2,$3,$4)", [home, draft, master, !master]);
    };
    const menus = async () => {
      await db.exec("SET ROLE authenticated");
      const preview = await value("SELECT public.admin_guest_preview($1,false) v", [home]);
      await db.exec("SET ROLE service_role");
      const invitation = await value("SELECT public.get_invitation_v2($1) v", [code]);
      const food = await value("SELECT public.get_household_food($1) v", [code]);
      assert.deepEqual(preview.eventData, invitation.eventData);
      assert.ok(!preview.eventData.sessions.some(s => s.id === privateMeal));
      assert.deepEqual(preview.food, food);
      return food ? food.menus ?? [food] : [];
    };
    assert.deepEqual(await menus(), []);
    await db.exec(`RESET ROLE; UPDATE public.admins SET access_permissions=jsonb_set(
      jsonb_set(app_private.permission_preset('full'),'{preset}','"custom"'),'{sections,food}','"view"');
      SET ROLE authenticated`);
    await assert.rejects(() => save([change(garden)], true), /permission|access/i);
    await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('full'); SET ROLE authenticated");
    assert.equal((await data()).households[0].food, false);
    for (const id of [walk, privateMeal])
      await assert.rejects(() => save([change(id)], true), /unavailable/);
    await save([change(garden), change(breakfast)], true);
    const blocked = await access(breakfast);
    assert.equal(blocked.enabled, false);
    await assert.rejects(() => save([change(dinner), change(breakfast, true)], null, "Stale"), /changed/);
    assert.equal((await data()).households[0].household_name, "Family");
    assert.equal(await access(dinner), undefined);
    // Excluding the last invited person must not grant the unrestricted event menu.
    const sessions = [garden, walk, dinner, breakfast];
    const override = is_invited => q("SELECT public.admin_save_session_assignments($1,$2)", [home,
      sessions.map(session_id => ({ guest_id: guest, session_id, is_invited }))]);
    const sharedInterest = () => q("SELECT public.set_household_food_interest($1,true)", [code]);
    await override(false);
    assert.deepEqual(await menus(), []);
    await assert.rejects(sharedInterest, /unavailable/);
    await db.exec("SET ROLE authenticated");
    await override(null);

    // A master switch cycle must preserve an explicit block on every meal.
    await save([change(dinner)]);
    await save([], false);
    await save([], true);
    assert.deepEqual(await menus(), []);
    await assert.rejects(sharedInterest, /unavailable/);
    await db.exec("SET ROLE authenticated");
    await save([change(dinner, true, await access(dinner))]);
    const shared = await menus();
    assert.equal(shared.length, 1);
    assert.deepEqual(shared[0].session_ids, [dinner]);
    const sessionInterest = () => q("SELECT public.set_session_food_interest($1,$2,true)", [code, breakfast]);
    await assert.rejects(sessionInterest, /Invalid food invitation/);
    await db.exec("SET ROLE authenticated");
    await save([change(breakfast, true, blocked)]);
    await q("SELECT public.admin_set_food_stage('selection','interest')");
    const offered = await menus();
    assert.deepEqual(offered.map(m => m.session_id), [null, breakfast]);
    assert.deepEqual(offered[0].items.map(item => item.id), [cake], "Garden-only dish excluded");
    const claim = (id, quantity) => q("SELECT public.set_household_food_claim($1,$2,$3)", [code, id, quantity]);
    const sessionClaim = n => q("SELECT public.set_session_food_claim($1,$2,$3,$4)", [code, breakfast, cake, n]);
    await assert.rejects(() => claim(tea, 1), /unavailable/);

    // Attending a blocked session and a walk does not reopen either declined menu.
    const replies = sessions.map(session_id => ({
      guest_id: guest, session_id, status: [walk, garden].includes(session_id) ? "attending" : "declined",
    }));
    await q("SELECT public.submit_household_rsvp($1,gen_random_uuid(),$2)", [code, replies]);
    assert.deepEqual(await menus(), []);
    await assert.rejects(sharedInterest, /unavailable/);
    await assert.rejects(sessionInterest, /Invalid food invitation/);

    // A venue-specific dish requires attendance there even when the menu is shared.
    const correct = async (status, ids = [dinner, breakfast]) => {
      await db.exec("SET ROLE authenticated");
      for (const id of ids)
        await q("SELECT public.admin_correct_rsvp($1,$2,$3,'Updated attendance')", [guest, id, status]);
      await db.exec("SET ROLE service_role");
    };
    await db.exec("SET ROLE authenticated");
    await save([change(garden, true, await access(garden))]);
    await correct("attending");
    assert.ok((await menus())[0].items.some(item => item.id === tea));
    await correct("declined", [garden]);
    assert.deepEqual((await menus())[0].items.map(item => item.id), [cake]);
    await assert.rejects(() => claim(tea, 1), /unavailable/);

    // A later attendance correction must preserve existing assignments as read-only.
    await claim(cake, 1);
    await sessionClaim(1);
    await db.exec("SET ROLE authenticated");
    const saved = await access(breakfast);
    for (const edit of [change(dinner, false, await access(dinner)), change(breakfast, false, saved)])
      await assert.rejects(() => save([edit]), /commitments/);
    await correct("declined");
    const expected = [{ food_item_id: cake, quantity: 1 }];
    await assert.rejects(() => claim(cake, 0), /unavailable/);
    await assert.rejects(() => sessionClaim(0), /Invalid food invitation/);
    await assert.rejects(() => q("SELECT public.confirm_household_food($1,$2)", [code, expected]), /unavailable/);
    await assert.rejects(() => q("SELECT public.confirm_session_food($1,$2,$3)", [code, breakfast, expected]), /Invalid food invitation/);
    const preserved = await menus();
    assert.equal(preserved.length, 2);
    for (const menu of preserved) {
      assert.deepEqual(menu.claims.map(({ food_item_id, quantity }) => ({ food_item_id, quantity })), expected);
      assert.equal(menu.confirmed, false);
    }
    // The Food roster saves only access flags, including mixed master and session edits.
    await db.exec("RESET ROLE");
    const add = async (name, allowed, active = true) => {
      const id = await value(
        "INSERT INTO public.households(household_name,planning_group_id,food,notes) VALUES($1,'general',$2,'Private') RETURNING id v",
        [name, allowed]);
      if (active) await q("INSERT INTO public.guests(household_id,first_name) VALUES($1,'Guest')", [id]);
      await q("INSERT INTO public.household_session_defaults VALUES($1,$2,true),($1,$3,true)", [id, dinner, breakfast]);
      return id;
    };
    const first = await add("First", false), second = await add("Second", true), empty = await add("Empty", true, false);
    const retired = await add("Archived", true);
    await q("UPDATE public.households SET archived_at=now() WHERE id=$1", [retired]);
    const inactive = await session("inactive", "event");
    await q("UPDATE public.event_sessions SET is_active=false WHERE id=$1", [inactive]);
    await q("INSERT INTO public.household_session_defaults VALUES($1,$2,true)", [second, inactive]);
    const details = () => value("SELECT jsonb_agg(to_jsonb(h)-'food' ORDER BY id) v FROM public.households h");
    const before = await details();
    const row = (household_id, expected, enabled, ...sessions) => ({ household_id, expected, enabled, sessions });
    const one = row(first, false, true, change(dinner), change(breakfast, true)), two = row(second, true, true, change(breakfast));
    const batch = (rows, reason = "Roster edit") => q("SELECT public.admin_save_food_access($1,$2)", [rows, reason]);
    for (const role of ["anon", "service_role"]) {
      await db.exec("SET ROLE " + role);
      await assert.rejects(() => batch([one, two]), /permission denied/);
    }
    const permissions = async sections => {
      await db.exec("RESET ROLE");
      await q(`UPDATE public.admins SET access_permissions=jsonb_set(
        app_private.permission_preset('custom'),'{sections}',
        (app_private.permission_preset('custom')->'sections') || $1::jsonb)`,
        [{ food: "edit", households: "edit", invites: "view", ...sections }]);
      await db.exec("SET ROLE authenticated");
    };
    for (const missing of [{ households: "view" }, { invites: "none" }, { food: "view" }]) {
      await permissions(missing);
      await assert.rejects(() => batch([one, two]), /administrator permissions/);
    }
    await permissions({});
    await assert.rejects(() => q("SELECT app_private.save_household_food_sessions($1,$2,$3)",
      [first, one.sessions, "Direct call"]), /permission denied/);
    for (const invalid of [null, [], [one, one], [{ ...one, enabled: "true" }], [row(empty, true, false)],
      [row(retired, true, false)], [row(second, true, false, change(dinner))], [row(second, true, true, change(dinner), change(dinner))],
      [{ ...one, sessions: [{}] }], [{ ...one, sessions: null }]])
      await assert.rejects(() => batch(invalid), /Invalid food access/);
    await assert.rejects(() => batch([one, two], " "), /reason required/);
    await assert.rejects(() => batch([one, { ...two, expected: false }]), /changed/);
    await assert.rejects(() => batch([one, row(home, true, true, change(breakfast, false, saved))]), /commitments/);
    for (const unavailable of [garden, inactive])
      await assert.rejects(() => batch([one, row(second, true, true, change(unavailable))]), /unavailable/);
    const afterFailures = await data();
    assert.equal(afterFailures.households.find(h => h.id === first).food, false);
    assert.ok(!afterFailures.sessionFood.some(a => a.household_id === first));
    await batch([one, two]);
    const edited = await data();
    assert.equal(edited.households.find(h => h.id === first).food, true);
    const firstBlock = edited.sessionFood.find(a => a.household_id === first);
    assert.equal(firstBlock.session_id, dinner);
    assert.equal(firstBlock.enabled, false);
    assert.ok(edited.sessionFood.some(a => a.household_id === second && a.session_id === breakfast && !a.enabled));
    await db.exec("RESET ROLE");
    assert.deepEqual(await details(), before, "No household details were rewritten");
    assert.equal(await value(`SELECT count(*)::int v FROM public.management_audit
      WHERE entity_type='food_access' AND after_value->>'reason'='Roster edit'`), 3, "One audit entry per changed access flag");
    await db.exec("SET ROLE authenticated");
    const restore = row(first, true, true, change(dinner, true, firstBlock));
    await assert.rejects(() => batch([restore, two]), /changed/, "Later stale session rolls back the whole batch");
    await batch([restore, row(second, true, false)]);
    const final = await data();
    assert.equal(final.households.find(h => h.id === second).food, false);
    assert.equal(final.sessionFood.find(a => a.household_id === first).enabled, true);
    assert.equal(final.sessionFood.find(a => a.household_id === second).enabled, false);
    // Clear the last choices, then select only Dinner. The previous Breakfast
    // choice must stay off even though its missing record normally inherits access.
    await batch([row(first, true, false)]);
    const previewMenus = async () => {
      const preview = await value("SELECT public.admin_guest_preview($1,false) v", [first]);
      return preview.food ? preview.food.menus ?? [preview.food] : [];
    };
    await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('full'); SET ROLE authenticated");
    assert.deepEqual(await previewMenus(), []);
    const priorDinner = final.sessionFood.find(a => a.household_id === first && a.session_id === dinner);
    await batch([row(first, false, true, change(dinner, true, priorDinner), change(breakfast, false))]);
    const restored = await previewMenus();
    assert.equal(restored.length, 1);
    assert.ok(restored[0].session_id == null, "Only the shared Dinner menu is visible");
    console.log("PASS household and roster Food access, atomic saves, permissions, preview parity, declines and commitment protection");
  } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
