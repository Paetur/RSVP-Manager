const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
// Food list/controller boundary with synthetic APIs; no live event is contacted.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { server, mock, extra } = createFoodHarness("food-list-state", { root: process.env.RSVP_TEST_SITE_ROOT });
const behavior = `
const venueA='88888888-1111-4111-8111-111111111111',venueB='88888888-2222-4222-8222-222222222222';
fixtures.event_locations=[{id:venueA,name:'Venue A',timezone:'Europe/Berlin',sort_order:1},{id:venueB,name:'Venue B',timezone:'Europe/Berlin',sort_order:2}];
fixtures.event_sessions=[
 {id:'one',is_active:true,name:'First',location_id:venueA,food_mode:'event'},
 {id:'two',is_active:true,name:'Second',location_id:venueA,food_mode:'separate'},
 {id:'three',is_active:true,name:'Third',location_id:venueB,food_mode:'none'}];
fixtures.food_categories.push({id:'empty-category',name:'Empty',sort_order:3});
fixtures.food_items.push({id:'legacy-item',name_en:'Legacy dish',category:'Legacy',quantity_needed:2,active:true,quantity_type:'Piece(s)'});
const coffee = fixtures.food_items.find(item => item.name_en === "Coffee");
const juice = fixtures.food_items.find(item => item.name_en === "Juice");
fixtures.event_sessions[1].food_quantities = { [coffee.id]: 12, [juice.id]: 4 };
coffee.admin_comment_translations = { de: "Privat" };
fixtures.event_content.push({content_key:"food:"+coffee.id+":description",language_code:"de",content_value:"Frisch"});
window.__created=[];window.__registered=[];window.__deleted=[];
window.__edits=[];
const previousEdit = window.__managementRpc;
window.__managementRpc = (name, args) => {
  if (name === "admin_save_food_notes" || name === "admin_save_food_translations" || name === "admin_save_session_food") {
    window.__edits.push({name, ...args});
    if (args.p_kind === "guest" && window.__failGuest) {
      window.__failGuest = false;
      return {error:{message:"Synthetic note failure"}};
    }
    return {data:null};
  }
  return previousEdit(name, args);
};
const listFrom=client.from;client.from=(table)=>{const query=listFrom(table);if(['food_items','food_categories'].includes(table))query.insert=async(record)=>{
 if(table==='food_items'){window.__created.push(record);if(window.__failCreate){window.__failCreate=false;return {error:{message:'Synthetic create failure'}};}fixtures.food_items.push({id:crypto.randomUUID(),...record});}
 else{window.__registered.push(record);fixtures.food_categories.push({id:crypto.randomUUID(),...record});}
 return {error:null};};
 if(table==='food_items')query.update=values=>({eq:async(key,id)=>{
   window.__edits.push({name:"update",values});
   Object.assign(fixtures.food_items.find(item=>item[key]===id),values);
   return {error:null};
 }});
 return query;};
const listRpc=client.rpc;client.rpc=async(name,args)=>{if(name==='admin_create_food_item'){
 const record={...args.p_item,name_en:args.p_translations.en.name,sessions:args.p_sessions,translations:args.p_translations};
 return client.from('food_items').insert(record);
}if(name==='admin_delete_food_category'){window.__deleted.push(args);if(window.__failDelete){window.__failDelete=false;return {error:{message:'Synthetic category conflict'}};}fixtures.food_categories=fixtures.food_categories.filter(c=>c.id!==args.p_category_id);return {data:null};}return listRpc(name,args);};`;
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1024, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 1100 } }),
        errors = [];
      page.setDefaultTimeout(8000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "en"),
      );
      await page.route("**maps.google.com/**", (r) =>
        r.fulfill({ contentType: "text/html", body: "Map fixture" }),
      );
      await page.route("**/supabase.min.js", (r) =>
        r.fulfill({
          contentType: "text/javascript",
          body: mock + "\n" + extra + "\n" + behavior,
        }),
      );
      await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
      await page.waitForFunction(
        () =>
          document.querySelectorAll("#adminFoodList>.food-category").length ===
          4,
      );
      await page.locator("[data-tab=food]").click();
      await page.locator("#foodCategoriesTab").click();

      async function addItem() {
        await page.locator("#foodTools").getByRole("button", { name: "Add item", exact: true }).click();
        await page.locator("dialog:modal #newFoodName").waitFor();
      }
      const snacks = page.locator(
        '[data-food-category-id="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]',
      );
      await addItem();
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "newFoodName",
      );
      const visibility = page.locator("#addFoodForm .food-guest-visibility");
      const shown = visibility.getByRole("checkbox", { name: "Show to guests", exact: true });
      assert.ok(await shown.isChecked());
      await shown.uncheck();
      await page.locator("#newFoodName").fill("Draft dish");
      await page.locator("#newFoodQuantity").fill("2");
      await page.locator("#newFoodPanel-en [name=admin]").fill("Private note");
      await page.locator("#newFoodTab-de").click();
      await page.locator("#newFoodPanel-de input").fill("Gericht");
      await page.locator("#newFoodPanel-de [name=guest]").fill("Für alle");
      await page.locator("#newFoodTab-en").click();
      assert.ok(!await page.locator("#newFoodVenues").evaluate(node => node.open));
      await page.locator("#newFoodVenues summary").click();
      assert.ok(await page.locator("#newFoodVenues [value=three]").isDisabled());
      assert.ok(await page.locator("#newFoodVenues [value=two]").isChecked());
      await page
        .locator("#newFoodVenues")
        .locator("[value=two]")
        .uncheck();
      async function draftIntact() {
        assert.equal(await shown.isChecked(), false);
        assert.equal(await visibility.locator('[title="Hidden from guests"] svg').count(), 1);
        assert.equal(
          await page.locator("#newFoodName").inputValue(),
          "Draft dish",
        );
        assert.equal(
          await page.locator("#newFoodCategory").inputValue(),
          "Snacks",
        );
        assert.equal(
          await page
            .locator("#newFoodVenues")
            .locator("[value=one]")
            .isChecked(),
          true,
        );
        assert.equal(
          await page
            .locator("#newFoodVenues")
            .locator("[value=two]")
            .isChecked(),
          false,
        );
        assert.ok(await page.locator("dialog:modal #addFoodForm").isVisible());
      }
      // A background list render must leave the modal and its draft intact.
      await page.locator("#foodSearch").dispatchEvent("input");
      await draftIntact();
      await page.evaluate(() => (window.__failCreate = true));
      await page.locator("#addFoodForm button[type=submit]").click();
      await page
        .locator("#addFoodForm .form-feedback")
        .filter({ hasText: "Synthetic create failure" })
        .waitFor();
      await draftIntact();
      assert.deepEqual(
        await page.evaluate(() => window.__created[0].sessions),
        ["one"],
      );
      await page.locator("#addFoodForm button[type=submit]").click();
      await page.waitForFunction(
        () =>
          fixtures.food_items.some((i) => i.name_en === "Draft dish") &&
          !document.querySelector("#addFoodForm").hasAttribute("aria-busy"),
      );
      await page.locator("dialog.food-item-dialog").waitFor({ state: "detached" });
      assert.equal(await page.locator("#newFoodName").count(), 0);
      assert.equal(
        await page.locator("#addFoodForm").evaluate((n) => n.parentElement.id),
        "foodCreateStaging",
      );
      assert.deepEqual(await page.evaluate(() => window.__created.map(item => item.active)), [false, false]);
      await page.locator("#adminFoodList .food-item-info").filter({ hasText: "Draft dish" })
        .locator(".food-item-counter.hidden-dish").waitFor({ state: "attached" });
      await addItem();
      assert.ok(await shown.isChecked(), "Creating a hidden dish resets the next dish to visible");
      assert.equal(await visibility.locator('[title="Hide from guests"] svg').count(), 1);
      await shown.uncheck();
      await page.locator("#newFoodName").fill("Cancel this");
      await page.locator("#newFoodVenues summary").click();
      await page
        .locator("#newFoodVenues")
        .locator("[value=two]")
        .uncheck();
      await page.locator("#cancelFoodCreate").click();
      await page.locator("dialog.food-item-dialog").waitFor({ state: "detached" });
      assert.equal(await page.locator("#newFoodName").count(), 0);
      assert.equal(await page.locator("#newFoodVenues input").count(), 0);
      const saved = await page.evaluate(() => window.__created[1].translations);
      assert.equal(saved.en.admin, "Private note");
      assert.deepEqual(saved.de, { name: "Gericht", guest: "Für alle", admin: "" });
      assert.ok(await visibility.locator("input").isChecked(), "Cancel restores the checked default");
      const pencil = page.locator('[data-edit-dish="55555555-3333-4333-8333-333333333333"]');
      await page.locator("#expandFood").click();
      await pencil.click();
      const editor = page.locator("dialog.food-item-dialog");
      const save = editor.getByRole("button", {name: "Save", exact: true});
      await editor.locator("#editFoodTab-de").click();
      assert.equal(await editor.locator("[name=admin_de]").inputValue(), "Privat");
      assert.equal(await editor.locator("[name=guest_de]").inputValue(), "Frisch");
      assert.equal(await editor.locator("[name=name_de]").inputValue(), "");
      assert.ok(await save.isDisabled(), "Changing tabs does not change the dish");
      await editor.locator("[name=name_de]").fill("Kaffee");
      await editor.locator("[name=guest_de]").fill("Warm");
      await editor.locator("#editFoodTab-en").click();
      await editor.locator("[name=admin_en]").fill("Only for organizers");
      await editor.locator("[name=quantity_needed]").fill("6");
      await editor.locator("#editFoodVenues summary").click();
      assert.ok(await editor.locator("[value=two]").isChecked());
      assert.ok(await editor.locator("[value=three]").isDisabled());
      await editor.locator("[value=one]").uncheck();
      await page.evaluate(() => { window.__failGuest = true; });
      await save.click();
      await editor.locator(".form-feedback").filter({hasText:"Synthetic note failure"}).waitFor();
      await editor.locator("#editFoodTab-de").click();
      assert.equal(await editor.locator("[name=guest_de]").inputValue(), "Warm");
      assert.equal(await editor.locator("[name=name_de]").inputValue(), "Kaffee");
      await save.click();
      await editor.waitFor({state:"detached"});
      const edits = await page.evaluate(() => window.__edits);
      assert.deepEqual(edits.map(e => e.p_kind || e.name), ["update", "admin_save_food_translations", "admin", "guest", "guest"],
        "Retry only resends the failed note and leaves separate menu amounts alone");
      assert.deepEqual(edits[0].values, {quantity_needed:6, shared_session_ids:[]});
      assert.deepEqual(edits[1].p_changes, [{key:"food:" + edits[1].p_food_item_id + ":name",language:"de",value:"Kaffee"}]);
      assert.deepEqual(edits[2].p_changes, [{language:"en",previous:"",value:"Only for organizers"}]);
      assert.deepEqual(edits[4].p_changes, [{language:"de",previous:"Frisch",value:"Warm"}]);
      await pencil.click();
      await editor.locator("#editFoodVenues summary").click();
      assert.ok(!await editor.locator("[value=one]").isChecked());
      await editor.locator("[value=two]").uncheck();
      await save.click();
      await editor.locator(".form-feedback[data-state=error]").waitFor();
      assert.equal(await page.evaluate(() => window.__edits.length), 5);
      await editor.locator("[value=one]").check();
      await save.click();
      await editor.waitFor({state:"detached"});
      const menuChange = await page.evaluate(() => window.__edits.at(-1));
      assert.equal(menuChange.name, "admin_save_session_food");
      assert.equal(menuChange.p_session_id, "two");
      assert.deepEqual(Object.values(menuChange.p_expected), [12,4]);
      assert.deepEqual(Object.values(menuChange.p_quantities), [4]);
      const legacy = page.locator("#adminFoodList>.food-category").filter({
        has: page
          .locator(".food-category-title")
          .filter({ hasText: /^Legacy$/ }),
      });
      await legacy
        .locator(":scope>summary")
        .getByRole("button", {
          name: "Register existing category",
          exact: true,
        })
        .click();
      await page.waitForFunction(
        () =>
          window.__registered.length === 1 &&
          fixtures.food_categories.some((c) => c.name === "Legacy"),
      );
      assert.deepEqual(await page.evaluate(() => window.__registered[0]), {
        name: "Legacy",
        sort_order: 3,
      });
      await snacks
        .locator(":scope>summary")
        .getByRole("button", { name: "Rename food category", exact: true })
        .click();
      const categoryDialog = page.getByRole("dialog", { name: "Edit category", exact: true });
      const remove = categoryDialog.locator(".item-lifecycle-actions button.danger");
      await remove.click();
      await categoryDialog
        .locator(".form-feedback")
        .filter({ hasText: "Move items to another category" })
        .waitFor();
      assert.equal(await page.evaluate(() => window.__deleted.length), 0);
      await categoryDialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await categoryDialog.waitFor({state:"detached"});
      const empty = page.locator('[data-food-category-id="empty-category"]');
      await empty
        .locator(":scope>summary")
        .getByRole("button", { name: "Rename food category", exact: true })
        .click();
      await remove.click();
      await page.locator(".inline-confirmation").getByRole("button",{name:"Cancel",exact:true}).click();
      assert.equal(await page.evaluate(() => window.__deleted.length), 0);
      await page.evaluate(() => (window.__failDelete = true));
      await remove.click();
      await page.locator(".inline-confirmation").getByRole("button",{name:"Delete category",exact:true}).click();
      await categoryDialog
        .locator(".form-feedback")
        .filter({ hasText: "Synthetic category conflict" })
        .waitFor();
      assert.equal(await empty.count(), 1);
      await remove.click();
      await page.locator(".inline-confirmation").getByRole("button",{name:"Delete category",exact:true}).click();
      await page.waitForFunction(
        () => !fixtures.food_categories.some((c) => c.id === "empty-category"),
      );
      assert.deepEqual(await page.evaluate(() => window.__deleted[1]), {
        p_category_id: "empty-category",
        p_expected_name: "Empty",
      });
      assert.equal(await page.evaluate(() => fixtures.food_items.length), 6);
      await page.evaluate(() => {
        window.__accessPermissions.preset = "custom";
        window.__accessPermissions.sections.languages = "view";
      });
      await refreshFixture(page);
      await page.locator("#expandFood").click();
      await snacks.locator(":scope > summary").getByRole("button", {name:"Rename food category"}).click();
      assert.ok(await categoryDialog.getByRole("textbox").isEditable());
      await categoryDialog.locator("#categoryTab-de").click();
      assert.ok(!await categoryDialog.getByRole("textbox").isEditable());
      await categoryDialog.getByRole("button", {name:"Cancel",exact:true}).click();
      await categoryDialog.waitFor({state:"detached"});
      await pencil.click();
      await editor.locator("#editFoodTab-de").click();
      assert.ok(!await editor.locator("[name=name_de]").isEditable());
      assert.ok(await editor.locator("[name=admin_de]").isEditable());
      await editor.getByRole("button", { name: "Cancel", exact: true }).click();
      await editor.waitFor({ state: "detached" });
      await page.evaluate(() => { window.__accessPermissions.sections.food = "view"; });
      await refreshFixture(page);
      await page.waitForFunction(
        () => !document.querySelector("#refreshButton").disabled,
      );
      assert.equal(
        await page.locator("#adminFoodList .edit-only:visible").count(),
        0,
      );
      assert.equal(
        await page.evaluate(() => fixtures.event_settings[0].is_published),
        false,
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
      "PASS Food list state: add focus, category/venue draft retention across list refreshes, failed create/retry, Cancel reset, multilingual dish edits and retry, menu quantities, registration payload, guarded deletion/retry, retained items and refreshed view-only access.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
