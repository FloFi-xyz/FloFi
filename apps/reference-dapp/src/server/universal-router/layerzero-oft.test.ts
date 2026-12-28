// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-NORA-002: the LayerZero OFT adapter against a closed replay of real read-only mainnet answers (Base, Ethereum, Solana; recorded by
 * scripts/nora-brs-oft-preflight.mjs on 2026-12-18), and the source and destination proofs against in-memory receipts and transactions.
 * Nothing here reaches a network, signs or sends. The quote calls (`quoteOFT`, `quoteSend`) are answered from the recorded answer for the same
 * selector, destination and amount (the fee does not depend on the recipient), so any owner and recipient can be quoted.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { base58Decode, base58Encode, decodeOftSend, layerZeroGuid, OFT_RECEIVED_TOPIC, OFT_SENT_TOPIC, oftRecipientBytes32,
  SOLANA_OFT_LZ_RECEIVE_DISCRIMINATOR, associatedTokenAddress, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID } from '@defi-workflow-engine/reference-compiler';
import { NORA_BRS } from '@defi-workflow-engine/action-registry';
import { canonicalizeUniversalRoute, compareUniversalRoutes, UNIVERSAL_NETWORKS, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import { assertLayerZeroRoute, assertLayerZeroSourceEffects, createLayerZeroOftAdapter, findLayerZeroDelivery, layerZeroFeeValue, layerZeroRequestRefusal,
  LAYERZERO_MESSAGING_FEE_HEADROOM_BPS } from './layerzero-oft.ts';
import type { UniversalQuoteRequest } from './relay-provider.ts';

type Call = { rpc: string; method: string; params: unknown[]; result: unknown };
const REPLAY = JSON.parse(readFileSync(new URL('../testdata/universal/layerzero-brs-replay-2026-12-18.json', import.meta.url), 'utf8')) as { nowMs: number; calls: Call[] };
const BRS = NORA_BRS.evm['eip155:8453']!, MINT = NORA_BRS.solana.mint, ZERO = '0x' + '0'.repeat(40);
const OWNER = '0x1111111111111111111111111111111111111111', RECIPIENT = '0x2222222222222222222222222222222222222222';
const WALLET = 'D8cJRpXaCWVK8c3doDq7Ymoz2XE4WyhFhbgNytWwqptA';
const N = UNIVERSAL_NETWORKS;
/** JSON with sorted object keys (the recorded keys are stored that way). */
const canon = (v: unknown): string => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object'
  ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon((v as Record<string, unknown>)[k])).join(',') + '}' : JSON.stringify(v);
const norm = (method: string, params: unknown[]) => ['eth_call', 'eth_getCode', 'eth_getStorageAt'].includes(method) && typeof params.at(-1) === 'string'
  ? [...params.slice(0, -1), 'BLOCK'] : params;
/** quoteOFT/quoteSend calldata without its `to` word (offset, dstEid, to, amount …): the key the fee depends on. */
const quoteKey = (data: string) => { const sel = data.slice(0, 10), body = data.slice(10), head = sel === '0x3b6f743b' ? 128 : 64;
  return sel + body.slice(head, head + 64) + body.slice(head + 128, head + 192); };
