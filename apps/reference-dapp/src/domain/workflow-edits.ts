// SPDX-License-Identifier: AGPL-3.0-only
import { createBaseSepoliaReviewContext, type ReviewContext } from '@defi-workflow-engine/reference-linter';
import { SOLANA_LENDING_DEFAULT_POSITION } from '@defi-workflow-engine/workflow-contracts';
import type { Command } from './commands';
import type { CryptoActionInput } from './crypto-action-picker';
import type { Workflow } from './initial-workflow';
import { parseHumanAmount } from './swap-authoring';
import { workflowSteps, type WorkflowStep } from './workflow-steps';

/**
 * BUILD-COPILOT-002: typed edit commands for existing steps. AI-agnostic. The caller first validates the new values as a
 * complete authoring command for the same kind of step (the Copilot does so through the exact grammar); this module only
 * maps that validated input onto the edit command the canvas already uses for that node. The editor reducer still owns
 * every IR change, and nothing changes until the user applies the resulting proposal.
 */
export type EditRefusal = 'UNKNOWN_STEP' | 'STEP_NOT_EDITABLE' | 'STEP_KIND_MISMATCH' | 'SWAP_TOKENS_OR_NETWORK_FIXED' | 'ONE_CHANGE_AT_A_TIME' | 'NO_CHANGE'
  | 'FIRST_STEP_PROTECTED' | 'LAST_STEP_PROTECTED' | 'COMPOSITION_STEP_PROTECTED' | 'STEP_HAS_DEPENDANTS' | 'STEP_LOCKED'
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: an edit of a Kamino Lend / Jupiter Lend step that would move it to another protocol or market unasked. */
  | 'LENDING_TARGET_FIXED';
/**
 * What the authoring explicitly named (the request's own words, never a default filled in by a planner). Only a named protocol or market may move a
 * Solana lending step there; everything else keeps the step's own protocol and market.
 */
export type EditNamed = { readonly protocol?: boolean; readonly market?: boolean };
export type EditPlan = { readonly ok: true; readonly command: Command } | { readonly ok: false; readonly code: EditRefusal };
const refuse = (code: EditRefusal): EditPlan => ({ ok: false, code });

/** The edit command (or AUTHOR_LENDING re-authoring) that applies `authoring`'s validated input to step `nodeId`. */
export function editCommandFor(workflow: Workflow, context: ReviewContext, nodeId: string, authoring: Command, named: EditNamed = {}): EditPlan {
  const step = workflowSteps(workflow, context).find(item => item.nodeId === nodeId);
  if (!step) return refuse('UNKNOWN_STEP');
  const base = { source: authoring.source, baseRevision: authoring.baseRevision };
  const detail = step.detail;
  switch (detail.type) {
    case 'LENDING_COMPOSITION': return authoring.type === 'AUTHOR_LENDING' ? { ok: true, command: authoring } : refuse('STEP_KIND_MISMATCH');
    case 'AAVE': {
      const expected = { SUPPLY: 'ADD_SUPPLY', BORROW: 'ADD_BORROW', REPAY: 'ADD_REPAY' }[detail.operation];
      if (authoring.type !== expected || !('input' in authoring)) return refuse('STEP_KIND_MISMATCH');
      const type = ({ SUPPLY: 'SET_SUPPLY', BORROW: 'SET_BORROW', REPAY: 'SET_REPAY' } as const)[detail.operation];
      return { ok: true, command: { ...base, type, nodeId, input: (authoring as Extract<Command, { type: 'ADD_SUPPLY' }>).input } };
    }
    case 'AAVE_WITHDRAW': return authoring.type === 'ADD_WITHDRAW' ? { ok: true, command: { ...base, type: 'SET_WITHDRAW', nodeId, input: authoring.input } } : refuse('STEP_KIND_MISMATCH');
    case 'SOLANA_SWAP': return authoring.type === 'ADD_SOLANA_SWAP' ? { ok: true, command: { ...base, type: 'SET_SOLANA_SWAP', nodeId, input: authoring.input } } : refuse('STEP_KIND_MISMATCH');
    case 'UNIVERSAL_BRIDGE': case 'ROUTER':
      if (authoring.type === 'ADD_UNIVERSAL_BRIDGE') return { ok: true, command: { ...base, type: 'SET_UNIVERSAL_BRIDGE', nodeId, input: authoring.input } };
      return authoring.type === 'ADD_ROUTER_BRIDGE' ? { ok: true, command: { ...base, type: 'SET_ROUTER_BRIDGE', nodeId, input: authoring.input } } : refuse('STEP_KIND_MISMATCH');
    case 'UNISWAP_LIQUIDITY': return authoring.type === 'ADD_UNISWAP_LIQUIDITY' ? { ok: true, command: { ...base, type: 'SET_UNISWAP_LIQUIDITY', nodeId, input: authoring.input } }
      : refuse('STEP_KIND_MISMATCH');
    case 'ORCA_LIQUIDITY': return authoring.type === 'ADD_SOLANA_LIQUIDITY' ? { ok: true, command: { ...base, type: 'SET_SOLANA_LIQUIDITY', nodeId, input: authoring.input } }
      : refuse('STEP_KIND_MISMATCH');
    case 'EVM_SWAP': return evmSwapEdit(step, detail, authoring, context, base);
    // BUILD-BASE-001: catalog-network swaps and positions (Base, Robinhood Chain) and catalog transfers take the Canvas's own edit commands.
    case 'CATALOG_SWAP': case 'CATALOG_LIQUIDITY': return authoring.type === 'ADD_CRYPTO_ACTION'
      ? { ok: true, command: { ...base, type: 'SET_CRYPTO_ACTION', nodeId, input: authoring.input } } : refuse('STEP_KIND_MISMATCH');
    case 'TRANSFER': return authoring.type === 'ADD_RH_TRANSFER' ? { ok: true, command: { ...base, type: 'SET_RH_TRANSFER', nodeId, input: authoring.input } }
      : refuse('STEP_KIND_MISMATCH');
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step takes the Canvas card's own edit, for the same operation only.
    case 'SOLANA_LENDING': return solanaLendingEdit(nodeId, detail, authoring, base, named);
    default: return refuse('STEP_NOT_EDITABLE');
  }
}

