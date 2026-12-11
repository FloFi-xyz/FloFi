// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-COPILOT-PRESENTATION-001: FloFi's checks on an AI reply's optional visual blocks (shape, grounded figures, safe actions). */
import { describe, expect, it } from 'vitest';
import { figureGrounded, groundedVisuals, numbersInJson, numbersInText, parseVisual, visualFiguresIn, visualNumbers, withoutVisuals } from './copilot-visuals';

const block = (value: unknown) => `\`\`\`flofi\n${JSON.stringify(value)}\n\`\`\``;
const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

describe('BUILD-FLOFI-COPILOT-PRESENTATION-001: visual blocks', () => {
  it('accepts every block of the closed vocabulary and keeps only its known keys', () => {
    const blocks = [
      { type: 'card', title: 'BONK', subtitle: 'Solana', asset: { symbol: 'BONK', mint: MINT }, items: [{ label: 'Price', value: 0.0000123, format: 'usd', change: -2.5 }], note: 'CoinGecko' },
      { type: 'comparison', title: 'Tokens', columns: [{ title: 'BONK' }, { title: 'WIF', protocol: 'Jupiter' }], rows: [{ label: 'Volume', format: 'usd', values: [10, null] }] },
      { type: 'metrics', items: [{ label: 'Holders', value: 19901, format: 'number' }] },
      { type: 'bar', title: 'Liquidity', format: 'usd', items: [{ label: 'A', value: 3 }, { label: 'B', value: 9 }] },
      { type: 'line', title: 'Price', format: 'usd', points: [{ label: 'Mon', value: 1 }, { label: 'Tue', value: 1.21 }] },
      { type: 'progress', label: 'Top 10 holders', value: 38.2, format: 'percent' },
      { type: 'notice', tone: 'risk', title: 'Unverified', text: 'Freeze authority is enabled.' },
      { type: 'actions', items: [{ label: 'Research BONK', kind: 'research' }, { label: 'Compare the top 3 by liquidity' }] },
    ];
    for (const value of blocks) expect(parseVisual(JSON.stringify(value))).toEqual(value.type === 'progress' ? { ...value, max: 100 } : value);
  });

  it('refuses anything else: unknown type or key, markup, links, wrong sizes, non-finite numbers, and bare confirmations as buttons', () => {
    const invalid = [
      { type: 'html', html: '<b>x</b>' },
      { type: 'card', title: 'x', items: [{ label: 'a', value: 1, format: 'usd' }], image: 'https://example.com/logo.png' },
      { type: 'card', title: '<script>', items: [{ label: 'a', value: 1, format: 'usd' }] },
      { type: 'card', title: 'x', items: [] },
      { type: 'card', title: 'x', items: [{ label: 'a', value: '1', format: 'usd' }] },
      { type: 'card', title: 'x', items: [{ label: 'a', value: 1, format: 'eur' }] },
      { type: 'comparison', columns: [{ title: 'A' }], rows: [{ label: 'x', format: 'usd', values: [1] }] },
      { type: 'comparison', columns: [{ title: 'A' }, { title: 'B' }], rows: [{ label: 'x', format: 'usd', values: [1] }] },
      { type: 'line', title: 'x', format: 'usd', points: [{ label: 'a', value: 1 }] },
      { type: 'progress', label: 'x', value: 1, format: 'usd' },
      { type: 'notice', tone: 'warning', text: 'x' },
      { type: 'actions', items: [{ label: 'Yes' }] },
      { type: 'actions', items: [{ label: 'sim' }] },
      { type: 'actions', items: [{ label: 'Confirm' }] },
    ];
    for (const value of invalid) expect(parseVisual(JSON.stringify(value))).toBeNull();
    expect(parseVisual('{not json')).toBeNull();
    expect(parseVisual(JSON.stringify({ type: 'metrics', items: [{ label: 'x', value: 1, format: 'usd' }] }).padEnd(3_100, ' '))).toBeNull();
  });

  it('keeps a mint only when the reply\'s address check left it whole (a replaced one leaves the symbol)', () => {
    const visual = parseVisual(JSON.stringify({ type: 'card', title: 'x', asset: { symbol: 'BONK', mint: '[address]' }, items: [{ label: 'a', value: 1, format: 'usd' }] }));
    expect(visual).toMatchObject({ asset: { symbol: 'BONK' } });
    expect(JSON.stringify(visual)).not.toMatch(/address/);
  });

  it('shows a block only when every number in it is one FloFi read (within rounding); any other number drops the whole block', () => {
    const figures = numbersInJson(JSON.stringify({ priceUsd: '0.00001234567', volume24hUsd: 1234567.89, change: -2.4567, holders: 19901 }));
    const grounded = block({ type: 'metrics', items: [{ label: 'Price', value: 0.00001235, format: 'usd' }, { label: 'Volume', value: 1230000, format: 'usd', change: -2.46 },
      { label: 'Holders', value: 19901, format: 'number' }] });
    const invented = block({ type: 'bar', title: 'Volume', format: 'usd', items: [{ label: 'BONK', value: 1234567.89 }, { label: 'WIF', value: 777 }] });
    const shown = groundedVisuals(`Here it is.\n\n${grounded}\n\n${invented}\n\nDone.`, figures);
    expect(shown).toContain('"label":"Holders"');
    expect(shown).not.toContain('WIF');
    expect(shown.startsWith('Here it is.')).toBe(true);
    expect(shown.endsWith('Done.')).toBe(true);
    // A percentage of the same share (0.382 and 38.2) is the same figure; null is "not available", never a number.
    expect(figureGrounded(38.2, [0.382])).toBe(true);
    expect(groundedVisuals(block({ type: 'comparison', columns: [{ title: 'A' }, { title: 'B' }], rows: [{ label: 'FDV', format: 'usd', values: [2100000, null] }] }), [2_100_000]))
      .toContain('null');
    expect(figureGrounded(5, [])).toBe(false);
  });

  it('removes a block still being written (a streamed answer) and every block on a plain-text surface', () => {
    expect(groundedVisuals('Reading the market…\n\n```flofi\n{"type":"metrics","items":[{"lab', [1])).toBe('Reading the market…');
    const reply = `Text.\n\n${block({ type: 'notice', tone: 'info', text: 'Read now.' })}\n\nMore.`;
    expect(groundedVisuals(reply, [])).toContain('"tone":"info"');
    expect(withoutVisuals(reply)).toBe('Text.\n\nMore.');
    // Other code blocks are the model's own Markdown and stay.
    expect(groundedVisuals('```ts\nconst a = 1;\n```', [])).toBe('```ts\nconst a = 1;\n```');
  });

  it('reads figures from the person\'s words, tool results and blocks FloFi already checked', () => {
    expect(numbersInText('swap 1,250.50 USDC and 0,5 SOL, then 12%')).toEqual([1250.5, 0.5, 12]);
    expect(numbersInJson('{"a":"12.5","b":[3,{"c":"x 4"}],"d":"So11111111111111111111111111111111111111112"}')).toEqual([12.5, 3]);
    const earlier = block({ type: 'progress', label: 'x', value: 40, max: 80, format: 'number' });
    expect(visualFiguresIn(`Before.\n${earlier}`)).toEqual([40, 80]);
    expect(visualNumbers(parseVisual(JSON.stringify({ type: 'progress', label: 'x', value: 40, format: 'percent' }))!)).toEqual([40]);
  });
});
