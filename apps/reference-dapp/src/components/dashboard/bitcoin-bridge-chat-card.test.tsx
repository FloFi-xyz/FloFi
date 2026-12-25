// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01, P02): the Bitcoin-origin card proves the account's Bitcoin address and mounts the existing Bridge from
 * Bitcoin panel with the request locked; the panel quotes exactly that request, offers the owner's explicit approval (or, on the Canvas Simulate
 * stage, Continue to authorization) and shows a status question's latest run. Every server action and wallet is a double (no network).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HookHarness } from '../../test-utils/hook-harness';
import type { BitcoinBridgeRecord } from '../../server/bitcoin-wallet/bridge-service';
import type { ChatMessage, FlofiConversation } from '../../state/flofi-conversation';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../../test-utils/hook-harness')).hookMocks, useId: () => 'bridge' }));
vi.mock('../../i18n/locale', async original => ({ ...await original<typeof import('../../i18n/locale')>(),
  useLocale: () => ({ language: 'EN', t: (text: string, ...values: unknown[]) => text.replace(/\{(\d+)\}/g, (_, at: string) => String(values[Number(at)])) }) }));
vi.mock('../../accounts/privy-context', () => ({ useFloFiPrivy: () => null }));
const actions = vi.hoisted(() => ({ bitcoinBridgeInfo: vi.fn(), bitcoinBridgeList: vi.fn(), bitcoinBridgeSimulate: vi.fn(), bitcoinBridgeReview: vi.fn(), bitcoinBridgeBegin: vi.fn(),
  bitcoinBridgeSubmit: vi.fn(), bitcoinBridgeObserve: vi.fn(), bitcoinBridgeStatus: vi.fn(), bitcoinBridgeWalletFailure: vi.fn(), bitcoinTransferSpendable: vi.fn(async () => ({ ok: false, code: 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE' })) }));
vi.mock('../../app/bitcoin-transfer-action', () => actions);
const wallets = vi.hoisted(() => ({ bitcoinWalletList: vi.fn(), holdsAddress: vi.fn(), signWith: vi.fn() }));
vi.mock('../../app/account-action', () => ({ bitcoinWalletList: wallets.bitcoinWalletList, beginBitcoinWalletConnection: vi.fn(), finishBitcoinWalletConnection: vi.fn() }));
vi.mock('./bitcoin-connectors', () => ({ holdsAddress: wallets.holdsAddress, bitcoinConnector: (id?: string | null) => ({ id: id ?? 'UNISAT', name: { XVERSE: 'Xverse', LEATHER: 'Leather' }[id ?? ''] ?? 'UniSat', ready: async () => undefined }),
  BITCOIN_CONNECTOR_LIST: [{ id: 'UNISAT', name: 'UniSat' }, { id: 'XVERSE', name: 'Xverse' }, { id: 'LEATHER', name: 'Leather' }],
  signWith: wallets.signWith, walletCode: (cause: Error) => cause.message.startsWith('BITCOIN_') ? cause.message : 'BITCOIN_WALLET_REJECTED' }));
vi.mock('./bitcoin-send', () => ({ BitcoinSend: () => null }));

const { BitcoinBridgeChatCard } = await import('./bitcoin-bridge-chat-card');
const { BitcoinBridge } = await import('./bitcoin-bridge');
const { BitcoinConnect } = await import('./bitcoin-connect');
const { CopilotPanel } = await import('../copilot-panel');

const OWNER = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', EVM = '0x1111111111111111111111111111111111111111', BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const request = { destinationChain: 'eip155:8453', outputAsset: { kind: 'TOKEN' as const, address: BASE_USDC }, amount: { kind: 'SATS' as const, sats: '1000000' }, recipient: EVM, slippageBps: 100 };
const record = (status: BitcoinBridgeRecord['status'] = 'REVIEW_READY', extra: Partial<BitcoinBridgeRecord> = {}) => ({ format: 'flofi.bitcoin-bridge-run.v1', id: 'btcx-0123456789abcdef01234567',
  account: 'acct', provenance: 'MOCKED', createdAt: '2026-12-17T00:00:00.000Z', authorization: null, submittedAt: null, source: null, lastHint: null, destination: null, refund: null,
  status, verdict: 'PENDING', feeObligation: null, evidence: null, attention: false, error: null,
  review: { format: 'flofi.bitcoin-bridge-review.v1', owner: OWNER, network: 'bip122:000000000019d6689c085ae165831e93', destination: { chainId: 'eip155:8453', key: 'base', name: 'Base' },
    recipient: EVM, refundTo: OWNER, requested: request.amount, amountSats: '1000000', output: { kind: 'TOKEN', address: BASE_USDC, decimals: 6, symbol: 'USDC' },
    expectedOutput: '900000000', minimumOutput: '891000000', slippageBps: 100, estimatedDurationSeconds: 600, providerFees: [],
    deposit: { transferId: 'btct-0123456789abcdef01234567', networkFeeSats: '1410', debitSats: '1001410' }, expiresAt: '2999-01-01T00:00:00.000Z', commitment: 'c' }, ...extra }) as unknown as BitcoinBridgeRecord;

const elements = (node: ReactNode): ReactElement<Record<string, unknown>>[] => Array.isArray(node) ? node.flatMap(elements)
  : isValidElement<Record<string, unknown>>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];
const textOf = (node: ReactNode): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('')
  : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : '';
const button = (tree: ReactNode, label: string) => elements(tree).find(el => el.type === 'button' && textOf(el) === label);
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
let host: HookHarness;
beforeEach(() => {
  host = new HookHarness();
  actions.bitcoinBridgeInfo.mockResolvedValue({ ok: true, value: { enabled: true, executionEnabled: true } });
  actions.bitcoinBridgeList.mockResolvedValue({ ok: true, value: [] });
  wallets.bitcoinWalletList.mockResolvedValue({ ok: true, value: { external: OWNER, embedded: [], externalWallet: 'LEATHER' } });
  wallets.holdsAddress.mockResolvedValue(true);
});
afterEach(() => { host.unmount(); vi.clearAllMocks(); });

describe('Bitcoin-origin chat and Canvas card', () => {
  it('proves the address with the wallet that holds it, then mounts the Bridge from Bitcoin panel with the locked request (and the Canvas continuation)', async () => {
    const onContinue = vi.fn();
    expect(textOf(host.render(() => BitcoinBridgeChatCard({ request, onContinue })))).toBe('Reading your Bitcoin wallet…');
    await settle();
    const panel = elements(host.render(() => BitcoinBridgeChatCard({ request, onContinue }))).find(el => el.type === BitcoinBridge)!;
    expect(panel.props).toMatchObject({ owner: OWNER, wallet: 'LEATHER', request, onContinue, trackLatest: false });
    expect(wallets.holdsAddress).toHaveBeenCalledWith('LEATHER', OWNER);
  });

  it('a status question mounts the latest run; a deployment without the switch, or without a wallet, says so and mounts nothing', async () => {
    host.render(() => BitcoinBridgeChatCard({ trackLatest: true })); await settle();
    expect(elements(host.render(() => BitcoinBridgeChatCard({ trackLatest: true }))).find(el => el.type === BitcoinBridge)!.props).toMatchObject({ trackLatest: true });
    host.unmount(); host = new HookHarness();
    actions.bitcoinBridgeInfo.mockResolvedValue({ ok: true, value: { enabled: false, executionEnabled: false } });
    host.render(() => BitcoinBridgeChatCard({ request })); await settle();
    expect(textOf(host.render(() => BitcoinBridgeChatCard({ request })))).toBe('Bridging from Bitcoin is not enabled on this deployment.');
    host.unmount(); host = new HookHarness();
    actions.bitcoinBridgeInfo.mockResolvedValue({ ok: true, value: { enabled: true, executionEnabled: true } });
    wallets.holdsAddress.mockResolvedValue(false);
    host.render(() => BitcoinBridgeChatCard({ request })); await settle();
    const connect = host.render(() => BitcoinBridgeChatCard({ request }));
    expect(elements(connect).find(el => el.type === BitcoinConnect)!.props.text).toBe('Connect UniSat, Xverse or Leather on Bitcoin Mainnet to bridge from Bitcoin.');
    expect(elements(connect).some(el => el.type === BitcoinBridge)).toBe(false);
  });

  it('the locked panel quotes exactly the reviewed request, then asks for the owner\'s explicit approval in UniSat', async () => {
    const token = async () => 'token';
    host.render(() => BitcoinBridge({ owner: OWNER, currentPrivyToken: token, request })); await settle();
    let tree = host.render(() => BitcoinBridge({ owner: OWNER, currentPrivyToken: token, request }));
    // Nothing else can be chosen: destination and asset are fixed, there is no amount or recipient field.
    expect(elements(tree).filter(el => el.type === 'select').every(el => el.props.disabled === true)).toBe(true);
    expect(elements(tree).some(el => el.type === 'input')).toBe(false);
    expect(textOf(tree)).toContain('Amount: 0.01 BTC'); expect(textOf(tree)).toContain(`Recipient on Base: ${EVM}`);
    expect(textOf(tree)).not.toContain('Bitcoin bridges');
    actions.bitcoinBridgeSimulate.mockResolvedValue({ ok: true, value: record() });
    (button(tree, 'Get quote')!.props.onClick as () => void)(); await settle();
    expect(actions.bitcoinBridgeSimulate).toHaveBeenCalledWith('token', { owner: OWNER, destinationChain: 'eip155:8453', outputAsset: { kind: 'TOKEN', address: BASE_USDC },
      amount: { kind: 'SATS', sats: '1000000' }, recipient: EVM, slippageBps: 100 }, undefined);
    tree = host.render(() => BitcoinBridge({ owner: OWNER, currentPrivyToken: token, request }));
    expect(textOf(tree)).toContain('Expected to receive900 USDC');
    expect(textOf(tree)).toContain('Minimum to receive891 USDC');
    expect(button(tree, 'Approve and sign in UniSat')).toBeDefined();
    expect(wallets.signWith).not.toHaveBeenCalled();
  });

  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P04): refusals that used to read "The bridge could not continue. Nothing new was signed."
  it.each([
    ['BITCOIN_WALLET_SIGNING_UNAVAILABLE', 'Bridging from the FloFi embedded Bitcoin wallet is not available yet. Connect UniSat, Xverse or Leather to bridge from Bitcoin.'],
    ['BITCOIN_WALLET_PROOF_REQUIRED', 'Reconnect your Bitcoin wallet to use this address.'],
  ])('a quote refused with %s says why', async (code, sentence) => {
    const panel = () => BitcoinBridge({ owner: OWNER, currentPrivyToken: async () => 'token', request });
    actions.bitcoinBridgeSimulate.mockResolvedValue({ ok: false, code });
    host.render(panel); await settle();
    (button(host.render(panel), 'Get quote')!.props.onClick as () => void)(); await settle();
    expect(textOf(host.render(panel))).toContain(sentence);
    expect(textOf(host.render(panel))).not.toContain('The bridge could not continue.');
  });

  it('says so when UniSat returned no signature, and when the deployment is paused at the send', async () => {
    const panel = () => BitcoinBridge({ owner: OWNER, currentPrivyToken: async () => 'token', request });
    actions.bitcoinBridgeSimulate.mockResolvedValue({ ok: true, value: record() });
    actions.bitcoinBridgeReview.mockResolvedValue({ ok: true, value: record('AUTHORIZED') });
    actions.bitcoinBridgeBegin.mockResolvedValue({ ok: true, value: { record: record('AWAITING_SIGNATURE'), psbtHex: '70736274ff', toSignInputs: [{ index: 0, address: OWNER }] } });
    actions.bitcoinBridgeWalletFailure.mockResolvedValue({ ok: true, value: record() });
    actions.bitcoinBridgeStatus.mockResolvedValue({ ok: true, value: record() });
    const approve = async () => { (button(host.render(panel), 'Approve and sign in UniSat')!.props.onClick as () => void)(); await settle(); return textOf(host.render(panel)); };
    host.render(panel); await settle();
    (button(host.render(panel), 'Get quote')!.props.onClick as () => void)(); await settle();
    wallets.signWith.mockRejectedValueOnce(new Error('BITCOIN_WALLET_SIGNING_FAILED'));
    expect(await approve()).toContain('UniSat did not return a signed transaction. Nothing was sent.');
    expect(actions.bitcoinBridgeWalletFailure).toHaveBeenCalledWith(record().id, 'BITCOIN_WALLET_SIGNING_FAILED');
    expect(actions.bitcoinBridgeSubmit).not.toHaveBeenCalled();
    wallets.signWith.mockResolvedValue('70736274ff00');
    actions.bitcoinBridgeSubmit.mockResolvedValue({ ok: false, code: 'EXECUTION_PAUSED' });
    expect(await approve()).toContain('New transactions are paused on FloFi right now. Nothing was sent.');
  });

  it('BUILD-BITCOIN-WALLET-005: after an answer that was lost, the card follows the deposit the server has and never offers a second one', async () => {
    const panel = () => BitcoinBridge({ owner: OWNER, currentPrivyToken: async () => 'token', request });
    actions.bitcoinBridgeSimulate.mockResolvedValue({ ok: true, value: record() }); actions.bitcoinBridgeReview.mockResolvedValue({ ok: true, value: record('AUTHORIZED') });
    actions.bitcoinBridgeBegin.mockResolvedValue({ ok: true, value: { record: record('AWAITING_SIGNATURE'), psbtHex: '70736274ff', toSignInputs: [{ index: 0, address: OWNER }] } });
    wallets.signWith.mockResolvedValue('70736274ff00'); actions.bitcoinBridgeSubmit.mockRejectedValue(new Error('network'));
    for (const seen of [record('AWAITING_SIGNATURE'), record('SUBMITTED', { submittedAt: '2026-12-25T12:00:00Z' } as Partial<BitcoinBridgeRecord>)]) {
      actions.bitcoinBridgeStatus.mockResolvedValue({ ok: true, value: seen }); host.unmount(); host = new HookHarness(); host.render(panel); await settle();
      (button(host.render(panel), 'Get quote')!.props.onClick as () => void)(); await settle();
      (button(host.render(panel), 'Approve and sign in UniSat')!.props.onClick as () => void)(); await settle();
      expect(actions.bitcoinBridgeStatus).toHaveBeenCalled(); expect(button(host.render(panel), 'Get quote')!.props.disabled).toBe(true); expect(button(host.render(panel), 'Approve and sign in UniSat')).toBeUndefined();
    }
  });
  it('BUILD-FLOFI-FINANCIAL-RELIABILITY-001 (P01): an approval that already has its deposit opens on it, and offers no quote, settled or not', async () => {
    const HANDOFF = 'apr_' + 'a'.repeat(26), panel = () => BitcoinBridge({ owner: OWNER, currentPrivyToken: async () => 'token', request, handoffId: HANDOFF });
    const own = (status: BitcoinBridgeRecord['status'], extra: Partial<BitcoinBridgeRecord> = {}) => { const run = record(status, extra); return { ...run, id: `btcx-${status}`, review: { ...run.review, handoffId: HANDOFF } } as BitcoinBridgeRecord; };
    const sent = { submittedAt: '2026-12-25T12:00:00Z' } as Partial<BitcoinBridgeRecord>;
    const open = async (list: readonly BitcoinBridgeRecord[]) => { actions.bitcoinBridgeList.mockResolvedValue({ ok: true, value: list }); host.unmount(); host = new HookHarness(); host.render(panel); await settle(); return host.render(panel); };
    for (const [run, label] of [[own('SUBMITTED', sent), 'Bitcoin deposit sent'], [own('AWAITING_SIGNATURE'), 'Waiting for your signature in your Bitcoin wallet'], [own('COMPLETED', { ...sent, verdict: 'RECONCILED' }), 'Completed and reconciled'],
      [own('REFUNDED', { ...sent, verdict: 'REFUNDED' }), 'Refunded and verified']] as const) {
      const tree = await open([record('SUBMITTED', sent), own('NOT_EXECUTED', { verdict: 'NOT_EXECUTED' }), run]);
      expect(textOf(tree)).toContain(label); expect(button(tree, 'Get quote')!.props.disabled).toBe(true);
    }
    // A deposit of nobody's approval, or one that never left the wallet, is not this approval's.
    const free = await open([record('SUBMITTED', sent), own('NOT_EXECUTED', { verdict: 'NOT_EXECUTED' })]);
    expect(button(free, 'Get quote')!.props.disabled).toBe(false);
    // Paid from another tab meanwhile: the refusal says so, and the card then follows that deposit.
    actions.bitcoinBridgeSimulate.mockResolvedValue({ ok: false, code: 'BITCOIN_TRANSFER_APPROVAL_ALREADY_USED' }); actions.bitcoinBridgeList.mockResolvedValue({ ok: true, value: [own('SUBMITTED', sent)] });
    (button(free, 'Get quote')!.props.onClick as () => void)(); await settle();
    const used = host.render(panel);
    expect(textOf(used)).toContain('This approval already has a transaction, sent or waiting for a signature. Check it before paying again.'); expect(textOf(used)).toContain('Bitcoin deposit sent');
    expect(button(used, 'Get quote')!.props.disabled).toBe(true);
  });
  it('on the Canvas Simulate stage the Review continues to authorization instead of signing', async () => {
    const onContinue = vi.fn(), token = async () => null;
    actions.bitcoinBridgeSimulate.mockResolvedValue({ ok: true, value: record() });
    host.render(() => BitcoinBridge({ owner: OWNER, currentPrivyToken: token, request, onContinue })); await settle();
    (button(host.render(() => BitcoinBridge({ owner: OWNER, currentPrivyToken: token, request, onContinue })), 'Get quote')!.props.onClick as () => void)(); await settle();
    const tree = host.render(() => BitcoinBridge({ owner: OWNER, currentPrivyToken: token, request, onContinue }));
    expect(button(tree, 'Approve and sign in UniSat')).toBeUndefined();
    (button(tree, 'Continue to authorization')!.props.onClick as () => void)();
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(wallets.signWith).not.toHaveBeenCalled();
  });

  it('a status question shows the latest run with its receipt links and no new quote form', async () => {
    const latest = record('COMPLETED', { source: { txid: 'a'.repeat(64) }, destination: { transactionHash: '0x' + 'b'.repeat(64) }, verdict: 'COMPLETED' } as unknown as Partial<BitcoinBridgeRecord>);
    actions.bitcoinBridgeList.mockResolvedValue({ ok: true, value: [latest] });
    host.render(() => BitcoinBridge({ owner: OWNER, currentPrivyToken: async () => null, trackLatest: true })); await settle();
    const tree = host.render(() => BitcoinBridge({ owner: OWNER, currentPrivyToken: async () => null, trackLatest: true }));
    expect(button(tree, 'Get quote')).toBeUndefined();
    expect(textOf(tree)).toContain('Completed and reconciled');
    expect(elements(tree).filter(el => el.type === 'a').map(el => el.props.href)).toEqual([`https://mempool.space/tx/${'a'.repeat(64)}`, `https://basescan.org/tx/0x${'b'.repeat(64)}`]);
  });

  it('the chat panel mounts the card under the message that carries it', () => {
    const messages: ChatMessage[] = [{ id: 1, role: 'flofi', text: 'Here is your conversion from Bitcoin.', bitcoinBridge: { intent: 'BRIDGE', destination: 'base', symbol: 'USDC', request } },
      { id: 2, role: 'flofi', text: 'Your latest bridge from Bitcoin is below.', bitcoinBridge: { intent: 'STATUS' } }];
    const conversation = { messages, input: '', setInput: vi.fn(), send: vi.fn(), busy: false, copilot: { mode: 'off', enabled: false, busy: false, mayInterpret: false },
      automation: null, dismissAutomation: vi.fn(), phase: 'AUTHORING', question: null, execution: null, direct: true } as unknown as FlofiConversation;
    const html = host.render(() => renderToStaticMarkup(createElement(CopilotPanel, { conversation })));
    expect(html.match(/Reading your Bitcoin wallet…/g)).toHaveLength(2);
  });
});
