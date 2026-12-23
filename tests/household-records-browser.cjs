// Exercise the published layout with synthetic households and a mock backend.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const { server, mock, extra, cleanup } = createPublicFoodHarness("household-records");

const sample = mock + "\n" + extra + `
fixtures.event_settings[0].is_published=true;
fixtures.households[1].notes='Call on Friday';
fixtures.households[1].food=true;
fixtures.household_session_defaults.push({household_id:h2,session_id:s1,is_invited:true});
fixtures.guest_session_overrides.push({guest_id:fixtures.guests[1].id,session_id:s1,is_invited:false});
Object.assign(fixtures.households[2],{archived_at:'2026-11-02T10:00:00Z',invite_code:null,household_name:'Archived family'});
fixtures.guests.push({id:crypto.randomUUID(),household_id:h3,first_name:'River',last_name:'Example'});
fixtures.guests.push({id:crypto.randomUUID(),household_id:h3,first_name:'Taylor',last_name:'Example',archived_at:'2026-10-01T10:00:00Z'});
fixtures.guests.push({id:crypto.randomUUID(),household_id:h2,first_name:'Former',last_name:'Guest',archived_at:'2026-10-01T10:00:00Z'});
const original=client.rpc;
window.writes=[];
window.deletedReads=0;
const deleted=[];
client.rpc=async(name,args)=>{
 if(name==='admin_deleted_households'){window.deletedReads++;return {data:structuredClone(deleted)};}
 if(name==='admin_set_archived'&&args.p_entity==='households')return {error:{message:'Archive failed'}};
 if(name==='admin_preview_household_delete'){
   if(window.delayReview)await new Promise(resolve=>{window.releaseReview=resolve});
   const h=fixtures.households.find(h=>h.id===args.p_household_id);
   return {data:{
     household_id:h.id,household_name:h.household_name,archived:!!h.archived_at,
     guests:fixtures.guests.filter(g=>g.household_id===h.id).length,contacts:1,assignments:3,codes:2,
     can_delete:!window.blocked,blockers:window.blocked?{photos:1,invitations:2}:{},state:'checked-revision'
   }};
 }
 if(name==='admin_delete_household_with_guests'){
   window.writes.push(args);
   if(window.stale)return {error:{message:'This record changed since you opened it. Refresh to review the latest version.'}};
   const id=args.p_household_id;
   const guests=fixtures.guests.filter(g=>g.household_id===id).map(g=>g.first_name+' '+g.last_name);
   deleted.push({id,household_name:fixtures.households.find(h=>h.id===id).household_name,guests,actor:'Example organizer',deleted_at:'2026-12-03T12:00:00Z',codes:2});
   fixtures.households=fixtures.households.filter(h=>h.id!==id);
   fixtures.guests=fixtures.guests.filter(g=>g.household_id!==id);
   return {data:null};
 }
 return original(name,args);
};`;