type Patch = (rpc: string, method: string, params: unknown[], result: unknown) => unknown;
function replay(patch: Patch = (_r, _m, _p, result) => result) {
  const answer = (rpc: string) => async (method: string, params: readonly unknown[]) => {
    const p = norm(method, [...params]), key = canon([rpc, method, p]);
    let hit = REPLAY.calls.find(c => canon([c.rpc, c.method, c.params]) === key);
    if (!hit && method === 'eth_call' && /^0x(0d35b415|3b6f743b)/.test(String((p[0] as { data: string }).data))) {
      const data = (p[0] as { data: string; to: string }).data;
      hit = REPLAY.calls.find(c => c.rpc === rpc && c.method === 'eth_call' && (c.params[0] as { to: string }).to === (p[0] as { to: string }).to &&
        String((c.params[0] as { data: string }).data).startsWith(data.slice(0, 10)) && quoteKey(String((c.params[0] as { data: string }).data)) === quoteKey(data));
    }
    // Recipient-specific reads (freeze state of another owner or recipient) answer "not frozen" unless the test patches them.
    if (!hit && method === 'eth_call' && String((p[0] as { data: string }).data).startsWith('0xe5839836')) return patch(rpc, method, p, '0x' + '0'.repeat(64));
    if (!hit && method === 'getMultipleAccounts' && (p[1] as { commitment?: string }).commitment === 'confirmed') return patch(rpc, method, p, { context: { slot: 1 }, value: [null] });
    if (!hit) throw new Error(`REPLAY_MISS ${key.slice(0, 200)}`);
    return patch(rpc, method, p, structuredClone(hit.result));
  };
  return { evmRpcs: { 'eip155:8453': answer('eip155:8453'), 'eip155:1': answer('eip155:1') }, solanaRpc: answer('solana') };
}
const token = (key: 'base' | 'ethereum' | 'solana') => ({ chainId: N[key].chain, kind: 'TOKEN' as const, address: key === 'solana' ? MINT : BRS, decimals: 6, symbol: 'BRS' });
const request = (source: 'base' | 'ethereum' | 'solana', destination: 'base' | 'ethereum' | 'solana', amount = '100000000', patch: Partial<UniversalQuoteRequest> = {}): UniversalQuoteRequest =>
  ({ source: N[source], destination: N[destination], inputToken: token(source), outputToken: token(destination), amount, owner: source === 'solana' ? WALLET : OWNER,
    recipient: destination === 'solana' ? WALLET : RECIPIENT, slippageBps: 50, nowMs: REPLAY.nowMs, reviewTtlSeconds: 300, ...patch });
const adapter = (patch?: Patch) => createLayerZeroOftAdapter({ ...replay(patch), entropy: () => new Uint8Array(32).fill(7) });

