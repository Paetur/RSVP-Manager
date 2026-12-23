# Languages

Choose where to work based on whose language or wording you want to change.

| I want to… | Where to go |
|---|---|
| Change my interface language | Language code beside Refresh |
| Change the greeting beneath the household name | Languages → Household → Invitation introduction |
| Translate the invitation headline, venue information and session descriptions | The Languages globe |
| Enable and order languages or choose defaults | Settings → Language → General |
| Edit shared interface wording | Settings → Language → Translations |

Choose the language code beside **Refresh** in the top bar, then select a language. The app saves your choice to your account and reloads. If you have unsaved changes, you can save them first, discard them or stay on the page. Under **Settings → Interface → General → Appearance → Language**, you can always change your language. Clear **Show language selector in the header** and choose **Save** to hide the shortcut for your account. Check it again and save to bring it back. Use the **Languages** globe for event content and **Settings → Language → Translations** for shared interface wording.

## Event content

In the top bar, press **Tab** from **Home** to reach the **Languages** globe, then press **Enter**. You can also click the globe. The main tabs are **Invitation headline**, **Household**, **Venues**, **Sessions**, **Guests**, **Food** and **Overview**. An underline marks the selected tab. On phones, swipe along the row to see more tabs. Under **Food**, use the second row to switch between **Food**, **Categories** and **Units**.

With a tab focused, press **Left** or **Right** to switch sections. Focus stays on the selected tab. **Home** returns to Invitation headline and **End** goes to Overview. Press **Tab** to continue into the controls for that section.

### Translation coverage

Open **Languages → Overview** to compare saved wording across enabled languages. Each count shows translated entries out of the total in that section. Choose a count to see the individual records and their fallback language. **Open** takes you to the corresponding editor when you have access.

- **Show missing only** narrows the list to unfinished translations. Optional fields count only if someone has added text in at least one language.
- **Accept fallback** tells the reviewer that the displayed fallback is intentional. The choice is saved for your account and database in this browser. It does not change guest wording. A changed fallback or a new translation clears the choice. Turn off **Show missing only** to review or undo it.
- Invitation formats are counted using the language tags on their templates. Recipe coverage requires Food access. Private admin notes are excluded.

![Overview showing saved and missing translations for each section, with separate columns for English, Faroese and German](images/ipad-coverage.png)

### Edit translations

Venues, Sessions, Food items, Categories and Units appear as expandable cards. Open a card to read its translations. Use the pencil at the top right to edit all enabled languages, then choose **Save** or **Cancel** below the fields. Saving one record keeps other drafts open. If a save fails, you can retry with your text intact.

**Invitation headline** is the large title at the top of the guest page. If you leave it blank in all languages, guests see the event name.

Under **Household → Invitation introduction**, use the pencil to edit “We look forward to celebrating our day with you.” in each enabled language. Select **Save**. All households see the same greeting in their chosen language. It appears once beneath the household name and stays visible after they reply. Clear a translation to restore its default wording.

![The Household tab shows the Invitation introduction in English, Faroese and German. One pencil edits all three translations.](images/ipad-languages.png)

**Venues** holds the venue name and practical notes. Use **Sessions** for a description unique to one session.

The magnifying glass at the top right searches record names, source text and saved translations. Close search with × or Escape. Language columns sit side by side on wider screens and stack on phones.

Under **Food → Food**, choose a category tab to see its items. **All categories** shows the full menu. Only categories with items appear as tabs. Each tab shows its total item count. Searching narrows the list and keeps those counts unchanged. Switching categories keeps your search text. Use **Food → Categories** to translate the category names.

In **Home → Food**, use the language tabs in **Add item** or **Edit food item** to edit the dish name and notes. Category editors use the same tabs. You can also edit category names, dish names and guest notes here in **Languages → Food** with translation access.

The guest note here is shared with the speech bubble under **Home → Food**. Use either editor to update it. The padlock opens separate private admin notes. Those translations stay in **Food** and are never shown to guests.

