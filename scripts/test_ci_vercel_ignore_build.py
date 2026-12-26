# SPDX-License-Identifier: AGPL-3.0-only
"""BUILD-FLOFI-INFRA-HARDENING-001 (P03): the Vercel Ignored Build Step skips documentation-only previews and nothing else."""

import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'deploy/vercel/ignore-build.sh'
SKIP, BUILD = 0, 1


class IgnoredBuildStep(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name)
        self.git('init', '-q', '-b', 'main')
        for name in ('docs/guide.md', 'README.md', '.github/workflows/a.yml', 'apps/reference-dapp/src/a.ts', 'packages/p/src/b.ts', 'packages/p/README.md'):
            self.write(name, 'first\n')
        self.base = self.commit()

    def git(self, *arguments):
        env = {**os.environ, 'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_SYSTEM': os.devnull}
        command = ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', *arguments]
        return subprocess.run(command, cwd=self.repo, env=env, check=True, capture_output=True, text=True).stdout.strip()

    def write(self, name, text):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-q', '--allow-empty', '-m', 'change')
        return self.git('rev-parse', 'HEAD')

    def decide(self, previous=None, environment='preview', branch='feature'):
        """The step runs in the application's directory, as Vercel runs it (the project's Root Directory)."""
        env = {'PATH': os.environ['PATH'], 'VERCEL_ENV': environment, 'VERCEL_GIT_COMMIT_REF': branch,
               'VERCEL_GIT_PREVIOUS_SHA': self.base if previous is None else previous}
        return subprocess.run(['sh', str(SCRIPT)], cwd=self.repo / 'apps/reference-dapp', env=env, capture_output=True, text=True).returncode

    def test_a_documentation_only_preview_is_skipped(self):
        self.write('docs/guide.md', 'second\n')
        self.write('docs/new/report.json', '{}\n')
        self.write('README.md', 'second\n')
        self.write('.github/workflows/a.yml', 'second\n')
        self.commit()
        self.assertEqual(self.decide(), SKIP)

    def test_one_change_the_build_can_read_builds(self):
        for name in ('apps/reference-dapp/src/a.ts', 'packages/p/src/b.ts', 'packages/p/README.md', 'pnpm-lock.yaml', 'turbo.json',
                     'deploy/vercel/build.sh', 'scripts/bootstrap-ci.py', 'skills/x/SKILL.md', 'documents/a.md', 'unknown'):
            with self.subTest(name):
                self.git('reset', '-q', '--hard', self.base)
                self.write('docs/guide.md', 'second\n')
                self.write(name, 'second\n')
                self.commit()
                self.assertEqual(self.decide(), BUILD)

    def test_every_commit_since_the_deployed_one_counts(self):
        self.write('packages/p/src/b.ts', 'second\n')
        self.commit()
        self.write('docs/guide.md', 'second\n')
        self.commit()
        self.assertEqual(self.decide(), BUILD)

    def test_a_source_moved_into_the_documentation_or_deleted_builds(self):
        self.git('mv', 'packages/p/src/b.ts', 'docs/b.ts')
        moved = self.commit()
        self.assertEqual(self.decide(), BUILD)
        self.git('rm', '-q', 'apps/reference-dapp/src/a.ts')
        self.write('apps/reference-dapp/keep', '')
        self.commit()
        self.assertEqual(self.decide(moved), BUILD)

    def test_production_staging_and_every_doubt_build(self):
        self.write('docs/guide.md', 'second\n')
        head = self.commit()
        self.assertEqual(self.decide(), SKIP)
        self.assertEqual(self.decide(environment='production', branch='main'), BUILD)
        self.assertEqual(self.decide(environment=''), BUILD)
        self.assertEqual(self.decide(branch='staging'), BUILD)
        self.assertEqual(self.decide(branch=''), BUILD)
        self.assertEqual(self.decide(''), BUILD)            # a branch's first deployment
        self.assertEqual(self.decide(head), BUILD)          # the same commit again
        self.assertEqual(self.decide('f' * 40), BUILD)      # not in the shallow clone
        self.assertEqual(self.decide('--help'), BUILD)

    def test_vercel_runs_this_step(self):
        config = json.loads((ROOT / 'apps/reference-dapp/vercel.json').read_text())
        self.assertEqual(config['ignoreCommand'], 'sh ../../deploy/vercel/ignore-build.sh')

    # A path in one string, a segment handed to join() or resolve() in any shape, and a Markdown name of the repository root.
    NAMED = re.compile(r"""(['"`])((?:\.{1,2}/)*(?:docs|\.github)(?:/[^'"`\n]*)?|(?:\.{1,2}/)*[\w.-]+\.md)\1""")
    RELATIVE = re.compile(r'(?:\.{1,2}/)+')
    READS_FILES = re.compile(r"""node:fs|['"]fs(?:/promises)?['"]|\breadFile|\breaddir|\bcreateReadStream|\bimport\(|\brequire\(|\bnew URL\(""")

    @classmethod
    def readers(cls, text):
        """What a source could read: a relative path always, any other name only where the source opens files. Comment lines do not count."""
        code = '\n'.join(line for line in text.splitlines() if not line.lstrip().startswith(('*', '//', '/*')))
        opens = cls.READS_FILES.search(code)
        return [match.group(2) for match in cls.NAMED.finditer(code) if opens or cls.RELATIVE.match(match.group(2))]

    def test_the_search_finds_every_way_to_name_the_documentation(self):
        reads = "import { readFile } from 'node:fs/promises';\n"
        for source in ("import spec from '../../../../docs/developer/openapi.json';", "new URL('../../../docs/deploy/a.sql', import.meta.url)",
                       reads + "join(process.cwd(), '..', '..', 'docs', 'x.json')", reads + "resolve(dirname(fileURLToPath(import.meta.url)),\n  '..',\n  'docs')",
                       reads + "join(root, 'README.md')", reads + "join(root, 'Notes-2.x.md')", reads + 'readFile(`docs/a.json`)', "import('../../.github/a.json')"):
            with self.subTest(source):
                self.assertTrue(self.readers(source))
        for source in ("const page = 'docs';", "<Link href='/docs/mcp'>", reads + " * see `docs/deploy/CLOUD.md`", "assessment: 'docs/deploy/A.md#1'"):
            with self.subTest(source):
                self.assertEqual(self.readers(source), [])

    def test_no_build_or_runtime_source_reads_what_the_step_leaves_out(self):
        """The evidence behind the filter. A new reader of docs/, .github/ or a root Markdown file has to leave the filter first."""
        test = re.compile(r'\.test[.-]|/test/|/testdata/|/test-utils/|/e2e/|/node_modules/|/dist/|/\.next')
        files = [path for area in ('apps/reference-dapp', 'packages') for path in (ROOT / area).rglob('*')
                 if path.suffix in {'.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '.json', '.css'} and not test.search(path.as_posix()) and path.is_file()]
        files += [ROOT / name for name in ('deploy/vercel/build.sh', 'deploy/vercel/install.sh', 'scripts/bootstrap-ci.py', 'scripts/ci_archive_cache.py',
                                           'turbo.json', 'package.json', 'pnpm-workspace.yaml')]
        self.assertGreater(len(files), 1000)
        found = {path.relative_to(ROOT).as_posix(): names for path in files if (names := self.readers(path.read_text(encoding='utf-8', errors='replace')))}
        # Reviewed: the certificates name their assessment, a label for people. The files that module opens are its own migrations.
        migrations = 'packages/cloud-runtime/src/migrations.ts'
        labels = re.findall(r"assessment: '([^']+)'", (ROOT / migrations).read_text())
        self.assertEqual(found.pop(migrations), labels)
        self.assertEqual(found, {})


if __name__ == '__main__':
    unittest.main()
