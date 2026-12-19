// Disposable baseline only. Exercise the RPCs in the same roles as the application.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createDatabase, signIn } = require("./helpers/alpha-database.cjs");

(async () => {
  const db = await createDatabase({ install: false });
  const q = (sql, ...args) => db.query(sql, args);
  const value = async (sql, ...args) => (await q(sql, ...args)).rows[0].v;
  const household = (household_name, extra = {}) => value("SELECT public.admin_save_household(null,$1) v",
    { household_name, planning_group_id: "general", language: "en", ...extra });
  const guest = (id, first_name) => value("SELECT public.admin_create_guest($1,$2) v", id, { first_name, last_name: "Example" });
  const archive = id => q("SELECT public.admin_set_archived('households',$1,true)", id);
  const preview = id => value("SELECT public.admin_preview_household_delete($1) v", id);
  const remove = (id, state) => q("SELECT public.admin_delete_household_with_guests($1,$2)", id, state);
  const simple = (type, id) => q("SELECT public.admin_delete_archived_record($1,$2)", type, id);
  const deleted = () => value("SELECT public.admin_deleted_households() v");
  const blocked = /must stay archived/;
  const stale = /record changed/;
  try {
    const baseline = fs.readdirSync("supabase/migrations").find(name => name.endsWith("_baseline.sql"));
    await db.exec(fs.readFileSync("supabase/migrations/" + baseline, "utf8"));
    await signIn(db);
    assert.deepEqual(await deleted(), []);
    const id = await household("Synthetic", { last_name: "Family", notes: "private household note" });
    const first = await guest(id, "Ada"), second = await guest(id, "Kim");
    const other = await household("Other"), outsider = await guest(other, "External");
    const sid = await value("SELECT public.admin_save_session(null,$1) v", { name: "Reception", session_key: "reception" });
    const unreviewed = await preview(id);
    assert.equal(unreviewed.archived, false);
    await assert.rejects(() => remove(id, null), stale);

    // Includes an archived guest, own and outside contact choices and food access without a response.
    await db.exec("RESET ROLE");
    await q("INSERT INTO public.household_session_defaults VALUES($1,$2,true)", id, sid);
    await q("INSERT INTO public.guest_session_overrides VALUES($1,$2,false)", second, sid);
    await q("INSERT INTO public.session_food_answers(session_id,household_id,enabled) VALUES($1,$2,false)", sid, id);
    await q(`INSERT INTO public.household_contacts(household_id,guest_id,contact_type,contact_value)
             VALUES($1,$2,'email','guest@example.invalid'),($1,$3,'email','other@example.invalid')`, id, first, outsider);
    await db.exec("UPDATE public.event_settings SET is_published=true; SET ROLE authenticated");
    const code = await value("SELECT invite_code v FROM public.households WHERE id=$1", id);
    assert.ok(code);
    await assert.rejects(() => simple("households", id), /Choose a record/);
    await assert.rejects(() => remove(id, unreviewed.state), stale);
    await q("SELECT public.admin_set_archived('guests',$1,true)", second);
    const active = await preview(id);
    await archive(id);
    await assert.rejects(() => remove(id, active.state), stale);
    await assert.rejects(() => simple("households", id), /guests and child households first/);
    const plan = await preview(id);
    assert.ok(plan.state);
    assert.deepEqual(plan, {
      household_id: id, household_name: "Synthetic", last_name: "Family", archived: true, guests: 2, contacts: 2, assignments: 3,
      codes: 1, can_delete: true, blockers: {}, state: plan.state,
    });
    await assert.rejects(() => remove(id, null), stale);
    await assert.rejects(() => remove(other, plan.state), stale);
    for (const role of ["anon", "service_role"]) {
      await db.exec("RESET ROLE; SET ROLE " + role);
      await assert.rejects(() => preview(id), /permission denied/);
      await assert.rejects(() => remove(id, plan.state), /permission denied/);
      await assert.rejects(() => deleted(), /permission denied/);
    }
    await db.exec(`RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('view');
      SET ROLE authenticated`);
    await assert.rejects(() => preview(id), /not allowed/);
    await assert.rejects(() => remove(id, plan.state), /not allowed/);
    await assert.rejects(() => deleted(), /not allowed/);

    // Editing one field invalidates the review even when all counts stay the same.
    await db.exec("RESET ROLE");
    await q("UPDATE public.household_contacts SET contact_value='updated@example.invalid' WHERE guest_id=$1", first);
    await db.exec(`UPDATE public.admins SET access_permissions=jsonb_set(app_private.permission_preset('custom'),
      '{sections,households}','"edit"'); SET ROLE authenticated`);
    await assert.rejects(() => deleted(), /not allowed/);
    await assert.rejects(() => remove(id, plan.state), stale);
    const next = await preview(id);
    assert.notEqual(next.state, plan.state);

    // An unforeseen restriction at the final delete must roll back all earlier removals and logs.
    await db.exec("RESET ROLE; CREATE TABLE app_private.test_guard(h uuid REFERENCES public.households(id))");
    await q("INSERT INTO app_private.test_guard VALUES($1)", id);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(() => remove(id, next.state), blocked);
    assert.deepEqual(await preview(id), next);
    await db.exec("RESET ROLE; DELETE FROM app_private.test_guard; SET ROLE authenticated");
    await remove(id, next.state);
    await assert.rejects(() => remove(id, next.state), /Choose a record/);
    await db.exec("RESET ROLE");
    for (const table of ["guests", "household_contacts", "session_food_answers", "household_session_defaults"]) {
      assert.equal(await value("SELECT count(*)::int v FROM public." + table + " WHERE household_id=$1", id), 0);
    }
    assert.equal(await value("SELECT count(*)::int v FROM public.guest_session_overrides WHERE guest_id=$1", second), 0);
    assert.equal(await value("SELECT household_id v FROM public.guests WHERE id=$1", outsider), other);
    assert.equal(await value("SELECT household_id v FROM app_private.invitation_code_registry WHERE code=$1", code), id);
    assert.equal(await value("SELECT count(*)::int v FROM public.management_audit WHERE household_id=$1 AND action='delete'", id), 3);
    await db.exec("UPDATE public.admins SET access_permissions=app_private.permission_preset('full'); SET ROLE authenticated");
    const [history] = await deleted();
    assert.ok(Number.isFinite(Date.parse(history.deleted_at)));
    assert.deepEqual({ ...history, guests: history.guests.sort() }, {
      id, household_name: "Synthetic", last_name: "Family", actor: "Synthetic", guests: ["Ada Example", "Kim Example"],
      deleted_at: history.deleted_at, codes: 1,
    });

    // A new external dependency invalidates an existing plan, including a reference from an archived child.
    const parent = await household("Parent"), child = await household("Child", { parent_id: parent });
    const linked = await guest(parent, "Linked");
    const parentPlan = await preview(parent);
    assert.deepEqual(parentPlan.blockers, { child_households: 1 });
    await assert.rejects(() => remove(parent, parentPlan.state), blocked);
    assert.deepEqual(await preview(parent), parentPlan);
    await archive(child);
    await archive(parent);
    assert.deepEqual((await preview(parent)).blockers, { child_households: 1 });
    await remove(child, (await preview(child)).state);
    const clean = await preview(parent);
    assert.equal(clean.can_delete, true);
    await db.exec("RESET ROLE");
    await q(`INSERT INTO public.household_contacts(household_id,guest_id,contact_type,contact_value)
             VALUES($1,$2,'email','external@example.invalid')`, other, linked);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(() => remove(parent, clean.state), stale);
    const external = await preview(parent);
    assert.deepEqual(external.blockers, { external_contacts: 1 });
    await assert.rejects(() => remove(parent, external.state), blocked);

    // Protected history stays in place, including deleted-draft metadata and private photos without SQL FKs.
    const protectedId = await household("History");
    const person = await guest(protectedId, "Pat");
    await archive(protectedId);
    await db.exec("RESET ROLE");
    await q("INSERT INTO public.guest_session_responses(guest_id,session_id,rsvp_status) VALUES($1,$2,'attending')", person, sid);
    await q("INSERT INTO public.session_food_answers(session_id,household_id,interest) VALUES($1,$2,false)", sid, protectedId);
    await q("INSERT INTO public.invitation_access_audit(household_id) VALUES($1)", protectedId);
    await q(`INSERT INTO public.invitation_send_queue(household_id,channel,message_body,status,draft_deleted_at)
             VALUES($1,'email','','cancelled',now())`, protectedId);
    await db.exec("SET ROLE authenticated");
    const protectedPlan = await preview(protectedId);
    assert.deepEqual(protectedPlan.blockers, { rsvp_history: 1, food: 1, invitations: 1, visits: 1 });
    assert.equal(protectedPlan.can_delete, false);
    await assert.rejects(() => remove(protectedId, protectedPlan.state), blocked);
    const photoOwner = await household("Photo owner");
    await archive(photoOwner);
    await db.exec("RESET ROLE");
    const photo = await value(`INSERT INTO app_private.rsvp_photos(id,household_id,mode,name,mime_type,byte_size,file_path)
      VALUES(gen_random_uuid(),$1,'supabase','example.jpg','image/jpeg',20,'example.jpg') RETURNING id v`, photoOwner);
    await q("INSERT INTO app_private.rsvp_photo_comments(photo_id,household_id,body) VALUES($1,$2,'Caption')", photo, photoOwner);
    await db.exec("SET ROLE authenticated");
    const photos = await preview(photoOwner);
    assert.deepEqual(photos.blockers, { photos: 1, comments: 1 });
    await assert.rejects(() => remove(photoOwner, photos.state), blocked);
    await assert.rejects(() => simple("households", photoOwner), blocked);

    // Deletion from the active editor retires the link only on a successful commit.
    const current = await household("Active");
    const member = await guest(current, "Current");
    await db.exec("RESET ROLE");
    await q("UPDATE public.households SET primary_guest_id=$1 WHERE id=$2", member, current);
    await db.exec("SET ROLE authenticated");
    const link = await value("SELECT invite_code v FROM public.households WHERE id=$1", current);
    assert.ok(link);
    const review = await preview(current);
    assert.ok(review.can_delete && !review.archived && review.guests === 1 && review.codes === 1);
    assert.equal(await value("SELECT invite_code v FROM public.households WHERE id=$1", current), link);
    await db.exec("RESET ROLE");
    await q("INSERT INTO app_private.test_guard VALUES ($1)", current);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(() => remove(current, review.state), blocked);
    assert.deepEqual(await preview(current), review);
    assert.equal(await value("SELECT invite_code v FROM public.households WHERE id=$1", current), link);
    await db.exec("RESET ROLE; DELETE FROM app_private.test_guard; SET ROLE authenticated");
    await remove(current, review.state);
    assert.deepEqual((await deleted())[0].guests, ["Current Example"]);
    await db.exec("RESET ROLE");
    assert.equal(await value("SELECT household_id v FROM app_private.invitation_code_registry WHERE code=$1", link), current);
    assert.equal(await value("SELECT count(*)::int v FROM public.guests WHERE household_id=$1", current), 0);

    // The same guarded editor also works before publication.
    await db.exec("RESET ROLE; UPDATE public.event_settings SET is_published=false; SET ROLE authenticated");
    const old = await household("Older");
    const former = await guest(old, "Former");
    await simple("guests", former);
    await simple("households", old);
    assert.deepEqual((await deleted())[0].guests, ["Former Example"]);
    const last = await household("Last");
    await guest(last, "Last");
    await remove(last, (await preview(last)).state);
    assert.deepEqual((await deleted()).map(row => row.id), [last, old, current, child, id]);
    console.log("PASS active and archived household preview, atomic deletion, blocked history, stale review, permissions and deleted list");
  } finally {
    await db.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
