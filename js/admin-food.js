// Food list presentation. Shared editors and all persistence actions remain
// controller dependencies. Creation state is bridged explicitly, never cached.
(function () {
  "use strict";
  function create({
    R,
    T,
    getStore,
    can,
    creationState,
    formFeedback,
    foodCategoryOptions,
    foodCategoriesSorted,
    fillNewFoodTypes,
    foodMenuCategories,
    foodMenuItems,
    setDisclosure,
    claimedQuantity,
    btn,
    rpcAction,
    openFoodChoices,
    foodAccess,
    sessionFood,
    show,
    actionGlyph,
    iconAction,
    registerFoodCategory,
    foodCategoryEditor,
    directoryTabs,
    foodItemName,
    foodTypeLabel,
    openFoodEditor,
    openFoodNote,
    foodClaimName,
    householdCount,
    openFoodRecipe,
    foodSelections,
  }) {
    const $ = R.byId;
    const list = $("adminFoodList"), tools = $("foodCategoryTools"), order = $("foodOrder");
    const renderView = window.RSVP_PHOTO_ALBUM.createListView({ R, T, name: "foodView", before: order, list });
    const countItems = count => T(count === 1 ? "interface.messages.1_item" : "interface.messages.count_items", { count });
    const tabs = directoryTabs($("foodCategoryTabs"), list, "Food categories", countItems, selectCategory);
    let roots = [], branches = [], active = null;

    function selectCategory(id) {
      R.closePopups();
      const current = roots.find(row => row.id === id);
      active = current?.id ?? null;
      // Keep the original forms and disclosure state when moving between tabs.
      for (const row of roots) {
        if (!row.section) continue;
        const { section, heading, controls } = row;
        section.hidden = !!current && row !== current;
        if (section.classList.contains("food-focused")) {
          heading.append(controls);
          section.classList.remove("food-focused");
          section.open = row.wasOpen;
        }
      }
      tools.replaceChildren();
      tools.hidden = true;
      if (current?.section) {
        const { section, controls } = current;
        current.wasOpen = section.open;
        section.classList.add("food-focused");
        section.open = true;
        if (can("food", "edit") || !current.registered) {
          tools.hidden = false;
          tools.append(controls);
        }
      }
      const itemTools = $("foodItemTools");
      itemTools.replaceChildren();
      if (can("food", "edit")) {
        const target = current || branches.find(row => row.registered);
        const add = iconAction("add", T("Add item"), () => openItemForm(target, add), !target?.registered);
        add.id = "foodItemAdd";
        add.className = "small-tool edit-only";
        add.setAttribute("aria-haspopup", "dialog");
        itemTools.append(add);
      }
      list.querySelector(":scope > .food-no-results")?.remove();
      if (current ? !current.section : !list.children.length)
        list.append(R.dom("p", { class: "muted food-no-results" }, T("food.messages.no_matching_food_items")));
      tabs.select(active);
    }
    // Keep every language mounted until the dialog closes, including on failed saves.
    function languageTabs(host, prefix, build, { tabHost = host, base } = {}) {
      const fields = new Map();
      const tabs = R.dom("div", { class: "translation-tabs recipe-tabs" });
      tabs.setAttribute("role", "tablist");
      tabs.setAttribute("aria-label", T("Language"));
      tabHost.replaceChildren(tabs);
      function activate(tab, active) {
        tab.setAttribute("aria-selected", String(active));
        tab.classList.toggle("active", active);
        tab.tabIndex = active ? 0 : -1;
        fields.get(tab.dataset.language).panel.hidden = !active;
      }
      const choices = new Map(creationState.languages(base));
      const preferred = base && !can("languages", "edit") ? base : window.RSVP_I18N.language;
      const initial = choices.has(preferred) ? preferred : choices.keys().next().value;
      for (const [code, name] of choices) {
        const button = R.dom("button", { type: "button", id: prefix + "Tab-" + code }, name);
        button.dataset.language = code;
        const mark = R.dom("span", {}, "+");
        mark.setAttribute("aria-hidden", "true");
        button.append(mark);
        button.setAttribute("role", "tab");
        const panel = R.dom("div", { id: prefix + "Panel-" + code, class: "food-language-panel" });
        panel.dataset.language = code;
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-labelledby", button.id);
        button.setAttribute("aria-controls", panel.id);
        const row = { panel };
        fields.set(code, row);
        build(row, code, code === initial ? prefix + "Name" : prefix + "Name-" + code);
        const inputs = [...panel.querySelectorAll("input, textarea")];
        row.update = () => {
          mark.textContent = inputs.some(input => input.value.trim()) ? "●" : "+";
        };
        row.update();
        panel.addEventListener("input", row.update);
        button.addEventListener("click", () => {
          for (const tab of tabs.children) activate(tab, tab === button);
        });
        tabs.append(button);
        host.append(panel);
        activate(button, code === initial);
      }
      return fields;
    }
    function languageFields(host, item) {
      const content = item ? getStore().content.filter(row =>
        row.content_key === "food:" + item.id + ":name" ||
        row.content_key === "food:" + item.id + ":description") : [];
      return languageTabs(host, item ? "editFood" : "newFood", (row, code, nameId) => {
        const translated = key => content.find(entry =>
          entry.language_code === code && entry.content_key === "food:" + item.id + ":" + key)?.content_value;
        const values = !item ? {} : code === "en"
          ? { name: item.name_en, admin: item.admin_comment, guest: item.description_en }
          : { name: translated("name"), admin: item.admin_comment_translations?.[code], guest: translated("description") };
        for (const [field, title, limit] of [["name", "Name", 300], ["admin", "Admin note", 4000], ["guest", "Guest note", 12000]]) {
          const label = R.dom("label", {}, T(title));
          const input = R.dom(field === "name" ? "input" : "textarea", { name: item ? field + "_" + code : field });
          row[field] = input;
          input.lang = code;
          input.maxLength = limit;
          input.value = values[field] || "";
          if (field === "name") {
            input.id = nameId;
            label.htmlFor = input.id;
            input.readOnly = !!item && code !== "en" && !can("languages", "edit");
          } else input.rows = 3;
          label.append(input);
          row.panel.append(label);
        }
      });
    }
    function categoryLanguages(category) {
      const translations = new Map(category ? getStore().content
        .filter(row => row.content_key === "food-category:" + category.id + ":name")
        .map(row => [row.language_code, row.content_value]) : []);
      return categoryNameFields($("foodCategoryNames"), $("foodCategoryLanguages"), "category", category, translations);
    }
    function categoryNameFields(host, tabHost, prefix, category, translations) {
      return languageTabs(host, prefix, (row, code, nameId) => {
        const label = R.dom("label", {}, T("Category name"));
        const input = R.dom("input", { id: nameId, name: "name_" + code });
        input.lang = code;
        input.maxLength = 120;
        input.readOnly = code !== "en" && !can("languages", "edit");
        input.value = (code === "en" ? category?.name : translations.get(code)) || "";
        row.name = input;
        label.htmlFor = input.id;
        label.append(input);
        row.panel.append(label);
      }, { tabHost, base: "en" });
    }
    function sessionFields(venues, item) {
      const { sessions, locations } = getStore();
      const summary = R.dom("summary");
      venues.replaceChildren(summary);
      venues.open = false;
      const groups = new Map();
      const choices = [];
      const updateCount = () => {
        const count = venues.querySelectorAll("input:checked").length;
        summary.textContent = T("Venues & sessions") + " · " + count + " / " + venues.querySelectorAll("input:enabled").length;
      };
      for (const session of sessions.filter(s => s.is_active)) {
        const venue = locations.find(v => v.id === session.location_id);
        if (!groups.has(session.location_id)) {
          const group = R.dom("fieldset");
          group.append(R.dom("legend", {}, venue?.name || T("Event menu")));
          venues.append(group);
          groups.set(session.location_id, group);
        }
        const disabled = session.food_mode === "none" || !!venue?.archived_at ||
          (item?.venue_ids != null && !item.venue_ids.includes(session.location_id));
        const box = R.dom("input", { type: "checkbox", value: session.id, disabled });
        box.defaultChecked = !disabled && (!item || (session.food_mode === "separate"
          ? !!session.food_quantities?.[item.id]
          : item.shared_session_ids == null || item.shared_session_ids.includes(session.id)));
        if (!disabled) choices.push({ session, box });
        box.addEventListener("change", updateCount);
        const label = R.dom("label", { class: "checkbox-label" });
        const menu = disabled ? "No food" : session.food_mode === "separate" ? "Separate menu" : "Shared event menu";
        label.append(box, R.dom("span", {}, session.name), R.dom("small", { class: "micro" }, T(menu)));
        groups.get(session.location_id).append(label);
      }
      venues.hidden = !groups.size;
      updateCount();
      return choices;
    }
    function readDraft() {
      const translations = {};
      for (const panel of $("newFoodTranslations").querySelectorAll("[role=tabpanel]")) {
        translations[panel.dataset.language] = Object.fromEntries(
          [...panel.querySelectorAll("input,textarea")].map(input => [input.name, input.value.trim()]));
      }
      const sessions = [...$("newFoodVenues").querySelectorAll("input:checked:enabled")].map(input => input.value);
      return { translations, sessions };
    }
    function createDialog(key, form, title, className, trigger) {
      if (!can("food", "edit") || form.hasAttribute("aria-busy") || window.RSVP_POPUPS.get(key)) return;
      R.closePopups();
      // View-only access disables staged forms. Re-enable Save only after checking current edit access.
      form.querySelector('[type="submit"]').disabled = false;
      const dialog = window.RSVP_POPUPS.create(key, { class: className }, trigger);
      dialog.dataset.foodAccess = "edit";
      dialog.setAttribute("aria-label", title);
      dialog.append(R.dom("h2", {}, title), form);
      $("adminApp").append(dialog);
      return dialog;
    }
    function openItemForm(row, trigger) {
      if (!row?.registered) return;
      const form = $("addFoodForm");
      const dialog = createDialog("organizer-food:add", form, T("Add item"), "food-item-dialog", trigger);
      if (!dialog) return;
      languageFields($("newFoodTranslations"));
      sessionFields($("newFoodVenues"));
      $("newFoodCategory").value = row.category.name;
      dialog.addEventListener("close", () => {
        $("foodCreateStaging").append(form);
        creationState.reset(form);
        if (!trigger.isConnected) $("foodItemAdd")?.focus({ preventScroll: true });
      }, { once: true });
      dialog.openInline();
      $("newFoodName").focus();
    }
    function openCategoryForm(trigger, category = null) {
      const form = $("addCategoryForm");
      const title = T(category ? "Edit category" : "Add category");
      const dialog = createDialog("organizer-food:category", form, title, "food-category-dialog", trigger);
      if (!dialog) return;
      if (category) window.RSVP_INLINE.markAction(dialog.querySelector("h2"), "edit");
      const parent = $("newCategoryParent");
      parent.replaceChildren(R.dom("option", { value: "" }, T("interface.messages.none_top_level")));
      const { foodCategories } = getStore();
      for (const c of foodCategoriesSorted()) {
        if (c.depth >= 7 || (category && R.foodCategoryWithin(foodCategories, c.id, category.id))) continue;
        parent.append(R.dom("option", { value: c.id }, c.path));
      }
      parent.value = category?.parent_id || "";
      const names = categoryLanguages(category);
      foodCategoryEditor(form, dialog, category, names);
      window.RSVP_I18N.markClean(form);
      dialog.addEventListener("close", () => {
        $("foodAddCategory").append(form);
        $("foodCategoryLanguages").replaceChildren();
        $("foodCategoryNames").replaceChildren();
        form.reset();
        formFeedback(form);
        window.RSVP_I18N.markClean(form);
        if (!trigger.isConnected) focusCategory(category?.id);
      }, { once: true });
      dialog.openInline();
      $("categoryName").focus();
    }
    function focusCategory(id) {
      const pencil = id && $("foodCategoriesHost").querySelector('[data-edit-food-category="' + CSS.escape(id) + '"]');
      (pencil?.getClientRects().length ? pencil : $("foodCategoryAdd")).focus({ preventScroll: true });
    }
    $("foodCategoryAdd").addEventListener("click", event => openCategoryForm(event.currentTarget));
    $("cancelCategory").addEventListener("click", () => {
      const form = $("addCategoryForm");
      if (!form.hasAttribute("aria-busy")) form.closest("dialog")?.close();
    });
    order.addEventListener("click", () => {
      if (!can("food", "edit")) return;
      order.setAttribute("aria-pressed", String(list.classList.toggle("show-order")));
    });
    const stageStatus = $("adminFoodStageStatus"),
      stageAccess = $("adminFoodAccess"),
      stageOpen = $("adminOpenFoodChoices");
    let openingChoices = false;
    function renderStage(settings) {
      const isOpen = settings?.food_stage === "selection";
      stageStatus.textContent = T(isOpen
        ? "interface.messages.food_stage_selection"
        : "interface.messages.food_stage_interest");
      stageAccess.textContent = T("food.messages.food_access");
      stageAccess.classList.toggle("hidden", !foodAccess.canView());
      stageOpen.textContent = T(isOpen ? "interface.messages.food_stage_interest" : "interface.messages.food_stage_open");
      stageOpen.classList.toggle("hidden", !settings ||
        settings.food_enabled === false || !can("food", "edit"));
      stageOpen.disabled = openingChoices;
    }
    stageAccess.addEventListener("click", () => foodAccess.open(stageAccess));
    stageOpen.addEventListener("click", async () => {
      if (openingChoices || stageOpen.classList.contains("hidden")) return;
      const expectedStage = getStore().settings?.food_stage || "interest";
      openingChoices = stageOpen.disabled = true;
      try {
        const returning = expectedStage === "selection";
        const open = await window.RSVP_INLINE.confirm(
          T(returning ? "interface.messages.food_stage_return_confirm" : "interface.messages.food_stage_confirm"),
          { action: returning ? "interface.messages.food_stage_interest" : "interface.messages.food_stage_open", trigger: stageOpen },
        );
        if (open && can("food", "edit") && getStore().settings?.food_enabled !== false)
          await openFoodChoices(expectedStage);
      } catch (error) {
        show(R.safeError(error), "error");
      } finally {
        openingChoices = false;
        renderStage(getStore().settings);
        if (getStore().settings?.food_stage !== expectedStage && stageStatus.getClientRects().length)
          stageStatus.focus({ preventScroll: true });
      }
    });
    function dishStatus(item, claimed) {
      if (item.archived_at)
        return { label: T("interface.messages.archived"), icon: "archive", className: "archived" };
      if (!item.active)
        return { label: T("interface.messages.hidden_status"), icon: "hide", className: "hidden-dish" };
      if (claimed && claimed >= item.quantity_needed)
        return { label: T("interface.messages.fully_assigned"), icon: "save", className: "fully-assigned" };
      return { label: T("interface.messages.available") };
    }

    function dishCounter(item, claimed, status) {
      const counter = R.dom("small", { class: "food-item-counter", title: status.label });
      if (status.icon) {
        counter.classList.add(status.className);
        counter.append(actionGlyph(status.icon), R.dom("span", { class: "sr-only" }, status.label + " "));
      }
      if (claimed || item.quantity_needed) {
        const type = foodTypeLabel(item.quantity_type || "Piece(s)", item.quantity_needed);
        const description = T("interface.messages.quantity_claimed_needed_type", {
          needed: item.quantity_needed, claimed, type,
        });
        counter.classList.add("food-quantity-summary");
        counter.title += " · " + description;
        const amount = R.dom("span", {}, claimed + " / " + item.quantity_needed + " ");
        amount.append(R.dom("span", { class: "food-counter-unit" }, type));
        counter.append(amount);
      }
      return counter;
    }

    function markedIcon(icon, filled) {
      const mark = R.dom("span", { class: "food-link-mark" + (icon === "cookie" ? " food-recipe-mark" : "") });
      mark.append(actionGlyph(filled ? "save" : "add"));
      const glyph = R.dom("span", { class: "food-link-icon" + (icon === "cookie" ? " food-recipe-cookie" : "") });
      glyph.append(actionGlyph(icon), mark);
      return glyph;
    }

    function recipeAction(item, hasRecipe) {
      const label = (hasRecipe ? "" : "+ ") + T("food.messages.recipe");
      const button = R.dom("button", {
        type: "button",
        class: "text-button food-inline-link" + (hasRecipe ? "" : " edit-only"),
        title: label + " · " + foodItemName(item),
      });
      button.setAttribute("aria-label", label);
      const state = T(hasRecipe ? "food.messages.recipe_available" : "food.messages.no_recipe_yet");
      button.setAttribute("aria-description", foodItemName(item) + " · " + state);
      button.setAttribute("aria-haspopup", "dialog");
      button.append(markedIcon("cookie", hasRecipe));
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        openFoodRecipe(item, button);
      });
      return button;
    }

    function assignmentBadge(claims) {
      const count = new Set(claims.map(c => c.household_id)).size;
      const label = householdCount(count);
      const badge = R.dom("span", { class: "household-list-count food-household-count", title: label });
      badge.setAttribute("role", "img");
      badge.setAttribute("aria-label", label);
      badge.classList.toggle("empty", !count);
      badge.append(actionGlyph("households"), String(count));
      return badge;
    }

    function dishNotes(item, guestTranslations, links) {
      const notes = R.dom("span", { class: "food-comment-grid" });
      if (noteObserver) notes.classList.add("comment-preview");
      for (const [kind, label, icon, texts] of [
        ["admin", T("Admin note"), "lock", { ...item.admin_comment_translations, en: item.admin_comment || "" }],
        ["guest", T("Guest note"), "chat", { ...guestTranslations, en: item.description_en || "" }],
      ]) {
        const value = R.resolveRecipe(texts);
        const actionable = value || can("food", "edit");
        const row = R.dom(actionable ? "button" : "span", { class: "food-note-row" });
        if (actionable) {
          const shortcut = R.dom("button", {
            class: "text-button food-note-shortcut" + (value ? "" : " edit-only"),
          });
          shortcut.append(markedIcon(icon, !!value));
          links.append(shortcut);
          for (const button of [row, shortcut]) {
            button.type = "button";
            button.title = label + " · " + foodItemName(item);
            button.setAttribute("aria-label", label);
            button.setAttribute("aria-description", foodItemName(item) + " · " +
              T(value ? "Available" : "Add a note"));
            button.setAttribute("aria-haspopup", "dialog");
            button.addEventListener("click", event => {
              event.preventDefault();
              event.stopPropagation();
              openFoodNote(item, kind, texts, button);
            });
          }
        }
        const key = R.dom("span", { class: "food-detail-label" });
        key.append(actionGlyph(icon), R.dom("span", {}, label));
        const content = R.dom("span", { class: "small" }, value ? value.text.trimEnd() : "—");
        if (value) {
          content.lang = value.code;
          noteObserver?.observe(content);
        } else row.classList.add("empty");
        row.append(key, content);
        notes.append(row);
      }
      return notes;
    }

    function dishHouseholds(item, claims, claimed, foodVenueEligible) {
      const controls = can("food", "edit") && foodSelections(item, claims, claimed, foodVenueEligible);
      const editable = controls && controls.querySelector("button, summary");
      const section = R.dom(editable ? "details" : "div", { class: "food-assignments" });
      const row = R.dom(editable ? "summary" : "div", { class: "food-household-row" });
      const label = R.dom("span", { class: "food-detail-label" });
      label.append(actionGlyph("households"), T("interface.messages.households"));
      const names = R.dom("span", { class: "food-claim-summary" });
      for (const c of claims) {
        const name = R.dom("span", {}, foodClaimName(c));
        name.append(R.dom("span", { class: "muted" }, " × " + c.quantity));
        names.append(name);
      }
      if (!claims.length) names.append(R.dom("span", { class: "muted" }, T("interface.messages.none")));
      row.append(label, names);
      section.append(row);
      if (editable) {
        section.dataset.treeKey = "food:assignments:" + item.id;
        setDisclosure(section, section.dataset.treeKey);
        section.append(controls);
      }
      return section;
    }

    // Only collapsed Detail rows clip notes. Recheck their actual lines after a resize.
    const noteObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(entries => {
      const grids = new Set(entries.map(entry => entry.target.closest(".food-comment-grid")));
      for (const grid of grids) {
        if (!grid?.clientWidth || grid.closest(".food-compact-item[open]")) continue;
        const button = grid.parentElement.querySelector(".comment-more");
        const expanded = button?.getAttribute("aria-expanded") === "true";
        const clipped = Array.from(grid.querySelectorAll(".small[lang]")).some(note => {
          if (!expanded) return note.scrollHeight > note.clientHeight + 1;
          const style = getComputedStyle(note);
          return note.scrollHeight > parseFloat(style.lineHeight) * Number(style.getPropertyValue("--preview-lines")) + 1;
        });
        if (!clipped) {
          button?.remove();
          grid.classList.add("comment-preview");
        } else if (!button) {
          const more = R.dom("button", { type: "button", class: "text-button comment-more" }, T("Show more"));
          more.setAttribute("aria-expanded", "false");
          more.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            const open = grid.classList.toggle("comment-preview") === false;
            more.setAttribute("aria-expanded", String(open));
            more.textContent = T(open ? "Show less" : "Show more");
          });
          grid.after(more);
        }
      }
    });

    function render() {
      noteObserver?.disconnect();
      renderView();
      const store = getStore();
      const guestNotes = new Map();
      for (const row of store.content) {
        const match = /^food:(.+):description$/.exec(row.content_key);
        if (!match || row.language_code === "en") continue;
        if (!guestNotes.has(match[1])) guestNotes.set(match[1], {});
        guestNotes.get(match[1])[row.language_code] = row.content_value;
      }
      renderStage(store.settings);
      sessionFood.render();
      const foodVenueEligible = sessionFood.eventEligibility();
      R.closePopups();
      const savedCategory = $("newFoodCategory").value;
      $("foodCategoryAdd").title = T("interface.messages.add_category");
      $("foodCategoryAdd").setAttribute("aria-label", $("foodCategoryAdd").title);
      list.replaceChildren();
      roots = [];
      const categorySelect = $("newFoodCategory");
      categorySelect.replaceChildren();
      foodCategoryOptions(
        categorySelect,
        savedCategory || foodCategoriesSorted()[0]?.name || "",
      );
      fillNewFoodTypes($("newFoodType").value);
      const search = $("foodSearch")?.value.trim().toLowerCase() || "";
      order.disabled = !!search;
      list.classList.toggle("show-order", !search && order.getAttribute("aria-pressed") === "true" && can("food", "edit"));
      const categories = foodCategoriesSorted(),
        menu = foodMenuCategories(),
        sections = new Map();
      // The menu is in parent-first order. Accumulate matching item counts once
      // per branch, including items assigned directly to the main category.
      branches = menu.map(category => {
        const items = foodMenuItems(category.name);
        const label = category.displayName || category.name || T("interface.messages.uncategorized");
        const visible = items.filter(f => !f.archived_at &&
          (!search || [foodItemName(f), f.name_en, category.path || label, category.sourcePath].join(" ").toLowerCase().includes(search)));
        const parent = sections.get(category.parent_id);
        const row = { category, id: category.id || "legacy:" + category.name, registered: category.registered,
          items, visible, label, count: visible.length, parent };
        if (category.id) sections.set(category.id, row);
        if (!parent) roots.push(row);
        return row;
      });
      for (let i = branches.length - 1; i >= 0; i--) {
        const row = branches[i];
        if (row.parent) row.parent.count += row.count;
      }
      for (const row of branches) {
        const { category, items, visible, parent } = row;
        if (search && !row.count) {
          continue;
        }
        const section = R.dom("details", {
          class: "food-category tree-disclosure",
        });
        section.dataset.treeKey = "food:" + category.name;
        setDisclosure(section, section.dataset.treeKey, !!parent || row === roots[0], !!search);
        const heading = R.dom("summary", { class: "food-category-heading" });
        const title = R.dom(
          "span",
          { class: "food-category-title" },
          row.label,
        );
        const childCount = category.id
          ? categories.filter((c) => c.parent_id === category.id).length
          : 0;
        const totals = visible.reduce(
          (sum, item) => ({
            claimed: sum.claimed + claimedQuantity(item),
            capacity: sum.capacity + item.quantity_needed,
          }),
          { claimed: 0, capacity: 0 },
        );
        const summary = [];
        if (visible.length) summary.push(countItems(visible.length));
        if (totals.claimed || totals.capacity)
          summary.push(T("Quantity: {claimed}/{capacity}", totals));
        if (childCount)
          summary.push(
            T(
              childCount === 1
                ? "interface.messages.food_count_subcategory"
                : "interface.messages.food_count_subcategories",
              { count: childCount },
            ),
          );
        const stats = summary.join(" · ");
        heading.append(title, R.dom("small", { class: "tree-count", title: stats },
          parent && row.count ? countItems(row.count) : stats));
        const controls = R.dom("span", { class: "food-heading-actions" });
        if (category.registered) {
          const siblings = categories.filter(
              (c) => (c.parent_id || null) === (category.parent_id || null),
            ),
            pos = siblings.findIndex((c) => c.id === category.id);
          controls.append(
            btn(
              "↑",
              T("interface.messages.move_category_up"),
              () =>
                rpcAction(
                  "admin_move_food_category",
                  { p_category_id: category.id, p_direction: -1 },
                  T("interface.messages.category_order_saved"),
                ),
              !!search || pos <= 0,
            ),
          );
          controls.append(
            btn(
              "↓",
              T("interface.messages.move_category_down"),
              () =>
                rpcAction(
                  "admin_move_food_category",
                  { p_category_id: category.id, p_direction: 1 },
                  T("interface.messages.category_order_saved"),
                ),
              !!search || pos >= siblings.length - 1,
            ),
          );
          for (const button of controls.children) button.classList.add("food-order");
          const rename = iconAction("edit", T("food.messages.rename_food_category"),
            () => openCategoryForm(rename, category), false, "edit-only");
          rename.dataset.editFoodCategory = category.id;
          rename.setAttribute("aria-haspopup", "dialog");
          controls.append(rename);
        } else {
          controls.append(
            R.dom(
              "span",
              { class: "tag pending" },
              T("interface.messages.not_registered"),
            ),
          );
          if (category.name)
            controls.append(
              btn(
                T("interface.messages.register_category"),
                T("interface.messages.register_existing_category"),
                () => registerFoodCategory(category, categories.length),
              ),
            );
        }
        heading.append(controls);
        section.append(heading);
        section.dataset.foodCategoryId = category.id || "";
        const itemList = R.dom("div", { class: "food-category-items" });
        for (const f of visible) {
          const claims = store.claims.filter((c) => c.food_item_id === f.id);
          const claim = claims.reduce((total, c) => total + c.quantity, 0),
            pos = items.findIndex((x) => x.id === f.id);
          const wrapper = R.dom("details", {
            class: "food-manage-item food-compact-item",
          });
          wrapper.dataset.treeKey = "food:item:" + f.id;
          setDisclosure(wrapper, wrapper.dataset.treeKey, false, !!search);
          const main = R.dom("summary", { class: "food-manage-main" });
          const info = R.dom("div", { class: "food-item-info" });
          const title = R.dom("strong", {}, foodItemName(f));
          const identity = R.dom("span", { class: "food-item-title" });
          const links = R.dom("span", { class: "food-item-links" });
          const notes = dishNotes(f, guestNotes.get(f.id), links);
          const hasRecipe = !!R.resolveRecipe(R.recipeTexts(f));
          if (hasRecipe || can("food", "edit")) links.append(recipeAction(f, hasRecipe));
          const text = R.dom("span", { class: "food-item-text" });
          text.append(title, assignmentBadge(claims));
          identity.append(text, links);
          const status = dishStatus(f, claim);
          if (status.icon || f.quantity_needed) identity.append(dishCounter(f, claim, status));
          info.append(identity);
          const buttons = R.dom("div", { class: "food-item-actions" });
          buttons.append(
            btn(
              "↑",
              T("food.messages.move_food_item_up"),
              () =>
                rpcAction(
                  "admin_move_food_item",
                  { p_food_item_id: f.id, p_direction: -1 },
                  T("food.messages.food_order_saved"),
                ),
              !!search || pos <= 0,
            ),
          );
          buttons.append(
            btn(
              "↓",
              T("food.messages.move_food_item_down"),
              () =>
                rpcAction(
                  "admin_move_food_item",
                  { p_food_item_id: f.id, p_direction: 1 },
                  T("food.messages.food_order_saved"),
                ),
              !!search || pos === items.length - 1,
            ),
          );
          for (const button of buttons.children) button.classList.add("food-order");
          const edit = btn(T("interface.messages.edit"), T("food.messages.edit_food_item"),
            () => openFoodEditor(f, edit));
          edit.setAttribute("aria-haspopup", "dialog");
          edit.dataset.editDish = f.id;
          buttons.append(edit);
          main.append(info, notes);
          const detail = R.dom("div", { class: "food-expanded" });
          const headerActions = R.dom("span", { class: "food-header-actions" });
          headerActions.append(buttons);
          info.append(headerActions);
          detail.append(dishHouseholds(f, claims, claim, foodVenueEligible));
          wrapper.append(main, detail);
          itemList.append(wrapper);
        }
        section.append(itemList);
        const children = R.dom("div", { class: "food-subcategories" });
        section.append(children);
        Object.assign(row, { section, children, heading, controls });
        (parent ? parent.children : list).append(section);
      }
      $("foodCategoryBar").hidden = !roots.length && !can("food", "edit");
      tabs.render(roots);
      selectCategory(active);
    }

    return { render, readDraft, languageFields, categoryNameFields, sessionFields, focusCategory, openMenu: sessionFood.openMenu, resetCategory: () => { active = null; } };
  }
  window.RSVP_ADMIN_FOOD = { create };
})();
