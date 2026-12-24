// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P07): "quanto de solana eu preciso ter para ter 2 usd" — the agent could not answer. Its market tools read
 * CoinGecko's onchain data for one exact contract or mint, and their contract forbids a wrapped token in place of a native coin, so native SOL had
 * no price tool at all: both reads the model tried failed and it fell back to suggesting a swap. FloFi already reads these prices: the deployment's
 * verified price source (the Chainlink USD feeds the price-trigger automations compare against) and CoinGecko's simple price (the home market
 * cards, `server/market-overview.ts`, live in production). This tool reads those same sources, nothing new.
 *
 * Its results are category PRICE, not MARKET_DATA: the agent's CoinGecko credit line and market memory are for the CoinGecko market tools only, and
 * this tool states its own source (Chainlink or CoinGecko) in every result.
 *
 * Read only and informational: an indicative reference price, never an executable quote, a balance or a workflow. The conversion is computed here
 * with exact decimal integers (the model never computes a number): USD → coin is rounded UP to the coin's smallest shown unit (what the user needs
 * to hold at least), coin → USD is rounded DOWN to the cent. When every source is unavailable the tool says which and why; it never fills in a price.
 */
import { divCeil, formatScaled, parseScaled, priceFromNumber, PRICE_SCALE } from '../automations/decimal.ts';
import { feedMaxAgeMs, observationFresh, type PriceSource } from '../automations/price-source.ts';
import type { MarketOverview } from '../domain/market-overview.ts';
import type { CopilotExtraTools, CopilotToolResult } from '../platform/copilot-tools.ts';

export const COPILOT_PRICE_TOOL_NAME = 'get_market_price';
export const COPILOT_PRICE_ASSETS = ['SOL', 'ETH', 'BTC'] as const;
export type CopilotPriceAsset = (typeof COPILOT_PRICE_ASSETS)[number];
/** Decimals a converted coin amount is shown with (SOL's lamports; ETH and BTC to 8, below any realistic need). */
const SHOWN_DECIMALS: Readonly<Record<CopilotPriceAsset, number>> = Object.freeze({ SOL: 9, ETH: 8, BTC: 8 });
/** A CoinGecko price older than this (by CoinGecko's own `last_updated_at`) is not used. */
export const COINGECKO_PRICE_MAX_AGE_MS = 60 * 60_000;
const AMOUNT = /^(0|[1-9][0-9]{0,15})(?:\.[0-9]{1,18})?$/;
const SCALE = 18;

export const COPILOT_PRICE_TOOL_DEFINITION = Object.freeze({ type: 'function', name: COPILOT_PRICE_TOOL_NAME, strict: false,
  description: 'The USD price now of SOL (native Solana), ETH or BTC, with its source and the time it was observed, and the exact conversion of an amount when one is given: usdAmount ' +
    '("how much SOL is 2 dollars": the SOL needed, rounded up) or assetAmount ("what is 0.5 SOL worth": its USD value, rounded down). An indicative reference price, not a ' +
    'quote: never build a swap or workflow to learn a price. Read only.',
  parameters: { type: 'object', additionalProperties: false, required: ['asset', 'usdAmount', 'assetAmount'], properties: {
    asset: { type: 'string', enum: [...COPILOT_PRICE_ASSETS] },
    usdAmount: { type: ['string', 'null'], description: 'A USD amount to convert into the coin, digits with "." for decimals; null otherwise.' },
    assetAmount: { type: ['string', 'null'], description: 'An amount of the coin to value in USD, digits with "." for decimals; null otherwise.' } } },
});

export type CopilotPriceReading = { readonly asset: CopilotPriceAsset; readonly priceUsd: string; readonly observedAt: string | null;
  readonly source: 'CHAINLINK' | 'COINGECKO' | 'FIXTURE'; readonly evidence: 'PUBLIC_READ_ONLY' | 'MOCKED' };
export type CopilotPriceDeps = {
  /** The deployment's verified price source (the price-trigger automations' own); null when off or not configured. */
  readonly priceSource: () => PriceSource | null;
  /** CoinGecko's simple prices (the home market cards' reader); null when CoinGecko is not configured. */
  readonly overview: () => Promise<MarketOverview | null>;
  readonly now?: () => Date;
};
type Failure = { readonly source: 'CHAINLINK' | 'COINGECKO'; readonly code: string };

