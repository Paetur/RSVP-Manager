(function () {
  "use strict";

  function create({ R, T, can, iconAction, actionGlyph, photoSharing, settingsHost, reviewHost, guestPreviewHref, getEventName, getEventTimezone }) {
    const tr = (key, params) => T(`interface.messages.photo_sharing_${key}`, params);
    const text = (key, params) => T(`interface.messages.${key}`, params);
    const editable = () => can("settings", "edit");
    const realLocal = photoSharing.isRealLocal?.() === true;
    const album = window.RSVP_PHOTO_ALBUM;
    const albumLabels = () => ({ eventName: getEventName(), fallbackName: T("Guest photos") });
    const categoryView = window.RSVP_ADMIN_PHOTO_CATEGORIES?.create({
      R, T, editable, photoSharing, host: reviewHost, getEventName,
      onDeleted: () => { if (reviewStatus) announce(reviewStatus, T("Category deleted")); },
    });
    const uploadDialog = "photo-sharing-organizer-upload";
    const drivePicker = "photo-sharing-google-folder-picker";
    const driveSetupDialog = "photo-sharing-google-drive-setup";
    const movesDialog = "photo-sharing-reorder";
    const previewDialog = "photo-sharing-review-preview";
    const deleteDialog = "photo-sharing-delete";
    const bulkRequestLimit = 50;
    const selectedPhotoIds = new Set();
    const closedGroups = new Set();
    let reviewGrouping = "category", reviewFilter = "all", showHidden = false;
    let reviewGroupMenu, reviewFilterMenu, categoryAdder, reviewSearch, searchHost;
    let moving = false, dragging = null, categoryMoving = false, viewerModerating = false;
    let visibleReviewPhotos = [], reviewViewer;
    let selecting = false, bulkBusy = false, bulkGeneration = 0;
    let settingsLayout, storageCard, collectionCard, collectionEdit, settingsStatus;
    let reviewCard, reviewStatus;

    function button(label, click, primary = false, type = "button") {
      const node = R.dom("button", { class: primary ? "btn" : "btn secondary", type }, label);
      if (click) node.addEventListener("click", click);
      return node;
    }

    function heading(label) {
      const header = R.dom("div", { class: "settings-card-heading" });
      header.append(R.dom("h2", {}, label));
      return header;
    }

    function card(id) {
      const node = R.dom("section", { class: "panel settings-card" });
      node.dataset.settingsCard = id;
      return node;
    }

    function summary(rows) {
      const list = R.dom("dl", { class: "record-read-grid compact-read-grid" });
      for (const [label, value] of rows) {
        const detail = R.dom("dd");
        detail.append(value);
        list.append(R.dom("dt", {}, label), detail);
      }
      return list;
    }

    function liveStatus() {
      const node = R.dom("p", { class: "micro photo-sharing-status" });
      node.setAttribute("role", "status");
      return node;
    }

    function announce(status, message, failed = false) {
      status.textContent = message;
      status.classList.toggle("photo-sharing-error", failed);
    }

    function driveReady() {
      const drive = photoSharing.getSettings().googleDrive;
      return drive?.connected && Boolean(drive.folder);
    }

    function saveSettings(patch) {
      if (!editable()) return false;
      const result = photoSharing.saveSettings(patch);
      if (result.ok) return true;
      announce(settingsStatus, tr("settings_failed"), true);
      return false;
    }

    async function saveLocalSettings(patch) {
      if (!realLocal) return saveSettings(patch);
      if (!editable()) return false;
      const result = await photoSharing.saveRealSettings(patch);
      if (result.ok) return true;
      if (settingsStatus) announce(settingsStatus, tr("settings_failed"), true);
      return false;
    }

    function pickFolder(trigger) {
      const popups = window.RSVP_POPUPS;
      const key = "photo-sharing-folder-picker";
      if (!editable() || popups.get(key)) return;
      const selected = photoSharing.getSettings().folderId;
      const dialog = popups.create(key, { class: "photo-sharing-folder-picker" }, trigger);
      const title = R.dom("h2", { id: key + "-title" }, tr("pick_folder"));
      const help = R.dom("p", { class: "muted", id: key + "-help" }, tr("picker_help"));
      dialog.setAttribute("aria-labelledby", title.id);
      dialog.setAttribute("aria-describedby", help.id);

      const form = R.dom("form");
      const folders = R.dom("div", { class: "photo-sharing-folder-options" });
      const actions = R.dom("div", { class: "form-actions" });
      const choose = button(tr("pick_folder"), null, true, "submit");
      choose.disabled = !selected;
      for (const folder of photoSharing.folders) {
        const option = R.dom("label", { class: "photo-sharing-folder-option" });
        const radio = R.dom("input", { type: "radio", name: "folder", value: folder.id });
        radio.checked = folder.id === selected;
        radio.addEventListener("change", () => { choose.disabled = false; });
        option.append(radio, R.dom("span", {}, folder.label));
        folders.append(option);
      }
      actions.append(choose, button(text("cancel"), () => dialog.close()));
      const pickerStatus = R.dom("p", { class: "micro photo-sharing-error" });
      pickerStatus.setAttribute("role", "status");
      form.append(folders, actions, pickerStatus);
      form.addEventListener("submit", event => {
        event.preventDefault();
        const folderId = new FormData(form).get("folder");
        if (!folderId || !saveSettings({ folderId })) {
          pickerStatus.textContent = tr("settings_failed");
          return;
        }
        dialog.close();
        renderStorage();
        storageCard.querySelector(".photo-sharing-drive-action")?.focus({ preventScroll: true });
        announce(settingsStatus, tr("folder_selected"));
      });
      dialog.append(title, help, form);
      dialog.openInline();
      (folders.querySelector("input:checked") || folders.querySelector("input"))?.focus();
    }

    async function connectDrive(trigger) {
      if (!editable() || trigger.disabled) return;
      trigger.disabled = true;
      const result = await photoSharing.connectGoogleDrive();
      if (!editable() || !settingsStatus) return;
      if (result.ok) {
        try {
          const target = new URL(result.url);
          if (target.origin === "https://accounts.google.com" && target.pathname === "/o/oauth2/v2/auth") {
            location.assign(target.href);
            return;
          }
        } catch (_) {}
      }
      trigger.disabled = false;
      announce(settingsStatus, tr("drive_connection_failed"), true);
    }

    function openDriveSetup(trigger) {
      const popups = window.RSVP_POPUPS;
      if (!editable() || popups.get(driveSetupDialog)) return;
      const dialog = popups.create(driveSetupDialog, { class: "photo-sharing-drive-setup" }, trigger);
      const title = R.dom("h2", { id: driveSetupDialog + "-title" }, tr("drive_device_setup"));
      dialog.setAttribute("aria-labelledby", title.id);

      const form = R.dom("form", { class: "photo-sharing-storage-form" });
      form.autocomplete = "off";
      const help = R.dom("p", { class: "micro" }, tr("drive_device_help"));
      const input = (label, type, maxLength) => {
        const field = R.dom("input", { type });
        field.required = true;
        field.maxLength = maxLength;
        field.autocomplete = "off";
        field.spellcheck = false;
        field.setAttribute("autocapitalize", "off");
        const wrapper = R.dom("label");
        wrapper.append(R.dom("span", {}, tr(label)), field);
        return { field, wrapper };
      };
      const clientId = input("drive_device_client_id", "text", 200);
      const clientSecret = input("drive_device_client_secret", "password", 256);
      const connect = button(tr("connect_drive"), null, true, "submit");
      const cancel = () => button(text("cancel"), () => dialog.close());
      const googleLink = (label, url = "") => {
        const link = R.dom("a", {}, tr(label));
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        return link;
      };
      const consoleLink = googleLink("drive_device_console", "https://console.cloud.google.com/auth/clients");
      const formActions = R.dom("div", { class: "form-actions" });
      formActions.append(connect, cancel());
      form.append(help, consoleLink, clientId.wrapper, clientSecret.wrapper, formActions);

      const approval = R.dom("div");
      approval.hidden = true;
      const code = R.dom("code", { class: "photo-sharing-drive-code" });
      code.dir = "ltr";
      const google = googleLink("drive_device_open_google");
      google.classList.add("btn");
      const copyCode = button(tr("drive_device_copy_code"), async () => {
        try {
          await navigator.clipboard.writeText(code.textContent);
          copyCode.textContent = T("Copied");
        } catch (_) {
          const selection = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(code);
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
      });
      const approvalActions = R.dom("div", { class: "form-actions" });
      approvalActions.append(google, copyCode, cancel());
      approval.append(R.dom("p", {}, tr("drive_device_approval_help")), code, approvalActions);
      const status = liveStatus();
      let attemptId, timer, polling = false;

      function setStarting(starting) {
        form.setAttribute("aria-busy", String(starting));
        clientId.field.disabled = clientSecret.field.disabled = connect.disabled = starting;
      }

      function cancelAttempt() {
        window.clearTimeout(timer);
        if (attemptId) void photoSharing.cancelGoogleDriveSetup(attemptId);
        attemptId = undefined;
      }

      function showFailure(reason) {
        const message = {
          "drive-device-client-invalid": "drive_device_client_invalid",
          "drive-device-busy": "drive_device_busy",
          "drive-unavailable": "drive_device_unreachable",
          denied: "drive_device_denied",
          expired: "drive_device_expired",
        }[reason] || "drive_connection_failed";
        cancelAttempt();
        approval.hidden = true;
        form.hidden = false;
        announce(status, tr(message), true);
        clientSecret.field.focus({ preventScroll: true });
      }

      function schedule(delay) {
        if (!Number.isSafeInteger(delay) || delay < 1 || delay > 2 ** 31 - 1) return showFailure();
        timer = window.setTimeout(poll, delay);
      }

      async function poll() {
        if (!dialog.open || !attemptId || polling) return;
        if (!editable()) return dialog.close();
        window.clearTimeout(timer);
        const currentAttempt = attemptId;
        polling = true;
        try {
          const result = await photoSharing.pollGoogleDriveSetup(currentAttempt);
          if (!dialog.open || attemptId !== currentAttempt) return;
          if (!editable()) return dialog.close();
          if (!result.ok) return showFailure(result.reason);
          if (result.status === "pending") return schedule(result.pollAfter);
          if (result.status !== "connected") return showFailure(result.status);
          attemptId = undefined;
          dialog.close();
          if (!settingsStatus) return;
          renderStorage();
          storageCard.querySelector("#photo-storage-drive .photo-sharing-drive-action")?.focus({ preventScroll: true });
          announce(settingsStatus, tr("drive_device_connected"));
        } finally {
          polling = false;
        }
      }

      function resumePoll() {
        if (!document.hidden) void poll();
      }

      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!editable() || connect.disabled || !form.reportValidity()) return;
        setStarting(true);
        announce(status, tr("drive_device_progress"));
        const pending = photoSharing.startGoogleDriveSetup(clientId.field.value.trim(), clientSecret.field.value.trim());
        clientSecret.field.value = "";
        const result = await pending;
        if (!dialog.open || !editable()) {
          if (result.ok) void photoSharing.cancelGoogleDriveSetup(result.attemptId);
          if (dialog.open) dialog.close();
          return;
        }
        setStarting(false);
        if (!result.ok) return showFailure(result.reason);
        attemptId = result.attemptId;
        form.hidden = true;
        approval.hidden = false;
        code.textContent = result.userCode;
        copyCode.textContent = tr("drive_device_copy_code");
        google.href = result.verificationUrl;
        google.focus({ preventScroll: true });
        announce(status, tr("drive_device_waiting"));
        schedule(result.pollAfter);
      });
      document.addEventListener("visibilitychange", resumePoll);
      window.addEventListener("focus", resumePoll);
      dialog.addEventListener("close", () => {
        document.removeEventListener("visibilitychange", resumePoll);
        window.removeEventListener("focus", resumePoll);
        cancelAttempt();
        clientId.field.value = clientSecret.field.value = "";
      }, { once: true });
      dialog.append(title, form, approval, status);
      dialog.openInline();
      clientId.field.focus({ preventScroll: true });
    }

    function pickGoogleDriveFolder(trigger) {
      const popups = window.RSVP_POPUPS;
      if (!editable() || popups.get(drivePicker)) return;
      const dialog = popups.create(drivePicker, { class: "photo-sharing-folder-picker photo-sharing-server-folders" }, trigger);
      const title = R.dom("h2", { id: drivePicker + "-title" }, tr("pick_folder"));
      const help = R.dom("p", { class: "micro" }, tr("drive_folder_help"));
      const folders = R.dom("div", { class: "photo-sharing-folder-options" });
      const createForm = R.dom("form");
      const nameLabel = R.dom("label");
      const input = R.dom("input", { type: "text" });
      input.required = true;
      input.maxLength = 120;
      nameLabel.append(R.dom("span", {}, tr("folder_name")), input);
      const create = button(tr("new_folder"), null, false, "submit");
      const status = liveStatus();
      const actions = R.dom("div", { class: "form-actions" });
      let selected = photoSharing.getSettings().googleDrive?.folder?.id || "", busy = false;
      const choose = button(tr("pick_folder"), async () => {
        if (busy || !editable() || !selected) return;
        setBusy(true);
        const result = await photoSharing.selectGoogleDriveFolder(selected);
        if (!dialog.isConnected) return;
        setBusy(false);
        if (!result.ok) return announce(status, tr("drive_folder_failed"), true);
        dialog.close();
        renderStorage();
        storageCard.querySelector("#photo-storage-drive .photo-sharing-drive-action")?.focus({ preventScroll: true });
        announce(settingsStatus, tr("folder_selected"));
      }, true);
      function setBusy(value) {
        busy = value;
        createForm.setAttribute("aria-busy", String(value));
        choose.disabled = busy || !selected;
        create.disabled = input.disabled = busy;
        for (const radio of folders.querySelectorAll("input")) radio.disabled = busy;
      }
      function showFolders(list) {
        if (!list.some(folder => folder.id === selected)) selected = "";
        folders.replaceChildren(...list.map(folder => {
          const option = R.dom("label", { class: "photo-sharing-folder-option" });
          const radio = R.dom("input", { type: "radio", name: "driveFolder", value: folder.id });
          radio.checked = folder.id === selected;
          radio.addEventListener("change", () => { selected = folder.id; choose.disabled = false; });
          option.append(radio, R.dom("span", {}, folder.name));
          return option;
        }));
      }
      async function loadFolders(created) {
        setBusy(true);
        const result = await photoSharing.listGoogleDriveFolders();
        if (!dialog.isConnected) return;
        const list = result.ok ? result.folders : [];
        if (created && !list.some(folder => folder.id === created.id)) list.unshift(created);
        showFolders(list);
        setBusy(false);
        if (!result.ok && !created) announce(status, tr("drive_folder_failed"), true);
        (folders.querySelector("input:checked") || folders.querySelector("input") || input).focus();
      }
      createForm.addEventListener("submit", async event => {
        event.preventDefault();
        const name = input.value.trim();
        if (!editable() || busy || !name || !createForm.reportValidity()) return;
        setBusy(true);
        const result = await photoSharing.createGoogleDriveFolder(name);
        if (!dialog.isConnected) return;
        if (!result.ok) {
          setBusy(false);
          announce(status, tr("drive_folder_failed"), true);
          return;
        }
        selected = result.folder.id;
        input.value = "";
        announce(status, "");
        await loadFolders(result.folder);
      });
      createForm.append(nameLabel, create);
      actions.append(choose, button(text("cancel"), () => dialog.close()));
      dialog.setAttribute("aria-labelledby", title.id);
      dialog.append(title, help, folders, createForm, actions, status);
      dialog.openInline();
      void loadFolders();
    }

    const providers = [["local", "local_storage"], ["drive", "drive"]];
    const storagePanels = new Map(), storageDrafts = new Map();
    let storageTab = realLocal ? "local" : photoSharing.getSettings().storageProvider;
    let storageTabs, storageHeading, defaultStorage, defaultStorageDraft, setupLocal = false;

    function selectStorage(provider, focus = false) {
      storageTab = provider;
      renderStorage();
      if (focus) storagePanels.get(provider).tab.focus();
    }

    function createStorageTabs() {
      storageTabs = R.dom("div", { class: "translation-tabs photo-storage-tabs" });
      storageTabs.setAttribute("role", "tablist");
      storageTabs.setAttribute("aria-label", tr("storage_provider"));
      for (const [provider, label] of providers) {
        const id = "photo-storage-" + provider;
        const tab = R.dom("button", { id: id + "-tab", type: "button" }, tr(label));
        const panel = R.dom("section", { id });
        tab.setAttribute("role", "tab");
        panel.setAttribute("role", "tabpanel");
        tab.setAttribute("aria-controls", id);
        panel.setAttribute("aria-labelledby", tab.id);
        tab.addEventListener("click", () => selectStorage(provider));
        storageTabs.append(tab);
        storagePanels.set(provider, { tab, panel });
      }
      storageTabs.addEventListener("keydown", event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const provider = event.key === "Home" ? "local" : event.key === "End" ? "drive"
          : storageTab === "local" ? "drive" : "local";
        selectStorage(provider, true);
      });
      storageHeading = heading(tr("storage"));
      storageCard.append(storageHeading);
      if (photoSharing.installed) {
        defaultStorage = R.dom("section", { id: "photo-default-storage", class: "photo-sharing-default-storage" });
        defaultStorage.setAttribute("aria-labelledby", "photo-default-storage-title");
        storageCard.append(defaultStorage);
      }
      storageCard.append(storageTabs, ...[...storagePanels.values()].map(({ panel }) => panel));
    }

    function renderDefaultStorage(settings, focus = false) {
      if (!defaultStorage || defaultStorageDraft && editable()) return;
      if (defaultStorageDraft) {
        window.RSVP_I18N.markClean(defaultStorageDraft);
        defaultStorageDraft = null;
      }
      const label = tr("default_storage");
      const provider = providers.find(([key]) => key === settings.guestStorageProvider)?.[1] || "local_storage";
      const row = R.dom("div", { class: "photo-sharing-default-read" });
      const copy = R.dom("div");
      copy.append(R.dom("h3", { id: "photo-default-storage-title", class: "photo-sharing-default-title" }, label),
        R.dom("p", {}, tr(provider)), R.dom("p", { class: "micro" }, tr("default_storage_help")));
      row.append(copy);
      if (editable()) {
        const pencil = iconAction("edit", text("edit") + " · " + label, editDefaultStorage);
        row.append(pencil);
        defaultStorage.replaceChildren(row);
        if (focus) pencil.focus({ preventScroll: true });
      } else defaultStorage.replaceChildren(row);
    }

    function editDefaultStorage() {
      if (!editable() || defaultStorageDraft) return;
      const form = R.dom("form", { class: "photo-sharing-storage-form" });
      const label = R.dom("label");
      const select = R.dom("select");
      select.setAttribute("aria-describedby", "photo-default-storage-help");
      for (const [value, key] of providers) select.append(R.dom("option", { value }, tr(key)));
      select.value = photoSharing.getSettings().guestStorageProvider ?? "local";
      label.append(R.dom("span", { id: "photo-default-storage-title", class: "photo-sharing-default-title" }, tr("default_storage")), select);
      const help = R.dom("p", { id: "photo-default-storage-help", class: "micro" }, tr("default_storage_help"));
      const actions = R.dom("div", { class: "form-actions" });
      const submit = button(text("save"), null, true, "submit");
      const status = liveStatus();
      const cancel = button(text("cancel"), finish);
      actions.append(submit, cancel);
      form.append(label, help, actions, status);

      function finish() {
        window.RSVP_I18N.markClean(form);
        defaultStorageDraft = null;
        renderDefaultStorage(photoSharing.getSettings(), true);
      }
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!editable() || submit.disabled || !form.reportValidity()) return;
        submit.disabled = cancel.disabled = select.disabled = true;
        announce(status, "");
        const result = await photoSharing.saveDefaultStorage(select.value);
        if (defaultStorageDraft !== form) return;
        submit.disabled = cancel.disabled = select.disabled = false;
        if (!result.ok) {
          announce(status, tr(result.reason === "drive-unavailable" ? "choose_drive_destination" : "settings_failed"), true);
          select.focus({ preventScroll: true });
          return;
        }
        finish();
        announce(settingsStatus, text("saved_status"));
      });
      defaultStorageDraft = form;
      defaultStorage.replaceChildren(form);
      select.focus({ preventScroll: true });
    }

    function renderInstalledDriveActions(panel, drive) {
      const previous = panel.querySelector(".photo-sharing-installed-drive-actions");
      const actions = [];
      const folderId = drive?.connected && drive.folder?.id;
      const folderUrl = folderId && "https://drive.google.com/drive/folders/" + encodeURIComponent(folderId);
      if (editable()) {
        if (drive?.connected) actions.push(["pick_folder", pickGoogleDriveFolder, true]);
        if (folderUrl) actions.push(["open_drive", null, false]);
        if (drive?.canConnect) actions.push(["connect_drive", connectDrive, !drive.connected]);
        else if (drive?.canSetUp && !drive.connected) actions.push(["drive_device_setup", openDriveSetup, true]);
      }
      if (!actions.length) return previous?.remove();
      // Keep the controls focused across state refreshes while a storage draft is open.
      if (previous?.childElementCount === actions.length && actions.every(([key, , primary], index) => {
        const control = previous.children[index];
        return control.dataset.driveAction === key && control.textContent === tr(key) &&
          control.classList.contains("secondary") === !primary &&
          (key !== "open_drive" || control.getAttribute("href") === folderUrl);
      })) return;
      const group = previous || R.dom("div", { class: "form-actions photo-sharing-installed-drive-actions" });
      group.replaceChildren(...actions.map(([key, onClick, primary]) => {
        const control = onClick ? button(tr(key), event => onClick(event.currentTarget), primary)
          : R.dom("a", { class: "btn secondary" }, tr(key));
        if (!onClick) {
          control.href = folderUrl;
          control.target = "_blank";
          control.rel = "noopener noreferrer";
        }
        control.dataset.driveAction = key;
        if (key === "pick_folder") control.classList.add("photo-sharing-drive-action");
        return control;
      }));
      if (!previous) panel.append(group);
    }

    function renderStorage(focus = false) {
      if (!storageTabs) createStorageTabs();
      storageHeading.firstElementChild.textContent = tr("storage");
      storageTabs.setAttribute("aria-label", tr("storage_provider"));
      const pencil = storageHeading.querySelector(".settings-card-pencil");
      pencil?.remove();
      if (editable() && !storageDrafts.has(storageTab)) {
        const edit = iconAction("edit", text("edit") + " · " + tr("storage"), () => editStorage(storageTab), false, "settings-card-pencil");
        storageHeading.append(edit);
        if (focus) edit.focus({ preventScroll: true });
      }
      storageCard.classList.toggle("settings-card-editing", storageDrafts.has(storageTab));
      const settings = photoSharing.getSettings();
      renderDefaultStorage(settings);
      const drive = settings.googleDrive;
      for (const [provider, label] of providers) {
        const { tab, panel } = storagePanels.get(provider);
        const active = provider === storageTab;
        tab.textContent = tr(label);
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
        panel.hidden = !active;
        const local = provider === "local";
        const draft = storageDrafts.get(provider);
        if (draft && editable()) {
          if (!local && photoSharing.installed) renderInstalledDriveActions(panel, drive);
          continue;
        }
        if (draft) {
          window.RSVP_I18N.markClean(draft);
          storageDrafts.delete(provider);
        }
        const directory = local && settings.localDirectory
          ? R.dom("code", { class: "photo-sharing-directory" }, settings.localDirectory)
          : tr("no_folder");
        const folder = photoSharing.installed ? drive?.folder?.name
          : photoSharing.folders.find(item => item.id === settings.folderId)?.label;
        const rows = local ? [[tr("local_directory"), directory]] : [
          [text("status"), tr(photoSharing.installed
            ? (drive?.connected ? "drive_connected" : "not_connected")
            : (settings.connected ? "demo_connected" : "not_connected"))],
          [tr("destination"), folder || tr("no_folder")],
        ];
        rows.push([tr("storage_limit"), photoSharing.getStorageLimitGb(settings, provider)]);
        panel.replaceChildren(summary(rows));
        if (!local && photoSharing.installed) {
          if (!drive?.canSetUp && (!drive?.configured || !drive.connected && !drive.canConnect))
            panel.append(R.dom("p", { class: "micro" }, tr(drive?.configured ? "drive_host_authorize" : "drive_setup_required")));
          renderInstalledDriveActions(panel, drive);
        } else if (!local) {
          panel.append(R.dom("p", { class: "micro" }, T("Google Drive preview. Folder choices are simulated.")));
          if (editable()) {
            const actions = R.dom("div", { class: "form-actions" });
            const driveAction = button(tr(settings.connected ? "pick_folder" : "connect_drive"), event => {
              if (!settings.connected) {
                if (!saveSettings({ connected: true })) return;
                renderStorage();
                pickFolder(panel.querySelector(".photo-sharing-drive-action"));
              } else pickFolder(event.currentTarget);
            }, !settings.connected);
            driveAction.classList.add("photo-sharing-drive-action");
            actions.append(driveAction);
            panel.append(actions);
          }
        } else if (editable() && realLocal && !settings.localDirectory) {
          const actions = R.dom("div", { class: "form-actions" });
          actions.append(button(T("Set up local photo storage"), openLocalSetup, true));
          panel.append(actions);
        }
        panel.append(R.dom("p", { class: "micro photo-sharing-storage-used" }));
      }
      renderUsage();
    }

    function browseLocalFolders(trigger, current, selected) {
      const key = "photo-sharing-server-folders";
      const popups = window.RSVP_POPUPS;
      if (!editable() || popups.get(key)) return;
      const dialog = popups.create(key, { class: "photo-sharing-folder-picker photo-sharing-server-folders" }, trigger);
      const title = R.dom("h2", { id: key + "-title" }, T("Browse server folders"));
      const address = R.dom("code", { class: "photo-sharing-directory" });
      const list = R.dom("ul", { class: "photo-sharing-server-folder-list" });
      const up = button(T("Up one level"), () => load(() => photoSharing.listLocalFolders(location.parent)));
      const choose = button(T("Use this folder"), () => {
        selected(location.directory);
        dialog.close();
      }, true);
      const createForm = R.dom("form");
      const input = R.dom("input", { type: "text" });
      input.required = true;
      input.maxLength = 120;
      input.autocomplete = "off";
      input.spellcheck = false;
      const name = R.dom("label");
      name.append(R.dom("span", {}, T("Folder name")), input);
      const create = button(T("New folder"), null, false, "submit");
      const feedback = R.dom("p", { class: "micro photo-sharing-error" });
      feedback.setAttribute("role", "status");
      const actions = R.dom("div", { class: "form-actions" });
      let location, busy = false;
      function update() {
        list.setAttribute("aria-busy", String(busy));
        const disabled = !location || busy || !editable();
        choose.disabled = input.disabled = create.disabled = disabled;
        up.disabled = disabled || location.parent === null;
        for (const item of list.querySelectorAll("button")) item.disabled = disabled;
      }
      async function load(request, focus = false) {
        if (busy || !editable()) return;
        busy = true;
        feedback.textContent = "";
        update();
        const result = await request();
        if (!dialog.isConnected) return;
        busy = false;
        if (result.ok) {
          location = result;
          address.textContent = result.directory;
          list.replaceChildren(...result.folders.map(folder => {
            const row = R.dom("li");
            row.append(button(folder.name, () => load(() => photoSharing.listLocalFolders(folder.directory), true)));
            return row;
          }));
          input.value = "";
        } else {
          feedback.textContent = T(result.reason === "folder-exists" ? "That folder already exists." : "Could not open or create that folder.");
        }
        update();
        if (focus && result.ok) (list.querySelector("button") || choose).focus();
      }
      createForm.addEventListener("submit", event => {
        event.preventDefault();
        if (!create.disabled && input.reportValidity())
          void load(() => photoSharing.createLocalFolder(location.directory, input.value), true);
      });
      dialog.setAttribute("aria-labelledby", title.id);
      createForm.append(name, create);
      actions.append(choose, button(text("cancel"), () => dialog.close()));
      dialog.append(title, address, up, list, createForm, actions, feedback);
      update();
      dialog.openInline();
      void load(async () => {
        if (current) {
          const result = await photoSharing.listLocalFolders(current);
          if (result.ok) return result;
        }
        return photoSharing.listLocalFolders("");
      }, true);
    }

    function editStorage(provider) {
      if (!editable() || storageDrafts.has(provider)) return;
      const local = provider === "local";
      const { panel } = storagePanels.get(provider);
      const settings = photoSharing.getSettings();
      const suggestedDirectory = photoSharing.suggestedLocalDirectory || "/var/lib/rsvp-manager/photos";
      const form = R.dom("form", { class: "photo-sharing-storage-form" });
      const caps = R.dom("label");
      const quota = R.dom("input", {
        type: "number", min: 1, max: local ? 10000 : 14,
        value: photoSharing.getStorageLimitGb(settings, provider),
      });
      quota.required = true;
      caps.append(R.dom("span", {}, tr("storage_limit")), quota);
      let directory, report;
      if (local) {
        const localFields = R.dom("div", { class: "photo-sharing-local-fields" });
        const directoryLabel = R.dom("label");
        directory = R.dom("input", { type: "text", value: settings.localDirectory || suggestedDirectory });
        directory.spellcheck = false;
        directory.autocomplete = "off";
        const help = R.dom("p", { id: "photo-sharing-directory-help", class: "micro" }, tr("local_directory_help"));
        const result = R.dom("p", { class: "micro" });
        result.setAttribute("role", "status");
        directory.setAttribute("aria-describedby", help.id);
        directoryLabel.append(R.dom("span", {}, tr("local_directory")), directory);
        report = check => {
          if (check.ok) directory.removeAttribute("aria-invalid");
          else directory.setAttribute("aria-invalid", "true");
          result.classList.toggle("photo-sharing-error", !check.ok);
          const resultKey = check.ok ? (realLocal ? "local_directory_writable" : "local_directory_valid")
            : realLocal && check.reason !== "invalid-directory" ? "local_directory_unavailable" : "local_directory_invalid";
          result.textContent = tr(resultKey);
        };
        const reset = value => {
          if (typeof value === "string") directory.value = value;
          directory.removeAttribute("aria-invalid");
          result.textContent = "";
        };
        const tools = R.dom("div", { class: "photo-sharing-directory-actions" });
        if (realLocal && photoSharing.listLocalFolders)
          tools.append(button(T("Browse server folders"), event => browseLocalFolders(event.currentTarget, directory.value, reset), setupLocal));
        tools.append(button(tr("suggested_directory"), () => reset(suggestedDirectory)),
          button(tr("test_destination"), async () => {
            const value = directory.value;
            let check = photoSharing.testLocalDirectory(value);
            if (check.ok && realLocal) check = await photoSharing.testRealDirectory(check.directory);
            if (directory.value === value) report(check);
          }));
        directory.addEventListener("input", reset);
        localFields.append(directoryLabel, help, tools, result);
        form.append(localFields);
      }
      const actions = R.dom("div", { class: "form-actions" });
      const submit = button(local && setupLocal ? T("Install and verify") : text("save"), null, true, "submit");
      function finish() {
        if (local) setupLocal = false;
        storageDrafts.delete(provider);
        window.RSVP_I18N.markClean(form);
        renderStorage(true);
      }
      actions.append(submit, button(text("cancel"), finish));
      form.append(caps, actions);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!editable() || submit.disabled || !form.reportValidity()) return;
        const patch = local ? { localStorageLimitGb: quota.valueAsNumber } : { storageLimitGb: quota.valueAsNumber };
        if (local) {
          const check = photoSharing.testLocalDirectory(directory.value);
          if (!check.ok) {
            report(check);
            directory.focus();
            return;
          }
          patch.localDirectory = check.directory;
          if (!realLocal) patch.storageProvider = "local";
        }
        submit.disabled = true;
        const saved = local || photoSharing.installed ? await saveLocalSettings(patch) : saveSettings(patch);
        submit.disabled = false;
        if (!saved || storageDrafts.get(provider) !== form) return;
        const installed = local && setupLocal;
        finish();
        if (!collectionEdit) renderCollection();
        announce(settingsStatus, installed ? T("Local photo storage is ready.") : text("saved_status"));
      });
      storageDrafts.set(provider, form);
      panel.replaceChildren(form);
      renderStorage();
      (form.querySelector("button") || quota).focus({ preventScroll: true });
    }

    async function openLocalSetup() {
      if (!editable() || !realLocal) return;
      await photoSharing.refresh();
      if (!editable()) return;
      if (!settingsLayout) render({ settings: true });
      selectStorage("local");
      if (storageDrafts.has("local")) return;
      setupLocal = true;
      editStorage("local");
    }

    function openDrive() {
      if (!can("settings") || !photoSharing.installed) return;
      if (!settingsLayout) render({ settings: true });
      selectStorage("drive");
      photoSharing.refresh();
    }

    function renderUsage() {
      const settings = photoSharing.getSettings();
      const format = new Intl.NumberFormat(window.RSVP_I18N.locale(), { maximumFractionDigits: 2 });
      for (const [provider, { panel }] of storagePanels) {
        const usage = panel.querySelector(".photo-sharing-storage-used");
        if (!usage) continue;
        const gb = photoSharing.getUsedBytes(provider) / 1e9;
        usage.textContent = tr("storage_used", { used: format.format(gb), limit: photoSharing.getStorageLimitGb(settings, provider) });
      }
    }

    function checkbox(label, checked) {
      const wrap = R.dom("label", { class: "checkbox-label" });
      const input = R.dom("input", { type: "checkbox" });
      input.checked = checked;
      wrap.append(input, R.dom("span", {}, label));
      return [wrap, input];
    }

    function renderCollection(focus = false) {
      const settings = photoSharing.getSettings();
      const header = heading(tr("collection"));
      collectionCard.classList.remove("settings-card-editing");
      collectionCard.replaceChildren(header, summary([
        [tr("uploads_open"), text(settings.uploadsOpen ? "enabled" : "disabled")],
        [tr("limit"), settings.perGuestLimit],
        [tr("album"), text(settings.albumEnabled ? "enabled" : "disabled")],
      ]), example(settings.perGuestLimit));
      if (collectionEdit) window.RSVP_I18N.markClean(collectionEdit);
      collectionEdit = null;
      if (!editable()) return;
      const pencil = iconAction("edit", text("edit") + " · " + tr("collection"), editCollection, false, "settings-card-pencil");
      header.append(pencil);
      if (focus) pencil.focus({ preventScroll: true });
    }

    function exampleText(limit) {
      return tr("limit_example", { guests: 4, photos: limit * 4 });
    }

    function example(limit) {
      return R.dom("p", { class: "micro photo-sharing-limit-example" }, exampleText(limit));
    }

    function editCollection() {
      if (!editable()) return;
      const settings = photoSharing.getSettings();
      const form = R.dom("form", { class: "photo-sharing-collection-form" });
      const [openLabel, openInput] = checkbox(tr("uploads_open"), settings.uploadsOpen);
      const [albumLabel, albumInput] = checkbox(tr("album_enable"), settings.albumEnabled);
      const limitLabel = R.dom("label", { class: "photo-sharing-limit-field" });
      const limit = R.dom("input", { type: "number", value: settings.perGuestLimit, min: 1, max: 1000 });
      limit.required = true;
      limitLabel.append(R.dom("span", {}, tr("limit")), limit);
      const limitExample = example(settings.perGuestLimit);
      limit.addEventListener("input", () => {
        limitExample.hidden = !limit.validity.valid;
        if (!limitExample.hidden) limitExample.textContent = exampleText(limit.valueAsNumber);
      });
      const actions = R.dom("div", { class: "form-actions" });
      const submit = button(text("save"), null, true, "submit");
      actions.append(submit, button(text("cancel"), () => finish()));
      const limits = R.dom("div", { class: "photo-sharing-limit-grid" });
      limits.append(limitLabel, limitExample);
      form.append(openLabel, limits, albumLabel, R.dom("p", { class: "micro" }, tr("album_help")), actions);
      function finish() {
        window.RSVP_I18N.markClean(form);
        renderCollection(true);
      }
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (submit.disabled || !form.reportValidity()) return;
        submit.disabled = true;
        const saved = await saveLocalSettings({
          uploadsOpen: openInput.checked, perGuestLimit: limit.valueAsNumber, albumEnabled: albumInput.checked,
        });
        submit.disabled = false;
        if (!saved || collectionEdit !== form) return;
        finish();
        announce(settingsStatus, text("saved_status"));
      });
      const header = collectionCard.firstElementChild;
      collectionEdit = form;
      collectionCard.replaceChildren(header, form);
      collectionCard.classList.add("settings-card-editing");
      limit.focus({ preventScroll: true });
    }

    function selectOrganizerPhotos(trigger) {
      const popups = window.RSVP_POPUPS;
      const local = photoSharing.getSettings().localDestinationReady ?? photoSharing.isDestinationReady();
      const drive = photoSharing.installed && driveReady();
      if (!editable() || (!local && !drive) || popups.get(uploadDialog)) return;
      const dialog = popups.create(uploadDialog, { class: "photo-sharing-organizer-upload" }, trigger);
      const title = R.dom("h2", { id: uploadDialog + "-title" }, T("Upload photos"));
      const form = R.dom("form");
      const photos = R.dom("input", { type: "file", class: "hidden" });
      photos.accept = "image/*,.heic,.heif";
      photos.multiple = true;
      const feedback = R.dom("p", { class: "micro" });
      feedback.setAttribute("role", "status");
      const choose = button(tr("choose"), () => photos.click());
      const submit = button(T("Upload photos"), null, true, "submit");
      const cancel = button(text("cancel"), () => dialog.close());
      const actions = R.dom("div", { class: "form-actions" });
      const provider = R.dom("select");
      const category = R.dom("select");
      const household = R.dom("input", { type: "text", value: T("Admin") });
      household.readOnly = true;
      const categories = photoSharing.getCategories();
      for (const item of categories)
        category.append(R.dom("option", { value: item.id }, categoryView?.categoryName(item) || item.name));
      if (!categories.some(item => item.id === album.eventCategoryId))
        category.prepend(R.dom("option", { value: album.eventCategoryId }, getEventName() || T("Guest photos")));
      category.value = album.eventCategoryId;
      const field = (name, input) => {
        const label = R.dom("label");
        label.append(R.dom("span", {}, name), input);
        return label;
      };
      form.append(field(T("Household"), household), field(T("Category"), category));
      let uploadId, busy = false, submitted = false;
      if (local) provider.append(R.dom("option", { value: "local" }, tr("local_storage")));
      if (drive) {
        provider.append(R.dom("option", { value: "drive" }, tr("drive")));
        const label = R.dom("label");
        label.append(R.dom("span", {}, tr("storage_provider")), provider);
        form.append(label);
      }

      function update(message = "", failed = false) {
        feedback.textContent = message;
        feedback.classList.toggle("photo-sharing-error", failed);
        form.setAttribute("aria-busy", String(busy));
        choose.disabled = cancel.disabled = busy;
        provider.disabled = category.disabled = busy || submitted;
        submit.disabled = busy || !photos.files.length || !editable();
      }
      photos.addEventListener("change", () => {
        uploadId = R.randomId();
        submitted = false;
        update(tr("selected", { count: photos.files.length }));
      });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (submit.disabled || !editable()) return;
        const files = Array.from(photos.files, file => ({ file, name: file.name, size: file.size }));
        const destination = drive ? provider.value : photoSharing.getSettings().storageProvider;
        submitted = true;
        busy = true;
        update(tr("guest_uploading"));
        const result = await photoSharing.uploadOrganizerFiles({ files, uploadId, provider: destination, categoryId: category.value });
        if (!dialog.isConnected) return;
        busy = false;
        if (!result.ok) {
          const error = { size: "guest_upload_too_large", invalid: "guest_invalid", storage: "guest_storage" };
          update(tr(error[result.reason] || "guest_upload_failed"), true);
          return;
        }
        dialog.close();
        const messages = [T("Organizer photos added for review.")];
        const move = result.bulk;
        if (destination === "drive" && move?.completedIds?.length)
          messages.push(tr("bulk_moved", { count: move.completedIds.length }));
        if (move?.failed?.length) messages.push(tr("drive_upload_retained", { count: move.failed.length }));
        if (move?.cleanupPendingIds?.length) messages.push(tr("bulk_cleanup_pending", { count: move.cleanupPendingIds.length }));
        announce(reviewStatus, messages.join(" "), Boolean(move?.failed?.length || move?.cleanupPendingIds?.length));
        renderReview();
        reviewCard.querySelector("[data-organizer-upload]")?.focus({ preventScroll: true });
      });
      dialog.setAttribute("aria-labelledby", title.id);
      actions.append(choose, submit, cancel);
      form.append(photos, actions, feedback);
      dialog.append(title, form);
      update();
      dialog.openInline();
      category.focus();
    }

    async function movePhoto(upload, target, after) {
      if (moving || !editable() || reviewGrouping === "date") return;
      moving = true;
      const result = await photoSharing.movePhoto({ id: upload.id, targetId: target.id, after });
      moving = false;
      if (!reviewCard || !can("settings")) return;
      announce(reviewStatus, result.ok ? "" : T("Photo order could not be saved."), !result.ok);
      renderReview(upload.id, true);
    }

    function photoOrderGrip(upload, siblings, entry) {
      const index = siblings.indexOf(upload);
      const moves = [
        ["ArrowUp", "Move up", siblings[index - 1], false],
        ["ArrowDown", "Move down", siblings[index + 1], true],
      ].filter(([, , target]) => target);
      const title = T("Drag to reorder") + " · " + upload.name;
      const grip = button("⠿", () => {
        const popups = window.RSVP_POPUPS;
        if (moving || !editable() || popups.get(movesDialog)) return;
        const dialog = popups.create(movesDialog, { class: "overview-appearance-popup" }, grip);
        const heading = R.dom("h2", { id: movesDialog + "-title" }, upload.name);
        const actions = R.dom("div", { class: "form-actions" });
        dialog.setAttribute("aria-labelledby", heading.id);
        for (const [, label, target, after] of moves)
          actions.append(button(T(label), () => { dialog.close(); void movePhoto(upload, target, after); }));
        actions.append(button(text("cancel"), () => dialog.close()));
        dialog.append(heading, actions);
        dialog.openInline();
      });
      grip.className = "overview-card-grip";
      grip.dataset.photoOrderGrip = "";
      grip.title = title;
      grip.draggable = true;
      grip.setAttribute("aria-label", title);
      grip.setAttribute("aria-haspopup", "dialog");
      grip.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown");
      grip.addEventListener("keydown", event => {
        const move = moves.find(([key]) => key === event.key);
        if (move) {
          event.preventDefault();
          void movePhoto(upload, move[2], move[3]);
        }
      });
      grip.addEventListener("dragstart", event => {
        if (moving || !editable()) { event.preventDefault(); return; }
        dragging = upload;
        event.dataTransfer.setData("text/plain", upload.id);
        event.dataTransfer.effectAllowed = "move";
      });
      grip.addEventListener("dragend", () => {
        dragging = null;
        reviewCard?.querySelector("[data-photo-drop]")?.removeAttribute("data-photo-drop");
      });
      const after = event => {
        const bounds = entry.getBoundingClientRect();
        return event.clientY >= bounds.top + bounds.height / 2;
      };
      const dropAllowed = () => dragging && dragging !== upload && siblings.includes(dragging) && !moving;
      entry.addEventListener("dragover", event => {
        if (!dropAllowed()) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        entry.dataset.photoDrop = after(event) ? "after" : "before";
      });
      entry.addEventListener("dragleave", event => {
        if (!(event.relatedTarget instanceof Node) || !entry.contains(event.relatedTarget))
          entry.removeAttribute("data-photo-drop");
      });
      entry.addEventListener("drop", event => {
        if (!dropAllowed()) return;
        event.preventDefault();
        const source = dragging;
        dragging = null;
        entry.removeAttribute("data-photo-drop");
        void movePhoto(source, upload, after(event));
      });
      return grip;
    }

    function selectPhoto(upload) {
      const label = R.dom("label", { class: "photo-sharing-review-select" });
      const input = R.dom("input", { type: "checkbox" });
      input.setAttribute("aria-label", T("Select") + " · " + upload.name);
      input.dataset.photoSelect = upload.id;
      input.checked = selectedPhotoIds.has(upload.id);
      input.disabled = bulkBusy;
      input.addEventListener("change", () => {
        if (input.checked) selectedPhotoIds.add(upload.id);
        else selectedPhotoIds.delete(upload.id);
        renderReview();
        reviewCard.querySelector(`[data-photo-select="${CSS.escape(upload.id)}"]`)?.focus({ preventScroll: true });
      });
      label.append(input);
      return label;
    }

    async function applyBulk(action, photos, categoryId) {
      if (bulkBusy || !editable() || !photos.length) return { ok: false };
      bulkBusy = true;
      const ticket = ++bulkGeneration;
      const toDrive = action === "move-to-drive";
      const deleting = action === "delete";
      const photoIds = photos.map(photo => photo.id);
      const complete = new Set(), cleanup = new Set();
      announce(reviewStatus, tr(toDrive ? "bulk_moving" : "bulk_updating"));
      renderReview();
      // Keep each cloud request small so completed transfers can be reported
      // between batches, even when a later upload or connection fails.
      const batchSize = toDrive ? 4 : bulkRequestLimit;
      for (let index = 0; index < photoIds.length; index += batchSize) {
        const ids = photoIds.slice(index, index + batchSize);
        const response = await photoSharing.bulkPhotos({
          photoIds: ids, action, ...(categoryId ? { categoryId } : {}),
        });
        if (ticket !== bulkGeneration || !editable() || !reviewCard) return { ok: false };
        if (!response.ok || !response.bulk) break;
        response.bulk.completedIds.forEach(id => complete.add(id));
        response.bulk.cleanupPendingIds?.forEach(id => cleanup.add(id));
        if (toDrive && index + batchSize < photoIds.length)
          announce(reviewStatus, tr("bulk_move_progress", { count: complete.size, total: photoIds.length }));
      }
      for (const id of complete) if (!cleanup.has(id)) selectedPhotoIds.delete(id);
      const failed = photoIds.length - complete.size;
      bulkBusy = false;
      const messages = [];
      if (complete.size) messages.push(tr(toDrive ? "bulk_moved" : deleting ? "bulk_deleted" : "bulk_updated", { count: complete.size }));
      if (failed) messages.push(tr("bulk_failed", { count: failed }));
      if (cleanup.size) messages.push(tr("bulk_cleanup_pending", { count: cleanup.size }));
      announce(reviewStatus, messages.join(" "), Boolean(failed || cleanup.size));
      renderReview();
      reviewCard.querySelector("[data-photo-selection-toggle]")?.focus({ preventScroll: true });
      return { ok: !failed };
    }

    function renderBulkActions(selected) {
      const bar = R.dom("div", { class: "photo-sharing-bulk-bar" });
      const selection = R.dom("div", { class: "photo-sharing-bulk-selection bulk-invite-selection" });
      const count = R.dom("output", { class: "bulk-invite-count" }, T("{count} selected", { count: selected.length }));
      count.setAttribute("aria-live", "polite");
      const clear = button(tr("clear_selection"), () => {
        selectedPhotoIds.clear();
        renderReview();
        const target = reviewCard.querySelector("[data-photo-group-select]:not(:disabled)") ||
          reviewCard.querySelector("[data-photo-selection-toggle]");
        target?.focus({ preventScroll: true });
      });
      clear.className = "bulk-invite-clear";
      clear.disabled = bulkBusy;
      selection.append(count, clear);
      const actions = R.dom("div", { class: "photo-sharing-review-tools bulk-invite-actions" });
      const available = selected.filter(photo => !photo.deletionPending);
      const unapproved = available.filter(photo => photo.status !== "approved");
      const approved = available.filter(photo => photo.status === "approved");
      const approve = button(tr("approve"), () => applyBulk("approve", unapproved));
      const hide = button(tr("hide"), () => applyBulk("hide", approved));
      const categorize = button(T("Move to category"), event => {
        categoryView.assignSelected(selected, event.currentTarget, categoryId => applyBulk("category", selected, categoryId));
      });
      categorize.dataset.photoBulkCategory = "";
      categorize.setAttribute("aria-haspopup", "dialog");
      const localPhotos = available.filter(photo => photo.storageProvider !== "drive" || photo.cleanupPending);
      const move = button(tr("move_to_drive"), async event => {
        const trigger = event.currentTarget;
        if (!await window.RSVP_INLINE.confirm(tr("bulk_move_confirm", { count: localPhotos.length }), {
          trigger, action: tr("move_to_drive"),
        })) return;
        await applyBulk("move-to-drive", localPhotos);
      });
      move.disabled = bulkBusy || !localPhotos.length || !driveReady();
      if (!driveReady()) move.title = tr("choose_drive_destination");
      approve.disabled = bulkBusy || !unapproved.length;
      hide.disabled = bulkBusy || !approved.length;
      categorize.disabled = bulkBusy || !categoryView || selected.some(photo => !photo.categoryId || photo.deletionPending);
      const remove = button(T("Delete"), event => confirmDelete(selected, event.currentTarget));
      remove.classList.add("photo-sharing-delete-action");
      remove.disabled = bulkBusy;
      remove.setAttribute("aria-haspopup", "dialog");
      remove.prepend(actionGlyph("delete"));
      actions.append(approve);
      if (approved.length) actions.append(hide);
      actions.append(categorize, move, remove);
      bar.append(selection, actions);
      if (localPhotos.length && !driveReady())
        bar.append(R.dom("p", { class: "micro photo-sharing-bulk-note" }, tr("choose_drive_destination")));
      return bar;
    }

    function confirmDelete(selected, trigger) {
      const popups = window.RSVP_POPUPS;
      if (bulkBusy || !editable() || !selected.length || popups.get(deleteDialog)) return;
      const dialog = popups.create(deleteDialog, { class: "photo-sharing-delete-dialog" }, trigger);
      const title = R.dom("h2", { id: deleteDialog + "-title" }, tr("delete_photos"));
      const message = R.dom("p", { class: "muted", id: deleteDialog + "-help" }, tr("delete_confirm", { count: selected.length }));
      const names = R.dom("ul", { class: "photo-sharing-delete-list" });
      for (const photo of selected) names.append(R.dom("li", {}, photo.name));
      const actions = R.dom("div", { class: "form-actions" });
      const cancel = button(T("Cancel"), () => dialog.close());
      const remove = button(tr("delete_photos"), () => {
        if (bulkBusy || !editable()) return;
        dialog.close();
        void applyBulk("delete", selected);
      });
      remove.className = "btn danger";
      actions.append(cancel, remove);
      dialog.setAttribute("aria-labelledby", title.id);
      dialog.setAttribute("aria-describedby", message.id);
      dialog.append(title, message, names, actions);
      dialog.openInline();
      cancel.focus();
    }

    function householdName(photo) {
      return photo.source === "organizer" ? T("Admin") : photo.householdName || T("Guest photos");
    }

    function photoCaption(photo) {
      const groupLabel = album.photoGroupLabel(photo, albumLabels());
      const name = householdName(photo);
      const household = name !== groupLabel ? name : "";
      return [groupLabel, household, photo.storageProvider === "drive" ? tr("drive") : tr("local_storage"), tr("review_" + photo.status)]
        .filter(Boolean).join(" · ");
    }

    async function moderatePhoto(photo, status, inViewer = false) {
      if (!editable() || photo.deletionPending || viewerModerating || bulkBusy) return;
      viewerModerating = inViewer;
      try {
        const response = realLocal ? await photoSharing.setRealUploadStatus(photo.id, status) : photoSharing.setUploadStatus(photo.id, status);
        if (!reviewCard || !can("settings")) return;
        if (!response.ok) {
          announce(reviewStatus, tr("review_failed"), true);
          return;
        }
        renderReview(inViewer ? undefined : photo.id);
      } finally {
        viewerModerating = false;
      }
    }

    function viewerAction(photo) {
      if (!editable() || photo.deletionPending) return;
      const approved = photo.status === "approved";
      const action = button(tr(approved ? "hide" : "approve"), async () => {
        action.disabled = true;
        await moderatePhoto(photo, approved ? "hidden" : "approved", true);
        action.disabled = false;
      }, !approved);
      action.prepend(actionGlyph(approved ? "hide" : "save"));
      return action;
    }

    function reviewEntry(upload, siblings) {
      const entry = R.dom("li", { class: "photo-sharing-review-entry" });
      entry.dataset.photoUpload = upload.id;
      const details = R.dom("div", { class: "photo-sharing-review-details" });
      const description = R.dom("div", { class: "photo-sharing-review-name" });
      const groupLabel = album.photoGroupLabel(upload, albumLabels());
      const name = householdName(upload);
      description.append(R.dom("strong", {}, upload.name));
      if (reviewGrouping !== "household" && upload.source !== "organizer")
        description.append(R.dom("span", { class: "sr-only" }, groupLabel));
      description.append(R.dom("span", { class: "micro photo-review-source" },
        name + " · " + tr(upload.storageProvider === "drive" ? "drive" : "local_storage")));
      description.title = [upload.name, photoCaption(upload)].filter(Boolean).join(" · ");
      if (!selecting && editable() && !upload.deletionPending && ["category", "household", "admin"].includes(reviewGrouping)) {
        const ordered = siblings.filter(photo => photo.source === upload.source && !photo.deletionPending);
        if (ordered.length > 1) details.append(photoOrderGrip(upload, ordered, entry));
      }
      if (upload.src) {
        const previewLabel = text("pdf_print_preview") + " · " + upload.name;
        const preview = R.dom("button", { type: "button", class: "photo-sharing-review-preview", title: previewLabel });
        preview.setAttribute("aria-label", previewLabel);
        const thumbnail = R.dom("img", { class: "photo-sharing-review-thumbnail" });
        thumbnail.src = upload.src;
        thumbnail.alt = "";
        thumbnail.loading = "lazy";
        preview.append(thumbnail);
        preview.addEventListener("click", () => {
          if (!can("settings")) return;
          const opened = album.openPhoto({
            R, T, photoId: upload.id, getPhotos: () => visibleReviewPhotos, trigger: preview,
            key: previewDialog, getCaption: photoCaption, reviewAction: viewerAction,
          });
          if (!opened) return;
          reviewViewer = opened;
          reviewViewer.dialog.addEventListener("close", () => {
            if (reviewViewer === opened) reviewViewer = null;
            if (!preview.isConnected) {
              const trigger = reviewCard?.querySelector(`[data-photo-upload="${CSS.escape(upload.id)}"] .photo-sharing-review-preview`);
              (trigger || searchHost?.querySelector(".admin-search-toggle"))?.focus({ preventScroll: true });
            }
          }, { once: true });
        });
        details.append(preview);
      }
      details.append(description);
      const fullStatus = tr(upload.deletionPending ? "delete_pending" : "review_" + upload.status);
      const shortStatus = !upload.deletionPending && {
        approved: "photo_sharing_review_approved_short",
        pending: "pending",
        hidden: "hidden_status",
      }[upload.status];
      const state = R.dom("span", { class: "photo-sharing-review-state", title: fullStatus });
      state.dataset.photoStatus = upload.status;
      const badge = R.dom("span", {}, shortStatus ? text(shortStatus) : fullStatus);
      badge.setAttribute("aria-hidden", "true");
      state.append(badge, R.dom("span", { class: "sr-only" }, fullStatus));
      const actions = R.dom("div", { class: "photo-sharing-review-actions" });
      if (selecting) actions.append(selectPhoto(upload));
      if (editable() && !selecting && !upload.deletionPending) {
        if (categoryView && upload.categoryId) {
          const assign = iconAction("move", T("Move to category"), () => categoryView.assign(upload, assign), false, "photo-sharing-review-icon");
          assign.dataset.photoCategoryAction = "";
          assign.setAttribute("aria-haspopup", "dialog");
          actions.append(assign);
        }
        const approved = upload.status === "approved";
        const next = approved ? "hidden" : "approved";
        actions.append(iconAction(approved ? "hide" : "save", tr(approved ? "hide" : "approve"),
          () => moderatePhoto(upload, next), bulkBusy,
          "photo-sharing-review-icon" + (approved ? "" : " photo-sharing-review-approve")));
      }
      entry.append(details, state, actions);
      return entry;
    }

    function listGroups(uploads) {
      const language = window.RSVP_I18N.language || "en";
      const query = reviewSearch.value.trim().toLocaleLowerCase(language);
      const active = reviewFilter !== "all" || query;
      const labels = albumLabels();
      const all = album.orderedPhotos(uploads, language);
      const matching = all.filter(photo =>
        (showHidden || photo.status !== "hidden" || photo.deletionPending) &&
        (reviewFilter === "all" || reviewFilter === photo.status) &&
        (!query || [photo.name, householdName(photo), album.photoGroupLabel(photo, labels)]
          .some(value => value?.toLocaleLowerCase(language).includes(query))));
      if (reviewGrouping === "date")
        return album.groupsByDate(matching, { R, T, language, timeZone: getEventTimezone() })
          .map(group => ({ ...group, key: "date:" + group.key }));
      if (reviewGrouping === "review") {
        const statusNames = { pending: text("pending"), approved: tr("review_approved_short"), hidden: text("hidden_status") };
        return Object.entries(statusNames).map(([status, label]) => ({
          key: "review:" + status, label, photos: matching.filter(photo => photo.status === status),
        })).filter(group => group.photos.length);
      }
      if (reviewGrouping === "admin") return matching.length ? [{ key: "admin", label: T("A–Z"), photos: matching }] : [];
      if (reviewGrouping === "household") {
        const groups = new Map();
        for (const photo of matching) {
          const key = photo.source === "organizer"
            ? "household:organizer" : "household:" + (photo.householdKey || photo.householdId || householdName(photo));
          if (!groups.has(key)) groups.set(key, { key, label: householdName(photo), photos: [] });
          groups.get(key).photos.push(photo);
        }
        return [...groups.values()];
      }
      const categories = photoSharing.getCategories();
      const categoryIds = new Set(categories.map(category => category.id));
      const displayCategory = photo => photo.categoryId || (photo.source === "organizer" ? album.eventCategoryId : "");
      const groups = categories.map(category => ({
        key: "category:" + category.id, category, label: categoryView?.categoryName(category) || category.name,
        photos: matching.filter(photo => displayCategory(photo) === category.id),
      })).filter(group => group.photos.length || (!active && !all.some(photo => displayCategory(photo) === group.category.id)));
      // Earlier responses and mock records may not yet have a category projection.
      const uncategorized = matching.filter(photo => !categoryIds.has(displayCategory(photo)));
      for (const group of album.groups(uncategorized, { R, T, language, timeZone: getEventTimezone(), ...labels }))
        groups.push({ ...group, key: "fallback:" + group.key });
      return groups;
    }

    function focusReview(selector) {
      reviewCard?.querySelector(selector)?.focus({ preventScroll: true });
    }

    function groupSelect(group) {
      const label = R.dom("label", { class: "photo-review-group-select" });
      const field = R.dom("input", { type: "checkbox" });
      const message = tr("select_group", { group: group.label });
      field.setAttribute("aria-label", message);
      label.title = message;
      field.dataset.photoGroupSelect = group.key;
      const inside = group.photos.filter(photo => selectedPhotoIds.has(photo.id)).length;
      field.checked = inside > 0 && inside === group.photos.length;
      field.indeterminate = inside > 0 && !field.checked;
      field.disabled = bulkBusy || !group.photos.length;
      field.addEventListener("change", () => {
        if (bulkBusy || !editable()) return;
        for (const photo of group.photos) {
          if (field.checked) selectedPhotoIds.add(photo.id);
          else selectedPhotoIds.delete(photo.id);
        }
        renderReview();
        focusReview(`[data-photo-group-select="${CSS.escape(group.key)}"]`);
      });
      label.append(field);
      return label;
    }

    async function moveCategory(category, direction) {
      if (!editable() || categoryMoving || bulkBusy) return;
      categoryMoving = true;
      try {
        const result = await photoSharing.moveCategory({ id: category.id, direction });
        if (!reviewCard || !can("settings")) return;
        announce(reviewStatus, result.ok ? T("Category saved") : tr("settings_failed"), !result.ok);
      } finally {
        categoryMoving = false;
      }
      if (!reviewCard || !can("settings")) return;
      renderReview();
      focusReview(`[data-photo-category-edit="${CSS.escape(category.id)}"]`);
    }

    function renderReviewGroup(group) {
      const section = R.dom("section", { class: "photo-sharing-review-group" });
      section.dataset.photoGroup = group.key;
      const disclosure = R.dom("details");
      const summary = R.dom("summary");
      summary.append(R.dom("h3", {}, group.label), R.dom("span", { class: "micro photo-group-size" }, String(group.photos.length)));
      disclosure.open = !closedGroups.has(group.key);
      summary.addEventListener("click", () => {
        if (disclosure.open) closedGroups.add(group.key);
        else closedGroups.delete(group.key);
      });
      const list = R.dom("ul", { class: "photo-sharing-review-list" });
      for (const upload of group.photos) list.append(reviewEntry(upload, group.photos));
      if (!group.photos.length) list.append(R.dom("li", { class: "muted photo-review-empty" }, tr("empty_category")));
      disclosure.append(summary, list);
      section.append(disclosure);
      if (editable() && (group.category || selecting)) {
        const actions = R.dom("div", { class: "photo-review-group-actions" });
        if (group.category) {
          section.classList.add("has-category-tools");
          const categories = photoSharing.getCategories();
          const index = categories.findIndex(item => item.id === group.category.id);
          const locked = bulkBusy || categoryMoving;
          const edit = iconAction("edit", T("Edit category") + " · " + group.label, () => categoryView?.edit(group.category, edit), locked);
          edit.dataset.photoCategoryEdit = group.category.id;
          actions.append(
            iconAction("up", T("Move category up") + " · " + group.label, () => moveCategory(group.category, -1), locked || index <= 0),
            iconAction("down", T("Move category down") + " · " + group.label, () => moveCategory(group.category, 1), locked || index >= categories.length - 1),
            edit,
          );
        }
        if (selecting) {
          section.classList.add("has-group-selection");
          actions.append(groupSelect(group));
        }
        section.append(actions);
      }
      return section;
    }

    function reviewControls(groups) {
      const row = R.dom("div", { class: "photo-review-secondary" });
      if (editable() && categoryAdder) {
        categoryAdder.render();
        row.append(categoryAdder.node);
      }
      for (const [expand, label, glyph] of [[true, "expand_all", "⌄"], [false, "collapse_all", "›"]]) {
        const type = expand ? "expand" : "collapse";
        const control = button(tr(label), () => {
          for (const group of groups) {
            if (expand) closedGroups.delete(group.key);
            else closedGroups.add(group.key);
          }
          renderReview();
          focusReview(`[data-photo-review-disclosure="${type}"]`);
        });
        const marker = R.dom("span", { class: "photo-review-disclosure-glyph" }, glyph);
        marker.setAttribute("aria-hidden", "true");
        control.prepend(marker);
        control.dataset.photoReviewDisclosure = type;
        control.disabled = !groups.length;
        row.append(control);
      }
      const label = R.dom("label", { class: "checkbox-label photo-review-hidden" });
      const hidden = R.dom("input", { type: "checkbox" });
      hidden.dataset.photoShowHidden = "";
      hidden.checked = showHidden;
      hidden.addEventListener("change", () => {
        showHidden = hidden.checked;
        renderReview();
        focusReview("[data-photo-show-hidden]");
      });
      label.append(hidden, R.dom("span", {}, tr("show_hidden")));
      row.append(label);
      const previewLabel = tr("open_guest");
      const link = R.dom("a", { class: "admin-row-icon photo-sharing-review-icon photo-review-open-guest", title: previewLabel });
      link.href = guestPreviewHref;
      link.target = "_blank";
      link.rel = "noopener";
      link.setAttribute("aria-label", previewLabel);
      link.append(actionGlyph("show"));
      row.append(link);
      return row;
    }

    function renderReview(focusId, focusGrip = false) {
      const uploads = photoSharing.getUploads();
      const active = document.activeElement;
      const canEdit = editable();
      if (!canEdit) {
        if (bulkBusy) bulkGeneration++;
        selecting = bulkBusy = false;
        selectedPhotoIds.clear();
        for (const key of [uploadDialog, movesDialog, deleteDialog]) window.RSVP_POPUPS.get(key)?.close();
        categoryView?.close();
      }
      const groups = listGroups(uploads);
      visibleReviewPhotos = groups.flatMap(group => group.photos);
      const currentIds = new Set(visibleReviewPhotos.map(photo => photo.id));
      for (const id of selectedPhotoIds) if (!currentIds.has(id)) selectedPhotoIds.delete(id);
      reviewCard.dataset.selecting = String(selecting);
      const header = heading(tr("organizer"));
      const tools = R.dom("div", { class: "photo-sharing-review-tools photo-review-toolbar" });
      if (canEdit) {
        const add = button(T("Upload photos"), event => selectOrganizerPhotos(event.currentTarget), true);
        add.dataset.organizerUpload = "";
        add.classList.add("photo-review-upload");
        add.setAttribute("aria-label", T("Upload photos"));
        add.replaceChildren(R.dom("span", { class: "photo-review-upload-wide" }, T("Upload photos")),
          R.dom("span", { class: "photo-review-upload-narrow" }, text("transport_upload")));
        add.disabled = !photoSharing.isDestinationReady() && !(photoSharing.installed && driveReady());
        tools.append(add);
      }
      reviewGroupMenu.render(reviewGrouping);
      reviewFilterMenu.render(reviewFilter);
      reviewFilterMenu.node.dataset.active = String(reviewFilter !== "all");
      tools.append(reviewGroupMenu.node, reviewFilterMenu.node);
      if (canEdit && uploads.length) {
        const select = button(T(selecting ? "Done" : "Select"), () => {
          selecting = !selecting;
          if (!selecting) selectedPhotoIds.clear();
          renderReview();
          focusReview("[data-photo-selection-toggle]");
        });
        select.dataset.photoSelectionToggle = "";
        select.setAttribute("aria-pressed", String(selecting));
        select.disabled = bulkBusy;
        tools.append(select);
      }
      reviewSearch.placeholder = tr("search_photos");
      reviewSearch.setAttribute("aria-label", tr("search_photos"));
      tools.append(searchHost);
      header.append(tools);
      const content = [header, reviewControls(groups)];
      if (selecting && selectedPhotoIds.size)
        content.push(renderBulkActions(visibleReviewPhotos.filter(photo => selectedPhotoIds.has(photo.id))));
      if (groups.length) {
        const list = R.dom("div", { class: "photo-review-groups" });
        list.append(...groups.map(renderReviewGroup));
        content.push(list);
      } else {
        content.push(R.dom("p", { class: "muted" }, tr(uploads.length ? "no_matches" : "no_uploads")));
      }
      reviewCard.replaceChildren(...content);
      if (active?.isConnected && reviewCard.contains(active)) active.focus({ preventScroll: true });
      reviewViewer?.refresh({ advanceOnRemoval: viewerModerating });
      if (focusId) {
        const row = reviewCard.querySelector(`[data-photo-upload="${CSS.escape(focusId)}"]`);
        (row?.querySelector(focusGrip ? "[data-photo-order-grip]" : "button") || searchHost.querySelector(".admin-search-toggle"))
          ?.focus({ preventScroll: true });
      }
    }

    function render({ settings = false, review = false } = {}) {
      if (!can("settings")) return clear();
      if (!editable()) window.RSVP_POPUPS.get(driveSetupDialog)?.close();
      if (settings && !settingsLayout) {
        settingsLayout = R.dom("div", { class: "photo-sharing-settings-layout" });
        storageCard = card("photo-sharing-storage");
        collectionCard = card("photo-sharing-collection");
        settingsStatus = liveStatus();
        settingsLayout.append(storageCard, collectionCard);
        settingsHost.replaceChildren(settingsStatus, settingsLayout);
        if (!realLocal) settingsHost.prepend(R.dom("p", { class: "photo-sharing-demo-note" }, tr("local_demo")));
      }
      if (review && !reviewCard) {
        reviewCard = card("photo-sharing-review");
        reviewGroupMenu = album.createGroupMenu({
          R, T, name: "adminPhotoGrouping", className: "admin-photo-album-choice",
          heading: () => T("Group"), closeOnChange: true,
          options: [["category", "Category"], ["household", "Household"], ["date", "Date"], ["admin", "A–Z"], ["review", "Review"]],
          onChange: value => { reviewGrouping = value; renderReview(); },
        });
        reviewFilterMenu = album.createGroupMenu({
          R, T, name: "adminPhotoFilter", className: "admin-photo-filter-choice",
          heading: () => tr("filter"), closeOnChange: true,
          options: [["all", "All"], ["pending", "Pending"], ["approved", "Approved"]],
          onChange: value => { reviewFilter = value; renderReview(); },
        });
        categoryAdder = categoryView?.addControl(() => {
          announce(reviewStatus, T("Category saved"));
          renderReview();
        });
        reviewSearch = R.dom("input", { id: "adminPhotoSearch", type: "search" });
        reviewSearch.addEventListener("input", () => renderReview());
        const label = R.dom("label");
        label.append(reviewSearch);
        searchHost = R.dom("div", { class: "photo-review-search" });
        searchHost.append(label);
        reviewCard.append(searchHost);
        reviewStatus = liveStatus();
        reviewHost.replaceChildren(reviewStatus, reviewCard);
        window.RSVP_ADMIN_SEARCH.enhance({ R, T, iconAction, ids: ["adminPhotoSearch"] });
      }
      if (settingsLayout) {
        renderStorage();
        if (!collectionEdit || !editable()) renderCollection();
      }
      if (reviewCard) renderReview();
    }

    function clear() {
      for (const draft of storageDrafts.values()) window.RSVP_I18N.markClean(draft);
      storageDrafts.clear();
      storagePanels.clear();
      storageTabs = storageHeading = null;
      if (defaultStorageDraft) window.RSVP_I18N.markClean(defaultStorageDraft);
      defaultStorage = defaultStorageDraft = null;
      setupLocal = false;
      if (collectionEdit) window.RSVP_I18N.markClean(collectionEdit);
      window.RSVP_POPUPS.get("photo-sharing-folder-picker")?.close();
      for (const key of [previewDialog, uploadDialog, movesDialog, deleteDialog, drivePicker, driveSetupDialog, "photo-sharing-server-folders"]) window.RSVP_POPUPS.get(key)?.close();
      categoryView?.close();
      reviewGroupMenu?.close();
      reviewFilterMenu?.close();
      reviewGrouping = "category";
      reviewFilter = "all";
      showHidden = false;
      closedGroups.clear();
      visibleReviewPhotos = [];
      reviewViewer = null;
      viewerModerating = categoryMoving = false;
      selecting = bulkBusy = false;
      selectedPhotoIds.clear();
      bulkGeneration++;
      dragging = null;
      settingsHost.replaceChildren();
      reviewHost.replaceChildren();
      settingsLayout = collectionEdit = settingsStatus = null;
      reviewCard = reviewGroupMenu = reviewFilterMenu = reviewStatus = reviewSearch = searchHost = categoryAdder = null;
    }

    photoSharing.subscribe(change => {
      if (!can("settings")) return;
      if (settingsLayout) {
        if (realLocal && change?.settingsChanged) {
          renderStorage();
          if (!collectionEdit) renderCollection();
        }
        renderUsage();
      }
      if (reviewCard) renderReview();
    });
    document.addEventListener("rsvp:admin-access-lost", clear);
    return { render, openLocalSetup, openDrive };
  }

  window.RSVP_ADMIN_PHOTO_SHARING = { create };
})();
