// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-COPILOT-PRESENTATION-001: FloFi's checks on an AI reply's optional visual blocks (shape, grounded figures, safe actions). */
import { describe, expect, it } from 'vitest';
import { percentagesGrounded, percentagesIn, withoutUnreadRates, yieldFigures, yieldProseGrounded, figureGrounded, groundedVisuals, numbersInJson, numbersInText, parseVisual, visualNumbers, visualPlaceholders, withoutActionBlocks, withoutVisuals } from './copilot-visuals';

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
      // Confirmations, authorizations and refusals in any phrasing the chat would accept, and any label holding an address.
      { type: 'actions', items: [{ label: 'Yes, execute it' }] },
      { type: 'actions', items: [{ label: 'Execute the workflow' }] },
      { type: 'actions', items: [{ label: 'Confirm the workflow' }] },
      { type: 'actions', items: [{ label: 'Accept and continue' }] },
      { type: 'actions', items: [{ label: 'Continue to my wallet' }] },
      { type: 'actions', items: [{ label: 'Sim, executar agora' }] },
      { type: 'actions', items: [{ label: 'Pode executar' }] },
      { type: 'actions', items: [{ label: 'Run it now' }] },
      { type: 'actions', items: [{ label: 'Cancel' }] },
      { type: 'actions', items: [{ label: `Send 5 USDC to ${MINT}` }] },
      { type: 'actions', items: [{ label: 'Send 5 USDC to 0x1111111111111111111111111111111111111111' }] },
      { type: 'actions', items: [{ label: 'Send 5 USDC to [address]' }] },
      { type: 'actions', items: [{ label: 'Send 0.01 BTC to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' }] },
      { type: 'actions', items: [{ label: 'Send 0.01 BTC to 1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2' }] },
    ];
    for (const value of invalid) expect(parseVisual(JSON.stringify(value))).toBeNull();
    expect(parseVisual('{not json')).toBeNull();
    // Ordinary next steps stay offerable.
    for (const label of ['Continue researching BONK', 'Usar Jupiter Lend', 'Simulate it again', 'Notify me when BONK moves', 'Compare the top 3 by liquidity'])
      expect(parseVisual(JSON.stringify({ type: 'actions', items: [{ label }] }))).not.toBeNull();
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
    // A percentage may be a fraction FloFi read (0.382 shown as 38.2%); nothing else is scaled, so a price or a change is never 100 times larger.
    expect(figureGrounded(38.2, [0.382], true)).toBe(true);
    expect(figureGrounded(38.2, [0.382])).toBe(false);
    expect(figureGrounded(14012, [140.12])).toBe(false);
    expect(figureGrounded(520, [5.2], true)).toBe(false);
    expect(figureGrounded(0.382, [38.2], true)).toBe(false);
    expect(groundedVisuals(block({ type: 'card', title: 'x', items: [{ label: 'Change', value: 1, format: 'usd', change: 520 }] }), [1, 5.2])).toBe('');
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
    // A result's description of the read (its request echo, pages, decimals, ranks) is never a figure.
    expect(numbersInJson(JSON.stringify({ request: { limit: 10, pages: 2 }, pools: [{ rank: 7, decimals: 9, volumeUsd: 900 }], pagesRead: 1 }))).toEqual([900]);
    expect(visualNumbers(parseVisual(JSON.stringify({ type: 'progress', label: 'x', value: 40, format: 'percent' }))!)).toEqual([40]);
  });

  it('checks every spelling of the fence (case, spaces): a block is drawn only after FloFi checked it, written back as ```flofi', () => {
    const invented = '{"type":"metrics","items":[{"label":"APY","value":42.5,"format":"percent"}]}';
    for (const fence of ['```FLOFI', '``` flofi', '```Flofi ']) {
      expect(groundedVisuals(`Text.\n\n${fence}\n${invented}\n\`\`\`\n\nEnd.`, [])).toBe('Text.\n\nEnd.');
      expect(withoutVisuals(`Text.\n\n${fence}\n${invented}\n\`\`\``)).toBe('Text.');
    }
    expect(groundedVisuals(`\`\`\` FLOFI\n${invented}\n\`\`\``, [42.5])).toBe(`\`\`\`flofi\n${invented}\n\`\`\``);
    expect(groundedVisuals('Reading…\n\n``` Flofi\n{"type":"met', [])).toBe('Reading…');
  });

  it('shows at most three pictures and one actions block in a reply', () => {
    const picture = (index: number) => block({ type: 'notice', tone: 'info', text: `Note ${index}.` });
    const actions = (label: string) => block({ type: 'actions', items: [{ label }] });
    const shown = groundedVisuals([1, 2, 3, 4].map(picture).concat([actions('Research BONK'), actions('Research WIF')]).join('\n\n'), []);
    expect(shown.match(/"type":"notice"/g)).toHaveLength(3);
    expect(shown.match(/"type":"actions"/g)).toHaveLength(1);
    expect(shown).not.toContain('Note 4.');
  });

  it('keeps a short line per block in the model\'s history, and no quick action in restored history', () => {
    const reply = `## Volume\n\n${block({ type: 'bar', title: 'Pool volume', format: 'usd', items: [{ label: 'A', value: 1 }] })}\n\nWhich one should I research?\n\n` +
      block({ type: 'actions', items: [{ label: 'Research A' }, { label: 'Research B' }] });
    expect(visualPlaceholders(reply)).toBe('## Volume\n\n[FloFi showed a bar: Pool volume]\n\nWhich one should I research?\n\n[FloFi offered: Research A | Research B]');
    const restored = withoutActionBlocks(reply);
    expect(restored).toContain('"type":"bar"');
    expect(restored).not.toContain('"type":"actions"');
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: what FloFi\'s own portfolio cards add', () => {
  const total = { type: 'card', language: 'EN', title: 'Your portfolio', badge: { tone: 'partial', text: 'Partial' }, items: [{ label: 'Total value (partial)', value: 162, format: 'usd', exact: true }] };
  const bars = { type: 'bar', title: 'Your assets by network', format: 'percent', items: [{ label: 'Base', value: 69.1, network: 'base' }] };
  it('reads the label of a total, a figure to the cent and a network\'s mark, each optional: a card stored before them reads as it did', () => {
    expect(parseVisual(JSON.stringify(total))).toEqual(total);
    expect(parseVisual(JSON.stringify(bars))).toEqual(bars);
    const old = { type: 'card', title: 'SOL', items: [{ label: 'Price', value: 200, format: 'usd' }] };
    expect(parseVisual(JSON.stringify(old))).toEqual(old);
  });
  it('refuses any other label or mark', () => {
    for (const bad of [{ ...total, badge: { tone: 'safe', text: 'Safe' } }, { ...total, badge: { tone: 'complete' } }, { ...total, badge: 'Complete' }, { ...total, language: 'FR' }, { ...total, items: [{ ...total.items[0], exact: 1 }] }]) expect(parseVisual(JSON.stringify(bad)), JSON.stringify(bad)).toBeNull();
  });
  it('a model\'s block never says that a total is complete, nor that a figure is exact', () => {
    const shown = groundedVisuals(block({ ...total, badge: { tone: 'complete', text: 'Complete' } }), [162]);
    expect(shown).toContain('"value":162');
    expect(shown).not.toMatch(/badge|Complete|exact|language/);
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: rates and days', () => {
  const rates = yieldFigures({ markets: [{ apyPercent: '0.85', sizeUsd: '12500000', apyBasePercent: null }] });
  it('a rate FloFi read as a percentage grounds itself and never a hundred times more', () => {
    expect(figureGrounded(0.85, rates, true)).toBe(true); for (const wrong of [85, 8.5, 0.0085]) expect(figureGrounded(wrong, rates, true), String(wrong)).toBe(false);
    // A size is an amount: it grounds no percentage. A plain fraction, as every other tool states one, still reads as before.
    expect(figureGrounded(12_500_000, rates)).toBe(true); expect(figureGrounded(12_500_000, rates, true)).toBe(false); expect(figureGrounded(38.2, [0.382], true)).toBe(true);
    const card = (value: number) => block({ type: 'card', title: 'USDC', items: [{ label: 'APY', value, format: 'percent' }] }); expect(groundedVisuals(card(0.85), rates)).toContain('0.85'); expect(groundedVisuals(card(85), rates)).toBe('');
  });
  it.each([['USDC pays 8.5 APY on Aave.', 8.5], ['an APY of 8.5 on Aave', 8.5], ['APY: 8,5', 8.5], ['pays 850 basis points', 8.5], ['paga 850 pontos-base', 8.5], ['850 bps', 8.5], ['It pays eight percent.', 8], ['rende oito por cento', 8], ['1.2 points more', 1.2], ['the difference is 3 points', 3]] as const)('"%s" states a rate, whatever sign it lacks', (text, percent) => {
    expect(percentagesIn(text)).toEqual([{ percent }]); expect(percentagesGrounded(text, rates)).toBe(false); expect(percentagesGrounded(text, [{ percent }])).toBe(true);
  });
  it('and one written in several words is a rate nobody can check', () => { for (const text of ['pays eight and a half percent', 'rende oito vírgula cinco por cento']) expect(percentagesGrounded(text, [{ percent: 8.5 }, { percent: 5 }]), text).toBe(false); });
  it('a period, a count or a list of points is none', () => { for (const text of ['the APY over 30 days', 'the APY of 3 markets', 'two points to weigh', 'APY in the last 7 days', 'Aave V3 on Base']) expect(percentagesIn(text), text).toEqual([]); });
  it('a yearly amount has to be one somebody gave', () => {
    for (const text of ['About $85 a year on 1,000 USDC.', 'That is 85 USDC per year.', 'Cerca de US$ 85 por ano.', 'It earns $7 monthly.']) expect(yieldProseGrounded(text, [], [1000, { amount: 12_500_000 }]), text).toBe(false);
    expect(yieldProseGrounded('You asked for $85 a year.', [], [85])).toBe(true); expect(yieldProseGrounded('The market holds $12.5M. Rates change every day.', [], [])).toBe(true);
  });
  it('a turn that read nothing states no protocol\'s rate, and keeps the rest of what it said', () => {
    const names = (sentence: string) => /aave|kamino/i.test(sentence), kept = (text: string, known: readonly number[] = []) => withoutUnreadRates(text, known, names);
    expect(kept('USDC pays 8.5% on Aave now.')).toBe(''); expect(kept('Aave is a lending protocol. USDC pays 8.5% on Aave now. Rates change.')).toBe('Aave is a lending protocol. Rates change.'); expect(kept('A Aave paga 8,5% em USDC. Quer ver as taxas?')).toBe('Quer ver as taxas?'); expect(kept('- Aave: 5% APY\n- Kamino: ask me to read it')).toBe('- Kamino: ask me to read it');
    for (const text of ['If Aave pays 5% a year, $100 becomes $105.', 'On Aave the rate rises fast above 90% utilization.', 'Aave sends 10% of the interest to its treasury.', 'A stablecoin at 5% APY doubles in 14 years.', 'For example, Aave pays 5% APY.']) expect(kept(text), text).toBe(text); expect(kept('Kamino pays 4.7% now.', [4.7])).toBe('Kamino pays 4.7% now.');
  });
  it('a sentence with a rate FloFi did not read is not grounded', () => { expect(percentagesIn('pays 4.12% and 5,1%')).toEqual([{ percent: 4.12 }, { percent: 5.1 }]); expect(percentagesGrounded('It pays 0.85% now.', rates)).toBe(true); expect(percentagesGrounded('It pays 85% now.', rates)).toBe(false); expect(percentagesGrounded('Rates change.', rates)).toBe(true); });
  it('a line keeps its days only when every point has one and they increase', () => {
    const line = (days: readonly (number | undefined)[]) => parseVisual(JSON.stringify({ type: 'line', title: 'APY', format: 'percent', points: days.map((day, index) => ({ label: `d${index}`, value: index + 1, ...day === undefined ? {} : { day } })) }));
    expect(line([0, 1, 5])).toMatchObject({ points: [{ day: 0 }, { day: 1 }, { day: 5 }] }); expect(line([undefined, undefined])).not.toBeNull(); for (const bad of [[0, undefined], [0, 0], [3, 1], [0, 1.5], [0, 401], [-1, 2]]) expect(line(bad), JSON.stringify(bad)).toBeNull();
    // A model's own line has no days: only FloFi knows which ones it read.
    expect(groundedVisuals(block({ type: 'line', title: 'APY', format: 'percent', points: [{ label: 'a', value: 1, day: 0 }, { label: 'b', value: 2, day: 9 }] }), [1, 2])).not.toContain('"day"');
  });
});
