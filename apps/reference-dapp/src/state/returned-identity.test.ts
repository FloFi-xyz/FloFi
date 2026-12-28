// SPDX-License-Identifier: AGPL-3.0-only
/**
 * FLOFI-PRODUCT-FIX-013 (P01, P02): coming back to the tab holds back what the page remembers until the server says the browser is still signed in as the same
 * person, and drops it otherwise; the sessions behind it are read once for everyone who asks at the same moment, never across a sign-in or another wallet.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import type { DashboardSnapshot } from '../lib/dashboard/types';

const EVM = '0x' + 'a'.repeat(40), OTHER = '0x' + 'b'.repeat(40);
type Answer = { account: string; wallet: { account: string } | null; solana: { account: string } | null };
const f = vi.hoisted(() => ({ evm: vi.fn(), solana: vi.fn() }));
vi.mock('../app/wallet-session-action', () => ({ walletSessionStatus: f.evm, solanaSessionStatus: f.solana }));
vi.mock('../app/page-reads', () => ({ pageRead: (_name: string, action: () => Promise<unknown>) => action() }));
const browser = Object.assign(new EventTarget(), { location: { pathname: '/app/automations' } }), tab = Object.assign(new EventTarget(), { visibilityState: 'visible' });
vi.stubGlobal('window', browser); vi.stubGlobal('document', tab);
const session = await import('./session-status'), { pageAccount, resetReturnForTests, returnedSession } = await import('./returned-identity');
const { forgetPages, keepPage, recallPage } = await import('./page-memory'), { forgetOverview, peekOverview, rememberOverview } = await import('./dashboard-overview');
const overview = { connection: 'CONNECTED', account: EVM, runs: [], hasMore: false } as unknown as DashboardSnapshot;
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const same: Answer = { account: 'SAME', wallet: { account: EVM }, solana: null };
let answers: ((answer: Answer | null) => void)[], asked: Record<string, string>[];
const back = () => browser.dispatchEvent(new Event('focus'));
const drawn = () => [recallPage('agents', 'a'), peekOverview(EVM)?.account ?? null];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  forgetPages(); forgetOverview(); session.resetSessionsForTests(); resetReturnForTests(); tab.visibilityState = 'visible'; browser.location.pathname = '/app/automations';
  answers = []; asked = []; vi.clearAllMocks(); f.evm.mockResolvedValue({ account: EVM }); f.solana.mockResolvedValue(null);
  vi.stubGlobal('fetch', vi.fn((_url: string, init: { headers?: Record<string, string> }) => { asked.push(init.headers ?? {});
    return new Promise((resolve, reject) => answers.push(answer => answer ? resolve({ ok: true, json: async () => ({ ok: true, value: answer }) }) : reject(Error('offline')))); }));
  pageAccount('scope-a'); await Promise.all([session.sharedWalletSession(), session.sharedSolanaSession()]); await settle();
  keepPage('agents', 'a', 'shown'); rememberOverview(EVM, overview); expect(drawn()).toEqual(['shown', EVM]);
});

describe('coming back to the tab', () => {
  it('draws nothing remembered until the same person is confirmed, with one request, then draws it again', async () => {
    tab.dispatchEvent(new Event('visibilitychange')); back(); back();
    expect(drawn()).toEqual([null, null]); expect(asked).toEqual([{ 'x-flofi-conversation-scope': 'scope-a' }]);
    answers[0]!(same); await settle(); expect(drawn()).toEqual(['shown', EVM]);
  });
  it.each<[string, Answer | null]>([['another FloFi account', { ...same, account: 'OTHER' }], ['an account that could not be read', { ...same, account: 'UNKNOWN' }],
    ['another wallet session', { ...same, wallet: { account: OTHER } }], ['a wallet session that ended', { ...same, wallet: null }],
    ['another Solana session', { ...same, solana: { account: 'So1' } }], ['no answer', null]])('drops everything for %s', async (_label, answer) => {
    back(); answers[0]!(answer); await settle(); expect(drawn()).toEqual([null, null]);
    back(); expect(drawn()).toEqual([null, null]);
  });
  it('after a return that was not confirmed nothing is kept, not even a read that lands late, until a return finds the same account again', async () => {
    back(); answers[0]!({ ...same, account: 'OTHER' }); await settle(); keepPage('agents', 'a', 'theirs'); rememberOverview(EVM, overview); expect(drawn()).toEqual([null, null]);
    vi.setSystemTime(Date.now() + 1_000); back(); expect(asked).toHaveLength(2); answers[1]!(same); await settle(); expect(drawn()).toEqual([null, null]);
    keepPage('agents', 'a', 'mine again'); expect(drawn()[0]).toBe('mine again');
  });
  it('a return with nothing remembered still tells who the wallet sessions are, so what is read next is not confirmed by an older one', async () => {
    forgetPages(); forgetOverview(); void returnedSession('eip155'); answers[0]!({ ...same, wallet: { account: OTHER } }); await settle(); expect(session.knownSession('eip155')).toBe(OTHER);
    keepPage('agents', 'a', 'read under the other'); vi.setSystemTime(Date.now() + 1_000); back(); answers[1]!(same); await settle(); expect(drawn()[0]).toBeNull();
  });
  it('drops it at once where nothing can be confirmed: a page that did not say its account, or the embedded approval', () => {
    resetReturnForTests(); back(); expect(drawn()).toEqual([null, null]); expect(asked).toEqual([]);
    pageAccount('scope-a'); browser.location.pathname = '/mcp/approve'; keepPage('agents', 'a', 'shown'); back(); expect(drawn()[0]).toBeNull(); expect(asked).toEqual([]);
  });
  it('leaving the tab holds it back and asks nothing; it is asked when the tab is seen again', async () => {
    tab.visibilityState = 'hidden'; tab.dispatchEvent(new Event('visibilitychange')); expect(drawn()).toEqual([null, null]); expect(asked).toEqual([]);
    tab.visibilityState = 'visible'; tab.dispatchEvent(new Event('visibilitychange')); expect(asked).toHaveLength(1); answers[0]!(same); await settle(); expect(drawn()).toEqual(['shown', EVM]);
  });
  it('a wallet proof made while it is asked wins: the earlier answer brings nothing back', async () => {
    back(); session.announceProof('eip155', OTHER); answers[0]!(same); await settle(); expect(drawn()).toEqual([null, null]);
    expect(session.knownSession('eip155')).toBe(OTHER);
  });
  it('a session that ends in this page, or a read naming another account, drops it', async () => {
    session.sessionEnded('eip155'); expect(drawn()).toEqual([null, null]);
    f.evm.mockResolvedValue({ account: EVM }); await session.sharedWalletSession(); await settle(); keepPage('agents', 'a', 'shown');
    f.evm.mockResolvedValue({ account: OTHER }); await session.sharedWalletSession(); await settle(); expect(drawn()).toEqual([null, null]);
  });
  it('asks nothing when nothing is remembered', () => { forgetPages(); forgetOverview(); back(); expect(asked).toEqual([]); });
  it('the proofs of the page take their session from the same answer; one that failed gives none', async () => {
    back(); const evm = returnedSession('eip155'), solana = returnedSession('solana'); expect(asked).toHaveLength(1);
    answers[0]!(same); expect(await evm).toEqual({ session: { account: EVM } }); expect(await solana).toEqual({ session: null });
    resetReturnForTests(); const failed = returnedSession('eip155'); answers[1]!(null); expect(await failed).toBeNull();
  });
});

describe('the session reads of a page', () => {
  it('simultaneous reads for the same wallet are one request; another wallet, a sign-in, a sign-out or another account asks again', () => {
    vi.clearAllMocks(); const first = session.proofSession('eip155', 'a', 'did:a');
    expect(session.proofSession('eip155', 'a', 'did:a')).toBe(first); expect(f.evm).toHaveBeenCalledTimes(1);
    void session.proofSession('eip155', 'b', 'did:a'); expect(f.evm).toHaveBeenCalledTimes(2);
    session.announceProof('eip155', EVM); void session.proofSession('eip155', 'b', 'did:a'); expect(f.evm).toHaveBeenCalledTimes(3);
    session.sessionEnded('eip155'); void session.proofSession('eip155', 'b', 'did:a'); expect(f.evm).toHaveBeenCalledTimes(4);
    void session.proofSession('eip155', 'b', 'did:b'); expect(f.evm).toHaveBeenCalledTimes(5);
  });
  it('an answer is never kept: once it arrived the next read asks the server', async () => {
    vi.clearAllMocks(); await session.proofSession('eip155', 'a', null); await settle(); await session.proofSession('eip155', 'a', null); expect(f.evm).toHaveBeenCalledTimes(2);
  });
  it('a proof is announced with its account, whichever part of the page asked for it', () => {
    const heard: unknown[] = [], listen = (event: Event) => heard.push((event as CustomEvent).detail); browser.addEventListener(WALLET_PROOF_CHANGED, listen);
    session.announceProof('solana', 'So1'); browser.removeEventListener(WALLET_PROOF_CHANGED, listen); expect(heard).toEqual([{ namespace: 'solana', origin: undefined, account: 'So1' }]);
  });
});
