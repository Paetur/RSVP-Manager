// The real administrator UI and downloads with a synthetic directory. The RPC
// itself is exercised with the production schema in household-import-db.cjs.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium, webkit } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const files = require("../js/household-transfer.js");
const { server, mock, extra, cleanup } = createPublicFoodHarness("household-transfer");
const sample = mock + "\n" + extra + `
fixtures.households[2].archived_at='2026-11-02T10:00:00Z';
fixtures.households[1].notes='Keep this private';
fixtures.event_settings[0].is_published=true;
const realRpc=client.rpc;
window.reviews=[];window.imported=[];
client.rpc=async(name,args)=>{
 if(name==='admin_deleted_households')return {data:[]};
 if(name!=='admin_import_households')return realRpc(name,args);
 const rows=args.p_households;
 if(!args.p_apply){
   window.reviews.push(rows);
   if(window.delayPreview)await new Promise(resolve=>window.finishPreview=resolve);
   return {data:{duplicates:rows.filter(h=>h.household_name==='Example child').map(h=>h.key),imported:0}};
 }
 if(window.conflict)return {error:{message:'Household list changed. Review the import again.'}};
 window.imported.push(rows);
 for(const h of rows)fixtures.households.push({id:crypto.randomUUID(),household_name:h.household_name,language:h.language,
   planning_group_id:h.planning_group_id,rsvp_state:'open',sort_order:3});
 return {data:{duplicates:[],imported:rows.length}};
};`;
async function check(engine, width) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 840 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem("rsvp-interface-language", "en");
      localStorage.setItem("event-appearance", "dark");
    });
    await routeSyntheticSdk(page, sample);
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await page.locator('[data-tab="households"]').click();
    const tab = page.locator("#householdsTransfer");
    await tab.click();
    assert.equal(await page.locator("#householdTools").isVisible(), false);
    const panel = page.locator("#householdTransfer");
    const button = name => panel.getByRole("button", { name, exact: true });
    const getFile = async name => {
      const wait = page.waitForEvent("download");
      await button(name).click();
      const download = await wait;
      return fs.readFileSync(await download.path(), "utf8");
    };
    const capture = async key => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      if (process.env.RSVP_LAYOUT_PREVIEW)
        await page.locator('[data-panel="households"]').screenshot({path:process.env.RSVP_LAYOUT_PREVIEW+"/"+key+"-"+width+".png"});
    };
    const choose = (text, name = "guests.csv") => panel.locator('input[type="file"]').setInputFiles({
      name, mimeType: name.endsWith(".csv") ? "text/csv" : "application/json", buffer: Buffer.from(text),
    });
    const template = await getFile("CSV template");
    assert.equal(files.parse(template, "csv").length, 2);
    await button("Export").click();
    const everyone = panel.getByRole("checkbox", { name: "Select all" });
    const child = panel.getByRole("checkbox", { name: "Example child" });
    assert.equal(await panel.locator(".transfer-row").count(), 2);
    await capture("roster-export");
    await everyone.uncheck();
    assert.ok(await button("Export selected").isDisabled());
    await child.check();
    const json = await getFile("Export selected");
    assert.doesNotMatch(json, /Keep this private|EFGHJKLM|Invitation note|rsvp_status|invite_code/);
    const [record] = files.parse(json, "json");
    assert.equal(record.parent_key, "");
    assert.equal(record.guests.length, 2);
    await panel.getByLabel("File format").selectOption("csv");
    assert.deepEqual(files.parse(await getFile("Export selected"), "csv"), [record]);
    await button("Import").click();
    await choose('{"payload":{"tables":{}}}', "backup.json");
    await panel.locator('.form-feedback[data-state="error"]').waitFor();
    assert.equal(await page.evaluate(() => window.reviews.length), 0);
    await choose(json, "source.json");
    const add = button("Import selected");
    await add.waitFor();
    assert.ok(await add.isDisabled());
    assert.ok(await child.isDisabled());
    await choose(template + "h3,Example child,en,Alex,Guest,,\r\nh4,Jo Reed,sv,Jo,Reed,,\r\n");
    await panel.getByRole("checkbox", { name: "Lee" }).waitFor();
    assert.equal(await panel.locator(".transfer-row").count(), 4);
    await panel.getByLabel("Top-level group for unmatched households").selectOption("group_b");
    await page.waitForFunction(() => window.reviews.at(-1)[0].planning_group_id === "group_b");
    await panel.getByLabel("Default language").selectOption("fo");
    await page.waitForFunction(() => window.reviews.at(-1).at(-1).language === "fo");
    const search = panel.getByRole("searchbox");
    await search.fill("Lee");
    assert.equal(await panel.locator(".transfer-row:visible").count(), 1);
    await everyone.uncheck();
    await search.fill("");
    await panel.getByLabel("Default language").selectOption("de");
    await page.waitForFunction(() => window.reviews.at(-1).at(-1).language === "de");
    assert.ok(!await panel.getByRole("checkbox", { name: "Lee" }).isChecked());
    await capture("roster-import");
    await add.click();
    const dialog = page.locator("dialog.admin-confirmation");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    assert.deepEqual(await page.evaluate(() => window.imported), []);
    await page.evaluate(() => { window.conflict = true; });
    await add.click();
    await dialog.locator("[data-inline-confirm]").click();
    await panel.getByText("Household list changed. Review the import again.").waitFor();
    await page.evaluate(() => { window.conflict = false; });
    assert.ok(!await panel.getByRole("checkbox", { name: "Lee" }).isChecked());
    await add.click();
    await dialog.locator("[data-inline-confirm]").click();
    await page.getByRole("tab", { name: "Active (4)" }).waitFor();
    const [imported] = await page.evaluate(() => window.imported);
    assert.deepEqual(imported.map(h => h.household_name), ["Alex and Sam", "Jo Reed"]);
    assert.equal(imported[1].language, "de");
    assert.equal(imported[0].planning_group_id, "group_b");
    await page.evaluate(() => { window.delayPreview = true; });
    await choose(template);
    await page.waitForFunction(() => !!window.finishPreview);
    await button("Cancel").click();
    await page.evaluate(() => window.finishPreview());
    await button("CSV template").waitFor();
    assert.equal(await add.count(), 0);
    await page.evaluate(() => { window.__accessPermissions.preset = "view"; window.__accessPermissions.sections.households = "view"; });
    await refreshFixture(page);
    await page.waitForFunction(() => document.querySelector("#householdsTransfer").disabled);
    assert.equal(await panel.textContent(), "");
    assert.equal(await page.locator("#householdsActive").getAttribute("aria-selected"), "true");
    assert.deepEqual(errors, []);
    console.log("PASS", engine.name(), width, "household CSV and JSON, selections, review, stale duplicate, cancellation and permissions");
  } finally { await browser.close(); }
}
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await check(chromium, 1160);
    await check(webkit, 360);
  } finally { server.close(); cleanup(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
