// SPDX-License-Identifier: AGPL-3.0-only
import { createCopilotLimiter, type CopilotLimiter } from './copilot-service';

/**
 * BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: anyone may ask for public balances, so one per-process admission window bounds the RPC reads a caller can
 * cause. Shared by the Dashboard wallet portfolio and CG-006 Portfolio Intelligence (both read the same wallet balances).
 */
export function portfolioLimiter(): CopilotLimiter {
  const key = Symbol.for('flofi.portfolio.limiter'), holder = globalThis as unknown as Record<symbol, CopilotLimiter | undefined>;
  holder[key] ??= createCopilotLimiter({ windowMs: 60_000, maxConcurrent: 2, maxPerWindow: 60 });
  return holder[key];
}
