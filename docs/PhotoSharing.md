# Photo Sharing

RSVP uses the existing Supabase project for photo upload authorization and organizer review. The website can be hosted on GitHub Pages or on your own HTTPS host. Supabase Storage and Google Drive work from a static site through the existing project. Direct Disk is available when the Edge Function can reach a configured private disk endpoint.

## Enable Photo Sharing

1. Set up RSVP and its normal Supabase backend. A fresh installation includes the Photo Sharing database definitions and creates the private RSVP photo bucket. For an existing installation, apply the Photo Sharing database changes after backing up the project. The clean installer is for empty projects.
2. Deploy the **photo-sharing** Edge Function from this release. On hosted Supabase you can paste the complete generated function into Studio. [Download the function](../supabase/studio/photo-sharing.ts)
3. Set the Edge Function secret **RSVP_SITE_ORIGIN** to the exact origin of the RSVP website. The optional **RSVP_PHOTO_SITE_ORIGINS** accepts a comma-separated list of additional exact origins for installations with several website addresses. The function validates administrator sessions or invitation codes internally. Deploy it with platform **Verify JWT** off, as for the guest gateway.

RSVP uses the site's configured public Supabase URL and publishable key to check whether the Photo Sharing function is available. Guests must be able to reach the configured Supabase HTTPS API. On an installation that proxies that API, allow the Photo Sharing function and the signed upload path for the private RSVP photo bucket. The Edge Function serves approved images after checking access. Keep the bucket private.

## Guest access

Open **Settings → Photos** to choose whether guests can upload **Before RSVP is submitted**, **After RSVP is submitted**, or both. The maximum number of photos per household applies across both stages. Uploads go to Photo Review for approval.

Choose when guests can see approved photos in the album using the separate album checkboxes. Both sets of options follow the household’s first submitted RSVP, including a declined RSVP or a submission by an organizer. Food answers and draft replies leave the household in the before-submission stage. **Preview guest access** shows the effect of the current choices. Select **Save** to apply them.

![Guest photo settings with independent upload and approved-album checkboxes before and after RSVP](images/ipad-photo-guest-access.png)

To preview the guest experience, open **Guest Preview → Sample household** or use a household’s Preview action in Invites. The sample uses the before-submission stage, and a named household preview uses its saved RSVP stage. Files selected in preview stay on your device.

## Choose storage

Open **Settings → Storage → Storage plan**. Enable the storage providers you want RSVP to use, then choose a **Default storage** provider for new originals. **Where each original goes** summarizes what happens at upload and afterward. **Save** becomes available when a valid setting changes. **Cancel** restores the saved settings.

![Storage plan with independently enabled providers, a default upload destination and a copy-on-approval plan](images/ipad-photo-storage.png)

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

The supported uploads are JPEG, PNG and WebP files up to 8 MiB. Unapproved photos are accessible only through organizer review.

Guests use **Choose photos** to add files to the selection and can open the picker again before sharing them together. Under **Main → Photos**, organizers use **Upload photos** next to the grid and list toggle. Selecting files creates an item for each photo and starts the upload immediately. Each item shows its progress through preparation, transfer and verification. If a transfer stops, **Retry upload** resumes the unfinished files. A photo is ready for review after verification succeeds.

After verification, RSVP builds a small private thumbnail for grid, list and album views. When Photo Sharing detects a missing thumbnail, it queues the build automatically and shows the job on that photo. A failed build offers **Retry thumbnail**. The gallery can display the original while a thumbnail is unavailable. Zoom and Download use the original.

## Review photos

Open **Main → Photos** and use the grid/list toggle to change layouts. Search or group by **Household** or **Status**. The list shows thumbnail, household, guest, capture date, storage, status and actions. Use **Select** to approve, hide, unhide, move or delete several photos together.

Photo Review reads **Date taken** from the original image’s capture metadata. RSVP checks existing photos in the same background queue and reuses their thumbnails. Images without a capture date show a blank date in the list.

