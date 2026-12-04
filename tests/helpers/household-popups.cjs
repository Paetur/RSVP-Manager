function householdPopup(page, panel) {
  return page.locator(panel === "rsvp" ? ".rsvp-household-dialog" : ".invite-invitation-dialog");
}

async function expandInvitedHousehold(householdRow) {
  await householdRow.waitFor();
  if (!await householdRow.evaluate(row => row.open)) {
    await householdRow.locator(":scope > summary .invite-compact-name").click();
  }
  const actions = householdRow.locator(".invite-expanded-popup-actions");
  await actions.waitFor();
  return actions;
}

async function openHouseholdPopup(page, householdRow, panel) {
  await householdRow.waitFor();
  const actions = await householdRow.getAttribute("data-invite-household")
    ? await expandInvitedHousehold(householdRow)
    : householdRow;
  await actions.locator(panel === "rsvp" ? "[data-rsvp-popup-trigger]" : "[data-invitation-popup-trigger]").click();
  const popup = householdPopup(page, panel);
  await popup.waitFor();
  return popup;
}

async function closeHouseholdPopup(popup) {
  await popup.locator(".rsvp-popup-close").click();
  await popup.waitFor({ state: "hidden" });
}

module.exports = { householdPopup, expandInvitedHousehold, openHouseholdPopup, closeHouseholdPopup };
