(function () {
  "use strict";
  const R = window.RSVP;
  const previewTarget = R.guestPreviewTarget();
  const dict = {
    invitation: "interface.messages.event_invitation_2",
    welcome:
      "interface.messages.invitation_custom_we_look_forward_to_celebrating_our_day_with_you",
    enter: "interface.messages.open_your_invitation",
    codeHelp:
      "interface.messages.enter_the_eight_character_code_from_your_invitation",
    open: "interface.messages.guest_open",
    dear: "interface.messages.dear_guests",
    who: "interface.messages.please_let_us_know_who_will_attend",
    attending: "interface.messages.attending",
    declined: "interface.messages.not_attending",
    thanks: "interface.messages.thank_you_your_response_is_recorded",
    missing: "interface.messages.no_invitation_was_found_for_that_code",
    choose:
      "interface.messages.choose_a_response_for_every_invited_guest_and_session",
    offline: "interface.messages.could_not_reach_the_database",
    notPublished: "interface.messages.this_event_has_not_been_published_yet",
    food: "interface.messages.what_can_you_bring",
    foodHelp: "interface.messages.food_selection_help",
    confirmFood: "interface.messages.confirm_my_selections",
    foodDone: "food.messages.thank_you_your_food_selection_is_confirmed",
    saveFood: "interface.messages.save",
    foodSaved: "food.messages.food_selection_saved",
    available: "interface.messages.available",
    all: "interface.messages.all_invited_guests_are_listed",
  };
  let languageChange = 0,
    foodInterestSaving = false,
    foodLoadVersion = 0,
    foodConfirmSaving = false;
  const contentTranslations = new Map();
  let rsvpCommentDraft = "",
    reviewComment = "",
    reviewFoodInterest,
    combinedResponseSaved = false,
    foodAccess = "resolved",
    foodSavePending = false;
  let invitationLoadVersion = 0;
  let language = window.RSVP_I18N.language,
    guestLanguageChoice = null,
    eventData = null,
    invitation = null,
    code = null,
    foodState = null,
    pendingRsvp = null,
    reviewResponses = null,
    reviewStays = [],
    restoreOpenRsvp = false,
    rsvpSubmitting = false;
  const $ = R.byId;
  // Each session owns its drafts and review signature. The shared menu still
  // has just one set of controls, even if it spans several invited sessions.
  const foodTemplate = $("foodAnswer").cloneNode(true);
  const eventFood = createFoodView();
  const sessionFood = new Map();
  const narrowResponseScreen = matchMedia("(max-width: 545px)");
  const photoStore = window.RSVP_PHOTO_SHARING;
  function t(k, params = {}) {
    return window.RSVP_I18N.t(dict[k] || k, params, language);
  }
  const accommodation = window.RSVP_GUEST_ACCOMMODATION?.create({
    R, host: $("guestAccommodation"), t, translated, currentRsvpResponse, showSavedAnswers,
    getLanguage: () => language, canAnswer, onChange: renderResponseActions,
  });
  let photoSharing;
  const photosEnabled = () => !!eventData && eventData.event?.photos_enabled !== false;
  function activateGuestPhotos() {
    if (!photosEnabled()) {
      // A same-household refresh can turn the feature off during an upload.
      if (photoStore?.invitationScope) photoStore.activateInvitation();
      $("guestPhotoSharing").classList.add("hidden");
      return;
    }
    photoSharing ??= window.RSVP_GUEST_PHOTO_SHARING?.create({
      host: $("guestPhotoSharing"),
      t,
      getEventName: () => eventData?.event?.event_name,
      getEventTimezone: () => eventData?.event?.timezone,
      getLanguage: () => language,
      getHousehold: () => {
        if (!photosEnabled()) return null;
        const household = invitation?.household;
        if (household?.id) return household;
        return previewTarget === "sample" && household ? { ...household, id: "sample" } : null;
      },
    });
    if (previewTarget) photoStore?.activatePreview(previewTarget);
    else photoStore?.activateInvitation(code, invitation?.household?.id);
  }
  function invitationLanguageStorageKey() {
    const householdId = invitation?.household?.id;
    return householdId ? "rsvp-guest-language:" + householdId : null;
  }
  function savedInvitationLanguage() {
    const key = invitationLanguageStorageKey();
    if (!key) return null;
    if (guestLanguageChoice?.key === key) return guestLanguageChoice.language;
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }
  let guestStatusTimer = null,
    rsvpValidationInStatus = false;
  let pendingVisit = null,
    visitSending = false,
    visitRetryTimer = null;
  const visitSessionId = previewTarget ? null : R.randomId();
  async function acknowledgeVisibleVisit() {
    if (previewTarget || !pendingVisit || pendingVisit.attempts >= 3 || visitSending || document.visibilityState !== "visible" || document.prerendering || $("invitationCard").classList.contains("hidden")) return;
    const visit = pendingVisit;
    visitSending = true;
    try {
      const { error } = await R.guestRpc("acknowledge_household_visit", {
        p_code: visit.code,
        p_receipt_id: visit.receipt.id,
        p_session_id: visit.receipt.sessionId,
      });
      if (!error && pendingVisit === visit) pendingVisit = null;
    } catch (_) { /* Analytics failures never become guest-page errors. */ }
    finally {
      visitSending = false;
      if (pendingVisit === visit && ++visit.attempts < 3)
        visitRetryTimer = setTimeout(acknowledgeVisibleVisit, 3000);
    }
  }
  function queueRenderedVisit(receipt, inviteCode) {
    if (previewTarget || !receipt?.id || receipt.sessionId !== visitSessionId) return;
    pendingVisit = { receipt, code: inviteCode, attempts: 0 };
    clearTimeout(visitRetryTimer);
    // Wait for the rendered invitation to reach a frame; visibility/prerender
    // changes re-check the same receipt without creating another visit.
    requestAnimationFrame(() => requestAnimationFrame(acknowledgeVisibleVisit));
  }
  function status(s, type = "info") {
    clearTimeout(guestStatusTimer);
    guestStatusTimer = null;
    rsvpValidationInStatus = false;
    preserveFoodViewport(() => {
      const visible = R.showStatus("guestStatus", s, type);
      if (visible && window.RSVP_NOTIFICATIONS?.autoDismissGuest())
        guestStatusTimer = setTimeout(() => status(""), 5000);
    });
  }
  function clearRsvpValidation() {
    const validation = $("rsvpValidation"), next = $("rsvpNext");
    if (validation.parentNode !== next.parentNode) next.before(validation);
    $("rsvpRows").querySelector('[aria-describedby="rsvpValidation"]')?.removeAttribute("aria-describedby");
    R.showStatus(validation, "");
    if (rsvpValidationInStatus) status("");
  }
  function rsvpClosed() {
    return invitation?.household?.can_submit_rsvp === false;
  }
  function canAnswer(link) {
    return link.requires_rsvp && !link.rsvp_locked && link.can_submit_rsvp !== false;
  }
  function canReviewRsvp() {
    return invitation?.household?.rsvp_state !== "locked" && !rsvpClosed() &&
      !!invitation?.invitations?.some(canAnswer);
  }
  function canDeferSessions() {
    if (!invitation?.household?.independent_rsvp || !canReviewRsvp()) return false;
    const open = invitation.invitations.filter(canAnswer);
    return open.some(link => link.session_id !== open[0].session_id);
  }
  function rsvpInputName({ guest_id, session_id }) {
    return "reply_" + guest_id + "_" + session_id;
  }
  function selectedRsvpAnswers() {
    return new Map(Array.from(
      $("rsvpRows").querySelectorAll("input[type=radio]:checked"),
      (input) => [input.name, input.value],
    ));
  }
  function currentRsvpResponse() {
    const answers = canReviewRsvp() ? selectedRsvpAnswers() : null;
    return link => answers && canAnswer(link) ? answers.get(rsvpInputName(link)) : link.response;
  }
  function allInvitationsDeclined(sessionIds) {
    let links = invitation?.invitations;
    if (sessionIds?.length) links = links?.filter(link => sessionIds.includes(link.session_id));
    if (!links?.length) return false;
    const response = currentRsvpResponse();
    // An invitation without an RSVP question leaves attendance unknown.
    return links.every(link => link.requires_rsvp && response(link) === "declined");
  }
  function declinedFood(menu) {
    return allInvitationsDeclined(menu.session_id ? [menu.session_id] : menu.session_ids);
  }
  function hasClaims(menu) {
    return !!(menu.confirmed || menu.claims?.length);
  }
  function visibleFoodMenus() {
    if (!foodState) return [];
    return (foodState.menus || [foodState]).filter(menu => hasClaims(menu) || !declinedFood(menu));
  }
  function combinedResponseAvailable(allDeclined = allInvitationsDeclined()) {
    // The combined RSVP endpoint is only for the single event-wide question.
    return canReviewRsvp() && foodState != null && !foodState.menus &&
      !foodState.closed && foodState.interest == null &&
      !(allDeclined && (foodState.has_commitments || hasClaims(foodState)));
  }
  function returningForFood(menu = foodState) {
    return invitation?.household?.rsvp_state === "locked" &&
      menu?.stage === "selection" && menu.interest === true;
  }
  function foodInterestLabel(value) {
    return t(value ? "interface.messages.food_interest_yes" : "interface.messages.food_interest_no");
  }
  function measureResponseFooter() {
    const viewport = window.visualViewport;
    const editing = document.activeElement?.matches('textarea, input[type="text"], input[type="number"]');
    const keyboardInset = editing && viewport?.scale === 1
      ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
      : 0;
    document.documentElement.style.setProperty("--guest-response-keyboard-inset", keyboardInset + "px");
    const height = $("guestResponseFooter").offsetHeight;
    if (height) document.documentElement.style.setProperty("--guest-response-footer-height", height + "px");
  }
  function placeResponseButtons() {
    const mobile = narrowResponseScreen.matches;
    const footer = $("guestFixedResponseActions");
    const host = mobile ? footer : $("rsvpReviewAction");
    const actions = mobile ? ["editRsvp", "confirmRsvp"] : ["confirmRsvp", "editRsvp"];
    const focused = document.activeElement;
    // Review stays pinned. Only the confirmation controls move on phones.
    for (const id of actions) {
      const button = $(id);
      if (button.parentNode !== host) host.append(button);
    }
    const showFooter = !!footer.querySelector("button:not(.hidden)");
    $("guestResponseFooter").classList.toggle("hidden", !showFooter);
    document.documentElement.classList.toggle("has-guest-response-footer", showFooter);
    if (showFooter) measureResponseFooter();
    if (actions.includes(focused?.id) && !focused.classList.contains("hidden"))
      focused.focus({ preventScroll: true });
  }
  function completedResponseSummary(id) {
    const disclosure = $(id);
    return disclosure.classList.contains("hidden") ? null : disclosure.querySelector("summary");
  }
  function placeCompletedResponse(id, panel, anchor, completed) {
    const disclosure = $(id), summary = disclosure.querySelector("summary");
    if ((panel.parentNode === disclosure) !== completed) {
      // Keep the existing panel and controls when a response changes state.
      const focused = document.activeElement;
      const focusSummary = completed && panel.contains(focused);
      const restorePanel = !completed && focused === summary;
      disclosure.open = false;
      disclosure.classList.toggle("hidden", !completed);
      if (completed) disclosure.append(panel);
      else anchor.after(panel);
      if (focusSummary) summary.focus({ preventScroll: true });
      else if (panel.contains(focused)) focused.focus({ preventScroll: true });
      else if (restorePanel && !panel.classList.contains("hidden")) {
        panel.tabIndex = -1;
        panel.focus({ preventScroll: true });
      }
    }
    return completed ? summary : null;
  }
  function savedAnswerRow(name, value) {
    const row = R.dom("span", { class: "guest-answer-row" });
    const check = R.dom("span", { class: "guest-completed-check" }, "✓");
    check.setAttribute("aria-hidden", "true");
    row.append(check, R.dom("span", { class: "guest-answer-name" }, name),
      R.dom("span", { class: "guest-answer-value" }, value));
    return row;
  }
  function showSavedAnswers(summary, answers, progress = "", named = answers.length > 1) {
    const status = summary.querySelector(".guest-completed-status");
    summary.querySelector(":scope > .guest-completed-check").classList.toggle("hidden", named || answers.length !== 1);
    status.classList.toggle("guest-answer-list", named);
    if (named)
      status.replaceChildren(...answers.map(({ name, value }) => savedAnswerRow(name, value)));
    else status.textContent = answers[0]?.value ?? progress;
    if (answers.length) {
      const title = summary.querySelector(".guest-completed-label").textContent;
      const replies = answers.map(({ name, value }) => named ? name + ", " + value : value);
      summary.setAttribute("aria-label", [title, t("Saved"), ...replies].join(" · "));
    } else summary.removeAttribute("aria-label");
  }
  function savedFoodAnswer(menu) {
    // A Yes still needs a dish when the organizer opens food selection.
    const yes = menu.confirmed === true || (menu.stage === "interest" && menu.interest === true);
    const no = menu.interest === false && !menu.has_commitments && !hasClaims(menu);
    if (!yes && !no) return null;
    const answer = foodInterestLabel(yes).trim();
    return /[.!?…]$/.test(answer) ? answer : answer + ".";
  }
  function completedFoodAnswers(menus) {
    const answers = [];
    for (const menu of menus) {
      const value = savedFoodAnswer(menu);
      if (!value) return null;
      const view = foodState.menus ? sessionFood.get(menu.session_id || "shared") : eventFood;
      if (!view) return null;
      answers.push({ name: view.sessionNames || view.menuName, order: view.order, value });
    }
    return answers.sort((a, b) => a.order - b.order);
  }
  function renderCompletedResponses(foldRsvp, foodAnswers) {
    const card = $("invitationCard"), venues = $("guestAttendingVenues");
    card.classList.toggle("guest-invitation-complete", foldRsvp);
    const stay = $("guestAccommodation"), completed = $("guestCompletedResponses");
    const nested = !!accommodation?.inInvitation();
    const container = nested ? completed : $("accommodationStep");
    if (stay.parentElement !== container) {
      const focused = stay.contains(document.activeElement) ? document.activeElement : null;
      if (nested) completed.append(stay);
      else container.prepend(stay);
      focused?.focus({ preventScroll: true });
    }
    completed.classList.toggle("hidden", !foldRsvp && !foodAnswers && !(nested && !reviewResponses));
    const venue = placeCompletedResponse("guestCompletedVenue", venues, $("rsvpForm"),
      foldRsvp && venues.childElementCount > 0);
    if (venue) venue.querySelector(".guest-completed-label").textContent = t("Venue");
    placeCompletedResponse("guestCompletedRsvp", $("rsvpReview"), $("rsvpEditor"), foldRsvp);
    const food = placeCompletedResponse("guestCompletedFood", $("foodCard"), card, !!foodAnswers);
    if (food) {
      food.querySelector(".guest-completed-label").textContent = t("Food");
      showSavedAnswers(food, foodAnswers, "", !!foodAnswers[0]?.name);
    }
  }
  // An empty RSVP list means only Accommodation is being reviewed.
  function stayOnlyReview() {
    return reviewResponses?.length === 0;
  }
  function renderResponseActions() {
    const allDeclined = allInvitationsDeclined();
    const combined = combinedResponseAvailable(allDeclined);
    const checking = foodAccess !== "resolved";
    const reviewing = !!reviewResponses;
    const editing = canReviewRsvp() && !reviewing;
    const hasStay = reviewing ? reviewStays.length > 0 : !!accommodation?.drafts().length;
    const showStay = !reviewing && accommodation?.visible() && !accommodation.inInvitation();
    const multiple = combined || hasStay;
    const canProceed = !reviewing && (editing ? !checking : hasStay);
    const menus = visibleFoodMenus();
    const showFood = menus.length > 0 && reviewFoodInterest === undefined;
    const collapseCompleted = !!invitation && eventData?.event?.collapse_completed_responses === true;
    const foldRsvp = collapseCompleted && !stayOnlyReview() && invitation.household?.rsvp_state === "locked";
    const foodAnswers = collapseCompleted && showFood ? completedFoodAnswers(menus) : null;
    const showFoodStep = showFood && !foodAnswers && menus.some(menu => !menu.closed && !declinedFood(menu));
    const returning = returningForFood();
    const reviewTitle = $("rsvpReviewTitle");
    const sharedReview = reviewStays.length > 0 || reviewFoodInterest !== undefined;
    reviewTitle.textContent = t(sharedReview ? "interface.messages.review_responses" :
      returning ? "interface.messages.your_rsvp" : "Review RSVP");
    reviewTitle.classList.toggle("hidden", !returning && !sharedReview);
    $("rsvpReviewHelp").classList.toggle("hidden", stayOnlyReview() || (returning && !combinedResponseSaved));
    $("saveRsvp").classList.toggle("hidden", !canProceed || multiple);
    $("reviewResponses").classList.toggle("hidden", !canProceed || !multiple);
    $("confirmRsvp").classList.toggle("hidden", !reviewing);
    $("editRsvp").classList.toggle("hidden", !reviewing);
    $("rsvpCommentPanel").classList.toggle("hidden", !editing);
    $("accommodationStep").classList.toggle("hidden", !showStay);
    $("guestAccommodation").hidden = reviewing;
    const next = showStay ? "accommodationStep" : "rsvpCommentPanel";
    const nextLabel = t(showStay ? "Accommodation" : "interface.messages.go_to_response_actions");
    $("rsvpNext").classList.toggle("hidden", !editing || !canProceed);
    $("rsvpNext").setAttribute("aria-label", showFoodStep ? t("interface.messages.go_to_food_coordination") : nextLabel);
    $("rsvpNext").setAttribute("aria-controls", showFoodStep ? "foodCard" : next);
    $("foodNext").classList.toggle("hidden", !editing || !canProceed || !showFoodStep);
    $("foodNext").setAttribute("aria-label", nextLabel);
    $("foodNext").setAttribute("aria-controls", next);
    $("accommodationNext").classList.toggle("hidden", !editing || !canProceed);
    $("accommodationNext").setAttribute("aria-label", t("interface.messages.go_to_response_actions"));
    $("responseFoodCheck").classList.toggle("hidden", reviewing || !checking);
    $("retryResponseFood").classList.toggle("hidden", foodAccess !== "failed");
    $("responseFoodStatus").classList.toggle("hidden", !checking);
    $("responseFoodStatus").textContent = checking
      ? t(foodAccess === "failed" ? "offline" : "interface.messages.loading_event_data")
      : "";
    $("foodCard").classList.toggle("hidden", !showFood || (stayOnlyReview() && !foodAnswers));
    if (!combined || allDeclined) R.showStatus("foodResponseValidation", "");
    placeResponseButtons();
    renderCompletedResponses(foldRsvp, foodAnswers);
  }
  async function setLanguage(lang, save = false) {
    const change = ++languageChange;
    language = window.RSVP_I18N.enabled(lang)
      ? lang
      : window.RSVP_I18N.defaultLanguage;
    if (save && code) {
      const key = invitationLanguageStorageKey();
      if (key) {
        guestLanguageChoice = { key, language };
        try {
          localStorage.setItem(key, language);
        } catch (_) { /* The current invitation still keeps its language choice. */ }
      }
    }
    await window.RSVP_I18N.setLanguage(language, false);
    if (change !== languageChange) return;
    document.querySelectorAll("[data-language]").forEach((b) => {
      b.classList.toggle("selected", b.dataset.language === language);
      b.setAttribute("aria-pressed", String(b.dataset.language === language));
    });
    $("invitationDescription").textContent = t("welcome");
    $("codeCard").querySelector("h2").textContent = t("enter");
    $("codeCard").querySelector("p").textContent = t("codeHelp");
    $("codeForm").querySelector("button").textContent = t("open");
    const samplePreview = $("guestPreviewSample");
    if (samplePreview) samplePreview.textContent = t("interface.messages.guest_preview_sample");
    $("saveRsvp").textContent = t("Review RSVP");
    $("reviewResponses").textContent = t("interface.messages.review_responses");
    $("retryResponseFood").textContent = t("interface.messages.retry_food_access");
    $("foodInterestPreviewTitle").textContent = t("interface.messages.food_interest_question");
    $("confirmFood").textContent = t("interface.messages.food_review");
    $("foodCard").querySelector("h2").textContent = t("food");
    $("foodCard").querySelector("p").textContent = t("foodHelp");
    $("rsvpCommentLabel").textContent = t("interface.messages.rsvp_comment");
    $("rsvpCommentHelp").textContent = t(
      "Dietary requirements or anything else we should know.",
    );
    $("rsvpCommentPreviewLabel").textContent = t("interface.messages.rsvp_comment");
    $("rsvpReviewTitle").textContent = t("Review RSVP");
    $("rsvpReviewHelp").textContent = t(
      "Check the answers for each guest and session. Confirming locks the RSVP.",
    );
    $("confirmRsvp").textContent = t("Confirm RSVP");
    $("editRsvp").textContent = t("Back to edit");
    const answers = selectedRsvpAnswers();
    renderEvent();
    if (invitation) renderInvitation(answers);
  }
  function translated(key, legacy = {}, last = "") {
    return (
      window.RSVP_I18N.resolve(
        { ...legacy, ...contentTranslations.get(key) },
        language,
      ) || last
    );
  }
  function renderGuestBackground(background) {
    const old = $("guestPhotoBackdrop");
    if (
      !background ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(background.image || "")
    ) {
      old?.remove();
      document.body.classList.remove("guest-photo");
      return;
    }
    const crop = background.crop || {},
      numbers = ["x", "y", "width", "height", "sourceWidth", "sourceHeight"];
    if (
      !numbers.every((key) => Number.isFinite(crop[key]) && crop[key] >= 0) ||
      !crop.width ||
      !crop.height ||
      crop.x + crop.width > crop.sourceWidth ||
      crop.y + crop.height > crop.sourceHeight
    )
      return;
    const signature = background.image + JSON.stringify(crop);
    if (old?.dataset.photoSignature === signature) return;
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      crop.width +
      '" height="' +
      crop.height +
      '" viewBox="' +
      [crop.x, crop.y, crop.width, crop.height].join(" ") +
      '"><image width="' +
      crop.sourceWidth +
      '" height="' +
      crop.sourceHeight +
      '" href="' +
      background.image +
      '"/></svg>';
    const layer = old || R.dom("div", { id: "guestPhotoBackdrop" });
    layer.setAttribute("aria-hidden", "true");
    layer.dataset.photoSignature = signature;
    layer.style.backgroundImage =
      'url("data:image/svg+xml;base64,' + btoa(svg) + '")';
    if (!old) document.body.prepend(layer);
    document.body.classList.add("guest-photo");
  }
  function wording(text, binding = {}, menu, zone) {
    const P = window.RSVP_PLACEHOLDERS;
    if (!text || !P) return text || "";
    // The guest payload keeps the headline in content and translated rows in translations.
    const resolved = P.context({
      ...eventData, content: eventData.translations,
      guests: invitation?.guests || [],
      invitations: invitation?.invitations || [],
      responses: invitation?.responses || [],
    }, { household: invitation?.household, language, ...binding });
    if (menu) {
      Object.assign(resolved.values, foodDates(menu));
      resolved.options.timezone = zone;
    }
    if (code) resolved.values.invitation_link = R.invitationURL(code);
    try { const result = P.fill(text, resolved.values, resolved.options); return P.unresolved(result) ? window.RSVP_I18N.t("Details will follow.") : result; } catch (_) { return window.RSVP_I18N.t("Details will follow."); }
  }
  function renderEvent() {
    const event = window.RSVP_GUEST_INTERFACE.effective(eventData?.event, undefined, window.RSVP_I18N.languages);
    if (!eventData?.event) return;
    window.RSVP_NOTIFICATIONS.configure(
      "guest",
      event.notification_preferences?.guest,
    );
    document.body.dataset.guestNameLayout = event.guest_name_layout;
    renderGuestBackground(event.guest_background);
    window.RSVP_GUEST_DESIGN?.configure(event.guest_design);
    window.RSVP_THEME?.configureGuest({
      showToggle: event.guest_theme_toggle !== false,
      defaultTheme: event.guest_theme_default || "dark",
    });
    const name =
      event.event_name || window.RSVP_I18N.t("interface.messages.your_event_2");
    $("guestEventName").textContent = name;
    document.title =
      name + " | " + window.RSVP_I18N.t("interface.messages.invitation");
    const headline = window.RSVP_I18N.resolve(eventData.content || {}, language);
    $("welcomeMessage").textContent = headline ? wording(headline) : name;
  }
  matchMedia(window.RSVP_GUEST_INTERFACE.viewportQuery).addEventListener("change", () => {
    if (!eventData?.event) return;
    renderEvent();
    for (const node of document.querySelectorAll("[data-guest-name-id]")) {
      const guest = invitation?.guests?.find(g => g.id === node.dataset.guestNameId);
      if (guest) {
        node.replaceChildren(...guestNameNode(guest).childNodes);
        node.closest("fieldset.rsvp-guest")?.setAttribute("aria-label", guestName(guest));
      }
    }
  });
  function sessionLabel(session) {
    return translated("session:" + session.id + ":name", {}, session.name);
  }
  function orderedInvitationGuests() {
    return R.orderedGuests(invitation?.guests);
  }
  function fullSessionDates() {
    return {
      singleDay: false,
      day: new Intl.DateTimeFormat(window.RSVP_I18N.locale(), { timeZone: "UTC", dateStyle: "full" }),
    };
  }
  function invitationSchedule() {
    const items = [], ordered = orderedInvitationGuests();
    for (const session of eventData?.sessions || []) {
      const guests = ordered
        .map((guest) => [
          guest,
          invitation.invitations?.find(
            (link) =>
              link.guest_id === guest.id && link.session_id === session.id,
          ),
        ])
        .filter(([, link]) => link);
      if (!guests.length) continue;
      const venue = eventData?.locations?.find(
        (item) => item.id === session.location_id,
      );
      const zone = venue?.timezone || eventData.event?.timezone || "UTC";
      const start = R.zonedInput(session.starts_at, zone),
        end = R.zonedInput(session.ends_at, zone);
      items.push({
        session, guests, venue, start, end,
        first: (start || end).slice(0, 10),
        last: (end || start).slice(0, 10),
      });
    }
    // Without a Venue summary, confirmed session details carry their own dates.
    if (invitation.household?.rsvp_state === "locked" &&
        (eventData.event?.collapse_completed_responses !== true || allInvitationsDeclined()))
      return { items, headline: "", ...fullSessionDates() };
    // Compare venue-local calendar days in UTC so daylight saving changes
    // cannot turn adjacent dates into a gap. Keep the organizer's card order.
    const dated = items.filter((item) => item.first)
      .sort((a, b) => a.first.localeCompare(b.first));
    const first = dated[0]?.first;
    let last = first, contiguous = !!first && dated.length === items.length;
    for (const item of dated) {
      if (Date.parse(item.first) - Date.parse(last) > 86_400_000) contiguous = false;
      if (item.last > last) last = item.last;
    }
    const singleDay = contiguous && first === last;
    const locale = window.RSVP_I18N.locale();
    let headline = "";
    if (singleDay) {
      headline = R.formatDate(first, language, "UTC", { dateStyle: "full" });
    } else if (contiguous) {
      const dates = new Intl.DateTimeFormat(locale, {
        timeZone: "UTC", day: "numeric", month: "long", year: "numeric",
      });
      headline = dates.formatRange
        ? dates.formatRange(new Date(first), new Date(last))
        : dates.format(new Date(first)) + " – " + dates.format(new Date(last));
    }
    const day = new Intl.DateTimeFormat(locale, {
      timeZone: "UTC", weekday: "long", day: "numeric", month: "long",
      year: !contiguous || first.slice(0, 4) !== last.slice(0, 4) ? "numeric" : undefined,
    });
    return { items, headline, singleDay, day };
  }
  const clockPath = "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2";
  function sessionIcon(pathData) {
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", pathData);
    icon.append(path);
    return icon;
  }
  function appendSessionWhen(host, { start, end, first, last }, schedule, tag = "p") {
    if (!first) return;
    const overnight = first !== last;
    const day = (value) => schedule.day.format(new Date(value));
    const clock = (value) => R.formatClock(value.slice(11), language);
    const from = overnight ? day(first) + " · " + clock(start) : clock(start || end);
    const to = overnight ? day(last) + " · " + clock(end) : start && end && clock(end);
    const when = R.dom(tag, { class: "guest-session-when" });
    const parts = R.dom("span");
    const icon = sessionIcon(schedule.singleDay
      ? clockPath
      : "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01");
    if (overnight) when.classList.add("guest-session-overnight");
    else if (!schedule.singleDay) {
      const date = R.dom("time", { class: "guest-session-date" }, day(first));
      date.dateTime = first;
      parts.append(date, R.dom("span", { class: "guest-session-separator" }, " · "));
    }
    const time = R.dom("span", { class: "guest-session-time" },
      to ? from + (overnight ? " – " : "–") + to : from);
    time.setAttribute("role", "group");
    time.setAttribute("aria-label", to
      ? t("interface.messages.venue_time_range", { start: from, end: to })
      : t("interface.messages.venue_time", { time: from }));
    parts.append(time);
    when.append(icon, parts);
    host.append(when);
  }
  function guestTitle(guest) {
    const settings = window.RSVP_GUEST_INTERFACE.effective(eventData?.event, undefined, window.RSVP_I18N.languages);
    const names = window.RSVP_GUEST_NAMES;
    const show = guest?.name_display_overrides?.show_titles ?? names.showTitle(settings, language);
    return show ? names.courtesyTitle(guest?.courtesy_title, language) : "";
  }
  function guestLastName(guest) {
    return window.RSVP_GUEST_NAMES.lastName(guest, invitation, window.RSVP_GUEST_INTERFACE.effective(eventData?.event));
  }
  function guestName(guest) {
    return [guestTitle(guest), guest?.first_name, guestLastName(guest)].filter(Boolean).join(" ") || t("interface.messages.guest");
  }
  function guestNameNode(guest, tag = "span", attrs = {}) {
    const name = R.dom(tag, attrs);
    name.dataset.guestNameId = guest.id;
    const title = guestTitle(guest);
    if (title) name.append(R.dom("span", { class: "guest-courtesy-title" }, title + " "));
    name.append(document.createTextNode([guest?.first_name, guestLastName(guest)].filter(Boolean).join(" ") || t("interface.messages.guest")));
    return name;
  }
  function appendSessionDescription(card, session, venue) {
    const binding = { venueId: venue?.id, sessionId: session.id };
    const description = translated(
      "session:" + session.id + ":description",
      {},
      session.description,
    );
    if (description)
      card.append(
        R.dom("p", { class: "session-description" }, wording(description, binding)),
      );
  }
  function appendSessionDetails(card, session, venue, showDescription) {
    const venueName = translated("venue:" + venue?.id + ":name", { en: venue?.name });
    const notes = translated("venue:" + venue?.id + ":notes", { en: venue?.notes });
    const detailRow = R.dom("div", { class: "guest-session-details" }),
      details = R.dom("p", {
        class: "micro session-venue session-venue-lines",
      });
    if (venueName) details.append(R.dom("span", { class: "venue-name" }, venueName));
    const address = (venue?.address || "").trim();
    for (const part of address
      .replace(/,?\s+(?=\d{3,6}\s+[^\d\s])/, "\n")
      .split(/\r?\n/)
      .map((part) => part.trim())
      .filter(Boolean))
      details.append(R.dom("span", {}, part));
    if (details.childElementCount) {
      detailRow.append(
        sessionIcon("M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z"),
        details,
      );
      card.append(detailRow);
    }
    if (venue?.map_url) {
      try {
        const url = new URL(venue.map_url);
        if (url.protocol === "https:") {
          const map = R.dom(
            "a",
            { class: "quiet-link guest-map-link" },
            t("interface.messages.map_directions"),
          );
          map.href = url.href;
          map.target = "_blank";
          map.rel = "noopener noreferrer";
          const tile = R.dom("div", { class: "guest-mini-map" }),
            thumbnail = R.dom("a", {
              class: "guest-map-thumbnail",
              href: url.href,
              target: "_blank",
              rel: "noopener noreferrer",
              "aria-label":
                t("interface.messages.map_directions") + " · " + venueName,
            });
          const frame = R.dom("iframe", {
            title: t("interface.messages.map_directions") + " · " + venueName,
            loading: "lazy",
            referrerpolicy: "no-referrer",
            tabindex: "-1",
            "aria-hidden": "true",
          });
          thumbnail.href = url.href;
          thumbnail.target = "_blank";
          thumbnail.rel = "noopener noreferrer";
          thumbnail.setAttribute(
            "aria-label",
            t("interface.messages.map_directions") + " · " + venueName,
          );
          frame.loading = "lazy";
          frame.referrerPolicy = "no-referrer";
          frame.tabIndex = -1;
          frame.setAttribute("aria-hidden", "true");
          frame.src =
            "https://maps.google.com/maps?q=" +
            encodeURIComponent(
              [venue.name, venue.address].filter(Boolean).join(", "),
            ) +
            "&z=15&output=embed";
          thumbnail.append(frame);
          tile.append(thumbnail, map);
          card.append(tile);
        }
      } catch (_) {}
    }
    if (showDescription) appendSessionDescription(card, session, venue);
    if (notes) card.append(R.dom("p", { class: "micro" },
      wording(notes, { venueId: venue?.id, sessionId: session.id })));
  }
  function appendRsvpWindow(card, { guests, venue }) {
    const replies = guests.map(([, link]) => link).filter(link => link.requires_rsvp);
    if (!replies.length) return;
    const header = R.dom("div", { class: "guest-session-answer" });
    card.append(header);
    // A later invitation can leave some guests in a session with saved answers.
    const pending = replies.find(canAnswer) || replies.find(link => !link.rsvp_locked);
    if (!pending) {
      const saved = R.dom("h4", { class: "guest-session-saved" });
      saved.append(sessionIcon("M4 12l5 5L20 6"), t("interface.messages.guest_rsvp_confirmed"));
      header.append(saved);
      return;
    }
    const closed = rsvpClosed() || !canAnswer(pending);
    header.append(R.dom("h4", {}, t(closed ? "interface.messages.rsvp_responses_closed" : "who")));
    // Use the server's effective cutoff, including extensions. The zone label
    // must describe that instant, even if the event falls in another DST period.
    if (pending.rsvp_deadline) {
      const zone = venue?.timezone || eventData.event?.timezone || "UTC";
      const deadline = pending.rsvp_deadline;
      const shortZone = new Intl.DateTimeFormat(window.RSVP_I18N.locale(), {
        timeZone: zone, timeZoneName: "short",
      }).formatToParts(new Date(deadline)).find(part => part.type === "timeZoneName")?.value;
      const stamp = R.dom("time", { title: zone },
        R.formatDate(deadline, language, zone) + "\u00a0" + (shortZone || zone));
      stamp.dateTime = deadline;
      const note = R.dom("span", { class: "guest-session-rsvp" });
      const label = R.dom("span", {}, t("RSVP by") + " ");
      label.append(stamp);
      note.append(sessionIcon(clockPath), label);
      header.append(note);
    } else if (!closed && invitation.household.independent_rsvp) {
      header.append(R.dom("span", { class: "guest-session-rsvp" }, t("No deadline")));
    }
  }
  function appendReplyLater(card) {
    const choices = [...card.querySelectorAll("input[type=radio]:enabled")];
    if (!choices.length) return;
    const later = R.dom("button", { class: "btn secondary guest-reply-later", type: "button" },
      t("interface.messages.guest_session_reply_later"));
    const update = () => later.classList.toggle("hidden", !choices.some(choice => choice.checked));
    card.addEventListener("change", update);
    later.addEventListener("click", () => {
      for (const choice of choices) choice.checked = false;
      choices[0].dispatchEvent(new Event("change", { bubbles: true }));
      choices[0].focus({ preventScroll: true });
    });
    update();
    card.append(later);
  }
  function renderSessionProgress(schedule) {
    const host = $("sessionProgress");
    const sessions = schedule.items.map(({ session, guests }) => ({
      session, links: guests.map(([, link]) => link).filter(link => link.requires_rsvp),
    })).filter(({ links }) => links.length);
    const saved = link => link.rsvp_locked && ["attending", "declined"].includes(link.response);
    const partial = invitation.household.rsvp_state !== "locked" &&
      sessions.some(({ links }) => links.some(saved)) && sessions.some(({ links }) => links.some(link => !saved(link)));
    host.replaceChildren();
    host.hidden = !partial;
    if (!partial) return;
    const list = R.dom("ul");
    for (const { session, links } of sessions) {
      const done = links.every(saved);
      const open = !rsvpClosed() && links.some(canAnswer);
      const row = R.dom("li");
      const state = R.dom("strong", { class: done ? "guest-session-saved" : "" });
      if (done) state.append(sessionIcon("M4 12l5 5L20 6"));
      state.append(t(done ? "interface.messages.saved_status" : open
        ? "interface.messages.session_needs_answer" : "interface.messages.rsvp_responses_closed"));
      row.append(R.dom("span", {}, sessionLabel(session)), state);
      list.append(row);
    }
    host.append(R.dom("h3", { id: "sessionProgressTitle" }, t("interface.messages.your_rsvp")), list);
    if (!canReviewRsvp()) return;
    const next = R.dom("button", { type: "button", class: "btn secondary" },
      t("interface.messages.session_next_question"));
    next.setAttribute("aria-controls", "rsvpRows");
    next.addEventListener("click", () => {
      // An unanswered guest can be in the middle of a session after an invitation changes.
      const groups = [...$("rsvpRows").querySelectorAll("fieldset")];
      const unanswered = groups.find(group => group.querySelector("input:enabled") && !group.querySelector(":checked"));
      const input = unanswered?.querySelector("input:enabled") || $("rsvpRows").querySelector("input:enabled");
      if (input) focusGuestResponsePanel(input.closest(".rsvp-session"), input);
    });
    host.append(next);
  }
  function renderInvitation(answers = new Map()) {
    const h = invitation.household || {},
      locked = h.rsvp_state === "locked",
      defer = canDeferSessions(),
      schedule = invitationSchedule();
    $("eventDate").textContent = locked ? "" : schedule.headline;
    $("eventDate").classList.toggle("hidden", locked || !schedule.headline);
    // Leaving this page can discard the invitation once the URL loses its code.
    $("guestBrand").removeAttribute("href");
    clearRsvpValidation();
    $("rsvpComment").value = rsvpCommentDraft;
    $("rsvpComment").disabled = locked || rsvpClosed() || rsvpSubmitting;
    $("householdName").textContent =
      R.householdName(h) || t(previewTarget === "sample" ? "Sample household" : "dear");
    $("invitationCard").classList.remove("hidden");
    const attendingVenues = $("guestAttendingVenues"),
      venueDates = $("guestCompletedVenue").querySelector(".guest-completed-status"),
      rows = $("rsvpRows"),
      guestHost = $("householdGuestHost");
    // The collapsed Venue row needs complete dates even on a single-day invitation.
    const venueSchedule = locked && eventData.event?.collapse_completed_responses === true && fullSessionDates();
    attendingVenues.replaceChildren();
    venueDates.replaceChildren();
    rows.before(guestHost);
    rows.replaceChildren();
    let answerCount = 0;
    for (const item of schedule.items) {
      const { session, guests, venue } = item;
      const card = R.dom("section", { class: "guest-response rsvp-session" });
      const heading = R.dom("div", { class: "guest-session-heading" });
      heading.append(R.dom("h3", {}, sessionLabel(session)));
      appendSessionWhen(heading, item, schedule);
      card.append(heading);
      if (locked && guests.some(([, link]) => !link.requires_rsvp || link.response === "attending")) {
        if (venueSchedule) {
          if (item.first) appendSessionWhen(venueDates, item, venueSchedule, "span");
          else venueDates.append(R.dom("span", {}, sessionLabel(session)));
        }
        const venueCard = R.dom("section", { class: "guest-response guest-confirmed-session" });
        venueCard.append(heading.cloneNode(true));
        appendSessionDetails(venueCard, session, venue, false);
        attendingVenues.append(venueCard);
      } else if (!locked) {
        appendSessionDetails(card, session, venue, true);
        appendRsvpWindow(card, item);
      }
      const groups = [];
      for (const [guest, link] of guests) {
        if (!link.requires_rsvp) {
          card.append(
            guestNameNode(guest, "p", { class: "rsvp-guest small" }),
          );
          continue;
        }
        const fieldset = R.dom("fieldset", { class: "rsvp-guest rsvp-inline" });
        fieldset.setAttribute("aria-label", guestName(guest));
        const personRow = R.dom("div", { class: "rsvp-person-row" });
        personRow.append(
          guestNameNode(guest, "span", { class: "rsvp-person-name", "aria-hidden": "true" }),
        );
        const options = R.dom("div", { class: "response-options" }),
          group = [];
        const name = rsvpInputName(link);
        for (const value of ["attending", "declined"]) {
          const label = R.dom("label", { class: "radio-pill" });
          const input = R.dom("input", {
            type: "radio",
            name,
            value,
            disabled: locked || rsvpClosed() || !canAnswer(link),
          });
          input.setAttribute("form", "rsvpForm");
          input.dataset.guestId = guest.id;
          input.dataset.sessionId = session.id;
          input.checked =
            (input.disabled ? link.response : (answers.get(name) ?? link.response)) ===
            value;
          group.push(input);
          label.append(input, document.createTextNode(" " + t(value)));
          options.append(label);
        }
        personRow.append(options);
        fieldset.append(personRow);
        card.append(fieldset);
        groups.push(group);
      }
      answerCount += groups.length;
      if (defer) appendReplyLater(card);
      rows.append(card);
    }
    attendingVenues.classList.toggle("hidden", !attendingVenues.childElementCount);
    if (!answerCount) rows.append(R.dom("p", { class: "muted" }, t("all")));
    const hint = $("rsvpHint");
    if (defer) rows.before(hint);
    else $("rsvpNext").parentElement.prepend(hint);
    hint.textContent = defer ? t("interface.messages.guest_session_rsvp_hint") : "";
    hint.classList.toggle("hidden", !defer);
    const cards = rows.querySelectorAll(".rsvp-session");
    (cards[cards.length - 1] || rows).append(guestHost);
    renderHouseholdGuestForm();
    renderSessionProgress(schedule);
    accommodation?.render(invitation, eventData.event, schedule.items);
    renderRsvpReview(schedule);
    if (photosEnabled()) photoSharing?.render();
  }
  function renderHouseholdGuestForm() {
    const host = $("householdGuestHost");
    host.replaceChildren();
    if (invitation?.household?.rsvp_state === "locked" || reviewResponses)
      return;
    if (invitation?.household?.has_partial_rsvp || rsvpClosed() ||
        (!previewTarget && !invitation?.household?.can_add_guests)) return;
    const details = R.dom("details", { class: "guest-add-person" });
    details.append(R.dom("summary", {}, t("interface.messages.add_companion")));
    const form = R.dom("form", { class: "form-grid" });
    const first = R.dom("input"),
      last = R.dom("input"),
      child = R.dom("input", { type: "checkbox" });
    first.required = true;
    first.maxLength = 120;
    last.maxLength = 120;
    first.autocomplete = "given-name";
    last.autocomplete = "family-name";
    for (const [key, input] of [
      ["interface.messages.first_name", first],
      ["interface.messages.last_name", last],
      ["interface.messages.child", child],
    ]) {
      const label = R.dom("label", {}, t(key));
      if (input === child) {
        label.className = "checkbox-label";
        label.prepend(input);
      } else label.append(input);
      form.append(label);
    }
    const actions = R.dom("div", { class: "form-actions span-2" }),
      save = R.dom(
        "button",
        { type: "submit", class: "btn" },
        t("interface.messages.add_to_household"),
      ),
      cancel = R.dom(
        "button",
        { type: "button", class: "btn secondary" },
        t("interface.messages.cancel"),
      );
    const feedback = R.dom("p", { class: "micro span-2" });
    feedback.setAttribute("role", "status");
    actions.append(cancel, save);
    form.append(actions, feedback);
    details.append(form);
    host.append(details);
    let request = null,
      busy = false;
    const update = () => {
      save.disabled = busy || !first.value.trim();
      cancel.disabled = busy;
    };
    form.addEventListener("input", () => {
      request = null;
      feedback.textContent = "";
      update();
    });
    update();
    cancel.addEventListener("click", () => {
      form.reset();
      request = null;
      details.open = false;
      feedback.textContent = "";
      update();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy || !first.value.trim()) return;
      request = request || {
        p_code: code,
        p_guest_id: R.randomId(),
        p_first_name: first.value.trim(),
        p_last_name: last.value.trim(),
        p_is_child: child.checked,
      };
      const answers = selectedRsvpAnswers();
      busy = true;
      update();
      for (const input of [first, last, child]) input.disabled = true;
      feedback.textContent = t("interface.messages.saving_progress");
      try {
        if (previewTarget) {
          if (invitation.guests.length >= 20) {
            feedback.textContent = t("interface.messages.guest_add_error");
            return;
          }
          let lastOrder = Math.max(
            0,
            ...invitation.guests.map((g) => g.sort_order ?? 0),
          );
          for (const guest of orderedInvitationGuests())
            if (guest.sort_order == null) guest.sort_order = ++lastOrder;
          invitation.guests.push({
            id: request.p_guest_id,
            first_name: request.p_first_name,
            last_name: request.p_last_name,
            is_child: request.p_is_child,
            sort_order:
              Math.max(0, ...invitation.guests.map((g) => g.sort_order ?? 0)) +
              1,
          });
          for (const session of eventData?.sessions || []) {
            const offered = invitation.invitations.find(
              (link) => link.session_id === session.id,
            );
            if (offered)
              invitation.invitations.push({
                ...offered,
                guest_id: request.p_guest_id,
                response: "pending",
              });
          }
          pendingRsvp = null;
          reviewResponses = null;
          reviewFoodInterest = undefined;
          renderInvitation(answers);
          status(t("interface.messages.guest_added"), "success");
          return;
        }
        const { data, error } = await R.guestRpc(
          "add_household_guest",
          request,
        );
        if (error || !data?.household) {
          feedback.textContent = t("interface.messages.guest_add_error");
          return;
        }
        invitation = data;
        pendingRsvp = null;
        reviewResponses = null;
        reviewFoodInterest = undefined;
        renderInvitation(answers);
        status(t("interface.messages.guest_added"), "success");
      } finally {
        busy = false;
        for (const input of [first, last, child]) input.disabled = false;
        update();
      }
    });
  }
  function renderRsvpReview(schedule = invitationSchedule()) {
    const locked = invitation?.household?.rsvp_state === "locked" && !stayOnlyReview(),
      reviewing = locked || !!reviewResponses,
      combined = reviewFoodInterest !== undefined;
    const sharedReview = combined || reviewStays.length > 0;
    $("confirmRsvp").textContent = t(stayOnlyReview() ? "Save" :
      sharedReview ? "interface.messages.submit_responses" : "Confirm RSVP");
    window.RSVP_INLINE.markAction($("confirmRsvp"), "save");
    $("editRsvp").textContent = t(sharedReview ? "interface.messages.edit_answers" : "Back to edit");
    accommodation?.review(reviewStays);
    const foodPreview = $("foodInterestPreview");
    foodPreview.classList.toggle("hidden", !combined);
    if (foodState) renderFoodMenus(schedule);
    $("foodInterestPreviewTitle").textContent = [t("interface.messages.food_interest_question"),
      combined && eventFood.sessionNames].filter(Boolean).join(" · ");
    foodPreview.querySelector("p").textContent = !combined ? "" :
      reviewFoodInterest === false && allInvitationsDeclined()
        ? t("interface.messages.food_interest_no_attendance") : foodInterestLabel(reviewFoodInterest);
    renderResponseActions();
    if (!reviewResponses && restoreOpenRsvp) {
      $("guestCompletedRsvp").open = true;
      restoreOpenRsvp = false;
    }
    $("householdGuestHost").classList.toggle("hidden", reviewing);
    $("rsvpEditor").classList.toggle("hidden", reviewing);
    $("rsvpReview").classList.toggle("hidden", !reviewing);
    $("confirmRsvp").disabled = $("editRsvp").disabled =
      locked || rsvpSubmitting;
    const comment = locked
      ? invitation?.household?.rsvp_comment || ""
      : reviewComment;
    $("rsvpCommentPreview").classList.toggle("hidden", !reviewing || !comment);
    $("rsvpCommentPreview").querySelector("p").textContent = comment;
    const partial = reviewResponses && reviewResponses.length < invitation.invitations.filter(canAnswer).length;
    const help = locked
      ? combinedResponseSaved ? "interface.messages.combined_responses_saved" : "thanks"
      : partial ? "interface.messages.guest_session_rsvp_review"
        : combined
          ? "interface.messages.review_combined_responses_help"
          : "Check the answers for each guest and session. Confirming locks the RSVP.";
    $("rsvpReviewHelp").textContent = t(help);
    const rows = $("rsvpReviewRows");
    rows.replaceChildren();
    rows.classList.toggle("hidden", stayOnlyReview());
    const summary = completedResponseSummary("guestCompletedRsvp");
    const sessions = [], descriptions = [];
    if (!reviewing) return;
    const displayedResponses = locked
      ? (invitation.invitations || [])
          .filter(
            (link) =>
              link.requires_rsvp &&
              ["attending", "declined"].includes(link.response),
          )
          .map((link) => ({
            guest_id: link.guest_id,
            session_id: link.session_id,
            status: link.response,
          }))
      : reviewResponses || [];
    const orderedGuests = orderedInvitationGuests(),
      guests = new Map(orderedGuests.map((guest) => [guest.id, guest])),
      guestOrder = new Map(
        orderedGuests.map((guest, index) => [guest.id, index]),
      );
    for (const entry of schedule.items) {
      const { session } = entry;
      const responses = displayedResponses
        .filter((response) => response.session_id === session.id)
        .sort(
          (a, b) =>
            (guestOrder.get(a.guest_id) ?? Infinity) -
            (guestOrder.get(b.guest_id) ?? Infinity),
        );
      if (!responses.length) continue;
      const card = R.dom("section", {
        class: "guest-response rsvp-review-session",
      });
      const list = R.dom("ul");
      for (const response of responses) {
        const item = R.dom("li");
        item.append(
          guestNameNode(guests.get(response.guest_id)),
          R.dom("strong", {}, t(response.status)),
        );
        list.append(item);
      }
      const name = sessionLabel(session);
      const heading = R.dom("h4", {}, name);
      if (summary) {
        const total = entry.guests.filter(([, link]) => link.requires_rsvp).length;
        const attending = responses.filter(reply => reply.status === "attending").length;
        const count = attending + "/" + total;
        const row = savedAnswerRow(name, "(" + count + ")");
        sessions.push(row);
        descriptions.push(name + ", " + t("interface.messages.rsvp_history_attending_count", { count }));
        heading.replaceChildren(row.cloneNode(true));
      }
      card.append(heading);
      appendSessionWhen(card, entry, schedule);
      card.append(list);
      rows.append(card);
    }
    if (summary) {
      summary.querySelector(".guest-completed-label").textContent = t("RSVP");
      // The German response choice is first person. Use a collective heading for totals.
      summary.querySelector(".guest-completed-status").textContent = sessions.length
        ? (language === "en" ? t("attending") : t("Attendees")) : t("Saved");
      summary.querySelector(".guest-answer-list").replaceChildren(...sessions);
      summary.setAttribute("aria-label", [t("interface.messages.guest_rsvp_confirmed"), ...descriptions].join(". "));
    }
  }
  async function loadInvitation(inviteCode) {
    const db = R.getClient();
    if (!db) return;
    const version = ++invitationLoadVersion;
    if (code !== inviteCode) photoStore?.activateInvitation();
    status("");
    const { data, error } = await R.guestRpc("get_invitation_v2", {
      p_code: inviteCode,
      ...(visitSessionId ? { p_visit_session_id: visitSessionId } : {}),
    });
    if (version !== invitationLoadVersion) return;
    if (error) {
      photoStore?.activateInvitation();
      status(R.safeError(error), "error");
      return;
    }
    if (!data?.eventData) {
      photoStore?.activateInvitation();
      status(t("missing"), "warning");
      return;
    }
    eventData = data.eventData;
    indexEventTranslations();
    renderEvent();
    if (code !== inviteCode) {
      eventFood.quantities.clear();
      eventFood.review = null;
      sessionFood.clear();
      $("foodMenus").replaceChildren();
      $("guestCompletedVenue").open = false;
      $("guestCompletedRsvp").open = false;
      $("guestCompletedFood").open = false;
    }
    code = inviteCode;
    invitation = data;
    $("inviteCode").value = "";
    // Only the validated RSVP response can bind a code to the photo session.
    activateGuestPhotos();
    rsvpCommentDraft = data.household?.rsvp_comment || "";
    $("rsvpCommentDisclosure").open = false;
    reviewComment = "";
    pendingRsvp = null;
    reviewResponses = null;
    reviewFoodInterest = undefined;
    reviewStays = [];
    restoreOpenRsvp = false;
    combinedResponseSaved = false;
    ++foodLoadVersion;
    foodState = null;
    eventFood.interest = undefined;
    eventFood.interestError = false;
    // An incomplete food lookup must never expose RSVP-only submission.
    foodAccess = eventData.event?.food_enabled === false ? "resolved" : "loading";
    R.showStatus("responseSubmitError", "");
    clearRsvpValidation();
    $("rsvpRows").before($("householdGuestHost"));
    $("rsvpRows").replaceChildren();
    $("codeCard").classList.add("hidden");
    $("invitationCard").classList.remove("hidden");
    await setLanguage(
      [savedInvitationLanguage(), invitation.household?.language, eventData.event?.default_language]
        .find((candidate) => window.RSVP_I18N.enabled(candidate)),
    );
    if (version !== invitationLoadVersion) return;
    queueRenderedVisit(data.visitReceipt, inviteCode);
    if (eventData.event?.food_enabled !== false) await loadFood();
  }
  $("rsvpComment").addEventListener("input", () => {
    rsvpCommentDraft = $("rsvpComment").value;
  });
  function readRequiredRsvp(showEventWarning = false) {
    const responses = [];
    const missing = new Set();
    const checked = selectedRsvpAnswers();
    const open = invitation.invitations.filter(canAnswer);
    const defer = canDeferSessions();
    const chosen = new Set(open.filter(link => checked.has(rsvpInputName(link))).map(link => link.session_id));
    for (const link of open) {
      // A session can be left untouched, but every guest in a started session needs an answer.
      if (defer && chosen.size && !chosen.has(link.session_id)) continue;
      const name = rsvpInputName(link),
        answer = checked.get(name);
      if (!answer) {
        missing.add(name);
        continue;
      }
      responses.push({
        guest_id: link.guest_id,
        session_id: link.session_id,
        status: answer,
      });
    }
    clearRsvpValidation();
    if (!missing.size) return responses;

    const validation = $("rsvpValidation"), message = t(!defer ? "choose" : chosen.size
      ? "interface.messages.guest_session_rsvp_missing"
      : "interface.messages.guest_session_rsvp_required");
    const firstMissing = Array.from($("rsvpRows").querySelectorAll('input[type="radio"]'))
      .find((input) => missing.has(input.name));
    const question = firstMissing?.closest("fieldset");
    if (showEventWarning) {
      status(message, "warning");
      rsvpValidationInStatus = true;
    }
    question?.querySelector(".rsvp-person-row")?.append(validation);
    firstMissing?.setAttribute("aria-describedby", "rsvpValidation");
    R.showStatus(validation, message, "warning");
    focusGuestResponsePanel(question || validation, firstMissing || $("rsvpNext"));
    return null;
  }
  function foodAnswerMissing(allDeclined = allInvitationsDeclined()) {
    const missing = !allDeclined && combinedResponseAvailable(allDeclined) && eventFood.interest === undefined;
    R.showStatus(
      "foodResponseValidation",
      missing ? t("interface.messages.food_interest_required") : "",
      "warning",
    );
    return missing;
  }
  function focusGuestResponsePanel(panel, target) {
    target.focus({ preventScroll: true });
    panel.scrollIntoView({ block: "start", behavior: "instant" });
    target.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  function advanceFromRsvp() {
    if (!readRequiredRsvp()) return;
    const food = $("foodCard");
    if ($("rsvpNext").getAttribute("aria-controls") === food.id) {
      const session = food.querySelector(".guest-food-menu:not(.hidden) > summary");
      focusGuestResponsePanel(food, session || ($("foodInterestYes")?.disabled === false
        ? $("foodInterestYes") : food.querySelector("h2")));
      return;
    }
    advanceToStayOrComment();
  }
  function advanceFromFood() {
    if (foodAnswerMissing()) {
      $("foodInterestYes").focus();
      return;
    }
    advanceToStayOrComment();
  }
  function advanceToStayOrComment() {
    if ($("accommodationStep").classList.contains("hidden")) return advanceToComment();
    $("guestAccommodation").open = true;
    const card = $("guestAccommodation").querySelector(".guest-stay:not([hidden])");
    focusGuestResponsePanel($("accommodationStep"),
      card.querySelector('[aria-pressed="true"]') || card.querySelector("button"));
  }
  function advanceToComment() {
    focusGuestResponsePanel($("rsvpCommentPanel"), $("rsvpCommentLabel"));
  }
  function reviewRsvp(event) {
    event.preventDefault();
    const stays = accommodation?.drafts() || [];
    const stayOnly = stays.length > 0 && (!canReviewRsvp() ||
      (!$("rsvpRows").querySelector("input[type=radio]:enabled:checked") &&
       eventFood.interest === undefined && !$("rsvpComment").value.trim()));
    if (
      !invitation ||
      (!code && !previewTarget) ||
      (!stayOnly && (!canReviewRsvp() || foodAccess !== "resolved")) ||
      foodInterestSaving ||
      reviewResponses ||
      rsvpSubmitting
    )
      return;
    const allDeclined = allInvitationsDeclined();
    const combined = !stayOnly && combinedResponseAvailable(allDeclined);
    const missingFood = !stayOnly && foodAnswerMissing(allDeclined);
    const responses = stayOnly ? [] : readRequiredRsvp(!combined);
    if (!stayOnly && !responses?.length) return;
    if (missingFood) {
      $("foodInterestYes").focus();
      return;
    }
    if (accommodation && !accommodation.validate(!stayOnly)) return;
    if (!stayOnly && $("rsvpComment").value.length > 2000) {
      status(t("RSVP comment must be at most 2000 characters"), "error");
      $("rsvpCommentDisclosure").open = true;
      $("rsvpComment").focus();
      return;
    }
    if (!stayOnly) rsvpCommentDraft = $("rsvpComment").value;
    reviewComment = stayOnly ? "" : rsvpCommentDraft.trim();
    reviewStays = stays;
    restoreOpenRsvp = stayOnly && $("guestCompletedRsvp").open;
    reviewResponses = responses;
    reviewFoodInterest = combined ? !allDeclined && eventFood.interest : undefined;
    if (combined) ++foodLoadVersion;
    R.showStatus("responseSubmitError", "");
    status("");
    renderRsvpReview();
    const first = combined || stays.length ? $("rsvpReviewTitle") :
      $("rsvpReviewRows").firstElementChild || $("rsvpReview");
    first.tabIndex = -1;
    first.focus();
  }
  function editRsvp() {
    if (rsvpSubmitting || !reviewResponses) return;
    const hadStay = reviewStays.length > 0;
    reviewStays = [];
    reviewResponses = null;
    reviewFoodInterest = undefined;
    clearRsvpValidation();
    R.showStatus("responseSubmitError", "");
    status("");
    renderRsvpReview();
    if (hadStay) $("guestAccommodation").querySelector("summary").focus();
    else $(combinedResponseAvailable() ? "reviewResponses" : "saveRsvp").focus();
  }
  async function finishRsvp(responses, food, stayAnswers) {
    if (Array.isArray(stayAnswers)) invitation.accommodation = stayAnswers;
    if (food) {
      foodState = food;
      eventFood.interest = undefined;
      eventFood.interestError = false;
    }
    combinedResponseSaved = !!food;
    for (const link of invitation.invitations || []) {
      const response = responses.find(
        (answer) =>
          answer.guest_id === link.guest_id &&
          answer.session_id === link.session_id,
      );
      if (response) {
        link.response = response.status;
        link.rsvp_locked = true;
        link.can_submit_rsvp = false;
      }
    }
    // Preview is local. For real submissions this also keeps saved answers locked
    // while we refresh the remaining deadlines and the household's food access.
    const partial = invitation.invitations.some(link => link.requires_rsvp && !link.rsvp_locked);
    const household = invitation.household;
    household.rsvp_comment = rsvpCommentDraft = reviewComment;
    household.rsvp_state = partial ? "open" : "locked";
    household.has_partial_rsvp = partial;
    household.can_submit_rsvp = invitation.invitations.some(canAnswer);
    household.can_add_guests = false;
    if (!previewTarget && photosEnabled()) photoStore?.rsvpSubmitted?.();
    reviewResponses = null;
    reviewFoodInterest = undefined;
    renderInvitation();
    if (!previewTarget && (!food || partial)) {
      // A slow refresh must not overwrite fresh choices for another session.
      $("rsvpEditor").inert = true;
      try { await loadInvitation(code); }
      finally { $("rsvpEditor").inert = false; }
    }
    const summary = completedResponseSummary("guestCompletedRsvp");
    if (canReviewRsvp()) {
      status(t("interface.messages.guest_session_rsvp_saved"), "success");
      $("sessionProgress").querySelector("button")?.focus();
      return;
    }
    if (!food || invitation.household.has_partial_rsvp) status(t("thanks"), "success");
    if (summary) summary.focus({ preventScroll: true });
    else if (food && invitation.household.rsvp_state === "locked") {
      const message = $("rsvpReviewHelp");
      message.tabIndex = -1;
      message.focus();
    }
  }
  async function finishReview(responses, food, rows) {
    if (reviewStays.length) {
      accommodation.accept(reviewStays, rows);
      reviewStays = [];
    }
    if (responses.length) return finishRsvp(responses, food, rows);
    invitation.accommodation = rows;
    accommodation.render(invitation, eventData.event, invitationSchedule().items);
    reviewResponses = null;
    renderRsvpReview();
    status(t(previewTarget ? "Saved in this preview only" : "Accommodation answer saved"), "success");
    $("guestAccommodation").querySelector("summary").focus();
  }
  async function confirmRsvp() {
    if (!reviewResponses || rsvpSubmitting || foodInterestSaving || (!stayOnlyReview() && !canReviewRsvp())) return;
    const responses = reviewResponses, foodInterest = reviewFoodInterest;
    const combined = foodInterest !== undefined;
    if (!stayOnlyReview() && !combined && combinedResponseAvailable()) {
      // Food became available while the previous RSVP-only review was open.
      editRsvp();
      return;
    }
    if (previewTarget) {
      const rows = invitation.accommodation?.map(row => {
        const edit = reviewStays.find(stay => stay.venue_id === row.venue_id);
        return edit ? { ...edit, revision: row.revision } : row;
      });
      await finishReview(responses, combined ? { ...foodState, interest: foodInterest } : null, rows);
      return;
    }
    const signature = JSON.stringify({ responses, comment: reviewComment, foodInterest, reviewStays });
    if (pendingRsvp?.signature !== signature)
      pendingRsvp = { signature, id: R.randomId() };
    rsvpSubmitting = true;
    $("confirmRsvp").disabled = true;
    $("editRsvp").disabled = true;
    R.showStatus("responseSubmitError", "");
    status("");
    try {
      const action = reviewStays.length ? "submit_guest_review" :
        combined ? "submit_household_response" : "submit_household_rsvp";
      const { data, error } = await R.guestRpc(action, {
        p_code: code,
        ...(reviewStays.length ? { p_accommodation: reviewStays } : {}),
        ...(stayOnlyReview() ? {} : {
          p_request_id: pendingRsvp.id,
          p_responses: responses,
          p_comment: reviewComment || null,
          ...(combined ? { p_food_interest: foodInterest } : {}),
        }),
      });
      const staysSaved = !reviewStays.length || (Array.isArray(data?.accommodation) &&
        reviewStays.every(stay => data.accommodation.some(row =>
          row.venue_id === stay.venue_id && row.interest === stay.interest && row.revision)));
      if (combined) {
        if (error || !staysSaved || !data?.rsvp?.submission_id || data.food?.interest !== foodInterest || !Array.isArray(data.food?.items)) {
          // A cutoff can pass while the guest is reviewing a combined reply.
          // Only offer RSVP alone if the server confirms Food closed without an
          // answer. Never auto-submit or replace an uncertain, retryable request.
          if (foodState?.food_auto_close) {
            const fresh = await R.guestRpc("get_household_food", { p_code: code });
            if (!fresh.error && fresh.data?.closed && fresh.data.interest == null) {
              foodState = fresh.data;
              reviewFoodInterest = undefined;
              renderRsvpReview();
              R.showStatus("responseSubmitError", t("Food choices are closed."), "warning");
              return;
            }
          }
          R.showStatus("responseSubmitError", R.safeError(error), "error");
          return;
        }
      } else if (reviewStays.length && (error || !staysSaved || (!stayOnlyReview() && !data?.rsvp?.submission_id))) {
        R.showStatus("responseSubmitError", error ? R.safeError(error) :
          t("We couldn’t save your accommodation answer. Please try again."), "error");
        return;
      } else if (error) {
        status(R.safeError(error), "error");
        return;
      }
      await finishReview(responses, combined ? data.food : null, data?.accommodation);
    } finally {
      rsvpSubmitting = false;
      const locked = invitation?.household?.rsvp_state === "locked";
      $("rsvpComment").disabled = locked || rsvpClosed();
      $("confirmRsvp").disabled = $("editRsvp").disabled = locked && !stayOnlyReview();
      if ((combined || reviewStays.length) && reviewResponses) $("confirmRsvp").focus({ preventScroll: true });
    }
  }
  async function loadFood() {
    if (foodInterestSaving || reviewFoodInterest !== undefined) return;
    const revision = ++foodLoadVersion;
    const current = () => revision === foodLoadVersion && !foodInterestSaving && reviewFoodInterest === undefined;
    if (foodAccess !== "resolved") {
      foodAccess = "loading";
      renderResponseActions();
    }
    try {
      const { data, error } = await R.guestRpc("get_household_food", {
        p_code: code,
      });
      if (!current()) return;
      if (error || (data != null && !Array.isArray(data.items))) throw error || new Error();
      if (data?.menus != null && (!Array.isArray(data.menus) ||
          data.menus.some(menu => !Array.isArray(menu?.items)))) throw new Error();
      // A successful null lookup is an unavailable food section; a transport
      // failure keeps the last authorized state and any drafted food answer.
      foodAccess = "resolved";
      foodState = data ?? null;
      if (foodState == null || foodState.interest != null) {
        eventFood.interest = undefined;
        eventFood.interestError = false;
      }
      renderFood();
      return true;
    } catch (_) {
      if (current() && foodAccess !== "resolved") {
        foodAccess = "failed";
        renderResponseActions();
      }
    }
  }
  function createFoodView(key = "") {
    const root = key ? foodTemplate.cloneNode(true) : $("foodAnswer");
    const id = name => key ? name + "--" + key : name;
    const view = { root, id, get: name => $(id(name)), quantities: new Map() };
    root.classList.add("food-answer");
    if (key) {
      root.id = id(root.id);
      for (const node of root.querySelectorAll("[id]")) node.id = id(node.id);
      view.card = R.dom("details", { class: "guest-food-menu guest-completed-response" });
      view.card.dataset.menu = key;
      view.summary = R.dom("summary");
      view.intro = R.dom("p", { class: "small" });
      view.card.append(view.summary, view.intro, root);
      $("foodMenus").append(view.card);
    } else {
      view.intro = $("foodCard").querySelector("p");
    }
    view.get("foodReview").setAttribute("aria-labelledby", id("foodReviewTitle"));
    const foodReviewButton = view.get("confirmFood");
    foodReviewButton.addEventListener("mousedown", (event) => {
      const quantity = document.activeElement;
      // Hold focus on a settled quantity until the click opens and focuses the
      // review. Moving focus at mouse-down can scroll the button off the pointer.
      if (event.button === 0 && view.root.contains(quantity) && quantity?.matches("input[data-item-id]") &&
          quantity.value === quantity.defaultValue) event.preventDefault();
    });
    foodReviewButton.addEventListener("click", () => reviewFood(view));
    return view;
  }
  function savedFoodSummary(view) {
    return completedResponseSummary("guestCompletedFood") ||
      (view.card && !view.card.open ? view.summary : null);
  }
  function foodDates(menu) {
    const sessionReply = menu.session_id && invitation.invitations.find(link =>
      link.session_id === menu.session_id && link.requires_rsvp);
    return {
      rsvp_deadline: sessionReply ? sessionReply.rsvp_deadline : eventData.event.rsvp_deadline,
      food_deadline: "food_deadline" in menu ? menu.food_deadline : eventData.event.food_deadline,
    };
  }
  function foodRpc(menu, action, args) {
    if (!menu.session_id) return R.guestRpc(action, args);
    return R.guestRpc(action.replace("household_food", "session_food"), {
      ...args, p_session_id: menu.session_id,
    });
  }
  async function saveFoodInterest(view) {
    const { menu, get } = view;
    const chosen = view.interest;
    if (menu.closed || declinedFood(menu) || foodInterestSaving || foodConfirmSaving || foodSavePending || rsvpSubmitting || menu.interest != null ||
        combinedResponseAvailable() || typeof chosen !== "boolean") return;
    const restoreFocus = document.activeElement === get("confirmFoodInterest");
    foodInterestSaving = true;
    view.interestError = false;
    ++foodLoadVersion;
    renderFood();
    try {
      if (previewTarget) {
        menu.interest = chosen;
      } else {
        const { data, error } = await foodRpc(menu, "set_household_food_interest", {
          p_code: code,
          p_interest: chosen,
          p_expected_interest: null,
        });
        if (error || !data) {
          view.interestError = true;
          return;
        }
        foodState = data;
      }
      view.interest = undefined;
    } catch (_) {
      view.interestError = true;
    } finally {
      foodInterestSaving = false;
      const refreshed = view.interestError && await loadFood();
      if (!refreshed) renderFood();
      if (restoreFocus && document.activeElement === document.body)
        (savedFoodSummary(view) || get("confirmFoodInterest") ||
          get("foodInterestStatus"))?.focus({ preventScroll: true });
    }
  }
  function renderFoodInterest(view) {
    const { menu, get, id } = view;
    const host = get("foodInterestHost");
    const focusedId = host.contains(document.activeElement) ? document.activeElement.id : "";
    host.replaceChildren();
    const original = menu.interest ?? null;
    const confirmed = original !== null;
    const combined = combinedResponseAvailable();
    const busy = menu.closed || foodInterestSaving || foodSavePending;
    const choices = R.dom("div", { class: "food-interest-choices" });
    choices.dataset.confirmed = String(confirmed);
    choices.setAttribute("role", "group");
    choices.setAttribute(
      "aria-label",
      t("interface.messages.food_interest_question"),
    );
    choices.setAttribute("aria-busy", String(foodInterestSaving));
    const confirm = R.dom("button", {
      type: "button",
      class: "btn",
      id: id("confirmFoodInterest"),
    }, t("interface.messages.food_interest_confirm"));
    confirm.disabled = busy || view.interest === undefined;
    confirm.addEventListener("click", () => saveFoodInterest(view));
    const feedback = R.dom("p", {
      class: "small food-interest-status",
      id: id("foodInterestStatus"),
    });
    feedback.setAttribute("role", "status");
    feedback.tabIndex = -1;
    feedback.textContent = confirmed ? t("interface.messages.food_interest_saved") :
      view.interestError ? t("interface.messages.food_interest_failed") : "";
    feedback.classList.toggle("error", view.interestError);
    for (const value of [true, false]) {
      const button = R.dom(
        "button",
        { type: "button", class: "food-interest-choice guest-response", id: id(value ? "foodInterestYes" : "foodInterestNo") },
        foodInterestLabel(value),
      );
      button.setAttribute("aria-label", button.textContent);
      if (combined && !confirmed) button.setAttribute("aria-describedby", "foodResponseValidation");
      button.setAttribute(
        "aria-pressed",
        String((confirmed ? original : view.interest) === value),
      );
      button.disabled = confirmed || busy;
      button.addEventListener("click", () => {
        view.interest = value;
        view.interestError = false;
        R.showStatus("foodResponseValidation", "");
        feedback.textContent = "";
        feedback.classList.remove("error");
        for (const choice of choices.children)
          choice.setAttribute("aria-pressed", String(choice === button));
        confirm.disabled = false;
      });
      choices.append(button);
    }
    host.append(choices, feedback);
    if (!confirmed && !combined && !menu.closed) {
      const footer = R.dom("div", { class: "form-footer" });
      footer.append(confirm);
      host.append(footer);
    }
    const focused = focusedId && $(focusedId);
    if (focused && !focused.disabled) focused.focus({ preventScroll: true });
    if (
      menu.stage === "interest" &&
      original === true &&
      !foodInterestSaving
    ) {
      const event = eventData?.event || {},
        fallback =
          window.RSVP_I18N.resolve(
            event.food_interest_reply_fallback || {},
            language,
          ) ||
          t("Thank you! We’ll share more information about the food later.");
      let message;
      try {
        message = window.RSVP_FOOD_INTEREST_REPLY.render(
          window.RSVP_I18N.resolve(event.food_interest_reply || {}, language),
          {
            deadline: foodDates(menu).rsvp_deadline,
            values: window.RSVP_PLACEHOLDERS.context({
              ...eventData, event: { ...event, ...foodDates(menu) },
              guests: invitation?.guests || [], invitations: invitation?.invitations || [], responses: invitation?.responses || [],
            }, { household: invitation?.household, language, sessionId: menu.session_id }).values,
            timezone: view.zone,
            language,
            fallback,
          },
        );
      } catch (_) {
        message = t(
          "Thank you! We’ll share more information about the food later.",
        );
      }
      host.append(
        R.dom(
          "p",
          { class: "food-interest-reply", id: id("foodInterestReply") },
          message,
        ),
      );
    }
  }
  function preserveFoodViewport(update) {
    const list = $("foodCard"),
      visible = (node) => {
        const rect = node.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight;
      };
    const choices =
      list && !list.classList.contains("hidden")
        ? Array.from(
            list.querySelectorAll("button[data-item-id],button[data-group-id]"),
          )
        : [];
    const focused = choices.includes(document.activeElement)
      ? document.activeElement
      : null;
    const anchor =
      focused && visible(focused) ? focused : choices.find(visible);
    if (!anchor) {
      update();
      return;
    }
    const key = anchor.dataset.groupId ? "groupId" : "itemId",
      listId = anchor.closest(".food-answer").id,
      value = anchor.dataset[key],
      top = anchor.getBoundingClientRect().top;
    update();
    if (list.classList.contains("hidden")) return;
    const current = Array.from(
      list.querySelectorAll("button[data-item-id],button[data-group-id]"),
    ).find((node) => node.dataset[key] === value && node.closest(".food-answer").id === listId);
    if (!current) return;
    if (focused === anchor && !current.disabled)
      current.focus({ preventScroll: true });
    const delta = current.getBoundingClientRect().top - top;
    if (Math.abs(delta) > 0.5)
      window.scrollBy({ top: delta, left: 0, behavior: "instant" });
  }
  function renderFood() {
    preserveFoodViewport(() => {
      renderFoodMenus();
      renderResponseActions();
    });
  }
  function renderFoodMenus(schedule = invitationSchedule()) {
    const card = $("foodCard"), host = $("foodMenus");
    const independent = !!foodState?.menus;
    if (independent || !foodState) {
      eventFood.review = null;
      eventFood.interest = undefined;
      eventFood.quantities.clear();
    }
    eventFood.root.classList.toggle("hidden", independent);
    if (independent) {
      card.classList.remove("food-reviewing");
      const title = card.querySelector("h2");
      title.classList.remove("hidden");
      title.textContent = t(foodState.stage === "interest" ? "interface.messages.food_interest_question" : "food");
      eventFood.intro.classList.add("hidden");
    }
    $("foodSessionNames").classList.toggle("hidden", independent);
    const keys = new Set();
    // Show the shared menu once, at the first session it covers.
    const menus = (foodState?.menus || (foodState ? [foodState] : [])).map(menu => {
      const ids = menu.session_id ? [menu.session_id] : menu.session_ids || [];
      const entries = !independent && !ids.length ? schedule.items :
        schedule.items.filter(row => ids.includes(row.session.id));
      return { menu, entries, order: schedule.items.indexOf(entries[0]) };
    }).sort((a, b) => a.order - b.order);
    let position = 0;
    for (const { menu, entries } of menus) {
      const key = menu.session_id || "shared";
      const view = independent ? sessionFood.get(key) || createFoodView(key) : eventFood;
      view.menu = menu;
      if (independent) {
        keys.add(key);
        sessionFood.set(key, view);
        if (host.children[position] !== view.card) host.insertBefore(view.card, host.children[position]);
        position++;
        view.order = position;
      }
      view.entries = entries;
      renderFoodScope(view, schedule);
      if (menu.interest != null || menu.closed) {
        view.interest = undefined;
        view.interestError = false;
      }
      renderFoodContent(view);
      renderFoodReview(view);
    }
    for (const [key, view] of sessionFood) {
      if (keys.has(key)) continue;
      view.card.remove();
      sessionFood.delete(key);
    }
  }
  function renderFoodScope(view, schedule) {
    const { menu, summary, card } = view;
    // Keep one shared answer, naming only the invitations it still covers.
    const response = currentRsvpResponse();
    const active = view.entries.filter(row => row.guests.some(([, link]) =>
      !link.requires_rsvp || response(link) !== "declined"));
    const entries = !active.length && hasClaims(menu) ? view.entries : active;
    view.sessionNames = entries.map(row => sessionLabel(row.session)).join(" · ");
    if (!card) {
      const names = $("foodSessionNames");
      names.textContent = view.sessionNames;
      names.classList.toggle("hidden", !view.sessionNames);
      return;
    }
    view.venue = menu.session_id ? entries[0]?.venue : null;
    card.classList.toggle("hidden", declinedFood(menu) && !hasClaims(menu));
    const answer = menu.confirmed ? t("interface.messages.guest_food_confirmed") : savedFoodAnswer(menu);
    const collapse = !!answer && eventData.event.collapse_completed_responses === true;
    if (view.collapsed !== collapse) {
      card.open = !collapse;
      view.collapsed = collapse;
    }
    const heading = R.dom("span", { class: "guest-menu-heading" });
    view.menuName = entries.length === 1 ? sessionLabel(entries[0].session) : t("Shared event menu");
    heading.append(R.dom("strong", {}, view.menuName));
    if (entries.length > 1) {
      heading.append(R.dom("span", { class: "small" }, view.sessionNames));
    } else if (entries.length === 1) {
      const row = entries[0];
      appendSessionWhen(heading, row, schedule, "span");
      if (row.venue) heading.append(R.dom("span", { class: "small" },
        translated("venue:" + row.venue.id + ":name", {}, row.venue.name)));
    }
    const label = answer || t(menu.closed ? "Closed" : "Open");
    summary.replaceChildren(heading, R.dom("span", { class: "guest-completed-status" }, label));
  }
  function renderFoodWindow(view) {
    const { menu, get } = view;
    const host = get("foodWindow");
    const deadline = menu.food_deadline;
    host.replaceChildren();
    host.classList.toggle("hidden", !deadline && !menu.closed && !view.card);
    if (deadline) {
      const stamp = R.dom("time", {}, R.formatDate(deadline, language, view.zone));
      stamp.dateTime = deadline;
      host.append(t(menu.closed ? "Closed on" : menu.food_auto_close ? "Closes on" : "Requested by"),
        " ", stamp, " · " + view.zone);
    } else if (view.card && !menu.closed) host.append(t("No deadline"));
    if (menu.closed && !hasClaims(menu)) host.append(R.dom("div", {}, t("Food choices are closed.")));
  }
  function renderFoodContent(view) {
    const { get, menu, intro } = view;
    const interestOnly = menu.stage === "interest",
      showSelection = !menu.closed && !interestOnly && menu.interest === true,
      returning = returningForFood(menu);
    view.zone = view.venue?.timezone || eventData.event?.timezone || "UTC";
    renderFoodWindow(view);
    const customIntro = window.RSVP_I18N.resolve(eventData?.event?.food_introduction || {}, language);
    if (!view.card)
      $("foodCard").querySelector("h2").textContent = t(menu.closed ? "Food" :
        returning ? "interface.messages.choose_food_to_bring" : "food");
    const help = view.card && !interestOnly ? "" : t("interface.messages.food_interest_help");
    intro.textContent = wording(customIntro || (returning ? "" : help),
      { sessionId: menu.session_id, venueId: view.venue?.id }, menu, view.zone);
    if (returning || (view.card && showSelection)) get("foodInterestHost").replaceChildren();
    else renderFoodInterest(view);
    const prompt = get("foodSelectionPrompt");
    prompt.textContent = t("foodHelp");
    prompt.classList.toggle("hidden", !showSelection);
    get("foodList").classList.toggle("hidden", !showSelection);
    if (!showSelection) {
      get("foodList").replaceChildren();
      get("confirmFood").classList.add("hidden");
      get("foodHint").textContent = "";
      return;
    }
    const expanded = new Set(
      Array.from(get("foodList").querySelectorAll("details[open]")).map(
        (n) => n.dataset.itemId,
      ),
    );
    get("foodList").replaceChildren();
    const claimed = menu.claims || [];
    const confirmed = !!menu.confirmed;
    const categories = new Map(),
      groups = new Map((menu.groups || []).map((g) => [g.id, g]));
    const categorySections = new Map(),
      categoryNodes = R.foodCategoryTree(menu.categories || []),
      categoryById = new Map(categoryNodes.map((c) => [c.id, c]));
    const categoryHost = (category) => {
      const name = category || "";
      if (categories.has(name)) return categories.get(name);
      const c = categoryNodes.find((c) => c.name === name),
        section = R.dom("section", { class: "guest-food-category" });
      if (c?.id) section.dataset.categoryId = c.id;
      section.append(
        R.dom(
          "h3",
          {},
          translated(
            "food-category:" + (c?.id || name) + ":name",
            { en: name },
            t("interface.messages.uncategorized"),
          ),
        ),
      );
      const list = R.dom("div", { class: "food-list" });
      section.append(list);
      categories.set(name, list);
      categorySections.set(name, section);
      const parent = categoryById.get(c?.parent_id);
      if (parent) {
        categoryHost(parent.name);
        categorySections.get(parent.name).append(section);
      } else get("foodList").append(section);
      return list;
    };
    for (const c of categoryNodes) categoryHost(c.name);
    const groupHosts = new Map();
    for (const group of groups.values()) {
      const members = (group.item_ids || []).map((id) =>
        (menu.items || []).find((item) => item.id === id),
      );
      const own = (group.item_ids || []).some((id) =>
        claimed.some((c) => c.food_item_id === id),
      );
      const available =
        members.length >= 2 &&
        members.every(
          (item) =>
            item &&
            ((item.quantity_needed || 0) - (item.claimed_total || 0) > 0 ||
              claimed.some((c) => c.food_item_id === item.id)),
        );
      if (!own && !available) continue;
      const wrap = R.dom("section", {
          class: "food-item guest-food-choice guest-food-group",
        }),
        summary = R.dom("button", {
          type: "button",
          class: "food-interest-choice guest-response",
        }),
        name =
          window.RSVP_I18N.resolve(
            { en: group.name, ...group.translations },
            language,
          ) || group.name;
      wrap.dataset.groupId = group.id;
      const information = R.dom("details", { class: "guest-food-information" });
      information.dataset.itemId = "group:" + group.id;
      information.open = expanded.has("group:" + group.id);
      information.append(
        R.dom("summary", {}, t("interface.messages.group_items")),
      );
      summary.textContent = name;
      summary.setAttribute("aria-label", name);
      summary.setAttribute("aria-pressed", String(own));
      summary.dataset.groupId = group.id;
      const detail = R.dom("div", { class: "guest-food-details" }),
        list = R.dom("div", { class: "food-list" });
      detail.append(
        R.dom(
          "p",
          { class: "small" },
          t("interface.messages.group_commitment"),
        ),
        list,
      );
      const partial =
        own &&
        members.some(
          (item) => !item || !claimed.some((c) => c.food_item_id === item.id),
        );
      const corrected = (group.item_ids || []).some((id) =>
        claimed.some((c) => c.food_item_id === id && c.quantity !== 1),
      );
      if (partial)
        detail.append(
          R.dom(
            "p",
            { class: "small" },
            t("interface.messages.food_group_partial"),
          ),
        );
      const unavailable = corrected || members.some((item) => !item);
      summary.disabled =
        confirmed ||
        foodInterestSaving ||
        foodSavePending ||
        unavailable ||
        (!!group.archived_at && !own);
      if (unavailable)
        detail.append(
          R.dom(
            "p",
            { class: "small" },
            t("interface.messages.food_group_unavailable"),
          ),
        );
      summary.addEventListener("click", () =>
        saveFoodGroup(view, group, own ? 0 : 1, summary),
      );
      information.append(detail);
      wrap.append(summary, information);
      categoryHost(group.category).append(wrap);
      groupHosts.set(group.id, list);
    }
    for (const item of menu.items || []) {
      if (item.food_group_id && !groupHosts.has(item.food_group_id)) continue;
      const mine =
        claimed.find((c) => c.food_item_id === item.id)?.quantity || 0;
      const available = Math.max(
        0,
        (item.quantity_needed || 0) - (item.claimed_total || 0),
      );
      if (!mine && available === 0) continue;
      const wrap = R.dom("details", {
          class: "food-item guest-food-disclosure",
        }),
        heading = R.dom("summary");
      const label = translated(
        "food:" + item.id + ":name",
        { en: item.name_en },
        window.RSVP_I18N.t("food.messages.food_item"),
      );
      wrap.dataset.itemId = item.id;
      wrap.open = expanded.has(item.id);
      heading.classList.add("guest-food-heading");
      heading.append(R.dom("strong", {}, label));
      if (mine)
        heading.append(
          R.dom(
            "span",
            { class: "tag" },
            window.RSVP_I18N.t("interface.messages.selected"),
          ),
        );
      const detail = R.dom("div", { class: "guest-food-details" });
      if (item.food_group_id)
        detail.append(
          R.dom(
            "p",
            { class: "micro food-availability" },
            t("Needed: {needed} · Still available: {available} · {unit}", {
              needed: item.quantity_needed,
              available,
              unit: t(
                window.RSVP_I18N.unitSource(item.quantity_type || "Piece(s)"),
              ),
            }),
          ),
        );
      const description = R.resolveRecipe({
        en: item.description_en,
        de: item.description_de,
        fo: item.description_fo,
        ...contentTranslations.get("food:" + item.id + ":description"),
      }, language);
      if (description) {
        const note = R.dom("p", { class: "small guest-food-note" },
          t("interface.messages.guest_note") + ": ");
        const text = R.dom("span", {}, description.text);
        text.lang = description.code;
        note.append(text);
        detail.append(note);
      }
      const selectedRecipe = R.resolveRecipe(R.recipeTexts(item), language);
      if (selectedRecipe) {
        const recipe = R.dom(
          "button",
          { type: "button", class: "text-button quiet-link" },
          t("food.messages.recipe"),
        );

        recipe.addEventListener("click", () =>
          R.openRecipeDialog(label, selectedRecipe, recipe, () =>
            status(
              t("food.messages.allow_pop_ups_to_save_the_recipe_as_pdf"),
              "warning",
            ),
          ),
        );
        detail.append(recipe);
      }
      if (!item.food_group_id) {
        const card = R.dom("section", { class: "food-item guest-food-choice" }),
          choice = R.dom(
            "button",
            { type: "button", class: "food-interest-choice guest-response" },
            label,
          );
        card.dataset.itemId = item.id;
        choice.dataset.itemId = item.id;
        choice.setAttribute("aria-label", label);
        choice.setAttribute("aria-pressed", String(!!mine));
        choice.disabled =
          confirmed ||
          foodInterestSaving ||
          foodSavePending ||
          (!!item.archived_at && !mine);
        const quantityLabel = R.dom(
            "label",
            { class: "guest-food-quantity" },
            t("Quantity"),
          ),
          quantity = R.dom("input", {
            type: "number",
            min: "1",
            max: String(
              Math.min(
                1000,
                item.archived_at ? mine : Math.max(mine, available + mine),
              ),
            ),
            step: "1",
            value: String(mine || view.quantities.get(item.id) || 1),
          });
        quantity.dataset.itemId = item.id;
        quantity.addEventListener("input", () => {
          if (!mine) view.quantities.set(item.id, quantity.value);
        });
        quantity.setAttribute(
          "aria-label",
          t("Quantity for {item}", { item: label }),
        );
        quantity.disabled = choice.disabled;
        quantityLabel.append(quantity);
        const feedback = R.dom("p", {
          class: "micro food-quantity-feedback",
          role: "alert",
        });
        feedback.hidden = true;
        const valid = () => {
          const n = Number(quantity.value),
            max = Number(quantity.max);
          const ok =
            quantity.value !== "" && Number.isInteger(n) && n >= 1 && n <= max;
          feedback.hidden = ok;
          feedback.textContent = ok
            ? ""
            : t("Select between 1 and {max}.", { max });
          return ok;
        };
        quantity.addEventListener("change", () => {
          if (valid() && mine && Number(quantity.value) !== mine)
            saveFood(view, item.id, Number(quantity.value), quantity);
        });
        choice.addEventListener("click", () => {
          if (mine) saveFood(view, item.id, 0, choice);
          else if (valid()) saveFood(view, item.id, Number(quantity.value), choice);
          else quantity.focus();
        });
        card.append(
          choice,
          quantityLabel,
          R.dom(
            "p",
            { class: "micro food-availability" },
            t("Needed: {needed} · Still available: {available} · {unit}", {
              needed: item.quantity_needed,
              available,
              unit: t(
                window.RSVP_I18N.unitSource(item.quantity_type || "Piece(s)"),
              ),
            }),
          ),
          feedback,
        );
        if (description) {
          const note = detail.querySelector(".guest-food-note");
          if (note) card.append(note);
        }

        if (detail.childElementCount) {
          wrap.className = "guest-food-information";
          heading.replaceChildren(
            document.createTextNode(
              [
                description ? t("interface.messages.guest_note") : null,
                selectedRecipe ? t("food.messages.recipe") : null,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          );
          wrap.append(heading, detail);
          card.append(wrap);
        }
        categoryHost(item.category).append(card);
      } else {
        wrap.append(heading, detail);
        groupHosts.get(item.food_group_id).append(wrap);
      }
    }
    for (const section of [...categorySections.values()].reverse())
      if (!section.querySelector(".guest-food-choice")) section.remove();
    if (!get("foodList").childElementCount)
      get("foodList").append(R.dom("p", { class: "small" }, t("No more dishes are needed.")));
    get("confirmFood").classList.toggle("hidden", confirmed || !claimed.length);
    get("confirmFood").disabled = foodInterestSaving || foodSavePending;
    get("foodHint").textContent = "";
  }
  async function saveFoodGroup(view, group, quantity, button) {
    const { menu } = view;
    if (menu.closed || declinedFood(menu) || foodSavePending || foodConfirmSaving || foodInterestSaving) return;
    foodSavePending = true;
    button.disabled = true;
    try {
      if (previewTarget) {
        for (const id of group.item_ids || []) {
          const old =
              menu.claims.find((c) => c.food_item_id === id)?.quantity ||
              0,
            item = menu.items.find((i) => i.id === id);
          if (item) item.claimed_total += (quantity ? 1 : 0) - old;
          menu.claims = menu.claims.filter(
            (c) => c.food_item_id !== id,
          );
          if (quantity)
            menu.claims.push({ food_item_id: id, quantity: 1 });
        }
      } else {
        const { error } = await foodRpc(menu, "set_household_food_group", {
          p_code: code,
          p_group_id: group.id,
          p_quantity: quantity,
        });
        await loadFood();
        status(
          error ? t("interface.messages.food_group_error") : t("foodSaved"),
          error ? "error" : "success",
        );
      }
    } catch (error) {
      status(R.safeError(error), "error");
    } finally {
      foodSavePending = false;
      button.disabled = false;
      renderFood();
    }
  }
  async function saveFood(view, itemId, quantity, button) {
    const { menu, get } = view;
    if (
      menu.closed || declinedFood(menu) ||
      !Number.isInteger(quantity) ||
      quantity < 0 ||
      quantity > 1000 ||
      foodSavePending ||
      foodConfirmSaving
    )
      return;
    const notes =
      menu.claims.find((claim) => claim.food_item_id === itemId)?.notes ??
      null;
    const restoreFocus =
      document.activeElement === button && button.tagName === "INPUT";
    foodSavePending = true;
    button.disabled = true;
    try {
      if (previewTarget) {
        const item = menu.items.find((item) => item.id === itemId),
          old =
            menu.claims.find((claim) => claim.food_item_id === itemId)
              ?.quantity || 0;
        if (
          !item ||
          quantity >
            Math.max(
              old,
              (item.quantity_needed || 0) - (item.claimed_total || 0) + old,
            )
        )
          return;
        item.claimed_total += quantity - old;
        menu.claims = menu.claims.filter(
          (claim) => claim.food_item_id !== itemId,
        );
        if (quantity)
          menu.claims.push({ food_item_id: itemId, quantity, notes });
        status(t("foodSaved"), "success");
      } else {
        const { error } = await foodRpc(menu, "set_household_food_claim", {
          p_code: code,
          p_food_item_id: itemId,
          p_quantity: quantity,
          p_notes: notes,
        });
        status(
          error ? R.safeError(error) : t("foodSaved"),
          error ? "error" : "success",
        );
        await loadFood();
      }
    } catch (error) {
      status(R.safeError(error), "error");
    } finally {
      foodSavePending = false;
      button.disabled = false;
      renderFood();
      if (restoreFocus && view.root.isConnected) {
        const current = Array.from(
          get("foodList").querySelectorAll("input[data-item-id]"),
        ).find((n) => n.dataset.itemId === itemId);
        if (current && !current.disabled)
          current.focus({ preventScroll: true });
      }
    }
  }
  function foodSelectionSignature(menu) {
    return JSON.stringify(
      (menu?.claims || [])
        .map((c) => [c.food_item_id, c.quantity])
        .sort((a, b) => a[0].localeCompare(b[0])),
    );
  }
  function reviewFood(view) {
    const { menu, get } = view;
    if (
      menu.closed || declinedFood(menu) ||
      !menu?.claims?.length ||
      foodInterestSaving ||
      foodConfirmSaving ||
      foodSavePending
    )
      return;
    view.review = foodSelectionSignature(menu);
    view.confirmError = "";
    renderFood();
    get("foodReviewTitle").focus();
  }
  function renderFoodReview(view) {
    const { menu, get, id } = view;
    const review = get("foodReview");
    if (
      view.review &&
      (menu.closed || view.review !== foodSelectionSignature(menu))
    ) {
      view.review = null;
      status(t("interface.messages.food_review_changed"), "warning");
    }
    const returning = returningForFood(menu),
      confirmed = !!menu.confirmed,
      readOnly = menu.closed || declinedFood(menu),
      commitmentsOnly = hasClaims(menu) && readOnly,
      show = commitmentsOnly || confirmed || !!view.review,
      hideSelection = readOnly || show || menu.stage === "interest" || menu.interest !== true;
    const followup = get("foodFollowup");
    followup.textContent = t("interface.messages.food_followup");
    followup.classList.toggle("hidden", returning || commitmentsOnly || !menu?.claims?.length);
    review.classList.toggle("hidden", !show);
    if (view === eventFood) {
      const foodCard = $("foodCard");
      foodCard.classList.toggle("food-reviewing", show);
      foodCard.querySelector("h2").classList.toggle("hidden", commitmentsOnly || (returning && confirmed));
    }
    view.intro.classList.toggle("hidden", show || readOnly || !view.intro.textContent);
    get("foodInterestHost").classList.toggle("hidden",
      returning || show || (view.card && !hideSelection) || (readOnly && menu.interest == null));
    get("foodList").classList.toggle("hidden", hideSelection);
    get("foodSelectionPrompt")?.classList.toggle("hidden", hideSelection);
    get("confirmFood").textContent = t("interface.messages.food_review");
    get("confirmFood").classList.toggle(
      "hidden",
      readOnly || show ||
        !menu?.claims?.length ||
        menu?.interest !== true ||
        menu?.stage === "interest",
    );
    if (!show) {
      review.replaceChildren();
      review.foodRenderKey = null;
      return;
    }
    const renderKey = JSON.stringify([
      foodSelectionSignature(menu),
      language,
      confirmed,
      returning,
      commitmentsOnly,
      foodConfirmSaving,
      view.confirmError,
      (menu.items || []).map((i) => [i.id, i.name_en, R.resolveRecipe(R.recipeTexts(i), language)]),
    ]);
    if (review.foodRenderKey === renderKey) return;
    review.foodRenderKey = renderKey;
    R.closePopups();
    review.replaceChildren();
    const title = R.dom(
      "h3",
      { id: id("foodReviewTitle") },
      t(confirmed && (returning || commitmentsOnly) ? "interface.messages.you_are_bringing" : "interface.messages.food_review"),
    );
    title.tabIndex = -1;
    const summary = R.dom("section", {
      class: "guest-response rsvp-review-session food-review-summary",
    });
    summary.append(title);
    if (confirmed) {
      const message = R.dom(
        "p",
        { class: "small", role: "status" },
        t("foodDone"),
      );
      message.setAttribute("role", "status");
      review.append(message);
    }
    review.append(summary);
    const list = R.dom("ul", { class: "food-review-list" });
    for (const claim of menu.claims || []) {
      const item = menu.items.find((i) => i.id === claim.food_item_id),
        name = item
          ? translated(
              "food:" + item.id + ":name",
              { en: item.name_en },
              item.name_en,
            )
          : t("food.messages.food_item"),
        row = R.dom("li");
      row.append(R.dom("span", {}, claim.quantity + " × " + name));
      const selectedRecipe = R.resolveRecipe(R.recipeTexts(item), language);
      if (selectedRecipe) {
        const button = R.dom(
          "button",
          { type: "button", class: "text-button quiet-link" },
          t("food.messages.recipe"),
        );
        button.setAttribute(
          "aria-label",
          t("food.messages.recipe") + " · " + name,
        );

        button.addEventListener("click", () =>
          R.openRecipeDialog(name, selectedRecipe, button, () =>
            status(
              t("food.messages.allow_pop_ups_to_save_the_recipe_as_pdf"),
              "warning",
            ),
          ),
        );
        row.append(button);
      }
      list.append(row);
    }
    summary.append(list);
    if (commitmentsOnly) {
      review.append(R.dom("p", { class: "small" }, t("interface.messages.food_commitments_contact")));
    } else if (!confirmed) {
      const actions = R.dom("div", { class: "form-actions" }),
        feedback = R.dom("p", { id: id("foodReviewError"), class: "notice form-feedback hidden" }),
        confirm = R.dom(
          "button",
          { id: id("foodReviewConfirm"), type: "button", class: "btn" },
          t(returning ? "interface.messages.confirm_food_choices" : "confirmFood"),
        ),
        back = R.dom(
          "button",
          { type: "button", class: "btn secondary" },
          t("Back to edit"),
        );
      feedback.setAttribute("role", "alert");
      confirm.disabled = back.disabled = foodConfirmSaving;
      confirm.addEventListener("click", () => confirmFood(view));
      back.addEventListener("click", () => {
        view.review = null;
        R.closePopups();
        renderFood();
        get("confirmFood").focus();
      });
      actions.append(feedback, back, window.RSVP_INLINE.markAction(confirm, "save"));
      review.append(actions);
      if (view.confirmError) {
        R.showStatus(feedback, view.confirmError, "error");
        confirm.setAttribute("aria-describedby", feedback.id);
      }
    }
  }
  async function confirmFood(view) {
    const { menu, get } = view;
    if (
      (!code && !previewTarget) ||
      menu.closed || declinedFood(menu) ||
      !view.review ||
      foodInterestSaving ||
      foodConfirmSaving ||
      foodSavePending
    )
      return;
    if (view.review !== foodSelectionSignature(menu)) {
      view.review = null;
      renderFood();
      status(t("interface.messages.food_review_changed"), "warning");
      return;
    }
    const restoreFocus = document.activeElement === get("foodReviewConfirm");
    foodConfirmSaving = true;
    view.confirmError = "";
    renderFoodReview(view);
    try {
      if (previewTarget) {
        menu.confirmed = true;
        view.review = null;
        renderFood();
        status(t("foodDone"), "success");
        return;
      }
      const { error } = await foodRpc(menu, "confirm_household_food", {
        p_code: code,
        p_expected_claims: JSON.parse(view.review).map(
          ([food_item_id, quantity]) => ({ food_item_id, quantity }),
        ),
      });
      if (error) {
        await loadFood();
        if (view.review && !view.menu?.confirmed)
          view.confirmError = R.safeError(error);
        return;
      }
      view.review = null;
      await loadFood();
      status(t("foodDone"), "success");
    } finally {
      foodConfirmSaving = false;
      if (foodState?.menus) {
        for (const panel of sessionFood.values()) renderFoodReview(panel);
      } else if (foodState) renderFoodReview(eventFood);
      if (returningForFood(view.menu) && view.menu.confirmed) {
        (savedFoodSummary(view) || get("foodReviewTitle"))?.focus({ preventScroll: true });
      } else if (restoreFocus && document.activeElement === document.body) {
        const target = savedFoodSummary(view) || get("foodReviewConfirm") || get("confirmFood");
        if (target && !target.classList.contains("hidden")) target.focus();
      }
    }
  }
  async function openPreview() {
    const signIn = $("guestPreviewSignIn");
    signIn.href = R.guestPreviewURL(previewTarget, true);
    const { data, error } = await R.adminRpc("admin_guest_preview", {
      p_household_id: ["sample", "landing"].includes(previewTarget)
        ? null
        : previewTarget,
      p_sample: previewTarget === "sample",
    });
    if (error || !data?.eventData) {
      const needsSignIn = ["PT401", "AUTH_SESSION_MISSING"].includes(
        error?.code,
      );
      signIn.classList.toggle("hidden", !needsSignIn);
      status(
        needsSignIn
          ? t("Sign in with an administrator account to open this preview.")
          : t(R.safeError(error)),
        "warning",
      );
      return;
    }
    eventData = data.eventData;
    invitation = data.invitation;
    rsvpCommentDraft = invitation?.household?.rsvp_comment || "";
    foodState = eventData.event?.food_enabled === false ? null : data.food;
    indexEventTranslations();
    $("languageSwitcher").classList.remove("hidden");
    $("codeCard").classList.toggle("hidden", !!invitation);
    for (const input of $("codeForm").elements) input.disabled = true;
    if (previewTarget === "landing") {
      const samplePreview = R.dom("a", { id: "guestPreviewSample", class: "btn secondary" });
      samplePreview.href = R.guestPreviewURL("sample");
      $("codeCard").append(samplePreview);
    }
    $("foodCard").classList.toggle("hidden", !foodState);
    await setLanguage(
      invitation?.household?.language ||
        eventData.event.default_language ||
        language,
    );
    if (photoStore && invitation?.household && photosEnabled()) {
      const refreshPhotos = () => { if (!document.hidden) void photoStore.refresh(); };
      window.addEventListener("focus", refreshPhotos);
      window.addEventListener("online", refreshPhotos);
      document.addEventListener("visibilitychange", refreshPhotos);
      window.addEventListener("pagehide", () => photoStore.activateInvitation());
      window.addEventListener("pageshow", event => { if (event.persisted) activateGuestPhotos(); });
      activateGuestPhotos();
    }
  }
  function indexEventTranslations() {
    contentTranslations.clear();
    for (const entry of eventData.translations || []) {
      if (!contentTranslations.has(entry.content_key))
        contentTranslations.set(entry.content_key, {});
      contentTranslations.get(entry.content_key)[entry.language_code] =
        entry.content_value;
    }
  }
  async function init() {
    const rawCode = previewTarget ? null : R.getInviteCode();
    // Clean the query before any network calls, even when the event is unpublished.
    $("languageSwitcher").classList.toggle("hidden", !rawCode);
    $("adminLink").classList.toggle("hidden", !!rawCode);
    if (window.location.search)
      history.replaceState(
        history.state,
        "",
        window.location.pathname + window.location.hash,
      );
    await window.RSVP_I18N.load();
    language = window.RSVP_I18N.language;
    $("languageSwitcher").addEventListener("click", (e) => {
      const button = e.target.closest("[data-language]");
      if (button) setLanguage(button.dataset.language, !previewTarget);
    });
    if (!previewTarget)
      $("codeForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const candidate = $("inviteCode").value.toUpperCase().trim();
        if (!R.codePattern.test(candidate)) {
          status(
            window.RSVP_I18N.t("interface.messages.invalid_invitation_code"),
            "warning",
          );
          return;
        }
        window.location.assign(R.invitationURL(candidate));
      });
    $("rsvpForm").addEventListener("submit", reviewRsvp);
    $("rsvpNext").addEventListener("click", advanceFromRsvp);
    $("foodNext").addEventListener("click", advanceFromFood);
    $("accommodationNext").addEventListener("click", () => {
      if (accommodation.validate(true)) advanceToComment();
    });
    narrowResponseScreen.addEventListener("change", renderResponseActions);
    if (typeof ResizeObserver === "function")
      new ResizeObserver(measureResponseFooter).observe($("guestResponseFooter"));
    window.visualViewport?.addEventListener("resize", measureResponseFooter);
    window.visualViewport?.addEventListener("scroll", measureResponseFooter);
    $("rsvpRows").addEventListener("change", (event) => {
      if (!event.target.matches('input[type="radio"][form="rsvpForm"]')) return;
      clearRsvpValidation();
      accommodation?.refreshAttendance();
      // Attendance can hide a menu or leave it read-only. Keep the item
      // controls and quantity drafts in place while editing RSVP answers.
      if (foodState) {
        const schedule = invitationSchedule();
        for (const view of foodState.menus ? sessionFood.values() : [eventFood]) {
          const hasFood = hasClaims(view.menu);
          renderFoodScope(view, schedule);
          if (hasFood) renderFoodReview(view);
        }
      }
      renderResponseActions();
    });
    $("confirmRsvp").addEventListener("click", confirmRsvp);
    $("editRsvp").addEventListener("click", editRsvp);
    $("retryResponseFood").addEventListener("click", async () => {
      await loadFood();
      if (foodAccess === "failed") $("retryResponseFood").focus();
      else if (combinedResponseAvailable()) $("reviewResponses").focus();
      else if (canReviewRsvp()) $("saveRsvp").focus();
    });
    if (previewTarget) {
      $("adminLink").classList.add("hidden");
      window.addEventListener("hashchange", () => {
        if (R.guestPreviewTarget() !== previewTarget) window.location.reload();
      });
      await openPreview();
      return;
    }
    const refreshFood = () => {
      if (foodState && !foodInterestSaving && !foodSavePending && !foodConfirmSaving && !document.hidden) loadFood();
    };
    const refreshPhotos = () => {
      if (photosEnabled() && !document.hidden && photoStore?.invitationScope) void photoStore.refresh();
    };
    const refreshVisibleInvitation = () => {
      refreshFood();
      refreshPhotos();
    };
    const guestRefresh = setInterval(() => {
      refreshFood();
      if (!photosEnabled()) return;
      const settings = photoStore?.getSettings();
      if (settings && !settings.uploadsOpen && !settings.albumEnabled) refreshPhotos();
    }, 30000);
    window.addEventListener("focus", refreshVisibleInvitation);
    window.addEventListener("online", refreshPhotos);
    document.addEventListener("visibilitychange", refreshVisibleInvitation);
    document.addEventListener("visibilitychange", acknowledgeVisibleVisit);
    document.addEventListener("prerenderingchange", acknowledgeVisibleVisit);
    if (photoStore) {
      window.addEventListener("pagehide", () => photoStore.activateInvitation());
      window.addEventListener("pageshow", (event) => {
        if (event.persisted && invitation?.household) activateGuestPhotos();
      });
    }
    window.addEventListener("pagehide", event => {
      if (!event.persisted) clearInterval(guestRefresh);
    });
    window.addEventListener("pagehide", () => clearTimeout(visitRetryTimer), { once: true });
    await setLanguage(language);
    const db = R.getClient();
    if (!db) {
      $("connectNotice").classList.remove("hidden");
      return;
    }
    $("codeCard").classList.remove("hidden");
    if (rawCode) {
      $("inviteCode").value = rawCode;
      await loadInvitation(rawCode);
    }
  }
  document.addEventListener("DOMContentLoaded", () => {
    init().catch((e) => status(R.safeError(e), "error"));
  });
})();
