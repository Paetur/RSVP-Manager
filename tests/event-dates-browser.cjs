// Synthetic records only, exercising the public website on both desktop and mobile.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const { server, mock, extra, cleanup } = createPublicFoodHarness("event-dates");
const fixture = mock + "\n" + extra + `
Object.assign(fixtures.event_settings[0], { event_date:null, event_time:"09:00:00", timezone:"UTC",
  rsvp_deadline:"2027-05-15T12:00:00Z", food_deadline:"2027-05-16T11:00:00Z" });
fixtures.event_locations.push({id:cat1,name:"Hall",timezone:"Europe/Berlin"},
  {id:cat2,name:"Garden",timezone:"America/New_York"});
Object.assign(fixtures.event_sessions[0], { location_id:cat1, starts_at:"2027-06-20T23:30:00Z" });
fixtures.event_sessions.push({ id:"second", name:"Celebration", is_active:true, location_id:cat2,
  starts_at:"2027-09-01T00:30:00Z",ends_at:"2027-09-01T05:00:00Z" });
window.eventWrites=[];
const fromEvent=client.from;
client.from=table=>{
  const q=fromEvent(table);
  if(table==="event_settings")q.update=values=>({eq:()=>({select:()=>({single:async()=>{
    window.eventWrites.push(values); Object.assign(fixtures.event_settings[0],values);
    return {data:{id:1},error:null};
  }})})});
  return q;
};`;

async function check(engine, width) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 940 }, timezoneId: "Pacific/Honolulu" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    await page.addInitScript(() => {
      localStorage.setItem("rsvp-interface-language", "en");
      window.__personalProfile = { rsvp_interface_language: "en", rsvp_interface_date_format: "iso", rsvp_interface_time_format: "24" };
    });
    await routeSyntheticSdk(page, fixture);
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await page.locator('[data-tab="events"]').click();
    const form = page.locator("#eventSettingsForm"), range = form.locator("#settingDateRange");
    const defaults = form.locator("#settingDefaults");
    await range.waitFor();
    assert.equal(await range.innerText(), "2027-06-21 – 2027-09-01");
    assert.ok(await form.locator("#settingDate + .admin-date-field").isHidden());
    assert.ok(await form.locator("#settingTime + input").isHidden());
    assert.equal(await defaults.evaluate(node => node.open), false);
    const dates = form.locator("#settingSessionDates");
    assert.match(await dates.innerText(), /Venues → Sessions/);
    if (process.env.RSVP_LAYOUT_PREVIEW)
      await page.locator('[data-settings-card="event-settings"]').screenshot({path:process.env.RSVP_LAYOUT_PREVIEW+"/event-dates-"+width+".png"});
    await defaults.locator("summary").click();
    assert.equal(await form.locator("#settingDeadline").inputValue(), "2027-05-15T12:00");
    await form.locator("#settingFoodAutoClose").check();
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForFunction(() => window.eventWrites.length && !document.querySelector("#eventSettingsForm[aria-busy=true]"));
    const [write] = await page.evaluate(() => window.eventWrites);
    assert.equal(write.food_auto_close, true);
    assert.equal(write.food_deadline, "2027-05-16T11:00:00Z");
    assert.equal(write.rsvp_deadline, "2027-05-15T12:00:00Z");
    assert.ok(!("event_date" in write) && !("event_time" in write));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

    await page.locator("#settingsToggle").click();
    const publish = page.locator("#publishEventButton");
    await page.locator("#publishAck").check();
    await publish.click();
    const modal = page.locator("dialog.admin-confirmation");
    await modal.waitFor();
    await modal.getByRole("button", { name: "Cancel" }).click();
    await modal.waitFor({ state: "detached" });

    // Any missing start, even with an old manual date, must stop publication.
    await page.evaluate(() => {
      fixtures.event_sessions[1].starts_at = null;
      fixtures.event_settings[0].event_date = "2027-04-07";
    });
    await refreshFixture(page);
    await page.locator("#launchChecklist").getByText("Event name and session dates set").waitFor();
    await page.locator("#publishAck").check();
    await publish.click();
    assert.equal(await modal.count(), 0);
    await page.locator("#mainSectionToggle").click();
    await page.locator('[data-tab="events"]').click();
    assert.match(await range.innerText(), /every active session/);

    await page.evaluate(() => {
      window.__accessPermissions.preset = "custom";
      window.__accessPermissions.sections.settings = "view";
      fixtures.event_sessions[1].starts_at = "2027-09-01T00:30:00Z";
    });
    await refreshFixture(page);
    const summary = page.locator('[data-reading-for="event-settings"]');
    await summary.waitFor();
    assert.match(await summary.innerText(), /2027-06-21 – 2027-09-01/);
    assert.doesNotMatch(await summary.innerText(), /2027-04-07/);
    assert.ok(await form.isHidden());

    // Removing a second active session restores the simple form without a date rewrite.
    await page.evaluate(() => {
      fixtures.event_sessions[1].is_active = false;
      window.__accessPermissions.sections.settings = "edit";
    });
    await refreshFixture(page);
    await form.locator("#settingDate + .admin-date-field").waitFor();
    assert.equal(await form.locator("#settingDate").inputValue(), "2027-04-07");
    assert.equal(await form.locator("#settingTime").inputValue(), "09:00:00");
    assert.ok(await form.locator("#settingDeadline + .admin-date-field").isVisible());
    assert.ok(await defaults.locator("summary").isHidden());
    assert.ok(await dates.isHidden());
    assert.deepEqual(errors, []);
    console.log("PASS", engine.name(), width, "local session range, defaults, publication, view access and manual single-session fallback");
  } finally { await browser.close(); }
}
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await check(chromium, 1160);
    await check(webkit, 390);
  } finally { server.close(); cleanup(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
