// SPDX-License-Identifier: AGPL-3.0-only
import type { Page } from '@playwright/test';
import { test, expect, openSimulationDetails } from './fixtures';
import { openV2Canvas as openBuilder } from './app-origin';
import { FIXTURE_AT, fixtureRow, fixtureSnapshot } from '../src/test-utils/portfolio-snapshot-fixture';
import { yieldFixture } from '../src/test-utils/yield-chat-fixture';
import { answerYieldRead, yieldReadOf } from '../src/domain/yield-chat';
import { logOut } from './build-entry-navigation';
import { chooseSolanaWallet, installSolanaWallet, jupiterControl, resetJupiterHarness, signRequests } from './jupiter-fixtures';
import { assertSimulationReviewBlocked } from './release-safety-fixtures';

// CG-009: CoinGecko Market Intelligence in the web chat, end to end in the browser, on the MOCKED CoinGecko loopback (e2e/coingecko-harness.mjs)
// and the MOCKED Solana/Jupiter loopback. FloFi answers these messages itself (no model call: replay mode has no recorded answer for them).
// Nothing here reads a live provider. A swap is simulated against the MOCKED chain and, as for every MOCKED result, cannot be authorized: the
// wallet is never asked to sign and nothing is sent (a signed, reconciled swap of an unlisted mint is certified on the mocked chain by the compiler,
// executor and reconciler suites).
if (process.env.FLOFI_MARKET_E2E !== 'MOCKED_LOOPBACK_ONLY') throw new Error('market-intelligence.spec.ts requires FLOFI_MARKET_E2E=MOCKED_LOOPBACK_ONLY');

