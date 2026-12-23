// Published-event follow-up editors, with a synthetic SDK and no outbound requests.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { householdPopup, openHouseholdPopup, closeHouseholdPopup } = require("./helpers/household-popups.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const { server, mock, extra } = createFoodHarness("invites-followup", { root: process.env.RSVP_TEST_SITE_ROOT });

const seed = `
Object.assign(fixtures.event_settings[0], { is_published: true, food_enabled: true, food_stage: "interest" });
fixtures.households = [];
fixtures.guests = [];
fixtures.household_session_defaults = [];
for (const [name, code, food, replied] of [
  ["Aster", "MNPQRSTU", true, false],
  ["Berg", "ABCDEFGH", false, false],
  ["Clarke", "HJKLMNPQ", true, true],
]) {
  const id = crypto.randomUUID(), guest = crypto.randomUUID(), email = name + "@example.invalid";
  const submission = replied ? crypto.randomUUID() : null;
  const stamp = "2026-11-10T10:12:00Z";
  fixtures.households.push({
    id, household_name: name, invite_code: code, primary_guest_id: guest, language: "en",
    planning_group_id: "group_a", relation_group_id: cat2, rsvp_state: replied ? "locked" : "open",
    latest_rsvp_submission_id: submission, food, food_interest: replied ? false : null,
  });
  fixtures.guests.push({ id: guest, household_id: id, first_name: "Robin", last_name: name, email });
  fixtures.household_session_defaults.push({ household_id: id, session_id: s1, is_invited: true });
  if (replied) {
    fixtures.guest_session_responses.push({ guest_id: guest, session_id: s1, rsvp_status: "declined" });
    fixtures.rsvp_submissions.push({ id: submission, household_id: id, comment: "Away that weekend", submitted_at: stamp });
  }
  fixtures.invitation_send_queue.push({
    id: crypto.randomUUID(), household_id: id, channel: "email", status: "sent", created_at: stamp, updated_at: stamp,
    revision: 1, invitation_code_snapshot: code, message_body: "Synthetic original",
    recipient_snapshot: { contact_name: "Robin " + name, contact_value: email, contact_type: "email" },
  });
}
window.__followUpCalls = [];
const priorFollowUpRpc = client.rpc;
client.rpc = (name, args) => {
  window.__followUpCalls.push(name);
  return priorFollowUpRpc(name, args);
};`;

