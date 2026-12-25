// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: every sentence a channel sends, written by FloFi (EN/PT) — never by a model. Facts come only from FloFi's own
 * state: the canonical strategy, the shared platform's gates and approval status, the preview projection and the run's evidence as
 * recorded. Addresses and hashes are always shortened. No copy ever says or implies that a message authorized, signed or executed
 * anything; execution happens only in FloFi with the owner's wallet.
 */
import { userFacingError } from '../../platform/conversation-state.ts';
import type { ChannelLanguage } from './config.ts';
import { LANDED_LABELS_PT, landedKind, type LandedKind } from '../../domain/landed-attempts.ts';
import { formatDisplayTokenAmount } from '../../domain/token-amount-display.ts';
import { isPaidByAnotherTransaction, mayHavePaid } from '../../domain/bitcoin-transfer-status.ts';
import type { BitcoinBridgeReceipt } from '../../platform/bitcoin-bridge-receipt.ts';
import type { VisualAction } from '../../platform/workflow-visual.ts';
import { NETWORKS } from '../../domain/network-registry.ts';

/** The public networks a conversation can author on, from the registry: never a number written by hand. */
const MAINNET_COUNT = NETWORKS.filter(network => network.environment === 'MAINNET').length;

/** `0x1234…abcd` for every address or hash in a channel text. */
export const shorten = (text: string) => text.replace(/0x([0-9a-fA-F]{4})[0-9a-fA-F]{32,60}([0-9a-fA-F]{4})(?![0-9a-fA-F])/g, '0x$1…$2');
const NETWORK_LABEL: Readonly<Record<string, string>> = { 'base': 'Base', 'base-sepolia': 'Base Sepolia', 'arbitrum-one': 'Arbitrum One',
  'arbitrum-sepolia': 'Arbitrum Sepolia', 'ethereum': 'Ethereum', 'ethereum-sepolia': 'Ethereum Sepolia', 'solana': 'Solana', 'solana-devnet': 'Solana Devnet',
  // BTC-NATIVE-001: the destination-only Bitcoin network.
  'bitcoin': 'Bitcoin' };
export const networkLabel = (id: string) => NETWORK_LABEL[id] ?? id;

export type MarketQuoteNote = { readonly units: string; readonly decimals: number; readonly symbol: string; readonly provenance: string };
export type PreviewNote = { readonly kind: 'PASSED'; readonly provenance: string } | { readonly kind: 'FAILED'; readonly code: string }
  | { readonly kind: 'MARKET_QUOTE'; readonly quote: MarketQuoteNote }
  | { readonly kind: 'WORKFLOW'; readonly total: number; readonly simulated: number; readonly pending: number; readonly codes: readonly string[];
    readonly quotes?: readonly MarketQuoteNote[] }
  | { readonly kind: 'SKIPPED' } | { readonly kind: 'DISABLED' };
const previewWalletMessage: Readonly<Record<string, Record<ChannelLanguage, string>>> = {
  EVM_WALLET_REQUIRED: { EN: 'Connect an EVM wallet to continue', PT: 'Conecte uma carteira EVM para continuar' },
  SOLANA_WALLET_REQUIRED: { EN: 'Connect a Solana wallet to continue', PT: 'Conecte uma carteira Solana para continuar' },
  UNIVERSAL_DESTINATION_WALLET_REQUIRED: { EN: 'Choose the wallet that will receive the bridge delivery', PT: 'Escolha a carteira que receberá os fundos da ponte' },
  SIMULATION_REQUIRES_OWNER_BROWSER: { EN: 'Continue in FloFi for wallet simulation', PT: 'Continue no FloFi para simular com sua carteira' },
};
// BUILD-FLOFI-POST-257-HOTFIX-001 (P1-5, flofi-channels review): a preview refusal is never shown by its code (e.g. ROUTER_NO_EXECUTABLE_ROUTE): the
// same plain wording MCP gives, without its final period (the line adds its own).
const previewDetails = (codes: readonly string[], language: ChannelLanguage) => [...new Set(codes.map(code => previewWalletMessage[code]?.[language]
  ?? userFacingError(code)[language].replace(/\.$/, '')))].join('. ');
const marketQuote = (q: MarketQuoteNote, language: ChannelLanguage) => {
  const amount = formatDisplayTokenAmount(q, { language, symbol: q.symbol });
  return language === 'EN' ? `Market quote${q.provenance === 'MOCKED' ? ' (MOCKED)' : ''} estimates ${amount}.`
    : `A cotação de mercado${q.provenance === 'MOCKED' ? ' (MOCKED)' : ''} estima ${amount}.`;
};
const workflowQuotes = (quotes: readonly MarketQuoteNote[] | undefined, language: ChannelLanguage) => (quotes ?? []).map(q => ` ${marketQuote(q, language)}`).join('');
export type ReadyFacts = { readonly lines: readonly string[]; readonly networks: readonly string[]; readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS';
  readonly notes: readonly string[]; readonly preview: PreviewNote; readonly intendedWallet: string | null; readonly aiInterpreted: boolean; readonly expiresMinutes: number;
  /** BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the approval offers native wallet signing (its note follows the authorization line). */
  readonly native?: boolean };
export type RunLine = { readonly status: string; readonly reconciled: boolean; readonly terminal: boolean; readonly errorCode: string | null;
  readonly evidenceEnvironment: string | null; readonly evidenceOutcome: string | null; readonly evidenceBundleHash: string | null; readonly receiptUrl?: string | null;
  readonly refundVerified?: true;
  /** BUILD-FLOFI-E2E-RELIABILITY-001: what of this run is confirmed onchain while it is not reconciled (the label of what landed). */
  readonly landed?: string | null;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend repay run's reconciled outcome (`platform/approvals.ts` RunProgress, from its
   * evidence) and the asset it repays (from the approval's strategy). "Repaid in full" only for FULLY_REPAID; any other outcome never says it.
   */
  readonly repayOutcome?: 'FULLY_REPAID' | 'RESIDUAL_DEBT' | 'PARTIAL' | 'NOT_CONFIRMED' | null; readonly residualDebt?: string | null;
  readonly repaid?: { readonly symbol: string; readonly decimals: number } | null;
  /** BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion's receipt (`platform/bitcoin-bridge-receipt.ts`), shared by its owner. */
  readonly bitcoinBridge?: BitcoinBridgeReceipt };

const RUN_OBSERVATION = {
  UNIVERSAL_PROVIDER_PROCESSING: {
    EN: 'The provider is processing the recorded operation. FloFi keeps checking its status.',
    PT: 'O provedor está processando a operação registrada. A FloFi continua verificando o status.',
  },
  UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS: {
    EN: 'FloFi observed the Bitcoin delivery and is waiting for network confirmations.',
    PT: 'A FloFi observou a entrega de Bitcoin e está aguardando confirmações da rede.',
  },
  UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED: {
    EN: 'The provider rejected the operation. A refund is expected, and FloFi is checking its status.',
    PT: 'O provedor recusou a operação. O reembolso é esperado, e a FloFi está verificando o status.',
  },
  UNIVERSAL_REFUND_NOT_OBSERVED: {
    EN: 'The provider reported a refund. FloFi is verifying it on chain.',
    PT: 'O provedor informou um reembolso. A FloFi está verificando na rede.',
  },
  UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND: {
    EN: 'The provider rejected the operation and reported that an automatic refund is unavailable. FloFi keeps checking the existing operation.',
    PT: 'O provedor recusou a operação e informou que o reembolso automático está indisponível. A FloFi continua verificando a operação registrada.',
  },
} as const;
export type RunObservationCode = keyof typeof RUN_OBSERVATION;
export function runObservationCode(run: Pick<RunLine, 'errorCode' | 'terminal'>): RunObservationCode | null {
  const code = run.errorCode;
  return !run.terminal && code && Object.hasOwn(RUN_OBSERVATION, code) ? code as RunObservationCode : null;
}
function observationLine(run: RunLine, language: ChannelLanguage): string | null {
  if (isPaidByAnotherTransaction(run.errorCode)) return language === 'EN' ? 'The recipients were already paid, by another version of this Bitcoin transaction. Do not pay again.'
    : 'Os destinatários já foram pagos, por outra versão desta transação de Bitcoin. Não pague de novo.';
  if (mayHavePaid(run.errorCode)) return language === 'EN' ? 'Another transaction spent the same bitcoin and paid a recipient a different amount. Check it in FloFi before paying again.'
    : 'Outra transação gastou os mesmos bitcoins e pagou a um destinatário um valor diferente. Confira na FloFi antes de pagar de novo.';
  if (run.status === 'REFUNDED') {
    if (!run.terminal) return RUN_OBSERVATION.UNIVERSAL_REFUND_NOT_OBSERVED[language];
    if (!run.refundVerified) return language === 'EN' ? 'The provider reported a refund that FloFi has not verified on chain. Check the operation in FloFi.'
      : 'O provedor informou um reembolso que a FloFi não verificou na rede. Confira a operação na FloFi.';
    const text = language === 'EN' ? 'Refund confirmed. FloFi verified the return on chain.' : 'Reembolso confirmado. A FloFi verificou a devolução na rede.';
    return run.receiptUrl ? `${text}\n${language === 'EN' ? 'Receipt' : 'Recibo'}: ${run.receiptUrl}` : text;
  }
  const code = runObservationCode(run);
  return code ? RUN_OBSERVATION[code][language] : null;
}
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion said in its own words: its phase (the deposit's confirmations, Relay's order, the
 * delivery or refund being verified), then what FloFi recorded: the deposit, the verified delivery and its actual amount, the verified refund, Relay's
 * order. "Completed" only reconciled; "refunded" only with the refund verified on the Bitcoin network.
 */
