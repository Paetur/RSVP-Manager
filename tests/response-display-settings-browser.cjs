const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture } = require("./helpers/admin-toolbar.cjs");

const fixture = `
const settings = fixtures.event_settings[0];
settings.guest_interface_modes = JSON.parse(sessionStorage.getItem('response-display-modes') || '{}');
const originalRpc = client.rpc;
client.rpc = async (name, args) => {
  if (name !== 'admin_save_response_display') return originalRpc(name, args);
  window.__responseDisplaySave = args;
  if (window.__failResponseDisplaySave) {
    window.__failResponseDisplaySave = false;
    return { error: { message: 'Simulated response display save failure' } };
  }
  const modes = settings.guest_interface_modes;
  if ((modes.collapse_completed_responses !== false) !== args.p_expected_collapse_completed_responses)
    return { error: { message: 'Response display changed; reload before saving' } };
  modes.collapse_completed_responses = args.p_collapse_completed_responses;
  sessionStorage.setItem('response-display-modes', JSON.stringify(modes));
  return { data: modes.collapse_completed_responses };
};`;

(async () => {
  const { server, mock, extra, cleanup } = createPublicFoodHarness("response-display-settings");
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = [];
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
    await routeSyntheticSdk(page, [mock, extra, fixture].join("\n"));
    const url = "http://127.0.0.1:" + server.address().port + "/admin/";
    async function openInvitations() {
      const tab = page.locator('[data-settings-tab="interface"]');
      if (!await tab.isVisible()) await page.locator("#settingsToggle").click();
      await tab.click();
    }
    await page.goto(url);
    await openInvitations();
    const card = page.locator('[data-settings-card="guest-response-display"]');
    const edit = card.locator('[data-local-edit="guest-response-display"]');
    const toggle = card.getByRole("checkbox", { name: "Collapse completed responses" });
    const save = card.getByRole("button", { name: "Save", exact: true });
    const cancel = card.getByRole("button", { name: "Cancel", exact: true });
    await card.getByText("Enabled", { exact: true }).waitFor();
    await edit.click();
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await save.isDisabled(), true);
    await toggle.uncheck();
    await refreshFixture(page);
    assert.equal(await toggle.isChecked(), false, "refresh retains the unsaved choice");
    await cancel.click();
    await card.getByText("Enabled", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__responseDisplaySave), undefined);

    await edit.click();
    await toggle.uncheck();
    await page.evaluate(() => { window.__failResponseDisplaySave = true; });
    await save.click();
    await card.locator('.form-feedback[data-state="error"]').waitFor();
    assert.equal(await toggle.isChecked(), false, "a failed save retains the draft");
    await save.click();
    await card.getByText("Disabled", { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__responseDisplaySave), {
      p_collapse_completed_responses: false,
      p_expected_collapse_completed_responses: true,
    });
    await page.reload();
    await openInvitations();
    await card.getByText("Disabled", { exact: true }).waitFor();
    await edit.click();
    assert.equal(await toggle.isChecked(), false);
    await toggle.check();
    await save.click();
    await card.getByText("Enabled", { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__responseDisplaySave), {
      p_collapse_completed_responses: true,
      p_expected_collapse_completed_responses: false,
    });
    assert.deepEqual(errors, []);
    console.log("PASS organizer response display setting, cancel, background refresh, retry and reload.");
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    cleanup();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
