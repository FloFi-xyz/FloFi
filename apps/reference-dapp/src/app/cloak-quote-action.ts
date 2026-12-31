// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { JUPITER_SOLANA_MAINNET as profile, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { JUPITER_BUILD_PARAMETERS } from '@defi-workflow-engine/reference-compiler';
import { createJupiterHttp } from '../server/jupiter-http';
import { currentPrivacyScope } from '../privacy/session';

/**
 * BUILD-PRIVACY-003 B04: the Jupiter quote behind a Cloak swap's proof-bound minimum output. Read-only: FloFi's existing
 * Jupiter client and key quote SOL (net of Cloak's pool fee) into USDC or USDT for the wallet's public account; Cloak's
 * relay routes and executes the swap. Signed-in only; it receives no note, key or private balance.
 */
export type CloakSwapQuoteResult = { ok: true; value: { outAmount: string; minOutAmount: string; priceImpactPct: string; route: string[]; slippageBps: number } }
  | { ok: false; code: string };
const UINT = /^[1-9][0-9]{0,19}$/, BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function cloakSwapQuote(input: { amount: string; output: 'USDC' | 'USDT'; taker: string; slippageBps: number }): Promise<CloakSwapQuoteResult> {
  if (!await currentPrivacyScope()) return { ok: false, code: 'CLOAK_UNAVAILABLE' };
  if (!input || !UINT.test(input.amount) || !['USDC', 'USDT'].includes(input.output) || !BASE58.test(input.taker) ||
      !Number.isInteger(input.slippageBps) || input.slippageBps < 1 || input.slippageBps > 1_000) return { ok: false, code: 'CLOAK_SWAP_QUOTE_INVALID' };
  const outputMint = SOLANA_MAINNET_TOKENS[input.output].mint, inputMint = SOLANA_MAINNET_TOKENS.SOL.mint;
  try {
    const http = createJupiterHttp(profile.api + profile.endpoint, process.env.JUPITER_API_KEY);
    const quote = await http({ inputMint, outputMint, amount: input.amount, taker: input.taker, slippageBps: String(input.slippageBps),
      wrapAndUnwrapSol: 'true', maxAccounts: '64', ...JUPITER_BUILD_PARAMETERS }, AbortSignal.timeout(9_000)) as Record<string, unknown>;
    const out = String(quote?.outAmount ?? ''), min = String(quote?.otherAmountThreshold ?? '');
    if (quote?.inputMint !== inputMint || quote?.outputMint !== outputMint || String(quote?.inAmount) !== input.amount || quote?.swapMode !== 'ExactIn' ||
        quote?.slippageBps !== input.slippageBps || !UINT.test(out) || !UINT.test(min) || BigInt(min) > BigInt(out) ||
        BigInt(min) < BigInt(out) * BigInt(10_000 - input.slippageBps) / 10_000n || typeof quote?.priceImpactPct !== 'string' ||
        !/^-?(0|[1-9][0-9]*)(\.[0-9]{1,30})?$/.test(quote.priceImpactPct)) return { ok: false, code: 'CLOAK_SWAP_QUOTE_INVALID' };
    const route = Array.isArray(quote.routePlan) ? (quote.routePlan as { swapInfo?: { label?: unknown } }[]).map(step => step?.swapInfo?.label)
      .filter((label): label is string => typeof label === 'string' && label.length <= 64).slice(0, 16) : [];
    return { ok: true, value: { outAmount: out, minOutAmount: min, priceImpactPct: quote.priceImpactPct, route, slippageBps: input.slippageBps } };
  } catch (cause) {
    const code = cause instanceof Error && /^JUPITER_[A-Z_]{2,60}$/.test(cause.message) ? cause.message : 'CLOAK_SWAP_QUOTE_UNAVAILABLE';
    return { ok: false, code };
  }
}