const BITCOIN_BRIDGE_PHASE: Readonly<Record<string, Readonly<Record<ChannelLanguage, string>>>> = {
  REVIEW_READY: { EN: 'Quote ready in FloFi: review it and sign the Bitcoin deposit in your Bitcoin wallet. Nothing was sent yet.',
    PT: 'Cotação pronta na FloFi: revise e assine o depósito de Bitcoin na sua carteira Bitcoin. Nada foi enviado ainda.' },
  AUTHORIZED: { EN: 'Review accepted in FloFi; waiting for your signature in your Bitcoin wallet. Nothing was sent yet.', PT: 'Revisão aceita na FloFi; aguardando sua assinatura na carteira Bitcoin. Nada foi enviado ainda.' },
  AWAITING_SIGNATURE: { EN: 'Waiting for your signature in your Bitcoin wallet. Nothing was sent yet.', PT: 'Aguardando sua assinatura na carteira Bitcoin. Nada foi enviado ainda.' },
  SUBMITTED: { EN: 'Bitcoin deposit sent; waiting for the Bitcoin network to see it.', PT: 'Depósito de Bitcoin enviado; aguardando a rede Bitcoin vê-lo.' },
  SOURCE_OBSERVED: { EN: 'Bitcoin deposit seen on the network, waiting for a block.', PT: 'Depósito de Bitcoin visto na rede, aguardando um bloco.' },
  CONFIRMATIONS_PENDING: { EN: 'Bitcoin deposit confirming (final after 6 confirmations).', PT: 'Depósito de Bitcoin em confirmação (definitivo após 6 confirmações).' },
  SOURCE_VERIFIED: { EN: 'Bitcoin deposit final; Relay is filling the order.', PT: 'Depósito de Bitcoin definitivo; a Relay está executando a ordem.' },
  PROVIDER_PROCESSING: { EN: 'Relay is processing the order; FloFi verifies the delivery on the destination network.',
    PT: 'A Relay está processando a ordem; a FloFi verifica a entrega na rede de destino.' },
  DESTINATION_OBSERVED: { EN: 'Delivery found on the destination network; FloFi is verifying it.', PT: 'Entrega encontrada na rede de destino; a FloFi está verificando.' },
  DESTINATION_VERIFIED: { EN: 'Delivery verified on the destination network; waiting for the deposit\'s Bitcoin finality to reconcile.',
    PT: 'Entrega verificada na rede de destino; aguardando a confirmação definitiva do depósito no Bitcoin para reconciliar.' },
  REFUND_EXPECTED: { EN: 'Relay reported a failure; a refund to your Bitcoin address is expected, and FloFi verifies it on the Bitcoin network.',
    PT: 'A Relay informou uma falha; um reembolso para o seu endereço Bitcoin é esperado, e a FloFi o verifica na rede Bitcoin.' },
  REFUND_REPORTED: { EN: 'Relay reported a refund that FloFi has not verified on the Bitcoin network yet.', PT: 'A Relay informou um reembolso que a FloFi ainda não verificou na rede Bitcoin.' },
  REFUND_AWAITING_VERIFICATION: { EN: 'Refund seen on the Bitcoin network; FloFi is verifying it.', PT: 'Reembolso visto na rede Bitcoin; a FloFi está verificando.' },
  UNKNOWN: { EN: 'The deposit\'s broadcast result is unknown; FloFi is checking the Bitcoin network. Do not send it again.',
    PT: 'O resultado do envio do depósito é desconhecido; a FloFi está verificando a rede Bitcoin. Não envie de novo.' },
  RECONCILED: { EN: 'Conversion completed and reconciled ✅', PT: 'Conversão concluída e reconciliada ✅' },
  REFUNDED: { EN: 'Refunded: FloFi verified the refund on the Bitcoin network.', PT: 'Reembolsado: a FloFi verificou o reembolso na rede Bitcoin.' },
  NOT_EXECUTED: { EN: 'Not executed: no bitcoin moved.', PT: 'Não executada: nenhum bitcoin saiu da carteira.' },
  FAILED: { EN: 'Not executed: no bitcoin moved.', PT: 'Não executada: nenhum bitcoin saiu da carteira.' },
  DIVERGENT: { EN: 'Needs attention: the result does not match the Review. Check it in FloFi.', PT: 'Requer atenção: o resultado não corresponde à Revisão. Confira na FloFi.' },
};
const shortHash = (hash: string) => hash.length > 18 && !hash.startsWith('0x') ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : shorten(hash);
/** An explorer link only where the channel's own address shortening keeps it intact (a Bitcoin txid, a Solana signature). */
const link = (url: string | null) => url && shorten(url) === url ? ` ${url}` : '';
function bitcoinRunLine(r: RunLine, language: ChannelLanguage): string {
  const b = r.bitcoinBridge!, pt = language === 'PT';
  const key = r.status === 'REFUNDED' && !r.refundVerified ? 'REFUND_REPORTED' : r.status === 'RECONCILED' && !r.reconciled ? 'DESTINATION_VERIFIED' : r.status;
  const lines = [BITCOIN_BRIDGE_PHASE[key]?.[language] ?? (pt ? `Status: ${r.status}.` : `Status: ${r.status}.`)];
  if (b.source) lines.push(`${pt ? 'Depósito Bitcoin' : 'Bitcoin deposit'} ${shortHash(b.source.txid)}` +
    `${b.source.confirmations !== null ? ` · ${b.source.confirmations} ${pt ? 'confirmações' : 'confirmations'}` : ''}${link(b.source.explorerUrl)}`);
  if (b.delivery) lines.push(`${pt ? 'Entrega verificada' : 'Verified delivery'}: ${b.delivery.amount !== null && b.output.decimals !== null
    ? `${exactUnits(b.delivery.amount, b.output.decimals)} ${b.output.symbol ?? ''}`.trim() : ''} ${pt ? 'na' : 'on'} ${b.destination.name ?? ''} · ${shortHash(b.delivery.transactionHash)}${link(b.delivery.explorerUrl)}`);
  if (b.refund) lines.push(`${pt ? 'Reembolso' : 'Refund'} ${shortHash(b.refund.txid)}${b.refund.amountSats !== null ? ` · ${exactUnits(b.refund.amountSats, 8)} BTC` : ''}${link(b.refund.explorerUrl)}`);
  if (b.orderId) lines.push(`${pt ? 'Ordem Relay' : 'Relay order'} ${shorten(b.orderId)}`);
  return lines.join('\n');
}
/** Raw units as an exact decimal (never rounded: a debt still owed is never understated). */
function exactUnits(raw: string, decimals: number): string {
  if (!/^(0|[1-9][0-9]*)$/.test(raw) || decimals === 0) return raw;
  const padded = raw.padStart(decimals + 1, '0'), fraction = padded.slice(-decimals).replace(/0+$/, '');
  return `${padded.slice(0, -decimals)}${fraction ? `.${fraction}` : ''}`;
}
/** The repay outcome line of a reconciled Solana lending repay run ('' for any other run). */
function repayLine(r: RunLine, language: ChannelLanguage): string {
  if (!r.reconciled || !r.repaid) return '';
  const pt = language === 'PT';
  if (r.repayOutcome === 'FULLY_REPAID') return pt ? '\nPago integralmente.' : '\nRepaid in full.';
  if ((r.repayOutcome === 'RESIDUAL_DEBT' || r.repayOutcome === 'PARTIAL') && r.residualDebt) {
    const owed = `${exactUnits(r.residualDebt, r.repaid.decimals)} ${r.repaid.symbol}`;
    return pt ? `\nNão foi pago integralmente: ainda há ${owed} devidos.` : `\nNot fully repaid: ${owed} still owed.`;
  }
  return pt ? '\nPagamento confirmado; a dívida restante ainda não foi confirmada.' : '\nRepayment confirmed; remaining debt not yet confirmed.';
}

