// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003: the owner-signed native BTC transfer (`bitcoin-transfer`) on durable cloud state — PostgreSQL run logs, projections,
 * exclusive outpoint claims across runs and backend instances, account isolation, one broadcast, and the worker's reconciliation with the browser
 * gone. MOCKED loopback harness only: in-memory Esplora and UniSat stand-ins behind a stubbed fetch, synthetic keys and outpoints, no network.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLogger, sweep, type WorkHandler } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import { fixtureBitcoinSigner, fixtureBlock, fixtureEsplora, fixtureFunding, FIXTURE_PRIMARY, FIXTURE_SECONDARY, FIXTURE_TIP_HASH,
  FIXTURE_TIP_HEIGHT } from '../src/test-utils/bitcoin-chain-fixture.ts';
import type { BitcoinSpendable, BitcoinTransferBegin, BitcoinTransferRecord } from '../src/server/bitcoin-wallet/transfer-service.ts';
import { createBackend, observeOnly, type FlowResult } from './app.ts';
import { decidePrivacyRequest, openPrivacyRequest, privacyAccess, privacyErase, walletSubject } from '../src/admin/privacy-ops.ts';
import { flowMode } from './flows.ts';

const quiet = createLogger({ service: 'test', sink: () => undefined });
const HARNESS = 'http://127.0.0.1:8552';
// A placeholder bearer value for the in-memory UniSat stand-in (never a credential).
const KEY = 'fixture'.repeat(4);
const ENV = { GRYLOO_BITCOIN_TRANSFER_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_BITCOIN_UNISAT_API_KEY: KEY };
const ACCOUNT = 'acct_' + 'a'.repeat(32), OTHER = 'acct_' + 'b'.repeat(32);
const RECIPIENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
function ok<T>(result: FlowResult): T { if (!result.ok) throw new Error(result.code); return result.value as T; }

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
afterEach(() => { vi.unstubAllGlobals(); });

/** The harness's two Esplora indexers and the UniSat classifier, at the loopback URLs the flow uses in harness mode. */
function chainBehindFetch() {
  const signer = fixtureBitcoinSigner();
  const funding = fixtureFunding(signer.scriptPubKey, ['60000', '30000', '10000']);
  const chain = fixtureEsplora(signer.owner, [funding]);
  const tip = { height: FIXTURE_TIP_HEIGHT, hash: FIXTURE_TIP_HASH };
  const unisat = (url: URL, init?: RequestInit) => {
    if ((init?.headers as Record<string, string> | undefined)?.Authorization !== `Bearer ${KEY}`) return new Response('', { status: 401 });
    const envelope = (data: unknown) => Response.json({ code: 0, msg: 'ok', data });
    const path = url.pathname.replace(/^\/unisat/, '');
    if (path === '/v1/indexer/blockchain/info') return envelope({ chain: 'BITCOIN_MAINNET', blocks: tip.height, headers: tip.height, bestBlockHash: tip.hash });
    if (path === `/v1/indexer/address/${signer.owner}/available-utxo-data`) {
      const list = funding.rows.map(row => ({ txid: row.txid, vout: row.vout, satoshi: row.value, scriptPk: signer.scriptPubKey, height: funding.height,
        inscriptions: [], address: signer.owner }));
      const cursor = Number(url.searchParams.get('cursor') ?? 0);
      return envelope({ cursor, total: list.length, totalConfirmed: list.length, totalUnconfirmed: 0, utxo: list.slice(cursor, cursor + 100) });
    }
    if (path === '/v1/indexer/check/utxo/unlock') return envelope((JSON.parse(String(init?.body)) as unknown[]).map(() => false));
    return new Response('', { status: 404 });
  };
  vi.stubGlobal('fetch', (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin !== HARNESS) throw new Error(`unexpected network access: ${url.origin}`);
    if (url.pathname.startsWith('/unisat/')) return unisat(url, init);
    const secondary = url.pathname.startsWith('/bitcoin-secondary');
    const rest = url.pathname.replace(/^\/bitcoin(-secondary)?/, '') + url.search;
    return chain.fetcher(`${secondary ? FIXTURE_SECONDARY : FIXTURE_PRIMARY}${rest}`, init);
  }) as typeof fetch);
  return { signer, funding, chain, moveTip: (height: number, hash: string) => { tip.height = height; tip.hash = hash; chain.tip(height, hash); } };
}

