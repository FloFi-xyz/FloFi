// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): the condition editor drawn by React itself: the names, roles and nesting a screen reader and a keyboard meet. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { expressionText, METRICS, type ConditionNode } from '../automations/expression';
import { draftOf } from '../domain/condition-draft';
import { ConditionEditor } from './condition-editor';

const ROOT: ConditionNode = { op: 'AND', id: 'g', nodes: [{ op: 'IS', id: 'a', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } },
  { op: 'SUSTAINED', id: 's', minutes: 60, node: { op: 'OR', id: 'o', nodes: [{ op: 'IS', id: 'b', metric: 'APY', comparison: 'GT', value: '5', subject: { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: [], except: null } }, { op: 'IS', id: 'c', metric: 'BALANCE', comparison: 'GT', value: '1',
    subject: { network: 'base', address: null, symbol: 'ETH', decimals: 18 } }] } }] };
const html = renderToStaticMarkup(<ConditionEditor draft={draftOf(ROOT)} onChange={() => undefined} checkEveryMinutes={15} timezone="UTC" owner={{ namespace: 'eip155', address: '0x' + 'a'.repeat(40) }} account=""
  capabilities={{ observable: ['ETH'], conditionMetrics: METRICS, tokenPrices: null, priceSource: 'chainlink' }} issues={new Map([['a', { text: 'Enter a number.', field: 'value' }], ['s', { text: 'Enter a number.', field: 'minutes' }], ['b', { text: 'Choose the market.', field: 'subject' }]])}/>);

describe('the editor’s markup', () => {
  it('nests each group as a named group of a list, and names every card by its place', () => {
    expect([...html.matchAll(/role="group" aria-label="([^"]+)"/g)].map(match => match[1])).toEqual(['Group', 'Condition 1', 'Group 2', 'Condition 2.1', 'Condition 2.2']);
    expect(html.match(/<ol/g)).toHaveLength(2); expect(html.match(/<ol/g)?.length).toBe(html.match(/<\/ol>/g)?.length);
  });
  it('gives every control a name, never submits the form around it, and ties each problem to its field', () => {
    for (const [tag] of html.matchAll(/<button[^>]*>/g)) expect(tag).toContain('type="button"');
    for (const [, tag, content] of html.matchAll(/(<button[^>]*>)(.*?)<\/button>/g)) expect(tag!.includes('aria-label=') || content!.replace(/<[^>]+>/g, '').trim() !== '', tag).toBe(true);
    // Every select and input sits in a label or carries a name of its own.
    const bare = html.replace(/<label.*?<\/label>/g, ''); expect(bare).not.toMatch(/<select|<input/);
    for (const [, id] of html.matchAll(/aria-describedby="([^"]+)"/g)) expect(html, id).toContain(`id="${id}"`); expect(html.match(/aria-invalid="true"/g)).toHaveLength(2);
    expect(new Set([...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1])).size).toBe([...html.matchAll(/ id="([^"]+)"/g)].length);
  });
  it('shows the sentence in a named region the keyboard can scroll', () => {
    expect(html).toMatch(/<section[^>]*aria-label="What FloFi will evaluate"[^>]*tabindex="0"/i); expect(html).toContain(`If ${expressionText({ version: 1, root: ROOT, checkEveryMinutes: 15 }, 'EN', 'UTC')}`);
  });
});
