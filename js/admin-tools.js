(function () {
  "use strict";
  let databaseChangeCompleted = false;
  const I = window.RSVP_I18N,
    T = (text, params) => I.t(text, params);
  let ctx,
    backup = null,
    restoreEligibility = null,
    restoreUsingImport = false,
    preview = null,
    replacementToken = null,
    restoreConfirmationPending = false,
    restorePreparationPending = false,
    restoreSelection = 0,
    lastLanguageOrder = 0,
    fileGeneration = 0,
    translationScopeValue = "settings",
    foodTranslationCategory = "all",
    foodTypeTranslationKey = "",
    translationLocaleSignature = "";
  const contentTranslationIds = {};
  const wordingDrafts = new Map();
  const translationDrafts = new Map();
  let contentTranslationGroup = "welcome",
    foodTranslationSection = "food",
    wordingLanguage = "",
    wordingCategory = "all",
    wordingPage = 0,
    wordingPageSize = 25,
    translationSearchTimer,
    backupEncryption;
  const $ = (id) => document.getElementById(id);
  function enabled() {
    const rows = ctx.getStore().languages;
    return rows.length
      ? rows
          .filter((l) => l.enabled)
          .sort(
            (a, b) =>
              (a.sort_order || 0) - (b.sort_order || 0) ||
              a.language_code.localeCompare(b.language_code),
          )
      : I.languages;
  }
  function options(select, rows, selected) {
    select.replaceChildren(
      ...rows.map(([value, label]) => ctx.R.dom("option", { value }, label)),
    );
    if (rows.some(([value]) => value === selected)) select.value = selected;
  }
  async function rpc(name, args) {
    const { data, error } = await ctx.R.adminRpc(name, args);
    if (error) throw error;
    return data;
  }
  const restoreActions = {
    replace: {
      preview: "admin_preview_event_replacement", prepare: "admin_prepare_event_replacement", apply: "admin_replace_event_data",
      label: "Restore this installation", confirmation: "REPLACE ",
      description: "Restore event data and keep current administrator access.",
    },
    wipe: {
      preview: "admin_preview_wipe", prepare: "admin_prepare_wipe", apply: "admin_wipe_restore",
      label: "Import event and suspend other administrators", confirmation: "WIPE ",
      description: "Keep your access and this installation’s website address. Other administrators are suspended and their application sessions are revoked.",
    },
    restart: {
      preview: "admin_preview_planning_restart", prepare: "admin_prepare_planning_restart", apply: "admin_restart_planning",
      label: "Restart planning", confirmation: "RESTART ",
      description: "Keep current administrator access and this installation’s issued-code reservations.",
    },
  };
  const restoreTableLabels = {
    "public.guests": "interface.messages.guests",
    "public.households": "interface.messages.households",
    "public.event_settings": "interface.messages.event_settings",
    "public.rsvp_submissions": "interface.messages.database_wipe_rsvp_count",
    "public.rsvp_response_audit": "interface.messages.restore_table_rsvp_response_audit",
    "public.backup_restore_audit": "interface.messages.restore_table_backup_restore_audit",
    "public.rsvp_household_audit": "interface.messages.restore_table_rsvp_household_audit",
    "public.admin_membership_audit": "interface.messages.restore_table_admin_membership_audit",
    "public.guest_session_responses": "interface.messages.restore_table_guest_session_responses",
    "public.invitation_send_queue": "interface.messages.restore_table_invitation_send_queue",
    "public.invitation_access_audit": "interface.messages.restore_table_invitation_access_audit",
  };
  const restoreFileMode = () => backup?.payload?.selection?.mode;
  const canRestoreBackup = () => ctx.isEditing() && window.RSVP_ADMIN_ACCESS.can("restoreBackup");
  function restorePlan() {
    const check = restoreEligibility;
    if (!backup || !canRestoreBackup() || !check || check.actor !== ctx.getActor()) return {};
    if (check.pending) return { status: "Checking restore options…" };
    if (!check.result) return { status: "Could not check restore options. Try again.", retry: true };
    const { destination_empty, destination_unpublished, same_installation } = check.result;
    if (!destination_unpublished)
      return { status: "Unpublish the event before restoring a backup.", retry: true };
    const full = window.RSVP_ADMIN_ACCESS.can("full"), fullFile = restoreFileMode() === "backup";
    if (!destination_empty && !full)
      return { status: "This backup would replace existing data. A Full administrator is required." };
    const recommended = destination_empty ? "clean" : !fullFile ? "restart" : same_installation ? "replace" : "wipe";
    const alternate = full && fullFile && recommended !== "wipe";
    return {
      recommended, alternate,
      operation: alternate && restoreUsingImport ? "wipe" : recommended,
      status: check.revised ? "Restore options changed. Review them before continuing." : "",
    };
  }
  const restoreOperation = () => restorePlan().operation;
  function restoreTitle(operation) {
    if (operation !== "clean") return restoreActions[operation]?.label || "";
    return restoreFileMode() === "template" ? "Restore planning to empty installation" : "Restore to empty installation";
  }
  function renderRestoreRoute(busy, restoring) {
    const { operation, recommended, alternate, status, retry } = restorePlan();
    const destination = $("backupRestoreDestination"), alternatives = $("backupRestoreAlternatives");
    if (destination.dataset.restoreOperation !== (operation || "")) {
      destination.dataset.restoreOperation = operation || "";
      clearRestorePreview();
      updateRestoreChoices();
    }
    const showText = (id, source) => {
      const node = $(id), text = source ? T(source) : "";
      if (node.textContent !== text) node.textContent = text;
      node.hidden = !text;
    };
    destination.hidden = !operation;
    showText("backupRestoreRouteHeading", restoreTitle(operation));
    showText("backupRestoreRouteDescription", restoreActions[operation]?.description);
    showText("replacementHelp", operation === "wipe"
      ? "Unmatched historical activity is recorded under your account, with original attribution retained in the restore audit."
      : "");
    alternatives.hidden = !alternate;
    if (!alternate) {
      alternatives.open = false;
      restoreUsingImport = false;
    }
    showText("backupUseAlternative", alternate && restoreTitle(operation === "wipe" ? recommended : "wipe"));
    $("backupUseAlternative").disabled = restoring;
    $("backupRestoreOptions").hidden = !status;
    showText("backupRestoreOptionsStatus", status);
    $("backupRetryRestoreOptions").hidden = !retry;
    $("backupRetryRestoreOptions").disabled = busy;
    return operation;
  }
  function restoreStep(operation) {
    if (!preview?.can_restore) return "validate";
    if (restoreActions[operation] && !replacementToken) return "safety";
    return "restore";
  }
  function mode() {
    const restoreForm = $("restoreBackupForm"),
      restoring = restoreForm.getAttribute("aria-busy") === "true",
      busy = restoring || restorePreparationPending || restoreConfirmationPending,
      operation = renderRestoreRoute(busy, restoring), action = restoreActions[operation];
    $("backupTemplateSections").disabled = restoring;
    $("backupFile").disabled = restoring;

    for (const form of document.querySelectorAll("#languageRows form"))
      for (const control of form.elements)
        control.disabled =
          control.dataset.readOnlyAction === "true"
            ? false
            : !ctx.isEditing() ||
              form.getAttribute("aria-busy") === "true" ||
              control.dataset.orderBoundary === "true";
    for (const control of $("foodTranslationGrid").querySelectorAll(
      "form input,form textarea,form button,.wording-summary button",
    ))
      control.disabled = !ctx.isEditing() ||
        (!!control.closest(".wording-row") && !canEditWording());
    for (const row of $("foodTranslationGrid").querySelectorAll(
      ".wording-row",
    )) {
      const model = wordingDrafts.get(
        wordingLanguage + "\u0000" + row.dataset.wordingSource,
      );
      row
        .querySelector("form")
        .classList.toggle("hidden", !canEditWording() || !model?.open);
    }
    for (const form of $("foodTranslationGrid").querySelectorAll("form"))
      form.updateSaveState?.();
    for (const form of document.querySelectorAll(
      "#languageRows form,#languagePreferences",
    ))
      form.cleanSaveUpdate?.();
    taskMode();
    for (const form of document.querySelectorAll(".other-category-name-form"))
      form.cleanSaveUpdate?.();
    const button = $("restoreBackupAction"), step = restoreStep(operation);
    restoreForm.classList.toggle("hidden", !operation);
    button.disabled = busy || !operation;
    button.textContent = T(step === "validate" ? "Validate backup" : step === "safety"
      ? "Download safety backup" : action?.label || "Restore backup");
    button.classList.toggle("secondary", step === "restore");
  }
  function foodTypeTranslationKeys() {
    return [
      ...ctx.R.foodTypes.map((type) => ["ui:" + I.unitSource(type), T(type)]),
      ...ctx
        .getStore()
        .foodTypes.filter((type) => !ctx.R.foodTypes.includes(type.name))
        .map((type) => ["ui:Food type: " + type.name, type.name]),
    ];
  }
  function renderFoodTranslations(search) {
    const R = ctx.R,
      host = $("foodTranslationGrid");
    host.replaceChildren();
    const tabs = $("foodTranslationCategoryTabs");
    const groups = ctx.foodMenuCategories()
      .map(({ name }) => ({
        value: "category:" + name,
        label: name || T("interface.messages.uncategorized"),
        items: ctx.foodMenuItems(name),
      }))
      .filter(({ items }) => items.length > 0);
    const selected = groups.find((group) => group.value === foodTranslationCategory);
    if (!selected) foodTranslationCategory = "all";
    const total = groups.reduce((sum, group) => sum + group.items.length, 0);
    const entries = groups.map(({ value, label, items }) => [value, label, items.length]);
    if (total) entries.unshift(["all", T("interface.messages.all_categories"), total]);
    tabs.classList.toggle("hidden", !total);
    tabs.setAttribute("aria-label", T("food.messages.food_categories"));
    renderTabs(tabs, entries, foodTranslationCategory, (value) => {
      foodTranslationCategory = value;
      renderTranslationKeys();
    });
    const items = (selected ? selected.items : groups.flatMap((group) => group.items))
      .filter((item) => matchesTranslation(search, item, "food:" + item.id + ":"));
    if (!items.length) {
      host.append(
        R.dom(
          "p",
          { class: "muted" },
          T("food.messages.no_matching_food_items"),
        ),
      );
      return;
    }
    for (const item of items) {
      const body = translationCard(host, "food:" + item.id, item.name_en);
      renderFoodItemTranslations(body, item);
    }
  }
  function translationCard(host, key, title, defaultOpen = false) {
    return window.RSVP_ADMIN_TRANSLATION_CARDS.create(host, {
      R: ctx.R,
      T,
      key,
      title,
      defaultOpen,
    });
  }
  function matchesTranslation(search, record, prefix) {
    return window.RSVP_ADMIN_TRANSLATION_CARDS.matches(
      search,
      record,
      prefix,
      ctx.getStore().content,
    );
  }

  function renderFoodItemTranslations(host, item, onSaved, readOnly = false) {
    const R = ctx.R;
    const columns = [
      ["Name", "food:" + item.id + ":name"],
      ["Guest note", "food:" + item.id + ":description", "textarea"],
    ];
    if (!readOnly)
      host.append(
        R.dom(
          "p",
          { class: "micro" },
          T("interface.messages.food_translation_help"),
        ),
      );
    renderTranslationRows(
      host,
      columns,
      (key, language) => sourceTranslation(key)[language] || "",
      async (changes, markSaved) => {
        await rpc("admin_save_food_translations", {
          p_food_item_id: item.id,
          p_changes: changes,
        });
        changes.forEach(markSaved);
      },
      false,
      onSaved,
      readOnly,
    );
  }
  async function openFoodTranslationPopup({ popupKey, name, trigger, renderFields, captureDraft }) {
    const existing = window.RSVP_POPUPS.get(popupKey);
    if (existing) { existing.querySelector("input,button")?.focus(); return; }
    const readOnly =
      !ctx.isEditing() || !window.RSVP_ADMIN_ACCESS.can("languages", "edit");
    trigger.disabled = true;
    try {
      await I.loadCatalogs(enabled().map((language) => language.language_code));
    } finally {
      trigger.disabled = false;
    }
    if (!trigger.isConnected || window.RSVP_POPUPS.get(popupKey)) return;

    const restoreDraft = captureDraft();
    const R = ctx.R;
    const dialog = window.RSVP_POPUPS.create(popupKey, {
      class: "food-recipe-dialog food-language-dialog",
    }, trigger);
    dialog.dataset.permissionEdit = String(!readOnly);
    const title = T("interface.messages.language") + " · " + name;
    dialog.setAttribute("aria-label", title);
    dialog.append(R.dom("h2", {}, title));
    const host = R.dom("div");
    dialog.append(host);
    const close = () => dialog.close();
    renderFields(host, close, readOnly);
    const form = host.querySelector("form");
    const cancel = Array.from(form.querySelectorAll("button")).find(
      (button) => button.textContent === T(readOnly ? "Close" : "Cancel"),
    );
    cancel.addEventListener("click", close);
    dialog.addEventListener("close", restoreDraft, { once: true });
    $("adminApp").append(dialog);
    dialog.openInline();
    host.querySelector("input")?.focus();
  }

  function openFoodTranslations(item, trigger) {
    return openFoodTranslationPopup({
      popupKey: "food-language:" + item.id,
      name: item.name_en || "",
      trigger,
      renderFields: (host, close, readOnly) =>
        renderFoodItemTranslations(host, item, close, readOnly),
      captureDraft() {
        const editor = trigger
          .closest(".food-compact-item")
          .querySelector(".food-edit-form");
        const editorOpen = editor && !editor.classList.contains("hidden");
        const drafts = Array.from(
          editor?.querySelectorAll("input,select,textarea") || [],
        )
          .map((control, index) => ({
            index,
            value:
              control.type === "checkbox" ? String(control.checked) : control.value,
            original: control.dataset.foodOriginal,
          }))
          .filter((draft) => draft.value !== draft.original);

        return () => {
          const button = Array.from(
            document.querySelectorAll("[data-food-language]"),
          ).find((button) => button.dataset.foodLanguage === item.id);
          if (button && editor && !editor.isConnected) {
            const updatedEditor = button
              .closest(".food-compact-item")
              .querySelector(".food-edit-form");
            const controls = updatedEditor.querySelectorAll("input,select,textarea");
            for (const draft of drafts) {
              const control = controls[draft.index];
              if (control.type === "checkbox")
                control.checked = draft.value === "true";
              else control.value = draft.value;
            }
            if (editorOpen) updatedEditor.classList.remove("hidden");
            updatedEditor.cleanSaveUpdate?.();
          }
          requestAnimationFrame(() => {
            if ((button || trigger)?.isConnected) (button || trigger).focus();
          });
        };
      },
    });
  }

  function openFoodCategoryTranslations(category, trigger) {
    return openFoodTranslationPopup({
      popupKey: "food-category-language:" + category.id,
      name: category.name,
      trigger,
      renderFields(host, close, readOnly) {
        renderTranslationRows(
          host,
          [["Name", "food-category:" + category.id + ":name"]],
          (_key, lang) => (lang === "en" ? category.name : ""),
          saveTranslationRows,
          false,
          close,
          readOnly,
        );
        window.RSVP_INLINE.languages(host);
      },
      captureDraft() {
        const editor = trigger.closest(".food-category-name-form");
        const draft = editor.querySelector("input").value;
        const wasOpen = !editor.classList.contains("hidden");

        return () => {
          const section = Array.from(
            document.querySelectorAll("[data-food-category-id]"),
          ).find((node) => node.dataset.foodCategoryId === category.id);
          const current = section?.querySelector(".food-category-name-form");
          if (current) {
            if (draft !== category.name)
              current.querySelector("input").value = draft;
            current.classList.toggle("hidden", !wasOpen);
            if (wasOpen) section.open = true;
            current.cleanSaveUpdate?.();
            current.querySelector(".food-language-action")?.focus();
          }
        };
      },
    });
  }
  function renderFoodTypeTranslations(search) {
    const R = ctx.R,
      host = $("foodTranslationGrid");
    host.replaceChildren();
    const rows = foodTypeTranslationKeys().filter(
      ([key, label]) =>
        label.toLowerCase().includes(search) ||
        ctx
          .getStore()
          .content.some(
            (row) =>
              row.content_key === key &&
              row.content_value.toLowerCase().includes(search),
          ),
    );
    if (!rows.length) {
      host.append(
        R.dom(
          "p",
          { class: "muted" },
          T("food.messages.no_matching_food_types"),
        ),
      );
      return;
    }
    for (const [key, title] of rows) {
      const body = translationCard(host, key, title);
      if (foodTypeTranslationKey === key) body.parentElement.open = true;
      renderTranslationRows(
        body,
        [["Unit", key]],
        (key, language) =>
          key.startsWith("ui:Food type: ")
            ? key.slice("ui:Food type: ".length)
            : I.t(key.slice(3), {}, language),
        saveTranslationRows,
      );
    }
  }

  function renderContentTranslations(category, search) {
    const R = ctx.R,
      s = ctx.getStore(),
      host = $("foodTranslationGrid");
    const groups = {
      "food-category": {
        label: "Food categories",
        records: ctx.foodMenuCategories().filter((record) => record.registered),
        fields: [["Name", "name", "name"]],
      },
      venue: {
        label: "Venue",
        records: ctx.ordered(s.locations, "name"),
        fields: [
          ["Name", "name", "name"],
          ["Guest venue notes", "notes", "notes", "textarea"],
        ],
      },
      session: {
        label: "Session",
        records: ctx.ordered(s.sessions, "name"),
        fields: [
          ["Name", "name", "name"],
          ["Description", "description", "description", "textarea"],
        ],
      },
    };
    const group = groups[category];
    const expandedByDefault = new Set(
      ["venue", "session"].includes(category)
        ? group.records.slice(0, 3).map((record) => record.id)
        : [],
    );
    const records = group.records.filter((record) =>
      matchesTranslation(search, record, category + ":" + record.id + ":"),
    );
    host.replaceChildren();
    if (!records.length) {
      host.append(
        R.dom(
          "p",
          { class: "muted" },
          T("interface.messages.no_matching_entries"),
        ),
      );
      return;
    }
    for (const record of records) {
      const body = translationCard(
        host,
        category + ":" + record.id,
        record.name,
        expandedByDefault.has(record.id),
      );
      const columns = group.fields.map(([label, field, source, kind]) => [
        label,
        category + ":" + record.id + ":" + field,
        kind,
      ]);
      renderTranslationRows(
        body,
        columns,
        (key, language) => {
          const field = group.fields.find((field) =>
            key.endsWith(":" + field[1]),
          );
          return language === "en" ? record[field[2]] || "" : "";
        },
        saveTranslationRows,
      );
      if (contentTranslationIds[category] === record.id)
        body.parentElement.open = true;
    }
  }

  async function saveTranslationRows(changes, markSaved) {
    await rpc("admin_save_translations", { p_changes: changes });
    changes.forEach(markSaved);
  }
  function renderTranslationRows(
    host,
    columns,
    fallback,
    saveChanges,
    multiline = false,
    onSaved,
    readOnly = false,
  ) {
    const R = ctx.R,
      s = ctx.getStore();
    const form = R.dom("form", { class: "food-translation-grid" });
    form.dataset.formKey = "translations:" + columns[0][1];
    if (host.closest("[data-translation-record]"))
      form.dataset.translationCard = "true";
    const cells = [];
    form.style.setProperty(
      "--translation-languages",
      Math.min(3, enabled().length),
    );
    for (const language of enabled()) {
      const row = R.dom("div", {
        class:
          "food-translation-row" +
          (columns.length === 1 ? " food-type-translation-row" : ""),
      });
      row.dataset.languageCode = language.language_code;
      row.style.setProperty("--translation-columns", columns.length);
      row.append(R.dom("strong", {}, language.display_name));
      for (const [label, key, kind, choices] of columns) {
        const wrap = R.dom("label");
        wrap.append(R.dom("span", {}, T(label)));
        const value =
          s.content.find(
            (c) =>
              c.content_key === key &&
              c.language_code === language.language_code,
          )?.content_value ?? fallback(key, language.language_code);
        if (readOnly) {
          const text = R.dom(
            "span",
            { class: "translation-reading" },
            value || "—",
          );
          text.setAttribute(
            "aria-label",
            T(label) + " · " + language.display_name,
          );
          wrap.append(text);
          row.append(wrap);
          continue;
        }
        const input = R.dom(kind || (multiline ? "textarea" : "input"), {
          type: "text",
        });
        if (choices) for (const [code, name] of choices) input.append(R.dom("option", { value: code }, T(name)));
        input.value = value;
        input.maxLength = 12000;
        if (multiline || kind === "textarea") input.rows = 2;
        input.setAttribute(
          "aria-label",
          T(label) + " · " + language.display_name,
        );
        input.disabled = !ctx.isEditing();
        cells.push({
          key,
          language: language.language_code,
          input,
          original: value,
        });
        const reading = R.dom(
          "span",
          { class: "translation-reading view-only" },
          value || "—",
        );
        input.classList.add("translation-field");
        wrap.append(input, reading);
        row.append(wrap);
        if (/^(welcome$|food-explanation$|venue:.*:welcome$|session:.*:description$)/.test(key)) {
          const scope = key === "welcome" ? "event" : key.startsWith("venue:") ? "venue" : "invitation";
          window.RSVP_PLACEHOLDER_HELP.attach(input, { R, T, kind: "invitation", tokens: window.RSVP_PLACEHOLDERS.tokens(scope) });
        }
      }
      form.append(row);
    }
    if (readOnly) {
      const footer = R.dom("div", { class: "form-actions" }),
        close = R.dom(
          "button",
          { class: "btn secondary", type: "button" },
          T("Close"),
        );
      footer.append(close);
      form.append(footer);
      host.append(form);
      return;
    }
    const save = R.dom(
      "button",
      { class: "btn edit-only", type: "submit" },
      T(
        form.dataset.translationCard
          ? "Save"
          : "Save",
      ),
    );
    save.disabled = !ctx.isEditing();
    const cancel = R.dom(
      "button",
      { type: "button", class: "btn secondary edit-only" },
      T("Cancel"),
    );
    cancel.addEventListener("click", () => {
      translationDrafts.delete(form.dataset.formKey);
      cells.forEach((cell) => (cell.input.value = cell.original));
      I.markClean(form);
      ctx.formFeedback(form);
      form.updateSaveState?.();
    });
    ctx.formActions(form, save, cancel);
    const errorMessage = R.dom("p", { class: "form-feedback micro hidden" });
    errorMessage.setAttribute("role", "alert");
    form.append(errorMessage);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!ctx.isEditing() || save.disabled) return;
      const changes = cells
        .filter((c) => c.input.value !== c.original)
        .map((c) => ({
          key: c.key,
          language: c.language,
          value: c.input.value,
        }));
      if (!changes.length) {
        onSaved?.();
        return;
      }
      form.setAttribute("aria-busy", "true");
      ctx.formFeedback(form, "saving");
      for (const control of form.querySelectorAll("input,textarea,select,button"))
        control.disabled = true;
      try {
        await saveChanges(changes, (change) => {
          const cell = cells.find(
            (c) => c.key === change.key && c.language === change.language,
          );
          cell.original = change.value;
        });
        translationDrafts.delete(form.dataset.formKey);
        ctx.formFeedback(form, "saved");
        window.RSVP_LOCAL_EDITORS?.saved(form);
        await ctx.reload();
        ctx.show(T("interface.messages.translation_saved"), "success");
        onSaved?.();
      } catch (error) {
        ctx.formFeedback(form, "error", R.safeError(error));
        ctx.show(R.safeError(error), "error");
      } finally {
        form.removeAttribute("aria-busy");
        for (const control of form.querySelectorAll("input,textarea,select,button"))
          control.disabled = !ctx.isEditing();
        form.updateSaveState?.();
      }
    });
    const draftKey = (cell) => cell.key + "\u0000" + cell.language;
    for (const cell of cells) {
      const draft = translationDrafts
        .get(form.dataset.formKey)
        ?.get(draftKey(cell));
      if (draft !== undefined) cell.input.value = draft;
    }
    const rememberDraft = () => {
      const drafts = new Map(
        cells
          .filter((cell) => cell.input.value !== cell.original)
          .map((cell) => [draftKey(cell), cell.input.value]),
      );
      if (drafts.size) translationDrafts.set(form.dataset.formKey, drafts);
      else translationDrafts.delete(form.dataset.formKey);
    };
    form.addEventListener("input", rememberDraft);
    form.hasTranslationChanges = () =>
      cells.some((cell) => cell.input.value !== cell.original);
    const updateSave = () => {
      save.disabled =
        !ctx.isEditing() ||
        form.getAttribute("aria-busy") === "true" ||
        !cells.some((cell) => cell.input.value !== cell.original);
    };
    form.addEventListener("input", updateSave);
    form.addEventListener("change", updateSave);
    form.updateSaveState = updateSave;
    updateSave();
    host.append(form);
    ctx.cleanSave(form);
    for (const cell of cells) cell.input.dataset.cleanOriginal = cell.original;
    form.cleanSaveUpdate?.();
  }
  async function allowTranslationNavigation() {
    const forms = [...$("foodTranslationGrid").querySelectorAll("form")];
    if (forms.some((form) => form.getAttribute("aria-busy") === "true"))
      return false;
    if (!forms.some((form) => form.hasTranslationChanges?.())) return true;
    if (!await window.RSVP_INLINE.confirm(T("Discard unsaved translation changes?"), { action: "Discard and continue", onSave: () => window.RSVP_INLINE.saveForms(forms) })) return false;
    translationDrafts.clear();
    return true;
  }
  function renderTabs(host, entries, selected, select) {
    const restoreFocus = host.contains(document.activeElement);
    host.replaceChildren();
    for (const [value, label, count] of entries) {
      const button = ctx.R.dom("button", { type: "button" }, label);
      if (count !== undefined) {
        const id = host.id + "-count-" + host.childElementCount;
        button.append(ctx.R.dom("span", { id, class: "wording-category-count" }, count));
        button.setAttribute("aria-label", label);
        button.setAttribute("aria-describedby", id);
      }
      button.setAttribute("role", "tab");
      button.dataset.translationTab = value;
      button.classList.toggle("active", value === selected);
      button.setAttribute("aria-selected", String(value === selected));
      button.tabIndex = value === selected ? 0 : -1;
      button.addEventListener("click", async () => {
        if (await allowTranslationNavigation()) select(value);
      });
      host.append(button);
    }
    if (restoreFocus) host.querySelector('[aria-selected="true"]')?.focus();
  }
  function renderWelcomeTranslations() {
    const host = $("foodTranslationGrid");
    host.replaceChildren();
    host.append(
      ctx.R.dom(
        "p",
        { class: "micro" },
        T("interface.messages.appears_at_the_top_of_the_guest_invitation"),
      ),
    );
    renderTranslationRows(
      translationCard(host, "welcome", T("interface.messages.welcome_message_title"), true),
      [["Translation", "welcome"]],
      () => "",
      saveTranslationRows,
      true,
    );
  }
  function canEditWording() {
    return ctx.isEditing() && window.RSVP_ADMIN_ACCESS.can("languages", "edit");
  }
  function wordingModel(source, language, value) {
    const id = language + "\u0000" + source;
    let model = wordingDrafts.get(id);
    if (
      !model ||
      (!model.open && !model.saving && model.value === model.original)
    ) {
      model = {
        id,
        source,
        language,
        value,
        original: value,
        open: false,
        saving: false,
      };
      wordingDrafts.set(id, model);
    }
    return model;
  }
  // Classify stable English keys, never translated wording. Unmatched/new keys stay visible in General.
  const wordingSections = [
    ["general", "General"],
    ["households", "Households & guests"],
    ["invites", "Invites & RSVP"],
    ["food", "Food & units"],
    ["venues", "Venues & sessions"],
    ["other", "Other"],
    ["languages", "Languages"],
    ["backups", "Backups"],
    ["access", "Administrators & access"],
  ];
  function wordingSection(key) {
    if (key.startsWith("food.") || key.startsWith("types.")) return "food";
    const name = key.split(".").slice(2).join("_");
    if (
      /backup|restor|checksum|empty_destination|import_limit|destination.*(empty|populated)/.test(
        name,
      )
    )
      return "backups";
    if (
      /administrator|admin_invitation|password|sign_in|sign_out|signed_in|login|logout|authentication|auth_|session_logging|session_expir|account|credentials/.test(
        name,
      )
    )
      return "access";
    if (
      /food|recipe|unit|batch|piece|tray|packet|gram|quantity|guest_note|admin_note|user_comment|admin_comment|chilled/.test(
        name,
      )
    )
      return "food";
    if (
      /rsvp|invit|delivery|deliveries|reminder|sent|recipient|message_(body|subject)|compose|whatsapp|sms/.test(
        name,
      )
    )
      return "invites";
    if (
      /venue|session|timezone|schedule|local_time|map_link|country_code|starts_at|ends_at/.test(
        name,
      )
    )
      return "venues";
    if (
      /household|guest|contact|parent|child|courtesy|first_name|last_name|family|relation|dietary|postal|phone/.test(
        name,
      )
    )
      return "households";
    if (
      /language|translation|translate|wording|fallback|catalog|english|faroese|german|csv|locale/.test(
        name,
      )
    )
      return "languages";
    if (
      /task|assigned|in_progress|things_to|stuff_to|^(other|item|items|save_item|new_item|add_item|edit_item|item_saved|comment|status|open|done)$/.test(
        name,
      )
    )
      return "other";
    return "general";
  }
  // Keep the existing per-venue translation keys. They are event content, so
  // saving them must never create a shared interface override or a CSV key.
  function invitationWording(language) {
    const store = ctx.getStore();
    const headings = new Map();
    const intro = "interface.messages.invitation_custom_we_look_forward_to_celebrating_our_day_with_you";
    const source = Object.keys(I.catalog).find((key) => I.catalog[key].key === intro);
    if (source) headings.set(source, { title: T("interface.messages.event_welcome") });
    for (const venue of ctx.ordered(store.locations, "name")) {
      const key = "venue:" + venue.id + ":welcome";
      const value = (code) => store.content.find((row) =>
        row.content_key === key && row.language_code === code,
      )?.content_value ?? (code === "en" ? venue.welcome_en || "" : "");
      headings.set(key, {
        title: T("interface.messages.venue_welcome") + " · " + venue.name,
        venue: true,
        english: value("en"),
        translation: value(language),
      });
    }
    return headings;
  }
  function renderInterfaceTranslations(search) {
    const R = ctx.R,
      host = $("foodTranslationGrid");
    host.replaceChildren();
    const languages = enabled();
    if (
      !languages.some((language) => language.language_code === wordingLanguage)
    )
      wordingLanguage =
        languages.find((language) => language.language_code === I.language)
          ?.language_code ||
        languages[0]?.language_code ||
        "en";
    renderTabs(
      $("interfaceLanguageTabs"),
      languages.map((language) => [
        language.language_code,
        language.display_name,
      ]),
      wordingLanguage,
      (value) => {
        wordingLanguage = value;
        wordingPage = 0;
        renderTranslationKeys();
      },
    );
    const introductions = invitationWording(wordingLanguage);
    const allSources = [...new Set([...introductions.keys(), ...Object.keys(I.catalog)])];
    const sectionOf = (source) => introductions.get(source)?.venue
      ? "venues" : wordingSection(I.catalog[source].key);
    const sections = allSources.reduce((counts, source) => {
      const section = sectionOf(source);
      counts[section] = (counts[section] || 0) + 1;
      return counts;
    }, {});
    renderTabs(
      $("wordingCategoryTabs"),
      [
        ["all", T("All wording"), allSources.length],
        ...wordingSections.map(([id, label]) => [id, T(label), sections[id] || 0]),
      ],
      wordingCategory,
      (value) => {
        wordingCategory = value;
        wordingPage = 0;
        renderTranslationKeys();
      },
    );
    const sources = allSources
      .filter(
        (source) =>
          wordingCategory === "all" ||
          sectionOf(source) === wordingCategory,
      )
      .filter(
        (source) =>
          !search ||
          [
            source,
            introductions.get(source)?.title,
            I.catalog[source]?.key,
            introductions.get(source)?.english ?? I.nativeWording(source, "en"),
            introductions.get(source)?.translation ?? I.nativeWording(source, wordingLanguage),
          ]
            .join(" ")
            .toLowerCase()
            .includes(search),
      )
      .sort(
        (a, b) =>
          Number(introductions.has(b)) - Number(introductions.has(a)) ||
          Number(b.toLowerCase() === search) - Number(a.toLowerCase() === search) ||
          (introductions.get(a)?.title || a).localeCompare(introductions.get(b)?.title || b),
      );
    const pages = Math.max(1, Math.ceil(sources.length / wordingPageSize));
    wordingPage = Math.min(wordingPage, pages - 1);
    const controls = R.dom("div", { class: "wording-pagination" }),
      label = R.dom("label", {}, T("interface.messages.rows_per_page"));
    const size = R.dom("select");
    size.setAttribute("aria-label", T("interface.messages.rows_per_page"));
    options(
      size,
      [10, 25, 50, 100].map((value) => [String(value), String(value)]),
      String(wordingPageSize),
    );
    size.addEventListener("change", () => {
      wordingPageSize = Number(size.value);
      wordingPage = 0;
      renderTranslationKeys();
    });
    label.append(size);
    controls.append(label);
    const previous = R.dom(
      "button",
      { type: "button", class: "small-tool" },
      T("interface.messages.previous"),
    );
    previous.disabled = wordingPage === 0;
    previous.addEventListener("click", () => {
      wordingPage--;
      renderTranslationKeys();
    });
    const next = R.dom(
      "button",
      { type: "button", class: "small-tool" },
      T("interface.messages.next"),
    );
    next.disabled = wordingPage === pages - 1;
    next.addEventListener("click", () => {
      wordingPage++;
      renderTranslationKeys();
    });
    controls.append(
      previous,
      R.dom(
        "span",
        { class: "micro" },
        T("interface.messages.page_page_of_pages", {
          page: wordingPage + 1,
          pages,
        }),
      ),
      next,
    );
    host.append(controls);
    const heading = R.dom("div", { class: "wording-summary wording-heading" });
    heading.append(
      R.dom("strong", {}, T("English source")),
      R.dom(
        "strong",
        {},
        languages.find((language) => language.language_code === wordingLanguage)
          ?.display_name || wordingLanguage,
      ),
    );
    host.append(heading);
    const list = R.dom("div", { class: "wording-list" });
    host.append(list);
    for (const source of sources.slice(
      wordingPage * wordingPageSize,
      (wordingPage + 1) * wordingPageSize,
    )) {
      const intro = introductions.get(source),
        english = intro?.english ?? I.nativeWording(source, "en"),
        model = wordingModel(source, wordingLanguage,
          intro?.translation ?? I.nativeWording(source, wordingLanguage)),
        row = R.dom("div", { class: "wording-row" });
      row.dataset.wordingKey = intro?.venue ? source : I.catalog[source].key;
      row.dataset.wordingSource = source;
      if (intro) row.append(R.dom("strong", { class: "small" }, intro.title));
      const summary = R.dom("div", { class: "wording-summary" });
      summary.append(
        R.dom("span", {}, english || (intro?.venue ? "—" : source)),
        R.dom(
          "span",
          { class: model.original ? "" : "muted" },
          model.original || (intro?.venue ? "—" : I.t(source, {}, wordingLanguage)),
        ),
      );
      const pencil = ctx.iconAction(
        "edit",
        T("interface.messages.edit_translation"),
        () => {
          model.open = !model.open;
          editor.classList.toggle("hidden", !model.open);
          pencil.setAttribute("aria-expanded", String(model.open));
          if (model.open) input.focus();
        },
        false,
        "edit-only",
      );
      pencil.disabled = !canEditWording();
      pencil.setAttribute("aria-expanded", String(model.open));
      summary.append(pencil);
      row.append(summary);
      const editor = R.dom("form", {
        class:
          "wording-edit-form" +
          (model.open && canEditWording() ? "" : " hidden"),
      });
      const field = R.dom("label", {}, T("interface.messages.translation"));
      const input = R.dom("textarea", { rows: 3, maxlength: 12000 });
      input.value = model.value;
      input.placeholder = intro?.venue ? english : I.t(source, {}, wordingLanguage);
      input.setAttribute(
        "aria-label",
        T("interface.messages.translation") + " · " + (intro?.title || source),
      );
      input.disabled = !canEditWording();
      input.addEventListener("input", () => {
        model.value = input.value;
        editor.updateSaveState?.();
      });
      field.append(input);
      editor.append(field);
      const tokens = [
        ...new Set(
          (I.nativeWording(source, "en") || source).match(
            /\{[A-Za-z][A-Za-z0-9_]*\}/g,
          ) || [],
        ),
      ];
      if (intro?.venue)
        window.RSVP_PLACEHOLDER_HELP.attach(input, {
          R, T, kind: "invitation", tokens: window.RSVP_PLACEHOLDERS.tokens("venue"),
        });
      else if (tokens.length)
        window.RSVP_PLACEHOLDER_HELP.attach(input, {
          R,
          T,
          kind: "phrase",
          tokens,
        });
      const status = R.dom("p", { class: "small hidden" });
      status.setAttribute("role", "status");
      const save = R.dom(
        "button",
        { type: "submit", class: "btn" },
        T("interface.messages.save"),
      );
      editor.updateSaveState = () => {
        save.disabled =
          !canEditWording() || model.saving || model.value === model.original;
      };
      editor.updateSaveState();
      const cancel = R.dom(
        "button",
        { type: "button", class: "btn secondary" },
        T("interface.messages.cancel"),
      );
      cancel.addEventListener("click", () => {
        wordingDrafts.delete(model.id);
        renderTranslationKeys();
      });
      ctx.formActions(editor, save, cancel);
      status.classList.add("form-feedback");
      editor.querySelector(".form-actions").append(status);
      row.append(editor);
      list.append(row);
      editor.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!canEditWording() || model.saving) return;
        if (model.value === model.original) {
          model.open = false;
          editor.classList.add("hidden");
          pencil.setAttribute("aria-expanded", "false");
          return;
        }
        model.saving = true;
        save.disabled = true;
        cancel.disabled = true;
        input.disabled = true;
        ctx.formFeedback(editor, "saving");
        try {
          await rpc("admin_save_translation", {
            p_key: intro?.venue ? source : "ui:" + source,
            p_language: model.language,
            p_value: model.value,
          });
          ctx.formFeedback(editor, "saved");
          wordingDrafts.delete(model.id);
          await ctx.reload();
          ctx.show(T("interface.messages.translation_saved"), "success");
        } catch (error) {
          ctx.formFeedback(editor, "error", R.safeError(error));
        } finally {
          model.saving = false;
          editor.updateSaveState();
          cancel.disabled = false;
          input.disabled = !canEditWording();
        }
      });
    }
    if (!sources.length)
      list.append(
        R.dom(
          "p",
          { class: "muted" },
          T("interface.messages.no_matching_entries"),
        ),
      );
  }
  function renderTranslationKeys() {
    const codes = enabled().map((row) => row.language_code),
      signature = codes.join("|");
    if (signature !== translationLocaleSignature) {
      translationLocaleSignature = signature;
      I.loadCatalogs(codes).then(() => {
        if (translationLocaleSignature === signature) renderTranslationKeys();
      });
      return;
    }
    const content = translationScopeValue === "content";
    $("translationEditor").querySelector(
      ".translation-editor-heading h2",
    ).textContent = T(content ? "Languages" : "Translations");
    $("translationEditor").classList.toggle(
      "content-translation-editor",
      content,
    );
    $("contentTranslationTabs").classList.toggle("hidden", !content);
    const searchable =
      !content || !["welcome", "guests"].includes(contentTranslationGroup);
    $("translationSearchToggle").classList.toggle("hidden", !searchable);
    $("translationSearchPanel").classList.toggle(
      "hidden",
      !searchable ||
        $("translationSearchToggle").getAttribute("aria-expanded") !== "true",
    );
    const food = content && contentTranslationGroup === "food";
    $("foodTranslationTabs").classList.toggle("hidden", !food);
    $("foodTranslationCategoryTabs").classList.toggle(
      "hidden",
      !food || foodTranslationSection !== "food",
    );
    $("interfaceLanguageTabs").classList.toggle("hidden", content);
    $("wordingCategoryTabs").classList.toggle("hidden", content);
    $("foodTranslationGrid").classList.remove("hidden");
    const search = $("translationSearch").value.trim().toLowerCase();
    if (!content) {
      renderInterfaceTranslations(search);
      return;
    }
    renderTabs(
      $("contentTranslationTabs"),
      [
        ["welcome", T("interface.messages.welcome_message_title")],
        ["venue", T("Venues")],
        ["session", T("interface.messages.sessions")],
        ["guests", T("Guests")],
        ["food", T("food.messages.food")],
      ],
      contentTranslationGroup,
      (value) => {
        contentTranslationGroup = value;
        $("translationSearch").value = "";
        renderTranslationKeys();
      },
    );
    if (food) {
      renderTabs(
        $("foodTranslationTabs"),
        [
          ["food", T("food.messages.food")],
          ["food-category", T("interface.messages.categories")],
          ["food-types", T("interface.messages.types")],
        ],
        foodTranslationSection,
        (value) => {
          foodTranslationSection = value;
          $("translationSearch").value = "";
          renderTranslationKeys();
        },
      );
      if (foodTranslationSection === "food") renderFoodTranslations(search);
      else if (foodTranslationSection === "food-types")
        renderFoodTypeTranslations(search);
      else renderContentTranslations("food-category", search);
    } else if (contentTranslationGroup === "guests") {
      const guestWording = window.RSVP_ADMIN_GUEST_WORDING.create({
        ctx,
        I,
        T,
        rpc,
        renderTranslationRows,
        translationCard,
      });
      guestWording.renderAll();
    } else if (contentTranslationGroup === "welcome")
      renderWelcomeTranslations();
    else renderContentTranslations(contentTranslationGroup, search);
  }
  function translationScope(scope) {
    translationScopeValue = scope;
    if (!ctx) return;
    $(
      scope === "content"
        ? "contentTranslationHost"
        : "settingsTranslationHost",
    ).append($("translationEditor"));
    renderTranslationKeys();
  }
  function sourceTranslation(key) {
    const s = ctx.getStore(),
      parts = key.split(":");
    if (parts[0] === "food") {
      const item = s.food.find((item) => item.id === parts[1]);
      return { en: item?.[parts[2] + "_en"] || "" };
    }
    return {};
  }
  const otherFields = ["item", "notes", "assigned_to", "status"];
  const otherModels = new Map(),
    otherOpen = new Map();
  let otherActive = false;
  function otherDirty(model) {
    return !model.original
      ? !!(
          model.row.item?.trim() ||
          model.row.notes?.trim() ||
          model.row.assigned_to?.trim() ||
          model.row.status !== "open"
        )
      : otherFields.some(
          (k) => (model.row[k] || "") !== (model.original[k] || ""),
        ) || model.row.category_id !== model.original.category_id;
  }
  function hasUnsavedTasks() {
    return (
      [...otherModels.values()].some(otherDirty) ||
      [...wordingDrafts.values()].some(
        (model) => model.value !== model.original,
      )
    );
  }
  function taskMode() {
    for (const model of otherModels.values()) otherLineMode(model);
    for (const control of document.querySelectorAll(
      ".other-category-actions button,.other-category-name-form input,.other-category-name-form button",
    ))
      control.disabled =
        !ctx.isEditing() || control.dataset.orderBoundary === "true";
    for (const form of document.querySelectorAll(".other-category-name-form"))
      form.cleanSaveUpdate?.();
  }
  function otherLineMode(model) {
    if (!model.element) return;
    const editing = ctx.isEditing() && model.editing;
    model.editor.classList.toggle("hidden", !editing);
    model.editor
      .querySelectorAll("input,select,textarea,button")
      .forEach((control) => (control.disabled = !editing || model.saving));
    model.editor.querySelector("button[type=submit]").disabled =
      !editing || model.saving || !otherDirty(model);
    model.button.disabled = !ctx.isEditing() || model.saving;
    model.button.setAttribute("aria-expanded", String(editing));
  }
  function otherLine(model) {
    const R = ctx.R,
      line = R.dom("div", { class: "other-line" });
    line.dataset.otherId = model.row.id;
    line.dataset.newItem = String(!model.original);
    model.element = line;
    const summary = R.dom("div", { class: "other-line-summary" }),
      display = model.original || model.row;
    const statusLabels = {
      open: "Open",
      assigned: "Assigned",
      in_progress: "In progress",
      done: "Done",
    };
    for (const key of otherFields) {
      const label =
        key === "item"
          ? "Item"
          : key === "notes"
            ? "Comment"
            : key === "assigned_to"
              ? "Assigned to"
              : "Status";
      const value =
        key === "status"
          ? display.archived_at
            ? T("interface.messages.archived")
            : T(statusLabels[display.status] || "Open")
          : display[key] ||
            (key === "item" ? T("interface.messages.new_item") : "—");
      const text = R.dom("div", { class: "other-line-value" });
      text.append(
        R.dom("small", { class: "muted" }, T(label)),
        R.dom(key === "item" ? "strong" : "span", {}, value),
      );
      summary.append(text);
    }
    const button = R.dom("button", {
      type: "button",
      class: "admin-row-icon edit-only",
    });
    model.button = button;
    button.title = T("interface.messages.edit_item");
    button.setAttribute(
      "aria-label",
      button.title +
        " · " +
        (model.row.item || T("interface.messages.new_item")),
    );
    button.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m16 5 3 3M4 20l4-1 12-12a2.1 2.1 0 0 0-3-3L5 16l-1 4Z"/></svg>';
    button.addEventListener("click", () => {
      if (!ctx.isEditing() || model.saving) return;
      model.editing = !model.editing;
      otherLineMode(model);
      if (model.editing) model.editor.querySelector("input")?.focus();
    });
    summary.append(button);
    line.append(summary);
    const form = R.dom("form", { class: "other-edit-form" });
    model.editor = form;
    for (const key of otherFields) {
      const label = R.dom(
        "label",
        { class: "other-field-" + key },
        T(
          key === "item"
            ? "Name"
            : key === "notes"
              ? "Notes"
              : key === "assigned_to"
                ? "Assigned to"
                : "Status",
        ),
      );
      const control = R.dom(
        key === "status" ? "select" : key === "notes" ? "textarea" : "input",
      );
      if (key === "status")
        options(
          control,
          [
            ["open", T("interface.messages.open")],
            ["assigned", T("interface.messages.assigned")],
            ["in_progress", T("interface.messages.in_progress")],
            ["done", T("interface.messages.done")],
          ],
          model.row.status || "open",
        );
      else {
        control.value = model.row[key] || "";
        control.maxLength =
          key === "item" ? 1000 : key === "notes" ? 4000 : 300;
        control.required = key === "item";
        if (key === "notes") control.rows = 2;
      }
      control.dataset.otherField = key;
      control.setAttribute(
        "aria-label",
        T(
          key === "item"
            ? "Item"
            : key === "notes"
              ? "Comment"
              : key === "assigned_to"
                ? "Assigned to"
                : "Status",
        ) +
          " · " +
          model.row.id,
      );
      const change = () => {
        if (ctx.isEditing() && model.editing && !model.saving) {
          model.row[key] = control.value;
          otherLineMode(model);
        }
      };
      control.addEventListener("input", change);
      control.addEventListener("change", change);
      label.append(control);
      form.append(label);
    }
    const categoryLabel = R.dom(
        "label",
        { class: "other-field-category" },
        T("interface.messages.category"),
      ),
      category = R.dom("select");
    options(
      category,
      ctx.getStore().otherCategories.map((row) => [row.id, row.name]),
      model.row.category_id,
    );
    category.addEventListener("change", () => {
      model.row.category_id = category.value;
      otherLineMode(model);
    });
    categoryLabel.append(category);
    form.insertBefore(categoryLabel, form.querySelector(".other-field-notes"));
    const actions = R.dom("div", { class: "other-edit-actions" }),
      save = R.dom(
        "button",
        { type: "submit", class: "btn" },
        T("interface.messages.save"),
      );
    const cancel = R.dom(
      "button",
      { type: "button", class: "btn secondary" },
      T("interface.messages.cancel"),
    );
    const discard = () => {
      if (model.saving) return;
      if (model.original) {
        model.row = { ...model.original };
        model.editing = false;
      } else otherModels.delete(model.row.id);
      renderTasks();
    };
    cancel.addEventListener("click", discard);
    actions.append(save, cancel);
    if (model.original) {
      const lifecycle = ctx.lifecycleControls(
        "other_items",
        model.original,
        () => otherModels.delete(model.row.id),
      );
      if (lifecycle) actions.append(lifecycle);
    }
    form.append(actions);
    const error = R.dom("div", { class: "other-row-status" });
    error.setAttribute("role", "status");
    model.error = error;
    line.append(form, error);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!ctx.isEditing() || model.saving) return;
      if (model.original && !otherDirty(model)) {
        model.editing = false;
        otherLineMode(model);
        return;
      }
      model.saving = true;
      otherLineMode(model);
      error.dataset.state = "saving";
      error.textContent = T("interface.messages.saving_progress");
      try {
        const result = await rpc("admin_save_other", {
          p_id: model.row.id,
          p_values: {
            item: model.row.item.trim(),
            notes: (model.row.notes || "").trim(),
            assigned_to: (model.row.assigned_to || "").trim(),
            status: model.row.status,
            category_id: model.row.category_id,
            sort_order: model.row.sort_order ?? 0,
          },
          p_expected_updated_at: model.original?.updated_at || null,
        });
        const rows = ctx.getStore().tasks,
          index = rows.findIndex((row) => row.id === result.id);
        if (index < 0) rows.push(result);
        else rows[index] = result;
        model.row = { ...result };
        model.original = { ...result };
        model.editing = false;
        model.saving = false;
        otherOpen.set(result.category_id, true);
        renderTasks();
        model.error.dataset.state = "saved";
        model.error.textContent = T("interface.messages.saved_status");
        ctx.show(T("interface.messages.item_saved"), "success");
      } catch (failure) {
        model.saving = false;
        error.dataset.state = "error";
        error.textContent =
          T("interface.messages.error_status") + " · " + R.safeError(failure);
        otherLineMode(model);
      }
    });
    form.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !model.saving) {
        event.preventDefault();
        discard();
      }
    });
    otherLineMode(model);
    return line;
  }
  function addOtherItem(category_id) {
    if (!ctx.isEditing()) return;
    const existing = [...otherModels.values()].find(
      (model) => !model.original && model.row.category_id === category_id,
    );
    if (existing) {
      existing.editing = true;
      otherLineMode(existing);
      existing.editor.querySelector("input").focus();
      return;
    }
    const id = crypto.randomUUID();
    otherModels.set(id, {
      row: {
        id,
        category_id,
        item: "",
        notes: "",
        assigned_to: "",
        status: "open",
        sort_order:
          Math.max(
            0,
            ...ctx
              .getStore()
              .tasks.filter((row) => row.category_id === category_id)
              .map((row) => row.sort_order || 0),
          ) + 1,
      },
      original: null,
      editing: true,
      saving: false,
    });
    otherOpen.set(category_id, true);
    const group = $("otherRows").querySelector(
      '[data-other-category="' + category_id + '"]',
    );
    group.open = true;
    const body = group.querySelector(".other-category-body");
    body.querySelector(".other-empty")?.remove();
    body.insertBefore(
      otherLine(otherModels.get(id)),
      body.querySelector(".other-column-heading"),
    );
    body.querySelector('[data-other-id="' + id + '"] input').focus();
  }
  function otherCategoryEditor(category) {
    const R = ctx.R,
      form = R.dom("form", {
        class: "other-category-name-form hidden edit-only",
      }),
      label = R.dom("label", {}, T("Category name"));
    const input = R.dom("input", {
      value: category.name,
      maxlength: 120,
      required: true,
    });
    label.append(input);
    form.append(label);
    const actions = R.dom("div", { class: "other-edit-actions" }),
      save = R.dom("button", { type: "submit", class: "btn" }, T("Save"));
    const cancel = R.dom(
      "button",
      { type: "button", class: "btn secondary" },
      T("Cancel"),
    );
    actions.append(save, cancel);
    form.append(actions);
    const status = R.dom("p", { class: "form-feedback micro", role: "status" });
    form.append(status);
    cancel.addEventListener("click", () => {
      input.value = category.name;
      form.classList.add("hidden");
      ctx.formFeedback(form);
      form.cleanSaveUpdate();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!ctx.isEditing() || save.disabled) return;
      save.disabled = true;
      input.disabled = true;
      cancel.disabled = true;
      form.setAttribute("aria-busy", "true");
      ctx.formFeedback(form, "saving");
      try {
        const updated = await rpc("admin_save_other_category", {
          p_id: category.id,
          p_name: input.value.trim(),
          p_expected_updated_at: category.updated_at,
        });
        Object.assign(category, updated);
        form
          .closest("details")
          .querySelector(".other-category-title").textContent = updated.name;
        for (const option of document.querySelectorAll(
          "#otherRows select option",
        ))
          if (option.value === category.id) option.textContent = updated.name;
        ctx.cleanSave(form);
        ctx.formFeedback(form, "saved");
      } catch (error) {
        ctx.formFeedback(form, "error", R.safeError(error));
      } finally {
        form.removeAttribute("aria-busy");
        input.disabled = !ctx.isEditing();
        cancel.disabled = !ctx.isEditing();
        form.cleanSaveUpdate();
      }
    });
    ctx.cleanSave(form);
    return form;
  }
  function renderTasks() {
    const store = ctx.getStore(),
      categories = [...store.otherCategories].sort(
        (a, b) =>
          (a.sort_order || 0) - (b.sort_order || 0) ||
          a.name.localeCompare(b.name),
      );
    for (const row of store.tasks) {
      const current = otherModels.get(row.id);
      if (!current || (!current.editing && !otherDirty(current)))
        otherModels.set(row.id, {
          row: { ...row },
          original: { ...row },
          editing: false,
          saving: false,
        });
    }
    let archiveToggle = $("otherShowArchived");
    if (!archiveToggle) {
      const label = ctx.R.dom("label", {
        class: "checkbox-label archive-toggle",
      });
      archiveToggle = ctx.R.dom("input", {
        id: "otherShowArchived",
        type: "checkbox",
      });
      label.append(
        archiveToggle,
        document.createTextNode(T("interface.messages.show_archived_records")),
      );
      $("otherToolbar").append(label);
      archiveToggle.addEventListener("change", renderTasks);
    }
    for (const [id, model] of otherModels)
      if (model.original && !store.tasks.some((row) => row.id === id))
        otherModels.delete(id);
    const host = $("otherRows");
    host.replaceChildren();
    for (const [index, category] of categories.entries()) {
      const group = ctx.R.dom("details", { class: "other-category" });
      group.dataset.otherCategory = category.id;
      group.open = otherOpen.get(category.id) !== false;
      group.addEventListener("toggle", () =>
        otherOpen.set(category.id, group.open),
      );
      const summary = ctx.R.dom("summary"),
        title = ctx.R.dom(
          "span",
          { class: "other-category-title" },
          category.name,
        );
      const actions = ctx.R.dom("span", {
        class: "other-category-actions edit-only",
      });
      const body = ctx.R.dom("div", { class: "other-category-body" });
      const categoryForm = otherCategoryEditor(category);
      body.append(categoryForm);
      for (const [direction, boundary] of [
        [-1, index === 0],
        [1, index === categories.length - 1],
      ]) {
        const move = ctx.iconAction(
          direction < 0 ? "up" : "down",
          T(direction < 0 ? "Move category up" : "Move category down"),
          async () => {
            const ordered = await rpc("admin_move_other_category", {
              p_category_id: category.id,
              p_direction: direction,
            });
            store.otherCategories = ordered;
            renderTasks();
            ctx.show(T("Category order saved"), "success");
          },
          boundary,
          "edit-only",
        );
        move.dataset.orderBoundary = String(boundary);
        actions.append(move);
      }
      actions.append(
        ctx.iconAction(
          "add",
          T("Add item"),
          () => addOtherItem(category.id),
          false,
          "edit-only",
        ),
      );
      actions.append(
        ctx.iconAction(
          "edit",
          T("Edit category"),
          () => {
            group.open = true;
            categoryForm.classList.toggle("hidden");
            if (!categoryForm.classList.contains("hidden"))
              categoryForm.querySelector("input").focus();
          },
          false,
          "edit-only",
        ),
      );
      actions.append(
        ctx.iconAction(
          "delete",
          T("Delete category"),
          async () => {
            if (
              [...otherModels.values()].some(
                (model) => model.row.category_id === category.id,
              )
            ) {
              ctx.show(
                T(
                  "Move items to another category before deleting this category.",
                ),
                "error",
              );
              return;
            }
            if (
              !await window.RSVP_INLINE.confirm(T("Permanently delete {name}?", { name: category.name }), { action: "Delete category" })
            )
              return;
            await rpc("admin_delete_other_category", {
              p_category_id: category.id,
              p_expected_updated_at: category.updated_at,
            });
            store.otherCategories = store.otherCategories.filter(
              (row) => row.id !== category.id,
            );
            otherOpen.delete(category.id);
            renderTasks();
            ctx.show(T("Category deleted"), "success");
          },
          false,
          "edit-only danger",
        ),
      );
      ctx.footerAction(categoryForm, actions.querySelector("button.danger"));
      summary.append(title, actions);
      group.append(summary);
      const heading = ctx.R.dom("div", {
        class: "other-line-summary other-column-heading",
      });
      for (const text of ["Item", "Comment", "Assigned to", "Status"])
        heading.append(ctx.R.dom("small", { class: "muted" }, T(text)));
      body.append(heading);
      const items = [...otherModels.values()]
        .filter(
          (m) =>
            m.row.category_id === category.id &&
            (archiveToggle.checked || !m.row.archived_at),
        )
        .sort(
          (a, b) =>
            (a.row.sort_order || 0) - (b.row.sort_order || 0) ||
            (a.row.item || "").localeCompare(b.row.item || ""),
        );
      for (const model of items.filter((model) => !model.original))
        body.insertBefore(otherLine(model), heading);
      for (const model of items.filter((model) => model.original))
        body.append(otherLine(model));
      if (!items.length)
        body.append(
          ctx.R.dom(
            "p",
            { class: "micro other-empty" },
            T("interface.messages.no_items_in_this_category"),
          ),
        );
      group.append(body);
      host.append(group);
    }
    taskMode();
    $("otherStatus").textContent = "";
  }
  function showTasks(active) {
    otherActive = active;
    if (active) renderTasks();
  }
  async function exportLanguageCsv(language) {
    await I.loadCatalogs([language, "en"]);
    const content = ctx.getStore().content;
    const quote = (value) => '"' + String(value).replaceAll('"', '""') + '"';
    const contract = I.csvContract;
    const rows = [contract.header];
    for (const source of Object.keys(I.catalog).sort((a, b) =>
      I.catalog[a].key.localeCompare(I.catalog[b].key),
    )) {
      const [category, ...key] = I.catalog[source].key.split(".");
      const stored = content.find(
        (row) =>
          row.content_key === "ui:" + source && row.language_code === language,
      )?.content_value;
      rows.push([
        contract.format_version,
        contract.catalog_version,
        language,
        category,
        key.join("."),
        source,
        stored ?? I.nativeWording(source, language),
      ]);
    }
    ctx.R.dl(
      "rsvp-locales-v2-" + language + ".csv",
      "\uFEFF" +
        rows.map((row) => row.map(quote).join(",")).join("\r\n") +
        "\r\n",
      "text/csv;charset=utf-8",
    );
  }
  function render() {
    if (!ctx) return;
    if (otherActive) renderTasks();
    const s = ctx.getStore(),
      langs = enabled().map((l) => [l.language_code, l.display_name]);
    options(
      $("languageDefault"),
      langs,
      s.settings?.default_language || I.defaultLanguage,
    );
    options(
      $("languageFallback"),
      langs,
      s.settings?.fallback_language || "en",
    );
    renderTranslationKeys();
    const host = $("languageRows");
    host.replaceChildren();
    const languageRows = [
      ...(s.languages.length ? s.languages : I.languages),
    ].sort(
      (a, b) =>
        (a.sort_order || 0) - (b.sort_order || 0) ||
        a.language_code.localeCompare(b.language_code),
    );
    for (const [index, l] of languageRows.entries()) {
      const form = ctx.R.dom("form", { class: "language-row" });
      form.dataset.languageCode = l.language_code;
      form.dataset.formKey = "language:" + l.language_code;
      const name = ctx.R.dom("input", { value: l.display_name });
      name.maxLength = 80;
      name.required = true;
      name.setAttribute(
        "aria-label",
        T("interface.messages.display_name") + " · " + l.language_code,
      );
      const arrows = ctx.R.dom("span", { class: "language-order edit-only" });
      for (const [direction, boundary] of [
        [-1, index === 0],
        [1, index === languageRows.length - 1],
      ]) {
        const button = ctx.iconAction(
          direction < 0 ? "up" : "down",
          T(direction < 0 ? "Move language up" : "Move language down") +
            " · " +
            l.display_name,
          async () => {
            await rpc("admin_move_language", {
              p_code: l.language_code,
              p_direction: direction,
            });
            await ctx.reload();
          },
          boundary,
        );
        button.dataset.orderBoundary = String(boundary);
        arrows.append(button);
      }
      const active = ctx.R.dom("input", { type: "checkbox" });
      active.checked = l.enabled !== false;
      active.setAttribute(
        "aria-label",
        T("interface.messages.enabled") + " · " + l.language_code,
      );
      const label = ctx.R.dom("label");
      label.className = "language-enabled";
      label.append(
        active,
        ctx.R.dom("span", {}, T("interface.messages.enabled")),
      );
      const save = ctx.R.dom(
        "button",
        { type: "submit", class: "btn edit-only" },
        T("Save"),
      );
      save.title =
        T("interface.messages.save_language") + " · " + l.display_name;
      const csv = ctx.iconAction(
        "download",
        T("interface.messages.export_csv") + " · " + l.display_name,
        () => exportLanguageCsv(l.language_code),
        false,
        "",
      );
      csv.dataset.readOnlyAction = "true";
      const cancel = ctx.R.dom(
        "button",
        {
          type: "button",
          class: "btn secondary edit-only",
          "data-discard": "true",
        },
        T("Cancel"),
      );
      cancel.addEventListener("click", () => {
        name.value = l.display_name;
        active.checked = l.enabled !== false;
        I.markClean(form);
        ctx.formFeedback(form);
        form.cleanSaveUpdate();
      });
      const actions = ctx.R.dom("span", { class: "language-row-actions" });
      actions.append(arrows, save, cancel, csv);
      form.append(
        ctx.R.dom("strong", {}, l.language_code),
        name,
        label,
        actions,
      );
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!ctx.isEditing() || save.disabled) return;
        form.setAttribute("aria-busy", "true");
        ctx.formFeedback(form, "saving");
        form.cleanSaveUpdate();
        mode();
        try {
          await rpc("admin_save_language", {
            p_code: l.language_code,
            p_name: name.value.trim(),
            p_enabled: active.checked,
            p_order: l.sort_order || 0,
          });
          ctx.formFeedback(form, "saved");
          window.RSVP_LOCAL_EDITORS?.saved(form);
          await ctx.reload();
          ctx.show(T("interface.messages.language_saved"), "success");
        } catch (error) {
          ctx.formFeedback(form, "error", ctx.R.safeError(error));
          ctx.show(ctx.R.safeError(error), "error");
        } finally {
          form.removeAttribute("aria-busy");
          mode();
        }
      });
      host.append(form);
    }
    lastLanguageOrder = Math.max(
      0,
      ...languageRows.map((l) => l.sort_order || 0),
    );
    for (const form of document.querySelectorAll(
      "#languageRows form,#languagePreferences",
    ))
      ctx.cleanSave(form);
    mode();
  }
  function backupControls(exporting = false) {
    return {
      sections: $(
        exporting ? "backupExportSections" : "backupTemplateSections",
      ),
      logs: $(exporting ? "backupExportLogs" : "backupRestoreLogs"),
      ...(exporting
        ? {
            mode: $("backupExportMode"),
            compression: $("backupExportCompressed"),
            encryption: $("backupExportEncrypted"),
            password: $("backupEncryptionPassword"),
            passwordConfirm: $("backupEncryptionConfirm"),
          }
        : {}),
    };
  }
  function backupMode(exporting = false) {
    return (exporting ? $("backupExportMode").querySelector("input:checked")?.value : restoreFileMode()) || "backup";
  }
  function availableBackupSections() {
    const payload = backup?.payload, selection = payload?.selection;
    if (!selection) return null;
    const sections = new Set(selection.sections);
    if (sections.has("wording")) {
      sections.add("language_text");
      sections.add("invitation_templates");
    }
    const album = payload.tables?.["public.event_settings"]?.[0]?.invitation_picture_album;
    if (Array.isArray(album) && album.length) sections.add("picture_album");
    return sections;
  }
  function backupOptions(exporting = false) {
    const controls = backupControls(exporting), mode = backupMode(exporting);
    return {
      p_mode: mode,
      p_sections:
        mode === "backup"
          ? exporting
            ? ["venues", "households", "food", "other", "wording"]
            : backup?.payload?.selection?.sections || []
          : Array.from(
              controls.sections.querySelectorAll("input[value]:checked:not(:disabled)"),
              (input) => input.value,
            ),
      p_include_logs:
        mode === "backup" && controls.logs.checked,
    };
  }
  function updateDraftChoice(sections, available) {
    const drafts = sections.querySelector('input[value="drafts"]');
    const hasHouseholds = sections.querySelector('input[value="households"]').checked;
    sections.querySelector(".backup-drafts-help").classList.toggle("hidden", !available || hasHouseholds);
    drafts.disabled = !available || !hasHouseholds;
    if (drafts.disabled) drafts.checked = false;
  }
  function updateExportChoices() {
    const controls = backupControls(true), template = backupMode(true) === "template",
      invitationOptions = controls.sections.querySelector(".backup-invitation-options");
    for (const label of controls.sections.querySelectorAll(":scope > label:not(.backup-log-option)"))
      label.classList.toggle("hidden", !template);
    invitationOptions.classList.toggle("hidden", !template);
    controls.logs.closest("label").classList.toggle("hidden", template);
    const supported = window.RSVP_BACKUP_FILES.canCompress();
    controls.compression.disabled = !supported;
    if (!supported) controls.compression.checked = false;
    $("backupCompressionHelp").textContent = supported
      ? T("JSON or gzip (.json.gz) backups. Compression does not encrypt the file.")
      : T("Compression is not supported in this browser. Use a JSON backup.");
    $("backupExportHelp").classList.toggle("hidden", !template);
    updateDraftChoice(controls.sections, true);
    controls.logs.disabled = template;
    if (template) controls.logs.checked = false;
  }
  const sectionLabel = (input) => input.closest("label").querySelector("span").textContent;
  const isPlanningSection = (input) => !["drafts", "code_reservations"].includes(input.value);
  function updateRestoreChoices() {
    const controls = backupControls(), operation = restoreOperation(), selection = backup?.payload?.selection,
      available = availableBackupSections(), template = selection?.mode === "template",
      sections = Array.from(controls.sections.querySelectorAll("input[value]")),
      exposedSections = sections.filter((input) => available?.has(input.value)),
      editableSections = operation === "clean" && template && exposedSections.length > 0,
      editableLogs = operation === "clean" && selection?.mode === "backup" && selection.include_logs,
      invitationOptions = controls.sections.querySelector(".backup-invitation-options"),
      contents = $("backupRestoreContents"), fileType = $("backupFileType");
    fileType.textContent = selection ? T(template ? "Partial backup detected" : "Full backup detected") : "";
    fileType.classList.toggle("hidden", !selection);
    controls.sections.classList.toggle("hidden", !editableSections && !editableLogs);
    for (const input of sections) {
      const visible = editableSections && available.has(input.value);
      input.closest("label").classList.toggle("hidden", !visible);
      input.disabled = !visible;
    }
    invitationOptions.classList.toggle("hidden", !editableSections || !exposedSections.some((input) => invitationOptions.contains(input)));
    if (operation === "clean") updateDraftChoice(controls.sections, editableSections && available.has("drafts"));
    controls.logs.disabled = !editableLogs;
    controls.logs.closest("label").classList.toggle("hidden", !editableLogs);
    $("backupRestoreHelp").classList.toggle("hidden", operation !== "clean" || !template);

    contents.replaceChildren();
    if (operation === "restart" && template) {
      const items = exposedSections.filter(isPlanningSection);
      if (items.length) {
        const list = ctx.R.dom("ul", { class: "backup-restore-readonly-sections" });
        for (const input of items) {
          const item = ctx.R.dom("li"), mark = ctx.R.dom("span", { class: "check" }, "✓");
          mark.setAttribute("aria-hidden", "true");
          item.append(mark, sectionLabel(input));
          list.append(item);
        }
        contents.append(ctx.R.dom("p", { class: "backup-restore-contents-title" }, T("Sections in this backup")), list);
      }
      appendClearedPlanningSections(contents, { sections: Array.from(available) });
      contents.append(ctx.R.dom("p", { class: "micro" }, T("Active invitation codes, drafts, replies and commitments start fresh.")));
    } else if ((operation === "replace" || operation === "wipe") && selection?.mode === "backup") {
      contents.append(ctx.R.dom("p", { class: "micro" }, T(selection.include_logs
        ? "Full event data and activity logs from this file." : "Full event data from this file.")));
    }
    contents.classList.toggle("hidden", !contents.childElementCount);
  }
  function initializeRestoreChoices() {
    const available = backup.payload.selection,
      sections = availableBackupSections(),
      controls = backupControls();
    for (const input of controls.sections.querySelectorAll("input[value]"))
      input.checked = sections.has(input.value) && (input.value !== "drafts" || available.sections.includes("drafts"));
    controls.logs.checked = available.include_logs;
    updateRestoreChoices();
  }
  function clearRestorePreview() {
    restoreSelection++;
    replacementToken = null;
    $("replacementSafetyStatus").textContent = "";
    preview = null;
    $("backupPreviewStatus").replaceChildren();
    $("backupPreviewReport").replaceChildren();
  }
  function resetRestorePreview() {
    clearRestorePreview();
    mode();
  }
  async function checkRestoreOptions(revised = false) {
    const actor = ctx.getActor(), candidate = backup;
    if (!actor || !candidate || !canRestoreBackup()) return;
    const check = { actor, pending: true, revised, result: null };
    restoreEligibility = check;
    restoreUsingImport = false;
    clearRestorePreview();
    mode();
    try {
      const source = candidate.payload.installation_id;
      const result = await rpc("admin_backup_restore_options", {
        p_source_installation_id: typeof source === "string" ? source : null,
      });
      if (["destination_empty", "destination_unpublished", "same_installation"].every(key => typeof result?.[key] === "boolean"))
        check.result = result;
    } catch {
      // A failed transport or unavailable endpoint leaves every restore action locked.
    } finally {
      check.pending = false;
      if (restoreEligibility === check && backup === candidate) mode();
    }
  }
  function restoreDestinationChanged(reason) {
    return typeof reason === "string" && (
      reason === "Destination changed; validate the backup again" ||
      reason.startsWith("Restore requires an empty application destination;") ||
      reason.endsWith("destination must be unpublished")
    );
  }
  function appendClearedPlanningSections(previewBox, selection) {
    const imported = new Set(selection.sections);
    if (imported.has("wording")) {
      imported.add("language_text");
      imported.add("invitation_templates");
    }
    const cleared = Array.from($("backupTemplateSections").querySelectorAll("input[value]"))
      .filter((input) => isPlanningSection(input) && !imported.has(input.value))
      .map(sectionLabel);
    if (cleared.length)
      previewBox.append(ctx.R.dom("p", { class: "micro" },
        T("Cleared planning sections: {sections}", { sections: cleared.join(", ") })));
  }
  function renderRestoreCountTable(rows, compare, technical = false) {
    const { dom } = ctx.R;
    const number = new Intl.NumberFormat(I.locale());
    const delta = new Intl.NumberFormat(I.locale(), { signDisplay: "exceptZero" });
    const table = dom("table", { class: "backup-restore-counts" });
    if (compare && !technical) table.classList.add("backup-restore-differences");
    table.setAttribute("aria-label", T(technical ? "interface.messages.restore_all_table_counts" : compare
      ? "interface.messages.restore_comparison_heading" : "interface.messages.restore_backup_counts_heading",
    { count: number.format(rows.length) }));
    const labels = ["interface.messages.restore_table_name"];
    const differenceLabel = "interface.messages.restore_count_difference";
    if (compare) labels.push("interface.messages.restore_current_count");
    labels.push("interface.messages.restore_backup_count");
    if (compare) labels.push(differenceLabel);
    const head = table.createTHead().insertRow();
    for (const label of labels) {
      const cell = dom("th");
      cell.scope = "col";
      if (label === differenceLabel) {
        const symbol = dom("span", { class: "backup-restore-difference-symbol" }, "±");
        symbol.setAttribute("aria-hidden", "true");
        cell.append(dom("span", { class: "backup-restore-difference-label" }, T(label)), symbol);
      } else cell.textContent = T(label);
      head.append(cell);
    }
    const body = table.createTBody();
    for (const { name, current, count, change, preserved } of rows) {
      const row = body.insertRow();
      const heading = dom("th");
      heading.scope = "row";
      const label = Object.hasOwn(restoreTableLabels, name) && restoreTableLabels[name];
      if (technical || !label) heading.append(dom("code", {}, name));
      else heading.textContent = T(label);
      row.append(heading);
      if (compare) row.insertCell().textContent = current === undefined ? "—" : number.format(current);
      row.insertCell().textContent = number.format(count);
      if (compare) {
        const cell = row.insertCell();
        cell.textContent = preserved ? T("Preserved") : change === undefined ? "—" : delta.format(change).replace(/^-/, "−");
        if (!preserved && change) cell.dataset.restoreDelta = change > 0 ? "increase" : "decrease";
      }
    }
    return table;
  }
  function renderRestorePreview(result) {
    const { dom } = ctx.R;
    const status = $("backupPreviewStatus"), report = $("backupPreviewReport");
    const heading = dom("h3", { class: "backup-restore-result-name" }, result.event_name);
    if (result.can_restore) {
      const check = dom("span", { class: "backup-restore-result-check" }, "✓");
      check.setAttribute("aria-hidden", "true");
      const message = dom("div");
      message.append(dom("h4", {}, T("interface.messages.restore_rehearsal_title")),
        dom("p", { class: "micro" }, T("interface.messages.restore_rehearsal_no_writes")));
      const banner = dom("div", { class: "backup-restore-result-success" });
      banner.append(check, message);
      status.replaceChildren(heading, banner);
    } else {
      status.replaceChildren(heading, dom("p", {}, T("interface.messages.this_destination_cannot_be_restored") + (result.reason || "")));
    }

    const compare = Boolean(result.can_restore && result.current_counts);
    const kept = new Set(compare ? result.preserved_tables || [] : []);
    const rows = Object.entries(result.counts).map(([name, count]) => {
      const current = compare && Number.isSafeInteger(result.current_counts[name])
        ? result.current_counts[name] : undefined;
      return { name, count, current, change: current === undefined ? undefined : count - current, preserved: kept.has(name) };
    });
    if (compare) {
      const comparable = rows.filter(row => !row.preserved && row.change !== undefined);
      const differences = comparable.filter(row => row.change !== 0).sort((a, b) => a.change - b.change);
      const matching = comparable.length - differences.length;
      report.append(dom("h4", {}, T("interface.messages.restore_comparison_heading")),
        dom("p", { class: "micro" }, T("interface.messages.restore_count_summary", { different: differences.length, matching })));
      if (differences.length) report.append(renderRestoreCountTable(differences, true));
      const keptCount = rows.filter(row => row.preserved).length;
      if (keptCount) report.append(dom("p", { class: "micro" }, T("interface.messages.restore_kept_table_counts", { count: keptCount })));
    } else {
      report.append(dom("h4", {}, T("interface.messages.restore_backup_counts_heading")),
        renderRestoreCountTable(rows.filter(row => row.count > 0), false));
    }
    if (rows.length) {
      const details = dom("details", { class: "backup-restore-table-details" });
      details.append(dom("summary", {}, T("interface.messages.restore_all_table_counts", { count: rows.length })),
        renderRestoreCountTable(rows, compare, true));
      report.append(details);
    }
  }
  async function prepareRestore(download) {
    const actor = ctx.getActor();
    const candidate = backup, selection = restoreSelection, operation = restoreOperation(),
      action = restoreActions[operation];
    const stillCurrent = () =>
      actor === ctx.getActor() && candidate === backup && selection === restoreSelection &&
      operation === restoreOperation() && ctx.isEditing() && window.RSVP_ADMIN_ACCESS.can("restoreBackup") &&
      (!action || window.RSVP_ADMIN_ACCESS.can("full"));
    const previewStatus = $("backupPreviewStatus"), safetyStatus = $("replacementSafetyStatus");
    restorePreparationPending = true;
    replacementToken = null;
    safetyStatus.textContent = "";
    mode();
    try {
      if (download) {
        const result = await rpc(action.prepare, {
          p_backup: candidate, p_expected_state: preview.destination_state,
        });
        if (!stillCurrent()) return;
        if (!result?.token || !result.safety_backup)
          throw Error(T("The safety backup could not be downloaded. Review the current data and prepare again."));
        if (!(await downloadSafetyBackup(result.safety_backup, stillCurrent)) || !stillCurrent()) return;
        replacementToken = result.token;
        safetyStatus.textContent = T("Safety backup downloaded. Store it privately before replacing event data.");
        return;
      }
      preview = null;
      $("backupPreviewReport").replaceChildren();
      previewStatus.textContent = T("interface.messages.validating_backup");
      const result = action
        ? await rpc(action.preview, { p_backup: candidate })
        : await rpc("admin_preview_backup", { p_backup: candidate, ...backupOptions() });
      if (!stillCurrent()) return;
      if (!result?.counts)
        throw Error(T("interface.messages.backup_validation_is_unavailable"));
      if (!result.can_restore && restoreDestinationChanged(result.reason)) {
        await checkRestoreOptions(true);
        return;
      }
      preview = result;
      renderRestorePreview(result);
      if (action && preview.can_restore)
        safetyStatus.textContent = T("Save a Full copy of the current event before continuing.");
    } catch (error) {
      if (stillCurrent()) {
        if (restoreDestinationChanged(error?.message)) {
          await checkRestoreOptions(true);
        } else {
          if (!download) preview = null;
          const status = download ? safetyStatus : previewStatus;
          status.textContent = ctx.R.safeError(error);
        }
      }
    } finally {
      if (download) backupEncryption.clearPasswords();
      restorePreparationPending = false;
      mode();
    }
  }
  function init(context) {
    ctx = context;
    backupEncryption = window.RSVP_ADMIN_BACKUP_ENCRYPTION.create({
      R: ctx.R,
      T,
    });
    window.addEventListener("beforeunload", (e) => {
      if (!databaseChangeCompleted && hasUnsavedTasks() && !I.languageReloadApproved) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
    for (const [id, open] of [
      ["expandOther", true],
      ["collapseOther", false],
    ])
      $(id).addEventListener("click", () => {
        for (const group of $("otherRows").querySelectorAll(
          ".other-category",
        )) {
          group.open = open;
          otherOpen.set(group.dataset.otherCategory, open);
        }
      });
    $("addOtherCategory").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!ctx.isEditing()) return;
      const button = e.target.querySelector("button");
      if (button.disabled) return;
      button.disabled = true;
      try {
        const category = await rpc("admin_save_other_category", {
          p_id: null,
          p_name: $("otherCategoryName").value.trim(),
          p_expected_updated_at: null,
        });
        const categories = ctx.getStore().otherCategories;
        if (!categories.some((c) => c.id === category.id))
          categories.push(category);
        $("otherCategoryName").value = "";
        renderTasks();
      } catch (error) {
        $("otherStatus").textContent = ctx.R.safeError(error);
      } finally {
        button.disabled = false;
      }
    });

    $("languagePreferences").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (
        !ctx.isEditing() ||
        e.target.querySelector("button[type=submit]").disabled
      )
        return;
      e.target.setAttribute("aria-busy", "true");
      ctx.formFeedback(e.target, "saving");
      e.target.cleanSaveUpdate?.();
      const values = {
        p_default: $("languageDefault").value,
        p_fallback: $("languageFallback").value,
      };
      try {
        await rpc("admin_set_language_preferences", values);
        ctx.formFeedback(e.target, "saved");
        window.RSVP_LOCAL_EDITORS?.saved(e.target);
        await ctx.reload();
        ctx.show(T("interface.messages.language_preferences_saved"), "success");
      } catch (error) {
        ctx.formFeedback(e.target, "error", ctx.R.safeError(error));
        ctx.show(ctx.R.safeError(error), "error");
      } finally {
        e.target.removeAttribute("aria-busy");
        e.target.cleanSaveUpdate?.();
      }
    });
    $("addLanguageForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!ctx.isEditing()) return;
      try {
        const code = Intl.getCanonicalLocales(
          $("newLanguageCode").value.trim(),
        )[0];
        await rpc("admin_save_language", {
          p_code: code,
          p_name: $("newLanguageName").value.trim(),
          p_enabled: true,
          p_order: lastLanguageOrder + 1,
        });
        e.target.reset();
        await ctx.reload();
        ctx.show(T("interface.messages.language_saved"), "success");
      } catch (error) {
        ctx.show(ctx.R.safeError(error), "error");
      }
    });
    $("translationSearchToggle").append(
      ctx.iconAction("search", T("Search")).querySelector("svg"),
    );
    $("translationSearchClose").append(ctx.R.dom("span", {}, "×"));
    const toggleSearch = (open) => {
      $("translationSearchToggle").setAttribute("aria-expanded", String(open));
      $("translationSearchPanel").classList.toggle("hidden", !open);
      if (open) $("translationSearch").focus();
      else {
        $("translationSearch").value = "";
        renderTranslationKeys();
        $("translationSearchToggle").focus();
      }
    };
    $("translationSearchToggle").addEventListener("click", async () => {
      const open =
        $("translationSearchToggle").getAttribute("aria-expanded") !== "true";
      if (open || await allowTranslationNavigation()) toggleSearch(open);
    });
    $("translationSearchClose").addEventListener("click", async () => {
      if (await allowTranslationNavigation()) toggleSearch(false);
    });
    $("translationSearch").addEventListener("keydown", async (event) => {
      if (event.key === "Escape" && await allowTranslationNavigation())
        toggleSearch(false);
    });
    $("translationSearch").addEventListener("input", () => {
      clearTimeout(translationSearchTimer);
      wordingPage = 0;
      translationSearchTimer = setTimeout(async () => {
        if (await allowTranslationNavigation()) {
          $("translationSearch").dataset.accepted =
            $("translationSearch").value;
          renderTranslationKeys();
        } else
          $("translationSearch").value =
            $("translationSearch").dataset.accepted || "";
      }, 120);
    });
    $("exportBackup").addEventListener("click", async () => {
      const button = $("exportBackup"),
        options = backupOptions(true),
        compressed = $("backupExportCompressed").checked,
        controls = Object.values(backupControls(true));
      button.disabled = true;
      controls.forEach((control) => (control.disabled = true));
      $("backupStatus").textContent = T("interface.messages.preparing_backup");
      try {
        const encryption = backupEncryption.exportOptions();
        const data = await rpc("admin_export_backup", options);
        if (!data?.payload)
          throw Error(
            T(
              "interface.messages.backup_export_is_unavailable_install_the_matching_migration_first",
            ),
          );
        const file = await window.RSVP_BACKUP_FILES.encode(
          data,
          compressed,
          encryption,
        );
        ctx.R.dl(
          "rsvp-" +
            options.p_mode +
            "-" +
            new Date().toISOString().slice(0, 10) +
            file.extension,
          file.blob,
          file.blob.type,
        );
        $("backupStatus").textContent = T(
          "interface.messages.backup_downloaded_store_it_privately_and_rehearse_restoration",
        );
      } catch (error) {
        $("backupStatus").textContent = ctx.R.safeError(error);
      } finally {
        backupEncryption.clearPasswords();
        button.disabled = false;
        controls.forEach((control) => (control.disabled = false));
        updateExportChoices();
        backupEncryption.update();
      }
    });
    $("backupFile").addEventListener("change", async () => {
      const generation = ++fileGeneration;
      backupEncryption.resetImport();
      backup = null;
      restoreEligibility = null;
      restoreUsingImport = false;
      updateRestoreChoices();
      resetRestorePreview();
      const file = $("backupFile").files[0];
      if (!file) return;
      try {
        const parsed = await window.RSVP_BACKUP_FILES.decode(file, () => {
          if (generation !== fileGeneration) {
            const error = Error(T("Opening encrypted backup cancelled."));
            error.code = "BACKUP_PASSWORD_CANCELLED";
            throw error;
          }
          return backupEncryption.requestPassword();
        });
        if (generation !== fileGeneration) return;
        backup = parsed;
        if (
          backup.format !== "rsvp-application-backup" ||
          backup.version !== 3 ||
          !backup.payload?.selection ||
          !["backup", "template"].includes(backup.payload.selection.mode) ||
          !Array.isArray(backup.payload.selection.sections) ||
          typeof backup.payload.selection.include_logs !== "boolean"
        )
          throw Error(
            T("interface.messages.unsupported_backup_format_or_version"),
          );
        backupEncryption.opened();
        initializeRestoreChoices();
        await checkRestoreOptions();
      } catch (error) {
        if (generation === fileGeneration) {
          backup = null;
          $("backupPreviewStatus").textContent = ctx.R.safeError(error);
          mode();
        }
      }
    });
    const exportControls = backupControls(true);
    exportControls.mode.addEventListener("change", (event) => {
      for (const input of exportControls.mode.querySelectorAll("input"))
        input.checked = input === event.target;
      updateExportChoices();
      mode();
    });
    exportControls.sections.addEventListener("change", () => {
      updateExportChoices();
      mode();
    });
    updateExportChoices();
    $("backupTemplateSections").addEventListener("change", () => {
      updateRestoreChoices();
      resetRestorePreview();
    });
    $("backupRetryRestoreOptions").addEventListener("click", () => checkRestoreOptions());
    $("backupUseAlternative").addEventListener("click", () => {
      if (!restorePlan().alternate) return;
      restoreUsingImport = !restoreUsingImport;
      const alternatives = $("backupRestoreAlternatives");
      alternatives.open = false;
      mode();
      alternatives.querySelector("summary").focus();
    });
    updateRestoreChoices();
    const restoreForm = $("restoreBackupForm");
    restoreForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const button = $("restoreBackupAction"), actor = ctx.getActor(), operation = restoreOperation();
      if (!actor || !operation || button.disabled) return;
      const step = restoreStep(operation);
      if (step !== "restore") return prepareRestore(step === "safety");
      const candidate = backup, checked = preview, token = replacementToken,
        action = restoreActions[operation],
        confirmation = (action?.confirmation || "RESTORE ") + checked.event_name;
      restoreConfirmationPending = true;
      button.disabled = true;
      let approved;
      try { approved = await window.RSVP_INLINE.confirmIrreversible(button); }
      finally { restoreConfirmationPending = false; mode(); }
      if (!approved || button.disabled || actor !== ctx.getActor() || backup !== candidate ||
          preview !== checked || replacementToken !== token || operation !== restoreOperation()) return;
      const restoreOptions = action ? { p_safety_token: token } : backupOptions();
      restoreForm.setAttribute("aria-busy", "true");
      mode();
      try {
        await rpc(action?.apply || "admin_restore_backup", {
          p_backup: candidate, p_confirmation: confirmation, ...restoreOptions,
        });
        if (backup === candidate) {
          backup = null;
          clearRestorePreview();
          $("backupFile").value = "";
        }
        if (actor !== ctx.getActor()) return;
        ctx.returnToInvitesAfterDatabaseChange(operation === "restart"
          ? "Planning restarted. Current access and configuration are preserved; the event is unpublished."
          : operation === "wipe" ? "Event imported. Other administrators were suspended. The event is unpublished."
          : action ? "Event data replaced. Current access and configuration are preserved; the event is unpublished."
            : "interface.messages.application_restored_the_event_is_unpublished_review_administrato");
      } catch (error) {
        if (restoreDestinationChanged(error?.message)) {
          await checkRestoreOptions(true);
        } else {
          if (action) clearRestorePreview();
          $("backupPreviewStatus").textContent = ctx.R.safeError(error);
        }
      } finally {
        restoreForm.removeAttribute("aria-busy");
        updateRestoreChoices();
        if (!backup) $("replacementSafetyStatus").textContent = "";
        mode();
      }
    });
  }
  async function downloadSafetyBackup(candidate, stillCurrent = () => true) {
    if (!ctx || !backupEncryption || !window.RSVP_ADMIN_ACCESS.can("full") || !stillCurrent()) return false;
    try {
      const file = await window.RSVP_BACKUP_FILES.encode(candidate, $("backupExportCompressed").checked, backupEncryption.exportOptions());
      if (!window.RSVP_ADMIN_ACCESS.can("full") || !stillCurrent()) return false;
      ctx.R.dl("rsvp-safety-" + new Date().toISOString().slice(0, 10) + file.extension, file.blob, file.blob.type);
      return true;
    } finally { backupEncryption.clearPasswords(); }
  }
  function completeDatabaseChange() {
    databaseChangeCompleted = true;
    fileGeneration++;
    backup = null; preview = null; replacementToken = null;
    restoreEligibility = null;
    backupEncryption?.clearPasswords();
  }
  window.RSVP_ADMIN_TOOLS = {
    completeDatabaseChange,
    downloadSafetyBackup,
    init,
    render,
    mode,
    translationScope,
    hasUnsavedTasks,
    showTasks,
    openFoodTranslations,
    openFoodCategoryTranslations,
    selectVenue(id) {
      contentTranslationGroup = "venue";
      contentTranslationIds.venue = id;
      $("translationSearch").value = "";
      renderTranslationKeys();
    },
    selectFoodType(name) {
      contentTranslationGroup = "food";
      foodTranslationSection = "food-types";
      foodTypeTranslationKey = ctx.R.foodTypes.includes(name)
        ? "ui:" + I.unitSource(name)
        : "ui:Food type: " + name;
      $("translationSearch").value = "";
      renderTranslationKeys();
    },
  };
})();
