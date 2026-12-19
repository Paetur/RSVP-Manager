# Apple Shortcuts invitation batches — implementation and pilot

Apple Shortcuts is experimental and **disabled by default**. The
[organizer guide](ShortcutOrganizer.md) covers preparing batches, reviewing
history, retrying and tracking household visits. See [installation and recovery](#installation-and-recovery)
for what happens to a batch when you restore a backup.

Use a separate test installation for the six-household pilot. Start with the
[phone action check](ShortcutsWhatsAppProbe.md), set up the
[HTTPS test site](ShortcutsTestSite.md) and follow the
[native runner and upload instructions](ShortcutsNativeRunner.md).
Verify the native actions on the intended iPhone before any live use.

The integration uses the WhatsApp delivery method on household invitations.
In **Main → Invites → Invitation**, select **Photo & Text** and check
**Use WhatsApp** before creating a draft. See [Choose WhatsApp](ShortcutOrganizer.md#choose-whatsapp).
The integration does not send WhatsApp Business API messages or change
administrator account invitations.

**Photo & Text** groups both `messages` and `whatsapp` in the invitation list.
Only a Ready delivery saved with `channel = 'whatsapp'` can qualify for a batch.
Sharing a template with a WhatsApp invitation does not qualify a `messages`
delivery. **Text-Only** (`sms`), **Email** (`email`) and older postal or manual
records also stay outside the batch. Changing a contact preference leaves
the stored method on earlier deliveries intact.

## Experimental application setting

With Settings edit permission, open **Settings → Interface → General → Experimental**.
Select **Enable Apple Shortcuts** and choose **Save**.
This setting applies to the whole installation.

The flag `app_private.shortcut_runtime.enabled` starts false. The authenticated
`admin_load_data()` response exposes it as `settings.apple_shortcuts_enabled`.
The editor calls `admin_save_experimental_settings` with the new and expected
values for both Shortcuts and Database Connection visibility. The server
requires a live session and rejects stale changes.

While disabled, batch creation, renewal, new claims and image retrieval are rejected server-side. Valid scoped manifest requests return status only and an empty `invitations` array. Existing authenticated, idempotent result callbacks remain available for upload recovery; revocation remains available. Disabling never implies Sent or Verified sent. Restore/reset revokes existing capabilities and resets this flag to false. Publication, permission, reviewed-draft and HTTPS requirements still apply after enabling.

## Organizer history projection

The existing live-session `admin_load_data()` response includes `shortcutBatches`,
`shortcutItems` and `shortcutAttempts` only for administrators with Invites read
permission. Attempts expose processing facts and `claim_active`, not capability
hashes, claim IDs, result event IDs or result fingerprints. History reads do not
reset expired claims. Device authorization is returned only by the existing
protected create/renew operations and remains in browser memory.

## Evidence and delivery identity

The existing `invitation_send_queue.id` is the delivery ID. Each batch item refers
to one reviewed queue revision; `attempt_id` is a separate Shortcuts processing
run UUID. Explicit retries create a new batch/run while preserving earlier runs.
A reminder is a new delivery draft, using the household's existing invitation
code and link. Batching never creates a household invitation identity.

Batch preparation freezes the queue's household, channel, recipient, text, image
and invitation-code snapshot. Change the content by creating another draft and
reviewing it. JPEG data remains in the original queue snapshot; the batch does
not duplicate or re-encode it. The server rejects unresolved placeholders. The
existing scoped placeholder contract remains in force; `{code}` is not supported.
`{invitation_link}`, `{event_name}` and `{household_name}` are resolved during the
existing draft workflow, before Ready, and are not rendered again at retrieval.

The following queue milestones are independent of its existing status:

| Field | Meaning |
|---|---|
| `handed_to_shortcuts_at` | First successful processing claim; preparing or clicking a launch link does not set it |
| `shortcuts_processed_at` | A device reported completion of the configured processing actions |
| `shortcuts_error` | Bounded processing outcome/error code, never a provider payload or URL |
| `shortcuts_attempt_id` | Latest claimed processing run |
| `shortcuts_batch_id` | Its batch |
| `verified_sent_at` | Reserved for reliable delivery evidence; this integration never sets it |

`invitation_shortcut_batches`, `invitation_shortcut_items` and
`invitation_shortcut_attempts` retain membership, source revisions, claims,
per-action results and timestamps. They are protected by RLS and administrator
Invites read permission; writes require guarded RPCs. Existing
`invitation_deliveries` remains the source of organizer-confirmed Sent. Device
results, invitation visits and RSVP submissions do not call the Sent operation.

## HTTPS and credentials

The optional `invitation-shortcuts` Edge Function requires:

- Existing server-only Supabase connection credentials.
- `RSVP_SITE_ORIGIN`: the exact HTTPS website origin.
- `RSVP_SITE_URL`: its full installation base, including any subdirectory.
- Optionally `RSVP_SHORTCUTS_API_URL`: the externally reachable HTTPS function
  base. Its default is `SUPABASE_URL/functions/v1/invitation-shortcuts`.

It uses the existing exact-origin and bounded-body helpers. Configure
`verify_jwt = false` for this function because it accepts its own scoped device
credential as well as organizer JWTs. This does not make operations anonymous:
the handler validates the credential class, and guarded database operations
enforce authorization. The function's server key never goes to the device.
Modern server secret keys are sent to PostgREST in `apikey` only; legacy service
JWTs also use `Authorization`. Organizer calls forward the organizer JWT.

Batch creation requires a live administrator session with `sendInvites`, a
published event and 1–10 distinct Ready WhatsApp drafts with matching revisions,
active households/guests, current invitation codes, resolved text and valid
international recipients. The test modes require publication too.

Creation returns a cryptographically random 30-minute batch capability once.
Only its hash is stored. It is bound to the creator's live session, current
permissions, installation, event generation and permitted operations. A
household invitation code never authorizes a batch operation. Every device
request uses `Authorization: Bearer <batch capability>`, without credentials in
query strings or image URLs. Responses are `no-store` and `no-referrer`.

Use HTTPS for the website and callback API. The source tests use synthetic
HTTPS requests without external network access. Verify actual HTTPS routing
on the pilot installation. Supabase terminates
TLS before its isolate and shortens the route to `/invitation-shortcuts/...`.
The deployed adapter restores the configured public route only when the hosted
`DENO_DEPLOYMENT_ID` is present and the gateway reports HTTPS; standalone HTTP
cannot opt into this behavior by supplying a forwarded header.

## Version 1 API

Base: `https://<backend>/functions/v1/invitation-shortcuts`.
Request/manifest definitions are in [ShortcutBatches.schema.json](ShortcutBatches.schema.json).
Additional input properties are rejected. UUID comparisons accept either case.

| Method and path | Authorization | Body / response |
|---|---|---|
| `POST /batches` | Organizer JWT | `{items:[{queue_id,expected_revision}],mode?,retry?}` → HTTP 201 with `schema_version,batch_id,capability,expires_at,mode,count` |
| `GET /batches/{batch_id}` | Batch capability | Manifest with pending invitations and all processing states/counts |
| `POST /batches/{batch_id}/claims` | Batch capability | `{attempt_id,claim_id}` → `claimed,state,attempt_id`, plus action requirements/completions on a new claim |
| `GET /batches/{batch_id}/attempts/{attempt_id}/image` | Batch capability | Original private JPEG, fixed download filename, maximum 1.4 MB |
| `POST /batches/{batch_id}/results` | Batch capability | Processing result below → `accepted,idempotent,state` |
| `POST /batches/{batch_id}/authorization` | Organizer JWT | `{action:"renew"}` returns replacement authorization; `{action:"revoke"}` closes the batch |

The database equivalents are `admin_create_shortcut_batch(jsonb,text,boolean)`,
`admin_manage_shortcut_batch(uuid,text)`, and the service-only
`dispatch_shortcut_batch(uuid,text,text,jsonb)`. Pre-authentication rate limiting
uses the service-only `shortcut_gateway_allow_request(text,text)`.

`mode` is `live` by default, or `dry_run` / `live_test`. `retry:true` explicitly
acknowledges retrying a failed, partial, skipped or uncertain earlier run; it does
not permit repeating a known processed delivery. Already claimed work is never
automatically offered as pending. Renewal rotates the credential and extends
expiry without resetting claims; the owner or a Full administrator with current
sending permission can renew/revoke. Revoke is permanent for that batch.

A manifest item contains:

```json
{
  "attempt_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
  "delivery_id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
  "household_name": "Synthetic household A",
  "phone": "+12025550101",
  "message": "Hello Synthetic household A! https://example.invalid/?=ABCDEFGH",
  "invitation_code": "ABCDEFGH",
  "invitation_link": "https://example.invalid/?=ABCDEFGH",
  "image_url": "https://backend.example.invalid/functions/v1/invitation-shortcuts/batches/cccccccc-cccc-4ccc-8ccc-ccccccccccc1/attempts/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1/image"
}
```

These are fictitious documentation values. Actual URLs use the configured HTTPS
function base and reviewed message. `invitation_link` is extracted unchanged
from the reviewed message; `image_url` requires the same batch credential.
No base64 image is included in the manifest. `required_actions` is authoritative
in a successful claim response, with `completed_actions` carried from an explicit
retry. Manifest `progress` gives `total,pending,claimed,processed,partial,failed,
unknown,skipped`; `statuses` identifies each run and delivery.

A result request is:

```json
{
  "event_id": "dddddddd-dddd-4ddd-8ddd-ddddddddddd1",
  "attempt_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
  "claim_id": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
  "result": "processed",
  "channel": "whatsapp",
  "details": {
    "text_action_completed": true,
    "photo_action_completed": true
  }
}
```

Results are `processed`, `partial`, `failed`, `skipped` or `unknown`. Error stages
are `text`, `photo`, `unknown`; error codes are `action_failed`,
`image_fetch_failed`, `cancelled`, `unknown`. Arbitrary error messages are
rejected. `processed` requires all configured actions, including the JPEG when
present, and rejects error fields. Completed actions cannot be discarded.

The same event ID and normalized result return `idempotent:true` without another
write. A conflicting result or reused event ID is rejected. A callback cannot
provide Sent/verified timestamps, another recipient or household, or its own
authoritative timestamp. An already issued claim can report its result after
organizer Sent confirmation while the batch remains authorized.

HTTP acknowledgments distinguish invalid input (400), missing/expired credentials
(401 or 403), changed/conflicting delivery state (409), rate limits (429), and
temporary service failures (503). Internal SQL/provider details are not returned.
Pre-auth global/source/token limits are separate from guest RSVP capacity; the
global limit is checked before allocating new caller buckets.

## Handling interruptions

Each claim has a five-minute processing lease. Persist a claim ID before asking
for it; `claimed:true` permits that run once. A repeated claim returns
`claimed:false`, even with the same ID. If its first response was lost, do not
send again automatically. An expired claim becomes Unknown, never Pending.
An existing authorized claim can still upload its result after lease expiry.

Follow these steps in the device runner.

1. Receive the batch base/ID and short-lived authorization without putting a
   reusable credential in an HTTPS URL. Apple supports clipboard input to a
   named installed Shortcut.
2. Retrieve pending items and claim each item. Obey `claimed` and action flags.
3. Download the JPEG with the Authorization header and preserve the text/link.
4. In dry run, simulate the configured actions without opening WhatsApp.
5. In live test, perform only the configured iPhone actions for the allowlisted
   organizer-controlled recipients. Actual image/text behavior requires testing.
6. Persist the result/event ID locally before uploading it. Retain unacknowledged
   results and retry their upload without repeating WhatsApp actions. After
   credential expiry, obtain renewed authorization while retaining the outbox.

A launch link or completed Shortcut cannot confirm delivery. Review the
actual outcome before marking an invitation Sent.

The reference module `js/shortcut-device-runner.js` tests those checkpoints with
injected HTTP, atomic storage and app-action adapters. Native Shortcuts does not
execute that module. Its identifier/flag-only journal and immutable callback
outbox survive simulated restarts; the reference tests also cover lost claims,
storage failures, expired authorization, callback-only retry and duplicate runs.
The technical test page uses transactional IndexedDB only for its optional
browser dry run. It refuses browser live actions.

Development checkouts also include an optional pilot preparation tool,
`tools/prepare-shortcuts-pilot.mjs`, for dedicated test installations. It requires an explicit expected project reference, normal
administrator JWT and private stdin/runtime files; it never publishes an event
or creates an Auth session. Its supported guest/contact RPC fixtures are checked
against the same review validator as the browser helper. Keep private artifacts
outside the checkout and every public preview directory.

## Isolated synthetic workflow

`tests/helpers/shortcut-fixture.cjs` creates six clearly labeled synthetic
households and separate reviewed deliveries in a disposable database. It uses
two fictitious numbers, three invitations per number, unique codes/links/run
IDs, distinct text and one reusable [dummy JPEG](../tests/fixtures/shortcut-test.jpg).
The JPEG explicitly says SYNTHETIC CELEBRATION / NOT A REAL EVENT.

`tests/shortcut-batches-workflow.mjs` runs a simulated device through the actual
API handler and database, including image retrieval, interruption after two,
resume and duplicate callback upload. Any network call fails the test.

Synthetic modes are disabled by default. An operator must configure
`app_private.shortcut_runtime` with exactly six test household UUIDs, exactly
two distinct international phone numbers, and `test_enabled=true` in a separate
test installation, with the global experimental setting explicitly enabled. Mode creation and every device operation enforce that
allowlist. Do not seed, copy real households into, or enable these trials against
a populated installation. Configure actual test numbers outside source/Git only
when conducting the subsequent supervised iPhone trial.

## Qualified invitation visits

The existing access audit remains coalesced successful invitation loads. It is
not backfilled into new qualified counts. A published real bootstrap may issue
a five-minute, household/page-generated-session/install/generation-scoped receipt.
The page acknowledges after two animation frames when rendered and visible,
without a dwell-time threshold. Receipt retries are
idempotent; household row locking groups reloads/parallel receipts within
15 minutes. First/latest/count are stored on `households`, in UTC, independently
of RSVP state and delivery attempts. Organizers can see these counts in household details.

The gateway filters recognizable preview bots and prefetch/prerender hints.
Authorized preview routes never issue receipts. A verified active administrator
session on an ordinary invitation link suppresses qualified tracking too.
An administrator opening anonymously cannot be distinguished from another
guest. Visible pages and these filters provide approximate visits, not proof of
human identity or a WhatsApp read receipt. Analytics failures do not become
guest-facing errors.

## Installation and recovery

### Set up or update

- **New installation** — Apply the [baseline or generated installer](../INSTALL.md#new-installation) once to an empty application schema. Shortcuts starts disabled.
- **Existing installation** — Follow the [update instructions](../INSTALL.md#existing-installations). Rehearse the scoped changes on a disposable copy and retain a protected backup. Preserve data, private images, permissions and the current publication setting. Never replay the fresh installer on an existing event.
- **HTTPS deployment** — Use matching releases of the website and backend. Automatic setup deploys `guest-gateway` and `admin-invitations`. Deploy and [configure the optional `invitation-shortcuts` function](#https-and-credentials) separately.

### Recover a backup

Current application backups use **format 3**, schema `20261114034908` and
a **46-table manifest**. The 0.17.0 release used 45 tables. Restore checks the
table list and exact column definitions, even when the format number matches.
The opened JSON and the compressed file must each fit within 20 MiB.
Recover older exports on a matching installation. Download a fresh Full
backup after updating. See [backup compatibility and infrastructure recovery](Backups.md#current-format-and-infrastructure-recovery).

| Backup | Shortcuts history and invitation visits |
|---|---|
| Full, with or without activity logs | Keeps batches, items, attempts and household visit totals. Restore maps administrator references to the destination accounts. |
| Partial planning template | Excludes batches and resets household visit totals. |

Device credentials, active processing leases, visit receipts and test allowlists
stay outside the backup. Back up [Photo Sharing records and files](PhotoSharing.md#recover-existing-photos) separately.

Restore requires an unpublished destination. A completed restore or wipe
disables Shortcuts, revokes batch access and invalidates old visit receipts.
A rehearsal rolls back those changes. Before enabling Shortcuts again,
review the restored history and any saved device results to avoid duplicate
messages.

## Verification boundary

Run these checks with disposable data. They require no live credentials.

```sh
node tests/shortcut-batches-db.cjs
node tests/shortcut-batches-api.mjs
node tests/shortcut-batches-adapter.mjs
node tests/shortcut-batches-workflow.mjs
node tests/household-visits-db.cjs
node tests/household-visits-gateway.cjs
node tests/household-visits-browser.cjs
```

The database/API suites cover publication, 1–10/11 rejection, household-specific
snapshots and JPEGs, six-item dry run, membership/auth/expiry/revocation,
idempotence, interruption/resume, explicit partial retry, unchanged Sent/verified,
and independent visit/RSVP state. Browser checks cover visible-page tracking,
hidden/prerender deferral and preview exclusion. Existing channel/template,
guest privacy, backup/restore and installer checks cover regressions.

Record the target installation and database version separately. The source
checks cannot confirm native Shortcut installation or WhatsApp delivery.
Use the [iPhone pilot](ShortcutsNativeRunner.md) to verify those steps.
