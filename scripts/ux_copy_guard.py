# SPDX-License-Identifier: Apache-2.0
"""Check newly introduced literal UI messages. See docs/engineering/UX_COPY.md."""
from collections import Counter
import re
import subprocess
import sys
import time

ROOT = 'apps/reference-dapp/src/'
STRING = r"""(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")"""
PAIR = re.compile(rf'({STRING})\s*:\s*({STRING})(?=\s*[,}}]|\s*$)')
CALL = re.compile(rf'(?<![\w.$])(?:tr|t)\(\s*({STRING})(?=\s*[,\)])')
COMMENT = re.compile(r'(?<!:)//|/\*')
INTERNAL = re.compile(r'\b(?:deployment|implantaç[aã]o|feature flag|stack trace|worker queue|RPC_ERROR|ECONNREFUSED|ETIMEDOUT)\b', re.I)
RAW = re.compile(r'^(?:RPC_ERROR|ECONNREFUSED|ETIMEDOUT|INTERNAL_SERVER_ERROR|HTTP_5\d\d)$')


def messages(path, line):
    if any(part in {'test', 'tests', 'fixtures', '__fixtures__', 'mocks', 'test-utils', 'fixtures.tsx'} for part in path.split('/')):
        return
    if re.fullmatch(r'i18n/pt(?:-[\w-]+)?\.ts', path):
        if line.lstrip().startswith(("'", '"')):
            for en, pt in PAIR.findall(line):
                yield en[1:-1], pt[1:-1]
    elif re.fullmatch(r'(?:appv2|components)/(?:[\w-]+/)*[\w-]+\.tsx', path):
        # Only literal arguments. Computed messages, templates and diagnostics need human review.
        if line.lstrip().startswith(('*', '/*', '//')) or 'console.' in line:
            return
        for match in CALL.finditer(line):
            prefix = line[:match.start()]
            if COMMENT.search(prefix) or '`' in prefix:
                break
            value = match[1]
            yield value[1:-1], None


def inspect(en, pt):
    if pt is not None:
        def slots(s):
            return set(re.findall(r'\{\d+\}', s))
        if not pt.strip() or slots(en) != slots(pt):
            yield 'ERROR', 'PT translation empty or placeholders differ'
    for lang, value in [('EN', en), ('PT', pt)]:
        if not value:
            continue
        if RAW.fullmatch(value):
            yield 'ERROR', lang + ' raw infrastructure code'
        elif INTERNAL.search(value):
            yield 'WARNING', lang + ' technical wording'
        if len(value.split()) > 30:
            yield 'WARNING', lang + ' over 30 words'
        sentences = re.split(r'(?<=[.!?])\s+', value.strip())
        if any(a == b for a, b in zip(sentences, sentences[1:])):
            yield 'WARNING', lang + ' repeated sentence'


def changes(diff):
    delta = Counter()
    path = ''
    for line in diff.splitlines():
        if line.startswith('+++ b/' + ROOT):
            path = line[len('+++ b/' + ROOT):]
        elif line.startswith('diff --git'):
            path = ''
        elif path and line.startswith(('+', '-')):
            for pair in messages(path, line[1:]):
                delta[path, pair] += 1 if line[0] == '+' else -1
    return +delta


if __name__ == '__main__':
    start = time.monotonic()
    diff = subprocess.check_output(['git', 'diff', '--no-color', '-U0', sys.argv[1], '--',
                                    ROOT + 'appv2', ROOT + 'components', ROOT + 'i18n'], text=True)
    failed = False
    for path, pair in changes(diff):
        for level, reason in inspect(*pair):
            print(f'{level} {path} {pair[0][:50]!r} {reason}')
            failed |= level == 'ERROR'
    print(f'ux-copy-guard {time.monotonic() - start:.3f}s')
    sys.exit(failed)
