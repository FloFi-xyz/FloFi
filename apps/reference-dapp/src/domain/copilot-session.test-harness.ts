// SPDX-License-Identifier: AGPL-3.0-only
import { parseLocalCommand, type Command } from './commands';
import { editorReducer, initialEditor } from './editor';
import type { Workflow } from './initial-workflow';
import { describeProposal } from './proposal';
import { buildCopilotFacts, type CopilotFacts, type CopilotFactsInput } from './copilot-answers';
import { closeSegment, emptyConversation, finishTurn, observeWorkflow, proposalApplied, recordProposal, startTurn, type CopilotConversation, type CopilotEnvironment,
  type CopilotLearning, type CopilotReply, type CopilotRequestV2, type CopilotResultV2, type CopilotVerified, type PortfolioReadResult, type ReplyLearning } from './copilot-conversation';
import type { ConditionFacts } from './condition-authoring';
import type { ConditionRead } from './copilot-conversation';
import { applyCommand, buildWorkflow, contextFor, TEST_WALLET } from './copilot-test-fixtures';
import type { PendingAgentCapability } from './agent-rollout';
import type { SavedRecipient } from './saved-recipients';
import { POOL_READS_PER_TURN, type PoolPriceRead, type PoolRef } from './pool-range';
import type { CopilotLendingFacts, CopilotLendingRead } from './solana-lending-copilot';
import type { CopilotMarketFacts, CopilotMarketRead } from './market-intelligence-chat';
import { yieldReadKey, type YieldAnswer, type YieldFacts, type YieldRead } from './yield-chat';

/**
 * Test-only: drives the real conversation engine the way the Copilot panel does — "explain" and the exact grammar
 * first, then the engine — with a scripted model and the real editor for Apply. No network, no wallet, no execution.
 */
export type ModelAnswer = Record<string, unknown> | { readonly failure: string; readonly retryAfterSeconds?: number } | ((request: CopilotRequestV2) => CopilotResultV2);
export type TurnRecord = { readonly text: string; readonly reply: CopilotReply | null; readonly local: 'EXACT' | 'ENGINE' | null; readonly request: CopilotRequestV2 | null;
  readonly workflowBefore: Workflow; readonly workflowAfter: Workflow };
