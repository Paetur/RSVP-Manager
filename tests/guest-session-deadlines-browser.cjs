// Exercise the guest controller with synthetic RSVP, food and photo state.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { server, mock, extra } = createFoodHarness("guest-session-deadlines", {
  root: process.env.RSVP_TEST_SITE_ROOT,
});
const strings = require("../locales/en/interface.json").messages;
const scenario = `
const invitation = window.__invite;
const { household, guests } = invitation;
const defaults = location.hash === '#guest-preview=sample';
const sessions = ['Ceremony', 'Dinner', 'Brunch'].map((name, i) => ({
  name, id: 's' + i, location_id: i === 1 ? 'hall' : cat1, starts_at: '2030-07-1' + i + 'T12:00:00Z',
}));
const eventData = {
  event: { default_language: 'en', timezone: 'UTC', event_name: 'Weekend', collapse_completed_responses: true },
  sessions, locations: [
    { id: cat1, timezone: 'Europe/Berlin', name: 'Garden' },
    { id: 'hall', timezone: 'Europe/London', name: 'Town Hall' },
  ],
};
Object.assign(household, {independent_rsvp: !defaults, can_submit_rsvp: true});
guests.push({ id: 'companion', first_name: 'Sam' });
invitation.invitations = sessions.flatMap((session, index) => guests.map(guest => ({
  guest_id: guest.id, session_id: session.id, requires_rsvp: true, response: null,
  can_submit_rsvp: true, rsvp_locked: false,
  rsvp_deadline_mode: defaults ? 'event' : ['event', 'custom', 'none'][index],
  rsvp_deadline: defaults || index === 0 ? '2030-06-01T18:00:00Z' : index === 1 ? '2029-12-31T18:00:00Z' : null,
})));
const preview = location.hash.startsWith('#guest-preview');
if (preview && !defaults) {
  for (const link of invitation.invitations) if (link.session_id === 's0') link.can_submit_rsvp = false;
}
const admin = client.rpc;
client.rpc = async (name, args) => name === 'admin_guest_preview'
  ? {data: structuredClone({invitation, eventData, food: null})} : admin(name, args);
window.submits = [];
let food = {stage:'interest', interest:null, items:[]};
client.functions.invoke = async (name, {body:{action,args}}) => {
  if (action === 'get_invitation_v2') return {data:structuredClone({...invitation, eventData})};
  if (action === 'get_household_food') return {data:structuredClone(food)};
  if (!action.startsWith('submit_household_')) return {data:null};
  window.submits.push({action,args});
  for (const reply of args.p_responses) {
    const link = invitation.invitations.find(row => row.session_id === reply.session_id && row.guest_id === reply.guest_id);
    Object.assign(link, {can_submit_rsvp:false, rsvp_locked:true, response:reply.status});
  }
  const partial = invitation.invitations.some(link => !link.rsvp_locked);
  Object.assign(household, {rsvp_state:partial?'open':'locked', can_submit_rsvp:partial,
    has_partial_rsvp:partial, can_add_guests:false, rsvp_comment:args.p_comment});
  const rsvp = {submission_id:'saved', is_partial:partial};
  if (action === 'submit_household_rsvp') return {data:rsvp};
  food.interest=args.p_food_interest;
  return {data:{rsvp,food:structuredClone(food)}};
};
const read = window.fetch;
window.fetch = async (url, options) => String(url).endsWith('/functions/v1/photo-sharing')
  ? Response.json({settings:{mode:'supabase', uploadsOpen:!!window.submits.length,
      maxPerHousehold:3}, remaining:3, photos:[]})
  : read(url, options);
`;

