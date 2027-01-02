// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MAINNET-EXEC-002 (owner request: the chat Review was too long): the visible Review is one short block per step — network and
 * provider, Sends, Receives ≈, Minimum, Network fee, Destination — plus permissions and material warnings; exact values, every fee line, FloFi's
 * fee, the quote expiry, limits and evidence caveats are not on the card (V2 UX cleanup 001: no Technical details in the public UI). Amounts
 * shorten in the safe direction.
 */
import { JUPITER_PERPS_MATERIAL_DETAILS } from '../domain/jupiter-perps-presentation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConversationReview } from '../domain/conversation-lifecycle';
import { ConversationReviewCard, MATERIAL_STEP_DETAILS, compactNetworkFee, shortAmount, type CompactReviewStep } from './conversation-cards';
import { ProviderMark } from './brand-icon';

// BUILD-FLOFI-UNIFIED-COPILOT-001: the signed-in account's saved recipients, from the (mocked) in-memory store; the address matching is the real one.
const saved = vi.hoisted(() => ({ state: { status: 'IDLE', recipients: [] as unknown[], code: null as string | null } }));
vi.mock('../state/saved-recipients-store', async importOriginal => ({ ...await importOriginal<typeof import('../state/saved-recipients-store')>(),
  useSavedRecipients: () => saved.state, loadSavedRecipients: vi.fn(async () => saved.state) }));
afterEach(() => { saved.state = { status: 'IDLE', recipients: [], code: null }; });

const step = (patch: Partial<ConversationReview['steps'][number]> = {}): ConversationReview['steps'][number] => ({
  number: 1, action: 'Swap', input: '2 USDC', pair: 'USDC → ETH', networks: 'Arbitrum One', provider: 'Uniswap', result: '0.001023456789123456 ETH',
  resultLabel: 'Quoted output', minimum: '0.001018339505177839 ETH', slippage: '0.50%', priceImpact: '0.01%', details: [], destination: null, ...patch });
const review = (patch: Partial<ConversationReview> = {}): ConversationReview => ({
  status: 'ready', label: 'Ready', message: 'Ready', canConfirm: true, steps: [step()],
  fees: [{ label: 'Estimated network fee', value: '0.000001234567891234 ETH', treatment: 'ADDITIONAL' },
    { label: 'Maximum network fee', value: '0.000004000000000001 ETH', note: 'Fee ceiling, not an additional charge.', treatment: 'CEILING' },
    { label: 'Route fee total', value: '0.002 USDC', note: 'Included in the quoted output; network fees are separate.', treatment: 'INCLUDED' }],
  limits: [{ label: 'Max slippage', value: '0.50%' }], warnings: [
    { severity: 'attention', message: 'Destination delivery is quoted. The simulation checks the source transactions; delivery and refunds are not simulated.', technical: true },
    { severity: 'attention', message: 'Funds go to an address other than the signing wallet. Confirm it belongs to the intended recipient.' }],
  // The real value shape (`reviewApprovalValue`): the value already names its token.
  approvals: [{ symbol: 'USDC', value: 'Exactly 2 USDC', spender: 'Uniswap', network: 'Arbitrum One' }], walletRequests: [], providerSteps: [],
  account: '0x4b212af0a923256961487ae72499ca79f920b3ce', network: 'Arbitrum One', expiresAt: Date.UTC(2026, 10, 13, 4, 0), unknown: [], simulationProblem: null,
  sequence: null, totals: { additional: ['0.000001234567891234 ETH'], ceilings: ['0.000004000000000001 ETH'], excludes: [] },
  flofiFee: { value: 'Not charged', note: 'FloFi\'s 0.1% fee per completed workflow is not collected on-chain, and this route records no fee obligation yet.', recorded: false },
  ...patch });
const visible = (html: string) => html.replace(/<details\b[\s\S]*?<\/details>/gi, '');

