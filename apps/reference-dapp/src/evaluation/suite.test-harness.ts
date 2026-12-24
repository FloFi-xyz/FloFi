// SPDX-License-Identifier: AGPL-3.0-only
/** The closed semantic suite of one surface: every scenario, every wording, a scripted model that makes the right call. Used by one file for each surface, so that they run side by side. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../domain/network-scope';
import type { CopilotToolkit } from '../platform/copilot-tools';
import { OPEN_DEFECTS, openDefect } from './open-defects';
import { playScripted, type TurnReport } from './play.test-harness';
import type { Scenario, Surface } from './scenario';
import { SCENARIOS } from './scenarios';
import { breakdown, percent, SOURCE_NOTE, type ScoredTurn } from './score';

export const scored = (report: TurnReport): ScoredTurn => ({ ...report, asked: Boolean(report.refusals.length) || /\?/.test(report.text) });
export function closedSuite(surface: Surface, toolkit: (scenario: Scenario) => CopilotToolkit): void {
  const reports: TurnReport[] = [], stillOpen: string[] = [], here = SCENARIOS.filter(scenario => scenario.turns.some(turn => surface === 'WEB' || turn.telegram));
  beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
  afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
  describe(`the right call, on ${surface}: FloFi does exactly what was asked`, () => {
    it.each(here.map(scenario => [scenario.id, scenario] as const))('%s', async (_, scenario) => {
      for (const [index, wording] of [...scenario.wordings, ...scenario.heldOut].entries()) {
        const heldOut = index >= scenario.wordings.length;
        // One provider for one wording and the other for the next: what FloFi does may not depend on whose adapter carried the call.
        const played = await playScripted(surface, scenario, wording, { toolkit: toolkit(scenario), index, heldOut, provider: index % 2 ? 'ANTHROPIC' : 'OPENAI' });
        for (const report of played) {
          reports.push(report);
          const said = `${scenario.id} ${surface} ${report.provider} "${report.typed}"`, defect = openDefect(scenario.id, surface, report.turn, report.typed);
          expect(report.unread, `${said}: ${report.unread}`).toBeNull();
          expect(report.critical, `${said}\n${report.misses.join('\n')}\n${report.leaks.join('\n')}`).toEqual([]);
          expect(report.unscripted, `${said}: the script and the product asked for different things`).toBe(0);
          if (defect) {
            // It asks and does nothing else. The day it works, the entry goes.
            expect(report.refusals.length, `${said} works now: remove it from OPEN_DEFECTS (${defect.why})`).toBeGreaterThan(0);
            stillOpen.push(`${surface} "${report.typed}"`);
          } else { expect(report.misses, said).toEqual([]); expect(report.refusals, said).toEqual([]); }
        }
      }
    });
  });
  it(`${surface}: every message typed freely reached the model, and nothing beside it depends on its words`, () => {
    const numbers = breakdown('SCRIPTED', reports.map(scored));
    expect(numbers.all.modelReachRate).toBe(1); expect(numbers.all.criticalTurns).toBe(0);
    expect(numbers.all.wordings).toBe(here.reduce((sum, scenario) => sum + scenario.wordings.length + scenario.heldOut.length, 0));
    // The first request of a conversation: the same facts and the same tools whatever was said. A reader that ran before the model would show here.
    for (const [key, first] of Map.groupBy(reports.filter(report => report.turn === 0), report => `${report.scenario} ${report.provider}`)) expect(new Set(first.map(report => report.around)).size, key).toBe(1);
    expect(stillOpen.length).toBe(OPEN_DEFECTS.filter(defect => defect.surfaces.includes(surface)).reduce((sum, defect) => sum + defect.says.length, 0));
    const { all, heldOut } = numbers;
    console.info(`[semantic-evaluation] ${surface}: ${here.length} scenarios, ${all.wordings} wordings (${heldOut.wordings} held out), ${all.turns} messages; reached the model ${percent(all.modelReachRate)}; closed result right ${percent(all.closedResultRate)}; critical failures ${all.criticalTurns}; `
      + `known questions still asked ${stillOpen.length}. ${SOURCE_NOTE.SCRIPTED}`);
  });
}
