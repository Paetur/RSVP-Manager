const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createDatabase, signIn, withRecordRevision } = require("./helpers/alpha-database.cjs");

async function checkExtensions(db) {
  const q = (sql, args = []) => db.query(sql, args);
  const value = async (sql, args) => (await q(sql, args)).rows[0].v;
  await db.exec("RESET ROLE");
  const household = { household_name: "Example", planning_group_id: "general", language: "en" };
  const id = await value(
    "INSERT INTO public.households(household_name,planning_group_id,food) VALUES('Example','general',true) RETURNING id v",
  );
  const people = (await q("INSERT INTO public.guests(household_id,first_name) VALUES($1,'Alex'),($1,'Kim') RETURNING id", [id])).rows;
  const session = (name, required = true, active = true) => value(
    "INSERT INTO public.event_sessions(session_key,name,requires_rsvp,is_active) VALUES($1,$1,$2,$3) RETURNING id v",
    [name, required, active],
  );
  const first = await session("first"), extra = await session("extra"), last = await session("last");
  const walk = await session("walk", false), inactive = await session("inactive", true, false);
  const excluded = await session("excluded"), individual = await session("individual", false);
  await q("INSERT INTO public.household_session_defaults VALUES($1,$2,true),($1,$3,false)", [id, first, extra]);
  await q("INSERT INTO public.guest_session_overrides VALUES($1,$3,false),($1,$4,false),($2,$4,false),($2,$5,true)",
    [people[0].id, people[1].id, extra, excluded, individual]);
  const item = await value("INSERT INTO public.food_items(name_en,quantity_needed) VALUES('Salad',4) RETURNING id v");
  await db.exec("UPDATE public.event_settings SET is_published=true,food_enabled=true,food_stage='selection'");
  const code = await value("SELECT invite_code v FROM public.households WHERE id=$1", [id]);
  const answer = (session_id, index = 1) => ({ guest_id: people[index].id, session_id, status: "attending" });
  const original = people.map((_, i) => answer(first, i));
  const guest = () => value("SELECT public.get_invitation_v2($1) v", [code]);
  const submit = rows => value("SELECT public.submit_household_rsvp($1,gen_random_uuid(),$2) v", [code, rows]);
  const assignment = (session_id, is_invited = true) => ({ session_id, is_invited });
  const invite = changes => q("SELECT public.admin_save_session_assignments($1,$2)", [id, changes]);
  const add = sid => q("SELECT public.admin_edit_session_households($1,ARRAY[$2]::uuid[],'{}')", [sid, id]);
  const initial = () => value("SELECT public.submit_household_response($1,$2,$3,'First answer',true) v",
    [code, "20261217-ffff-4888-bbbb-111111111111", original]);
  await db.exec("SET ROLE service_role");
  const saved = await initial();
  await q("SELECT public.set_household_food_claim($1,$2,1,null)", [code, item]);
  await db.exec("RESET ROLE");
  const history = () => value(`SELECT jsonb_build_object(
    'code',h.invite_code,'food',h.food_interest,'original',s,
    'claims',(SELECT jsonb_agg(c) FROM public.food_claims c WHERE c.household_id=h.id),
    'answers',(SELECT jsonb_agg(r ORDER BY r.guest_id) FROM public.guest_session_responses r
      WHERE r.last_submission_id=s.id)) v
    FROM public.households h JOIN public.rsvp_submissions s ON h.id=s.household_id WHERE s.id=$1`, [saved.rsvp.submission_id]);
  const before = await history();
  assert.equal(before.claims.length, 1);
  await db.exec("SET ROLE service_role");
  await assert.rejects(() => add(walk), /permission denied/);
  await db.exec(`RESET ROLE; UPDATE public.admins SET access_permissions=jsonb_set(
    jsonb_set(app_private.permission_preset('full'),'{preset}','"custom"'),'{sections,invites}','"view"');
    SET ROLE authenticated`);
  await assert.rejects(() => invite([assignment(walk)]), /permission|access/i);
  await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('full'); SET ROLE authenticated");
  await add(walk);
  await db.exec("SET ROLE service_role");
  assert.equal((await guest()).household.rsvp_state, "locked", "an informational invitation needs no new answer");
  await db.exec("SET ROLE authenticated");
  await assert.rejects(() => add(first), /RSVP history/);
  await assert.rejects(() => add(individual), /RSVP history/);
  await assert.rejects(() => add(excluded), /RSVP history/);
  await assert.rejects(() => add(inactive), /Session not found/);
  await assert.rejects(() => invite([{ ...assignment(first, false), guest_id: people[0].id }]), /RSVP history/);
  await assert.rejects(() => invite([assignment(extra), assignment(first, false)]), /RSVP history/);
  await db.exec("RESET ROLE");
  const expected = await value("SELECT app_private.household_session_snapshot($1) v", [id]);
  assert.equal(expected.defaults.find(d => d.session_id === extra).is_invited, false, "mixed changes roll back together");
  await q("UPDATE public.event_sessions SET rsvp_deadline_mode='custom', rsvp_deadline=now()-interval '1 day' WHERE id=$1", [extra]);
  await db.exec("SET ROLE authenticated");
  const values = await withRecordRevision(db, "households", id, {
    ...household, session_assignments_expected: expected, session_assignments: [assignment(extra)],
  });
  await q("SELECT public.admin_save_household($1,$2)", [id, values]);
  await assert.rejects(() => q("SELECT public.admin_save_household($1,$2)", [id, values]), /changed/);
  const preview = await value("SELECT public.admin_guest_preview($1,false)->'invitation' v", [id]);
  const current = (await value("SELECT public.admin_load_data() v")).households.find(h => h.id === id);
  assert.equal(current.rsvp_state, "open");
  assert.equal(current.latest_rsvp_submission_id, null);
  assert.ok(current.rsvp_submitted_at);
  // Full backups may omit the audit log. The lock on the first session
  // and the invitation to the extra session must survive that restore.
  const backup = await value("SELECT public.admin_export_backup(p_include_logs=>false) v");
  const restored = await createDatabase();
  try {
    await signIn(restored);
    await restored.query("SELECT public.admin_restore_backup($1,$2)",
      [backup, "RESTORE " + backup.payload.tables["public.event_settings"][0].event_name]);
    const restoredLink = (await restored.query(
      "SELECT public.admin_guest_preview($1,false)->'invitation' v", [id])).rows[0].v;
    assert.deepEqual(restoredLink.household, preview.household);
    assert.deepEqual(restoredLink.invitations.filter(i => i.requires_rsvp && !i.rsvp_locked).map(i => i.session_id), [extra]);
  } finally {
    await restored.close();
  }
  await db.exec("RESET ROLE");
  assert.equal(await value("SELECT app_private.rsvp_photo_stage_allowed($1,true,false,true) v", [id]), true);
  assert.deepEqual(await history(), before);
  await db.exec("SET ROLE service_role");
  const waiting = await guest();
  assert.deepEqual(waiting.household, preview.household);
  assert.ok(waiting.household.has_partial_rsvp && waiting.household.independent_rsvp);
  assert.ok(!waiting.household.can_add_guests && !waiting.household.can_submit_rsvp);
  assert.equal(waiting.household.rsvp_comment, "First answer");
  assert.deepEqual(waiting.invitations.filter(i => i.session_id === extra).map(i => i.guest_id), [people[1].id]);
  assert.ok(waiting.invitations.filter(i => i.session_id === first).every(i => i.rsvp_locked && i.response === "attending"));
  await assert.rejects(() => q("SELECT public.add_household_guest($1,gen_random_uuid(),'Extra','',false)", [code]), /after an RSVP/);
  await assert.rejects(() => submit(original), /locked/);
  await assert.rejects(() => submit([answer(extra)]), /deadline/);
  assert.ok((await initial()).rsvp.already_processed, "original request stays idempotent");
  await db.exec("SET ROLE authenticated");
  await q("SELECT public.admin_authorize_late_rsvp($1,now()+interval '1 day',null)", [id]);
  await add(last);
  await db.exec("SET ROLE service_role");
  await assert.rejects(() => submit([answer(extra, 0)]), /unauthorized/);
  await assert.rejects(() => submit([answer(extra), ...original]), /locked/);
  const partial = await submit([answer(extra)]);
  assert.equal(partial.is_partial, true);
  await assert.rejects(() => submit([answer(extra)]), /locked/);
  const final = people.map((_, i) => answer(last, i));
  const onBehalf = review => q("SELECT public.admin_edit_household_rsvp($1,'open',null,$2,null)", [id, {
    submit: true, responses: final.map(r => ({ ...r, expected_status: null })), expected_responses: review,
  }]);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(() => onBehalf(final), /changed/);
  await onBehalf([...original, answer(extra), ...final]);
  await db.exec("RESET ROLE");
  assert.deepEqual(await history(), before);
  const rows = (await q("SELECT submission_snapshot,source FROM public.rsvp_submissions WHERE household_id=$1 ORDER BY submission_number", [id])).rows;
  assert.deepEqual(rows[1].submission_snapshot, [answer(extra)]);
  assert.deepEqual(rows[2], { source: "admin", submission_snapshot: final.sort((a,b) => a.guest_id.localeCompare(b.guest_id)) });
  assert.equal(await value(`SELECT count(*)::int v FROM public.management_audit WHERE household_id=$1 AND actor_user_id=auth.uid()
    AND entity_type='session_invitations' AND after_value->'extension'='true'`, [id]), 3);
  await db.exec("SET ROLE service_role");
  assert.equal((await guest()).household.rsvp_state, "locked");
  await db.exec("RESET ROLE");
  const again = await session("again");
  await db.exec("SET ROLE authenticated");
  await add(again);
  await db.exec("SET ROLE service_role");
  assert.deepEqual((await guest()).invitations.filter(i => i.can_submit_rsvp).map(i => i.session_id), [again, again]);
  assert.equal((await submit(people.map((_, i) => answer(again, i)))).submission_number, 4);
  assert.equal((await guest()).household.rsvp_state, "locked");
  await db.exec("RESET ROLE");
  assert.deepEqual(await history(), before);
}

