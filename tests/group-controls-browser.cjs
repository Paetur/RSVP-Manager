// Actual UI with synthetic APIs only. No live accounts or event data.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { root, out, server, mock, extra, stageExtra } =
  createFoodHarness("group-controls");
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
  const browser = await chromium.launch();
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
        "Add household is to the left of Order in the same toolbar row");
      assert.equal(await page.locator("#householdRows").getByRole("button", { name: "Add household", exact: true }).count(), 0);
      assert.equal(await page.locator("#householdsActive").getAttribute("aria-selected"), "true");
      assert.equal(await page.locator("#householdsArchived").isVisible(), true);

      const top = page.locator("#householdRows>.hierarchy-section").first();
      await top
        .locator(":scope>summary")
        .getByRole("button", { name: "Add relational group", exact: true })
        .click();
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
      assert.equal(
        await page
          .locator("#householdRows>.hierarchy-section")
          .nth(1)
          .getByText("New helpers", { exact: true })
          .count(),
        0,
      );
      const createdId = await page.evaluate(
        () => fixtures.relation_groups.find((g) => g.name === "New helpers").id,
      );
      const group = top.locator('[data-relation-group-id="' + createdId + '"]');
      await add.click();
      const dialog = page.locator("dialog.household-details-dialog");
      const form = dialog.locator("form.hierarchy-create-household");
      await form.waitFor();
      assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      assert.ok(await form.getByLabel("Name", { exact: true }).evaluate(node => document.activeElement === node));
      assert.equal(await dialog.getByRole("button", { name: /Archive household|Delete household/ }).count(), 0);
      const planning = form.getByRole("combobox", { name: "Top-level group", exact: true });
      const relation = form.getByRole("combobox", { name: "Relation group", exact: true });
      await planning.selectOption("group_a");
      await relation.selectOption({ label: "New helpers" });
      assert.equal(await relation.inputValue(), createdId);
      await planning.selectOption("group_b");
      assert.equal(await relation.inputValue(), "", "switching top-level groups clears an incompatible relation");
      assert.equal(await relation.locator('option[value="' + createdId + '"]').count(), 0);
      await form.getByLabel("Name", { exact: true }).fill("Unused household");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      assert.ok(await add.evaluate(button => document.activeElement === button));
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
      const guestEntry = page.locator(".household-guest-entry").first();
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
            end = row
              .querySelector(".editor-lifecycle-actions")
              .getBoundingClientRect();
          return save.left < cancel.left && end.right >= cancel.right;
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
      assert.equal(
        await page
          .locator("#foodShowArchived")
          .evaluate((n) => n.closest(".household-toolbar") !== null),
        true,
      );
      await page.locator("[data-tab=other]").click();
      assert.equal(
        await page
          .locator("#otherShowArchived")
          .evaluate((n) => n.closest(".household-toolbar") !== null),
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
      "PASS group UI: overview counts, contextual relational-group creation, Add household dialog, group filtering, cancel, guarded deletion, archive controls and mobile fit.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
