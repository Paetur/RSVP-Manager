// Synthetic households exercise display, local-only previews and the shared review of venue drafts.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { server, mock, extra } = createFoodHarness("guest-accommodation", { root: process.env.RSVP_TEST_SITE_ROOT });

const fixture = [mock, extra, `
const preview = location.hash.includes("guest-preview=");
const sample = location.hash === "#guest-preview=sample";
const noReply = location.hash === "#no-reply";
const required = location.hash === "#required" || location.hash === "#defer";
const pending = sample || noReply || required || location.hash === "#pending";
const guest = window.__invite;
const eventData = {
 event:{event_name:"Two celebrations",default_language:"en",timezone:"UTC",collapse_completed_responses:location.hash!=="#expand",
   food_enabled:false,accommodation_required:required,accommodation_enabled:location.hash!=="#off"},
 locations:[{id:cat1,name:"Valley Hall",accommodation_enabled:true},{id:cat2,name:"Hill Chapel",accommodation_enabled:true},
   {id:s1,name:"Park",accommodation_enabled:false}],
 sessions:[cat1,cat1,cat2,s1].map((location_id,i)=>({
   id:"s"+i,location_id,name:"Session "+i,starts_at:"2030-07-1"+i+"T15:00:00Z"
 })),
 translations:[{content_key:"venue:"+cat1+":name",language_code:"de",content_value:"Talhalle"}],
};
guest.invitations=eventData.sessions.map((s,i)=>({session_id:s.id,guest_id:guest.guests[0].id,
  requires_rsvp:!(noReply&&i===0),response:pending?null:i===2&&location.hash==="#declined"?"declined":"attending"}));
if(!pending)guest.household.rsvp_state="locked";
if(location.hash==="#defer")guest.household.independent_rsvp=true;
if(location.hash==="#pending"){
  guest.guests.push({id:h1,first_name:"Jamie",last_name:"Example"});
  guest.invitations.push({session_id:"s0",guest_id:h1,requires_rsvp:true,response:null});
}
const allowed=location.hash==="#blocked"?[]:preview&&!sample||location.hash==="#expand"?[cat1]:[cat1,cat2];
guest.accommodation=allowed.map(venue_id=>({venue_id,interest:null,revision:null}));
if(preview&&!sample)Object.assign(guest.accommodation[0],{interest:"yes",people:2,notes:"Existing answer",revision:h1});
window.stayWrites=[];
const admin=client.rpc;
client.rpc=async(name,args)=>name==="admin_guest_preview"?{data:structuredClone({eventData,invitation:guest,food:null})}:admin(name,args);
client.functions.invoke=async(name,{body:{action,args}})=>{
 if(action==="get_invitation_v2")return {data:structuredClone({...guest,eventData})};
 if(action==="submit_guest_review"){
   window.stayWrites.push(args);
   if(window.failStay){window.failStay=false;return {error:{message:"Synthetic network error"}};}
   if(window.staleStay)return {error:{message:"This record changed since you opened it. Refresh to review the latest version."}};
   guest.accommodation=guest.accommodation.map(row=>{
     const item=args.p_accommodation.find(x=>x.venue_id===row.venue_id);
     return item?{...item,revision:h1}:row;
   });
   if (args.p_responses?.length) {
     for (const reply of args.p_responses) Object.assign(guest.invitations.find(link =>
       link.session_id === reply.session_id && link.guest_id === reply.guest_id),
       {response:reply.status, rsvp_locked:true, can_submit_rsvp:false});
     guest.household.has_partial_rsvp = true;
     guest.household.rsvp_state = "open";
   }
   return {data:{accommodation:structuredClone(guest.accommodation),rsvp:{submission_id:"saved"}}};
 }
 return {data:null};
};
`].join("\n");

