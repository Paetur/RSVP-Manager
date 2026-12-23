// Actual UI with synthetic APIs only. No live accounts or event data.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { root, out, server, mock, extra, stageExtra } = createFoodHarness(
  "private-guest-event",
);
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 950 },
    });
    const errors = [];
    const photoRequests = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() =>
      localStorage.setItem("rsvp-interface-language", "en"),
    );
    await page.route("**maps.google.com/**", (r) =>
      r.fulfill({ contentType: "text/html", body: "<p>Map fixture</p>" }),
    );
    await page.route("https://synthetic.invalid/functions/v1/photo-sharing", async (route) => {
      const headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "apikey, content-type",
      };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      photoRequests.push(route.request().postDataJSON());
      return route.fulfill({ headers, json: {
        settings: { mode: "supabase", uploadsOpen: true, maxPerHousehold: 3 },
        remaining: 3,
        photos: [],
      } });
    });
    await page.route("**/supabase.min.js", (r) =>
      r.fulfill({
        contentType: "text/javascript",
        body:
          mock +
          "\n" +
          extra +
          "\n" +
          stageExtra +
          "\nwindow.__guestCalls=[];const tracked=client.rpc;client.rpc=async(name,args)=>{window.__guestCalls.push(name);return tracked(name,args);};const invoke=client.functions.invoke;client.functions.invoke=async(name,request)=>request.body.args?.p_code==='AAAAAAAA'?{data:null}:invoke(name,request);" +
          `
          const fixtureFetch = window.fetch;
          window.fetch = (url, options) => String(url) === "https://synthetic.invalid/functions/v1/photo-sharing"
            ? localeFetch(url, options)
            : fixtureFetch(url, options);
          `,
      }),
    );
    const base = "http://127.0.0.1:" + server.address().port;
    const brand = page.locator("#guestBrand");
    await page.goto(base + "/");
    await page.locator("#codeCard:not(.hidden)").waitFor();
    assert.equal(await page.locator("#eventDate").isHidden(), true, "no date before opening an invitation");
    assert.deepEqual(photoRequests, []);
    assert.equal(await brand.getAttribute("href"), "./");
    assert.equal(await page.locator(".guest-mini-map").count(), 0);
    assert.equal(
      await page.evaluate(() =>
        window.__guestCalls.some((n) => n.startsWith("get_public_event")),
      ),
      false,
    );
    await page.goto(base + "/?AAAAAAAA");
    await page.locator("#guestStatus.warning").waitFor();
    assert.equal(await page.locator("#eventDate").isHidden(), true, "an invalid code reveals no dates");
    assert.deepEqual(photoRequests, []);
    assert.equal(await brand.getAttribute("href"), "./");
    assert.equal(await page.locator(".rsvp-session").count(), 0);
    await page.goto(base + "/?ABCDEFGH");
    await page.locator(".guest-mini-map").waitFor();
    const sharing = page.locator("#guestPhotoSharing");
    await sharing.getByRole("heading", { name: "Photo Sharing", exact: true }).waitFor();
    await sharing.locator(".guest-photo-upload").getByRole("button", { name: "Choose photos" }).waitFor();
    assert.equal(await sharing.getByRole("tab").count(), 0, "an upload-only invitation opens the picker directly");
    assert.equal(await sharing.locator(".panel").count(), 1);
    assert.deepEqual(photoRequests, [{ action: "state", code: "ABCDEFGH" }]);
    assert.equal(await brand.getAttribute("href"), null);
    const attending = page.locator("#rsvpRows input[value=attending]").first();
    await attending.check();
    await brand.click();
    assert.equal(await page.locator("#codeCard").isHidden(), true);
    assert.equal(await attending.isChecked(), true);
    assert.equal(
      await page.locator(".guest-mini-map .guest-map-link").innerText(),
      "Map & directions",
    );
    assert.equal(
      await page
        .locator(".guest-map-thumbnail iframe")
        .getAttribute("referrerpolicy"),
      "no-referrer",
    );
    assert.equal(await page.evaluate(() => location.search), "");
    const placement = await page.locator(".rsvp-session").evaluate((n) => {
      const address = n
          .querySelector(".session-venue-lines")
          .getBoundingClientRect(),
        map = n.querySelector(".guest-mini-map").getBoundingClientRect();
      return map.top >= address.bottom - 1 && map.right <= n.getBoundingClientRect().right;
    });
    assert.ok(placement, "the compact directions link sits below the address on a phone");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      true,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS private guest UI: no-code landing, invalid code, verified Photo Sharing, invitation envelope, mini map, no-referrer and phone bounds.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
