// Invitation delivery draft editor, records, household sections and history.
// Permissions, mutable data, RPCs and reload remain controller-owned.
(function () {
  "use strict";
  function create({
    R,
    T,
    getStore,
    disclosure,
    adminTime,
    show,
    can,
    managementRpc,
    householdPrimaryContact,
    householdPrimaryGuest,
    primaryContactChannel,
    managementForm,
    saveForm,
    invitationDraft,
    actorName,
    field,
    reload,
    viewInInvites,
    changeToDraft,
    focusInInvitation,
  }) {
    const pendingDeletes = new Set(), pendingReady = new Set();
    function inviteEditAccess(node) {
      node.dataset.requiresSection = "invites";
      node.dataset.requiresLevel = "edit";
      return node;
    }
    function canDeleteDraft(q) {
      // The RPC also checks for protected history that the queue view does not expose.
      return q.id && q.status === "draft" && can("invites", "edit") &&
        !q.share_handoff_at && !q.shortcut_linked && !q.handed_to_shortcuts_at && !q.shortcuts_batch_id &&
        !q.shortcuts_attempt_id && !q.shortcuts_processed_at && !q.verified_sent_at &&
        !getStore().deliveries.some(delivery => delivery.queue_id === q.id);
    }
    function deleteDraftButton(q) {
      const remove = R.dom("button", { type: "button", class: "btn secondary danger" }, T("Delete"));
      remove.dataset.deleteDraft = q.id;
      remove.addEventListener("click", async () => {
        const record = remove.closest("[data-delivery-id]"),
          form = remove.closest("form") || record?.querySelector("form.delivery-review-form");
        if (pendingDeletes.has(q.id) || pendingReady.has(q.id) || !canDeleteDraft(q) || form?.getAttribute("aria-busy") === "true") return;
        pendingDeletes.add(q.id);
        const buttons = record?.querySelectorAll("[data-delete-draft]") || [remove];
        for (const button of buttons) button.disabled = true;
        record?.setAttribute("aria-busy", "true");
        form?.setAttribute("aria-busy", "true");
        form?.cleanSaveUpdate?.();
        let failed = false;
        try {
          const warning = T("Delete draft?") + " " + T("This permanently removes the draft’s message and saved recipient details.");
          if (!await window.RSVP_INLINE.confirm(warning, { action: "Delete", trigger: remove })) return;
          if (!canDeleteDraft(q) || !remove.isConnected) return;
          await managementRpc("admin_delete_delivery_draft", { p_id: q.id, p_expected_revision: q.revision });
          form?.dispatchEvent(new Event("rsvp:form-saved", { bubbles: true }));
          await reload();
        } catch (error) { failed = true; show(R.safeError(error), "error"); }
        finally {
          pendingDeletes.delete(q.id);
          for (const button of buttons) button.disabled = false;
          record?.removeAttribute("aria-busy");
          form?.removeAttribute("aria-busy");
          form?.cleanSaveUpdate?.();
          if (failed && remove.isConnected && !remove.disabled && remove.getClientRects().length) remove.focus({ preventScroll: true });
        }
      });
      return remove;
    }
    function deliveryEditor(h, q = {}) {
      const primary = householdPrimaryContact(h),
        guest = householdPrimaryGuest(h);
      const f = managementForm();
      f.classList.add("delivery-review-form");
      f.dataset.formKey = "delivery:" + (q.id || h.id + (q.draft_key ? ":reminder:" + q.draft_key : ":new"));
      if (!q.id) f.dataset.initialDraft = "true";
      const inferred = window.RSVP_ADMIN_OVERVIEW.invitationService(primary, guest);
      const preferred = h.invitation_method || (primary ? primaryContactChannel(primary) : inferred === "none" ? null : inferred);
      const initial = q.channel || preferred || "messages";
      const formats = window.RSVP_INVITATION_TEXT.formatOptions(T);
      // Keep an older delivery editable without creating a fourth format for new invitations.
      if (initial === "manual") formats.push(["manual", T("interface.messages.manual_in_person")]);
      if (initial === "postal") formats.push(["postal", T("interface.messages.postal")]);
      const format = field(f, T("Invitation format"), initial === "whatsapp" ? "messages" : initial, formats);
      const description = R.dom("small", { class: "micro" });
      format.closest("label").append(description);
      const activeContacts = () => getStore().contacts.filter(c => c.household_id === h.id && !c.archived_at);
      const contact = field(
        f,
        T("interface.messages.delivery_recipient"),
        q.contact_id || "",
        [
          ["", T("interface.messages.household_contact_details")],
          ...activeContacts()
            .map((c) => [
              c.id,
              (c.contact_name || c.contact_type) + " · " + c.contact_value,
            ]),
        ],
      );
      const whatsapp = field(f, T("Use WhatsApp"), initial === "whatsapp", null, "checkbox");
      const channel = () => format.value === "messages" && whatsapp.checked ? "whatsapp" : format.value;
      const recipient = R.dom("p", { class: "micro span-2" });
      function showRecipient() {
        const route = channel();
        description.textContent = formats.find(([key]) => key === format.value)?.[2] || "";
        description.hidden = !description.textContent;
        whatsapp.closest("label").classList.toggle("hidden", format.value !== "messages");
        const type = window.RSVP_INVITATION_TEXT.contactType(route);
        const contacts = new Map(activeContacts().map(c => [c.id, c]));
        for (const option of contact.options) {
          if (!option.value) continue;
          option.disabled = route !== "manual" && contacts.get(option.value)?.contact_type !== type;
          if (option.disabled && option.selected) contact.value = "";
        }
        const c = contacts.get(contact.value);
        const value = c?.contact_value || (primary?.contact_type === type ? primary.contact_value
          : route === "postal" ? h.postal_address : route === "manual" ? R.householdName(h)
          : window.RSVP_ADMIN_OVERVIEW.invitationRecipient(primary, guest, route));
        recipient.textContent =
          T("interface.messages.recipient") +
          (value ||
            T(
              "interface.messages.missing_add_contact_details_before_marking_ready",
            ));
      }
      showRecipient();
      format.addEventListener("change", showRecipient);
      contact.addEventListener("change", () => {
        const selected = activeContacts().find(c => c.id === contact.value);
        whatsapp.checked = (selected ? selected.preferred_method : preferred) === "whatsapp";
        showRecipient();
      });
      f.append(recipient);
      const useTemplate = !q.id && !q.message_body;
      let automatic = useTemplate ? invitationDraft(h, channel(), { templateId: q.template_id, contactId: contact.value }) : null;
      if (automatic?.hasTemplate) f.dataset.initialDraft = "true";
      const venueContext = field(f, T("Venue context"), automatic?.context?.venueId || "", [["", T("No specific venue")], ...getStore().locations.filter(v=>!v.archived_at).map(v=>[v.id,v.name])]);
      const sessionContext = field(f, T("Session context"), automatic?.context?.sessionId || "", [["", T("No specific session")], ...getStore().sessions.filter(s=>s.is_active).map(s=>[s.id,s.name])]);
      const resolvedText = text => {
        const resolved = window.RSVP_INVITATION_TEXT.context(getStore(), {
          household: h, channel: channel(), contactId: contact.value, language: h.language || "en",
          venueId: venueContext.value, sessionId: sessionContext.value,
        });
        try { return window.RSVP_PLACEHOLDERS.fill(text, resolved.values, resolved.options); } catch (_) { return text; }
      };
      const custom = disclosure(T("Customize this delivery"), "delivery-customize span-2"),
        preview = R.dom("section", { class: "delivery-draft-preview span-2" });
      preview.setAttribute("aria-label", T("Review delivery"));
      f.append(preview, custom);
      const customFields = R.dom("div", { class: "form-grid" });
      custom.append(customFields);
      const subject = field(
        customFields,
        T("interface.messages.message_subject"),
        q.message_subject ??
          automatic?.subject ??
          (q.id ? "" : getStore().settings?.event_name),
        null,
        "text",
        false,
        300,
      );
      const body = field(
        customFields,
        T("interface.messages.message_text"),
        q.message_body ??
          automatic?.body ??
          (getStore().settings?.is_published && h.invite_code
            ? R.invitationURL(h.invite_code)
            : "{invitation_link}"),
        null,
        "textarea",
        true,
        10000,
      );
      body.closest("label").classList.add("span-2");
      const picture = window.RSVP_INVITATION_IMAGE.editor(
        customFields, q.message_image ?? automatic?.image, { R, T },
      );
      const pictureEditor = customFields.querySelector(".invitation-picture-editor");
      customFields.append(R.dom("p", { class: "micro span-2" }, T("Changes apply to this delivery only; the saved template stays unchanged.")));
      function renderPreview() {
        preview.replaceChildren(R.dom("h3", {}, T("Review delivery")));
        if (useTemplate && !automatic?.hasTemplate) preview.append(R.dom("p", { class: "micro" }, T("No custom template. New drafts use fallback wording.")));
        if (format.value === "email") preview.append(R.dom("strong", {}, resolvedText(subject.value)));
        preview.append(R.dom("pre", { class: "delivery-message" }, resolvedText(body.value)));
        pictureEditor.hidden = format.value === "sms";
        if (!pictureEditor.hidden) window.RSVP_INVITATION_IMAGE.preview(preview, picture.get(), { R, T });
      }
      if (useTemplate) {
        const changeContext = () => {
          const session = getStore().sessions.find(s => s.id === sessionContext.value);
          if (session && venueContext.value && session.location_id !== venueContext.value) sessionContext.value = "";
          const next = invitationDraft(h, channel(), {
            templateId: q.template_id, contactId: contact.value, venueId: venueContext.value, sessionId: sessionContext.value,
          });
          if (subject.value === automatic.subject) subject.value = next.subject;
          if (body.value === automatic.body) body.value = next.body;
          automatic = next;
          renderPreview();
        };
        venueContext.addEventListener("change", changeContext);
        sessionContext.addEventListener("change", changeContext);
        contact.addEventListener("change", changeContext);
      }
      f.addEventListener("input", renderPreview);
      f.addEventListener("change", renderPreview);
      // Required message controls remain reachable when native validation fails.
      custom.addEventListener("invalid", () => { custom.open = true; }, true);
      if (useTemplate)
        format.addEventListener("change", () => {
          const next = invitationDraft(h, channel(), { templateId: q.template_id, contactId: contact.value });
          venueContext.value = next.context.venueId;
          sessionContext.value = next.context.sessionId;
          if (subject.value === automatic.subject) subject.value = next.subject;
          if (body.value === automatic.body) body.value = next.body;
          if (JSON.stringify(picture.get()) === JSON.stringify(automatic.image || null))
            picture.set(next.image);
          automatic = next;
          f.dataset.initialDraft = "true";
          renderPreview();
        });
      if (
        getStore().settings?.is_published &&
        h.invite_code &&
        q.id &&
        ["draft", "ready", "failed"].includes(q.status)
      ) {
        body.value = body.value.replaceAll(
          "{invitation_link}",
          R.invitationURL(h.invite_code),
        );
      }
      const status = field(
        f,
        T("interface.messages.delivery_status"),
        !getStore().settings?.is_published &&
          ["ready", "failed"].includes(q.status)
          ? "draft"
          : q.status || "draft",
        [
          ["draft", T("interface.messages.draft")],
          ...(getStore().settings?.is_published
            ? [["ready", T("interface.messages.ready_to_send")]]
            : []),
          ...(q.id
            ? [
                ...(getStore().settings?.is_published
                  ? [["failed", T("interface.messages.failed_attempt")]]
                  : []),
                ["cancelled", T("interface.messages.cancelled")],
              ]
            : []),
        ],
      );
      const reason = field(
        f,
        T("interface.messages.delivery_change_note"),
        "",
        null,
        "textarea",
        false,
        2000,
      );
      status.addEventListener(
        "change",
        () =>
          (reason.required = ["failed", "cancelled"].includes(status.value)),
      );
      if (!q.id) {
        status.closest("label").classList.add("hidden");
        reason.closest("label").classList.add("hidden");
      }
      renderPreview();
      if (q.shortcut_linked) {
        // A Shortcuts batch owns the exact recipient and content snapshot.
        for (const input of [format, contact, whatsapp, venueContext, sessionContext]) input.disabled = true;
        custom.hidden = true;
        custom.classList.add("hidden");
        preview.append(R.dom("p", { class: "micro" },
          T("This invitation belongs to a Shortcuts batch. Create a new invitation to change the recipient, format or message.")));
      }
      f.append(
        R.dom(
          "p",
          { class: "micro span-2" },
          T(
            "interface.messages.saving_a_draft_or_marking_it_ready_does_not_send_a_message_review",
          ),
        ),
      );
      const form = saveForm(
        f,
        q.id
          ? T("Save")
          : T("Save draft"),
        async () =>
          managementRpc("admin_save_delivery", {
            p_id: q.id || null,
            p_household_id: h.id,
            p_expected_revision: q.revision ?? null,
            p_values: {
              channel: q.shortcut_linked ? q.channel : channel(),
              contact_id: q.shortcut_linked ? q.contact_id : contact.value || null,
              message_subject: q.shortcut_linked ? q.message_subject : resolvedText(subject.value.trim()),
              message_body: q.shortcut_linked ? q.message_body : resolvedText(body.value),
              message_image: q.shortcut_linked ? q.message_image : format.value === "sms" ? null : await picture.read(),
              status: status.value,
              reason: reason.value.trim(),
              ...(!q.id && automatic?.templateId && automatic.templateRevision ? {
                source_template_id: automatic.templateId,
                source_template_revision: automatic.templateRevision,
              } : {}),
            },
          }),
      );
      if (canDeleteDraft(q)) {
        const lifecycle = R.dom("span", { class: "editor-lifecycle-actions" });
        lifecycle.append(deleteDraftButton(q)); form.saveActions.prepend(lifecycle);
      }
      if (!q.id) {
        const save = form.saveActions.querySelector('button[type="submit"]');
        save.addEventListener("click", () => { status.value = "draft"; });
        if (getStore().settings?.is_published) {
          const ready = R.dom("button", { class: "btn secondary", type: "button" }, T("Mark ready"));
          ready.addEventListener("click", () => {
            if (form.getAttribute("aria-busy") === "true" || !can("invites", "edit")) return;
            status.value = "ready";
            status.dispatchEvent(new Event("change", { bubbles: true }));
            form.requestSubmit(save);
          });
          form.saveActions.insertBefore(ready, form.saveActions.querySelector("[data-discard]"));
        }
      }
      return form;
    }

    function canMarkReady() {
      return getStore().settings?.is_published === true && can("invites", "edit") && can("sendInvites");
    }

    function focusAfterReadiness(householdId, recordId, action) {
      if (focusInInvitation(householdId, recordId)) return;
      const row = document.querySelector(`[data-invite-household="${CSS.escape(householdId)}"]`);
      const target = [row?.querySelector(action + ":enabled"), row?.querySelector("[data-invitation-popup-trigger]"),
        row?.querySelector(":scope > summary"), document.querySelector('#statsGrid [data-invite-filter][aria-pressed="true"]')]
        .find(control => control?.getClientRects().length);
      target?.focus({ preventScroll: Boolean(row) });
    }

    async function saveReady(household, queue, body) {
      const id = await managementRpc("admin_save_delivery", {
        p_id: queue.id,
        p_household_id: household.id,
        p_expected_revision: queue.revision,
        p_values: {
          status: "ready",
          channel: queue.channel,
          contact_id: queue.contact_id || null,
          message_subject: window.RSVP_INVITATION_TEXT.deliverySubject(household, queue, R),
          message_body: body,
          message_image: queue.channel === "sms" ? null : queue.message_image ?? null,
          expected_invitation_code: household.invite_code,
        },
      });
      if (id !== queue.id) throw Error(T("Changed. Try again."));
      return true;
    }

    function markReadyButton(h, q, record) {
      const ready = R.dom("button", { type: "button", class: "btn secondary" }, T("Make invitation(s)"));
      ready.dataset.markDeliveryReady = q.id;
      ready.addEventListener("click", async () => {
        if (ready.disabled || !ready.isConnected || pendingReady.has(q.id) || pendingDeletes.has(q.id) || !canMarkReady()) return;
        const form = record.querySelector("form.delivery-review-form");
        if (form?.getAttribute("aria-busy") === "true") return;
        if (form?.saveActions?.querySelector('button[type="submit"]:enabled')) {
          show(T("interface.messages.unsaved_changes_select_save_to_update_the_database"), "warning");
          return;
        }
        const store = getStore();
        const household = store.households.find(row => row.id === h.id && !row.archived_at);
        const current = window.RSVP_ADMIN_OVERVIEW.invitationRecords(store, h.id).find(row => row.status !== "cancelled");
        const body = household && current?.id === q.id && current.status === "draft" && current.revision === q.revision &&
          (!current.invitation_code_snapshot || current.invitation_code_snapshot === household.invite_code) &&
          window.RSVP_INVITATION_TEXT.deliveryMessage(household, current, R);
        if (!body) {
          show(T("interface.messages.refresh_and_save_this_delivery_again_before_sending"), "warning");
          return;
        }

        pendingReady.add(q.id);
        ready.disabled = true;
        record.setAttribute("aria-busy", "true");
        form?.setAttribute("aria-busy", "true");
        form?.cleanSaveUpdate?.();
        let saved = false, refreshed = false;
        try {
          await saveReady(household, current, body);
          saved = true;
          refreshed = await reload();
          if (refreshed) show(T("interface.messages.changes_saved"), "success");
        } catch (error) {
          show(R.safeError(error), "error");
        } finally {
          pendingReady.delete(q.id);
          record.removeAttribute("aria-busy");
          form?.removeAttribute("aria-busy");
          form?.cleanSaveUpdate?.();
          if (refreshed) focusAfterReadiness(h.id, q.id, '[data-invite-copy="invitation"]');
          if (!saved && ready.isConnected && canMarkReady()) {
            ready.disabled = false;
            if (ready.getClientRects().length) ready.focus({ preventScroll: true });
          }
        }
      });
      return ready;
    }

    function changeToDraftButton(h, q, record) {
      const button = R.dom("button", { type: "button", class: "btn secondary" }, T("Change to Draft"));
      button.dataset.changeToDraft = q.id;
      button.addEventListener("click", async () => {
        if (button.disabled || !button.isConnected || !can("invites", "edit")) return;
        const form = record.querySelector("form.delivery-review-form");
        if (form?.getAttribute("aria-busy") === "true") return;
        if (form?.saveActions?.querySelector('button[type="submit"]:enabled')) {
          show(T("interface.messages.unsaved_changes_select_save_to_update_the_database"), "warning");
          return;
        }
        button.disabled = true;
        record.setAttribute("aria-busy", "true");
        form?.setAttribute("aria-busy", "true");
        form?.cleanSaveUpdate?.();
        let saved = false, refreshed = false;
        try {
          saved = await changeToDraft(h, q);
          if (!saved) {
            show(T("Changed. Try again."), "warning");
            return;
          }
          refreshed = await reload();
          if (refreshed) show(T("interface.messages.changes_saved"), "success");
        } catch (error) {
          show(R.safeError(error), "error");
        } finally {
          record.removeAttribute("aria-busy");
          form?.removeAttribute("aria-busy");
          form?.cleanSaveUpdate?.();
          if (refreshed) focusAfterReadiness(h.id, q.id, ".invite-review-action");
          if (!saved && button.isConnected && can("invites", "edit")) {
            button.disabled = false;
            if (button.getClientRects().length) button.focus({ preventScroll: true });
          }
        }
      });
      return button;
    }

    function sentConfirmation(q) {
      const sent = getStore().deliveries.find(delivery => delivery.queue_id === q.id);
      if (!sent && q.status !== "sent") return null;
      const text = sent
        ? T("interface.messages.manually_recorded_as_sent") + adminTime(sent.confirmed_at) +
          " · " + actorName(sent.confirmed_by) + (sent.delivery_note ? " · " + sent.delivery_note : "")
        : T("interface.messages.recorded_sent") + " · " + adminTime(q.sent_at || q.updated_at);
      return R.dom("p", { class: "notice success" }, text);
    }

    function deliveryChannel(channel) {
      return ({
        email: T("interface.messages.email"),
        sms: T("Text-Only") + " · SMS",
        messages: T("Photo & Text"),
        whatsapp: T("Photo & Text") + " · WhatsApp",
        postal: T("interface.messages.postal"),
        manual: T("interface.messages.manual"),
      })[channel] || channel;
    }

    function deliveryStatus(status) {
      return ({
        draft: T("interface.messages.draft"),
        ready: T("interface.messages.ready"),
        sent: T("interface.messages.recorded_sent"),
        failed: T("interface.messages.failed"),
        cancelled: T("interface.messages.cancelled"),
      })[status] || status;
    }

    function deliveryPreview(host, reveal, { recipient = {}, subject, body, picture }) {
      const message = R.dom("pre", { class: "delivery-message" }, body);
      const to = [recipient.contact_name, recipient.contact_value].filter(Boolean).join(" · ");
      if (to) host.append(R.dom("p", { class: "small" }, T("interface.messages.to") + to));
      if (subject) host.append(R.dom("p", { class: "micro" }, subject));
      host.append(message);
      if (!picture) return;
      // Delay decoding attached pictures until their actual disclosure opens.
      const showPicture = () => {
        if (!reveal.open) return;
        reveal.removeEventListener("toggle", showPicture);
        const fragment = document.createDocumentFragment();
        window.RSVP_INVITATION_IMAGE.preview(fragment, picture, { R, T });
        message.after(fragment);
      };
      if (reveal.open) showPicture();
      else reveal.addEventListener("toggle", showPicture);
    }

    function deliveryRecord(h, q, {
      editable, historyOnly, prepareDraft = false, standalone = false, reveal,
    }) {
      const store = getStore();
      const d = reveal ? R.dom("div") : disclosure([
        deliveryChannel(q.channel), deliveryStatus(q.status), adminTime(q.updated_at),
      ].filter(Boolean).join(" · "));
      d.dataset.deliveryId = q.id;
      const preparedBody = prepareDraft && store.settings?.is_published &&
        window.RSVP_INVITATION_TEXT.deliveryMessage(h, q, R);
      deliveryPreview(d, reveal || d, {
        recipient: q.recipient_snapshot || {},
        subject: preparedBody ? window.RSVP_INVITATION_TEXT.deliverySubject(h, q, R) : q.message_subject,
        body: preparedBody || q.message_body,
        picture: q.channel === "sms" && !historyOnly && !["sent", "cancelled", "failed"].includes(q.status) ? null : q.message_image,
      });
      let copy;
      if (!standalone && !prepareDraft) {
        copy = R.dom(
          "button",
          { type: "button", class: "invite-text-action" },
          T("interface.messages.copy_message"),
        );
        copy.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(q.message_body);
            show(T("interface.messages.message_copied"), "success");
          } catch (error) {
            show(R.safeError(error), "error");
          }
        });
        d.append(copy);
      }
      if (
        !standalone &&
        !historyOnly &&
        store.settings?.is_published &&
        can("sendInvites") &&
        q.status === "ready" &&
        !h.archived_at &&
        q.invitation_code_snapshot === h.invite_code
      ) {
        window.RSVP_DEVICE_DELIVERY.appendShare(d, {
          R,
          T,
          q,
          show,
          authorize: () =>
            managementRpc("admin_authorize_device_send", { p_queue_id: q.id }),
          recordHandoff: (id) =>
            managementRpc("admin_record_share_handoff", {
              p_queue_id: q.id,
              p_expected_revision: q.revision,
              p_handoff_id: id,
            }),
        });
        try {
          const href = window.RSVP_DEVICE_DELIVERY.compose(q);
          if (href) {
            const link = R.dom(
              "a",
              { class: "invite-text-action" },
              T(
                {
                  email: "Open email",
                  sms: "Open Messages",
                  messages: "Open Messages",
                  whatsapp: "Open WhatsApp",
                }[q.channel],
              ),
            );
            link.href = href;
            link.rel = "noopener noreferrer";
            if (q.channel === "whatsapp") link.target = "_blank";
            link.addEventListener("click", async (event) => {
              event.preventDefault();
              const popup =
                q.channel === "whatsapp"
                  ? window.open("about:blank", "_blank")
                  : null;
              try {
                if (
                  (await managementRpc("admin_authorize_device_send", {
                    p_queue_id: q.id,
                  })) !== true
                )
                  throw Error(
                    T(
                      "This action is not allowed by your administrator permissions.",
                    ),
                  );
                if (popup) {
                  popup.opener = null;
                  popup.location.href = href;
                } else location.href = href;
              } catch (error) {
                popup?.close();
                show(R.safeError(error), "error");
              }
            });
            d.append(link);
            d.append(
              R.dom(
                "p",
                { class: "micro" },
                T(
                  q.message_image && q.channel !== "sms"
                    ? "Use Share invitation to include the picture. Opening an app directly leaves it out."
                    : q.channel === "sms" || q.channel === "messages"
                      ? "Copy the message, open Messages, then paste and send."
                      : "Review the message in your device app and tap Send.",
                ),
              ),
            );
            d.append(
              R.dom(
                "p",
                { class: "micro" },
                T(
                  "interface.messages.opening_an_app_does_not_mark_this_message_as_sent_return_here_to_",
                ),
              ),
            );
          }
        } catch (error) {
          d.append(R.dom("p", { class: "notice" }, T(error.message)));
        }
      } else if (
        !standalone &&
        !historyOnly &&
        store.settings?.is_published &&
        can("sendInvites") &&
        q.status === "ready"
      )
        d.append(
          R.dom(
            "p",
            { class: "notice" },
            T(
              "interface.messages.refresh_and_save_this_delivery_again_before_sending",
            ),
          ),
        );
      if (
        store.settings?.is_published &&
        can("invites", "edit") &&
        editable &&
        q.status === "sent" &&
        !h.archived_at
      ) {
        const followup = inviteEditAccess(disclosure(
          T("interface.messages.prepare_reminder"),
          "edit-only",
        ));
        followup.append(
          R.dom(
            "p",
            { class: "micro" },
            T(
              "interface.messages.creates_a_separate_draft_using_current_contact_details_review_the",
            ),
          ),
        );
        const code = h.language || store.settings?.default_language || "en";
        const message =
          window.RSVP_I18N?.t(
            "interface.messages.a_friendly_reminder_to_reply_to_our_invitation",
            {},
            code,
          ) || "A friendly reminder to reply to our invitation:";
        followup.append(
          deliveryEditor(h, {
            draft_key: q.id,
            // A one-time route or recipient must not carry over to a new invitation.
            ...(["manual", "postal"].includes(q.channel) && { channel: q.channel, contact_id: q.contact_id }),
            message_subject: q.message_subject,
            message_body: message + "\n" + R.invitationURL(h.invite_code),
          }),
        );
        d.append(followup);
      }
      if (!standalone) {
        const confirmation = sentConfirmation(q);
        if (confirmation) d.append(confirmation);
      }
      if (
        can("invites", "edit") &&
        editable &&
        !["sent", "cancelled"].includes(q.status)
      ) {
        const edit = inviteEditAccess(disclosure(
          T("interface.messages.edit_delivery"),
          "edit-only",
        ));
        edit.append(deliveryEditor(h, q));
        d.append(edit);
      }
      if (
        !standalone &&
        !historyOnly &&
        store.settings?.is_published &&
        can("sendInvites") &&
        q.status === "ready"
      ) {
        const form = R.dom("form", { class: "invitation-send-form form-grid" }),
          note = field(
            form,
            T("interface.messages.sent_note"),
            "",
            null,
            "textarea",
            false,
            2000,
          ),
          ack = field(
            form,
            T(
              "interface.messages.i_sent_this_message_to_the_displayed_recipient",
            ),
            false,
            null,
            "checkbox",
            true,
          ),
          save = R.dom(
            "button",
            { class: "btn", type: "submit" },
            T("interface.messages.record_as_sent"),
          );
        save.disabled = true;
        ack.addEventListener("change", () => (save.disabled = !ack.checked));
        form.append(save);
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          if (!ack.checked || !can("sendInvites")) return;
          save.disabled = true;
          try {
            await managementRpc("admin_record_delivery_sent", {
              p_queue_id: q.id,
              p_expected_revision: q.revision,
              p_note: note.value.trim(),
            });
            await reload();
          } catch (error) {
            show(R.safeError(error), "error");
            save.disabled = false;
          }
        });
        d.append(form);
      }
      const removeDraft = editable && canDeleteDraft(q);
      const markReady = !standalone && prepareDraft && canMarkReady();
      if (removeDraft || markReady) {
        const actions = inviteEditAccess(R.dom("div", { class: "form-actions delivery-read-actions edit-only" }));
        if (markReady) actions.append(markReadyButton(h, q, d));
        if (!markReady && copy) actions.append(copy);
        if (removeDraft) {
          const lifecycle = R.dom("span", { class: "editor-lifecycle-actions" });
          lifecycle.append(deleteDraftButton(q));
          actions.prepend(lifecycle);
        }
        d.append(actions);
      }
      return d;
    }
    function currentInvitation(h, q, options) {
      const section = R.dom("section", { class: "current-invitation" });
      const entry = deliveryRecord(h, q, options);
      section.append(R.dom("h3", {}, T("Current invitation")), entry);
      return section;
    }

    function sentDeliveryLog(q, sent) {
      const snapshot = sent?.message_snapshot;
      const legacy = q.status === "sent" ? q : {};
      // The saved record does not distinguish an invitation from a reminder.
      const label = [
        deliveryStatus("sent"),
        deliveryChannel(snapshot ? snapshot.channel : legacy.channel),
        snapshot ? snapshot.subject : legacy.message_subject,
        sent?.confirmed_by && actorName(sent.confirmed_by),
        adminTime(sent?.confirmed_at || legacy.sent_at || legacy.updated_at),
      ].filter(Boolean).join(" · ");
      const canPreview = can("invites") && typeof snapshot?.body === "string" && snapshot.body.trim();
      const log = canPreview ? disclosure(label) : R.dom("p", { class: "micro" }, label);
      log.dataset.deliveryLogQueueId = q.id;
      if (canPreview) {
        // Compact loads omit the duplicate picture stored with the same immutable sent row.
        const picture = Object.hasOwn(snapshot, "message_image") ? snapshot.message_image
          : q.status === "sent" ? q.message_image : null;
        deliveryPreview(log, log, {
          recipient: sent.recipient_snapshot || {}, subject: snapshot.subject,
          body: snapshot.body, picture,
        });
        if (sent.delivery_note) log.append(R.dom("p", { class: "micro" }, sent.delivery_note));
      } else if (sent?.delivery_note) log.append(" · ", sent.delivery_note);
      return log;
    }

    function invitationSection(h, current) {
      const store = getStore();
      const transitions = {};
      const sections = R.dom("div", { class: "invite-household-submenus" });
      const invitations = disclosure(T("Current invitation(s)"));
      const drafts = disclosure(T("Drafts"));
      const logs = disclosure(T("Delivery logs"));
      invitations.dataset.inviteDeliverySubmenu = "current";
      drafts.dataset.inviteDeliverySubmenu = "drafts";
      logs.dataset.inviteDeliverySubmenu = "logs";
      logs.id = "invite-delivery-" + h.id;

      const records = window.RSVP_ADMIN_OVERVIEW.invitationRecords(store, h.id);
      const sameInvitation = record => h.invite_code && record.invitation_code_snapshot === h.invite_code;
      const lastSent = records.find(record => record.status === "sent" && sameInvitation(record));
      const ready = records.filter(record =>
        record === lastSent ||
        (record.status === "ready" && (record.id === current?.id || sameInvitation(record))) ||
        (record.status === "sent" && record.id === current?.id),
      );
      const pending = records.filter(record => ["draft", "failed"].includes(record.status));
      const confirmations = new Map(store.deliveries.map(sent => [sent.queue_id, sent]));
      const history = records.filter(record =>
        record.status === "sent" || confirmations.has(record.id) ||
        (!ready.includes(record) && !pending.includes(record)),
      ).sort((left, right) => {
        const time = record => confirmations.get(record.id)?.confirmed_at || record.updated_at || "";
        return time(right).localeCompare(time(left));
      });
      for (const [bucket, items, empty] of [
        [invitations, ready, "No ready or sent invitations"],
        [drafts, pending, "No drafts"],
      ]) {
        if (!items.length) {
          bucket.append(R.dom("p", { class: "micro" }, T(empty)));
          continue;
        }
        const group = R.dom("div", { class: "current-invitation" });
        for (const record of items) {
          const primary = record.id === current?.id;
          const entry = deliveryRecord(h, record, {
            editable: primary || pending.includes(record) || record === lastSent,
            prepareDraft: primary && record.status === "draft",
            standalone: true,
            reveal: items.length === 1 ? bucket : undefined,
          });
          if (primary) {
            group.id = "invite-current-" + h.id;
            entry.dataset.primaryDelivery = "";
            if (record.status === "draft" && canMarkReady()) transitions.ready = markReadyButton(h, record, entry);
            if (record.status === "ready" && can("invites", "edit")) transitions.draft = changeToDraftButton(h, record, entry);
          }
          group.append(entry);
        }
        bucket.append(group);
      }
      if (history.length) {
        logs.firstElementChild.append(" · ", R.dom("small", { class: "muted" }, String(history.length)));
        for (const record of history) {
          const sent = confirmations.get(record.id);
          if (sent || record.status === "sent") logs.append(sentDeliveryLog(record, sent));
          else logs.append(deliveryRecord(h, record, { editable: false, historyOnly: true, standalone: true }));
        }
      } else logs.append(R.dom("p", { class: "micro" }, T("interface.messages.no_delivery_recorded_yet")));
      sections.append(invitations, drafts, logs);
      return { sections, transitions };
    }

    function deliverySection(h, { allowCreate = false, historyOnly = false } = {}) {
      const store = getStore();
      const d = disclosure(
        T("interface.messages.invitation_delivery"),
        "feature-section",
      );
      const records = window.RSVP_ADMIN_OVERVIEW.invitationRecords(store, h.id);
      d.append(
        R.dom(
          "p",
          { class: "micro" },
          records.length
            ? T("interface.messages.sent_recorded_sent_pending_pending", {
                sent: records.filter((q) => q.status === "sent").length,
                pending: records.filter((q) =>
                  ["draft", "ready", "failed"].includes(q.status),
                ).length,
              })
            : T("interface.messages.no_delivery_recorded_yet"),
        ),
      );
      if (!allowCreate && !historyOnly && can("invites")) {
        const link = R.dom("a", { class: "btn secondary" }, T("View in Invites"));
        link.href = "#invites";
        link.addEventListener("click", (event) => {
          event.preventDefault();
          viewInInvites(h.id);
        });
        d.append(link);
      }
      if (!records.length) return d;
      const current = historyOnly ? null : records.find(record => record.status !== "cancelled");
      const recordOptions = { editable: allowCreate && !historyOnly, historyOnly };
      const groups = R.dom("div", { class: "invitation-delivery-sections" });
      if (current) {
        groups.append(currentInvitation(h, current, {
          ...recordOptions, prepareDraft: allowCreate && current.status === "draft",
        }));
      }
      const previous = records.filter(record => record !== current);
      if (previous.length) {
        const history = R.dom("section", { class: "household-delivery-history" });
        history.append(R.dom("h3", {}, T("Delivery history")));
        previous.forEach(record => history.append(deliveryRecord(h, record, recordOptions)));
        groups.append(history);
      }
      if (groups.childElementCount) d.append(groups);
      return d;
    }

    return { section: deliverySection, invitationSection, saveReady };
  }
  window.RSVP_ADMIN_DELIVERY_RECORD = Object.freeze({ create });
})();
