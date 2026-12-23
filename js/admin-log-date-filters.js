// Display the administrator's preferred dates. Queries always receive ISO calendar days.
(function () {
  "use strict";

  const fields = new Map();
  const pattern = () => window.RSVP_ADMIN_PREFERENCES.datePattern();
  const isoValue = input => pattern().parse(input.value);
  const refresh = () => fields.forEach(update => update());

  function attach(form, T) {
    const { dom } = window.RSVP;
    for (const input of form.querySelectorAll(".log-date-field > input[type=text]")) {
      if (fields.has(input)) continue;
      let dates = pattern();
      const control = dom("span", { class: "log-date-calendar" });
      const picker = dom("input", { type: "date", min: "0001-01-01", max: "9999-12-31" });
      // The native companion has its own display and must not get a second preview from preferences.
      picker.dataset.clockPart = "date";
      control.append(picker);
      input.after(control);

      function update() {
        const next = pattern();
        if (next !== dates) {
          const savedDay = dates.parse(input.value);
          if (savedDay) input.value = next.display(savedDay);
          dates = next;
        }
        const iso = dates.parse(input.value);
        input.placeholder = dates.numeric ? dates.placeholder : dates.display("2026-11-24");
        input.inputMode = dates.numeric ? "numeric" : "text";
        input.setCustomValidity(iso === null ? T("interface.messages.log_invalid_date", { format: input.placeholder }) : "");
        picker.value = iso || "";
        picker.setAttribute("aria-label", T("interface.messages.log_date_calendar", { field: input.labels[0].textContent }));
      }
      fields.set(input, update);
      update();

      input.addEventListener("input", () => {
        // Mobile digit keyboards can enter the date without separators.
        const iso = isoValue(input);
        if (iso && /^\d{8}$/.test(input.value)) input.value = dates.display(iso);
        update();
      });
      picker.addEventListener("change", () => {
        input.value = dates.display(picker.value);
        update();
      });

      function openPicker(event) {
        if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
        try {
          picker.showPicker?.();
          if (event.type === "keydown" && picker.showPicker) event.preventDefault();
        } catch {
          // The native control can still open on focus or pointer input.
        }
      }
      picker.addEventListener("keydown", openPicker);
      picker.addEventListener("click", openPicker);
    }
    form.addEventListener("reset", () => queueMicrotask(refresh));
  }

  document.addEventListener("rsvp:locale-ready", refresh);
  window.RSVP_ADMIN_LOG_DATES = { attach, isoValue, refresh };
})();
