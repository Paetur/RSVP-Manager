// Delivery overview presentation only. The controller supplies current data,
// permissions, disclosure state and the existing section/action builders.
(function () {
  "use strict";
  function create({
    R,
    T,
    foodItemName,
    getStore,
    getOverviewStore = getStore,
    updateStatistics,
    getActor,
    ordered,
    invitationOverview,
    planningConfiguration,
    groupLabel,
    languages,
    canPreviewGuest,
    can,
    iconAction,
    editHousehold,
    openInvitationTemplates,
    openInvitationHeadline,
    setDisclosure,
    deliverySection,
    invitationSection,
    managementRpc,
    openRsvp,
    openStay,
    householdFacts,
    adminTime,
    show,
    getSelectionControl = () => null,
    getSelectAllControl = () => null,
    clearSelection = () => false,
    onVisibleHouseholds = () => {},
    getSentState = () => null,
    householdActions,
    invitationChoices,
    actionGlyph,
    retrySent = () => {},
  }) {
    const $ = R.byId;
    let inviteInterestFilter = "all", inviteAttendanceFilter = "all", visibleHouseholdIds = [];
    let inviteSessionFilter = null;
    const languageSelection = new Set(), serviceSelection = new Set();
    const groupSelections = { top: new Set(), relation: new Set() };
    const desktopScreen = matchMedia("(min-width: 1024px)");
    const tabletScreen = matchMedia("(min-width: 512px)");
    const compactAnswers = matchMedia("(max-width: 1024px) and (orientation: portrait), " +
      "(max-width: 1023px) and (max-height: 511px) and (pointer: coarse)");
    const detailScreen = matchMedia("(min-width: 820px)");
    const screenSize = () => desktopScreen.matches ? "desktop" : tabletScreen.matches ? "tablet" : "phone";
    const formatLabels = { messages: "Photo & Text", sms: "Text-Only", email: "interface.messages.email", none: "Needs contact" };
    const formatIcons = { messages: "photo", sms: "chat", email: "mail", none: "warning" };
    const stayLabels = { requested: "Requested", contacted: "Contacted", arranged: "Arranged",
      pending: "Pending", maybe: "Not sure yet", no: "No help" };
    const visibleFields = window.RSVP_ADMIN_PREFERENCES.invitesFields;
    const columnGroups = window.RSVP_ADMIN_PREFERENCES.invitesColumnGroups;
    const requiredFields = window.RSVP_ADMIN_PREFERENCES.invitesRequiredFields;
    const selectionToggle = iconAction("select", T("Select"), null);
    selectionToggle.id = "inviteSelectionToggle";
    selectionToggle.setAttribute("aria-controls", "inviteRows");
    $("inviteMoreFilters").after(selectionToggle);
    const filterSummary = R.dom("div", { class: "invite-active-filters" });
    const filterList = R.dom("ul", { class: "invite-filter-summary" });
    const clearFiltersButton = R.dom("button", { type: "button", class: "invite-clear-filters" });
    filterSummary.hidden = true;
    filterSummary.setAttribute("role", "group");
    filterList.setAttribute("role", "list");
    filterSummary.append(filterList, clearFiltersButton);
    $("inviteFiltersPanel").before(filterSummary);
    let preset, presetOwner, lastScreen;
    const activityReaders = new WeakMap();
    const overviewCounters = new Map();
    const views = window.RSVP_ADMIN_INVITE_VIEWS.create({ R, T, render, resetFilters, counters: overviewCounters,
      selectScreen(value) { preset = value === screenSize() ? null : value; render(); },
    });
    let clipboardBusy = false;
    let selectionOwner, selecting = false;
    let refreshSentRows = () => {}, refreshRowStatuses = () => {};
    const invitationPopupKey = "invites-household-invitation";
    let invitationPopup;

    function refreshInvitationActivity() {
      $("inviteRows")?.querySelectorAll("details[data-invite-household][open]").forEach(
        row => activityReaders.get(row)?.()
      );
    }

    function invitationHouseholdRow(householdId) {
      const id = CSS.escape(householdId);
      return $("inviteRows").querySelector(`[data-invite-household="${id}"], [data-invite-inactive-household="${id}"]`);
    }
    function invitationContext(householdId) {
      const actor = getActor(), store = getStore();
      if (!actor || !can("invites")) return null;
      const household = store.households.find(h => h.id === householdId);
      if (!household) return null;
      return {
        actor, household,
        active: !household.archived_at && store.guests.some(g => g.household_id === householdId && !g.archived_at),
        canEdit: can("invites", "edit"),
        canSend: can("sendInvites") && store.settings?.is_published === true,
        current: window.RSVP_ADMIN_OVERVIEW.invitationRecords(store, householdId).find(record => record.status !== "cancelled"),
      };
    }
    function inviteDeliveryRecord(body, id) {
      if (!id) return null;
      const recordId = CSS.escape(id);
      return body.querySelector(`[data-delivery-id="${recordId}"]`) || body.querySelector(`[data-delivery-log-queue-id="${recordId}"]`);
    }
    function focusDeliveryRecord(popup, id) {
      const { body, heading } = popup;
      const record = inviteDeliveryRecord(body, id);
      for (let item = record; item && item !== body; item = item.parentElement)
        if (item.matches("details")) item.open = true;
      const bucket = record?.closest("[data-invite-delivery-submenu]");
      const focus = (record?.hasAttribute("data-primary-delivery") &&
        body.querySelector('[data-mark-delivery-ready]:enabled, [data-invite-action="copy"]:enabled')) ||
        record?.querySelector(":scope > summary") || bucket?.querySelector(":scope > summary") || heading;
      focus.focus({ preventScroll: true });
      focus.scrollIntoView({ block: "nearest" });
    }
    function hasInvitationEdits(popup) {
      return Boolean(popup.dialog.querySelector('[aria-busy="true"], .inline-confirmation[open]')) ||
        [...popup.body.querySelectorAll("form")].some(form => form.dataset.dirty === "true" || window.RSVP_I18N.isDirty(form));
    }
    function reconcileInvitation(recordId) {
      const popup = invitationPopup;
      if (!popup?.dialog.open) return false;
      const { dialog, body, heading, context: previous } = popup;
      const context = invitationContext(dialog.dataset.householdId);
      if (!context || context.actor !== previous.actor || previous.active !== context.active ||
          (previous.canEdit && !context.canEdit) || (previous.canSend && !context.canSend)) {
        dialog.close();
        return false;
      }
      if (recordId) popup.focusRecordId = recordId;
      if (popup.picker?.open || hasInvitationEdits(popup)) {
        popup.refreshPending = true;
        return true;
      }
      popup.refreshPending = false;
      popup.context = context;
      const focused = document.activeElement;
      const previousAction = focused?.closest("[data-invite-action]")?.dataset.inviteAction;
      const previousBucket = focused?.closest("[data-invite-delivery-submenu]")?.dataset.inviteDeliverySubmenu;
      const previousRecord = focused?.closest("[data-delivery-id], [data-delivery-log-queue-id]");
      const openRecords = [...body.querySelectorAll("details[open][data-delivery-id], details[open][data-delivery-log-queue-id]")];
      for (const form of body.querySelectorAll("form")) window.RSVP_I18N.markClean(form);
      renderInvitationPopup(popup);
      for (const old of openRecords) {
        const latest = inviteDeliveryRecord(body, old.dataset.deliveryId || old.dataset.deliveryLogQueueId);
        if (latest?.matches("details")) latest.open = true;
      }
      const target = popup.focusRecordId || previousRecord?.dataset.deliveryId || previousRecord?.dataset.deliveryLogQueueId;
      popup.focusRecordId = null;
      if (target) focusDeliveryRecord(popup, target);
      else if (previousAction) (body.querySelector(`[data-invite-action="${previousAction}"]:enabled`) || heading).focus({ preventScroll: true });
      else if (previousBucket) (body.querySelector(`[data-invite-delivery-submenu="${previousBucket}"] > summary`) || heading).focus({ preventScroll: true });
      else if (!focused?.isConnected) heading.focus({ preventScroll: true });
      return true;
    }
    function canRemind(id) {
      const latest = getOverviewStore().households.find(h => h.id === id);
      const model = currentModel(id);
      return can("invites", "edit") && getStore().settings?.is_published && model?.latest?.status === "sent" &&
        !model.replied && latest && latest.rsvp_state !== "locked" && !latest.latest_rsvp_submission_id;
    }
    function revealReminder(id) {
      if (invitationPopup?.context.household.id !== id || !canRemind(id)) return;
      const body = invitationPopup.body;
      const form = body.querySelector('[data-primary-delivery] form[data-form-key*=":reminder:"]');
      if (!form) return;
      const message = form.querySelector("textarea") || form;
      for (let node = message.parentElement; node && node !== body; node = node.parentElement)
        if (node.matches("details")) node.open = true;
      message.focus({ preventScroll: true });
      message.scrollIntoView({ block: "nearest" });
    }
    function chooseDraftTemplate(popup, trigger, actions, description) {
      const { household } = popup.context;
      const dialog = window.RSVP_POPUPS.create("template-choice:" + household.id,
        { class: "invite-template-picker" }, trigger);
      popup.picker = dialog;
      const title = T("Invitation templates");
      dialog.setAttribute("aria-label", title);
      const header = R.dom("header", { class: "rsvp-popup-header" });
      const labels = R.dom("div");
      labels.append(R.dom("p", { class: "rsvp-popup-household" }, R.householdName(household)),
        R.dom("h2", {}, title));
      header.append(labels);
      const content = R.dom("div", { class: "rsvp-popup-content" });
      const context = R.dom("p", { class: "micro", id: "inviteTemplateContext" }, description);
      dialog.setAttribute("aria-describedby", context.id);
      content.append(context);
      let selected;
      for (const template of actions.matches) {
        const option = R.dom("button", { type: "button", class: "btn secondary invite-template-option" });
        const preview = R.dom("small", { id: "inviteTemplatePreview-" + template.id }, actions.preview(template));
        option.setAttribute("aria-label", template.name);
        option.setAttribute("aria-describedby", preview.id);
        option.append(R.dom("strong", {}, template.name), preview);
        option.addEventListener("click", () => {
          if (!dialog.open) return;
          selected = template;
          dialog.close();
        });
        content.append(option);
      }
      const cancel = R.dom("button", { type: "button", class: "btn secondary" }, T("Cancel"));
      cancel.addEventListener("click", () => dialog.close());
      content.append(cancel);
      dialog.append(header, content);
      $("adminApp").append(dialog);
      return new Promise(resolve => {
        dialog.addEventListener("close", () => {
          popup.picker = null;
          resolve(selected);
        }, { once: true });
        dialog.openInline();
      });
    }
    function invitationToolbar(popup, transitions) {
      const { household, current, actor, canEdit, canSend } = popup.context;
      const { id, language } = household;
      if (current) popup.override = null;
      const model = currentModel(id);
      let actions = householdActions(id, popup.override);
      if (!model || !actions) return null;
      const status = current?.status, sending = getSentState(id);
      const labels = { draft: "Draft", ready: "Ready", sent: "Sent", failed: "Failed" };
      const bar = R.dom("div", { class: "invite-delivery-toolbar" });
      bar.dataset.inviteActions = "";
      const info = R.dom("div", { class: "invite-delivery-info" });
      const recipient = R.dom("span");
      const format = () => formatLabels[window.RSVP_ADMIN_OVERVIEW.invitationFormat(actions.method)];
      const languageName = languages(language).find(([code]) => code === language)?.[1];
      const updateRecipient = () => {
        const legacy = current?.channel === "manual" ? "Manual" : current?.channel === "postal" ? "interface.messages.postal" : null;
        recipient.textContent = [(current || !canEdit) && T(legacy || format()), model.contactName,
          languageName || language?.toUpperCase()].filter(Boolean).join(" · ");
        if (!current && actions.recipient)
          recipient.append(R.dom("small", { class: "invite-recipient-address" }, actions.recipient));
      };
      updateRecipient();
      info.append(actionGlyph("mail"), recipient);
      const state = R.dom("span", { class: "invite-delivery-state" },
        T(sending === "pending" ? "Recording…" : sending === "retry" ? "Retry" : labels[status] || "No draft"));
      state.dataset.inviteActionState = "";
      state.setAttribute("role", "status");
      info.append(state);
      const controls = R.dom("div", { class: "invite-delivery-controls" });
      const note = R.dom("p", { class: "micro" });
      note.setAttribute("role", "status");
      bar.append(info, controls, note);

      // Only the two shared bulk labels use optional plural suffixes in EN, FO and DE.
      const single = label => T(label).replace(/\((?:s|ar|en)\)(?=\s|$)/u, "");
      function add(key, icon, label, primary, control) {
        const button = control || R.dom("button", { type: "button", disabled: true });
        button.dataset.inviteAction = key;
        button.className = primary && !button.disabled ? "btn" : "btn secondary";
        button.replaceChildren(actionGlyph(icon), R.dom("span", {}, label));
        controls.append(button);
        return button;
      }
      function action(key, icon, label, primary, enabled, run) {
        const button = R.dom("button", { type: "button", disabled: !enabled });
        button.addEventListener("click", run);
        return add(key, icon, label, primary, button);
      }
      controls.addEventListener("click", event => {
        const fresh = invitationContext(id);
        if (bar.isConnected && fresh?.actor === actor && fresh.active &&
            fresh.current?.id === current?.id && fresh.current?.revision === current?.revision &&
            getSentState(id) === sending && !hasInvitationEdits(popup)) return;
        event.stopImmediatePropagation();
        note.textContent = T(hasInvitationEdits(popup)
          ? "interface.messages.unsaved_changes_select_save_to_update_the_database" : "Changed. Try again.");
      }, true);

      async function makeDraft(event) {
        const button = event.currentTarget;
        if (button.disabled || popup.picker) return;
        let choice;
        if (actions.matches.length > 1) {
          choice = await chooseDraftTemplate(popup, button, actions,
            [single("Make draft(s)"), T(format()), languageName || language?.toUpperCase()].filter(Boolean).join(" · "));
          if (popup !== invitationPopup || !popup.dialog.open || !button.isConnected) return;
          if (!choice) {
            if (popup.refreshPending) reconcileInvitation();
            return;
          }
        }
        button.disabled = true;
        const choices = bar.querySelector(".invitation-formats");
        if (choices) choices.disabled = true;
        bar.setAttribute("aria-busy", "true");
        note.textContent = T("Please wait while drafts are updated…");
        let created;
        try {
          created = await actions.create(choice);
        } catch (error) {
          note.textContent = R.safeError(error);
        } finally {
          bar.removeAttribute("aria-busy");
          if (choices) choices.disabled = false;
          if (popup === invitationPopup && created) reconcileInvitation(created);
          else if (popup === invitationPopup && created === false) {
            // A concurrent delivery or template edit may have changed the available actions.
            reconcileInvitation();
            const toolbar = popup.body.querySelector("[data-invite-actions]");
            if (toolbar) {
              toolbar.querySelector(".micro").textContent = T("Changed. Try again.");
              toolbar.querySelector('[data-invite-action="draft"]:enabled')?.focus({ preventScroll: true });
            }
          } else if (button.isConnected) {
            button.disabled = false;
            button.focus({ preventScroll: true });
          }
        }
      }

      if (sending) {
        if (sending === "retry")
          action("retry", "restore", T("Retry"), true, canSend, () => retrySent(id));
      } else if (status !== "failed") {
        if (!current || status === "draft") {
          if (canEdit) {
            const draft = action("draft", "edit", single("Make draft(s)"), !current, actions.canCreate, makeDraft);
            if (!current) {
              const choices = invitationChoices("Invitation format", actions.method);
              bar.insertBefore(choices.box, info);
              const updateMatches = () => {
                draft.disabled = !actions.canCreate;
                draft.classList.toggle("secondary", draft.disabled);
                if (actions.matches.length > 1) draft.setAttribute("aria-haspopup", "dialog");
                else draft.removeAttribute("aria-haspopup");
                note.textContent = !actions.recipient && actions.method !== "none"
                  ? T("Matching contact details required")
                  : T("Invitation templates") + " · " + (actions.matches.length
                    ? actions.matches.map(template => template.name).join(", ") : T("No matching entries."));
              };
              choices.box.addEventListener("change", () => {
                popup.override = choices.read();
                const fresh = householdActions(id, popup.override);
                if (!fresh) return reconcileInvitation();
                actions = fresh;
                updateRecipient();
                updateMatches();
              });
              updateMatches();
            }
            add("ready", "mail", single("Make invitation(s)"), !!current, transitions.ready);
          }
        } else {
          if (transitions.draft) add("draft", "edit", T("Change to Draft"), false, transitions.draft);
          const copy = copyButton(model, status === "sent" ? "sent" : "invitation", "btn secondary");
          add("copy", "copy", T("Copy Invitation"), false, copy);
        }
        if (status === "sent") {
          if (canRemind(id)) {
            action("reminder", "reminder", T("Prepare reminder"), true, true, () => revealReminder(id));
            note.textContent = T("Awaiting reply");
          }
        } else if (canEdit || canSend) {
          action("sent", "sent", T("Mark sent"), true, actions.canRecord, () => {
            if (!actions.record()) note.textContent = T("Changed. Try again.");
          });
          if (!getStore().settings?.is_published)
            note.textContent = [note.textContent, T("Publish the event to activate sending.")].filter(Boolean).join(" · ");
          else if (status === "ready" && canSend)
            note.textContent = T(actions.canRecord ? "interface.messages.saving_a_draft_or_marking_it_ready_does_not_send_a_message_review" :
              "interface.messages.refresh_and_save_this_delivery_again_before_sending");
        }
      }
      return bar;
    }
    function renderInvitationPopup(popup) {
      const { body, householdName, context: { household, active, current } } = popup;
      const { sections, transitions } = active ? invitationSection(household, current)
        : { sections: deliverySection(household, { historyOnly: true }) };
      const toolbar = active && invitationToolbar(popup, transitions);
      if (active) {
        const key = "invite-household:" + household.id + ":invitation:";
        for (const section of sections.querySelectorAll("[data-invite-delivery-submenu]")) {
          const name = section.dataset.inviteDeliverySubmenu;
          setDisclosure(section, key + name, name === (current?.status === "draft" ? "drafts" : "current"));
          const old = body.querySelector(`[data-invite-delivery-submenu="${name}"]`);
          if (old) {
            const emptied = old.querySelector("[data-primary-delivery]") && !section.querySelector("[data-delivery-id]");
            section.open = old.open && !emptied;
          }
        }
      } else sections.open = true;
      householdName.textContent = R.householdName(household);
      body.replaceChildren(...(toolbar ? [toolbar, sections] : [sections]));
    }
    function openInvitation(householdId, trigger, recordId, revealCurrent = false) {
      const context = invitationContext(householdId);
      if (!context || !trigger?.isConnected || invitationPopup) return;
      const dialog = window.RSVP_POPUPS.create(invitationPopupKey, { class: "invite-invitation-dialog" }, trigger);
      dialog.dataset.householdId = householdId;
      const header = R.dom("header", { class: "rsvp-popup-header invite-invitation-dialog-heading" });
      const labels = R.dom("div");
      const heading = R.dom("h2", { id: invitationPopupKey + "-heading" }, T("Invitation"));
      heading.tabIndex = -1;
      const householdName = R.dom("p", { id: invitationPopupKey + "-household", class: "rsvp-popup-household" });
      const close = R.dom("button", { type: "button", class: "rsvp-popup-close", title: T("Close") }, "×");
      close.setAttribute("aria-label", T("Close"));
      const body = R.dom("div", { class: "rsvp-popup-content" });
      labels.append(householdName, heading);
      header.append(labels, close);
      dialog.append(header, body);
      dialog.setAttribute("aria-labelledby", `${householdName.id} ${heading.id}`);
      const popup = { dialog, body, heading, householdName, context };
      invitationPopup = popup;
      const retry = () => { if (popup.refreshPending) reconcileInvitation(); };
      const observer = new MutationObserver(retry);
      observer.observe(dialog, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-busy"] });
      dialog.addEventListener("change", event => {
        const form = event.target.closest("form");
        if (!form) return;
        form.dataset.dirty = String([...form.querySelectorAll("[data-clean-original]")].some(control =>
          (control.type === "checkbox" || control.type === "radio" ? String(control.checked) : control.value) !== control.dataset.cleanOriginal));
        queueMicrotask(retry);
      });
      dialog.addEventListener("rsvp:form-saved", event => {
        const form = event.target;
        if (!form.matches("form")) return;
        window.RSVP_I18N.markClean(form);
        form.dataset.dirty = "false";
        popup.focusRecordId = form.closest("[data-delivery-id]")?.dataset.deliveryId;
      });
      close.addEventListener("click", () => {
        if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
      });
      dialog.addEventListener("close", () => {
        observer.disconnect();
        popup.picker?.close();
        invitationPopup = null;
        for (const form of body.querySelectorAll("form")) window.RSVP_I18N.markClean(form);
        if (trigger.isConnected && !trigger.disabled && trigger.getClientRects().length) return;
        const row = invitationHouseholdRow(householdId);
        const matchingTrigger = trigger.matches(".invite-review-action") ? row?.querySelector(".invite-review-action") :
          row?.querySelector("[data-invitation-popup-trigger]");
        const attentionTrigger = trigger.dataset.attention &&
          $("inviteAttentionList").querySelector('[data-attention="' + CSS.escape(trigger.dataset.attention) + '"]');
        const replacement = [attentionTrigger || (views.current === "attention" ? $("inviteAttentionTab") : null),
          matchingTrigger, row?.querySelector("[data-invitation-popup-trigger]"),
          row?.querySelector(":scope > summary"), $("inviteSearchToggle")]
          .find(control => control?.getClientRects().length);
        replacement?.focus({ preventScroll: true });
      }, { once: true });
      renderInvitationPopup(popup);
      $("adminApp").append(dialog);
      dialog.openInline();
      if (recordId || revealCurrent) {
        if (!recordId && !context.current && context.active)
          body.querySelector('[data-invite-delivery-submenu="logs"]').open = true;
        focusDeliveryRecord(popup, recordId || context.current?.id);
      } else heading.focus({ preventScroll: true });
    }
    function popupTrigger(household, kind, expanded = false) {
      const label = T(kind === "rsvp" ? "RSVP" : "Invitation");
      const trigger = R.dom("button", { type: "button", class: expanded ? "invite-expanded-popup-action" : "invite-household-launch" });
      if (expanded) {
        trigger.dataset.expandedPopupAction = kind;
        trigger.append(R.dom("span", { class: "invite-copy-pill" }, label));
      } else trigger.textContent = label;
      trigger.dataset.invitePopup = kind;
      trigger.setAttribute(`data-${kind}-popup-trigger`, household.id);
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-label", label + " · " + R.householdName(household));
      trigger.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        if (!getActor() || !can("invites") || !trigger.isConnected) return;
        if (kind === "rsvp") openRsvp(household.id, trigger);
        else openInvitation(household.id, trigger);
      });
      return trigger;
    }
    function expandedPopupActions(household, showEdit, showPreview) {
      const name = R.householdName(household);
      const actions = R.dom("div", { class: "invite-expanded-popup-actions" });
      actions.setAttribute("role", "group");
      actions.setAttribute("aria-label", T("interface.messages.invitation_custom_actions"));
      if (showEdit) {
        const label = T("interface.messages.edit_household") + name;
        const edit = R.dom("button", { type: "button", class: "invite-expanded-popup-action invite-edit-household", title: label });
        edit.dataset.expandedPopupAction = "household";
        edit.setAttribute("aria-label", label);
        edit.setAttribute("aria-haspopup", "dialog");
        edit.append(R.dom("span", { class: "invite-copy-pill" }, T("Household")));
        edit.addEventListener("click", () => editHousehold(household.id, edit));
        actions.append(edit);
      }
      actions.append(popupTrigger(household, "invitation", true), popupTrigger(household, "rsvp", true));
      if (showPreview) {
        const label = T("Preview");
        const preview = R.dom("a", { class: "invite-expanded-popup-action invite-preview", title: label });
        preview.dataset.expandedPopupAction = "preview";
        preview.setAttribute("aria-label", label + " · " + name);
        preview.href = R.guestPreviewURL(household.id);
        preview.target = "_blank";
        preview.rel = "noopener noreferrer";
        preview.append(R.dom("span", { class: "invite-copy-pill" }, label));
        actions.append(preview);
      }
      return actions;
    }
    function countFilterButton(label, count, pressed, measure) {
      const button = R.dom("button", { type: "button", class: "stat-row invite-stat-row" });
      const check = R.dom("i", { class: "invite-stat-check" }, "✓");
      button.setAttribute("aria-pressed", String(pressed));
      check.setAttribute("aria-hidden", "true");
      button.append(R.dom("span", {}, label), check);
      if (count != null) {
        const value = R.dom("b", {}, count);
        if (measure) overviewCounters.set(value, measure);
        button.append(value);
      }
      return button;
    }

    function renderOptionFilter(host, choices, selected, models, value) {
      if (!host) return;
      const counts = new Map(choices.map(([key]) => [key, 0]));
      for (const key of selected) if (!counts.has(key)) selected.delete(key);
      for (const model of models) {
        const key = value(model);
        if (counts.has(key)) counts.set(key, counts.get(key) + 1);
      }
      host.replaceChildren(...choices.map(([key, label], index) => {
        const button = countFilterButton(T(label), counts.get(key), selected.has(key),
          ({ models }) => models.filter(model => value(model) === key).length);
        button.dataset.value = key;
        button.addEventListener("click", () => {
          if (!selected.delete(key)) selected.add(key);
          render();
          host.children[index]?.focus({ preventScroll: true });
        });
        return button;
      }));
    }

    function renderCountFilters(host, choices, selected, data, update) {
      host.replaceChildren(...choices.map(([key, label, count, measure], index) => {
        const button = countFilterButton(T(label), count, selected === key, measure);
        button.dataset[data] = key;
        button.addEventListener("click", () => {
          update(selected === key ? "all" : key);
          render();
          host.children[index]?.focus({ preventScroll: true });
        });
        return button;
      }));
    }

    function renderSessionTabs(sessions) {
      const host = $("inviteSessionTree");
      host.hidden = !can("invites") || sessions.length < 2 || $("overviewPanel").hidden;
      if (host.hidden || !sessions.some(s => s.id === inviteSessionFilter)) inviteSessionFilter = null;
      host.replaceChildren();
      if (host.hidden) return;
      const choices = [{ id: null, name: T("All sessions") }, ...sessions];
      const buttons = choices.map(({ id, name }, index) => {
        const button = R.dom("button", { type: "button" }, name);
        button.dataset.inviteSession = id || "";
        button.setAttribute("aria-pressed", String(id === inviteSessionFilter));
        button.setAttribute("aria-controls", "overviewProgress inviteRows");
        button.addEventListener("click", () => {
          if (id === inviteSessionFilter) return;
          inviteSessionFilter = id;
          render();
          host.children[index]?.focus({ preventScroll: true });
        });
        button.addEventListener("keydown", event => {
          const next = { ArrowLeft: (index + choices.length - 1) % choices.length,
            ArrowRight: (index + 1) % choices.length, Home: 0, End: choices.length - 1 }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          buttons[next].click();
        });
        return button;
      });
      host.append(...buttons);
    }

    function renderGroupTrees(store, all, addActiveFilter) {
      const host = $("inviteGroupTrees");
      if (!host) groupSelections.relation.clear();
      const configured = planningConfiguration().groups;
      const relations = ordered(store.relationGroups, "name");
      const relationOption = group => ({
        key: "group:" + group.id,
        label: group.name,
        matches: ({ h }) => h.relation_group_id === group.id,
      });
      const topKeys = new Set(configured.map(group => group.id));
      const scoped = new Map();
      for (const relation of relations) {
        const options = scoped.get(relation.planning_group_id) || [];
        options.push(relationOption(relation));
        scoped.set(relation.planning_group_id, options);
      }
      const trees = [
        ["top", "Top-level groups", configured.length, configured.map(group => ({
          key: group.id, label: groupLabel(group.id), matches: ({ h }) => h.planning_group_id === group.id,
        }))],
        ["relation", "Relational groups", relations.length, [
          ...configured.flatMap(group => {
            const children = scoped.get(group.id);
            return children ? [{
              key: "planning:" + group.id, label: groupLabel(group.id), children,
              matches: model => model.h.planning_group_id === group.id && children.some(child => child.matches(model)),
            }] : [];
          }),
          ...relations.filter(group => !topKeys.has(group.planning_group_id)).map(relationOption),
        ]],
      ];
      const filters = [];
      host?.replaceChildren();
      for (const [scope, label, count, nodes] of trees) {
        const options = new Map();
        const selected = groupSelections[scope];
        function list(entries) {
          const tree = R.dom("ul", { class: "invite-group-list" });
          for (const entry of entries) {
            const item = R.dom("li");
            const key = scope + ":" + entry.key;
            const button = countFilterButton(entry.label, all.filter(entry.matches).length, selected.has(entry.key),
              ({ models }) => models.filter(entry.matches).length);
            button.dataset.inviteGroup = key;
            button.addEventListener("click", () => {
              if (!selected.delete(entry.key)) selected.add(entry.key);
              render();
              host.querySelector('[data-invite-group="' + CSS.escape(key) + '"]')?.focus({ preventScroll: true });
            });
            options.set(entry.key, entry);
            item.append(button);
            if (entry.children) item.append(list(entry.children));
            tree.append(item);
          }
          return tree;
        }
        if (nodes.length) {
          const tree = R.dom("details", { class: "invite-group-tree" });
          tree.dataset.inviteGroupTree = scope;
          const heading = R.dom("summary");
          heading.append(R.dom("span", {}, T(label)), R.dom("b", {}, count));
          tree.append(heading, list(nodes));
          const defaultOpen = scope === "top" || count <= 4;
          if (host) setDisclosure(tree, "invite-overview-group-tree:" + scope, defaultOpen);
          host?.append(tree);
        }
        const active = [];
        for (const key of selected) {
          const entry = options.get(key);
          if (entry) {
            active.push(entry.matches);
            addActiveFilter(label, entry.label, scope + ":" + key, () => selected.delete(key));
          } else selected.delete(key);
        }
        if (active.length) filters.push(active);
      }
      return model => filters.every(options => options.some(matches => matches(model)));
    }

    function invitationNotSeen(model) {
      return !model.seen && (model.ready || model.sent);
    }

    function currentModel(id) {
      const store = getStore(), household = store.households.find(h => h.id === id && !h.archived_at);
      return household && store.guests.some(g => g.household_id === id && !g.archived_at) ? invitationOverview(household) : null;
    }
    function copyValue(model, kind) {
      if (!model) return null;
      if (kind === "recipient") return ["phone", "email"].includes(model.contactType) ? model.contactValue : null;
      const sent = kind === "sent";
      if (!getStore().settings?.is_published || model.latest?.status !== (sent ? "sent" : "ready") ||
          model.service === "none" && model.latest.channel !== "manual" ||
          model.latest.invitation_code_snapshot && model.latest.invitation_code_snapshot !== model.h.invite_code) return null;
      const text = window.RSVP_INVITATION_TEXT.deliveryMessage(model.h, model.latest, R);
      if (sent && (model.latest.invitation_code_snapshot !== model.h.invite_code || text !== model.latest.message_body)) return null;
      return text;
    }
    function setClipboardBusy(busy) {
      clipboardBusy = busy;
      for (const button of $("adminApp").querySelectorAll("[data-invite-copy]")) {
        const id = button.closest("[data-invite-household]")?.dataset.inviteHousehold || button.closest(".invite-invitation-dialog")?.dataset.householdId;
        button.disabled = busy || !getActor() || !can("invites") || !copyValue(currentModel(id), button.dataset.inviteCopy);
      }
    }
    function copyButton(model, kind, className) {
      const picture = ["invitation", "sent"].includes(kind) && model.latest?.channel !== "sms" && model.latest?.message_image;
      const label = kind === "recipient" ? "Copy contact" : kind === "message" ? "Copy message" : picture ? "Copy picture and text" : "Copy Invitation";
      const control = R.dom("button", { type: "button", class: className,
        disabled: clipboardBusy || !getActor() || !can("invites") || !copyValue(model, kind) });
      control.dataset.inviteCopy = kind;
      control.title = T(label);
      control.setAttribute("aria-label", T(label) + " · " + R.householdName(model.h));
      control.addEventListener("click", async event => {
        event.preventDefault(); event.stopPropagation();
        const actor = getActor(), captured = currentModel(model.h.id), value = copyValue(captured, kind);
        if (clipboardBusy || !actor || !can("invites") || !value || control.disabled) return;
        const attachment = ["invitation", "sent"].includes(kind) && captured.latest?.channel !== "sms"
          ? captured.latest?.message_image : null;
        const image = attachment?.image, queueId = captured.latest?.id, revision = captured.latest?.revision;
        const current = () => {
          const fresh = currentModel(model.h.id);
          return actor === getActor() && can("invites") && control.isConnected && copyValue(fresh, kind) === value &&
            (kind === "recipient" || fresh.latest?.id === queueId && fresh.latest?.revision === revision &&
              (!attachment || fresh.latest?.message_image?.image === image));
        };
        // One clipboard operation at a time also prevents a slower picture
        // preparation from overwriting a later household's recipient/message.
        setClipboardBusy(true);
        try {
          if (attachment) {
            // Call synchronously in this click: Safari needs user activation.
            // The helper supplies promises for conversion rather than awaiting it.
            try {
              await window.RSVP_INVITATION_IMAGE.writeClipboard(attachment, value, { isCurrent: current });
            } catch (error) {
              if (!current()) return;
              await navigator.clipboard.writeText(value);
              if (current()) show(T("Invitation text copied."), "success");
              return;
            }
          } else await navigator.clipboard.writeText(value);
          if (current()) show(T(attachment ? "Picture and text copied. Check the caption after pasting." :
            kind === "message" ? "Invitation text copied." : "Copied"), "success");
        } catch (error) {
          if (current()) show(R.safeError(error), "error");
        } finally { setClipboardBusy(false); }
      });
      return control;
    }
    function replyLabel(model, unsent) {
      if (model.partial) return T("interface.messages.session_partial_reply");
      if (model.replied) return T("Replied");
      if (model.answers) return T("Incomplete");
      return model.sent ? T("Waiting") : unsent;
    }
    function answerBadge(badge, state, text) {
      badge.dataset.state = state;
      if (state === "unavailable") badge.textContent = "–";
      else if (state === "assigned") badge.textContent = text;
      else badge.replaceChildren(actionGlyph(state === "pending" ? "pending" : "answered"), R.dom("span", {}, text));
    }
    function renderFoodAnswer(model, store, badge, expanded, interestStage) {
      badge.dataset.foodInterest = model.foodStatus;
      if (expanded) expanded.replaceChildren(badge);
      badge.className = "invite-answer invite-food-interest";
      const { names } = renderMenuAnswer(model, store, badge, interestStage, !!expanded);
      if (expanded && names) expanded.append(R.dom("small", { class: "muted" }, names));
    }
    function menuAnswer(model, store, interestStage, includeNames) {
      const { interest, quantity, itemIds } = model.food;
      const status = window.RSVP_ADMIN_INVITE_VIEWS.foodStatus(model, store.settings.food_stage);
      const count = !interestStage && quantity
        ? T(quantity === 1 ? "interface.messages.1_item" : "interface.messages.count_items", { count: quantity }) : "";
      // A saved assignment remains visible even when no further reply is due.
      const state = status === "food-confirmed" ? "answered" : status ? "pending" : count ? "assigned" : "unavailable";
      const text = count || (state === "pending" ? T("Pending")
        : typeof interest === "boolean" ? T(interest ? "Yes" : "No") : T("Food confirmed"));
      const names = includeNames && count ? store.food.filter(item => itemIds.includes(item.id)).map(foodItemName).join(", ") : "";
      return { count, names, state, text };
    }
    function renderMenuAnswer(model, store, badge, interestStage, includeNames) {
      const answer = menuAnswer(model, store, interestStage, includeNames);
      const { state, count, text } = answer;
      answerBadge(badge, state, text);
      // A household may already have items for one menu while another is still pending.
      if (count && state === "pending") badge.setAttribute("aria-label", T("Food pending") + " · " + count);
      else badge.removeAttribute("aria-label");
      return answer;
    }
    function sessionReply(model, session, badge) {
      const counts = session.attendance;
      if (!counts) {
        answerBadge(badge, "unavailable", "");
        return;
      }
      const answered = counts.attending + counts.declined;
      const label = session.replied ? "Replied" : answered ? "Draft" : model.sent ? "Waiting" : "No reply";
      badge.className = "invite-status";
      badge.dataset.tone = session.replied ? "positive" : answered || model.sent ? "pending" : "";
      badge.textContent = T(label) + " " + answered + "/" + (answered + counts.pending);
    }
    function sessionFoodLabel(menu, { count, names, state }) {
      if (count) return [state === "pending" ? T("Food pending") : T("Food"), count, names].filter(Boolean).join(" · ");
      if (state === "pending") return T("Food pending");
      if (typeof menu.interest === "boolean") return T(menu.interest ? "Can bring food" : "Can’t bring food");
      return state === "answered" ? T("Food confirmed") : "";
    }
    function stayState(status) {
      return !status ? "unavailable" : status === "pending" ? "pending"
        : status === "no" || status === "arranged" ? "answered" : "follow-up";
    }
    function stayBadge(badge, answer) {
      const status = answer?.status;
      answerBadge(badge, stayState(status), status ? T(stayLabels[status]) : "");
    }
    function stayDetails(household, answer) {
      // Live updates only carry status and revision. Never attach stale request details.
      const saved = answer.revision && getStore().accommodation?.find(a =>
        a.household_id === household.id && a.venue_id === answer.id && a.revision === answer.revision);
      const parts = [];
      if (saved?.people) parts.push(T(saved.people === 1 ? "interface.messages.count_guest"
        : "interface.messages.count_guests", { count: saved.people }));
      if (saved?.arrival && saved.departure) {
        // Date-only values use UTC midnight to avoid daylight-saving shifts.
        const nights = (Date.parse(saved.departure + "T00:00:00Z") - Date.parse(saved.arrival + "T00:00:00Z")) / 86400000;
        if (nights > 0) parts.push(T(nights === 1 ? "1 night" : "{count} nights", { count: nights }));
      }
      return { parts, people: saved?.people };
    }
    function renderAccommodationAnswer(model, badge, expanded) {
      const answers = model.accommodation;
      stayBadge(badge, answers[0]);
      const details = answers.map(answer => {
        const parts = [answer.name];
        if (answers.length > 1) parts.push(T(stayLabels[answer.status]));
        if (expanded) parts.push(...stayDetails(model.h, answer).parts);
        return parts.join(" · ");
      });
      if (expanded) {
        expanded.replaceChildren(badge, ...details.map(line => R.dom("small", { class: "muted" }, line)));
      } else {
        badge.title = details.join("\n");
        if (details.length > 1) badge.setAttribute("aria-label", details.join(", "));
        else badge.removeAttribute("aria-label");
      }
    }
    function overviewModels(store) {
      return ordered(store.households.filter(h => !h.archived_at &&
        store.guests.some(g => g.household_id === h.id && !g.archived_at)), "household_name")
        .map(household => invitationOverview(household, inviteSessionFilter, store))
        .filter(model => !inviteSessionFilter || model.total > 0);
    }
    function renderSendingChecks(list, models, store, scope) {
      const headlines = can("languages") ? new Set(store.content.filter(c =>
        c.content_key === "welcome" && c.content_value?.trim()).map(c => c.language_code)) : null;
      const checks = models.map(model => {
        const { h, latest } = model;
        // Before publication drafts can legitimately contain the link token.
        const validMessage = !latest || (!h.invite_code && latest.status === "draft"
          ? latest.message_body?.includes("{invitation_link}") &&
            !/[{}]/.test((latest.message_body + (latest.message_subject || "")).replaceAll("{invitation_link}", ""))
          : (!latest.invitation_code_snapshot || latest.invitation_code_snapshot === h.invite_code) &&
            window.RSVP_INVITATION_TEXT.deliveryMessage(h, latest, R));
        const issues = window.RSVP_ADMIN_OVERVIEW.invitationChecks(store, model, { ...scope, headlines, validMessage });
        const rank = issues.some(issue => issue.blocking) ? 0 : issues.length ? 1 : 2;
        return { model, issues, rank };
      });
      if (!checks.length) list.append(R.dom("p", { class: "micro" }, T("No matching households.")));
      const labels = ["Blocked", "Review", "Ready"];
      const targets = { household: "Household", rsvp: "RSVP", templates: "Invitation templates",
        headline: "interface.messages.welcome_message_title", invitation: "Invitation" };
      for (const { model, issues, rank } of checks.sort((a, b) => a.rank - b.rank)) {
        const { h } = model, name = R.householdName(h);
        const row = R.dom("article", { class: "sending-check" });
        const identity = R.dom("div");
        identity.append(R.dom("h3", {}, name), R.dom("span", { class: "micro" },
          [T(formatLabels[model.format]), h.language?.toUpperCase()].filter(Boolean).join(" · ")));
        const status = R.dom("span", { class: "sending-status" }, T(labels[rank]));
        status.dataset.state = ["blocked", "review", "ready"][rank];
        status.prepend(actionGlyph(rank === 2 ? "save" : "warning"));
        const actions = R.dom("div", { class: "sending-actions" });
        for (const issue of issues.length ? issues : [{ label: "Invitation", action: "invitation" }]) {
          const { label, action, detail } = issue;
          const language = detail?.language && (store.languages.find(l => l.language_code === detail.language)?.display_name ||
            detail.language.toUpperCase());
          const description = [T(label, { language }), detail?.name, detail?.due && adminTime(detail.due)]
            .filter(Boolean).join(" · ");
          const link = R.dom("button", { type: "button", class: "text-button" }, description);
          const target = action === "household" && !can("households", "edit") ||
            action === "templates" && !can("settings") ? "invitation" : action;
          link.title = T(targets[target]) + " · " + name;
          link.dataset.attention = h.id + ":" + label + ":" + (detail?.name || "");
          link.setAttribute("aria-label", description + " · " + link.title);
          if (["invitation", "household", "rsvp"].includes(target)) link.setAttribute("aria-haspopup", "dialog");
          link.addEventListener("click", () => {
            if (!getActor() || !can("invites")) return;
            if (target === "household") editHousehold(h.id, link);
            else if (target === "templates") openInvitationTemplates();
            else if (target === "headline") openInvitationHeadline();
            else if (target === "rsvp") openRsvp(h.id, link);
            else openInvitation(h.id, link);
          });
          actions.append(link);
        }
        row.append(identity, status, actions);
        list.append(row);
      }
    }
    function renderAttention(models, store, total) {
      const host = $("inviteAttention"), list = $("inviteAttentionList");
      if ($("inviteAttentionTab").hidden) {
        list.replaceChildren();
        $("inviteAttentionCount").textContent = "";
        return;
      }
      const scope = { sessionId: inviteSessionFilter, now: Date.now(), food: can("food"),
        stays: can("households") && can("venues") };
      const groups = [];
      let overdue = 0;
      for (const model of models) {
        const items = window.RSVP_ADMIN_OVERVIEW.attentionItems(store, model, scope);
        if (!items.length) continue;
        const late = items.some(item => item.overdue);
        if (late) overdue++;
        groups.push({ h: model.h, items, late });
      }
      $("inviteAttentionCount").textContent = String(groups.length);
      const focusKey = list.contains(document.activeElement) && document.activeElement.dataset.attention;
      list.replaceChildren();
      if (host.hidden) return;
      $("inviteAttentionAll").textContent = String(groups.length);
      $("inviteAttentionLate").textContent = String(overdue);
      const before = models.filter(window.RSVP_ADMIN_OVERVIEW.beforeSending);
      $("inviteAttentionBefore").textContent = String(before.length);
      if (views.beforeSending) {
        host.querySelector(".attention-headings").hidden = true;
        $("inviteFilteredTotal").textContent = before.length + " / " + total;
        renderSendingChecks(list, before, store, scope);
        if (focusKey) (list.querySelector('[data-attention="' + CSS.escape(focusKey) + '"]') ||
          $("inviteAttentionTab")).focus({ preventScroll: true });
        return;
      }
      const shown = views.overdueOnly ? groups.filter(group => group.late) : groups;
      $("inviteFilteredTotal").textContent = shown.length + " / " + total;
      host.querySelector(".attention-headings").hidden = !shown.length;
      if (!shown.length) list.append(R.dom("p", { class: "micro" },
        T(views.overdueOnly ? "No matching households." : "Nothing needs attention for these households.")));
      for (const { h, items } of shown.sort((a,b) => Number(b.late) - Number(a.late))) {
        const row = R.dom("article");
        const name = R.householdName(h);
        row.append(R.dom("h3", {}, name));
        for (const organizer of [true, false]) {
          const tasks = items.filter(item => item.organizer === organizer);
          if (!tasks.length) continue;
          const group = R.dom("section", { class: organizer ? "attention-organizer" : "attention-waiting" });
          group.append(R.dom("h4", {}, T(organizer ? "Organizer follow-up" : "Waiting for household")));
          for (const item of tasks) {
            const line = R.dom("div", { class: "attention-task" });
            const description = [T(item.kind), item.name].filter(Boolean).join(" · ");
            const link = R.dom("button", { type: "button", class: "text-button" }, description);
            const action = item.action === "stay" ? "Accommodation follow-up" :
              item.action === "rsvp" ? "RSVP" : "Invitation";
            link.title = T(action) + " · " + name;
            link.setAttribute("aria-label", description + " · " + link.title);
            link.dataset.attention = h.id + ":" + item.kind + ":" + item.name;
            if (item.action !== "stay") link.setAttribute("aria-haspopup", "dialog");
            link.addEventListener("click", () => {
              if (!getActor() || !can("invites")) return;
              if (item.action === "stay") openStay(h.id, item.venueId);
              else if (item.action === "rsvp") openRsvp(h.id, link);
              else openInvitation(h.id, link);
            });
            line.append(link);
            if (item.due) {
              const time = R.dom("time", { class: item.overdue ? "overdue" : "muted" },
                (item.overdue ? T("Overdue") + " · " : "") + adminTime(item.due));
              time.dateTime = item.due;
              line.append(time);
            }
            group.append(line);
          }
          row.append(group);
        }
        list.append(row);
      }
      if (focusKey) (list.querySelector('[data-attention="' + CSS.escape(focusKey) + '"]') ||
        $("inviteAttentionTab")).focus({ preventScroll: true });
    }
    function renderSeenSummary(visible, total) {
      $("inviteSeenSummary").hidden = views.current === "attention";
      if (views.current === "attention") return;
      const filtered = $("inviteFilteredTotal");
      filtered.textContent = can("invites") ? visible.length + " / " + total : "";
      const summary = $("inviteSeenSummary");
      const next = T("interface.messages.invites_seen_summary", {
        sent: visible.filter(model => model.sent).length,
        unseen: visible.filter(invitationNotSeen).length,
        seen: visible.filter(model => model.seen).length,
      });
      if (summary.textContent !== next) summary.textContent = next;
    }
    function foodApplies(store, sessions, session) {
      return can("food") && store.settings?.food_enabled !== false &&
        (session ? session.food_mode !== "none" : !sessions.length || sessions.some(s => s.food_mode !== "none"));
    }
    function refreshOverviewCounts() {
      const store = getOverviewStore(), models = overviewModels(store);
      const sessions = window.RSVP_ADMIN_OVERVIEW.rsvpSessions(store);
      const session = sessions.find(s => s.id === inviteSessionFilter);
      const food = $("inviteFoodCounts") && foodApplies(store, sessions, session)
        ? window.RSVP_ADMIN_OVERVIEW.foodInterestCounts(store, models) : null;
      updateStatistics(models, session, food);
      for (const [node, measure] of overviewCounters) {
        if (!node.isConnected) continue;
        const value = String(measure({ models, food }));
        if (node.textContent !== value) node.textContent = value;
      }
      // Keep the visible set and bulk selection stable until the next deliberate render.
      const visible = new Set(visibleHouseholdIds);
      const visibleModels = models.filter(model => visible.has(model.h.id));
      renderAttention(visibleModels, store, models.length);
      renderSeenSummary(visibleModels, models.length);
      refreshRowStatuses(visibleModels, store);
    }
    function renderActiveFilters(activeFilters) {
      filterSummary.hidden = !activeFilters.size;
      if (filterSummary.hidden) {
        filterList.replaceChildren();
        return;
      }
      filterSummary.setAttribute("aria-label", T("interface.messages.invites_active_filters"));
      clearFiltersButton.textContent = T("Clear all");
      filterList.replaceChildren(...Array.from(activeFilters, ([key, { category, value, clear }]) => {
        const item = R.dom("li");
        const button = R.dom("button", { type: "button", class: "invite-filter-chip" }, value);
        button.dataset.inviteRemove = key;
        const label = T(category) + " · " + value;
        button.title = label;
        button.setAttribute("aria-label", T("Remove filter") + " · " + label);
        button.addEventListener("click", () => {
          const index = Array.from(filterList.children).indexOf(item);
          clear();
          render();
          (filterList.children[index]?.firstChild || filterList.lastChild?.firstChild ||
            $("inviteQuickFilters").firstChild).focus({ preventScroll: true });
        });
        item.append(button);
        return item;
      }));
    }
    function render() {
      reconcileInvitation();
      const focused = document.activeElement?.closest("#inviteRows [data-expanded-popup-action]");
      const focusedHousehold = focused?.closest("[data-invite-household]")?.dataset.inviteHousehold;
      const store = getOverviewStore();
      const activeFilters = new Map();
      const addActiveFilter = (category, value, key, clear) => {
        if (value) activeFilters.set(key, { category, value, clear });
      };
      const addActiveChoice = (category, choices, key, clear) => {
        const choice = choices.find(([value]) => value === key);
        if (choice) addActiveFilter(category, T(choice[1]), category + ":" + key, clear);
      };
      const owner = getActor(), canSelect = !!owner && can("invites");
      const device = screenSize();
      if (presetOwner !== owner || device !== lastScreen) {
        presetOwner = owner;
        lastScreen = device;
        preset = null;
      }
      const screen = preset || device, phone = screen === "phone", desktop = screen === "desktop";
      const grouping = views.sync(owner, phone, window.RSVP_ADMIN_PREFERENCES.invitesGrouping, screen,
        store.settings?.needs_attention_enabled === true);
      const combined = views.current === "combined", isDelivery = views.current === "delivery";
      const responses = views.current === "responses", attention = views.current === "attention";
      overviewCounters.clear();
      const sessions = window.RSVP_ADMIN_OVERVIEW.rsvpSessions(store);
      const multiSessionEvent = store.sessions.filter(s => s.is_active).length > 1;
      renderSessionTabs(sessions);
      const session = sessions.find(s => s.id === inviteSessionFilter);
      addActiveFilter("Sessions", session?.name, "session", () => { inviteSessionFilter = null; });
      const box = $("inviteRows"), all = overviewModels(store);
      const canInterestFilter = foodApplies(store, sessions, session);
      const foodCounts = canInterestFilter ? window.RSVP_ADMIN_OVERVIEW.foodInterestCounts(store, all) : null;
      updateStatistics(all, session, foodCounts);
      if (!sessions.length) inviteAttendanceFilter = "all";
      const showFoodInterest = canInterestFilter && store.settings?.food_stage === "interest";
      const showFoodItems = canInterestFilter && store.settings?.food_stage === "selection";
      const foodAvailable = showFoodInterest || showFoodItems;
      if (attention || !canSelect || selectionOwner !== owner) selecting = false;
      selectionOwner = owner;
      selectionToggle.hidden = attention || !canSelect;
      selectionToggle.title = T(selecting ? "Done" : "Select");
      selectionToggle.setAttribute("aria-label", selectionToggle.title);
      selectionToggle.setAttribute("aria-pressed", String(selecting));
      box.replaceChildren();
      box.dataset.screen = screen;
      const searchText = $("inviteSearch").value.trim();
      const search = searchText.toLowerCase();
      addActiveFilter("Search", searchText, "search", () => { $("inviteSearch").value = ""; });
      if (grouping === "none" || views.customSort) views.sort(all);
      const filters = views.filters(foodAvailable ? store.settings.food_stage : null);
      const countHost = $("inviteOverviewCounts");
      const primary = ["unsent", "sent-unseen", "seen"];
      for (const [host, keys] of [
        [countHost, primary],
        [$("inviteDeliveryCounts"), ["needs-draft", "review", "ready", "sent", "unseen"]],
        [$("inviteReplyCounts"), ["awaiting", "partial", "replied"]],
      ]) {
        if (!host) continue;
        host.replaceChildren(...keys.map((key, index) => {
          const { label, facet, test } = filters.find(filter => filter.key === key);
          const title = key === "needs-draft" ? "No drafts" : key === "awaiting" ? "Waiting Reply" : label;
          const button = countFilterButton(T(title), all.filter(test).length, views.active.get(facet) === key,
            ({ models }) => models.filter(test).length);
          button.dataset.inviteFilter = key;
          button.addEventListener("click", () => {
            if (host === countHost) {
              for (const [other, value] of views.active)
                if (other !== facet && primary.includes(value)) views.active.delete(other);
            }
            views.change(facet, key);
            render();
            host.children[index]?.focus({ preventScroll: true });
          });
          return button;
        }));
      }
      for (const { key, label, facet } of filters)
        if (views.active.get(facet) === key) addActiveFilter("Invites", T(label), key, () => views.active.delete(facet));
      const attendanceHost = $("inviteAttendanceCounts");
      const attendanceChoices = [
        ["attending", "Attending"], ["declined", "Not attending"], ["pending", "Unanswered"],
      ];
      if (attendanceHost) renderCountFilters(attendanceHost, attendanceChoices.map(([key, label]) => {
        const count = models => models.reduce((sum, model) => sum + model.attendance[key], 0);
        return [key, label, count(all), ({ models }) => count(models)];
      }),
        inviteAttendanceFilter, "inviteAttendanceFilter", next => { inviteAttendanceFilter = next; });
      else inviteAttendanceFilter = "all";
      addActiveChoice("RSVP", attendanceChoices, inviteAttendanceFilter, () => { inviteAttendanceFilter = "all"; });
      const matchesGroups = renderGroupTrees(store, all, addActiveFilter);
      const languageHost = $("inviteLanguageFilter"), serviceHost = $("inviteChannelFilter");
      const householdLanguage = row => row.h.language || store.settings?.default_language || "en";
      const extras = [];
      function optionFacet(key, label, options, selected) {
        const list = options.map(([id, name]) => R.dom("option", { value: id }, name));
        const value = selected.size === 1 ? [...selected][0] : "";
        if (selected.size > 1) {
          const custom = R.dom("option", { value: "multi", disabled: true }, T("interface.messages.invites_count_selected", { count: selected.size }));
          list.push(custom);
        }
        extras.push([key, label, list, selected.size > 1 ? "multi" : value, next => {
          selected.clear();
          if (next) selected.add(next);
        }]);
      }
      const languageChoices = languages();
      // Existing households can retain a disabled language.
      for (const code of new Set(all.map(householdLanguage))) {
        if (!languageChoices.some(([key]) => key === code))
          languageChoices.push(languages(code).find(([key]) => key === code) || [code, code.toUpperCase()]);
      }
      const serviceChoices = Object.entries(formatLabels);
      for (const [key, label, choices, selected, host, read] of [
        ["service", "Invitation formats", serviceChoices, serviceSelection, serviceHost, row => row.format],
        ["language", "Language", languageChoices, languageSelection, languageHost, householdLanguage],
      ]) {
        renderOptionFilter(host, choices, selected, all, read);
        for (const value of selected) addActiveChoice(label, choices, value, () => selected.delete(value));
        optionFacet(key, label, choices.map(([id, name]) => [id, T(name)]), selected);
      }
      optionFacet("group", "Group", planningConfiguration().groups.map(group => [group.id, groupLabel(group.id)]), groupSelections.top);
      const accommodationAvailable = can("households") && can("invites") && !!store.settings?.accommodation_enabled;
      window.RSVP_ADMIN_PREFERENCES.setInviteFeatures(foodAvailable, accommodationAvailable);
      const foodHost = $("inviteFoodCounts");
      if (!foodHost || $("inviteFoodInterest").hidden) inviteInterestFilter = "all";
      if (foodHost) {
        if (canInterestFilter) {
          const foodChoices = [["yes", "Yes"], ["no", "No"], ["unanswered", "Unanswered"]];
          const counts = foodCounts;
          renderCountFilters(foodHost, foodChoices
            .map(([key, label]) => [key, label, counts[key], ({ food }) => food?.[key] ?? 0]),
            inviteInterestFilter, "inviteFoodFilter", next => { inviteInterestFilter = next; });
          addActiveChoice("Food interest", foodChoices, inviteInterestFilter, () => { inviteInterestFilter = "all"; });
        } else foodHost.replaceChildren();
      }
      renderActiveFilters(activeFilters);
      const matchesSearch = (r) => !search ||
          [R.householdName(r.h), r.contactName, r.contactValue]
            .join(" ")
            .toLowerCase()
            .includes(search);
      const matchesFilters = r => matchesSearch(r) && matchesGroups(r) &&
        (!inviteSessionFilter || r.total > 0) &&
        (inviteAttendanceFilter === "all" || r.attendance[inviteAttendanceFilter] > 0) &&
        (!languageSelection.size || languageSelection.has(householdLanguage(r))) &&
        (!serviceSelection.size || serviceSelection.has(r.format)) &&
        (!canInterestFilter || inviteInterestFilter === "all" ||
          r.foodStatus === inviteInterestFilter);
      const test = views.draw({ items: filters, models: all, phone, matches: matchesFilters, matchesSearch,
        extras, hasFilters: activeFilters.size > (searchText ? 1 : 0) });
      const visible = all.filter(model => test(model) && matchesFilters(model));
      renderAttention(visible, store, all.length);
      renderSeenSummary(visible, all.length);
      visibleHouseholdIds = visible.map(model => model.h.id);
      if (attention) {
        // Keep the shared filters for live counts, but never select hidden invitation rows.
        onVisibleHouseholds([]);
        refreshRowStatuses = () => {};
        refreshSentRows = (_ids, { recorded = false } = {}) => { if (recorded) render(); };
        return;
      }
      onVisibleHouseholds(visibleHouseholdIds.slice());
      const available = views.columns?.filter(([key]) => key !== "food" || foodAvailable);
      const defaults = available?.map(([key]) => key);
      const profile = combined ? window.RSVP_ADMIN_PREFERENCES.getInvitesProfile(screen)
        : { rows: 2, shownFields: defaults, twoRowColumns: defaults, expandedFields: [] };
      const required = combined ? (phone ? ["delivery"] : requiredFields) : [isDelivery ? "delivery" : "reply"];
      const rowLayout = profile.rows;
      const shown = new Set(rowLayout === 1 ? profile.shownFields : profile.twoRowColumns);
      box.dataset.rows = String(rowLayout);
      box.dataset.selecting = String(selecting);
      const choices = !combined || rowLayout === 1 ? [...shown, ...required] : [
        ...(!phone || shown.has("householdInfo") ? ["householdInfo"] : []),
        ...columnGroups.filter(([key]) => required.includes(key) || shown.has(key)).flatMap(([, , fields]) => fields),
      ];
      const displayedFields = new Set(choices);
      const expandedFields = new Set(desktop ? [] : profile.expandedFields);
      const expandAnswers = combined && (phone || (compactAnswers.matches && (!preset || !desktop)));
      const showFood = combined && foodAvailable && (rowLayout === 2 || displayedFields.has("food"));
      const showAccommodation = combined && accommodationAvailable;
      const showFoodColumn = responses ? foodAvailable && displayedFields.has("food") : showFood && !expandAnswers;
      if (expandAnswers && showFood) expandedFields.add("food");
      if (expandAnswers && showAccommodation) expandedFields.add("accommodation");
      const showPreview = canPreviewGuest();
      const showEdit = can("households", "edit");
      const showText = window.RSVP_ADMIN_PREFERENCES.invitesShowText;
      const stackedPhone = combined && phone && rowLayout === 2;
      const columns = [
        { key: "identity", label: "Household" },
        ...(available || visibleFields).flatMap(([key, label]) => {
          if (!combined) return displayedFields.has(key) ? [{ key, label }] : [];
          if (key === "food" || !displayedFields.has(key) || rowLayout === 2 && key === "householdInfo") return [];
          return [{ key, label }];
        }),
        ...(combined && showFoodColumn ? [{ key: "food", label: "Food" }] : []),
        ...(showAccommodation && !expandAnswers ? [{ key: "accommodation", label: "Accommodation" }] : []),
        ...(selecting && !stackedPhone ? [{ key: "selection", label: "" }] : []),
      ];
      const phonePrimaryKeys = combined ? ["identity", "delivery", "reply", "selection"]
        : isDelivery ? ["identity", "delivery", "visits", "selection"] : ["identity", "reply", "food", "selection"];
      const compact = combined || preset ? phone : !detailScreen.matches;
      const primaryColumns = compact ? columns.filter(({ key }) => phonePrimaryKeys.includes(key)) : columns;
      const phoneExtras = compact && (combined || rowLayout === 1)
        ? columns.filter(({ key }) => !phonePrimaryKeys.includes(key)) : [];
      box.style.setProperty("--invite-columns", primaryColumns.map(col =>
        col.key === "selection" ? (desktop ? "74px" : "44px") :
        !combined && compact ? (col.key === "identity" ? "minmax(0, 1.18fr)" : "minmax(0, 1fr)") :
        ["attending", "declined", "pending", "notes"].includes(col.key) ? "minmax(0, .8fr)" :
        combined && col.key === "food" ? "minmax(0, .75fr)" :
        col.key === "accommodation" ? "minmax(0, 1.2fr)" :
        combined && col.key === "reply" ? "minmax(0, 1.27fr)" :
        combined && col.key === "serviceInfo" ? "minmax(var(--invite-copy-track-min, 0px), 1.1fr)" :
        col.key === "identity" ? "minmax(0, 1.5fr)" :
        col.key === "householdInfo" ? "minmax(0, .8fr)" :
        col.key === "serviceInfo" ? "minmax(var(--invite-copy-track-min, 0px), .8fr)" :
        col.key === "delivery" ? "minmax(var(--invite-copy-track-min, 0px), 1.2fr)" : "minmax(0, 1fr)").join(" "));
      box.style.setProperty("--invite-phone-details", displayedFields.has("reply") ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)");
      const heading = R.dom("div", { class: "invite-overview-heading" });
      for (const col of primaryColumns) {
        const cell = R.dom("span", { class: col.key === "selection" ? "invite-overview-select" : "invite-column-label" }, col.label ? T(col.label) : "");
        cell.dataset.inviteColumn = col.key;
        heading.append(cell);
      }
      if (selecting) {
        const cell = stackedPhone ? R.dom("span", { class: "invite-overview-select" }) : heading.querySelector(".invite-overview-select");
        const selectAll = getSelectAllControl();
        if (selectAll) cell.append(selectAll);
        if (stackedPhone) heading.append(cell);
      }
      box.append(heading);
      const list = R.dom("div", { class: "invite-compact-list" });
      box.append(list);
      const renderedRows = new Map();
      function drawRow(model, container) {
        const h = model.h,
          originalHousehold = getStore().households.find(household => household.id === h.id),
          key = "invite-household:" + h.id,
          row = R.dom("details", { class: "invite-household" });
        row.dataset.inviteHousehold = h.id;
        setDisclosure(row, key);
        const summary = R.dom("summary", {
            class: "invite-compact-row invite-overview-row",
          }),
          identity = R.dom("span", { class: "invite-overview-identity" }),
          selection = R.dom("span", { class: "invite-overview-select" }),
          name = R.householdName(h);
        identity.append(R.dom("strong", { class: "invite-compact-name" }, name));
        const meta = T(model.guests === 1 ? "interface.messages.count_guest" : "interface.messages.count_guests", { count: model.guests }) + " · " +
          (h.language || store.settings?.default_language || "en").toUpperCase();
        const householdInfo = R.dom("span", { class: "invite-overview-household-info" });
        householdInfo.append(R.dom("small", { class: "muted invite-household-meta" }, meta));
        householdInfo.setAttribute("aria-label", T("Household info") + ": " + meta);
        const foodInterest = R.dom("span", { class: "invite-overview-interest" });
        const foodBadge = R.dom("small", { class: "invite-answer invite-food-interest" });
        if (showFoodColumn) foodInterest.append(foodBadge);
        const stay = showAccommodation ? R.dom("span", { class: "invite-answer invite-accommodation-answer" }) : null;
        const serviceInfo = R.dom("span", { class: "invite-overview-service-info" });
        function recipientCopy() {
          const control = copyButton(model, "recipient", "invite-copy-action invite-copy-recipient");
          const available = !!copyValue(model, "recipient");
          const pill = R.dom("span", { class: "invite-copy-pill" });
          pill.append(actionGlyph(available ? "copy" : "warning"),
            R.dom("span", { class: "invite-recipient-name" }, model.contactName));
          if (!available) pill.classList.add("invite-contact-missing");
          control.append(pill);
          if (!available) control.title = T("Needs contact");
          control.setAttribute("aria-label", control.title + " · " + model.contactName);
          return control;
        }
        serviceInfo.append(recipientCopy());
        const delivery = R.dom("span", { class: "invite-overview-delivery" }),
          invitationActions = R.dom("span", { class: "invite-copy-options" }),
          sendFeedback = R.dom("span", { class: "invite-send-feedback" });
        const visits = R.dom("span", { class: "invite-visits" });
        const visitLabel = R.dom("span", { class: "invite-status" });
        visits.append(visitLabel);
        const activity = R.dom("span", { class: "invite-activity" });
        const deliveryFormat = rowLayout === 2 ? R.dom("small", { class: "muted invite-delivery-format" }) : null;
        const deliveryTime = rowLayout === 2 || isDelivery ? R.dom("time", { class: "muted invite-delivery-time" }) : null;
        function renderDeliveryDetails() {
          // A new draft or reminder may follow an earlier sent invitation.
          const sent = model.latest?.status === "sent";
          if (deliveryFormat) {
            deliveryFormat.hidden = sent;
            deliveryFormat.replaceChildren();
            if (!sent) deliveryFormat.append(actionGlyph(formatIcons[model.format]), T(formatLabels[model.format]));
          }
          if (!deliveryTime) return;
          const visit = model.seen && model.h.last_visited_at;
          const instant = isDelivery ? window.RSVP_ADMIN_INVITE_VIEWS.latestActivity(model) : sent && (visit || model.lastSent);
          if (isDelivery) {
            const count = Number(model.h.visit_count);
            visitLabel.textContent = model.seen ? (count > 1 ? T("interface.messages.invites_seen_count", { count }) : T("Seen")) :
              invitationNotSeen(model) ? T("interface.messages.invites_unseen") : "–";
            visitLabel.dataset.tone = model.seen ? "positive" : "";
          }
          deliveryTime.hidden = !instant;
          if (!instant) {
            deliveryTime.removeAttribute("datetime");
            deliveryTime.removeAttribute("title");
            deliveryTime.removeAttribute("aria-label");
            deliveryTime.textContent = "";
            return;
          }
          deliveryTime.dateTime = instant;
          const date = adminTime(instant);
          const label = T(instant === visit ? "Last visit" : instant === model.lastSent ? "Last sent" : "Last activity") + " · " + date;
          deliveryTime.title = label;
          deliveryTime.setAttribute("aria-label", label);
          if (combined) deliveryTime.replaceChildren(actionGlyph(instant === visit ? "show" : "send"), date);
          else deliveryTime.textContent = date;
        }
        let refreshInvitationLabel;
        sendFeedback.hidden = true;
        function renderInvitationActions() {
          const status = model.latest?.status;
          const defaultLabel = T({ draft: "Review", ready: "Invitation", sent: "Marked sent",
            failed: "Failed", cancelled: "Cancelled" }[status] || "Not sent");
          let primary;
          if (status === "draft") {
            primary = R.dom("button", {
              type: "button",
              class: "invite-copy-action invite-review-action",
              title: T("Review"),
            });
            primary.setAttribute("aria-label", T("Review") + " · " + R.householdName(h));
            primary.setAttribute("aria-haspopup", "dialog");
            primary.addEventListener("click", event => {
              event.preventDefault();
              event.stopPropagation();
              openInvitation(h.id, primary, model.latest?.id, true);
            });
          } else {
            primary = copyButton(model, "invitation", "invite-copy-action invite-copy-invitation");
          }
          if (rowLayout === 1 && status !== "sent") {
            const format = T(formatLabels[model.format]);
            primary.title += " · " + format;
            primary.setAttribute("aria-label", primary.getAttribute("aria-label") + " · " + format);
          }
          const actionName = primary.getAttribute("aria-label");
          const pill = R.dom("span", { class: "invite-copy-pill" });
          primary.append(pill);
          const text = status === "ready" && showText
            ? copyButton(model, "message", "invite-copy-action invite-copy-text") : null;
          text?.append(R.dom("span", { class: "invite-copy-pill" }, T("Text")));
          invitationActions.replaceChildren(primary);
          refreshInvitationLabel = () => {
            let label = isDelivery ? T({ ready: "Ready", sent: "Sent" }[status] || (model.latest ? defaultLabel : "No draft")) : defaultLabel;
            if (model.seen && !isDelivery) {
              const count = Number(model.h.visit_count);
              label = count > 1 ? T("interface.messages.invites_seen_count", { count }) : T("Seen");
            }
            if (pill.textContent !== label) {
              pill.textContent = label;
              primary.setAttribute("aria-label", model.seen ? actionName + " · " + label : actionName);
            }
            if (!text) return;
            if (model.seen) {
              if (document.activeElement === text)
                (primary.disabled ? summary : primary).focus({ preventScroll: true });
              text.remove();
            } else if (!text.parentElement) invitationActions.append(text);
          };
          refreshInvitationLabel();
        }
        function renderSendFeedback() {
          const state = getSentState(h.id);
          if (sendFeedback.dataset.inviteSendState === (state || "")) return;
          sendFeedback.hidden = !state;
          sendFeedback.dataset.inviteSendState = state || "";
          if (state === "pending") {
            sendFeedback.replaceChildren(R.dom("small", {}, T("Recording…")));
          } else if (state === "retry") {
            const retry = R.dom("button", { type: "button", class: "invite-send-retry",
              disabled: !can("sendInvites") || !getStore().settings?.is_published }, T("Retry"));
            retry.dataset.retryMarkSent = "";
            retry.setAttribute("aria-label", T("Retry") + " · " + R.householdName(h));
            retry.addEventListener("click", event => {
              event.preventDefault();
              event.stopPropagation();
              retrySent(h.id);
            });
            sendFeedback.replaceChildren(retry);
          } else sendFeedback.replaceChildren();
        }
        renderInvitationActions();
        renderSendFeedback();
        if (stackedPhone) delivery.append(R.dom("small", { class: "muted invite-phone-field-label" }, T("Invitation")));
        delivery.append(invitationActions);
        if (deliveryFormat) delivery.append(deliveryFormat);
        delivery.append(sendFeedback);
        if (isDelivery) activity.append(deliveryTime);
        renderDeliveryDetails();
        const hasSessions = (combined || responses) && model.sessionAnswers.length > 0;
        // Keep the event-wide attendance total for events with only one session.
        const perSession = hasSessions && multiSessionEvent;
        const indicators = expandAnswers ? R.dom("span", { class: "invite-answer-icons" }) : null;
        if (indicators) {
          if (phone && displayedFields.has("delivery")) invitationActions.after(indicators);
          else identity.append(indicators);
        }
        const includeFood = showFood || showFoodColumn;
        const includeReply = displayedFields.has("reply") || expandedFields.has("reply");
        let facts, latestActivityRequest = 0;
        const reply = R.dom("span", { class: "invite-overview-reply" }),
          replyStatus = R.dom("span"),
          replyFood = R.dom("small", { class: "muted invite-rsvp-food-answer" });
        const fields = R.dom("dl", { class: "invite-expanded-fields" });
        function expandedField(field, label, ...values) {
          if (!expandedFields.has(field)) return null;
          const term = R.dom("dt", {}, T(label)), value = R.dom("dd");
          value.dataset.inviteField = field;
          value.append(...values);
          fields.append(term, value);
          return value;
        }
        expandedField("householdInfo", "Household info", meta);
        if (expandedFields.has("recipient")) expandedField("recipient", "Contact", recipientCopy());
        const expandedReply = !hasSessions && expandedField("reply", "RSVP");
        const expandedFood = !hasSessions && showFood && expandAnswers ? expandedField("food", "Food", foodBadge) : null;
        const expandedStay = !hasSessions && stay && expandAnswers ? expandedField("accommodation", "Accommodation", stay) : null;
        const attendanceCells = {};
        const notes = R.dom("span", { class: "invite-response-notes" });
        const numbers = R.dom("small", { class: "muted invite-attendance" });
        if (responses) {
          for (const key of ["attending", "declined", "pending"])
            attendanceCells[key] = R.dom("span", { class: "invite-answer-number" });
        }
        function sessionCell(host, session, className) {
          const line = R.dom("span", { class: "invite-session-answer" });
          const answer = R.dom("span", { class: className });
          line.dataset.sessionNumber = session.number;
          if (model.sessionCount > 1)
            line.append(R.dom("span", { class: "invite-session-number" }, session.number + ": "));
          line.append(answer);
          host.append(line);
          return answer;
        }
        function sessionMenu(session) {
          return { h: model.h, food: { ...session.menu, eligible: true } };
        }
        function renderAnswerIcons(current) {
          if (!indicators) return;
          indicators.replaceChildren();
          function add(kind, state, mark, label) {
            const icon = R.dom("span", { class: "invite-answer-icon", role: "img", title: label });
            icon.setAttribute("aria-label", label);
            icon.dataset.kind = kind;
            icon.dataset.state = state;
            icon.dataset.mark = mark;
            icon.append(actionGlyph(kind), mark === "pending" ? actionGlyph("pending")
              : R.dom("span", {}, { yes: "✓", no: "−", maybe: "?" }[mark]));
            indicators.append(icon);
          }
          // A shared menu or venue can cover more than one invited session.
          const menus = new Set(), stays = new Set();
          for (const session of hasSessions ? model.sessionAnswers : [{ menu: model.food, stay: model.accommodation[0] }]) {
            const { menu, stay } = session;
            if (showFood && menu && !menus.has(menu)) {
              menus.add(menu);
              const answer = menuAnswer(hasSessions ? sessionMenu(session) : model, current, showFoodInterest, false);
              if (answer.state !== "unavailable") {
                const mark = answer.state === "pending" ? "pending" : !answer.count && menu.interest === false ? "no" : "yes";
                add("utensils", answer.state, mark, [session.name, sessionFoodLabel(menu, answer)].filter(Boolean).join(" · "));
              }
            }
            if (showAccommodation && stay?.status && !stays.has(stay)) {
              stays.add(stay);
              const mark = ["pending", "no", "maybe"].includes(stay.status) ? stay.status : "yes";
              add("bed", stayState(stay.status), mark, [stay.name, T("Accommodation"), T(stayLabels[stay.status])].filter(Boolean).join(" · "));
            }
          }
        }
        function renderSessionAnswers(current) {
          const reset = (cell, extra = "") => {
            cell.className = "invite-session-lines" + extra;
            cell.replaceChildren();
          };
          reset(replyStatus);
          if (includeFood) {
            reset(foodBadge, " invite-food-interest");
            foodBadge.dataset.foodInterest = model.foodStatus;
          }
          if (stay) reset(stay, " invite-accommodation-answer");
          for (const cell of Object.values(attendanceCells)) reset(cell, " invite-answer-number");
          replyFood.hidden = true;
          summary.style.setProperty("--invite-session-count", model.sessionAnswers.length);
          for (const session of model.sessionAnswers) {
            if (includeReply) sessionReply(model, session, sessionCell(replyStatus, session, "invite-answer"));
            for (const [key, cell] of Object.entries(attendanceCells)) {
              sessionCell(cell, session, "invite-session-count").textContent = session.attendance?.[key] ?? "–";
            }
            if (includeFood && !expandAnswers) {
              const badge = sessionCell(foodBadge, session, "invite-answer");
              if (session.menu) renderMenuAnswer(sessionMenu(session), current, badge, showFoodInterest, false);
              else answerBadge(badge, "unavailable", "");
            }
            if (stay && !expandAnswers) stayBadge(sessionCell(stay, session, "invite-answer"), session.stay);
          }
        }
        function sessionSection(session, current) {
          const section = R.dom("section", { class: "invite-session" });
          section.dataset.sessionNumber = session.number;
          const title = R.dom("h3", { class: "invite-session-title" },
            T("Session") + (model.sessionCount > 1 ? " " + session.number : "") + " ");
          title.append(R.dom("strong", {}, session.name));
          section.append(title);
          if (expandAnswers) {
            const scheduled = current.sessions.find(s => s.id === session.id);
            const venue = current.locations?.find(v => v.id === scheduled?.location_id);
            const date = scheduled?.starts_at && window.RSVP_ADMIN_PREFERENCES.formatDate(
              scheduled.starts_at, window.RSVP_I18N.language, venue?.timezone || current.settings?.timezone,
            );
            const context = [venue?.name !== session.name && venue?.name, date].filter(Boolean).join(" · ");
            if (context) section.append(R.dom("small", { class: "muted invite-session-place" }, context));
          }
          const line = R.dom("div", { class: "invite-session-description" });
          const fact = (icon, text, state) => {
            if (!text) return;
            const value = R.dom("span", { class: "invite-session-fact" });
            if (state) value.dataset.state = state;
            value.append(actionGlyph(icon), R.dom("span", { class: "invite-fact-text" }, text));
            line.append(value);
            return value;
          };
          if (includeReply && session.attendance) {
            const counts = attendanceChoices.filter(([key]) => session.attendance[key])
              .map(([key, label]) => session.attendance[key] + " " + T(label));
            fact("households", counts.join(" · "));
          }
          if (includeFood && session.menu) {
            const answer = menuAnswer(sessionMenu(session), current, showFoodInterest, true);
            if (answer.state !== "unavailable")
              fact("utensils", sessionFoodLabel(session.menu, answer), answer.state);
          }
          if (accommodationAvailable && session.stay) {
            const status = session.stay.status;
            const label = { requested: "Accommodation requested", arranged: "Accommodation arranged",
              no: "No accommodation needed" }[status];
            const heading = label ? T(label) : T("Accommodation") + " · " + T(stayLabels[status]);
            const { parts } = stayDetails(model.h, session.stay);
            const full = [heading, ...parts].join(" · ");
            const value = fact("bed", full, stayState(status));
            value.title = [session.stay.name, full].filter(Boolean).join(" · ");
          }
          if (line.childElementCount) section.append(line);
          return section;
        }
        function renderReplyStatus(foodStore = store) {
          const status = model.partial ? T("interface.messages.session_partial_reply") : model.replied
            ? T("interface.messages.invites_replied_attendance", { attending: model.attendance.attending, total: model.total })
            : T(model.answers
                ? "Partly answered"
                : model.sent
                  ? phone && combined ? "Waiting" : "Awaiting reply"
                  : "No reply");
          const { interest, quantity } = model.food;
          const interestAnswer = typeof interest === "boolean" ? T(interest ? "Yes" : "No") : "";
          const answer = showFoodInterest ? interestAnswer : quantity ? String(quantity) : "";
          renderAnswerIcons(foodStore);
          if (perSession) renderSessionAnswers(foodStore);
          else if (combined || responses) {
            if (showFood) renderFoodAnswer(model, foodStore, foodBadge, expandedFood, showFoodInterest);
            if (stay) renderAccommodationAnswer(model, stay, expandedStay);
            replyStatus.textContent = responses ? replyLabel(model, "–") : status;
            replyStatus.className = "invite-status";
            replyStatus.dataset.tone = model.replied ? "positive" : model.partial || model.answers || model.sent ? "pending" : "";
          }
          if (responses) {
            const counts = model.attendance;
            if (!perSession) for (const [key, cell] of Object.entries(attendanceCells)) cell.textContent = model.total ? counts[key] : "–";
            const metrics = [["attending", "Yes"], ["declined", "No"], ["pending", "Pending"]]
              .filter(([key]) => displayedFields.has(key) && counts[key] > 0);
            numbers.textContent = model.total ? metrics.map(([key, label]) =>
              counts[key] + " " + T(label)).join(" · ") : "";
            const comment = window.RSVP_ADMIN_OVERVIEW.replyComment(foodStore, model.h);
            notes.replaceChildren();
            if (comment) {
              const button = popupTrigger(model.h, "rsvp");
              button.textContent = T("Comment");
              button.setAttribute("aria-label", T("Comment") + " · " + name);
              notes.append(button);
            } else if (!compact || rowLayout === 1) notes.textContent = "–";
            if (showFoodColumn && !perSession) {
              const state = window.RSVP_ADMIN_INVITE_VIEWS.foodStatus(model, foodStore.settings.food_stage);
              foodBadge.className = "invite-status";
              foodBadge.dataset.tone = state === "food-confirmed" ? "positive" : state ? "pending" : "";
              foodBadge.textContent = state === "food-confirmed" ? compact && answer ? "✓ " + answer : T("Food confirmed") : state ? T("Pending") : "–";
              if (state === "food-confirmed") foodBadge.setAttribute("aria-label", T("Food confirmed") + " " + answer);
              else foodBadge.removeAttribute("aria-label");
              replyFood.hidden = !answer || compact && state === "food-confirmed";
              replyFood.textContent = answer;
            }
          }
          if (expandedReply) expandedReply.textContent = status;
          if (facts && hasSessions) refreshHouseholdFacts(foodStore);
        }
        if (stackedPhone && !perSession) reply.append(R.dom("small", { class: "muted invite-phone-field-label" }, T("RSVP")));
        reply.append(replyStatus);
        renderReplyStatus();
        if (rowLayout === 2 && !combined) {
          if (compact && isDelivery) {
            if (displayedFields.has("serviceInfo")) identity.append(serviceInfo);
            if (displayedFields.has("activity")) (displayedFields.has("visits") ? visits : delivery).append(activity);
          } else identity.append(householdInfo);
          if (responses) {
            if (compact && !perSession) reply.append(numbers);
            if (showFoodColumn) foodInterest.append(replyFood);
            if (compact && displayedFields.has("notes")) (showFoodColumn ? foodInterest : identity).append(notes);
          }
        } else if (rowLayout === 2) {
          if (displayedFields.has("householdInfo")) identity.append(householdInfo);
          reply.append(deliveryTime);
        }
        const content = R.dom("div", { class: "invite-household-content" });
        const actions = expandedPopupActions(h, showEdit, showPreview);
        content.append(actions);
        if (fields.childElementCount) {
          const expandedDetails = R.dom("div", { class: "invite-expanded-details" });
          expandedDetails.append(fields);
          content.append(expandedDetails);
        }
        function refreshHouseholdFacts(current = getOverviewStore()) {
          const summary = householdFacts(model.h);
          const value = R.dom("dd", {}, model.lastSent ? adminTime(model.lastSent) : T("Not yet"));
          value.dataset.shortcutFact = "last_sent";
          summary.prepend(R.dom("dt", {}, T("Last sent")), value);
          if (hasSessions) {
            if (!facts) {
              facts = R.dom("div", { class: "invite-session-details" });
              actions.after(facts);
            }
            facts.replaceChildren(...model.sessionAnswers.map(session => sessionSection(session, current)),
              R.dom("h3", { class: "invite-rsvp-title" }, T("RSVP")), summary);
          } else {
            if (facts) facts.replaceWith(summary);
            else content.append(summary);
            facts = summary;
          }
        }
        async function refreshActivity() {
          const actor = getActor();
          const readable = () => actor && actor === getActor() && can("invites") &&
            row.isConnected && row.open && !row.closest("[hidden], .hidden");
          if (!facts || !readable()) return;
          const request = ++latestActivityRequest;
          try {
            const activity = await managementRpc("admin_invitation_activity", { p_household_id: h.id });
            if (!activity || request !== latestActivityRequest || !readable() ||
                !getStore().households.includes(originalHousehold)) return;
            const { first_visited_at, last_visited_at, visit_count } = activity;
            // A live update can arrive while this household's lookup is in flight.
            if (Number(visit_count) < Number(model.h.visit_count)) return;
            // Refresh the dashboard's visit fields without replacing the open household.
            Object.assign(model.h, { first_visited_at, last_visited_at, visit_count });
            if (originalHousehold !== model.h)
              Object.assign(originalHousehold, { first_visited_at, last_visited_at, visit_count });
            const wasSeen = model.seen;
            model.seen = Number(visit_count) > 0;
            refreshHouseholdFacts();
            refreshInvitationLabel();
            renderDeliveryDetails();
            if (model.seen !== wasSeen) refreshOverviewCounts();
          } catch (_) {
            // Keep the dashboard's visit facts if the activity lookup is unavailable.
          }
        }
        activityReaders.set(row, refreshActivity);
        function fillSections() {
          if (!facts && householdFacts) refreshHouseholdFacts();
        }
        row.addEventListener("toggle", () => {
          if (!row.open) return;
          fillSections();
          refreshActivity();
        });
        if (row.open) fillSections();
        const select = selecting ? getSelectionControl(h.id) : null;
        // The shared control owns eligibility and native checkbox
        // activation; its label isolates clicks/keys from this summary.
        if (select) {
          selection.append(select);
          if (stackedPhone) identity.append(selection);
        }
        const cells = { identity, householdInfo, serviceInfo, delivery, visits, activity, reply,
          ...attendanceCells, notes, food: foodInterest, accommodation: stay, selection };
        for (const col of columns) cells[col.key].dataset.inviteColumn = col.key;
        for (const col of primaryColumns) summary.append(cells[col.key]);
        if (hasSessions) summary.classList.add("invite-with-sessions");
        if (phoneExtras.length) {
          const details = R.dom("span", { class: "invite-phone-extras" });
          for (const { key, label } of phoneExtras) {
            const detail = R.dom("span", { class: "invite-phone-extra" });
            detail.append(R.dom("small", { class: "muted invite-phone-field-label" }, T(label)), cells[key]);
            details.append(detail);
          }
          summary.append(details);
        }
        row.append(summary, content);
        container.append(row);
        function refreshSentRow(next) {
          const focused = document.activeElement;
          const retryWasFocused = sendFeedback.contains(focused);
          if (next) {
            Object.assign(model, next);
            renderInvitationActions();
            renderDeliveryDetails();
            renderReplyStatus();
            const lastSent = facts?.querySelector('[data-shortcut-fact="last_sent"]');
            if (lastSent) lastSent.textContent = model.lastSent ? adminTime(model.lastSent) : T("Not yet");
          }
          renderSendFeedback();
          const current = selection.querySelector("input"), fresh = current && getSelectionControl(h.id)?.querySelector("input");
          if (current && fresh) {
            current.checked = fresh.checked;
            current.disabled = fresh.disabled;
          }
          if ((retryWasFocused && !sendFeedback.contains(focused)) ||
              (next && !focused?.isConnected) || focused === current && current?.disabled)
            summary.focus({ preventScroll: true });
        }
        function refreshGuestStatus({ h, seen, replied, partial, attendance, sessionAnswers, sessionCount, answers, total, food, foodStatus, accommodation }, foodStore) {
          Object.assign(model, { h, seen, replied, partial, attendance, sessionAnswers, sessionCount, answers, total, food, foodStatus, accommodation });
          refreshInvitationLabel();
          renderDeliveryDetails();
          renderReplyStatus(foodStore);
        }
        renderedRows.set(h.id, { row, refreshSentRow, refreshGuestStatus });
        return row;
      }
      const groupSections = [], destinations = new Map();
      const visibleIds = new Set(visibleHouseholdIds);
      function drawGroup(section, models) {
        const destination = { section, ids: models.map(model => model.h.id) };
        if (section !== list) groupSections.push(section);
        for (const model of models) {
          destinations.set(model.h.id, destination);
          if (visibleIds.has(model.h.id)) drawRow(model, section);
        }
        if (section !== list && section.childElementCount > 1) list.append(section);
      }
      function inTreeOrder(members, tree) {
        if (views.customSort) return members;
        const models = new Map(members.map(model => [model.h.id, model]));
        return tree.map(household => models.get(household.id)).filter(Boolean);
      }
      box.classList.toggle("is-grouped", grouping !== "none");
      if (grouping === "service") {
        const tree = R.householdTreeOrder(store.households.filter(h => !h.archived_at), ordered);
        for (const service of Object.keys(formatLabels)) {
          const members = all.filter(model => model.format === service);
          if (!members.length) continue;
          const section = R.dom("section", { class: "invite-overview-group" });
          section.dataset.inviteService = service;
          section.setAttribute("aria-label", T(formatLabels[service]));
          const title = R.dom("h3", {}, T(formatLabels[service]));
          title.append(R.dom("span", { class: "invite-format-count" }, members.filter(m => visibleIds.has(m.h.id)).length));
          section.append(title);
          drawGroup(section, inTreeOrder(members, tree));
        }
      } else if (grouping === "relational") {
        for (const top of planningConfiguration().groups) {
          const members = all.filter(
            (r) => r.h.planning_group_id === top.id,
          );
          const households = store.households.filter(
            (h) => !h.archived_at && h.planning_group_id === top.id,
          );
          for (const groupId of R.relationGroupOrder(
            top.id,
            households,
            store.relationGroups,
          )) {
            const groupMembers = members.filter(
              (r) => (r.h.relation_group_id || "") === groupId,
            );
            if (!groupMembers.length) continue;
            const section = R.dom("section", {
              class: "invite-overview-group",
            });
            section.dataset.planningGroupId = top.id;
            section.dataset.relationGroupId = groupId;
            section.append(
              R.dom(
                "h3",
                {},
                groupLabel(top.id) +
                  " / " +
                  (store.relationGroups.find((g) => g.id === groupId)?.name ||
                    T("Ungrouped")),
              ),
            );
            const tree = R.householdTreeOrder(
              households.filter((h) => (h.relation_group_id || "") === groupId),
              ordered,
            );
            drawGroup(section, inTreeOrder(groupMembers, tree));
          }
        }
        const knownGroups = new Set(planningConfiguration().groups.map(group => group.id));
        const ungrouped = all.filter(model => !knownGroups.has(model.h.planning_group_id));
        if (ungrouped.length) {
          const section = R.dom("section", { class: "invite-overview-group" });
          section.dataset.planningGroupId = "";
          section.dataset.relationGroupId = "";
          section.append(R.dom("h3", {}, T("Ungrouped")));
          drawGroup(section, inTreeOrder(ungrouped, R.householdTreeOrder(ungrouped.map(model => model.h), ordered)));
        }
      } else drawGroup(list, all);
      const legend = R.dom("div", { class: "invite-answer-key" });
      if (showFood || showAccommodation) {
        const entries = [["answered", "Answered"], ["pending", "Pending"]];
        if (showAccommodation) entries.push(["follow-up", "Needs follow-up"]);
        for (const [state, label] of entries) {
          const badge = R.dom("small", { class: "invite-answer" });
          answerBadge(badge, state, T(label));
          legend.append(badge);
        }
        box.append(legend);
      }
      let inactiveShown = false;
      if (can("invites") && !inviteSessionFilter && !views.active.size && inviteInterestFilter === "all" && inviteAttendanceFilter === "all") {
        const activeIds = new Set(all.map(model => model.h.id));
        const historyIds = new Set(store.queue.map(record => record.household_id));
        const inactive = ordered(store.households.filter(h => !activeIds.has(h.id) && historyIds.has(h.id)), "household_name")
          .map(household => invitationOverview(household, inviteSessionFilter)).filter(matchesFilters);
        if (inactive.length) {
          box.append(inactiveHouseholds(inactive, Boolean(search)));
          inactiveShown = true;
        }
      }
      const empty = R.dom("p", { class: "muted" });
      function renderEmpty(models) {
        legend.hidden = !visibleHouseholdIds.length;
        empty.textContent = T(views.active.get("delivery") === "needs-draft" && models.every(model => model.latest)
          ? "No households need a draft."
          : "No households match these filters.");
        if (!visibleHouseholdIds.length && !inactiveShown) {
          if (!empty.isConnected) list.append(empty);
        } else empty.remove();
      }
      renderEmpty(all);

      function refreshSelectionHeading() {
        const cell = heading.querySelector(".invite-overview-select");
        if (!cell) return;
        const current = cell.querySelector("[data-bulk-select-all]");
        const fresh = getSelectAllControl();
        const input = fresh?.querySelector("[data-bulk-select-all]");
        if (!current || !input) return;
        current.checked = input.checked;
        current.indeterminate = input.indeterminate;
        current.disabled = input.disabled;
        const count = cell.querySelector("#inviteSelectionCount");
        if (count) count.textContent = fresh.querySelector("#inviteSelectionCount").textContent;
      }
      refreshRowStatuses = (models, foodStore) => {
        for (const model of models) renderedRows.get(model.h.id)?.refreshGuestStatus(model, foodStore);
      };
      refreshSentRows = (ids, { recorded = false } = {}) => {
        if (!box.contains(list)) return;
        if (ids.includes(invitationPopup?.dialog.dataset.householdId)) reconcileInvitation();
        if (!recorded) {
          for (const id of ids) renderedRows.get(id)?.refreshSentRow();
          refreshSelectionHeading();
          return;
        }
        const models = overviewModels(getOverviewStore());
        if (grouping === "none" || views.customSort) views.sort(models);
        const previousIds = new Set(visibleHouseholdIds), changedIds = new Set(ids);
        const matches = models.filter(model => changedIds.has(model.h.id)
          ? test(model) && matchesFilters(model) : previousIds.has(model.h.id));
        renderAttention(matches, getOverviewStore(), models.length);
        const matchingRows = new Map(matches.map(model => [model.h.id, model]));
        const nextIds = matches.map(model => model.h.id);
        if (nextIds.length !== visibleHouseholdIds.length ||
            nextIds.some((id, index) => id !== visibleHouseholdIds[index])) {
          visibleHouseholdIds = nextIds;
          onVisibleHouseholds(nextIds.slice());
        }
        for (const id of ids) {
          const prior = renderedRows.get(id), next = matchingRows.get(id);
          if (prior && next) {
            prior.refreshSentRow(next);
          } else if (prior) {
            const section = prior.row.parentElement;
            const restoreFocus = prior.row.contains(document.activeElement);
            prior.row.remove();
            renderedRows.delete(id);
            if (section !== list && section.childElementCount === 1) section.remove();
            if (restoreFocus) {
              const filter = countHost?.querySelector('[aria-pressed="true"]');
              (filter?.getClientRects().length ? filter : $("inviteQuickFilters").firstChild)?.focus({ preventScroll: true });
            }
          } else if (next && destinations.has(id)) {
            const { section, ids: siblings } = destinations.get(id);
            if (!section.isConnected) {
              const following = groupSections.slice(groupSections.indexOf(section) + 1).find(group => group.isConnected);
              list.insertBefore(section, following || null);
            }
            const row = drawRow(next, section);
            const following = siblings.slice(siblings.indexOf(id) + 1)
              .map(sibling => renderedRows.get(sibling)?.row).find(sibling => sibling?.parentElement === section);
            section.insertBefore(row, following || null);
          }
        }
        refreshOverviewCounts();
        refreshSelectionHeading();
        renderEmpty(models);
      };
      refreshInvitationActivity();
      if (focusedHousehold) {
        const row = invitationHouseholdRow(focusedHousehold);
        const action = row?.querySelector(`[data-expanded-popup-action="${CSS.escape(focused.dataset.expandedPopupAction)}"]:not(:disabled)`);
        const replacement = action?.getClientRects().length ? action : row?.querySelector(":scope > summary");
        replacement?.focus({ preventScroll: true });
      }
    }

    function inactiveHouseholds(models, searching) {
      const group = R.dom("details", { class: "admin-management invite-inactive-households" });
      group.append(R.dom("summary", {}, T("Inactive households") + " · " + models.length));
      setDisclosure(group, "invite-inactive-households", searching);
      for (const { h } of models) {
        const row = R.dom("div", { class: "invite-inactive-row" });
        row.dataset.inviteInactiveHousehold = h.id;
        const label = R.householdName(h) + (h.archived_at ? T("interface.messages.archived_2") : "");
        row.append(R.dom("span", {}, label), popupTrigger(h, "invitation"));
        group.append(row);
      }
      return group;
    }

    function resetFilters(keepSearch = false) {
      views.active.clear();
      inviteInterestFilter = "all";
      inviteAttendanceFilter = "all";
      inviteSessionFilter = null;
      for (const selected of Object.values(groupSelections)) selected.clear();
      languageSelection.clear();
      serviceSelection.clear();
      if (!keepSearch) $("inviteSearch").value = "";
    }
    clearFiltersButton.addEventListener("click", () => {
      resetFilters();
      render();
      $("inviteQuickFilters").firstChild.focus({ preventScroll: true });
    });

    function openHousehold(householdId, recordId) {
      views.showList();
      resetFilters();
      render();
      const row = invitationHouseholdRow(householdId);
      if (!row) { window.RSVP_ADMIN_SEARCH.enhance({ R, T, iconAction }).open("inviteSearch"); return; }
      for (let parent = row.parentElement; parent && parent !== $("inviteRows"); parent = parent.parentElement)
        if (parent.matches("details")) parent.open = true;
      if (row.matches("details")) row.open = true;
      row.scrollIntoView({ block: "nearest" });
      openInvitation(householdId, row.querySelector("[data-invitation-popup-trigger]"), recordId, true);
    }
    function listContext() {
      return { responses: views.current === "responses", attention: views.current === "attention",
        followingUp: views.active.has("reply") || views.active.has("visits") || views.active.get("delivery") === "sent" };
    }
    function followUp(kind, id, trigger) {
      if (!getActor() || !can("invites", "edit") || !visibleHouseholdIds.includes(id)) return;
      const latest = getOverviewStore().households.find(household => household.id === id);
      const model = currentModel(id);
      if (!model || model.replied || !latest || latest.rsvp_state === "locked" || latest.latest_rsvp_submission_id) {
        render();
        return;
      }
      if (kind === "late") {
        openRsvp(id, trigger);
        const dialog = window.RSVP_POPUPS.get("invites-rsvp-editor");
        if (dialog?.dataset.householdId === id) dialog.querySelector('[data-rsvp-action="late"]:enabled')?.click();
      } else if (kind === "reminder" && getStore().settings?.is_published && model.latest?.status === "sent") {
        openInvitation(id, trigger, model.latest.id);
        revealReminder(id);
      }
    }
    function exportResponses(ids) {
      if (!getActor() || !can("invites") || views.current !== "responses") return;
      const store = getOverviewStore();
      const food = can("food") && store.settings.food_enabled;
      const selected = new Set(ids);
      const scope = new Map(overviewModels(store).map(model => [model.h.id, model]));
      const data = [["Household", "RSVP", "Attending", "Declined", "Pending", ...(food ? ["Food"] : [])].map(label => T(label))];
      for (const id of visibleHouseholdIds) {
        if (!selected.has(id) || !scope.has(id)) continue;
        const model = scope.get(id);
        const state = window.RSVP_ADMIN_INVITE_VIEWS.foodStatus(model, store.settings.food_stage);
        const row = [R.householdName(model.h), replyLabel(model, T("Not sent")),
          model.attendance.attending, model.attendance.declined, model.attendance.pending];
        if (food) row.push(state === "food-confirmed" ? T("Food confirmed") : state ? T("Food pending") : "");
        data.push(row);
      }
      if (data.length === 1) return;
      // Spreadsheet applications can evaluate formulas even in quoted fields.
      const quote = value => {
        const text = String(value).replaceAll('"', '""');
        return '"' + (/^\s*[=+@-]/.test(text) ? "'" : "") + text + '"';
      };
      R.dl("rsvp-responses.csv", "\ufeff" + data.map(row => row.map(quote).join(",")).join("\r\n"), "text/csv;charset=utf-8");
    }
    function renderScreenChange() {
      if (lastScreen !== screenSize() && getActor() && getStore().settings && can("invites")) render();
    }
    desktopScreen.addEventListener("change", renderScreenChange);
    tabletScreen.addEventListener("change", renderScreenChange);
    compactAnswers.addEventListener("change", () => {
      if (views.current === "combined" && getActor() && getStore().settings && can("invites")) render();
    });
    detailScreen.addEventListener("change", () => {
      if (views.current !== "combined" && getActor() && getStore().settings && can("invites")) render();
    });
    selectionToggle.addEventListener("click", () => {
      if (!getActor() || !can("invites")) return;
      views.close();
      if (selecting) {
        selecting = false;
        // The bulk controller refreshes the list after clearing its selection.
        if (!clearSelection()) selecting = true;
      } else {
        selecting = true;
        render();
      }
      selectionToggle.focus({ preventScroll: true });
    });
    function closeOutsideToolbarChoice(event) {
      const dropdown = document.querySelector(".invite-toolbar-choice[open]");
      if (dropdown && !dropdown.contains(event.target)) dropdown.open = false;
    }
    document.addEventListener("pointerdown", closeOutsideToolbarChoice);
    document.addEventListener("focusin", closeOutsideToolbarChoice);
    return { render, openHousehold, refreshInvitationActivity, refreshOverviewCounts, listContext, followUp, exportResponses,
      focusInvitation(householdId, recordId) {
        return invitationPopup?.dialog.dataset.householdId === householdId && reconcileInvitation(recordId);
      },
      refreshSentRows: (...args) => refreshSentRows(...args),
      getVisibleHouseholdIds: () => views.current === "attention" ? [] : visibleHouseholdIds.slice() };
  }
  window.RSVP_ADMIN_INVITES = { create };
})();
