#!/usr/bin/env python3
"""CI stage timings and system counters, without commands, environment or secrets."""

import argparse
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid

import ci_supersede
from ci_supersede import SUPERSEDED

# Every certification stage (the `source scripts/ci-observe.sh '<label>'` labels in .circleci/config.yml and
# .github/workflows/contracts.yml) must have completed successfully in some job before certification passes.
REQUIRED_STAGES = ('Toolchain bootstrap', 'Toolchain identity', 'Frozen dependency install', 'Dependency security policy',
                   'Dependency audit', 'Typecheck', 'Lint', 'Production build', 'Schema drift', 'Unit and contract tests', 'PostgreSQL',
                   'Anvil bootstrap', 'Anvil and offline forks', 'Browser bootstrap', 'Critical browser regressions',
                   'Guarded browser suites', 'Composition fork and browser', 'SBOM', 'Cloak production bundle',
                   'Cloak staging bundle')


def revision():
    """The commit this job certifies; every ledger record is bound to it (an artifact of another commit never counts)."""
    for variable in ('FLOFI_CI_REVISION', 'CIRCLE_SHA1', 'GITHUB_SHA'):
        if re.fullmatch(r'[0-9a-f]{40}', os.environ.get(variable, '')):
            return os.environ[variable]
    try:
        value = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=Path(__file__).resolve().parents[1], capture_output=True,
                               text=True, timeout=30).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        value = ''
    return value if re.fullmatch(r'[0-9a-f]{40}', value) else 'UNKNOWN'


def oom_kills():
    """Processes of this container the kernel killed for memory so far (cgroup v2, then v1), or None where it does not say."""
    for path in ('/sys/fs/cgroup/memory.events', '/sys/fs/cgroup/memory/memory.oom_control'):
        try:
            return dict(line.split() for line in Path(path).read_text().splitlines())['oom_kill']
        except (OSError, ValueError, KeyError):
            continue
    return None


def resources():
    memory = {line.split(':')[0]: int(line.split()[1]) for line in Path('/proc/meminfo').read_text().splitlines()}
    cpu = [int(value) for value in Path('/proc/stat').read_text().splitlines()[0].split()[1:9]]
    vm = {key: int(value) for key, value in (line.split() for line in Path('/proc/vmstat').read_text().splitlines())}
    return {'available_kib': memory['MemAvailable'], 'total_kib': memory['MemTotal'],
            'swap_used_kib': memory['SwapTotal'] - memory['SwapFree'],
            'cpu_total': sum(cpu), 'cpu_idle': cpu[3], 'cpu_iowait': cpu[4],
            'swap_in': vm['pswpin'], 'swap_out': vm['pswpout'],
            'io_in_kib': vm['pgpgin'], 'io_out_kib': vm['pgpgout'], 'oom_kills': oom_kills()}


def root():
    path = Path(os.environ['RUNNER_TEMP']) / 'flofi-ci-metrics'
    path.mkdir(exist_ok=True)
    return path


def outcome(status):
    """A stage's recorded outcome; only exit 0 is a success (75: a newer push superseded the revision, scripts/ci_supersede.py)."""
    if status == 0:
        return 'success'
    if status in {130, 143}:
        return 'cancelled/interrupted'
    return 'superseded' if status == SUPERSEDED else 'failure'


# These stages only download and install: their failure is the network's unless the log names a digest, version or lockfile mismatch.
DOWNLOAD_STAGES = {'Toolchain bootstrap', 'Frozen dependency install', 'Anvil bootstrap', 'Browser bootstrap'}


