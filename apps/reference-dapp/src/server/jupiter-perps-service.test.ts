// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the Jupiter Perps coordinator. MOCKED: closed replays of read-only mainnet transcripts re-keyed to an
 * in-memory disposable wallet (the registry's API signer is replaced by a disposable test key so the re-made signatures verify), and an
 * in-process chain double for observation. Nothing reaches a public network, no real key signs and no transaction is submitted anywhere.
 */
vi.mock('@defi-workflow-engine/action-registry', async importOriginal => {
  const real = await importOriginal<typeof import('@defi-workflow-engine/action-registry')>();
  return { ...real, JUPITER_PERPS_MAINNET: Object.freeze({ ...real.JUPITER_PERPS_MAINNET, apiSigner: 'BixwUT85XuDcFddsvunD6WZi86fHoSSc82Jp9qpf2PH1' }) };
});
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { perpsChainDouble, perpsPositionsTranscript, perpsReplay, perpsScenario, perpsTestWallet, perpsWorkflow, rekeyed, type PerpsCall,
  type PerpsChainOptions } from '../../../../packages/reference-compiler/test/jupiter-perps-replay';
import { FLOWS, disabledCode, flowMode } from '../../backend/flows';
import { semanticWorkflowFeeBasis } from '../platform-fee/semantic-basis';
import { createJupiterPerpsHttp } from './jupiter-perps-http';
import { createJupiterPerpsService, jupiterPerpsExecutionEnabled, jupiterPerpsMode, type JupiterPerpsRecord } from './jupiter-perps-service';
import { createFileExecutionStorage, type ExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { jupiterPerpsRefusal } from '../domain/jupiter-perps-presentation';
import { cryptoReviewContext } from '../domain/crypto-action-picker';
import { executionExplorer, projectExecutionLifecycle, type ExecutionLifecycleSource } from '../domain/execution-lifecycle';
import { projectExecutionEvidence } from '../domain/execution-evidence';
import { JUPITER_PERPS_STATUS_LABEL, jupiterPerpsConfirmation, jupiterPerpsStatus, type JupiterPerpsRunFacts } from '../domain/jupiter-perps-lifecycle';
import { portuguese } from '../i18n/pt';
import { projectDashboardRecord } from '../lib/dashboard/record-projection';
import { dashboardRunTitle } from '../lib/dashboard/run-mapping';
import type { DashboardRunDetail } from '../lib/dashboard/types';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

type Execute = (body: Record<string, unknown>) => { status: number; body: unknown };
/**
 * One coordinator on a re-keyed transcript: the recorded Simulate and Prepare answers replay once each (anything else fails), the execute
 * endpoint is the test's own double, and observation reads `stage.chain` once the test sets it.
 */
async function perps(id: string, options: { executionEnabled?: boolean; execute?: Execute; storage?: (dir: string) => ExecutionStorage } = {}) {
  const wallet = perpsTestWallet(), scenario = rekeyed(perpsScenario(id), wallet.owner), executed: Record<string, unknown>[] = [];
  const replay = perpsReplay([...scenario.simulate, ...scenario.prepare], { execute: body => {
    executed.push(body);
    return (options.execute ?? (b => ({ status: 200, body: { action: b.action, txid: stage.signature } })))(body);
  } });
  const stage: { now: number; chain: ((method: string, params: readonly unknown[]) => Promise<unknown>) | null; signature: string | null } =
    { now: scenario.now, chain: null, signature: null };
  const rpc = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    if (stage.chain) return stage.chain(method, params);
    // The coordinator's own cluster check before the wallet is asked (the transcripts carry only the compiler's).
    try { return await replay.rpc(method, params); } catch (cause) { if (method === 'getGenesisHash') return P.genesisHash; throw cause; }
  };
  const journalDir = await mkdtemp(join(tmpdir(), 'flofi-jupiter-perps-'));
  const service = createJupiterPerpsService({ rpc, http: replay.http, ...options.storage ? { storage: options.storage(journalDir) } : { journalDir }, provenance: 'MOCKED',
    executionEnabled: options.executionEnabled ?? true, now: () => stage.now });
  const workflow = perpsWorkflow(scenario.fields);
  /** Simulate and accept the Review at the recorded instant. */
  const reviewed = async () => {
    const simulated = await service.simulate(workflow, wallet.owner);
    return service.review(simulated.id, simulated.review.commitment, workflow);
  };
  /** The freshly prepared transaction, at the instant the Prepare transcript was recorded. */
  const begin = async (recordId: string) => { stage.now = scenario.now2!; return service.begin(recordId, wallet.owner, workflow); };
  /** Sign with the disposable test wallet five seconds later (inside the signing window) and submit. */
  const submit = async (recordId: string, unsigned: string, sign: (unsigned: string) => string = u => wallet.sign(u)) => {
    const signed = sign(unsigned);
    stage.now += 5_000;
    stage.signature = signatureOf(signed);
    return service.submit(recordId, signed);
  };
  /** Put the submitted transaction on the chain double (or leave it absent) and observe. */
  const observe = async (record: JupiterPerpsRecord, chain: PerpsChainOptions = {}) => {
    const attempt = record.attempt!, simulation = scenario.prepare.find(c => c.port === 'rpc' && c.method === 'simulateTransaction') as Extract<PerpsCall, { port: 'rpc' }>;
    const addresses = (simulation.params[1] as { accounts: { addresses: string[] } }).accounts.addresses;
    const positionAccount = (simulation.result as { value: { accounts: unknown[] } }).value.accounts[addresses.indexOf(record.review.position)] ?? null;
    stage.chain = perpsChainDouble({ review: record.review, prepared: attempt.prepared, signed: { signature: attempt.signature!, transaction: attempt.transaction! },
      wallet, positionAccount, signedAt: stage.now }, chain).rpc;
    return service.observe(record.id);
  };
  return { service, wallet, scenario, workflow, replay, executed, stage, reviewed, begin, submit, observe };
}
/** The owner's signature (slot 0) of a signed transaction, base58: the transaction id Jupiter's execute endpoint answers. */
function signatureOf(signedBase64: string): string {
  const bytes = Buffer.from(signedBase64, 'base64').subarray(1, 65), alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let value = BigInt('0x' + bytes.toString('hex')), out = '';
  while (value > 0n) { out = alphabet[Number(value % 58n)]! + out; value /= 58n; }
  for (const byte of bytes) { if (byte !== 0) break; out = '1' + out; }
  return out;
}

describe('Jupiter Perps coordinator (MOCKED re-keyed transcripts)', () => {
  it('opens a position: Review, a freshly prepared transaction, one submission through the execute endpoint, reconciliation and evidence', async () => {
    const s = await perps('open-short-btc'), record = await s.reviewed();
    expect(record).toMatchObject({ operation: 'open', provenance: 'MOCKED', evidenceClass: 'MOCKED', verdict: 'PENDING', attempt: null, authorization: record.review.commitment });
    const begin = await s.begin(record.id);
    expect(begin).toMatchObject({ walletChain: 'solana:mainnet', record: { attempt: { state: 'PREPARED', signature: null, transaction: null } } });
    expect(Date.parse(begin.signBy) - s.stage.now).toBe(P.signWindowSeconds * 1000);
    const submitted = await s.submit(record.id, begin.unsignedTransaction);
    expect(submitted.attempt).toMatchObject({ state: 'PENDING', signature: s.stage.signature });
    // Exactly one submission, through Jupiter's execute endpoint, of exactly the bytes the coordinator verified.
    expect(s.executed).toEqual([{ action: 'increase-position', serializedTxBase64: submitted.attempt!.transaction }]);
    expect(s.replay.unused()).toEqual([]);
    const waiting = await s.observe(submitted, { status: 'confirmed' });
    expect(waiting).toMatchObject({ verdict: 'PENDING', error: 'AWAITING_FINALITY', attempt: { state: 'PENDING' }, evidence: null });
    const observed = await s.observe(submitted);
    expect(observed).toMatchObject({ verdict: 'RECONCILED', error: null, evidenceClass: 'MOCKED', attempt: { state: 'CONFIRMED', reconciled: true },
      spentAmounts: [{ asset: `${P.chain}/token:${P.collateral.mint}`, amount: record.review.open!.input.amount }], receivedAmounts: [],
      evidence: { evidenceClass: 'MOCKED', bundle: { environment: 'MOCKED', outcome: 'RECONCILED' } } });
    expect(observed.observations.at(-1)).toMatchObject({ reason: 'JUPITER_PERPS_TRANSACTION_AND_POSITION_VERIFIED', positionEffect: 'VERIFIED' });
    // A settled run is final: observing again changes nothing and nothing is ever submitted again.
    expect(await s.service.observe(record.id)).toEqual(observed);
    await expect(s.service.submit(record.id, submitted.attempt!.transaction!)).rejects.toThrow('JUPITER_PERPS_WALLET_HANDOFF_NOT_AUTHORIZED');
    expect(s.executed).toHaveLength(1);
    expect(FLOWS['jupiter-perps'].needsObservation(observed)).toBe(false);
    expect(FLOWS['jupiter-perps'].evidence(observed)).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED' });
  });

  it('closes a position in full and states what the owner received', async () => {
    const s = await perps('close-long-eth'), record = await s.reviewed(), begin = await s.begin(record.id);
    const submitted = await s.submit(record.id, begin.unsignedTransaction);
    expect(s.executed).toEqual([{ action: 'decrease-position', serializedTxBase64: submitted.attempt!.transaction }]);
    const observed = await s.observe(submitted);
    expect(observed).toMatchObject({ operation: 'close', verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' }, spentAmounts: [],
      receivedAmounts: [{ asset: `${P.chain}/token:${P.collateral.mint}`, amount: record.review.close!.estimatedReceive }] });
    expect(BigInt(observed.receivedAmounts![0]!.amount)).toBeGreaterThanOrEqual(BigInt(record.review.close!.minimumReceive));
  });

  it('a lost execute answer is never resubmitted: the run is observed by the owner signature until it lands or provably cannot', async () => {
    const s = await perps('open-short-btc', { execute: () => { throw new Error('JUPITER_PERPS_API_TIMEOUT'); } });
    const record = await s.reviewed(), begin = await s.begin(record.id), submitted = await s.submit(record.id, begin.unsignedTransaction);
    expect(submitted).toMatchObject({ verdict: 'PENDING', error: 'JUPITER_PERPS_SUBMISSION_UNKNOWN_OBSERVE_EXISTING', submissionError: 'JUPITER_PERPS_API_UNAVAILABLE',
      attempt: { state: 'SUBMISSION_RESULT_UNKNOWN', signature: s.stage.signature } });
    expect(FLOWS['jupiter-perps'].needsObservation(submitted)).toBe(true);
    await expect(s.service.submit(record.id, submitted.attempt!.transaction!)).rejects.toThrow('JUPITER_PERPS_WALLET_HANDOFF_NOT_AUTHORIZED');
    await expect(s.service.begin(record.id, s.wallet.owner, s.workflow)).rejects.toThrow('JUPITER_PERPS_EXISTING_ATTEMPT_OBSERVE_ONLY');
    // Absent, but the prepared blockhash could still land: nothing is concluded.
    const waiting = await s.observe(submitted, { status: null });
    expect(waiting).toMatchObject({ verdict: 'PENDING', error: 'JUPITER_PERPS_TRANSACTION_NOT_OBSERVED', attempt: { state: 'SUBMISSION_RESULT_UNKNOWN' } });
    // It landed after all: the same run reconciles, with no second submission.
    const landed = await s.observe(submitted);
    expect(landed).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
    expect(s.executed).toHaveLength(1);
  });

  // Build 008 (PR #276 residual finding 4): whatever the execute endpoint answers after the one submission — a provider error, a rate limit, a
  // malformed body or another transaction id — the run is "result unknown, observe", never confirmed and never submitted again.
  it.each([
    ['a provider error', { status: 503, body: null }], ['a rate limit', { status: 429, body: { error: 'too many requests' } }],
    ['a malformed answer', { status: 200, body: null }], ['another transaction id', { status: 200, body: { txid: '1'.repeat(88) } }],
  ] as const)('an execute answer that is %s is never a confirmation nor a second submission', async (_label, answer) => {
    const s = await perps('open-short-btc', { execute: () => answer });
    const record = await s.reviewed(), begin = await s.begin(record.id), submitted = await s.submit(record.id, begin.unsignedTransaction);
    expect(submitted).toMatchObject({ verdict: 'PENDING', error: 'JUPITER_PERPS_SUBMISSION_UNKNOWN_OBSERVE_EXISTING', attempt: { state: 'SUBMISSION_RESULT_UNKNOWN', signature: s.stage.signature } });
    expect(submitted.submissionError).toMatch(/^JUPITER_PERPS_(API_UNAVAILABLE|API_RESPONSE_INVALID|EXECUTE_ANSWER_INVALID)$/);
    await expect(s.service.submit(record.id, submitted.attempt!.transaction!)).rejects.toThrow('JUPITER_PERPS_WALLET_HANDOFF_NOT_AUTHORIZED');
    expect(s.executed).toHaveLength(1);
    // Only the chain decides: absent while the blockhash can still land, it stays pending.
    expect(await s.observe(submitted, { status: null })).toMatchObject({ verdict: 'PENDING', attempt: { state: 'SUBMISSION_RESULT_UNKNOWN' } });
    expect(s.executed).toHaveLength(1);
  });

  it('NOT_EXECUTED only on the absence proof past the prepared block height', async () => {
    const s = await perps('open-short-btc', { execute: () => ({ status: 503, body: null }) });
    const record = await s.reviewed(), begin = await s.begin(record.id), submitted = await s.submit(record.id, begin.unsignedTransaction);
    expect(submitted.attempt!.state).toBe('SUBMISSION_RESULT_UNKNOWN');
    const height = submitted.attempt!.prepared.absentAfterBlockHeight;
    expect((await s.observe(submitted, { status: null, blockHeight: height })).verdict).toBe('PENDING');
    // MASTER-003 P03: past it, but from a node that no longer keeps the attempt's window: nothing is proven.
    expect(await s.observe(submitted, { status: null, blockHeight: height + 1, pruned: true })).toMatchObject({ verdict: 'PENDING', attempt: { state: 'SUBMISSION_RESULT_UNKNOWN' } });
    await expect(s.begin(record.id)).rejects.toThrow('JUPITER_PERPS_EXISTING_ATTEMPT_OBSERVE_ONLY');
    const expired = await s.observe(submitted, { status: null, blockHeight: height + 1 });
    expect(expired).toMatchObject({ verdict: 'NOT_EXECUTED', error: 'JUPITER_PERPS_TRANSACTION_EXPIRED_NOT_EXECUTED', authorization: null, evidence: null,
      attempt: { state: 'NOT_FOUND', reconciled: false } });
    expect(expired.spentAmounts).toBeUndefined();
    expect(s.executed).toHaveLength(1);
  });

  it('a failed transaction is REVERTED, never a completed position', async () => {
    const s = await perps('open-short-btc'), record = await s.reviewed(), begin = await s.begin(record.id);
    const submitted = await s.submit(record.id, begin.unsignedTransaction);
    const amount = BigInt(record.review.open!.input.amount);
    const failed = await s.observe(submitted, { err: { InstructionError: [3, { Custom: 6021 }] }, usdc: [amount * 5n, amount * 5n] });
    expect(failed).toMatchObject({ verdict: 'DIVERGENT', error: 'JUPITER_PERPS_TRANSACTION_FAILED', attempt: { state: 'REVERTED', reconciled: false }, evidence: null });
  });

  it('sends nothing for a late signature, a foreign signature or changed bytes', async () => {
    const late = await perps('open-short-btc'), a = await late.reviewed(), begun = await late.begin(a.id);
    late.stage.now += P.signWindowSeconds * 1000;
    const refused = await late.submit(a.id, begun.unsignedTransaction);
    expect(refused).toMatchObject({ verdict: 'PENDING', notSubmitted: true, error: 'JUPITER_PERPS_SIGN_WINDOW_EXPIRED', authorization: null,
      attempt: { state: 'CANCELLED', signature: null, transaction: null } });
    expect(late.executed).toEqual([]);

    const foreign = await perps('open-short-btc'), b = await foreign.reviewed(), other = perpsTestWallet('someone-else');
    const second = await foreign.begin(b.id);
    expect(await foreign.submit(b.id, second.unsignedTransaction, unsigned => other.sign(unsigned)))
      .toMatchObject({ notSubmitted: true, error: 'JUPITER_PERPS_SIGNATURE_INVALID', attempt: { state: 'CANCELLED' } });
    expect(foreign.executed).toEqual([]);

    const changed = await perps('open-short-btc'), c = await changed.reviewed(), third = await changed.begin(c.id);
    const tampered = (unsigned: string) => { const bytes = Buffer.from(changed.wallet.sign(unsigned), 'base64'); bytes[bytes.length - 1]! ^= 1; return bytes.toString('base64'); };
    expect(await changed.submit(c.id, third.unsignedTransaction, tampered)).toMatchObject({ notSubmitted: true, error: 'JUPITER_PERPS_TRANSACTION_CHANGED', attempt: { state: 'CANCELLED' } });
    expect(changed.executed).toEqual([]);
    // A cancelled attempt is final for its run: a new transaction needs a new Simulate and Review.
    await expect(changed.service.begin(c.id, changed.wallet.owner, changed.workflow)).rejects.toThrow('JUPITER_PERPS_REVIEW_REQUIRED');
  });

  it('Build 003: a storage failure while claiming the verified signature is never reported as a wallet change; changed bytes still are', async () => {
    // File storage whose signature claim fails like a lost database connection; everything else is the real storage.
    const failing = (dir: string): ExecutionStorage => {
      const base = createFileExecutionStorage(dir, 'JUPITER_PERPS_BUSY');
      const log = new Proxy(base.log, { get(target, property) {
        if (property === 'create') return async (name: string, bytes: Uint8Array) => { if (name.endsWith('-signature')) throw new Error('Connection terminated unexpectedly'); return target.create(name, bytes); };
        const value = Reflect.get(target, property) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      } });
      return { log, leases: base.leases };
    };
    const s = await perps('open-short-btc', { storage: failing }), record = await s.reviewed(), begun = await s.begin(record.id);
    const refused = await s.submit(record.id, begun.unsignedTransaction);
    expect(refused).toMatchObject({ notSubmitted: true, authorization: null, error: 'JUPITER_PERPS_SUBMISSION_CHECK_UNAVAILABLE', attempt: { state: 'CANCELLED', signature: null },
      walletDiagnostic: { code: 'JUPITER_PERPS_SUBMISSION_CHECK_UNAVAILABLE', error: { cause: 'Error' } } });
    expect(s.executed).toEqual([]);
    expect(jupiterPerpsRefusal('JUPITER_PERPS_SUBMISSION_CHECK_UNAVAILABLE')).toMatch(/^Your wallet signed the transaction you reviewed, but FloFi could not record it/);
    // A wallet change is the wallet's, never Jupiter's answer.
    expect(jupiterPerpsRefusal('JUPITER_PERPS_TRANSACTION_CHANGED')).toMatch(/^Your wallet returned a different transaction than the one you reviewed/);
    expect(portuguese[jupiterPerpsRefusal('JUPITER_PERPS_SUBMISSION_CHECK_UNAVAILABLE')!]).toBeTruthy();
    expect(portuguese[jupiterPerpsRefusal('JUPITER_PERPS_TRANSACTION_CHANGED')!]).toBeTruthy();
  });

  it('a wallet refusal records that nothing was sent', async () => {
    const s = await perps('open-short-btc'), record = await s.reviewed(), begin = await s.begin(record.id);
    const refused = await s.service.walletFailure(begin.record.id, { stage: 'SIGN', code: 'JUPITER_PERPS_WALLET_REJECTED', error: { message: 'User rejected the request.' } });
    expect(refused).toMatchObject({ notSubmitted: true, error: 'JUPITER_PERPS_WALLET_REJECTED', authorization: null, attempt: { state: 'CANCELLED', signature: null } });
    await expect(s.service.walletFailure(record.id, { stage: 'SIGN', code: 'NOT_A_PERPS_CODE', error: null })).rejects.toThrow('JUPITER_PERPS_DIAGNOSTIC_INVALID');
    expect(await s.service.observe(record.id)).toEqual(refused);
    expect(s.executed).toEqual([]);
  });

  it('Review binds the owner, the commitment and the semantic workflow; owner execution is a separate opt-in', async () => {
    const s = await perps('open-short-btc', { executionEnabled: false });
    const simulated = await s.service.simulate(s.workflow, s.wallet.owner);
    await expect(s.service.review(simulated.id, '0x' + '0'.repeat(64), s.workflow)).rejects.toThrow('JUPITER_PERPS_AUTHORIZATION_REPLACED');
    const edited: SemanticWorkflow = { ...s.workflow, revision: 2 };
    await expect(s.service.review(simulated.id, simulated.review.commitment, edited)).rejects.toThrow('JUPITER_PERPS_SEMANTIC_REVISION_CHANGED');
    const record = await s.service.review(simulated.id, simulated.review.commitment, s.workflow);
    await expect(s.service.begin(record.id, s.wallet.owner, s.workflow)).rejects.toThrow('JUPITER_PERPS_MAINNET_EXECUTION_NOT_ENABLED');
    await expect(s.service.submit(record.id, 'AAAA')).rejects.toThrow('JUPITER_PERPS_MAINNET_EXECUTION_NOT_ENABLED');
    expect(await s.service.invalidate(record.id)).toMatchObject({ authorization: null, error: 'JUPITER_PERPS_SEMANTIC_EDIT_REQUIRES_REVIEW' });

    const enabled = await perps('open-short-btc'), ok = await enabled.reviewed();
    await expect(enabled.service.begin(ok.id, perpsTestWallet('someone-else').owner, enabled.workflow)).rejects.toThrow('JUPITER_PERPS_WRONG_OWNER');
    enabled.stage.now = Date.parse(ok.review.expiresAt);
    await expect(enabled.service.begin(ok.id, enabled.wallet.owner, enabled.workflow)).rejects.toThrow('JUPITER_PERPS_REVIEW_EXPIRED');
    expect(enabled.executed).toEqual([]);
  });

  it('refuses a workflow that composes a Perps step with anything else, and the protocol\'s own refusals stay its own', async () => {
    const s = await perps('open-short-btc'), node = s.workflow.nodes[0]!;
    await expect(s.service.simulate({ ...s.workflow, nodes: [node, { ...node, nodeId: 'node-002' }] }, s.wallet.owner)).rejects.toThrow();
    const minimum = await perps('refused-minimum');
    await expect(minimum.service.simulate(minimum.workflow, minimum.wallet.owner)).rejects.toThrow('JUPITER_PERPS_COLLATERAL_BELOW_MINIMUM');
  });

  it('reads the owner\'s positions through the API only, never the execute endpoint', async () => {
    const transcript = perpsPositionsTranscript(), replay = perpsReplay(transcript.calls);
    const service = createJupiterPerpsService({ rpc: replay.rpc, http: replay.http, journalDir: await mkdtemp(join(tmpdir(), 'flofi-jupiter-perps-')), provenance: 'MOCKED',
      executionEnabled: false, now: () => Date.parse('2026-12-08T00:00:00.000Z') });
    const read = await service.positions(transcript.owner);
    expect(read).toMatchObject({ owner: transcript.owner, provenance: 'MOCKED', source: 'JUPITER_PERPS_API', observedAt: '2026-12-08T00:00:00.000Z' });
    expect(read.positions.length).toBeGreaterThan(0);
    for (const p of read.positions) expect(P.markets.map(m => m.asset)).toContain(p.market);
    expect(replay.log).toEqual(['GET /positions']);
    await expect(service.positions('not-an-address')).rejects.toThrow();
  });
});

describe('Jupiter Perps deployment gates, transport and fee treatment', () => {
  it('is off by default; live enables the read-only surfaces and owner execution is its own approval', () => {
    expect(jupiterPerpsMode({})).toBe('off');
    expect(jupiterPerpsMode({ GRYLOO_JUPITER_PERPS: 'true' })).toBe('off');
    expect(jupiterPerpsMode({ GRYLOO_JUPITER_PERPS: 'live' })).toBe('live');
    expect(jupiterPerpsExecutionEnabled({ GRYLOO_JUPITER_PERPS: 'live' })).toBe(false);
    expect(jupiterPerpsExecutionEnabled({ GRYLOO_JUPITER_PERPS_OWNER_EXECUTION: 'true' })).toBe(false);
    expect(jupiterPerpsExecutionEnabled({ GRYLOO_JUPITER_PERPS_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' })).toBe(true);
    expect(flowMode('jupiter-perps', {})).toBe('off');
    expect(flowMode('jupiter-perps', { GRYLOO_JUPITER_PERPS: 'live', VERCEL: '1' })).toBe('live');
    expect(disabledCode('jupiter-perps')).toBe('JUPITER_PERPS_PUBLIC_MAINNET_NOT_ENABLED');
    expect(() => FLOWS['jupiter-perps'].transport('harness', {})).toThrow('JUPITER_PERPS_CONFIGURATION_INVALID');
    expect(() => FLOWS['jupiter-perps'].transport('live', { GRYLOO_SOLANA_RPC_URL: 'http://plain.example' })).toThrow('JUPITER_PERPS_RPC_CONFIGURATION_INVALID');
  });

  it('exposes the strict Solana method surface plus the read-only positions', () => {
    const methods = FLOWS['jupiter-perps'].methods, id = 'jperp-' + 'a'.repeat(32), owner = perpsTestWallet().owner;
    expect(Object.keys(methods).sort()).toEqual(['begin', 'info', 'invalidate', 'observe', 'positions', 'review', 'simulate', 'status', 'submit', 'walletFailure']);
    expect(methods.positions).toMatchObject({ mutates: false });
    expect(methods.positions!.validate([owner])).toBe(true);
    expect(methods.positions!.validate(['0x' + '1'.repeat(40)])).toBe(false);
    expect(methods.submit!.validate([id, 'AAAA'])).toBe(true);
    expect(methods.submit!.validate(['jlend-' + 'a'.repeat(32), 'AAAA'])).toBe(false);
  });

  it('the transport reaches only the documented routes and never repeats an execute call', async () => {
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: { method: string }) => { calls.push({ url, method: init.method }); return new Response('upstream', { status: 503 }); });
    const http = createJupiterPerpsHttp('https://perps.invalid/v2'), owner = perpsTestWallet().owner;
    await expect(http({ method: 'GET', path: '/markets' })).rejects.toThrow('JUPITER_PERPS_API_PATH_DENIED');
    await expect(http({ method: 'POST', path: '/positions', body: {} })).rejects.toThrow('JUPITER_PERPS_API_PATH_DENIED');
    await expect(http({ method: 'GET', path: '/positions', query: { walletAddress: owner, extra: owner } })).rejects.toThrow('JUPITER_PERPS_API_REQUEST_INVALID');
    await expect(http({ method: 'GET', path: '/positions', query: { walletAddress: 'x&admin=1' } })).rejects.toThrow('JUPITER_PERPS_API_REQUEST_INVALID');
    expect(calls).toEqual([]);
    // The answer is handed back uninterpreted (the compiler decides what a status means).
    expect(await http({ method: 'POST', path: '/transaction/execute', body: { action: 'increase-position', serializedTxBase64: 'AAAA' } })).toEqual({ status: 503, body: null });
    expect(calls).toEqual([{ url: 'https://perps.invalid/v2/transaction/execute', method: 'POST' }]);
    // A read may be asked once more after a transient answer.
    expect(await http({ method: 'GET', path: '/positions', query: { walletAddress: owner } })).toEqual({ status: 503, body: null });
    expect(calls.slice(1)).toEqual([{ url: `https://perps.invalid/v2/positions?walletAddress=${owner}`, method: 'GET' }, { url: `https://perps.invalid/v2/positions?walletAddress=${owner}`, method: 'GET' }]);
    // An operator's pause stops the execute call at the network boundary.
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'true');
    await expect(http({ method: 'POST', path: '/transaction/execute', body: { action: 'increase-position', serializedTxBase64: 'AAAA' } })).rejects.toThrow();
    expect(calls).toHaveLength(3);
  });

  it('charges no FloFi fee on a Perps step: neither on the collateral nor on the leveraged notional', () => {
    for (const id of ['open-short-btc', 'close-long-eth']) {
      const basis = semanticWorkflowFeeBasis(perpsWorkflow(perpsScenario(id).fields) as never, { flow: 'jupiter-perps' });
      expect(basis).toMatchObject({ status: 'NOT_APPLICABLE', lines: [], reason: 'PLATFORM_FEE_NO_FEEABLE_PRINCIPAL' });
    }
  });
});

/**
 * Build C: what the owner reads at each durable stage of a run (the seven statuses), the Chat's confirmation and the Execution History
 * projection, all from the coordinator's own records (MOCKED replay; nothing reaches a network and nothing here proves a mainnet trade).
 */
describe('Jupiter Perps lifecycle: status, Chat confirmation and Execution History (MOCKED re-keyed transcripts)', () => {
  const context = cryptoReviewContext('Solana');
  const source = (record: JupiterPerpsRecord, submitAttempted = false) => ({ kind: 'solana-perps',
    state: { record, busy: false, signing: false, recovered: false, error: null, submitAttempted } }) as unknown as ExecutionLifecycleSource;
  const label = (record: JupiterPerpsRecord, submitAttempted = false) =>
    projectExecutionLifecycle(record.review.workflow as never, context, source(record, submitAttempted)).steps.flatMap(step => step.operations).at(-1)?.label;

  it('an open goes from awaiting signature to position opened only once the transaction and the position are verified', async () => {
    const s = await perps('open-short-btc'), record = await s.reviewed();
    // Simulated and reviewed only: no attempt exists, so nothing is said about a request.
    expect(jupiterPerpsStatus(record)).toBeNull();
    expect(jupiterPerpsConfirmation(record, 'EN')).toBeNull();
    const begin = await s.begin(record.id);
    expect(jupiterPerpsStatus(begin.record)).toBe('AWAITING_SIGNATURE');
    expect(label(begin.record)).toBe('Awaiting signature');
    const submitted = await s.submit(record.id, begin.unsignedTransaction);
    expect(jupiterPerpsStatus(submitted)).toBe('AWAITING_PROTOCOL_EXECUTION');
    expect(label(submitted)).toBe('Awaiting protocol execution');
    // Delayed keeper execution: confirmed but not finalized is still awaiting, with no amount and no completion claimed.
    const waiting = await s.observe(submitted, { status: 'confirmed' });
    expect(jupiterPerpsStatus(waiting)).toBe('AWAITING_PROTOCOL_EXECUTION');
    expect(jupiterPerpsConfirmation(waiting, 'EN')!.text).toMatch(/^Awaiting protocol execution: .*nothing is sent again\.$/);
    const observed = await s.observe(submitted);
    expect(jupiterPerpsStatus(observed)).toBe('POSITION_OPENED');
    expect(label(observed)).toBe('Position opened');
    const said = jupiterPerpsConfirmation(observed, 'EN')!;
    expect(said.text).toBe(`Position opened: Short BTC-PERP on Jupiter Perps. You paid ${Number(record.review.open!.input.amount) / 1e6} USDC of collateral.`);
    expect(said.notes).toEqual(['Verified from the finalized transaction and the position account on Solana mainnet.']);
    expect(jupiterPerpsConfirmation(observed, 'PT')!.text).toMatch(/^Posição aberta: Short BTC-PERP na Jupiter Perps\. Você pagou [0-9,]+ USDC de colateral\.$/);
    // The same record, observed again, says the same thing: there is one outcome per run.
    expect(jupiterPerpsConfirmation(await s.service.observe(record.id), 'EN')).toEqual(said);
  });

  it('a close reads position closed with the USDC actually received', async () => {
    const s = await perps('close-long-eth'), record = await s.reviewed(), begin = await s.begin(record.id);
    const observed = await s.observe(await s.submit(record.id, begin.unsignedTransaction));
    expect(jupiterPerpsStatus(observed)).toBe('POSITION_CLOSED');
    expect(label(observed)).toBe('Position closed');
    expect(jupiterPerpsConfirmation(observed, 'EN')!.text).toMatch(/^Position closed: Long ETH-PERP on Jupiter Perps\. You received [0-9.]+ USDC\.$/);
  });

  it('an unknown submission is not yet verified, an expired request failed, and neither is ever a position', async () => {
    const s = await perps('open-short-btc', { execute: () => ({ status: 503, body: null }) });
    const record = await s.reviewed(), begin = await s.begin(record.id), submitted = await s.submit(record.id, begin.unsignedTransaction);
    expect(jupiterPerpsStatus(submitted)).toBe('OUTCOME_NOT_VERIFIED');
    expect(label(submitted)).toBe('Outcome not yet verified');
    expect(jupiterPerpsConfirmation(submitted, 'EN')!.text).toMatch(/^Outcome not yet verified: .*Nothing is sent again/);
    const height = submitted.attempt!.prepared.absentAfterBlockHeight;
    expect(jupiterPerpsStatus(await s.observe(submitted, { status: null, blockHeight: height }))).toBe('OUTCOME_NOT_VERIFIED');
    const expired = await s.observe(submitted, { status: null, blockHeight: height + 1 });
    expect(jupiterPerpsStatus(expired)).toBe('FAILED_OR_REJECTED');
    expect(label(expired)).toBe('Failed or rejected');
    expect(jupiterPerpsConfirmation(expired, 'EN')!.text).toBe('Failed: the request expired without executing. Nothing moved and no position changed.');
    expect(s.executed).toHaveLength(1);
  });

  it('a wallet refusal is rejected with nothing sent; a submit whose answer was lost is never shown as merely awaiting a signature', async () => {
    const s = await perps('open-short-btc'), record = await s.reviewed(), begin = await s.begin(record.id);
    expect(jupiterPerpsStatus(begin.record, true)).toBe('OUTCOME_NOT_VERIFIED');
    expect(label(begin.record, true)).toBe('Outcome not yet verified');
    const refused = await s.service.walletFailure(begin.record.id, { stage: 'SIGN', code: 'JUPITER_PERPS_WALLET_REJECTED', error: { message: 'User rejected the request.' } });
    expect(jupiterPerpsStatus(refused)).toBe('FAILED_OR_REJECTED');
    expect(label(refused)).toBe('Failed or rejected');
    expect(jupiterPerpsConfirmation(refused, 'EN')!.text).toBe('Rejected: you declined the request in your wallet. Nothing was sent and no position changed.');
    expect(s.executed).toHaveLength(0);
  });

  it('never says a position without the reconciler evidence, and words every status in both languages', () => {
    const facts = (patch: Partial<JupiterPerpsRunFacts>): JupiterPerpsRunFacts => ({ operation: 'open', verdict: 'PENDING', attempt: { state: 'PENDING', signature: 'sig', reconciled: false },
      review: { marketLabel: 'SOL-PERP', side: 'long' }, observations: [], ...patch });
    expect(jupiterPerpsStatus(facts({ attempt: { state: 'SUBMITTING', signature: 'sig', reconciled: false } }))).toBe('REQUEST_SUBMITTED');
    // A verdict alone, a confirmed attempt alone or an observation alone is not completion.
    expect(jupiterPerpsStatus(facts({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', signature: 'sig', reconciled: true } }))).toBe('OUTCOME_NOT_VERIFIED');
    expect(jupiterPerpsStatus(facts({ verdict: 'RECONCILED', attempt: { state: 'PENDING', signature: 'sig', reconciled: false }, observations: [{ verdict: 'RECONCILED', reason: 'X' }] }))).toBe('OUTCOME_NOT_VERIFIED');
    expect(jupiterPerpsStatus(facts({ attempt: { state: 'CONFIRMED', signature: 'sig', reconciled: true }, observations: [{ verdict: 'RECONCILED', reason: 'X' }] }))).toBe('OUTCOME_NOT_VERIFIED');
    expect(jupiterPerpsStatus(facts({ verdict: 'DIVERGENT', attempt: { state: 'RECONCILIATION_REQUIRED', signature: 'sig', reconciled: false } }))).toBe('OUTCOME_NOT_VERIFIED');
    expect(jupiterPerpsStatus(facts({ verdict: 'DIVERGENT', attempt: { state: 'REVERTED', signature: 'sig', reconciled: false } }))).toBe('FAILED_OR_REJECTED');
    // A position that changed again after landing (a size change elsewhere, a liquidation) is said as such, without restating its figures.
    const changed = facts({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', signature: 'sig', reconciled: true }, spentAmounts: [{ amount: '20000000' }],
      observations: [{ verdict: 'RECONCILED', reason: 'JUPITER_PERPS_POSITION_CHANGED_AFTER_EXECUTION' }] });
    expect(jupiterPerpsConfirmation(changed, 'EN')).toMatchObject({ status: 'POSITION_OPENED', text: 'Position opened: Long SOL-PERP on Jupiter Perps. You paid 20 USDC of collateral.' });
    // Only the transaction and its USDC are proven then: the position-account verification note is not said.
    expect(jupiterPerpsConfirmation(changed, 'EN')!.notes).toEqual([expect.stringMatching(/^The position changed again after this transaction/)]);
    for (const text of Object.values(JUPITER_PERPS_STATUS_LABEL)) expect(portuguese[text], text).toBeTruthy();
    for (const state of ['PREPARED', 'SUBMITTING', 'PENDING', 'SUBMISSION_RESULT_UNKNOWN', 'REVERTED', 'CANCELLED']) {
      const en = jupiterPerpsConfirmation(facts({ attempt: { state, signature: null, reconciled: false } }), 'EN')!, pt = jupiterPerpsConfirmation(facts({ attempt: { state, signature: null, reconciled: false } }), 'PT')!;
      expect(pt.text, state).not.toBe(en.text);
    }
  });

  it('Execution History projects a reconciled run once, by its own run id and owner, titled by its operation', async () => {
    const s = await perps('open-short-btc'), record = await s.reviewed(), begin = await s.begin(record.id);
    const observed = await s.observe(await s.submit(record.id, begin.unsignedTransaction));
    const run = { flow: 'jupiter-perps', runId: observed.id, ownerAccount: s.wallet.owner };
    const detail = { run, attempts: [], evidence: [], record: JSON.parse(JSON.stringify(observed)), evidenceUnavailable: false, recordUnavailable: false } as unknown as DashboardRunDetail;
    const projected = projectDashboardRecord(detail, context)!;
    expect(projected).toMatchObject({ runKey: observed.id, state: 'complete', completed: 1 });
    const operations = projected.steps.flatMap(step => step.operations);
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({ title: 'Open Short', label: 'Position opened', state: 'confirmed', hash: observed.attempt!.signature });
    // A replayed (MOCKED) run links to no public explorer; a mainnet run's transaction links to its public page.
    expect(operations[0]!.explorer).toBeNull();
    expect(executionExplorer(P.chain, observed.attempt!.signature!)).toMatch(new RegExp(`^https://.*${observed.attempt!.signature}`));
    expect(projected.evidence.wallet).toBe(s.wallet.owner);
    expect(projectExecutionEvidence(source(observed), projected).operations.transaction?.values.map(value => value.label)).toContain('Collateral paid');
    // Another account's history never shows it, and a run of another flow is never read as a perps run.
    expect(projectDashboardRecord({ ...detail, run: { ...run, ownerAccount: P.pool } } as unknown as DashboardRunDetail, context)).toBeNull();
    expect(dashboardRunTitle({ flow: 'jupiter-perps', attempts: [{ step: 'OPEN' }] } as never)).toBe('Open perp position');
    expect(dashboardRunTitle({ flow: 'jupiter-perps', attempts: [{ step: 'CLOSE' }] } as never)).toBe('Close perp position');
    expect(dashboardRunTitle({ flow: 'jupiter-perps', attempts: [] } as never)).toBe('Jupiter Perps position');
  });
});
