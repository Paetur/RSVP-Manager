(function () {
  "use strict";
  const T = (text, params) => window.RSVP_I18N?.t(text, params) || text;
  const R = window.RSVP,
    $ = R.byId,
    A = window.RSVP_ADMIN_ACCESS;
  const can = (section, level = "view") => A.can(section, level);
  const screenProfiles = {
    phone: { label: "Phone", range: "interface.messages.invites_phone_screen" },
    wide: { label: "Wide", range: "interface.messages.wide_screen_512" },
  };
  let authRecovery = null;
  let eventDataActor = null,
    eventLoadVersion = 0,
    eventLoading = false,
    manualSendsDuringLoad = null,
    manualSendInvitesOpen = false,
    manualSendMarker = null,
    guestOverview = null,
    pendingManagementCalls = 0,
    signingOut = false;
  let db = null,
    user = null,
    store = {
      settings: null,
      invitationTemplates: [],
      sessionInvitationLocks: [],
      accommodation: [],
      guestFoodReplies: [],
      sessions: [],
      locations: [],
      households: [],
      guests: [],
      food: [],
      claims: [],
      submissions: [],
      defaults: [],
      content: [],
      admins: [],
      adminInvitations: [],
      relationGroups: [],
      foodCategories: [],
      foodGroups: [],
      foodTypes: [],
      languages: [],
      contacts: [],
      overrides: [],
      responses: [],
      queue: [],
      deliveries: [],
      shortcutBatches: [],
      shortcutItems: [],
      shortcutAttempts: [],
      tasks: [],
      otherCategories: [],
    };
  let publicationBusy = false;
  const mainTabs = ["invites", "events", "venues", "households", "food", "accommodation", "photos", "other"];
  let appearanceMode = "phone",
    appearanceOwner = null,
    appearancePreviewOpen = false,
    notificationMode = null,
    notificationOwner = null;
  const defaultMainTab = () =>
    mainTabs.find((name) => !A.current || A.tabAllowed(name)) || "settings";
  let activeTab = "invites",
    lastMainTab = "invites",
    activeSettingsTab = "application";
  const expandedGroups = new Map();
  const qs = (s) => document.querySelector(s);
  let statusTimer = null,
    pendingAdminInvitation = null,
    invitationApiError = "";
  function show(msg, type = "info", autoDismiss = true) {
    clearTimeout(statusTimer);
    if (!R.showStatus("adminMessage", msg, type)) return;
    if (autoDismiss && window.RSVP_NOTIFICATIONS?.autoDismissAdmin() !== false)
      statusTimer = setTimeout(() => R.showStatus("adminMessage", ""), 5000);
  }
  function showEventLoading() {
    show(T("interface.messages.loading_event_data"), "info", false);
    const notice = $("adminMessage");
    if (notice.classList.contains("hidden")) return;
    const spinner = R.dom("span", { class: "bulk-invite-spinner" });
    spinner.setAttribute("aria-hidden", "true");
    notice.prepend(spinner);
  }
  function clearEventLoading() {
    if ($("adminMessage").querySelector(".bulk-invite-spinner")) show("");
  }
  function showEventMenus(ready) {
    $("adminApp").classList.toggle("hidden", !ready);
    qs(".admin-section-menu").classList.toggle("hidden", !ready);
    $("guestPreviewButton").classList.toggle("hidden", !ready);
  }
  function resetEventLoad() {
    adminActivity?.clear();
    householdRecords.clear({ resetGroup: true });
    foodPreparation.reset();
    foodView.resetCategory();
    invitationCodes.clear();
    eventLoadVersion++;
    eventLoading = false;
    clearEventLoading();
    manualSendsDuringLoad = null;
    manualSendInvitesOpen = false;
    eventDataActor = null;
    guestOverview = null;
    changeAlert.loaded(null);
    guestLive.sync();
    showEventMenus(false);
  }
  const currentActor = (actor) =>
    !!actor && actor === user && !signingOut && !authRecovery?.blocksAccess();

  const timezones = Intl.supportedValuesOf?.("timeZone") || [];
  function timezoneOptions(current) {
    const zones = new Set([
      "UTC", "Atlantic/Faroe", "Europe/Berlin",
      Intl.DateTimeFormat().resolvedOptions().timeZone, ...timezones, current,
    ]);
    return [...zones].filter(Boolean).sort().map(zone => [zone, zone]);
  }
  const eventDeadlineFields = [
    ["settingDeadline", "rsvp_deadline"], ["settingFoodDeadline", "food_deadline"],
  ];
  function deadlineWallTime(instant, zone) {
    try { return R.zonedInput(instant, zone); }
    catch (_) { return R.zonedInput(instant, "UTC"); }
  }
  function row(parent, tag, attrs = {}, text) {
    const n = R.dom(tag, attrs, text);
    parent.append(n);
    return n;
  }
  function makeTable(headers, values) {
    const table = R.dom("table", { class: "data-table" });
    const thead = row(table, "thead"),
      tr = row(thead, "tr");
    headers.forEach((h) => row(tr, "th", {}, h));
    const tbody = row(table, "tbody");
    values.forEach((cols) => {
      const tr = row(tbody, "tr");
      cols.forEach((v) => {
        const td = row(tr, "td");
        if (v instanceof Node) td.append(v);
        else td.textContent = String(v ?? "");
      });
    });
    return table;
  }
  function settingsTab(name) {
    if (A.current && !A.settingsAllowed(name))
      name =
        [
          "application",
          "checklist",
          "administrators",
          "languages",
          "interface",
          "templates",
          "photo-options",
          "photo-sharing",
          "placeholders",
          "backups",
          "logs",
        ].find((n) => A.settingsAllowed(n)) || "checklist";
    activeSettingsTab = name;
    document.querySelectorAll("[data-settings-tab]").forEach((b) => {
      const active = b.dataset.settingsTab === name;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
      b.tabIndex = active ? 0 : -1;
    });
    document
      .querySelectorAll("[data-settings-panel]")
      .forEach((n) =>
        n.classList.toggle("hidden", n.dataset.settingsPanel !== name),
      );
    requestAnimationFrame(() => {
      document.querySelector('[data-settings-tab="' + name + '"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
      updateTabOverflow();
    });
    if (name === "logs") loadLogTab();
    else invitationCodes.clear();
    if (name === "placeholders") window.RSVP_ADMIN_PLACEHOLDERS.render({ R, T, iconAction, actionGlyph });
    if (["photo-options", "photo-sharing"].includes(name)) {
      window.RSVP_PHOTO_SHARING?.refresh?.();
      photoSharingView?.render({ settings: name === "photo-sharing", guestOptions: name === "photo-options" });
    }
  }
  function tabFromLocation() {
    const fragment = location.hash.slice(1);
    if (["photo-storage-setup", "photo-drive"].includes(fragment)) {
      activeSettingsTab = "photo-sharing";
      return "settings";
    }
    return [...mainTabs, "language", "settings", "overview"].includes(fragment)
      ? fragment
      : fragment === "tasks" ? "other" : defaultMainTab();
  }
  function tab(name, updateUrl = true, taskScope) {
    const previousTab = activeTab;
    const oldOverview = name === "overview";
    if (oldOverview) name = "invites";
    if (name === "tasks") name = "other";
    if (![...mainTabs, "language", "settings"].includes(name))
      name = defaultMainTab();
    if (A.current && !A.tabAllowed(name)) name = defaultMainTab();
    activeTab = name;
    if (!["settings", "language"].includes(name)) lastMainTab = name;
    window.RSVP_ADMIN_TOOLS?.showTasks(name === "other", taskScope);
    window.RSVP_ADMIN_TOOLS?.translationScope(
      name === "language" ? "content" : "settings",
    );
    // The Languages header button also uses data-tab, but stays in the normal Tab order.
    document.querySelectorAll('.admin-main-tabs [role="tab"][data-tab]').forEach((b) => {
      const active = b.dataset.tab === name;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
      b.tabIndex = active ? 0 : -1;
    });
    document
      .querySelectorAll("[data-panel]")
      .forEach((n) => n.classList.toggle("hidden", n.dataset.panel !== name));
    adminActivity?.setPhotosActive(name === "photos");
    requestAnimationFrame(updateTabOverflow);
    const selectedTab = document.querySelector('[data-tab="' + name + '"]');
    requestAnimationFrame(() =>
      selectedTab?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
    $("adminApp").classList.toggle("showing-settings", name === "settings");
    $("adminApp").classList.toggle("showing-language", name === "language");
    $("mainSectionToggle").setAttribute(
      "aria-pressed",
      String(!["settings", "language"].includes(name)),
    );
    $("contentLanguagesToggle").setAttribute(
      "aria-pressed",
      String(name === "language"),
    );
    updateSectionDescription();
    updateTabOverflow();
    $("settingsToggle").classList.toggle("active", name === "settings");
    $("settingsToggle").setAttribute(
      "aria-pressed",
      String(name === "settings"),
    );
    if (name === "settings") settingsTab(activeSettingsTab);
    else if (previousTab === "settings") invitationCodes.clear();
    A.apply();
    if (name === "households") householdRecords.loadDeleted();
    if (previousTab === "food" && name !== "food") foodPreparation.closePreview();
    if (name === "food" && previousTab !== "food") foodPreparation.render();
    if (name === "photos") {
      window.RSVP_PHOTO_SHARING?.refresh?.();
      photoSharingView?.render({ review: true });
    }
    if (name === "invites" && name !== previousTab) invitesView.refreshInvitationActivity();
    if (previousTab === "invites" && name !== previousTab && manualSendInvitesOpen) {
      manualSendInvitesOpen = false;
      changeAlert.reconcile();
    }
    if (name !== previousTab) guestLive.sync();
    if (updateUrl || oldOverview) {
      const hash = "#" + name;
      const next = location.pathname + location.search + hash;
      if (location.pathname + location.search + location.hash !== next)
        history[oldOverview ? "replaceState" : "pushState"]({ adminSection: name }, "", next);
    }
  }
  function updateSectionDescription() {
    const description =
      activeTab === "settings"
        ? "Manage application settings and administrator access."
        : activeTab === "language"
          ? "Translate event content for guests."
          : "Manage invitations, food and event details.";
    $("adminModeLabel").textContent =
      T(description) +
      (store.settings?.is_published === false
        ? " · " + T("Unpublished · Guest preview only")
        : "");
    const section =
      activeTab === "settings"
        ? "Settings"
        : activeTab === "language"
          ? "Languages"
          : "Home";
    for (const [id, label] of [
      ["mainSectionToggle", "Home"],
      ["contentLanguagesToggle", "Languages"],
      ["settingsToggle", "Settings"],
    ]) {
      const button = $(id);
      let text = button.querySelector(".section-icon-label");
      if (!text) {
        text = R.dom("span", { class: "section-icon-label" });
        button.append(text);
      }
      text.textContent = T(label);
      button.classList.toggle("section-current", label === section);
    }
  }
  function bindSectionTabs(id, allowed, onSelect) {
    const tabs = [...$(id).querySelectorAll('[role="tab"]')];
    for (const tab of tabs) {
      tab.addEventListener("click", () => {
        if (tab.disabled || !allowed()) return;
        // Switching between panes keeps their forms and unsaved drafts mounted.
        for (const item of tabs) {
          const active = item === tab;
          item.classList.toggle("active", active);
          item.setAttribute("aria-selected", String(active));
          item.tabIndex = active ? 0 : -1;
          $(item.getAttribute("aria-controls")).hidden = !active;
        }
        onSelect?.(tab);
        if (tab.id === "settingsTabEventMessages" && notificationMode === null)
          $("notification-tab-" + window.RSVP_GUEST_INTERFACE.viewport())?.click();
      });
    }
  }
  function revealSectionTab(nav) {
    if (!nav.clientWidth || nav.scrollWidth <= nav.clientWidth) return;
    const tab = nav.querySelector('[role="tab"][aria-selected="true"]');
    if (!tab) return;
    // Only pan the tab row. Switching a view must not scroll the whole page.
    const row = nav.getBoundingClientRect(), active = tab.getBoundingClientRect();
    if (active.left < row.left) nav.scrollLeft += active.left - row.left - 8;
    else if (active.right > row.right) nav.scrollLeft += active.right - row.right + 8;
  }
  // Preserve keyboard focus and open editors when switching groups.
  function directoryTabs(groupTabs, rows, label, formatCount, onSelect) {
    function render(groups) {
      groupTabs.replaceChildren();
      groupTabs.setAttribute("aria-label", T(label));
      if (!groups.length) {
        rows.removeAttribute("role");
        rows.removeAttribute("aria-labelledby");
        return;
      }
      rows.setAttribute("role", "tabpanel");
      const all = { id: null, label: T("All"), count: groups.reduce((n, group) => n + group.count, 0) };
      for (const { id, label, count } of [all, ...groups]) {
        const button = R.dom("button", { type: "button", id: groupTabs.id + "-" + groupTabs.childElementCount });
        if (id !== null) button.dataset.group = id;
        button.setAttribute("role", "tab");
        button.setAttribute("aria-controls", rows.id);
        button.setAttribute("aria-label", label + " · " + formatCount(count));
        button.append(label, R.dom("span", {}, String(count)));
        button.addEventListener("click", () => onSelect(id));
        groupTabs.append(button);
      }
    }
    function select(activeGroup) {
      for (const button of groupTabs.children) {
        const active = (button.dataset.group ?? null) === activeGroup;
        button.setAttribute("aria-selected", String(active));
        button.tabIndex = active ? 0 : -1;
        if (active) rows.setAttribute("aria-labelledby", button.id);
      }
      revealSectionTab(groupTabs);
    }
    return { render, select };
  }
  function updateTabOverflow() {
    for (const [selector, id, visible] of [
      [".admin-main-tabs", "tabOverflowHint", !["settings", "language"].includes(activeTab)],
      [".settings-tabs", "settingsTabOverflowHint", activeTab === "settings"],
    ]) {
      const nav = document.querySelector(selector), hint = $(id);
      if (nav && hint) hint.classList.toggle("hidden", !visible || nav.scrollWidth <= nav.clientWidth + 1);
    }
    document.querySelectorAll(".section-workspace .translation-tabs, .directory-tabs").forEach(revealSectionTab);
  }

  function returnToInvitesAfterDatabaseChange(message) {
    window.RSVP_ADMIN_TOOLS.completeDatabaseChange();
    const url = new URL(location.href);
    url.hash = "invites";
    history.replaceState({
      adminSection: "invites",
      databaseChangeNotice: { actor: user?.id, message },
    }, "", url);
    window.scrollTo(0, 0);
    location.reload();
    return true;
  }
  const {
    formFeedback,
    restoreDraft,
    formActions,
    footerAction,
    cleanSave,
    readingView,
    closeReading,
    managementForm,
    field,
    saveForm,
  } = window.RSVP_ADMIN_FORMS.create({
    R,
    T,
    isEditing: () => true,
    iconAction,
    getActiveTab: () => activeTab,
    rememberDisclosure: (key, open) => expandedGroups.set(key, open),
    reload,
    show,
  });
  const localEditors = window.RSVP_ADMIN_EDITORS.create({
    R,
    T,
    can,
    iconAction,
    closeRecord: closeReading,
  });
  window.RSVP_LOCAL_EDITORS = localEditors;
  function hasOpenAdminWork() {
    if (eventLoading || pendingManagementCalls || publicationBusy ||
        qs('#adminApp [aria-busy="true"], dialog[open]:not(.admin-change-alert), .inline-editor-panel[open]')) return true;
    const open = [
      '#adminApp :is(.record-open, .local-editor-open)',
      '#adminApp :is(.food-edit-form, .contact-editor, .guest-move-panel):not(.hidden)',
      '#adminApp details[open] > :is(#newVenueForm, #newSessionEditor)',
    ];
    return localEditors.hasUnsaved() || [...document.querySelectorAll(open.join(", "))].some(node =>
      !node.closest('[hidden], .hidden, details:not([open])') && node.getClientRects().length > 0);
  }
  const changeAlert = window.RSVP_ADMIN_CHANGE_ALERT.create({
    R, T,
    getActor: () => currentActor(eventDataActor) ? eventDataActor : null,
    hasOpenWork: hasOpenAdminWork,
    getStore: () => store,
    readMarker: async checkTasks => {
      const options = { notifyAccessLoss: false };
      if (checkTasks) {
        const result = await R.adminRpc("admin_task_change_marker", {}, options);
        // Retry transient failures on the next poll. Missing access or a
        // partial deployment can still use the regular event check.
        if (!["PGRST202", "42883", "42501"].includes(result.error?.code)) return result;
      }
      return R.adminRpc("admin_change_marker", {}, options);
    },
    refresh: refreshEventData,
    preferInline(marker) {
      if (activeTab !== "invites" || !manualSendInvitesOpen) return false;
      // Only the immediate Mark sent update belongs in the inline notice.
      manualSendMarker ??= marker;
      return manualSendMarker === marker;
    },
    setInline: showInvitesChangeNotice,
  });
  function showInvitesChangeNotice(visible) {
    let notice = $("inviteEventChangeNotice");
    if (!notice && visible) {
      notice = R.dom("div", { id: "inviteEventChangeNotice", class: "bulk-invite-send-queue micro" });
      const message = R.dom("span", {}, T("interface.messages.event_data_changed") + " " + T("interface.messages.refresh_to_see_latest"));
      message.setAttribute("role", "status");
      const refresh = R.dom("button", { type: "button", class: "btn secondary" }, T("interface.messages.refresh_action"));
      refresh.addEventListener("click", () => $("refreshButton").click());
      notice.append(message, refresh);
      $("bulkInvitesHost").after(notice);
    }
    if (notice) notice.hidden = !visible;
  }
  const guestLive = window.RSVP_ADMIN_GUEST_LIVE.create({
    getClient: () => db,
    getContext: () => currentActor(eventDataActor) && !eventLoading && activeTab === "invites" &&
      (can("invites") || can("food")) ? eventLoadVersion : null,
    readSnapshot: () => R.adminRpc("admin_guest_overview", {}, { notifyAccessLoss: false }),
    onSnapshot: applyGuestOverview,
  });
  // Index the current snapshot, but resolve the language at display time.
  // Keep the base names intact for editing, assignments and database writes.
  let indexedContent, displayNames;
  function translatedName(kind, id, original) {
    if (indexedContent !== store.content || !displayNames) {
      indexedContent = store.content;
      displayNames = new Map();
      for (const row of indexedContent || []) {
        if (!row.content_key.endsWith(":name")) continue;
        if (!displayNames.has(row.content_key)) displayNames.set(row.content_key, Object.create(null));
        displayNames.get(row.content_key)[row.language_code] = row.content_value?.trim();
      }
    }
    const values = displayNames.get(kind + ":" + id + ":name");
    return (values && window.RSVP_I18N.resolve(values)) || original;
  }
  function displayStore() {
    const named = (kind, records) => records?.map(row => ({ ...row, name: translatedName(kind, row.id, row.name) }));
    return {
      ...store,
      sessions: named("session", store.sessions),
      locations: named("venue", store.locations),
    };
  }
  function getOverviewStore() {
    return window.RSVP_ADMIN_OVERVIEW.withGuestOverview(displayStore(), guestOverview);
  }
  function applyGuestOverview(snapshot) {
    if (!snapshot || !["households", "guests", "responses", "claims", "overrides", "topics"]
      .every(key => Array.isArray(snapshot[key])) || !Number.isSafeInteger(snapshot.submissions)) return;
    if (!snapshot.topics.length && !guestOverview) return;
    const { guestAnswerKey } = window.RSVP_ADMIN_OVERVIEW;
    const answersChanged = guestAnswerKey(snapshot, snapshot.topics) !==
      guestAnswerKey(guestOverview || store, snapshot.topics);
    guestOverview = snapshot.topics.length ? snapshot : null;
    invitesView.refreshOverviewCounts();
    if (answersChanged) changeAlert.guestAnswersChanged();
  }
  async function reload({ showFeedback = true } = {}) {
    const actor = user;
    if (!currentActor(actor)) return false;
    const version = ++eventLoadVersion;
    const current = () => currentActor(actor) && version === eventLoadVersion;
    const opening = actor !== eventDataActor;
    const recordedWhileLoading = new Map();
    manualSendsDuringLoad = recordedWhileLoading;
    eventLoading = true;
    if (opening) {
      $("refreshButton").disabled = true;
      // The first load has not received this administrator's saved screen policy yet.
      window.RSVP_NOTIFICATIONS.configure("admin", { showTimestamp: false });
    }
    if (showFeedback) showEventLoading();
    try {
      await A.refresh(current);
      if (!current()) return false;
      if (!can("full")) {
        invitationCodes.clear();
        householdRecords.clear();
      }
      let loaded = await R.adminRpc("admin_load_data", { p_compact_queue_pictures: true });
      if (!current()) return false;
      if (loaded.error?.code === "PGRST202" &&
          loaded.error.message?.includes("admin_load_data(p_compact_queue_pictures)"))
        loaded = await R.adminRpc("admin_load_data");
      if (!current()) return false;
      if (loaded.error) throw loaded.error;
      if (!loaded.data?.settings)
        throw Error(T("Administrator permissions are unavailable."));
      const { queuePictures, change_marker: marker, ...data } = loaded.data;
      if (Array.isArray(data.queue))
        data.queue = data.queue.map(row => {
          if (!Object.hasOwn(row, "message_image_key")) return row;
          const { message_image_key: key, ...delivery } = row;
          if (key == null) return { ...delivery, message_image: null };
          const picture = typeof key === "string" && queuePictures &&
            Object.hasOwn(queuePictures, key) && queuePictures[key];
          if (!picture || typeof picture.image !== "string")
            throw Error(T("The server returned an unreadable response."));
          return { ...delivery, message_image: picture };
        });
      const admins = can("administrators")
        ? await managementRpc("admin_list_members")
        : [];
      if (!current()) return false;
      const adminInvitations = can("administrators")
        ? await managementRpc("admin_list_invitations")
        : [];
      if (!current()) return false;
      for (const result of recordedWhileLoading.values()) mergeManualSend(data, result);
      Object.assign(store, data, { admins, adminInvitations });
      guestOverview = null;
      A.setFeatures(store.settings);
      invitationApiError = "";
      if (store.languages.length)
        window.RSVP_I18N.configure({
          languages: store.languages,
          default_language: store.settings?.default_language,
          fallback_language: store.settings?.fallback_language,
          translations: store.content,
        });
      // Invitation drafts and salutation previews can use a language other than the administrator's.
      await Promise.all([
        window.RSVP_I18N.loadCatalogs(),
        ...window.RSVP_I18N.languages.map(({ language_code }) => window.RSVP_I18N.loadCategory(language_code, "interface")),
      ]);
      if (!current()) return false;
      showEventMenus(true);
      renderAll();
      eventDataActor = actor;
      manualSendInvitesOpen = recordedWhileLoading.size > 0 && activeTab === "invites";
      manualSendMarker = null;
      changeAlert.loaded(marker);
      return true;
    } catch (e) {
      if (current()) {
        if (opening) showEventMenus(false);
        if (showFeedback) show(R.safeError(e), "error", !opening);
      }
      return false;
    } finally {
      if (version === eventLoadVersion) {
        eventLoading = false;
        clearEventLoading();
        manualSendsDuringLoad = null;
        guestLive.sync();
      }
      if (opening && current()) $("refreshButton").disabled = false;
    }
  }
  async function refreshEventData() {
    const actor = user, button = $("refreshButton");
    if (!currentActor(actor)) return false;
    button.disabled = true;
    button.classList.add("is-refreshing");
    try {
      if (!await reload()) return false;
      if (activeTab === "settings" && activeSettingsTab === "logs")
        await loadLogTab();
      if (activeTab === "photos" || (activeTab === "settings" && ["photo-options", "photo-sharing"].includes(activeSettingsTab)))
        await window.RSVP_PHOTO_SHARING?.refresh();
      if (currentActor(actor)) show(T("interface.messages.event_data_refreshed"), "success");
      return true;
    } finally {
      button.classList.remove("is-refreshing");
      if (currentActor(actor)) button.disabled = false;
    }
  }
  const statisticsView = window.RSVP_ADMIN_STATISTICS.create({
    R,
    T,
    getStore: getOverviewStore,
    can,
    planningLabel,
    planningConfiguration,
    openTasks: scope => {
      tab("other", true, scope);
      $("taskProgress").focus();
    },
    openAccommodation: async (venueId, status) => {
      if (guestOverview?.accommodation && !await reload()) return;
      if (!accommodation.canView()) return;
      tab("accommodation");
      accommodation.reset(null, venueId, status);
      $("accommodationTabRequests").focus();
    },
    setOverviewCards: cards => window.RSVP_ADMIN_PREFERENCES.setOverviewCards(cards),
  });
  matchMedia(window.RSVP_GUEST_INTERFACE.viewportQuery).addEventListener("change", () => {
    if (!currentActor(eventDataActor) || !store.settings) return;
    window.RSVP_NOTIFICATIONS.configure("admin", window.RSVP_GUEST_INTERFACE.effective(store.settings, undefined, store.languages).notification_preferences?.admin);
  });
  function renderAll() {
    window.RSVP_POPUPS.reconcile(can);
    rsvpView.reconcile();
    const householdDialog = window.RSVP_POPUPS.get("invites-household-details");
    if (householdDialog && !editableInvitedHousehold(householdDialog.dataset.householdId))
      householdDialog.close();
    const editor = window.RSVP_POPUPS.get("household-details");
    if (editor) {
      const id = editor.dataset.householdId;
      if (id ? !editableHousehold(id) : !can("households", "edit")) editor.close();
    }
    const guestEditor = window.RSVP_POPUPS.get(guestEditorKey);
    if (guestEditor && !editableGuestRecord(guestEditor.dataset.householdId, guestEditor.dataset.guestId))
      guestEditor.close();
    const resumeInline = window.RSVP_INLINE?.suspend();
    try {

    window.RSVP_NOTIFICATIONS.configure(
      "admin",
      window.RSVP_GUEST_INTERFACE.effective(store.settings, undefined, store.languages).notification_preferences?.admin,
    );
    qs('[data-tab="households"]').textContent = planningLabel("households");
    $("householdsTitle").textContent = planningLabel("households");
    $("adminEventTitle").textContent =
      store.settings?.event_name || T("interface.messages.event_dashboard");
    statisticsView.render();
    adminActivity?.render();
    shortcutsView.render();
    const deployed = window.RSVP_CONFIG || {};
    const currentConfig = R.config();
    let websiteConfigured = false;
    try {
      websiteConfigured = Boolean(
        deployed.supabaseUrl &&
          deployed.supabaseKey &&
          R.normalizeUrl(deployed.supabaseUrl, deployed) ===
            R.normalizeUrl(currentConfig.supabaseUrl, currentConfig) &&
          R.validateKey(deployed.supabaseKey),
      );
    } catch (_) {
      websiteConfigured = false;
    }
    const schedule = window.RSVP_PLACEHOLDERS.eventSchedule(store);
    const checks = [
      [T("interface.messages.admin_account_connected"), true],
      [
        T(schedule ? "interface.messages.event_name_and_session_dates" : "interface.messages.event_name_and_date_entered"),
        !!(store.settings?.event_name && hasEventDate(schedule)),
      ],
      [
        T("interface.messages.at_least_one_session_created"),
        store.sessions.some((s) => s.is_active),
      ],
      [
        T("interface.messages.invitations_assigned"),
        store.defaults.some((d) => d.is_invited),
      ],
      [
        T("interface.messages.website_connection_in_deployed_config_js"),
        websiteConfigured,
      ],
      [
        T("interface.messages.website_address_saved_in_event_settings"),
        !!store.settings?.website_url,
      ],
      [T("interface.messages.event_published"), !!store.settings?.is_published],
    ];
    window.RSVP_ADMIN_APPLICATION.render({ R, T, checks, settings: store.settings, canEdit: can("settings", "edit"), busy: publicationBusy });
    renderHouseholds();
    householdRecords.refresh(activeTab === "households");
    invitesView.render();
    foodGroupsView.render();
    renderFood();
    renderAdmins();
    renderSettings();
    renderInvitationTemplates();
    renderSessions();
    window.RSVP_ADMIN_TOOLS?.render();
    transportSecurity?.refresh();
    experimentalView.render();
    databaseView.render();
    updateSectionDescription();
    for (const form of $("adminApp").querySelectorAll(
      ".management-form,.guest-edit-form",
    ))
      cleanSave(form, !form.cleanSaveUpdate);
    for (const form of document.querySelectorAll(
      "#venueList form.management-form,#sessionsList form.management-form",
    ))
      readingView(form, form.dataset.formKey, null, () => can("venues", "edit"));
    readingView($("languagePreferences"), "language-preferences");
    A.render();
    A.apply();
    photoSharingView?.render({
      settings: activeTab === "settings" && activeSettingsTab === "photo-sharing",
      guestOptions: activeTab === "settings" && activeSettingsTab === "photo-options",
      review: activeTab === "photos",
    });
    localEditors.refresh(true);
    if (!A.tabAllowed(activeTab)) tab(defaultMainTab(), false);
    else if (activeTab === "settings" && !A.settingsAllowed(activeSettingsTab))
      settingsTab("checklist");

    } finally { resumeInline?.(); }
  }
  function ordered(list, label) {
    return [...list].sort(
      (a, b) =>
        (a.sort_order || 0) - (b.sort_order || 0) ||
        String((label === "household_name" ? R.householdName(a) : a[label]) || "")
          .toLowerCase()
          .localeCompare(String((label === "household_name" ? R.householdName(b) : b[label]) || "").toLowerCase()) ||
        a.id.localeCompare(b.id),
    );
  }
  function actionGlyph(kind) {
    const drawings = {
      printer: ["M6 9V3h12v6", "M6 17H3V9h18v8h-3", "M6 14h12v7H6z", "M17 11.5h1"],
      download: ["M12 3v12", "m7 10 5 5 5-5", "M4 17v4h16v-4"],
      upload: ["M12 15V3", "m7 8 5-5 5 5", "M4 17v4h16v-4"],
      expandAll: ["M6 5l6 6 6-6", "M6 13l6 6 6-6"],
      collapseAll: ["m6 11 6-6 6 6", "M6 19l6-6 6 6"],
      order: ["M7 3v18", "m3 7 4-4 4 4", "M17 21V3", "m13 17 4 4 4-4"],
      select: ["M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z", "m7.5 12 3 3 6-6"],
      repair: [
        "M21.35 6.6A6.4 6.4 0 0 1 13 14.95L6.65 21.3a2.85 2.85 0 0 1-4.03-4.03L9 10.9A6.4 6.4 0 0 1 17.37 2.6l-4.1 4.1.75 3.2 3.23.78 4.1-4.08Z",
        "M5 18.92h.1",
      ],
      language: [
        "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
        "M3 12h18",
        "M12 3c5 5 5 13 0 18",
        "M12 3c-5 5-5 13 0 18",
      ],
      move: ["M4 7h15", "m15 3 4 4-4 4", "M20 17H5", "m9 13-4 4 4 4"],
      search: ["M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0", "m16 16 6 6"],
      info: ["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0", "M12 16v-5m0-3v-.25"],
      grid: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M3 14h7v7H3z", "M14 14h7v7h-7z"],
      list: ["M4 6h2m4 0h10", "M4 12h2m4 0h10", "M4 18h2m4 0h10"],
      copy: [
        "M8 3h11a2 2 0 0 1 2 2v11",
        "M16 8H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2Z",
      ],
      mail: ["M3 5h18v14H3z", "m3 6 9 7 9-7"],
      photo: ["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z", "m3 17 5-5 4 4 4-5 5 6", "M11 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0"],
      chat: ["M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2Z", "M7 9h10M7 13h6"],
      warning: ["M12 3 2 21h20Z", "M12 9v5m0 3v.2"],
      sent: ["m2 12 5 5 10-10", "m12 16 2 2 8-9"],
      send: ["m3 10 18-7-7 18-3-8-8-3Z", "M11 13 21 3"],
      answered: ["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0", "m8 12 3 3 5-6"],
      pending: ["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0", "M12 7v5l4 2"],
      reminder: ["M4 17h16l-2-3V9a6 6 0 0 0-12 0v5Z", "M10 20a2 2 0 0 0 4 0"],
      add: ["M12 5v14", "M5 12h14"],
      unlink: [
        "m10 8 2-2a4 4 0 0 1 6 6l-2 2",
        "m14 16-2 2a4 4 0 0 1-6-6l2-2",
        "M3 3l18 18",
      ],
      show: [
        "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z",
        "M14.5 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
      ],
      hide: [
        "M3 3l18 18",
        "M10.5 6.1c5.8-.7 9.4 3.6 11.5 5.9a18 18 0 0 1-4.3 4.1",
        "M6.2 7.8A18 18 0 0 0 2 12s3.5 6 10 6c1.2 0 2.3-.2 3.3-.5",
      ],
      share: ["M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6", "M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6", "M18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6", "m8.5 10.5 7-4", "m8.5 3 7 4"],
      lock: ["M5 10h14v11H5z", "M8 10V7a4 4 0 0 1 8 0v3", "M12 14v3"],
      households: [
        "M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
        "M12.5 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
        "M16 3.2a4 4 0 0 1 0 7.6M18 15a4 4 0 0 1 4 4v2",
      ],
      utensils: ["M4 3v6a3 3 0 0 0 6 0V3M7 3v18m12 0V3c-4 2-5 7-5 11h5"],
      bed: ["M2 19v-6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v6M2 16h20", "M4 11V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5M12 4v7"],
      cookie: [
        "M21.7 12.2a9.8 9.8 0 1 1-10-10 4.4 4.4 0 0 0 5.2 5 4.4 4.4 0 0 0 4.8 5Z",
        "M7.5 10h.2m4.8 2.7h.2M9 16.4h.2",
      ],
    };
    const key = kind === "rename" ? "edit" : kind;
    if (drawings[key]) {
      const ns = "http://www.w3.org/2000/svg",
        svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      for (const d of drawings[key]) {
        const path = document.createElementNS(ns, "path");
        path.setAttribute("d", d);
        svg.append(path);
      }
      return svg;
    }
    return window.RSVP_INLINE.glyph(key);
  }
  function iconAction(kind, title, onClick, disabled = false, extraClass = "") {
    const glyph = { up: "↑", down: "↓" }[kind] || "";
    const button = R.dom(
      "button",
      { class: "admin-row-icon " + extraClass, type: "button", title },
      glyph,
    );
    button.dataset.actionKind = kind;
    const svg = actionGlyph(kind);
    if (svg) button.append(svg);
    button.setAttribute("aria-label", title);
    button.disabled = !!disabled;
    if (onClick)
      button.addEventListener("click", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        button.disabled = true;
        try {
          await onClick();
        } catch (error) {
          const form = button.closest("dialog.household-details-dialog")?.querySelector(".household-details-form");
          if (form) formFeedback(form, "error", T(R.safeError(error)));
          else show(R.safeError(error), "error");
        } finally {
          button.disabled = !!disabled;
        }
      });
    return button;
  }
  function btn(text, title, onClick, disabled = false) {
    const kind =
      {
        "↑": "up",
        "↓": "down",
        [T("interface.messages.copy_link")]: "copy",
        [T("interface.messages.edit")]: "edit",
        [T("interface.messages.rename")]: "rename",
        [T("interface.messages.register_category")]: "add",
      }[text] || "edit";
    return iconAction(
      kind,
      title,
      onClick,
      disabled,
      text === T("interface.messages.copy_link") ? "" : "edit-only",
    );
  }
  function setDisclosure(details, key, defaultOpen = false, forceOpen = false) {
    details.open =
      forceOpen ||
      (expandedGroups.has(key) ? expandedGroups.get(key) : defaultOpen);
    details.addEventListener("toggle", () => {
      if (!forceOpen && !details.classList.contains("food-focused")) expandedGroups.set(key, details.open);
    });
    return details;
  }
  function expandHouseholdTree(yes) {
    householdRecords.pane()
      .querySelectorAll("details[data-tree-key], details[data-household-detail-key], .household-history-row")
      .forEach((d) => {
        if (d.closest(".hierarchy-section[hidden]")) return;
        if (yes && d.matches("[data-household-detail-key], .household-guests")) return;
        d.open = yes;
        const key = d.dataset.treeKey || d.dataset.householdDetailKey;
        if (key) expandedGroups.set(key, yes);
      });
  }
  async function rpcAction(name, params, success) {
    await managementRpc(name, params);
    await reload();
    if (success) show(success, "success");
  }
  function householdGroupName(h) {
    return (
      store.relationGroups.find((r) => r.id === h.relation_group_id)?.name ||
      T("interface.messages.ungrouped")
    );
  }
  function isDescendantOf(candidateId, ancestorId) {
    const byId = new Map(store.households.map((h) => [h.id, h]));
    let current = byId.get(candidateId);
    const seen = new Set();
    while (current?.parent_id && !seen.has(current.id)) {
      if (current.parent_id === ancestorId) return true;
      seen.add(current.id);
      current = byId.get(current.parent_id);
    }
    return false;
  }
  function guestSalutationEditor(fields, guest, { first, last, title, relation, language }) {
    const text = window.RSVP_INVITATION_TEXT;
    const saved = guest.invitation_salutation;
    const nickname = field(fields, T("Salutation or nickname"), saved?.nickname, null, "text", false, 100);
    nickname.closest("label").classList.add("guest-edit-field");
    const display = R.dom("details", { class: "guest-name-display" });
    const options = R.dom("div", { class: "guest-edit-fields guest-name-display-options" });
    const displayChoices = [
      ["", T("System default")],
      ["true", T("Show to guests")],
      ["false", T("Hide from guests")],
    ];
    const overrides = [
      ["show_titles", T("Titles")],
      ["show_repeated_surname", T("Show repeated surname")],
    ].map(([key, label]) => {
      const input = field(options, label, String(saved?.[key] ?? ""), displayChoices);
      input.closest("label").classList.add("guest-edit-field");
      return [key, input];
    });
    display.append(R.dom("summary", {}, T("Name display")), options);
    fields.append(display);

    const section = R.dom("fieldset", { class: "guest-salutation" });
    section.append(R.dom("legend", {}, T("Invitation salutation")));
    const format = field(section, T("Salutation format"), saved?.pattern || text.defaultSalutationPattern, null, "text", true, 200);
    format.closest("label").classList.add("guest-edit-field");
    const formatEditor = window.RSVP_PLACEHOLDER_HELP.attachTokenEditor(format, { R, T, tokens: text.salutationTokens });
    section.append(R.dom("p", { class: "micro" }, T("Drag chips to reorder them. Type between chips to add your own text.")));

    const household = () => store.households.find(item => item.id === guest.household_id);
    const draftGuest = () => ({
      ...guest,
      first_name: first.value.trim(),
      last_name: last.value.trim(),
      courtesy_title: title.value,
      relation: relation.value.trim(),
      language: language.value || household()?.language,
    });
    const preview = R.dom("output");
    preview.setAttribute("aria-label", T("Preview"));
    const defaults = R.dom("button", { class: "small-tool", type: "button" }, T("Use default format"));
    const footer = R.dom("div", { class: "guest-salutation-footer" });
    footer.append(R.dom("span", { class: "micro" }, T("Preview")), preview, defaults);
    section.append(footer);
    fields.append(section);

    const controls = [nickname, format, ...overrides.map(([, input]) => input)];
    function configuration() {
      const data = {};
      const pattern = format.value.trim();
      const nicknameValue = nickname.value.trim();
      if (pattern !== text.defaultSalutationPattern) data.pattern = pattern;
      if (nicknameValue) data.nickname = nicknameValue;
      for (const [key, input] of overrides)
        if (input.value) data[key] = input.value === "true";
      return Object.keys(data).length ? data : null;
    }
    function renderPreview() {
      const validFormat = text.validateSalutationPattern(format.value.trim());
      const validNickname = !/[{}\r\n]/.test(nickname.value);
      format.setCustomValidity(validFormat ? "" : T("Use only the listed salutation placeholders."));
      nickname.setCustomValidity(validNickname ? "" : T("Enter a nickname without braces or line breaks."));
      const config = configuration();
      const draft = draftGuest();
      preview.textContent = validFormat && validNickname ? text.guestSalutation(store, draft, {
        configuration: config,
        language: draft.language,
        household: household(),
      }) : "";
      defaults.disabled = config?.pattern === undefined;
    }
    for (const input of [section, options, nickname, first, last, title, relation, language]) {
      input.addEventListener("input", renderPreview);
      input.addEventListener("change", renderPreview);
    }
    defaults.addEventListener("click", () => {
      if (section.closest("form")?.getAttribute("aria-busy") === "true") return;
      format.value = text.defaultSalutationPattern;
      format.dispatchEvent(new Event("input", { bubbles: true }));
      formatEditor.focus({ preventScroll: true });
    });
    renderPreview();
    return {
      changed: () => controls.some(input => input.value !== input.dataset.cleanOriginal),
      configuration,
      fields: [nickname, display, section],
    };
  }
  function buildGuestEditor(guest, { close, onSave, manage = false }) {
    const form = R.dom("form", { class: "guest-edit-form" });
    const fields = R.dom("div", { class: "guest-edit-fields" });
    function labeledInput(
      label,
      value,
      maxLength,
      required = false,
      multiline = false,
    ) {
      const wrap = R.dom("label", { class: "guest-edit-field" });
      wrap.append(R.dom("span", {}, label));
      const input = R.dom(
        multiline ? "textarea" : "input",
        multiline ? {} : { type: "text" },
      );
      input.value = value || "";
      input.maxLength = maxLength;
      if (required) input.required = true;
      wrap.append(input);
      fields.append(wrap);
      return input;
    }
    function labeledSelect(label, value, options) {
      const wrap = R.dom("label", { class: "guest-edit-field" });
      wrap.append(R.dom("span", {}, label));
      const select = R.dom("select");
      for (const [key, display] of options)
        select.append(R.dom("option", { value: key }, display));
      select.value = value || "";
      wrap.append(select);
      fields.append(wrap);
      return select;
    }
    const first = labeledInput(
      T("interface.messages.first_name"),
      guest.first_name,
      120,
      true,
    );
    const last = labeledInput(
      T("interface.messages.last_name"),
      guest.last_name,
      120,
    );
    const title = labeledSelect(
      T("interface.messages.title"),
      guest.courtesy_title,
      [
        ["", T("interface.messages.none")],
        ["Mr.", T("Mr.")],
        ["Ms.", T("Ms.")],
        ["Son", T("interface.messages.son")],
        ["Daughter", T("interface.messages.daughter")],
      ],
    );
    const relation = labeledInput(
      T("interface.messages.relation"),
      guest.relation,
      160,
    );
    const language = labeledSelect(
      T("interface.messages.language"),
      guest.language,
      [
        ["", T("interface.messages.household_default")],
        ...languages(guest.language),
      ],
    );
    const salutation = guestSalutationEditor(fields, guest, { first, last, title, relation, language });
    const phone = labeledInput(T("interface.messages.phone"), guest.phone, 80);
    phone.type = "tel";
    const mobile = labeledInput(
      T("interface.messages.guest_mobile"),
      guest.mobile,
      80,
    );
    mobile.type = "tel";
    const email = labeledInput(T("interface.messages.email"), guest.email, 254);
    email.type = "email";
    const contactMethod = contactFormat(labeledSelect, guest.preferred_contact_method);
    const contactRequired = () => {
      mobile.required = ["messages", "sms"].includes(contactMethod.select.value);
      email.required = contactMethod.select.value === "email";
    };
    contactMethod.select.addEventListener("change", contactRequired);
    contactRequired();
    const childWrap = R.dom("label", { class: "guest-child-field" });
    const child = R.dom("input", { type: "checkbox" });
    child.checked = !!guest.is_child;
    childWrap.append(
      child,
      R.dom("span", {}, T("interface.messages.child_guest")),
    );
    fields.append(childWrap);
    const dietary = labeledInput(
      T("interface.messages.dietary_requirements"),
      guest.dietary_requirements,
      1000,
      false,
      true,
    );
    const notes = labeledInput(
      T("interface.messages.notes"),
      guest.notes,
      2000,
      false,
      true,
    );
    if (manage) {
      form.dataset.formKey = "guest:" + (guest.id || guest.household_id + ":new");
      form.classList.add("household-details-form");
      childWrap.classList.add("checkbox-label");
      editorSection(form, "interface.messages.guest", "guest", true, [first, last, title, relation, language, childWrap]);
      editorSection(form, "interface.messages.contact_details", "contact", true,
        [phone, mobile, email, contactMethod.select, contactMethod.whatsapp]);
      const salutationGroup = editorSection(form, "Invitation salutation", "salutation", true, salutation.fields);
      salutationGroup.querySelector("legend").classList.add("sr-only");
      editorSection(form, "Additional details", "details", false, [dietary, notes]);
    } else form.append(fields);
    form.append(
      R.dom(
        "p",
        { class: "micro" },
        guest.id
          ? T(
              "interface.messages.rsvp_status_and_household_assignment_are_not_changed_by_editing_g",
            )
          : T(
              "interface.messages.new_guests_inherit_this_household_s_session_invitations",
            ),
      ),
    );
    const buttons = R.dom("div", { class: "guest-edit-actions" });
    const save = R.dom(
      "button",
      { type: "submit", class: "btn" },
      T("Save"),
    );
    const cancel = R.dom(
      "button",
      { type: "button", class: "btn secondary" },
      T("interface.messages.cancel"),
    );
    cancel.dataset.discard = "true";
    cancel.addEventListener("click", () => {
      if (form.getAttribute("aria-busy") !== "true") close();
    });
    buttons.classList.add("form-actions");
    buttons.append(cancel, save);
    form.append(buttons);
    form.saveActions = buttons;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (save.disabled || form.getAttribute("aria-busy") === "true") return;
      if (manage && !editableGuestRecord(guest.household_id, guest.id)) return close();
      const firstName = first.value.trim();
      if (!firstName) {
        const section = first.closest("details");
        if (section) section.open = true;
        first.focus();
        formFeedback(form, "error", T("interface.messages.first_name_is_required"));
        return;
      }
      const values = {
        first_name: firstName,
        last_name: last.value.trim() || null,
        courtesy_title: title.value || null,
        relation: relation.value.trim() || null,
        language: language.value || null,
        is_child: child.checked,
        dietary_requirements: dietary.value.trim() || null,
        notes: notes.value.trim() || null,
        phone: phone.value.trim() || null,
        mobile: mobile.value.trim() || null,
        email: email.value.trim() || null,
        preferred_contact_method: contactMethod.read(),
      };
      if (salutation.changed()) values.invitation_salutation = salutation.configuration();
      form.setAttribute("aria-busy", "true");
      form.cleanSaveUpdate();
      formFeedback(form, "saving");
      try {
        const { error } = await R.adminRpc("admin_save_guest_details", {
          p_guest_id: guest.id || null, p_household_id: guest.household_id, p_values: values,
        });
        if (error) throw error;
        formFeedback(form, "saved");
        onSave?.(values);
        const refreshed = await reload();
        close();
        if (refreshed)
          show(T("interface.messages.guest_details_saved"), "success");
      } catch (error) {
        formFeedback(form, "error", R.safeError(error));
        show(R.safeError(error), "error");
      } finally {
        form.removeAttribute("aria-busy");
        form.cleanSaveUpdate?.();
      }
    });
    if (manage && guest.id) {
      const archive = archiveButton("guests", guest);
      const remove = store.settings?.is_published ? null : deleteRecordButton("guests", guest);
      footerAction(form, archive, archive.title);
      if (remove) footerAction(form, remove);
      form.updateLifecycleActions = () => {
        archive.disabled = form.hasCleanSaveChanges() || form.getAttribute("aria-busy") === "true";
        if (remove) remove.disabled = archive.disabled || !!store.settings?.is_published;
      };
    }
    cleanSave(form);
    return form;
  }
  function householdListHeading(label, preview, count) {
    const summary = R.dom("summary");
    const content = R.dom("span", { class: "household-list-label" });
    content.append(R.dom("strong", {}, label));
    if (count != null) content.append(R.dom("span", { class: "household-list-count" }, String(count)));
    if (preview) content.append(R.dom("small", { class: "household-list-preview muted" }, preview));
    summary.append(content);
    return summary;
  }
  function householdList(kind, id, label, names, reveal) {
    const panel = R.dom("details", { class: "household-list household-" + kind });
    panel.dataset.treeKey = kind + ":" + id;
    setDisclosure(panel, panel.dataset.treeKey, false, reveal);
    const preview = names.slice(0, 3).join(", ") + (names.length > 3 ? " …" : "");
    panel.append(householdListHeading(label, preview, names.length));
    return panel;
  }

  const guestEditorKey = "household-guest-editor";
  function acceptsNewGuests(h, submitted = store.submissions.some(s => s.household_id === h.id)) {
    return !h.archived_at && h.rsvp_state === "open" && !h.latest_rsvp_submission_id && !h.rsvp_submitted_at && !submitted;
  }
  function editableGuestRecord(householdId, guestId) {
    const household = editableHousehold(householdId);
    if (!household) return;
    if (!guestId) return acceptsNewGuests(household) && { household_id: householdId };
    return store.guests.find(g => g.id === guestId && g.household_id === householdId && !g.archived_at);
  }
  function openGuestEditor(householdId, guestId, trigger) {
    const guest = editableGuestRecord(householdId, guestId);
    if (!guest || !trigger.isConnected || window.RSVP_POPUPS.get(guestEditorKey)) return;
    const actor = user;
    const dialog = window.RSVP_POPUPS.create(guestEditorKey, { class: "household-details-dialog guest-details-dialog" }, trigger);
    dialog.dataset.householdId = householdId;
    if (guestId) dialog.dataset.guestId = guestId;
    const title = guestId ? trigger.title : T("interface.messages.add_guest") + " · " + R.householdName(editableHousehold(householdId));
    const form = buildGuestEditor(guest, {
      manage: true,
      close: () => { if (dialog.open) dialog.close(); },
      onSave: () => { if (!guestId) expandedGroups.set("guests:" + householdId, true); },
    });
    form.id = guestEditorKey + "-form";
    dialog.addEventListener("close", () => {
      if (trigger.isConnected || activeTab !== "households" || !currentActor(actor)) return;
      const row = $("householdRows").querySelector('[data-household-id="' + CSS.escape(householdId) + '"]');
      const list = row?.querySelector(":scope > .household-expanded > .household-guests");
      const action = guestId ? '[data-guest-id="' + CSS.escape(guestId) + '"] .guest-pencil' : "[data-add-guest]";
      const focus = [list?.querySelector(action), list?.querySelector("summary"), row?.querySelector("summary"), $("householdsActive")]
        .find(control => control?.getClientRects().length && !control.disabled);
      focus?.focus({ preventScroll: true });
    });
    showHouseholdDialog(dialog, title, form, !!guestId);
  }
  function householdGuests(h, guests, householdsWithoutReplies, search) {
    const active = R.orderedGuests(guests.filter(g => !g.archived_at));
    const panel = householdList("guests", h.id,
      planningName(planningConfiguration().labels.guests) || T("interface.messages.guests"),
      active.map(g => g.first_name || g.last_name || T("interface.messages.unnamed_guest")),
      !!search && active.some(g => guestSearchName(g).includes(search)));
    if (householdsWithoutReplies.has(h.id)) {
      const label = T("interface.messages.add_guest");
      const add = iconAction("add", label, () => openGuestEditor(h.id, null, add), false, "edit-only");
      add.setAttribute("aria-haspopup", "dialog");
      add.dataset.addGuest = "";
      add.append(R.dom("span", {}, label));
      panel.querySelector("summary").append(add);
    }
    panel.append(buildGuestList(active, householdsWithoutReplies, search, h.primary_guest_id));
    return panel;
  }
  function guestSearchName(g) {
    return [g.first_name, g.last_name].join(" ").toLowerCase();
  }
  function buildGuestList(active, householdsWithoutReplies, search, primaryGuestId) {
    const list = R.dom("div", { class: "household-guest-list" });
    for (const [position, g] of active.entries()) {
      const entry = R.dom("div", { class: "household-guest-entry" });
      entry.dataset.guestId = g.id;
      const header = R.dom("div", { class: "household-guest-row" });
      const info = R.dom("div", { class: "household-guest-info" });
      const name = [g.courtesy_title, g.first_name, g.last_name]
        .filter(Boolean)
        .join(" ");
      info.append(
        R.dom("strong", {}, name || T("interface.messages.unnamed_guest")),
      );
      const meta = [
        g.id === primaryGuestId ? T("Primary household contact") : null,
        g.is_child ? T("interface.messages.child") : null,
        g.relation,
      ]
        .filter(Boolean)
        .join(" · ");
      info.append(R.dom("small", { class: "muted" }, meta));
      const contacts = R.dom("small", { class: "guest-contact-summary muted" });
      for (const [label, value] of [
        [T("interface.messages.phone"), g.phone],
        [T("interface.messages.guest_mobile"), g.mobile],
        [T("interface.messages.email"), g.email],
      ])
        if (value) contacts.append(R.dom("span", {}, label + ": " + value));
      const method = contactMethodLabel(g.preferred_contact_method);
      if (method) contacts.append(R.dom("span", {}, "(" + method + ")"));
      if (contacts.childElementCount) info.append(contacts);
      header.append(info);
      const order = R.dom("span", { class: "guest-order-actions edit-only" });
      for (const [direction, label, boundary] of [
        [
          -1,
          "Move guest up",
          position <= 0 || !!active[position - 1]?.is_child !== !!g.is_child,
        ],
        [
          1,
          "Move guest down",
          position === active.length - 1 ||
            !!active[position + 1]?.is_child !== !!g.is_child,
        ],
      ])
        order.append(
          iconAction(
            direction < 0 ? "up" : "down",
            T(label),
            () =>
              rpcAction(
                "admin_order_guest",
                {
                  p_guest_id: g.id,
                  p_direction: direction,
                  p_expected_order: active.map((guest) => guest.id),
                },
                T("Guest order saved"),
              ),
            boundary || !!search,
            "edit-only",
          ),
        );
      header.append(order);
      const pencil = iconAction("edit", T("interface.messages.edit_guest") + name,
        () => openGuestEditor(g.household_id, g.id, pencil), false, "edit-only guest-pencil");
      pencil.setAttribute("aria-haspopup", "dialog");
      entry.append(header);
      const management = guestManagement(g, householdsWithoutReplies);
      management.actions.prepend(pencil);
      header.append(management.actions);
      entry.append(management.form);
      list.append(entry);
    }
    if (!active.length)
      list.append(
        R.dom(
          "p",
          { class: "micro" },
          T("interface.messages.no_guests_assigned_to_this_household"),
        ),
      );
    return list;
  }

  function disclosure(title, extra = "") {
    const d = R.dom("details", { class: "admin-management " + extra });
    d.append(R.dom("summary", {}, title));
    return d;
  }
  async function managementRpc(name, args) {
    pendingManagementCalls++;
    try {
      const { data, error } = await R.adminRpc(name, args);
      if (error) throw error;
      return data;
    } finally {
      pendingManagementCalls--;
    }
  }
  async function readManualSend(saved) {
    const client = db;
    const { data: queue, error } = await client.from("invitation_send_queue")
      .select("id,household_id,status,revision,updated_at").eq("id", saved.id).maybeSingle();
    if (error) throw error;
    if (queue?.status !== "sent") return { queue, delivery: null };
    const { data: confirmation, error: confirmationError } = await client.from("invitation_deliveries")
      .select("id,queue_id,confirmed_by,confirmed_at,delivery_note").eq("queue_id", saved.id).maybeSingle();
    if (confirmationError || !confirmation) throw confirmationError || Error("Delivery confirmation is unavailable");
    let snapshot = saved;
    if (queue.revision !== saved.revision + 1) {
      // Another administrator may have edited and recorded this queue item.
      // Use that saved version only when it differs from our prepared copy.
      const { data, error: snapshotError } = await client.from("invitation_send_queue")
        .select("*").eq("id", saved.id).maybeSingle();
      if (snapshotError || !data || data.revision !== queue.revision)
        throw snapshotError || Error("Delivery snapshot is unavailable");
      snapshot = data;
    }
    return {
      queue: { ...snapshot, ...queue },
      delivery: {
        ...confirmation,
        recipient_snapshot: snapshot.recipient_snapshot,
        message_snapshot: {
          channel: snapshot.channel,
          subject: snapshot.message_subject,
          body: snapshot.message_body,
        },
      },
    };
  }
  function mergeManualSend(target, { queue, delivery }) {
    const index = target.queue?.findIndex(item => item.id === queue.id) ?? -1;
    if (index < 0 || target.queue[index].revision > queue.revision) return;
    target.queue[index] = { ...target.queue[index], ...queue };
    if (Array.isArray(target.deliveries) && !target.deliveries.some(item => item.queue_id === queue.id))
      target.deliveries.push(delivery);
  }
  function applyManualSend(result) {
    mergeManualSend(store, result);
    manualSendsDuringLoad?.set(result.queue.id, result);
    manualSendMarker = null;
    if (activeTab === "invites") manualSendInvitesOpen = true;
  }
  async function saveVersionedRecord(name, args, revision) {
    // Older servers omit this projection. Existing revision-aware records must
    // submit the exact value captured with the original form, even on retry.
    if (args.p_id && typeof revision === "string" && revision)
      args.p_values.expected_revision = revision;
    try {
      return await managementRpc(name, args);
    } catch (error) {
      if (error.code === "P0001" && error.message ===
          "This record changed since you opened it. Refresh to review the latest version.")
        throw Error(T("interface.messages.record_changed_edits_preserved"));
      throw error;
    }
  }
  function languages(current) {
    const list = store.languages.length
      ? store.languages
      : window.RSVP_I18N.languages;
    return list
      .filter((l) => l.enabled !== false || l.language_code === current)
      .sort(
        (a, b) =>
          (a.sort_order || 0) - (b.sort_order || 0) ||
          a.language_code.localeCompare(b.language_code),
      )
      .map((l) => [l.language_code, l.display_name]);
  }
  function planningConfiguration() {
    return store.settings?.planning_config || { groups: [], labels: {} };
  }
  function planningName(names) {
    return window.RSVP_I18N.resolve(names);
  }
  function groupLabel(id) {
    return (
      planningName(
        planningConfiguration().groups.find((group) => group.id === id)?.names,
      ) || id
    );
  }
  function planningLabel(key, count) {
    return (
      planningName(planningConfiguration().labels[key]) ||
      (count === 1 && key === "households" ? T("Household") :
       count === 1 && key === "guests" ? T("Guest") : T("interface.messages." + key))
    );
  }
  function householdGroupOrder(rows) {
    const ids = new Set(rows.map((h) => h.planning_group_id));
    return planningConfiguration()
      .groups.map((group) => group.id)
      .filter((id) => ids.has(id));
  }
  function editorSection(form, label, key, open, controls) {
    const group = R.dom("details", { class: "household-edit-section span-2" });
    if (form.classList.contains("guest-edit-form")) group.dataset.guestSection = key;
    else group.dataset.householdSection = key;
    group.open = open;
    const fields = R.dom("div", { class: "form-grid" });
    for (const control of controls) fields.append(control.closest("label") || control);
    group.append(R.dom("summary", {}, T(label)), fields);
    form.append(group);
    return fields;
  }
  function householdForm(h, contactChoice = null, { formKey = "household:" + (h.id || "new"), afterSave } = {}) {
    const f = managementForm();
    const revision = h.record_revision;
    f.dataset.formKey = formKey;
    f.classList.add("household-details-form");
    const name = field(
      f,
      T("interface.messages.name"),
      h.household_name,
      null,
      "text",
      true,
      140,
    );
    const lastName = field(f, T("interface.messages.last_name"), h.last_name || "", null, "text", false, 140);
    const planningGroup = field(
      f,
      T("Top-level group"),
      h.planning_group_id || householdRecords.activeGroup() || planningConfiguration().groups[0]?.id,
      planningConfiguration().groups.map((group) => [
        group.id,
        groupLabel(group.id),
      ]),
    );
    const group = field(
      f,
      T("interface.messages.relation_group"),
      h.relation_group_id,
      [
        ["", T("interface.messages.ungrouped")],
        ...ordered(store.relationGroups, "name")
          .filter(
            (g) =>
              !g.planning_group_id ||
              g.planning_group_id === planningGroup.value,
          )
          .map((g) => [g.id, g.name]),
      ],
    );
    const lang = field(
      f,
      T("interface.messages.household_language"),
      h.language || store.settings?.default_language || "en",
      languages(h.language),
    );
    const parent = field(
      f,
      T("interface.messages.parent_household"),
      h.parent_id,
      [["", T("interface.messages.none_top_level")]],
    );
    function parents() {
      const selected = parent.value || h.parent_id || "";
      parent.replaceChildren(
        R.dom("option", { value: "" }, T("interface.messages.none_top_level")),
      );
      for (const x of ordered(store.households, "household_name").filter(
        (x) =>
          x.id !== h.id &&
          !x.archived_at &&
          x.planning_group_id === planningGroup.value &&
          (x.relation_group_id || "") === group.value &&
          !isDescendantOf(x.id, h.id),
      ))
        parent.append(R.dom("option", { value: x.id }, R.householdName(x)));
      parent.value = [...parent.options].some((o) => o.value === selected)
        ? selected
        : "";
    }
    parents();
    planningGroup.addEventListener("change", () => {
      const previous = group.value;
      group.replaceChildren(
        R.dom("option", { value: "" }, T("interface.messages.ungrouped")),
        ...ordered(store.relationGroups, "name")
          .filter(
            (g) =>
              !g.planning_group_id ||
              g.planning_group_id === planningGroup.value,
          )
          .map((g) => R.dom("option", { value: g.id }, g.name)),
      );
      group.value = [...group.options].some((o) => o.value === previous)
        ? previous
        : "";
      parents();
    });
    group.addEventListener("change", parents);
    const phone = field(
      f,
      T("interface.messages.household_landline"),
      h.phone,
      null,
      "tel",
      false,
      80,
    );
    const address = field(
      f,
      T("interface.messages.postal_address"),
      h.postal_address,
      null,
      "textarea",
      false,
      1000,
    );
    const notes = field(
      f,
      T("interface.messages.household_notes"),
      h.notes,
      null,
      "textarea",
    );
    phone.closest("label").classList.add("span-2");
    const grouping = editorSection(f, "Grouping", "grouping", !h.id, [planningGroup, group, parent]);
    if (h.id && store.households.some(child => child.parent_id === h.id))
      grouping.append(R.dom("p", { class: "micro span-2" },
        T("interface.messages.grouping_changes_with_child_households_require_moving_the_childre")));
    const identity = editorSection(f, "Household", "household", true, [name, lastName, lang]);
    if (contactChoice) identity.append(contactChoice.row);
    // An unset override follows the primary contact, even when shared with another household.
    const selectedPrimary = () => {
      const draft = JSON.parse(contactChoice?.value.value || "{}");
      const guest = store.guests.find(g => g.id === draft.primary_guest_id);
      const contact = draft.primary_contact || store.contacts.find(c => c.id === draft.primary_contact_id);
      return { guest, contact };
    };
    const inherited = () => {
      const { guest, contact } = selectedPrimary();
      return window.RSVP_ADMIN_OVERVIEW.invitationService(contact, guest);
    };
    const preferred = invitationChoices("Preferred invitation format", h.invitation_method || inherited());
    preferred.box.classList.add("span-2");
    identity.append(preferred.box);
    const method = () => preferred.changed() ? preferred.read() : h.invitation_method;
    if (contactChoice) contactChoice.override = method;
    const validateFormat = () => {
      const { guest, contact } = selectedPrimary();
      const route = method();
      const valid = !route || (contact ? validPrimaryDelivery(contact.contact_type, route, contact.contact_value)
        : !guest || hasPrimaryGuestDelivery(guest, route));
      for (const radio of preferred.box.querySelectorAll("input[type=radio]"))
        radio.setCustomValidity(!valid && radio.checked ? T("Matching contact details required") : "");
    };
    preferred.box.addEventListener("change", validateFormat);
    contactChoice?.value.addEventListener("change", () => {
      if (!h.invitation_method && !preferred.changed()) preferred.set(inherited());
      validateFormat();
    });
    editorSection(f, "Additional details", "details", false, [phone, address, notes]);
    const invitations = can("invites") ? editorSection(f, "Invitations", "invitations", true, []) : f;
    const sessions = window.RSVP_ADMIN_HOUSEHOLD_SESSIONS.append(invitations, h, {
      R, T, getStore: displayStore, ordered, can, accommodation,
    });
    return saveForm(
      f,
      h.id
        ? T("Save")
        : T("interface.messages.create_household"),
      () => {
        const args = {
          p_id: h.id || null,
          p_values: {
            household_name: name.value.trim(),
            last_name: lastName.value.trim() || null,
            planning_group_id: planningGroup.value,
            relation_group_id: group.value || null,
            language: lang.value,
            parent_id: parent.value || null,
            phone: phone.value.trim(),
            postal_address: address.value.trim(),
            notes: notes.value.trim(),
          },
        };
        if (preferred.changed()) {
          const { guest, contact } = selectedPrimary();
          const preference = contact?.preferred_method || guest?.preferred_contact_method;
          args.p_values.invitation_method = preferred.read() === preference ? null : preferred.read();
        }
        if (sessions.changed()) Object.assign(args.p_values, sessions.read());
        const stayChanges = sessions.accommodationChanges?.();
        if (stayChanges?.length) args.p_values.accommodation_access = stayChanges;
        const foodAccess = sessions.foodChanges?.();
        if (foodAccess?.sessions.length) args.p_values.session_food_access = foodAccess.sessions;
        const foodChanged = foodAccess && foodAccess.enabled !== !!h.food;
        const primaryChanged =
          contactChoice &&
          contactChoice.value.value !==
            contactChoice.value.dataset.cleanOriginal;
        if (primaryChanged)
          Object.assign(args.p_values, JSON.parse(contactChoice.value.value));
        if (foodChanged || foodAccess?.sessions.length || primaryChanged) {
          return saveVersionedRecord("admin_save_household_with_food", {
            ...args,
            p_food: foodChanged ? foodAccess.enabled : null,
            p_expected_food: !!h.food,
          }, revision);
        }
        return saveVersionedRecord("admin_save_household", args, revision);
      },
      afterSave,
    );
  }
  function guestManagement(g, householdsWithoutReplies) {
    const box = R.dom("div", { class: "guest-management edit-only" });
    const panel = R.dom("div", { class: "guest-move-panel edit-only hidden" });
    if (!g.archived_at && householdsWithoutReplies.has(g.household_id)) {
      const f = managementForm();
      const move = iconAction(
        "move",
        T("interface.messages.move_guest"),
        () => {
          const opening = panel.classList.contains("hidden");
          panel.classList.toggle("hidden", !opening);
          move.setAttribute("aria-expanded", String(opening));
          if (opening) target.focus();
        },
        false,
        "edit-only",
      );
      move.setAttribute("aria-expanded", "false");
      box.append(move);
      const target = field(
        f,
        T("interface.messages.destination_household"),
        "",
        [
          ["", T("interface.messages.choose_household")],
          ...ordered(store.households, "household_name")
            .filter(h => h.id !== g.household_id && householdsWithoutReplies.has(h.id))
            .map((h) => [h.id, R.householdName(h)]),
        ],
        "text",
        true,
      );
      f.append(
        R.dom(
          "p",
          { class: "micro span-2" },
          T(
            "interface.messages.current_session_invitations_are_preserved_as_individual_overrides",
          ),
        ),
      );
      saveForm(f, T("interface.messages.move_guest"), async () => {
        if (
          !await window.RSVP_INLINE.confirm(T(
              "interface.messages.move_this_guest_and_preserve_their_current_session_invitations",
            ), { action: "Move guest" })
        )
          return false;
        await managementRpc("admin_move_guest", {
          p_guest_id: g.id,
          p_household_id: target.value,
        });
      });
      panel.append(f);
    }
    return { actions: box, form: panel };
  }
  function whatsappOption(enabled) {
    const label = R.dom("label", { class: "checkbox-label invitation-whatsapp" });
    const check = R.dom("input", { type: "checkbox" });
    check.checked = enabled;
    label.append(check, R.dom("span", {}, T("Use WhatsApp")));
    return { label, check };
  }
  function contactFormat(makeSelect, method, allowOther = false) {
    const options = [
      ["", T("interface.messages.unspecified")],
      ...window.RSVP_INVITATION_TEXT.formatOptions(T).map(([value, text]) => [value, text]),
    ];
    if (allowOther && ["postal", "manual"].includes(method))
      options.push([method, contactMethodLabel(method)]);
    const select = makeSelect(T("Invitation format"), method === "whatsapp" ? "messages" : method, options);
    const { label, check } = whatsappOption(method === "whatsapp");
    select.closest("label").after(label);
    const update = () => { label.hidden = select.value !== "messages"; };
    select.addEventListener("change", update);
    update();
    return { select, whatsapp: label, read: () => select.value === "messages" && check.checked ? "whatsapp" : select.value || null };
  }
  function invitationChoices(title, method) {
    const box = R.dom("fieldset", { class: "invitation-formats" });
    const cards = R.dom("div", { class: "invitation-format-choices" });
    const { label, check } = whatsappOption(false);
    const radios = window.RSVP_INVITATION_TEXT.formatOptions(T).map(([value, name, description]) => {
      const card = R.dom("label");
      const radio = R.dom("input", { type: "radio", name: "invitation-format", value });
      const text = R.dom("span");
      text.append(R.dom("strong", {}, name), R.dom("small", { class: "muted" }, description));
      card.append(radio, text);
      cards.append(card);
      return radio;
    });
    box.append(R.dom("legend", {}, T(title)), cards, label);
    function read() {
      const selected = radios.find(radio => radio.checked)?.value;
      return selected === "messages" && check.checked ? "whatsapp" : selected || null;
    }
    function update() { label.hidden = !radios[0].checked; }
    let initial;
    function set(route) {
      for (const radio of radios) radio.checked = radio.value === window.RSVP_ADMIN_OVERVIEW.invitationFormat(route);
      check.checked = route === "whatsapp";
      initial = read();
      update();
    }
    set(method);
    box.addEventListener("change", update);
    return { box, read, set, changed: () => read() !== initial };
  }
  function contactMethodLabel(method) {
    return {
      messages: T("Photo & Text"),
      whatsapp: T("Photo & Text") + " · WhatsApp",
      sms: T("Text-Only"),
      email: T("interface.messages.email"),
      postal: T("interface.messages.postal"),
      manual: T("interface.messages.manual"),
    }[method];
  }
  function householdPrimaryGuest(h) {
    return store.guests.find(
      (g) =>
        g.id === h.primary_guest_id &&
        !g.is_child &&
        !g.archived_at &&
        store.households.some(
          (source) => source.id === g.household_id && !source.archived_at,
        ),
    );
  }
  function householdPrimaryContact(h) {
    return store.contacts.find(
      (c) =>
        c.household_id === h.id && c.is_household_primary && !c.archived_at,
    );
  }
  function primaryContactChannel(contact) {
    const fallback = {
      email: "email",
      phone: "messages",
      postal: "postal",
      other: "manual",
    }[contact.contact_type];
    return contact.contact_type === "phone" &&
      ["whatsapp", "sms"].includes(contact.preferred_method)
      ? contact.preferred_method
      : fallback;
  }
  function contactSection(h, primaryGuest, primaryName) {
    const section = R.dom("div", { class: "contact-section" });
    const contacts = store.contacts.filter(
      (c) =>
        c.household_id === h.id && !c.archived_at,
    );
    if (!contacts.length && !primaryGuest) return null;
    if (primaryGuest) {
      const method = contactMethodLabel(h.invitation_method || primaryGuest.preferred_contact_method);
      const primary = R.dom("div", {
        class: "household-primary-contact view-only",
      });
      primary.append(
        R.dom("small", { class: "micro" }, T("Primary household contact")),
        R.dom("strong", {}, primaryName + (method ? " (" + method + ")" : "")),
        householdProfile([
          [T("interface.messages.email"), primaryGuest.email],
          [T("interface.messages.phone"), primaryGuest.phone],
          [T("interface.messages.guest_mobile"), primaryGuest.mobile],
        ]),
      );
      section.append(primary);
    }
    const list = R.dom("div", { class: "contact-list" });
    const types = {
      email: T("interface.messages.email"),
      phone: T("interface.messages.phone"),
      postal: T("interface.messages.postal_address"),
      other: T("interface.messages.other"),
    };
    for (const c of contacts) {
      const card = R.dom("article", {
        class: "contact-card" + (c.is_household_primary ? " view-only" : ""),
      });
      card.dataset.contactId = c.id;
      const header = R.dom("div", { class: "contact-card-header" });
      const info = R.dom("div", { class: "contact-card-info" });
      const name =
        c.contact_name ||
        types[c.contact_type] ||
        T("interface.messages.contact");
      info.append(
        R.dom("strong", {}, name),
        R.dom("span", { class: "contact-card-value" }, c.contact_value),
      );
      const meta = R.dom("div", { class: "contact-card-meta" });
      meta.append(
        R.dom(
          "span",
          {},
          [
            types[c.contact_type] || c.contact_type,
            contactMethodLabel(c.is_household_primary && h.invitation_method || c.preferred_method),
            c.language_code?.toUpperCase(),
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      if (c.guest_id) {
        const g = store.guests.find((g) => g.id === c.guest_id);
        const source = store.households.find((h) => h.id === g?.household_id);
        meta.append(
          R.dom(
            "span",
            { class: "tag" },
            T("interface.messages.guest") +
              (source ? " · " + R.householdName(source) : ""),
          ),
        );
      }
      if (c.is_household_primary)
        meta.append(
          R.dom("span", { class: "tag" }, T("Primary household contact")),
        );
      else if (c.is_primary)
        meta.append(
          R.dom("span", { class: "tag" }, T("interface.messages.primary")),
        );
      if (c.archived_at)
        meta.append(
          R.dom("span", { class: "tag" }, T("interface.messages.archived")),
        );
      info.append(meta);
      header.append(info);
      const editor = R.dom("div", { class: "contact-editor edit-only hidden" });
      editor.id = "contact-editor-" + c.id;
      if (!h.archived_at) {
        const actions = R.dom("div", {
          class: "contact-card-actions edit-only",
        });
        if (!c.archived_at) {
          const edit = iconAction(
            "edit",
            T("interface.messages.edit_contact") + name,
            () => {
              const opening = editor.classList.contains("hidden");
              if (opening) {
                editor.replaceChildren(
                  contactForm(h, c, () => {
                    editor.classList.add("hidden");
                    edit.setAttribute("aria-expanded", "false");
                    edit.focus();
                  }),
                );
              }
              editor.classList.toggle("hidden", !opening);
              edit.setAttribute("aria-expanded", String(opening));
              if (opening) editor.querySelector("input")?.focus();
            },
            false,
            "edit-only",
          );
          edit.setAttribute("aria-expanded", "false");
          edit.setAttribute("aria-controls", editor.id);
          actions.append(edit);
        }
        actions.append(archiveButton("household_contacts", c));
        header.append(actions);
      }
      card.append(header, editor);
      list.append(card);
    }
    if (contacts.length) section.append(list);
    return section;
  }
  function validPrimaryDelivery(type, method, value) {
    const detail = value?.trim() || "";
    return (
      (type === "email" &&
        method === "email" &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(detail)) ||
      (type === "phone" &&
        ["messages", "sms", "whatsapp"].includes(method) &&
        /^\+?[\d .()/-]+$/.test(detail) &&
        detail.replace(/\D/g, "").length >= 5)
    );
  }
  function hasPrimaryGuestDelivery(guest, method = guest.preferred_contact_method) {
    return method === "email"
      ? validPrimaryDelivery("email", method, guest.email)
      : validPrimaryDelivery("phone", method, guest.mobile);
  }
  let contactPickerSequence = 0;
  function contactGuestPicker(h, onSelect, getOverride) {
    const picker = disclosure(
      T("From guest list"),
      "contact-guest-search primary-picker-section",
    );
    const label = R.dom("label", {}, T("interface.messages.search_guests"));
    const search = R.dom("input", {
      type: "search",
      placeholder: T("interface.messages.guest_name_or_household"),
    });
    search.maxLength = 200;
    search.setAttribute("aria-label", T("interface.messages.search_guests"));
    search.autocomplete = "off";
    const options = R.dom("div", {
      class: "contact-guest-results",
      id: "contact-guest-results-" + ++contactPickerSequence,
    });
    search.setAttribute("aria-controls", options.id);
    label.append(search);
    const hint = R.dom("p", { class: "micro" });
    hint.setAttribute("role", "status");
    picker.append(label, hint, options);
    function guestLabel(g) {
      return (
        [g.first_name, g.last_name].filter(Boolean).join(" ") ||
        T("interface.messages.unnamed_guest")
      );
    }
    function renderResults() {
      const normalize = (value) =>
        String(value)
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLocaleLowerCase()
          .replaceAll("ß", "ss")
          .replaceAll("æ", "ae")
          .replaceAll("ø", "o")
          .replaceAll("ð", "d");
      const query = normalize(search.value.trim());
      const matches = store.guests
        .filter(
          (g) =>
            !g.archived_at &&
            !g.is_child &&
            g.household_id !== h.id &&
            store.households.some(
              (source) => source.id === g.household_id && !source.archived_at,
            ),
        )
        .filter((g) =>
          normalize(
            [
              guestLabel(g),
              R.householdName(store.households.find((source) => source.id === g.household_id)),
            ].join(" "),
          ).includes(query),
        )
        .sort(
          (a, b) =>
            guestLabel(a).localeCompare(guestLabel(b)) ||
            a.id.localeCompare(b.id),
        );
      options.replaceChildren();
      hint.textContent = matches.length
        ? T("interface.messages.showing_count_of_total_matching_guests", {
            count: Math.min(matches.length, 10),
            total: matches.length,
          })
        : T("interface.messages.no_active_guests_match_this_search");
      for (const g of matches.slice(0, 10)) {
        const household = store.households.find(
          (source) => source.id === g.household_id,
        );
        const eligible = hasPrimaryGuestDelivery(g, getOverride() || g.preferred_contact_method);
        const button = R.dom("button", {
          type: "button",
          class: "contact-guest-option",
          disabled: !eligible,
        });
        button.setAttribute(
          "aria-label",
          T("interface.messages.select_guest") +
            guestLabel(g) +
            " — " +
            R.householdName(household),
        );
        button.append(
          R.dom("strong", {}, guestLabel(g)),
          R.dom("small", {}, R.householdName(household)),
        );
        if (!eligible)
          button.append(
            R.dom("small", {}, T("Matching contact details required")),
          );
        button.addEventListener("click", () => onSelect(g));
        options.append(button);
      }
    }
    search.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        options.querySelector("button:not(:disabled)")?.focus();
      }
      if (event.key === "Escape") {
        event.preventDefault();
        picker.open = false;
        picker.querySelector("summary").focus();
      }
    });
    search.addEventListener("input", renderResults);
    picker.addEventListener("toggle", () => {
      if (picker.open) {
        renderResults();
        search.focus();
      }
    });
    return picker;
  }
  function contactFields(f, h, c, primaryOnly = false) {
    f.classList.add("contact-form");
    const name = field(
      f,
      T("interface.messages.contact_name"),
      c.contact_name,
      null,
      "text",
      false,
      140,
    );
    const type = field(
      f,
      T("interface.messages.contact_type"),
      c.contact_type || "email",
      [
        ["email", T("interface.messages.email")],
        ["phone", T("interface.messages.phone")],
        ...(primaryOnly
          ? []
          : [
              ["postal", T("interface.messages.postal_address")],
              ["other", T("interface.messages.other")],
            ]),
      ],
    );
    const value = field(
      f,
      T("interface.messages.contact_details"),
      c.contact_value,
      null,
      "text",
      true,
      1000,
    );
    value.closest("label").classList.add("span-2");
    const lang = field(
      f,
      T("interface.messages.contact_language"),
      c.language_code,
      [
        ["", T("interface.messages.household_default")],
        ...languages(c.language_code),
      ],
    );
    const method = contactFormat((...args) => field(f, ...args), c.preferred_method, !primaryOnly);
    function checkType() {
      const selected = method.read();
      const compatible = !selected || selected === "manual" || type.value === window.RSVP_INVITATION_TEXT.contactType(selected);
      method.select.setCustomValidity(compatible ? "" : T("Matching contact details required"));
    }
    method.select.addEventListener("change", checkType);
    type.addEventListener("change", checkType);
    checkType();
    return () => ({
      guest_id: c.guest_id || null,
      contact_name: name.value.trim(),
      contact_type: type.value,
      contact_value: value.value.trim(),
      language_code: lang.value || null,
      preferred_method: method.read(),
      is_primary: !!c.is_primary,
    });
  }
  function contactForm(h, c, onCancel = null) {
    const f = managementForm(),
      values = contactFields(f, h, c);
    saveForm(
      f,
      c.id
        ? T("Save")
        : T("interface.messages.create_contact"),
      () =>
        managementRpc("admin_save_contact", {
          p_id: c.id || null,
          p_household_id: h.id,
          p_values: values(),
        }),
    );
    const actions = f.querySelector(".form-actions");
    actions.classList.add("contact-form-actions");
    if (onCancel)
      f.querySelector("[data-discard]").addEventListener("click", onCancel);
    return f;
  }
  function householdContactChoice(h, panelId = "primary-contact-picker-" + h.id) {
    const title = T("Primary household contact"),
      row = R.dom("div", { class: "household-contact-row span-2" });
    const choice = R.dom("input", { type: "hidden" });
    const picker = { row, value: choice };
    const current = householdPrimaryContact(h);
    const saved = JSON.stringify(
      current
        ? { primary_contact_id: current.id }
        : { primary_guest_id: h.primary_guest_id || null },
    );
    choice.value = saved;
    const guestName = (g) =>
      [g.first_name, g.last_name].filter(Boolean).join(" ") ||
      T("interface.messages.unnamed_guest");
    const contactName = (c) => c.contact_name || c.contact_value;
    function update(next) {
      window.RSVP_POPUPS.get(panelId)?.close();
      choice.value = JSON.stringify(next);
      choice.dispatchEvent(new Event("change", { bubbles: true }));
      row.querySelector("button")?.focus();
    }
    function render() {
      const draft = JSON.parse(choice.value);
      const guest = store.guests.find((g) => g.id === draft.primary_guest_id);
      const contact =
        draft.primary_contact ||
        store.contacts.find((c) => c.id === draft.primary_contact_id);
      const name = guest
        ? guestName(guest)
        : contact
          ? contactName(contact)
          : "";
      row.replaceChildren(choice, R.dom("strong", {}, title));
      const actions = R.dom("div", { class: "household-primary-actions" });
      if (name) {
        const edit = R.dom(
          "button",
          { type: "button", class: "household-contact-link" },
          T("interface.messages.edit"),
        );
        edit.setAttribute("aria-label", T("Edit primary contact"));
        edit.addEventListener("click", () => open(edit, name));
        const remove = R.dom(
          "button",
          { type: "button", class: "household-contact-link" },
          T("Remove assignment"),
        );
        remove.setAttribute("aria-label", T("Remove assignment"));
        remove.prepend(actionGlyph("unlink"));
        remove.addEventListener("click", () =>
          update({ primary_guest_id: null }),
        );
        actions.append(R.dom("span", {}, name));
        if (choice.value !== saved)
          actions.append(R.dom("small", { class: "micro" }, T("Unsaved")));
        actions.append(edit, remove);
      } else {
        const add = R.dom(
          "button",
          { type: "button", class: "btn secondary" },
          T("interface.messages.add_contact"),
        );
        add.addEventListener("click", () => open(add));
        actions.append(add);
        if (choice.value !== saved)
          actions.append(R.dom("small", { class: "micro" }, T("Unsaved")));
      }
      const opener = actions.querySelector("button");
      opener.setAttribute("aria-haspopup", "dialog");
      opener.setAttribute("aria-expanded", "false");
      row.append(actions);
    }
    function open(button, currentName) {
      const owner = row.closest("dialog");
      if (!owner?.open || window.RSVP_POPUPS.get(panelId)) return;
      const panel = window.RSVP_POPUPS.create(panelId, { id: panelId, class: "household-primary-picker" }, button);
      const header = R.dom("header", { class: "rsvp-popup-header" });
      const labels = R.dom("div");
      const heading = R.dom("h2", { id: panelId + "-heading" }, title);
      const close = R.dom("button", { type: "button", class: "rsvp-popup-close", title: T("Close") }, "×");
      close.setAttribute("aria-label", T("Close"));
      close.addEventListener("click", () => panel.close());
      labels.append(R.dom("p", { class: "rsvp-popup-household" }, [R.householdName(h), currentName].filter(Boolean).join(" · ")), heading);
      header.append(labels, close);
      panel.setAttribute("aria-labelledby", heading.id);
      const closeWithOwner = () => panel.close();
      owner.addEventListener("close", closeWithOwner);
      panel.addEventListener("close", () => {
        owner.removeEventListener("close", closeWithOwner);
        button.setAttribute("aria-expanded", "false");
      }, { once: true });
      button.setAttribute("aria-expanded", "true");
      const getOverride = () => picker.override?.();
      const draft = JSON.parse(choice.value);
      const selected =
        draft.primary_contact ||
        store.contacts.find((c) => c.id === draft.primary_contact_id) ||
        {};
      const household = disclosure(
        T("From your household"),
        "primary-picker-section",
      );
      const choices = R.dom("div", { class: "contact-guest-results" });
      const members = ordered(
        store.guests.filter(
          (g) => g.household_id === h.id && !g.archived_at && !g.is_child,
        ),
        "first_name",
      );
      const savedContacts = ordered(
        store.contacts.filter((c) => c.household_id === h.id && !c.archived_at),
        "contact_name",
      );
      function renderChoices() {
        const override = getOverride();
        function addOption(name, method, next) {
          const option = R.dom("button", {
            type: "button",
            class: "contact-guest-option",
            disabled: !method,
          });
          const isCurrent = next.primary_guest_id ? next.primary_guest_id === draft.primary_guest_id
            : next.primary_contact_id === draft.primary_contact_id;
          if (isCurrent) option.setAttribute("aria-current", "true");
          option.append(
            R.dom("strong", {}, (isCurrent ? "✓ " : "") + name),
            R.dom("small", {}, method ? contactMethodLabel(method) : T("Matching contact details required")),
          );
          option.addEventListener("click", () => update(next));
          if (isCurrent) choices.prepend(option);
          else choices.append(option);
        }
        for (const g of members) {
          const method = override || g.preferred_contact_method;
          addOption(guestName(g), hasPrimaryGuestDelivery(g, method) && method, { primary_guest_id: g.id });
        }
        for (const c of savedContacts) {
          const method = override || c.preferred_method;
          addOption(contactName(c), validPrimaryDelivery(c.contact_type, method, c.contact_value) && method, { primary_contact_id: c.id });
        }
        if (!choices.childElementCount)
          choices.append(R.dom("p", { class: "micro" }, T("No household contacts to choose from.")));
      }
      renderChoices();
      household.append(choices);
      household.open = true;
      const guests = contactGuestPicker(h, (guest) => {
        if (hasPrimaryGuestDelivery(guest, getOverride() || guest.preferred_contact_method))
          update({ primary_guest_id: guest.id });
      }, getOverride);
      const create = disclosure(selected.id ? T("Edit primary contact") : T("New contact"), "primary-picker-section");
      const editor = managementForm(),
        values = contactFields(editor, h, selected, true);
      const hint = R.dom(
        "p",
        { class: "micro span-2" },
        T(
          "Photo & Text and Text-Only use a mobile number. Email uses an email address.",
        ),
      );
      const use = R.dom(
        "button",
        { type: "submit", class: "btn" },
        T("Use contact"),
      );
      function check() {
        const contact = values();
        use.disabled = !validPrimaryDelivery(
          contact.contact_type,
          getOverride() || contact.preferred_method,
          contact.contact_value,
        );
      }
      editor.append(hint);
      editor.addEventListener("input", check);
      editor.addEventListener("change", check);
      check();
      editor.addEventListener("submit", (event) => {
        event.preventDefault();
        if (use.disabled) return;
        const contact = values();
        if (selected.id) contact.id = selected.id;
        update({ primary_contact: contact });
      });
      const cancel = R.dom(
        "button",
        { type: "button", class: "btn secondary" },
        T("Cancel"),
      );
      cancel.addEventListener("click", () => panel.close());
      formActions(editor, use, cancel);
      create.append(editor);
      const body = R.dom("div", { class: "rsvp-popup-content" });
      body.append(household, guests, create);
      panel.append(header, body);
      owner.append(panel);
      panel.openInline();
      household.querySelector("summary").focus({ preventScroll: true });
    }
    choice.addEventListener("change", render);
    render();
    return picker;
  }
  const logView = window.RSVP_ADMIN_LOG_ENTRIES.create({ R, T, getStore: displayStore, makeTable });
  let logEntries = [],
    logCursor = null,
    logAppliedFilters = null,
    logActor = "all",
    logGeneration = 0;
  const logChoiceIds = ["logCategory", "logAction"];
  function logSelected(id) {
    return [...$(id + "Options").querySelectorAll("input:checked")].map((input) => input.value);
  }
  function renderLogChoices(id, values, labelFor) {
    const list = $(id + "Options");
    const controls = [...list.querySelectorAll("input")];
    if (values.length === controls.length && values.every((value, i) => controls[i].value === value)) {
      controls.forEach((input) => { input.nextElementSibling.textContent = labelFor(input.value); });
      if (!values.length) list.textContent = T("interface.messages.no_log_entries_match_these_filters");
      return;
    }
    const selected = new Set(logSelected(id));
    const focused = list.contains(document.activeElement) ? document.activeElement.value : null;
    const choices = values.map((value) => {
      const label = R.dom("label");
      const input = R.dom("input", { type: "checkbox", value });
      input.checked = selected.has(value);
      label.append(input, R.dom("span", {}, labelFor(value)));
      return label;
    });
    list.replaceChildren(...choices);
    if (!values.length) list.textContent = T("interface.messages.no_log_entries_match_these_filters");
    if (focused != null)
      (choices.find((choice) => choice.firstElementChild.value === focused)?.firstElementChild || $(id).querySelector("summary"))
        .focus({ preventScroll: true });
  }
  function renderLogFilterCaptions() {
    const actor = logActor === "guest" ? T("interface.messages.log_guest_activity")
      : logActor === "admin" ? T("interface.messages.log_admin_activity") : "";
    for (const [id, names, scope, all] of [
      ["logCategory", logSelected("logCategory").map(logView.categoryName), actor, "interface.messages.all_categories"],
      ["logAction", logSelected("logAction").map(logView.actionName), "", "interface.messages.all_actions"],
    ]) {
      const caption = $(id + "Caption");
      const selection = names.length > 2 ? T("interface.messages.invites_count_selected", { count: names.length }) : names.join(", ");
      caption.textContent = [scope, selection].filter(Boolean).join(" · ") || T(all);
      caption.title = [scope, names.join(", ")].filter(Boolean).join(" · ");
    }
    for (const button of $("logActorChoices").querySelectorAll("button"))
      button.setAttribute("aria-pressed", String(button.dataset.logActor === logActor));
  }
  function resetLogChoices(actor = "all") {
    logActor = actor;
    for (const id of logChoiceIds)
      for (const input of $(id + "Options").querySelectorAll("input")) input.checked = false;
    renderLogFilterCaptions();
  }
  function logDateBoundary(value, next = false) {
    if (!value) return null;
    let date = value;
    if (next) {
      const d = new Date(value + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() + 1);
      date = d.toISOString().slice(0, 10);
    }
    return R.zonedInstant(
      date + "T00:00",
      store.settings?.timezone || "Atlantic/Faroe",
    );
  }
  const invitationCodes = window.RSVP_ADMIN_INVITATION_CODES.create({
    R, T, logDateBoundary, logTime: logView.logTime, contactMethodLabel,
    active: () => activeTab === "settings" && activeSettingsTab === "logs" &&
      currentActor(eventDataActor) && can("full") && !$("invitationCodesPanel").hidden,
    openHousehold: (id, status) => openHouseholdRecord(id, status),
  });
  function loadLogTab() {
    if (!can("full")) return;
    if (!$("invitationCodesPanel").hidden) return invitationCodes.load();
    invitationCodes.clear();
    return loadLogs(true);
  }
  async function loadLogs(reset = true) {
    if (reset && !$("logFilters").reportValidity()) return;
    renderLogChoices("logCategory", logView.categories, logView.categoryName);
    renderLogFilterCaptions();
    const generation = ++logGeneration;
    $("logMore").disabled = true;
    $("logApply").disabled = true;
    $("logStatus").textContent = T("interface.messages.loading_logs");
    try {
      const filters = reset ? {
        p_search: $("logSearch").value.trim(),
        p_categories: logSelected("logCategory"),
        p_actions: logSelected("logAction"),
        p_actor: logActor,
        p_from: logDateBoundary(window.RSVP_ADMIN_LOG_DATES.isoValue($("logFrom"))),
        p_to: logDateBoundary(window.RSVP_ADMIN_LOG_DATES.isoValue($("logTo")), true),
      } : logAppliedFilters;
      if (!filters) return;
      const { data, error } = await R.adminRpc("admin_query_logs_filtered", {
        ...filters,
        p_before_at: reset ? null : logCursor?.occurred_at || null,
        p_before_key: reset ? null : logCursor?.event_key || null,
        p_limit: 50,
      });
      if (error) throw error;
      if (generation !== logGeneration) return;
      const incoming = data?.entries || [];
      logEntries = reset ? incoming : [...logEntries, ...incoming];
      logCursor = logEntries.at(-1) || null;
      logAppliedFilters = filters;
      logView.render(logEntries);
      const actions = [...new Set([...(data?.actions || []), ...logSelected("logAction")])];
      renderLogChoices("logAction", actions, logView.actionName);
      $("logMore").classList.toggle("hidden", !data?.has_more);
      $("logStatus").textContent = "";
    } catch (error) {
      if (generation !== logGeneration) return;
      $("logStatus").textContent = R.safeError(error);
      if (reset) {
        logEntries = [];
        logAppliedFilters = null;
        logView.render(logEntries);
      }
      $("logMore").classList.add("hidden");
    } finally {
      if (generation === logGeneration) {
        $("logMore").disabled = false;
        $("logApply").disabled = false;
      }
    }
  }

  document.addEventListener("rsvp:time-format", () => {
    window.RSVP_ADMIN_PREFERENCES.refreshDatePickers($("adminApp"));
    if (logEntries.length) logView.render(logEntries);
    if (!localEditors.hasUnsaved()) renderAll();
  });
  function adminTime(value) {
    return value
      ? window.RSVP_ADMIN_PREFERENCES.formatDate(
          value,
          window.RSVP_I18N?.language || "en",
          store.settings?.timezone || "Atlantic/Faroe",
        )
      : "—";
  }
  function actorName(id) {
    return (
      store.admins.find((a) => a.user_id === id)?.name ||
      T("interface.messages.administrator")
    );
  }
  const rsvpView = window.RSVP_ADMIN_RSVP.create({
    R, T, getStore: () => store, can, ordered, disclosure, makeTable,
    adminTime, managementRpc, reload, show, iconAction, buildGuestEditor,
  });
  const { draft: invitationDraft, render: renderInvitationTemplates } =
    window.RSVP_ADMIN_INVITATION_TEMPLATES.create({
      R,
      T,
      actionGlyph,
      getStore: () => store,
      can,
      languages,
      disclosure,
      expandedGroups,
      row,
      managementForm,
      field,
      saveForm,
      managementRpc,
      show,
      reload,
    });
  const {
    section: deliverySection,
    invitationSection,
    saveReady: saveReadyDelivery,
  } = window.RSVP_ADMIN_DELIVERY_RECORD.create({
    R,
    T,
    getStore: () => store,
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
    changeToDraft: (household, record) => bulkInvitesView.changeToDraft(household, record),
    viewInInvites: (householdId, recordId) => {
      tab("invites");
      invitesView.openHousehold(householdId, recordId);
    },
    focusInInvitation: (householdId, recordId) => invitesView.focusInvitation(householdId, recordId),
  });
  function householdSummary(h, guests, primaryGuest) {
    const active = guests.filter((g) => !g.archived_at).length;
    return [
      T(active === 1 ? "{count} guest" : "{count} guests", { count: active }),
      h.language?.toUpperCase(),
      h.archived_at
        ? T("interface.messages.archived")
        : active
          ? primaryGuest
            ? null
            : T("interface.messages.missing_contact")
          : T("interface.messages.grouping_household"),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  function invitationOverview(h, sessionId, overviewStore = store) {
    const primary = householdPrimaryContact(h);
    return window.RSVP_ADMIN_OVERVIEW.invitationOverview(overviewStore, h, {
      primary,
      guest: householdPrimaryGuest(h),
      contactChannel: primary ? primaryContactChannel(primary) : null,
      sessionId,
    });
  }
  function editableHousehold(id) {
    return can("households", "edit") && store.households.find(h => h.id === id && !h.archived_at);
  }
  function editableInvitedHousehold(id) {
    return can("invites") && editableHousehold(id);
  }
  function editHouseholdFromInvites(householdId, trigger) {
    openHouseholdEditor(householdId, trigger, { fromInvites: true });
  }
  function showHouseholdDialog(dialog, title, form, editing) {
    const heading = R.dom("h2", { id: dialog.dataset.popupKey + "-heading" }, title);
    if (editing) window.RSVP_INLINE.markAction(heading, "edit");
    dialog.setAttribute("aria-labelledby", heading.id);
    formFeedback(form);
    form.saveActions.querySelector('button[type="submit"]').setAttribute("form", form.id);
    form.addEventListener("invalid", event => {
      for (let parent = event.target.parentElement; parent && parent !== form; parent = parent.parentElement)
        if (parent.tagName === "DETAILS") parent.open = true;
    }, true);
    dialog.addEventListener("close", () => {
      for (const editor of dialog.querySelectorAll("form")) window.RSVP_I18N.markClean(editor);
    });
    const scroll = R.dom("div", { class: "household-editor-scroll" });
    scroll.append(form);
    dialog.append(heading, scroll, form.saveActions);
    $("adminApp").append(dialog);
    dialog.openInline();
    form.querySelector("input")?.focus({ preventScroll: true });
  }
  function openHouseholdEditor(householdId, trigger, { fromInvites = false, defaults = {} } = {}) {
    const key = fromInvites ? "invites-household-details" : "household-details", actor = user;
    const creating = !fromInvites && householdId === null;
    if (creating && (trigger.hidden || !can("households", "edit"))) return;
    const household = creating ? defaults : fromInvites ? editableInvitedHousehold(householdId) : editableHousehold(householdId);
    if (!household || !trigger.isConnected || window.RSVP_POPUPS.get(key)) return;
    const dialog = window.RSVP_POPUPS.create(key, { class: "household-details-dialog" }, trigger);
    if (!creating) dialog.dataset.householdId = householdId;
    const title = creating ? T("interface.messages.add_household")
      : T("interface.messages.household_details") + " · " + R.householdName(household);
    const choice = creating ? null : householdContactChoice(household, key + "-picker-" + householdId);
    const form = householdForm(household, choice, {
      formKey: key + ":" + (householdId || "new"),
      afterSave: () => { if (dialog.open) dialog.close(); },
    });
    form.id = fromInvites ? key + "-form" : "household-form-" + (householdId || "new");
    if (form.querySelector(".household-stays")) dialog.dataset.requiresAccommodation = "true";
    if (creating) form.classList.add("hierarchy-create-household");
    form.saveActions.querySelector("[data-discard]").addEventListener("click", () => {
      if (form.getAttribute("aria-busy") !== "true") dialog.close();
    });
    if (!fromInvites) form.saveActions.classList.add("household-form-footer");
    if (!fromInvites && !creating) {
      const archive = archiveButton("households", household);
      const remove = R.dom("button", { type: "button", class: "danger", title: T("Delete household") });
      remove.setAttribute("aria-label", remove.title);
      remove.setAttribute("aria-haspopup", "dialog");
      footerAction(form, archive, T("Archive"));
      footerAction(form, remove);
      let reviewing = false;
      form.updateLifecycleActions = () => {
        archive.disabled = remove.disabled = reviewing || form.hasCleanSaveChanges() || form.getAttribute("aria-busy") === "true";
      };
      remove.addEventListener("click", async () => {
        if (remove.disabled || !editableHousehold(householdId) || form.hasCleanSaveChanges()) return;
        reviewing = true;
        form.updateLifecycleActions();
        try {
          await householdRecords.preview(household, remove, form);
        } catch (error) {
          if (dialog.open) formFeedback(form, "error", T(R.safeError(error)));
        } finally {
          reviewing = false;
          form.updateLifecycleActions();
        }
      });
    }
    dialog.addEventListener("close", () => {
      if (trigger.isConnected || activeTab !== (fromInvites ? "invites" : "households") || !currentActor(actor)) return;
      const row = fromInvites
        ? $("inviteRows").querySelector('[data-invite-household="' + CSS.escape(householdId) + '"]')
        : $("householdRows").querySelector('[data-household-id="' + CSS.escape(householdId) + '"]');
      const focus = [row?.querySelector(fromInvites ? ".invite-edit-household:enabled" : ".household-pencil:enabled"),
        row?.querySelector(".invite-preview"), row?.querySelector(":scope > summary"),
        $(fromInvites ? "inviteViewOptions" : "householdsActive")].find(control => control?.getClientRects().length);
      focus?.focus({ preventScroll: true });
    });
    showHouseholdDialog(dialog, title, form, !creating);
  }
  const invitesView = window.RSVP_ADMIN_INVITES.create({
    R,
    T,
    foodItemName,
    getStore: () => store,
    getOverviewStore,
    updateStatistics: statisticsView.refreshCounts,
    getActor: () => user?.id || null,
    getSelectionControl: id => bulkInvitesView.selectionControl(id),
    getSelectAllControl: () => bulkInvitesView.selectAllControl(),
    clearSelection: () => bulkInvitesView.clearSelection({ focus: false }),
    getSentState: id => bulkInvitesView.sentState(id),
    householdActions: (id, override) => bulkInvitesView.householdActions(id, override),
    invitationChoices,
    actionGlyph,
    retrySent: id => bulkInvitesView.retrySent(id),
    onVisibleHouseholds: ids => { bulkInvitesView.syncVisible(ids); bulkInvitesView.render(); },
    ordered,
    invitationOverview,
    planningConfiguration,
    groupLabel,
    languages,
    canPreviewGuest: () => A.canPreviewGuest(),
    can,
    iconAction,
    editHousehold: editHouseholdFromInvites,
    openInvitationTemplates: () => {
      if (!A.settingsAllowed("templates")) return;
      activeSettingsTab = "templates";
      tab("settings");
      qs('[data-settings-tab="templates"]').focus();
    },
    openInvitationHeadline: () => {
      if (!can("languages")) return;
      tab("language");
      const heading = $("contentTranslationTabs").querySelector('[data-translation-tab="welcome"]');
      heading?.focus();
      heading?.click();
    },
    setDisclosure,
    deliverySection,
    invitationSection,
    managementRpc,
    openRsvp: rsvpView.open,
    openStay: (id, venue) => {
      if (!accommodation.canView()) return;
      tab("accommodation");
      accommodation.reset(id, venue);
    },
    householdFacts: h => shortcutsView.householdFacts(h),
    adminTime,
    show,
  });
  function shortcutApiBase() {
    try {
      const backend = new URL(R.config().supabaseUrl);
      if (backend.protocol !== "https:" || backend.username || backend.password || backend.search || backend.hash || !["", "/"].includes(backend.pathname)) return null;
      return backend.origin + "/functions/v1/invitation-shortcuts";
    } catch (_) { return null; }
  }
  const shortcutsView = window.RSVP_ADMIN_SHORTCUTS.create({
    R,
    T,
    getStore: () => store,
    getActor: () => user?.id || null,
    can,
    managementRpc,
    reload,
    adminTime,
    show,
    apiBase: shortcutApiBase,
    isSecure: () => window.isSecureContext && Boolean(shortcutApiBase()),
    confirm: (message, trigger, action) => window.RSVP_INLINE.confirm(message, { trigger, action }),
  });
  const photoActivityHost = R.dom("div", { id: "photoActivityInline", class: "photo-activity-inline", hidden: true });
  const adminActivity = window.RSVP_ADMIN_ACTIVITY?.create({
    R, T, host: $("adminActivity"), photoHost: photoActivityHost, glyph: actionGlyph,
    onClearCompleted: () => photoSharingView?.clearCompletedActivity(),
    navigate(source) {
      if (!currentActor(user) || !A.tabAllowed(source)) return;
      tab(source);
      qs('.admin-main-tabs [data-tab="' + source + '"]')?.focus({ preventScroll: true });
    },
  });
  const bulkInvitesView = window.RSVP_ADMIN_BULK_INVITES.create({
    R, T, getStore: () => store, getActor: () => signingOut ? null : user?.id || null, can, managementRpc,
    saveReady: saveReadyDelivery,
    reload: () => reload({ showFeedback: false }),
    readManualSend, applyManualSend,
    onManualSendChange: (ids, options) => invitesView.refreshSentRows(ids, options),
    onQueueChange: counts => adminActivity?.update("invites", counts),
    primaryContact: householdPrimaryContact, primaryGuest: householdPrimaryGuest, invitationDraft,
    getVisibleHouseholdIds: () => invitesView.getVisibleHouseholdIds(),
    getListContext: () => invitesView.listContext(),
    followUp: (kind, id, trigger) => invitesView.followUp(kind, id, trigger),
    foodAccessForSelection: (ids, trigger) => foodAccess.open(trigger, undefined, new Set(ids)),
    accommodationForSelection: (ids, trigger) => accommodation.openManage({
      ids: new Set(ids), trigger, title: T("interface.messages.invites_count_selected", { count: ids.length }),
    }),
    exportResponses: ids => invitesView.exportResponses(ids),
    onSelectionChange: () => invitesView.render(),
  });
  const compactRead = window.RSVP_ADMIN_READ_SUMMARIES.create({ R, T, getStore: () => store, adminTime, planningName });
  const transportSecurity = window.RSVP_TRANSPORT_SECURITY?.create(
    document.querySelector('[data-transport-security="settings"]'),
    {
      T,
      getActor: () => can("settings") ? user?.id || null : null,
      canEdit: () => can("settings", "edit"),
      getToken: async () => (await db?.auth.getSession())?.data?.session?.access_token,
    },
  );
  const experimentalView = window.RSVP_ADMIN_EXPERIMENTAL.create({
    R, T, getStore: () => store, getActor: () => user?.id || null, can,
    managementRpc, reload, show,
    onChange: (settings, previous) => {
      if (settings.apple_shortcuts_enabled !== previous.apple_shortcuts_enabled) {
        shortcutsView.clear();
        shortcutsView.render();
      }
      if (settings.show_database_connection !== previous.show_database_connection)
        databaseView.render();
    },
  });
  const photoSharingView = window.RSVP_PHOTO_SHARING && window.RSVP_ADMIN_PHOTO_SHARING?.create({
    R, T, can, iconAction, actionGlyph, photoSharing: window.RSVP_PHOTO_SHARING,
    settingsHost: $("photoSharingSettings"),
    guestOptionsHost: $("photoGuestSettings"),
    reviewHost: $("photoReviewHost"),
    reviewEnabled: () => store.settings?.photos_enabled !== false,
    activityHost: photoActivityHost,
    getActor: () => currentActor(user) ? user.id : null,
    onQueueChange: counts => adminActivity?.update("photos", counts),
    getHouseholdName: id => can("households") && R.householdName(store.households.find(household => household.id === id)),
  });
  const databaseView = window.RSVP_ADMIN_DATABASE.create({
    R, T, getStore: () => store, getActor: () => user?.id || null,
    can, rpc: managementRpc, adminTime, onMessage: show, iconAction,
    confirm: window.RSVP_INLINE.confirmIrreversible,
    downloadSafetyBackup: (...args) => window.RSVP_ADMIN_TOOLS.downloadSafetyBackup(...args),
    reload: () => returnToInvitesAfterDatabaseChange("Application data cleared. The event is unpublished."),
    signOut: async () => {
      window.RSVP_ADMIN_TOOLS.completeDatabaseChange();
      const result = await db.auth.signOut({ scope: "local" });
      if (result.error) throw result.error;
      A.clear(); user = null;
      shortcutsView.clear(); bulkInvitesView.clear(); transportSecurity?.clear(); experimentalView.clear(); databaseView.clear();
      location.replace(new URL("setup.html", R.siteRoot));
      return true;
    },
  });
  function renderInvitationHierarchy(
    list,
    tree,
    visible,
    drawRow,
    scope,
    forceOpen = false,
  ) {
    for (const groupKey of householdGroupOrder(tree)) {
      const groupHouseholds = tree.filter(
        (h) => h.planning_group_id === groupKey,
      );
      if (!groupHouseholds.some((h) => visible.has(h.id))) continue;
      const groupSection = R.dom("details", {
        class: "hierarchy-section tree-disclosure",
      });
      if (scope)
        setDisclosure(
          groupSection,
          scope + ":planning-group:" + groupKey,
          true,
          forceOpen,
        );
      else groupSection.open = true;
      groupSection.append(
        R.dom(
          "summary",
          { class: "tree-planning-group" },
          groupLabel(groupKey),
        ),
      );
      const groupBody = R.dom("div", { class: "tree-children" });
      groupSection.append(groupBody);
      list.append(groupSection);
      const groups = [
        ...new Set(groupHouseholds.map((h) => h.relation_group_id || "")),
      ].sort((a, b) => {
        const ar = store.relationGroups.find((g) => g.id === a),
          br = store.relationGroups.find((g) => g.id === b);
        return (
          (ar?.sort_order || 0) - (br?.sort_order || 0) ||
          (ar?.name || "").localeCompare(br?.name || "")
        );
      });
      for (const gid of groups) {
        const members = groupHouseholds.filter(
          (h) => (h.relation_group_id || "") === gid,
        );
        if (!members.some((h) => visible.has(h.id))) continue;
        const group = R.dom("details", {
          class: "hierarchy-group tree-disclosure",
        });
        if (scope)
          setDisclosure(
            group,
            scope + ":group:" + groupKey + ":" + gid,
            true,
            forceOpen,
          );
        else group.open = true;
        group.append(
          R.dom(
            "summary",
            { class: "tree-group" },
            householdGroupName(members[0]),
          ),
        );
        const body = R.dom("div", { class: "tree-children" });
        group.append(body);
        groupBody.append(group);
        const visited = new Set();
        function draw(h, parent) {
          if (visited.has(h.id) || !visible.has(h.id)) return;
          visited.add(h.id);
          drawRow(h, parent);
          const children = ordered(
            members.filter((c) => c.parent_id === h.id && c.id !== h.id),
            "household_name",
          );
          if (children.some((c) => visible.has(c.id))) {
            const nested = R.dom("div", {
              class: "tree-children invite-nested-rows",
            });
            parent.append(nested);
            children.forEach((c) => draw(c, nested));
          }
        }
        ordered(
          members.filter((h) => !members.some((p) => p.id === h.parent_id)),
          "household_name",
        ).forEach((h) => draw(h, body));
        ordered(members, "household_name").forEach((h) => draw(h, body));
      }
    }
  }
  function householdProfile(fields) {
    const profile = R.dom("dl", {
      class: "household-profile-summary compact-household-profile",
    });
    for (const [label, value, width] of fields) {
      if (!value?.trim()) continue;
      const field = R.dom("div", {
        class: "household-profile-field" + (width ? " profile-wide" : ""),
      });
      field.append(R.dom("dt", {}, label), R.dom("dd", {}, value));
      profile.append(field);
    }
    return profile;
  }
  function openHierarchyEditor(host, key, label, value, save) {
    const parent = host.closest("details");
    if (parent) parent.open = true;
    let form = [...host.children].find((n) => n.dataset.formKey === key);
    if (form) {
      form.querySelector("input")?.focus();
      return;
    }
    form = managementForm();
    form.classList.add("hierarchy-inline-editor");
    form.dataset.formKey = key;
    const input = field(form, label, value, null, "text", true, 140);
    saveForm(form, T("interface.messages.save"), () =>
      save(input.value.trim()),
    );
    if (host.lifecycleButton && !key.includes(":new:"))
      footerAction(form, host.lifecycleButton);
    form
      .querySelector("[data-discard]")
      ?.addEventListener("click", () => form.remove());
    host.prepend(form);
    input.focus();
  }
  function householdContactInfo(h) {
    const primary = householdPrimaryGuest(h), saved = householdPrimaryContact(h);
    const name = primary ? [primary.first_name, primary.last_name].filter(Boolean).join(" ")
      : saved?.contact_name || saved?.contact_value;
    const channel = h.invitation_method || window.RSVP_ADMIN_OVERVIEW.invitationService(saved, primary);
    const value = saved?.contact_value || (channel === "email" ? primary?.email : primary?.mobile)
      || primary?.phone || primary?.email;
    return { primary, saved, name, channel, caption: [name, value !== name && value].filter(Boolean).join(" · ") };
  }
  function householdDetails(h, guests, contact = householdContactInfo(h), reveal = false) {
    const label = T("interface.messages.household_details");
    const editor = h.archived_at ? disclosure(label, "household-inline-editor")
      : R.dom("details", { class: "household-inline-editor household-list" });
    if (!h.archived_at) editor.append(householdListHeading(label, contact.caption));
    editor.dataset.householdDetailKey = "household-details:" + h.id;
    setDisclosure(editor, editor.dataset.householdDetailKey, !!h.archived_at, reveal);
    const summary = R.dom("div", { class: "household-compact-reading" });
    function line(label, text) {
      if (!text) return;
      const row = R.dom("div", { class: "household-reading-line" });
      row.append(R.dom("small", { class: "muted" }, label), R.dom("span", {}, text));
      summary.append(row);
    }
    line(T("Primary household contact"), contact.caption);
    line(T("Invitation format"), contactMethodLabel(contact.channel));
    line(T("interface.messages.household_language"), languages(h.language).find(([key]) => key === h.language)?.[1] || h.language);
    line(T("interface.messages.relation_group"), [groupLabel(h.planning_group_id),
      store.relationGroups.find(g => g.id === h.relation_group_id)?.name,
      R.householdName(store.households.find(parent => parent.id === h.parent_id))].filter(Boolean).join(" → "));
    line(T("interface.messages.household_landline"), h.phone);
    line(T("interface.messages.postal_address"), h.postal_address);
    const descendants = store.households.filter(x => !x.archived_at && isDescendantOf(x.id, h.id));
    if (descendants.length) {
      const count = store.guests.filter(g => !g.archived_at && descendants.some(x => x.id === g.household_id)).length;
      line(T("interface.messages.child_households"),
        T(descendants.length === 1 ? "{count} sub-household" : "{count} sub-households", { count: descendants.length })
          + " · " + T(count === 1 ? "{count} guest in sub-households" : "{count} guests in sub-households", { count }));
    }
    if (can("invites")) {
      const members = guests.filter(g => !g.archived_at);
      const invited = [], meals = [];
      const food = can("food") && h.food && window.RSVP_ADMIN_HOUSEHOLD_SESSIONS.foodAccess(h, store);
      for (const session of ordered(store.sessions.filter(s => s.is_active), "name")) {
        const assigned = store.defaults.find(d => d.household_id === h.id && d.session_id === session.id)?.is_invited;
        const included = members.filter(g => store.overrides.find(o =>
          o.guest_id === g.id && o.session_id === session.id)?.is_invited ?? assigned);
        if (!included.length && (members.length || !assigned)) continue;
        const partial = included.length !== members.length;
        invited.push(translatedName("session", session.id, session.name) + (partial ? " (" + included.map(g => g.first_name).join(", ") + ")" : ""));
        if (food && session.food_mode !== "none" && food.choice(session, true).initial) meals.push(translatedName("session", session.id, session.name));
      }
      line(T("Sessions"), invited.join(" · "));
      if (food) line(T("food.messages.food_access"), store.sessions.length ? meals.join(" · ") : T("Event menu"));
    }
    const stays = accommodation.summary(h);
    if (!h.archived_at && accommodation.canView()) {
      const access = store.locations.filter(v => !v.archived_at && v.accommodation_enabled &&
        h.accommodation_venues?.includes(v.id)).map(v => translatedName("venue", v.id, v.name));
      line(T("Accommodation access"), access.join(" · "));
    }
    if (stays) {
      line(T("Accommodation"), stays);
      summary.lastElementChild.lastElementChild.dataset.householdStay = h.id;
    }
    line(T("interface.messages.household_notes"), h.notes);
    editor.append(summary);
    if (!h.archived_at) {
      const contacts = contactSection(h, contact.primary, contact.name);
      if (contacts) {
        const details = disclosure(T("Contacts"), "household-contact-list");
        details.append(contacts);
        editor.append(details);
      }
      if (can("invites") && store.queue.some(q => q.household_id === h.id)) editor.append(deliverySection(h));
    }
    return editor;
  }
  function openHouseholdRecord(id, status) {
    if (!can("full") || !can("households")) return;
    tab("households");
    return householdRecords.reveal(id, status);
  }
  function householdCount(count) {
    return count === 1 ? T("1 household") : T("interface.messages.count_households", { count });
  }
  const renderHouseholdView = window.RSVP_PHOTO_ALBUM.createListView({
    R, T, name: "householdView", before: $("householdOrder"), list: $("householdRows"),
  });

  function renderHouseholds() {
    renderHouseholdView();
    const box = $("householdRows");
    box.replaceChildren();
    const search = $("householdSearch").value.trim().toLowerCase();
    box.dataset.search = $("householdSearch").value;
    const all = store.households.filter(h => !h.archived_at);
    const byId = new Map(all.map((h) => [h.id, h]));
    const contacts = new Map(all.map(h => [h.id, householdContactInfo(h)]));
    const contactMatch = h => !!search && contacts.get(h.id).caption.toLowerCase().includes(search);
    // Extending an invitation only opens the new questions. Additions
    // still require an organizer correction from the RSVP popup.
    const submitted = new Set(store.submissions.map(s => s.household_id));
    const householdsWithoutReplies = new Set(all.filter(h => acceptsNewGuests(h, submitted.has(h.id))).map(h => h.id));
    const matched = new Set(
      all
        .filter((h) => {
          const guests = store.guests.filter((g) => g.household_id === h.id && !g.archived_at);
          return contactMatch(h) || [
            R.householdName(h),
            h.language,
            ...guests.map(guestSearchName),
          ]
            .join(" ")
            .toLowerCase()
            .includes(search);
        })
        .map((h) => h.id),
    );
    const visible = new Set(matched);
    if (search)
      for (const id of matched) {
        let h = byId.get(id);
        const seen = new Set();
        while (h?.parent_id && !seen.has(h.id)) {
          seen.add(h.id);
          visible.add(h.parent_id);
          h = byId.get(h.parent_id);
        }
      }
    const directoryGroups = [];
    for (const [topIndex, topGroup] of planningConfiguration().groups.entries()) {
      const groupKey = topGroup.id;
      const groupHouseholds = all.filter(
        (h) => h.planning_group_id === groupKey,
      );
      const label = groupLabel(groupKey);
      const entry = { id: groupKey, label, count: groupHouseholds.filter(h => matched.has(h.id)).length };
      directoryGroups.push(entry);
      if (search && !groupHouseholds.some((h) => visible.has(h.id))) continue;
      const groupSection = R.dom("details", {
        class: "hierarchy-section tree-disclosure",
      });
      groupSection.dataset.treeKey = "planning-group:" + groupKey;
      setDisclosure(groupSection, groupSection.dataset.treeKey, true, !!search);
      const heading = R.dom("summary", { class: "tree-planning-group" });
      heading.append(
        R.dom("span", {}, label),
        R.dom(
          "small",
          { class: "tree-count" },
          householdCount(entry.count),
        ),
      );
      groupSection.append(heading);
      const planningGroupBody = R.dom("div", { class: "tree-children" });
      const topActions = R.dom("span", {
        class: "hierarchy-actions edit-only",
      });
      heading.append(topActions);
      const savePlanning = (config) =>
        managementRpc("admin_save_planning_configuration", {
          p_config: config,
          p_expected_config: store.settings.planning_config,
          p_preset: store.settings.event_type,
          p_expected_preset: store.settings.event_type,
        });
      if (can("settings", "edit")) {
        for (const direction of [-1, 1])
          topActions.append(
            iconAction(
              direction < 0 ? "up" : "down",
              T(direction < 0 ? "Move group up" : "Move group down"),
              async () => {
                const config = structuredClone(planningConfiguration());
                const next = topIndex + direction;
                [config.groups[topIndex], config.groups[next]] = [
                  config.groups[next],
                  config.groups[topIndex],
                ];
                await savePlanning(config);
                await reload();
              },
              !!search || topIndex + direction < 0 ||
                topIndex + direction >= planningConfiguration().groups.length,
              "edit-only group-order",
            ),
          );
        topActions.append(
          iconAction(
            "edit",
            T("Edit group"),
            () =>
              openHierarchyEditor(
                planningGroupBody,
                "top:" + groupKey,
                T("Top-level group"),
                groupLabel(groupKey),
                async (name) => {
                  const config = structuredClone(planningConfiguration());
                  config.groups.find((g) => g.id === groupKey).names[
                    window.RSVP_I18N.language || "en"
                  ] = name;
                  await savePlanning(config);
                },
              ),
            false,
            "edit-only",
          ),
        );
        topActions.append(
          iconAction(
            "delete",
            T("Delete group"),
            async () => {
              if (
                planningConfiguration().groups.length <= 1 ||
                store.households.some(
                  (h) => h.planning_group_id === groupKey,
                ) ||
                store.relationGroups.some(
                  (g) => g.planning_group_id === groupKey,
                )
              ) {
                show(T("interface.messages.group_not_empty"), "error");
                return;
              }
              if (!await window.RSVP_INLINE.confirmDelete(label))
                return;
              const config = structuredClone(planningConfiguration());
              config.groups = config.groups.filter((g) => g.id !== groupKey);
              await savePlanning(config);
              await reload();
            },
            false,
            "edit-only danger",
          ),
        );
        planningGroupBody.lifecycleButton = topActions.lastElementChild;
        planningGroupBody.lifecycleButton.remove();
      }
      if (can("households", "edit"))
        topActions.insertBefore(householdRecords.addMenu(entry), topActions.querySelector("button:not(.group-order)"));
      const groups = R.relationGroupOrder(
        groupKey,
        groupHouseholds,
        store.relationGroups,
      );
      for (const groupId of groups) {
        const members = groupHouseholds.filter(
          (h) => (h.relation_group_id || "") === groupId,
        );
        const visibleMembers = members.filter((h) => visible.has(h.id));
        if (search && !visibleMembers.length) continue;
        const groupBox = R.dom("details", {
          class: "hierarchy-group tree-disclosure",
        });
        groupBox.dataset.treeKey = "group:" + groupKey + ":" + groupId;
        groupBox.dataset.relationGroupId = groupId;
        setDisclosure(groupBox, groupBox.dataset.treeKey, true, !!search);
        const groupTitle = R.dom("summary", { class: "tree-group" });
        const relation = store.relationGroups.find(g => g.id === groupId);
        const groupName = R.dom("span", {}, relation?.name || T("interface.messages.ungrouped"));
        const count = R.dom("small", { class: "tree-count" },
          householdCount(members.filter(h => matched.has(h.id)).length));
        if (relation && !relation.planning_group_id)
          count.append(" · ", T("interface.messages.shared_group"));
        groupName.append(" ", count);
        const groupActions = R.dom("span", { class: "hierarchy-actions edit-only" });
        groupTitle.append(groupName, groupActions);
        groupBox.append(groupTitle);
        const groupBody = R.dom("div", { class: "tree-children" });
        if (can("households", "edit")) {
          if (relation)
            for (const direction of [-1, 1])
              groupActions.append(
                iconAction(
                  direction < 0 ? "up" : "down",
                  T(direction < 0 ? "Move group up" : "Move group down"),
                  async () => {
                    await managementRpc("admin_manage_relation_group", {
                      p_action: "move",
                      p_id: relation.id,
                      p_planning_group_id: groupKey,
                      p_direction: direction,
                      p_expected: relation,
                    });
                    await reload();
                  },
                  !!search || groups.indexOf(groupId) + direction < 0 ||
                    groups.indexOf(groupId) + direction >= groups.length,
                  "edit-only group-order",
                ),
              );
          groupActions.append(householdRecords.addMenu(entry, groupId));
          if (relation) {
            groupActions.append(
              iconAction(
                "edit",
                T("Edit group"),
                () => {
                  groupBox.open = true;
                  openHierarchyEditor(
                    groupBody,
                    "relation:" + groupId,
                    T("interface.messages.relation_group"),
                    relation.name,
                    (name) =>
                      managementRpc("admin_manage_relation_group", {
                        p_action: "save",
                        p_id: relation.id,
                        p_name: name,
                        p_expected: relation,
                      }),
                  );
                },
                false,
                "edit-only",
              ),
            );
            groupActions.append(
              iconAction(
                "delete",
                T("Delete group"),
                async () => {
                  if (
                    store.households.some(
                      (h) => h.relation_group_id === groupId,
                    )
                  ) {
                    show(T("interface.messages.group_not_empty"), "error");
                    return;
                  }
                  if (
                    !await window.RSVP_INLINE.confirmDelete(relation.name)
                  )
                    return;
                  await managementRpc("admin_manage_relation_group", {
                    p_action: "delete",
                    p_id: relation.id,
                    p_expected: relation,
                  });
                  await reload();
                },
                false,
                "edit-only danger",
              ),
            );
            groupBody.lifecycleButton = groupActions.lastElementChild;
            groupBody.lifecycleButton.remove();
          }
        }
        const visited = new Set();
        function draw(h, container, depth) {
          if (visited.has(h.id) || !visible.has(h.id)) return;
          visited.add(h.id);
          const children = ordered(
            members.filter((m) => m.parent_id === h.id && m.id !== h.id && visible.has(m.id)),
            "household_name",
          );
          // Every household can expand to show and edit its individual guests.
          const node = R.dom("details", { class: "household-tree-node" });
          node.dataset.treeKey = "household:" + h.id;
          node.dataset.householdId = h.id;
          setDisclosure(node, node.dataset.treeKey, false, !!search);
          const card = R.dom("summary", { class: "household-node" });
          const primary = R.dom("div", { class: "household-node-main" });
          const info = R.dom("div", { class: "household-node-name" });
          info.append(
            R.dom(
              "strong",
              {},
              R.householdName(h) || T("interface.messages.unnamed_household"),
            ),
          );
          const guests = store.guests.filter((g) => g.household_id === h.id);
          const contact = contacts.get(h.id);
          info.append(
            R.dom(
              "small",
              { class: "muted" },
              householdSummary(h, guests, contact.primary || contact.saved),
            ),
          );
          primary.append(info);
          const actions = R.dom("div", { class: "household-actions" });
          const editor = householdDetails(h, guests, contact, contactMatch(h));
          const pencil = iconAction("edit", T("interface.messages.edit_household") +
            (R.householdName(h) || T("interface.messages.unnamed_household")), () => {
              openHouseholdEditor(h.id, pencil);
            }, false, "edit-only household-pencil");
          pencil.setAttribute("aria-haspopup", "dialog");
          editor.querySelector("summary").append(pencil);
          const siblings = ordered(
            members.filter(
              (m) => m.parent_id === h.parent_id && !m.archived_at,
            ),
            "household_name",
          );
          const pos = siblings.findIndex((m) => m.id === h.id);
          actions.append(
            btn(
              "↑",
              T("interface.messages.move_household_up"),
              () =>
                rpcAction(
                  "admin_move_household",
                  { p_household_id: h.id, p_direction: -1 },
                  T("interface.messages.household_order_saved"),
                ),
              !!search || pos <= 0,
            ),
            btn(
              "↓",
              T("interface.messages.move_household_down"),
              () =>
                rpcAction(
                  "admin_move_household",
                  { p_household_id: h.id, p_direction: 1 },
                  T("interface.messages.household_order_saved"),
                ),
              !!search || pos >= siblings.length - 1,
            ),
          );
          primary.append(actions);
          card.append(primary);
          const expanded = R.dom("div", { class: "household-expanded" });
          expanded.append(editor, householdGuests(h, guests, householdsWithoutReplies, search));
          if (children.length) {
            const section = householdList("children", h.id, T("interface.messages.child_households"),
              children.map(child => R.householdName(child) || T("interface.messages.unnamed_household")), !!search);
            const childList = R.dom("div", { class: "tree-children" });
            children.forEach((child) => draw(child, childList, depth + 1));
            section.append(childList);
            expanded.append(section);
          }
          node.append(card, expanded);
          container.append(node);
        }
        ordered(
          members.filter(
            (h) => !h.parent_id || !members.some((p) => p.id === h.parent_id),
          ),
          "household_name",
        ).forEach((h) => draw(h, groupBody, 0));
        visibleMembers
          .filter((h) => !visited.has(h.id))
          .forEach((h) => draw(h, groupBody, 0));
        groupBox.append(groupBody);
        planningGroupBody.append(groupBox);
      }
      groupSection.append(planningGroupBody);
      Object.assign(entry, { section: groupSection, heading, actions: topActions, body: planningGroupBody });
      box.append(groupSection);
    }
    householdRecords.renderGroups(directoryGroups);
  }
  function claimedQuantity(item) {
    return store.claims
      .filter((c) => c.food_item_id === item.id)
      .reduce((n, c) => n + c.quantity, 0);
  }
  function foodCategoriesSorted() {
    // Dishes are assigned by the stored name. Localize only the visible tree.
    const paths = new Map();
    return R.foodCategoryTree(ordered(store.foodCategories, "name")).map(category => {
      const displayName = translatedName("food-category", category.id, category.name);
      const path = [paths.get(category.parent_id), displayName].filter(Boolean).join(" / ");
      paths.set(category.id, path);
      return { ...category, displayName, path, sourcePath: category.path };
    });
  }
  function foodItemName(item) {
    return translatedName("food", item.id, item.name_en) || T("interface.messages.unnamed_item");
  }
  function foodMenuCategories() {
    const categories = foodCategoriesSorted(),
      known = new Set(categories.map((c) => c.name));
    const unregistered = [
      ...new Set(
        store.food.map((f) => f.category || "").filter((c) => !known.has(c)),
      ),
    ].sort();
    return [
      ...categories.map((c) => ({ ...c, registered: true })),
      ...unregistered.map((name) => ({ name, id: null, registered: false })),
    ];
  }
  function foodMenuItems(category) {
    return ordered(
      store.food.filter((item) => (item.category || "") === category),
      "name_en",
    );
  }
  function foodCategoryOptions(select, current) {
    foodCategoriesSorted().forEach((category) =>
      select.append(
        R.dom(
          "option",
          { value: category.name },
          category.path || category.name,
        ),
      ),
    );
    if (current && !store.foodCategories.some((c) => c.name === current))
      select.append(
        R.dom(
          "option",
          { value: current },
          current + T("interface.messages.unregistered"),
        ),
      );
    select.value = current || "";
  }
  function foodTypeOptions(current) {
    const names = [
      ...new Set([
        ...R.foodTypes,
        ...store.foodTypes.filter(type => !type.archived_at).map(type => type.name),
        ...(current ? [current] : []),
      ]),
    ];
    return names.map((name) => [name, foodTypeLabel(name)]);
  }
  function foodTypeLabel(name, quantity) {
    const singular = {
      "Batch(s)": "Batch",
      "Piece(s)": "Piece",
      "Tray(s)": "Tray",
      "Packet(s)": "Packet",
      Kg: "Kg",
      Grams: "Gram",
    };
    if (R.foodTypes.includes(name)) {
      if (
        quantity === 1 &&
        !store.content.some(
          (row) =>
            row.content_key === "ui:" + window.RSVP_I18N.unitSource(name),
        )
      )
        return T(singular[name]);
      return T(name);
    }
    const values = Object.fromEntries(
      store.content
        .filter((c) => c.content_key === "ui:Food type: " + name)
        .map((c) => [c.language_code, c.content_value]),
    );
    return window.RSVP_I18N.resolve(values) || name;
  }
  function fillNewFoodTypes(selected = "Piece(s)") {
    const select = $("newFoodType");
    select.replaceChildren();
    for (const [value, label] of foodTypeOptions())
      select.append(R.dom("option", { value }, label));
    select.value = selected || "Piece(s)";
  }
  function attachFoodUnitTools(type) {
    const typeTools = R.dom("span", { class: "food-type-tools" });
    const manageTypes = iconAction(
      "edit",
      T("interface.messages.manage_types"),
      () => openFoodTypes(type, manageTypes),
      false,
      "edit-only",
    );
    typeTools.append(manageTypes);
    const unitLabel = type.parentElement,
      unitControl = R.dom("span", { class: "food-unit-control" });
    unitControl.append(type, typeTools);
    unitLabel.append(unitControl);
    return manageTypes;
  }
  async function changeFoodUnit(button, name, action, next = null) {
    if (!can("food", "edit") || button.disabled) return;
    button.disabled = true;
    try {
      await managementRpc("admin_manage_food_unit", { p_name: name, p_action: action, p_new_name: next });
      await reload();
      show(T("Saved"), "success");
    } catch (error) {
      show(R.safeError(error), "error");
    } finally {
      button.disabled = false;
    }
  }
  function renderFoodManagement() {
    const host = $("foodUnitsHost"), archive = $("foodArchiveHost");
    if (!can("food")) {
      host.replaceChildren();
      archive.replaceChildren();
      return;
    }
    // Keep an in-progress name intact during background refreshes.
    if (!can("food", "edit") || (!host.querySelector("form")?.matches('[aria-busy="true"], [data-editing]') &&
        !host.querySelector("input")?.value)) openFoodTypes(null, null, host);
    archive.replaceChildren();
    for (const item of store.food.filter(f => f.archived_at)) {
      const row = R.dom("div", { class: "panel-heading" });
      row.append(R.dom("strong", {}, foodItemName(item)), R.dom("small", {}, item.category || ""));
      const controls = lifecycleControls("food_items", item);
      if (controls) row.append(controls);
      archive.append(row);
    }
    for (const type of store.foodTypes.filter(t => t.archived_at)) {
      const row = R.dom("div", { class: "panel-heading" });
      row.append(R.dom("strong", {}, type.name), R.dom("small", {}, T("Unit")));
      if (can("food", "edit")) {
        const restore = R.dom("button", { type: "button", class: "btn secondary" }, T("Restore"));
        restore.addEventListener("click", () => changeFoodUnit(restore, type.name, "restore"));
        row.append(restore);
      }
      archive.append(row);
    }
    if (!archive.children.length) archive.append(R.dom("p", { class: "muted" }, T("No archived records")));
  }
  function openFoodTypes(select, trigger, host = null) {
    const key = "organizer-food:units";
    if (!host && (!can("food", "edit") || window.RSVP_POPUPS.get(key))) return;
    host?.replaceChildren();
    const dialog = host || window.RSVP_POPUPS.create(key, {
      class: "food-recipe-dialog food-type-manager",
    }, trigger);
    if (!host) dialog.dataset.foodAccess = "edit";
    dialog.setAttribute("aria-label", T("interface.messages.manage_types"));
    dialog.append(
      R.dom("h2", {}, T("interface.messages.manage_types")),
      R.dom(
        "p",
        { class: "micro" },
        T("interface.messages.shared_food_types_help"),
      ),
    );
    const list = R.dom("div");
    dialog.append(list);
    function renderTypes() {
      list.replaceChildren();
      for (const [name, label] of foodTypeOptions()) {
        const row = R.dom("div", { class: "type-manager-row" }),
          info = R.dom("div");
        info.append(R.dom("strong", {}, label));
        if (label !== name && !R.foodTypes.includes(name))
          info.append(R.dom("small", { class: "micro" }, " · " + name));
        row.append(
          info,
          R.dom(
            "small",
            { class: "micro" },
            T(R.foodTypes.includes(name) ? "Built-in" : "Custom"),
          ),
        );
        if (host && can("food", "edit") && !R.foodTypes.includes(name)) {
          const used = store.food.filter(item => item.quantity_type === name).length;
          row.append(iconAction("edit", T("Edit") + " · " + label, () => beginRename(name)));
          if (!used) row.append(iconAction("archive", T("Archive") + " · " + label,
            event => changeFoodUnit(event.currentTarget, name, "archive")));
        }
        if (can("languages"))
          row.append(
            iconAction("language", T("Translate") + " · " + label, () => {
              if (!host) dialog.close();
              tab("language");
              window.RSVP_ADMIN_TOOLS.selectFoodType(name);
            }),
          );
        list.append(row);
      }
    }
    renderTypes();
    if (!can("food", "edit")) return;
    const form = R.dom("form", { class: "type-manager-add" }),
      label = R.dom("label", {}, T("food.messages.new_food_item_type"));
    const name = R.dom("input", { maxlength: 60, required: true });
    name.setAttribute("aria-label", T("food.messages.new_food_item_type"));
    label.append(name);
    const add = R.dom(
      "button",
      { type: "submit", class: "btn" },
      T("interface.messages.add_type").replace(/^[+＋]\s*/, ""),
    );
    const cancel = R.dom("button", { type: "button", class: "btn secondary" }, T("Cancel"));
    cancel.hidden = true;
    function beginRename(original) {
      form.dataset.editing = original;
      name.value = original;
      label.firstChild.textContent = T("Unit");
      add.textContent = T("Save");
      cancel.hidden = false;
      name.focus();
      name.select();
    }
    cancel.addEventListener("click", () => openFoodTypes(null, null, host));
    form.append(label, cancel, add);
    if (host) list.before(form);
    else dialog.append(form);
    const status = R.dom("p", { class: "micro", role: "status" });
    dialog.append(status);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const value = name.value.trim();
      if (!value) return;
      if (form.dataset.editing) {
        if (value === form.dataset.editing) return;
        await changeFoodUnit(add, form.dataset.editing, "rename", value);
        if (store.foodTypes.some(row => row.name === value) && !store.foodTypes.some(row => row.name === form.dataset.editing))
          openFoodTypes(null, null, host);
        return;
      }
      for (const button of dialog.querySelectorAll("button"))
        button.disabled = true;
      name.disabled = true;
      form.setAttribute("aria-busy", "true");
      try {
        if (!can("food", "edit"))
          throw Error(T("This action is not allowed by your administrator permissions."));
        if (
          store.foodTypes.some(type => type.name.toLowerCase() === value.toLowerCase()) ||
          foodTypeOptions().some(
            ([existing]) => existing.toLowerCase() === value.toLowerCase(),
          )
        )
          throw Error(T("interface.messages.type_already_exists"));
        const { error } = await db
          .from("food_item_types")
          .insert({ name: value });
        if (error) throw error;
        store.foodTypes.push({ name: value });
        const selected = $("newFoodType").value;
        fillNewFoodTypes(selected);
        for (const field of document.querySelectorAll(
          '.food-edit-form select[name="type"]',
        )) {
          const current = field.value;
          field.replaceChildren(
            ...foodTypeOptions(current).map(([value, label]) =>
              R.dom("option", { value }, label),
            ),
          );
          field.value = current;
        }
        if (select?.isConnected) {
          select.replaceChildren(
            ...foodTypeOptions(value).map(([value, label]) =>
              R.dom("option", { value }, label),
            ),
          );
          select.value = value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }
        name.value = "";
        renderTypes();
        if (!host) renderFoodManagement();
        status.textContent = T("interface.messages.type_added");
        name.focus();
      } catch (error) {
        status.textContent = T(R.safeError(error));
      } finally {
        for (const button of dialog.querySelectorAll("button"))
          button.disabled = false;
        name.disabled = false;
        form.removeAttribute("aria-busy");
        if (dialog.isConnected) name.focus();
      }
    });
    if (host) return;
    const close = R.dom(
      "button",
      { type: "button", class: "btn secondary" },
      T("Close"),
    );
    close.addEventListener("click", () => dialog.close());
    dialog.append(close);
    close.addEventListener(
      "click",
      (event) => {
        if (form.getAttribute("aria-busy") === "true") {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      { capture: true },
    );
    $("adminApp").append(dialog);
    dialog.openInline();
    name.focus();
  }
  function editFoodAvailability(host, item) {
    // Keep venue-only choices editable where sessions have yet to be assigned.
    const sessions = store.sessions.filter(s => s.is_active);
    const venueOnly = store.locations.some(v =>
      !v.archived_at && !sessions.some(s => s.location_id === v.id));
    if (!sessions.length || (item.shared_session_ids == null && (item.venue_ids != null || venueOnly)))
      return foodVenueFields(host, item.venue_ids ?? null);
    const choices = foodView.sessionFields(host, item);
    const shared = choices.filter(({ session }) => session.food_mode !== "separate");
    const independent = choices.filter(({ session }) => session.food_mode === "separate");
    const changed = ({ box }) => String(box.checked) !== box.dataset.cleanOriginal;
    return {
      empty: () => choices.length > 0 && !choices.some(({ box }) => box.checked),
      changes() {
        if (!shared.some(changed)) return {};
        const selected = shared.filter(({ box }) => box.checked).map(({ session }) => session.id);
        return { shared_session_ids: selected.length === shared.length ? null : selected };
      },
      markSaved() {
        for (const { box } of shared) box.dataset.cleanOriginal = String(box.checked);
      },
      // Existing separate menus keep their own quantities when the default changes.
      async saveSeparate(quantity) {
        for (const choice of independent.filter(changed)) {
          const { box, session } = choice;
          const previous = choice.saved || session.food_quantities || {};
          const next = { ...previous };
          if (box.checked) next[item.id] = quantity;
          else delete next[item.id];
          await managementRpc("admin_save_session_food", {
            p_session_id: session.id, p_quantities: next, p_expected: previous,
          });
          choice.saved = next;
          box.dataset.cleanOriginal = String(box.checked);
        }
      },
    };
  }
  function foodVenueFields(host, current = null) {
    host.replaceChildren();
    const venues = ordered(store.locations, "name").filter(
      (venue) => !venue.archived_at,
    );
    if (!venues.length || (venues.length < 2 && current === null))
      return { changes: () => ({}) };
    const summary = R.dom("summary");
    const group = R.dom("fieldset", { class: "food-venue-options" });
    group.append(R.dom("legend", {}, T("interface.messages.venues")));
    const checks = venues.map((venue) => {
      const check = R.dom("input", { type: "checkbox", value: venue.id });
      check.checked = current === null || current.includes(venue.id);
      const label = R.dom("label", { class: "checkbox-label" });
      label.append(check, document.createTextNode(translatedName("venue", venue.id, venue.name)));
      group.append(label);
      return check;
    });
    host.append(summary, group);
    const selected = () => checks.filter(check => check.checked).map(check => check.value);
    const count = () => {
      summary.textContent = T("Venues & sessions") + " · " + selected().length + " / " + venues.length;
    };
    host.addEventListener("change", count);
    count();
    return {
      changes() {
        if (checks.every(check => String(check.checked) === check.dataset.cleanOriginal)) return {};
        const ids = selected();
        return { venue_ids: ids.length === venues.length ? null : ids };
      },
      markSaved() {
        for (const check of checks) check.dataset.cleanOriginal = String(check.checked);
      },
    };
  }
  function foodClaimName(claim) {
    return (
      R.householdName(store.households.find((h) => h.id === claim.household_id)) || T("interface.messages.household_2")
    );
  }
  function foodSelections(item, claims, claimed, foodVenueEligible) {
    const section = R.dom("div", { class: "food-selections edit-only" });
    const available = item.quantity_needed - claimed;
    const eligible = ordered(store.households, "household_name").filter(
      (h) => h.food && !h.archived_at,
    );
    const canEdit = new Set(eligible.map((h) => h.id));
    const selectionArgs = (householdId, quantity, expected) => ({
      p_household_id: householdId,
      p_food_item_id: item.id,
      p_quantity: quantity,
      p_expected_quantity: expected,
    });
    const quantityField = (form, value, max) => {
      const quantity = field(form, T("Quantity"), value, null, "number", true);
      quantity.min = "1";
      quantity.max = String(max);
      quantity.step = "1";
      return quantity;
    };
    if (claims.length) {
      const rows = claims.map((claim) => {
        const name = foodClaimName(claim),
          amount = R.dom(
            "div",
            { class: "food-selection-amount" },
            String(claim.quantity),
          );
        const actions = R.dom("div", { class: "food-selection-actions" });
        if (item.active && canEdit.has(claim.household_id)) {
          const form = R.dom("form", { class: "food-selection-form hidden" });
          const quantity = quantityField(
            form,
            claim.quantity,
            foodVenueEligible(
              eligible.find((h) => h.id === claim.household_id),
              item,
            )
              ? available + claim.quantity
              : claim.quantity,
          );
          amount.append(
            saveForm(form, T("interface.messages.save"), () =>
              managementRpc(
                "admin_set_food_selection",
                selectionArgs(
                  claim.household_id,
                  Number(quantity.value),
                  claim.quantity,
                ),
              ),
            ),
          );
          actions.append(
            iconAction(
              "edit",
              T("interface.messages.edit_quantity_for_household", {
                household: name,
              }),
              () => {
                form.classList.toggle("hidden");
                if (!form.classList.contains("hidden")) quantity.focus();
              },
            ),
          );
          actions.append(
            iconAction(
              "unlink",
              T("Remove assignment for {household}", { household: name }),
              async () => {
                if (
                  !await window.RSVP_INLINE.confirm(T("Remove {household}’s assignment for {item}?", {
                      household: name,
                      item: foodItemName(item),
                    }), { action: "Remove assignment" })
                )
                  return;
                await rpcAction(
                  "admin_set_food_selection",
                  selectionArgs(claim.household_id, 0, claim.quantity),
                  T("interface.messages.changes_saved"),
                );
              },
            ),
          );
        }
        return [name, amount, actions];
      });
      section.append(
        makeTable(
          [T("interface.messages.household_2"), T("Quantity"), ""],
          rows,
        ),
      );
    }
    const selected = new Set(claims.map((c) => c.household_id));
    const options = eligible
      .filter(
        (h) =>
          !h.food_confirmed &&
          !selected.has(h.id) &&
          foodVenueEligible(h, item),
      )
      .map((h) => [h.id, R.householdName(h)]);
    if (item.active && available > 0 && options.length) {
      const editor = disclosure(
        T("interface.messages.add_household"),
        "food-selection-editor",
      );
      editor.dataset.requiresSection = "food";
      editor.dataset.requiresLevel = "edit";
      const form = R.dom("form", { class: "food-selection-form" });
      const choice = field(
        form,
        T("interface.messages.household_2"),
        "",
        [["", T("Choose…")], ...options],
        "text",
        true,
      );
      const quantity = quantityField(form, 1, available);
      editor.append(
        saveForm(form, T("interface.messages.save"), () =>
          managementRpc(
            "admin_set_food_selection",
            selectionArgs(choice.value, Number(quantity.value), 0),
          ),
        ),
      );
      section.append(editor);
    }
    return section;
  }
  function addFoodVisibilityControl(form, checked) {
    const activeLabel = R.dom("label", {
        class: "checkbox-label food-guest-visibility",
      }),
      active = R.dom("input", { type: "checkbox" }),
      visibility = R.dom("span");
    active.defaultChecked = checked;
    active.setAttribute("aria-label", T("Show to guests"));
    const updateVisibility = () => {
      visibility.replaceChildren(actionGlyph(active.checked ? "show" : "hide"));
      visibility.title = T(
        active.checked ? "Hide from guests" : "Hidden from guests",
      );
    };
    active.addEventListener("change", updateVisibility);
    form.addEventListener("reset", () => queueMicrotask(updateVisibility));
    updateVisibility();
    activeLabel.append(
      active,
      visibility,
      R.dom("span", {}, T("Show to guests")),
    );
    form.insertBefore(activeLabel, form.querySelector(".food-edit-buttons"));
    return active;
  }
  async function saveDishTranslations(id, fields) {
    // Each existing API acknowledges its own fields. A retry must only send
    // outstanding drafts, especially for notes which check the previous value.
    for (const kind of ["name", "admin", "guest"]) {
      const changes = [];
      for (const [language, row] of fields) {
        if (kind === "name" && language === "en") continue;
        const input = row[kind], previous = input.dataset.cleanOriginal;
        if (input.readOnly || input.value === previous) continue;
        const value = input.value.trim();
        changes.push(kind === "name"
          ? { language, key: "food:" + id + ":name", value }
          : { language, previous, value });
      }
      if (!changes.length) continue;
      if (kind === "name") {
        await managementRpc("admin_save_food_translations", { p_food_item_id: id, p_changes: changes });
      } else {
        await saveVersionedRecord("admin_save_food_notes", {
          p_food_item_id: id, p_kind: kind, p_changes: changes,
        });
      }
      for (const { language, value } of changes) {
        const input = fields.get(language)[kind];
        input.dataset.cleanOriginal = input.value = value;
      }
    }
  }
  function openFoodEditor(item, trigger) {
    const key = "organizer-food:item";
    if (!can("food", "edit") || window.RSVP_POPUPS.get(key)) return;
    const dialog = window.RSVP_POPUPS.create(key, { class: "food-item-dialog" }, trigger);
    dialog.dataset.foodAccess = "edit";
    const title = T("food.messages.edit_food_item");
    dialog.setAttribute("aria-label", title);
    const form = R.dom("form", { class: "food-edit-form" });
    form.dataset.formKey = "food:" + item.id;
    const category = field(
      form,
      T("interface.messages.category"),
      item.category || "",
      [
        ["", T("interface.messages.uncategorized")],
        ...foodCategoriesSorted().map((c) => [c.name, c.path || c.name]),
        ...(!item.category ||
        store.foodCategories.some((c) => c.name === item.category)
          ? []
          : [[item.category, item.category]]),
      ],
    );
    category.name = "category";
    category.parentElement.classList.add("span-2");
    const quantityLabel = R.dom("label");
    quantityLabel.append(
      R.dom("span", {}, T("interface.messages.quantity_needed")),
    );
    const quantity = R.dom("input", {
      type: "number",
      min: "0",
      name: "quantity_needed",
    });
    quantity.value = String(item.quantity_needed);
    quantity.required = true;
    quantityLabel.append(quantity);
    form.append(quantityLabel);
    const currentType = item.quantity_type || "Piece(s)";
    const type = field(
      form,
      T("Unit"),
      currentType,
      foodTypeOptions(currentType),
    );
    type.name = "type";
    attachFoodUnitTools(type);
    const translations = R.dom("div", { id: "editFoodTranslations", class: "span-2" });
    const fields = foodView.languageFields(translations, item);
    form.append(translations);
    const active = addFoodVisibilityControl(form, item.active);
    const venues = R.dom("details", { id: "editFoodVenues", class: "span-2" });
    const availability = editFoodAvailability(venues, item);
    if (venues.childElementCount) form.append(venues);
    const footer = R.dom("div", { class: "food-edit-buttons form-actions" });
    const save = R.dom(
      "button",
      { type: "submit", class: "btn" },
      T("Save"),
    );
    const cancel = R.dom(
      "button",
      { type: "button", class: "btn secondary" },
      T("interface.messages.cancel"),
    );
    cancel.dataset.discard = "true";
    cancel.addEventListener("click", () => {
      if (!cancel.disabled) dialog.close();
    });
    const lifecycle = lifecycleControls("food_items", item, () => dialog.close());
    if (lifecycle) footer.append(lifecycle);
    footer.append(cancel, save);
    form.append(footer);
    const status = R.dom("p", {
      class: "micro span-2 form-feedback",
      role: "status",
    });
    footer.append(status);
    let refreshOnClose = false;
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (!can("food", "edit") || save.disabled) return;
      const required = Number(quantity.value),
        claim = claimedQuantity(item);
      if (
        !Number.isInteger(required) ||
        required < claim ||
        (!active.checked && claim > 0)
      ) {
        formFeedback(form, "error", T(
          "interface.messages.quantity_cannot_fall_below_count_claimed_claimed_items_cannot_be_",
          { count: claim },
        ));
        return;
      }
      const name = fields.get("en")?.name;
      const defaultName = name?.value.trim() || [...fields.keys()].sort()
        .map(code => fields.get(code).name.value.trim()).find(Boolean);
      if (!defaultName && (name || !item.name_en)) {
        formFeedback(form, "error", T("Enter an item name in at least one language."));
        translations.querySelector('[role="tabpanel"]:not([hidden]) input')?.focus();
        return;
      }
      if (active.checked && availability.empty?.()) {
        venues.open = true;
        formFeedback(form, "error", T("Select a session or turn off Show to guests."));
        venues.querySelector("summary").focus();
        return;
      }
      const record = availability.changes();
      if (name && name.value !== name.dataset.cleanOriginal) record.name_en = defaultName;
      if (quantity.value !== quantity.dataset.cleanOriginal) record.quantity_needed = required;
      if (type.value !== type.dataset.cleanOriginal) record.quantity_type = type.value;
      if (category.value !== category.dataset.cleanOriginal) record.category = category.value || null;
      if (String(active.checked) !== active.dataset.cleanOriginal) record.active = active.checked;
      const controls = [...form.querySelectorAll(":enabled")];
      form.setAttribute("aria-busy", "true");
      for (const control of controls) control.disabled = true;
      formFeedback(form, "saving");
      try {
        if (Object.keys(record).length) {
          const { error } = await db.from("food_items").update(record).eq("id", item.id);
          if (error) throw error;
          if (name) name.dataset.cleanOriginal = name.value = defaultName;
          for (const input of [quantity, type, category]) input.dataset.cleanOriginal = input.value;
          active.dataset.cleanOriginal = String(active.checked);
          availability.markSaved?.();
        }
        await availability.saveSeparate?.(required);
        await saveDishTranslations(item.id, fields);
        refreshOnClose = false;
        window.RSVP_I18N.markClean(form);
        dialog.close();
        await reload();
        const saved = document.querySelector(
          '[data-tree-key="food:item:' + item.id + '"]',
        );
        if (saved)
          saved.append(
            R.dom(
              "p",
              { class: "micro", role: "status" },
              T("food.messages.food_item_updated"),
            ),
          );
        show(T("food.messages.food_item_updated"), "success");
      } catch (error) {
        // A preceding change may have succeeded even if the next one failed.
        refreshOnClose = true;
        formFeedback(form, "error", R.safeError(error));
        show(R.safeError(error), "error");
      } finally {
        form.removeAttribute("aria-busy");
        for (const control of controls) control.disabled = false;
        form.cleanSaveUpdate?.();
      }
    });
    cleanSave(form);
    formFeedback(form);
    dialog.append(window.RSVP_INLINE.markAction(R.dom("h2", {}, title), "edit"), form);
    dialog.addEventListener("close", async () => {
      if (refreshOnClose) await reload({ showFeedback: false });
      if (!trigger.isConnected) {
        const edit = $("adminFoodList").querySelector('[data-edit-dish="' + item.id + '"]');
        (edit || $("foodSearchToggle")).focus({ preventScroll: true });
      }
    }, { once: true });
    $("adminApp").append(dialog);
    dialog.openInline();
    translations.querySelector('[role="tabpanel"]:not([hidden]) input')?.focus({ preventScroll: true });
  }
  // Recipes and both note editors use the same language order, status markers
  // and per-language drafts. A displayed fallback never becomes a saved draft.
  function foodTextPanel(item, kind, original, selected, onChange) {
    const choices = new Map(languages());
    if (!choices.has(selected)) selected = choices.keys().next().value;
    const languageNames = new Intl.DisplayNames([window.RSVP_I18N.language], {
      type: "language", fallback: "none",
    });
    const languageName = (code) => {
      try {
        return languageNames.of(code) || choices.get(code) || code;
      } catch {
        return choices.get(code) || code;
      }
    };
    const names = Object.fromEntries(store.content
      .filter((row) => row.content_key === "food:" + item.id + ":name")
      .map((row) => [row.language_code, row.content_value]));
    const title = () => names[selected] || foodItemName(item);
    const tabs = R.dom("div", { class: "translation-tabs recipe-tabs" });
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", kind === "recipe" ? T("food.messages.recipe_language") : T("Language"));
    const panel = R.dom("div", { id: kind + "-panel-" + item.id, class: "recipe-panel span-2" });
    panel.setAttribute("role", "tabpanel");
    const buttons = new Map();
    const inputs = new Map();
    const texts = { ...original };
    const reference = R.dom("details", { class: "recipe-reference" });
    function refresh(tabChanged = true) {
      for (const [code, button] of buttons) {
        const active = code === selected;
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", String(active));
        button.tabIndex = active ? 0 : -1;
        const dirty = inputs.has(code) && (texts[code] || "") !== (original[code] || "");
        const present = !!texts[code]?.trim();
        button.lastElementChild.textContent = dirty ? "●" : present ? "✓" : "+";
        button.title = dirty ? T("food.messages.recipe_unsaved") :
          present ? T(kind === "recipe" ? "food.messages.recipe_available" : "Available") : T("food.messages.recipe_add_translation");
        button.setAttribute("aria-label", choices.get(code) + " · " + button.title);
        if (inputs.has(code)) inputs.get(code).parentElement.hidden = !active;
      }
      panel.setAttribute("aria-labelledby", buttons.get(selected).id);
      const resolved = R.resolveRecipe(texts, selected);
      if (tabChanged && inputs.size) {
        const source = R.resolveRecipe({ ...texts, [selected]: "" }, "en");
        reference.hidden = !source;
        if (source) {
          const body = kind === "recipe" ? R.recipeContent(source.text) : R.dom("p", {}, source.text);
          if (kind !== "recipe") body.style.whiteSpace = "pre-wrap";
          body.lang = source.code;
          reference.replaceChildren(R.dom("summary", {}, T("food.messages.recipe_reference", {
            language: languageName(source.code),
          })), body);
        }
      }
      onChange(resolved, selected, title());
    }
    for (const [code, name] of choices) {
      const button = R.dom("button", { type: "button", id: panel.id + "-" + code }, name);
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", panel.id);
      button.append(R.dom("span"));
      button.addEventListener("click", () => {
        selected = code;
        refresh();
      });
      buttons.set(code, button);
      tabs.append(button);
    }
    function addEditors(label, limit, rows) {
      panel.append(reference);
      for (const code of choices.keys()) {
        const input = field(panel, label(languageName(code)), original[code], null, "textarea", false, limit);
        input.lang = code;
        input.rows = rows;
        input.addEventListener("input", () => {
          texts[code] = input.value;
          refresh(false);
        });
        inputs.set(code, input);
      }
    }
    return { tabs, panel, inputs, texts, languageName, title, addEditors, refresh,
      get selected() { return selected; } };
  }
  function openFoodNote(item, kind, original, trigger) {
    if (!can("food")) return;
    const editing = can("food", "edit");
    const key = "organizer-food:note:" + kind;
    if (window.RSVP_POPUPS.get(key)) return;
    const dialog = window.RSVP_POPUPS.create(key, { class: "food-recipe-dialog food-note-dialog" }, trigger);
    dialog.dataset.foodAccess = editing ? "edit" : "view";
    const title = T(kind === "guest" ? "Guest note" : "Admin note");
    dialog.setAttribute("aria-label", title);
    const dish = R.dom("p", { class: "micro" });
    const notice = R.dom("p", { class: "recipe-fallback small" });
    const form = R.dom("form", { class: "form-grid" });
    const hasNote = !!R.resolveRecipe(original);
    const view = foodTextPanel(item, kind, original, window.RSVP_I18N.language, (note, code, name) => {
      dish.textContent = name;
      notice.hidden = !note || note.code === code;
      if (!notice.hidden) notice.textContent = T("Fallback language") + " · " + view.languageName(note.code);
      if (editing) {
        const submit = form.querySelector('[type="submit"]');
        const remove = !note && hasNote;
        submit.textContent = remove ? T("Remove") + " · " + title : T("food.messages.recipe_save_all");
        submit.classList.toggle("danger", remove);
      } else {
        const input = view.panel.querySelector("textarea");
        input.lang = note?.code || code;
        input.value = note?.text || "";
      }
    });
    dialog.append(window.RSVP_INLINE.markAction(R.dom("h2", {}, title), "edit"), dish, view.tabs, form);
    form.append(view.panel);
    view.panel.append(notice);
    const cancel = R.dom("button", { type: "button", class: "btn secondary" }, T(editing ? "Cancel" : "Close"));
    cancel.addEventListener("click", () => dialog.close());
    form.append(cancel);
    if (editing) {
      view.addEditors(language => title + " · " + language, kind === "guest" ? 12000 : 4000, 7);
      saveForm(form, T("food.messages.recipe_save_all"), async () => {
        if (!can("food", "edit")) throw Error(T("This action is not allowed by your administrator permissions."));
        const changes = [];
        for (const [language, input] of view.inputs) {
          const previous = original[language] || "";
          if (input.value !== previous) changes.push({ language, previous, value: input.value.trim() });
        }
        if (!changes.length) return false;
        await saveVersionedRecord("admin_save_food_notes", {
          p_food_item_id: item.id, p_kind: kind, p_changes: changes,
        });
        dialog.close();
      });
      form.updateLifecycleActions = () => {
        if (!hasNote && !R.resolveRecipe(view.texts)) form.querySelector('[type="submit"]').disabled = true;
      };
    } else {
      const input = R.dom("textarea", { rows: 7 });
      input.setAttribute("aria-label", title);
      input.readOnly = true;
      view.panel.append(input);
      const actions = R.dom("div", { class: "form-actions span-2" });
      actions.append(cancel);
      form.append(actions);
    }
    view.refresh();
    $("adminApp").append(dialog);
    dialog.openInline();
    (view.inputs.get(view.selected) || cancel).focus();
  }
  function openFoodRecipe(item, trigger, editing = false, selected = window.RSVP_I18N.language) {
    if (!can("food")) return;
    const editable = can("food", "edit");
    const original = R.recipeTexts(item);
    const hasRecipe = !!R.resolveRecipe(original, selected);
    const reading = !editable || (!editing && hasRecipe);
    const key = `organizer-food:recipe:${item.id}:${reading ? "read" : "edit"}`;
    if (window.RSVP_POPUPS.get(key)) return;
    const dialog = window.RSVP_POPUPS.create(key, { class: "food-recipe-dialog" }, trigger);
    dialog.dataset.foodAccess = reading ? "view" : "edit";
    const blocked = () => show(T("food.messages.allow_pop_ups_to_save_the_recipe_as_pdf"), "warning");
    const notice = R.dom("p", { class: "recipe-fallback small" });
    const preview = R.dom("button", { type: "button", class: "btn secondary" }, T("Preview"));
    const form = R.dom("form", { class: "form-grid" });
    const view = foodTextPanel(item, "recipe", original, selected, (recipe, code, name) => {
      if (reading) {
        dialog.showRecipe(name, recipe);
        notice.hidden = !recipe || recipe.code === code;
        if (!notice.hidden) notice.textContent = T("food.messages.recipe_missing", {
          language: view.languageName(recipe.code),
        });
        return;
      }
      dialog.querySelector("h2").textContent = T("food.messages.recipe") + " · " + name;
      window.RSVP_INLINE.markAction(dialog.querySelector("h2"), "edit");
      preview.disabled = !recipe;
      const submit = form.querySelector('[type="submit"]');
      const remove = !recipe && hasRecipe;
      submit.textContent = T(remove ? "food.messages.recipe_remove" : "food.messages.recipe_save_all");
      submit.classList.toggle("danger", remove);
    });
    const { tabs, panel, title, texts, inputs } = view;
    if (reading) {
      R.openRecipeDialog(title(), R.resolveRecipe(original, view.selected), trigger, blocked, dialog);
      const content = dialog.querySelector(".recipe-reading");
      content.before(tabs, panel);
      panel.append(notice, content);
      if (editable) {
        const edit = iconAction("edit", T("Edit") + " · " + T("food.messages.recipe"), () => {
          dialog.close();
          openFoodRecipe(item, trigger, true, view.selected);
        });
        const header = R.dom("div", { class: "recipe-header" });
        dialog.prepend(header);
        header.append(dialog.querySelector("h2"), edit);
      }
      view.refresh();
      return dialog;
    }
    dialog.setAttribute("aria-label", T("food.messages.recipe"));
    dialog.append(R.dom("h2"), tabs, form);
    form.append(panel);
    view.addEditors(language => T("food.messages.recipe_in", { language }), 12000, 10);
    preview.addEventListener("click", () => {
      const recipe = R.resolveRecipe(texts, view.selected);
      if (recipe && !R.printRecipe(title(), recipe.text, recipe.code)) blocked();
    });
    const cancel = R.dom("button", { class: "btn secondary", type: "button" }, T("Cancel"));
    cancel.addEventListener("click", () => dialog.close());
    form.append(cancel);
    saveForm(form, T("food.messages.recipe_save_all"), async () => {
      if (!can("food", "edit")) throw Error(T("This action is not allowed by your administrator permissions."));
      // Include only changed fields and retain translations for disabled languages.
      const changes = {};
      const translations = { ...item.recipe_translations };
      for (const [code, input] of inputs) {
        if (input.value === (original[code] || "")) continue;
        const value = input.value.trim();
        if (code === "en") changes.recipe_text = value || null;
        else {
          if (value) translations[code] = value;
          else delete translations[code];
          changes.recipe_translations = translations;
        }
      }
      changes.updated_at = new Date().toISOString();
      let update = db.from("food_items").update(changes).eq("id", item.id);
      if (item.updated_at) update = update.eq("updated_at", item.updated_at);
      const { data, error } = await update.select("id");
      if (error) throw error;
      if (data?.length !== 1) throw Error(T("interface.messages.record_changed_refresh"));
      dialog.close();
    });
    form.saveActions.prepend(preview, cancel);
    form.updateLifecycleActions = () => {
      if (!hasRecipe && !R.resolveRecipe(texts)) form.querySelector('[type="submit"]').disabled = true;
    };
    view.refresh();
    $("adminApp").append(dialog);
    dialog.openInline();
    inputs.get(view.selected).focus();
  }
  const { lifecycleControls, archiveButton, deleteRecordButton } =
    window.RSVP_ADMIN_LIFECYCLE.create({
      R,
      T,
      getStore: () => store,
      isEditing: () => true,
      can,
      iconAction,
      managementRpc,
      reload,
      show,
    });
  const householdRecords = window.RSVP_ADMIN_HOUSEHOLD_RECORDS.create({
    R, T, getStore: () => store, can, adminTime, managementRpc, reload, show,
    iconAction, archiveButton, deleteRecordButton, renderTree: renderHouseholds,
    renderDetails: householdDetails, deliverySection, directoryTabs, householdCount, openHierarchyEditor,
    addHousehold: (trigger, defaults) => openHouseholdEditor(null, trigger, { defaults }),
    transfer: window.RSVP_ADMIN_HOUSEHOLD_TRANSFER.create({
      R, T, can, getStore: () => store, languages, groupLabel, actionGlyph, managementRpc, reload, show,
    }),
  });
  function foodCategoryEditor(form, dialog, category, names) {
    const parent = $("newCategoryParent"), save = form.querySelector('[type="submit"]');
    let saved = category, refreshOnClose = false;
    if (category) {
      const actions = R.dom("span", { class: "item-lifecycle-actions" });
      const remove = R.dom("button", { type: "button", class: "btn secondary danger" }, T("Delete category"));
      actions.append(window.RSVP_INLINE.markAction(remove, "delete"));
      form.querySelector(".food-edit-buttons").prepend(actions);
      remove.addEventListener("click", () => commit(true));
      dialog.addEventListener("close", () => actions.remove(), { once: true });
    }
    dialog.addEventListener("close", () => {
      if (refreshOnClose) reload({ showFeedback: false });
    }, { once: true });
    // The dialog owns the listeners for this opening of the shared form.
    dialog.addEventListener("submit", event => {
      event.preventDefault();
      if (!save.disabled) commit(false);
    });
    cleanSave(form);
    async function commit(deleting) {
      if (!can("food", "edit") || !dialog.open || form.hasAttribute("aria-busy")) return;
      const parentId = parent.value || null;
      const english = names.get("en")?.name;
      const name = english?.value.trim() || [...names.keys()].sort()
        .map(code => names.get(code).name.value.trim()).find(Boolean);
      if (!deleting && !name) {
        formFeedback(form, "error", T("interface.messages.name_is_required"));
        form.querySelector('[role="tabpanel"]:not([hidden]) input')?.focus();
        return;
      }
      const controls = [...form.querySelectorAll(":enabled")];
      form.setAttribute("aria-busy", "true");
      for (const control of controls) control.disabled = true;
      formFeedback(form);
      try {
        if (deleting) {
          if (!await deleteFoodCategory(saved.id, saved.name, dialog)) return;
        } else {
          const translations = [];
          for (const [language, row] of names) {
            if (language === "en" || row.name.value === row.name.dataset.cleanOriginal) continue;
            if (row.name.readOnly || !can("languages", "edit"))
              throw Error(T("interface.messages.access_this_action_is_not_allowed_by_your_administrator_permissions"));
            translations.push({ language, value: row.name.value.trim() });
          }
          formFeedback(form, "saving");
          if (!saved || saved.name !== name || (saved.parent_id || null) !== parentId) {
            const id = await managementRpc("admin_save_food_category", {
              p_category_id: saved?.id ?? null, p_name: name, p_parent_id: parentId,
              p_expected_name: saved?.name ?? null, p_expected_parent: saved?.parent_id || null,
            });
            // A new category needs an ID before its translations can be stored.
            // A failed translation save must retry against the same category.
            saved = { id: saved?.id || id, name, parent_id: parentId };
            refreshOnClose = true;
            parent.dataset.cleanOriginal = parent.value;
            if (english) {
              english.dataset.cleanOriginal = english.value = name;
              names.get("en").update();
            }
          }
          if (translations.length) {
            const key = "food-category:" + saved.id + ":name";
            await managementRpc("admin_save_translations", {
              p_changes: translations.map(change => ({ ...change, key })),
            });
          }
          if (category) {
            expandedGroups.set("food:" + name, true);
            for (const c of store.foodCategories)
              if (R.foodCategoryWithin(store.foodCategories, parentId, c.id))
                expandedGroups.set("food:" + c.name, true);
          }
        }
        refreshOnClose = false;
        window.RSVP_I18N.markClean(form);
        dialog.close();
        await reload();
        foodView.focusCategory(category?.id);
        show(T(deleting ? "Category deleted" : category ? "Category saved" : "food.messages.food_category_added"), "success");
      } catch (error) {
        formFeedback(form, "error", R.safeError(error));
      } finally {
        form.removeAttribute("aria-busy");
        for (const control of controls) control.disabled = false;
        form.cleanSaveUpdate();
      }
    }
  }
  const foodGroupsView = window.RSVP_ADMIN_FOOD_GROUPS.create({
    R,
    T,
    getStore: () => store,
    isEditing: () => true,
    can,
    field,
    foodCategoriesSorted,
    claimedQuantity,
    foodItemName,
    formActions,
    footerAction,
    readingView,
    closeReading,
    restoreDraft,
    formFeedback,
    managementRpc,
    reload,
    show,
    cleanSave,
  });
  async function deleteFoodCategory(id, name, dialog) {
    if (store.foodCategories.some(c => c.parent_id === id))
      throw Error(T("Move sub-categories before deleting this category."));
    if (store.food.some(f => f.category === name) || store.foodGroups?.some(g => g.category === name))
      throw Error(T("Move items to another category before deleting this category."));
    const confirmed = await window.RSVP_INLINE.confirmDelete(name, {
      action: "Delete category", host: dialog,
    });
    if (!confirmed || !dialog.open || !can("food", "edit")) return false;
    await managementRpc("admin_delete_food_category", { p_category_id: id, p_expected_name: name });
    return true;
  }
  async function registerFoodCategory(category, categoryCount) {
    const { error } = await db.from("food_categories").insert({
      name: category.name,
      sort_order: categoryCount,
    });
    if (error) throw error;
    await reload();
    show(T("interface.messages.category_registered"), "success");
  }
  const foodAccess = window.RSVP_ADMIN_FOOD_ACCESS.create({
    R,
    T,
    getStore: displayStore,
    getActor: () => currentActor(user) ? user : null,
    can,
    ordered,
    planningConfiguration,
    groupLabel,
    managementRpc,
    reload,
    show,
    applySavedFoodAccess(id, enabled, changes = []) {
      const household = store.households.find(record => record.id === id);
      if (household) household.food = enabled;
      for (const change of changes) {
        const rows = store.sessionFood ??= [];
        const row = rows.find(r => r.household_id === id && r.session_id === change.session_id);
        if (row) row.enabled = change.enabled;
        else rows.push({ household_id: id, session_id: change.session_id, enabled: change.enabled,
          interest: null, confirmed_at: null, claims: {} });
      }
    },
  });
  const foodPreparation = window.RSVP_ADMIN_FOOD_PREPARATION.create({
    R, T, getStore: getOverviewStore, can, ordered, foodItemName, foodTypeLabel, foodMenuCategories, actionGlyph,
  });
  const foodView = window.RSVP_ADMIN_FOOD.create({
    R,
    T,
    getStore: displayStore,
    can,
    formFeedback,
    creationState: {
      languages,
      reset(form) {
        window.RSVP_I18N.markClean(form);
        form.reset();
        formFeedback(form);
        fillNewFoodTypes("Piece(s)");
        $("newFoodTranslations").replaceChildren();
        $("newFoodVenues").replaceChildren();
      },
    },
    directoryTabs,
    foodCategoryOptions,
    foodCategoriesSorted,
    fillNewFoodTypes,
    foodMenuCategories,
    foodMenuItems,
    setDisclosure,
    claimedQuantity,
    btn,
    rpcAction,
    foodAccess,
    sessionFood: window.RSVP_ADMIN_SESSION_FOOD.create({
      R, T, can, ordered, foodAccess, foodItemName, foodTypeLabel, managementRpc, reload, show,
      getStore: displayStore,
      getActor: () => currentActor(user) ? user : null,
      activateFood: () => tab("food"),
    }),
    async openFoodChoices(expectedStage) {
      await managementRpc("admin_set_food_stage", {
        p_stage: expectedStage === "selection" ? "interest" : "selection",
        p_expected_stage: expectedStage,
      });
      if (await reload()) show(T("interface.messages.food_stage_saved"), "success");
    },
    show,
    actionGlyph,
    iconAction,
    registerFoodCategory,
    foodCategoryEditor,
    foodItemName,
    foodTypeLabel,
    openFoodEditor,
    openFoodNote,
    foodClaimName,
    householdCount,
    openFoodRecipe,
    foodSelections,
  });
  function renderFood() {
    foodPreparation.render();
    foodView.render();
    renderFoodManagement();
    foodAccess.reconcile();
  }
  async function sendAdminInvitation(values) {
    let result = await db.auth.getSession(),
      session = result.data?.session;
    if (session?.expires_at && session.expires_at * 1000 < Date.now() + 60000) {
      result = await db.auth.refreshSession();
      session = result.data?.session;
    }
    if (
      result.error ||
      !session?.access_token ||
      session.access_token.startsWith("sb_")
    )
      throw new Error(
        T("interface.messages.sign_in_again_before_sending_an_invitation"),
      );
    const cfg = R.config();
    // Never retry an email send automatically: a timed-out request may have sent it.
    const response = await fetch(
      R.normalizeUrl(cfg.supabaseUrl, cfg) + "/functions/v1/admin-invitations",
      {
        method: "POST",
        headers: {
          apikey: cfg.supabaseKey,
          Authorization: "Bearer " + session.access_token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(values),
        signal: AbortSignal.timeout(30000),
      },
    );
    let value;
    try {
      value = await response.json();
    } catch {
      throw new Error(
        T(
          "interface.messages.email_status_is_uncertain_refresh_pending_invitations_before_retr",
        ),
      );
    }
    if (!response.ok)
      throw new Error(
        value.error || T("interface.messages.invitation_could_not_be_sent"),
      );
    return value;
  }
  async function refreshAdminInvitations() {
    const result = await R.adminRpc("admin_list_invitations");
    if (!result.error) {
      store.adminInvitations = result.data || [];
      renderAdminInvitations();
    }
  }
  function renderAdminInvitations() {
    const list = $("adminInvitationsList");
    list.replaceChildren();
    $("adminInvitationsStatus").textContent = invitationApiError;
    $("addAdminForm").querySelector("button").disabled =
      !!invitationApiError || !can("administrators", "edit");
    if (!store.adminInvitations.length) {
      list.append(
        R.dom(
          "p",
          { class: "small muted" },
          T("interface.messages.no_pending_invitations"),
        ),
      );
      return;
    }
    for (const invitation of store.adminInvitations) {
      const expired = new Date(invitation.expires_at) <= new Date();
      const card = R.dom("div", {
          class: "admin-member admin-invitation-card",
        }),
        details = R.dom("div", { class: "admin-invitation-details" }),
        actions = R.dom("div", { class: "admin-invitation-actions edit-only" });
      const state = expired
        ? T("interface.messages.expired")
        : {
            sent: T("interface.messages.awaiting_acceptance"),
            failed: T("interface.messages.email_failed"),
            sending: T("interface.messages.sending_status_pending"),
          }[invitation.delivery_state] || T("interface.messages.pending");
      details.append(
        R.dom(
          "small",
          { class: "micro" },
          A.summary(
            invitation.access_permissions || A.permissionPreset("view"),
          ),
        ),
      );
      details.append(
        R.dom("div", { class: "name" }, invitation.name),
        R.dom("div", { class: "email" }, invitation.email),
        R.dom(
          "p",
          { class: "micro" },
          state +
            T("interface.messages.expires_time", {
              time: adminTime(invitation.expires_at),
            }),
        ),
      );
      if (invitation.last_error_code) {
        const errors = {
          email_address_not_authorized: T(
            "interface.messages.email_sending_is_restricted_check_the_email_configuration",
          ),
          over_email_send_rate_limit: T(
            "interface.messages.the_email_service_sending_limit_was_reached_wait_before_resending",
          ),
          over_request_rate_limit: T(
            "interface.messages.the_email_service_request_limit_was_reached_wait_before_resending",
          ),
          email_status_unknown: T(
            "interface.messages.email_delivery_status_is_uncertain_check_before_resending",
          ),
        };
        details.append(
          R.dom(
            "p",
            { class: "micro", title: invitation.last_error_code },
            errors[invitation.last_error_code] ||
              T(
                "interface.messages.the_email_could_not_be_sent_check_the_email_configuration_before_",
              ),
          ),
        );
      }
      const resend = R.dom(
          "button",
          { class: "btn secondary", type: "button" },
          T("interface.messages.resend"),
        ),
        cancel = R.dom(
          "button",
          { class: "btn secondary", type: "button" },
          T("interface.messages.cancel"),
        );
      const status = R.dom("p", {
        class: "small admin-invitation-status",
        role: "status",
      });
      resend.addEventListener("click", async () => {
        if (
          !await window.RSVP_INLINE.confirm(T(
              "interface.messages.send_another_administrator_invitation_email_to",
            ) +
              invitation.email +
              "?", { action: "Resend invitation" })
        )
          return;
        resend.disabled = true;
        cancel.disabled = true;
        status.textContent = T("interface.messages.sending_invitation");
        try {
          await sendAdminInvitation({
            id: invitation.id,
            email: invitation.email,
            name: invitation.name,
          });
          await refreshAdminInvitations();
          show(
            T("interface.messages.administrator_invitation_email_sent"),
            "success",
          );
        } catch (error) {
          status.textContent = R.safeError(error);
        } finally {
          resend.disabled = false;
          cancel.disabled = false;
        }
      });
      cancel.addEventListener("click", async () => {
        if (
          !await window.RSVP_INLINE.confirm(T("interface.messages.cancel_administrator_invitation_for") +
              invitation.email +
              "?", { action: "Cancel invitation" })
        )
          return;
        resend.disabled = true;
        cancel.disabled = true;
        try {
          await managementRpc("admin_cancel_invitation", {
            p_id: invitation.id,
          });
          await refreshAdminInvitations();
          show(
            T("interface.messages.administrator_invitation_cancelled"),
            "success",
          );
        } catch (error) {
          status.textContent = R.safeError(error);
        } finally {
          resend.disabled = false;
          cancel.disabled = false;
        }
      });
      actions.append(resend, cancel);
      card.append(details, actions, status);
      list.append(card);
      A.invitationAccess?.(card, invitation);
    }
  }
  function renderAdmins() {
    const authApi = new URL(R.config().supabaseUrl);
    if (authApi.hostname.endsWith(".supabase.co")) {
      $("authUsersLink").href =
        "https://supabase.com/dashboard/project/" +
        authApi.hostname.split(".")[0] +
        "/auth/users";
    } else {
      authApi.port = "54323";
      authApi.pathname = "/project/default/auth/users";
      authApi.search = "";
      authApi.hash = "";
      $("authUsersLink").href = authApi.href;
    }
    A.renderMembers();
    renderAdminInvitations();
  }

  function initContent() {
    const I = window.RSVP_I18N,
      phrase = $("wordingPhrase"),
      language = $("wordingLanguage"),
      value = $("wordingValue");
    for (const source of Object.keys(I.catalog).sort()) {
      const option = R.dom("option", { value: source }, source);
      phrase.append(option);
    }
    language.value = I.language;
    function load() {
      value.value = I.wording(phrase.value, language.value);
      value.placeholder = I.t(phrase.value, {}, language.value);
      $("wordingPreview").textContent = I.t(phrase.value, {}, language.value);
    }
    phrase.addEventListener("change", load);
    language.addEventListener("change", load);
    load();
    $("interfaceWordingForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await managementRpc("admin_save_translation", {
          p_key: "ui:" + phrase.value,
          p_language: language.value,
          p_value: value.value,
        });
        I.applyWording(phrase.value, language.value, value.value);
        $("wordingPreview").textContent = I.t(phrase.value, {}, language.value);
        show(T("interface.messages.translation_saved"), "success");
      } catch (error) {
        show(R.safeError(error), "error");
      }
    });
    $("downloadWording").addEventListener("click", () =>
      R.dl("interface-overrides.js", I.source()),
    );
  }

  // Saving any card reloads the event. Preserve the other drafts and their
  // original conflict checks while this administrator still has write access.
  function keepEventDraft(form) {
    return currentActor(form?.eventActor) && can("settings", "edit") &&
      form.hasCleanSaveChanges();
  }
  function saveEventForm(form, label, save) {
    form.eventActor = user;
    const key = form.dataset.formKey;
    saveForm(form, label, async () => {
      const actor = form.eventActor;
      if (!currentActor(actor) || !can("settings", "edit")) return false;
      form.inert = true;
      form.cleanSaveUpdate();
      try {
        if ((await save()) === false || !currentActor(actor) || !can("settings", "edit"))
          return false;
        cleanSave(form);
        window.RSVP_I18N.markClean(form);
      } finally {
        form.inert = false;
      }
    }, () => queueMicrotask(() => {
      // The shared save handler enables Cancel in its finally block.
      const focused = document.activeElement;
      if (activeTab === "events" &&
          (focused === document.body || focused === form.querySelector('button[type=submit]:disabled')))
        qs('[data-form-key="' + key + '"] [data-discard]')?.focus({ preventScroll: true });
    }));
    form.saveActions.prepend(form.saveActions.querySelector("[data-discard]"));
    return form;
  }
  const planningView = window.RSVP_ADMIN_PLANNING.create({
    R,
    T,
    getStore: () => store,
    can,
    planningName,
    languages,
    managementForm,
    field,
    iconAction,
    saveForm: saveEventForm,
    managementRpc,
  });
  const featuresView = window.RSVP_ADMIN_FEATURES.create({
    R,
    T,
    getStore: () => store,
    can,
    saveForm: saveEventForm,
    managementRpc,
  });
  function renderGuestResponseDisplay(reset = false) {
    const form = $("guestResponseDisplayForm"), input = $("collapseCompletedResponses");
    const editable = can("settings", "edit"), owner = editable ? user?.id : null;
    const changedOwner = owner !== form.responseDisplayOwner;
    if (!form.saveActions) {
      saveForm(form, T("Save"), async () => {
        const actor = user;
        if (!currentActor(actor) || !can("settings", "edit")) return false;
        const requested = input.checked;
        input.disabled = true;
        try {
          const saved = await managementRpc("admin_save_response_display", {
            p_collapse_completed_responses: requested,
            p_expected_collapse_completed_responses: input.dataset.cleanOriginal === "true",
          });
          if (!currentActor(actor) || !can("settings", "edit")) return false;
          if (saved !== requested) throw Error(T("interface.messages.error_status"));
          store.settings.guest_interface_modes = {
            ...store.settings.guest_interface_modes,
            collapse_completed_responses: saved,
          };
          cleanSave(form);
          window.RSVP_I18N.markClean(form);
        } finally {
          input.disabled = !can("settings", "edit");
        }
      });
      form.querySelector("[data-discard]").addEventListener("click", () => renderGuestResponseDisplay(true));
    }
    if (form.getAttribute("aria-busy") === "true" && !changedOwner) return;
    form.responseDisplayOwner = owner;
    input.disabled = !editable;
    const saved = store.settings?.guest_interface_modes?.collapse_completed_responses !== false;
    const dirty = String(input.checked) !== input.dataset.cleanOriginal;
    if (reset || changedOwner || !dirty || input.checked === saved) {
      input.checked = saved;
      cleanSave(form);
    }
  }
  function renderGuestAppearance() {
    const host = $("guestAppearanceHost");
    const owner = user?.id || null,
      retain = owner === appearanceOwner && can("settings"),
      previousSections = new Map(retain ? [...host.querySelectorAll(".guest-mode-settings-card")].map(section =>
        [section.dataset.settingsCard.split(":")[1], section]) : []);
    if (!retain) window.RSVP_CUSTOMIZATION?.clear();
    appearanceOwner = owner;
    appearancePreviewOpen = host.querySelector(".guest-appearance-preview")?.open ?? appearancePreviewOpen;
    host.replaceChildren();
    const heading = R.dom("div", { class: "settings-card-heading guest-appearance-heading" });
    heading.append(R.dom("h3", {}, T("Invitation appearance"))); host.append(heading);
    const modes = R.dom("nav", { class: "guest-appearance-mode-tabs" }),
      range = R.dom("p", { id: "guestAppearanceScreenRange", class: "micro screen-profile-range" }),
      columns = R.dom("div", { class: "guest-mode-settings guest-appearance-modes" }),
      preview = R.dom("details", { class: "guest-appearance-preview" }),
      previewSummary = R.dom("summary"),
      previewLabel = R.dom("span", { class: "guest-appearance-preview-label" }),
      previewMode = R.dom("span", { class: "micro" }),
      previewContent = R.dom("div", { class: "guest-appearance-preview-content" }),
      sections = new Map(), previews = new Map();
    modes.setAttribute("role", "tablist"); modes.setAttribute("aria-label", T("Invitation appearance"));
    previewLabel.append(actionGlyph("show"), R.dom("span", {}, T("Preview")), previewMode);
    previewSummary.append(previewLabel);
    preview.append(previewSummary, previewContent); preview.open = appearancePreviewOpen;
    preview.addEventListener("toggle", () => { if (preview.isConnected) appearancePreviewOpen = preview.open; });
    host.append(modes, range, columns, preview);
    const updateMode = () => {
      const busy = !!host.querySelector('form[aria-busy="true"]');
      for (const button of modes.querySelectorAll("button")) {
        const selected = button.dataset.appearanceMode === appearanceMode;
        button.setAttribute("aria-selected", String(selected)); button.tabIndex = selected ? 0 : -1; button.disabled = busy;
      }
      for (const [mode, section] of sections) section.classList.toggle("hidden", mode !== appearanceMode);
      range.textContent = T(screenProfiles[appearanceMode].range);
      const activePreview = previews.get(appearanceMode);
      if (activePreview && activePreview.parentElement !== previewContent) previewContent.replaceChildren(activePreview);
      previewMode.textContent = T(screenProfiles[appearanceMode].label);
      host.dataset.appearanceMode = appearanceMode;
    };
    for (const [mode, profile] of Object.entries(screenProfiles)) {
      const button = R.dom("button", { type: "button", id: "guest-appearance-tab-" + mode }, T(profile.label)),
        section = previousSections.get(mode) || R.dom("section", { class: "guest-mode-settings-card", id: "guest-appearance-mode-" + mode });
      button.setAttribute("role", "tab"); section.setAttribute("role", "tabpanel");
      button.dataset.appearanceMode = mode; button.setAttribute("aria-controls", section.id);
      section.setAttribute("aria-labelledby", button.id); section.dataset.settingsCard = "guest-customization:" + mode;
      section.setAttribute("aria-describedby", range.id);
      sections.set(mode, section); columns.append(section); modes.append(button);
      button.addEventListener("click", () => {
        if (button.disabled) return;
        appearanceMode = mode; updateMode(); localEditors.refresh();
      });
      window.RSVP_CUSTOMIZATION?.render({ R, host: section, mode, languages, sharedPreview: true,
        mountPreview: node => { previews.set(mode, node); updateMode(); }, onUpdate: updateMode,
        refreshEditors: () => localEditors.refresh(),
        getStore: () => ({ ...store, settings: window.RSVP_GUEST_INTERFACE.effective(store.settings, mode, store.languages) }), can, isEditing: () => true, reload, show }, true);
    }
    updateMode(); localEditors.refresh();
  }
  function renderNotificationSettings() {
    const host = $("notificationSettingsHost"), owner = user?.id || null,
      allowed = can("settings"), retain = owner === notificationOwner && allowed,
      previous = new Map(retain ? [...host.querySelectorAll(".notification-mode-card")].map(section =>
        [section.dataset.settingsCard.split(":")[1], section]) : []);
    if (!retain) {
      window.RSVP_ADMIN_NOTIFICATIONS.clear();
      notificationMode = null;
    }
    notificationOwner = owner;
    host.replaceChildren();
    if (!allowed) {
      if ($("settingsTabEventMessages").getAttribute("aria-selected") === "true")
        $("settingsInterfaceTab").click();
      return;
    }
    const heading = R.dom("div", { class: "settings-card-heading" }),
      modes = R.dom("nav", { class: "guest-appearance-mode-tabs notification-mode-tabs" }),
      range = R.dom("p", { class: "micro screen-profile-range", id: "notification-screen-range" }),
      columns = R.dom("div", { class: "notification-mode-settings" }), sections = new Map();
    const label = T("interface.messages.event_messages");
    heading.append(modes);
    modes.setAttribute("role", "tablist"); modes.setAttribute("aria-label", label);
    host.append(heading, range, columns);
    const updateMode = () => {
      const activeMode = notificationMode ?? window.RSVP_GUEST_INTERFACE.viewport(),
        busy = !!host.querySelector('form[aria-busy="true"]');
      for (const button of modes.querySelectorAll("button")) {
        const selected = button.dataset.notificationMode === activeMode;
        button.setAttribute("aria-selected", String(selected)); button.tabIndex = selected ? 0 : -1; button.disabled = busy;
      }
      for (const [mode, section] of sections) section.classList.toggle("hidden", mode !== activeMode);
      range.textContent = T(screenProfiles[activeMode].range);
      host.dataset.notificationMode = activeMode;
    };
    for (const [mode, profile] of Object.entries(screenProfiles)) {
      const button = R.dom("button", { type: "button", id: "notification-tab-" + mode }, T(profile.label)),
        section = previous.get(mode) || R.dom("section", { class: "notification-mode-card", id: "notification-mode-" + mode });
      button.setAttribute("role", "tab"); button.setAttribute("aria-controls", section.id); button.dataset.notificationMode = mode;
      section.setAttribute("role", "tabpanel"); section.setAttribute("aria-labelledby", button.id);
      section.setAttribute("aria-describedby", range.id);
      section.dataset.settingsCard = "notification-preferences:" + mode;
      sections.set(mode, section); columns.append(section); modes.append(button);
      button.addEventListener("click", () => {
        if (button.disabled) return;
        notificationMode = mode; updateMode();
      });
      window.RSVP_ADMIN_NOTIFICATIONS.render({ R, host: section, mode,
        getStore: () => ({ ...store, settings: window.RSVP_GUEST_INTERFACE.effective(store.settings, mode, store.languages) }),
        can, reload, onUpdate: updateMode }, true);
    }
    updateMode();
  }

  function syncApplicationPublication() {
    window.RSVP_ADMIN_APPLICATION.sync({ R, T, settings: store.settings, canEdit: can("settings", "edit"), busy: publicationBusy });
  }
  function renderSettings() {
    window.RSVP_GUEST_INTERFACE.controls({ R, T, getStore: () => store, render: renderSettings });
    renderNotificationSettings();
    if (!keepEventDraft($("planningConfigHost").querySelector("form"))) planningView.render();
    if (!keepEventDraft($("eventFeaturesHost").querySelector("form"))) featuresView.render();
    if (!keepEventDraft($("eventSettingsForm"))) renderEventSettings();
    else renderEventSchedule();
    compactRead.apply(can("settings", "edit"));
    $("guestNamesHost").hidden = true;
    renderGuestResponseDisplay();
    renderGuestAppearance();
    const e = store.settings || {};
    for (const id of ["wordingLanguage"]) {
      const select = $(id),
        previous = select.value;
      select.replaceChildren(
        ...languages()
          .filter(
            ([code]) =>
              !store.languages.length ||
              store.languages.find((l) => l.language_code === code)?.enabled,
          )
          .map(([value, label]) => R.dom("option", { value }, label)),
      );
      select.value = Array.from(select.options).some(
        (o) => o.value === previous,
      )
        ? previous
        : e.default_language;
    }
    $("publicationState").textContent = e.is_published
      ? T(
          "interface.messages.event_is_published_invited_guests_can_access_rsvp_you_can_unpubli",
        )
      : T(
          "food.messages.event_is_unpublished_guest_facing_event_details_and_food_remain_h",
        );
    $("publicationState").classList.toggle("success", !!e.is_published);
    $("publicationState").classList.toggle("warning", !e.is_published);
    $("publishEventButton").disabled = !!e.is_published;
    $("unpublishEventButton").disabled = !e.is_published;
    syncApplicationPublication();
  }
  function validateFoodCutoff() {
    // The formatted date and time inputs update a hidden ISO value.
    const toggle = $("settingFoodAutoClose");
    toggle.setCustomValidity(toggle.checked && !$("settingFoodDeadline").value
      ? T("Default food deadline") + " · " + T("Invalid date and time.") : "");
  }
  function hasEventDate(schedule) {
    return schedule ? schedule.days.length > 0 : !!store.settings?.event_date;
  }
  function renderEventSchedule() {
    const schedule = window.RSVP_PLACEHOLDERS.eventSchedule(store);
    const dates = $("settingSessionDates"), defaults = $("settingDefaults");
    dates.hidden = !schedule;
    dates.classList.toggle("hidden", !schedule);
    $("settingDateRange").textContent = schedule ? compactRead.eventDates(schedule) : "";
    $("settingDateHint").textContent = schedule?.days.length ? T("interface.messages.event_dates_from_sessions") : "";
    for (const id of ["settingDate", "settingTime"]) {
      $(id).closest("label").classList.toggle("hidden", !!schedule);
      $(id).disabled = !!schedule;
    }
    defaults.querySelector("summary").classList.toggle("hidden", !schedule);
    if (defaults.classList.toggle("session-defaults", !!schedule) && defaults.dataset.mode !== "sessions")
      defaults.open = false;
    if (!schedule) defaults.open = true;
    defaults.dataset.mode = schedule ? "sessions" : "manual";
  }
  function renderEventSettings() {
    const form = $("eventSettingsForm"), e = store.settings || {};
    if (!form.saveActions) {
      saveEventForm(form, T("Save"), saveEventSettings);
      form.saveActions.querySelector("[data-discard]").addEventListener("click", renderEventSettings);
    }
    form.eventActor = can("settings", "edit") ? user : null;
    $("settingName").value = e.event_name || "";
    $("settingDate").value = e.event_date || "";
    $("settingTime").value = e.event_time || "";
    renderEventSchedule();
    $("settingOrganizerName").value = e.organizer_name || "";
    $("settingOrganizerEmail").value = e.organizer_email || "";
    $("settingOrganizerPhone").value = e.organizer_phone || "";
    const zone = e.timezone || "UTC", timezone = $("settingTimezone");
    timezone.replaceChildren(...timezoneOptions(zone).map(([value, label]) => R.dom("option", { value }, label)));
    timezone.value = timezone.dataset.previousZone = zone;
    for (const [id, key] of eventDeadlineFields) $(id).value = deadlineWallTime(e[key], zone);
    $("settingFoodAutoClose").checked = !!e.food_auto_close;
    validateFoodCutoff();
    $("settingUrl").value = e.website_url || "";
    window.RSVP_ADMIN_PREFERENCES.refreshDatePickers(form);
    cleanSave(form);
    window.RSVP_I18N.markClean(form);
  }
  async function saveEventSettings() {
    const timezone = $("settingTimezone").value;
    const deadlines = {};
    for (const [id, key] of eventDeadlineFields) {
      const value = $(id).value, original = store.settings[key];
      deadlines[key] = original && value === deadlineWallTime(original, timezone)
        ? original : R.zonedInstant(value, timezone);
    }
    const settings = {
      event_name: $("settingName").value.trim(),
      // Hidden single-session values remain untouched if another session is added.
      ...($("settingDate").disabled ? {} : {
        event_date: $("settingDate").value || null,
        event_time: $("settingTime").value || null,
      }),
      organizer_name: $("settingOrganizerName").value.trim() || null,
      organizer_email: $("settingOrganizerEmail").value.trim() || null,
      organizer_phone: $("settingOrganizerPhone").value.trim() || null,
      ...deadlines,
      food_auto_close: !!deadlines.food_deadline && $("settingFoodAutoClose").checked,
      timezone,
      website_url: $("settingUrl").value.trim() || null,
      updated_at: new Date().toISOString(),
    };
    // Setup seeds the settings row, and Languages saves its own preferences.
    const { error } = await db
      .from("event_settings")
      .update(settings)
      .eq("id", 1)
      .select("id")
      .single();
    if (error) throw error;
  }
  function venueForm(v) {
    const f = managementForm();
    const revision = v.record_revision;
    f.dataset.formKey = "venue:" + (v.id || "new");
    const name = field(
      f,
      T("interface.messages.venue_name"),
      v.name,
      null,
      "text",
      true,
      140,
    );
    const country = field(
      f,
      T("interface.messages.country_code"),
      v.country_code,
      null,
      "text",
      false,
      2,
    );
    country.placeholder = "FO, DE";
    const address = field(
      f,
      T("interface.messages.venue_address"),
      v.address,
      null,
      "textarea",
      false,
      1000,
    );
    const savedZone = v.timezone || store.settings?.timezone || "Atlantic/Faroe";
    const timezone = field(
      f,
      T("interface.messages.venue_timezone"),
      savedZone,
      timezoneOptions(savedZone),
      "text",
      true,
    );
    const map = field(
      f,
      T("interface.messages.map_link_https"),
      v.map_url,
      null,
      "url",
      false,
      2000,
    );
    const notes = field(
      f,
      T("interface.messages.guest_venue_notes"),
      v.notes,
      null,
      "textarea",
    );
    window.RSVP_PLACEHOLDER_HELP.attach(notes, { R, T, kind: "invitation", tokens: window.RSVP_PLACEHOLDERS.tokens("venue") });
    const stay = store.settings?.accommodation_enabled
      ? field(f, T("Offer accommodation assistance at this venue"), !!v.accommodation_enabled, null, "checkbox")
      : null;
    stay?.closest("label").classList.add("span-2");
    const archived = field(
      f,
      T("interface.messages.archived_venue"),
      !!v.archived_at,
      null,
      "checkbox",
    );
    const form = saveForm(
      f,
      v.id
        ? T("Save")
        : T("interface.messages.create_venue"),
      () =>
        saveVersionedRecord("admin_save_venue_with_translations", {
          p_translations: {},
          p_id: v.id || null,
          p_values: {
            name: name.value.trim(),
            country_code: country.value.trim().toUpperCase() || null,
            address: address.value.trim(),
            timezone: timezone.value.trim(),
            map_url: map.value.trim(),
            notes: notes.value.trim(),
            archived: archived.checked,
            ...(stay ? { accommodation_enabled: stay.checked } : {}),
          },
        }, revision),
    );
    const footer = R.dom("div", { class: "venue-form-actions span-2" });
    footer.append(form.lastElementChild);
    if (v.id && !v.archived_at && can("food", "edit")) {
      const food = R.dom(
        "button",
        { class: "btn secondary", type: "button" },
        T("food.messages.manage_food"),
      );
      food.setAttribute("aria-haspopup", "dialog");
      food.addEventListener("click", () => venueFoodDialog(v, food));
      footer.append(food);
    }
    if (v.id && !v.archived_at && v.accommodation_enabled && accommodation.canView())
      footer.append(manageAccommodationButton(form, v));
    const archiveLabel = archived.closest("label");
    archiveLabel.classList.add("checkbox-label");
    archiveLabel.prepend(archived);
    footer.append(archiveLabel);
    form.append(footer);
    return form;
  }
  function sessionHouseholds(session) {
    const present = new Set(store.guests.filter(g => !g.archived_at &&
      window.RSVP_ADMIN_OVERVIEW.invitedTo(store, g, session)).map(g => g.household_id));
    return ordered(store.households.filter(h => !h.archived_at && present.has(h.id)), "household_name");
  }
  function accommodationVenue(session) {
    return session.id && session.is_active && accommodation.canView() &&
      store.locations.find(v => v.id === session.location_id && v.accommodation_enabled && !v.archived_at);
  }
  function manageAccommodationButton(form, location, session) {
    const manage = R.dom("button", { type: "button", class: "btn secondary" }, T("Manage accommodation"));
    manage.setAttribute("aria-haspopup", "dialog");
    manage.addEventListener("click", () => {
      if (form.hasCleanSaveChanges?.()) return show(T("Save or cancel your changes first."));
      accommodation.openManage({
        trigger: manage, venueId: location.id, title: session ? session.name : location.name,
        ids: session ? new Set(sessionHouseholds(session).map(h => h.id)) : undefined,
      });
    });
    return manage;
  }
  function sessionFoodFields(form, s, venue, zone) {
    if (!can("food", "edit") || !store.settings?.food_enabled) return () => ({});
    const plan = R.dom("section", { class: "session-schedule session-food-plan" });
    const options = R.dom("div", { class: "session-food-options" });
    const initialZone = zone();
    const choices = [
      ["event", T("Use event menu"), T("One choice across sessions")],
      ["separate", T("Separate menu"), T("Own quantities and assignments")],
      ["none", T("No food"), T("Skip food for this session")],
    ];
    const buttons = choices.map(([value, text, hint]) => {
      const control = R.dom("input", { type: "radio", name: "food-mode", value });
      control.checked = (s.food_mode || "event") === value;
      const card = R.dom("label");
      const label = R.dom("span");
      label.append(R.dom("strong", {}, text), R.dom("small", { class: "micro" }, hint));
      card.append(control, label);
      options.append(card);
      return control;
    });
    const selected = () => buttons.find(b => b.checked)?.value || "event";
    const timing = R.dom("div", { class: "session-food-timing" });
    const mode = field(timing, T("Food deadline"), s.food_deadline_mode || "event", [
      ["event", T("Use event default")],
      ["custom", T("Custom date and time")],
      ["none", T("No deadline")],
    ]);
    const custom = R.dom("fieldset", { class: "session-deadline-custom" });
    const original = deadlineWallTime(s.food_deadline, initialZone);
    const date = field(custom, T("Food by (venue local time)"), original, null, "datetime-local", true);
    const close = field(custom, T("Close food choices at the deadline"), s.food_auto_close, null, "checkbox");
    const info = R.dom("p", { class: "micro" });
    timing.append(custom, info);
    const menu = R.dom("div", { class: "session-food-summary" });
    const dishes = R.dom("p", { class: "micro" });
    menu.append(dishes);
    if (s.id) {
      for (const [pane, title] of [["items", T("food.messages.manage_food")], ["households", T("Food assignments")]]) {
        const button = R.dom("button", { type: "button", class: "btn secondary" }, title);
        button.addEventListener("click", () => {
          if (form.hasCleanSaveChanges?.()) return show(T("Save or cancel your changes first."));
          foodView.openMenu(s.id, pane);
        });
        menu.append(button);
      }
    }
    function refresh() {
      const separate = selected() === "separate", event = selected() === "event";
      timing.hidden = menu.hidden = !event && !separate;
      mode.closest("label").hidden = !separate;
      custom.hidden = custom.disabled = !separate || mode.value !== "custom";
      info.hidden = separate && mode.value !== "event";
      const when = store.settings.food_deadline;
      info.textContent = T("Default food deadline") + " · " + (when
        ? window.RSVP_ADMIN_PREFERENCES.formatDate(when, undefined, zone()) + " · " +
          T(store.settings.food_auto_close ? "Automatic closing" : "Reminder only")
        : T("No deadline"));
      const assigned = separate && s.food_mode === "separate";
      const items = store.food.filter(item => assigned ? s.food_quantities?.[item.id] :
        item.active && !item.archived_at && (separate || item.shared_session_ids == null || item.shared_session_ids.includes(s.id)) &&
        (item.venue_ids == null || item.venue_ids.includes(venue.value)));
      const names = items.slice(0, 5).map(foodItemName);
      dishes.textContent = names.length ? names.join(" · ") + (items.length > 5 ? " …" : "") :
        T("No dishes are available at this venue.");
      for (const b of menu.querySelectorAll("button"))
        b.hidden = selected() !== (s.food_mode || "event") || (b === menu.lastElementChild && event && !foodAccess.canView());
    }
    plan.append(R.dom("h3", {}, T("Food")), options, timing, menu);
    form.append(plan);
    for (const input of [...buttons, mode, venue]) input.addEventListener("change", refresh);
    refresh();
    return () => {
      const separate = selected() === "separate";
      const local = separate && mode.value === "custom";
      return {
        food_mode: selected(),
        food_deadline_mode: separate ? mode.value : "event",
        food_deadline: !local ? null : date.value === original && zone() === initialZone && s.food_deadline
          ? s.food_deadline : R.zonedInstant(date.value, zone()),
        food_auto_close: local && close.checked,
      };
    };
  }
  function sessionForm(s) {
    const f = managementForm();
    const revision = s.record_revision;
    f.classList.add("session-edit-form");
    f.dataset.formKey = "session:" + (s.id || "new");
    const name = field(
      f,
      T("interface.messages.session_name"),
      s.name,
      null,
      "text",
      true,
      140,
    );
    const key = field(
      f,
      T("interface.messages.session_key"),
      s.session_key,
      null,
      "text",
      true,
      80,
    );
    key.pattern = "[a-z0-9_-]+";
    const schedule = R.dom("div", { class: "session-schedule" });
    const timeRange = R.dom("div", { class: "session-time-range" });
    const venue = field(
      schedule,
      T("interface.messages.session_venue"),
      s.location_id,
      [
        ["", T("interface.messages.no_venue")],
        ...ordered(store.locations, "name")
          .filter((v) => !v.archived_at)
          .map((v) => [
            v.id,
            v.name + (v.country_code ? " · " + v.country_code : ""),
          ]),
      ],
    );
    const zone = () =>
      store.locations.find((v) => v.id === venue.value)?.timezone ||
      store.settings?.timezone ||
      "UTC";
    const starts = field(
      timeRange,
      T("interface.messages.starts_venue_local_time"),
      R.zonedInput(s.starts_at, zone()),
      null,
      "datetime-local",
    );
    const ends = field(
      timeRange,
      T("interface.messages.ends_venue_local_time"),
      R.zonedInput(s.ends_at, zone()),
      null,
      "datetime-local",
    );
    const deadlines = R.dom("div", { class: "session-deadline" });
    const mode = field(deadlines, T("RSVP deadline"), s.rsvp_deadline_mode || "event", [
      ["event", T("Use event default")],
      ["custom", T("Custom date and time")],
      ["none", T("No deadline")],
    ]);
    const custom = R.dom("fieldset", { class: "session-deadline-custom" });
    const initialZone = zone();
    const initialDeadline = deadlineWallTime(s.rsvp_deadline, initialZone);
    const deadline = field(custom, T("RSVP by (venue local time)"), initialDeadline, null, "datetime-local", true);
    const inherited = R.dom("p", { class: "micro" });
    deadlines.append(custom, inherited);
    function updateDeadline() {
      deadlines.hidden = !rsvp.checked;
      custom.hidden = custom.disabled = !rsvp.checked || mode.value !== "custom";
      inherited.hidden = mode.value !== "event";
      const value = store.settings?.rsvp_deadline;
      inherited.textContent = value
        ? T("RSVP by") + " " + window.RSVP_ADMIN_PREFERENCES.formatDate(value, undefined, zone())
        : T("No deadline");
    }
    function customDeadline() {
      if (!rsvp.checked || mode.value !== "custom") return null;
      if (deadline.value === initialDeadline && initialZone === zone() && s.rsvp_deadline)
        return s.rsvp_deadline;
      return R.zonedInstant(deadline.value, zone());
    }
    const hint = R.dom("p", { class: "micro" });
    const updateHint = () => {
      hint.textContent = T(
        "interface.messages.times_are_entered_in_zone_changing_venue_keeps_the_typed_local_ti",
        { zone: zone() },
      );
    };
    updateHint();
    venue.addEventListener("change", updateHint);
    schedule.append(timeRange, deadlines, hint);
    const options = R.dom("div", { class: "session-options" });
    const rsvp = field(
      options,
      T("interface.messages.rsvp_required"),
      s.requires_rsvp !== false,
      null,
      "checkbox",
    );
    const active = field(
      options,
      T("interface.messages.active_session"),
      s.is_active !== false,
      null,
      "checkbox",
    );
    for (const control of [venue, rsvp, mode]) control.addEventListener("change", updateDeadline);
    updateDeadline();
    f.append(schedule, options);
    const foodValues = sessionFoodFields(f, s, venue, zone);
    const form = saveForm(
      f,
      s.id
        ? T("Save")
        : T("interface.messages.create_session"),
      () =>
        saveVersionedRecord("admin_save_session", {
          p_id: s.id || null,
          p_values: {
            name: name.value.trim(),
            session_key: key.value.trim(),
            location_id: venue.value || null,
            starts_at: R.zonedInstant(starts.value, zone()),
            ends_at: R.zonedInstant(ends.value, zone()),
            requires_rsvp: rsvp.checked,
            rsvp_deadline_mode: rsvp.checked ? mode.value : "event",
            rsvp_deadline: customDeadline(),
            ...foodValues(),
            is_active: active.checked,
          },
        }, revision),
    );
    const location = accommodationVenue(s);
    if (location) form.querySelector(".form-actions").append(manageAccommodationButton(form, location, s));
    return form;
  }
  function recoverAssignmentFocus(trigger) {
    const recordKey = trigger.closest("form")?.dataset.formKey;
    if (!recordKey || trigger.isConnected || document.activeElement !== document.body) return;
    const pencil = qs('[data-record-pencil="' + CSS.escape(recordKey) + '"]:not(:disabled)');
    if (pencil?.getClientRects().length) pencil.focus({ preventScroll: true });
  }
  function assignmentDialog({
    key,
    section,
    title,
    name,
    help,
    empty,
    drawChoices,
    saveChanges,
    session = null,
    trigger,
  }) {
    if (
      !trigger.isConnected || !trigger.getClientRects().length ||
      !can("venues", "edit") || !can(section, "edit") || window.RSVP_POPUPS.get(key)
    ) return;
    const label = title + " · " + name;
    const dialog = window.RSVP_POPUPS.create(key, {
      class: "venue-assignment-dialog",
    }, trigger);
    dialog.setAttribute("aria-label", label);
    dialog.dataset.assignmentSection = section;
    const form = R.dom("form");
    form.append(R.dom("p", { class: "micro" }, help));
    const list = R.dom("div", { class: "venue-assignment-list" });
    const selectAllLabel = R.dom("label", {
      class: "checkbox-label venue-select-all",
    });
    const selectAll = R.dom("input", { type: "checkbox" });
    selectAllLabel.append(
      selectAll,
      document.createTextNode(T("interface.messages.select_all")),
    );
    const footer = R.dom("div", { class: "venue-assignment-footer" });
    const status = R.dom("p", { class: "small" });
    status.setAttribute("role", "status");
    const cancel = R.dom(
      "button",
      { class: "btn secondary", type: "button" },
      T("interface.messages.cancel"),
    );
    const save = R.dom(
      "button",
      { class: "btn", type: "submit" },
      T("interface.messages.save"),
    );
    async function closeDialog(button, host) {
      if (form.dataset.dirty === "true") {
        const discard = await window.RSVP_INLINE.confirm(T("Discard unsaved changes?"), {
          trigger: button, host, action: "Discard changes",
        });
        if (!discard) return;
      }
      dialog.close();
    }
    cancel.addEventListener("click", () => closeDialog(cancel, form));
    footer.append(cancel, save);
    form.append(selectAllLabel, list, status, footer);
    const heading = R.dom("h2", { id: key + ":heading" }, label);
    window.RSVP_INLINE.markAction(heading, "edit");
    dialog.append(heading, form);
    const updateTabs = session
      ? sessionAccessTabs(dialog, heading, form, session, trigger, closeDialog)
      : null;
    const assigned = new Set();
    const updateSelection = () => {
      const count = editable.filter((check) => check.checked).length;
      const dirty = editable.some((check) => check.checked !== assigned.has(check.value));
      const busy = form.getAttribute("aria-busy") === "true";
      if (section === "invites") form.dataset.dirty = String(dirty);
      selectAll.checked = !!editable.length && count === editable.length;
      selectAll.indeterminate = count > 0 && count < editable.length;
      save.disabled = busy || !dirty;
      updateTabs?.(dirty, busy);
    };
    const checks = [];
    drawChoices(
      list,
      (parent, id, label, checked, disabled = false, detail = "") => {
        const check = R.dom("input", { type: "checkbox", value: id });
        check.checked = checked;
        check.disabled = disabled;
        if (checked) assigned.add(id);
        const row = R.dom("label", { class: "checkbox-label" });
        row.append(check, document.createTextNode(label));
        if (detail) {
          const badge = R.dom("small", { class: "muted" }, detail);
          row.append(badge);
        }
        parent.append(row);
        checks.push(check);
        check.addEventListener("change", updateSelection);
      },
    );
    const editable = checks.filter((check) => !check.disabled);
    selectAllLabel.classList.toggle("hidden", !editable.length);
    if (!checks.length)
      list.append(R.dom("p", { class: "small muted" }, empty));
    updateSelection();
    selectAll.addEventListener("change", () => {
      editable.forEach((check) => {
        check.checked = selectAll.checked;
      });
      updateSelection();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (save.disabled || form.getAttribute("aria-busy") === "true") return;
      const add = editable
        .filter((check) => check.checked && !assigned.has(check.value))
        .map((check) => check.value);
      const remove = editable
        .filter((check) => !check.checked && assigned.has(check.value))
        .map((check) => check.value);
      save.disabled = cancel.disabled = true;
      form.setAttribute("aria-busy", "true");
      updateSelection();
      status.textContent = "";
      try {
        await saveChanges(add, remove);
        dialog.close();
        await reload();
        recoverAssignmentFocus(trigger);
        show(T("interface.messages.changes_saved"), "success");
      } catch (error) {
        status.textContent = R.safeError(error);
      } finally {
        form.removeAttribute("aria-busy");
        cancel.disabled = false;
        updateSelection();
      }
    });
    dialog.openInline();
    (editable.length ? selectAll : cancel).focus();
  }
  function sessionAccessTabs(dialog, heading, invitationForm, session, trigger, closeDialog) {
    const food = session.food_mode !== "none" && foodAccess.canView();
    const venue = accommodationVenue(session);
    if (!food && !venue) return;
    const households = sessionHouseholds(session);
    const key = dialog.dataset.popupKey;
    const tabs = R.dom("div", { class: "translation-tabs venue-tabs" });
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-labelledby", heading.id);
    const invitationTab = R.dom("button", { id: key + ":invitations", type: "button" }, T("Invitations"));
    // Move the existing form into the first panel so its draft survives switching tabs.
    const invitationPanel = R.dom("div", { id: key + ":invitation-panel" });
    invitationPanel.append(invitationForm);
    const panels = [[invitationTab, invitationPanel]];
    const updates = [];
    function addTab(id, title) {
      const button = R.dom("button", { id: key + ":" + id, type: "button" }, T(title));
      const panel = R.dom("div", { id: key + ":" + id + "-panel" });
      panel.tabIndex = 0;
      panels.push([button, panel]);
      return [button, panel];
    }
    if (food) {
      const [button, panel] = addTab("food", "Food");
      updates.push(sessionFoodTab(dialog, button, panel, households.filter(h => typeof h.food === "boolean"),
        session, trigger, closeDialog));
    }
    if (venue) {
      const [button, panel] = addTab("accommodation", "Accommodation");
      dialog.dataset.requiresAccommodation = "true";
      const roster = R.dom("div", { class: "venue-assignment-list session-food-roster" });
      roster.append(makeTable([T("Household"), T("Accommodation access"), T("Status")], households.map(h => {
        const answer = store.accommodation?.find(a => a.venue_id === venue.id && a.household_id === h.id && a.eligible);
        const allowed = h.accommodation_venues?.includes(venue.id);
        return [R.householdName(h), T(allowed ? "food.messages.food_access_allowed" : "No access"),
          !allowed ? "—" : answer ? T(answer.interest === "maybe" ? "Not sure yet" : answer.interest === "yes" ? "Yes" : "No") : T("Unanswered")];
      })));
      const pending = R.dom("p", { class: "micro" }, T("Save or cancel your invitation changes before managing accommodation."));
      const actions = R.dom("div", { class: "venue-assignment-footer session-food-actions" });
      const manage = R.dom("button", { class: "text-button", type: "button" }, T("Manage accommodation"));
      manage.setAttribute("aria-haspopup", "dialog");
      manage.addEventListener("click", () => {
        if (manage.disabled || !accommodation.canView()) return;
        dialog.close();
        accommodation.openManage({ ids: new Set(households.map(h => h.id)), venueId: venue.id, title: session.name, trigger });
      });
      const close = R.dom("button", { class: "btn secondary", type: "button" }, T("Close"));
      close.addEventListener("click", () => closeDialog(close, panel));
      actions.append(manage, close);
      panel.append(R.dom("p", { class: "micro" }, T("Access applies to all sessions at this venue.")),
        households.length ? roster : R.dom("p", { class: "muted" }, T("No matching households.")), pending, actions);
      updates.push((dirty, busy) => {
        manage.disabled = busy || dirty || !households.length;
        button.disabled = close.disabled = busy;
        pending.hidden = !dirty;
      });
    }
    function select(selected) {
      for (const [button, panel] of panels) {
        const active = button === selected;
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", String(active));
        button.tabIndex = active ? 0 : -1;
        panel.hidden = !active;
      }
    }
    for (const [button, panel] of panels) {
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", panel.id);
      button.addEventListener("click", () => select(button));
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", button.id);
      tabs.append(button);
    }
    select(invitationTab);
    dialog.dataset.requiresHouseholdsView = "true";
    dialog.append(tabs, ...panels.map(([, panel]) => panel));
    return (dirty, busy) => updates.forEach(update => update(dirty, busy));
  }
  function sessionFoodTab(dialog, foodTab, foodPanel, households, session, trigger, closeDialog) {
    const separate = session.food_mode === "separate";
    const answers = new Map((store.sessionFood || []).filter(row => row.session_id === session.id)
      .map(row => [row.household_id, row]));
    const tableWrap = R.dom("div", { class: "venue-assignment-list session-food-roster" });
    const values = households.map((h) => {
      const answer = answers.get(h.id);
      const state = session.is_active && h.food && answer?.enabled !== false ? "allowed" : "blocked";
      const interest = state === "allowed"
        ? window.RSVP_ADMIN_OVERVIEW.foodInterestStatus(store, h, session.id) : "ineligible";
      const badge = R.dom("span", { class: "tag" }, T(`food.messages.food_access_${state}`));
      badge.dataset.foodStatus = state;
      return [R.householdName(h) || T("interface.messages.unnamed_household"), badge,
        interest === "ineligible" ? "—" : T(interest === "yes" ? "Yes" : interest === "no" ? "No" : "Unanswered")];
    });
    foodPanel.append(R.dom("p", { class: "micro" }, T("food.messages.food_access_session_help")));
    if (values.length) {
      tableWrap.append(makeTable([T("Household"), T("Food access"), T("Food interest")], values));
      foodPanel.append(tableWrap);
    } else foodPanel.append(R.dom("p", { class: "small muted" }, T("food.messages.food_access_no_session_households")));
    const notice = R.dom("p", { class: "micro" }, T(separate
      ? "Only this session’s assignments and food access are shown." : "food.messages.food_access_scope"));
    const pending = R.dom("p", { class: "micro" }, T("food.messages.food_access_finish_session_edits"));
    const actions = R.dom("div", { class: "venue-assignment-footer session-food-actions" });
    const manage = R.dom("button", { class: "text-button", type: "button" },
      T(separate ? "Food assignments" : "food.messages.manage_food_access"));
    if (!separate) manage.setAttribute("aria-haspopup", "dialog");
    manage.addEventListener("click", () => {
      if (manage.disabled || !foodAccess.canView()) return;
      dialog.close();
      if (separate) foodView.openMenu(session.id, "households");
      else foodAccess.open(trigger, () => recoverAssignmentFocus(trigger));
    });
    const close = R.dom("button", { class: "btn secondary", type: "button" }, T("Close"));
    close.addEventListener("click", () => closeDialog(close, foodPanel));
    actions.append(manage, close);
    foodPanel.append(notice, pending, actions);
    dialog.dataset.foodAccess = "view";
    return (dirty, busy) => {
      manage.disabled = dirty || busy;
      foodTab.disabled = close.disabled = busy;
      pending.hidden = !dirty;
    };
  }
  function venueFoodDialog(venue, trigger) {
    assignmentDialog({
      key: "venue-food:" + venue.id,
      section: "food",
      trigger,
      title: T("food.messages.venue_food"),
      name: venue.name,
      help: T(
        "interface.messages.checked_items_are_available_at_this_venue_changes_apply_here_only",
      ),
      empty: T("food.messages.no_food_items_to_manage"),
      drawChoices(list, addCheck) {
        for (const category of foodMenuCategories()) {
          const items = foodMenuItems(category.name).filter(
            (item) => item.active || item.venue_ids?.includes(venue.id),
          );
          if (!items.length) continue;
          const group = R.dom("fieldset", {
            class: "venue-assignment-category",
          });
          group.append(
            R.dom(
              "legend",
              {},
              category.displayName || category.name || T("interface.messages.uncategorized"),
            ),
          );
          for (const item of items) {
            const checked =
              item.venue_ids?.includes(venue.id) ||
              (item.active && item.venue_ids == null);
            addCheck(group, item.id, foodItemName(item), checked);
          }
          list.append(group);
        }
      },
      saveChanges: (add, remove) =>
        managementRpc("admin_edit_venue_food", {
          p_venue_id: venue.id,
          p_add: add,
          p_remove: remove,
        }),
    });
  }
  async function sessionHouseholdDialog(session, trigger) {
    const protectedIds = new Set(
      await managementRpc("admin_session_invitation_locks"),
    );
    const responders = new Set(store.responses
      .filter(r => r.session_id === session.id).map(r => r.guest_id));
    const answered = new Set(store.guests
      .filter(g => responders.has(g.id)).map(g => g.household_id));
    const guests = new Map();
    for (const guest of store.guests.filter((g) => !g.archived_at)) {
      if (!guests.has(guest.household_id)) guests.set(guest.household_id, []);
      guests.get(guest.household_id).push(guest.id);
    }
    const invited = new Set(
      store.defaults
        .filter((d) => d.session_id === session.id && d.is_invited)
        .map((d) => d.household_id),
    );
    const overrides = new Map(
      store.overrides
        .filter((o) => o.session_id === session.id)
        .map((o) => [o.guest_id, o.is_invited]),
    );
    const tree = ordered(
      store.households.filter((h) => !h.archived_at),
      "household_name",
    );
    const visible = new Set(
      tree.filter((h) => guests.has(h.id)).map((h) => h.id),
    );
    const byId = new Map(tree.map((h) => [h.id, h]));
    for (const id of [...visible]) {
      let parent = byId.get(id)?.parent_id;
      while (parent && byId.has(parent) && !visible.has(parent)) {
        visible.add(parent);
        parent = byId.get(parent).parent_id;
      }
    }
    assignmentDialog({
      key: "session-households:" + session.id,
      section: "invites",
      trigger,
      title: T("interface.messages.manage_households"),
      name: session.name,
      help: T(
        "interface.messages.checked_households_are_invited_to_this_session_individual_guest_e",
      ),
      empty: T("interface.messages.no_households_to_manage"),
      // This roster uses saved assignments, with an individual exception winning over the household default.
      session,
      drawChoices(list, addCheck) {
        renderInvitationHierarchy(list, tree, visible, (h, parent) => {
          const members = guests.get(h.id);
          if (!members) {
            parent.append(
              R.dom("p", { class: "micro muted" }, R.householdName(h)),
            );
            return;
          }
          const history = protectedIds.has(h.id);
          const extension = history && window.RSVP_ADMIN_HOUSEHOLD_SESSIONS.canExtend(
            session, invited.has(h.id), members, overrides, answered.has(h.id),
          );
          const locked = history && !extension;
          const flags = [
            members.some((id) => overrides.has(id))
              ? T("interface.messages.guest_exceptions")
              : null,
            locked ? T("interface.messages.protected_by_rsvp_history") : null,
            extension ? T("interface.messages.extend_invitation") : null,
          ]
            .filter(Boolean)
            .join(" · ");
          addCheck(
            parent,
            h.id,
            R.householdName(h),
            invited.has(h.id),
            locked,
            flags,
          );
        });
      },
      saveChanges: (add, remove) =>
        managementRpc("admin_edit_session_households", {
          p_session_id: session.id,
          p_add: add,
          p_remove: remove,
        }),
    });
  }
  const venuesView = window.RSVP_ADMIN_VENUES.create({
    R,
    T,
    getStore: () => store,
    isEditing: () => true,
    getLanguage: () => window.RSVP_I18N?.language || "en",
    adminTime,
    ordered,
    disclosure,
    btn,
    rpcAction,
    venueForm,
    sessionForm,
    sessionHouseholdDialog,
    show,
  });
  const accommodation = window.RSVP_ADMIN_ACCOMMODATION.create({
    R, T, can, getStore: displayStore, managementRpc, show, reload,
    venueName: answer => translatedName("venue", answer.venue_id, answer.venue_name),
    ordered, planningConfiguration, groupLabel, getActor: () => currentActor(user) ? user : null,
    onSaved(answer) {
      const metric = guestOverview?.accommodation?.find(row =>
        row.household_id === answer.household_id && row.venue_id === answer.venue_id);
      if (metric) Object.assign(metric, { status: answer.status, revision: answer.revision });
      invitesView.refreshOverviewCounts();
      for (const item of document.querySelectorAll("[data-household-stay]")) {
        if (item.dataset.householdStay === answer.household_id)
          item.textContent = accommodation.summary({ id: answer.household_id });
      }
    },
  });
  function renderSessions() {
    if (!accommodation.canView())
      for (const dialog of document.querySelectorAll("dialog[data-requires-accommodation]")) dialog.close();
    venuesView.render();
    accommodation.render();
  }
  async function checkAccess() {
    const actor = user;
    if (!currentActor(actor)) return;
    resetEventLoad();
    A.clear();
    const { data: access, error } = await R.adminRpc("is_admin");
    if (!currentActor(actor)) return;
    if (error) throw error;
    if (access !== true) {
      const invitation = await R.adminRpc("admin_my_invitation");
      if (!currentActor(actor)) return;
      if (invitation.error)
        throw new Error(
          T(
            "interface.messages.your_account_does_not_have_administrator_access_or_invitation_acc",
          ),
        );
      if (!invitation.data)
        throw new Error(
          T(
            "interface.messages.no_active_administrator_invitation_was_found_for_this_account_ask",
          ),
        );
      pendingAdminInvitation = invitation.data;
      $("loginPanel").classList.add("hidden");
      $("acceptInvitationPanel").classList.remove("hidden");
      $("acceptInvitationDetails").textContent =
        invitation.data.name + " · " + invitation.data.email;
      $("invitationPasswordFields").classList.toggle(
        "hidden",
        !invitation.data.needs_password,
      );
      for (const id of ["invitationPassword", "invitationPasswordConfirm"])
        $(id).required = !!invitation.data.needs_password;
      return;
    }
    await window.RSVP_ADMIN_PREFERENCES.load(actor);
    if (!currentActor(actor)) return;
    R.rememberDefaultConnection(R.activeConnection());
    $("acceptInvitationPanel").classList.add("hidden");
    pendingAdminInvitation = null;
    $("loginPanel").classList.add("hidden");
    $("adminTopActions").classList.remove("hidden");
    $("loggedInAs").textContent = actor.email || "";
    const previewTarget = R.guestPreviewTarget();
    if (previewTarget) {
      await A.refresh(() => currentActor(actor));
      if (!currentActor(actor)) return;
      if (A.canPreviewGuest()) {
        await R.adminRpc("admin_record_session", { p_action: "login" });
        if (currentActor(actor)) location.replace(R.guestPreviewURL(previewTarget));
        return;
      }
    }
    tab(tabFromLocation(), false);

    const loaded = await reload();
    if (!currentActor(actor)) return;
    if (loaded && location.hash === "#photo-storage-setup" && activeSettingsTab === "photo-sharing")
      photoSharingView?.openLocalSetup();
    if (loaded && location.hash === "#photo-drive" && activeSettingsTab === "photo-sharing")
      photoSharingView?.openDrive();
    const logged = await R.adminRpc("admin_record_session", {
      p_action: "login",
    });
    if (!currentActor(actor)) return;
    const { databaseChangeNotice, ...entry } = history.state || {};
    if (databaseChangeNotice) {
      history.replaceState(entry, "");
      if (loaded && !logged.error && databaseChangeNotice.actor === actor.id)
        show(T(databaseChangeNotice.message), "success");
    }
    if (!loaded) return;
    if (logged.error)
      show(
        T("interface.messages.signed_in_but_session_logging_is_unavailable"),
        "warning",
      );
    if (previewTarget)
      show(
        T(
          "Guest preview requires access to Households, Invites, Venues and Food.",
        ),
        "warning",
      );
  }
  async function init() {
    document.addEventListener("rsvp:admin-access-lost", () => {
      A.clear();
      window.RSVP_ADMIN_PREFERENCES.clear();
      window.RSVP_CUSTOMIZATION?.clear(); appearanceOwner = null;
      user = null;
      resetEventLoad();
      shortcutsView.clear();
      bulkInvitesView.clear();
      transportSecurity?.clear();
      experimentalView.clear();
      databaseView.clear();
      $("adminTopActions").classList.add("hidden");
      $("loggedInAs").textContent = "";
      $("acceptInvitationPanel").classList.add("hidden");
      $("loginPanel").classList.remove("hidden");
      db?.auth.signOut({ scope: "local" }).catch(() => {});
      show(
        T("Your administrator access or session has ended. Sign in again."),
        "warning",
      );
    });

    $("adminTopActions").append(
      $("refreshButton"),
      $("themeToggle"),
      $("guestPreviewButton"),
      $("logout"),
    );
    $("refreshButton").addEventListener("click", refreshEventData);
    $("logout").addEventListener("click", async () => {
      const actor = user, button = $("logout");
      if (!currentActor(actor)) return;
      signingOut = true;
      button.disabled = true;
      eventLoadVersion++;
      showEventMenus(false);
      try {
        const logged = await R.adminRpc("admin_record_session", { p_action: "logout_requested" });
        if (logged.error)
          show(T("interface.messages.session_logging_is_unavailable"), "warning");
        const result = await db.auth.signOut();
        if (result.error) throw result.error;
        user = null;
        resetEventLoad();
        shortcutsView.clear();
        bulkInvitesView.clear();
        transportSecurity?.clear();
        experimentalView.clear();
        databaseView.clear();
        window.RSVP_ADMIN_PREFERENCES.clear();
        location.reload();
      } catch (error) {
        if (user === actor && !authRecovery?.blocksAccess()) {
          showEventMenus(eventDataActor === actor);
          $("refreshButton").disabled = false;
          show(R.safeError(error), "error");
        }
      } finally {
        signingOut = false;
        button.disabled = false;
      }
    });
    window.addEventListener("resize", updateTabOverflow);
    document.addEventListener("click", (event) => {
      const nav = event.target.closest('.section-workspace .translation-tabs');
      if (nav) requestAnimationFrame(() => revealSectionTab(nav));
    });
    document.addEventListener("keydown", (event) => {
      const nav = event.target.closest('[role="tablist"]');
      if (
        !nav ||
        !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
      )
        return;
      const buttons = Array.from(nav.querySelectorAll('[role="tab"]')).filter(
        (button) => !button.disabled && button.getClientRects().length > 0,
      );
      const index = buttons.indexOf(event.target);
      if (index < 0) return;
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? buttons.length - 1
            : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) %
              buttons.length;
      event.preventDefault();
      buttons[next].click();
      if (nav.isConnected) buttons[next].focus();
    });
    window.addEventListener("popstate", () => {
      tab(tabFromLocation(), false);
      if (location.hash === "#photo-storage-setup" && activeSettingsTab === "photo-sharing")
        photoSharingView?.openLocalSetup();
      if (location.hash === "#photo-drive" && activeSettingsTab === "photo-sharing")
        photoSharingView?.openDrive();
    });
    authRecovery = window.RSVP_ADMIN_AUTH_RECOVERY.create({
      R, T, onMessage: show,
      onBlock: () => {
        A.clear();
        window.RSVP_ADMIN_PREFERENCES.clear();
        user = null;
        resetEventLoad();
        $("loggedInAs").textContent = "";
        shortcutsView.clear();
        bulkInvitesView.clear();
        transportSecurity?.clear();
      experimentalView.clear();
        databaseView.clear();
        pendingAdminInvitation = null;
      },
    });
    // Consume recovery credentials in an isolated client before normal Auth
    // (including language configuration) can read or replace its shared session.
    await authRecovery.start();
    db = R.getClient();
    await window.RSVP_I18N.load();
    authRecovery.refreshText();
    if (!db) {
      $("loginPanel").classList.remove("hidden");
      show(
        T(window.RSVP_CONFIG?.backendDeploymentUnavailable === true
          ? "Local VM deployment is unavailable."
          : "interface.messages.database_not_connected_complete_the_setup_wizard_first"),
        "warning",
      );
      $("loginForm").querySelector("button").disabled = true;
      return;
    }
    const current = authRecovery.blocksAccess() ? null :
      (await db.auth.getUser()).data?.user;
    $("loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (authRecovery.blocksAccess()) return;
      show("");
      const button = e.target.querySelector("button");
      button.disabled = true;
      try {
        const { data, error } = await db.auth.signInWithPassword({
          email: $("loginEmail").value.trim(),
          password: $("loginPassword").value,
        });
        if (error) throw error;
        user = data.user;
        await checkAccess();
      } catch (err) {
        show(R.safeError(err), "error");
      }
      button.disabled = false;
    });
    document
      .querySelectorAll("[data-tab]")
      .forEach((b) => b.addEventListener("click", () => {
        if (!b.disabled) tab(b.dataset.tab);
      }));
    document
      .querySelectorAll("[data-settings-tab]")
      .forEach((b) => b.addEventListener("click", () => {
        if (!b.disabled) settingsTab(b.dataset.settingsTab);
      }));
    bindSectionTabs("foodWorkspaceTabs", () => A.tabAllowed("food"), tab => {
      if (tab.id === "foodCategoriesTab") foodPreparation.render();
      else foodPreparation.closePreview();
    });
    bindSectionTabs("eventWorkspaceTabs", () => A.tabAllowed("events"));
    bindSectionTabs("venueWorkspaceTabs", () => A.tabAllowed("venues"));
    bindSectionTabs("accommodationTabs", accommodation.canView);
    bindSectionTabs("settingsLanguageTabs", () => A.settingsAllowed("languages"));
    bindSectionTabs("settingsInterfaceTabs", () => A.settingsAllowed("checklist"));
    bindSectionTabs("administratorTabs", () => A.settingsAllowed("administrators"));
    bindSectionTabs("logTabs", () => A.settingsAllowed("logs"));
    $("logTabs").addEventListener("click", event => {
      if (event.target.closest('[role="tab"]')) loadLogTab();
    });
    $("settingsToggle").addEventListener("click", () => tab("settings"));
    const logForm = $("logFilters");
    window.RSVP_ADMIN_LOG_DATES.attach(logForm, T);
    logForm.addEventListener("submit", (e) => {
      e.preventDefault();
      loadLogs(true);
    });
    const logMenus = logChoiceIds.map((id) => $(id));
    for (const menu of logMenus) {
      menu.addEventListener("change", () => {
        renderLogFilterCaptions();
        loadLogs(true);
      });
      menu.addEventListener("toggle", () => {
        if (menu.open) for (const other of logMenus) if (other !== menu) other.open = false;
      });
      menu.addEventListener("keydown", (event) => {
        if (!menu.open || event.key !== "Escape") return;
        event.preventDefault();
        menu.open = false;
        menu.querySelector("summary").focus();
      });
    }
    document.addEventListener("click", ({ target }) => {
      for (const menu of logMenus) if (menu.open && !menu.contains(target)) menu.open = false;
    });
    $("logActorChoices").addEventListener("click", ({ target }) => {
      const choice = target.closest("button[data-log-actor]");
      if (!choice) return;
      resetLogChoices(choice.dataset.logActor);
      $("logCategory").open = false;
      $("logCategory").querySelector("summary").focus();
      loadLogs(true);
    });
    $("logReset").addEventListener("click", () => {
      logForm.reset();
      resetLogChoices();
      loadLogs(true);
    });
    $("logMore").addEventListener("click", () => loadLogs(false));
    $("mainSectionToggle").addEventListener("click", () => tab(lastMainTab));
    function labelDisclosures() {
      for (const suffix of ["Households", "Food", "Other"]) {
        for (const action of ["expand", "collapse"]) {
          const button = $(action + suffix);
          const label = T("interface.messages." + action + "_all").replace(/^[⌄›]\s*/, "");
          button.classList.add("list-disclosure");
          button.title = label;
          button.replaceChildren(actionGlyph(action + "All"), R.dom("span", {}, label));
        }
      }
    }
    labelDisclosures();
    document.addEventListener("rsvp:locale-ready", labelDisclosures);
    $("householdOrder").prepend(actionGlyph("order"));
    $("foodCategoryAdd").append(actionGlyph("add"));
    $("foodOrder").prepend(actionGlyph("order"));
    $("expandHouseholds").addEventListener("click", () =>
      expandHouseholdTree(true),
    );
    $("collapseHouseholds").addEventListener("click", () =>
      expandHouseholdTree(false),
    );
    $("inviteSearch").addEventListener("input", invitesView.render);
    document.addEventListener("rsvp:invites-appearance", () => { if (store.settings) invitesView.render(); });
    document.addEventListener("rsvp:overview-appearance", () => {
      if (!store.settings) return;
      statisticsView.render();
      invitesView.render();
    });
    function setFoodDisclosure(selector, open) {
      if (!open) R.closePopups();
      $("adminFoodList")
        .querySelectorAll(selector)
        .forEach((d) => {
          if (d.closest(".food-category[hidden]") || d.classList.contains("food-focused")) return;
          d.open = open;
          if (d.dataset.treeKey) expandedGroups.set(d.dataset.treeKey, open);
        });
    }
    $("expandFood").addEventListener("click", () =>
      setFoodDisclosure("details.food-category[data-tree-key]", true),
    );
    $("collapseFood").addEventListener("click", () =>
      setFoodDisclosure("details[data-tree-key], details[open]", false),
    );
    const unitButton = attachFoodUnitTools($("newFoodType"));
    const newFoodActive = addFoodVisibilityControl($("addFoodForm"), true);
    $("newFoodVenues").before($("addFoodForm").querySelector(".food-guest-visibility"));
    function localizeFoodControls() {
      unitButton.title = T("interface.messages.manage_types");
      unitButton.setAttribute("aria-label", unitButton.title);
      newFoodActive.setAttribute("aria-label", T("Show to guests"));
      newFoodActive.nextElementSibling.title = T(newFoodActive.checked ? "Hide from guests" : "Hidden from guests");
      newFoodActive.parentElement.lastElementChild.textContent = T("Show to guests");
    }
    document.addEventListener("rsvp:locale-ready", localizeFoodControls);
    $("foodSearch").addEventListener("input", renderFood);
    window.RSVP_ADMIN_SEARCH.enhance({
      R, T, iconAction,
      ids: ["householdSearch", "inviteSearch", "foodSearch", "logSearch"],
      onClear: (id, input) => { if (id === "logSearch") input.form?.requestSubmit(); },
    });
    $("cancelFoodCreate").addEventListener("click", () => {
      if ($("addFoodForm").getAttribute("aria-busy") === "true") return;
      $("addFoodForm").closest("dialog")?.close();
    });
    $("addFoodForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const dialog = e.target.closest("dialog");
      if (!can("food", "edit") || !dialog?.open || e.target.hasAttribute("aria-busy")) return;
      const category = $("newFoodCategory").value;
      const { translations, sessions } = foodView.readDraft();
      if (!Object.values(translations).some(row => row.name)) {
        formFeedback(e.target, "error", T("Enter an item name in at least one language."));
        $("newFoodTranslations").querySelector("[role=tabpanel]:not([hidden]) input")?.focus();
        return;
      }
      if (newFoodActive.checked && !$("newFoodVenues").hidden && !sessions.length) {
        $("newFoodVenues").open = true;
        formFeedback(e.target, "error", T("Select a session or turn off Show to guests."));
        $("newFoodVenues").querySelector("summary").focus();
        return;
      }
      const record = {
        category,
        quantity_needed: Number($("newFoodQuantity").value),
        quantity_type: $("newFoodType").value || "Piece(s)",
        active: newFoodActive.checked,
      };
      formFeedback(e.target, "saving");
      e.target.setAttribute("aria-busy", "true");
      const controls = [...e.target.querySelectorAll(":enabled")];
      for (const control of controls) control.disabled = true;
      try {
        await managementRpc("admin_create_food_item", {
          p_item: record, p_translations: translations, p_sessions: sessions,
        });
        dialog.close();
        await reload();
        show(T("food.messages.food_item_added"), "success");
      } catch (error) {
        formFeedback(e.target, "error", R.safeError(error));
        show(R.safeError(error), "error");
      } finally {
        e.target.removeAttribute("aria-busy");
        for (const control of controls) control.disabled = false;
      }
    });
    $("addAdminForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const button = e.target.querySelector("button");
      button.disabled = true;
      $("adminInviteStatus").textContent = T(
        "interface.messages.sending_invitation",
      );
      try {
        await sendAdminInvitation({
          email: $("newAdminEmail").value.trim(),
          name: $("newAdminName").value.trim(),
        });
        e.target.reset();
        await reload();
        $("adminInviteStatus").textContent = T(
          "interface.messages.administrator_invitation_email_sent",
        );
        show(
          T("interface.messages.administrator_invitation_email_sent"),
          "success",
        );
      } catch (error) {
        $("adminInviteStatus").textContent = R.safeError(error);
        await refreshAdminInvitations();
      } finally {
        button.disabled = false;
      }
    });
    $("acceptInvitationForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!pendingAdminInvitation) return;
      const button = e.target.querySelector('button[type="submit"]');
      button.disabled = true;
      $("acceptInvitationStatus").textContent = T(
        "interface.messages.accepting_invitation",
      );
      try {
        if (pendingAdminInvitation.needs_password) {
          const password = $("invitationPassword").value;
          if (
            password.length < 12 ||
            password !== $("invitationPasswordConfirm").value
          )
            throw new Error(
              T(
                "interface.messages.enter_matching_passwords_of_at_least_12_characters",
              ),
            );
          const result = await db.auth.updateUser({ password });
          if (result.error) throw result.error;
          $("invitationPassword").value = "";
          $("invitationPasswordConfirm").value = "";
          pendingAdminInvitation.needs_password = false;
        }
        const { error } = await R.adminRpc("admin_accept_invitation", {
          p_id: pendingAdminInvitation.id,
        });
        if (error) throw error;
        history.replaceState(null, "", location.pathname);
        await checkAccess();
        show(
          T("interface.messages.administrator_invitation_accepted"),
          "success",
        );
      } catch (error) {
        $("acceptInvitationStatus").textContent = R.safeError(error);
      } finally {
        button.disabled = false;
      }
    });
    $("declineInvitationSession").addEventListener("click", async () => {
      const { error } = await db.auth.signOut();
      if (error) $("acceptInvitationStatus").textContent = R.safeError(error);
      else location.assign(location.pathname);
    });
    {
      const form = $("languagePreferences"),
        save = form.querySelector("button[type=submit]"),
        cancel = R.dom(
          "button",
          { type: "button", class: "btn secondary", "data-discard": "true" },
          T("Cancel"),
        );
      cancel.addEventListener("click", () => restoreDraft(form));
      formActions(form, save, cancel);
    }
    $("eventSettingsForm").addEventListener("input", validateFoodCutoff);
    $("eventSettingsForm").addEventListener("change", validateFoodCutoff);
    $("settingDefaults").addEventListener("invalid", () => { $("settingDefaults").open = true; }, true);
    $("settingTimezone").addEventListener("change", ({ currentTarget: timezone }) => {
      for (const [id, key] of eventDeadlineFields) {
        const field = $(id), original = store.settings?.[key];
        // A zone-only edit changes the displayed wall time, not the saved instant.
        if (original && field.value === deadlineWallTime(original, timezone.dataset.previousZone)) {
          field.value = deadlineWallTime(original, timezone.value);
          window.RSVP_ADMIN_PREFERENCES.refreshDatePicker(field);
        }
      }
      timezone.dataset.previousZone = timezone.value;
    });
    $("publishEventButton").addEventListener("click", async (event) => {
      if (publicationBusy || !can("settings", "edit") || store.settings?.is_published) return;
      if (!$("publishAck").checked) {
        show(
          T(
            "interface.messages.confirm_the_release_acknowledgement_before_publishing",
          ),
          "warning",
        );
        return;
      }
      const ready = () =>
        store.settings?.event_name &&
        hasEventDate(window.RSVP_PLACEHOLDERS.eventSchedule(store)) &&
        store.settings?.website_url &&
        store.sessions.some((x) => x.is_active) &&
        store.defaults.some((x) => x.is_invited);
      if (!ready()) {
        const schedule = window.RSVP_PLACEHOLDERS.eventSchedule(store);
        show(T(schedule && !schedule.days.length ? "interface.messages.event_dates_incomplete"
          : "interface.messages.complete_the_event_name_date_website_url_active_session_and_invit"), "error");
        return;
      }
      if (
        !await window.RSVP_INLINE.confirm(T(
            "food.messages.publish_this_event_now_invite_code_holders_may_access_guest_rsvp_",
          ), { action: "Publish event", trigger: event.currentTarget })
      )
        return;
      if (publicationBusy || !can("settings", "edit") || !$("publishAck").checked || store.settings?.is_published || !ready()) return;
      publicationBusy = true;
      syncApplicationPublication();
      try {
        const { error } = await db.from("event_settings").update({ is_published: true, updated_at: new Date().toISOString() }).eq("id", 1);
        if (error) show(R.safeError(error), "error");
        else {
          show(T("interface.messages.event_published_2"), "success");
          $("publishAck").checked = false;
          await reload();
        }
      } catch (error) { show(R.safeError(error), "error"); }
      finally { publicationBusy = false; syncApplicationPublication(); }
    });
    $("unpublishEventButton").addEventListener("click", async (event) => {
      if (publicationBusy || !can("settings", "edit") || !store.settings?.is_published) return;
      if (
        !await window.RSVP_INLINE.confirm(T(
            "interface.messages.unpublish_this_event_guest_access_to_published_event_details_will",
          ), { action: "Unpublish event", trigger: event.currentTarget })
      )
        return;
      if (publicationBusy || !can("settings", "edit")) return;
      publicationBusy = true;
      syncApplicationPublication();
      try {
        const { error } = await db.from("event_settings").update({ is_published: false, updated_at: new Date().toISOString() }).eq("id", 1);
        if (error) show(R.safeError(error), "error");
        else {
          show(T("interface.messages.event_unpublished"), "success");
          await reload();
        }
      } catch (error) { show(R.safeError(error), "error"); }
      finally { publicationBusy = false; syncApplicationPublication(); }
    });

    if (current) {
      user = current;
      try {
        await checkAccess();
      } catch (e) {
        if (currentActor(current)) show(R.safeError(e), "error");
      }
    }
  }
  document.addEventListener("DOMContentLoaded", () => {
    (A.init({
      R,
      getStore: () => store,
      reload,
      isEditing: () => true,
      show,
      iconAction,
      formFeedback,
      adminTime,
      renderInvitations: renderAdminInvitations,
    }),
    window.RSVP_ADMIN_TOOLS?.init({
      onTasksChanged: statisticsView.refreshTasks,
      async taskRpc(name, args) {
        const actor = user;
        const result = await managementRpc(name, args);
        if (currentActor(actor)) changeAlert.tasksSaved();
        return result;
      },
      categoryNameFields: foodView.categoryNameFields,
      directoryTabs,
      R,
      openFoodRecipe,
      can, actionGlyph,
      getStore: () => store,
      getActor: () => user?.id || null,
      reload,
      returnToInvitesAfterDatabaseChange,
      isEditing: () => true,
      show,
      foodMenuCategories,
      foodMenuItems,
      ordered,
      iconAction,
      cleanSave,
      formFeedback,
      restoreDraft,
      formActions,
      lifecycleControls,
      footerAction,
    }),
    initContent(),
    init()).catch((e) => show(R.safeError(e), "error"));
  });
})();
