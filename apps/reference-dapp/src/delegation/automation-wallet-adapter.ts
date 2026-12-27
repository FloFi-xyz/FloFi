// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): the automation wallet as an authority adapter (`adapters.ts` interface). It prepares the policy and the statement
 * the owner signs, and answers from Privy's own record, never from FloFi's, whether the permission is there, still says the same, or is gone. It cannot sign.
 *
 *   enroll   the policy is created, owned by the wallet's owner → the wallet signs the statement → the person adds FloFi's key under that policy → all of it is read back
 *   use      read back again before every execution
 *   revoke   the person takes the key off in their browser; REVOKED only once Privy no longer lists it
 */
import type { AuthorityAdapter, AuthorityState } from './adapters.ts';
import type { ChainTransport } from './chains.ts';
import type { GrantRecord } from './pg-store.ts';
import type { AutomationWalletAdmin } from './privy-wallet-admin.ts';
import { domainDigest } from './canonical.ts';
import { AUTOMATION_WALLET, grantDigest, grantMessage, grantSigned, grantTypedData, isSolana, policyHash, policyOf, walletVerdict, type AutomationWalletScope, type GrantStatement, type WalletVerdict } from './automation-wallet.ts';

const fail = (code: string): never => { throw new Error(code); };
/** What an enrollment stored, all of it needed to check it again. */
export type WalletEnrollment = { readonly kind: 'AUTOMATION_WALLET_GRANT'; readonly walletId: string; readonly policyId: string; readonly signerId: string; readonly anchor: string; readonly owner: string };
export function enrollmentOf(grant: Pick<GrantRecord, 'enrollment' | 'scope'>): { readonly enrollment: WalletEnrollment; readonly scope: AutomationWalletScope } {
  const e = grant.enrollment as Partial<WalletEnrollment>;
  if (grant.scope.mechanism !== AUTOMATION_WALLET || e.kind !== 'AUTOMATION_WALLET_GRANT' || [e.walletId, e.policyId, e.signerId, e.anchor, e.owner].some(v => typeof v !== 'string')) return fail('CREDENTIAL_SCOPE_INVALID');
  return { enrollment: e as WalletEnrollment, scope: grant.scope };
}
/** The statement of a stored grant, from its immutable columns. */
export function statementOf(grant: Pick<GrantRecord, 'grantId' | 'enrollment' | 'scope' | 'walletAddress'>): GrantStatement {
  const { enrollment: e, scope } = enrollmentOf(grant);
  return { grantId: grant.grantId, owner: e.owner, wallet: grant.walletAddress, policyId: e.policyId, signerId: e.signerId, anchor: e.anchor, scope };
}
/** The grant is the one its owner signed: the statement recomputes to its commitment, for this passkey, and the wallet itself signed it. */
export function walletGrantAnchored(grant: GrantRecord, anchor: string): boolean {
  try {
    const statement = statementOf(grant);
    return statement.anchor === anchor && grantDigest(statement) === grant.commitment && grantSigned(statement, grant.grantPayload?.signature);
  } catch { return false; }
}

