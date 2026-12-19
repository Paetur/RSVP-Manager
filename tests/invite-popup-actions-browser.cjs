// One household at a time. Even with copied website assets, the SDK, config
// and clipboard are synthetic and the page cannot reach a live backend.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture, ensureInviteSelection } = require("./helpers/admin-toolbar.cjs");
const { expandInvitedHousehold, openHouseholdPopup, closeHouseholdPopup } = require("./helpers/household-popups.cjs");

const root = path.resolve(process.env.RSVP_INVITE_ASSETS_ROOT || process.cwd());
const { server, mock, extra } = createFoodHarness("invite-popup-actions", { root });
const seed = `
fixtures.event_settings[0].is_published = true;
const target = fixtures.households.find(h => h.id === h2);
const contact = fixtures.guests.find(g => g.household_id === h2 && !g.is_child);
Object.assign(target, { language: "en", primary_guest_id: contact.id });
Object.assign(contact, { email: "alex@example.invalid", preferred_contact_method: "email" });
fixtures.guests.push({ id: crypto.randomUUID(), first_name: "Other", last_name: "Example", household_id: h3 });
const template = {
  id: crypto.randomUUID(), revision: "example-revision", name: "Dinner invitation",
  channels: ["email"], language_tags: ["en"],
  versions: { en: { language_code: "en", subject: "Dinner", body: "Hello {household_name} {invitation_link}" } }
};
const templates = [template];
Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.__copied = text; } } });
window.__attempts = [];
const popupRpc = client.rpc;
client.rpc = async (name, args) => {
  if (name === "admin_record_delivery_sent") {
    window.__attempts.push(args);
    if (window.__attempts.length === 1) {
      await new Promise(resolve => { window.__resume = resolve; });
      return { error: { message: "Synthetic failure" } };
    }
  }
  const result = await popupRpc(name, args);
  if (name === "admin_load_data") {
    result.data.invitationTemplates = templates;
    result.data = structuredClone(result.data);
  }
  if (name === "admin_save_delivery") {
    const q = fixtures.invitation_send_queue.find(row => row.id === result.data);
    if (!args.p_id) q.recipient_snapshot = ["messages", "whatsapp", "sms"].includes(q.channel)
      ? { contact_name: "Alex", contact_type: "phone", contact_value: contact.mobile }
      : { contact_name: "Alex", contact_type: "email", contact_value: contact.email };
    if (q.status === "ready") q.invitation_code_snapshot = target.invite_code;
  }
  return result;
};`;

const pickerSeed = `
Object.assign(contact, { mobile: "+12025550123", preferred_contact_method: "whatsapp" });
template.channels.push("whatsapp");
const alternate = {
  id: crypto.randomUUID(), revision: "original-revision", name: "Alternate invitation",
  channels: ["whatsapp"], language_tags: ["en", "fo"],
  versions: { en: { language_code: "en", body: "First version for {household_name} {invitation_link}" } }
};
templates.push(alternate,
  { ...template, id: crypto.randomUUID(), name: "Email invitation", channels: ["email"] },
  { ...template, id: crypto.randomUUID(), name: "German invitation", language_tags: ["de"] });
const pickerRpc = client.rpc;
window.__draftRequests = [];
client.rpc = async (name, args) => {
  if (name === "admin_save_delivery") {
    window.__draftRequests.push(structuredClone(args));
    // The template changed after the picker opened. The server rejects the stale revision.
    if (window.__draftRequests.length === 1) {
      alternate.revision = "updated-revision";
      alternate.versions.en.body = "Updated invitation for {household_name} {invitation_link}";
      return { data: null, error: null };
    }
  }
  return pickerRpc(name, args);
};`;

