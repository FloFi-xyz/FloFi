// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTH-WALLETS-001: durable FloFi accounts (PostgreSQL, migrations 0018 and, for Privy, 0019).
 *
 * Every statement is scoped by the deployment tenant and, after sign-in, by the verified account id: a guessed account,
 * session or wallet id from another account is never sufficient. Identities are unique per tenant and are never merged or moved
 * implicitly — linking an identity that already belongs to another account fails closed. The store holds no secret: only
 * identity subjects, session records and public wallet metadata (see the migration's CHECK constraints).
 */
import { CERTIFIED_FORWARD_MIGRATIONS, isUniqueViolation, type Database, type Queryable } from '@defi-workflow-engine/cloud-runtime';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { isBitcoinOwnerAddress } from '../server/bitcoin-wallet/owner-script.ts';
import { accountWalletId, ACCOUNT_ID, canonicalAddress, exportOf, isManagedProvider, LEGACY_MANAGED_PROVIDER, MANAGED_PROVIDER, MANAGED_PROVIDER_NAME, PRIVY_USER_ID,
  readAccountWallet, validProvider, writableWalletLabel,
  walletLabel, type AccountIdentity, type AccountWallet, type IdentityKind, type ManagedLogin, type Onboarding, type SessionMethod, type WalletExport,
  type WalletOrigin } from './account-model.ts';
import { ACCOUNT_SESSION_TTL_SECONDS, newAccountId, newSessionId, type AccountSessionToken } from './account-session.ts';
import type { WalletEcosystem } from '../wallet/wallet-registry';

export type IdentityClaim = { readonly kind: IdentityKind; readonly subject: string; readonly label: string | null;
  /** When Privy first verified this method for the user (Unix seconds), when known (see `METHOD_CONFIRMATION_SINCE`). */
  readonly since?: number | null };
/**
 * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: methods a Privy user verified before this time keep being adopted at sign-in as before (e.g. a
 * sign-in wallet removed from FloFi earlier), unless another account holds that method now (it is then never the way in). A method first
 * verified after this time opens an account only once FloFi confirmed it (`syncLinkedIdentities`).
 */
export const METHOD_CONFIRMATION_SINCE = Date.parse('2026-11-17T12:00:00Z') / 1000;
const grandfathered = (claim: IdentityClaim) => typeof claim.since === 'number' && claim.since > 0 && claim.since < METHOD_CONFIRMATION_SINCE;
export type WalletOrganization = { readonly provider: 'turnkey'; readonly organization: string; readonly user: string; readonly login: ManagedLogin };
export type AccountRecord = { readonly accountId: string; readonly onboarding: Onboarding; readonly identities: readonly AccountIdentity[];
  readonly wallets: readonly AccountWallet[]; readonly organization: WalletOrganization | null; readonly createdAt: string };
export type NewWallet = { readonly ecosystem: WalletEcosystem; readonly address: string; readonly origin: WalletOrigin; readonly provider: string;
  readonly providerName: string; readonly providerResource: string | null; readonly label: string };

const KIND_SQL: Readonly<Record<IdentityKind, string>> = Object.freeze({ google: 'GOOGLE', apple: 'APPLE', email: 'EMAIL', eip155: 'EIP155', solana: 'SOLANA',
  privy: 'PRIVY' });
const KIND_OF: Readonly<Record<string, IdentityKind>> = Object.freeze({ GOOGLE: 'google', APPLE: 'apple', EMAIL: 'email', EIP155: 'eip155', SOLANA: 'solana',
  PRIVY: 'privy' });
const ORIGIN_SQL: Readonly<Record<WalletOrigin, string>> = Object.freeze({ generated: 'GENERATED', imported: 'IMPORTED', external: 'EXTERNAL' });
const EXPORT_SQL: Readonly<Record<WalletExport, string>> = Object.freeze({ none: 'NONE', 'recovery-phrase': 'RECOVERY_PHRASE', 'private-key': 'PRIVATE_KEY' });
const PROVIDER_RESOURCE = /^[A-Za-z0-9-]{8,64}$/, ORGANIZATION = /^[A-Za-z0-9-]{8,64}$/;
const EMAIL_CHALLENGE = /^[A-Za-z0-9-]{8,128}$/, BINDING = /^0[23][0-9a-f]{64}$/;
const SUBJECT: Readonly<Record<IdentityKind, RegExp>> = Object.freeze({
  google: /^[A-Za-z0-9._-]{1,255}$/, apple: /^[A-Za-z0-9._-]{1,255}$/, email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  eip155: /^0x[0-9a-f]{40}$/, solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, privy: PRIVY_USER_ID,
});
const fail = (code: string): never => { throw new Error(code); };
const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
export function validIdentity(claim: IdentityClaim): boolean {
  return SUBJECT[claim.kind]?.test(claim.subject) === true && (claim.kind !== 'email' || claim.subject === claim.subject.toLowerCase() && claim.subject.length <= 254)
    && (claim.label === null || (typeof claim.label === 'string' && claim.label.length >= 1 && claim.label.length <= 254));
}

type WalletRow = { ecosystem: string; address: string; origin: string; provider: string; provider_name: string; export: string; label: string; created_at: Date };
const EXPORT_FROM_SQL: Readonly<Record<string, WalletExport>> = Object.freeze({ NONE: 'none', RECOVERY_PHRASE: 'recovery-phrase', PRIVATE_KEY: 'private-key' });
function walletOf(row: WalletRow): AccountWallet | null {
  const ecosystem = row.ecosystem === 'EVM' ? 'evm' : 'solana', origin = (row.origin.toLowerCase()) as WalletOrigin;
  // The stored export capability must be exactly the one this origin and provider carry (readAccountWallet refuses anything else).
  return readAccountWallet({ id: accountWalletId(ecosystem, row.address), ecosystem, address: row.address, origin, provider: row.provider,
    providerName: row.provider_name, export: EXPORT_FROM_SQL[row.export] ?? 'invalid', label: row.label, addedAt: iso(row.created_at) });
}
/** What a verified Privy sign-in claims: the Privy user, plus the Google/Apple/email/external-wallet identities Privy verified for it. */
export type PrivySignIn = { readonly privyUser: string; readonly identities: readonly IdentityClaim[]; readonly method: SessionMethod;
  /** When the person last verified an identity at Privy (Unix seconds); the session's authentication time, never later than now. */
  readonly verifiedAt?: number | null;
  /**
   * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: the identity this sign-in used (Privy's most recently verified method). An account already linked to this
   * Privy user signs in only with a method it has confirmed (an identity it holds): a method linked at Privy without FloFi's step-up — by
   * anyone holding a Privy session — never opens it. Absent (legacy callers and tests): not checked.
   */
  readonly login?: IdentityClaim | null;
  /** A step-up or the second half of a duplicate move signs in to an EXISTING account only: never creates one (`ACCOUNT_SIGN_IN_NO_ACCOUNT`). */
  readonly existingOnly?: boolean };
/** Why an account cannot be retired as an empty duplicate (account-store.ts `retirementBlockers`). */
export type RetirementBlocker = 'WALLETS' | 'WALLET_SIGN_IN' | 'LEGACY_WALLET' | 'RECIPIENTS' | 'BOARDING_PASS' | 'INVITE' | 'LIST_CLAIM' | 'BETA_ACCESS' | 'MCP'
  | 'SIMULATION' | 'HISTORY' | 'IDENTITIES' | 'DEVELOPER_PROJECTS' | 'CONVERSATIONS' | 'PURCHASES';
/** Every table that can hold something of an account, and the blocker it raises (all scoped by tenant and account). */
export const RETIREMENT_CHECKS: readonly (readonly [RetirementBlocker, string])[] = [
  ['WALLETS', 'SELECT 1 FROM flofi_account_wallets WHERE tenant_id=$1 AND account_id=$2'],
  // A wallet the account signs in with is a wallet it holds (history, saved workflows, beta wallets follow it): never released by a retirement.
  ['WALLET_SIGN_IN', "SELECT 1 FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind IN ('EIP155','SOLANA')"],
  ['LEGACY_WALLET', 'SELECT 1 FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2 AND wallet_organization IS NOT NULL'],
  ['RECIPIENTS', 'SELECT 1 FROM flofi_account_recipients WHERE tenant_id=$1 AND account_id=$2'],
  ['BOARDING_PASS', 'SELECT 1 FROM flight_passes WHERE tenant_id=$1 AND account_id=$2'],
  ['INVITE', 'SELECT 1 FROM flight_invites WHERE tenant_id=$1 AND redeemed_by=$2'],
  ['LIST_CLAIM', 'SELECT 1 FROM flight_access_claims WHERE tenant_id=$1 AND account_id=$2'],
  ['BETA_ACCESS', 'SELECT 1 FROM flight_beta_grants WHERE tenant_id=$1 AND account_id=$2'],
  ['MCP', 'SELECT 1 FROM flight_beta_mcp_accounts WHERE tenant_id=$1 AND flofi_account_id=$2'],
  ['SIMULATION', 'SELECT 1 FROM flight_simulations WHERE tenant_id=$1 AND account_id=$2'],
  // Immutable evidence that names the account as its requester (the Editor): never orphaned by a retirement.
  // BUILD-BITCOIN-WALLET-003: native BTC transfer runs are bound to the account through its own index log (their projection has no `owner_account`):
  // financial records under retention, never orphaned by a retirement.
  ['HISTORY', `SELECT 1 FROM mcp_handoffs WHERE tenant_id=$1 AND requester_kind='EDITOR_SESSION' AND requester_ref=$2
    UNION ALL SELECT 1 FROM credential_grants WHERE tenant_id=$1 AND mechanism='EVM_PRIVY_AUTOMATION_WALLET_V1' AND enrollment->>'accountId'=$2
    UNION ALL SELECT 1 FROM workflow_runs WHERE tenant_id=$1 AND requester_kind='EDITOR_SESSION' AND requester_ref=$2
    UNION ALL SELECT 1 FROM execution_logs WHERE tenant_id=$1 AND namespace='bitcoin-transfer' AND name=$2::text || '.btc-transfers'
    UNION ALL SELECT 1 FROM execution_logs WHERE tenant_id=$1 AND namespace='bitcoin-transfer' AND name=$2::text || '.btc-bridges'`],
  // Exactly one Privy user, and only the sign-in identities a retirement may release (an allowlist).
  ['IDENTITIES', `SELECT 1 WHERE (SELECT count(*) FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind='PRIVY') <> 1
    OR EXISTS (SELECT 1 FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind NOT IN ('PRIVY','GOOGLE','APPLE','EMAIL','EIP155','SOLANA'))`],
];

const BITCOIN_WALLET_LINK_MIGRATION = CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations).find(m => m.version === 41 && m.name === 'bitcoin_wallet_links');
/**
 * Links are used only once the exact certified 0041 is in the ledger AND this connection holds the grants the store needs. Between the owner's
 * activation and the re-applied least-privilege policy (RELEASE-BITCOIN-WALLET-LINKS-0041.md), the deployment keeps working as on schema 40.
 */
