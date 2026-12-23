// Actual UI with synthetic APIs only. No live accounts or event data.
const { chromium, webkit } = require("playwright");
const assert = require("node:assert/strict");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { server, mock, extra, stageExtra } = createFoodHarness(
  "rsvp-confirmed-list",
  { root: process.env.RSVP_TEST_SITE_ROOT },
);
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const engine = process.env.RSVP_TEST_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    for (const [width, collapse] of [[390, false], [1024, false], [320, true], [1024, true]]) {
      const page = await browser.newPage({ viewport: { width, height: 950 } }),
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        localStorage.setItem("rsvp-interface-language", "en"),
      );
      await page.route("**maps.google.com/**", (r) =>
        r.fulfill({ contentType: "text/html", body: "<p>Map fixture</p>" }),
      );
      const behavior = `
window.__foodAnswer = true;
const adult = { id: "adult", first_name: "Adult", last_name: "Sample", is_child: false };
window.__invite.guests = [
  { id: "child", first_name: "Child", last_name: "Sample", is_child: true },
  adult,
];
window.__invite.invitations = [
  ...window.__invite.guests.map(guest => ({ guest_id: guest.id, session_id: s1, requires_rsvp: true })),
  { guest_id: adult.id, session_id: "open-house", requires_rsvp: false },
  { guest_id: adult.id, session_id: "evening", requires_rsvp: true },
];
const previousRpc = client.rpc;
client.rpc = async (name, args) => {
  const result = await previousRpc(name, args);
  if (name === "get_public_event_v2") {
    result.data.event.collapse_completed_responses = ${collapse};
    result.data.sessions.push(
      { id: "open-house", name: "Open house", location_id: "reception-hall" },
      { id: "evening", name: "Evening gathering", location_id: "garden" },
    );
    result.data.locations.push(
      { id: "reception-hall", name: "Reception Hall", address: "Reception Road 12" },
      { id: "garden", name: "Evening Garden", address: "Garden Road 8" },
    );
  }
  return result;
};
const applySaved = responses => {
  window.__invite.household.rsvp_state = "locked";
  for (const link of window.__invite.invitations) {
    link.response = responses.find(r => r.guest_id === link.guest_id && r.session_id === link.session_id)?.status;
  }
};
const saved = sessionStorage.getItem("rsvp-test-confirmed");
if (saved) applySaved(JSON.parse(saved));
const previous = client.functions.invoke;
client.functions.invoke = async (name, request) => {
  if (request.body.action === "submit_household_rsvp") {
    applySaved(request.body.args.p_responses);
    sessionStorage.setItem("rsvp-test-confirmed", JSON.stringify(request.body.args.p_responses));
    return { data: { submission_id: "synthetic" } };
  }
  return previous(name, request);
};`;
      await page.route("**/supabase.min.js", (r) =>
        r.fulfill({
          contentType: "text/javascript",
          body: mock + "\n" + extra + "\n" + stageExtra + behavior,
        }),
      );
      const base = "http://127.0.0.1:" + server.address().port;
      await page.goto(base + "/?ABCDEFGH");
      await page
        .locator("#rsvpRows input[data-guest-id=adult][value=attending]:not([data-session-id=evening])")
        .check();
      await page
        .locator("#rsvpRows input[data-guest-id=child][value=declined]")
        .check();
      await page.locator('#rsvpRows input[data-session-id="evening"][value="declined"]').check();
      const welcome = page.locator("#invitationCard #invitationDescription");
      async function visibleWelcome() {
        assert.equal(await welcome.isVisible(), true);
        const text = (await welcome.innerText()).trim();
        assert.ok(text, "the welcome message has content");
        return text;
      }
      const initialWelcome = await visibleWelcome();
      const footer = page.locator("#guestResponseFooter");
      const review = footer.locator("#saveRsvp");
      await review.waitFor();
      assert.equal(await footer.evaluate(node => {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
        const bar = node.getBoundingClientRect();
        const note = document.querySelector(".guest-footnote").getBoundingClientRect();
        return Math.abs(innerHeight - bar.bottom) <= 1 && note.bottom <= bar.top + 1;
      }), true, "Review stays pinned and the end of the invitation can scroll above it");
      await review.click();
      const snapshot = () =>
        page
          .locator("#rsvpReviewRows li")
          .evaluateAll((rows) =>
            rows.map((n) => [
              n.querySelector("span").textContent,
              n.querySelector("strong").textContent,
            ]),
          );
      const before = await snapshot();
      assert.deepEqual(before, [
        ["Adult Sample", "Attending"],
        ["Child Sample", "Not attending"],
        ["Adult Sample", "Not attending"],
      ]);
      await page.locator("#confirmRsvp").click();
      await page.waitForFunction(() =>
        document.getElementById("confirmRsvp").classList.contains("hidden"),
      );
      assert.deepEqual(await snapshot(), before);
      assert.equal(await visibleWelcome(), initialWelcome);
      async function assertVenueDetails() {
        assert.equal(await footer.isHidden(), true, "a submitted invitation needs no Review footer");
        const venues = page.locator("#guestAttendingVenues");
        const completed = page.locator("#invitationCard #guestCompletedResponses");
        assert.equal(await completed.isVisible(), collapse);
        if (collapse) {
          const venue = completed.locator("#guestCompletedVenue > summary");
          const rsvp = completed.locator("#guestCompletedRsvp > summary");
          const sessions = rsvp.locator(".guest-answer-list");
          assert.ok(await sessions.isVisible());
          assert.deepEqual(await sessions.locator(".guest-answer-name").allTextContents(),
            ["Celebration", "Evening gathering"], "no RSVP row for the open house");
          assert.deepEqual(await sessions.locator(".guest-answer-value").allTextContents(), ["(1/2)", "(0/1)"]);
          assert.deepEqual(await sessions.locator(".guest-completed-check").allTextContents(), ["✓", "✓"]);
          assert.match(await rsvp.getAttribute("aria-label"), /Celebration.*1\/2.*Evening gathering.*0\/1/);
          assert.equal(await venues.isHidden(), true);
          const venueDates = venue.locator(".guest-completed-status");
          assert.equal(await venueDates.locator("time").getAttribute("datetime"), "2027-02-20");
          assert.equal(await venueDates.locator(".guest-session-time").innerText(), "10:30–19:00");
          assert.equal(await venueDates.locator(":scope > span").nth(1).innerText(), "Open house",
            "an invited session without a date falls back to its name");
          await venue.press("Enter");
          assert.equal(await venues.isVisible(), true);
          assert.equal(await page.locator("#rsvpReview").isHidden(), true);
          await rsvp.press("Space");
          assert.equal(await page.locator("#rsvpReview").isVisible(), true);
          assert.ok(await sessions.isHidden(), "expansion shows each session once");
          assert.deepEqual(await page.locator("#rsvpReviewRows .guest-answer-value").allTextContents(),
            ["(1/2)", "(0/1)"]);
          const food = completed.locator("#guestCompletedFood > summary .guest-completed-status");
          await food.waitFor();
          assert.equal(await food.locator(".guest-answer-name").innerText(), "Celebration · Open house");
          assert.equal(await food.locator(".guest-answer-value").innerText(), await page.locator("html").getAttribute("lang") === "de"
            ? "Ich kann Essen mitbringen." : "I can bring food.");
        }
        assert.equal(await venues.isVisible(), true);
        assert.deepEqual(await venues.locator("h3").allTextContents(), ["Celebration", "Open house"]);
        assert.equal(await venues.getByText("Reception Road 12", { exact: true }).isVisible(), true);
        assert.equal(await venues.getByText("Garden Road 8", { exact: true }).count(), 0);
      }
      await assertVenueDetails();
      assert.equal(await page.locator("#rsvpEditor").isHidden(), true);
      assert.equal(await page.locator("#rsvpReview").isVisible(), true);
      assert.equal(await page.locator("#editRsvp").isHidden(), true);
      assert.equal(await page.locator("#householdGuestHost").isHidden(), true);
      await page.locator("#languageSwitcher [data-language=de]").click();
      await page.waitForFunction(
        () =>
          document.querySelector("#rsvpReviewRows li strong")?.textContent ===
          "Ich komme",
      );
      const translatedWelcome = await visibleWelcome();
      assert.notEqual(translatedWelcome, initialWelcome);
      assert.deepEqual(
        await page.locator("#rsvpReviewRows li>span").allTextContents(),
        ["Adult Sample", "Child Sample", "Adult Sample"],
      );
      await page.goto(base + "/?ABCDEFGH");
      await page.locator(collapse ? "#guestCompletedRsvp" : "#rsvpReview").waitFor();
      assert.equal(await visibleWelcome(), translatedWelcome);
      await assertVenueDetails();
      assert.equal(await page.locator("#rsvpEditor").isHidden(), true);
      assert.equal(await page.locator("#confirmRsvp").isHidden(), true);
      assert.equal(await page.locator("#editRsvp").isHidden(), true);
      assert.deepEqual(
        await page.locator("#rsvpReviewRows li>span").allTextContents(),
        ["Adult Sample", "Child Sample", "Adult Sample"],
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        true,
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(
      "PASS confirmed RSVP list: welcome after submission and return, saved replies, adult-first order, language changes, independent keyboard disclosures and attending-only venues with collapse on and off.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
