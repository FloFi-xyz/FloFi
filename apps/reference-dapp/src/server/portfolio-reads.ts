// SPDX-License-Identifier: AGPL-3.0-only
import type { PortfolioReadPort } from '../domain/defi-positions.ts';
import { createAdmissionLimiter, type AdmissionLimiter } from './admission-limiter.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** The deployment's portfolio reads: the same modules as the Dashboard's widgets (loaded only when a portfolio is asked for). */
/** The Dashboard's per-process portfolio limiter (`app/portfolio-action.ts`, same global key and limits): MCP and the Dashboard share it. */
function sharedPortfolioLimiter(): AdmissionLimiter {
  const key = Symbol.for('flofi.portfolio.limiter'), holder = globalThis as unknown as Record<symbol, AdmissionLimiter | undefined>;
  holder[key] ??= createAdmissionLimiter({ windowMs: 60_000, maxConcurrent: 2, maxPerWindow: 60 });
  return holder[key];
}
export function deploymentPortfolioPort(env: Env = process.env): PortfolioReadPort {
  return {
    // A recent snapshot of the same wallet is served from the shared cache; an uncached read takes a slot of the shared limiter (busy: UNKNOWN).
    balances: async wallet => {
      const reader = await import('./wallet-portfolio.ts');
      const input = wallet.namespace === 'eip155' ? { evm: wallet.address, solana: null } : { evm: null, solana: wallet.address };
      const cached = reader.cachedWalletPortfolio(input);
      if (cached) return cached;
      const release = sharedPortfolioLimiter().acquire();
      if (!release) throw new Error('PORTFOLIO_BUSY');
      try { return await (env === process.env ? reader.readWalletPortfolio(input) : reader.readWalletPortfolio(input, env)); } finally { release(); }
    },
    positions: async wallet => (await import('./defi-positions.ts')).readWalletPositions(wallet),
  };
}
