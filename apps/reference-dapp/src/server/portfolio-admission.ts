// SPDX-License-Identifier: AGPL-3.0-only
import { createAdmissionLimiter, type AdmissionLimiter } from './admission-limiter.ts';
import { platformStateHost } from './platform-state-host.ts';
import { publicRequestAllowed, webMarketDeploymentLimit } from './public-request-limit.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** A market budget: may the caller make `cost` more CoinGecko requests now? A refusal never hides a balance (it stays, unpriced). */
export type MarketAdmission = (cost: number) => Promise<boolean>;

/**
 * BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: anyone may ask for public balances, so one per-process admission window bounds the RPC reads a caller can
 * cause. Shared by the Dashboard wallet portfolio, CG-006 Portfolio Intelligence, the portfolio snapshot, MCP and Telegram (all read the same wallet
 * balances). It depends on no Copilot module: the MCP route loads it (`mcp/oauth/no-model.test.ts`).
 */
export function portfolioLimiter(): AdmissionLimiter {
  const key = Symbol.for('flofi.portfolio.limiter'), holder = globalThis as unknown as Record<symbol, AdmissionLimiter | undefined>;
  holder[key] ??= createAdmissionLimiter({ windowMs: 60_000, maxConcurrent: 2, maxPerWindow: 60 });
  return holder[key];
}
/**
 * A slot of `limiter`, waiting at most `waitMs` for one (two short reads in flight should not refuse a third caller outright); null: still busy.
 * Bounded on purpose: a full minute's window is refused after the same short wait.
 */
export async function acquireSlot(limiter: AdmissionLimiter, waitMs: number, pollMs = 100): Promise<(() => void) | null> {
  const until = Date.now() + waitMs;
  for (;;) {
    const release = limiter.acquire();
    if (release || Date.now() + pollMs > until) return release;
    await new Promise<void>(resolve => { setTimeout(resolve, pollMs); });
  }
}
/**
 * The deployment's own CoinGecko budget (one shared bucket, `webMarketDeploymentLimit`), for a surface without its own metering: what MCP and a channel
 * price draws on the same minute as the web. No client address and no wallet is part of it.
 */
export const deploymentMarketAdmission = (env: Env): MarketAdmission => cost =>
  publicRequestAllowed(async () => new Headers(), webMarketDeploymentLimit(env), env, { host: () => platformStateHost(env) }, cost);
