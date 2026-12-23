# Administrators

Use Settings → Administrators to review members, add someone, manage pending invitations and review sessions.

## Sign in and recover a password

The sign-in fields support password-manager AutoFill, including Apple Passwords. Use your administrator email and current password. The version number is at the right of the top menu.

Choose **Forgot password?**, enter your administrator email and select **Send reset link**. The result uses the same wording whether or not an account exists. Delivery depends on the installation's Supabase Auth email configuration.

Open the latest recovery email and choose a new password of at least 12 characters, then confirm it. Save changes only the Supabase Auth password; your RSVP Manager permissions are retained. After a successful reset, sign in again. Recovery applies only to the account identified by its reset link; a different account signed in elsewhere remains separate. Expired, consumed or incomplete links offer a new reset request. Network failures retain the draft for retry; refreshing a consumed recovery screen does not open the dashboard.

The recovery link returns to this installation's exact `admin/` address, including any hosting subdirectory. Use the installation's approved Auth redirect address. Native device AutoFill and actual email delivery still need operator acceptance.

## First administrator and setup closure

For a new installation, the trusted setup companion can create the first **Supabase Auth account** and grant it Full administrator access. Its Local mode requires the current empty schema, local Auth and Edge Functions to be installed first; Cloud mode performs the dedicated-project setup. See [first-time setup](AutomaticSetup.md).

The setup wizard link disappears once setup is locked. Opening `setup.html` directly cannot reopen first-admin creation after an administrator exists, the installation is completed or the event is published. A suspended administrator does not make the installation new again. Use sign-in or password recovery for an existing installation.

## Access levels

- **Full administrator:** all sections and access management. At least one active Full administrator must remain.
- **View only:** read the permitted information without ordinary editing, invitation sending or backup operations.
- **Custom:** choose No access, View or Edit for each section.

Invitation sending, managing administrator membership, revoking other administrators’ sessions, exporting backups and restoring backups are distinct powers. **Manage members** covers administrator membership management; only Full administrators change access permissions. A local pencil never overrides the account’s permissions.