Open an approved photo in the guest album to see its **Household**, **Guest** and **Date taken** below the image. A dash marks a detail that was unavailable. The preview title is **Preview** and **Download** saves the original.

In **Main → Photos**, open a photo and choose **Edit photo details** to correct its Household and Guest labels or edit its capture date and time. You can also save a comment for organizers. Label edits keep the photo attached to its upload household, and a capture date correction takes precedence over the image's metadata.

Choose **Sort by → Date/time** to sort by capture time. Photos without a capture date appear last. Choose **None** to see the saved manual order. Clear grouping, search and selection to reorder in either view. Drag the grip or use its **Move up** and **Move down** controls. The saved order applies to Photo Review.

**Approve**, **Hide from album**, and **Unhide** run in the background for individual photos and selections. Keep reviewing other photos or switch admin sections while RSVP works. Each photo shows its status and offers a retry if the update fails. Approval completes after the configured copies or move succeed. Keep the admin page open while queued updates run.

![Photo Review list with storage locations, Pending, Approved and Hidden statuses, and review actions](images/ipad-photo-review.png)

The admin header shows **Activity** while photo uploads, thumbnail jobs, photo review updates, or invitation confirmations are pending or need a retry. Open it for the breakdown and links to **Invites** and **Photos**.

## Move or delete photos

Under **Main → Photos**, use **Select** and **Move…** to choose an available provider for the selected originals. RSVP keeps the thumbnails and checks that the destination matches the originals before removing the source copies. If storage cleanup is pending, retry the same move.

**Delete… → Delete photos** permanently deletes originals and thumbnails on Direct Disk and in Supabase Storage, and removes their RSVP database records. Google Drive copies go to Google Drive Trash. Manage those files in Google Drive. If deletion is interrupted, **Deletion pending** appears in Photo Review with a **Retry deletion** action. [Google Drive Trash](https://developers.google.com/workspace/drive/api/guides/delete#move_a_file_to_the_trash) · [Supabase Storage deletion](https://supabase.com/docs/guides/storage/management/delete-objects)

**Delete… → Remove a storage copy** keeps the photo in RSVP. RSVP verifies another original before it removes the selected copy.

## Connect Google Drive

Enable the Google Drive API and create a Google OAuth client of type **TVs and Limited Input devices**. In **Settings → Storage → Google Drive**, choose **Connect Google Drive**. Use **OAuth 2.0 Client IDs** to open the Google Cloud client list. Enter the client credentials in RSVP, then use **Copy code** and **Open Google to consent**. **Copy link** lets you open Google's consent page on another device. Approve with the organizer's Google account, then create or select an RSVP-managed folder in Drive. Available scopes, audience rules and refresh-token lifetime depend on the Google OAuth configuration. [Google device authorization](https://developers.google.com/identity/protocols/oauth2/limited-input-device) · [Drive scope](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)

The Edge Function uses the file-specific `drive.file` scope and encrypts the organizer's authorization in private database state. You can set a dedicated, stable **RSVP_PHOTO_ENCRYPTION_KEY** secret before connecting Drive. Without this setting, the function derives its encryption key from the project's server credential. Keep the chosen key with your private recovery records. If the key changes, the organizer needs to reconnect Drive.

**Scan folder** checks files RSVP can access in the selected folder and reports linked, recoverable, missing or inaccessible, and unlinked files. Open **Review recoverable**, select the uploads to recover, then choose **Sync selected** to verify them and put them in **Pending** review.

## Recover existing photos

If you previously used a standalone RSVP Photo Sharing service, preserve its photo directory, settings and review records before retiring it. Existing Drive photos remain in the organizer's Google account. Reconnect Drive from the new settings to authorize future uploads. Back up the Photo Sharing database records, Supabase Storage objects, Direct Disk folder and any Drive originals through their respective providers so they can be recovered together. The application Full backup does not include the Photo Sharing records or files.
