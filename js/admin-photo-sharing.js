(function () {
  "use strict";

  function create({ R, T, can, iconAction, actionGlyph, photoSharing, settingsHost, guestOptionsHost, reviewHost, activityHost, getHouseholdName, getActor,
    reviewEnabled = () => true, onQueueChange = () => {} }) {
    const tr = (key, params) => T(`interface.messages.photo_sharing_${key}`, params);
    const editable = () => can("settings", "edit");
    const currentActor = getActor || (() => true);
    const providerLabels = { disk: "Direct Disk", supabase: "Supabase Storage", drive: "Google Drive" };
    const providerOrder = Object.keys(providerLabels);
    const approachLabels = {
      keep: "plan_keep", "copy-approval": "plan_copy_approval", "copy-upload": "plan_copy_upload",
      "move-approval": "plan_move_approval",
    };
    const isCopy = approach => approach === "copy-approval" || approach === "copy-upload";
    const scanKinds = ["linked", "recoverable", "unmatched", "missing"];
    let settingsTabs, settingsCard, activeSettingsTab, storageEditor, uploadsEditor, providerActor;
    let guestOptionsMounted = false, guestEditor, galleryEditor, unavailableGuestOptions;
    let driveCard, driveQuotaCard, driveScanCard, driveManagement, driveScan, driveContext, driveStatus,
      folderSelect, pollTimer, driveGeneration = 0;
    let reviewView;

    function button(label, handler, type = "button") {
      const control = R.dom("button", { type, class: "btn secondary" }, T(label));
      if (handler) control.addEventListener("click", handler);
      return control;
    }

    function heading(title, tag = "h3") {
      const node = R.dom("div", { class: "settings-card-heading" });
      node.append(R.dom(tag, {}, title));
      return node;
    }

    function field(label, input) {
      const node = R.dom("label");
      node.append(R.dom("span", {}, label), input);
      return node;
    }

    function checkbox(label, value) {
      const input = R.dom("input", { type: "checkbox" });
      input.checked = Boolean(value);
      const node = R.dom("label", { class: "checkbox-label" });
      node.append(input, R.dom("span", {}, label));
      return [node, input];
    }

    function announce(target, value, failed = false) {
      if (!target) return;
      target.textContent = value;
      target.classList.toggle("photo-sharing-error", failed);
    }

    function orderedPlan({ providers, primary, approach, targets }) {
      return {
        providers: providerOrder.filter(id => providers.includes(id)),
        primary,
        approach,
        targets: providerOrder.filter(id => targets.includes(id)),
      };
    }

    const singleStorage = { providers: ["supabase"], primary: "supabase", approach: "keep", targets: [] };

    const configuredPlan = settings => orderedPlan(settings.storagePlan || singleStorage);
    const samePlan = (left, right) => JSON.stringify(left) === JSON.stringify(right);

    const providerName = id => providerLabels[id] ? T(providerLabels[id]) : "–";

    function providerList(ids) {
      return new Intl.ListFormat(document.documentElement.lang || "en").format(ids.map(providerName));
    }

    function formatBytes(value, decimal = false) {
      if (!Number.isFinite(value) || value < 0) return T("Unavailable");
      const units = decimal ? ["B", "KB", "MB", "GB", "TB", "PB", "EB"] : ["B", "KiB", "MiB", "GiB", "TiB"];
      const base = decimal ? 1000 : 1024;
      let unit = 0;
      while (value >= base && unit < units.length - 1) {
        value /= base;
        unit++;
      }
      const size = new Intl.NumberFormat(document.documentElement.lang || "en", { maximumFractionDigits: 1 }).format(value);
      return size + " " + units[unit];
    }

    function formatCheckedAt(value) {
      const time = new Date(value);
      return value && Number.isFinite(time.getTime())
        ? window.RSVP_ADMIN_PREFERENCES.formatLocalTimestamp(time) : "–";
    }

    function providerMetric(label, value) {
      const metric = R.dom("div");
      const description = R.dom("dd");
      description.append(value);
      metric.append(R.dom("dt", {}, label), description);
      return metric;
    }

    function usedFor(provider) {
      const plan = configuredPlan(photoSharing.getSettings());
      const usage = plan.primary === provider ? tr("provider_default_uploads") :
        plan.targets.includes(provider) ? tr(approachLabels[plan.approach]) :
          plan.providers.includes(provider) ? tr("provider_manual_moves") : T("Disabled");
      const detail = R.dom("span", { class: "photo-provider-use" }, usage);
      if (editable()) {
        const change = R.dom("button", { type: "button", class: "photo-provider-change" }, T("Change in Storage plan"));
        change.addEventListener("click", () => selectSettingsTab("plan", true));
        detail.append(change);
      }
      return providerMetric(tr("provider_used_for"), detail);
    }

    function providerDetails() {
      return R.dom("dl", { class: "photo-provider-details" });
    }

    function providerHeading(title, status, good) {
      const node = heading(title);
      node.classList.add("photo-provider-heading");
      if (status) {
        const badge = R.dom("span", { class: "photo-provider-badge" }, status);
        if (!good) badge.classList.add("photo-provider-badge-warning");
        node.append(badge);
      }
      return node;
    }

    function primaryButton(text, callback) {
      const control = button(text, callback);
      control.classList.remove("secondary");
      return control;
    }

    function renderStoragePlan() {
      if (!settingsCard) return;
      const actor = currentActor();
      const settings = photoSharing.getSettings();
      const ready = photoSharing.isReady();
      if (editable() && actor) {
        if (storageEditor?.actor !== actor) storageEditor = null;
        if (ready && !storageEditor) storageEditor = buildStorageEditor(actor, settings);
        if (storageEditor) {
          storageEditor.sync(settings, ready);
          return;
        }
      }
      storageEditor = null;
      const summary = R.dom("dl", { class: "record-read-grid compact-read-grid" });
      const storagePlan = configuredPlan(settings);
      for (const [key, value] of [
        [tr("plan_providers"), providerList(storagePlan.providers)],
        [tr("default_storage"), providerName(storagePlan.primary)],
        [tr("plan_approach"), tr(approachLabels[storagePlan.approach])],
        ...(storagePlan.targets.length ? [[tr("destination"), providerList(storagePlan.targets)]] : []),
      ]) summary.append(R.dom("dt", {}, key), R.dom("dd", {}, value));
      settingsCard.replaceChildren(summary);
      if (!ready) settingsCard.append(R.dom("p", { class: "micro" }, T("Photo sharing is unavailable.")));
    }

    function choiceFieldset(label, columns, help) {
      const fieldset = R.dom("fieldset", { class: "photo-storage-fieldset" });
      const cards = R.dom("div", { class: "photo-storage-choices " + columns });
      fieldset.append(R.dom("legend", {}, label));
      if (help) fieldset.append(help);
      fieldset.append(cards);
      return { fieldset, cards };
    }

    function addChoice({ cards }, name, value, label, type = "radio", description) {
      const input = R.dom("input", { type, name, value });
      const card = R.dom("label", { class: "photo-storage-choice" });
      const copy = R.dom("span", { class: "photo-storage-choice-copy" });
      const titleId = name + "-" + value + "-title";
      copy.append(R.dom("strong", { id: titleId }, label));
      input.setAttribute("aria-labelledby", titleId);
      let note;
      if (description !== undefined) {
        note = R.dom("small", { id: name + "-" + value + "-description" }, description);
        input.setAttribute("aria-describedby", note.id);
        copy.append(note);
      }
      card.append(input, copy);
      cards.append(card);
      return { input, card, note };
    }

    function buildStorageEditor(actor, settings) {
      const form = R.dom("form", { class: "stacked-form photo-plan-form" });
      const providers = choiceFieldset(tr("plan_providers"), "photo-plan-three-choices");
      const providerPanel = R.dom("section", { class: "photo-plan-providers" });
      providerPanel.append(providers.fieldset);

      const planPanel = R.dom("section", { class: "photo-plan-panel" });
      const defaultStorage = choiceFieldset(tr("default_storage"), "photo-plan-three-choices",
        R.dom("p", { class: "micro" }, tr("plan_upload_destination_help")));
      const oneProvider = R.dom("p", { class: "micro" }, tr("plan_one_provider"));
      const approach = choiceFieldset(tr("plan_approach"), "photo-plan-two-choices", oneProvider);
      const copies = choiceFieldset(tr("plan_copy_destinations"), "photo-plan-two-choices");
      const move = choiceFieldset(tr("plan_move_destination"), "photo-plan-two-choices");
      const providerCards = {}, defaultCards = {}, copyCards = {}, moveCards = {}, approachCards = {};
      for (const id of providerOrder) {
        const label = providerName(id);
        providerCards[id] = addChoice(providers, "photo-provider", id, label, "checkbox", "");
        defaultCards[id] = addChoice(defaultStorage, "photo-default", id, label);
        copyCards[id] = addChoice(copies, "photo-copy", id, label, "checkbox");
        moveCards[id] = addChoice(move, "photo-move", id, label);
      }
      const setupDrive = button("Set up Google Drive", () => selectSettingsTab("drive", true));
      setupDrive.classList.add("photo-plan-setup-drive");
      providers.cards.append(setupDrive);
      for (const [id, label] of Object.entries(approachLabels))
        approachCards[id] = addChoice(approach, "photo-approach", id, tr(label), "radio", tr(label + "_help"));

      const planProblem = R.dom("p", { class: "micro photo-sharing-error" });
      planProblem.setAttribute("role", "status");
      planPanel.append(defaultStorage.fieldset, approach.fieldset,
        copies.fieldset, move.fieldset, planProblem);

      const flowPanel = R.dom("section", { class: "photo-plan-side" });
      const flow = R.dom("div", { class: "photo-plan-flow" });
      flow.setAttribute("aria-live", "polite");
      flow.setAttribute("aria-atomic", "true");
      const steps = R.dom("dl");
      const firstStep = R.dom("div");
      const firstDestination = R.dom("dd");
      firstStep.append(R.dom("dt", {}, tr("plan_on_upload")), firstDestination);
      const nextStep = R.dom("div");
      const nextTitle = R.dom("dt"), nextDestination = R.dom("dd");
      nextStep.append(nextTitle, nextDestination);
      steps.append(firstStep, nextStep);
      const flowNote = R.dom("p", { class: "micro" });
      flow.append(steps, flowNote);
      flowPanel.append(R.dom("h3", {}, tr("plan_route")), flow);

      const layout = R.dom("div", { class: "photo-plan-layout" });
      layout.append(planPanel, flowPanel);
      const feedback = R.dom("p", { class: "micro form-feedback" });
      feedback.setAttribute("role", "status");
      const actions = R.dom("div", { class: "form-actions" });
      const cancel = button("Cancel", () => {
        if (!current() || saving) return;
        plan = baseline;
        report(available ? "" : T("Photo sharing is unavailable."), !available);
        updateControls();
        form.querySelector('input[name="photo-provider"]:enabled')?.focus({ preventScroll: true });
      });
      const save = button("Save", null, "submit");
      save.classList.remove("secondary");
      actions.append(feedback, cancel, save);
      form.append(providerPanel, layout, actions);

      let baseline = configuredPlan(settings), plan = baseline, latest = settings;
      let saving = false, available = true;
      const editor = { actor, sync };
      const current = () => storageEditor === editor && currentActor() === actor && editable();

      function report(message = "", failed = false) {
        announce(feedback, message, failed);
        feedback.dataset.state = failed ? "error" : "";
      }

      function editPlan({ name, value, checked }) {
        let { providers, primary, approach, targets } = plan;
        if (name === "photo-provider") {
          providers = checked ? [...providers, value] : providers.filter(id => id !== value);
          if (!providers.includes(primary))
            primary = ["supabase", "disk", "drive"].find(id => providers.includes(id)) || "";
          const secondary = providerOrder.filter(id => id !== primary && providers.includes(id));
          targets = targets.filter(id => secondary.includes(id));
          if (providers.length < 2) {
            approach = "keep";
            targets = [];
          } else if (plan.providers.length < 2) {
            approach = "copy-approval";
            targets = secondary;
          } else if (isCopy(approach)) {
            if (checked && secondary.includes(value)) targets.push(value);
            if (!targets.length) targets = secondary;
          } else if (approach === "move-approval" && !targets.length) {
            targets = secondary.slice(0, 1);
          }
        } else if (name === "photo-default") {
          targets = targets.map(id => id === value ? primary : id);
          primary = value;
        } else if (name === "photo-approach") {
          const secondary = providerOrder.filter(id => id !== primary && providers.includes(id));
          if (value === "keep") targets = [];
          if (value === "move-approval") targets = secondary.slice(0, 1);
          if (isCopy(value) && !isCopy(approach)) targets = secondary;
          approach = value;
        } else if (name === "photo-copy") {
          targets = checked ? [...targets, value] : targets.filter(id => id !== value);
        } else if (name === "photo-move") {
          targets = [value];
        }
        plan = orderedPlan({ providers, primary, approach, targets });
      }

      function renderFlow() {
        const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
        const destination = providerName(plan.primary);
        const copies = isCopy(plan.approach);
        const moves = plan.approach === "move-approval";
        const hasTargets = plan.targets.length > 0;
        const to = hasTargets ? providerList(plan.targets) : "";
        write(firstDestination, plan.primary ? destination : tr("plan_choose_provider"));
        nextStep.hidden = !(hasTargets && (copies || moves));
        write(nextTitle, tr(plan.approach === "copy-upload" ? "plan_upload_verified" : "plan_on_approval"));
        write(nextDestination, hasTargets ? tr(moves ? "plan_move_to" : "plan_copy_to", { to }) : "");
        flowNote.hidden = !plan.primary;
        write(flowNote, moves
          ? tr("plan_verify_move", { provider: destination })
          : tr("plan_keep_at", { provider: destination }));
      }

      function updateControls() {
        const disabled = saving || !available;
        const dirty = !samePlan(plan, baseline);
        const eligible = plan.providers.filter(id => id !== plan.primary);
        const diskReady = Boolean(latest.directDisk?.label);
        const driveReady = driveDestinationReady();
        const diskProblem = plan.providers.includes("disk") && !diskReady;
        const driveProblem = plan.providers.includes("drive") && !driveReady;
        setupDrive.hidden = driveReady;
        setupDrive.disabled = disabled;
        for (const id of providerOrder) {
          const provider = providerCards[id], defaultChoice = defaultCards[id];
          const selected = plan.providers.includes(id), secondary = eligible.includes(id);
          const unavailable = (id === "disk" && !diskReady) || (id === "drive" && !driveReady);
          provider.input.checked = selected;
          // A saved provider that lost access can still be removed from the plan.
          provider.input.disabled = disabled || (unavailable && !selected);
          if (id === "disk") provider.note.textContent = diskReady
            ? tr("plan_writable_at", { folder: latest.directDisk.label }) : tr("plan_disk_unavailable");
          if (id === "supabase") provider.note.textContent = tr("plan_private_bucket");
          if (id === "drive") provider.note.textContent = driveReady
            ? (latest.driveFolder.name || tr("drive_connected")) : tr("storage_drive_unavailable");
          defaultChoice.input.checked = plan.primary === id;
          defaultChoice.input.disabled = disabled || !selected || unavailable;
          for (const choice of [copyCards[id], moveCards[id]]) {
            choice.card.hidden = !secondary;
            choice.input.disabled = disabled || !secondary || unavailable;
            choice.input.checked = plan.targets.includes(id);
          }
        }
        for (const [id, choice] of Object.entries(approachCards)) {
          choice.input.checked = id === plan.approach;
          choice.input.disabled = disabled || !plan.providers.length || id !== "keep" && !eligible.length;
        }
        copies.fieldset.hidden = !isCopy(plan.approach);
        move.fieldset.hidden = plan.approach !== "move-approval";
        oneProvider.hidden = plan.providers.length !== 1;
        const problem = !plan.providers.length ? tr("plan_choose_provider")
          : isCopy(plan.approach) && !plan.targets.length ? tr("plan_choose_target")
          : diskProblem ? tr("plan_disk_unavailable") : driveProblem ? tr("drive_device_setup") : "";
        planProblem.hidden = !problem;
        if (planProblem.textContent !== problem) planProblem.textContent = problem;

        flowPanel.hidden = diskProblem || driveProblem;
        if (!flowPanel.hidden) renderFlow();
        cancel.disabled = saving || !dirty;
        save.disabled = disabled || !dirty || Boolean(problem);
        form.dataset.dirty = String(dirty);
        form.setAttribute("aria-busy", String(saving));
        if (!dirty) window.RSVP_I18N?.markClean?.(form);
      }

      function sync(settings, ready) {
        if (ready !== available && !saving)
          report(ready ? "" : T("Photo sharing is unavailable."), !ready);
        available = ready;
        latest = settings;
        if (ready && !saving) {
          const draft = samePlan(plan, baseline) ? null : plan;
          baseline = configuredPlan(settings);
          plan = draft || baseline;
        }
        updateControls();
      }

      form.addEventListener("input", event => {
        if (event.target.name.startsWith("photo-")) editPlan(event.target);
        report();
        queueMicrotask(updateControls);
      });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!current() || save.disabled || !form.reportValidity()) return;
        const patch = { storagePlan: plan };
        const focused = form.contains(document.activeElement) ? document.activeElement : null;
        saving = true;
        report(T("Saving…"));
        updateControls();
        try {
          const result = await photoSharing.saveRealSettings(patch, { shouldContinue: current });
          if (!current()) return;
          const confirmed = photoSharing.isReady() ? configuredPlan(photoSharing.getSettings()) : null;
          if (result.ok || (confirmed && samePlan(confirmed, patch.storagePlan))) {
            baseline = confirmed || (result.settings ? configuredPlan(result.settings) : patch.storagePlan);
            plan = baseline;
            report(T("Saved"));
          } else report(T("Photo sharing is unavailable."), true);
        } catch (_) {
          if (current()) report(T("Photo sharing is unavailable."), true);
        } finally {
          if (current()) {
            saving = false;
            sync(photoSharing.getSettings(), photoSharing.isReady());
            if (available && focused && (document.activeElement === document.body || focused === document.activeElement)) {
              const destination = focused.disabled ? defaultCards[plan.primary]?.input : focused;
              destination?.focus({ preventScroll: true });
            }
          }
        }
      });
      settingsCard.replaceChildren(form);
      return editor;
    }

    const albumOptions = [
      ["albumsEnabled", "Enable albums", "Disabling albums keeps approved photos in All photos."],
      ["allowCaptions", "Allow photo captions", "Guests can add captions to uploads and see captions on approved photos."],
      ["showPhotographer", "Show photographer’s name", "Show only the first name."],
      ["allowComments", "Allow guest comments"],
      ["requireCommentApproval", "Require comment approval"],
      ["allowDownloads", "Allow original downloads"],
      ["highlightNew", "Highlight new photos"],
    ];

    function guestAccessValues(settings) {
      const legacyUploads = settings.uploadsOpen === true;
      const legacyAlbum = settings.guestAlbumVisible === true;
      return {
        uploadsBeforeRsvp: settings.uploadsBeforeRsvp ?? legacyUploads,
        uploadsAfterRsvp: settings.uploadsAfterRsvp ?? legacyUploads,
        maxPerHousehold: settings.maxPerHousehold || 20,
        guestAlbumBeforeRsvp: settings.guestAlbumBeforeRsvp ?? legacyAlbum,
        guestAlbumAfterRsvp: settings.guestAlbumAfterRsvp ?? legacyAlbum,
        ...settings.albumPreferences,
      };
    }

    function renderGuestOptions() {
      if (!guestOptionsMounted) return;
      const actor = currentActor(), mayEdit = editable() && !!actor;
      const ready = photoSharing.isReady();
      const settings = photoSharing.getSettings();
      if (guestEditor?.actor !== actor || guestEditor?.mayEdit !== mayEdit) {
        guestEditor?.form.remove();
        galleryEditor?.form.remove();
        guestEditor = galleryEditor = null;
      }
      if (!guestEditor && ready) {
        unavailableGuestOptions = null;
        guestEditor = buildGuestOptions(actor, mayEdit);
        guestOptionsHost.replaceChildren(guestEditor.form);
      } else if (!guestEditor && !unavailableGuestOptions?.isConnected) {
        unavailableGuestOptions = R.dom("section", { class: "panel settings-card" });
        unavailableGuestOptions.append(heading(T("Guest access"), "h2"),
          R.dom("p", { class: "muted" }, T("Photo sharing is unavailable.")));
        guestOptionsHost.replaceChildren(unavailableGuestOptions);
      }
      guestEditor?.sync(settings, ready);
      if (ready && settings.galleryPreferences && !galleryEditor) {
        galleryEditor = buildGalleryOptions(actor, mayEdit);
        guestOptionsHost.append(galleryEditor.form);
      }
      galleryEditor?.sync(settings, ready && !!settings.galleryPreferences);
    }

    const uploadMiB = 1024 * 1024;
    const uploadDefaults = { guestConcurrency: 2, maxBytes: 8 * uploadMiB, convertHeic: true, resizeOversized: true };
    const uploadPreferences = settings => ({ ...uploadDefaults, ...settings.uploadPreferences });

    function renderUploads() {
      const tab = settingsTabs?.get("uploads");
      if (!tab || activeSettingsTab !== "uploads") return;
      const actor = currentActor(), mayEdit = editable() && !!actor;
      if (uploadsEditor?.actor !== actor || uploadsEditor?.mayEdit !== mayEdit) {
        uploadsEditor = buildUploadsEditor(tab, actor, mayEdit);
        tab.panel.replaceChildren(uploadsEditor.form);
      }
      uploadsEditor.sync();
      const provider = uploadsEditor.provider.value;
      const selected = settingsTabs.get(provider);
      if (selected && !selected.pending && !selected.providerStatus &&
          configuredPlan(photoSharing.getSettings()).providers.includes(provider)) void loadProviderStatus(provider);
    }

    function buildUploadsEditor(tab, actor, mayEdit) {
      const form = R.dom("form", { class: "photo-upload-settings" });
      const locale = document.documentElement.lang || "en";
      const formatNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
      const formatSeconds = new Intl.NumberFormat(locale, { style: "unit", unit: "second", maximumFractionDigits: 2 });
      const timeOption = value => [String(value), tr("uploads_at_a_time", { count: formatNumber.format(value) })];
      function select(items) {
        const input = R.dom("select");
        for (const [value, label] of items) input.append(R.dom("option", { value }, label));
        return input;
      }
      function section(id, key, help) {
        const panel = R.dom("section");
        const title = heading(tr(key));
        title.firstElementChild.id = id;
        panel.setAttribute("aria-labelledby", id);
        panel.append(title, R.dom("p", { class: "muted" }, tr(help)));
        form.append(panel);
        return panel;
      }
      function describedField(label, control, helpId, help) {
        const wrapper = R.dom("div", { class: "photo-upload-field" });
        control.setAttribute("aria-describedby", helpId);
        wrapper.append(field(tr(label), control), R.dom("small", { id: helpId, class: "muted" }, tr(help)));
        return wrapper;
      }
      function preparationChoice(key) {
        const [label, control] = checkbox(tr("upload_preparation_" + key), true);
        const helpId = "photo-upload-" + key + "-help";
        const copy = label.lastElementChild;
        const name = R.dom("strong", { id: "photo-upload-" + key + "-label" }, copy.textContent);
        const help = R.dom("small", { id: helpId, class: "muted" }, tr("upload_preparation_" + key + "_help"));
        control.setAttribute("role", "switch");
        control.setAttribute("aria-labelledby", name.id);
        control.setAttribute("aria-describedby", helpId);
        label.classList.add("photo-storage-choice");
        copy.replaceChildren(name, help);
        return [label, control];
      }

      const guest = select([1, 2, 3].map(timeOption));
      const size = select([2, 4, 6, 8].map(mib => [String(mib * uploadMiB), formatBytes(mib * uploadMiB)]));
      const eventLimits = section("photo-upload-limits-title", "uploads_event_limits", "uploads_event_scope");
      const eventFields = R.dom("div", { class: "photo-upload-fields" });
      eventFields.append(
        describedField("uploads_guest_parallel", guest, "photo-upload-guest-help", "uploads_guest_help"),
        describedField("uploads_max_size", size, "photo-upload-size-help", "uploads_size_help"),
      );
      const settingsUnavailable = R.dom("p", { class: "micro" }, T("Photo sharing is unavailable."));
      eventLimits.append(eventFields, settingsUnavailable);
      const preparation = section("photo-upload-preparation-title", "upload_preparation_title", "upload_preparation_scope");
      const preparationFields = R.dom("div", { class: "photo-upload-fields" });
      const [convertChoice, convert] = preparationChoice("convert");
      const [resizeChoice, resize] = preparationChoice("resize");
      preparationFields.append(convertChoice, resizeChoice);
      preparation.append(preparationFields);

      const organizer = section("photo-upload-organizer-title", "uploads_organizer", "uploads_organizer_scope");
      const provider = select(["supabase", "drive", "disk"].map(id => [id, providerName(id)]));
      provider.value = configuredPlan(photoSharing.getSettings()).primary;
      const limit = select([["auto", ""], ...Array.from({ length: 9 }, (_, index) => timeOption(index + 1))]);
      const organizerFields = R.dom("div", { class: "photo-upload-fields" });
      organizerFields.append(field(tr("storage_provider"), provider), field(tr("uploads_organizer_parallel"), limit));
      organizer.append(organizerFields);
      const bandwidth = R.dom("section", { class: "photo-upload-bandwidth" });
      const bandwidthTitle = R.dom("h4", { id: "photo-upload-bandwidth-title" }, tr("bandwidth_title"));
      bandwidth.setAttribute("aria-labelledby", bandwidthTitle.id);
      const bandwidthDescription = R.dom("div");
      bandwidthDescription.append(bandwidthTitle, R.dom("p", { class: "muted" }, tr("uploads_bandwidth_help")));
      const bandwidthHeading = R.dom("div", { class: "photo-upload-bandwidth-heading" });
      const run = button(tr("bandwidth_run"), () => void runTest());
      bandwidthHeading.append(bandwidthDescription, run);
      const results = R.dom("div", { class: "photo-upload-test-results" });
      const testStatus = R.dom("p", { class: "micro" });
      testStatus.setAttribute("role", "status");
      const apply = button(tr("bandwidth_apply"), () => {
        const recommendation = tests.get(provider.value)?.recommendation;
        if (mayEdit && current() && recommendation && !apply.disabled) {
          changeLimit(recommendation);
          limit.focus();
        }
      });
      results.append(testStatus, apply);
      const unavailable = R.dom("p", { class: "micro" }, tr("bandwidth_unavailable"));
      const measurements = R.dom("details", { class: "photo-upload-measurements" });
      const measurementsLabel = R.dom("summary");
      const tableWrap = R.dom("div", { class: "table-wrap photo-bandwidth-results" });
      const table = R.dom("table", { class: "data-table" });
      const header = R.dom("thead");
      const columns = R.dom("tr");
      for (const key of ["bandwidth_connections", "bandwidth_elapsed", "bandwidth_throughput"]) {
        const column = R.dom("th", {}, tr(key));
        column.scope = "col";
        columns.append(column);
      }
      header.append(columns);
      const rows = R.dom("tbody");
      table.append(R.dom("caption", {}, tr("bandwidth_results")), header, rows);
      tableWrap.append(table);
      measurements.append(measurementsLabel, tableWrap);
      bandwidth.append(bandwidthHeading, unavailable, results, measurements);
      organizer.append(bandwidth);

      const feedback = R.dom("p", { class: "micro form-feedback" });
      feedback.setAttribute("role", "status");
      const footer = R.dom("div", { class: "form-actions" });
      const cancel = button("Cancel", () => {
        if (!current() || !mayEdit || saving) return;
        baseline = uploadPreferences(photoSharing.getSettings());
        draft = { ...baseline };
        limits.clear();
        announce(feedback, tr("uploads_discarded"));
        sync();
        guest.focus();
      });
      const save = primaryButton("Save");
      save.type = "submit";
      footer.append(feedback, cancel, save);
      form.append(footer);

      const editor = { actor, mayEdit, form, provider, sync };
      const current = () => uploadsEditor === editor && settingsTabs?.get("uploads") === tab &&
        currentActor() === actor && (editable() && !!actor) === mayEdit;
      const tests = new Map(), limits = new Map();
      let baseline = uploadPreferences(photoSharing.getSettings()), draft = { ...baseline }, activeTest, saving = false;
      const changed = () => Object.fromEntries(Object.entries(draft).filter(([key, value]) => value !== baseline[key]));
      const preferred = id => limits.get(id) ?? photoSharing.getUploadConcurrencyPreference(id);
      function available(id) {
        const settings = photoSharing.getSettings();
        if (!photoSharing.isReady() || !configuredPlan(settings).providers.includes(id)) return false;
        if (id === "drive") return driveDestinationReady();
        if (id === "disk") return !!settings.directDisk && settingsTabs.get(id).providerStatus?.writable !== false;
        return true;
      }

      function sync() {
        const ready = photoSharing.isReady();
        if (ready && !saving) {
          const updated = uploadPreferences(photoSharing.getSettings());
          // Keep only deliberate edits if another organizer changes the event while this form is open.
          draft = { ...updated, ...changed() };
          baseline = updated;
        }
        guest.value = String(draft.guestConcurrency);
        size.value = String(draft.maxBytes);
        convert.checked = draft.convertHeic;
        resize.checked = draft.resizeOversized;
        const id = provider.value, test = tests.get(id);
        const providerReady = available(id);
        const auto = photoSharing.getAutomaticUploadConcurrency(id);
        limit.firstElementChild.textContent = tr("uploads_auto", { count: formatNumber.format(auto) });
        limit.value = String(preferred(id));
        for (const control of [guest, size, convert, resize]) control.disabled = !mayEdit || !ready || saving;
        settingsUnavailable.hidden = ready;
        provider.disabled = !!activeTest || saving;
        limit.disabled = run.disabled = !mayEdit || !!activeTest || !providerReady || saving;
        apply.hidden = !test?.recommendation;
        apply.disabled = run.disabled || preferred(id) === test?.recommendation;
        bandwidth.setAttribute("aria-busy", String(activeTest === id));
        unavailable.hidden = providerReady;
        results.hidden = !test?.message;
        announce(testStatus, test?.message || "", test?.failed);
        measurements.hidden = !test?.results?.length;
        if (test?.results?.length) {
          measurementsLabel.textContent = tr("uploads_measurements", { count: test.results.length });
          showResults(test.results, test.recommendation);
        }
        save.disabled = cancel.disabled = !mayEdit || !ready || saving ||
          (!Object.keys(changed()).length && !limits.size);
      }

      function changeLimit(value) {
        if (value === photoSharing.getUploadConcurrencyPreference(provider.value)) limits.delete(provider.value);
        else limits.set(provider.value, value);
        announce(feedback, "");
        sync();
      }

      provider.addEventListener("change", () => {
        measurements.open = false;
        renderUploads();
      });
      limit.addEventListener("change", () => {
        if (current() && !limit.disabled) changeLimit(limit.value === "auto" ? "auto" : Number(limit.value));
      });
      for (const control of [guest, size, convert, resize]) control.addEventListener("change", () => {
        draft = { guestConcurrency: Number(guest.value), maxBytes: Number(size.value),
          convertHeic: convert.checked, resizeOversized: resize.checked };
        announce(feedback, "");
        sync();
      });

      function showResults(results, recommendation) {
        rows.replaceChildren();
        for (const { concurrency, bytes, durationMs } of results) {
          const row = R.dom("tr");
          const rate = durationMs > 0 ? bytes * 8 / (durationMs * 1000) : 0;
          row.classList.toggle("recommended", concurrency === recommendation);
          row.append(R.dom("td", {}, formatNumber.format(concurrency)),
            R.dom("td", {}, formatSeconds.format(durationMs / 1000)),
            R.dom("td", {}, tr("bandwidth_rate", { rate: formatNumber.format(rate) })));
          rows.append(row);
        }
      }

      async function runTest() {
        if (!current() || run.disabled) return;
        const id = provider.value;
        const folder = driveFolderId();
        const shouldContinue = () => current() && activeSettingsTab === "uploads" && available(id) &&
          (id !== "drive" || folder === driveFolderId());
        const preserveFocus = document.activeElement === run;
        activeTest = id;
        measurements.open = false;
        const test = { message: tr("bandwidth_progress", { count: 1 }), recommendation: null, results: [] };
        tests.set(id, test);
        sync();
        let result;
        try {
          result = await photoSharing.testBandwidth(id, {
            shouldContinue,
            onProgress({ concurrency }) {
              if (shouldContinue()) announce(testStatus, tr("bandwidth_progress", { count: concurrency }));
            },
          });
        } catch (_) {
          // Keep the selected browser limit if a temporary network failure interrupts samples.
        } finally {
          activeTest = null;
        }
        if (!current()) return;
        if (result?.ok && result.provider === id && shouldContinue() &&
            Number.isInteger(result.recommendation) && result.recommendation >= 1 && result.recommendation <= 9) {
          test.recommendation = result.recommendation;
          test.message = tr("bandwidth_recommendation", { provider: providerName(id), count: test.recommendation });
        } else {
          const message = result?.reason === "bandwidth_cleanup_failed" ? "bandwidth_cleanup_failed" :
            result?.results?.length ? "bandwidth_partial" : "bandwidth_failed";
          test.message = tr(message);
          test.failed = true;
        }
        test.results = result?.results || [];
        sync();
        if (preserveFocus && !run.disabled && document.activeElement === document.body) run.focus({ preventScroll: true });
      }

      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!current() || !mayEdit || save.disabled) return;
        const patch = changed();
        const focusAfterSave = document.activeElement === save;
        saving = true;
        announce(feedback, "");
        sync();
        try {
          if (Object.keys(patch).length) {
            const result = await photoSharing.saveRealSettings({ uploadPreferences: patch }, { shouldContinue: current });
            if (!current()) return;
            const confirmed = result?.settings?.uploadPreferences || uploadPreferences(photoSharing.getSettings());
            if (Object.entries(patch).some(([key, value]) => confirmed[key] !== value)) {
              announce(feedback, T("Photo sharing is unavailable."), true);
              return;
            }
            baseline = confirmed;
            draft = { ...baseline };
          }
          for (const [id, value] of limits) photoSharing.setUploadConcurrency(value, id);
          limits.clear();
          announce(feedback, T("Saved"));
        } catch (_) {
          if (current()) announce(feedback, T("Photo sharing is unavailable."), true);
        } finally {
          if (current()) {
            saving = false;
            sync();
            if (focusAfterSave && document.activeElement === document.body)
              (save.disabled ? guest : save).focus({ preventScroll: true });
          }
        }
      });
      return editor;
    }

    function buildGuestOptions(actor, mayEdit) {
      const form = R.dom("form", { class: "panel settings-card stacked-form photo-guest-access-form" });
      const uploads = choiceFieldset(T("Allow guest uploads"), "photo-guest-stage-choices");
      const uploadBefore = addChoice(uploads, "photo-guest-upload", "before", T("Before RSVP is submitted"), "checkbox").input;
      const uploadAfter = addChoice(uploads, "photo-guest-upload", "after", T("After RSVP is submitted"), "checkbox").input;
      const uploadHelp = R.dom("p", { class: "micro muted", id: "photo-guest-upload-help" },
        T("Guests can send photos for review from their invitation."));
      uploads.fieldset.setAttribute("aria-describedby", uploadHelp.id);
      uploads.fieldset.append(uploadHelp);
      const limit = R.dom("input", { type: "number", min: 1, max: 100 });
      limit.required = true;
      const limitLabel = field(T("Maximum photos per household"), limit);
      const uploadRow = R.dom("div", { class: "photo-guest-upload-row" });
      uploadRow.append(uploads.fieldset, limitLabel);

      const album = choiceFieldset(T("Show approved photos in the guest album"), "photo-guest-stage-choices");
      const albumBefore = addChoice(album, "photo-guest-album", "before", T("Before RSVP is submitted"), "checkbox").input;
      const albumAfter = addChoice(album, "photo-guest-album", "after", T("After RSVP is submitted"), "checkbox").input;
      const albumHelp = R.dom("p", { class: "micro muted", id: "photo-guest-album-help" },
        T("Based on each household’s RSVP submission."));
      album.fieldset.setAttribute("aria-describedby", albumHelp.id);
      album.fieldset.append(albumHelp);

      const preview = R.dom("details", { class: "photo-guest-access-preview" });
      const previewStages = R.dom("div", { class: "photo-guest-preview-stages" });
      previewStages.setAttribute("aria-live", "polite");
      const outcomes = ["Before submission", "After submission"].map(title => {
        const stage = R.dom("section");
        const description = R.dom("dl");
        const uploadOutcome = providerMetric(T("Photo uploads"), "");
        const albumOutcome = providerMetric(T("Approved album"), "");
        description.append(uploadOutcome, albumOutcome);
        stage.append(R.dom("h3", {}, T(title)), description);
        previewStages.append(stage);
        return { upload: uploadOutcome.lastElementChild, album: albumOutcome.lastElementChild };
      });
      preview.append(R.dom("summary", {}, T("Preview guest access")), previewStages);
      form.append(heading(T("Guest access"), "h2"), uploadRow, album.fieldset, preview);
      const preferences = choiceFieldset(T("Albums and guest contributions"), "photo-guest-stage-choices");
      const preferenceInputs = Object.fromEntries(albumOptions.map(([key, label, help]) => [
        key, addChoice(preferences, "photo-album-options", key, T(label), "checkbox", help ? T(help) : undefined).input,
      ]));
      form.append(preferences.fieldset);

      const inputs = [uploadBefore, uploadAfter, limit, albumBefore, albumAfter, ...Object.values(preferenceInputs)];
      const read = baseline => ({
        uploadsBeforeRsvp: uploadBefore.checked,
        uploadsAfterRsvp: uploadAfter.checked,
        maxPerHousehold: limit.valueAsNumber,
        guestAlbumBeforeRsvp: albumBefore.checked,
        guestAlbumAfterRsvp: albumAfter.checked,
        ...(Object.hasOwn(baseline, "albumsEnabled") &&
          Object.fromEntries(albumOptions.map(([key]) => [key, preferenceInputs[key].checked]))),
      });

      function display(values) {
        uploadBefore.checked = values.uploadsBeforeRsvp;
        uploadAfter.checked = values.uploadsAfterRsvp;
        if (!Object.is(limit.valueAsNumber, values.maxPerHousehold))
          limit.value = Number.isFinite(values.maxPerHousehold) ? String(values.maxPerHousehold) : "";
        albumBefore.checked = values.guestAlbumBeforeRsvp;
        albumAfter.checked = values.guestAlbumAfterRsvp;
        for (const [key] of albumOptions) preferenceInputs[key].checked = values[key];
      }

      function updateFields(disabled, baseline) {
        for (const input of inputs) input.disabled = disabled;
        preferences.fieldset.disabled = disabled || !Object.hasOwn(baseline, "albumsEnabled");
        preferenceInputs.requireCommentApproval.disabled = disabled || !preferenceInputs.allowComments.checked;
        for (const [index, outcome] of outcomes.entries()) {
          const open = index === 0 ? uploadBefore.checked : uploadAfter.checked;
          const visible = index === 0 ? albumBefore.checked : albumAfter.checked;
          for (const [node, enabled, label] of [
            [outcome.upload, open, open ? "Open" : "Closed"],
            [outcome.album, visible, visible ? "Visible" : "Hidden"],
          ]) {
            const value = T(label);
            if (node.textContent !== value) node.textContent = value;
            node.dataset.enabled = String(enabled);
          }
        }
      }

      function payloadFor(patch, baseline) {
        const payload = { ...patch };
        if (albumOptions.some(([key]) => Object.hasOwn(patch, key))) {
          const values = read(baseline);
          payload.albumPreferences = Object.fromEntries(albumOptions.map(([key]) => [key, values[key]]));
          // The Edge and SQL validators still require the stored legacy flag on every album preferences save.
          payload.albumPreferences.allowSuggestions = baseline.allowSuggestions;
          for (const [key] of albumOptions) delete payload[key];
        }
        return payload;
      }
      return bindGuestSettings({ form, actor, mayEdit, first: uploadBefore, owner: () => guestEditor,
        valuesOf: guestAccessValues, read, display, updateFields, payloadFor });
    }

    function buildGalleryOptions(actor, mayEdit) {
      const { galleryOptions, gallerySections } = window.RSVP_PHOTO_ALBUM;
      const form = R.dom("form", { class: "panel settings-card stacked-form photo-gallery-settings" });
      const fields = R.dom("div", { class: "photo-gallery-fields" });
      const controls = {};
      function choices(key, label) {
        const group = choiceFieldset(T(label), "photo-gallery-choices");
        controls[key] = Object.entries(galleryOptions[key]).map(([value, text]) =>
          addChoice(group, "photo-gallery-" + key, value, T(text)).input);
        return group.fieldset;
      }
      function dropdown(key, label) {
        const select = R.dom("select", { name: "photo-gallery-" + key });
        for (const [value, text] of Object.entries(galleryOptions[key])) select.append(R.dom("option", { value }, T(text)));
        controls[key] = [select];
        return field(T(label), select);
      }
      fields.append(choices("open", "Opening view"), dropdown("order", "Album order"),
        dropdown("group", "Group all photos by"), choices("size", "Thumbnail size"),
        dropdown("sort", "Sort photos by"), choices("dir", "Sort direction"));
      const [label, allow] = checkbox(T("Allow guests to change their view"), false);
      const preview = R.dom("section", { class: "photo-gallery-preview" });
      const summary = R.dom("span", { class: "muted micro" });
      const strip = R.dom("div", { class: "photo-gallery-strip" });
      preview.append(R.dom("h3", {}, T("All photos")), summary, strip);
      form.append(heading(T("Guest gallery"), "h2"), fields, label, preview);

      function display(values) {
        for (const [key, inputs] of Object.entries(controls)) {
          for (const input of inputs) {
            if (input.type === "radio") input.checked = input.value === values[key];
            else input.value = values[key];
          }
        }
        allow.checked = values.allow;
      }
      function read() {
        const values = { allow: allow.checked };
        for (const [key, inputs] of Object.entries(controls))
          values[key] = inputs.find(input => input.type !== "radio" || input.checked).value;
        return values;
      }
      let previewKey;
      function updateFields(disabled) {
        for (const inputs of Object.values(controls)) for (const input of inputs) input.disabled = disabled;
        allow.disabled = disabled;
        const rule = read();
        const settings = photoSharing.getSettings();
        const albums = settings.albumPreferences?.albumsEnabled ? settings.albums : [];
        const approved = photoSharing.getUploads().filter(photo => photo.status === "approved" && !photo.deletePending &&
          (photo.thumbnailSrc || photo.src));
        const columns = { small: 7, medium: 5, large: 3 }[rule.size];
        strip.style.setProperty("--gallery-preview-columns", columns);
        const ordered = gallerySections(approved, albums, rule, document.documentElement.lang || "en")
          .flatMap(section => section.photos).slice(0, columns);
        summary.textContent = ordered.length ? T(galleryOptions.sort[rule.sort]) + " · " + T(galleryOptions.dir[rule.dir]) :
          T("No approved photos");
        // Avoid reloading thumbnails when other settings or background jobs change.
        const key = JSON.stringify(ordered.map(photo => [photo.id, photo.thumbnailSrc || photo.src]));
        if (key === previewKey) return;
        previewKey = key;
        strip.replaceChildren(...ordered.map(photo => {
          const image = R.dom("img");
          image.alt = "";
          image.loading = "lazy";
          image.src = photo.thumbnailSrc || photo.src;
          return image;
        }));
      }
      return bindGuestSettings({ form, actor, mayEdit, first: controls.open[0], owner: () => galleryEditor,
        valuesOf: settings => settings.galleryPreferences, read, display, updateFields,
        payloadFor: (patch, baseline) => ({ galleryPreferences: { ...baseline, ...patch } }) });
    }

    // Access and gallery settings have independent drafts and Save/Cancel controls.
    function bindGuestSettings({ form, actor, mayEdit, first, owner, valuesOf, read, display, updateFields, payloadFor }) {
      const feedback = R.dom("p", { class: "micro form-feedback" });
      feedback.setAttribute("role", "status");
      const cancel = button("Cancel", () => {
        if (!current() || saving) return;
        display(baseline);
        report(available ? "" : T("Photo sharing is unavailable."), !available);
        updateControls();
        first.focus({ preventScroll: true });
      });
      const save = button("Save", null, "submit");
      save.classList.remove("secondary");
      if (mayEdit) {
        const actions = R.dom("div", { class: "form-actions interface-preference-actions" });
        actions.append(feedback, cancel, save);
        form.append(actions);
      } else form.append(feedback);

      let baseline = valuesOf(photoSharing.getSettings()), available = true, saving = false;
      const editor = { actor, mayEdit, form, sync };
      const current = () => owner() === editor && currentActor() === actor && editable();
      const changes = () => Object.fromEntries(Object.entries(read(baseline)).filter(([key, value]) => value !== baseline[key]));

      function report(message = "", failed = false) {
        announce(feedback, message, failed);
        feedback.dataset.state = failed ? "error" : "";
      }

      function updateControls() {
        const disabled = saving || !available || !mayEdit;
        const dirty = mayEdit && Object.keys(changes()).length > 0;
        updateFields(disabled, baseline);
        cancel.disabled = saving || !dirty;
        save.disabled = disabled || !form.checkValidity() || !dirty;
        form.dataset.dirty = String(dirty);
        form.setAttribute("aria-busy", String(saving));
        if (!dirty) window.RSVP_I18N?.markClean?.(form);
      }

      function sync(settings, ready) {
        if (ready !== available && !saving)
          report(ready ? "" : T("Photo sharing is unavailable."), !ready);
        available = ready;
        if (ready && !saving) {
          const draft = mayEdit ? changes() : {};
          baseline = valuesOf(settings);
          display({ ...baseline, ...draft });
        }
        updateControls();
      }

      form.addEventListener("input", () => {
        report();
        queueMicrotask(updateControls);
      });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!current() || save.disabled || !form.reportValidity()) return;
        const patch = changes();
        const focused = form.contains(document.activeElement) ? document.activeElement : null;
        saving = true;
        report(T("Saving…"));
        updateControls();
        try {
          const payload = payloadFor(patch, baseline);
          const result = await photoSharing.saveRealSettings(payload, { shouldContinue: current });
          if (!current()) return;
          const confirmed = photoSharing.isReady() ? valuesOf(photoSharing.getSettings()) : null;
          if (result.ok || (confirmed && Object.entries(patch).every(([key, value]) => confirmed[key] === value))) {
            baseline = confirmed || (result.settings ? valuesOf(result.settings) : { ...baseline, ...patch });
            display(baseline);
            report(T("Saved"));
          } else report(T("Photo sharing is unavailable."), true);
        } catch (_) {
          if (current()) report(T("Photo sharing is unavailable."), true);
        } finally {
          if (current()) {
            saving = false;
            sync(photoSharing.getSettings(), photoSharing.isReady() && available);
            if (available && focused && (document.activeElement === document.body || focused === document.activeElement))
              (focused.disabled ? first : focused).focus({ preventScroll: true });
          }
        }
      });
      display(baseline);
      return editor;
    }

    function safeGoogleUrl(value) {
      try {
        const url = new URL(value);
        if (["https://www.google.com", "https://accounts.google.com"].includes(url.origin) &&
            !url.password && !url.username && !url.hash && url.href === value) return value;
      } catch (_) {}
      return "";
    }

    function externalLink(label, url) {
      const link = R.dom("a", { class: "btn secondary" }, label);
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      return link;
    }

    function stopPolling() {
      clearTimeout(pollTimer);
      pollTimer = null;
      driveGeneration++;
    }

    function driveFolderId() {
      const folder = photoSharing.getSettings().driveFolder;
      return typeof folder === "string" ? folder : folder?.id;
    }

    function driveConnection() {
      if (!photoSharing.isReady()) return "unavailable";
      const { hasDrive } = photoSharing.getSettings();
      if (!hasDrive) return "disconnected";
      return settingsTabs?.get("drive")?.providerStatus?.status || (driveFolderId() ? "connected" : "choose-folder");
    }

    function driveDestinationReady() {
      return !!driveFolderId() && driveConnection() === "connected";
    }

    function invalidateDriveStatus(clearQuota = true) {
      const drive = settingsTabs?.get("drive");
      if (!drive) return;
      drive.providerStatus = drive.pending = null;
      if (clearQuota) drive.quota = null;
    }

    function renderProvider(id) {
      if (id === "drive") {
        if (!driveCard?.querySelector("form")) renderDrive();
        renderDriveQuota();
        renderDriveScan();
      } else if (id === "disk") renderDisk();
      else if (id === "supabase") renderSupabase();
      if (activeSettingsTab === "uploads") uploadsEditor?.sync();
    }

    async function loadProviderStatus(id, check = false) {
      const tab = settingsTabs?.get(id);
      const actor = currentActor();
      if (!tab?.providerCards || tab.pending || !actor || !can("settings") || !photoSharing.isReady()) return;
      const request = { check };
      tab.pending = request;
      const current = () => settingsTabs?.get(id) === tab && tab.pending === request &&
        currentActor() === actor && can("settings") && photoSharing.isReady();
      if (check || id === "supabase") renderProvider(id);
      else if (id === "drive") renderDriveQuota();
      let result;
      try {
        result = await photoSharing.getProviderStatus(id, { check, shouldContinue: current });
      } catch (_) {
        result = null;
      }
      if (tab.pending !== request) return;
      const accept = current();
      tab.pending = null;
      if (!accept) return;
      if (id === "drive") tab.quota = result?.ok ? result.quota : null;
      if (result?.ok) tab.providerStatus = result;
      else if (id === "disk" && tab.providerStatus?.configured && (!result || result.reason === "network"))
        tab.providerStatus = { ...tab.providerStatus, writable: false, availableBytes: null };
      else tab.providerStatus = { ok: false, status: "unavailable" };
      tab.checkFailed = check ? !result?.ok || !result.writable : undefined;
      renderProvider(id);
      if (id === "drive") renderStoragePlan();
      if (check && activeSettingsTab === id && document.activeElement === document.body)
        tab.panel.querySelector("[data-photo-disk-check]")?.focus({ preventScroll: true });
    }

    function renderDrive() {
      if (!driveCard) return;
      const settings = photoSharing.getSettings();
      const ready = photoSharing.isReady();
      const currentFolder = settings.driveFolder;
      const folderId = driveFolderId();
      const connection = driveConnection();
      const badges = {
        connected: tr("drive_connected"), disconnected: tr("not_connected"), reconnect: tr("provider_drive_reconnect_needed"),
        "choose-folder": tr("provider_drive_choose_folder"), "folder-unavailable": tr("provider_drive_folder_unavailable"),
        unavailable: T("Unavailable"),
      };
      const details = providerDetails();
      const liveFolder = settingsTabs.get("drive").providerStatus?.folder;
      const folderName = (liveFolder?.id === folderId ? liveFolder?.name : null) ||
        (typeof currentFolder === "object" ? currentFolder?.name : folderId) || folderId;
      details.append(providerMetric(tr("destination"), folderName || tr("no_folder")), usedFor("drive"));
      driveStatus = R.dom("p", { class: "micro photo-provider-feedback" });
      driveStatus.setAttribute("role", "status");
      if (!ready) announce(driveStatus, T("Photo sharing is unavailable."), true);
      else if (connection === "reconnect") announce(driveStatus, tr("provider_drive_reconnect_help"));
      else if (connection === "folder-unavailable") announce(driveStatus, tr("provider_drive_folder_help"));
      else if (connection === "unavailable") announce(driveStatus, tr("drive_device_unreachable"), true);
      driveCard.replaceChildren(providerHeading(T("Connection"), badges[connection], connection === "connected"), details);
      const actions = R.dom("div", { class: "form-actions" });
      if (connection === "connected" && folderId)
        actions.append(externalLink(tr("provider_open_in_drive"), "https://drive.google.com/drive/folders/" + encodeURIComponent(folderId)));
      if (ready && editable()) {
        if (connection === "disconnected") actions.append(primaryButton("Connect Google Drive", () => startDrive()));
        else if (connection === "reconnect") actions.append(primaryButton(tr("provider_reconnect_drive"), () => startDrive(true)));
        else if (settings.hasDrive)
          actions.append(button(tr(folderId ? "provider_change_folder" : "pick_folder"), chooseFolder));
      }
      if (actions.childElementCount) driveCard.append(actions);
      driveCard.append(driveStatus);
      driveManagement.hidden = !ready || !editable() || !settings.hasDrive;
    }

    function renderDriveQuota() {
      if (!driveQuotaCard) return;
      const tab = settingsTabs.get("drive");
      const connection = driveConnection();
      const quota = photoSharing.isReady() && connection !== "reconnect" && connection !== "disconnected" ? tab.quota : null;
      const quotaBytes = value => typeof value === "string" && /^\d{1,19}$/.test(value) ? Number(value) : NaN;
      const used = quotaBytes(quota?.usedBytes), limit = quotaBytes(quota?.limitBytes);
      const available = quotaBytes(quota?.availableBytes), unlimited = quota?.limitBytes === null;
      const title = providerHeading(tr("provider_drive_quota_title"));
      title.firstElementChild.id = "photo-drive-quota-title";
      driveQuotaCard.replaceChildren(title);
      if (!Number.isFinite(used) || (!unlimited && (!Number.isFinite(limit) || !Number.isFinite(available)))) {
        const messages = {
          reconnect: "provider_drive_quota_reconnect", disconnected: "provider_drive_quota_connect",
        };
        const message = messages[connection] || (tab.pending ? "provider_loading_usage" : "provider_drive_quota_unavailable");
        const feedback = R.dom("p", { class: "micro photo-provider-feedback" }, tr(message));
        feedback.setAttribute("role", "status");
        driveQuotaCard.append(feedback);
        return;
      }
      const usedText = formatBytes(used, true);
      const details = providerDetails();
      details.append(providerMetric(tr("provider_drive_quota_used"), usedText),
        providerMetric(T("Available"), unlimited ? tr("provider_drive_quota_unlimited") : formatBytes(available, true)));
      driveQuotaCard.append(details);
      if (!unlimited) {
        const total = formatBytes(limit, true);
        title.append(R.dom("span", { class: "micro muted" }, tr("provider_drive_quota_total", { size: total })));
        if (limit > 0) {
          const progress = R.dom("progress", { class: "photo-drive-quota-progress", max: "100" });
          progress.value = Math.min(used * 100 / limit, 100);
          progress.setAttribute("aria-label", tr("provider_drive_quota_progress"));
          progress.setAttribute("aria-valuetext", tr("provider_drive_quota_progress_value", { used: usedText, total }));
          driveQuotaCard.append(progress);
        }
      }
      driveQuotaCard.append(R.dom("p", { class: "micro muted photo-drive-quota-caption" }, tr("provider_drive_quota_shared")));
    }

    function mountDriveManagement() {
      const management = R.dom("details", { class: "photo-provider-manage" });
      const disconnect = button("Disconnect Google Drive", async event => {
        const actor = currentActor();
        if (!actor || !editable() || !await window.RSVP_INLINE.confirm(T("Disconnect Google Drive?"), {
          action: "Disconnect Google Drive", trigger: event.currentTarget, host: management,
        })) return;
        if (currentActor() !== actor || !management.isConnected || !editable()) return;
        const result = await photoSharing.disconnectGoogleDrive();
        if (currentActor() !== actor || !management.isConnected || !editable()) return;
        if (result.ok) {
          invalidateDriveStatus();
          syncDrive();
          management.open = false;
        }
        renderDrive();
        if (!result.ok) {
          const storagePlan = configuredPlan(photoSharing.getSettings());
          const help = storagePlan.providers.includes("drive") ?
            "provider_drive_disconnect_plan" : "provider_drive_disconnect_photos";
          announce(driveStatus, result.reason === "drive_has_photos" ? tr(help) : T("Photo sharing is unavailable."), true);
        }
      });
      disconnect.classList.add("danger");
      const actions = R.dom("div", { class: "form-actions" });
      actions.append(disconnect);
      management.append(R.dom("summary", {}, tr("provider_manage_connection")), actions);
      return management;
    }

    function syncDrive(refreshed = false) {
      if (!driveCard) return;
      const actor = currentActor(), mayEdit = editable(), ready = photoSharing.isReady();
      const folder = ready ? driveFolderId() : driveContext?.folder;
      const connected = ready ? photoSharing.getSettings().hasDrive : driveContext?.connected;
      const changed = driveContext?.actor !== actor || driveContext?.mayEdit !== mayEdit;
      const accountChanged = changed || driveContext?.connected !== connected;
      const connectionChanged = accountChanged || driveContext?.folder !== folder;
      if (connectionChanged) {
        driveContext = { actor, mayEdit, folder, connected };
        driveScan = { checkedAt: null, entries: null, selected: new Set(), busy: false,
          review: false, message: "", failed: false };
        invalidateDriveStatus(accountChanged);
      }
      if (changed) {
        stopPolling();
        folderSelect = null;
      }
      if (changed || ((refreshed || connectionChanged) && !pollTimer && !folderSelect?.isConnected && !driveCard.querySelector("form")))
        renderDrive();
      if (connectionChanged || refreshed) {
        renderDriveQuota();
        renderDriveScan();
      }
      if (connectionChanged && activeSettingsTab === "drive") void loadProviderStatus("drive");
    }

    function renderDisk() {
      const tab = settingsTabs?.get("disk");
      if (!tab) return;
      const readiness = photoSharing.getSettings().directDisk;
      const live = photoSharing.isReady(), result = live && tab.providerStatus?.ok ? tab.providerStatus : null;
      const configured = result?.configured ?? !!readiness;
      const writable = result?.writable ?? (live && !!readiness);
      const display = !live ? T("Photo sharing is unavailable.") :
        writable ? tr("provider_disk_writable") : configured ? T("Unavailable") : tr("plan_disk_unavailable");
      const identity = R.dom("section");
      const identityDetails = providerDetails();
      const folder = R.dom("code", {}, result?.folder || result?.label || readiness?.label || "–");
      if (result?.host) identityDetails.append(providerMetric(tr("provider_disk_host"), result.host));
      identityDetails.append(providerMetric(tr("provider_disk_folder"), folder), usedFor("disk"));
      identity.append(providerHeading(T("Status"), display, writable), identityDetails);

      const health = R.dom("section");
      const title = providerHeading(tr("provider_disk_check_title"));
      const checking = !!tab.pending?.check;
      if (live && configured) {
        const check = primaryButton(tr(checking ? "provider_disk_checking" : "provider_disk_check"),
          () => void loadProviderStatus("disk", true));
        check.dataset.photoDiskCheck = "";
        check.disabled = !!tab.pending;
        title.append(check);
      }
      const details = providerDetails();
      details.append(providerMetric(tr("provider_available_disk"), formatBytes(result?.availableBytes)),
        providerMetric(tr("provider_last_checked"), formatCheckedAt(result?.checkedAt)));
      const feedback = R.dom("p", { class: "micro photo-provider-feedback" });
      feedback.setAttribute("role", "status");
      if (live) {
        if (checking) announce(feedback, tr("provider_disk_checking"));
        else if (tab.checkFailed || (result?.configured && !result.writable))
          announce(feedback, tr("provider_disk_check_failed"), true);
        else if (tab.checkFailed === false) announce(feedback, tr("provider_disk_check_done"));
      }
      health.append(title, R.dom("p", { class: "micro" }, tr("provider_disk_check_help")), details, feedback);
      tab.providerCards.replaceChildren(identity, health);
    }

    function renderSupabase() {
      const tab = settingsTabs?.get("supabase");
      if (!tab) return;
      const live = photoSharing.isReady(), result = live && tab.providerStatus?.ok ? tab.providerStatus : null;
      const identity = R.dom("section");
      const environment = result?.deployment === "cloud" ? T("Supabase Cloud") :
        result?.deployment === "self-hosted" ? (result.host || tr("provider_supabase_self_hosted")) : "";
      const identityDetails = providerDetails();
      identityDetails.append(providerMetric(tr("provider_photo_bucket"), R.dom("code", {}, result?.bucket || "rsvp-photos")),
        usedFor("supabase"));
      identity.append(providerHeading(T("Connection"), environment, true), identityDetails);

      const capacity = R.dom("section");
      const title = providerHeading(tr("provider_storage_usage"));
      if (result?.deployment === "cloud")
        title.append(externalLink(tr("provider_view_supabase_usage"), "https://supabase.com/dashboard/org/_/usage"));
      const usage = result?.usage;
      const count = Number.isSafeInteger(usage?.objects) && usage.objects >= 0 ?
        new Intl.NumberFormat(document.documentElement.lang || "en").format(usage.objects) : null;
      const used = Number.isFinite(usage?.bytes) && usage.bytes >= 0 && count !== null
        ? tr(usage.objects === 1 ? "provider_bucket_size_single" : "provider_bucket_size",
          { size: formatBytes(usage.bytes), count })
        : tab.pending ? tr("provider_loading_usage") : T("Unavailable");
      const details = providerDetails();
      details.append(providerMetric(tr("provider_photo_bucket_usage"), used));
      if (result?.deployment === "self-hosted") {
        const space = providerMetric(tr("provider_available_disk"), formatBytes(result.availableBytes));
        space.lastElementChild.append(R.dom("small", { class: "muted" }, tr("provider_disk_shared_space")));
        details.append(space);
      }
      capacity.append(title, details);
      tab.providerCards.replaceChildren(identity, capacity);
    }

    function selectSettingsTab(id, focus = false) {
      if (!settingsTabs) return;
      activeSettingsTab = id;
      for (const [name, { tab, panel }] of settingsTabs) {
        const active = name === id;
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
        panel.hidden = !active;
        if (active && focus) {
          tab.focus({ preventScroll: true });
          tab.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }
      if (id === "uploads") renderUploads();
      else if (settingsTabs.get(id)?.providerCards) {
        renderProvider(id);
        void loadProviderStatus(id);
      }
    }

    function mountSettings() {
      const workspace = R.dom("div", { class: "section-workspace" });
      const title = R.dom("h2", { id: "photo-storage-heading", class: "section-heading" }, T("Storage"));
      title.hidden = true;
      const nav = R.dom("nav", { class: "translation-tabs section-tabs" });
      nav.setAttribute("role", "tablist");
      nav.setAttribute("aria-labelledby", title.id);
      settingsTabs = new Map();
      for (const [id, label] of [
        ["plan", tr("plan_title")], ["uploads", tr("uploads_title")], ["drive", tr("drive")], ["disk", providerName("disk")],
        ["supabase", providerName("supabase")],
      ]) {
        const prefix = "photo-settings-" + id;
        const tab = R.dom("button", { type: "button", id: prefix + "-tab" }, label);
        const panel = R.dom("section", { id: prefix + "-panel", class: "panel section-pane settings-card" });
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", panel.id);
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-labelledby", tab.id);
        panel.tabIndex = 0;
        tab.addEventListener("click", () => selectSettingsTab(id));
        nav.append(tab);
        const providerCards = providerOrder.includes(id) ? R.dom("div", { class: "photo-provider-cards" }) : null;
        if (providerCards) panel.append(providerCards);
        settingsTabs.set(id, { tab, panel, providerCards, providerStatus: null, pending: null });
      }
      settingsCard = settingsTabs.get("plan").panel;
      driveCard = R.dom("section", { id: "photo-storage-drive" });
      driveQuotaCard = R.dom("section", { id: "photo-storage-drive-quota" });
      driveQuotaCard.setAttribute("aria-labelledby", "photo-drive-quota-title");
      driveScanCard = R.dom("section", { id: "photo-storage-drive-scan" });
      driveManagement = mountDriveManagement();
      settingsTabs.get("drive").providerCards.append(driveCard, driveQuotaCard, driveScanCard, driveManagement);
      selectSettingsTab("plan");
      workspace.append(title, nav, ...Array.from(settingsTabs.values(), ({ panel }) => panel));
      settingsHost.replaceChildren(workspace);
    }

    function canScanDrive(scan = driveScan) {
      return scan === driveScan && editable() && driveDestinationReady();
    }

    function renderDriveScan() {
      const scan = driveScan;
      if (!driveScanCard || !scan) return;
      const title = providerHeading(tr("provider_drive_scan_title"));
      const scanFolder = primaryButton(tr("provider_drive_scan_folder"), () => void scanDrive(scan));
      scanFolder.dataset.photoDriveScan = "";
      scanFolder.disabled = !canScanDrive(scan) || scan.busy;
      if (editable()) title.append(scanFolder);
      const checked = scan.checkedAt ? tr("provider_drive_last_scan", { at: formatCheckedAt(scan.checkedAt) }) :
        tr(driveFolderId() ? "provider_drive_no_scan" : "storage_drive_unavailable");
      const status = R.dom("p", { class: "micro photo-provider-feedback" });
      status.setAttribute("role", "status");
      announce(status, scan.message, scan.failed);
      driveScanCard.replaceChildren(title, R.dom("p", { class: "micro" }, checked), status);
      if (!scan.entries) return;

      const groups = new Map(scanKinds.map(kind => [kind, scan.entries.filter(entry => entry.status === kind)]));
      const counts = R.dom("dl", { class: "photo-provider-scan-counts" });
      for (const [kind, entries] of groups) counts.append(providerMetric(tr("provider_scan_" + kind), entries.length));
      driveScanCard.append(counts);
      if (!scan.entries.length) {
        driveScanCard.append(R.dom("p", { class: "micro" }, tr("drive_scan_empty")));
        return;
      }

      const recoverable = groups.get("recoverable");
      const review = button(tr(scan.review ? "provider_hide_scan_results" :
        recoverable.length ? "provider_drive_review" : "provider_scan_results"), () => {
        scan.review = !scan.review;
        renderDriveScan();
        driveScanCard.querySelector("[data-photo-drive-review]")?.focus({ preventScroll: true });
      });
      review.dataset.photoDriveReview = "";
      review.setAttribute("aria-expanded", String(scan.review));
      review.setAttribute("aria-controls", "photo-drive-scan-results");
      review.disabled = scan.busy;
      const actions = R.dom("div", { class: "form-actions" });
      actions.append(review);
      const report = R.dom("div", { class: "photo-sharing-drive-report", id: "photo-drive-scan-results" });
      report.hidden = !scan.review;
      driveScanCard.append(actions, report);
      if (!scan.review) return;

      const sync = primaryButton(tr("drive_sync_selected"), () => void recoverDrivePhotos(scan));
      const updateSelection = () => { sync.disabled = !canScanDrive(scan) || scan.busy || !scan.selected.size; };
      const shown = new Set();
      if (recoverable.length) {
        const list = R.dom("ul");
        for (const { id, fileId, name } of recoverable) {
          if (typeof id !== "string" || !id || typeof fileId !== "string" || !fileId || shown.has(id)) continue;
          shown.add(id);
          const [label, input] = checkbox(name || fileId, scan.selected.has(id));
          input.disabled = !canScanDrive(scan) || scan.busy;
          input.addEventListener("change", () => {
            if (input.checked) scan.selected.add(id);
            else scan.selected.delete(id);
            updateSelection();
          });
          const item = R.dom("li");
          item.append(label);
          list.append(item);
        }
        const syncActions = R.dom("div", { class: "form-actions" });
        if (editable()) syncActions.append(sync);
        report.append(R.dom("h4", {}, tr("provider_drive_recovery_title")), list, syncActions);
      }
      for (const [kind, entries] of groups) {
        if (kind === "recoverable" || !entries.length) continue;
        const group = R.dom("details");
        const list = R.dom("ul");
        for (const { name, fileId } of entries) list.append(R.dom("li", {}, name || fileId || "–"));
        group.append(R.dom("summary", {}, tr("drive_scan_" + kind, { count: entries.length })), list);
        report.append(group);
      }
      updateSelection();
    }

    function reportDriveScan(scan, message, failed = false) {
      if (scan !== driveScan) return;
      scan.message = message;
      scan.failed = failed;
      renderDriveScan();
    }

    async function scanDrive(scan, previousMessage = "", failed = false) {
      if (scan.busy || !canScanDrive(scan)) return;
      scan.busy = true;
      reportDriveScan(scan, tr("drive_scanning"));
      let result;
      try { result = await photoSharing.scanGoogleDrive(); } catch (_) { result = null; }
      scan.busy = false;
      if (!canScanDrive(scan)) return;
      if (result?.ok && Array.isArray(result.entries)) {
        scan.entries = result.entries.filter(entry => scanKinds.includes(entry?.status));
        scan.checkedAt = new Date().toISOString();
        const recoverable = new Set(scan.entries.filter(entry => entry.status === "recoverable").map(entry => entry.id));
        scan.selected = new Set([...scan.selected].filter(id => recoverable.has(id)));
        reportDriveScan(scan, previousMessage || tr("drive_scan_complete"), failed);
      } else {
        reportDriveScan(scan, [previousMessage, tr("drive_scan_failed")].filter(Boolean).join(" "), true);
      }
      if (activeSettingsTab === "drive" && document.activeElement === document.body)
        driveScanCard.querySelector("[data-photo-drive-scan]")?.focus({ preventScroll: true });
    }

    async function recoverDrivePhotos(scan) {
      if (scan.busy || !canScanDrive(scan)) return;
      const seen = new Set();
      const entries = scan.entries.filter(entry => {
        if (entry.status !== "recoverable" || !scan.selected.has(entry.id) || seen.has(entry.id)) return false;
        seen.add(entry.id);
        return true;
      }).map(({ id, fileId }) => ({ id, fileId }));
      if (!entries.length) return;
      scan.busy = true;
      reportDriveScan(scan, tr("drive_sync_progress", { current: 1, total: entries.length }));
      let receipts = [];
      try {
        receipts = await photoSharing.syncGoogleDrive(entries, {
          onProgress: (current, total) => reportDriveScan(scan, tr("drive_sync_progress", { current, total })),
          shouldContinue: () => canScanDrive(scan),
        });
      } catch (_) {
        // Leave unresolved entries selected for the next attempt.
      } finally {
        scan.busy = false;
      }
      if (!canScanDrive(scan)) return;
      const synced = new Set(receipts.filter(receipt => receipt.ok).map(receipt => receipt.id));
      scan.selected = new Set(entries.map(entry => entry.id).filter(id => !synced.has(id)));
      scan.entries = scan.entries.map(entry => synced.has(entry.id) ? { ...entry, status: "linked" } : entry);
      const messages = [];
      if (synced.size) messages.push(tr("drive_sync_done", { count: synced.size }));
      if (scan.selected.size) messages.push(tr("drive_sync_failed", { count: scan.selected.size }));
      await scanDrive(scan, messages.join(" "), !!scan.selected.size);
    }

    function startDrive(reconnect = false) {
      if (!editable() || driveCard.querySelector("form")) return;
      stopPolling();
      const generation = driveGeneration;
      const form = R.dom("form", { class: "stacked-form" });
      const clientId = R.dom("input", { type: "text" });
      const clientSecret = R.dom("input", { type: "password" });
      for (const input of [clientId, clientSecret]) {
        input.required = true;
        input.autocomplete = "off";
        input.spellcheck = false;
        input.setAttribute("autocapitalize", "off");
      }
      clientId.maxLength = 200;
      clientSecret.maxLength = 256;
      const start = button(reconnect ? tr("provider_reconnect_drive") : "Connect Google Drive", null, "submit");
      const cancel = () => button("Cancel", () => {
        stopPolling();
        form.remove();
        renderDrive();
        driveCard.querySelector("button")?.focus({ preventScroll: true });
      });
      const feedback = R.dom("p", { class: "micro" });
      feedback.setAttribute("role", "status");
      const clientsLink = externalLink(tr("drive_device_console"), "https://console.cloud.google.com/auth/clients");
      const credentialActions = R.dom("div", { class: "form-actions" });
      credentialActions.append(start, cancel());
      form.append(R.dom("p", { class: "micro" }, tr(reconnect ? "provider_drive_existing_client" : "drive_device_help")), clientsLink,
        field(tr("drive_device_client_id"), clientId), field(tr("drive_device_client_secret"), clientSecret),
        credentialActions, feedback);
      driveCard.append(form);
      clientId.focus();
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (start.disabled || !editable() || !form.reportValidity()) return;
        start.disabled = true;
        const pending = photoSharing.startGoogleDriveSetup(clientId.value.trim(), clientSecret.value.trim(), { reconnect });
        clientSecret.value = "";
        const result = await pending;
        if (generation !== driveGeneration || !editable() || !form.isConnected) return;
        const url = safeGoogleUrl(result.verificationUrl);
        if (!result.ok || !url || typeof result.userCode !== "string" || !/^[A-Z0-9 -]{1,32}$/i.test(result.userCode)) {
          start.disabled = false;
          announce(feedback, result.reason === "drive_reconnect_client_required" ?
            tr("provider_drive_existing_client") : T("Photo sharing is unavailable."), true);
          return;
        }
        const code = R.dom("code", { class: "photo-sharing-drive-code" }, result.userCode);
        code.dir = "ltr";
        const address = R.dom("p", { class: "micro" }, url);
        address.dir = "ltr";
        const link = externalLink(tr("drive_device_open_google"), url);
        const copyStatus = R.dom("p", { class: "micro" });
        copyStatus.setAttribute("role", "status");
        async function copy(value, source) {
          if (generation !== driveGeneration || !editable()) return;
          copyStatus.textContent = "";
          try {
            await navigator.clipboard.writeText(value);
            copyStatus.textContent = T("Copied");
          } catch (_) {
            if (!source.isConnected) return;
            const selection = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(source);
            selection?.removeAllRanges();
            selection?.addRange(range);
          }
        }
        const approvalActions = R.dom("div", { class: "form-actions" });
        approvalActions.append(link, button(tr("drive_device_copy_code"), () => copy(result.userCode, code)),
          button("Copy link", () => copy(url, address)), cancel());
        form.replaceChildren(R.dom("p", {}, tr("drive_device_approval_help")), code, address,
          approvalActions, copyStatus, feedback);
        link.focus({ preventScroll: true });
        announce(feedback, tr("drive_device_waiting"));
        function schedule(delayMs) {
          pollTimer = setTimeout(poll, Math.max(1000, Number(delayMs) || 5000));
        }
        async function poll() {
          if (generation !== driveGeneration || !editable() || !form.isConnected) return;
          const status = await photoSharing.pollGoogleDriveSetup();
          if (generation !== driveGeneration || !editable() || !form.isConnected) return;
          if (status.ok && status.status === "connected") {
            stopPolling();
            await photoSharing.refresh();
            if (!editable() || !form.isConnected) return;
            form.remove();
            invalidateDriveStatus();
            renderDrive();
            void loadProviderStatus("drive");
          } else if (status.ok && ["pending", "authorization_pending", "slow_down"].includes(status.status)) {
            schedule(status.pollAfter);
          } else {
            announce(feedback, status.reason === "drive_reconnect_folder_unavailable" ?
              tr("provider_drive_reconnect_folder_failed") : T("Photo sharing is unavailable."), true);
          }
        }
        schedule(result.pollAfter);
      });
    }

    async function chooseFolder() {
      if (!editable() || folderSelect?.isConnected) return;
      const panel = R.dom("form", { class: "stacked-form" });
      const options = R.dom("select", { required: true });
      folderSelect = panel;
      const name = R.dom("input", { type: "text", maxlength: 100 });
      const create = button("Create folder", async () => {
        if (!editable() || create.disabled || !name.value.trim()) return;
        create.disabled = true;
        const result = await photoSharing.createGoogleDriveFolder(name.value.trim());
        create.disabled = false;
        if (!panel.isConnected) return;
        if (!result.ok) return announce(driveStatus, T("Photo sharing is unavailable."), true);
        name.value = "";
        await loadFolders(result.folder?.id || result.id);
      });
      const choose = button("Save", null, "submit");
      panel.append(field(tr("destination"), options), field(T("Folder name"), name), create, choose,
        button("Cancel", () => panel.remove()));
      driveCard.append(panel);
      async function loadFolders(selected) {
        choose.disabled = true;
        const result = await photoSharing.listGoogleDriveFolders();
        if (!panel.isConnected) return;
        if (!result.ok || !Array.isArray(result.folders)) {
          announce(driveStatus, T("Photo sharing is unavailable."), true);
          return;
        }
        options.replaceChildren(...result.folders.filter(folder => typeof folder.id === "string" &&
          typeof folder.name === "string").map(folder => R.dom("option", { value: folder.id }, folder.name)));
        if (selected && Array.from(options.options).some(option => option.value === selected)) options.value = selected;
        choose.disabled = !options.options.length;
        options.focus();
      }
      panel.addEventListener("submit", async event => {
        event.preventDefault();
        if (!editable() || choose.disabled || !options.value) return;
        choose.disabled = true;
        const result = await photoSharing.selectGoogleDriveFolder(options.value);
        if (!panel.isConnected) return;
        if (result.ok) {
          panel.remove();
          syncDrive();
          renderDrive();
          void loadProviderStatus("drive");
        } else {
          choose.disabled = false;
          announce(driveStatus, T("Photo sharing is unavailable."), true);
        }
      });
      await loadFolders(photoSharing.getSettings().driveFolder?.id);
    }

    function canWork(view) {
      return reviewView === view && reviewEnabled() && editable() && Boolean(view.actor) && currentActor() === view.actor;
    }

    function releaseUpload(view, keepCompleted = false) {
      const batch = view.upload;
      view.upload = null;
      if (batch && keepCompleted) {
        const items = batch.items.filter(item => item.phase === "uploaded")
          .map(({ id, current, phase, preparation }) => ({ id, current, phase, preparation }));
        view.lastUpload = items.length ? { id: batch.id, items } : null;
      }
      for (const item of batch?.items || []) {
        if (keepCompleted && item.phase === "uploaded") view.completedUploads.push(item);
        else if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    }

    function pruneCompletedUploads(view, confirmed) {
      view.completedUploads = view.completedUploads.filter(item => {
        if (confirmed && !confirmed.has(item.serverId)) return true;
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        return false;
      });
    }

    function uploadItems(view) {
      if (!canWork(view)) return [];
      const confirmed = new Set(photoSharing.getUploads().map(photo => photo.id));
      return [...view.completedUploads, ...(view.upload?.items || [])]
        .filter(item => !confirmed.has(item.serverId))
        .map(item => item.phase === "failed" && view.upload?.active ? { ...item, recoveryDisabled: true } : item);
    }

    function publishReview(view) {
      const canEdit = canWork(view);
      view.input.accept = photoSharing.acceptTypes;
      view.add.disabled = view.input.disabled = !canEdit || !photoSharing.isDestinationReady() ||
        Boolean(view.upload) || view.storageWorking || view.repairing;
      let pending = 0, failed = 0;
      const jobs = [];
      if (canEdit) {
        ({ pending, failed } = view.moderation);
        for (const item of view.upload?.items || []) {
          if (item.phase === "failed") failed++;
          else if (item.phase !== "uploaded") pending++;
        }
        for (const [id, job] of view.thumbnails) {
          if (view.dimensionsOnly.has(id)) continue;
          if (job === "failed") failed++;
          else if (job !== "done") pending++;
        }
        for (const batch of [view.upload, view.lastUpload].filter(Boolean)) {
          const canRetry = view.upload === batch && !batch.active && !view.storageWorking && photoSharing.isDestinationReady();
          jobs.push({ id: batch.id, type: "upload", running: Boolean(batch.active), items: batch.items.map(({ id, current, phase, transfer, preparation, failure }) => ({
            id, label: tr("guest_session_photo", { number: current }), state: phase === "uploaded" ? "verified" : phase,
            transfer, detail: failure || (preparation ? tr("upload_preparation_" + preparation) : ""),
            ...(phase === "failed" && canRetry && { retry: () => recoverUpload(view, id) }),
          })) });
        }
        const storage = view.browser.getStorageActivity();
        pending += storage.pending;
        failed += storage.failed;
        jobs.push(...view.browser.getApprovalActivity(), ...storage.jobs);
      }
      onQueueChange({ pending, failed, jobs });
    }

    function scheduleReview(view, uploadsOnly = false) {
      if (reviewView !== view) return;
      if (view.scheduled) {
        if (!uploadsOnly) view.scheduled = "all";
        return;
      }
      view.scheduled = uploadsOnly ? "uploads" : "all";
      queueMicrotask(() => {
        const update = view.scheduled;
        view.scheduled = null;
        if (reviewView !== view) return;
        if (update === "uploads" && canWork(view)) {
          publishReview(view);
          view.browser.renderUploads();
        } else renderReview();
      });
    }

    function collectThumbnails(view) {
      if (!photoSharing.isReady()) return;
      const missing = new Set();
      const showResolution = !reviewHost.hidden && !reviewHost.classList.contains("hidden") &&
        view.browser.showsResolution();
      view.dimensionsOnly.clear();
      for (const photo of photoSharing.getUploads()) {
        if (!photo.src || photo.deletePending) continue;
        if (!photo.thumbnailSrc || photo.captureChecked === false) missing.add(photo.id);
        else if (showResolution && photo.width === null) {
          missing.add(photo.id);
          view.dimensionsOnly.add(photo.id);
        }
      }
      for (const id of view.thumbnails.keys()) {
        if (!missing.has(id)) view.thumbnails.delete(id);
      }
      if (view.storageWorking) return;
      for (const id of missing) {
        if (!view.thumbnails.has(id) && !view.browser.hasQueuedReview(id)) view.thumbnails.set(id, "queued");
      }
    }

    async function buildThumbnails(view, ids) {
      const run = {};
      view.thumbnailRun = run;
      const shouldContinue = () => canWork(view) && view.thumbnailRun === run;
      try {
        await photoSharing.buildThumbnails(ids, {
          shouldContinue,
          onProgress(current) {
            view.thumbnails.set(ids[current - 1], "building");
            renderReview();
          },
          onResult(result) {
            if (view.thumbnails.has(result.id)) view.thumbnails.set(result.id, result.ok ? "done" : "failed");
            renderReview();
          },
        });
      } catch (_) {
        // The remaining jobs are marked for retry below.
      } finally {
        if (view.thumbnailRun === run) {
          view.thumbnailRun = null;
          if (canWork(view)) {
            for (const id of ids) {
              const job = view.thumbnails.get(id);
              if (job === "building" || job === "queued") view.thumbnails.set(id, "failed");
            }
          }
          scheduleReview(view);
        }
      }
    }

    function retryThumbnail(view, id) {
      if (!canWork(view) || view.thumbnails.get(id) !== "failed" || view.storageWorking ||
          view.browser.hasQueuedReview(id)) return;
      view.thumbnails.set(id, "queued");
      renderReview();
    }

    function canRepair(view) {
      return canWork(view) && photoSharing.isReady() && !view.repairing && !view.upload?.active && !view.storageWorking;
    }

    async function repairReview(view) {
      if (!canRepair(view)) return;
      view.repairing = true;
      announce(view.repairNotice, tr("repair_running"));
      renderReview();
      let uploads = { ok: false };
      try {
        uploads = await photoSharing.recoverUploads({ shouldContinue: () => canWork(view) });
      } catch (_) {
        // A failed storage check still leaves thumbnail retries available.
      } finally {
        view.repairing = false;
      }
      if (!canWork(view)) return;
      let queued = 0;
      for (const [id, job] of view.thumbnails) {
        if (job !== "failed" || view.dimensionsOnly.has(id) || view.browser.hasQueuedReview(id)) continue;
        view.thumbnails.set(id, "queued");
        queued++;
      }
      const messages = [
        uploads.recovered && tr("repair_recovered", { count: uploads.recovered }),
        queued && tr("repair_thumbnails", { count: queued }),
        uploads.skipped && tr("repair_skipped", { count: uploads.skipped }),
        uploads.failed && tr("repair_failed", { count: uploads.failed }),
        !uploads.ok && tr("repair_unavailable"),
      ].filter(Boolean);
      announce(view.repairNotice, messages.join(" · ") || tr("repair_empty"), !uploads.ok || uploads.failed > 0);
      renderReview();
    }

    function selectReviewPhotos({ currentTarget: input }) {
      const view = reviewView;
      if (view?.input !== input || input.disabled || !canWork(view) ||
          !photoSharing.isDestinationReady() || !input.files.length) return;
      const remaining = photoSharing.maxFilesPerBatch;
      const { files, reason } = photoSharing.prepareUploadFiles(input.files, remaining);
      input.value = "";
      const warnings = {
        invalid: T("Choose JPEG, PNG, or WebP photos."),
        size: tr("upload_preparation_over_limit", { limit: photoSharing.getSettings().uploadPreferences.maxBytes / (1024 * 1024) }),
        limit: tr("guest_over_limit", { remaining }),
      };
      announce(view.status, warnings[reason] || "", Boolean(reason));
      if (!files.length) return;
      const id = R.randomId();
      view.upload = {
        id, files, active: false,
        items: files.map(({ file, name, needsPreparation }, index) => ({
          id: id + "-" + index, name, phase: "queued", current: index + 1, total: files.length,
          previewUrl: needsPreparation ? null : URL.createObjectURL?.(file),
        })),
      };
      void uploadReviewPhotos(view);
    }

    function recoverUpload(view, id, { dismiss = false } = {}) {
      const batch = view.upload;
      if (!canWork(view) || batch?.active !== false) return;
      const index = batch.items.findIndex(item => item.id === id && item.phase === "failed");
      if (index < 0) return;
      if (dismiss) {
        releaseUpload(view, true);
        renderReview();
      } else if (photoSharing.isDestinationReady() && !view.storageWorking) {
        Object.assign(batch.items[index], { phase: "queued", transfer: undefined, failure: undefined });
        void uploadReviewPhotos(view, index);
      }
    }

    async function uploadReviewPhotos(view, retryIndex) {
      const batch = view.upload;
      batch.active = true;
      view.browser.useListView();
      const shouldContinue = () => canWork(view) && view.upload === batch;
      renderReview();
      let result;
      try {
        result = await photoSharing.uploadOrganizerFiles({
          files: batch.files, uploadId: batch.id, retryIndex, shouldContinue,
          onProgress({ phase, index, percent, loadedBytes, totalBytes, reason }) {
            const item = batch.items[index];
            const measurement = Number.isFinite(percent) ? { percent, loadedBytes, totalBytes } : item.transfer;
            item.phase = phase;
            item.transfer = phase === "uploading" || (phase === "verifying" && measurement?.percent === 100)
              ? measurement : undefined;
            if (reason === "size")
              item.failure = tr("upload_preparation_over_limit", { limit: photoSharing.getSettings().uploadPreferences.maxBytes / (1024 * 1024) });
            else if (reason === "preparation") item.failure = tr("guest_session_prepare_failed");
            scheduleReview(view, true);
          },
          onFilePrepared({ index, file, converted, resized }) {
            const item = batch.items[index];
            if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
            item.previewUrl = URL.createObjectURL?.(file);
            item.preparation = converted ? (resized ? "both" : "converted") : resized ? "resized" : null;
            scheduleReview(view, true);
          },
          onFileComplete({ index, id }) {
            Object.assign(batch.items[index], { phase: "uploaded", serverId: id, transfer: undefined });
            scheduleReview(view, true);
          },
        });
      } catch (_) {
        // Keep unfinished rows visible so the organizer can retry them.
      } finally {
        if (reviewView === view && view.upload === batch) {
          batch.active = false;
          if (!canWork(view) || result?.ok) releaseUpload(view, canWork(view));
          else {
            for (const item of batch.items) {
              if (item.phase !== "uploaded") Object.assign(item, { phase: "failed", transfer: undefined });
            }
          }
          renderReview();
        }
      }
    }

    function buildReview() {
      const input = R.dom("input", { type: "file", class: "hidden" });
      input.multiple = true;
      input.addEventListener("change", selectReviewPhotos);
      const add = iconAction("upload", tr("upload_photos"), null, false, "photo-review-upload-button");
      add.dataset.iconOnly = "";
      add.addEventListener("click", () => input.click());
      const status = R.dom("p", { class: "micro photo-review-notice", role: "status" });
      const repairNotice = R.dom("p", { class: "micro photo-review-notice" });
      repairNotice.setAttribute("role", "status");
      const workspace = R.dom("div", { class: "section-workspace" });
      const photosHost = R.dom("section", { class: "panel section-pane photo-review-browser-card" });
      workspace.append(photosHost);
      reviewHost.replaceChildren(workspace, input);
      const view = {
        actor: currentActor(), input, add, status, repairNotice, repairing: false,
        upload: null, lastUpload: null, completedUploads: [],
        thumbnails: new Map(), thumbnailRun: null, scheduled: null, storageWorking: false,
        dimensionsOnly: new Set(),
        moderation: { pending: 0, failed: 0 },
      };
      view.browser = window.RSVP_ADMIN_PHOTO_REVIEW.create({
        R, T, editable, iconAction, actionGlyph, photoSharing, photosHost, getHouseholdName, getActor,
        formatBytes,
        onColumnsChange: () => scheduleReview(view),
        uploadButton: add, notice: status, activityHost, canStartReview: () => canWork(view),
        repairNotice, canStartRepair: () => canRepair(view), repairPhotos: () => repairReview(view),
        getUploadItems: () => uploadItems(view),
        retryUploadItem: id => recoverUpload(view, id),
        dismissUploadItem: id => recoverUpload(view, id, { dismiss: true }),
        getThumbnailJob: id => {
          const job = view.thumbnails.get(id);
          return canWork(view) && job !== "done" && !view.dimensionsOnly.has(id) ? job : null;
        },
        retryThumbnail: id => retryThumbnail(view, id),
        announceReviewQueue(queue) {
          if (reviewView !== view) return;
          view.moderation = queue;
          publishReview(view);
          scheduleReview(view);
        },
        announceStorageQueue(active) {
          if (reviewView !== view) return;
          if (active !== undefined) view.storageWorking = active;
          publishReview(view);
          if (active === false) scheduleReview(view);
        },
      });
      return view;
    }

    function renderReview() {
      const view = reviewView;
      if (!view) return;
      if (canWork(view)) {
        if (view.completedUploads.length && photoSharing.isReady())
          pruneCompletedUploads(view, new Set(photoSharing.getUploads().map(photo => photo.id)));
        collectThumbnails(view);
      } else {
        releaseUpload(view);
        pruneCompletedUploads(view);
        view.lastUpload = null;
        announce(view.repairNotice, "");
        view.browser.discardStorageActivity();
        view.thumbnailRun = null;
        view.thumbnails.clear();
        view.dimensionsOnly.clear();
      }
      publishReview(view);
      view.browser.render();
      if (!canWork(view) || view.thumbnailRun || view.storageWorking) return;
      const queued = [...view.thumbnails].filter(([, job]) => job === "queued").map(([id]) => id);
      const thumbnails = queued.filter(id => !view.dimensionsOnly.has(id));
      // Prioritize missing thumbnails. Refresh older dimensions in small batches so
      // new uploads and other changes can surface while the list is being filled.
      const next = thumbnails.length ? thumbnails : view.upload?.active ? [] : queued.slice(0, 8);
      if (next.length) void buildThumbnails(view, next);
    }

    function clearReview() {
      if (reviewView) {
        releaseUpload(reviewView);
        pruneCompletedUploads(reviewView);
        reviewView.browser.clear();
      }
      reviewHost.replaceChildren();
      reviewView = null;
      onQueueChange({ pending: 0, failed: 0 });
    }

    function clear() {
      stopPolling();
      clearReview();
      settingsHost.replaceChildren();
      guestOptionsHost?.replaceChildren();
      settingsTabs = settingsCard = activeSettingsTab = storageEditor = providerActor = guestEditor = null;
      unavailableGuestOptions = uploadsEditor = galleryEditor = null;
      guestOptionsMounted = false;
      driveCard = driveQuotaCard = driveScanCard = driveManagement = driveScan = driveContext = driveStatus = folderSelect = null;
    }

    function syncProviders(refreshed = false) {
      if (!settingsTabs) return;
      const actor = currentActor();
      if (providerActor !== actor) {
        providerActor = actor;
        for (const tab of settingsTabs.values()) {
          tab.providerStatus = tab.pending = null;
          delete tab.checkFailed;
        }
      }
      syncDrive(refreshed);
      if (activeSettingsTab === "uploads") renderUploads();
      else if (activeSettingsTab !== "drive") renderProvider(activeSettingsTab);
      const tab = settingsTabs.get(activeSettingsTab);
      if (tab?.providerCards && !tab.providerStatus && !tab.pending) void loadProviderStatus(activeSettingsTab);
    }

    function render({ settings = false, guestOptions = false, review = false } = {}) {
      if (!can("settings")) return clear();
      if (settings && !settingsTabs) mountSettings();
      if (guestOptions && guestOptionsHost) guestOptionsMounted = true;
      if (!reviewEnabled()) clearReview();
      else if (review && !reviewView) reviewView = buildReview();
      syncProviders();
      renderStoragePlan();
      renderGuestOptions();
      renderReview();
    }
    photoSharing.subscribe(() => {
      if (!can("settings")) return clear();
      syncProviders(true);
      renderStoragePlan();
      renderGuestOptions();
      if (!reviewEnabled()) return clearReview();
      if (!reviewView && editable() && photoSharing.isReady()) reviewView = buildReview();
      renderReview();
    });
    document.addEventListener("rsvp:admin-access-lost", clear);
    return {
      render,
      clearCompletedActivity() {
        const view = reviewView;
        if (!view || !canWork(view)) return;
        view.lastUpload = null;
        view.browser.clearCompletedActivity();
        publishReview(view);
      },
      openLocalSetup() { render({ settings: true }); selectSettingsTab("disk", true); photoSharing.refresh(); },
      openDrive() { render({ settings: true }); selectSettingsTab("drive", true); photoSharing.refresh(); },
    };
  }

  window.RSVP_ADMIN_PHOTO_SHARING = { create };
})();
