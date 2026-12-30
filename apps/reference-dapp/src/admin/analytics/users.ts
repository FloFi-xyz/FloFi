// SPDX-License-Identifier: AGPL-3.0-only
import type { AdminHost } from '../host.ts';
import { COMPLETED_STATUSES } from './classify.ts';
import { SETTLEMENT_WORKFLOW_PREFIX } from '../../platform-fee/settlement.ts';

type Inventory = { accounts: number; wallets: number; multiWalletAccounts: number; privy: number; external: number;
  evm: number; solana: number; bitcoin: number | null };
type Activity = { activeAccounts: number; activeWallets: number; newAccounts: number; returningAccounts: number;
  unattributed: number; unlinked: number };
export type UserMetrics = Inventory & { [K in keyof Activity]: number | null };
type Env = Readonly<Record<string, string | undefined>>;

// Missing, malformed or partially configured exclusions must never silently include the team.
export function teamExclusions(env: Env) {
  function list(value: string | undefined, pattern: RegExp) {
    if (value === 'none') return [];
    const items = value?.split(',').map(s => s.trim());
    return items?.every(item => pattern.test(item)) ? items : null;
  }
  const accounts = list(env.FLOFI_ANALYTICS_TEAM_ACCOUNT_IDS, /^acct_[a-f0-9]{32}$/);
  const addresses = list(env.FLOFI_ANALYTICS_TEAM_WALLETS, /^(?:0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44}|bc1q[02-9ac-hj-np-z]{38})$/);
  return accounts && addresses ? { accounts, addresses: addresses.map(a => a.startsWith('0x') ? a.toLowerCase() : a) } : null;
}

// A current inventory, including internal accounts. Each wallet has a unique (tenant, ecosystem,
// address); all EVM networks share a single address. Admin web may not read the optional 0041 table.
function links(bitcoin: boolean) {
  return `SELECT account_id, address, ecosystem, origin, provider, created_at FROM flofi_account_wallets WHERE tenant_id = $1
    ${bitcoin ? `UNION ALL SELECT account_id, address, 'BITCOIN', 'EXTERNAL', NULL, linked_at
        FROM flofi_bitcoin_wallet_links WHERE tenant_id = $1` : ''}`;
}

function inventory(bitcoin: boolean) {
  return `WITH links AS (${links(bitcoin)})
    SELECT (SELECT count(*)::int FROM flofi_accounts WHERE tenant_id = $1) AS accounts,
      count(*)::int AS wallets,
      (SELECT count(*)::int FROM (SELECT account_id FROM links GROUP BY account_id HAVING count(*) > 1) m) AS "multiWalletAccounts",
      count(*) FILTER (WHERE provider = 'privy' AND origin <> 'EXTERNAL')::int AS privy,
      count(*) FILTER (WHERE origin = 'EXTERNAL')::int AS external,
      count(*) FILTER (WHERE ecosystem = 'EVM')::int AS evm,
      count(*) FILTER (WHERE ecosystem = 'SOLANA')::int AS solana,
      ${bitcoin ? "count(*) FILTER (WHERE ecosystem = 'BITCOIN')::int" : 'NULL::int'} AS bitcoin
    FROM links`;
}

// Only the proven owner counts, never recipients, additional claim wallets, individual steps or
// settlement transfers. As in the ledger, single-flow completion uses the reconciled projection's
// updated_at. Collapse recoveries onto their root before joining. Walk *up* via the tenant/run PK.
// Prior activity comes from retained history, never from the truncated dashboard sample.
// The fee ledger freezes a single run's completion time once; a later projection write
// (an attention flag, say) moves updated_at but never that recorded instant.
function activity(bitcoin: boolean, ledger: boolean) {
  const completed = ledger ? 'coalesce(f.execution_completed_at, r.updated_at)' : 'r.updated_at';
  return `WITH RECURSIVE links AS (${links(bitcoin)}),
    team AS (SELECT unnest($4::text[]) AS account_id UNION SELECT account_id FROM links WHERE address = ANY($5::text[])),
    chain AS (
      SELECT r.run_id, r.recovery_of, r.workflow_id, r.owner_account, ${completed} AS completed_at
      FROM execution_runs r
      ${ledger ? 'LEFT JOIN platform_fee_ledger f ON f.tenant_id = r.tenant_id AND f.run_id = r.run_id' : ''}
      WHERE r.tenant_id = $1 AND r.provenance = 'PUBLIC_MAINNET' AND ${completed} < $3
        AND r.status = ANY($6::text[]) AND NOT r.needs_observation AND r.has_evidence
      UNION
      SELECT p.run_id, p.recovery_of, p.workflow_id, c.owner_account, c.completed_at
      FROM chain c JOIN execution_runs p ON p.tenant_id = $1 AND p.run_id = c.recovery_of
    ), completed AS (
      SELECT DISTINCT ON (c.run_id) c.owner_account, c.completed_at
      FROM chain c
      WHERE c.recovery_of IS NULL AND c.workflow_id !~ '^wfr_' AND NOT starts_with(c.workflow_id, $7)
        AND NOT EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = $1 AND s.outcome->>'executionId' = c.run_id)
        AND NOT EXISTS (SELECT 1 FROM admin_run_facts f WHERE f.tenant_id = $1 AND f.run_id = c.run_id AND f.composition_of IS NOT NULL)
      ORDER BY c.run_id, c.completed_at
    ), all_completed AS (
      SELECT owner_account, completed_at FROM completed
      UNION ALL
      SELECT r.owner_account, r.completed_at
      FROM workflow_runs r JOIN mcp_handoffs h ON h.tenant_id = r.tenant_id AND h.handoff_id = r.handoff_id
      WHERE r.tenant_id = $1 AND r.state = 'COMPLETED' AND r.completed_at < $3 AND h.network_environment = 'MAINNET'
        AND EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id AND s.state = 'RECONCILED')
        AND NOT EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id
          AND (s.state NOT IN ('RECONCILED','SKIPPED') OR s.outcome->'evidence'->>'environment' = 'MOCKED'))
    ), attributed AS (
      SELECT c.*, CASE WHEN l.created_at <= c.completed_at THEN l.account_id END AS account_id
      FROM all_completed c LEFT JOIN links l ON l.address = c.owner_account
      WHERE (c.owner_account IS NULL OR NOT (c.owner_account = ANY($5::text[])))
        AND NOT EXISTS (SELECT 1 FROM team t WHERE t.account_id = l.account_id)
    ), cohort AS (
      SELECT account_id, min(completed_at) AS first_at FROM attributed WHERE account_id IS NOT NULL
      GROUP BY account_id HAVING max(completed_at) >= $2
    )
    SELECT count(*)::int AS "activeAccounts",
      count(*) FILTER (WHERE first_at >= $2)::int AS "newAccounts",
      count(*) FILTER (WHERE first_at < $2)::int AS "returningAccounts",
      (SELECT count(DISTINCT owner_account)::int FROM attributed WHERE completed_at >= $2) AS "activeWallets",
      (SELECT count(*)::int FROM attributed WHERE completed_at >= $2 AND owner_account IS NULL) AS unattributed,
      (SELECT count(*)::int FROM attributed WHERE completed_at >= $2 AND owner_account IS NOT NULL AND account_id IS NULL) AS unlinked
    FROM cohort`;
}

