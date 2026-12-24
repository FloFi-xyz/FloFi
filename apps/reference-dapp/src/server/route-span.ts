// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-CORE-001: one structured line for a web read whose latency nothing recorded (opening Recents or a conversation, a portfolio
 * snapshot, a chat turn): its outcome, duration and what it waited for (`withSpan`, packages/cloud-runtime telemetry). The event is a fixed name: never
 * an account, a wallet, a conversation id, a message or a figure. The same log pipeline as every other span; no second monitoring service.
 */
export type RouteSpan = 'conversation.recents' | 'conversation.read' | 'portfolio.snapshot' | 'copilot.turn';
export async function routeSpan<T>(event: RouteSpan, work: () => Promise<T>): Promise<T> {
  const { createLogger, withSpan } = await import('@defi-workflow-engine/cloud-runtime');
  return withSpan(createLogger({ service: 'flofi-web' }), event, {}, work);
}
