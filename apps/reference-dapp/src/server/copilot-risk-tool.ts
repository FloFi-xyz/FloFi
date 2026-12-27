// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 (P01): the risks of one asset, or of an order or a loan with it, when the person asks. One read-only tool of the agent, on the web and in Telegram, in a set of its own: a turn that
 * asks nothing about risk does not carry it on a lean start, and nothing calls it by itself.
 *
 * It adds no source. It puts together what these already read, each from its own cache: CoinGecko's token info and token market (`coingecko-onchain.ts`), the daily closes of the backtests and the conditions (`price-history.ts`),
 * and the Aave V3 reserves of the lending pages (`aave-market-reads.ts`). A reading that fails is said to be unavailable and never stops the others. What it answers is evidence (`domain/risk-evidence.ts`): nothing is scored.
 */
import { CALL_FIELDS, refusalOf, RULE_NETWORKS } from '../domain/automation-rules.ts';
import type { BacktestDesk } from '../domain/backtest-scenario.ts';
import { assetName } from '../domain/backtest-text.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { COPILOT_RISK_TOOL_NAME, UNREAD, lendingEvidence, nativeEvidence, priceEvidence, tokenEvidence, type RiskCode, type RiskEvidence } from '../domain/risk-evidence.ts';
import type { CopilotExtraTools, CopilotToolResult } from '../platform/copilot-tools.ts';
import { aaveMarketReserves, type AaveMarketReservesResult } from './aave-market-reads.ts';
import { subjectOf, testedAsset, type CopilotBacktestDeps } from './copilot-backtest-tool.ts';
import { deploymentPriceHistory, type PriceHistoryPort } from './price-history.ts';
import { TOKEN_RISK_COST, tokenRiskReader, type TokenRiskRead } from './token-risk.ts';
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';

export type CopilotRiskDeps = Pick<CopilotBacktestDeps, 'admit' | 'prepareCatalogs' | 'now'> & { readonly history: PriceHistoryPort | null; readonly token: TokenRiskRead; readonly aave: (chain: string, signal: AbortSignal) => Promise<AaveMarketReservesResult> };
/** How long a loan's market may take. One that hangs is said to be unavailable, and what the others answered is there. */
const AAVE_MS = 8_000;

export const COPILOT_RISK_TOOL_DEFINITION: Record<string, unknown> = Object.freeze({ type: 'function', name: COPILOT_RISK_TOOL_NAME, strict: false,
  description: 'What is known of the risks of one asset, or of an order or a loan with it. Only when the user asks about risk or safety. Read only.',
  parameters: { type: 'object', additionalProperties: false, required: ['asset'], properties: { asset: { type: 'string', description: 'Symbol, or an address the user wrote or FloFi listed.' }, network: { type: 'string', enum: [...RULE_NETWORKS] },
    amountUsd: { type: 'string', description: 'US dollars of the order, only if they said it.' }, collateral: { type: 'boolean', description: 'True when they ask about borrowing against it on Aave. Needs network.' } } } });
/** What each item says, so a model never has to guess what a code or a number stands for. */
const MEANS: Readonly<Record<RiskCode, string>> = Object.freeze({ NO_ISSUER: 'the network\'s own coin: no contract can mint more of it or freeze a balance', MINT_AUTHORITY: 'whether somebody can still create more of this token', FREEZE_AUTHORITY: 'whether somebody can freeze this token in a holder\'s account',
  ISSUER_POWERS: 'who can mint, pause or freeze this token', HONEYPOT_FLAG: 'CoinGecko\'s flag for a token that cannot be sold. Not flagged is no proof of safety', TOP_HOLDERS: 'share of the supply with the 10 largest holders, exchanges and pools included', DEVELOPER_HOLDING: 'share of the supply with the developer\'s address',
  LAUNCHPAD: 'the token is still on its launchpad\'s curve', POOL_LIQUIDITY: 'dollars in the largest pool read', ORDER_SHARE: 'the order against that pool. The real price impact comes from a quote', LARGEST_FALL: 'the largest fall of the price from a high, over these closes. It is past', VOLATILITY: 'how much the daily price moved, in percent a year. It is past',
  LENDING_LIMITS: 'what Aave lends against it, and where it liquidates, outside E-Mode; listed false: that market does not take it; open false: it is paused, frozen or closed now; isolated: it backs only some loans, which FloFi does not prepare; reserve: the asset Aave holds in its place', LIQUIDATION_FALL: 'how far its price falls until a dollar loan at the maximum LTV is liquidated. FloFi itself asks for a health factor of 2 or more', PRICE_HISTORY: 'its past prices', TOKEN_DATA: 'everything CoinGecko states of this token; known false: it does not know it' });
const NOTES: readonly string[] = Object.freeze(['FACT, ESTIMATE and UNAVAILABLE stay apart in your words: say which figures are estimates, and name what could not be read. Unavailable never means safe. Give the source and the time once.',
  'Answer in a few sentences with what matters for what they asked. No score, no "safe" or "unsafe", no advice to buy or sell.',
  'Not here: the price impact, slippage and fees of one order (get_quote, or the simulation in get_workflow_context), limits on Solana (compare_lending_markets), and their own loans and exposure (show_portfolio_report).']);