/** Run statuses where something may be in flight or its outcome is not known: a landed label never says "not sent" over them. */
const MAY_BE_IN_FLIGHT = new Set(['RESERVED', 'SUBMITTING', 'SUBMITTED', 'PENDING', 'HASH', 'SUBMISSION_RESULT_UNKNOWN', 'UNKNOWN', 'RECONCILIATION_REQUIRED',
  'RECOVERY_REQUIRED', 'INCONCLUSIVE', 'SIGNED', 'POSTING', 'POSTED', 'SOURCE_SUBMITTED', 'IN_FLIGHT']);
/**
 * BUILD-FLOFI-E2E-RELIABILITY-001 (channels review): the follow-up a landed label allows. Only a main action that was not sent, not submitted or
 * still awaits the wallet can be continued; one that is pending or unresolved may already have been sent, so it is checked, never started again.
 */
export function runLandedKind(r: Pick<RunLine, 'status' | 'landed'>): LandedKind | null {
  if (!r.landed) return null;
  const kind = landedKind(r.landed);
  return MAY_BE_IN_FLIGHT.has(r.status) && (kind === 'not-sent' || kind === 'not-submitted' || kind === 'awaiting-wallet') ? 'unresolved' : kind;
}
const LANDED_EN: Readonly<Record<LandedKind, string>> = {
  'not-sent': 'The token approval is confirmed onchain, but it moves no funds by itself; the main action was not sent. You can continue in FloFi with your wallet.',
  'awaiting-wallet': 'The token approval is confirmed onchain; the main action\'s wallet request is prepared and no submission is recorded yet. Check it in FloFi before doing anything else.',
  'not-submitted': 'The token approval is confirmed onchain, but it moves no funds by itself; the main action was not submitted. You can review it again in FloFi.',
  'pending': 'The main action was sent and awaits confirmation onchain. FloFi keeps checking it — do not start it again.',
  'failed': 'The main action failed onchain; the token approval stays confirmed and moves no funds by itself. Review it in FloFi.',
  'unresolved': 'The outcome of the main action is not known yet — it may have been sent. FloFi checks the existing attempt before any further action and never resends it; do not start it again.',
  'confirmed-unreconciled': 'A transaction is confirmed onchain; FloFi is still reconciling the workflow outcome. Do not start it again.',
  'later-incomplete': 'Earlier actions are confirmed onchain and remain recorded; a later action is not complete. Check it in FloFi.',
};
const LANDED_PT: Readonly<Record<LandedKind, string>> = {
  'not-sent': 'A aprovação do token está confirmada na rede, mas sozinha não movimenta fundos; a ação principal não foi enviada. Você pode continuar no FloFi com a sua carteira.',
  'awaiting-wallet': 'A aprovação do token está confirmada na rede; a solicitação da ação principal à carteira está preparada e nenhum envio foi registrado ainda. Verifique no FloFi antes de qualquer outra ação.',
  'not-submitted': 'A aprovação do token está confirmada na rede, mas sozinha não movimenta fundos; a ação principal não foi submetida. Você pode revisá-la de novo no FloFi.',
  'pending': 'A ação principal foi enviada e aguarda confirmação na rede. O FloFi continua verificando — não a inicie de novo.',
  'failed': 'A ação principal falhou na rede; a aprovação do token continua confirmada e sozinha não movimenta fundos. Revise no FloFi.',
  'unresolved': 'O resultado da ação principal ainda não é conhecido — ela pode ter sido enviada. O FloFi verifica a tentativa existente antes de qualquer outra ação e nunca a reenvia; não a inicie de novo.',
  'confirmed-unreconciled': 'Uma transação está confirmada na rede; o FloFi ainda está reconciliando o resultado do workflow. Não a inicie de novo.',
  'later-incomplete': 'Ações anteriores estão confirmadas na rede e continuam registradas; uma ação posterior não foi concluída. Verifique no FloFi.',
};

/** Pre-submission records are created by preparation, without a wallet request or any movement of funds. */
const RUN_EN: Readonly<Record<string, string>> = {
  SIMULATED: 'Simulation complete (read-only). Waiting for your review and wallet authorization in FloFi.',
  AUTHORIZED: 'Review accepted in FloFi. Wallet authorization is still required before submission.',
  PREPARED: 'Transaction prepared. Waiting for wallet authorization; submission is not confirmed.',
  SUBMITTING: 'Wallet authorization or submission is pending. No verified execution receipt is available.',
  SUBMISSION_RESULT_UNKNOWN: 'Submission outcome is unknown. FloFi must check the existing attempt before any further action.',
  HASH: 'Transaction reference recorded. Chain observation and independent reconciliation are still pending.',
  PENDING: 'Waiting for chain observation and independent reconciliation. No verified execution receipt is available yet.',
  CONFIRMED: 'Transaction confirmed. Independent reconciliation is still pending.',
  RECONCILED: 'Checking reconciliation evidence. No verified execution receipt is available yet.',
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (§9.2): a bridge delivery verified on the destination, waiting for network finality (never completed).
  DESTINATION_OBSERVED: 'Delivery found on the destination network, waiting for network finality and reconciliation. FloFi checks it automatically; no action or signature is needed. No verified execution receipt is available yet.',
};
const RUN_PT: Readonly<Record<string, string>> = {
  SIMULATED: 'Simulação concluída (somente leitura). Aguardando sua revisão e autorização na carteira no FloFi.',
  AUTHORIZED: 'Revisão aceita no FloFi. A autorização na carteira ainda é necessária antes do envio.',
  PREPARED: 'Transação preparada. Aguardando autorização na carteira; o envio não está confirmado.',
  SUBMITTING: 'Autorização na carteira ou envio pendente. Ainda não há recibo de execução verificado.',
  SUBMISSION_RESULT_UNKNOWN: 'O resultado do envio é desconhecido. O FloFi precisa verificar a tentativa existente antes de qualquer outra ação.',
  HASH: 'Referência da transação registrada. A observação na rede e a reconciliação independente ainda estão pendentes.',
  PENDING: 'Aguardando observação na rede e reconciliação independente. Ainda não há recibo de execução verificado.',
  CONFIRMED: 'Transação confirmada. A reconciliação independente ainda está pendente.',
  RECONCILED: 'Verificando as evidências de reconciliação. Ainda não há recibo de execução verificado.',
  DESTINATION_OBSERVED: 'Entrega encontrada na rede de destino, aguardando a confirmação definitiva da rede e a reconciliação. O FloFi verifica automaticamente; nenhuma ação ou assinatura é necessária. Ainda não há recibo de execução verificado.',
};

