#!/usr/bin/env python3
"""Install the digest-pinned Gitleaks binary for the Linux x64 CI runner."""

import argparse
import os
from pathlib import Path
import platform
import shutil
import sys
import tarfile
import urllib.error
import urllib.parse
import urllib.request

from ci_archive_cache import verified_archive
from secret_scan import VERSION


ARCHIVE = f"gitleaks_{VERSION}_linux_x64.tar.gz"
SIZE = 8230402
SHA256 = "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb"
URL = f"https://github.com/gitleaks/gitleaks/releases/download/v{VERSION}/{ARCHIVE}"
ENTRIES = {"LICENSE": 1069, "README.md": 29998, "gitleaks": 21958840}


class ReleaseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, url):
        target = urllib.parse.urlsplit(url)
        if (request.full_url != URL or code != 302 or target.scheme != "https"
                or target.netloc != "release-assets.githubusercontent.com"
                or not target.path.startswith("/github-production-release-asset/")):
            raise RuntimeError("Unexpected release redirect")
        return super().redirect_request(request, response, code, message, headers, url)


def download(output):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), ReleaseRedirect())
    with opener.open(URL, timeout=60) as response:
        count = 0
        while chunk := response.read(1024 * 1024):
            count += len(chunk)
            if count > SIZE:
                raise RuntimeError("Release exceeded pinned size")
            output.write(chunk)


def install(destination):
    if platform.system() != "Linux" or platform.machine() != "x86_64":
        raise RuntimeError("The CI bootstrap requires Linux x86_64")
    with verified_archive(ARCHIVE, destination.parent, download, SHA256, size=SIZE) as release:
        with tarfile.open(release, "r:gz") as archive:
            members = archive.getmembers()
            if (len(members) != len(ENTRIES) or {m.name: m.size for m in members} != ENTRIES
                    or not all(m.isreg() for m in members)):
                raise RuntimeError("Unexpected release archive contents")
            fd = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o700)
            with os.fdopen(fd, "wb") as executable, archive.extractfile("gitleaks") as source:
                shutil.copyfileobj(source, executable)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    options = parser.parse_args()
    try:
        install(options.destination)
    except (OSError, RuntimeError, tarfile.TarError, urllib.error.URLError):
        print("Gitleaks bootstrap failed. Check platform, release availability and archive integrity.", file=sys.stderr)
        raise SystemExit(1) from None
