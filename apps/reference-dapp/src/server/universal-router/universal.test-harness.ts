// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001 test harness: deterministic MOCKED chains and a MOCKED Relay API, in memory.
 *
 *  - EVM chains (Base, Arbitrum One, Ethereum, Robinhood Chain): blocks, ERC-20 balances/allowances, native balances, nonces with
 *    historical reads, `eth_simulateV1`, receipts, and a Relay Depository double that behaves like the real contract (pulls the
 *    tokens or takes the value, emits `RelayErc20Deposit` / `RelayNativeDeposit`).
 *  - Solana mainnet-beta: the Relay program (upgradeable loader, ProgramData header), mints, token accounts, `simulateTransaction`
 *    of FloFi's exact v0 message, `sendTransaction`, signature statuses and finalized transactions with balance metadata.
 *  - Relay API: quotes whose `orderId` is the real EIP-712 hash of the order and whose steps are the real Depository encodings, so the
 *    production adapter verifies them unchanged; status per request id, settable by the test (the solver).
 * Nothing here reaches a network. The owner's EVM wallet is played by `wallet.send`; the Solana owner signs with an in-memory test key.
 */
import { createHash, generateKeyPairSync, randomBytes, sign as signBytes } from 'node:crypto';
import type { UniversalEvmDeployment, UniversalSolanaDeployment } from '@defi-workflow-engine/action-registry';
import { associatedTokenAddress, base58Decode, base58Encode, decompileMessageV0, encodeErc20ApproveExact, encodeRelayDepositErc20,
  encodeRelayDepositNative, encodeRelayDepositLog, parseMessageV0, parseTransaction, relayOrderId, relaySolanaDepositInstruction, serializeSignedTransaction,
  toBase64, fromBase64, RELAY_EVM_DEPOSITORY, RELAY_SOLANA_DEPOSITORY_PROGRAM, RELAY_SOLANA_VAULT, RELAY_SOLANA_DISCRIMINATORS, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID,
  SOLANA_SYSTEM_PROGRAM_ID, SOLANA_TOKEN_PROGRAM_ID, RELAY_BITCOIN_NATIVE_CURRENCY, decodeOftSend, OFT_SEND_SELECTOR, OFT_SENT_TOPIC, type RelayOrderData } from '@defi-workflow-engine/reference-compiler';
