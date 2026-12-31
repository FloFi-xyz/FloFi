// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): on /approve, a person who is not signed in to FloFi is offered one plain sign-in link beside the action that asks for
 * a wallet, and comes back to the same proposal. The server actions, the wallet proof and the session are doubles; the page itself and its storage rule are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { HookHarness } from '../test-utils/hook-harness';
import { translate } from '../i18n/translate';

type Proof = { proven: string | null; connected: string | null; checking: boolean; busy: boolean; error: string | null };
const NO_PROOF: Proof = { proven: null, connected: null, checking: false, busy: false, error: null };
const f = vi.hoisted(() => ({ language: 'EN' as 'EN' | 'PT', offered: true, presence: null as { accounts: boolean; signedIn: boolean } | null, asked: [] as boolean[], proofs: {} as Record<string, Partial<Proof>>,
  workflow: { workflowId: 'w', revision: 0, nodes: [] as unknown[] }, view: null as Record<string, unknown> | null, claim: vi.fn(), read: vi.fn(), apply: vi.fn(), hash: '0xhash' }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('react-dom', async original => ({ ...await original<typeof import('react-dom')>(), createPortal: (node: ReactNode) => node }));
vi.mock('../i18n/locale', async original => {
  const actual = await original<typeof import('../i18n/locale')>();
  return { ...actual, useLocale: () => ({ language: f.language, t: (text: string, ...values: (string | number)[]) => actual.translate(f.language, text, ...values) }) };
});
vi.mock('../accounts/privy-context', () => ({ useAccountsOffered: () => f.offered, useFloFiPrivy: () => null }));
vi.mock('../state/product-bootstrap', () => ({ useProductBootstrap: () => ({ walletHint: [], copilotMode: null }) }));
vi.mock('../state/account-presence', () => ({ useAccountPresence: (enabled: boolean) => { f.asked.push(enabled); return { presence: enabled ? f.presence : null, prefetch: () => undefined }; } }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.workflow }, restoreWorkflow: (workflow: typeof f.workflow) => { f.workflow = workflow; } }) }));
vi.mock('../domain/saved-workflow', () => ({ savedWorkflowHash: () => f.hash }));
vi.mock('./wallet-selector', () => ({ useWalletSelector: () => ({ choose: async () => null }) }));
vi.mock('../state/jupiter-store', () => ({ useOptionalJupiter: () => null }));
vi.mock('../state/build009-wallet-store', () => ({ useOptionalBuild009Wallet: () => null }));
vi.mock('../app/wallet-session-action', () => ({}));
vi.mock('./wallet-proof', async original => ({ ...await original<typeof import('./wallet-proof')>(),
  useWalletProof: (namespace: string | null) => ({ ...NO_PROOF, ...namespace ? f.proofs[namespace] : {}, refresh: async () => undefined, proveEvm: async () => undefined, proveSolana: async () => undefined }) }));
vi.mock('../app/approve-action', () => ({ approvalHandoffView: f.read, claimApprovalHandoff: f.claim, markApprovalApplied: f.apply, approvalHandoffPreview: async () => ({ ok: false, code: 'UNUSED' }) }));
vi.mock('./workflow-run-panel', () => ({ WorkflowRunPanel: () => null }));
vi.mock('./approval-bitcoin-bridge', () => ({ ApprovalBitcoinBridge: () => null }));
vi.mock('./dashboard/bitcoin-chat-card', () => ({ BitcoinChatCard: () => null }));
vi.mock('./signing-surface', () => ({ APPROVAL_DECLINE_EVENT: 'flofi:approval-decline' }));
vi.mock('./mcp-route-state', () => ({ McpRoutePage: () => null, McpRouteState: () => null }));
const { ApprovalHandoff, approvalNotice, takeSecret } = await import('./approval-handoff');
const { WalletProof } = await import('./wallet-proof');

const SECRET = `flofi_hs_${'A'.repeat(43)}`, OTHER = `flofi_chs_${'B'.repeat(43)}`, OWNER = '0x' + '1'.repeat(40);
type Props = Record<string, unknown>;
const elements = (node: ReactNode): ReactElement<Props>[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement<Props>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];
const textOf = (node: ReactNode): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : '';
const proposal = { approvalId: 'apr_' + 'a'.repeat(26), status: 'PENDING', clientName: 'ChatGPT', requesterKind: 'MCP_ACCOUNT', sameAccount: true, networkEnvironment: 'MAINNET', fundsClass: 'REAL_FUNDS', workflowHash: '0xhash',
  steps: [{ index: 0, action: 'swap', network: 'base', destinationNetwork: null }], walletNamespace: 'eip155', walletNamespaces: ['eip155'], summary: null, explanation: [], refusal: null, claimedByYou: false, claimedByAnotherWallet: false, statusShared: false };
