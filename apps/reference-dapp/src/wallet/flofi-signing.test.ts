// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTH-WALLETS-001: the shared signing contract: strict bindings and summaries, and failure classes that never call a possible
// signature a refusal.
import { describe, expect, it } from 'vitest';
import { EXTERNAL_STEP_REFUSALS } from '../workflow-runs/external-step';
import { classifySigningFailure, floFiWalletMessage, FLOFI_WALLET_MESSAGES, isSigningFlow, parseSigningContext, parseSigningHeader, parseSigningSummary, PRE_SIGNATURE_CODES, signingContextOf, signingHeaderValue, SIGNING_FLOWS, FLOFI_WALLET_EVM_CHAIN_IDS, FLOFI_WALLET_SOLANA_CHAIN,
  backendFlowOf, explicitSigningContext, floFiRefusalCode, isExplicitSigningFlow, isWorkflowGroupFlow, liquiditySigningContext, requiresDeliveryRow, routerSigningContext,
  type SigningFlow } from './flofi-signing';
import { FLOWS, isFlowName } from '../../backend/flows';
import { ROUTER_NETWORK_OPTIONS, routerNetworksOf } from '../domain/router-authoring';

const RUN = 'bas-' + 'a'.repeat(24);
describe('signing binding', () => {
  it('lists exactly the flows FloFi Wallet can bind, by run namespace', () => {
    // Owner requirement (FloFi Wallet + Circle): the due Circle-paid group of a workflow run on Base, Arbitrum One or Ethereum.
    expect(Object.keys(SIGNING_FLOWS).sort()).toEqual(['arbitrum-circle-gas', 'arbitrum-mainnet-transfer', 'arbitrum-swap', 'base-circle-gas', 'base-mainnet-transfer', 'base-swap',
      'ethereum-circle-gas', 'ethereum-mainnet-transfer', 'ethereum-swap', 'jupiter-swap', 'robinhood-mainnet-transfer', 'robinhood-swap', 'solana-transfer',
      // BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P03): the universal router's Solana-source bridge (Relay and Mayan).
      'universal-solana-bridge',
      // P05 (the owner's functional parity for FloFi Wallet): EVM bridges, Aave V3, Uniswap v3 liquidity, Solana lending and Orca mainnet liquidity.
      'universal-evm-bridge', 'crosschain-router', 'crosschain-router-base-to-robinhood', 'crosschain-router-robinhood-to-base', 'crosschain-router-arbitrum-to-robinhood',
      'crosschain-router-robinhood-to-arbitrum', 'crosschain-router-arbitrum-to-base', 'crosschain-router-ethereum-to-base', 'crosschain-router-base-to-ethereum',
      'crosschain-router-ethereum-to-arbitrum', 'crosschain-router-arbitrum-to-ethereum', 'crosschain-router-ethereum-to-robinhood', 'crosschain-router-robinhood-to-ethereum',
      'base-aave', 'arbitrum-aave', 'ethereum-aave', 'robinhood-liquidity', 'base-liquidity', 'arbitrum-liquidity', 'ethereum-liquidity', 'robinhood-liquidity-position',
      'base-liquidity-position', 'arbitrum-liquidity-position', 'ethereum-liquidity-position', 'kamino-lending', 'jupiter-lend', 'orca-liquidity-mainnet',
      // P05: a workflow run's Solana Batch Payment, and the owner's cancellation of a signed operation FloFi never relayed.
      'solana-batch-payment', 'base-operation-revoke', 'arbitrum-operation-revoke', 'ethereum-operation-revoke',
      // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): a workflow run's due Solana step, one transaction per confirmation.
      'solana-workflow-step',
      // MASTER-002 (P01): a workflow run's due batch, one transaction of an already upgraded address to itself, on each FloFi mainnet.
      'base-wallet-batch', 'arbitrum-wallet-batch', 'ethereum-wallet-batch', 'robinhood-wallet-batch',
      // MASTER-002 (P02): and the first operation of an address never upgraded, paid in its own ETH, with its cancellation on Robinhood Chain.
      'base-first-use', 'arbitrum-first-use', 'ethereum-first-use', 'robinhood-first-use', 'robinhood-operation-revoke',
      // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P02): Jupiter Perps on Solana mainnet.
      'jupiter-perps'].sort());
    // Its runs are inferred from their own namespace, and it signs only with FloFi's own durable row of the run.
    expect(signingContextOf('jperp-' + 'a'.repeat(32), 'jupiter-perps')).toEqual({ flow: 'jupiter-perps', runId: 'jperp-' + 'a'.repeat(32) });
    expect(requiresDeliveryRow('jupiter-perps')).toBe(true);
    // A workflow run id is never guessed into a Circle flow (its network is named by `circleSigningContext`).
    expect(signingContextOf('wfr_' + 'a'.repeat(26), 'workflow-run')).toEqual({ flow: 'workflow-run', runId: 'wfr_' + 'a'.repeat(26) });
    // Mainnet only: the Devnet flows are not FloFi Wallet flows (their runs fall back to their own name, which is refused).
    for (const flow of ['solana-devnet-swap', 'solana-devnet-transfer', 'base-sepolia-swap', 'robinhood-transfer']) expect(isSigningFlow(flow)).toBe(false);
    expect([...FLOFI_WALLET_EVM_CHAIN_IDS].sort((a, b) => a - b)).toEqual([1, 4663, 8453, 42161]);
    expect(FLOFI_WALLET_SOLANA_CHAIN).toBe('solana:mainnet');
    expect(isSigningFlow('robinhood-transfer')).toBe(false);
    expect(signingContextOf(RUN, 'base-sepolia-swap')).toEqual({ flow: 'base-swap', runId: RUN });
    expect(signingContextOf('pub-' + 'a'.repeat(24), 'base-sepolia-swap')).toEqual({ flow: 'base-sepolia-swap', runId: 'pub-' + 'a'.repeat(24) });
    expect(signingContextOf('rhx-' + 'a'.repeat(32), 'robinhood-transfer').flow).toBe('robinhood-transfer');
    expect(signingContextOf('jupiter-' + 'a'.repeat(32), 'jupiter-swap').flow).toBe('jupiter-swap');
    expect(signingContextOf('orca-' + 'a'.repeat(32), 'solana-devnet-swap').flow).toBe('solana-devnet-swap');
  });
  it('parses bindings strictly and round-trips the relay header', () => {
    expect(parseSigningContext({ flow: 'base-swap', runId: RUN })).toEqual({ flow: 'base-swap', runId: RUN });
    for (const value of [null, { flow: 'base-swap' }, { flow: 'base-swap', runId: RUN, extra: 1 }, { flow: 'Base', runId: RUN }, { flow: 'base-swap', runId: 'bas:1' }])
      expect(parseSigningContext(value)).toBeNull();
    expect(parseSigningHeader(signingHeaderValue({ flow: 'base-swap', runId: RUN }))).toEqual({ flow: 'base-swap', runId: RUN });
    expect(parseSigningHeader(`base-swap:${RUN}:x`)).toBeNull();
    expect(parseSigningHeader(null)).toBeNull();
  });
  it('accepts a summary only in its exact shape', () => {
    const summary = { flow: 'base-swap', runId: RUN, network: 'Base', chain: 'eip155:8453', realFunds: true, action: 'Swap', owner: '0x' + '1'.repeat(40),
      lines: [{ label: 'You pay', value: '1 USDC' }], expiresAt: '2026-10-31T12:00:00.000Z' };
    expect(parseSigningSummary(summary)).toEqual(summary);
    expect(parseSigningSummary({ ...summary, flow: 'robinhood-transfer' })).toBeNull();
    expect(parseSigningSummary({ ...summary, runId: 'rhs-' + 'a'.repeat(24) })).toBeNull();
    expect(parseSigningSummary({ ...summary, lines: [{ label: 'x', value: 'line\nbreak' }] })).toBeNull();
    expect(parseSigningSummary({ ...summary, lines: [{ label: 'x', value: 'y', extra: 1 }] })).toBeNull();
  });
});

