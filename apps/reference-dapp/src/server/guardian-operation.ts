// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: a Guardian over the person's wallets, composed from the automation operations that already exist. It adds no store and no authority. One Guardian over
 * several wallets is one rule in each (`automations/guardian.ts`), so every wallet is asked, changed and refused by itself, always through `automationOperation`, which verifies that this
 * browser proved the wallet or that the signed-in account holds it. The wallets and rules a browser names only choose among those.
 *
 *   read      every wallet of `historyPrincipals`, at most GUARDIAN_LIMITS.wallets, together. One that fails is named in `unread`: it hides no other and is never shown as empty
 *   change    rule by rule, with the version its owner saw and its wallet's own part of the scope (`guardianAutomationIn`). What one wallet did stays done when another refuses, and each says so
 *   create    the Guardian's id comes from the proposal and from what it asks. Asking again after a failure finds the rules that exist and makes the missing ones, never a second Guardian
 *
 * Every argument comes from a browser and is read closed here; the service reads it again. Nothing here signs, approves, submits or logs anything.
 */
import { createHash } from 'node:crypto';
import { validName } from '../automations/definition.ts';
import { GUARDIAN_LIMITS, GUARDIAN_VERSION, readGuardian } from '../automations/guardian.ts';
import { validTimeZone } from '../automations/schedule.ts';
import type { ConditionPreviewView, GuardianChangeView, GuardianPrepareRequest, GuardianRuleRef, GuardiansView, OverviewView, PreparedWorkflowView, RuleHistoryView,
  RuleView } from '../automations/views.ts';
import { guardianAutomation, guardianAutomationIn, UNSAVED_GUARDIAN, walletKey, type GuardianSettings } from '../domain/guardian-view.ts';
import { workflowOwner, type WorkflowOwner } from '../domain/saved-workflow.ts';
import { mapBounded } from '../platform/bounded-reads.ts';
import { automationAvailability, automationOperation, notificationAccount } from './automation-operation.ts';
import type { FlowResult } from './cloud-api-client.ts';
import { accountWalletPrincipals, historyPrincipals } from './history-principals.ts';

/** The operation boundary's own seams, passed on: tests, and callers that verified their principals themselves (MCP). Never an argument of a server action. */
export type GuardianSeams = NonNullable<Parameters<typeof automationOperation>[3]>;
type Change = GuardianChangeView[number];
const refused = (code: string) => ({ ok: false as const, code });
/** Creating and editing read the wallet, and all reads share the deployment's two slots (`portfolio-admission.ts`): more at once would only make each other wait and fail. */
const WALLET_READS = 2;
/** How many rules one request may pause, resume or delete: a person's "all of them", bounded. */
const MAX_CHANGES = 50;
/** This deployment serves no automations, so no Guardians: its state, not a failed read. */
const OFF: ReadonlySet<string> = new Set(['AUTOMATIONS_NOT_ENABLED', 'AUTOMATION_CONFIGURATION_INVALID']);
const PROPOSAL_ID = /^[A-Za-z0-9._:-]{1,256}$/, RULE_ID = /^aut_[a-z2-7]{26}$/;