import { parseBitcoinAddress, sha256d, UNIVERSAL_NETWORKS, type UniversalNetwork, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import type { BitcoinIndexer, BitcoinReader } from './bitcoin-chain.ts';
import type { UniversalHttp } from './http.ts';
import type { Rpc } from '../public-testnet-service.ts';
import { MOCK_DEPOSITORY_CODE, MOCK_TOKEN_CODE } from './mock-deployment.ts';
import { MAYAN_FORWARDER, mayanEvmTarget, mayanEvmSentMessage, mayanEvmHook, type MayanEvmIntent } from './mayan-evm.ts';
import { MAYAN_EVM_DESTINATION_CHAINS, mayanDestination } from './mayan-cctp.ts';

export { mockedUniversalDeployment } from './mock-deployment.ts';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const word = (value: bigint) => BigInt.asUintN(256, value).toString(16).padStart(64, '0');
const addrWord = (a: string) => a.toLowerCase().slice(2).padStart(64, '0');
const tagN = (n: number) => '0x' + n.toString(16);
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
const MAYAN_FAST = '0xc1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741', CIRCLE_MESSENGER = '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d';
const CIRCLE_TRANSMITTER = '0x81d40f21f12a8f0e3252bccb954d722d4c464b64';
const MAYAN_FORWARD_ERC20 = '0xe4269fc4';
const MESSAGE_SENT = '0x8c5261668696ce22758910d05bab8f186d6eb247ceac2af2e82c7dc17669b036';
const DEPOSIT_FOR_BURN = '0x0c8c1cbdc5190613ebd485511d4e2812cfa45eecb79d845893331fedad5130a5';
// --- EVM -------------------------------------------------------------------------------------------------------------
type Receipt = Record<string, unknown>;
export type EvmMock = ReturnType<typeof createEvmMockChain>;
/** BUILD-FLOFI-MAINNET-EXEC-002: a wrapped-native token's `withdraw(uint256)` and how it logs the burn (WETH9 `Withdrawal`, or an aeWETH Transfer burn). */
const WITHDRAWAL = '0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65';
/**
 * BUILD-NORA-002: `oft` — native OFT contracts (here, BRS) whose `send(SendParam, MessagingFee, refund)` burns the sender's tokens, takes the messaging
 * fee as value (the endpoint refunds any excess to `refund`, modelled as kept here) and logs the burn and `OFTSent`, like the deployed contract.
 */
export function createEvmMockChain(d: UniversalEvmDeployment, options: { now: () => number; tokens: Record<string, number>; wrapped?: Record<string, 'WETH9' | 'MINT_BURN'>;
  oft?: Record<string, { readonly eid: number; readonly messagingFee: bigint }> }) {
  const state = { head: 5_000, safeLag: 2, hashes: new Map<number, string>(), times: new Map<number, number>(), balances: new Map<string, bigint>(), allowances: new Map<string, bigint>(),
    native: new Map<string, bigint>(), nonces: new Map<string, number>(), pending: new Map<string, number>(), code: new Map<string, string>([[d.relayDepository, MOCK_DEPOSITORY_CODE]]),
    receipts: new Map<string, Receipt>(), txs: new Map<string, Record<string, unknown>>(), blockTxs: new Map<number, string[]>(), traces: new Map<string, unknown>(), callTraces: new Map<string, unknown>(),
    snapshots: new Map<number, { nonces: Map<string, number>; balances: Map<string, bigint>; native: Map<string, bigint> }>(), gasUsed: 90_000n, baseFee: 1_000_000n,
    simulateFails: false, depositRevert: false };
  for (const token of Object.keys(options.tokens)) state.code.set(token, MOCK_TOKEN_CODE);
  const hash = (n: number) => { if (!state.hashes.has(n)) state.hashes.set(n, '0x' + sha(`${d.chain}-block-${n}`)); return state.hashes.get(n)!; };
  const time = (n: number) => { if (!state.times.has(n)) state.times.set(n, Math.floor(options.now() / 1000) - (state.head - n) * 2); return state.times.get(n)!; };
  const key = (token: string, owner: string) => `${token}:${owner.toLowerCase()}`;
  const block = (n: number, full = false) => ({ number: tagN(n), hash: hash(n), timestamp: tagN(time(n)), baseFeePerGas: tagN(Number(state.baseFee)),
    transactions: (state.blockTxs.get(n) ?? []).map(h => full ? state.txs.get(h) : h) });
  const snapshot = () => state.snapshots.set(state.head, { nonces: new Map(state.nonces), balances: new Map(state.balances), native: new Map(state.native) });
  const view = (tag: unknown) => { const n = tag === undefined || tag === 'latest' || tag === 'pending' ? state.head : Number(BigInt(String(tag)));
    return n >= state.head ? state : state.snapshots.get(n) ?? state; };
  /** Executes a call against a state copy: approve, depositErc20, depositNative. Returns logs and the mutation. */
  function execute(s: { balances: Map<string, bigint>; allowances: Map<string, bigint>; native: Map<string, bigint> }, from: string, to: string, data: string, value: bigint) {
    const logs: { address: string; topics: string[]; data: string }[] = [];
    const sel = data.slice(0, 10), arg = (i: number) => data.slice(10 + i * 64, 74 + i * 64);
    const oft = options.oft?.[to];
    if (oft && sel === OFT_SEND_SELECTOR) {
      if (state.depositRevert) return { ok: false, logs };
      const { param, fee, refundAddress } = decodeOftSend(data), balance = s.balances.get(key(to, from)) ?? 0n, native = s.native.get(from) ?? 0n;
      if (value !== fee.nativeFee || value < oft.messagingFee || balance < param.amountLD || native < value || param.minAmountLD > param.amountLD) return { ok: false, logs };
      s.balances.set(key(to, from), balance - param.amountLD);
      s.native.set(from, native - oft.messagingFee);
      void refundAddress;
      const guid = '0x' + sha(`${d.chain}-oft-${from}-${state.head}-${param.to}-${param.amountLD}`);
      logs.push({ address: to, topics: [TRANSFER, '0x' + addrWord(from), '0x' + '0'.repeat(64)], data: '0x' + word(param.amountLD) },
        { address: to, topics: [OFT_SENT_TOPIC, guid, '0x' + addrWord(from)], data: '0x' + word(BigInt(param.dstEid)) + word(param.amountLD) + word(param.minAmountLD) });
      return { ok: true, logs };
    }
    if (value > 0n && sel !== '0x49290c1c') return { ok: false, logs };
    if (sel === '0x2e1a7d4d' && options.wrapped?.[to]) {
      const amount = BigInt('0x' + arg(0)), balance = s.balances.get(key(to, from)) ?? 0n;
      if (amount === 0n || balance < amount) return { ok: false, logs };
      s.balances.set(key(to, from), balance - amount);
      s.native.set(from, (s.native.get(from) ?? 0n) + amount);
      logs.push(options.wrapped[to] === 'WETH9' ? { address: to, topics: [WITHDRAWAL, '0x' + addrWord(from)], data: '0x' + word(amount) }
        : { address: to, topics: [TRANSFER, '0x' + addrWord(from), '0x' + '0'.repeat(64)], data: '0x' + word(amount) });
      return { ok: true, logs };
    }
    if (sel === '0x095ea7b3' && options.tokens[to] !== undefined) {
      const spender = '0x' + arg(0).slice(24), amount = BigInt('0x' + arg(1));
      s.allowances.set(`${to}:${from}:${spender}`, amount);
      logs.push({ address: to, topics: [APPROVAL, '0x' + addrWord(from), '0x' + addrWord(spender)], data: '0x' + word(amount) });
      return { ok: true, logs };
    }
    if (to === d.relayDepository && sel === '0xe8017952') {
      if (state.depositRevert) return { ok: false, logs };
      const depositor = '0x' + arg(0).slice(24), token = '0x' + arg(1).slice(24), amount = BigInt('0x' + arg(2)), id = '0x' + arg(3);
      const allowance = s.allowances.get(`${token}:${from}:${d.relayDepository}`) ?? 0n, balance = s.balances.get(key(token, from)) ?? 0n;
      if (allowance < amount || balance < amount || depositor !== from) return { ok: false, logs };
      s.allowances.set(`${token}:${from}:${d.relayDepository}`, allowance - amount);
      s.balances.set(key(token, from), balance - amount);
      s.balances.set(key(token, d.relayDepository), (s.balances.get(key(token, d.relayDepository)) ?? 0n) + amount);
      logs.push({ address: token, topics: [TRANSFER, '0x' + addrWord(from), '0x' + addrWord(d.relayDepository)], data: '0x' + word(amount) });
      logs.push(encodeRelayDepositLog({ kind: 'ERC20', from, token, amount, id }, d.relayDepository) as { address: string; topics: string[]; data: string });
      return { ok: true, logs };
    }
    // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: a Mayan Forwarder double (`forwardERC20(USDC, amount, permit, FastMCTP, bridge(...))`) that moves the
    // tokens and logs exactly what the mainnet contracts log (the owner's transfer to the Forwarder, the Forwarder's to FastMCTP, Circle's
    // DepositForBurn and MessageSent), so the service's own effect proofs run against it.
    if (to === MAYAN_FORWARDER && sel === MAYAN_FORWARD_ERC20 && MAYAN_EVM_DESTINATION_CHAINS.includes(d.chain)) {
      const token = '0x' + arg(0).slice(24), amount = BigInt('0x' + arg(1)), protocol = '0x' + arg(7).slice(24);
      // forwardERC20 head: token, amount, permit (5 words), protocol, offset; then the protocol data's length and bytes (no 0x, its own selector first).
      const inner = data.slice(10 + 10 * 64), b = (i: number) => inner.slice(8 + i * 64, 72 + i * 64);
      const allowance = s.allowances.get(`${token}:${from}:${MAYAN_FORWARDER}`) ?? 0n, balance = s.balances.get(key(token, from)) ?? 0n;
      const source = mayanDestination(d.chain), domain = Number(BigInt('0x' + b(6)));
      const destination = [...MAYAN_EVM_DESTINATION_CHAINS, UNIVERSAL_NETWORKS.solana.chain].map(mayanEvmTarget).find(x => x.domain === domain);
      if (state.depositRevert || token !== source.usdc || protocol !== MAYAN_FAST || !destination || allowance < amount || balance < amount || BigInt('0x' + b(1)) !== amount) return { ok: false, logs };
      const intent: MayanEvmIntent = { source: d.chain, destination: destination.chain, owner: from, recipient: destination.solana ? base58Encode(Buffer.from(b(5), 'hex')) : '0x' + b(5).slice(24), amount,
        redeemFee: BigInt('0x' + b(2)), circleMaxFee: BigInt('0x' + b(3)), minFinality: Number(BigInt('0x' + b(10))), minimum: 1n };
      s.allowances.set(`${token}:${from}:${MAYAN_FORWARDER}`, allowance - amount);
      s.balances.set(key(token, from), balance - amount);
      const hook = mayanEvmHook(intent).slice(2), message = mayanEvmSentMessage(intent).slice(2), pad = (h: string) => h.padEnd(Math.ceil(h.length / 64) * 64, '0');
      logs.push({ address: token, topics: [TRANSFER, '0x' + addrWord(from), '0x' + addrWord(MAYAN_FORWARDER)], data: '0x' + word(amount) },
        { address: token, topics: [TRANSFER, '0x' + addrWord(MAYAN_FORWARDER), '0x' + addrWord(MAYAN_FAST)], data: '0x' + word(amount) },
        { address: token, topics: [TRANSFER, '0x' + addrWord(MAYAN_FAST), '0x' + '0'.repeat(64)], data: '0x' + word(amount) },
        { address: CIRCLE_TRANSMITTER, topics: [MESSAGE_SENT], data: '0x' + word(32n) + word(BigInt(message.length / 2)) + pad(message) },
        { address: CIRCLE_MESSENGER, topics: [DEPOSIT_FOR_BURN, '0x' + addrWord(token), '0x' + addrWord(MAYAN_FAST), '0x' + word(BigInt(intent.minFinality))],
          data: '0x' + word(amount) + destination.mint + word(BigInt(domain)) + destination.messenger + destination.caller + word(intent.circleMaxFee) + word(224n) +
            word(BigInt(hook.length / 2)) + pad(hook) });
      return { ok: true, logs };
    }
    if (to === d.relayDepository && sel === '0x49290c1c') {
      if (state.depositRevert) return { ok: false, logs };
      const id = '0x' + arg(1), balance = s.native.get(from) ?? 0n;
      if (balance < value) return { ok: false, logs };
      s.native.set(from, balance - value);
      logs.push(encodeRelayDepositLog({ kind: 'NATIVE', from, token: null, amount: value, id }, d.relayDepository) as { address: string; topics: string[]; data: string });
      return { ok: true, logs };
    }
    return { ok: false, logs };
  }
  let txCounter = 0;
  function mine() { snapshot(); state.head += 1; }
  function record(tx: Record<string, unknown>, receipt: Receipt | null) {
    const h = tx.hash as string;
    state.txs.set(h, tx);
    if (receipt) { state.receipts.set(h, receipt); state.blockTxs.set(Number(BigInt(receipt.blockNumber as string)), [...state.blockTxs.get(Number(BigInt(receipt.blockNumber as string))) ?? [], h]); }
  }
  const wallet = {
    /** The owner's wallet signs and sends; `mineNow` false leaves it pending (nonce reserved, no receipt). */
    send(tx: { from: string; to: string; data: string; value: string }, opts: { mineNow?: boolean; hash?: string } = {}) {
      const from = tx.from.toLowerCase(), nonce = state.pending.get(from) ?? state.nonces.get(from) ?? 0;
      const h = opts.hash ?? '0x' + sha(`${d.chain}-tx-${++txCounter}-${from}-${nonce}`);
      state.pending.set(from, nonce + 1);
      const full = { hash: h, from, to: tx.to.toLowerCase(), input: tx.data.toLowerCase(), value: tagN(Number(BigInt(tx.value))), nonce: tagN(nonce), chainId: tagN(d.chainId),
        gas: tagN(500_000), maxFeePerGas: tagN(Number(state.baseFee) * 2), maxPriorityFeePerGas: '0x0', type: '0x2' };
      const land = () => {
        // The block before keeps the state before this transaction (a historical read at N-1 never sees its effects).
        mine();
        const result = execute(state, from, full.to, full.input, BigInt(tx.value));
        state.nonces.set(from, nonce + 1);
        state.native.set(from, (state.native.get(from) ?? 0n) - state.gasUsed * state.baseFee);
        const receipt: Receipt = { transactionHash: h, status: result.ok ? '0x1' : '0x0', blockNumber: tagN(state.head), blockHash: hash(state.head), from, to: full.to,
          gasUsed: tagN(Number(state.gasUsed)), effectiveGasPrice: tagN(Number(state.baseFee)), logs: result.ok ? result.logs.map((l, i) => ({ ...l, logIndex: tagN(i), transactionHash: h })) : [],
          ...d.l1DataFee ? { l1Fee: '0x0' } : {} };
        record({ ...full, blockHash: hash(state.head), blockNumber: tagN(state.head) }, receipt);
        return h;
      };
      if (opts.mineNow === false) { record(full, null); return { hash: h, land }; }
      return { hash: land(), land };
    },
  };
  /** The solver's delivery on this chain (ERC-20 Transfer to the recipient, or a direct native transfer carrying the order id). */
  function deliver(input: { recipient: string; token: string | null; amount: bigint; orderId: string; via?: string; sender?: string }): string {
    const h = '0x' + sha(`${d.chain}-fill-${++txCounter}`), solver = input.sender ?? '0xf70da97812cb96acdf810712aa562db8dfa3dbef';
    mine();
    // KAN-161: with `via`, WETH as Relay's router delivers it: the fill's ETH wrapped there, then transferred to the recipient.
    const logs = input.token && input.via ? [['0x' + '0'.repeat(40), input.via], [input.via, input.recipient]].map(([from, to]) => ({ address: input.token!, topics: [TRANSFER, '0x' + addrWord(from!), '0x' + addrWord(to!)], data: '0x' + word(input.amount) }))
      : input.token ? [{ address: input.token, topics: [TRANSFER, '0x' + addrWord(solver), '0x' + addrWord(input.recipient)], data: '0x' + word(input.amount) }] : [];
    if (input.token) state.balances.set(key(input.token, input.recipient), (state.balances.get(key(input.token, input.recipient)) ?? 0n) + input.amount);
    else state.native.set(input.recipient.toLowerCase(), (state.native.get(input.recipient.toLowerCase()) ?? 0n) + input.amount);
    const to = input.via ?? input.token ?? input.recipient;
    const data = input.via ? '0xcd6e13f7' + input.orderId.slice(2) : input.token
      ? '0x23b872dd' + addrWord(solver) + addrWord(input.recipient) + word(input.amount) + input.orderId.slice(2) : input.orderId;
    const value = '0x' + (input.token && !input.via ? 0n : input.amount).toString(16);
    record({ hash: h, from: solver, to, input: data, type: '0x2',
      value, nonce: '0x1', chainId: tagN(d.chainId), blockHash: hash(state.head), blockNumber: tagN(state.head), transactionIndex: '0x0' },
      { transactionHash: h, status: '0x1', blockNumber: tagN(state.head), blockHash: hash(state.head), transactionIndex: '0x0', from: solver, to, gasUsed: input.via ? '0xfb99' : '0x5208', effectiveGasPrice: '0x1',
        logs: logs.map((l, i) => ({ ...l, logIndex: tagN(i), transactionHash: h })) });
    if (!input.token) {
      const trace = { type: 'call', transactionHash: h, blockHash: hash(state.head), blockNumber: state.head, transactionPosition: 0, result: { output: '0x' } };
      const root = { ...trace, traceAddress: [], subtraces: input.via ? 2 : 0, action: { from: solver, to, input: data, value, callType: 'call' } };
      state.traces.set(h, input.via ? [root,
        { ...trace, traceAddress: [0], subtraces: 0, action: { from: to, to, input: '0x', value, callType: 'call' } },
        { ...trace, traceAddress: [1], subtraces: 0, action: { from: to, to: input.recipient, input: '0x', value, callType: 'call' } }] : [root]);
      // The same execution as geth's callTracer reports it (debug_traceTransaction), as on Arbitrum Nitro and Orbit nodes.
      const frame = (from: string, frameTo: string, frameInput: string) => ({ type: 'CALL', from, to: frameTo, input: frameInput, value, gas: '0x0', gasUsed: '0x0', output: '0x' });
      state.callTraces.set(h, { ...frame(solver, to, data), ...input.via ? { calls: [frame(to, to, '0x'), frame(to, input.recipient, '0x')] } : {} });
    }
    return h;
  }
  const rpc: Rpc = async (method, params) => {
    const p = params as unknown[];
    switch (method) {
      case 'eth_chainId': return tagN(d.chainId);
      case 'eth_blockNumber': return tagN(state.head);
      case 'eth_getBlockByNumber': {
        const t = p[0];
        if (t === 'pending' && p[1] === true) return { ...block(state.head, true), transactions: [...state.txs.values()].filter(tx => !tx.blockHash) };
        const n = t === 'latest' || t === 'pending' ? state.head : t === 'safe' || t === 'finalized' ? state.head - state.safeLag : Number(BigInt(String(t)));
        return n > state.head || n < 0 ? null : block(n, p[1] === true);
      }
      case 'eth_getCode': return state.code.get(String(p[0]).toLowerCase()) ?? '0x';
      case 'eth_call': {
        const c = p[0] as { to: string; data: string }, to = c.to.toLowerCase(), s = view(p[1]);
        if (to === '0x420000000000000000000000000000000000000f') return '0x' + word(1_000_000n);
        if (to === '0x00000000000000000000000000000000000000c8') return '0x' + word(20_000n) + word(1n) + word(0n);
        if (options.tokens[to] === undefined) throw new Error('MOCK_CALL_UNSUPPORTED');
        if (c.data === '0x313ce567') return '0x' + word(BigInt(options.tokens[to]!));
        if (c.data.startsWith('0x70a08231')) return '0x' + word(s.balances.get(key(to, '0x' + c.data.slice(34))) ?? 0n);
        if (c.data.startsWith('0xdd62ed3e')) return '0x' + word(state.allowances.get(`${to}:0x${c.data.slice(34, 74)}:0x${c.data.slice(98, 138)}`) ?? 0n);
        throw new Error('MOCK_CALL_UNSUPPORTED');
      }
      case 'eth_getBalance': return tagN(Number(view(p[1]).native.get(String(p[0]).toLowerCase()) ?? 0n));
      case 'eth_getTransactionCount': {
        const owner = String(p[0]).toLowerCase();
        if (p[1] === 'pending') return tagN(state.pending.get(owner) ?? state.nonces.get(owner) ?? 0);
        return tagN(view(p[1]).nonces.get(owner) ?? 0);
      }
      case 'eth_maxPriorityFeePerGas': return '0x1';
      case 'eth_gasPrice': return tagN(Number(state.baseFee));
      case 'eth_estimateGas': return tagN(Number(state.gasUsed));
      case 'eth_simulateV1': {
        if (state.simulateFails) throw new Error('MOCK_SIMULATION_UNAVAILABLE');
        const calls = ((p[0] as { blockStateCalls: { calls: { from: string; to: string; data: string; value: string }[] }[] }).blockStateCalls[0]!.calls);
        const copy = { balances: new Map(state.balances), allowances: new Map(state.allowances), native: new Map(state.native) };
        return [{ calls: calls.map(c => { const r = execute(copy, c.from.toLowerCase(), c.to.toLowerCase(), c.data.toLowerCase(), BigInt(c.value));
          return { status: r.ok ? '0x1' : '0x0', gasUsed: tagN(Number(state.gasUsed)), logs: r.logs }; }) }];
      }
      case 'eth_getTransactionReceipt': return state.receipts.get(String(p[0]).toLowerCase()) ?? null;
      case 'eth_getTransactionByHash': return state.txs.get(String(p[0]).toLowerCase()) ?? null;
      case 'trace_transaction': return state.traces.get(String(p[0]).toLowerCase()) ?? null;
      case 'debug_traceTransaction': return state.callTraces.get(String(p[0]).toLowerCase()) ?? null;
      case 'eth_getLogs': {
        const f = p[0] as { address: string; fromBlock: string; toBlock: string; topics?: (string | null)[] };
        const from = Number(BigInt(f.fromBlock)), to = Number(BigInt(f.toBlock)), out: unknown[] = [];
        // BUILD-NORA-002: an OFTSent query (topic0, and the indexed sender when given) answers the OFT double's own logs.
        const oftSent = f.topics?.[0] === OFT_SENT_TOPIC;
        for (const r of state.receipts.values()) {
          const n = Number(BigInt(r.blockNumber as string));
          if (n < from || n > to) continue;
          for (const l of r.logs as { address: string; topics: string[] }[]) if (l.address === f.address.toLowerCase() && (oftSent
            ? l.topics[0] === OFT_SENT_TOPIC && (!f.topics?.[2] || l.topics[2] === f.topics[2]) : ['0x49fed1d0', '0x80320665'].some(x => l.topics[0]!.startsWith(x))))
            out.push({ ...l, blockNumber: r.blockNumber, transactionHash: r.transactionHash });
        }
        return out;
      }
      default: throw new Error('MOCK_METHOD_UNSUPPORTED ' + method);
    }
  };
  return { state, rpc, wallet, deliver, mine, setToken: (token: string, owner: string, amount: bigint) => state.balances.set(key(token, owner), amount),
    setNative: (owner: string, amount: bigint) => state.native.set(owner.toLowerCase(), amount) };
}

// --- Solana ----------------------------------------------------------------------------------------------------------
const BPF_UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
const u64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const tokenAccountData = (mint: string, owner: string, amount: bigint) => {
  const b = Buffer.alloc(165); Buffer.from(base58Decode(mint)).copy(b, 0); Buffer.from(base58Decode(owner)).copy(b, 32); u64(amount).copy(b, 64); b[108] = 1; return b; };
const mintData = (decimals: number) => { const b = Buffer.alloc(82); b[44] = decimals; b[45] = 1; return b; };
export type SolanaMock = ReturnType<typeof createSolanaMock>;
export function createSolanaMock(s: UniversalSolanaDeployment, options: { mints: Record<string, number> }) {
  const state = { slot: 300_000_000, height: 280_000_000, lamports: new Map<string, bigint>(), tokens: new Map<string, { mint: string; owner: string; amount: bigint }>(),
    sent: new Map<string, { bytes: Uint8Array; landed: boolean; slot: number; meta: Record<string, unknown> | null }>(), transactions: new Map<string, Record<string, unknown>>(),
    blockhashCounter: 0, simulateFails: false, dropSends: false };
  const ata = (owner: string, mint: string) => associatedTokenAddress(owner, mint, SOLANA_TOKEN_PROGRAM_ID, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID);
  const programData = Buffer.concat([Buffer.from([2, 0, 0, 0]), Buffer.from(base58Decode(s.relayProgramData))]);
  const programDataHeader = Buffer.concat([Buffer.from([3, 0, 0, 0]), u64(BigInt(s.relayDeploymentSlot)), Buffer.from([1]), Buffer.from(base58Decode(s.relayUpgradeAuthority))]);
  function account(key: string, view = state): Record<string, unknown> | null {
    if (key === s.relayProgram) return { lamports: 1, owner: BPF_UPGRADEABLE_LOADER, data: [programData.toString('base64'), 'base64'], executable: true };
    if (key === s.relayProgramData) return { lamports: 1, owner: BPF_UPGRADEABLE_LOADER, data: [programDataHeader.toString('base64'), 'base64'], executable: false };
    if (options.mints[key] !== undefined) return { lamports: 1_461_600, owner: SOLANA_TOKEN_PROGRAM_ID, data: [mintData(options.mints[key]!).toString('base64'), 'base64'], executable: false };
    const t = view.tokens.get(key);
    if (t) return { lamports: 2_039_280, owner: SOLANA_TOKEN_PROGRAM_ID, data: [tokenAccountData(t.mint, t.owner, t.amount).toString('base64'), 'base64'], executable: false };
    const l = view.lamports.get(key);
    return l === undefined ? null : { lamports: Number(l), owner: SOLANA_SYSTEM_PROGRAM_ID, data: ['', 'base64'], executable: false };
  }
  /** Applies FloFi's deposit message to a state copy; returns fee and the result. */
  function apply(view: { lamports: Map<string, bigint>; tokens: Map<string, { mint: string; owner: string; amount: bigint }> }, message: Uint8Array) {
    const m = parseMessageV0(message), ixs = decompileMessageV0(m, {}), payer = m.staticKeys[0]!;
    let limit = 200_000, price = 0n;
    for (const ix of ixs) if (ix.programId === 'ComputeBudget111111111111111111111111111111') {
      if (ix.data[0] === 2) limit = Buffer.from(ix.data).readUInt32LE(1); else if (ix.data[0] === 3) price = Buffer.from(ix.data).readBigUInt64LE(1);
    }
    const fee = 5000n + (BigInt(limit) * price + 999_999n) / 1_000_000n;
    view.lamports.set(payer, (view.lamports.get(payer) ?? 0n) - fee);
    const relay = ixs.find(ix => ix.programId === RELAY_SOLANA_DEPOSITORY_PROGRAM);
    if (!relay) return { ok: false, fee, units: 10_000 };
    const data = Buffer.from(relay.data), amount = data.readBigUInt64LE(8), disc = data.subarray(0, 8).toString('hex');
    if (disc === RELAY_SOLANA_DISCRIMINATORS.depositNative) {
      if ((view.lamports.get(payer) ?? 0n) < amount) return { ok: false, fee, units: 12_000 };
      view.lamports.set(payer, (view.lamports.get(payer) ?? 0n) - amount);
      view.lamports.set(RELAY_SOLANA_VAULT, (view.lamports.get(RELAY_SOLANA_VAULT) ?? 0n) + amount);
      return { ok: true, fee, units: 12_000 };
    }
    const mint = relay.accounts[4]!.pubkey, from = relay.accounts[5]!.pubkey, to = relay.accounts[6]!.pubkey, src = view.tokens.get(from);
    if (!src || src.amount < amount) return { ok: false, fee, units: 30_000 };
    view.tokens.set(from, { ...src, amount: src.amount - amount });
    const dst = view.tokens.get(to) ?? { mint, owner: RELAY_SOLANA_VAULT, amount: 0n };
    view.tokens.set(to, { ...dst, amount: dst.amount + amount });
    return { ok: true, fee, units: 30_000 };
  }
  const copy = () => ({ lamports: new Map(state.lamports), tokens: new Map([...state.tokens].map(([k, v]) => [k, { ...v }])) });
  function balancesMeta(keys: string[], before: ReturnType<typeof copy>, after: ReturnType<typeof copy>) {
    const lam = (v: ReturnType<typeof copy>) => keys.map(k => Number(v.lamports.get(k) ?? (v.tokens.has(k) ? 2_039_280n : 0n)));
    const toks = (v: ReturnType<typeof copy>) => keys.flatMap((k, i) => { const t = v.tokens.get(k); return t ? [{ accountIndex: i, mint: t.mint, owner: t.owner,
      uiTokenAmount: { amount: t.amount.toString(), decimals: options.mints[t.mint] ?? 6 }, programId: SOLANA_TOKEN_PROGRAM_ID }] : []; });
    return { preBalances: lam(before), postBalances: lam(after), preTokenBalances: toks(before), postTokenBalances: toks(after) };
  }
  /** The solver's delivery to a Solana recipient (SPL to its ATA, or lamports), finalized; returns the signature. */
  function deliver(input: { recipient: string; mint: string | null; amount: bigint; orderId: string }): string {
    const solver = base58Encode(Uint8Array.from(randomBytes(32))), before = copy();
    if (input.mint) { const a = ata(input.recipient, input.mint), t = state.tokens.get(a) ?? { mint: input.mint, owner: input.recipient, amount: 0n }; state.tokens.set(a, { ...t, amount: t.amount + input.amount }); }
    else state.lamports.set(input.recipient, (state.lamports.get(input.recipient) ?? 0n) + input.amount);
    const keys = [solver, input.mint ? ata(input.recipient, input.mint) : input.recipient, RELAY_SOLANA_DEPOSITORY_PROGRAM];
    const signature = base58Encode(Uint8Array.from(randomBytes(64)));
    state.slot += 3;
    state.transactions.set(signature, { slot: state.slot, blockTime: Math.floor(Date.now() / 1000), version: 1,
      transaction: { signatures: [signature], message: { accountKeys: keys.map(pubkey => ({ pubkey })),
        instructions: [{ programId: RELAY_SOLANA_DEPOSITORY_PROGRAM, data: base58Encode(Buffer.from(input.orderId.slice(2), 'hex')) }] } },
      meta: { err: null, fee: 5000, ...balancesMeta(keys, before, copy()) } });
    return signature;
  }
  /** Lands a sent transaction (finalized). */
  function land(signature: string) {
    const sent = state.sent.get(signature);
    if (!sent || sent.landed) return;
    const { message } = parseTransaction(sent.bytes), m = parseMessageV0(message), before = copy();
    const result = apply(state, message);
    state.slot += 2; state.height += 2;
    sent.landed = true; sent.slot = state.slot;
    state.transactions.set(signature, { slot: state.slot, blockTime: Math.floor(Date.now() / 1000), version: 0, transaction: [toBase64(sent.bytes), 'base64'],
      meta: { err: result.ok ? null : { InstructionError: [2, 'Custom'] }, fee: Number(result.fee), ...balancesMeta(m.staticKeys, before, copy()), loadedAddresses: { writable: [], readonly: [] } } });
  }
  const rpc = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    const p = params as unknown[];
    switch (method) {
      case 'getGenesisHash': return s.genesisHash;
      case 'getSlot': return state.slot;
      case 'getBlockHeight': return state.height;
      case 'getBlock': {
        // Instant finality: every slot up to the current one has a block, its height counted back from the tip.
        const slot = Number(p[0]);
        if (!Number.isSafeInteger(slot) || slot > state.slot) throw new Error('MOCK_BLOCK_NOT_AVAILABLE');
        return { blockHeight: state.height - (state.slot - slot) };
      }
      case 'getMultipleAccounts': return { context: { slot: state.slot }, value: (p[0] as string[]).map(k => account(k)) };
      case 'getLatestBlockhash': return { context: { slot: state.slot }, value: { blockhash: base58Encode(Uint8Array.from(createHash('sha256').update('bh' + ++state.blockhashCounter).digest())),
        lastValidBlockHeight: state.height + 150 } };
      case 'simulateTransaction': {
        if (state.simulateFails) throw new Error('MOCK_SIMULATION_UNAVAILABLE');
        const bytes = fromBase64(p[0], 4096), { message } = parseTransaction(bytes), view = copy(), payer = parseMessageV0(message).staticKeys[0]!;
        const funded = state.lamports.get(payer), r = apply(view, message);
        const addrs = ((p[1] as { accounts: { addresses: string[] } }).accounts.addresses);
        // Like a real node: a fee payer that does not exist, or cannot pay the fee, fails the whole simulation before any instruction runs.
        if (funded === undefined || funded < r.fee) return { context: { slot: state.slot }, value: { err: funded === undefined ? 'AccountNotFound' : 'InsufficientFundsForFee',
          logs: [], unitsConsumed: 0, accounts: null } };
        return { context: { slot: state.slot }, value: { err: r.ok ? null : { InstructionError: [2, 'Custom'] }, logs: ['Program log: mock'], unitsConsumed: r.units,
          accounts: addrs.map(a => account(a, view as typeof state)) } };
      }
      case 'sendTransaction': {
        const bytes = fromBase64(p[0], 4096), { signatures } = parseTransaction(bytes), signature = base58Encode(signatures[0]!);
        if (state.dropSends) throw new Error('MOCK_SEND_FAILED');
        state.sent.set(signature, { bytes, landed: false, slot: 0, meta: null });
        return signature;
      }
      case 'getSignatureStatuses': {
        const sig = (p[0] as string[])[0]!, t = state.transactions.get(sig);
        return { context: { slot: state.slot }, value: [t ? { slot: t.slot, confirmations: null, err: (t.meta as { err: unknown }).err, confirmationStatus: 'finalized' } : null] };
      }
      case 'getTransaction': return state.transactions.get(String(p[0])) ?? null;
      default: throw new Error('MOCK_METHOD_UNSUPPORTED ' + method);
    }
  };
  return { state, rpc, ata, land, deliver, advance: (blocks: number) => { state.slot += blocks; state.height += blocks; }, setLamports: (k: string, v: bigint) => state.lamports.set(k, v),
    setToken: (owner: string, mint: string, amount: bigint) => state.tokens.set(ata(owner, mint), { mint, owner, amount }) };
}
/** An in-memory owner key that signs exactly the message it is given (the test plays the Solana wallet). */
export function solanaTestWallet() {
  const pair = generateKeyPairSync('ed25519'), publicKey = base58Encode(Uint8Array.from(pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12)));
  return { publicKey, sign(unsignedBase64: string, mutate?: (message: Uint8Array) => Uint8Array): string {
    const { message } = parseTransaction(fromBase64(unsignedBase64, 4096)), signed = mutate ? mutate(message) : message;
    return toBase64(serializeSignedTransaction([Uint8Array.from(signBytes(null, signed, pair.privateKey))], signed));
  } };
}