/** The first fresh price of `asset`: the automations' verified source first (what a price trigger compares against), then CoinGecko. */
export async function readCopilotPrice(deps: CopilotPriceDeps, asset: CopilotPriceAsset): Promise<{ ok: true; reading: CopilotPriceReading } | { ok: false; failures: readonly Failure[] }> {
  const now = deps.now?.() ?? new Date(), failures: Failure[] = [];
  const source = (() => { try { return deps.priceSource(); } catch { return null; } })();
  if (!source || !source.assets.includes(asset)) failures.push({ source: 'CHAINLINK', code: source ? 'PRICE_FEED_NOT_CONFIGURED' : 'PRICE_SOURCE_OFF' });
  else {
    try {
      const result = await source.observe(asset, now);
      if (result.ok && observationFresh(result.observation, now, feedMaxAgeMs(result.observation.asset, source.maxAgeMs)) && parseScaled(result.observation.priceUsd, PRICE_SCALE)! > 0n) return { ok: true, reading: {
        asset, priceUsd: result.observation.priceUsd, observedAt: result.observation.observedAt, source: result.observation.source, evidence: result.observation.evidence } };
      failures.push({ source: 'CHAINLINK', code: result.ok ? 'PRICE_STALE' : result.code });
    } catch (cause) { failures.push({ source: 'CHAINLINK', code: cause instanceof Error && /^[A-Z][A-Z0-9_]{2,60}$/.test(cause.message) ? cause.message : 'PRICE_SOURCE_ERROR' }); }
  }
  try {
    const overview = await deps.overview();
    if (!overview) failures.push({ source: 'COINGECKO', code: 'COINGECKO_NOT_CONFIGURED' });
    else {
      const price = overview.prices?.find(item => item.symbol === asset);
      const at = price?.updatedAt ? Date.parse(price.updatedAt) : NaN;
      const priceUsd = price && Number.isFinite(price.usd) && price.usd > 0 ? priceFromNumber(price.usd) : null;
      if (!price || !priceUsd) failures.push({ source: 'COINGECKO', code: 'COINGECKO_PRICE_UNAVAILABLE' });
      else if (Number.isFinite(at) && now.getTime() - at > COINGECKO_PRICE_MAX_AGE_MS) failures.push({ source: 'COINGECKO', code: 'PRICE_STALE' });
      else return { ok: true, reading: { asset, priceUsd, observedAt: Number.isFinite(at) ? new Date(at).toISOString() : null, source: 'COINGECKO', evidence: 'PUBLIC_READ_ONLY' } };
    }
  } catch { failures.push({ source: 'COINGECKO', code: 'COINGECKO_UNAVAILABLE' }); }
  return { ok: false, failures };
}
/** Exact conversion at the reading's price: USD → coin rounded up to the coin's shown decimals; coin → USD rounded down to the cent. */
export function convertAtPrice(reading: Pick<CopilotPriceReading, 'asset' | 'priceUsd'>, input: { usdAmount: string | null; assetAmount: string | null }) {
  const price = parseScaled(reading.priceUsd, SCALE)!, shown = SHOWN_DECIMALS[reading.asset];
  const out: Record<string, string> = {};
  if (input.usdAmount !== null) {
    const usd = parseScaled(input.usdAmount, SCALE)!;
    out.usdAmount = formatScaled(usd, SCALE);
    // usd / price, in units of 10^-shown of the coin, rounded up.
    out.assetNeeded = formatScaled(divCeil(usd * 10n ** BigInt(shown), price), shown);
  }
  if (input.assetAmount !== null) {
    const amount = parseScaled(input.assetAmount, SCALE)!;
    out.assetAmount = formatScaled(amount, SCALE);
    out.usdValue = formatScaled(amount * price / 10n ** BigInt(SCALE) / 10n ** BigInt(SCALE - 2), 2);
  }
  return out;
}

