// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C07): conditions on Telegram. FloFi says what it understood in its own sentence and links to the Automations form filled in with it: nothing is created from the
// chat, and the link holds no wallet address, holding or position. The model is a double that fails the test when it is asked without need.
import { describe, expect, it, vi } from 'vitest';
import { readAutomationHandoff } from '../../domain/automation-link';
import { decideTurn, freshState, parseState, type ChannelState } from './conversation.ts';
import { outputSafe, pageLink, workspaceLink } from './delivery.ts';

const ORIGIN = 'https://flofi.xyz', PAGE = '/app/automations';
function chat(over: Partial<Parameters<typeof decideTurn>[0]> = {}) {
  const interpret = vi.fn(async () => ({ ok: false as const, code: 'COPILOT_UNAVAILABLE' as const }));
  let state: ChannelState = { ...freshState('EN'), greeted: true };
  return { interpret, get state() { return state; }, async say(text: string) {
    const turn = await decideTurn({ state, content: { kind: 'TEXT', text }, optedOut: false, interpret, support: 's', privacy: 'p', surface: 'TELEGRAM', ...over });
    // What is kept between two messages is only what the store gives back.
    state = parseState(JSON.stringify(turn.state), 'EN'); return { ...turn, reply: turn.replies.at(-1)! };
  } };
}
const opened = (url: string | undefined) => readAutomationHandoff((url ?? '').slice(PAGE.length));

