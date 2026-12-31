// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { editorReducer, initialEditor, templateEditor } from './editor';
import { canvasAddCommand } from './canvas-authoring';
import { payableCosts } from './conversation-lifecycle';
import { translate } from '../i18n/translate';
import { projectReview } from './review-presentation';
import { reviewFixture, reviewNow } from '../test-utils/review-fixture';
import { EXECUTION_PAUSED_MESSAGE, PRICE_IMPACT_WARNING, projectSimulation, REVIEW_COST_AND_RISK_DETAILS, SLIPPAGE_WARNING, simulationStatusPresentation, simulationAmount, simulationPriceImpact, simulationError, SIMULATION_AVAILABILITY_CHECKING, type SimulationSource, simulationProvider } from './simulation-presentation';
const context = createBaseSepoliaReviewContext(), now = Date.parse('2026-10-06T12:00:00Z');
const expiry = new Date(now + 120_000).toISOString();
const swap = editorReducer(initialEditor(), { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '100', slippage: '50', source: 'CHAT', baseRevision: 0 }, context).workflow;
const hash = (workflow: typeof swap) => hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow)));
// Focused snapshots contain only fields read by the projection; no transport or signing is invoked.
const snapshot = (kind: SimulationSource['kind'], state: object): SimulationSource => ({ kind, state: { busy: false, error: null, retired: false, ...state } }) as SimulationSource;
const quote = { workflowHash: hash(swap), revision: swap.revision, nodeId: swap.nodes.at(-1)!.nodeId, inputSymbol: 'USDC', outputSymbol: 'WETH', amountIn: '100000000', expectedOut: '25000000000000000', minimumOut: '24875000000000000', slippageBps: 50, expiresAt: expiry };
const publicSource = () => snapshot('public', { run: { workflow: swap, quote, attempts: [], outcome: null } });
const project = (source?: SimulationSource, time = now, workflow = swap) => projectSimulation(workflow, context, source, time);
describe('simulation financial presentation', () => {
  it('a send is in the coin of its own network, also in an older draft that starts with a template step', () => {
    const input = { network: 'Base', asset: 'ETH', amount: '0.000001', recipient: 'CONNECTED_OWNER' } as const;
    for (const start of [initialEditor(), templateEditor()]) {
      const { workflow } = editorReducer(start, { type: 'ADD_RH_TRANSFER', input, source: 'CANVAS', baseRevision: start.workflow.revision }, context);
      expect(workflow.nodes.at(-1)!.chainId).toBe('eip155:8453'); expect(workflow.nodes[0]!.chainId).toBe(start.workflow.nodes.length ? 'mock:local' : 'eip155:8453');
      const review = { workflow, chain: 'eip155:8453', asset: null, value: '1000000000000', account: '0x' + '1'.repeat(40), recipient: '0x' + '1'.repeat(40), expiresAt: expiry, expectedFee: '2000000000', feeBudget: '3000000000' };
      const result = project(snapshot('transfer', { record: { provenance: 'PUBLIC_MAINNET', verdict: 'PENDING', error: null, review } }), now, workflow);
      expect(result.message).toBe('Current simulation. Checks run again before continuing.');
      expect(result.fees.map(fee => fee.value)).toEqual(['0.000000002 ETH', '0.000000003 ETH']); expect(JSON.stringify(result)).not.toContain('base units');
      expect(JSON.stringify(result.steps)).toContain('0.000001 ETH');
    }
  });
  it('formats exact quantities without rounding small fees or large balances', () => {
    expect(simulationAmount('1', 18, 'ETH')).toBe('0.000000000000000001 ETH');
    expect(simulationAmount('123456789123456789123456789', 6)).toBe('123456789123456789123.456789');
    expect(simulationAmount('0', 6, 'USDC')).toBe('0 USDC');
    for (const value of [null, undefined, 'NaN', '0x10', '-1', '']) expect(simulationAmount(value, 6)).toBeNull();
  });
  it('normalizes the actual provider-specific price-impact units without rounding away a real value', () => {
    expect(simulationPriceImpact('0.0008', true)).toBe('0.08%');
    expect(simulationPriceImpact('0.08', false)).toBe('0.08%');
    expect(simulationPriceImpact('0.1', true)).toBe('10%');
    expect(simulationPriceImpact('0.00000001', true)).toBe('0.000001%');
    expect(simulationPriceImpact('0', true)).toBe('0%');
    expect(simulationPriceImpact('undefined', true)).toBeNull();
  });
  it('renders a real public quote, distinguishes its minimum and never uses old receipt costs as simulated fees', () => {
    const source = publicSource();
    if (source.kind !== 'public') throw Error('fixture');
    Object.assign(source.state, { run: { ...source.state.run!, quote: { ...source.state.run!.quote, fee: 500 }, outcome: { gasCostWei: '999999999999999999' } as NonNullable<typeof source.state.run>['outcome'] } });
    const result = project(source);
    expect(result.steps[0]).toMatchObject({ input: '100 USDC', result: '0.025 WETH', minimum: '0.024875 WETH', provider: 'Uniswap V3', slippage: '0.50%', priceImpact: null, resultLabel: 'Quoted output' });
    // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: the pool fee is part of the quoted price (INCLUDED, never a cost on top); a receipt cost is never a simulated fee.
    expect(result.fees).toEqual([{ label: 'Pool fee', value: '0.05%', note: 'Uniswap v3 fee tier, already reflected in the quoted output.', treatment: 'INCLUDED' }]);
    expect(result.status).toBe('attention');
    expect(result.warnings[0]?.message).toContain('pool quote');
  });
  it('keeps unknown values absent and configured slippage clearly identified', () => {
    const result = project();
    expect(result.steps[0]).toMatchObject({ result: null, provider: null, minimum: null, priceImpact: null, slippage: null, configuredSlippage: '0.50%' });
    expect(result.fees).toEqual([]); expect(result.status).toBe('attention');
  });
  it('MASTER-003 P10: names the route an executed bridge took, not only its router; an id it does not know stays unnamed', () => {
    expect(['relay', 'mayan', 'layerzero', 'across', 'lifi'].map(simulationProvider)).toEqual(['Relay', 'Mayan', 'LayerZero', 'Across', 'LI.FI']);
    for (const id of ['', 'someone-new']) expect(simulationProvider(id), id).toBeNull();
  });
  it('MASTER-003 P12: a swap that spends ETH says only that the fee leaves the same balance; ETH itself is not explained, in either language', () => {
    const spends = project(snapshot('public', { run: { workflow: swap, attempts: [], outcome: null, quote: { ...quote, native: 'INPUT', inputSymbol: 'ETH', outputSymbol: 'USDC',
      amountIn: '1000000000000000', expectedOut: '3000000', minimumOut: '2985000' } } })), told = spends.warnings.map(warning => warning.message);
    expect(told).toContain('The network fee is paid separately from the same ETH balance.');
    expect(told.join(' ')).not.toMatch(/native ETH|sends it with the request|no token approval/);
    expect(translate('PT', 'The network fee is paid separately from the same ETH balance.')).toBe('A taxa de rede é paga à parte, do mesmo saldo de ETH.');
    // A WETH9 conversion has its own terms and keeps them.
    const wrap = project(snapshot('public', { run: { workflow: swap, attempts: [], outcome: null, quote: { ...quote, native: 'INPUT', conversion: 'WRAP', inputSymbol: 'ETH', amountIn: '1000000000000000', expectedOut: '1000000000000000', minimumOut: '1000000000000000' } } }));
    expect(wrap.warnings.map(warning => warning.message).join(' ')).toContain('exactly 1:1, no pool, no price impact and no slippage');
  });
  it('keeps the USDC to native ETH pool floor indicative even when a gas estimate exists', () => {
    const nativeQuote = { ...quote, native: 'OUTPUT', outputSymbol: 'ETH', amountIn: '1000000',
      expectedOut: '500000000000000', minimumOut: '497500000000000',
      gas: { native: { worstCaseWei: '12000000000000' } } };
    const projectQuote = (fields: object) => project(snapshot('public', { run: { workflow: swap, quote: { ...nativeQuote, ...fields }, attempts: [], outcome: null } }));
    const result = projectQuote({});
    expect(result.steps[0]).toMatchObject({ input: '1 USDC', result: '0.0005 ETH', minimum: '0.0004975 ETH', slippage: '0.50%', poolQuoteOnly: true });
    expect(simulationStatusPresentation(result).label).toBe('Pool quote');
    expect(result.fees).toMatchObject([{ value: '0.000012 ETH', treatment: 'CEILING' }]);
    expect(result.warnings.map(warning => warning.message).join(' ')).not.toMatch(/WETH9|unwrap/);
    const approval = projectQuote({ ownerReview: { step: 'approval', feeBudgetWei: '10000000000000' } });
    expect(approval.steps[0]?.poolQuoteOnly).toBe(true); expect(approval.steps[0]?.unmeasured).toBe(true);
    const exact = projectQuote({ ownerReview: { step: 'swap', feeBudgetWei: '10000000000000' } });
    expect(exact.steps[0]?.poolQuoteOnly).toBeUndefined(); expect(exact.steps[0]?.unmeasured).toBeUndefined();
    expect(exact.fees).toMatchObject([{ value: '0.00001 ETH', treatment: 'CEILING' }]);
    // MASTER-003 P06: a Review that also bound the swap ran that exact swap, and its one maximum is both requests' together.
    const both = projectQuote({ ownerReview: { step: 'approval', feeBudgetWei: '10000000000000', next: { feeBudgetWei: '15000000000000', transaction: { nonce: '0x1' } } } });
    expect(both.steps[0]?.poolQuoteOnly).toBeUndefined(); expect(both.warnings.map(warning => warning.message).join()).not.toContain('pool quote');
    expect(both.fees).toMatchObject([{ label: 'Maximum network fee', value: '0.000025 ETH', note: 'Covers the token approval and the swap. Fee ceiling, not an additional charge.', treatment: 'CEILING' }]);
  });
  it('MASTER-003 P06: a swap that did not start after its approval says why, beside a Review that can be accepted or still stands', () => {
    const at = (code: string) => project(snapshot('public', { requoted: { code, runId: 'x' }, run: { workflow: swap, quote: { ...quote, chainId: 42161, ownerReview: { step: 'swap', feeBudgetWei: '10000000000000' } }, attempts: [], outcome: null } }));
    for (const [code, reason] of [['QUOTE_EXPIRED_REVIEW_REQUIRED', 'The reviewed quote expired before the next request could start.'], ['QUOTE_CHANGED_REVIEW_REQUIRED', 'The quote moved outside the bounds of your Review.'],
      ['OWNER_STATE_CHANGED_REVIEW_REQUIRED', 'Your wallet’s on-chain state or the network fee changed since the Review (for example its next transaction number, allowance or the fee ceiling).'],
      ['APPROVAL_NOT_RECONCILED', simulationError('APPROVAL_NOT_RECONCILED')], ['EXECUTION_BUSY', 'Another request for this workflow is still in progress.']] as const) {
      expect(at(code).warnings).toContainEqual({ severity: 'attention', message: reason }); expect(at(code).status).not.toBe('blocked'); expect(at(code).fees).toHaveLength(1);
      expect(translate('PT', reason)).not.toBe(reason);
    }
  });
  it('MASTER-003 P05: a swap on Base states its estimated and its maximum network fee, and what they cover', () => {
    const requests = [{ step: 'approval' }, { step: 'swap' }], native = { native: 'OUTPUT', outputSymbol: 'ETH', amountIn: '1000000', expectedOut: '500000000000000', minimumOut: '497500000000000' };
    const shown = (networkFee?: object, fields: object = {}) => project(snapshot('public', { run: { workflow: swap, quote: { ...quote, chainId: 8453, ...fields, ...networkFee ? { networkFee: { estimatedWei: '1780000000000', maximumWei: '5680000000000', ...networkFee } } : {} }, attempts: [], outcome: null } }));
    const both = shown({ requests });
    expect(both.fees).toEqual([{ label: 'Estimated network fee', value: '0.00000178 ETH', treatment: 'ADDITIONAL' },
      { label: 'Maximum network fee', value: '0.00000568 ETH', note: 'Covers the token approval and the swap. Fee ceiling, not an additional charge.', treatment: 'CEILING' }]);
    expect(shown({ requests: requests.slice(1) }).fees[1]).toMatchObject({ value: '0.00000568 ETH', note: 'Fee ceiling, not an additional charge.' });
    // The exact swap was run: neither figure needs the "pool quote" caveat, native ETH out included.
    for (const view of [both, shown({ requests }, native)]) { expect(view.steps[0]?.poolQuoteOnly).toBeUndefined(); expect(view.warnings.map(w => w.message).join()).not.toMatch(/pool quote|only the token approval/); }
    // Only the approval could be measured: its own figures, and the swap's fee is said to be unknown, never left out in silence.
    const approval = shown({ requests: requests.slice(0, 1) }, native);
    expect(approval.fees[1]).toMatchObject({ note: 'Ceiling for the token approval request.', treatment: 'CEILING' }); expect(approval.steps[0]?.poolQuoteOnly).toBe(true);
    expect(approval.warnings.map(w => w.message)).toContain('The network fee shown covers only the token approval. The swap\'s own fee is not available yet; your wallet shows it before you confirm the swap.');
    // Without the field (no wallet yet, or a Review made before it): no figure at all, and the same words as before.
    expect(shown().fees).toEqual([]); expect(shown().warnings.map(w => w.message)).toContain('This is a pool quote. Network fees and exact transaction simulation are not available yet.');
  });
  it('hides expired and differently bound quotes', () => {
    const expired = project(publicSource(), now + 120_000);
    expect(expired.status).toBe('blocked'); expect(expired.steps[0]?.result).toBeNull(); expect(expired.fees).toEqual([]);
    const edited = { ...swap, revision: swap.revision + 1 };
    expect(project(publicSource(), now, edited).status).toBe('blocked');
    const wrongHash = publicSource(); if (wrongHash.kind !== 'public') throw Error('fixture');
    Object.assign(wrongHash.state, { run: { ...wrongHash.state.run!, quote: { ...wrongHash.state.run!.quote, workflowHash: '0x' + '0'.repeat(64) } } });
    expect(project(wrongHash).steps[0]?.result).toBeNull();
  });
  it('does not revive prior results while busy, retired, or in recovery', () => {
    for (const flag of [{ busy: true }, { retired: true }, { recoveryOnly: true }]) {
      const source = publicSource(); Object.assign(source.state, flag);
      const result = project(source); expect(result.steps[0]?.result).toBeNull(); expect(result.status).not.toBe('ready');
    }
  });
  it('projects actual simulated Solana deltas, quote minimum, impact and separate account rent', () => {
    const source = snapshot('solana-swap', { record: { provenance: 'PUBLIC_MAINNET', error: null, verdict: 'PENDING', review: {
      format: 'gryloo.jupiter-review.v1', workflow: swap, expiresAt: expiry, cluster: 'mainnet-beta', input: { symbol: 'USDC', decimals: 6 }, output: { symbol: 'SOL', decimals: 9 }, slippageBps: 75,
      quote: { otherAmountThreshold: '95000000', outAmount: '110000000', priceImpactPct: '0.0008', routePlan: [{ label: 'Raydium' }, { label: 'internal.adapter.v1' }] }, estimatedFeeLamports: '5000',
      simulationResult: { inputSpent: '100000000', outputReceived: '100000000', accountCreationLamports: '2039280', feeLamports: '5000' },
    } } });
    const result = project(source);
    expect(result.steps[0]).toMatchObject({ result: '0.1 SOL', resultLabel: 'Simulated output', minimum: '0.095 SOL', slippage: '0.75%', configuredSlippage: '0.50%', priceImpact: '0.08%', provider: 'Jupiter' });
    expect(result.steps[0]?.details).toContainEqual({ label: 'Aggregator', value: 'Jupiter' });
    expect(result.steps[0]?.details).toContainEqual({ label: 'Route pools', value: 'Raydium' });
    expect(result.fees.map(f => f.value)).toEqual(['0.000005 SOL', '0.00203928 SOL']);
    expect(result.fees.some(f => /total/i.test(f.label))).toBe(false); expect(result.status).toBe('ready');
    expect(JSON.stringify(result)).not.toContain('internal.adapter');
  });
  it('excludes mocked financial results and failed records even if an output was recorded', () => {
    for (const fields of [{ provenance: 'MOCKED', verdict: 'PENDING' }, { provenance: 'PUBLIC_MAINNET', verdict: 'DIVERGENT' }]) {
      const result = project(snapshot('solana-swap', { record: { ...fields, review: { workflow: swap, expiresAt: expiry }, error: null } }));
      expect(result.steps[0]?.result).toBeNull(); expect(result.fees).toEqual([]); expect(result.status).not.toBe('ready');
    }
  });
  it('shows an on-chain Solana revert distinctly from an unsent simulation refusal', () => {
    const record = { provenance: 'PUBLIC_MAINNET', verdict: 'DIVERGENT', review: { workflow: swap, expiresAt: expiry },
      attempt: { state: 'REVERTED' }, error: 'JUPITER_SWAP_FAILED' };
    expect(project(snapshot('solana-swap', { record }))).toMatchObject({ status: 'blocked', message: 'The swap failed on chain. Only the network fee was charged.' });
    expect(project(snapshot('solana-swap', { error: 'JUPITER_WRAPPED_SOL_ACCOUNT_PRESENT' }))).toMatchObject({ status: 'blocked', message: expect.stringContaining('Unwrap it in your wallet') });
  });
  it('shows a composed lending result per step and uses the recorded workflow fee ceiling once', () => {
    const workflow = editorReducer(initialEditor(), canvasAddCommand('lending', 0, '0x1111111111111111111111111111111111111111', '100'), context).workflow;
    const source = snapshot('lending', { record: { provenance: 'PUBLIC_TESTNET', status: 'SIMULATED', error: null, reviews: [{
      workflow, expiresAt: expiry, fields: { supplyAmount: '100000000', borrowAmount: '20000000', slippageBps: 50 },
      route: { expectedOut: '5000000000000000', minimumOut: '4975000000000000' }, projected: { afterBorrow: { aave: { borrow: { healthFactor: '4000000000000000000' } } } },
      completed: [], simulation: { uncertainty: [{ code: 'NON_ATOMIC_LENDING' }, { code: 'VARIABLE_INTEREST_AND_L1_FEES' }] }, calls: [{ id: 'POOL_APPROVAL' }], l1FeeUpperBound: '10000000000', manifest: { gasBudgets: [{ asset: { nativeId: 'ETH', decimals: 18 }, maximumAmount: '420000000000000' }] },
    }] } });
    const result = project(source, now, workflow);
    expect(result.steps.map(s => [s.action, s.result, s.provider])).toEqual([
      ['Supply', 'Supply 100 USDC', 'Aave V3'], ['Borrow', 'Borrow 20 USDC', 'Aave V3'], ['Swap', '0.005 WETH', 'Uniswap V3'],
    ]);
    expect(result.steps[1]?.details).toContainEqual({ label: 'Health factor after', value: '4' });
    expect(result.fees).toHaveLength(1); expect(result.fees[0]?.value).toBe('0.00042 ETH');
    expect(result.status).toBe('attention'); // P06: the token approval is a row of the Review (its limit and spender), never a notice as well.
    expect(result.warnings.some(w => w.message.includes('approval'))).toBe(false);
  });
  it('keeps a partially covered workflow in attention with absent results for the other steps', () => {
    const workflow = editorReducer(initialEditor(), canvasAddCommand('lending', 0, '0x1111111111111111111111111111111111111111', '100'), context).workflow;
    const source = snapshot('public', { run: { workflow, quote: { ...quote, workflowHash: hash(workflow), revision: workflow.revision, nodeId: workflow.nodes.find(n => n.actionType === 'asset.swap.exact-input')!.nodeId } } });
    const result = project(source, now, workflow);
    expect(result.steps.filter(s => s.result)).toHaveLength(1); expect(result.status).toBe('attention');
  });
  it('does not invent prices, fee totals or health factors for Supply', () => {
    const result = project(snapshot('supply', { record: { provenance: 'PUBLIC_TESTNET', verdict: 'PENDING', error: null, review: { workflow: swap, expiresAt: expiry, amount: '100000000', approvalRequired: false, manifest: { gasBudgets: [] } } } }));
    expect(result.fees).toEqual([]); expect(result.steps[0]?.details).toEqual([]); expect(result.steps[0]?.priceImpact).toBeNull();
  });
  it('KAN-114: says the reserve that is deposited, in its own decimals, and never USDC for another one', () => {
    const deposit = (asset: string, amount: string) => project(snapshot('supply', { record: { provenance: 'PUBLIC_MAINNET', verdict: 'PENDING', error: null,
      review: { workflow: swap, expiresAt: expiry, chain: 'eip155:8453', asset, amount, approvalRequired: true, manifest: { gasBudgets: [] } } } })).steps[0]?.result;
    expect(deposit('0x4200000000000000000000000000000000000006', '500000000000000000')).toContain('0.5 WETH');
    expect(deposit('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', '100000000')).toContain('100 USDC');
  });
  it('translates real errors to product warnings and preserves blockers without leaking raw responses', () => {
    for (const error of ['SUPPLY_INSUFFICIENT_USDC', 'BORROW_UNSAFE_HEALTH_FACTOR', 'ROUTER_NO_ROUTE', 'JUPITER_TRANSACTION_EXPIRED', 'Error: rpc invalid at review.state.foo\nstack:0xdeadbeef']) {
      const result = project(snapshot('unavailable', { error }));
      expect(result.status).toBe('blocked'); expect(result.warnings[0]?.severity).toBe('blocking');
      expect(JSON.stringify(result.warnings)).not.toMatch(/SUPPLY_|BORROW_|ROUTER_|JUPITER_|state.foo|0xdeadbeef|stack/);
    }
    expect(simulationError('BORROW_UNSAFE_HEALTH_FACTOR')).toContain('safety limit');
    expect(simulationError('UNISWAP_LIQUIDITY_SIMULATION_FAILED')).toBe('The network rejected this transaction in simulation, so nothing was sent. Check the amounts and your balances, then simulate again.');
    // BUILD-FLOFI-E2E-RELIABILITY-001: the swap engine's own refusals are named (they reached the 2026-11-01 owner as the generic fallback).
    // P07 (BUILD-FLOFI-PRODUCT-FIX-010): a valid address that ETH is not sent to is told why, in both languages; an address that is not one still says to check it.
    for (const [code, why, pt] of [['TRANSFER_RECIPIENT_NOT_EOA', 'is a contract, not a wallet', 'é um contrato'], ['TRANSFER_RECIPIENT_DELEGATION_UNVERIFIED', 'smart account (EIP-7702)', 'smart account (EIP-7702) cujo código'], ['TRANSFER_RECIPIENT_CODE_CHANGED_REVIEW_REQUIRED', 'changed after this review', 'mudou depois desta revisão']] as const) {
      expect(simulationError(code), code).toContain(why); expect(translate('PT', simulationError(code)), code).toContain(pt); }
    expect(simulationError('TRANSFER_RECIPIENT_INVALID')).toContain('Check the destination address');
    const generic = simulationError('NOT_A_KNOWN_CODE');
    expect(generic).toMatch(/could not complete this simulation/);
    for (const code of ['QUOTE_CHANGED_REVIEW_REQUIRED', 'OWNER_STATE_CHANGED_REVIEW_REQUIRED', 'QUOTE_EXPIRED_REVIEW_REQUIRED', 'SUBMISSION_RESULT_UNKNOWN', 'RELAYED_EXECUTION_PENDING',
      'RECONCILIATION_MISMATCH', 'WALLET_AUTHORIZATION_REJECTED', 'WALLET_NOT_FOUND', 'OWNER_REVIEW_MISMATCH', 'ATTEMPT_ALREADY_ACTIVE', 'SWAP_ALREADY_ATTEMPTED',
      'PUBLIC_RPC_UNAVAILABLE', 'POOL_UNUSABLE']) expect(simulationError(code), code).not.toBe(generic);
    expect(simulationError('WALLET_AUTHORIZATION_REJECTED')).toContain('Earlier confirmed requests stay recorded');
    // Issue #149 (quoter): an unanswered read is not a missing pool, and a missing pool is not an outage.
    expect(simulationError('PUBLIC_RPC_UNAVAILABLE')).toContain('not a liquidity problem');
    // P0 FIX 3: Relay's WETH answer (a native-ETH order through its router) says what happened and what works, never "simulation failed".
    expect(simulationError('RELAY_WRAPPED_NATIVE_INPUT_UNSUPPORTED')).toBe('FloFi cannot bridge WETH on this route: the bridge provider converts it to native ETH through contracts FloFi does not verify, so this step was not simulated or sent. Bridge ETH (unwrap the WETH first) or USDC instead.');
    expect(simulationError('RELAY_PAYMENT_MISMATCH')).toBe(generic);
    expect(simulationError('POOL_UNUSABLE')).toContain('No pool for this pair has usable liquidity');
    // BUILD-SOLANA-TRANSFER-UX-001: specific, readable meanings instead of one generic failure.
    expect(simulationError('SOLANA_TRANSFER_RECIPIENT_IS_TOKEN_ACCOUNT')).toContain('destination address');
    expect(simulationError('SOLANA_TRANSFER_TOKEN_EXTENSION_UNSUPPORTED')).toContain('cannot verify safely');
    expect(simulationError('SOLANA_TRANSFER_MINT_DECIMALS_MISMATCH')).toContain('token details do not match');
    expect(simulationError('JUPITER_SOLANA_WALLET_SELECTION_REQUIRED')).toContain('Connect the wallet');
    expect(simulationError('REPAY_PARTIAL_DEBT_REQUIRED')).toContain('current debt is lower');
    expect(simulationError('SOLANA_TRANSFER_EXECUTION_NOT_ENABLED')).toContain('not available on this FloFi server');
    expect(simulationError('SOMETHING_NEW')).toBe('FloFi could not complete this simulation, and nothing was sent. Check the workflow on the Canvas, then simulate again.');
    for (const code of ['SOLANA_TRANSFER_RECIPIENT_INVALID', 'UNKNOWN_FAILURE', 'X_SIMULATION_FAILED']) expect(simulationError(code)).not.toMatch(/Simulation could not be completed/);
    expect(simulationError('SUPPLY_STORAGE_NOT_CONFIGURED')).toContain('currently unavailable');
  });
});


