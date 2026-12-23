const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
// Actual UI with synthetic APIs only. No live accounts or event data.
const { chromium, webkit } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { root, out, server, mock, extra, stageExtra } =
  createFoodHarness("recipe-dialog");
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    for (const width of [320, 390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 950 } }),
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "en"),
      );
      await page.route("**/supabase.min.js", (r) =>
        r.fulfill({
          contentType: "text/javascript",
          body:
            mock +
            "\n" +
            extra +
            "\n" +
            stageExtra +
            `
            fixtures.event_languages.forEach(l => l.display_name = {en:'English',fo:'Føroyskt',de:'Deutsch'}[l.language_code]);
            const dish = fixtures.food_items[0];
            dish.recipe_text = 'Mix flour and water.';
            dish.updated_at = '2026-01-01T00:00:00Z';
            fixtures.event_content.push({content_key:'food:'+dish.id+':name',language_code:'de',content_value:'Kartoffelchips'});
            const foodFrom=client.from;
            window.__writes=[];
            client.from=function(name){
              const table=foodFrom.call(this,name);
              if(name==='food_items') table.update=changes=>({
                eq(key,value){ if(dish[key]!==value) throw Error('Wrong food row or revision');return this; },
                async select(){
                  if(window.__conflict)return {data:[]};
                  window.__writes.push(changes);
                  Object.assign(dish,changes);
                  return {data:[{id:dish.id}]};
                }
              });
              return table;
            };`,
        }),
      );
      await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
      await page.waitForFunction(
        () => document.querySelector("#inviteOverviewCounts .invite-stat-row"),
      );
      await page.evaluate(() => {
        window.__prints = [];
        window.RSVP.printRecipe = (name, text) => {
          window.__prints.push({ name, text });
          return true;
        };
      });
      await page.locator("[data-tab=food]").click();
      await page.locator("#foodCategoriesTab").click();
      const item = page.locator(".food-compact-item").first(),
        trigger = item.getByRole("button", { name: "Recipe", exact: true });
      assert.equal(await item.evaluate(node => node.open), false);
      assert.ok(await trigger.isVisible(), "Recipes are accessible from the closed dish row");
      const showRecipe = () => trigger.click();
      await showRecipe();
      let dialog = page.getByRole("dialog", { name: "Recipe", exact: true });
      assert.equal(await dialog.evaluate((node) => node.matches(":modal")), true);
      assert.equal(await dialog.locator("input,textarea").count(), 0);
      assert.equal(await dialog.getByRole("button").count(), 3);
      assert.equal(
        await dialog.getByRole("button", { name: /^Edit/ }).count(),
        1,
      );
      await dialog.getByRole("button", { name: "Print", exact: true }).click();
      assert.deepEqual(await page.evaluate(() => window.__prints), [
        { name: "Chips", text: "Mix flour and water." },
      ]);
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await item.evaluate(node => node.open), false);
      assert.equal(
        await trigger.evaluate((n) => document.activeElement === n),
        true,
      );

      await showRecipe();
      dialog = page.getByRole("dialog", { name: "Recipe", exact: true });
      await dialog.getByRole("button", { name: /^Edit/ }).click();
      dialog = page.getByRole("dialog", { name: "Recipe", exact: true });
      assert.equal(await dialog.evaluate((node) => node.matches(":modal")), true);
      assert.equal(await dialog.locator("textarea:visible").count(), 1);
      assert.equal(await dialog.getByRole("tab", { name: /Unsaved changes/ }).count(), 0);
      const input = dialog.getByRole("textbox");
      const german = dialog.getByRole("tab", { name: /^Deutsch/ });
      const english = dialog.getByRole("tab", { name: /^English/ });
      const submit = dialog.getByRole("button", { name: "Save all" });
      assert.equal(await submit.isDisabled(), true);
      await german.click();
      assert.equal(await input.inputValue(), "");
      await dialog.locator(".recipe-reference summary").click();
      assert.match(await dialog.locator(".recipe-reference").innerText(), /Mix flour/);
      await input.fill("Mehl und Wasser mischen.");
      assert.equal(await dialog.getByRole("tab", { name: /Unsaved changes/ }).count(), 1);
      await german.press("Home");
      assert.equal(await input.inputValue(), "Mix flour and water.");
      await input.fill("");
      await german.click();
      assert.equal(await input.inputValue(), "Mehl und Wasser mischen.");
      await dialog.getByRole("button", { name: "Preview" }).click();
      assert.deepEqual(await page.evaluate(() => window.__prints.at(-1)), {
        name: "Kartoffelchips", text: "Mehl und Wasser mischen.",
      });
      await page.evaluate(() => { window.__conflict = true; });
      await submit.click();
      await dialog.locator('.form-feedback[data-state="error"]').waitFor();
      assert.equal(await input.inputValue(), "Mehl und Wasser mischen.");
      await page.evaluate(() => { window.__conflict = false; });
      await submit.click();
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => window.__writes.length === 1);
      assert.deepEqual(await page.evaluate(() => window.__writes.map(w => [w.recipe_text, w.recipe_translations])),
        [[null, { de: "Mehl und Wasser mischen." }]]);
      await showRecipe();
      assert.equal(await english.getAttribute("aria-selected"), "true");
      assert.match(await dialog.locator(".recipe-fallback").innerText(), /German/);
      assert.equal(await dialog.locator(".recipe-reading").getAttribute("lang"), "de");
      await german.click();
      assert.equal(await dialog.locator(".recipe-fallback").isVisible(), false);
      await dialog.getByRole("button", { name: /^Edit/ }).click();
      assert.equal(await input.inputValue(), "Mehl und Wasser mischen.");
      await input.fill("Discard me");
      assert.equal(
        await dialog
          .getByRole("button", { name: "Preview", exact: true })
          .count(),
        1,
      );
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.evaluate(() => {
        window.__accessPermissions.preset = "custom";
        window.__accessPermissions.sections.food = "view";
      });
      await refreshFixture(page);
      await page.waitForFunction(
        () => !document.querySelector("#refreshButton").disabled,
      );
      await showRecipe();
      dialog = page.getByRole("dialog", { name: "Recipe", exact: true });
      assert.equal(await dialog.locator("textarea").count(), 0);
      assert.equal(await dialog.getByRole("button", { name: /^Edit/ }).count(), 0);
      assert.equal((await dialog.locator(".recipe-reading").innerText()).trim(), "Mehl und Wasser mischen.");
      assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
      assert.equal(
        await dialog
          .getByRole("button", { name: "Print", exact: true })
          .count(),
        1,
      );
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        true,
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(
      "PASS recipe tabs, German-only fallback, one save, retry, Cancel, localized print, focus, permissions and phone/desktop bounds.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
