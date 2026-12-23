// Only the served browser assets are used. Every event and edit is synthetic.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const { server, mock, extra } = createFoodHarness("food-category-tabs", { root: process.env.RSVP_TEST_SITE_ROOT });
const menu = `
const categoryRpc = client.rpc;
client.rpc = async (name, args) => {
  if (name === "admin_save_translations") {
    (window.__categoryTranslations ||= []).push(args.p_changes);
    if (window.__failTranslations) {
      window.__failTranslations = false;
      return {error:{message:"Translation save failed"}};
    }
    for (const {key,language,value} of args.p_changes) {
      fixtures.event_content = fixtures.event_content.filter(row => row.language_code !== language || row.content_key !== key);
      if (value) fixtures.event_content.push({content_key:key,language_code:language,content_value:value});
    }
    return {data:null};
  }
  if (name !== "admin_save_food_category") return categoryRpc(name, args);
  if (args.p_category_id) {
    (window.__categoryEdits ||= []).push(args);
    const current = fixtures.food_categories.find(c => c.id === args.p_category_id);
    current.parent_id = args.p_parent_id;
    current.name = args.p_name;
    return {data:current.id};
  }
  (window.__createdCategories ||= []).push(args);
  if (window.__createdCategories.length === 1) return {error:{message:"Try again"}};
  fixtures.food_categories.push({id:"first", name:args.p_name, parent_id:args.p_parent_id});
  return {data:"first"};
};
fixtures.event_content.push(
  {content_key:"food-category:desserts:name",language_code:"fo",content_value:"Omaná"},
  {content_key:"food-category:cakes:name",language_code:"fo",content_value:"Smákøkur"},
  {content_key:"food-category:desserts:name",language_code:"de",content_value:"Nachspeisen"},
  {content_key:"food-category:cakes:name",language_code:"de",content_value:"Kuchen"}
);
fixtures.food_categories.push(
  {id:"desserts",name:"Desserts",sort_order:3},
  {id:"cakes",name:"Cakes",parent_id:"desserts",sort_order:1},
  {id:"bites",name:"Small bites",parent_id:"desserts",sort_order:2},
  {id:"fruit",name:"Fruit",parent_id:"desserts",sort_order:3},
  {id:"salads",name:"Salads",parent_id:"fruit",sort_order:1},
  {id:"empty",name:"Empty",sort_order:4}
);
for(const [name_en,category,quantity_needed,quantity_type] of [
  ["Carrot cake","Cakes",3,"Cake(s)"],["Chocolate cake","Cakes",2,"Cake(s)"],
  ["Lemon drizzle cake","Cakes",2,"Cake(s)"],["Brownies","Small bites",48,"Piece(s)"],
  ["Mini fruit tarts","Small bites",36,"Piece(s)"],["Fresh fruit salad","Salads",0,"Bowl(s)"],
  ["Ice cream","Desserts",3,"Box(es)"],["Old cake","Cakes",1,"Cake(s)"]
]) fixtures.food_items.push({name_en,category,quantity_needed,quantity_type,id:name_en,
  active:!["Lemon drizzle cake","Fresh fruit salad","Old cake"].includes(name_en),
  archived_at:name_en==="Old cake"?"2026-12-18T12:00:00Z":null,sort_order:fixtures.food_items.length});
fixtures.food_claims.push({household_id:h2,food_item_id:"Chocolate cake",quantity:2});
fixtures.food_claims.push({household_id:h2,food_item_id:"Old cake",quantity:1});
Object.assign(fixtures.food_items.find(item => item.id === "Chocolate cake"), {
  recipe_translations: {de:"Schokolade schmelzen."}, admin_comment:"50g per person", description_en:"Bring chilled"
});
fixtures.food_items.find(item => item.id === "Carrot cake").admin_comment = "2 carrots\\n1 orange\\n3 eggs\\n";
fixtures.food_items.find(item => item.id === "Brownies").admin_comment = "Mix the batter.\\nBake for 25 minutes.\\nLet cool.\\nCut into squares.";
fixtures.food_items.find(item => item.id === "Ice cream").description_en = "Keep frozen until dessert. Bring a scoop and small bowls. Please label any dairy-free options separately. Put the extra spoons in a basket by the toppings.";
`;
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    for (const width of [1160, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 1100 }, hasTouch: width < 700 });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
      if (process.env.RSVP_TEST_DARK) await page.emulateMedia({ colorScheme: "dark" });
      await page.route("**/supabase.min.js", route => route.fulfill({
        contentType: "text/javascript", body: [mock, extra, menu].join("\n"),
      }));
      await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
      await page.locator("[data-tab=food]").click();
      await page.locator("#foodCategoriesTab").click();
      const tabs = page.locator("#foodCategoryTabs [role=tab]");
      const counts = () => tabs.locator("span").allTextContents();
      const desserts = page.locator('#foodCategoryTabs [data-group="desserts"]');
      const list = page.locator("#adminFoodList");
      const visible = list.locator(".food-compact-item:visible");
      const tools = page.locator("#foodCategoryTools");
      const add = page.locator("#foodTools").getByRole("button", { name: "Add item", exact: true });
      const addCategory = page.locator("#foodCategoryBar").getByRole("button", { name: "Add category", exact: true });
      const categoryDialog = page.getByRole("dialog", { name: "Add category", exact: true });
      // The role disappears before the close handler removes the dialog and restores focus.
      const categoryPopup = page.locator("dialog.food-category-dialog");
      const notePopup = page.locator("dialog.food-note-dialog");
      async function checkCategoryFields(dialog) {
        const input = await dialog.locator("#categoryName").boundingBox();
        const parent = await dialog.locator("#newCategoryParent").boundingBox();
        assert.equal(input.height, parent.height);
        assert.ok(width > 600 ? input.y === parent.y : parent.y >= input.y + input.height);
        assert.equal(await dialog.locator(".food-language-action").count(), 0);
        assert.equal(await dialog.getByRole("tab").count(), 3);
        assert.equal(await dialog.getByRole("textbox").count(), 1);
        assert.equal(await dialog.getByRole("combobox").count(), 1);
      }
      async function checkCategoryDialog(dialog) {
        await dialog.waitFor();
        assert.ok(await dialog.evaluate(el => el.matches(":modal") && el.scrollWidth <= el.clientWidth + 1));
        assert.ok(await dialog.locator("#categoryName").evaluate(el => el === document.activeElement));
        assert.equal(await dialog.locator("#newCategoryParent").inputValue(), "");
        assert.equal(await dialog.locator("#categoryName").inputValue(), "");
        await checkCategoryFields(dialog);
        assert.equal(await dialog.locator(".food-language-action, .item-lifecycle-actions").count(), 0);
        if (process.env.RSVP_TEST_ARTIFACTS) await dialog.screenshot({
          path:process.env.RSVP_TEST_ARTIFACTS+"/food-category-root-"+width+".png",
        });
        await dialog.locator("#categoryName").fill("Discard this draft");
        await dialog.getByRole("button", {name:"Cancel", exact:true}).click();
        await categoryPopup.waitFor({state:"detached"});
      }
      const child = list.locator('[data-food-category-id="cakes"]');
      const fit = async () => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        assert.ok(await visible.evaluateAll(items => items.every(item => {
          const quantity = item.querySelector(".food-item-counter")?.getBoundingClientRect();
          const recipe = item.querySelector(".food-inline-link")?.getBoundingClientRect();
          if (recipe) {
            const compact = matchMedia("(min-width: 1025px) and (pointer: fine)").matches;
            const hit = matchMedia("(pointer: coarse)").matches ? 36 : 44;
            if (recipe.width < hit || recipe.height < (compact ? 28 : hit)) return false;
            const title = item.querySelector(".food-item-title strong").getBoundingClientRect();
            if (innerWidth > 540 && (recipe.top >= title.bottom || recipe.bottom <= title.top)) return false;
            const notes = item.querySelector(".food-note-row")?.getBoundingClientRect();
            if (notes?.width && notes.left < title.left - 1) return false;
            if (quantity && quantity.top < recipe.bottom && quantity.bottom > recipe.top && quantity.left < recipe.right - 1) return false;
          }
          const edit = item.querySelector(".food-item-actions").getBoundingClientRect();
          return !quantity || quantity.right <= edit.left + 1 || quantity.bottom <= edit.top + 1;
        })), "recipe targets, counters and item controls must fit without overlap");
      };
      await desserts.waitFor();
      if (width === 1160) {
        for (const [locale, root, sub] of [["fo","Omaná","Smákøkur"], ["de","Nachspeisen","Kuchen"], ["en","Desserts","Cakes"]]) {
          await page.evaluate(async code => {
            await window.RSVP_I18N.setLanguage(code);
            document.getElementById("foodSearch").dispatchEvent(new Event("input"));
          }, locale);
          assert.ok((await desserts.textContent()).includes(root));
          assert.equal(await child.locator(":scope > summary .food-category-title").textContent(), sub);
          assert.equal(await list.locator('[data-food-category-id="desserts"] > summary .food-category-title').textContent(), root);
          assert.equal(await page.locator('#newFoodCategory option[value="Cakes"]').textContent(), root + " / " + sub);
          assert.equal(await page.locator('#newFoodCategory option[value="Small bites"]').textContent(), root + " / Small bites");
          assert.deepEqual(await counts(), ["11","2","2","7","0"]);
          if (locale !== "en") {
            await page.locator("#foodSearchToggle").click();
            for (const query of [sub, "Cakes"]) {
              await page.locator("#foodSearch").fill(query);
              assert.equal(await child.locator(".food-compact-item:visible").count(), 3);
            }
            await page.locator("#foodSearchClose").click();
          }
        }
      }
      assert.deepEqual(await counts(), ["11","2","2","7","0"]);
      assert.equal(await tabs.first().getAttribute("aria-selected"), "true");
      await addCategory.click();
      await checkCategoryDialog(categoryDialog);
      assert.ok(await addCategory.evaluate(button => button === document.activeElement));
      await add.click();
      assert.equal(await page.locator("dialog:modal #newFoodCategory").inputValue(), "Snacks");
      await page.locator("dialog:modal #newFoodCategory").selectOption("Cakes");
      const itemDialog = page.locator("dialog.food-item-dialog");
      async function checkItemDialog(mode) {
        assert.ok(await itemDialog.evaluate(el => el.matches(":modal") && el.scrollWidth <= el.clientWidth + 1));
        assert.equal(await itemDialog.locator("textarea:visible").count(), 2, "both item dialogs include notes");
        assert.equal(await itemDialog.getByRole("tab").count(), 3);
        assert.equal(await itemDialog.locator(".food-language-action, [data-food-language]").count(), 0);
        assert.equal(await itemDialog.locator(".food-language-panel:visible > label > input").count(), 1);
        const category = itemDialog.locator("form > label").first().locator("select");
        assert.equal(await category.inputValue(), "Cakes");
        assert.ok(await itemDialog.locator("details > summary").first().isVisible());
        if (mode === "edit") {
          assert.equal(await itemDialog.locator("[name=name_en]").inputValue(), "Chocolate cake");
          assert.equal(await itemDialog.locator("[name=admin_en]").inputValue(), "50g per person");
          assert.equal(await itemDialog.locator("[name=guest_en]").inputValue(), "Bring chilled");
          assert.ok(await itemDialog.locator("[type=submit]").isDisabled());
        }
        assert.ok(await itemDialog.getByRole("checkbox", { name: "Show to guests", exact: true }).isChecked(), mode + " shows guest visibility");
        const actions = itemDialog.locator(".food-edit-buttons");
        const cancel = await actions.locator(":scope > .secondary").boundingBox();
        const save = await actions.locator("[type=submit]").boundingBox();
        assert.ok(Math.abs(cancel.y - save.y) < 2 && save.x > cancel.x, "Cancel and submit stay together");
        if (process.env.RSVP_TEST_ARTIFACTS) await itemDialog.screenshot({
          path:process.env.RSVP_TEST_ARTIFACTS+"/food-"+mode+"-"+width+".png",
        });
      }
      await checkItemDialog("add");
      assert.ok(await page.locator("#newFoodName").isVisible());
      assert.equal(await page.locator("#newFoodCategory").inputValue(), "Cakes");
      await page.locator("#cancelFoodCreate").click();
      await itemDialog.waitFor({state:"detached"});
      await tabs.last().press("ArrowLeft");
      assert.equal(await desserts.getAttribute("aria-selected"), "true");
      assert.equal(await list.locator(":scope > .food-category > summary:visible").count(), 0);
      assert.equal(await visible.count(), 7, "direct and nested items appear once");
      assert.deepEqual(await child.locator(":scope > summary .tree-count").allTextContents(), ["3 items"]);
      assert.ok(await tools.isVisible());
      const view = page.locator("#foodView");
      const chooseView = async label => {
        await view.locator("summary").click();
        await view.getByRole("radio", { name: label }).check();
        assert.equal(await list.getAttribute("data-view"), label === "Compact" ? "compact" : "detail");
        assert.equal(await view.locator("strong").innerText(), label);
        assert.equal(await desserts.getAttribute("aria-selected"), "true");
      };
      assert.ok(await page.locator("#foodView + #foodOrder").isVisible());
      assert.equal(await view.locator("strong").innerText(), "Details");
      if (process.env.RSVP_TEST_ARTIFACTS) {
        await page.locator("#foodCategoriesSection").screenshot({
          path:process.env.RSVP_TEST_ARTIFACTS+"/food-menu-"+width+".png",
        });
      }
      assert.ok(await view.evaluate(el=>el.getBoundingClientRect().right<=el.nextElementSibling.getBoundingClientRect().left));
      const cake = visible.filter({ hasText: "Chocolate cake" });
      const carrot = visible.filter({ hasText: "Carrot cake" });
      await cake.locator("[data-edit-dish]").click();
      await checkItemDialog("edit");
      await itemDialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await itemDialog.waitFor({ state: "detached" });
      const badge = cake.locator(".food-household-count");
      const cakeNotes = cake.locator(".food-note-row");
      const claims = cake.locator(".food-claim-summary");
      const toggleCake = () => cake.locator(".food-item-text strong").click();
      const expandedRows = async () => {
        assert.ok(await badge.isHidden());
        assert.ok(await claims.isVisible());
        assert.match(await claims.innerText(), /Example child × 2/);
        assert.deepEqual(await cake.locator(".food-detail-label:visible").allTextContents(),
          ["Admin note", "Guest note", "Households"]);
        assert.ok(await cake.evaluate(item => {
          const rows = [...item.querySelectorAll(".food-note-row, .food-household-row")].map(row => row.getBoundingClientRect());
          return rows.length === 3 && rows.every((r, i) => r.height && (!i || r.top >= rows[i-1].bottom - 1));
        }), "expanded rows have separate lines in either view");
      };
      assert.equal(await badge.innerText(), "1", "two portions from one household count once");
      assert.equal(await badge.getAttribute("aria-label"), "1 household");
      assert.equal(await carrot.locator(".food-household-count").innerText(), "0");
      assert.ok(await badge.locator("svg").isVisible());
      assert.ok(await claims.isHidden());
      assert.deepEqual(await cakeNotes.locator(".small").allInnerTexts(), ["50g per person","Bring chilled"]);
      assert.equal(await cakeNotes.locator("svg:visible").count(), 2);
      assert.equal(await cakeNotes.locator(".food-detail-label span:visible").count(), 0);
      await toggleCake();
      await expandedRows();
      await fit();
      if (process.env.RSVP_TEST_ARTIFACTS) await page.locator("#foodCategoriesSection").screenshot({
        path:process.env.RSVP_TEST_ARTIFACTS + "/food-expanded-" + width + ".png",
      });
      await toggleCake();
      for (const [dish, label] of [[cake, "Recipe"], [carrot, "+ Recipe"]]) {
        const link = dish.getByRole("button", { name: label, exact: true });
        assert.ok(await link.isVisible());
        assert.ok(await link.locator(".food-recipe-cookie > svg").isVisible());
        assert.ok(await link.locator(".food-recipe-mark svg").isVisible());
        assert.equal(await link.innerText(), "");
      }
      assert.equal(await visible.locator("summary").getByText("Available", {exact: true}).count(), 0);
      const counter = cake.locator(".food-quantity-summary");
      assert.match(await counter.innerText(), /2 \/ 2/);
      assert.ok(await counter.locator("svg").isVisible());
      const gap = await cake.evaluate(item => {
        const badge = item.querySelector(".food-recipe-mark").getBoundingClientRect();
        const tick = item.querySelector(".fully-assigned svg").getBoundingClientRect();
        return tick.left - badge.right;
      });
      assert.ok(gap >= 4 && gap <= (width < 370 ? 22 : 10), `cookie to assignment tick at ${width}px: ${gap}px`);
      assert.match(await counter.getAttribute("title"), /^Fully assigned/);
      assert.equal(await counter.evaluate(el => getComputedStyle(el).color),
        await cake.locator(".food-inline-link").evaluate(el => getComputedStyle(el).color));
      assert.equal(await carrot.locator(".food-quantity-summary svg").count(), 0);
      await carrot.getByRole("button", { name: "Admin note", exact: true }).click();
      const editNote = page.getByRole("dialog", { name: "Admin note", exact: true });
      assert.ok(await editNote.getByRole("button", { name: "Save all" }).isDisabled());
      await editNote.getByRole("textbox").fill("");
      assert.ok(await editNote.getByRole("button", { name: /Remove/ }).isVisible());
      await editNote.locator('[role=tab][id$="-de"]').click();
      await editNote.getByRole("textbox").fill("Nur in der Küche");
      assert.ok(await editNote.getByRole("button", { name: "Save all" }).isEnabled());
      assert.ok(await editNote.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await editNote.getByRole("button", { name: "Cancel" }).click();
      await notePopup.waitFor({state:"detached"});
      const hidden = visible.filter({ hasText: "Lemon drizzle cake" });
      assert.ok(await hidden.locator('.food-quantity-summary[title^="Hidden"] svg').isVisible());
      await hidden.locator(".food-item-counter").click();
      assert.equal(await hidden.locator(".food-expanded").getByText("Hidden", {exact:true}).count(), 0);
      assert.equal(await list.locator(".food-expanded .food-item-status").count(), 0);
      await hidden.locator(".food-item-counter").click();
      const zero = visible.filter({ hasText: "Fresh fruit salad" });
      assert.ok(await zero.locator('.food-item-counter[title="Hidden"] svg').isVisible());
      assert.equal(await zero.locator(".food-quantity-summary").count(), 0);
      const brownies = visible.filter({ hasText: "Brownies" });
      const note = brownies.locator(".food-comment-grid .small[lang]");
      const more = brownies.getByRole("button", { name: "Show more", exact: true });
      await more.waitFor();
      assert.ok(await note.evaluate(n => n.scrollHeight > n.clientHeight + 1));
      assert.equal(await carrot.locator(".comment-more").count(), 0, "three visible lines need no toggle");
      await more.click();
      assert.ok(await note.evaluate(n => n.scrollHeight <= n.clientHeight + 1));
      assert.equal(await brownies.evaluate(n => n.open), false, "reading a note leaves the dish collapsed");
      await brownies.getByRole("button", { name: "Show less" }).click();
      assert.equal(await cake.locator(".food-note-shortcut:visible").count(), 0);
      await chooseView("Compact");
      assert.equal(await cake.locator(".food-note-shortcut:visible").count(), 2);
      assert.equal(await cake.locator(".food-note-shortcut .food-link-mark svg:visible").count(), 2);
      for (const [name, text] of [["Admin note", "50g per person"], ["Guest note", "Bring chilled"]]) {
        const action = cake.getByRole("button", { name, exact: true });
        await action.click();
        const popup = page.getByRole("dialog", { name, exact: true });
        assert.equal(await popup.getByRole("textbox").inputValue(), text);
        await popup.getByRole("button", {name:"Cancel", exact:true}).click();
        await notePopup.waitFor({state:"detached"});
        assert.ok(await action.evaluate(n=>n===document.activeElement && !n.closest("details").open));
      }
      const addNote = carrot.getByRole("button", { name: "Guest note", exact: true });
      assert.ok(await addNote.evaluate(el => el.classList.contains("edit-only")));
      await addNote.click();
      const emptyNote = page.getByRole("dialog", { name: "Guest note", exact: true });
      assert.equal(await emptyNote.getByRole("textbox").inputValue(), "");
      await emptyNote.getByRole("button", {name:"Cancel", exact:true}).click();
      await notePopup.waitFor({state:"detached"});
      assert.ok(await note.isHidden() && await more.isHidden());
      assert.ok(await claims.isHidden() && await badge.isVisible() && await cakeNotes.first().isHidden());
      await toggleCake();
      await expandedRows();
      assert.equal(await cake.locator(".food-note-shortcut:visible").count(), 0);
      await chooseView("Details");
      await expandedRows();
      await chooseView("Compact");
      await toggleCake();
      assert.ok(await counter.isVisible() && await cake.locator(".food-recipe-cookie").isVisible());
      await fit();
      assert.ok(await visible.evaluateAll(items=>items.every(item=>{
        const box = selector => item.querySelector(selector).getBoundingClientRect();
        const title = box(".food-item-text");
        const icons = [...item.querySelectorAll(".food-item-links button")].map(b=>b.getBoundingClientRect());
        const recipe = box(".food-inline-link");
        const counter = box(".food-item-counter");
        const count = box(".food-household-count");
        const edit = box(".food-item-actions");
        if (icons.length!==3 || icons.some((r,i)=>r.width<36 || (i && icons[i-1].right>r.left+1))) return false;
        if (innerWidth <= 540) return title.bottom <= recipe.top + 1 && count.bottom <= recipe.top + 1 &&
          title.right <= counter.left+1 && recipe.right <= edit.left+1 && recipe.top < edit.bottom;
        return title.width > 0 && title.right <= icons[0].left + 1 && recipe.right <= counter.left + 1 &&
          box(".food-item-text strong").right <= icons[0].left + 1 && count.width > 0 && count.right <= icons[0].left + 1 &&
          title.top < recipe.bottom && title.bottom > recipe.top && title.top < counter.bottom && title.bottom > counter.top;
      })), "Compact keeps the shortcuts together without overlap at " + width);
      if (process.env.RSVP_TEST_ARTIFACTS) await page.locator("#foodCategoriesSection").screenshot({
        path:process.env.RSVP_TEST_ARTIFACTS + "/food-compact-" + width + ".png",
      });
      await page.locator("#foodOrder").click();
      await fit();
      await page.locator("#foodOrder").click();
      await brownies.locator("summary strong").first().click();
      await note.waitFor();
      assert.ok(await more.isHidden(), "open items show the full note in both views");
      assert.ok(await note.evaluate(n=>n.scrollHeight <= n.clientHeight+1));
      await chooseView("Details");
      assert.ok(await brownies.evaluate(node=>node.open));
      await brownies.locator("summary strong").first().click();
      assert.ok(await note.isVisible() && await claims.isHidden() && await badge.isVisible());
      await more.waitFor();
      if (width === 1160) {
        const wrapped = visible.filter({ hasText: "Ice cream" }).locator(".comment-more");
        assert.equal(await wrapped.count(), 0);
        for (const size of [1025, 1024, 820, 567, 320]) {
          await page.setViewportSize({ width: size, height: 1100 });
          assert.ok(await cake.locator(".food-recipe-cookie").isVisible());
          await fit();
          if (size === 567 && process.env.RSVP_TEST_ARTIFACTS)
            await page.locator("[data-panel=food]").screenshot({ path: process.env.RSVP_TEST_ARTIFACTS + "/food-567.png" });
        }
        await wrapped.click();
        assert.equal(await wrapped.getAttribute("aria-expanded"), "true");
        await page.setViewportSize({ width, height: 1100 });
        await wrapped.waitFor({ state: "detached" });
      }
      await fit();
      if (process.env.RSVP_TEST_ARTIFACTS) await page.locator("[data-panel=food]").screenshot({
        path: process.env.RSVP_TEST_ARTIFACTS + "/food-" + width + ".png",
      });
      await page.locator("#collapseFood").click();
      assert.equal(await visible.count(), 1, "direct item stays accessible");
      await page.locator("#expandFood").click();
      assert.equal(await visible.count(), 7);
      assert.equal(await list.locator(".food-compact-item[open]").count(),0);
      await carrot.locator(".food-item-title strong").click();
      await page.locator("#expandFood").click();
      assert.ok(await carrot.evaluate(n=>n.open), "Expand all preserves a dish already opened by hand");
      assert.equal(await list.locator(".food-compact-item[open]").count(),1);
      await page.locator("#collapseFood").click();
      assert.equal(await list.locator(".food-compact-item[open]").count(),0);
      await page.locator("#expandFood").click();
      assert.equal(await list.locator(".food-order:visible").count(), 0);
      await page.locator("#foodOrder").click();
      assert.equal(await child.locator(":scope > summary .food-order:visible").count(), 2);
      await fit();
      await page.locator("#foodOrder").click();
      await page.locator("#foodSearchToggle").click();
      await page.locator("#foodSearch").fill("salad");
      assert.deepEqual(await counts(), ["1","0","0","1","0"]);
      assert.equal(await visible.count(), 1);
      // WebKit can still be adjusting the page scroll after the list shrinks.
      await tabs.nth(1).evaluate(tab => tab.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }));
      await tabs.nth(1).click();
      assert.ok(await list.locator(".food-no-results").isVisible());
      await add.click();
      assert.equal(await page.locator("#newFoodCategory").inputValue(), "Snacks");
      await page.locator("#newFoodName").fill("New snack");
      assert.ok(await page.locator("dialog:modal #addFoodForm").isVisible());
      assert.ok(await page.locator("#newFoodName").isVisible());
      assert.equal(await page.locator("#newFoodName").inputValue(), "New snack");
      await page.locator("#cancelFoodCreate").click();
      await itemDialog.waitFor({state:"detached"});
      await desserts.click();
      await page.locator("#foodSearchClose").click();
      await page.locator("#foodArchiveTab").click();
      assert.ok(await page.locator("#foodArchiveHost").getByText("Old cake").isVisible());
      await page.locator("#foodUnitsTab").click();
      assert.ok(await page.locator("#foodUnitsHost .type-manager-add").isVisible());
      await page.locator("#foodCategoriesTab").click();
      const pencil = child.locator(":scope > summary").getByRole("button", { name: "Rename food category" });
      const edit = page.getByRole("dialog", {name:"Edit category", exact:true});
      const name = edit.locator("#categoryName"), parent = edit.locator("#newCategoryParent");
      const update = edit.getByRole("button", {name:"Save", exact:true});
      await pencil.click();
      assert.ok(await edit.evaluate(el => el.matches(":modal") && el.scrollWidth <= el.clientWidth + 1));
      await checkCategoryFields(edit);
      assert.equal(await name.inputValue(), "Cakes");
      assert.equal(await parent.inputValue(), "desserts");
      assert.equal(await parent.locator('option[value="cakes"]').count(), 0);
      assert.ok(await update.isDisabled());
      if (process.env.RSVP_TEST_ARTIFACTS) await edit.screenshot({
        path:process.env.RSVP_TEST_ARTIFACTS+"/food-edit-category-"+width+".png",
      });
      await name.fill("Draft cakes");
      await edit.locator("#categoryTab-de").click();
      assert.equal(await edit.getByRole("textbox").inputValue(), "Kuchen");
      await edit.getByRole("textbox").fill("Entwurf");
      await parent.selectOption("fruit");
      await edit.locator("#categoryTab-de").press("Home");
      assert.equal(await edit.getByRole("textbox").inputValue(), "Draft cakes");
      await page.locator("#foodSearch").dispatchEvent("input");
      assert.equal(await name.inputValue(), "Draft cakes");
      assert.equal(await parent.inputValue(), "fruit");
      await edit.getByRole("button", { name: "Cancel" }).click();
      await categoryPopup.waitFor({state:"detached"});
      assert.ok(await pencil.evaluate(button => button === document.activeElement));
      assert.equal(await page.evaluate(() => window.__categoryEdits?.length || 0), 0);
      await pencil.click();
      assert.equal(await name.inputValue(), "Cakes");
      assert.equal(await parent.inputValue(), "desserts");
      await parent.selectOption("fruit");
      await edit.locator("#categoryTab-de").click();
      assert.equal(await edit.getByRole("textbox").inputValue(), "Kuchen");
      await edit.getByRole("textbox").fill("Torten");
      await edit.locator("#categoryTab-fo").click();
      await edit.getByRole("textbox").fill("Køkur");
      assert.equal(await parent.inputValue(), "fruit");
      await update.click();
      await categoryPopup.waitFor({state:"detached"});
      await list.locator('[data-food-category-id="fruit"] [data-food-category-id="cakes"]').waitFor();
      assert.deepEqual(await page.evaluate(() => window.__categoryEdits), [{
        p_category_id:"cakes", p_name:"Cakes", p_parent_id:"fruit",
        p_expected_name:"Cakes", p_expected_parent:"desserts",
      }]);
      assert.deepEqual(await page.evaluate(() => window.__categoryTranslations[0]), [
        {key:"food-category:cakes:name",language:"fo",value:"Køkur"},
        {key:"food-category:cakes:name",language:"de",value:"Torten"},
      ]);
      await pencil.click();
      await edit.locator("#categoryTab-de").click();
      assert.equal(await edit.getByRole("textbox").inputValue(), "Torten");
      await edit.getByRole("textbox").fill("");
      await update.click();
      await categoryPopup.waitFor({state:"detached"});
      assert.equal(await page.evaluate(() => window.__categoryEdits.length), 1, "Translation-only save skips the category write");
      assert.deepEqual(await page.evaluate(() => window.__categoryTranslations.at(-1)), [
        {key:"food-category:cakes:name",language:"de",value:""},
      ]);
      await tools.getByRole("button", {name:"Rename food category"}).click();
      assert.equal(await name.inputValue(), "Desserts");
      assert.equal(await parent.inputValue(), "");
      assert.equal(await parent.locator('option[value="cakes"]').count(), 0);
      await page.keyboard.press("Escape");
      await categoryPopup.waitFor({state:"detached"});
      assert.equal(await page.getByRole("button", { name: "Add sub-category", exact: true }).count(), 0);
      assert.equal(await page.locator("#foodCategoryBar #foodCategoryAdd").count(), 1);
      await addCategory.click();
      await checkCategoryDialog(categoryDialog);
      await page.evaluate(() => {
        window.__accessPermissions.preset = "custom";
        window.__accessPermissions.sections.food = "view";
        const item = window.__fixtures.food_items.find(f => f.id === "Carrot cake");
        item.admin_comment = null;
        item.admin_comment_translations = { de: "Nur für die Küche" };
      });
      await refreshFixture(page);
      await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
      assert.equal(await desserts.getAttribute("aria-selected"), "true");
      assert.equal(await tools.isVisible(), false);
      await chooseView("Compact");
      assert.ok(await carrot.locator(".food-comment-grid .small[lang]").isHidden());
      assert.equal(await carrot.locator(".food-note-shortcut:visible").count(), 1);
      assert.ok(await carrot.getByRole("button", {name:"Guest note",exact:true}).isHidden());
      await carrot.getByRole("button", {name:"Admin note",exact:true}).click();
      const readOnly = page.getByRole("dialog",{name:"Admin note",exact:true});
      assert.equal(await readOnly.getByRole("textbox").isEditable(), false);
      await readOnly.getByRole("button", {name:"Close",exact:true}).click();
      await notePopup.waitFor({state:"detached"});
      await chooseView("Details");
      assert.equal(await page.locator("#foodCategoriesSection .edit-only:visible").count(), 0);
      assert.ok(await cake.getByRole("button", { name: "Recipe", exact: true }).isVisible());
      assert.equal(await carrot.locator(".food-inline-link").count(), 0);
      assert.ok(await carrot.getByRole("button", { name: "Guest note", exact: true }).isHidden());
      await carrot.getByRole("button", { name: "Admin note", exact: true }).click();
      const readNote = page.getByRole("dialog", { name: "Admin note", exact: true });
      assert.equal(await readNote.getByRole("textbox").isEditable(), false);
      assert.equal(await readNote.getByRole("textbox").inputValue(), "Nur für die Küche");
      assert.ok(await readNote.locator(".recipe-fallback").isVisible());
      await readNote.locator('[role="tab"][id$="-de"]').click();
      assert.ok(await readNote.locator(".recipe-fallback").isHidden());
      assert.equal(await readNote.getByRole("textbox").getAttribute("lang"), "de");
      assert.equal(await readNote.getByRole("button", {name:"Save"}).count(),0);
      await readNote.getByRole("button", { name: "Close", exact: true }).click();
      await notePopup.waitFor({state:"detached"});
      await page.evaluate(() => {
        window.__accessPermissions.preset = "full";
        window.__accessPermissions.sections.food = "edit";
        window.__fixtures.food_categories = [];
        window.__fixtures.food_items = [];
        window.__fixtures.food_claims = [];
        window.__groups = [];
      });
      await refreshFixture(page);
      await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
      assert.equal(await tabs.count(), 0);
      assert.ok(await add.isDisabled());
      await addCategory.click();
      assert.ok(await page.locator("#categoryName").isVisible());
      assert.equal(await page.locator("#newCategoryParent").inputValue(), "");
      await categoryDialog.locator("#categoryTab-de").click();
      await categoryDialog.getByRole("textbox").fill("Erste Kategorie");
      await page.evaluate(() => { window.__failTranslations = true; });
      const save = categoryDialog.getByRole("button", {name:"Save", exact:true});
      await save.click();
      await categoryDialog.locator(".form-feedback[data-state=error]").waitFor();
      assert.equal(await categoryDialog.getByRole("textbox").inputValue(), "Erste Kategorie");
      await save.click();
      await categoryDialog.locator(".form-feedback").filter({ hasText: "Translation save failed" }).waitFor();
      assert.equal(await categoryDialog.getByRole("textbox").inputValue(), "Erste Kategorie");
      assert.equal(await categoryDialog.locator("#categoryName").inputValue(), "Erste Kategorie");
      await save.click();
      await categoryPopup.waitFor({state:"detached"});
      await page.locator('#foodCategoryTabs [data-group="first"]').waitFor();
      assert.deepEqual(await page.evaluate(() => window.__createdCategories.map(c => c.p_parent_id)), [null, null]);
      assert.deepEqual(await page.evaluate(() => window.__categoryTranslations.slice(-2)), Array(2).fill([
        {key:"food-category:first:name",language:"de",value:"Erste Kategorie"},
      ]));
      assert.ok(await add.isEnabled());
      await add.click();
      assert.ok(await itemDialog.locator('[type="submit"]').isEnabled());
      assert.equal(await itemDialog.locator("#newFoodCategory").inputValue(), "Erste Kategorie");
      await itemDialog.locator("#cancelFoodCreate").click();
      await itemDialog.waitFor({state:"detached"});
      assert.deepEqual(errors, []);
      await page.close();
      console.log("PASS", width, "category counts, nested and direct items, search, order, drafts, scoped creation and read-only access");
    }
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
