// Actual UI with synthetic APIs only. No live accounts or event data.
const { chromium, webkit } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { root, out, server, mock, extra, stageExtra } =
  createFoodHarness("group-controls", { root: process.env.RSVP_TEST_SITE_ROOT, out: process.env.RSVP_TEST_ARTIFACTS });
const groupingMock = `
for(const row of fixtures.relation_groups)row.planning_group_id=null;
let rejectFirstGuestArchive=true;
const oldGroupRpc=client.rpc;client.rpc=async(name,a)=>{
 if(name==='admin_set_archived'&&a.p_entity==='guests'&&a.p_archived&&rejectFirstGuestArchive){
  rejectFirstGuestArchive=false;
  return {error:{message:'Synthetic guest archive failure'}};
 }
 if(name==='admin_manage_relation_group'){
  (window.__groupActions??=[]).push(a);let row=fixtures.relation_groups.find(g=>g.id===a.p_id);
  if(a.p_action==='save'){if(row)row.name=a.p_name;else{row={id:crypto.randomUUID(),name:a.p_name,planning_group_id:a.p_planning_group_id,sort_order:3};fixtures.relation_groups.push(row);}}
  if(a.p_action==='delete')fixtures.relation_groups=fixtures.relation_groups.filter(g=>g.id!==a.p_id);
  return {data:row||null};
 }
 if(name==='admin_save_planning_configuration'){fixtures.event_settings[0].planning_config=a.p_config;return {data:null};}
 return oldGroupRpc(name,a);
};`;
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    for (const width of [390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 1100 } });
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("dialog", (d) => d.accept());
await require("./helpers/admin-toolbar.cjs").autoConfirmInline(page);

      await page.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "en"),
      );
      await page.route("**/supabase.min.js", (r) =>
        r.fulfill({
          contentType: "text/javascript",
          body: mock + "\n" + extra + "\n" + groupingMock,
        }),
      );
      await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
      await page.waitForFunction(
        () => document.querySelector("#inviteOverviewCounts .invite-stat-row"),
      );
      await page.locator("#overviewBreakdown > summary").click();
      assert.deepEqual(
        await page.locator("#inviteGroupTrees details > summary").evaluateAll(
          labels => labels.map(label => [...label.children].map(child => child.textContent)),
        ),
        [["Top-level groups", "2"], ["Relational groups", "2"]],
      );
      assert.equal(await page.locator("#statsGrid .overview-people-breakdown").innerText(), "1 Adults · 1 Children");
      await page.locator("[data-tab=households]").click();
      const add = page.locator("#householdAdd");
      assert.ok(await add.isVisible());
      const addBox = await add.boundingBox();
      const orderBox = await page.locator("#householdOrder").boundingBox();
      assert.ok(addBox.x + addBox.width <= orderBox.x && Math.abs(addBox.y - orderBox.y) < 2,
        "The add menu is to the left of Order in the same toolbar row");
      const menu = page.locator(".icon-popup-menu:visible");
      const picker = menu.getByRole("combobox", { name: "Top-level group", exact: true });
      const choose = name => menu.getByRole("button", { name, exact: true }).click();
      const groupAdd = owner => owner.locator(":scope > summary .icon-popup-control > button");
      await add.click();
      assert.deepEqual(await menu.getByRole("button").allTextContents(), ["Add household", "Add group"]);
      assert.equal(await picker.locator("option").count(), 2);
      await picker.selectOption("group_b");
      await choose("Add group");
      const second = page.locator("#householdRows > .hierarchy-section").nth(1);
      const newGroup = second.locator(":scope > .tree-children > .hierarchy-inline-editor");
      await newGroup.getByRole("button", { name: "Cancel", exact: true }).click();
      assert.equal(await page.locator("#householdsActive").getAttribute("aria-selected"), "true");
      assert.equal(await page.locator("#householdsArchived").isVisible(), true);

      const tabs = page.locator("#householdGroupTabs [role=tab]");
      const counts = () => tabs.locator("span").allTextContents();
      assert.deepEqual(await counts(), ["3", "1", "2"]);
      assert.equal(await tabs.first().getAttribute("aria-selected"), "true");
      await tabs.first().press("End");
      assert.equal(await tabs.last().getAttribute("aria-selected"), "true");
      assert.ok(await tabs.last().evaluate(tab => document.activeElement === tab));
      assert.equal(await page.locator("#householdRows .tree-planning-group:visible").count(), 0);
      await page.locator("#expandHouseholds").click();
      assert.equal(await page.locator("#householdRows .household-tree-node:visible").count(), 2);
      await add.click();
      assert.equal(await picker.count(), 0, "the selected top-level tab supplies the group");
      await choose("Add household");
      const create = page.locator("dialog.household-details-dialog");
      assert.equal(await create.getByRole("combobox", { name: "Top-level group", exact: true }).inputValue(), "group_b");
      await create.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.locator("#householdSearchToggle").click();
      await page.locator("#householdSearch").fill("Nested");
      assert.deepEqual(await counts(), ["1", "0", "1"], "the parent gives context without increasing the count");
      assert.equal(await page.locator("#householdRows .household-tree-node:visible").count(), 2);
      await tabs.nth(1).click();
      assert.equal(await page.locator("#householdRows .household-tree-node:visible").count(), 0);
      assert.ok(await page.locator("#householdRows > .muted").isVisible());
      await add.click();
      await choose("Add group");
      const filteredDraft = page.locator('#householdRows [data-form-key="relation:new:group_a"]');
      await filteredDraft.locator("input").fill("New group draft");
      await tabs.last().click();
      assert.ok(await filteredDraft.isHidden());
      await tabs.nth(1).click();
      assert.equal(await filteredDraft.locator("input").inputValue(), "New group draft");
      await filteredDraft.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.locator("#householdSearchClose").click();
      assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
      await page.locator("#householdsArchived").click();
      assert.equal(await page.locator("#householdGroupBar").isVisible(), false);
      await page.locator("#householdsActive").click();
      const tools = page.locator("#householdGroupTools");
      await add.click();
      await page.keyboard.press("Escape");
      assert.equal(await add.getAttribute("aria-expanded"), "false");
      assert.ok(await add.evaluate(button => document.activeElement === button));
      await tools.getByRole("button", { name: "Edit group", exact: true }).click();
      const editor = page.locator("#householdRows > .tree-children > .hierarchy-inline-editor");
      await editor.locator("input").fill("Draft group name");
      await tabs.last().click();
      assert.equal(await editor.count(), 0);
      await tabs.nth(1).click();
      assert.equal(await editor.locator("input").inputValue(), "Draft group name");
      await editor.getByRole("button", { name: "Cancel", exact: true }).click();
      await tabs.nth(1).press("Home");
      assert.equal(await page.locator("#householdRows .tree-planning-group:visible").count(), 2);

      const top = page.locator("#householdRows>.hierarchy-section").first();
      const shared = second.locator(".hierarchy-group").first();
      await groupAdd(shared).click();
      assert.equal(await picker.count(), 0);
      await choose("Add household");
      assert.equal(await create.getByLabel("Top-level group", { exact: true }).inputValue(), "group_b");
      assert.equal(await create.getByLabel("Relation group", { exact: true }).inputValue(),
        await shared.getAttribute("data-relation-group-id"));
      await create.getByRole("button", { name: "Cancel", exact: true }).click();
      await groupAdd(second).click();
      await choose("Add household");
      assert.equal(await create.getByLabel("Top-level group", { exact: true }).inputValue(), "group_b");
      assert.equal(await create.getByLabel("Relation group", { exact: true }).inputValue(), "");
      await create.getByRole("button", { name: "Cancel", exact: true }).click();
      await groupAdd(top.locator(".hierarchy-group").first()).click();
      await choose("Add group");
      assert.equal(
        await top
          .locator(".hierarchy-inline-editor .editor-lifecycle-actions")
          .count(),
        0,
        "new relational group must not expose top-level deletion",
      );
      await top.locator(".hierarchy-inline-editor input").fill("New helpers");
      await top
        .locator(".hierarchy-inline-editor")
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await page.waitForFunction(() =>
        fixtures.relation_groups.some((g) => g.name === "New helpers"),
      );
      const createdId = await page.evaluate(
        () => fixtures.relation_groups.find((g) => g.name === "New helpers").id,
      );
      assert.equal(await second.locator('[data-relation-group-id="' + createdId + '"]').count(), 0);
      const group = top.locator('[data-relation-group-id="' + createdId + '"]');
      await groupAdd(group).click();
      await choose("Add household");
      const dialog = page.locator("dialog.household-details-dialog");
      const form = dialog.locator("form.hierarchy-create-household");
      await form.waitFor();
      assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      assert.ok(await form.getByLabel("Name", { exact: true }).evaluate(node => document.activeElement === node));
      assert.equal(await dialog.getByRole("button", { name: /Archive household|Delete household/ }).count(), 0);
      const planning = form.getByRole("combobox", { name: "Top-level group", exact: true });
      const relation = form.getByRole("combobox", { name: "Relation group", exact: true });
      assert.equal(await planning.inputValue(), "group_a");
      assert.equal(await relation.inputValue(), createdId);
      await planning.selectOption("group_b");
      assert.equal(await relation.inputValue(), "", "switching top-level groups clears an incompatible relation");
      assert.equal(await relation.locator('option[value="' + createdId + '"]').count(), 0);
      await form.getByLabel("Name", { exact: true }).fill("Unused household");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      assert.ok(await groupAdd(group).evaluate(button => document.activeElement === button));
      assert.equal(await page.evaluate(() => fixtures.households.some(h => h.household_name === "Unused household")), false);
      await group
        .locator(":scope>summary")
        .getByRole("button", { name: "Edit group", exact: true })
        .click();
      await group
        .locator(".hierarchy-inline-editor")
        .getByRole("button", { name: "Delete group", exact: true })
        .click();
      await page.waitForFunction(
        () => !fixtures.relation_groups.some((g) => g.name === "New helpers"),
      );
      await top
        .locator(":scope>summary")
        .getByRole("button", { name: "Edit group", exact: true })
        .click();
      await top
        .locator(":scope>.tree-children>.hierarchy-inline-editor")
        .getByRole("button", { name: "Delete group", exact: true })
        .click();
      assert.match(
        await page.locator("#adminMessage").innerText(),
        /Move households/,
      );
      assert.equal(
        await page.locator("#householdRows>.hierarchy-section").count(),
        2,
      );
      assert.equal(await top.locator(":scope>summary .danger").count(), 0);
      assert.equal(
        await top
          .locator(
            ":scope>.tree-children>.hierarchy-inline-editor .editor-lifecycle-actions",
          )
          .count(),
        1,
      );
      await page.locator("#expandHouseholds").click();
      const guestList = page.locator(".household-guests").filter({ has: page.locator(".household-guest-entry") }).first();
      await guestList.locator(":scope > summary").press("Enter");
      const guestEntry = guestList.locator(".household-guest-entry").first();
      const archivedId = await guestEntry.getAttribute("data-guest-id");
      await guestEntry
        .locator(".household-guest-row")
        .getByRole("button", { name: /^Edit guest/ })
        .click();
      const guestEditor = page.locator('dialog[data-popup-key="household-guest-editor"]');
      await guestEditor.waitFor({ state: "visible" });
      const actions = guestEditor.locator(":scope > .guest-edit-actions");
      const archive = actions.getByRole("button", { name: "Archive guest", exact: true });
      const remove = actions.getByRole("button", { name: "Delete guest", exact: true });
      assert.equal(
        await guestEntry
          .locator(".household-guest-row")
          .getByRole("button", { name: /Archive guest|Delete guest/ })
          .count(),
        0,
      );
      assert.ok(await archive.isEnabled());
      assert.ok(await remove.isEnabled());
      assert.equal(
        await guestEditor.evaluate((f) => {
          const row = f.querySelector(".guest-edit-actions"),
            save = row.querySelector("[type=submit]").getBoundingClientRect(),
            cancel = row
              .querySelector("[data-discard]")
              .getBoundingClientRect(),
            lifecycle = row
              .querySelector(".editor-lifecycle-actions")
              .getBoundingClientRect();
          const before = (a, b) => a.bottom <= b.top || (a.top < b.bottom && a.right <= b.left);
          return before(lifecycle, cancel) && before(cancel, save);
        }),
        true,
      );
      const firstName = guestEditor.getByLabel("First name", { exact: true });
      const savedName = await firstName.inputValue();
      await firstName.fill("Unsaved change");
      assert.ok(await archive.isDisabled());
      assert.ok(await remove.isDisabled());
      await firstName.fill(savedName);
      assert.ok(await remove.isEnabled());
      await archive.click();
      await actions.locator('.form-feedback[data-state="error"]').waitFor();
      assert.equal(await page.evaluate(id => fixtures.guests.some(g => g.id === id && !g.archived_at), archivedId), true);
      await archive.click();
      await guestEditor.waitFor({ state: "detached" });
      await page.waitForFunction(id => fixtures.guests.some(guest => guest.id === id && guest.archived_at), archivedId);
      await page.locator("#householdsArchived").click();
      await page.locator("#expandHouseholds").click();
      const archived = page.locator('[data-guest-id="' + archivedId + '"]');
      assert.ok(await archived.getByRole("button", { name: "Restore guest", exact: true }).isEnabled());
      assert.ok(await archived.getByRole("button", { name: "Delete archived guest", exact: true }).isEnabled());
      assert.equal(await archived.locator("input,button[type=submit]").count(), 0, "The archived guest is read-only");
      await page.locator("[data-tab=food]").click();
      await page.locator("#foodCategoriesTab").click();
      assert.ok(await page.locator("#foodArchiveTab").isVisible());
      assert.ok(await page.locator("#foodUnitsTab").isVisible());
      await page.locator("[data-tab=other]").click();
      assert.equal(
        await page
          .locator("#taskTabs #taskArchiveTab[role=tab]")
          .isVisible(),
        true,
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
      "PASS group UI: tab navigation, search counts, scoped additions, draft preservation, guarded deletion, archive controls and mobile fit.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