describe('bitcoin-transfer flow on durable cloud state (MOCKED loopback harness)', () => {
  it('reserves outpoints across backend instances, isolates accounts, broadcasts once and reconciles from the worker', async () => {
    const { signer, chain, moveTip } = chainBehindFetch();
    expect(flowMode('bitcoin-transfer', ENV)).toBe('harness');
    const backend = (holderId: string) => createBackend({ db: t.open(4), env: ENV, logger: quiet, tenantId: 'default', holderId, evidenceStore: null, busyRetries: 3 });
    const web = backend('web-a'), replica = backend('web-b');
    const call = (api: ReturnType<typeof backend>, method: string, ...args: unknown[]) => api.callFlow('bitcoin-transfer', method, args, 'default', null);
    const request = (amount: unknown) => ({ owner: signer.owner, recipient: RECIPIENT, amount, wallet: 'UNISAT' });

    expect(ok<BitcoinSpendable>(await call(web, 'spendable', ACCOUNT, signer.owner))).toMatchObject({ spendableSats: '100000', reservedSats: '0', outputs: 3 });
    // Two tabs/replicas review overlapping transfers; only one may hold the shared outpoints.
    const first = ok<BitcoinTransferRecord>(await call(web, 'simulate', ACCOUNT, request({ kind: 'PERCENT', percent: 100 })));
    const second = ok<BitcoinTransferRecord>(await call(replica, 'simulate', ACCOUNT, request({ kind: 'PERCENT', percent: 100 })));
    ok(await call(web, 'review', first.id, ACCOUNT, first.review.commitment));
    ok(await call(replica, 'review', second.id, ACCOUNT, second.review.commitment));
    const begun = ok<BitcoinTransferBegin>(await call(web, 'begin', first.id, ACCOUNT, signer.owner));
    expect(begun.record.attempt).toMatchObject({ state: 'PREPARED', rawHex: null });
    const refused = await call(replica, 'begin', second.id, ACCOUNT, signer.owner);
    expect(refused.ok).toBe(false);
    expect(['BITCOIN_TRANSFER_OUTPOINT_RESERVED', 'BITCOIN_TRANSFER_INPUTS_CHANGED_SIMULATE_AGAIN']).toContain(!refused.ok && refused.code);
    expect(ok<BitcoinSpendable>(await call(replica, 'spendable', ACCOUNT, signer.owner))).toMatchObject({ spendableSats: '0', reservedSats: '100000' });

    // Another FloFi account never sees or advances this run.
    expect(await call(web, 'status', first.id, OTHER)).toMatchObject({ ok: false, code: 'BITCOIN_TRANSFER_NOT_FOUND' });
    const { finalizedPsbt, raw } = signer.signPlan(first.review.plan);
    expect(await call(web, 'submit', first.id, OTHER, finalizedPsbt)).toMatchObject({ ok: false, code: 'BITCOIN_TRANSFER_NOT_FOUND' });
    expect(chain.posted).toEqual([]);

    const submitted = ok<BitcoinTransferRecord>(await call(replica, 'submit', first.id, ACCOUNT, finalizedPsbt));
    expect(submitted.attempt).toMatchObject({ state: 'PENDING', txid: first.review.plan.txid, broadcasts: 1 });
    expect(chain.posted).toEqual([raw, raw]);
    expect(await call(web, 'submit', first.id, ACCOUNT, finalizedPsbt)).toMatchObject({ ok: false, code: 'BITCOIN_TRANSFER_WALLET_HANDOFF_NOT_AUTHORIZED' });
    expect(chain.posted).toHaveLength(2);

    const projection = async (runId: string) => (await t.open(1).query<{ flow: string; status: string; provenance: string; owner_account: string | null;
      needs_observation: boolean; has_evidence: boolean }>('SELECT flow, status, provenance, owner_account, needs_observation, has_evidence FROM execution_runs WHERE run_id = $1',
    [runId])).rows[0];
    expect(await projection(first.id)).toEqual({ flow: 'bitcoin-transfer', status: 'PENDING', provenance: 'MOCKED', owner_account: null, needs_observation: true,
      has_evidence: false });
    const work = await t.open(1).query<{ kind: string }>("SELECT kind FROM work_items WHERE run_id = $1 AND state IN ('READY', 'LEASED')", [first.id]);
    expect(work.rows.map(row => row.kind)).toContain('reconcile');
    const claims = await t.open(1).query<{ kind: string }>("SELECT kind FROM execution_logs WHERE namespace = 'bitcoin-transfer' AND name LIKE '%.btc-outpoint'");
    expect(claims.rows.length).toBe(first.review.plan.inputs.length);
    expect(new Set(claims.rows.map(row => row.kind))).toEqual(new Set(['INTENT']));

    // The browser is gone: the worker observes on its observer transport (which can never broadcast) until the sixth confirmation.
    const worker = backend('worker');
    // Not yet in a block: retried at the unconfirmed cadence; just before a work item's budget ends, it is handed back to the sweeper (DONE),
    // which re-creates a fresh reconcile item from the run's durable state. Nothing is rebroadcast.
    const item = (deliveries: number) => ({ tenantId: 'default', runId: first.id, payload: { namespace: 'bitcoin-transfer', runId: first.id }, deliveries,
      createdAt: new Date() }) as unknown as Parameters<WorkHandler>[0];
    const settled = vi.fn(async () => true);
    await worker.handlers.reconcile!(item(1), settled, quiet);
    expect(settled).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'RETRY', reason: expect.any(String) }));
    await worker.handlers.reconcile!(item(499), settled, quiet);
    expect(settled).toHaveBeenLastCalledWith({ outcome: 'DONE' });
    await t.open(1).query("UPDATE work_items SET state = 'DONE', completed_at = now() WHERE run_id = $1 AND kind = 'reconcile' AND state IN ('READY', 'LEASED')", [first.id]);
    await sweep(t.open(1), { tenantId: 'default' });
    expect((await t.open(1).query("SELECT 1 FROM work_items WHERE run_id = $1 AND kind = 'reconcile' AND state = 'READY'", [first.id])).rows).toHaveLength(1);
    expect(chain.posted).toHaveLength(2);
    await expect(observeOnly(async () => 'sent')('bitcoin_sendRawTransaction', [raw, first.review.plan.txid])).rejects.toThrow('WORKER_SUBMISSION_FORBIDDEN');
    const block = fixtureBlock(raw, FIXTURE_TIP_HEIGHT + 1);
    chain.set(block.routes); moveTip(FIXTURE_TIP_HEIGHT + 2, 'cd'.repeat(32));
    expect(await worker.service('bitcoin-transfer', 'default', true).observe(first.id)).toMatchObject({ verdict: 'PENDING', progress: { status: 'CONFIRMED', confirmations: 2 } });
    moveTip(FIXTURE_TIP_HEIGHT + 6, 'ce'.repeat(32));
    expect(await worker.service('bitcoin-transfer', 'default', true).observe(first.id)).toMatchObject({ verdict: 'RECONCILED',
      attempt: { state: 'CONFIRMED', reconciled: true }, evidence: { bundle: { txid: first.review.plan.txid, confirmations: 6 } } });
    expect(await projection(first.id)).toMatchObject({ status: 'RECONCILED', needs_observation: false, has_evidence: true });
    expect(chain.posted).toHaveLength(2);
    expect(ok<BitcoinTransferRecord[]>(await call(web, 'list', ACCOUNT)).map(record => record.id)).toEqual([first.id]);
    expect(ok<BitcoinTransferRecord[]>(await call(web, 'list', OTHER))).toEqual([]);

    // Privacy requests about the source Bitcoin address find the account's transfers (identities and states); erasure keeps the financial records.
    const adminKey = Buffer.alloc(32, 7), db = t.open(2), subject = walletSubject(adminKey, signer.owner);
    const access = await openPrivacyRequest(db, 'default', 'ACCESS', { kind: 'WALLET', ref: subject.ref }) as { requestId: string };
    await decidePrivacyRequest(db, 'default', access.requestId, 'APPROVED', 'SUBJECT_VERIFIED', 'ticket/btc-1');
    const report = await privacyAccess(db, 'default', access.requestId, adminKey, signer.owner, false) as { bitcoinTransfers: { runId: string; status: string }[] };
    expect(report.bitcoinTransfers.map(entry => entry.runId).sort()).toEqual([first.id, second.id].sort());
    expect(report.bitcoinTransfers.find(entry => entry.runId === first.id)).toMatchObject({ status: 'RECONCILED' });
    const erase = await openPrivacyRequest(db, 'default', 'ERASURE', { kind: 'WALLET', ref: subject.ref }) as { requestId: string };
    await decidePrivacyRequest(db, 'default', erase.requestId, 'APPROVED', 'SUBJECT_VERIFIED', 'ticket/btc-2');
    expect(await privacyErase(db, 'default', erase.requestId, adminKey, signer.owner)).toMatchObject({ executionRecordsNotInScope: true });
    expect(((await worker.service('bitcoin-transfer', 'default', true).load(first.id)) as BitcoinTransferRecord).verdict).toBe('RECONCILED');
  });

  it('BUILD-BITCOIN-WALLET-005: one approval is paid by one transaction, whichever backend instance and coins it would use', async () => {
    const { signer, chain } = chainBehindFetch(), handoffId = 'apr_' + 'c'.repeat(26);
    const backend = (holderId: string) => createBackend({ db: t.open(4), env: ENV, logger: quiet, tenantId: 'default', holderId, evidenceStore: null, busyRetries: 3 });
    const replicas = [backend('web-c'), backend('web-d')], call = (api: ReturnType<typeof backend>, method: string, ...args: unknown[]) => api.callFlow('bitcoin-transfer', method, args, 'default', null);
    const account = 'acct_' + 'c'.repeat(32), request = { owner: signer.owner, recipient: RECIPIENT, amount: { kind: 'SATS', sats: '5000' }, wallet: 'UNISAT', handoffId };
    const runs = await Promise.all(replicas.map(async api => { const run = ok<BitcoinTransferRecord>(await call(api, 'simulate', account, request)); ok(await call(api, 'review', run.id, account, run.review.commitment)); return run; }));
    const begun = await Promise.all(replicas.map((api, index) => call(api, 'begin', runs[index]!.id, account, signer.owner)));
    expect(begun.filter(result => result.ok)).toHaveLength(1);
    const winner = begun.findIndex(result => result.ok), signed = signer.signPlan(runs[winner]!.review.plan).finalizedPsbt;
    ok(await call(replicas[1 - winner]!, 'submit', runs[winner]!.id, account, signed));
    // Coins are left for a second payment; the approval is not.
    expect(BigInt(ok<BitcoinSpendable>(await call(replicas[0]!, 'spendable', account, signer.owner)).spendableSats)).toBeGreaterThan(6_000n);
    for (const api of replicas) expect(await call(api, 'simulate', account, request)).toMatchObject({ ok: false, code: 'BITCOIN_TRANSFER_APPROVAL_ALREADY_USED' });
    expect(new Set(chain.posted).size).toBe(1);
  });
  it('is off until the deployment enables it, and owner execution needs its own opt-in', async () => {
    expect(flowMode('bitcoin-transfer', {})).toBe('off');
    const off = createBackend({ db: t.open(2), env: {}, logger: quiet, tenantId: 'default', holderId: 'web-off', evidenceStore: null });
    expect(await off.callFlow('bitcoin-transfer', 'info', [], 'default', null)).toMatchObject({ ok: false, code: 'BITCOIN_TRANSFER_NOT_ENABLED' });
    expect(flowMode('bitcoin-transfer', { GRYLOO_BITCOIN_TRANSFER: 'live' })).toBe('live');
    const live = createBackend({ db: t.open(2), env: { GRYLOO_BITCOIN_TRANSFER: 'live' }, logger: quiet, tenantId: 'default', holderId: 'web-live', evidenceStore: null });
    expect(ok<{ executionEnabled: boolean; classifierConfigured: boolean }>(await live.callFlow('bitcoin-transfer', 'info', [], 'default', null)))
      .toMatchObject({ executionEnabled: false, classifierConfigured: false, finalConfirmations: 6 });
  });
});