describe('router and liquidity records', () => {
  const bridge = editorReducer(initialEditor(), { type: 'ADD_ROUTER_BRIDGE', input: { source: 'Base', destination: 'Arbitrum', token: 'USDC', amount: '5', recipient: '', slippage: '50', routing: 'AUTO' }, source: 'CANVAS', baseRevision: 0 }, context).workflow;
  const token = { chainId: bridge.nodes[0]!.chainId, address: '0x1111111111111111111111111111111111111111', symbol: 'USDC', decimals: 6 };
  const router = (total: string | null = '420000000000000') => snapshot('router', { record: {
    workflow: bridge, provenance: 'PUBLIC_TESTNET', verdict: 'PENDING', error: null, requote: false, review: {
      workflowHash: hash(bridge), revision: bridge.revision, nodeId: bridge.nodes[0]!.nodeId, expiresAt: expiry,
      selection: { selected: 'lifi' }, route: { inputToken: token, outputToken: token, inputAmount: '5000000', underlyingProtocol: 'across', slippageBps: 50,
        steps: [{ protocol: 'Across', fromChain: 'eip155:8453', toChain: 'eip155:42161' }],
        fees: [{ kind: 'INTEGRATOR', amount: '100000', chainId: token.chainId, token: token.address }, { kind: 'BRIDGE_RELAYER_CAPITAL', amount: '500000', chainId: token.chainId, token: token.address }] },
      quote: { expectedOutput: '4400000', minimumOutput: '4300000', feeTotal: '600000', expiresAt: expiry },
      deadlines: { depositMustLandBy: (now + 60_000) / 1000 }, approvals: [{ required: true }],
      fees: { executionFeeUpperBoundWei: '320000000000000', l1FeeUpperBoundWei: '100000000000000', totalUpperBoundWei: total },
    },
  } });
  it('shows the selected provider, actual bridge fees and recorded network total without summing them', () => {
    const result = project(router(), now, bridge);
    expect(result.steps[0]).toMatchObject({ provider: 'LI.FI · Across', result: '4.4 USDC', resultLabel: 'Quoted destination output', slippage: '0.50%' });
    expect(result.steps[0]!.details).toContainEqual({ label: 'Route segment', value: 'Across · Base → Arbitrum One' });
    expect(result.fees.map(f => [f.label, f.value])).toEqual([['Maximum network fee', '0.00042 ETH'], ['Provider fee', '0.1 USDC'], ['Bridge relayer fee', '0.5 USDC'], ['Route fee total', '0.6 USDC']]);
    expect(result.fees.some(f => f.label === 'Estimated total')).toBe(false);
    expect(result.warnings.map(w => w.message)).toContain('The delivery is quoted, not simulated.');
    // V2 UX cleanup 001 (owner decision): the cross-chain delivery caveat is a visible warning, never an explanatory (hidden) one.
    expect(result.warnings.find(w => w.message === 'The delivery is quoted, not simulated.')?.technical).toBeUndefined();
    expect(result.expiresAt).toBe(now + 60_000); expect(result.status).toBe('attention');
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002 (review round 2): a run re-quoted in place is authorizable — its fresh Review shows, with the reason visible, never blocked', () => {
    const requoted = { ...router(), state: { ...router().state, requoted: { code: 'ROUTER_L1_FEES_CHANGED_REVIEW_REQUIRED', runId: 'run-1', changes: [] } } } as unknown as SimulationSource;
    const result = project(requoted, now, bridge);
    expect(result.status).not.toBe('blocked');
    expect(result.steps[0]).toMatchObject({ result: '4.4 USDC' });
    expect(result.warnings).toContainEqual({ severity: 'attention',
      message: 'The network fee moved after your Review, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.' });
    // A store error (anything not re-quoted) still blocks, as before.
    expect(project({ ...router(), state: { ...router().state, error: 'ROUTE_CHANGED' } } as SimulationSource, now, bridge).status).toBe('blocked');
  });
  it('does not substitute execution fees for a missing complete network total', () => {
    const result = project(router(null), now, bridge);
    expect(result.fees[0]?.label).toBe('Maximum execution fee');
    expect(result.fees.some(f => f.label === 'Maximum network fee')).toBe(false);
    expect(result.warnings.some(w => w.message.includes('total is incomplete'))).toBe(true);
  });
  it('clears route values at the earliest actual deposit deadline', () => {
    const result = project(router(), now + 60_000, bridge);
    expect(result.status).toBe('blocked'); expect(result.steps[0]?.result).toBeNull(); expect(result.fees).toEqual([]);
  });
  it('shows the actual pool mint instead of local estimates or configured maxima, with real range context', () => {
    const workflow = editorReducer(initialEditor(), { type: 'ADD_UNISWAP_LIQUIDITY', input: { network: 'Base Sepolia', maxUsdc: '100', maxWeth: '0.1', rangeUnit: 'TICK', lower: '-200000', upper: '-190000', slippage: '50' }, source: 'CANVAS', baseRevision: 0 }, context).workflow;
    const source = snapshot('uniswap-pool', { record: { workflow, provenance: 'PUBLIC_TESTNET', verdict: 'PENDING', error: null, review: {
      workflowHash: hash(workflow), revision: workflow.revision, nodeId: workflow.nodes.find(n => !n.actionType.startsWith('mock-'))!.nodeId, expiresAt: expiry, deadline: String((now + 60_000) / 1000),
      token0: { symbol: 'USDC', decimals: 6 }, token1: { symbol: 'WETH', decimals: 18 }, intent: { slippageBps: 50 },
      simulation: { mint: { amount0: '75000000', amount1: '12500000000000000' }, localEstimate: { amount0: '999000000', amount1: '999000000000000000' } },
      range: { lowerPrice: '2000', upperPrice: '4000', state: 'BELOW_RANGE' }, approvals: [],
      fees: { executionFeeUpperBoundWei: '420000000000000', l1FeeUpperBoundWei: null, totalUpperBoundWei: null },
    } } });
    const result = project(source, now, workflow);
    expect(result.steps).toHaveLength(1); expect(result.steps[0]?.result).toBe('75 USDC + 0.0125 WETH');
    expect(result.steps[0]?.details).toContainEqual({ label: 'Price range', value: '2000–4000 USDC per WETH' });
    expect(result.warnings.some(w => w.message.includes('outside the active price range'))).toBe(true);
    expect(JSON.stringify(result)).not.toContain('999');
    // V2 UX cleanup 001 (review: liquidity): the range reads in the pool's own order (token0 per token1) — WETH is token0 on Base and Arbitrum One.
    const wethFirst = (review: object) => ({ ...review, token0: { symbol: 'WETH', decimals: 18 }, token1: { symbol: 'USDC', decimals: 6 },
      simulation: { mint: { amount0: '12500000000000000', amount1: '75000000' } }, range: { lowerPrice: '0.00025', upperPrice: '0.0005', state: 'IN_RANGE' } });
    const record = (source.state as unknown as { record: { review: object } }).record;
    const mainnetOrder = snapshot('uniswap-pool', { record: { ...record, review: wethFirst(record.review) } });
    expect(project(mainnetOrder, now, workflow).steps[0]?.details).toContainEqual({ label: 'Price range', value: '0.00025–0.0005 WETH per USDC' });
  });
});