describe('BUILD-NORA-002 LayerZero OFT adapter (closed replay of mainnet reads)', () => {
  it.each([['base', 'ethereum', 30101, '2321003086776624'], ['ethereum', 'base', 30184, '1048356449790912'], ['base', 'solana', 30168, '1239766948867402'],
    ['ethereum', 'solana', 30168, '1414031881432554']] as const)('%s → %s: admits the pinned deployments and quotes on chain', async (source, destination, dstEid, fee) => {
    const route = await adapter().quote(request(source, destination));
    expect(route).toMatchObject({ provider: 'layerzero', protocol: 'layerzero-oft', inputAmount: '100000000', expectedOutput: '100000000', minimumOutput: '100000000',
      depositor: OWNER, refundAddress: OWNER, order: { kind: 'LAYERZERO_OFT_V2', solver: BRS, depository: BRS, refunds: [] },
      source: { ecosystem: 'EVM', approval: null, deposit: { to: BRS, value: layerZeroFeeValue(BigInt(fee)).toString() } } });
    expect(route.fees).toEqual([expect.objectContaining({ kind: 'MESSAGING_FEE', amount: fee, included: false, token: 'native', chainId: N[source].chain, symbol: 'ETH' })]);
    const sent = decodeOftSend(route.source.ecosystem === 'EVM' ? route.source.deposit.data : '');
    expect(sent.param).toEqual({ dstEid, to: oftRecipientBytes32(destination === 'solana' ? 'SOLANA' : 'EVM', destination === 'solana' ? WALLET : RECIPIENT),
      amountLD: 100_000_000n, minAmountLD: 100_000_000n, extraOptions: '0x', composeMsg: '0x', oftCmd: '0x' });
    expect(sent.refundAddress).toBe(OWNER);
    expect(sent.fee.nativeFee).toBe(BigInt(fee) + BigInt(fee) * BigInt(LAYERZERO_MESSAGING_FEE_HEADROOM_BPS) / 10_000n + 1n);
    expect(assertLayerZeroRoute(route).nativeFee).toBe(BigInt(fee));
    // A source-chain confirmation estimate only (16 confirmations); DVN and executor latency are not claimed.
    expect(route.quote.estimatedDurationSeconds).toBe(source === 'base' ? 32 : 192);
  });
  it('quotes any amount without dust (shared decimals = local decimals = 6) and never more than the owner asked', async () => {
    const route = await adapter().quote(request('base', 'ethereum', '1234567'));
    expect([route.inputAmount, route.expectedOutput, route.minimumOutput]).toEqual(['1234567', '1234567', '1234567']);
  });
  it('refuses unregistered assets and routes before reading anything, and states the Solana-source gap', async () => {
    expect(layerZeroRequestRefusal(request('solana', 'base'))).toBe('LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED');
    expect(layerZeroRequestRefusal(request('base', 'ethereum', '1', { inputToken: { ...token('base'), address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' } }))).toBe('LAYERZERO_ASSET_NOT_REGISTERED');
    expect(layerZeroRequestRefusal({ ...request('base', 'ethereum'), destination: N['arbitrum-one'], outputToken: { ...token('base'), chainId: N['arbitrum-one'].chain } }))
      .toBe('LAYERZERO_ROUTE_NOT_REGISTERED');
    const never = createLayerZeroOftAdapter({ evmRpcs: {}, solanaRpc: async () => { throw new Error('READ'); } });
    await expect(never.quote(request('solana', 'ethereum'))).rejects.toThrow('LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED');
  });
  it.each([
    ['a different peer', (_r: string, m: string, p: unknown[], v: unknown) => m === 'eth_call' && String((p[0] as { data: string }).data).startsWith('0xbb0b6a53') ? '0x' + '1'.repeat(64) : v],
    ['changed enforced options', (_r: string, m: string, p: unknown[], v: unknown) => m === 'eth_call' && String((p[0] as { data: string }).data).startsWith('0x5535d461')
      ? String(v).replace('13880', '13881').replace('1f1df0', '1f1df1') : v],
    ['an upgraded implementation', (_r: string, m: string, p: unknown[], v: unknown) => m === 'eth_getCode' && p[0] === '0x55540408f327636c7e16994fd10ee5b46c0825d1'
      ? String(v).slice(0, -2) + '00' : v],
    ['a paused OFT', (_r: string, m: string, p: unknown[], v: unknown) => m === 'eth_call' && (p[0] as { data: string }).data === '0x5c975abb' ? '0x' + '0'.repeat(63) + '1' : v],
    ['a changed DVN set', (_r: string, m: string, p: unknown[], v: unknown) => m === 'eth_call' && String((p[0] as { data: string }).data).startsWith('0x2b3197b9')
      ? String(v).replace('554833698ae0fb22ecc90b01222903fd62ca4b47', '1'.repeat(40)).replace('3a4636e9ab975d28d3af808b4e1c9fd936374e30', '1'.repeat(40)) : v],
    ['a redeployed Solana OFT program', (r: string, m: string, p: unknown[], v: unknown) => {
      if (r !== 'solana' || m !== 'getMultipleAccounts' || (p[0] as string[])[0] !== 'Ar3gZHhvK9DbqPdWkCpU4wAkwNvs7gJrEDc4uVXMSRTH') return v;
      const value = (v as { value: { data: [string, string] }[] }).value, data = Buffer.from(value[0]!.data[0], 'base64'); data[4] = data[4]! ^ 1;
      value[0]!.data[0] = data.toString('base64'); return v; }],
    ['a paused Solana store', (r: string, m: string, _p: unknown[], v: unknown) => {
      if (r !== 'solana' || m !== 'getMultipleAccounts') return v;
      const value = (v as { value: { data: [string, string] }[] }).value, data = Buffer.from(value[0]!.data[0], 'base64'); data[156] = 1;
      value[0]!.data[0] = data.toString('base64'); return v; }],
  ])('fails closed on %s', async (_name, patch) => {
    await expect(adapter(patch).quote(request('base', 'solana'))).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
  });
  it('fails closed when the EVM destination could not verify what the source sends (receive confirmations or DVN count)', async () => {
    // The destination's receive ULN config for the source (getConfig(oft, receiveLibrary, srcEid, 2)) is read on Ethereum for a Base source.
    const fewer = (r: string, m: string, p: unknown[], v: unknown) => r === 'eip155:1' && m === 'eth_call' && String((p[0] as { data: string }).data).startsWith('0x2b3197b9')
      ? String(v).replace(/0{63}10(0{63}3)/, '0'.repeat(63) + '8$1') : v;
    await expect(adapter(fewer).quote(request('base', 'ethereum'))).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
  });
  it('refuses a frozen owner, a frozen EVM recipient and a frozen Solana token account before anything is signed', async () => {
    const frozen = (who: string) => (_r: string, m: string, p: unknown[], v: unknown) => m === 'eth_call' && (p[0] as { data: string }).data === '0xe5839836' + who.slice(2).padStart(64, '0')
      ? '0x' + '0'.repeat(63) + '1' : v;
    await expect(adapter(frozen(OWNER)).quote(request('base', 'ethereum'))).rejects.toThrow('LAYERZERO_OWNER_FROZEN');
    await expect(adapter(frozen(RECIPIENT)).quote(request('base', 'ethereum'))).rejects.toThrow('LAYERZERO_RECIPIENT_FROZEN');
    const account = Buffer.alloc(165); account[108] = 2;
    const frozenAta = (r: string, m: string, p: unknown[], v: unknown) => r === 'solana' && m === 'getMultipleAccounts' && (p[1] as { commitment?: string }).commitment === 'confirmed'
      ? { context: { slot: 1 }, value: [{ owner: NORA_BRS.solana.tokenProgram, data: [account.toString('base64'), 'base64'] }] } : v;
    await expect(adapter(frozenAta).quote(request('base', 'solana'))).rejects.toThrow('LAYERZERO_RECIPIENT_FROZEN');
  });
  it('refuses an OFT that starts charging its own fee or reports another received amount', async () => {
    const withFee = (_r: string, m: string, p: unknown[], v: unknown) => m === 'eth_call' && String((p[0] as { data: string }).data).startsWith('0x0d35b415')
      ? String(v).slice(0, 2 + 64 * 4) + (99_000_000n).toString(16).padStart(64, '0') + String(v).slice(2 + 64 * 5) : v;
    await expect(adapter(withFee).quote(request('base', 'ethereum'))).rejects.toThrow('LAYERZERO_QUOTE_INCONSISTENT');
  });
  it('binds the reviewed send to its intent: recipient, amount, refund address and fee headroom', async () => {
    const route = await adapter().quote(request('base', 'ethereum')), source = route.source;
    if (source.ecosystem !== 'EVM') throw new Error('EVM');
    const tamper = (data: string, value = source.deposit.value): UniversalRoute => ({ ...route, source: { ...source, deposit: { ...source.deposit, data, value } } });
    expect(() => assertLayerZeroRoute(tamper(source.deposit.data.replace(RECIPIENT.slice(2), '3'.repeat(40))))).toThrow('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    expect(() => assertLayerZeroRoute(tamper(source.deposit.data.replace(OWNER.slice(2), '4'.repeat(40))))).toThrow('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    expect(() => assertLayerZeroRoute(tamper(source.deposit.data, (BigInt(source.deposit.value) * 2n).toString()))).toThrow('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    // The route contract itself refuses an allowance, a refund target or a minimum below the expected amount on a LayerZero route.
    expect(() => canonicalizeUniversalRoute({ ...route, source: { ...source, approval: { token: BRS, spender: BRS, amount: '100000000' } } }))
      .toThrow('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    expect(() => canonicalizeUniversalRoute({ ...route, order: { ...route.order, refunds: [{ chainId: route.sourceChain, recipient: OWNER, currency: BRS }] } }))
      .toThrow('UNIVERSAL_ROUTE_ORDER_INVALID');
    expect(() => canonicalizeUniversalRoute({ ...route, minimumOutput: '99999999' })).toThrow('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    expect(() => canonicalizeUniversalRoute({ ...route, provider: 'relay' })).toThrow();
  });
  it('re-quotes judge the messaging fee against the reviewed value, not the value itself', async () => {
    const reviewed = await adapter().quote(request('base', 'ethereum'));
    const source = reviewed.source;
    if (source.ecosystem !== 'EVM') throw new Error('EVM');
    const fresh = (fee: bigint): UniversalRoute => ({ ...reviewed, fees: reviewed.fees.map(f => ({ ...f, amount: fee.toString() })),
      source: { ...source, deposit: { ...source.deposit, value: layerZeroFeeValue(fee).toString() } } });
    const value = BigInt(source.deposit.value);
    expect(compareUniversalRoutes(reviewed, fresh(value), 'REQUOTE')).toEqual([]);
    expect(compareUniversalRoutes(reviewed, fresh(value + 1n), 'REQUOTE')).toEqual(['FEES_OUT_OF_BOUNDS']);
    expect(compareUniversalRoutes(reviewed, fresh(value), 'EXACT')).toEqual(expect.arrayContaining(['VALUE_CHANGED', 'QUOTE_CHANGED']));
  });
});

// --- proofs ------------------------------------------------------------------------------------------------------------------
const pad = (a: string) => '0x' + a.slice(2).padStart(64, '0'), w = (v: bigint | number) => BigInt(v).toString(16).padStart(64, '0');
const sentLog = (route: UniversalRoute, patch: { from?: string; amount?: bigint; dstEid?: number; guid?: string } = {}) => ({ address: BRS,
  topics: [OFT_SENT_TOPIC, patch.guid ?? '0x' + 'ab'.repeat(32), pad(patch.from ?? OWNER)],
  data: '0x' + w(patch.dstEid ?? (route.order.orderData as { dstEid: number }).dstEid) + w(patch.amount ?? BigInt(route.inputAmount)) + w(patch.amount ?? BigInt(route.inputAmount)) });
const burnLog = (amount: bigint, from = OWNER) => ({ address: BRS, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', pad(from), pad(ZERO)], data: '0x' + w(amount) });

describe('BUILD-NORA-002 LayerZero source and delivery proofs', () => {
  it('proves the owner\'s send from its own OFTSent and burn, and reads the GUID', async () => {
    const route = await adapter().quote(request('base', 'ethereum'));
    expect(assertLayerZeroSourceEffects(route, [burnLog(100_000_000n), sentLog(route)], OWNER)).toEqual({ ownerDebit: 100_000_000n, guid: '0x' + 'ab'.repeat(32) });
    expect(() => assertLayerZeroSourceEffects(route, [burnLog(100_000_000n)], OWNER)).toThrow('UNIVERSAL_DEPOSIT_EVENT_MISMATCH');
    expect(() => assertLayerZeroSourceEffects(route, [burnLog(100_000_000n), sentLog(route), sentLog(route)], OWNER)).toThrow('UNIVERSAL_DEPOSIT_EVENT_MISMATCH');
    expect(() => assertLayerZeroSourceEffects(route, [burnLog(100_000_000n), sentLog(route, { dstEid: 30168 })], OWNER)).toThrow('UNIVERSAL_DEPOSIT_EVENT_MISMATCH');
    expect(() => assertLayerZeroSourceEffects(route, [burnLog(100_000_000n), sentLog(route, { from: RECIPIENT })], OWNER)).toThrow('UNIVERSAL_DEPOSIT_EVENT_MISMATCH');
    expect(() => assertLayerZeroSourceEffects(route, [burnLog(99_000_000n), sentLog(route)], OWNER)).toThrow('UNIVERSAL_OWNER_DEBIT_MISMATCH');
  });

  /** An EVM destination double: one OFTReceived (and mint) in block 120, the safe head at `safe`. */
  function evmDestination(receive: { srcEid?: number; to?: string; amount?: bigint; guid?: string; status?: string } = {}, safe = 130) {
    const guid = receive.guid ?? '0x' + 'ab'.repeat(32), hash = '0x' + 'cd'.repeat(32), blockHash = '0x' + 'ef'.repeat(32), to = receive.to ?? RECIPIENT, amount = receive.amount ?? 100_000_000n;
    const logs = [{ address: BRS, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', pad(ZERO), pad(to)], data: '0x' + w(amount) },
      { address: BRS, topics: [OFT_RECEIVED_TOPIC, guid, pad(to)], data: '0x' + w(receive.srcEid ?? 30184) + w(amount) }];
    const scans: [number, number][] = [];
    const rpc = async (method: string, params: readonly unknown[]) => {
      if (method === 'eth_blockNumber') return '0x' + (140).toString(16);
      if (method === 'eth_getBlockByNumber') return params[0] === 'safe' ? { number: '0x' + safe.toString(16) } : { number: '0x78', hash: blockHash, timestamp: '0x10', transactions: [hash] };
      if (method === 'eth_getLogs') { const f = params[0] as { fromBlock: string; toBlock: string; topics: string[] };
        scans.push([Number(f.fromBlock), Number(f.toBlock)]);
        return Number(f.fromBlock) <= 120 && Number(f.toBlock) >= 120 && f.topics[1] === guid ? [{ transactionHash: hash, blockNumber: '0x78' }] : []; }
      if (method === 'eth_getTransactionReceipt') return { transactionHash: hash, blockHash, blockNumber: '0x78', transactionIndex: '0x0', status: receive.status ?? '0x1', logs };
      throw new Error(method);
    };
    return { rpc, hash, scans };
  }
  it('an EVM destination settles only on the destination OFT\'s receipt of the GUID, to the recipient, for the exact amount', async () => {
    const route = await adapter().quote(request('base', 'ethereum')), claimed: string[] = [];
    const claim = async (h: string) => { claimed.push(h); return true; };
    const ok = evmDestination();
    const found = await findLayerZeroDelivery({ evmRpcs: { 'eip155:1': ok.rpc }, solanaRpc: async () => null }, route, '0x' + 'ab'.repeat(32), { block: 100 }, claim);
    expect(found).toEqual({ delivery: expect.objectContaining({ chainId: 'eip155:1', transactionHash: ok.hash, recipient: RECIPIENT, token: BRS, amount: '100000000',
      orderBound: true, orderProof: 'LAYERZERO_OFT_V2_V1', discoveredBy: 'CHAIN_SCAN', final: true, position: { kind: 'BLOCK', height: 120 } }) });
    // One message settles one run: the claim is keyed by the GUID, not the destination transaction (which may execute several messages).
    expect(claimed).toEqual(['0x' + 'ab'.repeat(32)]);
    const at = (x: ReturnType<typeof evmDestination>) => findLayerZeroDelivery({ evmRpcs: { 'eip155:1': x.rpc }, solanaRpc: async () => null }, route, '0x' + 'ab'.repeat(32),
      { block: 100 }, claim);
    expect(await at(evmDestination({ to: OWNER }))).toEqual({ divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' });
    expect(await at(evmDestination({ amount: 1n }))).toEqual({ divergent: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' });
    expect(await at(evmDestination({ srcEid: 30168 }))).toEqual({ divergent: 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' });
    // A reverted receipt is not a delivery; a later block not yet safe is recorded but not final.
    expect(await at(evmDestination({ status: '0x0' }))).toMatchObject({ waiting: 'UNIVERSAL_DESTINATION_PENDING' });
    expect(await at(evmDestination({}, 110))).toMatchObject({ delivery: { final: false } });
    // Another GUID's delivery is never this run's; the scan cursor moves forward (bounded windows).
    const other = evmDestination({ guid: '0x' + '99'.repeat(32) });
    // …but never past the safe head (130 here, head 140): an unsafe or not-yet-indexed block is read again next time.
    expect(await at(other)).toEqual({ waiting: 'UNIVERSAL_DESTINATION_PENDING', scanFrom: 131 });
    // The same delivery claimed by another run diverges.
    expect(await findLayerZeroDelivery({ evmRpcs: { 'eip155:1': ok.rpc }, solanaRpc: async () => null }, route, '0x' + 'ab'.repeat(32), { block: 100 }, async () => false))
      .toEqual({ divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
  });

  /** A Solana destination double: the recipient's BRS account's signatures and one finalized lz_receive transaction. */
  function solanaDestination(route: UniversalRoute, guidOf: (nonce: bigint) => string, patch: { amountSD?: bigint; to?: string; credit?: bigint; srcEid?: number; slot?: number;
    inner?: boolean; also?: Uint8Array; noise?: number } = {}) {
    const ata = associatedTokenAddress(WALLET, MINT, NORA_BRS.solana.tokenProgram, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID), signature = '5'.repeat(88), nonce = 42n;
    const data = new Uint8Array(132), view = new DataView(data.buffer);
    data.set(Buffer.from(SOLANA_OFT_LZ_RECEIVE_DISCRIMINATOR.slice(2), 'hex'), 0); view.setUint32(8, patch.srcEid ?? 30184, true);
    data.set(Buffer.from(BRS.slice(2).padStart(64, '0'), 'hex'), 12); view.setBigUint64(44, nonce, true); data.set(Buffer.from(guidOf(nonce).slice(2), 'hex'), 52);
    view.setUint32(84, 40, true); data.set(base58Decode(patch.to ?? WALLET), 88); new DataView(data.buffer, 120, 8).setBigUint64(0, patch.amountSD ?? BigInt(route.minimumOutput), false);
    // As the executor runs it: `lz_receive` an inner instruction of the executor's own, the OFT program loaded from a lookup table (v0 transaction).
    const keys = patch.inner ? ['ExecutorLzReceive1111111111111111111111111', ata] : ['ExecutorLzReceive1111111111111111111111111', ata, 'oftBRWDv3cK6DSei44HnwBABHYynNTTQSEkFqTjUh2e'];
    const ixs = [data, ...patch.also ? [patch.also] : []].map(d => ({ programIdIndex: 2, accounts: [1], data: base58Encode(d) }));
    const tx = { version: patch.inner ? 0 : 1, slot: patch.slot ?? 500, blockTime: 1_766_000_000, transaction: { signatures: [signature], message: { accountKeys: keys,
      instructions: patch.inner ? [{ programIdIndex: 0, accounts: [1], data: '1' }] : ixs } },
      meta: { err: null, innerInstructions: patch.inner ? [{ index: 0, instructions: ixs }] : [],
        loadedAddresses: { writable: [], readonly: patch.inner ? ['oftBRWDv3cK6DSei44HnwBABHYynNTTQSEkFqTjUh2e'] : [] }, preTokenBalances: [],
        postTokenBalances: [{ accountIndex: 1, mint: MINT, owner: WALLET, uiTokenAmount: { amount: String(patch.credit ?? BigInt(route.minimumOutput)) } }] } };
    const rpc = async (method: string, params: readonly unknown[]) => {
      if (method === 'getSignaturesForAddress') {
        expect(params[0]).toBe(ata);
        // `noise` later transfers to the account come first (newest first), paged by `before` in pages of 25.
        const all = [...Array.from({ length: patch.noise ?? 0 }, (_, i) => ({ signature: 'N' + String(i).padStart(87, '1'), slot: tx.slot + 1 + (patch.noise! - i), err: null })),
          { signature, slot: tx.slot, err: null }];
        const before = (params[1] as { before?: string }).before, start = before ? all.findIndex(x => x.signature === before) + 1 : 0;
        return all.slice(start, start + 25);
      }
      if (method === 'getTransaction') expect(params[1]).toMatchObject({ maxSupportedTransactionVersion: 1, commitment: 'finalized' });
      if (method === 'getTransaction') return params[0] === signature ? tx : { ...tx, slot: tx.slot + 1, transaction: { signatures: [params[0]], message: { accountKeys: keys, instructions: [] } },
        meta: { ...tx.meta, innerInstructions: [] } };
      throw new Error(method);
    };
    return { rpc, signature };
  }
  it('a Solana destination settles only on a finalized lz_receive whose GUID recomputes from its nonce, both endpoints, the peer and the store', async () => {
    const route = await adapter().quote(request('base', 'solana'));
    const store = '0x' + Buffer.from(base58Decode('LzSyZHztuuHBcgLwQNX5ViYTdeeb6p7iMRYJjjesjVr')).toString('hex'), peer = '0x' + BRS.slice(2).padStart(64, '0');
    const real = (nonce: bigint) => layerZeroGuid(nonce, 30184, peer, 30168, store), guid = real(42n);
    const find = (x: ReturnType<typeof solanaDestination>, g = guid, slot = 100) => findLayerZeroDelivery({ evmRpcs: {}, solanaRpc: x.rpc }, route, g, { slot }, async () => true);
    const ok = solanaDestination(route, real);
    expect(await find(ok)).toEqual({ delivery: expect.objectContaining({ transactionHash: ok.signature, recipient: WALLET, token: MINT, amount: '100000000',
      orderProof: 'LAYERZERO_OFT_V2_V1', position: { kind: 'SLOT', height: 500 }, final: true }) });
    // A message whose GUID does not recompute (another sender or path) is not bound to this run.
    expect(await find(solanaDestination(route, () => guid, { srcEid: 30101 }))).toEqual({ divergent: 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' });
    expect(await find(solanaDestination(route, real, { to: 'htEfnEL8TnmfY5huT9CdJhnRN4ze8T5brBunyuP6xXL' }))).toEqual({ divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' });
    expect(await find(solanaDestination(route, real, { amountSD: 1n }))).toEqual({ divergent: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' });
    expect(await find(solanaDestination(route, real, { credit: 1n }))).toEqual({ divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' });
    // Executed as an inner instruction (v0, the program loaded from a lookup table), and found behind 60 later transfers to the account.
    expect(await find(solanaDestination(route, real, { inner: true, noise: 60 }))).toMatchObject({ delivery: { transactionHash: ok.signature, amount: '100000000' } });
    // Another message to the same recipient in the same transaction: the balance change is the sum of both credits.
    const second = (() => { const d = new Uint8Array(132), v = new DataView(d.buffer); d.set(Buffer.from(SOLANA_OFT_LZ_RECEIVE_DISCRIMINATOR.slice(2), 'hex'), 0);
      v.setUint32(8, 30101, true); d.set(Buffer.from(BRS.slice(2).padStart(64, '0'), 'hex'), 12); v.setBigUint64(44, 7n, true); d.set(Buffer.from('11'.repeat(32), 'hex'), 52);
      v.setUint32(84, 40, true); d.set(base58Decode(WALLET), 88); new DataView(d.buffer, 120, 8).setBigUint64(0, 5n, false); return d; })();
    expect(await find(solanaDestination(route, real, { also: second, credit: BigInt(route.minimumOutput) + 5n }))).toMatchObject({ delivery: { amount: '100000000' } });
    expect(await find(solanaDestination(route, real, { also: second }))).toEqual({ divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' });
    // Before the Review, or another GUID: still waiting.
    expect(await find(ok, guid, 600)).toEqual({ waiting: 'UNIVERSAL_DESTINATION_PENDING' });
    expect(await find(ok, '0x' + '77'.repeat(32))).toEqual({ waiting: 'UNIVERSAL_DESTINATION_PENDING' });
  });
});
