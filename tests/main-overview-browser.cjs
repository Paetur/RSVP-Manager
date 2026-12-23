// No real invitations or accounts. Run against source or a staged static site.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const { selectWorkTab } = require("./helpers/language-ui.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { server, mock, extra, out } = createFoodHarness("main-overview", {
  root: process.env.RSVP_TEST_SITE_ROOT, out: process.env.RSVP_TEST_ARTIFACTS,
});
const seed = `
fixtures.event_settings[0].needs_attention_enabled=true;
fixtures.event_settings[0].food_stage="interest";
fixtures.event_settings[0].food_enabled=true;
fixtures.event_content.push({content_key:"welcome",language_code:"en",content_value:"Personal invitation"});
fixtures.households[2].invitation_method="email";
fixtures.event_settings[0].rsvp_deadline="2020-01-01T12:00:00Z";
const s2="aaaaaaaa-aaaa-4aaa-8aaa-bbbbbbbbbbbb";
fixtures.event_sessions[0].name="Garden reception";
fixtures.event_sessions.push({id:s2,name:"Evening celebration",sort_order:2,is_active:true,requires_rsvp:true,food_mode:"none"});
fixtures.households.forEach((h,i)=>{
  h.household_name=["Alex Morgan","Jules & Robin","Taylor Chen"][i];
  if(i===0)h.late_submission_until="2099-01-01T12:00:00Z";
  h.food=true;
  h.parent_id=null;
  h.visit_count=i===0?1:0;
  h.food_interest=i===0?true:null;
});
fixtures.guests.push({id:crypto.randomUUID(),household_id:h1,first_name:"Alex"},
  {id:crypto.randomUUID(),household_id:h3,first_name:"Taylor"});
fixtures.household_session_defaults.push({household_id:h2,session_id:s1,is_invited:true},
 {household_id:h2,session_id:s2,is_invited:true},{household_id:h3,session_id:s2,is_invited:true});
fixtures.guest_session_overrides.push({guest_id:fixtures.guests[1].id,session_id:s2,is_invited:false});
fixtures.guest_session_responses=[
 {session_id:s1,guest_id:fixtures.guests[2].id,rsvp_status:"attending"},
 {session_id:s1,guest_id:fixtures.guests[0].id,rsvp_status:"attending"},
 {session_id:s1,guest_id:fixtures.guests[1].id,rsvp_status:"declined"}];
fixtures.invitation_send_queue=[h1,h2].map(household_id=>({id:crypto.randomUUID(),household_id,channel:"manual",
 status:"sent",created_at:"2026-12-01T09:00:00Z",updated_at:"2026-12-01T09:00:00Z"}));
const loadMain=client.rpc;
client.rpc=async(name,args)=>{
  const result=await loadMain(name,args);
  if(name==="admin_load_data")result.data.accommodation=structuredClone(fixtures.stays || []);
  return result;
};
`;
async function checkColumns(page, width, ...desktop) {
  const ids={invites:"overviewInvitations",rsvp:"overviewAttendance",food:"inviteFoodInterest",
    stays:"overviewAccommodation",tasks:"overviewTasks"};
  const boxes=await page.evaluate(ids=>Object.fromEntries(Object.entries(ids).flatMap(([key,id])=>{
    const rect=document.getElementById(id)?.getBoundingClientRect();
    return rect?.width ? [[key,rect.toJSON()]] : [];
  })),ids);
  const narrow=await page.locator("#overviewProgress").evaluate(node=>node.clientWidth<=640);
  const columns=narrow ? [desktop.flat()] : desktop;
  assert.deepEqual(Object.keys(boxes).sort(),columns.flat().sort(),"only in-scope sections are visible");
  for(const [index,column] of columns.entries()){
    const first=boxes[column[0]];
    if(index){
      const previous=boxes[columns[index-1][0]];
      assert.ok(first.left >= previous.right-1 && Math.abs(first.top-previous.top)<=1,
        column[0]+" starts a separate column at "+width);
    }
    for(let i=1;i<column.length;i++){
      const current=boxes[column[i]], above=boxes[column[i-1]];
      assert.ok(Math.abs(current.left-first.left)<=1 && current.top>=above.bottom-1,
        column[i]+" stacks under "+column[i-1]+" at "+width);
    }
    if(narrow)continue;
    for(const key of column){
      const rows=await page.locator("#"+ids[key]+" .invite-stat-row:visible").evaluateAll(buttons=>buttons.map(button=>{
        const label=button.querySelector("span").getBoundingClientRect();
        const count=button.querySelector("b").getBoundingClientRect();
        return {...button.getBoundingClientRect().toJSON(),inline:label.right<=count.left+1,above:count.bottom<=label.top+1};
      }));
      assert.ok(rows.length>1,key+" has visible status counts");
      if(column.length===1)
        assert.ok(rows.every((r,i)=>r.inline && (!i || r.top>=rows[i-1].bottom-1)),
          key+" lists status labels beside counts in vertical rows at "+width);
      else
        assert.ok(rows.every((r,i)=>r.above && (!i || r.left>=rows[i-1].right-1)),
          key+" places counts over labels side by side at "+width);
    }
  }
}
async function checkFollowUp(page, width, language) {
  await selectWorkTab(page,"invites");
  const breakdown = page.locator("#overviewBreakdown[open] > summary");
  if (await breakdown.isVisible()) await breakdown.click();
  await page.evaluate(()=>{
    const f=window.__fixtures;
    f.event_settings[0].accommodation_enabled=true;
    f.event_locations=["Garden","Hall"].map((name,i)=>{
      const id=f.event_sessions[i].location_id=crypto.randomUUID();
      return {id,name,accommodation_enabled:true};
    });
    // An event-wide task belongs to All sessions only.
    f.other_items=[{id:"seating",item:"Set out chairs",status:"done"}];
    f.stays=[[0,0,"yes","requested"],[1,0,"yes","arranged"],[1,1,"maybe","contacted"],
      [2,1,"no",null],[0,1,"yes","requested",false]].map(([i,v,interest,status,eligible=true])=>{
      const h=f.households[i], venue=f.event_locations[v];
      if(eligible)(h.accommodation_venues ||= []).push(venue.id);
      return {household_id:h.id,venue_id:venue.id,venue_name:venue.name,interest,status,eligible};
    });
  });
  await refreshFixture(page);
  const stays=page.locator("#overviewAccommodation");
  const follow=stays.locator("#overviewStay"), tabs=page.locator("[data-invite-session]");
  const stages=()=>stays.locator("[data-stay-filter] b").allTextContents();
  const arranged=()=>stays.locator("progress").evaluate(bar=>[bar.value,bar.max]);
  const food=page.locator("#inviteFoodInterest"),tasks=page.locator("#overviewTasks");
  await follow.waitFor();
  assert.ok(await food.isVisible() && await tasks.isVisible());
  await checkColumns(page,width,["invites","rsvp"],["food","stays"],["tasks"]);
  assert.deepEqual(await arranged(),[1,3],"No and ineligible answers do not count as stays");
  assert.equal(await follow.locator("b").textContent(),"2","contacted households still need follow-up");
  assert.deepEqual(await stages(),["1","1","1"]);
  if (width >= 820) {
    const bars=await page.locator(":is(#overviewInvitations,#overviewAttendance,#inviteFoodInterest,#overviewAccommodation) progress")
      .evaluateAll(nodes=>nodes.map(node=>Math.round(node.getBoundingClientRect().top)));
    assert.deepEqual(bars.slice(0,2),bars.slice(2),"paired rows stay aligned when translations wrap");
  }
  assert.ok(await page.locator("#overviewProgress").evaluate(root=>[root,...root.querySelectorAll("section,button,span,h3")]
    .every(el=>el.scrollWidth<=el.clientWidth+1)), "Food and Accommodation fit at "+width+" in "+language);
  if(process.env.RSVP_TEST_ARTIFACTS) await page.locator("#overviewPanel").screenshot({
    path:path.join(out,"follow-up-"+width+"-"+language+".png"),
  });
  await tabs.nth(1).click();
  await checkColumns(page,width,["invites","rsvp"],["food"],["stays"]);
  assert.deepEqual(await arranged(),[1,2]);
  assert.deepEqual(await stages(),["1","0","1"]);
  await tabs.last().click();
  await checkColumns(page,width,["invites"],["rsvp"],["stays"]);
  assert.ok(await tasks.isHidden() && await food.isHidden() && await stays.isVisible());
  assert.deepEqual(await stages(),["0","1","0"]);
  if(language!=="en")return;
  const venue=await page.evaluate(()=>window.__fixtures.event_locations[1].id);
  for(const [key,name] of [["outstanding","Jules & Robin"],["contacted","Jules & Robin"],
      ["requested","Alex Morgan"],["arranged","Jules & Robin"]]){
    if(key==="requested")await tabs.first().click();
    await (key==="outstanding"?follow:stays.locator('[data-stay-filter="'+key+'"]')).click();
    const panel=page.locator("#accommodationRequestsPanel");
    await panel.waitFor();
    assert.equal(await panel.locator("#stayFilter").inputValue(),key);
    assert.equal(await panel.locator("#stayVenue").inputValue(),["outstanding","contacted"].includes(key)?venue:"");
    assert.equal(await panel.locator("article").count(),1);
    assert.ok((await panel.locator("article").innerText()).includes(name));
    await selectWorkTab(page,"invites");
  }
  await page.evaluate(()=>{window.__fixtures.stays=window.__fixtures.stays.filter(a=>!a.eligible || a.interest==="no");});
  await refreshFixture(page);
  await stays.waitFor({state:"hidden"});
  await checkColumns(page,width,["invites","rsvp"],["food"],["tasks"]);
  await page.evaluate(()=>{window.__fixtures.households.forEach(h=>h.food=false);});
  await refreshFixture(page);
  await food.waitFor({state:"hidden"});
  await checkColumns(page,width,["invites"],["rsvp"],["tasks"]);
}
(async () => {
  await new Promise(resolve => server.listen(0,"127.0.0.1", resolve));
  const engine = process.env.RSVP_TEST_BROWSER || "chromium";
  const browser = await require("playwright")[engine].launch();
  try {
    for (const [width, language] of [[1104,"en"],[820,"fo"],[390,"en"],[320,"de"],[320,"en"]]) {
      const page = await browser.newPage({ viewport:{width,height:1100}, hasTouch:width<900, deviceScaleFactor: width === 1104 ? 2 : 1,
        colorScheme: width >= 390 ? "dark" : "light" });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", e=>errors.push(e.message));
      await page.addInitScript(lang=>localStorage.setItem("rsvp-interface-language",lang), language);
      await routeSyntheticSdk(page,[mock,extra,seed].join("\n"));
      await page.goto("http://127.0.0.1:"+server.address().port+"/admin/");
      const panel = page.locator("#overviewPanel"), tabs = panel.locator("[data-invite-session]");
      await tabs.first().waitFor();
      assert.equal(await tabs.count(),3);
      assert.equal(await page.locator("html").getAttribute("lang"),language);
      const attention = page.locator("#inviteAttention");
      const attentionTab = page.locator("#inviteAttentionTab"), badge = attentionTab.locator("b");
      const combined = page.locator("#inviteCombined"), responses = page.locator("#inviteResponses");
      const quick = key => page.locator('[data-invite-quick="' + key + '"]');
      const before = Number(await badge.textContent());
      assert.ok(before>0 && await attention.isHidden());
      await responses.click();
      await responses.press("ArrowRight");
      assert.equal(await attentionTab.getAttribute("aria-selected"),"true");
      assert.ok(await page.locator("#inviteRows").isHidden());
      assert.ok(await page.locator("#inviteSelectionToggle").isHidden());
      assert.ok(await page.locator("#inviteOrderMenus").isHidden());
      const households = attention.locator("article");
      await households.first().waitFor();
      assert.equal(await households.count(),Number(await page.locator("#inviteAttentionCount").textContent()));
      assert.equal(await households.count(),before);
      assert.ok(await attention.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
      const viewTabs = page.locator("#inviteViewTabs");
      assert.ok(await viewTabs.evaluate(n=>[n,...n.children].every(el=>el.scrollWidth<=el.clientWidth+1)), "Invites tabs fit at "+width);
      const late = await households.filter({has:page.locator("time.overdue")}).count();
      assert.ok(late>0 && late<before, "the extension leaves one household within its deadline");
      assert.equal(Number(await quick("overdue").locator("b").textContent()),late);
      await quick("overdue").click();
      assert.equal(await households.count(),late);
      assert.equal(await households.filter({has:page.locator("time.overdue")}).count(),late);
      assert.equal(Number(await badge.textContent()),before);
      assert.equal(await quick("overdue").getAttribute("aria-pressed"),"true");
      await quick("before").click();
      assert.equal(await quick("before").locator("b").textContent(),"1");
      assert.equal(await households.count(),1);
      const unsent = households.filter({hasText:"Taylor Chen"});
      assert.equal(await unsent.locator(".sending-status").getAttribute("data-state"),"blocked");
      assert.equal(await badge.textContent(),String(before));
      assert.ok(await attention.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
      if (language==="en") {
        await unsent.locator('button[data-attention*="Missing contact"]').click();
        await page.locator('dialog.household-details-dialog').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('dialog.household-details-dialog').waitFor({state:"detached"});
      }
      await quick("all").click();
      assert.equal(await households.count(),before);
      if (language==="en") {
        const family = households.filter({hasText:"Jules & Robin"});
        await family.getByText("Organizer follow-up").waitFor({state:"attached"});
        await family.getByText("Waiting for household").waitFor({state:"attached"});
        assert.ok(await family.locator("time.overdue").count());
        await family.getByRole("button",{name:/RSVP · Evening/}).click();
        await page.locator("dialog.rsvp-household-dialog").waitFor();
        const foodAnswer = page.locator("dialog.rsvp-household-dialog .invite-rsvp-food");
        assert.match(await foodAnswer.innerText(), /Garden reception/);
        assert.doesNotMatch(await foodAnswer.innerText(), /Evening celebration/);
        await page.keyboard.press("Escape");
        await page.locator("dialog.rsvp-household-dialog").waitFor({state:"detached"});
        await households.filter({hasText:"Taylor Chen"}).getByRole("button",{name:/Invitation · Evening/}).click();
        await page.locator("dialog.invite-invitation-dialog").waitFor();
        await page.keyboard.press("Escape");
        await page.locator("dialog.invite-invitation-dialog").waitFor({state:"detached"});
      }
      if (process.env.RSVP_TEST_ARTIFACTS) {
        fs.mkdirSync(out,{recursive:true});
        await page.locator(".invite-box-heading").locator("..").screenshot({path:path.join(out,"attention-"+width+"-"+language+".png")});
      }
      await page.locator("#inviteSearchToggle").click();
      await page.locator("#inviteSearch").fill("Alex Morgan");
      await badge.filter({hasText:/^1$/}).waitFor();
      assert.equal(await households.count(),1);
      assert.equal(await quick("overdue").locator("b").textContent(),"0");
      assert.equal(await quick("before").locator("b").textContent(),"0");
      await quick("overdue").click();
      assert.equal(await households.count(),0);
      assert.equal(await badge.textContent(),"1");
      await quick("all").click();
      assert.equal(await households.count(),1, "All preserves the household search");
      await page.locator('[data-invite-remove="search"]').click();
      assert.equal(await households.count(),before);
      await attentionTab.press("ArrowRight");
      assert.equal(await combined.getAttribute("aria-selected"),"true");
      assert.ok(await attention.isHidden() && await page.locator("#inviteRows").isVisible());
      const progress = () => panel.locator("progress:visible").evaluateAll(nodes=>nodes.map(n=>[n.value,n.max]));
      const totals = () => panel.locator("#inviteOverviewTotals span").allTextContents();
      const count = () => page.locator("#inviteRows [data-invite-household]").count();
      const fits = () => panel.evaluate(n=>[n,...n.querySelectorAll("section,button")].every(el=>el.scrollWidth<=el.clientWidth+1));
      assert.deepEqual(await totals(),["3","4"]);
      assert.deepEqual(await progress(),[[2,3],[3,5],[1,2]]);
      await checkColumns(page,width,["invites"],["rsvp"],["food"]);
      assert.ok(await page.locator("#overviewTasks").isHidden(),"no Tasks progress without tasks");
      const invited = name => page.locator("#inviteRows .invite-household").filter({hasText:name});
      const both = invited("Jules & Robin"), summary = both.locator(":scope > summary");
      const details = both.locator(".invite-session-details");
      const numbers = locator => locator.locator("[data-session-number]").evaluateAll(lines=>lines.map(line=>line.dataset.sessionNumber));
      assert.deepEqual(await numbers(summary.locator(".invite-overview-reply")),["1","2"]);
      const single = invited("Taylor Chen");
      assert.deepEqual(await numbers(single.locator("summary .invite-overview-reply")),["2"]);
      assert.equal(await single.locator("summary .invite-session-number").count(),0);
      await single.locator(".invite-compact-name").click();
      const one = single.locator(".invite-session");
      await one.waitFor();
      assert.equal(await one.locator(".invite-session-fact").count(),1,"only attendance applies to this session");
      assert.doesNotMatch(await one.locator("h3").textContent(),/\d/);
      if (language === "en") assert.equal(await one.locator("h3").textContent(),"Session Evening celebration");
      await single.locator(".invite-compact-name").click();
      assert.doesNotMatch(await summary.innerText(), /Garden reception|Evening celebration/);
      const foodIcons = summary.locator('.invite-answer-icon[data-kind="utensils"]');
      if (width < 1024) {
        assert.deepEqual(await foodIcons.evaluateAll(icons=>icons.map(icon=>icon.dataset.state)),["pending"],
          "compact rows show one icon for the applicable menu");
        assert.equal(await summary.locator(".invite-food-interest .invite-answer").count(),0);
      } else {
        assert.deepEqual(await numbers(summary.locator(".invite-food-interest")),["1","2"]);
        assert.deepEqual(await summary.locator(".invite-food-interest .invite-answer").evaluateAll(answers=>answers.map(a=>a.dataset.state)),
          ["pending","unavailable"]);
      }
      assert.ok(await details.isHidden());
      await summary.locator(".invite-compact-name").click();
      await details.waitFor();
      assert.deepEqual(await details.locator(".invite-session-title strong").allTextContents(), ["Garden reception","Evening celebration"]);
      if (width < 1024) {
        assert.ok(await foodIcons.first().isHidden());
        assert.equal(await details.locator('[data-session-number="1"] .invite-session-fact').count(),2);
      }
      assert.equal(await details.locator('[data-session-number="2"] .invite-session-fact').count(),1);
      assert.ok(await both.evaluate(node=>[node,...node.querySelectorAll("summary,.invite-session-lines,.invite-session-details,.invite-session-answer")]
        .every(el=>el.scrollWidth<=el.clientWidth+1)), "numbered session answers fit at "+width);
      if (process.env.RSVP_TEST_ARTIFACTS) await both.screenshot({path:path.join(out,"sessions-"+width+"-"+language+".png")});
      await summary.locator(".invite-compact-name").click();
      assert.ok(await fits());
      if (process.env.RSVP_TEST_ARTIFACTS) {
        fs.mkdirSync(out,{recursive:true});
        await panel.screenshot({path:path.join(out,"overview-"+width+".png")});
      }
      await tabs.first().press("ArrowRight");
      assert.deepEqual(await totals(),["2","3"]);
      assert.deepEqual(await progress(),[[2,2],[3,3],[1,2]]);
      await panel.locator('[data-invite-food-filter="unanswered"]').click();
      assert.equal(await count(),1);
      await tabs.last().click();
      assert.deepEqual(await totals(),["2","2"]);
      assert.deepEqual(await progress(),[[1,2],[0,2]]);
      await checkColumns(page,width,["invites"],["rsvp"]);
      assert.equal(await count(),2,"an unavailable Food filter cannot strand the list");
      assert.equal(await page.locator("#inviteFoodInterest").isVisible(),false);
      assert.equal(await page.locator("#inviteRows [data-invite-column=food]").count(),0);
      await panel.locator('[data-invite-filter="sent-unseen"]').click();
      assert.equal(await count(),1);
      await combined.press("End");
      await households.first().waitFor();
      assert.equal(await households.count(),1, "the current session and filters scope attention");
      assert.equal(await badge.textContent(),"1");
      await attentionTab.press("Home");
      await panel.locator("#overviewBreakdown > summary").click();
      assert.ok(await fits());
      assert.equal(await page.locator("#overviewInventory").isVisible(),false);
      await panel.locator("#inviteOverviewToggle").click();
      assert.equal(await count(),1);
      await panel.locator("#inviteOverviewToggle").click();
      await page.locator(".invite-clear-filters").click();
      assert.equal(await count(),3);
      assert.deepEqual(await totals(),["3","4"]);
      assert.deepEqual(await progress(),[[2,3],[3,5],[1,2]]);
      assert.ok(await fits());
      if (width===1104 || width===390) {
        await attentionTab.click();
        await quick("before").click();
        if (width===1104) {
          await unsent.locator('button[data-attention*="No matching template"]').click();
          await page.locator('[data-settings-tab="templates"][aria-selected="true"]').waitFor();
        } else {
          await unsent.locator('button[data-attention*="Invitation headline uses"]').click();
          await page.locator('#contentTranslationTabs [data-translation-tab="welcome"][aria-selected="true"]').waitFor();
        }
      }
      await checkFollowUp(page,width,language);
      assert.deepEqual(errors,[]);
      await page.close();
      console.log("PASS",engine,width,language,"Needs attention, Before sending, Overdue, keyboard navigation, Main progress, session scope and filters");
    }
  } finally { await browser.close(); server.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