describe('fork validity and live-quote boundaries', () => {
  it('does not compare local fork block time to wall time or claim fork validity without a current block read', () => {
    const source = snapshot('fork-swap', { verifyError: null, verified: { 'step-approve': {}, 'step-swap': {} }, prepared: {
      workflow: swap, environment: 'FORK_REPRODUCED', nodeId: swap.nodes.at(-1)!.nodeId, quoteExpiresAt: '1700000120', deadline: '1700000180',
      symbolIn: 'USDC', symbolOut: 'WETH', decimalsIn: 6, decimalsOut: 18, amountIn: '100000000', quotedOut: '25000000000000000', minimumOut: '24875000000000000', slippageBps: 50,
      artifacts: { manifest: { gasBudgets: [] } }, findings: [],
    } });
    const result = project(source);
    expect(result.steps[0]?.result).toBe('0.025 WETH'); expect(result.expiresAt).toBeNull();
    expect(result.status).toBe('attention'); expect(result.warnings.some(w => w.message.includes('current local-fork block'))).toBe(true);
  });
  it('uses only a real Across quote and never the rehearsal delivery balance', () => {
    const source = snapshot('across', { run: { workflow: swap, received: '999999999', quote: {
      provenance: 'LIVE_READ_ONLY', quoteExpiresAt: expiry, inputAmount: '100000000', expectedOutput: '99400000', minimumOutput: '99000000', feeMaximum: '600000', maximumGasCostWei: '420000000000000',
    } } });
    const result = project(source);
    expect(result.steps[0]?.result).toBe('99.4 USDC'); expect(JSON.stringify(result)).not.toContain('999999999'); expect(result.status).toBe('attention');
    if (source.kind !== 'across') throw Error('fixture');
    const fixture = snapshot('across', { run: { ...source.state.run, quote: { ...source.state.run!.quote, provenance: 'DETERMINISTIC_FIXTURE' } } });
    expect(project(fixture).steps[0]?.result).toBeNull(); expect(project(fixture).fees).toEqual([]);
  });
});