// ── Arguments ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Raw = Readonly<Record<string, unknown>>;
const objectOf = (value: unknown): Raw | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : null;
/** A wallet in its canonical spelling, or null. Whether it is this person's is `automationOperation`'s to say. */
const ownerOf = (value: unknown): WorkflowOwner | null => { const raw = objectOf(value); return raw ? workflowOwner(`${String(raw.namespace)}:${String(raw.address)}`) : null; };
const distinct = (keys: readonly string[]) => new Set(keys).size === keys.length;
function ownersOf(value: unknown): { readonly ok: true; readonly owners: readonly WorkflowOwner[] } | ReturnType<typeof refused> {
  if (!Array.isArray(value)) return refused('AUTOMATION_INPUT_INVALID');
  if (!value.length) return refused('GUARDIAN_WALLET_REQUIRED');
  if (value.length > GUARDIAN_LIMITS.wallets) return refused('GUARDIAN_TOO_MANY_WALLETS');
  const owners = value.map(ownerOf);
  return owners.every((owner): owner is WorkflowOwner => owner !== null) && distinct(owners.map(walletKey)) ? { ok: true, owners } : refused('AUTOMATION_INPUT_INVALID');
}
function refsOf(value: unknown, max: number): readonly GuardianRuleRef[] | null {
  if (!Array.isArray(value) || !value.length || value.length > max) return null;
  const refs = value.map((item): GuardianRuleRef | null => {
    const owner = ownerOf(item), { ruleId, version } = (item ?? {}) as { ruleId?: unknown; version?: unknown };
    return owner && typeof ruleId === 'string' && RULE_ID.test(ruleId) && Number.isSafeInteger(version) && (version as number) >= 1 ? { ...owner, ruleId, version: version as number } : null;
  });
  return refs.every((ref): ref is GuardianRuleRef => ref !== null) && distinct(refs.map(ref => ref.ruleId)) ? refs : null;
}
const SETTINGS = ['name', 'type', 'mode', 'scope', 'expression', 'cooldownMinutes', 'recovery', 'recipe', 'timezone', 'telegram'];
/** What the owner sent, in its canonical form, so the same Guardian asked twice is the same request. */
function settingsOf(value: unknown): { readonly ok: true; readonly settings: GuardianSettings } | ReturnType<typeof refused> {
  const raw = objectOf(value);
  // Only a Guardian of an allocation has a schedule, and it says so itself (`readGuardian`).
  if (!raw || Object.keys(raw).filter(key => key !== 'schedule').length !== SETTINGS.length || !SETTINGS.every(key => Object.hasOwn(raw, key)) || typeof raw.telegram !== 'boolean') return refused('AUTOMATION_INPUT_INVALID');
  const { name, timezone, telegram, ...block } = raw;
  if (!validName(name)) return refused('AUTOMATION_NAME_INVALID');
  if (!validTimeZone(timezone)) return refused('AUTOMATION_SCHEDULE_INVALID');
  // The identity is the server's to give, so a request that brings one is refused above. This one only lets the block be read.
  const read = readGuardian({ ...block, version: GUARDIAN_VERSION, id: UNSAVED_GUARDIAN, account: null });
  if (!read.ok) return read;
  const { type, mode, scope, expression, cooldownMinutes, recovery, recipe, schedule } = read.guardian;
  return { ok: true, settings: { name: name.trim(), type, mode, scope, expression, cooldownMinutes, recovery, recipe, ...schedule ? { schedule } : {}, timezone, telegram } };
}
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
/**
 * The id of the Guardian one proposal makes: the same proposal for the same settings always gives the same one, whichever wallets it is asked for. Other settings under the same proposal give
 * another id, so two different Guardians never pass for one. It is a name, not a secret and not an authority.
 */
export function guardianIdOf(proposalId: string, settings: GuardianSettings): string {
  const asked = JSON.stringify(['flofi/guardian-id/v1', proposalId, guardianAutomation(settings, UNSAVED_GUARDIAN)]), digest = BigInt(`0x${createHash('sha256').update(asked).digest('hex')}`);
  return `grd_${Array.from({ length: 26 }, (_, i) => ALPHABET[Number(digest >> BigInt(5 * i) & 31n)]).join('')}`;
}
const done = ({ namespace, address }: WorkflowOwner, ruleId: string, code: string | null = null): Change => ({ namespace, address, ok: true, ruleId, code });
const kept = ({ namespace, address }: WorkflowOwner, code: string, ruleId: string | null = null): Change => ({ namespace, address, ok: false, ruleId, code });
/** One change for each wallet or rule. None waits for another's verdict, because none depends on it: a failure of any kind is that one's alone. */
const each = async <T extends WorkflowOwner & { readonly ruleId?: string }>(items: readonly T[], limit: number, change: (item: T) => Promise<Change>) =>
  ({ ok: true as const, value: await mapBounded(items, limit, item => change(item).catch(() => kept(item, 'AUTOMATION_UNAVAILABLE', item.ruleId ?? null))) });

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const readable = (view: OverviewView | null | undefined): view is OverviewView => Array.isArray(view?.rules) && Array.isArray(view?.pending) && Boolean(view?.capabilities);
/**
 * Every Guardian of this session's wallets. `first`: the wallet the page is showing, which comes before the others when one answer cannot cover them all. It is only an order: a wallet that is
 * not this person's is not read. An answer for a session without a wallet still says whether this deployment serves Guardians at all.
 */
