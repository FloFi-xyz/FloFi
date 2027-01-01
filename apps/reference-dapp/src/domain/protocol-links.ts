// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P05): the official protocol page where the owner can inspect or manage a Portfolio position themselves.
 *
 * Only the protocols' own applications, on an HTTPS allowlist; only routes verified against the protocols' own application sources or pages:
 *   Uniswap   app.uniswap.org/positions/v3/<chain>/<tokenId>   (Uniswap/interface apps/web/src/pages/routes/paths.ts; chain slugs from
 *             packages/chains/src/chainMetadata/chainMetadata.ts: ethereum, base, arbitrum). Another chain: the positions list.
 *   Aave      app.aave.com/dashboard?marketName=<market>      (aave/interface ROUTES.dashboard and the `marketName` query read by its store)
 *   Orca      www.orca.so/portfolio                            (Orca's documented portfolio of the connected wallet's positions)
 *   Raydium   raydium.io/portfolio/                           (Raydium's portfolio of the connected wallet's positions)
 *   Kamino    kamino.com                                       (Kamino's portfolio of the connected wallet's positions)
 *   Jupiter   jup.ag/lend/earn, jup.ag/lend/borrow             (Jupiter Lend Earn and Borrow)
 * A link carries only public identifiers (a chain slug, a position NFT id, a market name); never an owner address, session or internal id.
 */
import type { LiquidityPositionView } from './liquidity-positions';
import type { LendingPositionView } from './solana-lending-positions';

export type ProtocolLink = { readonly protocol: 'Uniswap' | 'Aave' | 'Orca' | 'Meteora' | 'Raydium' | 'Kamino' | 'Jupiter Lend'; readonly url: string };
export const PROTOCOL_LINK_HOSTS: readonly string[] = Object.freeze(['app.uniswap.org', 'app.aave.com', 'www.orca.so', 'raydium.io', 'kamino.com', 'jup.ag']);
const UNISWAP_CHAINS: Readonly<Record<string, string>> = { 'eip155:1': 'ethereum', 'eip155:8453': 'base', 'eip155:42161': 'arbitrum' };
const AAVE_MARKETS: Readonly<Record<string, string>> = { 'eip155:1': 'proto_mainnet_v3', 'eip155:8453': 'proto_base_v3', 'eip155:42161': 'proto_arbitrum_v3', 'eip155:43114': 'proto_avalanche_v3' };

/** A link only when it is HTTPS on an allowlisted protocol host (defense in depth: every builder below already produces one). */
function allowed(link: ProtocolLink): ProtocolLink | null {
  try {
    const url = new URL(link.url);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && PROTOCOL_LINK_HOSTS.includes(url.hostname) ? link : null;
  } catch { return null; }
}
/** A Uniswap position's own page (its chain and NFT id), or Uniswap's positions list on a chain without a verified slug; Orca: the portfolio. */
export function liquidityPositionLink(view: Pick<LiquidityPositionView, 'ref'>): ProtocolLink | null {
  const { ref } = view;
  if (ref.protocol === 'METEORA') return allowed({ protocol: 'Meteora', url: 'https://app.meteora.ag/portfolio' });
  if (ref.protocol === 'ORCA') return allowed({ protocol: 'Orca', url: 'https://www.orca.so/portfolio' });
  if (ref.protocol === 'RAYDIUM') return allowed({ protocol: 'Raydium', url: 'https://raydium.io/portfolio/' });
  if (ref.protocol !== 'UNISWAP_V3' || !/^[1-9][0-9]{0,77}$/.test(ref.positionId)) return null;
  const chain = UNISWAP_CHAINS[ref.chain];
  return allowed({ protocol: 'Uniswap', url: chain ? `https://app.uniswap.org/positions/v3/${chain}/${ref.positionId}` : 'https://app.uniswap.org/positions' });
}
/** Aave V3's dashboard for the market of a scan's network, or null where FloFi knows no Aave V3 market name for it. */
export function aaveMarketLink(chain: string): ProtocolLink | null {
  const market = AAVE_MARKETS[chain];
  return market ? allowed({ protocol: 'Aave', url: `https://app.aave.com/dashboard?marketName=${market}` }) : null;
}
/** Kamino's portfolio, or Jupiter Lend's Earn or Borrow page, for a Solana lending position. */
export function lendingPositionLink(view: Pick<LendingPositionView, 'ref'>): ProtocolLink | null {
  if (view.ref.kind === 'KAMINO_OBLIGATION') return allowed({ protocol: 'Kamino', url: 'https://kamino.com/' });
  if (view.ref.kind === 'JUPITER_EARN') return allowed({ protocol: 'Jupiter Lend', url: 'https://jup.ag/lend/earn' });
  if (view.ref.kind === 'JUPITER_VAULT') return allowed({ protocol: 'Jupiter Lend', url: 'https://jup.ag/lend/borrow' });
  return null;
}
