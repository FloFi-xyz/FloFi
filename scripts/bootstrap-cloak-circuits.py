#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""BUILD-FLOFI-PERFORMANCE-CORE-001: stage the two public circuit files the Cloak browser journeys prove with.

Usage: bootstrap-cloak-circuits.py DESTINATION

The files are the ones the pinned SDK release names (circuits 0.2.0). Each is accepted only with its exact size and SHA-256, whether it was
downloaded now or kept by an earlier variant of the same run: `FLOFI_CI_ARCHIVE_CACHE` names a directory of raw files that lives and ends with
one run (scripts/ci-cloak-bundle.sh). Nothing here is a CircleCI cache or workspace, so no file crosses jobs, workflows or revisions.
"""
import argparse
from pathlib import Path
import shutil
import sys
import time
import urllib.request

from ci_archive_cache import verified_archive

BASE = "https://storage.googleapis.com/cloak-circuits/circuits/0.2.0/"
# (path under BASE and under DESTINATION, bytes, SHA-256)
CIRCUITS = (
    ("transaction_js/transaction.wasm", 3249734, "02ec02e954ae3932827ad9de51afa597ca95569aa97fec8410879c937a58aa2b"),
    ("transaction_final.zkey", 19657219, "9da7db8cb1370fc497d36a0365f1f107ab0b0c13ca66fa9f0287e5f96ee68d25"),
)
ATTEMPTS = 3
TIMEOUT_SECONDS = 120  # of a whole attempt, not only of each read
PAUSE_SECONDS = 2


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, url):
        raise RuntimeError("STOP: unapproved circuit redirect")


def download(path, size):
    opener = urllib.request.build_opener(NoRedirect)

    def fetch(output):
        for attempt in range(1, ATTEMPTS + 1):
            output.seek(0)
            output.truncate()
            deadline = time.monotonic() + TIMEOUT_SECONDS
            try:
                with opener.open(BASE + path, timeout=TIMEOUT_SECONDS) as response:
                    # One byte more than the pinned size is enough to know that it is another file.
                    remaining = size + 1
                    while remaining and (block := response.read(min(remaining, 1024 * 1024))):
                        output.write(block)
                        remaining -= len(block)
                        if time.monotonic() > deadline:
                            raise TimeoutError("circuit download exceeded its time")
                return
            except OSError:
                if attempt == ATTEMPTS:
                    raise
                print(f"Circuit download failed, attempt {attempt} of {ATTEMPTS}: {path}", flush=True)
                time.sleep(PAUSE_SECONDS * attempt)
    return fetch


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("destination", type=Path)
    destination = parser.parse_args(argv).destination
    if not destination.is_dir() or any(destination.iterdir()):
        print("cloak circuits: the destination must be an empty directory", file=sys.stderr)
        return 1
    for path, size, digest in CIRCUITS:
        target = destination / path
        target.parent.mkdir(exist_ok=True)
        with verified_archive(target.name, destination, download(path, size), digest, size=size) as verified:
            shutil.copyfile(verified, target)
    print("cloak circuits: both files match their pinned size and SHA-256")
    return 0


if __name__ == "__main__":
    sys.exit(main())
