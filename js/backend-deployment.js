(function () {
  "use strict";
  const byId = id => document.getElementById(id);
  const T = (text, params) => window.RSVP_I18N?.t(text, params) || text;
  const endpoint = "/backend-api/deployment";
  const handoff = "rsvp-local-backend-check";
  const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const login = byId("deploymentLogin");
  const controls = byId("deploymentControls");
  const errorNode = byId("deploymentError");
  const outcome = byId("deploymentOutcome");
  const trial = byId("deploymentTrial");
  const deadline = byId("deploymentDeadline");
  const acknowledge = byId("deploymentAcknowledge");
  const keep = byId("deploymentKeep");
  const trialRestore = byId("deploymentTrialRestore");
  const start = byId("deploymentStart");
  const refresh = byId("deploymentRefresh");
  const signOut = byId("deploymentSignOut");
  const restore = byId("deploymentRestore");
  const restoreReview = byId("deploymentRestoreReview");
  const restoreCancel = byId("deploymentRestoreCancel");
  const restoreConfirm = byId("deploymentRestoreConfirm");
  const openApp = trial.querySelector("a");

  const loadError = "Could not load the Local VM deployment.";
  const writeError = "Could not update the Local VM deployment. Refresh the status and try again.";
  const testAgain = "Test the backend again before deploying.";
  const messages = {
    confirmed: "Deployment confirmed.",
    "rolled-back": "The previous connection was restored.",
    expired: "The trial expired and the previous connection was restored.",
  };
  let client = null, token = "", status = null, review = null, checkId = "", errorText = "";
  let busy = false, restoring = false, clockOffset = 0, refreshAfter = 0;
  try { checkId = sessionStorage.getItem(handoff) || ""; } catch (_) {}
  if (!validId.test(checkId)) checkId = "";

  const now = () => Date.now() + clockOffset;
  const secondsLeft = value => Math.max(0, Math.ceil((Date.parse(value) - now()) / 1000));
  function dropCheck() {
    checkId = "";
    review = null;
    try { sessionStorage.removeItem(handoff); } catch (_) {}
  }

  function localFetch(input, options = {}) {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (location.protocol !== "https:" || url.origin !== location.origin) throw new Error();
    return fetch(input, {
      ...options, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      cache: "no-store", signal: options.signal || AbortSignal.timeout(12000),
    });
  }

  async function request(path, data) {
    const response = await localFetch(endpoint + path, {
      method: data === undefined ? "GET" : "POST",
      headers: {
        ...(token && { Authorization: "Bearer " + token }),
        ...(data !== undefined && { "Content-Type": "application/json" }),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw Object.assign(new Error(), {
      status: response.status, code: result?.code,
    });
    const date = Date.parse(response.headers.get("date"));
    if (Number.isFinite(date)) clockOffset = date - Date.now();
    return result;
  }

  function setStatus(next) {
    if (typeof next.activeUrl !== "string" || (next.pending && !Number.isFinite(Date.parse(next.pending.expiresAt))))
      throw new Error();
    if (next.pending?.id !== status?.pending?.id) acknowledge.checked = false;
    if (next.recovery?.id !== status?.recovery?.id) restoring = false;
    status = next;
  }

  function setRow(label, value, text) {
    byId(label).hidden = byId(value).hidden = !text;
    byId(value).textContent = text || "";
  }

  function renderDeadline() {
    if (!status?.pending) return;
    const left = secondsLeft(status.pending.expiresAt);
    const time = Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
    deadline.textContent = left ? T("Automatic rollback in {time}.", { time }) : T("Checking the rollback status…");
    keep.disabled = busy || !acknowledge.checked || !left;
    trialRestore.disabled = busy || !left;
  }

  function render() {
    errorNode.hidden = !errorText;
    errorNode.textContent = errorText ? T(errorText) : "";
    login.hidden = !client || !!status;
    controls.hidden = !status;
    for (const field of login.elements) field.disabled = busy;
    if (!status) return;

    const pending = status.pending;
    const recovery = pending ? null : status.recovery;
    const proposal = pending ? null : review;
    byId("deploymentActiveUrl").textContent = proposal?.currentUrl || status.activeUrl;
    setRow("deploymentProposedLabel", "deploymentProposedUrl", proposal?.targetUrl);
    setRow("deploymentPreviousLabel", "deploymentPreviousUrl", pending?.previousUrl || recovery?.previousUrl);
    const outcomeMessage = Object.hasOwn(messages, status.outcome) ? messages[status.outcome] : "";
    outcome.hidden = !!(pending || proposal) || !outcomeMessage;
    outcome.textContent = outcomeMessage ? T(outcomeMessage) : "";
    byId("deploymentInstructions").hidden = !!(pending || proposal || recovery || outcomeMessage || errorText);
    byId("deploymentReview").hidden = !proposal;
    trial.hidden = !pending;
    byId("deploymentRecovery").hidden = !recovery || !!proposal;
    start.disabled = busy || !proposal || !secondsLeft(proposal.expiresAt);
    acknowledge.disabled = busy;
    refresh.disabled = signOut.disabled = restore.disabled = restoreConfirm.disabled = restoreCancel.disabled = busy;
    restoreReview.hidden = !restoring;
    restore.setAttribute("aria-expanded", String(restoring));
    renderDeadline();
  }

  async function loadStatus() {
    setStatus(await request(""));
    if (status.pending) {
      dropCheck();
      return;
    }
    if (!checkId) return;
    try {
      const proposal = await request("/review", { checkId });
      if (typeof proposal.currentUrl !== "string" || typeof proposal.targetUrl !== "string" ||
          !Number.isFinite(Date.parse(proposal.expiresAt))) throw new Error();
      review = proposal;
    } catch (error) {
      if (error.code !== "deployment_check_expired" && error.status !== 404 && error.status !== 409) throw error;
      dropCheck();
      errorText = testAgain;
    }
  }

  async function perform(work, fallback) {
    if (busy) return;
    busy = true;
    errorText = "";
    render();
    let focus = null;
    try {
      focus = await work();
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        token = "";
        status = review = null;
        restoring = false;
        errorText = error.status === 403
          ? "A Full MacMini administrator account is required."
          : "Sign in again with a MacMini administrator account.";
      } else if (error.code === "deployment_check_expired") {
        dropCheck();
        errorText = testAgain;
      } else {
        errorText = fallback;
      }
    } finally {
      busy = false;
      render();
      focus?.focus();
    }
  }

  async function initialize() {
    try {
      const { authUrl, authKey } = await request("/access");
      const url = new URL(authUrl);
      if (url.href !== location.origin + "/") throw new Error();
      client = window.supabase.createClient(url.origin, window.RSVP.validateKey(authKey), {
        auth: {
          persistSession: false, autoRefreshToken: false, detectSessionInUrl: false,
          storageKey: "rsvp-local-deployment-auth",
        },
        global: { fetch: localFetch },
      });
    } catch (_) {
      errorText = "Local VM deployment is unavailable.";
    }
    render();
  }

  login.addEventListener("submit", event => {
    event.preventDefault();
    if (busy || !client) return;
    const { username, password } = login.elements;
    const credentials = { email: username.value.trim(), password: password.value };
    password.value = "";
    void perform(async () => {
      const { data, error } = await client.auth.signInWithPassword(credentials);
      token = data?.session?.access_token || "";
      if (error || !token) {
        errorText = "Could not sign in. Check your email and password.";
        return password;
      }
      await loadStatus();
      if (status.pending) return openApp;
      return review ? start : refresh;
    }, loadError);
  });
  signOut.addEventListener("click", () => void perform(async () => {
    token = "";
    status = review = null;
    restoring = false;
    await client.auth.signOut({ scope: "local" });
    return login.elements.username;
  }, loadError));
  refresh.addEventListener("click", () => void perform(loadStatus, loadError));
  start.addEventListener("click", () => {
    if (!review || start.disabled) return;
    void perform(async () => {
      setStatus(await request("/start", { checkId }));
      dropCheck();
      return openApp;
    }, writeError);
  });
  acknowledge.addEventListener("change", renderDeadline);
  keep.addEventListener("click", () => {
    if (!status?.pending || keep.disabled) return;
    void perform(async () => {
      setStatus(await request("/confirm", { id: status.pending.id }));
      return status.recovery ? restore : refresh;
    }, writeError);
  });
  function rollBack(id) {
    if (!id || busy) return;
    void perform(async () => {
      setStatus(await request("/rollback", { id }));
      restoring = false;
      return refresh;
    }, writeError);
  }
  trialRestore.addEventListener("click", () => rollBack(status?.pending?.id));
  restore.addEventListener("click", () => {
    restoring = !restoring;
    render();
    if (restoring) restoreCancel.focus();
  });
  restoreCancel.addEventListener("click", () => {
    restoring = false;
    render();
    restore.focus();
  });
  restoreConfirm.addEventListener("click", () => {
    if (restoring) rollBack(status?.recovery?.id);
  });

  function tick() {
    if (!busy && review && !secondsLeft(review.expiresAt)) {
      dropCheck();
      errorText = testAgain;
      render();
    }
    renderDeadline();
    if (!busy && status?.pending && !secondsLeft(status.pending.expiresAt) && now() >= refreshAfter) {
      refreshAfter = now() + 3000;
      void perform(loadStatus, loadError);
    }
  }
  setInterval(tick, 1000);
  document.addEventListener("visibilitychange", tick);
  document.addEventListener("rsvp:locale-ready", render);
  document.addEventListener("DOMContentLoaded", () => {
    window.RSVP_I18N?.setLanguage(window.RSVP_I18N.language, false);
    void initialize();
  });
})();