/** The same on Solana: an address the System Program owns, with no data. One nobody funded yet does not exist, and is plain. */
async function plainSolana(wallet: string, t: ChainTransport): Promise<boolean> {
  const { value } = await t.rpc('getAccountInfo', [wallet, { encoding: 'base64', commitment: 'confirmed' }]) as { value: { owner?: unknown; data?: unknown } | null };
  return value === null || value.owner === '11111111111111111111111111111111' && Array.isArray(value.data) && value.data[0] === '';
}
export function automationWalletAdapter(admin: AutomationWalletAdmin, signerId: string): AuthorityAdapter {
  /** Privy's record against the grant. A read that failed throws; it is never a verdict. */
  async function verdict(grant: GrantRecord): Promise<WalletVerdict> {
    const { enrollment: e, scope } = enrollmentOf(grant);
    const wallet = await admin.wallet(grant.walletAddress, grant.chain);
    if (!wallet || wallet.walletId !== e.walletId) return { state: 'UNCERTAIN', reason: 'AUTOMATION_WALLET_NOT_FOUND' };
    const [owner, policy] = await Promise.all([wallet.ownerId ? admin.owner(wallet.ownerId) : null, admin.policy(e.policyId)]);
    if (owner && (!owner.user || domainDigest('flofi.automation-owner.v1', owner.user) !== grant.enrollment.personDigest)) return { state: 'UNCERTAIN', reason: 'AUTOMATION_WALLET_OWNER_UNEXPECTED' };
    return walletVerdict({ chain: grant.chain, wallet: grant.walletAddress, signerId: e.signerId, policyId: e.policyId, policy: policyOf(scope, grant.grantId) }, wallet, owner, policy);
  }
  /** An address with code answers calls in its own way, so the plain transactions reviewed here would no longer be the whole story. */
  const plain = async (grant: Pick<GrantRecord, 'walletAddress' | 'chain'>, t: ChainTransport) => isSolana(grant.chain) ? await plainSolana(grant.walletAddress, t) : ['0x', '0x0'].includes(String(await t.rpc('eth_getCode', [grant.walletAddress, 'latest'])).toLowerCase());
  return {
    mechanism: AUTOMATION_WALLET,
    async prepareEnrollment(input, transport) {
      const scope = input.scope;
      if (scope.mechanism !== AUTOMATION_WALLET || scope.chain !== input.chain || !input.owner) return fail('CREDENTIAL_SCOPE_INVALID');
      // Never a live policy on Solana: the policy holds each instruction and nothing holds their sum.
      if (transport.provenance !== 'MOCKED' && isSolana(scope.chain)) return fail('AUTOMATION_WALLET_EVM_ONLY');
      // The wallet has to be one Privy generated for the person signed in here, after their first: never somebody else's, their FloFi Wallet, or one whose key they imported.
      const person = await admin.person(input.accessToken);
      if (!person.automationWallets.includes(input.walletAddress)) return fail('AUTOMATION_WALLET_NOT_FOUND');
      const wallet = await admin.wallet(input.walletAddress, input.chain) ?? fail('AUTOMATION_WALLET_NOT_FOUND');
      const owner = wallet.ownerId ? await admin.owner(wallet.ownerId) : null;
      if (!owner || owner.users !== 1 || owner.user !== person.userId || owner.keys !== 0 || owner.quorums !== 0) return fail('AUTOMATION_WALLET_OWNER_UNEXPECTED');
      // A wallet some key can already sign with is somebody's running automation, or something FloFi did not set up.
      if (wallet.signers.length) return fail('AUTOMATION_WALLET_IN_USE');
      const policy = policyOf(scope, input.grantId), policyId = await admin.createPolicy(policy, owner.ownerId, input.grantId);
      const statement: GrantStatement = { grantId: input.grantId, owner: input.owner, wallet: input.walletAddress, policyId, signerId, anchor: input.anchor, scope };
      return { kind: 'AUTOMATION_WALLET_GRANT', privyUser: person.userId, personDigest: domainDigest('flofi.automation-owner.v1', person.userId), walletId: wallet.walletId, policyId, signerId, anchor: input.anchor, owner: input.owner, policyHash: policyHash(policy), ...isSolana(scope.chain) ? { message: grantMessage(statement) } : { typedData: grantTypedData(statement) }, digest: grantDigest(statement) };
    },
    async verifyEnrollment(grant, response, t) {
      const signature = (response as { signature?: unknown } | null)?.signature, statement = statementOf(grant);
      if (!grantSigned(statement, signature)) return { ok: false, code: 'ENROLLMENT_SIGNER_MISMATCH', retryable: true };
      if (!await plain(grant, t)) return { ok: false, code: 'AUTOMATION_WALLET_CODE_PRESENT' };
      const now = await verdict(grant);
      // The key is added in the browser after the statement is signed: until Privy lists it, the same signature is simply asked about again.
      if (now.state !== 'ACTIVE') return { ok: false, code: now.reason === 'AUTOMATION_SIGNER_REMOVED' ? 'AUTOMATION_SIGNER_NOT_ADDED' : now.reason, retryable: true };
      return { ok: true, commitment: grantDigest(statement), payload: { signature: String(signature).toLowerCase() }, verification: { checks: ['WALLET_SIGNATURE', 'PRIVY_OWNER', 'PRIVY_SIGNER', 'PRIVY_POLICY', 'NO_ACCOUNT_CODE'], provenance: t.provenance } };
    },
    async reconcileAuthorityState(grant, t, now): Promise<AuthorityState> {
      const at = now.toISOString();
      if (now.getTime() >= grant.expiresAt.getTime()) return { state: 'EXPIRED', verification: { reason: 'EXPIRED', at } };
      try {
        if (!await plain(grant, t)) return { state: 'UNCERTAIN', verification: { reason: 'AUTOMATION_WALLET_CODE_PRESENT', at } };
        const current = await verdict(grant);
        return current.state === 'ACTIVE' ? { state: 'ACTIVE', verification: { reason: 'VERIFIED', at, provenance: t.provenance } } : { state: current.state, verification: { reason: current.reason, at } };
      } catch { return { state: 'UNCERTAIN', verification: { reason: 'CHAIN_READ_FAILED', at } }; }
    },
    async prepareRevocation(grant, _transport, closed = []) {
      const { enrollment: e } = enrollmentOf(grant);
      if (grant.state === 'PENDING_SIGNATURE' || grant.state === 'FAILED') {
        // removeSigners removes all signers. Only offer it where each is FloFi's key under this enrollment, or under one of this wallet that was closed: a page left open can still add that one.
        const wallet = await admin.wallet(grant.walletAddress, grant.chain);
        if (!wallet || wallet.walletId !== e.walletId) return fail('AUTOMATION_WALLET_NOT_FOUND');
        if (!wallet.signers.length) return { kind: 'AUTOMATION_SIGNER_ABSENT' };
        const ours = new Set([e.policyId, ...closed]);
        if (wallet.signers.some(s => s.signerId !== e.signerId || !s.policyIds.length || s.policyIds.some(id => !ours.has(id)))) return fail('AUTOMATION_WALLET_IN_USE');
      }
      return { kind: 'REMOVE_AUTOMATION_SIGNER', wallet: grant.walletAddress, signerId: e.signerId };
    },
    async verifyRevocation(grant): Promise<AuthorityState> {
      try {
        const { enrollment: e } = enrollmentOf(grant), wallet = await admin.wallet(grant.walletAddress, grant.chain);
        if (!wallet || wallet.walletId !== e.walletId) return { state: 'UNCERTAIN', verification: { reason: 'AUTOMATION_WALLET_NOT_FOUND' } };
        return wallet.signers.some(s => s.signerId === e.signerId) ? { state: 'UNCERTAIN', verification: { reason: 'AUTOMATION_SIGNER_STILL_SET' } } : { state: 'REVOKED', verification: { reason: 'AUTOMATION_SIGNER_REMOVED' } };
      } catch { return { state: 'UNCERTAIN', verification: { reason: 'CHAIN_READ_FAILED' } }; }
    },
  };
}
