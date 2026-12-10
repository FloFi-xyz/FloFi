// SPDX-License-Identifier: AGPL-3.0-only
/** CG-005: Portuguese for Intelligence to Execution in the chat (domain/market-execution.ts), new keys only. */
export const portugueseMarketExecution: Readonly<Record<string, string>> = Object.freeze({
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
  'FloFi cannot prepare this swap: its Solana swaps (Jupiter) support SOL, USDC and USDT only. Not among them:':
    'A FloFi não consegue preparar este swap: os swaps dela na Solana (Jupiter) aceitam apenas SOL, USDC e USDT. Fora dessa lista:',
  'Nothing was prepared, and no other token was used in its place. FloFi can deliver a Solana token through its cross-chain route from {0}: say where the funds come from in the same request, for example "{1}". Whether a route exists is checked at Simulate.':
    'Nada foi preparado, e nenhum outro token foi usado no lugar. A FloFi pode entregar um token da Solana pela rota cross-chain a partir de {0}: diga de onde vêm os fundos no mesmo pedido, por exemplo "{1}". Se existe uma rota, isso é verificado na Simulação.',
  'swap 10 USDC from Base into the second token': 'troque 10 USDC da Base pelo segundo token',
  'To sell a Solana token for an asset on another network, say which network receives it (for example "sell 1000 of the second token for USDC on Base"). Nothing was prepared.':
    'Para vender um token da Solana por um ativo em outra rede, diga qual rede recebe (por exemplo "venda 1000 do segundo token por USDC na Base"). Nada foi preparado.',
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
});
