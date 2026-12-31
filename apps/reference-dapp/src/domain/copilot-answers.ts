// SPDX-License-Identifier: AGPL-3.0-only
import type { CapabilityBlockerCode } from '@defi-workflow-engine/action-registry';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { Workflow } from './initial-workflow';
import { UNIVERSAL_BRIDGE_ROUTING_LABEL } from './universal-bridge-authoring';
import { UNIVERSAL_NETWORKS } from '@defi-workflow-engine/workflow-contracts';
import { ROUTER_NETWORK_OPTIONS, ROUTER_ROUTING_LABEL } from './router-authoring';
import { workflowSteps, type WorkflowStep } from './workflow-steps';
import { solanaSideShown } from './jupiter-authoring';
import { uniswapLiquidityProfileFor } from './uniswap-liquidity-authoring';
import { copilotCopy, type CopilotLanguage } from './copilot-messages';
import type { CopilotQuestionTopic } from './copilot-intent-v2';
import { positionStepSentence, positionStepSummary, positionStepWallet } from './copilot-positions';
import type { AssistantSimulation } from './assistant-answers';
import { isSolanaPositionProtocol } from './liquidity-positions';

/**
 * BUILD-COPILOT-002: read-only answers written by Flofi, never by the model. The model only classifies the question;
 * every fact here comes from `CopilotFacts`, a projection of state Flofi already holds in the browser (canonical IR,
 * pending proposal, lint review, capability blockers, the active flow's own simulation/review record). Prices, APY,
 * balances, gas, ETAs, health factors and chain state are not in that state, so they are never stated.
 */
export type SimulationFlow = 'SUPPLY' | 'LENDING' | 'ROUTER' | 'SOLANA_SWAP' | 'ORCA' | 'UNISWAP' | 'PUBLIC_TESTNET' | 'TRANSFER' | 'MOCKED_CHAIN';
export type CopilotFacts = {
  readonly revision: number;
  readonly steps: readonly WorkflowStep[];
  readonly pending: { readonly commandType: string; readonly baseRevision: number; readonly diff: readonly string[] } | null;
  readonly findings: readonly { readonly severity: 'WARNING' | 'BLOCK'; readonly code: string; readonly nodeId: string; readonly message: string }[];
  readonly reviewError: string | null;
  readonly capability: { readonly environment: string; readonly executionSupported: boolean; readonly executionReady: boolean; readonly evidenceCeiling: string | null;
    readonly blockers: readonly { readonly nodeId: string; readonly code: CapabilityBlockerCode | string }[] } | null;
  /**
   * The active flow's own record: whether a simulation/review exists for the current revision. BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A05):
   * `details`, when the surface knows them, are that simulation's verified facts bound to this revision (`assistant-facts.ts`): its status, quote
   * expiry, expected and minimum outputs, costs and FloFi's fee. A retired or expired simulation carries no figure.
   */
  readonly simulation: { readonly flow: SimulationFlow; readonly status: 'CURRENT' | 'STALE' | 'NONE'; readonly reviewed: boolean; readonly details?: AssistantSimulation };
  readonly walletConnected: boolean;
};
export type CopilotFactsInput = {
  readonly workflow: Workflow; readonly context: ReviewContext;
  readonly pending: { readonly command: { readonly type: string; readonly baseRevision: number }; readonly diff: readonly string[] } | null;
  readonly findings?: CopilotFacts['findings']; readonly reviewError?: string | null; readonly capability?: CopilotFacts['capability'];
  readonly simulation?: Partial<CopilotFacts['simulation']> & { readonly flow?: SimulationFlow }; readonly walletConnected?: boolean;
};
/** The flow whose panel owns Simulate/Review for this workflow, chosen like the app shell chooses its panel. */
export function simulationFlowOf(steps: readonly WorkflowStep[]): SimulationFlow {
  const types = new Set(steps.map(step => step.detail.type));
  if (types.has('LENDING_COMPOSITION')) return 'LENDING';
  if (types.has('ROUTER')) return 'ROUTER';
  if (types.has('AAVE') || types.has('AAVE_WITHDRAW')) return 'SUPPLY';
  if (types.has('UNISWAP_LIQUIDITY') || types.has('CATALOG_LIQUIDITY')) return 'UNISWAP';
  if (types.has('ORCA_LIQUIDITY')) return 'ORCA';
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a position-management step is served by its protocol's own position runtime.
  const managed = steps.find(step => step.detail.type === 'LIQUIDITY_POSITION')?.detail;
  if (managed?.type === 'LIQUIDITY_POSITION') return isSolanaPositionProtocol(managed.protocol) ? 'ORCA' : 'UNISWAP';
  if (types.has('SOLANA_SWAP')) return 'SOLANA_SWAP';
  // The public swap panel also serves Robinhood Chain catalog swaps (BUILD-RH-002).
  if (steps.some(step => step.detail.type === 'EVM_SWAP' && step.detail.network !== 'Base' || step.detail.type === 'CATALOG_SWAP')) return 'PUBLIC_TESTNET';
  if (steps.some(step => step.detail.type === 'OTHER' && step.detail.actionType === 'asset.transfer')) return 'TRANSFER';
  return 'MOCKED_CHAIN';
}
export function buildCopilotFacts(input: CopilotFactsInput): CopilotFacts {
  const steps = workflowSteps(input.workflow, input.context);
  return { revision: input.workflow.revision, steps,
    pending: input.pending ? { commandType: input.pending.command.type, baseRevision: input.pending.command.baseRevision, diff: [...input.pending.diff] } : null,
    findings: input.findings ?? [], reviewError: input.reviewError ?? null, capability: input.capability ?? null,
    simulation: { flow: input.simulation?.flow ?? simulationFlowOf(steps), status: input.simulation?.status ?? 'NONE', reviewed: input.simulation?.reviewed ?? false,
      ...input.simulation?.details ? { details: input.simulation.details } : {} },
    walletConnected: input.walletConnected ?? false };
}