async function check(engine, width) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 880 } });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
    await routeSyntheticSdk(page, sample);
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    const capture = async (name, target) => {
      if (process.env.RSVP_LAYOUT_PREVIEW)
        await target.screenshot({ path: process.env.RSVP_LAYOUT_PREVIEW + "/" + name + "-" + width + ".png" });
    };
    await page.locator('[data-tab="households"]').click();
    await page.getByRole("tab", { name: "Deleted (0)", exact: true }).waitFor();
    assert.equal(await page.locator("#householdsActive").textContent(), "Active (2)");
    assert.equal(await page.locator("#householdsArchived").textContent(), "Archived (1)");
    const parent = page.locator('#householdRows [data-household-id="11111111-1111-4111-8111-111111111111"]');
    const active = page.locator('#householdRows [data-household-id="22222222-2222-4222-8222-222222222222"]');
    const guests = active.locator(".household-guests");
    const children = parent.locator(".household-children");
    const parentGuests = parent.locator(":scope > .household-expanded > .household-guests");
    const details = active.locator(":scope > .household-expanded > .household-inline-editor");
    const summary = panel => panel.locator(":scope > summary");
    await summary(parent).press("Enter");
    assert.equal(await summary(children).locator(".household-list-count").textContent(), "1");
    assert.match(await summary(children).innerText(), /Example child/);
    assert.equal(await parentGuests.locator(".household-list-count").textContent(), "0");
    await capture("household-lists", parent);
    await summary(children).press("Enter");
    assert.equal(await parentGuests.evaluate(node => node.open), false);
    await summary(active).press("Enter");
    assert.equal(await active.locator(".household-children").count(), 0);
    assert.equal(await summary(guests).locator(".household-list-count").textContent(), "2");
    assert.match(await summary(guests).innerText(), /Example, Nested/);
    assert.equal(await guests.locator(".household-guest-entry").count(), 2);
    assert.equal(await guests.evaluate(node => node.open), false);
    assert.equal(await details.evaluate(node => node.open), false);
    assert.equal(await summary(active).locator(".household-pencil").count(), 0);
    const pencil = summary(details).locator(".household-pencil");
    assert.ok(await pencil.isVisible());
    await pencil.click();
    await page.locator("dialog.household-details-dialog [data-discard]").click();
    await page.locator("dialog.household-details-dialog").waitFor({ state: "detached" });
    assert.equal(await details.evaluate(node => node.open), false, "editing leaves the reading section collapsed");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await capture("guest-list-closed", active);
    const add = guests.getByRole("button", { name: "Add guest", exact: true });
    const guestEditor = page.locator('dialog[data-popup-key="household-guest-editor"]');
    const guestActions = guestEditor.locator(".guest-edit-actions");
    const first = guestEditor.getByLabel("First name", { exact: true });
    const cancelGuest = guestActions.getByRole("button", { name: "Cancel", exact: true });
    const archiveGuest = guestActions.getByRole("button", { name: "Archive guest", exact: true });
    const deleteGuest = guestActions.getByRole("button", { name: "Delete guest", exact: true });
    await add.click();
    assert.equal(await guests.evaluate(node => node.open), false);
    assert.equal(await guests.locator(".guest-edit-form").count(), 0);
    assert.ok(await first.evaluate(node => document.activeElement === node));
    assert.equal(await archiveGuest.count(), 0);
    assert.equal(await deleteGuest.count(), 0);
    assert.ok(await guestEditor.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await capture("add-guest", guestEditor);
    await first.fill("Unsaved");
    await page.keyboard.press("Escape");
    const discard = page.locator("dialog.admin-confirmation");
    await discard.getByRole("button", { name: "Cancel", exact: true }).click();
    await discard.waitFor({ state: "detached" });
    assert.equal(await first.inputValue(), "Unsaved");
    await cancelGuest.click();
    await guestEditor.waitFor({ state: "detached" });
    assert.ok(await add.evaluate(node => document.activeElement === node));
    assert.equal(await guests.evaluate(node => node.open), false);
    await add.click();
    assert.equal(await first.inputValue(), "", "cancelled additions reopen with an empty form");
    await cancelGuest.click();
    await guestEditor.waitFor({ state: "detached" });

    await page.locator("#householdSearchToggle").click();
    await page.locator("#householdSearch").fill("Nested Guest");
    assert.ok(await guests.locator(".household-guest-info").getByText("Nested Guest", { exact: true }).isVisible());
    await page.locator("#householdSearch").fill("absent guest");
    assert.equal(await parent.count(), 0);
    await page.locator("#householdSearchClose").click();
    assert.equal(await guests.evaluate(node => node.open), false);
    assert.equal(await children.evaluate(node => node.open), true);
    await summary(guests).press("Enter");
    const editGuest = guests.getByRole("button", { name: "Edit guest: Example Guest", exact: true });
    await editGuest.click();
    assert.equal(await first.inputValue(), "Example");
    assert.ok(await archiveGuest.isEnabled());
    assert.equal(await deleteGuest.count(), 0, "a published event protects active guests from deletion");
    assert.ok(await guestActions.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await capture("edit-guest", guestEditor);
    await first.fill("Draft");
    assert.ok(await archiveGuest.isDisabled());
    await page.keyboard.press("Escape");
    await discard.locator("[data-inline-confirm]").click();
    await guestEditor.waitFor({ state: "detached" });
    assert.ok(await editGuest.evaluate(node => document.activeElement === node));
    assert.ok(await guests.evaluate(node => node.open));
    await editGuest.click();
    assert.equal(await first.inputValue(), "Example");
    await cancelGuest.click();
    await guestEditor.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__guestContactSaves || 0), 0);
    await page.locator("#expandHouseholds").click();
    if (!await details.evaluate(n=>n.open)) await details.locator(":scope > summary").click();
    const reading = active.locator(".household-compact-reading");
    assert.match(await reading.innerText(), /Dinner \(Example\)/);
    assert.match(await reading.innerText(), /Call on Friday/);
    assert.equal(await active.locator(".household-details-form").count(), 0);
    await capture("reading", active);
    await pencil.click();
    const editor = page.locator("dialog.household-details-dialog");
    const sections = editor.locator(".household-edit-section > summary");
    assert.deepEqual(await sections.allTextContents(), ["Grouping", "Household", "Additional details", "Invitations"]);
    assert.deepEqual(await sections.evaluateAll(rows => rows.map(row => row.parentElement.open)), [false, true, false, true]);
    const removeActive = editor.getByRole("button", { name: "Delete household", exact: true });
    const dialog = page.locator("dialog.household-delete");
    const confirm = dialog.getByRole("button", { name: "Delete household and guests", exact: true });
    const close = dialog.getByRole("button", { name: "Close", exact: true });
    assert.ok(await removeActive.isEnabled());
    assert.ok(await editor.locator(".household-form-footer").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await capture("editor", editor);
    await page.evaluate(() => { window.blocked = true; });
    await removeActive.click();
    await close.waitFor();
    assert.match(await dialog.innerText(), /Photos/);
    assert.doesNotMatch(await dialog.innerText(), /stay archived/);
    assert.equal(await confirm.count(), 0);
    await close.click();
    await page.evaluate(() => { window.blocked = false; });
    await removeActive.click();
    await confirm.waitFor();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.ok(await removeActive.evaluate(node => node === document.activeElement));
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    await sections.nth(2).click();
    await page.evaluate(() => { window.delayReview = true; });
    await removeActive.click();
    await page.waitForFunction(() => !!window.releaseReview);
    const notes = editor.getByLabel("Household notes", { exact: true });
    await notes.fill("Draft");
    await page.evaluate(() => { window.delayReview = false; window.releaseReview(); });
    assert.equal(await dialog.count(), 0);
    assert.ok(await editor.getByRole("button", { name: "Archive household" }).isDisabled());
    assert.ok(await removeActive.isDisabled());
    await editor.locator("[data-discard]").click();
    await editor.waitFor({ state: "detached" });
    assert.ok(await pencil.evaluate(node => node === document.activeElement));
    assert.match(await reading.innerText(), /Call on Friday/);
    await pencil.click();
    await editor.getByRole("button", { name: "Archive household" }).click();
    await page.locator("dialog.admin-confirmation [data-inline-confirm]").click();
    await editor.locator(".form-feedback[data-state=error]").waitFor();
    await editor.locator("[data-discard]").click();
    await editor.waitFor({ state: "detached" });

    await pencil.click();
    await removeActive.click();
    await confirm.click();
    await editor.waitFor({ state: "detached" });
    await page.getByRole("tab", { name: "Active (1)", exact: true }).waitFor();
    assert.equal(await active.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.writes), [
      { p_household_id: "22222222-2222-4222-8222-222222222222", p_expected_state: "checked-revision" },
    ]);
    await page.locator("#householdsArchived").click();
    assert.equal(await page.locator("#householdOrder").isVisible(), false);
    assert.equal(await page.locator("#householdAdd").isVisible(), false);
    const archived = page.locator("#archivedRows .household-history-row");
    await archived.locator(":scope > summary").click();
    assert.match(await archived.innerText(), /Taylor Example/);
    assert.equal(await archived.getByRole("button", { name: /Archive guest/ }).count(), 0);
    await capture("archived", page.locator('[data-panel="households"]'));
    const remove = archived.getByRole("button", { name: "Delete archived household" });
    await page.evaluate(() => { window.blocked = true; });
    await remove.click();
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /Invitation records/);
    assert.equal(await confirm.count(), 0);
    await close.click();
    await page.evaluate(() => { window.blocked = false; });
    await remove.click();
    await confirm.waitFor();
    assert.deepEqual(await dialog.locator("dd").allTextContents(), ["2", "1", "3"]);
    assert.equal(await dialog.locator(".household-retained").textContent(), "Issued-code reservations · 2");
    assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1));
    await capture("confirmation", dialog);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    assert.equal(await page.evaluate(() => window.writes.length), 1);
    await page.evaluate(() => { window.stale = true; });
    await remove.click();
    await confirm.click();
    await dialog.getByRole("alert").waitFor();
    assert.ok(await confirm.isDisabled());
    await close.click();
    await page.evaluate(() => { window.stale = false; });
    await remove.click();
    await confirm.click();
    await page.getByRole("tab", { name: "Deleted (2)", exact: true }).click();
    const writes = await page.evaluate(() => window.writes);
    assert.equal(writes.length, 3);
    assert.deepEqual(writes[2], { p_household_id: "33333333-3333-4333-8333-333333333333", p_expected_state: "checked-revision" });
    await page.locator("#householdSearchToggle").click();
    await page.locator("#householdSearch").fill("river");
    const log = page.locator("#deletedRows");
    await log.locator("summary").click();
    assert.match(await log.innerText(), /Example organizer/);
    assert.match(await log.innerText(), /River Example/);
    assert.equal(await log.locator("button").count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await capture("deleted", page.locator('[data-panel="households"]'));
    const previous = await page.evaluate(() => {
      window.__accessPermissions.preset = "view";
      window.__accessPermissions.sections.households = "view";
      return window.deletedReads;
    });
    await refreshFixture(page);
    await page.waitForFunction(() => document.querySelector("#householdsDeleted").disabled);
    assert.equal(await page.evaluate(() => window.deletedReads), previous);
    assert.equal(await log.textContent(), "");
    assert.equal(await page.locator("#householdsActive").getAttribute("aria-selected"), "true");
    assert.equal(await page.locator("#householdOrder").isVisible(), false);
    assert.equal(await page.locator("#householdAdd").isVisible(), false);
    await page.locator("#expandHouseholds").click();
    assert.equal(await page.locator("#householdRows [data-add-guest]:visible").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS", engine.name(), width, "read-only summary, guest and household editors, discard, archive, delete preview, blockers, cancel, stale retry and history permissions");
  } finally { await browser.close(); }
}
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await check(chromium, 1200);
    await check(webkit, 390);
  } finally { server.close(); cleanup(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
