// Real controls with a synthetic account service. No production Auth/data writes.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture, selectInterfaceSettingsTab } = require("./helpers/admin-toolbar.cjs");
const { server, mock, extra, cleanup } = createPublicFoodHarness("admin-personal-preferences");
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  const profiles = {
    a: {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      email: "a@example.invalid",
      user_metadata: {
        unrelated: "preserved",
        rsvp_interface_language: "en",
        rsvp_interface_appearance: "dark",
        rsvp_interface_date_format: "locale",
        rsvp_interface_time_format: "24",
      },
    },
    b: {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      email: "b@example.invalid",
      user_metadata: {},
    },
  };
  let fail = false,
    writes = [],
    delay;
  const defaultCards = ["households", "invites", "rsvp", "food", "services", "language"];
  const savedCards = ["invites", "households", "services", "food", "rsvp"];
  const cardOrder = (page) => page.locator("#statsGrid [data-overview-card]")
    .evaluateAll((cards) => cards.map((card) => card.dataset.overviewCard));
  const settingsOrder = (page) => page.locator("#overviewCardOrder [data-overview-setting]")
    .evaluateAll((rows) => rows.map((row) => row.dataset.overviewSetting));
  async function openOverview(page) {
    await page.locator("#mainSectionToggle").click();
    await page.locator('[data-tab="invites"]').click();
  }
  async function openInterfaceSettings(page, name) {
    if (await page.locator("#settingsToggle").getAttribute("aria-pressed") !== "true")
      await page.locator("#settingsToggle").click();
    await selectInterfaceSettingsTab(page, name);
  }
  async function selectInterfaceEditorTab(page, tab) {
    const button = page.locator(tab === "date" ? "#interfaceDateTimeTab" : "#interfaceAppearanceTab");
    if (await button.getAttribute("aria-selected") !== "true") await button.click();
  }
  async function editOverview(page) {
    await openInterfaceSettings(page, "overview");
    return page.locator("#overviewAppearanceForm");
  }
  const selectedPhotoColumns = (page) => page.locator("#photoColumnChoices input:checked")
    .evaluateAll(inputs => inputs.map(input => input.value));
  async function device(account, storage, hasTouch = false, locale) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch, locale,
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(
      ({ account, storage }) => {
        if (window !== window.top) return;
        window.__testAccount = account;
        if (storage)
          for (const [key, value] of Object.entries(storage))
            localStorage.setItem(key, value);
      },
      { account, storage },
    );
    await page.exposeFunction("profileRequest", async (patch) => {
      if (patch) {
        writes.push(patch);
        if (delay) await delay;
        if (fail) {
          fail = false;
          return { error: { message: "Synthetic offline" } };
        }
        Object.assign(profiles[account].user_metadata, patch);
      }
      return { data: { user: profiles[account] } };
    });
    await routeSyntheticSdk(page, mock + "\n" + extra +
      `\nfixtures.guests.push({id:"99999999-9999-4999-8999-999999999990",household_id:h3,first_name:"Second",language:"de"});
client.auth.getUser=()=>window.profileRequest();client.auth.updateUser=values=>window.profileRequest(values.data);`);
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await page.waitForFunction(
      () => document.querySelector("#inviteOverviewCounts .invite-stat-row"),
    );
    await openInterfaceSettings(page);
    return { context, page, errors };
  }
  try {
    // The same account can move between regions without saving a new date
    // order or clock convention. Test the real fields as well as the sample.
    for (const locale of ["en-US", "da-DK", "fo-FO", "sv-SE"]) {
      const { context, page, errors } = await device("b", {}, false, locale);
      await selectInterfaceEditorTab(page, "date");
      const expected = await page.evaluate(() => {
        const date = new Intl.DateTimeFormat(undefined, {
          year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC",
        });
        const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short", timeZone: "UTC" });
        return {
          day: date.format(new Date("2026-11-24")), leap: date.format(new Date("2028-02-29")),
          time: clock.format(new Date("2026-11-24T18:30:00Z")),
        };
      });
      const example = page.locator("#interfaceLiveExample");
      assert.equal(await example.textContent(), expected.day + " · " + expected.time, locale);
      for (const [key, value] of [["date", expected.day], ["time", expected.time]]) {
        const choice = page.locator('[data-preference-choices="' + key + '"] [aria-pressed=true]');
        assert.ok((await choice.textContent()).includes(value), locale + " detected example");
      }
      await page.locator("#mainSectionToggle").click();
      await page.locator('[data-tab="events"]').click();
      const deadline = page.locator(".admin-fixed-clock:has(#settingDeadline)");
      const day = deadline.locator("[data-date-entry]"), clock = deadline.locator("[data-clock-part=time]");
      await day.fill(expected.leap);
      await clock.fill(expected.time);
      await clock.press("Tab");
      assert.equal(await page.locator("#settingDeadline").inputValue(), "2028-02-29T18:30", locale);
      await deadline.locator("[data-clock-part=calendar]").fill("2026-11-24");
      assert.equal(await day.inputValue(), expected.day);
      assert.equal(await clock.inputValue(), expected.time);
      assert.equal(await page.locator("#settingDeadline").inputValue(), "2026-11-24T18:30", locale);
      assert.deepEqual(errors, []);
      await context.close();
    }
    assert.equal(writes.length, 0);
    console.log("PASS system defaults: US, Danish, Faroese and Swedish date order, regional clock, typed values and calendar selection.");
    const a = await device("a", {
      "event-appearance": "light",
      "rsvp-time-format": "12",
      "rsvp-interface-language": "fo",
    });
    const page = a.page,
      save = page.locator("#savePersonalPreferences"),
      cancel = page.locator("#cancelPersonalPreferences"),
      form = page.locator("#personalPreferencesForm"),
      sample = page.locator("#interfaceDateExample [data-date-entry]"),
      example = page.locator("#interfaceLiveExample");
    assert.equal(await page.locator("#themePreference").inputValue(), "dark");
    assert.equal(await page.locator("#timeFormat").inputValue(), "24");
    assert.equal(await page.locator("#dateFormat").inputValue(), "locale");
    assert.equal(await page.locator("#interfaceLanguage").inputValue(), "en");
    assert(await form.isVisible(), "Interface opens directly to its preferences");
    assert.equal(await page.locator('[data-settings-card="personal-preferences"] [data-local-edit]').count(), 0);
    assert.deepEqual(
      await page.locator("#interfaceEditTabs [role=tab]").allTextContents(),
      ["Appearance", "Date and time"],
    );
    assert(await page.locator("#personalPreferencesForm").evaluate(
      (form) => form.scrollWidth <= form.clientWidth + 1,
    ), "the Interface editor fits a phone");
    const interfaceTabs = page.locator("#settingsInterfaceTabs");
    assert.deepEqual(await interfaceTabs.getByRole("tab").allTextContents(),
      ["General", "Invites appearance", "Photo appearance", "Overview appearance", "Event messages"]);
    assert(await interfaceTabs.evaluate(nav => nav.scrollWidth > nav.clientWidth &&
      [...nav.children].every(tab => tab.offsetTop === nav.firstElementChild.offsetTop && tab.offsetHeight >= 44)),
    "the Interface tabs fit a single horizontally scrolling row on phones");
    const tabRevealed = tab => tab.evaluate(button => {
      const row = button.parentElement.getBoundingClientRect();
      const bounds = button.getBoundingClientRect();
      return bounds.left >= row.left - 1 && bounds.right <= row.right + 1;
    });
    const interfacePanel = page.locator("#settingsInterfaceGeneral");
    for (const card of ["personal-preferences", "transport-security", "experimental-shortcuts"])
      assert.equal(await interfacePanel.locator('[data-settings-card="' + card + '"]').isVisible(), true);
    assert.equal(await page.locator("#settingsInvitesAppearance").isVisible(), false);
    assert.equal(await page.locator("#settingsOverviewAppearance").isVisible(), false);
    assert.equal(await page.locator("#settingsEventMessages").isVisible(), false);
    const interfaceTab = interfaceTabs.getByRole("tab", { name: "General", exact: true });
    const invitesAppearanceTab = interfaceTabs.getByRole("tab", { name: "Invites appearance", exact: true });
    const eventMessagesTab = interfaceTabs.getByRole("tab", { name: "Event messages", exact: true });
    await interfaceTab.press("ArrowRight");
    await invitesAppearanceTab.and(page.locator('[aria-selected="true"]:focus')).waitFor();
    await invitesAppearanceTab.press("End");
    await eventMessagesTab.and(page.locator('[aria-selected="true"]:focus')).waitFor();
    assert(await tabRevealed(eventMessagesTab), "End reveals the selected tab");
    assert.equal(await page.locator("#settingsEventMessages #notificationSettingsHost").isVisible(), true);
    await eventMessagesTab.press("Home");
    await interfaceTab.and(page.locator('[aria-selected="true"]:focus')).waitFor();
    assert(await tabRevealed(interfaceTab), "Home reveals the first tab");
    await selectInterfaceEditorTab(page, "date");
    assert.equal(await sample.inputValue(), "24 November 2026");
    await page.locator("#interfaceDateExample [data-clock-part=calendar]").fill("2026-12-08");
    assert.equal(await sample.inputValue(), "8 December 2026");
    assert.match(await example.innerText(), /8 Dec 2026 · 18:30/);
    assert(await save.isDisabled());
    for (const id of ["interfaceLanguage", "themePreference", "timeFormat", "dateFormat", "buttonHover"])
      assert.equal(await page.locator("#" + id).isVisible(), false, "duplicate select hidden: " + id);
    assert.deepEqual(
      await page.evaluate(() => {
        localStorage.setItem("rsvp-time-format", "12");
        return window.RSVP.timeOptions();
      }),
      { hourCycle: "h23" },
    );
    await page.evaluate(async () => {
      window.__accessPermissions.sections.settings = "view";
      await window.RSVP_ADMIN_ACCESS.refresh();
    });
    // Edits stay in one Interface draft across the two sub-tabs.
    await selectInterfaceEditorTab(page, "appearance");
    await page.locator('[data-preference-choices="appearance"] [data-preference-choice="light"]').click();
    await selectInterfaceEditorTab(page, "date");
    await page.locator('[data-preference-choices="time"] [data-preference-choice="12"]').click();
    await page.locator('[data-preference-choices="date"] [data-preference-choice="dots"]').click();
    assert.equal(await sample.inputValue(), "08.12.2026", "the editable date follows the selected format");
    await selectInterfaceEditorTab(page, "appearance");
    await page.locator('[data-preference-choices="language"] [data-preference-choice="de"]').click();
    await selectInterfaceEditorTab(page, "date");
    assert.match(await example.innerText(), /08\.12\.2026 · 0?6:30\s*p\.?m\.?/i);
    assert(await save.isEnabled());
    assert.equal(writes.length, 0);
    assert.equal(
      await page.evaluate(() => document.documentElement.lang),
      "en",
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.theme),
      "dark",
    );
    assert.deepEqual(await page.evaluate(() => window.RSVP.timeOptions()), {
      hourCycle: "h23",
    });
    await cancel.click();
    assert(await form.isVisible());
    assert.match(await example.innerText(), /24 Nov 2026 · 18:30/);
    assert.equal(await page.locator("#themePreference").inputValue(), "dark");
    assert.equal(await page.locator("#timeFormat").inputValue(), "24");
    assert.equal(await page.locator("#dateFormat").inputValue(), "locale");
    assert.equal(await page.locator("#interfaceLanguage").inputValue(), "en");
    assert.equal(await page.locator('#inviteGroupBy input[data-invite-grouping="relational"]').isChecked(), true);
    assert(await save.isDisabled());
    assert.equal(writes.length, 0);
    assert.equal(await page.locator("#buttonHover").inputValue(), "toolbar");
    // One explicit Save batches only the changed fields and blocks duplicate work.
    await selectInterfaceEditorTab(page, "appearance");
    await page.locator('[data-preference-choices="appearance"] [data-preference-choice="light"]').click();
    await page.locator('[data-preference-choices="hover"] [data-preference-choice="create"]').click();
    await selectInterfaceEditorTab(page, "date");
    await page.locator('[data-preference-choices="time"] [data-preference-choice="12"]').click();
    await page.locator('[data-preference-choices="date"] [data-preference-choice="iso"]').click();
    let release;
    delay = new Promise((r) => (release = r));
    await save.click();
    await page
      .locator("#personalPreferencesStatus[data-state=saving]")
      .waitFor();
    assert(await cancel.isDisabled());
    assert(await page.locator("#logout").isDisabled());
    assert(await save.isDisabled());
    release();
    delay = null;
    await page
      .locator("#personalPreferencesStatus[data-state=saved]")
      .waitFor({ state: "attached" });
    assert.deepEqual(writes[0], {
      rsvp_interface_appearance: "light",
      rsvp_interface_time_format: "12",
      rsvp_interface_date_format: "iso",
      rsvp_interface_button_hover: "create",
    });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.buttonHover), "create");
    assert.equal(profiles.a.user_metadata.unrelated, "preserved");
    assert.equal(profiles.a.user_metadata.rsvp_interface_language, "en");
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.theme),
      "light",
    );
    assert(await save.isDisabled());
    assert.equal(await cancel.evaluate(node => document.activeElement === node), true);
    // A failed save retains the draft and the applied value; retry persists it.
    fail = true;
    await selectInterfaceEditorTab(page, "date");
    await page.locator('[data-preference-choices="time"] [data-preference-choice="24"]').click();
    await save.click();
    await page
      .locator("#personalPreferencesStatus[data-state=error]")
      .waitFor();
    assert.equal(await page.locator("#timeFormat").inputValue(), "24");
    assert.deepEqual(await page.evaluate(() => window.RSVP.timeOptions()), {
      hour12: true,
    });
    assert.equal(profiles.a.user_metadata.rsvp_interface_time_format, "12");
    assert(await save.isEnabled());
    await save.click();
    await page
      .locator("#personalPreferencesStatus[data-state=saved]")
      .waitFor({ state: "attached" });
    assert.match(await example.innerText(), /2026-11-24 · 18:30/);
    await selectInterfaceSettingsTab(page, "invites");
    assert.equal(await page.locator("#settingsInvitesAppearance").isVisible(), true);
    assert.equal(await interfacePanel.isVisible(), false);
    assert.equal(await page.locator('#invitesAppearanceForm').isVisible(), true);
    const initialInvitesProfiles = await page.evaluate(() => Object.fromEntries(["phone", "tablet", "desktop"]
      .map(screen => [screen, window.RSVP_ADMIN_PREFERENCES.getInvitesProfile(screen)])));
    const wideFields = ["serviceInfo", "delivery", "reply", "food"];
    const wideColumns = ["serviceInfo", "delivery", "reply"];
    assert.deepEqual(initialInvitesProfiles, {
      phone: { rows: 1, shownFields: ["delivery", "reply"], twoRowColumns: ["delivery", "reply"],
        showActions: false, expandedFields: ["householdInfo", "recipient", "reply", "food"] },
      tablet: { rows: 2, shownFields: wideFields, twoRowColumns: wideColumns,
        showActions: false, showInlineActions: true, expandedFields: [] },
      desktop: { rows: 2, shownFields: wideFields, twoRowColumns: wideColumns,
        showActions: true, expandedFields: [] },
    }, "accounts without a saved Invites layout get the fresh screen profiles");
    assert.equal(await page.locator('#inviteRowsPreference input[value="1"]').isChecked(), true);
    assert.equal(await page.locator('#inviteDefaultFields [data-invite-default-field="reply"]').isChecked(), true);
    assert.equal(await page.locator("#inviteShowText").isChecked(), true);
    await page.locator('#inviteGroupBy input[data-invite-grouping="none"]').check();
    await page.locator("#saveInvitesAppearance").click();
    await page.locator("#invitesAppearanceStatus[data-state=saved]").waitFor({ state: "attached" });
    assert.deepEqual(writes.at(-1), {
      rsvp_invites_grouped: false,
      rsvp_invites_defaults: { grouped: true, showText: true, invitesProfiles: initialInvitesProfiles },
    });
    assert.equal(profiles.a.user_metadata.rsvp_invites_grouped, false);

    const photoAppearanceTab = interfaceTabs.getByRole("tab", { name: "Photo appearance", exact: true });
    await invitesAppearanceTab.press("ArrowRight");
    await photoAppearanceTab.and(page.locator('[aria-selected="true"]:focus')).waitFor();
    const phoneColumns = ["thumb", "household", "comments", "status", "action"];
    const tabletColumns = ["thumb", "household", "comments", "dateTaken", "storage", "status", "action"];
    const desktopColumns = ["thumb", "household", "comments", "dateTaken", "resolution", "storage", "status", "action"];
    const photoSave = page.locator("#savePhotoAppearance");
    assert(await photoSave.isDisabled());
    assert.deepEqual(await selectedPhotoColumns(page), phoneColumns);
    await page.locator('#photoColumnChoices input[value="dateTaken"]').check();
    await page.locator("#photoScreenTablet").click();
    assert.deepEqual(await selectedPhotoColumns(page), tabletColumns);
    await page.locator('#photoColumnChoices input[value="storage"]').uncheck();
    await page.locator("#photoScreenDesktop").click();
    assert.deepEqual(await selectedPhotoColumns(page), desktopColumns);
    await page.locator("#photoScreenPhone").click();
    const savedPhotoProfiles = {
      phone: ["thumb", "household", "comments", "dateTaken", "status", "action"],
      tablet: tabletColumns.filter(key => key !== "storage"),
      desktop: desktopColumns,
    };
    assert.deepEqual(await selectedPhotoColumns(page), savedPhotoProfiles.phone, "profile drafts survive switching tabs");
    await photoSave.click();
    await page.locator("#photoAppearanceStatus[data-state=saved]").waitFor({ state: "attached" });
    assert.deepEqual(writes.at(-1), { rsvp_photo_profiles: savedPhotoProfiles });
    await page.locator("#resetPhotoAppearance").click();
    assert.deepEqual(await selectedPhotoColumns(page), phoneColumns);
    await page.locator("#cancelPhotoAppearance").click();
    assert.deepEqual(await selectedPhotoColumns(page), savedPhotoProfiles.phone);
    assert(await photoSave.isDisabled());

    // The real Overview and its editor share one saved order per account.
    await openOverview(page);
    assert.deepEqual(await cardOrder(page), defaultCards);
    const inviteRows = page.locator("#inviteRows .invite-household");
    const allCount = await inviteRows.count();
    await page.locator("#inviteOverviewToggle").click();
    await page.locator('#inviteLanguageFilter [data-value="de"]').click();
    const filteredCount = await inviteRows.count();
    assert.ok(filteredCount > 0 && filteredCount < allCount, "the Language card actively narrows the list");
    await page.setViewportSize({ width: 1160, height: 1100 });
    await openInterfaceSettings(page, "overview");
    assert.equal(await page.locator("#settingsOverviewAppearance").isVisible(), true);
    assert.equal(await page.locator("#settingsInvitesAppearance").isVisible(), false);
    assert.equal(await interfacePanel.isVisible(), false);
    const editor = page.locator("#overviewAppearanceForm");
    assert.equal(await editor.isVisible(), true, "Overview appearance is directly editable");
    assert.equal(await page.locator('[data-settings-card="overview-appearance"] [data-local-edit]').count(), 0);
    assert.equal(await editor.locator('#overviewCardOrder > [data-overview-setting]').count(), defaultCards.length,
      "the editor presents one ordered card list");
    assert.deepEqual(await settingsOrder(page), defaultCards);
    assert.equal(await editor.locator('[data-overview-setting] input:checked').count(), defaultCards.length);
    const row = (id) => editor.locator('[data-overview-setting="' + id + '"]');
    const grip = (id) => row(id).locator("[data-overview-grip]");
    assert.equal(await editor.locator("[data-overview-move]").count(), 0);
    assert.doesNotMatch(await editor.innerText(), /\bShown\b/);
    const householdsGrip = grip("households");
    await householdsGrip.press("ArrowUp");
    assert.deepEqual(await settingsOrder(page), defaultCards, "a grip at the top cannot move upward");
    await householdsGrip.press("ArrowDown");
    assert.equal(await householdsGrip.evaluate((button) => button === document.activeElement), true);
    assert.deepEqual(await settingsOrder(page), ["invites", "households", "rsvp", "food", "services", "language"]);
    const serviceGrip = grip("services");
    const gripPosition = await serviceGrip.boundingBox();
    const serviceLabel = await row("services").locator(".overview-card-label").boundingBox();
    assert.ok(gripPosition.x + gripPosition.width < serviceLabel.x, "the drag grip is left of the card name");
    async function dragServicesTo(id) {
      await serviceGrip.scrollIntoViewIfNeeded();
      const grip = await serviceGrip.boundingBox();
      const target = await row(id).boundingBox();
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + 20, target.y + 6, { steps: 12 });
      await page.mouse.move(target.x + 21, target.y + 6);
      await page.mouse.up();
    }
    await dragServicesTo("rsvp");
    assert.deepEqual(await settingsOrder(page), ["invites", "households", "services", "rsvp", "food", "language"]);
    const rsvpGrip = grip("rsvp");
    await rsvpGrip.press("ArrowDown");
    assert.equal(await rsvpGrip.evaluate(button => button === document.activeElement), true);
    const visibleLanguage = row("language").locator('input[type="checkbox"]');
    await visibleLanguage.uncheck();
    const layout = [...savedCards, "language"].map((id) => ({ id, shown: id !== "language" }));
    assert.deepEqual(await settingsOrder(page), layout.map(({ id }) => id));
    assert.deepEqual(await cardOrder(page), defaultCards, "edits stay in the independent draft");

    const overviewSave = editor.locator("#saveOverviewAppearance");
    fail = true;
    await overviewSave.click();
    await page.locator("#overviewAppearanceStatus[data-state=error]").waitFor();
    assert.equal(await visibleLanguage.isChecked(), false, "a failed save retains the visibility draft");
    assert.deepEqual(await settingsOrder(page), layout.map(({ id }) => id), "a failed save retains the card order draft");
    assert.deepEqual(await cardOrder(page), defaultCards, "a failed save keeps the applied layout");
    await overviewSave.click();
    await page.locator("#overviewAppearanceStatus[data-state=saved]").waitFor({ state: "attached" });
    assert.deepEqual(writes.at(-1), {
      rsvp_overview_layout: layout,
    });
    assert.equal(await editor.isVisible(), true, "Save keeps Overview appearance editable");
    assert.equal(await visibleLanguage.isChecked(), false, "the saved visibility is reflected in the editor");
    await openOverview(page);
    assert.deepEqual(await cardOrder(page), savedCards);
    assert.equal(await inviteRows.count(), filteredCount, "hiding an Overview card preserves its active toolbar filter");
    await page.locator('#inviteMoreFilters').click();
    assert.equal(await page.locator('[data-invite-facet="language"]').inputValue(), "de");
    await page.locator('#inviteFiltersPanel [data-invite-done]').click();
    await page.locator('[data-invite-remove="Language:de"]').click();
    assert.equal(await inviteRows.count(), allCount, "the Language filter can still be cleared while its card is hidden");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.deepEqual(await cardOrder(page), savedCards, "phone and desktop use the same saved order");

    await editOverview(page);
    assert.ok(await editor.evaluate((form) => form.scrollWidth <= form.clientWidth + 1), "the Overview editor fits a phone");
    await editor.locator("#resetOverviewAppearance").click();
    assert.deepEqual(await settingsOrder(page), defaultCards);
    assert.equal(await visibleLanguage.isChecked(), true);
    await editor.locator("#cancelOverviewAppearance").click();
    await openOverview(page);
    assert.deepEqual(await cardOrder(page), savedCards, "Cancel preserves the saved layout after staging a reset");

    const second = await device("a");
    assert.deepEqual(await cardOrder(second.page), savedCards, "the Overview layout follows the signed-in account");
    assert.equal(await second.page.locator('#inviteGroupBy input[data-invite-grouping="none"]').isChecked(), true, "grouping follows the account to another device");
    await second.page.locator("#settingsTabPhotoAppearance").click();
    assert.deepEqual(await selectedPhotoColumns(second.page), savedPhotoProfiles.phone, "photo defaults follow the account");
    assert.equal(
      await second.page.locator("#themePreference").inputValue(),
      "light",
    );
    assert.equal(await second.page.locator("#timeFormat").inputValue(), "24");
    assert.equal(await second.page.locator("#dateFormat").inputValue(), "iso", "date format follows the signed-in account");
    await second.page.locator("#mainSectionToggle").click();
    await second.page.locator('[data-tab="events"]').click();
    await second.page.locator("#eventSettingsForm").waitFor();
    const eventDate = second.page.locator("#settingDate + .admin-date-field [data-date-entry]");
    const calendar = second.page.locator("#settingDate + .admin-date-field [data-clock-part=calendar]");
    await calendar.fill("2027-02-20");
    assert.equal(await eventDate.inputValue(), "2027-02-20");
    assert.ok(await eventDate.isVisible());
    assert.equal(await second.page.locator(".admin-picker-preview").count(), 0);
    await eventDate.fill("2027-02-29");
    assert.equal(await eventDate.evaluate(node => node.checkValidity()), false);
    await eventDate.fill("2028-02-29");
    assert.equal(await calendar.inputValue(), "2028-02-29");
    assert.equal(await second.page.locator("#settingDate").inputValue(), "2028-02-29");
    await eventDate.fill("");
    assert.equal(await calendar.inputValue(), "");
    assert.equal(await second.page.locator("#settingDate").inputValue(), "");
    const eventForm = second.page.locator("#eventSettingsForm");
    await eventForm.locator("[data-discard]").click();
    const deadline = second.page.locator("#settingDeadline + .admin-date-field [data-date-entry]");
    await deadline.fill("2028-02-29");
    assert.equal(await eventForm.evaluate(form => form.hasCleanSaveChanges()), true);
    assert.ok(await eventForm.locator("button[type=submit]").isDisabled());
    await eventForm.locator(".admin-fixed-clock:has(#settingDeadline) [data-clock-part=time]").fill("14:05");
    assert.equal(await second.page.locator("#settingDeadline").inputValue(), "2028-02-29T14:05");
    assert.ok(await eventForm.locator("button[type=submit]").isEnabled());
    await eventForm.locator("[data-discard]").click();
    assert.equal(await eventForm.evaluate(form => form.hasCleanSaveChanges()), false);
    profiles.b.user_metadata.rsvp_overview_layout = [
      { id: "language", shown: true }, { id: "guests", shown: false },
      { id: "food", shown: true }, { id: "households", shown: true },
      { id: "services", shown: true, tab: "information" }, { id: "rsvp", shown: false },
      { id: "invites", shown: true },
    ];
    profiles.b.user_metadata.rsvp_overview_tab_names = { information: "Community", invitation: "Delivery" };
    profiles.b.user_metadata.rsvp_photo_profiles = { tablet: ["household", "guest", "size", "status"] };
    const b = await device("b", {
      "event-appearance": "dark",
      "rsvp-time-format": "12",
      "rsvp-interface-language": "de",
    }, true);
    await b.page.locator("#settingsTabPhotoAppearance").click();
    assert.deepEqual(await selectedPhotoColumns(b.page), phoneColumns, "another account keeps its own photo defaults");
    await b.page.locator("#photoScreenTablet").click();
    assert.deepEqual(await selectedPhotoColumns(b.page), ["household", "comments", "resolution", "status"],
      "legacy Guest and Size selections map to the combined columns without resetting other choices");
    assert(await b.page.locator("#savePhotoAppearance").isDisabled());
    assert.deepEqual(await cardOrder(b.page), ["food", "households", "services", "language", "invites"],
      "legacy preferences keep the prior visual order and saved Households choice");
    await b.page.evaluate(() => { window.__accessPermissions.sections.food = "none"; });
    await refreshFixture(b.page);
    await b.page.locator('#statsGrid [data-overview-card="food"]').waitFor({ state: "detached" });
    const touchEditor = await editOverview(b.page);
    assert.deepEqual(await settingsOrder(b.page), ["households", "services", "rsvp", "language", "invites"], "the editor cannot show a card the administrator cannot access");
    const touchRow = touchEditor.locator('[data-overview-setting="households"]');
    for (const selector of [".overview-card-visibility", "[data-overview-grip]"]) {
      const target = await touchRow.locator(selector).boundingBox();
      assert.ok(target?.width >= 44 && target?.height >= 44, "expected a 44px touch target for " + selector + ", measured " + target?.width + "×" + target?.height);
    }
    const touchRsvp = touchEditor.locator('[data-overview-setting="rsvp"]');
    await touchRsvp.locator("[data-overview-grip]").tap();
    const moveDialog = b.page.getByRole("dialog");
    await moveDialog.getByRole("button", { name: /^Move down/ }).tap();
    await moveDialog.waitFor({ state: "hidden" });
    assert.deepEqual(await settingsOrder(b.page), ["households", "services", "language", "rsvp", "invites"],
      "the grip's touch actions move a card to the next position");
    await b.page.evaluate(() => { window.__accessPermissions.sections.households = "none"; });
    await refreshFixture(b.page);
    await b.page.locator("#statsGrid .overview-people-breakdown").waitFor({ state: "detached" });
    assert.equal(await b.page.locator("#inviteGroupTrees").count(), 1, "Invite-only access keeps the group filters without exposing guest totals");
    assert.equal(
      await b.page.locator("#themePreference").inputValue(),
      "system",
    );
    assert.equal(await b.page.locator("#timeFormat").inputValue(), "locale");
    assert.equal(await b.page.locator("#dateFormat").inputValue(), "system");
    assert.equal(await b.page.locator('#inviteGroupBy input[data-invite-grouping="relational"]').isChecked(), true, "another account keeps the default grouping");
    assert.equal(await b.page.locator("#interfaceLanguage").inputValue(), "en");
    profiles.b.user_metadata.rsvp_interface_language = "fo";
    await b.page.evaluate(
      (user) => window.RSVP_ADMIN_PREFERENCES.load(user),
      profiles.b,
    );
    assert.match(
      await b.page
        .locator("#personalPreferencesForm button[type=submit]")
        .innerText(),
      /Goym/,
    );
    const count = writes.length;
    await b.page.evaluate(() => window.RSVP_ADMIN_PREFERENCES.clear());
    assert.equal(
      await b.page.evaluate(() =>
        window.RSVP_ADMIN_PREFERENCES.stage("time", "24"),
      ),
      false,
    );
    assert.equal(writes.length, count);
    const restored = await editOverview(page);
    await restored.locator("#resetOverviewAppearance").click();
    await restored.locator("#saveOverviewAppearance").click();
    await page.locator("#overviewAppearanceStatus[data-state=saved]").waitFor({ state: "attached" });
    await openOverview(page);
    assert.deepEqual(await cardOrder(page), defaultCards);
    assert.equal(await page.locator("#inviteLanguageFilter [aria-pressed=true]").count(), 0);
    await openInterfaceSettings(page);
    // The header shortcut is desktop-only; it preserves other Interface drafts.
    await page.setViewportSize({ width: 1160, height: 900 });
    await selectInterfaceEditorTab(page, "date");
    await page.locator('[data-preference-choices="time"] [data-preference-choice="12"]').click();
    await page.locator("#themeToggle").click();
    await page
      .locator("#personalPreferencesStatus[data-state=saved]")
      .waitFor({ state: "attached" });
    assert.equal(profiles.a.user_metadata.rsvp_interface_appearance, "dark");
    assert.equal(profiles.a.user_metadata.rsvp_interface_time_format, "24");
    assert.equal(await page.locator("#timeFormat").inputValue(), "12");
    assert(await save.isEnabled());
    await cancel.click();
    await selectInterfaceEditorTab(page, "appearance");
    // Language reload checks unrelated dirty forms before committing any fields.
    await page.evaluate(() => {
      const f = document.createElement("form");
      f.id = "other-dirty-test";
      const i = document.createElement("input");
      f.append(i);
      document.body.append(f);
      i.value = "Unsaved work";
      i.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.locator('[data-preference-choices="language"] [data-preference-choice="de"]').click();
    const writesBefore = writes.length;
    await save.click();
    await page.locator(".inline-confirmation").getByRole("button", { name: "Stay here", exact: true }).click();
    assert.equal(writes.length, writesBefore);
    assert.equal(await page.locator("#interfaceLanguage").inputValue(), "de");
    assert.equal(
      await page.evaluate(() => document.documentElement.lang),
      "en",
    );
    await page.evaluate(() =>
      document.getElementById("other-dirty-test").remove(),
    );
    fail = true;
    await save.click();
    await page
      .locator("#personalPreferencesStatus[data-state=error]")
      .waitFor();
    assert.equal(await page.locator("#interfaceLanguage").inputValue(), "de");
    assert.equal(
      await page.evaluate(() => document.documentElement.lang),
      "en",
    );
    let complete;
    delay = new Promise((r) => (complete = r));
    await save.click();
    await page
      .locator("#personalPreferencesStatus[data-state=saving]")
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.lang),
      "en",
    );
    complete();
    delay = null;
    await page.waitForFunction(
      () =>
        document.documentElement.lang === "de" &&
        document.querySelector("#inviteOverviewCounts .invite-stat-row"),
    );
    assert.equal(profiles.a.user_metadata.rsvp_interface_language, "de");
    await openInterfaceSettings(page);
    assert.equal(
      await page.locator("#savePersonalPreferences").innerText(),
      "Speichern",
    );
    assert.equal(
      await page.locator("#cancelPersonalPreferences").innerText(),
      "Abbrechen",
    );
    await selectInterfaceEditorTab(page, "date");
    await page.locator('[data-preference-choices=date] [data-preference-choice=system]').click();
    await page.locator('[data-preference-choices=time] [data-preference-choice=locale]').click();
    await save.click();
    await page.locator("#personalPreferencesStatus[data-state=saved]").waitFor({ state: "attached" });
    assert.deepEqual(writes.at(-1), { rsvp_interface_date_format: "system", rsvp_interface_time_format: "locale" },
      "Save records automatic choices, not the current device's date order or hour cycle");
    for (const device of [a, second, b]) {
      assert.deepEqual(device.errors, []);
      await device.context.close();
    }
    console.log(
      "PASS personal Interface: grouped reading, live date and time examples, native date picker formatting, single Save/Cancel, account/device isolation, pending locks, retry, immediate header toggle and safe language reload.",
    );
    console.log("PASS Overview appearance: keyboard, mouse, and touch ordering, visibility and filter clearing, legacy layout compatibility, per-account persistence, failed save retry, Reset and Cancel.");
    console.log("PASS Photo appearance: responsive preset defaults, multi-profile drafts, Save, Reset, Cancel and account isolation.");
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
    cleanup();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
