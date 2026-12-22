// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-WORKFLOW-VISUAL-PRESENTATION-001: the one layout of a workflow visual — a deterministic HTML/CSS element tree with a fixed
 * size, plus its accessible text (title, one-line summary, alt description), in English or Portuguese.
 *
 *   WorkflowVisualModel ──workflowVisualLayout(model, language)──► { tree, width, height, title, summary, alt }
 *        ├── the MCP App panel paints `tree` as DOM (text through textContent, allowlisted styles only)
 *        └── `src/server/workflow-visual-image.ts` rasterizes the same `tree` to PNG for MCP image content, Telegram and WhatsApp
 *
 * Pure and deterministic: the same model and language always give the same tree, size and text. Every line has a fixed height, so the
 * size is known before rendering; long values shrink, then clip with an ellipsis (the alt text always carries them in full). Every string
 * is limited to glyphs the rasterizer's bundled font covers, so rendering never needs another font (and never reaches a network).
 * Wording is FloFi's own product vocabulary; nothing here is financial authority.
 */
import type { VisualAccount, VisualStep, VisualWarning, WorkflowVisualModel } from './workflow-visual.ts';

export type VisualLanguage = 'EN' | 'PT';
/** A layout node: a `div` with inline styles (CSS property names in camelCase, string values) and children or one text. */
export type VisualNode = { readonly type: 'div'; readonly props: { readonly style: Readonly<Record<string, string | number>>; readonly children?: readonly VisualNode[] | string } };
export type VisualLayout = { readonly tree: VisualNode; readonly width: number; readonly height: number; readonly title: string; readonly summary: string;
  readonly alt: string; readonly language: VisualLanguage };

/** Printable ASCII, Latin-1 (no soft hyphen) and the few symbols the layout uses: the glyphs of the rasterizer's bundled font (tested). */
export const VISUAL_GLYPHS = /[^\x20-\x7E\u00A0-\u00AC\u00AE-\u00FF\u2013\u2014\u2022\u2026\u2190-\u2193\u2248\u2264\u2265]/gu;
/** Any other character becomes `?`: a picture never needs a font that is not bundled. */
export const glyphSafe = (text: string) => text.replace(VISUAL_GLYPHS, '?');

