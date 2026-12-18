// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-NORA-002: BRS bridging through its own LayerZero OFT (Review costs, delivery notice). New keys only. */
export const portugueseNoraBridge: Readonly<Record<string, string>> = {
  'LayerZero messaging fee (DVNs, executor, destination execution)': 'Taxa de mensagem da LayerZero (DVNs, executor, execução no destino)',
  'Maximum LayerZero messaging fee sent': 'Taxa máxima de mensagem da LayerZero enviada',
  'Sent with your transaction; LayerZero refunds the part the delivery does not need to your address in the same transaction.':
    'Enviada com a sua transação; a LayerZero devolve ao seu endereço, na mesma transação, a parte que a entrega não usar.',
  'Your source transaction confirms first. The BRS arrive only when LayerZero delivers the message on the destination network; FloFi shows the bridge as complete only after it sees that delivery on chain.':
    'A sua transação de origem é confirmada primeiro. Os BRS só chegam quando a LayerZero entrega a mensagem na rede de destino; a FloFi só mostra a bridge como concluída depois de ver essa entrega on-chain.',
  'The recipient’s Solana wallet has no {0} account yet. LayerZero’s executor creates it at delivery; its rent is part of the LayerZero messaging fee paid on the source network.':
    'A carteira Solana de destino ainda não tem conta de {0}. O executor da LayerZero a cria na entrega; o aluguel dela faz parte da taxa de mensagem da LayerZero paga na rede de origem.',
};
