// Actual UI with synthetic APIs only. No live accounts or event data.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { root, out, server, mock, extra, stageExtra } =
  createFoodHarness("food-interest");
const savedAnswer = `
window.__invite.household.rsvp_state='locked';
window.__foodAnswer=JSON.parse(sessionStorage.getItem('synthetic-interest-answer'));
const answerInvoke=client.functions.invoke;
client.functions.invoke=async(name,request)=>{
  const answer=await answerInvoke(name,request);
  if(request.body.action==='set_household_food_interest'&&!answer.error)
    sessionStorage.setItem('synthetic-interest-answer',JSON.stringify(window.__foodAnswer));
  return answer;
};`;
(async () => {
  fs.mkdirSync(out, { recursive: true });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  let browser;
  try {
    browser = await chromium.launch();
    const base = "http://127.0.0.1:" + server.address().port;
    for (const width of [390, 1024]) {
      const page = await browser.newPage({
          viewport: { width, height: 1050 },
          hasTouch: true,
        }),
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "de"),
      );
      await page.route("**maps.google.com/**", (r) =>
        r.fulfill({ contentType: "text/html", body: "<p>Map fixture</p>" }),
      );
      await page.route("**/supabase.min.js", (r) =>
        r.fulfill({
          contentType: "text/javascript",
          body: mock + "\n" + extra + "\n" + stageExtra + "\n" + savedAnswer,
        }),
      );
      await page.goto(base + "/?ABCDEFGH");
      await page.locator("#foodCard:not(.hidden)").waitFor();
      assert.equal(await page.locator("#foodList").isHidden(), true);
      assert.equal(await page.locator("#confirmFood").isHidden(), true);
      const choices = page.locator(".food-interest-choices");
      const confirm = page.locator("#confirmFoodInterest");
      assert.equal(await choices.getByRole("button").count(), 2);
      assert.equal(await confirm.isDisabled(), true);
      await page.locator("#languageSwitcher [data-language=de]").click();
      await choices
        .getByRole("button", {
          name: "Ich kann kein Essen mitbringen",
          exact: true,
        })
        .click();
      await page.locator("#languageSwitcher [data-language=en]").click();
      const no = choices.getByRole("button", { name: "I can’t bring food", exact: true });
      const yes = choices.getByRole("button", { name: "I can bring food", exact: true });
      await yes.click();
      await no.click();
      assert.equal(await page.evaluate(() => window.__interestRequests || 0), 0,
        "picking or changing a draft does not submit an answer");
      assert.equal(await confirm.isEnabled(), true);
      if (width === 390) {
        await page.evaluate(() => (window.__failInterest = true));
        await confirm.click();
        await page.locator("#foodInterestStatus.error").waitFor();
        assert.equal(await page.evaluate(() => window.__foodAnswer), null);
        assert.equal(await no.getAttribute("aria-pressed"), "true", "a failed save retains the draft");
        await confirm.click();
        await page.waitForFunction(() => window.__interestWrites === 1);
      } else {
        await page.evaluate(() => {
          window.__foodAnswer = true;
          sessionStorage.setItem('synthetic-interest-answer', 'true');
        });
        await confirm.click();
      }
      await confirm.waitFor({ state: "detached" });
      const saved = width === 390 ? no : yes;
      assert.equal(await saved.getAttribute("aria-pressed"), "true", "the saved or competing answer is shown");
      assert.equal(await no.isDisabled(), true);
      assert.equal(await yes.isDisabled(), true);
      await page.goto(base + "/?ABCDEFGH");
      await page.locator("#foodCard:not(.hidden)").waitFor();
      assert.equal(
        await saved.getAttribute("aria-pressed"),
        "true",
      );
      assert.equal(await saved.isDisabled(), true, "a saved answer stays locked after reload");
      assert.equal(await confirm.count(), 0);
      assert.equal(
        await page.locator("#foodList").isHidden(),
        true,
        "interest mode never opens the list",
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
    const page = await browser.newPage({
        viewport: { width: 1024, height: 1100 },
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() =>
      localStorage.setItem("rsvp-interface-language", "en"),
    );
    await page.route("**maps.google.com/**", (r) =>
      r.fulfill({ contentType: "text/html", body: "<p>Map fixture</p>" }),
    );
    await page.route("**/supabase.min.js", (r) =>
      r.fulfill({
        contentType: "text/javascript",
        body: mock + "\n" + extra + "\n" + stageExtra,
      }),
    );
    await page.goto(base + "/admin/");
    await page.waitForFunction(
      () => document.querySelector("#inviteOverviewCounts .invite-stat-row"),
    );
    await page.locator("[data-tab=food]").click();
    assert.ok(await page.locator("#foodPreparationSection").isVisible());
    assert.ok(await page.locator("#foodGroupsSection").isHidden());
    assert.ok(await page.locator("#foodCategoriesSection").isVisible());
    await page.locator("#foodGroupsTab").click();
    assert.ok(await page.locator("#foodGroupsSection").isVisible());
    assert.equal(
      await page
        .locator("#foodAddGroupHost")
        .evaluate((n) => !!n.closest("#foodGroupsSection")),
      true,
    );
    await page.locator("#foodCategoriesTab").click();
    assert.ok(await page.locator("#foodCategoriesSection").isVisible());
    assert.equal(
      await page
        .locator("#foodAddCategory")
        .evaluate((n) => !!n.closest("#foodCategoriesSection")),
      true,
    );

    const category = page.locator("[data-food-category-id]").first();
    await category
      .locator(":scope>summary")
      .getByRole("button", { name: "Rename food category", exact: true })
      .click();
    const categoryEditor = page.locator("dialog.food-category-dialog");
    assert.equal(await categoryEditor.locator(".food-language-action").count(), 0);
    assert.equal(await categoryEditor.getByRole("textbox").count(), 1);
    await categoryEditor
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    const item = category.locator(".food-compact-item").first();
    await item
      .getByRole("button", { name: "Edit food item", exact: true })
      .click();
    const form = page.locator("dialog .food-edit-form");
    assert.equal(await form.locator("[data-food-language], .food-language-action").count(), 0);
    assert.ok(await form.locator(".food-language-panel:visible > label > input").evaluate(input =>
      Math.abs(input.getBoundingClientRect().width - input.parentElement.getBoundingClientRect().width) < 1
    ));
    assert.equal(
      await form.locator(".food-unit-control").evaluate((n) => {
        const a = n.querySelector("select").getBoundingClientRect(),
          b = n.querySelector("button").getBoundingClientRect();
        return b.left >= a.right - 1;
      }),
      true,
    );
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.locator("[data-tab=events]").click();
    await page.locator("#eventTabFeatures").click();
    const stage = page.locator("#eventFeaturesHost form");
    assert.ok(await stage.isVisible());
    const foodSummary = stage.locator('[aria-controls="featureFood"]');
    assert.equal(await stage.getByRole("radio").count(), 2);
    assert.equal(await foodSummary.innerText(), "Collect interest");
    await stage.locator("input[value=selection]").check();
    await foodSummary.click();
    assert.equal(await foodSummary.innerText(), "Choose food");
    assert.ok(await stage.locator("input[value=selection]").isHidden());
    await stage.locator("button[type=submit]").click();
    await page.locator(".inline-confirmation").getByRole("button",{name:"Cancel",exact:true}).click();
    assert.equal(await page.evaluate(() => window.__stageWrites || 0), 0);
    await stage.locator("button[type=submit]").click();
    await page.locator(".inline-confirmation").getByRole("button",{name:"Save",exact:true}).click();
    await page.waitForFunction(() => window.__stageWrites === 1);
    await stage.locator("[data-discard]:enabled").waitFor();
    assert.equal(
      await page.evaluate(
        () => window.__fixtures.event_settings[0].is_published,
      ),
      false,
    );
    assert.equal(
      await stage.locator("input[name=food_stage]:checked").inputValue(),
      "selection",
    );
    await page.evaluate(
      () => (document.documentElement.dataset.theme = "dark"),
    );
    await page.screenshot({
      path: path.join(out, "admin-food-sections.png"),
      fullPage: true,
    });
    assert.deepEqual(errors, []);
    await stage.getByRole("checkbox", { name: "Food", exact: true }).uncheck();
    assert.equal(
      await stage.locator("input[value=interest]").isDisabled(),
      true,
    );
    const foodTab = page.locator("[data-tab=food]");
    await stage.locator("button[type=submit]").click();
    await page.waitForFunction(
      () => window.__stageWrites === 2 && document.querySelector("[data-tab=food]").disabled,
    );
    assert.equal(await foodTab.isVisible(), true);
    assert.equal(await foodTab.isDisabled(), true);
    assert.equal(await page.locator("[data-panel=food]").isHidden(), true);
    await stage.getByRole("checkbox", { name: "Food", exact: true }).check();
    await stage.locator("button[type=submit]").click();
    await page.waitForFunction(
      () => window.__stageWrites === 3 && !document.querySelector("[data-tab=food]").disabled,
    );
    assert.equal(await foodTab.isVisible(), true);
    assert.equal(await foodTab.isEnabled(), true);
    await stage.locator("input[value=interest]").check();
    await stage.locator("button[type=submit]").click();
    await page.waitForFunction(() => window.__stageWrites === 4);
    await foodTab.click();
    assert.equal(await page.locator("#foodCategoriesTab").getAttribute("aria-selected"), "true");
    const preparation = page.locator("#foodPreparationSection");
    const openStage = preparation.getByRole("button", { name: "Open food choices", exact: true });
    const stageStatus = page.locator("#adminFoodStageStatus");
    const togglePreparation = page.locator("#foodPreparationToggle");
    const decision = page.locator(".inline-confirmation");
    await openStage.waitFor();
    assert.equal(await togglePreparation.getAttribute("aria-expanded"), "false");
    assert.ok(await stageStatus.isVisible());
    assert.equal(await stageStatus.innerText(), "Collect interest");
    await togglePreparation.click();
    assert.equal(await stageStatus.innerText(), "Collect interest");
    await page.evaluate(() => {
      window.__accessPermissions.preset = "custom";
      window.__accessPermissions.sections.food = "view";
    });
    await page.locator("#refreshButton").click();
    await openStage.waitFor({ state: "hidden" });
    assert.equal(await stageStatus.innerText(), "Collect interest", "read-only Food access still shows the stage");
    await page.evaluate(() => {
      window.__accessPermissions.sections.food = "edit";
      window.__accessPermissions.sections.settings = "view";
    });
    await page.locator("#refreshButton").click();
    await openStage.click();
    await decision.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.waitForFunction(() => document.activeElement.id === "adminOpenFoodChoices");
    assert.equal(await page.evaluate(() => window.__openStageCalls?.length ?? 0), 0);
    await openStage.click();
    await page.evaluate(() => (fixtures.event_settings[0].food_stage = "selection"));
    await decision.getByRole("button", { name: "Open food choices", exact: true }).click();
    await page.locator("#adminMessage").getByText("Food stage changed; refresh before saving").waitFor();
    await page.evaluate(() => {
      fixtures.event_settings[0].food_stage = "interest";
      fixtures.food_claims.push({ household_id: fixtures.households[0].id, food_item_id: fixtures.food_items[0].id, quantity: 2 });
    });
    await page.locator("#refreshButton").click();
    await openStage.click();
    await decision.getByRole("button", { name: "Open food choices", exact: true }).click();
    const collect = preparation.getByRole("button", { name: "Collect interest", exact: true });
    await collect.waitFor();
    await page.waitForFunction(() => document.activeElement.id === "adminFoodStageStatus");
    assert.equal(await stageStatus.innerText(), "Choose food");
    await togglePreparation.click();
    assert.ok(await stageStatus.isVisible());
    assert.equal(await stageStatus.innerText(), "Choose food");
    const claims = await page.evaluate(() => fixtures.food_claims);
    await collect.click();
    await decision.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await page.evaluate(() => window.__openStageCalls.length), 2);
    assert.equal(await stageStatus.innerText(), "Choose food");
    await collect.click();
    await decision.getByRole("button", { name: "Collect interest", exact: true }).click();
    await openStage.waitFor();
    await page.waitForFunction(() => document.activeElement.id === "adminFoodStageStatus");
    assert.equal(await togglePreparation.getAttribute("aria-expanded"), "false");
    assert.equal(await stageStatus.innerText(), "Collect interest");
    await togglePreparation.click();
    assert.equal(await stageStatus.innerText(), "Collect interest");
    assert.deepEqual(await page.evaluate(() => fixtures.food_claims), claims);
    assert.deepEqual(await page.evaluate(() => window.__openStageCalls), [
      { p_stage: "selection", p_expected_stage: "interest" },
      { p_stage: "selection", p_expected_stage: "interest" },
      { p_stage: "interest", p_expected_stage: "selection" },
    ]);
    assert.equal(await page.evaluate(() => fixtures.event_settings[0].is_published), false);
    assert.equal(await page.evaluate(() => window.__stageWrites), 4, "the Food shortcut changes only the food stage");
    assert.deepEqual(errors, []);
    console.log(
      "PASS food interest UI: first confirmations, retry and conflict recovery, translated locked answers, preserved commitments, hidden menu, admin layout and stage switch",
    );
  } finally {
    if (browser) await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
