// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A sentence with parameters is also a pattern for every other message, so each one here starts with its own words.
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): scheduled Solana payments. Its refusals are in `domain/scheduled-payment-text.ts`, in both languages. */
export const portugueseScheduledPayments: Readonly<Record<string, string>> = {
  'Scheduled payments on Solana': 'Pagamentos agendados na Solana', 'Schedule a payment': 'Agendar um pagamento', 'Verify this Solana wallet to manage scheduled payments.': 'Verifique esta carteira Solana para gerenciar pagamentos agendados.',
  'Sign payments now and FloFi sends each one on its day. Your money stays in your wallet until then.': 'Assine os pagamentos agora e o FloFi envia cada um no seu dia. O dinheiro fica na sua carteira até lá.',
  'Solana wallet address': 'Endereço da carteira Solana', 'First payment': 'Primeiro pagamento', 'Repeat': 'Repetir', 'Number of payments': 'Número de pagamentos',
  'Once': 'Uma vez', 'Every day': 'Todos os dias', 'Every week': 'Toda semana', 'Every two weeks': 'A cada duas semanas', 'Every month': 'Todo mês',
  'Each payment': 'Cada pagamento', 'Date': 'Data', 'Dates': 'Datas', 'In total': 'No total', 'Deposit, returned at the end': 'Depósito, devolvido no fim', 'Network fees, at most': 'Taxas de rede, no máximo',
  '{0} SOL for each payment, {1} SOL to open and close': '{0} SOL por pagamento, {1} SOL para abrir e encerrar', 'If the recipient has no {0} account that day': 'Se o destinatário não tiver conta {0} nesse dia', 'Opening it costs {0} SOL more': 'Abri-la custa mais {0} SOL', 'All dates': 'Todas as datas',
  'Your balance does not cover all of this today. A payment is made only if the money, and the SOL for its fees, is in your wallet on its day.': 'Hoje o seu saldo não cobre tudo isto. Um pagamento só é feito se o dinheiro, e o SOL para as taxas, estiverem na carteira no seu dia.',
  'Not sent yet. It can still go out until {0}.': 'Ainda não foi enviado. Pode sair até {0}.',
  'You sign every payment now. Amount, address and dates cannot be changed by anyone, FloFi included. Each payment goes out within 12 hours of its time or not at all. The money is not reserved.':
    'Você assina todos os pagamentos agora. Ninguém pode mudar o valor, o endereço ou as datas, nem o FloFi. Cada pagamento sai em até 12 horas depois do horário, ou não sai. O dinheiro não fica reservado.',
  'Set {0} SOL aside, returned at the end': 'Reservar {0} SOL, devolvidos no fim', 'Set the deposits aside': 'Reservar os depósitos', 'Sign the payment': 'Assinar o pagamento', 'Sign the {0} payments': 'Assinar os {0} pagamentos',
  'Solana refuses a payment before its date, so your wallet cannot test it now. Phantom says it could not simulate it and marks it unsafe. Continue only if the address, the amount and the dates on this page are the ones you want.':
    'A Solana recusa um pagamento antes da data, então a sua carteira não consegue testá-lo agora. A Phantom diz que não conseguiu simular e o marca como inseguro. Continue só se o endereço, o valor e as datas desta página forem os que você quer.',
  'Paid: {0} of {1}': 'Pagos: {0} de {1}', 'Next payment: {0}': 'Próximo pagamento: {0}', 'Payments': 'Pagamentos',
  'Not finished': 'Por concluir', 'Cancelled: deposits to take back': 'Cancelado: depósitos por recuperar', 'Cancelled': 'Cancelado', 'Finished: deposits to take back': 'Encerrado: depósitos por recuperar', 'Finished': 'Encerrado',
  'Not signed': 'Por assinar', 'Scheduled': 'Agendado', 'Sent, confirming': 'Enviado, a confirmar', 'Paid': 'Pago', 'Not made': 'Não feito', 'Check it on the explorer': 'Confira no explorador',
  'Paused in FloFi: nothing is sent. What you signed stays valid until you cancel.': 'Em pausa no FloFi: nada é enviado. O que você assinou continua válido até cancelar.',
  'FloFi erased the signed payments. Confirm in your wallet to void them on Solana and get {0} SOL back.': 'O FloFi apagou os pagamentos assinados. Confirme na carteira para anulá-los na Solana e receber {0} SOL de volta.',
  'FloFi erases the payments you signed and stops now. Then your wallet voids them on Solana and gets {0} SOL back. A payment already sent is not undone.': 'O FloFi apaga os pagamentos assinados e para agora. Depois a sua carteira os anula na Solana e recebe {0} SOL de volta. Um pagamento já enviado não é desfeito.',
  'Cancel this plan': 'Cancelar este plano', 'Keep it': 'Manter', 'Take back {0} SOL': 'Recuperar {0} SOL', 'Past plans ({0})': 'Planos anteriores ({0})',
  'Confirm in your wallet': 'Confirme na sua carteira', 'Confirm in your wallet ({0} of {1})': 'Confirme na sua carteira ({0} de {1})', 'Checking what you signed': 'Conferindo o que você assinou', 'Waiting for Solana to confirm': 'Aguardando a confirmação da Solana',
  'Preparing': 'Preparando', 'Checking': 'Conferindo', 'Cancelling': 'Cancelando', 'Pausing': 'Pausando', 'Resuming': 'Retomando',
  'The deposits are set aside. Now sign the payments.': 'Os depósitos estão reservados. Agora assine os pagamentos.', 'Your payments are scheduled.': 'Os seus pagamentos estão agendados.', 'The plan is over and its deposits are back in your wallet.': 'O plano terminou e os depósitos voltaram para a sua carteira.',
};
