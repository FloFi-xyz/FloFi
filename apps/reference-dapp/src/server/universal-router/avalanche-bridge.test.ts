// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AVALANCHE-001: USDC arriving on Avalanche C-Chain by Relay, through the unchanged router service, on MOCKED chains. The Relay double hashes its orders for real. What it delivers is proved on the
 * destination chain by FloFi itself; nothing is sent again while an outcome is unknown.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.NEXT_PUBLIC_FLOFI_AVALANCHE = 'on'; });
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { createUniversalBridgeNode, UNIVERSAL_NETWORKS, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { act, CopilotSession, intent } from '../../domain/copilot-session.test-harness.ts';
import { proveCompletions } from '../../domain/sequence-restore.ts';
import { sequenceCursor, stepNodeKey, stepRuntimeWorkflow, validCompletions, workflowSequence } from '../../domain/workflow-sequence.ts';
import { createRelayProvider } from './relay-provider.ts';
import { createUniversalRouterService } from './service.ts';
import { createEvmMockChain, createRelayMock, createSolanaMock, mockedUniversalDeployment } from './universal.test-harness.ts';

const AVALANCHE = UNIVERSAL_NETWORKS.avalanche.chain, ARBITRUM = UNIVERSAL_NETWORKS['arbitrum-one'].chain, OWNER = '0x1111111111111111111111111111111111111111';
const USDC: Readonly<Record<string, string>> = { [ARBITRUM]: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', [AVALANCHE]: '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e' };
const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'wf-avalanche', revision: 1, resourceEdges: [], nodes: [createUniversalBridgeNode('node-bridge', { sourceChain: ARBITRUM, destinationChain: AVALANCHE, slippageBps: 50, providers: ['relay'],
  selection: 'BEST_MINIMUM_OUTPUT', inputAsset: { kind: 'TOKEN', address: USDC[ARBITRUM]!, decimals: 6 }, outputAsset: { kind: 'TOKEN', address: USDC[AVALANCHE]!, decimals: 6 }, amount: '20000000', recipient: 'CONNECTED_OWNER' })] };
async function setup(destinationOpen?: (chain: string, use: 'REVIEW' | 'SIGN') => boolean) {
  const clock = Date.parse('2027-01-01T12:00:00.000Z'), now = () => clock, deployment = mockedUniversalDeployment();
  const evm = Object.fromEntries(Object.entries(deployment.evm).map(([chain, row]) => [chain, createEvmMockChain(row, { now, tokens: USDC[chain] ? { [USDC[chain]]: 6 } : {} })]));
  const relay = createRelayMock({ now, decimals: () => 6, rate: () => 10n ** 18n, symbol: () => 'USDC' }), dir = await mkdtemp(join(tmpdir(), 'flofi-avalanche-bridge-'));
  const service = () => createUniversalRouterService({ storage: createFileExecutionStorage(dir, 'UNIVERSAL_BUSY'), evmRpcs: Object.fromEntries(Object.entries(evm).map(([chain, mock]) => [chain, mock.rpc])), solanaRpc: createSolanaMock(deployment.solana, { mints: {} }).rpc,
    providers: { relay: createRelayProvider({ http: relay.http }) }, provenance: 'MOCKED', executionEnabled: true, now: () => new Date(clock), mockedDeployment: deployment, ...destinationOpen ? { destinationOpen } : {} });
  evm[ARBITRUM]!.setNative(OWNER, 10n ** 18n); evm[ARBITRUM]!.setToken(USDC[ARBITRUM]!, OWNER, 1_000_000_000n);
  return { service, relay, source: evm[ARBITRUM]!, destination: evm[AVALANCHE]! };
}
type Setup = Awaited<ReturnType<typeof setup>>;
async function deposited({ service, source }: Setup, asked: SemanticWorkflow = workflow) {
  const router = service(), simulated = await router.simulate(asked, OWNER), run = await router.review(simulated.id, simulated.review.commitment, asked);
  for (let step = 0; step < 2; step++) {
    const begun = await router.begin(run.id, OWNER, asked); if (begun.ecosystem !== 'EVM') throw new Error('EVM expected');
    expect(begun.transaction.chainId).toBe('0xa4b1'); await router.handoff(run.id); await router.report(run.id, { kind: 'HASH', hash: source.wallet.send(begun.transaction).hash });
    const record = await router.observe(run.id); if (begun.attempt.step === 'DEPOSIT') return record;
  }
  throw new Error('no deposit');
}
async function delivered(context: Setup, amount: (minimum: bigint) => bigint, asked: SemanticWorkflow = workflow) {
  const record = await deposited(context, asked), { route } = record.review; expect(record.phase).toBe('SOURCE_CONFIRMED');
  const hash = context.destination.deliver({ recipient: route.recipient, token: route.outputToken.address, amount: amount(BigInt(route.minimumOutput)), orderId: route.order.orderId });
  context.relay.setStatus(route.quote.id, { status: 'success', inTxHashes: [record.source?.transactionHash], txHashes: [hash] });
  await context.service().observe(record.id); for (const chain of [context.source, context.destination]) { chain.mine(); chain.mine(); chain.mine(); } return context.service().observe(record.id);
}

describe('USDC from Arbitrum One to Avalanche C-Chain', () => {
  it('is reviewed with its minimum and its receiver, and complete only when the delivery is proved there', async () => {
    const context = await setup(), done = await delivered(context, minimum => minimum), { route } = done.review;
    expect(route).toMatchObject({ destinationChain: AVALANCHE, recipient: OWNER, outputToken: { address: USDC[AVALANCHE] } }); expect(done).toMatchObject({ verdict: 'RECONCILED', provenance: 'MOCKED' });
  });
  it('a delivery below the reviewed minimum is not a success', async () => {
    expect(await delivered(await setup(), minimum => minimum - 1n)).toMatchObject({ verdict: 'DIVERGENT', error: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' });
  });
  it('a provider’s word is not a delivery: with nothing on chain it stays in flight, and cannot be sent again', async () => {
    const context = await setup(), record = await deposited(context); context.relay.setStatus(record.review.route.quote.id, { status: 'success', inTxHashes: [record.source?.transactionHash], txHashes: [`0x${'ab'.repeat(32)}`] });
    const pending = await context.service().observe(record.id); expect(pending.verdict).toBe('PENDING'); await expect(context.service().begin(record.id, OWNER, workflow)).rejects.toThrow();
  });
  it('a refund is proved on the network the money left', async () => {
    const context = await setup(), record = await deposited(context), { route } = record.review;
    const refund = context.source.deliver({ recipient: OWNER, token: USDC[ARBITRUM]!, amount: 20_000_000n, orderId: route.order.orderId });
    context.relay.setStatus(route.quote.id, { status: 'refund', txHashes: [refund], failReason: 'EXECUTION_REVERTED' }); await context.service().observe(record.id); for (let block = 0; block < 3; block++) context.source.mine();
    expect(await context.service().observe(record.id)).toMatchObject({ phase: 'REFUNDED', refund: { recipient: OWNER, amount: '20000000' } });
  });
  it('a lost answer of the wallet is found on chain, with one deposit', async () => {
    const context = await setup(), router = context.service(), simulated = await router.simulate(workflow, OWNER), run = await router.review(simulated.id, simulated.review.commitment, workflow);
    const begun = await router.begin(run.id, OWNER, workflow); if (begun.ecosystem !== 'EVM') throw new Error('EVM expected'); await router.handoff(run.id);
    context.source.wallet.send(begun.transaction); await router.report(run.id, { kind: 'UNKNOWN' }); expect((await context.service().observe(run.id)).attempts[0]).toMatchObject({ state: 'CONFIRMED' });
  });
  it('the deposit after it is made on Avalanche, of the plan’s amount, only once the delivery is proved, and the bridge is not offered again', async () => {
    const session = new CopilotSession(); session.walletChainId = ARBITRUM;
    session.say('Bridge 20 USDC from Arbitrum to USDC on Avalanche and supply 19 USDC on Aave', intent.composition([act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'AVALANCHE', asset: 'USDC', outputAsset: 'USDC', amount: '20', routing: 'BEST' }), act.lending('SUPPLY', { network: 'AVALANCHE', asset: 'USDC', amount: '19' })])); session.apply();
    const sequence = workflowSequence(session.workflow, candidate => lintWorkflow(candidate, session.context))!, node = session.workflow.nodes.find(({ nodeId }) => nodeId === sequence.steps[0]!.nodeId)!;
    const bridge = stepRuntimeWorkflow(sequence.steps[0]!, [], session.context).workflow as unknown as SemanticWorkflow, done = await delivered(await setup(), minimum => minimum, bridge); expect(done.verdict).toBe('RECONCILED');
    const { proven } = await proveCompletions([{ nodeId: node.nodeId, node: stepNodeKey(node), kind: 'universal', runKey: done.id, received: null }], session.workflow, sequence, async () => done), completions = validCompletions(sequence, session.workflow, proven);
    expect(sequenceCursor(sequence, completions)).toMatchObject({ cursor: 1, finished: false }); const supply = stepRuntimeWorkflow(sequence.steps[1]!, completions, session.context).workflow as unknown as SemanticWorkflow;
    expect(supply.nodes).toHaveLength(1); expect(supply.nodes[0]).toMatchObject({ actionType: 'supply', chainId: AVALANCHE }); expect(JSON.stringify(supply)).toContain('"19000000"');
  });
  it('waits for the network’s own gates: no Review without the first, no signature without the second', async () => {
    await expect((await setup(() => false)).service().simulate(workflow, OWNER)).rejects.toThrow('UNIVERSAL_NETWORK_NOT_ENABLED');
    const router = (await setup((_chain, use) => use === 'REVIEW')).service(), simulated = await router.simulate(workflow, OWNER), run = await router.review(simulated.id, simulated.review.commitment, workflow);
    await expect(router.begin(run.id, OWNER, workflow)).rejects.toThrow('UNIVERSAL_EXECUTION_NOT_ENABLED'); expect((await router.load(run.id)).attempts).toEqual([]);
  });
  it('stops a prepared deposit when the gate closes before it leaves, and still follows one that left', async () => {
    let open = true; const context = await setup((_chain, use) => use === 'REVIEW' || open), router = context.service(), simulated = await router.simulate(workflow, OWNER), run = await router.review(simulated.id, simulated.review.commitment, workflow);
    await router.begin(run.id, OWNER, workflow); open = false; await expect(router.handoff(run.id)).rejects.toThrow('UNIVERSAL_WALLET_HANDOFF_NOT_AUTHORIZED');
    open = true; const sent = await setup((_chain, use) => use === 'REVIEW' || open), record = await deposited(sent); open = false; expect((await sent.service().observe(record.id)).phase).toBe('SOURCE_CONFIRMED');
  });
});
