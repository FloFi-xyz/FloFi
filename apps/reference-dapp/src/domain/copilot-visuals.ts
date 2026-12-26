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
 *   - figures: every number a block shows must be one FloFi already has in this conversation (a value of a tool result of this turn other than
 *     its request echo, page counts, decimals and ranks; the person's own words; or FloFi's context card), within
 *     rounding (`FIGURE_TOLERANCE`); a percentage may also be a fraction FloFi read, times 100. A block with any other number is dropped whole.
 *     This checks the blocks only: numbers in the reply's prose follow the agent's existing rule (stated only when a FloFi tool returned them);
 *   - quick actions are the person's next message as written on the button: pressing one sends exactly that text through the chat (the same as
 *     typing it). A confirmation or refusal ("yes", "confirm", "execute it", "accept", "cancel"…) and a label holding an address are never a
 *     button; the chat also refuses any label its own deterministic answers would read as an answer or an Execute or Undo request, offers
 *     actions only on the latest message, and never restores them (`domain/copilot-actions.ts`). They add no capability: the message goes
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
  readonly asset?: VisualAsset;
  /** A person's own money (FloFi's portfolio answers): written to the cent, never compact. FloFi's own blocks only (`groundedVisuals` drops it from a model's). */ readonly exact?: true };
/** Whether everything a card adds up was read and priced, beside its title. FloFi's own blocks only. */
/** The language a card of FloFi's own is written in: its figures are too, whatever language the interface shows (a person may write in another). FloFi's own blocks only. */
export type VisualLanguage = 'EN' | 'PT';
export type VisualBadge = { readonly tone: 'complete' | 'partial'; readonly text: string };
export type Visual =
  | { readonly type: 'card'; readonly title: string; readonly subtitle?: string; readonly asset?: VisualAsset; readonly protocol?: string; readonly badge?: VisualBadge; readonly language?: VisualLanguage;
    readonly items: readonly VisualFigure[]; readonly note?: string }
  | { readonly type: 'comparison'; readonly title?: string; readonly language?: VisualLanguage; readonly columns: readonly { readonly title: string; readonly asset?: VisualAsset; readonly protocol?: string }[];
    readonly rows: readonly { readonly label: string; readonly format: VisualFormat; readonly unit?: string; readonly values: readonly (number | null)[]; /** As a card's: every digit there is, never compact. FloFi's own blocks only. */ readonly exact?: true }[]; readonly note?: string }
  | { readonly type: 'metrics'; readonly items: readonly VisualFigure[] }
  | { readonly type: 'bar'; readonly title: string; readonly format: VisualFormat; readonly unit?: string; readonly language?: VisualLanguage;
    readonly items: readonly { readonly label: string; readonly value: number; readonly asset?: VisualAsset; /** A network's registry key, for its mark. */ readonly network?: string }[]; readonly note?: string;
    /** The items are parts of one whole, so a full track is 100%, not the largest item. FloFi's own blocks only. */ readonly whole?: true }
  | { readonly type: 'line'; readonly title: string; readonly format: VisualFormat; readonly unit?: string; readonly language?: VisualLanguage;
    /** `day`: where the point stands on the time axis, in whole steps from the first. Points a step apart are joined; across a step nobody read, the line is broken. Without it the points are even. */
    readonly points: readonly { readonly label: string; readonly value: number; readonly day?: number }[]; readonly note?: string }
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
const written = (value: unknown): VisualLanguage | undefined => value === undefined ? undefined : oneOf(['EN', 'PT'] as const, value);
function figure(value: unknown): VisualFigure {
  const raw = keys(value, ['label', 'value', 'format'], ['unit', 'change', 'asset', 'exact']);
  return withOptional({ label: text(raw.label, VISUAL_LIMITS.label), value: nullableFinite(raw.value), format: oneOf(VISUAL_FORMATS, raw.format),
    unit: optionalText(raw.unit, 12), change: raw.change === undefined ? undefined : finite(raw.change), asset: asset(raw.asset),
    exact: raw.exact === undefined ? undefined : raw.exact === true ? true as const : no() });
}
/**
 * A confirmation, a refusal or an authorization never becomes a button: answering FloFi's questions is the person's own act, in FloFi's own flow.
 * The browser also checks every label against the chat's own answer reading (`domain/copilot-actions.ts`).
 */
