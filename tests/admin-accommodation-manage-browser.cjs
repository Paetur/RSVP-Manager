// Synthetic households exercise the shared access editor on the page and in scoped dialogs.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const root = process.env.RSVP_TEST_SITE_ROOT;
const site = root ? createFoodHarness("stay-access", { root }) : createPublicFoodHarness("stay-access");
const river = "cccccccc-1111-4111-8111-111111111111";
const bay = "cccccccc-2222-4222-8222-222222222222";
const oak = "44444444-4444-4444-8444-444444444444";
const west = "55555555-5555-4555-8555-555555555555";
const maple = "22222222-2222-4222-8222-222222222222";
const fixture = site.mock + "\n" + site.extra + `
const river="${river}", bay="${bay}", oak="${oak}", west="${west}";
Object.assign(fixtures.event_settings[0],{ accommodation_enabled:true, food_enabled:false });
fixtures.event_locations=[{id:river,name:"River Hall"},{id:bay,name:"Bay House"}].map(v=>({
  ...v,timezone:"Europe/Berlin",accommodation_enabled:true,
}));
fixtures.event_sessions[0].location_id=river;
const reception=crypto.randomUUID(), brunch=crypto.randomUUID();
fixtures.event_sessions.push(
  {...fixtures.event_sessions[0],id:reception,name:"Reception",session_key:"reception"},
  {...fixtures.event_sessions[0],id:brunch,name:"Brunch",session_key:"brunch",location_id:bay}
);
Object.assign(fixtures.households[1],{household_name:"Maple family",accommodation_venues:[river]});
fixtures.households[2].household_name="Pine family";
for (const [id,household_name,planning_group_id] of [[oak,"Oak family","group_a"],[west,"West family","group_b"]]) {
  fixtures.households.push({ ...fixtures.households[2], id, household_name, planning_group_id,
    relation_group_id:planning_group_id==="group_a"?cat2:cat1 });
}
for(const household_id of [h3,oak,west]) fixtures.guests.push({
  ...fixtures.guests[0],id:crypto.randomUUID(),household_id
});
for(const h of fixtures.households) h.accommodation_venues ||= [];
for(const [household_id,session_id] of [[h2,s1],[h3,s1],[oak,s1],[h2,brunch],[west,brunch]]) {
  fixtures.household_session_defaults.push({household_id,session_id,is_invited:true});
}
for(const guest of fixtures.guests.filter(g=>[h2,h3].includes(g.household_id))) {
  fixtures.guest_session_responses.push({guest_id:guest.id,session_id:s1,rsvp_status:"declined"});
}
fixtures.guest_session_overrides.push({guest_id:fixtures.guests[0].id,session_id:reception,is_invited:true});
const beforeStay=client.rpc;
window.stayWrites=[];
client.rpc=async(name,args)=>{
  if(name==="admin_deleted_households")return {data:[]};
  if(name==="admin_save_household" && args.p_values?.accommodation_access){
    window.stayHouseholdEdit=structuredClone(args.p_values.accommodation_access);
    return {data:args.p_id};
  }
  if(name==="admin_save_accommodation_access"){
    window.stayWrites.push(structuredClone(args.p_changes));
    if(window.failStay){window.failStay=false;return {error:{message:"Synthetic failure"}};}
    for(const change of args.p_changes){
      const h=fixtures.households.find(h=>h.id===change.household_id);
      const access=new Set(h.accommodation_venues);
      for(const row of change.venues){
        if(row.expected!==access.has(row.venue_id))return {error:{message:"Conflict"}};
        if(row.enabled)access.add(row.venue_id);else access.delete(row.venue_id);
      }
      h.accommodation_venues=[...access];
    }
    return {data:null};
  }
  const result=await beforeStay(name,args);
  if(name==="admin_load_data"){
    result.data.accommodation=[{household_id:h2,venue_id:river,venue_name:"River Hall",interest:"yes",
      people:2,status:"requested",eligible:fixtures.households[1].accommodation_venues.includes(river)}];
    return structuredClone(result);
  }
  return result;
};`;