async function setup(browser, width, scenario = "") {
  const page = await browser.newPage({ viewport: { width, height: 850 }, hasTouch: width < 512 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
  await routeSyntheticSdk(page, [mock, extra, seed, scenario].join("\n"));
  await page.route(/\/js\/config(?:\.production)?\.js(?:\?|$)/, route => route.fulfill({
    contentType: "text/javascript",
    body: 'window.RSVP_CONFIG={supabaseUrl:"https://synthetic.invalid",supabaseKey:"sb_publishable_synthetic"};',
  }));
  await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
  await page.locator("#inviteRows [data-invite-household]").first().waitFor();
  return { page, errors };
}

async function exercisePicker(browser, width) {
  const { page, errors } = await setup(browser, width, pickerSeed);
  const [id, other, templateId] = await page.evaluate(() => [h2, h3, alternate.id]);
  await ensureInviteSelection(page);
  await page.locator('[data-bulk-select="' + other + '"]').check();
  const row = page.locator('[data-invite-household="' + id + '"]');
  const popup = await openHouseholdPopup(page, row, "invitation");
  const makeDraft = popup.locator('[data-invite-action="draft"]');
  const picker = page.getByRole("dialog", { name: "Invitation templates", exact: true });
  const option = name => picker.getByRole("button", { name, exact: true });
  const requests = () => page.evaluate(() => window.__draftRequests);

  await makeDraft.press("Enter");
  await option("Dinner invitation").waitFor();
  await option("Alternate invitation").waitFor();
  assert.equal(await option("Email invitation").count(), 0);
  assert.equal(await option("German invitation").count(), 0);
  assert.ok(await picker.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1 &&
    dialog.getBoundingClientRect().width <= innerWidth + 1), "template picker fits the viewport");
  if (process.env.RSVP_INVITE_ACTION_SHOTS) await picker.screenshot({
    path: path.join(process.env.RSVP_INVITE_ACTION_SHOTS, "invite-templates-" + width + ".png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  await makeDraft.and(page.locator(":focus")).waitFor();
  await makeDraft.click();
  await option("Cancel").click();
  await picker.waitFor({ state: "hidden" });
  await makeDraft.and(page.locator(":focus")).waitFor();
  assert.deepEqual(await requests(), [], "opening and cancelling never create a draft");

  await makeDraft.click();
  await option("Alternate invitation").click();
  await picker.waitFor({ state: "hidden" });
  await popup.getByText("Changed. Try again.", { exact: true }).waitFor();
  assert.equal((await requests()).length, 1, "a stale selection is not retried automatically");
  assert.equal(await page.evaluate(() => fixtures.invitation_send_queue.length), 0);
  await makeDraft.click();
  await option("Alternate invitation").press("Enter");
  await picker.waitFor({ state: "hidden" });
  await popup.locator('[data-invite-action="ready"]:enabled').waitFor();
  const attempts = await requests();
  assert.deepEqual(attempts.map(a => a.p_values.template_revision), ["original-revision", "updated-revision"]);
  for (const { p_household_id, p_id, p_values } of attempts) {
    assert.equal(p_household_id, id);
    assert.equal(p_id, null);
    assert.equal(p_values.channel, "whatsapp");
    assert.equal(p_values.template_id, templateId);
    assert.equal(p_values.template_selected, true);
    assert.equal(p_values.only_if_missing, true);
    assert.equal(p_values.status, "draft");
  }
  const records = await page.evaluate(() => fixtures.invitation_send_queue);
  assert.equal(records.length, 1);
  assert.match(records[0].message_body, /^Updated invitation for Example child /);
  assert.equal(await page.evaluate(() => window.__attempts.length), 0, "choosing a template never records a send");
  assert.deepEqual(errors, []);
  await page.close();
}

async function exerciseFormats(browser, width) {
  const { page, errors } = await setup(browser, width, `
    Object.assign(contact, { mobile: "+12025550123", preferred_contact_method: "whatsapp" });
    target.invitation_method = "sms";
    template.channels = ["whatsapp", "messages", "sms"];
    Object.assign(template.versions.en, {
      options: ["message", "shortMessage"], body: "Full {invitation_link}", short_body: "Short {invitation_link}"
    });
  `);
  const id = await page.evaluate(() => h2);
  const row = page.locator('[data-invite-household="' + id + '"]');
  const popup = await openHouseholdPopup(page, row, "invitation");
  const formats = popup.locator(".invitation-formats");
  assert.deepEqual(await formats.locator("strong").allTextContents(), ["Photo & Text", "Text-Only", "Email"]);
  assert.equal(await formats.locator("input:checked").inputValue(), "sms");
  const draft = popup.locator('[data-invite-action="draft"]');
  await formats.getByRole("radio", { name: /Email/ }).check();
  assert.ok(await draft.isDisabled(), "no Email template");
  await formats.getByRole("radio", { name: /Photo & Text/ }).check();
  assert.equal(await formats.getByLabel("Use WhatsApp").isChecked(), false);
  assert.ok(await popup.getByText(/12025550123/).isVisible());
  await draft.click();
  await popup.locator('[data-invite-action-state]').filter({hasText:/^Draft$/}).waitFor();
  const result = await page.evaluate(() => ({
    saved: window.__calls.find(c => c.name === "admin_save_delivery").args.p_values,
    household: target.invitation_method, guest: contact.preferred_contact_method,
  }));
  assert.equal(result.household, "sms");
  assert.equal(result.guest, "whatsapp");
  assert.equal(result.saved.format_override, true);
  assert.equal(result.saved.channel, "messages");
  assert.match(result.saved.message_body, /^Full /);
  assert.equal(result.saved.template_selected, undefined, "two matching tags still mean one template");
  assert.deepEqual(errors, []);
  await page.close();
}

async function exercise(browser, width) {
  const { page, errors } = await setup(browser, width);
  const [id, other] = await page.evaluate(() => [h2, h3]);
  const row = page.locator('[data-invite-household="' + id + '"]');
  const otherRow = page.locator('[data-invite-household="' + other + '"]');
  const otherSelection = page.locator('[data-bulk-select="' + other + '"]');
  const expand = await expandInvitedHousehold(row);
  const household = expand.locator('[data-expanded-popup-action="household"]');
  await household.press("Enter");
  const editor = page.locator("dialog.household-details-dialog[open]");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await household.and(page.locator(":focus")).waitFor();

  const open = () => openHouseholdPopup(page, row, "invitation");
  const popup = await openHouseholdPopup(page, otherRow, "invitation");
  const bar = popup.locator("[data-invite-actions]");
  const action = key => bar.locator('[data-invite-action="' + key + '"]');
  const enabled = key => action(key).and(page.locator(":enabled"));
  const unavailable = async key => assert.equal(await enabled(key).isVisible(), false, key + " unavailable");
  async function checkLayout(state) {
    const labels = { new: "No draft", draft: "Draft", ready: "Ready", sent: "Sent", reminder: "Sent" };
    assert.equal(await bar.locator("[data-invite-action-state]").textContent(), labels[state]);
    assert.ok(await popup.evaluate(dialog => [document.documentElement, dialog, dialog.querySelector("[data-invite-actions]")]
      .every(node => node.scrollWidth <= node.clientWidth + 1)), "dialog and actions fit the viewport");
    if (process.env.RSVP_INVITE_ACTION_SHOTS) await popup.screenshot({
      path: path.join(process.env.RSVP_INVITE_ACTION_SHOTS, "invite-" + state + "-" + width + ".png"),
      animations: "disabled",
    });
  }
  async function reloadWith(change) {
    await closeHouseholdPopup(popup);
    await page.evaluate(change);
    await refreshFixture(page);
    await page.waitForFunction(() => !document.getElementById("refreshButton").disabled);
    await open();
  }

  await unavailable("draft");
  await bar.getByText(/No matching entries/).waitFor();
  await closeHouseholdPopup(popup);
  await open();
  await enabled("draft").waitFor();
  assert.equal(await page.locator("#inviteSelectionToggle").getAttribute("aria-pressed"), "false");
  await unavailable("sent");
  await checkLayout("new");
  await action("draft").press("Enter");
  await enabled("ready").waitFor();
  await checkLayout("draft");
  const created = await page.evaluate(() => window.__calls.find(c => c.name === "admin_save_delivery").args);
  assert.equal(created.p_household_id, id);
  assert.equal(created.p_values.only_if_missing, true);
  assert.equal(created.p_values.template_selected, undefined, "one match uses automatic draft creation");
  assert.equal(created.p_values.template_revision, "example-revision");
  await unavailable("sent");
  await reloadWith(() => { fixtures.event_settings[0].is_published = false; });
  await unavailable("ready");
  await unavailable("sent");
  await reloadWith(() => {
    fixtures.event_settings[0].is_published = true;
    window.__accessPermissions.preset = "custom";
    window.__accessPermissions.sections.households = "view";
    window.__accessPermissions.sendInvites = false;
  });
  assert.equal(await household.count(), 0, "published Household still requires edit access");
  await unavailable("ready");
  await unavailable("sent");
  await reloadWith(() => { window.__accessPermissions.sendInvites = true; });
  await enabled("ready").click();
  await enabled("copy").waitFor();
  await checkLayout("ready");

  // Mark sent must leave unsaved edits in place without recording a send.
  const current = popup.locator('[data-invite-delivery-submenu="current"]');
  if (!await current.evaluate(node => node.open)) await current.locator(":scope > summary").click();
  const record = current.locator("[data-primary-delivery]");
  await record.getByText("Edit delivery", { exact: true }).click();
  const form = record.locator("details form").first();
  await form.locator(".delivery-customize > summary").click();
  const body = form.getByLabel("Message text", { exact: true });
  await body.fill("Synthetic unsaved changes");
  await enabled("sent").click();
  await bar.getByText(/Unsaved changes/).waitFor();
  assert.equal(await body.inputValue(), "Synthetic unsaved changes");
  assert.equal(await page.evaluate(() => window.__attempts.length), 0);
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await enabled("draft").click();
  await enabled("ready").waitFor();
  assert.equal(await page.evaluate(() => fixtures.invitation_send_queue[0].status), "draft");
  await closeHouseholdPopup(popup);

  // A selection outside the dialog must never become the target of a popup write.
  await ensureInviteSelection(page);
  await otherSelection.check();
  await open();
  await enabled("ready").click();
  await enabled("copy").click();
  await page.waitForFunction(() => window.__copied);
  const [ready] = await page.evaluate(() => fixtures.invitation_send_queue);
  assert.equal(await page.evaluate(() => window.__copied), ready.message_body);
  assert.match(ready.message_body, /Hello Example child .*EFGHJKLM/);
  assert.equal(await page.evaluate(() => window.__attempts.length), 0, "copying never records a send");
  await reloadWith(() => { target.invite_code = "QRSTUVWX"; });
  await unavailable("sent");
  await unavailable("copy");
  await reloadWith(() => { target.invite_code = "EFGHJKLM"; });
  assert.ok(await otherSelection.isChecked());
  await enabled("sent").click();
  await page.waitForFunction(() => !!window.__resume);
  await unavailable("sent");
  if (await popup.isVisible()) await closeHouseholdPopup(popup);
  await row.locator('[data-invite-send-state="pending"]').waitFor();
  assert.ok(await otherSelection.isChecked(), "a recording does not clear other households");
  await otherSelection.uncheck();
  await page.evaluate(() => window.__resume());
  await row.locator("[data-retry-mark-sent]").waitFor();
  await open();
  assert.equal(await bar.locator("[data-invite-action-state]").textContent(), "Retry");
  await enabled("retry").click();
  await enabled("reminder").waitFor();
  await unavailable("sent");
  await checkLayout("sent");
  await reloadWith(() => {
    contact.mobile = "+12025550143";
    target.invitation_method = "messages";
  });
  await action("reminder").click();
  const reminder = popup.locator('form[data-form-key*=":reminder:"]');
  assert.equal(await reminder.getByLabel("Invitation format", { exact: true }).inputValue(), "messages");
  assert.equal(await reminder.getByLabel("Use WhatsApp").isChecked(), false);
  assert.ok(await reminder.getByText(/12025550143/).isVisible());
  const message = reminder.getByLabel("Message text", { exact: true });
  await message.waitFor();
  assert.match(await message.inputValue(), /EFGHJKLM/);
  await checkLayout("reminder");
  const result = await page.evaluate(() => ({
    attempts: window.__attempts.map(a => [a.p_queue_id, a.p_expected_revision]),
    deliveries: fixtures.invitation_deliveries.map(d => d.queue_id),
    records: fixtures.invitation_send_queue.map(q => [q.household_id, q.status]),
  }));
  assert.deepEqual(result.attempts, [[ready.id, ready.revision], [ready.id, ready.revision]]);
  assert.deepEqual(result.deliveries, [ready.id]);
  assert.deepEqual(result.records, [[id, "sent"]], "opening a reminder preserves the sent item");
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  const requested = process.env.RSVP_TEST_BROWSER;
  if (requested) assert.ok(["chromium", "webkit"].includes(requested), "Use chromium or webkit");
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    for (const [engine, width] of [[chromium, 1160], [webkit, 320]]) {
      if (requested && requested !== engine.name()) continue;
      const browser = await engine.launch();
      try {
        await exercisePicker(browser, width);
        await exerciseFormats(browser, width);
        await exercise(browser, width);
      } finally { await browser.close(); }
      console.log("PASS", engine.name(), width, "template selection, stale draft recovery, single invitation, unsaved edits, copy, background retry, reminder and permissions.");
    }
  } finally { server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
