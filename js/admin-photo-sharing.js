(function () {
  "use strict";

  function create({ R, T, can, iconAction, photoSharing, settingsHost, guestOptionsHost, reviewHost, getHouseholdName, getActor,
    onQueueChange = () => {} }) {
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
    let settingsTabs, settingsCard, activeSettingsTab, storageEditor, providerActor;
    let guestOptionsMounted = false, guestEditor;
    let driveCard, driveQuotaCard, driveScanCard, driveManagement, driveScan, driveContext, driveStatus,
      folderSelect, pollTimer, driveGeneration = 0;
    let reviewView;

    function button(label, handler, type = "button") {
      const control = R.dom("button", { type, class: "btn secondary" }, T(label));
      if (handler) control.addEventListener("click", handler);
      return control;
    }

    function heading(title) {
      const node = R.dom("div", { class: "settings-card-heading" });
      node.append(R.dom("h2", {}, title));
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
      return value && Number.isFinite(time.getTime()) ? new Intl.DateTimeFormat(
        document.documentElement.lang || "en", { dateStyle: "medium", timeStyle: "short" },
      ).format(time) : "–";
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
      const panel = R.dom("section", { class: "panel settings-card" });
      const summary = R.dom("dl", { class: "record-read-grid compact-read-grid" });
      const storagePlan = configuredPlan(settings);
      for (const [key, value] of [
        [tr("plan_providers"), providerList(storagePlan.providers)],
        [tr("default_storage"), providerName(storagePlan.primary)],
        [tr("plan_approach"), tr(approachLabels[storagePlan.approach])],
        ...(storagePlan.targets.length ? [[tr("destination"), providerList(storagePlan.targets)]] : []),
      ]) summary.append(R.dom("dt", {}, key), R.dom("dd", {}, value));
      panel.append(heading(tr("plan_title")), summary);
      if (!ready) panel.append(R.dom("p", { class: "micro" }, T("Photo sharing is unavailable.")));
      settingsCard.replaceChildren(panel);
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
      const form = R.dom("form", { class: "panel settings-card stacked-form photo-plan-form" });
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
      for (const [id, label] of Object.entries(approachLabels))
        approachCards[id] = addChoice(approach, "photo-approach", id, tr(label), "radio", tr(label + "_help"));

      const planProblem = R.dom("p", { class: "micro photo-sharing-error" });
      planProblem.setAttribute("role", "status");
      planPanel.append(heading(tr("plan_title")), defaultStorage.fieldset, approach.fieldset,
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
      flowPanel.append(heading(tr("plan_route")), flow);

      const layout = R.dom("div", { class: "photo-plan-layout" });
      layout.append(planPanel, flowPanel);
      const feedback = R.dom("p", { class: "micro form-feedback" });
      feedback.setAttribute("role", "status");
      const actions = R.dom("div", { class: "form-actions interface-preference-actions" });
      const cancel = button("Cancel", () => {
        if (!current() || saving) return;
        plan = baseline;
        report(available ? "" : T("Photo sharing is unavailable."), !available);
        updateControls();
      });
      const save = button("Save", null, "submit");
      save.classList.remove("secondary");
      actions.append(cancel, save, feedback);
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
        const driveReady = latest.hasDrive === true && Boolean(latest.driveFolder);
        const diskProblem = plan.providers.includes("disk") && !diskReady;
        const driveProblem = plan.providers.includes("drive") && !driveReady;
        for (const id of providerOrder) {
          const provider = providerCards[id], defaultChoice = defaultCards[id];
          const selected = plan.providers.includes(id), secondary = eligible.includes(id);
          provider.input.checked = selected;
          provider.input.disabled = disabled || id === "disk" && !diskReady && !selected;
          if (id === "disk") provider.note.textContent = diskReady
            ? tr("plan_writable_at", { folder: latest.directDisk.label }) : tr("plan_disk_unavailable");
          if (id === "supabase") provider.note.textContent = tr("plan_private_bucket");
          if (id === "drive") provider.note.textContent = driveReady
            ? (latest.driveFolder.name || tr("drive_connected")) : tr("storage_drive_unavailable");
          defaultChoice.input.checked = plan.primary === id;
          defaultChoice.input.disabled = disabled || !selected;
          for (const choice of [copyCards[id], moveCards[id]]) {
            choice.card.hidden = !secondary;
            choice.input.disabled = disabled || !secondary;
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
          : diskProblem ? tr("plan_disk_unavailable") : driveProblem ? T("Choose a Drive folder first.") : "";
        planProblem.hidden = !problem;
        if (planProblem.textContent !== problem) planProblem.textContent = problem;

        renderFlow();
        cancel.disabled = saving;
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

    function guestAccessValues(settings) {
      const legacyUploads = settings.uploadsOpen === true;
      const legacyAlbum = settings.guestAlbumVisible === true;
      return {
        uploadsBeforeRsvp: settings.uploadsBeforeRsvp ?? legacyUploads,
        uploadsAfterRsvp: settings.uploadsAfterRsvp ?? legacyUploads,
        maxPerHousehold: settings.maxPerHousehold || 20,
        guestAlbumBeforeRsvp: settings.guestAlbumBeforeRsvp ?? legacyAlbum,
        guestAlbumAfterRsvp: settings.guestAlbumAfterRsvp ?? legacyAlbum,
      };
    }

    function renderGuestOptions() {
      if (!guestOptionsMounted) return;
      const actor = currentActor(), mayEdit = editable() && !!actor;
      const ready = photoSharing.isReady();
      if (guestEditor?.actor !== actor || guestEditor?.mayEdit !== mayEdit) guestEditor = null;
      if (!guestEditor && !ready) {
        const unavailable = R.dom("section", { class: "panel settings-card" });
        unavailable.append(heading(T("Guest access")), R.dom("p", { class: "muted" }, T("Photo sharing is unavailable.")));
        guestOptionsHost.replaceChildren(unavailable);
        return;
      }
      if (!guestEditor) guestEditor = buildGuestOptions(actor, mayEdit);
      guestEditor.sync(photoSharing.getSettings(), ready);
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
      form.append(heading(T("Guest access")), uploadRow, album.fieldset, preview);

      const feedback = R.dom("p", { class: "micro form-feedback" });
      feedback.setAttribute("role", "status");
      const cancel = button("Cancel", () => {
        if (!current() || saving) return;
        display(baseline);
        report(available ? "" : T("Photo sharing is unavailable."), !available);
        updateControls();
      });
      const save = button("Save", null, "submit");
      save.classList.remove("secondary");
      if (mayEdit) {
        const actions = R.dom("div", { class: "form-actions interface-preference-actions" });
        actions.append(cancel, save, feedback);
        form.append(actions);
      } else form.append(feedback);

      const inputs = [uploadBefore, uploadAfter, limit, albumBefore, albumAfter];
      let baseline = guestAccessValues(photoSharing.getSettings()), available = true, saving = false;
      const editor = { actor, mayEdit, sync };
      const current = () => guestEditor === editor && currentActor() === actor && editable();
      const read = () => ({
        uploadsBeforeRsvp: uploadBefore.checked,
        uploadsAfterRsvp: uploadAfter.checked,
        maxPerHousehold: limit.valueAsNumber,
        guestAlbumBeforeRsvp: albumBefore.checked,
        guestAlbumAfterRsvp: albumAfter.checked,
      });
      const changes = () => Object.fromEntries(Object.entries(read()).filter(([key, value]) => value !== baseline[key]));

      function report(message = "", failed = false) {
        announce(feedback, message, failed);
        feedback.dataset.state = failed ? "error" : "";
      }

      function display(values) {
        uploadBefore.checked = values.uploadsBeforeRsvp;
        uploadAfter.checked = values.uploadsAfterRsvp;
        if (!Object.is(limit.valueAsNumber, values.maxPerHousehold))
          limit.value = Number.isFinite(values.maxPerHousehold) ? String(values.maxPerHousehold) : "";
        albumBefore.checked = values.guestAlbumBeforeRsvp;
        albumAfter.checked = values.guestAlbumAfterRsvp;
      }

      function updateControls() {
        const disabled = saving || !available || !mayEdit;
        const dirty = mayEdit && Object.keys(changes()).length > 0;
        for (const input of inputs) input.disabled = disabled;
        cancel.disabled = saving || !dirty;
        save.disabled = disabled || !limit.validity.valid || !dirty;
        form.dataset.dirty = String(dirty);
        form.setAttribute("aria-busy", String(saving));
        if (!dirty) window.RSVP_I18N?.markClean?.(form);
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

      function sync(settings, ready) {
        if (ready !== available && !saving)
          report(ready ? "" : T("Photo sharing is unavailable."), !ready);
        available = ready;
        if (ready && !saving) {
          const draft = mayEdit ? changes() : {};
          baseline = guestAccessValues(settings);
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
          const result = await photoSharing.saveRealSettings(patch, { shouldContinue: current });
          if (!current()) return;
          const confirmed = photoSharing.isReady() ? guestAccessValues(photoSharing.getSettings()) : null;
          if (result.ok || (confirmed && Object.entries(patch).every(([key, value]) => confirmed[key] === value))) {
            baseline = confirmed || (result.settings ? guestAccessValues(result.settings) : { ...baseline, ...patch });
            display(baseline);
            report(T("Saved"));
          } else report(T("Photo sharing is unavailable."), true);
        } catch (_) {
          if (current()) report(T("Photo sharing is unavailable."), true);
        } finally {
          if (current()) {
            saving = false;
            sync(photoSharing.getSettings(), photoSharing.isReady());
            if (available && focused && (document.activeElement === document.body || focused === document.activeElement))
              (focused.disabled ? uploadBefore : focused).focus({ preventScroll: true });
          }
        }
      });
      display(baseline);
      guestOptionsHost.replaceChildren(form);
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
    }

    async function loadProviderStatus(id, check = false) {
      const tab = settingsTabs?.get(id);
      const actor = currentActor();
      if (!tab || id === "plan" || tab.pending || !actor || !can("settings") || !photoSharing.isReady()) return;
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
      const management = R.dom("details", { class: "panel settings-card photo-provider-manage" });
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
      const identity = R.dom("section", { class: "panel settings-card" });
      const identityDetails = providerDetails();
      const folder = R.dom("code", {}, result?.folder || result?.label || readiness?.label || "–");
      if (result?.host) identityDetails.append(providerMetric(tr("provider_disk_host"), result.host));
      identityDetails.append(providerMetric(tr("provider_disk_folder"), folder), usedFor("disk"));
      identity.append(providerHeading(providerName("disk"), display, writable), identityDetails);

      const health = R.dom("section", { class: "panel settings-card" });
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
      tab.panel.replaceChildren(identity, health);
    }

    function renderSupabase() {
      const tab = settingsTabs?.get("supabase");
      if (!tab) return;
      const live = photoSharing.isReady(), result = live && tab.providerStatus?.ok ? tab.providerStatus : null;
      const identity = R.dom("section", { class: "panel settings-card" });
      const environment = result?.deployment === "cloud" ? T("Supabase Cloud") :
        result?.deployment === "self-hosted" ? (result.host || tr("provider_supabase_self_hosted")) : "";
      const identityDetails = providerDetails();
      identityDetails.append(providerMetric(tr("provider_photo_bucket"), R.dom("code", {}, result?.bucket || "rsvp-photos")),
        usedFor("supabase"));
      identity.append(providerHeading(providerName("supabase"), environment, true), identityDetails);

      const capacity = R.dom("section", { class: "panel settings-card" });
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
      tab.panel.replaceChildren(identity, capacity);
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
        if (active && focus) tab.focus();
      }
      if (id !== "plan") {
        renderProvider(id);
        void loadProviderStatus(id);
      }
    }

    function mountSettings() {
      const nav = R.dom("nav", { class: "translation-tabs settings-interface-tabs" });
      nav.setAttribute("role", "tablist");
      nav.setAttribute("aria-label", T("Storage"));
      settingsTabs = new Map();
      for (const [id, label] of [
        ["plan", tr("plan_title")], ["drive", tr("drive")], ["disk", providerName("disk")],
        ["supabase", providerName("supabase")],
      ]) {
        const prefix = "photo-settings-" + id;
        const tab = R.dom("button", { type: "button", id: prefix + "-tab" }, label);
        const panel = R.dom("section", { id: prefix + "-panel", class: "settings-interface-panel" });
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", panel.id);
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-labelledby", tab.id);
        panel.tabIndex = 0;
        tab.addEventListener("click", () => selectSettingsTab(id));
        nav.append(tab);
        settingsTabs.set(id, { tab, panel, providerStatus: null, pending: null });
      }
      settingsCard = settingsTabs.get("plan").panel;
      driveCard = R.dom("section", { class: "panel settings-card", id: "photo-storage-drive" });
      driveQuotaCard = R.dom("section", { class: "panel settings-card", id: "photo-storage-drive-quota" });
      driveQuotaCard.setAttribute("aria-labelledby", "photo-drive-quota-title");
      driveScanCard = R.dom("section", { class: "panel settings-card", id: "photo-storage-drive-scan" });
      driveManagement = mountDriveManagement();
      settingsTabs.get("drive").panel.append(driveCard, driveQuotaCard, driveScanCard, driveManagement);
      selectSettingsTab("plan");
      settingsHost.replaceChildren(nav, ...Array.from(settingsTabs.values(), ({ panel }) => panel));
    }

    function canScanDrive(scan = driveScan) {
      return scan === driveScan && !!driveFolderId() && editable() && driveConnection() === "connected";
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
        report.append(R.dom("h3", {}, tr("provider_drive_recovery_title")), list, syncActions);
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
      return reviewView === view && editable() && Boolean(view.actor) && currentActor() === view.actor;
    }

    function releaseUpload(view, keepCompleted = false) {
      const batch = view.upload;
      view.upload = null;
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
      return [...view.completedUploads, ...(view.upload?.items || [])].filter(item => !confirmed.has(item.serverId));
    }

    function publishReview(view) {
      const canEdit = canWork(view);
      view.add.disabled = view.input.disabled = !canEdit || !photoSharing.isDestinationReady() ||
        Boolean(view.upload) || view.storageWorking;
      let pending = 0, failed = 0;
      if (canEdit) {
        ({ pending, failed } = view.moderation);
        for (const item of view.upload?.items || []) {
          if (item.phase === "failed" || item.phase === "paused") failed++;
          else if (item.phase !== "uploaded") pending++;
        }
        for (const job of view.thumbnails.values()) {
          if (job === "failed") failed++;
          else if (job !== "done") pending++;
        }
      }
      onQueueChange({ pending, failed });
    }

    function scheduleReview(view) {
      if (reviewView !== view || view.scheduled) return;
      view.scheduled = true;
      queueMicrotask(() => {
        view.scheduled = false;
        if (reviewView === view) renderReview();
      });
    }

    function collectThumbnails(view) {
      if (!photoSharing.isReady()) return;
      const missing = new Set(photoSharing.getUploads()
        .filter(photo => photo.src && !photo.deletePending && (!photo.thumbnailSrc || photo.captureChecked === false))
        .map(photo => photo.id));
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

    function selectReviewPhotos({ currentTarget: input }) {
      const view = reviewView;
      if (view?.input !== input || input.disabled || !canWork(view) ||
          !photoSharing.isDestinationReady() || !input.files.length) return;
      const remaining = photoSharing.maxFilesPerBatch;
      const { files, reason } = photoSharing.prepareUploadFiles(input.files, remaining);
      input.value = "";
      const warnings = {
        invalid: T("Choose JPEG, PNG, or WebP photos."),
        size: tr("guest_upload_too_large"),
        limit: tr("guest_over_limit", { remaining }),
      };
      announce(view.status, warnings[reason] || "", Boolean(reason));
      if (!files.length) return;
      const id = R.randomId();
      view.upload = {
        id, files, active: false,
        items: files.map(({ file, name }, index) => ({
          id: id + "-" + index, name, phase: "queued", current: index + 1, total: files.length,
          previewUrl: URL.createObjectURL?.(file),
        })),
      };
      void uploadReviewPhotos(view);
    }

    function recoverUpload(view, id, { dismiss = false } = {}) {
      const batch = view.upload;
      if (!canWork(view) || batch?.active !== false || !batch.items.some(item => item.id === id && item.phase === "failed")) return;
      if (dismiss) {
        releaseUpload(view, true);
        renderReview();
      } else if (photoSharing.isDestinationReady() && !view.storageWorking) {
        for (const item of batch.items) {
          if (item.phase !== "uploaded") item.phase = "queued";
        }
        void uploadReviewPhotos(view);
      }
    }

    async function uploadReviewPhotos(view) {
      const batch = view.upload;
      batch.active = true;
      const shouldContinue = () => canWork(view) && view.upload === batch;
      renderReview();
      let result;
      try {
        result = await photoSharing.uploadOrganizerFiles({
          files: batch.files, uploadId: batch.id, shouldContinue,
          onProgress({ phase, current }) {
            batch.items[current - 1].phase = phase;
            renderReview();
          },
          onFileComplete({ index, id }) {
            Object.assign(batch.items[index], { phase: "uploaded", serverId: id });
            renderReview();
          },
        });
      } catch (_) {
        // The batch remains available to resume from the failed photo.
      } finally {
        if (reviewView === view && view.upload === batch) {
          batch.active = false;
          if (!canWork(view) || result?.ok) releaseUpload(view, canWork(view));
          else {
            const unfinished = batch.items.filter(item => item.phase !== "uploaded");
            unfinished.forEach((item, index) => { item.phase = index === 0 ? "failed" : "paused"; });
          }
          renderReview();
        }
      }
    }

    function buildReview() {
      const input = R.dom("input", { type: "file", class: "hidden" });
      input.accept = photoSharing.acceptTypes;
      input.multiple = true;
      input.addEventListener("change", selectReviewPhotos);
      const add = iconAction("upload", tr("upload_photos"), null, false, "photo-review-upload-button");
      add.dataset.iconOnly = "";
      add.addEventListener("click", () => input.click());
      const status = R.dom("p", { class: "micro photo-review-notice", role: "status" });
      const photosHost = R.dom("section", { class: "panel settings-card photo-review-browser-card" });
      reviewHost.replaceChildren(photosHost, input);
      const view = {
        actor: currentActor(), input, add, status, upload: null, completedUploads: [],
        thumbnails: new Map(), thumbnailRun: null, scheduled: false, storageWorking: false,
        moderation: { pending: 0, failed: 0 },
      };
      view.browser = window.RSVP_ADMIN_PHOTO_REVIEW.create({
        R, T, editable, iconAction, photoSharing, photosHost, getHouseholdName, getActor,
        uploadButton: add, notice: status, canStartReview: () => canWork(view),
        getUploadItems: () => uploadItems(view),
        retryUploadItem: id => recoverUpload(view, id),
        dismissUploadItem: id => recoverUpload(view, id, { dismiss: true }),
        getThumbnailJob: id => {
          const job = view.thumbnails.get(id);
          return canWork(view) && job !== "done" ? job : null;
        },
        retryThumbnail: id => retryThumbnail(view, id),
        announceReviewQueue(queue) {
          if (reviewView !== view) return;
          view.moderation = queue;
          publishReview(view);
          scheduleReview(view);
        },
        announceActivity(message, failed = false, active = false) {
          if (reviewView !== view) return;
          view.storageWorking = active;
          announce(status, message, failed);
          publishReview(view);
          if (!active) scheduleReview(view);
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
        view.thumbnailRun = null;
        view.thumbnails.clear();
      }
      publishReview(view);
      view.browser.render();
      if (!canWork(view) || view.thumbnailRun || view.storageWorking) return;
      const queued = [...view.thumbnails].filter(([, job]) => job === "queued").map(([id]) => id);
      if (queued.length) void buildThumbnails(view, queued);
    }

    function clear() {
      stopPolling();
      if (reviewView) {
        releaseUpload(reviewView);
        pruneCompletedUploads(reviewView);
        reviewView.browser.clear();
      }
      settingsHost.replaceChildren();
      guestOptionsHost?.replaceChildren();
      reviewHost.replaceChildren();
      settingsTabs = settingsCard = activeSettingsTab = storageEditor = providerActor = guestEditor = null;
      guestOptionsMounted = false;
      driveCard = driveQuotaCard = driveScanCard = driveManagement = driveScan = driveContext = driveStatus = folderSelect = reviewView = null;
      onQueueChange({ pending: 0, failed: 0 });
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
      if (activeSettingsTab !== "drive") renderProvider(activeSettingsTab);
      const tab = settingsTabs.get(activeSettingsTab);
      if (tab && !tab.providerStatus && !tab.pending) void loadProviderStatus(activeSettingsTab);
    }

    function render({ settings = false, guestOptions = false, review = false } = {}) {
      if (!can("settings")) return clear();
      if (settings && !settingsTabs) mountSettings();
      if (guestOptions && guestOptionsHost) guestOptionsMounted = true;
      if (review && !reviewView) reviewView = buildReview();
      renderStoragePlan();
      renderGuestOptions();
      syncProviders();
      renderReview();
    }
    photoSharing.subscribe(() => {
      if (!can("settings")) return clear();
      renderStoragePlan();
      renderGuestOptions();
      syncProviders(true);
      if (!reviewView && editable() && photoSharing.isReady()) reviewView = buildReview();
      renderReview();
    });
    document.addEventListener("rsvp:admin-access-lost", clear);
    return {
      render,
      openLocalSetup() { render({ settings: true }); selectSettingsTab("disk", true); photoSharing.refresh(); },
      openDrive() { render({ settings: true }); selectSettingsTab("drive", true); photoSharing.refresh(); },
    };
  }

  window.RSVP_ADMIN_PHOTO_SHARING = { create };
})();