const ACTIONS = {
  EN: { SWAP: 'Swap', BRIDGE: 'Bridge', SUPPLY: 'Supply', BORROW: 'Borrow', REPAY: 'Repay', WITHDRAW: 'Withdraw', ADD_LIQUIDITY: 'Add liquidity', TRANSFER: 'Transfer',
    BATCH_PAYMENT: 'Batch Payment', OTHER: 'Step' },
  PT: { SWAP: 'Trocar', BRIDGE: 'Transferir entre redes', SUPPLY: 'Depositar', BORROW: 'Pedir emprestado', REPAY: 'Reembolsar', WITHDRAW: 'Levantar',
    ADD_LIQUIDITY: 'Adicionar liquidez', TRANSFER: 'Transferir', BATCH_PAYMENT: 'Pagamento em lote', OTHER: 'Etapa' },
} as const;
/** What a picture of one action says beside the brand (its title is the amount itself). */
const EYEBROW = {
  EN: { SWAP: 'SWAP', BRIDGE: 'BRIDGE', SUPPLY: 'SUPPLY', BORROW: 'BORROW', REPAY: 'REPAYMENT', WITHDRAW: 'WITHDRAWAL', ADD_LIQUIDITY: 'LIQUIDITY', TRANSFER: 'TRANSFER',
    BATCH_PAYMENT: 'BATCH PAYMENT', OTHER: 'WORKFLOW' },
  PT: { SWAP: 'TROCA', BRIDGE: 'PONTE', SUPPLY: 'DEPÓSITO', BORROW: 'EMPRÉSTIMO', REPAY: 'PAGAMENTO DE DÍVIDA', WITHDRAW: 'SAQUE', ADD_LIQUIDITY: 'LIQUIDEZ', TRANSFER: 'ENVIO',
    BATCH_PAYMENT: 'PAGAMENTO EM LOTE', OTHER: 'FLUXO' },
} as const;
const WORDS = {
  EN: { test: 'Test funds', real: 'Real funds', money: 'Real money', steps: (n: number) => `${n} ${n === 1 ? 'step' : 'steps'}`,
    many: (n: number) => `${n}-step workflow`, upTo: 'Up to', all: 'All', expected: 'expected', slippage: 'Max slippage', range: 'Price range', recipient: 'Recipient', beneficiary: 'On behalf of',
    owner: 'Owner', connected: 'To your connected wallet', step: 'Step', on: 'on', via: 'via',
    network: 'Network', app: 'App', receives: 'Receives in', to: 'To', account: 'Wallet', wallet: 'Your wallet', paid: 'Recipients',
    total: 'Total', recipients: (n: number) => `${n} ${n === 1 ? 'recipient' : 'recipients'}`, allOrNothing: 'All or nothing: one wallet authorization',
    warnings: { REAL_FUNDS: 'Real funds: this workflow uses a mainnet', DEBT_REMAINS: 'Debt remains after the swap',
      SEQUENCE_NOT_EXECUTABLE: 'This sequence cannot run as one workflow yet', SEQUENCE_STEP_BY_STEP: 'Runs step by step: each step after the previous one settles',
      BATCH_PAYMENT_ALL_OR_NOTHING: 'All or nothing: every payment in one wallet authorization',
    } satisfies Record<VisualWarning, string>,
    footer: 'Review and sign in FloFi · nothing is authorized yet', reference: 'Workflow', alt: 'FloFi workflow' },
  PT: { test: 'Fundos de teste', real: 'Fundos reais', money: 'Dinheiro real', steps: (n: number) => `${n} ${n === 1 ? 'etapa' : 'etapas'}`,
    many: (n: number) => `Fluxo de ${n} etapas`, upTo: 'Até', all: 'Tudo', expected: 'esperado', slippage: 'Diferença máx.', range: 'Faixa de preço', recipient: 'Destinatário', beneficiary: 'Em nome de',
    owner: 'Titular', connected: 'Para a sua carteira conectada', step: 'Etapa', on: 'na', via: 'via',
    network: 'Rede', app: 'App', receives: 'Recebe em', to: 'Para', account: 'Carteira', wallet: 'Sua carteira', paid: 'Destinatários',
    total: 'Total', recipients: (n: number) => `${n} ${n === 1 ? 'destinatário' : 'destinatários'}`, allOrNothing: 'Tudo ou nada: uma só autorização da carteira',
    warnings: { REAL_FUNDS: 'Fundos reais: este fluxo usa uma mainnet', DEBT_REMAINS: 'A dívida continua após a troca',
      SEQUENCE_NOT_EXECUTABLE: 'Esta sequência ainda não roda como um fluxo único', SEQUENCE_STEP_BY_STEP: 'Roda etapa por etapa: cada uma após a anterior se concluir',
      BATCH_PAYMENT_ALL_OR_NOTHING: 'Tudo ou nada: todos os pagamentos em uma só autorização',
    } satisfies Record<VisualWarning, string>,
    footer: 'Revise e assine no FloFi · nada está autorizado ainda', reference: 'Fluxo', alt: 'Fluxo FloFi' },
} as const;

