// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AI-ORCHESTRATION-001: what a chat says of an automation it proposed and the person takes back. A chat only ever sent a link, so nothing here may say that the link stopped working or that the automation was never created. */
import { describe, expect, it } from 'vitest';
import type { AutomationInput } from '../automations/definition';
import { dismissedAutomations } from './automation-channel';
import { initialEditor } from './editor';
import { proposeRules, readAutomationCall, type RuleContext } from './automation-rules';
import { validateAutomationInput } from './copilot-automation';

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const alert = (metric: string, value: string, about: object = { type: 'ASSET', asset: 'ETH' }) => ({ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric, side: 'LT', value, about }] } });
function proposed(...rules: readonly object[]): readonly AutomationInput[] {
  const read = readAutomationCall({ op: 'PROPOSE', rules }, NOW); if (!read.ok || read.call.op !== 'PROPOSE') throw new Error(JSON.stringify(read));
  const out = proposeRules(read.call, { timezone: 'America/Sao_Paulo', language: 'EN', now: NOW, said: [], workflow: initialEditor().workflow } as unknown as RuleContext); if (!('items' in out)) throw new Error(JSON.stringify(out));
  return out.items.map(item => item.input);
}

describe('proposals dropped in a chat', () => {
  it('are named by their own line, with what the link still does and where one they had created is ended', () => {
    const [eth, btc] = proposed(alert('PRICE', '3000'), alert('PRICE', '50000', { type: 'ASSET', asset: 'BTC' })); expect(validateAutomationInput(eth, NOW).ok).toBe(true);
    expect(dismissedAutomations([eth!], 'EN')).toEqual({ text: 'Proposal dropped.\nIf the ETH price is below $3,000.\nIts link still opens the form. If you already created it, end it on the Automations page.', link: { label: 'Automations', path: '/app/automations' },
      recall: 'Flofi dropped this proposed automation from the conversation, as the user asked: if the ETH price is below $3,000. Alert only. The user may have created it in the FloFi app: that is not known here.' });
    const both = dismissedAutomations([eth!, btc!], 'PT'); expect(both.text).toBe('Propostas descartadas:\n1. Se o preço de ETH está abaixo de $3.000.\n2. Se o preço de BTC está abaixo de $50.000.\nOs links delas ainda abrem o formulário. Se você já criou alguma, encerre na página Automações.');
    expect(both.recall).toMatch(/^Flofi dropped these proposed automations .*ETH price.*BTC price.*may have created them in the FloFi app: that is not known here\.$/);
  });
  it('neither text says that it was not created or that the link is dead, however many there are, and the history\'s line stays short', () => {
    const many = Array.from({ length: 9 }, (_, at) => proposed(alert('PRICE', String(3_000 + at)))[0]!);
    for (const language of ['EN', 'PT'] as const) { const { text, recall } = dismissedAutomations(many, language); expect(`${text} ${recall}`).not.toMatch(/not created|no longer works|não foi criad|não funciona/i); expect(text.split('\n')).toHaveLength(11); expect(recall.length).toBeLessThan(1_250); expect(text).not.toContain('—'); }
  });
});
