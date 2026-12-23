// Exercise the real Invites rows with two sessions, synthetic answers and a live change.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { server, mock, extra, out } = createFoodHarness("invites-session-summaries", {
  root: process.env.RSVP_TEST_SITE_ROOT, out: process.env.RSVP_TEST_ARTIFACTS,
});
const seed = `
Object.assign(fixtures.event_settings[0], {food_stage:"interest",food_enabled:true,accommodation_enabled:true});
const second = crypto.randomUUID(), venue = crypto.randomUUID();
fixtures.event_locations = [{ id:venue, name:"North Hall", accommodation_enabled:true }];
fixtures.event_sessions[0].name = "Garden reception";
fixtures.event_sessions.push({id:second,name:"Evening celebration",is_active:true,sort_order:2,
  requires_rsvp:true,location_id:venue,food_mode:"separate"});
fixtures.event_content.push(
  {language_code:"de",content_key:"session:"+second+":name",content_value:"Abendfeier"},
  {language_code:"de",content_key:"venue:"+venue+":name",content_value:"Nordsaal"});
const household = fixtures.households.find(h=>h.id===h2);
Object.assign(household,{parent_id:null,household_name:"Alex & Jamie Morgan",rsvp_state:"locked",
  food:true,food_interest:true,accommodation_venues:[venue]});
fixtures.households=[household];
fixtures.household_session_defaults=[s1,second].map(session_id=>({household_id:h2,session_id,is_invited:true}));
fixtures.guest_session_responses=fixtures.guests.flatMap((g,i)=>[s1,second].map(session_id=>({
  guest_id:g.id,session_id,rsvp_status:i && session_id===second?"declined":"attending",confirmed:true
})));
const menus=[{household_id:h2,session_id:second,enabled:true,interest:false,claims:{}}];
const stays=[{household_id:h2,venue_id:venue,venue_name:"North Hall",eligible:true,interest:"yes",status:"requested",revision:"a",people:1,notes:"Private details"}];
const topic="rsvp:guest-overview:food";
const previous=client.rpc;
let notify;
client.channel=()=>({on(type,filter,handler){notify=handler;return this},subscribe(fn){fn("SUBSCRIBED")}});
client.removeChannel=()=>{};
window.changeSecondAnswer=()=>{menus[0].interest=true;notify()};
client.rpc=async(name,args)=>{
  if(name==="admin_guest_overview")return {data:structuredClone({realtime:true,topics:[topic],
    households:[household],guests:fixtures.guests,responses:fixtures.guest_session_responses,claims:[],
    sessionFood:menus,accommodation:stays,submissions:0,overrides:[]})};
  const result=await previous(name,args);
  if(name==="admin_load_data")Object.assign(result.data,{sessionFood:structuredClone(menus),accommodation:stays});
  return result;
};`;

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const engine = process.env.RSVP_TEST_BROWSER || "chromium";
  const browser = await require("playwright")[engine].launch();
  try {
    for (const [width, language] of [[1280,"en"],[820,"fo"],[390,"en"],[320,"de"]]) {
      const page = await browser.newPage({viewport:{width,height:1080},colorScheme:"dark",hasTouch:width<1024});
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", e=>errors.push(e.message));
      await page.addInitScript(lang=>localStorage.setItem("rsvp-interface-language",lang),language);
      await routeSyntheticSdk(page,[mock,extra,seed].join("\n"));
      await page.goto("http://127.0.0.1:"+server.address().port+"/admin/");
      const row = page.locator("#inviteRows .invite-household"), summary = row.locator(":scope > summary");
      const details = row.locator(".invite-session-details");
      const food = summary.locator(".invite-food-interest .invite-answer");
      const stay = summary.locator(".invite-accommodation-answer .invite-answer");
      const name = summary.locator(".invite-compact-name");
      await name.waitFor();
      assert.doesNotMatch(await summary.innerText(), /Garden reception|Evening celebration|North Hall/);
      const icons = summary.locator(".invite-answer-icon");
      if (width < 1024) {
        assert.equal(await food.count() + await stay.count(), 0);
        assert.deepEqual(await icons.evaluateAll(els=>els.map(el=>[el.dataset.kind,el.dataset.mark])),
          [["utensils","yes"],["utensils","no"],["bed","yes"]]);
        assert.ok(await icons.evaluateAll(els=>els.every(el=>el.getAttribute("aria-label") && el.offsetHeight &&
          getComputedStyle(el.querySelector("svg")).stroke !== "none")));
      } else assert.deepEqual(await stay.evaluateAll(els=>els.map(el=>el.dataset.state)),["unavailable","follow-up"]);
      if (process.env.RSVP_TEST_ARTIFACTS && width <= 390) {
        fs.mkdirSync(out,{recursive:true});
        await row.screenshot({path:path.join(out,"invites-collapsed-"+width+".png")});
      }
      const divider = () => summary.evaluate(el=>getComputedStyle(el).borderBottomWidth);
      const collapsedDivider = await divider();
      await name.click();
      await details.waitFor();
      assert.equal(await divider(),"0px");
      const titles = details.locator(".invite-session-title");
      const lines = details.locator(".invite-session-description");
      const rsvp = details.locator(".invite-rsvp-title");
      assert.deepEqual(await titles.locator("strong").allTextContents(),["Garden reception",language==="de" ? "Abendfeier" : "Evening celebration"]);
      if (language === "de") assert.match(await details.locator(".invite-session-place").last().innerText(), /Nordsaal/);
      assert.equal(await lines.first().locator(".invite-session-fact").count(),2);
      assert.equal(await lines.last().locator(".invite-session-fact").count(),3);
      if (width < 1024) assert.ok(await icons.first().isHidden());
      else assert.ok(await summary.locator(".invite-accommodation-answer .invite-session-answer").first().isHidden());
      // The activity lookup replaces the session details after expansion. Measure
      // the entire layout in one browser task so every box belongs to the same render.
      const boxes = await row.evaluate(el => {
        const facts = el.querySelector(".invite-session-details");
        const descriptions = facts.querySelectorAll(".invite-session-description");
        return [
          el.querySelector(".invite-expanded-popup-actions"), facts.querySelector(".invite-session-title"),
          descriptions[0], descriptions[descriptions.length - 1], facts.querySelector(".invite-rsvp-title"),
          facts.querySelector('[data-shortcut-fact="last_sent"]'),
        ].map(node => {
          const { y, height } = node.getBoundingClientRect();
          return { y, height };
        });
      });
      assert.ok(boxes.every(box => box.height > 0), "all expanded row elements have layout boxes");
      const [bar, title, answer, last, heading, sent] = boxes;
      assert.ok(bar.y+bar.height <= title.y && title.y+title.height <= answer.y+1 &&
        last.y+last.height <= heading.y+1 && heading.y+heading.height <= sent.y+1,
        "actions, session headings and answers, then RSVP and invitation activity");
      if (width === 1280) assert.equal(await lines.last().locator(".invite-session-fact")
        .evaluateAll(nodes=>new Set(nodes.map(n=>Math.round(n.getBoundingClientRect().y))).size),1);
      assert.doesNotMatch(await details.textContent(), /Private details/);
      assert.doesNotMatch(await lines.first().textContent(), /Accommodation|North Hall/);
      if (process.env.RSVP_TEST_ARTIFACTS) {
        fs.mkdirSync(out,{recursive:true});
        await row.screenshot({path:path.join(out,"invites-"+width+".png")});
      }
      assert.ok(await row.evaluate(n=>[n,...n.querySelectorAll("summary,.invite-session-lines,.invite-session-answer")]
        .every(el=>el.scrollWidth<=el.clientWidth+1)), "answers fit at "+width);
      if (language === "en") {
        assert.deepEqual(await summary.locator(".invite-overview-reply .invite-session-answer").allTextContents(),
          ["1: Replied 2/2","2: Replied 2/2"]);
        if (width === 1280) assert.deepEqual(await food.allTextContents(),["Yes","No"]);
        assert.deepEqual(await titles.allTextContents(),["Session 1 Garden reception","Session 2 Evening celebration"]);
        assert.equal(await rsvp.innerText(),"RSVP");
        assert.deepEqual(await lines.first().locator(".invite-session-fact").allTextContents(),["2 Attending","Can bring food"]);
        assert.deepEqual(await lines.last().locator(".invite-fact-text").allTextContents(),
          ["1 Attending · 1 Not attending","Can’t bring food","Accommodation requested · 1 guest"]);
        if (width === 390) assert.match(await lines.last().innerText(), /Accommodation requested/);
        const opened = await row.elementHandle();
        await page.waitForFunction(()=>typeof notify==="function");
        await page.evaluate(()=>window.changeSecondAnswer());
        if (width === 390) await summary.locator('[data-kind="utensils"][data-mark="yes"]').nth(1).waitFor({state:"attached"});
        else await food.last().filter({hasText:"Yes"}).waitFor();
        assert.match(await lines.last().innerText(),/Can bring food/);
        assert.ok(await opened.evaluate(node=>node.open && node.isConnected));
        await page.locator("dialog.admin-change-alert").getByRole("button",{name:"Dismiss"}).click();
        await name.click();
        await details.waitFor({state:"hidden"});
        assert.equal(await divider(),collapsedDivider);
        await page.locator("#inviteResponses").click();
        assert.deepEqual(await row.locator("summary .invite-food-interest .invite-answer").allTextContents(),["Yes","Yes"]);
        await page.locator("#inviteSessionTree [data-invite-session]").last().click();
        assert.equal(await row.locator("summary .invite-overview-reply .invite-session-answer").textContent(),"2: Replied 2/2");
        await name.click();
        await titles.waitFor();
        assert.equal(await titles.textContent(),"Session 2 Evening celebration");
      }
      assert.deepEqual(errors,[]);
      console.log("PASS",engine,width,language,"numbered session answers and household expansion");
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;server.close();});
