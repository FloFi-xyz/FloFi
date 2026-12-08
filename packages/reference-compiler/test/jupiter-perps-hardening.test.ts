// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Build 008 (PR #276 residual findings): the short's token-ledger account and the combined price + fee bound, on the recorded PUBLIC_READ_ONLY
 * mainnet transcripts (offline: nothing reaches a network, nothing can be signed or sent) and as pure checks.
 */
import { describe, expect, it } from 'vitest';
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import { JUPITER_PERPS_INCREASE_TOKEN_LEDGER_INDEX, prepareJupiterPerpsTransaction, shortTokenLedgerAllowed, simulateJupiterPerps, withinReviewedSlippage } from '../src/jupiter-perps.js';
import { solanaSwapHash } from '../src/solana-swap.js';
import { perpsReplay, perpsScenario, perpsWorkflow } from './jupiter-perps-replay.js';

const LEDGER = '3dPM7dB3j5QkMGHqXYHXvR3dBudzztCbbQ5v7oTE1dVx', OWNER_USDC = 'OwnerUsdc1111111111111111111111111111111111';
/** The 20 accounts of `instant_increase_position` in IDL order, distinct placeholders except the slot under test. */
function increase(ledger: { pubkey: string; isSigner?: boolean; isWritable?: boolean }) {
  const accounts = Array.from({ length: 20 }, (_, i) => ({ pubkey: `Account${String(i).padStart(2, '0')}11111111111111111111111111111`, isSigner: false, isWritable: false }));
  accounts[5] = { pubkey: P.pool, isSigner: false, isWritable: true };
  accounts[15] = accounts[19] = { pubkey: P.programs.perps, isSigner: false, isWritable: false };
  accounts[JUPITER_PERPS_INCREASE_TOKEN_LEDGER_INDEX] = { isSigner: false, isWritable: false, ...ledger };
  return { accounts };
}
const owned = new Set(['OwnerWa11et11111111111111111111111111111111', OWNER_USDC]);

describe('finding 1: the short open\'s token-ledger account (IDL account 14: optional, read-only, not a signer)', () => {
  it('accepts the recorded mainnet ledger and Anchor\'s absent-account marker', () => {
    expect(shortTokenLedgerAllowed(increase({ pubkey: LEDGER }), owned, P.programs.perps)).toBe(true);
    expect(shortTokenLedgerAllowed(increase({ pubkey: P.programs.perps }), owned, P.programs.perps)).toBe(true);
  });
  it('refuses a substitution: the owner\'s own account, a writable or signer account, or an alias of another account of the instruction', () => {
    expect(shortTokenLedgerAllowed(increase({ pubkey: OWNER_USDC }), owned, P.programs.perps)).toBe(false);
    expect(shortTokenLedgerAllowed(increase({ pubkey: LEDGER, isWritable: true }), owned, P.programs.perps)).toBe(false);
    expect(shortTokenLedgerAllowed(increase({ pubkey: LEDGER, isSigner: true }), owned, P.programs.perps)).toBe(false);
    expect(shortTokenLedgerAllowed(increase({ pubkey: P.pool }), owned, P.programs.perps)).toBe(false);
    expect(shortTokenLedgerAllowed({ accounts: increase({ pubkey: LEDGER }).accounts.slice(0, 14) }, owned, P.programs.perps)).toBe(false);
  });
  it.each(['open-short-btc', 'open-short-sol'] as const)('%s: the recorded API transaction still passes inspection and simulation', async id => {
    const s = perpsScenario(id), r = perpsReplay(s.simulate);
    await expect(simulateJupiterPerps({ workflow: perpsWorkflow(s.fields), owner: s.owner, rpc: r.rpc, http: r.http, now: s.now })).resolves.toMatchObject({ side: 'short' });
  });
});

