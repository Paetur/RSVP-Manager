// Exercise feature toggles, the venue editor, household and follow-up using only synthetic data.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const root = process.env.RSVP_TEST_SITE_ROOT;
const { server, mock, extra, cleanup } = root
  ? createFoodHarness("admin-accommodation", { root })
  : createPublicFoodHarness("admin-accommodation");
const sample = mock + "\n" + extra + `
const place = { id:'cccccccc-1111-4111-8111-111111111111', name:'River Hall', timezone:'Europe/Berlin', accommodation_enabled:false };
fixtures.event_locations=[place];
fixtures.event_sessions[0].location_id=place.id;
fixtures.household_session_defaults.push({household_id:h2,session_id:s1,is_invited:true});
Object.assign(fixtures.event_settings[0],{photos_enabled:true,accommodation_enabled:false,food_enabled:true,other_enabled:true,needs_attention_enabled:true});
fixtures.households[1].household_name="Brooks family";
fixtures.households[0].food=true;
fixtures.households[1].food=false;
fixtures.households[1].accommodation_venues=[place.id];
const answers = [
 {household_id:h2, venue_id:place.id, venue_name:place.name, interest:"yes", people:2, notes:"Step-free access",arrival:"2027-02-19",departure:"2027-02-21",eligible:true, revision:"first", status:"requested"},
 {household_id:h3, venue_id:place.id, venue_name:place.name, interest:"maybe", eligible:false, revision:"second", status:"contacted"},
];
const original=client.rpc;
client.rpc=async(name,args)=>{
 if(name==='admin_deleted_households')return {data:[]};
 if(name==='admin_session_invitation_locks')return {data:[]};
 if(name==='admin_save_features'){
   window.featureWrite=args;
   Object.assign(fixtures.event_settings[0],{photos_enabled:args.p_photos,accommodation_enabled:args.p_accommodation,accommodation_required:args.p_accommodation_required});
   return {data:null};
 }
 if(name==='admin_save_venue_with_translations'){
   Object.assign(place,args.p_values);
   return {data:place.id};
 }
 if(name==='admin_set_accommodation_status'){
   window.stageWrite=args;
   if(window.failStage)return {error:{message:"Could not update."}};
   Object.assign(answers[0],{status:args.p_status,revision:'next'});
   return {data:structuredClone(answers[0])};
 }
 const result=await original(name,args);
 if(name==='admin_load_data')result.data.accommodation=structuredClone(answers);
 return result;
};`;
async function check(engine,width) {
  const browser=await engine.launch();
  try {
    const page=await browser.newPage({viewport:{width,height:880}});
    page.setDefaultTimeout(7000);
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.addInitScript(()=>localStorage.setItem("rsvp-interface-language","en"));
    await routeSyntheticSdk(page,sample);
    await page.goto("http://127.0.0.1:"+server.address().port+"/admin/");
    const go=name=>page.locator('[data-tab="'+name+'"]').click();
    const capture=async(name,target)=>{
      if(process.env.RSVP_LAYOUT_PREVIEW) await target.screenshot({path:process.env.RSVP_LAYOUT_PREVIEW+'/'+name+'-'+width+'.png'});
    };
    await go("events");
    await page.locator("#eventTabFeatures").click();
    const box=page.locator("#eventFeaturesHost");
    const photos=box.getByLabel("Photo Sharing",{exact:true});
    const stays=box.getByRole("checkbox",{name:"Accommodation",exact:true});
    const required=box.getByLabel("Require an answer",{exact:true});
    const staySummary=box.locator('[aria-controls="featureAccommodation"]');
    const foodSummary=box.locator('[aria-controls="featureFood"]');
    const food=box.getByRole("checkbox",{name:"Food",exact:true});
    assert.ok(await staySummary.isDisabled() && await required.isHidden());
    assert.ok(await required.isDisabled() && !await required.isChecked());
    const save=box.getByRole("button",{name:"Save",exact:true});
    assert.ok(await photos.isChecked());
    assert.ok(!await stays.isChecked());
    assert.ok(await page.locator("#mainAccommodationTab").isHidden());
    await foodSummary.click();
    assert.ok(await box.locator("input[name=food_stage]:checked").isHidden());
    assert.ok(await save.isDisabled(), "collapsing options does not change the settings");
    await food.uncheck();
    assert.ok(await foodSummary.isDisabled());
    await food.check();
    assert.ok(await box.locator("input[name=food_stage]:checked").isVisible());
    await stays.check();
    assert.equal(await staySummary.innerText(), "Optional");
    await required.check();
    await staySummary.click();
    assert.ok(await required.isHidden());
    assert.equal(await staySummary.innerText(), "Required");
    await box.locator("[data-discard]").click();
    assert.ok(!await stays.isChecked() && !await required.isChecked());
    assert.ok(await staySummary.isDisabled() && await required.isHidden());
    assert.ok(await save.isDisabled());
    await photos.uncheck();
    await stays.check();
    await required.check();
    await stays.uncheck();
    assert.ok(await required.isDisabled() && await required.isChecked());
    await stays.check();
    assert.ok(await required.isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1));
    await capture('features',box);
    await staySummary.click();
    await save.click();
    await page.locator("#mainPhotosTab").waitFor({state:"hidden"});
    const write=await page.evaluate(()=>window.featureWrite);
    assert.ok(write.p_expected.photos_enabled && !write.p_expected.accommodation_enabled);
    assert.ok(write.p_accommodation && !write.p_photos);
    assert.equal(write.p_expected.accommodation_required,false);
    assert.equal(write.p_accommodation_required,true);
    assert.ok(await required.isChecked());
    await go("venues");
    const tab=page.locator("#mainAccommodationTab");
    await tab.waitFor();
    const venue=page.locator("#venueList > details").first();
    await venue.locator(":scope > summary").press("Enter");
    await venue.getByLabel("Offer accommodation assistance at this venue").check();
    const oldVenue=await venue.elementHandle();
    await venue.getByRole("button",{name:"Save",exact:true}).click();
    await page.waitForFunction(node=>!node.isConnected && window.__fixtures.event_locations[0].accommodation_enabled,oldVenue);
    const popup=page.locator("dialog.stay-dialog");
    const closeAccess=async()=>{
      await popup.locator("[data-stay-all]").waitFor();
      assert.equal(await popup.locator("[data-stay-all]").count(),1);
      await popup.locator("#stayPopupCancel").click();
      await popup.waitFor({state:"detached"});
    };
    const manage=target=>target.getByRole("button",{name:"Manage accommodation",exact:true});
    if(!await venue.evaluate(n=>n.open))await venue.locator(":scope > summary").press("Enter");
    await manage(venue).click();
    await closeAccess();
    await page.locator("#venueTabSessions").click();
    const session=page.locator("#sessionsList > details").first();
    await session.locator(":scope > summary").press("Enter");
    await manage(session).click();
    await closeAccess();
    await session.locator(".session-manage-households").click();
    const roster=page.locator("dialog.venue-assignment-dialog");
    await roster.getByRole("tab",{name:"Accommodation"}).click();
    await manage(roster).click();
    await closeAccess();
    await go("invites");
    const attention = page.locator("#inviteAttention");
    await page.locator("#inviteAttentionTab").click();
    const request = attention.getByRole("button", {name: /Accommodation · River Hall/});
    await request.click();
    assert.equal(await page.locator("#stayVenue").inputValue(),"cccccccc-1111-4111-8111-111111111111");
    assert.ok(await page.locator(".stay-row:focus").isVisible());
    await go("invites");
    const overview=page.locator("#inviteOverviewToggle");
    if(await overview.getAttribute("aria-expanded")!=="true") await overview.click();
    const count=page.locator("#overviewStay");
    assert.equal(await count.locator("b").textContent(),"1");
    await count.click();
    const panel=page.locator("#accommodationRequestsPanel");
    await panel.waitFor();
    assert.equal(await panel.locator("article").count(),1);
    assert.match(await panel.innerText(),/Step-free access/);
    const stage=panel.locator("article select");
    await stage.selectOption("contacted");
    const apply=panel.getByRole("button",{name:"Save"});
    await page.evaluate(()=>window.failStage=true);
    await apply.click();
    await panel.locator('[role="alert"]').waitFor();
    assert.equal(await stage.inputValue(),"contacted");
    await page.evaluate(()=>window.failStage=false);
    await apply.click();
    await page.waitForFunction(()=>document.querySelector(".stay-row .stay-actions button")?.disabled && !document.querySelector(".stay-row select")?.disabled);
    assert.equal((await page.evaluate(()=>window.stageWrite)).p_expected_revision,"first");
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await capture("requests",page.locator("#accommodationHost"));
    await stage.selectOption("arranged");
    await apply.click();
    await panel.locator("article").waitFor({state:"detached"});
    assert.equal(await count.locator("b").textContent(),"0");
    assert.deepEqual(await page.locator("#overviewAccommodation progress").evaluate(bar=>[bar.value,bar.max]),[1,1],
      "a completed stay remains in progress even when no follow-up is needed");
    assert.equal(await request.count(),0,"an arranged stay leaves organizer follow-up");
    await panel.locator("#stayFilter").selectOption("inactive");
    assert.equal(await panel.locator("article select").count(),0);
    await go("households");
    await page.locator("#expandHouseholds").click();
    for (const panel of await page.locator("#householdRows [data-household-detail-key]").all())
      if (!await panel.evaluate(n => n.open)) await panel.locator(":scope > summary").click();
    const family=page.locator('[data-tree-key="household:22222222-2222-4222-8222-222222222222"]');
    assert.match(await family.locator("[data-household-stay]").innerText(),/River Hall.*Arranged/);
    const details=family.locator(".household-inline-editor").first();
    const reading = details.locator(".household-compact-reading");
    assert.equal(await details.getByRole("button",{name:"Manage access",exact:true}).count(),0);
    assert.equal(await reading.getByText("Food access",{exact:true}).count(),0);
    assert.equal(await reading.getByText("Accommodation access",{exact:true}).count(),1);
    assert.equal(await reading.getByText("River Hall",{exact:true}).count(),1);
    const parent = page.locator('[data-tree-key="household:11111111-1111-4111-8111-111111111111"] .household-compact-reading').first();
    assert.match(await parent.innerText(), /Food access\s+Dinner/);
    assert.equal(await parent.getByText("Accommodation access",{exact:true}).count(),0);
    const unassigned = page.locator('[data-tree-key="household:33333333-3333-4333-8333-333333333333"] .household-compact-reading').first();
    assert.doesNotMatch(await unassigned.innerText(), /Sessions|Food access|Accommodation access|None/);
    assert.match(await unassigned.innerText(), /River Hall.*Inactive/, "retain the saved answer after access ends");
    await capture("household-summary",reading);
    await family.locator(".household-pencil").click();
    const dialog=page.locator("dialog.household-details-dialog");
    await dialog.locator(".household-stays").waitFor();
    assert.ok(await dialog.getByLabel("Accommodation access · River Hall",{exact:true}).isChecked());
    await dialog.locator(".household-editor-scroll").evaluate(el=>el.scrollTop=el.scrollHeight);
    assert.ok(await dialog.locator(".form-actions").last().evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    await dialog.locator("[data-discard]").click();
    await go("events");
    await photos.check();
    await save.click();
    await page.locator("#mainPhotosTab").waitFor();
    await go("photos");
    await page.evaluate(()=>{window.__fixtures.event_settings[0].photos_enabled=false;});
    await refreshFixture(page);
    await page.locator("#mainPhotosTab").waitFor({state:"hidden"});
    assert.equal(await page.locator("#photoReviewHost").isVisible(),false);
    await page.evaluate(()=>{window.__accessPermissions.preset="view";window.__accessPermissions.sections.households="view";});
    await refreshFixture(page);
    await go("venues");
    await tab.click();
    await panel.locator("#stayFilter").selectOption("all");
    assert.equal(await panel.locator("article select").count(),0);
    assert.deepEqual(errors,[]);
    console.log("PASS",engine.name(),width,"feature switches, venue setup, household, status retry, filters, counts and permissions");
  } finally {await browser.close();}
}
(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {await check(chromium,1200); await check(webkit,390);}
  finally {server.close();cleanup?.();}
})().catch(error=>{console.error(error);process.exitCode=1;});
