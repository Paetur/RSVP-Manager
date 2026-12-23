# Backups

Application backups are private downloads and may contain names, contacts, invitation codes, replies, accommodation requests, commitments and the invitation background photo.

Open **Settings → Database**. **Backup** contains the export options and **Restore** imports a backup file. Full administrators can also review [Privacy cleanup](#privacy-cleanup) or open **Wipe** for **Wipe all**. Switching tabs or resizing preserves your selections and file options. Validation and confirmation are required before restoring.

## Check the database connection

Open **Settings → Database → Connection** to see the configuration source and the active Supabase project URL. Click the URL or masked public browser key to copy it.

The tab starts disabled. An administrator who can edit Settings can select **Enable Database Connection tab** under **Settings → Interface → General → Experimental**. The site setting keeps the existing administrator permissions in effect.

Open **Manage Backend Profiles** to test a connection or download its public `config.js`. Full administrators can select the read-only **Default profile** to view the first connection saved in the browser. On VM installations with profile management enabled, they can edit the deployed profile or manage other saved profiles. Installations without the VM manager store additional profiles in the current browser. **Test connection** checks the edited URL and key, and **Download config.js** exports them. Profile edits stay in the current Admin page when you switch profiles or close the editor. Choose **Save profile** to store them or **Cancel** to discard them. The website connects using its deployed configuration.

**Local HTTP** remembers separate browser preferences for localhost and private LAN HTTP. Enable the matching option when testing or exporting a profile with a local HTTP URL.

![Database Connection showing the masked public key, read-only Default profile, and Local HTTP preferences](images/ipad-database-connection.png)

On GitHub Pages with hosted backend management enabled, **Hosted backend management** opens the deployment controls. You can also reach them from the administrator sign-in page and the setup wizard, including while the event database is offline. Sign in with GitHub, choose a saved profile, and test the connection. The test checks the RSVP schema, Auth and both RSVP Edge Functions from the hosted site. Choose **Deploy to GitHub Pages** and confirm. Follow the deployment link to see when it finishes. Open Admin in a new tab and verify sign-in on the target. **Restore previous connection** starts another deployment with the previous configuration.

For GitHub Pages without the management service, use the **Deploy RSVP** workflow or the existing two Actions variables. For direct static hosting, install the downloaded file as `js/config.js`. Use the setup wizard to prepare a new database and its first RSVP administrator. [Installation and GitHub Pages setup](../INSTALL.md#configure-jsconfigjs-with-github-actions)

## Full and Partial modes

Choose **Full** or **Partial** when you export a backup. To restore, open the file first. The app detects its type and checks the destination. The event must be unpublished.

| Backup and destination | Suggested action |
|---|---|
| Full backup into an empty installation | **Restore to empty installation** |
| Partial backup into an empty installation | **Restore planning to empty installation** |
| Full backup from this installation with existing data | **Restore this installation** |
| Full backup from another installation into one with existing data | **Import event and suspend other administrators** |
| Partial backup into an installation with existing data | **Restart planning** |

Review the suggested action and select **Validate backup**. Restoring to an empty installation goes directly from validation to **Restore backup**. The other actions require a Full administrator and a fresh safety download before the final confirmation. For a Full backup, **Other restore option** gives Full administrators access to the import that suspends other administrators when the app suggests a different action.

The rehearsal rolls back its work. When the destination has existing data, the report shows the tables with different row counts under **Current** and **In backup**. Open **All table counts** to see the exact table names, matching counts, and any tables marked **Preserved**. Matching counts can still contain different records. An empty destination shows the counts from the backup file.

![Restore rehearsal result showing row-count differences and the All table counts control](images/ipad-restore-rehearsal.png)

| Operation | Activity logs |
|---|---|
| Full backup | Optional |
| Partial backup | Excluded |
| Full restore to a clean database | Optional, when present in the file |
| Restore this installation or import and suspend other administrators | Uses the Full file’s log selection |
| Partial restore | Excluded |

**Full backup** keeps all application backup sections, current replies, immutable RSVP submissions/comments, food commitments, confirmation state and manually confirmed Sent invitations. **Full restore accepts Full backup files only.** A file exported without logs cannot supply them later. [Photo Sharing records and files need a separate backup.](PhotoSharing.md#recover-existing-photos)

**Partial backup/restore** retains selected planning sections and resets invitation codes, replies and food commitments. Food starts at Collect interest. Explicitly selected drafts can carry over when restoring to an empty installation. Activity logs are always excluded. A Full restore requires a Full backup file.

Partial export shows **Venues & sessions**, **Households & guests**, **Food**, **Tasks**, **Language/Text data**, and **Invitation templates**. Under Invitation templates, **Picture album** and **Drafts** have separate checkboxes. The album checkbox includes the picture library. Images needed by selected templates and drafts travel with those records. Event settings and the configured languages and guest appearance are always included. Full export includes every available section.

When exporting **[Tasks](Other.md)**, include **Households & guests** to keep household assignments and **Venues & sessions** to keep the event links. A Tasks-only export keeps categories, deadlines, priorities, notes and names entered as free text. A task marked Assigned returns to Open if the assigned household is omitted. Check notes and helper names before sharing the file.

![The Database Backup tab with Partial backup selected and the individual export sections](images/ipad-backups.png)

Select **Households & guests** to enable **Drafts**. Eligible drafts return to **Review** with their saved wording and pictures. Partial exports skip protected drafts, including those linked to a Shortcuts batch. After publication, **Make invitation(s)** prepares the drafts with the current invitation links.

**Issued-code reservations** is off by default for Partial export. Enable it to include the record of codes already issued, including codes retired from use. A clean Partial restore can carry over those reservations without enabling any past invitation link. A planning restart uses the destination’s reservations. Full backups always include issued-code reservations.

A food planning section without venues leaves venue-specific items unavailable until assigned again. Category/sub-category structure and Food Group membership are retained. Partial backups do not retain administrator-added food commitments.

### Start with an existing guest list

To add selected households and keep the destination event settings, use [Households → Import/Export](HouseholdsAndInvites.md#import-and-export-households). The Partial backup procedure below also transfers the source event settings.

1. On the original event, open **Settings → Database → Backup**. Choose **Partial**, select only **Households & guests** and download the backup.
2. On an empty, unpublished installation with the same backup schema, open **Settings → Database → Restore**. Choose the file and check that the action is **Restore planning to empty installation**. Validate, review and confirm the restore.
3. Review the event name, website address, dates, languages and guest appearance before publishing. A clean restore brings the source event settings with the list. Set up the new sessions and assign invitations.

The list includes archived households, guests, contacts, groups and parent relationships. Session assignments require **Venues & sessions** as well. Old replies, accommodation requests, food commitments and active invitation links do not carry over.

**Restart planning replaces existing planning data.** To keep the destination event, cancel the [planning restart](#restart-planning-from-backup) and use **Households → Import/Export**.

## What the log option covers

When exporting a Full backup or restoring one to a clean database, **Include sections → Include activity logs** controls whether to include existing administration, configuration, access, delivery-change and RSVP-change logs, old restore history and administrator invitation/reference history. On restore, the checkbox appears when the file includes activity logs. Logs can contain personal details. Current replies/submissions, food commitments and Sent records remain in a Full backup even when logs are excluded.

Without logs means old activity history is omitted. Every completed restore still records a **new restore audit entry**; this safeguard is always enabled. No imported snapshot-history feature is used.

## Privacy cleanup

Deleting an eligible invitation draft removes its message, saved recipient details, invitation code and references to pictures and templates. Full backups retain the deletion record even when you exclude activity logs. Restoring that file keeps the deleted draft hidden.

On an older installation, earlier deletions may have left copies in the database. A Full administrator can review them under **Settings → Database → Privacy cleanup**.

1. Check **To remove** and **Kept**. Opening the tab and choosing **Refresh preview** leave all records unchanged. If history is incomplete, compare the records with an earlier backup that includes activity logs.
2. To delete the listed content and unused copies permanently, choose **Remove data…** and then **Remove permanently**. If the preview changes, refresh and review it again. RSVP preserves cancellations, delivery history, device handoffs and pictures still in use.
3. Verify the updated counts and download a fresh Full backup. Earlier backups and downloads may still contain the deleted information. Keep them protected and check their contents before recovery.

## Compressed files

Tick **Compression** under File options to download a smaller gzip file in either Full or Partial mode. Leave it unticked for JSON. Restore accepts either file and opens gzip automatically; the backup contents, checksum and validation rules are unchanged. Both the uploaded file and its opened contents must be at most 20 MB. Damaged or oversized compressed files are rejected before validation or restore.

Compression alone does not encrypt the file. Select **Encryption** separately to protect it with a password. If your browser does not support gzip, the compression option is disabled; use JSON instead.

## Optional encryption

Select **Encryption**, enter a password and confirm it. Compression and encryption are independent; gzip is applied first. Encrypted files download as `.encrypted.json`. Keep the password separately: the file cannot be recovered without it.

Encrypted imports are detected automatically and request that file’s password. Incorrect passwords or damaged files stop before database validation; use Open encrypted backup to retry. Unencrypted JSON/gzip continues unchanged. Decryption does not bypass Validate backup or restore confirmation.

Encryption requires HTTPS or localhost, Web Crypto and Web Workers. See [encrypted backup details and development testing](BackupEncryption.md). Passwords are not saved in settings or browser storage and are not sent to the server for encryption.

## Clean-database recovery restore

Use the suggested action for an **empty, unpublished installation**. Issued-code reservations or other retained records can make an installation ineligible even when its event looks empty.

1. Prepare the destination with the current application baseline and a verified administrator.
2. Open the file. A Full file suggests **Restore to empty installation**. A Partial file suggests **Restore planning to empty installation**.
3. Choose from the included sections for a Partial file or the activity-log option for a Full file that contains logs. Changing the file, restore action or any section choice clears prior validation and confirmation.
4. Select **Validate backup**. The server rehearses the restore and rolls it back. Full restore may require matching verified historical actor accounts wherever retained records reference them. Resolve reported problems before proceeding.
5. Review the result and select **Restore backup**. Choose **Restore backup** to confirm or **Cancel** to return to the review.
6. The application returns to **Home → Main** after a successful restore. Check representative households, replies/comments, food, translations, assignments and any included logs.

The restored event stays **unpublished**. Included historical administrator references return disabled with View only permissions.

Store protected copies away from the planning device and agree retention and recovery ownership.

## Replace event data on this installation

Use **Restore this installation** to return an existing unpublished event to an earlier state. It requires a Full administrator and a complete current-schema Full backup downloaded from the same installation.

1. Install matching code/schema, then take a fresh Full backup before testing. Protect it and its encryption password.
2. Open that backup, check that **Restore this installation** appears, and select **Validate backup**. Review the row count comparison and which tables the installation keeps.
3. Download the fresh safety backup offered by the page. It captures the state being replaced and uses your selected compression/encryption options.
4. Select **Restore this installation** and confirm with **Restore this installation** or choose **Cancel** to return to the review. If data changes or the 30-minute confirmation expires, validate again and download a new safety backup.
5. After replacement, **Home → Main** opens. Review representative invitations, replies, food, wording and pictures. The event remains unpublished.

Event settings, private pictures, household invitation codes, replies, food commitments and delivery records return to the backup state. Current Auth accounts/passwords, administrator access/sessions, pending administrator invitations and security/restore audit history remain; a new restore audit is appended. Failed validation or replacement rolls back atomically. This cannot undo messages already sent or changes to Auth, hosting or runtime configuration.

## Restart planning from backup

Use **Restart planning** to refill an existing unpublished installation from a **Partial** backup. A Full administrator must run the restart.

1. Open the Partial backup, review the suggested **Restart planning** action, and select **Validate backup**. Review the sections carried over, the sections that will be cleared and the row count comparison.
2. Select **Download safety backup** to save a fresh Full backup of this installation. Store it privately. If the destination changes or 30 minutes pass, validate and download a fresh copy.
3. Select **Restart planning** and confirm. The event remains unpublished and food starts at Collect interest. Drafts, including drafts selected in the Partial file, delivery history, active invitation codes, replies, accommodation requests and food commitments are cleared.
4. If you need to undo the restart, open the downloaded Full safety backup on the same unpublished installation and use **Restore this installation**.

The current installation keeps its administrator access, website address, runtime configuration and existing invitation-code reservations. The source registry stays out of the import. When you publish, eligible households receive new invitation codes.

## Current format and infrastructure recovery

Current exports use application backup **format 3**, schema **20261114034908**, with a 46-table manifest. Full backups include accommodation access by venue, requests and organizer follow-up status, separate session menus, household assignments and food answers. Partial backups keep accommodation access when both Households and Venues & sessions are selected. Without the venues, the imported households start with access unchecked. Partial backups leave out accommodation answers. Full files store each referenced picture and template revision once. Partial files read the selected sections and include the shared snapshots those sections need.

Keep the release ZIP, checksum and matching backend files with each backup. Restore checks the exact columns in every table. Identical format and table counts alone do not guarantee compatibility. For pre-1.0 recovery, use the same release that made the backup. [Language CSV exports](Languages.md#enabled-languages-and-interface-wording) are separate.

Passwords, Auth sessions, personal administrator Interface preferences, secret keys, email-service settings, rate-limit counters and hosting configuration require separate infrastructure recovery. App sign-in references, if included, are historical information rather than active sessions. Raw Auth-service audit records are not application-backup data. Keep the repository/deployment configuration with the installation owner and rehearse restoration.

Back up Photo Sharing separately from the invitation background and template pictures in the application backup. Photo Sharing recovery needs the private photo records and the files in each configured provider. [Photo Sharing recovery](PhotoSharing.md#recover-existing-photos)

[All user guides](README.md)

## Wipe and restore application data

Choose **Import event and suspend other administrators** to import a complete Full backup. The app suggests this action for a backup from another installation when the destination already contains data. A Full administrator must validate the backup and download a fresh Full safety backup before confirming. If the app suggests a different action, a Full administrator can select the import under **Other restore option**. Both installations must have the same current schema and exact backup fields. Import uses the whole file and its log selection.

1. Open the Full backup, select the import if needed, and select **Validate backup**. Review the record counts.
2. Select **Download safety backup** and store it privately.
3. Select **Import event and suspend other administrators**. Confirm the import and suspension or choose **Cancel** to return to the review. If data or administrator access changes, or the 30-minute receipt expires, validate and download a fresh safety backup.
4. Review the imported event from **Home → Main**. It stays unpublished.

Import replaces application data and cancels imported pending administrator invitations. It keeps the signed-in administrator’s access, Auth account and preferences. It also keeps the destination website address, installation ID and runtime connection configuration. Other administrators are suspended and their application sessions revoked. Their Auth accounts and passwords are retained. Historical actors are matched by verified email. If no verified destination account matches, the restore attributes the record to the importing administrator and records the original identity and attribution in the new restore audit.

Messages sent from other apps remain delivered. Use the installation’s database, Auth and runtime backups to recover infrastructure and account state.

## Wipe all without importing a backup

**Settings → Database → Wipe → Wipe all** clears application data. It requires a Full administrator and an unpublished event. To import a Full backup and suspend other administrators in one operation, use **Import event and suspend other administrators** on the **Restore** tab.

1. Review the current counts and choose whether to retain your current administrator.
2. Download the required fresh safety backup. The download uses the selected backup compression and encryption options. Keep the file and any password privately.
3. Select **Wipe all**, then confirm with **Wipe all** or choose **Cancel** to return to the review. A changed destination, expired preparation or uncertain response requires a new review; the page does not retry automatically.

This clears event content, private pictures, household links, replies, food commitments, delivery history and application administrator access. With **Retain current administrator** checked, only your current application administrator remains and **Home → Main** opens. With it unchecked, the application signs you out and opens the first-administrator setup wizard. Supabase Auth accounts and passwords are retained in either case. Connection configuration, the database schema and installation identity remain. Retired invitation codes and session revocations remain protected against reuse.

The empty event is unpublished. All Shortcuts capabilities are revoked and the experimental feature is disabled. An application safety backup does not restore Auth passwords or infrastructure configuration; follow the installation owner's recovery procedure.