export async function guardiansOf(first: WorkflowOwner | null = null, seams: GuardianSeams = {}): Promise<FlowResult<GuardiansView>> {
  let unlisted = false;
  // `historyPrincipals` goes on without the account's wallets when they cannot be listed. Here that has to be said: the person's other Guardians are not in the answer.
  const listed = () => historyPrincipals({ account: () => accountWalletPrincipals().catch((error: unknown) => { unlisted = true; throw error; }) });
  const principals = await (seams.principals ?? listed)(), leads = (wallet: WorkflowOwner) => first !== null && walletKey(wallet) === walletKey(first);
  const all = [...principals.filter(leads), ...principals.filter(wallet => !leads(wallet))];
  const asked = all.slice(0, GUARDIAN_LIMITS.wallets).map(({ namespace, address }) => ({ namespace, address }));
  const missing = { omittedWallets: all.length - asked.length, ...unlisted ? { walletsUnknown: true as const } : {} };
  if (!asked.length) {
    const { enabled, code } = await automationAvailability(seams);
    return enabled ? { ok: true, value: { wallets: [], rules: [], pending: [], unread: [], ...missing, metrics: [], telegramLinked: false } } : refused(code ?? 'AUTOMATION_UNAVAILABLE');
  }
  // One list of verified wallets for the whole answer, so every part of it is about the same person at the same instant.
  // Its account session too: one for the request, not one for each wallet.
  let session: Promise<string | null> | undefined;
  const account = () => session ??= (seams.account ?? notificationAccount)();
  const reads = await Promise.all(asked.map(async wallet => {
    const read = await automationOperation<OverviewView>('overview', [], wallet, { ...seams, principals: async () => principals, account }).catch(() => refused('AUTOMATION_UNAVAILABLE'));
    return { wallet, read: read.ok && !readable(read.value) ? refused('AUTOMATION_UNAVAILABLE') : read };
  }));
  const failed = reads.flatMap(({ wallet, read }) => read.ok ? [] : [{ ...wallet, code: read.code }]), answered = reads.flatMap(({ wallet, read }) => read.ok ? [{ wallet, view: read.value }] : []);
  if (!answered.length && failed.every(({ code }) => OFF.has(code))) return refused(failed[0]!.code);
  const rules = answered.flatMap(({ wallet, view }) => view.rules.filter(rule => rule.guardian !== undefined && rule.state !== 'ARCHIVED').map(rule => ({ ...rule, owner: wallet }))), ids = new Set(rules.map(rule => rule.ruleId));
  const linked = (wallet: WorkflowOwner) => answered.find(answer => answer.wallet === wallet)?.view.telegram;
  return { ok: true, value: { wallets: asked.map(wallet => { const telegram = linked(wallet); return { ...wallet, ...telegram ? { telegram: telegram.linked !== null } : {} }; }), rules,
    pending: answered.flatMap(({ view }) => view.pending.filter(occurrence => ids.has(occurrence.ruleId))), unread: failed, ...missing,
    metrics: answered.map(({ view }) => view.capabilities.guardianMetrics ?? []).find(metrics => metrics.length) ?? [], telegramLinked: asked.some(wallet => Boolean(linked(wallet)?.linked)) } };
}
/** One rule's recorded checks and alerts. Another automation of the same wallet is not a Guardian, and is not answered here. */
export async function guardianHistory(rule: unknown, seams: GuardianSeams = {}): Promise<FlowResult<RuleHistoryView>> {
  const owner = ownerOf(rule), ruleId = objectOf(rule)?.ruleId;
  if (!owner || typeof ruleId !== 'string' || !RULE_ID.test(ruleId)) return refused('AUTOMATION_INPUT_INVALID');
  const read = await automationOperation<RuleHistoryView>('history', [ruleId], owner, seams);
  return read.ok && read.value.rule.guardian === undefined ? refused('GUARDIAN_NOT_FOUND') : read;
}
/** What a Guardian would watch in one wallet now, before it is saved. Nothing is created. */
export async function previewGuardian(draft: unknown, wallet: unknown, seams: GuardianSeams = {}): Promise<FlowResult<ConditionPreviewView>> {
  const owner = ownerOf(wallet), read = settingsOf(draft);
  if (!owner) return refused('AUTOMATION_INPUT_INVALID');
  if (!read.ok) return read;
  const input = guardianAutomationIn(owner, read.settings, UNSAVED_GUARDIAN);
  return input ? automationOperation<ConditionPreviewView>('preview', [input], owner, seams) : refused('CONDITION_WALLET_NETWORK_MISMATCH');
}

// ── Changing ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Creates one Guardian in each of these wallets. `proposalId` names this act: sending it again with the same settings answers with what exists and creates only what is missing, in the same
 * wallets or in more of them. A rule its owner deleted since is not brought back.
 */
