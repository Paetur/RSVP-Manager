// Connection, privacy cleanup and wipe. Tokens and backup payloads remain in memory;
// existing backup encoding and the destructive writes are controller-owned.
(function () {
  "use strict";
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const expiry = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
  const count = (counts, name) => Math.max(0, Number(counts?.["public." + name] ?? counts?.[name]) || 0);
  function createConnection({ R, T, getActor, canView, canManage }) {
    const byId = R.byId;
    const panel = byId("databaseConnectionPanel");
    if (!panel) return null;
    const editor = byId("databaseBackendProfiles");
    const source = byId("databaseConnectionSource"), urlText = byId("databaseConnectionUrl");
    const keyText = byId("databaseConnectionKey"), copyStatus = byId("databaseConnectionStatus");
    const inUse = byId("databaseConnectionInUse");
    const copyButtons = [...panel.querySelectorAll("[data-copy-connection]")];
    const manage = byId("databaseManageProfiles"), picker = byId("databaseBackendPicker");
    const form = byId("databaseBackendForm"), add = byId("databaseAddBackend");
    const save = byId("databaseSaveBackend"), cancel = byId("databaseCancelBackend");
    const remove = byId("databaseDeleteBackend"), retry = byId("databaseBackendRetry");
    const test = byId("databaseTestConnection"), download = byId("databaseDownloadConfig");
    const deploy = byId("databaseDeployBackend");
    const feedback = byId("databaseBackendStatus"), help = byId("databaseBackendDeploymentHelp");
    const { profileName, profileUrl, profileKey } = form.elements;
    const fields = { name: profileName, url: profileUrl, key: profileKey };
    const profileFields = byId("databaseProfileFields"), urlError = byId("databaseProfileUrlError");
    const defaultProfile = byId("databaseDefaultProfile"), defaultUrl = byId("databaseDefaultProfileUrl");
    const httpSettings = byId("databaseConnectionHttpOptions");
    const allowLocalhost = httpSettings.querySelector('[name="allowLocalhost"]');
    const allowInsecureLanHttp = httpSettings.querySelector('[name="allowInsecureLanHttp"]');
    const endpoint = "/backend-api/profiles";
    const deploymentEndpoint = "/backend-api/deployment";
    const supported = location.protocol === "https:" && window.RSVP_CONFIG?.backendProfilesAvailable === true;
    const deploymentEnabled = supported && window.RSVP_CONFIG?.backendDeploymentAvailable === true;
    const recoveryPage = new URL("admin/backend-deployment.html", R.siteRoot);
    if (deploymentEnabled) {
      for (const link of document.querySelectorAll("[data-local-backend-recovery]")) link.hidden = false;
    }
    const canUseProfiles = () => canView() && canManage();
    const browserProfilePrefix = "rsvp-backend-profile:" + R.siteRoot.href + ":";
    const defaultId = "default";
    const activeConnection = () => canView() && R.activeConnection();
    const connectionFailed = "Could not verify the database connection. Try again.";
    const loadFailed = "Could not load backend profiles.";
    const validProfile = profile => typeof profile?.name === "string" && typeof profile.url === "string";
    const validSavedProfile = profile => validProfile(profile) && UUID.test(profile.id || "");
    let shown = false, registry = null, baseline = null, pending = null, failed = false, confirming = false;
    let focusEditorOnReady = false;
    let deploymentCheck = null, deploymentCheckTimer = null;
    const drafts = new Map();

    function browserProfile(id) {
      const stored = localStorage.getItem(browserProfilePrefix + id);
      try {
        const value = JSON.parse(stored);
        if (!validSavedProfile(value) || value.id !== id) return null;
        return { id, name: value.name, url: value.url, key: R.validateKey(value.key) };
      } catch (_) { return null; }
    }

    function browserProfiles() {
      return Object.keys(localStorage)
        .filter(key => key.startsWith(browserProfilePrefix))
        .map(key => browserProfile(key.slice(browserProfilePrefix.length)))
        .filter(Boolean);
    }

    function saveBrowserProfile(id, name, target) {
      if (id) {
        const previous = browserProfile(id);
        if (!previous || previous.name !== baseline.name || previous.url !== baseline.url ||
            previous.key !== baseline.key) throw new Error();
      }
      if (browserProfiles().some(profile => profile.id !== id &&
          (profile.url === target.url || profile.name.toLowerCase() === name.toLowerCase())))
        throw Object.assign(new Error(), { code: "duplicate_profile" });
      const value = { id: id || R.randomId(), name, ...target };
      localStorage.setItem(browserProfilePrefix + value.id, JSON.stringify(value));
      return value;
    }

    function status(text = "", kind = "", node = feedback) {
      node.textContent = text ? T(text) : "";
      node.dataset.state = kind;
    }

    function activeName(current) {
      if (current?.source === "github-actions") return T("GitHub Actions variables");
      if (current?.deployed || current?.source === "deployed")
        return registry?.deployed?.name || T("Deployed configuration");
      return T("Browser-only setup");
    }

    function activeProfile() {
      const current = activeConnection();
      return current ? { name: activeName(current), url: current.supabaseUrl, key: current.supabaseKey } : null;
    }

    function renderSummary() {
      const current = activeConnection();
      const opening = !editor.hidden;
      if (!supported && R.pagesManagementOrigin?.())
        manage.textContent = T("Manage browser profiles");
      manage.setAttribute("aria-expanded", String(opening));
      manage.disabled = !current || confirming || Boolean(opening && pending);
      inUse.hidden = !current;
      source.textContent = current ? activeName(current) : "";
      urlText.textContent = current?.supabaseUrl || T("Database not configured");
      keyText.textContent = current ? "••••••••••••••••••••••••" : "";
      for (const button of copyButtons) button.disabled = !current;
    }

    function populate(selection = "") {
      const records = registry?.profiles || [];
      const hasDefault = canUseProfiles() && R.defaultConnection();
      const options = [new Option(activeName(activeConnection()), "")];
      if (hasDefault) options.push(new Option(T("Default profile"), defaultId));
      options.push(...records.map(record => new Option(record.name, record.id)));
      if (selection === "new") options.push(new Option(T("Add backend profile"), "new"));
      picker.replaceChildren(...options);
      picker.value = options.some(option => option.value === selection) ? selection : "";
    }

    function showUrlError(text = "") {
      status(text, text ? "error" : "", urlError);
      urlError.hidden = !text;
      if (text) profileUrl.setAttribute("aria-invalid", "true");
      else profileUrl.removeAttribute("aria-invalid");
    }

    function fill(profile, { restoreDraft = true } = {}) {
      clearDeploymentCheck();
      baseline = profile;
      const selected = picker.value;
      const draft = restoreDraft && (profile || selected === "new") ? drafts.get(selected) : null;
      for (const [field, input] of Object.entries(fields)) {
        const saved = profile?.[field] ?? "";
        if (draft?.[field] === saved) delete draft[field];
        input.value = draft?.[field] ?? saved;
      }
      if (draft && !Object.keys(draft).length) drafts.delete(selected);
      defaultUrl.textContent = selected === defaultId ? profile?.url || "" : "";
      showUrlError();
    }

    function focusEditorControl() {
      const control = !picker.disabled ? picker : retry.hidden ? profileName : retry;
      control.focus({ preventScroll: true });
      const bounds = control.getBoundingClientRect();
      if (bounds.top < 0 || bounds.bottom > window.innerHeight)
        control.scrollIntoView({ block: "nearest" });
    }

    function clearDeploymentCheck() {
      clearTimeout(deploymentCheckTimer);
      deploymentCheckTimer = deploymentCheck = null;
    }

    function canDeploy(target) {
      return deploymentEnabled && canUseProfiles() && registry?.deploymentUrls?.includes(target.url) && !matchesActive(target);
    }

    function hasDeploymentCheck(target) {
      return canDeploy(target) && deploymentCheck?.url === target.url &&
        deploymentCheck.key === target.key && expiry(deploymentCheck.expiresAt) > Date.now();
    }

    function normalizeDraftUrl(raw) {
      // Continue to support an existing same-host HTTP site even if its name is not mDNS.
      if (raw === activeConnection()?.supabaseUrl && !R.localHttpOption(raw))
        return R.normalizeUrl(raw);
      return R.normalizeUrl(raw, {
        allowLocalhost: allowLocalhost.checked,
        allowInsecureLanHttp: allowInsecureLanHttp.checked,
      });
    }

    function deploymentDraft() {
      try {
        return { url: normalizeDraftUrl(profileUrl.value.trim()), key: profileKey.value.trim() };
      } catch {
        return { url: "", key: "" };
      }
    }

    function render() {
      renderSummary();
      const selected = picker.value;
      const editable = canUseProfiles() && Boolean(registry) && selected !== defaultId &&
        (selected === "new" || Boolean(baseline && (supported || selected)));
      const busy = Boolean(pending || confirming);
      const changed = !baseline || profileName.value !== baseline.name ||
        profileUrl.value !== baseline.url || profileKey.value !== baseline.key;
      editor.setAttribute("aria-busy", String(Boolean(pending)));
      profileFields.hidden = selected === defaultId;
      defaultProfile.hidden = selected !== defaultId || !baseline;
      picker.disabled = busy || !registry;
      add.hidden = !canUseProfiles();
      add.disabled = busy || !registry || picker.value === "new";
      retry.hidden = !canUseProfiles() || !failed || busy;
      for (const input of [profileName, profileUrl, profileKey]) {
        input.readOnly = !editable;
        input.disabled = busy;
      }
      httpSettings.hidden = !canUseProfiles();
      allowLocalhost.disabled = allowInsecureLanHttp.disabled = busy || !canUseProfiles();
      save.hidden = !editable;
      save.disabled = busy || !changed;
      cancel.hidden = !editable || !changed;
      cancel.disabled = busy;
      remove.hidden = !editable || !UUID.test(picker.value);
      remove.disabled = busy || changed;
      test.disabled = download.disabled = busy || (!baseline && picker.value !== "new");
      const draft = deploymentDraft();
      deploy.hidden = !canDeploy(draft);
      deploy.disabled = busy || !hasDeploymentCheck(draft);
      const current = activeConnection();
      help.hidden = !current || picker.value !== "" || !baseline ||
        (profileUrl.value === current.supabaseUrl && profileKey.value === current.supabaseKey);
      help.textContent = help.hidden ? "" : T("This profile differs from the active connection. Download config.js to deploy these settings.");
      if (focusEditorOnReady && !pending && !editor.hidden) {
        focusEditorOnReady = false;
        focusEditorControl();
      }
    }

    async function run(work, message, onError) {
      if (pending || !shown || !canView()) return false;
      const owner = getActor(), controller = new AbortController();
      pending = controller;
      const current = () => controller === pending && owner === getActor() && canView();
      const timeout = setTimeout(() => controller.abort(), 15000);
      render();
      try {
        await work({ current, signal: controller.signal });
        return current();
      } catch (error) {
        if (current()) {
          onError?.();
          const text = error.code === "connection_failed" ? connectionFailed :
            error.code === "deployment_preflight_failed" ? "The backend does not allow browser requests from this Local VM." :
            error.code === "duplicate_profile" ? "A backend profile with this name or URL already exists." : message;
          status(text, "error");
        }
        return false;
      } finally {
        clearTimeout(timeout);
        if (controller === pending) {
          pending = null;
          render();
        }
      }
    }

    async function request(method, path, ticket, body, base = endpoint) {
      if (!supported || !canUseProfiles()) throw new Error();
      const session = await R.getClient()?.auth.getSession();
      const token = session?.data?.session?.access_token;
      if (!ticket.current() || !canUseProfiles() || !token || session.error) throw new Error();
      const headers = { Authorization: "Bearer " + token };
      if (body) headers["Content-Type"] = "application/json";
      const response = await fetch(base + path, {
        method, headers, body: body ? JSON.stringify(body) : undefined,
        credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", signal: ticket.signal,
      });
      const result = await response.json();
      if (!response.ok) throw Object.assign(new Error(), { code: result?.code });
      if (!ticket.current() || !canUseProfiles()) throw new Error();
      return result;
    }

    async function readProfile(ticket) {
      const id = picker.value;
      if (id === "new") {
        fill(null);
        return;
      }
      if (id === defaultId) {
        const saved = R.defaultConnection();
        fill(saved ? { name: T("Default profile"), ...saved } : null);
        return;
      }
      if (!id && !registry?.deployed) {
        fill(activeProfile());
        return;
      }
      const result = supported
        ? await request("GET", "/" + (id || "deployed"), ticket)
        : { profile: browserProfile(id) };
      if (!id && result.profile === null) {
        delete registry.deployed;
        populate();
        fill(activeProfile());
        return;
      }
      const profile = result?.profile;
      if (!validProfile(profile) || (id && profile.id !== id)) throw new Error();
      const key = R.validateKey(profile.key);
      if (!id) registry.deployed = { name: profile.name, url: profile.url };
      populate(id);
      fill({ name: profile.name, url: profile.url, key });
    }

    async function loadProfiles() {
      failed = false;
      const ok = await run(async ticket => {
        const result = supported
          ? await request("GET", "", ticket)
          : { profiles: browserProfiles().map(({ id, name, url }) => ({ id, name, url })), allowedUrls: [] };
        if (!Array.isArray(result?.profiles) || !result.profiles.every(validSavedProfile) ||
            !Array.isArray(result.allowedUrls) || !result.allowedUrls.every(url => typeof url === "string") ||
            (result.deploymentUrls !== undefined && (!Array.isArray(result.deploymentUrls) ||
              !result.deploymentUrls.every(url => typeof url === "string"))) ||
            (result.deployed != null && !validProfile(result.deployed))) throw new Error();
        registry = result;
        populate(picker.value);
        if (!editor.hidden) await readProfile(ticket);
        status();
      }, loadFailed, () => { failed = true; });
      if (!ok && shown && !registry && !editor.hidden && !pending) {
        fill(activeProfile());
        render();
      }
    }

    function selectProfile(id, { focus = false } = {}) {
      if (pending || confirming) return;
      status();
      failed = false;
      populate(id);
      fill(id || registry?.deployed ? null : activeProfile());
      render();
      if ((id && id !== "new") || (!id && registry?.deployed))
        void run(readProfile, loadFailed, () => { failed = true; });
      if (focus) profileName.focus();
    }

    function candidate() {
      const raw = profileUrl.value.trim(), current = activeConnection();
      if (!profileUrl.reportValidity() || !profileKey.reportValidity()) return null;
      const invalidUrl = message => {
        if (profileFields.hidden) status(message, "error");
        else {
          showUrlError(message);
          profileUrl.focus({ preventScroll: true });
          urlError.parentElement.scrollIntoView({ block: "nearest" });
        }
        return null;
      };
      if (raw !== current?.supabaseUrl && !/^https?:\/\/[^/?#\\\s]+\/?$/i.test(raw)) {
        return invalidUrl(/^https?:\/\//i.test(raw) ? "Use only the Supabase project URL, with no credentials or query string." :
          "Use HTTPS or enable the matching local HTTP option.");
      }
      let url;
      try { url = normalizeDraftUrl(raw); }
      catch (error) { return invalidUrl(error.message); }
      try { return { url, key: R.validateKey(profileKey.value) }; }
      catch (error) { status(error.message, "error"); profileKey.focus(); return null; }
    }

    function matchesActive({ url, key }) {
      const current = activeConnection();
      return url === current?.supabaseUrl && key === current?.supabaseKey;
    }

    async function probeBrowser({ url, key }, signal) {
      const headers = { apikey: key, "Content-Type": "application/json" };
      if (key.split(".").length === 3) headers.Authorization = "Bearer " + key;
      try {
        // Candidate projects receive only the public key supplied for that origin.
        const response = await fetch(url + "/rest/v1/rpc/get_setup_status", {
          method: "POST", headers, body: "{}", credentials: "omit",
          cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", signal,
        });
        const result = response.ok ? await response.json() : null;
        if (typeof result?.initialized === "boolean" && /^\d{14}$/.test(result.schema_version)) return;
      } catch (_) {}
      throw Object.assign(new Error(), { code: "connection_failed" });
    }

    async function testProfile() {
      const target = candidate();
      if (!target) return;
      clearDeploymentCheck();
      status("Testing database connection…", "saving");
      await run(async ticket => {
        if (canDeploy(target)) {
          const result = await request("POST", "/check", ticket, target, deploymentEndpoint);
          const validUntil = expiry(result?.expiresAt);
          if (!UUID.test(result?.checkId || "") || validUntil <= Date.now() || ticket.signal.aborted) throw new Error();
          deploymentCheck = { ...target, checkId: result.checkId, expiresAt: result.expiresAt };
          deploymentCheckTimer = setTimeout(() => { clearDeploymentCheck(); render(); }, validUntil - Date.now());
        } else if (matchesActive(target)) {
          const { data, error } = await R.getClient().rpc("get_setup_status").abortSignal(ticket.signal);
          if (error || typeof data?.initialized !== "boolean") throw new Error();
        } else if (registry?.allowedUrls.includes(target.url)) {
          const result = await request("POST", "/test", ticket, target);
          if (typeof result?.initialized !== "boolean" || !/^\d{14}$/.test(result.schemaVersion)) throw new Error();
        } else {
          await probeBrowser(target, ticket.signal);
        }
        if (ticket.signal.aborted) throw new Error();
        if (ticket.current())
          status(deploymentCheck ? "Connection and Edge Functions verified." : "Database connection successful.", "saved");
      }, connectionFailed);
      if (shown && !editor.hidden && !test.disabled) test.focus({ preventScroll: true });
    }

    async function saveProfile(event) {
      event.preventDefault();
      if (!canUseProfiles() || save.hidden || save.disabled) return;
      profileName.value = profileName.value.trim();
      if (!profileName.reportValidity()) return;
      const target = candidate();
      if (!target) return;
      const id = picker.value, creating = id === "new";
      const stored = !creating && Boolean(id || registry.deployed);
      const payload = { name: profileName.value, url: target.url };
      const httpOption = R.localHttpOption(target.url);
      if (httpOption) payload[httpOption] = true;
      if (!stored || target.url !== baseline.url || target.key !== baseline.key) payload.key = target.key;
      status(payload.key ? "Testing database connection…" : "", "saving");
      const ok = await run(async ticket => {
        if (payload.key && !registry.allowedUrls.includes(target.url) && !matchesActive(target))
          await probeBrowser(target, ticket.signal);
        if (!ticket.current()) return;
        const profile = supported
          ? (await request(creating ? "POST" : "PUT", creating ? "" : "/" + (id || "deployed"), ticket, payload)).profile
          : saveBrowserProfile(creating ? "" : id, payload.name, target);
        if (!validProfile(profile) || ((creating || id) && !validSavedProfile(profile)) || (UUID.test(id) && profile.id !== id))
          throw new Error();
        if (creating || id) {
          registry.profiles = registry.profiles.some(record => record.id === profile.id)
            ? registry.profiles.map(record => record.id === profile.id ? profile : record)
            : [...registry.profiles, profile];
        } else {
          registry.deployed = profile;
        }
        drafts.delete(id);
        populate(creating || id ? profile.id : "");
        fill({ name: profile.name, url: profile.url, key: target.key });
        status(creating ? "Backend profile added." : "Backend profile saved.", "saved");
      }, creating ? "Could not add the backend. Try again." : "Could not save the backend profile. Try again.");
      if (shown && !editor.hidden) (ok ? picker : save).focus({ preventScroll: true });
    }

    async function deleteProfile() {
      if (!canUseProfiles() || remove.disabled || remove.hidden) return;
      const id = picker.value, owner = getActor();
      status();
      confirming = true;
      render();
      const accepted = await window.RSVP_INLINE.confirm(T("Permanently delete {name}?", { name: baseline.name }), {
        action: "Delete", trigger: remove, host: editor,
      });
      if (!confirming || owner !== getActor()) return;
      confirming = false;
      render();
      if (!accepted || !shown || !canUseProfiles()) return;
      const ok = await run(async ticket => {
        if (supported) await request("DELETE", "/" + id, ticket);
        else {
          const previous = browserProfile(id);
          if (!previous || previous.name !== baseline.name || previous.url !== baseline.url ||
              previous.key !== baseline.key) throw new Error();
          localStorage.removeItem(browserProfilePrefix + id);
        }
        drafts.delete(id);
        registry.profiles = registry.profiles.filter(profile => profile.id !== id);
        populate();
        fill(null);
        try {
          await readProfile(ticket);
          status("Record deleted.", "saved");
        } catch (_) {
          if (ticket.current()) {
            failed = true;
            status(loadFailed, "error");
          }
        }
      }, "Could not delete the backend profile. Try again.");
      if (ok && shown && !editor.hidden) picker.focus({ preventScroll: true });
    }

    function closeEditor() {
      editor.hidden = true;
      focusEditorOnReady = false;
      for (const dialog of editor.querySelectorAll(".inline-confirmation")) dialog.close?.();
      fill(null, { restoreDraft: false });
      status();
    }

    function clear({ preserveDrafts = false } = {}) {
      pending?.abort();
      pending = registry = null;
      shown = failed = confirming = false;
      closeEditor();
      if (!preserveDrafts) {
        drafts.clear();
        populate();
      }
      status("", "", copyStatus);
      render();
    }

    for (const button of copyButtons) button.addEventListener("click", async () => {
      const current = activeConnection(), owner = getActor();
      if (!current) return;
      try {
        await navigator.clipboard.writeText(current[button.dataset.copyConnection]);
        if (shown && owner === getActor() && canView()) status("Copied", "saved", copyStatus);
      } catch {
        if (shown && owner === getActor() && canView())
          status("Clipboard access denied. Download the file instead.", "error", copyStatus);
      }
    });
    manage.addEventListener("click", () => {
      if (!activeConnection()) return;
      status("", "", copyStatus);
      if (editor.hidden) {
        editor.hidden = false;
        if (pending) fill(null);
        else if (failed && !registry) {
          fill(activeProfile());
          status(loadFailed, "error");
        } else selectProfile(picker.value);
        focusEditorOnReady = true;
        render();
      } else {
        closeEditor();
        render();
      }
    });
    picker.addEventListener("change", () => selectProfile(picker.value));
    add.addEventListener("click", () => selectProfile("new", { focus: true }));
    cancel.addEventListener("click", () => {
      drafts.delete(picker.value);
      if (picker.value === "new") selectProfile("");
      else fill(baseline);
      status();
      render();
      (picker.disabled ? profileName : picker).focus({ preventScroll: true });
    });
    retry.addEventListener("click", () => void loadProfiles());
    remove.addEventListener("click", () => void deleteProfile());
    function readHttpOptions() {
      const options = R.connectionHttpOptions();
      allowLocalhost.checked = options.allowLocalhost;
      allowInsecureLanHttp.checked = options.allowInsecureLanHttp;
    }
    httpSettings.addEventListener("change", () => {
      if (!canUseProfiles()) return;
      clearDeploymentCheck();
      showUrlError();
      try {
        R.saveConnectionHttpOptions(allowLocalhost.checked, allowInsecureLanHttp.checked);
        status();
      } catch {
        readHttpOptions();
        status("Browser storage is unavailable.", "error");
      }
      render();
    });
    window.addEventListener("storage", event => {
      if (!shown || !canUseProfiles() || !event.key?.endsWith(":http-options")) return;
      readHttpOptions();
      clearDeploymentCheck();
      showUrlError();
      render();
    });
    form.addEventListener("input", event => {
      const entry = Object.entries(fields).find(([, input]) => input === event.target);
      if (!entry || !canUseProfiles()) return;
      const [field, input] = entry;
      const id = picker.value, draft = drafts.get(id) || {};
      // Restore only edited fields so a newer saved value for any other field survives.
      if (input.value === (baseline?.[field] ?? "")) delete draft[field];
      else draft[field] = input.value;
      if (Object.keys(draft).length) drafts.set(id, draft);
      else drafts.delete(id);
      clearDeploymentCheck();
      if (input === profileUrl) showUrlError();
      status();
      render();
    });
    form.addEventListener("submit", saveProfile);
    test.addEventListener("click", () => void testProfile());
    download.addEventListener("click", () => {
      if (!canView()) return;
      const target = candidate();
      if (!target) return;
      const httpOption = R.localHttpOption(target.url);
      R.dl("config.js", R.configSource({
        supabaseUrl: target.url,
        supabaseKey: target.key,
        ...(httpOption ? { [httpOption]: true } : {}),
      }));
    });
    deploy.addEventListener("click", () => {
      if (deploy.disabled || deploy.hidden) return;
      const target = candidate();
      if (!target || !hasDeploymentCheck(target)) {
        status("Test the backend again before deploying.", "error");
        render();
        return;
      }
      try {
        sessionStorage.setItem("rsvp-local-backend-check", deploymentCheck.checkId);
        location.assign(recoveryPage);
      } catch {
        status("Local VM deployment is unavailable.", "error");
      }
    });
    return {
      clear,
      show(open) {
        const manageProfiles = canUseProfiles();
        if (!manageProfiles) drafts.clear();
        if (!canView()) {
          if (shown) clear();
        } else if (!open) {
          if (shown) clear({ preserveDrafts: manageProfiles });
        } else if (!shown) {
          shown = true;
          readHttpOptions();
          renderSummary();
          if (manageProfiles) {
            R.rememberDefaultConnection(activeConnection());
            void loadProfiles();
          }
        } else if (!manageProfiles && registry) {
          clear();
          shown = true;
        }
      },
      render,
    };
  }
  function createPrivacyCleanup({ R, T, getActor, allowed, rpc, onChange }) {
    const details = R.byId("databasePrivacyDetails");
    if (!details) return null;
    const refresh = R.byId("databaseRefreshPrivacy"), apply = R.byId("databaseApplyPrivacy");
    const review = R.byId("databasePrivacyReview"), feedback = R.byId("databasePrivacyStatus");
    const cells = [...details.querySelectorAll("[data-privacy-count]")];
    const removable = ["deleted_drafts", "historical_copies", "orphan_pictures", "orphan_templates"];
    const stale = "The cleanup preview has changed. Refresh the preview and try again.";
    let session = null, preview = null, pending = false;

    function active(ticket) {
      return ticket && ticket === session && ticket.actor === getActor() && allowed();
    }
    function canRemove() {
      return preview && removable.some(field => preview[field] > 0);
    }
    function render(message, kind = "") {
      refresh.disabled = pending || !active(session);
      apply.disabled = refresh.disabled || !canRemove();
      feedback.dataset.state = kind;
      feedback.textContent = message;
      details.hidden = !preview;
      review.hidden = !preview?.manual_review;
      const number = new Intl.NumberFormat(document.documentElement.lang || "en", { maximumFractionDigits: 1 });
      for (const cell of cells) {
        const field = cell.dataset.privacyCount;
        if (!preview) cell.textContent = "";
        else if (field === "estimated_bytes") {
          const bytes = preview[field], units = ["B", "KiB", "MiB", "GiB", "TiB"];
          const unit = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
          cell.textContent = number.format(bytes / 1024 ** unit) + " " + units[unit];
        } else cell.textContent = number.format(preview[field]);
      }
    }
    async function request(remove = false) {
      const ticket = session, checked = preview;
      if (!active(ticket) || pending || (remove && !canRemove())) return;
      pending = true;
      try {
        if (remove) {
          const accepted = await window.RSVP_INLINE.confirm(
            T("Permanently remove the draft content and unused copies listed in the preview? This cannot be undone."),
            { trigger: apply, action: "Remove permanently" });
          if (!accepted || !active(ticket) || preview !== checked) return;
          onChange();
        } else preview = null;
        render(T(remove ? "Removing draft data…" : "Checking deleted drafts…"), "saving");
        const result = remove
          ? await rpc("admin_apply_privacy_cleanup", { p_expected_state: checked.state })
          : await rpc("admin_preview_privacy_cleanup", {});
        if (!active(ticket)) return;
        // Reject incomplete responses. The server also verifies the reviewed state under lock.
        if (typeof result?.state !== "string" || !result.state.trim() ||
            cells.some(cell => !Number.isSafeInteger(result[cell.dataset.privacyCount]) || result[cell.dataset.privacyCount] < 0))
          throw Error("Invalid cleanup response");
        preview = result;
        pending = false;
        if (remove) render(T("Cleanup complete. The counts have been updated."), "saved");
        else render(canRemove() ? "" : T("No draft data to remove."));
      } catch (error) {
        if (!active(ticket)) return;
        pending = false;
        preview = null;
        render(T(!remove ? "Could not load the cleanup preview. Refresh the preview and try again." :
          error?.message === stale ? stale :
          "Could not confirm the cleanup result. Refresh the preview before trying again."), "error");
      } finally {
        if (ticket === session) pending = false;
      }
    }
    refresh.addEventListener("click", () => request());
    apply.addEventListener("click", () => request(true));
    return {
      show(visible) {
        if (visible && active(session)) return;
        if (!visible && !session) return;
        session = visible && allowed() ? { actor: getActor() } : null;
        pending = false;
        preview = null;
        if (session) void request();
        else render("");
      },
    };
  }
  function create({ R, T, getStore, can, rpc, reload, signOut, getActor = () => null,
    confirm, downloadSafetyBackup, adminTime = value => new Date(value).toLocaleString(), onMessage }) {
    let actor = getActor(), generation = 0, keep = true, busy = false;
    let preview = null, receipt = null, message = "", messageKind = "", cleared = false;
    let activeTab = "backup";
    const tabList = R.byId("databaseTabs");
    const tabs = Array.from(tabList?.querySelectorAll("[data-database-tab]") || []);
    const powers = { backup: "exportBackup", restore: "restoreBackup", privacy: "full", wipe: "full" };
    const canViewConnection = () => getActor() && getStore().settings?.show_database_connection === true &&
      (can("exportBackup") || can("restoreBackup"));
    const host = () => R.byId("databaseWipeHost");
    const allowed = () => Boolean(getActor() && can("full"));
    const connection = createConnection({ R, T, getActor, canView: canViewConnection, canManage: allowed });
    const gate = () => allowed() && getStore().settings?.is_published === false && !cleared;
    const privacy = createPrivacyCleanup({ R, T, getActor, rpc, allowed: () => allowed() && !cleared,
      onChange() {
        // A cleanup invalidates any wipe review or safety download for this event.
        invalidate(); status(""); render();
      },
    });
    function availableTabs() {
      return getActor() ? tabs.filter(tab => {
        const name = tab.dataset.databaseTab;
        return name === "connection" ? canViewConnection() : can(powers[name]);
      }) : [];
    }
    function showTab(name = activeTab) {
      const available = availableTabs();
      const selected = available.find(tab => tab.dataset.databaseTab === name) || available[0];
      activeTab = selected?.dataset.databaseTab || "backup";
      for (const tab of tabs) {
        const active = tab === selected;
        tab.disabled = !available.includes(tab);
        tab.tabIndex = active ? 0 : -1;
        tab.setAttribute("aria-selected", String(active));
        tab.classList.toggle("active", active);
        R.byId(tab.getAttribute("aria-controls")).hidden = !active;
      }
      connection?.show(selected?.dataset.databaseTab === "connection");
      privacy?.show(selected?.dataset.databaseTab === "privacy");
    }
    tabList?.addEventListener("click", event => {
      const button = event.target.closest("[data-database-tab]");
      if (button && availableTabs().includes(button)) showTab(button.dataset.databaseTab);
    });
    function invalidate() { preview = null; receipt = null; }
    function clear() {
      connection?.clear();
      generation++; actor = getActor(); keep = true; busy = false; cleared = false;
      invalidate(); message = ""; messageKind = ""; showTab("backup");
    }
    function current(ticket, owner) { return ticket === generation && owner === getActor() && gate(); }
    function status(value, kind = "") { message = value; messageKind = kind; }
    function sync() {
      if (actor !== getActor() || (!allowed() && (preview || receipt || busy))) clear();
      if (!gate() && !cleared && (preview || receipt)) { generation++; busy = false; invalidate(); }
      if (receipt && expiry(receipt.expiresAt) <= Date.now()) {
        receipt = null;
        status(T("Wipe preparation expired. Review the current data and prepare again."), "error");
      }
    }
    function button(text, id, action, disabled = false, danger = false) {
      const node = R.dom("button", { id, type: "button", class: "btn secondary" + (danger ? " danger" : ""), disabled }, T(text));
      node.addEventListener("click", action);
      return node;
    }
    async function operation(work, errorMessage) {
      if (busy) return;
      const ticket = generation, owner = getActor();
      busy = true; render();
      try { await work(ticket, owner); }
      catch (_) {
        if (ticket === generation && owner === getActor()) {
          invalidate(); status(T(errorMessage), "error");
        }
      } finally {
        if (ticket === generation) {
          if (owner !== getActor()) clear();
          else busy = false;
          render();
        }
      }
    }
    async function review() {
      if (!gate() || busy) return;
      invalidate(); status("");
      const retention = keep;
      await operation(async (ticket, owner) => {
        const result = await rpc("admin_preview_wipe_all", { p_keep_current_admin: retention });
        if (!current(ticket, owner) || retention !== keep) return;
        if (result?.can_wipe !== true || result.keep_current_admin !== retention ||
            typeof result.destination_state !== "string" || !result.destination_state ||
            !result.current_counts || typeof result.current_counts !== "object") throw Error("Invalid wipe review");
        preview = result;
      }, "The wipe review could not be prepared. Refresh and try again.");
    }
    async function prepare() {
      if (!gate() || busy || !preview) return;
      const checked = preview, retention = keep;
      receipt = null; status("");
      await operation(async (ticket, owner) => {
        const result = await rpc("admin_prepare_wipe_all", {
          p_keep_current_admin: retention, p_expected_state: checked.destination_state,
        });
        const stillCurrent = () => current(ticket, owner) && retention === keep && preview === checked;
        if (!stillCurrent()) return;
        if (!UUID.test(result?.token || "") || result.keep_current_admin !== retention ||
            result.destination_state !== checked.destination_state || expiry(result.expires_at) <= Date.now() ||
            !result.safety_backup || typeof downloadSafetyBackup !== "function") throw Error("Invalid wipe preparation");
        const downloaded = await downloadSafetyBackup(result.safety_backup, stillCurrent);
        if (!stillCurrent()) return;
        if (downloaded === false) throw Error("Safety backup was not downloaded");
        if (expiry(result.expires_at) <= Date.now()) throw Error("Expired wipe preparation");
        receipt = { token: result.token, expiresAt: result.expires_at, keep: retention };
        status(T("Safety backup downloaded. Store it privately before wiping application data."), "saved");
      }, "The safety backup could not be downloaded. Review the current data and prepare again.");
    }
    function ready() {
      return gate() && !busy && receipt && receipt.keep === keep && expiry(receipt.expiresAt) > Date.now();
    }
    async function wipe() {
      if (!ready()) return;
      const prepared = receipt, retention = keep;
      await operation(async (ticket, owner) => {
        const trigger = R.byId("databaseWipeAll");
        if (!trigger || !await confirm(trigger)) return;
        if (!current(ticket, owner) || receipt !== prepared || retention !== keep || expiry(prepared.expiresAt) <= Date.now()) return;
        const result = await rpc("admin_wipe_all", {
          p_keep_current_admin: retention, p_confirmation: "WIPE", p_safety_token: prepared.token,
        });
        if (ticket !== generation || owner !== getActor()) return;
        if (result?.application_data_cleared !== true || result.current_admin_retained !== retention || result.sign_out_required !== !retention)
          throw Error("Uncertain wipe result");
        cleared = true; invalidate();
        status(T("Application data cleared. The event is unpublished."), "saved");
        onMessage?.(message, "success");
        if (retention) {
          try {
            if (!await reload()) status(T("Application data cleared. Refresh the page before continuing."), "saved");
          } catch (_) { status(T("Application data cleared. Refresh the page before continuing."), "saved"); }
        } else {
          try {
            if (await signOut() === false) status(T("Application data cleared. Sign out to finish."), "saved");
          } catch (_) { status(T("Application data cleared. Sign out to finish."), "saved"); }
        }
      }, "The wipe could not be confirmed. Review the current data and prepare again before retrying.");
      if (ready()) R.byId("databaseWipeAll")?.focus({ preventScroll: true });
    }
    function render() {
      sync(); showTab(); connection?.render();
      const box = host();
      if (!box) return;
      box.hidden = !allowed();
      box.replaceChildren();
      if (box.hidden) return;
      box.setAttribute("aria-busy", String(busy));
      box.append(R.dom("h2", {}, T("Wipe all")),
        R.dom("p", {}, T("Permanently clears application data, private pictures, invitation links, replies, food commitments, delivery history and application administrator access.")),
        R.dom("p", { class: "micro" }, T("Supabase Auth accounts and passwords, database schema and connection settings are retained.")));
      const statusNode = R.dom("p", { id: "databaseWipeStatus", class: "form-feedback micro" }, message);
      statusNode.setAttribute("role", "status");
      statusNode.setAttribute("aria-live", "polite");
      statusNode.dataset.state = messageKind;
      if (cleared) { box.append(statusNode); return; }
      if (getStore().settings?.is_published !== false)
        box.append(R.dom("p", { class: "notice" }, T("Unpublish the event before preparing a wipe.")));
      const label = R.dom("label", { class: "checkbox-label" }), retain = R.dom("input", {
        id: "databaseKeepAdmin", type: "checkbox", disabled: busy || !gate(),
      });
      retain.checked = keep;
      retain.addEventListener("change", () => {
        if (busy || !gate()) return;
        keep = retain.checked; generation++; invalidate(); status(""); render();
        R.byId("databaseKeepAdmin")?.focus();
      });
      label.append(retain, document.createTextNode(T("Retain current administrator")));
      box.append(label,
        R.dom("p", { class: "micro" }, T(keep ? "Keeps only your current administrator access to this application." :
          "If unchecked, application administrator access is removed and you will be signed out. First-administrator setup will be required.")),
        button("Review wipe", "databasePreviewWipe", review, busy || !gate()));
      if (preview) {
        const reviewBox = R.dom("section", { id: "databaseWipePreview" });
        reviewBox.append(R.dom("h3", {}, preview.event_name || T("Current event")),
          R.dom("p", { class: "micro" }, T("Review the current data and download the safety backup before continuing.")));
        const counts = preview.current_counts, rows = R.dom("dl", { class: "record-read-grid" });
        for (const [caption, value] of [
          ["Households", count(counts, "households")], ["Guests", count(counts, "guests")],
          ["Delivery drafts and records", count(counts, "invitation_send_queue") + count(counts, "invitation_deliveries")],
          ["RSVP submissions", count(counts, "rsvp_submissions")], ["Food commitments", count(counts, "food_claims")],
          ["Administrators", count(counts, "admins")],
        ]) rows.append(R.dom("dt", {}, T(caption)), R.dom("dd", {}, String(value)));
        reviewBox.append(rows, button("Download safety backup", "databasePrepareWipe", prepare, busy || !gate()));
        box.append(reviewBox);
      }
      if (receipt) {
        box.append(R.dom("p", { class: "micro" }, T("Wipe preparation expires: {time}", { time: adminTime(receipt.expiresAt) })),
          button("Wipe all", "databaseWipeAll", wipe, !ready(), true));
      }
      box.append(statusNode);
    }
    return { render, clear };
  }
  window.RSVP_ADMIN_DATABASE = Object.freeze({ create });
})();
