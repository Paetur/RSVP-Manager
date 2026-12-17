# Languages

Choose where to work based on whose language or wording you want to change.

| I want to… | Where to go |
|---|---|
| Change the language I use to operate the app | Settings → Interface |
| Translate the invitation headline, venue information and session descriptions | The Languages globe |
| Enable and order languages or choose defaults | Settings → Language → General |
| Edit invitation and session introductions or shared interface wording | Settings → Language → Translations |

Under **Settings → Interface → General → Appearance**, select your language and choose **Save**. This preference follows your account across devices. Use the **Languages** globe for event content and **Settings → Language → Translations** for introductions.

## Event content

In the top bar, press **Tab** from **Home** to reach the **Languages** globe, then press **Enter**. You can also click the globe. The main tabs are **Invitation headline**, **Venues**, **Sessions**, **Guests** and **Food**. An underline marks the selected tab. On phones, swipe along the row to see more tabs. Under **Food**, use the second row to switch between **Food**, **Categories** and **Units**.

With a tab focused, press **Left** or **Right** to switch sections. Focus stays on the selected tab. **Home** returns to Invitation headline and **End** goes to Food. Press **Tab** to continue into the controls for that section.

Venues, Sessions, Food items, Categories and Units appear as expandable record cards, with their pencils consistently in the top-right of each card. Open a card to read its translations; use its pencil to edit all enabled languages. Save/Cancel are below the fields. Saving one record retains drafts still open in other records. Search/tab changes ask before discarding unsaved translations. Failed saves retain input for retry.

![Keyboard focus on Invitation headline above the English, Faroese and German translations and the edit pencil](images/ipad-languages.png)

**Invitation headline** is the large title at the top of the guest page. If you leave it blank in all languages, guests see the event name. **Venues** holds the venue name and practical notes. Use **Sessions** for a description unique to one session.

The magnifying glass at the top right searches record names, source text and saved translations. Close search with × or Escape. Language columns sit side by side on wider screens and stack on phones.

Under **Food → Food**, choose a category tab to see its items. **All categories** shows the full menu. Only categories with items appear as tabs. Each tab shows its total item count. Searching narrows the list and keeps those counts unchanged. Switching categories keeps your search text. Use **Food → Categories** to translate the category names.

Use the globe beside the food item name in its editor, or the Languages page. There is no separate Language text link beside an item. Use the box’s pencil to change text; the appropriate translation permission is required.

English provides the source wording. Missing translations use the configured fallback, with English as the final built-in fallback.

## Guests: food text

**Languages globe → Guests → Food explanation** holds the translated explanation previously edited under Event settings → Features. Existing text is retained. **Guests → Food Interest Reply** configures the message displayed after a household saves Yes in Collect interest and when that invitation is reopened.

Use the card’s pencil and Save/Cancel. Both texts support the event’s enabled languages and need Languages Edit permission. Each text is limited to 6,000 characters per language; changing it does not change food access, answers, commitments or publication.

Use `{rsvp_deadline}` for the attendance deadline and `{food_deadline}` for the date guests should choose food. Dates appear in the guest’s language. You can add or subtract up to 366 calendar days. For example, `{rsvp_deadline:+5}` means five days after the RSVP deadline.

The editor preview uses event defaults. A guest viewing a separate menu sees that menu’s food deadline. If the session requires an RSVP, the reply also uses the session’s RSVP deadline. Use [household Preview](HouseholdsAndInvites.md#preview-the-guest-experience) to check the wording for a particular invitation.

Set **Reply when no deadline is set** without a date placeholder. Missing translations use the configured fallback and then English. If no custom fallback is configured, a translated message says more information will follow. Replies are plain text. Only a saved Yes in Collect interest shows this reply; No, Unanswered and Choose food do not.

## Placeholders

RSVP replaces placeholders with values for the event, household or session. The table lists common examples. Each editor’s **{…}** button shows the full list available in that field.

| Where | Placeholder | Replaced with |
|---|---|---|
| Settings → Templates | `{invitation_link}` | The household’s private invitation URL; required in a nonempty invitation message |
| Settings → Templates | `{event_name}` | Event name |
| Settings → Templates | `{household_name}` | Household name |
| Settings → Templates | `{contact_salutation}` | The selected contact’s salutation for a new draft |
| Settings → Templates | `{rsvp_deadline}` | The event’s default RSVP deadline |
| Languages globe → Guests → Food Interest Reply | `{rsvp_deadline}` | The session’s RSVP deadline for a separate menu requiring attendance answers, otherwise the event default |
| Languages globe → Guests → Food Interest Reply | `{food_deadline}` | The deadline for this menu |
| Settings → Templates or Languages globe → Guests → Food Interest Reply | `{rsvp_deadline:+5}` | Five calendar days after that date |
| Settings → Templates or Languages globe → Guests → Food Interest Reply | `{rsvp_deadline:-2}` | Two calendar days before that date |

RSVP deadline offsets accept -366 through +366 days. Without a deadline, the food reply uses the configured no-deadline reply. Use its **{…}** help to see the tokens available there. Food Explanation accepts ordinary text. When editing shared interface wording, retain exactly the placeholders shown for the selected phrase.

Press **{…}** beside an invitation-template Subject, Message or Short Message, Food Interest Reply or a shared wording phrase containing placeholders. The help shows the field’s supported tokens. **Insert** replaces the selected text or adds the token at the cursor and updates the draft and preview. Close the help with Close or Escape.

## Enabled languages and interface wording

Settings → Language → General controls the enabled languages and their order, along with the default and fallback choices. Use the arrows to reorder languages. Default-language settings and each language have a pencil in their card header. Open the appropriate card, then use Save or Cancel.

![Language settings with General and Translations tabs, default and fallback choices, and enabled languages](images/ipad-language-settings.png)

Under **Settings → Language → Translations**, choose a language and browse categories or search. Use the pencil on a row to change its wording. **Save** keeps the change. Clearing a shared wording override restores the underlying translation or fallback.

- **Invites & RSVP → Invitation introduction** appears under the household name before and after submission.
- **Venues & sessions → Session introduction** appears on each session at the named venue while guests answer. Each venue keeps its own wording. You can search by venue name. Existing venue introductions are already here.

Session introductions stay with event content. CSV export downloads version 2 shared wording for the selected language (`rsvp-locales-v2-<language>.csv`). Each row identifies its format and exact catalog version. After an update, export a fresh file from the installation where you plan to import it. Transfer your changes to matching phrases in that file and keep its placeholders intact. Import requires the complete current catalog. Ask the installation owner to import the reviewed wording.

## Time display

Under **Settings → Interface → General**, choose **Date and time**. Preview the date and clock formats, then choose **Save**. **System default** follows the regional date order, clock and separators your browser reports. The two examples show the detected formats on this device. **Language default** follows your interface language for dates. Explicit date and clock choices apply across devices, including in editors. These preferences change how times appear. They leave the event and venue time zones intact.

[All user guides](README.md)
