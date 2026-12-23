// Saved content from simulated APIs only. No live account, event or household.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const { server, mock, extra } = createFoodHarness("translation-coverage", { root: process.env.RSVP_TEST_SITE_ROOT });
const fixture = `
fixtures.event_languages.forEach(row => row.display_name = {en:'English',de:'Deutsch',fo:'Føroyskt'}[row.language_code]);
fixtures.event_languages.push({language_code:'fr',display_name:'Français',enabled:false});
fixtures.food_items[0].recipe_translations={de:'Rezept DE'};
fixtures.food_items[0].admin_comment_translations={de:'Private comment'};
fixtures.event_locations=[{id:'place',name:'School',notes:'Side door'},{id:'retired',name:'Unused',archived_at:'2026-01-01'}];
fixtures.event_content.push({content_key:'venue:place:name',language_code:'de',content_value:'Schule'},
 {content_key:'food:'+fixtures.food_items[0].id+':description',language_code:'fo',content_value:'Alment'});
const coverageRpc=client.rpc;client.rpc=async(name,args)=>{
 const result=await coverageRpc(name,args);
 if(name==='admin_load_data') result.data.invitationTemplates=[
  {id:'tagged',name:'Invitation',channels:['messages'],language_tags:['de','en'],versions:{en:{body:'{invitation_link}'}}}
 ];
 return result;
};`;
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    for (const width of [1160, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 920 }, hasTouch: width < 700 });
      const errors = [];
      page.setDefaultTimeout(5000);
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
      await page.route("**/supabase.min.js", route => route.fulfill({
        contentType: "text/javascript", body: [mock, extra, fixture].join("\n"),
      }));
      await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
      await page.locator("#contentLanguagesToggle").click();
      const overview = page.locator('[data-translation-tab="coverage"]');
      const cell = (section, code) => page.locator('[data-coverage="' + code + '|' + section + '"]');
      const review = page.locator("#coverageReview");
      await overview.click();
      await cell("Venues", "de").waitFor();
      assert.deepEqual(errors, []);
      assert.equal(await page.locator(".coverage-grid thead th").count(), 4);
      assert.match(await cell("Venues", "de").innerText(), /1\/2/);
      assert.match(await cell("Invitation formats", "de").innerText(), /1\/3/);
      assert.equal(await cell("Sessions", "en").count(), 1);
      assert.match(await cell("Guest notes", "fo").innerText(), /1\/1/);
      assert.match(await cell("Recipes", "de").innerText(), /1\/1/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await cell("Venues", "de").click();
      await review.getByRole("button", { name: "Open · School", exact: true }).click();
      assert.ok(await page.locator('[data-translation-record="venue:place"]').evaluate(node => node.open));
      await overview.click();
      await cell("Recipes", "en").click();
      assert.match(await review.innerText(), /Uses Deutsch/);
      await review.getByRole("button").click();
      const dialog = page.getByRole("dialog", { name: "Recipe" });
      assert.match(await dialog.getByRole("tab", {selected:true}).innerText(), /English/);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      const accept = review.getByRole("checkbox", { name: "Accept fallback" });
      await accept.click();
      assert.match(await cell("Recipes", "en").innerText(), /1 accepted/);
      assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /Rezept DE|Private comment/);
      await refreshFixture(page);
      await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
      assert.ok(await accept.isChecked());
      await page.getByRole("checkbox", { name: "Show missing only" }).click();
      await cell("Recipes", "en").click();
      assert.equal(await review.locator(".coverage-entry").count(), 0);
      await page.evaluate(() => window.__fixtures.food_items[0].recipe_text = "English text");
      await refreshFixture(page);
      await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
      await page.evaluate(() => window.__fixtures.food_items[0].recipe_text = "");
      await refreshFixture(page);
      await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
      assert.equal(await accept.isChecked(), false);
      await accept.click();
      await page.evaluate(() => window.__fixtures.food_items[0].recipe_translations.de = "Geändert");
      await refreshFixture(page);
      await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
      assert.equal(await accept.isChecked(), false);
      await page.evaluate(() => {
        window.__accessPermissions.preset = "custom";
        Object.assign(window.__accessPermissions.sections, {food:"none",languages:"view",invites:"none",settings:"none"});
      });
      await refreshFixture(page);
      await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
      assert.equal(await cell("Recipes", "de").count(), 0);
      assert.equal(await cell("Invitation formats", "de").count(), 0);
      await cell("Venues", "de").click();
      assert.equal(await review.locator("input").count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
      console.log("PASS", width, "translation coverage, enabled languages, editor links, fallback choices, filter and permissions");
    }
  } finally { await browser.close(); server.close(); }
})().catch(error => {console.error(error);process.exitCode=1;server.close();});
