"""Publish public website files, setup downloads and guides; preserve installation config."""
import json
import pathlib
import shutil
import sys

# The separate Shortcuts test website copies these from source.
SHORTCUTS_PILOT_SCRIPTS = {
    'js/shortcut-device-runner.js',
    'js/shortcuts-test-installer.js',
    'js/shortcuts-test-page.js',
}
# Older VM publishes left these retired upgrade downloads in the installed site.
RETIRED_WEBSITE_FILES = {
    pathlib.Path('docs/UpgradeAlpha7.md'),
    pathlib.Path('docs/UpgradeAlpha8.md'),
    pathlib.Path('docs/UpgradeAlpha9.md'),
    pathlib.Path('supabase/upgrades/alpha6-to-alpha7.sql'),
    pathlib.Path('supabase/upgrades/alpha7-to-alpha8.sql'),
    pathlib.Path('supabase/upgrades/alpha8-to-alpha9.sql'),
}

source, config, target = map(pathlib.Path, sys.argv[1:])
source = source.resolve()
target = target.resolve()
files = [pathlib.Path(name) for name in [
    'index.html', 'setup.html', 'setup-automatic.html', 'admin/index.html', 'INSTALL.md',
    'supabase/install.sql', 'supabase/install-manifest.json',
]]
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
    guide_image = pathlib.Path('docs/images') / screenshot
    if (source / guide_image).is_file():
        files.append(guide_image)
for page in map(pathlib.Path, ('admin/backend-deployment.html', 'admin/hosted-backends.html')):
    if (source / page).is_file():
        files.append(page)
for folder, suffixes in [
    ('js', {'.js'}), ('css', {'.css'}), ('locales', {'.json'}),
    ('docs', {'.md', '.html', '.js'}), ('supabase/studio', {'.ts', '.json'}),
]:
    files.extend(p.relative_to(source) for p in (source / folder).rglob('*')
                 if p.is_file() and p.suffix in suffixes
                 and not any(part.startswith('.') for part in p.relative_to(source).parts)
                 and p.relative_to(source).as_posix() not in SHORTCUTS_PILOT_SCRIPTS
                 and p.relative_to(source) not in RETIRED_WEBSITE_FILES)
# The photo worker loads these binary decoders on demand. Keep their notices
# together with the scripts and exclude unrelated files under js/.
photo_assets = pathlib.Path('js/vendor/photo-preparation')
if (source / photo_assets).is_dir():
    files.extend(photo_assets / name for name in ('README.md', 'manifest.json'))
    for asset in (source / photo_assets).glob('*/*'):
        if asset.parent.name.startswith('.') or not asset.is_file():
            continue
        if asset.name in {'libheif.wasm', 'sip.wasm', 'README.ijg', 'LICENSE'} or asset.name.startswith('LICENSE.'):
            files.append(asset.relative_to(source))
for name in files:
    origin = (source / name).resolve()
    if not origin.is_relative_to(source):
        raise SystemExit('Refusing symlink outside repository')
    dest = target / name
    if name == pathlib.Path('js/config.js'):
        origin = config.resolve()
    elif name == pathlib.Path('js/config.production.js') and dest.is_file():
        continue
    dest.parent.mkdir(parents=True, exist_ok=True)
    if origin != dest.resolve():
        shutil.copyfile(origin, dest)
    dest.chmod(0o644)
version_file = source / 'version.json'
version = json.loads(version_file.read_text()) if version_file.is_file() else {
    'version': (source / 'VERSION').read_text().strip(),
}
(target / 'version.json').write_text(json.dumps(version, indent=2) + '\n')
(target / 'version.json').chmod(0o644)
for directory in [target, *[p for p in target.rglob('*') if p.is_dir()]]:
    directory.chmod(0o755)
for name in RETIRED_WEBSITE_FILES:
    dest = target / name
    # An installed directory may link to a separate location that we should leave alone.
    if dest.parent.resolve() == dest.parent and (dest.is_symlink() or dest.is_file()):
        dest.unlink(missing_ok=True)
print(f'Published {len(files) + 1} public files including setup SQL and guides; kept installation configuration.')
