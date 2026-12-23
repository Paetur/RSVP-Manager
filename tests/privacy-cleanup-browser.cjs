// Published admin UI with an isolated mock SDK. No real account or data.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { selectDatabaseTab } = require("./helpers/admin-toolbar.cjs");
const { server, mock, extra, cleanup } = createPublicFoodHarness("privacy-cleanup");
const integration = `
fixtures.event_settings[0].is_published = true;
const earlierCleanupRpc = client.rpc;
const reviewed = { deleted_drafts: 3, historical_copies: 8, orphan_pictures: 1, orphan_templates: 2,
  shared_pictures: 4, manual_review: 5, estimated_bytes: 1536, state: "synthetic-state-1" };
window.cleanup = { calls: [], preview: { ...reviewed } };
client.rpc = async (name, args) => {
  if (name === "admin_preview_privacy_cleanup") {
    const result = { ...cleanup.preview };
    cleanup.calls.push({ name, args });
    if (cleanup.hold) await new Promise(resolve => cleanup.resume = resolve);
    return { data: result };
  }
  if (name === "admin_apply_privacy_cleanup") {
    cleanup.calls.push({ name, args });
    if (cleanup.fail) return { error: { message: cleanup.fail } };
    cleanup.preview = { ...reviewed, deleted_drafts: 0, historical_copies: 0, orphan_pictures: 0,
      orphan_templates: 0, estimated_bytes: 0, state: "synthetic-state-2" };
    return { data: { ...cleanup.preview } };
  }
  return earlierCleanupRpc(name, args);
};
`;

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const engine = process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 920 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await routeSyntheticSdk(page, mock + "\n" + extra + "\n" + integration);
    const tab = page.locator("#databaseTabPrivacy"), details = page.locator("#databasePrivacyDetails");
    const refresh = page.locator("#databaseRefreshPrivacy"), apply = page.locator("#databaseApplyPrivacy");
    const status = page.locator("#databasePrivacyStatus"), dialog = page.locator("dialog.admin-confirmation[open]");
    const calls = () => page.evaluate(() => cleanup.calls.filter(call => call.name === "admin_apply_privacy_cleanup"));
    await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", new URLSearchParams(location.search).get("language")));
    async function open(language) {
      await page.goto("http://127.0.0.1:" + server.address().port + "/admin/?language=" + language);
      await page.waitForFunction(() => document.querySelector("#inviteOverviewCounts .invite-stat-row"));
      await page.locator("#settingsToggle").click();
      await page.locator("[data-settings-tab=backups]").click();
      assert.deepEqual(await page.evaluate(() => cleanup.calls), []);
      await tab.click();
      await details.waitFor();
      assert.deepEqual(await page.evaluate(() => cleanup.calls.map(c => c.name)), ["admin_preview_privacy_cleanup"]);
    }
    await open("en");
    assert.equal(await details.locator('[data-privacy-count="estimated_bytes"]').innerText(), "1.5 KiB");
    assert.equal(await details.locator('[data-privacy-count="deleted_drafts"]').innerText(), "3");
    assert.equal(await details.locator("#databasePrivacyReview").isVisible(), true);
    assert.ok(!(await page.locator("#databasePrivacyPanel").innerHTML()).includes("synthetic-state"));
    await apply.click();
    assert.equal(await dialog.evaluate(node => node.matches(":modal")), true);
    assert.deepEqual(await calls(), []);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await calls(), []);
    await apply.click();
    await page.evaluate(async () => {
      window.__accessPermissions.preset = "custom";
      await window.RSVP_ADMIN_ACCESS.refresh();
    });
    await dialog.locator("[data-inline-confirm]").click();
    assert.deepEqual(await calls(), [], "a permission change while confirming prevents the write");
    await page.evaluate(async () => {
      window.__accessPermissions.preset = "full";
      await window.RSVP_ADMIN_ACCESS.refresh();
    });
    await page.evaluate(() => { cleanup.fail = "The cleanup preview has changed. Refresh the preview and try again."; });
    await apply.click();
    await dialog.locator("[data-inline-confirm]").click();
    await status.getByText(/preview has changed/).waitFor();
    assert.equal(await apply.isDisabled(), true);
    assert.equal(await details.isVisible(), false);
    assert.deepEqual((await calls()).map(call => call.args), [{ p_expected_state: "synthetic-state-1" }]);

    await page.evaluate(() => { cleanup.preview.state = ""; cleanup.fail = null; });
    await refresh.click();
    await status.getByText(/Could not load/).waitFor();
    assert.equal(await apply.isDisabled(), true, "incomplete preview blocks cleanup");
    await page.evaluate(() => { cleanup.hold = true; cleanup.preview.state = "superseded"; });
    await refresh.click();
    await page.waitForFunction(() => typeof cleanup.resume === "function");
    await selectDatabaseTab(page, "backup");
    await page.evaluate(() => { cleanup.hold = false; cleanup.preview.state = "new-review"; });
    await tab.click();
    await details.waitFor();
    await page.evaluate(() => cleanup.resume());
    await apply.click();
    await dialog.getByRole("button", { name: "Remove permanently" }).click();
    await status.getByText(/Cleanup complete/).waitFor();
    assert.deepEqual((await calls()).map(call => call.args.p_expected_state), ["synthetic-state-1", "new-review"]);
    assert.equal(await details.locator('[data-privacy-count="deleted_drafts"]').innerText(), "0");
    assert.equal(await apply.isDisabled(), true, "protected records alone never enable cleanup");

    await refresh.click();
    await status.getByText(/No draft data/).waitFor();
    assert.equal(await apply.isDisabled(), true);

    for (const language of ["de", "fo"]) {
      const translations = require("../locales/" + language + "/interface.json").messages;
      await open(language);
      assert.equal(await tab.innerText(), translations.database_privacy_tab);
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 780 });
        assert.ok(await page.locator(".database-panel").evaluate(node =>
          node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1),
        language + " cleanup must fit at " + width + "px");
      }
      await apply.click();
      assert.equal(await dialog.locator("[data-inline-confirm]").innerText(), translations.database_privacy_action);
      await page.keyboard.press("Escape");
      assert.deepEqual(await calls(), []);
    }
    assert.deepEqual(errors, []);
    console.log("PASS Privacy cleanup preview, abort, stale review, confirmed removal, retained records and EN/DE/FO.");
  } finally {
    await browser.close();
    server.close();
    cleanup();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
