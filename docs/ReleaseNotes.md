# Release notes

## 0.18.0

- **Households** now has compact expandable details, popup editors for households and guests, and separate Active, Archived and Deleted views. [Import/Export](HouseholdsAndInvites.md#import-and-export-households) lets you transfer selected households to another event by CSV or JSON. Full administrators can review [invitation code history](Administrators.md#invitation-codes).
- **Invitations** use [Photo & Text, Text-Only or Email](HouseholdsAndInvites.md#choose-an-invitation-format) with matching template presets. Copy the contact from Invites and check delivery activity under RSVP. Food and Accommodation move into the expanded household on narrow screens.
- **Events → Features** groups Food and Accommodation options under their own checkboxes. Each summary stays visible when you collapse the options.
- **Accommodation** answers are optional by default. In **Events → Features**, you can require a reply for each venue where someone will attend. [Select households by venue](HouseholdsAndInvites.md#accommodation-assistance) and follow up under Requests. Guests can [ask for help](Guests.md#accommodation) in a separate box and review all venues with RSVP and Food or save requests on their own. Use **Edit answers** to change a response and keep the other drafts. Completed answers fold into Personal invitation when collapsing is enabled.
- **Guest invitations** show one translated household greeting and each session’s own reply deadline. Events with several sessions show the date range and keep shared deadlines under Default deadlines.
- **Photo Sharing** can be switched off in [Events → Features](GettingStarted.md#feature-and-guest-appearance-settings). Photos, albums and settings are retained.

The [Full backup](Backups.md#current-format-and-infrastructure-recovery) now covers 46 tables. Keep 0.17.0 backups with the matching 45-table build. [Existing installations](../INSTALL.md#existing-installations) need the corresponding database and Edge Function updates.

## 0.17.0

- **Session deadlines** let you keep the event RSVP deadline, set a cutoff in the venue’s time zone or leave a session open. Guests can [reply in stages](Guests.md#replying-in-stages) when sessions have separate deadlines. After confirmation, **Venue** shows each session’s local date and time.
- **Extend invitation** lets you add a session after a household replies. Earlier answers stay locked and food commitments stay in place. Ask the household to reopen its original link. Use **Partially confirmed** in Invites to find households with more answers due. [Extend an invitation](HouseholdsAndInvites.md#extend-an-invitation-after-a-reply)
- **Individual invitations** can be prepared, copied and marked sent from a household’s Invitation window. **Make draft** uses a single matching template immediately. If several match the service and language, choose one by name and message preview. Bulk drafting skips those households. [Prepare one invitation](HouseholdsAndInvites.md#prepare-one-invitation)
- **Food by session** lets you share the event menu, skip food or manage separate quantities, assignments and deadlines. A food deadline is a reminder unless you enable automatic closing. Select eligible sessions under **Food access** for one household or several at once. [Session menus](FoodAndRecipes.md#session-menus-and-food-deadlines)
- **Guest gallery** adds a slideshow, viewing preferences and handpicked album order. Set the opening view, grouping, thumbnail size and sort order. Successful photo batches clear after five seconds. Errors remain visible for retry. [Gallery settings](PhotoSharing.md#guest-gallery)
- **Invitation wording** separates the headline in **Languages** from the invitation and session introductions in **Settings → Language → Translations**. [Wording guide](Languages.md)
- **Organizer editing** opens venue and session forms directly for editors. Event settings, planning, features and selected Interface panels have their own Save and Cancel controls. Date fields use your selected format while you edit, and **System default** shows examples from the browser.

**Upgrading from 0.16.0** requires matching database and Edge Function updates. Backup format 3 now covers 45 tables. Keep the previous build with its 44-table backup and make a fresh Full backup after the update. [Upgrade instructions](../INSTALL.md#existing-installations)

## 0.16.0

- **Invites** now has **Combined**, **Delivery** and **Responses** views. Switch views without losing your search, filters or selection. Combine **Seen** and **Waiting** to find households that opened the invitation and still need to reply. In Responses, select households to export a CSV or choose an eligible household to follow up with. [Invites guide](HouseholdsAndInvites.md#find-households-to-follow-up-with)
- **Personal invitation** keeps the welcome visible after submission. Guests can expand Venue, RSVP and Food independently when completed responses collapse. Unanswered questions stay open. The Review button stays within reach at the bottom of the screen. [Guest guide](Guests.md#attendance)
- **Photo Sharing** brings Albums, All photos and Upload photos together. Guests see only the options available to them and can browse during uploads. All photos groups pictures by album and upload date, showing each picture once. [Guest photos](Guests.md#photo-sharing)
- **Albums and comments** let organizers choose covers, order albums, assign photos to multiple albums and moderate guest comments. Guests can add captions when enabled. Existing organizer photo comments become captions. Review their visibility before opening the gallery to guests. [Album settings](PhotoSharing.md#albums-captions-and-comments)
- **Photo Review** groups by album, household or status. Sort by filename or choose newest or oldest capture date first. Grid and List omit repeated album titles when grouped by album. Use the pencil to edit a photo in either view. [Review photos](PhotoSharing.md#review-photos)
- **Navigation** places section tabs above the content. Invites and Photo Review show the current grouping and sort order. The Languages workspace shows item counts for nonempty food categories and keeps the search when you change categories. [Languages](Languages.md)
- **Deleted invitation drafts** stay deleted across Full restores even when you omit activity logs. Full administrators can preview older deleted draft content under **Settings → Database → Privacy cleanup** before deciding whether to remove it. [Privacy cleanup](Backups.md#privacy-cleanup)
- **Setup and translations** now match instructions that wrap across lines in English, German and Faroese. After updating, export a fresh CSV v2 to work with the smaller translation catalog. All four Studio downloads use the same typed code as the modular Edge Functions. [Studio setup](StudioSetup.md)

For an existing installation, back up the current project and private photos first. Apply the matching database changes for invitation drafts, albums, comments and translations, then deploy the matching functions and website. Make a new Full backup after the update. [Existing installations](../INSTALL.md#existing-installations)

## 0.15.0

- **Guest photos** start uploading when guests confirm their file selection. Households can choose the photographer first. **Uploads this session** shows progress, retries and receipts. Guests can correct the credit or remove pending photos during the session. Once uploads close or the limit is reached, the household total replaces the picker. Album access is separate. [Guest photo guide](Guests.md#photo-sharing)
- **Storage plan** links to Google Drive setup and keeps the draft while the organizer connects an account and selects a folder. **Photos**, **Storage plan** and **Uploads** put Cancel and Save on the right and keep both disabled until an edit. [Storage setup](PhotoSharing.md#choose-storage)
- **Keyboard navigation** reaches Home, Languages and Settings in order. Translation tabs retain focus as you switch sections. On phones, the publication card stacks labels and values, and Interface and Storage each keep their tabs on one scrollable row. [Navigation](GettingStarted.md#find-your-way-around)
- **Food Groups** show one translated name. Use the pencil to edit or ungroup. Searching Food preserves the group draft. In **Other**, category buttons move below the title on narrow phones. [Food Groups](FoodAndRecipes.md#food-groups) · [Other](Other.md)
- **Settings → Storage → Uploads** sets guest parallel uploads and a per-photo size limit. HEIC conversion and oversized photo resizing start enabled for guests and organizers. Organizers can test the connection to each provider and save automatic or manual upload limits in their browser. [Upload settings](PhotoSharing.md#set-upload-limits-and-test-bandwidth)
- Photo Review offers saved column layouts for phones, tablets and desktops. Track uploads, approvals and storage transfers in the list or in the **Activity** panel. Retry individual failures and use **Repair** to recover recent Supabase uploads and rebuild missing thumbnails. [Photo Review](PhotoSharing.md#review-photos)
- Guest uploads retry temporary rate limits. RSVP verifies each upload before building the thumbnail and handles large baseline and progressive JPEGs during thumbnail generation. [Upload recovery](PhotoSharing.md#recover-an-interrupted-upload)

For existing installations, include the updated photo settings, catalog and access routines in the reviewed backend update. Deploy the matching Photo Sharing function and serve both browser decoders with the website. [Installation guide](../INSTALL.md#existing-installations) · [Photo Sharing setup](PhotoSharing.md#enable-photo-sharing)

## 0.14.0

- Expand confirmed RSVP and Food answers independently under **Your responses**, above Photo Sharing. Organizers can change the event-wide **Collapse completed responses** setting under **Settings → Invitations → Response display**. [Guest guide](Guests.md#your-responses)
- Enable guest uploads and an approved album on regular invitations through the existing Supabase project. **Settings → Photos** controls uploads and album visibility separately before and after the household submits its first RSVP. Both stages share one upload limit per household. Use **Preview guest access** to review those choices. [Guest photo settings](PhotoSharing.md#guest-access)
- In **Settings → Storage**, enable private Supabase Storage, Google Drive or a configured Direct Disk provider. Choose the default upload destination and whether to keep, copy or move originals. Provider tabs show photo bucket usage, available disk space where configured, and used and available Google storage for the connected account. [Storage settings](PhotoSharing.md#choose-storage)
- Review photos in grid or list view. Search, group by household or status, and select several at once. Sort by capture time or save a manual order. Edit attribution and capture time and leave an organizer-only comment. The enlarged guest album view shows household, guest and date taken. [Photo Review guide](PhotoSharing.md#review-photos)
- Organizer uploads start when you choose files, with progress and retry for each item. RSVP builds private thumbnails on upload and queues missing ones automatically. Approval and visibility changes run in the background. The admin header shows queued work from Photos and Invites, and mobile admin views have Refresh. [Upload guide](PhotoSharing.md#upload-photos)
- Scan the selected Drive folder and sync recoverable uploads. Move originals between enabled providers or remove a redundant storage copy after verifying another original. Moves keep the thumbnail and verify the destination before removing the source. Deleting a photo sends any Drive copy to Google Drive Trash, permanently removes files from Direct Disk and Supabase Storage, and deletes its review record. [Move or delete photos](PhotoSharing.md#move-or-delete-photos)
- Restore validation shows the rehearsal result and highlights row-count differences, with decreases first. Open **All table counts** for matching rows and tables marked **Preserved**. [Backup guide](Backups.md#full-and-partial-modes)
- Database Connection retains the first setup profile as **Default** and offers shared settings for localhost and HTTP on a private LAN in supported local deployments. [Database connection guide](Backups.md#check-the-database-connection)
- Application settings report the installation type. Unavailable tabs are shown disabled where applicable. Publishing places the acknowledgement before **Publish event** and asks for confirmation in a desktop dialog or a mobile bottom sheet.

For an existing installation, back up the project and apply a reviewed backend update before switching the website. Deploy the matching `photo-sharing` Edge Function to enable Photo Sharing, including for sites hosted on GitHub Pages. Preserve existing photo files and records before retiring a standalone photo service. [Upgrade instructions](../INSTALL.md#existing-installations) · [Photo Sharing setup](PhotoSharing.md#enable-photo-sharing)

## 0.13.0

- Open a backup file first under **Settings → Database → Restore**. RSVP checks the destination and recommends an action. Full imports that suspend other administrators explain that choice before you confirm. [Backup guide](Backups.md#full-and-partial-modes)
- Settings editors can save **Website URL** in Event settings. Event publication uses its own confirmation.
- Offer photo uploads and an approved album on regular invitations by provisioning the optional Photo Sharing service. Organizers choose Local storage or a connected Google Drive folder as the default and can delete empty, non-default categories. An HTTPS host that can run the service and forward requests on the website’s origin is required. [Photo Sharing setup](PhotoSharing.md)
- Use the optional LAN setup companion to verify the first organizer and grant access on a new local installation. [Automatic setup guide](AutomaticSetup.md)

Existing 0.12.0 installations need a reviewed backend update for Restore eligibility and current translation mappings. Backups retain format 3 and the 44-table contract. [Existing-installation instructions](../INSTALL.md#existing-installations)

## 0.12.0

- After confirming an RSVP, find the venue address, map and local time under **Personal invitation** for sessions someone in the household confirmed they will attend and invitations that require no reply. [Guest guide](Guests.md#attendance)
- Settings editors can turn on **Show Database Connection tab** site-wide in **Settings → Interface → Experimental**, alongside the Apple Shortcuts option. The Connection tab starts hidden and is available to administrators with backup export or restore access when enabled. [Database connection guide](Backups.md#check-the-database-connection)

The package includes the browser components for Photo Sharing and the completed-response layout. Live uploads and Google Drive are available through the separately provisioned Local VM preview for authorized organizer testing.

Existing 0.11.0 installations need a reviewed backend update for the site-wide experimental settings, administrator settings projection and translation registry. Backup format 3 retains the same 44-table column manifest. [Existing-installation instructions](../INSTALL.md#existing-installations)

## 0.11.0

- Expand a household in Invites to open **Household**, **Invitation**, **RSVP**, or **Preview** from the left side of either row layout. Available actions follow your permissions and the event’s publication status. [Invites guide](HouseholdsAndInvites.md#invites-overview)
- Open **RSVP** for current replies, **Edit RSVP**, **Allow a late response**, and household history. History shows who submitted or corrected a reply, what changed, and when. Food history and private notes follow their respective permissions. Open **Invitation** for current invitations, drafts, and delivery logs. [Organizer guide](HouseholdsAndInvites.md#replies)
- Use **Submit on behalf of household** in **Edit RSVP** to confirm the first RSVP and lock guest editing. Organizers with Food edit access can record Food Interest before the first submission. When everyone declines, food options are hidden and confirmation saves unanswered Food Interest as No when food is offered and the household has no existing commitments. Existing food answers and commitments are preserved. [Organizer guide](HouseholdsAndInvites.md#replies) · [Guest guide](Guests.md#food)
- Use the trusted setup companion with an optional, privately configured first-administrator email. The companion verifies the confirmed Auth account and its current password before granting Full administrator access. [Automatic setup guide](AutomaticSetup.md#optional-first-administrator-email)
- Manage saved backend profiles and test a new connection. Local VM deployments can use a timed trial and a recovery sign-in. GitHub Pages deployments can configure an optional GitHub-authenticated manager for switching backends and rolling back through Actions. [Database connection guide](Backups.md#check-the-database-connection) · [Pages deployment guide](../deployment/README.md)

Existing 0.10.0 installations need a reviewed backend update for organizer submission, household RSVP history and its permissions, food handling, and translation mappings. Backup format 3 retains the same 44-table column manifest. [Existing-installation instructions](../INSTALL.md#existing-installations)

## 0.10.0

- Open the compact household **RSVP** panel in Invites and use **Edit RSVP** to record attendance, correct food interest, or add a guest with the relevant permissions. The household can see the current replies on its original link. [Organizer guide](HouseholdsAndInvites.md#replies)
- Use a guest’s pencil inside **Edit RSVP** to update their details with **Households** edit access. Save or cancel to return to the RSVP draft. [Organizer guide](HouseholdsAndInvites.md#replies)
- The first household submission locks guest editing. An organizer handles any later corrections in two steps, with an optional private note in Logs. **Allow a late response** is available before the first submission. [Guest guide](Guests.md)
- Guests can choose dishes when the food menu opens. Organizers handle changes to confirmed dishes and quantities in **Home → Food**. [Food guide](Guests.md#food)
- New Invites appearance profiles start in **1 Row** on Phone and **2 Row** on Tablet and Desktop. Tablet shows action buttons in the list. Grouping starts with **Relational**. [Invites appearance guide](HouseholdsAndInvites.md#invites-overview)
- Browse Overview cards up to 260 px wide. Cards stack where they fit. Swipe, scroll or use the arrow buttons to reach more columns. **Relational groups** starts expanded when there are four groups or fewer. **Overview appearance** controls card order and visibility. [Overview guide](HouseholdsAndInvites.md#invites-overview)
- Find active filters and **Clear filters** below the Overview cards. The Invites toolbar sits above the household list, and **Group by → Aa-Zz** sorts households by name. [Invites guide](HouseholdsAndInvites.md#invites-overview)
- Show a loading spinner while the administration page opens event data or refreshes it.
- Edit temporary notices directly in **Settings → Interface → Event messages**. Event messages and Invitation appearance show **Phone** first for screens below 512 px, then **Wide** for screens 512 px and wider. [Event messages guide](GettingStarted.md#temporary-status-messages)

Existing 0.9.1 installations need reviewed backend updates for organizer RSVP corrections, submission rules, and translation keys. Backups retain format 3 and the same 44-table column manifest. [Existing-installation instructions](../INSTALL.md#existing-installations)

## 0.9.1

- Show Overview filter checkmarks only on the active tab. Selected filters continue to apply to Invites when you switch tabs.
- Put **Clear filters** at the start of the compact Invites filter summary. Selected values share one label per category, so multiple services appear together.
- Show **Seen** after the first qualifying invitation visit and add the count after repeat visits.
- In Logs, filter guest and administrator activity by multiple categories and actions and a DD/MM/YYYY date range. Compact results show household RSVP submissions and individual guest answers separately.
- Save separate Phone, Tablet and Desktop row and field choices for Invites. Two-row layouts show visit or sent time below Invitation and Food below RSVP. Phone and Tablet have optional expanded household details.
- Use **Select** between **View** and **Search** to show the row checkboxes, **Select all** and the selection counter.
- Edit Interface, Invites appearance and Overview appearance directly in their tabs. Invites appearance opens with a live preview. Phone offers additional shown fields, and Phone and Tablet configure action icons under **Expanded household**. Tablet can also show the action icons in the list in **2 Row**. Row checkboxes stay on the right, and the Invitation second line shows only the formatted date and time.
- Use **Reset to defaults** in Invites appearance to restore the account’s starting Invites settings in the preview. Save applies them to the list.
- Keep Service and Invitation copy targets at least 44 pixels wide at narrow tablet widths, including when Select is active.

Existing 0.9.0 installations need a reviewed backend update for the filtered Logs query and current translation registry. Backups retain format 3 and the same 44-table column manifest. [Existing-installation instructions](../INSTALL.md#existing-installations)

## 0.9.0

- Invites shows active filters together and offers **Clear filters**. Choose **Alphabetic**, **Relational** or **Service** grouping for the current list. Household preview and edit controls sit beside selection. Preview remains available after publication, and editing from the list opens Household details while the event is unpublished.
- The invitation chip shows qualifying visit counts while keeping its review or copy action. Ready invitations can show **Text** before the first qualifying visit. RSVP shows attending over invited slots and can include the saved food answer.
- **Settings → Interface** separates Interface, Invites appearance and Overview appearance. Move Overview cards within or between tabs and rename either tab. Choose event and venue timezones from lists. The RSVP deadline uses the event timezone, and explicit 12-hour or 24-hour preferences apply in time editors.
- Localize guest titles in the invitation language and customize a guest’s title, surname or salutation. New template drafts can insert the contact’s saved salutation with `{contact_salutation}`. Guest invitations show the event name as plain text and report a failed food confirmation beside **Confirm food choices**.
- Logs groups search and filters, and the session editor groups its venue and schedule. Muted text and primary buttons have stronger contrast in both themes.

Backup format 3 retains 44 tables. The guest salutation field changes the column manifest, so recover earlier backups on a matching schema. Download a fresh Full backup after updating. An installation with the original beta.8 schema needs a reviewed database update for the guest salutation field, related routines and translation mappings. [Existing-installation instructions](../INSTALL.md#existing-installations)

## 0.9.0-beta.8

- Main updates qualifying invitation visits, RSVP responses and food totals while you work. Active filters, selected households and open edits stay in place.
- Invites uses a compact **View** menu and toggled **Search**. Keep working while **Mark sent** records confirmations in the open tab. **Retry** first checks whether a send was already recorded. **Delivery logs** keeps the details of previous sends.
- When another administrator changes event data, the refresh prompt waits for open edits. Household, venue and session editors reject stale saves and keep the unsaved draft.
- Open **Food access** to manage permissions in saved household order and review interest separately. The **Food** tab in **Sessions → Manage households** shows access and interest for invited households. Eligible guests can revisit their original link to see their RSVP, choose food and review confirmed contributions.
- **Settings → Interface** groups theme, language, date and time, and Invites appearance preferences. **Overview appearance** has separate card order and visibility controls. The README and guides show the updated interface using a fictional event.
- Automatic setup installs and repairs the administrator change tracking and guest Overview objects used by this release.

Retained beta.7 installations need a reviewed, scoped database update before deploying the new website. Backup format 3 and the 44-table manifest carry forward. [Existing-installation instructions](../INSTALL.md#existing-installations)

## 0.9.0-beta.7

- Guests review and submit RSVP and food interest together when both are due. The page checks each answer before advancing, keeps the comment below Food, and pins the review and submit controls on narrow screens. Invitation links open in the household's language and remember each guest's language choice for that invitation.
- Invites counts qualifying visits before or after sending is recorded. The filtered summary and household rows show **Not seen** or the latest visit time. The bold column headings sit flush against the first group.
- Settings → Language has separate **Languages** and **Translations** tabs. The tabs keep open edits while switching. Venue food and session household assignment open in dialogs.
- Current guides include updated screenshots from a fictional event.

Retained beta.6 installations need a reviewed, scoped database update and the matching guest gateway. Backup format 3 and the 44-table manifest carry forward. See the [existing-installation instructions](../INSTALL.md#existing-installations).

## 0.9.0-beta.6

- Invites shows batch progress and results beneath the action buttons. The publication notice has its own line, and the spinner stays visible until the list refresh finishes.
- On Ready rows, use **Text** to copy the message and RSVP link. **Invitation** copies the picture and text together when a picture is included.
- Switch between **Venues** and **Sessions** with dedicated tabs. Open editors keep their unsaved changes while you switch tabs.
- The public README and guides show the current interface with synthetic event screenshots.

Retained beta.5 installations need a scoped database update for the three batch progress labels. Backup format 3 and the 44-table manifest carry forward. See the [existing-installation instructions](../INSTALL.md#existing-installations).

## 0.9.0-beta.5

- Use **Settings → Database** for Backup, Restore and Wipe. Restore detects the file type, shows compatible destinations and sections, and guides you through validation and the safety backup when required.
- Use **Restart planning from backup** to refill an existing unpublished installation from a Partial backup. The restart clears drafts, delivery history, active codes, replies and food commitments while keeping the destination’s administrator access and issued-code reservations. A required Full safety backup lets you recover the previous event.
- Select wording, templates, the picture album and drafts separately in Partial backups. Issued-code reservations are optional and off by default. Saved invitation album pictures can reuse shared snapshots while the backup remains compatible with format 3.
- The Overview separates Information from Invitation filters and supports personal card visibility and order. Select a session to scope attendance and Invites. The administrator menu appears after event data and access load.

Retained beta.4 installations need a scoped database update. Protect the database and private pictures before updating, then download a fresh Full backup. See the [existing-installation instructions](../INSTALL.md#existing-installations) and [backup and restore guide](Backups.md).

## 0.9.0-beta.4

- Share stored pictures and immutable template revisions across invitations and delivery history. Each household keeps its saved wording, recipient, RSVP link and custom edits.
- Partial backup reads selected sections before packaging them. Full backup includes each referenced template revision and picture once. Restore validates these references under the new format 3 contract.
- Use the household group trees and RSVP attendance filters in Invites. Rows follows the administrator’s narrow and wide settings. The toolbar creates drafts, prepares invitations and records sending as separate steps.

Existing beta.3 installations need a scoped database update. Protect the existing database and private photos before updating, then download a fresh format 3 backup. Follow the [existing-installation instructions](../INSTALL.md#existing-installations).

## 0.9.0-beta.3

- The Invites toolbar presents **Generate Drafts**, **Mark ready**, **Make draft**, **Mark Sent** and **Search**. **Sorting** keeps the row and filter settings together.
- On a published event, valid template-matched invitations can become Ready as soon as they are generated. Select existing drafts to mark them ready, or return selected Ready invitations to Draft without changing their saved details.
- The **Invitation** chip copies a Ready invitation. **Review** opens a draft in **Current invitation**, above **RSVP**. From Current invitation, use **Mark ready** or **Change to Draft**. Open **Invitation delivery** separately for past attempts and sending records.
- Readiness updates check the latest eligible delivery and its revision. Returning to Draft preserves the saved recipient, wording, picture and RSVP code.

The application tables and backup contract match beta.2. Retained beta.2 installations need a scoped update to the administrator delivery-save routine and canonical translation registry. See the [existing-installation instructions](../INSTALL.md#existing-installations).

## 0.9.0-beta.2

This beta fixes draft recipient grouping and large invitation-dashboard loads.

- Saved WhatsApp, SMS and Messages drafts retain their service and recipient copy controls.
- **Needs draft** lists households without a current delivery. The header checkbox selects visible eligible households. **Generate Drafts** uses that selection and reports unmatched or ambiguous templates. The Invites menus have **All** and **None**, and Search sits beside Action.
- **Invitation delivery** combines the current invitation with its household's history. Inactive household histories are available from **All**.
- Review, prepare and confirm sending for more than ten households in a batch. The server checks the reviewed recipient, message, invitation and revision before recording a prepared draft as Sent. Administrator reload carries a shared invitation picture once.

The application tables and backup contract match beta.1. Retained installations need a scoped update to the administrator routines and translation registry. Follow the [existing-installation instructions](../INSTALL.md#existing-installations). Apple Shortcuts remains experimental and disabled by default.

## 0.9.0-beta.1

Beta.1 adds an automated published guest journey on a disposable database. Coverage includes incomplete and mixed replies, companions, lost-response retries, reload, organizer correction and reopening, late responses, competing food claims, and persistent confirmation.

The database schema and application backup contract match alpha.9. An installation with the verified alpha.9 schema needs no database update for beta.1. Use the fresh installer on an empty database and follow the [existing-installation instructions](../INSTALL.md#existing-installations) for a retained installation.

Physical-device and accessibility checks, real administrator email delivery, and organizer content and privacy review remain separate acceptance steps. Apple Shortcuts stays experimental and disabled by default.

## 0.9.0-alpha.9

This alpha consolidates invitation preparation and manual sending in **Main → Invites**. Event publication remains a separate administrator action.

- Invites combines household/guest, RSVP, Food and invitation-status summaries with clickable filters, the optional Shortcuts workspace and the household list. The former Overview tab is removed. The compact **Action** box generates drafts for **All missing** or **Selected** households and manually marks up to ten selected households Sent after the organizer sends their invitations.
- The **Service** chip copies the current recipient number/email. **Draft** and **Ready** copy the latest valid published invitation and current RSVP link. Pictured invitations try combined picture-and-text clipboard formats, with a separate **Text** fallback. Check the picture, full caption and link after pasting; receiving-app support varies. Copying does not open a messaging app or record sending.
- **Rows 1 / 2** switches between individual detail columns and paired lines. Household, Service and Invitation stay visible. **Settings → Interface → Invites appearance** saves separate defaults for each layout and grouping by None, Relational group or Service. Search uses compact icons, grouped households have outline boxes, and copy targets follow their visible chips.
- Templates have multi-choice service, content and language tags, a separate Picture album and per-template editing/test-sharing controls. Bulk generation requires exactly one service/language match, checks the template revision and preserves existing drafts. Messages and SMS are distinct template services. Review language tags on existing templates before generating missing drafts.
- Local installations with the optional HTTP/SSL companion expose listener/certificate controls and an HTTP-to-HTTPS redirect. Static hosted installations continue to use their host's HTTPS configuration.
- Experimental Apple Shortcuts remains off by default. Updated authoring/recovery guides retain separate native/browser journals and preserve earlier results. Synthetic dry-run verification does not establish complete native, iPhone/iPad or live WhatsApp acceptance.

The scoped alpha.9 deployment preserved existing event records, template wording and pictures, administrator access and configuration. It left existing templates untagged for organizer review. The backup envelope remained format 2/schema `20261114034908` with 43 tables, and the template column contract expanded.

Real-device picture/caption/link paste, administrator email delivery, accessibility, the complete published guest journey and final content/privacy acceptance remain separate checks.

## 0.9.0-alpha.8

- **Overview → Manage Invites** prepares missing drafts from named templates and filters households by service and delivery status. Review up to ten selected households before handing their invitations to your device's sharing options.
- Restore and wipe use Yes/No confirmation. In Wipe restore, a safety backup download validates the selected file and unlocks **Wipe and restore**. A successful restore or wipe with the current administrator returns to Overview. Wipe all opens setup if the administrator is removed.
- The setup wizard offers first-administrator SQL in step 3. The release also adds administrator password recovery and refines the language editors and compact settings cards.
- Experimental Apple Shortcuts support is off by default. Physical iPhone and WhatsApp acceptance is pending.

The alpha.8 Full application backup contract covered 43 tables.

## 0.9.0-alpha.6

This alpha refines the administrator header and template-only sharing without publishing an event.

- Desktop shows the installed release version beneath the signed-in email, fetched from deployment metadata without delaying sign-in. The label hides if metadata is unavailable.
- Phone headers keep navigation and Sign out on one line with 44px controls. Reload, theme, guest-preview shortcuts and the version label are hidden on phones; desktop controls remain.
- Test sharing is a themed outlined template-header action beside the pencil. Saved templates and open drafts can both be tested, including Settings view-only accounts.
- Test sharing substitutes example names and the installation's landing-preview link (`#guest-preview=landing`), with subdirectory support. Preview sign-in/permission checks remain; no household code, delivery record or Sent confirmation is created.
- Synthetic browser fixtures retain real reload/permission checks when a phone shortcut is hidden, and explicitly test the desktop theme shortcut at desktop width.

The scoped backend change for alpha.5 installations added private translation-registry entries without migrating application tables or data. The fresh installer, EN/DE/FO catalogs and generated assets were synchronized.

Real iPhone/iPad WhatsApp and Messenger picture/caption/link acceptance remains separate from synthetic coverage. Automatic setup remains experimental; password recovery and other launch-acceptance tasks remain open.

## 0.9.0-alpha.5

This alpha adds optional private invitation pictures and native-share fallbacks for testing on real devices. Existing events must remain unpublished until their organizer explicitly publishes them.

- Settings → Templates and delivery drafts support an optional JPEG picture, prepared without embedded metadata and limited to 2400px / 1.4 MB.
- New Manual / Messenger templates supply defaults for Manual delivery drafts. The operator chooses the app and recipient in the native share sheet.
- Each saved draft and Sent snapshot retains its own picture; later template changes do not rewrite history.
- Template-only Test sharing works while unpublished with example names/link and no delivery records.
- Picture sharing offers Share picture and text, Share picture, and Copy message. The caption retains the invitation link. Apple/receiving-app support varies; the separate actions provide a fallback. A handoff never records Sent automatically.
- Translation-card record search now belongs to its existing presentation component and receives current content for every search.

The alpha.5 installer and backup column contract added nullable invitation-picture fields. Existing installations needed a scoped backend update. The 40-table manifest and format 2/schema `20261114034908` identifiers were unchanged.

Synthetic browser/disposable database coverage does not establish real iPhone/iPad WhatsApp or Messenger acceptance. Automatic cloud setup remains experimental; administrator password recovery and the other launch-acceptance tasks remain separate work.

## 0.9.0-alpha.4

This alpha adds the Languages redesign, encrypted backups and an experimental trusted automatic cloud-setup companion. New events remain unpublished. Existing installations and their data are not changed by downloading or publishing this release.

- Languages uses expandable venue/session/food record cards, a compact search icon and consistent header pencils. Language columns adapt to phone and desktop screens; independent unsaved drafts survive another record’s save.
- Compact administrator statistics retain household/guest, RSVP/session and food-interest counts. Food hides zero sub-category counts.
- Contextual {…} help lists and inserts only a field’s supported placeholders in invitation templates, Food Interest Reply and shared phrases. Food reply date offsets use the RSVP deadline and event timezone.
- Guest Food Explanation and custom Food Interest Reply live under Languages → Guests. Invites supports Yes/No/Unanswered food-interest filtering independently of food commitments.
- Optional password-encrypted JSON/gzip backups use AES-256-GCM with Argon2id; matching decryption retains existing preview/restore safeguards. Encryption requires HTTPS or localhost, Web Crypto and Workers. Password loss cannot be recovered by the application.
- The loopback-only automatic setup companion runs on the trusted operator computer, keeping privileged credentials out of static hosting. It handles seven setup steps, compatible partial retries, administrator creation, functions/secrets/public configuration and initialized-installation checks. The manual Local/Cloud setup path remains available.
- The setup wizard puts backend prerequisites before connection testing and distinguishes GitHub Actions public variables from direct config.js publication.
- Private release and hosted-deployment tooling require full verification. Private project instructions and handover files are excluded from public packages.

The fresh baseline includes protected setup progress and the minimal setup-completion RPC. The inner application backup remains format 2/schema 20261114034908 with its current 40-table manifest; encrypted v1 is an optional outer transport envelope. The fresh installer must not be replayed over an existing event. This alpha provides no old-schema/export upgrade adapter.

Automatic cloud setup has synthetic/disposable service and browser acceptance; real empty-cloud-project acceptance remains pending. Physical-device/accessibility, real email delivery, the full disposable published guest journey and administrator password recovery remain separate work. Treat this as an experimental prerelease, with manual setup available for independent testing.

## 0.9.0-alpha.3

This alpha is intended for fresh installations and setup testing. New events remain unpublished.

- One current database baseline and an atomic SQL installer, with matching hash metadata. The installer refuses an existing application schema.
- A Local/Cloud choice in the setup wizard, with separate local Studio and cloud instructions.
- Explicit cloud options: Data API ON, automatic table exposure OFF, automatic RLS ON; public exposed and app_private unexposed.
- Complete, version-matched Studio files for guest-gateway and admin-invitations, with browser Copy controls and checksum verification.
- GitHub Actions configuration instructions using public repository variables; direct static hosting can use the downloaded config.js.
- Working installer/guide downloads in local publishing, preservation of installation configuration, and clearer phone step navigation.
- Setup/security regression fixtures updated for the current controls and formatted HTML.

Application backup format 2/schema 20261114034908 is the current contract. This alpha does not upgrade an existing schema or accept old backup formats. The installer and functions contain no event data, background photo, credentials or installation-specific connection settings.

At the alpha.3 release, administrator password recovery, optional backup encryption and additional food-interest reporting/messages remained planned. Physical-device, accessibility, email and complete published-journey acceptance remain separate checks.
