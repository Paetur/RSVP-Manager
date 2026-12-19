const { refreshFixture, setInvitesGrouping } = require("./helpers/admin-toolbar.cjs");
const { chromium } = require("playwright"),
  assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { server, mock, extra } = createFoodHarness("invites-order");
const behavior = `fixtures.event_settings[0].planning_config.groups.reverse();
fixtures.relation_groups=[{id:cat1,name:'Family',sort_order:2},{id:cat2,name:'Zulu first',sort_order:1}];
fixtures.households[0].sort_order=10;fixtures.households[1].sort_order=0;
fixtures.households[2].relation_group_id=cat1;
const newHousehold=(id,name,relation,parent,order)=>({id,household_name:name,planning_group_id:'group_b',relation_group_id:relation,parent_id:parent,sort_order:order,language:'en',rsvp_state:'open'});
fixtures.households.push(newHousehold('root-a','Early root',cat1,null,5),newHousehold('child-a','Child of early root',cat1,'root-a',1),newHousehold('root-z','Zulu root',cat2,null,99),newHousehold('ungrouped','Ungrouped root',null,null,100),newHousehold('archived','Archived root',cat1,null,-1));fixtures.households.at(-1).archived_at='2026-01-01';
for(const h of fixtures.households.filter(h=>h.id!==h1&&!fixtures.guests.some(g=>g.household_id===h.id)))fixtures.guests.push({id:'guest-'+h.id,household_id:h.id,first_name:'Guest',last_name:h.household_name});`;
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1160]) {
      const page = await browser.newPage({ viewport: { width, height: 1100 } }),
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "en"),
      );
      await page.route("**/supabase.min.js", (r) =>
        r.fulfill({
          contentType: "text/javascript",
          body: mock + "\n" + extra + "\n" + behavior,
        }),
      );
      await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
      await page.waitForFunction(
        () => document.querySelector("#inviteOverviewCounts .invite-stat-row"),
      );
      async function compare() {
        await page.locator("[data-tab=households]").click();
        const household = await page
          .locator("#householdRows > .hierarchy-section")
          .evaluateAll((tops) =>
            tops.flatMap((top) =>
              [...top.querySelectorAll(".hierarchy-group")].map((group) => ({
                top: top.dataset.treeKey.replace("planning-group:", ""),
                relation: group.dataset.relationGroupId,
                ids: [...group.querySelectorAll(".household-tree-node")].map(
                  (h) => h.dataset.treeKey.replace("household:", ""),
                ),
              })),
            ),
          );
        await page.locator("[data-tab=invites]").click();
        const invite = await page
          .locator("#inviteRows .invite-overview-group")
          .evaluateAll((groups) =>
            groups.map((g) => ({
              top: g.dataset.planningGroupId,
              relation: g.dataset.relationGroupId,
              ids: [...g.querySelectorAll("[data-invite-household]")].map(
                (h) => h.dataset.inviteHousehold,
              ),
            })),
          );
        const visible = new Set(invite.flatMap((g) => g.ids));
        const expected = household
          .map((g) => ({ ...g, ids: g.ids.filter((id) => visible.has(id)) }))
          .filter((g) => g.ids.length);
        assert.deepEqual(
          invite,
          expected,
          "group order and parent/child traversal match the actual Households view",
        );
        assert.equal(
          new Set(invite.flatMap((g) => g.ids)).size,
          invite.flatMap((g) => g.ids).length,
          "no duplicate households",
        );
        return invite;
      }
      const first = await compare();
      assert.deepEqual(first[0].ids, ["ungrouped"]);
      assert.deepEqual(first[1].ids, ["root-z"]);
      assert.deepEqual(
        first[2].ids,
        ["root-a", "child-a", "22222222-2222-4222-8222-222222222222"],
        "empty grouping parents still determine descendant placement",
      );
      await page.evaluate(() => {
        fixtures.relation_groups[0].sort_order = -1;
        fixtures.households.find((h) => h.id === "root-a").sort_order = 20;
      });
      await refreshFixture(page);
      await page.waitForFunction(
        () => !document.querySelector("#refreshButton").disabled,
      );
      const reordered = await compare();
      assert.equal(
        reordered[0].relation,
        "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      );
      assert.deepEqual(reordered[0].ids, [
        "22222222-2222-4222-8222-222222222222",
        "root-a",
        "child-a",
      ]);
      await page.locator("#inviteSearchToggle").click();
      await page.locator("#inviteSearch").fill("Child");
      await compare();
      await page.locator("#inviteSearchClose").click();
      await setInvitesGrouping(page, false);
      const flat = await page
        .locator("#inviteRows [data-invite-household]")
        .evaluateAll((rows) => rows.map((row) => ({
          id: row.dataset.inviteHousehold,
          name: row.querySelector(".invite-compact-name").textContent.trim(),
        })));
      assert.deepEqual(
        flat.map(({ id }) => id).sort(),
        reordered.flatMap(({ ids }) => ids).sort(),
        "Alphabetic shows the same active households as Relational",
      );
      const names = flat.map(({ name }) => name);
      assert.deepEqual(
        names,
        [...names].sort(new Intl.Collator("en-GB").compare),
        "Alphabetic sorts the entire list by household name",
      );
      await setInvitesGrouping(page, true);
      await compare();
      const expectedServices=await page.evaluate(()=>{
        const expected=[];
        for(const [index,service] of ['messages','email','whatsapp','sms','none'].entries()){
          const id='service-scope-'+service,guest='service-guest-'+service;
          fixtures.households.push({id,household_name:'Service scope '+service,primary_guest_id:guest,language:'en',planning_group_id:'group_b',rsvp_state:'open',sort_order:200+index});
          fixtures.guests.push({id:guest,household_id:id,first_name:'Service',last_name:service,mobile:service==='email'?null:'+1202555010'+index,email:service==='email'?'synthetic@example.invalid':null,preferred_contact_method:service==='messages'?null:service==='none'?'manual':service});
          expected.push({id,service:service==='whatsapp'?'messages':service});
        }
        return expected;
      });
      await refreshFixture(page);await page.waitForFunction(()=>!document.getElementById('refreshButton').disabled);
      await setInvitesGrouping(page,'service');
      const serviceGroups=await page.locator('#inviteRows .invite-overview-group').evaluateAll(groups=>groups.map(group=>({service:group.dataset.inviteService,title:group.querySelector('h3').firstChild.textContent, count:Number(group.querySelector('.invite-format-count').textContent),ids:[...group.querySelectorAll('[data-invite-household]')].map(row=>row.dataset.inviteHousehold),outlined:parseFloat(getComputedStyle(group).borderTopWidth)>0&&parseFloat(getComputedStyle(group).borderBottomLeftRadius)>0})));
      assert.deepEqual(serviceGroups.map(group=>group.service),['messages','sms','email','none'],'service groups follow the stable service order');
      assert.deepEqual(serviceGroups.map(group=>group.title),['Photo & Text','Text-Only','Email','Needs contact']);
      for(const item of expectedServices)assert.ok(serviceGroups.find(group=>group.service===item.service).ids.includes(item.id),'household belongs to its service group: '+item.service);
      for(const group of serviceGroups)assert.equal(group.count,group.ids.length);
      const groupedIds=serviceGroups.flatMap(group=>group.ids);assert.equal(new Set(groupedIds).size,groupedIds.length,'service grouping has no duplicate households');
      assert.ok(serviceGroups.every(group=>group.outlined),'every service has its own outline box');
      await page.locator('#inviteSearchToggle').click();
      await page.locator('#inviteSearch').fill('Service scope email');
      assert.equal(await page.locator('#inviteRows .invite-overview-group').count(),1,'search omits empty service boxes');
      assert.equal(await page.locator('#inviteRows .invite-overview-group').getAttribute('data-invite-service'),'email');
      await refreshFixture(page);await page.waitForFunction(()=>!document.getElementById('refreshButton').disabled);
      assert.equal(await page.evaluate(()=>window.RSVP_ADMIN_PREFERENCES.invitesGrouping),'service','refresh preserves service grouping');
      await page.locator('#inviteSearch').fill('');
      await setInvitesGrouping(page,false);assert.equal(await page.locator('#inviteRows .invite-overview-group').count(),0,'None returns to the unboxed flat list');
      await setInvitesGrouping(page,true);await compare();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(
      "PASS grouped Invites matches Households: top-level/manual relational order, roots/descendants, empty parents, ungrouped/archived, search, refresh/reorder and flat toggle at 390/1160px.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