/** The Orca pool's quote token on the step's own network: USDC on Solana, devUSDC only on the Solana Devnet engineering pool. */
const orcaQuote = (network: string) => network === 'Solana Devnet' ? 'devUSDC' : 'USDC';
const recipientOf = (value: string, pt: boolean) => value === '' || value === 'CONNECTED_OWNER' ? (pt ? 'sua carteira conectada' : 'your connected wallet') : value;
const SOLANA_LENDING_VERB = { SUPPLY: 'Supply', BORROW: 'Borrow', REPAY: 'Repay', WITHDRAW: 'Withdraw' } as const;
const SOLANA_LENDING_SENTENCE_VERB = { SUPPLY: 'Supplies', BORROW: 'Borrows', REPAY: 'Repays', WITHDRAW: 'Withdraws' } as const;
const SOLANA_LENDING_VERB_PT = { SUPPLY: 'Faz supply de', BORROW: 'Pega emprestado', REPAY: 'Paga', WITHDRAW: 'Retira' } as const;
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a FULL repay's amount is the owner's spending ceiling (never "the" amount repaid: whether any debt is
 * left is confirmed after it lands) and a FULL withdrawal's amount is only the expected one (the protocol withdraws the whole position).
 */
const solanaLendingFullSummary = (d: Extract<WorkflowStep['detail'], { type: 'SOLANA_LENDING' }>, pt: boolean) => {
  const amount = `${d.input.amount} ${d.details.asset.symbol}`;
  return d.operation === 'REPAY' ? (pt ? `Pagar tudo (no máximo ${amount})` : `Repay all (at most ${amount})`) : (pt ? `Retirar tudo (esperado ${amount})` : `Withdraw all (expected ${amount})`);
};
function solanaLendingFullSentence(d: Extract<WorkflowStep['detail'], { type: 'SOLANA_LENDING' }>, pt: boolean): string {
  const amount = `${d.input.amount} ${d.details.asset.symbol}`, where = `${d.details.providerLabel} (${d.details.label})`;
  if (d.operation === 'REPAY') return pt ? `Paga toda a dívida na ${where} na ${d.details.network}, gastando no máximo ${amount}, com sua carteira conectada. Se ainda restar dívida, isso é informado depois que a transação for confirmada.`
    : `Repays the whole debt on ${where} on ${d.details.network}, spending at most ${amount}, with your connected wallet. Any debt still left is reported after the transaction lands.`;
  return pt ? `Retira tudo da ${where} na ${d.details.network} (esperado ${amount}; somente quando a posição não tem dívida) para sua carteira conectada.`
    : `Withdraws everything from ${where} on ${d.details.network} (expected ${amount}; only when the position has no debt) to your connected wallet.`;
}
/** One short line per step, used in lists and in the step buttons of a clarification. */
export function stepSummary(step: WorkflowStep, language: CopilotLanguage): string {
  const pt = language === 'PT', d = step.detail;
  switch (d.type) {
    case 'EVM_SWAP': return `Swap ${d.amount} ${d.from} → ${d.to} · ${d.network}`;
    case 'SOLANA_SWAP': return `Swap ${d.input.amount} ${solanaSideShown(d.input.from)} → ${solanaSideShown(d.input.to)} · ${d.input.network} (${step.protocol})`;
    case 'ROUTER': return `Bridge ${d.input.amount} ${d.input.token} · ${step.network}`;
    case 'UNIVERSAL_BRIDGE': return `Bridge ${d.input.amount} ${d.inputSymbol ?? d.input.inputAsset} → ${d.outputSymbol ?? d.input.outputAsset} · ${step.network}`;
    case 'CATALOG_SWAP': return `Swap ${d.amount} ${d.from} → ${d.to} · ${d.network}`;
    case 'CATALOG_LIQUIDITY': return `${pt ? 'Liquidez' : 'Liquidity'} ≤ ${d.input.amountA} ${d.input.tokenA} + ${d.input.amountB} ${d.input.tokenB} · Uniswap v3 · ${d.input.network}`;
    case 'AAVE': return `${d.operation === 'SUPPLY' ? 'Supply' : d.operation === 'BORROW' ? 'Borrow' : 'Repay'} ${d.input.amount} ${d.input.asset} · Aave V3 · ${d.input.network}`;
    case 'AAVE_WITHDRAW': return `Withdraw ${d.input.amount} ${d.input.asset} · Aave V3 · ${d.input.network}`;
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (cards area, minimal): a Kamino Lend / Jupiter Lend step names its protocol and market.
    case 'SOLANA_LENDING': return `${d.input.mode === 'FULL' ? solanaLendingFullSummary(d, pt) : `${SOLANA_LENDING_VERB[d.operation]} ${d.input.amount} ${d.details.asset.symbol}`} · ${d.details.providerLabel} (${d.details.label}) · ${d.details.network}`;
    case 'UNISWAP_LIQUIDITY': return `${pt ? 'Liquidez' : 'Liquidity'} ≤ ${d.input.maxUsdc} USDC + ${d.input.maxWeth} WETH · Uniswap v3 · ${d.input.network}`;
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the step's own network and quote token (Orca on Solana is SOL/USDC; only Devnet is SOL/devUSDC).
    case 'ORCA_LIQUIDITY': return `${pt ? 'Liquidez' : 'Liquidity'} ≤ ${d.input.maxSol} SOL + ${d.input.maxDevUsdc} ${orcaQuote(d.input.network)} · Orca · ${d.input.network}`;
    case 'LIQUIDITY_POSITION': return positionStepSummary(d, language);
    case 'LENDING_COMPOSITION': return d.role === 'SUPPLY' ? `Supply ${d.input.supply} USDC · Aave V3 (${pt ? 'composição' : 'composition'})`
      : d.role === 'BORROW' ? `Borrow ${d.input.borrow} USDC · Aave V3 (${pt ? 'composição' : 'composition'})`
      : `Swap ${pt ? 'do USDC emprestado' : 'of the borrowed USDC'} → WETH · Uniswap v3 (${pt ? 'composição' : 'composition'})`;
    case 'TRANSFER': return `${pt ? 'Envio' : 'Send'} ${d.input.amount} ${d.input.asset} · ${d.input.network}`;
    case 'BATCH_PAYMENT': return `${pt ? 'Pagamento em lote' : 'Batch Payment'} ${d.total} ${d.input.asset} → ${d.input.payments.length} ${pt ? 'destinatários' : 'recipients'} · ${d.input.network}`;
    case 'TEMPLATE': return pt ? `Template ${d.template} (só autoria)` : `Template ${d.template} (authoring only)`;
    case 'OTHER': return `${d.actionType} · ${step.network}`;
  }
}
/** A full sentence about one step, from its typed IR fields only. */
export function stepSentence(step: WorkflowStep, language: CopilotLanguage): string {
  const pt = language === 'PT', d = step.detail;
  switch (d.type) {
    case 'EVM_SWAP': return pt ? `Troca ${d.amount} ${d.from} por ${d.to} na ${d.network} pela Uniswap v3, com slippage máximo de ${d.slippage} bps.`
      : `Swaps ${d.amount} ${d.from} for ${d.to} on ${d.network} through Uniswap v3, with at most ${d.slippage} bps slippage.`;
    case 'SOLANA_SWAP': return pt ? `Troca ${d.input.amount} ${solanaSideShown(d.input.from)} por ${solanaSideShown(d.input.to)} na ${d.input.network} via ${step.protocol}, com slippage máximo de ${d.input.slippage} bps.`
      : `Swaps ${d.input.amount} ${solanaSideShown(d.input.from)} for ${solanaSideShown(d.input.to)} on ${d.input.network} through ${step.protocol}, with at most ${d.input.slippage} bps slippage.`;
    case 'ROUTER': {
      const option = ROUTER_NETWORK_OPTIONS[d.network], routing = ROUTER_ROUTING_LABEL[d.input.routing];
      // BUILD-RH-002: a route into or out of Robinhood Chain delivers another asset (USDC → USDG), named explicitly.
      const arrives = option.pair.destination.symbol !== d.input.token ? option.pair.destination.symbol : null;
      return pt ? `Faz bridge de ${d.input.amount} ${d.input.token} da ${option.sourceLabel} para a ${option.destinationLabel}${arrives ? `, chegando como ${arrives},` : ''} pelo Flofi Cross-chain Router (${routing}), com slippage máximo de ${d.input.slippage} bps, para ${recipientOf(d.input.recipient, pt)}.`
        : `Bridges ${d.input.amount} ${d.input.token} from ${option.sourceLabel} to ${option.destinationLabel}${arrives ? `, arriving as ${arrives},` : ''} through the Flofi Cross-chain Router (${routing}), with at most ${d.input.slippage} bps slippage, to ${recipientOf(d.input.recipient, pt)}.`;
    }
    case 'UNIVERSAL_BRIDGE': {
      // BUILD-CROSSCHAIN-UNIVERSAL-001: the destination asset is always named; the route and its provider are chosen at quote time and shown at Review.
      const route = UNIVERSAL_BRIDGE_ROUTING_LABEL[d.input.routing], from = UNIVERSAL_NETWORKS[d.input.source].name, to = UNIVERSAL_NETWORKS[d.input.destination].name;
      const recipient = d.input.recipient || (UNIVERSAL_NETWORKS[d.input.source].ecosystem === UNIVERSAL_NETWORKS[d.input.destination].ecosystem
        ? (pt ? 'a carteira que assinar no app FloFi' : 'the wallet that signs in the FloFi app') : (pt ? `a carteira ${to} que você conectar no app FloFi` : `the ${to} wallet you connect in the FloFi app`));
      return pt ? `Faz bridge de ${d.input.amount} ${d.input.inputAsset} da ${from} para a ${to}, recebendo ${d.input.outputAsset}, pelo Universal Cross-chain Router (${route}), com slippage máximo de ${d.input.slippage} bps, para ${recipient}.`
        : `Bridges ${d.input.amount} ${d.input.inputAsset} from ${from} to ${to}, receiving ${d.input.outputAsset}, through the Universal Cross-chain Router (${route}), with at most ${d.input.slippage} bps slippage, to ${recipient}.`;
    }
    case 'AAVE': { const { amount, asset, network, beneficiary } = d.input;
      return d.operation === 'SUPPLY' ? (pt ? `Faz supply de ${amount} ${asset} na Aave V3 na ${network} para ${beneficiary}.`
        : `Supplies ${amount} ${asset} to Aave V3 on ${network} for ${beneficiary}.`)
      : d.operation === 'BORROW' ? (pt ? `Pega emprestado ${amount} ${asset} da Aave V3 na ${network} (taxa variável) para ${beneficiary}.`
        : `Borrows ${amount} ${asset} from Aave V3 on ${network} (variable rate) for ${beneficiary}.`)
      : (pt ? `Paga ${amount} ${asset} de dívida variável na Aave V3 na ${network} em nome de ${beneficiary}.`
        : `Repays ${amount} ${asset} of variable debt to Aave V3 on ${network} on behalf of ${beneficiary}.`); }
    case 'AAVE_WITHDRAW': return pt ? `Retira ${d.input.amount} ${d.input.asset} da Aave V3 na ${d.input.network} para sua carteira conectada.`
      : `Withdraws ${d.input.amount} ${d.input.asset} from Aave V3 on ${d.input.network} to your connected wallet.`;
    case 'SOLANA_LENDING': return d.input.mode === 'FULL' ? solanaLendingFullSentence(d, pt) : pt ? `${SOLANA_LENDING_VERB_PT[d.operation]} ${d.input.amount} ${d.details.asset.symbol} na ${d.details.providerLabel} (${d.details.label}) na ${d.details.network}, com sua carteira conectada.`
      : `${SOLANA_LENDING_SENTENCE_VERB[d.operation]} ${d.input.amount} ${d.details.asset.symbol} on ${d.details.providerLabel} (${d.details.label}) on ${d.details.network}, with your connected wallet.`;
    case 'UNISWAP_LIQUIDITY': { const pool = `${d.input.network}, USDC/WETH ${uniswapLiquidityProfileFor(d.input.network).feeTier / 10_000}%`;
      return pt ? `Adiciona liquidez concentrada na Uniswap v3 (${pool}): até ${d.input.maxUsdc} USDC e ${d.input.maxWeth} WETH entre ${d.lowerPrice} e ${d.upperPrice} USDC por WETH, com slippage máximo de ${d.input.slippage} bps.`
      : `Adds concentrated liquidity on Uniswap v3 (${pool}): up to ${d.input.maxUsdc} USDC and ${d.input.maxWeth} WETH between ${d.lowerPrice} and ${d.upperPrice} USDC per WETH, with at most ${d.input.slippage} bps slippage.`; }
    case 'CATALOG_SWAP': return pt ? `Troca ${d.amount} ${d.from} por ${d.to} na ${d.network} pela Uniswap v3, com slippage máximo de ${d.slippage} bps. Fundos reais.`
      : `Swaps ${d.amount} ${d.from} for ${d.to} on ${d.network} through Uniswap v3, with at most ${d.slippage} bps slippage. Real funds.`;
    case 'CATALOG_LIQUIDITY': { const pool = `${d.input.network}, ${d.input.tokenA}/${d.input.tokenB} ${d.input.fee / 10_000}%`;
      const range = d.fullRange ? (pt ? 'em toda a faixa de preço' : 'across the full price range') : pt ? `entre ${d.lowerPrice} e ${d.upperPrice} ${d.priceUnit.replace(' per ', ' por ')}`
        : `between ${d.lowerPrice} and ${d.upperPrice} ${d.priceUnit}`;
      return pt ? `Adiciona liquidez concentrada na Uniswap v3 (${pool}): até ${d.input.amountA} ${d.input.tokenA} e ${d.input.amountB} ${d.input.tokenB} ${range}, com slippage máximo de ${d.input.slippage} bps. Fundos reais.`
        : `Adds concentrated liquidity on Uniswap v3 (${pool}): up to ${d.input.amountA} ${d.input.tokenA} and ${d.input.amountB} ${d.input.tokenB} ${range}, with at most ${d.input.slippage} bps slippage. Real funds.`; }
    case 'ORCA_LIQUIDITY': { const quote = orcaQuote(d.input.network), venue = d.input.provider ?? 'Orca Whirlpools', real = d.input.network === 'Solana' ? (pt ? ' Fundos reais.' : ' Real funds.') : '';
      return pt ? `Adiciona liquidez concentrada na ${venue} (${d.input.network}, SOL/${quote}): até ${d.input.maxSol} SOL e ${d.input.maxDevUsdc} ${quote} entre ${d.lowerPrice} e ${d.upperPrice} ${quote} por SOL, com slippage máximo de ${d.input.slippage} bps.${real}`
        : `Adds concentrated liquidity on ${venue} (${d.input.network}, SOL/${quote}): up to ${d.input.maxSol} SOL and ${d.input.maxDevUsdc} ${quote} between ${d.lowerPrice} and ${d.upperPrice} ${quote} per SOL, with at most ${d.input.slippage} bps slippage.${real}`; }
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the staged operation the canonical marker names (collect, remove a share, exit, close), never a deposit.
    case 'LIQUIDITY_POSITION': return positionStepSentence(d, language);
    case 'LENDING_COMPOSITION': return d.role === 'SUPPLY' ? (pt ? `Faz supply de ${d.input.supply} USDC na Aave V3 como colateral para ${d.input.owner}.`
        : `Supplies ${d.input.supply} USDC to Aave V3 as collateral for ${d.input.owner}.`)
      : d.role === 'BORROW' ? (pt ? `Depois de um checkpoint de health factor (HF ≥ 2.0), pega emprestado ${d.input.borrow} USDC da Aave V3.`
        : `After a health-factor checkpoint (HF ≥ 2.0), borrows ${d.input.borrow} USDC from Aave V3.`)
      : (pt ? `Troca exatamente os ${d.input.borrow} USDC emprestados por WETH na Uniswap v3, com slippage máximo de ${d.input.slippage} bps. A dívida continua.`
        : `Swaps exactly the borrowed ${d.input.borrow} USDC to WETH on Uniswap v3 with at most ${d.input.slippage} bps slippage. The debt remains.`);
    // BUILD-BASE-001: a typed transfer step (real funds on a mainnet).
    case 'BATCH_PAYMENT': {
      const lines = d.input.payments.map(p => `${p.amount} ${d.input.asset} → ${p.recipient}`).join('; ');
      return pt ? `Pagamento em lote na ${d.input.network}: ${d.input.payments.length} pagamentos (${lines}), total ${d.total} ${d.input.asset}. Executa só como uma autorização atômica da sua carteira. Fundos reais.`
        : `Batch Payment on ${d.input.network}: ${d.input.payments.length} payments (${lines}), total ${d.total} ${d.input.asset}. It runs only as one atomic authorization of your wallet. Real funds.`;
    }
    case 'TRANSFER': return pt ? `Envia ${d.input.amount} ${d.input.asset} na ${d.input.network} para ${recipientOf(d.input.recipient, pt)}.${step.testFunds ? '' : ' Fundos reais.'}`
      : `Sends ${d.input.amount} ${d.input.asset} on ${d.input.network} to ${recipientOf(d.input.recipient, pt)}.${step.testFunds ? '' : ' Real funds.'}`;
    case 'TEMPLATE': return pt ? `Um passo template "${d.template}": um marcador de autoria que nunca executa.` : `A "${d.template}" template step: an authoring placeholder that never executes.`;
    case 'OTHER': return pt ? `Um passo ${d.actionType} na ${step.network}. O painel dele mostra os detalhes.` : `A ${d.actionType} step on ${step.network}. Its own panel shows the details.`;
  }
}
/** Which approvals and signatures a step's reviewed flow asks for, from Flofi's own flow implementations. */
function approvalLine(step: WorkflowStep, pt: boolean): string {
  const d = step.detail;
  switch (d.type) {
    case 'AAVE': return d.operation === 'BORROW'
      ? (pt ? 'Borrow: a Review lista cada transação deste passo antes de sua carteira assinar.' : 'Borrow: Review lists every transaction of this step before your wallet signs.')
      : (pt ? `${d.operation === 'SUPPLY' ? 'Supply' : 'Repay'}: a Aave precisa de permissão para mover seu ${d.input.asset}, então o fluxo inclui uma transação de approval de ${d.input.asset} antes, mostrada na Review.`
        : `${d.operation === 'SUPPLY' ? 'Supply' : 'Repay'}: Aave needs permission to move your ${d.input.asset}, so the flow includes a ${d.input.asset} approval transaction first, shown in Review.`);
    case 'AAVE_WITHDRAW': return pt ? 'Withdraw: a Review lista cada transação deste passo antes de sua carteira assinar.' : 'Withdraw: Review lists every transaction of this step before your wallet signs.';
    case 'SOLANA_LENDING': return pt ? `${d.details.providerLabel}: uma única transação na Solana, mostrada na Review e assinada pela sua carteira; nenhum approval.`
      : `${d.details.providerLabel}: a single Solana transaction, shown in Review and signed by your wallet; no approval.`;
    case 'ROUTER': return pt ? `Bridge: um approval exato de ${d.input.token} (nunca ilimitado) para o spender da rota, depois o depósito na ${ROUTER_NETWORK_OPTIONS[d.network].sourceLabel}.`
      : `Bridge: an exact ${d.input.token} approval (never unlimited) to the route's spender, then the deposit on ${ROUTER_NETWORK_OPTIONS[d.network].sourceLabel}.`;
    case 'UNIVERSAL_BRIDGE': return UNIVERSAL_NETWORKS[d.input.source].ecosystem === 'SOLANA'
      ? (pt ? `Bridge: uma única transação na Solana (o depósito no Relay), assinada pela sua carteira; a FloFi verifica os bytes assinados e transmite uma vez.`
        : `Bridge: a single Solana transaction (the Relay deposit), signed by your wallet; FloFi verifies the signed bytes and broadcasts them once.`)
      : (pt ? `Bridge: um approval exato de ${d.input.inputAsset} (nunca ilimitado) só se a allowance for menor, depois o depósito na ${UNIVERSAL_NETWORKS[d.input.source].name}.`
        : `Bridge: an exact ${d.input.inputAsset} approval (never unlimited) only if your allowance is short, then the deposit on ${UNIVERSAL_NETWORKS[d.input.source].name}.`);
    case 'CATALOG_SWAP': return pt ? `Swap: só pede approval se a allowance atual de ${d.from} for menor que o valor do swap; depois a transação de swap.`
      : `Swap: an approval only if your current ${d.from} allowance is below the swap amount, then the swap transaction.`;
    case 'EVM_SWAP': return d.network !== 'Base'
      ? (pt ? `Swap: só pede approval se a allowance atual de ${d.from} for menor que o valor do swap; depois a transação de swap.` : `Swap: an approval only if your current ${d.from} allowance is below the swap amount, then the swap transaction.`)
      : (pt ? 'Swap na Base: a Review mostra cada transação antes de qualquer assinatura.' : 'Base swap: Review shows every transaction before any signature.');
    case 'SOLANA_SWAP': case 'ORCA_LIQUIDITY': return pt ? 'Solana: não há approvals ERC-20; você revisa e assina cada transação exata.' : 'Solana: there are no ERC-20 approvals; you review and sign each exact transaction.';
    case 'UNISWAP_LIQUIDITY': case 'CATALOG_LIQUIDITY': return pt ? 'Liquidez Uniswap: approvals exatos de cada token, e cada approval e o mint precisam da própria assinatura.' : 'Uniswap liquidity: exact approvals for each token, and each approval and the mint need their own wallet signature.';
    case 'LIQUIDITY_POSITION': return positionStepWallet(d, pt ? 'PT' : 'EN');
    case 'LENDING_COMPOSITION': return pt ? 'Composição: approval de USDC para o Pool da Aave antes do Supply e approval para o router antes do Swap; cada passo é assinado separadamente.'
      : 'Composition: a USDC approval to the Aave Pool before Supply and an approval to the swap router before Swap; each step is signed separately.';
    case 'TEMPLATE': return pt ? 'Template: nunca executa e não precisa de approval.' : 'Template: never executes and needs no approval.';
    case 'TRANSFER': return pt ? 'Envio: sem approval; sua carteira assina a única transação, mostrada na Review.' : 'Send: no approval; your wallet signs the single transaction, shown in Review.';
    case 'BATCH_PAYMENT': return pt ? 'Pagamento em lote: sem approval; todos os pagamentos vão juntos, em uma operação atômica (todos ou nenhum), mostrada na Review.'
      : 'Batch Payment: no approval; every payment goes together, in one atomic operation (all or none), shown in Review.';
    case 'OTHER': return pt ? 'Este passo tem seu próprio painel de Review, que lista cada transação.' : 'This step has its own Review panel, which lists every transaction.';
  }
}
function failureLine(step: WorkflowStep, pt: boolean): string {
  const d = step.detail;
  if (d.type === 'ROUTER') { const source = ROUTER_NETWORK_OPTIONS[d.network].sourceLabel; return pt
    ? `Bridge: o sucesso exige observar o fill na ${ROUTER_NETWORK_OPTIONS[d.network].destinationLabel}. Se nenhum relayer preencher antes do prazo, a Across devolve o depósito para você na ${source}, e o Flofi acompanha esse reembolso. Se o depósito reverter, nenhum ${d.input.token} sai da sua carteira.`
    : `Bridge: success needs the fill observed on ${ROUTER_NETWORK_OPTIONS[d.network].destinationLabel}. If no relayer fills before the fill deadline, Across refunds the deposit to you on ${source}, and Flofi watches for that refund. If the deposit reverts, no ${d.input.token} leaves your wallet.`; }
  if (d.type === 'LENDING_COMPOSITION') return pt ? 'Composição: se o Swap falhar, o USDC emprestado e a dívida continuam; não há pagamento nem nova tentativa automática.'
    : 'Composition: if the Swap fails, the borrowed USDC and the debt remain; there is no automatic repayment or retry.';
  if (d.type === 'TEMPLATE') return pt ? 'Template: nunca executa.' : 'Template: never executes.';
  return pt ? `${stepSummary(step, 'PT')}: uma transação que falhar ou reverter é registrada e reconciliada; nada é tentado de novo automaticamente.`
    : `${stepSummary(step, 'EN')}: a failed or reverted transaction is recorded and reconciled; nothing is retried automatically.`;
}
const BLOCKER: Readonly<Record<string, readonly [string, string]>> = {
  UNKNOWN_ACTION: ['This action is not recognized.', 'Esta ação não é reconhecida.'],
  ADAPTER_NOT_AVAILABLE: ['The selected adapter is not available for this action.', 'O adapter escolhido não está disponível para esta ação.'],
  ADAPTER_VERSION_UNSUPPORTED: ['The selected adapter version is not supported.', 'A versão do adapter escolhido não é suportada.'],
  CHAIN_NOT_SUPPORTED: ['This action is not supported on its selected chain.', 'Esta ação não é suportada na rede escolhida.'],
  ENVIRONMENT_NOT_SUPPORTED: ['This adapter is not available in this environment.', 'Este adapter não está disponível neste ambiente.'],
  ACTION_TEMPLATE_ONLY: ['This action is available for workflow authoring only.', 'Esta ação serve só para autoria do fluxo.'],
  PUBLIC_EXECUTION_NOT_ENABLED: ['Public test execution is not available yet.', 'A execução pública de teste ainda não está disponível.'],
  MAINNET_EXECUTION_NOT_ENABLED: ['Mainnet execution is not available.', 'A execução em mainnet não está disponível.'],
  RUNTIME_UNAVAILABLE: ['The required local runtime or quote provider is unavailable here.', 'O runtime local ou o provedor de cotação necessário não está disponível aqui.'],
  AUTHORIZATION_MODE_UNSUPPORTED: ['This adapter does not support the workflow authorization mode.', 'Este adapter não suporta o modo de autorização do fluxo.'],
  WALLET_NOT_CONNECTED: ['Connect the required wallet before execution.', 'Conecte a carteira necessária antes de executar.'],
  WRONG_WALLET_CHAIN: ['Switch the wallet to the required network before execution.', 'Troque a carteira para a rede necessária antes de executar.'],
  ARTIFACTS_MISSING: ['Create and review current execution artifacts first.', 'Crie e revise os artefatos de execução atuais primeiro.'],
  ARTIFACTS_STALE: ['Execution artifacts changed or expired. Simulate and review again.', 'Os artefatos de execução mudaram ou expiraram. Simule e revise de novo.'],
  SIMULATION_REQUIRED: ['Run the exact simulation before execution.', 'Rode a simulação exata antes de executar.'],
  AUTHORIZATION_REQUIRED: ['Review and authorize the exact action before execution.', 'Revise e autorize a ação exata antes de executar.'],
  CAPABILITY_NOT_IMPLEMENTED: ['Execution is not implemented for this action here.', 'A execução não está implementada para esta ação aqui.'],
  PROTOCOL_NOT_DEPLOYED: ['The selected protocol has no canonical deployment on this network.', 'O protocolo escolhido não tem deployment canônico nesta rede.'],
  COMPOSITION_UNSUPPORTED: ['These steps cannot execute together. Only a Solana Devnet swap linked to an Orca position can; other Solana steps run one at a time.',
    'Estes passos não podem executar juntos. Só um swap na Solana Devnet ligado a uma posição Orca pode; os outros passos Solana executam um de cada vez.'],
};
const uniq = <T>(values: readonly T[]) => [...new Set(values)];

