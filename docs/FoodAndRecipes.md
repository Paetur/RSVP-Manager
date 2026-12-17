# Food and recipes

## Choose when guests see food choices

Under **Home → Events → Features**, enable Food and start with **Collect interest**. With a single event menu, guests can save their Yes or No alongside attendance using **Submit responses**. When only the food question is due, they choose **Confirm food answer**. If several menus appear, guests confirm each menu separately.

When the menu is ready, open **Home → Food**, select **Open food choices** and confirm. The status changes to **Choose food**. Send eligible households their original invitation link again when appropriate. A household with a saved RSVP and Yes sees who is attending and the available food choices on the same page. Confirmed items appear under **You’re bringing** on later visits.

## Session menus and food deadlines

Set **Default food deadline** in **Home → Events → Event settings**. It is a reminder unless you select **Close food choices at the deadline**. Automatic closing stops guest changes to food interest, reservations and confirmation. Saved assignments stay visible. The RSVP deadline is independent.

In **Home → Venues → Sessions**, open the session and choose a Food setting. Editing the plan requires both Venues and Food edit access.

- **Use event menu** shares quantities, assignments and the event deadline. A household invited to several sessions sharing the menu answers once.
- **Separate menu** gives the session its own quantities, assignments, answers and confirmations. Choose **Use event default** to inherit both the deadline and closing rule, **Custom date and time** for a deadline in the venue’s time zone, or **No deadline**. A custom deadline has its own automatic closing checkbox.
- **No food** skips food coordination for this session.

