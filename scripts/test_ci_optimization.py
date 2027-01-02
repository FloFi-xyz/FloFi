"""Regression and adversarial tests for CI transport, cache and failure handling."""

from contextlib import redirect_stdout
import gzip
import hashlib
import http.client
import http.server
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
import tarfile
import threading
import time
import unittest
from unittest.mock import patch
import zipfile

from ci_archive_cache import verified_archive

ROOT = Path(__file__).resolve().parents[1]
REVISION, OTHER_REVISION = 'c' * 40, 'd' * 40


def load_script(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), ROOT / 'scripts' / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bootstrap = load_script('bootstrap-ci')
import dependency_security  # noqa: E402 - the registry document handling moved here (BUILD-FLOFI-CI-ARCHITECTURE-001)


class ArchiveCache(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.parent = Path(self.scratch.name)
        self.cache = self.parent / 'cache'
        self.env = patch.dict(os.environ, {'FLOFI_CI_ARCHIVE_CACHE': str(self.cache)})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.data = b'public approved archive bytes'
        self.digest = hashlib.sha256(self.data).hexdigest()
        self.calls = 0

    def download(self, stream):
        self.calls += 1
        stream.write(self.data)

    def read(self, **kwargs):
        with verified_archive('test.tgz', self.parent, self.download, self.digest, **kwargs) as path:
            self.assertNotEqual(path, self.cache / 'test.tgz')
            self.assertEqual(path.read_bytes(), self.data)
            return path

    def test_cold_warm_and_invalidation(self):
        private = self.read()
        self.assertFalse(private.exists())
        self.assertEqual(self.calls, 1)
        self.read()
        self.assertEqual(self.calls, 1)
        self.data = b'new approved version'
        self.digest = hashlib.sha256(self.data).hexdigest()
        self.read()
        self.assertEqual(self.calls, 2)

    def test_warm_multiblock_copy_verifies_without_rereading_the_private_file(self):
        self.data = b'x' * (1024 * 1024 + 17)
        self.digest = hashlib.sha256(self.data).hexdigest()
        self.read()
        with patch('hashlib.file_digest', side_effect=AssertionError('second pass')):
            self.read(size=len(self.data))
        self.assertEqual(self.calls, 1)

    def test_same_size_corruption_is_reverified(self):
        self.read()
        (self.cache / 'test.tgz').write_bytes(b'x' * len(self.data))
        self.read(size=len(self.data))
        self.assertEqual(self.calls, 2)

    def test_cache_symlink_is_never_followed(self):
        self.cache.mkdir()
        foreign = self.parent / 'foreign'
        foreign.write_bytes(b'foreign private bytes')
        (self.cache / 'test.tgz').symlink_to(foreign)
        self.read()
        self.assertEqual(foreign.read_bytes(), b'foreign private bytes')
        self.assertFalse((self.cache / 'test.tgz').is_symlink())

    def test_fifo_and_directory_do_not_hang_or_get_recursively_removed(self):
        self.cache.mkdir()
        entry = self.cache / 'test.tgz'
        os.mkfifo(entry)
        self.read()
        entry.unlink()
        entry.mkdir()
        marker = entry / 'keep'
        marker.write_text('unrelated')
        with self.assertRaises(OSError):
            self.read()
        self.assertEqual(marker.read_text(), 'unrelated')

    def test_invalid_download_never_reaches_consumer_or_cache(self):
        self.digest = '0' * 64
        with self.assertRaises(RuntimeError):
            self.read()
        self.assertFalse((self.cache / 'test.tgz').exists())
        self.assertFalse(list(self.parent.glob('flofi-archive-*')))

    def test_size_pin_and_sha512_are_enforced(self):
        with self.assertRaises(RuntimeError):
            self.read(size=len(self.data) + 1)
        digest = hashlib.sha512(self.data).hexdigest()
        with verified_archive('pnpm.tgz', self.parent, self.download, digest, algorithm='sha512') as path:
            self.assertEqual(path.read_bytes(), self.data)

    def test_mutating_cache_after_verification_does_not_change_private_copy(self):
        self.read()
        with verified_archive('test.tgz', self.parent, self.download, self.digest) as path:
            (self.cache / 'test.tgz').write_bytes(b'poison')
            self.assertEqual(path.read_bytes(), self.data)

    def test_disabled_cache_downloads_and_checks_every_time(self):
        with patch.dict(os.environ):
            os.environ.pop('FLOFI_CI_ARCHIVE_CACHE')
            self.read()
            self.read()
        self.assertEqual(self.calls, 2)


class RegistryTransport(unittest.TestCase):
    def response(self, body, encoding='identity'):
        response = io.BytesIO(body)
        response.status = 200
        response.headers = {'Content-Encoding': encoding}
        return response

    def test_compressed_and_identity_responses_have_identical_bytes(self):
        data = b'{"versions":{},"time":{}}'
        for encoding, body in [('identity', data), ('gzip', gzip.compress(data))]:
            with patch.object(bootstrap.urllib.request, 'urlopen', return_value=self.response(body, encoding)) as fetch:
                self.assertEqual(bootstrap.fetch('https://registry.npmjs.org/example', compressed=True), data)
                self.assertEqual(fetch.call_args.args[0].get_header('Accept-encoding'), 'gzip')

    def test_bad_compression_and_unknown_encoding_fail_closed(self):
        for encoding in ['gzip', 'br']:
            with patch.object(bootstrap.urllib.request, 'urlopen', return_value=self.response(b'bad', encoding)):
                with self.assertRaises((RuntimeError, OSError)):
                    bootstrap.fetch('https://registry.npmjs.org/example', compressed=True)

    def test_read_timeout_discards_partial_bytes_before_success_and_cache_write(self):
        failed = self.response(b'')
        failed.read1 = unittest.mock.Mock(side_effect=[b'partial bytes', TimeoutError('private URL detail')])
        good = b'complete verified archive'
        with tempfile.TemporaryDirectory() as scratch, patch.dict(os.environ, {'FLOFI_CI_ARCHIVE_CACHE': scratch + '/cache'}), \
                patch.object(bootstrap.urllib.request, 'urlopen', side_effect=[failed, self.response(good)]) as open_url, \
                patch.object(bootstrap.time, 'sleep') as sleep, redirect_stdout(io.StringIO()) as logs:
            def download(output):
                # No partial attempt bytes are written into the private file.
                output.write(bootstrap.fetch(bootstrap.NODE_URL, stage='Node archive'))
            with verified_archive('node.tar.xz', Path(scratch), download, hashlib.sha256(good).hexdigest()) as archive:
                self.assertEqual(archive.read_bytes(), good)
            self.assertTrue(failed.closed)
            self.assertEqual(open_url.call_count, 2)
            sleep.assert_called_once_with(2)
            self.assertEqual((Path(scratch) / 'cache/node.tar.xz').read_bytes(), good)
            self.assertIn('stage=Node archive host=nodejs.org attempt=2/3', logs.getvalue())
            self.assertNotIn('private URL detail', logs.getvalue())
            self.assertFalse(list(Path(scratch).glob('flofi-archive-*')))

    def test_incomplete_length_and_incomplete_read_retry_with_fresh_response(self):
        short = self.response(b'short')
        short.headers['Content-Length'] = '99'
        broken = self.response(b'')
        broken.read1 = unittest.mock.Mock(side_effect=http.client.IncompleteRead(b'partial'))
        with patch.object(bootstrap.urllib.request, 'urlopen', side_effect=[short, broken, self.response(b'complete')]) as open_url, \
                patch.object(bootstrap.time, 'sleep') as sleep:
            self.assertEqual(bootstrap.fetch(bootstrap.NODE_URL), b'complete')
            self.assertEqual(open_url.call_count, 3)
            self.assertEqual(sleep.call_args_list, [unittest.mock.call(2), unittest.mock.call(4)])
            self.assertTrue(short.closed)
            self.assertTrue(broken.closed)

    def test_transient_http_and_connection_failures_retry(self):
        unavailable = bootstrap.urllib.error.HTTPError(bootstrap.NODE_URL, 503, 'private detail', {}, None)
        offline = bootstrap.urllib.error.URLError(ConnectionResetError('private detail'))
        with patch.object(bootstrap.urllib.request, 'urlopen', side_effect=[unavailable, offline, self.response(b'ok')]), \
                patch.object(bootstrap.time, 'sleep') as sleep:
            self.assertEqual(bootstrap.fetch(bootstrap.NODE_URL), b'ok')
            self.assertEqual(sleep.call_count, 2)

    def test_exhausted_retries_are_bounded_sanitized_and_leave_no_archive(self):
        url = 'https://' + 'user:secret' + '@nodejs.org/private/path?token=private'
        for failure in [TimeoutError('private'), http.client.IncompleteRead(b'private'), ssl.SSLEOFError('private'),
                        bootstrap.urllib.error.URLError('private')]:
            with self.subTest(failure=type(failure).__name__), tempfile.TemporaryDirectory() as scratch, \
                    patch.dict(os.environ, {'FLOFI_CI_ARCHIVE_CACHE': scratch + '/cache'}), \
                    patch.object(bootstrap.urllib.request, 'urlopen', side_effect=failure) as open_url, \
                    patch.object(bootstrap.time, 'sleep') as sleep, redirect_stdout(io.StringIO()) as logs:
                with self.assertRaisesRegex(RuntimeError, 'failed after 3 attempt.*retries exhausted') as error:
                    with verified_archive('node.tar.xz', Path(scratch),
                                          lambda output: output.write(bootstrap.fetch(url, stage='Node archive')),
                                          '0' * 64):
                        self.fail('Failed download reached consumer')
                self.assertEqual(open_url.call_count, 3)
                self.assertEqual(sleep.call_args_list, [unittest.mock.call(2), unittest.mock.call(4)])
                for sensitive in ['secret', 'user:', 'private', 'token=', 'https://']:
                    self.assertNotIn(sensitive, logs.getvalue() + str(error.exception))
                self.assertIn('host=nodejs.org', logs.getvalue())
                self.assertFalse(list(Path(scratch).glob('flofi-archive-*')))
                self.assertFalse((Path(scratch) / 'cache/node.tar.xz').exists())

    def test_permanent_http_and_tls_errors_are_not_retried(self):
        for failure in [bootstrap.urllib.error.HTTPError(bootstrap.NODE_URL, 404, 'private', {}, None),
                        bootstrap.urllib.error.URLError(ssl.SSLCertVerificationError('private'))]:
            with self.subTest(failure=type(failure).__name__), \
                    patch.object(bootstrap.urllib.request, 'urlopen', side_effect=failure) as open_url, \
                    patch.object(bootstrap.time, 'sleep') as sleep:
                with self.assertRaises(RuntimeError):
                    bootstrap.fetch(bootstrap.NODE_URL)
                open_url.assert_called_once()
                sleep.assert_not_called()

    def test_elapsed_budget_stops_even_a_response_that_keeps_returning_bytes(self):
        response = self.response(b'')
        response.read1 = unittest.mock.Mock(return_value=b'trickle')
        with patch.object(bootstrap.urllib.request, 'urlopen', return_value=response) as open_url, \
                patch.object(bootstrap.time, 'monotonic', side_effect=[0, 0, 1, 301, 301]), \
                patch.object(bootstrap.time, 'sleep') as sleep:
            with self.assertRaisesRegex(RuntimeError, 'retries exhausted'):
                bootstrap.fetch(bootstrap.NODE_URL)
            response.read1.assert_called_once()
            open_url.assert_called_once()
            sleep.assert_not_called()
            self.assertTrue(response.closed)

    def test_checksum_mismatch_after_retry_never_retries_integrity_or_caches_bytes(self):
        pins = [('sha256', bootstrap.NODE_SHA256),
                ('sha512', bootstrap.base64.b64decode(bootstrap.PNPM_SHA512).hex())]
        for algorithm, expected in pins:
            with self.subTest(algorithm=algorithm), tempfile.TemporaryDirectory() as scratch, \
                    patch.dict(os.environ, {'FLOFI_CI_ARCHIVE_CACHE': scratch + '/cache'}), \
                    patch.object(bootstrap.urllib.request, 'urlopen', side_effect=[TimeoutError(), self.response(b'corrupt')]) as open_url, \
                    patch.object(bootstrap.time, 'sleep') as sleep:
                with self.assertRaisesRegex(RuntimeError, 'Archive digest/size mismatch'):
                    with verified_archive('test.tgz', Path(scratch),
                                          lambda output: output.write(bootstrap.fetch(bootstrap.NODE_URL)),
                                          expected, algorithm=algorithm):
                        self.fail('Unchecked archive reached consumer')
                self.assertEqual(open_url.call_count, 2)
                sleep.assert_called_once_with(2)
                self.assertFalse((Path(scratch) / 'cache/test.tgz').exists())
                self.assertFalse(list(Path(scratch).glob('flofi-archive-*')))

    def test_official_node_manifest_mismatch_stops_before_archive_or_execution(self):
        manifest = ('0' * 64 + '  ' + bootstrap.NODE_ARCHIVE + '\n').encode()
        with patch.object(bootstrap, 'checked_output'), patch.object(bootstrap, 'fetch', return_value=manifest) as fetch, \
                patch.object(bootstrap, 'verified_archive') as archive, patch.object(bootstrap, 'extract') as extract:
            with self.assertRaisesRegex(RuntimeError, 'Official Node checksum entry differs'):
                bootstrap.main()
            fetch.assert_called_once_with(bootstrap.NODE_SUMS_URL, stage='Node checksum manifest')
            archive.assert_not_called()
            extract.assert_not_called()

    def test_multiple_versions_share_one_fresh_response_reduced_to_what_evaluation_needs(self):
        packages = {'0.9.0': {'license': 'MIT', 'dist': {'integrity': 'sha512-zero'}},
                    '1.0.0': {'license': 'MIT', 'dist': {'integrity': 'sha512-one'}},
                    '2.0.0': {'license': 'GPL-3.0-only', 'dist': {'integrity': 'sha512-two'}, 'cpu': ['arm64']},
                    '3.0.0': {'license': 'MIT', 'dist': {'integrity': 'sha512-unlocked'}}}
        metadata = {'name': '@scope/name', 'versions': packages, 'time': {'created': '2019-01-01T00:00:00Z', '0.9.0': '2019-06-01T00:00:00Z',
                                                                          '1.0.0': '2020-01-01T00:00:00Z', '2.0.0': '2026-10-09T00:00:00Z',
                                                                          '3.0.0': '2026-10-30T00:00:00Z'}}
        fetch = unittest.mock.Mock(return_value=json.dumps(metadata).encode())
        for _ in range(2):
            records = dependency_security.registry_metadata(['@scope/name@1.0.0', '@scope/name@2.0.0'], fetch=fetch)
            reduced = records['@scope/name']
            self.assertEqual(set(reduced['versions']), {'0.9.0', '1.0.0', '2.0.0'})  # locked releases and their prior releases only
            self.assertEqual(reduced['prior'], {'1.0.0': '0.9.0', '2.0.0': '1.0.0'})
            self.assertEqual(reduced['versions']['2.0.0'], packages['2.0.0'])
            self.assertEqual(reduced['version_count'], 4)
        self.assertEqual(fetch.call_count, 2)  # no persistent or second-call metadata cache
        self.assertEqual(fetch.call_args.args[0], 'https://registry.npmjs.org/@scope%2fname')
        self.assertTrue(fetch.call_args.kwargs['compressed'])

    def test_unavailable_and_malformed_metadata_are_recorded_as_errors(self):
        for response in [b'not-json', b'[]']:
            fetch = unittest.mock.Mock(return_value=response)
            self.assertIn('error', dependency_security.registry_metadata(['example@1.0.0'], fetch=fetch)['example'])
        for failure, status in [(OSError('offline'), None), (RuntimeError('host=x attempt=1: HTTP 404; not retryable'), 404)]:
            record = dependency_security.registry_metadata(['example@1.0.0'], fetch=unittest.mock.Mock(side_effect=failure))['example']
            self.assertEqual(record['status'], status)

    def test_quiet_registry_fetch_logs_only_retries(self):
        unavailable = bootstrap.urllib.error.HTTPError(bootstrap.NODE_URL, 503, 'private detail', {}, None)
        with patch.object(bootstrap.urllib.request, 'urlopen', side_effect=[unavailable, self.response(b'ok')]), \
                patch.object(bootstrap.time, 'sleep'), redirect_stdout(io.StringIO()) as logs:
            self.assertEqual(bootstrap.fetch('https://registry.npmjs.org/x', quiet=True), b'ok')
        self.assertNotIn('attempt=1/3\n', logs.getvalue())
        self.assertIn('attempt=1/3 failed=HTTP 503', logs.getvalue())
        self.assertIn('attempt=2/3', logs.getvalue())


class BootstrapIntegration(unittest.TestCase):
    def test_anvil_and_browser_cold_and_warm_keep_extraction_and_version_checks(self):
        for name in ['bootstrap-anvil', 'bootstrap-playwright']:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as scratch:
                module = load_script(name)
                parent = Path(scratch)
                raw = io.BytesIO()
                binary = b'fixture executable bytes'
                if name == 'bootstrap-anvil':
                    with tarfile.open(fileobj=raw, mode='w:gz') as archive:
                        entry = tarfile.TarInfo('anvil')
                        entry.size = len(binary)
                        archive.addfile(entry, io.BytesIO(binary))
                    patches = {'ENTRIES': {'anvil': len(binary)}, 'ANVIL_SIZE': len(binary),
                               'ANVIL_SHA256': hashlib.sha256(binary).hexdigest()}
                    destination = module.DESTINATION_NAME
                    version = module.ANVIL_VERSION
                else:
                    with zipfile.ZipFile(raw, 'w') as archive:
                        archive.writestr(module.EXECUTABLE, binary)
                    patches = {'ENTRY_COUNT': 1}
                    destination = 'chromium_headless_shell-' + module.REVISION
                    version = 'Google Chrome for Testing ' + module.BROWSER_VERSION
                data = raw.getvalue()
                patches.update(SIZE=len(data), SHA256=hashlib.sha256(data).hexdigest())
                downloads = []

                def build_opener(_proxy, redirect):
                    class Opener:
                        def open(self, source, timeout):
                            downloads.append(source)
                            redirect.redirects = 1
                            response = io.BytesIO(data)
                            response.status = 200
                            response.url = module.FINAL if name.endswith('playwright') else 'https://' + module.FINAL_HOST + module.FINAL_PATH
                            return response
                    return Opener()

                with patch.dict(os.environ, {'FLOFI_CI_ARCHIVE_CACHE': str(parent / 'cache')}), patch.multiple(module, **patches), patch.object(module.urllib.request, 'build_opener', side_effect=build_opener), patch.object(module.subprocess, 'check_output', return_value=version) as execute, redirect_stdout(io.StringIO()):
                    for run in ['cold', 'warm']:
                        target = parent / run / destination
                        module.bootstrap(target)
                        executable = target / ('anvil' if name.endswith('anvil') else module.EXECUTABLE)
                        self.assertEqual(executable.read_bytes(), binary)
                        self.assertEqual(executable.stat().st_mode & 0o777, 0o755)
                    self.assertEqual(len(downloads), 1)
                    self.assertEqual(execute.call_count, 2)
                    # Both poisoned cache and bad upstream bytes fail before execution.
                    (parent / 'cache' / module.ARCHIVE).write_bytes(b'bad')
                    module.SHA256 = '0' * 64
                    with self.assertRaises(RuntimeError):
                        module.bootstrap(parent / 'bad' / destination)
                    self.assertEqual(execute.call_count, 2)
                    self.assertFalse((parent / 'bad' / destination).exists())


class WorkflowInvariants(unittest.TestCase):
    def test_runner_paths_are_initialized_after_job_dispatch(self):
        body = (ROOT / '.github/workflows/contracts.yml').read_text()
        job_env = re.search(r'(?m)^    env:\n((?:      .+\n)+)', body).group(1)
        # Job env is evaluated before runner assignment; these contexts are
        # available only in step configuration, not jobs.<job_id>.env.
        self.assertNotRegex(job_env, r'\$\{\{\s*(?:runner|steps|job|env)\.')
        self.assertIn('printf \'FLOFI_CI_ARCHIVE_CACHE=%s/flofi-ci-archives\\n\' "$RUNNER_TEMP" >> "$GITHUB_ENV"', body)

    def test_concurrency_is_pr_only_and_workflow_specific(self):
        keys = []
        for workflow in ['contracts', 'governance']:
            body = (ROOT / '.github/workflows' / (workflow + '.yml')).read_text()
            key = re.search(r'^  group: (.+)$', body, re.M).group(1)
            self.assertEqual(key, 'build-ci-' + workflow + '-${{ github.event_name }}-${{ github.event.pull_request.number || github.run_id }}')
            self.assertIn("  cancel-in-progress: ${{ github.event_name == 'pull_request' }}", body)
            def render(event, pr, run):
                return key.replace('${{ github.event_name }}', event).replace('${{ github.event.pull_request.number || github.run_id }}', str(pr or run))
            self.assertEqual(render('pull_request', 71, 100), render('pull_request', 71, 101))
            self.assertNotEqual(render('pull_request', 71, 100), render('pull_request', 72, 101))
            self.assertNotEqual(render('push', None, 100), render('push', None, 101))
            self.assertNotEqual(render('push', None, 100), render('pull_request', 100, 101))
            keys.append(render('pull_request', 71, 100))
        self.assertEqual(len(set(keys)), 2)

    def test_no_build_cache_or_worker_increase(self):
        body = (ROOT / '.github/workflows/contracts.yml').read_text()
        self.assertNotIn('restore-keys:', body)
        self.assertNotIn('save-always:', body)
        self.assertIn('actions/cache@caa296126883cff596d87d8935842f9db880ef25', body)
        # Raw tool archives are defined by the bootstrap pins only; the dependency lockfile does not evict them.
        self.assertIn("hashFiles('scripts/bootstrap-*.py', 'scripts/ci_archive_cache.py')", body)
        paths = body.split('          path: |\n')[1].split('          #')[0]
        self.assertEqual(len(paths.splitlines()), 4)
        self.assertNotRegex(paths, r'node_modules|\.next|\.turbo|journal|runtime|keys')
        self.assertEqual(json.loads((ROOT / 'turbo.json').read_text())['concurrency'], '2')
        self.assertIn('workers: 1,', (ROOT / 'apps/reference-dapp/playwright.config.ts').read_text())

    def test_all_extra_mandatory_suites_and_security_steps_are_unconditional(self):
        body = (ROOT / '.github/workflows/contracts.yml').read_text()
        # The MCP, developer and channel browser suites are guarded-runner profiles now (BrowserPlan checks them).
        for command in ['pnpm test:postgres', 'pnpm exec eslint scripts/guarded-release-browser.mjs', 'python3 scripts/dependency_security.py verify',
                        'bash scripts/ci-sbom.sh', 'pnpm exec vitest run packages/reference-compiler/test/composition.fork.test.ts',
                        'node scripts/guarded-release-browser.mjs critical', 'node scripts/guarded-release-browser.mjs extended',
                        'node scripts/guarded-release-browser.mjs composition']:
            steps = [step for step in re.split(r'(?m)^      - name:', body) if command in step]
            self.assertEqual(len(steps), 1, command)
            self.assertNotRegex(steps[0], r'(?m)^\s*(if|continue-on-error):')
            self.assertIn('          set -euo pipefail\n', steps[0])


class StageReporting(unittest.TestCase):
    def test_real_failing_test_remains_failed_and_later_command_does_not_run(self):
        with tempfile.TemporaryDirectory() as scratch:
            env = {**os.environ, 'RUNNER_TEMP': scratch}
            command = "set -euo pipefail\nsource scripts/ci-observe.sh 'failing test'\npython3 -c 'assert False'\ntouch \"$RUNNER_TEMP/false-success\""
            result = subprocess.run(['bash', '-c', command], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertFalse((Path(scratch) / 'false-success').exists())
            row = json.loads(next((Path(scratch) / 'flofi-ci-metrics').glob('*.json')).read_text())
            self.assertEqual(row['outcome'], 'failure')
            self.assertIn('duration', row)

    def test_success_and_cancelled_outcomes_remain_distinct(self):
        for command, status, outcome in [('true', 0, 'success'), ('kill -TERM $$', 143, 'cancelled/interrupted')]:
            with tempfile.TemporaryDirectory() as scratch:
                env = {**os.environ, 'RUNNER_TEMP': scratch, 'GITHUB_STEP_SUMMARY': scratch + '/summary'}
                result = subprocess.run(['bash', '-c', "set -euo pipefail\nsource scripts/ci-observe.sh 'stage'\n" + command], cwd=ROOT, env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, status)
                summary = subprocess.run(['python3', 'scripts/ci-observe.py', 'summary'], cwd=ROOT, env=env, capture_output=True, text=True)
                self.assertEqual(summary.returncode, 0, summary.stderr)
                self.assertIn(outcome, (Path(scratch) / 'summary').read_text())

    def test_a_failed_job_says_what_kind_of_failure_it_is_and_the_ledger_ignores_that(self):
        observe = load_script('ci-observe')
        stage = {'name': 'PostgreSQL', 'outcome': 'failure', 'exit_code': 1, 'before': {'oom_kills': '0'}, 'after': {'oom_kills': '0'}}
        for change, kind in [({}, 'CHECK'), ({'exit_code': 134}, 'RESOURCES'), ({'exit_code': 137}, 'RESOURCES'), ({'after': {'oom_kills': '1'}}, 'RESOURCES'),
                             ({'name': 'Frozen dependency install'}, 'INFRASTRUCTURE'), ({'outcome': 'superseded', 'exit_code': 75}, 'SUPERSEDED'),
                             ({'outcome': 'cancelled/interrupted', 'exit_code': 143}, 'STOPPED')]:
            self.assertEqual(observe.failure_class({**stage, **change}).split(':')[0], kind)
        self.assertEqual(observe.failure_class({'name': 'Lint', 'outcome': 'incomplete', 'before': {}}).split(':')[0], 'STOPPED')
        with tempfile.TemporaryDirectory() as scratch:
            base = Path(scratch)
            (base / 'postgres').mkdir()
            (base / 'browser').mkdir()
            (base / 'postgres/shard-1-of-2.json').write_text(json.dumps({'testResults': [
                {'name': '/w/apps/reference-dapp/src/a.pg.test.ts', 'status': 'failed', 'assertionResults': [
                    {'status': 'failed', 'fullName': 'keeps one', 'failureMessages': ['\x1b[31mAssertionError: expected 1 to be 2\x1b[39m\n    at a.pg.test.ts:3']},
                    {'status': 'failed', 'fullName': 'throws no error', 'failureMessages': [None]},
                    {'status': 'passed', 'fullName': 'keeps two'}]},
                {'name': '/w/packages/b/test/b.test.ts', 'status': 'failed', 'message': 'Cannot find module', 'assertionResults': []}]}))
            (base / 'browser/guarded.json').write_text(json.dumps({'label': 'x', 'profiles': [
                {'name': 'one', 'status': 'FAIL', 'diagnostic': {'rerunExitCode': 0}}, {'name': 'two', 'status': 'FAIL', 'diagnostic': {'rerunExitCode': 1}},
                {'name': 'three', 'status': 'FAIL'}, {'name': 'four', 'status': 'PASS'}, {'name': 'five', 'status': 'FAIL', 'diagnostic': {'rerunExitCode': None}}]}))
            self.assertEqual(observe.failure_lines([{**stage, 'outcome': 'success', 'exit_code': 0}], base), [])
            said = '\n'.join(observe.failure_lines([stage], base))
            self.assertIn('- PostgreSQL: CHECK', said)
            self.assertIn('reference-dapp/src/a.pg.test.ts: keeps one: AssertionError: expected 1 to be 2\n', said)
            self.assertIn('b/test/b.test.ts: failed outside a test: Cannot find module', said)
            self.assertRegex(said, r'browser profile one: .*intermittent, and still a failure')
            self.assertRegex(said, r'browser profile two: failed again in the diagnostic rerun')
            self.assertRegex(said, r'browser profile three: no diagnostic rerun: it failed outside a test .* or reruns are off here')
            self.assertIn('browser profile five: the diagnostic rerun did not finish', said)
            self.assertIn('reference-dapp/src/a.pg.test.ts: throws no error: ', said)
            for passed in ('keeps two', 'profile four'):
                self.assertNotIn(passed, said)
            # The backup runners write one report per stage, beside the metrics.
            metrics = base / 'flofi-ci-metrics'
            metrics.mkdir()
            (base / 'postgres/shard-1-of-2.json').rename(base / 'flofi-agent-postgres.json')
            self.assertIn('reference-dapp/src/a.pg.test.ts: keeps one', '\n'.join(observe.failure_lines([stage], metrics)))
        verify = (ROOT / 'scripts/ci-observe.py').read_text().split('\ndef verify(', 1)[1]
        self.assertNotRegex(verify, r'failure_class|failed_tests|oom_kills')

    def test_cleanup_only_runs_the_owned_hook_and_preserves_failure(self):
        with tempfile.TemporaryDirectory() as scratch:
            env = {**os.environ, 'RUNNER_TEMP': scratch}
            command = "set -euo pipefail\nsource scripts/ci-observe.sh 'cleanup'\nflofi_ci_cleanup() { touch \"$RUNNER_TEMP/owned-cleanup\"; }\nexit 17"
            result = subprocess.run(['bash', '-c', command], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 17)
            self.assertTrue((Path(scratch) / 'owned-cleanup').exists())



NODE = shutil.which('node') or 'node'
RUNNER = 'scripts/guarded-release-browser.mjs'
# Every browser profile of main 65c929e (scripts/guarded-release-browser.mjs) with its exact specs and harness settings.
MAIN_PROFILES = {
    # BUILD-FLOFI-LANDING07-README-001 (intentional change): landing07.spec.ts replaces the retired ux-ui-002-landing.spec.ts (Landing 07 at /).
    # BUILD-FLOFI-SITE-001 (intentional change): site.spec.ts replaces landing07.spec.ts (the owner-approved site at /, /how-it-works, /developers, /docs).
    # BUILD-FLOFI-BUILDER-UX-002 (intentional change): editor-redesign.spec.ts adds the owner-approved Editor brief (stepper, status, summary, footer).
    # FLOFI-UX-004: require portfolio allocation, compact Dashboard records, themes and retained run details.
    # BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001 (intentional change): simulate-canvas-controls.spec.ts adds the Simulate controls geometry/screenshot regression.
    # P0 hotfix (intentional change): editor-layout-hotfix.spec.ts adds the Create/Simulate/Execute layout geometry regression (EN/PT, light/dark, 4 widths).
    # BUILD-FLOFI-MAINNET-EXEC-002 (intentional change): editor-header-new-workflow.spec.ts adds the whole default name and the New workflow button.
    # BUILD UX POLISH 004 (intentional change): ux-polish-004.spec.ts adds the navigation rail, logo link, manual Editor link and Canvas wheel/pan regressions.
    # BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (intentional change): chat-message-wrapping.spec.ts adds the chat bubble line-layout regressions (UX-01).
    # BUILD-FLOFI-COPILOT-PRESENTATION-001 (intentional change): cookie-notice.spec.ts adds the compact cookie notice (position, links, answers kept).
    # BUILD-FLOFI-DEFI-INTELLIGENCE-001 (intentional change): quiet-loading.spec.ts records every text drawn while a page loads (owner request of 2026-12-23).
    "default-product": (["brand-ux-001.spec.ts","base-observation.spec.ts","build-roundtrip.spec.ts","build009.spec.ts","across.spec.ts","canvas-keyboard.spec.ts","canvas-ux.spec.ts","contextual-proposals.spec.ts","cross-chain-liquidity-recovery.spec.ts","cross-chain-liquidity.spec.ts","execution-capabilities.spec.ts","interface-honesty.spec.ts","mock-artifact-chain.spec.ts","network-isolation.spec.ts","public-testnet.spec.ts","robinhood-network.spec.ts","swap-authoring.spec.ts","visual-shell.spec.ts","credentials.spec.ts","build-fix-ux.spec.ts","beta-ui.spec.ts","site.spec.ts","build-entry.spec.ts","privacy-notice.spec.ts","editor-redesign.spec.ts","portfolio-ux004.spec.ts","dashboard-productization.spec.ts","dashboard-theme-states.spec.ts","dashboard-run-details.spec.ts","simulate-canvas-controls.spec.ts","editor-layout-hotfix.spec.ts","editor-header-new-workflow.spec.ts","ux-polish-004.spec.ts","chat-message-wrapping.spec.ts","amount-shortcuts.spec.ts","cookie-notice.spec.ts","quiet-loading.spec.ts"], {}),
    # BUILD-FLOFI-UX-REFINEMENT-HISTORY-001 (intentional change): simulate-panel-disclosure.spec.ts adds the regression of the main 0ea35d5 post-merge red.
    "review-execute-recovery-components": (["simulate-review-acceptance.spec.ts","execute-product-workspace.spec.ts","execute-workflow.spec.ts","chat-review-overflow.spec.ts","simulate-panel-disclosure.spec.ts"], {}),
    "solana-transfer-ux": (["--config", "playwright.transfer-ux.config.ts"], {}),
    "approve-authorize-journeys": (["approve-authorize-journeys.spec.ts"], {"GRYLOO_MCP_E2E":"EMBEDDED_LOOPBACK_ONLY","GRYLOO_CLOUD_RUNTIME_E2E":"EMBEDDED_LOOPBACK_ONLY","FLOFI_SWAP_READ_E2E":"MOCKED_LOOPBACK_ONLY","FLOFI_SWAP_EXECUTION_E2E":"MOCKED_LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    "workflow-acceptance": (["acceptance-workflows.spec.ts"], {"GRYLOO_CLOUD_RUNTIME_E2E":"EMBEDDED_LOOPBACK_ONLY","GRYLOO_ROUTER_TESTNET_E2E":"MOCKED_LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    "swap-read-acceptance": (["acceptance-swap-read.spec.ts"], {"GRYLOO_CLOUD_RUNTIME_E2E":"EMBEDDED_LOOPBACK_ONLY","FLOFI_SWAP_READ_E2E":"MOCKED_LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    "execution-continuity": (["execution-continuity.spec.ts","workflow-ux-execution.spec.ts","conversational-workflow.spec.ts","chat-sequence.spec.ts","chat-assistant.spec.ts","locale-journey.spec.ts"], {"GRYLOO_CLOUD_RUNTIME_E2E":"EMBEDDED_LOOPBACK_ONLY","FLOFI_SWAP_READ_E2E":"MOCKED_LOOPBACK_ONLY","FLOFI_SWAP_EXECUTION_E2E":"MOCKED_LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    # BUILD-FLOFI-AUTOMATION-SOLANA-003 (intentional change): scheduled-payments.spec.ts adds the journey of scheduled Solana payments.
    # BUILD-FLOFI-UX-POLISH-001 (intentional change): responsive-sections.spec.ts adds the overflow/clipping regression of every V2 section.
    "automations": (["e2e/automations.spec.ts","e2e/responsive-sections.spec.ts","e2e/scheduled-payments.spec.ts"], {"GRYLOO_CLOUD_RUNTIME_E2E":"EMBEDDED_LOOPBACK_ONLY","FLOFI_SWAP_READ_E2E":"MOCKED_LOOPBACK_ONLY","GRYLOO_AUTOMATION_E2E":"FIXTURE_LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    "canvas-automation-ux": (["canvas-automation-ux.spec.ts","canvas-cta.spec.ts"], {"GRYLOO_SUPPLY_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "chat-automations": (["copilot-automations.spec.ts"], {"FLOFI_COPILOT":"replay","GRYLOO_CLOUD_RUNTIME_E2E":"EMBEDDED_LOOPBACK_ONLY","FLOFI_SWAP_READ_E2E":"MOCKED_LOOPBACK_ONLY","GRYLOO_AUTOMATION_E2E":"FIXTURE_LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    # BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (intentional change): workflow runs stay on so the harness issues the per-run
    # session secret that seals the Privy account session of the automation-wallet journey.
    "delegated-execution": (["e2e/delegated-execution.spec.ts"], {"FLOFI_COPILOT":"replay","GRYLOO_CLOUD_RUNTIME_E2E":"EMBEDDED_LOOPBACK_ONLY","FLOFI_SWAP_READ_E2E":"MOCKED_LOOPBACK_ONLY","GRYLOO_AUTOMATION_E2E":"FIXTURE_LOOPBACK_ONLY","GRYLOO_DELEGATION_E2E":"MOCKED_LOOPBACK_ONLY","FLOFI_WORKFLOW_RUNS":"enabled","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    "supply-provenance": (["release-provenance.spec.ts"], {"GRYLOO_SUPPLY_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "unsafe-lending-simulations": (["borrow.spec.ts","repay.spec.ts","--grep","read-only simulation blocks unsafe Borrow before Review|insufficient debt blocks read-only simulation"], {"GRYLOO_SUPPLY_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "copilot": (["copilot.spec.ts","copilot-conversation.spec.ts"], {"FLOFI_COPILOT":"replay","GRYLOO_SUPPLY_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "copilot-learning": (["copilot-learning-memory.spec.ts"], {"FLOFI_COPILOT":"replay","FLOFI_LEARNING_E2E":"LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    "copilot-solana": (["copilot-solana.spec.ts"], {"FLOFI_COPILOT":"replay","GRYLOO_SOLANA_DEVNET_E2E":"MOCKED_LOOPBACK_ONLY"}),
    # CG-009 (intentional change): CoinGecko Market Intelligence in the chat on the MOCKED CoinGecko loopback (discovery, research, comparison, a
    # discovered token through the Jupiter simulate boundary, the wallet's portfolio), and Market Monitoring on the Automations harness.
    "market-intelligence": (["market-intelligence.spec.ts"], {"FLOFI_COPILOT":"replay","FLOFI_MARKET_E2E":"MOCKED_LOOPBACK_ONLY","GRYLOO_JUPITER_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "market-monitoring": (["market-monitoring.spec.ts"], {"FLOFI_COPILOT":"replay","FLOFI_MARKET_E2E":"MOCKED_LOOPBACK_ONLY","GRYLOO_CLOUD_RUNTIME_E2E":"EMBEDDED_LOOPBACK_ONLY","FLOFI_SWAP_READ_E2E":"MOCKED_LOOPBACK_ONLY","GRYLOO_AUTOMATION_E2E":"FIXTURE_LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    # BUILD-P1 pool conversational reliability (intentional change): the multi-turn liquidity range dialogue in the public Mainnet-only product.
    "copilot-pool-dialogue": (["copilot-pool-dialogue.spec.ts"], {"FLOFI_COPILOT":"replay","GRYLOO_SOLANA_DEVNET_E2E":"MOCKED_LOOPBACK_ONLY","FLOFI_E2E_NETWORK_SCOPE":"PUBLIC_MAINNET"}),
    # BUILD-FLOFI-MAINNET-PRODUCT-001 (intentional change): this profile now certifies the public Mainnet-only product as deployed.
    "solana-mainnet-network": (["solana-mainnet-network.spec.ts"], {"GRYLOO_SOLANA_DEVNET_E2E":"MOCKED_LOOPBACK_ONLY","FLOFI_E2E_NETWORK_SCOPE":"PUBLIC_MAINNET"}),
    "canvas-corrections": (["canvas-corrections.spec.ts"], {}),
    # HOTFIX-PHANTOM-LIGHTHOUSE-001 (intentional change): the profile also certifies verified Phantom Lighthouse protections end to end.
    "solana-wallet-refusal": (["solana-swap-liquidity-composition.spec.ts","--grep","a wallet that changes the reviewed swap|a Phantom-like wallet signs the exact reviewed swap|a Phantom wallet with Lighthouse protections|a reconciled swap continues to its Orca position"], {"GRYLOO_SOLANA_DEVNET_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "lending-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"lending","GRYLOO_LENDING_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "jupiter-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"jupiter","GRYLOO_JUPITER_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "devnet-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"solana-devnet","GRYLOO_SOLANA_DEVNET_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "orca-liquidity-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"solana-liquidity","GRYLOO_SOLANA_DEVNET_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "solana-composition-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"solana-composition","GRYLOO_SOLANA_DEVNET_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "transfer-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"transfer","GRYLOO_ROBINHOOD_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "robinhood-mainnet-authoring": (["robinhood-stocks.spec.ts"], {"GRYLOO_ROBINHOOD_MAINNET_E2E":"MOCKED_LOOPBACK_ONLY","FLOFI_COPILOT":"replay"}),
    "arbitrum-authoring-certification": (["--config","playwright.arbitrum-authoring.config.ts"], {}),
    "workflow-ux-authoring": (["--config","playwright.workflow-ux.config.ts"], {}),
    # BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (intentional change): the same profile also certifies the Batch Payment card.
    "canvas-workflow-ux": (["--config","playwright.canvas-workflow-ux.config.ts","canvas-workflow-ux.spec.ts","batch-payment-card.spec.ts"], {}),
    # BUILD AAVE-V3-CARD-CATALOG-FIX-001 (intentional change): the same harness profile also certifies the lending card's Aave reserve catalog.
    "base-mainnet-authoring": (["base-mainnet-authoring.spec.ts","base-mainnet-lending-catalog.spec.ts"], {"GRYLOO_BASE_MAINNET_E2E":"MOCKED_LOOPBACK_ONLY","FLOFI_COPILOT":"replay"}),
    "uniswap-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"uniswap","GRYLOO_UNISWAP_LIQUIDITY_E2E":"MOCKED_LOOPBACK_ONLY"}),
    # BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (intentional change): the Uniswap multi-approval continuation after a Review expiry, through the chat.
    "uniswap-continuation": (["uniswap-liquidity-continuation.spec.ts"], {"GRYLOO_UNISWAP_LIQUIDITY_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "router-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"router","GRYLOO_ROUTER_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "journey-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"journey","GRYLOO_ROUTER_TESTNET_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "admin-console": (["admin-console.spec.ts", "admin-login-layout.spec.ts"], {"FLOFI_ADMIN_E2E":"LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    "cloud-provenance": (["release-financial-provenance.spec.ts"], {"FLOFI_RELEASE_PROVENANCE_PROFILE":"cloud","GRYLOO_CLOUD_RUNTIME_E2E":"EMBEDDED_LOOPBACK_ONLY","TEST_DATABASE_URL":"<TEST_DATABASE_URL>"}),
    "synthetic-fork-provenance": (["release-fork-provenance.spec.ts"], {"GRYLOO_MODE_A_E2E":"synthetic"}),
    "cow-loopback": (["cow-intent.spec.ts","cow-recovery.spec.ts"], {"GRYLOO_COW":"loopback"}),
    "card-provider-loopback": (["card-provider.spec.ts"], {"GRYLOO_CARD_E2E":"MOCKED_LOOPBACK_ONLY"}),
    "composition-provenance": (["release-composition-provenance.spec.ts"], {}),
}
# main ran these as separate Playwright commands after the product phase; they are profiles of the same runner now.
MAIN_SEPARATE_SUITES = {
    'mcp-routes-oauth-disabled': (['mcp-route-presentation.spec.ts'], {}),
    'developer-journey': (['developer-journey.spec.ts'], {'FLOFI_E2E_DEVELOPER_CONSOLE': '1', 'GRYLOO_MCP_E2E': 'EMBEDDED_LOOPBACK_ONLY', 'TEST_DATABASE_URL': '<TEST_DATABASE_URL>'}),
    'mcp-in-chat': (['mcp-in-chat.spec.ts', 'mcp-route-presentation.spec.ts', '--grep-invert', 'embedded wallet proof'], {'GRYLOO_MCP_E2E': 'EMBEDDED_LOOPBACK_ONLY', 'FLOFI_MCP_OAUTH_ACCESS': 'open', 'TEST_DATABASE_URL': '<TEST_DATABASE_URL>'}),
    'mcp-embedded-signing': (['mcp-in-chat.spec.ts', '--grep', 'embedded wallet proof'], {'GRYLOO_MCP_E2E': 'EMBEDDED_LOOPBACK_ONLY', 'FLOFI_MCP_OAUTH_ACCESS': 'open', 'TEST_DATABASE_URL': '<TEST_DATABASE_URL>'}),
    'channel-signing': (['channel-signing.spec.ts'], {'GRYLOO_MCP_E2E': 'EMBEDDED_LOOPBACK_ONLY', 'TEST_DATABASE_URL': '<TEST_DATABASE_URL>'}),
    'channel-approve': (['whatsapp-approve.spec.ts', 'telegram-approve.spec.ts'], {'GRYLOO_MCP_E2E': 'EMBEDDED_LOOPBACK_ONLY',
                        'GRYLOO_CHANNEL_E2E': 'FIXTURE_LOOPBACK_ONLY', 'TEST_DATABASE_URL': '<TEST_DATABASE_URL>'}),
}
# BUILD-FLOFI-CI-ARCHITECTURE-002 (intentional change): these two profiles of main run as parts, each its own profile with the same harness
# settings, so CI can place them in different browser jobs. Together the parts run exactly the former spec list, each spec once, in its order.
SPLIT_PROFILES = {'default-product': ['default-product-1', 'default-product-2', 'default-product-v2'],
                  'execution-continuity': ['execution-continuity-1', 'execution-continuity-2', 'execution-continuity-3']}
# BUILD-FLOFI-ENGINEERING-EFFICIENCY-002 (intentional change): customer journeys run on V2. A test tagged @rollback asserts the previous shell's
# own presentation: the V2 profile of its spec leaves it out and one rollback profile runs exactly the tagged tests of that spec.
V2_ONLY, ROLLBACK_ONLY = ['--grep-invert', '@rollback'], ['--grep', '@rollback']
TAGGED_TEST = re.compile(r"(?<![\w.])test\((['`])(.*?)\1,\s*\{ tag: '@rollback' \}")
CRITICAL = ['copilot-learning', 'canvas-corrections', 'solana-wallet-refusal', 'supply-provenance', 'review-execute-recovery-components', 'solana-transfer-ux']


def browser_plan():
    return json.loads(subprocess.run([NODE, RUNNER, 'list'], cwd=ROOT, check=True, capture_output=True, text=True).stdout)


def without_tag(specs):
    return specs[:-2] if specs[-2:] in (V2_ONLY, ROLLBACK_ONLY) else specs


def spec_files(profile):
    """The spec files a profile runs: the ones it names, or its configuration's own list."""
    specs, app = without_tag(profile['specs']), ROOT / 'apps/reference-dapp'
    named = [spec.removeprefix('e2e/') for spec in specs if spec.endswith('.spec.ts')]
    if named or '--config' not in specs:
        return named
    match = re.search(r'testMatch: (\[[^\]]*\]|\'[^\']+\')', (app / specs[specs.index('--config') + 1]).read_text())
    return [Path(name).name for name in re.findall(r"'([^']+)'", match.group(1))]


def actions_steps():
    body = (ROOT / '.github/workflows/contracts.yml').read_text()
    return [(re.match(r'      - name: (.+)', step).group(1), step) for step in re.split(r'(?m)^(?=      - name: )', body)[1:]]


def run_body(text, indent):
    """The shell lines of a `run: |` / `command: |` block (or of the script it runs), without the YAML indentation."""
    match = re.search(r'(?m)^ +(?:run|command): \|\n((?:' + ' ' * indent + r'.*\n|\n)+)', text)
    if match:
        return [line[indent:] for line in match.group(1).rstrip('\n').split('\n')]
    script = re.search(r'(?m)^ +command: bash (\.circleci/scripts/[\w-]+\.sh)$', text)
    return (ROOT / script.group(1)).read_text().rstrip('\n').split('\n') if script else []


def circleci():
    """CircleCI jobs as {name: [(step name, step text, shell lines)]}, with reusable commands expanded in place."""
    body = (ROOT / '.circleci/config.yml').read_text()
    def blocks(section):
        text = body.split('\n' + section + ':\n', 1)[1]
        text = re.split(r'(?m)^\S', text, maxsplit=1)[0]
        return {match.group(1): match.group(2) for match in re.finditer(r'(?m)^  ([\w-]+):\n((?:   .*\n|\n)*)', text)}
    commands = blocks('commands')
    def steps(text, indent):
        result = []
        for step in re.split(r'(?m)^(?=' + ' ' * indent + '- )', text.split('steps:\n', 1)[1])[1:]:
            name = re.split(r'[:\n]', step.strip()[2:], maxsplit=1)[0].strip()  # a comment may follow a step's line
            if name in commands:
                result += steps(commands[name], 6)
            else:
                label = re.search(r'name: "([^"]+)"', step)
                result.append((label.group(1) if label else name, step, run_body(step, indent + 6)))
        return result
    return {name: steps(text, 6) for name, text in blocks('jobs').items()}, body


class SlowGitServer(http.server.ThreadingHTTPServer):
    """Git's own HTTP backend on loopback. The first `slow` downloads of file contents trickle below the checkout's minimum speed."""
    daemon_threads = True

    def __init__(self, root, slow):
        super().__init__(('127.0.0.1', 0), SlowGitHandler)
        self.root, self.slow, self.downloads, self.lock = root, slow, 0, threading.Lock()
        self.url = f'http://127.0.0.1:{self.server_port}/origin.git'


class SlowGitHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_):
        pass

    def answer(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        if self.headers.get('Content-Encoding') == 'gzip':
            body = gzip.decompress(body)
        path, _, query = self.path.partition('?')
        output = subprocess.run(['git', 'http-backend'], input=body, capture_output=True, check=True, env={
            **os.environ, 'GIT_PROJECT_ROOT': str(self.server.root), 'GIT_HTTP_EXPORT_ALL': '1', 'PATH_INFO': path, 'QUERY_STRING': query,
            'REQUEST_METHOD': self.command, 'CONTENT_TYPE': self.headers.get('Content-Type', ''), 'CONTENT_LENGTH': str(len(body)),
            'GIT_PROTOCOL': self.headers.get('Git-Protocol', ''), 'REMOTE_ADDR': '127.0.0.1'}).stdout
        head, _, content = output.partition(b'\r\n\r\n')
        slow = False
        if body.count(b'want ') > 5:  # the clone asks for one commit, the checkout for every file
            with self.server.lock:
                self.server.downloads += 1
                slow = self.server.downloads <= self.server.slow
        self.send_response(200)
        for line in head.decode().split('\r\n'):
            self.send_header(*line.split(': ', 1))
        self.send_header('Content-Length', str(len(content)))
        self.end_headers()
        try:
            for start in range(0, len(content), 200 if slow else len(content)):
                self.wfile.write(content[start:start + (200 if slow else len(content))])
                if slow:
                    time.sleep(0.1)
        except OSError:
            self.close_connection = True

    do_GET = do_POST = answer


class CheckoutDownload(unittest.TestCase):
    """The commands around CircleCI's checkout, run as written around the same Git operations, with only the repository and the seconds replaced."""

    @classmethod
    def setUpClass(cls):
        cls.jobs, cls.body = circleci()
        cls.scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.scratch.cleanup)
        cls.root = Path(cls.scratch.name)
        source = cls.root / 'source'
        source.mkdir()
        for index in range(20):
            (source / f'file-{index}').write_bytes(os.urandom(20000))
        git = ['git', '-C', str(source), '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false']
        for command in (['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-qm', 'test'], ['clone', '-q', '--bare', '.', str(cls.root / 'origin.git')]):
            subprocess.run([*git, *command], check=True)
        cls.revision = subprocess.run([*git, 'rev-parse', 'HEAD'], check=True, capture_output=True, text=True).stdout.strip()
        for key in ('uploadpack.allowFilter', 'uploadpack.allowAnySHA1InWant'):
            subprocess.run(['git', '-C', str(cls.root / 'origin.git'), 'config', key, 'true'], check=True)
        cls.before, cls.after = (next('\n'.join(lines) for name, _, lines in cls.jobs['certification-unit'] if name == label)
                                 for label in ("Bound the checkout's download", 'Verify the checked out revision'))

    def checkout(self, slow, revision=None, before=None):
        """(exit code of the checkout, result of the verification or None, downloads, the job's Git configuration afterwards)"""
        home = Path(tempfile.mkdtemp(dir=self.root))
        server = SlowGitServer(self.root, slow)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        env = {'PATH': os.environ['PATH'], 'HOME': str(home), 'GIT_CONFIG_NOSYSTEM': '1', 'CIRCLE_SHA1': revision or self.revision}
        def shell(text, cwd):
            text = text.replace('https://github.com/FloFi-xyz/FloFi.git', server.url).replace('/tmp/flofi-checkout-trace', str(home / 'trace'))
            return subprocess.run(['bash', '-c', text.replace('http.lowSpeedTime 30', 'http.lowSpeedTime 3')], cwd=cwd, env=env,
                                  capture_output=True, text=True, timeout=60)
        self.assertEqual(shell(before or self.before, home).returncode, 0)
        result = shell(f'git clone -q --filter=blob:none --no-checkout {server.url} work && cd work && git checkout -q -B main {self.revision}', home)
        verified = shell(self.after, home / 'work') if result.returncode == 0 else None
        config = home / '.gitconfig'
        return result.returncode, verified, server.downloads, config.read_text() if config.exists() else ''

    def test_an_ordinary_download_is_made_once_and_leaves_no_setting(self):
        code, verified, downloads, config = self.checkout(slow=0)
        self.assertEqual((code, downloads, verified.returncode), (0, 1, 0), verified.stderr)
        self.assertRegex(verified.stdout, r'\AFile download 1 from flofi-retry-1: exit 0 after \d+\.\d s\n\Z')
        self.assertNotRegex(config, r'retry|lowSpeed|eventTarget|configParams')

    def test_a_slow_download_is_dropped_and_made_again(self):
        code, verified, downloads, _ = self.checkout(slow=2)
        self.assertEqual((code, downloads, verified.returncode), (0, 3, 0), verified.stderr)
        self.assertEqual(re.findall(r'File download \d from (\S+): exit (\d+) ', verified.stdout), [('flofi-retry-1', '128'), ('flofi-retry-2', '128'), ('origin', '0')])

    def test_a_download_that_stays_slow_fails_the_checkout(self):
        code, verified, downloads, _ = self.checkout(slow=99)
        self.assertNotEqual(code, 0)
        self.assertEqual((verified, downloads), (None, 3))

    def test_a_checkout_that_does_not_read_the_limit_is_reported(self):
        for label, line in (('no limit', 'git config --global http.lowSpeedLimit 1048576'),
                            ('no record', 'git config --global trace2.eventTarget /tmp/flofi-checkout-trace')):
            with self.subTest(case=label):
                self.assertIn(line, self.before)
                code, verified, _, _ = self.checkout(slow=0, before=self.before.replace(line, 'true'))
                self.assertEqual((code, verified.returncode), (0, 0), verified.stderr)
                self.assertIn('WARNING: a file download did not read the limit, or none was recorded\n', verified.stdout)

    def test_another_revision_is_refused(self):
        code, verified, _, _ = self.checkout(slow=0, revision=OTHER_REVISION)
        self.assertEqual(code, 0)
        self.assertNotEqual(verified.returncode, 0)

    def test_every_partial_checkout_is_bounded_and_verified(self):
        # governance clones the full history in one request, which has no second download.
        for job, steps in self.jobs.items():
            if job != 'governance':
                with self.subTest(job=job):
                    self.assertEqual([name for name, _, _ in steps[:3]], ["Bound the checkout's download", 'checkout', 'Verify the checked out revision'])
        self.assertIn('git config --global http.lowSpeedLimit 1048576\n', self.body)
        self.assertIn('git config --global http.lowSpeedTime 30\n', self.body)


class BrowserPlan(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.plan = browser_plan()

    def test_every_main_suite_still_runs_with_the_same_specs_and_harness(self):
        profiles = self.plan['profiles']
        for name, (specs, settings) in {**MAIN_PROFILES, **MAIN_SEPARATE_SUITES}.items():
            with self.subTest(profile=name):
                if name in SPLIT_PROFILES:
                    self.assertNotIn(name, profiles)
                    parts = [profiles[part] for part in SPLIT_PROFILES[name]]
                    joined = [spec for part in parts for spec in without_tag(part['specs'])]
                    self.assertEqual(len(joined), len(set(joined)))
                    # Every former spec: once in these parts, or whole on the previous shell (each of its tests is tagged).
                    previous = {spec for rollback in self.plan['rollback'] for spec in spec_files(profiles[rollback])}
                    self.assertLessEqual(set(specs) - set(joined), previous)
                    self.assertEqual(sorted(joined), sorted(spec for spec in specs if spec in joined))
                    for part in parts:
                        self.assertEqual(part['settings'], settings)
                    continue
                self.assertIn(name, profiles)
                self.assertEqual(without_tag(profiles[name]['specs']), specs)
                self.assertEqual(profiles[name]['settings'], settings)
        planned = {name for names in SPLIT_PROFILES.values() for name in names} | set(MAIN_PROFILES) | set(MAIN_SEPARATE_SUITES)
        # Profiles added after main 65c929e are listed in their own builds; nothing of main disappears.
        self.assertFalse({name for name in planned if name not in SPLIT_PROFILES} - set(profiles))
        # The OAuth-disabled route presentation is a distinct mode of the same spec, not a duplicate run.
        self.assertNotIn('GRYLOO_MCP_E2E', profiles['mcp-routes-oauth-disabled']['settings'])

    def test_customer_journeys_run_on_v2_and_rollback_keeps_only_the_previous_shell(self):
        plan = self.plan
        self.assertEqual(plan['rollback'], ['rollback-default-product', 'rollback-pages', 'rollback-canvas-cta', 'rollback-canvas-tools',
                                            'rollback-owner-history', 'rollback-auth-wallets'])
        self.assertTrue((set(MAIN_PROFILES) - set(SPLIT_PROFILES)).isdisjoint(plan['rollback']))
        self.assertTrue({part for parts in SPLIT_PROFILES.values() for part in parts}.isdisjoint(plan['rollback']))
        # BUILD-FLOFI-PRODUCT-FIX-009 (P01): the last functional profile of the previous shell runs on V2, which restores a new visit's Canvas itself.
        visit = plan['profiles']['execution-continuity-new-visit']
        self.assertEqual(visit['settings'], plan['profiles']['execution-continuity-3']['settings'])
        self.assertEqual(visit['specs'], ['execution-continuity.spec.ts', 'visit-recovery.spec.ts', '--grep',
                                          'production regression: same MetaMask|lost second wallet response|new visit'])
        self.assertNotIn('ROLLBACK_SHELL', (ROOT / 'apps/reference-dapp/e2e/execution-continuity.spec.ts').read_text())

    def test_public_access_runs_once_with_the_wallet_harness(self):
        profiles = self.plan['profiles']
        spec = 'public-access.spec.ts'
        self.assertNotIn('flight', profiles)
        self.assertEqual([name for name, profile in profiles.items() if spec in spec_files(profile)], ['auth-wallets'])
        profile = profiles['auth-wallets']
        self.assertEqual(spec_files(profile), ['auth-wallets.spec.ts', spec])
        self.assertEqual(profile['specs'][-2:], V2_ONLY)
        self.assertNotIn('FLOFI_E2E_NETWORK_SCOPE', profile['settings'])
        self.assertEqual(profile['settings']['FLOFI_E2E_PUBLIC_ACCESS'], 'MOCKED_LOOPBACK_ONLY')
        for name in ('auth-wallets-public', 'rollback-auth-wallets'):
            self.assertEqual(spec_files(profiles[name]), ['auth-wallets.spec.ts'])

    def test_the_agent_chat_runs_once_on_loopback_without_a_copilot_of_its_own(self):
        # BUILD-FLOFI-AI-ORCHESTRATION-001: every other chat profile answers from committed replay recordings, so without this one nothing drives the chat with a model reading it.
        profiles = self.plan['profiles']
        self.assertEqual([name for name, profile in profiles.items() if 'chat-agent.spec.ts' in spec_files(profile)], ['chat-agent'])
        agent = profiles['chat-agent']
        self.assertEqual(agent['specs'], ['chat-agent.spec.ts'])
        self.assertEqual(agent['settings'], {'FLOFI_E2E_NETWORK_SCOPE': 'PUBLIC_MAINNET', 'GRYLOO_BASE_MAINNET_E2E': 'MOCKED_LOOPBACK_ONLY',
                                             'GRYLOO_CLOUD_RUNTIME_E2E': 'EMBEDDED_LOOPBACK_ONLY', 'GRYLOO_AUTOMATION_E2E': 'FIXTURE_LOOPBACK_ONLY',
                                             'FLOFI_SWAP_READ_E2E': 'MOCKED_LOOPBACK_ONLY', 'FLOFI_WORKFLOW_RUNS': 'enabled',
                                             'TEST_DATABASE_URL': '<TEST_DATABASE_URL>'})
        self.assertNotIn('chat-agent', self.plan['rollback'])
        # The model of this suite is written in the test process: neither the spec nor its fixtures name a provider, a key or a public address.
        for file in ('chat-agent.spec.ts', 'chat-agent-fixtures.ts'):
            text = (ROOT / 'apps/reference-dapp/e2e' / file).read_text()
            self.assertNotRegex(text, r'API_KEY|https://', file)

    def test_every_rollback_test_runs_once_and_never_on_v2(self):
        e2e, profiles = ROOT / 'apps/reference-dapp/e2e', self.plan['profiles']
        tagged = {path.name: [title for _, title in TAGGED_TEST.findall(path.read_text())] for path in e2e.rglob('*.spec.ts')
                  if '@rollback' in path.read_text()}
        self.assertTrue(tagged)
        owners = {}
        for name, profile in profiles.items():
            files, specs = spec_files(profile), profile['specs']
            with self.subTest(profile=name):
                if specs[-2:] == ROLLBACK_ONLY:
                    self.assertIn(name, self.plan['rollback'])
                    held = [file for file in files if tagged.get(file)]
                    # A spec named here without a tagged test would certify nothing (a configuration's own list may name others).
                    self.assertTrue(held if '--config' in specs else held == files, files)
                    for file in held:
                        owners.setdefault(file, []).append(name)
                    continue
                self.assertNotIn(name, self.plan['rollback'])
                held = [title for file in files for title in tagged.get(file, [])]
                if held and specs[-2:] != V2_ONLY:
                    # Only a profile that names its tests may leave the tag out, and none of its names selects a tagged test.
                    pattern = specs[specs.index('--grep') + 1]
                    self.assertFalse([title for title in held if re.search(pattern, title)])
                if specs[-2:] == V2_ONLY:
                    self.assertTrue(held)
        self.assertEqual({file: len(names) for file, names in owners.items()}, {file: 1 for file in tagged})
        # A spec no V2 profile runs must be tagged whole: an untagged test there would run nowhere.
        on_v2 = {file for profile in profiles.values() if profile['specs'][-2:] != ROLLBACK_ONLY for file in spec_files(profile)}
        for file in set(tagged) - on_v2:
            self.assertEqual(len(re.findall(r"(?<![\w.])test\((?=['\"`])", (e2e / file).read_text())), len(tagged[file]), file)
        # A tag this check cannot read (another quoting or layout) must not hide a test from it.
        for file, titles in tagged.items():
            self.assertEqual(len(titles), (e2e / file).read_text().count("tag: '@rollback'"), file)

    def test_each_profile_runs_exactly_once_in_every_ci_plan(self):
        plan = self.plan
        self.assertEqual(plan['product'], plan['critical'] + plan['extended'])
        self.assertEqual(plan['extended'], [name for shard in plan['shards'] for name in shard])
        self.assertEqual(len(plan['product']), len(set(plan['product'])))
        self.assertEqual(sorted(plan['product'] + plan['composition']), sorted(plan['profiles']))
        self.assertEqual(plan['composition'], ['composition-provenance'])

    def test_critical_regressions_run_first(self):
        self.assertEqual(self.plan['critical'], CRITICAL)
        self.assertEqual(self.plan['product'][:len(CRITICAL)], CRITICAL)
        specs = {spec for name in CRITICAL for spec in self.plan['profiles'][name]['specs']}
        for spec in ['copilot-learning-memory.spec.ts', 'canvas-corrections.spec.ts', 'solana-swap-liquidity-composition.spec.ts',
                     'release-provenance.spec.ts', 'simulate-review-acceptance.spec.ts', 'execute-product-workspace.spec.ts']:
            self.assertIn(spec, specs)

    def test_every_spec_filter_selects_exactly_one_file(self):
        # Playwright reads a CLI filter as a regular expression over the file path: a filter that also matches a newer
        # spec would silently run (or, with --grep, hide) more than the profile intends.
        app = ROOT / 'apps/reference-dapp'
        files = [str(path) for path in (app / 'e2e').rglob('*.spec.ts')]
        for name, profile in self.plan['profiles'].items():
            args = profile['specs']
            for index, arg in enumerate(args):
                if arg.startswith('--'):
                    continue
                if index and args[index - 1] == '--config':
                    self.assertTrue((app / arg).is_file(), arg)
                elif not index or args[index - 1] not in {'--grep', '--grep-invert'}:
                    with self.subTest(profile=name, filter=arg):
                        self.assertEqual(len([path for path in files if re.search(arg, path)]), 1)


class CiParity(unittest.TestCase):
    # Gates both CI systems run unconditionally (GitHub Actions in one job, CircleCI across the certification jobs).
    MANDATORY = ['python3 scripts/bootstrap-ci.py', 'pnpm install --frozen-lockfile --ignore-scripts', 'python3 scripts/dependency_security.py verify',
                 'pnpm audit --prod --audit-level low', 'pnpm typecheck', 'pnpm lint', 'pnpm exec eslint scripts/guarded-release-browser.mjs', 'pnpm build',
                 'python3 scripts/function_traces.py apps/reference-dapp', 'python3 scripts/client_artifact_scan.py apps/reference-dapp',
                 'python3 scripts/cloak_bundle_check.py absent apps/reference-dapp', 'bash scripts/ci-cloak-bundle.sh production',
                 'bash scripts/ci-cloak-bundle.sh staging',
                 'source scripts/ci-build-sentinels.sh',
                 'pnpm schemas:check', 'python3 scripts/agent_guard.py check',
                 'python3 scripts/summarize-screenshot-diffs.py --self-test',
                 'python3 scripts/bootstrap-anvil.py "$RUNNER_TEMP/gryloo-anvil/foundry-v1.8.3"', 'pnpm test:anvil', 'pnpm test:fork --testTimeout=30000',
                 'node apps/reference-dapp/e2e/fork/offline-rehearsal.mjs > "$RUNNER_TEMP/build-003f-f1.json"',
                 'python3 scripts/bootstrap-playwright.py "$BUILD002_BROWSER_CACHE"', 'node scripts/guarded-release-browser.mjs critical',
                 'node scripts/guarded-release-browser.mjs composition', 'node apps/reference-dapp/e2e/fork/composition-harness.mjs serve > "$RUNNER_TEMP/gryloo-b007-harness.log" 2>&1 &',
                 'bash scripts/ci-sbom.sh']
    # The two Vitest suites: one run in GitHub Actions, two shards on CircleCI whose reports the fan-in verifies together.
    SHARDED = {'certification-unit': ('pnpm test', '', 'unit'), 'certification-checks': ('pnpm test:postgres', '--stage postgres ', 'postgres')}
    CONDITIONAL = {'Summarize screenshot differences after a browser failure', 'CI timing summary after failure', 'CI timing summary after success'}

    @classmethod
    def setUpClass(cls):
        cls.plan = browser_plan()
        cls.jobs, cls.circle = circleci()
        cls.actions = actions_steps()
        cls.certification = {name: steps for name, steps in cls.jobs.items() if name.startswith('certification-')}

    def circle_lines(self):
        return [(job, name, step, lines) for job, steps in self.certification.items() for name, step, lines in steps]

    def test_mandatory_gates_run_unconditionally_in_both_systems(self):
        for command in self.MANDATORY:
            with self.subTest(command=command):
                actions = [step for _, step in self.actions if command in run_body(step, 10)]
                self.assertEqual(len(actions), 1)
                self.assertNotRegex(actions[0], r'(?m)^\s*(if|continue-on-error):')
                circle = [(job, step, lines) for job, _, step, lines in self.circle_lines() if command in lines]
                self.assertTrue(circle)
                for job, step, lines in circle:
                    self.assertNotIn('when:', step)
                    self.assertEqual(lines[0] if lines[0] != '#!/usr/bin/env bash' else lines[3], 'set -euo pipefail')
                    self.assertFalse([line for line in lines if command in line and re.search(r'\|\|\s*(true|exit 0)', line)])
                    self.assertNotIn('set +e', lines)
        self.assertEqual(len([1 for _, _, _, lines in self.circle_lines() if 'node scripts/guarded-release-browser.mjs critical' in lines]), 1)

    def test_vitest_suites_run_whole_in_actions_and_as_two_complete_shards_on_circleci(self):
        # The same command and required-suite verification in both systems. On CircleCI each of the job's two containers runs one of the two
        # shards, a different parallelism stops the job, and the fan-in needs both reports.
        fan_in = [line for _, _, lines in self.jobs['certification'] for line in lines]
        for job, (command, stage, name) in self.SHARDED.items():
            with self.subTest(job=job):
                reporters = command + ' --reporter=default --reporter=json --outputFile="$RUNNER_TEMP/'
                actions = [run_body(step, 10) for _, step in self.actions if f'{reporters}flofi-agent-{name}.json"' in run_body(step, 10)]
                self.assertEqual(len(actions), 1)
                self.assertIn(f'python3 scripts/agent_guard.py verify-results {stage}"$RUNNER_TEMP/flofi-agent-{name}.json"', actions[0])
                body = re.search(r'(?m)^  ' + job + r':\n((?:    .*\n)+)', self.circle).group(1)
                self.assertIn('\n    parallelism: 2\n', body)
                lines = next(lines for _, _, lines in self.jobs[job] if any(line.startswith(command + ' ') for line in lines))
                self.assertEqual(lines[0], 'set -euo pipefail')
                start = lines.index('shard="$((CIRCLE_NODE_INDEX + 1))"')
                self.assertEqual(lines[start + 1:start + 3], ['test "$CIRCLE_NODE_TOTAL" = 2',
                                 f'{reporters}flofi-ci-metrics/{name}/shard-$shard-of-2.json" --shard="$shard/2"'])
                self.assertIn(f'python3 scripts/agent_guard.py verify-results {stage}' + ' '.join(
                    f'--shard-report "$RUNNER_TEMP/flofi-ci-metrics/{name}/shard-{index}-of-2.json"' for index in (1, 2)), fan_in)
        self.assertEqual(self.circle.count('parallelism:'), len(self.SHARDED))

    def test_every_job_checks_the_revision_out_once(self):
        for job, steps in self.jobs.items():
            with self.subTest(job=job):
                self.assertEqual([step for step, _, _ in steps].count('checkout'), 1)

    def test_only_circleci_builds_leave_the_type_check_to_the_static_job(self):
        # `next build` repeats `pnpm typecheck`. CircleCI skips the copy; the job that runs the check is one the fan-in requires.
        self.assertEqual(self.circle.count('FLOFI_CI_TYPECHECK: certification-static\n'), 1)
        self.assertIn('pnpm typecheck', [line for _, _, lines in self.jobs['certification-static'] for line in lines])
        config = (ROOT / 'apps/reference-dapp/next.config.ts').read_text()
        self.assertEqual(config.count('ignoreBuildErrors'), 1)
        self.assertIn("...(process.env.FLOFI_CI_TYPECHECK === 'certification-static' && process.env.CIRCLECI === 'true' && !process.env.VERCEL"
                      " ? { typescript: { ignoreBuildErrors: true } } : {}),", config)
        self.assertTrue({'CIRCLECI', 'FLOFI_CI_TYPECHECK'} <= set(json.loads((ROOT / 'turbo.json').read_text())['globalEnv']))
        for path in ('.github/workflows/contracts.yml', 'scripts/gcp-ci-full.sh', 'deploy/vercel/build.sh'):
            self.assertNotIn('FLOFI_CI_TYPECHECK', (ROOT / path).read_text(), path)

    def test_only_circleci_builds_skip_the_build_cache_nobody_restores(self):
        config = (ROOT / 'apps/reference-dapp/next.config.ts').read_text()
        self.assertEqual(config.count('turbopackFileSystemCacheForBuild'), 1)
        self.assertIn("...(process.env.CIRCLECI === 'true' && !process.env.VERCEL ? { turbopackFileSystemCacheForBuild: false } : {})", config)
        # A build must never start from another one: no cache or artifact carries `.next/cache`.
        cached = [line for steps in self.jobs.values() for step, _, lines in steps if step in {'save_cache', 'restore_cache'} for line in lines]
        self.assertNotIn('.next', ' '.join(cached))
        self.assertIn('.next/cache', (ROOT / 'scripts/ci_build_artifact.py').read_text())

    def test_governance_checks_whitespace_over_every_commit_the_branch_adds(self):
        # CircleCI builds a branch push, where HEAD^1 HEAD is only the last commit: a whitespace error made earlier in
        # #173 passed the PR and failed main's merge commit. The branch is also checked from its merge base with main.
        lines = [line for _, _, lines in self.jobs['governance'] for line in lines]
        self.assertEqual(lines[0], 'set -euo pipefail')
        self.assertIn('git diff --check HEAD^1 HEAD', lines)
        fetch = lines.index('git fetch --no-tags origin main')
        self.assertEqual(lines[fetch + 1], 'git diff --check "$(git merge-base FETCH_HEAD HEAD)" HEAD')
        self.assertFalse([line for line in lines[fetch:] if re.search(r'\|\|\s*(true|exit 0)', line)])

    def test_extended_profiles_run_once_per_system(self):
        actions = [line for _, step in self.actions for line in run_body(step, 10) if line.startswith('node scripts/guarded-release-browser.mjs extended')]
        self.assertEqual(actions, ['node scripts/guarded-release-browser.mjs extended'])
        circle = sorted(line for _, _, _, lines in self.circle_lines() for line in lines if line.startswith('node scripts/guarded-release-browser.mjs extended'))
        total = len(self.plan['shards'])
        # Both sides sorted as text: with ten shards or more, `10/10` sorts before `2/10`. Same set, each exactly once.
        self.assertEqual(circle, sorted(f'node scripts/guarded-release-browser.mjs extended --shard {index}/{total}' for index in range(1, total + 1)))

    def test_circleci_scripts_are_exact_copies_of_the_actions_steps(self):
        steps = dict(self.actions)
        for script, name in [('ci-fork.sh', 'Offline compatibility gate and fork suite'), ('ci-composition.sh', 'Composition fork and browser suites')]:
            lines = (ROOT / '.circleci/scripts' / script).read_text().rstrip('\n').split('\n')
            self.assertEqual(lines[:4], ['#!/usr/bin/env bash', '# Exact CircleCI backup copy of the approved GitHub Actions certification command.',
                                         '# Keep aligned with .github/workflows/contracts.yml; fail closed on any error.', 'set -euo pipefail'])
            self.assertEqual(lines[3:], run_body(steps[name], 10), script)

    def test_certification_fans_in_every_parallel_job_and_verifies_the_ledger(self):
        workflow = self.circle.split('\nworkflows:\n', 1)[1]
        requires = {match.group(1): re.findall(r'(?m)^            - ([\w-]+)$', match.group(2) or '')
                    for match in re.finditer(r'(?m)^      - ([\w-]+)(?::\n((?:        .*\n)*))?', workflow)}
        browsers = [f'certification-browser-{index}' for index in range(1, len(self.plan['shards']) + 1)]
        self.assertEqual(set(requires), {'governance', 'certification', *self.certification})
        self.assertEqual(set(self.certification), {'certification-build', 'certification-static', 'certification-cloak-production',
                                                   'certification-cloak-staging', 'certification-checks', 'certification-unit',
                                                   'certification-supply-chain', *browsers})
        # BUILD-FLOFI-CI-ARCHITECTURE-002: the build starts with governance (when governance fails, only the build's own minutes are
        # spent); every other job waits for governance, and each browser job also for the build whose artifact it verifies.
        self.assertEqual(requires['certification-build'], [])
        for job in ('certification-static', 'certification-cloak-production', 'certification-cloak-staging', 'certification-checks',
                    'certification-unit', 'certification-supply-chain'):
            self.assertEqual(requires[job], ['governance'])
        for job in browsers:
            self.assertEqual(requires[job], ['governance', 'certification-build'])
        self.assertEqual(sorted(requires['certification']), sorted(self.certification))
        verify = [lines for _, _, lines in self.jobs['certification'] if 'python3 scripts/ci-observe.py verify' in lines]
        self.assertEqual([lines[:3] for lines in verify], [['set -euo pipefail', 'test "$(node --version)" = "v24.21.0"', 'python3 scripts/ci-observe.py verify']])
        self.assertTrue(all(line.startswith('python3 scripts/agent_guard.py verify-results ') for line in verify[0][3:]))
        self.assertIn('python3 scripts/ci-observe.py verify', [line for _, step in self.actions for line in run_body(step, 10)])
        for job, steps in self.certification.items():
            names = [name for name, _, _ in steps]
            self.assertIn('persist_to_workspace', names, job)
            self.assertNotIn('when: always', ''.join(step for _, step, _ in steps))
            for name, step, _ in steps:
                if 'when:' in step:
                    self.assertIn(name, self.CONDITIONAL, job)

    def test_m_one_canonical_sbom_validator_in_every_ci_provider(self):
        callers = {'.github/workflows/contracts.yml': (ROOT / '.github/workflows/contracts.yml').read_text(),
                   '.circleci/config.yml': self.circle, 'scripts/gcp-ci-full.sh': (ROOT / 'scripts/gcp-ci-full.sh').read_text()}
        for path, body in callers.items():
            with self.subTest(provider=path):
                self.assertEqual(body.count('bash scripts/ci-sbom.sh'), 1, path)
                # No provider keeps its own copy of the CycloneDX checks or a fixed component count.
                self.assertNotIn('bomFormat', body)
                self.assertNotIn('pnpm sbom', body)
                self.assertNotRegex(body, r'\b505\b|\b263\b')
        self.assertFalse((ROOT / '.circleci/scripts/ci-sbom.sh').exists())
        script = (ROOT / 'scripts/ci-sbom.sh').read_text().splitlines()
        self.assertEqual(script[3], 'set -euo pipefail')
        self.assertIn('pnpm sbom --sbom-format cyclonedx --sbom-spec-version 1.6 --lockfile-only --out "$flofi_sbom"', script)
        self.assertIn('python3 scripts/sbom_verify.py "$flofi_sbom" "$RUNNER_TEMP/flofi-dependency-evidence.json"', script)
        actions = [name for name, step in self.actions]
        self.assertLess(actions.index('Dependency security policy (integrity, registry signatures, advisories, licenses, supply-chain risk)'),
                        actions.index('Validate and remove ephemeral CycloneDX 1.6 SBOM'))
        # BUILD-FLOFI-CI-ARCHITECTURE-002: the supply-chain gates run in their own job, so an upstream advisory never hides other results.
        supply = [name for name, _, _ in self.jobs['certification-supply-chain']]
        self.assertLess(supply.index('Dependency security policy (integrity, registry signatures, advisories, licenses, supply-chain risk)'),
                        supply.index('Validate and remove ephemeral CycloneDX 1.6 SBOM'))
        self.assertLess(supply.index('Frozen install without lifecycle scripts'),
                        supply.index('Dependency security policy (integrity, registry signatures, advisories, licenses, supply-chain risk)'))
        for source in ('scripts/bootstrap-ci.py', 'scripts/sbom_verify.py', 'scripts/dependency_security.py'):
            self.assertNotRegex((ROOT / source).read_text(), r'(?m)^[A-Z_]*COUNT\s*=\s*\d{3}|hexdigest\(\) != "[0-9a-f]{64}"', source)

    def test_p_caches_hold_only_digest_verified_raw_archives(self):
        saves = re.findall(r'(?m)^      - save_cache:\n          key: (.+)\n          paths:\n((?:            - .+\n)+)', self.circle)
        tools = ['ci', 'anvil', 'playwright']
        self.assertEqual(len(saves), len(tools))
        for tool, (key, paths) in zip(tools, saves):
            self.assertEqual(paths.strip().splitlines(), ['- /tmp/flofi-ci/archives/' + tool])
            self.assertIn('linux-x64-' + tool + '-{{ .Branch }}-', key)
            for script in ('bootstrap-' + tool + '.py', 'ci_archive_cache.py'):
                self.assertIn('{{ checksum "scripts/' + script + '" }}', key)
            self.assertIn('export FLOFI_CI_ARCHIVE_CACHE="$FLOFI_CI_ARCHIVE_CACHE/' + tool + '"', self.circle)
        for path in ('.node-version', 'package.json', 'pnpm-lock.yaml'):
            self.assertIn('{{ checksum "' + path + '" }}', saves[0][0])
        for script in ('bootstrap-ci.py', 'bootstrap-anvil.py', 'bootstrap-playwright.py'):
            self.assertIn('verified_archive(', (ROOT / 'scripts' / script).read_text(), script)
        restores = re.findall(r'(?m)^      - restore_cache:\n          keys:\n((?:            - .+\n)+)', self.circle)
        self.assertEqual([lines.strip() for lines in restores], ['- ' + key for key, _ in saves])  # one key each, no fallback key
        for job, steps in self.certification.items():
            restored = [step for name, step, _ in steps if name == 'restore_cache']
            for tool in tools:
                needed = tool == 'ci' or job.startswith('certification-browser-') or job in (
                    ('certification-cloak-production', 'certification-cloak-staging') if tool == 'playwright' else ('certification-static',))
                self.assertEqual(sum('linux-x64-' + tool + '-' in step for step in restored), int(needed), (job, tool))
        self.assertNotRegex(self.circle, r'node_modules|\.next/cache|\.turbo|pnpm-store')
        # The workspace carries each job's ledger records and, from certification-build only, this revision's build artifact
        # (scripts/ci_build_artifact.py: revision- and lockfile-bound, digest-verified); never a cache, a store or node_modules.
        persists = re.findall(r'(?m)^      - persist_to_workspace:\n          root: (.+)\n          paths:\n((?:            - .+\n)+)', self.circle)
        self.assertEqual(sorted((root, paths.split()) for root, paths in persists),
                         [('/tmp/flofi-ci', ['-', 'flofi-build']), ('/tmp/flofi-ci', ['-', 'flofi-ci-metrics'])])
        builders = [job for job, steps in self.jobs.items() for name, step, _ in steps if name == 'persist_to_workspace' and 'flofi-build' in step]
        self.assertEqual(builders, ['certification-build'])
        # A cache save that fails never leaves ledger records a rerun would persist a second time.
        for job, steps in self.jobs.items():
            names = [name for name, _, _ in steps]
            if 'save_cache' in names:
                self.assertLess(names.index('save_cache'), names.index('persist_to_workspace'), job)
        # The build starts beside governance, so it applies governance-lite itself before installing anything.
        build = [line for _, _, lines in self.jobs['certification-build'] for line in lines]
        self.assertLess(build.index('python3 scripts/governance_lite.py'), build.index('python3 scripts/bootstrap-ci.py'))
        self.assertLess(build.index('python3 scripts/governance_lite.py'), build.index('pnpm install --frozen-lockfile --ignore-scripts'))
        # Consumers attach the build beside their own records (no workspace layer is persisted twice); the fan-in sees every record.
        for job, steps in self.jobs.items():
            attaches = [step for name, step, _ in steps if name == 'attach_workspace']
            if job.startswith('certification-browser-'):
                self.assertEqual([re.search(r'at: (.+)', step).group(1) for step in attaches], ['/tmp/flofi-ci/upstream'], job)
                lines = [line for _, _, lines in steps for line in lines]
                self.assertLess(lines.index('python3 scripts/ci_build_artifact.py unpack /tmp/flofi-ci/upstream'),
                                next(index for index, line in enumerate(lines) if line.startswith('node scripts/guarded-release-browser.mjs')))
            elif job == 'certification':
                self.assertEqual([re.search(r'at: (.+)', step).group(1) for step in attaches], ['/tmp/flofi-ci'])
            else:
                self.assertFalse(attaches, job)

    def test_every_job_that_runs_vitest_suites_builds_the_workspace_packages_first(self):
        # The packages export only their built `dist` (gitignored). Typecheck builds it through turbo `^build`; a job without typecheck
        # (unit, and the PostgreSQL and fork job since BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002) must build it itself.
        build, typecheck = "pnpm exec turbo run build --filter='./packages/*'", 'pnpm typecheck'
        suites = ('pnpm test --reporter=default', 'pnpm test:postgres --reporter=default', 'pnpm test:fork ')
        seen = 0
        for job, steps in self.certification.items():
            lines = [line for _, step, body in steps for line in (body or [step.strip()])]
            first = next((index for index, line in enumerate(lines) if any(suite in line for suite in suites)), None)
            if first is None:
                continue
            seen += 1
            self.assertTrue(any(line in (build, typecheck) for line in lines[:first]), job)
        self.assertEqual(seen, 3)
        static = [line for _, _, body in self.jobs['certification-static'] for line in body]
        for command in ('pnpm typecheck', 'pnpm lint', 'pnpm exec eslint scripts/guarded-release-browser.mjs', 'pnpm schemas:check'):
            self.assertEqual(static.count(command), 1, command)
        checks = [line for _, _, body in self.jobs['certification-checks'] for line in body]
        for command in ('pnpm typecheck', 'pnpm lint', 'pnpm schemas:check'):
            self.assertNotIn(command, checks, command)

    def test_critical_browser_regressions_run_before_the_slow_suites(self):
        def position(command):
            return next(index for index, (_, step) in enumerate(self.actions) if command in run_body(step, 10))
        self.assertLess(position('pnpm build'), position('node scripts/guarded-release-browser.mjs critical'))
        for later in ['pnpm test --reporter=default --reporter=json --outputFile="$RUNNER_TEMP/flofi-agent-unit.json"',
                      'pnpm test:postgres --reporter=default --reporter=json --outputFile="$RUNNER_TEMP/flofi-agent-postgres.json"',
                      'pnpm test:fork --testTimeout=30000', 'node scripts/guarded-release-browser.mjs extended']:
            self.assertLess(position('node scripts/guarded-release-browser.mjs critical'), position(later), later)
        def runner_lines(job):
            return [line for _, _, lines in self.jobs[job] for line in lines if line.startswith('node scripts/guarded-release-browser.mjs')]
        total = len(self.plan['shards'])
        self.assertEqual(runner_lines('certification-browser-1'),
                         ['node scripts/guarded-release-browser.mjs critical', f'node scripts/guarded-release-browser.mjs extended --shard 1/{total}'])
        # BUILD-FLOFI-CI-ARCHITECTURE-002: each other browser job runs exactly its own shard (the last one then the composition step);
        # the build, checks and unit jobs run no browser profile.
        for index in range(2, total + 1):
            self.assertEqual(runner_lines(f'certification-browser-{index}'), [f'node scripts/guarded-release-browser.mjs extended --shard {index}/{total}']
                             + (['node scripts/guarded-release-browser.mjs composition'] if index == total else []))
        for job in [name for name in self.certification if not name.startswith('certification-browser-')]:
            self.assertEqual(runner_lines(job), [], job)

    def test_failure_artifacts_test_reports_and_timings_are_kept(self):
        for job in [name for name in self.certification if name.startswith('certification-browser-')]:
            names = [name for name, _, _ in self.jobs[job]]
            self.assertIn('store_test_results', names)
            self.assertIn('store_artifacts', names)
            self.assertIn('Summarize screenshot differences after a browser failure', names)
        self.assertIn('path: apps/reference-dapp/test-results/junit', self.circle)
        upload = dict(self.actions)['Upload browser failure artifacts (screenshots, error context, diagnostic traces, JUnit, profile timings)']
        for path in ['**/trace.zip', '**/test-failed-*.png', '**/*-diff.png', 'junit/*.xml', 'guarded-*.json']:
            self.assertIn('apps/reference-dapp/test-results/' + path, upload)
        runner = (ROOT / RUNNER).read_text()
        for marker in ["'--output', output, '--add-reporter', 'junit'", 'PLAYWRIGHT_JUNIT_OUTPUT_FILE: junit', "'--last-failed', '--last-failed-file', lastRun",
                       "'--trace', 'on'"]:
            self.assertIn(marker, runner)
        config = (ROOT / 'apps/reference-dapp/playwright.config.ts').read_text()
        self.assertIn("video: 'off', trace: 'off', screenshot: 'only-on-failure',", config)
        self.assertIn('retries: 0,', config)


FAKE_PNPM = r"""#!/usr/bin/env bash
# Stand-in for `pnpm --filter … exec playwright test …`: records the call, fails the configured spec.
printf '%s\t%s\n' "$*" "${PLAYWRIGHT_JUNIT_OUTPUT_FILE:-}" >> "$FAKE_LOG"
if [ -n "${FAKE_SURFACE_LOG:-}" ]; then printf '%s/%s/%s\n' "$FLOFI_APP_SURFACE" "$FLOFI_E2E_ROLLBACK" "${FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS:-}" >> "$FAKE_SURFACE_LOG"; fi
if [ -n "${FLOFI_CANDIDATE_BASELINES:-}" ]; then printf '%s\t%s\n' "$FLOFI_CANDIDATE_BASELINES" "$*" >> "$FAKE_LOG.candidates"; fi
out=""; prev=""
for arg in "$@"; do [ "$prev" = "--output" ] && out="$arg"; prev="$arg"; done
# Cloud orchestration also calls this double for non-browser commands without an output directory.
if [ -n "$out" ]; then
  if [ -e "$out" ]; then rm -rf -- "$out"; fi
  mkdir -p "$out"
fi
if [ -n "${FAKE_JUNIT:-}" ] && [ -n "${PLAYWRIGHT_JUNIT_OUTPUT_FILE:-}" ]; then
  mkdir -p "${PLAYWRIGHT_JUNIT_OUTPUT_FILE%/*}"; printf '%s' "$FAKE_JUNIT" > "$PLAYWRIGHT_JUNIT_OUTPUT_FILE"
fi
case " $* " in *" --last-failed "*) exit "${FAKE_RERUN_STATUS:-1}";; esac
for spec in "${FAKE_FAIL:-}" "${FAKE_FAIL_2:-}" "${FAKE_FAIL_3:-}" "${FAKE_FAIL_4:-}"; do
if [ -n "$spec" ] && [[ " $* " == *" $spec "* ]]; then
  tests='["t1"]'; [ -n "${FAKE_NO_TESTS:-}" ] && tests='[]'
  printf '{"status":"failed","failedTests":%s}\n' "$tests" > "$out/.last-run.json"
  if [ -n "${FAKE_VISUAL:-}" ]; then mkdir -p "$out/t1"; printf 'png' > "$out/t1/shot-diff.png"; fi
  exit "${FAKE_STATUS:-1}"
fi
done
exit 0
"""


class GuardedRunner(unittest.TestCase):
    """The real runner against a stand-in Playwright: failures keep their exit code and are never swallowed."""
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        (self.root / 'scripts').mkdir()
        for name in (RUNNER, 'scripts/ci-browser-timings.json', 'scripts/ci_supersede.py'):
            shutil.copy(ROOT / name, self.root / name)
        bin_dir = self.root / 'bin'
        bin_dir.mkdir()
        (bin_dir / 'pnpm').write_text(FAKE_PNPM)
        (bin_dir / 'pnpm').chmod(0o755)
        self.log = self.root / 'calls.log'
        self.env = {key: value for key, value in os.environ.items() if key != 'RUNNER_TEMP'}
        self.env.update(PATH=f"{bin_dir}:{os.environ['PATH']}", FAKE_LOG=str(self.log), RUNNER_TEMP=str(self.root / 'runner'))

    def run_phase(self, *args, **env):
        return subprocess.run([NODE, RUNNER, *args], cwd=self.root, env={**self.env, **env}, capture_output=True, text=True)

    def calls(self):
        return [line.split('\t') for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def report(self, label):
        return json.loads((self.root / 'runner/flofi-ci-metrics/browser' / (label + '.json')).read_text())

    def test_product_surface_does_not_inherit_rollback_or_handoff_policy(self):
        log = self.root / 'surfaces'
        for profile in ('product-v2', 'automations', 'chat-automations', 'auth-wallets-public', 'default-product-1', 'rollback-default-product'):
            result = self.run_phase('profile', profile, FAKE_SURFACE_LOG=str(log), FLOFI_APP_SURFACE='legacy',
                                    FLOFI_E2E_ROLLBACK='1', FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS='ethereum')
            self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(log.read_text().splitlines(), ['//base', '//', '//', '//', '//', '/1/'])

    def test_passing_phase_records_timings_junit_and_isolated_artifacts(self):
        result = self.run_phase('critical')
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls()
        self.assertEqual(len(calls), len(CRITICAL))
        results = self.root / 'apps/reference-dapp/test-results'
        for (args, junit), name in zip(calls, CRITICAL):
            self.assertIn(f'--output {results / name} --add-reporter junit', args)
            self.assertEqual(junit, str(results / 'junit' / (name + '.xml')))
        report = self.report('critical')
        self.assertEqual(report['status'], 'PASS')
        self.assertEqual([row['name'] for row in report['profiles']], CRITICAL)
        self.assertTrue(all(row['status'] == 'PASS' and row['seconds'] >= 0 for row in report['profiles']))
        self.assertIn('Guarded release critical: PASS (6 profiles)', result.stdout)
        self.assertEqual(json.loads((results / 'guarded-critical.json').read_text()), report)

    def test_ci_test_report_names_the_profile_and_keeps_failure_output(self):
        junit = ('<testsuites><testsuite name="a.spec.ts" tests="3">\n'
                 '<testcase name="passes" classname="a.spec.ts" time="1">\n<system-out>\n<![CDATA[server log]]>\n</system-out>\n</testcase>\n'
                 '<testcase name="fails" classname="a.spec.ts" time="1">\n<failure message="boom"/>\n<system-out>\n<![CDATA[evidence]]>\n</system-out>\n</testcase>\n'
                 '<testcase name="plain" classname="a.spec.ts" time="1"/>\n</testsuite></testsuites>')
        result = self.run_phase('profile', 'copilot-learning', FAKE_JUNIT=junit)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = (self.root / 'apps/reference-dapp/test-results/junit/copilot-learning.xml').read_text()
        self.assertIn('<testsuite name="copilot-learning › a.spec.ts"', report)
        self.assertEqual(report.count('classname="copilot-learning › a.spec.ts"'), 3)
        self.assertNotIn('server log', report)  # a passing case's output would make CircleCI list it as "system-out"
        self.assertIn('<failure message="boom"/>', report)
        self.assertIn('evidence', report)
        self.assertEqual(report.count('</testcase>'), 2)

    def test_failing_profile_keeps_its_exit_code_and_stops_the_phase(self):
        result = self.run_phase('critical', FAKE_FAIL='canvas-corrections.spec.ts', FAKE_STATUS='7', FAKE_RERUN_STATUS='0')
        self.assertEqual(result.returncode, 7)
        calls = [args for args, _ in self.calls()]
        self.assertEqual(len([args for args in calls if '--last-failed' not in args]), 2)  # later profiles never start
        rerun = [args for args in calls if '--last-failed' in args]
        self.assertEqual(len(rerun), 1)
        self.assertIn('--trace on', rerun[0])
        self.assertNotIn('--add-reporter junit', rerun[0])  # a diagnostic rerun never reaches the CI test report
        for text in ['Guarded release FAIL: profile canvas-corrections (critical), exit code 7.', 'Specs: canvas-corrections.spec.ts',
                     'Reproduce: node scripts/guarded-release-browser.mjs profile canvas-corrections',
                     'Not run (never counted as passes): solana-wallet-refusal, supply-provenance, review-execute-recovery-components, solana-transfer-ux',
                     'Diagnostic trace rerun passed: the failure is intermittent; the profile stays FAILED']:
            self.assertIn(text, result.stderr)
        report = self.report('critical')
        self.assertEqual(report['status'], 'FAIL')
        self.assertEqual([row['status'] for row in report['profiles']], ['PASS', 'FAIL', 'NOT_RUN', 'NOT_RUN', 'NOT_RUN', 'NOT_RUN'])
        self.assertEqual(report['profiles'][1]['diagnostic']['rerunExitCode'], 0)

    def test_screenshot_failure_renders_candidate_baselines_and_stays_failed(self):
        candidates = Path(str(self.log) + '.candidates')
        result = self.run_phase('profile', 'default-product-1', FAKE_FAIL='visual-shell.spec.ts', FAKE_VISUAL='1', FAKE_RERUN_STATUS='0',
                                FLOFI_CANDIDATE_BASELINES='/tmp/inherited-never-used')
        self.assertEqual(result.returncode, 1)
        calls = [args for args, _ in self.calls()]
        self.assertEqual(len(calls), 3)  # the certifying run, the trace rerun and the candidate render
        self.assertNotIn('--update-snapshots', calls[0] + calls[1])
        self.assertIn('--last-failed', calls[2])
        self.assertIn('--update-snapshots=all', calls[2])
        renders = [line.split('\t') for line in candidates.read_text().splitlines()]
        expected = str(self.root / 'apps/reference-dapp/test-results/default-product-1-candidate-baselines')
        self.assertEqual([(where, '--update-snapshots=all' in args) for where, args in renders], [(expected, True)])  # inherited value dropped
        row = self.report('profile-default-product-1')['profiles'][0]
        self.assertEqual(row['status'], 'FAIL')
        self.assertEqual(row['diagnostic']['candidateBaselines'], 'apps/reference-dapp/test-results/default-product-1-candidate-baselines')
        self.assertIn('Candidate baselines: every screenshot of the failed tests', result.stderr)
        # Without a screenshot difference, or with diagnostics off, nothing is rendered.
        candidates.unlink()
        self.assertEqual(self.run_phase('profile', 'default-product-1', FAKE_FAIL='visual-shell.spec.ts', FAKE_RERUN_STATUS='0').returncode, 1)
        self.assertEqual(self.run_phase('profile', 'default-product-1', FAKE_FAIL='visual-shell.spec.ts', FAKE_VISUAL='1',
                                        FLOFI_BROWSER_FAILURE_TRACE='off').returncode, 1)
        self.assertFalse(candidates.exists())
        config = (ROOT / 'apps/reference-dapp/playwright.config.ts').read_text()
        self.assertIn("...(candidateBaselines ? { snapshotPathTemplate: `${candidateBaselines}/{testFileDir}/{testFileName}-snapshots/{arg}"
                      "{-projectName}{-snapshotSuffix}{ext}` } : {}),", config)

    def test_failure_outside_a_test_and_disabled_trace_still_fail(self):
        result = self.run_phase('profile', 'copilot-learning', FAKE_FAIL='copilot-learning-memory.spec.ts', FAKE_NO_TESTS='1')
        self.assertEqual(result.returncode, 1)
        self.assertIn('no failed test was recorded', result.stderr)
        result = self.run_phase('profile', 'copilot-learning', FAKE_FAIL='copilot-learning-memory.spec.ts', FLOFI_BROWSER_FAILURE_TRACE='off')
        self.assertEqual(result.returncode, 1)
        self.assertFalse([args for args, _ in self.calls() if '--last-failed' in args])

    def test_collected_failures_run_every_profile_and_keep_original_failure(self):
        result = self.run_phase('critical', '--collect-failures', FAKE_FAIL='copilot-learning-memory.spec.ts',
                                FAKE_FAIL_2='canvas-corrections.spec.ts', FAKE_STATUS='7', FAKE_RERUN_STATUS='0')
        self.assertEqual(result.returncode, 7, result.stderr)
        calls = [args for args, _ in self.calls()]
        self.assertEqual(len([args for args in calls if '--last-failed' not in args]), len(CRITICAL))
        self.assertEqual(len([args for args in calls if '--last-failed' in args]), 2)
        report = self.report('critical')
        self.assertEqual(report['status'], 'FAIL')
        self.assertEqual([row['status'] for row in report['profiles']], ['FAIL', 'FAIL', 'PASS', 'PASS', 'PASS', 'PASS'])
        for row in report['profiles'][:2]:
            self.assertEqual(row['exitCode'], 7)
            self.assertEqual(row['diagnostic']['rerunExitCode'], 0)

    def test_collected_start_errors_are_failures_for_every_profile(self):
        result = self.run_phase('critical', '--collect-failures', PATH='/nonexistent', FLOFI_BROWSER_FAILURE_TRACE='off')
        self.assertEqual(result.returncode, 1)
        report = self.report('critical')
        self.assertEqual(report['status'], 'FAIL')
        self.assertEqual([row['status'] for row in report['profiles']], ['FAIL'] * len(CRITICAL))

    def test_missing_playwright_and_invalid_selections_fail_closed(self):
        result = self.run_phase('critical', PATH='/nonexistent')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.report('critical')['status'], 'FAIL')
        total = len(browser_plan()['shards'])
        for args in [[], ['product', 'extra'], ['extended', '--shard', f'{total + 1}/{total}'], ['extended', '--shard', f'0/{total}'],
                     ['extended', '--shard', f'1/{total + 1}'], ['extended', '--shard', '1/2'], ['profile', 'unknown'], ['all']]:
            with self.subTest(args=args):
                self.assertNotEqual(self.run_phase(*args).returncode, 0)
        self.assertFalse(self.calls())

    def test_a_plan_that_drops_or_repeats_a_profile_refuses_to_run(self):
        source = (self.root / RUNNER).read_text()
        for broken in [source.replace('const critical = [', "const critical = ['no-such-profile', ", 1),
                       source.replace('const critical = [', "const critical = ['copilot-learning', ", 1),
                       source.replace("  ['canvas-corrections', ['canvas-corrections.spec.ts'], {}],", "  ['canvas-corrections', ['canvas-corrections.spec.ts'], {}],\n  ['canvas-corrections', ['canvas-corrections.spec.ts'], {}],", 1)]:
            with self.subTest():
                self.assertNotEqual(broken, source)
                (self.root / RUNNER).write_text(broken)
                result = self.run_phase('list')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('Guarded browser plan must place every product profile exactly once', result.stderr)


class CertificationLedger(unittest.TestCase):
    """`ci-observe.py verify` (the CircleCI fan-in and the last Actions step) fails closed on any missing or failed suite."""
    observe = load_script('ci-observe')

    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.metrics = Path(scratch.name) / 'flofi-ci-metrics'
        (self.metrics / 'browser').mkdir(parents=True)
        self.env = patch.dict(os.environ, {'RUNNER_TEMP': scratch.name, 'FLOFI_CI_REVISION': REVISION})
        self.env.start()
        self.addCleanup(self.env.stop)
        for index, name in enumerate(self.observe.REQUIRED_STAGES):
            self.write(f'{index:032x}.json', {'name': name, 'job': 'certification-checks', 'revision': REVISION, 'start': index,
                                              'outcome': 'success', 'exit_code': 0, 'duration': 1.0})
        plan = browser_plan()
        self.profiles = plan['profiles']
        shards = [('critical', None, plan['critical']), *[('extended', f'{i}/{len(plan["shards"])}', names) for i, names in enumerate(plan['shards'], 1)],
                  ('composition', None, plan['composition'])]
        for phase, shard, names in shards:
            self.write_report(f'{phase}-{shard or "all"}'.replace('/', '-'), phase, shard, names)

    def write(self, name, record):
        (self.metrics / name).write_text(json.dumps(record))

    def write_report(self, label, phase, shard, names, status='PASS', revision=None):
        rows = [{'name': name, 'specs': self.profiles.get(name, {}).get('specs', []), 'status': status, 'seconds': 1.0, 'exitCode': 0} for name in names]
        (self.metrics / 'browser' / (label + '.json')).write_text(json.dumps({'kind': 'guarded-browser', 'phase': phase, 'shard': shard, 'label': label,
                                                                               'revision': revision or REVISION, 'status': status, 'profiles': rows}))

    def verify(self):
        with redirect_stdout(io.StringIO()) as output:
            return self.observe.verify(self.metrics), output.getvalue()

    def test_complete_ledger_passes(self):
        status, output = self.verify()
        self.assertEqual(status, 0, output)
        self.assertIn('Certification ledger: PASS', output)

    def test_success_labels_cannot_hide_nonzero_exits_invalid_timing_or_different_specs(self):
        for browser, changes in [(False, [{'exit_code': 1}, {'exit_code': False}, {'duration': None}, {'duration': -1}]),
                                (True, [{'exitCode': 1}, {'exitCode': None}, {'seconds': float('nan')}, {'specs': []}])]:
            path = next((self.metrics / 'browser' if browser else self.metrics).glob('*.json'))
            saved = path.read_text()
            for mutation in changes:
                with self.subTest(mutation=mutation):
                    record = json.loads(saved)
                    (record['profiles'][0] if browser else record).update(mutation)
                    path.write_text(json.dumps(record))
                    self.assertEqual(self.verify()[0], 1)
            path.write_text(saved)

    def test_missing_failed_or_incomplete_stage_fails(self):
        for mutation in ['missing', 'failure', 'incomplete', 'superseded', 'cancelled/interrupted']:
            with self.subTest(mutation=mutation):
                path = self.metrics / f'{9:032x}.json'
                saved = path.read_text()
                record = json.loads(saved)
                if mutation == 'missing':
                    path.unlink()
                elif mutation in ('failure', 'superseded', 'cancelled/interrupted'):
                    path.write_text(json.dumps({**record, 'outcome': mutation}))
                else:
                    path.write_text(json.dumps({key: value for key, value in record.items() if key != 'duration'} | {'outcome': 'incomplete'}))
                status, output = self.verify()
                self.assertEqual(status, 1)
                self.assertIn(record['name'], output)
                path.write_text(saved)

    def test_q_records_of_another_revision_never_certify_this_one(self):
        # A stage that passed for another commit (stale workspace, cached artifact) cannot stand in for this commit's run.
        path = self.metrics / f'{3:032x}.json'
        path.write_text(json.dumps({**json.loads(path.read_text()), 'revision': OTHER_REVISION}))
        status, output = self.verify()
        self.assertEqual(status, 1)
        self.assertIn('belongs to revision', output)
        self.assertIn('required stage never ran: ' + self.observe.REQUIRED_STAGES[3], output)

    def test_q_browser_report_of_another_revision_is_rejected(self):
        plan = browser_plan()
        total = len(plan['shards'])
        self.write_report(f'extended-1-{total}', 'extended', f'1/{total}', plan['shards'][0], revision=OTHER_REVISION)
        status, output = self.verify()
        self.assertEqual(status, 1)
        self.assertIn('extended browser profiles never ran', output)
        self.write_report(f'extended-1-{total}', 'extended', f'1/{total}', plan['shards'][0])
        self.assertEqual(self.verify()[0], 0)
        with patch.object(self.observe, 'revision', return_value='UNKNOWN'):
            status, output = self.verify()
        self.assertEqual(status, 1)  # an unknown revision never certifies
        self.assertIn('the certified revision is unknown', output)

    def test_stage_records_carry_the_revision(self):
        with tempfile.TemporaryDirectory() as scratch:
            env = {**os.environ, 'RUNNER_TEMP': scratch, 'FLOFI_CI_REVISION': OTHER_REVISION}
            subprocess.run(['bash', '-c', "set -euo pipefail\nsource scripts/ci-observe.sh 'stage'\ntrue"], cwd=ROOT, env=env, check=True,
                           capture_output=True)
            row = json.loads(next((Path(scratch) / 'flofi-ci-metrics').glob('*.json')).read_text())
            self.assertEqual(row['revision'], OTHER_REVISION)

    def test_missing_repeated_failed_or_unplanned_profiles_fail(self):
        plan = browser_plan()
        cases = {
            # Overwrite shard 2's real report (same label) without its first profile: a profile that never ran.
            'missing': lambda: self.write_report(f'extended-2-{len(plan["shards"])}', 'extended', f'2/{len(plan["shards"])}', plan['shards'][1][1:]),
            'repeated': lambda: self.write_report('extended-again', 'extended', None, plan['shards'][0][:1]),
            'failed': lambda: self.write_report('critical-all', 'critical', None, plan['critical'], status='FAIL'),
            'running': lambda: self.write_report('composition-all', 'composition', None, plan['composition'], status='RUNNING'),
            'unplanned': lambda: self.write_report('profile-copilot', 'profile', None, ['copilot']),
        }
        for mutation, apply in cases.items():
            with self.subTest(mutation=mutation):
                saved = {path: path.read_text() for path in (self.metrics / 'browser').glob('*.json')}
                apply()
                status, output = self.verify()
                self.assertEqual(status, 1, output)
                for path in (self.metrics / 'browser').glob('*.json'):
                    if path not in saved:
                        path.unlink()
                for path, text in saved.items():
                    path.write_text(text)


class BuildArtifact(unittest.TestCase):
    """BUILD-FLOFI-CI-ARCHITECTURE-002: one build per workflow; a consumer refuses any artifact that is not exactly this revision's."""
    artifact = load_script('ci_build_artifact')

    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        base = Path(scratch.name)
        self.builder, self.consumer, self.out = base / 'builder', base / 'consumer', base / 'workspace' / 'flofi-build'
        for root in (self.builder, self.consumer):
            (root / 'node_modules/.pnpm/pg/node_modules/pg').mkdir(parents=True)
            (root / 'pnpm-lock.yaml').write_text('lockfileVersion: 9.0\n')
        files = {'packages/a/dist/index.js': 'export {}\n', 'apps/web/.next/BUILD_ID': 'id\n', 'apps/web/.next/server/page.js': 'page\n',
                 'apps/web/.next/cache/webpack/huge.pack': 'compiler cache\n'}
        for name, text in files.items():
            (self.builder / name).parent.mkdir(parents=True, exist_ok=True)
            (self.builder / name).write_text(text)
        (self.builder / 'apps/web/.next/node_modules').mkdir()
        (self.builder / 'apps/web/.next/node_modules/pg-1').symlink_to('../../../../node_modules/.pnpm/pg/node_modules/pg')
        self.env = patch.dict(os.environ, {'FLOFI_CI_REVISION': REVISION})
        self.env.start()
        self.addCleanup(self.env.stop)
        with redirect_stdout(io.StringIO()):
            self.artifact.pack(self.builder, self.out)
        self.manifest = json.loads((self.out / 'manifest.json').read_text())

    def unpack(self):
        with redirect_stdout(io.StringIO()), patch('sys.stderr', new_callable=io.StringIO) as errors:
            return self.artifact.unpack(self.consumer, self.out.parent), errors.getvalue()

    def rewrite(self, add):
        """Replace the archive with one that also holds `add` (a TarInfo hook) and re-seal the manifest, as a forger would."""
        archive = self.out / 'build.tar'
        with tarfile.open(archive, 'a') as tar:
            add(tar)
        with tarfile.open(archive) as tar:
            members = len(tar.getmembers())
        self.manifest.update(sha256=hashlib.sha256(archive.read_bytes()).hexdigest(), members=members, bytes=archive.stat().st_size)
        (self.out / 'manifest.json').write_text(json.dumps(self.manifest))

    def test_inconsistent_output_manifest_is_refused_before_writing(self):
        for update, reason in [({'bytes': self.manifest['bytes'] + 1}, 'byte count'),
                               ({'roots': self.manifest['roots'] + ['packages/absent/dist']}, 'output root'),
                               ({'roots': self.manifest['roots'] * 2}, 'output root')]:
            with self.subTest(update=update):
                (self.out / 'manifest.json').write_text(json.dumps({**self.manifest, **update}))
                status, errors = self.unpack()
                self.assertEqual(status, 1)
                self.assertIn(reason, errors)
                self.assertFalse((self.consumer / 'packages').exists())

    def test_round_trip_extracts_only_runtime_outputs(self):
        self.assertEqual(self.manifest['revision'], REVISION)
        self.assertEqual(self.manifest['roots'], ['packages/a/dist', 'apps/web/.next'])
        status, errors = self.unpack()
        self.assertEqual(status, 0, errors)
        self.assertEqual((self.consumer / 'apps/web/.next/server/page.js').read_text(), 'page\n')
        self.assertEqual((self.consumer / 'packages/a/dist/index.js').read_text(), 'export {}\n')
        self.assertFalse((self.consumer / 'apps/web/.next/cache').exists())  # the compiler cache never travels
        self.assertTrue((self.consumer / 'apps/web/.next/node_modules/pg-1').resolve().samefile(self.consumer / 'node_modules/.pnpm/pg/node_modules/pg'))
        self.assertEqual(self.unpack()[0], 1)  # outputs already present: never mixed or overwritten

    def test_another_revision_lockfile_or_digest_is_refused_before_writing(self):
        with patch.dict(os.environ, {'FLOFI_CI_REVISION': OTHER_REVISION}):
            status, errors = self.unpack()
        self.assertEqual(status, 1)
        self.assertIn('is not this revision', errors)
        (self.consumer / 'pnpm-lock.yaml').write_text('lockfileVersion: 9.0\nchanged: true\n')
        status, errors = self.unpack()
        self.assertEqual(status, 1)
        self.assertIn('another pnpm-lock.yaml', errors)
        (self.consumer / 'pnpm-lock.yaml').write_text('lockfileVersion: 9.0\n')
        with open(self.out / 'build.tar', 'ab') as stream:
            stream.write(b'\0' * 512)
        status, errors = self.unpack()
        self.assertEqual(status, 1)
        self.assertIn('digest does not match', errors)
        self.assertFalse((self.consumer / 'apps').exists())
        self.assertFalse((self.consumer / 'packages').exists())

    def test_members_outside_build_outputs_or_escaping_links_are_refused(self):
        def outside(tar):
            data = b'#!/bin/sh\n'
            info = tarfile.TarInfo('scripts/governance_lite.py')
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        def escaping(tar):
            info = tarfile.TarInfo('packages/a/dist/secret')
            info.type, info.linkname = tarfile.SYMTYPE, '../../../../../etc/passwd'
            tar.addfile(info)
        for forge, message in [(outside, 'outside the build outputs'), (escaping, 'is not inside node_modules/')]:
            with self.subTest(message=message):
                self.setUp()
                self.rewrite(forge)
                status, errors = self.unpack()
                self.assertEqual(status, 1)
                self.assertIn(message, errors)
                self.assertFalse((self.consumer / 'scripts').exists())
                self.assertFalse((self.consumer / 'packages').exists())

    def test_writes_through_links_and_links_outside_node_modules_are_refused(self):
        def beneath(tar):
            data = b'forged\n'
            info = tarfile.TarInfo('apps/web/.next/node_modules/pg-1/index.js')
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        def chain(tar):
            first = tarfile.TarInfo('apps/web/.next/a')
            first.type, first.linkname = tarfile.SYMTYPE, '.'
            tar.addfile(first)
            second = tarfile.TarInfo('apps/web/.next/a/b')
            second.type, second.linkname = tarfile.SYMTYPE, '../../..'
            tar.addfile(second)
        def scripts(tar):
            info = tarfile.TarInfo('apps/web/.next/tools')
            info.type, info.linkname = tarfile.SYMTYPE, '../../../scripts'
            tar.addfile(info)
        def hardlink(tar):
            info = tarfile.TarInfo('packages/a/dist/copy.js')
            info.type, info.linkname = tarfile.LNKTYPE, 'packages/a/dist/index.js'
            tar.addfile(info)
        def compiler_cache(tar):
            data = b'cache\n'
            info = tarfile.TarInfo('apps/web/.next/cache/injected')
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        def noncanonical(tar):
            link = tarfile.TarInfo('apps/web/.next/./x')
            link.type, link.linkname = tarfile.SYMTYPE, '../../../node_modules/.pnpm/pg/node_modules/pg'
            tar.addfile(link)
            data = b'forged\n'
            info = tarfile.TarInfo('apps/web/.next/x/index.js')
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        def trailing_slash(tar):
            link = tarfile.TarInfo('apps/web/.next/y/')
            link.type, link.linkname = tarfile.SYMTYPE, '../../../../node_modules/.pnpm/pg/node_modules/pg'
            tar.addfile(link)
        cases = [(beneath, 'below a link of the archive'), (chain, 'is not inside node_modules/'), (scripts, 'is not inside node_modules/'),
                 (hardlink, 'unsupported member type'), (compiler_cache, 'outside the build outputs'), (noncanonical, 'not a canonical path'),
                 (trailing_slash, 'not a canonical path')]
        for forge, message in cases:
            with self.subTest(message=message, forge=forge.__name__):
                self.setUp()
                self.rewrite(forge)
                status, errors = self.unpack()
                self.assertEqual(status, 1)
                self.assertIn(message, errors)
                self.assertFalse((self.consumer / 'apps').exists())
                self.assertFalse((self.consumer / 'node_modules/.pnpm/pg/node_modules/pg/index.js').exists())

    def test_forged_roots_are_refused(self):
        for roots in (['scripts'], ['apps/./.next'], ['packages/../dist'], ['apps/web/.next/']):
            with self.subTest(roots=roots):
                self.manifest['roots'] = roots
                (self.out / 'manifest.json').write_text(json.dumps(self.manifest))
                status, errors = self.unpack()
                self.assertEqual(status, 1)
                self.assertIn('artifact roots are not build outputs', errors)

    def test_pack_refuses_hard_links_in_the_build_outputs(self):
        os.link(self.builder / 'packages/a/dist/index.js', self.builder / 'packages/a/dist/again.js')
        with redirect_stdout(io.StringIO()), self.assertRaises(SystemExit) as refused:
            self.artifact.pack(self.builder, self.out)
        self.assertIn('hard link', str(refused.exception))

    def test_pack_refuses_without_build_outputs_or_revision(self):
        with tempfile.TemporaryDirectory() as empty:
            (Path(empty) / 'pnpm-lock.yaml').write_text('')
            with self.assertRaises(SystemExit):
                self.artifact.pack(Path(empty), Path(empty) / 'out')


class SupersedeGuard(unittest.TestCase):
    """BUILD-FLOFI-CI-ARCHITECTURE-002: a revision a newer push superseded stops its own job and is never certified; main never stops."""
    guard = load_script('ci_supersede')
    observe = load_script('ci-observe')

    def check(self, read=lambda branch: OTHER_REVISION, now=lambda: 1000.0, **env):
        calls = []
        def reader(branch):
            calls.append(branch)
            return read(branch)
        base = {'FLOFI_CI_SUPERSEDE_CHECK': '1', 'CIRCLE_BRANCH': 'claude/feature', 'CIRCLE_SHA1': REVISION}
        with patch('sys.stderr', new_callable=io.StringIO):
            return self.guard.check({**base, **env}, now=now, read=reader), calls

    def test_only_a_moved_pull_request_branch_stops_the_job(self):
        self.assertEqual(self.check(), (75, ['claude/feature']))
        self.assertEqual(self.check(read=lambda branch: REVISION)[0], 0)
        self.assertEqual(self.check(read=lambda branch: None)[0], 0)  # unreadable or deleted branch: keep certifying
        for env in [{'FLOFI_CI_SUPERSEDE_CHECK': '0'}, {'CIRCLE_BRANCH': 'main'}, {'CIRCLE_BRANCH': ''}, {'CIRCLE_SHA1': 'abc'},
                    {'CIRCLE_BRANCH': 'pull/12'}, {'CIRCLE_PR_USERNAME': 'someone'}, {'CIRCLE_PR_REPONAME': 'FloFi'}]:  # forks: never
            with self.subTest(env=env):
                self.assertEqual(self.check(**env), (0, []))

    def test_remote_reads_are_throttled_per_job(self):
        with tempfile.TemporaryDirectory() as scratch:
            first = self.check(read=lambda branch: REVISION, RUNNER_TEMP=scratch)
            second = self.check(read=lambda branch: OTHER_REVISION, now=lambda: 1010.0, RUNNER_TEMP=scratch)
            third = self.check(now=lambda: 1100.0, RUNNER_TEMP=scratch)
        self.assertEqual(first, (0, ['claude/feature']))
        self.assertEqual(second, (0, []))  # within the interval: no remote read
        self.assertEqual(third, (75, ['claude/feature']))

    def fake_git(self, scratch, head):
        bin_dir = Path(scratch) / 'bin'
        bin_dir.mkdir()
        (bin_dir / 'git').write_text('#!/usr/bin/env bash\nif [ "$1" = ls-remote ]; then printf \'%s\\trefs/heads/%s\\n\' "' + head
                                     + '" "${CIRCLE_BRANCH}"; exit 0; fi\nexec /usr/bin/git "$@"\n')
        (bin_dir / 'git').chmod(0o755)
        return f"{bin_dir}:{os.environ['PATH']}"

    def test_a_superseded_stage_never_starts_and_the_ledger_refuses_it(self):
        for branch, expected in [('claude/feature', 75), ('main', 0)]:
            with self.subTest(branch=branch), tempfile.TemporaryDirectory() as scratch:
                env = {**os.environ, 'RUNNER_TEMP': scratch, 'FLOFI_CI_SUPERSEDE_CHECK': '1', 'CIRCLE_BRANCH': branch, 'CIRCLE_SHA1': REVISION,
                       'FLOFI_CI_REVISION': REVISION, 'PATH': self.fake_git(scratch, OTHER_REVISION)}
                result = subprocess.run(['bash', '-c', "set -euo pipefail\nsource scripts/ci-observe.sh 'Typecheck'\ntouch \"$RUNNER_TEMP/ran\""],
                                        cwd=ROOT, env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertEqual((Path(scratch) / 'ran').exists(), expected == 0)
                row = json.loads(next((Path(scratch) / 'flofi-ci-metrics').glob('*.json')).read_text())
                self.assertEqual(row['outcome'], 'superseded' if expected else 'success')
                if expected:
                    self.assertIn('SUPERSEDED: branch claude/feature', result.stderr)
                    with redirect_stdout(io.StringIO()) as output, patch.dict(os.environ, {'FLOFI_CI_REVISION': REVISION}):
                        self.assertEqual(self.observe.verify(Path(scratch) / 'flofi-ci-metrics'), 1)
                    self.assertIn("did not succeed: superseded", output.getvalue())


class SupersededBrowserRun(GuardedRunner):
    """The guarded runner stops between profiles for a superseded revision; the report is never a pass."""
    def setUp(self):
        super().setUp()
        bin_dir = self.root / 'bin'
        (bin_dir / 'git').write_text('#!/usr/bin/env bash\nif [ "$1" = ls-remote ]; then printf \'%s\\trefs/heads/%s\\n\' "$FAKE_HEAD" "$CIRCLE_BRANCH"; exit 0; fi\n'
                                     'exec /usr/bin/git "$@"\n')
        (bin_dir / 'git').chmod(0o755)
        # CircleCI sets CIRCLE_BRANCH for the governance job that runs these tests: the inherited GuardedRunner tests run as main
        # (guard enabled, never acting); the supersede tests below choose their branch.
        self.env.update(FLOFI_CI_SUPERSEDE_CHECK='1', FLOFI_CI_SUPERSEDE_INTERVAL='0', CIRCLE_SHA1=REVISION, FAKE_HEAD=OTHER_REVISION,
                        CIRCLE_BRANCH='main')

    def test_superseded_branch_stops_after_the_running_profile(self):
        result = self.run_phase('critical', CIRCLE_BRANCH='claude/feature')
        self.assertEqual(result.returncode, 75, result.stderr)
        report = self.report('critical')
        self.assertEqual(report['status'], 'SUPERSEDED')
        self.assertEqual([row['status'] for row in report['profiles']], ['PASS'] + ['NOT_RUN'] * (len(CRITICAL) - 1))
        self.assertEqual(len(self.calls()), 1)
        self.assertIn('SUPERSEDED before profile canvas-corrections', result.stderr)

    def test_main_and_an_unmoved_branch_run_every_profile(self):
        for branch, head in [('main', OTHER_REVISION), ('claude/feature', REVISION)]:
            with self.subTest(branch=branch):
                result = self.run_phase('critical', CIRCLE_BRANCH=branch, FAKE_HEAD=head)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.report('critical')['status'], 'PASS')



class ShardBalance(unittest.TestCase):
    """The browser shards are computed from measured seconds: complete, disjoint, deterministic and balanced."""
    def test_shards_partition_the_extended_profiles_for_every_browser_job(self):
        plan = browser_plan()
        self.assertEqual(plan, browser_plan())  # deterministic
        self.assertEqual(sorted(name for shard in plan['shards'] for name in shard), sorted(plan['extended']))
        self.assertEqual(len({name for shard in plan['shards'] for name in shard}), len(plan['extended']))
        jobs = [name for name in circleci()[0] if name.startswith('certification-browser-')]
        self.assertEqual(len(jobs), len(plan['shards']))
        seconds = plan['shardSeconds']
        self.assertLessEqual(max(seconds), 1.1 * sum(seconds) / len(seconds))  # within 10% of the mean on the committed measurements
        timings = json.loads((ROOT / 'scripts/ci-browser-timings.json').read_text())['profiles']
        median = sorted(timings.values())[len(timings) // 2]  # the runner's estimate for a profile without a measurement
        for shard in plan['shards']:  # shortest first, so fast financial boundaries report early
            self.assertEqual(shard, sorted(shard, key=lambda name: (timings.get(name, median), name)))

    def test_unmeasured_profiles_are_placed_and_invalid_timings_refuse(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            (root / 'scripts').mkdir()
            shutil.copy(ROOT / RUNNER, root / RUNNER)
            timings = json.loads((ROOT / 'scripts/ci-browser-timings.json').read_text())
            dropped = timings['profiles'].pop('automations')
            self.assertGreater(dropped, 0)
            (root / 'scripts/ci-browser-timings.json').write_text(json.dumps(timings))
            plan = json.loads(subprocess.run([NODE, RUNNER, 'list'], cwd=root, check=True, capture_output=True, text=True).stdout)
            self.assertEqual(sum(shard.count('automations') for shard in plan['shards']), 1)
            for broken in [{**timings, 'profiles': {**timings['profiles'], 'copilot': 0}}, {**timings, 'kind': 'other'}, {**timings, 'profiles': {}},
                           {key: value for key, value in timings.items() if key != 'fixedShardSeconds'}]:
                (root / 'scripts/ci-browser-timings.json').write_text(json.dumps(broken))
                result = subprocess.run([NODE, RUNNER, 'list'], cwd=root, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)


class TimingsRefresh(unittest.TestCase):
    timings = load_script('ci_timings')

    def test_medians_of_passing_rows_only_for_planned_profiles(self):
        with tempfile.TemporaryDirectory() as scratch:
            base = Path(scratch)
            output = base / 'timings.json'
            output.write_text(json.dumps({'kind': 'flofi-browser-profile-timings', 'version': 1, 'fixedShardSeconds': {'composition': 30.0},
                                          'profiles': {'kept': 12.0, 'removed': 9.0}}))
            for index, (seconds, status) in enumerate([(10.0, 'PASS'), (30.0, 'PASS'), (20.0, 'PASS'), (500.0, 'FAIL')]):
                (base / f'guarded-{index}.json').write_text(json.dumps({'kind': 'guarded-browser', 'profiles': [
                    {'name': 'measured', 'seconds': seconds, 'status': status}, {'name': 'removed', 'seconds': 1.0, 'status': 'PASS'}]}))
            with redirect_stdout(io.StringIO()):
                self.timings.update([str(base)], output, planned=['measured', 'kept', 'new'])
            document = json.loads(output.read_text())
            self.assertEqual(document['profiles'], {'kept': 12.0, 'measured': 20.0})
            self.assertEqual(document['fixedShardSeconds'], {'composition': 30.0})


if __name__ == '__main__':
    unittest.main()