const CONFIRMATION = new RegExp('^(?:(?:yes|yep|yeah|ok|okay|sure|sim|claro|no|nope|não|nao)\\b.*|(?:i confirm|eu confirmo|confirm|confirmar|confirmo|execute|executar|executa|run|approve|aprovar|aprovo|' +
  'accept|aceitar|aceito|apply|aplicar|aplica|use it|usar|continue|continuar|go|sign|assinar|send|cancel|cancelar|cancela|stop|parar|pare|discard|descartar|undo|desfazer|do|pode)' +
  '(?:\\s+(?:it|now|agora|this|that|isso|the workflow|this workflow|my workflow|o workflow|este workflow|o fluxo|este fluxo|workflow|fluxo|and continue|e continuar|' +
  'to my wallet|to wallet|para a carteira|the edit|a edição|the updated quote|executar|execute|continuar))*)$', 'iu');
/** A label holding an address (or a replaced one) is never a button: a destination is the person's own words. */
const HOLDS_ADDRESS = /0x[0-9a-fA-F]{40}|(?<![A-Za-z0-9])(?:[1-9A-HJ-NP-Za-km-z]{32,44}|[13][1-9A-HJ-NP-Za-km-z]{25,34}|(?:bc1|BC1)[02-9AC-HJ-NP-Zac-hj-np-z]{11,71})(?![A-Za-z0-9])|\[address\]/;

