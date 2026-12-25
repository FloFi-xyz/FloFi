// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P04): a Bitcoin-origin conversion in a channel (Telegram, WhatsApp), read deterministically in English and
 * Portuguese (the interpreter is never called), proposed as the canonical Bitcoin-origin bridge (the same command and hash the platform composes), with an
 * exact amount only and the signing place said in its own "Strategy ready" line. Its run's status and receipt are worded from the shared receipt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../../domain/network-scope';
import { composeStrategy } from '../../engine/strategy-engine';
import { bitcoinOriginChannelTurn } from './bitcoin-origin.ts';
import { decideTurn, freshState, parseState, type ChannelInterpreter, type ChannelState, type TurnDecision } from './conversation.ts';
import { channelCopy } from './copy.ts';
import { canonicalWorkflow } from './strategy.ts';

beforeAll(() => registerFixtureCatalogs());
afterAll(() => resetNetworkCatalogs());
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));
afterEach(() => setActiveNetworkScope(null));
const EVM = '0x1111111111111111111111111111111111111111', SOLANA = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH';

function chat(language: 'EN' | 'PT') {
  const interpret: ChannelInterpreter = async () => { throw new Error('unexpected model call'); };
  let state: ChannelState = freshState(language);
  return async (text: string): Promise<TurnDecision> => {
    const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy' });
    state = parseState(JSON.stringify(decided.state), language);
    return decided;
  };
}
const last = (d: TurnDecision) => d.replies.at(-1)!;

