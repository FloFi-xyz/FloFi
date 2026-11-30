// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001 (Bitcoin Address Book): the universal bridge form's Bitcoin address field offers the signed-in account's saved Bitcoin addresses
 * as suggestions (a datalist: a typing aid, never filled in), and nothing else — no EVM/Solana saved recipient and no wallet of the session.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createUniversalBridgeFromInput, parseUniversalChat } from '../domain/universal-bridge-authoring';

const ADDRESS = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk', COLD = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const LEGACY = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', EVM = '0x52908400098527886e0f7030069857d2e4169ee7', at = '2026-11-30T12:00:00.000Z';
const node = createUniversalBridgeFromInput('btc', parseUniversalChat(`bridge 50 USDC from Base to Bitcoin receive BTC to ${ADDRESS} via relay slippage 100 bps`)!);
const fixture = vi.hoisted(() => ({ saved: { status: 'IDLE', recipients: [] as unknown[], code: null as string | null } }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: { nodes: [node], revision: 1 } }, propose: vi.fn(), amountInputs: {} }) }));
vi.mock('../state/universal-router-store', () => ({ useUniversalRouter: () => null }));
vi.mock('../state/build009-wallet-store', () => ({ useOptionalBuild009Wallet: () => null }));
vi.mock('../state/destination-wallets', async importOriginal => {
  const actual = await importOriginal<typeof import('../state/destination-wallets')>();
  return { ...actual, useDestinationWallets: () => ({ inventory: { session: [{ ecosystem: 'evm', address: EVM, providerName: 'MetaMask', source: 'SESSION' }], account: [], saved: [] },
    evm: { kind: 'NONE' }, solana: { kind: 'NONE' } }) };
});
vi.mock('../state/saved-recipients-store', async importOriginal => ({ ...await importOriginal<typeof import('../state/saved-recipients-store')>(),
  useSavedRecipients: () => fixture.saved, loadSavedRecipients: vi.fn(async () => fixture.saved) }));
const { UniversalBridgeForm } = await import('./universal-bridge-panel');
const { LocaleProvider } = await import('../i18n/locale');

const render = (language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language,
  children: createElement(UniversalBridgeForm, { nodeId: 'btc', options: true }) }));
const recipient = (id: string, label: string, address: string, ecosystem: 'EVM' | 'SOLANA' | 'BITCOIN') =>
  ({ id: `rcp_${id.repeat(26)}`, label, address, ecosystem, createdAt: at, updatedAt: at, status: 'EXTERNAL' });

describe('BTC-NATIVE-001 universal bridge: saved Bitcoin addresses as suggestions of the Bitcoin address field', () => {
  it('offers only the account\'s saved Bitcoin addresses, by saved name, and never fills the field with one', () => {
    fixture.saved = { status: 'READY', code: null, recipients: [recipient('a', 'Cofre frio', COLD, 'BITCOIN'), recipient('b', 'Ana BTC', LEGACY, 'BITCOIN'),
      recipient('c', 'Carteira da empresa', EVM, 'EVM')] };
    const html = render();
    const field = /<label class="universal-destination"[^>]*>Bitcoin address<input[^>]*\/><\/label>/.exec(html)?.[0] ?? '';
    expect(field).toContain(`value="${ADDRESS}"`);
    const list = /list="([^"]+)"/.exec(field)?.[1];
    expect(list).toBeTruthy();
    const datalist = new RegExp(`<datalist id="${list}">([\\s\\S]*?)</datalist>`).exec(html)?.[1] ?? '';
    expect(datalist).toBe(`<option value="${COLD}" label="Saved recipient: Cofre frio"></option><option value="${LEGACY}" label="Saved recipient: Ana BTC"></option>`);
    expect(datalist).not.toContain(EVM);
    expect(render('PT')).toContain('label="Destinatário salvo: Cofre frio"');
  });
  it('with no saved Bitcoin address (signed out, or only EVM/Solana saved) the field has no suggestions at all', () => {
    fixture.saved = { status: 'READY', code: null, recipients: [recipient('c', 'Carteira da empresa', EVM, 'EVM')] };
    const field = /<label class="universal-destination"[^>]*>Bitcoin address<input[^>]*\/><\/label>/.exec(render())?.[0] ?? '';
    expect(field).not.toBe('');
    expect(field).not.toContain(' list=');
    fixture.saved = { status: 'SIGNED_OUT', code: 'ACCOUNT_SESSION_REQUIRED', recipients: [] };
    expect(render()).not.toContain('<datalist');
  });
  it('frontend review: the Canvas Bitcoin address offers saved addresses as buttons while empty, with its own Bitcoin messages', async () => {
    const { DestinationField } = await import('./composer-card');
    const field = (value: string, status: 'required' | 'invalid' | 'valid', language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language,
      children: createElement(DestinationField, { destination: { network: 'Bitcoin', value, auto: null, autoAddress: null, status, placeholder: 'Bitcoin address (bc1…, 1… or 3…)',
        label: 'Bitcoin address', candidates: [{ address: COLD, label: 'Saved recipient: Cofre frio' }], offerCandidates: { label: 'Saved Bitcoin addresses' }, onChange: () => undefined,
        messages: { required: 'Required: the Bitcoin address that receives the BTC (bc1…, 1… or 3…). FloFi does not connect Bitcoin wallets.',
          invalid: 'Enter a valid Bitcoin Mainnet address (bc1…, 1… or 3…). Testnet addresses are not accepted.' } } }) }));
    const empty = field('', 'required');
    expect(empty).toContain(`aria-label="Saved Bitcoin addresses"><button type="button" class="composer-destination-choice" title="${COLD}">Saved recipient: Cofre frio</button>`);
    expect(empty).toContain('Required: the Bitcoin address that receives the BTC');
    expect(field('', 'required', 'PT')).toContain('aria-label="Endereços Bitcoin salvos"');
    expect(field('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', 'invalid')).toContain('Testnet addresses are not accepted.');
    expect(field(COLD, 'valid')).not.toContain('aria-label="Saved Bitcoin addresses"');
  });
});