describe('BUILD-FLOFI-MAINNET-EXEC-002 compact chat Review', () => {
  it('shortens a minimum and a receipt down, what is sent or paid up, and keeps other text unchanged', () => {
    expect(shortAmount('0.001018339505177839 ETH', 'down')).toBe('0.00101833 ETH');
    expect(shortAmount('0.000004000000000001 ETH', 'up')).toBe('0.00000400001 ETH');
    expect(shortAmount('2 USDC', 'up')).toBe('2 USDC');
    expect(shortAmount('Send 1 USDC to your wallet', 'down')).toBe('Send 1 USDC to your wallet');
    expect(compactNetworkFee(review().fees)).toEqual({ estimate: '0.00000123457 ETH', maximum: '0.00000400001 ETH', unreadable: false });
  });
  it('a swap: one heading line and short figures visible, its limits among them; long notes and caveats are not on the card', () => {
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review(), language: 'EN' }));
    const top = visible(html);
    expect(top).toContain('<strong>1. Swap · Arbitrum One · Uniswap</strong>');
    expect(top).toMatch(/<dt>Sends<\/dt><dd title="2 USDC">2 USDC<\/dd>/);
    expect(top).toMatch(/<dt>Receives<\/dt><dd title="0.001023456789123456 ETH">≈ 0.00102345 ETH<\/dd>/);
    expect(top).toMatch(/<dt>Minimum<\/dt><dd title="0.001018339505177839 ETH">0.00101833 ETH<\/dd>/);
    expect(top).toContain('<dt>Network fee</dt><dd>≈ 0.00000123457 ETH · at most 0.00000400001 ETH</dd>');
    // Material: the permission and a recipient warning stay visible; the evidence caveat and the long notes do not.
    expect(top).toContain('<dt>Permission</dt><dd>Exactly 2 USDC → Uniswap</dd>');
    expect(top).toContain('Funds go to an address other than the signing wallet');
    for (const moved of ['Destination delivery is quoted', 'FloFi fee', 'Quote expiry', 'Estimates from this simulation', 'Fee ceiling'])
      expect(top, moved).not.toContain(moved);
    // BUILD-FLOFI-HARDENING-002 (P04): what bounds the operation, one short row each and once.
    expect(top.match(/<dt>Max slippage<\/dt><dd>0\.50%<\/dd>/g)).toHaveLength(1); expect(top).toContain('<dt>Route fee total</dt><dd title="0.002 USDC">0.002 USDC, included</dd>'); expect(top).toMatch(/<dt>Valid until<\/dt><dd><time dateTime="2026-11-13T04:00:00\.000Z">\d{2}:\d{2} [AP]M<\/time><\/dd>/);
    // The owner had Technical details removed from this card: nothing is folded away in it.
    for (const gone of ['<details', 'Technical details', 'Quote expiry', 'Expected receipt', 'Total additional payable costs', 'Estimates from this simulation']) expect(html, gone).not.toContain(gone);
  });
  it('says no limit the simulation did not give, never twice, and in Portuguese too', () => {
    const none = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [step({ action: 'Send', slippage: null, minimum: null })], fees: [], approvals: [], expiresAt: null }), language: 'EN' }));
    for (const row of ['Max slippage', 'Valid until', 'included']) expect(none, row).not.toContain(row);
    const own = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [step({ details: [{ label: JUPITER_PERPS_MATERIAL_DETAILS.find(label => /slippage/i.test(label))!, value: '0.50%' }] })] }), language: 'EN' })); expect(own.match(/slippage/gi)).toHaveLength(own.match(/data-detail="[^"]*slippage[^"]*"/gi)!.length * 2);
    const pt = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review(), language: 'PT' })); for (const row of ['Desvio máximo', 'Válido até', 'Total das taxas da rota', 'incluída']) expect(pt, row).toContain(row);
  });
  it('labels the simulated contribution separately from both maxima', () => {
    const input = '0.001 SOL + 1 USDC';
    const pool = step({ action: 'Add liquidity', input, result: '0.001 SOL + 0.0955 USDC', resultLabel: 'Expected pool contribution',
      minimum: null, details: [{ label: 'Maximum inputs', value: input }] });
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [pool] }), language: 'EN' }));
    expect(html).toContain('Maximum inputs'); expect(html).toContain('Expected pool contribution');
    expect(html).toContain('0.0955 USDC'); expect(html).not.toContain('<dt>Sends</dt>');
  });
  it('a bridge shows its destination in full (review round 2: a shortened address invites look-alike mistakes)', () => {
    const solana = '8xYk2PvDDaGkR9ZnAwzXeVGkXzW1sTdQfWw3mVdKk2P1';
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [step({ action: 'Bridge', networks: 'Arbitrum One → Solana',
      provider: 'Relay', input: '0.0005 WETH', result: '1.9 USDC', minimum: '1.881 USDC', destination: solana })], approvals: [] }), language: 'EN' }));
    expect(visible(html)).toContain('<strong>1. Bridge · Arbitrum One → Solana · Relay</strong>');
    // Not one of the wallets the card knows: the address alone, wrapping allowed.
    expect(visible(html)).toContain(`<div data-wrap="true"><dt>Destination</dt><dd><code>${solana}</code></dd></div>`);
    expect(visible(html)).not.toContain('…k2P1');
  });
  it('tags the destination "Your wallet" when it is the signing wallet or the step says it is one of the owner\'s wallets', () => {
    const owner = '0x4b212af0a923256961487ae72499ca79f920b3ce', solana = '8xYk2PvDDaGkR9ZnAwzXeVGkXzW1sTdQfWw3mVdKk2P1', checksummed = '0x4B212aF0A923256961487ae72499CA79F920b3Ce';
    const signing = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [step({ action: 'Bridge', destination: checksummed })] }), language: 'EN' }));
    expect(visible(signing)).toContain(`<div data-wrap="true" data-destination-owned="true"><dt>Destination</dt><dd><code>${checksummed}</code><span class="conversation-review-owned"> · Your wallet</span></dd></div>`);
    const told: CompactReviewStep = { ...step({ action: 'Bridge', destination: solana }), destinationOwned: true };
    const owned = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [told] }), language: 'PT' }));
    expect(visible(owned)).toContain(`<code>${solana}</code><span class="conversation-review-owned"> · Sua carteira</span>`);
    // An explicit "not the owner's" wins over a match with the signing wallet.
    const notOwned: CompactReviewStep = { ...step({ action: 'Bridge', destination: owner }), destinationOwned: false };
    expect(visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [notOwned] }), language: 'EN' })))).not.toContain('Your wallet');
  });
  it('BUILD-FLOFI-UNIFIED-COPILOT-001: tags the destination with the account\'s saved name only on an exact canonical match, display only', () => {
    const evm = '0x52908400098527886e0f7030069857d2e4169ee7', checksummed = '0x52908400098527886E0F7030069857D2E4169EE7', sol = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq';
    const at = '2026-11-15T12:00:00.000Z';
    saved.state = { status: 'READY', code: null, recipients: [
      { id: 'rcp_' + 'a'.repeat(26), label: 'Carteira da empresa', address: evm, ecosystem: 'EVM', createdAt: at, updatedAt: at, status: 'EXTERNAL' },
      { id: 'rcp_' + 'b'.repeat(26), label: 'Minha Solana', address: sol, ecosystem: 'SOLANA', createdAt: at, updatedAt: at, status: 'ACCOUNT_WALLET' }] };
    const card = (destination: string, patch: Partial<CompactReviewStep> = {}) => renderToStaticMarkup(createElement(ConversationReviewCard,
      { review: review({ steps: [{ ...step({ action: 'Bridge', destination }), ...patch }] }), language: 'EN' }));
    const tag = (label: string) => `<span class="conversation-review-saved" data-saved-recipient="true" title="Your saved name for this address. It is not proof of who controls it."> · ${label}</span>`;
    // The bound address stays exactly as bound (here its EIP-55 spelling) and in full; the name follows it, and it is not "your wallet".
    const named = card(checksummed);
    expect(visible(named)).toContain(`<div data-wrap="true"><dt>Destination</dt><dd><code>${checksummed}</code>${tag('Carteira da empresa')}</dd></div>`);
    expect(visible(named)).not.toContain('Your wallet');
    expect(visible(named)).toContain('Funds go to an address other than the signing wallet. Confirm it belongs to the intended recipient.');
    expect(visible(card(sol))).toContain(`<code>${sol}</code>${tag('Minha Solana')}`);
    // One character off, another case of a Solana address or no saved list: no name at all.
    expect(visible(card(evm.slice(0, -1) + '8'))).not.toContain('conversation-review-saved');
    expect(visible(card(sol.toLowerCase()))).not.toContain('conversation-review-saved');
    // Owned (by the step's own binding) and saved: both tags, the ownership one from the Review, never from the name.
    expect(visible(card(sol, { destinationOwned: true }))).toContain(`<span class="conversation-review-owned"> · Your wallet</span>${tag('Minha Solana')}`);
    saved.state = { status: 'IDLE', recipients: [], code: null };
    expect(visible(card(checksummed))).toContain(`<dd><code>${checksummed}</code></dd>`);
  });
  it('BTC-NATIVE-001: a Buy Bitcoin destination shows the account\'s saved Bitcoin name (Bech32 in any case, Base58Check exactly), display only', () => {
    const bech32 = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', legacy = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', at = '2026-11-30T12:00:00.000Z';
    saved.state = { status: 'READY', code: null, recipients: [
      { id: 'rcp_' + 'c'.repeat(26), label: 'Cofre frio', address: bech32, ecosystem: 'BITCOIN', createdAt: at, updatedAt: at, status: 'EXTERNAL' },
      { id: 'rcp_' + 'd'.repeat(26), label: 'Ana BTC', address: legacy, ecosystem: 'BITCOIN', createdAt: at, updatedAt: at, status: 'EXTERNAL' }] };
    const card = (destination: string) => visible(renderToStaticMarkup(createElement(ConversationReviewCard,
      { review: review({ steps: [step({ action: 'Buy Bitcoin', networks: 'Base → Bitcoin', provider: 'Relay', input: '50 USDC', result: '0.0005 BTC', destination })] }), language: 'EN' })));
    const tag = (label: string) => `<span class="conversation-review-saved" data-saved-recipient="true" title="Your saved name for this address. It is not proof of who controls it."> · ${label}</span>`;
    // The bound address is shown exactly as bound (here all upper case) and in full; the saved name follows it.
    expect(card(bech32.toUpperCase())).toContain(`<code>${bech32.toUpperCase()}</code>${tag('Cofre frio')}`);
    expect(card(bech32)).toContain(`<code>${bech32}</code>${tag('Cofre frio')}`);
    expect(card(legacy)).toContain(`<code>${legacy}</code>${tag('Ana BTC')}`);
    // Another case of a Base58Check address, or one character off, is another address: no name, and never "your wallet".
    expect(card(legacy.toLowerCase())).not.toContain('conversation-review-saved');
    expect(card(bech32.slice(0, -1) + '5')).not.toContain('conversation-review-saved');
    expect(card(bech32)).not.toContain('Your wallet');
  });
  it('reads in Portuguese', () => {
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review(), language: 'PT' }));
    for (const label of ['<dt>Envia</dt>', '<dt>Recebe</dt>', '<dt>Mínimo</dt>', '<dt>Taxa de rede</dt>', '<dt>Permissão</dt>', 'no máximo'])
      expect(html, label).toContain(label);
    expect(html).not.toContain('Detalhes técnicos');
    expect(html).toContain('aria-label="Revisão do fluxo"');
  });
  it('a sequence keeps one item per action with its state and funding; only the current step has figures', () => {
    const sequence = { total: 2, current: 1, finished: false, issue: null, awaitingDelivery: false, steps: [
      { number: 1, action: 'Swap', amount: '2 USDC', detail: null, network: 'Arbitrum One', state: 'CURRENT', delivered: null, funding: null },
      { number: 2, action: 'Bridge', amount: '0.001 WETH', detail: null, network: 'Arbitrum One → Solana', state: 'NEXT', delivered: null,
        funding: { from: 1, bound: null, cap: '0.001 WETH' } }] } as unknown as ConversationReview['sequence'];
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ sequence }), language: 'EN' }));
    expect(html.match(/data-sequence-state=/g)).toHaveLength(2);
    expect(html).toContain('Uses up to 0.001 WETH from step 1');
    const lower = { ...sequence!, steps: sequence!.steps.map(step => step.funding ? { ...step, funding: { from: 1, bound: '0.0006 WETH', cap: '0.001 WETH', reduced: true as const } } : step) };
    expect(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ sequence: lower }), language: 'EN' }))).toContain('You asked for 0.001 WETH. Step 1 left 0.0006 WETH, so this step uses 0.0006 WETH.');
    expect(html).toContain('2 separate wallet transactions. If a step fails or you stop, the steps already done are not undone.');
    expect(visible(html).match(/conversation-review-compact"/g)).toHaveLength(1);
  });
  it('keeps every warning that is not an evidence caveat visible, info included; evidence caveats are not on the card', () => {
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ warnings: [
      { severity: 'info', message: 'The route pays the provider in ETH.' },
      { severity: 'blocking', message: 'Liquidity is not available for this amount.' },
      { severity: 'info', message: 'Delivery is quoted, not simulated.', technical: true }] }), language: 'EN' }));
    expect(visible(html)).toContain('<li data-severity="info">The route pays the provider in ETH.</li>');
    expect(visible(html)).toContain('<li data-severity="blocking">Liquidity is not available for this amount.</li>');
    expect(visible(html)).not.toContain('Delivery is quoted, not simulated.');
  });
  it('a perpetual close sends nothing from the wallet: its input reads as the position it closes, in both languages', () => {
    const close = review({ steps: [step({ action: 'Close Short', input: 'Full position', resultLabel: 'Expected output', result: '39.2 USDC', minimum: '38.4 USDC' })] });
    const en = visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: close, language: 'EN' })));
    expect(en).toContain('<dt>Closes</dt>'); expect(en).not.toContain('<dt>Sends</dt>');
    const pt = visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: close, language: 'PT' })));
    expect(pt).toContain('<dt>Fecha</dt>'); expect(pt).toContain('Posição inteira');
    expect(visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review(), language: 'EN' })))).toContain('<dt>Sends</dt>');
  });
  it('keeps the material step details visible (health factor, step status, funding, bound amount, token mint); other details are not on the card', () => {
    // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the list also keeps a perpetual position's terms and protocol fees visible (its own labels, added after these).
    expect(MATERIAL_STEP_DETAILS.slice(0, 6)).toEqual(['Health factor after', 'Step status', 'Funded by', 'Bound amount', 'Token mint', 'Signatures']);
    expect(MATERIAL_STEP_DETAILS.slice(6, 6 + JUPITER_PERPS_MATERIAL_DETAILS.length)).toEqual(JUPITER_PERPS_MATERIAL_DETAILS);
    // V2 UX cleanup 001 (owner decision): what leaves the wallet, a spend ceiling and the risk after the step stay visible too.
    expect(MATERIAL_STEP_DETAILS.slice(6 + JUPITER_PERPS_MATERIAL_DETAILS.length)).toEqual(['Budget', 'Total from your wallet', 'Spends at most', 'LTV after',
      'Liquidation LTV', 'Debt ratio after', 'Liquidation threshold', 'FloFi limit (half of the liquidation limit)', 'Jupiter minimum before network fee', 'Transfer and FloFi fee', 'Price impact', 'Maximum inputs']);
    const budget = visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [step({ details: [
      { label: 'Budget', value: '2.016000000000000001 USDC', amount: 'up' as const }, { label: 'Operation amount', value: '2 USDC', amount: 'down' as const }] })] }), language: 'EN' })));
    expect(budget).toContain('<div data-wrap="true" data-detail="Budget"><dt>Budget</dt><dd title="2.016000000000000001 USDC">2.01601 USDC</dd></div>');
    expect(budget).not.toContain('Operation amount');
    const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const details = [{ label: 'Health factor after', value: '2.41' }, { label: 'Step status', value: 'Already completed' }, { label: 'Funded by', value: '100% of the swap’s reconciled output' },
      { label: 'Bound amount', value: '0.001 WETH' }, { label: 'Token mint', value: mint }, { label: 'Route pools', value: 'USDC/WETH 0.05%' }, { label: 'Tick range', value: '-120–120' }];
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [step({ details })] }), language: 'EN' }));
    const top = visible(html);
    expect(top).toContain('<div data-wrap="true" data-detail="Health factor after"><dt>Health factor after</dt><dd>2.41</dd></div>');
    expect(top).toContain('<dt>Step status</dt><dd>Already completed</dd>');
    expect(top).toContain('<dt>Funded by</dt><dd>100% of the swap’s reconciled output</dd>');
    expect(top).toContain('<dt>Bound amount</dt><dd>0.001 WETH</dd>');
    expect(top).toContain(`<dt>Token mint</dt><dd><code>${mint}</code></dd>`);
    for (const gone of ['Route pools', 'Tick range']) expect(html, gone).not.toContain(gone);
    const pt = visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [step({ details })] }), language: 'PT' })));
    for (const label of ['<dt>Fator de saúde após</dt>', '<dt>Estado da etapa</dt><dd>Já concluída</dd>', '<dt>Financiada por</dt><dd>100% do resultado reconciliado do swap</dd>',
      '<dt>Valor vinculado</dt>', '<dt>Mint do token</dt>']) expect(pt, label).toContain(label);
  });
  it('a multi-step Review (not a sequence) shows its network fee once, after the steps; a single step keeps it in its block', () => {
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [step(), step({ number: 2, action: 'Bridge', input: '0.001 WETH',
      networks: 'Arbitrum One → Base', provider: 'Across', result: '0.00099 WETH', minimum: '0.00098 WETH' })] }), language: 'EN' }));
    const top = visible(html);
    expect(top.match(/<dt>Network fee<\/dt>/g)).toHaveLength(1);
    expect(top).toContain('<dl class="conversation-review-compact conversation-review-extra"><div data-shared-fee="true"><dt>Network fee</dt><dd>≈ 0.00000123457 ETH · at most 0.00000400001 ETH</dd></div>');
    expect(top.indexOf('data-shared-fee')).toBeGreaterThan(top.lastIndexOf('</ol>'));
    const single = visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review(), language: 'EN' })));
    expect(single.match(/<dt>Network fee<\/dt>/g)).toHaveLength(1);
    expect(single).not.toContain('data-shared-fee');
  });
  it('an unreadable network-fee amount shows each network-fee line exactly, never a sum that leaves it out', () => {
    const fees = [{ label: 'Estimated network fee', value: '0.000001 ETH', treatment: 'ADDITIONAL' as const },
      { label: 'Maximum network fee', value: 'about 4 gwei per unit', treatment: 'CEILING' as const }];
    expect(compactNetworkFee(fees)).toEqual({ estimate: '0.000001 ETH', maximum: null, unreadable: true });
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ fees }), language: 'EN' }));
    expect(visible(html)).toContain('<dt>Network fee</dt><dd>≈ 0.000001 ETH · at most about 4 gwei per unit</dd>');
    expect(visible(html)).not.toContain('Technical details');
    const pt = visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ fees }), language: 'PT' })));
    expect(pt).toContain('no máximo about 4 gwei per unit');
    expect(pt).not.toContain('detalhes técnicos');
  });
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion, intentional): one concise line, "FloFi fee (0.80%)" / "Taxa FloFi (0,80%)" and its
  // amount, without explanatory text; while collection is off the same line ends with "not charged".
  it('shows FloFi\'s fee as one concise line; "not charged" only while collection is off', () => {
    const flofiFee = { value: '0.002000000000000001 USDC', note: '', recorded: true, charged: false };
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ flofiFee }), language: 'EN' }));
    // While collection is off the visible summary keeps its layout (V2 UX cleanup 001: the cost summary under Technical details is gone).
    expect(visible(html)).not.toContain('data-flofi-fee');
    const charged = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ flofiFee: { ...flofiFee, charged: true } }), language: 'PT' }));
    expect(visible(charged)).toContain('<div data-flofi-fee="charged"><dt>Taxa FloFi (0,80%)</dt>');
    expect(visible(charged)).not.toContain('não cobrada');
  });
  it('a permission names its token once: the value\'s own symbol is not repeated; a value without it gets the symbol', () => {
    const top = visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review(), language: 'EN' })));
    expect(top).toContain('<dt>Permission</dt><dd>Exactly 2 USDC → Uniswap</dd>');
    expect(top).not.toContain('USDC USDC');
    const unlimited = visible(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ approvals: [
      { symbol: 'WETH', value: 'Unlimited approval', spender: 'Across', network: 'Arbitrum One' }] }), language: 'EN' })));
    expect(unlimited).toContain('<dt>Permission</dt><dd>Unlimited approval WETH → Across</dd>');
  });
});

