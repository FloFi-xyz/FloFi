// SPDX-License-Identifier: AGPL-3.0-only
import type { PortfolioReadPort } from '../domain/defi-positions.ts';
import { deploymentMarketAdmission, type MarketAdmission } from './portfolio-admission.ts';

type Env = Readonly<Record<string, string | undefined>>;
/**
 * The deployment's portfolio reads for a surface that already knows whose wallets it may read (MCP's proven links, Telegram's grant): the very modules the
 * Dashboard uses, loaded only when a portfolio is asked for. `balances` and `snapshot` are valued by the one policy of `portfolio-service.ts`, so the same
 * wallet has the same total here, on the Dashboard and in the chat's analysis.
 *
 * `admit`: the surface's own market budget (a channel also counts its conversation); by default its prices draw on the deployment's shared CoinGecko minute.
 * A refusal leaves the balances, unpriced. Busy throws PORTFOLIO_BUSY (balances) or answers that code (snapshot): unknown, never empty.
 */
export function deploymentPortfolioPort(env: Env = process.env, options: { readonly admit?: MarketAdmission } = {}): PortfolioReadPort {
  const admit = options.admit ?? deploymentMarketAdmission(env), service = () => import('./portfolio-service.ts');
  return {
    balances: async wallet => (await service()).readValuedWallet(wallet, { env, admit }),
    positions: async wallet => (await import('./defi-positions.ts')).readWalletPositions(wallet),
    snapshot: async wallets => (await service()).readPortfolioSnapshot({ wallets, env, admit, claims: true, holds: (await import('./wallet-holds.ts')).deploymentHolds(env) }),
  };
}
