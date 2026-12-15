# Photo Sharing

RSVP uses the existing Supabase project for photo upload authorization and organizer review. The website can be hosted on GitHub Pages or on your own HTTPS host. Supabase Storage and Google Drive work from a static site through the existing project. Direct Disk is available when the Edge Function can reach a configured private disk endpoint.

## Enable Photo Sharing

1. Set up RSVP and its normal Supabase backend. A fresh installation includes the Photo Sharing database definitions and creates the private RSVP photo bucket. For an existing installation, apply the Photo Sharing database changes after backing up the project. The clean installer is for empty projects.
2. Deploy the **photo-sharing** Edge Function from this release. On hosted Supabase you can paste the complete generated function into Studio. [Download the function](../supabase/studio/photo-sharing.ts)
3. Set the Edge Function secret **RSVP_SITE_ORIGIN** to the exact origin of the RSVP website. The optional **RSVP_PHOTO_SITE_ORIGINS** accepts a comma-separated list of additional exact origins for installations with several website addresses. The function validates administrator sessions or invitation codes internally. Deploy it with platform **Verify JWT** off, as for the guest gateway.

RSVP uses the site's configured public Supabase URL and publishable key to check whether the Photo Sharing function is available. Guests must be able to reach the configured Supabase HTTPS API. On an installation that proxies that API, allow the Photo Sharing function and the signed upload path for the private RSVP photo bucket. The Edge Function serves approved images after checking access. Keep the bucket private.

Serve the complete `js/vendor/photo-preparation/` directory with the website, including both `.wasm` files and the notices. The browser loads the decoders on demand. For hosts with a restricted list of static files or a Content Security Policy, check the worker, module and WebAssembly requirements. [Photo decoder files and hosting requirements](../js/vendor/photo-preparation/README.md)

## Guest access

Open **Settings → Photos** to choose whether guests can upload **Before RSVP is submitted**, **After RSVP is submitted**, or both. The maximum number of photos per household applies across both stages. Uploads go to Photo Review for approval.

Choose when guests can see approved photos in the album using the separate album checkboxes. Both sets of options follow the household’s first submitted RSVP, including a declined RSVP or a submission by an organizer. Food answers and draft replies leave the household in the before-submission stage. **Preview guest access** shows the effect of the current choices. Select **Save** to apply them.

In **Photos**, **Storage plan** and **Uploads**, look for **Cancel** and **Save** at the bottom right. Both stay disabled until you make a change. **Cancel** restores the saved values for that form. If **Save** stays disabled after an edit, check the fields and destination requirements.

![Guest access preview for a 20-photo limit, uploads open before and after RSVP, and album access after RSVP](images/ipad-photo-guest-access.png)

To preview the guest experience, open **Guest Preview → Sample household** or use a household’s Preview action in Invites. The sample uses the before-submission stage, and a named household preview uses its saved RSVP stage. The picker in signed-in Guest Preview keeps selected files on your device.

## Set upload limits and test bandwidth

Open **Settings → Storage → Uploads** and choose **Save** after changing a setting. The number of photos a household can share is set separately under **Settings → Photos**.

| Setting | Default | Applies to |
|---|---|---|
| Guest parallel uploads | 2 at a time | Each guest browser can send 1, 2 or 3 photos at once. |
| Maximum file size | 8 MiB | Each file sent to storage by a guest or organizer. Choose 2, 4, 6 or 8 MiB. |
| Convert HEIC to JPEG | On | Guests and organizers can select supported HEIC and HEIF photos. |
| Resize oversized photos | On | Guests and organizers can upload a smaller copy when the selected file exceeds the limit. |
| Organizer parallel uploads | Auto | This browser saves a separate limit for each provider. Choose Auto or 1–9 simultaneous uploads. |

![Uploads with the event limits, both photo preparation switches and the browser’s organizer settings](images/ipad-photo-uploads.png)

### Test upload bandwidth

Under **Organizer uploads**, select an enabled **Storage provider** and choose **Run bandwidth test**. RSVP tests one through nine simultaneous connections, removes the temporary samples and reports elapsed time and total speed. The recommendation is the smallest number of connections that reached at least 90% of the fastest measured speed.

**Auto** starts at two connections and uses the latest successful recommendation for this browser and provider. To set a fixed number, select **Use recommendation** or choose the number yourself, then **Save**. The next organizer batch uses the setting for its default storage provider. Guest uploads use the event’s **Guest parallel uploads** setting.

