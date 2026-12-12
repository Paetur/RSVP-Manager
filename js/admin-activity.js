(function () {
  "use strict";

  function create({ R, T, host, navigate }) {
    const idle = { pending: 0, failed: 0 };
    const sources = { invites: "Invites", photos: "Photos" };
    const queues = new Map();
    const toggle = R.dom("button", { id: "adminActivityToggle", class: "admin-activity-toggle", type: "button" });
    const title = R.dom("strong");
    const summary = R.dom("span", { class: "admin-activity-summary" });
    const details = R.dom("ul", { id: "adminActivityDetails", class: "admin-activity-details" });
    const announcement = R.dom("span", { class: "sr-only" });
    announcement.setAttribute("role", "status");
    toggle.setAttribute("aria-controls", details.id);
    toggle.append(title, summary);
    host.append(toggle, details);
    host.after(announcement);

    function setOpen(open, restoreFocus = false) {
      const hadFocus = details.contains(document.activeElement);
      details.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (!open && restoreFocus && hadFocus) toggle.focus({ preventScroll: true });
    }

    const rows = Object.entries(sources).map(([source, label]) => {
      const row = R.dom("li");
      const link = R.dom("button", { class: "admin-activity-section", type: "button" });
      const title = R.dom("strong");
      const summary = R.dom("span");
      link.append(title, summary);
      link.addEventListener("click", () => {
        setOpen(false, true);
        navigate(source);
      });
      row.append(link);
      details.append(row);
      return { source, label, row, title, summary };
    });

    toggle.addEventListener("click", () => setOpen(details.hidden));
    host.addEventListener("keydown", event => {
      if (event.key !== "Escape" || details.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false, true);
    });
    document.addEventListener("click", event => {
      if (!details.hidden && !host.contains(event.target)) setOpen(false, true);
    });

    function describe({ pending, failed }) {
      return [
        pending && T("{count} working", { count: pending }),
        failed && T("{count} needs retry", { count: failed }),
      ].filter(Boolean).join(" · ");
    }

    function render() {
      const total = { ...idle };
      const focused = document.activeElement;
      let focusedRowHidden = false;
      for (const row of rows) {
        const queue = queues.get(row.source) || idle;
        total.pending += queue.pending;
        total.failed += queue.failed;
        row.title.textContent = T(row.label);
        row.summary.textContent = describe(queue);
        row.row.hidden = !queue.pending && !queue.failed;
        if (row.row.hidden && row.row.contains(focused)) focusedRowHidden = true;
      }
      const message = describe(total);
      title.textContent = T("Activity");
      summary.textContent = message;
      const status = message ? title.textContent + " · " + message : "";
      if (announcement.textContent !== status) announcement.textContent = status;
      host.hidden = !message;
      if (host.hidden) {
        setOpen(false);
        if (host.contains(focused)) host.parentElement.querySelector("#refreshButton:enabled")?.focus({ preventScroll: true });
      } else if (focusedRowHidden) {
        toggle.focus({ preventScroll: true });
      }
    }

    setOpen(false);
    render();
    return {
      render,
      update(source, { pending, failed }) {
        queues.set(source, { pending, failed });
        render();
      },
      clear() {
        queues.clear();
        render();
      },
    };
  }

  window.RSVP_ADMIN_ACTIVITY = Object.freeze({ create });
})();
