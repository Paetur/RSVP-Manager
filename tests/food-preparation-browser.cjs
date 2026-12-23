// Real organizer UI, synthetic invitations, meal assignments and print requests.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { selectWorkTab } = require("./helpers/language-ui.cjs");

const { server, mock, extra } = createFoodHarness("food-preparation", { root: process.env.RSVP_TEST_SITE_ROOT });
const brunch = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const scenario = `
Object.assign(fixtures.event_settings[0], {food_enabled:true, food_stage:"interest"});
fixtures.event_locations = [{id:cat1, name:"Garden Room", timezone:"Europe/Berlin"}];
const dinner = fixtures.event_sessions[0];
Object.assign(dinner, {location_id:cat1, starts_at:"2027-02-20T16:00:00Z", food_mode:"event"});
const brunchId = "${brunch}";
const coffee = fixtures.food_items[2], juice = fixtures.food_items[3];
Object.assign(coffee, {quantity_needed:7, admin_comment:"Private kitchen reminder"});
Object.assign(juice, {quantity_needed:4, category:"Juices"});
for (const item of fixtures.food_items.slice(0,2)) item.venue_ids = [cat2];
fixtures.event_sessions.push(
  {...dinner, id:brunchId, name:"Brunch", sort_order:2, food_mode:"separate",
    starts_at:"2027-02-21T09:00:00Z", food_quantities:{[coffee.id]:6}},
  {...dinner, id:crypto.randomUUID(), name:"Reception", requires_rsvp:false, sort_order:3},
  {...dinner, id:crypto.randomUUID(), name:"Tour", food_mode:"none"},
  {...dinner, id:crypto.randomUUID(), name:"Retired picnic", is_active:false},
);
Object.assign(fixtures.households[1], {household_name:"Alder family", food:true});
Object.assign(fixtures.households[2], {household_name:"Pine family", food:true});
const [first, child] = fixtures.guests;
Object.assign(first, {first_name:"Avery", dietary_requirements:"Peanut allergy", notes:"Private guest note"});
Object.assign(child, {first_name:"Robin", dietary_requirements:"Gluten free"});
const other = {id:crypto.randomUUID(), household_id:h3, first_name:"Sam", language:"en"};
const excluded = {...other, id:crypto.randomUUID(), first_name:"Lee", dietary_requirements:"Excluded requirement"};
fixtures.guests.push(other, excluded);
fixtures.household_session_defaults.push(
  {household_id:h2, session_id:s1, is_invited:true},
  {household_id:h2, session_id:brunchId, is_invited:true},
  {household_id:h3, session_id:s1, is_invited:false},
);
fixtures.guest_session_overrides.push({guest_id:other.id, session_id:s1, is_invited:true});
fixtures.guest_session_responses = [
  {guest_id:first.id, session_id:s1, rsvp_status:"attending"},
  {guest_id:child.id, session_id:s1, rsvp_status:"declined"},
  {guest_id:other.id, session_id:s1, rsvp_status:"attending"},
  {guest_id:excluded.id, session_id:s1, rsvp_status:"attending"},
  {guest_id:child.id, session_id:brunchId, rsvp_status:"attending"},
];
fixtures.food_claims = [
  {food_item_id:coffee.id, household_id:h2, quantity:3},
  {food_item_id:coffee.id, household_id:h3, quantity:2},
  {food_item_id:juice.id, household_id:h2, quantity:4},
];
const prior = client.rpc;
client.rpc = async(name, args) => {
  const result = await prior(name, args);
  if (name === "admin_load_data") result.data.sessionFood = [
    {household_id:h2, session_id:brunchId, enabled:true, claims:{[coffee.id]:{quantity:1}}},
  ];
  return result;
};
window.print = () => { window.__printCalls = (window.__printCalls || 0) + 1; };
`;