const EN = {
  firstContact: (support: string, privacy: string) => `FloFi (automated assistant). I compose DeFi strategies for you to review and sign in FloFi. I can't sign, execute or move funds, and nothing you write here authorizes anything. Never send a private key or seed phrase. Human support: ${support}. Privacy: ${privacy}. Reply STOP to stop messages.`,
  help: (support: string, privacy: string) => `What I can do: compose a strategy from your message (for example "Supply 100 USDC on Aave on Base"), ask for anything missing, correct it ("make it 50"), and tell you its status (STATUS). LINK sends a fresh approval link, NEW starts over, STOP stops messages.\nWorkflows: after a proposal, ADD STEP keeps it and you describe the next action; STEPS, REMOVE STEP n and MOVE STEP n TO m edit the list; the whole workflow gets ONE approval link.\nExecution happens only in FloFi, with your own wallet, after a fresh simulation and your review of the Strategy Manifest — or, where a proposal offers a Phantom or Solflare button, in that wallet app after FloFi's Review here. Messages here never authorize anything.\nHuman support: ${support}. Privacy: ${privacy}.`,
  ready: 'Strategy ready:',
  network: (labels: string, real: boolean) => `Network: ${labels}${real ? ' — REAL FUNDS' : ' (test funds)'}`,
  preview: (p: PreviewNote) => p.kind === 'PASSED' ? `Simulation preview passed (read-only${p.provenance === 'MOCKED' ? ', MOCKED' : ''}). FloFi simulates again before your review.`
    : p.kind === 'MARKET_QUOTE' ? `${marketQuote(p.quote, 'EN')} Connect a Solana wallet in FloFi for simulation and Review.`
    : p.kind === 'WORKFLOW' ? `Workflow preview: ${p.simulated}/${p.total} steps simulated against current state.${workflowQuotes(p.quotes, 'EN')}${p.pending ? ` ${p.pending} await earlier steps' received funds.` : ''}${p.codes.length ? ` ${previewDetails(p.codes, 'EN')}.` : ''} FloFi freshly simulates every step after the previous step reconciles, before your Manifest review and wallet signature.`
    : p.kind === 'FAILED' ? `Preview unavailable. ${previewDetails([p.code], 'EN')}. Open FloFi to continue.`
      : p.kind === 'SKIPPED' ? 'FloFi runs the simulation when you open it.' : 'FloFi runs the simulation when you open it.',
  authorize: (wallet: string | null, minutes: number) => `Nothing is authorized yet: open FloFi${wallet ? `, connect the wallet ${wallet}` : ', connect your wallet'}, review the Strategy Manifest and sign there. The link works once and expires in ${minutes} minutes.`,
  ai: 'Interpreted from your message with an AI assistant. It is not financial advice; you decide.',
  linkLabel: 'Authorize',
  // BUILD-FLOFI-PRODUCT-CORRECTIONS (Telegram): the button of a channel that shows buttons beside the link, and Telegram's own /start message.
  reviewLabel: 'Review and sign',
  start: (support: string) => ({ title: `Hi! I set up swaps, transfers and alerts on ${MAINNET_COUNT} networks.`,
    body: `You review and sign in FloFi, never here. Never send your private key or seed phrase.\nSupport: ${support}` }),
  startActions: { swap: 'Swap', trending: 'Trending', alert: 'Create alert' },
  startSwap: 'How much, and which tokens? For example: “swap 0.1 USDC for ETH”.',
  startAlert: 'Which token, and at what price? For example: “alert me when ETH falls below $2,000”.',
  swapNetwork: (amount: string, input: string, output: string) => `Swap ${amount} ${input} for ${output}. On which network?`,
  /** BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: under an approval that offers native signing. */
  nativeNote: 'Or sign in your wallet app with the Phantom or Solflare button: FloFi shows the Review here first, then your wallet asks you to confirm the exact transaction. Signing this way shares this operation\'s status and receipt with this conversation.',
  authority: 'Nothing can be authorized here — not with "yes", "confirm" or any other message. To execute, open FloFi with the approval link, connect your wallet, check the fresh simulation and the Strategy Manifest, and sign there (or, where a proposal offers it, use its Phantom or Solflare button: your wallet app asks you to confirm the exact transaction). Send LINK for a fresh link.',
  // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: an unmapped refusal is explained in plain words (`platform/conversation-state.ts`), never by its closed code.
  refused: (code: string) => REFUSALS_EN[code] ?? `FloFi couldn't prepare an approval link. ${userFacingError(code).EN} Nothing was proposed.`,
  proposalKept: 'The proposal I had already prepared did not change. To cancel it, reply CANCEL.',
  noPending: 'There is no pending strategy. Tell me what you want to do.',
  proposalOver: 'That proposal is over. Nothing else changed.',
  cancelled: 'Cancelled. The previous approval link no longer works.',
  replaced: 'The previous approval link no longer works.',
  linkLost: 'Your approval link could not be delivered, so it was withdrawn. Send LINK for a fresh one.',
  noApproval: 'There is no proposal from this chat yet.',
  approval: (status: string, expires: string) => APPROVAL_EN[status]?.(expires) ?? `Proposal: ${status}.`,
  notShared: 'The wallet owner has not shared run status with this chat (it can be turned on in FloFi).',
  noRuns: 'No simulation or execution record is available from this proposal yet.',
  runsOlder: 'No run of this proposal is among the wallet\'s most recent runs; older runs were not checked here. Open FloFi to see all your runs.',
  runsUnknown: 'Some run records of this proposal could not be read right now, so their status is unknown — this is not evidence that nothing was sent. Send STATUS again in a moment.',
  run: (r: RunLine) => r.bitcoinBridge ? bitcoinRunLine(r, 'EN') : observationLine(r, 'EN') ?? (r.reconciled ? `Execution reconciled ✅ · evidence: ${r.evidenceEnvironment ?? 'unknown'} · outcome: ${r.evidenceOutcome ?? 'unknown'}${r.evidenceBundleHash ? ` · bundle ${shorten(r.evidenceBundleHash)}` : ''}${repayLine(r, 'EN')}${r.receiptUrl ? `\nReceipt: ${r.receiptUrl}` : ''}`
    // A terminal run keeps its terminal sentence (never "continue"); the landed label only says what is confirmed onchain.
    : r.terminal ? `${r.landed ? `${r.landed}. ` : ''}Workflow ended without verified execution (${r.errorCode ?? r.status}). See FloFi for details.`
    // §9.2: the finality wait is said as such, before what landed at the source (the delivery is already found on the destination).
    : r.status === 'DESTINATION_OBSERVED' ? RUN_EN.DESTINATION_OBSERVED!
    : r.landed ? `${r.landed}. ${LANDED_EN[runLandedKind(r)!]}`
      : RUN_EN[r.status] ?? `Workflow status: ${r.status}. No verified execution receipt is available yet.`),
  loaded: 'Your proposal is loaded in FloFi for the connected wallet. Loading it does not authorize or submit a transaction. Check FloFi for the current workflow status.',
  secret: 'Never send a private key or seed phrase — FloFi never needs one. I did not store this message or send it to any AI, but it already reached the messaging provider: if it was real, treat it as compromised and move your funds to a new wallet.',
  unsupported: 'I can only read text messages. Please write what you want to do.',
  late: 'Your message reached FloFi late, so I did not act on it. Please send it again if you still want it.',
  optedOut: 'You will not receive more messages from FloFi here. Reply START to resume.',
  optedIn: 'Messages resumed.',
  subscribed: (owner: string, days: number) => `This chat now receives FloFi automation notifications for ${owner} (for ${days} days; send STOP to end them, or unlink in FloFi). A notification never authorizes anything: it only points you to FloFi, where your own wallet decides.`,
  subscribedAccount: (days: number) => `This chat now receives FloFi automation notifications for every wallet of your FloFi account (for ${days} days; send STOP to end them, or unlink in FloFi). A notification never authorizes anything: it only points you to FloFi, where your own wallet decides.`,
  subscribedAlready: 'This chat is already connected to FloFi notifications.',
  subscribeFailed: 'That code is not valid (it may have expired or been used). Create a new one in FloFi → Automations → Notifications.',
  subscribeUnavailable: 'Automation notifications are not available in this chat.',
  grammarOnly: 'I could not read that as a strategy. Try for example: "supply 100 USDC to Aave on Base beneficiary 0x…" or "swap 1 USDC to WETH on Base slippage 50 bps". Send HELP for more.',
  choose: 'Reply with the number of your choice.',
  busy: 'Too many messages right now — please wait a moment and try again.',
  error: 'Something went wrong on FloFi\'s side. Nothing was proposed or authorized. Please try again.',
  // BUILD-CHAT-E2E-001: multi-step workflows — the step list, authorization counts and the run's durable status.
  stepsFull: (max: number) => `A workflow has at most ${max} steps.`,
  stepUnknown: (count: number) => count ? `There is no such step. This workflow has ${count} step${count === 1 ? '' : 's'}.` : 'There are no steps yet. Tell me what you want to do.',
  // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: one-tap actions under an approval message, and the guards that never carry an applied workflow's steps forward.
  actions: { status: 'Check status', add: 'Add step', cancel: 'Cancel' },
  stepAfterApplied: 'Your previous workflow is already in your FloFi signing flow, so it may have run. Its steps will not be added again: describe the next action and it becomes a new, separate workflow.',
  workflowApplied: 'That workflow is already in your FloFi signing flow, so it cannot be edited here. Describe a new action to start a separate workflow.',
  earlierApplied: 'Your earlier workflow is already in your FloFi signing flow; its steps are not included again.',
  separateProposal: 'Your earlier proposal is already in your FloFi signing flow and may have run. This is a new, separate proposal: it does not replace or undo the earlier one.',
  linkApplied: 'That proposal is already in your FloFi signing flow, so it may have run. A new link would propose it again, so none was sent. To do it again on purpose, describe the action as a new request.',
  cancelApplied: 'This request is already in your FloFi signing flow, so it cannot be cancelled here. Reject it in your wallet or stop it in the FloFi signing page. Nothing confirmed onchain can be undone.',
  stepKept: (n: number) => `Step ${n} kept. Describe step ${n + 1}: it runs only after step ${n} is reconciled. STEPS shows the workflow; NEW starts over.`,
  stepsList: (lines: readonly string[]) => lines.length ? `Workflow (${lines.length} step${lines.length === 1 ? '' : 's'}):\n${lines.map((line, i) => `${i + 1}. ${line}`).join('\n')}`
    : 'There are no steps yet. Tell me what you want to do.',
  authorizations: (a: AuthorizationFacts) => [...a.confirm !== null ? [`Authorizations: at least ${a.confirm} wallet ${a.confirm === 1 ? 'confirmation' : 'confirmations'} in FloFi — one per step, each after a fresh simulation.`] : [],
    // User-funded groups: one line with the count and who pays (it replaces the per-step fee line: a batch runs several steps in one transaction).
    ...a.groups ? [`${a.confirm !== null ? 'Or, in groups' : 'Authorizations, in groups'} of same-network steps: ${a.groups.atLeast ? 'at least ' : ''}${a.groups.interactions} wallet `
      + `interaction${a.groups.interactions === 1 ? '' : 's'} in FloFi. ${a.confirm !== null ? 'Either way your' : 'Your'} own wallet pays every network fee; FloFi never pays gas.`]
      : ['One authorization is not one transaction: each step pays its own network fees.']],
  workflowRun: (r: RunFacts) => [`Workflow: ${RUN_STATE_EN[r.state] ?? r.state}`, ...r.steps.map(step => `${step.index + 1}. ${ACTION_EN[step.action] ?? step.action} — `
    + `${step.observation ? RUN_OBSERVATION[step.observation].EN : STEP_STATE_EN[step.state] ?? step.state}`
    + `${step.transaction ? ` · tx ${shorten(step.transaction)}` : ''}${step.receiptUrl ? `\nReceipt: ${step.receiptUrl}` : ''}`)].join('\n'),
  stepReady: (n: number, url: string) => `Step ${n} is ready for your signature in FloFi: ${url}\nYour wallet proves it is you there; nothing is authorized until you sign.`,
  batchAnswered: (from: number, to: number, url: string) => `Your wallet answered the batch request for ${from === to ? `step ${from}` : `steps ${from}–${to}`}; FloFi has `
    + `not recorded its transactions yet. If FloFi is not open, open it so your wallet can report them and FloFi can reconcile them: ${url}\n`
    + 'Do not send the batch again: it may already have executed.',
  runOpen: (url: string) => `This workflow is already running. Continue it in FloFi: ${url}\nA new link would start it again from the first step, so none was created.`,
  runDone: 'Workflow completed: every step reconciled ✅',
  runHalted: 'Workflow partially completed: the reconciled steps stay done and their funds rest in your wallet. See FloFi for the step that stopped.',
  runHaltedNothingSent: (resumable: boolean) => `Workflow stopped before anything was sent: your funds stay in your wallet. ${resumable
    ? 'In FloFi you can run each step through its own flow, or end it.' : 'Open FloFi to decide what happens next.'}`,
  runHaltedStopped: 'Workflow stopped before any step completed. FloFi submits nothing more of it; open FloFi to decide what happens next.',
  runHaltedUnclassified: 'Workflow stopped. FloFi submits nothing more of it; open FloFi to see what each step did and decide what happens next.',
  // A halt while a batch handed to the wallet has no recorded answer: it may have executed, so never "before any step completed" or "nothing was sent".
  // "Never recorded", not "never reached FloFi": an answer may have arrived after the stop and been refused (WALLET_BATCH_ANSWERED_AFTER_STOP, logged).
  runHaltedBatchUnknown: (partial: boolean) => `${partial ? 'Workflow partially completed: the reconciled steps stay done. ' : 'Workflow stopped. '}A batch was `
    + 'handed to your wallet and FloFi never recorded an answer for it: it may have executed before its on-chain deadline. Check your wallet\'s activity. FloFi submits '
    + 'nothing more of it; open FloFi to decide what happens next.',
  runAttention: 'A submitted step has no final outcome yet. FloFi keeps observing it and never resubmits it.',
  runEnded: (code: string) => `Workflow ended without completing (${code}). See FloFi for details.`,
  runEndedBatchUnknown: 'Workflow ended. A batch was handed to your wallet and FloFi never recorded an answer for it: it may have executed before its on-chain deadline. '
    + 'Check your wallet\'s activity.',
};
/** `groups`: the user-funded execution groups the owner is offered in FloFi (null: not offered); `atLeast` while the count is a lower bound. */
export type AuthorizationFacts = { readonly confirm: number | null; readonly groups: { readonly interactions: number; readonly atLeast: boolean } | null };
export type RunFacts = { readonly state: string; readonly steps: readonly { readonly index: number; readonly action: string; readonly state: string; readonly transaction: string | null;
  readonly receiptUrl?: string; readonly observation?: RunObservationCode }[] };
