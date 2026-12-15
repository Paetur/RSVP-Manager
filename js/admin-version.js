// The header identifies the deployed website without blocking sign-in.
(async function () {
  "use strict";
  const label = document.getElementById("adminVersion");
  const R = window.RSVP;
  if (!label || !R) return;
  const T = text => window.RSVP_I18N?.t(text) || text;
  const metadataUrl = new URL("version.json", R.siteRoot);

  function showBuild(trigger, { build, devHash, sourceCommit, buildHistoryURL }) {
    const popups = window.RSVP_POPUPS;
    if (!popups || popups.get("admin-build")) return;
    const dialog = popups.create("admin-build", { class: "admin-build-dialog" }, trigger);
    const title = R.dom("h2", { id: "adminBuildTitle" }, T("Development build"));
    dialog.setAttribute("aria-labelledby", title.id);

    const input = R.dom("input", { id: "adminBuildId", type: "text", value: build });
    input.readOnly = true;
    const id = R.dom("label", { class: "admin-build-id" }, T("Deployment ID"));
    id.htmlFor = input.id;
    id.append(input);
    const details = R.dom("dl", { class: "admin-build-details" });
    function addDetail(name, value) {
      const description = R.dom("dd");
      description.append(R.dom("code", {}, value));
      details.append(R.dom("dt", {}, T(name)), description);
    }
    addDetail("Website hash", devHash);
    if (typeof sourceCommit === "string" && /^[a-f0-9]{40}$/.test(sourceCommit)) {
      addDetail("Git base", sourceCommit);
    }

    const status = R.dom("p", { class: "form-feedback" });
    status.setAttribute("role", "status");
    const copy = R.dom("button", { type: "button", class: "btn" }, T("Copy deployment ID"));
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(build);
        status.textContent = T("Copied");
      } catch (_) {
        input.select();
        status.textContent = T("Copy the selected deployment ID.");
      }
    });
    const close = R.dom("button", { type: "button", class: "btn secondary" }, T("Close"));
    close.addEventListener("click", () => dialog.close());
    const actions = R.dom("div", { class: "form-actions" });
    actions.append(copy, close);
    dialog.append(title, id, details, actions, status);
    dialog.openInline();

    if (buildHistoryURL === "/rsvp-overview/") {
      const history = new URL(buildHistoryURL, metadataUrl);
      // The Funnel serves the same version metadata. The Overview route is only on the LAN.
      fetch(history, { method: "HEAD", cache: "no-store", redirect: "error" }).then(response => {
        if (!response.ok || !dialog.open) return;
        history.hash = "build-" + devHash;
        const link = R.dom("a", { class: "btn secondary" }, T("Build history"));
        link.href = history.href;
        actions.insertBefore(link, close);
      }).catch(() => {});
    }
  }

  try {
    const response = await fetch(metadataUrl, { cache: "no-store" });
    if (!response.ok) return;
    const metadata = await response.json();
    const { version, build, devHash } = metadata;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(version)) return;
    if (typeof devHash === "string" && /^[a-f0-9]{64}$/.test(devHash) &&
        typeof build === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(build)) {
      const short = "Dev · " + devHash.slice(0, 8);
      label.textContent = short;
      label.href = metadataUrl.href;
      label.dataset.devBuild = "";
      label.setAttribute("aria-haspopup", "dialog");
      label.addEventListener("click", event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !window.RSVP_POPUPS) return;
        event.preventDefault();
        showBuild(label, metadata);
      });

      const phone = R.dom("button", { id: "adminDevVersionMobile", type: "button", class: "admin-dev-build-phone" }, short);
      phone.setAttribute("aria-haspopup", "dialog");
      phone.addEventListener("click", () => showBuild(phone, metadata));
      label.closest(".topbar-inner")?.append(phone);
    } else label.textContent = "v" + version;
    label.hidden = false;
  } catch (_) {
    // A plain source checkout can omit deployment metadata.
  }
})();
