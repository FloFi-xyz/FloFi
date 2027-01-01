// SPDX-License-Identifier: AGPL-3.0-only
import type { SiteLanguage } from './site-language';

/**
 * BUILD-FLOFI-PRODUCT-POLISH-006 (P11): FloFi's public announcements, newest first. One entry per article, with its English and Portuguese
 * text: adding an announcement is adding an entry here (the listing, the article page, its metadata and the sitemap read this list).
 *
 * Every statement in an article describes what the repository implements, with the file that implements it named in the review of the
 * change that added it. No metric, partnership, award or user number is stated.
 */
export type NewsBlock = { readonly kind: 'p'; readonly text: string } | { readonly kind: 'list'; readonly items: readonly string[] };
export type NewsSection = { readonly id: string; readonly title: string; readonly blocks: readonly NewsBlock[] };
export type NewsArticle = { readonly category: string; readonly title: string; readonly description: string; readonly sections: readonly NewsSection[] };
export type NewsEntry = {
  readonly slug: string;
  /** The publication date (ISO, UTC). */
  readonly date: string;
  readonly author: 'FloFi Team';
  /** Where the reader can go next, inside the site. */
  readonly actions?: readonly { readonly href: `/${string}`; readonly label: Readonly<Record<SiteLanguage, string>> }[];
  readonly sources: readonly { readonly href: string; readonly label: Readonly<Record<SiteLanguage, string>> }[];
} & Readonly<Record<SiteLanguage, NewsArticle>>;

const p = (text: string): NewsBlock => ({ kind: 'p', text });

