// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-ROUTER-001 router service on MOCKED in-process Base/Arbitrum chains and loopback providers: no network, no key, no send path. */
import { amountsFromOwnerRecord, creditedAmounts } from '../workflow-runs/received-amounts.ts';
import { appendFile, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { decodeLifiAcrossV4, decodeRouterApprove } from '@defi-workflow-engine/reference-compiler';
import { CROSSCHAIN_ROUTER_BASE_ARBITRUM as profile } from '@defi-workflow-engine/action-registry';
import { routeCommitment, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { editorReducer, initialEditor } from '../domain/editor';
import type { RouterBridgeInput } from '../domain/router-authoring';
import { createRouterHarness, ROUTER_MOCK_CODE_PINS, ROUTER_OWNER, ROUTER_RECIPIENT, type RouterHarness, type RouterHarnessOptions } from '../../e2e/router-harness';
import { createRouterService, routerDepositIdentity, routerNeedsObservation, validateRouterLog, type RouterRecord, type RouterService } from './router-service';

const SRC = profile.source;
function workflow(patch: Partial<RouterBridgeInput> = {}): SemanticWorkflow {
  const input: RouterBridgeInput = { source: 'Base', destination: 'Arbitrum', token: 'USDC', amount: '10', recipient: '', slippage: '50', routing: 'AUTO', ...patch };
  const result = editorReducer(initialEditor(), { type: 'ADD_ROUTER_BRIDGE', input, source: 'CANVAS', baseRevision: 0 }, createBaseSepoliaReviewContext());
  if (result.error) throw new Error(result.error);
  return structuredClone(result.workflow) as unknown as SemanticWorkflow;
}
async function setup(harness: RouterHarnessOptions = {}, options: { dir?: string; h?: RouterHarness; executionEnabled?: boolean } = {}) {
  const h = options.h ?? createRouterHarness(harness);
  const dir = options.dir ?? await mkdtemp(join(tmpdir(), 'flofi-router-'));
  const service = createRouterService({ storage: createFileExecutionStorage(dir, 'ROUTER_BUSY'), sourceRpc: h.baseRpc, destinationRpc: h.arbitrumRpc, providers: h.providers,
    provenance: 'MOCKED', executionEnabled: options.executionEnabled ?? true, now: h.clock, mockedCodePins: ROUTER_MOCK_CODE_PINS });
  return { h, dir, service };
}
async function reviewed(s: RouterService, w = workflow()) { const run = await s.simulate(w, ROUTER_OWNER); return s.review(run.id, run.review.commitment, w); }
/** The browser's Execute click: begin → durable handoff → the owner's wallet → report the hash. */
async function execute(s: RouterService, h: RouterHarness, id: string, w: SemanticWorkflow, mode: { hold?: boolean } = {}) {
  const begun = await s.begin(id, ROUTER_OWNER, w);
  await s.handoff(id);
  const hash = h.wallet.send(begun.transaction, mode);
  await s.report(id, { kind: 'HASH', hash });
  return { begun, hash };
}
/** Approval, then the bridge deposit; returns the run once the source deposit is reconciled. */
async function deposit(s: RouterService, h: RouterHarness, id: string, w: SemanticWorkflow): Promise<RouterRecord> {
  const first = await execute(s, h, id, w);
  expect(first.begun.attempt.step).toBe('APPROVAL');
  await s.observe(id);
  const second = await execute(s, h, id, w);
  expect(second.begun.attempt.step).toBe('DEPOSIT');
  return s.observe(id);
}
async function until(s: RouterService, h: RouterHarness, id: string, phase: RouterRecord['phase'], seconds = 5, rounds = 20): Promise<RouterRecord> {
  let run = await s.load(id);
  for (let i = 0; i < rounds && run.phase !== phase; i++) { h.advance(seconds); run = await s.observe(id); }
  return run;
}

describe('BUILD-ROUTER-001 Quote → Simulation → Review → route-bound Manifest', () => {
  it('recovers a lost deposit hash by exact nonce despite unavailable log scans, persists it before a receipt outage, and resumes after restart', async () => {
    const { service, h, dir } = await setup({ autoFillSeconds: null }), w = workflow();
    const run = await reviewed(service, w);
    await execute(service, h, run.id, w); await service.observe(run.id);
    const begun = await service.begin(run.id, ROUTER_OWNER, w);
    await service.handoff(run.id);
    const hash = h.wallet.send(begun.transaction);
    let down = true;
    const reads: string[] = [];
    const rpc = async (method: string, params: readonly unknown[]) => {
      reads.push(method);
      if (method === 'eth_getLogs' || method === 'eth_getTransactionReceipt' && down) throw Error('PUBLIC_RPC_UNAVAILABLE');
      return h.baseRpc(method, params);
    };
    const restart = () => createRouterService({ storage: createFileExecutionStorage(dir, 'ROUTER_BUSY'), sourceRpc: rpc,
      destinationRpc: h.arbitrumRpc, providers: h.providers, provenance: 'MOCKED', executionEnabled: true, now: h.clock, mockedCodePins: ROUTER_MOCK_CODE_PINS });
    const failed = await restart().observe(run.id);
    expect(failed.observation).toMatchObject({ outcome: 'TEMPORARY_FAILURE', reason: 'PUBLIC_RPC_UNAVAILABLE' });
    expect((await service.load(run.id)).attempts.at(-1)).toMatchObject({ state: 'PENDING', transactionHash: hash, nonce: begun.attempt.nonce });
    expect(failed.attempts[0]!.receipt).toEqual((await service.load(run.id)).attempts[0]!.receipt);
    down = false;
    const recovered = await restart().observe(run.id);
    expect(recovered.source?.transactionHash).toBe(hash);
    expect(recovered.verdict).toBe('PENDING');
    expect(recovered.destination).toBeNull();
    expect(reads).not.toContain('eth_getLogs');
    await expect(restart().begin(run.id, ROUTER_OWNER, w)).rejects.toThrow();
    h.relayer.fill();
    const final = await until(restart(), h, run.id, 'RECONCILED');
    expect(final.evidence?.destination.transferAmount).toBe(final.review.route.minimumOutput);
    for (let i = 0; i < 3; i++) expect((await restart().observe(run.id)).verdict).toBe('RECONCILED');
    expect(h.counters.sends).toBe(2);
    expect(reads.every(m => !/send|sign/i.test(m))).toBe(true);
  });
  it('preserves attempt fencing through repeated total outages and recovers when RPC returns', async () => {
    const { service, h, dir } = await setup(), w = workflow(), run = await reviewed(service, w);
    const begun = await service.begin(run.id, ROUTER_OWNER, w); await service.handoff(run.id);
    const hash = h.wallet.send(begun.transaction);
    const failed = createRouterService({ storage: createFileExecutionStorage(dir, 'ROUTER_BUSY'), sourceRpc: async () => { throw Error('PUBLIC_RPC_UNAVAILABLE'); },
      destinationRpc: h.arbitrumRpc, providers: h.providers, provenance: 'MOCKED', executionEnabled: true, now: h.clock, mockedCodePins: ROUTER_MOCK_CODE_PINS });
    for (let i = 0; i < 3; i++) {
      const record = await failed.observe(run.id);
      expect(record.observation?.outcome).toBe('TEMPORARY_FAILURE');
      expect(record.attempts.at(-1)?.state).toBe('SUBMITTING');
    }
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_ATTEMPT_ACTIVE_OBSERVE_EXISTING');
    expect((await service.observe(run.id)).attempts.at(-1)).toMatchObject({ state: 'CONFIRMED', transactionHash: hash });
    expect(h.counters.sends).toBe(1);
  });
  it('exposes provider, steps, amounts, fees, gas, duration, approvals, recipient and expiry, with quote, simulation and observation kept distinct', async () => {
    const { service } = await setup(), w = workflow();
    const run = await service.simulate(w, ROUTER_OWNER), r = run.review;
    expect(run.phase).toBe('PREPARED');
    expect(r.selection).toMatchObject({ policy: 'PREFERENCE_ORDER', selected: 'lifi' });
    expect(r.selection.considered.map(c => [c.provider, c.outcome])).toEqual([['lifi', 'SELECTED'], ['across', 'AVAILABLE']]);
    expect(r.route).toMatchObject({ routingProvider: 'lifi', underlyingProtocol: 'across', inputAmount: '10000000', recipient: ROUTER_OWNER });
    expect(r.route.steps.map(s => `${s.kind}:${s.protocol}`)).toEqual(['FEE_COLLECTION:lifi-fee', 'BRIDGE:across']);
    expect(BigInt(r.route.feeTotal)).toBe(BigInt(r.route.inputAmount) - BigInt(r.route.minimumOutput));
    expect(r.quote).toMatchObject({ provenance: 'PROVIDER_QUOTE', provider: 'lifi', estimatedDurationSeconds: 2 });
    expect(r.simulation).toMatchObject({ provenance: 'TRANSACTION_SIMULATION', method: 'eth_simulateV1', chainId: 8453,
      notSimulated: ['DESTINATION_FILL', 'RELAYER_BEHAVIOUR', 'ORIGIN_REFUND'], ownerDebit: '10000000' });
    expect(r.simulation.deposit).toMatchObject({ recipient: ROUTER_OWNER, depositor: ROUTER_OWNER, outputAmount: r.route.minimumOutput, destinationChainId: 42161 });
    expect(r.observation.provenance).toBe('CHAIN_OBSERVATION');
    expect(r.approvals).toEqual([{ token: SRC.token, spender: SRC.lifiDiamond, amount: '10000000', currentAllowance: '0', required: true }]);
    expect(decodeRouterApprove(r.calls[0]!.data)).toEqual({ spender: SRC.lifiDiamond, amount: 10_000_000n });
    expect(r.calls.map(c => c.purpose)).toEqual(['APPROVAL', 'BRIDGE_DEPOSIT']);
    expect(Number(r.fees.gasLimitTotal)).toBeGreaterThan(0);
    expect(Date.parse(r.expiresAt)).toBeLessThanOrEqual(Date.parse(r.route.quote.expiresAt));
    expect(Date.parse(r.expiresAt) - Date.parse(r.observedAt)).toBeLessThanOrEqual(profile.reviewTtlSeconds * 1000);
    // The Manifest binds the exact route: route commitment in the quote artifact, FIXED provider in policy and Manifest.
    expect(r.routeCommitment).toBe(routeCommitment(r.route));
    expect(r.artifacts.quote.normalizedValues.find(v => v.name === 'route-commitment')?.value).toBe(r.routeCommitment);
    expect(r.artifacts.manifest.providers).toEqual({ kind: 'FIXED', providerId: 'lifi:across' });
    expect(r.artifacts.manifest.artifactSetHash).toBe(r.artifacts.hashes.artifactSet);
  });
  it('BUILD-FLOFI-EXECUTION-PERFORMANCE-001: a provider that throws synchronously is one refusal, and Across is still selected', async () => {
    const h = createRouterHarness();
    const broken = { ...h.providers.lifi, quote: () => { throw new Error('LIFI_HTTP_503'); } } as unknown as typeof h.providers.lifi;
    const { service } = await setup({}, { h: { ...h, providers: { ...h.providers, lifi: broken } } });
    const run = await service.simulate(workflow(), ROUTER_OWNER);
    expect(run.review.selection.considered.map(c => [c.provider, c.outcome, c.code])).toEqual([['lifi', 'UNAVAILABLE', 'LIFI_HTTP_503'], ['across', 'SELECTED', null]]);
  });
  it('BUILD-FLOFI-EXECUTION-PERFORMANCE-001: with the destination read overlapping the quotes, failures keep their order', async () => {
    const h = createRouterHarness();
    const destinationDown: typeof h.arbitrumRpc = async (method, params) => method === 'eth_chainId' ? h.arbitrumRpc(method, params) : (() => { throw new Error('PUBLIC_RPC_UNAVAILABLE'); })();
    const refuse = (id: 'lifi' | 'across') => ({ ...h.providers[id], quote: async () => { throw new Error(`${id.toUpperCase()}_NO_ROUTE`); } });
    const noRoute = await setup({}, { h: { ...h, arbitrumRpc: destinationDown, providers: { ...h.providers, lifi: refuse('lifi'), across: refuse('across') } } });
    // No provider route: the route refusal wins over the destination outage (as when the destination was read after selection).
    await expect(noRoute.service.simulate(workflow(), ROUTER_OWNER)).rejects.toThrow('ROUTER_NO_EXECUTABLE_ROUTE');
    // BUILD-FLOFI-POST-257-HOTFIX-001: the same contract code, now carrying each provider's own closed refusal.
    await expect(noRoute.service.simulate(workflow(), ROUTER_OWNER)).rejects.toMatchObject({ message: 'ROUTER_NO_EXECUTABLE_ROUTE',
      providerRefusals: [{ provider: 'lifi', outcome: 'REFUSED', code: 'LIFI_NO_ROUTE' }, { provider: 'across', outcome: 'REFUSED', code: 'ACROSS_NO_ROUTE' }] });
    const routed = await setup({}, { h: { ...h, arbitrumRpc: destinationDown } });
    // A route was selected: the destination outage surfaces (after the allowance read), and nothing is reviewed.
    await expect(routed.service.simulate(workflow(), ROUTER_OWNER)).rejects.toThrow('PUBLIC_RPC_UNAVAILABLE');
  });
  it('BUILD-FLOFI-EXECUTION-PERFORMANCE-001: providers are asked at once and folded in preference order, whichever answers first', async () => {
    const h = createRouterHarness();
    const order: string[] = [], inFlight = { now: 0, peak: 0 };
    // LI.FI (preferred) answers last; Across answers first. The reviewed selection must still be LI.FI, as before.
    const delayed = (id: 'lifi' | 'across', ms: number) => ({ ...h.providers[id], quote: async (request: Parameters<typeof h.providers.lifi.quote>[0]) => {
      inFlight.now++; inFlight.peak = Math.max(inFlight.peak, inFlight.now);
      await new Promise(resolve => setTimeout(resolve, ms));
      try { return await h.providers[id].quote(request); } finally { inFlight.now--; order.push(id); }
    } });
    const { service } = await setup({}, { h: { ...h, providers: { ...h.providers, lifi: delayed('lifi', 60), across: delayed('across', 5) } } });
    const run = await service.simulate(workflow(), ROUTER_OWNER);
    expect(order).toEqual(['across', 'lifi']);
    expect(inFlight.peak).toBe(2);
    expect(run.review.selection.considered.map(c => [c.provider, c.outcome])).toEqual([['lifi', 'SELECTED'], ['across', 'AVAILABLE']]);
    expect(run.review.route.routingProvider).toBe('lifi');
  });
  it('binds an explicit recipient and honors the routing policy', async () => {
    const { service } = await setup();
    const run = await service.simulate(workflow({ recipient: ROUTER_RECIPIENT, routing: 'ACROSS' }), ROUTER_OWNER);
    expect(run.review).toMatchObject({ recipient: ROUTER_RECIPIENT, recipientKind: 'EXPLICIT', selection: { selected: 'across' } });
    expect(run.review.selection.considered.map(c => c.provider)).toEqual(['across']);
    expect(run.review.simulation.deposit.recipient).toBe(ROUTER_RECIPIENT);
    expect(run.review.approvals[0]!.spender).toBe(SRC.spokePool);
  });
  it('quote-time fallback is explicit in the Review: unavailable or unreconcilable LI.FI selects Across and says why', async () => {
    const down = await setup(); down.h.controls.lifi = 'down';
    const a = await down.service.simulate(workflow(), ROUTER_OWNER);
    expect(a.review.selection.considered).toMatchObject([{ provider: 'lifi', outcome: 'UNAVAILABLE', code: 'ROUTER_PROVIDER_HTTP_503' }, { provider: 'across', outcome: 'SELECTED' }]);
    const stargate = await setup(); stargate.h.controls.lifi = 'stargate';
    const b = await stargate.service.simulate(workflow(), ROUTER_OWNER);
    expect(b.review.selection.considered[0]).toMatchObject({ provider: 'lifi', outcome: 'REFUSED', code: 'LIFI_UNDERLYING_PROTOCOL_NOT_RECONCILABLE' });
    expect(b.review.route.routingProvider).toBe('across');
    const only = await setup(); only.h.controls.lifi = 'stargate';
    await expect(only.service.simulate(workflow({ routing: 'LIFI' }), ROUTER_OWNER)).rejects.toThrow('ROUTER_NO_EXECUTABLE_ROUTE');
    await expect(only.service.simulate(workflow({ routing: 'LIFI' }), ROUTER_OWNER)).rejects.toMatchObject({
      providerRefusals: [{ provider: 'lifi', outcome: 'REFUSED', code: 'LIFI_UNDERLYING_PROTOCOL_NOT_RECONCILABLE' }] });
  });
  it('fails closed on insufficient balance, missing simulation and unexpected contracts', async () => {
    await expect((await setup({ usdc: 1_000_000n })).service.simulate(workflow(), ROUTER_OWNER)).rejects.toThrow('ROUTER_INSUFFICIENT_USDC');
    await expect((await setup({ simulateV1: false })).service.simulate(workflow(), ROUTER_OWNER)).rejects.toThrow('ROUTER_SIMULATION_UNAVAILABLE');
    const h = createRouterHarness(), dir = await mkdtemp(join(tmpdir(), 'flofi-router-'));
    const strict = createRouterService({ storage: createFileExecutionStorage(dir, 'ROUTER_BUSY'), sourceRpc: h.baseRpc, destinationRpc: h.arbitrumRpc, providers: h.providers,
      provenance: 'MOCKED', executionEnabled: true, now: h.clock });
    await expect(strict.simulate(workflow(), ROUTER_OWNER)).rejects.toThrow('ROUTER_UNEXPECTED_CONTRACT');
    expect(() => createRouterService({ storage: createFileExecutionStorage(dir, 'ROUTER_BUSY'), sourceRpc: h.baseRpc, destinationRpc: h.arbitrumRpc, providers: h.providers,
      provenance: 'PUBLIC_MAINNET', mockedCodePins: ROUTER_MOCK_CODE_PINS })).toThrow('ROUTER_CODE_PINS_MOCKED_ONLY');
  });
});

describe('BUILD-ROUTER-001 authorization invalidation (ROUTE_CHANGED and friends)', () => {
  it('fee increase after Review: ROUTE_CHANGED clears the authorization; the old Review cannot be re-accepted; a new quote and Review are required', async () => {
    const { service, h } = await setup(), w = workflow();
    const run = await reviewed(service, w);
    // BUILD-FLOFI-MAINNET-EXEC-002: beyond the tolerated re-pricing (a tenth of the 33 773 route fee, at most the owner's 0.5% slippage share).
    h.controls.feeBump = 20_000n;
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTE_CHANGED');
    const after = await service.load(run.id);
    expect(after).toMatchObject({ phase: 'PREPARED', authorization: null, requote: true, error: 'ROUTE_CHANGED' });
    expect(after.routeChanges).toEqual(['FEES_OUT_OF_BOUNDS', 'MINIMUM_OUTPUT_DECREASED']);
    expect(after.attempts).toHaveLength(0);
    await expect(service.review(run.id, run.review.commitment, w)).rejects.toThrow('ROUTER_REQUOTE_REQUIRED');
    const refreshed = await service.refresh(run.id);
    expect(refreshed.review.commitment).not.toBe(run.review.commitment);
    expect(refreshed.review.artifacts.hashes.manifest).not.toBe(run.review.artifacts.hashes.manifest);
    await service.review(run.id, refreshed.review.commitment, w);
    expect((await service.begin(run.id, ROUTER_OWNER, w)).attempt.step).toBe('APPROVAL');
    expect(h.counters.sends).toBe(0);
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002: a relayer re-pricing within the tolerance keeps the Review (reviewed bytes execute; drift recorded); a larger one does not', async () => {
    // Production 2026-11-13: the live Across quote moved by more than 1% of its fee between Review and Execute and `begin` refused the run
    // (ROUTE_CHANGED: FEES_OUT_OF_BOUNDS, MINIMUM_OUTPUT_DECREASED) although the very next quote was 0.18% away.
    const { service, h } = await setup(), w = workflow();
    const run = await reviewed(service, w), tolerance = BigInt(run.review.route.feeTotal) / 10n;
    h.controls.feeBump = BigInt(run.review.route.feeTotal) / 100n + 1n; // the old 1% rule refused this
    const begun = await service.begin(run.id, ROUTER_OWNER, w);
    expect(begun.attempt.tx.data).toBe(run.review.calls.find(c => c.purpose === 'APPROVAL')!.data);
    expect(begun.attempt.note).toBe(`ROUTER_PROVIDER_FEE_DRIFT_TOLERATED:${h.controls.feeBump}:${h.controls.feeBump}:${tolerance}`);
    expect((await service.load(run.id))).toMatchObject({ phase: 'AUTHORIZED', requote: false, error: null });
    const other = await setup(), again = await reviewed(other.service, w);
    other.h.controls.feeBump = BigInt(again.review.route.feeTotal) / 10n + 1n;
    await expect(other.service.begin(again.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTE_CHANGED');
    expect((await other.service.load(again.id)).routeChanges).toEqual(['FEES_OUT_OF_BOUNDS', 'MINIMUM_OUTPUT_DECREASED']);
    expect(h.counters.sends + other.h.counters.sends).toBe(0);
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002: Across itemizing a zero LP line in the fresh quote (same total) is not ROUTE_CHANGED', async () => {
    const { service, h } = await setup(), w = workflow({ routing: 'ACROSS' });
    const run = await reviewed(service, w);
    expect(run.review.route.fees.map(f => f.kind)).not.toContain('BRIDGE_LP');
    h.controls.acrossLpShift = 7n;
    const begun = await service.begin(run.id, ROUTER_OWNER, w);
    expect(begun.attempt).toMatchObject({ step: 'APPROVAL', note: null });
    // A fee paid to a new party is still material: LI.FI's integrator fee recipient is compared exactly (route-step and recipient tests below).
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002: an L1 data fee that moved after Review (×2.24 in production) keeps the request while the authorized network-fee maximum covers it', async () => {
    const { service, h } = await setup(), w = workflow();
    h.controls.l1Fee = 14_907_506_315n;
    const run = await reviewed(service, w);
    const approval = run.review.calls.find(c => c.purpose === 'APPROVAL')!;
    expect(approval.l1FeeUpperBoundWei).toBe((14_907_506_315n * 2n).toString()); // 2× headroom, as the max fee per gas
    h.controls.l1Fee = 33_462_843_872n; // 54 seconds later in production: the old rule refused (ROUTER_L1_FEES_CHANGED_REVIEW_REQUIRED)
    const begun = await service.begin(run.id, ROUTER_OWNER, w);
    expect(begun.attempt.step).toBe('APPROVAL');
    await service.handoff(run.id);
    expect((await service.load(run.id)).attempts[0]!.state).toBe('SUBMITTING');
    expect(h.counters.sends).toBe(0);
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002: a network fee beyond the authorized maximum still requires a fresh Review (and is re-quoted in place)', async () => {
    const { service, h } = await setup(), w = workflow();
    const run = await reviewed(service, w);
    const approval = run.review.calls.find(c => c.purpose === 'APPROVAL')!;
    // Exceeds gas limit × max fee + the reviewed L1 bound even at today's gas price.
    h.controls.l1Fee = BigInt(approval.gasLimit) * BigInt(run.review.fees.maxFeePerGas) + BigInt(approval.l1FeeUpperBoundWei!) + 1n;
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_L1_FEES_CHANGED_REVIEW_REQUIRED');
    expect(await service.load(run.id)).toMatchObject({ phase: 'PREPARED', authorization: null, requote: true, attempts: [] });
    h.controls.l1Fee = 50_000n;
    const refreshed = await service.refresh(run.id);
    expect(refreshed.id).toBe(run.id); expect(refreshed.workflow).toEqual(run.workflow);
    await service.review(run.id, refreshed.review.commitment, w);
    expect((await service.begin(run.id, ROUTER_OWNER, w)).attempt.step).toBe('APPROVAL');
    expect(h.counters.sends).toBe(0);
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002 (review P1): an L1 fee charged above the authorized maximum is recorded, and the deposit is still tracked to its fill', async () => {
    const { service, h } = await setup(), w = workflow();
    const run = await reviewed(service, w);
    const call = run.review.calls.find(c => c.purpose === 'BRIDGE_DEPOSIT')!;
    // The sequencer charges the L1 data fee at inclusion: far above gas limit × max fee + the reviewed L1 bound, which no transaction can cap.
    h.controls.receiptL1Fee = BigInt(call.gasLimit) * BigInt(run.review.fees.maxFeePerGas) + BigInt(call.l1FeeUpperBoundWei!) + 1n;
    const confirmed = await deposit(service, h, run.id, w);
    expect(confirmed.phase).toBe('SOURCE_CONFIRMED');
    expect(confirmed.verdict).not.toBe('DIVERGENT');
    const attempts = (await service.load(run.id)).attempts;
    expect(attempts.every(a => a.state === 'CONFIRMED' && a.note?.startsWith('ROUTER_NETWORK_FEE_ABOVE_AUTHORIZED:'))).toBe(true);
    // The deposit's funds are followed to their fill: the run completes as before.
    expect((await until(service, h, run.id, 'RECONCILED', 5)).phase).toBe('RECONCILED');
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002 (review round 2): a Review that expires between begin and the hand-off is cancelled and re-quotable in place (nothing sent)', async () => {
    const { service, h } = await setup(), w = workflow();
    const run = await reviewed(service, w);
    await service.begin(run.id, ROUTER_OWNER, w);
    h.advance(Math.ceil((Date.parse(run.review.expiresAt) - h.clock().getTime()) / 1000) + 1);
    await expect(service.handoff(run.id)).rejects.toThrow('ROUTER_REVIEW_EXPIRED');
    const after = await service.load(run.id);
    expect(after).toMatchObject({ phase: 'PREPARED', authorization: null, requote: true });
    expect(after.attempts.at(-1)).toMatchObject({ state: 'CANCELLED', note: 'ROUTER_REVIEW_EXPIRED' });
    expect(h.counters.sends).toBe(0);
    expect((await service.refresh(run.id)).id).toBe(run.id);
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002 (review round 2): a tolerated re-pricing stays recorded on the attempt after it confirms', async () => {
    const { service, h } = await setup(), w = workflow();
    const run = await reviewed(service, w);
    h.controls.feeBump = BigInt(run.review.route.feeTotal) / 100n + 1n;
    const { begun } = await execute(service, h, run.id, w);
    expect(begun.attempt.note).toMatch(/^ROUTER_PROVIDER_FEE_DRIFT_TOLERATED:/);
    await service.observe(run.id);
    expect((await service.load(run.id)).attempts[0]).toMatchObject({ state: 'CONFIRMED', note: begun.attempt.note });
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002 (review round 3): a deposit first reported as unknown and then proven on chain drops the uncertainty note', async () => {
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    await execute(service, h, run.id, w); await service.observe(run.id);
    const begun = await service.begin(run.id, ROUTER_OWNER, w);
    await service.handoff(run.id);
    h.wallet.send(begun.transaction, { hold: true });
    expect((await service.report(run.id, { kind: 'UNKNOWN', code: 'ROUTER_SUBMISSION_UNKNOWN' })).attempts.at(-1)).toMatchObject({ state: 'SUBMISSION_RESULT_UNKNOWN', note: 'ROUTER_SUBMISSION_UNKNOWN' });
    h.wallet.mine();
    const confirmed = await service.observe(run.id);
    expect(confirmed.phase).toBe('SOURCE_CONFIRMED');
    expect(confirmed.attempts.at(-1)).toMatchObject({ step: 'DEPOSIT', state: 'CONFIRMED', note: null });
    expect(h.counters.sends).toBe(2);
  });
  it('public provider fallback after Review is never used: LI.FI now routing via another bridge is ROUTE_CHANGED, not a silent switch', async () => {
    const { service, h } = await setup(), w = workflow();
    const run = await reviewed(service, w);
    h.controls.lifi = 'stargate';
    const acrossQuotes = h.counters.quotes.across;
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTE_CHANGED');
    expect((await service.load(run.id)).routeChanges).toEqual(['PROTOCOL_CHANGED']);
    expect(h.counters.quotes.across).toBe(acrossQuotes);
    expect(h.counters.sends).toBe(0);
  });
  it('route-step change after Review (LI.FI drops its fee step) is ROUTE_CHANGED', async () => {
    const { service, h } = await setup(), w = workflow();
    const run = await reviewed(service, w);
    h.controls.lifi = 'noFeeStep';
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTE_CHANGED');
    expect((await service.load(run.id)).routeChanges).toContain('STEPS_CHANGED');
  });
  it('recipient or amount change in the IR invalidates; the reviewed workflow is the only one that can begin', async () => {
    const { service } = await setup(), w = workflow();
    const run = await reviewed(service, w);
    for (const changed of [workflow({ recipient: ROUTER_RECIPIENT }), workflow({ amount: '11' })])
      await expect(service.begin(run.id, ROUTER_OWNER, changed)).rejects.toThrow('ROUTER_SEMANTIC_REVISION_CHANGED');
    expect((await service.invalidate(run.id))).toMatchObject({ phase: 'PREPARED', authorization: null, error: 'ROUTER_SEMANTIC_EDIT_REQUIRES_REVIEW' });
  });
  it('quote expiry, wallet/account change, provider outage and disabled execution fail closed', async () => {
    const { service, h } = await setup(), w = workflow();
    const run = await reviewed(service, w);
    await expect(service.begin(run.id, '0x' + '9'.repeat(40), w)).rejects.toThrow('ROUTER_WRONG_OWNER');
    h.controls.lifi = 'down';
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_ROUTE_REVALIDATION_UNAVAILABLE');
    expect((await service.load(run.id)).phase).toBe('AUTHORIZED');
    h.controls.lifi = 'ok';
    h.advance(profile.reviewTtlSeconds + 1);
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_REVIEW_EXPIRED');
    expect(await service.load(run.id)).toMatchObject({ phase: 'PREPARED', authorization: null, requote: true });
    const disabled = await setup({}, { executionEnabled: false });
    const other = await reviewed(disabled.service, w);
    await expect(disabled.service.begin(other.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_EXECUTION_NOT_ENABLED');
  });
  it('P0: expiry after a confirmed USDC approval requires a fresh Review and then prepares only the deposit on the same run', async () => {
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    const { hash } = await execute(service, h, run.id, w);
    h.advance(profile.reviewTtlSeconds + 1);
    const observed = await service.observe(run.id);
    expect(observed.attempts[0]).toMatchObject({ step: 'APPROVAL', state: 'CONFIRMED', transactionHash: hash, reconciled: true });
    expect(observed).toMatchObject({ verdict: 'PENDING', source: null, destination: null, evidence: null });
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_REVIEW_EXPIRED');
    const fresh = await service.refresh(run.id);
    expect(fresh.id).toBe(run.id); expect(fresh.attempts).toEqual(observed.attempts); expect(fresh.authorization).toBeNull();
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_REVIEW_REQUIRED');
    await service.review(run.id, fresh.review.commitment, w);
    expect((await service.begin(run.id, ROUTER_OWNER, w)).attempt.step).toBe('DEPOSIT');
    expect((await service.load(run.id)).attempts.filter(a => a.step === 'APPROVAL')).toHaveLength(1);
  });
  it('a changed Review commitment, or a tampered stored route, is refused', async () => {
    const { service, dir } = await setup(), w = workflow();
    const run = await service.simulate(w, ROUTER_OWNER);
    await expect(service.review(run.id, '0x' + '0'.repeat(64), w)).rejects.toThrow('ROUTER_REVIEW_CHANGED');
    const file = join(dir, run.id + '.jsonl'), tampered = JSON.parse((await readFile(file, 'utf8')).trim()) as RouterRecord;
    const forged = { ...tampered, review: { ...tampered.review, route: { ...tampered.review.route, recipient: ROUTER_RECIPIENT } } };
    await appendFile(file, JSON.stringify(forged) + '\n');
    await expect(service.load(run.id)).rejects.toThrow('ROUTER_STORE_CORRUPT');
    expect(() => validateRouterLog(new TextEncoder().encode(JSON.stringify(forged) + '\n'))).toThrow('ROUTER_STORE_CORRUPT');
  });
});

describe('BUILD-ROUTER-001 asynchronous execution and destination reconciliation', () => {
  it('LI.FI route: approval → deposit → in flight → destination observed → reconciled only at safe heads, with evidence', async () => {
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    const confirmed = await deposit(service, h, run.id, w);
    expect(confirmed.phase).toBe('SOURCE_CONFIRMED');
    expect(confirmed.authorization).toBeNull();
    expect(confirmed.source).toMatchObject({ depositor: ROUTER_OWNER, recipient: ROUTER_OWNER, inputAmount: '9975000', outputAmount: confirmed.review.route.minimumOutput, safe: false });
    expect(decodeLifiAcrossV4(confirmed.attempts[1]!.tx.data).bridgeData.receiver).toBe(ROUTER_OWNER);
    expect(routerNeedsObservation(confirmed)).toBe(true);
    const observed = await until(service, h, run.id, 'DESTINATION_OBSERVED', 3);
    expect(observed.destination).toMatchObject({ recipient: ROUTER_OWNER, outputAmount: confirmed.review.route.minimumOutput, discoveredBy: 'PROVIDER_HINT', safe: false });
    expect(observed.verdict).toBe('PENDING');
    const done = await until(service, h, run.id, 'RECONCILED', 5);
    expect(done).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED' });
    expect(done.evidence).toMatchObject({ evidenceClass: 'MOCKED', reconciliation: 'RECONCILED', recipient: ROUTER_OWNER,
      route: { provider: 'lifi', underlyingProtocol: 'across', routeCommitment: run.review.routeCommitment, manifestHash: run.review.artifacts.hashes.manifest } });
    expect(done.evidence!.bundle).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED', manifestHash: run.review.artifacts.hashes.manifest });
    expect(done.evidence!.transactions.map(t => t.step)).toEqual(['APPROVAL', 'DEPOSIT', 'FILL']);
    expect(h.counters.sends).toBe(2);
    expect(routerNeedsObservation(done)).toBe(false);
  });
  it('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a fill verified at depth says what the next step may count on; the run still reconciles only at its safe heads', async () => {
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    await deposit(service, h, run.id, w);
    const observed = await until(service, h, run.id, 'DESTINATION_OBSERVED', 3);
    expect(observed).toMatchObject({ verdict: 'PENDING', evidence: null, destination: { safe: false }, credit: { level: 'CONFIRMED' } });
    expect(amountsFromOwnerRecord(observed).received).toEqual([]);
    expect(creditedAmounts(observed)).toMatchObject({ recipient: ROUTER_OWNER, received: [{ amount: observed.destination!.transferAmount }] });
    expect(creditedAmounts(await until(service, h, run.id, 'RECONCILED', 5))).toBeNull();
  });
  it('Across direct route reconciles the same way and pays no integrator fee', async () => {
    const { service, h } = await setup(), w = workflow({ routing: 'ACROSS', recipient: ROUTER_RECIPIENT }), run = await reviewed(service, w);
    expect(run.review.route.fees.some(f => f.kind === 'INTEGRATOR')).toBe(false);
    await deposit(service, h, run.id, w);
    const done = await until(service, h, run.id, 'RECONCILED', 5);
    expect(done.destination).toMatchObject({ recipient: ROUTER_RECIPIENT });
    expect(h.arbUsdc[ROUTER_RECIPIENT]).toBe(BigInt(run.review.route.minimumOutput));
  });
  it('KAN-31: a source block the RPC no longer serves is a temporary history gap, never a reorganization; the run reconciles once it is readable', async () => {
    const { service, h, dir } = await setup(), w = workflow({ routing: 'ACROSS', recipient: ROUTER_RECIPIENT }), run = await reviewed(service, w);
    await deposit(service, h, run.id, w);
    // A pruned or lagging node answers null for an exact historical block (it serves only tags such as "safe" and "latest").
    const pruned = createRouterService({ storage: createFileExecutionStorage(dir, 'ROUTER_BUSY'),
      sourceRpc: async (method, params) => method === 'eth_getBlockByNumber' && /^0x/.test(String(params[0])) ? null : h.baseRpc(method, params),
      destinationRpc: h.arbitrumRpc, providers: h.providers, provenance: 'MOCKED', executionEnabled: true, now: h.clock, mockedCodePins: ROUTER_MOCK_CODE_PINS });
    let gap: RouterRecord | null = null;
    for (let i = 0; i < 20 && !gap; i++) { h.advance(5); const r = await pruned.observe(run.id); if (r.observation?.reason === 'PUBLIC_RPC_HISTORY_UNAVAILABLE') gap = r; }
    expect(gap).toMatchObject({ observation: { outcome: 'TEMPORARY_FAILURE', reason: 'PUBLIC_RPC_HISTORY_UNAVAILABLE' } });
    expect(gap!.phase).not.toBe('RECONCILIATION_REQUIRED'); expect(gap!.verdict).not.toBe('DIVERGENT');
    expect((await until(service, h, run.id, 'RECONCILED', 5)).phase).toBe('RECONCILED');
  });
  it('KAN-31: a destination block the RPC no longer serves is a temporary history gap too, never a reorganization', async () => {
    const { service, h, dir } = await setup(), w = workflow({ routing: 'ACROSS', recipient: ROUTER_RECIPIENT }), run = await reviewed(service, w);
    await deposit(service, h, run.id, w);
    expect((await until(service, h, run.id, 'DESTINATION_OBSERVED', 3)).phase).toBe('DESTINATION_OBSERVED');
    const pruned = createRouterService({ storage: createFileExecutionStorage(dir, 'ROUTER_BUSY'), sourceRpc: h.baseRpc,
      destinationRpc: async (method, params) => method === 'eth_getBlockByNumber' && /^0x/.test(String(params[0])) ? null : h.arbitrumRpc(method, params),
      providers: h.providers, provenance: 'MOCKED', executionEnabled: true, now: h.clock, mockedCodePins: ROUTER_MOCK_CODE_PINS });
    let gap: RouterRecord | null = null;
    for (let i = 0; i < 20 && !gap; i++) { h.advance(5); const r = await pruned.observe(run.id); if (r.observation?.reason === 'PUBLIC_RPC_HISTORY_UNAVAILABLE') gap = r; }
    expect(gap).toMatchObject({ observation: { outcome: 'TEMPORARY_FAILURE', reason: 'PUBLIC_RPC_HISTORY_UNAVAILABLE' } });
    expect(gap!.phase).not.toBe('RECONCILIATION_REQUIRED'); expect(gap!.verdict).not.toBe('DIVERGENT');
    expect((await until(service, h, run.id, 'RECONCILED', 5)).phase).toBe('RECONCILED');
  });
  it('source confirmed but destination absent is never success; waiting does not grow the log; a delayed fill later reconciles', async () => {
    const { service, h, dir } = await setup({ autoFillSeconds: null }), w = workflow(), run = await reviewed(service, w);
    await deposit(service, h, run.id, w);
    const waiting = await until(service, h, run.id, 'RECONCILED', 10, 6);
    expect(waiting).toMatchObject({ phase: 'IN_FLIGHT', verdict: 'PENDING', destination: null, error: 'ROUTER_DESTINATION_PENDING' });
    expect(waiting.source!.safe).toBe(true);
    const lines = async () => (await readFile(join(dir, run.id + '.jsonl'), 'utf8')).trimEnd().split('\n').length;
    const before = await lines();
    for (let i = 0; i < 10; i++) { h.advance(30); await service.observe(run.id); }
    expect(await lines()).toBe(before);
    h.relayer.fill();
    const done = await until(service, h, run.id, 'RECONCILED', 5);
    expect(done.phase).toBe('RECONCILED');
  });
  it('an API status string is never proof: a lying hint is rejected and the chain scan finds the real fill; an outage does not block', async () => {
    const lying = await setup(); lying.h.controls.hint = 'lying';
    const w = workflow(), a = await reviewed(lying.service, w);
    await deposit(lying.service, lying.h, a.id, w);
    const found = await until(lying.service, lying.h, a.id, 'DESTINATION_OBSERVED', 3);
    expect(found.destination).toMatchObject({ discoveredBy: 'LOG_SCAN' });
    expect(found.destination!.transactionHash).not.toBe('0x' + 'ab'.repeat(32));
    const down = await setup(); down.h.controls.hint = 'down';
    const b = await reviewed(down.service, w);
    await deposit(down.service, down.h, b.id, w);
    expect((await until(down.service, down.h, b.id, 'RECONCILED', 5)).destination!.discoveredBy).toBe('LOG_SCAN');
  });
  it('a fill to another recipient or below the reviewed minimum freezes the run for attention', async () => {
    for (const mode of ['wrongRecipient', 'belowMinimum'] as const) {
      const { service, h } = await setup(); h.controls.fillMode = mode;
      const w = workflow(), run = await reviewed(service, w);
      await deposit(service, h, run.id, w);
      const frozen = await until(service, h, run.id, 'RECONCILIATION_REQUIRED', 3);
      expect(frozen).toMatchObject({ phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT', evidence: null });
      expect(frozen.error).toBe(mode === 'wrongRecipient' ? 'ROUTER_FILL_RECIPIENT_MISMATCH' : 'ROUTER_FILL_BELOW_MINIMUM');
    }
  });
  it('no fill before the fill deadline → RECOVERY_REQUIRED → a verified origin refund → REFUNDED (not success)', async () => {
    const { service, h } = await setup({ autoFillSeconds: null }), w = workflow(), run = await reviewed(service, w);
    const confirmed = await deposit(service, h, run.id, w);
    h.advance(confirmed.source!.fillDeadline - Math.floor(h.nowMs() / 1000) + 60);
    const recovery = await until(service, h, run.id, 'RECOVERY_REQUIRED', 1, 40);
    expect(recovery).toMatchObject({ phase: 'RECOVERY_REQUIRED', verdict: 'PENDING', error: 'ROUTER_FILL_DEADLINE_PASSED_REFUND_EXPECTED' });
    h.relayer.refund();
    const refunded = await service.observe(run.id);
    expect(refunded).toMatchObject({ phase: 'REFUNDED', verdict: 'REFUNDED', evidence: null, refund: { recipient: ROUTER_OWNER, amount: confirmed.source!.inputAmount } });
  });
  it('a nonce collision preserves uncertainty about a possibly relayed deposit and cannot be resubmitted', async () => {
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    await execute(service, h, run.id, w); await service.observe(run.id);
    const begun = await service.begin(run.id, ROUTER_OWNER, w);
    await service.handoff(run.id);
    h.wallet.cancel();
    const failed = await service.observe(run.id);
    expect(failed).toMatchObject({ verdict: 'PENDING', error: 'ROUTER_NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION' });
    expect(failed.attempts.at(-1)).toMatchObject({ attemptId: begun.attempt.attemptId, state: 'SUBMISSION_RESULT_UNKNOWN' });
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_ATTEMPT_ACTIVE_OBSERVE_EXISTING');
    await expect(service.refresh(run.id)).rejects.toThrow('ROUTER_REFRESH_NOT_ALLOWED');
  });
});

describe('BUILD-ROUTER-001 recovery after restart and ambiguous submissions', () => {
  it('restart: a fresh service instance on the same storage continues from durable state alone', async () => {
    const first = await setup(), w = workflow(), run = await reviewed(first.service, w);
    await deposit(first.service, first.h, run.id, w);
    const second = await setup({}, { dir: first.dir, h: first.h });
    expect((await second.service.load(run.id)).phase).toBe('SOURCE_CONFIRMED');
    expect((await until(second.service, first.h, run.id, 'RECONCILED', 5)).phase).toBe('RECONCILED');
    expect(first.h.counters.sends).toBe(2);
  });
  it('browser lost after the wallet call (no hash reported): nonce discovery finds the deposit after restart; nothing is resent', async () => {
    const first = await setup(), w = workflow(), run = await reviewed(first.service, w);
    await execute(first.service, first.h, run.id, w); await first.service.observe(run.id);
    const begun = await first.service.begin(run.id, ROUTER_OWNER, w);
    await first.service.handoff(run.id);
    first.h.wallet.send(begun.transaction);
    const second = await setup({}, { dir: first.dir, h: first.h });
    const recovered = await second.service.observe(run.id);
    expect(recovered.phase).toBe('SOURCE_CONFIRMED');
    expect(recovered.attempts.at(-1)!.transactionHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(first.h.counters.sends).toBe(2);
  });
  it('ambiguous submission: never resent in this run; an independent deposit is prepared on the next nonce meanwhile (HOTFIX-WORKFLOW-CONCURRENCY-001)', async () => {
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    await execute(service, h, run.id, w); await service.observe(run.id);
    const begun = await service.begin(run.id, ROUTER_OWNER, w);
    await service.handoff(run.id);
    h.wallet.send(begun.transaction, { hold: true });
    const unknown = await service.report(run.id, { kind: 'UNKNOWN', code: 'ROUTER_SUBMISSION_UNKNOWN' });
    expect(unknown).toMatchObject({ phase: 'SOURCE_SUBMITTED' });
    expect(unknown.attempts.at(-1)!.state).toBe('SUBMISSION_RESULT_UNKNOWN');
    await expect(service.begin(run.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_ATTEMPT_ACTIVE_OBSERVE_EXISTING');
    await expect(service.refresh(run.id)).rejects.toThrow('ROUTER_REFRESH_NOT_ALLOWED');
    expect((await service.observe(run.id)).error).toBe('ROUTER_TRANSACTION_NOT_OBSERVED');
    // A fresh quote is an independent deposit (another FundsDeposited identity): the queued one is pending, so it takes the next nonce.
    h.advance(5);
    const other = await reviewed(service, w);
    expect(routerDepositIdentity(other.review, 42161)).not.toBe(routerDepositIdentity(run.review, 42161));
    const next = await service.begin(other.id, ROUTER_OWNER, w);
    expect(BigInt(next.attempt.nonce)).toBe(BigInt(begun.attempt.nonce) + 1n);
    h.wallet.mine();
    expect((await service.observe(run.id)).phase).toBe('SOURCE_CONFIRMED');
    expect(h.counters.sends).toBe(2);
  });
  it('ambiguous submission without a visible pending transaction (e.g. a relayed request): it holds only its own nonce until resolved', async () => {
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    await execute(service, h, run.id, w); await service.observe(run.id);
    await service.begin(run.id, ROUTER_OWNER, w);
    await service.handoff(run.id);
    await service.report(run.id, { kind: 'UNKNOWN', code: 'ROUTER_SUBMISSION_UNKNOWN' });
    h.advance(5);
    const other = await reviewed(service, w);
    expect(other.review.approvals[0]!.required).toBe(false);
    // EVM ordering, not a wallet-wide block: the unknown request may still be broadcast with this nonce, which the next transaction would
    // otherwise also be handed. Only that nonce waits; nothing of the owner's is locked beyond it.
    await expect(service.begin(other.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_OWNER_NONCE_IN_USE');
    // Once the SpokePool quote window has passed with the owner's nonce unconsumed, the request can no longer move funds.
    h.advance(run.review.deadlines.depositMustLandBy - Math.floor(h.nowMs() / 1000) + 10);
    // BUILD-ARB-001: absence must also be established past the source safe head, not only the sequencer timestamp.
    expect((await service.observe(run.id)).verdict).toBe('PENDING');
    h.advance(60);
    expect(await service.observe(run.id)).toMatchObject({ phase: 'FAILED', verdict: 'FAILED', error: 'ROUTER_SUBMISSION_EXPIRED_NOT_EXECUTED' });
    const again = await service.simulate(w, ROUTER_OWNER);
    await service.review(again.id, again.review.commitment, w);
    expect((await service.begin(again.id, ROUTER_OWNER, w)).attempt.step).toBe('DEPOSIT');
    expect(h.counters.sends).toBe(1);
  });
  it('relayed deposit whose hash was lost (owner nonce unchanged): found by its on-chain Across identity, never declared NOT_FOUND, never resent', async () => {
    const { service, h } = await setup({ delegatedOwner: true }), w = workflow(), run = await reviewed(service, w);
    const approval = await service.begin(run.id, ROUTER_OWNER, w);
    await service.handoff(run.id);
    await service.report(run.id, { kind: 'HASH', hash: h.wallet.sendRelayed(approval.transaction) });
    expect((await service.observe(run.id)).attempts[0]).toMatchObject({ state: 'CONFIRMED', receipt: { submissionKind: 'DELEGATED_SINGLE' } });
    const begun = await service.begin(run.id, ROUTER_OWNER, w);
    expect(begun.attempt.nonce).toBe(approval.attempt.nonce);
    await service.handoff(run.id);
    h.wallet.sendRelayed(begun.transaction);
    await service.report(run.id, { kind: 'UNKNOWN', code: 'ROUTER_SUBMISSION_UNKNOWN' });
    // Even past the quote window, the deposit that did land is found by its FundsDeposited log.
    h.advance(run.review.deadlines.depositMustLandBy - Math.floor(h.nowMs() / 1000) + 10);
    const found = await service.observe(run.id);
    expect(found.verdict).toBe('PENDING');
    expect(found.source).toMatchObject({ depositor: ROUTER_OWNER, recipient: ROUTER_OWNER });
    expect(found.attempts.at(-1)).toMatchObject({ state: 'CONFIRMED', receipt: { submissionKind: 'DELEGATED_SINGLE' } });
    expect(h.counters.sends).toBe(2);
  });
  it('a deposit-identity guard entry whose attempt was never persisted (never handed to a wallet) does not block forever', async () => {
    const { service, h, dir } = await setup(), w = workflow(), first = await reviewed(service, w);
    await execute(service, h, first.id, w); await service.observe(first.id);
    const other = await reviewed(service, w), identity = routerDepositIdentity(other.review, 42161);
    await writeFile(join(dir, `deposit-${identity}.xroute-guard`), JSON.stringify({ runId: first.id, attemptId: first.id + '.deposit.9' }) + '\n');
    expect((await service.begin(other.id, ROUTER_OWNER, w)).attempt.step).toBe('DEPOSIT');
    // `first` quoted another deposit identity, but `other`'s deposit (with the wallet, not yet broadcast) holds the next nonce: EVM ordering.
    expect(routerDepositIdentity(first.review, 42161)).not.toBe(identity);
    await expect(service.begin(first.id, ROUTER_OWNER, w)).rejects.toThrow('ROUTER_OWNER_NONCE_IN_USE');
  });
  it('a proven wallet refusal returns to Review; a repeated or divergent hash report is handled without resending', async () => {
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    await service.begin(run.id, ROUTER_OWNER, w);
    await service.handoff(run.id);
    const cancelled = await service.walletFailure(run.id, { invoked: true, calls: [{ method: 'eth_sendTransaction', submission: true, error: { code: 4001 } }],
      code: 'ROUTER_REJECTED', rejectionCode: 4001 });
    expect(cancelled).toMatchObject({ phase: 'PREPARED', authorization: null });
    expect(cancelled.attempts[0]!.state).toBe('CANCELLED');
    await service.review(run.id, run.review.commitment, w);
    const { hash } = await execute(service, h, run.id, w);
    await expect(service.report(run.id, { kind: 'HASH', hash })).resolves.toBeTruthy();
    await expect(service.report(run.id, { kind: 'HASH', hash: '0x' + '1'.repeat(64) })).rejects.toThrow('ROUTER_HASH_DIVERGENT');
    await expect(service.walletFailure(run.id, { invoked: true, calls: [{ method: 'eth_sendTransaction', submission: true, error: { code: -32000 } }], code: 'ROUTER_SUBMISSION_UNKNOWN' }))
      .rejects.toThrow('ROUTER_DIAGNOSTIC_NOT_PRE_SUBMISSION');
  });
  it('BUILD-P0-MAINNET-EXECUTION-RELIABILITY (security review): after an unknown wallet outcome a "never invoked" report is refused; a refusal is named by the server', async () => {
    const { service } = await setup(), w = workflow(), run = await reviewed(service, w);
    await service.begin(run.id, ROUTER_OWNER, w);
    await service.handoff(run.id);
    await service.report(run.id, { kind: 'UNKNOWN', code: 'ROUTER_SUBMISSION_UNKNOWN' });
    // A wallet that may have sent stays uncertain: no client claim of a pre-wallet reason can turn it into "not submitted".
    await expect(service.walletFailure(run.id, { invoked: false, calls: [], code: 'ROUTER_WALLET_PROVIDER_CHANGED' })).rejects.toThrow('ROUTER_DIAGNOSTIC_NOT_PRE_SUBMISSION');
    expect((await service.load(run.id)).attempts.at(-1)).toMatchObject({ state: 'SUBMISSION_RESULT_UNKNOWN' });
    // A proven refusal still concludes it, under the server's own name for the refusal code, whatever label the client sent.
    const refused = await service.walletFailure(run.id, { invoked: true, calls: [{ method: 'eth_sendTransaction', submission: true, error: { code: 4001 } }],
      code: 'ROUTER_NONCE_CHANGED', rejectionCode: 4001 });
    expect(refused.attempts.at(-1)).toMatchObject({ state: 'CANCELLED', note: 'ROUTER_REJECTED' });
  });
  it('P0 hotfix: an identical re-report of an EARLIER attempt\'s recorded hash is a no-op that returns the record; any other report for it is refused', async () => {
    // Production 2026-11-12: the browser's outbox re-delivered the approval's hash after the deposit began (ROUTER_ATTEMPT_ID_MISMATCH ×7).
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    const approval = await execute(service, h, run.id, w);
    await service.observe(run.id);
    const deposit = await service.begin(run.id, ROUTER_OWNER, w);
    expect(deposit.attempt.step).toBe('DEPOSIT');
    await service.handoff(run.id);
    const before = await service.load(run.id), sends = h.counters.sends;
    // The same hash for the same earlier attempt (any letter case): answered with the unchanged record, nothing recorded or sent.
    const again = await service.report(run.id, { kind: 'HASH', hash: approval.hash.toUpperCase().replace('0X', '0x'), attemptId: approval.begun.attempt.attemptId });
    expect(again).toEqual(before);
    expect(await service.load(run.id)).toEqual(before);
    expect(again.attempts.at(-1)).toMatchObject({ attemptId: deposit.attempt.attemptId, state: 'SUBMITTING', transactionHash: null });
    // A different hash for the earlier attempt, an unknown/rejected result for it, or an attempt id the run never had: still refused.
    await expect(service.report(run.id, { kind: 'HASH', hash: '0x' + '2'.repeat(64), attemptId: approval.begun.attempt.attemptId })).rejects.toThrow('ROUTER_ATTEMPT_ID_MISMATCH');
    await expect(service.report(run.id, { kind: 'UNKNOWN', attemptId: approval.begun.attempt.attemptId })).rejects.toThrow('ROUTER_ATTEMPT_ID_MISMATCH');
    await expect(service.report(run.id, { kind: 'HASH', hash: approval.hash, attemptId: run.id + '.approval.9' })).rejects.toThrow('ROUTER_ATTEMPT_ID_MISMATCH');
    // The deposit's own hash is still only the deposit's: reported under the approval's id it is refused, under its own id it is recorded.
    const depositHash = h.wallet.send(deposit.transaction);
    await expect(service.report(run.id, { kind: 'HASH', hash: depositHash, attemptId: approval.begun.attempt.attemptId })).rejects.toThrow('ROUTER_ATTEMPT_ID_MISMATCH');
    expect((await service.report(run.id, { kind: 'HASH', hash: depositHash, attemptId: deposit.attempt.attemptId })).attempts.at(-1))
      .toMatchObject({ state: 'PENDING', transactionHash: depositHash });
    expect(h.counters.sends).toBe(sends + 1);
  });
  it('a PREPARED attempt observed after the browser stopped is cancelled, never sent', async () => {
    const { service, h } = await setup(), w = workflow(), run = await reviewed(service, w);
    await service.begin(run.id, ROUTER_OWNER, w);
    const observed = await service.observe(run.id);
    expect(observed.attempts[0]!.state).toBe('CANCELLED');
    expect(observed.phase).toBe('PREPARED');
    expect(h.counters.sends).toBe(0);
  });
  it('malformed or corrupted storage fails closed', async () => {
    const { service, dir } = await setup(), run = await service.simulate(workflow(), ROUTER_OWNER);
    await writeFile(join(dir, run.id + '.jsonl'), '{"format":"flofi.router-run.v1"}\n');
    await expect(service.load(run.id)).rejects.toThrow('ROUTER_STORE_CORRUPT');
    await expect(service.observe(run.id)).rejects.toThrow('ROUTER_STORE_CORRUPT');
  });
});

// BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-01): the November 17 Base → Arbitrum shape on the MOCKED harness. The fill is observed quickly, but
// success waits for BOTH safe heads (Arbitrum's `safe` lags while its batch reaches L1): DESTINATION_OBSERVED + ROUTER_AWAITING_FINALITY, no
// evidence, still observed. A failing RPC read while waiting changes nothing durable; once the destination safe head passes the fill, the same
// observation reconciles with the same hashes. Nothing is sent again at any point.
describe('BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 destination observed, finality pending, then reconciled', () => {
  it('waits for the safe heads without weakening them, survives an RPC failure, and reconciles with the recorded evidence', async () => {
    const { service, h, dir } = await setup({ arbitrumSafeLagBlocks: 100_000 }), w = workflow();
    const run = await reviewed(service, w);
    await deposit(service, h, run.id, w);
    const observed = await until(service, h, run.id, 'DESTINATION_OBSERVED');
    const sends = h.counters.sends;
    expect(observed).toMatchObject({ phase: 'DESTINATION_OBSERVED', verdict: 'PENDING', evidence: null });
    const waiting = await service.observe(run.id);
    expect(waiting).toMatchObject({ phase: 'DESTINATION_OBSERVED', verdict: 'PENDING', error: 'ROUTER_AWAITING_FINALITY', evidence: null });
    expect(waiting.destination).toMatchObject({ transactionHash: observed.destination!.transactionHash, safe: false });
    expect(routerNeedsObservation(waiting)).toBe(true);
    // A provider or RPC outage while waiting: the observation fails, the durable record (fill, hashes, phase) is unchanged.
    const failing = createRouterService({ storage: createFileExecutionStorage(dir, 'ROUTER_BUSY'), sourceRpc: h.baseRpc, providers: h.providers, provenance: 'MOCKED',
      destinationRpc: async (method, params) => { if (method === 'eth_getBlockByNumber' && params[0] === 'safe') throw Error('PUBLIC_RPC_UNAVAILABLE'); return h.arbitrumRpc(method, params); },
      executionEnabled: true, now: h.clock, mockedCodePins: ROUTER_MOCK_CODE_PINS });
    expect(await failing.observe(run.id)).toMatchObject({ phase: 'DESTINATION_OBSERVED', observation: { outcome: 'TEMPORARY_FAILURE', reason: 'PUBLIC_RPC_UNAVAILABLE' } });
    const after = await service.load(run.id);
    expect(after).toMatchObject({ phase: 'DESTINATION_OBSERVED', verdict: 'PENDING', evidence: null });
    expect(after.destination!.transactionHash).toBe(observed.destination!.transactionHash);
    expect(after.attempts.map(a => a.transactionHash)).toEqual(observed.attempts.map(a => a.transactionHash));
    // The destination safe head passes the fill: success, with the same source and destination transactions as evidence.
    h.controls.arbitrumSafeLag = 0; h.advance(5);
    const reconciled = await service.observe(run.id);
    expect(reconciled).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', error: null });
    expect(reconciled.destination).toMatchObject({ transactionHash: observed.destination!.transactionHash, safe: true });
    expect(reconciled.evidence!.transactions.map(t => t.transactionHash)).toEqual([...observed.attempts.map(a => a.transactionHash), observed.destination!.transactionHash]);
    expect(routerNeedsObservation(reconciled)).toBe(false);
    expect(h.counters.sends).toBe(sends);
  });
});

it('falls back after an unsigned LI.FI simulation revert only when the owner allowed direct Across', async () => {
  const h = createRouterHarness();
  let status = '0x2';
  const baseRpc: typeof h.baseRpc = async (method, params) => {
    const value = await h.baseRpc(method, params);
    if (method === 'eth_simulateV1' && JSON.stringify(params).toLowerCase().includes(SRC.lifiDiamond)) {
      const blocks = value as { calls: { status: string }[] }[];
      blocks[0]!.calls.at(-1)!.status = status;
    }
    return value;
  };
  const { service } = await setup({}, { h: { ...h, baseRpc } });
  await expect(service.simulate(workflow(), ROUTER_OWNER)).rejects.toThrow('ROUTER_SIMULATION_INVALID');
  status = '0x0';
  const result = await service.simulate(workflow(), ROUTER_OWNER);
  expect(result).toMatchObject({ phase: 'PREPARED', authorization: null, attempts: [], review: {
    selection: { selected: 'across', considered: [{ provider: 'lifi', outcome: 'REFUSED', code: 'ROUTER_SIMULATION_DEPOSIT_REVERTED' },
      { provider: 'across', outcome: 'SELECTED' }] }, approvals: [{ spender: SRC.spokePool }] } });
  await expect(service.simulate(workflow({ routing: 'LIFI' }), ROUTER_OWNER)).rejects.toThrow('ROUTER_SIMULATION_DEPOSIT_REVERTED');
});
