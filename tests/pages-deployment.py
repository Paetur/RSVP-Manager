"""Verify deployment artifacts and rejection boundaries using synthetic releases."""
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

spec = importlib.util.spec_from_file_location('pages', Path(__file__).resolve().parents[1] / 'deployment/build-pages.py')
pages = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pages)
profile_spec = importlib.util.spec_from_file_location('pages_profiles', Path(__file__).resolve().parents[1] / 'deployment/pages_profiles.py')
profiles = importlib.util.module_from_spec(profile_spec)
profile_spec.loader.exec_module(profiles)

PILOT_SCRIPTS = ['js/shortcut-device-runner.js', 'js/shortcuts-test-installer.js', 'js/shortcuts-test-page.js']

class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.version = '0.9.0-alpha.2'

    def archive(self, change=None, extra=None):
        files = {name: b'fixture' for name in ['index.html', 'setup.html', 'admin/index.html', 'js/core.js', 'js/config.js', 'css/style.css', 'supabase/install.sql', 'supabase/upgrades/legacy.sql', 'supabase/functions/private.ts', 'tests/private.cjs']}
        files.update({name: b'synthetic pilot script' for name in PILOT_SCRIPTS})
        manifest = {'version': self.version, 'sourceCommit': 'synthetic', 'files': {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}}
        files['release-manifest.json'] = json.dumps(manifest).encode()
        files['SHA256SUMS'] = b'synthetic checksums; manifest hashes are independently checked'
        if change:
            change(files)
        archive = self.root / 'release.zip'
        with zipfile.ZipFile(archive, 'w') as z:
            for name, data in files.items():
                z.writestr('rsvp-manager-' + self.version + '/' + name, data)
            if extra:
                z.writestr(*extra)
        return archive

    def test_public_snapshot_and_unconfigured_setup(self):
        archive = self.archive()
        before = archive.read_bytes()
        output = self.root / 'site'
        info = pages.build_site(archive, output, self.version, 'marriage')
        self.assertFalse(info['backendConfigured'])
        self.assertIn('marriage/', (output / 'index.html').read_text())
        self.assertTrue((output / '.nojekyll').is_file())
        self.assertTrue((output / 'marriage/supabase/install.sql').is_file())
        self.assertFalse((output / 'marriage/supabase/upgrades').exists())
        self.assertFalse((output / 'marriage/tests').exists())
        self.assertFalse((output / 'marriage/supabase/functions').exists())
        self.assertIn('"supabaseUrl": ""', (output / 'marriage/js/config.js').read_text())
        self.assertNotIn('connectionSource', (output / 'marriage/js/config.js').read_text())
        self.assertIn('"installType": "github-pages"', (output / 'marriage/js/config.js').read_text())
        manifest = json.loads((output / 'marriage/deployment-manifest.json').read_text())
        for name in PILOT_SCRIPTS:
            self.assertFalse((output / 'marriage' / name).exists(), name)
            self.assertNotIn(name, manifest['files'])
        for name, digest in manifest['files'].items():
            self.assertEqual(hashlib.sha256((output / 'marriage' / name).read_bytes()).hexdigest(), digest)
        self.assertEqual(before, archive.read_bytes())
        with self.assertRaises(ValueError):
            pages.build_site(archive, output, self.version, 'marriage')

    def test_root_installation_preserves_application_index(self):
        archive = self.archive()
        output = self.root / 'site'
        info = pages.build_site(archive, output, self.version, '')
        self.assertEqual(info['path'], '/')
        self.assertFalse(info['backendConfigured'])
        self.assertEqual((output / 'index.html').read_bytes(), b'fixture')
        self.assertTrue((output / 'admin/index.html').is_file())
        self.assertTrue((output / 'setup.html').is_file())
        self.assertTrue((output / '.nojekyll').is_file())
        self.assertFalse((output / 'marriage').exists())
        manifest = json.loads((output / 'deployment-manifest.json').read_text())
        self.assertEqual(hashlib.sha256((output / 'index.html').read_bytes()).hexdigest(), manifest['files']['index.html'])

    def test_backend_configuration(self):
        output = self.root / 'site'
        info = pages.build_site(self.archive(), output, self.version, 'events/marriage', 'https://project.example.invalid/', 'sb_publishable_synthetic')
        self.assertTrue(info['backendConfigured'])
        self.assertEqual(info['path'], '/events/marriage/')
        config = (output / 'events/marriage/js/config.js').read_text()
        self.assertIn('https://project.example.invalid', config)
        self.assertIn('"connectionSource": "github-actions"', config)
        claims = base64.urlsafe_b64encode(json.dumps({'role': 'anon'}).encode()).decode().rstrip('=')
        self.assertEqual(pages.connection('https://project.example.invalid', 'test.' + claims + '.signature')['supabaseKey'], 'test.' + claims + '.signature')
        for url, key in [('https://project.example.invalid', ''), ('', 'sb_publishable_synthetic'), ('http://project.example.invalid', 'sb_publishable_synthetic'), ('https://project.example.invalid/path', 'sb_publishable_synthetic'), ('https://user:pass@project.example.invalid', 'sb_publishable_synthetic'), ('https://project.example.invalid', 'sb_secret_synthetic')]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                pages.connection(url, key)
        privileged = base64.urlsafe_b64encode(json.dumps({'role': 'service_role'}).encode()).decode().rstrip('=')
        with self.assertRaises(ValueError):
            pages.connection('https://project.example.invalid', 'test.' + privileged + '.signature')

    def test_pages_cli_uses_public_backend_configuration_for_photos(self):
        archive = self.archive()
        output = self.root / 'site'
        config = self.root / 'deployment.json'
        config.write_text(json.dumps({'path': '', 'releaseTag': 'v' + self.version, 'releaseRepository': 'example/rsvp'}))
        environment = {
            'RSVP_SUPABASE_URL': 'https://project.example.invalid',
            'RSVP_PUBLISHABLE_KEY': 'sb_publishable_synthetic',
            'RSVP_PHOTO_SHARING': 'true',
        }

        def fetch_release(repository, tag, temporary):
            (temporary / 'full-ci.json').write_text('{}')
            return archive

        with patch.dict('os.environ', environment, clear=True), patch.dict('sys.modules', {'pages_profiles': profiles}), \
                patch('sys.argv', ['build-pages.py', '--config', str(config), '--output', str(output)]), \
                patch.object(pages, 'fetch_release', side_effect=fetch_release):
            pages.main()
        generated = (output / 'js/config.js').read_text()
        self.assertIn('"supabaseUrl": "https://project.example.invalid"', generated)
        self.assertIn('"supabaseKey": "sb_publishable_synthetic"', generated)
        self.assertNotIn('photoSharing', generated)

    def test_management_link_and_activation_contain_only_public_active_values(self):
        output = self.root / 'site'
        marker = 'a' * 32
        info = pages.build_site(self.archive(), output, self.version, '', management_url='https://Manage.example.invalid:443/',
                                activation_marker=marker)
        config = (output / 'js/config.js').read_text()
        self.assertIn('"pagesManagementUrl": "https://manage.example.invalid"', config)
        self.assertIn('"supabaseUrl": ""', config)
        self.assertNotIn('backendActivation', config)
        self.assertEqual(info['backendActivation'], marker)
        with self.assertRaises(ValueError):
            pages.build_site(self.archive(), self.root / 'invalid', self.version, '',
                             management_url='https://manage.example.invalid/private/path')

    def test_path_and_archive_boundaries(self):
        for value in ['/', '../marriage', 'marriage/../other', 'marriage%2fother', 'marriage//other', 'marriage?x=1']:
            with self.subTest(path=value), self.assertRaises(ValueError):
                pages.checked_path(value)
        with self.assertRaisesRegex(ValueError, 'checksum'):
            pages.unpack_verified(self.archive(lambda f: f.update({'js/core.js': b'tampered'})), self.root / 'tampered', self.version)
        with self.assertRaises(ValueError):
            pages.unpack_verified(self.archive(extra=('rsvp-manager-' + self.version + '/../escaped', b'unsafe')), self.root / 'escaped', self.version)
        link = zipfile.ZipInfo('rsvp-manager-' + self.version + '/link')
        link.external_attr = 0o120777 << 16
        with self.assertRaisesRegex(ValueError, 'symlink'):
            pages.unpack_verified(self.archive(extra=(link, b'../../escape')), self.root / 'linked', self.version)
        with self.assertRaisesRegex(ValueError, 'file list'):
            pages.unpack_verified(self.archive(lambda f: f.pop('admin/index.html')), self.root / 'missing', self.version)