// --- Relay API -------------------------------------------------------------------------------------------------------
const SLUG = (n: UniversalNetwork) => n.providers.relay.slug;
const NATIVE = (n: UniversalNetwork) => n.ecosystem === 'EVM' ? '0x0000000000000000000000000000000000000000' : n.ecosystem === 'BITCOIN' ? RELAY_BITCOIN_NATIVE_CURRENCY
  : '11111111111111111111111111111111';
export type RelayMock = ReturnType<typeof createRelayMock>;
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-003 (P04): a quote recorded from `/quote/v2`, in the shape `/quote/v3` answers, by Relay's own table (docs.relay.link, "Migrating to quote v3"): each `items` entry is a
 * step (its `depositAddress`, always empty here, is an object now), `fees.gas` is `originGas`, and `details.expandedPriceImpact` is `fees`. v2 gave that breakdown in dollars only, or not at all: the amounts are its `relayerGas` and `relayerService`, and the swap's is
 * its dollars at the relayer fee's own price. The order, its proof, the transactions and the amounts are the recorded ones, untouched.
 */
export function relayQuoteV3(v2: Record<string, any>): Record<string, any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const { fees, details: { expandedPriceImpact: impact, ...details }, steps, ...rest } = structuredClone(v2), zero = { usd: '0', amount: '0', amountFormatted: '0' };
  const cost = (fee: Record<string, any>) => fee.amount === '0' ? zero : { usd: '-' + fee.amountUsd, amount: fee.amount, amountFormatted: fee.amountFormatted ?? fee.amount }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const swap = Number(impact?.swap?.usd ?? 0), swapped = swap && Number(fees.relayer.amountUsd) ? String(Math.round(Math.abs(swap) * Number(fees.relayer.amount) / Number(fees.relayer.amountUsd))) : '0';
  return { ...rest, details, steps: steps.flatMap(({ items, ...step }: Record<string, any>) => items.map((item: Record<string, unknown>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const flat: Record<string, unknown> = { action: '', description: '', ...step, ...item }; delete flat.requestId; delete flat.depositAddress; return flat; })),
    fees: { execution: cost(fees.relayerGas), platform: cost(fees.relayerService), swap: swapped === '0' ? zero : { usd: impact.swap.usd, amount: swapped, amountFormatted: swapped }, app: zero, sponsored: zero, currency: fees.relayer.currency },
    originGas: fees.gas };
}
/**
 * Quotes priced by `rate` (output units per input unit, scaled 1e18) minus a relayer fee in input units; orders hashed for real.
 * `tamper` lets a test corrupt a response before the adapter sees it.
 */
