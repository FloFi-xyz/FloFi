// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the owner's Automations operations as ONE closed contract, executed where the deployment's runtime runs —
 * the same pattern as saved workflows (`/v1/workflows/*`):
 *
 *   embedded  in the web deployment's server actions (`server/automation-operation.ts` → this module, in process)
 *   remote    in the Railway API (`backend/automation-api.ts`, `POST /v1/automations/:method`), reached by the same server actions
 *             through the BFF with the verified owner in the server-to-server `x-flofi-workflow-owner` header
 *
 * The owner is ALWAYS the verified session principal handed in by the caller — never an argument — and every service call scopes its
 * queries to that owner (tenant, namespace, account), so another owner's automation id answers NOT FOUND. Arguments are checked here
 * before the service sees them. Nothing here signs, submits or runs a flow: the strongest operation, `open`, mints a no-authority
 * approval link on the shared approval model. `guardianPrepare` returns a draft for the owner's own editor: it mints nothing.
 */
import { singleStepRunsSupported } from '../workflow-runs/pg-store.ts';
import { readChannelDeployment } from '../channels/registry.ts';
import { parseYieldMarketId } from '../domain/yield-market.ts';
import type { Side, TradedAsset } from './assets.ts';
import type { AutomationConfig } from './config.ts';
import type { AutomationLogger } from './log.ts';
import { automationRuntime, newAutomationId, type AutomationHost, type AutomationSeams } from './runtime.ts';
import { createAutomationService } from './service.ts';
import { createPgDelegationStore } from '../delegation/pg-store.ts';
import { AUTOMATION_WALLET } from '../delegation/automation-wallet.ts';
import { allocationSwapsOf, isAllocationPlace, isAssetKey, readGuardianRecipe, readPositionScope } from './guardian.ts';
import type { Owner } from './store.ts';
import { assertSchedule, canonicalSchedule, scheduleShape } from './schedule.ts';
import type { GuardianPrepareRequest, SchedulePatchView } from './views.ts';

type Env = Readonly<Record<string, string | undefined>>;
export const AUTOMATION_OPERATIONS = Object.freeze(['overview', 'create', 'setState', 'rebind', 'history', 'open', 'dismiss', 'prepareWatch', 'telegramLinkCode',
  'telegramUnlink', 'telegramPortfolio', 'replace', 'edit', 'editSchedule', 'preview', 'guardianPrepare', 'reuse'] as const);
export type AutomationOperation = (typeof AUTOMATION_OPERATIONS)[number];
export const isAutomationOperation = (value: unknown): value is AutomationOperation => typeof value === 'string' && (AUTOMATION_OPERATIONS as readonly string[]).includes(value);
/**
 * The operations that create a rule, deduplicated by an idempotency key remotely: `create`, `reuse` (a new rule from an ended one), and `replace` (a schedule change creates the
 * replacing rule; its compare-and-set on the old rule's version already refuses a second application, and the key replays the first answer).
 */
export const IDEMPOTENT_OPERATIONS: ReadonlySet<AutomationOperation> = new Set(['create', 'reuse', 'replace']);
export type AutomationService = ReturnType<typeof createAutomationService>;

/** The owner-facing service of this process: its store, the shared handoff store and limiter, the engine gates and the price source. */
export function ownerAutomationService(env: Env, config: AutomationConfig, host: AutomationHost, log: AutomationLogger, now: () => Date,
  seams: AutomationSeams = {}): AutomationService {
  const rt = automationRuntime(env, config, host, log, now, seams), channels = readChannelDeployment(env);
  return createAutomationService({ config, db: host.db, store: rt.store, handoffs: rt.handoffs, allow: rt.allow, runtime: rt.engine,
    price: rt.price, tokens: rt.tokens, conditions: rt.conditions ?? null, guardians: rt.guardians ?? null, reserves: rt.reserves ?? null, log, now, newId: newAutomationId, singleStepRuns: () => singleStepRunsSupported(host.db),
    // BUILD-FLOFI-POSITION-GUARDIAN-001: what reads a position and writes a workflow for it is loaded only when an owner asks for one, and never where rules are evaluated. It asks this
    // process's own engine for what is enabled, and this database for what the owner already sent and what their open work still needs.
    prepareGuardian: seams.prepareGuardian ?? (async input => { const { prepareGuardianWorkflow, runHistory } = await import('../server/guardian-prepare.ts');
      return prepareGuardianWorkflow({ ...input, env }, { engine: rt.engine, commitments: rt.commitments ?? null, ...runHistory(host.db, host.tenantId) }); }),
    telegramAvailable: channels.ok && channels.deployment.telegram !== null && channels.deployment.core.tenantId === host.tenantId,
    // BUILD-AUTOMATION-002: a delegated rule resumes only while its authorization is ACTIVE (a read; no delegation capability is needed here).
    delegatedResumeGuard: async rule => {
      if (!rule.authorizationId) return 'DELEGATED_AUTHORIZATION_REQUIRED';
      const store = createPgDelegationStore(host.db, host.tenantId), authorization = await store.authorization(rule.owner, rule.authorizationId).catch(() => null);
      if (authorization?.state !== 'ACTIVE') return 'DELEGATED_AUTHORIZATION_REQUIRED';
      // ADR-0012: only what runs from an automation wallet can run again, and only while its owner still lets FloFi use it.
      const credential = (await store.revision(rule.authorizationId, authorization.activeRevision ?? authorization.latestRevision).catch(() => null))?.manifest.credentials[0];
      if (credential?.mechanism !== AUTOMATION_WALLET) return 'EXECUTOR_FUNDED_GAS_RETIRED';
      return (await store.grant(rule.owner, credential.grantId).catch(() => null))?.state === 'ACTIVE' ? null : 'DELEGATED_AUTHORIZATION_REQUIRED';
    } });
}

