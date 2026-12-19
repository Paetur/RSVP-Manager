// Named templates own content and format choices. Deliveries retain
// independent message snapshots when a template changes or is deleted.
(function () {
  "use strict";
  function create({ R, T, actionGlyph, getStore, can, languages, disclosure, row, managementForm, field, saveForm, managementRpc, show, reload }) {
    const { invitationFormat, templateMatches } = window.RSVP_ADMIN_OVERVIEW;
    function formats(channels) {
      // Keep existing manual templates editable without offering manual delivery on new ones.
      const choices = window.RSVP_INVITATION_TEXT.formatOptions(T);
      if (channels.includes("manual")) choices.push(["manual", T("interface.messages.manual")]);
      return choices;
    }
    function normalizedChannels(channels) {
      return [...new Set(channels.map(channel => channel === "manual" ? channel : invitationFormat(channel)))];
    }
    const contentOptions = [["subject", "Subject"], ["message", "Message"], ["shortMessage", "Short Message"], ["picture", "Picture"]];
    const presets = {
      messages: { icon: "photo", options: ["message", "picture"] },
      sms: { icon: "chat", options: ["shortMessage"] },
      email: { icon: "mail", options: ["subject", "message", "picture"] },
    };
    const album = window.RSVP_ADMIN_INVITATION_ALBUM.create({ R, T, getStore, can, managementForm, field, saveForm, managementRpc, show });
    const cards = new Map();
    let newCard = null, editorNumber = 0, choiceHost = null;
    const templates = () => getStore().invitationTemplates || [];
    // The row's language is storage metadata, never a delivery-selection rule.
    function version(template) { return Object.values(template?.versions || {})[0] || null; }
    function options(v) { return v?.options || presets.email.options; }
    function choices(h, channel, templateService = channel) { return templates().filter(t => templateMatches(t.channels, templateService) && version(t, h.language)); }
    function content(template, sms) {
      const enabled = options(template);
      const short = enabled.includes("shortMessage") && (sms || !enabled.includes("message"));
      return {
        subject: enabled.includes("subject") ? template?.subject || "" : "",
        body: (short ? template?.short_body : enabled.includes("message") ? template?.body : "") || "{invitation_link}",
        image: !sms && enabled.includes("picture") ? template?.message_image || null : null,
      };
    }
    function draft(h, channel, binding = {}) {
      const service = binding.templateService || channel;
      const candidates = choices(h, channel, service);
      const named = binding.templateId ? candidates.find(t => t.id === binding.templateId) : candidates[0];
      const template = version(named, h.language), context = { venueId: binding.venueId ?? template?.context_venue_id ?? "", sessionId: binding.sessionId ?? template?.context_session_id ?? "" };
      const resolved = window.RSVP_INVITATION_TEXT.context(getStore(), {
        household: h, channel, contactId: binding.contactId, language: binding.language || template?.language_code || h.language || "en", ...context,
      });
      const fill = text => { try { return window.RSVP_PLACEHOLDERS.fill(text, resolved.values, resolved.options); } catch (_) { return text; } };
      const parts = content(template, channel === "sms");
      return { subject: fill(template ? parts.subject : "{event_name}"), body: fill(parts.body), image: parts.image, hasTemplate: !!template, context, templateId: named?.id, templateRevision: named?.revision };
    }
    function preview(template, channels) {
      if (!channels.length) throw Error(T("Choose at least one invitation format"));
      const { subject, body, image } = content(template, channels.every(c => c === "sms"));
      const resolved = window.RSVP_INVITATION_TEXT.context(getStore(), {
        language: getStore().settings?.default_language, sample: true,
        venueId: template?.context_venue_id, sessionId: template?.context_session_id,
      });
      resolved.values.event_name = T("interface.messages.sample_invitation_event");
      const fill = text => {
        const value = window.RSVP_PLACEHOLDERS.fill(text, resolved.values, resolved.options);
        if (window.RSVP_PLACEHOLDERS.unresolved(value)) throw Error(T("Fill the missing placeholder values or choose a venue/session before sharing."));
        return value;
      };
      return { message_subject: fill(subject || ""), message_body: fill(body || "{invitation_link}"), message_image: image || null };
    }
    function invalidPlaceholders(text) {
      return [...new Set(text.match(/\{[^{}]*\}|[{}]/g) || [])].filter(token => {
        try { window.RSVP_INVITATION_TEXT.validate(token); return false; }
        catch (_) { return true; }
      });
    }
    function languageLabels(tags) {
      const labels = new Map(languages());
      for (const tag of tags) {
        if (!labels.has(tag)) labels.set(tag, languages(tag).find(([code]) => code === tag)?.[1] || tag);
      }
      return labels;
    }
    function multiChoice(form, group, fieldKey, caption, items, initial) {
      const key = group + "-" + fieldKey;
      const field = R.dom("div", { class: "template-choice-field" });
      const label = R.dom("span", { id: key + "-label" }, caption);
      const detail = R.dom("details", { class: "template-choice", name: group });
      detail.dataset.templateChoice = fieldKey;
      const summary = R.dom("summary");
      const pills = R.dom("span", { class: "template-choice-values", id: key + "-values" });
      summary.setAttribute("aria-labelledby", label.id + " " + pills.id);
      summary.append(pills);
      const menu = R.dom("div", { class: "template-choice-menu" });
      const input = R.dom("input", { type: "hidden", value: JSON.stringify(initial) });
      const values = () => JSON.parse(input.value);
      const order = [...new Set([...initial, ...items.map(([key]) => key)])];
      const buttons = items.map(([value, text, description]) => {
        const button = R.dom("button", { type: "button" });
        const name = R.dom("span", {}, text);
        if (description) name.append(R.dom("br"), R.dom("small", {}, description));
        button.append(name);
        button.dataset.value = value;
        button.addEventListener("click", () => {
          if (!can("settings", "edit") || form.getAttribute("aria-busy") === "true") return;
          const selection = new Set(values());
          if (!selection.delete(value)) selection.add(value);
          input.value = JSON.stringify(order.filter(key => selection.has(key)));
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        menu.append(button);
        return { button, text };
      });
      const refresh = () => {
        const selected = values();
        pills.replaceChildren();
        for (const { button, text } of buttons) {
          const active = selected.includes(button.dataset.value);
          button.setAttribute("aria-pressed", String(active));
          if (active) pills.append(R.dom("span", { class: "template-choice-pill" }, text));
        }
        if (!pills.childElementCount) pills.textContent = T("None selected");
      };
      input.addEventListener("change", refresh);
      detail.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !detail.open) return;
        event.preventDefault();
        event.stopPropagation();
        detail.open = false;
        summary.focus();
      });
      detail.append(summary, menu);
      field.append(label, detail, input);
      refresh();
      return { field, input, values };
    }
    function templateOptions(form, serviceChoice, initial) {
      const options = R.dom("fieldset", { class: "template-content-options span-2" });
      options.dataset.templateChoice = "options";
      options.append(R.dom("legend", {}, T("Options")));
      const checks = contentOptions.map(([key, label]) => {
        const check = field(options, T(label), initial.includes(key), null, "checkbox");
        check.value = key;
        check.addEventListener("click", event => {
          if (!can("settings", "edit") || form.getAttribute("aria-busy") === "true") event.preventDefault();
        });
        return check;
      });
      const values = () => checks.filter(check => check.checked).map(check => check.value);
      const picker = R.dom("fieldset", { class: "template-presets span-2" });
      picker.append(R.dom("legend", {}, T("Invitation presets")));
      const buttons = window.RSVP_INVITATION_TEXT.formatOptions(T).map(([key, label]) => {
        const button = R.dom("button", { class: "btn secondary", type: "button" });
        button.dataset.templatePreset = key;
        button.append(actionGlyph(presets[key].icon), R.dom("span", {}, label));
        button.addEventListener("click", () => {
          if (!can("settings", "edit") || form.getAttribute("aria-busy") === "true") return;
          // Only a deliberate preset click replaces the format and options. Wording, picture
          // and language tags survive preset changes, including a switch back from SMS.
          for (const check of checks) check.checked = presets[key].options.includes(check.value);
          serviceChoice.input.value = JSON.stringify([key]);
          serviceChoice.input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        picker.append(button);
        return button;
      });
      const refresh = () => {
        const channels = serviceChoice.values(), enabled = values();
        for (const button of buttons) {
          const key = button.dataset.templatePreset, expected = presets[key].options;
          const active = channels.length === 1 && channels[0] === key &&
            enabled.length === expected.length && enabled.every(value => expected.includes(value));
          button.setAttribute("aria-pressed", String(active));
        }
      };
      serviceChoice.input.addEventListener("change", refresh);
      options.addEventListener("change", refresh);
      refresh();
      return { picker, options, values };
    }
    function editor(template, section, fresh = false) {
      const form = managementForm();
      form.dataset.formKey = "invitation-template:" + (template?.id || "new");
      if (!fresh) form.dataset.headerEditor = "true";
      else form.dataset.startOpen = "true";
      const name = field(form, T("Name"), template?.name || "", null, "text", true, 120);
      name.closest("label").classList.add("span-2");
      const group = "invitation-template-choices-" + ++editorNumber;
      const original = version(template), tags = template?.language_tags || [];
      const channels = normalizedChannels(template?.channels || ["messages"]);
      const serviceChoice = multiChoice(form, group, "service", T("Invitation formats"), formats(channels), channels);
      const optionChoice = templateOptions(form, serviceChoice, fresh ? presets.messages.options : options(original));
      const languageChoice = multiChoice(form, group, "languages", T("Language tags"), [...languageLabels(tags)], tags);
      const choices = R.dom("div", { class: "template-choice-grid span-2" });
      choices.append(serviceChoice.field, languageChoice.field);
      const versions = [];
      const issues = R.dom("div", { class: "template-placeholder-issues span-2" });
      issues.setAttribute("role", "status");
      form.append(optionChoice.picker, choices, optionChoice.options, issues);
      const code = Object.keys(template?.versions || {})[0] || getStore().settings?.default_language || "en";
      {
        const box = R.dom("section", { class: "span-2 template-content" });
        const fields = R.dom("div", { class: "form-grid" }); box.append(fields); form.append(box);
        const subject = field(fields, T("interface.messages.message_subject"), original?.subject || "", null, "text", false, 300);
        subject.closest("label").classList.add("span-2");
        const body = field(fields, T("interface.messages.message_text"), original?.body || "", null, "textarea", false, 4000);
        body.closest("label").classList.add("span-2");
        const short = field(fields, T("Short Message"), original?.short_body || "", null, "text", false, 4000);
        short.closest("label").classList.add("span-2");
        const venue = field(fields, T("Venue context"), original?.context_venue_id || "", [["", T("No specific venue")], ...getStore().locations.filter(v => !v.archived_at).map(v => [v.id, v.name])]);
        const session = field(fields, T("Session context"), original?.context_session_id || "", [["", T("No specific session")], ...getStore().sessions.filter(s => s.is_active).map(s => [s.id, s.name])]);
        const pictureHost = R.dom("div", { class: "span-2" }); fields.append(pictureHost);
        const picture = album.editor(pictureHost, original?.message_image);
        window.RSVP_PLACEHOLDER_HELP.attach(subject, { R, T, kind: "invitation" });
        window.RSVP_PLACEHOLDER_HELP.attach(body, { R, T, kind: "invitation", requiredLink: true });
        window.RSVP_PLACEHOLDER_HELP.attach(short, { R, T, kind: "invitation", requiredLink: true });

        const update = () => {
          const enabled = optionChoice.values();
          for (const [key, input] of [["subject", subject], ["message", body], ["shortMessage", short]]) {
            const hidden = !enabled.includes(key);
            input.closest("label").hidden = hidden;
            if (hidden && input.placeholderHelp) {
              input.placeholderHelp.panel.classList.add("hidden");
              input.placeholderHelp.button.setAttribute("aria-expanded", "false");
            }
          }
          pictureHost.hidden = !enabled.includes("picture") || serviceChoice.values().every(channel => channel === "sms");
          if (pictureHost.hidden) picture.close?.();
        };
        serviceChoice.input.addEventListener("change", update);
        optionChoice.options.addEventListener("change", update); update();
        versions.push({ code, box, subject, body, short, venue, session, picture });
      }
      const textFields = () => versions.flatMap(v => [[v.subject, T("interface.messages.message_subject")], [v.body, T("interface.messages.message_text")], [v.short, T("Short Message")]]);
      const refreshIssues = () => {
        issues.replaceChildren();
        for (const [input, caption] of textFields()) for (const token of invalidPlaceholders(input.value)) {
          const warning = R.dom("section", { class: "notice warning template-placeholder-issue" });
          warning.append(R.dom("p", {}, T("Unsupported placeholder in {field}: {placeholder}.", { field: caption, placeholder: token })));
          const retired = /^\{invite-deadline(?::([+-]\d{1,3}))?\}$/.exec(token);
          if (retired) {
            const replacement = "{rsvp_deadline" + (retired[1] ? ":" + retired[1] : "") + "}";
            if (!invalidPlaceholders(replacement).length) {
              const replace = R.dom("button", { type: "button", class: "btn secondary" }, T("Replace {placeholder} with {replacement}", { placeholder: token, replacement }));
              replace.dataset.replacePlaceholder = token;
              replace.addEventListener("click", () => {
                if (!can("settings", "edit") || form.getAttribute("aria-busy") === "true") return;
                input.value = input.value.replaceAll(token, replacement);
                input.dispatchEvent(new Event("input", { bubbles: true }));
              });
              warning.append(replace, R.dom("p", { class: "micro" }, T("Replacement changes this draft only. Save to keep it.")));
            }
          }
          issues.append(warning);
        }
        issues.hidden = !issues.childElementCount;
      };
      form.addEventListener("input", refreshIssues);
      form.addEventListener("change", refreshIssues);
      refreshIssues();
      const saved = saveForm(form, T("Save"), async () => {
        const channels = serviceChoice.values(), enabled = optionChoice.values();
        if (!channels.length) throw Error(T("Choose at least one invitation format"));
        if (!enabled.length) throw Error(T("Choose at least one option"));
        const values = { ...template?.versions };
        for (const v of versions) {
          const subject = v.subject.value.trim(), body = v.body.value.trim(), short = v.short.value.trim(), image = await v.picture.read();
          for (const [text, caption] of [[subject, T("interface.messages.message_subject")], [body, T("interface.messages.message_text")], [short, T("Short Message")]]) {
            const unsupported = invalidPlaceholders(text);
            if (unsupported.length) throw Error(T("Unsupported placeholder in {field}: {placeholder}.", { field: caption, placeholder: unsupported[0] }));
            window.RSVP_INVITATION_TEXT.validate(text);
          }
          if (enabled.includes("shortMessage") && !short.includes("{invitation_link}"))
            throw Error(T("Include a valid invitation link in the short message"));
          if (body && !body.includes("{invitation_link}"))
            throw Error(T("interface.messages.invitation_template_link_required"));
          values[v.code] = { subject, body, short_body: short, options: enabled, message_image: image, context_venue_id: v.venue.value || null, context_session_id: v.session.value || null };
        }
        await managementRpc("admin_save_invitation_template", { p_id: template?.id || null, p_values: { name: name.value.trim(), channels, language_tags: languageChoice.values(), versions: values }, p_expected: template || null });
        if (fresh) newCard = null;
      });
      if (template) {
        const remove = R.dom("button", { type: "button", class: "btn secondary danger" }, T("Delete"));
        remove.addEventListener("click", async () => {
          if (remove.disabled || !can("settings", "edit") || form.getAttribute("aria-busy") === "true") return;
          remove.disabled = true;
          form.setAttribute("aria-busy", "true"); form.cleanSaveUpdate?.();
          let failed = false;
          try {
            if (!await window.RSVP_INLINE.confirm(T("Delete template?") + " " + template.name, { action: "Delete", trigger: remove })) return;
            if (!can("settings", "edit") || !remove.isConnected) return;
            await managementRpc("admin_delete_invitation_template", { p_id: template.id, p_expected: template });
            cards.delete(template.id); await reload();
          } catch (error) { failed = true; show(R.safeError(error), "error"); }
          finally {
            remove.disabled = false;
            form.removeAttribute("aria-busy"); form.cleanSaveUpdate?.();
            if (failed && remove.isConnected && !remove.disabled && remove.getClientRects().length) remove.focus({ preventScroll: true });
          }
        });
        const destructive = R.dom("span", { class: "editor-lifecycle-actions" }); destructive.append(remove); saved.saveActions.append(destructive);
      }
      saved.templateTestDraft = async () => {
        const v = versions[0], enabled = optionChoice.values(), channels = serviceChoice.values();
        return preview({
          subject: v.subject.value, body: v.body.value, short_body: v.short.value, options: enabled,
          message_image: enabled.includes("picture") && channels.some(c => c !== "sms") ? await v.picture.read() : null,
          context_venue_id: v.venue.value, context_session_id: v.session.value,
        }, channels);
      };
      section.append(saved);
      return saved;
    }
    function render() {
      const host = R.byId("invitationTemplatesList"); host.replaceChildren();
      album.render(R.byId("invitationAlbum"));
      if (!choiceHost) {
        choiceHost = host;
        host.ownerDocument.addEventListener("click", event => {
          for (const dropdown of choiceHost.querySelectorAll(".template-choice[open]")) {
            if (!dropdown.contains(event.target)) dropdown.open = false;
          }
        });
      }
      if (!can("settings")) return;
      if (can("settings", "edit")) {
        const add = disclosure(T("Add template"), "admin-management edit-only template-create"),
          summary = add.querySelector(":scope > summary"), body = R.dom("div", { class: "admin-management-body" });
        summary.dataset.addTemplate = "true";
        const appendEditor = () => {
          if (newCard || !add.open) return;
          const section = R.dom("section", { class: "invitation-template template-create-editor" });
          const form = editor(null, section, true); newCard = section; body.append(section); form.querySelector("input")?.focus();
          form.querySelector("[data-discard]")?.addEventListener("click", () => {
            const current = section.closest("details.template-create");
            section.remove(); newCard = null;
            if (current) { current.open = false; current.querySelector(":scope > summary")?.focus(); }
          });
        };
        add.append(body); host.append(add);
        if (newCard) { body.append(newCard); add.open = true; }
        add.addEventListener("toggle", appendEditor);
      }
      for (const template of templates()) {
        const cached = cards.get(template.id), oldForm = cached?.querySelector("form");
        if (can("settings", "edit") && oldForm?.localEditor?.box.classList.contains("local-editor-open") && window.RSVP_I18N.isDirty(oldForm)) { host.append(cached); continue; }
        const section = R.dom("details", { class: "invitation-template" });
        section.dataset.settingsCard = "invitation-template:" + template.id;
        section.open = cached?.open ?? false;
        const heading = R.dom("summary", { class: "settings-card-heading" });
        heading.setAttribute("aria-label", template.name);
        heading.append(R.dom("h3", {}, template.name));
        section.append(heading);
        const view = R.dom("div", { class: "view-only" });
        const channels = normalizedChannels(template.channels);
        view.append(R.dom("p", { class: "small" }, formats(channels).filter(([key]) => channels.includes(key)).map(([, label]) => label).join(" · ")));
        const tags = template.language_tags || [], labels = languageLabels(tags);
        view.append(R.dom("p", { class: "small template-language-tags" }, T("Language tags") + " · " + (tags.map(key => labels.get(key)).join(", ") || T("None selected"))));
        const v = version(template), enabled = options(v);
        if (enabled.includes("subject") && v?.subject) view.append(R.dom("strong", {}, v.subject));
        if (enabled.includes("message")) view.append(R.dom("pre", { class: "delivery-message" }, v?.body));
        if (enabled.includes("shortMessage")) view.append(R.dom("p", { class: "template-short-message" }, v?.short_body));
        if (enabled.includes("picture") && channels.some(c => c !== "sms")) window.RSVP_INVITATION_IMAGE.preview(view, v?.message_image, { R, T });
        section.append(view);
        const form = can("settings", "edit") ? editor(template, section) : null;
        const test = R.dom("span", { class: "invitation-template-test" }); heading.append(test);
        window.RSVP_DEVICE_DELIVERY.appendShare(test, { R, T, show, testOnly: true, triggerClass: "small-tool", authorize: () => can("settings"), getDraft: () => {
          if (form?.localEditor?.box.classList.contains("local-editor-open")) return form.templateTestDraft();
          return preview(v, channels);
        } });
        cards.set(template.id, section);
        host.append(section);
      }
    }
    return { draft, render };
  }
  window.RSVP_ADMIN_INVITATION_TEMPLATES = Object.freeze({ create });
})();
