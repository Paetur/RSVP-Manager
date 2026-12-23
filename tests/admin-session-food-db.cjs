// Real editor RPCs, permission gates, reservation protection and backup round trip.
const assert = require("node:assert/strict");
const { createDatabase, signIn, withRecordRevision } = require("./helpers/alpha-database.cjs");

(async () => {
  const db = await createDatabase();
  const v = async (sql, params = []) => (await db.query(sql, params)).rows[0].v;
  const data = () => v("SELECT public.admin_load_data(true) v");
  try {
    await signIn(db);
    await db.exec("RESET ROLE");
    const dish = await v("INSERT INTO public.food_items(name_en,quantity_needed) VALUES('Cake',3) RETURNING id v");
    const other = await v("INSERT INTO public.food_items(name_en,quantity_needed,venue_ids) VALUES('Coffee',3,'{}') RETURNING id v");
    const home = await v("INSERT INTO public.households(household_name,planning_group_id,food) VALUES('Household','general',true) RETURNING id v");
    await db.query("INSERT INTO public.guests(household_id,first_name) VALUES($1,'Guest')", [home]);
    const another = await v("INSERT INTO public.households(household_name,planning_group_id,food) VALUES('Other','general',true) RETURNING id v");
    await db.exec("SET ROLE authenticated");
    const fields = { name: "Dinner", session_key: "dinner" };
    const id = await v("SELECT public.admin_save_session(null,$1) v", [fields]);
    const session = async () => (await data()).sessions.find(s => s.id === id);
    const edit = async fields => v("SELECT public.admin_save_session($1,$2) v", [id, await withRecordRevision(db, "sessions", id, fields)]);
    assert.equal((await session()).food_mode, "event");
    assert.equal((await data()).settings.food_auto_close, false);
    await edit({ ...fields, food_mode: "separate", food_deadline_mode: "custom", food_deadline: "2030-06-15T16:30Z", food_auto_close: true });
    const dinner = await session();
    assert.deepEqual(dinner.food_quantities, { [dish]: 3 });
    assert.equal(dinner.food_auto_close, true);
    assert.equal(dinner.rsvp_deadline_mode, "event");
    const invite = is_invited => v("SELECT public.admin_save_session_assignments($1,$2) v", [home, [{session_id: id, is_invited}]]);
    await invite(true);
    const menu = (values, expected) => v("SELECT public.admin_save_session_food($1,$2,$3) v", [id, values, expected]);
    const assignment = (who, values, expected = null, enabled = true) =>
      v("SELECT public.admin_set_session_food($1,$2,$3,$4,$5) v", [id, who, enabled, values, expected]);
    const caps = { [dish]: 2 }, portions = { [dish]: { quantity: 2, notes: null } };
    await menu(caps, dinner.food_quantities);
    await assert.rejects(() => menu(caps, dinner.food_quantities), /changed/);
    await assert.rejects(() => menu({ [other]: 1 }, caps), /unavailable/);
    await assert.rejects(() => assignment(another, portions), /unavailable/);
    await assert.rejects(() => assignment(home, { [dish]: { quantity: 3 } }), /remaining/);
    await assignment(home, {}, null, false);
    assert.equal((await data()).sessionFood[0].enabled, false);
    await assignment(home, portions, (await data()).sessionFood[0]);
    const row = (await data()).sessionFood[0];
    assert.equal(row.interest, true);
    assert.equal(row.enabled, true);
    assert.deepEqual(row.claims, portions);
    assert.equal((await data()).claims.length, 0);
    await assert.rejects(() => assignment(home, {}), /changed/);
    await assert.rejects(() => menu({ [dish]: 1 }, caps), /existing claims/);
    await assert.rejects(() => edit({ ...fields, food_mode: "none" }), /commitments/);
    await assert.rejects(() => invite(false), /commitments/);
    await assert.rejects(() => db.query("SELECT public.admin_set_food_access($1,false,true,'test')", [home]), /commitments/);
    await assert.rejects(() => db.query("SELECT * FROM public.session_food_answers"), /permission denied/);
    await assert.rejects(() => db.query("DELETE FROM public.food_items WHERE id=$1", [dish]), /session menus|permission denied/);
    const backup = await v("SELECT public.admin_export_backup() v");
    assert.deepEqual(backup.payload.tables["public.session_food_answers"], [row]);
    const dst = await createDatabase();
    try {
      await signIn(dst);
      await dst.query("SELECT public.admin_restore_backup($1,'RESTORE My event')", [backup]);
      const restored = (await dst.query("SELECT public.admin_load_data(true) v")).rows[0].v;
      assert.deepEqual(restored.sessionFood, [row]);
      assert.deepEqual(restored.sessions.find(s => s.id === id).food_quantities, caps);
    } finally { await dst.close(); }
    await assignment(home, {}, row);
    await edit({ ...fields, food_mode: "none" });
    assert.equal((await session()).food_deadline, null);
    assert.deepEqual((await session()).food_quantities, {});
    await db.exec("RESET ROLE; SET ROLE anon");
    await assert.rejects(() => assignment(home, portions), /permission denied/);
    console.log("PASS session menu, independent assignments, access, stale saves, capacity and backup restore");
  } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
