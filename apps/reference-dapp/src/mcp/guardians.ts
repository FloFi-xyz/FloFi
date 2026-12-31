// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P13): the MCP surface of Guardians, READ-ONLY like the rest of the automations (`automations.ts`) and over the same port: `overview` and `history`, as each wallet
 * the account linked, and nothing else. A connected app can therefore not create, change, pause or delete one, as the consent it was given says; it writes a link (`domain/guardian-link.ts`) and the
 * owner confirms in FloFi.
 *
 *   list_guardians, get_guardian   what each one is set to do, and that it runs. What its checks found is the owner's own position beside the owner's own number, and this answer reaches an AI model:
 *                                  no figure, target, truth, alert or count of them, no time of one, and the time of a check only on the Guardian's ordinary clock (`ordinaryChecks`). It goes by its
 *                                  type: its name often says what the person holds (`publicRule`)
 *   draft_guardian                 a new one in words, and the form filled in with it. It reads nobody's data
 *   propose_guardian_change        an edit, a pause, a resume or a deletion of one of the account's own, ready to confirm
 *
 * A Guardian of another account and an id that does not exist are the same answer.
 */
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import { scheduleText } from '../automations/explain.ts';
import { networkName, say } from '../automations/expression.ts';
import { GUARDIAN_LIFECYCLE, AUTHORED_METRICS, GUARDIAN_LIMITS, GUARDIAN_MODES, GUARDIAN_RECIPES, GUARDIAN_TARGET, GUARDIAN_TYPE_WORDS, GUARDIAN_TYPES, scopeNames, guardianMetrics, guardianPreset, guardianText, guardianTypeText,
  type GuardianExpression } from '../automations/guardian.ts';
import { MARKET_NETWORKS } from '../automations/trigger.ts';
import type { GuardiansView, HistoryEntryView, OverviewView, RuleHistoryView } from '../automations/views.ts';
import { resolveAssetReference } from '../domain/asset-catalogs.ts';
import { changedLine, guardianChanges, guardianLinkPath, guardianLinkScope, guardianMarkets, guardianPagePath, GUARDIANS_PAGE, readGuardianLink, withLinkEdit, type GuardianLinkEdit } from '../domain/guardian-link.ts';
import { guardianCondition, guardianEditedBy, guardianMode, guardianNowhere, guardianRecipe, guardianShort, type GuardianMade, type GuardianRefusal } from '../domain/guardian-spec.ts';
import { groupGuardians, guardianRefs, guardianSettings, outcomeText, scopeLine, statusLabel, typeLabel, type GuardianEntry } from '../domain/guardian-view.ts';
import { COLLECT_BRIDGE_SIGNATURES } from '../domain/guardian-prepare-text.ts';
import { translate } from '../i18n/translate.ts';
import { nativeCoinOf, networkIdentity } from '../domain/network-registry.ts';
import { PEGS } from '../domain/pegged-assets.ts';
import { PORTFOLIO_PROTOCOLS, type PortfolioNetwork, type PortfolioProtocol } from '../domain/portfolio-intent.ts';
import { shortAddress } from '../domain/wallet-portfolio.ts';
import type { Language } from '../i18n/language.ts';
import { refuse } from '../platform/refusal.ts';
import { ordinaryChecks, publicRule, readOwners, type AutomationReadPort, type OwnerRead } from './automations.ts';
import type { McpWalletOwner } from './config.ts';
import type { RequestBudget } from './deadline.ts';

