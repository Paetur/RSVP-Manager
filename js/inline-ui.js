// Record-owned async decisions and inline editors.
(function () {
  "use strict";
  const T = (s) => window.RSVP_I18N?.t(s) || s;
  const panels = new Set();
  let confirmationId = 0;
  let suspended = false;
  let lastTrigger = null;
  document.addEventListener("click", event => {
    lastTrigger = event.target.closest?.("button,a,input,select");
    for (const dropdown of document.querySelectorAll("details.filter-choice[open]")) {
      if (!dropdown.contains(event.target)) dropdown.open = false;
    }
  }, true);
  const currentTrigger = () => document.activeElement && document.activeElement !== document.body ? document.activeElement : lastTrigger;
  function anchorFor(trigger) {
    const chain = [];
    for (let n = trigger; n && n !== document.body; n = n.parentElement) {
      for (const name of ["data-settings-card", "data-food-item-id", "data-household-id", "data-household-detail-key", "data-invite-household", "data-food-category-id", "data-form-key", "id"]) {
        if (n.hasAttribute?.(name)) chain.push([name, n.getAttribute(name)]);
      }
    }
    return chain;
  }
  function owner(trigger) {
    const record = trigger?.closest?.(".invitation-template,.food-expanded,.guest-food-choice,.household-expanded,.admin-member,.admin-management,.settings-card,.panel");
    const host = record || document.getElementById("adminApp") || document.querySelector("main") || document.body;
    return host.closest("form")?.parentElement || host;
  }
  function panel(attrs = {}, trigger = currentTrigger(), host = null) {
    const node = window.RSVP.dom("section", attrs);
    node.inlineAnchors = anchorFor(trigger);
    node.inlineTrigger = trigger;
    node.classList.add("inline-editor-panel");
    node.setAttribute("role", "region");
    node.openInline = () => {
      const target = host || owner(trigger);
      if (!target.isConnected) return node.close();
      if (target.tagName === "DETAILS") target.open = true;
      target.append(node);
      panels.add(node);
      node.setAttribute("open", "");
    };
    node.close = () => {
      node.dispatchEvent(new Event("close"));
      node.remove();
      panels.delete(node);
      setTimeout(() => {
        if (trigger?.isConnected && !trigger.disabled && trigger.getClientRects().length) trigger.focus({ preventScroll: true });
      }, 0);
    };
    node.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      const cancel = new Event("cancel", { cancelable: true });
      if (node.dispatchEvent(cancel)) node.close();
    });
    return node;
  }
  // A single set of shapes for compact row controls and labeled popup actions.
  const drawings = {
    save: "M5 12l4 4L19 6",
    edit: "m16 5 3 3 M4 20l4-1 12-12a2.1 2.1 0 0 0-3-3L5 16l-1 4Z",
    archive: "M3 3h18v4H3z M5 7v14h14V7 M10 11h4",
    restore: "M9 5L4 10l5 5 M4 10h10a6 6 0 0 1 6 6v3",
    delete: "M3 6h18 M8 6V4h8v2 M5 6l1 14h12l1-14 M10 10v6 M14 10v6",
    signOut: "M10 4H5v16h5 M9 12h12 M17 8l4 4-4 4",
  };
  function glyph(kind) {
    const ns = "http://www.w3.org/2000/svg";
    if (!Object.hasOwn(drawings, kind)) return null;
    const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", drawings[kind]);
    svg.append(path);
    return svg;
  }
  function markAction(node, kind) {
    const existing = node.querySelector(":scope > svg.action-mark");
    if (existing && node.dataset.uiAction === kind) return node;
    existing?.remove();
    const icon = glyph(kind);
    if (!icon) return node;
    icon.classList.add("action-mark");
    node.dataset.uiAction = kind;
    if (kind === "delete") node.classList.add("delete-action", "danger");
    node.prepend(icon);
    return node;
  }
  function confirmIcon(action) {
    if (["Delete", "Delete category", "Delete template", "Remove permanently", "Wipe all"].includes(action)) return "delete";
    if (["Restore", "Restore backup", "Restore this installation", "Restart planning", "Discard changes", "Discard and continue"].includes(action)) return "restore";
    if (action === "Archive") return "archive";
    if (["Revoke session", "Revoke other sessions", "Revoke batch", "Disconnect Google Drive"].includes(action)) return "signOut";
    return "save";
  }
  function confirm(message, { action = "Confirm", trigger = currentTrigger(), host, onSave,
    cancelAction = onSave ? "Stay here" : "Cancel", title, icon = confirmIcon(action), label = title || T(action) } = {}) {
    const R = window.RSVP, modal = Boolean(document.getElementById("adminApp"));
    if (modal && document.querySelector("dialog.admin-confirmation[open]")) return Promise.resolve(false);
    return new Promise((resolve) => {
      const target = host || trigger?.closest?.(".form-actions") || owner(trigger);
      const view = modal
        ? window.RSVP_POPUPS.create(`confirm:${++confirmationId}`, { class: "inline-confirmation admin-confirmation" }, trigger)
        : panel({ class: "inline-confirmation" }, trigger, target);
      view.setAttribute("aria-label", label);
      const actions = R.dom("div", { class: "form-actions" }),
        apply = markAction(R.dom("button", { type: "button", class: onSave ? "btn secondary" : "btn" }, T(action)), icon),
        cancel = R.dom("button", { type: "button", class: "btn secondary" }, T(cancelAction));
      apply.dataset.inlineConfirm = "true";
      let settled = false, saving = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        observer.disconnect();
        view.close();
        resolve(value);
      };
      const observer = new MutationObserver(() => { if (!view.isConnected && !saving && !suspended) finish(false); });
      if (title) view.append(R.dom("h2", {}, title));
      const detail = R.dom("p", { id: "confirmation-detail-" + confirmationId }, message);
      view.setAttribute("aria-describedby", detail.id);
      view.append(detail, actions);
      if (onSave) actions.append(apply, cancel);
      else actions.append(cancel, apply);
      if (onSave) {
        const save = R.dom("button", { type: "button", class: "btn" }, T("Save and continue"));
        const feedback = R.dom("p", { class: "form-feedback", role: "status" });
        feedback.dataset.state = "error";
        save.addEventListener("click", async () => {
          save.disabled = apply.disabled = cancel.disabled = true;
          feedback.textContent = "";
          view.setAttribute("aria-busy", "true");
          saving = true;
          try {
            if (await onSave()) finish(true);
            else feedback.textContent = T("Failed");
          } catch (_) {
            feedback.textContent = T("Failed");
          } finally {
            saving = false;
            view.removeAttribute("aria-busy");
            save.disabled = apply.disabled = cancel.disabled = false;
            if (!view.isConnected) finish(false);
          }
        });
        actions.append(markAction(save, "save"));
        if (modal) view.append(feedback);
      }
      apply.addEventListener("click", () => finish(true));
      cancel.addEventListener("click", () => finish(false));
      view.addEventListener("close", () => finish(false));
      if (modal) {
        if (!target.isConnected) { finish(false); return; }
        cancel.autofocus = true;
        view.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
        target.append(view);
      }
      view.openInline();
      if (settled) return;
      observer.observe(document.body, { childList: true, subtree: true });
      cancel.focus({ preventScroll: true });
      // The decision must stay visible when its trigger is at the viewport edge.
      if (!modal) view.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }
  function confirmDelete(name, { action = "Delete", trigger, host, detail } = {}) {
    return confirm(detail || T("This action cannot be undone."), {
      title: window.RSVP_I18N.t("Delete “{name}”?", { name }), action, trigger, host, icon: "delete",
    });
  }
  function confirmIrreversible(trigger, action = "Wipe all", name = "") {
    const title = T(action) + (name ? " · " + name : "");
    return confirm(T("This action cannot be undone."), {
      trigger, action, title, icon: action === "Wipe all" ? "delete" : "restore",
    });
  }
  async function saveForms(forms) {
    for (let form of forms) {
      if (!form.isConnected) {
        const key = form.dataset.formKey || form.id;
        form = [...document.querySelectorAll("form")].find(f => (f.dataset.formKey || f.id) === key);
        if (!form) continue;
      }
      const save = form.querySelector('button[type="submit"]:not(:disabled)');
      if (!save) continue;
      if (!form.reportValidity()) return false;
      form.requestSubmit(save);
      await new Promise((resolve) => {
        const done = () => !form.isConnected || form.getAttribute("aria-busy") !== "true";
        const observer = new MutationObserver(() => { if (done()) { observer.disconnect(); resolve(); } });
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-busy"] });
        queueMicrotask(() => { if (done()) { observer.disconnect(); resolve(); } });
      });
      if (form.querySelector('.form-feedback[data-state="error"]')) return false;
    }
    return true;
  }
  function suspend() {
    suspended = true;
    const current = [...panels].filter(p => p.isConnected && !p.parentElement.closest(".inline-editor-panel"));
    const fragment = document.createDocumentFragment();
    for (const panel of current) fragment.append(panel);
    return () => {
      for (const panel of current) {
        let target;
        for (const [name, value] of panel.inlineAnchors) {
          target = [...document.querySelectorAll("[" + name + "]")].find(n => n.getAttribute(name) === value && !n.closest(".inline-editor-panel"));
          if (target) break;
        }
        if (!target) { panel.close(); continue; }
        const host = owner(target);
        if (host.tagName === "DETAILS") host.open = true;
        host.append(panel);
      }
      suspended = false;
    };
  }
  let languageTabsId = 0;
  function languages(host) {
    const rows = [...host.querySelectorAll("[data-language-code]")];
    if (rows.length < 2) return;
    const R = window.RSVP, nav = R.dom("nav", { class: "tab-bar inline-language-tabs" });
    nav.setAttribute("role", "tablist");
    nav.setAttribute("aria-label", T("Languages"));
    const prefix = "inline-language-" + ++languageTabsId;
    function select(code) {
      rows.forEach(row => row.classList.toggle("hidden", row.dataset.languageCode !== code));
      for (const button of nav.children) button.setAttribute("aria-selected", String(button.dataset.inlineLanguageCode === code));
    }
    for (const [index, row] of rows.entries()) {
      const code = row.dataset.languageCode;
      row.id = prefix + "-" + index;
      const button = R.dom("button", { type: "button" }, row.querySelector("strong")?.textContent || code.toUpperCase());
      button.dataset.inlineLanguageCode = code;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", row.id);
      button.addEventListener("click", () => select(code));
      nav.append(button);
    }
    host.prepend(nav);
    select(rows.find(row => row.dataset.languageCode === window.RSVP_I18N?.language)?.dataset.languageCode || rows[0].dataset.languageCode);
  }
  function multiChoice({ R, T, label, options, selected, onChange, disabled = false, group, className = "", beforeOptions }) {
    const classes = ["template-choice", "filter-choice", className].filter(Boolean).join(" ");
    const dropdown = R.dom("details", { class: classes, ...(group ? { name: group } : {}) });
    const summary = R.dom("summary");
    const caption = R.dom("span", { class: "filter-choice-label" }, T(label));
    const selection = R.dom("span", { class: "filter-choice-selection template-choice-values" });
    const menu = R.dom("div", { class: "template-choice-menu" });
    if (beforeOptions) menu.append(beforeOptions);
    const controls = options.map(([key, name]) => {
      const button = R.dom("button", { type: "button", disabled }, T(name));
      button.dataset.value = key;
      button.setAttribute("aria-label", button.textContent);
      button.addEventListener("click", () => {
        if (!selected.delete(key)) selected.add(key);
        update();
        onChange(key);
      });
      menu.append(button);
      return [key, button];
    });
    function update() {
      const names = [];
      for (const [key, button] of controls) {
        const active = selected.has(key);
        button.setAttribute("aria-pressed", String(active));
        if (active) names.push(button.textContent);
      }
      const preview = names.length === 0 ? [T("None selected")] : names.length === controls.length ? [T("All")] : names;
      selection.replaceChildren(...preview.map(name => R.dom("span", { class: "template-choice-pill" }, name)));
    }
    dropdown.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !dropdown.open) return;
      event.preventDefault();
      event.stopPropagation();
      dropdown.open = false;
      summary.focus();
    });
    summary.append(caption, selection);
    dropdown.append(summary, menu);
    update();
    return dropdown;
  }
  window.RSVP_INLINE = { panel, glyph, markAction, confirm, confirmDelete, confirmIrreversible, saveForms, suspend, languages, multiChoice };
})();