## Choose storage

Open **Settings → Storage → Storage plan**. Enable the storage providers you want RSVP to use, then choose a **Default storage** provider for new originals. **Where each original goes** summarizes what happens at upload and afterward. **Save** becomes available when a valid setting changes. **Cancel** restores the saved settings.

On a phone, swipe the row of tabs to reach more providers. The selected tab scrolls into view.

### If Google Drive is unavailable

1. Choose **Set up Google Drive** below the provider choices. Your storage plan edits stay in place.
2. [Connect the account](#connect-google-drive) and select a folder. If the account is already connected, check that the folder is still accessible.
3. Return to **Storage plan**, check **Google Drive** and choose how to use it. Selecting a folder alone leaves the plan unchanged.

![Storage plan on a phone with Google Drive disabled until setup and a Set up Google Drive button](images/phone-storage-drive-setup.png)

If a saved destination loses access, you can uncheck it. Choose an available default and update any copy or move destinations before saving.

### Choose what happens to originals

![Three providers enabled with Supabase Storage as the default and copies to Direct Disk and Google Drive on approval](images/ipad-photo-storage.png)

| Storage approach | Where originals go |
|---|---|
| Keep in default storage | Keep each original in the provider it uploaded to. With only Supabase Storage enabled, originals and thumbnails stay in the private bucket. |
| Copy on approval | Keep the original in the default provider and copy it to the selected destinations when approved. Default Supabase Storage with a Google Drive copy matches the earlier Drive-copy option. |
| Copy after upload | Keep the original in the default provider and copy it to the selected destinations after RSVP verifies the upload. An interrupted transfer can be retried. |
| Move on approval | On approval, verify one destination copy before removing the source original. The thumbnail is kept. |

The storage plan is recorded when a photo is reserved. Changes to the plan apply to subsequent uploads. Google Drive uploads use the organizer's selected private Drive folder. The browser sends originals directly to Supabase Storage or Google Drive when either is the default. For Direct Disk, it sends the original to the same Photo Sharing Edge Function through a short-lived signed upload URL. The Edge Function serves approved images after checking access.

### Check usage and capacity

- **Google Drive** shows the connected folder and **Google storage** used, available and total when Google reports a limit. The figures cover storage across Google services. A Workspace account can report its organization's shared pool. [Google storage quota fields](https://developers.google.com/workspace/drive/api/reference/rest/v3/about)
- **Direct Disk** shows the configured folder and available disk space when capacity reporting is configured. **Check storage** writes, reads and removes a small test file.
- **Supabase Storage** shows usage for the private photo bucket. On a hosted project, **View Supabase usage** opens the organization usage dashboard. On a self-hosted project with capacity reporting, the tab also shows free space on the filesystem used by Supabase Storage.

![Google Drive provider details with the connected folder and Google storage quota](images/ipad-photo-google-drive.png)

![Direct Disk provider details with a writable folder and available disk space](images/ipad-photo-direct-disk.png)

![Self-hosted Supabase provider details with photo bucket usage and available disk space](images/ipad-photo-supabase.png)

### Direct Disk setup

Direct Disk writes originals to a private folder on an existing web server. It can also hold thumbnails for photos uploaded there. For self-hosted sites, adapt the [nginx disk configuration](../deployment/photo-disk.nginx.conf.example) on the machine holding the folder. The nginx worker must own the private folder and its upload staging directory. Store the folder outside the public website and allow only the Edge host to reach the disk route over HTTPS or an encrypted private network. Use a local filesystem for the folder and its staging directory.

Create an nginx password entry for user `rsvp-photo` with a random URL-safe token of at least 32 characters. Set **RSVP_PHOTO_DISK_URL** to the private endpoint ending in `/rsvp-photo-disk/`, **RSVP_PHOTO_DISK_TOKEN** to the matching token, and optionally **RSVP_PHOTO_DISK_LABEL** to a short organizer-facing description. The Edge Function checks that it can write and remove a probe before enabling the provider. Keep the credentials in server configuration. If a site's HTTPS endpoint proxies Photo Sharing, allow signed `PUT` requests to `/functions/v1/photo-sharing?upload=…` with an 8 MiB request limit as well as the usual Photo Sharing requests.

Set **RSVP_PHOTO_DISK_HOST** and **RSVP_PHOTO_DISK_FOLDER** for the organizer's Direct Disk panel. To report free space, schedule the [storage capacity helper](../deployment/photo-storage-capacity.py) with the actual storage filesystem path and the private status JSON file as its two arguments. Serve that file through the disk endpoint's authenticated `capacity.json` location. For self-hosted Supabase, run it against the filesystem used by Supabase Storage and set **RSVP_PHOTO_SUPABASE_METRICS_URL** to its JSON endpoint on the private backend network. Capacity is shared with all services using the same filesystem.

## Upload photos

RSVP sends JPEG, PNG and WebP files within the event limit as selected. When enabled, photo preparation converts supported HEIC photos to JPEG, compresses large files and reduces dimensions as needed. The browser prepares one photo at a time while other files can transfer. The uploaded copy becomes the original for Photo Review, storage transfers and downloads. The source file stays on the uploader’s device.

RSVP can prepare files up to 80 MiB. Very large pixel dimensions, a format the browser cannot decode, or a copy that still exceeds the saved limit can prevent an upload. In that case, select a smaller JPEG. Unapproved photos are accessible only through organizer review.

Guests sharing an invitation select **Photographer for next upload** before **Choose photos**. The sole guest gets credit automatically. When guests confirm their file selection, uploads start and **Uploads this session** shows each photo’s progress. **Received for review** stays on the row after the batch notice closes. Guests can correct the photographer or delete their own pending submission for up to an hour during that visit. [Guest upload instructions](Guests.md#photo-sharing)

When uploads close or a household reaches the limit, guests see their total. They can still open the album if you allow it at that RSVP stage. [Closed uploads and the album](Guests.md#when-uploads-close)

Under **Main → Photos**, organizers use **Upload photos** next to the grid and list toggle. Selecting files switches Photo Review to List view, creates an item for each photo and starts the upload immediately. RSVP uses this browser’s **Parallel uploads** setting for the batch. Each photo shows its own preparation, upload and verification status. Other photos keep uploading if one fails. Use **Retry upload** beside a failed photo to retry it. A photo is ready for review after verification succeeds. Organizer uploads use the event name for **Household** and the signed-in organizer’s name for **Guest**.

Guest upload receipts, Photo Review upload rows and **Activity → Photos** show the percentage and amount sent for each file when the browser reports byte progress. A full bar means the browser sent the file. RSVP verifies the upload before marking it ready for review. Transfers without byte measurements show an animated bar during upload.

![Photo Review showing a completed upload, two transfers with byte progress and a queued photo](images/ipad-photo-activity.png)

After verification, RSVP builds a small private thumbnail for grid, list and album views. When Photo Sharing detects a missing thumbnail, it queues the build automatically and shows the job on that photo. A failed build offers **Retry thumbnail**. The gallery can display the original while a thumbnail is unavailable. Zoom and Download use the original.

## Review photos

Open **Main → Photos** and use the grid/list toggle to change layouts. In List view, **View** selects a Phone, Tablet or Desktop preset and lets you choose which columns to show. The list starts with the preset that matches your screen width. To save your starting columns for each screen size, use **Settings → Interface → Photo appearance**. Changes made in the review toolbar apply for the current session.

![Photo appearance settings for the Tablet preset with optional Resolution and Size columns](images/ipad-photo-appearance.png)

Search or group by **Household** or **Status**. Use **Select** to approve, hide, unhide, move or delete several photos together.

Photo Review reads **Date taken** from the capture metadata when available. **Resolution** and **Size** describe the file saved in storage, including any resizing done before upload. When you show Resolution, RSVP fills in available dimensions for older photos in the background and reuses their thumbnails. A dash marks details that are unavailable.

Open an approved photo in the guest album to see its **Household**, **Guest** and **Date taken** below the image. A dash marks a detail that was unavailable. The preview title is **Preview** and **Download** saves the original.

In **Main → Photos**, open a photo and choose **Edit photo details** to correct its Household and Guest labels or edit its capture date and time. You can also save a comment for organizers. Label edits keep the photo attached to its upload household, and a capture date correction takes precedence over the image's metadata.

Choose **Sort by → Date/time** to sort by capture time. Photos without a capture date appear last. Choose **None** to see the saved manual order. Clear grouping, search and selection to reorder in either view. Drag the grip or use its **Move up** and **Move down** controls. The saved order applies to Photo Review.

**Approve**, **Hide from album**, and **Unhide** run in the background for individual photos and selections. RSVP processes up to three approvals at once, including their storage transfers. Keep reviewing other photos or switch admin sections while RSVP works. Each photo shows its status and offers a retry if the update fails. Approval completes after the configured copies or move succeed. Keep the admin page open while queued updates run.

Photo activity appears above the results in **Main → Photos**. When you switch tabs, open **Activity → Photos** in the admin header to see the same jobs. Each upload, approval, move or deletion batch shows a progress bar and a completed count, such as **1/32 photos**. An approval counts as complete after its configured storage transfers finish. Expand a job to see individual stages and retries. **Cleanup pending** means a move verified the destination and still needs to remove a source copy. **Clear completed** removes finished batches from the activity list and keeps ongoing jobs and retries available.

![Photo Review list with storage locations, Pending, Approved and Hidden statuses, and review actions](images/ipad-photo-review.png)

The admin header also links to background invitation confirmations and their retry status.

### Recover an interrupted upload

- For a transfer that failed in the open invitation or Photo Review, retry that photo in its upload row. Guest uploads pause and retry automatically when the service is busy.
- If a file reached Supabase Storage but verification never finished, choose **Main → Photos → Repair**. RSVP checks uploads started at least one minute and less than 24 hours ago. It verifies the stored file before adding it as **Pending** and queues failed thumbnails for another attempt.
- For a file in the connected Google Drive folder, use **Scan folder** and review recoverable uploads. [Google Drive recovery](#connect-google-drive)

## Move or delete photos

Under **Main → Photos**, use **Select** and **Move…** to pick a destination enabled in **Settings → Storage → Storage plan**. RSVP keeps the thumbnails and checks that the destination matches the originals before removing the source copies. If storage cleanup is pending, retry the same move to finish removing its source copy.

**Delete… → Delete photos** permanently deletes originals and thumbnails on Direct Disk and in Supabase Storage, and removes their RSVP database records. Google Drive copies go to Google Drive Trash. Manage those files in Google Drive. If deletion is interrupted, **Deletion pending** appears in Photo Review with a **Retry deletion** action. [Google Drive Trash](https://developers.google.com/workspace/drive/api/guides/delete#move_a_file_to_the_trash) · [Supabase Storage deletion](https://supabase.com/docs/guides/storage/management/delete-objects)

**Delete… → Remove a storage copy** keeps the photo in RSVP. RSVP verifies another original before it removes the selected copy.

## Connect Google Drive

Enable the Google Drive API and create a Google OAuth client of type **TVs and Limited Input devices**. In **Settings → Storage → Google Drive**, choose **Connect Google Drive**. Use **OAuth 2.0 Client IDs** to open the Google Cloud client list. Enter the client credentials in RSVP, then use **Copy code** and **Open Google to consent**. **Copy link** lets you open Google's consent page on another device. Approve with the organizer's Google account, then create or select an RSVP-managed folder in Drive. Available scopes, audience rules and refresh-token lifetime depend on the Google OAuth configuration. [Google device authorization](https://developers.google.com/identity/protocols/oauth2/limited-input-device) · [Drive scope](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)

The Edge Function uses the file-specific `drive.file` scope and encrypts the organizer's authorization in private database state. You can set a dedicated, stable **RSVP_PHOTO_ENCRYPTION_KEY** secret before connecting Drive. Without this setting, the function derives its encryption key from the project's server credential. Keep the chosen key with your private recovery records. If the key changes, the organizer needs to reconnect Drive.

**Scan folder** checks files RSVP can access in the selected folder and reports linked, recoverable, missing or inaccessible, and unlinked files. Open **Review recoverable**, select the uploads to recover, then choose **Sync selected** to verify them and put them in **Pending** review.

## Recover existing photos

If you previously used a standalone RSVP Photo Sharing service, preserve its photo directory, settings and review records before retiring it. Existing Drive photos remain in the organizer's Google account. Reconnect Drive from the new settings to authorize future uploads. Back up the Photo Sharing database records, Supabase Storage objects, Direct Disk folder and any Drive originals through their respective providers so they can be recovered together. The application Full backup does not include the Photo Sharing records or files.