export class CopilotSession {
  workflow: Workflow;
  pending: { command: Command; diff: readonly string[] } | null = null;
  state: CopilotConversation = emptyConversation();
  wallet: string | null;
  walletChainId: string | null = 'eip155:84532';
  facts: Partial<Omit<CopilotFactsInput, 'workflow' | 'context' | 'pending'>> = {};
  /** PR B: the verified Solana Devnet facts the browser hook would read (pool price, the wallet's FloFi positions, reconciled leftovers). */
  verified: CopilotVerified | undefined = undefined;
  /** BUILD-CHAT-LEARNING-001: the learning context the caller would pass (absent: learning disabled, the engine as before). */
  learning: CopilotLearning | undefined = undefined;
  /** Audit A9: agent rollouts to evaluate as owner-approved (absent: the product's approvals, i.e. none). */
  agentRollout: readonly PendingAgentCapability[] | undefined = undefined;
  /** P0 approved UX: the active interface language the web chat passes (absent: the engine as before). */
  interfaceLanguage: 'EN' | 'PT' | undefined = undefined;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: the signed-in account's Saved Recipients and whether the surface may save one (absent: none, as before). */
  recipients: readonly SavedRecipient[] | undefined = undefined;
  recipientWrites = false;
  /**
   * BUILD-P1: as the web chat — when FloFi asks for a pool's price, this scripted read-only reader answers and the same message is answered again with
   * the read (absent: a surface that cannot read pools). `poolRequests` records what FloFi asked for; `pools` the reads handed to it.
   */
  poolReader: ((ref: PoolRef) => PoolPriceRead) | undefined = undefined;
  pools: PoolPriceRead[] = [];
  readonly poolRequests: PoolRef[] = [];
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: as the web chat — when FloFi asks for a lending read (the owner's positions, a comparison), this scripted
   * read-only reader answers and the same message is answered again with it. `lendingRequests` records what FloFi asked for.
   */
  lendingReader: ((read: CopilotLendingRead) => CopilotLendingFacts) | undefined = undefined;
  lending: CopilotLendingFacts | undefined = undefined;
  readonly lendingRequests: CopilotLendingRead[] = [];
  /**
   * CG-004: as the web chat, when FloFi asks for a market read (a discovery, research on mints), this scripted read-only reader answers (merged into
   * the facts of this message) and the same message is answered again with it. `marketRequests` records what FloFi asked for.
   */
  marketReader: ((read: CopilotMarketRead) => CopilotMarketFacts) | undefined = undefined;
  market: CopilotMarketFacts | undefined = undefined;
  readonly marketRequests: CopilotMarketRead[] = [];
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04): as the web chat, when FloFi asks for the person's portfolio, this scripted read-only reader answers and the same message is answered again
   * with it (absent: a surface that reads none). `portfolioRequests` counts the reads; `accountKey` is the signed-in account's opaque scope.
   */
  portfolioReader: (() => PortfolioReadResult) | undefined = undefined;
  portfolio: PortfolioReadResult | undefined = undefined;
  portfolioRequests = 0;
  /** B03: as the web chat, when FloFi asks for yield markets, this scripted read-only reader answers and the same message is answered again with it (absent: a surface that reads none). */
  yieldReader: ((read: YieldRead) => YieldAnswer | string) | undefined = undefined;
  yields: YieldFacts | undefined = undefined;
  readonly yieldRequests: YieldRead[] = [];
  /** C04: as the web chat, when FloFi looks up what a condition names (markets, the owner's snapshot), this scripted read-only reader answers (absent: a surface that looks up nothing). */
  conditionReader: ((read: ConditionRead, previous?: Pick<ConditionFacts, 'markets' | 'portfolio'>) => Pick<ConditionFacts, 'markets' | 'portfolio'>) | undefined = undefined;
  conditions: Pick<ConditionFacts, 'markets' | 'portfolio'> | undefined = undefined;
  readonly conditionRequests: ConditionRead[] = [];
  accountKey: string | null | undefined = undefined;
  /** The time pool reads are judged fresh against (absent: now). */
  now: number | undefined = undefined;
  /** BUILD-FLOFI-UX-AUTOMATION-001: the device time zone the web chat sends (absent: UTC). */
  timezone: string | undefined = undefined;
  /** P10: the surface the turns come from (absent: none stated, as before). The web chat (`'WEB'`) draws FloFi's market and portfolio cards. */
  surface: 'WEB' | 'TELEGRAM' | 'WHATSAPP' | undefined = undefined;
  readonly turns: TurnRecord[] = [];
  constructor(setup: readonly string[] | Workflow = [], wallet: string | null = TEST_WALLET) {
    this.wallet = wallet;
    this.workflow = Array.isArray(setup) ? buildWorkflow(setup as readonly string[], wallet) : setup as Workflow;
  }
  get context() { return contextFor(this.workflow); }
  currentFacts(): CopilotFacts { return buildCopilotFacts({ workflow: this.workflow, context: this.context, pending: this.pending, ...this.facts }); }
  env(): CopilotEnvironment {
    return { workflow: this.workflow, context: this.context, wallet: this.wallet, walletChainId: this.walletChainId, pending: this.pending, facts: this.currentFacts(),
      ...this.verified ? { verified: this.verified } : {}, ...this.learning ? { learning: this.learning } : {}, ...this.agentRollout ? { agentRollout: this.agentRollout } : {}, ...this.interfaceLanguage ? { interfaceLanguage: this.interfaceLanguage } : {},
      ...this.recipients ? { recipients: this.recipients } : {}, ...this.recipientWrites ? { recipientWrites: true } : {},
      ...this.poolReader ? { poolReads: true } : {}, ...this.lendingReader ? { lendingReads: true } : {},
      ...this.portfolioReader ? { portfolioReads: true } : {}, ...this.portfolio ? { portfolioReport: this.portfolio } : {}, ...this.accountKey !== undefined ? { accountKey: this.accountKey } : {},
      ...this.conditionReader ? { conditionReads: true } : {}, ...this.conditions ? { conditionFacts: this.conditions } : {},
      ...this.yieldReader ? { yieldReads: true } : {}, ...this.yields ? { yieldFacts: this.yields } : {},
      ...this.marketReader ? { marketReads: true } : {}, ...this.market ? { marketFacts: this.market } : {}, ...this.now !== undefined ? { now: this.now } : {},
      ...this.timezone ? { timezone: this.timezone } : {}, ...this.surface ? { surface: this.surface } : {},
      ...this.pools.length || this.lending ? { verified: { orcaPrice: null, solanaOwner: null, orcaPositions: null, remaining: [], ...this.verified,
        ...this.pools.length ? { pools: [...this.pools] } : {}, ...this.lending ? { lending: this.lending } : {} } } : {} };
  }
  /** One read of the pool FloFi asked for, as the web chat makes it; null when this session has no reader. */
  private read(reply: CopilotReply): boolean {
    if (reply.yieldRead && this.yieldReader || reply.portfolioRead && this.portfolioReader) {
      if (reply.yieldRead && this.yieldReader) { const found = this.yieldReader(reply.yieldRead), key = yieldReadKey(reply.yieldRead); this.yieldRequests.push(reply.yieldRead); this.yields = [...this.yields ?? [], typeof found === 'string' ? { key, code: found } : { key, answer: found }]; }
      if (reply.portfolioRead && this.portfolioReader) { this.portfolioRequests++; this.portfolio = this.portfolioReader(); }
      return true;
    }
    if (reply.conditionRead && this.conditionReader) { this.conditionRequests.push(reply.conditionRead); this.conditions = this.conditionReader(reply.conditionRead, this.conditions); return true; }
    if (reply.marketRead && this.marketReader) { this.marketRequests.push(reply.marketRead); this.market = this.marketReader(reply.marketRead); return true; }
    if (reply.lendingRead && this.lendingReader) { this.lendingRequests.push(reply.lendingRead); this.lending = this.lendingReader(reply.lendingRead); return true; }
    if (!reply.pool || !this.poolReader) return false;
    this.poolRequests.push(reply.pool); this.pools.push(this.poolReader(reply.pool));
    return true;
  }
  propose(command: Command) {
    const before = { workflow: this.workflow, error: null };
    this.pending = { command, diff: describeProposal(before, editorReducer(before, command, this.context), command, this.context) };
  }
  /** One user message. `model` is what the scripted model returns if (and only if) the engine asks it. */
  say(text: string, model?: ModelAnswer, race?: (session: CopilotSession) => void): CopilotReply | null {
    const workflowBefore = this.workflow;
    if (text.toLowerCase() === 'explain') { this.pending = null; this.turns.push({ text, reply: null, local: 'EXACT', request: null, workflowBefore, workflowAfter: this.workflow }); return null; }
    try {
      const command = parseLocalCommand(text, this.workflow, this.context, this.wallet);
      this.propose(command);
      this.state = recordProposal(closeSegment(this.state), this.env(), command);
      this.turns.push({ text, reply: null, local: 'EXACT', request: null, workflowBefore, workflowAfter: this.workflow });
      return null;
    } catch { /* not an exact command: the engine decides */ }
    const before = this.state;
    let start = startTurn(before, text, this.env());
    // As the web chat: each pool the answer needs is read in turn (up to POOL_READS_PER_TURN for one message), then the same message is answered again.
    for (let reads = 0; start.kind === 'LOCAL' && reads < POOL_READS_PER_TURN && this.read(start.reply); reads++) start = startTurn(before, text, this.env());
    let reply: CopilotReply, request: CopilotRequestV2 | null = null;
    if (start.kind === 'LOCAL') { reply = start.reply; this.state = start.next; }
    else {
      request = start.request;
      if (model === undefined) throw new Error(`unexpected model call for: ${text}`);
      const result: CopilotResultV2 = typeof model === 'function' ? (model as (request: CopilotRequestV2) => CopilotResultV2)(start.request)
        : 'failure' in model ? { ok: false, code: model.failure as string, ...(model.retryAfterSeconds ? { retryAfterSeconds: model.retryAfterSeconds as number } : {}) }
        : { ok: true, intent: model };
      race?.(this);
      let finished = finishTurn(start.turn, result, this.env());
      for (let reads = 0; reads < POOL_READS_PER_TURN && this.read(finished.reply); reads++) finished = finishTurn(start.turn, result, this.env());
      reply = finished.reply; this.state = finished.next;
    }
    if (reply.command) this.propose(reply.command);
    this.turns.push({ text, reply, local: start.kind === 'LOCAL' ? 'ENGINE' : null, request, workflowBefore, workflowAfter: this.workflow });
    // As the web chat: a pool read serves the turn that asked for it only.
    if (this.poolReader) this.pools = [];
    if (this.lendingReader) this.lending = undefined;
    this.conditions = undefined;
    if (this.marketReader) this.market = undefined;
    if (this.portfolioReader) this.portfolio = undefined;
    this.yields = undefined;
    return reply;
  }
  apply(): ReplyLearning | null {
    if (!this.pending) throw new Error('nothing to apply');
    const command = this.pending.command;
    this.workflow = applyCommand(this.workflow, command); this.pending = null;
    // BUILD-CHAT-LEARNING-002: as the browser hook does — the engine hears that the user applied the proposal, then sees the workflow change.
    const applied = proposalApplied(this.state, this.env(), command);
    this.state = observeWorkflow(applied.next, this.env(), 'APPLIED').next;
    return applied.learning;
  }
  /** BUILD-CHAT-LEARNING-002: an edit on the canvas (not through the chat): the workflow changes and the engine observes it. */
  canvas(command: Command | ((workflow: Workflow) => Workflow)): ReplyLearning | null {
    this.workflow = typeof command === 'function' ? command(this.workflow) : applyCommand(this.workflow, command);
    const observed = observeWorkflow(this.state, this.env(), 'CANVAS');
    this.state = observed.next;
    return observed.learning;
  }
  dismiss() { this.pending = null; }
  reset() { this.workflow = initialEditor().workflow; this.pending = null; }
}

