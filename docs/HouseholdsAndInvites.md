# Households and invitations

## People and household details

Open **Home → Households → Active** and expand a household. The **Household details** row shows the primary contact. Expand it to see the language, group and invited sessions. If only some guests are invited to a session, their names appear beside it. Sessions, Food access and Accommodation access appear only when assigned. Empty address and notes fields stay out of the overview.

When you have access to Invites and the household has invitation records, open **Invitation delivery** beneath **Contacts** in **Household details** to see the current invitation and delivery history.

**Guests** and **Child households** start collapsed. **View by → Details** shows a count and up to three names. **Compact** keeps the count and hides the name preview until you expand the row. Open either row independently. Child households appear only when the household has active children. Search opens the path to a matching household or guest. Clear the search to return to the previous view.

Where guest additions are allowed, choose **Add guest** beside **Guests**, or **+** on a small screen. To edit a guest, expand **Guests** and choose the pencil beside their name. Both actions open a popup with **Save** and **Cancel** at the bottom.

**Guest**, **Contact details** and **Invitation salutation** start expanded. Open **Additional details** for dietary requirements and notes. Saving a new guest opens the guest list. Cancelling leaves the list as you found it. Save or cancel pending changes before archiving or deleting a guest.

Choose the pencil on the **Household details** row, just above **Add guest**, to open the same editor as **Main → Invites → Household**. Each section expands independently. **Save** and **Cancel** stay visible as you scroll. Cancelling discards the draft.

| Section | Default | Contents |
|---|---|---|
| Grouping | Collapsed | Both groups and the parent household |
| Household | Expanded | Name, language, primary contact and preferred invitation format |
| Additional details | Collapsed | Landline, address and notes |
| Invitations | Expanded | Sessions, individual exceptions, food access, accommodation access by venue and any requests you can view |

