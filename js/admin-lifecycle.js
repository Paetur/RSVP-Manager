// Shared record lifecycle controls. Food/Tasks inspect current server bindings;
// household/guest/contact actions retain their original guards and RPCs.
(function () {
  "use strict";
  function create({
    R,
    T,
    getStore,
    isEditing,
    can,
    iconAction,
    managementRpc,
    reload,
    show,
  }) {
    function lifecycleControls(entity, record, onDone) {
      const store = getStore();
      const section = entity === "food_items" ? "food" : "other";
      if (!can(section, "edit")) return null;
      const host = R.dom("span", { class: "item-lifecycle-actions edit-only" }),
        bound =
          entity === "food_items"
            ? !!record.food_group_id ||
              store.claims.some((c) => c.food_item_id === record.id)
            : !!record.assigned_to?.trim() || !!record.household_id || !!record.session_id ||
              !!record.venue_id || record.status !== "open";
      const name =
        record.name_en || record.item || T("interface.messages.item");
      const run = async (button, restore = false) => {
        if (!isEditing()) return;
        button.disabled = true;
        try {
          const info = await managementRpc("admin_item_lifecycle", {
            p_entity: entity,
            p_id: record.id,
            p_action: "inspect",
          });
          if (info.archived && info.bound && !restore)
            throw Error(T("interface.messages.archived_record_linked"));
          const action = restore
            ? "restore"
            : info.bound
              ? "archive"
              : "delete";
          const task = entity === "other_items";
          let approved;
          if (action === "delete") {
            approved = await window.RSVP_INLINE.confirmDelete(name, {
              detail: task ? T("This permanently removes the task and its notes. You can’t undo this action.") : undefined,
            });
          } else {
            approved = await confirmArchive(name, action === "restore", task ? "task" : "item");
          }
          if (!approved) return;
          await managementRpc("admin_item_lifecycle", {
            p_entity: entity,
            p_id: record.id,
            p_action: action,
            p_expected_updated_at: record.updated_at || info.updated_at,
          });
          onDone?.();
          await reload();
          show(
            T(
              action === "delete"
                ? "interface.messages.record_deleted"
                : action === "archive"
                  ? "interface.messages.record_archived"
                  : "interface.messages.record_restored",
            ),
            "success",
          );
        } catch (error) {
          show(R.safeError(error), "error");
        } finally {
          button.disabled = false;
        }
      };
      const remove = R.dom(
        "button",
        { type: "button", class: "btn secondary" + (bound ? "" : " danger") },
        T(
          bound ? "Archive" : "interface.messages.delete",
        ).trim(),
      );
      remove.addEventListener("click", () => run(remove));
      if (!record.archived_at || !bound) host.append(remove);
      if (record.archived_at) {
        const restore = R.dom(
          "button",
          { type: "button", class: "btn secondary" },
          T("Restore"),
        );
        restore.addEventListener("click", () => run(restore, true));
        host.append(restore);
      }
      return host;
    }

    function confirmArchive(name, restoring, kind) {
      const message = restoring
        ? T(kind === "task" ? "The task will return to the active list with its saved assignment and status."
          : "The record will return to the active list.")
        : T(kind === "task" ? "The task will leave the active list. Its assignment and history will be kept. You can restore it later."
          : kind === "households" ? "The invitation link will be disabled. Records and history will be kept."
          : "The record will leave the active list. You can restore it later.");
      return window.RSVP_INLINE.confirm(message, {
        title: T(restoring ? "Restore “{name}”?" : "Archive “{name}”?", { name }),
        action: restoring ? "Restore" : "Archive",
      });
    }

    function archiveButton(entity, record) {
      const restoring = !!record.archived_at;
      return iconAction(
        restoring ? "restore" : "archive",
        T(
          (restoring ? "Restore " : "Archive ") +
            (entity === "households"
              ? "household"
              : entity === "guests"
                ? "guest"
                : "contact"),
        ),
        async () => {
          if (!isEditing()) return;
          const name = entity === "households" ? R.householdName(record)
            : entity === "guests" ? [record.first_name, record.last_name].filter(Boolean).join(" ")
            : record.contact_name || record.contact_value;
          if (!await confirmArchive(name || T("interface.messages.item"), restoring, entity)) return;
          await managementRpc("admin_set_archived", {
            p_entity: entity,
            p_id: record.id,
            p_archived: !restoring,
          });
          await reload();
          show(
            restoring
              ? T("interface.messages.record_restored")
              : T("interface.messages.record_archived"),
            "success",
          );
        },
        false,
        "edit-only",
      );
    }
    function deleteRecordButton(entity, record) {
      return iconAction(
        "delete",
        T(
          record.archived_at
            ? entity === "households"
              ? "Delete archived household"
              : "Delete archived guest"
            : entity === "households"
              ? "Delete household"
              : "Delete guest",
        ),
        async () => {
          if (
            !isEditing() ||
            (!record.archived_at && getStore().settings?.is_published)
          )
            return;
          const name =
            entity === "households"
              ? R.householdName(record)
              : [record.first_name, record.last_name].filter(Boolean).join(" ");
          if (!await window.RSVP_INLINE.confirmDelete(name)) return;
          try {
            await managementRpc("admin_delete_archived_record", {
              p_entity: entity,
              p_id: record.id,
            });
          } catch (error) {
            throw new Error(T(R.safeError(error)));
          }
          await reload();
          show(T("Record deleted."), "success");
        },
        false,
        "edit-only danger",
      );
    }

    return { lifecycleControls, archiveButton, deleteRecordButton };
  }
  window.RSVP_ADMIN_LIFECYCLE = { create };
})();
