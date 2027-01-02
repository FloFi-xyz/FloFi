// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-ADMIN-001: the operator CLI's commands (`backend/admin-cli.ts`), importable by tests without starting the process. */
import { correctOrigin, originBackfill } from './analytics/origin-backfill.ts';
import { platformFeeActivation } from '../platform-fee/activation.ts';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate, type Database } from '@defi-workflow-engine/cloud-runtime';
import { indexRunFacts } from './analytics/indexer.ts';
import { historicalReconciliation } from './support/historical-reconciliation.ts';
import { supportPrivacyConfig } from './support/privacy.ts';
import { createAdminStore, recordAudit, type AdminRole } from './store.ts';
import { studioInstalled, studioReviewQueue } from '../studio/integration-store.ts';
import { activateRetention, applyRetention, completePrivacyRequest, decidePrivacyRequest, openPrivacyRequest, placeLegalHold, privacyAccess, privacyErase,
  releaseLegalHold, REQUEST_KINDS, RETENTION_POLICIES, retentionReport, revokeRetention, walletSubject, type RequestKind, type RetentionPolicy } from './privacy-ops.ts';

/**
 * BUILD-FLOFI-RECONCILIATION-PRIVACY-UX-001: privacy procedures (retention, legal holds, data-subject requests). A wallet is read from standard
 * input (never an argument: it would reach shell history and process lists); commands that need the admin key derive it from
 * FLOFI_ADMIN_SESSION_SECRET in the operator's environment and never print it.
 */
export const ADMIN_COMMANDS = ['grant', 'revoke', 'list', 'end-sessions', 'audit', 'index', 'retention-report', 'retention-activate', 'retention-revoke', 'retention-apply',
  'legal-hold', 'legal-hold-release', 'privacy-request', 'privacy-decide', 'privacy-access', 'privacy-erase', 'privacy-complete', 'finops-migrate', 'finops-sync-migrate', 'position-purge-migrate',
  'single-step-runs-migrate', 'workflow-run-purge-migrate', 'developer-projects-migrate', 'studio-migrate', 'studio-certification-migrate', 'studio-queue', 'reconcile-history',
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: 0037 (execution origins, platform fee ledger), the origin backfill/correction and fee accrual.
  'revenue-origins-migrate', 'origin-backfill', 'origin-correct', 'platform-fee-accrue',
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion): 0038 (the authorized platform fee basis).
  'revenue-collection-migrate',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: 0039 (owner deletion of never-authorized Kamino Lend / Jupiter Lend simulations).
  'lending-purge-migrate',
  // BTC-NATIVE-001: 0040 (Saved Recipients may hold a canonical Bitcoin Mainnet address).
  'bitcoin-recipients-migrate',
  // BUILD-BITCOIN-WALLET-002: 0041 (verified external Bitcoin wallet links).
  'bitcoin-wallet-links-migrate',
  // BUILD-FLOFI-CONVERSATION-HISTORY-001: 0042 (an account's opt-in conversation history).
  'conversation-history-migrate',
  // V2-UX-TRANSFERS-002: 0043 (a sender's private message on their own FloFi transfer).
  'transfer-messages-migrate',
  // BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): 0044 (automation notifications linked once per FloFi account).
  'account-notifications-migrate',
  'privacy-journal-migrate',
  'flight-followups-migrate', 'telegram-portfolio-migrate', 'automation-edits-migrate', 'bitcoin-wallet-link-types-migrate', 'knowledge-migrate', 'automation-wallets-migrate', 'scheduled-payments-migrate', 'ramp-migrate',
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: release attention flags whose only stopped tasks were evidence archives now archived (dry run unless --apply).
  'release-attention',
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-003: runs closed with a wallet batch of unknown outcome that a check has since proven never ran (dry run unless --apply).
  'settle-wallet-batches'] as const;
/** What the privacy commands need from the process, injected so tests never touch stdin or the environment. */
export type AdminCommandIo = { readonly env: Readonly<Record<string, string | undefined>>; readonly adminKey: () => Buffer; readonly wallet: () => Promise<string>;
  readonly now: () => Date };
export type AdminCommand = (typeof ADMIN_COMMANDS)[number];

