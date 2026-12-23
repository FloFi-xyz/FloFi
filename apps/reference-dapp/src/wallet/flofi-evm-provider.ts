// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTH-WALLETS-001: FloFi Wallet as an EIP-1193 provider on the product page (spec §4, §5, §6). One provider object per
 * managed address, so changing address is changing provider identity (the Review binding retires, as with any wallet switch).
 *
 * Every store keeps its own gates unchanged (Review → Manifest → begin → handoff → send → report → observe); this object only replaces the
 * wallet behind `eth_sendTransaction`:
 * - Accounts and chain are local: the address is the account's own managed wallet; the chain is one of the four catalog mainnets (Base,
 *   Arbitrum, Ethereum, Robinhood Chain); any other chain is 4902 and `wallet_addEthereumChain` is refused.
 * - Reads the product page cannot do itself (pending nonce, fees) go to FloFi's server, for this account's own address only.
 * - `eth_sendTransaction` needs the reviewed run the store bound right before its send (`bindFloFiSigning`); without one the action is not
 *   supported by FloFi Wallet. Legacy `gasPrice` requests are refused. Missing nonce/fees are filled from FloFi's server and shown, and
 *   checked, by FloFi Wallet. The person signs in FloFi Wallet; FloFi broadcasts the signed bytes once, bound to the same attempt.
 * - EIP-5792 (BUILD-FLOFI-WALLET-PARITY-MASTER-002, P01): `wallet_getCapabilities` answers `atomic` from what FloFi's server reads of this address (`supported` once it
 *   is a reviewed smart account, else `unsupported`; never `ready`). `wallet_sendCalls` takes only a workflow run's reviewed batch, atomic, on this
 *   chain: it becomes ONE transaction of the address to itself (`user-funded/own-batch.ts`), signed like any other and sent once by FloFi.
 *   `wallet_getCallsStatus` answers for the batches this page sent; the run itself keeps every batch, whatever this page forgets.
 * - Errors (spec §5): 4001 only when the person cancels before Sign; 4100 for a refusal proven to precede any signature; after that point
 *   every failure is a plain `FLOFI_WALLET_SUBMISSION_UNKNOWN` error (no EIP-1193 refusal code), so the store observes instead of
 *   cancelling, and the signed bytes are dropped here.
 */
import { eip5792 } from '@defi-workflow-engine/reference-compiler';
import { ownBatchOf, ownBatchTransaction, OWN_BATCH_CAPABILITY } from '../user-funded/own-batch';
import { classifySigningFailure, isWalletBatchFlow, PRE_SIGNATURE_CODES, type EvmSignedAuthorization, type SigningContext } from './flofi-signing';
import { registerFloFiSigningTarget, takeFloFiSigning, type FloFiWalletRequest } from './flofi-wallet-channel';
import type { EvmProvider } from './evm-discovery';
import { parseEvmAuthorization, parseEvmTypedData, type WalletResult } from '../wallet-app/protocol';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
export type FloFiEvmDeps = {
  readonly request: (request: FloFiWalletRequest) => Promise<WalletResult>;
  readonly pendingNonce: (chainId: string, address: string) => Promise<Result<string>>;
  readonly fees: (chainId: string) => Promise<Result<{ readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string }>>;
  readonly broadcast: (signing: SigningContext, raw: string) => Promise<Result<{ readonly kind: 'HASH'; readonly hash: string } | { readonly kind: 'UNKNOWN'; readonly code: string }>>;
  /** MASTER-002 (P01): whether this address can run several calls as one transaction on each chain (`floFiEvmAtomic`), and a sent batch's receipt. */
  readonly atomic: (address: string, chainIds: readonly string[]) => Promise<Result<Readonly<Record<string, 'supported' | 'unsupported'>>>>;
  readonly receipt: (chainId: string, hash: string) => Promise<Result<{ readonly transactionHash: string; readonly status: string; readonly blockNumber: string; readonly blockHash: string;
    readonly gasUsed: string } | null>>;
  /** Called when the page connects or disconnects this address (`markFloFiAccount`). */
  readonly connected?: (address: string, connected: boolean) => void;
};
export type FloFiEvmProvider = EvmProvider & { readonly isFloFiWallet: true; readonly address: string };
/** The four catalog mainnets FloFi Wallet signs on (Base first: the default chain before any switch). */
export const FLOFI_EVM_CHAINS: readonly string[] = Object.freeze(['0x2105', '0xa4b1', '0x1', '0x1237']);
export const FLOFI_WALLET_RDNS = 'xyz.flofi.wallet';