describe('BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001: a risk the evidence shows', () => {
  const swapOf = (slippage: string) => editorReducer(initialEditor(), { type: 'ADD_SOLANA_SWAP', input: { network: 'Solana Devnet', from: 'devUSDC', to: 'SOL', amount: '100', slippage }, source: 'CANVAS', baseRevision: 0 }, context).workflow;
  const reviewed = (format: 'gryloo.jupiter-review.v1' | 'gryloo.orca-devnet-review.v1', priceImpactPct: string, slippage = '50') => { const workflow = swapOf(slippage); return project(snapshot('solana-swap', { record: { provenance: 'PUBLIC_MAINNET', verdict: 'PENDING', error: null, review: {
    format, workflow, cluster: 'mainnet-beta', expiresAt: expiry, input: { symbol: 'USDC', decimals: 6 }, output: { symbol: 'SOL', decimals: 9 }, slippageBps: Number(slippage), quote: { otherAmountThreshold: '95000000', outAmount: '100000000', priceImpactPct, routePlan: [] }, estimatedFeeLamports: '5000',
    simulationResult: { inputSpent: '100000000', outputReceived: '100000000', accountCreationLamports: '0', feeLamports: '5000' }, simulatedTrade: { lpFee: '0', protocolFee: '0', inputTransferFee: '0', outputTransferFee: '0' } } } }), now, workflow); };
  // Jupiter states a fraction and Orca a percentage.
  it.each([['gryloo.jupiter-review.v1', '0.0412', '4.12%'], ['gryloo.orca-devnet-review.v1', '4.1234', '4.12%'], ['gryloo.jupiter-review.v1', '-0.2', '-20.00%']] as const)('%s: a price impact above 3% is said with its figure, and stops nothing', (format, impact, shown) => {
    const result = reviewed(format, impact); expect(result.warnings).toContainEqual({ severity: 'attention', message: PRICE_IMPACT_WARNING }); expect(result.steps[0]!.details).toContainEqual({ label: 'Price impact', value: shown }); expect(result.status).toBe('attention'); expect(REVIEW_COST_AND_RISK_DETAILS).toContain('Price impact');
  });
  it.each([['gryloo.jupiter-review.v1', '0.03'], ['gryloo.jupiter-review.v1', '-0.02'], ['gryloo.orca-devnet-review.v1', '0.08'], ['gryloo.jupiter-review.v1', 'x']] as const)('%s with %s says nothing: the Review of an ordinary swap is what it was', (format, impact) => {
    const result = reviewed(format, impact); expect(result.warnings).toEqual([]); expect(result.steps[0]!.details.map(({ label }) => label)).not.toContain('Price impact'); expect(result.status).toBe('ready');
  });
  it('a slippage limit above 3% is said once a result is there, on every Review of the workflow', () => {
    expect(reviewed('gryloo.jupiter-review.v1', '0', '301').warnings).toEqual([{ severity: 'attention', message: SLIPPAGE_WARNING }]); expect(reviewed('gryloo.jupiter-review.v1', '0', '300').warnings).toEqual([]);
    expect(projectSimulation(swapOf('400'), context).warnings).toEqual([]);
  });
});

