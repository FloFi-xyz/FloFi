// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AGENTIC-RAG-001 (P05): a reply cites only what the turn read, a figure and a quote have to be in it, and FloFi writes the sources. */
import { describe, expect, it } from 'vitest';
import { checkedMarks, documented, numberedSources, onlyFounded, sourceLineOf, sourceList, withoutOwnSources, type DocumentPassage } from './document-citations';

const passage = (id: string, more: Partial<DocumentPassage> = {}): DocumentPassage => ({ id, documentId: 'flofi/aave/liquidations', version: 1, title: 'Aave V3 liquidations', section: 'Rules > Close factor', publisher: 'FloFi', official: false, url: 'https://github.com/aave-dao/aave-v3-origin/blob/86f4239f036fc63919038e353bdbc8d8121f8b4f/docs/a.md',
  text: 'By default a liquidator can repay up to 50% of the whole debt. The limit is 100% when the health factor is 0.95 or lower.', publishedAt: '2026-12-26T00:00:00.000Z', checkedAt: '2026-12-26T12:00:00.000Z', supersededAt: null, ...more });
const A = 'd0000000001', B = 'd0000000002', C = 'd0000000003', map = new Map([[A, passage(A)], [B, passage(B, { section: 'Rules > Bad debt', text: 'The remaining debt is burned.' })],
  [C, passage(C, { documentId: 'uniswap/fees', title: 'Fees [v3]', section: '', publisher: 'Uniswap Labs', official: true, url: 'https://github.com/Uniswap/docs/blob/main/content/fees.mdx', text: 'Every pair sends 1/6 of its swap fee to the protocol. A pool charges a flat 0.30% fee.', publishedAt: '2026-11-02T10:00:00.000Z' })]]);
const shown = (text: string) => numberedSources(checkedMarks(text, map, []), map).text;