/** A bare HALTED (how it stopped is not known here) is worded neutrally: never "partially completed", never "nothing was sent". */
const RUN_STATE_EN: Readonly<Record<string, string>> = { PENDING: 'waiting for you to choose how to authorize it', RUNNING: 'running', COMPLETED: 'completed ✅',
  HALTED: 'stopped', HALTED_PARTIAL: 'partially completed', HALTED_NOTHING_SENT: 'stopped before anything was sent', HALTED_STOPPED: 'stopped', FAILED: 'failed',
  REFUNDED: 'refunded', ATTENTION: 'needs attention', CANCELLED: 'ended', EXPIRED: 'expired' };
const STEP_STATE_EN: Readonly<Record<string, string>> = { PENDING: 'waiting', READY: 'ready for your signature', AWAITING_OWNER: 'in your wallet', DELEGATED: 'authorized',
  GROUP_WAITING: 'waiting for your wallet', GROUP_SIGNED: 'signed in your wallet', GROUP_NOT_SIGNED: 'not signed', OUTCOME_UNKNOWN: 'outcome unknown — it may have executed; check your wallet\'s activity',
  RECONCILED: 'reconciled ✅', REFUNDED: 'refund confirmed', FAILED: 'failed', UNCERTAIN: 'outcome pending', SKIPPED: 'not run', BLOCKED: 'stopped before submission' };
const ACTION_EN: Readonly<Record<string, string>> = { swap: 'Swap', bridge: 'Bridge', supply: 'Supply', borrow: 'Borrow', repay: 'Repay', withdraw: 'Withdraw',
  add_liquidity: 'Add liquidity', transfer: 'Transfer', lending_composition: 'Lending composition', batch_payment: 'Batch Payment' };
const RUN_STATE_PT: Readonly<Record<string, string>> = { PENDING: 'esperando você escolher como autorizar', RUNNING: 'em execução', COMPLETED: 'concluído ✅',
  HALTED: 'interrompido', HALTED_PARTIAL: 'parcialmente concluído', HALTED_NOTHING_SENT: 'interrompido antes de qualquer envio', HALTED_STOPPED: 'interrompido', FAILED: 'falhou',
  REFUNDED: 'reembolsado', ATTENTION: 'requer atenção', CANCELLED: 'encerrado', EXPIRED: 'expirado' };
const STEP_STATE_PT: Readonly<Record<string, string>> = { PENDING: 'em espera', READY: 'pronta para sua assinatura', AWAITING_OWNER: 'na sua carteira', DELEGATED: 'autorizada',
  GROUP_WAITING: 'aguardando a sua carteira', GROUP_SIGNED: 'assinada na sua carteira', GROUP_NOT_SIGNED: 'não assinada', OUTCOME_UNKNOWN: 'resultado desconhecido — pode ter sido executada; confira a atividade da sua carteira',
  RECONCILED: 'reconciliada ✅', REFUNDED: 'reembolso confirmado', FAILED: 'falhou', UNCERTAIN: 'resultado pendente', SKIPPED: 'não executada', BLOCKED: 'parada antes do envio' };
const ACTION_PT: Readonly<Record<string, string>> = { swap: 'Troca', bridge: 'Ponte entre redes', supply: 'Depósito', borrow: 'Empréstimo', repay: 'Pagamento de dívida', withdraw: 'Saque',
  add_liquidity: 'Liquidez', transfer: 'Transferência', lending_composition: 'Composição de empréstimo', batch_payment: 'Pagamento em lote' };
