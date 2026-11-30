// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001 (Bitcoin Address Book): a saved Bitcoin address is only ever the destination of Buy Bitcoin (native BTC). Driven through the real
 * conversation engine with scripted model answers (no model, provider, wallet or network is reached): the Copilot never fills a saved Bitcoin
 * address into an EVM or Solana send, bridge or Batch Payment — with a named network, a network only the model guessed, or none — and says how to
 * pay it instead; it never offers one among the candidates of a question, never offers to save a typed Bitcoin address as a send's recipient, and
 * masks its name and address before anything leaves for a model.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { setActiveNetworkScope } from './network-scope';
import { registerFixtureCatalogs, resetNetworkCatalogs } from './intelligence/intelligence.test-harness';
import { resolveBatchRecipient } from './batch-payment-chat';
import type { SavedRecipient, SavedRecipientEcosystem } from './saved-recipients';
import type { CopilotRequestV2, CopilotResultV2 } from './copilot-conversation';

beforeAll(registerFixtureCatalogs);
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));

const BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', LEGACY = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
const CAIO = '0x52908400098527886e0f7030069857d2e4169ee7', SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq';
const saved = (label: string, address: string, ecosystem: SavedRecipientEcosystem, id: string): SavedRecipient =>
  ({ id: `rcp_${id.padEnd(26, 'a')}`, label, address, ecosystem, createdAt: '2026-11-30T12:00:00.000Z', updatedAt: '2026-11-30T12:00:00.000Z' });
const COLD = saved('Cofre frio', BTC, 'BITCOIN', 'b'), ANA = saved('Ana BTC', LEGACY, 'BITCOIN', 'c'), CAIO_EVM = saved('Caio', CAIO, 'EVM', 'd');
const BOOK = [COLD, ANA, CAIO_EVM, saved('Minha Solana', SOL, 'SOLANA', 'e')];
const session = (language: 'EN' | 'PT' = 'PT', recipients: readonly SavedRecipient[] = BOOK) => {
  const s = new CopilotSession(); s.walletChainId = 'eip155:8453'; s.interfaceLanguage = language; s.recipients = recipients; return s;
};
/** The scripted model: records what left for it, answers `answer`. */
function model(answer: Record<string, unknown>, sent: string[]): (request: CopilotRequestV2) => CopilotResultV2 {
  return request => { sent.push(JSON.stringify(request)); return { ok: true, intent: answer }; };
}
const BITCOIN_ONLY_PT = /“Cofre frio” é um endereço Bitcoin\. Um endereço Bitcoin salvo só é usado para receber o BTC nativo que você compra[\s\S]*nada foi preparado\. Para pagá-lo, peça para comprar Bitcoin/;
/** Nothing in the reply carries the Bitcoin address into a step (no command, no sentence with it). */
const noBitcoinStep = (reply: unknown) => { const text = JSON.stringify(reply); expect(reply).not.toHaveProperty('command'); expect(text).not.toContain(`"recipient":"${BTC}"`);
  expect(text).not.toMatch(/to bc1qw508|to 1A1zP1/); };

