(function () {
  "use strict";

  function create({ R, T, editable, photoSharing, host, getEventName }) {
    const editKey = "photo-category-edit";
    const moveKey = "photo-category-assignment";
    const popups = window.RSVP_POPUPS;
    const failed = () => T("interface.messages.photo_sharing_settings_failed");

    function button(label, action, attrs = {}) {
      const node = R.dom("button", { type: "button", class: "btn secondary", ...attrs }, T(label));
      if (action) node.addEventListener("click", action);
      return node;
    }
    function openDialog(key, label, trigger, restore) {
      if (!editable() || popups.get(key)) return;
      const dialog = popups.create(key, { class: "photo-category-popup" }, trigger);
      const title = R.dom("h2", { id: key + "-title" }, T(label));
      dialog.setAttribute("aria-labelledby", title.id);
      dialog.append(title);
      dialog.addEventListener("close", () => {
        if (!trigger.isConnected) restore()?.focus({ preventScroll: true });
      });
      return dialog;
    }
    function feedback() {
      const node = R.dom("p", { class: "micro photo-category-feedback" });
      node.setAttribute("role", "status");
      return node;
    }

    function categoryName(category) {
      return category.name || getEventName() || T("Guest photos");
    }

    function categoryEditor({ category, finish, connected }) {
      const form = R.dom("form", { class: "photo-category-editor" });
      const label = R.dom("label");
      const caption = R.dom("span");
      const originalName = category ? categoryName(category) : "";
      const input = R.dom("input", { type: "text", value: originalName });
      input.required = true;
      input.maxLength = 120;
      label.append(caption, input);
      const actions = R.dom("div", { class: "form-actions" });
      const save = button("Save", null, { type: "submit", class: "btn" });
      const cancel = button("Cancel", () => reset());
      const status = feedback();
      let busy = false;
      function render() {
        const value = input.value.trim();
        const dirty = value !== originalName;
        caption.textContent = T("Category name");
        save.textContent = T("Save");
        cancel.textContent = T("Cancel");
        save.disabled = busy || !dirty || !value;
        input.disabled = cancel.disabled = busy;
        form.dataset.dirty = String(dirty);
        form.setAttribute("aria-busy", String(busy));
      }
      function reset(saved = false) {
        input.value = originalName;
        status.textContent = "";
        window.RSVP_I18N.markClean(form);
        render();
        finish(saved);
      }
      input.addEventListener("input", render);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!editable() || save.disabled || !form.reportValidity()) return;
        const name = input.value.trim();
        busy = true;
        status.textContent = "";
        render();
        const response = await photoSharing.saveCategory({ id: category?.id ?? null, name, expectedName: category?.name });
        busy = false;
        if (!connected()) return;
        render();
        if (response.ok) reset(true);
        else {
          status.textContent = failed();
          status.classList.add("photo-sharing-error");
          input.focus();
        }
      });
      actions.append(save, cancel);
      form.append(label, actions, status);
      render();
      return { form, input, render };
    }

    function addControl(onSaved) {
      const node = R.dom("details", { class: "photo-category-create" });
      const summary = R.dom("summary", { class: "btn secondary" });
      summary.dataset.photoCategories = "";
      const editor = categoryEditor({
        connected: () => node.isConnected,
        finish(saved) {
          node.open = false;
          if (saved) onSaved();
          summary.focus({ preventScroll: true });
        },
      });
      node.addEventListener("toggle", () => {
        if (node.open && node.isConnected) editor.input.focus({ preventScroll: true });
      });
      node.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !node.open) return;
        event.preventDefault();
        event.stopPropagation();
        node.open = false;
        summary.focus({ preventScroll: true });
      });
      node.append(summary, editor.form);
      return {
        node,
        render() {
          summary.textContent = T("Add category");
          editor.render();
        },
      };
    }

    function edit(category, trigger) {
      const dialog = openDialog(editKey, "Edit category", trigger, () =>
        host.querySelector(`[data-photo-category-edit="${CSS.escape(category.id)}"]`));
      if (!dialog) return;
      const editor = categoryEditor({
        category, connected: () => dialog.isConnected,
        finish() { dialog.close(); },
      });
      dialog.append(editor.form);
      dialog.openInline();
      editor.input.focus();
      editor.input.select();
    }

    function chooseCategory({ trigger, restore, currentId, detail, saveCategory }) {
      const dialog = openDialog(moveKey, "Move to category", trigger, restore);
      if (!dialog) return;
      const form = R.dom("form", { class: "photo-category-editor" });
      const field = R.dom("label");
      const select = R.dom("select");
      select.required = true;
      for (const category of photoSharing.getCategories())
        select.append(R.dom("option", { value: category.id }, categoryName(category)));
      select.value = currentId || "";
      field.append(R.dom("span", {}, T("Category")), select);
      const actions = R.dom("div", { class: "form-actions" });
      const status = feedback();
      const save = button("Save", null, { type: "submit", class: "btn" });
      const cancel = button("Cancel", () => dialog.close());
      function update() {
        save.disabled = !select.value || select.value === currentId;
      }
      select.addEventListener("change", update);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!editable() || save.disabled) return;
        save.disabled = cancel.disabled = select.disabled = true;
        form.setAttribute("aria-busy", "true");
        const response = await saveCategory(select.value);
        if (!dialog.isConnected) return;
        if (response.ok) {
          window.RSVP_I18N.markClean(form);
          dialog.close();
          return;
        }
        form.removeAttribute("aria-busy");
        cancel.disabled = select.disabled = false;
        update();
        status.textContent = failed();
        status.classList.add("photo-sharing-error");
      });
      actions.append(save, cancel);
      form.append(field, actions, status);
      dialog.append(R.dom("p", { class: "micro" }, detail), form);
      update();
      dialog.openInline();
      select.focus();
    }

    function assign(photo, trigger) {
      chooseCategory({
        trigger, currentId: photo.categoryId, detail: photo.name,
        restore: () => host.querySelector(`[data-photo-upload="${CSS.escape(photo.id)}"] [data-photo-category-action]`),
        saveCategory: categoryId => photoSharing.assignPhotoCategory({ photoId: photo.id, categoryId }),
      });
    }

    function assignSelected(photos, trigger, saveCategory) {
      const currentId = photos[0]?.categoryId;
      chooseCategory({
        trigger,
        currentId: photos.every(photo => photo.categoryId === currentId) ? currentId : "",
        detail: T("{count} photos selected", { count: photos.length }),
        restore: () => host.querySelector("[data-photo-bulk-category]") ||
          host.querySelector("[data-photo-selection-toggle]"),
        saveCategory,
      });
    }

    return {
      addControl,
      edit,
      categoryName,
      assign,
      assignSelected,
      close() {
        popups.get(editKey)?.close();
        popups.get(moveKey)?.close();
      },
    };
  }

  window.RSVP_ADMIN_PHOTO_CATEGORIES = Object.freeze({ create });
})();
