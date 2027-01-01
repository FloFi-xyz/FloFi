// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SITE-001: the approved site's copy (Claude Artifact "FloFi — site aprovado", version 1793715580-4561): Início / Home,
 * Como funciona / How it works, Para desenvolvedores / For developers and the Docs home, in Portuguese and English, as the boards state it.
 * Portuguese presents bridging as "Levar para outra rede"; technical identifiers (Bridge) stay unchanged inside the product.
 * Statuses ("Beta", "Em teste", "Em breve") are the approved, conservative labels; no metric or capability is added here.
 * BUILD-FLOFI-LAUNCH-001: Início / Home, Perguntas frequentes / FAQ and the footer line come from the team-approved launch landing (Claude Artifact
 * "FloFi — opção hero digitando", https://claude.ai/artifact/HU6GgvFM1zi7uztf3ac2FM, version 1793885744-1380), word for word in both languages.
 * That landing writes "a FloFi" in Portuguese; the other pages keep their approved wording.
 */
import type { SiteLanguage } from './site-language';

/**
 * `value` where this build offers Avalanche (`NEXT_PUBLIC_FLOFI_AVALANCHE=on`, the switch of `network-offer.ts` in workflow-contracts, read here so the public pages do not load the registries): the site
 * names the network from the release that turns it on, and never before.
 */
export const onAvalanche = <T>(...value: readonly T[]): readonly T[] => process.env.NEXT_PUBLIC_FLOFI_AVALANCHE === 'on' ? value : [];

export const SITE_LINKS = {
  x: 'https://x.com/FloFi_xyz',
  discord: 'https://discord.gg/36rEhdUa',
  linkedin: 'https://www.linkedin.com/company/flofixyz/home/',
  telegram: 'https://t.me/FloFiAppBot',
} as const;

const PT = {
  lang: 'pt-BR',
  skip: 'Ir para o conteúdo',
  header: { home: 'FloFi, início', nav: 'Navegação principal', how: 'Como funciona', docs: 'Docs', news: 'Notícias', developers: 'Para desenvolvedores', preferences: 'Preferências',
    language: 'Idioma', portuguese: 'Português', english: 'English', open: 'Entrar' },
  footer: { nav: 'Navegação do rodapé', tagline: 'Seu caminho em DeFi, com clareza e controle.', faq: 'Perguntas frequentes', legal: '© 2026 FloFi · DeFi envolve riscos. Simulação não garante preço nem resultado. Revise antes de assinar.',
    on: (network: string) => `FloFi no ${network}` },
  home: {
    title: 'FloFi — DeFi do jeito que você fala',
    description: 'Diga à FloFi o que você quer fazer. Você revisa e assina com a sua carteira.',
    heroLead: 'Diga à FloFi:', heroWant: 'quero',
    heroLabel: 'Diga à FloFi: quero trocar, mudar de rede, depositar, adicionar liquidez ou transferir.',
    heroVerbs: ['trocar', 'mudar de rede', 'depositar', 'adicionar liquidez', 'transferir'],
    heroSentences: ['Quero trocar 50 USDC por ETH na Base.', 'Quero levar meu USDC da Base para a Solana.', 'Quero depositar meu USDC na Aave.',
      'Quero adicionar liquidez SOL/USDC na Orca.', 'Quero transferir 20 USDC para outra carteira.'],
    heroBody: 'Você revisa e assina com a sua carteira.',
    tryIt: 'Experimentar', tryLabel: 'Experimentar no app',
    heroNote: 'Beta público na mainnet. Comece com pouco.',
    painTitle: ['DeFi ainda', 'dá', 'trabalho.'],
    pain: ['Um app para cada passo.', 'Uma rede errada e tudo trava.', 'Pouca clareza no que você assina.'],
    chaos: { approve: 'Aprovar USDC', buyGas: 'Comprar gás', wrongNetwork: 'Rede errada', pending: 'Pendente…', confirm: 'Confirme na carteira' },
    planTitle: ['Uma frase', 'vira um', 'plano.'],
    planBody: 'Cada passo à vista.',
    planSay: 'Você diz', planPrompt: 'Quero levar meu USDC para a Arbitrum e depositar na Aave.',
    planBuild: 'A FloFi monta e simula', planSteps: [['Levar USDC para a Arbitrum', 'Base → Arbitrum'], ['Depositar USDC na Aave', 'Arbitrum']],
    planSimulated: 'Simulado. Confira valores e taxas.', planSign: 'Você assina', planSignButton: 'Assinar na carteira',
    todayTitle: 'O que dá para pedir hoje.',
    asks: ['Trocar', 'Mudar de rede', 'Depositar na Aave', 'Adicionar liquidez', 'Transferir'],
    askLabel: (ask: string) => `Experimentar: ${ask}`,
    soonAsk: 'Comprar toda sexta', soon: 'Em breve',
    networksLabel: `Em ${6 + onAvalanche('').length} redes`, receiveOnly: 'só recebe BTC nativo', bitcoinSends: 'envia e recebe BTC nativo', channelsLabel: 'No app, no chat e na sua IA',
    channels: [['App FloFi', 'Beta'], ['Claude e ChatGPT', 'Beta'], ['Telegram', 'Conforme acesso'], ['API e SDK', 'Acesso limitado']],
    safetyTitle: ['A decisão é', 'sempre', 'sua.'],
    safety: ['Suas chaves ficam com você.', 'Rede, saldo e permissões conferidos antes.', 'Cada passo acompanhado até o fim.'],
    wallet: { label: 'SUA CARTEIRA', title: 'Assinar pedido da FloFi?', action: 'Ação', actionValue: 'Depositar USDC na Aave', signer: 'Quem assina',
      signerValue: 'Só você', reject: 'Recusar', approve: 'Aprovar' },
    faqTitle: 'Perguntas frequentes.', faqAll: 'Ver todas',
    finalTitle: 'O que você quer fazer primeiro?',
  },
  faq: {
    title: 'Perguntas frequentes · FloFi',
    description: 'O que você precisa saber antes de começar.',
    heading: 'Perguntas frequentes.', lead: 'O que você precisa saber antes de começar.',
    groups: [
      { title: 'Sobre a FloFi', items: [
        ['what', 'O que é a FloFi?', 'Um jeito de usar DeFi falando. Você diz o que quer fazer com as suas criptos, a FloFi monta os passos entre apps e redes, simula, e você revisa e assina com a sua carteira.'],
        ['who', 'Para quem é a FloFi?', 'Para quem já usa DeFi e quer gastar menos tempo pulando entre apps, redes e telas. Ajuda saber o que você quer fazer; a FloFi cuida do caminho.'],
        ['cost', 'Quanto custa?', 'Você paga as taxas da rede (gás) e, quando aplicável, as do protocolo ou provedor. A taxa da FloFi é de 0,80% do valor elegível que você coloca, e só vale nas operações em que a cobrança está disponível. Ela entra na própria transação da operação: sai do valor de uma troca ou de um depósito, ou é somada a uma transferência para que o destinatário receba o valor exato. Quando há taxa da FloFi, a revisão mostra o valor antes de você autorizar.'],
      ] },
      { title: 'Segurança', items: [
        ['custody', 'A FloFi guarda minhas chaves ou meu dinheiro?', 'Não. Suas chaves e seus fundos ficam na sua carteira. Toda transação passa por ela.'],
        ['signature', 'A FloFi movimenta meus fundos sem a minha assinatura?', 'Não. Nada acontece sem a sua assinatura, na sua carteira. A IA só sugere os passos.'],
        ['review', 'O que eu vejo antes de assinar?', 'Cada passo, os apps e redes usados, valores, limites, permissões e taxas. Se você mudar algo, a FloFi simula de novo.'],
        ['simulation', 'A simulação garante o resultado?', 'Não. Ela mostra o que deve acontecer com os dados do momento. Preço e resultado podem mudar até a transação entrar na rede.'],
      ] },
      { title: 'Como usar', items: [
        ['networks', 'Quais redes a FloFi usa?', `Ethereum, Base, Arbitrum, Robinhood Chain e Solana. E Bitcoin como destino: você recebe BTC nativo a partir delas.${onAvalanche(' Na Avalanche: trocas, transferências, Aave e USDC recebido das outras redes.').join('')}`],
        ['today', 'O que dá para pedir hoje?', 'Trocar, mudar de rede (inclusive entre EVM e Solana), transferir, depositar USDC na Aave e adicionar liquidez na Uniswap ou na Orca. Dá para juntar mais de um passo no mesmo pedido.'],
        ['wallet', 'Preciso de carteira?', 'Para explorar, não. Para assinar, use sua conta FloFi ou uma carteira EVM ou Solana.'],
        ['stuck', 'E se algo travar no meio?', 'Você vê o status de cada passo. Os passos já concluídos ficam concluídos, e você retoma de onde parou.'],
        ['assistants', 'Posso usar pelo ChatGPT ou pelo Claude?', 'Sim, em teste. Você pede no chat de IA que já usa, e a assinatura continua na sua carteira.'],
      ] },
      { title: 'Para desenvolvedores', items: [
        ['api', 'Existe API?', 'Sim, em teste, com chaves de teste. Seu app monta a estratégia e o usuário revisa e assina na FloFi.'],
      ] },
    ],
    moreTitle: 'Não achou sua pergunta?', moreBody: 'Fale com o time no Discord.', discord: 'Abrir o Discord',
  },
  how: {
    title: 'Como o FloFi funciona · FloFi',
    description: 'Do que você quer fazer até o resultado, em cinco passos.',
    heroTitle: 'Como o FloFi funciona.',
    heroBody: 'Do que você quer fazer até o resultado, em cinco passos.',
    steps: [
      ['Entre ou conecte uma carteira', 'Use sua conta FloFi ou uma carteira EVM ou Solana. Para explorar, nem precisa de conta.'],
      ['Diga o que quer', 'Escreva em uma frase ou monte os passos em cards no construtor visual.'],
      ['Revise', 'O FloFi simula e mostra ativos, valores, limites, permissões e taxas antes de tudo.'],
      ['Assine na sua carteira', 'Cada transação passa pela sua carteira. Sem a sua assinatura, nada acontece.'],
      ['Acompanhe', 'Veja cada passo, retome se algo travar e confira o resultado.'],
    ],
    todayTitle: 'O que dá para fazer hoje.',
    todayBody: `Leve ativos de uma rede para outra entre as 5 redes, inclusive entre EVM e Solana, e receba BTC nativo no Bitcoin${onAvalanche(' ou USDC na Avalanche').join('')}.`,
    tableHead: ['Rede', 'Trocar', 'Levar para outra rede', 'Transferir', 'Emprestar (USDC)', 'Liquidez'],
    tableRows: [
      ['Ethereum', 'Uniswap', 'Sim', 'Sim', 'Aave', 'Uniswap'],
      ['Base', 'Uniswap', 'Sim', 'Sim', 'Aave', 'Uniswap'],
      ['Arbitrum', 'Uniswap', 'Sim', 'Sim', 'Aave', 'Uniswap'],
      ['Robinhood Chain', 'Uniswap, com ações tokenizadas', 'Sim', 'Sim', '—', 'Uniswap'],
      ...onAvalanche(['Avalanche', 'Uniswap', 'Só receber USDC', 'Sim', 'Aave', '—']),
      ['Solana', 'Jupiter', 'Sim', 'SOL e tokens SPL', '—', 'Orca (SOL/USDC)'],
      ['Bitcoin', '—', 'Só receber BTC nativo', '—', '—', '—'],
    ],
    splitTitle: 'A IA sugere. Você decide.',
    flofiDoes: 'O FloFi faz', flofiItems: ['Entende o que você quer', 'Monta e simula os passos', 'Pergunta o que faltar'],
    youDo: 'Só você faz', youItems: ['Aprova o plano', 'Assina na carteira', 'Guarda as chaves'],
    finalTitle: 'Experimente agora.',
  },
  developers: {
    title: 'Para desenvolvedores · FloFi',
    description: 'Conheça as operações DeFi da FloFi e integre descoberta de capacidades, estratégias e aprovações em sandbox ao seu produto.',
    heroTitle: 'Coloque DeFi no seu produto.',
    heroBody: 'FloFi for Developers conecta dApps, carteiras, fintechs, protocolos e agentes de IA ao motor de workflows da FloFi. Seu produto transforma a intenção do usuário em um fluxo que ele pode simular, revisar e autorizar com a própria carteira.',
    readDocs: 'Ler o guia da API', talk: 'Solicitar acesso sandbox',
    terminalTitle: 'API v1 · Descoberta e sandbox',
    productTitle: 'O que a FloFi suporta',
    product: [
      ['Redes e operações', `Base, Arbitrum One, Ethereum, Solana e Robinhood Chain. Swaps e transferências com ativos compatíveis, bridges em rotas registradas, lending Aave V3 em Base, Arbitrum One e Ethereum, e liquidez em pools Uniswap V3 e Orca compatíveis.${onAvalanche('').length ? ' Na Avalanche C-Chain: transferências, swaps, lending Aave V3 e USDC recebido por bridge.' : ' Avalanche C-Chain está implementada e ainda não foi ativada.'}`, '/docs/supported-networks'],
      ['Workflows e acompanhamento', 'Combine etapas compatíveis no app e acompanhe o progresso, o histórico e as evidências de reconciliação. A consulta de posições DeFi cobre carteiras verificadas e protocolos registrados. Automações e Guardians avisam e preparam propostas, e o usuário autoriza cada uma.', '/docs/execution-verification'],
      ['Carteiras, confirmações e taxas', 'A FloFi pode agrupar etapas quando a rede, a carteira e as operações permitem. Outras rotas pedem confirmações em sequência ou assinaturas adicionais. A revisão mostra as estimativas ou os limites de taxa disponíveis. Pagar em tokens depende da rota, da carteira e do provedor.', '/docs/wallet-authorization'],
    ],
    getTitle: 'Escolha como integrar',
    get: [
      ['API para desenvolvedores', 'Consulte as capacidades do ambiente com uma chave sandbox emitida pelo operador. Use um ambiente local de engenharia para testar estratégias e aprovações.', '/docs/developer-api'],
      ['SDK TypeScript', 'Cliente de servidor para a API v1, com tipos, tentativas seguras e verificação de webhooks. Disponível no workspace do repositório.', '/docs/typescript-sdk'],
      ['Webhooks', 'Registre e remova endpoints para receber eventos assinados de aprovações e execuções compartilhadas. A entrega depende da configuração da implantação.', '/docs/typescript-sdk#webhooks'],
      ['MCP', 'ChatGPT e Claude podem usar conectores MCP com OAuth para descobrir, compor e visualizar estratégias elegíveis. Cada cliente usa só as ferramentas que o usuário permitiu.', '/docs/mcp-integrations'],
      ['FloFi Web', 'No beta público em mainnet, o usuário cria pelo chat ou pelo Canvas, simula, revisa, autoriza na própria carteira e acompanha o resultado das rotas habilitadas.', '/app'],
      ['Telegram', 'O bot oficial encaminha operações elegíveis para aprovação na FloFi. Prévias no chat e eventos de acompanhamento dependem da configuração e do consentimento aplicável.', '/docs/mcp-integrations#in-chat'],
    ],
    availabilityTitle: 'Disponibilidade hoje',
    availability: [
      ['API em sandbox', 'A implantação pública expõe a consulta de capacidades com uma chave sandbox emitida pelo operador. A API recusa estratégias de mainnet e chaves live. Teste estratégias e aprovações no sandbox local, com fundos de teste.'],
      ['Acesso live', 'Implementado, aguardando liberação. Chaves live, jornadas de mainnet pela API e a publicação do SDK em registro de pacotes ainda não estão abertas.'],
      ['MCP', 'Beta para Claude e ChatGPT, onde a implantação o habilita. O acesso a estratégias, aprovações e execuções é concedido por permissão.'],
      ['Carteira e assinatura', 'Uma chave de API identifica a integração. Ela não dá acesso a carteiras nem assina. Ler execuções exige o consentimento do usuário.'],
    ],
    flowTitle: 'Da intenção ao resultado',
    flow: [
      'Integre a API ou o SDK ao seu backend e mantenha a chave sandbox no servidor.',
      'Consulte as capacidades por ação e rede na implantação que você vai usar.',
      'Crie e valide uma estratégia quando o ambiente e o escopo da chave permitirem.',
      'Obtenha uma prévia somente leitura para as operações que permitem simulação.',
      'Solicite um link de aprovação quando a estratégia estiver habilitada para esse fluxo.',
      'O usuário abre a FloFi, comprova a carteira, simula de novo e revisa valores, permissões e taxas.',
      'O usuário autoriza e conclui as confirmações que sua carteira solicitar.',
      'Sua aplicação acompanha a aprovação. Status da execução e evidências exigem o consentimento do usuário.',
    ],
    flowEvidence: 'O exemplo local MOCKED chega até a revisão. A assinatura on-chain fica bloqueada nesse teste. A evidência de execução exige uma execução reconciliada e compartilhada.',
    finalTitle: 'Teste sua integração com a FloFi', contact: 'Falar com a FloFi no X',
  },
  docsHome: {
    title: 'Documentação · FloFi Docs',
    description: 'Tudo o que você precisa para transformar uma intenção em um fluxo que você pode montar, inspecionar e verificar.',
    eyebrow: 'Boas-vindas ao FloFi', heading: 'Documentação',
    lead: 'Tudo o que você precisa para transformar uma intenção em um fluxo que você pode montar, inspecionar e verificar.',
    heroTag: 'INTENÇÃO → EXECUÇÃO', heroTitle: 'Monte com clareza.', heroAccent: 'Execute com confiança.',
    heroBody: 'Do seu primeiro fluxo a uma experiência totalmente integrada. Suas decisões continuam explícitas, e cada passo pode ser inspecionado.',
    start: 'Começar', api: 'Conhecer a API',
    buildTitle: 'Comece a construir', buildBody: 'Um caminho curto entre uma ideia e uma decisão bem informada.',
    guides: [['your-first-workflow', 'Seu primeiro fluxo', 'Um passo a passo prático para montar, simular, revisar e verificar.'],
      ['chat-visual-builder', 'Chat e construtor visual', 'Duas interfaces. Um único fluxo canônico. Propostas claras.'],
      ['supported-networks', 'Redes suportadas', 'Veja os caminhos disponíveis e os limites exatos das evidências.']],
    lifecycleTitle: 'Um fluxo em que você confia, passo a passo.', lifecycleBody: 'Cada etapa tem um propósito. A autorização sempre fica com o dono.',
    lifecycle: [['chat-visual-builder', 'Montar', 'Deixe a intenção explícita.'], ['simulation', 'Simular', 'Confira antes de se comprometer.'],
      ['strategy-manifest', 'Revisar', 'Leia o Manifest exato.'], ['wallet-authorization', 'Autorizar', 'Sua carteira. Sua decisão.'],
      ['execution-verification', 'Verificar', 'Siga evidências, não suposições.']],
    integrateTitle: 'Sua experiência. O motor de fluxos do FloFi.', integrateBody: 'Integre intenções estruturadas e passagens explícitas para o dono no seu produto.',
    integrations: [['developer-api', '{ }', 'API para desenvolvedores', 'Descoberta de capacidades e sandbox local para testar estratégias e aprovações.'],
      ['typescript-sdk', 'TS', 'SDK TypeScript', 'Um cliente leve de workspace, com repetições seguras e webhooks verificados.'],
      ['mcp-integrations', 'MCP', 'Integrações MCP', 'Ferramentas estruturadas para clientes de agentes configurados. Sem autoridade financeira.']],
    boundaryTitle: 'Entenda os limites.',
    boundary: ['Implementação, disponibilidade na implantação e evidência de execução são coisas diferentes. Comece por ', 'Segurança', ' e ', 'Arquitetura', '.'],
    noResults: 'Nenhuma página encontrada.',
    breadcrumbs: 'Trilha de navegação', previous: '← Anterior', next: 'Próximo →', onThisPage: 'Nesta página',
  },
} as const;

/** The same shape as the Portuguese copy, with its literal texts widened to strings (tuples keep their length). */
type Widen<T> = T extends string ? string : T extends (...args: infer A) => infer R ? (...args: A) => R : T extends object ? { readonly [K in keyof T]: Widen<T[K]> } : T;
type Copy = Widen<typeof PT>;

const EN: Copy = {
  lang: 'en',
  skip: 'Skip to content',
  header: { home: 'FloFi, home', nav: 'Main navigation', how: 'How it works', docs: 'Docs', news: 'News', developers: 'For developers', preferences: 'Preferences',
    language: 'Language', portuguese: 'Português', english: 'English', open: 'Open' },
  footer: { nav: 'Footer navigation', tagline: 'Your path through DeFi, with clarity and control.', faq: 'FAQ', legal: '© 2026 FloFi · DeFi involves risk. Simulation does not guarantee price or outcome. Review before you sign.',
    on: (network: string) => `FloFi on ${network}` },
  home: {
    title: 'FloFi — DeFi the way you talk',
    description: 'Tell FloFi what you want to do. You review and sign with your own wallet.',
    heroLead: 'Tell FloFi:', heroWant: 'I want to',
    heroLabel: 'Tell FloFi: I want to swap, bridge, deposit, add liquidity or transfer.',
    heroVerbs: ['swap', 'bridge', 'deposit', 'add liquidity', 'transfer'],
    heroSentences: ['I want to swap 50 USDC for ETH on Base.', 'I want to move my USDC from Base to Solana.', 'I want to deposit my USDC on Aave.',
      'I want to add SOL/USDC liquidity on Orca.', 'I want to transfer 20 USDC to another wallet.'],
    heroBody: 'You review and sign with your own wallet.',
    tryIt: 'Try it', tryLabel: 'Try it in the app',
    heroNote: 'Public beta on mainnet. Start small.',
    painTitle: ['DeFi is still', 'hard', 'work.'],
    pain: ['One app for every step.', 'One wrong network and everything gets stuck.', 'Little clarity on what you sign.'],
    chaos: { approve: 'Approve USDC', buyGas: 'Buy gas', wrongNetwork: 'Wrong network', pending: 'Pending…', confirm: 'Confirm in wallet' },
    planTitle: ['One sentence', 'becomes a', 'plan.'],
    planBody: 'Every step in plain sight.',
    planSay: 'You say it', planPrompt: 'I want to move my USDC to Arbitrum and deposit it on Aave.',
    planBuild: 'FloFi builds and simulates', planSteps: [['Move USDC to Arbitrum', 'Base → Arbitrum'], ['Deposit USDC on Aave', 'Arbitrum']],
    planSimulated: 'Simulated. Check amounts and fees.', planSign: 'You sign', planSignButton: 'Sign in your wallet',
    todayTitle: 'What you can ask for today.',
    asks: ['Swap', 'Change networks', 'Deposit on Aave', 'Add liquidity', 'Transfer'],
    askLabel: (ask: string) => `Try it: ${ask}`,
    soonAsk: 'Buy every Friday', soon: 'Coming soon',
    networksLabel: `On ${6 + onAvalanche('').length} networks`, receiveOnly: 'receives native BTC only', bitcoinSends: 'sends and receives native BTC', channelsLabel: 'In the app, in chat and in your AI',
    channels: [['FloFi app', 'Beta'], ['Claude and ChatGPT', 'Beta'], ['Telegram', 'Subject to access'], ['API and SDK', 'Limited access']],
    safetyTitle: ['The decision is', 'always', 'yours.'],
    safety: ['Your keys stay with you.', 'Network, balance and permissions checked first.', 'Every step tracked to the end.'],
    wallet: { label: 'YOUR WALLET', title: 'Sign FloFi request?', action: 'Action', actionValue: 'Deposit USDC on Aave', signer: 'Who signs',
      signerValue: 'Only you', reject: 'Reject', approve: 'Approve' },
    faqTitle: 'Frequently asked questions.', faqAll: 'See all',
    finalTitle: 'What do you want to do first?',
  },
  faq: {
    title: 'Frequently asked questions · FloFi',
    description: 'What you need to know before you start.',
    heading: 'Frequently asked questions.', lead: 'What you need to know before you start.',
    groups: [
      { title: 'About FloFi', items: [
        ['what', 'What is FloFi?', 'A way to use DeFi by talking. You say what you want to do with your crypto, FloFi builds the steps across apps and networks, simulates them, and you review and sign with your own wallet.'],
        ['who', 'Who is FloFi for?', 'For people who already use DeFi and want to spend less time jumping between apps, networks and screens. It helps to know what you want to do; FloFi handles the route.'],
        ['cost', 'How much does it cost?', 'You pay network fees (gas) and any applicable protocol or provider fees. FloFi’s fee is 0.80% of the eligible amount you put in, and applies only to operations where it can be charged. It is part of the operation’s own transaction: taken from a swap or deposit amount, or added on top of a transfer so the recipient receives the exact amount. When there is a FloFi fee, the review shows the amount before you authorize.'],
      ] },
      { title: 'Security', items: [
        ['custody', 'Does FloFi hold my keys or my money?', 'No. Your keys and your funds stay in your wallet. Every transaction goes through it.'],
        ['signature', 'Can FloFi move my funds without my signature?', 'No. Nothing happens without your signature, in your wallet. The AI only suggests the steps.'],
        ['review', 'What do I see before I sign?', 'Every step, the apps and networks used, amounts, limits, permissions and fees. If you change anything, FloFi simulates again.'],
        ['simulation', 'Does the simulation guarantee the result?', 'No. It shows what should happen with the data at that moment. Price and result can change until the transaction lands on the network.'],
      ] },
      { title: 'Using FloFi', items: [
        ['networks', 'Which networks does FloFi support?', `Ethereum, Base, Arbitrum, Robinhood Chain and Solana. And Bitcoin as a destination: you receive native BTC from them.${onAvalanche(' On Avalanche: swaps, transfers, Aave and USDC received from the other networks.').join('')}`],
        ['today', 'What can I ask for today?', 'Swap, change networks (including between EVM and Solana), transfer, deposit USDC on Aave and add liquidity on Uniswap or Orca. You can combine more than one step in the same request.'],
        ['wallet', 'Do I need a wallet?', 'Not to explore. To sign, use your FloFi account or an EVM or Solana wallet.'],
        ['stuck', 'What if something gets stuck halfway?', 'You see the status of every step. Finished steps stay finished, and you pick up where you left off.'],
        ['assistants', 'Can I use it from ChatGPT or Claude?', 'Yes, in testing. You ask in the AI chat you already use, and signing still happens in your wallet.'],
      ] },
      { title: 'For developers', items: [
        ['api', 'Is there an API?', 'Yes, in testing, with test keys. Your app builds the strategy and the user reviews and signs in FloFi.'],
      ] },
    ],
    moreTitle: 'Didn\'t find your question?', moreBody: 'Talk to the team on Discord.', discord: 'Open Discord',
  },
  how: {
    title: 'How FloFi works · FloFi',
    description: 'From what you want to do to the result, in five steps.',
    heroTitle: 'How FloFi works.',
    heroBody: 'From what you want to do to the result, in five steps.',
    steps: [
      ['Sign in or connect a wallet', 'Use your FloFi account or an EVM or Solana wallet. To explore, you don’t even need an account.'],
      ['Say what you want', 'Write it in one sentence, or build the steps as cards in the visual builder.'],
      ['Review', 'FloFi simulates and shows assets, amounts, limits, permissions and fees before anything happens.'],
      ['Sign in your wallet', 'Every transaction goes through your wallet. Without your signature, nothing happens.'],
      ['Follow along', 'See every step, resume if something gets stuck and check the result.'],
    ],
    todayTitle: 'What you can do today.',
    todayBody: `Bridges between ${onAvalanche('').length ? '' : 'all '}5 networks, including between EVM and Solana, and native BTC delivered to Bitcoin${onAvalanche(' or USDC to Avalanche').join('')}.`,
    tableHead: ['Network', 'Swap', 'Move to another network', 'Transfer', 'Lend (USDC)', 'Liquidity'],
    tableRows: [
      ['Ethereum', 'Uniswap', 'Yes', 'Yes', 'Aave', 'Uniswap'],
      ['Base', 'Uniswap', 'Yes', 'Yes', 'Aave', 'Uniswap'],
      ['Arbitrum', 'Uniswap', 'Yes', 'Yes', 'Aave', 'Uniswap'],
      ['Robinhood Chain', 'Uniswap, with tokenized stocks', 'Yes', 'Yes', '—', 'Uniswap'],
      ...onAvalanche(['Avalanche', 'Uniswap', 'Receive USDC only', 'Yes', 'Aave', '—']),
      ['Solana', 'Jupiter', 'Yes', 'SOL and SPL tokens', '—', 'Orca (SOL/USDC)'],
      ['Bitcoin', '—', 'Receive native BTC only', '—', '—', '—'],
    ],
    splitTitle: 'The AI suggests. You decide.',
    flofiDoes: 'FloFi does', flofiItems: ['Understands what you want', 'Builds and simulates the steps', 'Asks for anything missing'],
    youDo: 'Only you do', youItems: ['Approve the plan', 'Sign in the wallet', 'Hold the keys'],
    finalTitle: 'Try it now.',
  },
  developers: {
    title: 'For developers · FloFi',
    description: 'Explore FloFi’s DeFi operations and integrate capability discovery, strategies and sandbox approvals into your product.',
    heroTitle: 'Put DeFi in your product.',
    heroBody: 'FloFi for Developers connects dApps, wallets, fintechs, protocols and AI agents to FloFi’s workflow engine. Your product turns user intent into a workflow they can simulate, review and authorize with their own wallet.',
    readDocs: 'Read the API guide', talk: 'Request sandbox access',
    terminalTitle: 'API v1 · Discovery and sandbox',
    productTitle: 'What FloFi supports',
    product: [
      ['Networks and operations', `Base, Arbitrum One, Ethereum, Solana and Robinhood Chain. Swaps and transfers with supported assets, bridges on registered routes, Aave V3 lending on Base, Arbitrum One and Ethereum, and liquidity in supported Uniswap V3 and Orca pools.${onAvalanche('').length ? ' On Avalanche C-Chain: transfers, swaps, Aave V3 lending and USDC received by bridge.' : ' Avalanche C-Chain is implemented and not active yet.'}`, '/docs/supported-networks'],
      ['Workflows and tracking', 'Combine compatible steps in the app and follow progress, history and reconciliation evidence. DeFi position scans cover verified wallets and registered protocols. Automations and Guardians alert and prepare proposals, and the user authorizes each one.', '/docs/execution-verification'],
      ['Wallets, confirmations and fees', 'FloFi can group steps when the network, wallet and operations support it. Other routes require sequential confirmations or additional signatures. Review shows available fee estimates or limits. Paying in tokens depends on the route, wallet and provider.', '/docs/wallet-authorization'],
    ],
    getTitle: 'Choose how to integrate',
    get: [
      ['Developer API', 'Discover deployment capabilities with an operator-issued sandbox key. Use a local engineering deployment to test strategies and handoffs.', '/docs/developer-api'],
      ['TypeScript SDK', 'Server client for API v1 with types, safe retries and webhook verification. Available in the repository workspace.', '/docs/typescript-sdk'],
      ['Webhooks', 'Register and remove endpoints for signed approval and shared execution events. Delivery depends on deployment configuration.', '/docs/typescript-sdk#webhooks'],
      ['MCP', 'ChatGPT and Claude can use OAuth MCP connectors to discover, compose and preview eligible strategies. Each client gets only the tools the user allowed.', '/docs/mcp-integrations'],
      ['FloFi Web', 'In the public mainnet beta, users build in chat or Canvas, simulate, review, authorize with their own wallet and follow the result for enabled routes.', '/app'],
      ['Telegram', 'The official bot hands eligible operations off for approval in FloFi. In-chat previews and progress events depend on configuration and applicable consent.', '/docs/mcp-integrations#in-chat'],
    ],
    availabilityTitle: 'Availability today',
    availability: [
      ['Sandbox API', 'The public deployment exposes capability discovery with an operator-issued sandbox key. The API refuses mainnet strategies and live keys. Test strategies and approvals in the local sandbox, with test funds.'],
      ['Live access', 'Implemented and awaiting release. Live keys, mainnet journeys through the API and SDK publication to a package registry are not open yet.'],
      ['MCP', 'Beta for Claude and ChatGPT, where the deployment enables it. Access to strategies, approvals and executions is granted by permission.'],
      ['Wallet and signature', 'An API key identifies the integration. It gives no access to wallets and signs nothing. Reading executions requires the user’s consent.'],
    ],
    flowTitle: 'From intent to outcome',
    flow: [
      'Connect the API or SDK to your backend and keep the sandbox key on the server.',
      'Discover capabilities by action and network on the deployment you will use.',
      'Create and validate a strategy when the environment and key scope allow it.',
      'Request a read-only preview where simulation is available.',
      'Request an approval link when the strategy is eligible for handoff.',
      'The user opens FloFi, proves wallet ownership, runs a fresh simulation and reviews amounts, permissions and fees.',
      'The user authorizes and completes the confirmations their wallet requests.',
      'Your app follows the approval. Execution status and evidence require the user’s consent.',
    ],
    flowEvidence: 'The local MOCKED example reaches Review. On-chain signing is blocked in that test. Execution evidence requires a reconciled, shared run.',
    finalTitle: 'Test your FloFi integration', contact: 'Contact FloFi on X',
  },
  docsHome: {
    title: 'Documentation · FloFi Docs',
    description: 'Everything you need to turn intent into a workflow you can build, inspect and verify.',
    eyebrow: 'Welcome to FloFi', heading: 'Documentation',
    lead: 'Everything you need to turn intent into a workflow you can build, inspect and verify.',
    heroTag: 'INTENT → EXECUTION', heroTitle: 'Build with clarity.', heroAccent: 'Execute with confidence.',
    heroBody: 'From your first workflow to a deeply integrated experience. Your decisions stay explicit, every step stays inspectable.',
    start: 'Get started', api: 'Explore the API',
    buildTitle: 'Start building', buildBody: 'A short path from an idea to an informed decision.',
    guides: [['your-first-workflow', 'Your First Workflow', 'A practical walkthrough of build, simulate, review and verify.'],
      ['chat-visual-builder', 'Chat and Visual Builder', 'Two interfaces. One canonical workflow. Clear proposals.'],
      ['supported-networks', 'Supported Networks', 'Explore available paths and their exact evidence boundaries.']],
    lifecycleTitle: 'A workflow you can trust, step by step.', lifecycleBody: 'Every transition has a purpose. Authorization always stays with the owner.',
    lifecycle: [['chat-visual-builder', 'Build', 'Make intent explicit.'], ['simulation', 'Simulate', 'Inspect before committing.'],
      ['strategy-manifest', 'Review', 'Read the exact Manifest.'], ['wallet-authorization', 'Authorize', 'Your wallet. Your decision.'],
      ['execution-verification', 'Verify', 'Follow evidence, not assumptions.']],
    integrateTitle: 'Your experience. FloFi\'s workflow engine.', integrateBody: 'Integrate structured intent and explicit owner handoffs into your product.',
    integrations: [['developer-api', '{ }', 'Developer API', 'Server-side capability discovery and a local sandbox for testing strategies and handoffs.'],
      ['typescript-sdk', 'TS', 'TypeScript SDK', 'A thin workspace client with safe retries and verified webhooks.'],
      ['mcp-integrations', 'MCP', 'MCP Integrations', 'Structured tools for configured agent clients. No financial authority.']],
    boundaryTitle: 'Understand the boundaries.',
    boundary: ['Implementation, deployment availability and execution evidence are distinct. Start with ', 'Security', ' and ', 'Architecture', '.'],
    noResults: 'No page found.',
    breadcrumbs: 'Breadcrumb', previous: '← Previous', next: 'Next →', onThisPage: 'On this page',
  },
};

export const SITE_COPY: Readonly<Record<SiteLanguage, Copy>> = { PT, EN };
/**
 * BUILD-BITCOIN-WALLET-003: the capability table once the deployment offers native BTC sending (`server/bitcoin-wallet/availability.ts`): Bitcoin's
 * Transfer cell says native BTC; moving BTC to another network stays receive-only (BTC-origin routes are a separate build).
 */
export function capabilityRows(language: SiteLanguage, bitcoinSending: boolean): readonly (readonly string[])[] {
  const rows = SITE_COPY[language].how.tableRows;
  return bitcoinSending ? rows.map(row => row[0] === 'Bitcoin' ? [row[0]!, row[1]!, row[2]!, language === 'PT' ? 'BTC nativo' : 'Native BTC', ...row.slice(4)] : row) : rows;
}
/**
 * BUILD-FLOFI-UX-005: the networks the site names, shown as their logos. Each mark is a reviewed local file (sources in
 * public/brand/crypto/sources.md and public/brand/robinhood-avatar.source.md, never recoloured or cropped beyond a round frame); each
 * link is the network's own official homepage. `glyph`: a mark without its own disc, drawn inset on white. `receiveOnly` (Build 12): Bitcoin
 * Mainnet is the Cross-chain Router's destination-only network (native BTC delivered to a Bitcoin address; FloFi signs nothing on Bitcoin and
 * offers no Bitcoin swap, transfer or send), so its name says so.
 */
export const SITE_NETWORKS = [
  { name: 'Ethereum', mark: '/brand/crypto/ethereum-network.svg', href: 'https://ethereum.org/', glyph: false, receiveOnly: false },
  { name: 'Base', mark: '/brand/crypto/base.svg', href: 'https://base.org/', glyph: false, receiveOnly: false },
  { name: 'Arbitrum', mark: '/brand/crypto/arbitrum.png', href: 'https://arbitrum.io/', glyph: false, receiveOnly: false },
  { name: 'Robinhood Chain', mark: '/brand/robinhood-avatar.jpg', href: 'https://robinhood.com/us/en/chain/', glyph: false, receiveOnly: false },
  ...onAvalanche({ name: 'Avalanche', mark: '/brand/crypto/avalanche.png', href: 'https://www.avax.network/', glyph: false, receiveOnly: false } as const),
  { name: 'Solana', mark: '/brand/crypto/solana.svg', href: 'https://solana.com/', glyph: true, receiveOnly: false },
  { name: 'Bitcoin', mark: '/brand/crypto/bitcoin.svg', href: 'https://bitcoin.org/', glyph: false, receiveOnly: true },
] as const;
export type SiteNetwork = (typeof SITE_NETWORKS)[number];
export const DEVELOPER_ENDPOINTS = [
  ['GET', '/capabilities'], ['POST', '/strategies'], ['POST', '/strategies/{id}/validate'],
  ['POST', '/strategies/{id}/simulate'], ['POST', '/strategies/{id}/simulate-workflow'], ['POST', '/approvals'],
] as const;

export const projectCopy = {
  PT: {
    docs: 'Documentação da API', unavailable: 'O console ainda não está disponível neste ambiente.', projects: 'Projetos',
    active: 'Ativo', disabled: 'Desativado', create: 'Criar projeto', missing: 'Projeto não encontrado.',
    settings: 'Configurações', save: 'Salvar alterações', disable: 'Desativar projeto',
    confirmDisable: 'Revogar as chaves, fechar as aprovações abertas e parar os webhooks deste projeto.',
    credentials: 'Credenciais', livePending: 'A emissão de novas chaves depende da ativação neste ambiente.',
    revoked: 'Revogada', lastUse: 'Última utilização', rotate: 'Rotacionar', revoke: 'Revogar', issue: 'Gerar chave',
    scopes: 'Permissões', name: 'Nome do projeto', description: 'Descrição', saving: 'Salvando…', saved: 'Alteração salva.',
    failed: 'A alteração não foi concluída.', keyNotice: 'Guarde esta chave agora no gerenciador de segredos do seu backend. A FloFi a exibe uma única vez.',
    hide: 'Ocultar chave', reauth: 'Entre novamente para gerar uma chave.', reauthLink: 'Confirmar identidade',
    rate: 'Limite de alterações atingido. Tente novamente mais tarde.', scopeMissing: 'Selecione pelo menos uma permissão.',
    usage: 'Utilização nos últimos 30 dias', noUsage: 'Nenhuma utilização registrada nesse período.',
    metrics: { 'api.request': 'Requisições admitidas', 'strategy.create': 'Estratégias criadas', 'simulation.run': 'Simulações',
      'approval.create': 'Aprovações criadas', 'execution.reconciled': 'Execuções reconciliadas', 'webhook.delivery': 'Tentativas de webhook' },
    openApprovals: 'Aprovações abertas', noOpenApprovals: 'Nenhuma aprovação aberta.',
    approvalStatuses: { PENDING: 'Aguardando a carteira', CLAIMED: 'Carteira verificada' },
    webhooks: 'Webhooks', webhookDocs: 'Configurar webhooks', noEndpoints: 'Nenhum endpoint ativo.',
    recentDeliveries: 'Entregas recentes', deliveryStatuses: { PENDING: 'Pendente', SUCCEEDED: 'Entregue', DEAD: 'Falhou' },
    playground: 'Playground', playgroundHelp: 'Cole uma estratégia para conferir sua composição e redes. Para uma prévia somente leitura, informe um endereço público. As etapas de outra família de redes usam um endereço público de referência identificado no resultado.',
    playgroundSubject: 'Endereço público para a prévia (opcional)', inspect: 'Conferir estratégia', checking: 'Conferindo…',
    playgroundResult: 'Resultado do playground', playgroundFailed: 'A consulta não foi concluída.',
  },
  EN: {
    docs: 'API documentation', unavailable: 'The console is unavailable on this deployment.', projects: 'Projects',
    active: 'Active', disabled: 'Disabled', create: 'Create project', missing: 'Project not found.',
    settings: 'Settings', save: 'Save changes', disable: 'Disable project',
    confirmDisable: 'Revoke credentials, close open approvals, and stop webhooks for this project.',
    credentials: 'Credentials', livePending: 'New keys require activation on this deployment.',
    revoked: 'Revoked', lastUse: 'Last used', rotate: 'Rotate', revoke: 'Revoke', issue: 'Generate key',
    scopes: 'Permissions', name: 'Project name', description: 'Description', saving: 'Saving…', saved: 'Changes saved.',
    failed: 'The change could not be completed.', keyNotice: 'Save this key in your backend secret manager now. FloFi shows it once.',
    hide: 'Hide key', reauth: 'Sign in again to generate a key.', reauthLink: 'Verify identity',
    rate: 'Change limit reached. Try again later.', scopeMissing: 'Select at least one permission.',
    usage: 'Usage over the last 30 days', noUsage: 'No usage recorded in this period.',
    metrics: { 'api.request': 'Admitted API requests', 'strategy.create': 'Strategies created', 'simulation.run': 'Simulations',
      'approval.create': 'Approvals created', 'execution.reconciled': 'Reconciled executions', 'webhook.delivery': 'Webhook attempts' },
    openApprovals: 'Open approvals', noOpenApprovals: 'No open approvals.',
    approvalStatuses: { PENDING: 'Awaiting wallet', CLAIMED: 'Wallet verified' },
    webhooks: 'Webhooks', webhookDocs: 'Set up webhooks', noEndpoints: 'No active endpoints.',
    recentDeliveries: 'Recent deliveries', deliveryStatuses: { PENDING: 'Pending', SUCCEEDED: 'Delivered', DEAD: 'Failed' },
    playground: 'Playground', playgroundHelp: 'Paste a strategy to check its composition and networks. Enter a public address for a read-only preview. Steps on a different network family use a public reference address shown in the result.',
    playgroundSubject: 'Public address for the preview (optional)', inspect: 'Inspect strategy', checking: 'Checking…',
    playgroundResult: 'Playground result', playgroundFailed: 'The request could not be completed.',
  },
} as const;