describe('P05: explicit bindings, never inferred from a shared run id', () => {
  const hex = 'a'.repeat(32), names = Object.keys(SIGNING_FLOWS) as SigningFlow[];
  it('a namespace two flows share is never guessed: inference returns the caller\'s own name, which FloFi Wallet refuses', () => {
    for (const prefix of ['xuni', 'xroute', 'orcalp', 'balp', 'arlp', 'etlp', 'rhlp']) {
      const inferred = signingContextOf(`${prefix}-${hex}`, 'unbound');
      // The Solana source of the universal router is the one flow that was inferred before P05 (its store runs only for a Solana session).
      expect(inferred.flow, prefix).toBe(prefix === 'xuni' ? 'universal-solana-bridge' : 'unbound');
    }
    // Every flow whose namespace matches another flow's is explicit, except that one.
    const sample = (flow: SigningFlow) => `${SIGNING_FLOWS[flow].run.source.slice(1).split(/[-_]/)[0]}`;
    for (const flow of names.filter(name => !isWorkflowGroupFlow(name)))
      if (names.some(other => other !== flow && !isWorkflowGroupFlow(other) && sample(other) === sample(flow))) expect(isExplicitSigningFlow(flow) || flow === 'universal-solana-bridge', flow).toBe(true);
  });
  it('binds only a listed flow and a run of its own namespace; a testnet, Devnet or group flow has no binding', () => {
    expect(explicitSigningContext('universal-evm-bridge', `xuni-${hex}`)).toEqual({ flow: 'universal-evm-bridge', runId: `xuni-${hex}` });
    for (const [flow, id] of [['universal-evm-bridge', `xroute-${hex}`], ['crosschain-router-testnet', `xroute-${hex}`], ['orca-liquidity', `orcalp-${hex}`], ['base-circle-gas', 'wfr_' + 'a'.repeat(26)],
      ['solana-batch-payment', 'wfr_' + 'a'.repeat(26)], ['nonsense', `xuni-${hex}`], ['universal-evm-bridge', `xuni-${hex}0`]] as const) expect(explicitSigningContext(flow, id), flow).toBeNull();
  });
  it('names the certified Router\'s own route, every mainnet one and never the testnet one', () => {
    for (const network of routerNetworksOf('mainnet')) {
      const context = routerSigningContext(`xroute-${hex}`, network);
      expect(context?.flow).toBe(network === 'mainnet' ? 'crosschain-router' : `crosschain-router-${network}`);
      expect(ROUTER_NETWORK_OPTIONS[network].environment).toBe('mainnet');
    }
    for (const network of [...routerNetworksOf('testnet'), 'base', '', '../mainnet']) expect(routerSigningContext(`xroute-${hex}`, network), network).toBeNull();
  });
  it('names a Uniswap run by its reviewed network and by what it does', () => {
    for (const [chainId, network, prefix] of [[8453, 'base', 'balp'], [42161, 'arbitrum', 'arlp'], [1, 'ethereum', 'etlp'], [4663, 'robinhood', 'rhlp']] as const) {
      expect(liquiditySigningContext(`${prefix}-${hex}`, chainId, 'open')?.flow).toBe(`${network}-liquidity`);
      expect(liquiditySigningContext(`${prefix}-${hex}`, chainId, 'position')?.flow).toBe(`${network}-liquidity-position`);
      // Another network's run id, or a testnet.
      expect(liquiditySigningContext(`${prefix}-${hex}`, chainId === 1 ? 8453 : 1, 'open')).toBeNull();
      expect(liquiditySigningContext(`${prefix}-${hex}`, 84532, 'open')).toBeNull();
    }
  });
  it('every flow maps to a real durable flow of the backend; the P05 ones require its row for the delivery check, the earlier ones keep their rule', () => {
    for (const flow of names.filter(name => !isWorkflowGroupFlow(name))) {
      const durable = backendFlowOf(flow);
      expect(isFlowName(durable), flow).toBe(true);
      // The same run namespace on both sides: a run the backend never writes under that flow is never bound to it.
      if (requiresDeliveryRow(flow) && isFlowName(durable)) expect(FLOWS[durable].runId.test(SIGNING_FLOWS[flow].run.source.slice(1, -1).replace('[a-f0-9]{32}', hex)), flow).toBe(true);
    }
    expect([backendFlowOf('universal-evm-bridge'), backendFlowOf('universal-solana-bridge'), backendFlowOf('base-liquidity-position'), backendFlowOf('base-liquidity'), backendFlowOf('base-swap')])
      .toEqual(['crosschain-universal', 'crosschain-universal', 'base-liquidity', 'base-liquidity', 'base-swap']);
    const earlier = ['arbitrum-mainnet-transfer', 'arbitrum-swap', 'base-mainnet-transfer', 'base-swap', 'ethereum-mainnet-transfer', 'ethereum-swap', 'jupiter-swap', 'robinhood-mainnet-transfer',
      'robinhood-swap', 'solana-transfer', 'universal-solana-bridge'];
    expect(names.filter(name => !isWorkflowGroupFlow(name) && !requiresDeliveryRow(name)).sort()).toEqual(earlier);
    // A workflow run's own groups are read from the tenant's run store, never from an execution row.
    expect(names.filter(name => isWorkflowGroupFlow(name) && requiresDeliveryRow(name))).toEqual([]);
    expect(requiresDeliveryRow('crosschain-router-testnet')).toBe(false); // Not a signing flow: refused by name long before this check.
  });
  it('a FloFi Wallet refusal (4100 or 4200) keeps its own code; a decline, another wallet\'s refusal and an unknown outcome have none', () => {
    const refusal = (code: number, message: string) => Object.assign(new Error(message), { code });
    expect(floFiRefusalCode(refusal(4100, 'FLOFI_WALLET_NO_MATCHING_REVIEW'))).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
    expect(floFiRefusalCode(refusal(4200, 'FLOFI_WALLET_FLOW_NOT_SUPPORTED'))).toBe('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
    for (const cause of [refusal(4001, 'FLOFI_WALLET_REJECTED'), refusal(4100, 'The requested account has not been authorized by the user.'), refusal(4100, 'FLOFI_WALLET_SUBMISSION_UNKNOWN'),
      refusal(-32603, 'FLOFI_WALLET_NO_MATCHING_REVIEW'), new Error('FLOFI_WALLET_NO_MATCHING_REVIEW'), null, undefined, 'x']) expect(floFiRefusalCode(cause)).toBeNull();
  });
});

describe('failure classes (spec §5)', () => {
  it('maps only a cancel before Sign to a rejection, proven pre-signature refusals to refusals, and everything else to unknown', () => {
    expect(classifySigningFailure('FLOFI_WALLET_REJECTED')).toBe('rejected');
    for (const code of ['FLOFI_WALLET_NO_MATCHING_REVIEW', 'FLOFI_WALLET_FLOW_NOT_SUPPORTED', 'WALLET_UNLOCK_REQUIRED', 'SIGN_REQUEST_INVALID'])
      expect(classifySigningFailure(code)).toBe('refused');
    // The attempt was already signed once: whatever happened to that signature is unknown, so it is never treated as "nothing signed".
    for (const code of ['FLOFI_WALLET_ALREADY_SIGNED', 'FLOFI_WALLET_CLOSED', 'MANAGED_ACTIVITY_NOT_COMPLETED', 'MANAGED_RESPONSE_INVALID', 'FLOFI_WALLET_SUBMISSION_UNKNOWN', '', 'anything'])
      expect(classifySigningFailure(code)).toBe('unknown');
    expect(PRE_SIGNATURE_CODES.has('FLOFI_WALLET_REJECTED')).toBe(false);
  });
  it('classifies every live developer approval re-check as a refusal, never as a possible signature', () => {
    // Otherwise a step refused before signing would be reported UNKNOWN and left UNCERTAIN although nothing was signed.
    for (const code of EXTERNAL_STEP_REFUSALS) expect(classifySigningFailure(code)).toBe('refused');
  });
  it('has owner-facing text for every product-side code, without wording that reads as a decline for an unknown outcome', () => {
    for (const code of ['FLOFI_WALLET_NOT_OPEN', 'FLOFI_WALLET_LOCKED', 'FLOFI_WALLET_FLOW_NOT_SUPPORTED', 'FLOFI_WALLET_SUBMISSION_UNKNOWN', 'FLOFI_WALLET_SIGNATURE_UNKNOWN'])
      expect(floFiWalletMessage(code)).toBeTruthy();
    expect(FLOFI_WALLET_MESSAGES.FLOFI_WALLET_FLOW_NOT_SUPPORTED).toBe('FloFi Wallet can\'t sign this action yet — use MetaMask, Phantom or Solflare.');
    expect(FLOFI_WALLET_MESSAGES.FLOFI_WALLET_SUBMISSION_UNKNOWN).not.toMatch(/reject|declin|denied|cancel/i);
    expect(floFiWalletMessage('UNLISTED')).toBeNull();
  });
});