async function run(engine) {
  const browser = await engine.launch();
  try {
    const width = engine === webkit ? 320 : 1024;
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.route("**/supabase.min.js", route => route.fulfill({
      contentType: "text/javascript", body: [mock, extra, scenario].join("\n"),
    }));
    const url = "http://127.0.0.1:" + server.address().port + "/";
    const cards = page.locator(".rsvp-session");
    const choice = (i, guest = 0) => cards.nth(i).locator("input[value=attending]").nth(guest);
    const validation = page.locator("#rsvpValidation");
    const review = page.locator("#reviewResponses");
    const reviewOnly = page.locator("#saveRsvp");
    const confirm = page.locator("#confirmRsvp");
    await page.goto(url + "?ABCDEFGH");
    await review.waitFor();
    const question = cards.locator(".guest-session-answer h4");
    const cutoff = cards.locator(".guest-session-rsvp time");
    assert.deepEqual(await question.allTextContents(), Array(3).fill("Can you attend?"));
    assert.equal(await cutoff.count(), 2);
    assert.equal(await cutoff.first().getAttribute("datetime"), "2030-06-01T18:00:00Z");
    assert.equal(await cutoff.first().getAttribute("title"), "Europe/Berlin");
    assert.match(await cutoff.first().innerText(), /1 Jun 2030.*20:00\s+(CEST|GMT\+0?2)/);
    assert.equal(await cutoff.last().getAttribute("title"), "Europe/London");
    assert.match(await cutoff.last().innerText(), /31 Dec 2029.*18:00\s+(GMT|UTC)/);
    assert.equal(await cards.locator(".guest-session-rsvp svg[aria-hidden=true]").count(), 2);
    const layout = await cards.first().evaluate(card => {
      const rect = selector => card.querySelector(selector).getBoundingClientRect();
      const details = rect(".guest-session-details"), title = rect(".guest-session-answer h4");
      const deadline = rect(".guest-session-rsvp"), firstGuest = rect(".rsvp-person-row");
      return {
        between: details.bottom < title.top && deadline.bottom < firstGuest.top,
        sideBySide: title.right < deadline.left && deadline.top < title.bottom,
        stacked: deadline.top >= title.bottom && Math.abs(title.left - deadline.left) < 1,
      };
    });
    assert.ok(layout.between && (width < 550 ? layout.stacked : layout.sideBySide), JSON.stringify(layout));
    for (const [language, prompt] of [["de", "Könnt ihr kommen?"], ["fo", "Kunnu tit koma?"], ["en", "Can you attend?"]]) {
      await page.locator("#languageSwitcher [data-language=" + language + "]").click();
      await cards.first().getByRole("heading", { name: prompt, exact: true }).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    assert.equal(await cards.nth(2).locator(".guest-session-rsvp").innerText(), strings.session_deadline_none);
    assert.equal(await cards.locator(".guest-reply-later:visible").count(), 0);
    await page.locator("#foodInterestYes").click();
    await review.click();
    assert.equal(await validation.innerText(), strings.guest_session_rsvp_required);
    await choice(0).check();
    await choice(1).check();
    await choice(1, 1).check();
    await review.click();
    assert.equal(await validation.innerText(), strings.guest_session_rsvp_missing);
    await cards.first().getByRole("button", { name: strings.guest_session_reply_later }).click();
    assert.equal(await choice(0).isChecked(), false);
    assert.equal(await cards.locator(".guest-reply-later:visible").count(), 1);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await review.click();
    assert.equal(await page.locator("#rsvpReviewHelp").innerText(), strings.guest_session_rsvp_review);
    assert.deepEqual(await page.locator("#rsvpReviewRows h4").allTextContents(), ["Dinner"]);
    await confirm.click();
    await page.locator("#guestStatus.success").waitFor();
    await page.locator("#guestPhotoSharing .guest-photo-upload").waitFor();
    const progress = page.locator("#sessionProgress");
    assert.deepEqual(await progress.locator("li strong").allTextContents(),
      [strings.session_needs_answer, strings.saved_status, strings.session_needs_answer]);
    await progress.getByRole("button", { name: strings.session_next_question }).click();
    assert.equal(await choice(0).evaluate(node => node === document.activeElement), true);
    assert.equal(await choice(1).isDisabled(), true);
    assert.equal(await choice(1).isChecked(), true);
    assert.equal(await cards.nth(1).locator(".guest-session-saved").innerText(), strings.guest_rsvp_confirmed);
    assert.equal(await cards.nth(1).locator(".guest-session-rsvp").count(), 0);
    assert.equal(await question.first().innerText(), "Can you attend?");
    assert.equal(await choice(0).isEnabled(), true);
    assert.equal(await page.locator("#rsvpComment").isEnabled(), true);
    assert.equal(await page.locator("#guestCompletedFood").isVisible(), true);
    assert.equal(await page.locator("#guestCompletedRsvp").isVisible(), false);
    assert.equal(await page.locator(".guest-add-person").count(), 0);
    for (const i of [0, 2]) for (const guest of [0, 1]) await choice(i, guest).check();
    await reviewOnly.click();
    await confirm.click();
    await page.locator("#guestCompletedRsvp").waitFor();
    assert.ok(await progress.isHidden());
    assert.deepEqual(await page.locator("#guestCompletedRsvp > summary .guest-answer-name").allTextContents(),
      ["Ceremony", "Dinner", "Brunch"], "include earlier confirmations in invitation order");
    assert.deepEqual(await page.locator("#guestCompletedRsvp > summary .guest-answer-value").allTextContents(),
      ["(2/2)", "(2/2)", "(2/2)"]);
    assert.equal(await page.locator("#rsvpReviewRows li").count(), 6);
    assert.equal(await page.locator(".guest-session-answer:visible").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.submits.map(({action, args}) =>
      [action, args.p_responses.map(answer => answer.session_id)])), [
      ["submit_household_response", ["s1", "s1"]],
      ["submit_household_rsvp", ["s0", "s0", "s2", "s2"]],
    ]);
    await page.goto("about:blank");
    await page.goto(url + "#guest-preview=22222222-2222-4222-8222-222222222222");
    await reviewOnly.waitFor();
    assert.equal(await choice(0).isDisabled(), true);
    assert.equal(await question.first().innerText(), strings.rsvp_responses_closed);
    assert.equal(await question.nth(1).innerText(), "Can you attend?");
    await choice(1).check();
    await choice(1, 1).check();
    await reviewOnly.click();
    await confirm.click();
    await reviewOnly.waitFor();
    assert.equal(await choice(1).isDisabled(), true);
    assert.equal(await choice(2).isEnabled(), true);
    await choice(2).check();
    await choice(2, 1).check();
    await reviewOnly.click();
    assert.deepEqual(await page.locator("#rsvpReviewRows h4").allTextContents(), ["Brunch"]);
    await confirm.click();
    assert.equal(await reviewOnly.isVisible(), false);
    assert.equal(await choice(2).isDisabled(), true);
    assert.equal(await choice(0).isChecked(), false, "a missed deadline is never treated as a reply");
    assert.equal(await page.evaluate(() => window.submits.length), 0, "preview remains local");
    await page.goto("about:blank");
    await page.goto(url + "#guest-preview=sample");
    await reviewOnly.waitFor();
    assert.equal(await page.locator("#rsvpHint").isVisible(), false);
    assert.equal(await question.first().innerText(), "Can you attend?");
    assert.equal(await cards.locator(".guest-reply-later").count(), 0);
    await choice(0).check();
    await choice(0, 1).check();
    await reviewOnly.click();
    assert.equal(await validation.innerText(), strings.choose_a_response_for_every_invited_guest_and_session);
    assert.deepEqual(errors, []);
    console.log("PASS", engine.name(), "session deadlines, independent replies, partial confirmation, food, photos, expired preview and event defaults");
  } finally {
    await browser.close();
  }
}
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    for (const engine of [chromium, webkit]) {
      if (!process.env.RSVP_TEST_BROWSER || process.env.RSVP_TEST_BROWSER === engine.name()) await run(engine);
    }
  } finally {
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
