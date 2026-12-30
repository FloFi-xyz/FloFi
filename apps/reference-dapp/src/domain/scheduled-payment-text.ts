// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): every refusal of scheduled Solana payments, in words. A code that is not here is said as one, never guessed. */
type Words = { readonly EN: string; readonly PT: string };
const TEXT: Readonly<Record<string, Words>> = {
  SCHEDULED_PAYMENT_WORKER_UNAVAILABLE: { EN: 'Scheduling is unavailable. You can still cancel a plan and check its deposits.', PT: 'Agendamentos indisponíveis. Você ainda pode cancelar um plano e consultar os depósitos.' },
  // Writing it
  SCHEDULED_PAYMENT_RECIPIENT_INVALID: { EN: 'Enter another person’s Solana wallet address.', PT: 'Escreva o endereço de outra carteira Solana.' },
  SCHEDULED_PAYMENT_RECIPIENT_NOT_WALLET: { EN: 'That address is not a wallet. Money sent there could be lost.', PT: 'Esse endereço não é uma carteira. O dinheiro enviado para lá poderia se perder.' },
  SCHEDULED_PAYMENT_AMOUNT_INVALID: { EN: 'Enter a valid amount for this token.', PT: 'Escreva um valor válido para este token.' },
  SCHEDULED_PAYMENT_AMOUNT_BELOW_NEW_WALLET: { EN: 'This wallet is new on Solana and needs at least 0.00089088 SOL in its first payment.', PT: 'Esta carteira é nova na Solana e precisa de pelo menos 0,00089088 SOL no primeiro pagamento.' },
  SCHEDULED_PAYMENT_ASSET_UNSUPPORTED: { EN: 'This token cannot be scheduled.', PT: 'Este token não pode ser agendado.' },
  SCHEDULED_PAYMENT_DATES_INVALID: { EN: 'Check the date, the time and the number of payments.', PT: 'Confira a data, a hora e o número de pagamentos.' },
  SCHEDULED_PAYMENT_TOO_SOON: { EN: 'The first payment has to be at least 10 minutes from now.', PT: 'O primeiro pagamento precisa ser daqui a pelo menos 10 minutos.' },
  SCHEDULED_PAYMENT_TOO_LATE: { EN: 'The last payment has to be within 400 days.', PT: 'O último pagamento precisa ser em até 400 dias.' },
  SCHEDULED_PAYMENT_SOL_LOW: { EN: 'Your wallet needs a little more SOL for the deposits and the network fees.', PT: 'A sua carteira precisa de um pouco mais de SOL para os depósitos e as taxas de rede.' },
  SCHEDULED_PAYMENT_PLAN_LIMIT: { EN: 'You have 10 open plans. End one to create another.', PT: 'Você tem 10 planos abertos. Encerre um para criar outro.' },
  // Signing it
  SCHEDULED_PAYMENT_DATES_PASSED: { EN: 'The first date is too close or already past. Cancel this plan and create it again.', PT: 'A primeira data está próxima demais ou já passou. Cancele este plano e crie de novo.' },
  SCHEDULED_PAYMENT_CONFIRMING: { EN: 'Solana has not confirmed yet. Wait a moment and try again.', PT: 'A Solana ainda não confirmou. Aguarde um momento e tente de novo.' },
  SCHEDULED_PAYMENT_REQUEST_OVER: { EN: 'That request is over. Try again.', PT: 'Esse pedido expirou. Tente de novo.' },
  SCHEDULED_PAYMENT_CHANGED: { EN: 'This plan changed meanwhile. Check it and try again.', PT: 'Este plano mudou nesse meio-tempo. Confira e tente de novo.' },
  SCHEDULED_PAYMENT_CHANGED_BY_WALLET: { EN: 'Your wallet changed what FloFi asked it to sign, so nothing was used. Try another wallet.', PT: 'A sua carteira alterou o que o FloFi pediu para assinar, então nada foi usado. Tente outra carteira.' },
  SCHEDULED_PAYMENT_SIGNATURE_INVALID: { EN: 'The signature did not match, so nothing was used. Try again.', PT: 'A assinatura não corresponde, então nada foi usado. Tente de novo.' },
  SCHEDULED_PAYMENT_SETUP_REFUSED: { EN: 'Solana would refuse this now, so it was not sent. Try again in a moment.', PT: 'A Solana recusaria isto agora, então não foi enviado. Tente de novo em instantes.' },
  SCHEDULED_PAYMENT_NONCE_CHANGED: { EN: 'The deposits of this plan are not under your wallet any more.', PT: 'Os depósitos deste plano já não estão sob a sua carteira.' },
  SCHEDULED_PAYMENT_WALLET_FAILED: { EN: 'Your wallet did not answer. Try again.', PT: 'A sua carteira não respondeu. Tente de novo.' },
  WALLET_REQUEST_REJECTED: { EN: 'You refused it in your wallet. Nothing was used.', PT: 'Você recusou na carteira. Nada foi usado.' },
  FLOFI_WALLET_REJECTED: { EN: 'You refused it in your wallet. Nothing was used.', PT: 'Você recusou na carteira. Nada foi usado.' },
  FLOFI_WALLET_SIGN_IN_REQUIRED: { EN: 'Sign in to FloFi again to use your FloFi Wallet.', PT: 'Entre no FloFi de novo para usar a sua FloFi Wallet.' },
  FLOFI_WALLET_SIGNATURE_UNKNOWN: { EN: 'FloFi Wallet’s answer could not be used, so nothing was. Try again.', PT: 'A resposta da FloFi Wallet não pôde ser usada, então nada foi. Tente de novo.' },
  SOLANA_WALLET_SESSION_REQUIRED: { EN: 'Connect this Solana wallet and try again.', PT: 'Conecte esta carteira Solana e tente de novo.' },
  WALLET_SESSION_REQUIRED: { EN: 'Verify this Solana wallet and try again.', PT: 'Verifique esta carteira Solana e tente de novo.' },
  // On its day
  SOL_LOW: { EN: 'There is not enough SOL for the network fee', PT: 'Não há SOL suficiente para a taxa de rede' },
  BALANCE_LOW: { EN: 'There is not enough balance', PT: 'Não há saldo suficiente' },
  ACCOUNT_FROZEN: { EN: 'The token account is frozen', PT: 'A conta do token está congelada' },
  RECIPIENT_ACCOUNT_CHANGED: { EN: 'The recipient’s token account belongs to someone else now', PT: 'A conta do destinatário para este token agora pertence a outra pessoa' },
  RECIPIENT_BELOW_RENT: { EN: 'The recipient’s wallet is empty and this amount is too small to open it', PT: 'A carteira do destinatário está vazia e este valor é pequeno demais para abri-la' },
  NONCE_CHANGED: { EN: 'Your wallet voided this payment', PT: 'A sua carteira anulou este pagamento' },
  NONCE_TAKEN_BACK: { EN: 'Your wallet took the deposit back', PT: 'A sua carteira recuperou o depósito' },
  PLAN_PAUSED: { EN: 'The plan was paused', PT: 'O plano estava em pausa' },
  NOT_ACCEPTED: { EN: 'Solana did not accept it in time', PT: 'A Solana não aceitou a tempo' },
  NOT_SENT_IN_TIME: { EN: 'It was not sent in time', PT: 'Não foi enviado a tempo' },
  FAILED_ON_NETWORK: { EN: 'Solana refused it', PT: 'A Solana recusou' },
  SIMULATION_FAILED: { EN: 'Solana would refuse it now', PT: 'A Solana recusaria agora' },
  // The service
  EXECUTION_PAUSED: { EN: 'FloFi paused all transactions for now. Try again later', PT: 'O FloFi pausou todas as transações por agora. Tente mais tarde' },
  DELEGATION_RPC_UNAVAILABLE: { EN: 'Solana did not answer. Try again in a moment', PT: 'A Solana não respondeu. Tente de novo em instantes' },
  NETWORK_UNAVAILABLE: { EN: 'Solana did not answer. FloFi keeps trying', PT: 'A Solana não respondeu. O FloFi continua tentando' },
  SCHEDULED_PAYMENTS_OUTCOME_UNKNOWN: { EN: 'FloFi did not answer in time. Check the plan below before trying again.', PT: 'O FloFi não respondeu a tempo. Confira o plano abaixo antes de tentar de novo.' },
  SCHEDULED_PAYMENTS_UNAVAILABLE: { EN: 'Scheduled payments could not be read. Try again.', PT: 'Não foi possível ler os pagamentos agendados. Tente de novo.' },
};
export const scheduledPaymentText = (code: string, language: 'EN' | 'PT'): string => TEXT[code]?.[language] ?? (language === 'PT' ? `Não foi possível concluir (${code}).` : `This could not be completed (${code}).`);
