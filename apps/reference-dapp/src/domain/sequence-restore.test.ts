// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD AAVE-V3-EXPANSION-001: completed sequence steps are restored after a refresh only when their own durable records prove them. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { stepReceipt, visibleReceipt } from './step-receipt';
import { projectLiveExecutionResult } from './execution-receipt';
import { executionConfirmation } from './execution-confirmation';
import { NATIVE_ETH } from './public-testnet-swap';
import { checkFundedBridge } from './bridge-estimate';
import type { DiscoveryResult } from '../server/universal-router/discovery';
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { setActiveNetworkScope } from './network-scope';
import { sameStepKeys, sameStepNode, sequenceCursor, stepNodeKey, stepRuntimeWorkflow, validCompletions, workflowSequence } from './workflow-sequence';
import { bridgeRefundState, completedByRecord, followedPointers, keptPointers, releasedByRecord, openRecord, requestedRecord, ownerByRecord, payerByRecord, proveCompletions, settlingHandover, storedCompletions, type RecordReader, type StoredCompletion } from './sequence-restore';
import { registerFixtureCatalogs, resetNetworkCatalogs } from './intelligence/intelligence.test-harness';

beforeAll(registerFixtureCatalogs);
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));
const WETH = '0x4200000000000000000000000000000000000006', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
function composed() {
  const s = new CopilotSession(); s.walletChainId = 'eip155:8453';
  s.say('Swap 100 USDC to WETH on Base and supply up to 0.05 of the resulting WETH on Aave', intent.composition([
    act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'WETH', amount: '100' }), act.lending('SUPPLY', { network: 'BASE', asset: 'WETH', amount: '0.05' })]));
  s.apply();
  const sequence = workflowSequence(s.workflow, candidate => lintWorkflow(candidate, s.context))!;
  const swapNode = s.workflow.nodes.find(node => node.nodeId === sequence.steps[0]!.nodeId)!;
  return { s, sequence, swapNode };
}
/** The public swap runtime's durable record, final and reconciled, for this workflow's swap node. */
const OWNER = '0x' + '4'.repeat(40);
const swapRecord = (workflowId: string, nodeId: string, received = '31000000000000000', extra: Record<string, unknown> = {}) => ({
  quote: { executionId: 'exec-0001', chainId: 8453, inputToken: USDC, outputToken: WETH }, workflow: { workflowId, nodes: [{ nodeId }] },
  outcome: { inputSpent: '100000000', outputReceived: received }, attempts: [{ account: OWNER.toUpperCase().replace('0X', '0x') }], ...extra });

