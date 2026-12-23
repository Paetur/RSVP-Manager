// Public site and synthetic records only. Never contact a deployed backend.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { server, mock, extra, cleanup } = createPublicFoodHarness("invitation-codes");

const sample = mock + "\n" + extra + `
const deleted = '88888888-2345-4678-9012-012345678912';
const original = client.rpc;
const issued = '2026-10-31T12:00:00Z';
const retired = '2026-11-02T13:15:00Z';
const make = (id, household_id, household_name, status, code) => ({
  id, household_id, household_name, status, code, masked_code:'••••'+code.slice(4),
  issued_at:issued, retired_at:null, household_status:status,
  timeline:[{action:'issued',at:issued}]
});
Object.assign(fixtures.households.find(h=>h.id===h3),{archived_at:retired,invite_code:null});
const codes=[
  make('a',h2,'Example child','active','EFGHJKLM'),
  make('b',h3,'Example hill family','archived','HJKLMNPQ'),
  make('c',deleted,'Deleted household','deleted','WXYZ3456'),
  make('d',null,null,'unknown','BCDF5678')
];
Object.assign(codes[1],{retired_at:retired,reason:'archived'});
codes[1].timeline.push({action:'sent',at:issued,channel:'email'},{action:'opened',at:issued},{action:'retired',at:retired});
window.historyCalls=[];
client.rpc=async(name,args)=>{
  if(name==='admin_deleted_households')return {data:[{
    id:deleted,household_name:'Deleted household',actor:'Organizer',deleted_at:retired,guests:['Example Guest'],codes:1
  }]};
  if(name!=='admin_invitation_code_history')return original(name,args);
  window.historyCalls.push(args);
  if(args.p_reveal){
    if(window.blockReveal)await new Promise(resolve=>window.finishReveal=resolve);
    return {data:{entries:codes.filter(c=>c.id===args.p_reveal),has_more:false}};
  }
  const results=codes.filter(c=>(args.p_status==='all'||c.status===args.p_status)&&
    (!args.p_search||c.code===args.p_search||c.household_name?.includes(args.p_search)));
  return {data:{entries:results.slice(args.p_offset,args.p_offset+3).map(c=>({...c,code:null})),
    has_more:results.length>args.p_offset+3}};
};`;

