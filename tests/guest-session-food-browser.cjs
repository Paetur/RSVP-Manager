// Guest controller with a synthetic household, reused dishes and staged menu data.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { createFoodHarness } = require("./helpers/food-browser-harness.cjs");
const { server, mock, extra } = createFoodHarness("guest-session-food", {
  root: process.env.RSVP_TEST_SITE_ROOT,
});
const scenario = `
const invitation = window.__invite;
const stage = ["#interest", "#one-menu"].includes(location.hash) ? "interest" : "selection";
const eventData = {
  event: { event_name: "Weekend", default_language: "en", timezone: "UTC", collapse_completed_responses: true },
  sessions: ["Dinner", "Brunch", "Walk", "Reception", "Farewell"].map((name, i) => ({
    name, id: "s" + i, location_id: cat1, starts_at: "2030-07-1" + i + "T12:00:00Z",
  })),
  locations: [{ id: cat1, name: "Garden", timezone: "Europe/Berlin" }],
  translations: [{ content_key: "session:s0:name", language_code: "de", content_value: "Abendessen" }],
};
invitation.invitations = eventData.sessions.map(session => ({
  guest_id: invitation.guests[0].id, session_id: session.id, requires_rsvp: true, response: null,
}));
if (location.hash === "#notes") {
  const [chips, nuts, coffee, juice] = fixtures.food_items;
  chips.description_fo = "Uttan salt";
  nuts.description_de = "Ungesalzen";
  coffee.description_en = "Bring a thermos";
  juice.description_en = "Fresh juice";
  eventData.translations.push({
    content_key: "food:" + coffee.id + ":description", language_code: "de", content_value: "Thermoskanne mitbringen",
  });
  const rpc = client.rpc;
  client.rpc = async (name, args) => name === "get_language_configuration"
    ? { data: { languages: fixtures.event_languages, default_language: "en", fallback_language: "de" } }
    : rpc(name, args);
}
const menu = (id, ids) => ({
  session_id: id, session_ids: ids, stage, interest: stage === "selection" ? true : null,
  confirmed: false, closed: false, claims: [], groups: window.__groups, categories: fixtures.food_categories,
  items: stage === "selection" ? fixtures.food_items.map(dish => ({ ...dish, claimed_total: 0 })) : [],
});
const dinner = menu("s0", ["s0"]), shared = menu(null, ["s1", "s4"]), reception = menu("s3", ["s3"]);
Object.assign(dinner, { food_deadline: "2030-06-09T18:00:00Z", food_auto_close: true });
Object.assign(shared, { food_deadline: "2030-06-18T12:00:00Z", food_auto_close: false });
Object.assign(reception, { food_deadline: "2030-06-01T12:00:00Z", food_auto_close: true, closed: true, interest: null });
const food = window.__food = { items: [], claims: [], stage, menus: [shared, dinner, reception] };
if (location.hash === "#one-menu") {
  eventData.sessions.length = invitation.invitations.length = 2;
  eventData.sessions[0].name = "Wedding in Germany";
  eventData.sessions[1].name = "Wedding in the Faroe Islands";
  eventData.sessions[1].location_id = "second";
  eventData.locations[0].name = "Garden Chapel";
  eventData.locations.push({ id: "second", name: "Harbour Hall", timezone: "Atlantic/Faroe" });
  invitation.household.name = "Alex Morgan";
  food.menus = [menu(null, ["s0"])];
}
if (location.hash === "#closed") window.__food = reception;
if (location.hash === "#during-review") {
  window.__food = { ...reception, session_id:null, session_ids:[], closed:false };
}
if (location.hash === "#empty") food.menus = [];
if (location.hash === "#disabled") eventData.event.food_enabled = false;
if (location.hash === "#guest-preview=eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee")
  eventData.event.food_enabled = false;
window.__writes = [];
const admin = client.rpc;
client.rpc = async (name, args) => name === "admin_guest_preview"
  ? { data: structuredClone({ eventData, invitation, food: args.p_household_id?.startsWith("aaaa") ? null : food }) } : admin(name, args);
client.functions.invoke = async (name, {body:{action,args}}) => {
  if (action === "get_invitation_v2") return {data:structuredClone({ ...invitation, eventData })};
  if (action === "get_household_food") return {data:structuredClone(window.__food)};
  if (action === "acknowledge_household_visit") return {data:null};
  window.__writes.push({action,args});
  if (action === "submit_household_response") {
    window.__food.closed = true;
    return { error: { message: "Request could not be completed" } };
  }
  if (action === "submit_household_rsvp") {
    for (const response of args.p_responses) {
      Object.assign(invitation.invitations.find(row => response.session_id === row.session_id), {
        response: response.status, rsvp_locked: true, can_submit_rsvp: false,
      });
    }
    Object.assign(invitation.household,{ rsvp_state:"locked", can_submit_rsvp:false });
    return {data:{submission_id:"saved"}};
  }
  const target = food.menus.find(row => row.session_id === (args.p_session_id ?? null));
  if (target.closed) throw Error("Unexpected write to closed session");
  if (action.startsWith("confirm_")) target.confirmed = true;
  else if (action.endsWith("_interest")) {
    target.interest = args.p_interest;
    return {data:structuredClone(food)};
  } else {
    const ids = args.p_group_id ? target.groups[0].item_ids : [args.p_food_item_id];
    for (const id of ids) {
      target.claims = target.claims.filter(c => c.food_item_id !== id);
      if (args.p_quantity) target.claims.push({ food_item_id: id, quantity: args.p_quantity });
      target.items.find(f => f.id === id).claimed_total = args.p_quantity;
    }
  }
  return {data:null};
};
`;

