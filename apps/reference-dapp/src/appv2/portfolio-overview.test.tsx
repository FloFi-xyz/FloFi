// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A07: the Portfolio page on the canonical snapshot. The connected wallets' balances are on screen while it is read; then its totals, wallets, unverified tokens, fees, risk and
 * gaps are, each partial figure with the word beside it. Another account, a sign-out, a wallet proof and a settled operation leave no figure behind.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { HookHarness } from '../test-utils/hook-harness';
import { FIXTURE_EVM, FIXTURE_SOLANA, fixtureInput, fixtureRow, fixtureSnapshot, partialFixture } from '../test-utils/portfolio-snapshot-fixture';
import { ProductBootstrapProvider } from '../state/product-bootstrap';
import { forgetPages, keepPage, PAGE_KEPT_MS } from '../state/page-memory';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import type { PortfolioSnapshot, WebPortfolioRequest } from '../domain/portfolio-snapshot';

const f = vi.hoisted(() => ({ privy: { ready: true, authenticated: true, userId: 'did:a' as string | null, getAccessToken: async () => 'token-of-a' as string | null }, positions: vi.fn(), bitcoin: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks,
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => f.privy, currentFloFiPrivy: () => f.privy }));
vi.mock('../app/portfolio-action', () => ({ walletPortfolio: vi.fn() }));
vi.mock('../app/account-action', () => ({ bitcoinWalletList: f.bitcoin }));
vi.mock('../state/jupiter-store', () => ({ useJupiter: vi.fn() }));
vi.mock('../components/dashboard/defi-positions', () => ({ PositionResults: () => null, read: (...args: unknown[]) => f.positions(...args) }));
const { countedValue, groupsOf, PortfolioPage, positionFigure, usePortfolioSnapshot } = await import('./portfolio');
const { AppV2Locale, translateV2 } = await import('./locale');
const { revalidatePortfolio } = await import('./portfolio-store');
void AppV2Locale;
const language = vi.hoisted(() => ({ value: 'EN' as 'EN' | 'PT' }));
vi.mock('../i18n/locale', async original => { const real = await original<typeof import('../i18n/locale')>();
  return { ...real, useLocale: () => ({ language: language.value, setLanguage: () => undefined, t: <T,>(input: T, ...values: (string | number)[]) => translateV2(language.value, input, ...values) }) }; });

let host: HookHarness;
const browser = new EventTarget(), flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise(done => { setTimeout(done, 0); }); };
const overview = { loading: false, restoring: false, executed: null, executedOne: false } as unknown as Parameters<typeof PortfolioPage>[0]['overview'];
const connected = { format: 'flofi.wallet-portfolio.v2', observedAt: '2026-12-20T12:00:00.000Z', accounts: [{ ecosystem: 'evm', address: FIXTURE_EVM }, { ecosystem: 'solana', address: FIXTURE_SOLANA }],
  networks: [{ id: 'base', name: 'Base', chain: 'eip155:8453', chainId: 8453, ecosystem: 'evm', status: 'READ', provenance: 'PUBLIC_MAINNET', observedAt: '2026-12-20T12:00:00.000Z', block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }],
  holdings: [{ networkId: 'base', network: 'Base', chain: 'eip155:8453', symbol: 'USDC', name: 'USD Coin', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, units: '100000000', displayUnits: '100000000', displayBasis: 'RAW',
    unavailableCode: null, native: false, provenance: 'PUBLIC_MAINNET', price: { usd: '1', source: 'CHAINLINK', observedAt: '2026-12-20T11:59:00.000Z' }, valueUsd: '100.00', logo: null }],
  pricedTotalUsd: '100.00', unpricedCount: 0, unlisted: 0, priceSource: 'CHAINLINK', mocked: false };
const asked: WebPortfolioRequest[] = [];
/** The snapshot answers what this says; a promise that never settles is one still being read. */
let answer: () => Promise<unknown> | unknown;
const ok = (snapshot: PortfolioSnapshot, extra: Record<string, unknown> = {}) => () => ({ ok: true, snapshot, omittedWallets: 0, bitcoin: 'NONE', ...extra });
beforeEach(() => {
  host = new HookHarness(); f.privy = { ready: true, authenticated: true, userId: 'did:a', getAccessToken: async () => 'token-of-a' }; language.value = 'EN'; asked.length = 0; answer = ok(fixtureSnapshot());
  vi.stubGlobal('window', browser); vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' })); vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/dashboard/portfolio') return { ok: true, json: async () => ({ ok: true, portfolio: connected }) };
    expect(url).toBe('/api/dashboard/snapshot'); asked.push(JSON.parse(String(init!.body)) as WebPortfolioRequest); const value = await answer(); return { ok: true, json: async () => value };
  }));
  f.positions.mockReset(); f.positions.mockImplementation(async (_: AbortSignal, of?: unknown) => of ? [] : []); f.bitcoin.mockReset(); forgetPages();
});
afterEach(async () => { await release(); vi.unstubAllGlobals(); });

