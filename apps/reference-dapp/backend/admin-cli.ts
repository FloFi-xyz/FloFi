// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-ADMIN-001: the operator CLI for the private FloFi Admin console, run directly by Node 24's TypeScript support. It is the only
 * way to grant or revoke administrator access: the console itself cannot create or elevate an administrator.
 *
 *   node apps/reference-dapp/backend/admin-cli.ts <command> (--tenant <id> | --preview-branch <branch>) [options]
 *
 *   grant         --wallet <0x…> --role VIEWER|OPERATOR [--label <name>]   a new ACTIVE grant for an EVM wallet (one per wallet)
 *   revoke        --principal <adm_…>                                     revokes the grant and ends its open sessions at once
 *   list                                                                  every grant (ids, wallet, role, state)
 *   end-sessions                                                          ends every open admin session (grants stay)
 *   audit         [--limit 50]                                            the latest admin audit events (closed codes and ids only)
 *   index         [--limit 2000]                                          fills the analytics facts cache from executed runs' records (read-only on runs)
 *   finops-migrate / finops-sync-migrate                                applies certified 0029 or 0030 after certificate rollout
 *   position-purge-migrate                                                applies certified 0031 on exact schema 30 (never 0029/0030)
 *   single-step-runs-migrate                                              applies certified 0032 on exact schema 31 (never 0029–0031)
 *   workflow-run-purge-migrate                                            applies certified 0033 on exact schema 32 (never 0029–0032)
 *   developer-projects-migrate                                          applies certified 0034 on exact schema 33
 *   studio-migrate                                                      applies certified 0035 on exact schema 34
 *   studio-certification-migrate                                        applies certified 0036 on exact schema 35
 *   revenue-origins-migrate                                             applies certified 0037 on exact schema 36 (execution origins, fee ledger)
 *   revenue-collection-migrate                                          applies certified 0038 on exact schema 37 (authorized fee basis)
 *   lending-purge-migrate                                               applies certified 0039 on exact schema 38 (lending History deletion)
 *   bitcoin-recipients-migrate                                          applies certified 0040 on exact schema 39 (Bitcoin saved recipients)
 *   bitcoin-wallet-links-migrate                                        applies certified 0041 on exact schema 40 (verified Bitcoin wallet links)
 *   conversation-history-migrate                                        applies certified 0042 on exact schema 41 (opt-in conversation history)
 *   transfer-messages-migrate                                           applies certified 0043 on exact schema 42 (private transfer messages)
 *   account-notifications-migrate                                       applies certified 0044 on exact schema 43 (account-level notification links)
 *   privacy-journal-migrate                                             applies certified 0045 on exact schema 44 (an account's sealed Cloak journal)
 *   telegram-portfolio-migrate                                         applies certified 0047 on schema 46
 *   automation-edits-migrate                                           applies certified 0048 on schema 47
 *   bitcoin-wallet-link-types-migrate                                  applies certified 0049 on schema 48
 *   knowledge-migrate                                                  applies certified 0050 on schema 49 (published documentation for the assistant)
 *   automation-wallets-migrate                                         applies certified 0051 on schema 50 (the automation wallet mechanism)
 *   scheduled-payments-migrate                                         applies certified 0052 on schema 51 (scheduled Solana payments)
 *   ramp-migrate                                                       applies certified 0053 on schema 52 (purchases with fiat money)
 *   flight-followups-migrate                                             applies certified 0045 on exact schema 44 (operator campaign messages)
 *   origin-backfill [--approvals-complete-since ISO] [--assert-approvals-never-purged] [--apply --approval-ref REF]
 *                                                                         dry run by default; --apply records only missing origins (audited)
 *   origin-correct --run <run id> --origin <origin> --reason-code <CODE> --approval-ref <ref>
 *   platform-fee-accrue [--limit 200] [--apply]                           dry run by default; records what completed executions owe (no collection)
 *   studio-queue  [--limit 50]                                            reads pending Studio submissions for the selected tenant
 *   reconcile-history [--flow crosschain-universal | --all-flows] [--code A,B] [--limit 100] [--after-run ID | --run ID] [--apply --approval-ref REF --reason TEXT]
 *                                                                         dry run by default; --apply queues read-only re-observation (no transaction)
 *   release-attention [--run ID] [--limit 100] [--apply --approval-ref REF]
 *                                                                         dry run by default; --apply releases attention flags set only by stopped
 *                                                                         evidence archives whose bundle is now archived (audited; nothing else changes)
 *   settle-wallet-batches [--limit 100] [--run ID [--apply --approval-ref REF]]
 *                                                                         dry run by default; --apply queues ONE run, whose last Support check proved that its
 *                                                                         wallet batch never ran, for the worker's own proof (audited; no record is changed)
 *
 * BUILD-FLOFI-RECONCILIATION-PRIVACY-UX-001 — privacy procedures (docs/deploy/ADMIN.md#privacy-and-retention). Nothing is deleted without an
 * approval reference; a wallet is read from standard input (`--wallet-stdin`), never from an argument.
 *   retention-report                                                       dry run: what each policy would remove now (deletes nothing)
 *   retention-activate --policy SUPPORT_TEXT|LOOKUP_KEYS --days N --approval-ref <ref>
 *   retention-revoke   --policy …          retention-apply --policy … [--limit 5000]
 *   legal-hold         --scope TENANT|RUN|LOOKUP_PERIOD [--value <run id|2026-Q4>] --reason-code <CODE> --approval-ref <ref>
 *   legal-hold-release --hold <lgh_…> --approval-ref <ref>
 *   privacy-request    --kind ACCESS|CORRECTION|ERASURE|OBJECTION|RESTRICTION --subject-kind WALLET (--wallet-stdin) | ADMIN_PRINCIPAL --principal <adm_…>
 *   privacy-decide     --request <dsr_…> --decision APPROVED|REJECTED --code <CODE> --approval-ref <ref>
 *   privacy-access     --request <dsr_…> [--wallet-stdin] [--include-text]      privacy-erase --request <dsr_…> [--wallet-stdin]
 *   privacy-complete   --request <dsr_…> --code <CODE>                          (correction, objection, restriction)
 *
 * Environment: DATABASE_ADMIN_OPERATIONS_URL, or DATABASE_MIGRATION_URL for migration commands. The tenant is explicit: production/local `--tenant default`, a Vercel Preview
 * `--preview-branch <git branch>`. No secret is printed; only the privacy commands that need the admin key read FLOFI_ADMIN_SESSION_SECRET. Like `main.ts`, it runs on plain Node: every module it reaches imports
 * with explicit extensions (`backend/admin-cli.test.ts`).
 */
import { parseArgs } from 'node:util';
import { assertSchemaCompatible, createDatabase, ensureTenant, SHIPPED_MIGRATIONS } from '@defi-workflow-engine/cloud-runtime';
import { deploymentEnvironment, deploymentTenant } from '../src/server/deployment.ts';
import { ADMIN_COMMANDS, runAdminCommand, type AdminCommand } from '../src/admin/cli-commands.ts';
import { readOnlySnapshot } from '../src/admin/support/historical-reconciliation.ts';
import { installSourceResolution } from './source-resolution.ts';
import { adminConfig } from '../src/admin/config.ts';
import { assertDedicatedPreviewDatabase } from './preview-migration.ts';

/** The wallet of a data-subject request: the first line of standard input (so it never reaches shell history or the process list). */
async function readWallet(): Promise<string> {
  if (process.stdin.isTTY) process.stderr.write('Wallet address (not echoed to logs): ');
  let text = '';
  for await (const chunk of process.stdin) { text += String(chunk); if (text.includes('\n') || text.length > 200) break; }
  return text.split('\n')[0]!.trim();
}
/** The admin key, from the operator's FLOFI_ADMIN_SESSION_SECRET exactly as the console derives it. Never printed. */
function adminKey(): Buffer {
  const config = adminConfig({ ...process.env, FLOFI_ADMIN: 'enabled' });
  if (!config.enabled) throw new Error('ADMIN_KEY_REQUIRED: set FLOFI_ADMIN_SESSION_SECRET in this shell');
  return config.key;
}

function tenantOf(values: { tenant?: string | undefined; 'preview-branch'?: string | undefined }): string {
  if (Boolean(values.tenant) === Boolean(values['preview-branch'])) throw new Error('TENANT_REQUIRED: pass exactly one of --tenant or --preview-branch');
  return values.tenant ? deploymentTenant({ TENANT_ID: values.tenant }) : deploymentTenant({ VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: values['preview-branch'] });
}

async function main(): Promise<void> {
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: `platform-fee-accrue` loads the shared engine (bundler-style imports) on plain Node.
  installSourceResolution();
  const [command, ...rest] = process.argv.slice(2);
  if (!command || !(ADMIN_COMMANDS as readonly string[]).includes(command)) throw new Error(`COMMAND_INVALID: one of the ${ADMIN_COMMANDS.length} commands listed at the top of backend/admin-cli.ts`);
  const { values } = parseArgs({ args: rest, strict: true, allowPositionals: false, options: { tenant: { type: 'string' }, 'preview-branch': { type: 'string' },
    wallet: { type: 'string' }, role: { type: 'string' }, label: { type: 'string' }, principal: { type: 'string' }, limit: { type: 'string' },
    policy: { type: 'string' }, days: { type: 'string' }, 'approval-ref': { type: 'string' }, scope: { type: 'string' }, value: { type: 'string' },
    'reason-code': { type: 'string' }, hold: { type: 'string' }, kind: { type: 'string' }, 'subject-kind': { type: 'string' }, request: { type: 'string' },
    decision: { type: 'string' }, code: { type: 'string' }, 'include-text': { type: 'boolean' }, 'wallet-stdin': { type: 'boolean' },
    flow: { type: 'string' }, 'all-flows': { type: 'boolean' }, 'after-run': { type: 'string' }, reason: { type: 'string' }, apply: { type: 'boolean' }, run: { type: 'string' }, origin: { type: 'string' },
    'approvals-complete-since': { type: 'string' }, 'assert-approvals-never-purged': { type: 'boolean' } } });
  const migration = command === 'finops-migrate' || command === 'finops-sync-migrate' || command === 'position-purge-migrate'
    || command === 'single-step-runs-migrate' || command === 'workflow-run-purge-migrate' || command === 'developer-projects-migrate'
    || command === 'studio-migrate' || command === 'studio-certification-migrate' || command === 'revenue-origins-migrate'
    || command === 'revenue-collection-migrate' || command === 'lending-purge-migrate' || command === 'bitcoin-recipients-migrate'
    || command === 'bitcoin-wallet-links-migrate' || command === 'conversation-history-migrate' || command === 'transfer-messages-migrate'
    || command === 'account-notifications-migrate' || command === 'privacy-journal-migrate' || command === 'flight-followups-migrate' || command === 'telegram-portfolio-migrate' || command === 'automation-edits-migrate' || command === 'bitcoin-wallet-link-types-migrate' || command === 'knowledge-migrate' || command === 'automation-wallets-migrate' || command === 'scheduled-payments-migrate' || command === 'ramp-migrate';
  const connection = migration ? 'DATABASE_MIGRATION_URL' : 'DATABASE_ADMIN_OPERATIONS_URL';
  const tenantId = tenantOf(values), databaseUrl = process.env[connection] ?? '';
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) throw new Error(`${connection}_REQUIRED`);
  const db = createDatabase({ connectionString: databaseUrl, maxConnections: 2, applicationName: 'flofi-admin-cli' });
  try {
    if (migration && (values['preview-branch'] || deploymentEnvironment(process.env) === 'preview')) {
      await assertDedicatedPreviewDatabase(db);
    }
    await assertSchemaCompatible(db, SHIPPED_MIGRATIONS);
    // A dry run of a repair command reads one READ ONLY snapshot: it cannot write even by mistake.
    const repair = command === 'reconcile-history' || command === 'release-attention' || command === 'settle-wallet-batches', readOnlyReconciliation = repair && !values.apply;
    const run = (database: typeof db) => runAdminCommand(command as AdminCommand, values, database, tenantId,
      { env: process.env, adminKey, wallet: readWallet, now: () => new Date() });
    if (!repair) await ensureTenant(db, tenantId);
    const out = readOnlyReconciliation ? await readOnlySnapshot(db, run) : await run(db);
    process.stdout.write(JSON.stringify({ tenantId, ...out }, null, 2) + '\n');
  } finally { await db.close(); }
}

main().catch(error => {
  // A fixed code (and the argument it names), never a stack, a connection string or a secret.
  const code = (error as { code?: unknown }).code;
  const message = typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS') ? 'ARGUMENTS_INVALID'
    : error instanceof Error && /^[A-Z][A-Z0-9_]{2,80}(: [^\n]{0,200})?$/.test(error.message) ? error.message : 'ADMIN_CLI_FAILED';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});
