// Exercise the real list and selection controller with synthetic households only.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const { server, mock, extra } = createFoodHarness("invites-views", { root: process.env.RSVP_TEST_SITE_ROOT });

const seed = `
Object.assign(fixtures.event_settings[0], { food_enabled: true, food_stage: "interest" });
fixtures.households = [];
fixtures.guests = [];
fixtures.household_session_defaults = [];
for (const [name, visits, status, replied, day] of [
  ["Aster", 0, "sent", false, 10],
  ["Berg", 2, "sent", false, 14],
  ["Clarke", 1, "sent", true, 12],
  ["Dahl", 0, "ready", false, 11],
]) {
  const id = crypto.randomUUID(), guest = crypto.randomUUID(), stamp = "2026-11-" + day + "T10:12:00Z";
  const code = "MNPQRS" + day;
  fixtures.households.push({
    id, household_name: name, invite_code: code, primary_guest_id: guest, language: "en",
    planning_group_id: "group_a", relation_group_id: cat2, rsvp_state: replied ? "locked" : "open",
    visit_count: visits, last_visited_at: visits ? stamp : null, food_interest: replied ? true : null,
  });
  fixtures.guests.push({ id: guest, household_id: id, first_name: "Robin", last_name: name });
  fixtures.household_session_defaults.push({ household_id: id, session_id: s1, is_invited: true });
  if (replied) fixtures.guest_session_responses.push({ guest_id: guest, session_id: s1, rsvp_status: "attending" });
  fixtures.invitation_send_queue.push({
    id: crypto.randomUUID(), household_id: id, channel: "email", status, created_at: stamp, updated_at: stamp,
    revision: 1, invitation_code_snapshot: code, message_body: "Synthetic invitation",
    recipient_snapshot: { contact_name: "Robin " + name, contact_value: name + "@example.invalid", contact_type: "email" },
  });
}`;

