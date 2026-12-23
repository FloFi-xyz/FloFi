# FloFi security hardening release review

Draft [PR #269](https://github.com/FloFi-xyz/FloFi/pull/269) uses production revision
`934a07312163e2261f81aff129294368fae75e18` as its product baseline. The owner correction
replaces the admission design in the previous candidate `67a3a52b`. The branch remains
excluded from automatic Vercel previews.

## Product compatibility

- Live Web Copilot accepts visitors and newly connected wallets with the existing V1 and V2 contracts.
  Paid Web inference and Add Card have separate one-minute traffic counters on Vercel. The thresholds
  are 120 and 60 requests per source, respectively. The counter uses a keyed digest of the Vercel-supplied
  IPv4 address or IPv6 /64, scoped to the tenant, surface and minute. It confers no account or wallet
  authority. The implementation allows up to 75 ms for pool access and one statement (changed on
  2026-12-23, see below). The existing
  surface controls apply if the trusted address or counter is unavailable. Web Copilot keeps its existing process limiter and provider deadlines, and
  FinOps writes run after the response. A heavily used shared address may hit the burst threshold.
  The counter limits bursts from one source and provides no deployment-wide spend guarantee.
  [Vercel request headers](https://vercel.com/docs/headers/request-headers)
  Since 2026-12-23 a request waits up to 400 ms for its count. An idle instance closes its database
  connection after 30 seconds and has to open another, which production's logs put above 75 ms (110 to
  160 ms with a new instance's schema check), so most requests of a quiet site went ahead uncounted. Past the wait the request still goes ahead and its count still lands,
  in the minute the request was made. While the counter does not answer, one request every 10 seconds
  waits the 400 ms and the others 75 ms. The log line says `LIMITER_LATE` for a count that was slow and
  `LIMITER_UNAVAILABLE` for one that failed.
- Quotes use the production streaming and cancellation path. Existing workflow creation, simulation,
  Memory consent, and anonymous aggregate Learning feedback use their production paths. Telegram
  retains its existing durable conversation and deployment limits. MCP machine routes keep their
  existing contracts and OAuth consent retains its registered redirect policy.
- Login and account linking use the production flows. Add Card remains account-free and removes cards
  using the existing sealed binding. The readiness change affects detailed operator diagnostics, which
  require a dedicated token. Public health and commit identification remain available.

## Retained security controls

- The CI production build scans client-delivered assets for source maps, credential formats and synthetic
  server-secret sentinels. Repository credential checks, dependency updates and the existing audits
  remain in certification.
- Browser document policies constrain form destinations and omit `unsafe-eval` for Admin.
  OAuth consent and native signing send their dedicated policies. Permissions Policy keeps wallet,
  login and payment device permissions at the browser defaults.
- Native confirmation validates the session, requester and reference before taking a durable lease,
  then rechecks them inside the lease. Invalid confirmations receive a generic page.
- Orca liquidity response projections omit signed bytes from standalone status, composition, Dashboard
  detail and Railway replay. Reconciliation retains the exact signed bytes server-side.
  Existing wallet checks and tenant boundaries remain in force.
- Woovi verifies the original bytes before parsing, caps streamed request size and loads public
  verification keys without a provider credential. Concurrent refreshes share one fetch. A first
  rotation miss can refresh immediately after a regular load. Repeated misses within the one-minute
  refresh cooldown may receive a retryable 503. Existing authenticated observation remains authoritative.
  [Woovi webhook keys](https://developers.woovi.com/docs/webhook/seguranca/webhook-public-keys)

## Open release findings

- Legacy Aave and Orca direct run paths still lack verified owner bindings for some already-issued
  run references. A browser run ID, simulated address or public receipt cannot establish caller
  authority. Introducing a blanket proof check would interrupt recovery for existing runs.
  Unverified attribution of unsigned simulations in History is related and remains open.
  Existing verified ownership checks are preserved. Resolving legacy access and attribution requires
  a dedicated compatibility design before release.
- The legacy native callback replay can expose coarse submission state after the original step
  reference has been cleared. The candidate hardens confirmation and preserves the existing callback
  replay contract.
- The engineering Devnet composition has a separate Jupiter swap record with its preexisting signed
  Devnet transaction field. The financial response projection in this candidate applies to Orca liquidity.
- Hosted latency, real wallet and provider acceptance, and authenticated production artifact inspection
  remain unverified. Local and CircleCI fixtures cover repository contracts using closed replay and
  disposable services. The CircleCI certification ledger applies only to its reported revision.
