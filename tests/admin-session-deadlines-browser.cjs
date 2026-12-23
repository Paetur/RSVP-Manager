// Exercise the real session form and checked RPC payloads with synthetic data only.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { server, mock, extra } = createFoodHarness("admin-session-deadlines", {
  root: process.env.RSVP_TEST_SITE_ROOT,
});
const scenario = `
window.__personalProfile = {rsvp_interface_language:"en",rsvp_interface_date_format:"dots",rsvp_interface_time_format:"24"};
Object.assign(fixtures.event_settings[0],{food_enabled:true,timezone:"UTC",rsvp_deadline:"2030-05-31T22:30:00Z"});
fixtures.event_locations=[{id:cat1,name:"Dinner hall",timezone:"Europe/Berlin",sort_order:1}];
Object.assign(fixtures.event_sessions[0],{location_id:cat1,record_revision:"s1",rsvp_deadline_mode:"event"});
window.deadlineWrites=[];
const beforeDeadline=client.rpc;
client.rpc=async (name,args)=>{
  if(name!=="admin_save_session") return beforeDeadline(name,args);
  window.deadlineWrites.push(args.p_values);
  Object.assign(fixtures.event_sessions[0],args.p_values);
  return {data:s1,error:null};
};`;

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const engine = process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 860 }, locale: "en-US" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    await routeSyntheticSdk(page, [mock, extra, scenario].join("\n"));
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await page.waitForFunction(() => document.querySelector("#inviteOverviewCounts .invite-stat-row"));
    await page.locator("[data-tab=events]").click();
    const autoClose = page.locator("#settingFoodAutoClose");
    await autoClose.check();
    assert.equal(await autoClose.evaluate(e => e.validity.valid), false);
    const defaultFood = page.locator(".admin-fixed-clock").filter({ has: page.locator("#settingFoodDeadline") });
    await defaultFood.locator("[data-date-entry]").fill("21.07.2030");
    await defaultFood.locator("[data-clock-part=time]").fill("15:30");
    assert.equal(await autoClose.evaluate(e => e.validity.valid), true);
    await page.locator("#eventSettingsForm [data-discard]").click();
    assert.ok(!await autoClose.isChecked());
    await page.locator("[data-tab=venues]").click();
    await page.locator("[data-venue-tab=sessions]").click();
    const row = page.locator("#sessionsList > details").first();
    const form = row.locator(".session-edit-form");
    const mode = form.getByRole("combobox", { name: "RSVP deadline" });
    const save = form.getByRole("button", { name: "Save", exact: true });
    const date = form.locator(".session-deadline [data-date-entry]");
    const clock = form.locator(".session-deadline [data-clock-part=time]");
    async function open() {
      if (!await row.evaluate(item => item.open)) await row.locator(":scope > summary").press("Enter");
      else if (!await form.isVisible()) await row.locator("[data-record-pencil]").click();
      await form.waitFor();
      assert.ok(await save.isDisabled());
    }
    async function submit(count) {
      const original = await form.elementHandle();
      await save.click();
      await page.waitForFunction(node => !node.isConnected, original);
      const writes = await page.evaluate(() => window.deadlineWrites);
      assert.equal(writes.length, count);
      return writes.at(-1);
    }
    await open();
    assert.equal(await mode.inputValue(), "event");
    assert.match(await form.locator(".session-deadline").innerText(), /01\.06\.2030.*00:30/);
    await mode.selectOption("custom");
    assert.ok(await save.isDisabled());
    await date.fill("31.07.2030");
    assert.ok(await save.isDisabled());
    await clock.fill("19:20");
    assert.ok(await save.isEnabled());
    assert.ok(await form.evaluate(f => f.scrollWidth <= f.clientWidth + 1));
    if (process.env.SESSION_PREVIEW) await form.screenshot({ path: process.env.SESSION_PREVIEW });
    const custom = await submit(1);
    assert.equal(custom.rsvp_deadline_mode, "custom");
    assert.equal(Date.parse(custom.rsvp_deadline), Date.parse("2030-07-31T17:20Z"));
    assert.equal(custom.expected_revision, "s1");
    await open();
    assert.equal(await date.inputValue(), "31.07.2030");
    assert.equal(await clock.inputValue(), "19:20");
    await mode.selectOption("none");
    assert.ok(await date.isHidden());
    await form.getByRole("button", { name: "Cancel" }).click();
    await open();
    assert.equal(await mode.inputValue(), "custom");
    await mode.selectOption("none");
    const none = await submit(2);
    assert.equal(none.rsvp_deadline_mode, "none");
    assert.equal(none.rsvp_deadline, null);
    await open();
    await mode.selectOption("event");
    assert.equal((await submit(3)).rsvp_deadline_mode, "event");
    await open();
    await form.getByRole("checkbox", { name: "RSVP required" }).uncheck();
    assert.ok(await mode.isHidden());
    assert.equal(await page.evaluate(() => fixtures.event_settings[0].rsvp_deadline), "2030-05-31T22:30:00Z");
    const food = form.locator(".session-food-plan");
    await food.locator('input[value="separate"]').check();
    const foodMode = food.getByRole("combobox", { name: "Food deadline" });
    assert.equal(await foodMode.inputValue(), "event");
    await foodMode.selectOption("custom");
    assert.ok(await save.isDisabled());
    await food.locator("[data-date-entry]").fill("21.07.2030");
    await food.locator("[data-clock-part=time]").fill("12:00");
    await food.getByRole("checkbox", { name: "Close food choices at the deadline" }).check();
    assert.ok(await form.evaluate(f => f.scrollWidth <= f.clientWidth + 1));
    const meal = await submit(4);
    assert.equal(meal.food_mode, "separate");
    assert.equal(meal.food_auto_close, true);
    assert.equal(Date.parse(meal.food_deadline), Date.parse("2030-07-21T10:00Z"));
    assert.equal(meal.rsvp_deadline, null);
    await open();
    await foodMode.selectOption("none");
    const reopened = await submit(5);
    assert.equal(reopened.food_deadline, null);
    assert.equal(reopened.food_auto_close, false);
    await open();
    await food.locator('input[value="none"]').check();
    assert.ok(await foodMode.isHidden());
    assert.equal((await submit(6)).food_mode, "none");
    assert.deepEqual(errors, []);
    console.log("PASS session deadline inheritance, venue-local time, validation, Cancel, custom, none and event reset.");
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; server.close(); });
