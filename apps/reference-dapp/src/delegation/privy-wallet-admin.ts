// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): what FloFi reads and prepares at Privy for an automation wallet, through the official SDK.
 *
 * Nothing here can sign. The app secret reads a wallet, its owner and a policy, and creates a policy that belongs to the wallet's own owner; adding FloFi's key
 * to the wallet, changing that policy or taking the key off again needs the person's own authorization, which only their browser holds. The half that signs is
 * `privy-wallet-signer.ts`, which owner operations never import (`boundaries.test.ts`).
 */
import type { PrivyClient } from '@privy-io/node';
import { createPrivyServer, officialPrivyApi, type PrivyServerConfig } from '../accounts/privy-server.ts';
import { isSolana, walletKey, type AutomationWalletPolicy, type OwnerFacts, type PolicyFacts, type WalletFacts } from './automation-wallet.ts';

export const WALLET_PROVIDER_UNAVAILABLE = 'AUTOMATION_WALLET_PROVIDER_UNAVAILABLE';
/** The person signed in at Privy in the browser that asks, proven by their access token, and their automation wallets as Privy lists them. */
export type WalletPerson = { readonly userId: string; readonly automationWallets: readonly string[] };
export interface AutomationWalletAdmin {
  readonly person: (accessToken: unknown) => Promise<WalletPerson>;
  /** An embedded wallet by its address, or null when this app has none there. */
  readonly wallet: (address: string, chain: string) => Promise<WalletFacts | null>;
  readonly owner: (ownerId: string) => Promise<OwnerFacts | null>;
  readonly policy: (policyId: string) => Promise<PolicyFacts | null>;
  /** A policy only `ownerId` can change. The same grant asks for the same policy, never for a second one. */
  readonly createPolicy: (policy: AutomationWalletPolicy, ownerId: string, grantId: string) => Promise<string>;
}
type Sdk = () => Promise<PrivyClient>;
export type PrivyApp = Pick<PrivyServerConfig, 'appId' | 'appSecret' | 'apiUrl'> & { readonly verificationKey?: string | null };
/** The SDK, loaded with the first call. A request that failed says nothing about the wallet. */
export function privySdk(app: PrivyApp, transport?: typeof fetch): Sdk {
  let loading: Promise<PrivyClient> | undefined;
  return () => loading ??= import('@privy-io/node').then(({ PrivyClient: Client }) => new Client({ appId: app.appId, appSecret: app.appSecret, apiUrl: app.apiUrl, timeout: 15_000, maxRetries: 1,
    ...transport ? { fetch: transport } : {} })).catch((cause: unknown) => { loading = undefined; throw new Error(WALLET_PROVIDER_UNAVAILABLE, { cause }); });
}
export const statusOf = (cause: unknown): number | null => { const status = (cause as { status?: unknown } | null)?.status; return typeof status === 'number' ? status : null; };
async function read<T>(call: () => Promise<T>): Promise<T | null> {
  try { return await call(); }
  catch (cause) { if (statusOf(cause) === 404) return null; throw new Error(WALLET_PROVIDER_UNAVAILABLE, { cause }); }
}
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const id = (value: unknown): string => { if (typeof value !== 'string' || !ID.test(value)) throw new Error('AUTOMATION_WALLET_PROVIDER_ANSWER_INVALID'); return value; };

export function privyWalletAdmin(app: PrivyApp, transport?: typeof fetch, sdk: Sdk = privySdk(app, transport)): AutomationWalletAdmin {
  const config = { ...app, verificationKey: app.verificationKey ?? null, apple: false, e2e: false }, accounts = createPrivyServer(config, officialPrivyApi(config, transport));
  return {
    async person(accessToken) {
      const { userId } = await accounts.verify(accessToken), user = await accounts.user(userId);
      return { userId, automationWallets: user.automationWallets ?? [] };
    },
    async wallet(address, chain) {
      const w = await read(async () => (await sdk()).wallets().getWalletByAddress({ address }));
      // An archived wallet, or one a custodian holds, is not the person's own embedded wallet.
      if (!w || w.chain_type !== (isSolana(chain) ? 'solana' : 'ethereum') || w.archived_at || w.custody) return null;
      if (!Array.isArray(w.additional_signers) || walletKey(chain, String(w.address)) !== walletKey(chain, address)) throw new Error('AUTOMATION_WALLET_PROVIDER_ANSWER_INVALID');
      return { walletId: id(w.id), address: walletKey(chain, String(w.address)), ownerId: w.owner_id ?? null, signers: w.additional_signers.map(s => ({ signerId: String(s.signer_id), policyIds: (s.override_policy_ids ?? []).map(String) })) };
    },
    async owner(ownerId) {
      const q = await read(async () => (await sdk()).keyQuorums().get(ownerId));
      return q && { ownerId: id(q.id), users: q.user_ids?.length ?? 0, user: q.user_ids?.length === 1 ? String(q.user_ids[0]) : null, keys: q.authorization_keys?.length ?? 0, quorums: q.key_quorum_ids?.length ?? 0 };
    },
    async policy(policyId) {
      const p = await read(async () => (await sdk()).policies().get(policyId));
      return p && { policyId: id(p.id), ownerId: p.owner_id ?? null, version: p.version, chainType: p.chain_type, rules: p.rules };
    },
    async createPolicy(policy, ownerId, grantId) {
      try {
        const created = await (await sdk()).policies().create({ ...policy, rules: policy.rules as never, owner_id: ownerId, idempotency_key: grantId });
        return id(created.id);
      } catch (cause) {
        const status = statusOf(cause);
        throw new Error(status !== null && status >= 400 && status < 500 && status !== 429 ? 'AUTOMATION_POLICY_REFUSED' : WALLET_PROVIDER_UNAVAILABLE, { cause });
      }
    },
  };
}