const REFUSALS_EN: Readonly<Record<string, string>> = {
  MAINNET_HANDOFF_DISABLED_BY_POLICY: 'This strategy uses a mainnet (real funds). Proposals with real funds are disabled for this channel.',
  TEST_FUNDS_HANDOFF_DISABLED_BY_POLICY: 'Test-network proposals are disabled for this channel.',
  FLOW_NOT_ENABLED_IN_DEPLOYMENT: 'FloFi cannot execute this strategy on this deployment right now. Nothing was proposed.',
  OWNER_EXECUTION_NOT_ENABLED_IN_DEPLOYMENT: 'FloFi cannot execute this strategy on this deployment right now. Nothing was proposed.',
  NO_EXECUTION_FLOW: 'FloFi has no execution flow for this strategy. Nothing was proposed.',
  OWNER_EXECUTION_NOT_IMPLEMENTED: 'FloFi has no execution flow for this strategy. Nothing was proposed.',
  CLOUD_RUNTIME_NOT_CONFIGURED: 'FloFi cannot execute strategies on this deployment. Nothing was proposed.',
  MCP_CLOUD_RUNTIME_REQUIRED: 'FloFi cannot execute strategies on this deployment. Nothing was proposed.',
  MULTI_STEP_SEQUENCE_NOT_IMPLEMENTED: 'FloFi cannot execute this sequence of steps yet. Nothing was proposed.',
  REVIEW_BLOCKED: 'FloFi\'s review blocks this strategy, so no approval link was created.',
  HANDOFF_RATE_LIMITED: 'Too many approval links in a short time — please wait and try again.',
  HANDOFF_PENDING_LIMIT: 'Too many open approval links — send NEW to start over.',
  CHANNEL_STRATEGY_PARITY_FAILED: 'FloFi could not turn that into a canonical strategy. Nothing was proposed.',
  STRATEGY_SCHEMA_INVALID: 'FloFi could not turn that into a canonical strategy. Nothing was proposed.',
  TEST_NETWORK_NOT_AVAILABLE: 'FloFi runs on mainnets only, with real funds: test networks such as Base Sepolia or Solana Devnet are not available. Nothing was proposed. Name the mainnet you want (for example Base, Arbitrum One, Ethereum, Solana or Robinhood Chain) and the amount.',
  WORKFLOW_RUNS_NOT_ENABLED: 'FloFi cannot run multi-step workflows on this deployment yet. Nothing was proposed.',
  DEPENDENT_AMOUNT_SOURCE_NOT_IMPLEMENTED: 'A step that spends what another step delivers could not resolve the earlier step\'s received amount here. Nothing was proposed.',
  CHANNEL_INTENDED_WALLETS_DIFFER: 'These steps name different wallets; one workflow is approved by one owner. Nothing was proposed.',
};
const APPROVAL_EN: Readonly<Record<string, (expires: string) => string>> = {
  PENDING: e => `Proposal waiting for you to open it in FloFi (expires ${e}).`, CLAIMED: () => 'Proposal loaded for a wallet in FloFi; nothing is signed yet.',
  APPLIED: () => 'Proposal in a FloFi workflow; any execution needs the wallet owner\'s review and signature there.', EXPIRED: () => 'Proposal expired. Send LINK for a fresh one.',
  SUPERSEDED: () => 'Proposal replaced by a newer one.', REVOKED: () => 'Proposal withdrawn.', STALE: () => 'Proposal no longer valid with FloFi\'s current rules. Send NEW.',
};