async function exercise(engine, width) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 856 }, serviceWorkers: "block" });
    const errors = [];
    page.on("pageerror", error => { errors.push(error.message); console.error(error); });
    page.setDefaultTimeout(6000);
    await page.addInitScript(() => localStorage.setItem("rsvp-interface-language","en"));
    await routeSyntheticSdk(page, fixture);
    await page.route(/\/js\/config(?:\.production)?\.js(?:\?|$)/, route => route.fulfill({
      contentType:"text/javascript",
      body:'window.RSVP_CONFIG={supabaseUrl:"https://fixture.supabase.invalid",supabaseKey:"sb_publishable_synthetic"};',
    }));
    await page.goto("http://127.0.0.1:" + site.server.address().port + "/admin/");
    const ui = page.locator("#accommodationManagePanel");
    const popup = page.locator("dialog.stay-dialog");
    const all = (id, scope = ui) => scope.locator('[data-stay-all="' + id + '"]');
    const choice = (household, venue, scope = ui) =>
      scope.locator('[data-stay-household="' + household + '"] [data-stay-venue="' + venue + '"]');
    const save = page.locator("#stayAccessSave");
    const capture = async (name, locator) => {
      assert.ok(await locator.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      if (process.env.RSVP_LAYOUT_PREVIEW)
        await locator.screenshot({path:process.env.RSVP_LAYOUT_PREVIEW+"/"+name+"-"+width+".png"});
    };
    await page.locator("#overviewStay").waitFor();
    assert.ok(await page.locator("#inviteFoodInterest").isHidden(),"Accommodation remains visible with Food disabled");
    await page.locator("#mainAccommodationTab").click();
    await page.locator("#accommodationTabManage").click();
    await all(river).waitFor();
    assert.equal(await ui.locator("[data-stay-household]").count(),4);
    assert.equal(await ui.locator("[data-stay-venue]").count(),4);
    assert.ok(await all(river).evaluate(box=>box.indeterminate));
    assert.ok(await choice(maple,river).isChecked(),"a second session with a pending guest keeps access");
    assert.match(await ui.innerText(),/Declined/);
    await capture("stay-manage",page.locator("#accommodationHost"));
    await all(river).click();
    await page.locator("#stayAccessGroup").selectOption("group_b");
    await page.locator("#stayAccessSearch").fill("West");
    await all(bay).check();
    assert.ok(await all(river).isDisabled());
    assert.match(await ui.locator(".stay-access-footer").innerText(),/Unsaved · 2/);
    await page.evaluate(()=>window.failStay=true);
    await save.click();
    await ui.locator('[role="alert"]').waitFor();
    assert.ok(await choice(west,bay).isChecked());
    await save.click();
    await page.waitForFunction(()=>document.querySelector("#stayAccessSave").closest("form").dataset.dirty==="false");
    const attempts=await page.evaluate(()=>window.stayWrites);
    assert.equal(attempts.length,2);
    assert.deepEqual(attempts[0],attempts[1]);
    assert.deepEqual(attempts[1].sort((a,b)=>a.household_id.localeCompare(b.household_id)),[
      {household_id:oak,venues:[{venue_id:river,expected:false,enabled:true}]},
      {household_id:west,venues:[{venue_id:bay,expected:false,enabled:true}]},
    ]);
    await page.locator("#stayAccessGroup").selectOption("*");
    await page.locator("#stayAccessSearch").fill("");
    await ui.locator('[data-stay-filter="blocked"]').click();
    assert.equal(await ui.locator("[data-stay-household]").count(),1);
    await ui.locator('[data-stay-filter="all"]').click();
    await choice(maple,bay).check();
    await page.locator("#accommodationTabRequests").click();
    await page.locator(".stay-row").getByRole("button",{name:"Manage access"}).click();
    await popup.waitFor();
    assert.equal(await popup.locator("[data-stay-venue]").count(),1);
    await choice(maple,river,popup).uncheck();
    await capture("stay-scope",popup);
    await page.keyboard.press("Escape");
    await page.locator("[data-inline-confirm]").click();
    await popup.waitFor({state:"detached"});
    await page.locator("#accommodationTabManage").click();
    assert.ok(await choice(maple,bay).isChecked(),"page draft survives scoped cancel");
    assert.ok(await choice(maple,river).isChecked());
    await page.locator("#stayAccessCancel").click();
    await page.locator("[data-inline-confirm]").click();
    await page.waitForFunction(()=>document.querySelector("#stayAccessCancel").disabled);
    assert.ok(!await choice(maple,bay).isChecked());
    assert.equal(await page.evaluate(()=>window.stayWrites.length),2);

    // A grant follows the new household's invitation draft. Existing guests
    // use their own invitations, including an exception at a shared venue.
    await page.locator('[data-tab="households"]').click();
    await page.locator("#householdAdd").click();
    await page.locator(".icon-popup-menu:visible").getByRole("button",{name:"Add household",exact:true}).click();
    const dialog=page.locator("dialog.household-details-dialog");
    const brunch=dialog.getByRole("checkbox",{name:"Brunch",exact:true});
    const grant=id=>dialog.locator('.household-stays input[value="'+id+'"]');
    assert.ok(await grant(bay).isDisabled());
    await brunch.check();
    assert.ok(!(await grant(bay).isChecked()),"an invitation does not grant access automatically");
    await grant(bay).check();
    await brunch.uncheck();
    assert.ok(await grant(bay).isDisabled());
    await brunch.check();
    assert.ok(await grant(bay).isChecked(),"reselecting a session restores the unsaved choice");
    await dialog.locator("[data-discard]").click();
    await dialog.waitFor({state:"detached"});
    await page.locator("#expandHouseholds").click();
    await page.locator('[data-tree-key="household:'+maple+'"] .household-pencil').first().click();
    assert.ok(await grant(river).isChecked());
    assert.ok(!(await grant(bay).isChecked()));
    await grant(bay).check();
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({state:"detached"});
    assert.deepEqual(await page.evaluate(()=>window.stayHouseholdEdit),[
      {venue_id:bay,expected:false,enabled:true},
    ]);
    await page.locator("#mainAccommodationTab").click();
    await page.evaluate(()=>{window.__accessPermissions.preset="custom";window.__accessPermissions.sections.invites="view";});
    await refreshFixture(page);
    await save.waitFor({state:"hidden"});
    assert.ok(await all(river).isDisabled());
    assert.ok(await choice(maple,bay).isDisabled());
    assert.deepEqual(errors,[]);
    console.log("PASS",engine.name(),width,"bulk and scoped accommodation access, filters, per-venue eligibility, save retry, cancellation and permissions");
  } finally { await browser.close(); }
}

(async () => {
  await new Promise(resolve=>site.server.listen(0,"127.0.0.1",resolve));
  try { await exercise(chromium,1180); await exercise(webkit,390); }
  finally { site.server.close(); site.cleanup?.(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
