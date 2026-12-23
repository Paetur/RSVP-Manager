const { chromium, webkit } = require("playwright");
const assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { server, mock } = createFoodHarness("admin-guest-order");
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const b = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    const p = await b.newPage();
    await p.addInitScript(() =>
      localStorage.setItem("rsvp-interface-language", "en"),
    );
    const fixture = `fixtures.event_settings[0].default_language='en';fixtures.guests=fixtures.guests.filter(g=>g.household_id!==h2);fixtures.guests.push(...[{id:'a',first_name:'Zoe',is_child:false,sort_order:9},{id:'b',first_name:'Alice',is_child:false,sort_order:2},{id:'c',first_name:'Charlie',is_child:true,sort_order:0},{id:'d',first_name:'Ben',is_child:true,sort_order:4}].map(g=>({...g,household_id:h2})));`;
    await p.route("**/supabase.min.js", (r) =>
      r.fulfill({
        contentType: "text/javascript",
        body: mock + "\n" + fixture,
      }),
    );
    await p.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await p.locator("[data-tab=households]").click();
    const children = p.locator('[data-tree-key="household:11111111-1111-4111-8111-111111111111"] > .household-expanded > .household-children');
    const guests = children.locator('[data-tree-key="household:22222222-2222-4222-8222-222222222222"] > .household-expanded > .household-guests');
    const list = guests.locator(".household-guest-list");
    for (const panel of [children, guests])
      assert.equal(await panel.evaluate(node => node.open), false, "household submenus start collapsed");
    await p.locator("#expandHouseholds").click();
    assert.ok(await children.evaluate(node => node.open), "Expand all opens child households");
    const guestPanels = p.locator("#householdRows .household-guests");
    assert.ok(await guestPanels.count() > 1);
    assert.equal(await guestPanels.evaluateAll(nodes => nodes.some(node => node.open)), false);
    assert.ok(await guests.locator(":scope > summary").isVisible());
    await guests.locator(":scope > summary").press("Enter");
    const details = p.locator("#householdRows [data-household-detail-key]");
    assert.ok(await details.count() > 0);
    assert.equal(await details.evaluateAll(nodes => nodes.some(node => node.open)), false);
    await details.first().locator(":scope > summary").click();
    await p.locator("#expandHouseholds").click();
    assert.equal(await details.evaluateAll(nodes => nodes.filter(node => node.open).length), 1, "only manually opened details stay open");
    assert.ok(await list.isVisible(), "The manually opened guest list stays visible");
    assert.equal(await guestPanels.evaluateAll(nodes => nodes.filter(node => node.open).length), 1,
      "Other guest lists remain closed");
    const order = p.locator("#householdOrder");
    const arrows = p.locator("#householdRows :is(.guest-order-actions button, .household-actions button, .group-order)");
    assert.equal(await order.getAttribute("aria-pressed"), "false");
    assert.equal(await arrows.filter({ visible: true }).count(), 0);
    await order.click();
    assert.equal(await order.getAttribute("aria-pressed"), "true");
    assert.ok(await arrows.count() > 8, "ordering includes hierarchy and guest controls");
    assert.equal(await arrows.filter({ visible: true }).count(), await arrows.count());
    assert.deepEqual(
      await list.locator(".household-guest-info>strong").allTextContents(),
      ["Alice", "Zoe", "Charlie", "Ben"],
    );
    for (const [id, label, disabled] of [
      ["b", "Move guest up", true],
      ["a", "Move guest down", true],
      ["c", "Move guest up", true],
      ["d", "Move guest down", true],
      ["b", "Move guest down", false],
      ["c", "Move guest down", false],
    ])
      assert.equal(
        await list
          .locator("[data-guest-id=" + id + "]")
          .getByRole("button", { name: label, exact: true })
          .isDisabled(),
        disabled,
      );
    await p.locator("#householdSearchToggle").click();
    await p.locator("#householdSearch").fill("Alice");
    assert.ok(await list.isVisible());
    assert.equal(await arrows.and(p.locator(":enabled")).count(), 0, "do not move across filtered-out siblings");
    await p.locator("#householdSearchClose").click();
    assert.ok(await arrows.and(p.locator(":enabled")).count() > 0);
    await order.click();
    assert.ok(await list.isVisible(), "hiding arrows preserves open panels");
    assert.equal(await arrows.filter({ visible: true }).count(), 0);
    await p.locator("#collapseHouseholds").click();
    assert.equal(await details.evaluateAll(nodes => nodes.some(node => node.open)), false);
    for (const panel of [children, guests])
      assert.equal(await panel.evaluate(node => node.open), false, "Collapse all closes household submenus");
    await p.locator("#expandHouseholds").click();
    assert.equal(await list.isVisible(), false, "Collapse all also clears the saved Guests state");
    assert.equal(await details.evaluateAll(nodes => nodes.some(node => node.open)), false);
    console.log(
      "PASS admin: household expansion preserves Guests and Household details, collapse closes both, guest ordering works.",
    );
  } finally {
    await b.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
