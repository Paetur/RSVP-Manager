const { refreshFixture, selectInterfaceSettingsTab } = require("./helpers/admin-toolbar.cjs");
const fs = require("node:fs"),
  path = require("node:path");
const { chromium, webkit } = require("playwright"),
  assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { openBox } = require("./helpers/local-edit-ui.cjs");
const { server, mock, extra, stageExtra, out } =
  createFoodHarness("local-editors", { root: process.env.RSVP_TEST_SITE_ROOT, out: process.env.RSVP_TEST_ARTIFACTS });
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const seed = `fixtures.event_languages.forEach(l=>l.display_name={en:"English",fo:"Føroyskt",de:"Deutsch"}[l.language_code]);fixtures.event_settings[0].is_published=false;fixtures.event_settings[0].planning_config={groups:[{id:'bound',names:{en:'Existing family'}}],labels:{households:{},guests:{}}};fixtures.households[0].planning_group_id='bound';const localRpc=client.rpc;client.rpc=async(n,a)=>{if(n==='admin_save_features'&&window.__failFeatures){window.__failFeatures=false;return {error:{message:'Synthetic feature conflict'}};}return localRpc(n,a);};`;
    await page.route("**/supabase.min.js", (r) =>
      r.fulfill({
        contentType: "text/javascript",
        body: mock + "\n" + extra + "\n" + stageExtra + "\n" + seed,
      }),
    );
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await page.waitForFunction(
      () => document.querySelector("#inviteOverviewCounts .invite-stat-row"),
    );
    assert.equal(await page.locator("#editModeButton").count(), 0);
    assert.equal(
      await page.locator("#adminApp").getAttribute("data-mode"),
      null,
    );
    await page.locator("[data-tab=events]").click();
    const settings = page.locator("#eventSettingsForm");
    const features = page.locator("#eventFeaturesHost form");
    const planning = page.locator("#planningConfigHost form");
    const tabs = page.locator("#eventWorkspaceTabs [role=tab]");
    const selected = page.locator("#eventWorkspaceTabs [aria-selected=true]");
    assert.deepEqual(await tabs.allTextContents(), ["Settings", "Planning", "Features"]);
    assert.equal(await selected.getAttribute("id"), "eventTabSettings");
    for (const form of [settings, planning, features]) {
      assert.ok(await form.isVisible());
      assert.equal(await page.locator("[data-panel=events] [role=tabpanel]:visible").count(), 1);
      assert.ok(await form.locator("button[type=submit]").isDisabled());
      await selected.press("ArrowRight");
    }
    assert.ok(await settings.isVisible());
    const name = settings.locator("#settingName");
    const originalName = await name.inputValue();
    const group = planning.locator(".planning-groups > fieldset").first()
      .getByLabel("English", { exact: true });
    await name.fill("Unsaved celebration");
    await selected.press("ArrowRight");
    await group.fill("Unsaved family");
    const other = features.getByRole("checkbox", { name: "Tasks", exact: true });
    assert(
      await planning
        .getByRole("button", { name: "Remove group", exact: true })
        .isDisabled(),
    );
    await selected.press("End");
    await other.uncheck();
    await page.evaluate(() => (window.__failFeatures = true));
    await features.getByRole("button", { name: "Save", exact: true }).click();
    await features.locator(".form-feedback[data-state=error]").waitFor();
    assert.equal(
      await features
        .getByRole("checkbox", { name: "Tasks", exact: true })
        .isChecked(),
      false,
    );
    assert(await planning.isHidden());
    await features.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.ok(await features.isVisible() && await other.isChecked());
    assert.equal(await group.inputValue(), "Unsaved family");
    assert.equal(await name.inputValue(), "Unsaved celebration");
    await other.uncheck();
    const loads = await page.evaluate(() => window.__fetchCount);
    await features.getByRole("button", { name: "Save", exact: true }).press("Enter");
    await page.waitForFunction(previous => window.__stageWrites === 1 &&
      window.__fetchCount > previous && document.querySelector("[data-tab=other]").disabled, loads);
    await features.locator("[data-discard]:focus").waitFor({ timeout: 4000 });
    assert.ok(await features.isVisible());
    assert.ok(await features.locator("button[type=submit]").isDisabled());
    assert.equal(await other.isChecked(), false);
    assert.equal(await group.inputValue(), "Unsaved family", "saving Features retains the planning draft");
    assert.equal(await name.inputValue(), "Unsaved celebration", "saving Features retains the event draft");
    assert.ok(await planning.locator("button[type=submit]").isEnabled());
    assert.ok(await settings.locator("button[type=submit]").isEnabled());
    await selected.press("ArrowLeft");
    await planning.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await group.inputValue(), "Existing family");
    assert.equal(await name.inputValue(), "Unsaved celebration");
    await selected.press("Home");
    await settings.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await name.inputValue(), originalName);
    assert.equal(
      await page.evaluate(() => fixtures.event_settings[0].is_published),
      false,
    );
    await page.locator("#settingsToggle").click();
    await page.locator("[data-settings-tab=interface]").click();
    fs.mkdirSync(out, { recursive: true });
    await page
      .locator("[data-settings-panel=interface]")
      .screenshot({ path: path.join(out, "interface-read-phone.png") });
    await selectInterfaceSettingsTab(page);
    await page.locator("#personalPreferencesForm").waitFor();
    await page.locator("[data-settings-panel=checklist]")
      .screenshot({ path: path.join(out, "interface-edit-phone.png") });
    await page.locator("[data-settings-tab=interface]").click();
    const appearance = await openBox(page, "guest-customization:phone");
    assert(await appearance.isVisible());
    await appearance.getByRole("button", { name: "Cancel", exact: true }).click();
    await appearance.waitFor({ state: "hidden" });
    await selectInterfaceSettingsTab(page, "messages");
    const messages = page.locator('[data-form-key="notification-preferences:phone"]');
    assert.equal(await messages.isVisible(), true);
    await messages.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await messages.isVisible(), true);
    await page.locator("[data-settings-tab=templates]").click();
    await page.locator("details.template-create > summary").click();
    await page.locator('[data-form-key="invitation-template:new"]').waitFor();
    assert(
      await page
        .locator("#invitationTemplatesList [data-form-key=\"invitation-template:new\"]")
        .isVisible(),
    );
    await page
      .locator("#invitationTemplatesList [data-form-key=\"invitation-template:new\"]")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await page.evaluate(() => {
      for (const k in window.__accessPermissions.sections)
        window.__accessPermissions.sections[k] = "view";
    });
    await refreshFixture(page);
    await page.waitForFunction(
      () => !document.getElementById("refreshButton").disabled,
    );
    assert.equal(
      await page
        .locator("#invitationTemplatesList [data-local-edit]:visible")
        .count(),
      0,
    );
    await selectInterfaceSettingsTab(page);
    const personal = page.locator("#personalPreferencesForm");
    assert.equal(await personal.isVisible(), true);
    for (const group of ["appearance", "date"]) {
      const system = personal.locator(
        `[data-preference-choices="${group}"] [data-preference-choice="system"]`,
      );
      assert.equal(await system.isEnabled(), true, `Personal ${group} stays editable with view access`);
    }
    await selectInterfaceSettingsTab(page, "invites");
    const invites = page.locator("#invitesAppearanceForm");
    assert.equal(await invites.isVisible(), true);
    assert.equal(await page.locator('[data-local-edit="invites-appearance"]').count(), 0);
    assert.equal(await invites.locator("#inviteShowText").isEnabled(), true);
    await invites.locator("#cancelInvitesAppearance").click();
    assert.equal(await invites.isVisible(), true);
    await selectInterfaceSettingsTab(page, "overview");
    assert.equal(await page.locator("#overviewAppearanceForm").isVisible(), true);
    assert.equal(await page.locator("#overviewAppearanceForm [data-overview-grip]").first().isEnabled(), true);
    await page.locator("[data-settings-tab=interface]").click();
    assert.equal(
      await page
        .locator('[data-local-edit^="guest-customization:"]:visible')
        .count(),
      0,
    );
    await selectInterfaceSettingsTab(page, "messages");
    assert.equal(await page.locator("#settingsEventMessages #notificationSettingsHost").isVisible(), true);
    assert.equal(await messages.getByRole("radio").first().isDisabled(), true);
    assert.equal(await messages.locator("button:visible").count(), 0);
    await page.evaluate(() => {
      window.__accessPermissions.preset = "custom";
      window.__accessPermissions.sections.settings = "none";
    });
    await refreshFixture(page);
    await page.waitForFunction(
      () => !document.getElementById("refreshButton").disabled,
    );
    assert.equal(await page.locator("#settingsTabEventMessages").isVisible(), true);
    assert.equal(await page.locator("#settingsTabEventMessages").isDisabled(), true);
    assert.equal(await page.locator("#settingsEventMessages").isVisible(), false);
    assert.equal(await personal.isVisible(), true, "losing settings access returns to personal Interface");
    assert.deepEqual(errors, []);
    console.log(
      "PASS direct Events editing, independent drafts through Save, Cancel and failed saves, group guards, unpublished state, templates, Interface panels and view-only permissions.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