def failure_class(row):
    """What the end of a stage says about its cause (docs/engineering/CI.md, "Reading a failure"). It only words the job's summary: the ledger
    reads outcomes, and no class makes a failure a pass or allows a second rerun."""
    if row['outcome'] == 'superseded':
        return 'SUPERSEDED: a newer push of the branch replaced this revision; nothing to fix here'
    if row['outcome'] == 'cancelled/interrupted':
        return 'STOPPED: by a cancel or by the step\'s limit; if the step says "Too long with no output", find what hung before any rerun'
    if 'exit_code' not in row:
        return 'STOPPED: no exit code: a lost runner, or the step\'s limit; if the step says "Too long with no output", find what hung before any rerun'
    if row['exit_code'] in {134, 137} or row['before'].get('oom_kills') != row['after'].get('oom_kills'):
        return 'RESOURCES: out of memory (exit 134: a Node heap limit; 137 or a kernel kill: the runner\'s memory); the same revision will likely fail again'
    if row['name'] in DOWNLOAD_STAGES:
        return 'INFRASTRUCTURE: a download or install failed; transient unless the log names a digest, version or lockfile mismatch'
    return 'CHECK: a gate or test failed; fix it before the next push unless it is shown to be transient'


def failed_tests(base):
    """The failed tests of this job's Vitest reports and browser profiles, as one line each."""
    lines = []
    # CircleCI's shards, then the one report per stage of the backup runners.
    reports = [*(path for name in ('unit', 'postgres') for path in sorted((base / name).glob('*.json'))),
               *(base.parent / f'flofi-agent-{name}.json' for name in ('unit', 'postgres'))]
    for path in reports:
        try:
            files = json.loads(path.read_text())['testResults']
        except (OSError, ValueError, KeyError):
            continue
        for file in files:
            tests = [test for test in file.get('assertionResults', []) if test.get('status') == 'failed']
            name = file.get('name', '').split('/apps/')[-1].split('/packages/')[-1]
            lines += [f"{name}: {test.get('fullName', '')}: {first_line((test.get('failureMessages') or [''])[0])}" for test in tests]
            if file.get('status') == 'failed' and not tests:
                lines.append(f"{name}: failed outside a test: {first_line(file.get('message'))}")
    for report in browser_reports(base):
        for row in report['profiles']:
            if row['status'] == 'FAIL':
                rerun = (row.get('diagnostic') or {}).get('rerunExitCode', 'none')
                lines.append(f"browser profile {row['name']}: " + (
                    'no diagnostic rerun: it failed outside a test (configuration, global setup, a server start) or reruns are off here' if rerun == 'none' else
                    'the diagnostic rerun did not finish' if rerun is None else
                    'the diagnostic rerun passed: intermittent, and still a failure' if rerun == 0 else 'failed again in the diagnostic rerun'))
    return lines


def first_line(message):
    return re.sub(r'\x1b\[[0-9;]*m', '', str(message or '')).strip().split('\n')[0][:200]


def failure_lines(records, base):
    failed = [row for row in records if row['outcome'] != 'success']
    if not failed:
        return []
    tests = failed_tests(base)
    return ['', '### What failed', '', *(f"- {row['name']}: {failure_class(row)}" for row in failed), *(f'  - {line}' for line in tests[:20]),
            *([f'  - and {len(tests) - 20} more'] if len(tests) > 20 else [])]


def begin(name):
    identity = uuid.uuid4().hex
    record = {'name': name, 'job': os.environ.get('CIRCLE_JOB') or os.environ.get('GITHUB_JOB') or 'local', 'revision': revision(),
              'start': time.monotonic(), 'before': resources(), 'outcome': 'incomplete'}
    (root() / (identity + '.json')).write_text(json.dumps(record))
    # BUILD-FLOFI-CI-ARCHITECTURE-002: on CircleCI a stage does not start for a revision a newer push of its pull-request branch
    # superseded. The record stays (outcome superseded), so the ledger can never count it; the stage exits 75.
    if ci_supersede.check() == SUPERSEDED:
        record.update(duration=0.0, after=record['before'], outcome='superseded', exit_code=SUPERSEDED)
        (root() / (identity + '.json')).write_text(json.dumps(record))
        print(f"CI stage: {name}: superseded (not started)", file=sys.stderr, flush=True)
        raise SystemExit(SUPERSEDED)
    return identity