describe('Orca recorded protocol costs', () => {
  it('renders real protocol fee components as already included, preserving percentage units and omitting zero categories', () => {
    const workflow = editorReducer(initialEditor(), { type: 'ADD_SOLANA_SWAP', input: { network: 'Solana Devnet', from: 'devUSDC', to: 'SOL', amount: '100', slippage: '50' }, source: 'CANVAS', baseRevision: 0 }, context).workflow;
    const result = project(snapshot('solana-swap', { record: { provenance: 'PUBLIC_DEVNET', verdict: 'PENDING', error: null, review: {
      format: 'gryloo.orca-devnet-review.v1', workflow, cluster: 'devnet', expiresAt: expiry,
      input: { symbol: 'USDC', decimals: 6 }, output: { symbol: 'SOL', decimals: 9 }, slippageBps: 50,
      quote: { otherAmountThreshold: '99500000', priceImpactPct: '0.08', routePlan: [{ label: 'Orca Whirlpool' }] }, estimatedFeeLamports: '5000',
      simulationResult: { inputSpent: '100000000', outputReceived: '100000000', accountCreationLamports: '0' },
      simulatedTrade: { lpFee: '270000', protocolFee: '30000', inputTransferFee: '0', outputTransferFee: '0' },
    } } }), now, workflow);
    expect(result.steps[0]).toMatchObject({ provider: 'Orca Whirlpools', input: '100 devUSDC', result: '0.1 SOL', priceImpact: '0.08%' });
    expect(result.fees.map(f => [f.label, f.value])).toEqual([['Estimated network fee', '0.000005 SOL'], ['Liquidity provider fee', '0.27 devUSDC'], ['Protocol fee', '0.03 devUSDC']]);
    expect(result.fees.slice(1).every(f => f.note === 'Already reflected in the simulated output.')).toBe(true);
    expect(result.fees.some(f => f.label.includes('total') || f.label.includes('transfer'))).toBe(false);
  });
});

