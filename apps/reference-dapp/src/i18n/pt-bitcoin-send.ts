// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003: Send Bitcoin — owner-signed native BTC transfers on Bitcoin Mainnet (Bitcoin wallet panel, Review, confirmation
 * progress, transfer history and the chat's Bitcoin transfer card).
 */
export const portugueseBitcoinSend: Readonly<Record<string, string>> = {
  'Send Bitcoin': 'Enviar Bitcoin',
  'Spendable balance': 'Saldo disponível para envio',
  'Reserved by transfers in progress': 'Reservado por transferências em andamento',
  'Maximum you can send now': 'Máximo que você pode enviar agora',
  'Network fee rate': 'Taxa da rede',
  '{0} sat/vB': '{0} sat/vB',
  '{0} sats': '{0} sats',
  'satoshis': 'satoshis',
  'Reading spendable bitcoin…': 'Lendo o bitcoin disponível…',
  'Only plain bitcoin is spendable: coins carrying inscriptions, Runes or other assets are never selected.':
    'Só bitcoin comum pode ser enviado: moedas com inscrições, Runes ou outros ativos nunca são selecionadas.',
  'Recipient Bitcoin address': 'Endereço Bitcoin do destinatário',
  'Saved Bitcoin recipients': 'Destinatários Bitcoin salvos',
  'Choose a saved recipient': 'Escolha um destinatário salvo',
  'Amount unit': 'Unidade do valor',
  '{0}% of your spendable balance': '{0}% do seu saldo disponível',
  'Half': 'Metade',
  'Estimate transfer': 'Estimar transferência',
  'Review Bitcoin transfer': 'Revisar transferência de Bitcoin',
  'Bitcoin Mainnet': 'Bitcoin Mainnet',
  'None on Bitcoin transfers': 'Nenhuma em transferências de Bitcoin',
  'Total leaving your wallet': 'Total que sai da sua carteira',
  'Estimated spendable balance after': 'Saldo disponível estimado depois',
  'A Bitcoin payment cannot be reversed: check the address. Complete after {0} Bitcoin confirmations.':
    'Um pagamento em Bitcoin não pode ser revertido: confira o endereço. Concluído após {0} confirmações da rede Bitcoin.',
  'Sign in {0} and send': 'Assinar na {0} e enviar',
  'Change recipient or amount': 'Alterar destinatário ou valor',
  'Bitcoin transfers': 'Transferências de Bitcoin',
  'Track': 'Acompanhar',
  'Check now': 'Verificar agora',
  'Bitcoin transfer': 'Transferência de Bitcoin',
  'Bitcoin transfer complete': 'Transferência de Bitcoin concluída',
  'Bitcoin confirmations': 'Confirmações da rede Bitcoin',
  'The block holding this transaction changed. FloFi keeps following the chain.':
    'O bloco que continha esta transação mudou. A FloFi continua acompanhando a rede.',
  'Sent amount': 'Valor enviado',
  'You can close FloFi: the transfer keeps being tracked and its receipt stays in your history.':
    'Você pode fechar a FloFi: a transferência continua sendo acompanhada e o comprovante fica no seu histórico.',
  'Send the same signed transaction again': 'Enviar de novo a mesma transação assinada',
  'New transfer': 'Nova transferência',
  'Hide': 'Ocultar',
  'US dollar values use CoinGecko’s native Bitcoin price and are for reference only.': 'Os valores em dólar usam o preço do Bitcoin nativo da CoinGecko e servem só como referência.',
  // The chat's Bitcoin transfer card (components/dashboard/bitcoin-chat-card.tsx).
  'Reading your Bitcoin wallet…': 'Lendo a sua carteira Bitcoin…',
  'Connect UniSat, Xverse or Leather on Bitcoin Mainnet to send bitcoin.': 'Conecte a UniSat, a Xverse ou a Leather na Bitcoin Mainnet para enviar bitcoin.',
  // Phases (domain/bitcoin-transfer-status.ts).
  'Ready for your Review': 'Pronta para a sua Revisão',
  'Waiting for your signature in your Bitcoin wallet': 'Aguardando a sua assinatura na sua carteira Bitcoin',
  'Sending the signed transaction to the Bitcoin network…': 'Enviando a transação assinada para a rede Bitcoin…',
  'Sent, but the network has not confirmed receipt yet. FloFi keeps checking; nothing new is signed.':
    'Enviada, mas a rede ainda não confirmou o recebimento. A FloFi continua verificando; nada novo é assinado.',
  'In the Bitcoin mempool, waiting for the first block': 'Na mempool do Bitcoin, aguardando o primeiro bloco',
  '{0} of {1} Bitcoin confirmations': '{0} de {1} confirmações da rede Bitcoin',
  'Complete: {0} Bitcoin confirmations': 'Concluída: {0} confirmações da rede Bitcoin',
  'Not sent: another transaction spent the same bitcoin. No BTC left your wallet in this transfer.':
    'Não enviada: outra transação gastou o mesmo bitcoin. Nenhum BTC saiu da sua carteira nesta transferência.',
  'Cancelled: FloFi did not send this transaction.': 'Cancelada: a FloFi não enviou esta transação.',
  // Closed refusals (components/dashboard/bitcoin-send.tsx).
  '{0} has a different account selected. Select the reviewed address and estimate again.':
    'A {0} está com outra conta selecionada. Selecione o endereço revisado e estime de novo.',
  'You declined the signature in {0}. Nothing was sent.': 'Você recusou a assinatura na {0}. Nada foi enviado.',
  '{0} did not return a signed transaction. Nothing was sent.': 'A {0} não devolveu uma transação assinada. Nada foi enviado.',
  'Sending from the FloFi embedded Bitcoin wallet is not available yet. Export it, or connect UniSat, Xverse or Leather to send.':
    'Enviar a partir da carteira Bitcoin integrada da FloFi ainda não está disponível. Exporte-a, ou conecte a UniSat, a Xverse ou a Leather para enviar.',
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): the Bitcoin wallet panel, before Create and before the address (bitcoin-wallet.tsx).
  'This wallet receives bitcoin. FloFi cannot send or bridge from it yet: to spend, export its key, or connect UniSat, Xverse or Leather.':
    'Esta carteira recebe bitcoin. A FloFi ainda não consegue enviar nem fazer bridge a partir dela: para gastar, exporte a chave, ou conecte a UniSat, a Xverse ou a Leather.',
  'Sending is available from a Native SegWit (bc1q), Nested SegWit (3…) or Taproot (bc1p) address.': 'O envio está disponível a partir de um endereço Native SegWit (bc1q), Nested SegWit (3…) ou Taproot (bc1p).',
  'The recipient is this same wallet. Choose another address.': 'O destinatário é esta mesma carteira. Escolha outro endereço.',
  'Enter an amount above zero with at most 8 decimal places.': 'Informe um valor acima de zero com no máximo 8 casas decimais.',
  'Not enough spendable bitcoin for this amount and the network fee.': 'Não há bitcoin disponível suficiente para este valor e a taxa da rede.',
  'This wallet has no spendable plain bitcoin right now.': 'Esta carteira não tem bitcoin comum disponível para envio agora.',
  'This amount is below the Bitcoin dust limit. Send a larger amount.': 'Este valor está abaixo do limite de poeira do Bitcoin. Envie um valor maior.',
  'Bitcoin sending is not available yet: FloFi cannot verify which coins carry inscriptions, Runes or other assets.':
    'O envio de Bitcoin ainda não está disponível: a FloFi não consegue verificar quais moedas carregam inscrições, Runes ou outros ativos.',
  'Bitcoin sending is not available on this deployment yet.': 'O envio de Bitcoin ainda não está disponível neste ambiente.',
  'Bitcoin sending is not enabled on this deployment yet. Your estimate is real; nothing was signed.':
    'O envio de Bitcoin ainda não está habilitado neste ambiente. A sua estimativa é real; nada foi assinado.',
  'This Review expired. Estimate again for a current fee.': 'Esta Revisão expirou. Estime de novo para uma taxa atual.',
  'Your wallet’s coins changed since the estimate. Estimate again.': 'As moedas da sua carteira mudaram desde a estimativa. Estime de novo.',
  'Some of these coins are reserved by another transfer in progress. Estimate again.':
    'Algumas destas moedas estão reservadas por outra transferência em andamento. Estime de novo.',
  'The selected wallet changed since the estimate. Estimate again.': 'A carteira selecionada mudou desde a estimativa. Estime de novo.',
  'The signed transaction does not match your Review. Nothing was sent.': 'A transação assinada não corresponde à sua Revisão. Nada foi enviado.',
  'This transfer is being updated in another tab. Try again in a moment.': 'Esta transferência está sendo atualizada em outra aba. Tente de novo em instantes.',
  'New transactions are paused on FloFi right now. Nothing was sent.': 'Novas transações estão pausadas na FloFi agora. Nada foi enviado.',
  'Bitcoin network data is temporarily unavailable. Try again shortly.': 'Os dados da rede Bitcoin estão temporariamente indisponíveis. Tente de novo em breve.',
  'The Bitcoin transfer could not continue. Nothing new was signed.': 'A transferência de Bitcoin não pôde continuar. Nada novo foi assinado.',
  // BUILD-BITCOIN-WALLET-005 (P04): a batch in one transaction.
  'Batch Payment in Bitcoin': 'Pagamento em lote em Bitcoin',
  'Payments': 'Pagamentos',
  'Total to {0} recipients': 'Total para {0} destinatários',
  'Change that returns to you': 'Troco que volta para você',
  'An address appears more than once in this batch. Pay each recipient once.': 'Um endereço aparece mais de uma vez neste lote. Pague cada destinatário uma vez.',
  // P05: the network fee (bitcoin-fee-picker.tsx, domain/bitcoin-fee.ts).
  'Economy': 'Econômica',
  'Standard': 'Padrão',
  'Priority': 'Prioritária',
  'Custom fee rate (sat/vB)': 'Taxa personalizada (sat/vB)',
  'Enter at least {0} sat/vB.': 'Informe pelo menos {0} sat/vB.',
  'Enter a rate from 1 to 10,000 sat/vB, with at most 3 decimal places.': 'Informe uma taxa de 1 a 10.000 sat/vB, com no máximo 3 casas decimais.',
  'Estimated confirmation': 'Confirmação estimada',
  'Usually the next blocks, about 10 to 20 minutes': 'Normalmente os próximos blocos, cerca de 10 a 20 minutos',
  'Usually about {0} minutes': 'Normalmente cerca de {0} minutos',
  'Usually within about {0} hours': 'Normalmente em até cerca de {0} horas',
  'Below today’s estimates: it may take days, or not confirm': 'Abaixo das estimativas de hoje: pode levar dias, ou não confirmar',
  'The confirmation time is an estimate from the network’s current fees, not a promise.': 'O tempo de confirmação é uma estimativa a partir das taxas atuais da rede, não uma promessa.',
  // P06: raising the fee of a pending transfer (bitcoin-fee-help.tsx).
  'Another version of this payment, with a different fee, is waiting in the mempool. Only one of the two can be paid.':
    'Outra versão deste pagamento, com outra taxa, está aguardando na mempool. Só uma das duas pode ser paga.',
  'Another transaction spent the same bitcoin and paid a recipient a different amount. Check it before paying again.':
    'Outra transação gastou os mesmos bitcoins e pagou a um destinatário um valor diferente. Confira antes de pagar de novo.',
  'This approval already has a transaction, sent or waiting for a signature. Check it before paying again.':
    'Esta aprovação já tem uma transação, enviada ou aguardando assinatura. Confira antes de pagar de novo.',
  'This Review was replaced by a newer estimate. Estimate again.': 'Esta revisão foi substituída por uma estimativa mais nova. Estime de novo.',
  'Paid once, by another version of this transfer with a different fee. Do not send it again.': 'Pago uma única vez, por outra versão desta transferência com outra taxa. Não envie de novo.',
  'Raise the fee': 'Aumentar a taxa',
  'Higher fee': 'Taxa maior',
  'Fee paid from your change': 'Taxa paga com o seu troco',
  'How': 'Como',
  'This transfer pays {0} sat/vB now.': 'Esta transferência paga {0} sat/vB agora.',
  'Checking this transfer on the Bitcoin network…': 'Verificando esta transferência na rede Bitcoin…',
  'Replace it with a higher fee': 'Substituir por uma taxa maior',
  'A new version pays the same people the same amounts. The extra fee comes out of your change, and only one of the two versions can ever be paid.':
    'Uma nova versão paga as mesmas pessoas e os mesmos valores. A taxa extra sai do seu troco, e só uma das duas versões pode ser paga.',
  'Add a second transaction that pays for it': 'Adicionar uma segunda transação que paga por ela',
  'Your own change from this transfer returns to you, minus a fee that makes miners take both transactions together.':
    'O seu próprio troco desta transferência volta para você, menos uma taxa que faz os mineradores levarem as duas transações juntas.',
  'Review the new fee': 'Revisar a nova taxa',
  'Back to the transfer': 'Voltar à transferência',
  'Review the higher fee': 'Revise a taxa maior',
  'Transaction it helps': 'Transação que ela ajuda',
  'Returns to you': 'Volta para você',
  'Fee it pays now': 'Taxa que ela paga agora',
  'Additional fee': 'Taxa adicional',
  'Rate of the two together': 'Taxa das duas juntas',
  'Leaves your wallet as a fee': 'Sai da sua carteira como taxa',
  'It pays the same people the same amounts. Only one of the two versions can be paid.': 'Ela paga as mesmas pessoas e os mesmos valores. Só uma das duas versões pode ser paga.',
  'The people you paid are not affected: this only spends your own change.': 'As pessoas que você pagou não são afetadas: isto gasta apenas o seu próprio troco.',
  'This transfer is already in a block: it needs no higher fee.': 'Esta transferência já está em um bloco: não precisa de uma taxa maior.',
  'Another transaction already spent the same bitcoin. FloFi keeps following both.': 'Outra transação já gastou o mesmo bitcoin. A FloFi continua acompanhando as duas.',
  'You already raised the fee of this transfer. Follow the newer version.': 'Você já aumentou a taxa desta transferência. Acompanhe a versão mais nova.',
  'This transfer left no change, so there is nothing to pay a higher fee with.': 'Esta transferência não deixou troco, então não há com o que pagar uma taxa maior.',
  'The change of this transfer cannot pay that fee. Choose a lower rate.': 'O troco desta transferência não cobre essa taxa. Escolha uma taxa menor.',
  'Someone already spent an output of this transfer, so it cannot be changed.': 'Alguém já gastou uma saída desta transferência, então ela não pode ser alterada.',
  'This transfer was sent before FloFi allowed its fee to be raised.': 'Esta transferência foi enviada antes de a FloFi permitir aumentar a taxa.',
  'The network does not show this transfer right now.': 'A rede não mostra esta transferência neste momento.',
  'This transfer is no longer waiting.': 'Esta transferência não está mais aguardando.',
  'The fee of a deposit to a bridge cannot be raised: its order is tied to this exact transaction.': 'A taxa de um depósito para um bridge não pode ser aumentada: a ordem está presa a esta transação exata.',
  'The new fee must be higher than the current one.': 'A nova taxa precisa ser maior que a atual.',
  'That rate is so high that the network would refuse it. Choose a lower rate.': 'Essa taxa é tão alta que a rede a recusaria. Escolha uma taxa menor.',
};
