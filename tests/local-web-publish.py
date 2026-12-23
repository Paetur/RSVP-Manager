"""Regression: local publishing must include setup downloads without private files/config loss."""
import json
import pathlib
import subprocess
import tempfile

root = pathlib.Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='rsvp-publisher-') as tmp:
    base = pathlib.Path(tmp)
    source, target = base / 'source', base / 'website'
    def put(parent, name, text):
        path = parent / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    public = {
        'index.html': 'website', 'setup.html': 'setup', 'setup-automatic.html': 'automatic setup', 'admin/index.html': 'admin',
        'admin/backend-deployment.html': 'local backend deployment recovery',
        'INSTALL.md': 'current root installation guide',
        'supabase/install.sql': 'BEGIN; COMMIT;', 'supabase/install-manifest.json': '{}',
        'supabase/studio/manifest.json': '{}', 'supabase/studio/guest-gateway.ts': 'guest source',
        'supabase/studio/admin-invitations.ts': 'admin source',
        'supabase/studio/photo-sharing.ts': 'photo source',
        'docs/StudioSetup.html': 'cloud guide', 'docs/StudioSetup.js': 'guide copy controls',
        'docs/LocalSetup.html': 'local guide', 'docs/StudioSetup.md': 'plain guide',
        'js/core.js': 'core', 'js/backend-deployment.js': 'recovery UI', 'css/app.css': 'styles', 'locales/en/interface.json': '{}',
    }
    for screenshot in (
        'ipad-accommodation-manage.png',
        'ipad-active-session.png',
        'ipad-admin-access.png',
        'ipad-automatic-setup.png',
        'ipad-backups.png',
        'ipad-coverage.png',
        'ipad-database-connection.png',
        'ipad-edit-rsvp.png',
        'ipad-event-features.png',
        'ipad-event-messages.png',
        'ipad-event-settings.png',
        'ipad-experimental.png',
        'ipad-food-access.png',
        'ipad-food-add.png',
        'ipad-food-category.png',
        'ipad-food-compact.png',
        'ipad-food-group-editor.png',
        'ipad-food-groups.png',
        'ipad-food-preparation.png',
        'ipad-guest-invitation.png',
        'ipad-guest-note.png',
        'ipad-household-details.png',
        'ipad-household-groups.png',
        'ipad-household-transfer.png',
        'ipad-interface-settings.png',
        'ipad-invitation-codes.png',
        'ipad-invitation-templates.png',
        'ipad-invites-appearance.png',
        'ipad-invites-batch.png',
        'ipad-invites-combined.png',
        'ipad-invites.png',
        'ipad-language-settings.png',
        'ipad-languages.png',
        'ipad-logs-filters.png',
        'ipad-manual-setup.png',
        'ipad-needs-attention.png',
        'ipad-other.png',
        'ipad-overview-appearance.png',
        'ipad-overview.png',
        'ipad-photo-activity.png',
        'ipad-photo-appearance.png',
        'ipad-photo-direct-disk.png',
        'ipad-photo-google-drive.png',
        'ipad-photo-guest-access.png',
        'ipad-photo-guest-gallery.png',
        'ipad-photo-review.png',
        'ipad-photo-storage.png',
        'ipad-photo-supabase.png',
        'ipad-photo-uploads.png',
        'ipad-placeholders.png',
        'ipad-recipe.png',
        'ipad-restore-rehearsal.png',
        'ipad-rsvp-edit-guest.png',
        'ipad-rsvp-review.png',
        'ipad-session-food-access.png',
        'ipad-session-summary.png',
        'ipad-sessions.png',
        'ipad-task-archive.png',
        'ipad-templates.png',
        'ipad-venues-sessions.png',
        'phone-guest-accommodation.png',
        'phone-guest-photo-uploads.png',
        'phone-guest-responses-photos.png',
        'phone-guest-uploads-closed.png',
        'phone-interface.png',
        'phone-invite-details.png',
        'phone-invite-status.png',
        'phone-invites-layout.png',
        'phone-other-category.png',
        'phone-photo-review.png',
        'phone-placeholders.png',
        'phone-publication.png',
        'phone-session-progress.png',
        'phone-storage-drive-setup.png',
    ):
        public[f'docs/images/{screenshot}'] = 'approved synthetic guide image'
    photo_assets = pathlib.Path('js/vendor/photo-preparation')
    manifest = json.loads((root / photo_assets / 'manifest.json').read_text())
    for package, metadata in manifest.items():
        for filename in metadata['sha256']:
            public[photo_assets / package / filename] = 'browser photo dependency'
    public[photo_assets / 'README.md'] = 'photo dependency notices'
    public[photo_assets / 'manifest.json'] = json.dumps(manifest)
    put(source, photo_assets / 'other/private.wasm', 'unlisted file')
    for name, text in public.items():
        put(source, name, text)
    pilot_scripts = ['js/shortcut-device-runner.js', 'js/shortcuts-test-installer.js', 'js/shortcuts-test-page.js']
    for name in pilot_scripts:
        put(source, name, 'synthetic pilot script')
    for name in ['js/config.js', 'js/config.production.js']:
        put(source, name, 'unconfigured default')
    put(source, 'VERSION', '0.9.0-alpha.2\n')
    put(source, 'internal/private.md', 'must not be served')
    put(source, 'docs/images/raw-photo.png', 'must not be served')
    put(source, 'supabase/upgrades/legacy.sql', 'retired downloadable SQL')
    put(source, 'supabase/functions/.env.local', 'must not be served')
    put(source, 'supabase/functions/guest-gateway/index.ts', 'modular server source')
    config = base / 'runtime-config.js'
    config.write_text('synthetic public browser configuration')
    put(target, 'INSTALL.md', 'stale installation guide')
    put(target, 'js/config.production.js', 'preserve runtime production defaults')
    retired_files = [
        'docs/UpgradeAlpha7.md', 'docs/UpgradeAlpha8.md', 'docs/UpgradeAlpha9.md',
        'supabase/upgrades/alpha6-to-alpha7.sql', 'supabase/upgrades/alpha7-to-alpha8.sql',
        'supabase/upgrades/alpha8-to-alpha9.sql',
    ]
    for name in retired_files:
        put(target, name, 'obsolete download')
    put(source, 'docs/UpgradeAlpha9.md', 'obsolete guide from an older source tree')
    put(target, 'supabase/upgrades/site-maintenance.sql', 'preserve unrelated download')
    command = ['python3', str(root / 'deployment/publish-web.py'), str(source), str(config), str(target)]
    subprocess.run(command, check=True, capture_output=True)
    for name, text in public.items():
        assert (target / name).read_text() == text, name
    assert (target / 'js/config.js').read_text() == config.read_text()
    assert (target / 'js/config.production.js').read_text() == 'preserve runtime production defaults'
    assert json.loads((target / 'version.json').read_text())['version'] == '0.9.0-alpha.2'
    assert not (target / 'internal').exists()
    assert not (target / 'docs/images/raw-photo.png').exists()
    assert not (target / photo_assets / 'other/private.wasm').exists()
    assert not (target / 'supabase/functions').exists()
    assert not (target / 'supabase/upgrades/legacy.sql').exists()
    for name in retired_files:
        assert not (target / name).exists(), name
    assert (target / 'supabase/upgrades/site-maintenance.sql').read_text() == 'preserve unrelated download'
    for name in pilot_scripts:
        assert not (target / name).exists(), name
        assert (source / name).is_file(), name
    subprocess.run(command, check=True, capture_output=True)
    assert (target / 'js/config.production.js').read_text() == 'preserve runtime production defaults'
    put(base, 'shared-upgrades/alpha6-to-alpha7.sql', 'outside the installed website')
    linked_site = base / 'linked-website'
    (linked_site / 'supabase').mkdir(parents=True)
    (linked_site / 'supabase/upgrades').symlink_to(base / 'shared-upgrades', target_is_directory=True)
    subprocess.run([*command[:-1], str(linked_site)], check=True, capture_output=True)
    assert (base / 'shared-upgrades/alpha6-to-alpha7.sql').read_text() == 'outside the installed website'
    outside = base / 'private.html'
    outside.write_text('private')
    (source / 'docs/escape.html').symlink_to(outside)
    assert subprocess.run(command, capture_output=True).returncode != 0
    assert not (target / 'docs/escape.html').exists()
print('PASS local web publisher: setup downloads, repeat publishing, config preservation, retired downloads, and pilot-file/private-file/symlink exclusions.')
