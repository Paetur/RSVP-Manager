# RSVP Manager

A private invitation and event-planning app for keeping guests, replies, venues, food and practical arrangements together. Designed for use on an iPad as well as a desktop browser.

Guests use their own invitation link. Organizers sign in to manage the event, with access that can be tailored to each administrator.

[What’s new in 0.21.0](docs/ReleaseNotes.md#0210)

## Screenshots

Examples from fictional events in dark mode at tablet width.

### Invites

![Combined view with contact, invitation, RSVP, Food and Accommodation](docs/images/ipad-invites-combined.png)

### Accommodation

![Household access to accommodation assistance at two venues](docs/images/ipad-accommodation-manage.png)

### Food access

![Food access by household and session](docs/images/ipad-food-access.png)

### Templates

![Photo & Text preset with Message and Picture selected](docs/images/ipad-templates.png)

### Photo Review

![Photo Review list with thumbnails, storage locations, and review actions](docs/images/ipad-photo-review.png)

## What you can do

- Organize households and guests, import or export selected households, and review archived records and invitation code history.
- Choose who to invite to each session and set separate RSVP deadlines. Extend an invitation after a reply while keeping the original link and confirmed answers.
- Offer help finding accommodation to selected households at each venue. Make an answer optional or required for households attending each venue. Guests can ask for help before they reply or submit their answers together with RSVP and Food.
- Review replies and organizer changes in household RSVP history, and submit a first RSVP on behalf of a household.
- Share a menu across sessions or set separate dishes, deadlines and assignments. Manage food access by household and session. Food Groups reserve every included item together without exceeding capacity.
- Open shared read-only recipe dialogs with Print and Close, including printable PDFs.
- Assign tasks to households or helpers, link them to sessions or venues and track deadlines.
- Choose Photo & Text, Text-Only or Email. Pick a matching template for one invitation or generate drafts in bulk for households with a single match. Review drafts and move selected invitations between Draft and Ready. Copy recipients and invitations for manual sending, then mark the selected households Sent in the background.
- Switch between Combined, Delivery and Responses in Invites. Find households that opened an invitation and still need to reply, prepare reminders and export selected responses.
- Follow replies by session in [Overview](docs/HouseholdsAndInvites.md#invites-overview). Enable [Needs attention](docs/HouseholdsAndInvites.md#needs-attention) in Experimental settings to check invitations before sending and see who needs a reminder.
- Give guests recipes and dish notes in their language. Expand [Preparation](docs/FoodAndRecipes.md#preparation) to check shortages and print a kitchen list for each session.
- Collect photos and captions, organize approved photos into albums and moderate guest comments. Choose when guests can browse and upload. Set the gallery order and let guests play a slideshow. Store originals in private Supabase Storage, Google Drive, or Direct Disk on a configured host.
- Manage event wording in multiple languages.
- Give administrators Full, View only or Custom access.
- Download Full or selected Partial backups, optionally protect them with password-based encryption, and restart planning on an unpublished installation with a Full safety backup.

## Downloads and installation

Download **[0.21.0](https://github.com/Paetur/RSVP-Manager/releases/tag/v0.21.0)** for the installation ZIP and checksum. The release starts unconfigured, so each installation has its own data. [Installation instructions](INSTALL.md)

**All releases before 1.0 are development releases for [fresh installations only](INSTALL.md#fresh-installations-only).** Use an empty application database and matching website and Edge Functions. There is no supported upgrade path between versions. [Release notes](docs/ReleaseNotes.md) · [Photo Sharing setup](docs/PhotoSharing.md)

For a new cloud project, the [trusted automatic setup companion](docs/AutomaticSetup.md) can perform first-time setup from your own computer. The manual wizard and Studio guides remain available. Encryption usage and requirements are in [Backup encryption](docs/BackupEncryption.md).

Use the [GitHub Pages deployment template](deployment/README.md) to publish a selected release under a path such as `/marriage/`, without downloading ZIP files manually. The workflow does not create a backend or publish your event.

## Start here

**Guests:** use the private link provided by your organizer. See [Replying to an invitation](docs/Guests.md).

**Organizers:** open your installation’s administrator page and sign in. See [Getting started](docs/GettingStarted.md).

**Using your own installation:** open `setup.html` in your installation for the database, administrator and hosting steps. The guides below explain everyday use once that setup is ready.

## User guides

| I want to… | Guide |
|---|---|
| Find my way around and understand View/Edit | [Getting started](docs/GettingStarted.md) |
| Manage people, invitations and replies | [Households and invitations](docs/HouseholdsAndInvites.md) |
| Follow up on outstanding invitations or export responses | [Invites views and filters](docs/HouseholdsAndInvites.md#find-households-to-follow-up-with) |
| Arrange food, quantities and recipes | [Food and recipes](docs/FoodAndRecipes.md) |
| Track practical jobs and things to bring | [Tasks](docs/Other.md) |
| Translate event content and change my interface language | [Languages](docs/Languages.md) |
| Add administrators or adjust their access | [Administrators](docs/Administrators.md) |
| Keep a backup and understand restoration | [Backups](docs/Backups.md) |
| Collect photos, organize albums and review comments | [Photo Sharing](docs/PhotoSharing.md) |
| Find a quick answer | [Frequently asked questions](docs/FAQ.md) |

These guides are organized as individual pages so they can later form a wiki.

## Before inviting guests to respond

Review your venues, sessions, guest assignments, translations and contact details. Test a complete invitation and reply on the devices you intend to use. Keep the event unpublished until you are ready and have approved publication.

Use the Service chip to copy the recipient number or email. Open a draft for review, then use Make invitation(s) to prepare it on a published event. Use the invitation chip to copy the prepared invitation. If the Text button appears, use it to copy the message and RSVP link alone. Check the full caption and RSVP link after pasting, send in your messaging app, then return to use Mark sent. Administrator invitations use a separate email process.

Private invitation links and downloaded backups should be shared only with the people who need them.