class HostedBackendTests(unittest.TestCase):
    deployed = {'id': 'deployed', 'name': 'Deployed configuration', 'url': 'https://current.example.test',
                'key': 'sb_publishable_current'}
    target = {'id': 'second', 'name': 'Second project', 'url': 'https://second.example.test',
              'key': 'sb_publishable_second'}
    site_url = 'https://site.example.test/'

    @staticmethod
    def observed(profile, marker=None):
        return ({'version': '0.10.0', 'backendActivation': marker},
                pages.connection(profile['url'], profile['key']))

    def setUp(self):
        self.variables = Mock()
        self.variables.get.return_value = {'version': 1, 'profiles': [self.target]}

    def plan(self, **overrides):
        options = dict(operation='switch', profile_id=self.target['id'], expected_profile='', expected_active='',
                       release_tag='', default_tag='v0.11.0', fallback=self.deployed, site_url=self.site_url,
                       variables=self.variables, stored_activation=None, connection=pages.connection)
        return profiles.resolve_plan(**{**options, **overrides})

    def test_deploy_keeps_legacy_variables_until_managed_then_uses_live_snapshot(self):
        with patch.object(profiles, 'read_website') as read_website:
            legacy = self.plan(operation='deploy', variables=None)
            managed = self.plan(operation='deploy', variables=None, stored_activation={
                'version': 1, 'active': self.target, 'previous': self.deployed,
            })
        self.assertEqual(legacy, {'releaseTag': 'v0.11.0', 'profile': self.deployed, 'staged': None})
        self.assertEqual(managed['profile'], self.target)
        read_website.assert_not_called()

    def test_switch_and_rollback_preserve_real_snapshot_and_current_release(self):
        with patch.object(profiles, 'read_website', return_value=self.observed(self.deployed)):
            plan = self.plan(expected_active=profiles.profile_fingerprint(self.deployed),
                             expected_profile=profiles.profile_fingerprint(self.target),
                             fallback={'url': 'https://unsaved.example.test', 'key': 'sb_publishable_unsaved'})
        self.assertEqual(plan['releaseTag'], 'v0.10.0')
        self.assertEqual(plan['staged']['active'], self.deployed)
        self.assertEqual(plan['staged']['pending']['profile'], self.target)
        completed = profiles.completed_activation(plan['staged'])
        self.variables.get.reset_mock()
        with patch.object(profiles, 'read_website', return_value=self.observed(self.target)):
            rollback = self.plan(operation='rollback', stored_activation=completed)
        self.variables.get.assert_not_called()
        self.assertEqual(rollback['profile'], self.deployed)
        self.assertEqual(profiles.completed_activation(rollback['staged'])['previous'], self.target)

    def test_review_rejects_changed_target_or_current_profile(self):
        with patch.object(profiles, 'read_website', return_value=self.observed(self.deployed)):
            with self.assertRaisesRegex(ValueError, 'selected backend profile changed'):
                self.plan(expected_profile='f' * 64)
            with self.assertRaisesRegex(ValueError, 'current hosted backend changed'):
                self.plan(expected_active='f' * 64)
        self.variables.update_activation.assert_not_called()

    def test_finalize_requires_website_marker_and_exact_public_configuration(self):
        with patch.object(profiles, 'read_website', return_value=self.observed(self.deployed)):
            plan = self.plan()
        pending = plan['staged']['pending']
        observations = [self.observed(self.target), self.observed(self.deployed, pending['marker']),
                        self.observed(self.target, pending['marker'])]
        with patch.object(profiles, 'read_website', side_effect=observations) as read:
            profiles.finalize_activation(plan, self.variables, pages.connection, attempts=3, retry_delay=0)
        self.assertEqual(read.call_count, 3)
        self.variables.update_activation.assert_called_once_with(plan['staged'], profiles.completed_activation(plan['staged']))

    def test_new_run_repairs_or_abandons_pending_activation_from_website(self):
        with patch.object(profiles, 'read_website', return_value=self.observed(self.deployed)):
            deployment = self.plan()['staged']
        pending = deployment['pending']
        cases = [(self.observed(self.target, pending['marker']), self.target, self.deployed),
                 (self.observed(self.deployed), self.deployed, None)]
        for observation, active, previous in cases:
            with self.subTest(active=active['id']), patch.object(profiles, 'read_website', return_value=observation):
                self.variables.update_activation.reset_mock()
                self.assertEqual(self.plan(operation='deploy', stored_activation=deployment)['profile'], active)
                self.variables.update_activation.assert_called_once_with(deployment, {'version': 1, 'active': active, 'previous': previous})
        self.variables.update_activation.reset_mock()
        with patch.object(profiles, 'read_website', return_value=self.observed(self.deployed, pending['marker'])):
            with self.assertRaisesRegex(ValueError, 'differs from the pending'):
                self.plan(operation='deploy', stored_activation=deployment)
        self.variables.update_activation.assert_not_called()

    def test_retry_reconciles_published_change_once_without_reversing_rollback(self):
        marker = 'c' * 32
        with patch.object(profiles, 'read_website', return_value=self.observed(self.deployed)):
            staged = self.plan(operation_marker=marker)['staged']
        confirmed = profiles.completed_activation(staged)
        with patch.object(profiles, 'read_website', return_value=self.observed(self.target, marker)):
            result = self.plan(operation='rollback', stored_activation=staged, operation_marker=marker, retry=True)
            self.assertIsNone(result)
            self.variables.update_activation.assert_called_once_with(staged, confirmed)
            self.variables.update_activation.reset_mock()
            self.assertIsNone(self.plan(operation='rollback', stored_activation=confirmed, operation_marker=marker, retry=True))
            self.variables.update_activation.assert_not_called()
        with patch.object(profiles, 'read_website', return_value=self.observed(self.target, 'd' * 32)):
            with self.assertRaisesRegex(ValueError, 'Start a new workflow run'):
                self.plan(operation='rollback', stored_activation=confirmed, operation_marker=marker, retry=True)

    def test_first_switch_retains_unconfigured_site_as_previous_snapshot(self):
        blank = {**self.deployed, 'url': '', 'key': ''}
        with patch.object(profiles, 'read_website', return_value=self.observed(blank)):
            switched = profiles.completed_activation(self.plan()['staged'])
        self.assertEqual(switched['previous'], blank)
        with patch.object(profiles, 'read_website', return_value=self.observed(self.target)):
            rollback = self.plan(operation='rollback', stored_activation=switched)
        self.assertEqual(rollback['profile'], blank)

    def test_git_variable_writer_does_not_clobber_newer_or_repeat_same_state(self):
        variables = profiles.RepositoryVariables('example/site', 'synthetic-token')
        record = {'version': 1, 'active': self.target, 'previous': self.deployed}
        different = {'version': 1, 'active': self.deployed, 'previous': self.target}
        with patch.object(variables, 'get', return_value=record), patch.object(profiles, 'read_url') as write:
            variables.update_activation(None, record)
            write.assert_not_called()
        with patch.object(variables, 'get', return_value=different), patch.object(profiles, 'read_url') as write:
            with self.assertRaisesRegex(ValueError, 'activation changed'):
                variables.update_activation(None, record)
            write.assert_not_called()
            variables.update_activation(different, record)
            self.assertEqual(write.call_args.kwargs['method'], 'PATCH')
            self.assertEqual(json.loads(json.loads(write.call_args.kwargs['body'])['value']), record)

if __name__ == '__main__':
    unittest.main()