export async function loadUserMetrics(host: AdminHost, range: { from: Date; to: Date }, env: Env = process.env): Promise<UserMetrics | null> {
  const team = teamExclusions(env);
  const unavailable = { activeAccounts: null, activeWallets: null, newAccounts: null, returningAccounts: null, unattributed: null, unlinked: null };
  return host.db.transaction(async tx => {
    await tx.query("SET LOCAL statement_timeout = '4000'");
    const readable = (await tx.query<{ bitcoin: boolean | null; ledger: boolean | null }>(
      `SELECT has_table_privilege(to_regclass('public.flofi_bitcoin_wallet_links')::oid, 'SELECT') AS bitcoin,
        has_table_privilege(to_regclass('public.platform_fee_ledger')::oid, 'SELECT') AS ledger`)).rows[0];
    const bitcoin = readable?.bitcoin === true;
    const totals = (await tx.query<Inventory>(inventory(bitcoin), [host.tenantId])).rows[0];
    if (!totals) return null;
    if (!team || (!bitcoin && team.addresses.some(a => a.startsWith('bc1q')))) return { ...totals, ...unavailable };
    const active = await tx.query<Activity>(activity(bitcoin, readable?.ledger === true), [host.tenantId, range.from, range.to, team.accounts, team.addresses,
      [...COMPLETED_STATUSES], SETTLEMENT_WORKFLOW_PREFIX]);
    return { ...totals, ...(active.rows[0] ?? unavailable) };
  }).catch(() => null);
}

const bitcoinReadable = async (host: AdminHost) => (await host.db.query<{ ok: boolean | null }>(
  "SELECT has_table_privilege(to_regclass('public.flofi_bitcoin_wallet_links')::oid, 'SELECT') AS ok", [], 1200)).rows[0]?.ok === true;

// Use the same team identity rules for consented server analytics. Unknown
// exclusion configuration or an unreadable link source disables collection.
export async function teamMembership(host: AdminHost, accountId: string | null, env: Env): Promise<'TEAM' | 'OUTSIDE' | 'UNKNOWN'> {
  const team = teamExclusions(env);
  if (!team) return 'UNKNOWN';
  if (!accountId) return 'OUTSIDE';
  if (team.accounts.includes(accountId)) return 'TEAM';
  if (!team.addresses.length) return 'OUTSIDE';
  // Check Bitcoin links whenever readable (a legacy base58 address can look like Solana). If a
  // configured bc1q team wallet cannot be checked, treat the request as excluded.
  const bitcoin = await bitcoinReadable(host);
  if (!bitcoin && team.addresses.some(address => address.startsWith('bc1q'))) return 'UNKNOWN';
  const result = await host.db.query(`SELECT 1 FROM (${links(bitcoin)}) w
    WHERE account_id = $2 AND address = ANY($3::text[]) LIMIT 1`, [host.tenantId, accountId, team.addresses], 1200);
  return result.rowCount !== 0 ? 'TEAM' : 'OUTSIDE';
}

/** Every team account: the listed ones and those that hold a listed wallet. Null when the lists or the links cannot be read: no report counts the team as visitors. */
export async function teamAccounts(host: AdminHost, env: Env): Promise<readonly string[] | null> {
  const team = teamExclusions(env);
  if (!team) return null;
  if (!team.addresses.length) return team.accounts;
  try {
    const bitcoin = await bitcoinReadable(host);
    if (!bitcoin && team.addresses.some(address => address.startsWith('bc1q'))) return null;
    const held = await host.db.query<{ account_id: string }>(`SELECT DISTINCT account_id FROM (${links(bitcoin)}) w WHERE address = ANY($2::text[])`, [host.tenantId, team.addresses], 1200);
    return [...new Set([...team.accounts, ...held.rows.map(row => row.account_id)])];
  } catch { return null; }
}
