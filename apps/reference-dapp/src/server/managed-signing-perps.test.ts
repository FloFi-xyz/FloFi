// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P02): FloFi Wallet (Privy) signs Jupiter Perps. Every record here is the one the Perps coordinator itself
 * produced from re-keyed read-only transcripts (MOCKED: disposable in-memory keys, the registry's API signer replaced by a test key), and every
 * signature the gate allows is then submitted to that coordinator and reconciled by it. No network, no real key, no public transaction.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** The public address of the replay's disposable signer (TEST_API_SIGNER_ADDRESS). */
const disposable = vi.hoisted(() => 'BixwUT85XuDcFddsvunD6WZi86fHoSSc82Jp9qpf2PH1');
vi.mock('@defi-workflow-engine/action-registry', async importOriginal => {
  const real = await importOriginal<typeof import('@defi-workflow-engine/action-registry')>();
  return { ...real, JUPITER_PERPS_MAINNET: Object.freeze({ ...real.JUPITER_PERPS_MAINNET, apiSigner: disposable }) };
});
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import { base58Encode, type JupiterPerpsOpenQuote } from '@defi-workflow-engine/reference-compiler';
import { perpsChainDouble, perpsReplay, perpsScenario, perpsTestWallet, perpsWorkflow, rekeyed, type PerpsCall } from '../../../../packages/reference-compiler/test/jupiter-perps-replay';
import { privyReview } from '../wallet/flofi-privy-signer';
import { signingContextOf } from '../wallet/flofi-signing';
import { signedSameTransaction } from '../wallet/flofi-solana-wallet';
import { createJupiterPerpsService, type JupiterPerpsRecord } from './jupiter-perps-service';
import { parseSigningRequest, resolveManagedSigning, type ManagedSigningDeps } from './managed-signing';

const NO_MATCH = { ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' }, EXPIRED = { ok: false, code: 'FLOFI_WALLET_REVIEW_EXPIRED' };
type Json = Record<string, unknown>;
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64'), bytes = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));

/** The coordinator on one re-keyed transcript, up to the PREPARED attempt the wallet is asked to sign. */
async function prepared(id: string) {
  const wallet = perpsTestWallet(), scenario = rekeyed(perpsScenario(id), wallet.owner), executed: Json[] = [];
  const stage: { now: number; chain: ReturnType<typeof perpsChainDouble>['rpc'] | null; signature: string } = { now: scenario.now, chain: null, signature: '' };
  const replay = perpsReplay([...scenario.simulate, ...scenario.prepare], { execute: body => { executed.push(body); return { status: 200, body: { action: body.action, txid: stage.signature } }; } });
  const rpc = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    if (stage.chain) return stage.chain(method, params);
    try { return await replay.rpc(method, params); } catch (cause) { if (method === 'getGenesisHash') return P.genesisHash; throw cause; }
  };
  const service = createJupiterPerpsService({ rpc, http: replay.http, journalDir: await mkdtemp(join(tmpdir(), 'flofi-sign-perps-')), provenance: 'MOCKED', executionEnabled: true, now: () => stage.now });
  const workflow = perpsWorkflow(scenario.fields), simulated = await service.simulate(workflow, wallet.owner), reviewed = await service.review(simulated.id, simulated.review.commitment, workflow);
  stage.now = scenario.now2!;
  const begun = await service.begin(reviewed.id, wallet.owner, workflow);
  /** The signed transaction lands exactly as prepared, and the coordinator observes it. */
  const settle = async (signed: string) => {
    stage.now += 5_000; stage.signature = base58Encode(bytes(signed).subarray(1, 65));
    const submitted = await service.submit(reviewed.id, signed), attempt = submitted.attempt!;
    const simulation = scenario.prepare.find(call => call.port === 'rpc' && call.method === 'simulateTransaction') as Extract<PerpsCall, { port: 'rpc' }>;
    const addresses = (simulation.params[1] as { accounts: { addresses: string[] } }).accounts.addresses;
    const positionAccount = (simulation.result as { value: { accounts: unknown[] } }).value.accounts[addresses.indexOf(submitted.review.position)] ?? null;
    stage.chain = perpsChainDouble({ review: submitted.review, prepared: attempt.prepared, signed: { signature: attempt.signature!, transaction: attempt.transaction! }, wallet, positionAccount,
      signedAt: stage.now }).rpc;
    return { submitted, observed: await service.observe(reviewed.id) };
  };
  return { wallet, reviewed, begun, record: begun.record, unsigned: begun.unsignedTransaction, now: stage.now, executed, settle, service };
}
const deps = (run: unknown, owner: string, now: number, patch: Partial<ManagedSigningDeps> = {}): ManagedSigningDeps =>
  ({ load: async () => structuredClone(run), managed: (ecosystem, address) => ecosystem === 'solana' && address === owner, now: () => now, ...patch });
/** The request exactly as FloFi Wallet's Solana provider sends it, bound to the run the store named. */
async function ask(run: Pick<JupiterPerpsRecord, 'id'>, transaction: string, owner: string, now: number, patch: Partial<ManagedSigningDeps> = {}, address = owner) {
  const parsed = parseSigningRequest({ op: 'solana_sign_transaction', address, chain: 'solana:mainnet', transaction, signing: signingContextOf(run.id, P.flow) });
  if (!parsed) return { ok: false, code: 'UNREADABLE' };
  return resolveManagedSigning(parsed.context, parsed.request, deps(run, owner, now, patch));
}

describe('P02: FloFi Wallet signs the transaction a Jupiter Perps run prepared, and nothing else', () => {
  it.each([
    ['open-long-sol', 'Open long position', 'SOL-PERP · Long', ['You pay', 'Leverage', 'Position size', 'Highest entry price', 'Liquidation price (estimated)']],
    ['open-short-btc', 'Open short position', 'BTC-PERP · Short', ['You pay', 'Leverage', 'Position size', 'Lowest entry price', 'Liquidation price (estimated)']],
    ['open-short-sol', 'Open short position', 'SOL-PERP · Short', ['You pay', 'Leverage', 'Position size', 'Lowest entry price', 'Liquidation price (estimated)']],
    ['open-long-eth', 'Open long position', 'ETH-PERP · Long', ['You pay', 'Leverage', 'Position size', 'Highest entry price', 'Liquidation price (estimated)']],
    ['close-short-sol', 'Close short position', 'SOL-PERP · Short', ['Closes the full position of', 'Minimum received', 'PnL after fees (estimated)', 'Highest exit price']],
    ['close-long-eth', 'Close long position', 'ETH-PERP · Long', ['Closes the full position of', 'Minimum received', 'PnL after fees (estimated)', 'Lowest exit price']],
  ] as const)('%s: the exact prepared bytes are matched, signed in the owner slot only, submitted once and reconciled', async (id, action, market, labels) => {
    const c = await prepared(id), owner = c.wallet.owner, result = await ask(c.record, c.unsigned, owner, c.now);
    expect(result).toMatchObject({ ok: true });
    if (!result.ok || !('value' in result)) throw new Error('unreachable');
    const { summary, attempt, expiresAtMs } = result.value, p = c.record.attempt!.prepared, shown = Object.fromEntries(summary.lines.map(line => [line.label, line.value]));
    expect(summary).toMatchObject({ flow: 'jupiter-perps', runId: c.record.id, network: 'Solana', chain: 'solana:mainnet', realFunds: true, action, owner, expiresAt: p.signBy });
    // One claim per prepared message, and never past the signing window the coordinator enforces.
    expect(attempt).toBe(`jupiter-perps:${c.record.id}:${p.messageHash}`);
    expect(expiresAtMs).toBe(Date.parse(p.signBy));
    expect(shown['Perp market']).toBe(market);
    for (const label of [...labels, 'Max slippage', 'Max network cost', 'Protocol fees (estimated)']) expect(shown[label], label).toMatch(/\d/);
    expect(shown.Provider).toBe('Jupiter Perps');
    const { open, close } = c.record.review;
    if (open) {
      expect(shown).toMatchObject({ 'You pay': `${Number(open.input.amount) / 1e6} USDC`, Leverage: `${open.leverage}x` });
      // Every fee the Review states, the borrow fees an existing position settles included, and what that position becomes: never less than the Review.
      const q = p.quote as JupiterPerpsOpenQuote;
      expect(Number(shown['Protocol fees (estimated)']!.split(' ')[0])).toBe(Number(BigInt(q.openFeeUsd) + BigInt(q.priceImpactFeeUsd) + BigInt(q.outstandingBorrowFeeUsd)) / 1e6);
      expect(shown['Position after (estimated)']).toBe(open.existing ? `${Number(q.positionSizeUsd) / 1e6} USD · ${q.leverage}x` : undefined);
      expect(id === 'open-short-sol').toBe(open.existing !== null);
    }
    // Privy's confirmation states every one of these facts: none is cut.
    const screen = privyReview(summary, 180);
    for (const { label, value } of summary.lines) expect(screen.description).toContain(`${label}: ${value}`);
    if (close) expect(BigInt(Math.round(Number(shown['Minimum received']!.split(' ')[0]) * 1e6))).toBe(BigInt(p.minimumReceive));
    // The wallet's answer keeps every other byte, Jupiter's API signature included; the coordinator submits it once and reconciles it.
    const signed = c.wallet.sign(c.unsigned);
    expect(signedSameTransaction(bytes(c.unsigned), bytes(signed), 0)).toBe(true);
    const { submitted, observed } = await c.settle(signed);
    expect(submitted.attempt).toMatchObject({ state: 'PENDING' });
    expect(observed).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', reconciled: true } });
    expect(c.executed).toEqual([{ action: open ? 'increase-position' : 'decrease-position', serializedTxBase64: signed }]);
    // Signed, submitted or settled: the same bytes are never offered for a signature again.
    for (const run of [submitted, observed]) expect(await ask(run, c.unsigned, owner, c.now)).toEqual(NO_MATCH);
  });

  it('refuses every other transaction: another message, a changed or missing API signature, a filled slot, another run’s bytes', async () => {
    const c = await prepared('open-short-btc'), other = await prepared('open-long-sol'), owner = c.wallet.owner, exact = bytes(c.unsigned);
    const changed = (edit: (wire: Uint8Array) => void) => { const wire = exact.slice(); edit(wire); return b64(wire); };
    const cases: Record<string, string> = {
      'one instruction byte': changed(wire => { wire[wire.length - 40]! ^= 1; }), 'the blockhash': changed(wire => { wire[260]! ^= 1; }),
      'another API signature': changed(wire => { wire[129]! ^= 1; }), 'no API signature': changed(wire => { wire.fill(0, 129, 193); }),
      'the owner slot already filled': changed(wire => { wire.fill(7, 1, 65); }), 'the keeper slot already filled': changed(wire => { wire.fill(7, 65, 129); }),
      'another run': other.unsigned };
    for (const [name, transaction] of Object.entries(cases)) expect(await ask(c.record, transaction, owner, c.now), name).toEqual(NO_MATCH);
    // P05: bytes that are not exactly one transaction never become a request at all.
    expect(await ask(c.record, b64(Uint8Array.from([...exact, 0])), owner, c.now)).toEqual({ ok: false, code: 'UNREADABLE' });
    // An altered durable attempt never matches the rest of its own record, even when the request equals it.
    const p = c.record.attempt!.prepared, stored = (patch: Json) => ({ ...c.record, attempt: { ...c.record.attempt!, prepared: { ...p, ...patch } } });
    for (const patch of [{ transaction: cases['another API signature'] }, { transaction: cases['one instruction byte'] }]) expect(await ask(stored(patch), patch.transaction!, owner, c.now)).toEqual(NO_MATCH);
    for (const patch of [{ apiSignature: '1'.repeat(64) }, { message: b64(exact.subarray(194)) }, { messageHash: '0x' + '0'.repeat(64) }, { reviewCommitment: '0x' + '0'.repeat(64) }, { format: 'another' }])
      expect(await ask(stored(patch), c.unsigned, owner, c.now), JSON.stringify(patch).slice(0, 40)).toEqual(NO_MATCH);
    expect(await ask(c.record, c.unsigned, owner, c.now)).toMatchObject({ ok: true });
  });

  it('refuses another owner, another wallet or a wallet not saved to the account, another network and another kind of request', async () => {
    const c = await prepared('open-short-btc'), owner = c.wallet.owner, stranger = perpsTestWallet('stranger').owner, context = signingContextOf(c.record.id, P.flow);
    expect(await ask(c.record, c.unsigned, stranger, c.now)).toEqual(NO_MATCH);
    expect(await ask(c.record, c.unsigned, owner, c.now, {}, stranger)).toEqual(NO_MATCH);
    expect(await ask(c.record, c.unsigned, owner, c.now, { managed: () => false })).toEqual(NO_MATCH);
    // Solana mainnet only: any other cluster is unreadable, as is a request without its run.
    for (const chain of ['solana:devnet', 'solana:testnet']) expect(parseSigningRequest({ op: 'solana_sign_transaction', address: owner, chain, transaction: c.unsigned, signing: context })).toBeNull();
    expect(parseSigningRequest({ op: 'solana_sign_transaction', address: owner, chain: 'solana:mainnet', transaction: c.unsigned })).toBeNull();
    for (const ecosystem of ['evm', 'evm-typed-data', 'evm-authorization'] as const)
      expect(await resolveManagedSigning(context, { ecosystem, address: owner, tx: {}, typedData: {}, authorization: {} } as never, deps(c.record, owner, c.now))).toEqual(NO_MATCH);
    // A run of this flow never signs under another flow's name, nor another run under this one.
    expect(await resolveManagedSigning({ flow: 'jupiter-lend', runId: 'jlend-' + 'a'.repeat(32) }, { ecosystem: 'solana', message: bytes(c.record.attempt!.prepared.message), wire: bytes(c.unsigned), presigned: true },
      deps(c.record, owner, c.now))).toEqual(NO_MATCH);
    expect(await resolveManagedSigning({ flow: 'jupiter-perps', runId: 'jupiter-' + 'a'.repeat(32) }, { ecosystem: 'solana', message: Uint8Array.of(1), wire: Uint8Array.of(1) }, deps(c.record, owner, c.now))).toEqual(NO_MATCH);
  });

  it('refuses a run that is not waiting for this signature: no Review, withdrawn, cancelled, settled, replaced or past its signing window', async () => {
    const c = await prepared('close-long-eth'), owner = c.wallet.owner, signBy = Date.parse(c.record.attempt!.prepared.signBy);
    // Before Begin there is no transaction to sign, whatever the Review says.
    expect(await ask(c.reviewed, c.unsigned, owner, c.now)).toEqual(NO_MATCH);
    for (const patch of [{ authorization: null }, { authorization: '0xother' }, { verdict: 'RECONCILED' }, { verdict: 'NOT_EXECUTED' }, { notSubmitted: true }, { attempt: null }, { operation: 'open' },
      { format: 'another.format' }]) expect(await ask({ ...c.record, ...patch } as never, c.unsigned, owner, c.now), JSON.stringify(patch)).toEqual(NO_MATCH);
    // The run the store named is the run that was loaded, never another one of the same owner.
    expect(await ask(c.record, c.unsigned, owner, c.now, { load: async () => ({ ...c.record, id: 'jperp-' + '0'.repeat(32) }) })).toEqual(NO_MATCH);
    for (const patch of [{ state: 'SUBMITTING' }, { state: 'SUBMISSION_RESULT_UNKNOWN' }, { state: 'PENDING' }, { state: 'CANCELLED' }, { state: 'CONFIRMED' }, { signature: '1'.repeat(64) }, { transaction: c.unsigned }, { reconciled: true }])
      expect(await ask({ ...c.record, attempt: { ...c.record.attempt!, ...patch } } as never, c.unsigned, owner, c.now), JSON.stringify(patch).slice(0, 40)).toEqual(NO_MATCH);
    for (const patch of [{ chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' }, { cluster: 'devnet' }, { protocol: 'another' }, { adapterId: 'another' }, { format: 'another' }, { owner: perpsTestWallet('stranger').owner }])
      expect(await ask({ ...c.record, review: { ...c.record.review, ...patch } } as never, c.unsigned, owner, c.now), JSON.stringify(patch)).toEqual(NO_MATCH);
    // The signing window closes at `signBy`, at its first closed instant; the coordinator refuses a late signature too.
    expect(await ask(c.record, c.unsigned, owner, signBy - 1)).toMatchObject({ ok: true });
    expect(await ask(c.record, c.unsigned, owner, signBy)).toEqual(EXPIRED);
    // A declined request closes the attempt: a fresh Simulate prepares another transaction, and this one is never signed.
    const declined = await c.service.walletFailure(c.record.id, { stage: 'SIGN', code: 'JUPITER_PERPS_WALLET_REJECTED', error: { code: 4001 } });
    expect(declined).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED' } });
    expect(await ask(declined, c.unsigned, owner, c.now)).toEqual(NO_MATCH);
    await expect(c.service.submit(c.record.id, c.wallet.sign(c.unsigned))).rejects.toThrow('JUPITER_PERPS_WALLET_HANDOFF_NOT_AUTHORIZED');
  });
});
