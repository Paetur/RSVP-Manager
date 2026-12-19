// Only a synthetic event in disposable PostgreSQL instances.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createDatabase, signIn, withRecordRevision } = require("./helpers/alpha-database.cjs");

(async () => {
  const db = await createDatabase();
  const value = async (sql, ...args) => (await db.query(sql, args)).rows[0].v;
  const load = () => value("SELECT public.admin_load_data(true) v");
  const overview = () => value("SELECT public.admin_guest_overview() v");
  const invitation = code => value("SELECT public.get_invitation_v2($1) v", code);
  const answer = (code, venue, fields) => value("SELECT public.save_accommodation($1,$2,$3) v", code, venue, fields);
  const progress = (row, status) => value("SELECT public.admin_set_accommodation_status($1,$2,$3,$4) v",
    row.household_id, row.venue_id, status, row.revision);
  const setAccess = (...changes) => value("SELECT public.admin_save_accommodation_access($1) v", changes);
  const change = (venue_id, enabled = true) => ({ venue_id, expected: !enabled, enabled });
  const update = (h, ...venues) => ({ household_id: h.id, venues });
  const access = async h => (await load()).households.find(row => row.id === h.id).accommodation_venues;
  const inaccessible = /Accommodation is not available/;
  const stale = /This record changed/;
  const denied = /permission denied/;
  const yes = { interest: "yes", people: 2, arrival: "2032-02-29", departure: "2032-03-03",
    notes: "Private stay note", expected_revision: null };
  try {
    await signIn(db);
    const identity = await value("SELECT current_setting('request.jwt.claim.sub') v");
    async function role(name) {
      await db.exec("RESET ROLE");
      await value("SELECT set_config('request.jwt.claim.sub',$1,false) v", name === "authenticated" ? identity : "");
      await db.exec("SET ROLE " + name);
    }
    const initial = (await load()).settings;
    assert.equal(initial.accommodation_enabled, false);
    assert.equal(initial.accommodation_required, false);
    assert.equal(initial.photos_enabled, true);
    const expected = enabled => ({
      food_enabled: initial.food_enabled, other_enabled: initial.other_enabled,
      food_stage: initial.food_stage, food_introduction: initial.food_introduction, accommodation_enabled: enabled,
    });
    const toggle = enabled => value("SELECT public.admin_save_features($1,$2,$3,$4,$5,$6) v",
      initial.food_enabled, initial.other_enabled, initial.food_stage, initial.food_introduction, expected(!enabled), enabled);
    await toggle(true);
    await assert.rejects(() => toggle(true), /Feature settings changed/);
    // Feature switches save together, and older food-only edits preserve both.
    const photos = on => value("SELECT public.admin_save_features($1,$2,$3,$4,$5,$6,$7) v",
      initial.food_enabled, initial.other_enabled, initial.food_stage, initial.food_introduction,
      { ...expected(true), photos_enabled: !on }, true, on);
    await photos(false);
    await assert.rejects(() => photos(false), /Feature settings changed/);
    const { accommodation_enabled, ...legacy } = expected(true);
    await value("SELECT public.admin_save_features($1,$2,$3,$4,$5) v",
      initial.food_enabled, initial.other_enabled, initial.food_stage, initial.food_introduction, legacy);
    assert.equal((await load()).settings.photos_enabled, false);
    assert.equal((await load()).settings.accommodation_enabled, accommodation_enabled);
    const requireStay = required => value("SELECT public.admin_save_features($1,$2,$3,$4,$5,true,false,$6) v",
      initial.food_enabled, initial.other_enabled, initial.food_stage, initial.food_introduction,
      { ...expected(true), photos_enabled:false, accommodation_required: !required }, required);
    await requireStay(true);
    await assert.rejects(() => requireStay(true), /Feature settings changed/);
    assert.equal((await load()).settings.accommodation_required, true);
    const venue = (name, enabled) => value("SELECT public.admin_save_venue(null,$1) v",
      { name, timezone: "UTC", accommodation_enabled: enabled });
    const north = await venue("North", true), south = await venue("South", true), park = await venue("Park", false);
    const old = await withRecordRevision(db, "locations", north, { name: "North", timezone: "UTC", address: "North Road" });
    await value("SELECT public.admin_save_venue($1,$2) v", north, old);
    assert.ok((await load()).locations.find(l => l.id === north).accommodation_enabled, "an omitted property preserves the setting");
    await assert.rejects(() => value("SELECT public.admin_save_venue($1,$2) v", north,
      { ...old, accommodation_enabled: false }), stale);
    const session = (location_id, name, requires_rsvp = true) => value("SELECT public.admin_save_session(null,$1) v",
      { location_id, name, session_key: name, requires_rsvp });
    const dinner = await session(north, "dinner"), brunch = await session(north, "brunch");
    const ceremony = await session(south, "ceremony"), picnic = await session(park, "picnic", false);
    const welcome = await session(south, "welcome", false);
    const initialHousehold = {
      household_name: "New", planning_group_id: "general", language: "en",
      session_assignments: [{ session_id: dinner, is_invited: true }],
      session_assignments_expected: { defaults: [], overrides: [] },
      accommodation_access: [change(north)],
    };
    await assert.rejects(() => value("SELECT public.admin_save_household(NULL,$1) v",
      { ...initialHousehold, accommodation_access: [change(south)] }), inaccessible);
    assert.equal((await load()).households.length, 0, "an invalid grant rolls back the new household and its invitation");
    const added = { id: await value("SELECT public.admin_save_household(NULL,$1) v", initialHousehold) };
    assert.deepEqual(await access(added), [north], "new households can use their invited default before a guest exists");
    await assert.rejects(() => setAccess(update(added, change(north,false))), inaccessible);
    await db.exec("RESET ROLE");
    async function family(name, sessions) {
      const id = await value("INSERT INTO public.households(household_name,planning_group_id,food) VALUES($1,'general',true) RETURNING id v", name);
      const member = await value("INSERT INTO public.guests(household_id,first_name) VALUES($1,'Pat') RETURNING id v", id);
      for (const s of sessions) await db.query("INSERT INTO public.household_session_defaults VALUES($1,$2,true)", [id, s]);
      return { id, member };
    }
    const first = await family("First", [dinner, brunch, ceremony, picnic, welcome]);
    const second = await family("Second", [welcome, picnic]);
    const third = await family("Third", [dinner, welcome]);
    await db.query("INSERT INTO public.guest_session_overrides VALUES($1,$2,false)", [first.member, welcome]);
    await db.query("INSERT INTO public.guest_session_overrides VALUES($1,$2,false)", [third.member, dinner]);
    await db.exec("UPDATE public.event_settings SET is_published=true WHERE id=1");
    for (const h of [first, second, third])
      h.code = await value("SELECT invite_code v FROM public.households WHERE id=$1", h.id);

    for (const name of ["anon", "authenticated", "service_role"]) {
      await role(name);
      await assert.rejects(() => db.query("SELECT * FROM public.accommodation_requests"), denied);
      if (name !== "service_role") await assert.rejects(() =>
        value("SELECT public.submit_guest_review($1,$2) v", first.code, [{...yes, venue_id:north}]), denied);
      if (name !== "service_role") await assert.rejects(() => answer(first.code, north, yes), denied);
      if (name !== "authenticated") await assert.rejects(() => progress({ household_id:first.id, venue_id:north, revision:null }, "arranged"), denied);
      if (name !== "authenticated") await assert.rejects(() => setAccess(update(first, change(north))), denied);
    }
    assert.equal(await value("SELECT public.guest_gateway_allow_request($1,$2,'save_accommodation') v",
      "b".repeat(64), first.code), true);
    assert.equal((await invitation(first.code)).eventData.event.photos_enabled, false);
    assert.equal((await invitation(first.code)).eventData.event.accommodation_required, true);
    assert.deepEqual((await invitation(first.code)).accommodation, [], "no implicit grants at participating venues");
    await assert.rejects(() => answer(first.code, north, yes), inaccessible);
    await role("authenticated");
    for (const invalid of [update(first), update(first, change(north), change(north)),
      update(first,{...change(north),enabled:"yes"}), update(first,{venue_id:north,enabled:true}),
      update(first,{...change(north),unknown:1}), update(first,change("bad")), update({id:randomUUID()},change(north))])
      await assert.rejects(() => setAccess(invalid), /Invalid accommodation/);
    await assert.rejects(() => setAccess(update(first,change(north)),update(first,change(south))), /Invalid accommodation/);
    await assert.rejects(() => setAccess(update(first,change(park))), inaccessible, "venue switched off");
    await assert.rejects(() => setAccess(update(second,change(north))), inaccessible, "no invitation");
    await assert.rejects(() => setAccess(update(third,change(north))), inaccessible, "the only guest was excluded");
    await value("SELECT public.admin_save_session_assignments($1,$2) v", third.id,
      [{ session_id: dinner, guest_id: third.member, is_invited: null }]);
    await assert.rejects(() => setAccess(update(first,change(north)), update(second,change(south,false))), stale);
    assert.deepEqual(await access(first), [], "a conflict rejects the entire bulk save");
    const edit = async (name, choices) => value("SELECT public.admin_save_household_with_food($1,$2,NULL,NULL) v", first.id,
      await withRecordRevision(db, "households", first.id, { household_name:name, planning_group_id:"general",
        language:"en", accommodation_access: choices }));
    await edit("First",[change(north)]);
    await assert.rejects(() => edit("Conflicting edit",[change(north)]), stale);
    assert.equal((await load()).households.find(h => h.id === first.id).household_name, "First");
    const marker = await value("SELECT public.admin_change_marker() v");
    await setAccess(update(first,change(south)),update(second,change(south)),update(third,change(north),change(south)));
    assert.notEqual(await value("SELECT public.admin_change_marker() v"), marker);
    assert.deepEqual((await access(first)).sort(), [north,south].sort(), "only the touched venues change");
    assert.deepEqual((await overview()).households.find(h => h.id === second.id).accommodation_venues, [south]);
    const preview = await value("SELECT public.admin_guest_preview($1,false) v", first.id);
    await role("service_role");
    const pending = (await invitation(first.code)).accommodation;
    assert.deepEqual(pending.map(a => a.venue_id).sort(), [north,south].sort(), "show venues before RSVP");
    assert.deepEqual(preview.invitation.accommodation, pending);
    assert.deepEqual((await invitation(second.code)).accommodation.map(a => a.venue_id), [south], "an invitation without RSVP can ask");
    const prior = await answer(first.code, south, { interest:"maybe" });
    assert.ok(prior.revision, "answering before RSVP is allowed");
    const attendance = (h, session_id, status) => ({ guest_id: h.member, session_id, status });
    const answers = [attendance(first, dinner, "attending"), attendance(first, brunch, "attending"),
      attendance(first, ceremony, "declined")];
    const key = randomUUID();
    const submit = () => value("SELECT public.submit_household_response($1,$2,$3,NULL,true) v", first.code, key, answers);
    const review = (drafts, id = key) => value("SELECT public.submit_guest_review($1,$2,$3,$4,NULL,true) v",
      first.code, drafts, id, answers);
    const request = { ...yes, venue_id: north };
    const required = /An accommodation answer is required/;
    await assert.rejects(submit, required);
    await assert.rejects(() => value("SELECT public.submit_household_rsvp($1,$2,$3) v", first.code, key, answers), required);
    await assert.rejects(() => review([{venue_id:south,interest:"no",expected_revision:prior.revision}]), required);
    assert.deepEqual((await invitation(first.code)).accommodation.find(a => a.venue_id===south), prior);
    await db.exec("BEGIN");
    try {
      const reply = await review([{venue_id:north,interest:"no",expected_revision:null}]);
      assert.equal(reply.food.interest, true);
      assert.equal(reply.accommodation[0].interest, "no");
      assert.equal((await review([{venue_id:north,interest:"no",expected_revision:null}])).rsvp.already_processed, true);
    } finally { await db.exec("ROLLBACK"); }
    await db.exec("BEGIN");
    try {
      await db.exec("RESET ROLE");
      await db.query("UPDATE public.event_sessions SET rsvp_deadline_mode='none' WHERE id=$1", [ceremony]);
      await role("service_role");
      const reply = await value("SELECT public.submit_household_rsvp($1,$2,$3) v", first.code, key,
        [attendance(first, ceremony, "attending")]);
      assert.equal(reply.is_partial, true, "a previous answer counts and deferred venues can wait");
    } finally { await db.exec("ROLLBACK"); }
    await db.exec("BEGIN");
    try {
      await role("authenticated");
      await setAccess(update(first, change(north,false)));
      await role("service_role");
      const reply = await submit();
      assert.deepEqual(reply.accommodation, [], "a venue without household access cannot block RSVP");
    } finally { await db.exec("ROLLBACK"); }
    await db.exec("BEGIN");
    try {
      const decline = answers.map(item => ({...item, status:"declined"}));
      const result = await value("SELECT public.submit_household_rsvp($1,$2,$3) v", first.code, key, decline);
      assert.equal(result.accommodation.length, 0);
    } finally { await db.exec("ROLLBACK"); }
    await assert.rejects(() => review([request, { ...request, venue_id: south, expected_revision:prior.revision }]), inaccessible);
    await assert.rejects(() => review([{ ...request, expected_revision: randomUUID() }]), stale);
    await assert.rejects(() => review([request, request]), /Invalid accommodation/);
    assert.equal((await invitation(first.code)).accommodation.find(a => a.venue_id === north).revision, null);
    assert.equal((await invitation(first.code)).household.rsvp_state, "open", "venue failure rolls back RSVP");
    await assert.rejects(() => review([{venue_id: north}]), /Invalid accommodation/);
    await db.exec("BEGIN");
    try {
      const withoutFood = () => value("SELECT public.submit_guest_review($1,$2,$3,$4) v",
        first.code, [request], key, answers);
      const reply = await withoutFood();
      assert.ok(reply.rsvp.submission_id);
      assert.equal(reply.food, undefined);
      assert.equal(reply.accommodation[0].notes, yes.notes);
      assert.equal((await withoutFood()).rsvp.submission_id, reply.rsvp.submission_id);
    } finally { await db.exec("ROLLBACK"); }
    await role("authenticated");
    await requireStay(false);
    await role("service_role");
    const result = await submit();
    assert.equal(result.accommodation.length, 1, "two local sessions produce one form");
    assert.equal(result.accommodation[0].venue_id, north);
    assert.equal(result.accommodation[0].revision, null);
    assert.deepEqual((await submit()).accommodation, result.accommodation);
    assert.deepEqual((await invitation(first.code)).accommodation, result.accommodation);
    const other = await value("SELECT public.submit_household_rsvp($1,$2,$3) v", third.code, randomUUID(),
      [attendance(third, dinner, "attending")]);
    assert.deepEqual(other.accommodation.map(a => a.venue_id).sort(), [north, south].sort());
    await assert.rejects(() => answer(first.code, south, yes), inaccessible);
    await assert.rejects(() => answer(second.code, north, yes), inaccessible);
    await assert.rejects(() => answer(second.code, park, yes), inaccessible);
    await role("authenticated");
    await assert.rejects(() => setAccess(update(first,change(south,false))), inaccessible, "declined ceremony and excluded welcome");
    assert.equal((await load()).accommodation.find(r => r.venue_id===south).eligible, false, "declining keeps the answer as inactive");
    await role("service_role");
    for (const invalid of [{ people: 0 }, { people: 101 }, { people: "3" }, { people: 1.5 }, { people: null },
      { notes: "x".repeat(1001) }, { notes: {} }, { arrival: "2031-02-29" }, { departure: yes.arrival },
      { departure: "2032-02-28" }, { departure: "tomorrow" }, { interest: "no" }, { status: "arranged" }])
      await assert.rejects(() => answer(first.code, north, { ...yes, ...invalid }), /Invalid accommodation/);
    const saveOnly = () => value("SELECT public.submit_guest_review($1,$2) v", first.code, [request]);
    const saved = (await saveOnly()).accommodation[0];
    assert.deepEqual((await saveOnly()).accommodation, [saved], "lost reply can be retried");
    await assert.rejects(() => review([{...request, expected_revision:saved.revision,people:4}]), stale);
    assert.ok(saved.revision);
    assert.equal(saved.notes, yes.notes);
    assert.equal(saved.status, undefined);
    assert.deepEqual((await invitation(first.code)).accommodation, [saved]);
    assert.doesNotMatch(JSON.stringify(await invitation(third.code)), /Private stay note/);
    await assert.rejects(() => answer(first.code, north, yes), stale);
    const maybe = await answer(second.code, south, { interest:"maybe" });
    const separate = await answer(third.code, south, { ...yes, people: 1, notes: null, arrival: null, departure: null });
    assert.equal(separate.people, 1);
    assert.ok((await invitation(third.code)).accommodation.find(a => a.venue_id === north).revision === null);

    await role("authenticated");
    const firstRequest = r => r.household_id === first.id && r.venue_id === north;
    const row = (await load()).accommodation.find(firstRequest);
    assert.equal(row.venue_name, "North");
    assert.equal(row.status, "requested");
    assert.equal(row.eligible, true);
    assert.equal(row.revision, saved.revision);
    assert.deepEqual((await value("SELECT public.admin_guest_preview($1,false) v", first.id)).invitation.accommodation, [saved]);
    const sample = await value("SELECT public.admin_guest_preview(NULL,true) v");
    assert.equal(sample.eventData.event.accommodation_enabled, true);
    assert.equal(sample.eventData.event.photos_enabled, false);
    assert.equal(sample.eventData.locations.find(l => l.id === park).accommodation_enabled, false);
    assert.deepEqual(sample.invitation.accommodation.map(a => a.venue_id).sort(), [north,south].sort());
    assert.ok(sample.invitation.accommodation.every(a => a.interest===null && a.revision===null));
    assert.doesNotMatch(JSON.stringify(sample), /Private stay note/);
    const counts = await overview();
    assert.equal(counts.accommodation.length, 4);
    assert.doesNotMatch(JSON.stringify(counts), /Private stay note|arrival|departure/);
    const before = await value("SELECT public.admin_change_marker() v");
    const contacted = await progress(row, "contacted");
    assert.equal(contacted.status, "contacted");
    assert.notEqual(await value("SELECT public.admin_change_marker() v"), before);
    await assert.rejects(() => progress(row, "arranged"), stale);
    const arranged = await progress(contacted, "arranged");
    await setAccess(update(first,change(north,false)));
    assert.equal((await load()).accommodation.find(firstRequest).eligible, false);
    await role("service_role");
    assert.deepEqual((await invitation(first.code)).accommodation, []);
    await assert.rejects(() => answer(first.code, north, { ...yes, expected_revision:arranged.revision }), inaccessible);
    await role("authenticated");
    await setAccess(update(first,change(north)));
    assert.equal((await load()).accommodation.find(firstRequest).status,"arranged", "re-enabling keeps prior answers and follow-up");
    await role("service_role");
    await assert.rejects(() => answer(first.code, north, { ...yes, expected_revision: saved.revision }), stale);
    const current = (await invitation(first.code)).accommodation[0];
    assert.equal(current.revision, arranged.revision);
    assert.equal(current.status, undefined);
    assert.deepEqual(await answer(first.code, north, { ...yes, expected_revision: current.revision }), current);
    const changed = await answer(first.code, north, { ...yes, people: 3, expected_revision: current.revision });
    assert.notEqual(changed.revision, current.revision);
    const no = await answer(second.code, south, { interest: "no", expected_revision: maybe.revision });
    assert.equal(no.people, null);

    await role("authenticated");
    assert.equal((await load()).accommodation.find(firstRequest).status, "requested");
    await assert.rejects(() => progress(row, "bad"), /Invalid accommodation/);
    await toggle(false);
    await assert.rejects(() => setAccess(update(first,change(north,false))), inaccessible);
    assert.ok((await load()).accommodation.every(r => !r.eligible));
    await role("service_role");
    assert.deepEqual((await invitation(first.code)).accommodation, []);
    await assert.rejects(() => answer(first.code, north, yes), inaccessible);
    await role("authenticated");
    await toggle(true);
    const unneeded = (await load()).accommodation.find(r => r.household_id === second.id);
    await assert.rejects(() => progress(unneeded, "contacted"), inaccessible);
    await value("SELECT public.admin_set_archived('households',$1,true) v", second.id);
    await assert.rejects(() => setAccess(update(second,change(south,false))), /Invalid accommodation/);
    const plan = await value("SELECT public.admin_preview_household_delete($1) v", second.id);
    assert.equal(plan.blockers.accommodation, 1);
    assert.equal(plan.can_delete, false);
    await assert.rejects(() => value("SELECT public.admin_delete_household_with_guests($1,$2) v", second.id, plan.state), /must stay archived/);

    await requireStay(true);
    const backup = await value("SELECT public.admin_export_backup() v");
    const partial = await value("SELECT public.admin_export_backup('template', ARRAY['households','venues']) v");
    const householdsOnly = await value("SELECT public.admin_export_backup('template', ARRAY['households']) v");
    assert.equal(backup.payload.tables["public.accommodation_requests"].length, 4);
    assert.deepEqual(partial.payload.tables["public.accommodation_requests"], []);
    assert.ok(partial.payload.tables["public.households"].every(h => h.accommodation_venues.length));
    assert.ok(householdsOnly.payload.tables["public.households"].every(h => h.accommodation_venues.length===0));
    assert.doesNotMatch(JSON.stringify(partial), /Private stay note/);
    const restored = await createDatabase();
    try {
      await signIn(restored);
      await restored.query("SELECT public.admin_restore_backup($1,'RESTORE My event')", [backup]);
      const data = (await restored.query("SELECT public.admin_load_data(true) v")).rows[0].v;
      assert.equal(data.settings.accommodation_enabled, true);
      assert.equal(data.settings.accommodation_required, true);
      assert.equal(data.settings.photos_enabled, false);
      assert.equal(data.accommodation.length, 4);
      assert.equal(data.accommodation.find(firstRequest).notes, yes.notes);
      assert.deepEqual(data.households.find(h => h.id === third.id).accommodation_venues.sort(), [north,south].sort());
      await restored.exec("RESET ROLE");
      for (const venues of [[randomUUID()], [north,north], [null]]) {
        const payload = structuredClone(backup.payload);
        payload.tables["public.households"][0].accommodation_venues = venues;
        await assert.rejects(() => restored.query("SELECT app_private.validate_backup(app_private.seal_backup($1))", [payload]),
          /Invalid accommodation/, "the backup must reference every selected venue exactly once per household");
      }
    } finally { await restored.close(); }

    await photos(true);
    assert.equal((await load()).settings.photos_enabled, true);
    await photos(false);
    for (const permissions of [{ households: "edit" }, { invites: "edit" }, { invites: "view", households: "view" },
      { households:"edit", invites:"edit" },
      { households:"edit", invites:"view", venues:"view" }]) {
      await db.exec("RESET ROLE");
      await db.query("UPDATE public.admins SET access_permissions=jsonb_set(app_private.permission_preset('custom'),'{sections}',app_private.permission_preset('custom')->'sections'||$1)", [permissions]);
      await role("authenticated");
      const n = permissions.households && permissions.invites ? 4 : 0;
      assert.equal((await load()).accommodation.length, n);
      assert.equal((await load()).settings.photos_enabled, false);
      assert.equal((await overview()).accommodation.length, n);
      assert.equal("accommodation_venues" in (await load()).households[0], !!n);
      await assert.rejects(() => setAccess(update(first,change(north,false))), /not allowed/);
      if (permissions.invites !== "edit" || permissions.households !== "edit")
        await assert.rejects(() => progress(row, "contacted"), /not allowed/);
    }
    await db.exec("RESET ROLE; UPDATE public.event_settings SET is_published=false");
    await role("service_role");
    await assert.rejects(() => answer(first.code, north, yes), inaccessible);
    console.log("PASS accommodation eligibility, optional RSVP, household and venue isolation, validation, revisions, permissions, archive and backup.");
  } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
