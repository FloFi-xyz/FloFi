// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P06): a Bitcoin-origin bridge as the first step of a sequential workflow run. The four supported compositions
 * (BTC → USDC on Base → Aave supply; BTC → USDC on Arbitrum → transfer; BTC → SOL on Solana → Jupiter swap; BTC → USDC on Ethereum → swap) are built
 * from the canonical nodes (the Bitcoin-origin universal bridge node and each downstream step's own composed node) and bound by the engine's own binding
 * rule; the producer's delivery is the btcx coordinator's durable record (MOCKED fixture: nothing was quoted, broadcast or observed on a network).
 * The next step is funded only by the delivery verified on the destination chain (`destination.amount`), never by the quote's expected or minimum
 * output, and only once the Bitcoin-origin run reconciled.
 */
import { describe, expect, it } from 'vitest';
import { createUniversalBridgeNode, isBitcoinOriginBridgeNode, readBitcoinOriginBridge, UNIVERSAL_NETWORKS } from '@defi-workflow-engine/workflow-contracts';
import { composeWorkflowBound } from '../engine/strategy-engine';
import type { StrategySpec } from '../engine/strategy-spec';
import { validateBindings } from '../engine/workflow-bindings';
import { BTC_CHAIN, bitcoinBridgeRecord, FIXTURE_CHAINS, FIXTURE_HANDOFF, FIXTURE_OUTPUTS } from '../test-utils/bitcoin-bridge-fixture';
import { bitcoinOriginExpectation, bitcoinOriginReader, isBitcoinOriginStrategy, observeBitcoinOriginStep, type BitcoinOriginReader } from './bitcoin-origin-step.ts';
import type { RunRecord, RunStepRecord } from './pg-store.ts';
import { amountsAvailable, amountsFromOwnerRecord, missingDeliveryProof } from './received-amounts.ts';
import { resolveBoundAmount } from './runner.ts';

const EVM_OWNER = '0x4b212a0f6c0b2d6a1e8c0d2b0b9f7d3e1a20b3ce', SOL_OWNER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const STRANGER = '0x' + '9'.repeat(40);
const CLAIMED = new Date('2026-12-17T09:59:00.000Z'), NOW = new Date('2026-12-17T11:30:00.000Z');
const btcStrategy = (destinationNetwork: string, outputAsset: string, recipient?: string) => ({ version: 1, action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork,
  asset: 'BTC', amount: '0.01', outputAsset, routing: 'relay', slippageBps: 50, ...recipient ? { recipient } : {} }) as unknown as StrategySpec;
const runOf = (wallets: RunRecord['wallets'] = { eip155: EVM_OWNER, solana: SOL_OWNER }): RunRecord => ({ runId: 'wfr_' + 'a'.repeat(26), handoffId: FIXTURE_HANDOFF,
  requester: { kind: 'MCP_ACCOUNT', ref: 'acct' }, owner: { namespace: 'eip155', address: EVM_OWNER }, wallets, strategy: {} as RunRecord['strategy'], workflowHash: 'h',
  engineVersion: 'v', stepCount: 2, mode: 'CONFIRM_EACH_STEP', state: 'RUNNING', currentStep: 0, authorizationId: null, code: null, completedAt: null,
  expiresAt: new Date('2026-12-18T00:00:00.000Z'), version: 3, createdAt: CLAIMED, updatedAt: CLAIMED });
const stepOf = (strategy: StrategySpec, patch: Partial<RunStepRecord> = {}): RunStepRecord => ({ runId: 'wfr_' + 'a'.repeat(26), stepIndex: 0, state: 'AWAITING_OWNER',
  flow: 'bitcoin-transfer', strategy, workflowHash: 'step-0', bound: null, claimedAt: CLAIMED, outcome: null, code: null, version: 2, updatedAt: CLAIMED, ...patch });
/** A reader over one approval's bound runs (MOCKED: the records are the coordinator's durable shape). */
const readerOf = (...records: unknown[]): BitcoinOriginReader => bitcoinOriginReader({
  forRunOwner: async (handoffId, wallet) => handoffId === FIXTURE_HANDOFF && wallet.address === EVM_OWNER
    ? { runIds: records.map(r => (r as { id: string }).id) } as never : null },
async id => { const found = records.find(r => (r as { id: string }).id === id); return found ? { ok: true, value: found } : { ok: false, code: 'BITCOIN_BRIDGE_NOT_FOUND' }; });
/** The canonical Bitcoin-origin bridge node of a composition: native BTC (sats) through Relay to the owner's connected destination wallet. */
const bridgeNode = (destinationChain: string, output: { kind: 'NATIVE' | 'TOKEN'; address: string | null; decimals: number }) => createUniversalBridgeNode('btc-bridge', {
  sourceChain: BTC_CHAIN, destinationChain, inputAsset: { kind: 'NATIVE', decimals: 8 },
  outputAsset: output.kind === 'NATIVE' ? { kind: 'NATIVE', decimals: output.decimals } : { kind: 'TOKEN', address: output.address!, decimals: output.decimals },
  amount: '1000000', recipient: 'CONNECTED_DESTINATION_WALLET', slippageBps: 50, providers: ['relay'], selection: 'BEST_MINIMUM_OUTPUT' });

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION Bitcoin-origin delivery facts (received-amounts)', () => {
  const base = { chain: FIXTURE_CHAINS.base, output: FIXTURE_OUTPUTS.baseUsdc, recipient: EVM_OWNER, expectedOutput: '951000000', minimumOutput: '946245000', delivered: '949500000' };
  it('a reconciled run delivers exactly its verified destination amount, with its own proof (never the expected or minimum output)', () => {
    expect(amountsFromOwnerRecord(bitcoinBridgeRecord(base))).toEqual({ spent: [{ asset: `${BTC_CHAIN}/native:BTC`, amount: '1000000' }],
      received: [{ asset: `${FIXTURE_CHAINS.base}/erc20:${FIXTURE_OUTPUTS.baseUsdc.address}`, amount: '949500000', orderProof: 'RELAY_BITCOIN_ORIGIN_V1' }],
      recipient: EVM_OWNER, recipientChain: FIXTURE_CHAINS.base });
  });
  it('pending, refunded, not executed and divergent runs delivered nothing a later step may spend', () => {
    for (const verdict of ['PENDING', 'REFUNDED', 'NOT_EXECUTED', 'DIVERGENT'] as const)
      expect(amountsFromOwnerRecord(bitcoinBridgeRecord({ ...base, verdict })).received).toEqual([]);
  });
  it('requires a final deposit, a final order-bound credit of the reviewed asset to the reviewed recipient at least the minimum, and evidence', () => {
    const record = bitcoinBridgeRecord(base), destination = record.destination!;
    for (const patch of [{ source: { ...record.source, final: false } }, { destination: { ...destination, final: false } }, { destination: { ...destination, orderBound: false } },
      { destination: { ...destination, recipient: STRANGER } }, { destination: { ...destination, token: FIXTURE_OUTPUTS.arbitrumUsdc.address } },
      { destination: { ...destination, chainId: FIXTURE_CHAINS.arbitrum } }, { destination: { ...destination, amount: '946244999' } }, { destination: { ...destination, amount: '9.5e8' } },
      { evidence: null }, { evidence: { ...record.evidence, bundleHash: '' } }])
      expect(amountsFromOwnerRecord({ ...record, ...patch }).received).toEqual([]);
  });
  it('a btcx record never reaches the generic shapes: without its format, or with another, its destination amount is never counted', () => {
    const record = bitcoinBridgeRecord(base) as unknown as Record<string, unknown>;
    // A Router-shaped reading would have counted `destination.amount` with no verdict, finality or order binding.
    const unformatted = Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'format'));
    expect(amountsFromOwnerRecord({ ...unformatted, verdict: 'PENDING', review: { ...record.review as object, intent: { destinationChain: FIXTURE_CHAINS.base } } }).received).toEqual([]);
    expect(amountsFromOwnerRecord({ ...unformatted, verdict: 'RECONCILED' }).received).toEqual([]);
  });
  it('a bitcoin-transfer step funds a binding only with the Bitcoin-origin proof', () => {
    const asset = `${FIXTURE_CHAINS.base}/erc20:${FIXTURE_OUTPUTS.baseUsdc.address}`;
    const outcome = (orderProof?: string) => ({ flow: 'bitcoin-transfer', received: [{ asset, amount: '949500000', ...orderProof ? { orderProof } : {} }] }) as never;
    expect(amountsAvailable(outcome('RELAY_BITCOIN_ORIGIN_V1'), asset)).toHaveLength(1);
    for (const proof of [undefined, 'RELAY_EVM_TOKEN_V1', 'MAYAN_CCTP_V2_V1']) expect(amountsAvailable(outcome(proof), asset)).toEqual([]);
    const binding = { amountFrom: 0, asset: { chainId: FIXTURE_CHAINS.base, address: FIXTURE_OUTPUTS.baseUsdc.address, decimals: 6 } };
    expect(missingDeliveryProof(binding, [{ outcome: outcome('RELAY_EVM_TOKEN_V1'), flow: 'bitcoin-transfer' } as never])).toBe(true);
    expect(missingDeliveryProof(binding, [{ outcome: outcome('RELAY_BITCOIN_ORIGIN_V1'), flow: 'bitcoin-transfer' } as never])).toBe(false);
  });
});

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION observing a Bitcoin-origin step by its bound run', () => {
  const strategy = btcStrategy('base', 'USDC'), run = runOf(), node = { nodes: [bridgeNode(FIXTURE_CHAINS.base, FIXTURE_OUTPUTS.baseUsdc)] };
  const expected = bitcoinOriginExpectation(run, strategy as never, node);
  const fixture = { chain: FIXTURE_CHAINS.base, output: FIXTURE_OUTPUTS.baseUsdc, recipient: EVM_OWNER, expectedOutput: '951000000', minimumOutput: '946245000', delivered: '949500000' };
  const observe = (reader: BitcoinOriginReader | null, step = stepOf(strategy)) => observeBitcoinOriginStep(reader, { run, step, expected, now: NOW });
  it('names the step by its strategy and reads its exact reviewed node', () => {
    expect(isBitcoinOriginStrategy(strategy)).toBe(true);
    expect(isBitcoinOriginStrategy({ action: 'bridge', sourceNetwork: 'base' } as never)).toBe(false);
    expect(expected).toEqual({ destinationChain: FIXTURE_CHAINS.base, amountSats: '1000000', slippageBps: 50, output: { kind: 'TOKEN', address: FIXTURE_OUTPUTS.baseUsdc.address },
      recipient: EVM_OWNER, connected: true });
    // From the stored strategy alone (an in-flight step whose node cannot be re-composed now): the same chain, amount and recipient.
    expect(bitcoinOriginExpectation(run, strategy as never, null)).toMatchObject({ destinationChain: FIXTURE_CHAINS.base, amountSats: '1000000', recipient: EVM_OWNER,
      output: { kind: 'SYMBOL', symbol: 'USDC' } });
  });
  it('RECONCILED: the deposit and the verified delivery are the step\'s transactions; it receives exactly the verified amount', async () => {
    const verdict = await observe(readerOf(bitcoinBridgeRecord(fixture)));
    expect(verdict.verdict).toBe('RECONCILED');
    const outcome = verdict.verdict === 'RECONCILED' ? verdict.outcomes[0]! : null;
    expect(outcome).toMatchObject({ kind: 'OWNER_RUN', executionId: 'btcx-' + 'b'.repeat(32), flow: 'bitcoin-transfer', status: 'COMPLETED', provenance: 'MOCKED',
      transactions: [{ chain: BTC_CHAIN, hash: '1'.repeat(64) }, { chain: FIXTURE_CHAINS.base, hash: '0x' + '3'.repeat(64) }],
      evidence: { environment: 'MOCKED', outcome: 'RECONCILED', bundleHash: '0x' + 'f'.repeat(64) },
      received: [{ asset: `${FIXTURE_CHAINS.base}/erc20:${FIXTURE_OUTPUTS.baseUsdc.address}`, amount: '949500000', orderProof: 'RELAY_BITCOIN_ORIGIN_V1' }] });
  });
  it('a pending deposit never releases the step: UNCERTAIN while it settles, OPEN before it reaches the network', async () => {
    expect(await observe(readerOf(bitcoinBridgeRecord({ ...fixture, verdict: 'PENDING' })))).toMatchObject({ verdict: 'UNCERTAIN', code: 'UNIVERSAL_PROVIDER_PROCESSING' });
    const unsigned = bitcoinBridgeRecord({ ...fixture, verdict: 'PENDING' }, { submittedAt: null, source: null, status: 'AWAITING_SIGNATURE', error: null });
    expect(await observe(readerOf(unsigned))).toEqual({ verdict: 'OPEN', lastError: null, runs: 1 });
    const reviewed = bitcoinBridgeRecord({ ...fixture, verdict: 'PENDING' }, { submittedAt: null, source: null, status: 'REVIEW_READY', error: null });
    expect(await observe(readerOf(reviewed))).toEqual({ verdict: 'OPEN', lastError: null, runs: 0 });
    // A run that never reached the network (wallet declined, quote expired) leaves the step open for a new quote; the run's window still applies.
    const unsent = bitcoinBridgeRecord({ ...fixture, verdict: 'NOT_EXECUTED' }, { submittedAt: null, source: null, error: 'BITCOIN_BRIDGE_QUOTE_EXPIRED' });
    expect(await observe(readerOf(unsent))).toEqual({ verdict: 'OPEN', lastError: 'BITCOIN_BRIDGE_QUOTE_EXPIRED', runs: 0 });
  });
  it('a refund, a divergence or a submitted deposit that was not executed ends the step (FAILED, honest reason)', async () => {
    const refunded = await observe(readerOf(bitcoinBridgeRecord({ ...fixture, verdict: 'REFUNDED' })));
    expect(refunded).toMatchObject({ verdict: 'FAILED', code: 'BRIDGE_REFUNDED',
      outcome: { received: [], transactions: [{ chain: BTC_CHAIN, hash: '1'.repeat(64) }, { chain: BTC_CHAIN, hash: '2'.repeat(64) }] } });
    expect(await observe(readerOf(bitcoinBridgeRecord({ ...fixture, verdict: 'DIVERGENT' })))).toMatchObject({ verdict: 'FAILED', code: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM',
      outcome: { received: [] } });
    expect(await observe(readerOf(bitcoinBridgeRecord({ ...fixture, verdict: 'NOT_EXECUTED' })))).toMatchObject({ verdict: 'FAILED', code: 'BITCOIN_BRIDGE_NOT_EXECUTED' });
  });
  it('a reconciled verdict without its proof is never a completed step', async () => {
    const record = bitcoinBridgeRecord(fixture);
    expect(await observe(readerOf({ ...record, destination: { ...record.destination!, orderBound: false } })))
      .toMatchObject({ verdict: 'UNCERTAIN', code: 'STEP_RECONCILIATION_EVIDENCE_UNAVAILABLE' });
  });
  it('only a run of exactly this step, bound to this approval, created after the step loaded, to the run\'s own wallet, can settle it', async () => {
    const record = bitcoinBridgeRecord(fixture);
    for (const other of [bitcoinBridgeRecord({ ...fixture, recipient: STRANGER }), bitcoinBridgeRecord({ ...fixture, handoffId: 'apr_' + 'b'.repeat(26) }),
      bitcoinBridgeRecord({ ...fixture, handoffId: null }), bitcoinBridgeRecord({ ...fixture, amountSats: '1000001' }),
      bitcoinBridgeRecord({ ...fixture, output: FIXTURE_OUTPUTS.arbitrumUsdc }), bitcoinBridgeRecord({ ...fixture, chain: FIXTURE_CHAINS.arbitrum, output: FIXTURE_OUTPUTS.arbitrumUsdc }),
      bitcoinBridgeRecord({ ...fixture, createdAt: '2026-12-17T09:00:00.000Z' }), { ...record, format: 'flofi.universal-bridge-run.v1' }])
      expect(await observe(readerOf(other))).toMatchObject({ verdict: 'OPEN', runs: 0 });
    // A run recorded on the step is the only one that can settle it (another bound run is not even read).
    const pinned = stepOf(strategy, { state: 'UNCERTAIN', outcome: { kind: 'OWNER_RUN', executionId: 'btcx-' + 'e'.repeat(32), flow: 'bitcoin-transfer', status: 'SUBMITTED',
      transactions: [], evidence: null, spent: [], received: [], observedAt: NOW.toISOString() } });
    expect(await observe(readerOf(record), pinned)).toEqual({ verdict: 'UNAVAILABLE', code: 'BITCOIN_BRIDGE_NOT_FOUND' });
  });
  it('without a reader, or when a read fails, the step waits (never guessed)', async () => {
    expect(await observe(null)).toEqual({ verdict: 'UNAVAILABLE', code: 'BITCOIN_ORIGIN_OBSERVATION_UNAVAILABLE' });
    const failing: BitcoinOriginReader = { boundRuns: async () => ['btcx-' + 'b'.repeat(32)], record: async () => ({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }) };
    expect(await observe(failing)).toEqual({ verdict: 'UNAVAILABLE', code: 'ACCOUNT_SESSION_REQUIRED' });
    expect(await observe({ boundRuns: async () => null, record: failing.record })).toEqual({ verdict: 'UNAVAILABLE', code: 'WORKFLOW_RUN_OBSERVATION_UNAVAILABLE' });
  });
});