type Copy = typeof EN;
const PT: Copy = {
  firstContact: (support, privacy) => `FloFi (assistente automático). Eu monto estratégias DeFi para você revisar e assinar no FloFi. Não posso assinar, executar nem mover fundos, e nada do que você escrever aqui autoriza qualquer coisa. Nunca envie chave privada ou frase-semente. Suporte humano: ${support}. Privacidade: ${privacy}. Responda PARAR para não receber mais mensagens.`,
  help: (support, privacy) => `O que posso fazer: montar uma estratégia a partir da sua mensagem (por exemplo "Coloca 100 USDC na Aave na Base"), perguntar o que faltar, corrigir ("muda para 50") e informar o status (ESTADO). LINK envia um novo link de aprovação, NOVO recomeça, PARAR interrompe as mensagens.\nFluxos: depois de uma proposta, ADICIONAR ETAPA a mantém e você descreve a próxima ação; ETAPAS, REMOVER ETAPA n e MOVER ETAPA n PARA m editam a lista; o fluxo inteiro recebe UM link de aprovação.\nA execução acontece só no FloFi, com a sua própria carteira, depois de uma nova simulação e da sua revisão do Strategy Manifest — ou, quando uma proposta oferece um botão Phantom ou Solflare, nesse app de carteira depois da Revisão da FloFi aqui. Mensagens aqui nunca autorizam nada.\nSuporte humano: ${support}. Privacidade: ${privacy}.`,
  ready: 'Estratégia pronta:',
  network: (labels, real) => `Rede: ${labels}${real ? ' — FUNDOS REAIS' : ' (fundos de teste)'}`,
  preview: p => p.kind === 'PASSED' ? `Prévia da simulação aprovada (somente leitura${p.provenance === 'MOCKED' ? ', MOCKED' : ''}). O FloFi simula de novo antes da sua revisão.`
    : p.kind === 'MARKET_QUOTE' ? `${marketQuote(p.quote, 'PT')} Conecte uma carteira Solana no FloFi para simular e revisar.`
    : p.kind === 'WORKFLOW' ? `Prévia do fluxo: ${p.simulated}/${p.total} etapas simuladas no estado atual.${workflowQuotes(p.quotes, 'PT')}${p.pending ? ` ${p.pending} aguardam os fundos recebidos das etapas anteriores.` : ''}${p.codes.length ? ` ${previewDetails(p.codes, 'PT')}.` : ''} O FloFi simula cada etapa depois da reconciliação anterior, antes da revisão do Manifest e da assinatura da carteira.`
    : p.kind === 'FAILED' ? `Prévia indisponível. ${previewDetails([p.code], 'PT')}. Abra o FloFi para continuar.` : 'O FloFi roda a simulação quando você abrir.',
  authorize: (wallet, minutes) => `Nada está autorizado ainda: abra o FloFi${wallet ? `, conecte a carteira ${wallet}` : ', conecte sua carteira'}, revise o Strategy Manifest e assine lá. O link funciona uma vez e expira em ${minutes} minutos.`,
  ai: 'Interpretado da sua mensagem com um assistente de IA. Não é recomendação financeira; a decisão é sua.',
  linkLabel: 'Autorizar',
  reviewLabel: 'Revisar e assinar',
  start: support => ({ title: `Oi! Eu monto trocas, envios e alertas em ${MAINNET_COUNT} redes.`,
    body: `Você revisa e assina no FloFi, nunca aqui. Nunca envie sua chave ou frase-semente.\nSuporte: ${support}` }),
  startActions: { swap: 'Trocar', trending: 'Em alta', alert: 'Criar alerta' },
  startSwap: 'Quanto e quais tokens? Por exemplo: “trocar 0,1 USDC por ETH”.',
  startAlert: 'Qual token e a que preço? Por exemplo: “me avise quando ETH cair abaixo de $2.000”.',
  swapNetwork: (amount, input, output) => `Trocar ${amount} ${input} por ${output}. Em qual rede?`,
  nativeNote: 'Ou assine no app da sua carteira pelo botão Phantom ou Solflare: a FloFi mostra a Revisão aqui primeiro, depois a sua carteira pede a confirmação da transação exata. Assinando assim, o status e o recibo desta operação são compartilhados com esta conversa.',
  authority: 'Nada pode ser autorizado aqui — nem com "sim", "confirmo" ou qualquer outra mensagem. Para executar, abra o FloFi pelo link de aprovação, conecte sua carteira, confira a nova simulação e o Strategy Manifest e assine lá (ou, quando a proposta oferecer, use o botão Phantom ou Solflare: o app da sua carteira pede a confirmação da transação exata). Envie LINK para um novo link.',
  refused: code => REFUSALS_PT[code] ?? `O FloFi não conseguiu preparar um link de aprovação. ${userFacingError(code).PT} Nada foi proposto.`,
  proposalKept: 'A proposta que eu já tinha preparado não mudou. Para cancelá-la, responda CANCELAR.',
  noPending: 'Não há estratégia pendente. Diga o que você quer fazer.',
  proposalOver: 'Essa proposta já acabou. Nada mais mudou.',
  cancelled: 'Cancelado. O link de aprovação anterior não funciona mais.',
  replaced: 'O link de aprovação anterior não funciona mais.',
  linkLost: 'Seu link de aprovação não pôde ser entregue, então foi retirado. Envie LINK para um novo.',
  noApproval: 'Ainda não há proposta desta conversa.',
  approval: (status, expires) => APPROVAL_PT[status]?.(expires) ?? `Proposta: ${status}.`,
  notShared: 'O dono da carteira não compartilhou o status das execuções com esta conversa (dá para ativar no FloFi).',
  noRuns: 'Ainda não há registro de simulação ou execução disponível para esta proposta.',
  runsOlder: 'Nenhuma execução desta proposta está entre as execuções mais recentes da carteira; as mais antigas não foram verificadas aqui. Abra o FloFi para ver todas as suas execuções.',
  runsUnknown: 'Alguns registros de execução desta proposta não puderam ser lidos agora, então o status deles é desconhecido — isso não é prova de que nada foi enviado. Envie ESTADO de novo em instantes.',
  run: r => r.bitcoinBridge ? bitcoinRunLine(r, 'PT') : observationLine(r, 'PT') ?? (r.reconciled ? `Execução reconciliada ✅ · evidência: ${r.evidenceEnvironment ?? 'desconhecida'} · resultado: ${r.evidenceOutcome ?? 'desconhecido'}${r.evidenceBundleHash ? ` · bundle ${shorten(r.evidenceBundleHash)}` : ''}${repayLine(r, 'PT')}${r.receiptUrl ? `\nRecibo: ${r.receiptUrl}` : ''}`
    : r.terminal ? `${r.landed ? `${LANDED_LABELS_PT[r.landed] ?? r.landed}. ` : ''}Workflow terminou sem execução verificada (${r.errorCode ?? r.status}). Veja os detalhes no FloFi.`
    : r.status === 'DESTINATION_OBSERVED' ? RUN_PT.DESTINATION_OBSERVED!
    : r.landed ? `${LANDED_LABELS_PT[r.landed] ?? r.landed}. ${LANDED_PT[runLandedKind(r)!]}`
      : RUN_PT[r.status] ?? `Estado do workflow: ${r.status}. Ainda não há recibo de execução verificado.`),
  loaded: 'Sua proposta foi carregada no FloFi para a carteira conectada. Carregá-la não autoriza nem envia uma transação. Confira o estado atual do workflow no FloFi.',
  secret: 'Nunca envie chave privada ou frase-semente — o FloFi nunca precisa disso. Não guardei esta mensagem nem a enviei para nenhuma IA, mas ela já passou pelo provedor de mensagens: se era real, considere-a comprometida e mova seus fundos para uma nova carteira.',
  unsupported: 'Só consigo ler mensagens de texto. Escreva o que você quer fazer.',
  late: 'Sua mensagem chegou atrasada ao FloFi, então não agi sobre ela. Envie de novo se ainda quiser.',
  optedOut: 'Você não vai receber mais mensagens do FloFi aqui. Responda VOLTAR para retomar.',
  optedIn: 'Mensagens retomadas.',
  subscribed: (owner, days) => `Esta conversa agora recebe as notificações de automações do FloFi para ${owner} (por ${days} dias; envie PARAR para encerrar, ou desvincule no FloFi). Uma notificação nunca autoriza nada: ela só leva você ao FloFi, onde a sua própria carteira decide.`,
  subscribedAccount: days => `Esta conversa agora recebe as notificações de automações do FloFi de todas as carteiras da sua conta FloFi (por ${days} dias; envie PARAR para encerrar, ou desvincule no FloFi). Uma notificação nunca autoriza nada: ela só leva você ao FloFi, onde a sua própria carteira decide.`,
  subscribedAlready: 'Esta conversa já está conectada às notificações da FloFi.',
  subscribeFailed: 'Esse código não é válido (pode ter expirado ou já ter sido usado). Crie um novo no FloFi → Automações → Notificações.',
  subscribeUnavailable: 'As notificações de automações não estão disponíveis nesta conversa.',
  grammarOnly: 'Não consegui ler isso como uma estratégia. Tente por exemplo: "supply 100 USDC to Aave on Base beneficiary 0x…" ou "swap 1 USDC to WETH on Base slippage 50 bps". Envie AJUDA para mais.',
  choose: 'Responda com o número da sua escolha.',
  busy: 'Muitas mensagens agora — espere um momento e tente de novo.',
  error: 'Algo deu errado do lado do FloFi. Nada foi proposto nem autorizado. Tente de novo.',
  stepsFull: max => `Um fluxo tem no máximo ${max} etapas.`,
  stepUnknown: count => count ? `Essa etapa não existe. Este fluxo tem ${count} etapa${count === 1 ? '' : 's'}.` : 'Ainda não há etapas. Diga o que você quer fazer.',
  actions: { status: 'Ver status', add: 'Adicionar passo', cancel: 'Cancelar' },
  stepAfterApplied: 'O seu fluxo anterior já foi aberto para assinatura no FloFi, então pode ter sido executado. As etapas dele não serão adicionadas de novo: descreva a próxima ação e ela vira um fluxo novo e separado.',
  workflowApplied: 'Esse fluxo já foi aberto para assinatura no FloFi, então não pode ser editado aqui. Descreva uma nova ação para começar um fluxo separado.',
  earlierApplied: 'O seu fluxo anterior já foi aberto para assinatura no FloFi; as etapas dele não são incluídas de novo.',
  separateProposal: 'A sua proposta anterior já foi aberta para assinatura no FloFi e pode ter sido executada. Esta é uma proposta nova e separada: não substitui nem desfaz a anterior.',
  linkApplied: 'Essa proposta já foi aberta para assinatura no FloFi, então pode ter sido executada. Um novo link a proporia de novo, então nenhum foi enviado. Para fazer de novo de propósito, descreva a ação como um pedido novo.',
  cancelApplied: 'Este pedido já foi aberto para assinatura no FloFi, então não pode ser cancelado aqui. Rejeite-o na sua carteira ou interrompa-o na página de assinatura do FloFi. Nada confirmado na rede pode ser desfeito.',
  stepKept: n => `Etapa ${n} mantida. Descreva a etapa ${n + 1}: ela só roda depois que a etapa ${n} for reconciliada. ETAPAS mostra o fluxo; NOVO recomeça.`,
  stepsList: lines => lines.length ? `Fluxo (${lines.length} etapa${lines.length === 1 ? '' : 's'}):\n${lines.map((line, i) => `${i + 1}. ${line}`).join('\n')}`
    : 'Ainda não há etapas. Diga o que você quer fazer.',
  authorizations: a => [...a.confirm !== null ? [`Autorizações: pelo menos ${a.confirm} ${a.confirm === 1 ? 'confirmação' : 'confirmações'} na carteira no FloFi — uma por etapa, cada uma depois de uma nova simulação.`] : [],
    ...a.groups ? [`${a.confirm !== null ? 'Ou, em grupos' : 'Autorizações, em grupos'} de etapas na mesma rede: ${a.groups.atLeast ? 'pelo menos ' : ''}${a.groups.interactions} `
      + `interaç${a.groups.interactions === 1 ? 'ão' : 'ões'} na carteira no FloFi. ${a.confirm !== null ? 'Em qualquer caso, a' : 'A'} sua própria carteira paga todas as taxas `
      + 'de rede; o FloFi nunca paga gas.']
      : ['Uma autorização não é uma transação: cada etapa paga as suas próprias taxas de rede.']],
  workflowRun: r => [`Fluxo: ${RUN_STATE_PT[r.state] ?? r.state}`, ...r.steps.map(step => `${step.index + 1}. ${ACTION_PT[step.action] ?? step.action} — `
    + `${step.observation ? RUN_OBSERVATION[step.observation].PT : STEP_STATE_PT[step.state] ?? step.state}`
    + `${step.transaction ? ` · tx ${shorten(step.transaction)}` : ''}${step.receiptUrl ? `\nRecibo: ${step.receiptUrl}` : ''}`)].join('\n'),
  stepReady: (n, url) => `A etapa ${n} está pronta para a sua assinatura no FloFi: ${url}\nA sua carteira prova que é você lá; nada é autorizado até você assinar.`,
  batchAnswered: (from, to, url) => `A sua carteira respondeu ao pedido do lote ${from === to ? `da etapa ${from}` : `das etapas ${from}–${to}`}; o FloFi ainda não `
    + `registrou as transações dele. Se o FloFi não estiver aberto, abra-o para que a sua carteira as informe e o FloFi possa reconciliá-las: ${url}\n`
    + 'Não envie o lote de novo: ele pode já ter sido executado.',
  runOpen: url => `Este fluxo já está em execução. Continue no FloFi: ${url}\nUm novo link o começaria de novo pela primeira etapa, então nenhum foi criado.`,
  runDone: 'Fluxo concluído: todas as etapas reconciliadas ✅',
  runHalted: 'Fluxo parcialmente concluído: as etapas reconciliadas ficam feitas e os fundos delas ficam na sua carteira. Veja no FloFi a etapa que parou.',
  runHaltedNothingSent: resumable => `Fluxo interrompido antes de qualquer envio: seus fundos ficam na sua carteira. ${resumable
    ? 'No FloFi você pode executar cada etapa pelo próprio fluxo, ou encerrá-lo.' : 'Abra o FloFi para decidir o que acontece a seguir.'}`,
  runHaltedStopped: 'Fluxo interrompido antes de concluir qualquer etapa. O FloFi não envia mais nada dele; abra o FloFi para decidir o que acontece a seguir.',
  runHaltedUnclassified: 'Fluxo interrompido. O FloFi não envia mais nada dele; abra o FloFi para ver o que cada etapa fez e decidir o que acontece a seguir.',
  runHaltedBatchUnknown: partial => `${partial ? 'Fluxo parcialmente concluído: as etapas reconciliadas ficam feitas. ' : 'Fluxo interrompido. '}Um lote foi `
    + 'entregue à sua carteira e o FloFi nunca registrou uma resposta para ele: ele pode ter sido executado antes do prazo na rede. Confira a atividade da sua carteira. '
    + 'O FloFi não envia mais nada dele; abra o FloFi para decidir o que acontece a seguir.',
  runAttention: 'Uma etapa enviada ainda não tem resultado final. O FloFi continua a observá-la e nunca a reenvia.',
  runEnded: code => `O fluxo terminou sem concluir (${code}). Veja os detalhes no FloFi.`,
  runEndedBatchUnknown: 'O fluxo terminou. Um lote foi entregue à sua carteira e o FloFi nunca registrou uma resposta para ele: ele pode ter sido executado antes do prazo na rede. '
    + 'Confira a atividade da sua carteira.',
};
const REFUSALS_PT: Readonly<Record<string, string>> = {
  MAINNET_HANDOFF_DISABLED_BY_POLICY: 'Esta estratégia usa uma mainnet (fundos reais). Propostas com fundos reais estão desativadas neste canal.',
  TEST_FUNDS_HANDOFF_DISABLED_BY_POLICY: 'Propostas em redes de teste estão desativadas neste canal.',
  FLOW_NOT_ENABLED_IN_DEPLOYMENT: 'O FloFi não pode executar esta estratégia neste ambiente agora. Nada foi proposto.',
  OWNER_EXECUTION_NOT_ENABLED_IN_DEPLOYMENT: 'O FloFi não pode executar esta estratégia neste ambiente agora. Nada foi proposto.',
  NO_EXECUTION_FLOW: 'O FloFi não tem fluxo de execução para esta estratégia. Nada foi proposto.',
  OWNER_EXECUTION_NOT_IMPLEMENTED: 'O FloFi não tem fluxo de execução para esta estratégia. Nada foi proposto.',
  CLOUD_RUNTIME_NOT_CONFIGURED: 'O FloFi não executa estratégias neste ambiente. Nada foi proposto.',
  MCP_CLOUD_RUNTIME_REQUIRED: 'O FloFi não executa estratégias neste ambiente. Nada foi proposto.',
  MULTI_STEP_SEQUENCE_NOT_IMPLEMENTED: 'O FloFi ainda não executa esta sequência de passos. Nada foi proposto.',
  REVIEW_BLOCKED: 'A revisão do FloFi bloqueia esta estratégia, então nenhum link de aprovação foi criado.',
  HANDOFF_RATE_LIMITED: 'Muitos links de aprovação em pouco tempo — espere e tente de novo.',
  HANDOFF_PENDING_LIMIT: 'Muitos links de aprovação abertos — envie NOVO para recomeçar.',
  CHANNEL_STRATEGY_PARITY_FAILED: 'O FloFi não conseguiu transformar isso em uma estratégia canônica. Nada foi proposto.',
  STRATEGY_SCHEMA_INVALID: 'O FloFi não conseguiu transformar isso em uma estratégia canônica. Nada foi proposto.',
  TEST_NETWORK_NOT_AVAILABLE: 'O FloFi funciona só em mainnets, com fundos reais: redes de teste como Base Sepolia ou Solana Devnet não estão disponíveis. Nada foi proposto. Diga a mainnet que você quer (por exemplo Base, Arbitrum One, Ethereum, Solana ou Robinhood Chain) e o valor.',
  WORKFLOW_RUNS_NOT_ENABLED: 'O FloFi ainda não roda fluxos de várias etapas neste ambiente. Nada foi proposto.',
  DEPENDENT_AMOUNT_SOURCE_NOT_IMPLEMENTED: 'Uma etapa que gasta o que outra etapa entrega não conseguiu resolver o montante recebido da etapa anterior. Nada foi proposto.',
  CHANNEL_INTENDED_WALLETS_DIFFER: 'Estas etapas indicam carteiras diferentes; um fluxo é aprovado por um único dono. Nada foi proposto.',
};
const APPROVAL_PT: Readonly<Record<string, (expires: string) => string>> = {
  PENDING: e => `Proposta esperando você abrir no FloFi (expira ${e}).`, CLAIMED: () => 'Proposta carregada para uma carteira no FloFi; nada foi assinado ainda.',
  APPLIED: () => 'Proposta em um workflow do FloFi; qualquer execução precisa da revisão e da assinatura do dono da carteira lá.',
  EXPIRED: () => 'Proposta expirada. Envie LINK para uma nova.', SUPERSEDED: () => 'Proposta substituída por uma mais nova.', REVOKED: () => 'Proposta retirada.',
  STALE: () => 'Proposta não é mais válida com as regras atuais do FloFi. Envie NOVO.',
};

