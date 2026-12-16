# Households and invitations

## People and household details

Open Households to browse the nested list. Expand a household to see its guests. Household details keeps its primary-contact name/number/service and conditional Food caption visible collapsed or expanded. Expanded reading shows unlabelled address/landline, group path and invited sessions; use the household pencil to edit those details. Save or Cancel returns to the summary.

![An expanded household showing its group path, invited sessions and individual guest](images/ipad-household-details.png)

The top-level and relational-group headers have order arrows, an add icon and a pencil. Guarded Delete is at the lower right of each group editor, opposite Save/Cancel. Household and individual guest editors use the same footer layout for Archive/Restore/Delete; archived records can be opened for Restore while their data fields stay read-only. A top-level add icon creates a relational group in that section. A relational-group add icon opens Add household with both groups selected. There is no separate Add household section above the list. Top-level editing requires Settings edit access; relational groups and households require Households edit access.

Existing shared relational groups retain their links and are marked Shared group. Renaming or reordering one applies wherever it appears. New relational groups belong to the selected top-level group. Delete requires an empty group, including no archived households; a top-level group must also have no scoped relational groups, and at least one top-level group must remain.

Show archived records sits beside Expand all / Collapse all. The combined Households/Guests statistics box in Invites also shows configured top-level and distinct relational-group counts.

Parent–child grouping, indentation and saved order are kept when browsing invitations. Use the order arrows where available. Archive unused records when you want to retain their history.

Allow food in Household details controls whether the household may participate in food selection. Its food commitments are managed in the Food area for that household or under the food item itself.

## Venues and sessions

A venue is a place. A session is an activity at a place and time. Several sessions can use the same venue. Choose the venue timezone from the list. Session start and end times use that zone, or the event timezone when a session has no venue.

Open **Home → Venues**. Use the **Venues** tab to add and order places.

![The Venues tab showing two event locations](images/ipad-venues-sessions.png)

Use the **Sessions** tab to add and arrange activities. The editor groups the venue and local start and end times. Check **Details** for when a session was created or updated. Select **Manage households** in the editor, then use **Invitations** to add or remove household invitations in bulk. The **Food** tab shows saved interest and food access for households with an invited guest. Use **Manage food access** to edit the event-wide list after saving or cancelling any invitation edits. **Households → Household details** provides session checkboxes and **Individual guest exceptions**. Save applies the household details and changed invitations together.

![The Sessions tab showing two activities with their venues and times](images/ipad-sessions.png)

## Replies

Open **Main → Invites**, expand the household, and choose **RSVP** to see its current replies, Food Interest and response window. Expand **RSVP history** to see who submitted or changed replies, when, and which answers changed. Food history requires **Food** view access. Full administrators can also read private notes. Session invitations are under **Households → Household details**.

With **Invites** edit access, select **Edit RSVP** in the popup to record or correct attendance. Confirming your edits returns you to the current replies in the same popup. With **Food** edit access, you can also record or correct the household’s food answer. Edit dishes or quantities in **Home → Food** and remove any existing commitments there before choosing **I can’t bring food**.

If a household asks you to submit for them, answer all required attendance questions and select **Submit on behalf of household**. Check the answers and select **Submit and lock RSVP**. The original invitation link shows the saved replies, and Logs records who submitted them. If you have only some of the answers, use **Review changes** and **Confirm** to save them while the RSVP stays open. For a household that declines every invitation, the submission review shows when an unanswered Food Interest will be saved as No. Existing food answers and commitments are kept.

![Edit RSVP for a locked household with attendance, food interest and Add guest controls](images/ipad-edit-rsvp.png)

With **Households** edit access, select the pencil at the end of a guest row to open **Edit guest**. **Save** applies the guest details and updates the guest’s name in the RSVP rows. **Cancel** discards the guest-detail changes. Both return you to the pencil with the RSVP draft intact.

![Edit guest dialog opened from an attendance row in Edit RSVP](images/ipad-rsvp-edit-guest.png)

