// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { simulateJupiterPerps, type JupiterPerpsPositionView, type JupiterPerpsReview } from '@defi-workflow-engine/reference-compiler';
import { isJupiterPerpsNode } from '@defi-workflow-engine/workflow-contracts';
import { perpsReplay, perpsScenario, perpsWorkflow } from '../../../../packages/reference-compiler/test/jupiter-perps-replay';
import { MATERIAL_STEP_DETAILS } from '../components/conversation-cards';
import { portuguese } from '../i18n/pt';
import { translate } from '../i18n/translate';
import { commandIsValid, type Command } from './commands';
import { composerActions, composerSummary } from './composer-presentation';
import { cryptoReviewContext } from './crypto-action-picker';
import { editorReducer, initialEditor } from './editor';
import { floFiWalletBridgeIssue } from './flofi-wallet-bridge';
import { createJupiterPerpsWorkflowNode, isJupiterPerpsWorkflow, jupiterPerpsDetails, jupiterPerpsInputOf, type JupiterPerpsInput } from './jupiter-perps-authoring';
import { JUPITER_PERPS_LIQUIDATION_WARNING, JUPITER_PERPS_MATERIAL_DETAILS, jupiterPerpsPositionsAnswer, jupiterPerpsRefusal, jupiterPerpsReviewView, perpsLeverage,
  perpsUsdAmount } from './jupiter-perps-presentation';
import { selectOwnerRuntime, type OwnerRuntimeSignals } from './runtime-selection';
import { projectSimulation, type SimulationSource } from './simulation-presentation';
import { nodeFeeAction } from '../platform-fee/semantic-basis';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: authoring one Jupiter Perps step from the chat's command and saying its Review. The Reviews are built
 * from PUBLIC_READ_ONLY transcripts replayed offline (nothing reaches a network; nothing can be sent): they prove what the Review says about what
 * the protocol answered, not an executed mainnet trade.
 */
