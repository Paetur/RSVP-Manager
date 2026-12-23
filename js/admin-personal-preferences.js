(function () {
  "use strict";
  const fields = {
    language: "rsvp_interface_language",
    appearance: "rsvp_interface_appearance",
    showThemeToggle: "rsvp_interface_show_theme_toggle",
    showLanguageSelector: "rsvp_interface_show_language_selector",
    date: "rsvp_interface_date_format",
    time: "rsvp_interface_time_format",
    hover: "rsvp_interface_button_hover",
    grouped: "rsvp_invites_grouped",
    showText: "rsvp_invites_show_text",
    invitesProfiles: "rsvp_invites_profiles",
    photoProfiles: "rsvp_photo_profiles",
    shownFields: "rsvp_invites_shown_fields",
    twoRowColumns: "rsvp_invites_two_row_columns",
    narrowRows: "rsvp_invites_narrow_rows",
    wideRows: "rsvp_invites_wide_rows",
    overviewLayout: "rsvp_overview_layout",
  };
  const legacyOverviewGroups = [
    ["information", ["households", "food", "rsvp"]],
    ["invitation", ["invites", "services", "language"]],
  ];
  const legacyOverviewTabs = new Map(legacyOverviewGroups.flatMap(([tab, ids]) => ids.map(id => [id, tab])));
  const overviewSections = [
    ["Overview", ["invites", "rsvp", "food", "stay", "tasks"]],
    ["Breakdown", ["households", "language", "services"]],
  ];
  const defaultOverviewOrder = overviewSections.flatMap(([, ids]) => ids);
  const overviewSection = id => overviewSections.find(([, ids]) => ids.includes(id))?.[0];
  const invitesFields = Object.freeze([
    ["householdInfo", "Household info"],
    ["serviceInfo", "Contact"],
    ["delivery", "Invitation"],
    ["reply", "RSVP"],
    ["food", "Food"],
  ].map(field => Object.freeze(field)));
  const invitesColumnGroups = Object.freeze([
    ["serviceInfo", "Contact", ["serviceInfo"]],
    ["delivery", "Invitation", ["delivery"]],
    ["reply", "RSVP", ["reply"]],
    ["food", "Food", ["food"]],
  ].map(([key, label, members]) => Object.freeze([key, label, Object.freeze(members)])));
  const invitesRequiredFields = Object.freeze(["serviceInfo", "delivery"]);
  const defaultInvitesShownFields = Object.freeze(["serviceInfo", "delivery", "reply", "food"]);
  const defaultInvitesTwoRowColumns = Object.freeze(invitesColumnGroups.map(([key]) => key));
  const invitesDefaultsKey = "rsvp_invites_defaults";
  const inviteScreens = [
    ["phone", "Phone screen (below 512 px)", 2, "narrowRows"],
    ["tablet", "Tablet screen (512–1023 px)", 1, "narrowRows"],
    ["desktop", "Desktop screen (1024 px and wider)", 2, "wideRows"],
  ];
  const photoColumns = Object.freeze([
    ["thumb", "Thumb"],
    ["household", "Household", "Guest"],
    ["comments", "Comments"],
    ["dateTaken", "Date taken"],
    ["resolution", "Resolution", "Size"],
    ["storage", "Storage"],
    ["status", "Status"],
    ["action", "Action"],
  ].map(column => Object.freeze(column)));
  const photoColumnKeys = photoColumns.map(([key]) => key);
  const defaultPhotoProfiles = {
    phone: ["thumb", "household", "comments", "status", "action"],
    tablet: ["thumb", "household", "comments", "dateTaken", "storage", "status", "action"],
    desktop: photoColumnKeys,
  };
  const freshInvitesProfiles = {
    phone: { rows: 2, showActions: false, twoRowColumns: ["householdInfo", "delivery", "reply"], expandedFields: ["recipient"] },
    tablet: {
      rows: 2,
      showActions: false,
      showInlineActions: true,
      expandedFields: [],
    },
  };
  // Expanded rows keep their own saved contact toggle.
  const inviteExpandedFields = invitesFields.filter(([key]) => key !== "delivery" && key !== "food")
    .map(([key, label]) => [key === "serviceInfo" ? "recipient" : key, label]);
  const inviteSecondLines = {
    household: "Household info", delivery: "Format", reply: "Last sent / last visit",
  };
  const inviteFeatures = { food: false, accommodation: false };
  const portrait = matchMedia("(orientation: portrait)");
  portrait.addEventListener("change", () => { if (inviteScreen === "tablet") syncInviteScreen(); });
  const inviteGroupingChoices = [
    ["none", "Alphabetic", false],
    ["relational", "Relational", true],
    ["service", "Format", "service"],
  ];
  // Silently drop retired fields when reading a saved layout that used them.
  const inviteFieldKeys = new Set([...invitesFields.map(([key]) => key), "recipient", "lastSent", "replyInfo"]);
  const inviteColumnKeys = new Set(defaultInvitesTwoRowColumns);
  const controlIds = {
    language: "interfaceLanguage",
    appearance: "themePreference",
    date: "dateFormat",
    time: "timeFormat",
    hover: "buttonHover",
  };
  const dateFormats = ["system", "locale", "short", "dots", "iso"];
  const sampleDate = "2026-11-24";
  const deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const sampleDateBounds = { min: "0001-01-01", max: "9999-12-31" };
  const datePickerSelector = "input[type=date],input[type=datetime-local],input[type=time],input[data-clock-source]";
  let account = null,
    baseline = null,
    draft = null,
    invitesDefaults = null,
    busy = false,
    generation = 0,
    timePreference = "locale",
    overviewCards = new Map(),
    draggedOverviewId = null,
    inviteScreen = "phone",
    photoScreen = "phone";
  const T = (...args) => window.RSVP_I18N.t(...args);
  const element = (id) => document.getElementById(id);
  const form = () => element("personalPreferencesForm");
  const invitesForm = () => element("invitesAppearanceForm");
  const photoForm = () => element("photoAppearanceForm");
  const overviewForm = () => element("overviewAppearanceForm");
  const preferenceForms = () => [form(), invitesForm(), photoForm(), overviewForm()].filter(Boolean);
  const invitesKinds = ["grouped", "showText", "invitesProfiles"];
  const interfaceKinds = [...Object.keys(controlIds), "showThemeToggle", "showLanguageSelector"];
  const photoKinds = ["photoProfiles"];
  const overviewKinds = ["overviewLayout"];
  const kindsFor = node => {
    if (node === overviewForm()) return overviewKinds;
    if (node === photoForm()) return photoKinds;
    return node === invitesForm() ? invitesKinds : interfaceKinds;
  };
  const formFor = kind => {
    if (overviewKinds.includes(kind)) return overviewForm();
    if (photoKinds.includes(kind)) return photoForm();
    return invitesKinds.includes(kind) ? invitesForm() : form();
  };
  function valid(kind, value) {
    if (kind === "overviewLayout") return Array.isArray(value);
    if (kind === "invitesProfiles" || kind === "photoProfiles") return value && typeof value === "object" && !Array.isArray(value);
    if (kind === "shownFields") return Array.isArray(value) && new Set(value).size === value.length && value.every(key => inviteFieldKeys.has(key));
    if (kind === "twoRowColumns") return Array.isArray(value) && new Set(value).size === value.length && value.every(key => inviteColumnKeys.has(key));
    if (kind === "grouped") return typeof value === "boolean" || value === "service";
    if (kind === "showText" || kind === "showThemeToggle" || kind === "showLanguageSelector") return typeof value === "boolean";
    if (kind === "narrowRows" || kind === "wideRows") return value === 1 || value === 2;
    if (kind === "date") return dateFormats.includes(value);
    return kind === "language"
      ? window.RSVP_I18N.enabled(value)
      : (kind === "appearance"
          ? ["system", "light", "dark"]
          : kind === "hover" ? ["toolbar", "pencil", "create"] : ["locale", "12", "24"]
        ).includes(value);
  }
  function groupingMode(value) {
    return value === false ? "none" : value === "service" ? "service" : "relational";
  }
  function normalizeShownFields(value) {
    const selected = new Set([...(valid("shownFields", value) ? value : defaultInvitesShownFields), ...invitesRequiredFields]);
    return invitesFields.filter(([key]) => selected.has(key)).map(([key]) => key);
  }
  function inviteScreenFields(screen, rows) {
    if (rows === 1) return invitesFields;
    const columns = invitesColumnGroups.filter(([key]) => key !== "food");
    return screen === "phone" ? [["householdInfo", "Household info"], ...columns] : columns;
  }
  function inviteFieldRequired(screen, key) {
    return invitesRequiredFields.includes(key) && (screen !== "phone" || key === "delivery");
  }
  function normalizeInvitesProfiles(value, legacy = {}) {
    // Older saved layouts still use their original fallbacks for omitted fields.
    const fallbackProfiles = Object.keys(legacy).length ? {} : freshInvitesProfiles;
    const profiles = valid("invitesProfiles", value) ? value : fallbackProfiles;
    const legacyTwoRow = legacy.twoRowColumns;
    // Preserve the paired RSVP column of legacy profiles that selected Food.
    const twoRowFallback = legacyTwoRow?.includes("food") ? [...legacyTwoRow, "reply"] : legacyTwoRow;
    return Object.fromEntries(inviteScreens.map(([screen, , defaultRows, legacyRows]) => {
      const saved = profiles[screen];
      function shown(kind, rows, fallback) {
        // An explicitly saved Phone profile may opt into more fields than the compact default.
        const fields = Array.isArray(saved?.[kind]) ? saved[kind] :
          screen === "phone" ? fallback.filter(key => ["delivery", "reply", "food"].includes(key)) : fallback;
        // Recipient and Format used to be separate columns. Either opts into Contact.
        const selected = new Set(fields);
        if (selected.has("recipient")) selected.add("serviceInfo");
        return inviteScreenFields(screen, rows).flatMap(([key]) =>
          inviteFieldRequired(screen, key) || selected.has(key) ? [key] : []);
      }
      return [screen, {
        rows: valid(legacyRows, saved?.rows) ? saved.rows : legacy[legacyRows] ?? defaultRows,
        shownFields: shown("shownFields", 1, legacy.shownFields ?? defaultInvitesShownFields),
        twoRowColumns: shown("twoRowColumns", 2, twoRowFallback ?? defaultInvitesTwoRowColumns),
        // Keep the retired action switches in stored profiles for compatibility.
        showActions: typeof saved?.showActions === "boolean" ? saved.showActions : true,
        ...(screen === "tablet" ? { showInlineActions: saved?.showInlineActions === true } : {}),
        expandedFields: screen === "desktop" ? [] : inviteExpandedFields.flatMap(([key]) =>
          !Array.isArray(saved?.expandedFields) || saved.expandedFields.includes(key) ? [key] : []),
      }];
    }));
  }
  function normalizeOverviewLayout(value) {
    const saved = Array.isArray(value) ? value : [];
    const cards = new Map();
    const legacyGroups = new Map();
    const hasHouseholds = saved.some(item => item?.id === "households" && typeof item.shown === "boolean");
    for (const item of saved) {
      // Preserve the existing Households choice when both old cards were saved.
      const id = !hasHouseholds && item?.id === "guests" ? "households" : item?.id;
      if (defaultOverviewOrder.includes(id) && typeof item.shown === "boolean" && !cards.has(id)) {
        cards.set(id, { id, shown: item.shown });
        if (item.tab === "information" || item.tab === "invitation") legacyGroups.set(id, item.tab);
      }
    }
    const hasStay = cards.has("stay");
    const fallbackOrder = legacyGroups.size ? [...legacyOverviewTabs.keys(), ...defaultOverviewOrder] : defaultOverviewOrder;
    for (const id of fallbackOrder) if (!cards.has(id)) cards.set(id, { id, shown: true });
    const order = [...cards.values()];
    // Explicit group assignments identify an older layout. Read those cards in the
    // original visual order before partitioning the list. Keep visibility and
    // relative order within each section without writing back on page load.
    const previous = legacyGroups.size ? [
      ...legacyOverviewGroups.flatMap(([tab]) => order.filter(({ id }) =>
        legacyOverviewTabs.has(id) && (legacyGroups.get(id) || legacyOverviewTabs.get(id)) === tab)),
      ...order.filter(card => !legacyOverviewTabs.has(card.id)),
    ] : order;
    const layout = overviewSections.flatMap(([, ids]) => previous.filter(card => ids.includes(card.id)));
    if (!hasStay) {
      // Older accounts showed Accommodation after Food and tied it to Households.
      const [stay] = layout.splice(layout.findIndex(card => card.id === "stay"), 1);
      stay.shown = cards.get("households").shown;
      layout.splice(layout.findIndex(card => card.id === "food") + 1, 0, stay);
    }
    return layout;
  }
  function normalizePhotoProfiles(value) {
    // Earlier presets kept Guest and Size separate and displayed captions with Status.
    const separateFields = Object.values(value || {}).some(keys =>
      Array.isArray(keys) && (keys.includes("guest") || keys.includes("size")));
    return Object.fromEntries(Object.entries(defaultPhotoProfiles).map(([screen, defaults]) => {
      const saved = value?.[screen];
      const selected = new Set(Array.isArray(saved) ? saved : []);
      if (selected.has("guest")) selected.add("household");
      if (selected.has("size")) selected.add("resolution");
      if (separateFields && selected.has("status")) selected.add("comments");
      const columns = photoColumnKeys.filter(key => selected.has(key));
      return [screen, columns.length ? columns : defaults.slice()];
    }));
  }
  function copyValue(kind, value) {
    if (kind === "shownFields") return normalizeShownFields(value);
    if (kind === "overviewLayout") return normalizeOverviewLayout(value);
    if (kind === "invitesProfiles") return normalizeInvitesProfiles(value);
    if (kind === "photoProfiles") return normalizePhotoProfiles(value);
    if (kind === "twoRowColumns") {
      const selected = new Set([...(valid(kind, value) ? value : defaultInvitesTwoRowColumns), ...invitesRequiredFields]);
      return invitesColumnGroups.filter(([key]) => selected.has(key)).map(([key]) => key);
    }
    return value;
  }
  function copyPreferences(values) {
    return Object.fromEntries(Object.entries(values).map(([kind, value]) => [kind, copyValue(kind, value)]));
  }
  function sameValue(kind, a, b) {
    if (kind === "overviewLayout")
      return a.every(({ id, shown }, index) => id === b[index].id && shown === b[index].shown);
    if (kind === "invitesProfiles" || kind === "photoProfiles") return JSON.stringify(a) === JSON.stringify(b);
    return ["shownFields", "twoRowColumns"].includes(kind)
      ? a.length === b.length && a.every((value, index) => value === b[index])
      : a === b;
  }
  function preferences(user) {
    const metadata = user?.user_metadata || {};
    const values = Object.fromEntries(
      Object.keys(fields).filter(kind => !["invitesProfiles", "photoProfiles"].includes(kind)).map((kind) => {
        const value = metadata[fields[kind]];
        return [
          kind,
          valid(kind, value)
            ? copyValue(kind, value)
            : {
                language: window.RSVP_I18N.defaultLanguage,
                appearance: "system",
                showThemeToggle: true,
                showLanguageSelector: true,
                date: "system",
                time: "locale",
                hover: "toolbar",
                grouped: true,
                showText: true,
                shownFields: defaultInvitesShownFields.slice(),
                twoRowColumns: defaultInvitesTwoRowColumns.slice(),
                narrowRows: 1,
                wideRows: 2,
                overviewLayout: normalizeOverviewLayout(),
              }[kind],
        ];
      }),
    );
    const legacy = Object.fromEntries(
      ["shownFields", "twoRowColumns", "narrowRows", "wideRows"]
        .filter(kind => valid(kind, metadata[fields[kind]]))
        .map(kind => [kind, values[kind]]),
    );
    values.invitesProfiles = normalizeInvitesProfiles(metadata[fields.invitesProfiles], legacy);
    values.photoProfiles = normalizePhotoProfiles(metadata[fields.photoProfiles]);
    return values;
  }
  function copyInvitesAppearance(values) {
    return Object.fromEntries(invitesKinds.map(kind => [kind, copyValue(kind, values[kind])]));
  }
  function storedInvitesDefaults(user) {
    const defaults = user?.user_metadata?.[invitesDefaultsKey];
    return defaults && invitesKinds.every(kind => valid(kind, defaults[kind])) ? copyInvitesAppearance(defaults) : null;
  }
  function changes(kinds = Object.keys(fields)) {
    return baseline && draft
      ? Object.fromEntries(
          Object.entries(draft).filter(
            ([kind, value]) => kinds.includes(kind) && !sameValue(kind, value, baseline[kind]),
          ).map(([kind, value]) => [kind, copyValue(kind, value)]),
        )
      : {};
  }
  function hasUnsaved(kinds) {
    return Object.keys(changes(kinds)).length > 0;
  }
  function status(text = "", state = "", target = form()) {
    const node = target?.querySelector(".form-feedback[role=status]");
    if (!node) return;
    node.textContent = text;
    node.dataset.state = state;
    node.hidden = !text;
  }
  function updateControls() {
    for (const id of [
      ...Object.values(controlIds),
      "inviteShowText",
      "themeToggle",
      "showHeaderThemeToggle",
      "showHeaderLanguageSelector",
      "adminHeaderLanguage",
      "logout",
      "cancelPersonalPreferences",
      "cancelInvitesAppearance",
      "cancelPhotoAppearance",
      "cancelOverviewAppearance",
    ]) {
      const node = element(id);
      if (node) node.disabled = busy || !account;
    }
    const save = element("savePersonalPreferences");
    if (save) save.disabled = busy || !account || !hasUnsaved(interfaceKinds);
    const invitesSave = element("saveInvitesAppearance"), resetInvites = element("resetInvitesAppearance");
    if (invitesSave) invitesSave.disabled = busy || !account || !hasUnsaved(invitesKinds);
    if (resetInvites) resetInvites.disabled = busy || !invitesDefaults ||
      invitesKinds.every(kind => sameValue(kind, draft[kind], invitesDefaults[kind]));
    const photoSave = element("savePhotoAppearance"), resetPhotos = element("resetPhotoAppearance");
    if (photoSave) photoSave.disabled = busy || !account || !hasUnsaved(photoKinds);
    if (resetPhotos) resetPhotos.disabled = busy || !account || !draft ||
      sameValue("photoProfiles", draft.photoProfiles, defaultPhotoProfiles);
    const sample = element("interfaceSampleDate");
    if (sample) {
      sample.disabled = busy || !account;
      refreshDatePicker(sample);
    }
    const overviewSave = element("saveOverviewAppearance"), reset = element("resetOverviewAppearance");
    if (overviewSave) overviewSave.disabled = busy || !account || !hasUnsaved(overviewKinds);
    if (reset) reset.disabled = busy || !account || !draft ||
      sameValue("overviewLayout", draft.overviewLayout, normalizeOverviewLayout());
    for (const node of preferenceForms()) node.setAttribute("aria-busy", String(busy));
    for (const button of overviewForm()?.querySelectorAll("#overviewCardOrder button,#overviewCardOrder input") || [])
      button.disabled = busy || !account;
    for (const grip of overviewForm()?.querySelectorAll("[data-overview-grip]") || [])
      grip.draggable = !busy && !!account;
    for (const button of form()?.querySelectorAll("[data-preference-choice]") || []) button.disabled = busy || !account;
    for (const id of ["inviteGroupBy", "inviteRowsPreference", "inviteDefaultFields", "inviteExpandedPreferences", "photoDefaultFields"]) {
      const fieldset = element(id);
      if (fieldset) fieldset.disabled = busy || !account;
    }
    for (const tab of document.querySelectorAll("#inviteScreenTabs button,#photoScreenTabs button")) tab.disabled = busy || !account;
  }
  function renderDraft() {
    syncDateTimeControls();
    if (draft)
      for (const [kind, id] of Object.entries(controlIds)) {
        const node = element(id);
        if (node) node.value = draft[kind];
      }
    syncInviteGrouping();
    syncInviteScreen();
    syncPhotoScreen();
    const showToggle = element("showHeaderThemeToggle");
    if (showToggle) showToggle.checked = draft?.showThemeToggle ?? true;
    element("themeToggle")?.classList.toggle("hidden", !baseline?.showThemeToggle);
    const showLanguage = element("showHeaderLanguageSelector");
    if (showLanguage) showLanguage.checked = draft?.showLanguageSelector ?? true;
    element("adminHeaderLanguageControl")?.classList.toggle("hidden", !baseline?.showLanguageSelector);
    const showText = element("inviteShowText");
    if (showText) showText.checked = draft?.showText ?? true;
    renderOverviewLayout();
    updateControls();
    syncChoices();
    renderDateTimeExample();
  }
  function canMoveOverviewCard(id, target) {
    return !busy && !!account && id !== target && overviewSection(id) === overviewSection(target) && overviewCards.has(id) && overviewCards.has(target);
  }
  function moveOverviewCard(id, target, after) {
    if (!draft || !canMoveOverviewCard(id, target)) return;
    const layout = draft.overviewLayout;
    const moved = layout.find(card => card.id === id);
    const available = card => overviewCards.has(card.id);
    const eligible = layout.filter(card => available(card) && card.id !== id);
    eligible.splice(eligible.findIndex(card => card.id === target) + Number(after), 0, moved);
    // Keep permission-hidden cards in their slots while reordering visible settings.
    let next = 0;
    stage("overviewLayout", layout.map(card => available(card) ? eligible[next++] : card));
  }
  function clearOverviewDropHint(host) {
    host.querySelector("[data-overview-drop]")?.removeAttribute("data-overview-drop");
  }
  function showOverviewMoves(id, label, trigger, moves) {
    const key = "overview-card-reorder";
    if (busy || !account || window.RSVP_POPUPS.get(key)) return;
    const R = window.RSVP, ticket = generation;
    const focusSelector = '[data-overview-setting="' + id + '"] [data-overview-grip]:enabled';
    const dialog = window.RSVP_POPUPS.create(key, { class: "overview-appearance-popup" }, trigger);
    const heading = R.dom("h2", { id: key + "-heading" }, label);
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.addEventListener("close", () => {
      if (!trigger.isConnected) overviewForm()?.querySelector(focusSelector)?.focus({ preventScroll: true });
    });
    const actions = R.dom("div", { class: "form-actions" });
    for (const { caption, move } of moves) {
      const button = R.dom("button", { type: "button", class: "btn secondary" }, caption);
      button.addEventListener("click", () => {
        if (generation === ticket && trigger.isConnected) move();
        dialog.close();
      });
      actions.append(button);
    }
    const cancel = R.dom("button", { type: "button", class: "btn secondary" }, T("Cancel"));
    cancel.addEventListener("click", () => dialog.close());
    actions.append(cancel);
    dialog.append(heading, actions);
    element("adminApp").append(dialog);
    dialog.openInline();
  }
  function renderOverviewPreview(eligible) {
    const host = element("overviewLayoutPreview");
    if (!host) return;
    const R = window.RSVP;
    const shown = eligible.filter(card => card.shown).map(card => card.id);
    const showInvites = overviewCards.has("invites");
    const primary = shown.filter(id => !showInvites || overviewSection(id) === "Overview");
    const breakdown = shown.filter(id => !primary.includes(id));
    const positions = window.RSVP_ADMIN_OVERVIEW.progressLayout(primary);
    const grid = R.dom("div", { class: "overview-preview-grid" });
    // Keep the original order for the phone layout. Only desktop pairs share a column.
    for (const id of primary) {
      const card = window.RSVP_ADMIN_STATISTICS.previewCard(R, T, id, overviewCards.get(id), showInvites);
      Object.assign(card.dataset, positions.get(id));
      grid.append(card);
    }
    host.replaceChildren();
    if (primary.length) host.append(grid);
    // Delivery, RSVP and food details can keep Breakdown available on their own.
    if (breakdown.length || (showInvites && primary.some(id => ["invites", "rsvp", "food"].includes(id)))) {
      const details = R.dom("div", { class: "overview-preview-breakdown" });
      details.append(R.dom("strong", {}, T("Breakdown")));
      for (const id of breakdown) {
        const item = R.dom("span", {}, overviewCards.get(id));
        item.dataset.previewBreakdown = id;
        details.append(item);
      }
      host.append(details);
    }
    if (!shown.length) host.append(R.dom("span", { class: "muted" }, T("interface.messages.hidden_status")));
  }
  function renderOverviewLayout() {
    const host = element("overviewCardOrder");
    if (!host) return;
    host.closest("[data-settings-card]").hidden = !overviewCards.size;
    const active = document.activeElement, activeRow = active?.closest("[data-overview-setting]");
    const activeId = host.contains(activeRow) ? activeRow.dataset.overviewSetting : null;
    const activeGrip = active?.hasAttribute("data-overview-grip");
    const R = window.RSVP;
    const layout = draft?.overviewLayout || normalizeOverviewLayout();
    const eligible = layout.filter(card => overviewCards.has(card.id));
    renderOverviewPreview(eligible);
    draggedOverviewId = null;
    host.replaceChildren();
    for (const [index, { id, shown }] of eligible.entries()) {
      const section = overviewSection(id);
      if (!index || (overviewCards.has("invites") && section !== overviewSection(eligible[index - 1]?.id))) {
        const heading = R.dom("li", { class: "overview-setting-heading" });
        heading.append(R.dom("h3", {}, T(overviewCards.has("invites") ? section : "Overview")));
        host.append(heading);
      }
      const label = overviewCards.get(id);
      const row = R.dom("li", { class: "overview-card-setting" });
      const cardLabel = R.dom("label", { class: "overview-card-label" }, label);
      cardLabel.htmlFor = "overviewShown-" + id;
      row.dataset.overviewSetting = id;
      const gripTitle = T("Drag to reorder") + " · " + label;
      const grip = R.dom("button", { type: "button", class: "overview-card-grip", title: gripTitle }, "⠿");
      grip.dataset.overviewGrip = "";
      grip.setAttribute("aria-label", gripTitle);
      grip.setAttribute("aria-haspopup", "dialog");
      grip.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown");
      grip.draggable = !busy && !!account;
      const moves = [];
      for (const [key, offset, caption] of [["ArrowUp", -1, "Move up"], ["ArrowDown", 1, "Move down"]]) {
        const neighbor = eligible[index + offset];
        if (!neighbor || section !== overviewSection(neighbor.id)) continue;
        moves.push({
          key,
          caption: T(caption),
          move: () => moveOverviewCard(id, neighbor.id, offset > 0),
        });
      }
      grip.addEventListener("click", () => showOverviewMoves(id, label, grip, moves));
      grip.addEventListener("keydown", event => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        moves.find(({ key }) => key === event.key)?.move();
      });
      grip.addEventListener("dragstart", event => {
        draggedOverviewId = id;
        event.dataTransfer.setData("text/plain", id);
        event.dataTransfer.effectAllowed = "move";
      });
      grip.addEventListener("dragend", () => {
        draggedOverviewId = null;
        clearOverviewDropHint(host);
      });
      const afterPointer = event => {
        const box = row.getBoundingClientRect();
        return event.clientY >= box.top + box.height / 2;
      };
      row.addEventListener("dragover", event => {
        clearOverviewDropHint(host);
        if (!canMoveOverviewCard(draggedOverviewId, id)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        row.dataset.overviewDrop = afterPointer(event) ? "after" : "before";
      });
      row.addEventListener("dragleave", event => {
        if (!(event.relatedTarget instanceof Node) || !row.contains(event.relatedTarget))
          row.removeAttribute("data-overview-drop");
      });
      row.addEventListener("drop", event => {
        if (!draggedOverviewId) return;
        event.preventDefault();
        const source = draggedOverviewId;
        draggedOverviewId = null;
        clearOverviewDropHint(host);
        moveOverviewCard(source, id, afterPointer(event));
      });
      const choice = R.dom("label", { class: "checkbox-label overview-card-visibility" });
      const input = R.dom("input", { type: "checkbox" });
      input.id = cardLabel.htmlFor;
      input.checked = shown;
      input.disabled = busy || !account;
      input.setAttribute("aria-label", label + " · " + T("Shown"));
      input.addEventListener("change", () => stage("overviewLayout", layout.map(card =>
        card.id === id ? { ...card, shown: input.checked } : card)));
      choice.append(input);
      if (moves.length) row.append(grip);
      row.append(cardLabel, choice);
      host.append(row);
    }
    const replacement = activeId && host.querySelector('[data-overview-setting="' + activeId + '"]');
    replacement?.querySelector(activeGrip ? "[data-overview-grip]:enabled" : "input:enabled")?.focus({ preventScroll: true });
  }
  function setOverviewCards(cards) {
    const available = new Map(cards.filter(({ id }) => defaultOverviewOrder.includes(id)).map(({ id, label }) => [id, label]));
    if (available.size === overviewCards.size && [...available].every(([id, label]) => overviewCards.get(id) === label)) return;
    overviewCards = available;
    renderOverviewLayout();
    updateControls();
  }
  function syncInviteGrouping() {
    const host = element("inviteGroupBy");
    if (!host) return;
    for (const [key, label, value] of inviteGroupingChoices) {
      let input = host.querySelector('[data-invite-grouping="' + key + '"]');
      if (!input) {
        const option = window.RSVP.dom("label", { class: "checkbox-label" });
        input = window.RSVP.dom("input", { type: "radio", name: "inviteGrouping", value: key });
        input.dataset.inviteGrouping = key;
        input.addEventListener("change", () => {
          if (input.checked && !stage("grouped", value)) renderDraft();
        });
        option.append(input, window.RSVP.dom("span"));
        host.append(option);
      }
      input.nextElementSibling.textContent = T(label);
      input.checked = input.value === groupingMode(draft?.grouped);
    }
  }
  function syncFieldCheckboxes(host, dataset, choices) {
    const R = window.RSVP;
    const signature = choices.map(([key]) => key).join(" ");
    if (host.dataset.fields !== signature) {
      host.replaceChildren(...choices.map(([key]) => {
        const label = R.dom("label", { class: "checkbox-label" });
        const input = R.dom("input", { type: "checkbox", value: key });
        input.dataset[dataset] = key;
        label.append(input, R.dom("span", { class: "invite-default-pair-label" }));
        return label;
      }));
      host.dataset.fields = signature;
    }
    choices.forEach(([, label, checked, fixed, secondary], index) => {
      const [input, text] = host.children[index].children;
      input.checked = checked;
      input.disabled = fixed;
      text.replaceChildren(R.dom("span", {}, T(label)));
      if (secondary) {
        const lines = Array.isArray(secondary) ? secondary : [secondary];
        text.append(R.dom("small", { class: "muted" }, lines.map(line => T(line)).join(" → ")));
      }
    });
  }
  function renderInviteAppearanceSample(profile, visible) {
    const R = window.RSVP;
    const sample = element("inviteAppearanceSample");
    sample.dataset.screen = inviteScreen;
    sample.dataset.rows = String(profile.rows);
    const paired = profile.rows === 2;
    const rows = R.dom("div", { class: "invite-appearance-sample-grid" });
    const extras = R.dom("div", { class: "invite-appearance-sample-grid invite-appearance-sample-extras" });
    const expanded = R.dom("dl", { class: "invite-appearance-sample-facts" });
    const names = new Map([["household", "Household"], ...invitesFields, ...inviteExpandedFields, ["accommodation", "Accommodation"]]);
    const compact = inviteScreen === "phone" || inviteScreen === "tablet" && portrait.matches;
    const answers = [];
    if (inviteFeatures.food && (paired || visible.includes("food"))) answers.push("food");
    if (inviteFeatures.accommodation) answers.push("accommodation");
    const previewValues = {
      household: "Linden",
      householdInfo: T("interface.messages.count_guests", { count: 3 }) + " · EN",
      recipient: "Alex Linden",
      serviceInfo: "Alex Linden",
      delivery: T("Ready"),
      reply: T("No reply"),
      food: T("Pending"),
      accommodation: T("Pending"),
    };
    const secondary = paired ? {
      household: inviteScreen !== "phone" || visible.includes("householdInfo") ? previewValues.householdInfo : "",
      delivery: T("Photo & Text"),
    } : {};
    for (const key of ["household", ...visible.filter(key => key !== "food"), ...(compact ? [] : answers)]) {
      if (paired && key === "householdInfo") continue;
      const cell = R.dom("div", { class: "invite-appearance-sample-field" });
      cell.dataset.inviteSampleField = key;
      cell.append(R.dom("strong", {}, T(names.get(key))));
      if (key === "delivery") {
        const chips = R.dom("span", { class: "invite-appearance-sample-chips" });
        if (!paired) chips.title = T("Photo & Text");
        chips.append(R.dom("span", { class: "invite-copy-pill" }, previewValues.delivery));
        if (draft?.showText ?? true) chips.append(R.dom("span", { class: "invite-copy-pill" }, T("Text")));
        cell.append(chips);
      } else if (key === "serviceInfo") cell.append(R.dom("span", { class: "invite-copy-pill" }, previewValues[key]));
      else cell.append(R.dom("span", {}, previewValues[key]));
      if (secondary[key]) cell.append(R.dom("small", { class: "muted" }, secondary[key]));
      const parent = inviteScreen === "phone" && !["household", "delivery", "reply"].includes(key) ? extras : rows;
      parent.append(cell);
    }
    for (const key of [...profile.expandedFields, ...(compact ? answers : [])]) {
      expanded.append(R.dom("dt", {}, T(names.get(key))), R.dom("dd", {}, previewValues[key]));
    }
    const expandedActions = R.dom("div", { class: "invite-appearance-sample-actions" });
    expandedActions.dataset.inviteSampleActions = "";
    for (const label of ["Household", "Invitation", "RSVP", "Preview"])
      expandedActions.append(R.dom("span", { class: "invite-copy-pill" }, T(label)));
    const grouping = { relational: "Family", service: "Photo & Text" }[groupingMode(draft?.grouped)];
    const grouped = grouping ? R.dom("div", { class: "invite-appearance-sample-group" }, T(grouping)) : null;
    const sampleRow = element("inviteAppearanceSampleRow");
    sampleRow.replaceChildren(...(grouped ? [grouped, rows] : [rows]));
    if (extras.childElementCount) sampleRow.append(extras);
    const expandedContent = element("inviteAppearanceSampleFields");
    expandedContent.replaceChildren(expandedActions);
    if (expanded.childElementCount) expandedContent.append(expanded);
  }
  function syncScreenTabs(tabs, key, screen, range) {
    for (const tab of tabs.querySelectorAll("button")) {
      const active = tab.dataset[key] === screen;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active) element(tab.getAttribute("aria-controls")).setAttribute("aria-labelledby", tab.id);
    }
    const [, widthLabel] = inviteScreens.find(([name]) => name === screen);
    element(range).textContent = T(widthLabel);
  }
  function syncInviteScreen() {
    const tabs = element("inviteScreenTabs");
    if (!tabs) return;
    const profile = draft?.invitesProfiles[inviteScreen] || normalizeInvitesProfiles()[inviteScreen];
    syncScreenTabs(tabs, "inviteScreen", inviteScreen, "inviteScreenRange");
    for (const input of element("inviteRowsPreference").querySelectorAll("input")) {
      input.checked = Number(input.value) === profile.rows;
    }
    const columns = profile.rows === 2;
    const visible = columns ? profile.twoRowColumns : profile.shownFields;
    const choices = inviteScreenFields(inviteScreen, profile.rows).map(([key, label]) => [
      key, label, visible.includes(key), inviteFieldRequired(inviteScreen, key), columns && inviteSecondLines[key],
    ]);
    choices.unshift(["household", "Household", true, true, columns && inviteScreen !== "phone" && inviteSecondLines.household]);
    syncFieldCheckboxes(element("inviteShownFieldChoices"), "inviteDefaultField", choices);
    element("inviteExpandedPreferences").hidden = inviteScreen === "desktop";
    const expanded = inviteExpandedFields.map(([key, label]) => [key, label, profile.expandedFields.includes(key), false]);
    syncFieldCheckboxes(element("inviteExpandedFieldChoices"), "inviteExpandedField", expanded);
    renderInviteAppearanceSample(profile, visible);
  }
  function syncPhotoScreen() {
    const tabs = element("photoScreenTabs");
    if (!tabs) return;
    const visible = draft?.photoProfiles[photoScreen] ?? defaultPhotoProfiles[photoScreen];
    syncScreenTabs(tabs, "photoScreen", photoScreen, "photoScreenRange");
    const choices = photoColumns.map(([key, label, secondary]) => {
      const checked = visible.includes(key);
      return [key, label, checked, checked && visible.length === 1, secondary];
    });
    syncFieldCheckboxes(element("photoColumnChoices"), "photoColumn", choices);
  }
  function setInviteFeatures(food, accommodation) {
    if (inviteFeatures.food === food && inviteFeatures.accommodation === accommodation) return;
    Object.assign(inviteFeatures, { food, accommodation });
    syncInviteScreen();
  }
  function stageInviteScreen(patch) {
    const profiles = draft?.invitesProfiles;
    if (!profiles || !stage("invitesProfiles", { ...profiles, [inviteScreen]: { ...profiles[inviteScreen], ...patch } })) {
      syncInviteScreen();
    }
  }
  function stageInviteField(input, key, kind) {
    const selected = new Set(draft?.invitesProfiles[inviteScreen][kind]);
    if (input.checked) selected.add(key);
    else selected.delete(key);
    stageInviteScreen({ [kind]: [...selected] });
  }
  function displayTimeFormat(value) {
    // Existing accounts store "locale" for automatic time, independently
    // of "locale" in the date setting (which means interface language).
    return value === "locale" ? "system" : value;
  }
  function formatDate(value, language, timezone, options = {}) {
    return window.RSVP.formatDate(value, language || window.RSVP_I18N.language, timezone, {
      ...options,
      dateFormat: baseline?.date || "system",
      timeFormat: displayTimeFormat(timePreference),
    });
  }
  function formatClock(value, language) {
    return window.RSVP.formatClock(value, language || window.RSVP_I18N.language, displayTimeFormat(timePreference));
  }
  function dateTimeExample(values = baseline, day = sampleDate) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || day < sampleDateBounds.min || day > sampleDateBounds.max)
      return "";
    const instant = new Date(day + "T18:30:00Z");
    if (!Number.isFinite(instant.getTime()) || !instant.toISOString().startsWith(day + "T")) return "";
    return window.RSVP.formatDate(instant, values?.language || window.RSVP_I18N.language, "UTC", {
      dateFormat: values?.date || "system",
      timeFormat: displayTimeFormat(values?.time || "locale"),
      separator: " · ",
    });
  }
  function renderDateTimeExample() {
    const output = element("interfaceLiveExample");
    if (output) output.textContent = dateTimeExample(draft, element("interfaceSampleDate").value);
  }
  function syncDateTimeControls() {
    const date = element("dateFormat");
    if (date) {
      for (const option of date.options) {
        const format = option.value;
        const example = window.RSVP.formatDate(sampleDate, window.RSVP_I18N.language, "UTC", { dateFormat: format });
        option.textContent = format === "system" ? T("System default") + " (" + example + ")"
          : format === "locale" ? T("Language default") : example;
      }
    }
    const time = element("timeFormat");
    if (time)
      for (const option of time.options) option.textContent = option.value === "locale"
        ? T("System default") + " (" + window.RSVP.formatClock("18:30", undefined, "system") + ")"
        : T({ 12: "12-hour (AM/PM)", 24: "24-hour" }[option.value]);
    const sample = element("interfaceSampleDate");
    if (sample) sample.previousElementSibling.textContent = T("Sample date");
    const example = element("interfaceLiveExample");
    if (example) example.previousElementSibling.textContent = T("Example");
  }
  function mountDateTimeControls() {
    const R = window.RSVP;
    const host = element("interfaceDateHost");
    if (host) {
      const select = R.dom("select", { id: "dateFormat" });
      for (const value of dateFormats) select.append(R.dom("option", { value }));
      select.addEventListener("change", () => stage("date", select.value));
      const label = R.dom("label", {}, T("Date format"));
      label.append(select);
      host.append(label);
    }
    const example = element("interfaceDateExample");
    if (example) {
      const input = R.dom("input", { id: "interfaceSampleDate", type: "date", ...sampleDateBounds });
      const label = R.dom("label");
      const result = R.dom("div");
      const output = R.dom("output", { id: "interfaceLiveExample", for: "dateFormat timeFormat interfaceSampleDate" });
      input.value = sampleDate;
      label.append(R.dom("span"), input);
      result.append(R.dom("span"), output);
      example.append(label, result);
    }
    syncDateTimeControls();
    renderDateTimeExample();
  }
  // Keep canonical values in the original fields. Native date inputs choose
  // their own display order, so only use them behind the calendar buttons.
  const clockEditors = new WeakMap();
  const datePatterns = new Map();
  const devicePatterns = new Map();
  // Read the order and separators from the same formatter used for labels.
  // The calendar and database still exchange Gregorian ISO values.
  function devicePattern(style) {
    if (devicePatterns.has(style)) return devicePatterns.get(style);
    const formatter = window.RSVP.systemDateTimeFormatter(style);
    const sample = hour => formatter.formatToParts(new Date(sampleDate + "T" + hour + ":30:15Z"));
    const parts = sample("18");
    const order = parts.filter(p => p.type !== "literal").map(p => p.type);
    const periods = order.includes("dayPeriod")
      ? ["06", "18"].map(hour => sample(hour).find(p => p.type === "dayPeriod").value) : [];
    const symbols = { day: "DD", month: "MM", year: "YYYY", hour: "HH", minute: "MM", second: "SS", dayPeriod: periods.join("/") };
    const placeholder = parts.map(p => symbols[p.type] || p.value).join("");
    const digits = Array.from(new Intl.NumberFormat(undefined, { useGrouping: false }).format(9876543210)).reverse();
    const literals = parts.filter(p => p.type === "literal").map(p => p.value.trim()).filter(Boolean);
    function normalize(text) {
      if (digits[0] !== "0") text = text.replace(/\p{Nd}/gu, digit => digits.includes(digit) ? digits.indexOf(digit) : digit);
      for (const literal of literals) text = text.replaceAll(literal, " ");
      return text.replace(/[\u061c\u200e\u200f]/g, "").trim();
    }
    const pattern = { formatter, order, periods, placeholder, normalize };
    devicePatterns.set(style, pattern);
    return pattern;
  }
  function datePattern(format, language, dateStyle = "long") {
    const key = language + ":" + format + ":" + dateStyle;
    if (datePatterns.has(key)) return datePatterns.get(key);
    const system = format === "system" ? devicePattern("date") : null;
    const numeric = system !== null || format === "dots" || format === "iso";
    const months = new Map();
    const display = iso => {
      if (!iso) return "";
      if (format === "iso") return iso;
      if (format === "dots") return iso.split("-").reverse().join(".");
      return window.RSVP.formatDate(iso, language, "UTC", { dateFormat: format, dateStyle });
    };
    const monthKey = text => text.toLowerCase().replace(/[.\s]/g, "");
    if (!numeric) {
      for (let i = 1; i <= 12; i++) {
        const month = String(i).padStart(2, "0");
        const word = display("2026-" + month + "-24").replace(/[0-9]/g, "");
        months.set(monthKey(word), month);
      }
    }
    function parse(text) {
      const value = text.trim();
      if (!value) return "";
      let day, month, year;
      const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
      const compact = /^\d{8}$/.test(value);
      if (iso) [, year, month, day] = iso;
      else if (system) {
        const normalized = system.normalize(value);
        const packed = /^\d{8}$/.test(normalized);
        const fields = packed ? [] : normalized.split(/[. /-]+/);
        if (!packed && fields.length !== 3) return null;
        const values = {};
        let offset = 0;
        for (const part of system.order) {
          const width = part === "year" ? 4 : 2;
          values[part] = packed ? normalized.slice(offset, offset + width) : fields.shift();
          offset += width;
        }
        ({ day, month, year } = values);
        if (!/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(month) || !/^\d{1,2}$/.test(day)) return null;
      } else if (compact && format === "iso") [year, month, day] = [value.slice(0, 4), value.slice(4, 6), value.slice(6)];
      else if (compact) [day, month, year] = [value.slice(0, 2), value.slice(2, 4), value.slice(4)];
      else {
        const parts = /^(\d{1,2})[. /-]+(\d{1,2}|\p{L}+)[. /-]+(\d{4})$/u.exec(value);
        if (!parts) return null;
        [, day, month, year] = parts;
        if (!/^\d+$/.test(month)) month = months.get(monthKey(month));
      }
      if (!month || year === "0000") return null;
      const date = year + "-" + month.padStart(2, "0") + "-" + day.padStart(2, "0");
      const check = new Date(date + "T00:00:00Z");
      return Number.isFinite(check.getTime()) && check.toISOString().startsWith(date + "T") ? date : null;
    }
    const placeholder = system?.placeholder || (format === "iso" ? "YYYY-MM-DD" : format === "dots" ? "DD.MM.YYYY" : "DD/MM/YYYY");
    const pattern = { display, parse, numeric, placeholder };
    datePatterns.set(key, pattern);
    return pattern;
  }

  function displayClock(time, mode, seconds) {
    if (!time) return "";
    if (mode === "locale") return devicePattern(seconds ? "medium" : "short").formatter.format(new Date("2000-01-01T" + time + "Z"));
    const [hh, mm, ss = "00"] = time.split(":");
    const hour = Number(hh);
    const suffix = seconds ? ":" + ss : "";
    return mode === "24" ? hh + ":" + mm + suffix
      : String(hour % 12 || 12) + ":" + mm + suffix + (hour < 12 ? " AM" : " PM");
  }
  function typedClock(value, mode, seconds) {
    let text = value.trim();
    if (!text) return "";
    if (mode === "locale") {
      const system = devicePattern(seconds ? "medium" : "short");
      // Some regions put the day period before the time. Also accept a
      // pasted 24-hour wall time and normalize it on blur.
      const period = system.periods.findIndex(p => text.toLowerCase().includes(p.toLowerCase()));
      if (period >= 0) text = text.toLowerCase().replace(system.periods[period].toLowerCase(), "");
      text = system.normalize(text).replace(/\s+/g, ":");
      if (period >= 0) text += period ? " PM" : " AM";
      mode = period >= 0 || /[ap]m$/i.test(text) ? "12" : "24";
    }
    const match = mode === "24"
      ? /^([01]?\d|2[0-3]):?([0-5]\d)(?::?([0-5]\d))?$/.exec(text)
      : /^(0?[1-9]|1[0-2]):([0-5]\d)(?::([0-5]\d))?\s*(am|pm)$/i.exec(text);
    if (!match || (!seconds && match[3])) return null;
    const hour = mode === "24" ? Number(match[1]) : Number(match[1]) % 12 + (match[4].toLowerCase() === "pm" ? 12 : 0);
    return String(hour).padStart(2, "0") + ":" + match[2] + (seconds ? ":" + (match[3] || "00") : "");
  }
  function mountPicker(input) {
    const label = input.closest("label");
    if (!label?.parentNode) return;
    const R = window.RSVP, type = input.type, required = input.required;
    const sample = input.id === "interfaceSampleDate";
    const hasDate = type !== "time", hasClock = type !== "date";
    const seconds = input.step === "1";
    const context = input.getAttribute("aria-label") || label.textContent.trim();
    const stored = input.value;
    input.dataset.clockSource = type;
    input.type = "hidden";
    input.required = false;
    input.removeAttribute("aria-label");
    input.value = stored;
    let entry, calendar, clock, dates, mode;
    if (hasDate) {
      const field = R.dom("span", { class: "admin-date-field" });
      entry = R.dom("input", { type: "text" });
      entry.autocomplete = "off";
      entry.dataset.dateEntry = "";
      entry.dataset.clockPart = "date";
      entry.spellcheck = false;
      const icon = R.dom("span", { class: "log-date-calendar" });
      calendar = R.dom("input", { type: "date", ...sampleDateBounds });
      calendar.dataset.clockPart = "calendar";
      icon.append(calendar);
      field.append(entry, icon);
      input.after(field);
      for (const event of ["click", "keydown"]) calendar.addEventListener(event, e => {
        if (event === "keydown" && !["Enter", " "].includes(e.key)) return;
        try {
          if (!calendar.showPicker) return;
          calendar.showPicker();
          e.preventDefault();
        } catch { /* Leave the native picker available on touch devices. */ }
      });
    }
    if (hasClock) {
      clock = R.dom("input", { type: "text" });
      clock.dataset.clockPart = "time";
      clock.autocomplete = "off";
      if (hasDate) {
        const wrapper = R.dom("div", { class: "admin-fixed-clock admin-fixed-clock-datetime" });
        label.before(wrapper);
        wrapper.append(label, clock);
      } else label.append(clock);
    }
    function validity(day, time) {
      if (entry) {
        entry.required = required || Boolean(clock?.value);
        entry.setCustomValidity(day === null ? T("Invalid date and time.") : "");
      }
      if (clock) {
        clock.required = required || Boolean(entry?.value);
        clock.setCustomValidity(time === null ? T("Invalid date and time.") : "");
      }
    }
    function sync() {
      const [day, time] = hasDate ? input.value.split("T") : ["", input.value];
      const name = sample ? T("Sample date") : T(context);
      if (entry) {
        const preference = sample ? draft : baseline;
        dates = datePattern(preference?.date || "system", preference?.language || window.RSVP_I18N.language);
        entry.setAttribute("aria-label", name);
        entry.placeholder = dates.placeholder;
        entry.inputMode = dates.numeric ? "numeric" : "text";
        calendar.setAttribute("aria-label", T("interface.messages.log_date_calendar", { field: name }));
        entry.disabled = calendar.disabled = input.disabled;
        calendar.value = day;
        entry.value = dates.display(day);
      }
      if (clock) {
        mode = timePreference;
        clock.setAttribute("aria-label", hasDate ? name + " · " + T("Event time") : name);
        const system = mode === "locale" ? devicePattern(seconds ? "medium" : "short") : null;
        clock.inputMode = mode === "24" || system?.periods.length === 0 ? "numeric" : "text";
        clock.placeholder = system?.placeholder || "HH:MM" + (seconds ? ":SS" : "") + (mode === "12" ? " AM/PM" : "");
        clock.disabled = input.disabled;
        clock.value = displayClock(time, mode, seconds);
      }
      validity(day, time);
    }
    function update(event) {
      const picked = event.target === calendar;
      const day = !entry ? "" : picked ? calendar.value : dates.parse(entry.value);
      const time = clock ? typedClock(clock.value, mode, seconds) : "";
      validity(day, time);
      if (picked || (event.target === entry && event.type === "change" && day)) {
        entry.value = dates.display(day);
      }
      if (event.target === entry && calendar.value !== (day || "")) calendar.value = day || "";
      if (event.target === clock && event.type === "change" && time) clock.value = displayClock(time, mode, seconds);
      const value = type === "date" ? day : type === "time" ? time : day && time ? day + "T" + time : "";
      const original = input.dataset.cleanOriginal;
      input.value = value && !seconds && hasClock && value === original?.slice(0, hasDate ? 16 : 5) ? original : value || "";
      if (sample) renderDateTimeExample();
    }
    for (const part of [clock, entry, calendar].filter(Boolean)) {
      part.addEventListener("input", update);
      part.addEventListener("change", update);
    }
    clockEditors.set(input, sync);
    return sync;
  }
  function formatPicker(input) {
    if (!input.matches(datePickerSelector)) return null;
    const value = input.value;
    if (!value) return "";
    const type = input.dataset.clockSource || input.type;
    if (type === "time") return formatClock(value);
    // A native datetime-local value is already the requested wall time.
    const date = type === "datetime-local" ? value + "Z" : value;
    if (!/^\d{4}-/.test(date) || !Number.isFinite(Date.parse(date))) return value;
    return formatDate(date, undefined, "UTC");
  }
  function refreshDatePicker(input) {
    if (!input.matches?.(datePickerSelector) || input.hasAttribute("data-clock-part")) return;
    const sync = clockEditors.get(input) || mountPicker(input);
    sync?.();
  }
  function refreshDatePickers(root = document) {
    for (const input of root.querySelectorAll(datePickerSelector)) refreshDatePicker(input);
  }
  function syncChoices() {
    if (!form()) return;
    for (const [kind, id] of Object.entries(controlIds)) {
      const select = element(id); if (!select?.options) continue;
      let group = form().querySelector('[data-preference-choices="' + kind + '"]');
      if (!group) {
        const R = window.RSVP;
        group = R.dom("fieldset", { class: "interface-choice-group" }); group.dataset.preferenceChoices = kind;
        group.append(R.dom("legend"));
        select.closest("label").after(group); select.closest("label").hidden = true; select.closest("label").classList.add("hidden");
      }
      group.querySelector("legend").textContent = T({
        language: "Language", appearance: "Theme", date: "Date format", time: "Time format", hover: "Button hover appearance",
      }[kind]);
      const choices = [...select.options].map((option, index) =>
        [option.value, kind === "hover" ? T("Choice " + (index + 1)) : option.text]);
      const signature = JSON.stringify(choices);
      if (group.dataset.options !== signature) {
        group.querySelectorAll("button").forEach(n => n.remove()); group.dataset.options = signature;
        choices.forEach(([value, label]) => {
          const button = window.RSVP.dom("button", { type: "button", class: "btn secondary interface-choice" }, label);
          button.dataset.preferenceChoice = value;
          if (kind === "hover") { button.classList.add("hover-choice"); button.dataset.hoverChoice = value; }
          button.addEventListener("click", () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); }); group.append(button);
        });
        if (kind === "appearance") group.append(element("showHeaderThemeToggle").closest("label"));
        if (kind === "language") group.append(element("showHeaderLanguageSelector").closest("label"));
      }
      for (const button of group.querySelectorAll("button")) { button.setAttribute("aria-pressed", String(button.dataset.preferenceChoice === select.value)); button.disabled = busy || !account; }
    }
  }
  async function apply(values, ticket) {
    await window.RSVP_I18N.setLanguage(values.language);
    if (ticket !== generation) return;
    window.RSVP_THEME.setAdminPreference(values.appearance);
    document.documentElement.dataset.buttonHover = values.hover;
    window.RSVP_ADMIN_LOG_DATES?.refresh();
    timePreference = values.time;
    try {
      localStorage.setItem("rsvp-time-format", timePreference);
    } catch (_) {}
  }
  function updateDraft(target) {
    status("", "", target);
    if (target) {
      if (hasUnsaved(kindsFor(target))) target.dispatchEvent(new Event("input", { bubbles: true }));
      else window.RSVP_I18N.markClean(target);
    }
    renderDraft();
  }
  function stage(kind, value) {
    if (busy || !account || !Object.hasOwn(fields, kind) || !valid(kind, value))
      return false;
    draft[kind] = copyValue(kind, value);
    updateDraft(formFor(kind));
    return true;
  }
  function mergeInvitesProfileChanges(current, next) {
    const profiles = preferences(current).invitesProfiles;
    for (const [screen, profile] of Object.entries(next)) {
      for (const [key, value] of Object.entries(profile)) {
        if (JSON.stringify(value) !== JSON.stringify(baseline.invitesProfiles[screen][key]))
          profiles[screen][key] = value;
      }
    }
    return profiles;
  }
  async function commit(patch) {
    if (busy || !account || !Object.keys(patch).length) return false;
    const ticket = generation,
      id = account.id,
      target = formFor(Object.keys(patch)[0]);
    const savingInvites = invitesKinds.some(kind => Object.hasOwn(patch, kind));
    busy = true;
    updateControls();
    status(T("Saving…"), "saving", target);
    try {
      const db = window.RSVP.getClient();
      const current = await db.auth.getUser();
      if (current.error) throw current.error;
      if (ticket !== generation) return false;
      if (current.data?.user?.id !== id) throw new Error("Account changed");
      if (Object.hasOwn(patch, "invitesProfiles"))
        patch = { ...patch, invitesProfiles: mergeInvitesProfileChanges(current.data.user, patch.invitesProfiles) };
      if (Object.hasOwn(patch, "photoProfiles")) {
        const photoProfiles = normalizePhotoProfiles(current.data.user.user_metadata?.[fields.photoProfiles]);
        for (const [screen, columns] of Object.entries(patch.photoProfiles))
          if (JSON.stringify(columns) !== JSON.stringify(baseline.photoProfiles[screen])) photoProfiles[screen] = columns;
        patch = { ...patch, photoProfiles };
      }
      // Only changed preference fields are patched; unrelated metadata and
      // preferences changed on another device are not overwritten.
      const data = Object.fromEntries(Object.entries(patch).map(([kind, value]) => [fields[kind], copyValue(kind, value)]));
      const savedDefaults = savingInvites ? storedInvitesDefaults(current.data.user) : null;
      // Keep the original saved appearance before the first change. Opening or resetting the form performs no write.
      if (savingInvites && !savedDefaults) data[invitesDefaultsKey] = invitesDefaults;
      const result = await db.auth.updateUser({ data });
      if (result.error) throw result.error;
      if (ticket !== generation) return false;
      if (result.data?.user?.id !== id) throw new Error("Account changed");
      account = result.data.user;
      if (savedDefaults) invitesDefaults = savedDefaults;
      baseline = { ...baseline, ...copyPreferences(patch) };
      draft = { ...draft, ...copyPreferences(patch) };
      await apply(baseline, ticket);
      if (ticket !== generation) return false;
      if (Object.hasOwn(patch, "date") || Object.hasOwn(patch, "time"))
        document.dispatchEvent(new Event("rsvp:time-format"));
      if (savingInvites) document.dispatchEvent(new Event("rsvp:invites-appearance"));
      if (Object.hasOwn(patch, "photoProfiles")) document.dispatchEvent(new Event("rsvp:photo-appearance"));
      if (overviewKinds.some(kind => Object.hasOwn(patch, kind))) document.dispatchEvent(new Event("rsvp:overview-appearance"));
      if (!hasUnsaved(kindsFor(target))) window.RSVP_I18N.markClean(target);
      status(T("Saved"), "saved", target);
      return true;
    } catch (_) {
      if (ticket === generation)
        status(
          T("Your preference could not be saved. Please try again."),
          "error",
          target,
        );
      return false;
    } finally {
      if (ticket === generation) {
        busy = false;
        renderDraft();
      }
    }
  }
  let switchingLanguage = false;
  async function changeHeaderLanguage(event) {
    const select = event.currentTarget, language = select.value, ticket = generation;
    select.value = window.RSVP_I18N.language;
    if (busy || !account || switchingLanguage || language === select.value || !valid("language", language)) return;
    switchingLanguage = true;
    try {
      if (!await window.RSVP_I18N.confirmLanguageReload() || ticket !== generation) return;
      if (await commit({ language })) window.RSVP_I18N.reloadLanguagePage();
      else if (ticket === generation)
        window.RSVP.showStatus("adminMessage", T("Your preference could not be saved. Please try again."), "error");
    } finally {
      switchingLanguage = false;
    }
  }
  async function submit(target = form()) {
    const patch = changes(kindsFor(target));
    // Save and continue can submit this form. The header owns the language and reload in that case.
    if (switchingLanguage) delete patch.language;
    if (busy || !account || !Object.keys(patch).length) return;
    const languageChanged = Object.hasOwn(patch, "language");
    if (languageChanged && !await window.RSVP_I18N.confirmLanguageReload(form()))
      return;
    const saveButton = target.querySelector('button[type="submit"]');
    const restoreFocus = document.activeElement === saveButton;
    const saved = await commit(patch);
    if (restoreFocus && !target.closest("[hidden], .hidden") &&
        (document.activeElement === saveButton || document.activeElement === document.body)) {
      const cancelButton = target.querySelector('button[id^="cancel"]:enabled');
      (saved ? cancelButton : saveButton)?.focus({ preventScroll: true });
    }
    if (saved && languageChanged) window.RSVP_I18N.reloadLanguagePage();
  }
  function cancel(target = form()) {
    if (busy || !baseline) return;
    for (const kind of kindsFor(target)) draft[kind] = copyValue(kind, baseline[kind]);
    const sample = element("interfaceSampleDate");
    if (target === form() && sample) sample.value = sampleDate;
    window.RSVP_I18N.markClean(target);
    status("", "", target);
    renderDraft();
  }
  window.RSVP_ADMIN_PREFERENCES = {
    get timeFormat() {
      return timePreference;
    },
    formatDate,
    formatLocalTimestamp: value => formatDate(value, undefined, deviceTimeZone),
    formatClock,
    formatPicker,
    refreshDatePicker,
    datePattern: () => datePattern(baseline?.date || "system", window.RSVP_I18N.language, "medium"),
    refreshDatePickers,
    get invitesGrouped() { return baseline?.grouped !== false; },
    get invitesGrouping() { return groupingMode(baseline?.grouped); },
    get invitesShowText() { return baseline?.showText ?? true; },
    get invitesFields() { return invitesFields; },
    get invitesColumnGroups() { return invitesColumnGroups; },
    get invitesRequiredFields() { return invitesRequiredFields; },
    get defaultInvitesShownFields() { return defaultInvitesShownFields; },
    get invitesShownFields() { return (baseline?.shownFields || defaultInvitesShownFields).slice(); },
    get invitesTwoRowColumns() { return (baseline?.twoRowColumns || defaultInvitesTwoRowColumns).slice(); },
    get invitesNarrowRows() { return baseline?.narrowRows ?? 1; },
    get invitesWideRows() { return baseline?.wideRows ?? 2; },
    getInvitesProfile(screen) {
      const profile = baseline?.invitesProfiles[screen] || normalizeInvitesProfiles()[screen];
      return { ...profile, shownFields: [...profile.shownFields], twoRowColumns: [...profile.twoRowColumns], expandedFields: [...profile.expandedFields] };
    },
    get photoColumns() { return photoColumns; },
    getPhotoProfile(screen) {
      const profile = Object.hasOwn(defaultPhotoProfiles, screen) ? screen : "phone";
      return (baseline?.photoProfiles[profile] ?? defaultPhotoProfiles[profile]).slice();
    },
    get overviewLayout() { return normalizeOverviewLayout(baseline?.overviewLayout); },
    setInviteFeatures,
    setOverviewCards,
    hasUnsaved,
    stage,
    cancel: () => cancel(),
    async load(user) {
      const ticket = ++generation;
      if (account?.id !== user?.id) inviteScreen = photoScreen = "phone";
      account = user;
      baseline = preferences(user);
      draft = copyPreferences(baseline);
      invitesDefaults = account ? storedInvitesDefaults(user) || copyInvitesAppearance(baseline) : null;
      busy = true;
      updateControls();
      await apply(baseline, ticket);
      if (ticket === generation) {
        busy = false;
        for (const target of preferenceForms()) {
          status("", "", target);
          window.RSVP_I18N.markClean(target);
        }
        renderDraft();
      }
    },
    clear() {
      generation++;
      account = baseline = draft = null;
      invitesDefaults = null;
      inviteScreen = photoScreen = "phone";
      overviewCards = new Map();
      draggedOverviewId = null;
      busy = false;
      timePreference = "locale";
      document.documentElement.dataset.buttonHover = "toolbar";
      for (const target of preferenceForms()) {
        status("", "", target);
        window.RSVP_I18N.markClean(target);
      }
      renderDraft();
      try {
        for (const key of [
          "rsvp-interface-language",
          "rsvp-time-format",
          "event-appearance",
        ])
          localStorage.removeItem(key);
      } catch (_) {}
      window.RSVP_THEME.setAdminPreference("system");
    },
    // The top-bar appearance toggle remains an immediate account action. It
    // updates only appearance and preserves other unsaved Interface choices.
    async save(kind, value) {
      if (busy || !account || kind !== "appearance" || !valid(kind, value))
        return false;
      return commit({ appearance: value });
    },
  };
  document.addEventListener("DOMContentLoaded", () => {
    if (form()) {
      const R = window.RSVP, label = R.dom("label");
      const select = R.dom("select", { id: "buttonHover" });
      for (const [value, text] of [["toolbar","Toolbar"],["pencil","Pencil"],["create","Create button"]]) select.append(R.dom("option", { value }, T(text)));
      label.append(R.dom("span", {}, T("Button hover appearance")), select);
      element("interfaceHoverHost")?.append(label);
      select.addEventListener("change", () => stage("hover", select.value));
      element("adminHeaderLanguage").addEventListener("change", changeHeaderLanguage);
      element("showHeaderThemeToggle").addEventListener("change", event => stage("showThemeToggle", event.target.checked));
      element("showHeaderLanguageSelector").addEventListener("change", event => stage("showLanguageSelector", event.target.checked));
      mountDateTimeControls();
      syncChoices();
    }
    const interfaceTabs = [...(element("interfaceEditTabs")?.querySelectorAll('[role="tab"]') || [])];
    for (const tab of interfaceTabs) tab.addEventListener("click", () => {
      if (tab.disabled) return;
      form().hidden = !form().contains(element(tab.getAttribute("aria-controls")));
      for (const item of interfaceTabs) {
        const active = item === tab;
        item.classList.toggle("active", active);
        item.setAttribute("aria-selected", String(active));
        item.tabIndex = active ? 0 : -1;
        element(item.getAttribute("aria-controls")).hidden = !active;
      }
    });
    form()?.addEventListener("submit", (event) => {
      event.preventDefault();
      submit();
    });
    element("cancelPersonalPreferences")?.addEventListener("click", () => cancel());
    invitesForm()?.addEventListener("submit", event => { event.preventDefault(); submit(invitesForm()); });
    element("cancelInvitesAppearance")?.addEventListener("click", () => cancel(invitesForm()));
    element("resetInvitesAppearance")?.addEventListener("click", () => {
      if (busy || !invitesDefaults) return;
      Object.assign(draft, copyInvitesAppearance(invitesDefaults));
      updateDraft(invitesForm());
      (invitesForm().querySelector("#saveInvitesAppearance:enabled") || element("cancelInvitesAppearance"))?.focus();
    });
    element("inviteShowText")?.addEventListener("change", ({ currentTarget }) => {
      if (!stage("showText", currentTarget.checked)) renderDraft();
    });
    for (const tab of element("inviteScreenTabs")?.querySelectorAll("button") || []) {
      tab.addEventListener("click", () => {
        inviteScreen = tab.dataset.inviteScreen;
        syncInviteScreen();
      });
    }
    element("inviteRowsPreference")?.addEventListener("change", ({ target }) => {
      if (target.checked) stageInviteScreen({ rows: Number(target.value) });
    });
    element("inviteShownFieldChoices")?.addEventListener("change", ({ target }) => {
      const key = target.dataset.inviteDefaultField;
      if (key) stageInviteField(target, key, draft?.invitesProfiles[inviteScreen].rows === 2 ? "twoRowColumns" : "shownFields");
    });
    element("inviteExpandedFieldChoices")?.addEventListener("change", ({ target }) => {
      const key = target.dataset.inviteExpandedField;
      if (key) stageInviteField(target, key, "expandedFields");
    });
    photoForm()?.addEventListener("submit", event => { event.preventDefault(); submit(photoForm()); });
    element("cancelPhotoAppearance")?.addEventListener("click", () => cancel(photoForm()));
    element("resetPhotoAppearance")?.addEventListener("click", () => {
      if (stage("photoProfiles", defaultPhotoProfiles))
        (photoForm().querySelector("#savePhotoAppearance:enabled") || element("cancelPhotoAppearance"))?.focus();
    });
    for (const tab of element("photoScreenTabs")?.querySelectorAll("button") || []) {
      tab.addEventListener("click", () => {
        photoScreen = tab.dataset.photoScreen;
        syncPhotoScreen();
      });
    }
    element("photoColumnChoices")?.addEventListener("change", ({ currentTarget }) => {
      const columns = [...currentTarget.querySelectorAll("input:checked")].map(input => input.value);
      if (!columns.length || !draft || !stage("photoProfiles", { ...draft.photoProfiles, [photoScreen]: columns }))
        syncPhotoScreen();
    });
    overviewForm()?.addEventListener("submit", event => { event.preventDefault(); submit(overviewForm()); });
    element("cancelOverviewAppearance")?.addEventListener("click", () => cancel(overviewForm()));
    element("resetOverviewAppearance")?.addEventListener("click", () => {
      if (stage("overviewLayout", normalizeOverviewLayout()))
        (overviewForm().querySelector("#saveOverviewAppearance:enabled") || element("cancelOverviewAppearance"))?.focus();
    });
    syncInviteGrouping();
    syncInviteScreen();
    syncPhotoScreen();
    updateControls();
    refreshDatePickers();
    document.addEventListener("reset", event => queueMicrotask(() => refreshDatePickers(event.target)));
  });
})();
