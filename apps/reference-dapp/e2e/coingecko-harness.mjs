// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-009: an explicit MOCKED CoinGecko onchain API on loopback for the browser tests (`FLOFI_COINGECKO_HARNESS=MOCKED_LOOPBACK_ONLY`,
 * `server/market-overview.ts`). Fixtures shaped as CoinGecko's documented answers; no public transport, and nothing read from it is live market data.
 * `/control` (loopback, tests only): `reset`, `price` (a token's reference price), `fail` (answer a status for paths matching a word), `requests`.
 */
import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';

export const COINGECKO_HARNESS_PORT = 8572;
export const WSOL = 'So11111111111111111111111111111111111111112', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const WOJAK = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump', BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
export const WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', WOJAK_TWO = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
/** The tokens the harness knows, in trending order. The second WOJAK is another mint with the same symbol (never the first one). */
export const TOKENS = Object.freeze([
  { mint: WOJAK, name: 'Wojak', symbol: 'WOJAK', decimals: 6, price: '0.00217', liquidity: '300000', volume: '900000', change: '-12.5', pool: 'FDrY5i5kuadZ1ik8gPS26qjj9Rw9mpufXMegGC2HNSP7' },
  { mint: BONK, name: 'Bonk', symbol: 'Bonk', decimals: 5, price: '0.0000123456789', liquidity: '2500000', volume: '4000000', change: '4.2', pool: '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj' },
  { mint: WIF, name: 'dogwifhat', symbol: 'WIF', decimals: 6, price: '1.84', liquidity: '1200000', volume: '800000', change: '1.1', pool: '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2' },
  { mint: WOJAK_TWO, name: 'Wojak Two', symbol: 'WOJAK', decimals: 6, price: '0.5', liquidity: '20000', volume: '5000', change: '0', pool: 'BxKjNPzTXg2Sc1Uq1H5QgZHfp3PHo6Prtw4uwPBWdEJr' },
]);
// SOL and USDC: the quote side of the pools, and tokens of their own (a wallet's holdings are researched and charted by these mints).
const QUOTES = [{ mint: WSOL, name: 'Wrapped SOL', symbol: 'SOL', decimals: 9, price: '150', liquidity: '90000000', volume: '50000000', change: '2', pool: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zF' },
  { mint: USDC, name: 'USD Coin', symbol: 'USDC', decimals: 6, price: '1', liquidity: '80000000', volume: '40000000', change: '0', pool: '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo3' }];

const tokenResource = token => ({ id: `solana_${token.mint}`, type: 'token', attributes: { address: token.mint, name: token.name, symbol: token.symbol, decimals: token.decimals } });
const DEX = { id: 'raydium', type: 'dex', attributes: { name: 'Raydium' } };
function createState() {
  const prices = new Map([...TOKENS, ...QUOTES].map(token => [token.mint, token.price]));
  return { prices, failures: [], requests: [] };
}
const poolResource = (token, state) => ({
  id: `solana_${token.pool}`, type: 'pool',
  attributes: { address: token.pool, name: `${token.symbol} / SOL`, base_token_price_usd: state.prices.get(token.mint), quote_token_price_usd: state.prices.get(WSOL),
    reserve_in_usd: token.liquidity, fdv_usd: '2100000', market_cap_usd: null, pool_created_at: new Date(Date.now() - 36 * 3_600_000).toISOString(),
    price_change_percentage: { h24: token.change }, volume_usd: { h24: token.volume }, transactions: { h24: { buys: 120, sells: 80, buyers: 60, sellers: 40 } } },
  relationships: { base_token: { data: { id: `solana_${token.mint}`, type: 'token' } }, quote_token: { data: { id: `solana_${WSOL}`, type: 'token' } },
    dex: { data: { id: 'raydium', type: 'dex' } } },
});
const poolList = (tokens, state) => ({ data: tokens.map(token => poolResource(token, state)), included: [...tokens.map(tokenResource), ...QUOTES.map(tokenResource), DEX] });
const known = mint => [...TOKENS, ...QUOTES].find(token => token.mint === mint) ?? null;
const DAY = 86_400;

/** The harness answer for one CoinGecko path (under /api/v3), or null (unknown: 404). */
function answer(url, state) {
  const path = url.pathname.replace(/^\/api\/v3/, ''), query = url.searchParams;
  if (path === '/onchain/networks/solana/trending_pools' || path === '/onchain/networks/solana/new_pools' || path === '/onchain/networks/solana/pools') return poolList(query.get('page') === '1' ? TOKENS : [], state);
  if (path === '/onchain/search/pools') {
    const text = (query.get('query') ?? '').toLowerCase(), network = query.get('network');
    // The harness knows Solana tokens only: a search of another network finds nothing there, never a Solana mint.
    if (network && network !== 'solana') return { data: [], included: [] };
    return poolList(query.get('page') === '1' ? TOKENS.filter(token => [token.name, token.symbol, token.mint, token.pool].some(value => value.toLowerCase().includes(text))) : [], state);
  }
  if (path === '/onchain/pools/megafilter') {
    const least = (name, value) => query.get(name) === null || Number(value) >= Number(query.get(name));
    const most = (name, value) => query.get(name) === null || Number(value) <= Number(query.get(name));
    return poolList(query.get('page') === '1' ? TOKENS.filter(token => least('reserve_in_usd_min', token.liquidity) && most('reserve_in_usd_max', token.liquidity)
      && least('h24_volume_usd_min', token.volume) && most('h24_volume_usd_max', token.volume)) : [], state);
  }
  const prices = /^\/onchain\/simple\/networks\/solana\/token_price\/([^/]+)$/.exec(path);
  if (prices) {
    const asked = prices[1].split(',').filter(mint => state.prices.has(mint));
    const map = value => Object.fromEntries(asked.map(mint => [mint, value(mint)]));
    return { data: { id: 'harness', type: 'simple_token_price', attributes: { token_prices: map(mint => state.prices.get(mint)),
      h24_price_change_percentage: map(mint => known(mint)?.change ?? '0'), market_cap_usd: map(() => null), h24_volume_usd: map(mint => known(mint)?.volume ?? '1000000'),
      total_reserve_in_usd: map(mint => known(mint)?.liquidity ?? '5000000'), last_trade_timestamp: map(() => String(Math.floor(Date.now() / 1000) - 30)) } } };
  }
  const pnl = /^\/onchain\/wallets\/([^/]+)\/pnl$/.exec(path);
  if (pnl) return { data: { id: pnl[1], type: 'wallet_pnl', attributes: { wallet_address: pnl[1], total_realized_pnl_usd: '12.5', total_unrealized_pnl_usd: '-3.25', total_tokens: 1,
    networks: [{ network: 'solana', realized_pnl_usd: '12.5', unrealized_pnl_usd: '-3.25', tokens: 1 }],
    token_stats: [{ network: 'solana', address: BONK, name: 'Bonk', symbol: 'Bonk', decimals: 5, realized_pnl_usd: '12.5', unrealized_pnl_usd: '-3.25', average_buy_price_usd: '0.00001',
      average_sell_price_usd: '0.000012', total_buy_count: 2, total_sell_count: 1, total_buy_token_amount: '1000000', total_sell_token_amount: '500000', total_buy_usd: '10', total_sell_usd: '6' }] } } };
  const scoped = /^\/onchain\/networks\/solana\/(tokens|pools)\/([^/]+)(\/.*)?$/.exec(path);
  if (!scoped) return null;
  const [, kind, address, rest = ''] = scoped;
  const token = kind === 'tokens' ? known(address) : [...TOKENS, ...QUOTES].find(item => item.pool === address) ?? null;
  if (!token) return rest === '' || rest === '/info' ? { data: null } : null;
  const price = Number(state.prices.get(token.mint));
  if (rest.startsWith('/ohlcv/')) {
    const now = Math.floor(Date.now() / 1000 / DAY) * DAY, limit = Math.min(Number(query.get('limit') ?? '7'), 30);
    return { data: { id: 'harness', type: 'ohlcv_request_response', attributes: { ohlcv_list: Array.from({ length: limit }, (_, index) => {
      const close = price * (1 - index * 0.01);
      return [now - index * DAY, close, close * 1.02, close * 0.98, close, 1000 + index];
    }) } }, meta: { base: { address: token.mint, symbol: token.symbol }, quote: { address: WSOL, symbol: 'SOL' } } };
  }
  if (rest === '/trades') return { data: [0, 1, 2].map(index => ({ id: `trade-${token.symbol}-${index}`, type: 'trade', attributes: { block_number: 1000 + index, tx_hash: `harness${index}`,
    tx_from_address: USDC, from_token_amount: '1', to_token_amount: '100', price_from_in_usd: '150', price_to_in_usd: String(price),
    block_timestamp: new Date(Date.now() - (index + 1) * 60_000).toISOString(), kind: index % 2 ? 'sell' : 'buy', volume_in_usd: '150',
    from_token_address: index % 2 ? token.mint : WSOL, to_token_address: index % 2 ? WSOL : token.mint, pool_address: token.pool, pool_dex: 'raydium' } })) };
  if (kind !== 'tokens') return null;
  if (rest === '/pools') return poolList(query.get('page') === '1' ? [token] : [], state);
  if (rest === '/top_holders') return { data: { id: `solana_${token.mint}`, type: 'top_holder', attributes: { last_updated_at: new Date(Date.now() - 3_600_000).toISOString(),
    holders: [20, 5, 4, 3, 2].map((share, index) => ({ rank: index + 1, address: TOKENS[index % TOKENS.length].pool, label: index === 0 ? 'Raydium Vault' : null, amount: '1000',
      percentage: String(share), value: '2.1' })) } } };
  if (rest === '/info') return { data: { id: `solana_${token.mint}`, type: 'token', attributes: { address: token.mint, name: token.name, symbol: token.symbol, decimals: token.decimals,
    gt_score: 72.75, gt_verified: false, mint_authority: 'no', freeze_authority: 'no', is_honeypot: 'unknown',
    holders: { count: 19901, distribution_percentage: { top_10: '38.2', '11_20': '6.1', '21_40': '5.2', rest: '50.5' }, last_updated: new Date(Date.now() - 3_600_000).toISOString() } } } };
  if (rest === '') return { data: { id: `solana_${token.mint}`, type: 'token', attributes: { address: token.mint, name: token.name, symbol: token.symbol, decimals: token.decimals,
    price_usd: state.prices.get(token.mint), fdv_usd: '2100000', total_reserve_in_usd: token.liquidity, volume_usd: { h24: token.volume }, market_cap_usd: null },
    relationships: { top_pools: { data: [{ id: `solana_${token.pool}`, type: 'pool' }] } } }, included: [poolResource(token, state)] };
  return null;
}

if (process.argv.includes('--serve')) {
  let state = createState();
  const send = (res, status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${COINGECKO_HARNESS_PORT}`);
      if (req.method === 'GET' && url.pathname === '/') { res.end('MOCKED CoinGecko harness'); return; }
      if (req.method === 'POST' && url.pathname === '/control') {
        let body = ''; for await (const chunk of req) { body += chunk.toString(); if (Buffer.byteLength(body) > 65_536) throw new Error('MOCK_INPUT_TOO_LARGE'); }
        const value = JSON.parse(body);
        if (value.action === 'reset') state = createState();
        else if (value.action === 'price' && state.prices.has(value.mint) && /^[0-9]+(\.[0-9]+)?$/.test(String(value.price))) state.prices.set(value.mint, String(value.price));
        else if (value.action === 'fail' && typeof value.match === 'string' && Number.isInteger(value.status)) state.failures.push({ match: value.match, status: value.status });
        else if (value.action !== 'requests') throw new Error('MOCK_CONTROL_DENIED');
        send(res, 200, { result: value.action === 'requests' ? state.requests : true }); return;
      }
      if (req.method !== 'GET' || !url.pathname.startsWith('/api/v3/')) throw new Error('MOCK_PATH_DENIED');
      state.requests.push(url.pathname.replace(/^\/api\/v3/, ''));
      const failure = state.failures.find(item => url.pathname.includes(item.match));
      if (failure) { send(res, failure.status, { status: { error_code: failure.status, error_message: 'MOCKED failure' } }); return; }
      const body = answer(url, state);
      if (body === null) send(res, 404, { errors: [{ status: '404', title: 'Not Found' }] }); else send(res, 200, body);
    } catch { send(res, 400, { error: 'MOCK_HARNESS_DENIED' }); }
  });
  server.listen(COINGECKO_HARNESS_PORT, '127.0.0.1');
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
}