// ── Inputs ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const strict = { additionalProperties: false } as const, literals = <T extends string>(values: readonly T[], description: string) => Type.Union(values.map(value => Type.Literal(value)), { description });
const Decimal = (description: string) => Type.String({ pattern: '^-?(?:0|[1-9][0-9]{0,23})(?:\\.[0-9]{1,18})?$', description });
const Language = Type.Optional(Type.Union([Type.Literal('EN'), Type.Literal('PT')], { description: 'Language of FloFi\'s words. Default EN.' }));
const GuardianId = Type.String({ pattern: '^(?:grd|aut)_[a-z2-7]{26}$', description: 'A guardianId of list_guardians, or the ruleId of one of its wallets. A lookup key, not an access grant.' });
const Condition = Type.Object({
  metric: literals(AUTHORED_METRICS, `What is compared, of each position or asset by itself. ${GUARDIAN_TYPES.map(type => `${type}: ${guardianMetrics(type).join(', ')}`).join('. ')}. IN_RANGE takes nothing else and means that the pool price is out of the range. CLAIMABLE_USD is read on Aave, Kamino Lend and Raydium. FEES_EARNED_USD (the fees FloFi collected plus the ones to collect) and IMPERMANENT_LOSS need a Uniswap or Orca position opened in FloFi.`),
  comparison: Type.Optional(literals(['LT', 'LTE', 'GT', 'GTE'] as const, 'LT below, LTE at or below, GT above, GTE at or above.')),
  threshold: Type.Optional(Decimal('The person\'s own number, never one you chose. Rates, LTV, distances and deviations in percent (70 is 70%), *_USD in US dollars, BETTER_APY in percentage points, AVAILABLE_BALANCE in units of the asset, HEALTH_FACTOR as its ratio.')),
  sinceFirstCheck: Type.Optional(Type.Literal(true, { description: 'Compare how far the figure moved since the Guardian\'s first check: percentage points for a rate, percent for an amount. Negative for a fall.' })),
  otherNetworks: Type.Optional(Type.Array(literals(MARKET_NETWORKS, 'A network id.'), { maxItems: 5, uniqueItems: true, description: 'BETTER_APY and BEST_APY: where other markets count. Default: only the network of the asset, so that no bridge is needed.' })),
  minTvlUsd: Type.Optional(Decimal('BETTER_APY and BEST_APY: the least size of another market, in US dollars.')),
}, strict);
const SETTINGS = {
  mode: Type.Optional(literals(GUARDIAN_MODES, 'MONITOR records only. NOTIFY also tells the owner (default). PREPARE also offers a workflow, built when the owner opens it and signed only by the owner.')),
  conditions: Type.Optional(Type.Array(Condition, { minItems: 1, maxItems: GUARDIAN_LIMITS.predicates, description: 'The whole condition. When left out of a draft, FloFi\'s own starting point for the type, which the owner reviews.' })),
  join: Type.Optional(literals(['ALL', 'ANY'] as const, 'With two or more conditions: whether all must hold or any one is enough. Ask the person when they did not say.')),
  sustainedMinutes: Type.Optional(Type.Integer({ minimum: 5, maximum: 10_080, description: 'The condition must hold at every check for this long.' })),
  checkEveryMinutes: Type.Optional(Type.Integer({ minimum: 5, maximum: 1_440, description: 'How often FloFi checks.' })),
  cooldownMinutes: Type.Optional(Type.Integer({ minimum: 0, maximum: GUARDIAN_LIMITS.cooldownMinutes, description: 'The least time between two alerts about the same position or asset.' })),
  tellWhenOver: Type.Optional(Type.Boolean({ description: 'Whether the owner is also told when an alert is over.' })),
  prepare: Type.Optional(Type.Object({
    step: literals([...new Set(GUARDIAN_TYPES.flatMap(type => GUARDIAN_RECIPES[type]))], `What to prepare. ${GUARDIAN_TYPES.map(type => `${type}: ${GUARDIAN_RECIPES[type].join(', ')}`).join('. ')}. FloFi reads the amount from the position when its owner opens it. COLLECT_BRIDGE is for the fees of an Orca or Meteora position on Solana: they are collected, and then exactly what that paid is sent to Arbitrum One as ETH. The owner signs each step.`),
    untilMetric: Type.Optional(literals(['HEALTH_FACTOR', 'LTV'] as const, 'REPAY and ADD_COLLATERAL: the figure to restore.')), until: Type.Optional(Decimal('REPAY and ADD_COLLATERAL: the person\'s own goal for it.')),
    rangePercent: Type.Optional(Decimal('REBALANCE: the new range on each side of the price, in percent. Default: as wide as it is now.')), coin: Type.Optional(literals(['USDC', 'USDT'] as const, 'CONVERT: the coin to convert into.')),
    keep: Type.Optional(Decimal('SUPPLY: units of the asset that stay in the wallet. Default 0.')) }, { ...strict, description: 'Only with mode PREPARE.' })),
};
export const GuardianSchemas = {
  list: Type.Object({ language: Language }, strict),
  one: Type.Object({ guardianId: GuardianId, language: Language }, strict),
  draft: Type.Object({
    type: literals(GUARDIAN_TYPES, `What it watches. ${GUARDIAN_TYPES.map(type => `${type}: ${GUARDIAN_TYPE_WORDS[type][0]}`).join('. ')}.`),
    networks: Type.Optional(Type.Array(literals(MARKET_NETWORKS, 'A network id.'), { maxItems: 5, uniqueItems: true, description: 'Only on these networks. Default: all.' })),
    protocols: Type.Optional(Type.Array(literals(PORTFOLIO_PROTOCOLS, 'A protocol FloFi reads positions of.'), { maxItems: PORTFOLIO_PROTOCOLS.length, uniqueItems: true, description: 'Only positions of these protocols. Default: all.' })),
    assets: Type.Optional(Type.Array(Type.String({ pattern: '^[A-Za-z0-9.]{1,20}$', description: 'A symbol, such as USDC.' }), { maxItems: 5, uniqueItems: true, description: 'Only these assets. One that FloFi\'s list does not name is left for the owner to choose in the form.' })),
    ...SETTINGS, language: Language }, strict),
  change: Type.Object({ guardianId: GuardianId, change: literals(['EDIT', 'PAUSE', 'RESUME', 'DELETE'] as const, 'EDIT takes the settings to change, at least one; the others stay as they are. PAUSE, RESUME and DELETE take none.'), ...SETTINGS, language: Language }, strict),
} satisfies Record<string, TSchema>;

