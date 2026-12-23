# Getting started

Open the administrator link for your installation and sign in with your own account. If you have received an administrator invitation, verify your email and accept it first.

Sign-in supports password-manager AutoFill. If you have forgotten your password, choose **Forgot password?** and follow the latest reset email. The new password must have at least 12 characters; resetting it keeps your administrator permissions. See [administrator sign-in and recovery](Administrators.md#sign-in-and-recover-a-password).

For a first installation, use the [trusted setup companion](AutomaticSetup.md) to create the first Supabase Auth account and grant Full administrator access. Setup closes at the installation checkpoints and its link is hidden afterward. Opening the setup address again does not create another first administrator or reset the installation.

## Find your way around

The top bar opens **Home**, **Languages** (the globe beside Home) and **Settings**. Use the globe to translate event content. Choose the language code beside **Refresh** to change your [own interface language](Languages.md). Your permissions determine which sections appear. On desktop, the release version appears under your name after sign-in.

- Press **Tab** to move between the top buttons in that order. Press **Shift+Tab** to go back and **Enter** to open the selected section.
- Within a row of tabs, use **Left** and **Right** to switch tabs. **Home** and **End** jump to the first and last tabs.
- On a phone, swipe across the tab row to see more choices. **Interface** and **Storage** each have a second row that scrolls independently. The selected tab stays in view.

Home opens **Main**, which contains Overview and Invites. In **Overview**, choose a status count to filter Invites. Switch between sessions when several require replies. Expand **Breakdown** for more filters and totals. When Apple Shortcuts is enabled, its box appears between Overview and Invites.

Invites starts in **Combined**. Use **Delivery** to [prepare invitations](HouseholdsAndInvites.md#make-and-send-bulk-invites) and **Responses** to [follow up with households](HouseholdsAndInvites.md#find-households-to-follow-up-with). Your search, filters and selected households stay in place when you switch views. **Group by** and **Sort by** show the current choices. Use **View by** to try the **Phone**, **Tablet** or **Desktop** layout without changing your saved settings.

The other Home tabs are **Events**, **Venues**, **Households**, **Food**, **Accommodation**, **Photos** and **[Tasks](Other.md)**, depending on enabled features and permissions. Look above the content boxes for additional tabs. For example, **Photos** opens **Review**, **Albums** and **Comments**. [Organize guest photos](PhotoSharing.md#albums-captions-and-comments)

### Check publication

**Settings → Application** opens the Publication card. Check who has guest access, how the site is hosted and whether invitations can be delivered. On phones each value appears below its label. Full administrators can also review the launch checklist. Pending checks appear first.

![Unpublished example on a phone showing private preview access, static hosting and delivery after publication](images/phone-publication.png)

When the event is ready, acknowledge the release checks, select **Publish event** and confirm. Opening the card or checking the box alone leaves guest access unchanged.

### Edit a record

Use the pencil beside a record to edit it. If you already see **Save** and **Cancel**, you can edit the fields directly. **Save** is usually disabled until something changes. A new, prefilled reminder is already a draft you can save.

In a record editor, look for the archive box to **Archive**, the return arrow to **Restore** and the red bin to **Delete**. The available actions depend on how the record is used. Read the confirmation before continuing. **Cancel** keeps the record as it is.

Use the **Search** icon in Households, Invites, Food or Logs to open that list's search field. Closing it clears the search.

Each editor keeps its own draft. **Save** applies your changes and **Cancel** discards them. If a save fails, your draft stays open for retry. Even with view-only access, you can set your own Interface preferences.

### Personal settings

In the top bar, the language code opens your [language choices](Languages.md). **Refresh** reloads event data. The sun or moon switches your theme immediately. You can also sign out or, on wider screens, open guest preview in another tab.

**Settings → Interface** opens directly to your preferences. The **General** tab includes **Appearance** and **Date and time**. Administrators with the relevant permissions also see **HTTP/SSL** and **Experimental**, including the Apple Shortcuts and Database Connection controls. Choose **Save** to apply personal preferences to your account or **Cancel** to discard the draft. Saved preferences follow you to other devices.

With Settings edit access, you can change **Experimental** directly. **HTTP/SSL** opens the same way on installations that manage connections through RSVP. Each card has its own **Save** and **Cancel** buttons.

![Phone Interface settings with a scrollable tab row above theme, language and button appearance](images/phone-interface.png)

- **Appearance** contains the theme, interface language and button hover settings. Under **Theme** and **Language**, choose whether to show the light/dark toggle and the language selector in the header. Choose **Save**. Hiding a shortcut keeps your current theme and language.
- **Date and time** offers **System default** separately for dates and times. The example on each button shows the regional format reported by your browser. Choose **Language default** for dates in the interface language, or select a specific date and clock format to use on every device. After you save, the same choices apply to the editable fields. The calendar popup follows your device settings.
- **Invites appearance** opens directly in its editor. Choose **Phone**, **Tablet**, or **Desktop** to set rows and shown fields. The live **Preview** reflects your choices before you save. Invites uses the saved row layout for your current screen in **Combined**. Use **Group by**, **Sort by** and **View by** to adjust the current list.
- **Photo appearance** sets your starting Photo Review columns for each screen size. Use **View by** in Photo Review to switch between your three presets. [Photo Review](PhotoSharing.md#review-photos)

In [**Overview appearance**](HouseholdsAndInvites.md#invites-overview), check the summaries and Breakdown entries you want to see. Drag a grip, tap it for move actions, or focus it and press Up or Down. **Preview** shows the layout with example counts as you edit. Main uses up to three columns and hides empty sections. Select **Save** to apply the layout or **Cancel** to discard your changes.

![Date and time open under General, with Appearance, HTTP/SSL and Experimental in adjacent tabs](images/ipad-interface-settings.png)

To add [Needs attention](HouseholdsAndInvites.md#needs-attention) to Main → Invites, open **Settings → Interface → General → Experimental**, check **Needs attention** and save. It starts off. Enabling it makes the tab available to organizers with Invites access.

![Experimental settings with Needs attention enabled](images/ipad-experimental.png)

When another administrator changes event data, **Event data has changed** appears after open edits are resolved. Choose **Refresh** to load the latest data. If a household, venue or session changes while you are editing it, a stale save is rejected and your draft stays in the editor.

## Prepare the event

1. Under **Home → Events → Settings**, enter the event name, time zone and website URL. For a single session, set the event date and optional time here. Choose the features you need under **Features**.
2. Add venues, then sessions with their local start and end times. With two or more active sessions, **Event dates** shows their date range automatically. Before publishing, give every active session a start date and time. Each session can use the [default RSVP deadline or its own](HouseholdsAndInvites.md#session-deadlines).
3. Add households and guests or [import selected households](HouseholdsAndInvites.md#import-and-export-households) from a CSV or JSON file. Review the grouping and primary contacts.
4. In **Households → Household details**, check the primary contact, [preferred invitation format](HouseholdsAndInvites.md#choose-an-invitation-format) and invited sessions. Use the household pencil to make changes. You can also use **Manage households** on a session.
5. If you’re collecting food, [choose a menu for each session](FoodAndRecipes.md#session-menus-and-food-deadlines), add dishes and quantities, then check which households have **Food access**.
6. If you offer help finding a place to stay, enable it at each participating venue and [select eligible households](HouseholdsAndInvites.md#accommodation-assistance). Review the guest wording in each language.
7. [Preview a household’s invitation](HouseholdsAndInvites.md#preview-the-guest-experience) to check its dates, replies, food choices and access to Accommodation and Photo Sharing. Keep a protected backup.
8. Under **Settings → Application**, publish once you’ve reviewed and approved the event.

![Event dates of 14–15 May, with Default deadlines expanded to show the RSVP and food cutoffs](images/ipad-event-settings.png)

Adding a household does not automatically invite it to every session. Making a food item available at a venue does not send an invitation.

**Home → Events** opens on **Settings**. Use the tabs above the panel to switch to **Planning** or **Features**. Switching tabs keeps your drafts. With edit access, **Save** and **Cancel** apply only to the current tab. With view access, each tab shows its saved values.

With several active sessions, expand **Default deadlines** to change shared RSVP and food deadlines. In the example above, RSVP closes on 1 May at 18:00 London time. The food deadline on 7 May is a reminder. Select **Close food choices at the deadline** to make it a cutoff. Sessions with their own deadlines keep those settings when you change the event defaults.

Under **Home → Venues**, switch between **Venues** and **Sessions** to work on places and activity schedules. If you have edit access, expanding a venue or session opens its form. Choose **Save** to apply changes or **Cancel** to return to the saved details. Switching tabs or resizing the window keeps open drafts.

## Set groups and event wording

In **Home → Events → Planning**, review the current preset, shared labels and groups. Choose a Wedding, Reunion, Conference, or Custom preset. **Use preset suggestions** adds suggested groups and fills blank labels. Review and save the changes. You can also add, rename, translate, and reorder groups directly.

Shared labels appear in the main navigation, section headings, and the Invites statistics. Group names appear in Households, Invites, and session assignment lists. Move households out of a group before removing it. Planning-template backups carry the saved settings into a fresh installation.

## If you cannot see a section

Ask a Full administrator to review your access. Some actions, such as sending invitations, exporting backups or restoring an event, have separate permissions.

## Feature and guest appearance settings

In **Home → Events → Features**, use the checkboxes to turn features on or off. Select the summary beside **Food** or **Accommodation** to expand or collapse its options. The summary shows your selection even when the options are closed. Turning a feature off keeps its data. Choose **Save** to apply the changes together.

![Features with Collect interest selected for Food and Require an answer checked under Accommodation](images/ipad-event-features.png)

- **Food** offers **Collect interest** or **Choose food**. Edit the explanation and the reply after Yes under **Languages → Guests**.
- **Accommodation** starts off. After enabling it, choose participating venues and use **Home → Accommodation → Manage** to grant access. Select **Require an answer** if households with access should answer for each venue where someone will attend. The checkbox starts off.
- **Photo Sharing** controls the organizer Photos tab and guest access together. Use [Settings → Photos](PhotoSharing.md#guest-access) to choose when guests can upload or view albums.
- **[Tasks](Other.md)** gives organizers a list of assignments, deadlines and priorities. Guests do not see the list.

**Settings → Interface** holds your personal preferences. Under **Settings → Invitations → Landing page → Invitation appearance**, choose **Phone** for screens below 512 px or **Wide** for screens 512 px and wider. Each profile summarizes its photo, colours, titles, names and appearance. Use the pencil to edit the selected profile. Replace/remove a private JPEG, crop and position it, adjust darkening and box opacity, and choose colors separately for Light/Dark. Open the single Preview to inspect the selected mode, including its unsaved changes. Save applies that mode, Cancel discards its draft, and Reset appearance restores the default treatment while keeping the photo. Photo dimensions, stored size and crop are available under Details. Choose whether guests see a light/dark toggle and their default Light, Dark or System appearance. Hiding the toggle enforces that default. System follows the device. Guest choices are separate from administrator choices.

Edit the map URL and practical notes in **Home → Venues**. Use the **Languages** globe for the invitation headline and session descriptions. Under [Languages → Household → Invitation introduction](Languages.md#event-content), edit the greeting that appears once beneath the household name.

In **Main → Invites**, expand a household and choose **Preview**. The invitation uses the sessions assigned to that household and the local time at each venue. For events with multiple sessions, [message templates](Languages.md#placeholders) also use the household’s own dates.

## Temporary status messages

With **Settings** edit access, open **Settings → Interface → Event messages**. The editor opens on the current screen profile. **Phone** covers screens below 512 CSS pixels and **Wide** covers screens 512 CSS pixels and wider. Set the message filter, **Hide messages after 5 seconds**, and **Show timestamps** for **Admin** and **Guest**. Choose **Save** or **Cancel** for the selected profile. Switching profiles keeps the other profile’s draft available. Timestamps follow the device’s current language and time format. Admin timestamps start enabled and Guest timestamps start disabled.

![Event messages on Phone with separate Admin and Guest controls](images/ipad-event-messages.png)

[All user guides](README.md)
