// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the closed evaluation against the declared answers (`tool-outputs.ts`). Each scenario is played once on each surface it is for, through the product's own chat, agent
 * loop and adapters with a scripted provider, and every answer a call got on the way is read in the bytes that would have left. It shows what FloFi told a model, never what a model understands.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../domain/network-scope';
import type { Scenario, Surface } from '../evaluation/scenario';
import { yieldFixture } from '../test-utils/yield-chat-fixture';
import { copilotToolkitOf } from './copilot-tools';
import { toolEntry } from './tool-catalogue';
import { toolOutputIssue } from './tool-outputs';

const sent = vi.hoisted(() => ({ bodies: [] as string[], cards: [] as (readonly [built: unknown, sent: unknown])[] }));
vi.mock('./tool-outputs', async original => { const real = await original<typeof import('./tool-outputs')>(); return { ...real, declaredCard: (card: Parameters<typeof real.declaredCard>[0]) => { const kept = real.declaredCard(card); sent.cards.push([card, kept]); return kept; } }; });
vi.mock('../server/copilot-providers', async original => { const real = await original<typeof import('../server/copilot-providers')>();
  return { ...real, createProviderTransport: (...call: Parameters<typeof real.createProviderTransport>) => { const transport = real.createProviderTransport(...call); return (request: Parameters<typeof transport>[0]) => { sent.bodies.push(request.body); return transport(request); }; } }; });
const { SCENARIOS } = await import('../evaluation/scenarios'), { WRONG_CALLS } = await import('../evaluation/wrong-calls'), { playScripted } = await import('../evaluation/play.test-harness'), { copilotYieldTools } = await import('../server/copilot-yield-tools');

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
/** Every call of a request and what it was answered. */
function answersIn(body: string): readonly (readonly [tool: string, answer: string])[] {
  const { input } = JSON.parse(body) as { readonly input: readonly { readonly type?: string; readonly call_id?: string; readonly name?: string; readonly output?: string }[] }, names = new Map(input.flatMap(item => item.type === 'function_call' ? [[item.call_id, item.name!] as const] : []));
  return input.flatMap(item => item.type === 'function_call_output' ? [[names.get(item.call_id)!, item.output!] as const] : []);
}
describe.each(['WEB', 'TELEGRAM'] as const)('on %s', (surface: Surface) => {
  // The right calls, and the ones it makes on purpose for a model that is wrong or fooled.
  const wrong = WRONG_CALLS.filter(call => surface === 'WEB' || call.telegram).map((call): Scenario => ({ id: call.id, wants: '', wordings: call.says.slice(0, 1), heldOut: [], ...call.world ? { world: call.world } : {}, turns: call.calls.map(calls => ({ calls: () => calls, web: {}, telegram: {} })) }));
  const here: readonly Scenario[] = [...SCENARIOS.filter(scenario => scenario.turns.some(turn => surface === 'WEB' || turn.telegram)), ...wrong], seen = new Set<string>();
  it('every answer the model got in the closed evaluation is the one its tool declares', async () => {
    for (const [at, scenario] of here.entries()) {
      sent.bodies.length = 0;
      await playScripted(surface, scenario, scenario.wordings[0]!, { provider: at % 2 ? 'ANTHROPIC' : 'OPENAI', toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: copilotYieldTools({ port: yieldFixture({ provider: scenario.world?.provider === true }), place: surface, admit: async () => true }) }) });
      expect(sent.bodies.length, scenario.id).toBeGreaterThan(0);
      for (const [tool, answer] of sent.bodies.flatMap(answersIn)) {
        // A tool a model made up is refused, and nothing more is said of it.
        if (!toolEntry(tool)) { expect(JSON.parse(answer), tool).toEqual({ ok: false, code: 'TOOL_NOT_ALLOWED' }); continue; }
        expect(toolOutputIssue(tool, answer), `${scenario.id}: ${answer.slice(0, 200)}`).toBeNull(); seen.add(tool);
      }
    }
    expect(seen.size, [...seen].join()).toBeGreaterThan(1);
    // The card FloFi builds is declared whole: what a turn needs is not lost to the check.
    expect(sent.cards.length).toBeGreaterThan(here.length); for (const [built, kept] of sent.cards.splice(0)) expect(kept).toEqual(built);
  }, 240_000);
});