/** What the shared builder made (`domain/guardian-spec.ts`), or a refusal with the code of the reader of every stored Guardian. */
const built = <T,>(made: GuardianMade<T>): T => made.ok ? made.value : refuse(made.stored, { message: made.detail });
const unless = (refused: GuardianRefusal | null): void => { if (refused) built(refused); };
/** The other markets of a condition, which its words do not say. */
const marketsOf = (expression: GuardianExpression, language: Language) => { const otherMarkets = guardianMarkets(expression, language); return otherMarkets ? { otherMarkets } : {}; };
const unlinkable = () => refuse('GUARDIAN_INVALID', { message: 'This does not fit in a link. The person can write it in FloFi, on the Agents page.' });

// ── draft_guardian ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A new Guardian in FloFi's words, and the page that opens the form filled in with it. Nothing is created and nobody's data is read. */
export function guardianDraft(args: Static<typeof GuardianSchemas.draft>, origin: string) {
  const { type } = args, language = args.language ?? 'EN', networks = args.networks ?? [], assets = args.assets ?? [], start = guardianPreset(type, { aave: args.protocols?.length === 1 && args.protocols[0] === 'Aave V3' });
  const expression = built(guardianCondition(type, args, start.expression)), mode = built(guardianMode(args, 'NOTIFY')), recipe = args.prepare ? built(guardianRecipe(type, args.prepare, networks)) : null;
  // One that could never find anything, or whose goal its own alert passes, is no Guardian to open a form with. What an asset is held on is not in a link: that is chosen in the form.
  if (GUARDIAN_TARGET[type] !== 'ASSET') unless(guardianNowhere(args as Parameters<typeof guardianNowhere>[0])); unless(guardianShort(args));
  const scope = guardianLinkScope({ networks: networks as readonly PortfolioNetwork[], protocols: (args.protocols ?? []) as readonly PortfolioProtocol[], assets }, type), cooldownMinutes = args.cooldownMinutes ?? start.cooldownMinutes, recovery = args.tellWhenOver ?? start.recovery;
  const path = guardianLinkPath({ kind: 'DRAFT', draft: { type, mode, scope, expression, cooldownMinutes, recovery, recipe } }) ?? unlinkable();
  return { type, typeLabel: guardianTypeText(type, language), condition: guardianText(expression, language, assets.length === 1 ? assets[0]! : null), ...marketsOf(expression, language), checkEveryMinutes: expression.checkEveryMinutes, mode, networks, protocols: args.protocols ?? [], assets, cooldownMinutes, tellWhenOver: recovery,
    prepares: recipe?.kind ?? null, ...recipe?.kind === 'COLLECT_BRIDGE' ? { /** For the person to know before they save it. */ ownerSteps: translate(language, COLLECT_BRIDGE_SIGNATURES) } : {}, /** The person named no number: these are values to review, not advice. */ startingPoint: !args.conditions, chooseInFloFi: [...scope ? [] : ['WHAT_IT_WATCHES'], ...mode === 'PREPARE' && !recipe ? ['WHAT_TO_PREPARE'] : []],
    created: false as const, link: `${origin}${path}` };
}