async function bitcoinWalletLinksActive(q: Queryable): Promise<boolean> {
  const migration = BITCOIN_WALLET_LINK_MIGRATION;
  return !!migration && (await q.query(`SELECT 1 FROM schema_migrations WHERE version=$1 AND name=$2 AND sha256=$3
    AND CASE WHEN to_regclass('public.flofi_bitcoin_wallet_links') IS NULL THEN false
      ELSE has_table_privilege('public.flofi_bitcoin_wallet_links', 'SELECT') AND has_table_privilege('public.flofi_bitcoin_wallet_links', 'INSERT')
        AND has_table_privilege('public.flofi_bitcoin_wallet_links', 'DELETE')
        AND has_column_privilege('public.flofi_bitcoin_wallet_links', 'address', 'UPDATE')
        AND has_column_privilege('public.flofi_bitcoin_wallet_links', 'linked_at', 'UPDATE') END`,
    [migration.version, migration.name, migration.sha256])).rowCount === 1;
}

const BITCOIN_WALLET_LINK_TYPES_MIGRATION = CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations).find(m => m.version === 49 && m.name === 'bitcoin_wallet_link_types');
/** BUILD-BITCOIN-WALLET-005: 0041's CHECK holds Native SegWit addresses only; the exact certified 0049 also holds `3…` and `bc1p…`. */
async function bitcoinAddressLinkable(q: Queryable, address: string): Promise<boolean> {
  if (parseBitcoinAddress(address)?.type === 'P2WPKH') return true;
  const migration = BITCOIN_WALLET_LINK_TYPES_MIGRATION;
  return !!migration && (await q.query('SELECT 1 FROM schema_migrations WHERE version=$1 AND name=$2 AND sha256=$3', [migration.version, migration.name, migration.sha256])).rowCount === 1;
}

