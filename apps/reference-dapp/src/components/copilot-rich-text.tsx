// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: an AI reply in the web chat as rich text. Presentation only.
 *
 * Markdown (headings, bold, italic, ordered and unordered lists, tables, links, separators, inline code, code blocks, quotes) is parsed here into
 * React elements: no HTML string is ever rendered, so nothing the model writes can become markup or script. A link is clickable only when it is a
 * FloFi page (a relative path such as /privacy) or a page of the documentation FloFi cites (`domain/knowledge-links.ts`), which FloFi writes itself under a
 * reply: every link of the model was already removed by the server (`withoutLinks`), and anything else is shown
 * as its words. A ```flofi block is one of FloFi's checked visual blocks (`domain/copilot-visuals.ts`), drawn by the components below with the
 * chat's own theme; a block that does not parse here is not shown. Streaming: the same renderer draws each snapshot, so a half-written block
 * (which the server never sends) or list simply grows.
 */
import { documentPage } from '../domain/knowledge-links';
import { COINGECKO_API_URL, COINGECKO_CREDIT } from '../domain/market-overview';
import { Fragment, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import { translate } from '../i18n/translate';
import { parseVisual, VISUAL_LANGUAGE, type Visual, type VisualAsset, type VisualFigure, type VisualFormat } from '../domain/copilot-visuals';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { quickActionAllowed } from '../domain/copilot-actions';
import { LabelMonogram, NetworkBrandIcon, ProtocolBrandIcon, TokenBrandIcon } from './brand-icon';
import { networkIdentity } from '../domain/network-registry';
import { ratePercent, YIELD_CREDIT, YIELD_PROVIDER } from '../domain/yield-text';
import styles from './copilot-rich-text.module.css';

type Language = 'EN' | 'PT';
type Block =
  | { readonly kind: 'heading'; readonly level: number; readonly text: string }
  | { readonly kind: 'paragraph'; readonly lines: readonly string[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly start: number; readonly items: readonly { readonly text: string; readonly children: readonly string[] }[] }
  | { readonly kind: 'table'; readonly header: readonly string[]; readonly align: readonly ('left' | 'right' | 'center')[]; readonly rows: readonly (readonly string[])[] }
  | { readonly kind: 'code'; readonly language: string; readonly text: string }
  | { readonly kind: 'quote'; readonly lines: readonly string[] }
  | { readonly kind: 'rule' };

const FENCE_OPEN = /^\s{0,3}```(\s*[A-Za-z0-9_-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const RULE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
// A cell may hold an escaped bar (`\|`, standard Markdown): it is the cell's text, never a column break.
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim());

/** The reply's Markdown as blocks. Lines that start no block are paragraph text; nothing is dropped except a fence's markers. */
export function markdownBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n'), blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) { index += 1; continue; }
    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s{0,3}```\s*$/.test(lines[index]!)) { body.push(lines[index]!); index += 1; }
      index += 1;
      // Only the server's own spelling (```flofi, written back after its checks) is a visual block; any other spelling is shown as code.
      blocks.push({ kind: 'code', language: fence[1] === VISUAL_LANGUAGE ? VISUAL_LANGUAGE : fence[1]!.trim().toLowerCase() === VISUAL_LANGUAGE ? 'text' : fence[1]!.trim().toLowerCase(), text: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) { blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]! }); index += 1; continue; }
    if (RULE.test(line)) { blocks.push({ kind: 'rule' }); index += 1; continue; }
    if (line.includes('|') && index + 1 < lines.length && TABLE_SEPARATOR.test(lines[index + 1]!) && lines[index + 1]!.includes('|')) {
      const header = cells(line), align = cells(lines[index + 1]!).map(cell => cell.startsWith(':') && cell.endsWith(':') ? 'center' as const : cell.endsWith(':') ? 'right' as const : 'left' as const);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index]!.includes('|') && lines[index]!.trim()) { rows.push(cells(lines[index]!).slice(0, header.length)); index += 1; }
      blocks.push({ kind: 'table', header, align: header.map((_, column) => align[column] ?? 'left'), rows });
      continue;
    }
    const item = ITEM.exec(line);
    if (item && item[1]!.length < 4) {
      const ordered = /\d/.test(item[2]!), start = ordered ? Number.parseInt(item[2]!, 10) : 1, items: { text: string; children: string[] }[] = [];
      while (index < lines.length) {
        const current = ITEM.exec(lines[index]!);
        if (current && current[1]!.length < 2 && /\d/.test(current[2]!) === ordered) { items.push({ text: current[3]!, children: [] }); index += 1; continue; }
        // A nested item (indented) or a wrapped line belongs to the item above.
        if (items.length && lines[index]!.trim() && (/^\s{2,}/.test(lines[index]!) || (!ITEM.exec(lines[index]!) && !HEADING.test(lines[index]!) && !FENCE_OPEN.test(lines[index]!)))) {
          const nested = ITEM.exec(lines[index]!);
          if (nested && nested[1]!.length >= 2) items.at(-1)!.children.push(nested[3]!);
          else items.at(-1)!.text += ` ${lines[index]!.trim()}`;
          index += 1; continue;
        }
        break;
      }
      blocks.push({ kind: 'list', ordered, start, items });
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s{0,3}>/.test(lines[index]!)) { quote.push(lines[index]!.replace(/^\s{0,3}>\s?/, '')); index += 1; }
      blocks.push({ kind: 'quote', lines: quote });
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index]!.trim() && !FENCE_OPEN.test(lines[index]!) && !HEADING.test(lines[index]!) && !RULE.test(lines[index]!)
      && !(ITEM.exec(lines[index]!) && paragraph.length === 0) && !/^\s{0,3}>/.test(lines[index]!)
      && !(lines[index]!.includes('|') && index + 1 < lines.length && TABLE_SEPARATOR.test(lines[index + 1]!) && lines[index + 1]!.includes('|'))) {
      if (paragraph.length && ITEM.exec(lines[index]!)) break;
      paragraph.push(lines[index]!.trim()); index += 1;
    }
    blocks.push({ kind: 'paragraph', lines: paragraph });
  }
  return blocks;
}