function open({ evm = FIXTURE_EVM as string | null, solana = FIXTURE_SOLANA as string | null, scope = 'scope-a', bitcoin = false, with: given = overview } = {}) {
  host.unmount(); host = new HookHarness();
  const page = () => host.render(() => renderToStaticMarkup(<ProductBootstrapProvider value={{ walletHint: [], copilotMode: null, conversationScope: scope }}>
    <PortfolioPage label="Portfolio" overview={given} wallet={{ evm, solana, bitcoin: bitcoin ? <i>btc</i> : null } as unknown as Parameters<typeof PortfolioPage>[0]['wallet']}/></ProductBootstrapProvider>));
  return { page, settle: async () => { for (let i = 0; i < 4; i++) { await flush(); page(); } return page(); } };
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/&#x27;/g, '\'').trim();
/** A read still under way. `release` ends every one of them (identical questions share the one in flight, whichever test asked). */
const waiting: (() => void)[] = [], never = () => new Promise(resolve => { waiting.push(() => resolve({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' })); });
const release = async () => { host.unmount(); for (const end of waiting.splice(0)) end(); await flush(); };

describe('the page on the snapshot', () => {
  it('BUILD-FLOFI-UX-POLISH-001 (P05): draws its structure at once, with no figure before one is read', () => {
    const html = open().page(), shown = text(html);
    expect(shown).toMatch(/Net worth Reading… In wallets Available In DeFi positions Debt Assets/); expect(shown).not.toMatch(/\$|—|Total balance|Partial|Not known|Connected wallets only/); expect(html).not.toContain('<table');
  });
  it('P05: the history that is still being read holds nothing back, and neither "Needs you" nor "Current execution" is on the page', async () => {
    answer = never; const busy = { ...overview, loading: true }, shown = text(await open({ with: busy }).settle());
    expect(shown).toMatch(/Total balance \$100\.00 Reading…/); expect(shown).toContain('USDC Base'); expect(shown).not.toMatch(/Needs you|Current execution/); expect(shown).toContain('View execution history');
  });
  it('shows the connected balances as soon as they are read, says they are only those, then leads with the net worth and its state', async () => {
    answer = never; const view = open(); let shown = text(await view.settle());
    expect(shown).toMatch(/Total balance \$100\.00 Reading… Connected wallets only\. Positions and your other wallets are still being read\./); expect(shown).toContain('USDC Base 0x1111…1111 100 $100.00'); expect(shown).not.toContain('Net worth');
    await release(); answer = ok(fixtureSnapshot()); shown = text(await open().settle());
    expect(shown).toMatch(/Net worth \$5,662\.00 Complete In wallets \$2,162\.00/);
    // A whole figure says nothing about itself, and there is no panel of notes under it.
    expect(shown).not.toMatch(/leave out|Everything|Oldest figure|private balance/);
    expect(shown).toMatch(/In wallets \$2,162\.00 Available \$2,108\.00 Network fees \$42\.00 · Outside FloFi \$12\.00 In DeFi positions \$5,000\.00 Debt \$1,500\.00/); expect(shown).not.toContain('· partial');
  });
  it('BUILD-FLOFI-UFA-002: what can be used stands apart from what is there, adds up with what is held back, and a row says so only where open work or an issuer holds a part', async () => {
    const base = fixtureInput(), usdc = base.rows[0]!.asset.key, holds = (held: object[]) => [{ wallet: 0, code: null, held, inTransit: [] }, ...base.holds!.slice(1)] as NonNullable<typeof base.holds>;
    answer = ok(fixtureSnapshot({ holds: holds([{ asset: usdc, units: '40000000', sent: '0', operations: 1 }]) })); let shown = text(await open().settle());
    expect(shown).toMatch(/In wallets \$2,162\.00 Available \$2,068\.00 Reserved \$40\.00 · Network fees \$42\.00 · Outside FloFi \$12\.00 In DeFi/); expect(shown).toContain('USDC Base 0x1111…1111 100 Available: 60 $100.00'); expect(shown.match(/Available:/g)).toHaveLength(1);
    // Records that were not read make the figure partial, with the reason as its hint; and a wallet that was not proven says what to do.
    await release(); answer = ok(fixtureSnapshot({ holds: [] })); const html = await open().settle(); shown = text(html); expect(shown).toMatch(/Available · partial \$2,108\.00 Open operations not checked\./); expect(html).toContain('title="Open operations not checked."');
    expect(text(html.replace(/<(p|span)[^>]*srOnly[^>]*>.*?<\/\1>/g, ''))).not.toContain('not checked'); expect(shown).toMatch(/Net worth \$5,662\.00 Complete/);
    language.value = 'PT'; await release(); answer = ok(fixtureSnapshot({ holds: holds([{ asset: usdc, units: '40000000', sent: '40000000', operations: 1 }]) })); shown = text(await open().settle());
    expect(shown).toMatch(/Disponível · parcial \$2\.068,00 Há uma operação sendo confirmada\. Reservado \$40,00 · Taxas de rede \$42,00 · Fora da FloFi \$12,00/); expect(shown).toContain('Disponível: 60');
  });
  it('asks for the connected wallets once, and lists the allocation, the fees and the risk apart, with no list of wallets and no list apart of tokens outside FloFi’s list', async () => {
    const html = await open().settle(), shown = text(html);
    expect(asked).toEqual([{ evm: FIXTURE_EVM, solana: FIXTURE_SOLANA, bitcoin: null, accessToken: null }]);
    // Owner request of 2026-12-24: neither list is drawn, not even folded away. A token outside the catalog that a total counts is a row of the one table (BUILD-FLOFI-FINANCIAL-RELIABILITY-001, P04).
    expect(shown).not.toMatch(/Connected here|In your account|Wallets EVM|Tokens outside|Not verified by FloFi|0xaaaa…aaaa|tokens? hidden|Anyone can create/); expect(html).not.toContain('<details');
    expect(shown).toMatch(/Allocation By network Base 71\.4% \$5,112\.00 Ethereum 27\.9% \$2,000\.00 Solana 0\.7% \$50\.00/); expect(shown).toMatch(/By protocol Aave V3 69\.8% \$5,000\.00 In wallets 30\.2% \$2,162\.00/);
    const table = /<table[\s\S]*<\/table>/.exec(html)![0]; expect(text(table)).toBe('Asset Network Wallet Quantity Value ETH Ethereum 0x2222…2222 0.5 $2,000.00 USDC Base 0x1111…1111 100 $100.00 SOL Solana 7xKX…gAsU 0.25 $50.00 NOPE Base 0x1111…1111 12 $12.00');
    expect(shown).toMatch(/In wallets \$2,162\.00/);
    expect(shown).toMatch(/Fees and rewards to collect Not in the total 3\.2 USDC Orca Whirlpools · Solana · 7xKX…gAsU \$3\.20/); expect(shown).toMatch(/Loan risk Aave V3 · Base · 0x1111…1111 Health factor 2\.4666\. Liquidation starts below 1\./);
  });
  it('tells a reward from a fee, marks one that is only a part or not claimable yet, and says which rewards were not read instead of leaving them out', async () => {
    const whole = fixtureSnapshot(), fee = whole.rows.find(row => row.kind === 'COLLECTABLE_FEE')!, owed = { ...fee, kind: 'REWARD' as const, protocol: 'Kamino Lend', positionId: 'k1', valueUsd: '1.25', units: '1250000', recorded: true as const, waiting: true as const };
    const unread = [{ wallet: owed.wallet, network: 'solana', protocol: 'Kamino Lend', positionId: 'k2', code: 'KAMINO_FARMS_UNAVAILABLE' }];
    answer = ok({ ...whole, rows: [...whole.rows, owed], rewards: unread } as typeof whole); const html = await open().settle(), shown = text(html);
    expect(shown).toMatch(/Fees and rewards to collect Partial Not in the total/); expect(shown).toMatch(/≥ 1\.25 USDC Reward · Kamino Lend · Solana · 7xKX…gAsU · not claimable yet \$1\.25/); expect(shown).toMatch(/\$4\.45 in all \(partial\)/);
    expect(html).toContain('title="The rewards of these positions could not be read: Kamino Lend · Solana');
    // Nothing to collect that is known, and something nobody read: the panel stays, or it would look like nothing is owed.
    answer = ok({ ...whole, rows: whole.rows.filter(row => row.kind !== 'COLLECTABLE_FEE'), rewards: unread } as typeof whole); expect(text(await open().settle())).toMatch(/Fees and rewards to collect Partial Not in the total .*— Reward · /);
  });
  it('never says that nothing was found beside a net worth that counts a token outside the list', async () => {
    const whole = fixtureSnapshot(), outside = whole.rows.filter(row => row.asset.symbol === 'NOPE'); answer = ok({ ...whole, rows: outside } as typeof whole); let shown = text(await open().settle());
    expect(shown).toMatch(/NOPE Base 0x1111…1111 12 \$12\.00/); expect(shown).not.toMatch(/No token of|No balances found/);
    await release(); answer = ok({ ...whole, rows: outside.map(row => ({ ...row, price: null, valueUsd: null, unpriced: 'NO_PRICE' as const })) } as typeof whole); shown = text(await open().settle()); expect(shown).not.toContain('NOPE Base');
    expect(shown).toContain('No token of FloFi’s list was found on the networks read.'); expect(shown).not.toContain('No balances found');
    await release(); answer = ok({ ...whole, rows: [] } as typeof whole); shown = text(await open().settle()); expect(shown).toContain('No balances found on the networks read.');
  });
  it('labels a partial figure where it is shown and names what is missing, never as zero and never as a code', async () => {
    answer = ok(partialFixture(), { omittedWallets: 2 }); const html = await open().settle(), shown = text(html);
    expect(shown).toMatch(/Assets found \$162\.00 Partial Net worth is not shown because debts could not be read: Aave V3 · Base \(0x1111…1111\)\./);
    expect(shown).toMatch(/In wallets · partial \$162\.00 Available · partial \$148\.00 .*Balances could not be read: Ethereum \(0x2222…2222\)\. .*Network fees \$2\.00 · Outside FloFi \$12\.00 In DeFi positions · partial — Not known Debt · partial — Not known/);
    expect(shown).toContain('Balances could not be read: Ethereum (0x2222…2222).'); expect(shown).toMatch(/WEIRD Base 0x1111…1111 7 — Price could not be read now/); expect(shown).toContain('2 more wallets of your account are not in these figures.');
    expect(shown).not.toMatch(/PORTFOLIO_|UNAVAILABLE|PRICES_/); expect(shown).not.toContain('$0.00');
  });
  it('draws only "Partial" beside a figure that is not whole: the reasons are the pill\'s hint and for a screen reader, never sentences on the page', async () => {
    answer = ok(partialFixture(), { omittedWallets: 2 }); const html = await open().settle(), drawn = text(html.replace(/<(p|span)[^>]*srOnly[^>]*>.*?<\/\1>/g, ''));
    expect(drawn).toMatch(/Assets found \$162\.00 Partial In wallets · partial \$162\.00 Available · partial \$148\.00 Network fees \$2\.00 · Outside FloFi \$12\.00 In DeFi positions · partial — Debt · partial — Assets/);
    expect(drawn).not.toMatch(/could not be read:|not shown because|Not known|may be missing|not in these figures/);
    expect(html).toMatch(/title="Net worth is not shown because debts could not be read: Aave V3 · Base \(0x1111…1111\)\.[^"]*Balances could not be read: Ethereum/);
  });
  it('shows the connected wallets’ balances and says so when the whole portfolio cannot be read, and keeps the last one when a refresh fails', async () => {
    answer = () => ({ ok: false, code: 'PORTFOLIO_BUSY' }); let shown = text(await open().settle());
    expect(shown).toMatch(/Total balance \$100\.00 Partial The whole portfolio could not be read now\. These are the balances of the connected wallets\./); expect(shown).not.toContain('PORTFOLIO_BUSY');
    answer = ok(fixtureSnapshot()); await open().settle(); answer = () => ({ ok: false, code: 'PORTFOLIO_BUSY' });
    shown = text(await open().settle()); expect(shown).toMatch(/Net worth \$5,662\.00 Complete Refresh failed\. Try again\./);
  });
  it('says it in Portuguese, with the boards’ separators', async () => {
    language.value = 'PT'; answer = ok(partialFixture(), { omittedWallets: 1 }); const shown = text(await open().settle());
    expect(shown).toMatch(/Ativos encontrados \$162,00 Parcial O patrimônio líquido não é mostrado porque as dívidas não puderam ser lidas: Aave V3 · Base/);
    expect(shown).toContain('Em carteiras · parcial'); expect(shown).toContain('Mais 1 carteira da sua conta não está nestes valores.'); expect(shown).not.toMatch(/Net worth|Not known|could not be read/);
  });
  it('a wallet that is not in the figures is said beside the figure, whichever wallet it is, and never beside "Complete"', async () => {
    const leftOut = (shown: string) => /Net worth \$5,662\.00 Partial (.*?) In wallets/.exec(shown)?.[1];
    answer = ok(fixtureSnapshot(), { omittedWallets: 1 }); let shown = text(await open().settle()); expect(shown).toMatch(/Net worth \$5,662\.00 Partial/); expect(leftOut(shown)).toBe('1 more wallet of your account is not in these figures.');
    f.bitcoin.mockResolvedValue({ ok: true, value: { embedded: ['bc1qembedded', 'bc1qsecond', 'bc1qthird'], external: 'bc1qexternal', externalLinked: true } }); answer = ok(fixtureSnapshot(), { bitcoin: 'READ' }); forgetPages();
    shown = text(await open({ bitcoin: true }).settle()); expect(shown).toMatch(/In wallets · partial .* In DeFi positions · partial .* Debt · partial/);
    expect(leftOut(shown)).toBe('Another Bitcoin wallet of your account is not in these figures.');
  });
  it('BUILD-BITCOIN-WALLET-005 (P07): draws what is confirmed, waiting, spendable, reserved and protected of each Bitcoin wallet apart from the total, and never a part that was not read', async () => {
    const BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', EMBEDDED = 'bc1q8h8s4zd9y0lkrx334aqnj4ykqs220ss735a3gh', input = fixtureInput();
    const row = (wallet: number, units: string) => fixtureRow({ wallet, network: 'bitcoin', symbol: 'BTC', decimals: 8, units, usd: '100000', group: 'BTC' });
    const holdings = { observedAt: input.observedAt, pendingSats: '0', reservedSats: null, spendableSats: null, protectedSats: null };
    const all = fixtureSnapshot({ wallets: [...input.wallets, ...[BTC, EMBEDDED].map(address => ({ namespace: 'bip122' as const, address, verified: true, origin: 'CONNECTED' as const }))], rows: [...input.rows, row(3, '1000000'), row(4, '500000')], bitcoin: [
      { ...holdings, wallet: 3, confirmedSats: '1000000', pendingSats: '-20000', spendableSats: '700000', reservedSats: '100000', protectedSats: '200000', code: null },
      { ...holdings, wallet: 4, confirmedSats: '500000', code: 'BITCOIN_WALLET_SIGNING_UNAVAILABLE' }] });
    answer = ok(all, { bitcoin: 'READ' }); let shown = text(await open().settle());
    expect(shown).toContain('Native bitcoin 0.015 BTC'); expect(shown).toMatch(/Waiting to confirm: −0\.0002 BTC, not in the total Spendable now: 0\.007 BTC Reserved by transfers in progress: 0\.001 BTC Protected or in use: [^:]*: 0\.002 BTC 0\.01 BTC \$1,000\.00/);
    expect(shown).toMatch(/This wallet only receives for now 0\.005 BTC \$500\.00/); expect(shown.match(/Spendable now/g)).toHaveLength(1); expect(shown).toContain('FloFi does not know what this bitcoin cost');
    // The total counts the confirmed balance once: the fixture's and these two.
    expect(all.totals.netUsd).toBe('7162.00'); forgetPages(); language.value = 'PT'; shown = text(await open().settle());
    for (const said of ['Bitcoin nativo', 'Disponível agora: 0,007 BTC', 'Reservado por transferências em andamento', 'fora do total', 'Por enquanto, esta carteira só recebe', 'Não mostramos lucro ou prejuízo']) expect(shown).toContain(said);
  });
  it('a fee without a price makes the sum of the fees partial and is named, while the net worth it is not part of stays complete', async () => {
    answer = ok(fixtureSnapshot({ rows: [...fixtureInput().rows, fixtureRow({ wallet: 1, network: 'solana', symbol: 'SOL', decimals: 9, units: '90000000000', group: 'SOL', kind: 'COLLECTABLE_FEE', protocol: 'Orca Whirlpools', positionId: 'orca:1', discovery: 'POSITION', unpriced: 'PRICES_UNAVAILABLE' })] }));
    let shown = text(await open().settle()); expect(shown).toMatch(/90 SOL Orca Whirlpools · Solana · 7xKX…gAsU Price could not be read now \$3\.20 in all \(partial\)/); expect(shown).toMatch(/Net worth \$5,662\.00 Complete In wallets/);
    forgetPages(); language.value = 'PT'; shown = text(await open().settle()); expect(shown).toContain('$3,20 ao todo (parcial)'); expect(shown).toContain('O preço não pôde ser lido agora');
  });
  it('marks a debt that may be missing beside its own figure', async () => {
    answer = ok(fixtureSnapshot({ rows: fixtureInput().rows.filter(row => row.protocol !== 'Aave V3'), risk: [], protocols: fixtureInput().protocols.map(protocol => protocol.protocol === 'Kamino Lend' ? { ...protocol, status: 'PARTIAL', gap: 'LIMITED' } : protocol) }));
    const shown = text(await open().settle()); expect(shown).toMatch(/In DeFi positions · partial \$0\.00 Debt · partial \$0\.00/);
  });
  it('says that no network is read instead of saying that everything was', async () => {
    answer = ok(fixtureSnapshot({ rows: [], risk: [], protocols: [], networks: fixtureInput().networks.map(network => ({ ...network, status: 'NOT_ENABLED', discovery: 'UNSUPPORTED', observedAt: null })) }));
    const shown = text(await open().settle()); expect(shown).toMatch(/Partial No total is shown because FloFi reads no network of these wallets right now\./);
  });
  it('draws a hostile token name as text', async () => {
    const input = fixtureInput(), html = await (answer = ok(fixtureSnapshot({ rows: [...input.rows, fixtureRow({ symbol: '<img src=x onerror=alert(1)>', address: '0x' + 'e'.repeat(40), units: '1000000', usd: '1' })] })), open().settle());
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;'); expect(html).not.toContain('<img src=x');
  });
});

describe('whose figures may be drawn', () => {
  type Whole = ReturnType<typeof usePortfolioSnapshot>;
  function Probe({ use, evm, bitcoin }: { use: (value: Whole) => void; evm: string | null; bitcoin: boolean }) { use(usePortfolioSnapshot(evm, null, bitcoin)); return null; }
  const visit = (evm: string | null = FIXTURE_EVM, scope = 'scope-a', bitcoin = false) => { host.unmount(); host = new HookHarness();
    const read = () => { let value!: Whole; host.render(() => renderToStaticMarkup(<ProductBootstrapProvider value={{ walletHint: [], copilotMode: null, conversationScope: scope }}><Probe use={v => { value = v; }} evm={evm} bitcoin={bitcoin}/></ProductBootstrapProvider>)); return value; };
    return { read, first: read(), settle: async () => { for (let i = 0; i < 3; i++) { await flush(); read(); } return read(); } }; };
  const remember = async () => { await release(); forgetPages(); answer = ok(fixtureSnapshot()); await visit().settle(); answer = never; };
  const net = (value: Whole) => value.value?.snapshot.totals.netUsd ?? null;
  it('the next visit of the same person draws the last one at once; another wallet, account, sign-out, proof or an old one draws nothing', async () => {
    await remember(); expect(net(visit().first)).toBe('5662.00'); expect(visit().first.loading).toBe(true);
    await remember(); expect(net(visit('0x' + '9'.repeat(40)).first)).toBeNull(); await remember(); expect(net(visit(FIXTURE_EVM, 'scope-b').first)).toBeNull();
    for (const next of [{ userId: 'did:b' }, { userId: null, authenticated: false }, { userId: null, ready: false }]) {
      f.privy = { ...f.privy, ready: true, authenticated: true, userId: 'did:a' }; await remember(); f.privy = { ...f.privy, ...next }; expect(net(visit().first)).toBeNull();
    }
    f.privy = { ...f.privy, ready: true, authenticated: true, userId: 'did:a' };
    await remember(); browser.dispatchEvent(new CustomEvent(WALLET_PROOF_CHANGED)); expect(net(visit().first)).toBeNull(); await remember(); host.unmount(); browser.dispatchEvent(new Event('focus')); expect(net(visit().first)).toBeNull();
    await remember(); const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + PAGE_KEPT_MS + 1); try { expect(net(visit().first)).toBeNull(); } finally { clock.mockRestore(); }
  });
  it('an account that changes while the page is open drops the figures at once, and a late answer of the last one is never drawn', async () => {
    let late!: (value: unknown) => void; answer = () => new Promise(resolve => { late = resolve; }); const page = visit(); await flush();
    f.privy = { ...f.privy, userId: 'did:b' }; const first = late; answer = never; expect(net(page.read())).toBeNull(); first({ ok: true, snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }); expect(net(await page.settle())).toBeNull();
    await release(); f.privy = { ...f.privy, userId: 'did:a' }; answer = ok(fixtureSnapshot()); const shown = visit(); expect(net(await shown.settle())).toBe('5662.00');
    answer = never; f.privy = { ...f.privy, userId: null, authenticated: false }; expect(net(shown.read())).toBeNull();
    // Nothing of the account that left is kept, under its own name either once the page forgets it.
    f.privy = { ...f.privy, userId: 'did:b' }; expect(net(visit().first)).toBeNull();
  });
  it('an operation that settles drops the figures and asks for them again as settled; a refresh keeps them meanwhile and asks as usual', async () => {
    const page = visit(); expect(net(await page.settle())).toBe('5662.00'); answer = never; revalidatePortfolio(); expect(net(page.read())).toBeNull(); await flush(); expect(asked.at(-1)).toMatchObject({ settled: true });
    await release(); answer = ok(fixtureSnapshot()); const other = visit(); await other.settle(); answer = never; other.read().refresh(); const during = other.read(); expect([net(during), during.loading]).toEqual(['5662.00', true]); await flush(); expect(asked.at(-1)).not.toHaveProperty('settled');
  });
  it('another account never joins the read the last one left under way, and nothing of it is kept under the new name', async () => {
    let late!: (value: unknown) => void; answer = () => new Promise(resolve => { late = resolve; }); visit(); await flush(); expect(asked).toHaveLength(1); const first = late; host.unmount();
    f.privy = { ...f.privy, userId: 'did:b', getAccessToken: async () => 'token-of-b' }; answer = never; const page = visit(); await flush(); expect(asked).toHaveLength(2);
    first({ ok: true, snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }); const shown = await page.settle(); expect([net(shown), shown.loading]).toEqual([null, true]); expect(net(visit().first)).toBeNull();
  });
  it('a read under way before an operation settled, a wallet proof or a return to this tab is never the next visit’s answer; the same question otherwise is', async () => {
    const before = async () => { await release(); forgetPages(); asked.length = 0; let late!: (value: unknown) => void; answer = () => new Promise(resolve => { late = resolve; }); visit(); await flush(); host.unmount(); return late; };
    for (const event of [() => revalidatePortfolio(), () => browser.dispatchEvent(new CustomEvent(WALLET_PROOF_CHANGED)), () => browser.dispatchEvent(new Event('focus'))]) {
      const first = await before(); event(); answer = never; const page = visit(); await flush(); expect(asked).toHaveLength(2); first({ ok: true, snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }); const shown = await page.settle(); expect([net(shown), shown.loading]).toEqual([null, true]);
    }
    const first = await before(), page = visit(); await flush(); expect(asked).toHaveLength(1); first({ ok: true, snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }); expect(net(await page.settle())).toBe('5662.00');
  });
  it('an operation that settled while the page was closed is read as settled by the first visit that gets an answer, and only by that one', async () => {
    host.unmount(); revalidatePortfolio(); answer = () => ({ ok: false, code: 'PORTFOLIO_BUSY' }); await visit().settle(); expect(asked.at(-1)).toMatchObject({ settled: true });
    answer = ok(fixtureSnapshot()); await visit().settle(); expect(asked.at(-1)).toMatchObject({ settled: true }); forgetPages(); await visit().settle(); expect(asked.at(-1)).not.toHaveProperty('settled');
  });
  it('keeping the snapshot never makes the positions kept beside it look newer, nor the other way round', async () => {
    forgetPages(); const identity = JSON.stringify(['scope-a', 'did:a', FIXTURE_EVM, null]);
    keepPage('positions', identity, { snapshot: { snapshot: fixtureSnapshot(), left: {}, at: Date.now() - PAGE_KEPT_MS - 1 } }); answer = never; expect(net(visit().first)).toBeNull();
  });
  it('names the account’s own Bitcoin wallet, says when it could not be checked, and never waits for it for ever', async () => {
    f.bitcoin.mockResolvedValue({ ok: true, value: { embedded: ['bc1qembedded', 'bc1qsecond', 'bc1qthird'], external: 'bc1qexternal', externalLinked: true } }); answer = ok(fixtureSnapshot(), { bitcoin: 'READ' });
    expect((await visit(FIXTURE_EVM, 'scope-a', true).settle()).value?.left).toEqual({ omittedWallets: 0, bitcoinUnproven: false, bitcoinUnknown: false, otherBitcoin: 1 }); expect(f.bitcoin).toHaveBeenCalledWith('token-of-a');
    // BUILD-BITCOIN-WALLET-005 (P07): every Bitcoin wallet of the account is read, up to one snapshot's share; only what is beyond it is left out and said.
    expect(asked.at(-1)).toMatchObject({ bitcoin: 'bc1qexternal', moreBitcoin: ['bc1qembedded', 'bc1qsecond'], accessToken: 'token-of-a' });
    forgetPages(); f.bitcoin.mockResolvedValue({ ok: true, value: { embedded: ['bc1qembedded'], external: 'bc1qexternal', externalLinked: true } }); expect((await visit(FIXTURE_EVM, 'scope-a', true).settle()).value?.left.otherBitcoin).toBe(0);
    // The wallet is known and could not be proved, or nobody could say whether there is one: two different sentences.
    forgetPages(); answer = ok(fixtureSnapshot(), { bitcoin: 'NOT_PROVEN' }); expect((await visit(FIXTURE_EVM, 'scope-a', true).settle()).value?.left).toMatchObject({ bitcoinUnproven: true, bitcoinUnknown: false });
    forgetPages(); f.bitcoin.mockResolvedValue({ ok: false, code: 'BITCOIN_WALLET_UNAVAILABLE' }); answer = ok(fixtureSnapshot()); expect((await visit(FIXTURE_EVM, 'scope-a', true).settle()).value?.left).toMatchObject({ bitcoinUnproven: false, bitcoinUnknown: true });
    forgetPages(); asked.length = 0; f.privy = { ...f.privy, ready: false }; vi.useFakeTimers();
    try { const page = visit(FIXTURE_EVM, 'scope-a', true); await vi.advanceTimersByTimeAsync(2_900); page.read(); expect(asked).toEqual([]); await vi.advanceTimersByTimeAsync(200); page.read(); await vi.advanceTimersByTimeAsync(3_100); page.read(); await vi.advanceTimersByTimeAsync(10); expect(asked).toHaveLength(1); expect(page.read().value?.left.bitcoinUnknown).toBe(true); } finally { vi.useRealTimers(); }
  });
  it('asks once more when Privy says who is here after the wait, behind the figures shown, and a person without Bitcoin is then told nothing about it', async () => {
    f.bitcoin.mockResolvedValue({ ok: true, value: { embedded: [], external: null, externalLinked: false } }); f.privy = { ...f.privy, ready: false, userId: null }; vi.useFakeTimers();
    try {
      const page = visit(FIXTURE_EVM, 'scope-a', true), step = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); return page.read(); }; await step(3_100); expect((await step(3_100)).value?.left.bitcoinUnknown).toBe(true); expect(asked).toHaveLength(1);
      f.privy = { ...f.privy, ready: true, userId: 'did:a' }; expect(net(page.read())).toBe('5662.00'); await step(10); const shown = await step(10); expect(asked).toHaveLength(2); expect(shown.value?.left).toEqual({ omittedWallets: 0, bitcoinUnproven: false, bitcoinUnknown: false, otherBitcoin: 0 });
      await step(20_000); expect(asked).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });
});

it('a card the scan could not value shows what the total counts for it, only when all of it is valued', () => {
  const asset = { address: '0xCBB7c0000aB88B473b1f5aFd9ef808440eed33Bf', symbol: 'cbBTC', decimals: 8, units: '5000000', valuation: null }, scan = { chain: 'eip155:8453', protocol: 'Aave V3' };
  const group = { scan, rows: [{ id: 'x:supply', type: 'SUPPLIED', assets: [asset] }] } as unknown as Parameters<typeof countedValue>[0], owner = { namespace: 'eip155' as const, address: FIXTURE_EVM };
  expect(countedValue(group, { snapshot: fixtureSnapshot(), left: {} }, owner)).toBe('5000.00'); expect(countedValue(group, { snapshot: fixtureSnapshot(), left: {} }, { ...owner, address: '0x' + '2'.repeat(40) })).toBeNull(); expect(countedValue(group, null, owner)).toBeNull();
  expect(countedValue(group, { snapshot: fixtureSnapshot({ rows: fixtureInput().rows.map(row => ({ ...row, price: null })) }), left: {} }, owner)).toBeNull();
});

// BUILD-FLOFI-POSITION-GUARDIAN-001 (P11): an Aave account is one position, so it is one card with one Guardian; the figure a card says of its position is the protocol's own.
describe('a position as one card', () => {
  const asset = (symbol: string, units = '1') => ({ symbol, address: '0x' + 'c'.repeat(40), decimals: 6, units, valuation: null });
  const scan = (over: object) => ({ protocol: 'Aave V3', network: 'Base', chain: 'eip155:8453', status: 'COMPLETE', observedAt: null, provenance: 'PUBLIC_MAINNET', positions: [], ...over }) as unknown as Parameters<typeof groupsOf>[0][number];
  const supply = { id: 'a:supply', type: 'SUPPLIED', assets: [asset('USDC')], apyPercent: '3.21' }, debt = { id: 'b:debt', type: 'VARIABLE_DEBT', assets: [asset('WETH')] };
  it('every deposit and debt of an Aave account on a network is one card; each pool position and each network stays its own', () => {
    const groups = groupsOf([scan({ positions: [supply, { ...supply, id: 'c:supply' }, debt] }), scan({ chain: 'eip155:1', network: 'Ethereum', positions: [supply] }), scan({ protocol: 'Uniswap V3', positions: [{ id: '1', type: 'LIQUIDITY', assets: [] }, { id: '2', type: 'LIQUIDITY', assets: [] }] })]);
    expect(groups.map(group => [group.key, group.rows.length])).toEqual([['eip155:8453:Aave V3', 3], ['eip155:1:Aave V3', 1], ['eip155:8453:Uniswap V3:1', 1], ['eip155:8453:Uniswap V3:2', 1]]);
  });
  it('says a health factor of Aave alone, a loan-to-value of the others, the rate of a lone deposit, and nothing it was not told', () => {
    const say = (over: object, rows: object[]) => positionFigure({ scan: scan(over), rows: rows as never }, 'EN'), lending = (risk: object) => ({ ref: {}, risk });
    expect(say({ risk: { healthFactor: '1829999999999999999', liquidationThresholdBps: '8000' } }, [supply, debt])).toBe('Health factor 1.82'); expect(say({}, [supply])).toBe('Supply APY 3.21%'); expect(say({}, [supply, debt])).toBeNull(); expect(say({}, [supply, { ...supply, id: 'c' }])).toBeNull();
    expect(say({ protocol: 'Kamino Lend' }, [{ ...supply, lending: lending({ model: 'KAMINO_LTV', ltvBps: 5425 }) }, { ...debt, lending: lending({}) }])).toBe('Loan-to-value 54.25%'); expect(say({ protocol: 'Jupiter Lend' }, [{ ...debt, lending: lending({ model: 'JUPITER_VAULT_RATIO', debtRatioBps: null }) }])).toBeNull();
    expect(say({ protocol: 'Uniswap V3' }, [{ id: '1', type: 'LIQUIDITY', assets: [] }])).toBeNull(); expect(positionFigure({ scan: scan({}), rows: [supply] as never }, 'PT')).toBe('APY do depósito 3,21%');
  });
});
