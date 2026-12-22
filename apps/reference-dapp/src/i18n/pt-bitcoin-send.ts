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
  'Sign in UniSat and send': 'Assinar na UniSat e enviar',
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
  'Connect your UniSat wallet (a Native SegWit bc1q address on Bitcoin Mainnet) to send bitcoin.':
    'Conecte a sua carteira UniSat (um endereço Native SegWit bc1q na Bitcoin Mainnet) para enviar bitcoin.',
  // Phases (domain/bitcoin-transfer-status.ts).
  'Ready for your Review': 'Pronta para a sua Revisão',
  'Waiting for your signature in UniSat': 'Aguardando a sua assinatura na UniSat',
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
  'UniSat has a different account selected. Select the reviewed address and estimate again.':
    'A UniSat está com outra conta selecionada. Selecione o endereço revisado e estime de novo.',
  'You declined the signature in UniSat. Nothing was sent.': 'Você recusou a assinatura na UniSat. Nada foi enviado.',
  'UniSat did not return a signed transaction. Nothing was sent.': 'A UniSat não devolveu uma transação assinada. Nada foi enviado.',
  'Sending from the FloFi embedded Bitcoin wallet is not available yet. Export it or use UniSat to send.':
    'Enviar a partir da carteira Bitcoin integrada da FloFi ainda não está disponível. Exporte-a ou use a UniSat para enviar.',
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): the Bitcoin wallet panel, before Create and before the address (bitcoin-wallet.tsx).
  'This wallet receives bitcoin. FloFi cannot send or bridge from it yet: to spend, export its key or use UniSat.':
    'Esta carteira recebe bitcoin. A FloFi ainda não consegue enviar nem fazer bridge a partir dela: para gastar, exporte a chave ou use a UniSat.',
  'Sending is available from a Native SegWit (bc1q) address.': 'O envio está disponível a partir de um endereço Native SegWit (bc1q).',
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
};
