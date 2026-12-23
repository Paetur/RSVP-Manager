// Exercise the same group, compact row and action targets in all three lists.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const root = process.env.RSVP_TEST_SITE_ROOT;
const { server, mock, cleanup } = root
  ? createFoodHarness("directory-sizes", { root })
  : createPublicFoodHarness("directory-sizes");
const fixture = `
fixtures.food_categories.push({id:"salads",name:"Salads",parent_id:cat1,sort_order:1});
fixtures.food_items[0].category="Salads";
fixtures.other_categories=[{id:"setup",name:"Setup",sort_order:1}];
fixtures.other_items=[{id:"chairs",category_id:"setup",item:"Set out chairs",session_id:s1,status:"open",priority:"normal"}];
`;

async function compare(browser, touch) {
  const page = await browser.newPage({ viewport: { width: touch ? 390 : 1260, height: 910 }, hasTouch: touch });
  page.setDefaultTimeout(6000);
  await routeSyntheticSdk(page, mock + "\n" + fixture);
  await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
  const first = selector => page.locator(selector + ":visible").first();

  async function text(selector, size, weight) {
    const actual = await first(selector).evaluate(el => {
      const style = getComputedStyle(el);
      return [parseFloat(style.fontSize), Number(style.fontWeight)];
    });
    assert.deepEqual(actual, [size, weight], selector);
  }
  async function line(selector, height) {
    const node = first(selector);
    const box = await node.boundingBox();
    assert.ok(await node.evaluate(el => el.scrollWidth <= el.clientWidth + 1), selector + " overflows");
    if (touch) assert.ok(box.height >= 36, selector + " needs a touch target");
    else assert.equal(box.height, height, selector);
  }
  async function tabs(selector, expand) {
    await line(expand, 44);
    await text(expand, 12.16, 650);
    await line(selector + " button", 44);
    await text(selector + " button", touch ? 12.48 : 13.76, 700);
  }
  async function action(selector) {
    const button = first(selector);
    const { width, height } = await button.boundingBox();
    assert.deepEqual([width, height], touch ? [36, 36] : [29, 29], selector);
    await button.click({ trial: true });
  }

  await page.locator("[data-tab=households]").click();
  await page.evaluate(() => document.fonts.ready);
  await tabs("#householdGroupTabs", "#expandHouseholds");
  await line("#householdRows .tree-planning-group", 39);
  await text("#householdRows .tree-planning-group .tree-count", 12, 500);
  await text("#householdRows .tree-planning-group > span", 14, 700);
  await action("#householdRows .tree-planning-group .admin-row-icon");
  await line("#householdRows .tree-group", 34);
  await text("#householdRows .tree-group > span", 14, 700);
  await action("#householdRows .tree-group .admin-row-icon");
  await line("#householdRows .household-node", 34);
  await text(".household-node-name strong", 13.12, 600);
  await text(".household-node-name small", 12, 400);

  // Nested disclosures use the same compact height without padding around the actions.
  const parent = ".household-tree-node:has(> .household-expanded > .household-children)";
  await first(parent + " > .household-node").click();
  const nested = parent + " > .household-expanded > ";
  for (const section of [".household-inline-editor", ".household-guests", ".household-children"]) {
    const selector = nested + section + " > summary";
    await line(selector, 34);
    if (touch && section !== ".household-children") {
      assert.equal((await first(selector).boundingBox()).height, 36, selector);
    }
  }
  await action(nested + ".household-inline-editor .household-pencil");
  const children = first(nested + ".household-children > summary");
  await children.click();
  const child = nested + ".household-children ";
  await first(child + ".household-node").click();
  await first(child + ".household-guests > summary .household-list-label").click();
  await line(child + ".household-guest-row", 34);
  await action(child + ".household-guest-row .guest-pencil");

  await page.locator("[data-tab=food]").click();
  await page.locator("#foodCategoriesTab").click();
  await page.locator("#foodView summary").click();
  await page.locator("#foodView [value=compact]").check();
  await tabs("#foodCategoryTabs", "#expandFood");
  await action("#foodCategoryAdd");
  await line("#adminFoodList .food-category-heading", 39);
  await text("#adminFoodList .food-category-heading .tree-count", 12, 500);
  await text(".food-category-title", 14, 700);
  await line(".food-subcategories .food-category-heading", 34);
  await line("#adminFoodList[data-view=compact] .food-manage-main", 34);
  await text(".food-item-text strong", 13.12, 600);
  await text(".food-item-counter", 12, 400);
  await action(".food-item-actions .admin-row-icon");

  await page.locator("[data-tab=other]").click();
  await tabs("#taskCategoryTabs", "#expandOther");
  await action("#taskCategoryAdd");
  await line(".other-category > summary", 39);
  await text(".other-category > summary > small", 12, 500);
  await text(".other-category-title", 14, 700);
  await action(".other-category > summary .admin-row-icon");
  await text(".task-title small", 12, 400);
  await page.locator("#taskMenus summary").last().click();
  await page.locator("[name=taskDensity][value=compact]").check();
  await line("#otherRows[data-density=compact] .task-row", 34);
  await text(".task-title strong", 13.12, 600);
  await action(".task-row .admin-row-icon");
  await page.close();
}

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const engine = process.env.RSVP_TEST_BROWSER;
    for (const type of engine ? [{ chromium, webkit }[engine]] : [chromium, webkit]) {
      const browser = await type.launch();
      try {
        await compare(browser, false);
        await compare(browser, true);
        console.log("PASS", type.name(), "Households, Food and Tasks group headings, compact rows and action targets");
      } finally { await browser.close(); }
    }
  } finally { server.close(cleanup); }
})().catch(error => { console.error(error); process.exitCode = 1; });
