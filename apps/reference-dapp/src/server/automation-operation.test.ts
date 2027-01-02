// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the BFF boundary of Automations on the remote runtime (Vercel → Railway API), without a database: only a wallet
 * this request proved is forwarded, as the server-to-server owner header; automation approval links (and only those) are forwarded with
 * the proven wallets; an API without automations, a broken body or a transport failure fail closed. (The full path against the real API
 * server and PostgreSQL is `automations/remote.pg.test.ts`.)
 */
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { SEQUENCES_HEADER } from '../automations/api-headers';
import { automationAvailability, automationOperation, remoteApproval, remoteAutomationApproval } from './automation-operation';
import { historyPrincipals } from './history-principals';
import { currentWalletPrincipals } from './session-principal';

vi.mock('./history-principals', () => ({ historyPrincipals: vi.fn() }));
vi.mock('./session-principal', () => ({ currentWalletPrincipals: vi.fn() }));

const evm: WorkflowOwner = { namespace: 'eip155', address: '0x' + 'a'.repeat(40) };
const solana: WorkflowOwner = { namespace: 'solana', address: 'So11111111111111111111111111111111111111112' };
const REMOTE = { API_BASE_URL: 'https://api.flofi.example/', API_AUTH_TOKEN: 'api-token' };
const reply = (body: unknown, status = 200) => vi.fn().mockImplementation(async () => Response.json(body, { status }));

