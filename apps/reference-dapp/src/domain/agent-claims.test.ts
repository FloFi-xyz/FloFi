// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AGENTIC-HARNESS-002 (P05): which sentences of a model report an act of this turn, and the ones that look like it and do not. */
import { describe, expect, it } from 'vitest';
import { claimsDone } from './agent-claims';

describe('a reply that says something was just done', () => {
  it.each(['I\'ve saved Ana as a contact.', 'Done! The alert was created.', 'FloFi created the automation for you.', 'Your transfer has been sent.', 'The Guardian is now active.', 'I renamed the wallet to Main.', 'I just scheduled the deposit for every Friday.',
    'Salvei a Ana nos seus contatos.', 'Pronto, contato salvo!', 'Seu alerta foi criado.', 'O alerta já está ativo.', 'A FloFi criou a automação.', 'Enviei a transferência de 10 USDC.', 'A transação foi confirmada.', 'Criei o alerta: aviso quando o ETH cair de 3000.', 'Atualizei a automação para 2800.', 'A ponte foi concluída.', 'Foi criado o alerta de ETH.', 'Your alert for ETH below 3000 was created.'])('%s', reply => { expect(claimsDone(reply)).toBe(true); });
});
describe('a reply that does not', () => {
  it.each(['Nothing was sent, and no alert was created.', 'The alert hasn\'t been created yet.', 'Do you want me to save this contact?', 'Once the alert is created, FloFi checks it every 15 minutes.', 'I can save the contact if you send the address.', 'After you sign, the transfer is sent.',
    'Nada foi enviado e nenhum alerta foi criado.', 'Quer que eu salve esse contato?', 'Assim que o alerta for criado, a FloFi verifica a cada 15 minutos.', 'O contato ainda não foi salvo.', 'Se o contato já está salvo, é só dizer o nome.', 'O plano salvo aparece em Planos.', 'Seus contatos salvos ficam em Contatos.',
    'This pool was created 3 days ago.', 'Essa pool foi criada há 3 dias.', 'The network confirmed 40 transactions sent by bots.', 'A bridge locks a token on one network and releases it on another.', 'Uma transação é confirmada quando entra em um bloco.', 'Slippage is how far a price may move before the trade stops.',
    'I created a comparison of the two tokens above.', 'You asked: "was the transfer sent?"', 'Your transfer will be sent after you sign it.', 'Earlier FloFi saved this contact.', 'Aave was created in 2017 and lets people earn interest on deposits.', 'Solana was created to process thousands of transactions per second.', 'A Aave foi criada em 2017 e paga juros sobre depósitos.', 'A Uniswap foi criada em 2018 para trocas sem intermediários.', 'Curve, a protocol for swaps, was created for stablecoins.', 'The first automation of this kind was created in 2019.'])('%s', reply => { expect(claimsDone(reply)).toBe(false); });
  it('nor one whose only claim is inside a block FloFi draws', () => { expect(claimsDone('Here it is.\n```flofi\n{"type":"notice","tone":"info","title":"x","text":"The alert was created."}\n```')).toBe(false); });
});