/** Flofi's own answer to a read-only question. Creates no proposal and changes nothing. */
export function answerQuestion(topic: CopilotQuestionTopic, step: WorkflowStep | null, facts: CopilotFacts, language: CopilotLanguage):
  { readonly text: string; readonly notes: readonly string[] } {
  const pt = language === 'PT', m = copilotCopy(language);
  const readOnly = pt ? 'Somente leitura: nada foi proposto, alterado, assinado ou executado.' : 'Read only: nothing was proposed, changed, signed or executed.';
  const steps = facts.steps, financial = steps.filter(item => item.kind !== 'TEMPLATE');
  const list = (items: readonly WorkflowStep[]) => items.map(item => `${item.index}. ${stepSentence(item, language)}`);
  const funds = () => {
    const real = uniq(financial.filter(item => item.testFunds === false).map(item => item.network));
    if (!financial.length) return pt ? 'Só há o template inicial: nada executaria.' : 'Only the starting template is here: nothing would execute.';
    return real.length ? (pt ? `Usa fundos reais em: ${real.join(', ')}.` : `Uses real funds on: ${real.join(', ')}.`)
      : financial.every(item => item.testFunds === true) ? (pt ? 'Usa apenas tokens de teste.' : 'Uses test tokens only.') : (pt ? 'Confira a rede de cada passo.' : 'Check each step\'s network.');
  };
  // A04: no internal command type, node id or failure-policy code in an answer.
  const pendingNote = facts.pending ? [pt ? 'Há uma proposta pendente ainda não aplicada; a resposta descreve o fluxo atual, sem ela.'
    : 'A proposal is pending and not applied; this answer describes the current workflow without it.'] : [];
  const answer = (text: string, notes: readonly string[] = []) => ({ text, notes: [...notes, readOnly] });
  /** The steps a step depends on, by their number in this workflow (never a node id). */
  const dependsOn = (step: WorkflowStep) => step.dependencies.flatMap(id => steps.find(item => item.nodeId === id)?.index ?? []);
  const blockers = () => uniq((facts.capability?.blockers ?? []).map(item => BLOCKER[item.code]?.[pt ? 1 : 0] ?? (pt ? 'Este passo não pode executar aqui.' : 'This step cannot execute here.')));
  const invalid = pt ? 'O fluxo atual não é válido. Confira os passos no Canvas.' : 'The current workflow is not valid. Check its steps on the Canvas.';
  const simulationLine = () => {
    const s = facts.simulation;
    if (s.flow === 'MOCKED_CHAIN') return s.status === 'CURRENT' ? (pt ? 'Há artefatos simulados atuais (MOCKED): dados sintéticos de fixture, não uma cotação real nem uma simulação financeira.'
      : 'Mocked artifacts are current: synthetic fixture data, not a live quote or a financial simulation.')
      : s.status === 'STALE' ? (pt ? 'Os artefatos simulados ficaram desatualizados porque o fluxo mudou ou expirou.' : 'The mocked artifacts are stale: the workflow changed or they expired.')
      : (pt ? 'Ainda não há resultado de simulação para este fluxo. Rode Simulate primeiro.' : 'There is no simulation result for this workflow yet. Run Simulate first.');
    return s.status === 'CURRENT' ? (pt ? 'Existe uma simulação atual para esta revisão. Os números dela aparecem na simulação do Editor; o Copilot informa apenas o status.'
      : 'A current simulation exists for this revision. Its figures are in the Editor\'s simulation view; the Copilot reports only its status.')
      : s.status === 'STALE' ? s.details?.status === 'EXPIRED' ? (pt ? 'A última simulação expirou. Simule de novo.' : 'The last simulation expired. Simulate again.')
        : (pt ? 'A última simulação ficou desatualizada porque o fluxo mudou. Simule de novo.' : 'The last simulation is stale because the workflow changed. Simulate again.')
      : (pt ? 'Ainda não há resultado de simulação para este fluxo. Rode Simulate primeiro.' : 'There is no simulation result for this workflow yet. Run Simulate first.');
  };
  switch (topic) {
    case 'WORKFLOW_OVERVIEW': case 'STEP_COUNT': {
      const text = pt ? `Este fluxo tem ${steps.length} passo${steps.length === 1 ? '' : 's'}.` : `This workflow has ${steps.length} step${steps.length === 1 ? '' : 's'}.`;
      return answer(text, [...(topic === 'STEP_COUNT' ? steps.map(item => `${item.index}. ${stepSummary(item, language)}`) : list(steps)), funds(), ...pendingNote,
        ...(topic === 'WORKFLOW_OVERVIEW' && financial.length ? [pt ? 'Cada transação é simulada e revisada, e sua carteira assina; nada roda automaticamente.'
          : 'Each transaction is simulated and reviewed, and your wallet signs it; nothing runs automatically.'] : [])]);
    }
    case 'STEP_DETAIL': {
      if (!step) return answer(pt ? 'Diga qual passo, por exemplo “o passo 2” ou “o swap”.' : 'Say which step, for example “step 2” or “the swap”.', steps.map(item => `${item.index}. ${stepSummary(item, language)}`));
      return answer(pt ? `Passo ${step.index}: ${stepSentence(step, language)}` : `Step ${step.index}: ${stepSentence(step, language)}`, [
        pt ? `Protocolo: ${step.protocol}. Rede: ${step.network}.` : `Protocol: ${step.protocol}. Network: ${step.network}.`,
        step.testFunds === false ? (pt ? 'Fundos reais.' : 'Real funds.') : step.testFunds ? (pt ? 'Tokens de teste.' : 'Test tokens.') : '',
        pt ? 'Se uma transação falhar, o Flofi para a execução; nada é tentado de novo automaticamente. Sua carteira assina cada transação.'
          : 'If a transaction fails, Flofi stops the run; nothing retries automatically. Your wallet signs each transaction.',
        ...(dependsOn(step).length ? [pt ? `Depende do passo ${dependsOn(step).join(', ')}.` : `Depends on step ${dependsOn(step).join(', ')}.`] : []),
      ].filter(Boolean));
    }
    case 'PROTOCOLS': return answer(financial.length ? (pt ? `Protocolos neste fluxo: ${uniq(financial.map(item => item.protocol)).join('; ')}.`
      : `Protocols in this workflow: ${uniq(financial.map(item => item.protocol)).join('; ')}.`) : funds(), financial.map(item => `${item.index}. ${stepSummary(item, language)} — ${item.protocol}`));
    case 'NETWORKS': return answer(pt ? `Redes neste fluxo: ${uniq(steps.map(item => item.network)).join('; ')}.` : `Networks in this workflow: ${uniq(steps.map(item => item.network)).join('; ')}.`, [funds()]);
    case 'APPROVALS': {
      const subject = step ? [step] : financial;
      return answer(pt ? 'Aprovações e assinaturas que a Review vai pedir:' : 'Approvals and signatures the reviewed flow asks for:', [
        ...(subject.length ? subject.map(item => `${item.index}. ${approvalLine(item, pt)}`) : [funds()]),
        pt ? 'Sua própria carteira assina cada transação; o Flofi não guarda chaves e o Copilot não pode assinar.' : 'Your own wallet signs each transaction; Flofi holds no keys and the Copilot cannot sign.']);
    }
    case 'EXECUTION_FLOW': return answer(pt ? 'Ao executar, para cada passo: Simulate cria uma simulação nova, a Review mostra as transações exatas e o Strategy Manifest, sua carteira assina cada transação, e o Flofi registra, recupera e reconcilia o resultado.'
      : 'When you execute, for each step: Simulate creates a fresh simulation, Review shows the exact transactions and the Strategy Manifest, your wallet signs each transaction, and Flofi records, recovers and reconciles the result.',
      [...list(financial), funds(), ...(facts.capability ? [facts.capability.executionSupported ? (pt ? 'A execução é suportada neste ambiente.' : 'Execution is supported in this environment.')
        : (pt ? 'A execução não está disponível neste ambiente; pergunte “por que não consigo executar?” para ver o motivo.' : 'Execution is not available in this environment; ask “why can\'t I execute?” for the reason.')] : []), ...pendingNote]);
    case 'EXECUTION_BLOCKERS': {
      const reasons = blockers(), blocks = facts.findings.filter(item => item.severity === 'BLOCK').map(item => item.message);
      if (facts.reviewError) reasons.push(invalid);
      if (!reasons.length && !blocks.length) return answer(facts.capability?.executionReady ? (pt ? 'O Flofi não vê bloqueio de execução para a revisão atual. Você ainda revisa e assina cada transação.'
        : 'Flofi reports no execution blocker for the current revision. You still review and sign each transaction.')
        : (pt ? 'O Flofi não tem um bloqueio específico para mostrar, mas a execução não está pronta. Siga Simulate e Review.' : 'Flofi has no specific blocker to show, but execution is not ready. Follow Simulate and Review.'), [simulationLine()]);
      return answer(pt ? 'A execução está bloqueada por:' : 'Execution is blocked by:', [...reasons, ...blocks, simulationLine()]);
    }
    case 'MANIFEST': return answer(facts.simulation.reviewed ? (pt ? 'Existe uma Review aceita para a revisão atual. O Strategy Manifest permite somente as transações exatas revisadas: ações, valores, destinatários e approvals listados nela.'
      : 'A Review was accepted for the current revision. Its Strategy Manifest allows only the exact reviewed transactions: the actions, amounts, recipients and approvals it lists.')
      : (pt ? 'Ainda não há Strategy Manifest atual: o Flofi o cria na Review, depois de uma simulação nova. Ele permitirá somente as transações exatas revisadas.'
        : 'There is no current Strategy Manifest yet: Flofi builds it in Review after a fresh simulation. It will allow only the exact reviewed transactions.'),
      [...financial.map(item => `${item.index}. ${approvalLine(item, pt)}`), pt ? 'Qualquer mudança no fluxo invalida a simulação, o Manifest e a autorização.' : 'Any change to the workflow invalidates the simulation, the Manifest and the authorization.']);
    case 'SIMULATION': return answer(simulationLine(), facts.simulation.reviewed ? [pt ? 'A Review desta simulação foi aceita.' : 'The Review for this simulation was accepted.'] : []);
    case 'FAILURE': {
      const subject = step ? [step] : financial;
      return answer(pt ? 'Se uma transação falhar, o Flofi para essa execução; nada continua ou é tentado de novo automaticamente.'
        : 'If a transaction fails, Flofi stops that run; nothing continues or retries automatically.', subject.map(item => `${item.index}. ${failureLine(item, pt)}`));
    }
    case 'PROPOSAL': return facts.pending ? answer(pt ? 'A proposta pendente ainda não foi aplicada:' : 'The pending proposal is not applied yet:', [...facts.pending.diff,
      pt ? 'Ela só muda o fluxo quando você clica em Apply proposal.' : 'It changes the workflow only when you click Apply proposal.'])
      : answer(pt ? 'Não há proposta pendente.' : 'There is no pending proposal.');
    case 'REVIEW_FINDINGS': return answer(facts.findings.length ? (pt ? `A revisão automática tem ${facts.findings.length} apontamento(s):` : `The automatic review has ${facts.findings.length} finding(s):`)
      : facts.reviewError ? invalid
      : (pt ? 'A revisão automática não tem apontamentos para a revisão atual.' : 'The automatic review has no findings for the current revision.'),
      facts.findings.map(item => `${item.severity === 'BLOCK' ? (pt ? 'Bloqueio' : 'Blocking') : (pt ? 'Aviso' : 'Warning')} · ${item.message}`));
    case 'CAPABILITIES': return answer(m.capabilities);
    case 'MARKET_DATA': return answer(pt ? 'O Flofi não tem preços ao vivo, APY, preço de gas nem tempo de bridge para mostrar aqui, e o Copilot nunca estima esses valores.'
      : 'Flofi has no live prices, APY, gas prices or bridge times to show here, and the Copilot never estimates them.',
      // What the person holds is not market data and is never refused: FloFi's own report answers it (domain/portfolio-chat.ts).
      [pt ? 'Para os seus saldos, posições e dívidas, pergunte "Quanto eu tenho?": o FloFi lê as suas carteiras e mostra.' : 'For your own balances, positions and debts, ask "How much do I have?": FloFi reads your wallets and shows them.',
        pt ? 'Cotações e resultados simulados aparecem apenas na simulação e na Review, vindos dos provedores do próprio fluxo.' : 'Quotes and simulated outcomes appear only in the simulation and Review, from the flow\'s own providers.']);
    // BUILD-FLOFI-UNIFIED-COPILOT-001: the engine answers a named concept, automation behaviour or FloFi screen itself; these are the general answers
    // when the question names none of them.
    case 'CONCEPT': return answer(pt ? 'Posso explicar conceitos de DeFi como pools de liquidez, colateral, health factor, slippage, perda impermanente, bridges e approvals. Qual deles?'
      : 'I can explain DeFi concepts such as liquidity pools, collateral, health factor, slippage, impermanent loss, bridges and approvals. Which one?',
      [pt ? 'Conhecimento geral, não dados ao vivo.' : 'General knowledge, not live data.']);
    case 'AUTOMATIONS': return answer(pt ? 'Uma automação repete uma ação em um horário ou quando um preço é atingido. Salvar ou ativar uma automação nunca autoriza gastos: cada ocorrência pede a confirmação da sua carteira. Você gerencia as suas em Automações.'
      : 'An automation repeats an action on a schedule or when a price is reached. Saving or activating one never authorizes spending: each occurrence asks for your wallet confirmation. You manage yours in Automations.');
    case 'PLATFORM': return answer(pt ? 'Carteiras e destinatários salvos ficam em Credentials, automações em Automações, fluxos salvos em Planos salvos, execuções anteriores no Histórico de execuções de Minha conta, e idioma, tema e privacidade no menu de configurações.'
      : 'Wallets and saved recipients are in Credentials, automations in Automations, saved workflows in Saved plans, past runs in Execution history under My account, and language, theme and privacy in the settings menu.');
    case 'OTHER': return answer(pt ? 'O Copilot responde perguntas sobre os passos deste fluxo, protocolos, redes, approvals, Manifest, status da simulação, bloqueios e falhas.'
      : 'The Copilot answers questions about this workflow\'s steps, protocols, networks, approvals, Manifest, simulation status, blockers and failure handling.');
  }
}