describe('Bitcoin-origin conversions proposed in a channel', () => {
  it.each([
    ['EN', 'convert 0.01 BTC to USDC on Base', { destinationNetwork: 'base', outputAsset: 'USDC', amount: '0.01' }],
    ['EN', 'bridge 50000 sats to ETH on Arbitrum', { destinationNetwork: 'arbitrum-one', outputAsset: 'ETH', amount: '0.0005' }],
    ['EN', 'swap 0.002 BTC for SOL', { destinationNetwork: 'solana', outputAsset: 'SOL', amount: '0.002' }],
    ['EN', 'move 0.001 bitcoin to Robinhood Chain', { destinationNetwork: 'robinhood', outputAsset: 'ETH', amount: '0.001' }],
    ['EN', `convert 0.01 BTC to USDC on Base to ${EVM}`, { destinationNetwork: 'base', outputAsset: 'USDC', recipient: EVM }],
    ['PT', 'converta 0,01 BTC em SOL na Solana', { destinationNetwork: 'solana', outputAsset: 'SOL', amount: '0.01' }],
    ['PT', 'troque 25.000 sats por USDC na Base', { destinationNetwork: 'base', outputAsset: 'USDC', amount: '0.00025' }],
    // The test catalogs do not name Arbitrum One's USDT by that symbol: the canonical strategy names its exact verified contract instead (same node).
    ['PT', 'mande 0,001 BTC para a Arbitrum em USDT', { destinationNetwork: 'arbitrum-one', outputAsset: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9@6', amount: '0.001' }],
    ['PT', `converta 0,01 BTC em USDC na Solana para ${SOLANA}`, { destinationNetwork: 'solana', outputAsset: 'USDC', recipient: SOLANA }],
  ] as const)('%s: "%s" → the canonical Bitcoin-origin bridge', async (language, text, expected) => {
    const turn = await chat(language)(text);
    expect(turn).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_EXACT', aiInterpreted: false,
      command: { type: 'ADD_UNIVERSAL_BRIDGE', input: { source: 'bitcoin', inputAsset: 'BTC', routing: 'RELAY', recipient: 'recipient' in expected ? expected.recipient : '' } } });
    expect(turn.state.language).toBe(language);
    const proposal = canonicalWorkflow([turn.command!]);
    expect(proposal).toMatchObject({ ok: true, intendedWallet: null, fundsClass: 'REAL_FUNDS', stepCount: 1,
      spec: { version: 1, action: 'bridge', sourceNetwork: 'bitcoin', asset: 'BTC', routing: 'relay', ...expected } });
    // The same command and hash the platform composes for that strategy (the parity guard passed).
    if (proposal.ok) expect(proposal.workflowHash).toBe((composeStrategy(proposal.spec) as { workflowHash: string }).workflowHash);
    expect(turn.notes.join(' ')).toMatch(language === 'PT' ? /assina o depósito na FloFi; nada é assinado aqui/ : /sign the deposit in FloFi; nothing is signed here/);
  });

  it('"Strategy ready" names the source BTC, the destination and where it is signed, in its own line', async () => {
    const { readyLine } = await import('./service.ts');
    const turn = await chat('EN')('convert 0.01 BTC to USDC on Base');
    const proposal = canonicalWorkflow([turn.command!]);
    if (!proposal.ok) throw new Error(proposal.code);
    expect(readyLine(proposal.steps[0]!, 'EN')).toBe('Convert 0.01 BTC (Bitcoin) → USDC on Base · signed in your own Bitcoin wallet, in FloFi');
    expect(readyLine(proposal.steps[0]!, 'PT')).toBe('Converter 0.01 BTC (Bitcoin) → USDC na Base · assinatura na sua carteira Bitcoin, na FloFi');
    const solana = canonicalWorkflow([(await chat('EN')(`swap 0.002 BTC for SOL to ${SOLANA}`)).command!]);
    if (!solana.ok) throw new Error(solana.code);
    expect(readyLine(solana.steps[0]!, 'EN')).toBe(`Convert 0.002 BTC (Bitcoin) → SOL on Solana · recipient ${SOLANA} · signed in your own Bitcoin wallet, in FloFi`);
  });

  it.each([
    ['EN', 'convert half my BTC to USDC on Base', 'BITCOIN_ORIGIN_EXACT_AMOUNT_REQUIRED', /depends on your own Bitcoin wallet/],
    ['EN', 'bridge all my BTC to Arbitrum', 'BITCOIN_ORIGIN_EXACT_AMOUNT_REQUIRED', /choose it in FloFi's Bridge from Bitcoin/],
    ['EN', 'convert max BTC to SOL on Solana', 'BITCOIN_ORIGIN_EXACT_AMOUNT_REQUIRED', /exact amount/],
    ['PT', 'converta 50% do meu BTC em SOL na Solana', 'BITCOIN_ORIGIN_EXACT_AMOUNT_REQUIRED', /depende da sua própria carteira Bitcoin/],
    ['EN', 'convert 0.01 BTC to USDT on Base', 'BITCOIN_BRIDGE_ROUTE_UNSUPPORTED', /From Bitcoin, FloFi delivers ETH or USDC on Base/],
    ['EN', 'convert 0.01 BTC to USDC', 'BITCOIN_ORIGIN_NETWORK_REQUIRED', /Which network should receive the USDC: Ethereum, Base, Arbitrum One or Solana\?/],
    ['EN', 'convert 0.01 BTC', 'BITCOIN_ORIGIN_DESTINATION_REQUIRED', /Name the network and the asset to receive/],
    ['EN', 'convert 0.01 BTC to USDC on Base or Solana', 'BITCOIN_ORIGIN_DESTINATION_AMBIGUOUS', /one destination network/],
    ['EN', 'convert 1,000 BTC to USDC on Base', 'BITCOIN_AMOUNT_AMBIGUOUS', /without thousands separators/],
    ['EN', 'convert 0.000000001 BTC to USDC on Base', 'BITCOIN_TRANSFER_AMOUNT_INVALID', /at most 8 decimal places/],
    ['EN', `convert 0.01 BTC to USDC on Base to ${SOLANA}`, 'UNIVERSAL_RECIPIENT_INVALID', /not a valid Base address/],
    ['EN', 'convert 0.01 BTC to USDC on Base to bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq', 'UNIVERSAL_RECIPIENT_INVALID', /Nothing was prepared/],
  ] as const)('%s: "%s" is refused (%s), never guessed', async (language, text, code, message) => {
    const turn = await chat(language)(text);
    expect(turn).toMatchObject({ action: 'REPLY', outcome: code, command: null });
    expect(last(turn).text).toMatch(message);
  });

  it('leaves every other Bitcoin request to its own reader: a native BTC send, Buy Bitcoin, and a send to another network refused as before', async () => {
    const ADDRESS = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk';
    for (const text of [`Send 0.001 BTC to ${ADDRESS}`, `Envie 0,001 BTC para ${ADDRESS}`, `Send half my BTC to ${ADDRESS}`, 'Convert 0.5 SOL to BTC and send it to my Bitcoin wallet.',
      'Buy Bitcoin with 10 USDC on Base']) expect(bitcoinOriginChannelTurn(text), text).toBeNull();
    expect((await chat('EN')(`Send 0.001 BTC to ${ADDRESS}`)).command).toMatchObject({ type: 'ADD_RH_TRANSFER', input: { network: 'Bitcoin' } });
  });
});

describe('a Bitcoin-origin run in the channel status', () => {
  const receipt = (patch: Record<string, unknown> = {}) => ({ provider: 'relay' as const, orderId: '0x' + 'd'.repeat(64), status: 'CONFIRMATIONS_PENDING', verdict: 'PENDING',
    destination: { network: 'base', name: 'Base', chainId: 'eip155:8453' }, recipient: EVM, amountSats: '1000000',
    output: { symbol: 'USDC', decimals: 6, address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' }, expectedOutput: '990000000', minimumOutput: '980100000',
    fees: { bitcoinNetworkFeeSats: '420', totalDebitSats: '1000420', provider: [] }, source: { txid: 'e'.repeat(64), confirmations: 2, final: false, blockHeight: 900_000,
      explorerUrl: 'https://mempool.space/tx/' + 'e'.repeat(64) }, delivery: null, refund: null, ...patch });
  const line = (status: string, patch: Record<string, unknown> = {}, facts: Record<string, unknown> = {}) => ({ status, reconciled: false, terminal: false, errorCode: null,
    evidenceEnvironment: null, evidenceOutcome: null, evidenceBundleHash: null, bitcoinBridge: receipt({ status, ...patch }), ...facts });

  it('says the deposit\'s confirmations, the verified delivery with its actual amount, and Relay\'s order, in EN and PT', () => {
    const confirming = channelCopy('EN').run(line('CONFIRMATIONS_PENDING'));
    expect(confirming).toMatch(/^Bitcoin deposit confirming \(final after 6 confirmations\)\./);
    expect(confirming).toContain(`Bitcoin deposit eeeeeeee…eeeeee · 2 confirmations https://mempool.space/tx/${'e'.repeat(64)}`);
    expect(confirming).toContain('Relay order 0xdddd…dddd');
    expect(channelCopy('PT').run(line('CONFIRMATIONS_PENDING'))).toMatch(/^Depósito de Bitcoin em confirmação \(definitivo após 6 confirmações\)\./);
    const done = channelCopy('EN').run(line('RECONCILED', { verdict: 'RECONCILED', delivery: { transactionHash: '0x' + 'f'.repeat(64), amount: '991234567', recipient: EVM, final: true,
      orderBound: true, blockHeight: 1, explorerUrl: 'https://basescan.org/tx/0x' + 'f'.repeat(64) } }, { reconciled: true, terminal: true }));
    expect(done).toMatch(/^Conversion completed and reconciled ✅/);
    expect(done).toContain('Verified delivery: 991.234567 USDC on Base · 0xffff…ffff');
    // A hash the channel shortens never carries a broken explorer link.
    expect(done).not.toContain('basescan.org');
  });

  it('never says completed before reconciliation, nor refunded before the refund is verified', () => {
    expect(channelCopy('EN').run(line('RECONCILED', { verdict: 'RECONCILED' }))).not.toMatch(/completed/i);
    const reported = channelCopy('EN').run(line('REFUNDED', { verdict: 'REFUNDED' }, { terminal: false }));
    expect(reported).toMatch(/Relay reported a refund that FloFi has not verified on the Bitcoin network yet/);
    const refunded = channelCopy('PT').run(line('REFUNDED', { verdict: 'REFUNDED', refund: { txid: 'c'.repeat(64), amountSats: '998000', confirmations: 6, final: true, orderBound: true,
      explorerUrl: 'https://mempool.space/tx/' + 'c'.repeat(64) } }, { terminal: true, refundVerified: true }));
    expect(refunded).toMatch(/^Reembolsado: a FloFi verificou o reembolso na rede Bitcoin\./);
    expect(refunded).toContain('Reembolso cccccccc…cccccc · 0.00998 BTC');
  });
});