/** One block's JSON, checked against the closed vocabulary; null when it is not a valid block. */
export function parseVisual(json: string): Visual | null {
  if (typeof json !== 'string' || json.length > VISUAL_LIMITS.maxJson) return null;
  let value: unknown;
  try { value = JSON.parse(json); } catch { return null; }
  try {
    const type = plainObject(value) ? value.type : undefined;
    switch (type) {
      case 'card': {
        const raw = keys(value, ['type', 'title', 'items'], ['subtitle', 'asset', 'protocol', 'badge', 'language', 'note']);
        const badge = raw.badge === undefined ? undefined : keys(raw.badge, ['tone', 'text']);
        return withOptional({ type, title: text(raw.title, VISUAL_LIMITS.title), subtitle: optionalText(raw.subtitle, VISUAL_LIMITS.title), asset: asset(raw.asset),
          protocol: optionalText(raw.protocol, 30), badge: badge && { tone: oneOf(['complete', 'partial'] as const, badge.tone), text: text(badge.text, 40) }, language: written(raw.language), items: list(raw.items, 1, VISUAL_LIMITS.maxItems).map(figure), note: optionalText(raw.note, VISUAL_LIMITS.text) });
      }
      case 'comparison': {
        const raw = keys(value, ['type', 'columns', 'rows'], ['title', 'language', 'note']);
        const columns = list(raw.columns, 2, VISUAL_LIMITS.maxColumns).map(item => {
          const column = keys(item, ['title'], ['asset', 'protocol']);
          return withOptional({ title: text(column.title, VISUAL_LIMITS.label), asset: asset(column.asset), protocol: optionalText(column.protocol, 30) });
        });
        const rows = list(raw.rows, 1, VISUAL_LIMITS.maxRows).map(item => {
          const row = keys(item, ['label', 'format', 'values'], ['unit', 'exact']);
          const values = list(row.values, columns.length, columns.length).map(nullableFinite);
          return withOptional({ label: text(row.label, VISUAL_LIMITS.label), format: oneOf(VISUAL_FORMATS, row.format), unit: optionalText(row.unit, 12), values, exact: row.exact === undefined ? undefined : row.exact === true ? true as const : no() });
        });
        return withOptional({ type, title: optionalText(raw.title, VISUAL_LIMITS.title), language: written(raw.language), columns, rows, note: optionalText(raw.note, VISUAL_LIMITS.text) });
      }
      case 'metrics': {
        const raw = keys(value, ['type', 'items']);
        return { type, items: list(raw.items, 1, 6).map(figure) };
      }
      case 'bar': {
        const raw = keys(value, ['type', 'title', 'format', 'items'], ['unit', 'language', 'note', 'whole']);
        return withOptional({ type, whole: raw.whole === undefined ? undefined : raw.whole === true ? true as const : no(), title: text(raw.title, VISUAL_LIMITS.title), format: oneOf(VISUAL_FORMATS, raw.format), unit: optionalText(raw.unit, 12), language: written(raw.language),
          items: list(raw.items, 1, VISUAL_LIMITS.maxBars).map(item => {
            const bar = keys(item, ['label', 'value'], ['asset', 'network']);
            return withOptional({ label: text(bar.label, VISUAL_LIMITS.label), value: finite(bar.value), asset: asset(bar.asset),
              network: typeof bar.network === 'string' && NETWORK.test(bar.network) ? bar.network : undefined });
          }), note: optionalText(raw.note, VISUAL_LIMITS.text) });
      }
      case 'line': {
        const raw = keys(value, ['type', 'title', 'format', 'points'], ['unit', 'language', 'note']);
        let before = -1;
        return withOptional({ type, title: text(raw.title, VISUAL_LIMITS.title), format: oneOf(VISUAL_FORMATS, raw.format), unit: optionalText(raw.unit, 12), language: written(raw.language),
          points: list(raw.points, 2, VISUAL_LIMITS.maxPoints).map((item, index) => {
            const point = keys(item, ['label', 'value'], ['day']), day = point.day;
            // Every point has its place or none does, and time only goes forward: a chart half on a time axis would draw a history that never was.
            if (day !== undefined && !(typeof day === 'number' && Number.isInteger(day) && day > before && day <= 400) || index > 0 && (day === undefined) !== (before < 0)) return no();
            if (typeof day === 'number') before = day;
            return withOptional({ label: text(point.label, 24), value: finite(point.value), day: day as number | undefined });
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
          if (CONFIRMATION.test(label.replace(/[“”"'’]/g, '').trim()) || HOLDS_ADDRESS.test(label)) return no();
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

/**
 * BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001 (P10): one of FloFi's own blocks in a deterministic answer (market comparison, research,
 * portfolio), written exactly as the chat reads it, or null when it would not pass `parseVisual` (the caller keeps its Markdown then). The same
 * closed vocabulary and renderer as the agent's blocks: no other format. Its figures are the answer's own facts, never a model's.
 */
export function visualFence(visual: Visual): string | null {
  const json = JSON.stringify(visual);
  return parseVisual(json) ? `\`\`\`${VISUAL_LANGUAGE}\n${json}\n\`\`\`` : null;
}
/** Provider text fit for a block's label or title: one line, no control, invisible or bidirectional characters or angle brackets, at most `max`. */
export function visualLabel(value: string | null | undefined, max: number): string | undefined {
  // eslint-disable-next-line no-control-regex
  const clean = (value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff<>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Every number a block would show, and whether it is shown as a percentage (a structural 100 of a percentage bar is the scale, not a figure). */
export function visualFigures(visual: Visual): { readonly value: number; readonly percent: boolean }[] {
  const at = (value: number, format: VisualFormat) => ({ value, percent: format === 'percent' });
  const of = (items: readonly VisualFigure[]) => items.flatMap(item => [...item.value === null ? [] : [at(item.value, item.format)],
    ...item.change === undefined ? [] : [{ value: item.change, percent: true }]]);
  switch (visual.type) {
    case 'card': case 'metrics': return of(visual.items);
    case 'comparison': return visual.rows.flatMap(row => row.values.filter((value): value is number => value !== null).map(value => at(value, row.format)));
    case 'bar': return visual.items.map(item => at(item.value, visual.format));
    case 'line': return visual.points.map(point => at(point.value, visual.format));
    case 'progress': return [at(visual.value, visual.format), ...visual.format === 'percent' && visual.max === 100 ? [] : [at(visual.max, visual.format)]];
    case 'notice': case 'actions': return [];
  }
}
export const visualNumbers = (visual: Visual): number[] => visualFigures(visual).map(figure => figure.value);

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
/** Values of a result that describe the read, not the market or the workflow: never a figure a block may show. */
const STRUCTURAL = new Set(['request', 'pages', 'pagesRead', 'page', 'limit', 'decimals', 'rank', 'position', 'aggregate', 'omitted', 'revision', 'slot', 'shown', 'counts',
  'version', 'retryAfterMs', 'ageSeconds']);
/** The numbers a tool result states: numeric values, and strings that are a decimal number (amounts are written as decimal strings). */
export function numbersInJson(json: string): number[] {
  const out: number[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (typeof value === 'number') { if (Number.isFinite(value)) out.push(value); return; }
    if (typeof value === 'string') { if (/^-?\d+(?:\.\d+)?$/.test(value.trim())) out.push(Number(value)); return; }
    if (!value || typeof value !== 'object' || depth > 14) return;
    if (Array.isArray(value)) { for (const item of value) walk(item, depth + 1); return; }
    for (const [key, item] of Object.entries(value)) if (!STRUCTURAL.has(key)) walk(item, depth + 1);
  };
  try { walk(JSON.parse(json), 0); } catch { /* not JSON: no figures */ }
  return out;
}
/**
 * A figure a block may show. A plain number may be a fraction, so a percentage may be it times 100. `percent` is one FloFi knows is a percentage already (a yield's rate): it grounds that
 * percentage and nothing else, because 0.85% times 100 is a rate nobody pays. `amount` is one FloFi knows is not a percentage (a market's size, a count), and never grounds one.
 */
export type GroundFigure = number | { readonly percent: number } | { readonly amount: number };
/** The figures of a yield tool's result: its rates by their name (`apyPercent`) as percentages, and every other one as an amount. */
export function yieldFigures(output: unknown): GroundFigure[] {
  const out: GroundFigure[] = [], walk = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || depth > 14) return;
    for (const [key, item] of Object.entries(value)) {
      if (/percent$/i.test(key)) { const rate = typeof item === 'string' && /^-?\d+(?:\.\d+)?$/.test(item) || typeof item === 'number' ? Number(item) : Number.NaN; if (Number.isFinite(rate)) out.push({ percent: rate }); }
      else if (item !== null && typeof item === 'object') walk(item, depth + 1);
      else if (!STRUCTURAL.has(key)) out.push(...numbersInJson(JSON.stringify(item) ?? 'null').map(amount => ({ amount })));
    }
  };
  walk(output, 0);
  return out;
}
/**
 * A shown number is grounded when it is one of FloFi's figures within rounding (or exactly zero against a zero). A percentage may also be a
 * fraction FloFi read (0.382 shown as 38.2%); nothing else is scaled, so a price or a change is never shown 100 times larger.
 */
export function figureGrounded(value: number, figures: readonly GroundFigure[], percent = false): boolean {
  return figures.some(item => typeof item === 'number' ? grounds(value, item, percent) : 'amount' in item ? !percent && grounds(value, item.amount, false) : percent && (item.percent === value || Math.abs(value - item.percent) <= Math.max(Math.abs(item.percent) * FIGURE_TOLERANCE, RATE_ROUNDING)));
}
/** A rate is shown to two digits: 0.8512% as 0.85%. */
const RATE_ROUNDING = 0.00501;
function grounds(value: number, figure: number, percent: boolean): boolean {
  return (figure === value || (figure !== 0 && Math.abs(value - figure) <= Math.abs(figure) * FIGURE_TOLERANCE)
    || (percent && figure !== 0 && Math.abs(figure) <= 1 && Math.abs(value - figure * 100) <= Math.abs(figure * 100) * FIGURE_TOLERANCE));
}
const RATE_TEXT = /(?<![\p{L}\d.,])([-−+]?\d{1,7}(?:[.,]\d+)?)\s*(?:%|per ?cent\b|por cento\b|percentage points?\b|p\.p\.|pontos? percentua(?:l|is)\b)/giu;
/** The same rate written without its sign: "8.5 APY", "an APY of 8.5", "850 basis points", "1.2 points". Each with what one of it is worth in percent. */
const UNSIGNED_RATES: readonly (readonly [RegExp, number])[] = [[/(?<![\p{L}\d.,])(\d{1,7}(?:[.,]\d+)?)\s*(?:APY|APR)\b/giu, 1],
  [/\b(?:APY|APR)\b(?:\s|:|=|~|≈|\b(?:is|are|was|at|of|now|about|around|near|de|é|em|agora|cerca|por|volta)\b)*(\d{1,4}(?:[.,]\d+)?)(?![\d.,]*(?:\s|-)*(?:%|per ?cent|por cento|days?|dias?|weeks?|semanas?|months?|m[eê]s|years?|anos?|markets?|mercados?|d\b))/giu, 1],
  [/(?<![\p{L}\d.,])(\d{1,7}(?:[.,]\d+)?)\s*(?:basis points?\b|bps?\b|pontos?[- ]base\b)/giu, 0.01], [/(?<![\p{L}\d.,])(\d{1,4}[.,]\d+)\s*(?:points?|pontos?)\b(?! percentua|[- ]base)/giu, 1],
  [/(?:difference|diferen[çc]a|gap|spread|higher by|lower by)[^.\n]{0,30}?(?<![\p{L}\d.,])(\d{1,4})\s*(?:points?|pontos?)\b(?! percentua|[- ]base)/giu, 1]];
const NUMBER_WORDS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  um: 1, dois: 2, 'três': 3, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12, quinze: 15, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90 };
/** "Eight percent", "oito e meio por cento": one word is its number; more than one is a rate all the same, and one nobody can check. */
const WORDED_RATE = new RegExp(`(?<![\\p{L}])((?:(?:${Object.keys(NUMBER_WORDS).join('|')}|and|e|a|point|v[ií]rgula)[\\s-]+){0,5}(?:${Object.keys(NUMBER_WORDS).join('|')}|half|meio))\\s+(per ?cent|por cento|percentage points?|pontos? percentua(?:l|is)|basis points?|pontos?[- ]base|APY|APR)\\b`, 'giu');
const decimal = (written: string) => Math.abs(Number(written.replace('−', '-').replace(',', '.')));
/** The rates written in a text ("5%", "0,5 por cento", "8.5 APY", "eight percent"), as figures that are percentages already. */
export const percentagesIn = (text: string): readonly { readonly percent: number }[] => [...[...text.matchAll(RATE_TEXT)].map(match => ({ percent: decimal(match[1]!) })),
  ...UNSIGNED_RATES.flatMap(([pattern, worth]) => [...text.matchAll(pattern)].map(match => ({ percent: decimal(match[1]!) * worth }))),
  ...[...text.matchAll(WORDED_RATE)].map(match => ({ percent: (NUMBER_WORDS[match[1]!.toLowerCase()] ?? Number.NaN) * (/base|basis/i.test(match[2]!) ? 0.01 : 1) }))];
/** Money for a stretch of time ("$85 a year", "85 USDC por mês"): what a rate would pay, worked out. */
const PER_TIME = /(?<![\p{L}])(?:(?:an?|per|each|every|one|in 1|por|ao|à|al|um|uma)\s+(?:year|month|week|day|ano|m[eê]s|semana|dia|año|día)|annually|yearly|monthly|weekly|daily|anua(?:l|is|lmente)|mensa(?:l|is|lmente))(?![\p{L}])|\/\s?(?:yr|year|mo|month|ano|m[eê]s)(?![\p{L}])/iu;
const MONEY = /(?:(?:US|R)?\$|€|£)\s?(\d[\d.,]*)\s?(k|mil|thousand|m|million|milh[õo]es|b|billion|bi)?(?![\p{L}\d])|(?<![\p{L}\d.,$€£])(\d[\d.,]*)\s?(k|mil|thousand|million|milh[õo]es|billion)?\s?(?:USDC|USDT|USD|d[oó]lar(?:es)?|dollars?|bucks|reais|euros?|W?ETH|SOL)(?![\p{L}])/giu;
const SCALE: Readonly<Record<string, number>> = { k: 1e3, mil: 1e3, thousand: 1e3, m: 1e6, million: 1e6, milhões: 1e6, milhoes: 1e6, b: 1e9, bi: 1e9, billion: 1e9 };
const SENTENCE = /(\n+|(?<=[\p{L}%)\]*"”\d][.!?])\s+)/u;
function yearlyAmountsIn(text: string): readonly number[] {
  return text.split(SENTENCE).filter(sentence => PER_TIME.test(sentence)).flatMap(sentence => [...sentence.matchAll(MONEY)].flatMap(match => numbersInText((match[1] ?? match[3])!.replace(/[.,]+$/, '')).map(value => value * (SCALE[(match[2] ?? match[4] ?? '').toLowerCase()] ?? 1))));
}
/** Whether a text says what something pays in a stretch of time, in money. */
export const statesYearlyAmount = (text: string): boolean => yearlyAmountsIn(text).length > 0;
/**
 * Whether a reply beside (or in place of) FloFi's own reading of the markets states only rates and yearly amounts that somebody gave: `stated` holds the percentages known in this turn, and
 * `figures` every number. Asked once a yield tool ran, whatever came of it: a read that failed is no reason to answer from memory.
 */
export const yieldProseGrounded = (text: string, stated: readonly GroundFigure[], figures: readonly GroundFigure[]): boolean => percentagesGrounded(text, stated) && yearlyAmountsIn(text).every(value => figureGrounded(value, figures));
/** A rate said as a fact ("pays 8.5%", "rende 8,5%", "5% APY"), not a share of something ("87% of the fees") nor a rule of a rate model ("at 90% utilization"). */
const CLAIMED_RATE = /(?<![\p{L}])(?:pays?|paying|yields?|yielding|earns?|earning|returns?|APYs?|APRs?|rates? (?:is|are|of)|rende[mn]?(?:do)?|paga[mn]?(?:do)?|taxas? (?:é|de|atual)|rendimentos? (?:é|de))(?![\p{L}])[^.%\n]{0,24}?\d+(?:[.,]\d+)?\s*(?:%|per ?cent\b|por cento\b|APY\b|APR\b)(?!\s*(?:of|d[aoe]s?)(?![\p{L}]))|\d\s*(?:%|per ?cent|por cento)\s*(?:APY|APR|interest|yield|(?:a|per) year|ao ano|de (?:APY|juros|rendimento))(?![\p{L}])/iu;
const SUPPOSED = /(?<![\p{L}])(?:if|suppose|imagine|example|e\.g\.|hypothetical\p{L}*|assum\p{L}+|would|suponha|exemplo|hipot\p{L}+|digamos|caso|seria)(?![\p{L}])|(?:^|[,;:(]\s*)se\s/iu;
/** A reply of a turn that read no market, without the sentences that state a rate of a protocol (`names`) which nothing in the conversation gives. General knowledge and examples stay. */
export function withoutUnreadRates(text: string, known: readonly GroundFigure[], names: (sentence: string) => boolean): string {
  return text.split(/(```[\s\S]*?(?:```|$))/).map((part, index) => index % 2 ? part : part.split(SENTENCE).reduce((kept, sentence, at, all) => at % 2 ? kept
    : CLAIMED_RATE.test(sentence) && !SUPPOSED.test(sentence) && !percentagesGrounded(sentence, known) && names(sentence) ? kept : kept + sentence + (all[at + 1] ?? ''), '')).join('').replace(/\n{3,}/g, '\n\n').trim();
}
/** Thousands, millions, billions and trillions, as both languages write them after a number. */
const SCALE_WORD = String.raw`k|mil(?!h)|thousand|milh(?:ão|ao|ões|oes)|millions?|mi|m|bilh(?:ão|ao|ões|oes)|billions?|bi|b|trilh(?:ão|ao|ões|oes)|trillions?|tri`;
const scaleOf = (word: string | undefined): number => !word ? 1 : /^(?:k|mil|thousand)$/i.test(word) ? 1e3 : /^m/i.test(word) ? 1e6 : /^b/i.test(word) ? 1e9 : 1e12;
/** An amount as people write one: "US$ 1.300,50", "USD 1,300", "1300 USDC", "0,42 ETH", "13 mil dólares". `assets`: what else a quantity can be of. */
const amountsIn = (assets: readonly string[]) => new RegExp(String.raw`(?:US\$|R\$|\$|(?<![\p{L}\d])(?:USD[CTG]?)\s)\s?(\d[\d.,]*)(?:\s?(${SCALE_WORD})(?![\p{L}\d]))?|(?<![\p{L}\d.,])(\d[\d.,]*)\s?(?:(${SCALE_WORD})\s(?:de\s)?)?(?:US[A-Z]{1,3}|d[oó]lar(?:es)?|dollars?|bucks|reais|W?ETH|W?BTC|SOL${assets.map(name => `|${name.replace(/[^\p{L}\d]/gu, String.raw`\$&`)}`).join('')})(?![\p{L}\d])`, 'giu');
/** What a written number can be: "1.300" is a thousand and three hundred to one person, and one and three tenths to another. */
function numberReadings(raw: string): readonly number[] {
  const said = raw.replace(/[.,]+$/, ''), last = Math.max(said.lastIndexOf('.'), said.lastIndexOf(',')), whole = Number(said.replace(/[.,]/g, '')), decimal = last < 0 ? whole : Number(`${said.slice(0, last).replace(/[.,]/g, '')}.${said.slice(last + 1)}`);
  return /^\d{1,3}(?:[.,]\d{3})+$/.test(said) ? [whole, decimal] : [decimal];
}
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the words beside a card of FloFi's own figures, without the sentences that state an amount or a percentage nothing in the turn gives: one a model added up, rounded away or remembered is
 * never shown beside the ones that were worked out. Sentences with no such figure stay as they were written, and so do the ones `spared`: what a document said is held to its own source. "1 ETH" is what a
 * price is of, and "1,6 bilhão" the figure it rounds. `assets`: the names of what was tested.
 */
export function withoutOtherFigures(text: string, stated: readonly GroundFigure[], figures: readonly GroundFigure[], { assets = [], spared = () => false }: { readonly assets?: readonly string[]; readonly spared?: (sentence: string) => boolean } = {}): string {
  const amounts = amountsIn(assets), magnitudes = figures.flatMap(item => typeof item === 'number' ? [Math.abs(item)] : 'amount' in item ? [Math.abs(item.amount)] : []);
  const given = (raw: string, scale: number) => numberReadings(raw).some(value => {
    if (scale === 1) return figureGrounded(value, figures) || figureGrounded(-value, figures);
    // As close as its last digit says.
    const places = Number.isInteger(value) ? 0 : /\d+$/.exec(raw.replace(/[.,]+$/, ''))![0].length;
    return magnitudes.some(figure => Math.abs(figure - value * scale) <= scale / 10 ** places / 2);
  });
  const grounded = (sentence: string) => { const plain = sentence.replace(/[*_`~]/g, ''); return percentagesGrounded(plain, stated) && [...plain.matchAll(amounts)].every(match => match[3] === '1' && !match[4] || given(match[1] ?? match[3]!, scaleOf(match[2] ?? match[4]))) || spared(sentence); };
  return text.split(SENTENCE).reduce((kept, sentence, at, all) => at % 2 ? kept : grounded(sentence) ? kept + sentence + (all[at + 1] ?? '') : kept, '').replace(/\n{3,}/g, '\n\n').trim();
}
/**
 * Whether every percentage a reply writes is one FloFi read in this conversation. Asked of the words beside a yield card: a rate a model typed, computed or remembered is not one its source
 * states, and is never shown beside the ones that are.
 */
export function percentagesGrounded(text: string, figures: readonly GroundFigure[]): boolean {
  const unsigned = figures.map((item): GroundFigure => typeof item === 'number' ? Math.abs(item) : 'percent' in item ? { percent: Math.abs(item.percent) } : item);
  return percentagesIn(text).every(item => figureGrounded(item.percent, unsigned, true));
}

/** A visual fence however it is spelled (```flofi, ``` FLOFI …): every spelling is checked here, and only a checked block is written back, as ```flofi. */
const FENCE = /```[ \t]*flofi[ \t]*\n([\s\S]*?)\n[ \t]*```[ \t]*(?=\n|$)/gi;
/** The text before a block still being written: the last ```flofi fence with no closing fence after it (a streamed or cut answer). */
function withoutOpenFence(text: string): string {
  const opens = [...text.matchAll(/```[ \t]*flofi[ \t]*(?=\n|$)/gi)], last = opens.at(-1);
  if (!last || last.index === undefined) return text;
  return /\n[ \t]*```[ \t]*(?=\n|$)/.test(text.slice(last.index + last[0].length)) ? text : text.slice(0, last.index);
}
/** At most this many blocks of each kind are shown in one reply (the instructions say so; later ones are dropped). */
export const MAX_VISUAL_BLOCKS = Object.freeze({ visuals: 3, actions: 1 });
/** A model's block without what only FloFi's own answers may say: that a total is complete, that a figure is exact to the cent, or when a point of a chart was read. */
const withoutOwnMarks = (visual: Visual): string => JSON.stringify(visual, (key, value: unknown) => key === 'badge' || key === 'exact' || key === 'language' || key === 'day' || key === 'whole' ? undefined : value);
/**
 * A reply as FloFi shows it on the web: each complete block kept (as compact JSON, ```flofi) only when it is valid and every number in it is
 * grounded in `figures`, at most `MAX_VISUAL_BLOCKS`; any other block, and a block still being written at the end (a streamed answer), removed.
 * Text is untouched.
 */
export function groundedVisuals(text: string, figures: readonly GroundFigure[]): string {
  const counts = { visuals: 0, actions: 0 };
  const kept = text.replace(FENCE, (_, json: string) => {
    const visual = parseVisual(json.trim());
    if (!visual || !visualFigures(visual).every(item => figureGrounded(item.value, figures, item.percent))) return '';
    const kind = visual.type === 'actions' ? 'actions' : 'visuals';
    if (counts[kind] >= MAX_VISUAL_BLOCKS[kind]) return '';
    counts[kind] += 1;
    return `\`\`\`${VISUAL_LANGUAGE}\n${withoutOwnMarks(visual)}\n\`\`\``;
  });
  return withoutOpenFence(kept).replace(/\n{3,}/g, '\n\n').trim();
}
/**
 * A reply as the conversation's history keeps it for the model: each block replaced by a short line naming it, so the reply's own words (often
 * its question) stay within the transcript's bound. The person's chat keeps the drawn blocks.
 */
export function visualPlaceholders(text: string): string {
  return withoutOpenFence(text.replace(FENCE, (_, json: string) => {
    const visual = parseVisual(json.trim());
    if (!visual) return '';
    const title = 'title' in visual && visual.title ? `: ${visual.title}` : visual.type === 'progress' ? `: ${visual.label}` : '';
    return visual.type === 'actions' ? `[FloFi offered: ${visual.items.map(item => item.label).join(' | ')}]` : `[FloFi showed a ${visual.type}${title}]`;
  })).replace(/\n{3,}/g, '\n\n').trim();
}
/** A reply as kept in history: its quick actions are never restored (an answer button belongs to the moment it was offered). */
export function withoutActionBlocks(text: string): string {
  return text.replace(FENCE, (block, json: string) => parseVisual(json.trim())?.type === 'actions' ? '' : block).replace(/\n{3,}/g, '\n\n').trim();
}
/** A reply for a surface that shows plain text (a chat channel): no blocks at all. */
export function withoutVisuals(text: string): string {
  return withoutOpenFence(text.replace(FENCE, '')).replace(/\n{3,}/g, '\n\n').trim();
}