// ── list_guardians, get_guardian ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const walletLabel = ({ namespace, address }: McpWalletOwner) => ({ namespace, label: shortAddress(address) });
/** Every Guardian of these wallets as one view, and the wallets that did not answer. */
async function guardiansOf(port: AutomationReadPort, owners: readonly McpWalletOwner[], budget?: RequestBudget) {
  const reads = await readOwners<OverviewView>(owners, owner => port.overview(owner, owners), budget), failed = reads.flatMap(({ owner, result }) => result.ok ? [] : [{ wallet: walletLabel(owner), code: result.code }]);
  if (failed.length === owners.length && failed.every(({ code }) => code === 'AUTOMATIONS_NOT_ENABLED')) refuse('AUTOMATIONS_NOT_ENABLED');
  const wallets = owners.map(({ namespace, address }) => ({ namespace, address })), rules: GuardiansView['rules'] = reads.flatMap(({ owner, result }) => result.ok ? result.value.rules.filter(rule => rule.guardian !== undefined).map(rule => ({ ...publicRule(rule), owner: { namespace: owner.namespace, address: owner.address } })) : []);
  return { failed, entries: groupGuardians({ wallets, rules, pending: [], unread: [], omittedWallets: 0, metrics: [], telegramLinked: false }) };
}
/** An asset of a scope by its symbol, or null when FloFi's lists do not name it. Never its address. */
function assetName(key: string): string | null {
  const [network, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)], chain = networkIdentity(network)?.chain ?? '';
  const found = id === 'native' ? null : resolveAssetReference(chain, id), symbol = id === 'native' ? nativeCoinOf(chain)?.symbol ?? null : PEGS.get(key)?.symbol ?? (found?.kind === 'FOUND' ? found.asset.symbol : null);
  return symbol && `${symbol} (${networkName(network)})`;
}
/** Where it looks, as its owner chose it. Of one position it says only that it is one: its protocol and network are part of what the wallet holds. */
const scopeOf = (entry: GuardianEntry, language: Language): string => entry.guardian?.scope.kind === 'POSITION' ? say(language, 'One position', 'Uma posição') : scopeLine(entry, language);
/**
 * What a Guardian is set to do and whether it runs. The same for a loan that is fine and one that is about to be liquidated: nothing of its report, its attention, its alerts or their number is here.
 * That its wallet left the account is about the account, and says why it stopped.
 */
