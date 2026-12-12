# RSVP Pages deployment

Copy this directory's contents into your website repository, such as `<owner>.github.io`. The repository contains deployment instructions; application files come from a selected published RSVP-Manager release.

1. Enable GitHub Pages with **Source: GitHub Actions** in repository Settings → Pages.
2. Review `deployment.json`: select the release repository and installation path, normally `marriage`. Use `"path": ""` to publish the application directly at the domain root. Root deployments retain the application index instead of adding a separate landing page.
3. For an unconfigured setup site, leave repository variables empty. When your separate Supabase project is ready, set **Settings → Secrets and variables → Actions → Variables**: `RSVP_SUPABASE_URL` and `RSVP_PUBLISHABLE_KEY`. Use **New repository variable** for each. Copy `supabaseUrl` and `supabaseKey` from the wizard or its downloaded configuration, without JavaScript quotes. Supply both together. These are public browser settings; server/service keys stay in Supabase.
4. Open **Actions → Deploy RSVP → Run workflow**, select `deploy`, and enter a published tag such as `v0.10.0`. A blank tag uses `deployment.json`. The workflow downloads the release automatically, verifies the ZIP and file checksums, injects public connection settings and publishes the Pages artifact.
5. Open `https://<owner>.github.io/marriage/setup.html` to finish installation. Setup may save a connection locally in that browser; deploy the public variables above so other visitors use the same backend.

For this example set Edge secrets `RSVP_SITE_ORIGIN=https://<owner>.github.io` and `RSVP_SITE_URL=https://<owner>.github.io/marriage/`. Configure Supabase Auth's Site URL to the full installation URL, with `https://<owner>.github.io/marriage/admin/?admin-invitation=1` allowed as an administrator invitation redirect. Deploy both Edge Functions from the same selected release using the [browser-based Studio guide](../docs/StudioSetup.md); the CLI is optional. Complete that step before the wizard’s connection test.

The workflow generates `js/config.js` from those variables for sites using the standard two-variable setup. After changing variables, rerun the deployment workflow. On sites using hosted profiles, an ordinary release deployment uses the active connection saved by the workflow. For CLI configuration, see [the install guide](../INSTALL.md#configure-jsconfigjs-with-github-actions).

The workflow supports an explicit version change without manual ZIP downloads. It does not create or migrate a backend, restore data or publish an event. Each fresh backend starts unpublished; event publication is a separate administrator action. For an existing installation, keep website and backend versions compatible. Apply only the scoped backend changes required for the current work. Use the fresh installer only on an empty application database.

Photo Sharing uses the configured Supabase project. Deploy its Edge Function, allow the exact Pages origin, and make the function and signed Storage upload route reachable from visitors' browsers. Supabase Storage and Google Drive can hold photos without a separate photo service. Direct Disk requires a separately configured private endpoint reachable by the Edge Function. [Photo Sharing setup](../docs/PhotoSharing.md)

Only public website files and the setup SQL download are served. Development tests, Git metadata and server-function source are omitted from the Pages artifact. `deployment-state.json` records the installed version/path and whether browser configuration was supplied.

Each run publishes the complete Pages snapshot: currently a small root landing page plus the configured installation directory. Add any other site sections deliberately to the build process before expecting them to persist between deployments.

## Switch or restore a hosted backend

1. Add `RSVP_PAGES_VARIABLE_TOKEN` to the **github-pages** Actions environment secrets. Use a fine-grained GitHub token scoped to this website repository with **Variables** read and write permission. Restrict this environment to the default branch. The separate token lets a repository operator use the workflow even when the management service or Supabase is unavailable. [GitHub variable permissions](https://docs.github.com/en/rest/actions/variables#update-a-repository-variable)
2. Save prepared backends in the management screen if the service is configured. For an Actions-only installation, create the `RSVP_BACKEND_PROFILES` repository variable and enter JSON in this form.

   ```json
   {"version":1,"profiles":[{"id":"second-project","name":"Second project","url":"https://project.example.com","key":"sb_publishable_example"}]}
   ```

   Supply only the public browser key. Use unique IDs, names, and HTTPS project URLs. Keep the complete URL and key together when editing a profile.
3. Test the candidate in the browser and verify that the event data, administrator access, site origin, and function configuration are ready. Then run **Deploy RSVP** with `switch` and the candidate's `profile_id`. Leave the tag blank to keep the currently hosted release. Use `rollback` without a profile ID to restore the previous connection. Both operations require a successful published release build and a Pages deployment.

GitHub Actions saves the previous deployed URL and public key in `RSVP_BACKEND_ACTIVATION`. The workflow owns this record and restores these exact values even if the profile was subsequently edited or deleted. If a run stops after recording an activation, use **Re-run jobs** on that run to check whether the change took effect. If it did, the workflow records it once. If the old configuration is still live, use **Run workflow** to start a new switch or rollback. When the result is ambiguous, the pending record remains available for investigation.

To expose the same controls inside RSVP, set `RSVP_PAGES_MANAGEMENT_URL` to the HTTPS origin of the [deployment management service](pages-manager/README.md), then run `deploy` after configuring that service. The management service uses GitHub sign-in and stores saved profiles in the website repository's Actions variables. The published site carries the management service origin and the active public Supabase connection.

## Full verification before hosting

The deployment builder checks the selected public tag’s exact commit against `rsvp-security-smoke.yml` before downloading the archive or producing a Pages artifact. All three full jobs must have completed successfully. Lightweight checks, skipped jobs, another commit or an unavailable API do not pass. If blocked, run the full workflow in the release repository for that commit and retry after it passes. The private build repository’s status cannot replace verification of the independent public history.

The Pages artifact records the accepted public CI commit and run URL in deployment-state.json and the Actions summary. Routine local VM previews use focused checks and do not call this hosted-release gate. Updating deployment tooling does not itself deploy a site or publish an event.
