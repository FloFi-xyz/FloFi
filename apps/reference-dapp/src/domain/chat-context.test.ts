// SPDX-License-Identifier: AGPL-3.0-only
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';
import { describe, expect, it } from 'vitest';
import { chatContext, chatPayees, isRoutineNote } from './chat-context';
import { parseLocalCommand } from './commands';
import { STEP_COPY } from './copilot-conversation';
import { copilotCopy } from './copilot-messages';
import { SOURCE_COPY } from './financial-intent';
import { editorReducer, initialEditor } from './editor';

const context = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry });
const EVM = '0x1111111111111111111111111111111111112222', SOLANA = '4Nd1mYw4rPvvHnFgF1aB5aZ7sJb8Zr8kD5nWn8oZzZzZ', wallets = { evm: EVM, solana: SOLANA };
const plan = (...sentences: string[]) => sentences.reduce((state, sentence) => { const next = editorReducer(state, parseLocalCommand(sentence, state.workflow, context, EVM), context); expect(next.error).toBeNull(); return next; }, initialEditor()).workflow;

describe('BUILD-FLOFI-PRODUCT-RELIABILITY-001 (P05): what the chat says beside a plan', () => {
  it('is the slippage, the FloFi fee and the sending wallet, for one step and for several, in both languages', () => {
    const one = plan('swap 10 USDC to WETH on Base slippage 100 bps'), two = plan('swap 10 USDC to WETH on Base slippage 100 bps', 'swap 0.001 WETH to USDC on Base slippage 50 bps');
    expect(chatContext(one, context, wallets, 'EN')).toEqual(['Slippage: 1%', 'FloFi fee: up to 0.80%', 'Sending wallet: 0x1111…2222']);
    expect(chatContext(one, context, wallets, 'PT')).toEqual(['Slippage: 1%', 'Taxa FloFi: até 0,80%', 'Carteira de envio: 0x1111…2222']);
    expect(chatContext(two, context, wallets, 'PT')[0]).toBe('Slippage: 1% (etapa 1), 0,5% (etapa 2)');
    expect(chatContext(two, context, wallets, 'PT')).toHaveLength(3);
  });
  it('says only what applies: no slippage or fee line where there is none, and no wallet that is not connected', () => {
    const borrow = plan('withdraw 2 USDC from Aave on Base');
    expect(chatContext(borrow, context, wallets, 'EN')).toEqual(['Sending wallet: 0x1111…2222']);
    expect(chatContext(borrow, context, { evm: null, solana: SOLANA }, 'EN')).toEqual([]);
    expect(chatContext(initialEditor().workflow, context, wallets, 'EN')).toEqual([]);
  });
  it('names in full whom a changed step pays, once, and never the person\'s own wallet', () => {
    const to = '0x3333333333333333333333333333333333333333', sent = plan(`send 5 USDC on Arbitrum to ${to}`), id = sent.nodes.at(-1)!.nodeId;
    expect(chatPayees(sent, [id], wallets, 'EN', [])).toEqual([`Recipient: ${to}`]); expect(chatPayees(sent, [id], wallets, 'PT', [])).toEqual([`Destinatário: ${to}`]);
    expect(chatPayees(sent, [id], wallets, 'EN', [`Saved recipient “Ana” (EVM): ${to}`])).toEqual([]);
    expect(chatPayees(sent, [], wallets, 'EN', [])).toEqual([]); expect(chatPayees(sent, [id], { evm: to, solana: null }, 'EN', [])).toEqual([]);
  });
  it.each(['EN', 'PT'] as const)('%s: routing, reading and chaining are routine; a warning never is', language => {
    const m = copilotCopy(language);
    for (const note of [m.defaultSlippageNote('100'), m.catalogFundsNote('Base'), m.universalBestRoutingNote, m.autoRoutingNote, m.universalFundsNote('Base → Solana'), m.beneficiaryNote(EVM), m.connectedRecipientNote,
      m.carried(m.fromPending, [m.carriedLabel.network, m.carriedLabel.token]), STEP_COPY[language].part(2, '50%', 1), STEP_COPY[language].indicative]) expect([note, isRoutineNote(note)]).toEqual([note, true]);
    for (const note of [m.addressFromEarlier, m.amountFromConversation, m.networkFromConversation, m.tokenFromConversation('DAI'), m.debtNote, m.exactInputNote('100', 'USDC'), m.carried(m.fromPending, [m.carriedLabel.network, m.carriedLabel.recipient]),
      m.universalDefaultOutputNote('USDC', 'Solana'), SOURCE_COPY[language].networkFees, 'Sem saldo para a taxa de rede: SOL · Solana.', '0x1111 is in your message and not in this request.']) expect([note, isRoutineNote(note)]).toEqual([note, false]);
  });
});
