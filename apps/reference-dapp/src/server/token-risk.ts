// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 (P01, P03): what CoinGecko states of one token, for the risk tool and for a compared strategy, through the provider the market tools use: its key, plan, cache, retries and pauses. */
import { networkIdentity } from '../domain/network-registry.ts';
import { UNREAD, type RiskRead, type TokenRisk } from '../domain/risk-evidence.ts';
import { coinGeckoOnchain, type CoinGeckoOnchainProvider, type OnchainRead } from './coingecko-onchain.ts';

type Provider = Pick<CoinGeckoOnchainProvider, 'tokenMarket' | 'tokenMetadata'>;
/** What CoinGecko states of one token, by network and address: its info and its market, asked together. Two requests, and the provider's own cache answers a second ask. */
export type TokenRiskRead = (token: { readonly network: string; readonly mint: string }) => Promise<TokenRisk>;
export const TOKEN_RISK_COST = 2;
export const tokenRiskReader = (provider: Provider = coinGeckoOnchain): TokenRiskRead => async ({ network, mint }) => {
  const chain = networkIdentity(network)?.chain, read = <T>(answer: OnchainRead<T>): RiskRead<T> => answer.kind === 'OK' ? { data: answer.data, retrievedAt: answer.retrievedAt, ...answer.stale ? { stale: true } : {} } : null;
  if (!chain) return UNREAD;
  const token = { chain, address: mint }, [info, sold] = await Promise.all([provider.tokenMetadata(token).catch(() => null), provider.tokenMarket(token).catch(() => null)]);
  return { metadata: info && read(info), market: sold && read(sold), ...info?.kind === 'NOT_FOUND' && sold?.kind === 'NOT_FOUND' ? { unknown: true as const } : {} };
};
