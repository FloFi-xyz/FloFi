// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: one Telegram conversation, for the semantic evaluation: Channel Core's `decideTurn` with the interpreter of a live deployment (`channelInterpreter`), so the agent
 * loop, its tools for the channel and the provider's adapter are the product's. What is doubled: the provider's host, and the reads the person allowed (their wallets and Guardians, invented). Nothing is
 * delivered to Telegram, and nothing of the account can be changed here: the answer to such a request is a link to the app.
 */
import { decideTurn, freshState, parseState, type ChannelState, type TurnDecision } from '../channels/core/conversation.ts';
import { channelInterpreter } from '../channels/core/interpreter.ts';
import { outputSafe, pageLink } from '../channels/core/delivery.ts';
import type { TelegramPortfolio } from '../channels/core/portfolio.ts';
import type { InboundContent } from '../channels/core/types.ts';
import { readAutomationHandoff } from '../domain/automation-link';
import { readGuardianLink } from '../domain/guardian-link';
import type { GuardianRule } from '../domain/guardian-view';
import type { CopilotToolkit } from '../platform/copilot-tools';
import type { CopilotTelemetry } from '../server/copilot-service';
import { guardiansView } from '../test-utils/guardian-fixture';
import { FIXTURE_EVM, FIXTURE_OTHER_EVM, FIXTURE_SOLANA, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import type { ProviderId } from './provider-double.test-harness';

export type TelegramOptions = { readonly provider: { readonly id: ProviderId; readonly model: string; readonly key: string; readonly fetch: typeof fetch; readonly timeoutMs?: number }; readonly toolkit?: CopilotToolkit | null; readonly language?: 'EN' | 'PT';
  readonly guardians?: readonly GuardianRule[]; /** Where the conversation's clock starts; each message moves it by some seconds. */ readonly at?: number; readonly telemetry?: (record: CopilotTelemetry) => void };
export type TelegramTurn = TurnDecision & { readonly text: string; readonly links: readonly string[]; readonly automations: readonly (ReturnType<typeof readAutomationHandoff>)[]; readonly guardianLinks: readonly (ReturnType<typeof readGuardianLink>)[]; /** What no message of a channel may hold; empty when all is well. */ readonly problems: readonly string[] };

export function openTelegramChat({ provider, toolkit = null, language = 'EN', guardians = [], at = Date.parse('2026-12-20T12:00:00.000Z'), telemetry }: TelegramOptions) {
  const reads: string[] = [], wallets = [{ namespace: 'eip155', address: FIXTURE_EVM }, { namespace: 'solana', address: FIXTURE_SOLANA }, { namespace: 'eip155', address: FIXTURE_OTHER_EVM }];
  const interpreter = channelInterpreter({ FLOFI_COPILOT: 'live', FLOFI_NETWORK_SCOPE: 'PUBLIC_MAINNET' }, { enabled: true, billingSurface: 'TELEGRAM', toolkit, ...telemetry ? { metrics: async (record: CopilotTelemetry) => { telemetry(record); } } : {}, live: async () => ({ ok: true, provider: provider.id, apiKey: provider.key,
    settings: { model: provider.model, temperature: null, maxOutputTokens: 4_096, reasoningEffort: null, timeoutMs: provider.timeoutMs ?? 60_000 } }) })! as NonNullable<ReturnType<typeof channelInterpreter>>;
  const portfolio = { tag: 'grant', wallets, port: { balances: async () => null, snapshot: async (of: readonly unknown[]) => { reads.push('PORTFOLIO'); return { ok: true, snapshot: fixtureSnapshot({ wallets: of as never }) }; } },
    guardians: { view: async () => { reads.push('GUARDIANS'); return { ok: true, value: guardiansView(guardians) }; }, histories: async () => [] } } as unknown as TelegramPortfolio;
  let state: ChannelState = { ...freshState(language), greeted: true }, clock = at;
  async function turn(content: InboundContent): Promise<TelegramTurn> {
    clock += 7_000;
    // The interpreter asks its provider through the process's `fetch`; only this call's is the evaluation's.
    const real = globalThis.fetch; globalThis.fetch = provider.fetch;
    // A minute of one person's messages is never the evaluation's many conversations: each message finds the process as a quiet one would be.
    delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for('flofi.copilot.limiter')];
    let decided: TurnDecision;
    try { decided = await decideTurn({ content, state, optedOut: false, interpret: interpreter, agent: interpreter.agent!, now: () => clock, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy', surface: 'TELEGRAM', portfolio,
      market: async (read, facts) => { reads.push(read.kind); return facts ?? {}; } }); }
    finally { globalThis.fetch = real; }
    // As the store keeps it between two messages.
    state = parseState(JSON.stringify(decided.state), language);
    const replies = [...decided.replies, ...decided.after ?? []], links = replies.flatMap(reply => reply.link?.url ?? []);
    const problems = replies.flatMap(reply => [...reply.text.length > 4_096 ? ['LONG'] : [], ...reply.link && !pageLink(reply.link.url) ? [`LINK ${reply.link.url}`] : [], ...outputSafe({ ...reply, link: null }, 'https://flofi.test') ? [] : [`UNSAFE ${reply.text}`]]);
    const part = (page: string) => links.filter(link => link.startsWith(`${page}#`)).map(link => link.slice(page.length));
    return { ...decided, links, problems, /* The approval message carries the first two notes of a proposal under its picture (`service.ts`). */ text: [...replies.flatMap(reply => [reply.text, ...reply.choices.map(choice => choice.label)]), ...decided.action === 'PROPOSE' ? decided.notes.slice(0, 2) : []].join('\n'), automations: part('/app/automations').map(readAutomationHandoff), guardianLinks: part('/app/agents').map(readGuardianLink) };
  }
  return { say: (text: string) => turn({ kind: 'TEXT', text }), tap: (id: string) => turn({ kind: 'CHOICE', id, label: id }), reads, get state() { return state; },
    /** What the conversation keeps, as the next request will be built from it. */ transcript: () => (state.copilot as { readonly transcript?: readonly { readonly role: string; readonly text: string }[] } | null)?.transcript ?? [] };
}
export type TelegramChat = ReturnType<typeof openTelegramChat>;