const SOURCE_LABEL = { CHAINLINK: 'Chainlink USD price feed (Base)', COINGECKO: 'CoinGecko', FIXTURE: 'local fixture (not live data)' } as const;
const SOURCE_PT: Readonly<Record<string, string>> = { [SOURCE_LABEL.CHAINLINK]: 'feed de preço em USD da Chainlink (Base)', [SOURCE_LABEL.COINGECKO]: 'preço da moeda na CoinGecko', [SOURCE_LABEL.FIXTURE]: 'dados locais de teste (não são reais)' };
/** FloFi's own lines under an answer that read prices: each source with its oldest time. None for a source the answer already names with that time. `prices`: this tool's outputs. */
export function priceSourceLines(prices: readonly Readonly<Record<string, unknown>>[], text: string, language: 'EN' | 'PT'): readonly string[] {
  return [...Map.groupBy(prices, price => String(price.source))].flatMap(([source, read]) => {
    const [oldest] = read.flatMap(({ observedAt }) => typeof observedAt === 'string' ? [observedAt] : []).sort(), at = oldest && `${oldest.slice(0, 16).replace('T', ' ')} UTC`;
    if (text.includes(source.split(' ')[0]!) && (!oldest || text.includes(oldest.slice(11, 16)))) return [];
    return [language === 'PT' ? `Fonte: ${SOURCE_PT[source] ?? source}, ${at ? `observado em ${at}` : 'sem horário informado'}.` : `Source: ${source}, ${at ? `observed ${at}` : 'with no time stated'}.`];
  });
}

/** The read-only price tool, offered to the agent beside its other extra tools. */
export function copilotPriceTool(deps: CopilotPriceDeps): CopilotExtraTools {
  return {
    definitions: [COPILOT_PRICE_TOOL_DEFINITION],
    run: async (name, raw): Promise<CopilotToolResult> => {
      if (name !== COPILOT_PRICE_TOOL_NAME) return { name: null, category: null, outcome: 'TOOL_NOT_ALLOWED', output: { ok: false, code: 'TOOL_NOT_ALLOWED' } };
      let input: { asset: CopilotPriceAsset; usdAmount: string | null; assetAmount: string | null };
      try {
        const value = JSON.parse(raw) as Record<string, unknown>;
        const asset = typeof value.asset === 'string' ? value.asset.toUpperCase() : '';
        const amount = (field: unknown) => field === null || field === undefined ? null : typeof field === 'string' && AMOUNT.test(field) && /[1-9]/.test(field) ? field : undefined;
        const usdAmount = amount(value.usdAmount), assetAmount = amount(value.assetAmount);
        if (!(COPILOT_PRICE_ASSETS as readonly string[]).includes(asset) || usdAmount === undefined || assetAmount === undefined) throw new Error('ARGUMENTS');
        input = { asset: asset as CopilotPriceAsset, usdAmount, assetAmount };
      } catch {
        const output = { ok: false, code: 'TOOL_ARGUMENTS_INVALID', detail: `asset must be one of ${COPILOT_PRICE_ASSETS.join(', ')}; amounts are positive digits with "." or null` };
        return { name: COPILOT_PRICE_TOOL_NAME, category: 'PRICE', outcome: 'TOOL_ARGUMENTS_INVALID', output };
      }
      const read = await readCopilotPrice(deps, input.asset);
      if (!read.ok) {
        const output = { ok: false, code: 'PRICE_UNAVAILABLE', readOnly: true, asset: input.asset, failures: read.failures,
          note: 'Every FloFi price source for this coin is unavailable right now. Say so plainly with the reason; never estimate or give a price from memory.' };
        return { name: COPILOT_PRICE_TOOL_NAME, category: 'PRICE', outcome: 'PRICE_UNAVAILABLE', output };
      }
      const { reading } = read;
      const output = { ok: true, readOnly: true, asset: reading.asset, priceUsd: reading.priceUsd, observedAt: reading.observedAt, source: SOURCE_LABEL[reading.source],
        evidence: reading.evidence, ...convertAtPrice(reading, input),
        note: 'Indicative market price, not an executable quote: a swap is quoted at Review and also pays network fees and slippage. Give the result in one or two ' +
          'sentences with the source and the observed time; copy the numbers exactly.' };
      return { name: COPILOT_PRICE_TOOL_NAME, category: 'PRICE', outcome: 'OK', output };
    },
  };
}

/** Several extra tool sets offered as one (each tool is run by the set that defines it). */
export function combineExtraTools(...sets: readonly (CopilotExtraTools | null | undefined)[]): CopilotExtraTools {
  const present = sets.filter((set): set is CopilotExtraTools => Boolean(set));
  const owner = (name: string) => present.find(set => set.definitions.some(definition => definition.name === name));
  return {
    definitions: present.flatMap(set => set.definitions),
    run: async (name, raw, context) => {
      const set = owner(name);
      return set ? set.run(name, raw, context) : { name: null, category: null, outcome: 'TOOL_NOT_ALLOWED', output: { ok: false, code: 'TOOL_NOT_ALLOWED' } };
    },
  };
}
