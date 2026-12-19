// Actual UI with synthetic APIs only. No live accounts or event data.
const { chromium, webkit } = require("playwright");
const assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { server, mock, extra, stageExtra } =
  createFoodHarness("venue-lines", { root: process.env.RSVP_TEST_SITE_ROOT });

async function checkHouseholdDates(browser, url) {
  const page = await browser.newPage({ timezoneId: "America/Los_Angeles", viewport: { width: 320, height: 850 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // The venue is already on Sunday at 23:30 UTC on Saturday. Several other
  // event sessions are deliberately absent from each household's invitation.
  const sessions = [
    ["ceremony", "2027-06-12T12:00Z"],
    ["dinner", "2027-06-12T16:00Z"],
    ["party", "2027-06-12T23:30Z"],
    ["brunch", "2027-06-20T09:00Z"],
    ["later", null],
    ["new-year", "2027-12-31T20:00Z", "2027-12-31T23:30Z"],
  ].map(([id, starts_at, ends_at]) => ({ id, name: id, location_id: "hall", starts_at, ends_at }));
  const eventData = {
    event: { event_name: "Synthetic celebration", event_date: "2027-06-12", timezone: "UTC",
      default_language: "en", collapse_completed_responses: true, food_enabled: false },
    locations: [{ id: "hall", name: "Garden Hall", timezone: "Europe/Berlin" }],
    sessions, content: {},
  };
  let fixture;
  await page.route("**/supabase.min.js", route => route.fulfill({
    contentType: "text/javascript",
    body: [mock, extra, fixture].join("\n"),
  }));
  const cards = page.locator("#rsvpRows .rsvp-session");
  const hero = page.locator("#eventDate");
  for (const [ids, headline, dates] of [
    [["party"], /Sunday,? 13 June 2027/, []],
    [["ceremony", "dinner"], /Saturday,? 12 June 2027/, []],
    [["party", "ceremony", "dinner"], /12\s*–\s*13 June 2027/, [/12 June/, /12 June/, /13 June/]],
    [["ceremony", "brunch"], null, [/12 June 2027/, /20 June 2027/]],
    [["later"], null, []],
    [["ceremony", "later"], null, [/12 June/]],
    [["new-year"], /31 December 2027\s*–\s*1 January 2028/],
  ]) {
    for (const state of ["open", "collapsed", "expanded"]) {
      const locked = state !== "open";
      eventData.event.collapse_completed_responses = state !== "expanded";
      fixture = `
        window.__invite.eventData = ${JSON.stringify(eventData)};
        window.__invite.household.rsvp_state = "${locked ? "locked" : "open"}";
        window.__invite.invitations = ${JSON.stringify(ids)}.map(session_id => ({
          session_id, guest_id: window.__invite.guests[0].id, requires_rsvp: true,
          response: ${locked ? '"attending"' : "null"}
        }));
      `;
      await page.goto(url);
      if (state === "collapsed") {
        const summary = page.locator("#guestCompletedVenue > summary");
        await summary.waitFor();
        const lines = summary.locator(".guest-completed-status > span");
        assert.equal(await lines.count(), ids.length);
        assert.ok(await lines.evaluateAll(rows => rows.every((row, index) =>
          !index || row.getBoundingClientRect().top >= rows[index - 1].getBoundingClientRect().bottom)),
          "each confirmed session has its own line");
        if (ids.includes("party")) {
          const party = lines.last();
          assert.match(await party.locator("time").innerText(), /Sunday,? 13 June 2027/);
          assert.equal(await party.locator(".guest-session-time").innerText(), "01:30");
        }
        if (ids.includes("new-year"))
          assert.match(await lines.innerText(), /31 December 2027.*21:00.*1 January 2028.*00:30/s);
        await summary.click();
      }
      const shown = locked ? page.locator("#guestAttendingVenues .guest-confirmed-session") : cards;
      await shown.first().waitFor();
      assert.equal(await shown.count(), ids.length);
      assert.equal(await page.locator("#guestInvitationDate").count(), 0, "no date beside the household name");
      assert.equal(await hero.isVisible(), !locked && !!headline, ids.join(", "));
      if (!locked && headline) assert.match(await hero.innerText(), headline);
      if (dates) {
        const actual = await shown.locator(".guest-session-date").allTextContents();
        // Without a Venue summary, the session details carry even a single day's date.
        const expected = state === "expanded" && headline && !dates.length ? ids.map(() => headline) : dates;
        assert.equal(actual.length, expected.length, ids.join(", "));
        expected.forEach((pattern, index) => assert.match(actual[index], pattern));
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
  }
  // A household that declined every session has no Venue summary to refer to.
  eventData.event.collapse_completed_responses = true;
  fixture = `
    window.__invite.eventData = ${JSON.stringify(eventData)};
    window.__invite.household.rsvp_state = "locked";
    window.__invite.invitations = [{
      session_id: "party", guest_id: window.__invite.guests[0].id, requires_rsvp: true, response: "declined"
    }];
  `;
  await page.goto(url);
  await page.locator("#guestCompletedRsvp > summary").click();
  assert.equal(await page.locator("#guestCompletedVenue").isVisible(), false);
  assert.match(await page.locator("#rsvpReviewRows time").innerText(), /Sunday,? 13 June 2027/);
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const engine = process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  const url = "http://127.0.0.1:" + server.address().port + "/?ABCDEFGH";
  try {
    await checkHouseholdDates(browser, url);
    for (const width of [390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "en"),
      );
      await page.route("**maps.google.com/**", (r) =>
        r.fulfill({ contentType: "text/html", body: "<p>Map fixture</p>" }),
      );
      const layout = `
        const venueRpc = client.rpc;
        client.rpc = async (name, args) => {
          const result = await venueRpc(name, args);
          if (name === "get_language_configuration") return {data:{
            languages: ["en", "de", "fo"].map(language_code => ({language_code, display_name: language_code})),
            default_language: "en", fallback_language: "en",
            translations: [{
              content_key: "ui:We look forward to celebrating our day with you.",
              language_code: "de", content_value: "Wir freuen uns auf euch!"
            }]
          }};
          if (name === "get_public_event_v2") {
            result.data.sessions[0].description = "Bring a jacket.";
            const venue = result.data.locations[0];
            venue.name = "Calvary Chapel Heidelberg";
            venue.welcome_en = "Welcome to our celebration.";
            venue.address = "Vangerowstraße 51 A 69115 Bergheim Deutschland";
            venue.notes = "Enter through the garden.";
            for (const [field, value] of Object.entries({
              name: "Heidelberger Kapelle",
              notes: "Eingang durch den Garten.",
              welcome: "Treffpunkt für alle Gäste: {venue_name}."
            })) result.data.translations.push({
              content_key: "venue:" + venue.id + ":" + field, language_code: "de", content_value: value,
            });
          }
          return result;
        };
      `;
      await page.route("**/supabase.min.js", (r) =>
        r.fulfill({
          contentType: "text/javascript",
          body: mock + "\n" + extra + "\n" + stageExtra + layout,
        }),
      );
      await page.goto(url);
      const lines = page
        .locator(".session-venue-lines")
        .first()
        .locator(":scope>span");
      await lines.first().waitFor();
      const time = page.locator(".guest-session-heading .guest-session-time");
      assert.equal(await time.innerText(), "10:30–19:00");
      assert.equal(await time.getAttribute("aria-label"), "Time: 10:30 to 19:00");
      const introduction = page.locator("#householdName + #invitationDescription");
      assert.equal(await introduction.innerText(), "We look forward to celebrating our day with you.");
      assert.doesNotMatch(await page.locator("#invitationCard").innerText(), /Welcome to our celebration/);
      assert.equal(await page.locator(".session-description").innerText(), "Bring a jacket.");
      assert.equal(await page.locator(".rsvp-session > p.micro").innerText(), "Enter through the garden.");
      const map = page.locator(".guest-map-thumbnail");
      const source = await map.locator("iframe").getAttribute("src");
      assert.deepEqual(await lines.allTextContents(), [
        "Calvary Chapel Heidelberg",
        "Vangerowstraße 51 A",
        "69115 Bergheim Deutschland",
      ]);
      await page.locator("#languageSwitcher [data-language=de]").click();
      await page.locator('.guest-session-time[aria-label="Zeit: 10:30 bis 19:00"]').waitFor();
      assert.match(await page.locator("#eventDate").innerText(), /Samstag,? 20\. Februar 2027/);
      assert.equal(await lines.first().innerText(), "Heidelberger Kapelle");
      assert.equal(await introduction.innerText(), "Wir freuen uns auf euch!");
      assert.doesNotMatch(await page.locator("#invitationCard").innerText(), /Treffpunkt für alle Gäste/);
      assert.equal(await page.locator(".rsvp-session > p.micro").innerText(), "Eingang durch den Garten.");
      assert.match(await map.getAttribute("aria-label"), /Heidelberger Kapelle/);
      assert.equal(await map.locator("iframe").getAttribute("src"), source, "translating the label keeps the same map location");
      await page.locator("#languageSwitcher [data-language=fo]").click();
      await page.locator('.guest-session-time[aria-label="Tíð: 10:30 til 19:00"]').waitFor();
      await page.evaluate(() => localStorage.setItem("rsvp-time-format", "12"));
      await page.locator("#languageSwitcher [data-language=en]").click();
      await page.locator('.guest-session-time[aria-label^="Time:"]').waitFor();
      assert.match(await time.innerText(), /10:30.*7:00/i);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        true,
      );
      const geometry = await page
        .locator(".rsvp-session")
        .first()
        .evaluate((n) => {
          const title = n
              .querySelector(".guest-session-heading")
              .getBoundingClientRect(),
            map = n.querySelector(".guest-mini-map").getBoundingClientRect();
          const address = n.querySelector(".session-venue-lines").getBoundingClientRect();
          return innerWidth < 500
            ? map.top >= address.bottom - 1
            : map.left >= title.right && Math.abs(map.top - title.top) < 2;
        });
      assert.ok(geometry);
      await page.close();
    }
    console.log(
      "PASS venue lines: invited sessions only, local dates before and after RSVP, English/German/Faroese time ranges, addresses and responsive maps.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