describe('UX-004D state language', () => {
  it('projects empty and loading labels without changing the readiness result', () => {
    const empty = project(undefined, now, initialEditor().workflow);
    expect(simulationStatusPresentation(empty)).toMatchObject({ label: 'No workflow', tone: 'neutral' });
    const unrun = project(); expect(simulationStatusPresentation(unrun)).toMatchObject({ label: 'No simulation yet', tone: 'neutral' });
    const loading = project(snapshot('unavailable', { busy: 'Generating artifact payload:internal' }));
    expect(simulationStatusPresentation(loading, false, 'Generating artifact payload:internal')).toMatchObject({ label: 'Simulating workflow…', tone: 'neutral' });
    expect(simulationStatusPresentation(loading, false, 'Reviewing swap')).toMatchObject({ label: 'Preparing authorization…', tone: 'neutral' });
    expect(loading.status).toBe('attention'); expect(loading.steps.every(step => step.result === null)).toBe(true);
  });
  it('gives expired, stale, balance and route blockers specific product labels and remains fail closed', () => {
    for (const [source, label, time] of [
      [publicSource(), 'Simulation expired', now + 120_000],
      [snapshot('unavailable', { retired: true }), 'Review required again', now],
      [snapshot('unavailable', { error: 'SUPPLY_INSUFFICIENT_USDC' }), 'Insufficient balance', now],
      [snapshot('unavailable', { error: 'ROUTER_NO_ROUTE' }), 'Route unavailable', now],
    ] as const) {
      const view = project(source, time); expect(view.status).toBe('blocked');
      expect(simulationStatusPresentation(view)).toMatchObject({ label, tone: 'blocked' });
      expect(view.steps.every(step => step.result === null)).toBe(true);
    }
  });
});

