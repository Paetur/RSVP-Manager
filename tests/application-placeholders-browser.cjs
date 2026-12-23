// Application controls and field-scoped placeholders, with synthetic data only.
const assert = require("node:assert/strict"), { chromium, webkit } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { server, mock, extra, cleanup } = createPublicFoodHarness("application-placeholders");
async function checkMobileNavigation(browser, base, language) {
  const page = await browser.newPage({ viewport: { width: 320, height: 844 }, locale: language });
  await page.addInitScript(lang => localStorage.setItem("rsvp-interface-language", lang), language);
  await routeSyntheticSdk(page, [mock, extra, `window.__personalProfile={rsvp_interface_language:'${language}'};`].join("\n"));
  await page.goto(base + "/admin/");
  await page.locator("#inviteOverviewCounts .invite-stat-row").first().waitFor({ state: "attached" });
  const focused = () => page.evaluate(() => document.activeElement.id);
  await page.locator("#mainSectionToggle").focus();
  await page.keyboard.press("Tab");
  assert.equal(await focused(), "contentLanguagesToggle");
  await page.keyboard.press("Enter");
  const tabs = page.locator("#contentTranslationTabs");
  await tabs.locator('[role="tab"][aria-selected="true"]').focus();
  for (const [key, target] of [["ArrowRight", "household"], ["ArrowRight", "venue"], ["Home", "welcome"]]) {
    await page.keyboard.press(key);
    await tabs.locator(`[data-translation-tab="${target}"][aria-selected="true"]:focus`).waitFor({ timeout: 3000 });
  }
  await page.locator("#contentLanguagesToggle").focus();
  await page.keyboard.press("Tab");
  assert.equal(await focused(), "settingsToggle");
  await page.keyboard.press("Enter");
  await page.locator("#publicationBadge").waitFor();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.locator(".publication-card").evaluate(card => {
      const { left, right } = card.getBoundingClientRect();
      return left >= 0 && right <= document.documentElement.clientWidth &&
        [...card.querySelectorAll("#publicationBadge, dt, dd")].every(node => {
          const rect = node.getBoundingClientRect();
          return rect.left >= left && rect.right <= right && node.scrollWidth <= node.clientWidth;
        });
    }), `${language} publication fields fit at ${width}px`);
  }
  await page.locator("#settingsToggle").focus();
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focused(), "contentLanguagesToggle");
  await page.close();
}

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await (process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1160, height: 1000 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => { if (window === window.top) localStorage.setItem("rsvp-interface-language", "en"); });
    const publicationSeed = `
window.__publicationWrites=[];
const publicationFrom=client.from;
client.from=function(name){
  const query=publicationFrom.call(this,name);
  if(name!=='event_settings')return query;
  query.upsert=async()=>({error:{message:'permission denied for schema app_private'}});
  query.update=values=>({eq:(column,id)=>{
    const write=async()=>{
      if(column!=='id'||id!==1)return {error:{message:'Expected an update of event settings ID 1'}};
      if(window.__failEventSave){window.__failEventSave=false;return {error:{message:'Synthetic event save failure'}};}
      if(window.__accessPermissions.sections.languages==='none' && ('default_language' in values || 'fallback_language' in values)){
        return {error:{message:'Language preferences require Languages access'}};
      }
      if('is_published' in values){
        window.__publicationWrites.push(structuredClone(values));
        if(window.__holdPublication){await new Promise(resolve=>window.__releasePublication=resolve);window.__holdPublication=false;}
        if(window.__failPublication){window.__failPublication=false;return {error:{message:'Synthetic publication failure'}};}
      }
      Object.assign(fixtures.event_settings[0],values);
      return {data:{id},error:null};
    };
    return {then:(resolve,reject)=>write().then(resolve,reject),select:()=>({single:write})};
  }});
  return query;
};`;
    await routeSyntheticSdk(page, mock + "\n" + extra + "\n" + publicationSeed);
    const base = "http://127.0.0.1:" + server.address().port;
    for (const lang of ["en", "de", "fo"]) await checkMobileNavigation(browser, base, lang);
    await page.goto(base + "/admin/");
    await page.waitForFunction(() => document.querySelector("#inviteOverviewCounts .invite-stat-row"));
    await page.locator("#settingsToggle").click();
    const application = page.locator('[data-settings-panel="application"]');
    assert.equal(await application.isVisible(), true);
    assert.equal(await application.locator("#publicationBadge").textContent(), "Unpublished");
    assert.deepEqual(await application.locator("#publicationSummary dt").allTextContents(), ["Guest access", "Install type", "Invitation delivery"]);
    assert.deepEqual(await application.locator("#publicationSummary dd").allTextContents(), ["Private preview only", "Unknown", "Available after publication"]);
    assert.equal(await application.locator(".application-guidance").evaluate(node => node.open), false);
    assert.equal(await application.locator(".application-completed-checks").evaluate(node => node.open), false);
    const pending = await application.locator("#launchChecklist li").count(), completed = await application.locator("#completedLaunchChecks li").count();
    assert.equal(pending + completed, 7, "all current launch facts represented once");
    assert.equal(await application.locator("#launchChecklistCount").textContent(), completed + " / 7");
    assert.equal(await application.locator("#launchChecklist .application-status-badge").count(), pending);
    assert.equal(await application.locator("#publishEventButton").isDisabled(), true, "publish starts behind acknowledgement");
    await page.evaluate(() => {
      window.__accessPermissions.preset = "custom";
      window.__accessPermissions.sections.languages = "none";
    });
    await page.locator("#refreshButton").click();
    await page.waitForFunction(() => !document.getElementById("refreshButton").disabled);
    await page.locator("#mainSectionToggle").click();
    await page.locator('[data-tab="events"]').click();
    const websiteUrl = "https://rehearsal.example.invalid/";
    const eventForm = page.locator("#eventSettingsForm");
    const website = eventForm.getByLabel("Website URL", { exact: true });
    const saveEvent = eventForm.getByRole("button", { name: "Save", exact: true });
    await website.fill(websiteUrl);
    await page.evaluate(() => { window.__failEventSave = true; });
    await saveEvent.click();
    await eventForm.locator('.form-feedback[data-state=error]').waitFor();
    assert.equal(await website.inputValue(), websiteUrl, "a failed save retains the URL draft");
    assert.ok(await saveEvent.isEnabled());
    await saveEvent.click();
    await page.waitForFunction(url => fixtures.event_settings[0].website_url === url &&
      document.querySelector('#eventSettingsForm:not([aria-busy=true]) button[type=submit]:disabled'), websiteUrl);
    assert.ok(await website.isVisible());
    assert.equal(await website.inputValue(), websiteUrl);
    assert.equal(await page.evaluate(() => fixtures.event_settings[0].is_published), false);
    assert.equal(await page.evaluate(() => window.__publicationWrites.length), 0);
    await page.locator("#settingsToggle").click();
    assert.equal(await application.locator("#publicationBadge").textContent(), "Unpublished");
    assert.equal(await application.locator("#publishEventButton").isDisabled(), true);
    await page.evaluate(() => {
      window.__accessPermissions.preset = "full";
      window.__accessPermissions.sections.languages = "edit";
    });
    await page.locator("#refreshButton").click();
    await page.waitForFunction(() => !document.getElementById("refreshButton").disabled);
    const publicationAlignment = await application.locator(".publication-actions").evaluate(actions => {
      const bounds = selector => actions.querySelector(selector).getBoundingClientRect();
      const publish = bounds("#publishEventButton"), check = bounds("#publishAck"), wording = bounds(".publish-ack span");
      return { order: check.right <= wording.left && wording.right <= publish.left,
        aligned: Math.abs(check.top + check.bottom - wording.top - wording.bottom) < 2 };
    });
    assert.deepEqual(publicationAlignment, { order: true, aligned: true });
    await application.locator("#publishAck").focus();
    await page.keyboard.press("Space");
    assert.equal(await application.locator("#publishEventButton").isEnabled(), true);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.id), "publishEventButton");
    await application.locator("#publishAck").uncheck();
    assert.equal(await application.locator("#publishEventButton").isDisabled(), true);
    await application.locator("#publishAck").check();
    await application.locator("#publishEventButton").click();
    const decision = application.locator("dialog.inline-confirmation");
    const cancel = decision.getByRole("button", { name: "Cancel", exact: true });
    assert.deepEqual(await decision.evaluate(dialog => {
      const box = dialog.getBoundingClientRect();
      return {
        modal: dialog.matches(":modal"),
        centered: Math.abs(box.x + box.width / 2 - innerWidth / 2) < 2 &&
          Math.abs(box.y + box.height / 2 - innerHeight / 2) < 2,
      };
    }), { modal: true, centered: true });
    assert.equal(await cancel.evaluate(button => button === document.activeElement), true, "initial focus is on Cancel");
    await page.keyboard.press("Escape");
    await decision.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement.id === "publishEventButton");
    assert.equal(await page.evaluate(() => window.__publicationWrites.length), 0, "Escape does not publish");
    await application.locator("#publishEventButton").click();
    const staleDialogKey = await decision.getAttribute("data-popup-key");
    await decision.evaluate(dialog => dialog.remove());
    await page.waitForFunction(key => !window.RSVP_POPUPS.get(key), staleDialogKey);
    assert.equal(await page.evaluate(() => window.__publicationWrites.length), 0, "removing a stale dialog does not publish");
    await application.locator("#publishEventButton").click();
    await application.locator("#publishAck").evaluate(checkbox => {
      checkbox.checked = false;
      checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await application.locator(".inline-confirmation [data-inline-confirm]").click();
    assert.equal(await page.evaluate(() => window.__publicationWrites.length), 0, "withdrawing acknowledgement while confirmation is open prevents publication");
    await application.locator("#publishAck").check();
    await page.evaluate(() => window.__failPublication = true);
    await application.locator("#publishEventButton").click();
    await application.locator(".inline-confirmation [data-inline-confirm]").click();
    await page.waitForFunction(() => window.__publicationWrites.length === 1 && !document.getElementById("publishEventButton").disabled);
    assert.match(await page.locator("#adminMessage").innerText(), /Synthetic publication failure/);
    assert.equal(await application.locator("#publishAck").isChecked(), true, "error retains acknowledgement for deliberate retry");
    await page.evaluate(() => window.__holdPublication = true);
    await application.locator("#publishEventButton").click();
    await application.locator(".inline-confirmation [data-inline-confirm]").click();
    await page.waitForFunction(() => typeof window.__releasePublication === "function");
    assert.equal(await application.locator("#publishEventButton").isDisabled(), true);
    assert.equal(await application.locator("#publishAck").isDisabled(), true, "pending publication cannot be re-enabled by acknowledgement");
    await page.evaluate(() => window.__releasePublication());
    await page.waitForFunction(() => document.getElementById("publicationBadge").textContent === "Published");
    assert.equal(await application.locator("#publishEventButton").isVisible(), false);
    assert.equal(await application.locator("#unpublishEventButton").isEnabled(), true);
    await page.setViewportSize({ width: 390, height: 852 });
    await application.locator("#unpublishEventButton").click();
    assert.deepEqual(await decision.evaluate(dialog => {
      const box = dialog.getBoundingClientRect();
      return { modal: dialog.matches(":modal"), footer: Math.abs(box.bottom - innerHeight) < 2 && Math.abs(box.width - innerWidth) < 2 };
    }), { modal: true, footer: true });
    await cancel.click();
    await decision.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement.id === "unpublishEventButton");
    assert.equal(await page.evaluate(() => window.__publicationWrites.length), 2);
    await application.locator("#unpublishEventButton").click();
    await application.locator(".inline-confirmation [data-inline-confirm]").click();
    await page.waitForFunction(() => document.getElementById("publicationBadge").textContent === "Unpublished");
    assert.equal(await application.locator("#publishAck").isChecked(), false);
    assert.equal(await application.locator("#publishEventButton").isDisabled(), true);
    await page.setViewportSize({ width: 1160, height: 1000 });
    await page.evaluate(() => window.__accessPermissions.sections.settings = "view");
    await page.locator("#refreshButton").click();
    await page.waitForFunction(() => !document.getElementById("refreshButton").disabled);
    assert.equal(await application.locator("#publishAck").isDisabled(), true);
    await application.locator("#publishEventButton").evaluate(node => node.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    assert.equal(await page.evaluate(() => window.__publicationWrites.length), 3, "view-only event handler rejects programmatic write");
    await page.evaluate(() => window.__accessPermissions.sections.settings = "edit");
    await page.locator("#refreshButton").click();
    await page.waitForFunction(() => !document.getElementById("refreshButton").disabled);
    const geometry = await application.evaluate(node => {
      const cards = [...node.querySelectorAll(":scope > section")].map(card => card.getBoundingClientRect());
      return { left: cards[0].left, right: cards[1].left, topDifference: Math.abs(cards[0].top - cards[1].top) };
    });
    assert.ok(geometry.right > geometry.left && geometry.topDifference < 2, "publication/checklist share wide row");
    await page.setViewportSize({ width: 390, height: 900 });
    assert.equal(await application.evaluate(node => {
      const cards = [...node.querySelectorAll(":scope > section")].map(card => card.getBoundingClientRect());
      return Math.abs(cards[0].left - cards[1].left) < 2 && cards[1].top >= cards[0].bottom;
    }), true, "application cards stack on phones");
    assert.equal(await application.locator(".publication-actions").evaluate(actions => {
      const ack = actions.querySelector(".publish-ack").getBoundingClientRect();
      const publish = actions.querySelector("#publishEventButton").getBoundingClientRect();
      return ack.bottom <= publish.top || ack.right <= publish.left;
    }), true, "acknowledgement appears before Publish on phones");
    await page.locator('[data-settings-tab="placeholders"]').click();
    const reference = page.locator("#placeholderReference");
    assert.equal(await reference.locator("select").count(), 0);
    assert.doesNotMatch(await reference.innerText(), /Placeholder context/);
    const info = reference.locator('[aria-controls="placeholderGuidance"]');
    assert.equal(await reference.locator("#placeholderGuidance").isVisible(), false);
    await info.click();
    assert.equal(await reference.locator("#placeholderGuidance").isVisible(), true);
    await info.click();
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      async writeText(value) {
        if (window.__denyCopy) throw new Error("Denied");
        window.__copiedToken = value;
      },
    } }));
    const token = reference.getByText("{event_name}", { exact: true });
    const copy = reference.getByRole("button", { name: "Copy {event_name}", exact: true });
    assert.equal(await token.isVisible(), false);
    await copy.click();
    assert.equal(await page.evaluate(() => window.__copiedToken), "{event_name}");
    assert.equal(await token.isVisible(), false, "copying keeps a collapsed row closed");
    await reference.getByRole("button", { name: "Event name", exact: true }).press("Enter");
    assert.equal(await token.isVisible(), true);
    await reference.getByRole("button", { name: "Event date", exact: true }).click();
    assert.equal(await token.isVisible(), false, "only one disclosure is open");
    await page.setViewportSize({ width: 820, height: 900 });
    assert.equal(await reference.locator("code:visible").count(), 29);
    assert.equal(await reference.locator(".placeholder-disclosure:visible").count(), 0);
    await page.setViewportSize({ width: 390, height: 900 });
    await page.evaluate(() => window.__denyCopy = true);
    await reference.getByRole("button", { name: "Copy {rsvp_deadline:+5}", exact: true }).click();
    assert.ok(await reference.locator("input[readonly]").evaluate(node =>
      node.value === "{rsvp_deadline:+5}" && node.selectionStart === 0 && node.selectionEnd === node.value.length
    ), "blocked clipboard selects the complete token for manual copying");
    await page.evaluate(() => { delete navigator.clipboard; });
    assert.deepEqual(await reference.locator("[data-placeholder-category]").allTextContents(), ["All", "Event", "Household", "Venue", "Session", "Invitation salutation"]);
    await reference.getByRole("searchbox", { name: "Search placeholders" }).fill("deadline");
    assert.equal(await reference.locator(".placeholder-reference-row").count(), 4);
    assert.match(await reference.locator(".placeholder-count").innerText(), /4 \/ 29/);
    await reference.getByRole("searchbox", { name: "Search placeholders" }).fill("");
    await reference.getByRole("tab", { name: "Household", exact: true }).click();
    const household = await reference.locator("code").allTextContents();
    assert.ok(household.includes("{household_name}") && !household.includes("{event_name}"));
    await reference.getByRole("tab", { name: "Household", exact: true }).press("ArrowRight");
    assert.equal(await reference.getByRole("tab", { name: "Venue", exact: true }).getAttribute("aria-selected"), "true");
    await reference.getByRole("searchbox", { name: "Search placeholders" }).fill("map");
    assert.deepEqual(await reference.locator("code").allTextContents(), ["{venue_map_link}"]);
    await page.evaluate(() => {
      const R = window.RSVP, form = R.dom("form"), label = R.dom("label", {}, "Synthetic field"), input = R.dom("textarea");
      form.id = "scopedPlaceholderFixture"; input.id = "scopedPlaceholderInput"; input.value = "Portion: "; input.setAttribute("aria-label", "Synthetic field");
      label.append(input); form.append(label); document.getElementById("placeholderReference").append(form);
      window.RSVP_PLACEHOLDER_HELP.attach(input, { R, T: window.RSVP_I18N.t, tokens: ["{item}"], kind: "shared" });
      input.addEventListener("input", () => window.__placeholderInsertEvents = (window.__placeholderInsertEvents || 0) + 1);
    });
    const fixture = page.locator("#scopedPlaceholderFixture");
    await fixture.locator(".placeholder-help-toggle").click();
    assert.equal(await fixture.locator("select").count(), 0);
    assert.deepEqual(await fixture.locator(".placeholder-help code").allTextContents(), ["{item}"], "field picker never adds unsupported tokens");
    await fixture.getByRole("searchbox", { name: "Search placeholders" }).fill("item");
    await fixture.getByRole("button", { name: "Insert {item}", exact: true }).click();
    assert.equal(await page.locator("#scopedPlaceholderInput").inputValue(), "Portion: {item}");
    assert.equal(await page.evaluate(() => window.__placeholderInsertEvents), 1, "native input lifecycle retained");
    await page.locator("#scopedPlaceholderInput").evaluate(node => node.readOnly = true);
    await fixture.getByRole("button", { name: "Insert {item}", exact: true }).click();
    assert.equal(await page.locator("#scopedPlaceholderInput").inputValue(), "Portion: {item}");
    await fixture.getByRole("button", { name: "Close", exact: true }).click();
    assert.equal(await fixture.locator(".placeholder-help").isVisible(), false);
    assert.equal(await page.evaluate(() => fixtures.event_settings[0].is_published), false, "no populated publication operation exercised");
    assert.deepEqual(errors, []);
    console.log("PASS Application: real checklist counts, pending/completed grouping, acknowledgement guard and responsive cards; placeholder category/search/keyboard and exact field-supported insertion.");
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); cleanup(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
