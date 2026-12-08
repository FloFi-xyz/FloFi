// SPDX-License-Identifier: AGPL-3.0-only
/** V2-UX-TRANSFERS-002: private transfer messages (the Send card's field, Review, the record's details, the History's rows and their refusals). */
export const portugueseTransferMessages: Readonly<Record<string, string>> = {
  'Private message (optional)': 'Mensagem privada (opcional)',
  'e.g. Payment for your notebook': 'ex.: Pagamento do seu caderno',
  'Only you and the recipient can read it in FloFi. Never written on the blockchain.': 'Só você e o destinatário leem na FloFi. Nunca é gravada na blockchain.',
  'Private messages are not available on this deployment yet. A transfer with a message is not sent.':
    'Mensagens privadas ainda não estão disponíveis nesta implantação. Uma transferência com mensagem não é enviada.',
  'Write a message, or leave it empty to send without one.': 'Escreva uma mensagem ou deixe vazio para enviar sem mensagem.',
  'A private message is at most 280 characters.': 'Uma mensagem privada tem no máximo 280 caracteres.',
  'Remove the invisible or control characters from the message.': 'Remova os caracteres invisíveis ou de controle da mensagem.',
  'This message looks like it holds a private key or recovery phrase. FloFi never keeps one: remove it.':
    'Esta mensagem parece conter uma chave privada ou frase de recuperação. A FloFi nunca guarda isso: remova.',
  'Private message': 'Mensagem privada',
  'only you and the recipient, never on the blockchain': 'só você e o destinatário, nunca na blockchain',
  'The recipient can read it in FloFi. It is not written on the blockchain.': 'O destinatário pode ler na FloFi. Ela não é gravada na blockchain.',
  'The recipient can read it in FloFi once this transfer is confirmed. It is not written on the blockchain.':
    'O destinatário poderá ler na FloFi assim que esta transferência for confirmada. Ela não é gravada na blockchain.',
  'Private message from the sender': 'Mensagem privada do remetente',
  'Your private message': 'Sua mensagem privada',
  'Private messages are not available on this deployment yet. Remove the message to send this transfer. Nothing was sent.':
    'Mensagens privadas ainda não estão disponíveis nesta implantação. Remova a mensagem para enviar esta transferência. Nada foi enviado.',
  'The private message could not be kept: check it and try again. Nothing was sent.': 'Não foi possível guardar a mensagem privada: revise e tente de novo. Nada foi enviado.',
  'This transfer already has a private message that can no longer change. Nothing was sent.': 'Esta transferência já tem uma mensagem privada que não pode mais mudar. Nada foi enviado.',
  'Verify this wallet to keep a private message with the transfer. Nothing was sent.': 'Verifique esta carteira para guardar uma mensagem privada com a transferência. Nada foi enviado.',
  'Too many private messages in a short time. Try again in a few minutes. Nothing was sent.': 'Muitas mensagens privadas em pouco tempo. Tente de novo em alguns minutos. Nada foi enviado.',
};