const automation = { requesterKind: 'AUTOMATION_RULE', clientName: 'FloFi', sameAccount: false };

/** This tab: one address bar and one session storage, kept across the pages it opens. */
let host: HookHarness, tab: { location: { pathname: string; search: string; hash: string; origin: string } }, storage: Map<string, string>;
function newTab() {
  storage = new Map();
  const target = Object.assign(new EventTarget(), { location: { pathname: '/approve', search: '', hash: '', origin: 'https://flofi.test' },
    history: { replaceState: (_state: unknown, _title: string, url: string) => { const next = new URL(url, 'https://flofi.test'); Object.assign(target.location, { pathname: next.pathname, search: next.search, hash: next.hash }); } } });
  tab = target;
  vi.stubGlobal('window', target);
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } });
}
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
/** The approval page as this tab shows it once its reads have answered. */
async function open(view: Record<string, unknown> = {}, props: Props = {}) {
  host?.unmount(); host = new HookHarness(); f.view = { ...proposal, ...view }; f.asked = [];
  const read = () => host.render(() => ApprovalHandoff({ slot: { nodeType: 1 } as unknown as HTMLElement, ...props }));
  for (let i = 0; i < 6; i++) { read(); await settle(); }
  const page = elements(read());
  return { page, links: page.filter(element => element.type === 'a' && String(element.props.href).startsWith('/login')), actions: page.find(element => element.props.className === 'approval-actions') };
}
const inAutomation = { onAutomationChange: () => undefined };

