// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P06): the one reader of what an EVM wallet says it can do (EIP-5792 `wallet_getCapabilities`), shared by the
 * browser that asks the wallet and the server that receives the browser's report. A capability is only ever what the wallet answered: a chain it does
 * not mention, a failed request or one that takes too long stays unknown, never "no".
 *
 * FloFi Wallet answers for itself (`wallet/flofi-evm-provider.ts`), from what FloFi's server read of its address on each chain: `supported` when the address is
 * already delegated to a reviewed smart account, `unsupported` otherwise. It never answers `ready`: that word means the wallet would upgrade the
 * account inside the same confirmation, and FloFi Wallet installs a delegation only after the owner's recorded consent, never as a side effect.
 *
 * Explicit `.ts` semantics only (no value import of a browser or server module): the plain-Node API loads it.
 */
import { eip5792 } from '@defi-workflow-engine/reference-compiler';

export type EvmWalletKind = 'INJECTED' | 'FLOFI_WALLET';
export type AtomicStatus = eip5792.AtomicStatus;

/** How long FloFi waits for a wallet's EIP-5792 capabilities before treating them as unknown. */
export const CAPABILITIES_TIMEOUT_MS = 5_000;
/** `request`, or a WALLET_CAPABILITIES_TIMEOUT rejection once the wallet took too long: a silent wallet never holds a Review or a send forever. */
export async function capabilitiesInTime<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('WALLET_CAPABILITIES_TIMEOUT')), CAPABILITIES_TIMEOUT_MS); })]);
  } finally { clearTimeout(timer); }
}
/**
 * What a wallet reported for one chain, or null when it reported nothing for it. EIP-5792: a capability the wallet has on every chain is listed only
 * once, under `0x0`, and not repeated in the chain's own entry. So both are read together, the chain's own entry winning where both name one.
 */
function reportedCapabilities(capabilities: unknown, chainId: bigint): Readonly<Record<string, unknown>> | null {
  const all = capabilities && typeof capabilities === 'object' ? capabilities as Record<string, unknown> : null;
  if (!all) return null;
  const entry = (id: bigint) => {
    const key = Object.keys(all).find(k => /^0x[0-9a-fA-F]+$/.test(k) && BigInt(k) === id), value = key ? all[key] : null;
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
  };
  const shared = entry(0n), own = entry(chainId);
  return shared || own ? { ...shared, ...own } : null;
}
/** The `atomic` status a wallet reported for one chain; an answer without `atomic` means it offers no atomic batching there. */
export function reportedAtomic(capabilities: unknown, chainId: number): AtomicStatus | null {
  const reported = reportedCapabilities(capabilities, BigInt(chainId));
  return reported && eip5792.atomicCapability({ ['0x' + chainId.toString(16)]: reported }, chainId);
}
/** Whether the wallet REPORTS EIP-5792 `paymasterService` for this chain; never assumed. */
export function reportedPaymasterService(capabilities: unknown, chainId: bigint): boolean {
  return (reportedCapabilities(capabilities, chainId)?.paymasterService as { supported?: unknown } | null | undefined)?.supported === true;
}

const EVM_CHAIN = /^eip155:[1-9][0-9]{0,18}$/;
/**
 * The `atomic` map of a wallet profile a browser sent, read strictly: known chains and statuses only, and only the words this kind of wallet can
 * say. It chooses the interaction and grants nothing: FloFi Wallet's answer is checked on chain again when its group is prepared and signed.
 */
export function atomicProfile(wallet: EvmWalletKind, value: unknown): Readonly<Record<string, AtomicStatus>> {
  const atomic: Record<string, AtomicStatus> = {};
  for (const [chain, status] of Object.entries(value && typeof value === 'object' ? value as Record<string, unknown> : {}))
    if (EVM_CHAIN.test(chain) && (status === 'supported' || status === 'unsupported' || status === 'ready' && wallet === 'INJECTED')) atomic[chain] = status;
  return atomic;
}