const BUILDING_FLOFI: NewsEntry = {
  slug: 'building-flofi-on-solana',
  date: '2026-12-21',
  author: 'FloFi Team',
  sources: [
    { href: 'https://github.com/FloFi-xyz/FloFi', label: { EN: 'FloFi source code (GitHub)', PT: 'Código-fonte da FloFi (GitHub)' } },
    { href: 'https://www.coingecko.com/en/api', label: { EN: 'CoinGecko API', PT: 'API da CoinGecko' } },
    { href: 'https://www.geckoterminal.com/', label: { EN: 'GeckoTerminal', PT: 'GeckoTerminal' } },
    { href: 'https://developers.jup.ag/docs/swap/build', label: { EN: 'Jupiter Swap API: build a swap transaction', PT: 'API de Swap da Jupiter: montar uma transação' } },
    { href: 'https://developers.jup.ag/docs/tokens/token-information', label: { EN: 'Jupiter Tokens API: token information', PT: 'API de Tokens da Jupiter: informações de token' } },
    { href: 'https://github.com/wallet-standard/wallet-standard', label: { EN: 'Wallet Standard', PT: 'Wallet Standard' } },
    { href: 'https://solana.com/', label: { EN: 'Solana', PT: 'Solana' } },
  ],
  EN: {
    category: 'Engineering',
    title: 'Building FloFi: Bringing AI, Market Intelligence and DeFi Execution Together',
    description: 'How we used CoinGecko and Solana to bridge the gap between discovering financial opportunities and acting on them.',
    sections: [
      { id: 'problem', title: 'The most interesting word in “swap into it”', blocks: [
        p('Imagine asking which tokens are attracting attention on Solana. You look at a few pools, pick one to investigate and ask how liquid it is. Then you type: “What would I get if I swapped 10 USDC into it?”'),
        p('That last word became a surprisingly good design test for FloFi. Can you follow “it” all the way from a conversation about a pool to the asset that will arrive in your wallet? Can you change your mind about the amount without losing the research? And can you stop at the answer, even when the software knows how to prepare the trade?'),
        p('It’s easy to lose that thread when you move between a market dashboard, a block explorer, a chat window and a trading app, rebuilding a little of what you already knew at every hop. On a network where several tokens can share a symbol, searching for the symbol again can lead somewhere else entirely. FloFi is our attempt to keep research, planning and execution in one conversation, without hiding any step from you.'),
      ] },
      { id: 'solana', title: 'Why we started with Solana', blocks: [
        p('Solana gave us a useful place to tackle both ends of this problem. Its active token markets give people plenty to explore beyond familiar assets, fast settlement and generally low network costs make smaller swaps practical, and its builders cover distinct parts of the journey, from indexing pool activity to routing trades across decentralized exchanges.'),
        p('That made one engineering question hard to avoid: if someone can find a new pool in seconds, how do we help them understand it before offering a way to trade? FloFi also runs on Ethereum, Base, Arbitrum One and Robinhood Chain, but the market research work described here started on Solana.'),
      ] },
      { id: 'coingecko', title: 'Two views of the same market', blocks: [
        p('We chose CoinGecko because it covers both the broad market and the detail you need once a particular token catches your eye. SOL, bitcoin and ether on the home screen give a sense of the day, and a short price history in the token selector puts the latest figure in perspective. The API key stays on our server, and the browser only receives values the server has checked.'),
        p('For discovery we use CoinGecko’s onchain data, powered by GeckoTerminal. Starting from pools, where trading actually happens, lets us ask which pairs just appeared, where activity is picking up and how much liquidity sits behind it. In FloFi you can explore new or trending Solana pools, look up a token by its mint address and compare a few candidates side by side, all inside the conversation.'),
        p('Compare two pools with similar volume. In one, a handful of large trades might account for most of the activity; in the other, many smaller trades spread across the day. Recent trades, price candles and pool liquidity reveal that difference, and with it how easily you could exit a position. A trending list alone cannot.'),
      ] },
      { id: 'identity', title: 'What we carry out of a search', blocks: [
        p('Think of a Solana mint as the address that identifies a particular token. The pool has its own address too, and the two are easy to confuse. We keep the network and mint together as the conversation moves from a pool to a token. If more than one candidate fits a name, FloFi asks which one you mean. The token selector draws on Jupiter’s verified token list, which makes it harder for a lookalike name to slip in.'),
        p('We also had to make room for an awkward outcome: sometimes we can tell you quite a bit about a token and still can’t offer a swap. Our Solana swap integration handles classic SPL tokens, for example, while Token-2022 assets appear in research only. Saying so early avoids a plan built around an unavailable trade.'),
      ] },
      { id: 'workflows', title: 'A conversation you can edit', blocks: [
        p('Once you’ve picked an eligible token, you can ask FloFi to prepare the swap. The assistant proposes a step with an input, an output, a network and an amount. You can stay in Chat or open the same plan on the Canvas, where a trade going the wrong way is easier to spot.'),
        p('One of our most useful decisions was to give language and arithmetic different jobs. A language model is good at making sense of “actually, make that five” after a long exchange, but it is not where an amount you’re about to sign should be computed. So the AI only proposes. Deterministic code checks each proposal against the actions FloFi supports and expresses the amount in the token’s smallest units, so the same inputs produce the same quantity however the conversation was phrased.'),
      ] },
      { id: 'execution', title: 'What would 10 USDC buy?', blocks: [
        p('This is where Jupiter comes in. A chart shows the prices of earlier trades. To answer the question about your 10 USDC, we need a route for that size, that pair and that wallet, right now. Jupiter aggregates liquidity across Solana exchanges, so we can request a route without integrating every pool a trade might pass through.'),
        p('A small order might fit comfortably in a pool while a larger one moves the price, and another trade can change the liquidity while you’re reading. That’s why the CoinGecko price stays in the research view and never becomes the amount in a transaction. The review comes from Jupiter’s executable route and a simulation of the exact transaction: what you’ll spend, the minimum you’ll receive, the fees and how long the figures stay valid.'),
      ] },
      { id: 'wallet', title: 'The pause before signing', blocks: [
        p('FloFi is non-custodial. Your wallet holds the keys, and no FloFi server holds them or your seed phrase. On Solana, FloFi connects through the Wallet Standard and asks your wallet to sign the exact transaction you reviewed. Nothing moves without that signature.'),
        p('You can decline, edit the plan or walk away. If the review expires while you’re thinking, you’ll need a fresh simulation and another look at the figures. A simulation can catch problems in advance, but network conditions can still change before a transaction lands.'),
      ] },
      { id: 'stack', title: 'The stack, briefly', blocks: [
        p('For builders curious about the plumbing: the web app is Next.js and React, with server-side code keeping provider keys out of the browser. The rest is TypeScript in a pnpm monorepo, with separately tested packages for the catalogue of supported actions, transaction building and execution. `@solana/kit` builds and simulates exact Solana transactions, and browser tests run against recorded responses and local servers, so no test touches a real wallet or mainnet.'),
      ] },
      { id: 'lessons', title: 'What we’d test first next time', blocks: [
        p('We’d start by taking data away: remove the recent trades from a research response, let one pool lookup time out, give two mints the same symbol, leave the review open until the route is stale. Those cases say more about the experience than a smooth demo with a familiar pair.'),
        p('We also learned to distinguish an empty result from a failed lookup. No trading activity and no way to retrieve trades mean very different things to someone deciding whether to go further, so FloFi shows which parts of a research request succeeded and names the gaps. Rate limits taught the same lesson: treat them as a design constraint, and label a stale answer as stale instead of quietly filling it in. When money is involved the rule gets stricter: if we can’t establish which asset a person chose, the trade waits.'),
      ] },
      { id: 'vision', title: 'Where we want to take FloFi', blocks: [
        p('Our longer-term goal is to let you revisit a financial decision and understand it from beginning to end, whether you signed or chose to do nothing. What caught my attention? Which asset did I mean? What changed between the price I saw and the trade I reviewed? The flexible parts, understanding what you mean and explaining what will happen, belong to AI. The exact parts, which token, which amount, which transaction, stay deterministic and open to inspection.'),
        p('FloFi is in public beta on mainnet. If you try it, start small, read every review and tell us where it confused you. The source code is public, and we would rather be checked than trusted.'),
        p('We used AI to help draft and edit this account of building FloFi.'),
      ] },
    ],
  },
  PT: {
    category: 'Engenharia',
    title: 'Construindo a FloFi: unindo IA, inteligência de mercado e execução em DeFi',
    description: 'Como usamos a CoinGecko e a Solana para encurtar a distância entre descobrir oportunidades financeiras e agir sobre elas.',
    sections: [
      { id: 'problem', title: 'A palavra mais interessante em “troque por ele”', blocks: [
        p('Imagine perguntar quais tokens estão chamando atenção na Solana. Você olha alguns pools, escolhe um para investigar e pergunta qual é a liquidez dele. Aí você digita: “Quanto eu receberia se trocasse 10 USDC por ele?”'),
        p('Essa última palavra virou um teste de design surpreendentemente bom para a FloFi. Dá para acompanhar o “ele” desde a conversa sobre um pool até o ativo que vai chegar na sua carteira? Dá para mudar de ideia sobre o valor sem perder a pesquisa? E dá para parar na resposta, mesmo quando o software já sabe preparar a operação?'),
        p('É fácil perder esse fio quando você pula entre um painel de mercado, um explorador de blocos, uma janela de chat e um app de negociação, reconstruindo a cada salto um pouco do que já sabia. Numa rede em que vários tokens podem usar o mesmo símbolo, buscar o símbolo de novo pode levar a um lugar completamente diferente. A FloFi é a nossa tentativa de manter pesquisa, planejamento e execução em uma única conversa, sem esconder nenhuma etapa de você.'),
      ] },
      { id: 'solana', title: 'Por que começamos pela Solana', blocks: [
        p('A Solana era um bom lugar para atacar as duas pontas desse problema. Os mercados de tokens ativos oferecem muito para explorar além dos ativos conhecidos, a liquidação rápida e os custos de rede geralmente baixos tornam viáveis os swaps menores, e os builders do ecossistema cuidam de partes diferentes da jornada, da indexação da atividade dos pools ao roteamento de operações entre exchanges descentralizadas.'),
        p('Isso deixou uma pergunta de engenharia impossível de ignorar: se alguém encontra um pool novo em segundos, como ajudar essa pessoa a entendê-lo antes de oferecer um jeito de negociar? A FloFi também funciona em Ethereum, Base, Arbitrum One e Robinhood Chain, mas o trabalho de pesquisa de mercado descrito aqui começou na Solana.'),
      ] },
      { id: 'coingecko', title: 'Duas visões do mesmo mercado', blocks: [
        p('Escolhemos a CoinGecko porque ela cobre tanto o mercado como um todo quanto o detalhe de que você precisa quando um token específico chama a sua atenção. SOL, bitcoin e ether na tela inicial dão uma ideia de como está o dia, e um histórico curto de preços no seletor de tokens coloca o número mais recente em perspectiva. A chave da API fica no nosso servidor, e o navegador só recebe valores que o servidor conferiu.'),
        p('Para a descoberta, usamos os dados onchain da CoinGecko, fornecidos pela GeckoTerminal. Começar pelos pools, onde a negociação de fato acontece, nos permite perguntar quais pares acabaram de surgir, onde a atividade está esquentando e quanta liquidez existe por trás dela. Na FloFi você pode explorar pools novos ou em alta na Solana, buscar um token pelo endereço do mint e comparar alguns candidatos lado a lado, tudo dentro da conversa.'),
        p('Compare dois pools com volume parecido. Em um, um punhado de negociações grandes pode responder pela maior parte da atividade; no outro, muitas negociações menores se espalham ao longo do dia. Negociações recentes, candles de preço e a liquidez do pool revelam essa diferença e, com ela, a facilidade de sair de uma posição. Uma lista de tokens em alta, sozinha, não revela.'),
      ] },
      { id: 'identity', title: 'O que levamos de uma pesquisa', blocks: [
        p('Pense no mint da Solana como o endereço que identifica um token específico. O pool também tem o próprio endereço, e é fácil confundir os dois. Mantemos a rede e o mint juntos enquanto a conversa passa de um pool para um token. Se mais de um candidato combina com um nome, a FloFi pergunta qual você quer. O seletor de tokens usa a lista de tokens verificados da Jupiter, o que dificulta que um nome parecido passe despercebido.'),
        p('Também tivemos de abrir espaço para um resultado desconfortável: às vezes conseguimos contar bastante coisa sobre um token e, ainda assim, não conseguimos oferecer um swap. A nossa integração de swap na Solana trabalha com tokens SPL clássicos, por exemplo, enquanto ativos Token-2022 aparecem apenas na pesquisa. Dizer isso cedo evita um plano montado em torno de uma operação indisponível.'),
      ] },
      { id: 'workflows', title: 'Uma conversa que você pode editar', blocks: [
        p('Depois de escolher um token elegível, você pode pedir à FloFi que prepare o swap. O assistente propõe uma etapa com uma entrada, uma saída, uma rede e um valor. Você pode continuar no Chat ou abrir o mesmo plano no Canvas, onde fica mais fácil notar uma operação indo na direção errada.'),
        p('Uma das nossas decisões mais úteis foi dar trabalhos diferentes à linguagem e à aritmética. Um modelo de linguagem é bom para entender um “na verdade, faz cinco” depois de uma longa conversa, mas não é ali que se deve calcular um valor que você está prestes a assinar. Por isso a IA só propõe. Um código determinístico confere cada proposta contra as ações que a FloFi suporta e expressa o valor nas menores unidades do token, para que as mesmas entradas produzam a mesma quantidade, não importa como a conversa foi escrita.'),
      ] },
      { id: 'execution', title: 'O que 10 USDC compram?', blocks: [
        p('É aqui que entra a Jupiter. Um gráfico mostra os preços de negociações anteriores. Para responder à pergunta sobre os seus 10 USDC, precisamos de uma rota para esse valor, esse par e essa carteira, agora. A Jupiter agrega liquidez de várias exchanges da Solana, então conseguimos pedir uma rota sem integrar cada pool por onde a operação pode passar.'),
        p('Uma ordem pequena pode caber folgada em um pool enquanto uma maior mexe no preço, e outra negociação pode mudar a liquidez enquanto você lê. Por isso o preço da CoinGecko fica na visão de pesquisa e nunca vira o valor de uma transação. A revisão vem da rota executável da Jupiter e de uma simulação da transação exata: quanto você vai gastar, o mínimo que vai receber, as taxas e por quanto tempo os números continuam válidos.'),
      ] },
      { id: 'wallet', title: 'A pausa antes de assinar', blocks: [
        p('A FloFi não tem custódia. Quem guarda as chaves é a sua carteira, e nenhum servidor da FloFi guarda as chaves ou a sua frase-semente. Na Solana, a FloFi se conecta pelo Wallet Standard e pede à sua carteira que assine exatamente a transação que você revisou. Nada se move sem essa assinatura.'),
        p('Você pode recusar, editar o plano ou simplesmente desistir. Se a revisão expirar enquanto você pensa, será preciso simular de novo e olhar os números outra vez. Uma simulação pode antecipar problemas, mas as condições da rede ainda podem mudar antes de a transação ser confirmada.'),
      ] },
      { id: 'stack', title: 'A stack, em poucas palavras', blocks: [
        p('Para quem tem curiosidade sobre o encanamento: o app web usa Next.js e React, com código de servidor que mantém as chaves dos provedores fora do navegador. O resto é TypeScript em um monorepo pnpm, com pacotes testados separadamente para o catálogo de ações suportadas, a montagem de transações e a execução. O `@solana/kit` monta e simula transações exatas na Solana, e os testes de navegador rodam contra respostas gravadas e servidores locais, para que nenhum teste toque uma carteira real ou a mainnet.'),
      ] },
      { id: 'lessons', title: 'O que testaríamos primeiro da próxima vez', blocks: [
        p('Começaríamos tirando dados: remover as negociações recentes de uma resposta de pesquisa, deixar a consulta de um pool estourar o tempo, dar o mesmo símbolo a dois mints, deixar a revisão aberta até a rota ficar velha. Esses casos dizem mais sobre a experiência do que uma demonstração tranquila com um par conhecido.'),
        p('Também aprendemos a distinguir um resultado vazio de uma consulta que falhou. Nenhuma negociação e nenhum jeito de buscar as negociações significam coisas muito diferentes para quem decide se segue em frente, então a FloFi mostra quais partes da pesquisa deram certo e aponta as lacunas. Os limites de requisições ensinaram o mesmo: trate-os como restrição de projeto e marque uma resposta antiga como antiga em vez de completá-la em silêncio. Quando há dinheiro envolvido, a regra fica mais rígida: se não conseguimos ter certeza de qual ativo a pessoa escolheu, a operação espera.'),
      ] },
      { id: 'vision', title: 'Para onde queremos levar a FloFi', blocks: [
        p('O nosso objetivo de longo prazo é permitir que você revisite uma decisão financeira e a entenda do começo ao fim, tenha assinado ou decidido não fazer nada. O que chamou a minha atenção? Qual ativo eu quis dizer? O que mudou entre o preço que vi e a operação que revisei? As partes flexíveis, entender o que você quer e explicar o que vai acontecer, ficam com a IA. As partes exatas, qual token, qual valor, qual transação, continuam determinísticas e abertas à inspeção.'),
        p('A FloFi está em beta público na mainnet. Se você testar, comece pequeno, leia cada revisão e conte onde a FloFi confundiu você. O código-fonte é público, e preferimos ser conferidos a pedir confiança.'),
        p('Usamos IA para ajudar a redigir e editar este relato sobre a construção da FloFi.'),
      ] },
    ],
  },
};