def finish(identity, status):
    if len(identity) != 32 or any(c not in '0123456789abcdef' for c in identity):
        raise ValueError('Invalid stage identity')
    path = root() / (identity + '.json')
    record = json.loads(path.read_text())
    record.update(duration=time.monotonic() - record['start'], after=resources(), outcome=outcome(status), exit_code=status)
    path.write_text(json.dumps(record))
    print(f"CI stage: {record['name']}: {record['outcome']} ({record['duration']:.2f}s)", flush=True)


def summary():
    records = sorted((json.loads(path.read_text()) for path in root().glob('*.json')), key=lambda row: row['start'])
    lines = ['### CI stage timings', '', '| Stage | Seconds | Outcome | System CPU busy / I/O wait |',
             '| --- | ---: | --- | --- |']
    for row in records:
        duration = f"{row['duration']:.2f}" if 'duration' in row else 'NOT COMPLETED'
        cpu = 'NOT MEASURED'
        if 'after' in row:
            before, after = row['before'], row['after']
            ticks = after['cpu_total'] - before['cpu_total']
            if ticks > 0:
                idle = after['cpu_idle'] - before['cpu_idle']
                wait = after['cpu_iowait'] - before['cpu_iowait']
                cpu = f'{100 * (ticks - idle - wait) / ticks:.1f}% / {100 * wait / ticks:.1f}%'
        # Stage labels are repository constants; never include command arguments or env.
        label = row['name'].replace('|', '/').replace('\n', ' ')
        lines.append(f"| {label} | {duration} | {row['outcome']} | {cpu} |")
    if records:
        elapsed = time.monotonic() - records[0]['start']
        completed = [row for row in records if 'duration' in row]
        lines += ['', f'Observed elapsed after checkout: {elapsed:.2f}s. Job initialization, checkout, queue time and post-job cleanup are in native Actions timings.',
                  f"Raw archive Actions cache exact hit: {os.environ.get('FLOFI_ARCHIVE_CACHE_HIT', 'NOT MEASURED') or 'false'}; actual archive HIT/DOWNLOAD/REJECTED results are in bootstrap logs."]
        if completed:
            slowest = max(completed, key=lambda row: row['duration'])
            snapshots = [row[point] for row in completed for point in ('before', 'after')]
            lines += [f"Slowest completed stage: {slowest['name']} ({slowest['duration']:.2f}s).",
                      f"Endpoint resource observations: minimum available RAM {min(s['available_kib'] for s in snapshots) / 1048576:.2f} GiB; maximum swap used {max(s['swap_used_kib'] for s in snapshots) / 1048576:.2f} GiB.",
                      f"System swap pages in/out during stages: {sum(row['after']['swap_in'] - row['before']['swap_in'] for row in completed)}/{sum(row['after']['swap_out'] - row['before']['swap_out'] for row in completed)}.",
                      f"System disk input/output during stages: {sum(row['after']['io_in_kib'] - row['before']['io_in_kib'] for row in completed) / 1024:.1f}/{sum(row['after']['io_out_kib'] - row['before']['io_out_kib'] for row in completed) / 1024:.1f} MiB.",
                      'Counters include other activity on this shared machine. Endpoint snapshots do not measure peak process RAM. Incomplete/cancelled stages are never successes.']
    lines += browser_lines()
    # Last, where the job's log ends.
    lines += failure_lines(records, root())
    content = '\n'.join(lines) + '\n'
    print(content)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as stream:
            stream.write(content)


def browser_reports(base):
    return [json.loads(path.read_text()) for path in sorted((base / 'browser').glob('*.json'))]


def browser_lines():
    """Per-profile browser timings of this job (written by scripts/guarded-release-browser.mjs), slowest first."""
    rows = [(report['label'], row) for report in browser_reports(root()) for row in report['profiles']]
    if not rows:
        return []
    lines = ['', '### Browser profile timings', '', '| Profile | Run | Seconds | Result |', '| --- | --- | ---: | --- |']
    for label, row in sorted(rows, key=lambda item: -(item[1]['seconds'] or 0)):
        seconds = f"{row['seconds']:.2f}" if row['seconds'] is not None else 'NOT RUN'
        lines.append(f"| {row['name']} | {label} | {seconds} | {row['status']} |")
    return lines


