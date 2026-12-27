// SPDX-License-Identifier: AGPL-3.0-only
/**
 * One projection per request/session, over references already admitted by that boundary.
 * Never persist, send to a model, accept from a client or use as proof. In particular a
 * connected provider, an account link and permission to read positions are independent.
 */
import type { PrivyAutomationWallets } from '../accounts/privy-context';
import { canonicalUniversalAddress, isUniversalQuoteSubject, parseBitcoinAddress, UNIVERSAL_NETWORKS, universalNetworkOfChain } from '@defi-workflow-engine/workflow-contracts';
import type { SnapshotWallet } from './portfolio-snapshot.ts';
import type { WalletRef } from '../platform/handoff-store.ts';
import type { AuthorizationView, DelegationOverviewView } from '../delegation/views.ts';

type Reference = Pick<SnapshotWallet, 'namespace' | 'address'>;
export type WalletEvidence = Reference & {
  readonly provider?: string;
  readonly origin: 'ACCOUNT' | 'PROOF' | 'SAVED' | 'CONNECTED' | 'GRANT';
  readonly verified?: boolean;
  readonly readable?: boolean;
  /** Only the live adapter for this operation can report signing support. */
  readonly session?: { readonly chain: string; readonly canSign: boolean };
  readonly grant?: Pick<NonNullable<AuthorizationView['wallet']>, 'grantId' | 'chain' | 'state'> & {
    readonly authorizationId: string; readonly available: boolean;
  };
};
// Also exclude automation wallets for which no grant was loaded on this surface.
export function reservedWallets(automation?: PrivyAutomationWallets): WalletEvidence[] {
  return [
    ...(automation?.wallets ?? []).map(address => ({ namespace: 'eip155' as const, address, origin: 'GRANT' as const, provider: 'privy' })),
    ...(automation?.solana?.wallets ?? []).map(address => ({ namespace: 'solana' as const, address, origin: 'GRANT' as const, provider: 'privy' })),
  ];
}

// The overview is already scoped by the server to the proven owner. Project only
// the link, never its policy, balances, signatures or enrollment material.
export function automationEvidence(overview: Pick<DelegationOverviewView, 'availability' | 'authorizations'>): WalletEvidence[] {
  const { availability, authorizations } = overview, service = availability.automationWallet;
  return authorizations.flatMap(({ authorizationId, wallet, manifest }) => {
    if (!wallet) return [];
    const { address, grantId, chain, state } = wallet, namespace = chain.startsWith('solana:') ? 'solana' : 'eip155';
    const available = availability.enabled && service?.unavailable === null && service.chains.includes(chain)
      && (availability.mode === 'MOCKED_HARNESS' || availability.mode === 'PRODUCTION' && namespace === 'eip155')
      && (!manifest.minimumReceive || service.swaps === true);
    return [{ namespace, address, provider: 'privy', origin: 'GRANT', grant: { authorizationId, grantId, chain, state, available } }];
  });
}