async function exercise(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, hasTouch: width < 512 });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
  await routeSyntheticSdk(page, [mock, extra, seed].join("\n"));
  for (const name of ["config.production.js", "config.js"]) {
    await page.route("**/js/" + name + "*", route => route.fulfill({
      contentType: "text/javascript",
      body: 'window.RSVP_CONFIG={supabaseUrl:"https://fixture.supabase.invalid",supabaseKey:"sb_publishable_synthetic"};',
    }));
  }
  await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
  await page.locator("[data-invite-view=responses]").click();
  const button = (host, name) => host.getByRole("button", { name, exact: true });
  const row = name => page.locator("#inviteRows .invite-household").filter({ hasText: name });
  const select = name => row(name).locator("[data-bulk-select]");
  const toolbar = page.locator("#bulkInvitesHost");
  const reminder = toolbar.locator("[data-bulk-follow-up=reminder]");
  const late = toolbar.locator("[data-bulk-follow-up=late]");
  const access = button(toolbar, "Food access");
  const invitation = householdPopup(page, "invitation"), rsvp = householdPopup(page, "rsvp");
  const original = () => page.evaluate(() => ({
    households: fixtures.households, queue: fixtures.invitation_send_queue, deliveries: fixtures.invitation_deliveries,
    submissions: fixtures.rsvp_submissions,
  }));
  await row("Clarke").waitFor();
  const before = await original();
  const firstCall = await page.evaluate(() => window.__followUpCalls.length);
  assert.doesNotMatch(await row("Clarke").innerText(), /Away that weekend/, "rows show only the comment shortcut");
  await button(row("Clarke"), "Comment · Clarke").click();
  assert.equal(await rsvp.locator(".admin-rsvp-comment p").innerText(), "Away that weekend");
  await closeHouseholdPopup(rsvp);
  await page.locator("#inviteSelectionToggle").click();
  await select("Clarke").check();
  assert.equal(await reminder.isDisabled(), true, "a replied household cannot be reminded");
  assert.equal(await late.isDisabled(), true, "a replied household cannot receive a late allowance");
  await select("Aster").check();
  await select("Berg").check();
  await reminder.click();
  assert.equal(await reminder.getAttribute("aria-expanded"), "true");
  assert.equal(await invitation.isVisible(), false, "multiple eligible households need a choice");
  assert.equal(await button(toolbar, "Clarke").count(), 0);
  await button(toolbar, "Berg").click();
  const draft = invitation.locator('form[data-form-key*=":reminder:"]');
  const message = draft.getByLabel("Message text", { exact: true });
  await draft.waitFor();
  assert.equal(await invitation.getAttribute("data-household-id"), await row("Berg").getAttribute("data-invite-household"));
  assert.match(await message.inputValue(), /ABCDEFGH/);
  assert.equal(await message.isVisible(), true, "reminder text opens ready for editing");
  await closeHouseholdPopup(invitation);
  await select("Clarke").uncheck();
  await select("Berg").uncheck();
  await reminder.click();
  await draft.waitFor();
  assert.equal(await invitation.getAttribute("data-household-id"), await row("Aster").getAttribute("data-invite-household"));
  assert.match(await message.inputValue(), /MNPQRSTU/);
  assert.equal(await message.isEditable(), true);
  await message.fill("A private draft");
  assert.equal(await draft.locator(".delivery-draft-preview .delivery-message").innerText(), "A private draft");
  await button(draft, "Cancel").click();
  await closeHouseholdPopup(invitation);

  await late.click();
  const editor = rsvp.locator(".rsvp-dialog-form");
  const future = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 16);
  await editor.locator("[data-date-entry]").fill(future.slice(0, 10));
  await editor.locator("[data-clock-part=time]").fill(future.slice(11));
  assert.equal(await rsvp.getAttribute("data-household-id"), await row("Aster").getAttribute("data-invite-household"));
  await button(editor, "Review changes").click();
  await button(editor, "Confirm").waitFor();
  await button(editor, "Back").click();
  await button(editor, "Cancel").click();
  await button(page, "Discard changes").click();
  await editor.waitFor({ state: "hidden" });
  await closeHouseholdPopup(rsvp);

  await select("Berg").check();
  await access.click();
  const roster = page.locator(".food-access-dialog");
  const names = () => roster.locator("[data-food-access-household] th").allTextContents();
  await roster.waitFor();
  assert.deepEqual((await names()).sort(), ["Aster", "Berg"]);
  await roster.locator('[data-food-access-filter="allowed"]').click();
  assert.deepEqual(await names(), ["Aster"], "changing a filter cannot expose an unselected household");
  await roster.locator('[data-food-access-filter="blocked"]').click();
  assert.deepEqual(await names(), ["Berg"]);
  await roster.getByRole("checkbox", { name: "Food access · Berg · Dinner", exact: true }).check();
  await roster.locator('[data-food-access-filter="all"]').click();
  const meals = roster.locator("[data-food-session]");
  assert.equal(await meals.count(), 2, "Only selected households have session controls");
  await roster.locator("[data-food-all-session]").uncheck();
  assert.equal(await meals.filter({ visible: true }).count(), 2);
  assert.equal(await roster.locator("[data-food-session]:checked").count(), 0);
  assert.equal(await button(roster, "Save").isEnabled(), true);
  await button(roster, "Cancel").click();
  await button(page, "Discard changes").click();
  await roster.waitFor({ state: "hidden" });
  assert.deepEqual(await original(), before, "cancel leaves the event and invitation records unchanged");
  const calls = await page.evaluate(start => window.__followUpCalls.slice(start), firstCall);
  assert.deepEqual(calls.filter(name => /save|send|record|create|authorize|set_food|update|delete/.test(name)), []);

  // The same private invitation now includes another required session.
  await page.locator("#inviteSelectionToggle").click();
  await page.evaluate(() => {
    const h = fixtures.households.find(h => h.household_name === "Clarke");
    const brunch = crypto.randomUUID();
    fixtures.event_sessions.push({ id: brunch, name: "Brunch", sort_order: 2, is_active: true, requires_rsvp: true });
    fixtures.household_session_defaults.push({ household_id: h.id, session_id: brunch, is_invited: true });
    h.rsvp_submitted_at = fixtures.rsvp_submissions[0].submitted_at;
    fixtures.guest_session_responses[0].last_submission_id = h.latest_rsvp_submission_id;
    h.rsvp_state = "open";
    h.latest_rsvp_submission_id = null;
  });
  await refreshFixture(page);
  // The row shows each session. The filter and RSVP dialog summarize the household.
  const sessions = row("Clarke").locator(".invite-overview-reply .invite-session-answer");
  await sessions.nth(1).waitFor();
  assert.deepEqual(await sessions.allTextContents(), ["1: Replied 1/1", "2: Waiting 0/1"]);
  assert.equal(await page.locator('[data-invite-filter="partial"] b').textContent(), "1");
  assert.equal(await page.locator('[data-invite-filter="replied"] b').textContent(), "0");
  assert.equal(await page.locator('[data-invite-filter="awaiting"] b').textContent(), "2");
  await page.locator("#inviteMoreFilters").click();
  const replyFilter = page.locator('[data-invite-facet="reply"]');
  await replyFilter.selectOption("partial");
  assert.equal(await page.locator("#inviteRows .invite-household").count(), 1);
  await replyFilter.selectOption("");
  await page.locator("[data-invite-done]").click();
  await openHouseholdPopup(page, row("Clarke"), "rsvp");
  assert.equal(await rsvp.locator(".invite-rsvp-state").innerText(), "Partially confirmed");
  assert.equal(await rsvp.locator(".admin-rsvp-comment p").innerText(), "Away that weekend");
  assert.match(await rsvp.locator(".rsvp-current-responses").innerText(), /Brunch\s+Pending/i);
  assert.ok(await rsvp.locator('[data-rsvp-action="late"]').isVisible());
  await closeHouseholdPopup(rsvp);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

  await page.evaluate(() => {
    window.__accessPermissions.preset = "custom";
    window.__accessPermissions.sections.invites = "view";
    window.__accessPermissions.sections.food = "none";
  });
  await refreshFixture(page);
  await page.waitForFunction(() => !document.getElementById("refreshButton").disabled);
  if (await page.locator("#inviteSelectionToggle").getAttribute("aria-pressed") !== "true")
    await page.locator("#inviteSelectionToggle").click();
  await select("Aster").check();
  assert.equal(await toolbar.locator("[data-bulk-export]").isVisible(), true);
  assert.equal(await toolbar.locator("[data-bulk-follow-up]").count(), 0, "view access cannot prepare reminders or grant late replies");
  assert.equal(await access.count(), 0, "no Food control without permission");
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    for (const [engine, width] of [[chromium, 1366], [webkit, 390]]) {
      if (process.env.RSVP_TEST_BROWSER && process.env.RSVP_TEST_BROWSER !== engine.name()) continue;
      const browser = await engine.launch();
      try {
        await exercise(browser, width);
        console.log("PASS", engine.name(), "Invites follow-up, Partially confirmed, reminders, late replies, Food access, comments and cancellation.");
      } finally { await browser.close(); }
    }
  } finally { await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