describe('BTC-NATIVE-001 the Copilot never fills a saved Bitcoin address into an EVM or Solana step', () => {
  it('a send on a named EVM network to a saved Bitcoin name is refused with the way to pay it (Buy Bitcoin); the model never sees the name', () => {
    const s = session(), sent: string[] = [];
    const reply = s.say('Envia 5 USDC na Base para Cofre frio', model(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5' }), 'PT'), sent))!;
    expect(reply.kind).toBe('UNSUPPORTED');
    expect(reply.text).toMatch(BITCOIN_ONLY_PT);
    noBitcoinStep(reply);
    expect(sent.join(' ')).not.toMatch(/Cofre frio|bc1qw508/i);
  });
  it('without any network (or one only the model guessed) the saved Bitcoin address is still never filled', () => {
    for (const network of [null, 'SOLANA', 'BASE']) {
      const s = session('EN');
      const reply = s.say('send 5 USDC to Cofre frio', intent.action(act.transfer({ network, asset: 'USDC', amount: '5' }), 'EN'))!;
      expect(reply.kind, String(network)).toBe('UNSUPPORTED');
      expect(reply.text, String(network)).toMatch(/^“Cofre frio” is a Bitcoin address\. A saved Bitcoin address is used only to receive native BTC you buy/);
      expect(reply.text).toContain('ask to buy Bitcoin (for example, “Buy Bitcoin with 50 USDC on Base”)');
      noBitcoinStep(reply);
    }
  });
  it('a bridge to Solana, or a pasted saved Base58 Bitcoin address, is refused the same way', () => {
    const bridge = session('EN').say('bridge 5 USDC from Base to Solana for Ana BTC',
      intent.action(act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'SOLANA', asset: 'USDC', amount: '5' }), 'EN'))!;
    expect(bridge.kind).toBe('UNSUPPORTED');
    expect(bridge.text).toMatch(/^“Ana BTC” is a Bitcoin address\./);
    noBitcoinStep(bridge);
    const sent: string[] = [];
    const pasted = session('EN').say(`send 5 USDC on Base to ${LEGACY}`, model(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5' }), 'EN'), sent))!;
    expect(pasted.kind).toBe('UNSUPPORTED');
    expect(pasted.text).toMatch(/^“Ana BTC” is a Bitcoin address\./);
    expect(sent.join(' ')).not.toContain(LEGACY);
  });
  it('a question between saved names offers only recipients a send can use; only Bitcoin candidates is a refusal', () => {
    const two = session('PT', [saved('Carteira fria BTC', BTC, 'BITCOIN', 'f'), saved('Carteira fria Base', CAIO, 'EVM', 'g')]);
    const ask = two.say('envia 5 USDC na Base para a carteira fria', intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5' }), 'PT'))!;
    expect(ask).toMatchObject({ kind: 'CLARIFICATION', options: ['Carteira fria Base'] });
    const only = session('PT', [saved('Carteira fria BTC', BTC, 'BITCOIN', 'f'), saved('Carteira fria Ledger BTC', LEGACY, 'BITCOIN', 'h')]);
    const refused = only.say('envia 5 USDC na Base para a carteira fria', intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5' }), 'PT'))!;
    expect(refused.kind).toBe('UNSUPPORTED');
    expect(refused.text).toMatch(/é um endereço Bitcoin/);
    noBitcoinStep(refused);
  });
  it('a Batch Payment never pays a saved Bitcoin address (named network or not): refused, the other recipients are not prepared either', () => {
    const s = session(), sent: string[] = [];
    const base = (amount: string, network: string | null) => act.transfer({ network, asset: 'USDC', amount, recipient: null });
    const reply = s.say('Envie 20 USDC para Caio e 30 USDC para Cofre frio pela Base.', model(intent.composition([base('20', 'BASE'), base('30', 'BASE')], 'PT'), sent))!;
    expect(reply.kind).toBe('UNSUPPORTED');
    expect(reply.text).toMatch(BITCOIN_ONLY_PT);
    noBitcoinStep(reply);
    expect(sent.join(' ')).not.toMatch(/Cofre frio|bc1qw508/i);
    // The resolver refuses it even when the payment network was only guessed (no ecosystem), and never offers it in a question.
    expect(resolveBatchRecipient('Cofre frio', BOOK, {}, null)).toEqual({ kind: 'REFUSE', reason: { code: 'WRONG_ECOSYSTEM', label: 'Cofre frio', ecosystem: 'BITCOIN' } });
    expect(resolveBatchRecipient('Cofre frio', BOOK, {}, 'EVM')).toMatchObject({ kind: 'REFUSE', reason: { code: 'WRONG_ECOSYSTEM', ecosystem: 'BITCOIN' } });
    expect(resolveBatchRecipient('Caio', BOOK, {}, null)).toEqual({ kind: 'RESOLVED', address: CAIO, label: 'Caio' });
    const both = [saved('Carteira fria BTC', BTC, 'BITCOIN', 'f'), saved('Carteira fria Base', CAIO, 'EVM', 'g')];
    expect(resolveBatchRecipient('carteira fria', both, {}, null)).toMatchObject({ kind: 'ASK', ask: { kind: 'CHOOSE', candidates: [both[1]] } });
    expect(resolveBatchRecipient('Cofre frio', BOOK, { picks: { 'cofre frio': COLD.id } }, null)).toMatchObject({ kind: 'REFUSE', reason: { ecosystem: 'BITCOIN' } });
  });
  it('a typed Bitcoin address is never offered to be saved as a send\'s recipient', () => {
    const s = session('EN', []); s.recipientWrites = true;
    const reply = s.say(`send 5 USDC on Base to ${BTC}`, intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: BTC }), 'EN'))!;
    expect(reply.offer).toBeUndefined();
    expect(reply).not.toHaveProperty('recipientSave');
  });
});