async function run(engine) {
  const browser = await engine.launch();
  try {
    const width = engine === webkit ? 320 : 1024;
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    await page.route("**/supabase.min.js", route => route.fulfill({
      contentType: "text/javascript", body: [mock, extra, scenario].join("\n"),
    }));
    const url = "http://127.0.0.1:" + server.address().port + "/";
    async function open(hash = "") {
      await page.goto("about:blank");
      await page.goto(url + (hash.startsWith("#guest-preview") ? "" : "?ABCDEFGH") + hash);
      await page.locator(hash === "#during-review" ? "#reviewResponses" : "#saveRsvp").waitFor();
    }
    const menu = id => page.locator('[data-menu="' + id + '"]');
    const dinner = menu("s0"), shared = menu("shared"), reception = menu("s3");
    const control = (panel, id) => panel.locator('[id^="' + id + '--"]');
    const coffee = panel => panel.getByRole("button", { name: "Coffee", exact: true });
    const quantity = panel => panel.getByRole("spinbutton", { name: "Quantity for Coffee" });
    const writes = () => page.evaluate(() => window.__writes.map(({action, args}) =>
      [action, args.p_session_id ?? null]));
    const reply = (i, value) => page.locator(".rsvp-session").nth(i).locator("input[value=" + value + "]").check();

    await open();
    assert.deepEqual(await page.locator(".guest-food-menu summary .guest-menu-heading strong").allTextContents(),
      ["Dinner", "Shared event menu", "Reception"]);
    assert.match(await shared.locator("summary").first().innerText(), /Brunch · Farewell/);
    assert.match(await dinner.locator(".guest-food-window").innerText(), /Closes on.*20:00.*Europe\/Berlin/);
    assert.match(await shared.locator(".guest-food-window").innerText(), /Requested by.*12:00.*UTC/);
    assert.match(await reception.innerText(), /Food choices are closed/);
    assert.equal(await reception.locator("button:visible").count(), 0);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await reply(0, "declined");
    assert.equal(await dinner.isVisible(), false);
    assert.equal(await shared.isVisible(), true);
    await reply(0, "attending");
    await quantity(dinner).fill("2");
    await quantity(shared).fill("3");
    await coffee(dinner).click();
    await control(dinner, "confirmFood").click();
    await control(dinner, "foodReviewConfirm").waitFor();
    assert.match(await dinner.locator(".food-review-list").innerText(), /2 × Coffee/);
    assert.equal(await quantity(shared).inputValue(), "3");
    await coffee(shared).click();
    await control(shared, "confirmFood").click();
    await control(dinner, "foodReviewConfirm").click();
    await dinner.locator("summary").first().getByText("Food confirmed").waitFor();
    assert.equal(await dinner.evaluate(node => node.open), false);
    assert.equal(await shared.evaluate(node => node.open), true);
    assert.match(await shared.locator(".food-review-list").innerText(), /3 × Coffee/);
    await control(shared, "foodReviewConfirm").click();
    await shared.locator("summary").first().getByText("Food confirmed").waitFor();
    assert.deepEqual(await writes(), [
      ["set_session_food_claim", "s0"], ["set_household_food_claim", null],
      ["confirm_session_food", "s0"], ["confirm_household_food", null],
    ]);
    assert.deepEqual(await page.evaluate(() => window.__writes.slice(-2).map(write =>
      write.args.p_expected_claims.map(claim => claim.quantity))), [[2], [3]]);
    await page.evaluate(() => {
      window.__food.menus[1].closed = true;
      window.dispatchEvent(new Event("focus"));
    });
    await dinner.locator("summary").first().click();
    await dinner.getByText(/Closed on/).waitFor();
    assert.match(await dinner.locator(".food-review-list").innerText(), /2 × Coffee/);
    await page.locator("#languageSwitcher [data-language=de]").click();
    await dinner.getByText("Abendessen").waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.locator("#languageSwitcher [data-language=en]").click();
    await dinner.getByText("Dinner", {exact:true}).waitFor();

    await open("#notes");
    const notes = panel => panel.locator(".guest-food-note span").evaluateAll(elements =>
      elements.map(node => [node.lang, node.textContent]));
    const groupNotes = [["fo", "Uttan salt"], ["de", "Ungesalzen"]];
    for (const panel of [dinner, shared]) {
      await panel.getByText("Bring a thermos", { exact: true }).waitFor();
      assert.deepEqual(await notes(panel), [...groupNotes, ["en", "Bring a thermos"], ["en", "Fresh juice"]]);
    }
    await page.locator("#languageSwitcher [data-language=fo]").click();
    for (const panel of [dinner, shared]) {
      await panel.getByText("Thermoskanne mitbringen", { exact: true }).waitFor();
      assert.deepEqual(await notes(panel), [...groupNotes, ["de", "Thermoskanne mitbringen"], ["en", "Fresh juice"]]);
    }
    await page.locator("#languageSwitcher [data-language=en]").click();
    await shared.getByText("Bring a thermos", { exact: true }).waitFor();
    assert.deepEqual(await writes(), []);

    await open("#interest");
    await control(dinner, "foodInterestYes").click();
    await control(shared, "foodInterestNo").click();
    await control(dinner, "confirmFoodInterest").click();
    await dinner.locator("summary").first().getByText("I can bring food.").waitFor();
    assert.equal(await control(shared, "foodInterestNo").getAttribute("aria-pressed"), "true");
    await control(shared, "confirmFoodInterest").click();
    for (let i = 0; i < 5; i++) await reply(i, i === 3 ? "declined" : "attending");
    const savedMenus = page.locator("#guestCompletedFood > summary");
    await savedMenus.waitFor();
    assert.deepEqual(await savedMenus.locator(".guest-answer-name").allTextContents(), ["Dinner", "Brunch · Farewell"]);
    assert.deepEqual(await savedMenus.locator(".guest-answer-value").allTextContents(), ["I can bring food.", "I can’t bring food."]);
    await reply(1, "declined");
    assert.deepEqual(await savedMenus.locator(".guest-answer-name").allTextContents(), ["Dinner", "Farewell"]);
    await reply(1, "attending");
    assert.deepEqual(await savedMenus.locator(".guest-answer-name").allTextContents(), ["Dinner", "Brunch · Farewell"]);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.locator("#saveRsvp").click();
    await page.locator("#confirmRsvp").click();
    await page.locator("#guestCompletedRsvp").waitFor();
    await savedMenus.click();
    await shared.waitFor();
    assert.deepEqual(await writes(), [
      ["set_session_food_interest", "s0"], ["set_household_food_interest", null],
      ["submit_household_rsvp", null],
    ]);

    await open("#one-menu");
    await reply(0, "attending");
    await reply(1, "attending");
    await control(shared, "foodInterestYes").click();
    const card = page.locator("#foodCard");
    assert.match(await card.innerText(), /Wedding in Germany/);
    assert.doesNotMatch(await card.innerText(), /Faroe Islands/);
    const capture = async (node, state) => {
      if (process.env.RSVP_TEST_ARTIFACTS) await node.screenshot({
        path: require("node:path").join(process.env.RSVP_TEST_ARTIFACTS, engine.name() + "-" + state + ".png"),
      });
    };
    await capture(card, "question");
    await control(shared, "confirmFoodInterest").click();
    await savedMenus.waitFor();
    await page.locator("#saveRsvp").click();
    await page.locator("#confirmRsvp").click();
    await page.locator("#guestCompletedRsvp").waitFor();
    assert.deepEqual(await savedMenus.locator(".guest-answer-name").allTextContents(), ["Wedding in Germany"]);
    assert.deepEqual(await savedMenus.locator(".guest-answer-value").allTextContents(), ["I can bring food."]);
    assert.doesNotMatch(await savedMenus.getAttribute("aria-label"), /Faroe Islands/);
    assert.equal(await page.locator("#guestCompletedRsvp > summary .guest-answer-name").count(), 2);
    assert.deepEqual(await writes(), [["set_household_food_interest", null], ["submit_household_rsvp", null]]);
    await capture(page.locator("#invitationCard"), "saved");
    await page.locator("#languageSwitcher [data-language=de]").click();
    await savedMenus.locator(".guest-answer-name").filter({ hasText: "Abendessen" }).waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.locator("#languageSwitcher [data-language=en]").click();
    await savedMenus.locator(".guest-answer-name").filter({ hasText: "Wedding in Germany" }).waitFor();

    await open("#closed");
    assert.equal(await page.locator("#foodCard button:visible:not(#foodNext)").count(), 0);
    assert.equal(await page.locator("#reviewResponses").isVisible(), false);
    assert.match(await page.locator("#foodCard").innerText(), /Food choices are closed/);
    await open("#empty");
    assert.equal(await page.locator("#foodCard").isVisible(), false);
    for (const route of ["#disabled", "#guest-preview=aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
      "#guest-preview=eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"]) {
      await open(route);
      assert.equal(await page.locator("#foodCard").isVisible(), false);
      assert.equal(await page.locator("#guestCompletedFood").isVisible(), false);
      assert.deepEqual(await writes(), []);
    }
    await open("#guest-preview=bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb");
    await reply(2, "attending"); // Walk has no menu.
    for (const i of [0, 1, 3, 4]) await reply(i, "declined");
    assert.equal(await page.locator("#foodCard").isVisible(), false);
    await reply(1, "attending");
    assert.equal(await shared.isVisible(), true);
    assert.equal(await dinner.isVisible(), false);
    assert.deepEqual(await writes(), []);
    await open("#during-review");
    for (let i = 0; i < 5; i++) await reply(i, "attending");
    await page.locator("#foodInterestYes").click();
    await page.locator("#reviewResponses").click();
    await page.locator("#confirmRsvp").click();
    await page.locator("#responseSubmitError").filter({ hasText: "Food choices are closed." }).waitFor();
    assert.deepEqual(await writes(), [["submit_household_response", null]]);
    assert.equal(await page.locator("#rsvpReviewRows li").count(), 5);
    await page.getByRole("button", { name: "Confirm RSVP" }).click();
    await page.locator("#guestCompletedRsvp").waitFor();
    assert.deepEqual(await writes(), [["submit_household_response", null], ["submit_household_rsvp", null]]);

    await open("#guest-preview=sample");
    await dinner.locator("button[data-group-id]").click();
    await control(dinner, "confirmFood").click();
    await control(dinner, "foodReviewConfirm").click();
    await dinner.locator("summary").first().getByText("Food confirmed").waitFor();
    assert.equal(await shared.locator("button[data-group-id]").getAttribute("aria-pressed"), "false");
    assert.deepEqual(await writes(), []);
    assert.deepEqual(errors, []);
    console.log("PASS", engine.name(), "independent menu deadlines, claims, confirmation, interest, RSVP, event defaults and local preview");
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
