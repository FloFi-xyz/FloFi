// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-001 (P05): what the chat says beside a change of the plan, in three short lines: the slippage of its steps, FloFi's fee when the
 * fee policy charges one, and the wallet that sends. The steps, amounts, assets and networks are on the plan's card, and every cost and limit is in the Review
 * before signing. `isRoutineNote` names FloFi's own explanations of how a request was routed, read or chained: they are not repeated in the chat. A warning
 * (a value FloFi took from another message, a fee nothing pays, a debt that stays) is never one of them. Pure; it reads the plan and FloFi's own copy only.
 */
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import { platformFeeFacts } from './assistant-facts';
import { copilotCopy } from './copilot-messages';
import { positionStepWallet } from './copilot-positions';
import { SOURCE_COPY } from './financial-intent';
import type { Workflow } from './initial-workflow';
import { intelligenceCopy } from './intelligence/copy';
import { solanaSwapDetails } from './jupiter-authoring';
import { routerDetails, routerInputOf } from './router-authoring';
import { STEP_COPY } from './copilot-conversation';
import { universalBridgeDetails, universalInputOf } from './universal-bridge-authoring';
import { shortAddress } from './wallet-portfolio';
import { sequenceOrder } from './workflow-sequence';

type Language = 'EN' | 'PT';
export type SendingWallets = { readonly evm: string | null; readonly solana: string | null };
const COPY = {
  EN: { slippage: 'Slippage', step: 'step', fee: 'FloFi fee', upTo: 'up to', wallet: 'Sending wallet', payee: 'Recipient' },
  PT: { slippage: 'Slippage', step: 'etapa', fee: 'Taxa FloFi', upTo: 'até', wallet: 'Carteira de envio', payee: 'Destinatário' },
} as const;

/** A step's slippage limit in basis points, from its own declaration; null when it has none. */
export function stepSlippage(node: Workflow['nodes'][number]): number | null {
  const limit = node.userConstraints.find(item => item.kind === 'MAXIMUM_SLIPPAGE_BPS') as { readonly maximumBps?: unknown } | undefined;
  const router = limit ? null : routerDetails(node), universal = limit || router ? null : universalBridgeDetails(node), solana = limit || router || universal ? null : solanaSwapDetails(node);
  const bps = Number(limit?.maximumBps ?? (router ? routerInputOf(router).slippage : universal ? universalInputOf(universal).slippage : solana?.slippage ?? NaN));
  return Number.isInteger(bps) && bps >= 0 ? bps : null;
}
export function chatContext(workflow: Workflow, context: ReviewContext, wallets: SendingWallets, language: Language): readonly string[] {
  const c = COPY[language], nodes = sequenceOrder(workflow), percent = (value: string) => `${language === 'PT' ? value.replace('.', ',') : value}%`;
  if (!nodes.length) return [];
  const limits = nodes.flatMap((node, index) => { const bps = stepSlippage(node); return bps === null ? [] : [{ index, bps }]; }), same = new Set(limits.map(limit => limit.bps)).size === 1;
  const slippage = limits.length ? [`${c.slippage}: ${same ? percent(String(limits[0]!.bps / 100)) : limits.map(limit => `${percent(String(limit.bps / 100))} (${c.step} ${limit.index + 1})`).join(', ')}`] : [];
  const fee = platformFeeFacts(workflow, context), charged = fee.status === 'FEEABLE' ? [`${c.fee}: ${c.upTo} ${percent(fee.rate.replace('%', ''))}`] : [];
  // The wallet of each network the steps are signed on: a bridge is sent from its source.
  const sends = [nodes.some(node => node.chainId.startsWith('eip155:')) ? wallets.evm : null, nodes.some(node => node.chainId.startsWith('solana:')) ? wallets.solana : null].filter((wallet): wallet is string => Boolean(wallet));
  return [...slippage, ...charged, ...sends.length ? [`${c.wallet}: ${sends.map(shortAddress).join(' · ')}`] : []];
}