async function checkGuestExceptions(db) {
  const q = (sql, args = []) => db.query(sql, args);
  const value = async (sql, args) => (await q(sql, args)).rows[0].v;
  const id = await value("INSERT INTO public.households(household_name,planning_group_id,food) VALUES('Late guests','general',true) RETURNING id v");
  const original = await value("INSERT INTO public.guests(household_id,first_name) VALUES($1,'Robin') RETURNING id v", [id]);
  const venue = await value("INSERT INTO public.event_locations(name,accommodation_enabled) VALUES('Hall',true) RETURNING id v");
  const session = (name, required = true, active = true) => value(
    "INSERT INTO public.event_sessions(session_key,name,location_id,requires_rsvp,is_active) VALUES($1,$1,$2,$3,$4) RETURNING id v",
    [name, venue, required, active]);
  const dinner = await session("dinner"), brunch = await session("brunch"), tour = await session("tour", false);
  const closed = await session("closed", true, false), later = await session("reception");
  await q("INSERT INTO public.household_session_defaults VALUES($1,$2,true)", [id, dinner]);
  const code = await value("SELECT invite_code v FROM public.households WHERE id=$1", [id]);
  const salad = await value("INSERT INTO public.food_items(name_en,quantity_needed) VALUES('Rice',4) RETURNING id v");
  const reply = (guest_id, session_id, status = "attending") => ({ guest_id, session_id, status });
  const correction = (...args) => ({ ...reply(...args), expected_status: null });
  await db.exec("SET ROLE service_role");
  const first = await value("SELECT public.submit_household_response($1,gen_random_uuid(),$2,'Saved answer',true) v",
    [code, [reply(original, dinner)]]);
  await q("SELECT public.set_household_food_claim($1,$2,1,null)", [code, salad]);
  await db.exec("RESET ROLE");
  await q("INSERT INTO public.accommodation_requests(household_id,venue_id,interest,people,status) VALUES($1,$2,'yes',1,'arranged')", [id, venue]);
  const preserved = () => value(`SELECT jsonb_build_object('snapshot',s,'answer',r,'claim',c,'stay',a,
    'interest',h.food_interest,'code',h.invite_code,'defaults',d) v FROM public.households h
    JOIN public.rsvp_submissions s ON s.household_id=h.id AND s.id=$1
    JOIN public.guest_session_responses r ON r.guest_id=$2 AND r.session_id=$3
    JOIN public.household_session_defaults d ON d.household_id=h.id AND d.session_id=$3
    JOIN public.food_claims c ON c.household_id=h.id JOIN public.accommodation_requests a ON a.household_id=h.id`,
    [first.rsvp.submission_id, original, dinner]);
  const before = await preserved();
  const active = (await q("SELECT id FROM public.event_sessions WHERE is_active")).rows.map(s => s.id);
  const sessions = (choices, defaults = [dinner]) => active.map(session_id => ({
    session_id, expected_default: defaults.includes(session_id), invited: choices[session_id] ?? null,
  }));
  const alex = { id: randomUUID(), first_name: "Alex", is_child: false, sessions: sessions({ [dinner]: false, [brunch]: true }) };
  const pat = { id: randomUUID(), first_name: "Pat", is_child: true, sessions: sessions({ [dinner]: true, [tour]: true }) };
  const changes = { guests: [alex, pat], responses: [correction(alex.id, brunch), correction(pat.id, dinner, "declined")] };
  const edit = (payload = changes, state = "locked", household = id) => q(
    "SELECT public.admin_edit_household_rsvp($1,$2,$3,$4,'Private note')",
    [household, state, state === "open" ? null : first.rsvp.submission_id, payload]);
  for (const section of ["invites", "households"]) {
    await db.exec(`RESET ROLE; UPDATE public.admins SET access_permissions=jsonb_set(
      jsonb_set(app_private.permission_preset('full'),'{preset}','"custom"'),'{sections,${section}}','"view"');
      SET ROLE authenticated`);
    await assert.rejects(() => edit(), /permission|access/i);
  }
  await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('full'); SET ROLE authenticated");
  const invalid = rows => edit({ ...changes, guests: [pat, { ...alex, sessions: rows }] });
  for (const rows of [alex.sessions.slice(1), [...alex.sessions, alex.sessions[0]],
    ...[closed, randomUUID()].map(session_id => [...alex.sessions, { session_id, invited: true, expected_default: false }]),
    sessions({}, [])]) await assert.rejects(() => invalid(rows), /Session invitations changed/);
  for (const rows of [null, {}, [{ ...alex.sessions[0], invited: "yes" }], [{ session_id: dinner, expected_default: true }]])
    await assert.rejects(() => invalid(rows), /Invalid RSVP/);
  await assert.rejects(() => invalid(sessions({ [dinner]: false })), /at least one session/);
  await assert.rejects(() => edit({ ...changes, responses: changes.responses.slice(1) }), /Answer each required RSVP/);
  for (const answer of [correction(alex.id, dinner), correction(pat.id, tour)])
    await assert.rejects(() => edit({ ...changes, responses: [...changes.responses, answer] }), /not invited/);
  assert.equal(await value("SELECT count(*)::int v FROM public.guests WHERE household_id=$1", [id]), 1, "the whole batch rolls back");
  await edit();
  await edit();
  await assert.rejects(() => invalid(sessions({ [brunch]: true })), /Session invitations changed/);
  await assert.rejects(() => edit({ guests: [{ ...alex, id: original, first_name: "Robin" }] }), /Session invitations changed/);
  const history = async () => (await value("SELECT public.admin_household_rsvp_history($1) v", [id])).entries;
  const additions = (await history()).filter(e => e.action === "guest_added" && e.details.reason);
  assert.equal(additions.length, 2, "an identical retry does not duplicate guest history");
  assert.deepEqual(additions.find(e => e.details.guest === "Alex").details.exceptions,
    [{ session: "brunch", invited: true }, { session: "dinner", invited: false }]);
  assert.deepEqual(additions.find(e => e.details.guest === "Pat").details.exceptions,
    [{ session: "dinner", invited: true }, { session: "tour", invited: true }], "explicit choices equal to defaults still count");
  await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('view'); SET ROLE authenticated");
  const limited = await history();
  assert.doesNotMatch(JSON.stringify(limited), /Private note/);
  assert.ok(limited.some(e => e.details.guest === "Pat" && e.details.exceptions?.length === 2));
  await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('full')");
  assert.deepEqual(await preserved(), before);
  const portal = () => value("SELECT public.get_invitation_v2($1) v", [code]);
  await db.exec("SET ROLE service_role");
  const locked = await portal();
  assert.equal(locked.household.rsvp_state, "locked");
  assert.deepEqual(locked.invitations.filter(i => i.guest_id === alex.id).map(i => [i.session_id, i.response]), [[brunch, "attending"]]);
  assert.ok(locked.invitations.some(i => i.guest_id === pat.id && i.session_id === tour && !i.requires_rsvp));
  await db.exec("SET ROLE authenticated");
  await q("SELECT public.admin_save_session_assignments($1,$2)", [id, [{ session_id: later, is_invited: true }]]);
  const lee = { id: randomUUID(), first_name: "Lee", is_child: false, sessions: sessions({}, [dinner, later]) };
  await assert.rejects(() => edit({ guests: [lee] }, "open"), /Answer each required RSVP/);
  await edit({ guests: [lee], responses: [correction(lee.id, dinner)] }, "open");
  await db.exec("SET ROLE service_role");
  const pending = await portal();
  assert.ok(pending.invitations.some(i => i.session_id === brunch && i.rsvp_locked), "extending the household preserves a guest-only confirmation");
  assert.deepEqual(pending.invitations.filter(i => i.guest_id === lee.id && i.can_submit_rsvp).map(i => i.session_id), [later]);
  await db.exec("SET ROLE authenticated");
  const sam = { ...lee, id: randomUUID(), first_name: "Sam", sessions: sessions({ [brunch]: true, [dinner]: false }, [dinner, later]) };
  const final = [original, alex.id, pat.id, lee.id, sam.id].map(person => reply(person, later));
  await edit({ submit: true, guests: [sam], responses: [correction(sam.id, brunch), ...final.map(r => ({ ...r, expected_status: null }))],
    expected_responses: [reply(original, dinner), reply(alex.id, brunch), reply(pat.id, dinner, "declined"), reply(lee.id, dinner),
      reply(sam.id, brunch), ...final] }, "open");
  const after = await history();
  assert.ok(after.some(e => e.action === "admin_correction" && e.details.guest === "Sam" && e.details.session === "brunch"));
  assert.equal(after.find(e => e.action === "submitted" && e.details.source === "admin").details.response_count, 5);
  await db.exec("RESET ROLE");
  assert.deepEqual(await preserved(), before);

  // With no assignments the shared menu is the fallback. A first invitation must not strand a commitment.
  const unassigned = await value("INSERT INTO public.households(household_name,planning_group_id,food) VALUES('Unassigned','general',true) RETURNING id v");
  await q("INSERT INTO public.food_claims(household_id,food_item_id) VALUES($1,$2)", [unassigned, salad]);
  await q("UPDATE public.event_sessions SET food_mode='none' WHERE id=$1", [tour]);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(() => edit({ guests: [{ ...lee, id: randomUUID(), sessions: sessions({ [tour]: true }, []) }] },
    "open", unassigned), /Resolve shared food commitments/);
  await db.exec("RESET ROLE");
}