function statusOf(entry: GuardianEntry, language: Language, origin: string) {
  const { guardian, rules } = entry, assets = [...new Set(rules.flatMap(rule => rule.guardian?.scope.kind === 'WALLET' ? rule.guardian.scope.assets : []))], names = [...new Set(assets.flatMap(key => assetName(key) ?? []))];
  const running = rules.filter(rule => rule.state === 'ACTIVE'), checks = (running.length ? running : rules).map(rule => ordinaryChecks(rule.owner, rule)), first = (times: readonly (string | null)[]) => times.some(at => at === null) ? null : [...times].sort()[0] ?? null;
  return { guardianId: entry.id, ruleIds: rules.map(rule => rule.ruleId), name: typeLabel(entry, language), type: guardian?.type ?? null, typeLabel: typeLabel(entry, language), state: entry.state, stateLabel: statusLabel(entry, language),
    ...rules.some(rule => rule.guardian?.attention === 'REVOKED') ? { walletRemovedFromAccount: true } : {}, wallets: rules.map(rule => walletLabel(rule.owner)),
    condition: guardian?.text[language] ?? null, ...guardian ? marketsOf(guardian.expression, language) : {}, ...guardian?.schedule ? { checkEveryMinutes: null, schedule: scheduleText({ schedule: guardian.schedule, timezone: rules[0]!.timezone }, language) } : { checkEveryMinutes: guardian?.expression.checkEveryMinutes ?? null }, scope: guardian ? scopeOf(entry, language) : null, ...names.length ? { assets: names } : {}, ...names.length < assets.length ? { assetsNotNamed: true } : {},
    mode: guardian?.mode ?? null, prepares: guardian?.recipe?.kind ?? null, cooldownMinutes: guardian?.cooldownMinutes ?? null, tellWhenOver: guardian?.recovery ?? null,
    lastCheckAt: first(checks.map(({ last }) => last)), nextCheckAt: running.length ? [...checks.flatMap(({ next }) => next ?? [])].sort()[0] ?? null : null, link: `${origin}${guardianPagePath(rules[0]!.ruleId)}` };
}
const LIFECYCLE: ReadonlySet<string> = new Set(GUARDIAN_LIFECYCLE);
const HISTORY = 20;
const INCOMPLETE: Readonly<Record<Language, string>> = { EN: 'Some linked wallets could not be read now: their Guardians are UNKNOWN (not "none"). Try again.', PT: 'Algumas carteiras vinculadas não puderam ser lidas agora: os Guardians delas são DESCONHECIDOS (não "nenhum"). Tente de novo.' };
export const GUARDIAN_FINDINGS: Readonly<Record<Language, string>> = { EN: 'What the checks found, the alerts and their times are shown only in the FloFi app.', PT: 'O que as verificações encontraram, os alertas e os horários deles aparecem só no app FloFi.' };
const readState = (failed: readonly unknown[], language: Language) => ({ status: failed.length ? 'INCOMPLETE' as const : 'COMPLETE' as const, complete: !failed.length, failedReads: failed, ...failed.length ? { note: INCOMPLETE[language] } : {} });
export async function guardianList(port: AutomationReadPort, owners: readonly McpWalletOwner[], language: Language, origin: string, budget?: RequestBudget) {
  const { entries, failed } = await guardiansOf(port, owners, budget);
  // By type and id, so that the order says nothing of which one needs its owner (`groupGuardians` puts that one first).
  const order = ({ guardian, id }: GuardianEntry) => `${guardian?.type ?? ''} ${id}`, guardians = [...entries].sort((a, b) => order(a) < order(b) ? -1 : 1).map(entry => statusOf(entry, language, origin));
  return { ...readState(failed, language), guardians, findings: GUARDIAN_FINDINGS[language] };
}
/** The account's own Guardian of this id, or a refusal that is the same for one of somebody else. */
async function ownGuardian(port: AutomationReadPort, owners: readonly McpWalletOwner[], id: string, budget?: RequestBudget) {
  const { entries, failed } = await guardiansOf(port, owners, budget), entry = entries.find(item => item.id === id || item.rules.some(rule => rule.ruleId === id));
  return entry ? { entry, failed } : refuse(failed.length ? 'AUTOMATION_UNAVAILABLE' : 'GUARDIAN_NOT_FOUND', failed.length ? { failedReads: failed } : {});
}
export async function guardianStatus(port: AutomationReadPort, owners: readonly McpWalletOwner[], id: string, language: Language, origin: string, budget?: RequestBudget) {
  const { entry, failed } = await ownGuardian(port, owners, id, budget), wallets = entry.rules.map(rule => rule.owner);
  const reads: readonly OwnerRead<RuleHistoryView>[] = await readOwners<RuleHistoryView>(wallets, owner => port.history(owner, entry.rules.find(rule => rule.owner === owner)!.ruleId, owners), budget);
  const step = (at: string, outcome: string) => ({ at, outcome, label: outcomeText(outcome, language) }), entries: readonly HistoryEntryView[] = reads.flatMap(({ result }) => result.ok ? result.value.steps ?? result.value.entries : []);
  // The steps are read by themselves, not picked from the latest records of any kind: a step that left those would say how many findings came after it. The creation comes from the rule itself: the record keeps the latest steps only, and that it is no longer there would say how many alerts came after it.
  const history = [...entries.filter(({ outcome }) => LIFECYCLE.has(outcome)).map(({ at, outcome }) => step(at, outcome)), ...entry.rules.map(rule => step(rule.createdAt, 'AUTOMATION_CREATED'))].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, HISTORY);
  return { ...readState(failed, language), guardian: statusOf(entry, language, origin), history, historyComplete: reads.every(({ result }) => result.ok), findings: GUARDIAN_FINDINGS[language] };
}