export function createRelayMock(options: { now: () => number; feeUnits?: bigint; serviceFeeUnits?: bigint; rate?: (input: string, output: string) => bigint; orderLifetimeSeconds?: () => number;
  decimals: (chainId: number, currency: string) => number; symbol?: (chainId: number, currency: string) => string;
  /** BUILD-FLOFI-MAINNET-EXEC-002: currencies Relay answers with a NATIVE-paid order (live 2026-11-13 for each network's WETH): the order's input and the
   * payment are the native coin, and Relay's own steps go through its approval proxy and router (never used by FloFi). */
  paidInNative?: (chainId: number, currency: string) => boolean;
  /** KAN-161: outputs whose order also commits a refund on the destination in that network's native coin (live 2026-12-30 for Arbitrum WETH). */
  nativeDestinationRefund?: (chainId: number, currency: string) => boolean }) {
  const status = new Map<string, Record<string, unknown>>(), quotes: Record<string, unknown>[] = [];
  let tamper: ((raw: Record<string, any>) => void) | null = null, refuse: string | null = null, expectedFactor = 10_000n; // eslint-disable-line @typescript-eslint/no-explicit-any
  let paidInNative = options.paidInNative;
  const network = (chainId: number) => Object.values(UNIVERSAL_NETWORKS).find(n => n.providers.relay.chainId === chainId)!;
  function quote(body: Record<string, any>): Record<string, unknown> { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (refuse) return { __httpStatus: 400, __body: { message: refuse } };
    const S = network(body.originChainId), Dn = network(body.destinationChainId), amount = BigInt(body.amount), slip = BigInt(body.slippageTolerance);
    const inDec = options.decimals(body.originChainId, body.originCurrency), outDec = options.decimals(body.destinationChainId, body.destinationCurrency);
    const fee = options.feeUnits ?? amount / 1000n, net = amount - fee;
    const serviceFee = options.serviceFeeUnits ?? fee / 2n;
    const rate = options.rate?.(body.originCurrency, body.destinationCurrency) ?? 10n ** 18n;
    const expected = net * rate * 10n ** BigInt(outDec) / 10n ** BigInt(inDec) / 10n ** 18n * expectedFactor / 10_000n;
    const minimum = expected * (10_000n - slip) / 10_000n, deadline = Math.floor(options.now() / 1000) + (options.orderLifetimeSeconds?.() ?? 7 * 86_400);
    const paidNative = paidInNative?.(body.originChainId, body.originCurrency) ?? false, payCurrency = paidNative ? NATIVE(S) : body.originCurrency;
    const orderData: RelayOrderData = { version: 'v1', solverChainId: 'base', solver: '0xf70da97812cb96acdf810712aa562db8dfa3dbef', salt: '0x' + randomBytes(32).toString('hex'),
      inputs: [{ payment: { chainId: SLUG(S), currency: payCurrency, amount: body.amount, weight: '1' },
        refunds: [{ chainId: SLUG(S), recipient: body.user, currency: payCurrency, minimumAmount: '0', deadline, extraData: '0x' },
          ...options.nativeDestinationRefund?.(body.destinationChainId, body.destinationCurrency) ? [{ chainId: SLUG(Dn), recipient: body.recipient, currency: NATIVE(Dn), minimumAmount: '0', deadline, extraData: '0x' }] : []] }],
      output: { chainId: SLUG(Dn), payments: [{ recipient: body.recipient, currency: body.destinationCurrency, minimumAmount: minimum.toString(), expectedAmount: expected.toString() }],
        calls: [], deadline, extraData: '0x' }, fees: [] };
    const orderId = relayOrderId(orderData, slug => slug === 'solana' ? 'solana-vm' : slug === 'bitcoin' ? 'bitcoin-vm' : 'ethereum-vm');
    const requestId = '0x' + randomBytes(32).toString('hex');
    const native = body.originCurrency === NATIVE(S);
    let steps: unknown[];
    const step = (id: string, data: Record<string, unknown>) => ({ id, action: 'Confirm', description: id, kind: 'transaction', status: 'incomplete', data, check: { endpoint: `/intents/status/v3?requestId=${requestId}`, method: 'GET' } });
    if (S.ecosystem === 'EVM') {
      const user = String(body.user).toLowerCase();
      const deposit = step('deposit', { from: user, to: RELAY_EVM_DEPOSITORY, chainId: S.evmChainId,
        data: native ? encodeRelayDepositNative(user, orderId) : encodeRelayDepositErc20(user, body.originCurrency, amount, orderId), value: native ? body.amount : '0' });
      steps = native ? [deposit] : [step('approve', { from: user, to: body.originCurrency, chainId: S.evmChainId,
        data: encodeErc20ApproveExact(paidNative ? '0x5567954cd026cebfe486062cb75848e0f1c12e58' : RELAY_EVM_DEPOSITORY, amount), value: '0' }),
        paidNative ? step('deposit', { from: user, to: '0x5567954cd026cebfe486062cb75848e0f1c12e58', chainId: S.evmChainId, data: '0x1234abcd', value: '0' }) : deposit];
    } else {
      const ix = relaySolanaDepositInstruction({ owner: body.user, mint: native ? null : body.originCurrency, tokenProgram: native ? null : SOLANA_TOKEN_PROGRAM_ID, amount, orderId });
      steps = [step('deposit', { instructions: [{ keys: ix.accounts, programId: ix.programId, data: Buffer.from(ix.data).toString('hex') }], addressLookupTableAddresses: [] })];
    }
    const cur = (chainId: number, address: string, decimals: number) => ({ chainId, address, symbol: options.symbol?.(chainId, address) ?? 'TKN', name: 'Token', decimals, metadata: { verified: true } });
    const cost = (amount: bigint) => ({ usd: amount ? '-0.01' : '0', amount: amount.toString(), amountFormatted: amount.toString() });
    const raw: Record<string, any> = { requestId, steps, // eslint-disable-line @typescript-eslint/no-explicit-any
      fees: { execution: cost(fee - serviceFee), platform: cost(serviceFee), swap: cost(0n), app: cost(0n), sponsored: cost(0n), currency: cur(body.originChainId, body.originCurrency, inDec) },
      originGas: { currency: cur(body.originChainId, NATIVE(S), S.native.decimals), amount: '30000', amountFormatted: '30000', amountUsd: '0.01', minimumAmount: '30000' },
      details: { operation: 'swap', sender: body.user, recipient: body.recipient, currencyIn: { currency: cur(body.originChainId, body.originCurrency, inDec), amount: body.amount },
        currencyOut: { currency: cur(body.destinationChainId, body.destinationCurrency, outDec), amount: expected.toString(), minimumAmount: minimum.toString() }, timeEstimate: 5 },
      protocol: { v2: { orderId, orderData, paymentDetails: { chainId: SLUG(S), depository: S.ecosystem === 'EVM' ? RELAY_EVM_DEPOSITORY : RELAY_SOLANA_DEPOSITORY_PROGRAM,
        currency: payCurrency, amount: body.amount } } } };
    tamper?.(raw);
    quotes.push(raw);
    status.set(requestId, { status: 'waiting' });
    return raw;
  }
  const http: UniversalHttp = {
    post: async (url, body) => { if (!url.endsWith('/quote/v3')) throw new Error('MOCK_URL'); return quote(body as Record<string, unknown>); },
    get: async url => { const id = new URL(url).searchParams.get('requestId')!; return status.get(id) ?? { __httpStatus: 404, __body: {} }; },
  };
  return { http, quotes, setStatus: (requestId: string, value: Record<string, unknown>) => status.set(requestId, value),
    setTamper: (f: typeof tamper) => { tamper = f; }, setRefusal: (message: string | null) => { refuse = message; },
    /** Whether Relay answers a currency with a native-paid order from now on (a provider changing its answer between two quotes). */
    setPaidInNative: (f: typeof options.paidInNative) => { paidInNative = f; },
    /** Scales the next quotes' expected output (basis points of the normal rate), e.g. to make a re-quote worse than the reviewed minimum. */
    setExpectedFactor: (bps: bigint) => { expectedFactor = bps; } };
}
export const networkKey = (key: UniversalNetworkKey) => UNIVERSAL_NETWORKS[key];