/** Basis points as a percentage, exactly (50 → 0.5, 5 → 0.05, 125 → 1.25). */
export function percentOfBps(bps: number): string {
  const whole = Math.floor(bps / 100), fraction = String(bps % 100).padStart(2, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}
const shortHash = (hash: string) => /^0x[0-9a-f]{64}$/.test(hash) ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : '';
const amountText = (s: VisualStep, language: VisualLanguage) => {
  if (!s.amounts.length) return '';
  const amounts = s.amounts.map(a => `${a.amount} ${a.asset}`).join(' + ');
  if (s.amountKind === 'MAXIMUM') return `${WORDS[language].upTo} ${amounts}`;
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a "Withdraw all" moves the whole position; its amount is only the one expected.
  if (s.amountKind === 'EXPECTED') return `${WORDS[language].all} (${WORDS[language].expected} ${amounts})`;
  // A Batch Payment's amount is the exact total of its payments (each payment is its own fact).
  if (s.payments) return `${WORDS[language].total} ${amounts}`;
  return s.toAsset ? `${amounts} → ${s.toAsset}` : amounts;
};
const networkText = (s: VisualStep) => s.toNetwork ? `${s.network} → ${s.toNetwork}` : s.network;
const accountText = (account: VisualAccount, language: VisualLanguage) => {
  const w = WORDS[language];
  switch (account.role) {
    case 'CONNECTED_WALLET': return w.connected;
    case 'RECIPIENT': return `${w.recipient} ${account.address}`;
    case 'BENEFICIARY': return `${w.beneficiary} ${account.address}`;
    case 'OWNER': return `${w.owner} ${account.address}`;
    case 'RECIPIENTS': return w.recipients(account.count);
  }
};
const sameAccount = (a: VisualAccount | null, b: VisualAccount | null) => JSON.stringify(a) === JSON.stringify(b);
/**
 * The facts of one step that the IR states; `previous` lets a repeated account (the lending composition's owner) be shown once. A Batch Payment states how
 * many recipients it pays, that it is all or nothing (unless the whole workflow is that batch and its warning already says so) and then every payment, in
 * order (never deduplicated against another card: each batch names its own). Its payments are always the last facts.
 */
function factsOf(s: VisualStep, previous: VisualStep | null, language: VisualLanguage, model: WorkflowVisualModel, drawn = false): string[] {
  const w = WORDS[language], facts: string[] = [], percentText = (bps: number) => drawn ? decimals(percentOfBps(bps), language) : percentOfBps(bps);
  if (s.range) facts.push(`${w.range} ${s.range.lower} – ${s.range.upper} ${s.range.unit}`);
  if (s.slippageBps !== null) facts.push(`${w.slippage} ${percentText(s.slippageBps)}%`);
  if (s.account && (s.account.role === 'RECIPIENTS' || !(previous && sameAccount(previous.account, s.account)))) facts.push(accountText(s.account, language));
  if (s.allOrNothing && !model.warnings.includes('BATCH_PAYMENT_ALL_OR_NOTHING')) facts.push(w.allOrNothing);
  const asset = s.amounts[0]?.asset ?? '';
  for (const p of s.payments ?? []) facts.push(`${p.amount} ${asset} → ${p.recipient}`);
  return facts;
}
const headline = (s: VisualStep, language: VisualLanguage) => ACTIONS[language][s.action];

/** Decimal strings as the picture's language writes them (`0.1` · `0,1`): the exact digits, never rounded or grouped. The text keeps the canonical ones. */
const decimals = (value: string, language: VisualLanguage) => language === 'PT' ? value.replace('.', ',') : value;
const localized = (model: WorkflowVisualModel, language: VisualLanguage): WorkflowVisualModel => language === 'EN' ? model : { ...model, steps: model.steps.map(s => ({ ...s,
  amounts: s.amounts.map(a => ({ ...a, amount: decimals(a.amount, language) })), range: s.range && { ...s.range, lower: decimals(s.range.lower, language), upper: decimals(s.range.upper, language) },
  ...s.payments ? { payments: s.payments.map(p => ({ ...p, amount: decimals(p.amount, language) })) } : {} })) };
/** The table of a one-action picture: label and value, only what the IR states (a Batch Payment's payments come last, one row each). */
function rowsOf(s: VisualStep, language: VisualLanguage): (readonly [label: string, value: string])[] {
  const w = WORDS[language], rows: (readonly [string, string])[] = [[w.network, networkText(s)]];
  if (s.provider) rows.push([w.app, s.provider]);
  if (s.range) rows.push([w.range, `${s.range.lower} – ${s.range.upper} ${s.range.unit}`]);
  if (s.slippageBps !== null) rows.push([w.slippage, `${decimals(percentOfBps(s.slippageBps), language)}%`]);
  switch (s.account?.role) {
    // A deposit or a repayment is paid by the wallet, never received by it.
    case 'CONNECTED_WALLET': rows.push([s.action === 'SUPPLY' || s.action === 'REPAY' ? w.account : w.receives, w.wallet]); break;
    case 'RECIPIENT': rows.push([s.action === 'TRANSFER' ? w.to : w.receives, s.account.address]); break;
    case 'BENEFICIARY': rows.push([w.beneficiary, s.account.address]); break;
    case 'OWNER': rows.push([w.owner, s.account.address]); break;
    case 'RECIPIENTS': rows.push([w.paid, String(s.account.count)]); break;
  }
  for (const p of s.payments ?? []) rows.push([p.recipient, `${p.amount} ${s.amounts[0]?.asset ?? ''}`]);
  return rows;
}

/** The title, one-line summary and full alt description of a model: also the text fallback where a picture cannot be shown. */
export function workflowVisualText(model: WorkflowVisualModel, language: VisualLanguage): { readonly title: string; readonly summary: string; readonly alt: string;
  readonly lines: readonly string[] } {
  const w = WORDS[language], n = model.steps.length;
  const title = n === 0 ? w.alt : n <= 3 ? model.steps.map(s => headline(s, language)).join(' → ') : w.many(n);
  const funds = model.fundsClass === 'REAL_FUNDS' ? w.real : w.test;
  const summary = [title, funds, w.steps(n), model.networks.join(' · ')].filter(Boolean).join(' · ');
  const lines = model.steps.map((s, i) => {
    const facts = factsOf(s, model.steps[i - 1] ?? null, language, model), amount = amountText(s, language);
    return `${s.index}. ${headline(s, language)}${s.provider ? ` (${s.provider})` : ''}${amount ? ` · ${amount}` : ''} · ${networkText(s)}${facts.length ? ` · ${facts.join(' · ')}` : ''}`;
  });
  const alt = [`${w.alt}: ${title}. ${funds} · ${w.steps(n)}.`, ...lines.map(l => `${l}.`), ...model.warnings.map(x => `${w.warnings[x]}.`), `${w.footer}.`,
    shortHash(model.workflowHash) ? `${w.reference} ${shortHash(model.workflowHash)}.` : ''].filter(Boolean).join(' ');
  return { title: glyphSafe(title), summary: glyphSafe(summary), alt: glyphSafe(alt), lines: lines.map(glyphSafe) };
}

// BUILD-FLOFI-PRODUCT-FIX-002 (P07): the current FloFi Design System (V2) light tokens (`src/appv2/tokens.css`: bg, paper, line, ink/navy, muted, blue,
// blue-soft, red, amber, soft) and its radii (sm 10, md 14, pill), so a Telegram or WhatsApp picture looks like the workflow cards people see in FloFi.
// The face stays the rasterizer's bundled one: the product's Outfit files are WOFF2, which the rasterizer cannot read (and it never fetches a font).
const C = { page: '#F7F9FC', card: '#FFFFFF', ink: '#041B3D', muted: '#4B5B73', line: '#D9E2EC', blue: '#2343D9', blueSoft: '#E9EDFD',
  amber: '#8A5A00', amberSoft: '#FFF4E0', chip: '#F5F8FB' } as const;
/**
 * The layout's base width: phone-first, so a chat bubble (~330 pt) or a narrow panel shows it at about two thirds of its size and the
 * smallest text stays near 10 pt. The PNG scales it to 1080 px; the panel scales it to its frame.
 */
export const VISUAL_BASE_WIDTH = 480;
const M = { pad: 20, eyebrow: 18, titleTop: 8, heading: 36, headerGap: 16, cardPad: 14, cardSide: 14, compactPad: 10, title: 24, amount: 28, network: 20, fact: 20, connector: 26,
  compactConnector: 18, gap: 10, row: 22, rowGap: 8, tableSide: 16, note: 34, noteGap: 8, below: 16, pill: 28, badge: 28 } as const;
const MAX_FACTS = 3, COMPACT_AFTER = 4;

const px = (value: number, scale: number) => `${Math.round(value * scale * 100) / 100}px`;
const clip = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;
type Box = Record<string, string | number>;
const div = (style: Box, children: readonly VisualNode[] | string): VisualNode => ({ type: 'div', props: { style: { display: 'flex', ...style }, children } });
/** One fixed-height line of text: never wraps; overflow ends in an ellipsis. */
function line(text: string, size: number, height: number, color: string, scale: number, extra: Box = {}): VisualNode {
  return div({ height: px(height, scale), lineHeight: px(height, scale), fontSize: px(size, scale), color, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
    ...extra }, glyphSafe(text));
}
/** The amount line keeps the exact amount readable: a long value is set smaller before anything is clipped. */
const amountSize = (text: string) => text.length <= 24 ? 22 : text.length <= 32 ? 18 : 15;
/** The title steps down the same way. */
const titleSize = (text: string) => text.length <= 24 ? 30 : text.length <= 34 ? 21 : 15;
const TITLE_MAX = 52;

function card(s: VisualStep, facts: readonly string[], language: VisualLanguage, compact: boolean, scale: number): { node: VisualNode; height: number } {
  const amount = amountText(s, language), network = networkText(s), pad = compact ? M.compactPad : M.cardPad;
  const rows: VisualNode[] = [];
  const head = [line(headline(s, language), 19, M.title, C.ink, scale, { flexShrink: 0 })];
  // A leading space would be trimmed by the layout engine: the separator keeps its distance with a margin instead.
  if (s.provider) head.push(line(`· ${s.provider}`, 17, M.title, C.muted, scale, { flexShrink: 1, marginLeft: px(6, scale) }));
  rows.push(div({ flexDirection: 'row', alignItems: 'center', height: px(M.title, scale), overflow: 'hidden' }, head));
  let height = M.title;
  if (compact) {
    const text = [amount, network].filter(Boolean).join(' · ');
    rows.push(line(clip(text, 46), 15, M.network, C.ink, scale)); height += M.network;
    // A compact Batch Payment card (more than four cards) keeps its total (above), its recipient count and its all-or-nothing mark, never its payments:
    // the text alternative (`alt`) always lists every payment.
    if (s.payments) for (const fact of facts.slice(0, facts.length - s.payments.length)) { rows.push(line(clip(fact, 46), 15, M.fact, C.muted, scale)); height += M.fact; }
  } else {
    if (amount) { rows.push(line(clip(amount, 44), amountSize(amount), M.amount, C.ink, scale)); height += M.amount; }
    rows.push(line(clip(network, 46), 15, M.network, C.muted, scale)); height += M.network;
    // A full-size Batch Payment card shows every fact: its recipient count, its all-or-nothing mark and every payment (at most 8).
    for (const fact of facts.slice(0, s.payments ? facts.length : MAX_FACTS)) { rows.push(line(clip(fact, 46), 15, M.fact, C.muted, scale)); height += M.fact; }
  }
  height += 2 * pad + 2;
  const badge = div({ width: px(M.badge, scale), height: px(M.badge, scale), borderRadius: px(10, scale), backgroundColor: C.blueSoft, color: C.blue,
    fontSize: px(15, scale), fontWeight: 600, alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginRight: px(M.gap, scale) }, String(s.index));
  const node = div({ flexDirection: 'row', alignItems: 'flex-start', height: px(height, scale), padding: `${px(pad, scale)} ${px(M.cardSide, scale)}`, backgroundColor: C.card,
    border: `${px(1, scale)} solid ${C.line}`, borderRadius: px(14, scale) }, [badge, div({ flexDirection: 'column', flexGrow: 1, flexShrink: 1, minWidth: '0px' }, rows)]);
  return { node, height };
}
/** The link between two steps that depend on each other: a short line and an arrow under the step numbers; a plain gap otherwise. */
function connector(linked: boolean, compact: boolean, scale: number): { node: VisualNode; height: number } {
  const height = compact ? M.compactConnector : M.connector, left = M.cardSide + M.badge / 2 - 8;
  if (!linked) return { node: div({ height: px(height, scale) }, []), height };
  return { height, node: div({ flexDirection: 'column', alignItems: 'center', width: px(16, scale), height: px(height, scale), marginLeft: px(left, scale) }, [
    div({ width: px(2, scale), height: px(height - 16, scale), backgroundColor: C.line }, []),
    line('↓', 14, 16, C.blue, scale, { justifyContent: 'center', width: px(16, scale) })] ) };
}
/** The one-action table: a white card of label and value rows, the value set at the end of its row. */
function table(rows: readonly (readonly [string, string])[], scale: number): { node: VisualNode; height: number } {
  const height = rows.length * M.row + (rows.length - 1) * M.rowGap + 2 * M.cardPad + 2;
  return { height, node: div({ flexDirection: 'column', height: px(height, scale), padding: `${px(M.cardPad, scale)} ${px(M.tableSide, scale)}`, backgroundColor: C.card,
    border: `${px(1, scale)} solid ${C.line}`, borderRadius: px(14, scale) }, rows.map(([label, value], i) => div({ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    height: px(M.row, scale), marginTop: px(i ? M.rowGap : 0, scale) }, [line(label, 16, M.row, C.muted, scale, { flexShrink: 0, marginRight: px(12, scale) }),
    line(clip(value, 40), value.length <= 28 ? 16 : 13, M.row, C.ink, scale, { flexShrink: 1, minWidth: '0px' })]))) };
}
/** Whether the money is real, once, at the end of the picture: amber with its dot for real money, neutral for test funds. */
function fundsPill(model: WorkflowVisualModel, language: VisualLanguage, scale: number): VisualNode {
  const real = model.fundsClass === 'REAL_FUNDS', color = real ? C.amber : C.muted;
  return div({ flexDirection: 'row', height: px(M.pill, scale), marginTop: px(M.below, scale) }, [
    div({ flexDirection: 'row', alignItems: 'center', height: px(M.pill, scale), padding: `0px ${px(12, scale)}`, borderRadius: px(999, scale), backgroundColor: real ? C.amberSoft : C.chip }, [
      div({ width: px(7, scale), height: px(7, scale), borderRadius: px(999, scale), backgroundColor: color, marginRight: px(7, scale) }, []),
      line(real ? WORDS[language].money : WORDS[language].test, 14, M.pill, color, scale)])]);
}

/**
 * The picture of a workflow: one deterministic tree at `scale` × the base size (1 for the panel, 2.25 for a 1080-px PNG). One action is its amount and a
 * short table; several are one card each, in order. Neither shows the workflow's hash or a call to sign: the text alternative carries the reference, and
 * the message, or FloFi's review, the next step.
 */
export function workflowVisualLayout(model: WorkflowVisualModel, language: VisualLanguage, scale = 1): VisualLayout {
  const w = WORDS[language], text = workflowVisualText(model, language), compact = model.steps.length > COMPACT_AFTER, shown = localized(model, language);
  const linked = (from: string, to: string) => model.connections.some(c => c.from === from && c.to === to);
  const single = shown.steps.length === 1 ? shown.steps[0]! : null, title = single && amountText(single, language) || text.title;
  const header = div({ flexDirection: 'column', height: px(M.eyebrow + M.titleTop + M.heading, scale), marginBottom: px(M.headerGap, scale) }, [
    line(`FLOFI · ${EYEBROW[language][single?.action ?? 'OTHER']}`, 14, M.eyebrow, C.blue, scale, { letterSpacing: px(1.1, scale) }),
    line(clip(title, TITLE_MAX), titleSize(title), M.heading, C.ink, scale, { marginTop: px(M.titleTop, scale) })]);
  const body: VisualNode[] = [];
  let height = M.pad + M.eyebrow + M.titleTop + M.heading + M.headerGap;
  if (single) { const facts = table(rowsOf(single, language), scale); body.push(facts.node); height += facts.height; }
  else shown.steps.forEach((s, i) => {
    if (i > 0) { const c = connector(linked(shown.steps[i - 1]!.id, s.id), compact, scale); body.push(c.node); height += c.height; }
    const c = card(s, factsOf(s, shown.steps[i - 1] ?? null, language, shown, true), language, compact, scale);
    body.push(c.node); height += c.height;
  });
  // Real money is the pill's; every other note keeps its own line.
  const notes = model.warnings.filter(x => x !== 'REAL_FUNDS').map((x, i) => {
    const tone = x === 'DEBT_REMAINS' ? { color: C.amber, background: C.amberSoft } : { color: C.blue, background: C.blueSoft };
    height += (i ? M.noteGap : M.below) + M.note;
    return div({ height: px(M.note, scale), alignItems: 'center', padding: `0px ${px(12, scale)}`, borderRadius: px(10, scale), backgroundColor: tone.background,
      marginTop: px(i ? M.noteGap : M.below, scale) }, [line(w.warnings[x], w.warnings[x].length > 50 ? 14 : 15, M.note, tone.color, scale)]);
  });
  height += M.below + M.pill + M.pad;
  const width = VISUAL_BASE_WIDTH;
  const tree = div({ flexDirection: 'column', width: px(width, scale), height: px(height, scale), padding: px(M.pad, scale), backgroundColor: C.page, fontFamily: 'Geist, system-ui, sans-serif' },
    [header, div({ flexDirection: 'column' }, body), ...notes, fundsPill(model, language, scale)]);
  return { tree, width: Math.round(width * scale), height: Math.round(height * scale), title: text.title, summary: text.summary, alt: text.alt, language };
}
