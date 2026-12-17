// Synthetic household and menu data in a disposable PostgreSQL instance only.
const assert = require("node:assert/strict");
const { createDatabase, signIn } = require("./helpers/alpha-database.cjs");

(async () => {
  const db = await createDatabase();
  const q = (sql, args = []) => db.query(sql, args);
  const value = async (sql, args) => (await q(sql, args)).rows[0].v;
  try {
    await signIn(db);
    await db.exec("RESET ROLE");
    const venue = await value("INSERT INTO public.event_locations(name) VALUES('Inn') RETURNING id v");
    const group = await value("INSERT INTO public.food_groups(name) VALUES('Breakfast') RETURNING id v");
    const dish = (name, bundle = null) => value(
      "INSERT INTO public.food_items(name_en,quantity_needed,food_group_id,admin_comment) VALUES($1,6,$2,'Private note') RETURNING id v",
      [name, bundle],
    );
    const salad = await dish("Salad"), tea = await dish("Tea", group), toast = await dish("Toast", group);
    const pie = await dish("Pie");
    await q("UPDATE public.food_items SET venue_ids=ARRAY[$1]::uuid[] WHERE id=$2", [venue, pie]);
    const session = (key, mode, caps = {}, location = null) => value(
      "INSERT INTO public.event_sessions(session_key,name,food_mode,food_quantities,location_id) VALUES($1,$1,$2,$3,$4) RETURNING id v",
      [key, mode, caps, location],
    );
    const meal = await session("meal", "separate", { [salad]: 2, [tea]: 1, [toast]: 1, [pie]: 2 }, venue);
    const picnic = await session("picnic", "separate", { [salad]: 3 });
    const ceremony = await session("ceremony", "none");
    const shared = await session("shared", "event"), second = await session("second", "event");
    const household = async (name, sessions, access = true) => {
      const id = await value(
        "INSERT INTO public.households(household_name,planning_group_id,food) VALUES($1,'general',$2) RETURNING id v",
        [name, access],
      );
      const guest = await value("INSERT INTO public.guests(household_id,first_name) VALUES($1,'Guest') RETURNING id v", [id]);
      for (const sid of sessions) await q("INSERT INTO public.household_session_defaults VALUES ($1,$2,true)", [id, sid]);
      return { id, guest };
    };
    const a = await household("Several", [shared, second, meal, picnic, ceremony]);
    const b = await household("Separate only", [meal, picnic]);
    const c = await household("Ceremony only", [ceremony]);
    const d = await household("Shared only", [shared, second]);
    const e = await household("No detailed access", [picnic], false);
    await q("INSERT INTO public.guest_session_overrides VALUES($1,$2,false)", [b.guest, picnic]);
    await q("UPDATE public.event_sessions SET food_deadline_mode='custom',food_deadline=now()-interval '1 day' WHERE id=$1", [meal]);
    await db.exec("UPDATE public.event_settings SET is_published=true,food_deadline=now()-interval '1 hour',food_auto_close=false");
    for (const h of [a, b, c, d, e])
      h.code = await value("SELECT invite_code v FROM public.households WHERE id=$1", [h.id]);
    const food = h => value("SELECT public.get_household_food($1) v", [h.code]);
    const menu = async (h, sid) => (await food(h)).menus.find(m => m.session_id === sid);
    const interest = (h, sid, yes) => value("SELECT public.set_session_food_interest($1,$2,$3,NULL) v", [h.code, sid, yes]);
    const claim = (h, sid, item, quantity, notes = null) =>
      q("SELECT public.set_session_food_claim($1,$2,$3,$4,$5)", [h.code, sid, item, quantity, notes]);
    const bundle = (h, qty) => q("SELECT public.set_session_food_group($1,$2,$3,$4)", [h.code, meal, group, qty]);
    const confirm = (h, sid, items) => q("SELECT public.confirm_session_food($1,$2,$3)", [h.code, sid, items]);
    const eventClaim = (h, item, qty) => q("SELECT public.set_household_food_claim($1,$2,$3,NULL)", [h.code, item, qty]);
    const eventInterest = h => q("SELECT public.set_household_food_interest($1,true,NULL)", [h.code]);

    // Only the guest gateway may call these endpoints, including signed-in guests.
    for (const role of ["anon", "authenticated"]) {
      await db.exec("SET ROLE " + role);
      await assert.rejects(() => interest(a, meal, true), /permission denied/);
      await assert.rejects(() => claim(a, meal, salad, 1), /permission denied/);
      await assert.rejects(() => bundle(a, 1), /permission denied/);
      await assert.rejects(() => confirm(a, meal, []), /permission denied/);
      await assert.rejects(() => q("SELECT * FROM public.session_food_answers"), /permission denied/);
      await db.exec("RESET ROLE");
    }
    await db.exec("SET ROLE service_role");
    const initial = await food(a);
    assert.equal(initial.menus.length, 3);
    assert.equal(initial.stage, "interest");
    assert.deepEqual(new Set((await menu(a, null)).session_ids), new Set([shared, second]));
    assert.ok(initial.menus.every(m => !m.items.length && !m.groups.length && !m.closed));
    assert.deepEqual((await food(c)).menus, []);
    assert.deepEqual((await food(b)).menus.map(m => m.session_id), [meal]);
    assert.equal((await food(d)).menus, undefined);
    await assert.rejects(() => interest(b, picnic, true), /Invalid food invitation/);
    await assert.rejects(() => interest(a, shared, true), /Invalid food invitation/);
    await assert.rejects(() => interest(c, ceremony, true), /Invalid food invitation/);
    await assert.rejects(() => eventInterest(c), /unavailable/);
    await assert.rejects(() => claim(a, meal, salad, 1), /not open/);
    assert.equal((await interest(a, meal, true)).menus.find(m => m.session_id === meal).interest, true);
    await interest(a, meal, true);
    await assert.rejects(() => interest(a, meal, false), /already confirmed/);
    assert.equal(await food(e), null);
    await assert.rejects(() => interest(e, picnic, true), /Invalid food invitation/);
    assert.equal((await menu(a, picnic)).interest, null);
    assert.equal((await menu(a, null)).interest, null);
    await db.exec("RESET ROLE; UPDATE public.event_settings SET food_stage='selection'; SET ROLE service_role");
    assert.equal(await food(e), null);
    await assert.rejects(() => claim(e, picnic, salad, 1), /Invalid food invitation/);

    // A private menu at one venue must not expand the shared menu at another.
    assert.equal((await menu(a, null)).items.some(item => item.id === pie), false);
    await assert.rejects(() => eventClaim(a, pie, 1), /unavailable/);
    await assert.rejects(() => eventClaim(b, salad, 1), /unavailable/);
    await assert.rejects(() => claim(a, picnic, pie, 1), /unavailable/);
    await assert.rejects(() => claim(a, meal, tea, 1), /unavailable/);
    await assert.rejects(() => claim(a, meal, salad, 1001), /Invalid/);
    await assert.rejects(() => claim(a, meal, salad, 1, "x".repeat(501)), /Invalid/);
    await claim(a, meal, salad, 2, "In a bowl");
    await claim(a, picnic, salad, 1);
    await eventClaim(a, salad, 3);
    await bundle(a, 1);
    await assert.rejects(() => bundle(b, 1), /Insufficient/);
    await assert.rejects(() => claim(b, meal, salad, 1), /Insufficient/);
    const dinner = await menu(a, meal);
    assert.equal(dinner.items.find(item => item.id === salad).quantity_needed, 2);
    assert.equal(dinner.claims.find(item => item.food_item_id === salad).notes, "In a bowl");
    assert.equal(dinner.claims.length, 3);
    assert.equal((await menu(a, picnic)).items.find(item => item.id === salad).claimed_total, 1);
    assert.equal((await menu(a, null)).items.find(item => item.id === salad).claimed_total, 3);
    assert.equal((await menu(b, meal)).items.some(item => item.id === salad), false);
    assert.equal(JSON.stringify(await food(b)).includes("In a bowl"), false);
    assert.equal(JSON.stringify(await food(a)).includes("Private note"), false);
    const review = dinner.claims.map(({ food_item_id, quantity }) => ({ food_item_id, quantity }));
    await assert.rejects(() => confirm(a, meal, review.slice(1)), /changed/);
    await assert.rejects(() => confirm(a, meal, [review[0], review[0]]), /Invalid/);
    await confirm(a, meal, review);
    await confirm(a, meal, review.toReversed());
    await assert.rejects(() => claim(a, meal, salad, 0), /unavailable/);
    await assert.rejects(() => bundle(a, 0), /unavailable/);
    assert.equal((await menu(a, meal)).confirmed, true);
    assert.equal((await menu(a, picnic)).confirmed, false);
    assert.equal((await menu(a, null)).confirmed, false);

    // Custom auto-closing does not affect RSVP, another session or the shared menu.
    await db.exec("RESET ROLE");
    await q("UPDATE public.event_sessions SET food_auto_close=true WHERE id=$1", [meal]);
    await db.exec("SET ROLE service_role");
    assert.equal((await menu(a, meal)).closed, true);
    assert.equal((await menu(a, meal)).claims.length, 3);
    assert.equal((await menu(a, picnic)).closed, false);
    assert.equal((await menu(a, null)).closed, false);
    await assert.rejects(() => interest(b, meal, true), /deadline passed/);
    await assert.rejects(() => claim(b, meal, pie, 1), /deadline passed/);
    await assert.rejects(() => bundle(b, 1), /deadline passed/);
    await assert.rejects(() => confirm(b, meal, review), /deadline passed/);
    const replies = [{ guest_id: b.guest, session_id: meal, status: "attending" }];
    await assert.rejects(() => q("SELECT public.submit_household_response($1,gen_random_uuid(),$2,NULL,true)", [b.code, replies]), /unavailable/);
    await q("SELECT public.submit_household_rsvp($1,gen_random_uuid(),$2,NULL)", [b.code, replies]);
    await claim(a, picnic, salad, 2);
    await eventClaim(a, salad, 4);

    await db.exec("RESET ROLE; UPDATE public.event_settings SET food_auto_close=true; SET ROLE service_role");
    assert.ok((await food(d)).closed && (await menu(a, null)).closed && (await menu(a, picnic)).closed);
    await assert.rejects(() => claim(a, picnic, salad, 0), /deadline passed/);
    await assert.rejects(() => eventInterest(d), /deadline passed/);
    await assert.rejects(() => eventClaim(a, salad, 0), /deadline passed/);
    await assert.rejects(() => q("SELECT public.set_household_food_group($1,$2,1)", [d.code, group]), /deadline passed/);
    await assert.rejects(() => q("SELECT public.confirm_household_food($1)", [d.code]), /deadline passed/);
    await assert.rejects(() => q("SELECT public.confirm_household_food($1,$2)", [a.code, [{ food_item_id: salad, quantity: 4 }]]), /deadline passed/);
    await db.exec("RESET ROLE");
    await q("UPDATE public.event_sessions SET food_deadline_mode='none' WHERE id=$1", [picnic]);
    await q("INSERT INTO public.session_food_answers(session_id,household_id,enabled) VALUES($1,$2,false)", [meal, b.id]);
    await q("UPDATE public.event_sessions SET food_auto_close=false WHERE id=$1", [meal]);
    await db.exec("SET ROLE service_role");
    assert.deepEqual((await food(b)).menus, []);
    await assert.rejects(() => interest(b, meal, true), /Invalid food invitation/);
    await assert.rejects(() => claim(b, meal, pie, 1), /Invalid food invitation/);
    assert.equal((await menu(a, picnic)).food_deadline, null);
    assert.equal((await menu(a, picnic)).closed, false);
    await claim(a, picnic, salad, 3);
    await db.exec("RESET ROLE; UPDATE public.event_settings SET food_enabled=false; SET ROLE service_role");
    assert.equal(await food(a), null);
    await assert.rejects(() => claim(a, picnic, salad, 1), /not published/);
    console.log("PASS guest Food menus, shared quantities, scoped eligibility, interest, confirmations, deadlines, group capacity and gateway access.");
  } finally {
    await db.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