const context = cryptoReviewContext('Solana');
const OPEN: JupiterPerpsInput = { operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' };
const author = (input: JupiterPerpsInput, baseRevision = 0): Command => ({ type: 'AUTHOR_PERP', input, source: 'CHAT', baseRevision });
const review = async (id: string): Promise<{ review: JupiterPerpsReview; now: number }> => {
  const s = perpsScenario(id), r = perpsReplay(s.simulate);
  return { review: await simulateJupiterPerps({ workflow: perpsWorkflow(s.fields), owner: s.owner, rpc: r.rpc, http: r.http, now: s.now }), now: s.now };
};
const source = (record: object): SimulationSource => ({ kind: 'solana-perps', state: { busy: false, error: null, retired: false, availabilityKnown: true, available: true, record } }) as unknown as SimulationSource;
const row = (rows: readonly { label: string; value: string }[], label: string) => rows.find(item => item.label === label)?.value;

describe('authoring a perps step', () => {
  it('authors the workflow\'s one perps step from the chat command, with the owner\'s exact values', () => {
    const state = editorReducer(initialEditor(), author(OPEN), context);
    expect(state.error).toBeNull();
    const financial = state.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
    expect(financial).toHaveLength(1);
    expect(isJupiterPerpsNode(financial[0]!)).toBe(true);
    expect(isJupiterPerpsWorkflow(state.workflow)).toBe(true);
    expect(jupiterPerpsDetails(financial[0]!)).toMatchObject({ operation: 'open', market: 'SOL', marketLabel: 'SOL-PERP', side: 'long', collateral: '20', collateralSymbol: 'USDC',
      leverage: '2', slippage: '200', provider: 'Jupiter Perps', network: 'Solana' });
    expect(jupiterPerpsInputOf(financial[0]!)).toEqual(OPEN);
    // The same request again changes nothing (no second step, no silent increase authored twice).
    const again = editorReducer(state, author(OPEN, state.workflow.revision), context);
    expect(again.workflow).toBe(state.workflow);
  });
  it('replaces the perps step instead of adding a second one, and keeps its id', () => {
    const first = editorReducer(initialEditor(), author(OPEN), context);
    const close: JupiterPerpsInput = { operation: 'close', market: 'SOL', side: 'long', position: '8xqm1J9zQTW1gGm3ZcWUNqqnU1Tf2w3wB4zRj1Q7Yq5N', slippage: '200' };
    const second = editorReducer(first, author(close, first.workflow.revision), context);
    expect(second.error).toBeNull();
    const financial = second.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
    expect(financial).toHaveLength(1);
    expect(financial[0]!.nodeId).toBe(first.workflow.nodes.find(isJupiterPerpsNode)!.nodeId);
    expect(jupiterPerpsDetails(financial[0]!)).toMatchObject({ operation: 'close', position: close.position });
  });
  it('is never combined with another action, in either order', () => {
    const swap = editorReducer(initialEditor(), { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '100', slippage: '50', source: 'CHAT', baseRevision: 0 }, context);
    expect(swap.error).toBeNull();
    const refused = editorReducer(swap, author(OPEN, swap.workflow.revision), context);
    expect(refused.error).toMatch(/^JUPITER_PERPS_WORKFLOW_HAS_OTHER_STEPS/);
    expect(refused.workflow).toBe(swap.workflow);
    const perps = editorReducer(initialEditor(), author(OPEN), context);
    const added = editorReducer(perps, { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '100', slippage: '50', source: 'CHAT', baseRevision: perps.workflow.revision }, context);
    expect(added.error).toMatch(/^JUPITER_PERPS_WORKFLOW_HAS_OTHER_STEPS/);
    expect(added.workflow).toBe(perps.workflow);
    expect(jupiterPerpsRefusal('JUPITER_PERPS_WORKFLOW_HAS_OTHER_STEPS')).toMatch(/its own workflow/);
  });
  it('accepts only the closed command shape and refuses values the contract does not', () => {
    expect(commandIsValid(author(OPEN))).toBe(true);
    expect(commandIsValid(author({ ...OPEN, leverage: '2.555' }))).toBe(false);
    expect(commandIsValid(author({ ...OPEN, collateral: '-5' }))).toBe(false);
    expect(commandIsValid(author({ ...OPEN, slippage: '5000' }))).toBe(false);
    expect(commandIsValid(author({ ...OPEN, market: 'DOGE' } as unknown as JupiterPerpsInput))).toBe(false);
    expect(commandIsValid(author({ ...OPEN, takeProfit: '200' } as unknown as JupiterPerpsInput))).toBe(false);
    expect(() => createJupiterPerpsWorkflowNode('node-001', { ...OPEN, leverage: '0.5' })).toThrow('JUPITER_PERPS_LEVERAGE_INVALID');
  });
  it('is served by its own runtime, shows as a compact card, and carries no FloFi fee', () => {
    const { workflow } = editorReducer(initialEditor(), author(OPEN), context);
    const none = { recovered: false, workflow: null };
    const signals: OwnerRuntimeSignals = { recoveryShell: true, solanaTransfer: none, transfer: none, lending: none, uniswapLiquidity: none, router: none, solanaComposition: none,
      solanaLiquidity: none, jupiter: none, supply: { ...none, operation: null }, publicSwap: { recoveryOnly: false, workflow: null, continuedApproval: false }, baseReferenceServed: false };
    expect(selectOwnerRuntime(workflow, signals).kind).toBe('solana-perps');
    // A recovered perps run claims only the untouched draft, and never a workflow another runtime serves.
    expect(selectOwnerRuntime(initialEditor().workflow, { ...signals, solanaPerps: { recovered: true, workflow } }).kind).toBe('solana-perps');
    expect(selectOwnerRuntime(initialEditor().workflow, signals).kind).not.toBe('solana-perps');
    const node = composerActions(workflow)[0]!;
    expect(composerSummary(workflow, node, context)).toMatchObject({ action: 'Open Long', provider: 'Jupiter Perps', amount: '20 USDC', detail: 'SOL-PERP · 2x', risk: 'Liquidation risk' });
    // No FloFi fee applies to a perpetual: the workflow fee is never charged on leveraged notional (or on the collateral).
    expect(nodeFeeAction(node.actionType)).toBe('NOT_APPLICABLE');
    expect(floFiWalletBridgeIssue({ kind: 'solana-perps', signerIsFloFiWallet: true, groupedRun: false, executing: false, ecosystem: 'solana' })).toMatch(/can’t sign Jupiter Perps yet/);
    expect(floFiWalletBridgeIssue({ kind: 'solana-perps', signerIsFloFiWallet: false, groupedRun: false, executing: false, ecosystem: 'solana' })).toBeNull();
  });
});

describe('the Review of a perps step (protocol quotes replayed offline)', () => {
  it('an open shows the market and direction, input collateral, size, leverage, estimated prices, slippage and every fee', async () => {
    const { review: q, now } = await review('open-long-sol'), shown = jupiterPerpsReviewView(q), open = q.open!;
    expect(shown.action).toBe('Open Long');
    expect(shown.input).toBe(`${Number(open.input.amount) / 1e6} USDC`);
    expect(shown.result).toBeNull();
    expect(row(shown.details, 'Perp market')).toBe('SOL-PERP · Long · Solana Mainnet');
    expect(row(shown.details, 'Position size (estimated)')).toBe(`${perpsUsdAmount(open.sizeUsdDelta)} USD`);
    expect(row(shown.details, 'Leverage')).toBe(`${open.leverage}x`);
    expect(row(shown.details, 'Entry price (estimated)')).toBe(`${perpsUsdAmount(open.entryPriceUsd)} USD`);
    expect(row(shown.details, 'Liquidation price (estimated)')).toBe(`${perpsUsdAmount(open.liquidationPriceUsd)} USD`);
    expect(row(shown.details, 'Max slippage')).toBe(`${q.slippageBps / 100}%`);
    expect(row(shown.details, 'Protocol fees (open · price impact)')).toBe(`${perpsUsdAmount(open.openFeeUsd, 4)} USD · ${perpsUsdAmount(open.priceImpactFeeUsd, 4)} USD`);
    // The liquidation risk and the estimate note are always said; a long also says its collateral is converted in the same transaction.
    expect(shown.warnings.map(w => w.message)).toContain(JUPITER_PERPS_LIQUIDATION_WARNING);
    expect(shown.warnings.some(w => /estimates from Jupiter’s quote/.test(w.message))).toBe(true);
    expect(shown.warnings.some(w => /swaps your USDC/.test(w.message))).toBe(true);

    const view = projectSimulation(q.workflow as never, context, source({ provenance: 'PUBLIC_MAINNET', error: null, verdict: 'PENDING', review: q }), now + 1_000);
    // An open carries the liquidation disclosure (an attention item the owner reads before confirming); it never blocks the Review.
    expect(view.status).toBe('attention');
    expect(view.expiresAt).toBe(Date.parse(q.expiresAt));
    const step = view.steps[0]!;
    expect(step).toMatchObject({ action: 'Open Long', input: shown.input, result: null, provider: 'Jupiter Perps', resultLabel: 'Expected action' });
    // The compact Review keeps the position terms and the protocol fees visible; the rest stays under Technical details.
    const material = step.details.filter(line => MATERIAL_STEP_DETAILS.includes(line.label)).map(line => line.label);
    expect(material).toEqual(expect.arrayContaining(['Perp market', 'Position size (estimated)', 'Leverage', 'Entry price (estimated)', 'Liquidation price (estimated)', 'Max slippage',
      'Protocol fees (open · price impact)']));
    expect(material).not.toContain('Position account');
    expect(view.fees.map(fee => fee.label)).toEqual(['Estimated network fee', 'Maximum network fee and account rent']);
    expect(view.fees.every(fee => / SOL$/.test(fee.value))).toBe(true);
    // No FloFi fee line is added to a perps Review.
    expect(JSON.stringify(view.fees)).not.toMatch(/FloFi|0\.80?%/);
    expect(view.warnings.some(w => w.message === JUPITER_PERPS_LIQUIDATION_WARNING && w.severity === 'attention' && !w.technical)).toBe(true);
  });
  it('a short is collateralised by USDC: no conversion is claimed', async () => {
    const { review: q } = await review('open-short-btc'), shown = jupiterPerpsReviewView(q);
    expect(shown.action).toBe('Open Short');
    expect(row(shown.details, 'Perp market')).toBe('BTC-PERP · Short · Solana Mainnet');
    expect(shown.warnings.some(w => /swaps your USDC/.test(w.message))).toBe(false);
    expect(row(shown.details, 'Minimum collateral after conversion')).toBeUndefined();
  });
  it('an open on a market and side already held discloses the resulting position before authorization', async () => {
    const { review: q } = await review('open-short-btc'), open = q.open!;
    const merged: JupiterPerpsReview = { ...q, open: { ...open, existing: { sizeUsd: '50000000', collateralUsd: '25000000', entryPriceUsd: open.entryPriceUsd, openTime: 1_700_000_000 },
      resultingSizeUsd: String(50_000_000n + BigInt(open.sizeUsdDelta)), resultingCollateralUsd: String(25_000_000n + BigInt(open.collateralUsdDelta)), resultingLeverage: '2.4712' } };
    const shown = jupiterPerpsReviewView(merged);
    expect(row(shown.details, 'Existing position (size · collateral)')).toBe('50.00 USD · 25.00 USD');
    expect(row(shown.details, 'Position after (size · collateral · leverage)'))
      .toBe(`${perpsUsdAmount(merged.open!.resultingSizeUsd)} USD · ${perpsUsdAmount(merged.open!.resultingCollateralUsd)} USD · 2.47x`);
    expect(shown.warnings.find(w => /already hold a position/.test(w.message))).toMatchObject({ severity: 'attention' });
    expect(JUPITER_PERPS_MATERIAL_DETAILS).toEqual(expect.arrayContaining(['Existing position (size · collateral)', 'Position after (size · collateral · leverage)']));
    // Without an existing position nothing about a merge is said.
    expect(jupiterPerpsReviewView(q).warnings.some(w => /already hold a position/.test(w.message))).toBe(false);
  });
  it('a close shows the position, the size closed, estimated proceeds with their minimum, PnL and fees', async () => {
    const { review: q, now } = await review('close-short-sol'), shown = jupiterPerpsReviewView(q), close = q.close!;
    expect(shown.action).toBe('Close Short');
    expect(shown.input).toBeNull();
    expect(shown.result).toBe(`${Number(close.estimatedReceive) / 1e6} USDC`);
    expect(shown.minimum).toBe(`${Number(close.minimumReceive) / 1e6} USDC`);
    expect(row(shown.details, 'Size closed (full position)')).toBe(`${perpsUsdAmount(close.sizeUsd)} USD`);
    expect(row(shown.details, 'PnL after fees (estimated)')).toMatch(/^[+-]?[0-9]+\.[0-9]{2} USD$/);
    expect(row(shown.details, 'Protocol fees (close · price impact · borrow)')).toMatch(/USD · .* USD · .* USD$/);
    expect(row(shown.details, 'Position account')).toBe(q.position);
    expect(shown.warnings.some(w => /closes the whole position/.test(w.message))).toBe(true);
    const view = projectSimulation(q.workflow as never, context, source({ provenance: 'PUBLIC_MAINNET', error: null, verdict: 'PENDING', review: q }), now + 1_000);
    expect(view.status).toBe('ready');
    expect(view.steps[0]).toMatchObject({ action: 'Close Short', result: shown.result, minimum: shown.minimum, resultLabel: 'Expected output' });
  });
  it('never presents a closed-replay (MOCKED) run, an expired Review, or one of another workflow as a current Review', async () => {
    const { review: q, now } = await review('open-long-sol');
    const mocked = projectSimulation(q.workflow as never, context, source({ provenance: 'MOCKED', error: null, verdict: 'PENDING', review: q }), now + 1_000);
    expect(mocked.expiresAt).toBeNull();
    expect(mocked.steps[0]?.provider ?? null).toBeNull();
    expect(mocked.fees).toEqual([]);
    const expired = projectSimulation(q.workflow as never, context, source({ provenance: 'PUBLIC_MAINNET', error: null, verdict: 'PENDING', review: q }), Date.parse(q.expiresAt) + 1);
    expect(expired.message).toMatch(/expired/);
    expect(expired.fees).toEqual([]);
    const other = projectSimulation({ ...q.workflow, revision: q.workflow.revision + 1 } as never, context, source({ provenance: 'PUBLIC_MAINNET', error: null, verdict: 'PENDING', review: q }), now + 1_000);
    expect(other.message).toMatch(/workflow has changed/);
    const refused = projectSimulation(q.workflow as never, context, source({ provenance: 'PUBLIC_MAINNET', error: 'JUPITER_PERPS_COLLATERAL_BELOW_MINIMUM', verdict: 'PENDING', review: q }), now + 1_000);
    expect(refused.message).toMatch(/at least 10 USD of collateral/);
  });
});

describe('copy', () => {
  it('formats protocol values without inventing precision', () => {
    expect(perpsUsdAmount('40125000')).toBe('40.13');
    expect(perpsUsdAmount('-1234567')).toBe('-1.23');
    expect(perpsUsdAmount('1200', 4)).toBe('0.0012');
    expect(perpsUsdAmount('abc')).toBe('--');
    expect(perpsLeverage('2.0134')).toBe('2.01x');
    expect(perpsLeverage('3')).toBe('3x');
  });
  it('answers a positions request with the protocol\'s own values and when they were read, in both languages', () => {
    const position = { position: 'So1LongPosition1111111111111111111111111111', market: 'SOL', marketLabel: 'SOL-PERP', side: 'long', sizeUsd: '40120000', collateralUsd: '19950000', leverage: '2.011',
      entryPriceUsd: '151230000', markPriceUsd: '152010000', liquidationPriceUsd: '80450000', pnlAfterFeesUsd: '-120000', pnlAfterFeesPct: '-0.60' } as unknown as JupiterPerpsPositionView;
    const read = { positions: [position], observedAt: '2026-12-08T12:00:00.000Z' };
    const en = jupiterPerpsPositionsAnswer(read, 'EN'), pt = jupiterPerpsPositionsAnswer(read, 'PT');
    expect(en.text).toBe('You have 1 open position on Jupiter Perps (Solana mainnet).');
    expect(en.notes[0]).toBe('SOL-PERP · Long: size 40.12 USD · collateral 19.95 USD · leverage 2.01x · entry 151.23 USD · mark 152.01 USD · unrealized PnL after fees -0.12 USD (-0.60%) · liquidation 80.45 USD');
    expect(en.notes[1]).toMatch(/^Values reported by Jupiter Perps at /);
    expect(pt.text).toBe('Você tem 1 posição aberta na Jupiter Perps (Solana mainnet).');
    expect(pt.notes[0]).toMatch(/tamanho 40\.12 USD · colateral 19\.95 USD · alavancagem 2\.01x · entrada 151\.23 USD · marcação 152\.01 USD · PnL não realizado após taxas -0\.12 USD \(-0\.60%\) · liquidação 80\.45 USD/);
    expect(jupiterPerpsPositionsAnswer({ positions: [], observedAt: read.observedAt }, 'PT')).toEqual({ text: 'Você não tem posições abertas na Jupiter Perps nesta carteira.', notes: [] });
  });
  it('has Portuguese for every label, disclosure and refusal the Review can show', async () => {
    const keys = new Set<string>(['Open Long', 'Open Short', 'Close Long', 'Close Short', 'Perpetual', 'Full position', 'Liquidation risk', 'Collateral paid',
      'Sign the reviewed Jupiter Perps transaction in your wallet.', 'Jupiter Perps is reviewed and authorized in the chat.']);
    for (const id of ['open-long-sol', 'open-short-btc', 'close-short-sol', 'close-long-eth']) {
      const shown = jupiterPerpsReviewView((await review(id)).review);
      for (const line of shown.details) keys.add(line.label);
      for (const warning of shown.warnings) keys.add(warning.message);
    }
    for (const label of JUPITER_PERPS_MATERIAL_DETAILS) keys.add(label);
    for (const code of ['COLLATERAL_BELOW_MINIMUM', 'LEVERAGE_OUT_OF_RANGE', 'TRADE_SIZE_ABOVE_MAXIMUM', 'POSITION_NOT_FOUND', 'POSITION_CHANGED', 'POSITION_NOT_OWNED', 'POSITION_MISMATCH',
      'PROTOCOL_REFUSED', 'INSUFFICIENT_FUNDS', 'INSUFFICIENT_COLLATERAL_BALANCE', 'INSUFFICIENT_SOL_FOR_FEES', 'QUOTE_DRIFTED', 'PRICE_LIMIT_OUTSIDE_SLIPPAGE', 'REVIEW_EXPIRED', 'SIGN_WINDOW_EXPIRED', 'REQUEST_STALE',
      'WALLET_REJECTED', 'WALLET_SIGN_FAILED', 'WALLET_CHANGED', 'WRONG_OWNER', 'WRONG_CLUSTER', 'SOLANA_WALLET_SELECTION_REQUIRED', 'PUBLIC_MAINNET_NOT_ENABLED', 'MAINNET_EXECUTION_NOT_ENABLED',
      'WORKFLOW_HAS_OTHER_STEPS', 'SEMANTIC_REVISION_CHANGED', 'EXISTING_ATTEMPT_OBSERVE_ONLY', 'TRANSACTION_FAILED', 'TRANSACTION_EXPIRED_NOT_EXECUTED', 'DUPLICATE_SIGNATURE_NOT_SUBMITTED', 'BUSY',
      'READ_TIMEOUT', 'POSITIONS_INVALID', 'API_UNAVAILABLE', 'API_RESPONSE_INVALID', 'LEVERAGE_INVALID']) {
      const sentence = jupiterPerpsRefusal(`JUPITER_PERPS_${code}`);
      expect(sentence, code).not.toBeNull();
      keys.add(sentence!);
    }
    for (const key of keys) {
      expect(portuguese[key], key).toBeTruthy();
      expect(translate('PT', key), key).not.toBe(key);
    }
    expect(jupiterPerpsRefusal('SOLANA_LENDING_AMOUNT_TOO_SMALL')).toBeNull();
  });
});