// The harness's tokens, in its trending order. The second WOJAK is another mint with the same symbol.
const WOJAK = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump', BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', WOJAK_TWO = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
// BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P07): an unlisted mint's label is its verified symbol, else (no verified list loaded here) its honest short mint.
const shown = (mint: string) => `${mint.slice(0, 4)}…${mint.slice(-4)}`;
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
/** A mint as a market table shows it when no two rows need the full address to be told apart (BUILD-FLOFI-UX-AUTOMATION-001). */
const short = (mint: string) => `${mint.slice(0, 4)}…${mint.slice(-4)}`;
const conversation = (page: Page) => page.getByRole('log', { name: 'Conversation' });
const replies = (page: Page) => conversation(page).locator('.message.ai');
/** One message, and FloFi's answer to it (the next assistant message, once it stopped saying it is working). */
async function ask(page: Page, text: string): Promise<string> {
  const before = await replies(page).count();
  await page.locator('#mock-prompt').fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(replies(page)).toHaveCount(before + 1, { timeout: 30_000 });
  await expect(replies(page).last()).not.toContainText(/Interpreting your message|Interpretando|Reading your portfolio|Reading yield markets/, { timeout: 30_000 });
  return (await replies(page).last().innerText()).trim();
}
const marketControl = async (body: Record<string, unknown>): Promise<unknown> =>
  (await (await fetch('http://127.0.0.1:8572/control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as { result: unknown }).result;
const marketRequests = async () => await marketControl({ action: 'requests' }) as string[];
const nodes = (page: Page) => page.locator('.react-flow__node');
/** A wallet funded on the MOCKED chain with SOL, USDC and BONK; BONK and WIF are mocked unlisted mints with a route. */
async function fundedWallet(page: Page) {
  const wallet = await resetJupiterHarness({ mints: [{ mint: BONK, decimals: 5, priceMicroUsd: '20' }, { mint: WIF, decimals: 6, priceMicroUsd: '1840000' }] },
    { usdc: '500000000', tokens: { [BONK]: '1000000000000' } });
  await installSolanaWallet(page, wallet);
  return wallet;
}

test('Journey A: discovery, filters, search, duplicate symbols, research and comparison by exact mint', async ({ page }) => {
  await marketControl({ action: 'reset' });
  await openBuilder(page);
  const trending = await ask(page, 'What is trending on Solana right now?');
  // A table; two rows share the symbol WOJAK, so every row shows its token's full mint.
  for (const mint of [WOJAK, BONK, WIF, WOJAK_TWO]) expect(trending).toContain(` · ${mint}`);
  expect(trending).toContain('pool-level');
  // The same question again is answered from FloFi's cache: CoinGecko is not asked a second time.
  await ask(page, 'Show me trending tokens on Solana');
  expect((await marketRequests()).filter(path => path.includes('trending_pools')).length).toBeLessThanOrEqual(1);

  // A refinement of that list, with the filters the person wrote, applied to the trending list itself.
  const filtered = await ask(page, 'Only those with liquidity above $1M and volume above $500k');
  expect(filtered).toContain('Filters: liquidity ≥ $1M; volume 24h ≥ $500K');
  // No symbol is shared among these rows: each mint is shortened, and the answer says where the full one is.
  expect(filtered).toContain(`Bonk · ${short(BONK)}`);
  expect(filtered).toContain(`WIF (dogwifhat) · ${short(WIF)}`);
  expect(filtered).toContain('Mint addresses are shortened here; research a token to see its full mint.');
  expect(filtered).not.toContain('WOJAK');
  // A screen of every Solana pool by written criteria (CoinGecko's own filter on a paid plan); "at least" is a bound, never an order.
  const screened = await ask(page, 'Show Solana tokens with at least $1M liquidity and 24h volume over $500k');
  expect(screened).toContain('Solana pools that meet your filters\n');
  expect(screened).toContain('Filters: liquidity ≥ $1M; volume 24h ≥ $500K.');
  expect(screened).toContain('CoinGecko applied these filters across Solana\'s pools.');
  expect(screened).toContain(`Bonk · ${short(BONK)}`);
  expect(screened).toContain(`WIF (dogwifhat) · ${short(WIF)}`);
  expect(screened).not.toContain('WOJAK');

  // A search names the network instead of "token"; both mints that share the symbol are listed, each by its own mint.
  const searched = await ask(page, 'Search for wojak on Solana');
  expect(searched).toContain(`WOJAK · ${WOJAK}`);
  expect(searched).toContain(`WOJAK (Wojak Two) · ${WOJAK_TWO}`);
  expect(searched).not.toContain(BONK);
  // A symbol two listed mints share is never resolved: FloFi asks, and the person names the mint.
  const ambiguous = await ask(page, 'Research WOJAK');
  expect(ambiguous).toContain('Several tokens in the list are called WOJAK; FloFi never picks one by its name or symbol');
  expect(ambiguous).not.toContain('Token-level');
  const second = await ask(page, `research ${WOJAK_TWO}`);
  expect(second).toContain(`WOJAK (Wojak Two) on Solana · mint ${WOJAK_TWO}`);
  expect(second).toContain('Token-level (CoinGecko)\n');
  // P10: the web chat draws token-level figures as FloFi's card (label, then value).
  expect(second).toContain('Price\n$0.5\n');

  await ask(page, 'Show me trending tokens on Solana');
  // Token-level and pool-level figures are named as such; a price far below a cent is never shown as zero.
  const research = await ask(page, 'Research the second token');
  expect(research).toContain(`Bonk on Solana · mint ${BONK}`);
  expect(research).toContain('Token-level (CoinGecko)\n');
  expect(research).toContain('Price\n$0.0000123457\n');
  expect(research).toContain('Top pools (pool-level)');
  expect(research).toContain('Holders (CoinGecko)');
  const compared = await ask(page, 'Compare 1 and 3');
  expect(compared).toContain('Side by side, from CoinGecko onchain data (FloFi does not rank or recommend)');
  // P10: FloFi's comparison card, one column per token headed by its symbol (the short mint only where symbols collide).
  expect(compared).toMatch(/WOJAK[\s\S]*WIF/);
  expect(compared).toContain('Holders');
  expect(compared).not.toContain('Bonk');
  const bySymbol = await ask(page, 'Compare Bonk and WIF');
  expect(bySymbol).toMatch(/Bonk[\s\S]*WIF/);
  expect(bySymbol).toContain('Side by side, from CoinGecko onchain data (FloFi does not rank or recommend)');
  // Read only: no step was added and the wallet was asked for nothing.
  await expect(nodes(page)).toHaveCount(0);
});

test('Journey A in Portuguese: the same reads, answered in Portuguese', async ({ page }) => {
  await openBuilder(page);
  const trending = await ask(page, 'Quais tokens estão em alta na Solana?');
  expect(trending).toContain('Em alta na Solana, pela classificação da CoinGecko');
  expect(trending).toContain(`Bonk · ${BONK}`);
  const research = await ask(page, 'Pesquise o segundo token');
  expect(research).toContain(`Bonk na Solana · mint ${BONK}`);
  expect(research).toContain('Nível do token (CoinGecko)\n');
  expect(research).toContain('Preço\n');
  expect(research).toContain('0000123457');
  const compared = await ask(page, 'Compare o primeiro com o terceiro');
  expect(compared).toContain('Lado a lado, com dados onchain da CoinGecko (a FloFi não classifica nem recomenda)');
  expect(compared).toMatch(/WOJAK[\s\S]*WIF/);
});

test('Journey B: a discovered token becomes a Jupiter swap by its exact mint, simulated with Jupiter\'s own quote; MOCKED evidence authorizes nothing', async ({ page }) => {
  await fundedWallet(page);
  await page.goto('/__engineering');
  await ask(page, 'Show me trending tokens on Solana');
  await ask(page, 'Research the second token');
  const added = await ask(page, 'Swap 10 USDC into this token');
  expect(added).toContain(`Swap added to your workflow: 10 USDC · USDC → ${shown(BONK)} · Solana · Jupiter.`);
  expect(added).toContain(`Bonk · mint ${BONK}: the token with this exact mint on Solana`);
  expect(added).toContain('5 decimals as CoinGecko states them, checked on chain at Simulate');
  // BUILD-FLOFI-PRODUCT-POLISH-006 (P01, intentional): a swap answer keeps the exact-mint identity, not the general market-data note.
  expect(added).not.toContain('reference data, not a quote');
  await expect(nodes(page)).toHaveCount(1);
  await expect(nodes(page).first()).toContainText('Jupiter · Solana');

  await page.getByRole('button', { name: 'Simulate workflow' }).click();
  await openSimulationDetails(page);
  const panel = page.getByRole('region', { name: 'Jupiter swap' });
  await chooseSolanaWallet(panel);
  await panel.getByRole('button', { name: 'Simulate swap' }).click();
  // Jupiter's quote on the MOCKED chain ($0.00002 per token), never CoinGecko's reference price ($0.0000123): 10 USDC → 500,000 tokens, 1% tolerance.
  await expect(panel.getByRole('definition').filter({ hasText: '→ expected' })).toContainText('10 USDC → expected 500,000 DezX…B263');
  await expect(panel).toContainText('Minimum received');
  await expect(panel).toContainText('495,000 DezX…B263');
  await expect(panel).toContainText('1.00%');
  // The existing authorization boundary: a MOCKED simulation cannot be reviewed or authorized; no signature was requested and nothing was sent.
  await assertSimulationReviewBlocked(page, () => signRequests(page));
  expect(await jupiterControl({ action: 'sent' })).toBe(0);
});

test('Journey B: SOL, token-to-USDC and token-to-token swaps, a changed amount, and a price condition that is never an immediate order', async ({ page }) => {
  await fundedWallet(page);
  await page.goto('/__engineering');
  await ask(page, 'Show me trending tokens on Solana');
  expect(await ask(page, 'Swap 0.1 SOL into the third token')).toContain(`Swap added to your workflow: 0.1 SOL · SOL → ${shown(WIF)} · Solana · Jupiter.`);
  // "Use 0.2 SOL instead": the same token, the new amount.
  expect(await ask(page, 'use 0.2 SOL instead')).toContain(`0.2 SOL · SOL → ${shown(WIF)} · Solana · Jupiter.`);
  // An amount of the token itself is a sale of that token, whatever the verb.
  expect(await ask(page, 'Swap 1000 of the second token to USDC')).toContain(`1000 ${shown(BONK)} · ${shown(BONK)} → USDC · Solana · Jupiter.`);
  expect(await ask(page, 'Swap 1000 of the second token into the third token')).toContain(`1000 ${shown(BONK)} · ${shown(BONK)} → ${shown(WIF)} · Solana · Jupiter.`);
  const steps = await nodes(page).count();
  expect(steps).toBe(4);
  // A request with a price condition asks for monitoring: it never adds a swap to prepare now.
  const conditional = await ask(page, 'If the second token reaches $0.05, buy 25 USDC of it');
  expect(conditional).not.toContain('Swap added to your workflow');
  await expect(nodes(page)).toHaveCount(steps);
  expect(await signRequests(page)).toBe(0);
  expect(await jupiterControl({ action: 'sent' })).toBe(0);
});

test('Journey C: the connected wallet\'s portfolio, a holding by its position, and no holdings left after the wallet disconnects', async ({ page }) => {
  await fundedWallet(page);
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (intentional): what the person holds comes from the canonical portfolio snapshot, whose own server read has its own suites; price moves, performance and
  // PnL keep the analysis on the MOCKED chain and CoinGecko below. The one snapshot read of the page is answered here for the connected wallet.
  await page.route('**/api/dashboard/snapshot', async route => {
    const { solana } = route.request().postDataJSON() as { solana: string | null };
    await route.fulfill({ json: solana ? { ok: true, omittedWallets: 0, bitcoin: 'NONE', snapshot: fixtureSnapshot({ mocked: true, risk: [], protocols: [],
      wallets: [{ namespace: 'solana', address: solana, verified: false, origin: 'CONNECTED' }], networks: [{ wallet: 0, network: 'solana', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: FIXTURE_AT, code: null }],
      rows: [fixtureRow({ network: 'solana', symbol: 'USDC', address: USDC, units: '500000000', usd: '1', group: 'USDC' }), fixtureRow({ network: 'solana', symbol: 'SOL', decimals: 9, units: '3000000000', usd: '150', group: 'SOL' })] }) }
      : { ok: false, code: 'PORTFOLIO_NO_ACCOUNT' } });
  });
  await page.goto('/__engineering');
  expect(await ask(page, 'Analyze my Solana portfolio')).toContain('Connect your Solana wallet, or sign in to your FloFi account');
  // Connect through the existing swap panel (the chat reads the same connected wallet).
  await ask(page, 'Show me trending tokens on Solana');
  await ask(page, 'Swap 10 USDC into the second token');
  await page.getByRole('button', { name: 'Simulate workflow' }).click();
  await openSimulationDetails(page);
  await chooseSolanaWallet(page.getByRole('region', { name: 'Jupiter swap' }));

  const portfolio = await ask(page, 'How is my wallet doing?');
  // FloFi's card with its state inside it, the allocation bars and the numbered tokens.
  expect(portfolio).toContain('You have $950.00');
  expect(portfolio).toContain('Complete');
  expect(portfolio).toMatch(/1\.\tUSDC\tSolana\t500 USDC\t\$500\.00/);
  expect(portfolio).toMatch(/2\.\tSOL\tSolana\t3 SOL\t\$450\.00/);
  expect(portfolio).toContain('Test data: these balances or prices come from a test');
  const performance = await ask(page, 'How did my portfolio perform over the last 7 days?');
  // P10: the web chat draws the analysis as FloFi's metrics and table, with CoinGecko's PnL, coverage and sources.
  expect(performance).toContain('PnL: CoinGecko\'s all-time figures from the trades it tracked');
  expect(performance).toContain('Realized PnL');
  // A held mint outside the verified token list is counted, never identified or valued by a guess.
  expect(performance).toContain('Tokens held outside the verified token list: 1, not identified or valued here.');
  expect(performance).toContain('not executable quotes');
  expect(performance).toContain('Test data: these balances or prices come from a loopback harness or a fixture');
  expect(performance).toContain('Estimated change (the past 7 days)');
  expect(performance).toContain('not your actual return');
  // A holding by its position: its exact mint is researched, and an operation on it is composed by that mint.
  expect(await ask(page, 'Research the first holding')).toContain(`USDC (USD Coin) on Solana · mint ${USDC}`);
  expect(await ask(page, 'Swap 5 of the first holding into SOL')).toContain('Swap added to your workflow: 5 USDC · USDC → SOL · Solana · Jupiter.');

  // The wallet disconnects: its holdings are no longer referred to, and nothing of it is shown.
  await logOut(page);
  const gone = await ask(page, 'Research the first holding');
  expect(gone).toContain('There is no list in this conversation to refer to yet');
  expect(gone).not.toContain(USDC);
  expect(await ask(page, 'Analyze my Solana portfolio')).toContain('Connect your Solana wallet, or sign in to your FloFi account');
  expect(await signRequests(page)).toBe(0);
});

// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03, B05, B06): one yield question from the answer to the ordinary proposal. The markets are the real service's on closed readers (every rate is invented),
// answered at this page's own endpoint: no chain, provider or model is read.
test('Journey D: where USDC can earn, a card with its source and time at phone width, and a supported market prepared as an ordinary step', async ({ page }) => {
  await fundedWallet(page);
  const reads: string[] = [];
  await page.route('**/api/yields', async route => {
    const read = yieldReadOf(route.request().postDataJSON());
    reads.push(route.request().postData() ?? '');
    await route.fulfill(read ? { json: { ok: true, value: await answerYieldRead(yieldFixture(), read) } } : { status: 400, json: { ok: false, code: 'YIELD_REQUEST_INVALID' } });
  });
  await page.goto('/__engineering');
  const listed = await ask(page, 'Where can I earn on USDC on Solana?');
  // Each market with its rate, what it is made of and its size; then where the rates came from and when.
  expect(listed).toContain('Where USDC can earn · Solana');
  expect(listed).toContain('Highest APY first. Higher is not safer.');
  expect(listed).toMatch(/USDC · Jupiter Lend · Solana \(Earn\): 5\.12% APY/);
  expect(listed).toContain('base 3.04% + rewards 2.08%');
  expect(listed).toMatch(/USDC · Kamino Lend · Solana: 4\.7% APY/);
  expect(listed).toContain('$8M supplied');
  expect(listed).toContain('Read on chain · Dec 20, 2026, 12:00 PM UTC');
  // What FloFi can do is a button; only a market it cannot act on carries a note.
  await expect(replies(page).last().getByRole('button', { name: 'Supply USDC to Kamino Lend on Solana' })).toBeVisible();
  expect(listed).not.toMatch(/Research only|Closed now/);
  // No external provider is enabled here, so none is named.
  expect(listed).not.toMatch(/llama/i);
  // The question about the markets says nothing about the person.
  expect(reads).toHaveLength(1);
  expect(reads[0]).not.toMatch(/wallet|owner|address":"/i);
  const compared = await ask(page, 'Compare the first two');
  expect(compared).toContain('Total supplied');
  // Phone width, both themes: the comparison stays inside the conversation.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('tab', { name: /^Conversation/ }).click();
  const card = replies(page).last().locator('[data-visual="comparison"]');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await expect(card).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), theme).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // The first market of the latest list becomes the step the same sentence would add. Nothing is signed or sent.
  expect(await ask(page, 'Deposit 10 USDC in the first')).toContain('Supply added to your workflow: 10 USDC · Jupiter Lend Earn · USDC · Solana · Jupiter Lend.');
  await expect(nodes(page)).toHaveCount(1);
  expect(await signRequests(page)).toBe(0);
});

// Last: it leaves CoinGecko paused for this server process (as a real rate limit would).
test('a rate-limited provider is said as it is, shows nothing in its place, and is not asked again', async ({ page }) => {
  await openBuilder(page);
  await marketControl({ action: 'fail', match: 'new_pools', status: 429 });
  const refused = await ask(page, 'Any new tokens launched today?');
  expect(refused).toContain('CoinGecko is limiting requests right now; try again in a few minutes.');
  expect(refused).not.toContain('mint ');
  expect(await ask(page, 'Any new tokens launched today?')).toContain('CoinGecko is limiting requests right now');
  expect((await marketRequests()).filter(path => path.includes('new_pools'))).toHaveLength(1);
});