Use **Add guest** in **Edit RSVP** to add a forgotten spouse or child. They follow the household’s session invitations. If the RSVP is locked, record their required attendance answers before saving. Select **Review changes**, check the summary and select **Confirm**. Select **Add a note** during review to record private context in Logs. [Logs guide](Administrators.md#logs)

If a household misses the deadline for its first submission, open its **RSVP** popup and choose **Allow a late response** to set a new cutoff. Review and confirm the new deadline. You can add a private note.

The RSVP deadline in **Home → Events → Event settings** applies across the event, including invitations with sessions at several venues. Enter the deadline using the event timezone selected beside it.

## Preview the guest experience

Use the eye icon in the administrator toolbar to preview the landing page. In **Invites**, expand a household and choose **Preview** to open its invitation in a new tab before or after publication. Preview requires a signed-in administrator with view access to Households, Invites and Venues, plus Food when that feature is enabled. Reloading or closing the preview tab discards test replies, food selections and added guests.

While the event is unpublished, administrators with Household edit access can choose **Household** in an expanded Invites row to edit its details. New invitation codes are issued when you publish. Previously issued codes stay reserved. Prepare drafts from the Invites toolbar, then use the copy controls or expand a household to review its delivery. Sent remains a separate manual confirmation.

## Set up invitation templates

Open **Settings → Templates → Add template** and enter a name. Use the **Service** dropdown to select one or more of Email, Messages, WhatsApp, SMS and Manual. Use **Options** to select Subject, Message, Short Message and Picture as needed. Short Message is a single-line field for SMS transport. When it is off, SMS uses Message. SMS transport is text-only. Turning off an option hides its fields and placeholder help while retaining their wording. Use **Language tags** to select the household languages this template should match. Templates saved before language tags were introduced start with no tags. Open a saved template by selecting its title. The pencil opens the template for editing so you can save the appropriate tags. Deleting a template preserves existing delivery snapshots and history. An invitation prepared from a template records the exact template revision and shares stored picture bytes with other invitations using the same picture. Each household keeps its rendered wording, RSVP link, recipient and edits.

To test on your phone while the event remains unpublished, use **Test sharing** beside a saved template, or open its pencil to test an unsaved picture/text draft. The dialog uses example names and this installation's landing-page preview link (`#guest-preview=landing`), never a household invitation code. The landing preview retains its existing administrator sign-in and permission requirements. Choose yourself in WhatsApp or Messenger and check the picture/text/link. It creates no invitation or delivery record and does not mark anything Sent. Unsaved picture/text edits can be tested before Save.

Expand **Picture album** above **Invitation templates** to manage shared pictures. An optional **Invitation picture** accepts a JPEG under 1.4 MB. The application re-encodes it, removes embedded metadata and limits it to 2400 pixels. It is stored privately with the template and copied into new drafts for services that support pictures. You can replace or remove the picture in a draft. Saving a changed template does not change existing drafts or sent history. Cancel discards your picture edit; a failed save retains it for retry.

![An expanded invitation template with service, language tags, message placeholders and a sample picture](images/ipad-templates.png)

Use `{invitation_link}` in the message. You can also use `{household_name}` and `{event_name}`. New drafts fill these in automatically. For an individual draft, choose a named template or start with the invitation link. For bulk generation, language tags control which templates are eligible.

Use `Dear {contact_salutation},` in Subject, Message or Short Message to address the selected contact. New drafts use the contact guest’s saved salutation. A separate contact without a linked guest uses its saved name. Existing drafts and delivery history retain their saved wording.

## Invites overview

Open **Home → Main** and expand **Overview** above Invites. Swipe or scroll across the cards, or use the arrow buttons to move one column at a time. Choose a count to filter the household list. You can collapse Overview and keep the filters.

![Expanded Overview with household and guest totals and arrows to scroll through the cards](images/ipad-overview.png)

Keep **Main** open to see qualifying invitation visits, RSVP responses, and food changes update the Overview totals. You can still click any count that filters Invites. Live updates keep the current filters, selection, and open edits in place.

In the **Invites** card, click **No drafts**, **Review**, **Ready**, **Sent**, **Not seen**, **Seen**, **Waiting Reply** or **Replied** to filter the list. Click the active filter again to clear it. **No drafts** shows households without a current delivery. **Review** shows drafts. A household can have a sent invitation and a new reminder draft. In **New RSVP submissions**, expand **Sessions** and select a session to scope attendance counts and the matching households. Select it again to return to all sessions. Click **Attending**, **Not attending** or **Unanswered** to filter by those responses. A household with mixed answers can match more than one attendance filter.

Use the clickable **Top-level groups** and **Relational groups** in the Households card to narrow the list. **Top-level groups** starts expanded. **Relational groups** starts expanded when there are four groups or fewer. A relational parent includes its descendants. Multiple choices within a tree are combined, and the two trees can be used together. Click an active choice again to clear it. Select one or more rows in **Language** or **Services** to narrow the list. Deselect the last choice to show all households that match the other filters.

Open **Settings → Interface → Overview appearance** to select which cards appear and set their left-to-right order. Drag a card’s grip to reorder it, tap the grip for move actions, or focus it and press Up or Down. Select **Save** to apply the layout to your account on every screen size. **Reset to defaults** restores the starting order and visibility after saving. Hiding a card in Settings clears its filters.

### Choose an Invites view

| View | What to check |
|---|---|
| **Combined** | Start here for invitation and RSVP status side by side. |
| **Delivery** | Check recipients, services, drafts, sends, visits and last activity. |
| **Responses** | Review attendance, outstanding answers and Food. Open **Comment** under **Notes** to read a household’s message. |

The toolbar shows the current **Group by** and **Sort by** choices. Open **View** to show or hide fields for the current view. A checkmark means that field is visible. Each change takes effect immediately, and the menu stays open for more choices. Click outside or press **Escape** to close it.

![Invites sorted in descending order with grouping off and Notes unchecked in the Responses View menu](images/ipad-invites.png)

### Find households to follow up with

In **Combined**, choose **Seen** and then **Waiting** to find households with a recorded send and a visit but no RSVP answers. Open **Filters** (**More** on a phone) to combine invitation, visit, RSVP, Food, service and language filters. Choose **Incomplete** under **RSVP** to find households with some answers and no submitted RSVP. The quick counts update as you narrow the list.

![Waiting filter in Combined view on a phone with Select active](images/phone-invites-layout.png)

Choose **Search** beside **Select** to find a household or recipient. Close the field with **×** or **Escape** to clear the search. Switching views keeps your search, filters and selected households. Choose an active filter above the list to remove just that filter. **All** clears the filters and keeps your search. **Clear filters** clears both. Filtering a household out of the list removes it from the selection.

In **Responses**, choose the checked square (**Select**) beside **Search** and check the households you want to work with. Available actions depend on your access and the selection.

- **Prepare reminder** opens a separate draft for a household whose latest invitation is Sent and whose RSVP is still open. The event must be published. Review the wording and save the draft before [preparing it for delivery](#make-and-send-bulk-invites).
- **Allow a late response** opens the household’s RSVP editor. Enter a new cutoff, review and confirm. For either action, choose one household at a time when several qualify.
- **Food access** opens the [access list](FoodAndRecipes.md#check-which-households-have-food-access) for the selected households only.
- **Export CSV** downloads `rsvp-responses.csv` for the selected visible households. It includes household names, RSVP status, attendance counts and Food status when available. Comments and contact details stay out of the file. Keep it private.

### Customize the list

Invites lists active households containing guests. Choose **Group by → None** for a single list, **Relational** to follow the group order in Households, or **Service** to group by delivery method. Service grouping uses Messages, Email, WhatsApp, SMS and None. Messages is the default mobile route when no service was chosen. SMS retains an explicit SMS choice, and the None service uses templates tagged Manual.

Under **Sort by**, choose **Ascending** for household names from A to Z, **Descending** for Z to A, or **Last activity** for the most recent activity first. Sorting applies within each group or to the whole list when grouping is off. **Default** restores the usual order for the grouping. Neither menu changes your saved preferences. Set your default grouping under **Settings → Interface → Invites appearance**.

Open **Settings → Interface → Invites appearance** and choose **Phone** below 512 CSS pixels, **Tablet** from 512 to 1023 CSS pixels, or **Desktop** at 1024 CSS pixels and wider. Choose **Rows** and **Shown fields** for that screen. The **Preview** starts open and updates as you make changes. Choose **Save** to apply the settings or **Cancel** to discard the draft. The **Combined** view uses the saved row layout for the current screen.

![Tablet Invites appearance with two rows, relational grouping and a preview](images/ipad-invites-appearance.png)

A new account starts with **Relational** grouping and **Show Text button** on. **Phone** starts in **1 Row** with Household, Invitation and RSVP shown. **Tablet** and **Desktop** start in **2 Row**. The **Recipient** field starts off in the alternate Tablet and Desktop **1 Row** layouts.

**Reset to defaults** restores the Invites appearance saved before your first change with this feature. It restores all three screen profiles, **Group by** and **Show Text button** in the draft. Choose **Save** to apply the reset or **Cancel** to keep the current settings.

Tablet and Desktop include Service by default. In **2 Row**, Invitation shows the date and time of the latest qualifying visit, or the last sent time if no visit is recorded. Food appears beneath RSVP when available. In both layouts, expanding a household shows **Household**, **Invitation**, **RSVP** and **Preview** on the left, according to your access and the event’s publication status. Saved choices follow the administrator account. A failed save keeps the edit for retry.

### Check delivery and replies

Click the **Service** chip to copy the current recipient number or email. Click the draft’s main chip to open the household’s **Invitation → Drafts**. Check the details and use **Edit delivery** if needed. **Make invitation(s)** resolves the current RSVP link and moves an eligible draft to Ready on a published event. Click the Ready invitation’s main chip to copy it. For invitations with a picture, the chip tries to copy the picture and text together and falls back to text if necessary. Before the first qualifying visit, the **Text** button beside **Invitation** copies just the message and RSVP link. To hide it, turn off **Show Text button** under **Settings → Interface → Invites appearance** and save. Check the caption and RSVP link in the receiving app.

Expand a household and choose **Invitation** to open its delivery popup. **Current invitation(s)** shows the prepared or sent invitation and **Drafts** contains messages still being prepared. **Delivery logs** records sends with the time, administrator, service and subject where available. Expand a send to review its saved message and picture when available. **Change to Draft** returns a Ready invitation to Review and keeps its saved details. When no overview or list filter is active, **Inactive households** offers the archived or guestless household’s delivery history when available. Session invitations are in Household details. The Food summary filters by interest in either food stage when Food is enabled and you have access.

In Overview, **Sent** counts recorded sends. **Not seen** covers Ready and sent invitations without a qualifying visit. **Seen** includes households with a qualifying visit, even before sending is recorded. The summary beneath **Invites** shows these counts for the filtered list. The main Invitation chip shows **Seen** after one qualifying visit and adds the count after repeat visits, for example **Seen (2)**. For a Ready invitation, clicking the chip copies the invitation. For a draft, clicking it opens the draft for review.

The RSVP column shows **Replied (0/4)** for a submitted household with zero attending out of four invited RSVP slots. Selecting a session scopes both numbers to that session. In **2 Row**, the second line shows the saved food response or selected quantity when available.

Expand a household to see **Last sent**, its first and most recent invitation visits, and its qualifying visit count. Opening the household or returning to Main refreshes these figures and the row’s visit label. **Invitation opened** in Logs records link loads, grouped within 15 minutes. RSVP and Sent status are managed separately.

Drafts can be prepared while unpublished. They use `{invitation_link}` until a link can be resolved. Preparing a Ready invitation, opening a messaging app from a delivery record and recording sending require a published event. **Delete** removes an eligible draft’s message and recipient details while retaining its status history. See [Privacy cleanup](Backups.md#privacy-cleanup) for content left by older deletions.

## Make and send bulk invites

In **Combined** or **Delivery**, choose **Select** to reveal the row checkboxes, the header checkbox and the counter. The counter shows selected households over visible eligible households. The header checkbox selects or clears the visible selection. Use **Clear** beside the batch buttons to clear the selection, or choose **Done** to exit selection mode. Hiding a row clears its selection.

1. Choose **Make draft(s)**. Each selected household with no current delivery and exactly one matching service and language template gets a draft. A selected Ready invitation returns to Draft with its saved details. New and returned drafts are available under **Review**. The result reports missing or ambiguous template matches.
2. Choose **Review**, check the drafts you want to prepare and use **Make invitation(s)**. You can also open a draft and do this individually. Resolve any missing recipient, template or RSVP link details before continuing.
3. Choose **Ready** and copy the recipient with the **Service** chip. Copy the invitation with its main chip, labeled **Invitation** or **Seen (count)**, or use **Text** if shown to copy the message alone. Then check the picture, caption and RSVP link in the intended chat before sending.
4. Back in RSVP Manager, check the Ready households you sent to and choose **Mark sent** to record your confirmation.

Invites shows **Recording…** until the database confirms. You can keep searching, copying invitations, and marking other households sent while the queue runs in the open tab. If a row shows **Retry**, it checks the saved invitation first and records it only if needed. Retry only records the confirmation in RSVP Manager.

Draft and invitation preparation show a spinner and progress message beneath the batch buttons. The result or error appears in the same place. Before publication, the toolbar explains that publishing activates sending.

![The Invites toolbar shows the publishing notice and draft progress together](images/ipad-invites-batch.png)

With Apple Shortcuts enabled, open **Invites → iPhone Shortcuts** in its own box above the invitation list to review Ready WhatsApp invitations and select a batch. Creating a batch requires a published event, a trusted HTTPS website and API, and sending permission. Continue the review and launch steps in that box. Native Runner device acceptance remains pending. Sharing or preparing a batch leaves Sent confirmation to the organizer.

## Send an invitation or reminder from Households

Open the household’s delivery panel in **Households** for these sharing and confirmation options.

1. Prepare a delivery draft and check the recipient, message and private link.
2. Save it as ready when it is correct.
3. Use **Share invitation** to review the recipient/message, then tap **Share invitation** in the dialog to open your system share sheet. Choose an available app and the displayed recipient. Alternatively, use the existing Mail, Messages or WhatsApp handoff.
4. Review it in that app and tap Send.
5. Return to RSVP Manager and record that you sent it.

A successful system share handoff adds a separate **Share handoff completed** entry under invitation activity in the administration log. This is the browser’s report of a handoff, not proof of sending or delivery. Cancelling does not add a handoff entry. If logging fails after sharing, use **Retry logging**; it records the same handoff without sharing again. **Record as sent** remains your manual confirmation.

The native share sheet requires HTTPS and browser/device support. Its destinations depend on installed apps; Apple Messages handles iMessage/SMS according to your device configuration. The website cannot identify the chosen app or recipient. Note the actual app when recording sending; use Manual delivery for apps without a dedicated channel, such as Messenger. Unsupported browsers offer **Copy message**.

For a draft with a picture, the share dialog previews it and offers **Share picture and text**, **Share picture**, and **Copy message**. Some Apple/app combinations accept only one part of a combined share. If the picture or text is missing in WhatsApp or Messenger, share the picture separately, copy the message and paste it into the destination app. Keep the invitation link in the message and check both before sending. Direct Mail/Messages/WhatsApp composer links carry text only; use the native share dialog for a picture. The website cannot confirm which parts the receiving app retained.

Pictures are included in application backups and private saved delivery snapshots. Full backup files still have the existing size limit; pictures and repeated delivery history count toward it. Actual iPhone/iPad WhatsApp and Messenger behavior needs device acceptance. This feature does not publish an event or mark a message Sent.

Opening an app does not send the message or mark it as sent. The delivery log records your manual confirmation; it does not provide provider delivery or read receipts.

A reminder is a new draft. It does not change the original sending record.

Editing invitations and sending them are separate permissions. Someone may be allowed to prepare drafts without sending, or send a prepared invitation without editing it.

Session invitations are in **Households → Household details**, using the household’s Save/Cancel controls. Individual guest exceptions retain Follow household / Invited / Not invited, and RSVP history protects invitation changes. After publication, the Ready invitation’s copy chip includes the current private RSVP link.

## Guest and household contact details

Use a guest’s pencil to enter their Phone, Mobile and Email. Choose Email, SMS or WhatsApp as their preferred method, or leave it unspecified. SMS and WhatsApp use the guest’s Mobile number.

Under **Household details**, use **Add Contact** to choose an active adult in your household or from the guest list, or add a contact separately. Save the household to apply the choice. New invitation drafts can use the primary guest’s current details. The household itself still has a Landline and Postal address.

In **Add Guest** or **Edit guest**, open **Name display** to follow the system default or override titles and repeated surnames for that guest. The choices apply to the guest’s invitation page and to the corresponding chips in new invitation salutations. In **Invitation salutation**, use **{…}** to insert a chip, click its **×** to remove it, or drag it to a different position. You can type your own text between chips. The preview updates as you edit. **Use default format** restores the Title, First name and Last name chips.

To greet a guest as “Mom”, enter `Mom` in **Salutation or nickname** and use the **Nickname** chip as the format. The **Relation** chip uses the guest’s existing **Relation** field. Save the guest, select them as the household contact, then create a draft from a template that uses `{contact_salutation}`. A format with no available values falls back to the guest’s name.

Guest lists show adults first, then children, using saved manual order within each section and alphabetical order where no position is saved. Row arrows move people within their adult/child section; changing status or adding a person appends them to the appropriate section. Admin, invitation, review and confirmed lists use the same policy. Household arrows reorder siblings, including child households.

## Delete an unused archived record

**Delete** is available on household and guest rows while the event is unpublished. Once published, archive a record first and turn on **Show archived records** to find **Delete** next to **Restore**. Move or delete a household’s guests and child households first. Records with dependent activity, such as RSVP history or delivery records, must stay archived. Retired codes stay reserved and administration log entries are retained.

[All user guides](README.md)

## Guest RSVP comments

Guests can add one optional household comment while reviewing attendance, for example dietary requirements. Find it under **Invites → household → RSVP**. Confirmation stores it with the original submission for reference and full application backups. Administrators can add a separate private note in Logs when making a correction.

## Food-interest follow-up

With Food enabled and Food View permission, click **Yes**, **No** or **Unanswered** under Food interest in the **Food items** statistics box to filter Invites. Click the active choice again to clear it. Search, other filters and household hierarchy order are retained. This summary is available during both Collect interest and Choose food. Each household’s row shows its stored answer, including a **No** saved when everyone declined the invitation. The Food items summary counts active households with active guests. Food reservations and access to the detailed list are managed separately.

## Placeholder categories and correction

Settings → Placeholders and the field's {…} help use category tabs and search. Field help offers only tokens supported by that field. Choose Event, Household, Venue or another available category; there is no context dropdown.

If a template identifies a retired `{invite-deadline}` token, choose its explicit replacement with `{rsvp_deadline}`. A signed offset such as `:+4` is retained. This changes only the current draft; Save applies it and Cancel discards it. Stored templates are not rewritten automatically, and unsupported tokens remain rejected.
