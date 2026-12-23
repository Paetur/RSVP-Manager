// Actual UI with synthetic APIs only. No live accounts or event data.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { root, out, server, mock, extra, stageExtra } =
  createFoodHarness("item-controls");
const lifecycleFixture = `\nfixtures.other_categories=[{id:'77777777-7777-4777-8777-777777777777',name:'Preparations',sort_order:1,updated_at:'2026-11-12T10:00:00Z'}];fixtures.other_items=[{id:'88888888-1111-4111-8111-111111111111',category_id:fixtures.other_categories[0].id,item:'Unused task',status:'open',assigned_to:'',notes:'',updated_at:'2026-11-12T10:00:00Z'},{id:'88888888-2222-4222-8222-222222222222',category_id:fixtures.other_categories[0].id,item:'Assigned task',status:'assigned',assigned_to:'Example helper',notes:'Keep this',updated_at:'2026-11-12T10:00:00Z'}];for(const f of fixtures.food_items)f.updated_at='2026-11-12T10:00:00Z';const lifecycleRpc=client.rpc;client.rpc=async(n,a)=>{if(n==='admin_item_lifecycle'){(window.__lifecycleCalls??=[]).push(a);const rows=fixtures[a.p_entity],i=rows.findIndex(x=>x.id===a.p_id),item=rows[i];const bound=a.p_entity==='food_items'?!!item.food_group_id||fixtures.food_claims.some(c=>c.food_item_id===item.id):!!item.assigned_to||item.status!=='open';if(a.p_action==='inspect')return {data:{bound,archived:!!item.archived_at,updated_at:item.updated_at}};if(a.p_action==='delete')rows.splice(i,1);else{item.archived_at=a.p_action==='archive'?'2026-11-12T11:00:00Z':null;item.updated_at='2026-11-12T11:00:00Z';}return {data:{deleted:a.p_action==='delete'}};}if(n==='admin_delete_food_category'){window.__categoryDeletes=(window.__categoryDeletes||0)+1;fixtures.food_categories=fixtures.food_categories.filter(c=>c.id!==a.p_category_id);return {data:null};}return lifecycleRpc(n,a);};`;
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 1100 } });
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("dialog", (d) => d.accept());
      async function decide(verb, record) {
        const dialog = page.locator("dialog.admin-confirmation");
        const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
        const apply = dialog.getByRole("button", { name: verb, exact: true });
        await dialog.waitFor();
        assert.ok((await dialog.locator("h2").textContent()).includes(record));
        assert.deepEqual(await dialog.locator("button").allTextContents(), ["Cancel", verb]);
        assert.ok(await cancel.evaluate(n => n === document.activeElement));
        assert.ok(await dialog.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
        assert.ok(await apply.locator("svg").isVisible());
        assert.equal(await apply.getAttribute("data-ui-action"), verb.toLowerCase());
        assert.equal(await apply.evaluate(n => n.classList.contains("delete-action")), verb === "Delete");
        if (process.env.RSVP_POPUP_PREVIEW && record.includes("task"))
          await dialog.screenshot({ path: path.join(process.env.RSVP_POPUP_PREVIEW, verb+"-"+width+".png") });
        await page.keyboard.press("Tab");
        assert.ok(await apply.evaluate(n => n === document.activeElement));
        await apply.click();
        await dialog.waitFor({ state: "detached" });
      }

      await page.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "en"),
      );
      await page.route("**maps.google.com/**", (r) =>
        r.fulfill({ contentType: "text/html", body: "Map fixture" }),
      );
      await page.route("**/supabase.min.js", (r) =>
        r.fulfill({
          contentType: "text/javascript",
          body: mock + "\n" + extra + "\n" + stageExtra + lifecycleFixture,
        }),
      );
      await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
      await page.waitForFunction(
        () => document.querySelector("#inviteOverviewCounts .invite-stat-row"),
      );

      await page.locator("[data-tab=food]").click();
      await page.locator("#foodCategoriesTab").click();
      const category = page.locator("[data-food-category-id]").first();
      await category
        .getByRole("button", { name: "Rename food category", exact: true })
        .click();
      const editor = page.locator("dialog.food-category-dialog");
      assert.equal(await editor.getByRole("textbox").count(), 1);
      assert.equal(await editor.locator(".food-language-action").count(), 0);
      assert.ok(await editor.getByRole("tab").count() > 0);
      await editor
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
      await category
        .getByRole("button", { name: "Rename food category", exact: true })
        .click();
      await editor
        .getByRole("button", { name: "Delete category", exact: true })
        .click();
      await editor.locator(".form-feedback[data-state=error]").waitFor();
      assert.equal(await page.evaluate(() => window.__categoryDeletes || 0), 0);
      await editor.getByRole("button", { name: "Cancel", exact: true }).click();
      const coffee = page
        .locator(".food-compact-item")
        .filter({ hasText: "Coffee" });
      await coffee.evaluate((n) => (n.closest(".food-category").open = true));
      await coffee
        .getByRole("button", { name: "Edit food item", exact: true })
        .click();
      await page.locator("dialog.food-item-dialog .item-lifecycle-actions")
        .getByRole("button", { name: "Delete", exact: true })
        .click();
      await decide("Delete", "Coffee");
      await page.waitForFunction(
        () => !window.__fixtures.food_items.some((i) => i.name_en === "Coffee"),
      );
      const chips = page
        .locator(".food-compact-item")
        .filter({ hasText: "Chips" });
      await chips
        .getByRole("button", { name: "Edit food item", exact: true })
        .click();
      await page.locator("dialog.food-item-dialog .item-lifecycle-actions")
        .getByRole("button", { name: "Archive", exact: true })
        .click();
      await decide("Archive", "Chips");
      await page.waitForFunction(
        () =>
          !!window.__fixtures.food_items.find((i) => i.name_en === "Chips")
            .archived_at,
      );
      await chips.waitFor({ state: "detached" });
      await page.locator("#foodArchiveTab").click();
      await page.locator("#foodArchiveHost").getByText("Chips").waitFor();
      await page.locator("#foodArchiveHost .item-lifecycle-actions")
        .getByRole("button", { name: "Restore", exact: true })
        .click();
      await decide("Restore", "Chips");
      await page.waitForFunction(
        () =>
          !window.__fixtures.food_items.find((i) => i.name_en === "Chips")
            .archived_at,
      );
      await page.locator("[data-tab=other]").click();
      const free = page
        .locator(".task-row")
        .filter({ hasText: "Unused task" });
      await free.getByRole("button", { name: /^Edit task/ }).click();
      await page
        .locator(".task-dialog .item-lifecycle-actions")
        .getByRole("button", { name: "Delete", exact: true })
        .click();
      await decide("Delete", "Unused task");
      await page.waitForFunction(
        () =>
          !window.__fixtures.other_items.some((i) => i.item === "Unused task"),
      );
      await free.waitFor({ state: "detached" });
      const assigned = page
        .locator(".task-row")
        .filter({ hasText: "Assigned task" });
      await assigned.getByRole("button", { name: /^Edit task/ }).click();
      await page
        .locator(".task-dialog .item-lifecycle-actions")
        .getByRole("button", { name: "Archive", exact: true })
        .click();
      await decide("Archive", "Assigned task");
      await page.waitForFunction(
        () => !!window.__fixtures.other_items[0].archived_at,
      );
      await assigned.waitFor({ state: "detached" });
      await page.locator("#taskArchiveTab").click();
      await assigned.waitFor();
      assert.match(await assigned.innerText(), /Example helper/);
      await assigned.getByRole("button", { name: /^View task/ }).click();
      await page
        .locator(".task-dialog .item-lifecycle-actions")
        .getByRole("button", { name: "Restore", exact: true })
        .click();
      await decide("Restore", "Assigned task");
      await page.waitForFunction(
        () => !window.__fixtures.other_items[0].archived_at,
      );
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
      "PASS lifecycle UI: tabbed category names; guarded category action; unused Food/Other deletion; linked archive; show archived; restore; draft-model refresh; phone/tablet bounds.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
