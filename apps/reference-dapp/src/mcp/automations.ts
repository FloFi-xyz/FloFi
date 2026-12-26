// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The MCP surface of FloFi's automations: READ-ONLY. `list_automation_types` states what automations are and how they are authorized (static,
 * FloFi's own copy); `get_automation_status` reads the owner's own rules through the Automations BFF read path — `overview`, or one rule's
 * `history` — and explains them with the shared, FloFi-authored copy of `automations/explain.ts`.
 *
 * Owners are wallets (`{namespace, address}`): an OAuth account's proven, revocable wallet links (`/connections`), or a static developer
 * credential's operator-granted EVM wallets. Each read is made AS exactly one of them, with exactly those wallets as the verified principals
 * (`automationOperation` refuses any other owner), so another owner's rule answers NOT FOUND exactly like an id that does not exist.
 *
 * The port has no other method: nothing here creates, pauses, resumes, archives, replaces, rebinds, dismisses or opens an automation, mints an
 * approval link, reads a balance or signs anything. Those are the owner's, in the FloFi app.
 */
import { EXECUTION_ROUTES } from '../automations/assets.ts';
import { SUPPLY_NETWORKS, SUPPLY_PROTOCOL } from '../automations/supply.ts';
import { AUTOMATION_KINDS, EXECUTION_MODE, type AutomationKind } from '../automations/definition.ts';
import { AUTOMATION_FAQ_TOPICS, automationFaq, explainRuleStatusForModel, expressionLine, KIND_LABEL, observedLines, OUTCOME_LABEL, ruleKindLabel, ruleSummary, STATE_LABEL, watchesWallet, type Language } from '../automations/explain.ts';
import { predicatesOf, publicReport } from '../automations/expression.ts';
import { GUARDIAN_TYPES, guardianText, guardianTypeText } from '../automations/guardian.ts';
import { walletOffset } from '../automations/guardian-evaluator.ts';
import { latestSlotAtOrBefore, nextPriceCheck, nextSlotAfter } from '../automations/schedule.ts';
import type { OverviewView, RuleHistoryView, RuleView } from '../automations/views.ts';
import { typeLabel } from '../domain/guardian-view.ts';
import { platformAnswer } from '../domain/intelligence/platform-guide.ts';
import { translate } from '../i18n/translate.ts';
import { refuse } from '../platform/refusal.ts';
import type { McpWalletOwner } from './config.ts';
import { MARKET_SOURCE, untrustedText } from './market.ts';
import { budgetTransport, DeadlineError, isDeadlineError, MCP_UPSTREAM_TIMEOUTS, withinBudget, type RequestBudget } from './deadline.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type AutomationRead<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
/**
 * The read-only automation port of one MCP request. `principals` are the wallets the caller may read as; `owner` must be one of them. Injectable
 * (`GatewayOptions.automations`) so tests need no PostgreSQL and no network.
 */
export type AutomationReadPort = {
  readonly overview: (owner: McpWalletOwner, principals: readonly McpWalletOwner[]) => Promise<AutomationRead<OverviewView>>;
  readonly history: (owner: McpWalletOwner, ruleId: string, principals: readonly McpWalletOwner[]) => Promise<AutomationRead<RuleHistoryView>>;
};
/** The id `typedId('aut')` gives a rule (`automations/runtime.ts`). */
export const AUTOMATION_RULE_ID = '^aut_[a-z2-7]{26}$';

/**
 * The deployment's port: the Automations BFF read path (`server/automation-operation.ts`) — in process on an embedded runtime, forwarded to the
 * API (`POST /v1/automations/overview|history` with the owner in the server-to-server header) on the remote one. Remote reads also stop with the
 * request's budget. Loaded on first use: an MCP request that reads no automation never loads the automation service.
 */
export function deploymentAutomationReader(env: Env, budget?: RequestBudget): AutomationReadPort {
  const seams = (principals: readonly McpWalletOwner[]) => ({ principals: async () => principals, env, ...budget ? { transport: budgetTransport(budget) } : {} });
  const operation = async () => (await import('../server/automation-operation.ts')).automationOperation;
  return {
    overview: async (owner, principals) => (await operation())<OverviewView>('overview', [], owner, seams(principals)),
    history: async (owner, ruleId, principals) => (await operation())<RuleHistoryView>('history', [ruleId], owner, seams(principals)),
  };
}

