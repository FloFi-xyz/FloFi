// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the yield markets of a Telegram conversation (HTTP/dispatch wiring only, not Channel Core), so "where can I earn on USDC?" is answered there with the
 * figures the web chat shows:
 *
 *   reads   the ONE yield service (`server/yield-service.ts`), asked through the chat's own closed read (`answerYieldRead`) and checked as the browser checks it (`state/copilot-yield-reads.ts`)
 *   tools   the same three read-only tools the web agent has (`server/copilot-yield-tools.ts`), whose answers are written as plain lines here, beside its market and price tools (`channelPublicTools`)
 *   limits  this conversation's market reads, then every Telegram conversation's together, then the deployment's: the budgets of its other market reads (`channels/route-discovery.ts`)
 *
 * Public market data: no owner, wallet or position is known here. What a person's own assets could earn is compared in Channel Core, under the grant that reads their portfolio, and is never asked
 * of this module. Nothing here simulates, signs or sends. WhatsApp is not offered yields.
 */
import { answerYieldRead } from '../domain/yield-chat.ts';
import type { YieldReadPort } from '../domain/yield-market.ts';
import type { CopilotExtraTools } from '../platform/copilot-tools.ts';
import { copilotToolsEnabled } from '../platform/copilot-tools.ts';
import { combineExtraTools } from '../server/copilot-price-tool.ts';
import { publicMarketTools } from '../server/copilot-public-tools.ts';
import { copilotYieldTools } from '../server/copilot-yield-tools.ts';
import { deploymentBacktestTool } from '../server/copilot-backtest-tool.ts';
import { deploymentPriceHistoryTool } from '../server/copilot-price-history-tool.ts';
import { deploymentAllocationTool } from '../server/copilot-allocation-tool.ts';
import { deploymentRiskTool } from '../server/copilot-risk-tool.ts';
import { authoringCatalogPreparer } from '../server/authoring-catalogs.ts';
import { knowledgeTools } from '../server/knowledge-documents.ts';
import { yieldService } from '../server/yield-service.ts';
import { yieldReader } from '../state/copilot-yield-reads.ts';
import type { ChannelYieldRead } from './core/conversation.ts';
import { textSafe } from './core/delivery.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Port = Pick<YieldReadPort, 'markets' | 'byId' | 'history'>;
/** Whether one more market read may be made; `conversationId` is absent only for a tool run outside a conversation's turn. */
export type ChannelAdmission = (conversationId?: string) => Promise<boolean>;

/** The conversation's yield reads. */
export function channelYieldReads(env: Env, admitted: ChannelAdmission, port: Port = yieldService(env)): (conversationId: string) => ChannelYieldRead {
  return conversationId => yieldReader(async read => await admitted(conversationId) ? { ok: true, value: await answerYieldRead(port, read) } : { ok: false, code: 'YIELD_REQUEST_LIMITED' });
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the public market reads of Telegram's agent, the ones the web chat's has: CoinGecko's tools and the price of a native coin (`server/copilot-public-tools.ts`), then the
 * yield tools below, all charged to the conversation whose turn it is, through the same admission. With them the model answers a market question, and FloFi's own market reader is only what is left when the provider fails. Null where the operator
 * turned tools off. WhatsApp has none of them. `host`: the channel's database, for FloFi's documents (BUILD-FLOFI-AGENTIC-RAG-001), where the deployment has them.
 */
export function channelPublicTools(env: Env, admitted: ChannelAdmission & ((conversationId?: string, cost?: number) => Promise<boolean>), host?: Parameters<typeof knowledgeTools>[1]): CopilotExtraTools | null {
  if (!copilotToolsEnabled(env)) return null;
  const documents = host ? knowledgeTools(env, host) : null;
  const toolsOf = (conversationId?: string) => combineExtraTools(publicMarketTools(env, cost => admitted(conversationId, cost)), channelYieldTools(env, () => admitted(conversationId)), deploymentBacktestTool(env, 'TELEGRAM', cost => admitted(conversationId, cost), authoringCatalogPreparer(env)), deploymentPriceHistoryTool(env, 'TELEGRAM', cost => admitted(conversationId, cost), authoringCatalogPreparer(env)), deploymentAllocationTool(env, 'TELEGRAM', cost => admitted(conversationId, cost), authoringCatalogPreparer(env)), deploymentRiskTool(env, cost => admitted(conversationId, cost), authoringCatalogPreparer(env)), documents);
  return { definitions: toolsOf().definitions, run: (name, raw, context) => toolsOf(context.conversationId).run(name, raw, context) };
}
/** The yield tools of the channel's agent, or null where the operator turned tools off. A line the delivery guard would refuse is left out of the card, so one name never silences the answer. */
export function channelYieldTools(env: Env, admitted: ChannelAdmission, port: Port = yieldService(env)): CopilotExtraTools | null {
  if (!copilotToolsEnabled(env)) return null;
  const tools = copilotYieldTools({ port, place: 'TELEGRAM', admit: () => admitted() });
  return { definitions: tools.definitions, run: async (name, raw, context) => { const result = await tools.run(name, raw, context); return result.yields ? { ...result, yields: { ...result.yields, text: result.yields.text.split('\n').filter(textSafe).join('\n') } } : result; } };
}
