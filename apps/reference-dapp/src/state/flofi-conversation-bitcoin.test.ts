// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): buying Bitcoin into the FloFi Wallet in the chat. The address question lists the person's own Bitcoin wallets
 * as before; choosing the embedded one says, with the purchase it adds, that FloFi cannot spend from it yet. When UniSat proved the same address (the key
 * was exported into it) the person can spend from there, so nothing is said. The wallets and server actions are doubles: nothing is quoted, signed or sent.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HookHarness } from '../test-utils/hook-harness';
import { reviewFixture, reviewNow, reviewOwner } from '../test-utils/review-fixture';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import type { Command } from '../domain/commands';
import type { SimulationSource } from '../domain/simulation-presentation';
import { setActiveNetworkScope } from '../domain/network-scope';
import type { ConversationBridge } from './flofi-conversation';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ store: null as unknown, wallets: { embedded: [] as string[], external: null as string | null, externalLinked: false, externalWallet: null as string | null } }));
vi.mock('../wallet/flofi-wallet-channel', () => ({ usesFloFiWallet: () => true }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => ({ ready: true, authenticated: true, embedded: [], canSign: () => true, getAccessToken: async () => 'token' }),
  floFiPrivyWalletIssue: () => 'FLOFI_WALLET_NOT_READY' }));
vi.mock('../app/account-action', () => ({ bitcoinWalletList: async (token: string | null) => ({ ok: true, value: { ...f.wallets, embedded: token ? f.wallets.embedded : [] } }) }));
vi.mock('./saved-recipients-store', async original => ({ ...await original<typeof import('./saved-recipients-store')>(), loadSavedRecipients: async () => undefined }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: '0x1111111111111111111111111111111111111111' }) }));
vi.mock('./asset-catalog-store', () => ({ ensureNetworkCatalog: async () => undefined }));
vi.mock('../app/solana-asset-catalog-action', () => ({ loadSolanaAuthoringAssetCatalog: async () => ({ ok: false }) }));
vi.mock('../components/copilot-ai', () => ({ copilotHelp: () => null, useCopilotInterpreter: () => ({ mode: 'off', enabled: false, busy: false, mayInterpret: false, reset: () => undefined,
  clear: () => undefined, committed: () => undefined, language: () => 'EN', drafting: () => false, savedRecipients: () => [], restorable: () => null }) }));
const { useFlofiConversation } = await import('./flofi-conversation');

const EMBEDDED = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', UNISAT = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const EN = 'FloFi cannot send or bridge from this Bitcoin wallet yet: to spend, export its key or connect UniSat, Xverse or Leather.';
const fixture = reviewFixture(), context = fixture.context, harness = new HookHarness();
let editor: EditorState, bridge: ConversationBridge;
/** The editor and its lifecycle as the page's stores would hand them over now. */
function stores() {
  f.store = { state: editor, context, pending: null, propose: () => undefined, dismissProposal: () => undefined, undoChatCommit: () => false,
    commitChatCommand: (command: Command) => {
      const before = editor.workflow, next = editorReducer(editor, command, context);
      if (next.error) return { ok: false, error: next.error };
      editor = next; stores();
      return { ok: true, before, expected: next.workflow };
    } };
  const base = { workflow: editor.workflow, context, source: { kind: 'public', state: { busy: false, error: null, retired: false, recoveryOnly: false, available: true, run: null } } as unknown as SimulationSource,
    authorization: { ...fixture.authorization, key: null, manifest: null, policy: null }, wallet: fixture.wallet, progress: null, invalidWorkflow: false };
  bridge = { ...base, simulate: () => undefined, simulationBlocked: null, connectWallet: () => undefined,
    controls: { current: { ...base, execution: { ready: true, started: false, start: () => undefined, prompt: '', expiresAt: null } }, requesting: false, verifying: false, canContinue: false,
      canCheck: false, authorizing: false, requestFailed: false, live: null, authorize: () => ({ started: false, issue: null }), request: () => undefined, checkStatus: () => undefined } as unknown as ConversationBridge['controls'] };
}
const render = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner }, epoch: 0, bridge, direct: true, interfaceLanguage: 'EN' }));
async function say(text: string) {
  render().send(text);
  for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0));
  stores();
  return render().messages.at(-1)!;
}
beforeEach(() => {
  setActiveNetworkScope('ENGINEERING');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(reviewNow);
  editor = initialEditor(); harness.slots = []; stores();
});
afterEach(() => { harness.unmount(); vi.useRealTimers(); setActiveNetworkScope(null); });

it('choosing the FloFi Wallet says it cannot be spent from; the UniSat wallet beside it says nothing', async () => {
  f.wallets = { embedded: [EMBEDDED], external: UNISAT, externalLinked: true, externalWallet: 'UNISAT' };
  const asked = await say('Buy Bitcoin with 50 USDC on Base');
  expect(asked.text).toBe('Which Bitcoin address should receive the BTC?');
  expect(asked.options).toEqual(['UniSat · bc1qw508…v8f3t4', 'FloFi Wallet · bc1qcr8t…306fyu']);
  expect(asked.notes).toBeUndefined();
  const added = await say('FloFi Wallet · bc1qcr8t…306fyu');
  expect(editor.workflow.nodes).toHaveLength(1);
  expect(JSON.stringify(editor.workflow.nodes[0])).toContain(EMBEDDED);
  expect(added.notes!.slice(0, 2)).toEqual([`BTC will be sent to the Bitcoin address ${EMBEDDED}. Check it: a Bitcoin payment cannot be reversed.`, EN]);
  await say('Buy Bitcoin with 50 USDC on Base');
  expect((await say('UniSat · bc1qw508…v8f3t4')).notes).not.toContain(EN);
  // BUILD-BITCOIN-WALLET-005: the wallet that proved it is named, and one linked from another browser is never called by another wallet's name.
  for (const [externalWallet, name] of [['XVERSE', 'Xverse'], ['LEATHER', 'Leather'], [null, 'Bitcoin']] as const) {
    f.wallets = { ...f.wallets, externalWallet }; expect((await say('Buy Bitcoin with 50 USDC on Base')).options![0]).toBe(`${name} · bc1qw508…v8f3t4`);
  }
});

it('says nothing when UniSat proved the same address: its key was exported there, and UniSat can spend it', async () => {
  f.wallets = { embedded: [EMBEDDED], external: EMBEDDED, externalLinked: true, externalWallet: 'UNISAT' };
  await say('Buy Bitcoin with 50 USDC on Base');
  const added = await say('FloFi Wallet · bc1qcr8t…306fyu');
  expect(editor.workflow.nodes).toHaveLength(1);
  expect(added.notes![0]).toContain(EMBEDDED);
  expect(added.notes).not.toContain(EN);
});