const invalid = (): never => { throw new Error('AUTOMATION_INPUT_INVALID'); };
const id = (value: unknown) => typeof value === 'string' && value.length <= 64 ? value : invalid();
const version = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : invalid();
const AMOUNT = /^(0|[1-9][0-9]{0,29})(\.[0-9]{1,18})?$/;
const closedObject = (value: unknown, keys: readonly string[]): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => keys.includes(k)) && keys.every(k => Object.hasOwn(value, k))
    ? value as Record<string, unknown> : invalid();
/** The parts only some schedules have (`schedule.ts`): each may be absent, and nothing else is admitted. */
const CALENDAR_PARTS = ['from', 'monthDays', 'weekdays', 'times'];
/** `replace`'s patch: exactly `{ schedule }`, the parts of a schedule without its time zone (it stays the rule's), in its one stored form. */
function schedulePatch(value: unknown): { readonly schedule: SchedulePatchView } {
  const sent = closedObject(value, ['schedule']).schedule, present = CALENDAR_PARTS.filter(part => sent !== null && typeof sent === 'object' && Object.hasOwn(sent, part));
  const schedule = canonicalSchedule(closedObject(sent, ['frequency', 'weekday', 'time', ...present]) as unknown as SchedulePatchView);
  // The zone is not the patch's to change: any valid one checks everything else.
  try { assertSchedule({ ...schedule, timezone: 'UTC' }); } catch { invalid(); }
  return { schedule: scheduleShape(schedule) };
}

/** What to prepare, closed on every key: an alert or a Guardian of the owner's by its id and one of its targets by its mark, one position by the names a scan gives it, or the swaps of a rebalance they pressed. */
function prepareRequest(value: unknown): GuardianPrepareRequest {
  const picks = value !== null && typeof value === 'object' && Object.hasOwn(value, 'choice'), read = (...keys: string[]) => closedObject(value, picks ? [...keys, 'choice'] : keys);
  const mark = (item: unknown) => typeof item === 'string' && /^[0-9a-f]{8}$/.test(item) ? item : invalid();
  // Which token and which market these are is for the reads to say; here they only have the shape of one.
  const choice = ({ choice: item }: Record<string, unknown>): Pick<GuardianPrepareRequest, 'choice'> => {
    if (!picks) return {};
    const { asset, market } = closedObject(item, ['asset', 'market']);
    return (asset === null || isAssetKey(asset)) && (market === null || typeof market === 'string' && (isAllocationPlace(market) || parseYieldMarketId(market))) && (asset ?? market) !== null ? { choice: { asset, market } } : invalid();
  };
  switch ((value as { from?: unknown } | null)?.from) {
    case 'OCCURRENCE': { const raw = read('from', 'occurrenceId', 'target'); return { from: 'OCCURRENCE', occurrenceId: id(raw.occurrenceId), target: raw.target === null ? null : mark(raw.target), ...choice(raw) }; }
    case 'RULE': { const raw = read('from', 'ruleId', 'target'); return { from: 'RULE', ruleId: id(raw.ruleId), target: mark(raw.target), ...choice(raw) }; }
    case 'POSITION': {
      const raw = read('from', 'network', 'protocol', 'positionId', 'asset', 'recipe'), { network, protocol, positionId, asset } = raw, place = readPositionScope({ network, protocol, positionId, asset }) ?? invalid(), recipe = readGuardianRecipe(raw.recipe);
      return { from: 'POSITION', network: place.network, protocol: place.protocol, positionId: place.positionId, asset: place.asset, recipe: recipe?.kind === 'ALLOCATE' ? invalid() : recipe ?? invalid(), ...choice(raw) };
    }
    case 'ALLOCATION': {
      const { network, swaps, observedAt } = closedObject(value, ['from', 'network', 'swaps', 'observedAt']);
      if (typeof network !== 'string' || typeof observedAt !== 'string' || observedAt.length > 32 || Number.isNaN(Date.parse(observedAt))) return invalid();
      return { from: 'ALLOCATION', network, swaps: allocationSwapsOf(swaps, network) ?? invalid(), observedAt };
    }
    default: return invalid();
  }
}