// --- Bitcoin (BTC-NATIVE-001) ------------------------------------------------------------------------------------------
const le = (value: bigint, bytes: number) => { const out = Buffer.alloc(bytes); let v = value; for (let i = 0; i < bytes; i++) { out[i] = Number(v & 255n); v >>= 8n; } return out; };
const varint = (n: number) => n < 0xfd ? Buffer.from([n]) : Buffer.concat([Buffer.from([0xfd]), le(BigInt(n), 2)]);
const rev = (b: Buffer | Uint8Array) => Buffer.from(b).reverse();
export type BitcoinMock = ReturnType<typeof createBitcoinMock>;
/**
 * A MOCKED Bitcoin Mainnet behind two Esplora-compatible indexers: legacy-serialized transactions (real txids), blocks with real Merkle roots
 * and header hashes (no proof of work: the MOCKED deployment says so), the mempool, the tip, and an optional second-indexer divergence.
 */
export function createBitcoinMock(options: { finalConfirmations?: number } = {}) {
  const txs = new Map<string, { raw: string; height: number | null }>(), blocks = new Map<number, { hash: string; header: string; txids: string[] }>();
  let tip = 900_000, mempool: string[] = [], seq = 0;
  /** Heights where the second indexer names a different block (a reorganization or a lying indexer). */
  const divergent = new Set<number>(), down = new Set<string>();
  const genesisHash = sha('bitcoin-mock-genesis');
  blocks.set(tip, { hash: genesisHash, header: '', txids: [] });
  function serialize(outputs: readonly { script: string; value: bigint }[]): { txid: string; raw: string } {
    const prevout = Buffer.from(sha(`prevout-${seq++}`), 'hex');
    const body = Buffer.concat([le(2n, 4), varint(1), prevout, le(0n, 4), varint(0), Buffer.from('ffffffff', 'hex'), varint(outputs.length),
      ...outputs.flatMap(o => { const script = Buffer.from(o.script, 'hex'); return [le(o.value, 8), varint(script.length), script]; }), le(0n, 4)]);
    return { txid: rev(sha256d(body)).toString('hex'), raw: body.toString('hex') };
  }
  const opReturn = (text: string) => { const data = Buffer.from(text, 'ascii'); return '6a' + (data.length <= 75 ? data.length.toString(16).padStart(2, '0') : '4c' + data.length.toString(16).padStart(2, '0')) + data.toString('hex'); };
  function merkle(txids: readonly string[]): { root: string; branch: (index: number) => string[] } {
    const levels: Buffer[][] = [txids.map(t => rev(Buffer.from(t, 'hex')))];
    while (levels.at(-1)!.length > 1) {
      const level = levels.at(-1)!, next: Buffer[] = [];
      for (let i = 0; i < level.length; i += 2) next.push(Buffer.from(sha256d(Buffer.concat([level[i]!, level[i + 1] ?? level[i]!]))));
      levels.push(next);
    }
    return { root: rev(levels.at(-1)![0]!).toString('hex'), branch: (index: number) => levels.slice(0, -1).map((level, depth) => {
      const i = index >> depth, sibling = level[i ^ 1] ?? level[i]!; return rev(sibling).toString('hex'); }) };
  }
  function mine(count = 1) {
    for (let n = 0; n < count; n++) {
      const previous = blocks.get(tip)!.hash, coinbase = serialize([{ script: '6a00', value: 0n }]);
      txs.set(coinbase.txid, { raw: coinbase.raw, height: tip + 1 });
      const txids = [coinbase.txid, ...mempool];
      const header = Buffer.concat([le(0x20000000n, 4), rev(Buffer.from(previous, 'hex')), rev(Buffer.from(merkle(txids).root, 'hex')), le(BigInt(1_796_000_000 + tip), 4),
        le(0x17034219n, 4), le(BigInt(tip), 4)]);
      tip += 1;
      blocks.set(tip, { hash: rev(sha256d(header)).toString('hex'), header: header.toString('hex'), txids });
      for (const id of mempool) txs.get(id)!.height = tip;
      mempool = [];
    }
  }
  /** Relay's solver pays `amount` satoshis to `recipient` with change and the `0x<orderId>` OP_RETURN (as observed in public fills). */
  function fill(input: { recipient: string; amount: bigint; orderId: string | null; extraMarker?: string; changeTo?: string }) {
    const script = parseBitcoinAddress(input.recipient)!.scriptPubKey;
    const outputs = [{ script, value: input.amount }, { script: parseBitcoinAddress(input.changeTo ?? 'bc1qq2mvrp4g3ugd424dw4xv53rgsf8szkrv853jrc')!.scriptPubKey, value: 400_000n },
      ...input.orderId ? [{ script: opReturn(input.orderId), value: 0n }] : [], ...input.extraMarker ? [{ script: opReturn(input.extraMarker), value: 0n }] : []];
    const tx = serialize(outputs);
    txs.set(tx.txid, { raw: tx.raw, height: null });
    mempool.push(tx.txid);
    return tx.txid;
  }
  const indexer = (name: string, second: boolean): BitcoinIndexer => ({ name, get: async (path: string) => {
    if (down.has(name)) throw new Error('UNIVERSAL_RPC_BITCOIN_UNAVAILABLE');
    let m: RegExpExecArray | null;
    if (path === '/blocks/tip/height') return String(tip);
    if ((m = /^\/block-height\/(\d+)$/.exec(path))) { const h = Number(m[1]); const b = blocks.get(h); if (!b) return null; return second && divergent.has(h) ? sha(`fork-${h}`) : b.hash; }
    if ((m = /^\/block\/([0-9a-f]{64})\/header$/.exec(path))) return [...blocks.values()].find(b => b.hash === m![1])?.header ?? null;
    if ((m = /^\/tx\/([0-9a-f]{64})\/hex$/.exec(path))) return txs.get(m[1]!)?.raw ?? null;
    if ((m = /^\/tx\/([0-9a-f]{64})\/status$/.exec(path))) {
      const t = txs.get(m[1]!); if (!t) return null;
      return JSON.stringify(t.height === null ? { confirmed: false } : { confirmed: true, block_height: t.height, block_hash: blocks.get(t.height)!.hash, block_time: 1_796_000_000 });
    }
    if ((m = /^\/tx\/([0-9a-f]{64})\/merkle-proof$/.exec(path))) {
      const t = txs.get(m[1]!); if (!t || t.height === null) return null;
      const b = blocks.get(t.height)!, index = b.txids.indexOf(m[1]!);
      return JSON.stringify({ block_height: t.height, merkle: merkle(b.txids).branch(index), pos: index });
    }
    return null;
  } });
  const reader: BitcoinReader = { indexers: [indexer('primary.mock', false), indexer('witness.mock', true)], finalConfirmations: options.finalConfirmations ?? 6, proofOfWork: 'MOCKED' };
  return { reader, fill, mine, tip: () => tip, txs,
    /** The second indexer names another block at `height` (or agrees again). */ diverge: (height: number, on = true) => on ? divergent.add(height) : divergent.delete(height),
    setDown: (name: 'primary.mock' | 'witness.mock', on = true) => on ? down.add(name) : down.delete(name),
    /** Esplora-shaped loopback routes for the browser harness. */ http: async (path: string) => reader.indexers[0]!.get(path) };
}
