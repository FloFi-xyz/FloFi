// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: Guardians over several wallets, composed from the automation operations, through the real owner boundary (`automation-operation.ts`) and a stand-in for the API
 * behind it that keeps rules the way the store does (one owner each, compare-and-set on version, one rule per proposal). The same composition over the real service and PostgreSQL is
 * `guardian-operation.pg.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { guardianPreset, readGuardian, type Guardian } from '../automations/guardian';
import type { RuleView } from '../automations/views';
import type { GuardianSettings } from '../domain/guardian-view';
import type { WorkflowOwner } from '../domain/saved-workflow';
import type { DefiPosition, PositionAsset, PositionScan } from '../domain/defi-positions';
import { guardedPosition, guardiansOfPosition } from '../domain/guardian-view';
import { guardianRule, guardiansView, guardianView, report, target, without } from '../test-utils/guardian-fixture';
import { CHAIN_NOW, worldSeams } from '../test-utils/portfolio-chain-fixtures';
import { readPortfolioSnapshot } from './portfolio-service';

const session = vi.hoisted(() => ({ proven: vi.fn(), account: vi.fn() }));
vi.mock('./session-principal', () => ({ currentWalletPrincipals: session.proven }));
vi.mock('./history-principals', async original => ({ ...await original<typeof import('./history-principals')>(), accountWalletPrincipals: session.account }));
const { changeGuardian, createGuardian, editGuardian, guardianHistory, guardianIdOf, guardiansOf, prepareGuardian, previewGuardian } = await import('./guardian-operation');

const A: WorkflowOwner = { namespace: 'eip155', address: '0x' + 'a'.repeat(40) }, B: WorkflowOwner = { namespace: 'eip155', address: '0x' + 'b'.repeat(40) }, S: WorkflowOwner = { namespace: 'solana', address: 'So11111111111111111111111111111111111111112' };
const keyOf = (owner: WorkflowOwner) => `${owner.namespace}:${owner.address}`, wallet = (i: number): WorkflowOwner => ({ namespace: 'eip155', address: '0x' + i.toString(16).padStart(40, '0') });
const settings = (over: Partial<GuardianSettings> = {}): GuardianSettings => ({ name: 'My loans', type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, ...guardianPreset('LENDING'), recipe: null, timezone: 'America/Sao_Paulo', telegram: true, ...over });

type Stored = { rule: RuleView; owner: string; proposal: string | null; digest: string };
type Call = { method: string; owner: string; args: readonly unknown[] };
/** The API of the remote runtime: what crosses the boundary is a verified owner header and arguments, never a browser's word. */
function api() {
  const rules: Stored[] = [], calls: Call[] = [], failing = new Map<string, string | 'THROW' | 'GARBAGE'>();
  let made = 0, active = 0, most = 0, linked: readonly string[] = [];
  const ok = (value: unknown) => ({ ok: true, value }), no = (code: string) => ({ ok: false, code });
  const viewOf = (input: { name: string; timezone: string; expiresAt: string | null; guardian: Omit<Guardian, 'version' | 'account'> }) => {
    const read = readGuardian({ ...input.guardian, version: 1, account: null });
    if (!read.ok) throw new Error(read.code);
    return { name: input.name, timezone: input.timezone, expiresAt: input.expiresAt, guardian: { ...without(read.guardian, 'version', 'account'), text: { EN: '', PT: '' }, report: null, attention: null } };
  };
  const answer = ({ method, owner, args }: Call): unknown => {
    const mine = rules.filter(item => item.owner === owner), found = mine.find(item => item.rule.ruleId === args[0]);
    const cas = (change: Partial<RuleView>) => { if (!found) return no('AUTOMATION_NOT_FOUND'); if (found.rule.version !== args[1]) return no('AUTOMATION_VERSION_CONFLICT'); found.rule = { ...found.rule, ...change, version: found.rule.version + 1 }; return ok(found.rule); };
    switch (method) {
      case 'availability': return ok({ enabled: true, code: null });
      case 'overview': return ok({ rules: mine.map(item => item.rule), pending: mine.filter(item => item.rule.pending).map(item => ({ occurrenceId: `occ_of_${item.rule.ruleId}`, ruleId: item.rule.ruleId })), recent: [], capabilities: { guardianMetrics: ['HEALTH_FACTOR'] },
        telegram: { available: true, linked: linked.includes(owner) ? { expiresAt: '2027-01-01T00:00:00Z' } : null } });
      case 'create': {
        const [input, proposal = null] = args as [Parameters<typeof viewOf>[0], string?], digest = JSON.stringify(input), before = mine.find(item => item.proposal !== null && item.proposal === proposal);
        if (before) return before.digest === digest ? ok(before.rule) : no('IDEMPOTENCY_KEY_REUSED');
        const rule = { ...viewOf(input), ruleId: `aut_${String.fromCharCode(97 + made++).repeat(26)}`, kind: 'PRICE_TRIGGER', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', version: 1, telegramEnabled: true, pending: 0 } as unknown as RuleView;
        rules.push({ rule, owner, proposal, digest });
        return ok(rule);
      }
      case 'edit': return cas({ ...viewOf(args[2] as Parameters<typeof viewOf>[0]), telegramEnabled: args[3] as boolean } as Partial<RuleView>);
      case 'setState': return cas({ state: { PAUSE: 'PAUSED', RESUME: 'ACTIVE', ARCHIVE: 'ARCHIVED' }[args[2] as 'PAUSE'] as RuleView['state'] });
      case 'history': return found ? ok({ rule: found.rule, entries: [], occurrences: [] }) : no('AUTOMATION_NOT_FOUND');
      default: return ok({ method, args });
    }
  };
  const transport = vi.fn(async (url: URL | string, init?: RequestInit) => {
    const call = { method: String(url).split('/').at(-1)!, owner: (init!.headers as Record<string, string>)['x-flofi-workflow-owner'] ?? '', args: (JSON.parse(String(init!.body)) as { args: unknown[] }).args };
    calls.push(call); active++; most = Math.max(most, active);
    await new Promise(resolve => setTimeout(resolve, 1)); active--;
    const failure = failing.get(`${call.method}|${call.owner}`) ?? failing.get(`${call.method}|*`);
    if (failure === 'THROW') throw new Error('socket closed');
    return Response.json(failure === 'GARBAGE' ? { ok: true, value: {} } : failure ? no(failure) : answer(call));
  }) as unknown as typeof fetch;
  return { rules, calls, failing, transport, most: () => most, link: (...owners: WorkflowOwner[]) => { linked = owners.map(keyOf); }, of: (owner: WorkflowOwner) => rules.filter(item => item.owner === keyOf(owner)).map(item => item.rule) };
}
let server: ReturnType<typeof api>;
/** A session that holds these wallets. */
const as = (...principals: WorkflowOwner[]) => ({ principals: async () => principals, env: { API_BASE_URL: 'https://api.flofi.example/', API_AUTH_TOKEN: 'token' }, transport: server.transport, account: async () => null });
const value = <T,>(result: { ok: true; value: T } | { ok: false; code: string }): T => { if (!result.ok) throw new Error(result.code); return result.value; };
const asked = (method: string) => server.calls.filter(call => call.method === method);
beforeEach(() => { server = api(); session.proven.mockReset().mockResolvedValue([]); session.account.mockReset().mockResolvedValue([]); });

describe('every Guardian of the session’s wallets', () => {
  it('reads each wallet once, and answers only Guardians that exist, each with its own wallet', async () => {
    value(await createGuardian(settings(), [A, S], 'p1', as(A, S)));
    value(await createGuardian(settings({ name: 'Deleted' }), [A], 'p2', as(A)));
    value(await changeGuardian([{ ...A, ruleId: server.of(A)[1]!.ruleId, version: 1 }], 'DELETE', as(A)));
    server.rules.push({ rule: { ...without(server.of(A)[0]!, 'guardian'), ruleId: 'aut_ordinary', pending: 1 }, owner: keyOf(A), proposal: null, digest: '' });
    server.rules[1]!.rule = { ...server.rules[1]!.rule, pending: 1 }; server.link(S); server.calls.length = 0;
    const view = value(await guardiansOf(null, as(A, S)));
    expect(asked('overview').map(call => call.owner)).toEqual([keyOf(A), keyOf(S)]);
    expect(view.rules.map(rule => [rule.owner, rule.name, rule.ruleId])).toEqual([[A, 'My loans', server.of(A)[0]!.ruleId], [S, 'My loans', server.of(S)[0]!.ruleId]]);
    expect(view.pending.map(alert => alert.ruleId)).toEqual([server.of(S)[0]!.ruleId]);
    expect(view).toMatchObject({ wallets: [{ ...A, telegram: false }, { ...S, telegram: true }], unread: [], omittedWallets: 0, metrics: ['HEALTH_FACTOR'], telegramLinked: true });
    expect(view).not.toHaveProperty('walletsUnknown');
  });
  it.each([['a refusal', 'AUTOMATION_STORE_UNAVAILABLE', 'AUTOMATION_STORE_UNAVAILABLE'], ['a lost connection', 'THROW', 'AUTOMATION_UNAVAILABLE'], ['an answer that is not one', 'GARBAGE', 'AUTOMATION_UNAVAILABLE']] as const)(
    '%s in one wallet is said, and hides no other', async (_, failure, code) => {
      value(await createGuardian(settings(), [A, B], 'p1', as(A, B)));
      server.failing.set(`overview|${keyOf(A)}`, failure);
      const view = value(await guardiansOf(null, as(A, B)));
      expect(view.rules.map(rule => rule.owner)).toEqual([B]);
      expect([view.unread, view.wallets]).toEqual([[{ ...A, code }], [A, { ...B, telegram: false }]]);
    });
  it('when no wallet answers, each one is said and nothing is called empty; a deployment without automations is that, not a failure', async () => {
    server.failing.set('overview|*', 'AUTOMATION_UNAVAILABLE');
    expect(value(await guardiansOf(null, as(A, B))).unread).toHaveLength(2);
    server.failing.set('overview|*', 'AUTOMATIONS_NOT_ENABLED');
    expect(await guardiansOf(null, as(A, B))).toEqual({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED' });
  });
  it('a session without a wallet reads nobody, and still learns whether this deployment serves them', async () => {
    expect(value(await guardiansOf(null, as()))).toEqual({ wallets: [], rules: [], pending: [], unread: [], omittedWallets: 0, metrics: [], telegramLinked: false });
    expect(server.calls.map(call => [call.method, call.owner])).toEqual([['availability', '']]);
    server.failing.set('availability|*', 'AUTOMATION_UNAVAILABLE');
    expect(await guardiansOf(null, as())).toEqual({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
  });
  it('covers six wallets, says how many it left, and puts the page’s own first; a wallet that is not this session’s is never asked', async () => {
    const many = Array.from({ length: 8 }, (_, i) => wallet(i + 1));
    const first = value(await guardiansOf(null, as(...many)));
    expect([first.wallets.length, first.omittedWallets, asked('overview').length]).toEqual([6, 2, 6]);
    expect(first.wallets.map(item => item.address)).not.toContain(wallet(8).address);
    const shown = value(await guardiansOf({ namespace: 'eip155', address: wallet(8).address }, as(...many)));
    expect([shown.wallets[0]!.address, shown.omittedWallets]).toEqual([wallet(8).address, 2]);
    server.calls.length = 0;
    const foreign = value(await guardiansOf(B, as(A)));
    expect([foreign.wallets.map(item => item.address), foreign.omittedWallets, server.calls.map(call => call.owner)]).toEqual([[A.address], 0, [keyOf(A)]]);
  });
  it('one account never sees another’s: the wallets are the session’s, whatever was read before', async () => {
    value(await createGuardian(settings({ name: 'Of A' }), [A], 'p1', as(A))); value(await createGuardian(settings({ name: 'Of B' }), [B], 'p1', as(B)));
    expect(value(await guardiansOf(null, as(A))).rules.map(rule => rule.name)).toEqual(['Of A']);
    expect(value(await guardiansOf(null, as(B))).rules.map(rule => rule.name)).toEqual(['Of B']);
    // The wallets come from this request: the ones proved here and the ones its account holds.
    const own = without(as(), 'principals');
    session.proven.mockResolvedValue([A]); session.account.mockResolvedValue([A, B]);
    expect(value(await guardiansOf(null, own)).rules.map(rule => rule.name)).toEqual(['Of A', 'Of B']);
    session.account.mockRejectedValue(new Error('database'));
    expect(value(await guardiansOf(null, own))).toMatchObject({ wallets: [{ address: A.address }], walletsUnknown: true });
  });
});

describe('creating one Guardian in several wallets', () => {
  it('is one rule in each, with one id the server gives, and nothing of who holds the wallet comes from the browser', async () => {
    const made = value(await createGuardian(settings(), [A, B, S], 'chat:42', as(A, B, S)));
    expect(made).toEqual([A, B, S].map(owner => ({ ...owner, ok: true, ruleId: server.of(owner)[0]!.ruleId, code: null })));
    const ids = [A, B, S].map(owner => server.of(owner)[0]!.guardian!.id);
    expect(new Set(ids).size).toBe(1); expect(ids[0]).toMatch(/^grd_[a-z2-7]{26}$/);
    const [input, proposal] = asked('create')[0]!.args as [Record<string, unknown>, string];
    expect(proposal).toBe('chat:42');
    expect(input).toMatchObject({ version: 1, kind: 'PRICE_TRIGGER', name: 'My loans', timezone: 'America/Sao_Paulo', action: null, expiresAt: null, limits: { cooldownMinutes: 0 } });
    expect(Object.keys(input.guardian as object).sort()).toEqual(['cooldownMinutes', 'expression', 'id', 'mode', 'recipe', 'recovery', 'scope', 'type']);
    // Each wallet's own reading takes one of the deployment's two slots.
    expect(server.most()).toBe(2);
  });
  it('asked again after some wallets failed, it finds the rules that exist and makes the missing ones', async () => {
    server.failing.set(`create|${keyOf(B)}`, 'THROW');
    const first = value(await createGuardian(settings(), [A, B], 'p1', as(A, B)));
    expect(first.map(item => [item.ok, item.code])).toEqual([[true, null], [false, 'AUTOMATION_UNAVAILABLE']]);
    server.failing.clear();
    const again = value(await createGuardian(settings(), [A, B], 'p1', as(A, B)));
    expect(again.map(item => [item.ok, item.ruleId])).toEqual([[true, first[0]!.ruleId], [true, server.of(B)[0]!.ruleId]]);
    expect([server.of(A).length, server.of(B).length, server.of(A)[0]!.guardian!.id === server.of(B)[0]!.guardian!.id]).toEqual([1, 1, true]);
    // Only the wallets that were missing may be named the second time, and another wallet may join.
    value(await createGuardian(settings(), [S], 'p1', as(S)));
    expect(server.of(S)[0]!.guardian!.id).toBe(server.of(A)[0]!.guardian!.id);
  });
  it('other settings under the same proposal are another Guardian: refused where the first one is, and never mixed with it', async () => {
    value(await createGuardian(settings(), [A], 'p1', as(A)));
    const other = value(await createGuardian(settings({ cooldownMinutes: 5 }), [A, B], 'p1', as(A, B)));
    expect(other.map(item => item.code)).toEqual(['IDEMPOTENCY_KEY_REUSED', null]);
    expect(server.of(B)[0]!.guardian!.id).not.toBe(server.of(A)[0]!.guardian!.id);
    // The same Guardian written in another order, or with a space after its name, is the same one.
    const { name, ...rest } = settings(); expect(value(await createGuardian({ ...rest, name: `${name} ` }, [A], 'p1', as(A)))[0]).toMatchObject({ ok: true, ruleId: server.of(A)[0]!.ruleId });
    expect(guardianIdOf('p1', settings())).toBe(server.of(A)[0]!.guardian!.id); expect(guardianIdOf('p2', settings())).not.toBe(guardianIdOf('p1', settings()));
  });
  it('a wallet this session does not hold is refused before anything leaves, and the others go on', async () => {
    const made = value(await createGuardian(settings(), [B, A], 'p1', as(A)));
    expect(made).toEqual([{ ...B, ok: false, ruleId: null, code: 'WALLET_SESSION_REQUIRED' }, { ...A, ok: true, ruleId: server.of(A)[0]!.ruleId, code: null }]);
    expect(server.calls.map(call => call.owner)).toEqual([keyOf(A)]);
  });
  it('gives each wallet its own part of the scope, and is not created where it could watch nothing', async () => {
    const on = async (scope: GuardianSettings['scope'], over: Partial<GuardianSettings> = {}) => value(await createGuardian(settings({ scope, ...over }), [A, S], `p${server.calls.length}`, as(A, S))).map(item => item.code);
    const wide = { kind: 'WALLET' as const, networks: [], protocols: [], assets: [] };
    expect(await on({ ...wide, networks: ['base'] })).toEqual([null, 'CONDITION_WALLET_NETWORK_MISMATCH']);
    expect(await on({ ...wide, protocols: ['Kamino Lend'] })).toEqual(['CONDITION_WALLET_NETWORK_MISMATCH', null]);
    expect(await on({ ...wide, networks: ['base', 'solana'] })).toEqual([null, null]);
    const [evm, solana] = [A, S].map(owner => server.of(owner).at(-1)!.guardian!);
    expect([evm!.scope, solana!.scope, evm!.id === solana!.id]).toEqual([{ ...wide, networks: ['base'] }, { ...wide, networks: ['solana'] }, true]);
    // An edit is split the same way, and a wallet it leaves nothing for keeps what it had.
    const both = [A, S].map(owner => ({ ...owner, ruleId: server.of(owner).at(-1)!.ruleId, version: 1 }));
    expect(value(await editGuardian(both, settings({ scope: { ...wide, networks: ['ethereum'] } }), as(A, S))).map(item => item.code)).toEqual([null, 'CONDITION_WALLET_NETWORK_MISMATCH']);
    expect([server.of(A).at(-1)!.guardian!.scope, server.of(S).at(-1)!.version]).toEqual([{ ...wide, networks: ['ethereum'] }, 1]);
    expect(await on({ ...wide, assets: ['solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'] }, { type: 'STABLECOIN', ...guardianPreset('STABLECOIN') })).toEqual(['CONDITION_WALLET_NETWORK_MISMATCH', null]);
    expect(await on({ kind: 'POSITION', network: 'solana', protocol: 'Kamino Lend', positionId: 'solana:kamino:x', asset: null })).toEqual(['CONDITION_WALLET_NETWORK_MISMATCH', null]);
  });
  it('"not on Telegram" is saved with it, once: what its owner chose later is not undone by asking again', async () => {
    const quiet = settings({ telegram: false });
    expect(value(await createGuardian(quiet, [A], 'p1', as(A)))[0]).toMatchObject({ ok: true, code: null });
    expect(asked('edit').map(call => [call.args[1], call.args[3]])).toEqual([[1, false]]);
    expect(server.of(A)[0]).toMatchObject({ telegramEnabled: false, version: 2 });
    server.rules[0]!.rule = { ...server.rules[0]!.rule, telegramEnabled: true, version: 3 };
    value(await createGuardian(quiet, [A], 'p1', as(A)));
    expect([asked('edit').length, server.of(A)[0]!.telegramEnabled]).toEqual([1, true]);
    // It exists and watches; only that choice was not saved, and it is said.
    server.failing.set(`edit|${keyOf(B)}`, 'AUTOMATION_UNAVAILABLE');
    expect(value(await createGuardian(quiet, [B], 'p2', as(B)))[0]).toEqual({ ...B, ok: true, ruleId: server.of(B)[0]!.ruleId, code: 'GUARDIAN_TELEGRAM_UNCHANGED' });
  });
  it('does not bring back one its owner deleted', async () => {
    const [made] = value(await createGuardian(settings(), [A], 'p1', as(A)));
    value(await changeGuardian([{ ...A, ruleId: made!.ruleId!, version: 1 }], 'DELETE', as(A)));
    expect(value(await createGuardian(settings(), [A], 'p1', as(A)))).toEqual([{ ...A, ok: false, ruleId: made!.ruleId, code: 'AUTOMATION_ARCHIVED' }]);
  });
  it('reads every argument closed: nothing malformed reaches a wallet', async () => {
    const code = async (draft: unknown, wallets: unknown = [A], proposal: unknown = 'p1') => { const result = await createGuardian(draft, wallets, proposal, as(A, B)); return result.ok ? 'OK' : result.code; };
    expect(await Promise.all([code(settings(), []), code(settings(), Array.from({ length: 7 }, (_, i) => wallet(i + 1))), code(settings(), [A, A]), code(settings(), [{ ...A, address: A.address.toUpperCase() }]), code(settings(), 'all'), code(settings(), [null])]))
      .toEqual(['GUARDIAN_WALLET_REQUIRED', 'GUARDIAN_TOO_MANY_WALLETS', 'AUTOMATION_INPUT_INVALID', 'AUTOMATION_INPUT_INVALID', 'AUTOMATION_INPUT_INVALID', 'AUTOMATION_INPUT_INVALID']);
    expect(await Promise.all([code(null), code(without(settings(), 'telegram')), code({ ...settings(), id: `grd_${'z'.repeat(26)}` }), code({ ...settings(), account: 'acct_x' }), code(settings({ name: '  ' })), code(settings({ timezone: 'Mars/Base' })), code(settings({ telegram: 'yes' as never })), code(settings(), [A], 'a b'), code(settings(), [A], 7)]))
      .toEqual(['AUTOMATION_INPUT_INVALID', 'AUTOMATION_INPUT_INVALID', 'AUTOMATION_INPUT_INVALID', 'AUTOMATION_INPUT_INVALID', 'AUTOMATION_NAME_INVALID', 'AUTOMATION_SCHEDULE_INVALID', 'AUTOMATION_INPUT_INVALID', 'AUTOMATION_INPUT_INVALID', 'AUTOMATION_INPUT_INVALID']);
    expect(await Promise.all([code(settings({ mode: 'EXECUTE' as never })), code(settings({ mode: 'PREPARE' })), code(settings({ scope: { kind: 'WALLET', networks: 'base', protocols: [], assets: [] } as never })), code(settings({ expression: { ...guardianPreset('LIQUIDITY').expression } }))])).toEqual(['GUARDIAN_INVALID', 'GUARDIAN_RECIPE_INVALID', 'GUARDIAN_SCOPE_INVALID', 'GUARDIAN_CONDITION_INVALID']);
    expect(server.calls).toEqual([]);
  });
});

describe('changing a Guardian, wallet by wallet', () => {
  const refs = () => [A, B].map(owner => ({ ...owner, ruleId: server.of(owner)[0]!.ruleId, version: server.of(owner)[0]!.version }));
  beforeEach(async () => { value(await createGuardian(settings(), [A, B], 'p1', as(A, B))); server.calls.length = 0; });
  it('an edit keeps which Guardian it is, its type and its end, whatever the browser holds', async () => {
    server.rules[0]!.rule = { ...server.rules[0]!.rule, expiresAt: '2027-03-01T00:00:00.000Z' };
    const before = server.of(A)[0]!.guardian!.id, stricter = settings({ name: 'Stricter', cooldownMinutes: 60, telegram: false });
    expect(value(await editGuardian(refs(), stricter, as(A, B))).map(item => [item.ok, item.code])).toEqual([[true, null], [true, null]]);
    expect([A, B].map(owner => server.of(owner)[0]).map(rule => [rule!.name, rule!.guardian!.id, rule!.guardian!.cooldownMinutes, rule!.telegramEnabled, rule!.expiresAt])).toEqual([['Stricter', before, 60, false, '2027-03-01T00:00:00.000Z'], ['Stricter', before, 60, false, null]]);
    expect(value(await editGuardian(refs(), settings({ type: 'REWARDS', ...guardianPreset('REWARDS') }), as(A, B))).map(item => item.code)).toEqual(['GUARDIAN_TYPE_FIXED', 'GUARDIAN_TYPE_FIXED']);
  });
  it('BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: settings made from a view without its other wallets never save it without them', async () => {
    const scope = { kind: 'PORTFOLIO' as const, wallets: [A, B].map(({ namespace, address }) => ({ namespace: namespace as 'eip155', address })), target: [{ coin: 'BTC' as const, bps: 5_000 }, { coin: 'ETH' as const, bps: 5_000 }], only: false }, alone = { ...scope, wallets: scope.wallets.slice(0, 1) };
    const allocation = (over: Partial<GuardianSettings> = {}) => settings({ name: 'Mix', type: 'ALLOCATION', ...guardianPreset('ALLOCATION'), scope, schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [1] }, ...over });
    const [made] = value(await createGuardian(allocation(), [A], 'mix', as(A, B))), ref = { namespace: A.namespace, address: A.address, ruleId: made!.ruleId!, version: 1 }, saved = () => server.of(A).find(rule => rule.ruleId === ref.ruleId)!;
    expect(value(await editGuardian([ref], allocation({ scope: alone, name: 'Narrow' }), as(A))).map(item => item.code)).toEqual(['ACCOUNT_SESSION_REQUIRED']); expect(saved()).toMatchObject({ name: 'Mix', guardian: { scope: { wallets: scope.wallets } } });
    expect(value(await editGuardian([ref], allocation({ scope: alone, name: 'Narrow' }), as(A, B))).map(item => item.ok)).toEqual([true]); expect(saved().name).toBe('Narrow');
  });
  it('one wallet’s newer version refuses that wallet alone, and nothing is undone in the other', async () => {
    const seen = refs();
    value(await changeGuardian([seen[1]!], 'PAUSE', as(A, B)));
    expect(value(await editGuardian(seen, settings({ name: 'New name' }), as(A, B))).map(item => item.code)).toEqual([null, 'AUTOMATION_VERSION_CONFLICT']);
    expect([server.of(A)[0]!.name, server.of(B)[0]!.name, server.of(B)[0]!.state]).toEqual(['New name', 'My loans', 'PAUSED']);
  });
  it('pauses, resumes and deletes by the version its owner saw; a wallet that fails keeps its rule and says so', async () => {
    server.failing.set(`setState|${keyOf(B)}`, 'THROW');
    expect(value(await changeGuardian(refs(), 'PAUSE', as(A, B)))).toEqual([{ ...A, ok: true, ruleId: server.of(A)[0]!.ruleId, code: null }, { ...B, ok: false, ruleId: server.of(B)[0]!.ruleId, code: 'AUTOMATION_UNAVAILABLE' }]);
    server.failing.clear();
    expect(value(await changeGuardian([refs()[0]!], 'RESUME', as(A, B)))[0]!.ok).toBe(true); expect(value(await changeGuardian(refs(), 'DELETE', as(A, B))).every(item => item.ok)).toBe(true);
    expect(asked('setState').map(call => call.args[2])).toEqual(['PAUSE', 'PAUSE', 'RESUME', 'ARCHIVE', 'ARCHIVE']);
    expect([server.of(A)[0]!.state, server.of(B)[0]!.state]).toEqual(['ARCHIVED', 'ARCHIVED']);
  });
  it('never changes a rule of a wallet this session does not hold, even by its exact id and version', async () => {
    const both = refs();
    expect(value(await editGuardian(both, settings({ name: 'Mine now' }), as(A))).map(item => item.code)).toEqual([null, 'WALLET_SESSION_REQUIRED']);
    expect(value(await changeGuardian([refs()[0]!, both[1]!], 'DELETE', as(A))).map(item => item.code)).toEqual([null, 'WALLET_SESSION_REQUIRED']);
    // B's rule asked for as if it were A's is simply not there.
    expect(value(await changeGuardian([{ ...A, ruleId: both[1]!.ruleId, version: 1 }], 'DELETE', as(A)))[0]!.code).toBe('AUTOMATION_NOT_FOUND');
    expect(await guardianHistory({ ...A, ruleId: both[1]!.ruleId }, as(A))).toEqual({ ok: false, code: 'AUTOMATION_NOT_FOUND' }); expect(await guardianHistory(both[1], as(A))).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(server.of(B)[0]).toMatchObject({ state: 'ACTIVE', name: 'My loans', version: 1 });
  });
  it('an ordinary automation is not edited or read as a Guardian, and one from a newer FloFi is left as it is', async () => {
    const [mine, theirs] = refs();
    server.rules[0]!.rule = without(server.rules[0]!.rule, 'guardian'); server.rules[1]!.rule = { ...server.rules[1]!.rule, guardian: null };
    expect(value(await editGuardian([mine!, theirs!], settings(), as(A, B))).map(item => item.code)).toEqual(['GUARDIAN_NOT_FOUND', 'CONDITION_UNSUPPORTED']);
    expect([asked('edit').length, await guardianHistory(mine, as(A))]).toEqual([0, { ok: false, code: 'GUARDIAN_NOT_FOUND' }]);
  });
  it('refuses a change it does not know and rules that are not named exactly, before any wallet is asked', async () => {
    const [mine] = refs(), code = async (rules: unknown, change: unknown) => { const result = await changeGuardian(rules, change, as(A, B)); return result.ok ? 'OK' : result.code; };
    expect(new Set(await Promise.all([code(refs(), 'ARCHIVE'), code(refs(), 'constructor'), code(refs(), null), code([], 'PAUSE'), code([mine, mine], 'PAUSE'), code([{ ...mine, version: 0 }], 'PAUSE'), code([{ ...mine, version: '1' }], 'PAUSE'), code([{ ...mine, ruleId: 'aut_1' }], 'PAUSE'),
      code(Array.from({ length: 51 }, () => mine), 'PAUSE'), code('all', 'PAUSE')]))).toEqual(new Set(['AUTOMATION_INPUT_INVALID']));
    expect(server.calls).toEqual([]);
  });
});

describe('a position card of the Portfolio', () => {
  const asset = (n: number, symbol: string): PositionAsset => ({ address: '0x' + n.toString(16).padStart(40, '0'), symbol, decimals: 6, units: '5000000', valuation: null });
  const scan = (chain: string, network: string, protocol: PositionScan['protocol'], positions: readonly DefiPosition[]): PositionScan => ({ chain, network, protocol, status: 'COMPLETE', observedAt: CHAIN_NOW.toISOString(), provenance: 'MOCKED', positions });
  const solana = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', pool = (id: string): DefiPosition => ({ id, type: 'LIQUIDITY', assets: [asset(1, 'WETH'), asset(2, 'USDC')] });
  const earn = { ref: { protocol: 'jupiter-lend', chain: solana, kind: 'JUPITER_EARN', positionId: 'jlUSDCshareMint', owner: S.address }, supplied: [], borrowed: [], risk: { model: 'NONE' } } as unknown as NonNullable<DefiPosition['lending']>;
  const scans: Record<'eip155' | 'solana', readonly PositionScan[]> = { solana: [scan(solana, 'Solana', 'Jupiter Lend', [{ id: 'row', type: 'SUPPLIED', assets: [asset(2, 'USDC')], lending: earn }])],
    eip155: [scan('eip155:8453', 'Base', 'Aave V3', [{ id: 'a:supply', type: 'SUPPLIED', assets: [asset(3, 'cbBTC')] }, { id: 'b:supply', type: 'SUPPLIED', assets: [asset(4, 'DAI')] }, { id: 'c:debt', type: 'VARIABLE_DEBT', assets: [asset(2, 'USDC')] }]),
      scan('eip155:8453', 'Base', 'Uniswap V3', [pool('4021')]), scan('eip155:42161', 'Arbitrum One', 'Uniswap V3', [pool('4021')])] };
  it.each([A, S])('is named exactly as the server’s own snapshot names it: %j', async owner => {
    const read = await readPortfolioSnapshot({ wallets: [{ ...owner, verified: true, origin: 'CONNECTED' }], env: {}, seams: { limiter: null, now: () => CHAIN_NOW, positions: async () => scans[owner.namespace], discovery: { indexer: null }, wallet: worldSeams({}) } });
    if (!read.ok) throw new Error(read.code);
    const place = (item: { network: string; protocol: string | null; positionId: string | null }) => `${item.network}|${item.protocol}|${item.positionId}`, cards = scans[owner.namespace].flatMap(item => item.positions.map(row => guardedPosition(owner, item, row)));
    const listed = new Set(read.snapshot.rows.filter(row => row.positionId !== null).map(place));
    expect(new Set(cards.map(place))).toEqual(listed); expect(listed.size).toBe(owner === A ? 3 : 1);
  });
  it('every row of an Aave account shares its Guardian, and the same pool id on another network does not', () => {
    const cards = scans.eip155.flatMap(item => item.positions.map(row => guardedPosition(A, item, row))), view = guardiansView([guardianRule(A, 'c', guardianView('LENDING', { report: report([target()]) })),
      guardianRule(A, 'd', guardianView('LIQUIDITY', { scope: { kind: 'POSITION', network: 'base', protocol: 'Uniswap V3', positionId: 'eip155:8453:Uniswap V3:4021', asset: null } }))]);
    expect(cards.map(card => guardiansOfPosition(view, card).map(found => found.rule.ruleId.at(-1)))).toEqual([['c'], ['c'], ['c'], ['d'], []]);
  });
});

describe('looking and preparing', () => {
  it('a preview is the automation it would be, asked of one wallet, and creates nothing', async () => {
    expect(value(await previewGuardian(settings(), A, as(A)))).toMatchObject({ method: 'preview', args: [{ kind: 'PRICE_TRIGGER', name: 'My loans', guardian: { type: 'LENDING' } }] });
    expect([server.rules.length, await previewGuardian(settings({ scope: { kind: 'WALLET', networks: ['solana'], protocols: [], assets: [] } }), A, as(A)), await previewGuardian(settings(), B, as(A)), await previewGuardian({}, A, as(A))])
      .toEqual([0, { ok: false, code: 'CONDITION_WALLET_NETWORK_MISMATCH' }, { ok: false, code: 'WALLET_SESSION_REQUIRED' }, { ok: false, code: 'AUTOMATION_INPUT_INVALID' }]);
  });
  it('a preparation is asked as the verified wallet, with the request the service reads', async () => {
    const request = { from: 'OCCURRENCE' as const, occurrenceId: 'occ_1', target: '0badf00d' };
    expect(value(await prepareGuardian(A, request, as(A)))).toMatchObject({ method: 'guardianPrepare', args: [request] });
    expect([await prepareGuardian(B, request, as(A)), await prepareGuardian(A, null, as(A)), await prepareGuardian('me', request, as(A))]).toEqual([{ ok: false, code: 'WALLET_SESSION_REQUIRED' }, { ok: false, code: 'AUTOMATION_INPUT_INVALID' }, { ok: false, code: 'AUTOMATION_INPUT_INVALID' }]);
  });
});

describe('BUILD-FLOFI-PERFORMANCE-CORE-001: one answer over several wallets', () => {
  it('checks the account session once, however many wallets are read', async () => {
    const account = vi.fn(async () => null);
    value(await guardiansOf(null, { ...as(A, B, S), account })); expect(asked('overview')).toHaveLength(3); expect(account).toHaveBeenCalledTimes(1);
    value(await guardiansOf(null, { ...as(A, B, S), account })); expect(account).toHaveBeenCalledTimes(2); // asked again for the next request
  });
});
