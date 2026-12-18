// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-NORA-002: BRS bridging through its own LayerZero OFT (Review costs, delivery notice). New keys only. */
export const portugueseNoraBridge: Readonly<Record<string, string>> = {
  'LayerZero messaging fee (DVNs, executor, destination execution)': 'Taxa de mensagem da LayerZero (DVNs, executor, execução no destino)',
  'Maximum LayerZero messaging fee sent': 'Taxa máxima de mensagem da LayerZero enviada',
  'Sent with your transaction; LayerZero refunds the part the delivery does not need to your address in the same transaction.':
    'Enviada com a sua transação; a LayerZero devolve ao seu endereço, na mesma transação, a parte que a entrega não usar.',
  'Your source transaction confirms first. The BRS arrive only when LayerZero delivers the message on the destination network; FloFi shows the bridge as complete only after it sees that delivery on chain.':
    'A sua transação de origem é confirmada primeiro. Os BRS só chegam quando a LayerZero entrega a mensagem na rede de destino; o FloFi só mostra a bridge como concluída depois de ver essa entrega on-chain.',
  'The recipient’s Solana wallet has no {0} account yet. LayerZero’s executor creates it at delivery; its rent is part of the LayerZero messaging fee paid on the source network.':
    'A carteira Solana de destino ainda não tem conta de {0}. O executor da LayerZero a cria na entrega; o aluguel dela faz parte da taxa de mensagem da LayerZero paga na rede de origem.',
  'FloFi found more than one bridge route but cannot tell safely which one costs less: one charges a separate fee in the network\'s native coin, and no verified price is available to compare it with the amount received. Nothing was simulated or sent. Choose a provider for this bridge (for example, LayerZero), then simulate again.':
    'O FloFi encontrou mais de uma rota de bridge, mas não consegue saber com segurança qual custa menos: uma cobra uma taxa à parte na moeda nativa da rede, e nenhum preço verificado permite compará-la com o valor recebido. Nada foi simulado nem enviado. Escolha um provedor para esta bridge (por exemplo, LayerZero) e simule de novo.',
  'The source send has not been requested. A LayerZero send needs no token approval; nothing has left your wallet.':
    'O envio de origem ainda não foi solicitado. Um envio pela LayerZero não exige aprovação do token; nada saiu da sua carteira.',
  'LayerZero messaging fee paid (derived from your balance)': 'Taxa de mensagem da LayerZero paga (calculada a partir do seu saldo)',
  'Not derived: the wallet had other activity in that block, or the network could not return its earlier balance. At most the amount sent with the transaction.':
    'Não calculada: a carteira teve outra atividade nesse bloco, ou a rede não devolveu o saldo anterior. No máximo, o valor enviado com a transação.',
  'FloFi cannot send BRS from Solana yet: only Base → Ethereum, Ethereum → Base and Base or Ethereum → Solana are executable. Nothing was simulated or sent.':
    'O FloFi ainda não envia BRS a partir da Solana: só Base → Ethereum, Ethereum → Base e Base ou Ethereum → Solana são executáveis. Nada foi simulado nem enviado.',
  'The LayerZero route carries only canonical BRS to BRS between Base, Ethereum and Solana. Choose another provider for this asset or network. Nothing was simulated or sent.':
    'A rota LayerZero leva somente BRS canônico para BRS entre Base, Ethereum e Solana. Escolha outro provedor para esse ativo ou rede. Nada foi simulado nem enviado.',
  'This BRS amount cannot be bridged through LayerZero as written (it is outside the token\'s bridge limits or below its precision). Change the amount, then simulate again.':
    'Esse valor de BRS não pode passar pela LayerZero como está (fora dos limites de bridge do token ou abaixo da sua precisão). Mude o valor e simule de novo.',
  'The BRS issuer has frozen the sending wallet or the recipient, so FloFi will not bridge: the BRS would be out of reach. Nothing was simulated or sent.':
    'O emissor do BRS congelou a carteira de origem ou a de destino, então o FloFi não fará a bridge: os BRS ficariam inacessíveis. Nada foi simulado nem enviado.',
};