For example, the [Dinner session](HouseholdsAndInvites.md#venues-and-sessions) closes RSVPs on 30 April and food choices on 5 May. The earlier Garden welcome uses the event RSVP deadline and has no menu.

Save the session before opening **Manage food** or **Food assignments**. You can also open **Home → Food** and switch from **Event menu** to a session with a separate menu.

1. In **Menu items**, choose dishes available at the venue and set the quantity needed for each one. Choose **Save**.
2. In **Households**, choose **Manage food access** to check which sessions the household can bring food to.
3. Choose **Assign food** to enter quantities or **Edit assignment** to correct an existing commitment. Save before switching menus. The assignment belongs to this menu only.

Resolve existing commitments before removing a menu or reducing a quantity below its reserved amount.

Dish names, recipes, translations and Food Groups come from the event menu. The Food feature and collection stage apply across the event. The sessions selected under **Food access** determine which households see the interest question and the detailed choices. To reopen just one separate menu, change its cutoff or choose **No deadline**. Confirmed households still need an organizer to correct their assignments.

## Check which households have food access

Open **Home → Food → Food access**. The list starts on **Allowed** and follows the group order from **Households**. Use **All**, **Blocked** or the search field to find households. **Food interest** shows the saved event answer.

1. Under **Sessions**, check the meals for each household. For example, check Dinner and leave Brunch unchecked for a household bringing food only to dinner. The first check enables food access. Clearing the last one turns it off. You can re-enable a blocked household by selecting any eligible session.
2. To change a session for several households, use its checkbox beside **Select all**. The count shows how many editable households have that session checked out of those currently shown. A dash means some are checked. Use the **All** filter to include both allowed and blocked households. Inactive sessions, sessions without food, uninvited households and protected commitments are skipped.
3. Review **Unsaved** for the number of changed households, including any you filtered out. Choose **Save** to apply the session edits together. If another organizer changed a setting, review the latest values before retrying. **Cancel** discards the draft after confirmation.

The list requires Food and Households view access. Editing session access requires Household and Food edit access and permission to view invitations. The same session checkboxes appear in **Household details**. Shared sessions use one answer and one set of quantities. Use separate menus for independent answers. Events without sessions have one event menu.

A session with **No food**, no invited guests or a decline from everyone invited offers no choices. A pending answer or an invitation without an RSVP question keeps the menu available. If a household declines every session that shares a menu, any earlier assignments remain read-only. Check **Preview** in Invites to see what that household sees.

![Food access for four households, with Select all checkboxes for Brunch and Dinner and individual choices below](images/ipad-food-access.png)

To work with a few households, open **Main → Invites → Responses**, choose **Select**, check the households and choose **Food access**. The dialog and its filters show only those households. [Follow up in Invites](HouseholdsAndInvites.md#find-households-to-follow-up-with)

In **Home → Venues → Sessions → Manage households**, **Invitations** controls who is invited to the session. The **Food** tab shows food access and saved interest for households with an invited guest. For a shared menu, **Manage food access** opens the event-wide list. For a separate menu, choose **Food assignments** to see that session’s households and commitments.

![Dinner’s Food tab shows access and interest for three invited households and a Food assignments link](images/ipad-session-food-access.png)

Edit the guest explanation at **Languages globe → Guests → Food explanation**. Configure the response after a saved Yes at **Guests → Food Interest Reply**, including an optional RSVP-deadline date placeholder and missing-deadline fallback. See [Languages](Languages.md#guests-food-text). The detailed list stays hidden throughout Collect interest.

Expand **Main → Overview** and choose **Yes**, **No** or **Unanswered** under **Food items → Food interest** to filter Invites. Click the active choice again to clear it. Each household counts once. For example, if Dinner has a Yes and Brunch still needs an answer, the household appears under **Unanswered**. Once Brunch has an answer, the household appears under **Yes** because it offered to bring food to Dinner. Changing food access preserves saved answers.

In **Invites → Responses**, **Food confirmed** means the household saved a Yes or No during **Collect interest**. Once you open **Choose food**, it means the household confirmed its selections. **Food pending** then shows households with access who still need to confirm. These filters require Food view access.

Changing the step does not publish the event or send invitations. Returning to interest hides the list while preserving commitments. Disabling Food hides its section and blocks guest food responses/reservations without deleting records. Other has its own enable switch.

Food explanations and replies are event-specific text, separate from shared interface wording.

## Categories, items and groups

**Food Groups** and **Food categories** have separate expandable boxes, each with its own Add section. Category headers show their own nonzero item count and picked/needed quantity. The direct sub-category count appears only when there is at least one; zero sub-categories are omitted. Arrows change saved sibling order; the pencil opens Name and Parent category side by side when space permits, with a matching translation globe beside Name and Save/Cancel below. Empty categories have a guarded Delete action at the editor’s lower right, opposite Save/Cancel. The category’s **+** opens a popup with **Add item** and **Add sub-category**; there is no separate sub-category button.

An item has a name, amount needed, unit, category, guest/admin notes and venue availability. Its pencil opens the editor. The globe beside Name opens translations; the pencil beside Unit manages units. Admin note sits under Unit and Guest note under Category. **Show to guests** is beside Cancel. Save applies changes; Cancel discards them. Translation dialogs preserve unfinished item/category drafts.

Admin notes are private to administrators with Food access. Guest notes appear in eligible guest views. Change category through the editor’s dropdown. Unit translations are shared rather than repeated for each item.

Category summaries omit zero item counts and zero-over-zero quantities independently. Nonzero capacity or commitments remain visible. Availability appears beside the item name; picked/needed quantity and unit appear underneath unless both quantities are zero. Hidden, Fully assigned and Available describe selection status. Increasing capacity above the picked quantity makes an otherwise eligible item available again. Items with commitments must remain visible until those assignments are removed. Expand all opens categories; Collapse all also closes nested items.

Delete removes an unused item after confirmation. Items linked to commitments, commitment history or Food Groups must be archived instead. Archiving preserves existing commitments and prevents new selections; Restore makes the item eligible again subject to its normal visibility, venue and capacity rules. Show archived records sits beside Expand all / Collapse all. Category deletion is blocked while any item (including archived items) or Food Group still belongs to it.

## Food Groups

Use **Add Food Group** to combine at least two existing items, such as chips and nuts. Enter the name in the selected interface language, choose a category and members, and save. Other-language names are preserved.

The group shows one name in your interface language when a translation is available. Its members appear underneath.

![Reception snacks with Chips and Nuts listed under one group name and a pencil at the right](images/ipad-food-groups.png)

Guests select one box that reserves one unit of **every member** atomically. Each item retains its own capacity, notes and recipe. An item belongs to at most one group. Resolve commitments before changing membership or ungrouping.

Use the pencil beside the group name to edit it. Searching the food list or switching **Show archived records** keeps the group draft open. Choose **Save** to keep changes or **Cancel** to discard them.

To remove a group, open its editor, choose **Ungroup items** and confirm. The individual items remain available.

![Food Group editor with Chips and Nuts selected, Save and Cancel on the left and Ungroup items on the right](images/ipad-food-group-editor.png)

## Commitments and venue eligibility

Names and quantities under an item are actual household commitments. Use **Add household**, the assignment pencil or **Remove assignment** to manage them. The same commitment appears in that household’s Food area; enter it only once.

Choose venues in the item editor. For bulk changes, use **Manage food** on a venue to open the assignment dialog and save your selected items. Other venue assignments are retained. Guests also need the appropriate session invitation and household food access.

## Guest flow

Guests confirm food interest alone or submit it with an outstanding RSVP. A saved Yes records interest without reserving an item. When choices open, eligible guests return through their original invitation link, check **RSVP** and choose items or groups. **Back to edit** retains reservations, and confirmation locks them. Later visits show confirmed items and quantities under **You’re bringing**. Guests can open **Food** if their [saved answers are folded](Guests.md#your-responses). An existing commitment stays in place if a guest needs help changing an answer.

## Recipes and translations

**Recipe ✓** means a recipe exists. **+ Recipe** starts a new recipe when none exists. Existing recipes open read-only with Print/Close and a pencil if you can edit. There is no separate Language text link beside an item: use its editor globe or the Languages page.

Read-only administrator and guest recipes share a dialog with **Print** and **Close**. Print opens your device’s print/PDF options. Closing returns focus to the link without moving the page. View-only accounts cannot edit recipes.

![A read-only rosemary cracker recipe with Print and Close controls](images/ipad-recipe.png)

After opening the recipe’s pencil, its editor provides **Save**, **Cancel** and **Preview**. Preview prints the draft; Save is still needed to retain changes. Viewing/printing never changes commitments.

## Sub-categories and guest quantities

Add category presents Name first and Parent category second. Choose its parent there, or select **Add sub-category** from a category’s **+** popup to prefill the parent. Its pencil lets you rename or move it. Category dropdowns show complete paths; stored item assignments and existing commitments are retained. Arrows reorder siblings. Move children and items away before deleting a category. Cycles and more than eight levels are rejected, including in restored backups. Category names remain unique throughout the event.

Guests see the nested categories, guest note, total needed quantity and remaining availability. They choose a quantity before selecting an individual item; changing a selected quantity updates its reservation. Concurrent capacity checks still apply. Existing Food Groups reserve one unit of every included item.

[All user guides](README.md)
