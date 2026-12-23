// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MASTER-003 P06: one Review for a token approval and the swap right after it, on the networks whose Review binds the owner's exact request (Arbitrum One and
 * Ethereum). MOCKED only: the in-memory chain plays the network and the "wallet" applies the exact reviewed request. No key, no public RPC, nothing sent.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogAsset, parseArbitrumTokenList, parseEthereumTokenList, UNISWAP_V3_ARBITRUM, UNISWAP_V3_ETHEREUM, type AssetCatalog } from '@defi-workflow-engine/action-registry';
import { createCatalogSwapNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { integratedFeePlan } from '../platform-fee/integrated';
import { ARBITRUM_MAINNET_SWAP, ETHEREUM_MAINNET_SWAP, plannedSwapRequests, reviewContinuesToSwap, reviewedSwapRequest, swapWalletRequestMatches } from '../domain/public-testnet-swap';
import { resolveManagedSigning } from './managed-signing';
import { createDurablePublicTestnetService, createPublicTestnetService, onchainSwapDeadline, type PublicRun, type Rpc, type SwapOwnerReview } from './public-testnet-service';
import { createRobinhoodMockChain, mockCatalogRuntime } from './robinhood-mainnet.test-harness';
import { FLOWS } from '../../backend/flows';

const T0 = Date.parse('2026-12-01T12:00:00Z'), GROSS = 10_000_000n;
const owner = '0x1111111111111111111111111111111111111111', other = '0x3333333333333333333333333333333333333333';
const TREASURY = '0x52908400098527886E0F7030069857D2E4169EE7', META_MASK = '0x63c0c19a282a1b52b07dd5a65b58948a07dae32b';
const FEE_ENV = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'flofi-finance/2026-11',
  FLOFI_PLATFORM_FEE_TREASURY_EVM: TREASURY, FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' } as Record<string, string | undefined>;
/** A saved run as its file holds it, for the tests that alter it. */
type Stored = { workflow: unknown; quote: Record<string, unknown> & { ownerReview: { deadline: number; next: { transaction: { data: string; to: string; nonce: string; maxFeePerGas: string } } } } };
const word = (value: bigint) => value.toString(16).padStart(64, '0');
const fixture = (name: string) => readFileSync(new URL(`../../../../packages/action-registry/test/fixtures/${name}-token-list-fixture.json`, import.meta.url), 'utf8');

describe.each([
  { name: 'Arbitrum One', UNI: UNISWAP_V3_ARBITRUM, P: ARBITRUM_MAINNET_SWAP, parse: parseArbitrumTokenList, list: 'arbitrum', prefix: 'ars', flow: 'arbitrum-swap', posting: 9_000n },
  { name: 'Ethereum', UNI: UNISWAP_V3_ETHEREUM, P: ETHEREUM_MAINNET_SWAP, parse: parseEthereumTokenList, list: 'ethereum', prefix: 'ets', flow: 'ethereum-swap', posting: 0n },
] as const)('$name: one Review for the approval and its swap', ({ UNI, P, parse, list, prefix, flow, posting }) => {
  let now = T0, catalog: AssetCatalog, chain: ReturnType<typeof createRobinhoodMockChain>;
  const dirs: string[] = [], dir = () => { const d = mkdtempSync(join(tmpdir(), 'flofi-one-review-')); dirs.push(d); return d; };
  const side = (symbol: string) => { const a = catalogAsset(catalog, { symbol })!; return { chain: P.chainRef, address: a.address!, decimals: a.decimals, officialId: null }; };
  const swap = (amount = GROSS.toString(), slippageBps = 50): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, resourceEdges: [],
    nodes: [createCatalogSwapNode('node-002', { chain: P.chainRef, amount, slippageBps, input: side('USDC'), output: side('WETH') })] });
  const service = (path = dir(), options: { rpc?: Rpc; fee?: () => Record<string, string | undefined> } = {}) => createPublicTestnetService({ rpc: async () => { throw Error('NO_FALLBACK'); },
    rpcs: { [P.chainRef]: options.rpc ?? chain.rpc }, idPrefix: prefix, journalDir: path, now: () => new Date(now), catalog: mockCatalogRuntime(catalog, true),
    ...options.fee ? { feePlan: async (w: SemanticWorkflow) => integratedFeePlan(options.fee!(), w as never, { supported: true, now }) } : {} });
  type Service = ReturnType<typeof service>;
  const pool = (rate: bigint, liquidity = 10n ** 20n, fee: 500 | 3000 = 500) => chain.addPool(UNI.usdc, UNI.weth, { fee, liquidity, rate: { [UNI.usdc]: rate, [UNI.weth]: 2_500_000n } });
  const allowanceKey = `${UNI.usdc}:${owner}:${UNI.router}`;
  /** The Review is accepted, the approval sent under it, mined and read back: the swap is next. */
  async function approved(s: Service, workflow = swap()) {
    const run = await s.prepare(workflow, owner), id = run.quote.executionId;
    s.review(id, run.quote.manifestHash);
    const approval = await s.begin(id, owner);
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(approval.tx) });
    return { id, run, approval, after: await s.observe(id) };
  }
  /** FloFi Wallet's server gate for `tx` on `run`: the action it would sign, or why it refuses. */
  async function gate(run: PublicRun, tx: Record<string, string | undefined>, at = now) {
    const result = await resolveManagedSigning({ flow, runId: run.quote.executionId }, { ecosystem: 'evm', tx: { from: tx.from!, to: tx.to!, data: tx.data!, value: BigInt(tx.value!), gas: BigInt(tx.gas!),
      chainId: BigInt(tx.chainId!), nonce: BigInt(tx.nonce!), maxFeePerGas: BigInt(tx.maxFeePerGas!), maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas!) } },
    { load: async () => structuredClone(run), managed: (_ecosystem, address) => address === owner, now: () => at });
    return result.ok ? `${result.value.attempt.split(':')[1]} ${result.value.summary.action}` : result.code;
  }
  beforeEach(() => {
    now = T0; catalog = parse(fixture(list), new Date(now).toISOString());
    chain = createRobinhoodMockChain(catalog, { now: () => now });
    chain.fundNative(owner, 10n ** 18n); chain.fund(UNI.usdc, owner, 1_000_000_000n);
    pool(4n * 10n ** 26n);
    chain.state.postingGas = posting; chain.state.simulatedGas = [{ used: 46_000n, most: 47_000n }, { used: 130_000n, most: 151_000n }];
  });
  afterEach(() => { vi.unstubAllGlobals(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it('binds the exact swap right after the approval, and both network fees, before anything is signed', async () => {
    const { quote } = await service().prepare(swap(), owner), review = quote.ownerReview!, next = review.next!;
    expect(review).toMatchObject({ step: 'approval', nonce: '0', deadline: onchainSwapDeadline(quote.expiresAt) });
    // The next nonce, the same account, network, fees per gas; the router's deadline multicall with this Review's own deadline, recipient, amount and minimum.
    expect(next.transaction).toMatchObject({ from: owner, to: UNI.router, value: '0x0', chainId: P.chainHex, nonce: '0x1', maxFeePerGas: review.transaction.maxFeePerGas,
      maxPriorityFeePerGas: review.transaction.maxPriorityFeePerGas });
    expect(next.transaction.data).toMatch(/^0x5ae401dc/);
    expect(next.transaction.data.slice(10, 74)).toBe(word(BigInt(review.deadline)));
    expect(next.transaction.data).toContain(word(BigInt(owner)) + word(GROSS) + word(BigInt(quote.minimumOut)));
    // The gas it needs before refunds (with Nitro's posting gas) and the margin every request carries; the ceiling is that limit at the same maximum fee.
    expect(next.gasEstimate).toBe((151_000n + posting).toString());
    expect(BigInt(next.transaction.gas)).toBe(((151_000n + posting) * 150n + 99n) / 100n);
    expect(next.feeBudgetWei).toBe((BigInt(next.transaction.gas) * BigInt(review.maxFeePerGas)).toString());
    expect(plannedSwapRequests({ quote, attempts: [] })).toEqual(['approval', 'swap']);
  });
  it('the swap is begun under the accepted Review, byte for byte, with nothing re-reviewed or extended, and both requests reconcile', async () => {
    const s = service(), { id, run, approval, after } = await approved(s);
    expect(approval.tx).toEqual(run.quote.ownerReview!.transaction);
    expect(reviewContinuesToSwap(after)).toBe(true);
    now += 20_000;
    const begun = await s.begin(id, owner), saved = s.load(id);
    expect(begun.tx).toEqual(run.quote.ownerReview!.next!.transaction);
    expect(begun.attempt).toMatchObject({ step: 'swap', state: 'PREPARED', manifestHash: run.quote.manifestHash, authorizedInput: GROSS.toString(), authorizedMinimumOutput: run.quote.minimumOut });
    expect(saved.quote).toEqual(run.quote); expect(saved.reviewedManifestHash).toBe(run.quote.manifestHash);
    // The page asks the wallet only for that same request.
    expect(swapWalletRequestMatches(run.quote, 'swap', begun.tx, P, owner)).toBe(true);
    for (const patch of [{ nonce: '0x2' }, { data: begun.tx.data.replace(owner.slice(2), other.slice(2)) }, { gas: '0x1' }, { maxFeePerGas: '0x1' }, { nonce: undefined }])
      expect(swapWalletRequestMatches(run.quote, 'swap', { ...begun.tx, ...patch } as never, P, owner)).toBe(false);
    s.report(id, begun.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(begun.tx) });
    const done = await s.observe(id);
    expect(done).toMatchObject({ outcome: { inputSpent: GROSS.toString(), evidence: { outcome: 'RECONCILED' } }, attempts: [{ step: 'approval', state: 'CONFIRMED' }, { step: 'swap', state: 'CONFIRMED' }] });
    expect(BigInt(done.outcome!.gasCostWei)).toBe(done.attempts.reduce((sum, a) => sum + BigInt(a.receipt!.gasCostWei), 0n));
    await expect(s.begin(id, owner)).rejects.toThrow('ATTEMPT_ALREADY_ACTIVE');
  });
  it('a price move inside the reviewed bounds keeps the Review; the swap still carries its minimum', async () => {
    const s = service(), { id, run } = await approved(s);
    pool(399n * 10n ** 24n); chain.state.gasPrice += 1n;
    expect((await s.begin(id, owner)).tx).toEqual(run.quote.ownerReview!.next!.transaction);
  });

  // Everything that must still ask for a new Review: nothing is prepared, and the accepted one is no longer valid.
  it.each<[string, (id: string) => void, string]>([
    ['the price fell below the reviewed minimum', () => { pool(39n * 10n ** 25n); }, 'QUOTE_CHANGED_REVIEW_REQUIRED'],
    ['the price rose past half the slippage band', () => { pool(5n * 10n ** 26n); }, 'QUOTE_CHANGED_REVIEW_REQUIRED'],
    ['the reviewed route no longer quotes (another tier does)', () => { pool(4n * 10n ** 26n, 0n); pool(4n * 10n ** 26n, 10n ** 20n, 3000); }, 'QUOTE_CHANGED_REVIEW_REQUIRED'],
    ['the gas price passed the reviewed fee ceiling', () => { chain.state.gasPrice *= 3n; }, 'OWNER_STATE_CHANGED_REVIEW_REQUIRED'],
    ['the swap now needs more gas than the reviewed limit', () => { chain.state.gasUsed = 400_000n; }, 'OWNER_STATE_CHANGED_REVIEW_REQUIRED'],
    ['the Review expired', () => { now += 61_000; }, 'QUOTE_EXPIRED_REVIEW_REQUIRED'],
    ['too little of the Review is left to sign in', () => { now += 46_000; }, 'QUOTE_EXPIRED_REVIEW_REQUIRED'],
    ['another transaction of the wallet took the reviewed nonce', () => { chain.apply({ from: owner, to: other, data: '0x', value: '0x1' }); }, 'OWNER_STATE_CHANGED_REVIEW_REQUIRED'],
    ['another transaction waits at the reviewed nonce', () => { chain.queue({ from: owner, to: other, data: '0x', value: '0x1' }); }, 'OWNER_STATE_CHANGED_REVIEW_REQUIRED'],
    ['the allowance was removed', () => { chain.state.allowances.set(allowanceKey, 0n); }, 'OWNER_STATE_CHANGED_REVIEW_REQUIRED'],
    ['the allowance is larger than the approved one', () => { chain.state.allowances.set(allowanceKey, GROSS + 1n); }, 'OWNER_STATE_CHANGED_REVIEW_REQUIRED'],
    ['the account was upgraded in the meantime', () => { chain.state.codeOverride.set(owner, '0xef0100' + META_MASK.slice(2)); }, 'OWNER_STATE_CHANGED_REVIEW_REQUIRED'],
    ['the wallet no longer has the ETH the reviewed swap may cost', () => { chain.state.native.set(owner, 1n); }, 'INSUFFICIENT_GAS_FUNDS'],
    ['the wallet no longer has the input', () => { chain.state.balances.set(`${UNI.usdc}:${owner}`, 1n); }, 'INSUFFICIENT_INPUT'],
  ])('needs a new Review when %s', async (_name, change, code) => {
    const s = service(), { id, run } = await approved(s);
    change(id);
    await expect(s.begin(id, owner)).rejects.toThrow(code);
    const saved = s.load(id);
    expect(saved.reviewedManifestHash).toBeNull(); expect(saved.attempts).toHaveLength(1);
    expect(reviewContinuesToSwap(saved)).toBe(false);
    // What the page now offers is a Review to accept: without it nothing starts, and accepting the old one is refused where a new quote replaced it.
    await expect(s.begin(id, owner)).rejects.toThrow('REVIEW_REQUIRED');
    if (saved.quote.manifestHash !== run.quote.manifestHash) expect(() => s.review(id, run.quote.manifestHash)).toThrow('REVIEW_EXPIRED');
  });
  it('the new Review after a change is the swap alone: its own nonce, minimum, expiry and fee, accepted before it is signed', async () => {
    const s = service(), { id, run } = await approved(s);
    pool(39n * 10n ** 25n); now += 5_000;
    await expect(s.begin(id, owner)).rejects.toThrow('QUOTE_CHANGED_REVIEW_REQUIRED');
    const fresh = s.load(id);
    expect(fresh.quote.ownerReview).toMatchObject({ step: 'swap', nonce: '1', allowance: GROSS.toString() }); expect(fresh.quote.ownerReview).not.toHaveProperty('next');
    expect(BigInt(fresh.quote.minimumOut)).toBeLessThan(BigInt(run.quote.minimumOut));
    s.review(id, fresh.quote.manifestHash);
    expect((await s.begin(id, owner)).tx).toEqual(fresh.quote.ownerReview!.transaction);
  });
  it('a change only the last check sees also leaves the swap’s own new Review', async () => {
    const path = dir(), s = service(path), { id, run } = await approved(s), rpc = chain.rpc;
    // The wallet sends something else after the exact swap was checked again and before it would be handed out.
    const late = service(path, { rpc: async (method, params) => { const answer = await rpc(method, params); if (method === 'eth_estimateGas' && params.length === 1) chain.state.nonces.set(owner, 2); return answer; } });
    await expect(late.begin(id, owner)).rejects.toThrow('OWNER_STATE_CHANGED_REVIEW_REQUIRED');
    expect(s.load(id)).toMatchObject({ reviewedManifestHash: null, attempts: [{ step: 'approval' }], quote: { ownerReview: { step: 'swap', nonce: '2' } } });
    expect(() => s.review(id, run.quote.manifestHash)).toThrow('REVIEW_EXPIRED');
  });
  it('another account never continues it, and the Review of the owner stays', async () => {
    const s = service(), { id, run } = await approved(s);
    await expect(s.begin(id, other)).rejects.toThrow('OWNER_REVIEW_MISMATCH');
    expect(s.load(id)).toMatchObject({ reviewedManifestHash: run.quote.manifestHash, attempts: [{ step: 'approval' }] });
  });
  it('another amount, slippage or FloFi fee is another Review', async () => {
    let env = { ...FEE_ENV };
    const s = service(dir(), { fee: () => env }), { id, run } = await approved(s), gross = GROSS.toString();
    // The fee leg is inside the reviewed swap and the approval covers the whole debit.
    expect(run.quote.platformFee).toMatchObject({ treasury: TREASURY.toLowerCase() });
    expect(run.quote.ownerReview!.next!.transaction.data).toContain(TREASURY.toLowerCase().slice(2));
    expect(reviewedSwapRequest(s.load(id))).toMatchObject({ step: 'swap', allowance: gross });
    env = { ...env, FLOFI_PLATFORM_FEE_TREASURY_EVM: '0x8617E340B3D01FA5F11F306F4090FD50E238070D' };
    await expect(s.begin(id, owner)).rejects.toThrow('QUOTE_CHANGED_REVIEW_REQUIRED');
    expect(s.load(id)).toMatchObject({ reviewedManifestHash: null, attempts: [{ step: 'approval' }] });
    // The amount and the slippage belong to the workflow: a changed one is another run, whose Review nobody accepted.
    const plain = service(), first = await approved(plain);
    for (const changed of [swap('9000000'), swap(gross, 100)]) {
      const run2 = await plain.prepare(changed, owner);
      expect(run2.quote.manifestHash).not.toBe(first.run.quote.manifestHash);
      await expect(plain.begin(run2.quote.executionId, owner)).rejects.toThrow('REVIEW_REQUIRED');
    }
  });
  it.each<[string, (run: Stored) => void, RegExp]>([
    ['the amount', run => { run.quote.amountIn = '20000000'; }, /QUOTE_BINDING_INVALID/], ['the slippage', run => { run.quote.slippageBps = 500; }, /QUOTE_BINDING_INVALID/],
    ['the minimum', run => { run.quote.minimumOut = '1'; }, /QUOTE_BINDING_INVALID/], ['the expiry', run => { run.quote.expiresAt = new Date(T0 + 600_000).toISOString(); }, /QUOTE_BINDING_INVALID/],
    ['the deadline', run => { run.quote.ownerReview.deadline += 600; }, /QUOTE_BINDING_INVALID/],
    ['the recipient in the swap', run => { run.quote.ownerReview.next.transaction.data = run.quote.ownerReview.next.transaction.data.replace(owner.slice(2), other.slice(2)); }, /QUOTE_BINDING_INVALID/],
    ['the target of the swap', run => { run.quote.ownerReview.next.transaction.to = other; }, /QUOTE_BINDING_INVALID/],
    ['the nonce of the swap', run => { run.quote.ownerReview.next.transaction.nonce = '0x5'; }, /QUOTE_BINDING_INVALID/],
    ['the fee of the swap', run => { run.quote.ownerReview.next.transaction.maxFeePerGas = '0xffffffffff'; }, /QUOTE_BINDING_INVALID/],
    ['the workflow', run => { run.workflow = swap('9000000'); }, /WORKFLOW_BINDING_REQUIRES_SIMULATION/],
  ])('a record whose Review was altered (%s) starts nothing', async (_name, alter, code) => {
    const path = dir(), s = service(path), { id } = await approved(s), file = join(path, id + '.json'), record = JSON.parse(readFileSync(file, 'utf8')) as Stored;
    alter(record); writeFileSync(file, JSON.stringify(record));
    await expect(s.begin(id, owner)).rejects.toThrow(code);
    expect(s.load(id).attempts).toHaveLength(1);
  });
  it('an approval that is pending, not read back yet, or read from a node behind it only makes the swap wait: the Review stays', async () => {
    const s = service(), run = await s.prepare(swap(), owner), id = run.quote.executionId, rpc = chain.rpc;
    s.review(id, run.quote.manifestHash);
    const approval = await s.begin(id, owner);
    await expect(s.begin(id, owner)).rejects.toThrow('ATTEMPT_ALREADY_ACTIVE');
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(approval.tx) });
    const blind = createPublicTestnetService({ rpc: rpc, rpcs: { [P.chainRef]: async (method, params) => { if (method === 'eth_getBalance') throw Error('RPC_TEMPORARILY_UNAVAILABLE'); return rpc(method, params); } },
      idPrefix: prefix, journalDir: dirs.at(-1)!, now: () => new Date(now), catalog: mockCatalogRuntime(catalog, true) });
    await expect(blind.observe(id)).rejects.toThrow('RPC_TEMPORARILY_UNAVAILABLE');
    expect(s.load(id).attempts[0]).toMatchObject({ state: 'CONFIRMED', nativeAfter: null });
    expect(reviewContinuesToSwap(s.load(id))).toBe(false);
    await expect(s.begin(id, owner)).rejects.toThrow('APPROVAL_NOT_RECONCILED');
    expect(s.load(id)).toMatchObject({ reviewedManifestHash: run.quote.manifestHash, attempts: [{ step: 'approval' }] });
    await s.observe(id);
    const mined = s.load(id).attempts[0]!.receipt!.blockNumber, behind = '0x' + (mined - 1).toString(16);
    const lagging = service(dirs.at(-1)!, { rpc: async (method, params) => rpc(method, method === 'eth_getBlockByNumber' && params[0] === 'latest' ? [behind, params[1]] : params) });
    await expect(lagging.begin(id, owner)).rejects.toThrow('APPROVAL_NOT_RECONCILED');
    expect(s.load(id)).toMatchObject({ reviewedManifestHash: run.quote.manifestHash, attempts: [{ step: 'approval' }] });
    expect((await s.begin(id, owner)).tx).toEqual(run.quote.ownerReview!.next!.transaction);
  });
  it('an approval that reverted never leads to the swap: a new Review of the approval comes first', async () => {
    const s = service(), run = await s.prepare(swap(), owner), id = run.quote.executionId;
    s.review(id, run.quote.manifestHash);
    const approval = await s.begin(id, owner), hash = chain.apply(approval.tx);
    chain.state.receipts.set(hash, { ...chain.state.receipts.get(hash)!, status: '0x0', logs: [] }); chain.state.allowances.set(allowanceKey, 0n);
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: hash });
    expect((await s.observe(id)).attempts).toMatchObject([{ step: 'approval', state: 'REVERTED' }]);
    await expect(s.begin(id, owner)).rejects.toThrow('OWNER_STATE_CHANGED_REVIEW_REQUIRED');
    expect(s.load(id)).toMatchObject({ reviewedManifestHash: null, quote: { ownerReview: { step: 'approval', nonce: '1', next: { transaction: { nonce: '0x2' } } } } });
  });
  it('a declined approval asks for that approval again; a declined swap asks for that same swap again', async () => {
    const s = service(), run = await s.prepare(swap(), owner), id = run.quote.executionId;
    s.review(id, run.quote.manifestHash);
    const declined = await s.begin(id, owner); s.report(id, declined.attempt.attemptId, { kind: 'REJECTED' });
    const approval = await s.begin(id, owner);
    expect(approval.tx).toEqual(declined.tx);
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(approval.tx) }); await s.observe(id);
    const first = await s.begin(id, owner); s.report(id, first.attempt.attemptId, { kind: 'REJECTED' });
    const again = await s.begin(id, owner);
    expect(again.tx).toEqual(first.tx); expect(again.attempt).toMatchObject({ step: 'swap' }); expect(again.attempt.attemptId).not.toBe(first.attempt.attemptId);
  });
  it('an approval a relayer sent leaves the nonce unused: the swap needs its own Review', async () => {
    chain.state.codeOverride.set(owner, '0xef0100' + META_MASK.slice(2)); chain.fundNative(other, 10n ** 18n);
    const s = service(), run = await s.prepare(swap(), owner), id = run.quote.executionId;
    s.review(id, run.quote.manifestHash);
    const approval = await s.begin(id, owner);
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: chain.relay(approval.tx, { relayer: other }) });
    expect((await s.observe(id)).attempts[0]).toMatchObject({ state: 'CONFIRMED', receipt: { submissionKind: 'DELEGATED_SINGLE' } });
    await expect(s.begin(id, owner)).rejects.toThrow('OWNER_STATE_CHANGED_REVIEW_REQUIRED');
    expect(s.load(id)).toMatchObject({ reviewedManifestHash: null, quote: { ownerReview: { step: 'swap', nonce: '0' } } });
  });

  // Without both, the approval keeps its own Review and the swap gets another one, as before.
  it.each<[string, () => void]>([
    ['the node cannot simulate', () => { chain.state.simulates = false; }],
    ['the wallet’s ETH does not cover both requests', () => { chain.state.native.set(owner, 180_000n * 20_000_000n + 1_000_000n); }],
    ['the simulated swap uses more gas than a block should give it', () => { chain.state.simulatedGas = [{ used: 46_000n }, { used: 31_000_000n }]; }],
  ])('keeps two Reviews when %s', async (_name, change) => {
    change();
    const s = service(), { id, run } = await approved(s);
    expect(run.quote.ownerReview).toMatchObject({ step: 'approval' }); expect(run.quote.ownerReview).not.toHaveProperty('next');
    expect(plannedSwapRequests({ quote: run.quote, attempts: [] })).toEqual(['approval', 'swap']);
    chain.state.simulates = true; chain.state.native.set(owner, 10n ** 18n);
    await expect(s.begin(id, owner)).rejects.toThrow('OWNER_STATE_CHANGED_REVIEW_REQUIRED');
    const fresh = s.load(id);
    expect(fresh).toMatchObject({ reviewedManifestHash: null, quote: { ownerReview: { step: 'swap', nonce: '1' } } });
    s.review(id, fresh.quote.manifestHash);
    expect((await s.begin(id, owner)).tx).toEqual(fresh.quote.ownerReview!.transaction);
  });
  it('a node that refuses, answers half, or reports a revert never yields a guessed swap', async () => {
    for (const answer of [() => { throw Error('PUBLIC_RPC_UNAVAILABLE'); }, () => [], () => [{ calls: [] }], () => [{ calls: [{ status: '0x1', gasUsed: '0xb3b0', returnData: '0x' }] }],
      () => [{ calls: [{ status: '0x1', gasUsed: '0xb3b0', returnData: '0x' }, { status: '0x0', gasUsed: '0xb3b0', returnData: '0x' }] }],
      () => [{ calls: [{ status: '0x1', gasUsed: '0xb3b0', returnData: '0x' }, { status: '0x1', returnData: '0x' }] }]]) {
      const run = await service(dir(), { rpc: async (method, params) => method === 'eth_simulateV1' ? answer() : chain.rpc(method, params) }).prepare(swap(), owner);
      expect(run.quote.ownerReview).toMatchObject({ step: 'approval' }); expect(run.quote.ownerReview).not.toHaveProperty('next');
    }
  });
  it('a swap that needs no approval keeps its one request', async () => {
    chain.state.allowances.set(allowanceKey, GROSS);
    const s = service(), run = await s.prepare(swap(), owner);
    expect(run.quote.ownerReview).toMatchObject({ step: 'swap', nonce: '0' }); expect(run.quote.ownerReview).not.toHaveProperty('next');
    expect(plannedSwapRequests(run)).toEqual(['swap']); expect(reviewContinuesToSwap(run)).toBe(false);
  });

  it('the hosted flow of this network can really ask its node to run both (`eth_simulateV1`), and nothing that signs or sends', async () => {
    // The client the API gives this service for the page, the Editor, /approve and the steps of a workflow alike; the node behind it answers here.
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => { const body = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] }; asked.push(body.method);
      return Response.json({ jsonrpc: '2.0', id: body.id, result: await chain.rpc(body.method, body.params) }); });
    const { rpc } = FLOWS[flow].transport('live', {}), run = await service().prepare(swap(), owner), { transaction, next } = run.quote.ownerReview!, at = '0x' + run.quote.blockNumber.toString(16);
    const calls = [transaction, next!.transaction].map(({ from, to, data, value }) => ({ from, to, data, value }));
    await expect(rpc('eth_simulateV1', [{ blockStateCalls: [{ calls }], validation: false, traceTransfers: false }, at])).resolves.toMatchObject([{ calls: [{ status: '0x1' }, { status: '0x1' }] }]);
    expect(asked).toEqual(['eth_simulateV1']);
    for (const method of ['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sign']) await expect(rpc(method, [])).rejects.toThrow('PUBLIC_RPC_METHOD_DENIED');
  });
  it('after a restart between the two requests the durable record continues; each unanswered request is found by its own nonce', async () => {
    const storage = createFileExecutionStorage(dir(), 'EXECUTION_BUSY');
    const create = () => createDurablePublicTestnetService({ storage, rpc: chain.rpc, rpcs: { [P.chainRef]: chain.rpc }, idPrefix: prefix, now: () => new Date(now), catalog: mockCatalogRuntime(catalog) });
    const run = await create().prepare(swap(), owner), id = run.quote.executionId;
    await create().review(id, run.quote.manifestHash);
    const approval = await create().begin(id, owner);
    await create().report(id, approval.attempt.attemptId, { kind: 'UNKNOWN' });
    const approvalHash = chain.apply(approval.tx);
    expect((await create().observe(id)).attempts).toMatchObject([{ step: 'approval', state: 'CONFIRMED', txHash: approvalHash }]);
    const begun = await create().begin(id, owner);
    expect(begun.tx).toEqual(run.quote.ownerReview!.next!.transaction);
    await create().report(id, begun.attempt.attemptId, { kind: 'UNKNOWN' });
    // Nothing at the swap's nonce yet: it stays unresolved (the approval's nonce proves nothing about it) and is never prepared again.
    expect((await create().observe(id)).attempts).toMatchObject([{ state: 'CONFIRMED' }, { step: 'swap', state: 'UNKNOWN', txHash: null }]);
    await expect(create().begin(id, owner)).rejects.toThrow('ATTEMPT_ALREADY_ACTIVE');
    const swapHash = chain.apply(begun.tx);
    const done = await create().observe(id);
    expect(done).toMatchObject({ outcome: { evidence: { outcome: 'RECONCILED' } }, attempts: [{ txHash: approvalHash, receipt: { nonce: '0' } }, { txHash: swapHash, receipt: { nonce: '1' } }] });
  });
  it('a speed-up of the swap is adopted at its own nonce, and another transaction there is recorded, never taken for it', async () => {
    const path = dir(), s = service(path), { id } = await approved(s), begun = await s.begin(id, owner), dropped = '0x' + 'ab'.repeat(32);
    s.report(id, begun.attempt.attemptId, { kind: 'HASH', txHash: dropped });
    const landed = chain.apply(begun.tx); now += 31_000;
    expect((await s.observe(id)).attempts[1]).toMatchObject({ state: 'HASH', txHash: landed, replacedTxHashes: [dropped] });
    expect((await s.observe(id)).outcome).toMatchObject({ evidence: { outcome: 'RECONCILED' } });
    now = T0;
    const second = service(), next = await approved(second), lost = await second.begin(next.id, owner);
    second.report(next.id, lost.attempt.attemptId, { kind: 'UNKNOWN' });
    chain.apply({ from: owner, to: other, data: '0x', value: '0x1' });
    expect(await second.observe(next.id)).toMatchObject({ divergence: 'NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION', outcome: null });
  });

  it('FloFi Wallet signs each request once, byte for byte, under the one Review, and the swap only after its approval was read back', async () => {
    const s = service(), run = await s.prepare(swap(), owner), id = run.quote.executionId, REFUSED = 'FLOFI_WALLET_NO_MATCHING_REVIEW', next = run.quote.ownerReview!.next!.transaction;
    s.review(id, run.quote.manifestHash);
    const approval = await s.begin(id, owner), pending = s.load(id);
    expect(await gate(pending, approval.tx)).toBe(`${id}.approval.1 Token approval`);
    expect(await gate(pending, next)).toBe(REFUSED);
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(approval.tx) });
    const confirmed = await s.observe(id);
    // Confirmed, but nobody began the swap yet: there is no attempt to sign.
    expect(await gate(confirmed, next)).toBe(REFUSED); expect(await gate(confirmed, approval.tx)).toBe(REFUSED);
    const begun = await s.begin(id, owner), ready = s.load(id);
    expect(await gate(ready, begun.tx)).toBe(`${id}.swap.2 Swap`);
    expect(await gate(ready, approval.tx)).toBe(REFUSED);
    for (const patch of [{ nonce: '0x2' }, { nonce: '0x0' }, { to: other }, { value: '0x1' }, { gas: '0x5208' }, { maxFeePerGas: '0x1312d01' }, { maxPriorityFeePerGas: '0x1' }, { chainId: '0x2105' },
      { data: begun.tx.data.replace(owner.slice(2), other.slice(2)) }, { data: begun.tx.data.replace(word(BigInt(run.quote.minimumOut)), word(1n)) }]) expect(await gate(ready, { ...begun.tx, ...patch })).toBe(REFUSED);
    expect(await gate(ready, begun.tx, Date.parse(run.quote.expiresAt))).toBe('FLOFI_WALLET_REVIEW_EXPIRED');
    // A swap attempt is the Review's only in exactly that state; any other record of it is refused, even for the same bytes.
    const [done, prepared] = ready.attempts as [PublicRun['attempts'][number], PublicRun['attempts'][number]],
      alone = Object.fromEntries(Object.entries(ready.quote.ownerReview!).filter(([key]) => key !== 'next')) as unknown as SwapOwnerReview;
    for (const altered of [{ ...ready, attempts: [{ ...done, state: 'PENDING' as const }, prepared] }, { ...ready, attempts: [{ ...done, nativeAfter: null }, prepared] },
      { ...ready, attempts: [{ ...done, state: 'REVERTED' as const }, prepared] }, { ...ready, attempts: [{ ...done, manifestHash: '0x' + '9'.repeat(64) }, prepared] }, { ...ready, attempts: [prepared] },
      { ...ready, quote: { ...ready.quote, ownerReview: alone } }, { ...ready, reviewedManifestHash: null },
      { ...ready, attempts: [done, { ...prepared, tx: { ...prepared.tx, nonce: '0x2' } }] }] satisfies PublicRun[]) expect(await gate(altered, altered.attempts.at(-1)!.tx)).toBe(REFUSED);
    s.report(id, begun.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(begun.tx) });
    expect(await gate(s.load(id), begun.tx)).toBe(REFUSED);
  });
});
