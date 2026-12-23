# Paste-ready Studio functions

Each TypeScript file combines a function’s entrypoint, handler and shared helpers for the Studio editor. Use the complete file as `index.ts`. Keep all files from the same build together. See [Studio setup](../../docs/StudioSetup.md).

| Function | Studio file | When to deploy |
|---|---|---|
| `guest-gateway` | [guest-gateway.ts](guest-gateway.ts) | Required for guest invitations |
| `admin-invitations` | [admin-invitations.ts](admin-invitations.ts) | Required for administrator invitations |
| `photo-sharing` | [photo-sharing.ts](photo-sharing.ts) | [Photo Sharing](../../docs/PhotoSharing.md#enable-photo-sharing) |
| `invitation-shortcuts` | [invitation-shortcuts.ts](invitation-shortcuts.ts) | [Experimental Apple Shortcuts](../../docs/ShortcutBatches.md#https-and-credentials) |

Save the required server-side site secrets first and set platform **Verify JWT** to **OFF** for these functions, matching the release configuration. Each handler performs its own access checks.

## Regenerate and verify

Edit the modules under `supabase/functions/`. Run these commands from the project root to regenerate all exports and the [hash manifest](manifest.json), check both forms with Deno and exercise the Studio files with simulated services.

```sh
node tools/build-studio-functions.cjs
node tools/build-studio-functions.cjs --check
deno check --no-config --no-lock supabase/functions/*/index.ts supabase/studio/*.ts
node tests/studio-functions.cjs
```
