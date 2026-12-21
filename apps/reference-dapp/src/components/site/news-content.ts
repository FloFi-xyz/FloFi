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
  readonly sources: readonly { readonly href: string; readonly label: Readonly<Record<SiteLanguage, string>> }[];
} & Readonly<Record<SiteLanguage, NewsArticle>>;

const p = (text: string): NewsBlock => ({ kind: 'p', text });
const list = (...items: string[]): NewsBlock => ({ kind: 'list', items });

const BUILDING_FLOFI: NewsEntry = {
  slug: 'building-flofi-on-solana',
  date: '2026-12-21',
  author: 'FloFi Team',
  sources: [
    { href: 'https://github.com/FloFi-xyz/FloFi', label: { EN: 'FloFi source code (GitHub)', PT: 'Código-fonte da FloFi (GitHub)' } },
    { href: 'https://www.coingecko.com/en/api', label: { EN: 'CoinGecko API', PT: 'API da CoinGecko' } },
    { href: 'https://developers.jup.ag/docs/swap/build', label: { EN: 'Jupiter Swap API: build a swap transaction', PT: 'API de Swap da Jupiter: montar uma transação' } },
    { href: 'https://developers.jup.ag/docs/tokens/token-information', label: { EN: 'Jupiter Tokens API: token information', PT: 'API de Tokens da Jupiter: informações de token' } },
    { href: 'https://github.com/wallet-standard/wallet-standard', label: { EN: 'Wallet Standard', PT: 'Wallet Standard' } },
    { href: 'https://solana.com/', label: { EN: 'Solana', PT: 'Solana' } },
  ],
  EN: {
    category: 'Engineering',
    title: 'Building FloFi: From Solana Market Intelligence to On-Chain Execution',
    description: 'How FloFi turns a question about a Solana token into a reviewed, wallet-signed transaction: CoinGecko market data, verified mints, an AI that only proposes, and deterministic execution through Jupiter.',
    sections: [
      { id: 'problem', title: 'The problem we set out to solve', blocks: [
        p('Doing something simple in DeFi still takes a lot of tabs. You look a token up on one site, check its pools on another, copy a mint address into a swap interface, guess a slippage value, and then sign a transaction your wallet describes in terms you cannot easily check. Each hop is a chance to pick the wrong token, act on a stale price or approve something you did not mean to.'),
        p('FloFi is our attempt to keep that whole path in one place without hiding any of it. You describe what you want in plain language. FloFi researches the token with you, turns the request into a structured workflow you can see and edit, simulates it, shows you a review that expires, and asks your wallet to sign the exact transaction that was reviewed. Nothing moves without that signature.'),
      ] },
      { id: 'solana', title: 'Why Solana', blocks: [
        p('Solana is where a large share of the long tail of tokens lives, and where people most often need to research a token before they trade it. It also fits the way we wanted to build execution:'),
        list('An SPL token is identified by its mint address, and the mint account on chain says which token program owns it and how many decimals it has. That gives us something exact to verify instead of a ticker.',
          'Jupiter gives one routing API across Solana liquidity, so a swap proposal can be built and simulated against real routes instead of a price estimate.',
          'The Wallet Standard lets the app talk to any compliant wallet with the same small interface, and lets us ask for a signature without ever asking the wallet to send on our behalf.',
          'Simulation is a first-class RPC call, so every swap can be simulated as the exact message the wallet will be asked to sign.'),
        p('FloFi also runs on Ethereum, Base, Arbitrum One and Robinhood Chain, but the market intelligence work described here started on Solana.'),
      ] },
      { id: 'coingecko', title: 'How CoinGecko market intelligence fits in', blocks: [
        p('CoinGecko is our source for market context. The API key stays on the server (Demo and Pro plans are both supported, chosen by configuration), and the browser only ever receives values the server has validated.'),
        p('We use two families of endpoints. The core API gives the market cards on the home screen (`/simple/price` for BTC, ETH and SOL, global market data and the Fear and Greed index) and the token preview inside the asset selector (`/coins/{platform}/contract/{address}` and a one-day `market_chart`). The onchain API, backed by GeckoTerminal data, powers token research on Solana: trending and new pools, pool search, token info and top pools, OHLCV and recent trades, and token prices by network. On plans that include them, we also use the pool megafilter, top holders and token-level OHLCV and trades.'),
        p('Inside the conversation, the assistant has three read-only tools built on these endpoints: discover Solana tokens (trending, new, search or a screen), research one token by its exact mint, and compare two to four mints side by side. Research reads market data, info, pools, holders, candles and trades in parallel, and each section can fail on its own and say so. Nothing is substituted, scored or recommended.'),
        p('One rule shaped the whole integration: market data is reference data, not a quote. A price shown in the chat never becomes an amount in a transaction. The figures that reach a review come only from the protocol that will execute it, at the moment of simulation.'),
      ] },
      { id: 'identity', title: 'Token discovery and verified mints', blocks: [
        p('The most dangerous word in a DeFi chat is a ticker. Two tokens can share a symbol, and a lookalike can borrow a well-known name. FloFi therefore never resolves a token by symbol outside the conversation it came from.'),
        list('When research or discovery surfaces a token, the conversation keeps its exact network and mint. A later "swap 10 USDC into it" refers to that mint, and if several tokens in the conversation share a symbol, FloFi asks which one you mean.',
          'The asset selector reads Jupiter\'s verified token list. Records that are not verified or are flagged as suspicious are left out, and records without usable metadata are excluded and counted, never filled in.',
          'For every mint it shows, the assistant reads the mint account on chain in one batched `getMultipleAccounts` call to learn its token program. A Token-2022 mint is shown as research-only, because our Solana swap path supports the classic SPL Token program.',
          'Before any route is used for a mint that is not on FloFi\'s pinned list, the compiler reads it from the chain: it must exist, be an initialized 82-byte mint owned by the classic SPL Token program, and have exactly the decimals the workflow expects.'),
        p('Names and symbols from any provider are treated as untrusted text and sanitized before they reach the model or the screen.'),
      ] },
      { id: 'workflows', title: 'From a sentence to a structured workflow', blocks: [
        p('The assistant is built around a language model with native tool calling. FloFi can run it on OpenAI or Anthropic models, translating the same request for each provider. The model owns the reasoning: it decides when to research, when to ask a question and when to propose a change.'),
        p('What it cannot do is author anything that executes. To change a workflow it calls tools such as `propose_workflow_steps` (up to eight steps), `change_workflow_step` or `plan_workflow_for_goal`. Their arguments are treated as untrusted input. A deterministic engine validates them against FloFi\'s action registry, which lists exactly which protocol, network and action combinations are supported, and only then writes the change. The result is a versioned workflow with a canonical hash, shown as cards on a canvas and in the chat, that you can edit, save or discard.'),
        p('In our own engineering rules this is one line: AI can propose only. The model never writes a command, calldata, a quote, a balance or a signature.'),
      ] },
      { id: 'execution', title: 'AI reasoning, deterministic execution and Jupiter', blocks: [
        p('Once a workflow exists, the AI is out of the execution path. For a Solana swap, FloFi\'s compiler asks Jupiter\'s Swap API (`/swap/v2/build`) for a transaction with the exact input mint, output mint, amount, wallet and slippage of the workflow. It then checks what came back: the mints, the slippage and the minimum output must match the request, and the minimum must respect the slippage bound.'),
        p('The compiler assembles the exact versioned message, with address lookup tables verified on chain, and simulates it over RPC. The review you see is built from that simulation: what you send, the minimum you receive, the fees, and how long the review stays valid. Slippage is explicit, from 1 to 500 basis points, with a default of 100. A review expires, and an expired review cannot be authorized; you simulate again and see the new values.'),
        p('This split is deliberate. Language models are good at understanding intent and explaining trade-offs. They are not a place to compute an amount you are about to sign. Keeping the two apart means a confusing answer from the assistant can waste your time, but it cannot change what your wallet is asked to sign.'),
      ] },
      { id: 'wallet', title: 'Wallet authorization and non-custodial execution', blocks: [
        p('FloFi never holds your keys. On Solana it uses a minimal Wallet Standard client that asks the wallet to sign one exact transaction and never uses sign-and-send. The signed bytes are checked against the review before anything is broadcast.'),
        p('No server holds a key, a seed phrase or a signature path. When a signed transaction is relayed, the server verifies that the bytes and signature match what was reviewed and relays them once, on your explicit submit. Background workers cannot send transactions. Delegated signing for automations is designed with owner-signed limits, and it is blocked in production.'),
        p('The same principle applies to FloFi\'s optional private mode, built on Cloak\'s privacy pools: every private operation is authorized individually in your wallet, and an outcome that cannot be confirmed is reconciled from the chain, never retried automatically.'),
      ] },
      { id: 'stack', title: 'Why this stack', blocks: [
        list('Next.js 16 and React 19 for the web app, so the chat, the canvas and the public site share one codebase and server-side code can keep provider keys away from the browser.',
          'TypeScript across a pnpm monorepo: the action registry, workflow contracts, compiler, executor and reconciler are separate packages with their own tests.',
          '`@solana/kit` for Solana RPC and transaction encoding, which lets us build, inspect and simulate exact messages.',
          'PostgreSQL for shared state between the API and the background worker, so a workflow, its review and its reconciliation survive a restart.',
          'Vercel for the web app, Railway for the API and worker, and CircleCI as the only authority that certifies a revision.',
          'Vitest for unit and contract tests, and Playwright for browser journeys that run against closed replay and loopback servers, so no test touches a real wallet or mainnet.'),
      ] },
      { id: 'lessons', title: 'What we learned building it', blocks: [
        list('Market data and executable data must never mix. Every module that reads CoinGecko carries the same rule: it informs, and nothing that quotes, simulates, reviews or signs reads it.',
          'Rate limits are a design constraint, not an error case. Reads are cached and shared between concurrent callers, counted by their worst-case number of upstream requests, and paused for a while after a 429. A stale answer is labeled as stale; nothing is synthesized.',
          'Identity beats convenience. Resolving by exact mint and asking when a symbol is ambiguous costs a question now and then, and removes a whole class of mistakes.',
          'Fail closed, and say so where the person is looking. A refusal that is technically correct but drawn outside the visible area feels like a broken button. We now show every refusal next to the action it answers, with what to do next.',
          'Treat everything that comes from outside as data: token names, API responses and model output alike.'),
      ] },
      { id: 'vision', title: 'Where we are going', blocks: [
        p('We want DeFi to feel like a conversation with a careful assistant: you ask, it researches, it proposes, you review, and your wallet signs. The parts that should be flexible, understanding what you mean and explaining what will happen, use AI. The parts that must be exact, which token, which amount, which transaction, stay deterministic and verifiable.'),
        p('FloFi is in public beta on mainnet. If you try it, start small, read every review, and tell us where it confused you. The source code is public, and we would rather be checked than trusted.'),
      ] },
    ],
  },
  PT: {
    category: 'Engenharia',
    title: 'Construindo a FloFi: da inteligência de mercado na Solana à execução on-chain',
    description: 'Como a FloFi transforma uma pergunta sobre um token da Solana em uma transação revisada e assinada na carteira: dados de mercado da CoinGecko, mints verificados, uma IA que só propõe e execução determinística pela Jupiter.',
    sections: [
      { id: 'problem', title: 'O problema que queríamos resolver', blocks: [
        p('Fazer algo simples em DeFi ainda exige muitas abas. Você pesquisa um token em um site, confere os pools em outro, copia o endereço do mint para uma interface de swap, chuta um valor de slippage e assina uma transação que a carteira descreve em termos difíceis de conferir. Cada passo é uma chance de escolher o token errado, agir sobre um preço velho ou aprovar algo que você não queria.'),
        p('A FloFi é a nossa tentativa de manter esse caminho inteiro em um só lugar, sem esconder nada. Você descreve o que quer em linguagem natural. A FloFi pesquisa o token com você, transforma o pedido em um fluxo estruturado que você vê e edita, simula, mostra uma revisão que expira e pede à sua carteira que assine exatamente a transação revisada. Nada se move sem essa assinatura.'),
      ] },
      { id: 'solana', title: 'Por que Solana', blocks: [
        p('A Solana concentra boa parte da cauda longa de tokens, e é onde as pessoas mais precisam pesquisar um token antes de negociar. Ela também combina com o jeito como queríamos construir a execução:'),
        list('Um token SPL é identificado pelo endereço do mint, e a conta do mint on-chain diz qual programa de token é o dono e quantas casas decimais ele tem. Isso nos dá algo exato para verificar, em vez de um ticker.',
          'A Jupiter oferece uma API de roteamento sobre a liquidez da Solana, então uma proposta de swap é montada e simulada contra rotas reais, não contra uma estimativa de preço.',
          'O Wallet Standard permite falar com qualquer carteira compatível pela mesma interface pequena, e pedir uma assinatura sem nunca pedir que a carteira envie por nós.',
          'Simulação é uma chamada de RPC de primeira classe, então cada swap é simulado exatamente como a mensagem que a carteira vai assinar.'),
        p('A FloFi também funciona em Ethereum, Base, Arbitrum One e Robinhood Chain, mas o trabalho de inteligência de mercado descrito aqui começou na Solana.'),
      ] },
      { id: 'coingecko', title: 'Onde entra a inteligência de mercado da CoinGecko', blocks: [
        p('A CoinGecko é a nossa fonte de contexto de mercado. A chave da API fica no servidor (os planos Demo e Pro são suportados, escolhidos por configuração), e o navegador só recebe valores que o servidor validou.'),
        p('Usamos duas famílias de endpoints. A API principal alimenta os cards de mercado da tela inicial (`/simple/price` para BTC, ETH e SOL, dados globais de mercado e o índice de Medo e Ganância) e a prévia do token no seletor de ativos (`/coins/{platform}/contract/{address}` e um `market_chart` de um dia). A API onchain, com dados da GeckoTerminal, sustenta a pesquisa de tokens na Solana: pools em alta e novos, busca de pools, informações e principais pools de um token, OHLCV e negociações recentes, e preços de token por rede. Nos planos que incluem, usamos também o megafilter de pools, os maiores holders e OHLCV e negociações por token.'),
        p('Na conversa, o assistente tem três ferramentas somente de leitura construídas sobre esses endpoints: descobrir tokens da Solana (em alta, novos, busca ou filtro), pesquisar um token pelo mint exato e comparar de dois a quatro mints lado a lado. A pesquisa lê dados de mercado, informações, pools, holders, candles e negociações em paralelo, e cada seção pode falhar sozinha e dizer isso. Nada é substituído, pontuado ou recomendado.'),
        p('Uma regra moldou toda a integração: dado de mercado é referência, não cotação. Um preço mostrado no chat nunca vira um valor de transação. Os números que chegam a uma revisão vêm apenas do protocolo que vai executá-la, no momento da simulação.'),
      ] },
      { id: 'identity', title: 'Descoberta de tokens e mints verificados', blocks: [
        p('A palavra mais perigosa em um chat de DeFi é um ticker. Dois tokens podem ter o mesmo símbolo, e uma imitação pode usar um nome conhecido. Por isso a FloFi nunca resolve um token por símbolo fora da conversa de onde ele veio.'),
        list('Quando a pesquisa ou a descoberta mostra um token, a conversa guarda a rede e o mint exatos. Um "troque 10 USDC por ele" depois se refere a esse mint e, se vários tokens da conversa têm o mesmo símbolo, a FloFi pergunta qual você quer.',
          'O seletor de ativos lê a lista de tokens verificados da Jupiter. Registros não verificados ou marcados como suspeitos ficam de fora, e registros sem metadados utilizáveis são excluídos e contados, nunca preenchidos.',
          'Para cada mint que mostra, o assistente lê a conta do mint on-chain em uma única chamada `getMultipleAccounts` para saber o programa de token. Um mint Token-2022 aparece só para pesquisa, porque o nosso caminho de swap na Solana suporta o programa SPL Token clássico.',
          'Antes de usar qualquer rota para um mint fora da lista fixa da FloFi, o compilador lê o mint na rede: ele precisa existir, ser um mint inicializado de 82 bytes do programa SPL Token clássico e ter exatamente as casas decimais que o fluxo espera.'),
        p('Nomes e símbolos de qualquer provedor são tratados como texto não confiável e higienizados antes de chegar ao modelo ou à tela.'),
      ] },
      { id: 'workflows', title: 'De uma frase a um fluxo estruturado', blocks: [
        p('O assistente é construído sobre um modelo de linguagem com chamada nativa de ferramentas. A FloFi pode rodá-lo com modelos da OpenAI ou da Anthropic, traduzindo o mesmo pedido para cada provedor. O modelo conduz o raciocínio: decide quando pesquisar, quando perguntar e quando propor uma mudança.'),
        p('O que ele não pode é escrever algo que execute. Para mudar um fluxo, ele chama ferramentas como `propose_workflow_steps` (até oito etapas), `change_workflow_step` ou `plan_workflow_for_goal`. Os argumentos são tratados como entrada não confiável. Um motor determinístico os valida contra o registro de ações da FloFi, que lista exatamente quais combinações de protocolo, rede e ação são suportadas, e só então grava a mudança. O resultado é um fluxo versionado com hash canônico, mostrado como cards no canvas e no chat, que você pode editar, salvar ou descartar.'),
        p('Nas nossas regras de engenharia isso cabe em uma linha: a IA só propõe. O modelo nunca escreve um comando, calldata, uma cotação, um saldo ou uma assinatura.'),
      ] },
      { id: 'execution', title: 'Raciocínio da IA, execução determinística e Jupiter', blocks: [
        p('Depois que o fluxo existe, a IA sai do caminho da execução. Para um swap na Solana, o compilador da FloFi pede à API de Swap da Jupiter (`/swap/v2/build`) uma transação com o mint de entrada, o mint de saída, o valor, a carteira e o slippage exatos do fluxo. Depois confere o que voltou: os mints, o slippage e o mínimo recebido precisam bater com o pedido, e o mínimo precisa respeitar o limite de slippage.'),
        p('O compilador monta a mensagem versionada exata, com as tabelas de endereços verificadas on-chain, e a simula por RPC. A revisão que você vê vem dessa simulação: o que você envia, o mínimo que recebe, as taxas e por quanto tempo a revisão vale. O slippage é explícito, de 1 a 500 pontos-base, com padrão de 100. A revisão expira, e uma revisão expirada não pode ser autorizada; você simula de novo e vê os novos valores.'),
        p('Essa divisão é proposital. Modelos de linguagem são bons para entender intenção e explicar escolhas. Não são o lugar para calcular um valor que você vai assinar. Mantendo os dois separados, uma resposta confusa do assistente pode tomar o seu tempo, mas não muda o que a sua carteira assina.'),
      ] },
      { id: 'wallet', title: 'Autorização na carteira e execução sem custódia', blocks: [
        p('A FloFi nunca guarda as suas chaves. Na Solana, ela usa um cliente Wallet Standard mínimo que pede à carteira para assinar uma transação exata e nunca usa assinar-e-enviar. Os bytes assinados são conferidos contra a revisão antes de qualquer envio.'),
        p('Nenhum servidor guarda chave, frase-semente ou caminho de assinatura. Quando uma transação assinada é retransmitida, o servidor confere se os bytes e a assinatura batem com o que foi revisado e a retransmite uma vez, no seu envio explícito. Workers em segundo plano não enviam transações. A assinatura delegada para automações foi desenhada com limites assinados pelo dono, e está bloqueada em produção.'),
        p('O mesmo princípio vale para o modo privado opcional da FloFi, construído sobre os pools de privacidade do Cloak: cada operação privada é autorizada individualmente na sua carteira, e um resultado que não pode ser confirmado é reconciliado pela rede, nunca repetido automaticamente.'),
      ] },
      { id: 'stack', title: 'Por que esta stack', blocks: [
        list('Next.js 16 e React 19 no app web, para que o chat, o canvas e o site público dividam uma base de código e o código de servidor mantenha as chaves dos provedores longe do navegador.',
          'TypeScript em um monorepo pnpm: o registro de ações, os contratos de fluxo, o compilador, o executor e o reconciliador são pacotes separados, com testes próprios.',
          '`@solana/kit` para RPC e codificação de transações na Solana, o que nos permite montar, inspecionar e simular mensagens exatas.',
          'PostgreSQL para o estado compartilhado entre a API e o worker, para que um fluxo, a sua revisão e a sua reconciliação sobrevivam a um reinício.',
          'Vercel para o app web, Railway para a API e o worker, e CircleCI como a única autoridade que certifica uma revisão do código.',
          'Vitest para testes unitários e de contrato, e Playwright para jornadas no navegador que rodam contra replay fechado e servidores locais, para que nenhum teste toque uma carteira real ou a mainnet.'),
      ] },
      { id: 'lessons', title: 'O que aprendemos construindo', blocks: [
        list('Dado de mercado e dado executável nunca se misturam. Todo módulo que lê a CoinGecko carrega a mesma regra: ele informa, e nenhuma etapa de cotação, simulação, revisão ou assinatura lê esses dados.',
          'Limite de requisições é restrição de projeto, não caso de erro. As leituras ficam em cache e são compartilhadas entre chamadas simultâneas, contadas pelo pior caso de requisições ao provedor e pausadas por um tempo depois de um 429. Uma resposta antiga é marcada como antiga; nada é inventado.',
          'Identidade vale mais que conveniência. Resolver pelo mint exato e perguntar quando o símbolo é ambíguo custa uma pergunta de vez em quando, e elimina toda uma classe de erros.',
          'Falhe fechado, e diga isso onde a pessoa está olhando. Uma recusa tecnicamente correta, mas desenhada fora da área visível, parece um botão quebrado. Hoje mostramos cada recusa ao lado da ação que ela responde, com o que fazer em seguida.',
          'Trate tudo o que vem de fora como dado: nomes de token, respostas de API e saídas do modelo, igualmente.'),
      ] },
      { id: 'vision', title: 'Para onde vamos', blocks: [
        p('Queremos que DeFi pareça uma conversa com um assistente cuidadoso: você pergunta, ele pesquisa, ele propõe, você revisa e a sua carteira assina. As partes que devem ser flexíveis, entender o que você quer e explicar o que vai acontecer, usam IA. As partes que precisam ser exatas, qual token, qual valor, qual transação, continuam determinísticas e verificáveis.'),
        p('A FloFi está em beta público na mainnet. Se você testar, comece pequeno, leia cada revisão e conte onde a FloFi confundiu você. O código-fonte é público, e preferimos ser conferidos a pedir confiança.'),
      ] },
    ],
  },
};

export const NEWS: readonly NewsEntry[] = Object.freeze([BUILDING_FLOFI]);
export const newsArticle = (slug: string): NewsEntry | undefined => NEWS.find(entry => entry.slug === slug);
/** "December 21, 2026" / "21 de dezembro de 2026", read from the ISO date in UTC (the same on the server and in every browser). */
export function newsDate(date: string, language: SiteLanguage): string {
  return new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}