describe('BUILD-FLOFI-BRIDGE-LIVE-FIX-003 Bridge fee accounting (the live Arbitrum One → Base Review)', () => {
  // The production quote: 0.5 USDC via Across; expected = minimum = 0.495897 USDC; destination delivery fee 0.004053 + relayer fee 0.00005 =
  // route fee total 0.004103 USDC (already deducted from the output); network fee ceiling 0.00000808176 ETH. The Review once showed an
  // "Estimated total cost" of 0.008206 USDC: the route fee total added to its own components.
  const bridge = editorReducer(initialEditor(), { type: 'ADD_ROUTER_BRIDGE', input: { source: 'Arbitrum', destination: 'Base', token: 'USDC', amount: '0.5', recipient: '', slippage: '100', routing: 'AUTO' }, source: 'CANVAS', baseRevision: 0 }, context).workflow;
  const usdc = { chainId: 'eip155:42161', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', symbol: 'USDC', decimals: 6 };
  const live = snapshot('router', { record: {
    workflow: bridge, provenance: 'PUBLIC_MAINNET', verdict: 'PENDING', error: null, requote: false, review: {
      workflowHash: hash(bridge), revision: bridge.revision, nodeId: bridge.nodes[0]!.nodeId, expiresAt: expiry, selection: { selected: 'across' },
      route: { inputToken: usdc, outputToken: { ...usdc, chainId: 'eip155:8453', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' }, inputAmount: '500000', underlyingProtocol: 'across', slippageBps: 100,
        fees: [{ kind: 'BRIDGE_DESTINATION_GAS', amount: '4053', chainId: usdc.chainId, token: usdc.address }, { kind: 'BRIDGE_RELAYER_CAPITAL', amount: '50', chainId: usdc.chainId, token: usdc.address }] },
      quote: { expectedOutput: '495897', minimumOutput: '495897', feeTotal: '4103', expiresAt: expiry }, deadlines: { depositMustLandBy: (now + 600_000) / 1000 },
      approvals: [{ required: true }], fees: { executionFeeUpperBoundWei: '8081760000000', l1FeeUpperBoundWei: null, totalUpperBoundWei: '8081760000000' },
    },
  } });
  it('classifies every fee line: components, the included route total, and the gas ceiling', () => {
    const result = project(live, now, bridge);
    expect(result.steps[0]).toMatchObject({ input: '0.5 USDC', result: '0.495897 USDC', minimum: '0.495897 USDC', provider: 'Across', slippage: '1.00%' });
    expect(result.fees.map(f => [f.label, f.value, f.treatment])).toEqual([['Maximum network fee', '0.00000808176 ETH', 'CEILING'], ['Destination delivery fee', '0.004053 USDC', 'COMPONENT'],
      ['Bridge relayer fee', '0.00005 USDC', 'COMPONENT'], ['Route fee total', '0.004103 USDC', 'INCLUDED']]);
  });
  it('never double counts: the route fee is already in the quoted output, the gas ceiling is not an estimate, and nothing is summed across assets', () => {
    const costs = payableCosts(project(live, now, bridge).fees);
    expect(costs).toEqual({ additional: [], ceilings: ['0.00000808176 ETH'], unknown: [], unclassified: 0,
      flofiFee: { value: 'Not charged', note: expect.stringContaining('not charged at this time'), recorded: false } });
    expect(JSON.stringify(costs)).not.toMatch(/0\.008206|0\.004103/);
  });
  it('estimates add up exactly per asset while ceilings stay apart; an unclassified line is reported, never summed', () => {
    expect(payableCosts([{ label: 'Estimated network fee', value: '0.000005 SOL', treatment: 'ADDITIONAL' }, { label: 'Account deposits', value: '0.00203928 SOL', treatment: 'ADDITIONAL' },
      { label: 'Maximum network fee', value: '0.0001 ETH', treatment: 'CEILING' }, { label: 'Mystery', value: '1 USDC' }]))
      .toMatchObject({ additional: ['0.00204428 SOL'], ceilings: ['0.0001 ETH'], unknown: [], unclassified: 1 });
  });
  it('the universal route records FloFi\'s 0.1% as an obligation (not collected on-chain), never as an additional payment', () => {
    expect(payableCosts([{ label: 'FloFi fee (0.1% obligation)', value: '0.0005 USDC', note: 'Recorded as an obligation when the run reconciles; not collected on-chain yet.', treatment: 'OBLIGATION' },
      { label: 'Maximum network fee', value: '0.00001 ETH', treatment: 'CEILING' }])).toMatchObject({ additional: [], ceilings: ['0.00001 ETH'], flofiFee: { value: '0.0005 USDC', recorded: true } });
  });
  it('names the execution-boundary refusals that used to fall through to the generic simulation text', () => {
    for (const code of ['ROUTE_CHANGED', 'ROUTER_STATE_CHANGED_REVIEW_REQUIRED', 'ROUTER_REQUOTE_REQUIRED', 'QUOTE_CHANGED_REVIEW_REQUIRED', 'ROUTER_GAS_CHANGED_REVIEW_REQUIRED'])
      expect(simulationError(code), code).toBe('The provider quote or the on-chain state changed after your Review, so nothing was sent. Get a fresh quote and review it again.');
    expect(simulationError('ROUTER_ROUTE_REVALIDATION_UNAVAILABLE')).toContain('could not re-check the route');
    expect(simulationError('ROUTER_SUBMISSION_UNKNOWN_OBSERVE_EXISTING')).toContain('never sends it again');
    expect(simulationError('ROUTER_WALLET_HANDOFF_NOT_AUTHORIZED')).toContain('no longer authorized');
    expect(simulationError('ROUTER_SEMANTIC_REVISION_CHANGED')).toContain('workflow or its reviewed transaction changed');
    expect(simulationError('ROUTER_REVIEW_EXPIRED')).toBe('This result has expired. Refresh the simulation before continuing.');
  });
});

describe('BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 account-specific owner refusals', () => {
  it('names the actual account kind instead of calling every code-bearing account a smart contract account', () => {
    expect(simulationError('OWNER_NOT_EOA')).toMatch(/smart contract wallet \(for example a Safe\).*MetaMask Smart Account/);
    expect(simulationError('OWNER_DELEGATION_UNVERIFIED')).toMatch(/EIP-7702.*not verified/);
    // BUILD-FLOFI-7702-TRANSFER-001: MetaMask Smart Accounts transfer; a transfer refusal now names only contract wallets and unverified delegates.
    expect(simulationError('TRANSFER_OWNER_NOT_EOA')).toMatch(/^This address is a smart contract wallet \(for example a Safe\), so it cannot send this transfer itself\..*MetaMask Smart Account/);
    expect(simulationError('TRANSFER_OWNER_NOT_EOA')).not.toMatch(/does not use for transfers yet/);
    expect(simulationError('TRANSFER_OWNER_DELEGATION_UNVERIFIED')).toMatch(/EIP-7702.*not verified/);
    for (const code of ['OWNER_NOT_EOA', 'OWNER_DELEGATION_UNVERIFIED', 'TRANSFER_OWNER_NOT_EOA', 'TRANSFER_OWNER_DELEGATION_UNVERIFIED']) expect(simulationError(code)).toMatch(/Nothing was simulated or sent\.$/);
    expect(simulationError('TRANSFER_SMART_ACCOUNT_NETWORK_UNSUPPORTED')).toMatch(/^MetaMask Smart Accounts can send transfers on supported mainnets\..*Nothing was simulated or sent\.$/);
    expect(simulationError('TRANSFER_OWNER_ACCOUNT_CHANGED_REVIEW_REQUIRED')).toMatch(/account type changed since your Review.*nothing was sent\. Simulate and review again\.$/);
  });
});

describe('BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: runtime availability still being checked', () => {
  it('is unknown, never "not available": no blocker until the runtime answered, then the answer decides', () => {
    const checking = project(snapshot('public', { run: null, available: false, availabilityKnown: false }));
    expect(checking.status).not.toBe('blocked');
    expect(checking.message).toBe(SIMULATION_AVAILABILITY_CHECKING);
    expect(checking.warnings).toEqual([]);
    expect(simulationStatusPresentation(checking, false, false).label).not.toBe('Cannot proceed');
    // Once answered, a runtime that does not serve this workflow is still said to be unavailable (nothing is relaxed).
    const answered = project(snapshot('public', { run: null, available: false, availabilityKnown: true }));
    expect(answered.status).toBe('blocked');
    expect(answered.message).toBe('Simulation is not available for this workflow on the current network.');
    // A refusal is never hidden behind "checking".
    expect(project(snapshot('public', { run: null, available: false, availabilityKnown: false, error: 'SIMULATION_FAILED' })).status).toBe('blocked');
  });
  it('never applies to a recorded run or record: its verdict, binding and expiry checks still decide (flofi-security/flofi-workflow review)', () => {
    const recorded = project(snapshot('public', { ...publicSource().state, available: false, availabilityKnown: false }));
    expect(recorded.status).toBe('blocked');
    expect(recorded.message).not.toBe(SIMULATION_AVAILABILITY_CHECKING);
  });
  it('nothing is approvable while availability is being checked, even with a ready authorization', () => {
    const fixture = reviewFixture();
    const checking = { kind: 'public', state: { ...(fixture.source.state as object), run: null, available: false, availabilityKnown: false } } as unknown as SimulationSource;
    const review = projectReview(fixture.workflow, fixture.context, checking, { ...fixture.authorization, accepted: true }, fixture.wallet, reviewNow);
    expect(review.status).toBe('blocked'); expect(review.canApprove).toBe(false); expect(review.bindingValid).toBe(false);
    const recorded = { kind: 'public', state: { ...(fixture.source.state as object), available: false, availabilityKnown: false } } as unknown as SimulationSource;
    const withRun = projectReview(fixture.workflow, fixture.context, recorded, fixture.authorization, fixture.wallet, reviewNow);
    expect(withRun.canApprove).toBe(false); expect(withRun.bindingValid).toBe(false);
  });
});

// V2-QA-005: with FLOFI_EXECUTION_PAUSED, prepare and review succeeded (the run AUTHORIZED) and only the wallet request was refused, yet the Editor
// said "Simulation failed". The pause is now said as such.
describe('V2-QA-005 an execution pause is never a failed simulation', () => {
  it('words both pause codes as a paused server and labels them Execution unavailable', () => {
    for (const code of ['EXECUTION_PAUSED', 'EXECUTION_PAUSE_CONFIGURATION_INVALID']) {
      expect(simulationError(code)).toBe(EXECUTION_PAUSED_MESSAGE);
      const presented = simulationStatusPresentation({ status: 'blocked', message: simulationError(code), expiresAt: null, steps: [{} as never], fees: [], warnings: [] });
      expect(presented).toEqual({ label: 'Execution unavailable', message: EXECUTION_PAUSED_MESSAGE, tone: 'blocked' });
    }
    // A real simulation failure keeps its own label.
    expect(simulationStatusPresentation({ status: 'blocked', message: simulationError('SIMULATION_FAILED'), expiresAt: null, steps: [{} as never], fees: [], warnings: [] }).label)
      .toBe('Simulation failed');
  });
});