async function exercise(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 950 }, hasTouch: width < 512 });
  const errors = [];
  page.setDefaultTimeout(7000);
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
  await routeSyntheticSdk(page, [mock, extra, seed].join("\n"));
  for (const config of ["config.production.js", "config.js"]) {
    await page.route("**/js/" + config + "*", route => route.fulfill({
      contentType: "text/javascript",
      body: 'window.RSVP_CONFIG={supabaseUrl:"https://fixture.supabase.invalid",supabaseKey:"sb_publishable_synthetic"};',
    }));
  }
  await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
  const rows = page.locator("#inviteRows");
  const names = () => rows.locator(".invite-compact-name").allTextContents();
  const tab = key => page.locator("[data-invite-view=" + key + "]");
  const quick = key => page.locator("[data-invite-quick=" + key + "]");
  const remove = key => page.locator("[data-invite-remove=" + key + "]");
  const columns = () => rows.locator('.invite-overview-heading [data-invite-column]:not([data-invite-column="selection"])')
    .evaluateAll(labels => labels.map(label => label.dataset.inviteColumn));
  const viewMenu = page.locator("#inviteOrderMenus > details#inviteView");
  const fields = viewMenu.locator("#inviteShownFieldsHost");
  const group = page.locator("details#inviteQuickGrouping");
  const sort = page.locator("details#inviteSort");
  const summary = menu => menu.locator(":scope > summary");
  const selectedValue = async (menu, expected) => {
    const value = summary(menu).locator("strong");
    assert.ok(await value.isVisible(), "the current choice is visible with the menu closed");
    const checked = await menu.locator("input:checked").evaluate(input => input.labels[0].textContent);
    if (expected) assert.equal(checked, expected);
    assert.equal(await value.textContent(), checked, "the summary matches the checked option");
    return checked;
  };
  const openMenu = async menu => {
    await summary(menu).click();
    const popup = menu.locator(".template-choice-menu");
    assert.ok(await popup.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1;
    }), "open menu fits the viewport at " + width + "px");
    if (width >= 1024 && menu !== viewMenu) {
      const wrapped = await popup.locator("label").evaluateAll(labels => labels.filter(label => {
        const text = document.createRange();
        text.selectNodeContents(label.querySelector("span").lastChild);
        return text.getClientRects().length !== 1;
      }).map(label => label.textContent));
      assert.deepEqual(wrapped, [], "desktop menu labels stay on one line");
    }
  };
  const choose = async (menu, label) => {
    await openMenu(menu);
    await menu.getByRole("radio", { name: label, exact: true }).click();
    assert.equal(await menu.evaluate(node => node.open), false, label + " closes the menu");
    assert.equal(await summary(menu).evaluate(node => node === document.activeElement), true,
      "choosing " + label + " returns focus to the menu summary");
    await selectedValue(menu, label);
  };
  const search = page.locator("#inviteSearch");
  const filters = page.locator("#inviteFiltersPanel");
  const more = page.locator("#inviteMoreFilters");
  const exportRows = async () => {
    const [download] = await Promise.all([
      page.waitForEvent("download"), page.locator("[data-bulk-export]").click(),
    ]);
    assert.equal(download.suggestedFilename(), "rsvp-responses.csv");
    return (await fs.readFile(await download.path(), "utf8")).trim().split(/\r?\n/);
  };
  const checkLayout = async () => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 &&
      [...document.querySelectorAll("#inviteRows .invite-household > summary, .invite-box-heading, #inviteOrderMenus summary")]
        .every(row => row.scrollWidth <= row.clientWidth + 1)), true, "Invites fits at " + width + "px");
  };
  const changeView = async key => {
    await tab(key).click();
    assert.equal(await rows.getAttribute("data-view"), key);
    assert.equal(await page.locator('[data-invite-view][aria-selected="true"]').count(), 1);
    assert.equal(await tab(key).getAttribute("aria-selected"), "true");
    assert.equal(await summary(group).isVisible(), true);
    assert.equal(await summary(sort).isVisible(), true);
    assert.equal(await summary(viewMenu).isVisible(), true);
    assert.equal(await fields.isVisible(), false, "the field menu stays closed after switching views");
    await checkLayout();
  };
  await rows.locator(".invite-household").first().waitFor();
  const initialCalls = await page.evaluate(() => window.__calls.length);
  assert.equal(await tab("combined").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("#statsGrid").isVisible(), false, "Overview starts compact");
  assert.equal(await search.isVisible(), false);
  assert.equal(await summary(group).locator(".filter-choice-label").textContent(), "Group by");
  assert.equal(await summary(sort).locator(".filter-choice-label").textContent(), "Sort by");
  await selectedValue(group, "Relational");
  await selectedValue(sort, "Default");
  assert.equal((await summary(viewMenu).innerText()).trim(), "View");
  assert.equal(await page.locator("#inviteOptionsPanel, [name=inviteQuickRowLayout], #inviteView input[type=radio]").count(), 0,
    "View offers fields for the current saved layout without an inline panel or profile switcher");
  assert.equal((await more.innerText()).trim(), width < 512 ? "More" : "Filters");
  await tab("combined").press("ArrowRight");
  assert.equal(await tab("delivery").evaluate(node => document.activeElement === node), true);
  await tab("delivery").press("Home");
  assert.equal(await rows.getAttribute("data-view"), "combined", "keyboard navigation changes the list");
  await checkLayout();
  await more.click();
  assert.equal(await filters.isVisible(), true, "additional filters open independently of Overview");
  await checkLayout();
  await filters.locator('[data-invite-facet="delivery"]').selectOption("ready");
  assert.deepEqual(await names(), ["Dahl"]);
  await filters.locator("[data-invite-done]").click();
  assert.equal(await filters.isVisible(), false);
  assert.deepEqual(await names(), ["Dahl"]);
  await page.locator("#inviteOverviewToggle").click();
  const readyStatus = page.locator('#inviteOverviewCounts [data-invite-filter="ready"]');
  assert.equal(await readyStatus.getAttribute("aria-pressed"), "true", "toolbar and Overview use the same filter");
  await readyStatus.click();
  await page.locator("#inviteOverviewToggle").click();
  assert.equal((await names()).length, 4);

  await quick("seen").click();
  assert.deepEqual((await names()).sort(), ["Berg", "Clarke"]);
  assert.equal(await quick("awaiting").locator("b").textContent(), "1", "waiting count respects seen");
  await quick("awaiting").click();
  assert.deepEqual(await names(), ["Berg"], "waiting intersects visits");
  await page.locator("#inviteSelectionToggle").click();
  const followUp = rows.locator("[data-bulk-select]");
  await followUp.check();
  await changeView("delivery");
  assert.equal(await followUp.isChecked(), true);
  assert.deepEqual(await names(), ["Berg"]);
  assert.equal(await page.locator("[data-bulk-mark-sent]").isDisabled(), true, "selecting a sent household cannot record it again");
  assert.deepEqual(await columns(), width < 512 ? ["identity", "delivery", "visits"] :
    ["identity", "recipient", "serviceInfo", "delivery", "visits", "activity"]);
  assert.match(await rows.innerText(), /Robin Berg/);
  assert.match(await rows.locator(".invite-visits").innerText(), /Seen \(2\)/);
  assert.equal(await rows.locator(".invite-activity time").getAttribute("datetime"), "2026-11-14T10:12:00Z");
  await openMenu(viewMenu);
  const activity = fields.locator('[data-value="activity"]');
  assert.equal(await activity.getAttribute("aria-pressed"), "true");
  await activity.click();
  assert.equal(await activity.getAttribute("aria-pressed"), "false");
  assert.equal(await fields.isVisible(), true, "choosing a field keeps View open");
  assert.equal(await rows.locator(".invite-activity").count(), 0);
  await activity.press("Escape");
  assert.equal(await fields.isVisible(), false);
  assert.equal(await summary(viewMenu).evaluate(node => node === document.activeElement), true);
  await changeView("responses");
  await openMenu(viewMenu);
  assert.equal(await activity.count(), 0, "delivery choices are absent in Responses");
  assert.equal(await fields.locator('[data-value="food"]').isVisible(), true);
  await page.locator(".invite-heading-title h2").click();
  assert.equal(await fields.isVisible(), false, "clicking outside closes View");
  assert.deepEqual(await names(), ["Berg"]);
  assert.equal(await followUp.isChecked(), true, "a sent household can be selected for follow-up");
  assert.equal(await page.locator("[data-bulk-export]").isEnabled(), true);
  const exported = await exportRows();
  assert.equal(exported.length, 2, "CSV contains a header and only the selected visible household");
  assert.match(exported[0], /"Food"/);
  assert.match(exported[1], /^"Berg","Waiting","0","0","1","Food pending"$/);
  assert.equal(await page.locator("#bulkInvitesHost").getByRole("button", {
    name: /Make draft|Make invitation|Mark sent/,
  }).count(), 0, "Responses omits delivery operations");
  assert.deepEqual(await columns(), width < 512 ? ["identity", "reply", "food"] :
    ["identity", "reply", "attending", "declined", "pending", "food", "notes"]);
  assert.match(await rows.innerText(), /Food/);
  assert.equal(await rows.locator(".invite-household > summary .invite-overview-delivery").count(), 0);
  await page.locator("#inviteSelectionToggle").click();
  await remove("seen").click();
  assert.deepEqual((await names()).sort(), ["Aster", "Berg"], "removing one chip retains the other filter");
  assert.equal(await remove("awaiting").isVisible(), true);
  await page.locator("#inviteSearchToggle").click();
  await search.fill("Robin Aster");
  await changeView("combined");
  assert.deepEqual(await names(), ["Aster"]);
  assert.equal(await search.inputValue(), "Robin Aster");
  await remove("search").click();
  assert.equal(await search.inputValue(), "");
  assert.deepEqual((await names()).sort(), ["Aster", "Berg"]);
  await page.locator(".invite-clear-filters").click();
  assert.equal((await names()).length, 4);
  assert.equal(await quick("all").getAttribute("aria-pressed"), "true");
  await changeView("delivery");
  assert.equal(await rows.locator(".invite-activity").count(), 0, "temporary field choices belong to their view");
  assert.equal(await activity.getAttribute("aria-pressed"), "false");
  await changeView("combined");
  await openMenu(viewMenu);

  await openMenu(group);
  assert.equal(await fields.isVisible(), false, "opening Group by closes View");
  assert.equal(await group.getByRole("radio", { name: "Relational" }).isChecked(), true);
  await openMenu(sort);
  assert.equal(await group.evaluate(node => node.open), false, "only one menu opens at a time");
  await sort.getByRole("radio", { name: "Default" }).press("Escape");
  assert.equal(await sort.evaluate(node => node.open), false);
  assert.equal(await summary(sort).evaluate(node => node === document.activeElement), true);
  await openMenu(group);
  await page.locator(".invite-heading-title h2").click();
  assert.equal(await group.evaluate(node => node.open), false, "clicking outside dismisses Group by");
  await choose(group, "None");
  assert.equal(await rows.locator(".invite-overview-group").count(), 0);
  await choose(sort, "Descending");
  assert.deepEqual(await names(), ["Dahl", "Clarke", "Berg", "Aster"]);
  await changeView("delivery");
  await selectedValue(group, "None");
  await selectedValue(sort, "Descending");
  assert.deepEqual(await names(), ["Dahl", "Clarke", "Berg", "Aster"]);
  await changeView("combined");
  await choose(sort, "Default");
  assert.deepEqual(await names(), ["Aster", "Berg", "Clarke", "Dahl"]);
  await choose(sort, "Last activity");
  assert.equal((await names())[0], "Berg", "latest activity determines order");
  await choose(sort, "Ascending");
  assert.deepEqual(await names(), ["Aster", "Berg", "Clarke", "Dahl"]);
  await choose(group, "Relational");
  await page.locator("#inviteSelectionToggle").click();
  const ready = rows.locator(".invite-household").filter({ hasText: "Dahl" }).locator("[data-bulk-select]");
  await ready.check();
  for (const view of ["delivery", "responses", "combined"]) {
    await changeView(view);
    await selectedValue(group, "Relational");
    await selectedValue(sort, "Ascending");
    assert.equal(await ready.isChecked(), true, "switching columns retains selection");
    assert.equal(await rows.locator("[data-bulk-select]:checked").count(), 1);
  }
  await quick("seen").click();
  await quick("all").click();
  assert.equal(await ready.isChecked(), false, "hidden rows leave the bulk action scope");
  await page.locator("#inviteSelectionToggle").click();
  await changeView("responses");
  await more.click();
  await filters.locator('[data-invite-facet="food"]').selectOption("food-confirmed");
  await filters.locator("[data-invite-done]").click();
  assert.deepEqual(await names(), ["Clarke"], "only the household with a recorded food answer is returned");
  if (width < 512) assert.match(await rows.locator(".invite-attendance").innerText(), /1 Yes/);
  else assert.equal(await rows.locator('summary [data-invite-column="attending"]').innerText(), "1");
  if (width === 1366) {
    // Keep the confirmed filter active as the event gains independent menus.
    await page.evaluate(() => {
      const before = client.rpc;
      client.rpc = async (...args) => {
        const result = await before(...args);
        if (args[0] !== "admin_load_data" || !result.data) return result;
        client.rpc = before;
        const data = structuredClone(result.data);
        const meal = data.sessions[0], extra = crypto.randomUUID();
        meal.food_mode = "separate";
        data.sessions.push({ ...meal, id: extra, name: "Brunch" });
        const [aster, clarke] = ["Aster", "Clarke"].map(name => data.households.find(h => h.household_name === name));
        // The old shared answer cannot complete Clarke’s unconfirmed brunch.
        data.defaults.push({ household_id: clarke.id, session_id: extra, is_invited: true });
        data.sessionFood = [aster, clarke].map(h => ({
          household_id: h.id, session_id: meal.id, interest: true, enabled: true,
          confirmed_at: "2030-01-01", claims: { salad: { quantity: 2 } },
        }));
        data.settings.food_stage = "selection";
        data.households.forEach(h => h.food = true);
        return { ...result, data };
      };
    });
    await refreshFixture(page);
    await page.waitForFunction(() => !document.getElementById("refreshButton").disabled);
    assert.deepEqual(await names(), ["Aster"], "Food confirmed requires every assigned menu");
    assert.match(await rows.locator('summary [data-invite-column="food"]').innerText(), /2/);
  }
  await page.evaluate(() => {
    window.__accessPermissions.preset = "custom";
    window.__accessPermissions.sections.food = "none";
  });
  await refreshFixture(page);
  await page.waitForFunction(() => !document.getElementById("refreshButton").disabled);
  assert.equal(await rows.getAttribute("data-view"), "responses");
  await selectedValue(sort, "Ascending");
  assert.equal((await names()).length, 4, "losing Food permission also removes its active filter");
  assert.equal(await filters.locator('[data-invite-facet="food"]').count(), 0);
  assert.doesNotMatch(await rows.innerText(), /Food/);
  assert.equal(await quick("food-pending").isVisible(), false);
  await page.locator("#inviteSelectionToggle").click();
  await rows.locator(".invite-household").filter({ hasText: "Clarke" }).locator("[data-bulk-select]").check();
  const restricted = await exportRows();
  assert.equal(restricted.length, 2);
  assert.doesNotMatch(restricted[0], /Food/);
  assert.match(restricted[1], /^"Clarke","Replied","1","0","0"$/);
  const locale = width === 320 ? "de" : width === 390 ? "fo" : "en";
  await page.evaluate(code => window.RSVP_I18N.setLanguage(code, false), locale);
  const mode = page.locator("#inviteSelectionToggle");
  for (const [label, pressed] of [["Select", false], ["Done", true]]) {
    await mode.click();
    const name = await page.evaluate(source => window.RSVP_I18N.t(source), label);
    if (locale !== "en") assert.notEqual(name, label, locale + " has a localized selection action");
    assert.equal(await mode.getAttribute("aria-label"), name);
    assert.equal(await mode.getAttribute("title"), name);
    assert.equal(await mode.getAttribute("aria-pressed"), String(pressed));
    assert.equal(await mode.innerText(), "", "the selection action is icon-only");
    assert.equal(await mode.locator('svg[aria-hidden="true"]').isVisible(), true);
    await checkLayout();
  }
  for (const [menu, english] of [[group, "Relational"], [sort, "Ascending"]]) {
    const label = await selectedValue(menu);
    if (locale !== "en") assert.notEqual(label, english, locale + " has a translated menu choice");
  }
  assert.deepEqual(await page.evaluate(start => window.__calls.slice(start).map(c => c.name).filter(name =>
    /save|delete|send|record|create|publish/.test(name)), initialCalls), [], "list controls never write event data");
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        for (const width of [1366, 390, 320]) await exercise(browser, width);
      } finally { await browser.close(); }
    }
    console.log("PASS Invites desktop + phone in Chromium and WebKit: views, filtering, search, grouping and sorting menus, selection and Food permissions.");
  } finally { await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