// Transient record popups live outside rerendered cards. Native dialog provides
// keyboard containment; each logical record owns at most one open instance.
(function () {
  "use strict";
  const open = new Map();
  document.addEventListener("rsvp:admin-access-lost", () => { for (const dialog of open.values()) dialog.close(); });
  window.RSVP_POPUPS = {
    get: key => open.get(key),
    reconcile(can) {
      for (const [key, dialog] of open) {
        const section = dialog.dataset.assignmentSection, foodAccess = dialog.dataset.foodAccess;
        if ((section && (!can("venues", "edit") || !can(section, "edit"))) ||
            (dialog.dataset.taskAccess && (!can("other", dialog.dataset.taskAccess) ||
              (dialog.dataset.taskVenues && !can("venues")))) ||
            (foodAccess && !can("food", foodAccess)) ||
            (dialog.dataset.requiresHouseholdsView === "true" && !can("households"))) {
          dialog.close();
          continue;
        }
        if ((key.startsWith("food-") && dialog.dataset.permissionEdit === "true" && !can("languages", "edit")) || ((key.startsWith("invitation-delivery:") || key.startsWith("template-choice:")) && !can("invites", "edit"))) dialog.close();
      }
    },
    create(key, attrs = {}, trigger = document.activeElement) {
      const existing = open.get(key);
      if (existing) { existing.querySelector("input,button,select,textarea")?.focus(); return existing; }
      const R = window.RSVP, dialog = R.dom("dialog", attrs);
      dialog.classList.add("record-popup");
      dialog.dataset.popupKey = key;
      open.set(key, dialog);
      const nativeClose = dialog.close.bind(dialog);
      dialog.close = () => {
        if (dialog.open) nativeClose();
        else dialog.dispatchEvent(new Event("close"));
      };
      dialog.openInline = () => {
        if (!dialog.isConnected) document.body.append(dialog);
        if (!dialog.open) dialog.showModal();
      };
      dialog.addEventListener("close", () => {
        open.delete(key); dialog.remove();
        if (trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
      }, { once: true });
      dialog.addEventListener("cancel", event => {
        if (dialog.querySelector('[aria-busy="true"], .inline-confirmation[open]')) { event.preventDefault(); return; }
        const forms = [...dialog.querySelectorAll("form")];
        if (forms.some(f => f.dataset.dirty === "true" || window.RSVP_I18N?.isDirty?.(f))) {
          event.preventDefault();
          const I = window.RSVP_I18N, name = dialog.dataset.discardName;
          window.RSVP_INLINE.confirm(I.t(name ? "The saved task will stay as it was." : "Discard unsaved changes?"), {
            title: name ? I.t("Discard changes to “{name}”?", { name }) : undefined,
            trigger: dialog.querySelector("button"), host: dialog, action: "Discard changes",
          }).then(yes => { if (yes) dialog.close(); });
        }
      });
      return dialog;
    },
  };
})();

// Static and dynamically rendered form buttons share translated labels. Keep
// record-specific verbs intact and never replace an icon-only toolbar control.
(function () {
  "use strict";
  const selector = "button.btn, a.btn, button.danger";
  function decorate(button) {
    const I = window.RSVP_I18N;
    if (!I || button.hasAttribute("data-icon-only") || button.querySelector("svg")) return;
    const text = button.textContent.trim();
    if (!text) return;
    const match = key => text === key || text === I.t(key);
    if (button.dataset.deleteLabel || match("Delete") || text.startsWith(I.t("Delete") + " "))
      window.RSVP_INLINE.markAction(button, "delete");
    else if (match("Save") || match("Save profile")) window.RSVP_INLINE.markAction(button, "save");
    else if (match("Archive")) window.RSVP_INLINE.markAction(button, "archive");
    else if (match("Restore")) window.RSVP_INLINE.markAction(button, "restore");
  }
  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll(selector).forEach(decorate);
    new MutationObserver(records => {
      for (const { target, addedNodes } of records) {
        if (target.matches?.(selector)) decorate(target);
        for (const node of addedNodes) {
          if (node.nodeType !== 1 || node.namespaceURI !== document.documentElement.namespaceURI) continue;
          if (node.matches(selector)) decorate(node);
          else node.querySelectorAll(selector).forEach(decorate);
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
})();