/** Runs one operation for `owner` (the verified principal). Throws a closed code for invalid arguments and every refusal. */
/**
 * `account`: the FloFi account of this request's verified session (resolved server-side by the BFF, forwarded server-to-server; null without one).
 * Only the Telegram link operations, the overview's link state (P06) and a Guardian of several wallets read it; every other operation is the verified wallet's alone.
 */
export async function runAutomationOperation(service: AutomationService, owner: Owner, method: AutomationOperation, args: readonly unknown[], account: string | null = null): Promise<unknown> {
  const arity = (n: number) => { if (args.length !== n) invalid(); };
  switch (method) {
    case 'overview': arity(0); return service.overview(owner, account);
    case 'create':
      if (args.length === 2 && typeof args[1] === 'string') return service.create(owner, args[0], args[1], account);
      arity(1); return service.create(owner, args[0], undefined, account);
    case 'reuse':
      if (args.length === 3 && typeof args[2] === 'string') return service.reuse(owner, id(args[0]), args[1], args[2], account);
      arity(2); return service.reuse(owner, id(args[0]), args[1], undefined, account);
    case 'setState': {
      arity(3);
      const action = args[2] === 'PAUSE' || args[2] === 'RESUME' || args[2] === 'ARCHIVE' ? args[2] : invalid();
      return service.setState(owner, id(args[0]), version(args[1]), action);
    }
    case 'preview': arity(1); return service.preview(owner, args[0], account);
    case 'guardianPrepare': arity(1); return service.guardianPrepare(owner, prepareRequest(args[0]), account);
    case 'rebind': arity(2); return service.rebind(owner, id(args[0]), version(args[1]));
    case 'editSchedule': arity(3); return service.editSchedule(owner, id(args[0]), version(args[1]), schedulePatch(args[2]), account);
    case 'edit': arity(4); return service.edit(owner, id(args[0]), version(args[1]), args[2], typeof args[3] === 'boolean' ? args[3] : invalid(), account);
    case 'replace': arity(3); return service.replace(owner, id(args[0]), version(args[1]), schedulePatch(args[2]));
    case 'history': arity(1); return service.history(owner, id(args[0]));
    case 'open': arity(1); return service.open(owner, id(args[0]), account);
    case 'dismiss': arity(1); return service.dismiss(owner, id(args[0]));
    case 'prepareWatch': {
      arity(2);
      const r = args[1] as { wallet?: string; quote?: string; recipient?: string; asset?: unknown; side?: unknown; network?: unknown; amount?: unknown; slippageBps?: unknown } | null;
      if (!r || typeof r !== 'object' || Object.keys(r).some(k => !['asset', 'side', 'network', 'amount', 'slippageBps', 'wallet', 'quote', 'recipient'].includes(k))) invalid();
      if (typeof r!.asset !== 'string' || (r!.side !== 'BUY' && r!.side !== 'SELL') || typeof r!.network !== 'string' || r!.network.length > 40
        || typeof r!.amount !== 'string' || !AMOUNT.test(r!.amount) || !Number.isInteger(r!.slippageBps)) invalid();
      if ([r!.wallet, r!.quote, r!.recipient].some(v => v !== undefined && (typeof v !== 'string' || v.length > 90))) invalid();
      const prepared = await service.prepareWatchAction(owner, id(args[0]), { asset: r!.asset as TradedAsset, side: r!.side as Side, network: r!.network as string,
        amount: r!.amount as string, slippageBps: r!.slippageBps as number, ...r!.wallet ? { wallet: r!.wallet } : {},
        ...r!.quote ? { quote: r!.quote } : {}, ...r!.recipient ? { recipient: r!.recipient } : {} }, account);
      return { command: prepared.command, summary: prepared.summary };
    }
    case 'telegramPortfolio':
      arity(2);
      return service.telegramPortfolio(owner, account, id(args[0]), typeof args[1] === 'boolean' ? args[1] : invalid());
    case 'telegramLinkCode': arity(0); return service.telegramLinkCode(owner, account);
    case 'telegramUnlink': arity(0); return service.telegramUnlink(owner, account);
  }
}