export async function createGuardian(draft: unknown, wallets: unknown, proposalId: unknown, seams: GuardianSeams = {}): Promise<FlowResult<GuardianChangeView>> {
  const chosen = ownersOf(wallets), read = settingsOf(draft);
  if (!chosen.ok) return chosen;
  if (typeof proposalId !== 'string' || !PROPOSAL_ID.test(proposalId)) return refused('AUTOMATION_INPUT_INVALID');
  if (!read.ok) return read;
  const { settings } = read, id = guardianIdOf(proposalId, settings);
  // One rule watches all the wallets of a portfolio, from one of them: a rule in each would tell of the same drift as many times.
  if (settings.scope.kind === 'PORTFOLIO' && (chosen.owners.length !== 1 || !settings.scope.wallets.some(wallet => walletKey(wallet) === walletKey(chosen.owners[0]!)))) return refused('GUARDIAN_SCOPE_INVALID');
  return each(chosen.owners, WALLET_READS, async owner => {
    const input = guardianAutomationIn(owner, settings, id);
    if (!input) return kept(owner, 'CONDITION_WALLET_NETWORK_MISMATCH');
    const made = await automationOperation<RuleView>('create', [input, proposalId], owner, seams);
    if (!made.ok) return kept(owner, made.code);
    const rule = made.value;
    if (rule.state === 'ARCHIVED') return kept(owner, 'AUTOMATION_ARCHIVED', rule.ruleId);
    // A new rule may notify a linked chat. The owner's "no" is a change of its own, made once: what the owner decided about the rule since then is theirs.
    if (settings.telegram || rule.telegramEnabled === false || rule.version !== 1) return done(owner, rule.ruleId);
    const silenced = rule.telegramEnabled === undefined ? refused('GUARDIAN_TELEGRAM_UNCHANGED') : await automationOperation<RuleView>('edit', [rule.ruleId, rule.version, input, false], owner, seams);
    return done(owner, rule.ruleId, silenced.ok ? null : 'GUARDIAN_TELEGRAM_UNCHANGED');
  });
}
/** Gives these rules other settings. Which Guardian a rule is, its type and its end are read from the rule itself: a browser does not say them, and an edit does not change them. */
export async function editGuardian(rules: unknown, draft: unknown, seams: GuardianSeams = {}): Promise<FlowResult<GuardianChangeView>> {
  const refs = refsOf(rules, GUARDIAN_LIMITS.wallets), read = settingsOf(draft);
  if (!refs) return refused('AUTOMATION_INPUT_INVALID');
  if (!read.ok) return read;
  const { settings } = read;
  return each(refs, WALLET_READS, async ref => {
    const current = await guardianHistory(ref, seams);
    if (!current.ok) return kept(ref, current.code, ref.ruleId);
    const { guardian, expiresAt } = current.value.rule;
    if (!guardian) return kept(ref, 'CONDITION_UNSUPPORTED', ref.ruleId);
    // Settings made from a view without its other wallets would save it without them.
    if (guardian.hidden) return kept(ref, 'ACCOUNT_SESSION_REQUIRED', ref.ruleId);
    if (guardian.type !== settings.type) return kept(ref, 'GUARDIAN_TYPE_FIXED', ref.ruleId);
    const input = guardianAutomationIn(ref, settings, guardian.id, expiresAt);
    if (!input) return kept(ref, 'CONDITION_WALLET_NETWORK_MISMATCH', ref.ruleId);
    const edited = await automationOperation<RuleView>('edit', [ref.ruleId, ref.version, input, settings.telegram], ref, seams);
    return edited.ok ? done(ref, ref.ruleId) : kept(ref, edited.code, ref.ruleId);
  });
}
const STATE_CHANGE = { PAUSE: 'PAUSE', RESUME: 'RESUME', DELETE: 'ARCHIVE' } as const;
/** Pauses, resumes or deletes these rules. A deleted one is archived: it is never evaluated again, and its record stays. */
export async function changeGuardian(rules: unknown, change: unknown, seams: GuardianSeams = {}): Promise<FlowResult<GuardianChangeView>> {
  const refs = refsOf(rules, MAX_CHANGES);
  if (!refs || typeof change !== 'string' || !Object.hasOwn(STATE_CHANGE, change)) return refused('AUTOMATION_INPUT_INVALID');
  return each(refs, GUARDIAN_LIMITS.wallets, async ref => {
    const changed = await automationOperation<RuleView>('setState', [ref.ruleId, ref.version, STATE_CHANGE[change as keyof typeof STATE_CHANGE]], ref, seams);
    return changed.ok ? done(ref, ref.ruleId) : kept(ref, changed.code, ref.ruleId);
  });
}
/** A workflow built now for one of the wallet's own positions, from what the server reads of it. A draft: it is simulated, reviewed and signed like any other. */
export async function prepareGuardian(owner: unknown, request: unknown, seams: GuardianSeams = {}): Promise<FlowResult<PreparedWorkflowView>> {
  const wallet = ownerOf(owner);
  return wallet && objectOf(request) ? automationOperation<PreparedWorkflowView>('guardianPrepare', [request as GuardianPrepareRequest], wallet, seams) : refused('AUTOMATION_INPUT_INVALID');
}
