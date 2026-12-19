(function () {
  "use strict";
  window.RSVP_ADMIN_FEATURES = {
    create({
      R,
      T,
      getStore,
      can,
      saveForm,
      managementRpc,
    }) {
      const $ = (id) => document.getElementById(id);
      function renderFeatures() {
        const host = $("eventFeaturesHost");
        host.replaceChildren();
        const store = getStore();
        const e = store.settings || {};
        const heading = R.dom("div", { class: "settings-card-heading" });
        heading.append(R.dom("h3", {}, T("Features")));
        host.append(heading);
        if (!can("settings", "edit")) return;
        host.append(
          R.dom(
            "p",
            { class: "muted" },
            T("interface.messages.features_preserve_data"),
          ),
        );
        const form = R.dom("form", { class: "form-grid edit-only" });
        form.dataset.formKey = "event-features";
        function tick(parent, text, checked) {
          const label = R.dom("label", { class: "checkbox-label" }),
            input = R.dom("input", { type: "checkbox" });
          input.checked = checked;
          label.append(input, document.createTextNode(T(text)));
          parent.append(label);
          return input;
        }
        function feature(id, text, enabled) {
          const section = R.dom("section", { class: "span-2 feature-group" });
          const header = R.dom("div", { class: "feature-header" });
          const input = tick(header, text, enabled);
          const toggle = R.dom("button", { type: "button", class: "feature-summary" });
          const options = R.dom("fieldset", { id, class: "feature-options" });
          options.setAttribute("aria-label", T(text));
          toggle.setAttribute("aria-controls", id);
          header.append(toggle);
          section.append(header, options);
          form.append(section);

          function expand(open) {
            options.hidden = !open;
            toggle.setAttribute("aria-expanded", String(open));
          }
          function update() {
            toggle.disabled = options.disabled = !input.checked;
            expand(input.checked);
          }
          toggle.addEventListener("click", () => expand(options.hidden));
          input.addEventListener("change", update);
          update();
          function summary(value) {
            const label = input.checked ? value : T("Disabled");
            toggle.textContent = label;
            toggle.setAttribute("aria-label", T(text) + " · " + label);
          }
          return { input, options, summary };
        }
        function choice(parent, attrs, checked, labelKey, helpKey) {
          const label = R.dom("label", { class: "checkbox-label feature-choice" });
          const input = R.dom("input", attrs);
          input.checked = checked;
          const copy = R.dom("span", { class: "feature-choice-copy" });
          const title = R.dom("strong", { id: labelKey }, T("interface.messages." + labelKey));
          const help = R.dom("span", { id: helpKey, class: "muted" }, T("interface.messages." + helpKey));
          input.setAttribute("aria-labelledby", title.id);
          input.setAttribute("aria-describedby", help.id);
          copy.append(title, help);
          label.append(input, copy);
          parent.append(label);
          return input;
        }

        const stages = feature("featureFood", "Food", e.food_enabled !== false);
        const food = stages.input;
        for (const [value, key, help] of [
          ["interest", "food_stage_interest", "food_interest_question"],
          ["selection", "food_stage_selection", "food_stage_help"],
        ]) {
          choice(stages.options, { type: "radio", name: "food_stage", value },
            value === (e.food_stage || "interest"), key, help);
        }
        const assistance = feature("featureAccommodation", "Accommodation", !!e.accommodation_enabled);
        const stay = assistance.input;
        const required = choice(assistance.options, { type: "checkbox" },
          !!e.accommodation_required, "stay_require_answer", "stay_require_help");
        assistance.options.append(R.dom("p", { class: "micro" }, T("interface.messages.stay_setup")));

        const switches = R.dom("div", { class: "span-2 feature-switches" });
        const photos = tick(switches, "Photo Sharing", e.photos_enabled !== false);
        const other = tick(switches, "Other", e.other_enabled !== false);
        form.append(switches);
        function updateSummaries() {
          const selection = form.elements.namedItem("food_stage").value === "selection";
          stages.summary(T(selection ? "interface.messages.food_stage_selection" : "interface.messages.food_stage_interest"));
          assistance.summary(T(required.checked ? "Required" : "Optional"));
        }
        form.addEventListener("change", updateSummaries);
        updateSummaries();
        host.append(
          saveForm(form, T("interface.messages.save"), async () => {
            const stage =
              form.elements.namedItem("food_stage").value ||
              e.food_stage ||
              "interest";
            if (
              food.checked &&
              stage === "selection" &&
              e.food_stage !== "selection" &&
              !await window.RSVP_INLINE.confirm(T("interface.messages.food_stage_confirm"), { action: "Save" })
            )
              return false;
            await managementRpc("admin_save_features", {
              p_food: food.checked,
              p_photos: photos.checked,
              p_accommodation: stay.checked,
              p_accommodation_required: required.checked,
              p_other: other.checked,
              p_stage: stage,
              p_introduction: e.food_introduction || {},
              p_expected: {
                food_enabled: e.food_enabled !== false,
                photos_enabled: e.photos_enabled !== false,
                accommodation_enabled: !!e.accommodation_enabled,
                accommodation_required: !!e.accommodation_required,
                other_enabled: e.other_enabled !== false,
                food_stage: e.food_stage || "interest",
                food_introduction: e.food_introduction || {},
              },
            });
          }),
        );
      }
      return { render: renderFeatures };
    },
  };
})();
