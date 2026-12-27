// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-001 (P02): what the configured provider really has, for the owner to run with their own key. It reads the same history the backtest reads, once for each asset, and prints for each
 * the first and the last close, how many there are and the days without one. Never in CI, and nothing is asked without a key: a skipped run is no evidence of coverage.
 *
 *   COINGECKO_API_KEY=… COINGECKO_API_PLAN=demo pnpm vitest run apps/reference-dapp/src/server/price-history.live.test.ts
 *
 * The key is read from the environment and never printed. `FLOFI_HISTORY_OUT` names a file for the table.
 */
import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { PriceSubject } from '../automations/expression';
import { backtest, CLOSE_PUBLISHED_MS, closeKnownAt, coverageOf } from '../domain/backtest';
import { scenarioOf, type TestedAsset } from '../domain/backtest-scenario';
import { DAY_MS } from '../domain/price-series';
import { coinGeckoConfig, coinGeckoHarness } from './market-overview';
import { createPriceHistory } from './price-history';

const ready = coinGeckoConfig(process.env) !== null && !coinGeckoHarness(process.env);
/** The coins FloFi prices by name, and one official token on each kind of network. */
const ASSETS: readonly (readonly [name: string, subject: PriceSubject, asset: TestedAsset])[] = [
  ['ETH', { asset: 'ETH' }, { coin: 'ETH' }], ['BTC', { asset: 'BTC' }, { coin: 'BTC' }], ['SOL', { asset: 'SOL' }, { coin: 'SOL' }],
  ...([['cbBTC on Base', { network: 'base', mint: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', decimals: 8, symbol: 'cbBTC' }], ['ARB on Arbitrum One', { network: 'arbitrum-one', mint: '0x912CE59144191C1204E64559FE8253a0e49E6548', decimals: 18, symbol: 'ARB' }], ['UNI on Ethereum', { network: 'ethereum', mint: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', decimals: 18, symbol: 'UNI' }],
    ['BONK on Solana', { network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' }]] as const).map(([name, token]) => [name, { asset: 'TOKEN', token }, { token }] as const)];

it.skipIf(!ready)('the closes of the provider cover a backtest of ninety days, for each of these assets', async () => {
  const now = Date.now(), history = createPriceHistory({ env: process.env })!, rows: string[] = ['| Asset | First close | Last close | Closes | Days without one | 90 days, weekly |', '| --- | --- | --- | ---: | --- | --- |'];
  for (const [name, subject, asset] of ASSETS) {
    const answer = await history.daily(subject);
    if (!answer.ok) { rows.push(`| ${name} | | | | ${answer.code} | |`); continue; }
    const coverage = coverageOf(answer.closes)!, scenario = scenarioOf({ asset: null, network: null, amount: '100', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: null, timezone: null, firstDate: null, days: 90, start: null, end: null, rule: null, budget: null }, null, asset, { timezone: 'UTC', now }), result = backtest(scenario, answer.closes, now);
    rows.push(`| ${name} | ${coverage.first} | ${coverage.last} | ${answer.closes.length} | ${coverage.missing.join(', ') || 'none'} | ${result.status}${result.status === 'TESTED' ? `, ${result.count} purchases` : ''} |`);
  }
  const table = [`Read ${new Date(now).toISOString()} from CoinGecko, one close a day at 00:00 UTC, taken as published ${CLOSE_PUBLISHED_MS / 60_000} minutes later.`, '', ...rows].join('\n');
  console.info(table); if (process.env.FLOFI_HISTORY_OUT) writeFileSync(process.env.FLOFI_HISTORY_OUT, `${table}\n`);
  const eth = await history.daily({ asset: 'ETH' }); expect(eth.ok).toBe(true); if (eth.ok) { expect(eth.closes.at(-1)!.day).toBeGreaterThanOrEqual(closeKnownAt(now) - 1); expect(eth.closes.length * DAY_MS).toBeGreaterThanOrEqual(90 * DAY_MS); }
}, 120_000);

/**
 * BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 (P02): how far back this key's plan really goes, before anybody makes the window of a backtest longer. It asks for a year, once for a coin and once for a token by its address, and prints
 * what came back. It changes nothing: a deployment asks for 92 days. Whether the plan's terms allow the use is for the owner to read, not for this to say.
 */
it.skipIf(!ready)('how many days before today the plan answers for, when a year is asked', async () => {
  const rows: string[] = ['| Asset | Asked | First close | Closes | Days without one |', '| --- | ---: | --- | ---: | ---: |'];
  for (const [name, subject] of ASSETS.filter(([own]) => own === 'ETH' || own === 'cbBTC on Base')) {
    // One reader each: a refusal pauses the reader, and the other would not be asked at all.
    const answer = await createPriceHistory({ env: process.env, days: 365 })!.daily(subject), coverage = answer.ok ? coverageOf(answer.closes) : null; rows.push(coverage && answer.ok ? `| ${name} | 365 | ${coverage.first} | ${answer.closes.length} | ${coverage.missing.length} |` : `| ${name} | 365 | ${answer.ok ? 'none' : answer.code} | | |`); }
  console.info(rows.join('\n')); expect(rows).toHaveLength(4);
}, 60_000);