const MEET_GUARDIANS: NewsEntry = {
  slug: 'meet-flofi-guardians',
  date: '2027-01-01',
  author: 'FloFi Team',
  actions: [
    { href: '/app/automations', label: { EN: 'Create a Guardian', PT: 'Criar um Guardian' } },
    { href: '/docs/wallet-authorization', label: { EN: 'How authorization works', PT: 'Como funciona a autorização' } },
  ],
  sources: [
    { href: 'https://github.com/FloFi-xyz/FloFi/blob/main/docs/engineering/POSITION-GUARDIAN.md', label: { EN: 'Position Guardian: engineering documentation', PT: 'Position Guardian: documentação de engenharia (em inglês)' } },
    { href: 'https://github.com/FloFi-xyz/FloFi/blob/main/docs/builds/BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001.md', label: { EN: 'Collecting fees and sending them on: build record', PT: 'Coleta e envio de taxas: registro do build (em inglês)' } },
    { href: 'https://aave.com/help/borrowing/liquidations', label: { EN: 'Aave: health factor and liquidations', PT: 'Aave: fator de saúde e liquidações (em inglês)' } },
    { href: 'https://developers.uniswap.org/docs/get-started/concepts/liquidity-providers/concentrated-liquidity', label: { EN: 'Uniswap: concentrated liquidity', PT: 'Uniswap: liquidez concentrada (em inglês)' } },
  ],
  EN: {
    category: 'Product',
    title: 'Meet FloFi Guardians: Stay Ahead of Your DeFi Positions',
    description: 'Choose what matters in a loan, a pool or a stablecoin, and FloFi tells you when it happens. You still decide and sign every transaction.',
    sections: [
      { id: 'problem', title: 'A position keeps moving after you leave', blocks: [
        p('You deposit collateral, borrow against it and close the tab. Prices keep moving. A loan that was comfortable in the morning can be near liquidation at night, and a pool position can leave its range and stop earning fees without telling anyone.'),
        p('The usual answer is to keep checking, across several apps and networks. A Guardian does the checking and calls you when something you named happens.'),
      ] },
      { id: 'setup', title: 'How to set one up', blocks: [
        p('On the Automations page, choose what to watch, the condition and how often to check. You can also ask in the chat: “Warn me if my health factor drops below 1.5”. FloFi shows a card with the condition, and nothing is created until you press its button.'),
        p('A Guardian can only record what it finds, alert you, or alert you and offer a workflow. It covers one position or every eligible one in the wallet. Alerts appear in FloFi, and on Telegram if you connect it.'),
      ] },
      { id: 'types', title: 'What it can watch', blocks: [
        { kind: 'list', items: [
          'Lending: health factor on Aave, loan-to-value, distance to liquidation, debt and rates.',
          'Liquidity: whether a pool position is in range, how close it is to the edge, its value and the fees to collect.',
          'Stablecoins: distance from the peg for the coins you hold.',
          'Yield: the rate of a deposit, and whether another market FloFi can use pays more.',
          'Idle balance: money available in the wallet after a reserve for network fees.',
          'Rewards: the trading fees waiting in your pool positions.',
          'Allocation: how far the portfolio is from the split you chose.',
        ] },
      ] },
      { id: 'examples', title: 'Four examples', blocks: [
        { kind: 'list', items: [
          'Your Aave health factor falls below 1.5. The alert can come with a repayment, or extra collateral, worked out to reach the target you set.',
          'Your Uniswap or Orca position leaves its range. FloFi can prepare its closing and then a new range from exactly what came out.',
          'A stablecoin you hold trades below $0.99. FloFi can prepare a swap into the coin you named, on the same network.',
          'The fees of a pool position pass $20. FloFi can prepare the collection. For Orca and Meteora, it can also prepare sending those fees to Arbitrum as ETH, when these routes are available.',
        ] },
      ] },
      { id: 'authorization', title: 'An alert is not an authorization', blocks: [
        p('A Guardian never signs, sends or spends. When you open what it prepared, FloFi checks the condition and reads the position again, then follows the same path as any other workflow: simulation, Review and your wallet’s signature. Some actions take two workflows, each with its own signatures. If you do nothing, nothing moves.'),
        p('That is different from automatic execution. FloFi also has an automation wallet that can repeat one narrow action inside limits its owner authorized beforehand. It is a separate feature, off by default, and Guardians do not use it.'),
      ] },
      { id: 'limits', title: 'What to keep in mind', blocks: [
        p('A Guardian checks at intervals, so a fast market can move between two checks. It reduces the chance of a surprise and does not prevent a liquidation. When FloFi cannot read a figure, it treats it as unknown: no alert is sent, and none is closed.'),
        p('Each Guardian follows up to 10 positions or assets. Only Aave has a health factor; other lenders use their own risk figures. Claiming protocol rewards is not supported, and some pools can be watched but not changed from FloFi. The Automations page shows what is available for your wallet.'),
      ] },
    ],
  },
  PT: {
    category: 'Produto',
    title: 'Conheça os Guardians da FloFi: acompanhe suas posições DeFi',
    description: 'Escolha o que importa em um empréstimo, uma pool ou uma stablecoin, e a FloFi avisa quando acontecer. Você continua decidindo e assinando cada transação.',
    sections: [
      { id: 'problem', title: 'A posição continua mudando depois que você sai', blocks: [
        p('Você deposita uma garantia, toma um empréstimo e fecha a aba. Os preços continuam andando. Um empréstimo tranquilo de manhã pode estar perto da liquidação à noite, e uma posição em pool pode sair da faixa e parar de render taxas sem avisar ninguém.'),
        p('A saída de sempre é ficar conferindo, em vários apps e redes. Um Guardian confere por você e avisa quando acontece algo que você definiu.'),
      ] },
      { id: 'setup', title: 'Como configurar', blocks: [
        p('Na página Automações, escolha o que acompanhar, a condição e a frequência da verificação. Você também pode pedir no chat: “Me avise se meu fator de saúde cair abaixo de 1,5”. A FloFi mostra um card com a condição, e nada é criado até você apertar o botão.'),
        p('Um Guardian pode só registrar o que encontra, avisar você, ou avisar e oferecer um fluxo. Ele cobre uma posição ou todas as elegíveis da carteira. Os alertas aparecem na FloFi e no Telegram, se você conectar.'),
      ] },
      { id: 'types', title: 'O que ele acompanha', blocks: [
        { kind: 'list', items: [
          'Empréstimos: fator de saúde na Aave, relação entre dívida e garantia, distância da liquidação, dívida e juros.',
          'Liquidez: se a posição está dentro da faixa, a distância até o limite, o valor e as taxas a coletar.',
          'Stablecoins: a distância da paridade das moedas que você tem.',
          'Rendimento: a taxa de um depósito e se outro mercado que a FloFi pode usar paga mais.',
          'Saldo ocioso: o que está disponível na carteira depois de uma reserva para taxas de rede.',
          'Recompensas: as taxas de negociação que esperam nas suas posições em pools.',
          'Alocação: o quanto o portfólio se afastou da divisão que você escolheu.',
        ] },
      ] },
      { id: 'examples', title: 'Quatro exemplos', blocks: [
        { kind: 'list', items: [
          'Seu fator de saúde na Aave cai abaixo de 1,5. O alerta pode vir com um pagamento, ou mais garantia, calculado para chegar ao alvo que você definiu.',
          'Sua posição na Uniswap ou na Orca sai da faixa. A FloFi pode preparar o fechamento e depois uma nova faixa com exatamente o que saiu.',
          'Uma stablecoin que você tem é negociada abaixo de US$ 0,99. A FloFi pode preparar a troca para a moeda que você escolheu, na mesma rede.',
          'As taxas de uma posição em pool passam de US$ 20. A FloFi pode preparar a coleta. Na Orca e na Meteora, também pode preparar o envio dessas taxas para a Arbitrum em ETH, quando essas rotas estiverem disponíveis.',
        ] },
      ] },
      { id: 'authorization', title: 'Um alerta não é uma autorização', blocks: [
        p('Um Guardian nunca assina, envia ou gasta. Quando você abre o que ele preparou, a FloFi confere a condição, lê a posição de novo e segue o caminho de qualquer outro fluxo: simulação, revisão e a assinatura da sua carteira. Algumas ações usam dois fluxos, cada um com as suas assinaturas. Se você não fizer nada, nada se move.'),
        p('Isso é diferente de execução automática. A FloFi também tem uma carteira de automação, que pode repetir uma ação bem restrita dentro de limites que o dono autorizou antes. É um recurso à parte, desligado por padrão, e os Guardians não o usam.'),
      ] },
      { id: 'limits', title: 'O que ter em mente', blocks: [
        p('Um Guardian verifica em intervalos, então um mercado rápido pode se mover entre duas verificações. Ele reduz a chance de surpresa, mas não impede uma liquidação. Quando a FloFi não consegue ler um número, ele fica como desconhecido: nenhum alerta é enviado, e nenhum é encerrado.'),
        p('Cada Guardian acompanha até 10 posições ou ativos. Só a Aave tem fator de saúde; os outros protocolos usam as próprias medidas de risco. O resgate de recompensas de protocolos não é suportado, e algumas pools podem ser acompanhadas, mas não alteradas pela FloFi. A página Automações mostra o que está disponível para a sua carteira.'),
      ] },
    ],
  },
};

export const NEWS: readonly NewsEntry[] = Object.freeze([MEET_GUARDIANS, BUILDING_FLOFI]);
export const newsArticle = (slug: string): NewsEntry | undefined => NEWS.find(entry => entry.slug === slug);
/** "December 21, 2026" / "21 de dezembro de 2026", read from the ISO date in UTC (the same on the server and in every browser). */
export function newsDate(date: string, language: SiteLanguage): string {
  return new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}
