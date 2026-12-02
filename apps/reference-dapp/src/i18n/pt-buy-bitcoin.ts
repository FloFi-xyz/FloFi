// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001: Buy Bitcoin — native BTC on the Bitcoin network delivered to the owner's Bitcoin address (Canvas card, Review, delivery
 * status). The conversation's own questions are written in both languages by domain/buy-bitcoin.ts.
 */
export const portugueseBuyBitcoin: Readonly<Record<string, string>> = {
  'Bitcoin': 'Bitcoin',
  'Bitcoin (BTC)': 'Bitcoin (BTC)',
  'native BTC on the Bitcoin network': 'BTC nativo na rede Bitcoin',
  'Bitcoin address': 'Endereço Bitcoin',
  'Bitcoin address (bc1…, 1… or 3…)': 'Endereço Bitcoin (bc1…, 1… ou 3…)',
  'Bitcoin delivery': 'Entrega em Bitcoin',
  'Enter a valid Bitcoin Mainnet address (bc1…, 1… or 3…). Testnet addresses are not accepted.':
    'Informe um endereço válido da Bitcoin Mainnet (bc1…, 1… ou 3…). Endereços de testnet não são aceitos.',
  'Required: the Bitcoin address that receives the BTC (bc1…, 1… or 3…). FloFi does not connect Bitcoin wallets.':
    'Obrigatório: o endereço Bitcoin que recebe o BTC (bc1…, 1… ou 3…). A FloFi não conecta carteiras Bitcoin.',
  'Buy Bitcoin · native BTC on the Bitcoin network, delivered to the Bitcoin address you give. The estimated BTC, the minimum received, fees and the quote expiry come from a live quote at Review.':
    'Comprar Bitcoin · BTC nativo na rede Bitcoin, entregue no endereço Bitcoin que você informar. O BTC estimado, o mínimo recebido, as taxas e a validade da cotação vêm de uma cotação real na Revisão.',
  'Native BTC on the Bitcoin network (never a token such as WBTC or cbBTC). Complete only after 6 Bitcoin confirmations of the payment to this address. A Bitcoin payment cannot be reversed: check the address.':
    'BTC nativo na rede Bitcoin (nunca um token como WBTC ou cbBTC). Só é concluído depois de 6 confirmações, na rede Bitcoin, do pagamento a este endereço. Um pagamento em Bitcoin não pode ser revertido: confira o endereço.',
  'BTC sent to the Bitcoin address: {0} of {1} network confirmations.': 'BTC enviado ao endereço Bitcoin: {0} de {1} confirmações da rede.',
  'BTC was sent to the Bitcoin address. Waiting for Bitcoin network confirmations before completion.':
    'O BTC foi enviado ao endereço Bitcoin. Aguardando as confirmações da rede Bitcoin antes da conclusão.',
  'Enter the Bitcoin address that receives the BTC. FloFi does not connect Bitcoin wallets.': 'Informe o endereço Bitcoin que recebe o BTC. A FloFi não conecta carteiras Bitcoin.',
  'Bitcoin network data is temporarily unavailable. FloFi keeps observing; nothing is resent.':
    'Os dados da rede Bitcoin estão temporariamente indisponíveis. A FloFi continua observando; nada é reenviado.',
  'Bitcoin network data could not be verified. FloFi keeps observing; nothing is resent.':
    'Os dados da rede Bitcoin não puderam ser verificados. A FloFi continua observando; nada é reenviado.',
  'Buy Bitcoin': 'Comprar Bitcoin',
  'Estimated BTC': 'BTC estimado',
  'Minimum received': 'Mínimo recebido',
  'Relay service fee': 'Taxa de serviço da Relay',
  'Relay destination network fee': 'Custo da rede de destino cobrado pela Relay',
  'Recorded on completion. No charge in this route.': 'Registrada na conclusão. Sem cobrança nesta rota.',
  'The estimated Bitcoin output is below the standard relay minimum of {0} satoshis for this address type.':
    'O valor estimado em Bitcoin está abaixo dos {0} satoshis exigidos pela política padrão de propagação para este tipo de endereço.',
  'Relay checks whether it can fill the order after deposit and does not publish a separate fill minimum.':
    'A Relay verifica se pode cumprir a ordem após o depósito e não publica um valor mínimo separado para executar a ordem.',
  'Relay checks whether it can fill the order after deposit and does not publish a separate fill minimum. The simulation checks the source transaction. FloFi verifies any Bitcoin delivery or refund on chain.':
    'A Relay verifica se pode cumprir a ordem após o depósito e não publica um valor mínimo separado para executar a ordem. A simulação verifica a transação de origem. A FloFi verifica na blockchain a entrega de Bitcoin ou o reembolso.',
  'Bitcoin Network': 'Rede Bitcoin',
  'Awaiting Bitcoin network confirmations': 'Aguardando confirmações da rede Bitcoin',
  'The route provider does not offer this route for these networks and assets right now. Nothing was simulated or sent. Choose another asset or network, or try again later.':
    'O provedor de rotas não oferece esta rota para essas redes e ativos no momento. Nada foi simulado nem enviado. Escolha outro ativo ou rede, ou tente mais tarde.',
  'Simulate Buy Bitcoin': 'Simular compra de Bitcoin',
  'Review Buy Bitcoin': 'Revisar compra de Bitcoin',
  'Buy Bitcoin with {0} {1} from {2}: native BTC on the Bitcoin network.': 'Comprar Bitcoin com {0} {1} da {2}: BTC nativo na rede Bitcoin.',
  '; completion then waits for 6 Bitcoin network confirmations (usually about an hour).': '; a conclusão depois aguarda 6 confirmações da rede Bitcoin (normalmente cerca de uma hora).',
  'Saved Bitcoin addresses': 'Endereços Bitcoin salvos',
};
