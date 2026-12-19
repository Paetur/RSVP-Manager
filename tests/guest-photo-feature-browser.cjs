// Guest links, organizer previews and resumed tabs use the event's photo switch.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { server, mock, extra } = createFoodHarness("guest-photo-feature", { root: process.env.RSVP_TEST_SITE_ROOT });

const fixture = [mock, extra, `
const admin = client.rpc;
const eventData = {
  event: { event_name:"Example", default_language:"en", food_enabled:false, timezone:"UTC",
    photos_enabled:location.hash==="#legacy" ? undefined : (location.hash==="#enabled" || location.hash==="#guest-preview=sample") },
  sessions:[{id:s1,name:"Ceremony"}], locations:[], translations:[],
};
window.photoCalls = [];
const request = window.fetch;
window.fetch = async (url, options) => {
  if (!String(url).includes("/functions/v1/photo-sharing")) return request(url,options);
  window.photoCalls.push(JSON.parse(options.body));
  return Response.json({settings:{mode:"supabase",uploadsOpen:true,maxPerHousehold:20},remaining:20,photos:[]});
};
const invite = window.__invite;
client.rpc=async(name,args)=>name==="admin_guest_preview" ? {data:structuredClone({
  eventData,invitation:invite,food:null,
})}:admin(name,args);
client.functions.invoke=async(_, {body:{action}})=>{
  if (action==="get_invitation_v2") return {data:structuredClone({...invite,eventData})};
  if (action==="submit_household_rsvp") {
    invite.household.rsvp_state="locked";
    invite.invitations[0].response="attending";
    eventData.event.photos_enabled=false;
    return {data:{submission_id:"test"}};
  }
  return {data:null};
};
`].join("\n");

async function run(engine, width) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(7000);
    await routeSyntheticSdk(page, fixture);
    const photos = page.locator("#guestPhotoSharing");
    const calls = () => page.evaluate(() => window.photoCalls);
    async function open(hash = "") {
      await page.goto("about:blank");
      const code = hash.startsWith("#guest-preview=") ? "" : "?ABCDEFGH";
      await page.goto("http://127.0.0.1:" + server.address().port + "/" + code + hash);
      await page.locator("#saveRsvp").waitFor();
    }
    async function resume() {
      await page.evaluate(async () => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("online"));
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        document.dispatchEvent(new Event("visibilitychange"));
        await window.RSVP_PHOTO_SHARING.refresh();
      });
    }
    async function submit() {
      await page.locator("#rsvpRows [value=attending]").check();
      await page.locator("#saveRsvp").click();
      await page.locator("#confirmRsvp").click();
      await page.locator("#guestStatus.success").waitFor();
    }

    for (const hash of ["", "#guest-preview=22222222-2222-4222-8222-222222222222"]) {
      await open(hash);
      await resume();
      assert.ok(await photos.isHidden());
      assert.equal(await photos.locator(".guest-photo-panel").count(), 0);
      await submit();
      await resume();
      assert.ok(await photos.isHidden());
      assert.deepEqual(await calls(), [], "disabled on initial load, after attendance and tab resume");
    }
    await open("#guest-preview=sample");
    await photos.waitFor();
    assert.equal((await calls())[0].action, "preview-state");
    await open("#legacy");
    await photos.waitFor();
    assert.equal((await calls())[0].action, "state");
    await open("#enabled");
    await photos.waitFor();
    await submit();
    await photos.waitFor({ state: "hidden" });
    const initial = await calls();
    await resume();
    assert.deepEqual(await calls(), initial, "disabling an active invitation stops future reads");
    assert.ok(await photos.isHidden());
    assert.deepEqual(errors, []);
    console.log("PASS", engine.name(), width, "guest Photo Sharing switch, previews, legacy settings and tab resume");
  } finally { await browser.close(); }
}

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await run(chromium, 1150); await run(webkit, 375); }
  finally { server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
