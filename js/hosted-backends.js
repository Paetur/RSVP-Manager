(async function () {
  "use strict";
  const locale = window.RSVP_I18N;
  if (locale?.setLanguage) await locale.setLanguage(locale.language, false);
  const R = window.RSVP;
  const T = (text, params) => window.RSVP_I18N?.t(text, params) || text;
  const byId = R.byId;
  const origin = R.pagesManagementOrigin();
  const prefix = "rsvp-pages-management:" + location.pathname + ":" + origin + ":";
  const codePattern = /^[A-Za-z0-9_-]{43}$/;
  const login = byId("hostedBackendsLogin"), controls = byId("hostedBackendsControls");
  const auth = byId("hostedBackendsSignIn"), errorNode = byId("hostedBackendsError");
  const statusNode = byId("hostedBackendsStatus"), runLink = byId("hostedBackendRun");
  const picker = byId("hostedProfilePicker"), form = byId("hostedProfileForm");
  const add = byId("hostedProfileAdd"), edit = byId("hostedProfileEdit"), copy = byId("hostedProfileCopy");
  const save = byId("hostedProfileSave"), cancel = byId("hostedProfileCancel");
  const test = byId("hostedProfileTest"), download = byId("hostedProfileDownload");
  const deploy = byId("hostedProfileDeploy"), remove = byId("hostedProfileDelete");
  const restore = byId("hostedBackendRollback"), refresh = byId("hostedBackendsRefresh");
  const signOut = byId("hostedBackendsSignOut"), review = byId("hostedBackendReview");
  const confirm = byId("hostedBackendConfirm"), reviewCancel = byId("hostedBackendReviewCancel");
  const fields = [form.elements.profileName, form.elements.profileUrl, form.elements.profileKey];
  const [nameField, urlField, keyField] = fields;

  let token = read("token"), registry = null, selected = "", editing = null;
  let action = "", tested = null, busy = false, testTimer;

  function read(key) {
    try { return sessionStorage.getItem(prefix + key) || ""; } catch (_) { return ""; }
  }
  function store(key, value) {
    if (value) sessionStorage.setItem(prefix + key, value);
    else sessionStorage.removeItem(prefix + key);
  }
  function rememberToken(value) {
    token = value;
    try { store("token", value); } catch (_) {}
  }
  const encode = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const sameConnection = (a, b) => !!a && !!b && a.url === b.url && a.key === b.key;
  const title = profile => profile?.url ? profile.name + " · " + profile.url : T("Database not configured");
  const profile = () => registry?.profiles.find(item => item.id === selected) ||
    (registry?.active?.id === selected ? registry?.active : null);
  const hasSavedProfile = () => registry?.profiles.some(item => item.id === selected);

  function show(text = "", params = {}, failure = false) {
    errorNode.textContent = failure ? T(text, params) : "";
    statusNode.textContent = !failure && text ? T(text, params) : "";
    errorNode.hidden = !errorNode.textContent;
    statusNode.hidden = !statusNode.textContent;
  }
  function setRunLink(value) {
    try {
      const url = new URL(value);
      if (url.origin !== "https://github.com" || !/^\/[^/]+\/[^/]+\/actions\/(runs\/\d+|workflows\/[^/]+)$/.test(url.pathname)) throw new Error();
      runLink.href = url.href;
      runLink.hidden = false;
    } catch (_) {
      runLink.hidden = true;
      runLink.removeAttribute("href");
    }
  }
  function fill(record) {
    nameField.value = record?.name || "";
    urlField.value = record?.url || "";
    keyField.value = record?.key || "";
  }
  function clearTest() {
    clearTimeout(testTimer);
    tested = null;
  }
  function select(id) {
    selected = id;
    editing = action = "";
    clearTest();
    fill(profile());
  }
  function entries() {
    const records = registry.profiles;
    if (!registry.active?.url || records.some(item => item.id === registry.active.id)) return records;
    return [registry.active, ...records];
  }
  function setRegistry(state, id = selected) {
    if (!Array.isArray(state.profiles) || typeof state.revision !== "string") throw new Error();
    registry = state;
    const records = entries();
    const active = records.find(item => item.id === state.active?.id);
    selected = records.some(item => item.id === id) ? id : active?.id || records[0]?.id || "";
    editing = action = "";
    fill(profile());
  }
  function render() {
    login.hidden = !origin || !!token;
    auth.disabled = busy;
    controls.hidden = !token;
    if (!token) return;
    const ready = !!registry;
    const record = profile();
    const draft = !!editing;
    const blocked = busy || !!action;
    if (ready) {
      const records = entries();
      const options = records.map(item => new Option(item.name, item.id));
      if (editing === "new") options.push(new Option(T("Add backend profile"), "new"));
      if (!options.length) options.push(new Option(T("No saved backend profiles."), ""));
      picker.replaceChildren(...options);
      picker.value = editing === "new" ? "new" : selected;
      byId("hostedBackendActive").textContent = title(registry.active);
      byId("hostedBackendPreviousLabel").hidden = byId("hostedBackendPrevious").hidden = !registry.previous;
      byId("hostedBackendPrevious").textContent = registry.previous ? title(registry.previous) : "";
      byId("hostedGitHubAccount").textContent = registry.account?.login ?
        T("Signed in as {account}", { account: registry.account.login }) : "";
    }
    picker.disabled = blocked || draft || !ready || !entries().length;
    add.disabled = blocked || draft || !ready;
    form.hidden = !record && !draft;
    for (const field of fields) {
      field.readOnly = !draft;
      field.disabled = blocked;
    }
    edit.hidden = draft || !hasSavedProfile();
    copy.hidden = draft || !record || hasSavedProfile();
    save.hidden = cancel.hidden = !draft;
    remove.hidden = draft || !hasSavedProfile();
    deploy.hidden = draft || !hasSavedProfile() || sameConnection(record, registry?.active);
    deploy.disabled = blocked || !!registry?.pending || !sameConnection(record, tested);
    test.disabled = download.disabled = edit.disabled = copy.disabled = save.disabled = cancel.disabled = remove.disabled = blocked;
    restore.hidden = !registry?.previous;
    restore.disabled = blocked || draft || !!registry?.pending;
    review.hidden = !action;
    if (action) {
      const text = action === "deploy" ? "Deploy {name} to the hosted website?" :
        action === "rollback" ? "Restore the previous hosted connection?" : "Permanently delete {name}?";
      byId("hostedBackendReviewTitle").textContent = T(action === "delete" ? "Confirm deletion" : "Review deployment");
      byId("hostedBackendReviewText").textContent = T(text, { name: record?.name });
      confirm.textContent = T(action === "delete" ? "Delete" :
        action === "rollback" ? "Restore previous connection" : "Deploy to GitHub Pages");
    }
    reviewCancel.disabled = confirm.disabled = refresh.disabled = signOut.disabled = busy;
  }

  async function request(path, method = "GET", data) {
    const response = await fetch(origin + path, {
      method,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
      headers: {
        ...(token && { Authorization: "Bearer " + token }),
        ...(data !== undefined && { "Content-Type": "application/json" }),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (response.status === 204) return null;
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw Object.assign(new Error(), {
      code: result?.error, status: response.status,
    });
    return result;
  }
  async function perform(work, fallback) {
    if (busy) return;
    busy = true;
    show();
    render();
    let focus;
    try {
      focus = await work();
    } catch (error) {
      const messages = {
        forbidden: "GitHub repository administrator access is required.",
        stale_state: "The profiles changed. Refresh before trying again.",
        duplicate_profile: "A backend profile with this name or URL already exists.",
        no_previous: "The previous backend is unavailable.",
        deployment_pending: "A deployment is in progress. Refresh to check its status.",
        hosted_origin: "The hosted site could not reach Auth or the RSVP Edge Functions. Check the website origin and try again.",
      };
      if (error.status === 401 || error.code === "forbidden") {
        rememberToken("");
        registry = null;
        focus = auth;
      }
      show(Object.hasOwn(messages, error.code) ? messages[error.code] :
        error.status === 401 ? "Sign in with GitHub again." : fallback, {}, true);
    } finally {
      busy = false;
      render();
      focus?.focus();
    }
  }

  function candidate() {
    if (!urlField.reportValidity() || !keyField.reportValidity()) return null;
    const raw = urlField.value.trim();
    if (!/^https:\/\/[^/?#\\\s]+\/?$/i.test(raw)) {
      show("Use only the Supabase project URL, with no credentials or query string.", {}, true);
      urlField.focus();
      return null;
    }
    try {
      return { name: nameField.value.trim(), url: R.normalizeUrl(raw), key: R.validateKey(keyField.value) };
    } catch (error) {
      errorNode.textContent = error.message;
      errorNode.hidden = false;
      statusNode.hidden = true;
      return null;
    }
  }
  async function checkConnection(target) {
    const headers = { apikey: target.key };
    if (target.key.split(".").length === 3) headers.Authorization = "Bearer " + target.key;
    const requestOptions = {
      credentials: "omit", redirect: "error",
      cache: "no-store", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(10000),
    };
    const response = await fetch(target.url + "/rest/v1/rpc/get_setup_status", {
      ...requestOptions, method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}",
    });
    const result = response.ok ? await response.json() : null;
    if (typeof result?.initialized !== "boolean" || !/^\d{14}$/.test(result.schema_version)) throw new Error();
    if (!result.initialized && result.setup_locked !== true) return false;
    try {
      // A visible 405 on a simple HEAD checks the functions' CORS policy without invoking their POST handlers.
      const [auth, ...functions] = await Promise.all([
        fetch(target.url + "/auth/v1/settings", { ...requestOptions, headers }),
        ...["guest-gateway", "admin-invitations"].map(name =>
          fetch(target.url + "/functions/v1/" + name, { ...requestOptions, method: "HEAD" })),
      ]);
      if (!auth.ok || functions.some(reply => reply.status !== 405)) throw new Error();
    } catch (_) {
      throw Object.assign(new Error(), { code: "hosted_origin" });
    }
    return true;
  }
  function startEdit(mode, record) {
    fill(record);
    editing = mode;
    show();
    render();
    nameField.focus();
  }
  function openReview(next) {
    action = next;
    render();
    reviewCancel.focus();
  }

  auth.addEventListener("click", () => void perform(async () => {
    const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    store("verifier", verifier);
    location.assign(origin + "/auth/github?challenge=" + challenge);
  }, "Could not start GitHub sign-in. Try again."));
  picker.addEventListener("change", () => {
    select(picker.value);
    show();
    render();
  });
  add.addEventListener("click", () => startEdit("new", null));
  copy.addEventListener("click", () => startEdit("new", profile()));
  edit.addEventListener("click", () => startEdit("edit", profile()));
  cancel.addEventListener("click", () => {
    select(selected);
    show();
    render();
    (edit.hidden ? add : edit).focus();
  });
  form.addEventListener("input", () => { clearTest(); show(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!editing || save.disabled) return;
    nameField.value = nameField.value.trim();
    if (!nameField.reportValidity()) return;
    const target = candidate();
    if (!target) return;
    void perform(async () => {
      const creating = editing === "new";
      const body = { profile: target, revision: registry.revision };
      const next = await request(creating ? "/api/profiles" : "/api/profiles/" + encodeURIComponent(selected),
        creating ? "POST" : "PUT", body);
      const id = creating ? next.profiles.find(item => sameConnection(item, target))?.id : selected;
      setRegistry(next, id);
      show(creating ? "Backend profile added." : "Backend profile saved.");
      return edit;
    }, "Could not save the backend profile. Try again.");
  });
  test.addEventListener("click", () => {
    const target = candidate();
    if (!target) return;
    clearTest();
    void perform(async () => {
      show("Testing database connection…");
      if (await checkConnection(target)) {
        tested = target;
        testTimer = setTimeout(() => { clearTest(); render(); }, 5 * 60 * 1000);
        show("Connection and Edge Functions verified.");
      } else {
        show("Finish RSVP setup on this backend before deploying.");
      }
      return test;
    }, "Could not verify the database connection. Try again.");
  });
  download.addEventListener("click", () => {
    const target = candidate();
    if (target) R.dl("config.js", R.configSource({ supabaseUrl: target.url, supabaseKey: target.key }));
  });
  deploy.addEventListener("click", () => openReview("deploy"));
  restore.addEventListener("click", () => openReview("rollback"));
  remove.addEventListener("click", () => openReview("delete"));
  reviewCancel.addEventListener("click", () => {
    const opener = action === "deploy" ? deploy : action === "rollback" ? restore : remove;
    action = "";
    render();
    opener.focus();
  });
  confirm.addEventListener("click", () => {
    const choice = action;
    if (!choice) return;
    if (choice === "deploy" && !sameConnection(profile(), tested)) {
      action = "";
      show("Test the backend again before deploying.", {}, true);
      render();
      test.focus();
      return;
    }
    void perform(async () => {
      const revision = registry.revision;
      if (choice === "delete") {
        setRegistry(await request("/api/profiles/" + encodeURIComponent(selected), "DELETE", { revision }));
        show("Record deleted.");
        return entries().length ? picker : add;
      }
      const { runUrl } = await request("/api/deploy", "POST", choice === "rollback"
        ? { rollback: true, revision } : { profileId: selected, revision });
      action = "";
      registry.pending = true;
      clearTest();
      setRunLink(runUrl);
      show("Deployment requested. Follow its progress on GitHub.");
      return runLink.hidden ? refresh : runLink;
    }, choice === "delete" ? "Could not delete the backend profile. Try again." : "Could not start the deployment. Try again.");
  });
  refresh.addEventListener("click", () => void perform(async () => {
    setRegistry(await request("/api/profiles"));
    clearTest();
    if (registry.pending) show("A deployment is in progress. Refresh to check its status.");
  }, "Could not load backend profiles."));
  signOut.addEventListener("click", () => void perform(async () => {
    try {
      await request("/auth/logout", "POST");
    } finally {
      rememberToken("");
      registry = null;
      select("");
      setRunLink("");
    }
    return auth;
  }, "Could not end the GitHub session. Try again."));

  const fragment = new URLSearchParams(location.hash.slice(1));
  const code = fragment.get("code");
  if (code !== null || fragment.has("error")) history.replaceState(null, "", location.pathname + location.search);
  if (!origin) {
    show("Hosted backend management is unavailable.", {}, true);
  } else if (code !== null) {
    void perform(async () => {
      const verifier = read("verifier");
      store("verifier", "");
      rememberToken("");
      if (!codePattern.test(code) || !codePattern.test(verifier)) throw new Error();
      const session = await request("/auth/session", "POST", { code, verifier });
      if (typeof session.token !== "string" || !session.token) throw new Error();
      rememberToken(session.token);
      setRegistry(await request("/api/profiles"));
      return refresh;
    }, "Could not sign in with GitHub. Try again.");
  } else if (fragment.has("error")) {
    rememberToken("");
    show("Could not sign in with GitHub. Try again.", {}, true);
  } else if (token) {
    void perform(async () => { setRegistry(await request("/api/profiles")); }, "Could not load backend profiles.");
  }
  render();
})();