/**
 * Whom the steps just added or changed pay, in full, when it is not the person's own wallet: the address they wrote is what they check first. `said` holds the
 * lines that already name it (a saved contact).
 */
export function chatPayees(workflow: Workflow, changed: readonly string[], wallets: SendingWallets, language: Language, said: readonly string[]): readonly string[] {
  const own = [wallets.evm, wallets.solana].flatMap(wallet => wallet ? [wallet.toLowerCase()] : []);
  const payees = workflow.nodes.filter(node => changed.includes(node.nodeId) && node.actionType !== 'asset.transfer.batch').flatMap(node => node.inputs.flatMap(input => {
    if (input.name !== 'recipient' && input.name !== 'beneficiary') return [];
    const value: unknown = input.value, address = typeof value === 'string' ? value : value && typeof value === 'object' && 'address' in value ? value.address : null;
    return typeof address === 'string' && !address.startsWith('CONNECTED_') && !own.includes(address.toLowerCase()) ? [address] : [];
  }));
  return [...new Set(payees)].filter(address => !said.some(line => line.toLowerCase().includes(address.toLowerCase()))).map(address => `${COPY[language].payee}: ${address}`);
}

const ANY = '\u0001';
/** FloFi's own sentence as a pattern: what is filled in may be anything, and any number may be another one. */
const pattern = (sentence: string) => new RegExp(`^${sentence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(ANY, '.+').replace(/\d+(?:(?:\\\.|,)\d+)*/g, '\\d+(?:[.,]\\d+)*')}$`);
const ROUTINE = (['EN', 'PT'] as const).flatMap(language => {
  const m = copilotCopy(language), { goalReasons, goalAlternatives } = intelligenceCopy(language), chain = STEP_COPY[language];
  return [m.defaultSlippageNote('50'), m.defaultFeeNote(ANY), m.catalogFundsNote(ANY), m.autoRoutingNote, m.universalBestRoutingNote, m.connectedRecipientNote, m.universalDestinationWalletNote(ANY),
    m.universalFundsNote(ANY), m.mainnetFundsNote, m.routeFundsNote({ sourceLabel: ANY, destinationLabel: ANY, pair: { source: { symbol: ANY }, destination: { symbol: ANY } }, funds: `Real funds: ${ANY}` } as unknown as Parameters<typeof m.routeFundsNote>[0]),
    m.beneficiaryNote(ANY), m.ownerNote(ANY), m.fullRangeNote, m.twoTransactionsNote, m.wethNote, m.positionNote, m.positionMaximaNote, m.lifecycle.selectedNote, m.lifecycle.flowNote, m.lifecycle.slippageNote(50),
    positionStepWallet({ protocol: 'ORCA', chain: 'solana:mainnet', network: ANY } as unknown as Parameters<typeof positionStepWallet>[0], language), m.carried(ANY, [ANY]), chain.indicative, chain.second, chain.part(1, ANY, 1), SOURCE_COPY[language].networkFees, ...Object.values(goalReasons), ...Object.values(goalAlternatives)].map(pattern);
});
/** Whom a step pays, taken from another message, is not routine: it is said. */
const PAYEE = (['EN', 'PT'] as const).flatMap(language => [copilotCopy(language).carriedLabel.recipient, copilotCopy(language).carriedLabel.beneficiary]);
/** What a "kept from" note says was kept: the list after the message it quotes. */
const kept = (note: string) => note.slice(note.lastIndexOf(': ') + 2).replace(/\.$/, '').split(/, | (?:and|e) /);
const CARRIED = (['EN', 'PT'] as const).map(language => pattern(copilotCopy(language).carried(ANY, [ANY])));
export const isRoutineNote = (note: string): boolean => { const said = note.trim(); return ROUTINE.some(routine => routine.test(said)) && !(CARRIED.some(carried => carried.test(said)) && PAYEE.some(payee => kept(said).includes(payee))); };