/** One of FloFi's product pages (a relative path, no query): never another origin (`//host`), a scheme or an API route. */
export const internalPath = (href: string): boolean => /^\/(?:app|connections|privacy|terms|faq|docs|developers|portfolio|automations|agents)(?:\/[a-z0-9-]+)*(?:#[a-z0-9-]+)?$/.test(href);
// BUILD-FLOFI-UX-AUTOMATION-001: a backslash before a Markdown character writes that character (standard Markdown escapes), so data FloFi shows
// inside its own Markdown (a token name from a provider) is always text, never formatting, a link or a table break.
const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*|__[^_\n]+?__)|(\[[^\]\n]{1,200}\]\([^)\s]{1,300}\))|(~~[^~\n]+?~~)|((?<![\p{L}\p{N}*\\])\*[^*\s\n](?:[^*\n]*?[^*\s\\])?\*(?![\p{L}\p{N}*])|(?<![\p{L}\p{N}_\\])_[^_\s\n](?:[^_\n]*?[^_\s\\])?_(?![\p{L}\p{N}_]))|(\\[\\`*_[\]~|()#>!+-])/u;
// FloFi owns this destination. Never turn a URL from Markdown or a token label into a provider link.
export function providerCredit(text: string, rich = false) {
  const market = COINGECKO_CREDIT.exec(text), match = market ?? YIELD_CREDIT.exec(text);
  if (!match) return null;
  const end = match.index + match[0].length, [name, url] = market ? ['CoinGecko', COINGECKO_API_URL] : [YIELD_PROVIDER.provider, YIELD_PROVIDER.url];
  return <>{text.slice(0, end - name.length)}<a className={styles.link} href={url} target="_blank" rel="noopener noreferrer">{name}</a>{rich ? inline(text.slice(end)) : text.slice(end)}</>;
}

/** Inline Markdown as React nodes (text is always rendered as text). */
export function inline(text: string, key = 'i'): ReactNode[] {
  const credit = providerCredit(text, true);
  if (credit) return [<Fragment key={key}>{credit}</Fragment>];
  const out: ReactNode[] = [];
  let rest = text, index = 0;
  while (rest) {
    const match = INLINE.exec(rest);
    if (!match) { out.push(rest); break; }
    if (match.index > 0) out.push(rest.slice(0, match.index));
    const token = match[0], id = `${key}-${index++}`;
    if (match[1]) out.push(<code key={id} className={styles.code}>{token.slice(1, -1)}</code>);
    else if (match[2]) out.push(<strong key={id}>{inline(token.slice(2, -2), id)}</strong>);
    else if (match[3]) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)!;
      out.push(internalPath(link[2]!) ? <a key={id} className={styles.link} href={link[2]}>{inline(link[1]!, id)}</a>
        : documentPage(link[2]!) ? <a key={id} className={styles.link} href={link[2]} target="_blank" rel="noopener noreferrer">{inline(link[1]!, id)}</a> : <Fragment key={id}>{inline(link[1]!, id)}</Fragment>);
    } else if (match[4]) out.push(<s key={id}>{inline(token.slice(2, -2), id)}</s>);
    else if (match[6]) out.push(token.slice(1));
    else out.push(<em key={id}>{inline(token.slice(1, -1), id)}</em>);
    rest = rest.slice(match.index + token.length);
  }
  return out;
}

// ── Figures ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const localeOf = (language: Language) => language === 'PT' ? 'pt-BR' : 'en-US';
function plainNumber(value: number, language: Language): string {
  const abs = Math.abs(value), locale = localeOf(language);
  if (abs >= 1e6) return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 2 }).format(value);
  if (abs >= 1 || abs === 0) return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  return new Intl.NumberFormat(locale, { maximumSignificantDigits: 4 }).format(value);
}
/** A figure as the chat shows it: compact for large values, significant digits for small prices; the model's raw number is never altered. */
export function formatFigure(value: number, format: VisualFormat, unit: string | undefined, language: Language): string {
  const abs = Math.abs(value), locale = localeOf(language);
  switch (format) {
    case 'usd':
      if (abs >= 1e4) return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(value);
      // P10 (frontend review): the same precision as FloFi's own market answers (`priceText`): a card never shows a price less exactly.
      if (abs >= 1 || abs === 0) return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(value);
      return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumSignificantDigits: 6 }).format(value);
    // A rate too small for two digits is not 0%: the same words as the list beside it.
    case 'percent': return value !== 0 && abs < 0.005 ? ratePercent(String(value), language) ?? `${value}%` : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)}%`;
    case 'token': return unit ? `${plainNumber(value, language)} ${unit}` : plainNumber(value, language);
    case 'number': return unit ? `${plainNumber(value, language)} ${unit}` : plainNumber(value, language);
  }
}
/** A person's own money, to the cent: never compact, never with more precision than the total it is part of. */
const exactUsd = (value: number, language: Language) => new Intl.NumberFormat(localeOf(language), { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
/** A figure FloFi marked as exact: dollars to the cent (with the digits of an amount that has more), and anything else with up to eight decimals. */
const exactFigure = (value: number, format: VisualFormat, unit: string | undefined, language: Language): string => format === 'usd' ? Math.abs(value * 100 - Math.round(value * 100)) > 1e-6 ? new Intl.NumberFormat(localeOf(language), { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(value) : exactUsd(value, language)
  : format === 'percent' ? formatFigure(value, format, unit, language) : `${new Intl.NumberFormat(localeOf(language), { maximumFractionDigits: 8 }).format(value)}${unit ? ` ${unit}` : ''}`;
const changeText = (value: number, language: Language) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${new Intl.NumberFormat(localeOf(language), { maximumFractionDigits: 2 }).format(Math.abs(value))}%`;
const tone = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : 'flat';

/** FloFi's own Solana tokens by their exact mint: only these show a reviewed mark in a reply (a symbol alone, or another mint, never borrows one). */
const CANONICAL_MINTS = new Set(Object.values(SOLANA_MAINNET_TOKENS).map(token => token.mint));
function AssetMark({ asset, protocol }: { asset?: VisualAsset | undefined; protocol?: string | undefined }) {
  if (asset) return <span className={styles.mark}>{asset.mint && CANONICAL_MINTS.has(asset.mint)
    ? <TokenBrandIcon symbol={asset.symbol} network="solana" address={asset.mint}/> : <LabelMonogram label={asset.symbol} seed={asset.mint ?? asset.symbol}/>}</span>;
  if (protocol) return <span className={styles.mark}><ProtocolBrandIcon name={protocol}/></span>;
  return null;
}
function Figure({ item, language }: { item: VisualFigure; language: Language }) {
  const { t, language: shown } = useLocale(), tr = (text: string) => language === shown ? t(text) : translate(language, text);
  return <div className={styles.figure}>
    <span className={styles.figureLabel}><AssetMark asset={item.asset}/>{item.label}</span>
    <span className={styles.figureValue}>{item.value === null ? <span className={styles.unavailable} title={tr('not available')}>—</span> : item.exact ? exactFigure(item.value, item.format, item.unit, language) : formatFigure(item.value, item.format, item.unit, language)}</span>
    {item.change !== undefined && <span className={styles.change} data-tone={tone(item.change)}>{changeText(item.change, language)}</span>}
  </div>;
}

/** One checked visual block, drawn in the chat's theme. */
export function VisualBlock({ visual, busy, onAction }: { visual: Visual; busy: boolean; onAction?: ((message: string) => void) | undefined }) {
  const { t, language: shown } = useLocale();
  // FloFi's own card says the language it is written in: a Portuguese answer keeps Portuguese figures under an English interface.
  const language = 'language' in visual && visual.language ? visual.language : shown, tr: typeof t = language === shown ? t : (text, ...values) => translate(language, text, ...values);
  switch (visual.type) {
    case 'card':
      return <section role="group" className={styles.card} data-visual="card" aria-label={visual.title}>
        <header className={styles.cardHeader}><AssetMark asset={visual.asset} protocol={visual.protocol}/>
          <span><strong className={styles.cardTitle}>{visual.title}</strong>{visual.subtitle && <span className={styles.subtitle}>{visual.subtitle}</span>}</span>
          {visual.badge && <span className={styles.badge} data-tone={visual.badge.tone}>{visual.badge.text}</span>}</header>
        <div className={styles.figures}>{visual.items.map((item, index) => <Figure key={index} item={item} language={language}/>)}</div>
        {visual.note && <p className={styles.note}>{visual.note}</p>}
      </section>;
    case 'metrics':
      return <div className={styles.metrics} data-visual="metrics">{visual.items.map((item, index) => <div key={index} className={styles.metric}><Figure item={item} language={language}/></div>)}</div>;
    case 'comparison':
      return <section role="group" className={styles.card} data-visual="comparison" aria-label={visual.title ?? tr('Comparison')}>
        {visual.title && <strong className={styles.cardTitle}>{visual.title}</strong>}
        <div className={styles.tableWrap}><table className={styles.table}>
          <thead><tr><th scope="col"><span className="sr-only">{tr('Figure')}</span></th>{visual.columns.map((column, index) =>
            <th key={index} scope="col" className={styles.numeric}><span className={styles.columnHead}><AssetMark asset={column.asset} protocol={column.protocol}/>{column.title}</span></th>)}</tr></thead>
          <tbody>{visual.rows.map((row, index) => <tr key={index}><th scope="row">{row.label}</th>{row.values.map((value, column) =>
            <td key={column} className={styles.numeric}>{value === null ? <span className={styles.unavailable} title={tr('not available')}>—</span> : (row.exact ? exactFigure : formatFigure)(value, row.format, row.unit, language)}</td>)}</tr>)}</tbody>
        </table></div>
        {visual.note && <p className={styles.note}>{visual.note}</p>}
      </section>;
    case 'bar': {
      const max = visual.whole ? 100 : Math.max(...visual.items.map(item => Math.abs(item.value)), 0);
      return <section role="group" className={styles.card} data-visual="bar" aria-label={visual.title}>
        <strong className={styles.cardTitle}>{visual.title}</strong>
        <ul className={styles.bars}>{visual.items.map((item, index) => <li key={index} className={styles.barRow}>
          <span className={styles.barLabel} title={item.label}>{item.network && networkIdentity(item.network) ? <span className={styles.mark}><NetworkBrandIcon network={networkIdentity(item.network)!.name}/></span> : <AssetMark asset={item.asset}/>}<span className={styles.barText}>{item.label}</span></span>
          <span className={styles.barTrack} aria-hidden="true"><span className={styles.barFill} data-tone={item.value < 0 ? 'down' : undefined}
            style={{ width: `${max > 0 ? Math.max(2, Math.abs(item.value) / max * 100) : 0}%` }}/></span>
          <span className={styles.barValue}>{formatFigure(item.value, visual.format, visual.unit, language)}</span></li>)}</ul>
        {visual.note && <p className={styles.note}>{visual.note}</p>}
      </section>;
    }
    case 'line': {
      const values = visual.points.map(point => point.value), min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
      const first = visual.points[0]!, last = visual.points.at(-1)!, length = visual.points.length - 1, from = first.day, width = from === undefined ? length : last.day! - from;
      // On a time axis a reading stands at its own time, and a stretch nobody read is left open: a line drawn across it would be a rate nobody stated. A reading with none beside it is a dot.
      const path = visual.points.map((point, index) => { const before = visual.points[index - 1], apart = !before || point.day !== undefined && point.day - before.day! > 1, next = visual.points[index + 1];
        const x = ((from === undefined ? index : point.day! - from) / width * 300).toFixed(2), y = (96 - (point.value - min) / span * 92).toFixed(2);
        return `${apart ? 'M' : 'L'}${x},${y}${apart && point.day !== undefined && (!next || next.day! - point.day > 1) ? 'h0.01' : ''}`; }).join(' ');
      const range = tr('Low {0} · High {1}', formatFigure(min, visual.format, visual.unit, language), formatFigure(max, visual.format, visual.unit, language));
      const summary = `${visual.title}: ${first.label} ${formatFigure(first.value, visual.format, visual.unit, language)} → ${last.label} ${formatFigure(last.value, visual.format, visual.unit, language)}; ${range}`;
      return <section role="group" className={styles.card} data-visual="line" aria-label={visual.title}>
        <strong className={styles.cardTitle}>{visual.title}</strong>
        <svg className={styles.line} viewBox="0 0 300 100" preserveAspectRatio="none" role="img" aria-label={summary} data-tone={tone(last.value - first.value)}>
          <path d={path} fill="none" vectorEffect="non-scaling-stroke"/></svg>
        <div className={styles.lineAxis}><span>{first.label}</span><span>{range}</span><span>{last.label}</span></div>
        {visual.note && <p className={styles.note}>{visual.note}</p>}
      </section>;
    }
    case 'progress': {
      const share = Math.min(100, Math.max(0, visual.value / visual.max * 100));
      const shown = visual.format === 'percent' && visual.max === 100 ? formatFigure(visual.value, 'percent', undefined, language)
        : `${formatFigure(visual.value, visual.format, visual.unit, language)} / ${formatFigure(visual.max, visual.format, visual.unit, language)}`;
      return <div className={styles.progress} data-visual="progress">
        <span className={styles.progressHead}><span>{visual.label}</span><strong>{shown}</strong></span>
        <span className={styles.barTrack} role="progressbar" aria-label={visual.label} aria-valuemin={0} aria-valuemax={visual.max} aria-valuenow={Math.min(visual.value, visual.max)} aria-valuetext={shown}>
          <span className={styles.barFill} style={{ width: `${share}%` }}/></span>
        {visual.note && <p className={styles.note}>{visual.note}</p>}
      </div>;
    }
    case 'notice':
      return <div className={styles.notice} data-visual="notice" data-tone={visual.tone} role="note">
        {visual.title && <strong className={styles.noticeTitle}>{visual.title}</strong>}<p>{inline(visual.text, 'n')}</p></div>;
    case 'actions': {
      // Offered only where the chat offers its own answers (the latest message, never history) and never a label the chat would read as an answer.
      const items = onAction ? visual.items.filter(item => quickActionAllowed(item.label)) : [];
      if (!items.length) return null;
      return <div className="copilot-options" data-visual="actions" role="group" aria-label={tr('Suggested actions')} aria-busy={busy || undefined}>
        {items.map(item => <button key={item.label} type="button" className="chat-action" data-variant="secondary" data-kind={item.kind} disabled={busy}
          onClick={() => onAction?.(item.label)}>{item.label}</button>)}</div>;
    }
  }
}

/**
 * A Markdown table. BUILD-FLOFI-UX-AUTOMATION-001: a table whose first header cell is empty (a comparison) labels its rows, so its first cells are
 * row headers (with a hidden "Figure" header); a table wider than the reply scrolls inside a region the keyboard can reach.
 */
function TableBlock({ block, id }: { block: Extract<Block, { kind: 'table' }>; id: string }) {
  const { t: tr } = useLocale();
  const rowHeads = block.header.length > 1 && !block.header[0]!.trim();
  return <div className={styles.tableWrap} role="region" aria-label={tr('Table')} tabIndex={0}><table className={styles.table}>
    <thead><tr>{block.header.map((cell, column) => <th key={column} scope="col" style={{ textAlign: block.align[column] }}>
      {rowHeads && column === 0 ? <span className="sr-only">{tr('Figure')}</span> : inline(cell, `${id}-h${column}`)}</th>)}</tr></thead>
    <tbody>{block.rows.map((row, line) => <tr key={line}>{block.header.map((_, column) => rowHeads && column === 0
      ? <th key={column} scope="row" style={{ textAlign: block.align[column] }}>{inline(row[column] ?? '', `${id}-${line}-${column}`)}</th>
      : <td key={column} style={{ textAlign: block.align[column] }}>{inline(row[column] ?? '', `${id}-${line}-${column}`)}</td>)}</tr>)}</tbody></table></div>;
}

function BlockView({ block, index, busy, onAction }: { block: Block; index: number; busy: boolean; onAction?: ((message: string) => void) | undefined }) {
  const key = `b${index}`;
  switch (block.kind) {
    case 'heading': {
      const level = Math.min(6, block.level + 2), Tag = `h${level}` as 'h3';
      return <Tag className={styles.heading} data-level={block.level}>{inline(block.text, key)}</Tag>;
    }
    case 'paragraph': return <p className={styles.paragraph}>{block.lines.map((line, row) => <Fragment key={row}>{row > 0 && <br/>}{inline(line, `${key}-${row}`)}</Fragment>)}</p>;
    case 'list': {
      const items = block.items.map((item, row) => <li key={row}>{inline(item.text, `${key}-${row}`)}
        {item.children.length > 0 && <ul className={styles.list}>{item.children.map((child, nested) => <li key={nested}>{inline(child, `${key}-${row}-${nested}`)}</li>)}</ul>}</li>);
      return block.ordered ? <ol className={styles.list} start={block.start}>{items}</ol> : <ul className={styles.list}>{items}</ul>;
    }
    case 'table': return <TableBlock block={block} id={key}/>;
    case 'code': {
      if (block.language === VISUAL_LANGUAGE) {
        const visual = parseVisual(block.text.trim());
        return visual ? <VisualBlock visual={visual} busy={busy} onAction={onAction}/> : null;
      }
      return <pre className={styles.pre}><code>{block.text}</code></pre>;
    }
    case 'quote': return <blockquote className={styles.quote}>{block.lines.map((line, row) => <Fragment key={row}>{row > 0 && <br/>}{inline(line, `${key}-${row}`)}</Fragment>)}</blockquote>;
    case 'rule': return <hr className={styles.rule}/>;
  }
}

/**
 * An AI reply rendered as rich text. `onAction` sends a quick action's label as the person's next message (disabled while FloFi answers); without
 * it (an older message, a streamed snapshot) no quick action is shown.
 */
export function RichReply({ text, busy, onAction }: { text: string; busy: boolean; onAction?: ((message: string) => void) | undefined }) {
  const blocks = markdownBlocks(text);
  return <div className={styles.rich} data-rich="reply">{blocks.map((block, index) => <BlockView key={index} block={block} index={index} busy={busy} onAction={onAction}/>)}</div>;
}