// ── list_automation_types (static) ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** The Automations workspace's own description of each kind (catalog keys; Portuguese in the central catalog). */
const KIND_DESCRIPTION: Readonly<Record<AutomationKind, string>> = Object.freeze({ SCHEDULED_DCA: 'Prepares a buy, a deposit in Aave V3, or an operation or workflow you already make in FloFi, on the days you choose.',
  PRICE_TRIGGER: 'Prepares a buy or a sell, or only tells you, when a price or several conditions you choose are met.', DAILY_WATCH: 'Tells you regularly how the assets you choose are doing.' });
export const AUTOMATION_MANAGEMENT: Readonly<Record<Language, string>> = Object.freeze({
  EN: 'Creating, activating, pausing, resuming, archiving or changing an automation is done only by its owner in the FloFi app (Automations page), with the owner\'s own confirmation. A condition, whether one price or several parts joined by AND, OR and NOT, can be read here and is written in FloFi: in its chat or on its Automations page. This MCP server cannot create, change, pause, resume, archive or approve automations, and it never moves funds or signs.',
  PT: 'Criar, ativar, pausar, retomar, arquivar ou alterar uma automação é feito apenas pelo dono no app da FloFi (página Automações), com a confirmação do próprio dono. Uma condição, de um só preço ou de várias partes unidas por E, OU e NÃO, pode ser lida aqui e é escrita no FloFi: no chat ou na página Automações. Este servidor MCP não pode criar, alterar, pausar, retomar, arquivar nem aprovar automações, e nunca move fundos nem assina.',
});
/** CG-008: how a token by network and exact address is monitored (static, FloFi's own copy). */
export const MARKET_MONITORING: Readonly<Record<Language, Readonly<Record<string, string>>>> = Object.freeze({
  EN: { subjects: 'Mainnet tokens by network and exact ERC-20 contract, or Solana tokens by exact mint, as discover_tokens, research_token, compare_tokens and analyze_portfolio return them.',
    conditions: 'A price above or below a value you choose, or a rise or a drop of a percentage from a reference price you choose; a watch, or a purchase of a fixed amount, every day, every week, every two weeks, every month or on days and times you choose.',
    frequency: 'Checked at the interval you choose (every 5 to 1440 minutes; a watch or a recurring purchase at its scheduled time): periodic reads, not real-time streaming.',
    freshness: 'CoinGecko onchain reference price (GeckoTerminal), used only when at most 5 minutes old; a stale, failed or rate-limited read changes nothing. A recurring purchase is prepared at its time without a price check.',
    action: 'Notify only, or prepare a supported catalog swap or Jupiter swap of that exact token that you then review and sign. A market condition alone never authorizes spending. A single price condition can trigger a supported ERC-20 transfer if automatic mode is available and you have signed its limits in FloFi.',
    creation: 'Created in the FloFi app or its web chat by the owner; this MCP server reads their status only.' },
  PT: { subjects: 'Tokens pela rede e contrato ERC-20 exato ou tokens da Solana pelo mint exato, como discover_tokens, research_token, compare_tokens e analyze_portfolio os retornam.',
    conditions: 'Um preço acima ou abaixo de um valor que você escolhe, ou uma alta ou queda de uma porcentagem a partir de um preço de referência que você escolhe; uma ronda, ou uma compra de valor fixo, todo dia, toda semana, a cada duas semanas, todo mês ou em dias e horários que você escolhe.',
    frequency: 'Verificado no intervalo que você escolhe (a cada 5 a 1440 minutos; uma ronda ou uma compra recorrente no horário agendado): leituras periódicas, não um fluxo em tempo real.',
    freshness: 'Preço de referência onchain da CoinGecko (GeckoTerminal), usado só com no máximo 5 minutos; uma leitura desatualizada, com falha ou limitada não muda nada. Uma compra recorrente é preparada no horário dela, sem checar o preço.',
    action: 'Só avisar, ou preparar uma troca pelo catálogo compatível ou na Jupiter desse token exato que você revisa e assina. Uma condição de mercado por si só nunca autoriza gastos. Uma condição de preço pode acionar uma transferência ERC-20 compatível se o modo automático estiver disponível e você tiver assinado os limites no FloFi.',
    creation: 'Criado no app da FloFi ou no seu chat web pelo dono; este servidor MCP só lê o status.' },
});
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001: what one condition can combine (static, FloFi's own copy). */
export const CONDITION_EXPRESSIONS: Readonly<Record<Language, Readonly<Record<string, string>>>> = Object.freeze({
  EN: { combine: 'Up to 8 comparisons joined with AND, OR and NOT, a daily time window, and a comparison that must hold at every check for a time you choose.',
    values: 'Asset and token prices, price changes and differences, a stablecoin\'s distance from $1, market APY and TVL, how a price moved over a stated number of days (change, volatility, EWMA volatility, beta), and the owner\'s own balances, on one network or added over all of them, positions and debt. Private balances are not read.',
    unknown: 'A value that is missing, failed or too old is unknown. An unknown condition changes nothing and proposes nothing.',
    authorization: 'When the owner opens a proposal FloFi reads the condition again and refuses if it is no longer met or cannot be read. The owner reviews and signs every time.',
    privacy: 'Values read in the owner\'s wallet, whether a condition on them is met and the proposals it made are shown only in the FloFi app, never here.' },
  PT: { combine: 'Até 8 comparações unidas com E, OU e NÃO, uma janela de horário diária e uma comparação que precisa valer em todas as verificações por um tempo que você escolhe.',
    values: 'Preços de ativos e tokens, variações e diferenças de preço, a distância de uma stablecoin até $1, APY e TVL de mercados, como um preço se moveu em um número de dias informado (variação, volatilidade, volatilidade EWMA, beta), e os saldos do próprio dono, em uma rede ou somados em todas, posições e dívidas. Saldos privados não são lidos.',
    unknown: 'Um valor ausente, com falha ou antigo demais é desconhecido. Uma condição desconhecida não muda nada e não propõe nada.',
    authorization: 'Quando o dono abre uma proposta, o FloFi lê a condição de novo e recusa se ela não vale mais ou não pode ser lida. O dono revisa e assina todas as vezes.',
    privacy: 'Valores lidos na carteira do dono, se uma condição sobre eles é atendida e as propostas que ela criou aparecem só no app da FloFi, nunca aqui.' },
});
/** BUILD-FLOFI-POSITION-GUARDIAN-001: what a Guardian is (static, FloFi's own copy). */
const GUARDIANS: Readonly<Record<Language, Readonly<Record<string, string>>>> = Object.freeze({
  EN: { what: 'An automation that watches each of the owner\'s own positions or assets by itself: loans, liquidity pools, stablecoins, deposits, idle balances and fees to collect.',
    modes: 'MONITOR records. NOTIFY also tells the owner. PREPARE also offers a workflow, built from the position when the owner opens it, then simulated, reviewed and signed by the owner.',
    here: 'list_guardians and get_guardian read them; draft_guardian and propose_guardian_change return a link the owner confirms in FloFi. What a Guardian found is shown only in the FloFi app.' },
  PT: { what: 'Uma automação que acompanha cada posição ou ativo do próprio dono: empréstimos, pools de liquidez, stablecoins, depósitos, saldo parado e taxas a coletar.',
    modes: 'MONITOR registra. NOTIFY também avisa o dono. PREPARE também oferece um fluxo, montado a partir da posição quando o dono o abre, e depois simulado, revisado e assinado pelo dono.',
    here: 'list_guardians e get_guardian os leem; draft_guardian e propose_guardian_change devolvem um link que o dono confirma no FloFi. O que um Guardian encontrou aparece só no app da FloFi.' },
});
/** What FloFi's automations are and how each occurrence is authorized. No user data, no network. */
export function automationTypes(language: Language) {
  return {
    mainnetRoutes: { requiresWalletApproval: true, availability: 'CHECK_IN_FLOFI', solana: { provider: 'Jupiter', pair: ['USDC', 'SOL'] },
      bitcoin: { provider: 'Relay', asset: 'BTC', recipientRequired: true, saleWallet: 'UniSat, Xverse or Leather',
        stablecoins: EXECUTION_ROUTES.BTC.map(({ network, quote }) => ({ network, asset: quote })) } },
    // KAN-114: only a schedule repeats a deposit, in the registry's own markets. Which reserves are open is live: they are chosen in FloFi.
    recurringDeposits: { protocol: SUPPLY_PROTOCOL, networks: SUPPLY_NETWORKS, availability: 'CHECK_IN_FLOFI', requiresWalletApproval: true },
    // BUILD-FLOFI-AUTOMATION-COMPLETE-001: what an owner makes by hand is repeated whole, a step at a time, each one signed by them. What it holds, and its recipients, are shown only in FloFi.
    repeatedOperations: { actions: ['transfer', 'batch_payment', 'bridge', 'swap', 'supply', 'withdraw', 'borrow', 'repay', 'add_liquidity'], maxSteps: 8, schedules: ['DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'CUSTOM'], alsoOnCondition: true, availability: 'CHECK_IN_FLOFI', requiresWalletApproval: true },
    marketMonitoring: { priceSource: { ...MARKET_SOURCE, referencePrice: true, realTime: false, maxAgeSeconds: 300 }, ...MARKET_MONITORING[language] },
    conditionExpressions: CONDITION_EXPRESSIONS[language], guardians: { ...GUARDIANS[language], types: GUARDIAN_TYPES.map(type => ({ type, label: guardianTypeText(type, language) })) },
    kinds: AUTOMATION_KINDS.map(kind => ({ kind, label: translate(language, kind === 'SCHEDULED_DCA' ? 'Recurring buy or deposit' : KIND_LABEL[kind]), description: translate(language, KIND_DESCRIPTION[kind]) })),
    executionMode: { mode: EXECUTION_MODE, label: translate(language, 'Ask me before every execution'), description: automationFaq('AUTHORIZATION', language) },
    // ADR-0012: an assistant can explain it. Granting, resuming and revoking it is done by the owner, in FloFi.
    delegatedExecution: { available: false as const, reason: 'AUTHORIZED_IN_FLOFI_ONLY' as const, description: automationFaq('DELEGATION_STATUS', language), mode: 'DELEGATED_WITH_LIMITS', deployment: 'CHECK_IN_FLOFI' },
    faq: AUTOMATION_FAQ_TOPICS.map(topic => ({ topic, answer: automationFaq(topic, language) })),
    // The Automations page, as FloFi's platform guide names it (a relative path on FloFi's own website).
    management: AUTOMATION_MANAGEMENT[language], link: platformAnswer('AUTOMATIONS', language, 'MCP').link,
  };
}

// ── get_automation_status ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const label = (language: Language, table: Readonly<Record<string, string>>, code: string | null) => code === null ? null : table[code] ? translate(language, table[code]!) : code;
/**
 * A Guardian as an app outside FloFi may know it: without its name, which by default says what the person holds in the words of whoever made the token, and with its condition as it was set, without
 * the asset its last check found. Every answer here and in `guardians.ts` is made from this one. Any other rule is as it was.
 */
export function publicRule<T extends RuleView>(rule: T): T {
  if (rule.guardian === undefined) return rule;
  const { guardian } = rule, text = (language: Language) => guardianText(guardian!.expression, language, null, rule.timezone).replace(/ {2,}/g, ' ').trim();
  return { ...rule, name: '', ...guardian ? { guardian: { ...guardian, text: { EN: text('EN'), PT: text('PT') } } } : {} };
}
/**
 * One rule as FloFi's own records state it, with FloFi's explanation. Never an approval link, a balance or another owner's data. For a condition on the owner's own wallet, and for a Guardian,
 * the outcome of its checks and its proposals are left out as well (`withheld`): beside the person's number, each one says on which side of it their money was. What the
 * owner has to do about the rule (`attention`) stays.
 */
function ruleStatus(owner: McpWalletOwner, read: RuleView, history: RuleHistoryView | null, language: Language) {
  const stored = publicRule(read);
  // A Guardian is told by its settings only (`guardians.ts` has the rest): also when it was checked says how near it is to alerting.
  const withheld = watchesWallet(stored), checks = stored.guardian === undefined ? null : ordinaryChecks(owner, stored), rule = checks ? { ...stored, lastEvaluationAt: checks.last, nextEvaluationAt: checks.next } : stored;
  return { ruleId: rule.ruleId, name: rule.guardian === undefined ? rule.name : typeLabel({ guardian: rule.guardian }, language), kind: rule.kind, kindLabel: translate(language, ruleKindLabel(rule)), state: rule.state,
    stateLabel: label(language, STATE_LABEL, rule.state), executionMode: rule.executionMode, owner: { namespace: owner.namespace, address: owner.address },
    ...rule.guardian ? { guardianId: rule.guardian.id } : {},
    summary: ruleSummary(rule, language, { masked: true }), nextEvaluationAt: rule.nextEvaluationAt, lastEvaluationAt: rule.lastEvaluationAt,
    lastOutcome: withheld ? null : rule.lastOutcome, lastOutcomeLabel: withheld ? translate(language, 'Shown only in the FloFi app') : rule.executionMode === 'DELEGATED_WITH_LIMITS' && rule.lastOutcome === 'TRIGGERED' ? (language === 'PT' ? 'Execução automática na fila' : 'Automatic run queued') : label(language, OUTCOME_LABEL, rule.lastOutcome),
    attention: rule.attention, pendingProposals: withheld ? null : rule.pending, expiresAt: rule.expiresAt,
    ...marketOf(rule), ...conditionOf(rule, language),
    // Overview: the rule's own history and proposals were not read, and the explanation says so instead of guessing.
    explanation: explainRuleStatusForModel(rule, history?.entries ?? null, history?.occurrences ?? null, language).text };
}
/**
 * A condition expression as FloFi words it and what its latest evaluation read. This answer reaches an AI model, so a figure of the owner's own wallet, why there is none,
 * whether a comparison with one holds and whether the whole condition does are left out (`publicReport`): the owner reads them in the app.
 */
function conditionOf(rule: RuleView, language: Language) {
  if (rule.expression === undefined) return {};
  const report = rule.expression && rule.report ? publicReport(rule.report) : null;
  return { condition: { text: expressionLine(rule, language), checkEveryMinutes: rule.expression?.checkEveryMinutes ?? null, truth: report?.truth ?? null, evaluatedAt: report?.asOf ?? null,
    values: rule.expression && rule.report ? observedLines(rule.expression, rule.report, language) : [], comparisons: report?.leaves.map(({ metric, truth, observedAt, source, private: withheld }) =>
      ({ metric: metric ?? 'TIME_WINDOW', truth, observedAt, source, withheld })) ?? [] } };
}
/**
 * CG-008: a rule on Solana tokens by exact mint: each token's canonical identity (with the `strategyAsset` the market tools and compose_strategy use),
 * where its price comes from and how often it is read. Display symbols are the owner's stored labels, never instructions.
 */
function marketOf(rule: RuleView) {
  const watched = rule.expression ? predicatesOf(rule.expression.root).flatMap(p => (p.metric === 'PRICE_DIFFERENCE' || p.metric === 'BETA' ? [p.subject, p.right] : p.metric === 'PRICE' || p.metric === 'PRICE_CHANGE' || p.metric === 'PRICE_RETURN' || p.metric === 'VOLATILITY' || p.metric === 'EWMA_VOLATILITY' ? [p.subject] : [])
    .flatMap(subject => subject.asset === 'TOKEN' ? [subject.token] : [])) : [];
  const tokens = [...rule.condition?.token ? [rule.condition.token] : [], ...rule.watch?.tokens ?? [], ...watched];
  // A Solana token by its mint; an EVM token by its contract `address` only (`mint` is Solana's). The stored label is display text, bounded.
  const identity = (token: (typeof tokens)[number]) => ({ network: token.network, decimals: token.decimals, symbol: untrustedText(token.symbol, 20),
    ...token.network === 'solana' ? { mint: token.mint, strategyAsset: `${token.mint}@${token.decimals}` } : { address: token.mint } });
  // A recurring purchase reads no price: only the exact token it buys.
  if (!tokens.length) return rule.action?.token ? { market: { tokens: [identity(rule.action.token)] } } : {};
  return { market: { tokens: tokens.map(identity), priceSource: { ...MARKET_SOURCE, referencePrice: true, realTime: false, maxAgeSeconds: 300 },
    checkEveryMinutes: rule.condition?.checkEveryMinutes ?? rule.expression?.checkEveryMinutes ?? null, lastObservation: rule.lastObservation } };
}
export type OwnerRead<T> = { readonly owner: McpWalletOwner; readonly result: AutomationRead<T> };
/** One read as each of these wallets, together and inside the request's budget. A failed one is that wallet's alone; the request's own deadline ends all of them. */
export async function readOwners<T>(owners: readonly McpWalletOwner[], call: (owner: McpWalletOwner) => Promise<AutomationRead<T>>, budget?: RequestBudget): Promise<readonly OwnerRead<T>[]> {
  const reads = await Promise.all(owners.map(async (owner): Promise<OwnerRead<T>> => {
    try { return { owner, result: await withinBudget(budget, MCP_UPSTREAM_TIMEOUTS.read, () => call(owner)) }; }
    catch (error) { return { owner, result: { ok: false, code: isDeadlineError(error) ? error.code : 'AUTOMATION_UNAVAILABLE' } }; }
  }));
  const ended = budget?.ended();
  if (ended || reads.some(r => !r.result.ok && (r.result.code === 'MCP_REQUEST_TIMEOUT' || r.result.code === 'MCP_REQUEST_CANCELLED')))
    throw new DeadlineError(ended === 'CLIENT_CLOSED' || reads.some(r => !r.result.ok && r.result.code === 'MCP_REQUEST_CANCELLED') ? 'MCP_REQUEST_CANCELLED' : 'MCP_REQUEST_TIMEOUT');
  return reads;
}
/**
 * When a Guardian was and will be checked, on the ordinary clock of its wallet (`guardian-evaluator.ts`). It looks again sooner while a figure is near its threshold or a time is running, so the
 * real instants would say how close the owner is to it: the last one is moved back to the ordinary check before it, and the next one on to the ordinary check after it.
 */
export function ordinaryChecks(owner: McpWalletOwner, { guardian, timezone, lastEvaluationAt, nextEvaluationAt }: Pick<RuleView, 'guardian' | 'timezone' | 'lastEvaluationAt' | 'nextEvaluationAt'>): { readonly last: string | null; readonly next: string | null } {
  if (!guardian) return { last: null, next: null };
  // One on a schedule looks again every hour while something cannot be read: its own days are the ordinary checks, and nothing tells one from the other.
  if (guardian.schedule) {
    const schedule = { ...guardian.schedule, timezone }, on = (at: number | undefined) => at === undefined ? null : new Date(at).toISOString();
    return { last: lastEvaluationAt && on(latestSlotAtOrBefore(schedule, Date.parse(lastEvaluationAt))?.at), next: nextEvaluationAt && on(nextSlotAfter(schedule, Date.parse(nextEvaluationAt) - 1).at) };
  }
  const every = guardian.expression.checkEveryMinutes, slot = (after: number) => new Date(nextPriceCheck(after, every, walletOffset(owner))).toISOString();
  return { last: lastEvaluationAt && slot(Date.parse(lastEvaluationAt) - every * 60_000), next: nextEvaluationAt && slot(Date.parse(nextEvaluationAt) - 1) };
}
const INCOMPLETE_NOTE: Readonly<Record<Language, string>> = Object.freeze({
  EN: 'Some linked wallets could not be read now: their automations are UNKNOWN (not "none"). Read get_automation_status again.',
  PT: 'Algumas carteiras vinculadas não puderam ser lidas agora: as automações delas são DESCONHECIDAS (não "nenhuma"). Leia get_automation_status de novo.',
});

/**
 * The owner's automations (or one of them, `ruleId`), read as each of `owners`. A read that failed makes the result INCOMPLETE — said explicitly,
 * never an empty list; the request's own deadline during a read makes the whole status UNKNOWN (the tool's STATUS_READ timeout). One rule that no
 * owner has is `AUTOMATION_NOT_FOUND` whether it does not exist or belongs to someone else.
 */
export async function automationStatus(port: AutomationReadPort, owners: readonly McpWalletOwner[], ruleId: string | undefined, language: Language,
  budget?: RequestBudget) {
  const reads = await readOwners<OverviewView | RuleHistoryView>(owners, owner => ruleId === undefined ? port.overview(owner, owners) : port.history(owner, ruleId, owners), budget);
  const failed = reads.filter(r => !r.result.ok && !(ruleId !== undefined && r.result.code === 'AUTOMATION_NOT_FOUND'))
    .map(r => ({ owner: { namespace: r.owner.namespace, address: r.owner.address }, code: r.result.ok ? 'AUTOMATION_UNAVAILABLE' : r.result.code }));
  // A deployment without automations answers every owner the same way: that is its state, not an incomplete read.
  if (failed.length === owners.length && failed.every(f => f.code === 'AUTOMATIONS_NOT_ENABLED')) refuse('AUTOMATIONS_NOT_ENABLED');
  const rules = reads.flatMap(r => !r.result.ok ? [] : ruleId === undefined
    ? (r.result.value as OverviewView).rules.map(rule => ruleStatus(r.owner, rule, null, language))
    : [ruleStatus(r.owner, (r.result.value as RuleHistoryView).rule, r.result.value as RuleHistoryView, language)]);
  if (ruleId !== undefined && rules.length) return { status: 'COMPLETE' as const, complete: true, rules: rules.slice(0, 1), failedReads: [] };
  if (ruleId !== undefined && !failed.length) return refuse('AUTOMATION_NOT_FOUND');
  return { status: failed.length ? 'INCOMPLETE' as const : 'COMPLETE' as const, complete: !failed.length, rules, failedReads: failed,
    ...failed.length ? { note: INCOMPLETE_NOTE[language] } : {} };
}