In **Household**, check the primary contact and **Preferred invitation format**. New invitations follow the primary contact’s preference unless you choose a different format for this household. You can also [change the format for one invitation](#prepare-one-invitation). An existing draft keeps its saved recipient and format.

Under **Session invitations**, select the sessions for the household. Open **Individual guest exceptions** to change who gets an invitation. A guest can **Follow household**, be **Invited** or be **Not invited** for each session. Once someone has replied, you can still [add a new session](#extend-an-invitation-after-a-reply).

Under **Food access**, check the sessions where the household may bring food. Only active sessions with a menu and at least one invited guest are available. A guest invited through an individual exception also counts. Editing these choices requires edit access to both Households and Food.

For example, a household that confirmed dinner can also attend brunch without bringing a dish. Check **Brunch** under **Session invitations** and leave it unchecked under **Food access**. Then choose **Save**.

![Household details with a confirmed dinner, an invitation extended to brunch, food access for dinner and an accommodation request at Orchard Hall](images/ipad-household-details.png)

Selecting the first meal enables food access. Clearing the last hides food questions and dishes while preserving previous answers. If a commitment locks a choice, review the assignments under **Food** first. An event without sessions offers just **Event menu**. [Session menus and food deadlines](FoodAndRecipes.md#session-menus-and-food-deadlines)

### Organize households

**Active** opens on **All**. When the event has more than one top-level group, choose a group tab to see just its relational groups and households. Each tab counts matching active households as you search. A parent can appear for context even when only its child matches. Each relational group has a compact heading with its household count. Expand the heading to see the households or use the pencil at the end of the row to edit the group.

**Expand all** opens groups, households and **Child households** in the current view. **Household details** and **Guests** stay as you left them for each household. **Collapse all** closes every level, including both of those panels.

![Expanded household with separate rows for household details, guests and child households](images/ipad-household-groups.png)

Choose **Order** beside **Search** to show the move arrows for groups, households and guests. Return to **All** to reorder top-level groups. Choose **Order** again to hide the arrows. Clear any search before reordering.

Choose **+** beside **Order** or on a group row, then select **Add household** or **Add group**. In **All**, the toolbar popup lets you choose a top-level group. On a group tab it uses the selected group.

- **Add household** fills in the top-level group and, when you start from a relational group, that group too. **Grouping** starts expanded so you can change either choice or select a parent household. Enter a name, select sessions under **Invitations** and choose **Create household**. **Cancel** discards the draft. Empty households have no invitation code. Add a guest before preparing an invitation.
- **Add group** creates a relational group under the selected top-level group. Using **+** on a relational group creates another group alongside it. Enter a name and choose **Save**.

Use the pencil beside the selected tab or on a group row to edit its name. Editing top-level groups requires Settings edit access. Editing relational groups and households requires Households edit access.

Open a group editor to find **Delete** opposite **Save** and **Cancel**. In **Households**, use the household pencil to find **Archive** and **Delete**. Save or cancel pending changes first.

Existing shared relational groups retain their links and are marked Shared group. Renaming or reordering one applies wherever it appears. New relational groups belong to the selected top-level group. Delete requires an empty group, including no archived households. A top-level group must also have no scoped relational groups, and at least one top-level group must remain.

**Archived** lists households with their guests and contacts. Archiving a household disables its invitation link and keeps its guests attached. Restoring the household preserves each guest’s earlier archive status. Guests and contacts archived individually under active households have their own section here. Use **Restore** to return a record to active use.

Full administrators can search **Deleted** for a read-only history of removed households, including guest names, who deleted the household, when and how many codes remain reserved, where recorded. Deletion is permanent. [Review the history of an invitation code](Administrators.md#invitation-codes).

Parent–child grouping, indentation and saved order are kept when browsing invitations. Use the order arrows where available. Archive unused records when you want to retain their history.

## Import and export households

Open **Home → Households → Import/Export** with Household edit access. Use this to add people to an existing event or reuse a guest list for a new one. The event settings, website address and existing households stay unchanged.

### Export a selection

Choose **Export**. Active households start selected. Search by household, guest or group and use **Select all** to change the visible rows. Clear the search and review the total before choosing **Export selected**. Choose **JSON** for a transfer between RSVP installations or **CSV** for a spreadsheet. Store the download privately. It contains personal contact details.

![Three of four households selected for JSON export, with guest and contact counts beside the file format](images/ipad-household-transfer.png)

Files include active guests and contacts, invitation preferences, languages, groups and addresses. To keep a parent relationship or a primary guest from another household, select both households. Archived records, private notes, dietary details, invitation codes, session invitations, Food and Accommodation access, responses and history stay out of the file.

In CSV and JSON, the optional household field `invitation_method` can be blank to follow the primary contact. Use `messages` for **Photo & Text**, `whatsapp` for **Photo & Text** with **Use WhatsApp** selected, `sms` for **Text-Only** or `email` for **Email**. Keep the value consistent across rows for the same household. The guest field `preferred_contact_method` and separate contact field `preferred_method` use the same values. Existing postal and manual contacts can also retain `postal` or `manual` in `preferred_method`.

### Import a list

1. Choose **Import → Choose file**. For a new spreadsheet, download **CSV template**, replace the examples and save a comma-separated UTF-8 file. Repeat the same `household_key` for guests living together. Use a different key for each household. Keep phone columns as text.
2. RSVP checks the file against the destination database. Choose a top-level group or language for unmatched entries when prompted. Missing relational groups are created when compatible. Review any unassigned groups or links.
3. Check the names and counts. Duplicates are unavailable for selection. A matching household name, or a matching guest name with the same email or mobile, counts as a duplicate. The check includes archived records and earlier rows in the file.
4. Choose **Import selected** and confirm. RSVP checks the selection again and saves the whole batch together. **Cancel** leaves the database unchanged. In **Household details → Invitations**, assign the new households to sessions and check Food and Accommodation access. On a published event, eligible households receive fresh invitation codes. Import sends no messages.

Use up to 500 households and 5,000 guests and contacts combined per batch. The file and the submitted data each have a 2 MiB limit. To restore event settings and planning data as well, see [Partial backup and restore](Backups.md#start-with-an-existing-guest-list).

## Venues and sessions

A venue is a place. A session is an activity at a place and time. Several sessions can use the same venue. Choose the venue timezone from the list. Session start and end times use that zone, or the event timezone when a session has no venue.

Open **Home → Venues**. Use the **Venues** tab to add and order places.

![The Venues tab showing two event locations](images/ipad-venues-sessions.png)

Translate venue names and guest notes under **Languages → Venues**. Use the **Sessions** tab to add and arrange activities. With edit access, expanding a venue or session opens its editor. Check the venue, start and end times, [RSVP deadline](#session-deadlines) and [food menu and deadline](FoodAndRecipes.md#session-menus-and-food-deadlines). **Details** shows when the session was created or updated.

![Dinner session with a custom RSVP deadline, separate menu and food deadline](images/ipad-sessions.png)

Choose **Manage households → Invitations** to add or remove household invitations in bulk. The **Food** tab shows access and saved interest for households with an invited guest. Save or cancel invitation edits before opening the matching event or session menu to manage food.

## Accommodation assistance

1. In **Home → Events → Features**, enable **Accommodation**. Expand the options beside it and leave **Require an answer** unchecked for optional replies. Check it to require one answer per venue when someone in a household with access accepts an invitation there. Save the card.
2. Open **Home → Venues → Venues**. Select **Offer accommodation assistance at this venue** for each location where you can help and save the venue.
3. Open **Home → Accommodation → Manage**. Access starts unchecked. Use **All**, **Allowed** or **Blocked**, choose a group or search by household name. You can check a single household or use **Select all** for a venue. Each venue’s count covers only eligible households in the filtered list.
4. Review the number of unsaved households and choose **Save**. Your edits stay in the draft across filters. **Cancel** discards the batch after confirmation. A household needs an invited guest who has not declined every session at that venue. Individual invitations and exceptions count.
5. Use the household’s **Preview** in Invites to check the **Accommodation** box below the invitation. Guests review all changed venues together with any RSVP and Food answers. Guests can [request help](Guests.md#accommodation) before submitting an RSVP. One answer covers all sessions at the venue. Declined and deferred sessions do not trigger the requirement. Guests can choose **No, thanks** or **Not sure yet**.

![Manage with two venues, one unsaved change and an existing request at Orchard Hall](images/ipad-accommodation-manage.png)

For selected households, use **Main → Invites → Responses → Select → Accommodation access**. For one household, choose the household’s pencil and edit **Invitations → Accommodation access**. **Manage accommodation** in a saved venue or session opens the corresponding list. You can also use **Sessions → Manage households → Accommodation**. A change there applies to the whole venue.

### Follow up on requests

In **Main → Overview**, select **Accommodation follow-up** to see outstanding requests for the selected venue. The count includes households that answered Yes or Not sure yet, even after you contact them. Marking a stay **Arranged** removes it from the follow-up count. You can also open **Home → Accommodation → Requests** and filter by venue, household or status.

Update **Requested** to **Contacted** or **Arranged** and choose **Save**. These are organizer tracking labels. No booking or message is sent. If access is withdrawn or everyone declines the venue, find the saved answer under **Inactive**.

The list requires access to Venues, Households and Invites. Changing access or updating a status requires edit access to Households and Invites. Turning the feature off keeps previous answers. Accommodation records also prevent permanent household deletion.

## Extend an invitation after a reply

1. In **Households → Household details**, choose the pencil. Under **Session invitations**, check the new session marked **Extend invitation**. To invite several households, open **Venues → Sessions → Manage households → Invitations** for the new session instead.
2. Check **Food access** for the new session, then **Save**. The household keeps its existing invitations, replies and guest exceptions. You can find the change in **Logs**. A session that requires no RSVP leaves a completed RSVP confirmed.
3. For a session that needs an answer, let the household know to open its **existing private link**. Saving does not send a message. The original replies stay locked and existing food commitments remain in place. Check **Preview** to see the new question. If its deadline has passed, use **Allow a late response**.
4. To record the new answer yourself, use **Main → Invites → RSVP → Edit RSVP**. Check the saved replies, fill in the missing answers and choose **Submit on behalf of household**. Review and choose **Submit and lock RSVP**.

**Extend invitation** is available for an active session with no previous replies when nobody in the household is already invited and at least one guest follows the household default. Existing guest exceptions still apply.

In **Main → Invites → Responses**, choose **Partially confirmed** to find households that submitted a reply and still have an open RSVP. This can happen after an extension or when sessions have separate deadlines. Select a session in **Overview** to check that session’s status. Once the remaining replies are confirmed, the household returns to **Replied**.

## Needs attention

This tab is off by default. An administrator can enable it under **Settings → Interface → General → Experimental → Needs attention**. Save to apply the change for all organizers.

Under **Main → Invites**, open **Needs attention** beside **Responses**. The number on the tab counts households matching your search, session and filters. A household with several outstanding answers counts once.

Choose **Overdue** to see households with at least one missed deadline. Their other open questions stay visible alongside it. **All** brings back the full follow-up list within the same search and filters.

- **Waiting for household** shows open RSVP questions, food answers and required accommodation answers.
- **Organizer follow-up** shows invitations to send, overdue answers and accommodation requests that still need attention. A request for help does not make a household overdue.

Choose the linked session or venue to open the existing invitation, RSVP or accommodation controls. The dates respect session deadlines, event defaults and RSVP extensions. Optional accommodation questions, declined venues and arranged stays do not add to the overdue count.

![Needs attention with three households, two overdue and one to check before sending](images/ipad-needs-attention.png)

### Before sending

Open **Main → Invites → Needs attention → Before sending**. This filter checks unsent invitations and active households with guests who may still need an invitation. Search and session filters apply. It leaves the Needs attention badge and overdue count unchanged.

- **Blocked** means a contact, matching template or session invitation is missing, or a saved invitation needs correction.
- **Review** flags an expired deadline, a disabled household language, a fallback headline, a choice between templates or Accommodation access without a matching venue.
- **Ready** means the checks available to you found no issue. Choose **Invitation** to continue.

Select an issue to open the relevant controls. The checks use your administrator permissions. Existing drafts use their saved recipient and message, even if the original template has changed. Checking a household never sends an invitation or marks it sent.

## Replies

Open **Main → Invites**, expand the household, and choose **RSVP** to see its current replies, Food Interest and response window. Expand **RSVP history** to see who submitted or changed replies, when, and which answers changed. Food history requires **Food** view access. Full administrators can also read private notes. Session invitations are under **Households → Household details**.

With **Invites** edit access, select **Edit RSVP** in the popup to record or correct attendance. Confirming your edits returns you to the current replies in the same popup. With **Food** edit access, you can also record or correct the household’s food answer. Edit dishes or quantities in **Home → Food** and remove any existing commitments there before choosing **I can’t bring food**.

If a household asks you to submit for them, answer all required attendance questions and select **Submit on behalf of household**. Check the answers and select **Submit and lock RSVP**. The original invitation link shows the saved replies, and Logs records who submitted them. If you have only some of the answers, use **Review changes** and **Confirm** to save them while the RSVP stays open. For a household that declines every invitation, the submission review shows when an unanswered Food Interest will be saved as No. Existing food answers and commitments are kept.

![Edit RSVP showing confirmed dinner attendance and a pending brunch reply for the same guest](images/ipad-edit-rsvp.png)

With **Households** edit access, select the pencil at the end of a guest row to open **Edit guest**. **Save** applies the guest details and updates the guest’s name in the RSVP rows. **Cancel** discards the guest-detail changes. Both return you to the pencil with the RSVP draft intact.

![Edit guest dialog opened from an attendance row in Edit RSVP](images/ipad-rsvp-edit-guest.png)

### Add a guest after confirmation

With **Invites** and **Households** edit access, choose **Edit RSVP → Add guest** and enter the new guest’s name. Each active session starts on **Follow household**. Choose **Invited** or **Not invited** to make an exception for this person only. For example, a child can join the ceremony and skip dinner.

Answer for each invited session that already has a confirmed RSVP. For open sessions you can leave attendance **Pending**. Information-only sessions need no answer. Adding a guest keeps existing replies, Food commitments and Accommodation answers intact.

Choose **Review changes**, check the guest’s invitations and answers, then select **Confirm**. **Back** returns to the draft. **RSVP history** shows the new guest and their exceptions. Use **Add a note** during review to record private context in [Logs](Administrators.md#logs).

## Session deadlines

Set **Default RSVP deadline** in **Home → Events → Settings** using the event time zone. With multiple active sessions, expand **Default deadlines** to see this setting. Sessions inherit it unless you choose an override. Under **Home → Venues → Sessions**, expand a session with **RSVP required** checked and choose its **RSVP deadline**.

- **Use event default** follows any changes to the event deadline. A blank event deadline leaves the session open.
- **Custom date and time** sets a deadline in the venue’s local time, or the event time zone if the venue has none. Check the time after changing venues.
- **No deadline** keeps the session open even when the event deadline passes.

When all invited sessions use the event default, the household submits all its attendance answers together. When a session has its own setting, the household can confirm one or more sessions and return to answer the others. Each confirmed session locks its answers for all invited guests. A missed deadline leaves unanswered guests pending. It never counts them as declining.

Open the household’s **RSVP** popup and choose **Allow a late response** to extend the time for outstanding replies. A later existing cutoff stays in effect. This does not reopen confirmed answers. Use **Edit RSVP** for corrections. The invitation placeholder `{rsvp_deadline}` uses the event default. Set [food deadlines and assignments](FoodAndRecipes.md#session-menus-and-food-deadlines) separately.

## Preview the guest experience

Use the eye icon in the administrator toolbar to preview the landing page. In **Invites**, expand a household and choose **Preview** to open its invitation in a new tab before or after publication. Preview requires a signed-in administrator with view access to Households, Invites and Venues, plus Food when that feature is enabled. Household Preview uses the household’s invited sessions, saved replies and access to Food and Accommodation. Reload it after changing the household. Reloading or closing the preview tab discards test replies, food selections, accommodation requests and added guests. Sample preview uses a fictional guest with access to all active sessions.

Before or after publication, administrators with Household edit access can expand a row in **Invites** and choose **Household** to edit its details. New invitation codes are issued when you publish. Previously issued codes stay reserved. Choose **Invitation** on that row to prepare one invitation, or use **Select** in the toolbar to work on several households.

## Choose an invitation format

The format determines what goes into the invitation. You still choose where to send it.

| Invitation format | Contact | What to expect |
|---|---|---|
| **Photo & Text** | Mobile number | The full message and optional picture for iMessage, RCS, WhatsApp or a social app. |
| **Text-Only** | Mobile number | SMS uses **Short Message** when enabled, otherwise **Message**. Pictures are omitted. |
| **Email** | Email address | A subject and message. Check the picture separately if you include one. |

For **Photo & Text**, select **Use WhatsApp** if you plan to use the WhatsApp handoff or [iPhone Shortcuts](ShortcutOrganizer.md). Leave it clear to choose an app when sharing. Both choices use the same templates. Selecting WhatsApp does not send the invitation or add it to a batch.

## Set up invitation templates

Open **Settings → Templates → Add template** and enter a name. Choose a preset to set the invitation format and its starting options.

| Invitation preset | Selected options |
|---|---|
| Photo & Text | Message, Picture |
| Text-Only | Short Message |
| Email | Subject, Message, Picture |

To use one template for multiple [formats](#choose-an-invitation-format), select them in **Invitation formats** and adjust the **Options** checkboxes. For example, include a picture and full message for **Photo & Text** and a shorter version for **Text-Only**. Switching presets retains the wording and picture in the editor. Check the selected options before saving.

Use **Language tags** to select the household languages this template should match. To update a saved template, open its title and choose the pencil. Check older templates for missing language tags. Templates previously tagged **Messages** or **WhatsApp** both match **Photo & Text**. Existing **Manual** templates keep their original setting.

Each prepared invitation records the template revision, wording, RSVP link, recipient and edits. Invitations using the same picture share its stored image data. Editing or deleting a template leaves existing drafts and delivery history intact.

To test on your phone while the event remains unpublished, use **Test sharing** beside a saved template, or open its pencil to test an unsaved picture/text draft. The dialog uses example names and this installation's landing-page preview link (`#guest-preview=landing`), never a household invitation code. The landing preview retains its existing administrator sign-in and permission requirements. Choose yourself in WhatsApp or Messenger and check the picture/text/link. It creates no invitation or delivery record and does not mark anything Sent. Unsaved picture/text edits can be tested before Save.

Expand **Picture album** above **Invitation templates** to manage shared pictures. An optional **Invitation picture** accepts a JPEG under 1.4 MB. The application re-encodes it, removes embedded metadata and limits it to 2400 pixels. It is stored privately with the template and copied into new **Photo & Text** and **Email** drafts when **Picture** is enabled. You can replace or remove the picture in a draft. Cancel discards your picture edit. If a save fails, you can retry with the same picture.

![A dinner template with the Photo & Text preset, English language tag, Message and Picture options and Choose from album](images/ipad-templates.png)

Use `{invitation_link}` in each message, including **Short Message**. You can also use `{household_name}` and `{event_name}`. New drafts fill these in automatically. RSVP matches templates by invitation format and household language. Individual drafts let you choose between matches. Bulk drafting skips households with multiple matches.

Use `Dear {contact_salutation},` in Subject, Message or Short Message to address the selected contact. New drafts use the contact guest’s saved salutation. A separate contact without a linked guest uses its saved name. Existing drafts and delivery history retain their saved wording.

## Invites overview

Open **Home → Main**. **Overview** fits up to three summaries side by side. By default, four summaries put **Invitations** above **RSVP**. With five, **Food interest** also sits above **Accommodation follow-up**. A summary with its own column lists each status and count on a separate line. Paired summaries show their counts side by side. Narrow screens use one column with compact counts.

Select a delivery, attendance or food count to filter **Invites**. Select it again to clear that filter. Collapsing Overview keeps your filters in place.

Food interest appears when at least one household can answer. Accommodation appears when there is a request, including a stay already arranged. The progress bar shows how many stays are arranged. Choose **Requested**, **Contacted** or **Arranged** to open the matching requests. Sessions at the same venue share accommodation requests.

**[Tasks](Other.md#review-progress)** appears when there are tasks in scope, including completed tasks. The Tasks heading opens the list for the selected session. Each count opens the corresponding task filter. Your invitation filters stay in place.

![Overview showing two of three invitations sent, three of five session replies and one of two food replies](images/ipad-overview.png)

When several sessions require an RSVP, select a session above the summaries to see just its guests and households. **All sessions** counts each guest once in the header. The RSVP bar counts each answer requested, so a guest invited to two sessions has two replies to give. A household with mixed answers can appear under both **Attending** and **Not attending**.

**Invitations** shows how many households have a recorded send. **Food interest** counts eligible households that answered Yes or No. A session without food hides food interest. Qualifying visits, RSVP responses and food changes update the totals while Main is open, keeping your filters, selections and edits in place.

Open **Breakdown** for groups, languages, invitation formats, delivery stages and RSVP status. Choose **No drafts** for households without a current delivery or **Review** for drafts. A household can have both a sent invitation and a reminder draft. **Partially confirmed** finds households with an open RSVP after submission. Event-wide totals for submissions and food items appear when no individual session is selected.

Use the clickable **Top-level groups** and **Relational groups** under **Groups** to narrow the list. **Top-level groups** starts expanded. **Relational groups** starts expanded when there are four groups or fewer. A relational parent includes its descendants. Multiple choices within a tree are combined, and the two trees can be used together. Click an active choice again to clear it.

Select one or more rows in **Language** or **Invitation formats** to narrow the list. **Photo & Text** includes WhatsApp. Choose **Needs contact** to find households without a usable format and recipient. Check the [primary contact](#guest-and-household-contact-details) and the household’s preferred format. Deselect the last choice to show all households that match the other filters.

In **Settings → Interface → Overview appearance**, choose which summaries and **Breakdown** entries to show. **Accommodation follow-up** has its own checkbox. Hiding **Groups** or **Food interest** leaves that choice alone.

**Preview** uses example counts for every checked summary. Main skips empty sections for the selected session. Drag a grip, tap it for move actions, or focus it and press Up or Down. The first member of a pair sets the column position and appears on top when the pair shares a column.

![Overview appearance with summary controls and a live preview](images/ipad-overview-appearance.png)

Select **Save** to apply the layout to your account on every screen size. **Cancel** discards your edits. **Reset to defaults** stages the starting order and visibility. You can clear an active filter in the Invites toolbar even when its summary is hidden.

### Choose an Invites view

| View | What to check |
|---|---|
| **Combined** | Check invitations, replies, Food and Accommodation side by side. |
| **Delivery** | Check recipients, formats, drafts, sends, visits and last activity. |
| **Responses** | Review attendance, outstanding answers and Food. Select households to manage Food or Accommodation access. Open **Comment** under **Notes** to read a household’s message. |
| **[Needs attention](#needs-attention)** | When enabled, see outstanding questions by household, open the relevant action or filter by overdue replies. |

In Combined, Delivery and Responses, the toolbar shows the current **Group by** and **Sort by** choices. Use **View by** to switch between the Phone, Tablet and Desktop presets. The toolbar shows the current choice and leaves saved preferences unchanged.

![Combined view with a copyable contact, Photo & Text beneath an unsent invitation, activity dates under RSVP, Food and Accommodation](images/ipad-invites-combined.png)

![Expanded invitation with attendance and Food for the garden reception, a pending evening reply and RSVP activity](images/ipad-session-summary.png)

### Find households to follow up with

In **Combined**, choose **Seen** and then **Waiting** to find households with a recorded send and a visit but no RSVP answers. Open **Filters** (**More** on a phone) to combine invitation, visit, RSVP, Food, format and language filters. Choose **Partially confirmed** to find a household with a submitted reply and more answers due. Choose **Incomplete** to find answers saved without a submission. The quick counts update as you narrow the list.

![Responses on a phone with Waiting and household selection active](images/phone-invites-layout.png)

Choose **Search** beside **Select** to find a household or recipient. Close the field with **×** or **Escape** to clear the search. Switching views keeps your search, filters and selected households. Choose an active filter above the list to remove just that filter. **All** clears the filters and keeps your search. **Clear all** clears both. Filtering a household out of the list removes it from the selection.

In **Responses**, choose the checked square (**Select**) beside **Search** and check the households you want to work with. Available actions depend on your access and the selection.

![Responses with a partially confirmed household selected and actions for reminders, late responses, Food access, Accommodation access and export](images/ipad-invites.png)

- **Prepare reminder** opens a separate draft for a household whose latest invitation is Sent and whose RSVP is still open. The event must be published. Review the wording and save the draft before [preparing it for delivery](#make-and-send-bulk-invites).
- **Allow a late response** opens the household’s RSVP editor. Enter a new cutoff, review and confirm. For either action, choose one household at a time when several qualify.
- **Food access** opens the [access list](FoodAndRecipes.md#check-which-households-have-food-access) for the selected households only. Choose **All** to include blocked households. Change individual session checkboxes or use **Select all** for one meal. This affects the editable households currently shown. Review the changes and save.
- **Accommodation access** opens [Manage](#accommodation-assistance) for the selected households. Choose which ones can request help at each venue and save. The choice applies to all sessions at that venue.
- **Export CSV** downloads `rsvp-responses.csv` for the selected visible households. It includes household names, RSVP status, attendance counts and Food status when available. Comments and contact details stay out of the file. Keep it private.

### Customize the list

Invites lists active households containing guests. Choose **Group by → None** for a single list, **Relational** to follow the group order in Households, or **Format** to group **Photo & Text**, **Text-Only** and **Email** invitations. **Needs contact** flags households to review. The list uses the latest active invitation’s saved format and recipient. Before you create a draft, it uses the household preference and primary contact.

Under **Sort by**, choose **Ascending** for household names from A to Z, **Descending** for Z to A, or **Last activity** for the most recent activity first. Sorting applies within each group or to the whole list when grouping is off. **Default** restores the usual order for the grouping. Neither menu changes your saved preferences. Set your default grouping under **Settings → Interface → Invites appearance**.

Open **Settings → Interface → Invites appearance** and choose **Phone** below 512 CSS pixels, **Tablet** from 512 to 1023 CSS pixels, or **Desktop** at 1024 CSS pixels and wider. Choose **Rows** and **Shown fields** for that screen. The **Preview** starts open and updates as you make changes. Choose **Save** to apply the settings or **Cancel** to discard the draft. The **Combined** view uses the saved row layout for the current screen.

![Tablet Invites appearance with two rows, relational grouping and a preview](images/ipad-invites-appearance.png)

A new account starts with **Relational** grouping, **Show Text button** on and **2 Row** on all three screens. Existing accounts keep their saved layouts.

**Reset to defaults** restores the Invites appearance saved before your first change with this feature. It restores all three screen profiles, **Group by** and **Show Text button** in the draft. Choose **Save** to apply the reset or **Cancel** to keep the current settings.

Tablet and Desktop include **Contact** by default. On a phone, expand the household to copy the contact or enable **Contact** in **Shown fields** to keep it visible. Saved layouts combine the old **Recipient** and **Format** fields into one **Contact** column.

In **Combined → 2 Row**, the format appears under **Invitation** until you mark the current invitation sent. The date and time then appear under **RSVP** or, on a phone with numbered sessions, under the household name. The send icon marks the last send, and the eye marks the latest qualifying visit. A new reminder shows its own format until you mark it sent. **Delivery** keeps a separate **Last activity** column.

In **Combined**, desktop and landscape tablets show Food and Accommodation in the main row when you have access. On phones and portrait tablets, look for the cutlery and bed icons. A check means yes, a minus means no, a question mark means undecided and a clock means no answer yet. An amber accommodation request needs follow-up. Only applicable questions get icons. A shared menu or venue can cover several sessions.

![Two Food answers and an accommodation request beside the household’s RSVP counts](images/phone-invite-status.png)

Tap the household name to see each session’s attendance, Food answer and accommodation request. Tap again to return to the compact summary.

![The same household expanded to show a garden reception and evening celebration](images/phone-invite-details.png)

Expanding a household also shows **Household**, **Invitation**, **RSVP** and **Preview** according to your access. Saved choices follow the administrator account. A failed save keeps the edit for retry.

### Prepare one invitation

In **Main → Invites**, expand a household and choose **Invitation**. Check the recipient, language and status. Before creating a new draft, choose an **Invitation format** card to override the household preference for this invitation only. For example, choose **Email** for a household that usually receives **Photo & Text** and check that the recipient has an email address. Other selected households and the saved preference stay unchanged.

You can prepare a draft before publication. **Make draft** uses the selected format and the household language.

| Matching templates | What to do |
|---|---|
| None | **Make draft** stays disabled. Check the recipient, then **Invitation format** and **Language tags** in **Settings → Templates**. |
| One | Choose **Make draft** to create the draft immediately. |
| Several | Choose **Make draft**, compare the names and message previews, then select a template to create the draft. **Cancel** or **Escape** returns to the invitation without creating a draft. |

![Two Photo & Text templates in English with previews for dinner and the whole weekend](images/ipad-invitation-templates.png)

If a template changes while the list is open, check the refreshed invitation and choose again. Before publication you may see `{invitation_link}` in the preview.

1. Review the recipient and message under **Drafts**. Save any edits. Once the event is published, choose **Make invitation** to fill in the RSVP link. Use **Change to Draft** if you need to revise a Ready invitation.
2. Choose **Copy Invitation**. Paste it into your messaging app, check the recipient, picture and link, then send it yourself.
3. Choose **Mark sent** to record the delivery in the background. You can close the pop-up and keep working. If recording fails, **Retry** repeats only the update to the delivery log. Neither action sends a message.

For a sent invitation still awaiting a reply, **Prepare reminder** opens the reminder editor when available. You can also copy the sent invitation again.

### Check delivery and replies

Click the name under **Contact** to copy the phone number or email address for the invitation. This works with every grouping. A warning icon means there is no number or email to copy.

Click the draft’s main chip to open the household’s **Invitation → Drafts**. Check the details and use **Edit delivery** if needed. **Make invitation(s)** resolves the current RSVP link and moves an eligible draft to Ready on a published event. Click the Ready invitation’s main chip to copy it. For invitations with a picture, the chip tries to copy the picture and text together and falls back to text if necessary. Before the first qualifying visit, the **Text** button beside **Invitation** copies just the message and RSVP link. To hide it, turn off **Show Text button** under **Settings → Interface → Invites appearance** and save. Check the caption and RSVP link in the receiving app.

In **Invitation**, **Current invitation(s)** shows the prepared or sent invitation and **Drafts** contains messages still being prepared. **Delivery logs** records sends with the time, administrator, saved delivery method and subject where available. Expand a send to review its saved message and picture. Changing the household preference preserves earlier delivery records, including WhatsApp, postal and manual entries.

When no overview or list filter is active, **Inactive households** offers the archived or guestless household’s delivery history when available. Session invitations are in Household details. The Food summary filters by interest in either food stage when Food is enabled and you have access.

In Overview, **Sent, unseen** counts recorded sends without a qualifying visit. In **Breakdown**, **Not seen** covers Ready and sent invitations without a qualifying visit. **Seen** includes households with a qualifying visit, even before sending is recorded. The summary beneath **Invites** shows these counts for the filtered list. The main Invitation chip shows **Seen** after one qualifying visit and adds the count after repeat visits, for example **Seen (2)**. For a Ready invitation, clicking the chip copies the invitation. For a draft, clicking it opens the draft for review.

**Combined** and **Responses** omit the session number for households invited to only one session. For households invited to several sessions, the numbers follow event order and stay the same when you filter the list. **2: Replied 2/2** means both guests answered for the second session, including anyone who declined. **Draft** marks unconfirmed answers.

Expand a household to find its available actions. Below them, each **Session** heading includes the session name. The line underneath combines attendance, food and accommodation, wrapping on smaller screens. Questions that do not apply are omitted. Pending answers and explicit declines remain visible. Shared menus and stays can appear under several sessions but count once in the totals. For a single-session event, **Replied (0/4)** means zero of four guests are attending.

The **RSVP** heading below the sessions groups **Last sent**, first and most recent invitation visits, qualifying visit count and RSVP status. Opening the household or returning to Main refreshes these figures and the row’s visit label. **Invitation opened** in Logs records link loads, grouped within 15 minutes. RSVP and Sent status are managed separately.

Drafts can be prepared while unpublished. They use `{invitation_link}` until a link can be resolved. Preparing a Ready invitation, opening a messaging app from a delivery record and recording sending require a published event. **Delete** removes an eligible draft’s message and recipient details while retaining its status history. See [Privacy cleanup](Backups.md#privacy-cleanup) for content left by older deletions.

## Make and send bulk invites

In **Combined** or **Delivery**, choose **Select** to reveal the row checkboxes, the header checkbox and the counter. The counter shows selected households over visible eligible households. The header checkbox selects or clears the visible selection. Use **Clear** beside the batch buttons to clear the selection, or choose **Done** to exit selection mode. Hiding a row clears its selection.

1. Choose **Make draft(s)**. Each selected household with no current delivery and exactly one template matching its preferred format and language gets a draft. A selected Ready invitation returns to Draft with its saved details. New and returned drafts are available under **Review**. The result reports households with no match or several matches. To choose between matches, [prepare one invitation](#prepare-one-invitation) for that household.
2. Choose **Review**, check the drafts you want to prepare and use **Make invitation(s)**. You can also open a draft and do this individually. Resolve any missing recipient, template or RSVP link details before continuing.
3. Choose **Ready** and click the name under **Contact** to copy the number or email address. Copy the invitation with its main chip, labeled **Invitation** or **Seen (count)**, or use **Text** if shown to copy the message alone. Then check the picture, caption and RSVP link in the intended chat before sending.
4. Back in RSVP Manager, check the Ready households you sent to and choose **Mark sent** to record your confirmation.

Invites shows **Recording…** until the database confirms. You can keep searching, copying invitations, and marking other households sent while the queue runs in the open tab. If a row shows **Retry**, it checks the saved invitation first and records it only if needed. Retry only records the confirmation in RSVP Manager.

Draft and invitation preparation show a spinner and progress message beneath the batch buttons. The result or error appears in the same place. Before publication, the toolbar explains that publishing activates sending.

![The Invites toolbar shows the publishing notice and draft progress together](images/ipad-invites-batch.png)

With Apple Shortcuts enabled, open **iPhone Shortcuts** above the invitation list. Only Ready **Photo & Text** invitations set to **Use WhatsApp** can enter a batch. Creating a batch requires a published event, a trusted HTTPS website and API, and sending permission. Follow the [organizer guide](ShortcutOrganizer.md) to review and launch a batch. Native Runner device acceptance remains pending. Sharing or preparing a batch leaves Sent confirmation to the organizer.

## Send an invitation or reminder from Households

Open **Households → Active**, expand the household and open **Household details**. Choose **Invitation delivery** beneath **Contacts**.

1. Prepare a delivery draft and check the recipient, message and private link.
2. Save it as ready when it is correct.
3. Use **Share invitation** to review the recipient/message, then tap **Share invitation** in the dialog to open your system share sheet. Choose an available app and the displayed recipient. Alternatively, use the existing Mail, Messages or WhatsApp handoff.
4. Review it in that app and tap Send.
5. Return to RSVP Manager and record that you sent it.

A successful system share handoff adds a separate **Share handoff completed** entry under invitation activity in the administration log. The entry only confirms that the browser handed the invitation to another app. Cancelling does not add a handoff entry. If logging fails after sharing, choose **Retry logging** to record the same handoff without sharing again. **Record as sent** remains your manual confirmation.

The native share sheet requires HTTPS and browser/device support. Its destinations depend on installed apps. For a social app such as Messenger, use **Photo & Text** and select the app when sharing. Apple Messages handles delivery according to your device configuration. The website cannot identify the chosen app or recipient. Note the actual app when recording a send. Unsupported browsers offer **Copy message**.

For a draft with a picture, the share dialog previews it and offers **Share picture and text**, **Share picture**, and **Copy message**. Some Apple/app combinations accept only one part of a combined share. If the picture or text is missing in WhatsApp or Messenger, share the picture separately, copy the message and paste it into the destination app. Keep the invitation link in the message and check both before sending. Direct Mail/Messages/WhatsApp composer links carry text only. Use the native share dialog for a picture. The website cannot confirm which parts the receiving app retained.

Pictures are included in application backups and private saved delivery snapshots. Pictures and repeated delivery history count toward the full backup size limit. Test sharing on your iPhone or iPad before sending invitations to guests. This feature does not publish an event or mark a message Sent.

Opening an app does not send the message or mark it as sent. The delivery log records your manual confirmation. Check delivery and read receipts in the messaging app.

A reminder starts a new draft using the household’s current preference and primary contact. A one-time choice for the original invitation applies only to that invitation. Reminders for older postal or manual records retain their original method. Check the recipient and message before saving. The original sending record stays intact.

Editing invitations and sending them are separate permissions. Someone may be allowed to prepare drafts without sending, or send a prepared invitation without editing it.

## Guest and household contact details

Use a guest’s pencil to enter their **Phone**, **Mobile** and **Email**. Under **Invitation format**, select [a format](#choose-an-invitation-format) or leave the preference unspecified. Both **Photo & Text** and **Text-Only** need **Mobile**. **Email** needs an email address. For an existing primary guest with no preference, a mobile number defaults to **Photo & Text**. An email address alone defaults to **Email**.

Use the household pencil and choose **Add Contact** or **Edit** beside the primary contact. The **Primary household contact** pop-up opens with **From your household** expanded. The current choice appears first with a checkmark when it belongs to this household. Select an adult or saved contact, or open **From guest list** to search other households.

For a separate contact, choose **New contact** or **Edit primary contact**. Use **Phone** for a mobile number or **Email** for an email address, then choose **Use contact**. Choose **Save** in Household details to apply the change. **Cancel** discards the household draft.

If you see **Matching contact details required**, check the guest or household invitation format and make sure the matching mobile number or email is present. The household’s landline and postal address remain under **Additional details**.

In **Add Guest** or **Edit guest**, open **Name display** to follow the system default or override titles and repeated surnames for that guest. The choices apply to the guest’s invitation page and to the corresponding chips in new invitation salutations. In **Invitation salutation**, use **{…}** to insert a chip, click its **×** to remove it, or drag it to a different position. You can type your own text between chips. The preview updates as you edit. **Use default format** restores the Title, First name and Last name chips.

To greet a guest as “Mom”, enter `Mom` in **Salutation or nickname** and use the **Nickname** chip as the format. The **Relation** chip uses the guest’s existing **Relation** field. Save the guest, select them as the household contact, then create a draft from a template that uses `{contact_salutation}`. A format with no available values falls back to the guest’s name.

Guest lists show adults first, then children, using saved manual order within each section and alphabetical order where no position is saved. Row arrows move people within their adult or child section. Changing status or adding a person appends them to the appropriate section. Admin, invitation, review and confirmed lists use the same policy. Household arrows reorder siblings, including child households.

## Delete an unused household

1. In **Home → Households → Active**, use the household pencil and choose **Delete** beside **Archive**. In **Archived**, expand the household and select the trash icon beside **Restore**. Both open a preview. Cancelling leaves the household and its invitation link unchanged.
2. Check the counts for guests, contacts and session assignments. All guests in the household are included, even those archived separately. The preview lists anything that prevents deletion, including child households, links from other households, RSVP or food history, accommodation requests, invitation records, visits, photos and comments.
3. If the household is eligible, choose **Delete household and guests** or **Delete household**. If the records changed since the preview, refresh and review them again. Invitation codes stay reserved and the administration log keeps a record of the deletion.

If you want to keep the records and disable the invitation link, use **Archive**. While the event is unpublished, you can also delete an unused individual guest directly from the guest editor.

## Guest RSVP comments

Guests can add one optional household comment while reviewing attendance, for example dietary requirements. Find it under **Invites → household → RSVP**. Confirmation stores it with the original submission for reference and full application backups. Administrators can add a separate private note in Logs when making a correction.

## Food-interest follow-up

With Food enabled and Food View permission, click **Yes**, **No** or **Unanswered** under **Main → Overview → Food interest** to filter Invites. Click the active choice again to clear it. Search, other filters and household hierarchy order are retained. This summary is available during both Collect interest and Choose food. Each household’s row shows its stored answer, including a **No** saved when everyone declined the invitation. The food interest summary counts eligible households with active guests. The Food column shows a dash for each session without food access. A shared menu has one answer. Separate menus show their own answers, and the household stays under **Unanswered** until it has answered every eligible menu. Food reservations and access to the detailed list are managed separately.

## Placeholder categories and correction

Search [Settings → Placeholders](Languages.md#placeholders) by name or token. For templates, open **{…}** in the field to insert a supported placeholder at the cursor.

If a template identifies a retired `{invite-deadline}` token, choose its explicit replacement with `{rsvp_deadline}`. A signed offset such as `:+4` is retained. This changes only the current draft. **Save** applies the replacement and **Cancel** discards it. Stored templates are not rewritten automatically, and unsupported tokens remain rejected.

[All user guides](README.md)
