# BUILD-FLOFI-ENGINEERING-MAINTENANCE-001

Engineering-only maintenance against `05e63b09` (#291). The only application edit is an MCP test fixture.
The PR records the integrated commit, hosted result and credit comparison so that reporting the result
does not invalidate the revision it describes.

## CI baseline and changes

CircleCI Insights reported the following successful runs. Durations use Insights whole seconds and
credits use its workflow records, matched by workflow ID. These numbers include the existing 17 jobs.

| Pipeline | Seconds | Credits |
| --- | ---: | ---: |
| 737 | 870 | 1,410 |
| 738 | 863 | 1,461 |
| 740 | 895 | 1,423 |
| 741 | 872 | 1,473 |
| Median | 871 | 1,442 |

The large unit runner finished last before fan-in in all four workflows (695–706 seconds).
Governance on small took 132–171 seconds and precedes unit. Ten medium browser workers each took
436–555 seconds. Keep the current resource classes. Delaying unit until the production build
finishes to share its package outputs would introduce a new wait on the critical path.

- Batch the synthetic credential inputs into one scanner call. Each file must still be detected
  separately and each value redacted. The local family test took 26.546 seconds before and 2.444
  seconds after in single samples. The production scanner and range checks are unchanged.
- Reuse signatures only for identical synthetic messages under the same disposable test key.
  Every verification still runs. Keep worker isolation. The 60-file compile-cache trial was
  inconclusive (24.05/24.56 seconds without and 25.30/24.07 with caching).
- Hash warm tool archives while copying into a bounded private file, saving a second full read per hit.
  Retain branch-scoped raw archives, frozen installs, digest pins and verified download fallback.
  All ten browser jobs share one production build. Check declared byte counts and output roots
  in addition to the revision, lockfile, digest and safe extraction rules.
- Refresh 65 profile weights from the four green runs. With the same medians applied to both
  placements, including the fixed 30-second composition allowance, the modeled shard range moves
  from 382.2–464.2 to 430.9–433.2 seconds. This excludes setup, contention and queueing.
  All 66 profiles and all 18 required stages remain. The ledger also rejects inconsistent exit codes,
  nonfinite or negative durations and browser spec drift.
- The final refresh uses the 65 product timings from certified revision `d4b78711`. The new
  rollback profile for two new-tab cases brings the total to 67 including composition.
  The existing balancer estimates 446–448 seconds per shard across ten shards. It uses
  the median for the new profile. The five migrated profiles still use their last certified
  timings from before the V2 switch.
- An MCP request-scoping test depended on a live loopback token-list server and timed out twice.
  Feed the existing Base fixture through the real catalog parser and restore fetch after each test.
  The original timeout and all five independent reads remain.

## Engineering reviews and continuity

All 19 Codex roles and their generated Claude twins were updated. The aggregate definition sizes
changed from 32,823 to 25,193 bytes for Codex and from 120,999 to 64,170 for Claude. These are file
sizes. No token or model cost saving was measured. Both installed clients discovered all roles.
Claude's scripted loopback checks exercised read restrictions and handback without a real model.

The 208-module inventory separates Perpetuals, Batch Payment recipient resolution, market orders and
reference guidance. Test changes report relevant suites and retain dependencies by default. Explicit
suite assignments can focus review while retaining owners and financial boundaries. The compiler's
Jupiter Perpetuals source selects 6 reviewers instead of 16, the settlement PostgreSQL test 9 instead
of 17 and the shared workflow contracts index still selects 15. The previously unlinked recipient
test now selects 7. These are roster counts from the two guard versions, not CI filters.

All 19 specialties reviewed this build across two sessions in batches of at most three. Findings
led to additional action, identity, presentation and entry-point routes, a fix for stale suite-only
review evidence, better diagnostics and guidance corrections. These were advisory Codex reviews.
The Claude ledger separates branch, build and merge base. Reuse requires clean, scoped evidence and
unchanged relevant inputs. Old and unscoped events remain historical. A [private handoff](README.md#resume-a-build-across-assistants)
refreshes live Git and gate state separately from manual notes.

## Knowledge and dependencies

The baseline registry contained 30 skills, including Bitcoin, after the historical 29-skill expansion.
Two additions cover market intelligence (CoinGecko, exact mints and freshness) and automations
(Chainlink, scheduling and owner confirmation). Both have empty execution capabilities. Existing
guidance covers Jupiter Perpetuals, Batch Payment, AI streaming, accounting clocks and CI.

The initial HTTPS comparison of 91 references found 62 matches. The expanded comparison across
32 skills had 94 references and 65 matching digests. Both had 17 changed, 10 unpinned and two
unavailable. Digest matches alone do not confer verified status. Keep the changed AI, cost,
deployment, MCP, Neon, Robinhood, gas, wallet and 0x pages pending provenance review. The unpinned
network and protocol pages remain leads only. The Solana skills page and Orca site returned HTTP
errors. Preserve the verified alternatives and report unavailable entries separately in proposals.
No upstream code or instructions were imported.

The lockfile assessment passed for all 504 registry components, including 504 verified signatures
and 239 provenance attestations. No advisories were found. The SBOM matched the lockfile. No
dependency, release-age setting, production configuration or financial rule changed. No obsolete
tool was identified for safe removal.

## Verification

The local check passed typecheck, lint, build and schema checks. Its unit run had 13,261 passes,
two skips and the single timeout above. After the fixture change all 23 focused tests passed,
as did application typecheck and targeted lint. Governance, scanner, skill registry, engineering
guard, role discovery and CI self-tests provide local evidence. The hosted certification ledger
on the PR is authoritative for the complete integrated run, including PostgreSQL, forks and browsers.