// Scripted model answers: exactly what a model may return, in the strict V2 shape.
type L = 'EN' | 'PT';
const head = (kind: string, language: L = 'EN') => ({ version: '2', language, kind });
export const NO_TARGET = { step: null, ordinal: null };
export const CHANGES = { amount: null, slippageBps: null, network: null, destinationNetwork: null, inputAsset: null, outputAsset: null, recipient: null, routing: null,
  deposits: [], rangeUnit: null, lower: null, upper: null };
export const intent = {
  action: (action: Record<string, unknown>, language: L = 'EN', reuse: unknown = null) => ({ ...head('ACTION', language), action, reuse }),
  composition: (actions: unknown[], language: L = 'EN') => ({ ...head('COMPOSITION', language), actions }),
  edit: (changes: Record<string, unknown>, target: Record<string, unknown> = NO_TARGET, language: L = 'EN') => ({ ...head('EDIT', language), target: { ...NO_TARGET, ...target }, changes: { ...CHANGES, ...changes } }),
  repeat: (changes: Record<string, unknown> = {}, target: Record<string, unknown> = NO_TARGET, language: L = 'EN') => ({ ...head('REPEAT', language), target: { ...NO_TARGET, ...target }, changes: { ...CHANGES, ...changes } }),
  remove: (target: Record<string, unknown> = NO_TARGET, language: L = 'EN') => ({ ...head('REMOVE', language), target: { ...NO_TARGET, ...target } }),
  insert: (position: 'BEFORE' | 'AFTER', anchor: Record<string, unknown>, action: Record<string, unknown>, language: L = 'EN') => ({ ...head('INSERT', language), position, anchor: { ...NO_TARGET, ...anchor }, action }),
  question: (topic: string, target: Record<string, unknown> | null = null, language: L = 'EN') => ({ ...head('QUESTION', language), topic, target: target ? { ...NO_TARGET, ...target } : null }),
  clarify: (missing: string[], question: string, options: string[] = [], language: L = 'EN') => ({ ...head('CLARIFICATION_REQUIRED', language), missing, question, options }),
  unsupported: (reason: string, language: L = 'EN') => ({ ...head('UNSUPPORTED', language), reason }),
  /** BUILD-FLOFI-INTELLIGENCE-001: an outcome the user described (FloFi plans the steps). */
  goal: (source: Record<string, unknown>, target: Record<string, unknown>, extra: Record<string, unknown> = {}, language: L = 'EN', answer: string | null = null) =>
    ({ ...head('GOAL', language), goal: { source: { network: null, asset: null, amount: null, ...source }, target: { network: null, asset: null, use: 'HOLD', ...target },
      preference: null, cap: null, recipient: null, ...extra }, answer }),
  /** PR B: managing an existing FloFi position. */
  position: (operation: 'DECREASE' | 'EXIT', percent: string | null = null, language: L = 'EN', fields: Record<string, unknown> = {}) =>
    ({ ...head('POSITION', language), operation, protocol: null, network: null, percent, ...fields }),
};
export const act = {
  swap: (fields: Record<string, unknown> = {}) => ({ type: 'SWAP', network: null, inputAsset: null, outputAsset: null, amount: null, slippageBps: null, ...fields }),
  bridge: (fields: Record<string, unknown> = {}) => ({ type: 'BRIDGE', sourceNetwork: null, destinationNetwork: null, asset: null, amount: null, slippageBps: null, routing: null, recipient: null, ...fields }),
  lending: (type: string, fields: Record<string, unknown> = {}) => ({ type, protocol: 'AAVE_V3', network: null, asset: null, amount: null, beneficiary: null, ...fields }),
  liquidity: (fields: Record<string, unknown> = {}) => ({ type: 'LIQUIDITY', protocol: null, network: null, deposits: [], rangeUnit: null, lower: null, upper: null, slippageBps: null, ...fields }),
  /** BUILD-BASE-001: a catalog-network transfer, and a catalog pool with its fee tier. */
  transfer: (fields: Record<string, unknown> = {}) => ({ type: 'TRANSFER', network: null, asset: null, amount: null, recipient: null, ...fields }),
  catalogLiquidity: (fields: Record<string, unknown> = {}) => ({ type: 'LIQUIDITY', protocol: null, network: null, deposits: [], rangeUnit: null, lower: null, upper: null,
    slippageBps: null, feeTier: null, ...fields }),
};
export { TEST_WALLET };