describe('a condition written on Telegram', () => {
  it('is said whole, with what happens and a link that opens the form filled in', async () => {
    const c = chat(), { reply, outcome } = await c.say('Notify me if ETH falls below $3,000 and BTC is not above $90,000');
    expect(outcome).toBe('COPILOT_AUTOMATION_PROPOSAL'); expect(c.interpret).not.toHaveBeenCalled();
    expect(reply.text).toContain('If the ETH price is below $3,000 and not (the BTC price is above $90,000).\nChecked every 15 minutes.\nWhen it becomes true, FloFi notifies you.');
    expect(reply.text).toContain('Nothing is created from this chat'); expect(reply.link?.label).toBe('Open in Automations'); expect(reply.link!.url).not.toContain('?');
    expect(opened(reply.link?.url)).toMatchObject({ complete: true, input: { action: null, expression: { root: { op: 'AND' } } } });
  });
  it('in Portuguese, with its hours on the person’s own clock until they name another', async () => {
    const c = chat(), { reply } = await c.say('Me avise se o ETH cair abaixo de $3.000 só em dias úteis das 9 às 18');
    expect(reply.text).toContain('Se o preço de ETH está abaixo de $3.000 e (o horário está entre 09:00 e 18:00, seg a sex (seu fuso)).'); expect(reply.text).not.toMatch(/\(UTC\)|aparelho/); expect(opened(reply.link?.url)).toMatchObject({ deviceZone: true });
    const zoned = await c.say('horário de Brasília');
    expect(zoned.reply.text).toContain('(America/Sao_Paulo)'); expect(zoned.reply.text).not.toContain('seu aparelho'); expect(opened(zoned.reply.link?.url)).toMatchObject({ input: { timezone: 'America/Sao_Paulo' } }); expect(opened(zoned.reply.link?.url)).not.toHaveProperty('deviceZone');
    // UTC, when it is what they asked for.
    const utc = await c.say('em UTC'); expect(utc.reply.text).toContain('(UTC)'); expect(utc.reply.text).not.toContain('seu aparelho'); expect(opened(utc.reply.link?.url)).toMatchObject({ input: { timezone: 'UTC' } }); expect(opened(utc.reply.link?.url)).not.toHaveProperty('deviceZone');
  });
  it('is changed by a message and shown whole again', async () => {
    const c = chat(); await c.say('Notify me if ETH falls below $3,000 and BTC falls below $90,000');
    const { reply } = await c.say('make ETH 2,800');
    expect(reply.text).toContain('If the ETH price is below $2,800 and the BTC price is below $90,000.');
    expect(opened(reply.link?.url)).toMatchObject({ complete: true }); expect((await c.say('troca o e por ou')).reply.text).toContain('Se o preço de ETH está abaixo de $2.800 ou o preço de BTC está abaixo de $90.000.');
  });
  it('asks with buttons, and the answer completes the same request', async () => {
    const c = chat(), { reply } = await c.say('Notify me if ETH falls below $3,000 and BTC below $90,000 or SOL below $100');
    expect(reply.text).toContain('1. (ETH falls below $3,000 and BTC below $90,000) or SOL below $100'); expect(reply.choices.map(choice => choice.label)).toEqual(['1', '2']);
    expect((await c.say('1')).reply.text).toContain('If (the ETH price is below $3,000 and the BTC price is below $90,000) or the SOL price is below $100.');
    const dollars = chat(); await dollars.say('Notify me if ETH falls below 3000'); expect((await dollars.say('yes')).reply.text).toContain('If the ETH price is below $3,000.');
  });
  it('about the person’s own wallet opens the form and says what to choose, whatever they consented to', async () => {
    for (const portfolio of [undefined, null] as const) {
      // A loan, a pool or a deposit is a Guardian's (`conversation-guardians.test.ts`); beside a price it is still a condition.
      const c = chat({ portfolio } as never), { reply, outcome } = await c.say('Notify me if ETH falls below $3,000 and my health factor on Aave falls below 1.5');
      expect(outcome).not.toMatch(/PORTFOLIO|GUARDIAN/); expect(reply.text).toContain('Choose what is yours in the form');
      expect(opened(reply.link?.url)).toMatchObject({ complete: false, root: { op: 'AND', nodes: [{ metric: 'PRICE' }, { metric: 'HEALTH_FACTOR', value: '1.5', subject: null }] } });
    }
  });
  it('a market this chat cannot look up is not said not to exist', async () => {
    const { reply } = await chat().say('Notify me if the APY of Morpho USDC on Base falls below 4%');
    expect(reply.text).toContain('this chat only has Aave, Kamino Lend and Jupiter Lend'); expect(reply.text).not.toContain('finds no');
  });
  it('a number that answers something else does not change the alert, and a day left out is never the opposite', async () => {
    const { reply } = await chat().say('Notify me if ETH falls below $3,000 not on Sundays');
    expect(reply.text).toContain('If the ETH price is below $3,000 and not (the day is Sun (your time zone)).');
    expect(opened(reply.link?.url)).toMatchObject({ complete: true, input: { expression: { root: { op: 'AND', nodes: [{ comparison: 'LT', value: '3000' }, { op: 'NOT', node: { op: 'DURING', weekdays: [7] } }] } } } });
  });
  it('a scheduled report goes to whoever reads schedules', async () => { const c = chat(), { reply } = await c.say('Watch ETH every day at 9am'); expect(c.interpret).toHaveBeenCalled(); expect(reply.text).not.toContain('did not understand'); });
  it('answers without a model on the deployment', async () => { const c = chat({ interpret: null } as never); expect((await c.say('Notify me when SOL rises above $200')).reply.text).toContain('If the SOL price is above $200.'); });
  it('a source FloFi does not read is said, with no link', async () => { const { reply } = await chat().say('Notify me when gas is below 20 gwei'); expect(reply.text).toContain('FloFi cannot check “gas”.'); expect(reply.link).toBeNull(); });
  it('a stored question or proposal that was tampered with is forgotten', async () => {
    const c = chat(); await c.say('Notify me if ETH falls below $3,000');
    const copilot = c.state.copilot as { automation: { input: { expression: { root: Record<string, unknown> } } } };
    const forged = parseState(JSON.stringify({ ...c.state, copilot: { ...copilot, conditionAsk: { request: 5 }, automation: { created: false, input: { ...copilot.automation.input, expression: { version: 1, checkEveryMinutes: 15, root: { ...copilot.automation.input.expression.root, metric: 'VOLUME' } } } } } }), 'EN');
    const turn = await decideTurn({ state: forged, content: { kind: 'TEXT', text: 'make it 2,800' }, optedOut: false, interpret: c.interpret, support: 's', privacy: 'p', surface: 'TELEGRAM' });
    expect(turn.outcome).not.toBe('COPILOT_AUTOMATION_PROPOSAL');
  });
});
describe('the only links a delivery keeps', () => {
  it('this page with exactly a fragment FloFi wrote, on FloFi’s own origin', async () => {
    const { reply } = await chat().say('Notify me if ETH falls below $3,000'), url = reply.link!.url;
    expect(pageLink(url)).toBe(true); expect(workspaceLink(`${ORIGIN}${url}`, ORIGIN)).toBe(true); expect(outputSafe({ ...reply, link: { ...reply.link!, url: `${ORIGIN}${url}` } }, ORIGIN)).toBe(true);
    for (const forged of [`${url}A`, url.replace('#', '?'), url.replace('automations#', 'automations?next=x#'), '/app/automations#automation=eyJ2IjoxfQ', url.replace('#automation=', '#approve=')]) expect(pageLink(forged), forged).toBe(false);
    expect(workspaceLink(`https://evil.example${url}`, ORIGIN)).toBe(false);
  });
});