/** An EIP-1193 error object (`code`, `message`, `data`). */
export class FloFiProviderError extends Error {
  readonly code: number; readonly data: { readonly code: string };
  constructor(code: number, flofiCode: string) { super(flofiCode); this.name = 'FloFiProviderError'; this.code = code; this.data = { code: flofiCode }; }
}
const refused = (code: string) => new FloFiProviderError(4100, code);
const unsupported = (code = 'FLOFI_WALLET_METHOD_UNSUPPORTED') => new FloFiProviderError(4200, code);
/** EIP-5792: an unsupported non-optional capability, an unsupported chain, an id already used, an unknown id, no atomic execution. Nothing was sent. */
const EIP5792 = Object.freeze({ capability: 5700, chain: 5710, duplicate: eip5792.DUPLICATE_ID, unknown: eip5792.UNKNOWN_BUNDLE_ID, atomicity: 5760 });
/** A failure after FloFi Wallet may have signed: never a refusal code, never "rejected". */
const unknown = (code = 'FLOFI_WALLET_SUBMISSION_UNKNOWN') => new Error(code);
const ADDRESS = /^0x[0-9a-f]{40}$/, DATA = /^0x(?:[0-9a-f]{2})*$/;
function quantity(value: unknown, fallback?: string): string {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(value)) return `0x${BigInt(value).toString(16)}`;
  if (typeof value === 'bigint' && value >= 0n) return `0x${value.toString(16)}`;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return `0x${value.toString(16)}`;
  throw refused('FLOFI_WALLET_REQUEST_INVALID');
}
function utf8(value: unknown): string {
  if (typeof value !== 'string' || !value) throw refused('FLOFI_WALLET_REQUEST_INVALID');
  if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(value)) return value;
  const bytes = Uint8Array.from(value.slice(2).match(/../g)!, byte => parseInt(byte, 16));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw refused('FLOFI_WALLET_MESSAGE_UNSUPPORTED'); }
}
/**
 * Maps a FloFi Wallet failure to the provider's error: 4001 only for a cancel before Sign; 4100 only for proven pre-signature refusals. A
 * signature request (typed data, an authorization: nothing is broadcast by it) refused because its single signature was already claimed keeps
 * that code (`keepClaimed`), still as an unknown outcome (no refusal code), so the page can say why the wallet is not asked again.
 */
function failure(cause: unknown, unknownCode = 'FLOFI_WALLET_SUBMISSION_UNKNOWN', keepClaimed = false): Error {
  const code = cause instanceof Error ? cause.message : '';
  const kind = classifySigningFailure(code);
  return kind === 'rejected' ? new FloFiProviderError(4001, code) : kind === 'refused' ? refused(code)
    : unknown(keepClaimed && code === 'FLOFI_WALLET_ALREADY_SIGNED' ? code : unknownCode);
}

