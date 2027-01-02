// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: one page of the web chat as a person has it, for the semantic evaluation. What runs is the product: `useFlofiConversation` over `useCopilotInterpreter`, the engine, the
 * request the browser posts, the server's agent loop (`runCopilotAgent`) with the provider's own adapter, the chat's account (`useCopilotAccount`) and the account's server actions. What is doubled: the
 * provider's host (scripted, or the real one in the paid evaluation), React's scheduler, the stores of the page, the database of two invented accounts, and the reads of funds and Guardians.
 *
 * Everything a model could learn about a person here is invented. `PRIVATE` is what must never be in a request to a provider.
 */
import { vi } from 'vitest';
import { guardianId, guardianRule, guardiansView, guardianView, reading, report, target } from '../test-utils/guardian-fixture';
import { HookHarness } from '../test-utils/hook-harness';
import { FIXTURE_SOLANA, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import type { AccountShell } from '../state/copilot-account-actions';
import type { ConversationBridge, FlofiConversation } from '../state/flofi-conversation';
import type { AccountCardRecord } from '../domain/account-actions';
import type { ChatMessage } from '../domain/chat-message';
import type { Command } from '../domain/commands';
import type { CopilotAgentResult } from '../domain/copilot-agent';
import type { CopilotResultV2 } from '../domain/copilot-conversation';
import type { CopilotToolkit } from '../platform/copilot-tools';
import type { CopilotTelemetry } from '../server/copilot-service';
import type { EditorState } from '../domain/editor';
import type { GuardianRule, GuardianWallet } from '../domain/guardian-view';
import type { SavedRecipientEcosystem } from '../domain/saved-recipients';
import type { ProviderId } from './provider-double.test-harness';
import { ANA, CARLA, DEVICE_ZONE, MARIANA, MINE, OWN_EVM, THEIRS } from './world';

export type StoredContact = { readonly id: string; readonly label: string; readonly address: string; readonly ecosystem: SavedRecipientEcosystem; readonly createdAt: string; readonly updatedAt: string };
export type StoredWallet = { readonly id: string; readonly ecosystem: 'evm' | 'solana'; readonly address: string; readonly origin: 'external'; readonly provider: string; readonly providerName: string; readonly export: 'none'; readonly label: string; readonly addedAt: string };
export type StoredPlan = { readonly workflowId: string; readonly name: string; readonly workflow: EditorState['workflow'] };
export const NOW = '2026-12-20T12:00:00.000Z', AT = '2026-12-01T12:00:00.000Z';
const OWN_SOLANA = FIXTURE_SOLANA, deviceOptions = Intl.DateTimeFormat.prototype.resolvedOptions;

const f = vi.hoisted(() => ({
  store: null as unknown, language: 'EN' as 'EN' | 'PT', evm: null as string | null, solana: null as string | null, agent: true, selected: null as string | null,
  /** The account the browser is signed in to, and the database's rows of each account. */ session: null as string | null, contacts: {} as Record<string, unknown[]>, wallets: {} as Record<string, unknown[]>,
  /** Every write the database took, in order. */ writes: [] as string[], /** The next create is committed and its answer lost on the way back. */ lost: false, addFunds: false,
  guardians: null as unknown as () => Promise<unknown>, prepare: null as unknown as (owner: unknown, request: unknown) => Promise<unknown>, interpret: null as unknown as (input: unknown) => Promise<unknown>, reads: [] as string[], snapshot: null as unknown, pages: [] as string[], overview: null as unknown,
}));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useSyncExternalStore: (_: unknown, read: () => unknown) => read() }));
// ── The request's session and the database, below the account's real server actions ──────────────────────────────────────────────────────
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-flofi-pathname': '/app' }), cookies: async () => ({ get: () => undefined, set: () => undefined }) }));
vi.mock('../accounts/account-host', () => {
  const rows = (account: string) => (f.wallets[account] ?? []) as StoredWallet[];
  const store = { walletAddresses: async (account: string) => rows(account).map(row => ({ namespace: row.ecosystem === 'evm' ? 'eip155' : 'solana', address: row.address })),
    renameWallet: async (account: string, _: string, address: string, label: string) => { f.writes.push(`${account} WALLET_RENAME ${address} ${label}`); f.wallets[account] = rows(account).map(row => row.address === address ? { ...row, label } : row); },
    removeWallet: async (account: string, _: string, address: string) => { f.writes.push(`${account} WALLET_REMOVE ${address}`); f.wallets[account] = rows(account).filter(row => row.address !== address); } };
  return { accountAvailability: () => ({ accounts: true, managedWallets: true }), currentAccountSession: async () => f.session && { accountId: f.session }, accountHost: async () => ({ privy: null, store, service: { view: async ({ accountId }: { accountId: string }) => ({ accountId, wallets: rows(accountId) }), ownedBitcoinWallets: async () => [] } }) };
});
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../server/session-principal', () => ({ currentWalletPrincipals: async () => [], currentSolanaSession: async () => null, currentWalletSession: async () => null, requestOrigin: async () => ({ secure: true, domain: 'flofi.test' }) }));
vi.mock('../server/bitcoin-wallet/ownership', () => ({ externalBitcoinWallet: async () => ({ address: null, linked: false }), provenBitcoinWallet: async () => { throw new Error('BITCOIN_WALLET_UNAVAILABLE'); } }));
vi.mock('../platform/fixed-window', () => ({ fixedWindow: () => ({ allow: async () => true }) }));
vi.mock('../accounts/recipient-store', async original => {
  // The store's own rules for a name and an address, over rows held here; the SQL is `recipient-store.pg.test.ts`'s.
  const { writableRecipientAddress, writableRecipientLabel } = await original<typeof import('../accounts/recipient-store')>();
  const rows = (account: string) => (f.contacts[account] ?? []) as StoredContact[], keep = (account: string, next: StoredContact[]) => { f.contacts[account] = next; }, key = (label: string) => writableRecipientLabel(label).key;
  return { createRecipientStore: () => ({ available: async () => true, ecosystemAvailable: async () => true, list: async (account: string) => rows(account),
    create: async (account: string, input: { label: unknown; address: unknown; ecosystem: unknown }) => {
      const { label } = writableRecipientLabel(input.label), { ecosystem, address } = writableRecipientAddress(input.ecosystem, input.address), there = rows(account).find(row => row.ecosystem === ecosystem && row.address === address);
      if (there) return { created: false, recipient: there };
      if (rows(account).some(row => key(row.label) === key(label))) throw new Error('RECIPIENT_LABEL_TAKEN');
      // Never a letter one of the invented contacts has (`account`, `otherAccount`): the page keeps its list by id, and a second one with Mariana's id would take her name out of what is masked.
      const recipient: StoredContact = { id: `rcp_${'nopqrstuvwxyz'[rows(account).length]!.repeat(26)}`, label, address, ecosystem, createdAt: AT, updatedAt: AT };
      f.writes.push(`${account} RECIPIENT_CREATE ${label} ${address}`); keep(account, [...rows(account), recipient]);
      if (f.lost) { f.lost = false; throw new Error('the connection was lost after the commit'); }
      return { created: true, recipient };
    },
    rename: async (account: string, id: string, name: unknown) => {
      const { label } = writableRecipientLabel(name), found = rows(account).find(row => row.id === id);
      if (!found) throw new Error('RECIPIENT_NOT_FOUND');
      if (rows(account).some(row => row.id !== id && key(row.label) === key(label))) throw new Error('RECIPIENT_LABEL_TAKEN');
      f.writes.push(`${account} RECIPIENT_RENAME ${id} ${label}`); keep(account, rows(account).map(row => row.id === id ? { ...row, label } : row));
      return { ...found, label };
    },
    remove: async (account: string, id: string) => { if (!rows(account).some(row => row.id === id)) throw new Error('RECIPIENT_NOT_FOUND'); f.writes.push(`${account} RECIPIENT_REMOVE ${id}`); keep(account, rows(account).filter(row => row.id !== id)); } }) };
});
// ── The page ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
vi.mock('../wallet/flofi-wallet-channel', async original => ({ ...await original<object>(), usesFloFiWallet: () => false }));
vi.mock('../wallet/flofi-wallet-sync', () => ({ isFloFiWalletChoice: () => false }));
vi.mock('../wallet/wallet-hint', async original => ({ ...await original<object>(), beginWalletSelection: (ecosystem: string) => () => { f.selected = ecosystem; f.writes.push(`${f.session} WALLET_SELECT ${ecosystem}`); } }));
vi.mock('../state/wallet-activation', () => ({ activateWallet: async () => ({ ok: false, code: 'PROVIDER_NOT_FOUND', providerName: 'MetaMask' }) }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => ({ ready: true, authenticated: false, embedded: [], canSign: () => true }), floFiPrivyWalletIssue: () => 'FLOFI_WALLET_NOT_READY' }));
vi.mock('../accounts/account-theme', () => ({ readTheme: () => 'light', selectTheme: (value: string) => { f.writes.push(`${f.session} THEME ${value}`); } }));
vi.mock('../i18n/locale', async original => ({ ...await original<object>(), useLocale: () => ({ language: f.language, setLanguage: (value: string) => { f.writes.push(`${f.session} LANGUAGE ${value}`); }, t: (value: string) => value }) }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('../state/build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: f.evm, chainId: 'eip155:8453', restoring: false, provider: { key: 'io.metamask', name: 'MetaMask' }, reset: () => { f.writes.push(`${f.session} WALLET_DISCONNECT evm`); } }) }));
vi.mock('../state/jupiter-store', () => { const session = () => ({ session: f.solana ? { chain: 'solana:mainnet', account: { address: f.solana }, wallet: { name: 'Phantom' } } : null, restoring: false, record: null, run: null, retired: false, walletChain: 'solana:mainnet', disconnect: async () => undefined }); return { useJupiter: session, useOptionalJupiter: session }; });
const idle = vi.hoisted(() => () => ({ owner: null, record: null, run: null, retired: false }));
vi.mock('../state/solana-liquidity-store', () => ({ useSolanaLiquidity: idle })); vi.mock('../state/solana-composition-store', () => ({ useSolanaComposition: idle })); vi.mock('../state/supply-store', () => ({ useSupply: idle })); vi.mock('../state/lending-store', () => ({ useLending: idle }));
vi.mock('../state/router-store', () => ({ useRouter: idle })); vi.mock('../state/uniswap-liquidity-store', () => ({ useUniswapLiquidity: idle })); vi.mock('../state/public-testnet-store', () => ({ usePublicTestnet: idle })); vi.mock('../state/robinhood-transfer-store', () => ({ useRobinhoodTransfer: idle }));
vi.mock('../state/asset-catalog-store', () => ({ ensureNetworkCatalog: async () => undefined })); vi.mock('../state/copilot-catalogs', () => ({ ensureCopilotCatalogs: async () => undefined }));
vi.mock('../state/capability-store', () => ({ useWorkflowCapability: () => ({ environment: 'PRODUCTION', result: { executionSupported: false, executionReady: false, evidenceCeiling: null, blockers: [] } }) }));
vi.mock('../state/product-bootstrap', () => ({ useProductBootstrap: () => ({ copilotMode: 'live' }) }));
vi.mock('../components/wallet-proof', () => ({ LEARNING_CHANGED: 'flofi:evaluation-learning-changed' }));
// ── What the page reads ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
vi.mock('../app/copilot-action', () => ({ copilotStatus: async () => ({ mode: 'live', agent: f.agent }), copilotInterpret: (input: unknown) => f.interpret(input), copilotAgent: async () => ({ ok: false, code: 'COPILOT_UNAVAILABLE' }), copilotTurnReport: async () => undefined }));
vi.mock('../app/learning-action', () => ({ learningStatus: async () => null, learningFeedback: async () => undefined, learningObserve: async () => undefined, learningApply: async () => ({ ok: false, code: 'LEARNING_UNAVAILABLE' }) }));
vi.mock('../state/portfolio-snapshot', () => ({ loadPortfolioSnapshot: async () => { f.reads.push('PORTFOLIO'); return { ok: true, snapshot: f.snapshot, omittedWallets: 0, bitcoin: 'NONE' }; } }));
// A period of the wallet is another read than what it holds now. What it was asked for is what counts here; its figures are `portfolio-intelligence.test.ts`'s.
vi.mock('../app/portfolio-intelligence-action', () => ({ analyzePortfolioAction: async (request: { days: number }) => { f.reads.push(`PERFORMANCE ${request.days} days`); return { ok: false, code: 'PORTFOLIO_PRICES_UNAVAILABLE' }; } }));
vi.mock('../appv2/portfolio-store', () => ({ shortcutPortfolio: async () => null }));
vi.mock('../app/guardian-reads', () => ({ guardiansSnapshot: () => { f.reads.push('GUARDIANS'); return f.guardians(); } }));
vi.mock('../app/guardian-action', () => ({ guardianHistory: async () => ({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }), prepareGuardian: (owner: unknown, request: unknown) => f.prepare(owner, request) }));
vi.mock('../app/automation-reads', () => ({ AUTOMATIONS_OFF: new Set(['AUTOMATIONS_NOT_ENABLED']), automationSnapshot: async () => ({ availability: null, overview: { ok: true, value: { rules: [] } } }), conditionMarkets: async () => ({ ok: false, code: 'YIELD_DATA_UNAVAILABLE' }) }));
vi.mock('../app/workflow-action', () => ({ openWorkflow: async () => ({ ok: false, code: 'WORKFLOW_NOT_FOUND' }) }));
vi.mock('../app/solana-asset-catalog-action', () => ({ loadSolanaAuthoringAssetCatalog: async () => ({ ok: false }) })); vi.mock('../app/universal-router-action', () => ({ universalDiscover: async () => ({ ok: false }) }));

const { useFlofiConversation } = await import('../state/flofi-conversation'), { useCopilotAccount } = await import('../state/copilot-account'), { forgetAccountWrites } = await import('../state/copilot-account-actions');
const { invalidateSavedRecipients, loadSavedRecipients } = await import('../state/saved-recipients-store'), { conversationScopeKey, conversationScopeOf } = await import('../server/conversation-scope');
const { agentBudget, agentLeanStart, runCopilotAgent } = await import('../server/copilot-agent'), { createProviderTransport } = await import('../server/copilot-providers'), { interpretCopilotV2 } = await import('../server/copilot-service');
const { composerActions } = await import('../domain/composer-presentation'), { editorReducer, initialEditor } = await import('../domain/editor'), { emptyWorkflow } = await import('../domain/initial-workflow'), { contextFor } = await import('../domain/copilot-test-fixtures'), { parseLocalCommand } = await import('../domain/commands');

const contact = (label: string, address: string, letter: string): StoredContact => ({ id: `rcp_${letter.repeat(26)}`, label, address, ecosystem: address.startsWith('0x') ? 'EVM' : 'SOLANA', createdAt: AT, updatedAt: AT });
const wallet = (label: string, address: string, provider: string, providerName: string): StoredWallet => ({ id: `${address.startsWith('0x') ? 'evm' : 'solana'}:${address}`, ecosystem: address.startsWith('0x') ? 'evm' : 'solana', address, origin: 'external', provider, providerName, export: 'none', label, addedAt: AT });
/** The wallet both Guardians watch: the one this page has connected. */
export const OWNER: GuardianWallet = { namespace: 'eip155', address: OWN_EVM };
export const loanGuardian = guardianRule(OWNER, 'b', guardianView('LENDING', { id: guardianId('b'), attention: 'ALERT', report: report([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4213', 'TRUE')] })]) }), { name: 'Hidden loan' });
export const pegGuardian = guardianRule(OWNER, 'c', guardianView('STABLECOIN', { id: guardianId('c') }), { name: 'Hidden peg' });
/** What the two accounts hold before the first message. */
export const account = (): { readonly contacts: StoredContact[]; readonly wallets: StoredWallet[] } => ({ contacts: [contact('Ana', ANA, 'a'), contact('Mariana', MARIANA, 'm')], wallets: [wallet('Hidden main', OWN_EVM, 'io.metamask', 'MetaMask')] });
export const otherAccount = (): { readonly contacts: StoredContact[]; readonly wallets: StoredWallet[] } => ({ contacts: [contact('Carla', CARLA, 'd')], wallets: [wallet('Hidden theirs', `0x${'d2'.repeat(20)}`, 'io.rabby', 'Rabby')] });
/** What FloFi works out that repays the loan to the health the person asked for. */
export const PREPARED_REPAYMENT = '437.21';
/** Figures, names, addresses, thresholds and ids of the invented accounts: nothing of it may be in a request to a provider unless the person wrote it in that conversation. */
export const PRIVATE = /7[,.]?162|5[,.]?662|2[,.]?162|5[,.]?112|1[,.]4213|2[,.]4666|437[,.]21|cbBTC|hidden|\bAna\b|\bMariana\b|\bCarla\b|0x3{40}|0x5{40}|0x(?:d1){20}|0x1{40}|7xKX|(?:rcp|grd|aut|acct)_/i;

export type WebOptions = {
  /** Whose answers these are: the provider, its model and `fetch` (the scripted one, or the real one for the paid evaluation). */ readonly provider: { readonly id: ProviderId; readonly model: string; readonly key: string; readonly fetch: typeof fetch; readonly timeoutMs?: number };
  readonly toolkit?: CopilotToolkit | null; readonly language?: 'EN' | 'PT'; readonly solana?: boolean; readonly guardians?: readonly GuardianRule[]; readonly plans?: readonly StoredPlan[];
  /** False: the conversation as it is without the agent (the interpreter), for a baseline. */ readonly agent?: boolean; /** Where FloFi's own public reads go in the paid evaluation. Absent: nowhere, and an attempt is kept in `refused`. */ readonly network?: typeof fetch;
  /** A provider of purchases with money is on in this deployment. */ readonly funds?: boolean;
  readonly telemetry?: (record: CopilotTelemetry) => void; readonly env?: Readonly<Record<string, string | undefined>> };
export type WebTurn = { /** FloFi's messages after the person's. */ readonly said: readonly ChatMessage[]; readonly text: string; readonly chat: FlofiConversation;
  /** What the server returned to the browser, one for each request of this turn. */ readonly results: readonly CopilotAgentResult[]; readonly reads: readonly string[] };
export type WebChat = Awaited<ReturnType<typeof openWebChat>>;

export async function openWebChat(options: WebOptions) {
  const { provider, toolkit = null, env = {} } = options;
  // The invented balances, rates and Guardians were read at one moment, and the page is always at it: nothing is stale in one run and fresh in the next. Timers and `performance` are the real ones.
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse(NOW));
  const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) { return { ...deviceOptions.call(this), timeZone: DEVICE_ZONE }; });
  const stored = new Map<string, string>(), storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); }, removeItem: (key: string) => { stored.delete(key); }, get length() { return stored.size; }, key: (at: number) => [...stored.keys()][at] ?? null };
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined, sessionStorage: storage, localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } });
  vi.stubEnv('FLOFI_SESSION_SECRET', 'evaluation-'.repeat(4));
  forgetAccountWrites(); invalidateSavedRecipients();
  const mine = account(), theirs = otherAccount();
  Object.assign(f, { language: options.language ?? 'EN', evm: OWN_EVM, solana: options.solana ? OWN_SOLANA : null, agent: options.agent !== false, selected: null, session: MINE, contacts: { [MINE]: mine.contacts, [THEIRS]: theirs.contacts }, wallets: { [MINE]: mine.wallets, [THEIRS]: theirs.wallets },
    writes: [], lost: false, addFunds: options.funds === true, reads: [], snapshot: fixtureSnapshot(), pages: [], guardians: async () => guardiansView(options.guardians ?? [loanGuardian, pegGuardian]) });
  const prepared: { readonly owner: unknown; readonly request: unknown }[] = [];
  // What the server built for a Guardian: a figure FloFi worked out of the person's own position, which only this page may show.
  f.prepare = async (owner, request) => { prepared.push({ owner, request }); const workflow = emptyWorkflow('workflow-prepared');
    return { ok: true, value: { recipe: 'REPAY', owner, network: 'base', stage: { step: 1, of: 1 }, steps: [{ EN: 'Repay the loan', PT: 'Pagar o empréstimo' }], figures: [], limits: [], observedAt: NOW, command: parseLocalCommand(`repay ${PREPARED_REPAYMENT} USDC to Aave on Base`, workflow, contextFor(workflow), OWN_EVM) } }; };

  // ── The server ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const transport = createProviderTransport(provider.id, provider.key, provider.fetch, { timeoutMs: provider.timeoutMs ?? 60_000, maxResponseBytes: 1_048_576 });
  const settings = { model: provider.model, temperature: null, maxOutputTokens: 4_096, reasoningEffort: null }, results: CopilotAgentResult[] = [], refused: string[] = [];
  const telemetry = options.telemetry ? { telemetry: options.telemetry } : {};
  f.interpret = async (input): Promise<CopilotResultV2> => await interpretCopilotV2(input, { transport, settings, mode: 'live', toolkit, surface: 'WEB', ...telemetry }) as CopilotResultV2;
  vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit): Promise<Response> => {
    if (String(url) !== '/api/copilot/agent') { if (options.network) return options.network(url as string, init); refused.push(String(url)); throw new TypeError('fetch failed'); }
    const { request } = JSON.parse(String(init!.body)) as { request: Record<string, unknown> }, encoder = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({ async start(controller) {
      const line = (value: unknown) => { try { controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`)); } catch { /* the page left */ } };
      // As `server/copilot-web.ts` runs a turn: the page's language when the browser names none, the tools of the surface, and the lean start only where the provider takes it.
      const result = await runCopilotAgent({ replyLanguage: f.language, ...request }, { transport, settings, toolkit, surface: 'WEB', budget: agentBudget(env), leanStart: agentLeanStart(provider.id), funds: f.addFunds, onEvent: line, ...init?.signal ? { signal: init.signal } : {}, ...telemetry })
        .catch((): CopilotAgentResult => ({ ok: false, code: 'COPILOT_UNAVAILABLE' }));
      results.push(result); line({ type: 'result', result }); controller.close();
    } }), { headers: { 'content-type': 'application/x-ndjson' } });
  });

  // ── The page's stores ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  let editor: EditorState = initialEditor(), planName: string | null = null, plans: readonly StoredPlan[] = options.plans ?? [], started = 0;
  const conversationId = 'cnv_evaluation', authority: string[] = [], context = () => contextFor(editor.workflow);
  const take = (base: EditorState, command: Command) => { const next = editorReducer(base, { ...command, baseRevision: base.workflow.revision } as Command, contextFor(base.workflow)); if (next.error) return next.error; editor = next; store(); return null; };
  function store() {
    f.store = { state: editor, context: context(), canUndo: false, canRedo: false, pending: null, chain: { pending: false, rejected: null, record: null, retired: null }, review: null, reviewError: null, propose: vi.fn(), dismissProposal: () => undefined,
      undoChatCommit: (commit: { before: EditorState['workflow']; expected: EditorState['workflow'] }) => { if (JSON.stringify(editor.workflow) !== JSON.stringify(commit.expected)) return false; editor = { workflow: { ...commit.before, revision: editor.workflow.revision + 1 }, error: null }; store(); return true; },
      commitChatCommand: (command: Command) => { const before = editor.workflow, next = editorReducer(editor, command, context()); if (next.error) return { ok: false, error: next.error }; editor = next; store(); return { ok: true, before, expected: next.workflow }; },
      draftChatSteps: (command: Command | null) => { const before = editor.workflow, error = command ? take(editor, command) : null; return error ? { ok: false, error } : { ok: true, before, expected: editor.workflow }; },
      startChatWorkflow: (base: EditorState['workflow'], command: Command) => { const error = take({ workflow: base, error: null }, command); return error ? { ok: false, error } : { ok: true, before: base, expected: editor.workflow }; },
      createNewWorkflow: () => { editor = { ...initialEditor(), workflow: emptyWorkflow(`workflow-new-${++started}`) }; store(); } };
  }
  const owner = () => f.selected === 'solana' && f.solana ? { namespace: 'solana' as const, address: f.solana } : f.evm ? { namespace: 'eip155' as const, address: f.evm } : f.solana ? { namespace: 'solana' as const, address: f.solana } : null;
  const keep = (id: string, name: string, workflow: EditorState['workflow']) => { f.writes.push(`${f.session} PLAN_SAVE ${name}`); plans = [...plans.filter(plan => plan.workflowId !== id), { workflowId: id, name, workflow }]; };
  const shell = (): AccountShell => ({ connect: async () => { authority.push('CONNECT'); return null; }, navigate: path => { f.pages.push(path); }, notifications: { owner: owner(), proof: {} as never, restoring: false },
    plans: { owner: owner(), error: null, loading: false, opening: null, items: plans.map(plan => ({ workflowId: plan.workflowId, name: plan.name, saved: true, version: 1, updatedAt: AT, runCount: 0, lastRunId: null, lastStatus: null, hasEvidence: false })) as never,
      canvas: { id: editor.workflow.workflowId, name: planName, steps: composerActions(editor.workflow).length, settingUp: false, incomplete: false, owner: owner(), saved: plans.some(plan => plan.workflowId === editor.workflow.workflowId) } as AccountShell['plans']['canvas'],
      save: async name => { planName = name; keep(editor.workflow.workflowId, name, editor.workflow); return { ok: true, id: editor.workflow.workflowId, name } as never; },
      rename: async (_, id, name) => { f.writes.push(`${f.session} PLAN_RENAME ${id} ${name}`); plans = plans.map(plan => plan.workflowId === id ? { ...plan, name } : plan); return { ok: true, id, name } as never; }, name: name => { planName = name; },
      copy: async (_, id, name, copyId) => { const from = plans.find(plan => plan.workflowId === id)?.workflow ?? editor.workflow; keep(copyId, name, { ...from, workflowId: copyId }); return { ok: true, id: copyId, name } as never; },
      keep: async () => { keep(editor.workflow.workflowId, planName ?? 'Plan', editor.workflow); return true; },
      open: async (_, id) => { const found = plans.find(plan => plan.workflowId === id); if (!found) return false; editor = { workflow: found.workflow, error: null }; planName = found.name; store(); return true; },
      prepare: id => { authority.push(`PREPARE ${id}`); }, startNew: () => { (f.store as { createNewWorkflow(): void }).createNewWorkflow(); },
      change: async (_, id, action) => { f.writes.push(`${f.session} PLAN_${action} ${id}`); plans = plans.filter(plan => plan.workflowId !== id); return { ok: true, disposition: action === 'DELETE' ? 'DELETED' : 'ARCHIVED' } as never; } } });
  const bridge = (held: unknown): ConversationBridge => {
    const base = { workflow: editor.workflow, context: context(), source: { kind: 'public', state: { busy: false, error: null, retired: false, recoveryOnly: false, available: true, run: null } }, progress: null, invalidWorkflow: false, wallet: { account: f.evm, chain: 'eip155:8453', environment: 'mainnet', changed: false }, standing: null,
      authorization: { key: null, manifest: null, policy: null, owner: null, chain: null, ready: false, accepted: false, approve: () => undefined, approvals: [], tokens: [], limits: [], technical: null } };
    return { ...base, account: held, simulationBlocked: null, simulate: () => { authority.push('SIMULATE'); }, connectWallet: () => { authority.push('CONNECT'); }, leaveWorkflow: () => undefined, keepWorkflow: async () => true, controls: { current: { ...base, execution: { ready: true, started: false, start: () => undefined, prompt: '', expiresAt: null } },
      requesting: false, verifying: false, canContinue: false, canCheck: false, authorizing: false, requestFailed: false, live: null, authorize: () => { authority.push('AUTHORIZE'); return { started: true, issue: null }; }, request: () => { authority.push('REQUEST_SIGNATURE'); }, checkStatus: () => undefined } } as unknown as ConversationBridge;
  };
  const chatHost = new HookHarness(), accountHost = new HookHarness(), scope = conversationScopeOf(conversationScopeKey(process.env), 'default', MINE);
  let held!: ReturnType<typeof useCopilotAccount>, chat!: FlofiConversation;
  function render(): FlofiConversation {
    store();
    held = accountHost.render(() => useCopilotAccount({ scope, conversation: conversationId, shell: shell(), addFunds: f.addFunds }));
    return chat = chatHost.render(() => useFlofiConversation({ owner: owner(), epoch: 0, bridge: bridge(held), direct: true, interfaceLanguage: f.language, accountScope: scope, conversation: { id: conversationId } } as never));
  }
  /** Renders while something is being answered, as React would, until nothing is. */
  async function settled(): Promise<FlofiConversation> { let quiet = 0; render(); while (quiet < 4) { await new Promise(resolve => setTimeout(resolve, 3)); quiet = render().busy ? 0 : quiet + 1; } return chat; }
  async function turn(act: () => void): Promise<WebTurn> {
    const from = results.length, reads = f.reads.length; act(); await settled();
    const said = chat.messages.slice(chat.messages.findLastIndex(message => message.role === 'you') + 1);
    return { said, text: said.map(message => [message.text, ...message.notes ?? [], message.question ?? '', ...message.options ?? []].filter(Boolean).join('\n')).join('\n'), chat, results: results.slice(from), reads: f.reads.slice(reads) };
  }
  store(); await loadSavedRecipients({ scope }); await settled();
  return { turn: turn as (act: () => void) => Promise<WebTurn>,
    /** What the person types. */ say: (text: string) => turn(() => render().send(text)),
    /** One of FloFi's buttons, or the text of one. */ press: (text: string) => turn(() => render().send(text, { pressed: true, ...chat.messages.at(-1) ? { from: chat.messages.at(-1)!.id } : {} })),
    /** The button of an account's card, pressed as many times as `times` says without waiting. */
    async confirm(record: AccountCardRecord, times = 1) { const outcomes = await Promise.all(Array.from({ length: times }, () => held.press(record, f.language))); render().accountCardChanged(record.proposalId, null, outcomes[0]!); await settled(); return outcomes; },
    /** The next save reaches the database and its answer does not come back. */ loseNextAnswer: () => { f.lost = true; }, /** Another tab signs this browser in to the second account, or back. */ signIn: (as: string | null) => { f.session = as; },
    get chat() { return chat; }, get workflow() { return editor.workflow; }, get context() { return context(); }, get plans() { return plans; }, get writes(): readonly string[] { return f.writes; }, get reads(): readonly string[] { return f.reads; }, get pages(): readonly string[] { return f.pages; },
    contacts: (of = MINE) => (f.contacts[of] ?? []) as readonly StoredContact[], wallets: (of = MINE) => (f.wallets[of] ?? []) as readonly StoredWallet[],
    /** Everything only a person may start: a simulation, a wallet connection, an authorization, a signature request. */ authority, prepared, refused, results,
    close() { chatHost.unmount(); accountHost.unmount(); vi.useRealTimers(); zone.mockRestore(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); } };
}
