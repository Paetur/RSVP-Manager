// Exercise the published settings UI with a synthetic session and TLS service.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture, selectInterfaceSettingsTab } = require("./helpers/admin-toolbar.cjs");

const { server, mock, extra, cleanup } = createPublicFoodHarness("transport-interface");

const tlsFixture = `
window.__accessPermissions.preset = "custom";
window.__tlsWrites = [];
const tlsState = {
  httpEnabled: true, httpsEnabled: false, httpRedirect: false, httpsReady: true,
  certificate: { hostname: "synthetic.local", mode: "local", active: true },
};
const fixtureFetch = window.fetch;
window.fetch = async (url, options) => {
  if (String(url) === "https://127.0.0.1/tls-api/apply" && options.method === "POST") {
    const body = JSON.parse(options.body);
    window.__tlsWrites.push({ body, authorization: new Headers(options.headers).get("authorization") });
    await new Promise(resolve => { window.__releaseSave = resolve; });
    Object.assign(tlsState, body);
  } else if (String(url) !== "https://127.0.0.1/tls-api/state" || options.method !== "GET") {
    return fixtureFetch(url, options);
  }
  return Response.json({ state: tlsState });
};
`;

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = [];
    const writes = () => page.evaluate(() => window.__tlsWrites);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
    await routeSyntheticSdk(page, mock + "\n" + extra + "\n" + tlsFixture);
    await page.route("**/js/config.js*", route => route.fulfill({
      contentType: "text/javascript",
      body: "window.RSVP_CONFIG.tlsControlAvailable = true;",
    }));
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await page.locator("#inviteOverviewCounts .invite-stat-row").first().waitFor({ state: "attached" });
    await page.locator("#settingsToggle").click();
    await selectInterfaceSettingsTab(page);
    await page.locator("#interfaceTransportTab").click();
    const card = page.locator('[data-transport-security="settings"]');
    const summary = card.locator("[data-tls-summary-connection]");
    const protocols = card.locator("[data-tls-protocols]");
    const https = card.locator("[data-tls-https]");
    const save = card.locator("[data-tls-save]");
    const cancel = card.locator("[data-tls-cancel]");
    await summary.filter({ hasText: /^HTTP$/ }).waitFor();
    assert.equal(await card.locator("[data-local-edit]").count(), 0);
    assert.equal(await https.isVisible(), true);
    assert.equal(await https.isEnabled(), true);
    assert.equal(await save.isDisabled(), true);
    await https.check();
    assert.equal(await save.isEnabled(), true);
    await cancel.click();
    assert.equal(await https.isVisible(), true);
    assert.equal(await https.isChecked(), false);
    assert.equal(await save.isDisabled(), true);
    assert.deepEqual(await writes(), []);

    await https.check();
    await save.press("Enter");
    await page.waitForFunction(() => typeof window.__releaseSave === "function");
    assert.equal(await save.isDisabled(), true);
    assert.equal(await https.isDisabled(), true);
    assert.equal(await cancel.isDisabled(), true);
    await page.evaluate(() => window.__releaseSave());
    await summary.filter({ hasText: /^HTTP and HTTPS\/SSL$/ }).waitFor();
    assert.deepEqual(await writes(), [{
      body: { httpEnabled: true, httpsEnabled: true, httpRedirect: false },
      authorization: "Bearer synthetic-session-token",
    }]);
    assert.equal(await card.locator("[data-tls-status]").innerText(), "Saved");
    assert.ok(await cancel.evaluate(button => document.activeElement === button));
    assert.equal(await https.isVisible(), true);
    assert.equal(await https.isEnabled(), true);
    assert.equal(await save.isDisabled(), true);

    // Losing Settings write access while a change is staged must block submission.
    await https.uncheck();
    assert.equal(await save.isEnabled(), true);
    await page.evaluate(async () => {
      window.__accessPermissions.sections.settings = "view";
      await window.RSVP_ADMIN_ACCESS.refresh();
    });
    await refreshFixture(page);
    await protocols.waitFor({ state: "hidden" });
    assert.equal(await summary.isVisible(), true);
    assert.equal(await summary.innerText(), "HTTP and HTTPS/SSL");
    assert.equal(await https.isChecked(), true, "the unsaved draft is discarded on permission loss");
    assert.equal(await save.isDisabled(), true);
    await protocols.dispatchEvent("submit", { cancelable: true });
    assert.equal(await protocols.getAttribute("aria-busy"), "false");
    assert.equal((await writes()).length, 1);

    assert.deepEqual(errors, []);
    console.log("HTTP/SSL direct editing, Cancel, Save and view-only access passed.");
  } finally {
    await browser?.close();
    server.close();
    cleanup();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
