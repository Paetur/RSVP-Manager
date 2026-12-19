# Install RSVP Manager

Each installation has its own database, Auth users, website configuration and event. A fresh release contains no event records, private background photo or connection to an existing deployment.

## Requirements

- A static HTTPS website host. Domain-root and subdirectory installations are supported, for example `https://events.example.org/marriage/`.
- A separate Supabase project, or a separately managed local Supabase stack.
- Supabase Dashboard/Studio access for browser-based database, Edge Function and Auth setup. The CLI is optional. Use the same release for the website, database and functions.

## Automatic cloud setup

For a dedicated Supabase Cloud project, the [trusted local setup companion](docs/AutomaticSetup.md) performs the seven installation steps, including first administrator, secrets and Edge Functions. Run it temporarily on your computer; privileged credentials never belong in the static website. The manual Local/Cloud route below remains available.

## Existing installations

### From 0.17.0 to 0.18.0

Use the installer only on an empty application schema. For an existing event, prepare a scoped database update and rehearse it and its rollback on a disposable copy. [What changed in 0.18.0](docs/ReleaseNotes.md#0180)

1. Protect the current website, configuration, database, Auth accounts and [private photos](docs/PhotoSharing.md#recover-existing-photos). Keep a 0.17.0 Full backup and its matching build. Both releases use format 3, but 0.18.0 adds a table for accommodation requests.
2. Apply the database changes for household archives and transfers, invitation formats and code history, venue access and accommodation requests, shared guest review and Photo Sharing. Include the matching permissions, translation registry and backup routines. Preserve session assignments, existing replies, food commitments, photo access and publication status.
3. Deploy the 0.18.0 `guest-gateway` and, if you use Photo Sharing, `photo-sharing` Edge Functions. Publish the matching website files with the existing connection settings. [Studio setup](docs/StudioSetup.md)
4. Check the invitation format and saved replies in Preview. If you offer Accommodation, check a household with access and one without. Verify album access if you share photos. Save a new [46-table Full backup](docs/Backups.md#current-format-and-infrastructure-recovery) and export a fresh [translation CSV](docs/Languages.md#enabled-languages-and-interface-wording).

### From 0.16.0 to 0.17.0

**Use the fresh installer only on an empty application schema.** For an existing event, prepare a scoped update against the installed database and rehearse the update and rollback on a disposable copy.

1. Protect the current website, configuration, database, Auth accounts and [private photos](docs/PhotoSharing.md#recover-existing-photos). Download a Full backup and keep the matching 0.16.0 build. Both versions use backup format 3, but 0.17.0 adds `session_food_answers` and changes columns. Restore a 44-table backup on a matching 0.16.0 installation.
2. Review and apply the database changes for session deadlines, invitation extensions, draft selection, session food access and assignments, gallery preferences, album ordering, translations and backup routines. Include the matching permissions and policies. Keep existing sessions on the event defaults and preserve replies, food commitments, guest exceptions, photo access and publication status.
3. Deploy the 0.17.0 `guest-gateway` and, if using Photo Sharing, `photo-sharing` Edge Functions. Publish the matching website files while preserving the site’s connection settings. [Studio instructions](docs/StudioSetup.md)
4. Check a household in Preview, including its session dates, saved answers and available menus. If photos are enabled, verify album order and guest access. Download a new [45-table Full backup](docs/Backups.md#current-format-and-infrastructure-recovery) and export a fresh [translation CSV](docs/Languages.md#enabled-languages-and-interface-wording).

### Earlier versions

When updating from 0.15.0 to **0.16.0** with [albums and comments](docs/PhotoSharing.md#albums-captions-and-comments), protect the database, configuration and [private photo records and files](docs/PhotoSharing.md#recover-existing-photos). The installer is for empty application schemas only. Prepare and test a scoped update for the invitation queue and restore routines, photo albums, captions, comments and translation registry. Deploy matching functions and website files. Review existing organizer comments before enabling the guest gallery because they can appear as captions.

The new queue columns change the exact backup manifest even though the format remains 3. Keep the previous build with its backup for recovery. After updating, download a fresh [Full backup](docs/Backups.md#current-format-and-infrastructure-recovery) and export fresh [translation files](docs/Languages.md#enabled-languages-and-interface-wording) before editing shared wording. [Release notes](docs/ReleaseNotes.md#0160)

When updating from 0.14.0 to **0.15.0**, back up the database and private photo storage. Prepare a reviewed update for the upload preferences in `app_private.rsvp_photo_settings`, the image dimensions in `app_private.rsvp_photos`, the photo access and recovery routines, and the translation registry. Preserve existing photos and review states. The fresh installer is for empty application schemas only.

Deploy the 0.15.0 `photo-sharing` Edge Function with the matching backend and website. Include the complete `js/vendor/photo-preparation/` directory, including the WebAssembly files and licenses. Check that a guest can upload and receive a receipt, then confirm the photo in organizer review. The application backup format remains 3. [Upload settings](docs/PhotoSharing.md#set-upload-limits-and-test-bandwidth) · [Release notes](docs/ReleaseNotes.md#0150)

Version 0.14.0 integrates Photo Sharing with Supabase and stores **Response display** in event settings. Before updating from 0.13.0, back up the project and prepare a reviewed update for the Photo Sharing tables and access routines, private Storage bucket, invitation and response-display routines, and translation mappings. Deploy the release-matching `photo-sharing` Edge Function if you enable Photo Sharing. Preserve the files and review records of any standalone photo service before retiring it. Set up a private disk endpoint only if the installation uses Direct Disk. [Photo Sharing setup](docs/PhotoSharing.md#enable-photo-sharing) · [Direct Disk setup](docs/PhotoSharing.md#direct-disk-setup) · [Release notes](docs/ReleaseNotes.md#0140)

Version 0.13.0 recommends a Restore action based on the file and destination and fixes **Website URL** saves for Settings editors. When updating from 0.12.0, apply a reviewed backend update for restore eligibility and the translation registry before installing the matching website. The format 3 backup manifest continues to cover the same 44 tables. [Release notes](docs/ReleaseNotes.md#0130)

Version 0.12.0 adds a site-wide setting for the Database Connection tab. When updating from 0.11.0, apply a reviewed backend update for experimental settings, the administrator settings projection and the translation registry with the matching website files. The format 3 backup manifest matches 0.11.0. [Release notes](docs/ReleaseNotes.md#0120)

Version 0.10.0 lets authorized organizers edit submitted household RSVPs. It also moves status message settings to **Settings → Interface → Event messages**. When updating from 0.9.1, verify and apply reviewed updates for RSVP administration, guest submission, food interest, correction logs and the translation key registry with the matching website files. The backup manifest matches 0.9.1.

Version 0.9.1 adds a filtered Logs query and current translation mappings. Before updating an existing installation, verify those routines and mappings against this release. The 0.9.1 backup manifest matches 0.9.0.

Version 0.9.0 adds guest name display and saved invitation salutations. An installation with the original beta.8 schema needs a reviewed database update for the guest salutation field, related routines and translation mappings. Verify the guest gateway’s compatibility before serving the new website. Backups still use format 3 and 44 tables. The new guest column changes the exact backup manifest, so recover earlier backups on a matching schema and download a fresh Full backup after updating.

Verify the installed schema and prepare a reviewed change for that installation. Protect its database, administrator access, private photos and configuration, including the existing publication setting. Rehearse the update and rollback on disposable data, then verify data and access afterward. Keep the website and backend compatible.

## New installation

1. Download and extract a versioned release ZIP. Keep its `version.json`, `release-manifest.json` and `SHA256SUMS` with your installation records. Verify the published ZIP checksum before using it.
2. Serve the extracted website files, including `setup.html` and `supabase/install.sql`, under the chosen installation directory. Keep local secrets, configuration exports, database backups and `.git` out of the website directory.
3. Open `setup.html`. **Step 1:** choose New database → Local or Cloud, or Existing database for an installed event.
4. **Step 2, before Test connection:** for an empty cloud project, create the project with the security options below and run the complete installer once in SQL Editor. Then save `RSVP_SITE_ORIGIN` / `RSVP_SITE_URL`, deploy both release-matching Edge Functions with platform **Verify JWT OFF**, and configure Auth Site URL / allowed administrator redirects. Follow [the complete Studio guide](docs/StudioSetup.html) now. Local installations follow [the local guide](docs/LocalSetup.html). Existing installations verify their server setup without reinstalling SQL. Only then enter the public project URL/key and test the connection. The wizard checks the database and guest-gateway; it does not configure the server for you.
5. **Step 3** offers the trusted setup companion and Manual setup. For Manual setup, create and confirm the first Auth user, generate the first-administrator SQL, and run it in your own SQL Editor. Verify the administrator login. Existing installations use their existing administrator.
6. **Step 4:** publish the browser configuration for all visitors. For the selected-release GitHub Pages workflow, set both [Actions variables](#configure-jsconfigjs-with-github-actions) and redeploy the same release. For direct static hosting, upload the downloaded file as `js/config.js`. Browser-only setup is temporary for that browser; it does not configure the deployed website for others.
7. **Step 5: HTTP/SSL.** Installations with an HTTP/SSL companion can generate a certificate for a public domain under **Cloud** or a local network hostname under **Local**. Devices using a Local certificate must trust its local CA. Choose **None** to keep the current listener settings. Static hosted installations manage HTTPS with their website host.
8. Sign in, configure the event and test an invitation preview. A new event stays unpublished until you deliberately publish it.

The site origin has no path or trailing slash, such as `https://events.example.org`. The full installation URL includes the path and trailing slash, such as `https://events.example.org/marriage/`. Set Auth Site URL to that full URL and allow its `admin/?admin-invitation=1` redirect. Keep server credentials in Supabase; browser configuration contains only the public URL/key. Configure SMTP for real administrator invitations.

On installations with the companion, use **Settings → Interface → HTTP/SSL** after setup to manage certificates and listeners. The redirect option is available when both HTTP and HTTPS are enabled. For a local VM, use an explicitly configured local origin and backend and keep its service configuration separate. Public release defaults deliberately contain no deployment address or backend key.

For invitation photo collection and approved albums, enable [Photo Sharing through your existing Supabase project](docs/PhotoSharing.md).

## Local or Cloud

Under **Set up a new database**, choose **Local** or **Cloud** before continuing. Local uses your computer/VM’s Supabase stack and Studio, with its API URL/public key from `supabase status`; follow the [local setup guide](docs/LocalSetup.html). Cloud uses the [cloud Studio guide](docs/StudioSetup.html).

When creating the cloud project, use these **Security options**:

| Option | Set to | Why |
|---|---|---|
| Enable Data API | ON | Website and Edge Function database calls require it. |
| Automatically expose new tables | OFF | The installer supplies explicit table/function grants. |
| Enable automatic RLS | ON | Protects future tables; the installer also enables RLS and creates the application policies. |

Keep `public` in the Data API exposed schemas; do not expose `app_private`. For an existing project, check Data API availability and schema exposure under **Integrations → Data API**. These settings do not publish the event. Do not add broad grants or disable RLS to fix a connection error.

## Studio-first setup

The [browser guide](docs/StudioSetup.html) verifies and copies the two required functions, `guest-gateway` and `admin-invitations`. The [Studio guide](docs/StudioSetup.md#optional-functions) also covers the separate downloads for Photo Sharing and Apple Shortcuts. All four generated `supabase/studio/*.ts` files use the same TypeScript modules as CLI deployments.

The installer is a single current application baseline with RLS enabled. It runs atomically and refuses an existing application schema. No previous application version, migration chain or compatibility installation is required.

## Configure js/config.js with GitHub Actions

For a selected-release Pages deployment, **do not upload or commit the wizard's downloaded `config.js` to the website repository**. Each deployment builds a new artifact and generates `js/config.js` from repository Actions variables.

1. In the **website repository**, open **Settings → Secrets and variables → Actions → Variables**.
2. Click **New repository variable** for each setting below. Copy the values from the setup wizard or its downloaded configuration. Enter just the value, without JavaScript quotes.

| Repository variable | Downloaded config field | Value |
|---|---|---|
| `RSVP_SUPABASE_URL` | `supabaseUrl` | Your public Supabase project URL |
| `RSVP_PUBLISHABLE_KEY` | `supabaseKey` | Your publishable browser key |

3. Open **Actions → Deploy RSVP → Run workflow** (or the deployment workflow's chosen name), select the release tag, and run it again.
4. Open the deployed website in a private browser window to check that it uses the configured backend. Browser-only wizard settings do not configure other visitors.

These two values are public browser settings. Never enter a database password or server/service/secret key here. The deployment builder rejects privileged keys. Supply both values together; leave both empty only for an unconfigured setup site.

CLI alternative, after `gh auth login`:

```bash
gh variable set RSVP_SUPABASE_URL --repo OWNER/WEBSITE --body 'https://YOUR-PROJECT.supabase.co'
gh variable set RSVP_PUBLISHABLE_KEY --repo OWNER/WEBSITE --body 'sb_publishable_YOUR_PUBLIC_KEY'
gh workflow run deploy.yml --repo OWNER/WEBSITE --field release_tag=v0.10.0
```

Use the workflow filename and release input name from your copy of the [deployment template](deployment/README.md). For direct static hosting without this Actions workflow, upload the wizard's downloaded file as `js/config.js` in the installation directory instead.

The template supports saved backend profiles, switching and rollback through **Deploy RSVP**. After the first managed switch, ordinary deployments use the recorded active profile. If you also install the optional GitHub sign-in service, **Manage Backend Profiles** can start those operations from RSVP, including when the current database is offline. See the [hosted deployment instructions](deployment/README.md) for both paths.

## Current database and backup contract

`supabase/migrations/20261114034908_baseline.sql` is the baseline, and `supabase/install.sql` is its generated SQL Editor equivalent. Use either installation route once. Do not apply both to the same database. Regenerate/check the SQL Editor file with `node tools/build-install-sql.cjs` / `--check`.

Test a fresh install against an empty, independent backend. Restore requires the current backup format and exact schema. The application backup envelope uses format 3 and schema `20261114034908`. Compressed `.json.gz` files contain the same envelope. A clean restore requires an empty, unpublished destination. An existing unpublished installation can also replace event data from a matching Full backup or restart planning from a Partial backup after downloading a fresh Full safety backup. See [Backups](docs/Backups.md).

## Forks and testing

Fork the public repository for your own code changes, or install a selected release ZIP for a reproducible version. Configure an independent backend for each test/new installation. Source changes do not transfer any event data automatically.

The repository's verification workflow uses synthetic fixtures and disposable databases. Actual deployment smoke checks are explicit: set `RSVP_SMOKE_SITE_URL`, `RSVP_SMOKE_API_URL` and `RSVP_SMOKE_PUBLISHABLE_KEY` for an unpublished test installation, then run `node tests/rsvp-smoke.cjs`. That check makes test gateway requests and should not be aimed at an event serving real guests.

## Verify your installation

The published guest journey runs with synthetic data on a disposable database. Check supported physical devices and sharing apps, keyboard and screen-reader navigation, and actual administrator email delivery on your test installation. Publication and an installation’s data are always controlled by its owner.

## Publish to a local webroot

Use the public-file publisher with the extracted release, a private path to the wizard’s public browser configuration, and the destination webroot:

```bash
python3 deployment/publish-web.py /path/to/release /private/path/config.js /path/to/webroot
```

It includes the SQL installer, hash manifest, guides, Studio code downloads and browser photo decoders. Serve the decoder files with the website so guests and organizers can prepare photos before upload. [Static hosting requirements](js/vendor/photo-preparation/README.md) Existing `js/config.production.js` is preserved; `js/config.js` comes from the explicit configuration file. Private development files, raw server modules and environment files are excluded. Publishing files does not run SQL or publish an event.