For recipe instructions, open the dish under **Home → Food** and use the [language tabs in Recipe](FoodAndRecipes.md#recipes-and-translations). Food editors can save a recipe in any enabled language. If only one version exists, every guest sees it.

English provides the source wording. Missing translations use the configured fallback, with English as the final built-in fallback.

## Guests: food text

**Languages globe → Guests → Food explanation** holds the translated explanation previously edited under Event settings → Features. Existing text is retained. **Guests → Food Interest Reply** configures the message displayed after a household saves Yes in Collect interest and when that invitation is reopened.

Use the card’s pencil and Save/Cancel. Both texts support the event’s enabled languages and need Languages Edit permission. Each text is limited to 6,000 characters per language; changing it does not change food access, answers, commitments or publication.

Use `{rsvp_deadline}` for the attendance deadline and `{food_deadline}` for the date guests should choose food. Dates appear in the guest’s language. You can add or subtract up to 366 calendar days. For example, `{rsvp_deadline:+5}` means five days after the RSVP deadline.

The editor preview uses event defaults. A guest viewing a separate menu sees that menu’s food deadline. If the session requires an RSVP, the reply also uses the session’s RSVP deadline. Use [household Preview](HouseholdsAndInvites.md#preview-the-guest-experience) to check the wording for a particular invitation.

Set **Reply when no deadline is set** without a date placeholder. Missing translations use the configured fallback and then English. If no custom fallback is configured, a translated message says more information will follow. Replies are plain text. Only a saved Yes in Collect interest shows this reply; No, Unanswered and Choose food do not.

## Placeholders

RSVP fills placeholders with values from your event. For example, `{household_name}` becomes the name of the household receiving an invitation.

1. Open **Settings → Placeholders**. Choose a category, then search by description or token. **All** searches across categories. The count shows how many entries match out of the full list.
2. On a wide screen, read the description and token side by side. On a phone, tap a description to show its token. Opening another row closes the first.
3. Choose the copy icon, even on a collapsed row. A checkmark confirms the copy. If the browser blocks clipboard access, copy the selected text manually.
4. Open the information button for date offsets and field restrictions. In an editor, **{…}** lists the tokens that field accepts.

![Household placeholders with descriptions, tokens and copy icons](images/ipad-placeholders.png)

![Invitation link expanded on a phone with the other copy icons still available](images/phone-placeholders.png)

These examples show where common placeholders apply.

| Where | Placeholder | Replaced with |
|---|---|---|
| Settings → Templates | `{invitation_link}` | The household’s private invitation URL; required in a nonempty invitation message |
| Settings → Templates | `{event_name}` | Event name |
| Settings → Templates | `{event_date}` | For events with multiple active sessions, the household’s local date or date range, including overnight finishes. Otherwise the date in **Events → Settings** |
| Settings → Templates | `{event_time}` | For events with multiple active sessions, the local start times, with dates when starts span different days. Otherwise the time in **Events → Settings** |
| Settings → Templates | `{household_name}` | Household name |
| Settings → Templates | `{contact_salutation}` | The selected contact’s salutation for a new draft |
| Settings → Templates | `{rsvp_deadline}` | The event’s default RSVP deadline |
| Languages globe → Guests → Food Interest Reply | `{rsvp_deadline}` | The session’s RSVP deadline for a separate menu requiring attendance answers, otherwise the event default |
| Languages globe → Guests → Food Interest Reply | `{food_deadline}` | The deadline for this menu |
| Settings → Templates or Languages globe → Guests → Food Interest Reply | `{rsvp_deadline:+5}` | Five calendar days after that date |
| Settings → Templates or Languages globe → Guests → Food Interest Reply | `{rsvp_deadline:-2}` | Two calendar days before that date |

For events with multiple active sessions, choosing a venue or session narrows the dates and times to that selection. Preview a household to check how its assigned sessions appear. A calendar offset such as `{event_date:-1}` shifts both ends of a range.

RSVP deadline offsets accept -366 through +366 days. Without a deadline, the food reply uses the configured no-deadline reply. Use its **{…}** help to see the tokens available there. Food Explanation accepts ordinary text. When editing shared interface wording, retain exactly the placeholders shown for the selected phrase.

Press **{…}** beside an invitation-template Subject, Message or Short Message, Food Interest Reply or a shared wording phrase containing placeholders. The help shows the field’s supported tokens. **Insert** replaces the selected text or adds the token at the cursor and updates the draft and preview. Close the help with Close or Escape.

## Enabled languages and interface wording

Settings → Language → General controls the enabled languages and their order, along with the default and fallback choices. Use the arrows to reorder languages. Default-language settings and each language have a pencil in their card header. Open the appropriate card, then use Save or Cancel.

![Language settings with General and Translations tabs, default and fallback choices, and enabled languages](images/ipad-language-settings.png)

Under **Settings → Language → Translations**, choose a language and browse categories or search. **Invites & RSVP** includes the shared question “Can you attend?” above each session’s attendance choices. Use the pencil on a row to change its wording. **Save** keeps the change. Clearing a shared wording override restores the underlying translation or fallback.

The version 2 CSV export (`rsvp-locales-v2-<language>.csv`) includes shared wording and the household greeting for the selected language. Each row identifies its format and exact catalog version. After an update, export a fresh file from the installation where you plan to import it. Transfer your changes to matching phrases in that file and keep its placeholders intact. Import requires the complete current catalog. Ask the installation owner to import the reviewed wording.

## Time display

Under **Settings → Interface → General**, choose **Date and time**. Preview the date and clock formats, then choose **Save**. **System default** follows the regional date order, clock and separators your browser reports. The two examples show the detected formats on this device. **Language default** follows your interface language for dates. Explicit date and clock choices apply across devices, including in editors. These preferences change how times appear. They leave the event and venue time zones intact.

[All user guides](README.md)