async function check(engine, width) {
  const browser = await engine.launch();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width, height: 960 }, timezoneId: "UTC" });
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("rsvp-interface-language", "en");
      window.__personalProfile = { rsvp_interface_language: "en", rsvp_interface_date_format: "iso" };
    });
    await routeSyntheticSdk(page, sample);
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await page.locator("#inviteOverviewCounts .invite-stat-row").first().waitFor({ state: "attached" });
    await page.locator("#settingsToggle").click();
    await page.locator('[data-settings-tab="logs"]').click();
    const tab = page.getByRole("tab", { name: "Invitation codes", exact: true });
    const rows = page.locator("#codeRows details");
    const first = rows.first(), second = rows.nth(1);
    assert.equal(await page.evaluate(() => window.historyCalls.length), 0, "Activity does not fetch codes");
    await page.locator("#logActivityTab").press("ArrowRight");
    await first.waitFor();
    assert.equal(await tab.getAttribute("aria-selected"), "true");
    assert.equal(await rows.count(), 3);
    assert.equal(await first.locator("code").textContent(), "••••JKLM");
    assert.doesNotMatch(await page.locator("#codeRows").innerHTML(), /EFGHJKLM|HJKLMNPQ|WXYZ3456/);
    await second.locator("summary").click();
    assert.match(await second.innerText(), /Recorded sent · Email/);
    assert.match(await second.innerText(), /Invitation opened/);
    assert.match(await second.innerText(), /Household archived/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.RSVP_LAYOUT_PREVIEW)
      await page.locator("#invitationCodesPanel").screenshot({ path: process.env.RSVP_LAYOUT_PREVIEW + "/codes-" + width + ".png" });
    const reveal = row => row.getByRole("button", { name: "Reveal code" });
    await reveal(second).click();
    await second.getByRole("button", { name: "Hide code" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.historyCalls.at(-1)), { p_reveal: "b" });
    assert.equal(await second.locator("code").textContent(), "HJKLMNPQ");
    await first.locator("summary").click();
    await reveal(first).click();
    await first.getByRole("button", { name: "Hide code" }).waitFor();
    assert.equal(await second.locator("code").textContent(), "••••MNPQ");
    await first.locator("summary").click();
    await page.waitForFunction(() => document.querySelector("#codeRows code").textContent === "••••JKLM");
    await page.locator("#codeMore").click();
    await rows.last().locator(".code-status").getByText("Unknown").waitFor();
    assert.equal(await rows.count(), 4);
    assert.equal(await page.locator("#codeMore").isVisible(), false);
    await rows.last().locator("summary").click();
    assert.equal(await rows.last().getByRole("button").count(), 1, "no household action for unknown codes");

    await page.locator("#codeSearch").fill("WXYZ3456");
    await page.locator("#codeFrom").fill("2026-10-31");
    await page.locator("#codeTo").fill("2026-10-31");
    await page.locator("#codeStatus").selectOption("deleted");
    await page.waitForFunction(() => document.querySelectorAll("#codeRows details").length === 1);
    assert.equal(await page.locator("#codeSearch").inputValue(), "••••3456");
    assert.deepEqual(await page.evaluate(() => window.historyCalls.at(-1)), {
      p_search: "WXYZ3456", p_status: "deleted", p_limit: 50, p_offset: 0,
      p_from: "2026-10-30T23:00:00.000Z", p_to: "2026-10-31T23:00:00.000Z",
    });
    await page.locator("#codeApply").click();
    await page.waitForFunction(() => !document.querySelector("#codeApply").disabled);
    assert.equal(await page.evaluate(() => window.historyCalls.at(-1).p_search), "WXYZ3456");
    await first.locator("summary").click();
    await first.getByRole("button", { name: "View deletion record" }).click();
    await page.locator("#deletedRows details[open]").waitFor();
    assert.equal(await page.locator("#codeSearch").inputValue(), "");
    assert.equal(await rows.count(), 0);
    for (const [index, target] of [[0, "#householdRows"], [1, "#archivedRows"]]) {
      await page.locator("#settingsToggle").click();
      await rows.nth(index).locator("summary").click();
      await rows.nth(index).getByRole("button", { name: "View household" }).click();
      await page.locator(target + " details[open][data-household-id]").first().waitFor();
    }

    await page.locator("#settingsToggle").click();
    await first.locator("summary").click();
    await page.evaluate(() => { window.blockReveal = true; });
    await reveal(first).click();
    await page.waitForFunction(() => !!window.finishReveal);
    await page.locator("#logActivityTab").click();
    await page.evaluate(() => window.finishReveal());
    await tab.click();
    await first.waitFor();
    assert.doesNotMatch(await page.locator("#codeRows").innerHTML(), /EFGHJKLM/);
    await page.locator("#codeSearch").fill("no-match");
    await page.locator("#codeSearch").press("Enter");
    await page.locator("#codeRows").getByText("No invitation codes match these filters.").waitFor();
    await page.locator("#codeReset").click();
    await first.waitFor();
    await page.evaluate(() => { window.blockReveal = false; });
    await first.locator("summary").click();
    await reveal(first).click();
    await first.getByRole("button", { name: "Hide code" }).waitFor();
    await page.locator("#codeSearch").fill("EFGHJKLM");
    await page.evaluate(() => { window.__accessPermissions.preset = "custom"; });
    await page.locator("#refreshButton").click();
    await page.waitForFunction(() => document.querySelector('[data-settings-tab="logs"]').disabled);
    assert.equal(await rows.count(), 0, "access change removes code history");
    assert.equal(await page.locator("#codeSearch").inputValue(), "");
    assert.deepEqual(errors, []);
  } catch (error) {
    if (errors.length) console.error(errors);
    throw error;
  } finally { await browser.close(); }
}

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await check(chromium, 1366);
    await check(webkit, 390);
    console.log("PASS invitation codes in Chromium and mobile WebKit, including masking, timeline, filters, paging, navigation and access loss.");
  } finally {
    await new Promise(resolve => server.close(resolve));
    cleanup();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
