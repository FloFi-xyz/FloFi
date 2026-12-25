// SPDX-License-Identifier: AGPL-3.0-only
/** CG-005: Portuguese for Intelligence to Execution in the chat (domain/market-execution.ts), new keys only. */
export const portugueseMarketExecution: Readonly<Record<string, string>> = Object.freeze({
  'The token and network references conflict. Name the token on its original network and specify any other funding or receiving network.':
    'As referências ao token e à rede são incompatíveis. Indique o token na rede original e qualquer outra rede de origem ou destino.',
  'FloFi cannot verify this contract in the official swap catalog right now. No swap was prepared.':
    'A FloFi não consegue verificar este contrato no catálogo oficial de trocas agora. Nenhuma troca foi preparada.',
  'This contract is outside the swap catalog for this network. FloFi cannot prepare that swap.':
    'Este contrato não consta do catálogo de trocas desta rede. A FloFi não pode preparar essa troca.',
  'The exact asset and decimals could not be verified for this network. No swap was prepared.':
    'Não foi possível verificar o ativo exato e as casas decimais nesta rede. Nenhuma troca foi preparada.',
  'How much should the swap spend? Please specify the quantity in token units. FloFi needs an exact input amount.':
    'Quanto deseja gastar na troca? Indique a quantidade em unidades do token. A FloFi precisa do valor de entrada exato.',
  'FloFi quotes how much the swap spends, not an exact amount to receive. Exact-output quotes are not supported on this route. Say how much of the token you spend (for example how much WBTC), then review the quoted output. Nothing was prepared.':
    'A FloFi cota quanto a troca gasta, não um valor exato a receber. Cotações de saída exata não são suportadas nesta rota. Diga quanto do token você gasta (por exemplo quanto WBTC) e revise a saída cotada. Nada foi preparado.',
  'FloFi cannot verify that symbol for this token in the swap catalog. Refer to the token by its position in the list, and name the amount and the asset you spend with a catalog symbol. Nothing was prepared.':
    'A FloFi não consegue verificar esse símbolo para este token no catálogo de trocas. Indique o token pela posição na lista e informe o valor e o ativo que você gasta com um símbolo do catálogo. Nada foi preparado.',
  'The swap catalog for this network does not name this contract by a unique symbol, so FloFi cannot prepare that swap. Nothing was prepared.':
    'O catálogo de trocas desta rede não identifica este contrato por um símbolo único, então a FloFi não pode preparar essa troca. Nada foi preparado.',
  'Exact market asset on {0}, outside FloFi\'s official swap catalog: its identity is the contract address, and any symbol shown at Review is unverified. The route and quote must be checked at Simulate.':
    'Ativo exato em {0}, fora do catálogo oficial de trocas da FloFi: a identidade é o endereço do contrato, e qualquer símbolo mostrado na Revisão não é verificado. A rota e a cotação precisam ser verificadas na Simulação.',
  'Say which asset should arrive on the other network (for example "sell 1000 of the second token for USDC on Base"). Nothing was prepared.':
    'Diga qual ativo deve chegar na outra rede (por exemplo "venda 1000 do segundo token por USDC na Base"). Nada foi preparado.',
  'Exact market asset on {0}. The route and quote must be checked at Simulate.':
    'Ativo exato em {0}. A rota e a cotação precisam ser verificadas na Simulação.',
  'There is no token list in this conversation to refer to yet. Ask for trending or new Solana tokens first, or paste the mint address. Nothing was prepared.':
    'Ainda não há uma lista de tokens nesta conversa. Peça primeiro os tokens em alta ou novos na Solana, ou cole o endereço do mint. Nada foi preparado.',
  'That position is not in the list FloFi showed. Use a number from the list, or paste the mint address. Nothing was prepared.':
    'Essa posição não está na lista que a FloFi mostrou. Use um número da lista ou cole o endereço do mint. Nada foi preparado.',
  'No token has been researched in this conversation yet. Research one first (for example "research the second token"), or paste its mint address. Nothing was prepared.':
    'Nenhum token foi pesquisado nesta conversa ainda. Pesquise um primeiro (por exemplo "pesquise o segundo token") ou cole o endereço do mint. Nada foi preparado.',
  'One request can buy or sell at most three tokens. Name up to three, and FloFi prepares them as one workflow. Nothing was prepared.':
    'Um pedido pode comprar ou vender no máximo três tokens. Indique até três, e a FloFi os prepara em um único workflow. Nada foi preparado.',
  'More than one token in this conversation fits those words, and FloFi never picks one by its name, symbol or position:':
    'Mais de um token desta conversa corresponde a essas palavras, e a FloFi nunca escolhe um pelo nome, símbolo ou posição:',
  'Which one? Say the request again with its mint address, or with its position in the list. Nothing was prepared.':
    'Qual deles? Repita o pedido com o endereço do mint ou com a posição dele na lista. Nada foi preparado.',
  'To sell a token for an asset on another network, say which network receives it (for example "sell 1000 of the second token for USDC on Base"). Nothing was prepared.':
    'Para vender um token por um ativo em outra rede, diga qual rede recebe (por exemplo "venda 1000 do segundo token por USDC na Base"). Nada foi preparado.',
  'CoinGecko did not state the decimals of {0}, so FloFi cannot write an exact reference for it. Research it again, or write it as mint@decimals. Nothing was prepared.':
    'A CoinGecko não informou as casas decimais de {0}, então a FloFi não consegue escrever uma referência exata para ele. Pesquise de novo ou escreva como mint@decimais. Nada foi preparado.',
  '{0}: the token with this exact mint on Solana, from the market data in this conversation.':
    '{0}: o token com exatamente este mint na Solana, dos dados de mercado desta conversa.',
  '{0}: the token with this exact mint on Solana, from the market data in this conversation; {1} decimals as CoinGecko states them, checked on chain at Simulate.':
    '{0}: o token com exatamente este mint na Solana, dos dados de mercado desta conversa; {1} casas decimais conforme a CoinGecko, verificadas na rede na Simulação.',
  'Kept from your previous request: {0}.': 'Mantido do seu pedido anterior: {0}.',
  'the amount': 'o valor',
  'the asset': 'o ativo',
  'the network': 'a rede',
  'Market figures shown in this conversation (CoinGecko prices, liquidity, volume) are reference data, not a quote: what this route delivers is set by its quote at Simulate and confirmed only by the executed result.':
    'Os números de mercado mostrados nesta conversa (preços, liquidez e volume da CoinGecko) são dados de referência, não uma cotação: o que esta rota entrega é definido pela cotação dela na Simulação e confirmado apenas pelo resultado executado.',
  // BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P05/P06)
  '{0} ({1}) uses the Token-2022 program, read on chain. FloFi\'s Jupiter swap executes classic SPL tokens only, so no swap step was added and nothing was prepared or signed. You could {2}.':
    '{0} ({1}) usa o programa Token-2022, lido na rede. O swap da FloFi pela Jupiter executa apenas tokens SPL clássicos, então nenhuma etapa de swap foi adicionada e nada foi preparado nem assinado. Você pode {2}.',
  'buy one of the listed tokens FloFi can swap ({0})': 'comprar um dos tokens da lista que a FloFi consegue trocar ({0})',
  'research another token from the list': 'pesquisar outro token da lista',
  'look for Solana tokens with similar criteria that FloFi can swap': 'procurar tokens da Solana com critérios parecidos que a FloFi consegue trocar',
  'or': 'ou',
});
