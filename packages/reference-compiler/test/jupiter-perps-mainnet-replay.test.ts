// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import { JupiterPerpsRefusal, assertJupiterPerpsReview, executeJupiterPerpsTransaction, jupiterPerpsBuildRequest, jupiterPerpsIntent, jupiterPerpsPositionAddress,
  prepareJupiterPerpsTransaction, readJupiterPerpsPositions, simulateJupiterPerps, verifySignedJupiterPerps } from '../src/jupiter-perps.js';
import { fromBase64, parseTransaction, serializeSignedTransaction, toBase64 } from '../src/solana.js';
import { CHAIN, PERPS_FIXTURE_PROVENANCE, perpsPositionsTranscript, perpsReplay, perpsScenario, perpsWorkflow, type PerpsCall, type PerpsScenario } from './jupiter-perps-replay.js';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001, offline: PUBLIC_READ_ONLY transcripts of real read-only runs (the Perps API's own transactions and
 * quotes, mainnet-beta account reads and signature-free simulations) replayed into the adapter. The replay answers only the recorded requests,
 * byte for byte; nothing reaches a network and nothing can be sent. These transcripts prove that FloFi reads, inspects and simulates what the
 * protocol builds; they do not prove an executed mainnet trade.
 */
const OPENS = ['open-long-sol', 'open-short-btc', 'open-short-sol', 'open-long-eth'] as const, CLOSES = ['close-short-sol', 'close-long-eth'] as const;
const run = async (s: PerpsScenario) => {
  const r = perpsReplay(s.simulate), workflow = perpsWorkflow(s.fields);
  const review = await simulateJupiterPerps({ workflow, owner: s.owner, rpc: r.rpc, http: r.http, now: s.now });
  return { r, workflow, review };
};
const tamper = (s: PerpsScenario, path: string, change: (body: Record<string, unknown>) => void): PerpsCall[] => s.simulate.map(c => {
  if (c.port !== 'http' || c.request.path !== path) return c;
  const copy = JSON.parse(JSON.stringify(c)) as Extract<PerpsCall, { port: 'http' }>;
  change(copy.answer.body as Record<string, unknown>);
  return copy;
});