describe('BUILD-AUTOMATION-001 Automations BFF on the remote runtime', () => {
  it.each([evm, solana])('reuses a verified account wallet for management without promoting it to approval authority %j', async owner => {
    const transport = reply({ ok: true, value: { rules: [] } });
    vi.mocked(historyPrincipals).mockResolvedValue([owner]);
    vi.mocked(currentWalletPrincipals).mockResolvedValue([]);
    expect(await automationOperation('overview', [], owner, { env: REMOTE, transport })).toMatchObject({ ok: true });
    expect(await automationOperation('create', [{ name: 'Draft' }], owner, { env: REMOTE, transport })).toMatchObject({ ok: true });
    expect((transport.mock.calls[0] as [URL, RequestInit])[1].headers).toHaveProperty('x-flofi-workflow-owner', `${owner.namespace}:${owner.address}`);
    transport.mockClear();
    await remoteApproval('claim', ['flofi_auhs_' + 'A'.repeat(43), false], { env: REMOTE, transport });
    expect((transport.mock.calls[0] as [URL, RequestInit])[1].headers).not.toHaveProperty('x-flofi-wallet-principals');
  });

  it('BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: a Guardian of several wallets is shown whole only to a request that proved them all, and a preparation carries its account', async () => {
    const guardian = { scope: { kind: 'PORTFOLIO', wallets: [evm, solana], target: [], only: false }, attention: 'ALERT', report: { asOf: '2026-12-01T00:00:00.000Z', scan: 'COMPLETE', code: null, targets: [{ value: '31.7' }], untracked: 0 } }, rule = { ruleId: 'r', executionMode: 'CONFIRM_EACH_TIME', lastOutcome: 'TRIGGERED', guardian };
    const transport = reply({ ok: true, value: { rules: [rule], pending: [{ ruleId: 'r' }], recent: [] } }), ask = (...proven: readonly WorkflowOwner[]) => automationOperation('overview', [], evm, { principals: async () => proven, account: async () => null, env: REMOTE, transport });
    expect(JSON.stringify(await ask(evm))).not.toMatch(/31\.7|TRIGGERED|So111/); expect(JSON.stringify(await ask(evm, solana))).toMatch(/31\.7/);
    transport.mockClear(); await automationOperation('guardianPrepare', [{}], evm, { principals: async () => [evm], account: async () => `acct_${'1'.repeat(32)}`, env: REMOTE, transport });
    expect((transport.mock.calls[0] as unknown as [URL, RequestInit])[1].headers).toHaveProperty('x-flofi-notification-account', `acct_${'1'.repeat(32)}`);
  });

  it('rechecks the verified owner on every operation, including revoked sessions, removed wallets and account switches', async () => {
    const transport = reply({ ok: true, value: { rules: [] } });
    vi.mocked(historyPrincipals).mockResolvedValueOnce([evm]).mockResolvedValueOnce([]).mockResolvedValueOnce([solana]);
    expect(await automationOperation('overview', [], evm, { env: REMOTE, transport })).toMatchObject({ ok: true });
    expect(await automationOperation('create', [{}], evm, { env: REMOTE, transport })).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(await automationOperation('overview', [], evm, { env: REMOTE, transport })).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(transport).toHaveBeenCalledOnce();
  });

  it.each([evm, solana])('never forwards an unproven owner %j (no transport call)', async owner => {
    const transport = reply({ ok: true, value: null });
    expect(await automationOperation('overview', [], owner, { principals: async () => [], env: REMOTE, transport })).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(await automationOperation('overview', [], owner, { principals: async () => [owner === evm ? solana : evm], env: REMOTE, transport }))
      .toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(await automationOperation('runFlow' as never, [], owner, { principals: async () => [owner], env: REMOTE, transport })).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([evm, solana])('forwards the verified owner %j as the owner header, with an idempotency key only for create', async owner => {
    const transport = reply({ ok: true, value: { rules: [] } });
    expect(await automationOperation('overview', [], owner, { principals: async () => [owner], env: REMOTE, transport })).toEqual({ ok: true, value: { rules: [] } });
    await automationOperation('create', [{ name: 'x' }], owner, { principals: async () => [owner], env: REMOTE, transport });
    const [[overviewUrl, overview], [createUrl, create]] = transport.mock.calls as unknown as [[URL, RequestInit], [URL, RequestInit]];
    expect([overviewUrl.href, createUrl.href]).toEqual(['https://api.flofi.example/v1/automations/overview', 'https://api.flofi.example/v1/automations/create']);
    expect(overview.headers).toEqual({ 'content-type': 'application/json', authorization: 'Bearer api-token', 'x-flofi-workflow-owner': `${owner.namespace}:${owner.address}`,
      // What this deployment's workflow runs can do, so the API judges a repeated plan as this process would. Facts of the deployment only: nothing of the owner.
      [SEQUENCES_HEADER]: expect.stringMatching(/^\{"enabled":(?:true|false),"userFunded":/) });
    expect(create.headers).toMatchObject({ 'x-flofi-workflow-owner': `${owner.namespace}:${owner.address}`, 'idempotency-key': expect.any(String) });
    expect(JSON.parse(String(create.body))).toEqual({ args: [{ name: 'x' }] });
  });

  it('forwards a schedule replacement for the verified owner only, idempotency-keyed like a creation', async () => {
    const transport = reply({ ok: true, value: { created: { ruleId: 'aut_new' }, archived: { ruleId: 'aut_old' } } });
    const args = ['aut_old', 2, { schedule: { frequency: 'WEEKLY', weekday: 5, time: '09:30' } }];
    expect(await automationOperation('replace', args, evm, { principals: async () => [evm], env: REMOTE, transport }))
      .toEqual({ ok: true, value: { created: { ruleId: 'aut_new' }, archived: { ruleId: 'aut_old' } } });
    const [url, init] = transport.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.href).toBe('https://api.flofi.example/v1/automations/replace');
    expect(init.headers).toMatchObject({ 'x-flofi-workflow-owner': `eip155:${evm.address}`, 'idempotency-key': expect.any(String) });
    expect(JSON.parse(String(init.body))).toEqual({ args });
    // Another wallet, or none, is never forwarded.
    expect(await automationOperation('replace', args, evm, { principals: async () => [solana], env: REMOTE, transport })).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(transport).toHaveBeenCalledOnce();
  });

  it('fails closed: an API without automations, a malformed answer, a transport failure, no runtime', async () => {
    const as = (transport: typeof fetch, env: Record<string, string> = REMOTE) => automationOperation('overview', [], evm, { principals: async () => [evm], env, transport });
    expect(await as(reply({ ok: false, code: 'FLOW_NOT_FOUND' }, 404))).toEqual({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED' });
    // One that has automations and not this operation yet is not one without them.
    expect(await as(reply({ ok: false, code: 'AUTOMATION_OPERATION_UNKNOWN' }, 404))).toEqual({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
    expect(await as(reply({ value: 'not a result' }))).toEqual({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
    expect(await as(reply({ ok: false, code: 'lowercase is not a code' }))).toEqual({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
    expect(await as(vi.fn().mockRejectedValue(new Error('offline')))).toEqual({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
    expect(await as(reply({}), { API_BASE_URL: 'http://api.flofi.example/' })).toEqual({ ok: false, code: 'CLOUD_API_CONFIGURATION_INVALID' });
    expect(await automationOperation('overview', [], evm, { principals: async () => [evm], env: { VERCEL: '1' } })).toEqual({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED' });
  });

  it('asks the API whether automations are served (it names nobody)', async () => {
    const transport = reply({ ok: true, value: { enabled: true, code: null } });
    expect(await automationAvailability({ env: REMOTE, transport })).toEqual({ enabled: true, code: null });
    expect((transport.mock.calls[0] as [URL, RequestInit])[1].headers).toEqual({ 'content-type': 'application/json', authorization: 'Bearer api-token' });
    expect(await automationAvailability({ env: REMOTE, transport: reply({}, 404) })).toEqual({ enabled: false, code: 'AUTOMATIONS_NOT_ENABLED' });
  });

  it('forwards only automation approval links, with the proven wallets, and throws the API’s closed code', async () => {
    const link = 'flofi_auhs_' + 'A'.repeat(43);
    expect(remoteAutomationApproval(link, REMOTE)).toBe(true);
    for (const other of ['flofi_hs_' + 'A'.repeat(43), 'flofi_dvhs_' + 'A'.repeat(43), null, 42]) expect(remoteAutomationApproval(other, REMOTE)).toBe(false);
    expect(remoteAutomationApproval(link, { FLOFI_RUNTIME: 'embedded', DATABASE_URL: 'postgres://x' })).toBe(false);
    const transport = reply({ ok: true, value: { status: 'PENDING' } });
    expect(await remoteApproval('view', [link], { env: REMOTE, transport, principals: async () => [evm, solana] })).toEqual({ status: 'PENDING' });
    expect((transport.mock.calls[0] as [URL, RequestInit])[1].headers)
      .toMatchObject({ 'x-flofi-wallet-principals': `eip155:${evm.address},solana:${solana.address}`, authorization: 'Bearer api-token' });
    // PR #72's recovery by approval id goes to the same route family, with the same proven wallets and nothing else.
    const resume = reply({ ok: true, value: { workflowHash: 'h' } });
    expect(await remoteApproval('resume', ['apr_' + 'a'.repeat(26)], { env: REMOTE, transport: resume, principals: async () => [evm] })).toEqual({ workflowHash: 'h' });
    const [resumeUrl, resumeInit] = resume.mock.calls[0] as unknown as [URL, RequestInit];
    expect([resumeUrl.href, JSON.parse(String(resumeInit.body))]).toEqual(['https://api.flofi.example/v1/approvals/resume', { args: ['apr_' + 'a'.repeat(26)] }]);
    expect(resumeInit.headers).toMatchObject({ 'x-flofi-wallet-principals': `eip155:${evm.address}`, authorization: 'Bearer api-token' });
    expect(resumeInit.headers).not.toHaveProperty('x-flofi-workflow-owner');
    await expect(remoteApproval('claim', [link, false], { env: REMOTE, transport: reply({ ok: false, code: 'AUTOMATION_OWNER_MISMATCH' }), principals: async () => [evm] }))
      .rejects.toThrow('AUTOMATION_OWNER_MISMATCH');
    await expect(remoteApproval('view', [link], { env: REMOTE, transport: vi.fn().mockRejectedValue(new Error('offline')), principals: async () => [] }))
      .rejects.toThrow('APPROVAL_STORE_UNAVAILABLE');
    await expect(remoteApproval('view', [link], { env: REMOTE, transport: reply({}, 404), principals: async () => [] })).rejects.toThrow('APPROVALS_NOT_ENABLED');
  });
});

describe('BUILD-FLOFI-POSITION-GUARDIAN-001: a refused preparation keeps what can be picked', () => {
  it('passes on what is missing and the choices of the API, and nothing else of its answer', async () => {
    vi.mocked(historyPrincipals).mockResolvedValue([evm]);
    const choices = [{ asset: 'base:0x1', market: null, label: { EN: 'USDC', PT: 'USDC' }, detail: null }], ask = (body: object) => automationOperation('guardianPrepare', [{}], evm, { env: REMOTE, transport: reply(body), account: async () => null });
    expect(await ask({ ok: false, code: 'GUARDIAN_PREPARE_CHOOSE_ASSET', detail: { choices, owner: 'x' }, stack: 'internal' })).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_CHOOSE_ASSET', detail: { choices } });
    for (const detail of [undefined, null, 'text', { owner: 'x' }]) expect(await ask({ ok: false, code: 'POSITION_NOT_FOUND', detail })).toEqual({ ok: false, code: 'POSITION_NOT_FOUND' });
  });
});

// BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): the verified FloFi account session travels server-to-server only with the operations that read or change
// the Telegram link and, since BUILD-AUTOMATION-BITCOIN-SOLANA-001, with create, open and prepareWatch (a Bitcoin sale is bound to the account's
// verified UniSat link; a Daily Watch action may use the account's wallet of the other namespace). Never with any other operation, never from
// the browser; without a session nothing is sent.
describe('P06: the account of the verified session for account-level Telegram links', () => {
  const ACCOUNT = 'acct_' + 'c'.repeat(32);
  const headersOf = (transport: ReturnType<typeof reply>, call = 0) => (transport.mock.calls[call] as [URL, RequestInit])[1].headers as Record<string, string>;
  it('forwards it for overview, telegram link operations, create, open and prepareWatch only', async () => {
    vi.mocked(historyPrincipals).mockResolvedValue([evm]);
    const transport = reply({ ok: true, value: {} }), account = async () => ACCOUNT;
    for (const method of ['overview', 'telegramLinkCode', 'telegramUnlink'] as const) await automationOperation(method, [], evm, { env: REMOTE, transport, account });
    await automationOperation('create', [{ name: 'Draft' }], evm, { env: REMOTE, transport, account });
    await automationOperation('dismiss', ['occ_1'], evm, { env: REMOTE, transport, account });
    expect([0, 1, 2].map(call => headersOf(transport, call)['x-flofi-notification-account'])).toEqual([ACCOUNT, ACCOUNT, ACCOUNT]);
    expect(headersOf(transport, 3)['x-flofi-notification-account']).toBe(ACCOUNT);
    expect(headersOf(transport, 4)).not.toHaveProperty('x-flofi-notification-account');
  });
  it('sends nothing without an account session', async () => {
    vi.mocked(historyPrincipals).mockResolvedValue([evm]);
    const transport = reply({ ok: true, value: {} });
    await automationOperation('telegramLinkCode', [], evm, { env: REMOTE, transport, account: async () => null });
    expect(headersOf(transport)).not.toHaveProperty('x-flofi-notification-account');
  });
});