def valid_duration(value):
    return type(value) in (float, int) and math.isfinite(value) and value >= 0


def verify(base):
    """Fail closed unless every required stage and every planned browser profile passed (each profile exactly once), all
    recorded for the revision being certified."""
    errors = []
    current = revision()
    if current == 'UNKNOWN':
        errors.append('the certified revision is unknown')
    stages = [json.loads(path.read_text()) for path in sorted(base.glob('*.json'))]
    for row in stages:
        label = f"stage {row.get('name')!r} in job {row.get('job')!r}"
        if row.get('outcome') != 'success':
            errors.append(f"{label} did not succeed: {row.get('outcome')}")
        if not valid_duration(row.get('duration')):
            errors.append(f"{label} missing or invalid duration")
        if type(row.get('exit_code')) is not int or row['exit_code'] != 0:
            errors.append(f"{label} missing or unsuccessful exit code")
        if row.get('revision') != current:
            errors.append(f"stage {row.get('name')!r} in job {row.get('job')!r} belongs to revision {row.get('revision')!r}, not {current}")
    passed = {row['name'] for row in stages if row.get('outcome') == 'success' and row.get('revision') == current}
    errors += [f'required stage never ran: {name}' for name in REQUIRED_STAGES if name not in passed]
    plan = json.loads(subprocess.run(['node', 'scripts/guarded-release-browser.mjs', 'list'], cwd=Path(__file__).resolve().parents[1],
                                     check=True, capture_output=True, text=True).stdout)
    expected = {'critical': plan['critical'], 'extended': plan['extended'], 'composition': plan['composition']}
    seen = {phase: [] for phase in expected}
    for report in browser_reports(base):
        if report.get('kind') != 'guarded-browser' or report.get('phase') not in expected:
            errors.append(f"unexpected browser report {report.get('label')!r} (phase {report.get('phase')!r})")
            continue
        if report.get('status') != 'PASS':
            errors.append(f"browser run {report['label']} did not pass: {report.get('status')}")
        if report.get('revision') != current:
            errors.append(f"browser run {report.get('label')} belongs to revision {report.get('revision')!r}, not {current}")
            continue
        for row in report['profiles']:
            label = f"browser profile {row['name']} ({report['label']})"
            if row['status'] != 'PASS':
                errors.append(f"{label}: {row['status']}")
            if not valid_duration(row.get('seconds')):
                errors.append(f"{label}: missing or invalid seconds")
            if type(row.get('exitCode')) is not int or row['exitCode'] != 0:
                errors.append(f"{label}: missing or unsuccessful exit code")
            if row.get('specs') != plan['profiles'].get(row['name'], {}).get('specs'):
                errors.append(f"{label}: specs differ from the current plan")
            seen[report['phase']].append(row['name'])
    for phase, names in expected.items():
        missing = [name for name in names if name not in seen[phase]]
        extra = [name for name in seen[phase] if name not in names or seen[phase].count(name) > 1]
        if missing:
            errors.append(f"{phase} browser profiles never ran: {', '.join(missing)}")
        if extra:
            errors.append(f"{phase} browser profiles unplanned or repeated: {', '.join(sorted(set(extra)))}")
    if errors:
        print('Certification ledger: FAIL', *('  ' + error for error in errors), sep='\n', flush=True)
        return 1
    profiles = sum(len(names) for names in expected.values())
    print(f'Certification ledger: PASS ({len(REQUIRED_STAGES)} required stages over {len({row["job"] for row in stages})} job(s), '
          f'{profiles} browser profiles each exactly once, all for revision {current})', flush=True)
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=['begin', 'finish', 'summary', 'verify'])
    parser.add_argument('value', nargs='?')
    parser.add_argument('status', nargs='?', type=int)
    args = parser.parse_args()
    if args.operation == 'begin':
        print(begin(args.value))
    elif args.operation == 'finish':
        finish(args.value, args.status)
    elif args.operation == 'verify':
        raise SystemExit(verify(root()))
    else:
        summary()