/** One supported composition: the Bitcoin-origin bridge, the downstream step's own composed node, and the engine's binding between them. */
type Sequence = { readonly name: string; readonly destination: keyof typeof FIXTURE_CHAINS; readonly network: string; readonly symbol: string;
  readonly output: (typeof FIXTURE_OUTPUTS)[keyof typeof FIXTURE_OUTPUTS]; readonly wallet: string; readonly downstream: unknown;
  readonly expectedOutput: string; readonly minimumOutput: string; readonly delivered: string; readonly asset: string; readonly action: string };
const SEQUENCES: readonly Sequence[] = [
  { name: 'BTC → USDC on Base → Aave supply', destination: 'base', network: 'base', symbol: 'USDC', output: FIXTURE_OUTPUTS.baseUsdc, wallet: EVM_OWNER,
    downstream: { version: 1, action: 'supply', network: 'base', asset: 'USDC', amount: '5000', beneficiary: EVM_OWNER }, action: 'supply',
    expectedOutput: '951000000', minimumOutput: '946245000', delivered: '949500000', asset: `${FIXTURE_CHAINS.base}/erc20:${FIXTURE_OUTPUTS.baseUsdc.address}` },
  { name: 'BTC → USDC on Arbitrum → transfer', destination: 'arbitrum', network: 'arbitrum-one', symbol: 'USDC', output: FIXTURE_OUTPUTS.arbitrumUsdc, wallet: EVM_OWNER,
    downstream: { version: 1, action: 'transfer', network: 'arbitrum-one', asset: 'USDC', amount: '5000', recipient: '0x' + '7'.repeat(40) }, action: 'transfer',
    expectedOutput: '950800000', minimumOutput: '946046000', delivered: '948100000', asset: `${FIXTURE_CHAINS.arbitrum}/erc20:${FIXTURE_OUTPUTS.arbitrumUsdc.address}` },
  { name: 'BTC → SOL on Solana → Jupiter swap', destination: 'solana', network: 'solana', symbol: 'SOL', output: FIXTURE_OUTPUTS.solanaSol, wallet: SOL_OWNER,
    downstream: { version: 1, action: 'swap', network: 'solana', inputAsset: 'SOL', outputAsset: 'USDC', amount: '50', slippageBps: 50 }, action: 'swap',
    expectedOutput: '4380000000', minimumOutput: '4358100000', delivered: '4371234567', asset: `${FIXTURE_CHAINS.solana}/token:So11111111111111111111111111111111111111112` },
  { name: 'BTC → USDC on Ethereum → swap', destination: 'ethereum', network: 'ethereum', symbol: 'USDC', output: FIXTURE_OUTPUTS.ethereumUsdc, wallet: EVM_OWNER,
    downstream: { version: 1, action: 'swap', network: 'ethereum', inputAsset: 'USDC', outputAsset: 'WETH', amount: '5000', slippageBps: 50 }, action: 'swap',
    expectedOutput: '949000000', minimumOutput: '944255000', delivered: '947010000', asset: `${FIXTURE_CHAINS.ethereum}/erc20:${FIXTURE_OUTPUTS.ethereumUsdc.address}` },
];

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION the four supported compositions are funded only by the verified delivery', () => {
  for (const s of SEQUENCES) describe(s.name, () => {
    const chain = FIXTURE_CHAINS[s.destination], strategy = btcStrategy(s.network, s.symbol), run = runOf();
    const node = bridgeNode(chain, s.output);
    const downstream = composeWorkflowBound(s.downstream, undefined);
    const fixture = { chain, output: s.output, recipient: s.wallet, expectedOutput: s.expectedOutput, minimumOutput: s.minimumOutput, delivered: s.delivered };
    const binding = () => {
      if (!downstream.ok) throw new Error(downstream.code);
      const checked = validateBindings([{ strategy, workflow: { nodes: [node] } } as never, downstream.steps[0]!], [{ step: 1, amountFrom: 0 }]);
      if (!checked.ok) throw new Error(checked.code);
      return checked.bindings[0]!;
    };
    const producer = async (record: unknown) => {
      const verdict = await observeBitcoinOriginStep(readerOf(record), { run, step: stepOf(strategy), expected: bitcoinOriginExpectation(run, strategy as never, { nodes: [node] }), now: NOW });
      return { verdict, steps: [stepOf(strategy, verdict.verdict === 'RECONCILED' ? { state: 'RECONCILED', outcome: verdict.outcomes[0]! } : verdict.verdict === 'FAILED'
        ? { state: 'FAILED', outcome: verdict.outcome } : verdict.verdict === 'UNCERTAIN' ? { state: 'UNCERTAIN' } : {}),
      stepOf(downstream.ok ? downstream.steps[0]!.strategy : strategy, { stepIndex: 1, state: 'PENDING', flow: null, workflowHash: null, claimedAt: null })] };
    };
    it('the bridge is a Bitcoin-origin node delivering to the owner\'s connected destination wallet, and the downstream step consumes exactly its output asset', () => {
      expect(isBitcoinOriginBridgeNode(node)).toBe(true);
      expect(readBitcoinOriginBridge(node)).toMatchObject({ destinationChain: chain, amountSats: '1000000', recipient: 'CONNECTED_DESTINATION_WALLET', slippageBps: 50 });
      expect(downstream.ok && downstream.steps[0]!.strategy.action).toBe(s.action);
      expect(binding()).toMatchObject({ step: 1, amountFrom: 0, asset: { chainId: chain, decimals: s.output.decimals } });
      expect(`${chain}/${chain.startsWith('solana:') ? 'token' : 'erc20'}:${binding().asset.address}`).toBe(s.asset);
      expect(UNIVERSAL_NETWORKS[s.network as keyof typeof UNIVERSAL_NETWORKS].chain).toBe(chain);
    });
    it('once the Bitcoin-origin run reconciled, the next step is bound to the verified destination amount (never the expected or minimum output)', async () => {
      const { verdict, steps } = await producer(bitcoinBridgeRecord(fixture));
      expect(verdict.verdict).toBe('RECONCILED');
      const resolved = resolveBoundAmount(steps, 1, binding());
      expect(resolved).toEqual({ ok: true, received: BigInt(s.delivered), used: BigInt(s.delivered) });
      expect(resolved.ok && resolved.used.toString()).not.toBe(s.expectedOutput);
      expect(resolved.ok && resolved.used.toString()).not.toBe(s.minimumOutput);
      // The consumer's cap still bounds it: a smaller reviewed amount is used as is, never more than was delivered.
      const capped = { ...binding(), cap: (BigInt(s.delivered) / 2n).toString() };
      expect(resolveBoundAmount(steps, 1, capped)).toEqual({ ok: true, received: BigInt(s.delivered), used: BigInt(s.delivered) / 2n });
    });
    it('a pending, refunded or divergent Bitcoin-origin run never releases the next step', async () => {
      for (const verdict of ['PENDING', 'REFUNDED', 'DIVERGENT'] as const) {
        const { steps } = await producer(bitcoinBridgeRecord({ ...fixture, verdict }));
        expect(resolveBoundAmount(steps, 1, binding())).toEqual({ ok: false, code: 'WORKFLOW_BINDING_PRODUCER_NOT_RECONCILED' });
      }
      // Even a step marked reconciled funds nothing from a record whose delivery is not proven (the estimate is never consumed).
      const { steps } = await producer(bitcoinBridgeRecord(fixture));
      const unproven = [{ ...steps[0]!, outcome: { ...steps[0]!.outcome!, received: steps[0]!.outcome!.received.map(fact => ({ asset: fact.asset, amount: fact.amount })) } }, steps[1]!];
      expect(resolveBoundAmount(unproven, 1, binding())).toEqual({ ok: false, code: 'WORKFLOW_BINDING_NOTHING_RECEIVED' });
    });
  });
});