async function run(engine, width) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 860 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      if (location.protocol === "http:") localStorage.setItem("rsvp-interface-language", "en");
    });
    await routeSyntheticSdk(page, fixture);
    const url = "http://127.0.0.1:" + server.address().port + "/";
    async function open(hash = "") {
      await page.goto("about:blank");
      await page.goto(url + (hash.includes("guest-preview") ? "" : "?ABCDEFGH") + hash);
      await page.locator("#invitationCard").waitFor();
      await page.locator("#rsvpRows fieldset").first().waitFor({ state: "attached" });
    }
    const host = page.locator("#guestAccommodation");
    const nested = page.locator("#invitationCard #guestCompletedResponses #guestAccommodation");
    const step = page.locator("#accommodationStep");
    const cards = host.locator(".guest-stay:not([hidden])");
    const disclosure = host.locator(":scope > summary");
    const isOpen = () => host.evaluate(node => node.open);
    const answer = (session, value, index = 0) =>
      page.locator('#rsvpRows [data-session-id="s' + session + '"][value="' + value + '"]').nth(index).check();
    const first = cards.first(), second = cards.nth(1);
    const pick = (card, answer) => card.locator("button[value=" + answer + "]").click();
    const review = page.locator("#reviewResponses");
    const confirm = page.locator("#confirmRsvp");
    const save = async () => {
      await review.click();
      await confirm.click();
    };
    const writes = () => page.evaluate(() => window.stayWrites);
    const capture = async name => {
      if (process.env.RSVP_LAYOUT_PREVIEW)
        await host.screenshot({ path: process.env.RSVP_LAYOUT_PREVIEW + "/" + name + "-" + width + ".png" });
    };

    await open("#off");
    assert.ok(await host.isHidden());
    await open("#blocked");
    assert.ok(await host.isHidden(), "enabled venues alone do not grant household access");
    await open("#declined");
    assert.equal(await cards.count(), 1);
    await open("#required");
    assert.match(await disclosure.innerText(), /Required/);
    assert.ok(await step.isVisible());
    for (let i=0;i<4;i++) await answer(i, "attending");
    await disclosure.click();
    await page.locator("#saveRsvp").click();
    assert.ok(await isOpen());
    await first.getByText(/Choose an accommodation answer/).waitFor();
    assert.equal(await first.locator("button[value=yes]").evaluate(node=>node===document.activeElement),true);
    assert.ok(await confirm.isHidden());
    await pick(first, "no");
    await review.click();
    await second.getByText(/Choose an accommodation answer/).waitFor();
    assert.ok(await confirm.isHidden());
    await answer(2, "declined");
    await review.click();
    assert.ok(await confirm.isVisible(), "a declined venue does not block review");
    assert.equal(await page.locator(".guest-stay-review").count(),1);
    assert.equal(await page.locator("#accommodationPreview button").count(), 0);
    await page.locator("#editRsvp").click();
    assert.equal(await first.locator("button[value=no]").getAttribute("aria-pressed"), "true");
    await pick(first, "no");
    await page.locator("#saveRsvp").click();
    await first.getByText(/Choose an accommodation answer/).waitFor();
    assert.deepEqual(await writes(), []);
    await open("#defer");
    await answer(0, "attending");
    await pick(first,"maybe");
    await review.click();
    assert.ok(await confirm.isVisible(), "deferred venues do not block another reply");
    await confirm.click();
    const progress = page.locator("#sessionProgress");
    await progress.waitFor();
    assert.equal(await progress.locator("li").count(),4);
    assert.match(await progress.locator("li").first().innerText(),/Saved/);
    assert.match(await progress.locator("li").nth(1).innerText(),/Needs an answer/);
    await progress.getByRole("button").click();
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.sessionId),"s1");
    await answer(1,"attending");
    assert.equal(await cards.count(),2,"two sessions at Valley Hall share a single accommodation answer");
    assert.equal(await first.locator("button[value=maybe]").getAttribute("aria-pressed"),"true");
    await page.locator("#saveRsvp").click();
    await confirm.waitFor();
    assert.equal((await writes()).length,1,"shared stay was saved exactly once");
    await open("#no-reply");
    await answer(1, "declined");
    await answer(2, "declined");
    assert.equal(await cards.count(), 1, "a session requiring no RSVP still offers help");
    await open("#pending");
    await disclosure.waitFor();
    assert.equal(await isOpen(), true, "an unanswered invitation shows optional help before RSVP");
    assert.equal(await cards.count(), 2);
    await pick(first, "yes");
    await first.locator("input[name=people]").fill("2");
    await first.locator("textarea").fill("Unsubmitted request");
    await answer(1, "declined");
    await answer(0, "declined");
    assert.equal(await cards.count(), 2, "one undecided guest keeps the venue visible");
    await answer(0, "declined", 1);
    assert.equal(await cards.count(), 1, "declining both sessions hides only the first venue");
    await host.getByText("Hill Chapel", { exact: true }).waitFor();
    await answer(2, "declined");
    assert.ok(await host.isHidden(), "all declined at the remaining eligible venue");
    await answer(1, "attending");
    await first.getByText("Valley Hall", { exact: true }).waitFor();
    assert.equal(await first.locator("textarea").inputValue(), "Unsubmitted request");
    assert.deepEqual(await writes(), [], "hiding and restoring a draft makes no guest writes");
    await answer(2, "attending");
    assert.equal(await cards.count(), 2);
    await open("#pending");
    await pick(first, "maybe");
    await save();
    await disclosure.filter({ hasText: "1 of 2 saved" }).waitFor();
    assert.equal((await writes()).length, 1, "may save before starting RSVP");
    assert.ok(await page.locator("#rsvpEditor").isVisible());
    assert.equal(await isOpen(), true, "the unanswered venue remains open");
    assert.ok(await step.isVisible());
    await pick(second, "no");
    await save();
    await nested.waitFor();
    assert.ok(await step.isHidden() && !await isOpen());
    assert.ok(await page.locator("#rsvpEditor").isVisible(), "saving before RSVP keeps it editable");
    assert.equal(await page.locator("#rsvpNext").getAttribute("aria-controls"),"rsvpCommentPanel");
    await open("#expand");
    await pick(first, "maybe");
    await save();
    await page.locator("#guestStatus").filter({ hasText: "Accommodation answer saved" }).waitFor();
    assert.equal(await isOpen(), true, "the event can keep saved answers expanded");
    assert.ok(await step.isVisible() && await nested.isHidden());
    await open();
    assert.equal(await host.evaluate(node => node.parentElement.previousElementSibling.id), "foodCard");
    await disclosure.click();
    assert.equal(await isOpen(), false);
    await page.locator("#guestCompletedRsvp > summary").click();
    assert.equal(await isOpen(), false, "RSVP can expand separately");
    await disclosure.click();
    assert.ok(await page.locator("#rsvpReview").isVisible());
    assert.equal(await cards.count(), 2, "group by enabled venues, even across sessions");
    await pick(first, "yes");
    await first.locator("input[name=people]").fill("2");
    await first.locator("textarea").fill("Step-free access");
    await first.locator("input[name=arrival]").fill("2030-07-10");
    await first.locator("input[name=departure]").fill("2030-07-10");
    await review.click();
    assert.ok(await confirm.isHidden());
    assert.deepEqual(await writes(), [], "departure must be after arrival");
    await first.locator("input[name=departure]").fill("2030-07-12");
    await pick(second, "maybe");
    await page.locator("#languageSwitcher [data-language=de]").click();
    await first.getByText("Talhalle", { exact: true }).waitFor();
    await first.getByText("Anzahl der Personen").waitFor();
    assert.equal(await first.locator("textarea").inputValue(), "Step-free access");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await capture("stay-de");
    await page.locator("#languageSwitcher [data-language=en]").click();
    await first.getByText("Valley Hall", { exact: true }).waitFor();
    await capture("stay");
    await review.click();
    await page.locator("#accommodationPreview").getByText("Step-free access").waitFor();
    assert.ok(await host.isHidden());
    assert.equal(await page.locator("#accommodationReviewRows .guest-stay-review").count(), 2);
    assert.equal(await confirm.innerText(), "Save");
    assert.deepEqual(await writes(), []);
    if (process.env.RSVP_LAYOUT_PREVIEW)
      await page.locator("#rsvpReview").screenshot({path: process.env.RSVP_LAYOUT_PREVIEW + "/review-" + width + ".png"});
    await page.evaluate(() => { window.failStay = true; });
    await confirm.click();
    await page.locator("#responseSubmitError").waitFor();
    await page.locator("#editRsvp").click();
    assert.equal(await first.locator("input[name=arrival]").inputValue(), "2030-07-10");
    assert.equal(await second.locator("button[value=maybe]").getAttribute("aria-pressed"), "true");
    await save();
    await page.locator("#guestAccommodation:not([open])").waitFor();
    assert.deepEqual(await disclosure.locator(".guest-answer-name").allTextContents(), ["Valley Hall", "Hill Chapel"]);
    assert.deepEqual(await disclosure.locator(".guest-answer-value").allTextContents(), ["Yes, please", "Not sure yet"]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(await nested.isVisible() && await step.isHidden());
    assert.ok(await page.locator("#rsvpReview").isVisible(), "saving restores a previously open RSVP");
    const sent = await writes();
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0], sent[1]);
    assert.deepEqual(Object.keys(sent[1]).sort(), ["p_accommodation", "p_code"]);
    const [{ venue_id: id1, ...a }, { venue_id: id2, ...b }] = sent[1].p_accommodation;
    assert.deepEqual(a, { interest: "yes", people: 2, expected_revision: null,
      arrival: "2030-07-10", departure: "2030-07-12", notes: "Step-free access" });
    assert.deepEqual(b, { interest: "maybe", expected_revision: null });
    assert.notEqual(id1, id2);
    await disclosure.click();
    await pick(first, "no");
    assert.equal(await disclosure.locator(".guest-answer-row").count(), 0, "an edit is not a saved answer");
    assert.match(await disclosure.innerText(), /1 of 2 saved/);
    await review.click();
    assert.equal(await page.locator("#accommodationPreview button").count(), 0);
    await page.locator("#editRsvp").click();
    assert.equal((await writes()).length, 2);
    assert.equal(await first.locator("button[value=no]").getAttribute("aria-pressed"), "true");
    await pick(first, "yes");
    assert.equal(await first.locator("textarea").inputValue(), "Step-free access");
    assert.equal(await isOpen(), false, "returning to the saved answer collapses Accommodation");
    await disclosure.click();
    await pick(first, "no");
    await page.evaluate(() => { window.staleStay = true; });
    await save();
    await page.locator("#responseSubmitError").filter({ hasText: /Refresh to review/ }).waitFor();
    assert.deepEqual((await writes()).at(-1).p_accommodation, [{ venue_id: id1, interest: "no", expected_revision: "11111111-1111-4111-8111-111111111111" }]);

    await open("#guest-preview=22222222-2222-4222-8222-222222222222");
    assert.equal(await cards.count(), 1, "household preview obeys the same venue access list");
    assert.ok(await nested.isVisible());
    assert.equal(await disclosure.locator(".guest-completed-status").innerText(), "Yes, please");
    assert.equal(await isOpen(), false);
    await disclosure.click();
    assert.equal(await first.locator("textarea").inputValue(), "Existing answer");
    await pick(first, "no");
    await save();
    await disclosure.getByText("No, thanks", { exact: true }).waitFor();
    await disclosure.click();
    await page.locator("#guestStatus").filter({ hasText: "Saved in this preview only" }).waitFor();
    assert.deepEqual(await writes(), []);
    await open("#guest-preview=sample");
    assert.equal(await cards.count(), 2, "sample preview follows its synthetic venue grants");
    for (const row of await page.locator("#rsvpRows fieldset").all())
      await row.locator("input[value=attending]").check();
    assert.ok(await host.isVisible());
    await page.locator("#saveRsvp").click();
    await page.locator("#confirmRsvp").click();
    await first.waitFor();
    assert.equal(await cards.count(), 2);
    await pick(first, "maybe");
    await save();
    await page.locator("#guestStatus").filter({ hasText: "Saved in this preview only" }).waitFor();
    assert.deepEqual(await writes(), []);
    assert.deepEqual(errors, []);
    console.log("PASS", engine.name(), width, "accommodation eligibility, per-venue drafts, dates, languages, retry, stale updates and previews");
  } finally { await browser.close(); }
}
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(chromium, 1100);
    await run(webkit, 360);
  } finally { server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