(async () => {
  const db = await createDatabase(),
    q = (sql, args = []) => db.query(sql, args);
  const value = async (sql, args) => (await q(sql, args)).rows[0].v;
  const save = async (sql, [id, values, ...rest]) =>
    q(sql, [id, await withRecordRevision(db, "households", id, values), ...rest]);
  try {
    await signIn(db);
    await db.exec("RESET ROLE");
    const sid = await value(
      "INSERT INTO public.event_sessions(session_key,name) VALUES('sample','Sample session') RETURNING id v",
    );
    await db.exec("SET ROLE authenticated");
    const initial = {
      household_name: "Synthetic household",
      planning_group_id: "general",
      language: "en",
    };
    const id = await value("SELECT public.admin_save_household(null,$1) v", [
      initial,
    ]);
    const snapshot = async () => {
      await db.exec("RESET ROLE");
      const result = await value(
        "SELECT app_private.household_session_snapshot($1) v",
        [id],
      );
      await db.exec("SET ROLE authenticated");
      return result;
    };
    await assert.rejects(() => q("SELECT app_private.household_session_snapshot($1)", [id]), /permission denied/);
    const old = await snapshot();
    await save("SELECT public.admin_save_household($1,$2)", [
      id,
      {
        ...initial,
        household_name: "Changed together",
        session_assignments_expected: old,
        session_assignments: [
          { session_id: sid, guest_id: null, is_invited: true },
        ],
      },
    ]);
    const state = await value("SELECT public.admin_load_data() v");
    assert.equal(
      state.households.find((h) => h.id === id).household_name,
      "Changed together",
    );
    assert.equal(
      state.defaults.find((d) => d.household_id === id).is_invited,
      true,
    );
    await assert.rejects(
      () =>
        save("SELECT public.admin_save_household($1,$2)", [
          id,
          {
            ...initial,
            household_name: "Must roll back",
            session_assignments_expected: old,
            session_assignments: [],
          },
        ]),
      /changed; refresh/,
    );
    assert.equal(
      (await value("SELECT public.admin_load_data() v")).households.find(
        (h) => h.id === id,
      ).household_name,
      "Changed together",
    );
    await q("SELECT public.admin_create_guest($1,$2)", [
      id,
      { first_name: "Example" },
    ]);
    const guestId = (
      await value("SELECT public.admin_load_data() v")
    ).guests.find((g) => g.household_id === id).id;
    for (const invited of [true, null]) {
      const expected = await snapshot();
      await save("SELECT public.admin_save_household($1,$2)", [
        id,
        {
          ...initial,
          household_name: "Changed together",
          session_assignments_expected: expected,
          session_assignments: [
            { session_id: sid, guest_id: guestId, is_invited: invited },
          ],
        },
      ]);
      const saved = (
        await value("SELECT public.admin_load_data() v")
      ).overrides.find((o) => o.guest_id === guestId);
      assert.equal(saved?.is_invited, invited === null ? undefined : true);
    }
    const current = await snapshot();
    const beforeFood = (
      await value("SELECT public.admin_load_data() v")
    ).households.find((h) => h.id === id).food;
    await assert.rejects(
      () =>
        save("SELECT public.admin_save_household_with_food($1,$2,$3,$4)", [
          id,
          {
            ...initial,
            session_assignments_expected: current,
            session_assignments: [
              { session_id: sid, guest_id: null, is_invited: false },
            ],
          },
          !beforeFood,
          !beforeFood,
        ]),
      /changed/i,
    );
    assert.equal(
      (await value("SELECT public.admin_load_data() v")).defaults.find(
        (d) => d.household_id === id,
      ).is_invited,
      true,
      "later food failure rolls back session changes too",
    );
    await db.exec("RESET ROLE");
    await q("UPDATE public.households SET rsvp_state='locked' WHERE id=$1", [
      id,
    ]);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(
      () =>
        save("SELECT public.admin_save_household($1,$2)", [
          id,
          {
            ...initial,
            session_assignments_expected: current,
            session_assignments: [
              { session_id: sid, guest_id: null, is_invited: false },
            ],
          },
        ]),
      /RSVP history/,
    );
    assert.equal(
      (await value("SELECT public.admin_load_data() v")).households.find(
        (h) => h.id === id,
      ).household_name,
      "Changed together",
    );
    await save("SELECT public.admin_save_household($1,$2)", [
      id,
      { ...initial, household_name: "Details still editable" },
    ]);
    await db.exec("RESET ROLE");
    await q("UPDATE public.households SET rsvp_state='open' WHERE id=$1", [id]);
    await checkExtensions(db);
    await checkGuestExceptions(db);
    await db.exec(
      "UPDATE public.admins SET access_permissions=jsonb_set(jsonb_set(app_private.permission_preset('full'),'{preset}','\"custom\"'),'{sections,invites}','\"view\"'); SET ROLE authenticated",
    );
    await assert.rejects(
      () =>
        save("SELECT public.admin_save_household($1,$2)", [
          id,
          {
            ...initial,
            session_assignments_expected: current,
            session_assignments: [
              { session_id: sid, guest_id: null, is_invited: false },
            ],
          },
        ]),
      /permission|access/i,
    );
    assert.equal(
      (await value("SELECT public.admin_load_data() v")).households.find(
        (h) => h.id === id,
      ).household_name,
      "Details still editable",
    );
    await db.exec("RESET ROLE; SET ROLE anon");
    await assert.rejects(
      () => q("SELECT public.admin_save_household($1,$2)", [id, initial]),
      /permission denied/,
    );
    console.log(
      "PASS guest invitation exceptions, locked and partial replies, private history, preserved food and stays, invitation extensions, defaults, stale-snapshot rollback and permission gates.",
    );
  } finally {
    await db.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