The [Accommodation menu](HouseholdsAndInvites.md#accommodation-assistance) requires the event feature and access to Venues, Households and Invites. To grant access or update requests, an organizer needs Edit access to both Households and Invites.

Use the pencil beside a member to change their name or access. Save requires confirmation. Cancel discards the draft.

![A sample administrator’s View only access with per-section permissions](images/ipad-admin-access.png)

## Working with another administrator

When another administrator changes event data, a dialog offers **Refresh** and **Dismiss**. The app checks when you return to the tab and periodically while it is visible. After **Mark sent**, the first update can appear beside the invitation controls so you can keep working.

In **Main**, a new RSVP or a change to Food or Accommodation also brings up the dialog. Opening an invitation alone updates visit counts quietly. The dialog waits for you to finish editing. **Refresh** loads the full event. **Dismiss** keeps your current view until you choose to refresh. A later change can prompt you again.

If a household, venue or session changes while you are editing it, the app stops the older save and leaves your edits open. Note your changes before closing the editor. Refresh, reopen the record and apply your edits to the latest version.

## Add someone

Enter a display name and email, then choose:

- **Send invitation:** the person receives an email and must verify/sign in and explicitly accept.
- **Add manually:** the app checks for an existing account with a verified email and asks you to confirm. It does not send an invitation email.

New additions start with View only access. Full administrators can customize a pending invitation with its pencil, or change the member’s access after addition.

## Suspend, enable or remove

Use **Suspend access** before choosing **Remove administrator**. Their account and historical records are retained. Enabling a suspended or restored member requires a verified account and confirmation.

Re-enabling does not revive old revoked sessions: the person signs in again. Administrators listed as Restored · Disabled need their access reviewed before you enable them.

## Sessions

Open **Settings → Administrators**. Use **Administrators** for people, access and invitations. Choose **Active sessions** to see signed-in devices and revoke access.

Everyone can revoke their own application sessions, including their other sessions. A separate permission allows revoking other administrators’ sessions. If you cannot view Administrators, open **Settings → Interface → General** to find your sessions.

Use **Revoke session** to end that browser’s access on its next request. The session list shows the browser and device when recognizable. **Session refreshed** shows when the sign-in last renewed, if that time is available.

![Active session showing the current browser and a second device, with an option to revoke other sessions](images/ipad-active-session.png)

## Logs

Full administrators can open **Settings → Logs → Activity**. Search for a name or change, or select several categories and actions in their dropdowns. The **Guests** and **Admin** shortcuts in **Category** start with all recorded activity for that group. You can then narrow the results further.

In **Activity** and **Invitation codes**, enter dates in the format shown in the fields or use the calendars. Both tabs follow your interface date preference. Use **Search logs** to apply the dates and search text or **Reset** to clear the filters. Date filters use the event time zone, and the list shows your local time.

![Activity filtered by event dates with household, RSVP, invitation and sign-in entries](images/ipad-logs-filters.png)

**Household RSVP submitted** records that the household submitted and locked its RSVP. Separate rows show each guest’s answer and the session it belongs to. Organizer corrections record the administrator and any optional private note from **Edit RSVP**. Expand a row for more information, then open **Technical details** if you need its log reference, UTC timestamp or submission ID. Invitation opens from the same household within 15 minutes are grouped.

For one household, open **Main → Invites**, expand the household, select **RSVP**, and open **RSVP history**. Organizers with Invites view access can see submissions and attendance changes for that household. Food history requires Food view access, and private notes require Full access.

### Invitation codes

As a Full administrator, open **Settings → Logs → Invitation codes** and search by household name, guest name or the complete code. Narrow the list by status or by the dates when codes were issued. Expand a result to see recorded events such as when the code was issued, sent, opened, replaced or retired. A send shows the saved delivery method where available, even if the household’s [preferred invitation format](HouseholdsAndInvites.md#choose-an-invitation-format) has since changed. Use the household button to open the corresponding active, archived or [deleted household](HouseholdsAndInvites.md#delete-an-unused-household) where available.

![Invitation codes with a masked archived code expanded to show issue, delivery, opening and retirement](images/ipad-invitation-codes.png)

Codes are masked. **Reveal code** shows one at a time. Closing the row hides it again. Retired codes stay reserved. Older records and backups without activity logs can have missing dates, reasons or household names. **Unknown** means the retained information cannot establish the status.

## Photo review

Configure the existing Supabase project and turn on **Home → Events → Features → Photo Sharing** to show the Photos tab and allow guest access. **Settings → Photos** holds guest uploads, the household limit and album visibility by RSVP stage. In **Guest gallery**, choose the opening view, thumbnail size, grouping and sort order. [Allow guests to change their view](PhotoSharing.md#guest-gallery) if you want them to set their own preferences. **Settings → Storage** holds the storage plan and provider details. [Photo Sharing setup](PhotoSharing.md)

In **Settings → Storage → Uploads**, choose a maximum file size and whether to convert HEIC photos and resize large files for everyone. Set guest parallel uploads for the event. Under **Organizer uploads**, you can test and set the transfer limit for each provider in this browser. [Upload settings](PhotoSharing.md#set-upload-limits-and-test-bandwidth)

Open **Home → Photos → Review** to check guest uploads or upload photos as an organizer. Use **Group by** and **Search** to find photos. Pick a screen preset under **View by**. Open a thumbnail to move through the results or use **Select** for bulk review. **Hide from album** keeps the photo available for organizer review. [Photo Review guide](PhotoSharing.md#review-photos)

In **Albums**, create collections, choose covers and organize approved photos. In **Comments**, review guest messages. The pencil on a photo edits its caption. Check **Show caption to guests** before sharing. [Albums, captions and comments](PhotoSharing.md#albums-captions-and-comments)

**Activity** shows progress above the list and moves to the header when you switch tabs. Use **Retry upload** for a failed transfer. If a guest closed the invitation during verification, use **Repair** to check for a recent upload in Supabase Storage. [Recovery options](PhotoSharing.md#recover-an-interrupted-upload)

## Personal settings

Settings first opens **Application**. **Settings → Interface** offers **General**, **Invites appearance**, **Photo appearance**, **Overview appearance** and **Event messages**. **General** has tabs for **Appearance**, **Date and time**, **HTTP/SSL** and **Experimental**. Appearance and Date and time share your personal preferences. HTTP/SSL and Experimental have independent controls, subject to your permissions. Settings editors manage Apple Shortcuts and Database Connection visibility under **Experimental**. Each personal preference form saves its own choices to your administrator account. Use **Event messages** to manage Admin and Guest notices for the event. [Event messages guide](GettingStarted.md#temporary-status-messages)

**Button hover appearance** offers Toolbar, Pencil and Create examples. Delete actions stay red, with an icon and label on desktop and a label on phones.

[All user guides](README.md)