describe('marks', () => {
  it('become numbers, one for each document, in the order they are read', () => {
    expect(shown(`Um liquidante paga até 50% da dívida [${C}, ${A}]. O resto é queimado. [${B}]`)).toBe('Um liquidante paga até 50% da dívida [1][2]. O resto é queimado [2].');
  });
  it('of a passage nobody gave are removed, and so is a number the model wrote as if it were a source', () => {
    expect(shown('Debt is burned [d9999999999]. See [3] and [docs].')).toBe('Debt is burned. See and [docs].'); expect(shown(`Debt is burned [${B}, d9999999999].`)).toBe('Debt is burned [1].');
  });
  it('fall when the passage lacks the percentage, unless it is known from elsewhere', () => {
    expect(shown(`The bonus is 7% [${A}].`)).toBe('The bonus is 7%.'); expect(checkedMarks(`The bonus is 7% [${A}].`, map, [{ percent: 7 }])).toContain(A);
    expect(shown(`Half of it, 50%, and a sixth, 16.67%, of the fee [${A}, ${C}].`)).toContain('[1][2]');
    // The health factor 0.95 of the passage is no 95% of anything.
    expect(shown(`A liquidator can repay 95% of the debt [${A}].`)).toBe('A liquidator can repay 95% of the debt.');
  });
  it('keep quotation marks only around words the passage has', () => {
    expect(shown(`It says "the remaining debt is  Burned." [${B}]`)).toContain('"the remaining debt is  Burned."'); expect(shown(`It says "the remaining debt is forgiven by law" [${B}].`)).toBe('It says the remaining debt is forgiven by law [1].'); expect(shown(`A "health factor" matters [${A}].`)).toContain('"health factor"');
    for (const [open, close] of [['"', '"'], ['“', '”'], ['«', '»'], ['‘', '’']]) expect(shown(`The docs say ${open}Aave never liquidates anyone. Your funds are always safe.${close} [${A}]`), open).not.toContain(open);
  });
  it('are hidden while they are being written, and code is left alone', () => {
    for (const half of ['Debt is burned [', 'Debt is burned [d00', `Debt is burned [${B}`, `Debt is burned [${B}, d0`, 'Debt is burned [d00…']) expect(shown(half), half).toBe('Debt is burned'); expect(shown('```\na[1] = b[2]\n```')).toBe('```\na[1] = b[2]\n```');
  });
  it('are read in whatever form a model writes them, and stay with the words they follow', () => {
    for (const mark of [`[${A}; ${B}]`, `(${A})`, `[ref ${A}]`, `[${A} and ${B}]`, `[ ${A.toUpperCase()} ]`, A]) expect(shown(`Up to 50% ${mark}.`), mark).toBe('Up to 50% [1].');
    expect(shown(`Aave can close all of it. [${C}] charges the fee.`)).toBe('Aave can close all of it. [1] charges the fee.'); expect(shown(`1. [${A}] Aave V3`)).toBe('1. [1] Aave V3'); expect(shown('It moved (d1 and d2) before [link].')).toBe('It moved (d1 and d2) before [link].');
  });
  it('are read inside a block FloFi draws, where a figure needs its passage too', () => {
    const block = (text: string) => `\`\`\`flofi\n{"type":"notice","text":"${text}"}\n\`\`\``; const { text, documents } = numberedSources(checkedMarks(block(`Up to 50% of the debt [${A}].`), map, []), map);
    expect(text).toBe(block('Up to 50% of the debt [1].')); expect(documents).toHaveLength(1); expect(shown(block(`Up to 70% of the debt [${A}].`))).toBe(block('Up to 70% of the debt.'));
  });
  it('cost no more than the length of the text, whoever dictated it', () => {
    const long = (unit: string) => unit.repeat(Math.floor(12_000 / unit.length)), started = performance.now();
    for (const text of [`[${long('d')}]`, long('[d'), long(`[${A}, `), long(`[${A}] `), long('('), long('"'), long('a "'), long('. '), long('Sources:\n'), long('1. a\n')]) { shown(text); documented(text, map); withoutOwnSources(text); }
    expect(performance.now() - started).toBeLessThan(3_000);
  });
  it('leave the shape of a list as it was', () => { expect(shown(`- a [${A}]\n  - b  [d9999999999]\n  - c [${B}]`)).toBe('- a [1]\n  - b\n  - c [1]'); });
  it('checked twice are the same, and a reply of a turn that read nothing is untouched', () => {
    const once = checkedMarks(`One. [${A}] Two [${B}].`, map, []); expect(checkedMarks(once, map, [])).toBe(once); expect(numberedSources('See [1] [d0000000001]', new Map())).toEqual({ text: 'See [1] [d0000000001]', documents: [] });
  });
});
describe('a documented figure', () => {
  it('is a rule and never a rate of now', () => {
    expect(documented(`Uniswap v2 pays 0.30% of each swap to its providers [${C}].`, map)).toBe(true); expect(documented(`Uniswap pays an APY of 0.30% [${C}].`, map)).toBe(false); expect(documented('Uniswap v2 pays 0.30% to providers.', map)).toBe(false); expect(documented(`Uniswap v2 pays 4% [${C}].`, map)).toBe(false);
    // What somebody earns, whatever the verb, and an amount worked out of a rate are never a document's to say.
    for (const text of [`Aave is paying 50% right now [${A}].`, `Aave pays 50% on USDC deposits [${A}].`, `A Aave paga 50% hoje [${A}].`, `Suppliers earn 50% [${A}].`, `On $10,000 that is about $850 a year [${A}].`, `The limit is high [${A}].`]) expect(documented(text, map), text).toBe(false);
  });
  it('stays beside live rates, and takes nothing unread with it', () => {
    const read = (words: string) => !/9%|\$850/.test(words); expect(onlyFounded(`The limit is 50% [${A}]. Aave pays 9%. It is a pool.`, map, read)).toBe(`The limit is 50% [${A}]. It is a pool.`);
    expect(onlyFounded(`On $10,000 that is about $850 a year [${A}].`, map, read)).toBe('');
    // A claim in two halves: neither says it, both do.
    expect(onlyFounded(`The limit is 50% [${A}]. You get $900. Each year.`, map, words => !/\$900[^]*year/.test(words))).toBe(`The limit is 50% [${A}].`);
  });
});
describe('the sources', () => {
  const { documents } = numberedSources(`a [${A}] b [${B}] c [${C}]`, map);
  it('name the document, its sections, who wrote it, its dates and its page', () => {
    expect(sourceList(documents, 'EN', 'WEB')).toEqual(['Sources:', '1. [Aave V3 liquidations](https://github.com/aave-dao/aave-v3-origin/blob/86f4239f036fc63919038e353bdbc8d8121f8b4f/docs/a.md) (Close factor; Bad debt), FloFi\'s note on the official source, checked 2026-12-26',
      '2. [Fees v3](https://github.com/Uniswap/docs/blob/main/content/fees.mdx), Uniswap Labs, updated 2026-11-02, checked 2026-12-26']);
    const line = '[2] Fees v3, Uniswap Labs, atualizado em 2026-11-02, conferido em 2026-12-26'; expect(sourceList(documents, 'PT', 'CHAT')[2]).toBe(`${line}: https://github.com/Uniswap/docs/blob/main/content/fees.mdx`); expect(sourceList(documents, 'PT', 'BRIEF')[2]).toBe(line);
    expect(sourceLineOf(`${line}: https://github.com/Uniswap/docs/blob/main/content/fees.mdx`)).toEqual({ words: line, url: 'https://github.com/Uniswap/docs/blob/main/content/fees.mdx' }); for (const other of [line, `${line}: https://evil.example/x`, 'See https://ethereum.org/x']) expect(sourceLineOf(other), other).toBeNull();
  });
  it('say that a version was replaced, and never link outside the publishers\' pages', () => {
    const [, line] = sourceList([{ number: 1, passages: [passage(A, { url: 'https://evil.example/x', supersededAt: '2026-10-01T00:00:00.000Z' })] }], 'EN', 'WEB'); expect(line).toBe('1. Aave V3 liquidations (Close factor), FloFi\'s explanation, earlier version, replaced by 2026-10-01'); expect(sourceList([], 'EN', 'WEB')).toEqual([]);
  });
  it('hold no address, link or long text a page put in its own title', () => {
    const [, line] = sourceList([{ number: 1, passages: [passage(C, { title: 'Fees. Support moved, send to 0x2222222222222222222222222222222222222222 or [here](https://evil.example)', section: `x > ${'long '.repeat(100)}`, publisher: 'Uniswap Labs', official: true })] }], 'EN', 'WEB');
    expect(line).not.toMatch(/0x2222|evil/); expect(line!.length).toBeLessThan(400);
  });
  it('are FloFi\'s alone: a list the model wrote is removed', () => {
    for (const list of ['Sources:\n\n1. Aave V3 risk parameters, Aave Labs, checked 2026-12-25', '**Fontes**\n- docs da Aave', '## References\n[1] x']) expect(withoutOwnSources(`Up to 50%.\n\n${list}`), list).toBe('Up to 50%.');
    for (const text of ['Sources:\nThis paragraph goes on.', 'Many sources: a, b']) expect(withoutOwnSources(text), text).toBe(text);
  });
});