/** The Bitcoin address an account durably linked (`address: null`: none), or null where this deployment keeps no links. */
export async function bitcoinWalletLinkOf(db: Queryable, tenantId: string, accountId: string): Promise<{ readonly address: string | null } | null> {
  if (!await bitcoinWalletLinksActive(db)) return null;
  const { rows } = await db.query<{ address: string }>('SELECT address FROM flofi_bitcoin_wallet_links WHERE tenant_id=$1 AND account_id=$2', [tenantId, accountId]);
  return { address: rows[0]?.address ?? null };
}
export function createAccountStore(db: Database, tenantId: string) {
  async function sessionRow(tx: Queryable, accountId: string, method: SessionMethod, now: Date, verifiedAt?: number | null): Promise<AccountSessionToken> {
    const issued = Math.floor(now.getTime() / 1000), sessionId = newSessionId(), expiresAt = issued + ACCOUNT_SESSION_TTL_SECONDS;
    const authenticatedAt = typeof verifiedAt === 'number' && Number.isSafeInteger(verifiedAt) && verifiedAt > 0 ? Math.min(verifiedAt, issued) : issued;
    // Expired records are pruned on each sign-in (this account's at once; any account's after a 30-day grace), so dormant sessions
    // do not accumulate. Revoked ones remain until they expire.
    await tx.query('DELETE FROM flofi_account_sessions WHERE tenant_id=$1 AND account_id=$2 AND expires_at <= $3', [tenantId, accountId, now]);
    await tx.query("DELETE FROM flofi_account_sessions WHERE tenant_id=$1 AND expires_at <= $2::timestamptz - interval '30 days'", [tenantId, now]);
    // BUILD-FLOFI-PRIVY-UX-001: email-code challenges (a plaintext email each) older than a day go too; Privy sign-ins no longer create
    // them, so this keeps the one cleanup the removed FloFi email sign-in used to run.
    await tx.query("DELETE FROM flofi_account_email_challenges WHERE tenant_id=$1 AND created_at < $2::timestamptz - interval '1 day'", [tenantId, now]);
    await tx.query(`INSERT INTO flofi_account_sessions (tenant_id, session_id, account_id, method, authenticated_at, expires_at)
      VALUES ($1,$2,$3,$4,to_timestamp($5),to_timestamp($6))`, [tenantId, sessionId, accountId, KIND_SQL[method], authenticatedAt, expiresAt]);
    return { accountId, sessionId, method, authenticatedAt, expiresAt };
  }
  const store = {
    /**
     * Signs in with a verified identity: the account that already holds it, or a new account created for it. Returns a fresh
     * server-side session record. The identity must already be verified by the caller (OIDC token, provider OTP, wallet proof).
     */
    async signIn(identity: IdentityClaim, now = new Date()): Promise<AccountSessionToken & { readonly created: boolean }> {
      if (!validIdentity(identity) || identity.kind === 'privy') fail('ACCOUNT_IDENTITY_INVALID');
      const method = identity.kind as SessionMethod;
      return db.transaction(async tx => {
        const existing = (await tx.query<{ account_id: string }>(`UPDATE flofi_account_identities SET last_used_at=$4, label=COALESCE($5, label)
          WHERE tenant_id=$1 AND kind=$2 AND subject=$3 RETURNING account_id`, [tenantId, KIND_SQL[identity.kind], identity.subject, now, identity.label])).rows[0];
        if (existing) return { ...await sessionRow(tx, existing.account_id, method, now), created: false };
        const accountId = newAccountId();
        // One clock for every identity row (here and in linkIdentity): the identity an account was created with is always its oldest,
        // which is what FloFi Wallet treats as the account's primary identity (wallet-service.ts).
        await tx.query('INSERT INTO flofi_accounts (tenant_id, account_id, created_at, updated_at) VALUES ($1,$2,$3,$3)', [tenantId, accountId, now]);
        const inserted = await tx.query(`INSERT INTO flofi_account_identities (tenant_id, kind, subject, account_id, label, created_at, last_used_at) VALUES ($1,$2,$3,$4,$5,$6,$6)
          ON CONFLICT DO NOTHING RETURNING account_id`, [tenantId, KIND_SQL[identity.kind], identity.subject, accountId, identity.label, now]);
        // A concurrent first sign-in with the same identity won the race: retry as a returning sign-in (this transaction rolls back).
        if (!inserted.rowCount) fail('ACCOUNT_SIGN_IN_RACE');
        return { ...await sessionRow(tx, accountId, method, now), created: true };
      }).catch(async (error: unknown) => {
        if (error instanceof Error && error.message === 'ACCOUNT_SIGN_IN_RACE') return store.signIn(identity, now);
        throw error;
      });
    },
    /**
     * BUILD-FLOFI-PRIVY-UX-001: signs in with a verified Privy user. The account is, in order: the one already linked to this Privy user;
     * else the single existing account that holds any identity Privy verified for it (Google subject, verified email, external wallet:
     * same kind and subject only, never across kinds), which preserves every pre-Privy account; else a new account. Identities are never
     * merged or moved: two different accounts matching is refused (`ACCOUNT_IDENTITY_CONFLICT`), an account already linked to another
     * Privy user is refused (`ACCOUNT_PRIVY_USER_MISMATCH`), and a verified identity that another account holds is left with it.
     */
    async signInPrivy(input: PrivySignIn, now = new Date()): Promise<AccountSessionToken & { readonly created: boolean; readonly skipped: number }> {
      const privy: IdentityClaim = { kind: 'privy', subject: input.privyUser, label: null };
      const others = input.identities.filter(identity => identity.kind !== 'privy');
      if (!validIdentity(privy) || !others.every(validIdentity) || others.length > 32) fail('ACCOUNT_IDENTITY_INVALID');
      return db.transaction(async tx => {
        const holders = async (claims: readonly IdentityClaim[]) => claims.length ? (await tx.query<{ kind: string; subject: string; account_id: string }>(
          `SELECT kind, subject, account_id FROM flofi_account_identities WHERE tenant_id=$1 AND (kind, subject) IN (SELECT * FROM unnest($2::text[], $3::text[]))
           FOR UPDATE`, [tenantId, claims.map(claim => KIND_SQL[claim.kind]), claims.map(claim => claim.subject)])).rows : [];
        const linked = (await holders([privy]))[0]?.account_id ?? null;
        const matched = await holders(others);
        // BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: a returning account signs in only with a method it already confirmed (see `PrivySignIn.login`).
        if (linked && input.login !== undefined) {
          const login = input.login;
          if (!login || (!matched.some(row => row.account_id === linked && row.kind === KIND_SQL[login.kind] && row.subject === login.subject)
            && !(grandfathered(login) && !matched.some(row => row.kind === KIND_SQL[login.kind] && row.subject === login.subject))))
            fail('ACCOUNT_SIGN_IN_METHOD_UNCONFIRMED');
        }
        let accountId = linked, created = false;
        if (!accountId) {
          const accounts = [...new Set(matched.map(row => row.account_id))];
          if (accounts.length > 1) fail('ACCOUNT_IDENTITY_CONFLICT');
          accountId = accounts[0] ?? null;
          if (accountId) {
            // Serializes first Privy sign-ins that reach this account through different identities (two Privy users, one with the email,
            // one with the Google account): the second waits here and then sees the first one's Privy link, so it is refused, never added.
            await tx.query('SELECT 1 FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2 FOR UPDATE', [tenantId, accountId]);
            const other = (await tx.query<{ subject: string }>("SELECT subject FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind='PRIVY'",
              [tenantId, accountId])).rows[0];
            if (other && other.subject !== input.privyUser) fail('ACCOUNT_PRIVY_USER_MISMATCH');
          } else {
            if (input.existingOnly) fail('ACCOUNT_SIGN_IN_NO_ACCOUNT');
            accountId = newAccountId(); created = true;
            await tx.query('INSERT INTO flofi_accounts (tenant_id, account_id, created_at, updated_at) VALUES ($1,$2,$3,$3)', [tenantId, accountId, now]);
          }
          const inserted = await tx.query(`INSERT INTO flofi_account_identities (tenant_id, kind, subject, account_id, label, created_at, last_used_at)
            VALUES ($1,'PRIVY',$2,$3,NULL,$4,$4) ON CONFLICT DO NOTHING RETURNING account_id`, [tenantId, input.privyUser, accountId, now]);
          // A concurrent first sign-in of the same Privy user won the race: retry as a returning sign-in (this transaction rolls back).
          if (!inserted.rowCount) fail('ACCOUNT_SIGN_IN_RACE');
        }
        let skipped = 0;
        for (const claim of others) {
          const holder = matched.find(row => row.kind === KIND_SQL[claim.kind] && row.subject === claim.subject)?.account_id;
          if (holder && holder !== accountId) { skipped++; continue; }
          // An account already linked to this Privy user adds a NEW identity only through FloFi's own confirmed link (`syncLinkedIdentities`),
          // never because it appeared at Privy (`PrivySignIn.login`).
          if (!holder && linked && input.login !== undefined && !grandfathered(claim)) { skipped++; continue; }
          const row = (await tx.query<{ account_id: string }>(`INSERT INTO flofi_account_identities (tenant_id, kind, subject, account_id, label, created_at, last_used_at)
            VALUES ($1,$2,$3,$4,$5,$6,$6) ON CONFLICT (tenant_id, kind, subject) DO UPDATE SET last_used_at=EXCLUDED.last_used_at,
            label=COALESCE(EXCLUDED.label, flofi_account_identities.label) WHERE flofi_account_identities.account_id=EXCLUDED.account_id RETURNING account_id`,
          [tenantId, KIND_SQL[claim.kind], claim.subject, accountId, claim.label, now])).rows[0];
          if (!row) skipped++;
        }
        await tx.query("UPDATE flofi_account_identities SET last_used_at=$3 WHERE tenant_id=$1 AND kind='PRIVY' AND subject=$2", [tenantId, input.privyUser, now]);
        return { ...await sessionRow(tx, accountId!, input.method, now, input.verifiedAt), created, skipped };
      }).catch(async (error: unknown) => {
        if (error instanceof Error && error.message === 'ACCOUNT_SIGN_IN_RACE') return store.signInPrivy(input, now);
        throw error;
      });
    },
    /** The Privy user linked to this account, or null (an account that has not signed in through Privy yet). */
    async privyUser(accountId: string): Promise<string | null> {
      return store.identitySubject(accountId, 'privy');
    },
    /** The session record behind a sealed cookie, when it still exists, belongs to that account, is unrevoked and unexpired. */
    async verifySession(token: AccountSessionToken, now = new Date()): Promise<boolean> {
      if (!ACCOUNT_ID.test(token.accountId)) return false;
      const { rows } = await db.query<{ ok: boolean }>(`SELECT true AS ok FROM flofi_account_sessions WHERE tenant_id=$1 AND session_id=$2 AND account_id=$3
        AND revoked_at IS NULL AND expires_at > $4 AND method=$5 AND authenticated_at = to_timestamp($6)`,
      [tenantId, token.sessionId, token.accountId, now, KIND_SQL[token.method], token.authenticatedAt]);
      return rows.length === 1;
    },
    async revokeSession(token: Pick<AccountSessionToken, 'accountId' | 'sessionId'>, now = new Date()): Promise<void> {
      await db.query('UPDATE flofi_account_sessions SET revoked_at=$4 WHERE tenant_id=$1 AND account_id=$2 AND session_id=$3 AND revoked_at IS NULL',
        [tenantId, token.accountId, token.sessionId, now]);
    },
    /**
     * Records one email code challenge, refusing when this address (or this deployment overall) asked for too many codes recently.
     * The code is never stored; the provider sends and verifies it.
     */
    async startEmailChallenge(input: { email: string; providerChallenge: string; browserBinding: string }, now = new Date()): Promise<string> {
      if (!EMAIL_CHALLENGE.test(input.providerChallenge) || !BINDING.test(input.browserBinding)) fail('EMAIL_CHALLENGE_INVALID');
      const challengeId = newSessionId();
      await db.query(`INSERT INTO flofi_account_email_challenges (tenant_id, challenge_id, email, provider_challenge, browser_binding, created_at, expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$6::timestamptz + interval '10 minutes')`, [tenantId, challengeId, input.email, input.providerChallenge, input.browserBinding, now]);
      return challengeId;
    },
    /** Whether another code may be sent: at most 5 per address per hour and 300 per deployment per 10 minutes. */
    async emailChallengeAllowed(email: string, now = new Date()): Promise<boolean> {
      await db.query("DELETE FROM flofi_account_email_challenges WHERE tenant_id=$1 AND created_at < $2::timestamptz - interval '1 day'", [tenantId, now]);
      const { rows } = await db.query<{ address: number; recent: number }>(`SELECT
          count(*) FILTER (WHERE email=$2 AND created_at > $3::timestamptz - interval '1 hour')::int AS address,
          count(*) FILTER (WHERE created_at > $3::timestamptz - interval '10 minutes')::int AS recent
        FROM flofi_account_email_challenges WHERE tenant_id=$1 AND created_at > $3::timestamptz - interval '1 hour'`, [tenantId, email, now]);
      return (rows[0]?.address ?? 0) < 5 && (rows[0]?.recent ?? 0) < 300;
    },
    /** Spends one of at most 5 verification attempts of a live challenge; null when it is unknown, used, expired or exhausted. */
    async attemptEmailChallenge(challengeId: string, now = new Date()): Promise<{ email: string; providerChallenge: string; browserBinding: string } | null> {
      if (!/^[0-9a-f]{32}$/.test(challengeId)) return null;
      const row = (await db.query<{ email: string; provider_challenge: string; browser_binding: string }>(`UPDATE flofi_account_email_challenges SET attempts=attempts+1
        WHERE tenant_id=$1 AND challenge_id=$2 AND consumed_at IS NULL AND expires_at > $3 AND attempts < 5 RETURNING email, provider_challenge, browser_binding`,
      [tenantId, challengeId, now])).rows[0];
      return row ? { email: row.email, providerChallenge: row.provider_challenge, browserBinding: row.browser_binding } : null;
    },
    async consumeEmailChallenge(challengeId: string, now = new Date()): Promise<void> {
      await db.query('UPDATE flofi_account_email_challenges SET consumed_at=$3 WHERE tenant_id=$1 AND challenge_id=$2 AND consumed_at IS NULL', [tenantId, challengeId, now]);
    },
    /** Marks a sign-in proof (an ID token digest) as used; false when it was already used. */
    async consumeProof(digest: string, expiresAt: Date, now = new Date()): Promise<boolean> {
      if (!/^[0-9a-f]{64}$/.test(digest)) fail('ACCOUNT_PROOF_INVALID');
      await db.query('DELETE FROM flofi_account_used_proofs WHERE tenant_id=$1 AND expires_at <= $2', [tenantId, now]);
      return (await db.query('INSERT INTO flofi_account_used_proofs (tenant_id, digest, expires_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [tenantId, digest, expiresAt > now ? expiresAt : new Date(now.getTime() + 60_000)])).rowCount === 1;
    },
    /** A null result means this deployment still uses display-only browser proofs (schema 40 or earlier). */
    bitcoinWalletLink: (accountId: string): Promise<{ readonly address: string | null } | null> => bitcoinWalletLinkOf(db, tenantId, accountId),
    /** Whether this deployment can hold a durable link of this address. One it cannot hold is proven per browser session, as every one was before schema 41. */
    bitcoinWalletLinkable: (address: string): Promise<boolean> => bitcoinAddressLinkable(db, address),
    /** The caller verifies the exact challenge signature before recording its single use and durable association. */
    async linkBitcoinWallet(session: AccountSessionToken, proof: { readonly address: string; readonly proof: string; readonly expiresAt: Date }, now: Date): Promise<void> {
      if (!isBitcoinOwnerAddress(proof.address) || !/^[0-9a-f]{64}$/.test(proof.proof) || proof.expiresAt <= now) fail('BITCOIN_WALLET_PROOF_INVALID');
      try {
        await db.transaction(async tx => {
          const args = [tenantId, session.accountId];
          if (!(await tx.query('SELECT 1 FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2 FOR UPDATE', args)).rowCount) fail('ACCOUNT_SESSION_REQUIRED');
          if (!(await tx.query(`SELECT 1 FROM flofi_account_sessions WHERE tenant_id=$1 AND account_id=$2 AND session_id=$3
            AND revoked_at IS NULL AND expires_at > $4 FOR UPDATE`, [...args, session.sessionId, now])).rowCount) fail('ACCOUNT_SESSION_REQUIRED');
          await tx.query('DELETE FROM flofi_account_used_proofs WHERE tenant_id=$1 AND expires_at <= $2', [tenantId, now]);
          const used = await tx.query('INSERT INTO flofi_account_used_proofs (tenant_id, digest, expires_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
            [tenantId, proof.proof, proof.expiresAt]);
          if (used.rowCount !== 1) fail('BITCOIN_WALLET_PROOF_USED');
          if (!await bitcoinWalletLinksActive(tx)) return;
          // An address this schema cannot keep still replaces the account's wallet: the earlier one is never left linked behind it.
          if (!await bitcoinAddressLinkable(tx, proof.address)) await tx.query('DELETE FROM flofi_bitcoin_wallet_links WHERE tenant_id=$1 AND account_id=$2', args);
          else await tx.query(`INSERT INTO flofi_bitcoin_wallet_links (tenant_id, account_id, address, linked_at)
            VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, account_id) DO UPDATE SET address=EXCLUDED.address, linked_at=EXCLUDED.linked_at
            WHERE flofi_bitcoin_wallet_links.address <> EXCLUDED.address`, [...args, proof.address, now]);
        });
      } catch (error) {
        if (isUniqueViolation(error)) fail('BITCOIN_WALLET_ALREADY_LINKED');
        throw error;
      }
    },
    async unlinkBitcoinWallet(accountId: string): Promise<void> {
      if (await bitcoinWalletLinksActive(db)) await db.query('DELETE FROM flofi_bitcoin_wallet_links WHERE tenant_id=$1 AND account_id=$2', [tenantId, accountId]);
    },
    /** Releases a single-use proof again. Only for a claim whose use provably never happened (see `releaseAttempt`). */
    async releaseProof(digest: string): Promise<void> {
      if (!/^[0-9a-f]{64}$/.test(digest)) fail('ACCOUNT_PROOF_INVALID');
      await db.query('DELETE FROM flofi_account_used_proofs WHERE tenant_id=$1 AND digest=$2', [tenantId, digest]);
    },
    /** Whether a single-use proof or marker (see `consumeProof`) is recorded and not expired. */
    async proofActive(digest: string, now = new Date()): Promise<boolean> {
      if (!/^[0-9a-f]{64}$/.test(digest)) fail('ACCOUNT_PROOF_INVALID');
      return (await db.query('SELECT 1 FROM flofi_account_used_proofs WHERE tenant_id=$1 AND digest=$2 AND expires_at > $3', [tenantId, digest, now])).rowCount === 1;
    },
    /** When a recorded, unexpired marker expires (null when none). */
    async proofExpiresAt(digest: string, now = new Date()): Promise<Date | null> {
      if (!/^[0-9a-f]{64}$/.test(digest)) fail('ACCOUNT_PROOF_INVALID');
      const row = (await db.query<{ expires_at: Date }>('SELECT expires_at FROM flofi_account_used_proofs WHERE tenant_id=$1 AND digest=$2 AND expires_at > $3',
        [tenantId, digest, now])).rows[0];
      return row ? new Date(row.expires_at) : null;
    },
    /** Records a marker until `expiresAt` (idempotent; never shortens one already recorded). */
    async recordProof(digest: string, expiresAt: Date, now = new Date()): Promise<void> {
      if (!/^[0-9a-f]{64}$/.test(digest)) fail('ACCOUNT_PROOF_INVALID');
      await db.query(`INSERT INTO flofi_account_used_proofs (tenant_id, digest, expires_at) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, digest)
        DO UPDATE SET expires_at=greatest(flofi_account_used_proofs.expires_at, EXCLUDED.expires_at)`, [tenantId, digest, expiresAt > now ? expiresAt : new Date(now.getTime() + 60_000)]);
    },
    /**
     * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: the account (if any) that a sign-in of this Privy user would reach WITHOUT creating one — the
     * holder of the Privy user, else the single holder of a same-kind identity — and the other accounts of this tenant that already verified
     * one of `emails` (an email-code identity, a Google sign-in, or a Flight list address the account claimed with an emailed proof).
     * Read only: a hint before a NEW account is created, never authority and never a merge.
     */
    async signInPreview(privyUser: string, identities: readonly IdentityClaim[], emails: readonly string[]): Promise<{ readonly reaches: string | null;
      readonly sameEmail: readonly { readonly accountId: string; readonly kinds: readonly IdentityKind[] }[] }> {
      const claims = [{ kind: 'privy' as const, subject: privyUser, label: null }, ...identities.filter(identity => identity.kind !== 'privy')].filter(validIdentity).slice(0, 33);
      const addresses = [...new Set(emails.map(email => email.toLowerCase()))].filter(email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254).slice(0, 8);
      // Use one snapshot so a concurrent sign-in cannot create a holder between the exact match and the email hint.
      const rows = (await db.query<{ account_id: string; kind: string | null }>(`WITH held AS (
          SELECT DISTINCT account_id FROM flofi_account_identities WHERE tenant_id=$1
            AND (kind, subject) IN (SELECT * FROM unnest($2::text[], $3::text[]))
        ), owners AS (
          SELECT account_id FROM flofi_account_identities WHERE tenant_id=$1 AND ((kind='EMAIL' AND subject = ANY($4::text[])) OR (kind='GOOGLE' AND lower(label) = ANY($4::text[]) AND lower(label) ~ '@(gmail|googlemail)\\.com$'))
          UNION SELECT c.account_id FROM flight_access_claims c JOIN flight_list_entries e ON e.tenant_id=c.tenant_id AND e.entry_id=c.entry_id
            WHERE c.tenant_id=$1 AND e.email = ANY($4::text[])
        ), hints AS (
          SELECT DISTINCT o.account_id, i.kind FROM owners o JOIN flofi_account_identities i ON i.tenant_id=$1 AND i.account_id=o.account_id AND i.kind <> 'PRIVY'
          WHERE NOT EXISTS (SELECT 1 FROM held)
          ORDER BY 1, 2 LIMIT 40
        )
        SELECT account_id, NULL::text AS kind FROM held
        UNION ALL SELECT account_id, kind FROM hints
        ORDER BY 1, 2`, [tenantId, claims.map(claim => KIND_SQL[claim.kind]), claims.map(claim => claim.subject), addresses])).rows;
      if (rows[0]?.kind === null) return { reaches: rows.length === 1 ? rows[0].account_id : null, sameEmail: [] };
      const accounts = new Map<string, IdentityKind[]>();
      for (const row of rows) {
        if (row.kind !== null) accounts.set(row.account_id, [...accounts.get(row.account_id) ?? [], KIND_OF[row.kind]!]);
      }
      return { reaches: null, sameEmail: [...accounts].slice(0, 3).map(([accountId, kinds]) => ({ accountId, kinds })) };
    },
    /** What keeps this account from being retired as an empty duplicate (none: it holds nothing but its sign-in identities). */
    async retirementBlockers(accountId: string, q: Queryable = db): Promise<RetirementBlocker[]> {
      const out: RetirementBlocker[] = [];
      for (const [blocker, sql] of RETIREMENT_CHECKS) if ((await q.query(`${sql} LIMIT 1`, [tenantId, accountId])).rowCount) out.push(blocker);
      if (!out.includes('WALLETS') && await bitcoinWalletLinksActive(q) && (await q.query(
        'SELECT 1 FROM flofi_bitcoin_wallet_links WHERE tenant_id=$1 AND account_id=$2', [tenantId, accountId])).rowCount) out.push('WALLETS');
      const ownership = await q.query<{ installed: boolean }>("SELECT to_regclass('developer_project_owners') IS NOT NULL AS installed");
      if (ownership.rows[0]?.installed && (await q.query("SELECT 1 FROM developer_project_owners o JOIN developer_projects p USING (tenant_id,project_id) WHERE o.tenant_id=$1 AND o.account_id=$2 AND p.status='ACTIVE' LIMIT 1", [tenantId, accountId])).rowCount)
        out.push('DEVELOPER_PROJECTS');
      // BUILD-FLOFI-CONVERSATION-HISTORY-001: an account that kept conversations (0042, when installed) is never retired as an empty duplicate.
      // Final review (security, DEVELOPERS-2): installed but not readable here (between activating 0042 and re-applying the policy, or a grant
      // withdrawn), what it holds is unknown, so the account is not retired either (never deleted with conversations it may hold).
      const conversations = (await q.query<{ installed: boolean; readable: boolean }>(`SELECT to_regclass('public.flofi_account_conversations') IS NOT NULL AS installed,
        CASE WHEN to_regclass('public.flofi_account_conversations') IS NULL THEN false ELSE has_table_privilege('public.flofi_account_conversations', 'SELECT') END AS readable`)).rows[0];
      if (conversations?.installed && (!conversations.readable
        || (await q.query('SELECT 1 FROM flofi_account_conversations WHERE tenant_id=$1 AND account_id=$2 LIMIT 1', [tenantId, accountId])).rowCount)) out.push('CONVERSATIONS');
      // BUILD-FLOFI-UNIVERSAL-ONRAMP-001: nor one that bought with fiat money (0053, when installed), on the same terms.
      const purchases = (await q.query<{ installed: boolean; readable: boolean }>(`SELECT to_regclass('public.ramp_operations') IS NOT NULL AS installed,
        CASE WHEN to_regclass('public.ramp_operations') IS NULL THEN false ELSE has_table_privilege('public.ramp_operations', 'SELECT') END AS readable`)).rows[0];
      if (purchases?.installed && (!purchases.readable || (await q.query('SELECT 1 FROM ramp_operations WHERE tenant_id=$1 AND account_id=$2 LIMIT 1', [tenantId, accountId])).rowCount)) out.push('PURCHASES');
      return out;
    },
    /** Every tenant's account that holds this Privy user (a Privy app may serve several tenants, e.g. previews): read only. */
    async privyHolders(privyUser: string): Promise<readonly { readonly tenantId: string; readonly accountId: string }[]> {
      if (!PRIVY_USER_ID.test(privyUser)) fail('ACCOUNT_IDENTITY_INVALID');
      return (await db.query<{ tenant_id: string; account_id: string }>(`SELECT tenant_id, account_id FROM flofi_account_identities WHERE kind='PRIVY' AND subject=$1`,
        [privyUser])).rows.map(row => ({ tenantId: row.tenant_id, accountId: row.account_id }));
    },
    /**
     * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: deletes an EMPTY duplicate account the person proved they control (account-service.ts
     * `completeAccountMove`), in one transaction: the account is locked, still linked to `privyUser`, and still holds nothing but its sign-in
     * identities (re-checked under the lock); then deleted (its identities and sessions go with it) and `tombstone` recorded, so no sign-in of
     * that Privy user creates a new account while FloFi retires it at Privy. Nothing is moved to any other account. Gone already: 'GONE'.
     */
    async retireAccount(accountId: string, privyUser: string, tombstone: { readonly digest: string; readonly expiresAt: Date }, now = new Date(), keptBy?: string):
      Promise<'RETIRED' | 'GONE' | RetirementBlocker | 'PRIVY_MISMATCH'> {
      if (!ACCOUNT_ID.test(accountId) || !PRIVY_USER_ID.test(privyUser) || !/^[0-9a-f]{64}$/.test(tombstone.digest)) fail('ACCOUNT_IDENTITY_INVALID');
      return db.transaction(async tx => {
        const row = (await tx.query('SELECT 1 FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2 FOR UPDATE', [tenantId, accountId])).rowCount;
        if (!row) return 'GONE' as const;
        const linked = (await tx.query<{ subject: string }>("SELECT subject FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind='PRIVY'",
          [tenantId, accountId])).rows;
        if (linked.length !== 1 || linked[0]!.subject !== privyUser) return 'PRIVY_MISMATCH' as const;
        const blockers = await store.retirementBlockers(accountId, tx);
        if (blockers.length) return blockers[0]!;
        await tx.query(`INSERT INTO flofi_account_used_proofs (tenant_id, digest, expires_at) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, digest)
          DO UPDATE SET expires_at=greatest(flofi_account_used_proofs.expires_at, EXCLUDED.expires_at)`, [tenantId, tombstone.digest, tombstone.expiresAt]);
        await tx.query('DELETE FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2', [tenantId, accountId]);
        // Append-only evidence of the retirement (opaque ids only): who closed which empty duplicate, and which account kept everything.
        await tx.query(`INSERT INTO admin_audit_events (tenant_id, at, actor, kind, outcome, target, detail) VALUES ($1,$2,'anonymous','ACCOUNT_DUPLICATE_RETIRED','OK',$3,$4)`,
          [tenantId, now, accountId, JSON.stringify({ kept: keptBy ?? null })]);
        return 'RETIRED' as const;
      });
    },
    /**
     * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: adds identities the person just linked to this account's own Privy user through FloFi's confirmed
     * link (account-service.ts `syncLinkedIdentities`). An identity another account holds is never moved (reported instead).
     */
    /**
     * Adds the sign-in identities FloFi's own link confirmed: only methods Privy first verified at or after `from` (Unix seconds, the start of
     * the link window) — or before `METHOD_CONFIRMATION_SINCE`, as at sign-in. A method linked at Privy before the window (outside FloFi) is
     * never adopted: it is counted in `unconfirmed`.
     */
    async addLinkedIdentities(accountId: string, claims: readonly IdentityClaim[], from: number, now = new Date()): Promise<{ readonly added: number;
      readonly heldElsewhere: number; readonly unconfirmed: number }> {
      let added = 0, heldElsewhere = 0;
      const candidates = claims.filter(claim => claim.kind !== 'privy' && validIdentity(claim));
      const confirmed = candidates.filter(claim => grandfathered(claim) || (typeof claim.since === 'number' && Number.isFinite(from) && claim.since >= from));
      const known = new Set((await db.query<{ kind: string; subject: string }>('SELECT kind, subject FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2',
        [tenantId, accountId])).rows.map(row => `${row.kind}:${row.subject}`));
      const unconfirmed = candidates.filter(claim => !confirmed.includes(claim) && !known.has(`${KIND_SQL[claim.kind]}:${claim.subject}`)).length;
      for (const claim of confirmed.slice(0, 32)) {
        const row = (await db.query<{ account_id: string; inserted: boolean }>(`INSERT INTO flofi_account_identities (tenant_id, kind, subject, account_id, label, created_at, last_used_at)
          SELECT $1,$2,$3,$4,$5,$6,$6 WHERE EXISTS (SELECT 1 FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$4)
          ON CONFLICT (tenant_id, kind, subject) DO UPDATE SET label=COALESCE(EXCLUDED.label, flofi_account_identities.label)
          WHERE flofi_account_identities.account_id=EXCLUDED.account_id RETURNING account_id, (xmax = 0) AS inserted`,
        [tenantId, KIND_SQL[claim.kind], claim.subject, accountId, claim.label, now])).rows[0];
        if (!row) heldElsewhere++; else if (row.inserted) added++;
      }
      return { added, heldElsewhere, unconfirmed };
    },
    /** Append-only evidence of a retirement step at the sign-in provider (opaque ids and closed codes only). */
    async auditRetirement(retired: string, outcome: 'OK' | 'FAILED', code: string | null, now = new Date()): Promise<void> {
      if (!ACCOUNT_ID.test(retired) || (code !== null && !/^[A-Z][A-Z0-9_]{2,80}$/.test(code))) fail('ACCOUNT_IDENTITY_INVALID');
      await db.query(`INSERT INTO admin_audit_events (tenant_id, at, actor, kind, outcome, code, target) VALUES ($1,$2,'anonymous','ACCOUNT_DUPLICATE_PRIVY_RETIRED',$3,$4,$5)`,
        [tenantId, now, outcome, code, retired]);
    },
    /** Deletes an account created moments ago that still holds nothing but its sign-in identities (a move that could not start). */
    async discardEmptyAccount(accountId: string): Promise<boolean> {
      if (!ACCOUNT_ID.test(accountId)) fail('ACCOUNT_IDENTITY_INVALID');
      return db.transaction(async tx => {
        if (!(await tx.query('SELECT 1 FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2 FOR UPDATE', [tenantId, accountId])).rowCount) return false;
        if ((await store.retirementBlockers(accountId, tx)).length) return false;
        return (await tx.query('DELETE FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2', [tenantId, accountId])).rowCount === 1;
      });
    },
    /** This account's sign-in identities (never the Privy user): kind, subject and label. */
    async identities(accountId: string): Promise<IdentityClaim[]> {
      return (await db.query<{ kind: string; subject: string; label: string | null }>(`SELECT kind, subject, label FROM flofi_account_identities WHERE tenant_id=$1
        AND account_id=$2 AND kind <> 'PRIVY' ORDER BY created_at, kind`, [tenantId, accountId])).rows.map(row => ({ kind: KIND_OF[row.kind]!, subject: row.subject, label: row.label }));
    },
    /**
     * Deletes the account and, through the foreign keys, its identities, sessions and saved wallet metadata. Wallets at the provider
     * and on-chain assets are untouched: FloFi cannot delete or move them.
     */
    async deleteAccount(accountId: string): Promise<void> {
      await db.transaction(async tx => {
        const scope = [tenantId, accountId];
        if (!(await tx.query('SELECT 1 FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2 FOR UPDATE', scope)).rowCount) fail('ACCOUNT_NOT_FOUND');
        // Stop signing before the account links disappear. Only Privy can confirm removal.
        const grants = await tx.query<{ grant_id: string }>(`UPDATE credential_grants SET version=version+1,
          state=CASE WHEN state='PENDING_SIGNATURE' THEN 'FAILED' ELSE 'REVOCATION_REQUESTED' END,
          revocation_requested_at=now(), revocation=jsonb_build_object('kind','REMOVE_AUTOMATION_SIGNER','wallet',session_address,'signerId',enrollment->>'signerId')
          WHERE tenant_id=$1 AND mechanism='EVM_PRIVY_AUTOMATION_WALLET_V1' AND state IN ('PENDING_SIGNATURE','ACTIVE','UNCERTAIN','REVOCATION_REQUESTED')
          AND (enrollment->>'accountId'=$2 OR owner_account IN (
            SELECT address FROM flofi_account_wallets WHERE tenant_id=$1 AND account_id=$2 AND ecosystem IN ('EVM','SOLANA')
            UNION SELECT subject FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind IN ('EIP155','SOLANA')))
          RETURNING grant_id`, scope);
        if (grants.rowCount) {
          const ids = grants.rows.map(row => row.grant_id);
          await tx.query(`INSERT INTO delegated_events (tenant_id,owner_namespace,owner_account,kind,grant_id,code)
            SELECT tenant_id,owner_namespace,owner_account,'CREDENTIAL_STOPPED',grant_id,'ACCOUNT_DELETED' FROM credential_grants WHERE tenant_id=$1 AND grant_id=ANY($2)`, [tenantId, ids]);
          const revoked = await tx.query<{ authorization_id: string; rule_id: string }>(`UPDATE delegated_authorizations a
            SET state='REVOKED', active_revision=NULL, revoked_at=now(), revoke_code='ACCOUNT_DELETED', version=version+1
            WHERE tenant_id=$1 AND state IN ('ACTIVE','PENDING_SIGNATURE') AND rule_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM delegated_authorization_revisions r WHERE r.tenant_id=a.tenant_id AND r.authorization_id=a.authorization_id
              AND r.manifest->'credentials'->0->>'grantId'=ANY($2)) RETURNING authorization_id,rule_id`, [tenantId, ids]);
          const auth = revoked.rows.map(row => row.authorization_id);
          await tx.query(`UPDATE delegated_authorization_revisions SET state='REVOKED' WHERE tenant_id=$1 AND authorization_id=ANY($2) AND state IN ('ACTIVE','PENDING_SIGNATURE')`, [tenantId, auth]);
          await tx.query(`UPDATE automation_rules SET state='PAUSED', version=version+1 WHERE tenant_id=$1 AND rule_id=ANY($2) AND state='ACTIVE'`, [tenantId, revoked.rows.map(row => row.rule_id)]);
          await tx.query(`INSERT INTO delegated_events (tenant_id,owner_namespace,owner_account,kind,authorization_id,code)
            SELECT tenant_id,owner_namespace,owner_account,'AUTHORIZATION_REVOKED',authorization_id,'ACCOUNT_DELETED' FROM delegated_authorizations WHERE tenant_id=$1 AND authorization_id=ANY($2)`, [tenantId, auth]);
        }
        // ADR-0014: the Solana payments this person's wallets signed in advance, in this account or with a wallet linked to it, are erased and never sent. A plan with deposits stays, stopped: it is what finds them again for the wallet that owns them.
        if ((await tx.query<{ there: boolean }>("SELECT CASE WHEN to_regclass('public.scheduled_payments') IS NULL THEN false ELSE has_table_privilege('public.scheduled_payments', 'UPDATE') END AS there")).rows[0]?.there) {
          const mine = `tenant_id=$1 AND (account_id=$2 OR owner_account IN (SELECT address FROM flofi_account_wallets WHERE tenant_id=$1 AND account_id=$2 AND ecosystem='SOLANA'
              UNION SELECT subject FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind='SOLANA'))`;
          // What is over, with nothing left to find, goes with the account.
          await tx.query(`DELETE FROM scheduled_payment_plans WHERE ${mine} AND state IN ('CANCELLED','CLOSED')`, scope);
          const stopped = await tx.query<{ plan_id: string }>(`UPDATE scheduled_payment_plans SET state='CANCELLING', request=CASE WHEN request->>'kind'='OPEN' THEN request END, version=version+1, updated_at=now()
            WHERE ${mine} AND state IN ('DRAFT','SIGNING','ACTIVE','PAUSED') RETURNING plan_id`, scope);
          await tx.query('UPDATE scheduled_payment_plans SET account_id=NULL WHERE tenant_id=$1 AND account_id=$2', scope);
          await tx.query("UPDATE scheduled_payments SET signed=NULL WHERE tenant_id=$1 AND plan_id=ANY($2) AND state='SENT'", [tenantId, stopped.rows.map(row => row.plan_id)]);
          if (stopped.rowCount) await tx.query(`UPDATE scheduled_payments SET state='REVOKED',signed=NULL,code='ACCOUNT_DELETED',next_at=NULL,over_at=now() WHERE tenant_id=$1 AND plan_id=ANY($2) AND state IN ('UNSIGNED','WAITING')`,
            [tenantId, stopped.rows.map(row => row.plan_id)]);
        }
        await tx.query('DELETE FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2', scope);
      });
    },
    async revokeAllSessions(accountId: string, now = new Date()): Promise<number> {
      return (await db.query('UPDATE flofi_account_sessions SET revoked_at=$3 WHERE tenant_id=$1 AND account_id=$2 AND revoked_at IS NULL AND expires_at > $3',
        [tenantId, accountId, now])).rowCount;
    },
    /** Adds a verified identity to this account. An identity held by another account is never moved or merged. */
    async linkIdentity(accountId: string, identity: IdentityClaim, now = new Date()): Promise<void> {
      // A Privy user is linked only by `signInPrivy`, from a verified access token.
      if (!validIdentity(identity) || identity.kind === 'privy') fail('ACCOUNT_IDENTITY_INVALID');
      const holder = (await db.query<{ account_id: string }>(`INSERT INTO flofi_account_identities (tenant_id, kind, subject, account_id, label, created_at, last_used_at)
        SELECT $1,$2,$3,$4,$5,$6,$6 WHERE EXISTS (SELECT 1 FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$4)
        ON CONFLICT (tenant_id, kind, subject) DO UPDATE SET last_used_at=EXCLUDED.last_used_at WHERE flofi_account_identities.account_id=EXCLUDED.account_id
        RETURNING account_id`, [tenantId, KIND_SQL[identity.kind], identity.subject, accountId, identity.label, now])).rows[0];
      if (!holder) fail('ACCOUNT_IDENTITY_LINKED_ELSEWHERE');
    },
    async account(accountId: string): Promise<AccountRecord | null> {
      // BUILD-FLOFI-UX-FIX-003: the account row, its identities and its wallets are three independent reads of the same account: asked together
      // (one round trip of latency instead of three on every sign-in and account page). Each is scoped by tenant and account id as before.
      const [accountRows, identityRows, wallets] = await Promise.all([
        db.query<{ onboarding: string; wallet_provider: string | null; wallet_organization: string | null; wallet_user: string | null;
          wallet_login: string | null; created_at: Date }>('SELECT * FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2', [tenantId, accountId]),
        db.query<{ kind: string; subject: string; label: string | null }>(`SELECT kind, subject, label FROM flofi_account_identities
          WHERE tenant_id=$1 AND account_id=$2 ORDER BY created_at, kind`, [tenantId, accountId]),
        store.wallets(accountId)]);
      const account = accountRows.rows[0];
      if (!account) return null;
      const identities = identityRows.rows.map(row => ({ kind: KIND_OF[row.kind]!, label: row.label ?? row.subject }));
      return { accountId, onboarding: account.onboarding.toLowerCase() as Onboarding, identities, wallets, createdAt: iso(account.created_at),
        organization: account.wallet_provider === LEGACY_MANAGED_PROVIDER && account.wallet_organization && account.wallet_user && account.wallet_login
          ? { provider: 'turnkey', organization: account.wallet_organization, user: account.wallet_user, login: account.wallet_login.toLowerCase() as ManagedLogin } : null };
    },
    async identitySubject(accountId: string, kind: IdentityKind): Promise<string | null> {
      return (await db.query<{ subject: string }>('SELECT subject FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind=$3 ORDER BY created_at LIMIT 1',
        [tenantId, accountId, KIND_SQL[kind]])).rows[0]?.subject ?? null;
    },
    async setOnboarding(accountId: string, onboarding: Exclude<Onboarding, 'pending'>, now = new Date()): Promise<void> {
      const updated = await db.query(`UPDATE flofi_accounts SET onboarding=$3, updated_at=$4 WHERE tenant_id=$1 AND account_id=$2`,
        [tenantId, accountId, onboarding.toUpperCase(), now]);
      if (!updated.rowCount) fail('ACCOUNT_NOT_FOUND');
    },
    /** Records the person's provider organization once. An existing, different organization is never replaced. */
    async setWalletOrganization(accountId: string, organization: WalletOrganization, now = new Date()): Promise<WalletOrganization> {
      if (!ORGANIZATION.test(organization.organization) || !ORGANIZATION.test(organization.user)) fail('ACCOUNT_WALLET_ORGANIZATION_INVALID');
      await db.query(`UPDATE flofi_accounts SET wallet_provider='turnkey', wallet_organization=$3, wallet_user=$4, wallet_login=$5, updated_at=$6
        WHERE tenant_id=$1 AND account_id=$2 AND wallet_organization IS NULL`,
      [tenantId, accountId, organization.organization, organization.user, organization.login.toUpperCase(), now]);
      const current = (await store.account(accountId))?.organization;
      if (!current || current.organization !== organization.organization || current.user !== organization.user) return fail('ACCOUNT_WALLET_ORGANIZATION_CONFLICT');
      return current;
    },
    /** BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): the account whose wallet sign-in identity is this address in this tenant, or null. */
    async walletIdentityHolder(kind: 'eip155' | 'solana', subject: string): Promise<string | null> {
      return (await db.query<{ account_id: string }>('SELECT account_id FROM flofi_account_identities WHERE tenant_id=$1 AND kind=$2 AND subject=$3',
        [tenantId, KIND_SQL[kind], subject])).rows[0]?.account_id ?? null;
    },
    /** The account that holds a wallet address in this tenant, or null. */
    async walletHolder(ecosystem: WalletEcosystem, address: string): Promise<string | null> {
      return (await db.query<{ account_id: string }>('SELECT account_id FROM flofi_account_wallets WHERE tenant_id=$1 AND ecosystem=$2 AND address=$3',
        [tenantId, ecosystem === 'evm' ? 'EVM' : 'SOLANA', address])).rows[0]?.account_id ?? null;
    },
    /**
     * BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: every wallet address this account holds in this tenant — its saved wallets (embedded wallets the
     * provider listed for this account, legacy FloFi Wallet records, external wallets linked with a fresh FloFi wallet proof) and the wallets it
     * signs in with (verified at sign-in). Each table holds an address for one account only, but the two tables are written separately: an
     * address another account holds in either table is left out (fail closed), so no wallet is ever shared by two accounts. Read on every
     * request, never cached.
     */
    async walletAddresses(accountId: string): Promise<{ readonly namespace: 'eip155' | 'solana'; readonly address: string }[]> {
      const { rows } = await db.query<{ namespace: string; address: string }>(`WITH held AS (
          SELECT account_id, CASE ecosystem WHEN 'EVM' THEN 'eip155' ELSE 'solana' END AS namespace, address FROM flofi_account_wallets WHERE tenant_id=$1
          UNION ALL SELECT account_id, CASE kind WHEN 'EIP155' THEN 'eip155' ELSE 'solana' END AS namespace, subject AS address
          FROM flofi_account_identities WHERE tenant_id=$1 AND kind IN ('EIP155', 'SOLANA'))
        SELECT DISTINCT namespace, address FROM held mine WHERE mine.account_id=$2
          AND NOT EXISTS (SELECT 1 FROM held other WHERE other.namespace=mine.namespace AND other.address=mine.address AND other.account_id<>$2)
        ORDER BY namespace, address`, [tenantId, accountId]);
      return rows.flatMap(row => {
        const namespace = row.namespace === 'eip155' ? 'eip155' as const : row.namespace === 'solana' ? 'solana' as const : null;
        const address = namespace && canonicalAddress(namespace === 'eip155' ? 'evm' : 'solana', row.address);
        return namespace && address ? [{ namespace, address }] : [];
      });
    },
    async wallets(accountId: string): Promise<AccountWallet[]> {
      const { rows } = await db.query<WalletRow>(`SELECT ecosystem, address, origin, provider, provider_name, export, label, created_at FROM flofi_account_wallets
        WHERE tenant_id=$1 AND account_id=$2 ORDER BY created_at, ecosystem, address`, [tenantId, accountId]);
      return rows.map(walletOf).filter((wallet): wallet is AccountWallet => wallet !== null);
    },
    /** The provider resource of one of this account's managed wallets (for export), or null. */
    async managedResource(accountId: string, ecosystem: WalletEcosystem, address: string): Promise<{ origin: WalletOrigin; resource: string } | null> {
      const row = (await db.query<{ origin: string; provider_resource: string | null }>(`SELECT origin, provider_resource FROM flofi_account_wallets
        WHERE tenant_id=$1 AND account_id=$2 AND ecosystem=$3 AND address=$4 AND origin <> 'EXTERNAL'`,
      [tenantId, accountId, ecosystem === 'evm' ? 'EVM' : 'SOLANA', address])).rows[0];
      return row?.provider_resource ? { origin: row.origin.toLowerCase() as WalletOrigin, resource: row.provider_resource } : null;
    },
    /**
     * Saves one wallet's public metadata. The caller has already verified ownership (provider organization or a fresh wallet proof).
     * The same wallet saved again by the same account is idempotent; a wallet held by another account fails closed.
     */
    async saveWallet(accountId: string, wallet: NewWallet, now = new Date()): Promise<AccountWallet> {
      const address = canonicalAddress(wallet.ecosystem, wallet.address), label = writableWalletLabel(wallet.label), providerName = walletLabel(wallet.providerName);
      if (!address || !label || !providerName || !validProvider(wallet.provider)) fail('ACCOUNT_WALLET_INVALID');
      const managed = wallet.origin !== 'external';
      // External wallets carry no resource; a legacy Turnkey wallet always has one; a Privy wallet id is optional public metadata.
      if (managed !== isManagedProvider(wallet.provider) || (!managed && wallet.providerResource !== null)
        || (wallet.provider === LEGACY_MANAGED_PROVIDER && wallet.providerResource === null)
        || (wallet.providerResource !== null && !PROVIDER_RESOURCE.test(wallet.providerResource))) fail('ACCOUNT_WALLET_INVALID');
      const row = (await db.query<WalletRow & { account_id: string }>(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id, origin, provider, provider_name,
          provider_resource, export, label, created_at, updated_at)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11 WHERE EXISTS (SELECT 1 FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$4)
        ON CONFLICT (tenant_id, ecosystem, address) DO UPDATE SET updated_at=EXCLUDED.updated_at WHERE flofi_account_wallets.account_id=EXCLUDED.account_id
        RETURNING *`, [tenantId, wallet.ecosystem === 'evm' ? 'EVM' : 'SOLANA', address, accountId, ORIGIN_SQL[wallet.origin], wallet.provider, providerName,
        wallet.providerResource, EXPORT_SQL[exportOf(wallet.origin, wallet.provider)], label, now])).rows[0];
      if (!row) fail('ACCOUNT_WALLET_LINKED_ELSEWHERE');
      return walletOf(row!) ?? fail('ACCOUNT_WALLET_INVALID');
    },
    /**
     * BUILD-FLOFI-PRIVY-UX-001, the person's own legacy migration: the key of a legacy FloFi Wallet (Turnkey) was exported and imported into
     * this account's Privy user, which now lists the same address as an imported embedded wallet. The record keeps its address and name and
     * becomes that Privy wallet (signable through Privy; exported from Privy). Only a legacy record of this same account changes; nothing else
     * is replaced, and nothing at Turnkey or on-chain changes.
     */
    async adoptLegacyWallet(accountId: string, ecosystem: WalletEcosystem, address: string, privyWalletId: string | null, now = new Date()): Promise<AccountWallet | null> {
      if (privyWalletId !== null && !PROVIDER_RESOURCE.test(privyWalletId)) fail('ACCOUNT_WALLET_INVALID');
      const row = (await db.query<WalletRow>(`UPDATE flofi_account_wallets SET origin=$5, provider=$6, provider_name=$7, provider_resource=$8, export=$9, updated_at=$10
          WHERE tenant_id=$1 AND account_id=$2 AND ecosystem=$3 AND address=$4 AND provider=$11 RETURNING *`,
        [tenantId, accountId, ecosystem === 'evm' ? 'EVM' : 'SOLANA', address, ORIGIN_SQL.imported, MANAGED_PROVIDER, MANAGED_PROVIDER_NAME, privyWalletId,
          EXPORT_SQL[exportOf('imported', MANAGED_PROVIDER)], now, LEGACY_MANAGED_PROVIDER])).rows[0];
      return row ? walletOf(row) : null;
    },
    async renameWallet(accountId: string, ecosystem: WalletEcosystem, address: string, label: unknown, now = new Date()): Promise<void> {
      const next = writableWalletLabel(label);
      if (!next) fail(walletLabel(label) ? 'ACCOUNT_WALLET_LABEL_KEY_SHAPED' : 'ACCOUNT_WALLET_LABEL_INVALID');
      const updated = await db.query(`UPDATE flofi_account_wallets SET label=$5, updated_at=$6 WHERE tenant_id=$1 AND account_id=$2 AND ecosystem=$3 AND address=$4`,
        [tenantId, accountId, ecosystem === 'evm' ? 'EVM' : 'SOLANA', address, next, now]);
      if (!updated.rowCount) fail('ACCOUNT_WALLET_NOT_FOUND');
    },
    /**
     * Removes FloFi's association with a wallet. Nothing on-chain or at the provider changes. A wallet that is also a sign-in identity of this
     * account stops being one too, unless it is the account's only way to sign in, or the account signs in through Privy: there the wallet stays a
     * sign-in method of the account's Privy user, so it stays a sign-in identity here (BUILD-FLOFI-IDENTITY-RECOVERY-UX-001).
     */
    async removeWallet(accountId: string, ecosystem: WalletEcosystem, address: string): Promise<void> {
      await db.transaction(async tx => {
        // BUILD-FLOFI-PRIVY-UX-001: a wallet FloFi's provider keeps for this person (Privy, or a legacy FloFi Wallet that stays exportable)
        // is never removed: a Privy wallet belongs to the account's Privy user and would come back at the next sync, and a legacy record is
        // the person's only way to export it. Only external wallets can be removed.
        const held = await tx.query<{ provider: string }>(`SELECT provider FROM flofi_account_wallets WHERE tenant_id=$1 AND account_id=$2 AND ecosystem=$3
          AND address=$4 FOR UPDATE`, [tenantId, accountId, ecosystem === 'evm' ? 'EVM' : 'SOLANA', address]);
        if (!held.rows[0]) fail('ACCOUNT_WALLET_NOT_FOUND');
        if (isManagedProvider(held.rows[0]!.provider)) fail('ACCOUNT_WALLET_MANAGED_KEPT');
        if ((await tx.query(`SELECT 1 FROM credential_grants WHERE tenant_id=$1 AND owner_account=$2 AND mechanism='EVM_PRIVY_AUTOMATION_WALLET_V1'
          AND state IN ('PENDING_SIGNATURE','ACTIVE','UNCERTAIN','REVOCATION_REQUESTED') LIMIT 1`, [tenantId, address])).rowCount) fail('AUTOMATION_WALLET_IN_USE');
        const removed = await tx.query('DELETE FROM flofi_account_wallets WHERE tenant_id=$1 AND account_id=$2 AND ecosystem=$3 AND address=$4',
          [tenantId, accountId, ecosystem === 'evm' ? 'EVM' : 'SOLANA', address]);
        if (!removed.rowCount) fail('ACCOUNT_WALLET_NOT_FOUND');
        // BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: an account linked to a Privy user keeps the wallet's sign-in identity: the wallet is still a sign-in
        // method of that Privy user, and a returning account signs in only with identities it holds (`PrivySignIn.login`).
        await tx.query(`DELETE FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind=$3 AND subject=$4
          AND (SELECT count(*) FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2) > 1
          AND NOT EXISTS (SELECT 1 FROM flofi_account_identities WHERE tenant_id=$1 AND account_id=$2 AND kind='PRIVY')`,
        [tenantId, accountId, ecosystem === 'evm' ? 'EIP155' : 'SOLANA', address]);
      });
    },
  };
  return store;
}
export type AccountStore = ReturnType<typeof createAccountStore>;