const retirers = new WeakMap<object, () => void>();
export function createFloFiEvmProvider(address: string, deps: FloFiEvmDeps): FloFiEvmProvider {
  const owner = address.toLowerCase();
  if (!ADDRESS.test(owner)) throw new Error('FLOFI_WALLET_REQUEST_INVALID');
  let chainId = FLOFI_EVM_CHAINS[0]!, connected = false, sending = false;
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const emit = (event: string, ...args: unknown[]) => { for (const listener of [...listeners.get(event) ?? []]) { try { listener(...args); } catch { /* a listener never breaks the provider */ } } };
  const own = (value: unknown) => typeof value === 'string' && value.toLowerCase() === owner;
  /** The batches this page sent, by their EIP-5792 id. A reload forgets them: their run recorded each before it was sent. */
  const batches = new Map<string, { readonly chainId: string; readonly hash: string }>();

  async function sendTransaction(input: unknown, provider: object, batch: SigningContext | null = null, authorization?: EvmSignedAuthorization): Promise<string> {
    // The reviewed run this send belongs to; a store that names none is a flow FloFi Wallet cannot bind yet.
    const signing = batch ?? takeFloFiSigning(provider);
    // A run's batch is asked for as a batch (`wallet_sendCalls`), never as a transaction whose parts nobody named.
    if (!signing || !batch && isWalletBatchFlow(signing.flow)) throw refused('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
    const tx = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
    if (!tx || !own(tx.from)) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
    if ('gasPrice' in tx) throw refused('FLOFI_WALLET_LEGACY_GAS_UNSUPPORTED');
    if (tx.type !== undefined && quantity(tx.type) !== '0x2') throw refused('FLOFI_WALLET_LEGACY_GAS_UNSUPPORTED');
    if ('accessList' in tx || 'authorizationList' in tx || 'maxFeePerBlobGas' in tx) throw refused('FLOFI_WALLET_REQUEST_INVALID');
    if (tx.chainId !== undefined && quantity(tx.chainId) !== chainId) throw refused('FLOFI_WALLET_NETWORK_UNSUPPORTED');
    const to = typeof tx.to === 'string' ? tx.to.toLowerCase() : '', data = typeof tx.data === 'string' ? tx.data.toLowerCase() : tx.data === undefined ? '0x' : null;
    if (!ADDRESS.test(to) || data === null || !DATA.test(data) || tx.gas === undefined) throw refused('FLOFI_WALLET_REQUEST_INVALID');
    if ((tx.maxFeePerGas === undefined) !== (tx.maxPriorityFeePerGas === undefined)) throw refused('FLOFI_WALLET_REQUEST_INVALID');
    let nonce: string, maxFeePerGas: string, maxPriorityFeePerGas: string;
    if (tx.nonce !== undefined) nonce = quantity(tx.nonce);
    else { const read = await deps.pendingNonce(chainId, owner).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_NETWORK_READ_FAILED' })); if (!read.ok) throw refused(read.code); nonce = quantity(read.value); }
    if (tx.maxFeePerGas !== undefined) { maxFeePerGas = quantity(tx.maxFeePerGas); maxPriorityFeePerGas = quantity(tx.maxPriorityFeePerGas); }
    else {
      const read = await deps.fees(chainId).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_NETWORK_READ_FAILED' }));
      if (!read.ok) throw refused(read.code);
      maxFeePerGas = quantity(read.value.maxFeePerGas); maxPriorityFeePerGas = quantity(read.value.maxPriorityFeePerGas);
    }
    if (BigInt(maxPriorityFeePerGas) > BigInt(maxFeePerGas)) throw refused('FLOFI_WALLET_REQUEST_INVALID');
    const request = { op: 'evm_sign_transaction' as const, address: owner, signing,
      tx: { from: owner, to, value: quantity(tx.value, '0x0'), data, chainId, nonce, gas: quantity(tx.gas), maxFeePerGas, maxPriorityFeePerGas, ...authorization ? { authorization } : {} } };
    let raw: string;
    try {
      const result = await deps.request(request) as { signedTransaction?: unknown };
      const signed = typeof result.signedTransaction === 'string' ? result.signedTransaction.toLowerCase().replace(/^(?:0x)?/, '0x') : '';
      if (!(authorization ? /^0x04(?:[0-9a-f]{2})+$/ : /^0x02(?:[0-9a-f]{2})+$/).test(signed)) throw unknown();
      raw = signed;
    } catch (cause) { throw failure(cause); }
    // From here a signature exists: FloFi broadcasts it once, bound to the same attempt; any doubt is UNKNOWN and the bytes are dropped.
    const sent = await deps.broadcast(signing, raw).catch(() => null);
    if (sent?.ok && sent.value.kind === 'HASH' && /^0x[0-9a-f]{64}$/.test(sent.value.hash)) return sent.value.hash;
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P08): confirmed after the Review's time. The server answers this for exactly the reviewed attempt, before it claims or
    // sends anything, and an expired Review never opens again: nothing was sent or will be. As unknown it kept the transaction number for good.
    if (sent && !sent.ok && sent.code === 'FLOFI_WALLET_REVIEW_EXPIRED') throw refused(sent.code);
    // MASTER-002 (P01): a batch is sent only after its run recorded it, so each of FloFi's own refusals here says that nothing was sent or will be.
    if (batch && sent && !sent.ok && PRE_SIGNATURE_CODES.has(sent.code)) throw refused(sent.code);
    throw unknown();
  }

  /** `wallet_getCapabilities`: `atomic` on the four mainnets, only what FloFi's server read. A chain it could not read is left out (unknown). */
  async function capabilities(args: readonly unknown[]): Promise<Record<string, unknown>> {
    if (!own(args[0])) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
    const asked = args[1] === undefined ? FLOFI_EVM_CHAINS : Array.isArray(args[1]) ? args[1].map(id => quantity(id)) : null;
    if (!asked) throw refused('FLOFI_WALLET_REQUEST_INVALID');
    const chains = [...new Set(asked)].filter(id => FLOFI_EVM_CHAINS.includes(id));
    if (!chains.length) return {};
    const read = await deps.atomic(owner, chains).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_NETWORK_READ_FAILED' }));
    if (!read.ok) throw refused(read.code);
    return Object.fromEntries(Object.entries(read.value).filter(([id]) => chains.includes(id)).map(([id, status]) => [id, { atomic: { status } }]));
  }
  /**
   * `wallet_sendCalls` of the reviewed run the store bound right before. The request must be exactly one FloFi prepares (version, atomic, this address
   * and chain, an id) with the reviewed transaction words beside it; the transaction is rebuilt here from its calls and FloFi's server gate then
   * compares every field with the run's own preparation before the person is asked anything.
   *
   * MASTER-003 (P02), an address's first batch: the authorization that upgrades it is signed first, bound to the same run (Privy shows no screen for it: the owner
   * agreed in FloFi, and the gate refuses without that record), then the one transaction that carries it. A cancel of the transaction drops both.
   */
  async function sendCalls(input: unknown, provider: object): Promise<{ readonly id: string }> {
    const signing = takeFloFiSigning(provider);
    if (!signing || !isWalletBatchFlow(signing.flow)) throw refused('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
    const r = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
    if (!r || r.version !== eip5792.SEND_CALLS_VERSION || typeof r.id !== 'string' || !/^0x[0-9a-f]{64}$/.test(r.id) || !Array.isArray(r.calls)) throw refused('FLOFI_WALLET_REQUEST_INVALID');
    if (!own(r.from)) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
    if (quantity(r.chainId) !== chainId) throw new FloFiProviderError(EIP5792.chain, 'FLOFI_WALLET_NETWORK_UNSUPPORTED');
    if (r.atomicRequired !== true) throw new FloFiProviderError(EIP5792.atomicity, 'FLOFI_WALLET_REQUEST_INVALID');
    if (batches.has(r.id)) throw new FloFiProviderError(EIP5792.duplicate, 'FLOFI_WALLET_ALREADY_SIGNED');
    const asked = r.capabilities && typeof r.capabilities === 'object' ? r.capabilities as Record<string, unknown> : {};
    // No sponsor, no other capability: only an optional one may be left unanswered.
    if (Object.entries(asked).some(([name, value]) => name !== OWN_BATCH_CAPABILITY && (value as { optional?: unknown } | null)?.optional !== true))
      throw new FloFiProviderError(EIP5792.capability, 'FLOFI_WALLET_METHOD_UNSUPPORTED');
    const facts = ownBatchOf({ kind: 'EVM_WALLET_BATCH', self: asked[OWN_BATCH_CAPABILITY] });
    if (!facts) throw refused('FLOFI_WALLET_REQUEST_INVALID');
    let tx: ReturnType<typeof ownBatchTransaction>;
    try {
      // The request's own calls, re-encoded by the one builder of such a request: anything else in it is refused.
      const calls = (r.calls as readonly { to?: unknown; value?: unknown; data?: unknown }[]).map(c => ({ target: String(c.to), value: BigInt(String(c.value ?? '0x0')), data: String(c.data ?? '0x') }));
      tx = ownBatchTransaction(facts, eip5792.sendCallsRequest(Number(BigInt(chainId)), owner, calls, r.id));
    } catch { throw refused('FLOFI_WALLET_REQUEST_INVALID'); }
    const word = (value: string) => `0x${BigInt(value).toString(16)}`;
    let authorization: EvmSignedAuthorization | undefined;
    if (tx.authorization) {
      const { address: contractAddress, nonce } = tx.authorization;
      let signature: string;
      try { signature = await requestAuthorization({ chainId: tx.authorization.chainId, contractAddress, nonce: nonce.toString() }, signing); }
      catch (cause) { throw failure(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
      authorization = { contractAddress, nonce: `0x${nonce.toString(16)}`, signature };
    }
    const hash = await sendTransaction({ from: tx.from, to: tx.to, value: '0x0', data: tx.data, chainId, nonce: word(tx.nonce), gas: word(tx.gas),
      maxFeePerGas: word(tx.maxFeePerGas), maxPriorityFeePerGas: word(tx.maxPriorityFeePerGas) }, provider, signing, authorization);
    batches.set(r.id, { chainId, hash });
    return { id: r.id };
  }
  /** `wallet_getCallsStatus` of a batch this page sent: pending (100) until the chain has its receipt, then confirmed (200) or reverted whole (500). */
  async function callsStatus(id: unknown): Promise<Record<string, unknown>> {
    const batch = typeof id === 'string' ? batches.get(id) : undefined;
    if (!batch) throw new FloFiProviderError(EIP5792.unknown, 'FLOFI_WALLET_REQUEST_INVALID');
    const read = await deps.receipt(batch.chainId, batch.hash).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_NETWORK_READ_FAILED' }));
    const receipt = read.ok ? read.value : null, base = { version: eip5792.SEND_CALLS_VERSION, id, chainId: batch.chainId, atomic: true };
    return receipt ? { ...base, status: receipt.status === '0x1' ? 200 : 500, receipts: [{ ...receipt, logs: [] }] } : { ...base, status: 100 };
  }

  /**
   * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: `eth_signTypedData_v4` of the reviewed run the store bound right before (a 0x Gasless trade or its
   * gasless approval). The typed data's domain chain must be the provider's chain; FloFi's server re-derives the exact payload from the reviewed
   * attempt before Privy is asked. A signature, once returned, only travels back to the store (FloFi relays it after verifying it again).
   */
  async function signTypedData(args: readonly unknown[], provider: object): Promise<string> {
    const signing = takeFloFiSigning(provider);
    if (!signing) throw refused('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
    if (!own(args[0])) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
    let payload: unknown = args[1];
    if (typeof payload === 'string') { if (payload.length > 65_536) throw refused('FLOFI_WALLET_REQUEST_INVALID'); try { payload = JSON.parse(payload); } catch { throw refused('FLOFI_WALLET_REQUEST_INVALID'); } }
    const typedData = parseEvmTypedData(payload) ?? (() => { throw refused('FLOFI_WALLET_TYPED_DATA_UNSUPPORTED'); })();
    const domainChain = typedData.domain.chainId;
    if ((typeof domainChain !== 'number' && typeof domainChain !== 'string') || quantity(typeof domainChain === 'string' && !domainChain.startsWith('0x') ? Number(domainChain) : domainChain) !== chainId)
      throw refused('FLOFI_WALLET_NETWORK_UNSUPPORTED');
    try {
      const result = await deps.request({ op: 'evm_sign_typed_data', address: owner, typedData, signing }) as { signature?: unknown };
      const signature = typeof result.signature === 'string' ? result.signature.toLowerCase().replace(/^(?:0x)?/, '0x') : '';
      if (!/^0x[0-9a-f]{130}$/.test(signature)) throw new Error('FLOFI_WALLET_RESPONSE_INVALID');
      return signature;
    } catch (cause) { throw failure(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN', true); }
  }

  /** The signature of one reviewed authorization, as FloFi's server gate allowed it and this browser verified it (`flofi-privy-signer.ts`). */
  async function requestAuthorization(authorization: { readonly chainId: number; readonly contractAddress: string; readonly nonce: string }, signing: SigningContext): Promise<string> {
    const result = await deps.request({ op: 'evm_sign_authorization', address: owner, authorization, signing }) as { signature?: unknown };
    const signature = typeof result.signature === 'string' ? result.signature.toLowerCase().replace(/^(?:0x)?/, '0x') : '';
    if (!/^0x[0-9a-f]{130}$/.test(signature)) throw new Error('FLOFI_WALLET_RESPONSE_INVALID');
    return signature;
  }
  /**
   * Owner requirement (FloFi Wallet + Circle): FloFi's own `flofi_signAuthorization` — an EIP-7702 authorization of the reviewed run the store bound
   * right before (a Circle-paid group's upgrade, after the person's consent in FloFi). The tuple's chain must be the provider's chain (never 0);
   * FloFi's server re-derives it and refuses anything but the pinned Simple7702Account v0.8 with the account's current nonce. No other dapp
   * method signs an authorization (FloFi Wallet answers `wallet_*` authorization requests with 4200).
   */
  async function signAuthorization(args: readonly unknown[], provider: object): Promise<string> {
    const signing = takeFloFiSigning(provider);
    if (!signing) throw refused('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
    if (!own(args[0])) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
    const raw = args[1] && typeof args[1] === 'object' && !Array.isArray(args[1]) ? args[1] as Record<string, unknown> : null;
    if (!raw || Object.keys(raw).length !== 3 || quantity(raw.chainId) !== chainId) throw refused(raw ? 'FLOFI_WALLET_NETWORK_UNSUPPORTED' : 'FLOFI_WALLET_REQUEST_INVALID');
    const authorization = parseEvmAuthorization({ chainId: Number(BigInt(chainId)), contractAddress: raw.contractAddress,
      nonce: typeof raw.nonce === 'string' && /^0x[0-9a-fA-F]{1,16}$/.test(raw.nonce) ? BigInt(raw.nonce).toString() : null });
    if (!authorization) throw refused('FLOFI_WALLET_REQUEST_INVALID');
    try { return await requestAuthorization(authorization, signing); } catch (cause) { throw failure(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN', true); }
  }

  const provider: FloFiEvmProvider = {
    isFloFiWallet: true, address: owner,
    async request({ method, params = [] }: { method: string; params?: unknown[] }): Promise<unknown> {
      const args = Array.isArray(params) ? params : [];
      switch (method) {
        case 'eth_requestAccounts':
          if (!connected) { connected = true; deps.connected?.(owner, true); emit('connect', { chainId }); emit('accountsChanged', [owner]); }
          return [owner];
        case 'eth_accounts': return connected ? [owner] : [];
        case 'eth_chainId': return chainId;
        case 'net_version': return BigInt(chainId).toString();
        case 'wallet_switchEthereumChain': {
          const target = args[0] && typeof args[0] === 'object' ? quantity((args[0] as { chainId?: unknown }).chainId) : '';
          if (!FLOFI_EVM_CHAINS.includes(target)) throw new FloFiProviderError(4902, 'FLOFI_WALLET_NETWORK_UNSUPPORTED');
          if (target !== chainId) { chainId = target; emit('chainChanged', chainId); }
          return null;
        }
        case 'wallet_addEthereumChain': throw unsupported('FLOFI_WALLET_NETWORK_UNSUPPORTED');
        case 'eth_getTransactionCount': {
          if (!own(args[0])) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
          if (args[1] !== 'pending') throw unsupported();
          const read = await deps.pendingNonce(chainId, owner).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_NETWORK_READ_FAILED' }));
          if (!read.ok) throw refused(read.code);
          return quantity(read.value);
        }
        case 'personal_sign': {
          if (!connected || !own(args[1])) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
          const message = utf8(args[0]);
          try {
            const result = await deps.request({ op: 'evm_sign_message', address: owner, message }) as { signature?: unknown };
            const signature = typeof result.signature === 'string' ? result.signature.toLowerCase().replace(/^(?:0x)?/, '0x') : '';
            if (!/^0x[0-9a-f]{130}$/.test(signature)) throw new Error('FLOFI_WALLET_RESPONSE_INVALID');
            return signature;
          } catch (cause) { throw failure(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
        }
        case 'eth_signTypedData_v4': {
          if (!connected) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
          if (sending) throw refused('FLOFI_WALLET_BUSY');
          sending = true;
          try { return await signTypedData(args, provider); } finally { sending = false; }
        }
        case 'flofi_signAuthorization': {
          if (!connected) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
          if (sending) throw refused('FLOFI_WALLET_BUSY');
          sending = true;
          try { return await signAuthorization(args, provider); } finally { sending = false; }
        }
        case 'wallet_getCapabilities': return capabilities(args);
        case 'wallet_sendCalls': {
          if (!connected) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
          if (sending) throw refused('FLOFI_WALLET_BUSY');
          sending = true;
          try { return await sendCalls(args[0], provider); } finally { sending = false; }
        }
        case 'wallet_getCallsStatus': return callsStatus(args[0]);
        case 'eth_sendTransaction': {
          if (!connected) throw refused('FLOFI_WALLET_ACCOUNT_MISMATCH');
          // One request at a time, like FloFi Wallet itself.
          if (sending) throw refused('FLOFI_WALLET_BUSY');
          sending = true;
          try { return await sendTransaction(args[0], provider); } finally { sending = false; }
        }
        default: throw unsupported();
      }
    },
    on(event, listener) { let set = listeners.get(event); if (!set) { set = new Set(); listeners.set(event, set); } set.add(listener); },
    removeListener(event, listener) { listeners.get(event)?.delete(listener); },
  };
  registerFloFiSigningTarget(provider);
  retirers.set(provider, () => {
    if (!connected) return;
    connected = false; deps.connected?.(owner, false);
    emit('accountsChanged', []); emit('disconnect', new FloFiProviderError(4900, 'FLOFI_WALLET_UNAVAILABLE'));
  });
  return provider;
}
/** Ends this page's use of a provider whose address left the account (or FloFi Wallet became unavailable): its sessions see a disconnect. */
export function retireFloFiEvmProvider(provider: FloFiEvmProvider): void { retirers.get(provider)?.(); }
