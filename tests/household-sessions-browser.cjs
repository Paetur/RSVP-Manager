const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { openRecordEditor, selectWorkTab } = require("./helpers/language-ui.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const { householdPopup, openHouseholdPopup, closeHouseholdPopup } = require("./helpers/household-popups.cjs");
const { server, mock, extra } = createFoodHarness("household-sessions", {
  root: process.env.RSVP_TEST_SITE_ROOT,
});
const seed = `
window.__sessionHousehold=fixtures.households.find(h=>!h.archived_at&&fixtures.guests.some(g=>g.household_id===h.id&&!g.archived_at)).id;
const sessionHousehold=fixtures.households.find(h=>h.id===window.__sessionHousehold);
sessionHousehold.rsvp_state='open';
sessionHousehold.food_interest=false;
sessionHousehold.food=true;
fixtures.event_settings[0].food_enabled=true;
fixtures.rsvp_submissions=fixtures.rsvp_submissions.filter(s=>s.household_id!==window.__sessionHousehold);
const sessionHouseholdRpc=client.rpc;client.rpc=async(name,args)=>{
 if(name==='admin_session_invitation_locks')return {data:window.__invitationLocks || []};
 if(name==='admin_edit_session_households'){
  window.__bulkInvitationSave=args;
  return {data:null};
 }
 if(name==='admin_save_guest_details'&&window.__failGuestEdit){window.__failGuestEdit=false;return {error:{message:'Synthetic guest save failure'}};}
 if((name==='admin_save_household'||name==='admin_save_household_with_food')&&args.p_values.session_assignments){
  if(window.__failSessionHousehold){window.__failSessionHousehold=false;return {error:{message:'Synthetic combined save failure'}};}
  window.__sessionHouseholdSave=args;
  for(const a of args.p_values.session_assignments){if(a.guest_id){fixtures.guest_session_overrides=fixtures.guest_session_overrides.filter(x=>x.guest_id!==a.guest_id||x.session_id!==a.session_id);if(a.is_invited!==null)fixtures.guest_session_overrides.push(a);}else{fixtures.household_session_defaults=fixtures.household_session_defaults.filter(x=>x.household_id!==args.p_id||x.session_id!==a.session_id);fixtures.household_session_defaults.push({household_id:args.p_id,session_id:a.session_id,is_invited:a.is_invited});}}
 }
 const result=await sessionHouseholdRpc(name,args);
 if(name==='admin_load_data'&&window.__invitationLocks)result.data.sessionInvitationLocks=window.__invitationLocks;
 if(name==='admin_load_data'&&window.__foodAnswers)result.data.sessionFood=structuredClone(window.__foodAnswers);
 if(name==='admin_save_household_with_food'&&!result.error&&window.__foodAnswers){
  window.__savedAccess=args;
  for(const {session_id,enabled} of args.p_values.session_food_access||[]){
   const row=window.__foodAnswers.find(a=>a.session_id===session_id&&a.household_id===args.p_id);
   if(row)row.enabled=enabled;
   else window.__foodAnswers.push({session_id,household_id:args.p_id,enabled,claims:{},interest:null,confirmed_at:null});
  }
 }
 if(name==='admin_household_rsvp_history'){
  if(window.__failHistory){window.__failHistory=false;return {error:{message:'Synthetic history failure'}};}
  const correction={event_key:'rsvp-response:2',occurred_at:'2026-12-04T10:24:00Z',action:'admin_correction',actor:'Example organizer',details:{guest:'Example Guest',session:'Dinner',before:'attending',after:'declined',reason:'Confirmed by phone.'}};
  const original={event_key:'submission:1',occurred_at:'2026-12-03T18:42:00Z',action:'submitted',actor:'Example organizer',details:{source:'admin',responses:[{guest:'Example Guest',session:'Dinner',status:'attending'}],response_count:1}};
  const added={event_key:'guest:3',occurred_at:'2026-12-03T18:41:00Z',action:'guest_added',actor:'Example organizer',
    details:{guest:'Morgan',exceptions:[{session:'Dinner',invited:false},{session:'Music',invited:true}]}};
  return {data:args.p_before_key ? {entries:[original,added],has_more:false} : {entries:[correction],has_more:true}};
 }
 if(name==='admin_edit_household_rsvp'&&args.p_changes.submit&&!result.error){
  const household=fixtures.households.find(h=>h.id===args.p_household_id);
  const submission={id:crypto.randomUUID(),household_id:household.id,submitted_at:new Date().toISOString(),source:'admin'};
  fixtures.rsvp_submissions.push(submission);
  Object.assign(household,{rsvp_state:'locked',latest_rsvp_submission_id:submission.id,rsvp_submitted_at:submission.submitted_at});
  if(args.p_changes.default_food)household.food_interest=false;
 }
 return result;
};`;

async function checkSessionFood(page) {
  const { id, dinner, brunch, prior } = await page.evaluate(() => {
    const id = crypto.randomUUID();
    fixtures.households.push({ id, household_name: "Menu family", rsvp_state: "open",
      food: true, planning_group_id: "group_a", language: "en" });
    fixtures.guests.push({ id: crypto.randomUUID(), household_id: id, first_name: "Menu" });
    const dinner = fixtures.event_sessions[0].id;
    const add = (name, food_mode, is_active = true) => {
      const session_id = crypto.randomUUID();
      fixtures.event_sessions.push({ id: session_id, name, food_mode, is_active, requires_rsvp: true });
      fixtures.household_session_defaults.push({ household_id: id, session_id, is_invited: true });
      return session_id;
    };
    const brunch = add("Brunch", "separate");
    add("Ceremony", "none");
    add("Picnic", "event", false);
    const prior = { session_id: brunch, household_id: id, enabled: false, claims: {}, interest: null, confirmed_at: null };
    window.__foodAnswers = [prior];
    return { id, dinner, brunch, prior };
  });
  const household = page.locator('[data-tree-key="household:' + id + '"]');
  const edit = household.locator(":scope > .household-expanded > .household-inline-editor > summary").getByRole("button", { name: /^Edit household:/ });
  const form = page.locator("#household-form-" + id);
  const save = page.locator('button[type=submit][form="household-form-' + id + '"]');
  const menu = name => form.getByLabel("Food access · " + name, { exact: true });
  const invite = form.getByLabel("Dinner", { exact: true });
  async function open() {
    const popup = page.locator("dialog.household-details-dialog[open]");
    await popup.waitFor({ state: "detached" });
    await refreshFixture(page);
    await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
    await selectWorkTab(page, "households");
    await page.locator("#householdRows details").evaluateAll(nodes => nodes.forEach(n => (n.open = true)));
    if (!await form.isVisible()) await edit.click();
    await form.waitFor();
  }
  await open();
  assert.equal(await form.getByLabel("Allow food", { exact: true }).count(), 0);
  assert.ok(await menu("Dinner").isDisabled(), "No guest has an invitation yet");
  assert.ok(await menu("Ceremony").isDisabled(), "This session has no food");
  assert.ok(await menu("Picnic").isDisabled(), "Inactive sessions never offer food");
  assert.equal(await menu("Brunch").isChecked(), false);
  const exception = form.getByLabel("Menu — Dinner", { exact: true });
  await form.locator(".household-session-exceptions > summary").click();
  await exception.selectOption("true");
  assert.ok(await menu("Dinner").isEnabled(), "An individual invitation enables this session");
  await menu("Dinner").uncheck();
  await menu("Brunch").check();
  await page.locator("dialog .household-form-footer [data-discard]").click();
  await edit.click();
  assert.equal(await menu("Brunch").isChecked(), false, "Cancel removes the food draft");
  assert.ok(await menu("Dinner").isDisabled());
  await invite.check();
  assert.ok(await menu("Dinner").isChecked(), "Granting an invitation uses the saved food default");
  await form.locator(".household-session-exceptions > summary").click();
  await exception.selectOption("false");
  assert.ok(await menu("Dinner").isDisabled(), "Every guest is excluded from this session");
  await exception.selectOption("inherit");
  await menu("Dinner").uncheck();
  await menu("Brunch").check();
  await invite.uncheck();
  await invite.check();
  assert.equal(await menu("Dinner").isChecked(), false, "Changing an invitation preserves the food draft");
  assert.ok(await menu("Brunch").isChecked());
  await page.evaluate(() => { window.__failSessionHousehold = true; });
  await save.click();
  await page.locator("dialog.household-details-dialog [data-state=error]").waitFor();
  assert.ok(await menu("Brunch").isChecked());
  await save.click();
  await page.waitForFunction(() => !!window.__savedAccess);
  const args = await page.evaluate(() => window.__savedAccess);
  assert.equal(args.p_food, null, "The household retains access to a menu");
  assert.equal(args.p_expected_food, true);
  assert.deepEqual(args.p_values.session_assignments, [{ session_id: dinner, guest_id: null, is_invited: true }]);
  assert.deepEqual(new Set(args.p_values.session_food_access), new Set([
    { session_id: dinner, enabled: false, expected: null },
    { session_id: brunch, enabled: true, expected: prior },
  ]));
  async function saveAccess() {
    await page.evaluate(() => { window.__savedAccess = null; });
    await save.click();
    await page.waitForFunction(() => !!window.__savedAccess);
    return page.evaluate(() => window.__savedAccess);
  }
  await open();
  await menu("Brunch").uncheck();
  const off = await saveAccess();
  assert.equal(off.p_food, false, "Clearing the last session disables access");
  assert.equal(off.p_values.session_food_access, undefined);
  await open();
  assert.ok(await menu("Dinner").isEnabled());
  assert.equal(await menu("Brunch").isChecked(), false);
  await menu("Dinner").check();
  const one = await saveAccess();
  assert.equal(one.p_food, true, "Selecting one session enables the household");
  assert.equal(one.p_expected_food, false);
  assert.deepEqual(new Set(one.p_values.session_food_access.map(c => [c.session_id, c.enabled])),
    new Set([[dinner, true], [brunch, false]]), "Previously enabled menus stay off");
  await open();
  assert.equal(await menu("Brunch").isChecked(), false);
  assert.ok(await menu("Dinner").isChecked());
  await menu("Dinner").uncheck();
  await menu("Brunch").check();
  await saveAccess();
  await page.evaluate(id => {
    fixtures.households.find(h => h.id === id).rsvp_state = "locked";
    window.__foodAnswers[0].claims = { [fixtures.food_items[0].id]: { quantity: 1 } };
    window.__savedAccess = null;
  }, id);
  await open();
  assert.ok(await invite.isDisabled());
  assert.ok(await menu("Brunch").isDisabled());
  await menu("Dinner").check();
  await save.click();
  await page.waitForFunction(() => !!window.__savedAccess);
  const accessOnly = await page.evaluate(() => window.__savedAccess.p_values);
  assert.equal(accessOnly.session_assignments, undefined, "Food access remains editable after an RSVP");
  assert.equal(accessOnly.session_food_access.length, 1);
  assert.equal(accessOnly.session_food_access[0].expected.enabled, false);
  await page.evaluate(() => { window.__accessPermissions.sections.food = "view"; });
  await open();
  assert.ok(await menu("Dinner").isDisabled(), "Editing session food requires Food edit access");
  await page.locator("dialog .household-form-footer [data-discard]").click();
  await page.evaluate(() => { window.__accessPermissions.sections.food = "none"; });
  await open();
  assert.equal(await form.locator(".household-session-food").count(), 0);
  await page.locator("dialog .household-form-footer [data-discard]").click();
}

async function checkInvitationExtension(page) {
  const { id, tour, reception, previous } = await page.evaluate(() => {
    const id = crypto.randomUUID();
    const previous = window.__sessionHousehold;
    const dinner = fixtures.event_sessions[0].id;
    const add = (name, requires_rsvp = true) => {
      const id = crypto.randomUUID();
      fixtures.event_sessions.push({ id, name, session_key: name.toLowerCase(), requires_rsvp, is_active: true, food_mode: "none" });
      return id;
    };
    const tour = add("Tour"), reception = add("Reception", false), music = add("Music");
    const venue = { id: crypto.randomUUID(), name: "Garden Concert Hall", timezone: "Europe/Berlin" };
    fixtures.event_locations.push(venue);
    Object.assign(fixtures.event_sessions.find(s => s.id === music), { location_id: venue.id, starts_at: "2027-02-20T17:00:00Z" });
    const submission = { id: crypto.randomUUID(), household_id: id, submitted_at: new Date().toISOString() };
    fixtures.households.push({ id, household_name: "Reply household", rsvp_state: "locked", food: true,
      rsvp_submitted_at: submission.submitted_at, latest_rsvp_submission_id: submission.id, planning_group_id: "group_a", language: "en" });
    fixtures.rsvp_submissions.push(submission);
    fixtures.household_session_defaults.push(
      { session_id: dinner, household_id: id, is_invited: true },
      { session_id: reception, household_id: previous, is_invited: true },
    );
    for (const first_name of ["Avery", "Sam"]) {
      const guest_id = crypto.randomUUID();
      fixtures.guests.push({ id: guest_id, household_id: id, first_name });
      fixtures.guest_session_responses.push({ guest_id, session_id: dinner, rsvp_status: "attending", last_submission_id: submission.id });
      fixtures.guest_session_overrides.push({ guest_id, session_id: music, is_invited: false });
      if (first_name === "Sam") {
        fixtures.guest_session_overrides.push({ guest_id, session_id: tour, is_invited: false });
        const brunch = fixtures.event_sessions.find(s => s.name === "Brunch");
        fixtures.guest_session_overrides.push({ guest_id, session_id: brunch.id, is_invited: true });
      }
    }
    window.__invitationLocks = [previous, id];
    window.__sessionHouseholdSave = null;
    window.__accessPermissions.sections.food = "edit";
    return { id, tour, reception, previous };
  });
  const household = page.locator('[data-tree-key="household:' + id + '"]');
  const form = page.locator("#household-form-" + id);
  const check = name => form.getByLabel(name, { exact: true });
  const save = page.locator('button[type=submit][form="household-form-' + id + '"]');
  await refreshFixture(page);
  await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
  await selectWorkTab(page, "households");
  await page.locator("#householdRows details").evaluateAll(nodes => nodes.forEach(n => (n.open = true)));
  await household.locator(":scope > .household-expanded > .household-inline-editor > summary").getByRole("button", { name: /^Edit household:/ }).click();
  await form.getByText(/You can add a new session/).waitFor();
  assert.ok(await check("Dinner").isChecked());
  for (const name of ["Dinner", "Picnic", "Brunch", "Music"])
    assert.ok(await check(name).isDisabled(), name + " is already invited, inactive or excluded");
  assert.equal(await form.locator(".household-session-exceptions select:enabled").count(), 0);
  assert.equal(await check("Sam — Tour").inputValue(), "false");
  assert.ok(await check("Reception").isEnabled(), "A new session may need no reply");
  await check("Tour").check();
  await page.evaluate(() => { window.__failSessionHousehold = true; });
  await save.click();
  await page.locator("dialog.household-details-dialog [data-state=error]").waitFor();
  assert.ok(await check("Tour").isChecked());
  await save.click();
  await page.waitForFunction(() => !!window.__sessionHouseholdSave);
  const values = await page.evaluate(() => window.__sessionHouseholdSave.p_values);
  assert.deepEqual(values.session_assignments, [{ session_id: tour, guest_id: null, is_invited: true }]);
  assert.equal(values.session_food_access, undefined);
  assert.ok(values.session_assignments_expected.overrides.some(o => o.session_id === tour && !o.is_invited));
  await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
  await page.evaluate(id => {
    Object.assign(fixtures.households.find(h => h.id === id), { rsvp_state: "open", latest_rsvp_submission_id: null });
  }, id);
  await refreshFixture(page);
  await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
  assert.equal(await household.locator(":scope > .household-expanded > .household-guests [data-add-guest]").count(), 0, "Extending only reopens attendance");
  assert.equal(await household.locator(".guest-move-panel select").count(), 0);
  await household.locator(":scope > .household-expanded > .household-inline-editor > summary").getByRole("button", { name: /^Edit household:/ }).click();
  assert.ok(await check("Tour").isChecked());
  assert.ok(await check("Tour").isDisabled(), "The saved extension cannot be removed");
  assert.ok(await check("Reception").isEnabled(), "A partial household can receive another invitation");
  await page.locator("dialog .household-form-footer [data-discard]").click();
  await selectWorkTab(page, "venues");
  await page.getByRole("tab", { name: "Sessions", exact: true }).click();
  const session = page.locator("#sessionsList > details").filter({ hasText: "Reception" });
  await session.locator(":scope > summary").click();
  await openRecordEditor(session);
  await session.getByRole("button", { name: "Manage households", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Manage households · Reception", exact: true });
  const existing = dialog.locator('input[value="' + previous + '"]');
  const extension = dialog.getByRole("checkbox", { name: /Reply household.*Extend invitation/ });
  assert.ok(await existing.isDisabled());
  assert.ok(await existing.isChecked());
  const all = dialog.getByRole("checkbox", { name: "Select all", exact: true });
  await all.check();
  assert.ok(await extension.isChecked());
  await all.uncheck();
  assert.ok(await existing.isChecked(), "Bulk selection leaves protected invitations untouched");
  await extension.check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => window.__bulkInvitationSave),
    { p_session_id: reception, p_add: [id], p_remove: [] });
  return id;
}

async function checkGuestExceptions(page, id, calls) {
  // Dinner was submitted. The new Tour invitation is still open.
  const rpc = "admin_edit_household_rsvp";
  const before = (await calls(rpc)).length;
  await selectWorkTab(page, "invites");
  const panel = await openHouseholdPopup(page, page.locator('[data-invite-household="' + id + '"]'), "rsvp");
  const button = name => panel.getByRole("button", { name, exact: true });
  const state = panel.locator(".invite-rsvp-state");
  assert.equal(await state.textContent(), "Partially confirmed");
  await button("Edit RSVP").click();
  await button("Add guest").click();
  const guest = panel.locator(".rsvp-new-guest");
  await guest.getByLabel("First name", { exact: true }).fill("Morgan");
  const rows = guest.locator(".rsvp-new-session");
  const row = name => rows.filter({ hasText: name });
  const invite = name => row(name).locator(".rsvp-new-invitation");
  const answer = name => row(name).locator(".rsvp-new-response");
  const count = guest.getByRole("status");
  assert.equal(await count.textContent(), "2 invited · 2 pending");
  assert.equal(await row("Picnic").count(), 0, "Inactive sessions stay out of the editor");
  assert.match(await row("Music").innerText(), /Garden Concert Hall/);
  assert.ok(await guest.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await rows.evaluateAll(list => list.every(el => el.scrollWidth <= el.clientWidth + 1)));
  assert.equal(await invite("Dinner").inputValue(), "");
  assert.ok(await answer("Dinner").isEnabled());
  assert.ok(await answer("Brunch").isDisabled(), "Sam’s individual invitation is not a household default");
  assert.equal(await answer("Reception").count(), 0, "Reception needs no RSVP");
  await button("Review changes").click();
  assert.ok(await answer("Dinner").evaluate(el => el === document.activeElement), "A submitted session needs an answer");
  await answer("Dinner").selectOption("declined");
  assert.equal(await panel.locator(".rsvp-dialog-feedback").textContent(), "");
  await invite("Dinner").selectOption("false");
  assert.ok(await answer("Dinner").isDisabled());
  await invite("Tour").selectOption("false");
  await button("Review changes").click();
  await panel.getByText("Invite the new guest to at least one session.", { exact: true }).waitFor();
  await invite("Tour").selectOption("");
  await invite("Music").selectOption("true");
  await answer("Music").selectOption("attending");
  await invite("Reception").selectOption("true");
  assert.equal(await count.textContent(), "3 invited · 1 pending");
  assert.equal(await answer("Tour").inputValue(), "", "An inherited open session can stay pending");
  await button("Review changes").click();
  const review = panel.locator(".rsvp-review-list");
  await review.getByText(/Dinner.*Not invited/).waitFor();
  await review.getByText(/Music.*Attending/).waitFor();
  await review.getByText(/Tour.*Pending/).waitFor();
  await review.getByText(/Reception.*Information only/).waitFor();
  assert.doesNotMatch(await review.innerText(), /Avery|Sam|Not attending/);
  await button("Back").click();
  assert.equal(await invite("Dinner").inputValue(), "false");
  assert.equal(await answer("Music").inputValue(), "attending");
  await button("Review changes").click();
  assert.equal((await calls(rpc)).length, before);
  await button("Confirm").click();
  await guest.waitFor({ state: "detached" });
  const [saved] = (await calls(rpc)).slice(before);
  assert.equal(saved.p_household_id, id);
  const [added] = saved.p_changes.guests;
  const active = await page.evaluate(() => fixtures.event_sessions.filter(s => s.is_active));
  const choices = { Dinner: false, Music: true, Reception: true };
  assert.equal(added.sessions.length, active.length);
  assert.deepEqual(new Set(added.sessions), new Set(active.map(s => ({
    session_id: s.id, invited: choices[s.name] ?? null, expected_default: ["Dinner", "Tour"].includes(s.name),
  }))));
  assert.deepEqual(saved.p_changes, {
    guests: [added],
    responses: [{ guest_id: added.id, session_id: active.find(s => s.name === "Music").id, status: "attending", expected_status: null }],
  }, "No response for the excluded, non-RSVP or pending sessions and no unrelated changes");
  const current = panel.locator(".rsvp-current-responses tr").filter({ hasText: "Morgan" });
  assert.equal(await current.count(), 2);
  assert.ok(await current.filter({ hasText: /Music.*Attending/ }).isVisible());
  assert.ok(await current.filter({ hasText: /Tour.*Pending/ }).isVisible());
  assert.equal(await state.textContent(), "Partially confirmed");
  await closeHouseholdPopup(panel);
}

async function checkOrganizerSubmission(page, calls) {
  const editRpc = "admin_edit_household_rsvp";
  const before = (await calls(editRpc)).length;
  const { id, guestId, sessionId, sessionName } = await page.evaluate(() => {
    const id = crypto.randomUUID(), guestId = crypto.randomUUID();
    const session = fixtures.event_sessions.find(s => s.is_active && s.requires_rsvp);
    fixtures.households.push({ id, household_name: "Phone RSVP", invite_code: "KLMNPQRS", rsvp_state: "open", food: true });
    fixtures.guests.push({ id: guestId, household_id: id, first_name: "Phone", last_name: "Guest", is_child: false });
    fixtures.household_session_defaults.push({ household_id: id, session_id: session.id, is_invited: true });
    fixtures.event_settings[0].food_stage = "interest";
    window.__accessPermissions.sections.households = "edit";
    return { id, guestId, sessionId: session.id, sessionName: session.name };
  });
  await refreshFixture(page);
  const invite = page.locator('[data-invite-household="' + id + '"]');
  const panel = householdPopup(page, "rsvp");
  const open = async () => {
    if (!await panel.isVisible()) await openHouseholdPopup(page, invite, "rsvp");
    await panel.getByRole("button", { name: "Edit RSVP", exact: true }).click();
  };
  await open();
  const editor = panel.locator(".rsvp-dialog-form");
  const button = name => editor.getByRole("button", { name, exact: true });
  const submit = button("Submit on behalf of household");
  const attendance = editor.getByRole("combobox", { name: "Phone Guest · " + sessionName, exact: true });
  const addedAttendance = editor.getByRole("combobox", { name: sessionName + " · Attendance", exact: true });
  const food = editor.getByRole("combobox", { name: "Food interest · " + sessionName, exact: true });
  await food.waitFor();
  assert.equal(await food.inputValue(), "", "Food interest can be entered before the first submission");
  await food.selectOption("true");
  await button("Review changes").click();
  await editor.getByText(`Food interest · ${sessionName} · I can bring food`, { exact: true }).waitFor();
  await button("Back").click();
  await food.selectOption("");
  await submit.click();
  await editor.getByText("Answer every required RSVP before submitting for this household.", { exact: true }).waitFor();
  assert.equal(await attendance.evaluate(field => field === document.activeElement), true);
  assert.equal((await calls(editRpc)).length, before);

  await attendance.selectOption("declined");
  await food.waitFor({ state: "hidden" });
  await button("Review changes").click();
  await editor.getByText(/The RSVP will stay open/).waitFor();
  await button("Confirm").click();
  await editor.waitFor({ state: "hidden" });
  const partial = (await calls(editRpc))[before].p_changes;
  assert.deepEqual(partial, {
    responses: [{ guest_id: guestId, session_id: sessionId, status: "declined", expected_status: null }],
  });

  await open();
  await button("Add guest").click();
  await editor.getByLabel("First name", { exact: true }).fill("Additional");
  await food.waitFor();
  await submit.click();
  assert.equal(await addedAttendance.evaluate(field => field === document.activeElement), true);
  await addedAttendance.selectOption("declined");
  await food.waitFor({ state: "hidden" });
  await submit.click();
  await editor.getByText("No one is attending, so food interest will be saved as No.", { exact: true }).waitFor();
  await editor.getByText(`Phone Guest · ${sessionName} · Not attending`, { exact: true }).waitFor();
  await editor.getByText(`Additional · ${sessionName} · Not attending`, { exact: true }).waitFor();
  assert.equal((await calls(editRpc)).length, before + 1, "Reviewing a submission sends no request");
  await button("Back").click();
  assert.equal(await submit.evaluate(action => action === document.activeElement), true);
  await submit.click();
  await button("Submit and lock RSVP").click();
  await editor.waitFor({ state: "hidden" });
  const submitted = (await calls(editRpc))[before + 1];
  const { p_expected_state, p_expected_submission_id, p_changes } = submitted;
  const [added] = p_changes.guests;
  assert.equal(p_expected_state, "open");
  assert.equal(p_expected_submission_id, null);
  assert.equal(p_changes.submit, true);
  assert.equal(p_changes.default_food, true);
  assert.equal(p_changes.food, undefined);
  assert.deepEqual(p_changes.expected_responses, [
    { guest_id: guestId, session_id: sessionId, status: "declined" },
    { guest_id: added.id, session_id: sessionId, status: "declined" },
  ]);
  assert.deepEqual(p_changes.responses, [
    { guest_id: added.id, session_id: sessionId, status: "declined", expected_status: null },
  ]);
  assert.equal(await panel.locator(".invite-rsvp-state").textContent(), "Locked");
  await open();
  assert.equal(await submit.count(), 0, "A submitted household offers corrections only");
  assert.equal(await food.inputValue(), "false");
  await button("Cancel").click();
  await closeHouseholdPopup(panel);
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    for (const width of [390, 1160]) {
      const page = await browser.newPage({
          viewport: { width, height: 1100 },
          // The VM uses its own CA. Verify served bytes with that CA separately.
          ignoreHTTPSErrors: Boolean(process.env.RSVP_INSTALLED_SITE),
        }),
        errors = [];
      page.setDefaultTimeout(9000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "en"),
      );
      await page.route("**/supabase.min.js", (r) =>
        r.fulfill({
          contentType: "text/javascript",
          body: mock + "\n" + extra + "\n" + seed,
        }),
      );
      const base = process.env.RSVP_INSTALLED_SITE || "http://127.0.0.1:" + server.address().port;
      let productionRequests=0;
      if (process.env.RSVP_INSTALLED_SITE) {
        await page.route("**/js/config.js?*", r=>r.fulfill({contentType:"text/javascript",body:'window.RSVP_CONFIG={supabaseUrl:"http://127.0.0.1:54321",supabaseKey:"sb_publishable_synthetic"};'}));
        await page.route(/\/(rest|auth|functions)\/v1\//, r=>{productionRequests++;return r.abort()});
        await page.route(base+"/**",async r=>{if(r.request().resourceType()!=="document")return r.fallback();const response=await r.fetch();await r.fulfill({response,body:(await response.text()).replace(/ integrity="[^"]+"/g,"")})});
      }
      await page.goto(base + "/admin/");
      await page.waitForFunction(
        () => document.querySelector("#inviteOverviewCounts .invite-stat-row"),
      );
      const id = await page.evaluate(() => window.__sessionHousehold);
      await selectWorkTab(page, "households");
      await page
        .locator("#householdRows details")
        .evaluateAll((nodes) => nodes.forEach((n) => (n.open = true)));
      const household = page.locator('[data-tree-key="household:' + id + '"]');
      const addGuest = household.locator(":scope > .household-expanded > .household-guests [data-add-guest]");
      const edit = household.locator(":scope > .household-expanded > .household-inline-editor > summary")
        .getByRole("button", { name: /^Edit household:/ });
      await addGuest.waitFor();
      await edit.click();
      const form = page.locator("#household-form-" + id),
        checks = form.locator(".household-session-choices input");
      assert.ok((await checks.count()) > 0);
      const initial = await checks.first().isChecked();
      await checks.first().setChecked(!initial);
      const exceptions = form.locator(".household-session-exceptions");
      if (!(await exceptions.evaluate((n) => n.open)))
        await exceptions.locator("summary").click();
      const override = exceptions.locator("select").first();
      await override.selectOption("true");
      await page.evaluate(() => {
        window.__failSessionHousehold = true;
      });
      await page
        .locator('button[type=submit][form="household-form-' + id + '"]')
        .click();
      await page.locator("dialog.household-details-dialog [data-state=error]").waitFor();
      assert.equal(await checks.first().isChecked(), !initial);
      assert.equal(await override.inputValue(), "true");
      await page
        .locator('button[type=submit][form="household-form-' + id + '"]')
        .click();
      await page.waitForFunction(() => !!window.__sessionHouseholdSave);
      const sent = await page.evaluate(
        () => window.__sessionHouseholdSave.p_values,
      );
      assert(
        sent.session_assignments.some(
          (a) => a.guest_id && a.is_invited === true,
        ),
      );
      assert(
        sent.session_assignments.some(
          (a) => a.guest_id === null && a.is_invited === !initial,
        ),
      );
      assert(sent.session_assignments_expected);
      await page.waitForFunction(
        () => !document.querySelector("#refreshButton").disabled,
      );
      await selectWorkTab(page, "invites");
      const invite = page.locator('[data-invite-household="' + id + '"]');
      const rsvp = await openHouseholdPopup(page, invite, "rsvp");
      const actions = name => rsvp.getByRole("button", { name, exact: true });
      const calls = name => page.evaluate(name => window.__calls.filter(call => call.name === name).map(call => call.args), name);
      const late = actions("Allow a late response");
      await late.click();
      const lateDialog = rsvp.locator(".rsvp-dialog-form");
      const future = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 16);
      await lateDialog.locator("[data-date-entry]").fill(future.slice(0, 10));
      await lateDialog.locator("[data-clock-part=time]").fill(future.slice(11));
      await lateDialog.getByRole("button", { name: "Review changes", exact: true }).click();
      assert.equal((await calls("admin_authorize_late_rsvp")).length, 0);
      await lateDialog.getByRole("button", { name: "Confirm", exact: true }).click();
      await lateDialog.waitFor({ state: "hidden" });
      const [granted] = await calls("admin_authorize_late_rsvp");
      assert.equal(granted.p_household_id, id);
      assert.equal(granted.p_reason, null);
      assert.ok(Date.parse(granted.p_until) > Date.now());
      await closeHouseholdPopup(rsvp);
      const rawState = width === 390 ? "open" : "locked";
      const { submissionId, sessionName } = await page.evaluate(({ id, rawState }) => {
        const household = fixtures.households.find((h) => h.id === id);
        const submission = { id: crypto.randomUUID(), household_id: id, submitted_at: new Date().toISOString() };
        const mainSession = fixtures.event_sessions.find(s => s.is_active && s.requires_rsvp);
        const guests = fixtures.guests.filter(g => g.household_id === id && !g.archived_at);
        fixtures.household_session_defaults = [{ household_id: id, session_id: mainSession.id, is_invited: true }];
        fixtures.guest_session_responses = guests.map(guest => ({ guest_id: guest.id, session_id: mainSession.id, rsvp_status: "attending" }));
        household.rsvp_state = rawState;
        household.latest_rsvp_submission_id = submission.id;
        household.rsvp_submitted_at = submission.submitted_at;
        fixtures.rsvp_submissions.push(submission);
        return { submissionId: submission.id, sessionName: mainSession.name };
      }, { id, rawState });
      await refreshFixture(page);
      await page.waitForFunction(
        () => !document.querySelector("#refreshButton").disabled,
      );
      await selectWorkTab(page, "households");
      await page
        .locator("#householdRows details")
        .evaluateAll((nodes) => nodes.forEach((n) => (n.open = true)));
      await edit.click();
      assert.equal(
        await form
          .locator(".household-session-choices input:not(:disabled)")
          .count(),
        0,
      );
      assert.equal(await addGuest.count(), 0, "Locked households hide Add guest");
      await page.locator("dialog .household-form-footer [data-discard]").click();
      await selectWorkTab(page, "invites");
      assert.equal(await invite.locator('[id^="invite-sessions-"]').count(), 0);
      await openHouseholdPopup(page, invite, "rsvp");
      const editRpc = "admin_edit_household_rsvp";
      for (const label of ["Reopen RSVP", "Lock RSVP", "Allow a late response"]) {
        assert.equal(await actions(label).count(), 0, label + " is unavailable after submission");
      }
      const history = rsvp.locator(".rsvp-history");
      const historyRpc = "admin_household_rsvp_history";
      const firstHistoryCall = (await calls(historyRpc)).length;
      assert.equal(await history.evaluate(node => node.open), false, "History starts collapsed");
      await page.evaluate(() => { window.__failHistory = true; });
      await history.locator(":scope > summary").click();
      await history.getByText("Could not load RSVP history. Try again.").waitFor();
      await history.getByRole("button", { name: "Retry", exact: true }).click();
      await history.getByText("Confirmed by phone.", { exact: false }).waitFor();
      await history.getByText("Example organizer · Organizer", { exact: true }).waitFor();
      await history.getByRole("button", { name: "Load older entries", exact: true }).click();
      await history.getByText("Submitted on behalf of the household", { exact: true }).waitFor();
      const addition = history.locator(".rsvp-history-entry").filter({ hasText: "Morgan" });
      await addition.locator("summary").click();
      await addition.getByText("Dinner · Not invited", { exact: true }).waitFor();
      await addition.getByText("Music · Invited", { exact: true }).waitFor();
      const historyCalls = (await calls(historyRpc)).slice(firstHistoryCall);
      assert.deepEqual(historyCalls.map(call => [call.p_household_id, call.p_before_key]),
        [[id, null], [id, null], [id, "rsvp-response:2"]]);
      await history.locator(":scope > summary").click();
      const openEdit = actions("Edit RSVP");
      const editRsvp = rsvp.locator(".rsvp-dialog-form");
      const currentState = rsvp.locator(".invite-rsvp-state");
      assert.equal(await currentState.textContent(), "Locked");
      const previewDir = process.env.RSVP_RSVP_PREVIEW;
      if (previewDir) await rsvp.screenshot({ path: `${previewDir}/rsvp-panel-${width}.png` });
      const review = editRsvp.getByRole("button", { name: "Review changes", exact: true });
      const confirmEdit = editRsvp.getByRole("button", { name: "Confirm", exact: true });
      await openEdit.click();
      const attendance = editRsvp.getByRole("combobox", { name: /^(Example|Updated) Guest · / });
      assert.equal(await attendance.inputValue(), "attending");
      await attendance.selectOption("declined");
      const foodChoice = editRsvp.getByRole("combobox", { name: "Food interest · " + sessionName, exact: true });
      assert.equal(await foodChoice.inputValue(), "false");
      await foodChoice.selectOption("true");
      await editRsvp.getByRole("button", { name: "Add guest", exact: true }).click();
      await editRsvp.getByLabel("First name", { exact: true }).fill("Forgotten");
      await editRsvp.getByLabel("Last name", { exact: true }).fill("Example");
      await editRsvp.getByLabel("Child guest", { exact: true }).check();
      const addedReply = editRsvp.getByRole("combobox", { name: sessionName + " · Attendance", exact: true });
      const guestPencils = editRsvp.locator(".household-rsvp-guest-edit");
      assert.equal(await guestPencils.count(), await editRsvp.locator(".rsvp-edit-response select").count());
      const guestPencil = editRsvp.getByRole("button", { name: /^Edit guest.*Example Guest$/ });
      const pencilPosition = await guestPencil.boundingBox();
      const attendancePosition = await attendance.boundingBox();
      assert.ok(pencilPosition.x >= attendancePosition.x + attendancePosition.width,
        "The guest pencil appears to the right of the attendance field");
      const guestEdit = page.getByRole("dialog", { name: /^Edit guest/ });
      const guestFirstName = guestEdit.getByLabel("First name", { exact: true });
      const saveGuest = guestEdit.getByRole("button", { name: "Save", exact: true });
      const assertRsvpDraft = async (pencil) => {
        assert.equal(await attendance.inputValue(), "declined");
        assert.equal(await foodChoice.inputValue(), "true");
        assert.equal(await editRsvp.getByLabel("First name", { exact: true }).inputValue(), "Forgotten");
        assert.equal(await editRsvp.getByLabel("Child guest", { exact: true }).isChecked(), true);
        assert.equal(await pencil.evaluate(button => button === document.activeElement), true);
      };
      await guestPencil.click();
      assert.equal(await guestFirstName.inputValue(), "Example");
      await guestFirstName.fill("Discarded");
      await guestEdit.getByRole("button", { name: "Cancel", exact: true }).click();
      await guestEdit.waitFor({ state: "hidden" });
      await assertRsvpDraft(guestPencil);
      await guestPencil.click();
      assert.equal(await guestFirstName.inputValue(), "Example");
      await guestFirstName.fill("Updated");
      await page.evaluate(() => { window.__failGuestEdit = true; });
      await saveGuest.click();
      await guestEdit.getByText("Synthetic guest save failure", { exact: false }).waitFor();
      assert.equal(await guestFirstName.inputValue(), "Updated");
      assert.equal(await page.evaluate(() => window.__guestContactSaves || 0), 0);
      await saveGuest.click();
      await guestEdit.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => window.__guestContactSaves), 1);
      await assertRsvpDraft(editRsvp.getByRole("button", { name: /^Edit guest.*Updated Guest$/ }));
      await review.click();
      await editRsvp.getByText("Answer all required RSVP questions for the new guest before saving.", { exact: true }).waitFor();
      assert.equal((await calls(editRpc)).length, 0);
      await addedReply.selectOption("attending");
      if (previewDir) await editRsvp.screenshot({ path: `${previewDir}/rsvp-dialog-${width}.png` });
      await review.click();
      await editRsvp.getByText(`Updated Guest · ${sessionName} · Not attending`, { exact: true }).waitFor();
      assert.equal((await calls(editRpc)).length, 0, "Reviewing changes sends no request");
      const note = editRsvp.getByLabel("Admin note", { exact: true });
      assert.equal(await note.isVisible(), false);
      await editRsvp.getByLabel("Add a note", { exact: true }).check();
      await note.fill("The guest confirmed by phone.");
      await page.evaluate(() => { window.__failRsvpEdit = true; });
      await confirmEdit.click();
      await editRsvp.getByText("Synthetic RSVP save failure", { exact: false }).waitFor();
      assert.equal(await note.inputValue(), "The guest confirmed by phone.");
      await confirmEdit.click();
      await editRsvp.waitFor({ state: "hidden" });
      await rsvp.getByText("Not attending", { exact: true }).waitFor();
      const [failed, saved] = await calls(editRpc);
      assert.deepEqual(saved, failed, "A failed save keeps the complete draft for retry");
      assert.equal(saved.p_household_id, id);
      assert.equal(saved.p_expected_submission_id, submissionId);
      assert.equal(saved.p_expected_state, rawState);
      assert.equal(saved.p_note, "The guest confirmed by phone.");
      assert.deepEqual(saved.p_changes.food, { interest: true, expected_interest: false });
      assert.deepEqual(saved.p_changes.responses.map(({ status, expected_status }) => [status, expected_status]), [["declined", "attending"], ["attending", null]]);
      const [added] = saved.p_changes.guests;
      assert.equal(added.id, saved.p_changes.responses[1].guest_id);
      assert.deepEqual({ ...added, id: "synthetic" }, {
        id: "synthetic", first_name: "Forgotten", last_name: "Example", is_child: true,
        sessions: [{ session_id: saved.p_changes.responses[1].session_id, invited: null, expected_default: true }],
      });
      await rsvp.getByText("Forgotten Example", { exact: true }).waitFor();
      assert.equal(await currentState.textContent(), "Locked", "A direct correction preserves the locked state");
      const beforeAccessRefresh = await invite.elementHandle();
      await page.evaluate(() => {
        window.__accessPermissions.preset = "custom";
        window.__accessPermissions.sections.households = "view";
      });
      await refreshFixture(page);
      await page.waitForFunction(row => !row.isConnected, beforeAccessRefresh);
      if (!await rsvp.isVisible()) await openHouseholdPopup(page, invite, "rsvp");
      await openEdit.click();
      await attendance.waitFor();
      assert.equal(await guestPencils.count(), 0, "Guest editing requires Households edit access");
      assert.equal(await editRsvp.getByRole("button", { name: "Add guest", exact: true }).count(), 0);
      await editRsvp.getByRole("button", { name: "Cancel", exact: true }).click();
      await closeHouseholdPopup(rsvp);
      await checkOrganizerSubmission(page, calls);
      assert.equal(await invite.locator(":scope > summary :is(.invite-preview, .invite-edit-household, [data-household-popup-menu])").count(), 0,
        "the summary contains no household action shortcuts");
      const invitation = await openHouseholdPopup(page, invite, "invitation");
      assert.deepEqual(await invitation.locator("[data-invite-delivery-submenu]").evaluateAll(sections =>
        sections.map(section => section.dataset.inviteDeliverySubmenu)), ["current", "drafts", "logs"]);
      if (previewDir) await invitation.screenshot({ path: `${previewDir}/invitation-popup-${width}.png` });
      await closeHouseholdPopup(invitation);
      const expandedActions = invite.locator(".invite-expanded-popup-actions");
      await expandedActions.locator("[data-invitation-popup-trigger]:focus").waitFor();
      assert.equal(await invite.evaluate(row => row.open), true);
      await checkSessionFood(page);
      const extended = await checkInvitationExtension(page);
      await checkGuestExceptions(page, extended, calls);
      assert.equal(productionRequests,0,"installed-site fixtures make no production API requests");
      assert.deepEqual(errors, []);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await page.close();
    }
    console.log(
      "PASS Household and venue invitation extensions, new guest session exceptions, session food access, RSVP history and editing, late allowance, on-behalf submission and separate Invitation popup at 390/1160px.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