async function openFood(browser, width, permissions, setup = "") {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, hasTouch: width < 700 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  if (process.env.RSVP_TEST_DARK) await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
  const access = permissions ? `
    window.__accessPermissions.preset = "custom";
    Object.assign(window.__accessPermissions.sections, ${JSON.stringify(permissions)});
  ` : "";
  await routeSyntheticSdk(page, [mock, extra, scenario, access, setup].join("\n"));
  await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
  await page.waitForFunction(() => window.__fetchCount > 0 && !document.querySelector("#adminApp").classList.contains("hidden"));
  await selectWorkTab(page, "food");
  await page.locator("#foodPreparationSection").waitFor();
  assert.equal(await page.locator("#foodCategoriesTab").getAttribute("aria-selected"), "true");
  assert.ok(await page.locator("#foodCategoriesSection > #foodPreparationSection:first-child").isVisible());
  assert.equal(await page.locator("#foodPreparationItems, #foodPreparationTab").count(), 0);
  assert.ok(await page.locator("#foodGroupsSection").isHidden() && await page.locator("#foodArchiveSection").isHidden());
  const toggle = page.locator("#foodPreparationToggle");
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.ok(await page.locator("#adminFoodStageStatus").isVisible());
  assert.ok(await page.locator("#foodPreparationOverview").isHidden());
  assert.ok(await page.locator("#foodPreparationSession").isHidden());
  if (!permissions) {
    assert.ok(await page.locator("#adminFoodAccess").isVisible());
    assert.ok(await page.locator("#adminOpenFoodChoices").isVisible());
  }
  await fits(page, page.locator("#foodPreparationSection"));
  await toggle.press("Enter");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.ok(await page.locator("#foodPreparationOverview").isVisible());
  assert.ok(await page.locator("#adminFoodStageStatus").isVisible());
  return { page, errors };
}

async function fits(page, panel) {
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
    document.documentElement.scrollWidth <= innerWidth + 1), "Kitchen view fits the viewport");
}

async function checkDraft(page) {
  await page.locator("#foodCategoriesTab").press("ArrowRight");
  await page.locator("#foodGroupsSection").waitFor();
  assert.ok(await page.locator("#foodPreparationSection").isHidden());
  await page.locator("#foodGroupsTab").press("ArrowLeft");
  assert.equal(await page.locator("#foodCategoriesTab").getAttribute("aria-selected"), "true");
  const add = page.locator("#foodItemAdd");
  await add.scrollIntoViewIfNeeded();
  await add.click();
  const draft = page.locator("#newFoodName");
  await draft.fill("Unsaved dish");
  const dialog = page.getByRole("dialog", { name: "Add item", exact: true });
  assert.ok(await dialog.isVisible());
  assert.ok(await dialog.evaluate(el => el.matches(":modal")));
  await page.locator("#cancelFoodCreate").click();
  await page.locator("#foodCreateStaging #addFoodForm").waitFor({ state: "attached" });
  assert.equal(await draft.count(), 0);
  assert.ok(await add.evaluate(el => el === document.activeElement));
}