describe('Jupiter Perps mainnet replays (PUBLIC_READ_ONLY transcripts, offline)', () => {
  it('is a public read-only capture: no send, no execute, signature verification off for every simulation', () => {
    expect(PERPS_FIXTURE_PROVENANCE).toBe('PUBLIC_READ_ONLY');
    for (const id of [...OPENS, ...CLOSES]) for (const c of [...perpsScenario(id).simulate, ...perpsScenario(id).prepare]) {
      if (c.port === 'http') { expect(c.request.path).not.toBe(P.endpoints.execute); continue; }
      expect(['sendTransaction', 'requestAirdrop']).not.toContain(c.method);
      if (c.method === 'simulateTransaction') expect((c.params[1] as { sigVerify: boolean }).sigVerify).toBe(false);
    }
  });

  it.each(OPENS)('%s: the API transaction is inspected and simulated; the Review separates input collateral, position collateral and notional', async id => {
    const s = perpsScenario(id), { r, review } = await run(s), open = review.open!, f = s.fields as Extract<PerpsScenario['fields'], { operation: 'open' }>;
    expect(r.unused()).toEqual([]);
    expect(review).toMatchObject({ format: 'flofi.jupiter-perps-review.v1', chain: CHAIN, protocol: 'jupiter-perps', providerLabel: 'Jupiter Perps', operation: 'open',
      market: f.market, side: f.side, owner: s.owner, position: jupiterPerpsPositionAddress(s.owner, f.market, f.side), close: null });
    // What the owner pays is the declared input, exactly: the simulation moved exactly that much USDC and nothing else is taken on trust.
    expect(open.input).toEqual({ symbol: 'USDC', mint: P.collateral.mint, decimals: 6, amount: f.collateral.amount });
    expect(BigInt(review.simulationResult.usdcBefore) - BigInt(review.simulationResult.usdcAfter)).toBe(BigInt(f.collateral.amount));
    // A long is collateralised by the market token (swapped inside the transaction, with an on-chain minimum); a short by USDC.
    expect(open.collateral).toMatchObject(f.side === 'long' ? { symbol: f.market, conversion: 'SWAPPED_IN_TRANSACTION' } : { symbol: 'USDC', conversion: 'NONE', minimumConvertedAmount: null });
    if (f.side === 'long') expect(BigInt(open.collateral.minimumConvertedAmount!)).toBeGreaterThan(0n);
    // Leveraged notional is not the input: the position grows by exactly the quoted size in the simulation.
    const before = BigInt(review.simulationResult.positionBefore?.sizeUsd ?? '0'), after = BigInt(review.simulationResult.positionAfter!.sizeUsd);
    expect(after - before).toBe(BigInt(open.sizeUsdDelta));
    expect(BigInt(open.sizeUsdDelta)).toBeGreaterThan(BigInt(open.collateralUsdDelta));
    // The on-chain price limit sits on the owner's adverse side, within slippage (plus the registry tolerance) of the estimated fill price.
    const entry = BigInt(open.entryPriceUsd), limit = BigInt(open.priceLimitUsd), slack = BigInt(f.slippageBps + P.priceLimitToleranceBps);
    if (f.side === 'long') expect(limit * 10_000n <= entry * (10_000n + slack)).toBe(true); else expect(limit * 10_000n >= entry * (10_000n - slack)).toBe(true);
    expect(BigInt(open.liquidationPriceUsd) > 0n && (f.side === 'long' ? BigInt(open.liquidationPriceUsd) < entry : BigInt(open.liquidationPriceUsd) > entry)).toBe(true);
    expect(BigInt(open.openFeeUsd)).toBeGreaterThan(0n);
    expect(review.instructions.map(i => i.name)).toContain('instant_increase_position');
    expect(review.instructions.some(i => i.name === 'instant_increase_position_pre_swap')).toBe(f.side === 'long');
    expect(review.networkCost).toMatchObject({ signatures: 3 });
    expect(BigInt(review.networkCost.feeLamports)).toBeGreaterThanOrEqual(15_000n);
    expect(review.policy.spendLimits).toEqual([expect.objectContaining({ maximumAmount: f.collateral.amount })]);
    expect(Date.parse(review.expiresAt) - s.now).toBe(P.reviewTtlSeconds * 1000);
    expect(() => assertJupiterPerpsReview(review, review.workflow, s.owner, s.now + 1)).not.toThrow();
  });

  it('open-short-sol: an existing position on the same market and side is increased, and the Review discloses the resulting position', async () => {
    const { review } = await run(perpsScenario('open-short-sol')), open = review.open!;
    expect(open.existing).not.toBeNull();
    expect(BigInt(open.resultingSizeUsd)).toBe(BigInt(open.existing!.sizeUsd) + BigInt(open.sizeUsdDelta));
    expect(open.resultingLeverage).not.toBe(open.leverage);
    // A brand-new position has no existing one, and its resulting size is the trade's own.
    const fresh = (await run(perpsScenario('open-short-btc'))).review.open!;
    expect(fresh.existing).toBeNull();
    expect(fresh.resultingSizeUsd).toBe(fresh.sizeUsdDelta);
  });

  it.each(CLOSES)('%s: the whole owned position is closed and the proceeds are the simulated USDC credit, bounded below', async id => {
    const s = perpsScenario(id), { r, review } = await run(s), close = review.close!;
    expect(r.unused()).toEqual([]);
    expect(review).toMatchObject({ operation: 'close', open: null, position: (s.fields as { position: string }).position });
    expect(review.simulationResult.positionBefore!.sizeUsd).toBe(close.sizeUsd);
    expect(review.simulationResult.positionAfter?.sizeUsd ?? '0').toBe('0');
    expect(BigInt(review.simulationResult.usdcAfter) - BigInt(review.simulationResult.usdcBefore)).toBe(BigInt(close.estimatedReceive));
    expect(BigInt(close.minimumReceive)).toBe(BigInt(close.quotedReceive) * BigInt(10_000 - s.fields.slippageBps) / 10_000n);
    expect(BigInt(close.estimatedReceive)).toBeGreaterThanOrEqual(BigInt(close.minimumReceive));
    expect(close.conversion).toBe(s.fields.side === 'long' ? 'SWAPPED_IN_TRANSACTION' : 'NONE');
    expect(review.instructions.some(i => i.name === 'swap_with_token_ledger')).toBe(s.fields.side === 'long');
    expect(review.policy.spendLimits).toEqual([]);
    expect(review.simulation.outputs[0]).toMatchObject({ minimum: { amount: close.minimumReceive } });
  });

  it('a close must name the owner\'s own position account for that market and side', () => {
    const s = perpsScenario('close-short-sol'), other = perpsScenario('close-long-eth');
    expect(() => jupiterPerpsIntent(perpsWorkflow({ ...s.fields, position: (other.fields as { position: string }).position } as never), s.owner)).toThrow('JUPITER_PERPS_POSITION_NOT_OWNED');
    expect(() => jupiterPerpsIntent(perpsWorkflow(s.fields), other.owner)).toThrow('JUPITER_PERPS_POSITION_NOT_OWNED');
    expect(jupiterPerpsBuildRequest(jupiterPerpsIntent(perpsWorkflow(s.fields), s.owner)).body).toEqual({ positionPubkey: (s.fields as { position: string }).position,
      receiveToken: 'USDC', entirePosition: true, maxSlippageBps: '200' });
  });

  it.each([['refused-minimum', 'JUPITER_PERPS_COLLATERAL_BELOW_MINIMUM', 'collateral_size_below_minimum'], ['refused-leverage', 'JUPITER_PERPS_LEVERAGE_OUT_OF_RANGE', 'invalid_leverage']] as const)(
    '%s: the protocol\'s own limit is reported as the protocol\'s refusal, with its message', async (id, code, protocolCode) => {
      const s = perpsScenario(id);
      const error = await run(s).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(JupiterPerpsRefusal);
      expect(error).toMatchObject({ message: code, protocolCode });
      expect((error as JupiterPerpsRefusal).protocolMessage.length).toBeGreaterThan(10);
      expect(s.refusal).toBe(code);
    });

  it('reports the API\'s insufficient-funds refusal as such, without naming which balance is short', async () => {
    // The answer the public API gave a read-only request for a wallet without the funds (observed 2026-12-08), put in place of the recorded one.
    const s = perpsScenario('open-long-sol');
    const calls = s.simulate.map((c): PerpsCall => c.port === 'http' && c.request.path === P.endpoints.increase ? { ...c, answer: { status: 422,
      body: { code: 'insufficient_funds', message: 'Insufficient funds to execute the request. Please check your SOL or token balance.', metadata: null } } } : c);
    const r = perpsReplay(calls);
    const error = await simulateJupiterPerps({ workflow: perpsWorkflow(s.fields), owner: s.owner, rpc: r.rpc, http: r.http, now: s.now }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(JupiterPerpsRefusal);
    expect(error).toMatchObject({ message: 'JUPITER_PERPS_INSUFFICIENT_FUNDS', protocolCode: 'insufficient_funds' });
  });

  it('refuses an API answer that is not exactly the declared operation', async () => {
    const s = perpsScenario('open-short-btc'), workflow = perpsWorkflow(s.fields), wrongOwner = perpsScenario('close-long-eth').owner;
    const attempt = (calls: PerpsCall[]) => { const r = perpsReplay(calls); return simulateJupiterPerps({ workflow, owner: s.owner, rpc: r.rpc, http: r.http, now: s.now }); };
    // Any changed byte breaks Jupiter's own signature over the message.
    await expect(attempt(tamper(s, P.endpoints.increase, body => {
      // A byte inside the sixth static account key (after the three signature slots, the version byte, the header and the key count).
      const bytes = fromBase64(body.serializedTxBase64, 2048); bytes[1 + 3 * 64 + 5 + 5 * 32 + 3]! ^= 1; body.serializedTxBase64 = toBase64(bytes);
    }))).rejects.toThrow('JUPITER_PERPS_API_SIGNATURE_INVALID');
    // A pre-filled owner or keeper signature slot is never accepted.
    await expect(attempt(tamper(s, P.endpoints.increase, body => {
      const { signatures, message } = parseTransaction(fromBase64(body.serializedTxBase64, 2048));
      body.serializedTxBase64 = toBase64(serializeSignedTransaction([signatures[2]!, null, signatures[2]!], message));
    }))).rejects.toThrow('JUPITER_PERPS_API_SIGNATURE_INVALID');
    await expect(attempt(tamper(s, P.endpoints.increase, body => { body.positionPubkey = jupiterPerpsPositionAddress(wrongOwner, 'BTC', 'short'); }))).rejects.toThrow('JUPITER_PERPS_POSITION_MISMATCH');
    await expect(attempt(tamper(s, P.endpoints.increase, body => { (body.quote as { side: string }).side = 'long'; }))).rejects.toThrow('JUPITER_PERPS_POSITION_MISMATCH');
    // The quote must be the transaction's: a different size than the instruction carries is refused.
    await expect(attempt(tamper(s, P.endpoints.increase, body => { const q = body.quote as { sizeUsdDelta: string }; q.sizeUsdDelta = (BigInt(q.sizeUsdDelta) + 1n).toString(); })))
      .rejects.toThrow('JUPITER_PERPS_TRANSACTION_INVALID');
    // An answer consistent with itself (signed, quote equal to the instruction) that opens more leverage than the owner declared is refused.
    const lower = perpsReplay(s.simulate.map(c => c.port === 'http' && c.request.path === P.endpoints.increase && c.request.body ? { ...c, request: { ...c.request, body: { ...c.request.body, leverage: '1' } } } : c));
    await expect(simulateJupiterPerps({ workflow: perpsWorkflow({ ...s.fields, leverage: '1' }), owner: s.owner, rpc: lower.rpc, http: lower.http, now: s.now }))
      .rejects.toThrow('JUPITER_PERPS_API_RESPONSE_INVALID');
    // A stale transaction (its request time far from now) and a price limit outside the owner's slippage are refused.
    const r = perpsReplay(s.simulate);
    await expect(simulateJupiterPerps({ workflow, owner: s.owner, rpc: r.rpc, http: r.http, now: s.now + 10 * 60_000 })).rejects.toThrow('JUPITER_PERPS_REQUEST_STALE');
    const tight = perpsReplay(s.simulate.map(c => c.port === 'http' && c.request.body ? { ...c, request: { ...c.request, body: { ...c.request.body, maxSlippageBps: '1' } } } : c));
    await expect(simulateJupiterPerps({ workflow: perpsWorkflow({ ...s.fields, slippageBps: 1 }), owner: s.owner, rpc: tight.rpc, http: tight.http, now: s.now }))
      .rejects.toThrow('JUPITER_PERPS_PRICE_LIMIT_OUTSIDE_SLIPPAGE');
    await expect(attempt(s.simulate.map(c => c.port === 'rpc' && c.method === 'getGenesisHash' ? { ...c, result: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' } : c))).rejects.toThrow('JUPITER_PERPS_WRONG_CLUSTER');
    await expect(attempt(s.simulate.map(c => c.port === 'http' && c.request.path === P.endpoints.increase ? { ...c, answer: { status: 503, body: null } } : c))).rejects.toThrow('JUPITER_PERPS_API_UNAVAILABLE');
  });

  it.each([...OPENS, ...CLOSES])('%s: the transaction is built again at Sign and must stay inside the reviewed bounds', async id => {
    const s = perpsScenario(id), { review } = await run(s), r = perpsReplay(s.prepare);
    const prepared = await prepareJupiterPerpsTransaction({ review, rpc: r.rpc, http: r.http, now: s.now2! });
    expect(r.unused()).toEqual([]);
    expect(prepared).toMatchObject({ format: 'flofi.jupiter-perps-prepared.v1', reviewCommitment: review.commitment, keeper: review.keeper,
      minimumReceive: review.close?.minimumReceive ?? '0' });
    expect(Date.parse(prepared.signBy) - s.now2!).toBe(P.signWindowSeconds * 1000);
    const latest = s.prepare.find(c => c.port === 'rpc' && c.method === 'getLatestBlockhash') as { result: { value: { lastValidBlockHeight: number } } };
    expect(prepared.absentAfterBlockHeight).toBe(latest.result.value.lastValidBlockHeight + 150);
    // The owner has not signed: the recorded bytes are refused as a signed transaction, and so is any other message.
    expect(() => verifySignedJupiterPerps(prepared, s.owner, prepared.transaction)).toThrow('JUPITER_PERPS_SIGNATURE_INVALID');
    expect(() => verifySignedJupiterPerps({ ...prepared, message: toBase64(fromBase64(prepared.message).slice(0, -1)) }, s.owner, prepared.transaction)).toThrow('JUPITER_PERPS_TRANSACTION_CHANGED');
  });

  it('Sign refuses an expired Review, a changed position and a quote that drifted beyond the reviewed bounds', async () => {
    const s = perpsScenario('open-short-sol'), { review } = await run(s);
    const prepare = (calls: PerpsCall[], now = s.now2!) => { const r = perpsReplay(calls); return prepareJupiterPerpsTransaction({ review, rpc: r.rpc, http: r.http, now }); };
    await expect(prepare(s.prepare, s.now + P.reviewTtlSeconds * 1000)).rejects.toThrow('JUPITER_PERPS_REVIEW_EXPIRED');
    await expect(prepareJupiterPerpsTransaction({ review: { ...review, slippageBps: 500 }, rpc: perpsReplay(s.prepare).rpc, http: perpsReplay(s.prepare).http, now: s.now2! }))
      .rejects.toThrow('JUPITER_PERPS_AUTHORIZATION_INVALID');
    // The same market and side, but the Review was made for another position size: the owner must review again.
    const moved = { ...review.simulationResult, positionBefore: { ...review.simulationResult.positionBefore!, sizeUsd: '1' } };
    const content: Omit<typeof review, 'commitment'> & { commitment?: string } = { ...review, simulationResult: moved };
    delete content.commitment;
    const { solanaSwapHash } = await import('../src/solana-swap.js');
    const reviewedOther = { ...content, commitment: solanaSwapHash(content) };
    const r = perpsReplay(s.prepare);
    await expect(prepareJupiterPerpsTransaction({ review: reviewedOther, rpc: r.rpc, http: r.http, now: s.now2! })).rejects.toThrow('JUPITER_PERPS_POSITION_CHANGED');
    // The signed price limit is bound to the price the owner reviewed: a fresh fill still inside the owner's slippage of the reviewed entry, whose
    // on-chain limit would fall further than slippage plus tolerance below it, is refused (an open short sells: its limit is a floor).
    const fresh = (s.prepare.find(c => c.port === 'http' && c.request.path === P.endpoints.increase) as { answer: { body: { quote: { sizeUsdDelta: string; sizeTokenDelta: string } } } }).answer.body.quote;
    const freshFill = BigInt(fresh.sizeUsdDelta) * 10n ** 9n / BigInt(fresh.sizeTokenDelta), entryPriceUsd = (freshFill * 10_000n / (10_000n - BigInt(review.slippageBps))).toString();
    const higher: Omit<typeof review, 'commitment'> & { commitment?: string } = { ...review, open: { ...review.open!, entryPriceUsd } };
    delete higher.commitment;
    const rh = perpsReplay(s.prepare);
    await expect(prepareJupiterPerpsTransaction({ review: { ...higher, commitment: solanaSwapHash(higher) }, rpc: rh.rpc, http: rh.http, now: s.now2! }))
      .rejects.toThrow('JUPITER_PERPS_QUOTE_DRIFTED');
    // A close whose fresh quote falls under the accepted minimum is refused.
    const c = perpsScenario('close-short-sol'), closeReview = (await run(c)).review, low = { ...closeReview.close!, minimumReceive: (BigInt(closeReview.close!.quotedReceive) * 2n).toString() };
    const closeContent: Omit<typeof closeReview, 'commitment'> & { commitment?: string } = { ...closeReview, close: low };
    delete closeContent.commitment;
    const strict = { ...closeContent, commitment: solanaSwapHash(closeContent) }, rc = perpsReplay(c.prepare);
    await expect(prepareJupiterPerpsTransaction({ review: strict, rpc: rc.rpc, http: rc.http, now: c.now2! })).rejects.toThrow('JUPITER_PERPS_QUOTE_DRIFTED');
  });

  it('lists only the owner\'s own open positions, with the protocol\'s values', async () => {
    const t = perpsPositionsTranscript(), r = perpsReplay(t.calls);
    const read = await readJupiterPerpsPositions(r.http, t.owner, '2026-12-08T12:48:00.000Z');
    expect(read).toMatchObject({ owner: t.owner, source: 'JUPITER_PERPS_API', observedAt: '2026-12-08T12:48:00.000Z' });
    expect(read.positions.length).toBeGreaterThan(0);
    for (const p of read.positions) {
      expect(p.position).toBe(jupiterPerpsPositionAddress(t.owner, p.market, p.side));
      expect(BigInt(p.sizeUsd) > 0n && BigInt(p.entryPriceUsd) > 0n && BigInt(p.markPriceUsd) > 0n && BigInt(p.liquidationPriceUsd) > 0n).toBe(true);
      expect(p.collateralSymbol).toBe(p.side === 'long' ? p.market : 'USDC');
    }
    // The same answer for another wallet is not that wallet's positions: every row must be the asking owner's derived account.
    const other = perpsScenario('open-short-btc').owner;
    const foreign = perpsReplay(t.calls.map(c => c.port === 'http' ? { ...c, request: { ...c.request, query: { walletAddress: other } } } : c));
    await expect(readJupiterPerpsPositions(foreign.http, other, '2026-12-08T12:48:00.000Z')).rejects.toThrow('JUPITER_PERPS_POSITIONS_INVALID');
  });

  it('submission goes only through Jupiter\'s execute endpoint and must answer the owner\'s own signature', async () => {
    const signed = { signature: '5'.repeat(88), transaction: 'AA==' }, seen: unknown[] = [];
    const http = (txid: unknown) => async (request: { path: string; body?: Readonly<Record<string, unknown>> }) => { seen.push(request); return { status: 200, body: { action: 'increase-position', txid } }; };
    await expect(executeJupiterPerpsTransaction(http(signed.signature), 'open', signed)).resolves.toEqual({ txid: signed.signature });
    expect(seen[0]).toEqual({ method: 'POST', path: '/transaction/execute', body: { action: 'increase-position', serializedTxBase64: 'AA==' } });
    await expect(executeJupiterPerpsTransaction(http('4'.repeat(88)), 'close', signed)).rejects.toThrow('JUPITER_PERPS_EXECUTE_ANSWER_INVALID');
    expect(seen[1]).toMatchObject({ body: { action: 'decrease-position' } });
  });
});