/**
 * A Kamino Lend / Jupiter Lend step edited through the card's own command, for the same operation. It stays in its protocol and market unless the
 * authoring explicitly names another one (`LENDING_TARGET_FIXED` otherwise: a planner's default never re-points a Repay or Withdraw elsewhere), and
 * what the edit does not mention is the step's own: a FULL repay / withdraw stays FULL, and an explicit position stays bound while the market is the
 * same (a position belongs to its own market, so a step moved to another market starts from the owner's DEFAULT position unless one is named).
 */
function solanaLendingEdit(nodeId: string, detail: Extract<WorkflowStep['detail'], { type: 'SOLANA_LENDING' }>, authoring: Command,
  base: Pick<Command, 'source' | 'baseRevision'>, named: EditNamed): EditPlan {
  if (authoring.type !== 'ADD_CRYPTO_ACTION' || authoring.input.selection.action !== detail.input.action || authoring.input.selection.protocol === undefined)
    return refuse('STEP_KIND_MISMATCH');
  const input = authoring.input, current = detail.input;
  const protocolChanged = input.selection.protocol !== current.protocol, marketChanged = input.selection.market !== current.marketId;
  if (protocolChanged && !named.protocol || marketChanged && !named.market) return refuse('LENDING_TARGET_FIXED');
  const kept: CryptoActionInput = { ...input };
  if (kept.amountMode === undefined && current.mode === 'FULL') kept.amountMode = 'FULL';
  if (kept.position === undefined && !protocolChanged && !marketChanged && current.position !== undefined && current.position !== SOLANA_LENDING_DEFAULT_POSITION)
    kept.position = current.position;
  return { ok: true, command: { ...base, type: 'SET_CRYPTO_ACTION', nodeId, input: kept } };
}

/** A Base or Base Sepolia swap node can change its amount or its slippage, one per proposal; never its tokens or network. */
function evmSwapEdit(step: WorkflowStep, detail: Extract<WorkflowStep['detail'], { type: 'EVM_SWAP' }>, authoring: Command, context: ReviewContext,
  base: Pick<Command, 'source' | 'baseRevision'>): EditPlan {
  // BUILD-BASE-001: another Base pair is a catalog swap, i.e. other tokens: this swap's tokens stay fixed, as before.
  if (authoring.type === 'ADD_CRYPTO_ACTION' && detail.network === 'Base') return refuse('SWAP_TOKENS_OR_NETWORK_FIXED');
  if (authoring.type !== 'ADD_SWAP' && authoring.type !== 'ADD_TESTNET_SWAP') return refuse('STEP_KIND_MISMATCH');
  const testnet = detail.network === 'Base Sepolia';
  if ((authoring.type === 'ADD_TESTNET_SWAP') !== testnet || authoring.direction !== `${detail.from}_TO_${detail.to}`) return refuse('SWAP_TOKENS_OR_NETWORK_FIXED');
  const units = (amount: string) => parseHumanAmount(amount, detail.from, testnet ? createBaseSepoliaReviewContext() : context);
  const amountChanged = units(authoring.amount) !== units(detail.amount), slippageChanged = Number(authoring.slippage) !== Number(detail.slippage);
  if (amountChanged && slippageChanged) return refuse('ONE_CHANGE_AT_A_TIME');
  if (amountChanged) return { ok: true, command: { ...base, type: 'SET_SWAP_AMOUNT', nodeId: step.nodeId, amount: authoring.amount } };
  if (slippageChanged) return { ok: true, command: { ...base, type: 'SET_SLIPPAGE', nodeId: step.nodeId, slippage: authoring.slippage } };
  return refuse('NO_CHANGE');
}

/**
 * `REMOVE` for a step the canvas could delete, or the reason it cannot be removed. BUILD-SOLANA-MAINNET-001 (requirement D): every action can be
 * removed, as on the Canvas (linked steps that cannot run without it go with it, and Undo restores them); only the starting template is not an action.
 */
export function removeCommandFor(workflow: Workflow, context: ReviewContext, nodeId: string, baseRevision: number): EditPlan {
  const step = workflowSteps(workflow, context).find(item => item.nodeId === nodeId);
  if (!step) return refuse('UNKNOWN_STEP');
  if (step.removable) return { ok: true, command: { type: 'REMOVE', nodeId, source: 'CHAT', baseRevision } };
  return refuse('FIRST_STEP_PROTECTED');
}