async function checkPreparation(browser, width) {
  const { page, errors } = await openFood(browser, width);
  const panel = page.locator("#foodPreparationSection");
  const picker = page.locator("#foodPreparationSession");
  const summary = page.locator("#foodPreparationSummary");
  const diet = page.locator("#foodPreparationDiet");
  const rows = page.locator("#foodPreparationSheet article section");
  const coffee = rows.filter({ hasText: "Coffee" });
  const notes = page.locator("#foodPreparationNotes");
  const print = page.locator("#foodPreparationPrintToggle");
  const open = page.locator("#foodPreparationOpen");
  const sheet = page.locator("#foodPreparationSheet");
  assert.equal(await page.locator("#foodPrintTab").count(), 0);
  const back = page.locator("#foodCategoriesTab");
  await page.locator("#adminFoodAccess").waitFor();
  await page.locator("#adminOpenFoodChoices").waitFor();
  assert.ok(await picker.isVisible() && await summary.isVisible());
  if (width <= 540) await fits(page, page.locator("#foodWorkspaceTabs"));
  assert.ok(await panel.isVisible() && await page.locator("#foodEventMenu").isVisible());
  assert.equal(await picker.getByRole("tab").count(), 3, "Exclude inactive sessions and sessions without food");
  await picker.getByRole("tab", { name: "Dinner" }).click();
  const scope = page.locator("#foodPreparationScope");
  assert.match(await scope.innerText(), /Garden Room.*Shared event menu/s);
  assert.ok(await page.locator("#foodPreparationTitle").isHidden());
  assert.match(await summary.innerText(), /2\s*attending/);
  assert.deepEqual(await summary.locator("progress").evaluate(el => [el.value, el.max]), [1, 2]);
  assert.equal(await open.innerText(), "1 still open");
  await open.click();
  const list = page.locator("#foodPreparationDishes");
  assert.match(await list.innerText(), /Coffee\s*5 \/ 7 Pieces/);
  assert.doesNotMatch(await list.textContent(), /Private kitchen reminder|Juice|Pine family/);
  await fits(page, panel);
  if (!await diet.evaluate(el => el.open)) await diet.locator("summary").click();
  await list.waitFor({ state: "hidden" });
  assert.match(await diet.innerText(), /Peanut allergy/);
  assert.doesNotMatch(await diet.innerText(), /Gluten free|Excluded requirement|Private guest note/);
  await fits(page, panel);
  if (process.env.RSVP_TEST_ARTIFACTS) await page.locator("#foodWorkspace").screenshot({
    path: process.env.RSVP_TEST_ARTIFACTS + "/preparation-" + width + ".png",
  });
  assert.ok(!await notes.isChecked());
  assert.ok(await notes.isHidden());
  await print.click();
  await fits(page, panel);
  await notes.check();
  await notes.press("Escape");
  assert.ok(!await notes.isChecked() && await notes.isHidden());
  await print.click();
  assert.equal(await rows.count(), 0);
  await page.locator("#foodPreparationPrint").click();
  await sheet.waitFor({ state: "attached" });
  assert.equal(await rows.count(), 2, "Venue restrictions apply to the preparation list");
  const juice = rows.filter({ hasText: "Juice" });
  assert.ok(await juice.isHidden(), "Only the first kitchen category starts open");
  assert.equal(await sheet.locator(".preparation-category > button").count(), 2);
  assert.match(await coffee.innerText(), /5\s*\/\s*7/);
  assert.match(await coffee.innerText(), /2 Pieces short/);
  assert.match(await coffee.innerText(), /Alder family\s*3/);
  assert.match(await coffee.innerText(), /Pine family\s*2/);
  assert.match(await sheet.innerText(), /Pine family/);
  assert.doesNotMatch(await sheet.textContent(), /Avery|Private kitchen reminder|Private guest note|Gluten free/);
  assert.ok(await sheet.isHidden());
  assert.equal(await page.evaluate(() => window.__printCalls), 1);
  await page.emulateMedia({ media: "print" });
  assert.ok(await sheet.isVisible());
  assert.ok(await back.isHidden());
  assert.ok(await page.locator("#foodEventMenu").isHidden());
  const printed = await page.locator("body").innerText();
  for (const text of ["Coffee", "Juice", "Dinner", "Peanut allergy", "Pine family"])
    assert.ok(printed.includes(text), "Print all categories including collapsed items and the dietary summary");
  assert.doesNotMatch(printed, /Avery|Include private admin notes/);
  if (process.env.RSVP_TEST_ARTIFACTS && browser.browserType().name() === "chromium" && width > 700)
    await page.pdf({ path:process.env.RSVP_TEST_ARTIFACTS + "/food-kitchen.pdf", format:"A4" });
  assert.doesNotMatch(printed, /Private kitchen reminder|Private guest note|Open food choices/);
  await page.emulateMedia({ media: "screen" });
  assert.ok(await coffee.isHidden(), "Printing keeps the category collapsed on screen");
  await page.locator("#foodSession-" + brunch).click();
  assert.match(await scope.innerText(), /Separate menu/);
  assert.match(await summary.innerText(), /1\s*attending/);
  await open.click();
  assert.match(await list.innerText(), /Coffee\s*1 \/ 6 Pieces/);
  await print.click();
  assert.match(await diet.textContent(), /Gluten free/);
  assert.doesNotMatch(await diet.textContent(), /Peanut allergy/);
  await page.locator("#foodPreparationPrint").click();
  assert.equal(await rows.count(), 1);
  assert.match(await coffee.innerText(), /1\s*\/\s*6/);
  assert.match(await coffee.innerText(), /5 Pieces short/);
  await print.click();
  await notes.check();
  await page.locator("#foodPreparationPrint").click();
  assert.match(await sheet.innerText(), /Private kitchen reminder/);
  assert.doesNotMatch(await sheet.innerText(), /Juice|Pine family|Private guest note/);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  assert.ok(!await notes.isChecked() && await notes.isHidden());
  assert.equal(await rows.count(), 0);
  await print.click();
  await notes.check();
  const toggle = page.locator("#foodPreparationToggle");
  await toggle.click();
  assert.ok(await picker.isHidden() && await summary.isHidden());
  assert.ok(await page.locator("#adminFoodStageStatus").isVisible());
  assert.ok(!await notes.isChecked());
  await toggle.press("Space");
  assert.equal(await picker.locator("[aria-selected=true]").getAttribute("id"), "foodSession-" + brunch);
  assert.ok(await notes.isHidden());
  await print.click();
  await notes.check();
  await page.locator("#foodGroupsTab").click();
  assert.ok(!await notes.isChecked());
  assert.doesNotMatch(await sheet.textContent(), /Private kitchen reminder/);
  await back.click();
  assert.equal(await picker.locator("[aria-selected=true]").getAttribute("id"), "foodSession-" + brunch);
  await print.click();
  await notes.check();
  await picker.getByRole("tab", { name: "Reception" }).click();
  assert.ok(!await notes.isChecked(), "A new session needs an explicit opt-in before printing private notes");
  assert.ok(await page.locator("#foodPreparationPeople").isHidden(), "An information-only session has no confirmed attendance count");
  assert.ok(await diet.isHidden());
  await print.click();
  await page.locator("#foodPreparationPrint").click();
  assert.match(await coffee.innerText(), /5\s*\/\s*7/, "Return to the shared event totals");
  await back.click();
  if (width > 700) await checkDraft(page);
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkSingleSession(browser) {
  const { page, errors } = await openFood(browser, 390, null, `
    fixtures.event_sessions = [dinner, ...fixtures.event_sessions.filter(s => s.food_mode === "none")];
    for (const name_en of ["Apple tart", "Bread rolls", "Scones", "Sponge cake"])
      fixtures.food_items.push({...coffee, id:crypto.randomUUID(), name_en});
  `);
  const panel = page.locator("#foodPreparationSection");
  assert.ok(await page.locator("#foodPreparationSession").isHidden());
  assert.equal(await page.locator("#foodPreparationTitle").innerText(), "Dinner");
  assert.equal(await page.locator("#foodPreparationOpen").innerText(), "5 still open");
  await page.locator("#foodPreparationOpen").click();
  const rows = page.locator("#foodPreparationList li");
  assert.equal(await rows.count(), 3);
  await page.locator("#foodPreparationNext").click();
  assert.equal(await rows.count(), 2);
  assert.equal(await page.locator("#foodPreparationRange").innerText(), "4–5 of 5");
  assert.ok(await page.locator("#foodPreparationNext").isDisabled());
  await page.locator("#foodPreparationPrevious").click();
  await fits(page, panel);
  await page.evaluate(() => {
    for (const dish of fixtures.food_items) dish.active = dish.name_en === "Juice";
  });
  await page.locator("#refreshButton").click();
  await page.locator("#foodPreparationOpen").waitFor({state:"hidden"});
  assert.ok(await page.locator("#foodPreparationDishes").isHidden());
  assert.equal(await page.locator("#foodPreparationProgress").evaluate(el => el.position), 1);
  await page.evaluate(() => { for (const dish of fixtures.food_items) dish.active = false; });
  await page.locator("#refreshButton").click();
  await page.locator("#foodPreparationProgress").waitFor({state:"hidden"});
  assert.match(await page.locator("#foodPreparationCount").innerText(), /No dishes/);
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    for (const width of [1160, 320]) await checkPreparation(browser, width);
    await checkSingleSession(browser);
    for (const invites of ["none", "view"]) {
      // Pass the complete fixture to make accidental reliance on inaccessible fields visible.
      const { page, errors } = await openFood(browser, 390, { food: "view", households: "none", invites });
      assert.ok(await page.locator("#adminFoodAccess").isHidden());
      assert.ok(await page.locator("#adminOpenFoodChoices").isHidden());
      assert.ok(await page.locator("#foodPreparationDiet").isHidden());
      assert.equal(await page.locator("#foodPreparationPeople").isVisible(), invites === "view");
      const sheet = page.locator("#foodPreparationSheet");
      await page.locator("#foodPreparationPrintToggle").click();
      await page.locator("#foodPreparationPrint").click();
      assert.match(await sheet.textContent(), /Coffee/);
      assert.doesNotMatch(await sheet.textContent(), /Private kitchen reminder|Peanut allergy|Gluten free|Excluded requirement/);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("PASS Food preparation, shared and separate assignments, invitation exceptions, dietary privacy, direct printing and Add item dialog at 1160/390/320px.");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