const required = (value: string | undefined, flag: string) => { if (!value) throw new Error(`ARGUMENT_REQUIRED: --${flag}`); return value; };
export const limitOf = (value: string | undefined, fallback: number, max: number) => {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error('LIMIT_INVALID');
  return n;
};

const policyOf = (value: string | undefined): RetentionPolicy => {
  if (!RETENTION_POLICIES.includes(value as RetentionPolicy)) throw new Error(`ARGUMENT_REQUIRED: --policy ${RETENTION_POLICIES.join('|')}`);
  return value as RetentionPolicy;
};
const unavailableIo: AdminCommandIo = { env: {}, adminKey: () => { throw new Error('ADMIN_KEY_REQUIRED'); }, wallet: async () => { throw new Error('PRIVACY_WALLET_REQUIRED'); },
  now: () => new Date() };

export async function runAdminCommand(command: AdminCommand, values: Readonly<Record<string, string | boolean | undefined>>, db: Database,
  tenantId: string, io: AdminCommandIo = unavailableIo): Promise<Record<string, unknown>> {
  const flag = (name: string) => typeof values[name] === 'string' ? values[name] as string : undefined;
  const store = createAdminStore(db, tenantId);
  switch (command) {
    case 'grant': {
      const role = required(flag('role'), 'role');
      if (role !== 'VIEWER' && role !== 'OPERATOR') throw new Error('ADMIN_ROLE_INVALID: VIEWER or OPERATOR');
      return { principal: await store.grant({ account: required(flag('wallet'), 'wallet').toLowerCase(), role: role as AdminRole, label: flag('label') ?? null }) };
    }
    case 'revoke': return { principal: await store.revoke(required(flag('principal'), 'principal')) };
    case 'list': return { principals: await store.listPrincipals() };
    case 'end-sessions': return { sessionsEnded: await store.endAllSessions() };
    case 'audit': return { events: await store.recentAudit(limitOf(flag('limit'), 50, 200)) };
    // Reads run logs and writes only the derived analytics cache; never touches an execution.
    case 'index': return { index: await indexRunFacts(db, tenantId, { limit: limitOf(flag('limit'), 2_000, 50_000), budgetMs: 10 * 60_000 }) };
    case 'studio-queue': {
      if (!await studioInstalled(db)) throw new Error('STUDIO_REQUIRES_SCHEMA_35');
      return { pending: await studioReviewQueue(db, tenantId, limitOf(flag('limit'), 50, 200), io.now()) };
    }
    case 'finops-migrate':
    case 'finops-sync-migrate':
    case 'position-purge-migrate':
    case 'single-step-runs-migrate':
    case 'workflow-run-purge-migrate':
    case 'developer-projects-migrate':
    case 'studio-migrate':
    case 'studio-certification-migrate':
    case 'revenue-origins-migrate':
    case 'revenue-collection-migrate':
    case 'lending-purge-migrate':
    case 'bitcoin-recipients-migrate':
    case 'bitcoin-wallet-links-migrate':
    case 'conversation-history-migrate':
    case 'transfer-messages-migrate':
    case 'account-notifications-migrate':
    case 'privacy-journal-migrate':
    case 'automation-edits-migrate':
    case 'bitcoin-wallet-link-types-migrate':
    case 'knowledge-migrate':
    case 'automation-wallets-migrate':
    case 'scheduled-payments-migrate':
    case 'ramp-migrate':
    case 'telegram-portfolio-migrate':
    case 'flight-followups-migrate': {
      const edits = command === 'automation-edits-migrate', linkTypes = command === 'bitcoin-wallet-link-types-migrate', knowledge = command === 'knowledge-migrate', automationWallets = command === 'automation-wallets-migrate', scheduledPayments = command === 'scheduled-payments-migrate', ramp = command === 'ramp-migrate';
      const portfolio = command === 'telegram-portfolio-migrate';
      const activateSync = command === 'finops-sync-migrate', positionPurge = command === 'position-purge-migrate', singleStep = command === 'single-step-runs-migrate';
      const runPurge = command === 'workflow-run-purge-migrate';
      const projects = command === 'developer-projects-migrate';
      const studio = command === 'studio-migrate';
      const studioCertification = command === 'studio-certification-migrate';
      const revenue = command === 'revenue-origins-migrate', collection = command === 'revenue-collection-migrate';
      const lendingPurge = command === 'lending-purge-migrate', bitcoinRecipients = command === 'bitcoin-recipients-migrate';
      const walletLinks = command === 'bitcoin-wallet-links-migrate', conversations = command === 'conversation-history-migrate';
      const transferMessages = command === 'transfer-messages-migrate', accountNotifications = command === 'account-notifications-migrate';
      const privacyJournal = command === 'privacy-journal-migrate';
      const followups = command === 'flight-followups-migrate';
      // Reuse the untouched 0045 SQL. Either feature can be installed first on 44.
      const current = (ramp || scheduledPayments || automationWallets || knowledge || linkTypes || edits || portfolio || privacyJournal || followups) ? (await db.query<{ name: string }>('SELECT name FROM schema_migrations WHERE version=45')).rows[0]?.name : undefined;
      const flightFirst = current ? current === 'flight_followups' : followups;
      const count = ramp ? 25 : scheduledPayments ? 24 : automationWallets ? 23 : knowledge ? 22 : linkTypes ? 21 : edits ? 20 : portfolio ? 19 : (privacyJournal || followups) ? (flightFirst === followups ? 17 : 18) : accountNotifications ? 16 : transferMessages ? 15 : conversations ? 14 : walletLinks ? 13 : bitcoinRecipients ? 12 : lendingPurge ? 11 : collection ? 10 : revenue ? 9 : studioCertification ? 8 : studio ? 7 : projects ? 6 : runPurge ? 5 : singleStep ? 4 : positionPurge ? 3 : activateSync ? 2 : 1;
      const target = await db.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1');
      // BUILD-FLOFI-UNIVERSAL-ONRAMP-001: on exact schema 52 it applies only the certified 0053; on 53 a rerun applies nothing.
      if (ramp && (target.rows[0]?.version ?? 0) < 52) throw new Error('RAMP_REQUIRES_SCHEMA_52');
      // BUILD-FLOFI-AUTOMATION-SOLANA-003: on exact schema 51 it applies only the certified 0052; on 52 a rerun applies nothing.
      if (scheduledPayments && (target.rows[0]?.version ?? 0) < 51) throw new Error('SCHEDULED_PAYMENTS_REQUIRES_SCHEMA_51');
      // BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001: on exact schema 50 it applies only the certified 0051; on 51 a rerun applies nothing.
      if (automationWallets && (target.rows[0]?.version ?? 0) < 50) throw new Error('AUTOMATION_WALLETS_REQUIRES_SCHEMA_50');
      // BUILD-FLOFI-AGENTIC-RAG-001: on exact schema 49 it applies only the certified 0050; on 50 a rerun applies nothing.
      if (knowledge && (target.rows[0]?.version ?? 0) < 49) throw new Error('KNOWLEDGE_REQUIRES_SCHEMA_49');
      // BUILD-BITCOIN-WALLET-005: on exact schema 48 it applies only the certified 0049; on 49 a rerun applies nothing.
      if (linkTypes && (target.rows[0]?.version ?? 0) < 48) throw new Error('BITCOIN_WALLET_LINK_TYPES_REQUIRES_SCHEMA_48');
      if (edits && (target.rows[0]?.version ?? 0) < 47) throw new Error('AUTOMATION_EDITS_REQUIRES_SCHEMA_47');
      if (portfolio && (target.rows[0]?.version ?? 0) < 46) throw new Error('TELEGRAM_PORTFOLIO_REQUIRES_SCHEMA_46');
      if (activateSync && (target.rows[0]?.version ?? 0) < 29) throw new Error('FINOPS_LEDGER_NOT_MIGRATED');
      // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: 0031 follows the optional FinOps 0029/0030, which keep their own owner-run procedures; this
      // command never applies them implicitly. On exact schema 30 it applies only the certified 0031; on 31 a rerun applies nothing.
      if (positionPurge && (target.rows[0]?.version ?? 0) < 30) throw new Error('POSITION_PURGE_REQUIRES_SCHEMA_30');
      // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: 0032 follows 0029–0031, each activated by its own owner-run procedure; this command never
      // applies them implicitly. On exact schema 31 it applies only the certified 0032; on 32 a rerun applies nothing.
      if (singleStep && (target.rows[0]?.version ?? 0) < 31) throw new Error('SINGLE_STEP_RUNS_REQUIRES_SCHEMA_31');
      // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): 0033 follows 0029–0032, each activated by its own owner-run procedure;
      // this command never applies them implicitly. On exact schema 32 it applies only the certified 0033; on 33 a rerun applies nothing.
      if (runPurge && (target.rows[0]?.version ?? 0) < 32) throw new Error('WORKFLOW_RUN_PURGE_REQUIRES_SCHEMA_32');
      if (projects && (target.rows[0]?.version ?? 0) < 33) throw new Error('DEVELOPER_PROJECTS_REQUIRES_SCHEMA_33');
      if (studio && (target.rows[0]?.version ?? 0) < 34) throw new Error('STUDIO_REQUIRES_SCHEMA_34');
      if (studioCertification && (target.rows[0]?.version ?? 0) < 35) throw new Error('STUDIO_CERTIFICATION_REQUIRES_SCHEMA_35');
      // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: 0037 follows 0029–0036, each activated by its own owner-run procedure; this command never applies
      // them implicitly. On exact schema 36 it applies only the certified 0037; on 37 a rerun applies nothing.
      if (revenue && (target.rows[0]?.version ?? 0) < 36) throw new Error('REVENUE_ORIGINS_REQUIRES_SCHEMA_36');
      // 0038 follows 0037 (its own owner-run procedure): on exact schema 37 only 0038 is applied; on 38 a rerun applies nothing.
      if (collection && (target.rows[0]?.version ?? 0) < 37) throw new Error('REVENUE_COLLECTION_REQUIRES_SCHEMA_37');
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: 0039 follows 0029–0038, each activated by its own owner-run procedure; this command never applies
      // them implicitly. On exact schema 38 it applies only the certified 0039; on 39 a rerun applies nothing.
      if (lendingPurge && (target.rows[0]?.version ?? 0) < 38) throw new Error('LENDING_PURGE_REQUIRES_SCHEMA_38');
      // BTC-NATIVE-001: 0040 follows 0029–0039, each activated by its own owner-run procedure; this command never applies them implicitly. On
      // exact schema 39 it applies only the certified 0040; on 40 a rerun applies nothing.
      if (bitcoinRecipients && (target.rows[0]?.version ?? 0) < 39) throw new Error('BITCOIN_RECIPIENTS_REQUIRES_SCHEMA_39');
      // BUILD-BITCOIN-WALLET-002: 0041 follows 0029–0040, each activated by its own owner-run procedure; this command never applies them
      // implicitly. On exact schema 40 it applies only the certified 0041; on 41 a rerun applies nothing.
      if (walletLinks && (target.rows[0]?.version ?? 0) < 40) throw new Error('BITCOIN_WALLET_LINKS_REQUIRES_SCHEMA_40');
      // BUILD-FLOFI-CONVERSATION-HISTORY-001: 0042 follows 0029–0041, each activated by its own owner-run procedure; this command never applies them
      // implicitly. On exact schema 41 it applies only the certified 0042; on 42 a rerun applies nothing.
      if (conversations && (target.rows[0]?.version ?? 0) < 41) throw new Error('CONVERSATION_HISTORY_REQUIRES_SCHEMA_41');
      // V2-UX-TRANSFERS-002: 0043 follows 0029–0042, each activated by its own owner-run procedure; this command never applies them implicitly. On
      // exact schema 42 it applies only the certified 0043; on 43 a rerun applies nothing.
      if (transferMessages && (target.rows[0]?.version ?? 0) < 42) throw new Error('TRANSFER_MESSAGES_REQUIRES_SCHEMA_42');
      // BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): 0044 follows 0029–0043, each activated by its own owner-run procedure; this command never
      // applies them implicitly. On exact schema 43 it applies only the certified 0044; on 44 a rerun applies nothing.
      if (accountNotifications && (target.rows[0]?.version ?? 0) < 43) throw new Error('ACCOUNT_NOTIFICATIONS_REQUIRES_SCHEMA_43');
      // BUILD-PRIVACY-008 (P03/P07): 0045 follows 0029–0044, each activated by its own owner-run procedure; this command never applies them
      // implicitly. On exact schema 44 it applies only the certified 0045; on 45 a rerun applies nothing.
      if (privacyJournal && (target.rows[0]?.version ?? 0) < 44) throw new Error('PRIVACY_JOURNAL_REQUIRES_SCHEMA_44');
      // BUILD-ADMIN-V2-001: 0045 follows 0029–0044 the same way. On exact schema 44 it applies only the certified 0045; on 45 a rerun applies nothing.
      if (followups && (target.rows[0]?.version ?? 0) < 44) throw new Error('FLIGHT_FOLLOWUPS_REQUIRES_SCHEMA_44');
      const migrations = await loadMigrations();
      // A command whose last migration is already applied verifies a newer certified schema against the shipped history (and the base-28
      // certificate) and leaves it alone: e.g. `finops-sync-migrate` on schema 31, or `single-step-runs-migrate` on schema 33.
      if ((target.rows[0]?.version ?? 0) > 28 + count) return { applied: await migrate(db, migrations) };
      const identities = certifiedForwardHistory(flightFirst).slice(0, count);
      if (ramp && identities.at(-1)?.name !== 'ramp_operations') throw new Error('RAMP_MIGRATION_NOT_CERTIFIED');
      if (scheduledPayments && identities.at(-1)?.name !== 'scheduled_payments') throw new Error('SCHEDULED_PAYMENTS_MIGRATION_NOT_CERTIFIED');
      if (automationWallets && identities.at(-1)?.name !== 'automation_wallets') throw new Error('AUTOMATION_WALLETS_MIGRATION_NOT_CERTIFIED');
      if (knowledge && identities.at(-1)?.name !== 'knowledge') throw new Error('KNOWLEDGE_MIGRATION_NOT_CERTIFIED');
      if (linkTypes && identities.at(-1)?.name !== 'bitcoin_wallet_link_types') throw new Error('BITCOIN_WALLET_LINK_TYPES_MIGRATION_NOT_CERTIFIED');
      if (edits && identities.at(-1)?.name !== 'automation_edits') throw new Error('AUTOMATION_EDITS_MIGRATION_NOT_CERTIFIED');
      if (portfolio && identities.at(-1)?.name !== 'telegram_portfolio_grants') throw new Error('TELEGRAM_PORTFOLIO_MIGRATION_NOT_CERTIFIED');
      if (identities?.length !== count || (singleStep && identities[3]?.name !== 'single_step_runs') || (runPurge && identities[4]?.name !== 'workflow_run_purge')
        || (projects && identities[5]?.name !== 'developer_project_ownership') || (studio && identities[6]?.name !== 'studio_integrations')
        || (studioCertification && identities[7]?.name !== 'studio_certification') || (revenue && identities[8]?.name !== 'execution_origins_platform_fees')
        || (collection && identities[9]?.name !== 'platform_fee_authorizations') || (lendingPurge && identities[10]?.name !== 'lending_history_purge')
        || (bitcoinRecipients && identities[11]?.name !== 'bitcoin_recipients') || (walletLinks && identities[12]?.name !== 'bitcoin_wallet_links')
        || (conversations && identities[13]?.name !== 'conversation_history') || (transferMessages && identities[14]?.name !== 'transfer_messages')
        || (accountNotifications && identities[15]?.name !== 'account_notification_links') || (followups && identities.at(-1)?.name !== 'flight_followups')
        || (privacyJournal && identities.at(-1)?.name !== 'privacy_journal'))
        throw new Error(followups ? 'FLIGHT_FOLLOWUPS_MIGRATION_NOT_CERTIFIED' : privacyJournal ? 'PRIVACY_JOURNAL_MIGRATION_NOT_CERTIFIED' : accountNotifications ? 'ACCOUNT_NOTIFICATIONS_MIGRATION_NOT_CERTIFIED' : transferMessages ? 'TRANSFER_MESSAGES_MIGRATION_NOT_CERTIFIED' : conversations ? 'CONVERSATION_HISTORY_MIGRATION_NOT_CERTIFIED' : walletLinks ? 'BITCOIN_WALLET_LINKS_MIGRATION_NOT_CERTIFIED' : bitcoinRecipients ? 'BITCOIN_RECIPIENTS_MIGRATION_NOT_CERTIFIED' : lendingPurge ? 'LENDING_PURGE_MIGRATION_NOT_CERTIFIED' : collection ? 'REVENUE_COLLECTION_MIGRATION_NOT_CERTIFIED' : revenue ? 'REVENUE_ORIGINS_MIGRATION_NOT_CERTIFIED' : studioCertification ? 'STUDIO_CERTIFICATION_MIGRATION_NOT_CERTIFIED' : studio ? 'STUDIO_MIGRATION_NOT_CERTIFIED' : projects ? 'DEVELOPER_PROJECTS_MIGRATION_NOT_CERTIFIED' : runPurge ? 'WORKFLOW_RUN_PURGE_MIGRATION_NOT_CERTIFIED' : singleStep ? 'SINGLE_STEP_RUNS_MIGRATION_NOT_CERTIFIED'
          : positionPurge ? 'POSITION_PURGE_MIGRATION_NOT_CERTIFIED' : 'FINOPS_MIGRATION_NOT_CERTIFIED');
      // A later release that ships 0029/0030 in its own migration list applies them as ordinary migrations; never twice.
      const migrationsToApply = await Promise.all(identities.filter(identity => !migrations.some(shipped => shipped.version === identity.version)).map(async identity => {
        const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8');
        if (createHash('sha256').update(sql).digest('hex') !== identity.sha256)
          throw new Error(identity.version === 53 ? 'RAMP_MIGRATION_DIGEST_MISMATCH' : identity.version === 52 ? 'SCHEDULED_PAYMENTS_MIGRATION_DIGEST_MISMATCH' : identity.version === 51 ? 'AUTOMATION_WALLETS_MIGRATION_DIGEST_MISMATCH' : identity.version === 50 ? 'KNOWLEDGE_MIGRATION_DIGEST_MISMATCH' : identity.version === 49 ? 'BITCOIN_WALLET_LINK_TYPES_MIGRATION_DIGEST_MISMATCH' : identity.version === 48 ? 'AUTOMATION_EDITS_MIGRATION_DIGEST_MISMATCH' : identity.version === 47 ? 'TELEGRAM_PORTFOLIO_MIGRATION_DIGEST_MISMATCH' : identity.name === 'flight_followups' ? 'FLIGHT_FOLLOWUPS_MIGRATION_DIGEST_MISMATCH' : identity.name === 'privacy_journal' ? 'PRIVACY_JOURNAL_MIGRATION_DIGEST_MISMATCH' : identity.version === 44 ? 'ACCOUNT_NOTIFICATIONS_MIGRATION_DIGEST_MISMATCH' : identity.version === 43 ? 'TRANSFER_MESSAGES_MIGRATION_DIGEST_MISMATCH' : identity.version === 42 ? 'CONVERSATION_HISTORY_MIGRATION_DIGEST_MISMATCH' : identity.version === 41 ? 'BITCOIN_WALLET_LINKS_MIGRATION_DIGEST_MISMATCH' : identity.version === 40 ? 'BITCOIN_RECIPIENTS_MIGRATION_DIGEST_MISMATCH' : identity.version === 39 ? 'LENDING_PURGE_MIGRATION_DIGEST_MISMATCH' : identity.version === 38 ? 'REVENUE_COLLECTION_MIGRATION_DIGEST_MISMATCH' : identity.version === 37 ? 'REVENUE_ORIGINS_MIGRATION_DIGEST_MISMATCH' : identity.version === 36 ? 'STUDIO_CERTIFICATION_MIGRATION_DIGEST_MISMATCH' : identity.version === 35 ? 'STUDIO_MIGRATION_DIGEST_MISMATCH' : identity.version === 34 ? 'DEVELOPER_PROJECTS_MIGRATION_DIGEST_MISMATCH' : identity.version === 33 ? 'WORKFLOW_RUN_PURGE_MIGRATION_DIGEST_MISMATCH' : identity.version === 32 ? 'SINGLE_STEP_RUNS_MIGRATION_DIGEST_MISMATCH'
            : identity.version === 31 ? 'POSITION_PURGE_MIGRATION_DIGEST_MISMATCH' : 'FINOPS_MIGRATION_DIGEST_MISMATCH');
        return { ...identity, sql };
      }));
      return { applied: await migrate(db, [...migrations, ...migrationsToApply]) };
    }
    // BUILD-FLOFI-FINOPS-AUTOMATED-SYNC-002 P0: dry run unless --apply; then only the audited, read-only resume-observation recovery per run.
    case 'reconcile-history': {
      const apply = values.apply === true;
      if (values['all-flows'] === true && flag('flow')) throw new Error('HISTORICAL_RECONCILIATION_REQUEST_INVALID');
      return { reconciliation: await historicalReconciliation({ db, tenantId }, { flow: flag('flow') ?? (values['all-flows'] === true || flag('run') ? null : 'crosschain-universal'),
        ...flag('after-run') ? { after: flag('after-run')! } : {}, ...flag('run') ? { runId: flag('run')! } : {},
        ...flag('code') ? { codes: flag('code')!.split(',').map(code => code.trim()) } : {}, limit: limitOf(flag('limit'), 100, 500), now: io.now(),
        ...apply ? { apply: { approvalRef: required(flag('approval-ref'), 'approval-ref'), reason: required(flag('reason'), 'reason'), actor: 'cli',
          textRetentionDays: supportPrivacyConfig(io.env).textRetentionDays } } : {} }) };
    }
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: dry run unless --apply; then one audited, re-checked release per run (src/admin/support/attention-release.ts).
    case 'release-attention': {
      const { releaseResolvedAttention } = await import('./support/attention-release.ts');
      return { release: await releaseResolvedAttention({ db, tenantId }, { limit: limitOf(flag('limit'), 100, 500), now: io.now(),
        ...flag('run') ? { runId: flag('run')! } : {},
        ...values.apply === true ? { apply: { approvalRef: required(flag('approval-ref'), 'approval-ref'), actor: 'cli' } } : {} }) };
    }
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-003: dry run unless --apply; then ONE approved run is queued for the worker's own proof (src/admin/support/wallet-batch-recovery.ts).
    case 'settle-wallet-batches': {
      const { settleWalletBatches } = await import('./support/wallet-batch-recovery.ts');
      return { settlement: await settleWalletBatches({ db, tenantId }, { limit: limitOf(flag('limit'), 100, 500), now: io.now(), ...flag('run') ? { runId: flag('run')! } : {},
        ...values.apply === true ? { apply: { approvalRef: required(flag('approval-ref'), 'approval-ref'), actor: 'cli' } } : {} }) };
    }
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: dry run unless --apply; then only missing origins, with an approval reference and an audit event.
    case 'origin-backfill': {
      const since = flag('approvals-complete-since');
      return { backfill: await originBackfill({ db, tenantId }, { now: io.now(), ...since ? { approvalsCompleteSince: new Date(since) } : {},
        approvalsNeverPurged: values['assert-approvals-never-purged'] === true,
        ...values.apply === true ? { apply: { approvalRef: required(flag('approval-ref'), 'approval-ref'), actor: 'cli' as const } } : {} }) };
    }
    case 'origin-correct': return { correction: await correctOrigin({ db, tenantId }, { runId: required(flag('run'), 'run'), origin: required(flag('origin'), 'origin'),
      approvalRef: required(flag('approval-ref'), 'approval-ref'), reasonCode: required(flag('reason-code'), 'reason-code'), actor: 'cli' }) };
    // Dry run unless --apply. Records what completed executions owe; never collects or moves funds (collection is not implemented).
    // The ledger composes workflows with the shared engine: loaded only here (plain Node needs `backend/source-resolution.ts` for it).
    case 'platform-fee-accrue': {
      // flofi-security review: ledger rows are permanent, so --apply needs an approval reference and leaves an audit event (closed counts only).
      const apply = values.apply === true, approvalRef = apply ? required(flag('approval-ref'), 'approval-ref') : null;
      if (approvalRef !== null && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/.test(approvalRef)) throw new Error('ARGUMENT_REQUIRED: --approval-ref');
      const { accruePlatformFees } = await import('../platform-fee/ledger.ts');
      const accrual = await accruePlatformFees(db, tenantId, platformFeeActivation(io.env), { apply, limit: limitOf(flag('limit'), 200, 1_000) });
      if (approvalRef !== null) await recordAudit(db, tenantId, { actor: 'cli', kind: 'PLATFORM_FEES_ACCRUED', outcome: accrual.code ? 'REFUSED' : 'OK', code: accrual.code,
        target: 'approval:' + createHash('sha256').update(approvalRef).digest('hex').slice(0, 32),
        detail: { examined: accrual.examined, recorded: accrual.recorded, deferred: accrual.deferred,
          ...Object.fromEntries(Object.entries(accrual.byState).map(([k, v]) => ['state_' + k, v ?? 0])) } });
      return { accrual };
    }
    // Read-only dry run: nothing is deleted.
    case 'retention-report': return { report: await retentionReport(db, tenantId, io.env, io.now()) };
    case 'retention-activate': return { activation: await activateRetention(db, tenantId, policyOf(flag('policy')), Number(required(flag('days'), 'days')),
      required(flag('approval-ref'), 'approval-ref')) };
    case 'retention-revoke': return { revocation: await revokeRetention(db, tenantId, policyOf(flag('policy'))) };
    case 'retention-apply': return { applied: await applyRetention(db, tenantId, policyOf(flag('policy')), io.now(), limitOf(flag('limit'), 5_000, 50_000)) };
    case 'legal-hold': return { hold: await placeLegalHold(db, tenantId, { scope: required(flag('scope'), 'scope'), value: flag('value') ?? null,
      reasonCode: required(flag('reason-code'), 'reason-code'), approvalRef: required(flag('approval-ref'), 'approval-ref') }) };
    case 'legal-hold-release': return { hold: await releaseLegalHold(db, tenantId, required(flag('hold'), 'hold'), required(flag('approval-ref'), 'approval-ref')) };
    case 'privacy-request': {
      const kind = required(flag('kind'), 'kind') as RequestKind, subjectKind = required(flag('subject-kind'), 'subject-kind');
      if (!REQUEST_KINDS.includes(kind)) throw new Error(`ARGUMENT_REQUIRED: --kind ${REQUEST_KINDS.join('|')}`);
      if (subjectKind === 'WALLET') return { request: await openPrivacyRequest(db, tenantId, kind, { kind: 'WALLET', ref: walletSubject(io.adminKey(), await io.wallet()).ref }) };
      if (subjectKind === 'ADMIN_PRINCIPAL') return { request: await openPrivacyRequest(db, tenantId, kind, { kind: 'ADMIN_PRINCIPAL', ref: required(flag('principal'), 'principal') }) };
      throw new Error('ARGUMENT_REQUIRED: --subject-kind WALLET|ADMIN_PRINCIPAL');
    }
    case 'privacy-decide': {
      const decision = required(flag('decision'), 'decision');
      if (decision !== 'APPROVED' && decision !== 'REJECTED') throw new Error('ARGUMENT_REQUIRED: --decision APPROVED|REJECTED');
      return { request: await decidePrivacyRequest(db, tenantId, required(flag('request'), 'request'), decision, required(flag('code'), 'code'), required(flag('approval-ref'), 'approval-ref')) };
    }
    case 'privacy-access': return { access: await privacyAccess(db, tenantId, required(flag('request'), 'request'), values['wallet-stdin'] ? io.adminKey() : null,
      values['wallet-stdin'] ? await io.wallet() : null, values['include-text'] === true) };
    case 'privacy-erase': return { erasure: await privacyErase(db, tenantId, required(flag('request'), 'request'), values['wallet-stdin'] ? io.adminKey() : null,
      values['wallet-stdin'] ? await io.wallet() : null) };
    case 'privacy-complete': return { request: await completePrivacyRequest(db, tenantId, required(flag('request'), 'request'), required(flag('code'), 'code')) };
  }
}
