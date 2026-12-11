// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: the optional visual blocks an AI reply in the web chat may carry, and FloFi's checks on them.
 *
 * The model writes Markdown and, where it judges a picture helps, a fenced block of this one language (```flofi) holding one JSON object of a
 * closed vocabulary: a card, a side-by-side comparison, metric tiles, a bar or line chart, a progress bar, a notice (info, risk, highlight) or
 * quick actions. Nothing here is a template or a route: which block, if any, is the model's choice.
 *
 * Checks, on the server before anything is shown (`groundedVisuals`), and again on the client before rendering (`parseVisual`):
 *   - shape: known type, exact keys, bounded strings and lists, finite numbers; anything else drops the whole block;
 *   - figures: every number a block shows must be one FloFi already has in this conversation (a tool result of this turn, the person's own words,
 *     FloFi's context card, or a block FloFi already checked), within rounding (`FIGURE_TOLERANCE`). A block with any other number is dropped:
 *     a chart is never drawn from a figure FloFi did not read;
 *   - quick actions are the person's next message as written on the button: pressing one sends exactly that text through the chat (the same as
 *     typing it). A bare confirmation ("yes", "ok", "go", "sim", "confirm"…) is never a button. They add no capability: the message goes
 *     through the existing conversation and workflow path, where every proposal is reviewed and only the owner's wallet signs.
 *   - logos are named, never linked: an asset by symbol (and exact Solana mint, kept only if the reply's address check kept it), a protocol by
 *     name; the client shows FloFi's reviewed local marks or a generated monogram (`components/brand-icon.tsx`). No image URL is accepted.
 * Presentation only: nothing here enters a workflow, an intent, a quote, a Review or an execution.
 */

export const VISUAL_LANGUAGE = 'flofi';
export const VISUAL_FORMATS = ['usd', 'percent', 'number', 'token'] as const;
export type VisualFormat = (typeof VISUAL_FORMATS)[number];
export const VISUAL_ACTION_KINDS = ['compare', 'details', 'amount', 'protocol', 'research', 'workflow'] as const;
export type VisualActionKind = (typeof VISUAL_ACTION_KINDS)[number];
export type VisualAsset = { readonly symbol: string; readonly mint?: string; readonly network?: string };
export type VisualFigure = { readonly label: string; readonly value: number | null; readonly format: VisualFormat; readonly unit?: string; readonly change?: number;
  readonly asset?: VisualAsset };
export type Visual =
  | { readonly type: 'card'; readonly title: string; readonly subtitle?: string; readonly asset?: VisualAsset; readonly protocol?: string;
    readonly items: readonly VisualFigure[]; readonly note?: string }
  | { readonly type: 'comparison'; readonly title?: string; readonly columns: readonly { readonly title: string; readonly asset?: VisualAsset; readonly protocol?: string }[];
    readonly rows: readonly { readonly label: string; readonly format: VisualFormat; readonly unit?: string; readonly values: readonly (number | null)[] }[]; readonly note?: string }
  | { readonly type: 'metrics'; readonly items: readonly VisualFigure[] }
  | { readonly type: 'bar'; readonly title: string; readonly format: VisualFormat; readonly unit?: string;
    readonly items: readonly { readonly label: string; readonly value: number; readonly asset?: VisualAsset }[]; readonly note?: string }
  | { readonly type: 'line'; readonly title: string; readonly format: VisualFormat; readonly unit?: string;
    readonly points: readonly { readonly label: string; readonly value: number }[]; readonly note?: string }
  | { readonly type: 'progress'; readonly label: string; readonly value: number; readonly max: number; readonly format: VisualFormat; readonly unit?: string;
    readonly note?: string }
  | { readonly type: 'notice'; readonly tone: 'info' | 'risk' | 'highlight'; readonly title?: string; readonly text: string }
  | { readonly type: 'actions'; readonly items: readonly { readonly label: string; readonly kind?: VisualActionKind }[] };

export const VISUAL_LIMITS = Object.freeze({ maxJson: 3_000, maxItems: 8, maxBars: 12, maxPoints: 60, maxColumns: 4, maxRows: 10, maxActions: 4, label: 60,
  title: 80, text: 400, action: 80 });
/** Relative difference within which a shown number is the figure FloFi read (a model rounding 1 234 567.89 to 1 230 000 is still that figure). */
export const FIGURE_TOLERANCE = 0.005;

class Invalid extends Error {}
const no = (): never => { throw new Invalid(); };
const plainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
function keys(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!plainObject(value)) return no();
  const own = Object.keys(value);
  if (required.some(key => !own.includes(key)) || own.some(key => !required.includes(key) && !optional.includes(key))) return no();
  return value;
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return no();
  const clean = value.replace(/\s+/g, ' ').trim();
  return !clean || clean.length > max || UNSAFE.test(value) || /[<>]/.test(clean) ? no() : clean;
}
const optionalText = (value: unknown, max: number) => value === undefined ? undefined : text(value, max);
const finite = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e18 ? value : no();
const nullableFinite = (value: unknown): number | null => value === null ? null : finite(value);
const oneOf = <T extends string>(options: readonly T[], value: unknown): T => (options as readonly unknown[]).includes(value) ? value as T : no();
const list = (value: unknown, min: number, max: number): unknown[] => Array.isArray(value) && value.length >= min && value.length <= max ? value : no();
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const NETWORK = /^[a-z0-9-]{2,30}$/;
function asset(value: unknown): VisualAsset | undefined {
  if (value === undefined) return undefined;
  const raw = keys(value, ['symbol'], ['mint', 'network']);
  const symbol = text(raw.symbol, 20);
  // A mint the reply's address check replaced ("[address]") is simply not shown: the symbol stays.
  const mint = typeof raw.mint === 'string' && MINT.test(raw.mint) ? raw.mint : undefined;
  const network = typeof raw.network === 'string' && NETWORK.test(raw.network) ? raw.network : undefined;
  return { symbol, ...mint ? { mint } : {}, ...network ? { network } : {} };
}
/** The value with its undefined properties left out (they are optional in the block, never present as undefined). */
type Defined<T> = { [K in keyof T as undefined extends T[K] ? never : K]: T[K] } & { [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined> };
const withOptional = <T extends Record<string, unknown>>(value: T): Defined<T> =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Defined<T>;
function figure(value: unknown): VisualFigure {
  const raw = keys(value, ['label', 'value', 'format'], ['unit', 'change', 'asset']);
  return withOptional({ label: text(raw.label, VISUAL_LIMITS.label), value: nullableFinite(raw.value), format: oneOf(VISUAL_FORMATS, raw.format),
    unit: optionalText(raw.unit, 12), change: raw.change === undefined ? undefined : finite(raw.change), asset: asset(raw.asset) });
}
/** A bare confirmation never becomes a button: authorizing something is the person's own act, in FloFi's own flow. */
const CONFIRMATION = /^(?:y(?:es|ep|eah)?|ok(?:ay)?|go|sure|confirm(?:ar)?|sim|s|claro|pode|vai|manda|execut(?:e|ar)|approve|aprovar|assinar|sign|send it|do it)[.!]*$/i;

/** One block's JSON, checked against the closed vocabulary; null when it is not a valid block. */
export function parseVisual(json: string): Visual | null {
  if (typeof json !== 'string' || json.length > VISUAL_LIMITS.maxJson) return null;
  let value: unknown;
  try { value = JSON.parse(json); } catch { return null; }
  try {
    const type = plainObject(value) ? value.type : undefined;
    switch (type) {
      case 'card': {
        const raw = keys(value, ['type', 'title', 'items'], ['subtitle', 'asset', 'protocol', 'note']);
        return withOptional({ type, title: text(raw.title, VISUAL_LIMITS.title), subtitle: optionalText(raw.subtitle, VISUAL_LIMITS.title), asset: asset(raw.asset),
          protocol: optionalText(raw.protocol, 30), items: list(raw.items, 1, VISUAL_LIMITS.maxItems).map(figure), note: optionalText(raw.note, VISUAL_LIMITS.text) });
      }
      case 'comparison': {
        const raw = keys(value, ['type', 'columns', 'rows'], ['title', 'note']);
        const columns = list(raw.columns, 2, VISUAL_LIMITS.maxColumns).map(item => {
          const column = keys(item, ['title'], ['asset', 'protocol']);
          return withOptional({ title: text(column.title, VISUAL_LIMITS.label), asset: asset(column.asset), protocol: optionalText(column.protocol, 30) });
        });
        const rows = list(raw.rows, 1, VISUAL_LIMITS.maxRows).map(item => {
          const row = keys(item, ['label', 'format', 'values'], ['unit']);
          const values = list(row.values, columns.length, columns.length).map(nullableFinite);
          return withOptional({ label: text(row.label, VISUAL_LIMITS.label), format: oneOf(VISUAL_FORMATS, row.format), unit: optionalText(row.unit, 12), values });
        });
        return withOptional({ type, title: optionalText(raw.title, VISUAL_LIMITS.title), columns, rows, note: optionalText(raw.note, VISUAL_LIMITS.text) });
      }
      case 'metrics': {
        const raw = keys(value, ['type', 'items']);
        return { type, items: list(raw.items, 1, 6).map(figure) };
      }
      case 'bar': {
        const raw = keys(value, ['type', 'title', 'format', 'items'], ['unit', 'note']);
        return withOptional({ type, title: text(raw.title, VISUAL_LIMITS.title), format: oneOf(VISUAL_FORMATS, raw.format), unit: optionalText(raw.unit, 12),
          items: list(raw.items, 1, VISUAL_LIMITS.maxBars).map(item => {
            const bar = keys(item, ['label', 'value'], ['asset']);
            return withOptional({ label: text(bar.label, VISUAL_LIMITS.label), value: finite(bar.value), asset: asset(bar.asset) });
          }), note: optionalText(raw.note, VISUAL_LIMITS.text) });
      }
      case 'line': {
        const raw = keys(value, ['type', 'title', 'format', 'points'], ['unit', 'note']);
        return withOptional({ type, title: text(raw.title, VISUAL_LIMITS.title), format: oneOf(VISUAL_FORMATS, raw.format), unit: optionalText(raw.unit, 12),
          points: list(raw.points, 2, VISUAL_LIMITS.maxPoints).map(item => {
            const point = keys(item, ['label', 'value']);
            return { label: text(point.label, 24), value: finite(point.value) };
          }), note: optionalText(raw.note, VISUAL_LIMITS.text) });
      }
      case 'progress': {
        const raw = keys(value, ['type', 'label', 'value', 'format'], ['max', 'unit', 'note']);
        const format = oneOf(VISUAL_FORMATS, raw.format), max = raw.max === undefined ? format === 'percent' ? 100 : no() : finite(raw.max);
        const progress = finite(raw.value);
        if (max <= 0 || progress < 0) return no();
        return withOptional({ type, label: text(raw.label, VISUAL_LIMITS.label), value: progress, max, format, unit: optionalText(raw.unit, 12),
          note: optionalText(raw.note, VISUAL_LIMITS.text) });
      }
      case 'notice': {
        const raw = keys(value, ['type', 'tone', 'text'], ['title']);
        return withOptional({ type, tone: oneOf(['info', 'risk', 'highlight'] as const, raw.tone), title: optionalText(raw.title, VISUAL_LIMITS.title),
          text: text(raw.text, VISUAL_LIMITS.text) });
      }
      case 'actions': {
        const raw = keys(value, ['type', 'items']);
        const items = list(raw.items, 1, VISUAL_LIMITS.maxActions).map(item => {
          const action = keys(item, ['label'], ['kind']), label = text(action.label, VISUAL_LIMITS.action);
          if (CONFIRMATION.test(label)) return no();
          return withOptional({ label, kind: action.kind === undefined ? undefined : oneOf(VISUAL_ACTION_KINDS, action.kind) });
        });
        return { type, items: items.filter((item, index) => items.findIndex(other => other.label === item.label) === index) };
      }
      default: return null;
    }
  } catch (cause) {
    if (cause instanceof Invalid) return null;
    throw cause;
  }
}

/** Every number a block would show (a structural 100 of a percentage bar is the scale, not a figure). */
export function visualNumbers(visual: Visual): number[] {
  const of = (items: readonly VisualFigure[]) => items.flatMap(item => [...item.value === null ? [] : [item.value], ...item.change === undefined ? [] : [item.change]]);
  switch (visual.type) {
    case 'card': case 'metrics': return of(visual.items);
    case 'comparison': return visual.rows.flatMap(row => row.values.filter((value): value is number => value !== null));
    case 'bar': return visual.items.map(item => item.value);
    case 'line': return visual.points.map(point => point.value);
    case 'progress': return [visual.value, ...visual.format === 'percent' && visual.max === 100 ? [] : [visual.max]];
    case 'notice': case 'actions': return [];
  }
}

const NUMBER_TEXT = /(?<![\p{L}\d.])-?\d{1,3}(?:[,\s]\d{3})+(?:\.\d+)?|(?<![\p{L}\d.])-?\d+(?:[.,]\d+)?/gu;
/** The numbers a person or FloFi wrote in text ("1,250.5", "0,5", "12%"): the figures a reply may show back. */
export function numbersInText(value: string): number[] {
  const out: number[] = [];
  for (const match of value.matchAll(NUMBER_TEXT)) {
    const raw = match[0].replace(/\s/g, '');
    const normalized = /,\d{3}(?:\D|$)/.test(raw) && raw.includes('.') ? raw.replace(/,/g, '') : /^-?\d+,\d+$/.test(raw) ? raw.replace(',', '.') : raw.replace(/,/g, '');
    const number = Number(normalized);
    if (Number.isFinite(number)) out.push(number);
  }
  return out;
}
/** The numbers a tool result states: numeric values, and strings that are a decimal number (amounts are written as decimal strings). */
export function numbersInJson(json: string): number[] {
  const out: number[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (typeof value === 'number') { if (Number.isFinite(value)) out.push(value); return; }
    if (typeof value === 'string') { if (/^-?\d+(?:\.\d+)?$/.test(value.trim())) out.push(Number(value)); return; }
    if (!value || typeof value !== 'object' || depth > 14) return;
    for (const item of Array.isArray(value) ? value : Object.values(value)) walk(item, depth + 1);
  };
  try { walk(JSON.parse(json), 0); } catch { /* not JSON: no figures */ }
  return out;
}
/** A shown number is grounded when it is one of FloFi's figures within rounding (or exactly zero against a zero). */
export function figureGrounded(value: number, figures: readonly number[]): boolean {
  return figures.some(figure => figure === value || (figure !== 0 && Math.abs(value - figure) <= Math.abs(figure) * FIGURE_TOLERANCE)
    // A share written as a fraction or as a percentage of the same figure (0.123 and 12.3) is the same figure.
    || (figure !== 0 && Math.abs(value - figure * 100) <= Math.abs(figure * 100) * FIGURE_TOLERANCE)
    || (figure !== 0 && Math.abs(value * 100 - figure) <= Math.abs(figure) * FIGURE_TOLERANCE));
}

const FENCE = /```flofi[ \t]*\n([\s\S]*?)\n[ \t]*```[ \t]*(?=\n|$)/g;
/** The text before a block still being written: the last ```flofi fence with no closing fence after it (a streamed or cut answer). */
function withoutOpenFence(text: string): string {
  const start = text.lastIndexOf('```flofi');
  if (start < 0) return text;
  return /\n[ \t]*```[ \t]*(?=\n|$)/.test(text.slice(start + 8)) ? text : text.slice(0, start);
}
/** The figures already shown in checked blocks of a reply (a later turn may show them again). */
export function visualFiguresIn(text: string): number[] {
  return [...text.matchAll(FENCE)].flatMap(match => { const visual = parseVisual(match[1]!); return visual ? visualNumbers(visual) : []; });
}
/**
 * A reply as FloFi shows it on the web: each complete block kept (as compact JSON) only when it is valid and every number in it is grounded in
 * `figures`; any other block, and a block still being written at the end (a streamed answer), removed. Text is untouched.
 */
export function groundedVisuals(text: string, figures: readonly number[]): string {
  const kept = text.replace(FENCE, (_, json: string) => {
    const visual = parseVisual(json.trim());
    return visual && visualNumbers(visual).every(value => figureGrounded(value, figures)) ? `\`\`\`${VISUAL_LANGUAGE}\n${JSON.stringify(visual)}\n\`\`\`` : '';
  });
  return withoutOpenFence(kept).replace(/\n{3,}/g, '\n\n').trim();
}
/** A reply for a surface that shows plain text (a chat channel): no blocks at all. */
export function withoutVisuals(text: string): string {
  return withoutOpenFence(text.replace(FENCE, '')).replace(/\n{3,}/g, '\n\n').trim();
}