describe('finding 3: price slippage and fee drift share one bound, the slippage the owner reviewed', () => {
  // Reviewed: 100 USD notional at 150 USD, 0.10 USD open fee, no price impact; 2% slippage allows 2 USD of adverse change in all.
  const reviewed = { entryPriceUsd: '150000000', sizeUsdDelta: '100000000', openFeeUsd: '100000', priceImpactFeeUsd: '0' };
  const fresh = (fill: string, openFee = '100000', impact = '0') => ({ fillPriceUsd: fill, sizeUsdDelta: '100000000', openFeeUsd: openFee, priceImpactFeeUsd: impact });
  it('allows the whole slippage on price alone or on fees alone, and nothing beyond it', () => {
    expect(withinReviewedSlippage(reviewed, fresh('153000000'), true, 200n)).toBe(true);
    expect(withinReviewedSlippage(reviewed, fresh('153000001'), true, 200n)).toBe(false);
    expect(withinReviewedSlippage(reviewed, fresh('150000000', '2100000'), true, 200n)).toBe(true);
    expect(withinReviewedSlippage(reviewed, fresh('150000000', '2100001'), true, 200n)).toBe(false);
  });
  it('refuses a price move and a fee increase that each fit but together exceed it (before: both accepted)', () => {
    expect(withinReviewedSlippage(reviewed, fresh('151800000', '1300000'), true, 200n)).toBe(false);
    expect(withinReviewedSlippage(reviewed, fresh('148200000', '1300000'), false, 200n)).toBe(false);
    expect(withinReviewedSlippage(reviewed, fresh('151000000', '1000000'), true, 200n)).toBe(true);
  });
  it('never lets a favourable price offset a fee increase, and counts price impact as a fee', () => {
    expect(withinReviewedSlippage(reviewed, fresh('140000000', '2200000'), true, 200n)).toBe(false);
    expect(withinReviewedSlippage(reviewed, fresh('150000000', '100000', '2000001'), true, 200n)).toBe(false);
  });
  it('Sign refuses a recorded open whose fresh quote is within each bound but over the combined one', async () => {
    const s = perpsScenario('open-short-sol'), r = perpsReplay(s.simulate);
    const review = await simulateJupiterPerps({ workflow: perpsWorkflow(s.fields), owner: s.owner, rpc: r.rpc, http: r.http, now: s.now });
    const slip = BigInt(review.slippageBps), allowance = BigInt(review.open!.sizeUsdDelta) * slip / 10_000n;
    // The fresh build at Sign charges 90% of the slippage share of notional more in open fees (the quote is the API's JSON, beside the signed bytes).
    const costlier = (PerpsCall: typeof s.prepare) => PerpsCall.map(c => {
      if (c.port !== 'http' || c.request.path !== P.endpoints.increase) return c;
      const copy = JSON.parse(JSON.stringify(c)) as typeof c & { answer: { body: { quote: Record<string, string> } } };
      copy.answer.body.quote.openFeeUsd = (BigInt(copy.answer.body.quote.openFeeUsd!) + allowance * 9n / 10n).toString();
      return copy;
    });
    const prepare = (changed: typeof review, calls = s.prepare) => { const content: Partial<typeof review> = { ...changed }; delete content.commitment; const p = perpsReplay(calls);
      return prepareJupiterPerpsTransaction({ review: { ...content, commitment: solanaSwapHash(content) } as typeof review, rpc: p.rpc, http: p.http, now: s.now2! }); };
    await expect(prepare(review)).resolves.toMatchObject({ reviewCommitment: review.commitment });
    // The fee increase alone fits the owner's slippage: still prepared.
    await expect(prepare(review, costlier(s.prepare))).resolves.toMatchObject({ reviewCommitment: review.commitment });
    // With a reviewed entry 0.2× the slippage above the fresh fill (a short sells lower: adverse), each part still fits its own check and the
    // on-chain limit's tolerance, but together they exceed what the owner reviewed.
    const freshFill = BigInt((await prepare(review)).quote.fillPriceUsd as string);
    const entryPriceUsd = (freshFill * (10_000n + slip / 5n) / 10_000n).toString();
    await expect(prepare({ ...review, open: { ...review.open!, entryPriceUsd } })).resolves.toHaveProperty('messageHash', expect.stringMatching(/^0x[0-9a-f]{64}$/));
    await expect(prepare({ ...review, open: { ...review.open!, entryPriceUsd } }, costlier(s.prepare))).rejects.toThrow('JUPITER_PERPS_QUOTE_DRIFTED');
  });
});
