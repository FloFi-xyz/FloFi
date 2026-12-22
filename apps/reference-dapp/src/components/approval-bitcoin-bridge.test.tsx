// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P04): /approve for a conversion from Bitcoin. With only the FloFi Bitcoin wallet the card says why it cannot be
 * approved, in the chat card's own words, and still offers UniSat; with UniSat on the proven address, the embedded one included, it mounts the bridge
 * locked to the approval. Every server action and wallet is a double (no network, nothing signed).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { BitcoinOriginBridgeFields } from '@defi-workflow-engine/workflow-contracts';
import { HookHarness } from '../test-utils/hook-harness';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ language: 'EN' as 'EN' | 'PT', bitcoinWalletList: vi.fn(), matchesUniSat: vi.fn(), connectExternal: vi.fn() }));
vi.mock('../i18n/locale', async original => {
  const actual = await original<typeof import('../i18n/locale')>();
  return { ...actual, useLocale: () => ({ language: f.language, t: (text: string, ...values: (string | number)[]) => actual.translate(f.language, text, ...values) }) };
});
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => null }));
vi.mock('../app/account-action', () => ({ bitcoinWalletList: f.bitcoinWalletList }));
vi.mock('../app/bitcoin-transfer-action', () => ({ bitcoinBridgeInfo: async () => ({ ok: true, value: { enabled: true, executionEnabled: true } }) }));
vi.mock('./dashboard/bitcoin-wallet', () => ({ connectExternal: f.connectExternal, matchesUniSat: f.matchesUniSat, uniSat: () => ({}), walletError: (cause: Error) => cause.message }));
vi.mock('./dashboard/bitcoin-bridge', () => ({ BitcoinBridge: () => null }));

const { ApprovalBitcoinBridge } = await import('./approval-bitcoin-bridge');
const { BitcoinBridgeChatCard } = await import('./dashboard/bitcoin-bridge-chat-card');
const { BitcoinBridge } = await import('./dashboard/bitcoin-bridge');

const OWNER = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', EVM = '0x1111111111111111111111111111111111111111', BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const UNAVAILABLE = 'Bridging from the FloFi embedded Bitcoin wallet is not available yet. Use UniSat to bridge from Bitcoin.';
const CONNECT = 'Connect your UniSat wallet (a Native SegWit bc1q address on Bitcoin Mainnet) to convert bitcoin.';
const bridge: BitcoinOriginBridgeFields = { nodeId: 'bridge-1', destinationChain: 'eip155:8453', outputAsset: { kind: 'TOKEN', address: BASE_USDC }, outputDecimals: 6,
  amountSats: '1000000', recipient: 'CONNECTED_DESTINATION_WALLET', slippageBps: 100 };
const request = { destinationChain: 'eip155:8453', outputAsset: { kind: 'TOKEN' as const, address: BASE_USDC }, amount: { kind: 'SATS' as const, sats: '1000000' }, recipient: EVM, slippageBps: 100 };

const elements = (node: ReactNode): ReactElement<Record<string, unknown>>[] => Array.isArray(node) ? node.flatMap(elements)
  : isValidElement<Record<string, unknown>>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];
const textOf = (node: ReactNode): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('')
  : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : '';
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const approval = () => ApprovalBitcoinBridge({ approvalId: 'apr_1', bridge, wallets: { eip155: EVM, solana: null } });
let host: HookHarness;
/** The card once its wallet read has answered. */
async function shown(card: () => ReactNode) { host.unmount(); host = new HookHarness(); host.render(card); await settle(); return host.render(card); }

beforeEach(() => {
  host = new HookHarness(); f.language = 'EN';
  f.bitcoinWalletList.mockResolvedValue({ ok: true, value: { external: null, embedded: [OWNER], externalLinked: false } });
  f.matchesUniSat.mockResolvedValue(false);
});
afterEach(() => { host.unmount(); vi.clearAllMocks(); });

describe('/approve for a conversion from Bitcoin', () => {
  it('with only the FloFi Bitcoin wallet, says why it cannot be approved, exactly as the chat card does, and offers UniSat', async () => {
    const card = await shown(approval);
    expect(textOf(card)).toBe(`${UNAVAILABLE}Connect UniSat`);
    expect(elements(card).some(el => el.type === BitcoinBridge)).toBe(false);
    expect(textOf(await shown(() => BitcoinBridgeChatCard({ request })))).toBe(textOf(card));
    f.language = 'PT';
    expect(textOf(await shown(approval))).toContain('O bridge a partir da carteira Bitcoin integrada da FloFi ainda não está disponível. Use a UniSat para fazer o bridge a partir do Bitcoin.');
  });

  it('asks for UniSat as before when no Bitcoin wallet exists, or when a linked UniSat has another account selected', async () => {
    for (const value of [{ external: null, embedded: [], externalLinked: false }, { external: OWNER, embedded: [OWNER], externalLinked: true }]) {
      f.bitcoinWalletList.mockResolvedValue({ ok: true, value });
      expect(textOf(await shown(approval))).toBe(`${CONNECT}Connect UniSat`);
    }
  });

  it('after UniSat connects the same address (an exported key), mounts the bridge locked to the approval', async () => {
    const card = await shown(approval);
    f.connectExternal.mockResolvedValue(OWNER);
    (elements(card).find(el => el.type === 'button')!.props.onClick as () => void)(); await settle();
    const mounted = elements(host.render(approval)).find(el => el.type === BitcoinBridge)!;
    expect(mounted.props).toMatchObject({ owner: OWNER, handoffId: 'apr_1', request });
  });
});