export const channelCopy = (language: ChannelLanguage): Copy => language === 'PT' ? PT : EN;

const BITCOIN_ADDRESS = /(?<![A-Za-z0-9])(?:bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})(?![A-Za-z0-9])/;
/** What a proposal is, as the first words of its caption: one action by its own name, several as a workflow. */
const READY_TITLE: Readonly<Record<ChannelLanguage, Readonly<Record<VisualAction | 'WORKFLOW', string>>>> = {
  EN: { SWAP: 'Swap ready.', BRIDGE: 'Bridge ready.', SUPPLY: 'Supply ready.', BORROW: 'Borrow ready.', REPAY: 'Repayment ready.', WITHDRAW: 'Withdrawal ready.',
    ADD_LIQUIDITY: 'Liquidity ready.', TRANSFER: 'Transfer ready.', BATCH_PAYMENT: 'Batch Payment ready.', OTHER: 'Workflow ready.', WORKFLOW: 'Workflow ready.' },
  PT: { SWAP: 'Troca pronta.', BRIDGE: 'Ponte pronta.', SUPPLY: 'Depósito pronto.', BORROW: 'Empréstimo pronto.', REPAY: 'Pagamento de dívida pronto.', WITHDRAW: 'Saque pronto.',
    ADD_LIQUIDITY: 'Liquidez pronta.', TRANSFER: 'Envio pronto.', BATCH_PAYMENT: 'Pagamento em lote pronto.', OTHER: 'Fluxo pronto.', WORKFLOW: 'Fluxo pronto.' },
};
export const readyTitle = (language: ChannelLanguage, actions: readonly VisualAction[]): string => READY_TITLE[language][actions.length === 1 ? actions[0]! : 'WORKFLOW'];
/**
 * BUILD-FLOFI-PRODUCT-CORRECTIONS (Telegram): the caption under the workflow picture is what is ready, the next action and the link's validity. The
 * picture shows the amounts, network, app and that the money is real; FloFi's review shows the rest. Only what the person must know before opening it
 * follows, one line each: an earlier proposal that may have run, a preview that failed, a whole Bitcoin destination (the
 * picture shortens it, and a Bitcoin transfer cannot be undone) and what signing in the wallet app shares with this conversation.
 */
export function readyCaption(language: ChannelLanguage, facts: ReadyFacts & { readonly actions: readonly VisualAction[]; readonly earlier: string | null }): string {
  const pt = language === 'PT', m = channelCopy(language), { preview } = facts,
    // A preview that only waits for the wallet says nothing new: connecting it is the review's first step.
    codes = preview.kind === 'FAILED' ? [preview.code] : preview.kind === 'WORKFLOW' ? preview.codes : [], failed = codes.filter(code => !previewWalletMessage[code]);
  const lines = [
    `${readyTitle(language, facts.actions)} ${pt ? `Revise e assine no FloFi. O link vale ${facts.expiresMinutes} minutos.` : `Review and sign in FloFi. The link is valid for ${facts.expiresMinutes} minutes.`}`,
    ...facts.lines.filter(line => BITCOIN_ADDRESS.test(line)),
    ...facts.earlier ? [facts.earlier] : [],
    ...!failed.length ? [] : preview.kind === 'FAILED' ? [m.preview(preview)] : [`${previewDetails(failed, language)}.`],
    ...facts.native ? [pt ? 'Assinar com Phantom ou Solflare compartilha o status e o recibo com esta conversa.' : 'Signing with Phantom or Solflare shares the status and receipt with this conversation.'] : []];
  return shorten(lines.join('\n'));
}
/** The "Strategy ready" text (the approval link travels separately, as the reply's one link). */
export function readyText(language: ChannelLanguage, facts: ReadyFacts): string {
  const m = channelCopy(language);
  const lines = [m.ready, ...facts.lines.map((line, i) => `${i + 1}. ${line}`), m.network(facts.networks.map(networkLabel).join(' → '), facts.fundsClass === 'REAL_FUNDS'),
    ...facts.notes.slice(0, 3), m.preview(facts.preview), m.authorize(facts.intendedWallet, facts.expiresMinutes), ...facts.native ? [m.nativeNote] : [], ...facts.aiInterpreted ? [m.ai] : []];
  return shorten(lines.join('\n'));
}