/** MASTER-003 P10: the mark beside each structured action: an approved local file, a named integration's monogram, or the action's own icon. Never a guess and never a remote image. */
describe('MASTER-003 P10: protocol and router marks', () => {
  const mark = (provider: string | null | undefined, action = 'Swap') => renderToStaticMarkup(createElement(ProviderMark, { provider, action }));
  it('shows the approved local logo of the provider the step states, in any of its names', () => {
    for (const [name, src] of [['Uniswap', '/brand/crypto/tokens/uni.svg'], ['Uniswap V3', '/brand/crypto/tokens/uni.svg'], ['Uniswap v3', '/brand/crypto/tokens/uni.svg'], ['Jupiter', '/brand/site/protocol-jupiter.svg'],
      ['Jupiter Lend', '/brand/site/protocol-jupiter.svg'], ['Jupiter Perps', '/brand/site/protocol-jupiter.svg'], ['Aave V3', '/brand/site/protocol-aave.svg'], ['Orca Whirlpools', '/brand/site/protocol-orca.png'],
      ['Relay', '/brand/site/protocol-relay.svg'], ['Across', '/brand/site/protocol-across.svg'], ['Mayan', '/brand/site/protocol-mayan.svg'], ['Kamino Lend', '/brand/site/protocol-kamino.svg'],
      ['LI.FI · Across', '/brand/site/protocol-lifi.svg'], ['LayerZero', '/brand/site/protocol-layerzero.svg'], ['CoW Protocol', '/brand/site/protocol-cow.svg']] as const) {
      expect(mark(name), name).toContain(`src="${src}"`);
      expect(existsSync(new URL(`../../public${src}`, import.meta.url)), src).toBe(true);
    }
    // A mark its owner draws in one light colour keeps a dark ground, so it reads in both themes.
    for (const name of ['Aave V3', 'Across', 'Mayan', 'Kamino Lend', 'LI.FI', 'LayerZero', 'CoW Protocol']) expect(mark(name), name).toContain('data-ground="dark"');
    for (const name of ['Uniswap', 'Jupiter', 'Orca', 'Relay']) expect(mark(name), name).not.toContain('data-ground');
  });
  it('names an integration without a file by its own monogram, and gives one integration the same mark in every one of its names', () => {
    const html = mark('0x'); expect(html).toContain('>0X</span>'); expect(html).not.toContain('<img');
    expect(mark('LI.FI', 'Bridge')).toBe(mark('LI.FI · Across', 'Bridge'));
  });
  it('shows the action itself while no provider is known: a route not selected yet, a wallet send, an id it does not know', () => {
    const generic = mark(null, 'Bridge');
    expect(generic).toContain('data-provider="none"'); expect(generic).toContain('<svg'); expect(generic).not.toContain('<img');
    for (const name of ['', undefined, 'Universal Router', 'Cross-chain Router', 'Router', 'Provider not specified', 'evm.someone-new', 'Send via Uniswap']) expect(mark(name, 'Bridge'), String(name)).toBe(generic);
    expect(mark('Wallet send', 'Send')).toContain('data-provider="none"'); expect(mark('Wallet send', 'Send')).not.toBe(generic);
  });
  it('is decorative and local: the name is always the text beside it, and no source leaves FloFi', () => {
    for (const name of ['Uniswap V3', 'Aave V3', 'Relay', null]) {
      const html = mark(name);
      expect(html).toMatch(/<span class="provider-mark"[^>]* aria-hidden="true">.+<\/span>$/); expect(html).not.toMatch(/https?:\/\/|alt="[^"]/);
    }
  });
  it('stands beside each step of the Review the chat presents, from the reviewed route itself; a later Review shows its own', () => {
    const shown = (provider: string | null) => renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ steps: [step({ action: 'Bridge', networks: 'Base → Solana', provider })] }), language: 'EN' }));
    expect(shown('Relay')).toMatch(/<div class="conversation-review-head"><span class="provider-mark" data-provider="Relay"[^>]*><img [^>]*src="\/brand\/site\/protocol-relay\.svg"[^>]*><\/span><strong>1\. Bridge · Base → Solana · Relay<\/strong><\/div>/);
    expect(shown('Mayan')).toContain('data-provider="Mayan"'); expect(shown(null)).toContain('data-provider="none"');
    // A step-by-step workflow: every step has its mark; one not reviewed yet names its own protocol, and a bridge no route until its own Review.
    const sequence = { total: 3, current: 1, finished: false, issue: null, awaitingDelivery: false, steps: [
      { number: 1, action: 'Swap', amount: '2 USDC', detail: 'USDC → ETH', network: 'Base', provider: 'Uniswap', state: 'CURRENT', funding: null, delivered: null },
      { number: 2, action: 'Supply', amount: '1 USDC', detail: null, network: 'Base', provider: 'Aave V3', state: 'NEXT', funding: null, delivered: null },
      { number: 3, action: 'Bridge', amount: '1 USDC', detail: 'USDC → USDC', network: 'Base → Solana', provider: 'Universal Router', state: 'NEXT', funding: null, delivered: null }] } as const;
    const html = renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ sequence }), language: 'EN' }));
    expect([...html.matchAll(/data-provider="([^"]*)"/g)].map(match => match[1])).toEqual(['Uniswap', 'Aave', 'none']);
    expect(html).toContain('<strong>2. Supply · Base · Aave V3</strong>'); expect(html).toContain('<strong>3. Bridge · Base → Solana</strong>');
    // A Review kept before steps named their protocol reads as it did.
    const kept = { ...sequence, steps: sequence.steps.map(({ provider: _provider, ...rest }) => { void _provider; return rest; }) };
    expect(renderToStaticMarkup(createElement(ConversationReviewCard, { review: review({ sequence: kept }), language: 'EN' }))).toContain('<strong>2. Supply · Base</strong>');
  });
});
