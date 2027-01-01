// SPDX-License-Identifier: AGPL-3.0-only
import { SOLANA_LENDING_PROFILES } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from '../../../../domain/automation-markets';
import { MARKET_NETWORKS } from '../../../../automations/trigger';
import { networkIdentity } from '../../../../domain/network-registry';
import { solanaYieldMarket } from '../../../../domain/yield-execution';
import { aaveYieldId, solanaLendingYieldId, type YieldMarket, type YieldMarketsResult, type YieldSourceStatus } from '../../../../domain/yield-market';
import { platformStateHost } from '../../../../server/platform-state-host';
import { publicRequestAllowed, WEB_MARKET_LIMIT, webMarketDeploymentLimit } from '../../../../server/public-request-limit';
import { yieldService } from '../../../../server/yield-service';

/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): the yield markets a condition can name, for the condition editor's own list. Public market data, the same for everyone, as
 * `/api/market/*`: no session, wallet or owner is read, and nothing is written. Read through the one yield port every surface shares (`server/yield-service.ts`), under
 * the same public limits as the other market reads.
 *
 *   network   every market FloFi itself reads on that network, then the largest ones of the external provider where the owner enabled one
 *   search    the same, and that provider's markets of one asset symbol or protocol name. Absent: only the list above.
 *
 * It is a list to choose from, in no order of merit: the largest first, nothing recommended.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
const base = { 'x-content-type-options': 'nosniff' };
const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers: { ...base, 'cache-control': 'no-store' } });
const deps = { host: () => platformStateHost(process.env) };
const admitted = async (headers: Headers) => await publicRequestAllowed(async () => headers, WEB_MARKET_LIMIT, process.env, deps)
  && await publicRequestAllowed(async () => headers, webMarketDeploymentLimit(process.env), process.env, deps);

export type ConditionMarket = Pick<YieldMarket, 'id' | 'source' | 'protocol' | 'protocolName' | 'network' | 'symbol' | 'note' | 'apy' | 'tvlUsd' | 'tvlBasis' | 'observedAt' | 'retrievedAt'> & {
  /** Whether FloFi can prepare a deposit in it now. A condition can watch any market. */ readonly executable: boolean; readonly mocked?: true };
export type ConditionMarkets = { readonly markets: readonly ConditionMarket[]; /** The external provider has more markets here than are listed: a search finds them. */ readonly more: boolean;
  /** Every source that was asked answered whole. False: a market can be missing from the list, which does not mean that it does not exist. */ readonly complete: boolean };
/** The ids of every market FloFi registers on a network: a bounded list, asked by identity. */
const registered = (network: string): readonly string[] => network === 'solana' ? SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.filter(market => solanaYieldMarket(market.id)).map(market => solanaLendingYieldId(market.id)))
  : AUTOMATION_AAVE_MARKETS.filter(market => networkIdentity(market.chain)?.key === network).flatMap(market => market.reserves.map(reserve => aaveYieldId(network, reserve.asset)));
const provider = (result: YieldMarketsResult): YieldSourceStatus | undefined => result.sources.find(source => source.source === 'DEFILLAMA');
const LISTED = 50, SEARCH = /^[A-Za-z0-9][A-Za-z0-9 .+-]{0,39}$/;
const size = (market: YieldMarket) => { const [whole = '0'] = (market.tvlUsd ?? '-1').split('.'); return BigInt(whole); };

async function marketsOf(network: string, search: string): Promise<ConditionMarkets> {
  const port = yieldService(process.env), own = await port.byId(registered(network)), external = provider(own)?.status;
  const answers = [own];
  if (external && external !== 'DISABLED' && external !== 'UNAVAILABLE') answers.push(...await Promise.all(search
    ? [port.markets({ networks: [network], asset: { network, address: null, symbol: search }, sort: 'TVL', limit: LISTED }), port.markets({ networks: [network], protocols: [search.toLowerCase().replaceAll(' ', '-')], sort: 'TVL', limit: LISTED })]
    : [port.markets({ networks: [network], sort: 'TVL', limit: LISTED })]));
  const found = new Map(answers.flatMap(answer => answer.markets).map(market => [market.id, market]));
  const markets = [...found.values()].sort((a, b) => { const x = size(a), y = size(b); return x === y ? a.id < b.id ? -1 : 1 : x > y ? -1 : 1; });
  return { markets: markets.map(({ id, source, protocol, protocolName, network: on, symbol, note, apy, tvlUsd, tvlBasis, observedAt, retrievedAt, execution, mocked }) =>
    ({ id, source, protocol, protocolName, network: on, symbol, note, apy, tvlUsd, tvlBasis, observedAt, retrievedAt, executable: execution.kind === 'EXECUTABLE', ...mocked ? { mocked: true as const } : {} })),
  more: answers.slice(1).some(answer => answer.total > answer.markets.length), complete: answers.every(answer => answer.sources.every(source => source.status === 'OK' || source.status === 'DISABLED')) };
}

export async function GET(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return refuse('MARKET_CROSS_ORIGIN_REFUSED', 403);
  const query = new URL(request.url).searchParams, network = query.get('network'), search = query.get('search')?.trim() ?? '';
  if ([...query.keys()].some(key => key !== 'network' && key !== 'search') || query.getAll('network').length !== 1 || query.getAll('search').length > 1
    || !(MARKET_NETWORKS as readonly (string | null)[]).includes(network) || search && !SEARCH.test(search)) return refuse('MARKET_REQUEST_INVALID', 400);
  try {
    if (!await admitted(request.headers)) return refuse('MARKET_REQUEST_LIMITED', 429);
    const value = await marketsOf(network!, search);
    return Response.json({ ok: true, value }, { headers: { ...base, 'cache-control': value.complete ? 'public, max-age=60, s-maxage=60' : 'no-store' } });
  } catch { return refuse('MARKET_DATA_UNAVAILABLE', 503); }
}
