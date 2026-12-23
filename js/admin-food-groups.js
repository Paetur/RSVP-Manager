// Food Groups panel only. Shared editor utilities, RPC wrappers and lifecycle
// safeguards remain controller dependencies; current data is read per render.
(function () {
  "use strict";
  function create({
    R,
    T,
    getStore,
    isEditing,
    can,
    field,
    foodCategoriesSorted,
    claimedQuantity,
    foodItemName,
    formActions,
    footerAction,
    readingView,
    closeReading,
    restoreDraft,
    formFeedback,
    managementRpc,
    reload,
    show,
    cleanSave,
  }) {
    const $ = R.byId;
    function render() {
      const store = getStore();
      let host = $("foodGroupsHost");
      if (!host) {
        host = R.dom("section", {
          id: "foodGroupsHost",
          class: "panel food-management-box",
        });
        $("foodCategoriesHost").before(host);
      }
      host.replaceChildren();
      host.append(
        R.dom(
          "p",
          { class: "micro" },
          T("interface.messages.admin_group_commitment"),
        ),
      );
      const editor = (group) => {
        const form = R.dom("form", { class: "form-grid" });
        form.dataset.formKey = "food-group:" + (group?.id || "new");
        const language = window.RSVP_I18N.language || "en";
        const name = field(
          form,
          T("interface.messages.name"),
          language === "en"
            ? group?.name || ""
            : group?.translations?.[language] || group?.name || "",
        );
        name.required = true;
        name.maxLength = 120;
        const category = field(
          form,
          T("interface.messages.category"),
          group?.category || "",
          [
            ["", T("interface.messages.uncategorized")],
            ...foodCategoriesSorted().map((c) => [c.name, c.path || c.name]),
          ],
        );
        const list = R.dom("fieldset", { class: "span-2 food-group-options" });
        list.append(
          R.dom("legend", {}, T("interface.messages.group_items")),
          R.dom("p", { class: "micro" }, T("interface.messages.group_choose")),
        );
        for (const item of store.food.filter(
          (f) => !f.food_group_id || f.food_group_id === group?.id,
        )) {
          const label = R.dom("label", { class: "checkbox-label" }),
            input = R.dom("input", {
              type: "checkbox",
              value: item.id,
              checked: item.food_group_id === group?.id && !!group,
            });
          input.checked = !!group && item.food_group_id === group.id;
          input.disabled = claimedQuantity(item) > 0;
          label.append(input, document.createTextNode(foodItemName(item)));
          list.append(label);
        }
        form.append(list);
        const save = R.dom(
            "button",
            { class: "btn", type: "submit" },
            T("interface.messages.save"),
          ),
          cancel = R.dom(
            "button",
            { class: "btn secondary", type: "button" },
            T("interface.messages.cancel"),
          );
        cancel.dataset.discard = "true";
        formActions(form, save, cancel);
        cancel.addEventListener("click", () => restoreDraft(form));
        const canSubmit = () =>
          form.isConnected && isEditing() && can("food", "edit") &&
          (!group || form.classList.contains("record-open")) &&
          form.getAttribute("aria-busy") !== "true";
        let ungroup;
        function busy(value) {
          if (value) form.setAttribute("aria-busy", "true");
          else form.removeAttribute("aria-busy");
          if (ungroup) ungroup.disabled = value;
          form.cleanSaveUpdate();
        }
        if (group) {
          const action = T("interface.messages.group_delete");
          ungroup = R.dom("button", { type: "button", class: "danger" });
          footerAction(form, ungroup, action);
          ungroup.addEventListener("click", async () => {
            if (!canSubmit()) return;
            const confirmed = await window.RSVP_INLINE.confirmDelete(group.translations?.[language] || group.name, {
              detail: T("interface.messages.group_delete_confirm"), action, trigger: ungroup,
            });
            if (!confirmed || !canSubmit()) return;
            busy(true);
            try {
              await managementRpc("admin_delete_food_group", {
                p_id: group.id,
                p_expected_updated: group.updated_at,
              });
              closeReading(form);
              if (await reload())
                $("foodAddGroupHost").querySelector("summary")?.focus();
            } catch (error) {
              show(R.safeError(error), "error");
            } finally {
              busy(false);
              if (form.classList.contains("record-open")) ungroup.focus();
            }
          });
        }
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          if (save.disabled || !canSubmit()) return;
          busy(true);
          formFeedback(form, "saving");
          try {
            await managementRpc("admin_save_food_group", {
              p_id: group?.id || null,
              p_name:
                language === "en"
                  ? name.value.trim()
                  : group?.name || name.value.trim(),
              p_translations: {
                ...group?.translations,
                ...(language === "en" ? {} : { [language]: name.value.trim() }),
              },
              p_category: category.value || null,
              p_item_ids: [...list.querySelectorAll("input:checked")].map(
                (i) => i.value,
              ),
              p_expected_updated: group?.updated_at || null,
            });
            formFeedback(form, "saved");
            closeReading(form);
            if (await reload()) {
              show(T("interface.messages.food_group_saved"), "success");
              const target = group
                ? [...host.querySelectorAll("[data-record-pencil]")].find(
                    (button) => button.dataset.recordPencil === form.dataset.formKey,
                  )
                : $("foodAddGroupHost").querySelector("summary");
              target?.focus({ preventScroll: true });
            }
          } catch (error) {
            formFeedback(form, "error", R.safeError(error));
          } finally {
            busy(false);
            if (form.isConnected && !save.disabled) save.focus();
          }
        });
        cleanSave(form);
        return form;
      };
      for (const group of store.foodGroups || []) {
        const row = R.dom("div", { class: "food-group-admin" });
        const summary = (view) => view.append(
          R.dom(
            "strong",
            {},
            window.RSVP_I18N.resolve({
              en: group.name,
              ...group.translations,
            }) || group.name,
          ),
          R.dom(
            "p",
            { class: "micro" },
            store.food
              .filter((i) => i.food_group_id === group.id)
              .map(foodItemName)
              .join(" + "),
          ),
        );
        if (can("food", "edit")) {
          const form = editor(group);
          form.renderReadSummary = summary;
          row.append(form);
          readingView(form, form.dataset.formKey);
        } else {
          const view = R.dom("div", { class: "form-reading" });
          summary(view);
          row.append(view);
        }
        host.append(row);
      }
      let addHost = $("foodAddGroupHost");
      if (!addHost) {
        addHost = R.dom("div", { id: "foodAddGroupHost" });
        $("foodGroupsSection").querySelector(".panel").prepend(addHost);
      }
      addHost.replaceChildren();
      if (can("food", "edit")) {
        const details = R.dom("details", { class: "admin-management edit-only" });
        const form = editor(null);
        const summary = R.dom("summary", {}, T("interface.messages.add_food_group"));
        form.querySelector("[data-discard]").addEventListener("click", () => {
          details.open = false;
          summary.focus();
        });
        details.append(summary, form);
        addHost.append(details);
      }
    }

    return { render };
  }
  window.RSVP_ADMIN_FOOD_GROUPS = { create };
})();