export function walletKey({ namespace, address }: Reference): string {
  const canonical = namespace === 'eip155' ? address.toLowerCase() : namespace === 'bip122' ? parseBitcoinAddress(address)?.address ?? address : address;
  return `${namespace}:${canonical}`;
}
export function distinctWallets<T extends Reference>(input: readonly T[]): T[] {
  const seen = new Set<string>();
  return input.filter(wallet => {
    const key = walletKey(wallet);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
export function operationWalletAddress(ecosystem: 'evm' | 'solana' | 'bitcoin', address: unknown): string | null {
  try {
    const canonical = canonicalUniversalAddress(UNIVERSAL_NETWORKS[ecosystem === 'evm' ? 'base' : ecosystem], address);
    return isUniversalQuoteSubject(canonical) ? null : canonical;
  } catch { return null; }
}

export function walletContext(input: readonly WalletEvidence[], state: 'READY' | 'LOADING' | 'UNAVAILABLE' = 'READY') {
  const groups = new Map<string, WalletEvidence[]>();
  for (const item of input) {
    const id = walletKey(item), group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  const wallets = Array.from(groups, ([id, evidence]) => {
    const { namespace, address } = evidence[0]!;
    const ecosystem = namespace === 'eip155' ? 'evm' : namespace === 'solana' ? 'solana' : 'bitcoin';
    const canonical = operationWalletAddress(ecosystem, address);
    const automation = evidence.some(item => item.origin === 'GRANT');
    const grants = evidence.flatMap(item => item.origin === 'GRANT' && item.grant ? [item.grant] : []);
    const networks = Object.values(UNIVERSAL_NETWORKS).filter(network => network.chain.startsWith(namespace + ':')
      && (!automation || grants.some(grant => grant.chain === network.chain))).map(network => network.chain);
    const connected = evidence.filter(item => item.origin === 'CONNECTED');
    const verified = evidence.some(item => item.origin !== 'SAVED' && item.origin !== 'GRANT' && item.verified === true);
    // Keep an invalid input for its reader to refuse (never turn malformed data into an empty account).
    return { id, namespace, address, ecosystem, canonical, networks, evidence, grants, automation, verified,
      connected: connected.length > 0, readable: !automation && evidence.some(item => item.readable === true && item.origin !== 'SAVED'),
      receivable: !automation && canonical !== null,
      signing: connected.filter(item => !automation && canonical && item.session?.canSign && networks.includes(item.session.chain)
        && (namespace !== 'bip122' || item.verified === true && item.provider !== 'FLOFI_EMBEDDED' && !!item.provider)) };
  });
  return { wallets, state };
}
export type WalletContext = ReturnType<typeof walletContext>;
type Selection = { readonly kind: 'RESOLVED'; readonly address: string }
  | { readonly kind: 'MISSING' | 'UNSUPPORTED' | 'AMBIGUOUS' | 'UNAUTHORIZED' | 'DISCONNECTED' | 'UNAVAILABLE' | 'LOADING' | 'DISABLED' };

/** Registry compatibility, deployment availability and the caller's permission are separate.
 * SIGN selects a provider to ask for a signature. It never authorizes or submits an operation.
 * Delegated execution remains exclusively in automationWalletGraph with its exact grant. */
export function resolveWallet(context: WalletContext, request: {
  readonly chain: string; readonly use: 'READ' | 'RECEIVE' | 'SIGN' | 'BITCOIN_PSBT'; readonly enabled: boolean;
  readonly address?: string | null; readonly bound?: string | null; readonly provider?: string;
}): Selection {
  const network = universalNetworkOfChain(request.chain);
  if (!network) return { kind: 'UNSUPPORTED' };
  if (!request.enabled) return { kind: 'DISABLED' };
  if (context.state !== 'READY') return { kind: context.state };
  const ecosystem = network.ecosystem === 'EVM' ? 'evm' : network.ecosystem === 'SOLANA' ? 'solana' : 'bitcoin';
  // Only the dedicated, proof-bound Bitcoin coordinator can admit a signer.
  if (ecosystem === 'bitcoin' && (request.use === 'SIGN' || request.use === 'RECEIVE' && !request.address)) return { kind: 'UNSUPPORTED' };
  if (request.use === 'BITCOIN_PSBT' && (ecosystem !== 'bitcoin' || !request.bound || !request.provider)) return { kind: 'UNSUPPORTED' };
  const signing = request.use === 'SIGN' || request.use === 'BITCOIN_PSBT';
  let candidates = context.wallets.filter(wallet => wallet.networks.includes(request.chain));
  for (const choice of [request.bound, request.address]) {
    if (choice == null) continue;
    const address = operationWalletAddress(ecosystem, choice);
    if (!address) return { kind: 'UNSUPPORTED' };
    candidates = candidates.filter(wallet => wallet.canonical === address);
    if (!candidates.length) return { kind: 'UNAUTHORIZED' };
  }
  if (!candidates.length) return { kind: 'MISSING' };
  const eligible = candidates.flatMap(wallet => {
    if (!wallet.canonical || wallet.automation) return [];
    if (signing) return wallet.signing.filter(item => item.session!.chain === request.chain
      && (request.provider === undefined || item.provider === request.provider)).map(item => ({ address: wallet.canonical!, provider: item.provider }));
    return (request.use === 'READ' ? wallet.readable : wallet.receivable) ? [{ address: wallet.canonical, provider: undefined }] : [];
  });
  if (!eligible.length) return { kind: signing && candidates.every(wallet => !wallet.connected && !wallet.automation) ? 'DISCONNECTED' : 'UNAUTHORIZED' };
  const first = eligible[0]!;
  if (eligible.some(item => item.address !== first.address || item.provider !== first.provider)) return { kind: 'AMBIGUOUS' };
  return { kind: 'RESOLVED', address: first.address };
}

/** A handoff can use only fresh server proofs. Keep the original proof object and its exact binding. */
export function provenWallet(wallets: readonly WalletRef[], namespace: WalletRef['namespace'], bound?: string): WalletRef | null {
  const proofs = distinctWallets(wallets.filter(wallet => wallet.namespace === namespace && (bound === undefined || wallet.address === bound)));
  return proofs.length === 1 ? proofs[0]! : null;
}