beforeEach(() => {
  f.language = 'EN'; f.offered = true; f.presence = { accounts: true, signedIn: false }; f.proofs = {}; f.workflow = { workflowId: 'w', revision: 0, nodes: [] };
  f.apply.mockImplementation(async () => ({ ok: true, value: { ...f.view, status: 'APPLIED', claimedByYou: true } }));
  f.read.mockImplementation(async (secret: string) => secret === SECRET ? { ok: true, value: f.view } : { ok: false, code: 'HANDOFF_NOT_FOUND' });
  f.claim.mockImplementation(async () => ({ ok: true, value: { view: { ...f.view, status: 'APPLIED', claimedByYou: true, automationOwner: OWNER }, workflow: null } }));
  newTab(); tab.location.hash = `#${SECRET}`;
});
afterEach(() => { host.unmount(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('signing in to FloFi from /approve', () => {
  it('offers one plain link in the row of the connect action, in English and Portuguese, with nothing of this page\'s link in it', async () => {
    for (const [language, words] of [['EN', 'Sign in to use your FloFi wallet'], ['PT', 'Entrar para usar sua carteira FloFi']] as const) {
      f.language = language;
      const { links, actions } = await open();
      expect(links.map(link => link.props)).toEqual([{ className: 'secondary', href: '/login?returnTo=%2Fapprove', children: words }]);
      const row = elements(actions!.props.children as ReactNode).filter(element => element.type === WalletProof || element.type === 'a' || element.type === 'button');
      expect(row.map(element => element.type)).toEqual([WalletProof, 'a', 'button']);
    }
  });
  it('is one link for a workflow that needs two wallets, while either is missing', async () => {
    const both = { walletNamespaces: ['eip155', 'solana'] };
    expect((await open(both)).links).toHaveLength(1);
    f.proofs = { eip155: { proven: OWNER, connected: OWNER } };
    expect((await open(both)).links).toHaveLength(1);
  });
  it('stays beside "Use another wallet" when the proposal was made for a wallet this browser did not prove', async () => {
    f.proofs = { eip155: { proven: OWNER, connected: OWNER } };
    f.claim.mockResolvedValue({ ok: false, code: 'CHANNEL_INTENDED_WALLET_MISMATCH' });
    const { page, links } = await open();
    expect(links).toHaveLength(1);
    expect(page.filter(element => element.type === 'button').map(textOf)).toContain('Use another wallet');
  });
  it('is gone once a wallet is proved and once the proposal is loaded', async () => {
    f.proofs = { eip155: { proven: OWNER, connected: OWNER } };
    // Proved, waiting only for the sharing choice: no wallet is asked for.
    expect((await open({ sameAccount: false })).links).toEqual([]);
    const { page, links } = await open();
    expect(f.claim).toHaveBeenCalled();
    expect(page.find(element => element.props['data-approval-state'])?.props['data-approval-state']).toBe('loaded');
    expect(links).toEqual([]);
    // Loaded, then the wallet leaves this page: the proposal already belongs to it, so signing in here is not offered again.
    f.proofs = {};
    const later = elements(host.render(() => ApprovalHandoff({ slot: { nodeType: 1 } as unknown as HTMLElement })));
    expect(later.filter(element => element.type === 'a' && String(element.props.href).startsWith('/login'))).toEqual([]);
  });
  it('follows the server\'s answer only: signed in, unknown, or no accounts here, there is no link', async () => {
    for (const presence of [{ accounts: true, signedIn: true }, { accounts: false, signedIn: false }, null]) { f.presence = presence; expect((await open()).links).toEqual([]); }
    f.presence = { accounts: true, signedIn: false }; f.offered = false;
    expect((await open()).links).toEqual([]);
  });
  it('never appears inside a chat (/mcp/approve), which does not even ask', async () => {
    for (const view of [{}, automation]) {
      expect((await open(view, { embedded: true, surface: 'signing' })).links).toEqual([]);
      expect(new Set(f.asked)).toEqual(new Set([false]));
    }
  });
  it('is offered on an automation\'s proposal too: before a proof, or when the proved wallet is not in this page', async () => {
    const waiting = await open(automation, inAutomation);
    expect(waiting.links.map(link => link.props.href)).toEqual(['/login?returnTo=%2Fapprove']);
    expect(waiting.page.some(element => element.type === WalletProof)).toBe(true);
    // The ownership session outlived the FloFi session: the wallet is proved, but this browser no longer lists it.
    f.proofs = { eip155: { proven: OWNER, connected: null } };
    const gone = await open(automation, inAutomation);
    expect(gone.page.filter(element => element.type === 'button').map(textOf)).toContain('Connect wallet and prove ownership');
    expect(gone.links).toHaveLength(1);
    f.presence = { accounts: true, signedIn: true };
    expect((await open(automation, inAutomation)).links).toEqual([]);
  });
  it('is gone from a loaded automation proposal, even when another wallet is then selected', async () => {
    f.proofs = { eip155: { proven: OWNER, connected: OWNER } };
    await open(automation, inAutomation);
    f.proofs = { eip155: { proven: null, connected: '0x' + '2'.repeat(40) } };
    const page = elements(host.render(() => ApprovalHandoff({ slot: null, ...inAutomation })));
    expect(page.some(element => element.type === WalletProof)).toBe(true);
    expect(page.filter(element => element.type === 'a')).toEqual([]);
  });
});

describe('the proposal\'s link stays in this tab', () => {
  it('leaves the address bar for this tab\'s session storage, and opens the same proposal when the tab comes back from sign-in', async () => {
    const { links } = await open();
    expect(tab.location).toMatchObject({ pathname: '/approve', search: '', hash: '' });
    expect([...storage]).toEqual([['flofi.approval.secret', SECRET], ['flofi.approval.id', proposal.approvalId]]);
    expect(String(links[0]!.props.href)).not.toContain('flofi_hs_');
    // Sign-in is another document of this tab. It returns to /approve with no fragment, and the page asks for the same proposal again.
    f.read.mockClear(); f.presence = { accounts: true, signedIn: true };
    const back = await open();
    expect(f.read.mock.calls[0]).toEqual([SECRET]);
    expect(back.page.find(element => element.props['data-approval-state'])).toBeDefined();
    expect(back.links).toEqual([]);
    expect(tab.location.hash).toBe('');
  });
  it('reads a presented link first, then the stored one, and nothing in another tab', () => {
    expect(takeSecret(`#${SECRET}`)).toBe(SECRET);
    expect(takeSecret('')).toBe(SECRET);
    // A different link replaces it and never inherits its recovery hint.
    storage.set('flofi.approval.id', proposal.approvalId);
    expect(takeSecret(`#${OTHER}`)).toBe(OTHER);
    expect([...storage]).toEqual([['flofi.approval.secret', OTHER]]);
    expect(takeSecret('')).toBe(OTHER);
    // Anything else in the fragment opens nothing, and a stored value that is not a link is never used.
    expect(takeSecret('#incomplete')).toBeNull(); expect(takeSecret('#%E0%A4%A')).toBeNull();
    storage.set('flofi.approval.secret', 'https://evil.example'); expect(takeSecret('')).toBeNull();
    newTab(); expect(takeSecret('')).toBeNull();
  });
  it('keeps the presentation choice in the address bar and drops only the fragment', async () => {
    tab.location.search = '?view=canvas'; tab.location.hash = `#${SECRET}`;
    takeSecret(); await settle();
    expect(tab.location).toMatchObject({ pathname: '/approve', search: '?view=canvas', hash: '' });
  });
});

describe('KAN-126: a run that waits for "Choose how to authorize" has no step to confirm yet', () => {
  const transfer = { requesterKind: 'CHANNEL_CONVERSATION', clientName: 'Telegram', executionPlan: 'SEQUENTIAL', steps: [{ index: 0, action: 'transfer', network: 'base', destinationNetwork: null }] };
  const leftover = { workflowId: 'workflow-local', revision: 1, nodes: [] as unknown[] }, step = { workflowId: 'workflow-local', revision: 1, nodes: [{ nodeId: 'send' }] as unknown[] };
  const claimedRun = (workflow: unknown) => ({ ok: true, value: { view: { ...f.view, status: 'CLAIMED', claimedByYou: true, workflowRun: { run: {}, stepWallet: OWNER } }, workflow } });
  const run = (page: ReactElement<Props>[]) => page.find(element => typeof element.props.onProposal === 'function')!.props as { onProposal: (proposal: unknown) => void };
  beforeEach(() => { f.proofs = { eip155: { proven: OWNER, connected: OWNER } }; f.workflow = leftover; });

  it('never sends the previewed or remembered workflow as the applied one, so no mismatch is shown and nothing says it is loading', async () => {
    f.claim.mockImplementation(async () => claimedRun(null));
    f.apply.mockResolvedValue({ ok: false, code: 'HANDOFF_WORKFLOW_MISMATCH' });
    const { page } = await open(transfer);
    expect(f.claim).toHaveBeenCalledOnce(); expect(f.apply).not.toHaveBeenCalled();
    expect(page.filter(element => element.props.role === 'alert')).toEqual([]);
    expect(page.some(element => element.props.role === 'status' && textOf(element).includes('Loading your exact proposal'))).toBe(false);
  });
  it('confirms the exact step once, when the run loads it after the choice', async () => {
    f.claim.mockImplementation(async () => claimedRun(null));
    const { page } = await open(transfer);
    run(page).onProposal(claimedRun(step).value);
    host.render(() => ApprovalHandoff({ slot: { nodeType: 1 } as unknown as HTMLElement })); await settle();
    expect(f.apply).toHaveBeenCalledExactlyOnceWith(SECRET, step);
  });
  it('still reports a mismatch the server finds in the loaded workflow', async () => {
    f.claim.mockImplementation(async () => claimedRun(step));
    f.apply.mockResolvedValue({ ok: false, code: 'HANDOFF_WORKFLOW_MISMATCH' });
    const { page } = await open(transfer);
    expect(f.apply).toHaveBeenCalledWith(SECRET, step);
    expect(page.some(element => element.props.role === 'alert')).toBe(true);
  });
});

describe('approval notices', () => {
  const unconfirmed = 'Status unconfirmed. Check the proposal before continuing.';
  it('gives a known outcome its own words, and only an unknown one the unconfirmed notice', () => {
    for (const code of ['APPROVALS_NOT_ENABLED', 'MCP_OAUTH_NOT_ENABLED', 'APPROVAL_STORE_UNAVAILABLE', 'HANDOFF_STALE', 'HANDOFF_NOT_FOUND', 'HANDOFF_WORKFLOW_MISMATCH', 'WORKFLOW_RUNS_NOT_ENABLED',
      'EVM_WALLET_NOT_FOUND', 'APPROVAL_LINK_NOT_COPIED', 'APPROVAL_ACCOUNT_REQUIRED', 'APPROVAL_UNAVAILABLE']) {
      const text = approvalNotice(code);
      expect(text, code).not.toBe(unconfirmed); expect(text, code).not.toContain(code);
      expect(translate('PT', text), code).not.toBe(text);
    }
    expect(approvalNotice('SOMETHING_NEW')).toBe(unconfirmed);
    expect(approvalNotice('APPROVALS_NOT_ENABLED', true)).toContain('Return to the app that sent this link');
  });
  it('says approvals are unavailable when nothing could be loaded, without asking to check a proposal', async () => {
    f.read.mockResolvedValue({ ok: false, code: 'APPROVALS_NOT_ENABLED' });
    const text = (await open()).page.filter(element => element.props.role === 'alert').map(textOf).join(' ');
    expect(text).toContain('Approvals are unavailable right now.'); expect(text).not.toContain('Check the proposal');
  });
});