describe('BUILD AAVE-V3-EXPANSION-001 sequence restoration after a refresh', () => {
  it('KAN-162 restores Supply from the same final record without using the pointer as financial evidence', async () => {
    const { s, sequence, swapNode } = composed(), step = sequence.steps[1]!, hash = '0x' + '1'.repeat(64);
    const pointers = [{ nodeId: swapNode.nodeId, node: stepNodeKey(swapNode), kind: 'public', runKey: 'swap', received: null },
      { nodeId: step.nodeId, node: stepNodeKey(s.workflow.nodes.find(n => n.nodeId === step.nodeId)!), kind: 'supply', runKey: 'supply', received: null }];
    const record = { format: 'gryloo.supply-run.v1', id: 'supply', verdict: 'RECONCILED', review: { chain: step.chainId, account: OWNER,
      asset: WETH, workflow: step.projection, amount: '15000000000000' },
      attempts: [{ step: 'SUPPLY', state: 'CONFIRMED', reconciled: true, transactionHash: hash }],
      observations: [{ verdict: 'RECONCILED', reason: 'SUPPLY_TRANSACTION_AND_POSITION_VERIFIED', receipt: { transactionHash: hash }, delta: '14999999999999' }] };
    const reload = (id: string) => proveCompletions(pointers, s.workflow, sequence,
      async kind => kind === 'public' ? swapRecord(s.workflow.workflowId, swapNode.nodeId) : { ...record, id }, false, (kind, value, done, card) => stepReceipt(kind, value, done, card, s.context));
    const completion = (await reload('supply')).proven[1];
    expect(visibleReceipt(completion, [null, '0x' + '0'.repeat(40)])).toBeNull();
    const result = projectLiveExecutionResult(visibleReceipt(completion, [OWNER.toUpperCase().replace('0X', '0x')])!);
    expect(completion).toMatchObject({ received: null });
    // KAN-122: one deposit. What the position grew by is the same movement, kept for its details.
    expect(result.values).toEqual([{ label: 'You supplied', value: '0.000015 WETH', observed: true }, { label: 'Position change', value: '0.000014999999999999 WETH', observed: true, detail: true }]);
    expect(result.transaction?.explorer).toBe(`https://basescan.org/tx/${hash}`);
    expect(executionConfirmation(visibleReceipt(completion, [OWNER]), 'PT')).toBe('Depósito concluído. Você depositou 0,000015 WETH no Aave na rede Base.');
    expect((await reload('another')).proven[1]?.receipt).toBeUndefined();
  });
  it('restores a completed swap from its own reconciled record, recomputing the delivered WETH that funds the Supply', async () => {
    const { s, sequence, swapNode } = composed();
    const stored: StoredCompletion[] = [{ nodeId: swapNode.nodeId, node: stepNodeKey(swapNode), kind: 'public', runKey: 'exec-0001', received: '31000000000000000' }];
    const reads: string[] = [];
    const read: RecordReader = async (kind, runKey) => { reads.push(`${kind}:${runKey}`); return swapRecord(s.workflow.workflowId, swapNode.nodeId); };
    const { proven, unreadable } = await proveCompletions(stored, s.workflow, sequence, read);
    expect([reads, unreadable]).toEqual([['public:exec-0001'], false]);
    expect(proven).toEqual([{ nodeId: swapNode.nodeId, node: stepNodeKey(swapNode), received: '31000000000000000', runKey: 'exec-0001', kind: 'public', owner: OWNER, allocations: [] }]);
    // The runtime then resumes at the Supply: the swap is never offered again.
    expect(validCompletions(sequence, s.workflow, proven)).toHaveLength(1);
  });
  it('never trusts the stored pointer: unreconciled, divergent, foreign, edited or amount-mismatched records restore nothing', async () => {
    const { s, sequence, swapNode } = composed();
    const pointer: StoredCompletion = { nodeId: swapNode.nodeId, node: stepNodeKey(swapNode), kind: 'public', runKey: 'exec-0001', received: '31000000000000000' };
    const prove = async (record: unknown, item = pointer) => (await proveCompletions([item], s.workflow, sequence, async () => record)).proven;
    // An unreadable record is reported as such (retry), never as "not done" and never as done.
    expect(await proveCompletions([pointer], s.workflow, sequence, async () => null)).toEqual({ proven: [], unreadable: true });
    expect(await prove(null)).toEqual([]);
    expect(await prove({ ...swapRecord(s.workflow.workflowId, swapNode.nodeId), outcome: null })).toEqual([]);
    expect(await prove(swapRecord(s.workflow.workflowId, swapNode.nodeId, '31000000000000000', { divergence: 'RECEIPT_MISMATCH' }))).toEqual([]);
    expect(await prove(swapRecord('another-workflow', swapNode.nodeId))).toEqual([]);
    expect(await prove(swapRecord(s.workflow.workflowId, 'node-999'))).toEqual([]);
    // The record proves a different delivery than the pointer claims: refused, never "corrected" silently.
    expect(await prove(swapRecord(s.workflow.workflowId, swapNode.nodeId, '99'))).toEqual([]);
    // A changed swap node no longer matches the pointer.
    expect(await prove(swapRecord(s.workflow.workflowId, swapNode.nodeId), { ...pointer, node: pointer.node.replace('100000000', '200000000') })).toEqual([]);
    // A reader failure restores nothing and asks for a retry.
    expect(await proveCompletions([pointer], s.workflow, sequence, async () => { throw new Error('SUPPLY_SERVICE_UNAVAILABLE'); })).toEqual({ proven: [], unreadable: true });
  });
  it('retains well-formed pointers of sequence runtimes for the same workflow', () => {
    const item = { nodeId: 'node-002', node: '{}', kind: 'public', runKey: 'exec-0001', received: '1' };
    expect(storedCompletions({ workflowId: 'w', completed: [item] }, 'w')).toEqual([item]);
    expect(storedCompletions({ workflowId: 'other', completed: [item] }, 'w')).toEqual([]);
    // P0 hotfix (execution continuity): the certified Router's pointer is restorable now (the bridge of Swap → Bridge is re-proven after a
    // reload instead of being dropped, which offered the executed bridge again); a runtime with no run-id reader still is not.
    expect(storedCompletions({ workflowId: 'w', completed: [{ ...item, kind: 'router', runKey: 'xroute-' + 'a'.repeat(32) }] }, 'w')).toEqual([{ ...item, kind: 'router', runKey: 'xroute-' + 'a'.repeat(32) }]);
    // P0 hotfix (FIX 2): the universal Router's pointer is restorable too; a runtime with no run-id reader still is not.
    expect(storedCompletions({ workflowId: 'w', completed: [{ ...item, kind: 'universal' }] }, 'w')).toEqual([{ ...item, kind: 'universal' }]);
    expect(storedCompletions({ workflowId: 'w', completed: [{ ...item, kind: 'uniswap-pool' }] }, 'w')).toEqual([{ ...item, kind: 'uniswap-pool' }]);
    expect(storedCompletions({ workflowId: 'w', completed: [{ ...item, received: '-1' }] }, 'w')).toEqual([]);
    expect(storedCompletions({ workflowId: 'w', completed: [{ ...item, runKey: 'x' }] }, 'w')).toEqual([]);
    expect(storedCompletions('garbage', 'w')).toEqual([]);
  });
  it('withholds execution if the matching completion cannot be re-proven by this runtime', async () => {
    const { s, sequence, swapNode } = composed();
    const pointer = { nodeId: swapNode.nodeId, node: stepNodeKey(swapNode), kind: 'uniswap-pool', runKey: 'uniswap-0001', received: null };
    expect(await proveCompletions([pointer], s.workflow, sequence, async () => { throw new Error('UNEXPECTED_READ'); }))
      .toEqual({ proven: [], unreadable: true });
  });
  it('reads finality per runtime: a reconciled Aave run, never a pending one', () => {
    const supply = (verdict: string) => ({ verdict, review: { workflow: { workflowId: 'w', nodes: [{ nodeId: 'node-003' }] } } });
    expect(completedByRecord('supply', supply('RECONCILED'), 'w', 'node-003')).toBe(true);
    expect(completedByRecord('supply', supply('PENDING'), 'w', 'node-003')).toBe(false);
    expect(completedByRecord('supply', supply('DIVERGENT'), 'w', 'node-003')).toBe(false);
    expect(completedByRecord('uniswap-pool', supply('RECONCILED'), 'w', 'node-003')).toBe(false);
  });
  it('KAN-158: a Uniswap collection, withdrawal or exit that reconciled is proven again after a reload with another step added, and is never offered twice', async () => {
    const { s, sequence, swapNode } = composed(), pointer = { nodeId: swapNode.nodeId, node: stepNodeKey(swapNode), kind: 'uniswap-pool', runKey: 'basepos-0001', received: null };
    const run = (operation: string, verdict = 'RECONCILED', format = 'flofi.uniswap-position-run.v1', workflowId = s.workflow.workflowId) => ({ format, id: 'basepos-0001', owner: OWNER, verdict, request: { operation }, attempts: [{ step: operation, state: 'CONFIRMED', reconciled: true }],
      workflow: { workflowId, nodes: [{ nodeId: swapNode.nodeId }] } });
    const prove = (record: unknown) => proveCompletions([pointer], s.workflow, sequence, async () => record);
    for (const operation of ['COLLECT', 'DECREASE', 'EXIT']) expect(completedByRecord('uniswap-pool', run(operation), s.workflow.workflowId, swapNode.nodeId), operation).toBe(true);
    // Its own record is the proof, and only when it is final, reconciled, of a known form and of this workflow.
    for (const record of [run('EXIT', 'PENDING'), run('EXIT', 'DIVERGENT'), run('EXIT', 'RECONCILED', 'flofi.other-run.v1'), run('EXIT', 'RECONCILED', undefined, 'another')]) expect((await prove(record)).proven).toEqual([]);
    expect(ownerByRecord('uniswap-pool', run('EXIT'))).toBe(OWNER);
    // A step that spends nothing of it goes on. (This card's output funds the next one, which a position run never proves: withheld, never repeated.)
    const free = { steps: sequence!.steps.map(step => ({ ...step, funding: [], fundedBy: null })) };
    expect(await proveCompletions([pointer], s.workflow, free, async () => run('COLLECT'))).toMatchObject({ unreadable: false, proven: [{ nodeId: swapNode.nodeId, runKey: 'basepos-0001', kind: 'uniswap-pool', received: null, owner: OWNER }] });
    expect(await prove(run('COLLECT'))).toEqual({ proven: [], unreadable: true });
  });
  it('P0 hotfix: a Router bridge counts again only from its own reconciled record (its owner read from that record)', () => {
    const bridge = (verdict: string, workflowId = 'w') => ({ verdict, owner: OWNER, workflow: { workflowId, nodes: [{ nodeId: 'node-003' }] } });
    expect(completedByRecord('router', bridge('RECONCILED'), 'w', 'node-003')).toBe(true);
    expect(completedByRecord('router', bridge('PENDING'), 'w', 'node-003')).toBe(false);
    expect(completedByRecord('router', bridge('REFUNDED'), 'w', 'node-003')).toBe(false);
    expect(completedByRecord('router', bridge('RECONCILED', 'other'), 'w', 'node-003')).toBe(false);
    expect(completedByRecord('router', bridge('RECONCILED'), 'w', 'node-009')).toBe(false);
    expect(ownerByRecord('router', bridge('RECONCILED'))).toBe(OWNER);
  });
  it.each([['ETH', '142000000000000'], ['WETH', '141000000000000']] as const)('KAN-161: USDC → %s → Arbitrum WETH → Aave retains the swap after a refused quote', async (asset, received) => {
    const s = new CopilotSession(); s.walletChainId = 'eip155:8453';
    s.say(`Swap 0.25 USDC to ${asset} on Base then bridge 0.00004 ${asset} to WETH on Arbitrum and supply 0.00001 WETH on Aave`, intent.composition([
      act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: asset, amount: '0.25' }),
      act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset, outputAsset: 'WETH', amount: '0.00004', routing: 'BEST' }),
      act.lending('SUPPLY', { network: 'ARBITRUM', asset: 'WETH', amount: '0.00001' })]));
    s.apply();
    const sequence = workflowSequence(s.workflow, candidate => lintWorkflow(candidate, s.context))!;
    expect(sequence.steps.map(step => step.fundedBy)).toEqual([null, 0, 1]);
    const probe = (executable: boolean) => checkFundedBridge(sequence.steps, 0, received, OWNER, async request => {
      expect(request).toMatchObject({ amount: '40000000000000', source: 'base', destination: 'arbitrum-one', owner: OWNER,
        inputToken: asset === 'ETH' ? { kind: 'NATIVE' } : { address: WETH }, outputToken: { address: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1' } });
      return { ok: true, value: { candidates: [executable ? { status: 'EXECUTABLE', executableBy: 'UNIVERSAL_ROUTER' }
        : { status: 'NO_ROUTE', reason: 'RELAY_ORDER_REFUND_RECIPIENT_UNEXPECTED' }] } as unknown as DiscoveryResult };
    });
    await expect(probe(false)).rejects.toThrow('SEQUENCE_BRIDGE_REFUND_UNVERIFIED');
    await expect(probe(true)).resolves.toBeUndefined();
    const first = sequence.steps[0]!, node = s.workflow.nodes.find(n => n.nodeId === first.nodeId)!;
    const record = swapRecord(s.workflow.workflowId, first.nodeId, received, {
      quote: { executionId: 'exec-0001', chainId: 8453, inputToken: USDC, outputToken: asset === 'ETH' ? NATIVE_ETH : WETH },
      outcome: { inputSpent: '250000', outputReceived: received } });
    const restored = await proveCompletions([{ nodeId: first.nodeId, node: stepNodeKey(node), kind: 'public', runKey: 'exec-0001', received }], s.workflow, sequence, async () => record);
    expect(sequenceCursor(sequence, validCompletions(sequence, s.workflow, restored.proven))).toMatchObject({ cursor: 1, finished: false });
    expect(restored.proven[0]?.received).toBe(received);
    const second = sequence.steps[1]!, bridge = s.workflow.nodes.find(n => n.nodeId === second.nodeId)!;
    const runKey = 'bridge-0002', chainId = second.chainId, debit = second.input!.amount;
    const inputToken = { chainId, kind: asset === 'ETH' ? 'NATIVE' : 'TOKEN', address: second.input!.address };
    const refunded = { id: runKey, workflow: second.projection, owner: OWNER, phase: 'REFUNDED', verdict: 'REFUNDED', destination: null,
      review: { nodeId: second.nodeId, route: { sourceChain: chainId, inputToken, inputAmount: debit, depositor: OWNER, refundAddress: OWNER } },
      source: { chainId, ownerDebit: debit, transactionHash: 'deposit', final: true },
      refund: { chainId, recipient: OWNER, transactionHash: 'refund', amount: debit, token: inputToken.address ?? 'native' } };
    const reload = (value: unknown) => proveCompletions([
      { nodeId: first.nodeId, node: stepNodeKey(node), kind: 'public', runKey: 'exec-0001', received },
      { nodeId: second.nodeId, node: stepNodeKey(bridge), kind: 'universal', runKey, received: null }], s.workflow, sequence,
      async kind => kind === 'public' ? record : value);
    expect(await reload(refunded)).toMatchObject({ released: true, refund: 'FULL', proven: [{ kind: 'public' }] });
    const partial = await reload({ ...refunded, refund: { ...refunded.refund, amount: '39999999999999' } });
    expect(partial).toMatchObject({ refund: 'PARTIAL', unreadable: true, proven: [{ kind: 'public' }] });
    expect(partial.released).toBeUndefined();
    for (const patch of [{ id: 'foreign' }, { workflow: first.projection }, { workflow: { ...second.projection, workflowId: 'other' } }]) {
      const wrong = await reload({ ...refunded, ...patch });
      expect(wrong.refund).toBeUndefined(); expect(wrong.released).toBeUndefined();
    }
  });
  it('P0 FIX 2: a universal bridge (Swap USDC → WETH, then Bridge WETH Base → Arbitrum One) is re-proven after a reload, never offered again', async () => {
    const s = new CopilotSession(); s.walletChainId = 'eip155:8453';
    s.say('swap 2 USDC to WETH on Base then bridge 0.0003 WETH from Base to Arbitrum', intent.composition([
      act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'WETH', amount: '2' }),
      act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'WETH', amount: '0.0003', routing: 'BEST' })]));
    s.apply();
    const sequence = workflowSequence(s.workflow, candidate => lintWorkflow(candidate, s.context))!;
    expect(sequence.steps.map(step => step.fundedBy)).toEqual([null, 0]);
    const [swapStep, bridgeStep] = sequence.steps, swapNode = s.workflow.nodes.find(node => node.nodeId === swapStep!.nodeId)!;
    const bridgeNode = s.workflow.nodes.find(node => node.nodeId === bridgeStep!.nodeId)!;
    const universal = (verdict: string, extra: Record<string, unknown> = {}) => ({ format: 'flofi.universal-bridge-run.v1', verdict, owner: OWNER,
      workflow: { workflowId: s.workflow.workflowId, nodes: [{ nodeId: bridgeNode.nodeId }] }, received: '299000000000000',
      review: { route: { sourceChain: 'eip155:8453', destinationChain: 'eip155:42161',
        outputToken: { chainId: 'eip155:42161', kind: 'TOKEN', address: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', decimals: 18 } } }, ...extra });
    const stored: StoredCompletion[] = [
      { nodeId: swapNode.nodeId, node: stepNodeKey(swapNode), kind: 'public', runKey: 'exec-0001', received: '600000000000000' },
      { nodeId: bridgeNode.nodeId, node: stepNodeKey(bridgeNode), kind: 'universal', runKey: 'xuni-' + 'a'.repeat(32), received: null }];
    const reads: string[] = [];
    const read = (bridge: unknown): RecordReader => async (kind, runKey, sourceChain) => { reads.push(`${kind}:${runKey}:${sourceChain}`);
      return kind === 'public' ? swapRecord(s.workflow.workflowId, swapNode.nodeId, '600000000000000', { quote: { executionId: 'exec-0001', chainId: 8453, inputToken: USDC, outputToken: WETH },
        outcome: { inputSpent: '2000000', outputReceived: '600000000000000' } }) : bridge; };
    const both = await proveCompletions(stored, s.workflow, sequence, read(universal('RECONCILED')));
    // Each record is read with its step's source chain (the universal reader asks as that ecosystem's wallet only).
    expect(reads).toEqual(['public:exec-0001:eip155:8453', 'universal:xuni-' + 'a'.repeat(32) + ':eip155:8453']);
    expect(both.unreadable).toBe(false);
    expect(both.proven.map(step => [step.kind, step.owner])).toEqual([['public', OWNER], ['universal', OWNER]]);
    // Both proven: the workflow is finished after the reload; the bridge is never current again.
    expect(validCompletions(sequence, s.workflow, both.proven)).toHaveLength(2);
    // A bridge that is not reconciled (pending, refunded, divergent) or not this workflow's stays withheld; the swap alone is restored.
    for (const record of [universal('PENDING'), universal('REFUNDED'), universal('DIVERGENT'), universal('RECONCILED', { workflow: { workflowId: 'other', nodes: [{ nodeId: bridgeNode.nodeId }] } })])
      expect((await proveCompletions(stored, s.workflow, sequence, read(record))).proven.map(step => step.kind)).toEqual(['public']);
    // A bridge record that cannot be read is reported as unreadable (retry), never as a new step.
    expect(await proveCompletions(stored, s.workflow, sequence, read(null))).toMatchObject({ unreadable: true, proven: [{ kind: 'public' }] });
    expect(ownerByRecord('universal', universal('RECONCILED'))).toBe(OWNER);
    // Across ecosystems the source wallet is not the one that received (flofi-workflow review): never the source owner. BUILD-FLOFI-MAINNET-EXEC-002
    // (review round 2): the wallet the Review bound as recipient is named, so a later step spending the delivery continues only with that wallet.
    const solanaRecipient = 'BrDmMFX2tb7nNy5EmSm6DTzCWYCc2NkufZ1MK2PYWDp3';
    expect(ownerByRecord('universal', universal('RECONCILED', { review: { recipient: solanaRecipient, route: { sourceChain: 'eip155:8453', destinationChain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' } } })))
      .toBe(solanaRecipient);
    expect(ownerByRecord('universal', universal('RECONCILED', { review: { route: { sourceChain: 'eip155:8453', destinationChain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' } } }))).toBeNull();
  });
  it('BUILD-FLOFI-MAINNET-BRIDGE-RECONCILIATION-003: USDC Ethereum → Bridge to Base → Aave Supply restores an executed bridge without funding the Supply from an unproven delivery', async () => {
    const s = new CopilotSession(); s.walletChainId = 'eip155:1';
    s.say('bridge 10 USDC from Ethereum to Base then supply up to 9.9 USDC on Aave on Base', intent.composition([
      act.bridge({ sourceNetwork: 'ETHEREUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '10', routing: 'BEST' }),
      act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount: '9.9' })]));
    s.apply();
    const sequence = workflowSequence(s.workflow, candidate => lintWorkflow(candidate, s.context))!;
    expect(sequence.steps.map(step => step.fundedBy)).toEqual([null, 0]);
    const bridgeStep = sequence.steps[0]!, bridgeNode = s.workflow.nodes.find(node => node.nodeId === bridgeStep.nodeId)!;
    expect(bridgeStep.output).toMatchObject({ chainId: 'eip155:8453', address: USDC });
    const record = (destination: Record<string, unknown> | undefined, received = '9990000') => ({ format: 'flofi.universal-bridge-run.v1', verdict: 'RECONCILED', owner: OWNER,
      workflow: { workflowId: s.workflow.workflowId, nodes: [{ nodeId: bridgeNode.nodeId }] }, received, ...destination ? { destination } : {},
      review: { recipient: OWNER, route: { sourceChain: 'eip155:1', destinationChain: 'eip155:8453', outputToken: { chainId: 'eip155:8453', kind: 'TOKEN', address: USDC, decimals: 6 } } } });
    const pointer = (received: string | null): StoredCompletion[] => [{ nodeId: bridgeNode.nodeId, node: stepNodeKey(bridgeNode), kind: 'universal', runKey: 'xuni-' + 'b'.repeat(32), received }];
    const read = (value: unknown): RecordReader => async () => value;
    // Reconciled, but no RELAY_EVM_TOKEN_V1 proof (or a proof of a different amount): the bridge ran — it is restored as completed, never offered
    // again — and it proves no amount, so the Supply it funds stays blocked (DELIVERY_NOT_PROVEN) exactly as in the visit that ran it.
    for (const destination of [undefined, { orderBound: true, amount: '9990000', final: true }, { orderProof: 'RELAY_EVM_TOKEN_V1', amount: '1', final: true },
      { orderProof: 'RELAY_EVM_TOKEN_V1', amount: '9990000', final: false }]) {
      const restored = await proveCompletions(pointer(null), s.workflow, sequence, read(record(destination)));
      expect(restored).toEqual({ unreadable: false, proven: [expect.objectContaining({ kind: 'universal', received: null })] });
    }
    // With the independent Relay ERC-20 order proof the delivered amount funds the Supply.
    const proof = { chainId: 'eip155:8453', token: USDC, recipient: OWNER, orderBound: true, orderProof: 'RELAY_EVM_TOKEN_V1', amount: '9990000', final: true };
    expect((await proveCompletions(pointer(null), s.workflow, sequence, read(record(proof)))).proven).toMatchObject([{ kind: 'universal', received: '9990000' }]);
    expect((await proveCompletions(pointer('9990000'), s.workflow, sequence, read(record(proof)))).proven).toMatchObject([{ received: '9990000' }]);
    // A pointer an earlier client stored with an amount the record no longer proves (no RELAY_EVM_TOKEN_V1, which a reconciled legacy record can
    // never gain): the bridge still ran, so it is restored as completed with no provable amount — never UNVERIFIED, whose Discard re-offers it.
    expect(await proveCompletions(pointer('9990000'), s.workflow, sequence, read(record(undefined))))
      .toEqual({ unreadable: false, proven: [expect.objectContaining({ kind: 'universal', received: null })] });
    // Two proven amounts that disagree stay unverified (retry), never a new step and never a funded one.
    expect(await proveCompletions(pointer('5'), s.workflow, sequence, read(record(proof)))).toEqual({ unreadable: true, proven: [] });
    // A bridge that is not reconciled is withheld for another status check.
    expect(await proveCompletions(pointer(null), s.workflow, sequence, read({ ...record(proof), verdict: 'PENDING' }))).toEqual({ unreadable: true, proven: [], open: false, signIn: true });
    // KAN-126: one on its way needs nothing of its wallet. One whose answer was lost does: this browser may hold what its record never got.
    const sent = (state: string) => read({ ...record(proof), verdict: 'PENDING', attempts: [{ step: 'DEPOSIT', state }] });
    expect(await proveCompletions(pointer(null), s.workflow, sequence, sent('PENDING'))).toEqual({ unreadable: true, proven: [], open: true });
    expect(await proveCompletions(pointer(null), s.workflow, sequence, sent('SUBMISSION_RESULT_UNKNOWN'))).toEqual({ unreadable: true, proven: [], open: true, signIn: true });
    // The proven delivery binds the Aave Supply: a below-cap delivery re-authors the Supply at exactly what arrived (same USDC, 6 decimals);
    // a zero delivery binds nothing; an unproven delivery binds nothing and the Supply keeps no runtime amount of its own.
    const supplyStep = sequence.steps[1]!, below = await proveCompletions(pointer(null), s.workflow, sequence, read(record({ ...proof, amount: '9500000' }, '9500000')));
    const bound = stepRuntimeWorkflow(supplyStep, below.proven, s.context);
    expect(bound.bound).toBe('9500000');
    const limit = bound.workflow!.nodes[0]!.userConstraints.find(c => c.kind === 'MAXIMUM_INPUT') as unknown as { quantity: { amount: string; asset: { chainId: string; address: string; decimals: number } } };
    expect(limit.quantity).toMatchObject({ amount: '9500000', asset: { chainId: 'eip155:8453', address: USDC, decimals: 6 } });
    expect(stepRuntimeWorkflow(supplyStep, [{ ...below.proven[0]!, received: '0' }], s.context)).toMatchObject({ bound: '0', workflow: null });
    expect(stepRuntimeWorkflow(supplyStep, (await proveCompletions(pointer(null), s.workflow, sequence, read(record(undefined)))).proven, s.context).bound).toBeNull();
  });
  it('BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a single card run as a one-step workflow run is restored from its server-proven record, never dropped', async () => {
    const { s, sequence, swapNode } = composed();
    const pointer: StoredCompletion = { nodeId: swapNode.nodeId, node: stepNodeKey(swapNode), kind: 'workflow-run', runKey: 'apr_' + 'a'.repeat(26), received: '31000000000000000' };
    expect(storedCompletions({ workflowId: s.workflow.workflowId, completed: [pointer] }, s.workflow.workflowId)).toEqual([pointer]);
    const record = (verdict: string, received = '31000000000000000', nodeId = swapNode.nodeId) => ({ verdict, workflow: { workflowId: s.workflow.workflowId, nodes: [{ nodeId }] },
      received: [{ asset: `eip155:8453/erc20:${WETH}`, amount: received }], owner: OWNER });
    const cards: unknown[] = [];
    const read: RecordReader = async (kind, runKey, _chain, card) => { cards.push(card); return kind === 'workflow-run' && runKey === pointer.runKey ? record('RECONCILED') : null; };
    const { proven, unreadable } = await proveCompletions([pointer], s.workflow, sequence, read);
    expect(unreadable).toBe(false);
    expect(proven).toEqual([{ ...pointer, owner: OWNER, allocations: [] }]);
    // The reader is asked about exactly that card (its own one-step projection), which the server proves the run against.
    expect(cards).toEqual([sequence.steps[0]!.projection]);
    // The executed card is never offered again: the sequence resumes at the next step.
    expect(validCompletions(sequence, s.workflow, proven)).toHaveLength(1);
    // Never trusted blindly: a run that is not complete, a delivery other than the pointer's, another card, or an unreadable record restore nothing.
    const prove = async (value: unknown) => (await proveCompletions([pointer], s.workflow, sequence, async () => value));
    expect((await prove(record('RUNNING'))).proven).toEqual([]);
    expect((await prove(record('RECONCILED', '99'))).proven).toEqual([]);
    expect((await prove(record('RECONCILED', '31000000000000000', 'node-999'))).proven).toEqual([]);
    expect(await prove(null)).toEqual({ proven: [], unreadable: true });
    expect(completedByRecord('workflow-run', record('RECONCILED'), s.workflow.workflowId, swapNode.nodeId)).toBe(true);
    expect(ownerByRecord('workflow-run', record('RECONCILED'))).toBe(OWNER);
  });
});

/**
 * V2-QA-019: a partly executed workflow reopened from PostgreSQL (a saved plan's jsonb column reorders object keys) kept its executed swap's
 * pointer, recorded with the step's key order in this session; compared as text, the completed swap no longer matched, the history ended and the
 * swap became the current step again — offered for execution a second time. The step key is now compared by content.
 */
describe('V2-QA-019 a restored workflow keeps its completed steps', () => {
  const jsonb = <T,>(value: T): T => (Array.isArray(value) ? value.map(item => jsonb(item)) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)).map(key => [key, jsonb((value as Record<string, unknown>)[key])])) : value) as T;
  it('proves and keeps the executed swap after the reopen, resumes at the Supply, and still ends the history for a really edited swap', async () => {
    const { s, swapNode } = composed();
    const reopened = jsonb(s.workflow), reopenedSequence = workflowSequence(reopened, candidate => lintWorkflow(candidate, s.context))!;
    // The reproduction: the reopened swap's own key differs as text from the pointer recorded before the reopen.
    expect(stepNodeKey(reopened.nodes.find(node => node.nodeId === swapNode.nodeId)!)).not.toBe(stepNodeKey(swapNode));
    const stored: StoredCompletion[] = [{ nodeId: swapNode.nodeId, node: stepNodeKey(swapNode), kind: 'public', runKey: 'exec-0001', received: '31000000000000000' }];
    const { proven, unreadable } = await proveCompletions(stored, reopened, reopenedSequence, async () => swapRecord(s.workflow.workflowId, swapNode.nodeId));
    expect([proven.length, unreadable]).toEqual([1, false]);
    // The swap stays completed: the sequence resumes at the Supply and never offers the swap again.
    expect(validCompletions(reopenedSequence, reopened, proven)).toHaveLength(1);
    expect(sequenceCursor(reopenedSequence, validCompletions(reopenedSequence, reopened, proven))).toMatchObject({ cursor: 1, finished: false });
    // A record made on the reopened workflow matches the step as authored here too (either key order).
    expect(sameStepNode(stepNodeKey(reopened.nodes.find(node => node.nodeId === swapNode.nodeId)!), swapNode)).toBe(true);
    // An executed step that was really edited is a new action: its history ends, exactly as before.
    const edited = { ...reopened, nodes: reopened.nodes.map(node => node.nodeId === swapNode.nodeId
      ? { ...node, inputs: node.inputs.map(input => input.name === 'amount-in' && input.kind === 'QUANTITY' ? { ...input, value: { ...input.value, amount: '1' } } : input) } : node) };
    expect(validCompletions(reopenedSequence, edited, proven)).toEqual([]);
    expect(sameStepKeys('{"a":1,"b":[1,2]}', '{"b":[1,2],"a":1}')).toBe(true);
    expect(sameStepKeys('{"a":[1,2]}', '{"a":[2,1]}')).toBe(false);
    expect(sameStepKeys('not json', '{}')).toBe(false);
  });
});

describe('BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P02): the pointers of a sequence whose current step is running', () => {
  const pointer = (index: number, runKey: string, kind = 'universal'): StoredCompletion => ({ nodeId: `node-00${index}`, node: `{"n":${index}}`, kind, runKey, received: null });
  const one = pointer(1, 'run-0001'), two = pointer(2, 'run-0002'), three = pointer(3, 'run-0003');
  it('keeps the running step after the completed ones, and never one that follows another history', () => {
    expect(followedPointers([one], [one], two, true)).toEqual([one, two]);
    expect(followedPointers([one, two], [one], two, true)).toBeNull();
    expect(keptPointers([one, two], [one])).toEqual([one, two]);
    expect(keptPointers([one, two, three], [one, two])).toEqual([one, two, three]);
    expect(keptPointers([three, two], [one])).toEqual([one]);
  });
  it('drops it only when that very run ended without completing', () => {
    expect(followedPointers([one, two], [one], two, false)).toEqual([one]);
    expect(followedPointers([one, two], [one], pointer(2, 'run-0009'), false)).toBeNull();
    expect(followedPointers([one], [one], pointer(2, 'run-0002', 'fork-swap'), true)).toBeNull();
  });
  it('a record is open only when a request of it may have reached the network', () => {
    for (const state of ['SUBMITTING', 'PENDING', 'CONFIRMED', 'SUBMISSION_RESULT_UNKNOWN']) expect(openRecord({ verdict: 'PENDING', attempts: [{ state }] }), state).toBe(true);
    for (const state of ['PREPARED', 'CANCELLED', 'NOT_SUBMITTED']) expect(openRecord({ verdict: 'PENDING', attempt: { state } }), state).toBe(false);
    // P03 of BUILD-FLOFI-PRODUCT-RELIABILITY-004: a later step's account never hides a request that was made, or how it ended; a simulation alone is held.
    for (const verdict of ['RECONCILED', 'REFUNDED', 'FAILED', 'DIVERGENT']) expect(requestedRecord({ verdict, attempts: [] }), verdict).toBe(true);
    for (const state of ['PENDING', 'SUBMISSION_RESULT_UNKNOWN', 'CONFIRMED', 'REJECTED']) expect(requestedRecord({ verdict: 'PENDING', attempts: [{ state }] }), state).toBe(true);
    expect(requestedRecord({ verdict: 'PENDING', attempt: { state: 'SUBMITTED' } })).toBe(true); expect(requestedRecord({ outcome: null, attempts: [], gasless: [{ state: 'SUBMITTED' }] })).toBe(true); expect(requestedRecord({ outcome: 'SETTLED', attempts: [] })).toBe(true);
    for (const simulated of [null, { verdict: 'PENDING', attempts: [] }, { verdict: 'PENDING', attempt: null }, { outcome: null, attempts: [], gasless: [] }]) expect(requestedRecord(simulated)).toBe(false);
    expect(openRecord({ verdict: 'RECONCILED', attempts: [{ state: 'CONFIRMED' }] })).toBe(false); expect(openRecord({ verdict: 'PENDING', attempts: [] })).toBe(false);
  });
});
describe('BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001: what ran, and who pays', () => {
  it('an approval alone, a declined request or one that was only prepared is not a step that ran; a swap waiting for its outcome is', () => {
    const swap = (state: string, step = 'swap', more = {}) => ({ outcome: null, divergence: null, attempts: [{ step: 'approval', state: 'CONFIRMED' }, { step, state }], ...more });
    expect(['PENDING', 'HASH', 'UNKNOWN', 'CONFIRMED'].map(state => openRecord(swap(state)))).toEqual([true, true, true, true]);
    expect([swap('CONFIRMED', 'approval'), swap('REJECTED'), swap('PREPARED'), swap('PENDING', 'swap', { outcome: {} }), { outcome: null, attempts: [] }].map(openRecord)).toEqual([false, false, false, false, false]);
    expect(['APPROVAL', 'APPROVE_TOKEN0'].map(step => openRecord({ verdict: 'PENDING', attempts: [{ step, state: 'CONFIRMED' }] }))).toEqual([false, false]);
    expect(openRecord({ verdict: 'PENDING', attempts: [{ step: 'DEPOSIT', state: 'CONFIRMED' }] })).toBe(true);
  });
  it('a cross-chain order is paid by the wallet it was prepared for, not by who receives it', () => {
    const order = { owner: 'payer-wallet', review: { recipient: '0x' + 'ab'.repeat(20), route: { sourceChain: 'solana:mainnet', destinationChain: 'eip155:42161' } } };
    expect(payerByRecord('universal', order)).toBe('payer-wallet'); expect(ownerByRecord('universal', order)).toBe('0x' + 'ab'.repeat(20)); expect(payerByRecord('universal', null)).toBeNull();
    expect(payerByRecord('solana-transfer', { review: { owner: 'sender' } })).toBe('sender');
  });
});

describe('KAN-126: what proves that nothing of a step was sent', () => {
  const workflow = { workflowId: 'w', nodes: [{ nodeId: 'n' }] }, run = (attempts: unknown, extra: object = {}) => ({ verdict: 'PENDING', review: { workflow }, attempts, ...extra });
  const says = (record: unknown, kind = 'universal') => releasedByRecord(kind, record, 'w', 'n');
  it('is its own record, with every request ended before a chain or undone by one; a confirmed approval moves nothing', () => {
    expect(says(run([]))).toBe(true);
    for (const state of ['CANCELLED', 'NOT_SUBMITTED', 'EXPIRED', 'REVERTED']) expect([state, says(run([{ step: 'APPROVE', state: 'CONFIRMED' }, { step: 'DEPOSIT', state }]))]).toEqual([state, true]);
  });
  it.each(['universal', 'router'])('only a verified full return of the actual debit can release a %s bridge', kind => {
    const chainId = 'eip155:8453', debit = '900719925474099312345', inputToken = { chainId, address: USDC, kind: 'TOKEN' };
    const source = { transactionHash: 'deposit', chainId, ownerDebit: debit, inputAmount: debit, depositor: OWNER, safe: true, final: true };
    const route = { sourceChain: chainId, inputToken, inputAmount: debit, depositor: OWNER, refundAddress: OWNER };
    const refund = { amount: debit, recipient: OWNER, transactionHash: 'refund', ...kind === 'universal' ? { chainId, token: USDC } : {} };
    const record = { verdict: 'REFUNDED', phase: 'REFUNDED', source, destination: null, owner: OWNER, review: { workflow, route }, refund };
    expect(bridgeRefundState(kind, record)).toBe(kind === 'router' ? 'UNKNOWN' : 'FULL');
    expect(says(record, kind)).toBe(kind === 'universal');
    expect(bridgeRefundState('router', run([], { error: 'ROUTER_FILL_DEADLINE_PASSED_REFUND_EXPECTED' }))).toBe('PENDING');
    expect(bridgeRefundState(kind, { ...record, refund: { ...refund, amount: String(BigInt(debit) - 1n) } })).toBe('PARTIAL');
    for (const patch of [{ amount: '1' }, { amount: '0' }, { amount: '1e5' }, { amount: String(BigInt(debit) + 1n) },
      { recipient: 'other' }, { token: 'native' }, { transactionHash: '' }, { chainId: 'eip155:42161' }])
      expect(says({ ...record, refund: { ...refund, ...patch } }, kind)).toBe(false);
    expect(bridgeRefundState(kind, { ...record, source: null })).toBe('UNKNOWN');
    expect(says({ ...record, source: { ...source, safe: false, final: false } }, kind)).toBe(false);
    expect(says({ ...record, source: { ...source, ownerDebit: '1' } }, kind)).toBe(false);
    const pending = run([], { lastHint: { status: 'REFUNDED' } });
    expect(bridgeRefundState(kind, pending)).toBe('PENDING');
    expect(says(pending, kind)).toBe(false);
  });
  it('is a bridge proven refunded, and a Solana transaction the chain proved expired or failed whole, as their services record them', () => {
    const refunded = (chainId: string) => run([{ step: 'DEPOSIT', state: 'CONFIRMED' }], { verdict: 'REFUNDED', review: { workflow, route: { sourceChain: 'eip155:8453' } }, refund: { chainId } });
    expect(says(refunded('eip155:8453'))).toBe(false); expect(says(refunded('eip155:8453'), 'supply')).toBe(false);
    // Paid back on the other network: the step's own funds are not where it spends them from.
    expect(says(refunded('eip155:42161'))).toBe(false); expect(says({ ...refunded(''), refund: { amount: '1' } })).toBe(false); expect(says({ ...refunded(''), refund: { amount: '1' } }, 'router')).toBe(false);
    expect(says(run([{ step: 'DEPOSIT', state: 'NOT_FOUND', note: 'ROUTER_SUBMISSION_EXPIRED_NOT_EXECUTED' }], { verdict: 'FAILED' }), 'router')).toBe(true);
    expect(says(run([{ step: 'DEPOSIT', state: 'NOT_FOUND', note: 'UNIVERSAL_TRANSACTION_EXPIRED_NOT_EXECUTED' }]))).toBe(true);
    const one = (state: string, verdict: string) => ({ verdict, review: { workflow }, attempt: { state } });
    for (const kind of ['solana-swap', 'solana-transfer']) {
      for (const state of ['EXPIRED', 'NOT_FOUND']) expect(says(one(state, 'NOT_EXECUTED'), kind)).toBe(true);
      expect(says(one('REVERTED', 'DIVERGENT'), kind)).toBe(true);
      expect(says(one('RECONCILIATION_REQUIRED', 'DIVERGENT'), kind)).toBe(false); expect(says(one('NOT_FOUND', 'PENDING'), kind)).toBe(false);
    }
    expect(says(one('NOT_FOUND', 'NOT_EXECUTED'))).toBe(false);
  });
  it('is not a refusal the wallet reported, nor a relayed transaction that reverted', () => {
    for (const note of ['UNIVERSAL_REJECTED', 'ROUTER_WALLET_UNAUTHORIZED', 'ROUTER_WALLET_METHOD_UNSUPPORTED']) expect(says(run([{ step: 'DEPOSIT', state: 'CANCELLED', note }]))).toBe(false);
    for (const note of ['UNIVERSAL_WALLET_NOT_SUBMITTED', 'ROUTER_REVIEW_EXPIRED']) expect(says(run([{ step: 'DEPOSIT', state: 'CANCELLED', note }]))).toBe(true);
    // A Solana wallet that gave no signed bytes left nothing that could be sent.
    expect(says(run([{ step: 'DEPOSIT', state: 'CANCELLED', note: 'UNIVERSAL_REJECTED', ecosystem: 'SOLANA' }]))).toBe(true);
    expect(says(run([{ step: 'DEPOSIT', state: 'REVERTED', receipt: { submissionKind: 'DELEGATED_SINGLE' } }]))).toBe(false); expect(says(run([{ step: 'DEPOSIT', state: 'REVERTED', receipt: { submissionKind: 'DIRECT' } }]))).toBe(true);
  });
  it('is never a request that may have left, an unknown result, a divergence, a finished run, another step, or a record nobody read', () => {
    for (const state of ['PREPARED', 'SUBMITTING', 'PENDING', 'SUBMISSION_RESULT_UNKNOWN', 'NOT_FOUND', 'REJECTED', 'CONFIRMED', undefined]) expect([state, says(run([{ step: 'DEPOSIT', state }]))]).toEqual([state, false]);
    for (const verdict of ['RECONCILED', 'DIVERGENT', undefined]) expect(says(run([], { verdict }))).toBe(false);
    expect(says(run([], { divergence: { code: 'X' } }))).toBe(false);
    expect(says(run(undefined))).toBe(false); expect(says(run([null]))).toBe(false);
    for (const record of [null, undefined, {}, { verdict: 'PENDING', attempts: [] }]) expect(says(record)).toBe(false);
    expect(releasedByRecord('universal', run([]), 'other', 'n')).toBe(false); expect(releasedByRecord('universal', run([]), 'w', 'other')).toBe(false);
    // A grouped run and a pool say how they ended by their own runtime.
    expect(says(run([]), 'workflow-run')).toBe(false); expect(says(run([]), 'uniswap-pool')).toBe(false);
  });
});

describe('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge that delivered while it still settles', () => {
  const RUN = 'xuni-' + 'b'.repeat(32), NEXT = 'xuni-' + 'c'.repeat(32), LAST = 'xuni-' + 'd'.repeat(32), AT = new Date().toISOString();
  function plan() {
    const s = new CopilotSession(); s.walletChainId = 'eip155:1';
    s.say('bridge 10 USDC from Ethereum to Base, supply up to 9.9 USDC on Aave on Base, then withdraw 5 USDC', intent.composition([
      act.bridge({ sourceNetwork: 'ETHEREUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '10', routing: 'BEST' }),
      act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount: '9.9' }), act.lending('WITHDRAW', { network: 'BASE', asset: 'USDC', amount: '5' })]));
    s.apply();
    const sequence = workflowSequence(s.workflow, candidate => lintWorkflow(candidate, s.context))!, node = (index: number) => s.workflow.nodes.find(item => item.nodeId === sequence.steps[index]!.nodeId)!;
    const record = (level: string | null, others: string | null = '0', extra: Record<string, unknown> = {}) => ({ format: 'flofi.universal-bridge-run.v1', verdict: 'PENDING', owner: OWNER, attempts: [{ step: 'DEPOSIT', state: 'CONFIRMED' }],
      workflow: { workflowId: s.workflow.workflowId, nodes: [{ nodeId: node(0).nodeId }] }, received: '9800000', source: { final: false },
      destination: { chainId: 'eip155:8453', token: USDC, recipient: OWNER, orderBound: true, orderProof: 'RELAY_EVM_TOKEN_V1', amount: '9800000', final: false }, ...level ? { credit: { level, others, at: AT } } : {},
      review: { recipient: OWNER, route: { sourceChain: 'eip155:1', destinationChain: 'eip155:8453', outputToken: { chainId: 'eip155:8453', kind: 'TOKEN', address: USDC, decimals: 6 } } }, ...extra });
    const done = (index: number) => ({ format: 'flofi.universal-bridge-run.v1', verdict: 'RECONCILED', owner: OWNER, received: null, workflow: { workflowId: s.workflow.workflowId, nodes: [{ nodeId: node(index).nodeId }] } });
    const pointers = [RUN, NEXT, LAST].map((runKey, index): StoredCompletion => ({ nodeId: node(index).nodeId, node: stepNodeKey(node(index)), kind: 'universal', runKey, received: null }));
    const prove = (records: readonly unknown[]) => proveCompletions(pointers.slice(0, records.length), s.workflow, sequence, async (_kind, runKey) => records[[RUN, NEXT, LAST].indexOf(runKey)]);
    return { s, sequence, record, done, prove };
  }
  it('hands over for exactly what the next step takes, and not while the wallet could pay it without the delivery', () => {
    const { sequence, record } = plan(), at = (value: unknown, index = 0) => settlingHandover('universal', value, sequence, index, []);
    expect(at(record('CONFIRMED', '0'))).toEqual({ received: '9800000', settling: { level: 'CONFIRMED', others: '0', at: AT } });
    expect(at(record('CONFIRMED', '9800000'))).toBeNull();
    expect(at(record('CONFIRMED', null))).toBeNull();
    expect(at(record('POSTED', '9800000'))).toMatchObject({ received: '9800000' });
    for (const value of [record(null), record('LOST'), record('POSTED', '0', { verdict: 'DIVERGENT' }), record('POSTED', '0', { refund: { amount: '1' } }), null]) expect(at(value)).toBeNull();
    // Another runtime's record says nothing of a delivery, and the last step hands over to nobody.
    expect(settlingHandover('public', record('POSTED'), sequence, 0, [])).toBeNull();
    expect(settlingHandover('universal', record('POSTED'), { steps: sequence.steps.slice(0, 1) }, 0, [])).toBeNull();
  });
  it('after a reload goes on where it was: the bridge is settling, never completed, and the next step runs on what it delivered', async () => {
    const { s, sequence, record, prove } = plan(), { proven, unreadable } = await prove([record('CONFIRMED')]);
    expect(unreadable).toBe(false);
    expect(proven).toMatchObject([{ runKey: RUN, received: '9800000', owner: OWNER, settling: { level: 'CONFIRMED' } }]);
    expect(stepRuntimeWorkflow(sequence.steps[1]!, proven, s.context).bound).toBe('9800000');
    // The same bridge once the network took its delivery back, or before it had one: withheld, and never offered again.
    for (const level of ['LOST', null]) expect(await prove([record(level)])).toMatchObject({ proven: [], unreadable: true, open: true });
  });
  it('a later step counts only once the bridge allows any step, and the last one only once the bridge reconciled', async () => {
    const { record, done, prove } = plan(), of = async (records: readonly unknown[]) => { const { proven, unreadable, open } = await prove(records); return [proven.length, unreadable, open]; };
    expect(await of([record('CONFIRMED'), done(1)])).toEqual([1, true, true]);
    expect(await of([record('POSTED'), done(1)])).toEqual([2, false, undefined]);
    expect(await of([record('FINAL'), done(1), done(2)])).toEqual([2, true, true]);
    const proof = record(null);
    expect(await of([{ ...proof, verdict: 'RECONCILED', destination: { ...proof.destination, final: true } }, done(1), done(2)])).toEqual([3, false, undefined]);
  });
});
