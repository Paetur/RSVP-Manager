# iPhone Shortcuts in Invites

Apple Shortcuts is **disabled by default**. An administrator with Settings edit permission can open **Settings → Interface → General → Experimental**, select **Enable Apple Shortcuts** and choose **Save**. Event publication, sending permissions and HTTPS are configured separately. **Cancel** keeps the current setting.

When enabled, open **Home → Main** and expand **iPhone Shortcuts** between the statistics boxes and invitation list. The panel uses the recipient, message, invitation link and optional JPEG saved with each eligible WhatsApp invitation.

## Choose WhatsApp

In **Main → Invites**, expand a household and open **Invitation**. Before choosing **Make draft**, select **Photo & Text** and check **Use WhatsApp**. This applies to [one invitation](HouseholdsAndInvites.md#prepare-one-invitation). To use WhatsApp for future drafts too, set the same choices under **Household → Preferred invitation format**.

The **Photo & Text** group in Invites also includes invitations for iMessage, RCS and social apps. Only invitations saved for WhatsApp can appear in a Shortcuts batch. If a draft is missing, check **Edit delivery** for the selected format, **Use WhatsApp** and the mobile number. For a Ready invitation, choose **Change to Draft** before editing. Changing the household preference leaves existing invitations unchanged.

Once an invitation belongs to a batch, create a new invitation to change its recipient, format or message. Reminders start with the household’s current preference. If you chose WhatsApp only for the original invitation, check **Use WhatsApp** again on the reminder before preparing it for a batch.

## Prepare a batch

1. On a trusted HTTPS installation with a configured HTTPS callback API, publish
   the event when ready for guests. This panel never publishes it for you.
2. Check the recipient, message and picture in the draft. Choose **Make invitation** to move it to Ready.
3. Select at most ten eligible Ready WhatsApp drafts. Open each message/JPEG
   review, verify the recipients and confirm the review checkbox.
4. Choose **Send with iPhone Shortcuts**. This prepares a batch. It does not send
   a message, mark a handoff or mark Sent.
5. Copy launch input, then open a compatible installed runner. Runtime batch
   authorization stays in memory until copied explicitly. Replace the clipboard
   with harmless text after the run. No authorization is placed in the launch URL.

The native [authoring and recovery guide](ShortcutsNativeRunner.md) currently
covers the six-item synthetic pilot. A compatible general runner and the actual
WhatsApp text/photo behavior require acceptance on the iPhone before live guest
use. The website cannot establish that a Shortcut installed, launched or sent a
WhatsApp message. The web installer needs reviewed generic iCloud share links;
it does not create native artifacts.

## Progress and recovery

Batch history shows preparation/expiry and individual pending, in-progress,
processed, partial, failed, unknown and skipped outcomes. Household details show
recipient/channel, handoff, processing, text/photo results, verified delivery
when reliable evidence exists, organizer-confirmed Sent, visits and RSVP.
Processed means the device reported its configured actions completed. It is not
a WhatsApp delivery receipt. Organizer-confirmed Sent remains a separate action
in the existing delivery record.

**Resume this batch** renews its authorization and preserves the same attempts
and pending-result outbox. Use the results-only uploader to retry a callback;
never repeat a send merely because a callback failed. Claimed or processed
attempts are not automatically selected for another batch.

Interrupted, failed, partial and skipped attempts have a separate explicit-retry
review. Stop the old device run, inspect uncertain outcomes and acknowledge that
before creating a new processing attempt. Known completed text/photo steps are
retained by the backend. An uncertain preparation response requires Refresh
progress before another preparation; it is never retried automatically.

Revoke closes batch authorization without erasing history or changing Sent or
RSVP. Revocation remains available to an authorized organizer while unpublished
or using HTTP. Other changes require current sending permission; history requires
Invites read access.

## Invitation visits

Expand any household to see first visit, most recent visit and count, even if it
has no Shortcuts batch. The visit count records qualifying visible browser
visits, with administrator previews excluded and repeat visits grouped.
**Invitation opened** in Logs records link loads separately, grouped within
15 minutes. RSVP is recorded separately. Timestamps use the administrator’s
time settings.

## Local HTTP installations

The organizer panel can display history and visits over the existing local
setup. Batch preparation, renewed device authorization and launch require a
trusted HTTPS website and callback API. Installing this interface does not change
origins, certificates, runtime credentials or event publication. Synthetic mode
stays isolated from real households in the separate test installation.

## Disable the experiment

Under **Settings → Interface → General → Experimental**, clear **Enable Apple Shortcuts** and choose **Save**. The batch workspace disappears and the server refuses new preparation, renewal, processing claims and image retrieval. Existing authenticated result callbacks can still recover a previously completed action; they cannot mark Sent. A valid device manifest becomes status-only with no invitations. Batch history remains stored and invitation visits still appear in household details. Restoring or wiping application data disables Shortcuts and revokes batch access.

A Full backup keeps batch history and visit totals even when activity logs are excluded. A Partial backup omits batches and resets visits. Review saved device results before resuming work. [Installation and recovery](ShortcutBatches.md#installation-and-recovery)
