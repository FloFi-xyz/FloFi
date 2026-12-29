# BUILD-FLOFI-CI-RELIABILITY-003

The cause of the abnormally long pipelines, and a limit on it. CI only. Base `d6b2e24a`, after [001](BUILD-FLOFI-CI-RELIABILITY-001.md) and
[002](BUILD-FLOFI-CI-RELIABILITY-002.md). Maintained guide: [CI.md](../engineering/CI.md#critical-path).

## 1. Cause

Pipeline 1055 (`0e896932`, #400) took 39m33. `certification-unit` ended it, and only one of its two containers was slow:

| Step | Container 0 | Container 1, same revision | Container 0 on `d6b2e24a` |
| --- | --- | --- | --- |
| Start of the runner | 17 s | 4 s | 14 s |
| **Checkout code** | **1,678 s (27m58)** | 11 s | 12 s |
| Cache, toolchain, install | 21 s | 19 s | 27 s |
| Package build | 34 s | 33 s | 40 s |
| Tests | 444 s | 507 s | 524 s |
| Summary, workspace, end | 1 s | 1 s | 1 s |

- No queue, install, test, hung process or shutdown accounts for it.
- The checkout's log shows its first request (4.6 MiB) complete at 36 MiB/s. The second, which brings the files of the revision, prints nothing. CPU stayed at
  0.01 cores and memory at 97 MB for the whole wait.
- Those files are 150 MB. They normally arrive in about 5 seconds. Finishing *successfully* after 28 minutes is about 90 KB/s on average. CircleCI has no network
  series over time, so a connection that crawled and one that stopped and resumed cannot be told apart. Why it was slow, at GitHub, CircleCI or between, is unknown.
- The pipeline before it on `main` (`da33956e`, 23m06) has the same cause: 583 seconds of checkout in `certification-browser-12`.
- With the four of 001 that makes six, from 538 to 1,860 seconds, or about 80 to 280 KB/s.

## 2. Change

`checkout-revision` in `.circleci/config.yml`, in the 22 checkouts that download files separately:

1. Before: Git's minimum speed (`http.lowSpeedLimit` 1 MiB/s for 30 seconds) and two more promisor remotes with the same repository's address.
2. CircleCI's own `checkout`, unchanged. It still chooses the revision and uses its own access.
3. After: print each download with its remote, result and seconds, remove those settings, and require `HEAD` to be `CIRCLE_SHA1` with a clean tree.

Git asks the two added remotes first and `origin` last. They read the public repository without a credential, as anyone can. When a download is too slow Git closes it and asks the next remote, on a new connection. After three the checkout fails, and so does the job. Git checks every
object against its own id, so another attempt cannot bring other content. No checkout of our own was needed, which 001 had left as the owner's decision.

**Why 1 MiB/s.** It is about 30 times below the normal speed and 3.5 times above the fastest of the six. A limit only for a stopped connection could have missed all six.

## 3. Checked

`CheckoutDownload` in `scripts/test_ci_optimization.py` runs the two commands as written in the configuration around the same Git operations, against Git's own
HTTP server on loopback. Only the address and the seconds are replaced.

| Case | Result |
| --- | --- |
| Normal | One download, no setting left |
| Two slow downloads | Dropped, the third completes, same revision |
| Always slow | Three downloads, the checkout fails |
| Another revision | Refused |
| The checkout does not read the limit | Reported as a warning |

Twelve browser jobs, every gate, assertion, profile and requirement are unchanged.

## 4. Limits

- The slow download is rare and was not provoked on CircleCI. One green pipeline shows that the limit is read and costs nothing, not that it acted.
- The worst case of a checkout is about 7.5 minutes: three downloads just above the limit, each cut near its end. One slow download adds about 30 seconds.
- A first request below the limit for 30 seconds fails the job: it has no other attempt. It is 5 MB, so that means
  under 150 KB/s. 001 saw it once at 200 KiB/s, which passes with 6 seconds to spare.
- `governance` clones the full history in one request, without a limit. None of the six was there.
