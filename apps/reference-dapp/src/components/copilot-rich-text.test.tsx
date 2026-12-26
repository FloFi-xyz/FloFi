// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: an AI reply rendered as rich text. Markdown becomes React elements (never an HTML string), only FloFi pages
 * are links, and FloFi's checked visual blocks are drawn; FloFi's own messages stay plain text.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatFigure, internalPath, markdownBlocks, RichReply } from './copilot-rich-text';
import { CopilotMessage } from './copilot-ai';
import { markdownText } from '../domain/market-intelligence-chat';
import { portfolioReportText } from '../domain/portfolio-chat';
import { fixtureSnapshot, partialFixture } from '../test-utils/portfolio-snapshot-fixture';
import { backtestFixture, fixtureDesk } from '../test-utils/backtest-fixture';

const html = (text: string, busy = false, actions = true) => renderToStaticMarkup(createElement(RichReply, { text, busy, ...actions ? { onAction: () => undefined } : {} }));
const SOL_MINT = 'So11111111111111111111111111111111111111112', OTHER = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const block = (value: unknown) => `\`\`\`flofi\n${JSON.stringify(value)}\n\`\`\``;

describe('BUILD-FLOFI-COPILOT-PRESENTATION-001: rich AI replies', () => {
  it('links only the fixed provider credit for market and portfolio sources in both languages', () => {
    for (const source of ['Source: GeckoTerminal via CoinGecko', 'Fonte: API da CoinGecko', 'PnL: CoinGecko', '- Source: CoinGecko onchain data', 'Fonte: dados onchain da CoinGecko', 'Preços: preços de referência onchain da CoinGecko']) {
      const out = html(source + ' [site](https://example.org)');
      expect(out).toContain('href="https://www.coingecko.com/en/api"');
      expect(out).not.toContain('example.org');
    }
    const plain = renderToStaticMarkup(createElement(CopilotMessage, { text: '**token**\nPrices: CoinGecko onchain reference prices',
      disabled: false, onPick: () => undefined }));
    expect(plain).toContain('**token**');
    expect(plain).toContain('href="https://www.coingecko.com/en/api"');
    expect(html('Source: Chainlink')).not.toContain('href=');
  });
  it('renders Markdown without showing its syntax: headings, emphasis, lists, tables, separators, code and quotes', () => {
    const out = html([
      '## Market today', '', 'The **highest** pool volume is *in a sample*, ~~not~~ the whole market. Use `screen`.', '',
      '1. First', '2. Second', '   - nested', '', '- one', '- two', '', '| Token | Volume |', '|:--|--:|', '| BONK | $4.5M |', '', '---', '', '> CoinGecko data', '',
      '```ts', 'const a = 1;', '```',
    ].join('\n'));
    expect(out).toMatch(/<h4[^>]*>Market today<\/h4>/);
    expect(out).toContain('<strong>highest</strong>');
    expect(out).toContain('<em>in a sample</em>');
    expect(out).toContain('<s>not</s>');
    expect(out).toMatch(/<code[^>]*>screen<\/code>/);
    expect(out).toMatch(/<ol[^>]*start="1"[^>]*><li>First<\/li><li>Second<ul[^>]*><li>nested<\/li><\/ul><\/li><\/ol>/);
    expect(out).toMatch(/<ul[^>]*><li>one<\/li><li>two<\/li><\/ul>/);
    expect(out).toMatch(/<th scope="col" style="text-align:left">Token<\/th><th scope="col" style="text-align:right">Volume<\/th>/);
    expect(out).toContain('<td style="text-align:left">BONK</td>');
    expect(out).toMatch(/<hr/);
    expect(out).toMatch(/<blockquote[^>]*>CoinGecko data<\/blockquote>/);
    expect(out).toMatch(/<pre[^>]*><code>const a = 1;<\/code><\/pre>/);
    expect(out).not.toMatch(/\*\*|##|\|:--|```/);
  });

  it('opens the page of a document FloFi cites, and only on a publisher\'s own address', () => {
    expect(html('Sources:\n\n1. [Gas and fees](https://ethereum.org/developers/docs/gas/) (Base fee), ethereum.org, checked 2026-12-26')).toContain('<a class="');
    expect(html('1. [Gas and fees](https://ethereum.org/developers/docs/gas/)')).toMatch(/<ol[^>]*><li[^>]*><a [^>]*href="https:\/\/ethereum\.org\/developers\/docs\/gas\/" target="_blank" rel="noopener noreferrer">Gas and fees<\/a>/);
    for (const url of ['https://ethereum.org.evil.example/x', 'https://github.com/evil/docs/blob/main/a.md', 'https://ethereum.org/x?to=evil']) expect(html(`[Gas](${url})`), url).not.toContain('<a');
  });
  it('links only FloFi pages; any other link is its words; markup the model writes is text, never HTML', () => {
    const out = html('See [Privacy Policy](/privacy), [the app](/app?x=1#y), [an API](/api/copilot/agent), [elsewhere](//evil.example/x) and [js](javascript:alert(1)).\n\n<script>alert(1)</script> <img src=x onerror=alert(1)>');
    expect(out).toMatch(/<a[^>]*href="\/privacy"[^>]*>Privacy Policy<\/a>/);
    // A query string or an API route is never a link: only FloFi's product pages are.
    expect(out).not.toContain('href="/app?x=1#y"');
    expect(out).not.toContain('href="/api');
    expect(out).not.toContain('evil.example');
    expect(out).not.toMatch(/href="javascript|href="\/\//);
    expect(out).not.toContain('<script>');
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;script&gt;');
    expect(internalPath('/privacy#privacy-10')).toBe(true);
    expect(internalPath('/app')).toBe(true);
    expect(internalPath('/api/copilot/agent')).toBe(false);
    expect(internalPath('//host')).toBe(false);
    expect(internalPath('https://flofi.xyz')).toBe(false);
  });

  it('draws FloFi\'s visual blocks in the chat\'s theme, with unavailable figures said, and drops a block that does not parse', () => {
    const out = html([
      block({ type: 'card', title: 'BONK', subtitle: 'Solana token', asset: { symbol: 'BONK' }, items: [{ label: 'Price', value: 0.00001234, format: 'usd', change: -2.5 },
        { label: 'Market cap', value: null, format: 'usd' }] }),
      block({ type: 'comparison', columns: [{ title: 'Kamino', protocol: 'Kamino Lend' }, { title: 'Jupiter', protocol: 'Jupiter Lend' }],
        rows: [{ label: 'Supply APR', format: 'percent', values: [5.25, null] }] }),
      block({ type: 'bar', title: 'Liquidity', format: 'usd', items: [{ label: 'A', value: 9_000_000 }, { label: 'B', value: 300_000 }] }),
      block({ type: 'line', title: 'Price', format: 'usd', points: [{ label: 'Mon', value: 1.1 }, { label: 'Tue', value: 1.21 }] }),
      block({ type: 'progress', label: 'Top 10 holders', value: 38.2, format: 'percent' }),
      block({ type: 'notice', tone: 'risk', title: 'Freeze authority', text: 'The issuer can **freeze** balances.' }),
      '```flofi\n{"type":"html","html":"<b>x</b>"}\n```',
    ].join('\n\n'));
    expect(out).toContain('data-visual="card"');
    expect(out).toContain('$0.00001234');
    expect(out).toContain('−2.5%');
    expect(out.match(/not available/g)).toHaveLength(2);
    expect(out).toContain('data-visual="comparison"');
    expect(out).toContain('5.25%');
    expect(out).toContain('src="/brand/site/protocol-jupiter.svg"');
    expect(out).toContain('data-visual="bar"');
    expect(out).toContain('$9M');
    expect(out).toMatch(/<svg[^>]*role="img"[^>]*aria-label="Price: Mon \$1\.10 → Tue \$1\.21; Low \$1\.10 · High \$1\.21"/);
    expect(out).toMatch(/role="progressbar"[^>]*aria-valuenow="38.2"/);
    expect(out).toMatch(/data-tone="risk" role="note"/);
    expect(out).toContain('<strong>freeze</strong>');
    expect(out).not.toContain('"type"');
    expect(out).not.toContain('&lt;b&gt;');
  });

  it('shows quick actions as the chat\'s answer buttons that send their own words, disabled while FloFi answers', () => {
    const actions = block({ type: 'actions', items: [{ label: 'Research BONK', kind: 'research' }, { label: 'Compare the top 3 by liquidity', kind: 'compare' }] });
    const idle = html(actions), busy = html(actions, true), older = html(actions, false, false);
    // An older message (or a streamed snapshot) offers none: an older button never answers a newer question.
    expect(older).not.toContain('data-visual="actions"');
    expect(idle).toMatch(/<div class="copilot-options" data-visual="actions" role="group" aria-label="Suggested actions">/);
    expect(idle).toMatch(/<button type="button" class="chat-action" data-variant="secondary" data-kind="research">Research BONK<\/button>/);
    expect(busy.match(/disabled=""/g)).toHaveLength(2);
  });

  it('formats figures compactly without changing them, in the interface language', () => {
    // A rate too small for two digits is not 0%, and the card says it as the list beside it does.
    expect([0.0012, 0.0049, 0.005, 0, -0.001].map(value => formatFigure(value, 'percent', undefined, 'EN'))).toEqual(['under 0.01%', 'under 0.01%', '0.01%', '0%', 'under 0.01%']); expect(formatFigure(0.0012, 'percent', undefined, 'PT')).toBe('menos de 0,01%');
    expect(formatFigure(4_512_345.67, 'usd', undefined, 'EN')).toBe('$4.51M');
    expect(formatFigure(1.2345, 'usd', undefined, 'EN')).toBe('$1.2345');
    expect(formatFigure(0.000012345, 'usd', undefined, 'EN')).toBe('$0.000012345');
    expect(formatFigure(0.0000123456789, 'usd', undefined, 'EN')).toBe('$0.0000123457');
    expect(formatFigure(12.3456, 'percent', undefined, 'PT')).toBe('12,35%');
    expect(formatFigure(1.5, 'token', 'SOL', 'EN')).toBe('1.5 SOL');
    expect(formatFigure(19901, 'number', undefined, 'EN')).toBe('19,901');
  });

  it('parses a streamed snapshot as it grows (an unfinished list or table is still text)', () => {
    expect(markdownBlocks('- one\n- tw')).toEqual([{ kind: 'list', ordered: false, start: 1, items: [{ text: 'one', children: [] }, { text: 'tw', children: [] }] }]);
    expect(markdownBlocks('| a | b |')).toEqual([{ kind: 'paragraph', lines: ['| a | b |'] }]);
  });

  it('renders the agent\'s reply as rich text and FloFi\'s own deterministic message as plain text, as before', () => {
    const agent = renderToStaticMarkup(createElement(CopilotMessage, { text: '**Bold** reply', rich: true, disabled: false, onPick: () => undefined }));
    const flofi = renderToStaticMarkup(createElement(CopilotMessage, { text: 'Pool **name** as written', disabled: false, onPick: () => undefined }));
    expect(agent).toContain('<strong>Bold</strong>');
    expect(flofi).toBe('<p>Pool **name** as written</p>');
  });

  it('never offers a label the chat\'s own answer reading would take as an answer, an Execute or an Undo (the server checks the plainest ones)', () => {
    const offered = html(block({ type: 'actions', items: [{ label: 'Review it' }, { label: 'Research BONK' }] }));
    expect(offered).toContain('>Research BONK</button>');
    // "Review it" starts a review (no authorization) and stays; a label the lifecycle reads as Execute is not drawn.
    expect(offered).toContain('>Review it</button>');
    const parsed = html('```flofi\n{"type":"actions","items":[{"label":"Execute my workflow"}]}\n```');
    expect(parsed).not.toContain('Execute my workflow');
  });

  it('shows a reviewed logo only for FloFi\'s own token by its exact mint; a symbol alone or another mint gets a monogram', () => {
    const out = html(block({ type: 'comparison', columns: [{ title: 'SOL', asset: { symbol: 'SOL', mint: SOL_MINT } }, { title: 'Fake SOL', asset: { symbol: 'SOL', mint: OTHER } },
      { title: 'USDC', asset: { symbol: 'USDC' } }], rows: [{ label: 'Price', format: 'usd', values: [1, 2, 3] }] }));
    expect(out.match(/data-mark="image"/g) ?? []).toHaveLength(1);
    expect(out.match(/data-mark="monogram"/g) ?? []).toHaveLength(2);
  });

  it('draws only the server\'s own fence spelling as a block; any other spelling is plain code', () => {
    const out = html('```FLOFI\n{"type":"notice","tone":"info","text":"x"}\n```');
    expect(out).not.toContain('data-visual');
    expect(out).toMatch(/<pre[^>]*><code>\{&quot;type&quot;/);
  });
});

describe('BUILD-FLOFI-UX-AUTOMATION-001: escaped text stays text', () => {
  it('writes a backslash-escaped Markdown character as itself, and an escaped bar inside a table cell is the cell\'s text', () => {
    const out = html(['A \\*not emphasis\\* and \\[not a link\\](/privacy) and \\`not code\\`', '', '| Token | Pool |', '|:--|:--|', '| A\\|B | x · y |'].join('\n'));
    expect(out).toContain('A *not emphasis* and [not a link](/privacy) and `not code`');
    expect(out).not.toMatch(/<em>|<a |<code/);
    expect(out).toMatch(/<td[^>]*>A\|B<\/td><td[^>]*>x · y<\/td>/);
  });
  it('a provider\'s name escaped by FloFi (markdownText) renders exactly as written, never as formatting, a link, a column or a visual block', () => {
    const name = 'Evil | **Bold** [click](/privacy) `x` _y_ ~~z~~ ```flofi';
    const out = html(`| Token |\n|:--|\n| ${markdownText(name)} |\n\n${markdownText(name)}`);
    expect(out).not.toMatch(/<strong>|<em>|<s>|<a |<code|data-visual/);
    expect(out.split(name.replace(/&/g, '&amp;')).length).toBe(3);
  });
});

describe('BUILD-FLOFI-UX-AUTOMATION-001: tables are navigable', () => {
  it('a table with an empty first header labels its rows (row headers), and a wide table scrolls in a focusable region', () => {
    const out = html(['|  | 1. A | 2. B |', '|:--|--:|--:|', '| Price | $1 | $2 |', '| FDV | $3 | $4 |'].join('\n'));
    expect(out).toMatch(/<div[^>]*role="region"[^>]*aria-label="Table"[^>]*tabindex="0"|<div[^>]*tabindex="0"[^>]*role="region"/);
    expect(out).toMatch(/<th scope="col"[^>]*><span class="sr-only">Figure<\/span><\/th>/);
    expect(out).toMatch(/<th scope="row"[^>]*>Price<\/th><td[^>]*>\$1<\/td>/);
    // A table whose first header names a column keeps data cells.
    expect(html('| Token | Volume |\n|:--|--:|\n| BONK | $1 |')).toMatch(/<td[^>]*>BONK<\/td>/);
  });
});

describe('BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: a backtest, drawn', () => {
  it('writes every figure of a card and of a comparison as it was worked out: to the cent, never compact, and an amount with all of its digits', async () => {
    const desk = fixtureDesk(), tool = backtestFixture('WEB'), run = async (args: unknown) => html((await tool.run('backtest_recurring_buy', JSON.stringify(args), { language: 'EN', desk })).backtest!.text);
    const one = await run({ asset: 'ETH', amount: '1500', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: '09:00', days: 90 }); expect(one).toContain('$19,500.00'); expect(one).toContain('Before costs'); expect(one).toMatch(/data-visual="card" aria-label="Scenario A: 1,500 USDC into ETH"/); expect(one).not.toMatch(/\$[\d.]+K/);
    const two = await run({ from: 'A', frequency: 'BIWEEKLY', keep: 'SAME_TOTAL' }); expect(two).toMatch(/data-visual="comparison"/); expect(two).toContain('$2,785.71</td>'); expect(two).toContain('2,785.714285 USDC'); expect(two.match(/\$19,500\.00/g)!.length).toBeGreaterThanOrEqual(2); expect(two).not.toMatch(/\$[\d.]+K|flofi\n\{|&quot;type&quot;/);
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: the person\'s own portfolio, drawn', () => {
  const report = (partial = false) => portfolioReportText({ ask: 'OVERVIEW' }, { snapshot: partial ? partialFixture() : fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }, 'EN', 'WEB');
  it('writes every figure to the cent, never compact, with whether it is whole inside the card and in words', () => {
    const out = html(report());
    for (const figure of ['$7,162.00', '$2,162.00', '$5,000.00', '$1,500.00', '$5,662.00']) expect(out).toContain(figure);
    expect(out).not.toMatch(/\$7\.\d+K/);
    expect(out).toMatch(/<section role="group"[^>]*data-visual="card" aria-label="Your portfolio">.*?data-tone="complete">Complete<\/span>/);
    expect(html(report(true))).toMatch(/data-tone="partial">Partial<\/span>/);
    expect(html(report(true))).toContain('not available');
  });
  it('draws a network with its own mark beside its name, and leaves no block unread', () => {
    const out = html(report());
    expect(out).toMatch(/data-visual="bar" aria-label="Your assets by network"/);
    expect(out).toContain('71.4%');
    expect(out).not.toContain('flofi\n{');
    expect(out).not.toContain('&quot;type&quot;');
  });
  it('a Portuguese answer keeps Portuguese figures and words in its cards, under an English interface', () => {
    const pt = html(portfolioReportText({ ask: 'TOTAL' }, { snapshot: partialFixture(), omittedWallets: 0, bitcoin: 'NONE' }, 'PT', 'WEB')).replace(/\u00a0/g, ' ');
    expect(pt).toMatch(/data-visual="card" aria-label="Seu portfólio">.*?Parcial.*?R?US\$ 162,00/);
    expect(pt).toContain('69,1%');
    expect(pt).toContain('não disponível');
    expect(pt).not.toMatch(/\$162\.00|not available/);
  });
  it('a card without the new parts is drawn as before', () => {
    const out = html(block({ type: 'card', title: 'SOL', items: [{ label: 'Volume', value: 4_500_000, format: 'usd' }] }));
    expect(out).toContain('$4.5M');
    expect(out).not.toContain('data-tone');
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: a rate history, drawn', () => {
  const line = (points: readonly { readonly label: string; readonly value: number; readonly day?: number }[]) => html(block({ type: 'line', title: 'APY of USDC', format: 'percent', points }));
  const path = (out: string) => /<path[^>]* d="([^"]+)"/.exec(out)![1]!;
  it('places each reading on its own day and leaves the missing days open', () => {
    const joined = path(line([{ label: 'Dec 1', value: 4, day: 0 }, { label: 'Dec 2', value: 5, day: 1 }, { label: 'Dec 3', value: 4, day: 2 }])); expect(joined.match(/M/g)).toHaveLength(1);
    const open = path(line([{ label: 'Dec 1', value: 4, day: 0 }, { label: 'Dec 2', value: 5, day: 1 }, { label: 'Dec 9', value: 4, day: 8 }, { label: 'Dec 10', value: 4, day: 9 }])); expect(open.match(/M/g)).toHaveLength(2); expect(open).toContain('M266.67,'); expect(open).toContain('L33.33,');
  });
  it('a reading alone between two gaps is still seen', () => { expect(path(line([{ label: 'a', value: 4, day: 0 }, { label: 'b', value: 5, day: 4 }, { label: 'c', value: 4, day: 9 }])).match(/h0\.01/g)).toHaveLength(3); });
  it('a line without days is drawn as before, and any line says its ends in words', () => { const out = line([{ label: 'Dec 1', value: 4 }, { label: 'Dec 9', value: 5 }]); expect(path(out).match(/M/g)).toHaveLength(1); expect(out).toContain('Dec 1'); expect(out).toContain('Dec 9'); expect(out).toMatch(/aria-label="[^"]*APY of USDC/); });
  it('credits DefiLlama with one fixed link, only on FloFi\'s own credit line', () => { for (const text of ['Rates.\n\nSource: DefiLlama', 'Taxas.\n\nFonte: DefiLlama']) expect(html(text)).toMatch(/<a [^>]*href="https:\/\/defillama\.com[^"]*"/); expect(html('See [DefiLlama](https://evil.example)')).not.toContain('href="https://evil'); });
});