const { record, text, network: networkOf, positive, flag, refuse, absent } = CALL_FIELDS;
async function marketOf(aave: CopilotRiskDeps['aave'], chain: string): Promise<AaveMarketReservesResult | null> {
  let late: ReturnType<typeof setTimeout> | undefined; const stop = new AbortController();
  return Promise.race([aave(chain, stop.signal).catch(() => null), new Promise<null>(resolve => { late = setTimeout(() => { stop.abort(); resolve(null); }, AAVE_MS); })]).finally(() => clearTimeout(late));
}
export function copilotRiskTool({ history, token, aave, admit, prepareCatalogs, now = Date.now }: CopilotRiskDeps): CopilotExtraTools {
  const refused = (code: string, more: Record<string, unknown> = {}): CopilotToolResult => ({ name: COPILOT_RISK_TOOL_NAME, category: 'RISK', outcome: code, output: { ok: false, code, ...more } });
  async function run(raw: string, desk: BacktestDesk): Promise<CopilotToolResult> {
    let value: unknown;
    try { value = JSON.parse(raw || '{}'); } catch { return refused('ARGUMENTS_INVALID', { field: 'arguments', detail: 'not valid JSON' }); }
    await prepareCatalogs?.(raw.slice(0, 2_000), value);
    try {
      const said = record(value, 'arguments', ['asset', 'network', 'amountUsd', 'collateral']), name = text(said, 'asset', 'arguments', 80) ?? absent('arguments.asset', 'which asset'), on = networkOf(said, 'arguments'), order = positive(said, 'amountUsd', 'arguments'), collateral = flag(said, 'collateral', 'arguments');
      const asset = testedAsset(name, on, desk, 'arguments.asset', true), where = asset.token?.network ?? on, chain = where ? networkIdentity(where)?.chain : undefined;
      if (collateral && !chain) absent('arguments.network', 'on which network they would borrow');
      if (collateral && where === 'solana') refuse('ARGUMENTS_INVALID', 'arguments.collateral', 'Aave is not on Solana: call compare_lending_markets for Kamino Lend and Jupiter Lend, and this one without collateral');
      if (collateral && !AAVE_V3_MARKETS.some(market => market.chain === chain)) refuse('ARGUMENTS_INVALID', 'arguments.collateral', 'FloFi reads Aave on Ethereum, Base and Arbitrum One. Say so, and call this one without collateral for the rest');
      // The limit is of CoinGecko's key. Aave is read on chain, by the reader and the cache of the lending pages, and counts nothing here.
      const cost = (history ? 1 : 0) + (asset.token ? TOKEN_RISK_COST : 0);
      if (cost > 0 && !await admit(cost)) return refused('MARKET_REQUEST_LIMITED');
      const [closes, stated, reserves] = await Promise.all([history ? history.daily(subjectOf(asset)).catch(() => null) : null, asset.token ? token(asset.token).catch(() => UNREAD) : null, collateral ? marketOf(aave, chain!) : null]);
      const symbol = assetName({ asset }), own = asset.token ? asset.token.mint.toLowerCase() : null, reserve = reserves?.ok ? reserves.value.reserves.find(item => own ? item.asset.toLowerCase() === own : item.symbol === (asset.coin === 'ETH' ? 'WETH' : asset.coin)) : undefined;
      // On chain and unknown to FloFi, or not in the market at all, are two things.
      const unlisted = reserves?.ok === true && own !== null && reserves.value.unlisted.some(item => item.toLowerCase() === own);
      const evidence: readonly RiskEvidence[] = [...asset.coin ? [nativeEvidence(asset.coin, where)] : tokenEvidence(stated!, { network: asset.token.network, orderUsd: order === null ? null : Number(order) }), ...priceEvidence(closes?.ok ? closes.closes : [], now()),
        ...collateral ? lendingEvidence(reserve ? { reserve, observedAt: reserves!.ok ? reserves!.value.observedAt : '', ...asset.coin === 'ETH' ? { as: 'WETH' } : {} } : reserves?.ok && !unlisted ? 'NOT_LISTED' : null) : []];
      const output = { ok: true, readOnly: true, asset: symbol, ...where ? { network: where } : {}, ...asset.token ? { address: asset.token.mint } : {}, evidence: evidence.map(({ values, ...item }) => ({ ...item, means: MEANS[item.code], ...Object.keys(values).length ? { values } : {} })), ...closes?.ok && closes.mocked || reserves?.ok && reserves.value.provenance === 'MOCKED' ? { testData: true } : {}, notes: NOTES };
      return { name: COPILOT_RISK_TOOL_NAME, category: 'RISK', outcome: 'OK', output: JSON.parse(JSON.stringify(output)) as Record<string, unknown> };
    } catch (cause) { const refusal = refusalOf(cause); if (!refusal) throw cause; return refused(refusal.code, { field: refusal.field, detail: refusal.detail }); }
  }
  return {
    definitions: [COPILOT_RISK_TOOL_DEFINITION],
    run: async (name, raw, { desk }) => {
      if (name !== COPILOT_RISK_TOOL_NAME) return { name: null, category: null, outcome: 'TOOL_NOT_ALLOWED', output: { ok: false, code: 'TOOL_NOT_ALLOWED' } };
      if (!desk) return refused('RISK_CONTEXT_UNAVAILABLE');
      try { return await run(raw, desk); } catch { return refused('RISK_READ_FAILED'); }
    },
  };
}
type Env = Readonly<Record<string, string | undefined>>;
/** The tool of this deployment, over the readers the other surfaces use. */
export const deploymentRiskTool = (env: Env, admit: CopilotRiskDeps['admit'], prepareCatalogs?: CopilotRiskDeps['prepareCatalogs']): CopilotExtraTools =>
  copilotRiskTool({ history: deploymentPriceHistory(env), token: tokenRiskReader(), aave: (chain, signal) => aaveMarketReserves(chain, null, { env, signal }), admit, prepareCatalogs });