// ── propose_guardian_change ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One of the account's own Guardians, a change to it in words, and the page where its owner confirms. Nothing is changed. */
export async function guardianChange(port: AutomationReadPort, owners: readonly McpWalletOwner[], args: Static<typeof GuardianSchemas.change>, origin: string, budget?: RequestBudget) {
  const { guardianId, change, language = 'EN', ...settings } = args, said = Object.keys(settings).length > 0;
  if (said !== (change === 'EDIT')) refuse('GUARDIAN_CHANGE_INVALID', { message: said ? `${change} takes no settings.` : 'Say at least one setting to change.' });
  const { entry } = await ownGuardian(port, owners, guardianId, budget), { guardian } = entry, ruleId = entry.rules[0]!.ruleId, common = { guardianId: entry.id, name: typeLabel(entry, language), change, state: entry.state, stateLabel: statusLabel(entry, language), applied: false as const };
  if (!guardianRefs(entry, change).length) refuse('GUARDIAN_CHANGE_NOT_POSSIBLE', { guardianId: entry.id, state: entry.state, message: guardian ? `This Guardian cannot take ${change} in the state it is in.` : 'A newer FloFi saved this Guardian: it can only be paused or deleted.' });
  if (change !== 'EDIT' || !guardian) return { ...common, link: `${origin}${guardianLinkPath(change === 'EDIT' ? { kind: 'CHANGE', ruleId, op: change, edit: null } : { kind: 'CHANGE', ruleId, op: change }) ?? unlinkable()}` };
  const { type } = guardian, touches = settings.conditions || settings.checkEveryMinutes !== undefined || settings.join || settings.sustainedMinutes !== undefined, mode = built(guardianMode(settings, guardian.mode)), own = scopeNames(guardian.scope).networks;
  // Each part alone first, for a refusal in the words of every stored Guardian. Then over the ones it has: what the app did not name stays, as in FloFi's own chat.
  if (touches) built(guardianCondition(type, settings, guardian.expression)); if (settings.prepare) built(guardianRecipe(type, settings.prepare, own));
  if (mode === 'PREPARE' && !settings.prepare && !guardian.recipe) refuse('GUARDIAN_RECIPE_INVALID', { message: 'Say in prepare what it should prepare.' });
  const edited = guardianEditedBy(guardian, settings), after = edited.ok ? edited.value : edited.missing[0]?.metric === 'ALLOCATION_DRIFT' && edited.missing[0].code === 'TIME' ? refuse('GUARDIAN_CONDITION_INVALID', { message: 'This Guardian looks on the days of its schedule, not at an interval. Its owner changes the day in FloFi, on the Agents page.' }) : refuse(edited.missing[0]?.code === 'TIME' ? 'CONDITION_SUSTAINED_INVALID' : 'GUARDIAN_CONDITION_INVALID', { message: edited.missing[0]?.code === 'TIME' ? 'This Guardian waits for less time than that check interval. Send sustainedMinutes too, with the conditions.' : 'This does not fit the condition or the place this Guardian has. Its owner can change it in FloFi, on the Agents page.' });
  const expression = touches ? after.expression : null, recipe = settings.prepare && JSON.stringify(after.recipe) !== JSON.stringify(guardian.recipe) ? after.recipe : null;
  const edit: GuardianLinkEdit = { type, ...mode !== guardian.mode || recipe ? { mode } : {}, ...expression ? { expression } : {}, ...settings.cooldownMinutes !== undefined ? { cooldownMinutes: settings.cooldownMinutes } : {}, ...settings.tellWhenOver !== undefined ? { recovery: settings.tellWhenOver } : {}, ...recipe ? { recipe } : {} };
  // The mode it already has changes nothing, and an edit of nothing is not a link.
  if (Object.keys(edit).length === 1) refuse('GUARDIAN_CHANGE_INVALID', { message: 'This is how the Guardian is already set.' });
  // The change is the one in the link, which is what the form opens with: a link holds a price difference of at most the usual one.
  const saved = guardianSettings(entry)!, path = guardianLinkPath({ kind: 'CHANGE', ruleId, op: 'EDIT', edit }) ?? unlinkable(), held = readGuardianLink(path.slice(GUARDIANS_PAGE.length)), linked = held?.kind === 'CHANGE' && held.op === 'EDIT' && held.edit || edit;
  return { ...common, /** Every setting that changes, in words, for the person to be told of. */ changes: guardianChanges(saved, withLinkEdit(saved, linked) ?? saved, language).map(changedLine), now: { condition: guardian.text[language], checkEveryMinutes: guardian.schedule ? null : guardian.expression.checkEveryMinutes, mode: guardian.mode, prepares: guardian.recipe?.kind ?? null, cooldownMinutes: guardian.cooldownMinutes, tellWhenOver: guardian.recovery },
    proposed: { ...expression ? { condition: guardianText(expression, language, null, entry.rules[0]!.timezone), checkEveryMinutes: expression.checkEveryMinutes } : {}, ...edit.mode ? { mode } : {}, ...recipe ? { prepares: recipe.kind } : {},
      ...edit.cooldownMinutes === undefined ? {} : { cooldownMinutes: edit.cooldownMinutes }, ...edit.recovery === undefined ? {} : { tellWhenOver: edit.recovery } }, link: `${origin}${path}` };
}
