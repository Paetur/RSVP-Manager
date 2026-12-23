// Session menus use the real admin page with synthetic API records only.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { server, mock, extra } = createFoodHarness("admin-session-food", {
  root: process.env.RSVP_TEST_SITE_ROOT,
});
const scenario = `
window.__personalProfile = {rsvp_interface_language:"en",rsvp_interface_date_format:"dots",rsvp_interface_time_format:"24"};
Object.assign(fixtures.event_settings[0],{food_enabled:true,food_stage:"selection",timezone:"UTC",food_deadline:"2030-05-31T22:30:00Z"});
const breakfast="dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const [chips,nuts,coffee,juice] = fixtures.food_items;
juice.venue_ids=[cat2];
fixtures.event_locations=[{id:cat1,name:"Dinner hall",timezone:"Europe/Berlin",sort_order:1}];
const session=fixtures.event_sessions[0];
Object.assign(session,{location_id:cat1,food_mode:"separate",food_quantities:{[coffee.id]:3},food_deadline_mode:"custom",food_deadline:"2030-05-28T10:00Z",food_auto_close:true});
fixtures.event_sessions.push({...session,id:breakfast,name:"Breakfast",food_mode:"event",food_quantities:{},food_deadline_mode:"event",sort_order:2});
Object.assign(fixtures.households[1],{food:true,food_interest:false});
Object.assign(fixtures.households[2],{food:false});
fixtures.guests.push({id:"a",household_id:h3,first_name:"Guest",language:"en"});
fixtures.household_session_defaults.push({session_id:s1,household_id:h3,is_invited:true});
fixtures.guest_session_overrides.push({session_id:s1,guest_id:fixtures.guests[0].id,is_invited:true});
fixtures.food_claims=[{food_item_id:coffee.id,household_id:h2,quantity:4}];
const records=[{session_id:s1,household_id:h2,interest:true,enabled:true,confirmed_at:null,claims:{[coffee.id]:{quantity:1,notes:"Extra milk"}}}];
window.foodWrites=[];
const beforeFood=client.rpc;
client.rpc=async(name,args)=>{
 if(name==="admin_load_data"){
   const data=(await beforeFood(name,args)).data;
   return {data:structuredClone({...data,sessionFood:records})};
 }
 if(name==="admin_save_session_food"||name==="admin_set_session_food"){
   window.foodWrites.push(structuredClone({name,args}));
   if(window.rejectFood) {window.rejectFood=false;return {error:{message:"Simulated stale food assignment"}};}
   if(name==="admin_save_session_food")session.food_quantities=args.p_quantities;
   else Object.assign(records[0],{enabled:args.p_enabled,claims:args.p_claims});
   return {data:null};
 }
 return beforeFood(name,args);
};`;

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 860 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    await routeSyntheticSdk(page, [mock, extra, scenario].join("\n"));
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await page.waitForFunction(() => document.querySelector("#inviteOverviewCounts .invite-stat-row"));
    await page.locator("[data-tab=food]").click();
    await page.locator("#foodCategoriesTab").click();
    const picker = page.locator("#foodAssignmentMenu");
    const panel = page.locator("#sessionFoodPanel");
    const tab = name => page.locator("#sessionFoodHost").getByRole("tab", {name, exact:true});
    const save = form => form.getByRole("button", {name:"Save", exact:true});
    const submit = async form => {
      const btn = save(form);
      const original = await btn.elementHandle();
      await btn.click();
      await page.waitForFunction(node => !node.isConnected, original);
      return page.evaluate(() => window.foodWrites.at(-1).args);
    };
    const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const householdId = "22222222-2222-4222-8222-222222222222";
    const [a, b, coffee] = await page.evaluate(() => fixtures.food_items.map(item => item.id));
    assert.equal(await picker.inputValue(), "");
    assert.equal(await picker.locator("option").count(), 2);
    async function openSession() {
      await page.locator("[data-tab=venues]").click();
      await page.locator("[data-venue-tab=sessions]").click();
      const disclosure = page.locator("#sessionsList > details").first();
      if (!await disclosure.evaluate(node => node.open)) await disclosure.locator(":scope > summary").press("Enter");
      const session = disclosure.locator(".session-edit-form");
      await session.waitFor();
      return session;
    }
    await page.locator("#foodGroupsTab").click();
    await (await openSession()).getByRole("button", { name: "Manage food", exact: true }).click();
    await tab("Menu items").waitFor();
    assert.equal(await picker.inputValue(), sessionId);
    assert.equal(await page.locator("#foodCategoriesTab").getAttribute("aria-selected"), "true");
    assert.ok(await page.locator("#foodEventMenu").isHidden());
    assert.ok(await page.locator("#foodGroupsSection").isHidden());
    assert.ok(await page.locator("#foodGroupsTab").isVisible());
    assert.match(await panel.innerText(), /28\.05\.2030.*12:00/);
    assert.doesNotMatch(await panel.innerText(), /Juice/);
    assert.ok(await save(panel).isDisabled());
    const amount = panel.locator('[data-dish="' + coffee + '"]');
    assert.equal(await amount.getAttribute("min"), "1", "event claims are outside session totals");
    assert.ok(await panel.getByLabel("Coffee", {exact:true}).isDisabled());
    await panel.getByLabel("Chips & nuts", {exact:true}).check();
    await amount.fill("0");
    assert.ok(await picker.isDisabled());
    assert.ok(await save(panel).isDisabled());
    await amount.fill("6");
    await page.locator("#foodGroupsTab").click();
    await page.locator("#foodCategoriesTab").click();
    assert.equal(await picker.inputValue(), sessionId);
    assert.equal(await amount.inputValue(), "6", "Changing food tabs keeps the draft for this session");
    assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    if (process.env.FOOD_PREVIEW) await panel.screenshot({path:process.env.FOOD_PREVIEW+"-items.png"});
    const menu = await submit(panel);
    assert.deepEqual(menu, {
      p_session_id:sessionId,p_expected:{[coffee]:3},p_quantities:{[a]:5,[b]:5,[coffee]:6},
    });
    await (await openSession()).getByRole("button", {name:"Food assignments",exact:true}).click();
    await tab("Households").waitFor();
    assert.equal(await tab("Households").getAttribute("aria-selected"), "true");
    const row = panel.locator('[data-food-household="' + householdId + '"]');
    assert.match(await row.innerText(), /Food interest · Yes/);
    assert.match(await row.innerText(), /1 × Coffee/);
    assert.equal(await panel.locator("[data-food-household]").count(), 2);
    const manage = target => target.getByRole("button", {name:"Manage food access"});
    const blocked = panel.locator("[data-food-household]").filter({hasText:"Example hill family"});
    await blocked.getByText("Blocked", {exact:true}).waitFor();
    assert.equal(await blocked.getByRole("button", {name:"Assign food"}).count(), 0);
    await manage(blocked).click();
    const access = page.locator(".food-access-dialog");
    await access.waitFor();
    assert.equal(await access.locator("[data-food-access-household]").count(), 1);
    assert.ok(await access.locator('[data-food-session="' + sessionId + '"]').isEnabled());
    await access.getByRole("button", {name:"Cancel",exact:true}).click();
    await access.waitFor({ state: "hidden" });
    await row.getByRole("button", {name:"Edit assignment"}).click();
    await row.getByRole("checkbox", { name:"Chips & nuts" }).check();
    await amount.fill("5");
    await page.evaluate(() => {window.rejectFood=true;});
    await save(row).click();
    await row.locator(".status.error").waitFor();
    assert.equal(await amount.inputValue(), "5", "failed save keeps the draft");
    assert.ok(await save(row).isEnabled());
    assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    if (process.env.FOOD_PREVIEW) await panel.screenshot({path:process.env.FOOD_PREVIEW+"-roster.png"});
    const answer = await submit(row);
    assert.equal(answer.p_expected.claims[coffee].notes, "Extra milk");
    assert.equal(answer.p_enabled, true);
    assert.equal(answer.p_session_id, sessionId);
    assert.equal(answer.p_household_id, householdId);
    assert.deepEqual(answer.p_claims, {
      [a]:{quantity:1,notes:null}, [b]:{quantity:1,notes:null}, [coffee]:{quantity:5,notes:"Extra milk"},
    });
    await row.getByRole("button", {name:"Edit assignment"}).click();
    await row.getByRole("checkbox", {name:"Chips & nuts"}).uncheck();
    await amount.fill("0");
    assert.deepEqual((await submit(row)).p_claims, {});
    await row.getByRole("button", {name:"Assign food"}).click();
    await amount.fill("1");
    await row.getByRole("button", {name:"Cancel"}).click();
    await row.getByRole("button", {name:"Assign food"}).click();
    await amount.fill("1");
    assert.equal((await submit(row)).p_enabled, true);
    const session = await openSession();
    await session.getByRole("button", {name:"Manage households",exact:true}).click();
    const dialog = page.getByRole("dialog", {name:"Manage households · Dinner"});
    await dialog.getByRole("tab", {name:"Food",exact:true}).click();
    const household = dialog.getByRole("row").filter({hasText:"Example child"});
    assert.match(await household.innerText(), /Yes/, "session roster uses the session interest");
    await dialog.getByRole("button", {name:"Food assignments",exact:true}).click();
    await row.waitFor();
    await picker.selectOption("");
    assert.ok(await page.locator("#adminFoodList").isVisible());
    await page.locator("#foodGroupsTab").click();
    assert.ok(await page.locator("#foodGroupsSection").isVisible());
    await page.locator("#foodCategoriesTab").click();
    assert.deepEqual(await page.evaluate(() => [fixtures.food_items[2].quantity_needed,
      fixtures.food_claims[0].quantity, fixtures.households[1].food, fixtures.households[1].food_interest]),
      [5,4,true,false]);
    await page.evaluate(() => { window.__accessPermissions.sections.food="view"; });
    const marker = await page.locator("#adminFoodList > details").first().elementHandle();
    await page.locator("#refreshButton").click();
    await page.waitForFunction(node => !node.isConnected, marker);
    await picker.selectOption(sessionId);
    for (const label of ["Menu items","Households"]) {
      await tab(label).click();
      assert.equal(await panel.locator("input:enabled,button[type=submit]").count(), 0);
    }
    assert.deepEqual(errors, []);
    console.log("PASS session food editor, grouped menu, guest overrides, capacities, retry, household access, event isolation and read-only mode");
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; server.close(); });
