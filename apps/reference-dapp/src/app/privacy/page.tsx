// SPDX-License-Identifier: AGPL-3.0-only
import { ChangeCookies } from '../../components/cookie-notice';
import type { Metadata } from 'next';
import Image from 'next/image';
import styles from './privacy.module.css';
import { LanguageSwitch } from '../../components/flight/language-switch';
import { siteLanguage } from '../../components/site/site-language';
import { rampsConfigured } from '../../ramp/config';
import { RAMP_KEPT_DAYS } from '../../ramp/operation';

// The page is public and lives outside the authenticated product workspace.
// Its contact information comes from the Telegram channel's server configuration.
export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  const PT = await siteLanguage() === 'PT';
  return {
    title: PT ? 'Política de Privacidade | FloFi' : 'Privacy Policy | FloFi',
    description: PT ? 'Privacidade no site FloFi, bot Telegram e workflows DeFi.' : 'Privacy for the FloFi website, Telegram bot and wallet-controlled workflows.',
    alternates: { canonical: 'https://flofi.xyz/privacy' },
  };
}

const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
function getContact(): { label: string; href: string } | null {
  const raw = (process.env.FLOFI_CHANNEL_SUPPORT_CONTACT ?? '').trim();
  if (EMAIL.test(raw)) return { label: raw, href: 'mailto:' + raw };
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' && !u.username && !u.password && raw.length <= 256)
      return { label: u.host + u.pathname, href: u.toString() };
  } catch { /* invalid / not configured */ }
  return null;
}

/** Supplied canvas section 05, with processing descriptions corrected to the current source; original service details remain below. */
const approvedSections = {
  "EN": [
    {
      "title": "1. Who handles your data",
      "body": "This Policy explains how FloFi (flofi.xyz), a project built by the FloFi founding team, handles your personal data under Brazil's General Data Protection Law (LGPD). Contact for any privacy matter: flofi.xyz@gmail.com."
    },
    {
      "title": "2. What we collect",
      "body": "Your email; the language you choose; the X handle you enter for your card; the public address of the wallet you connect; what you write to FloFi and the simulated plans; product usage data when the applicable measurement feature is enabled; and technical request data for security. Campaign abuse controls keep a keyed network digest for one day, rather than the IP address itself. We never ask for or store your private key, recovery phrase or password."
    },
    {
      "title": "3. Why we use it",
      "body": "To give you beta access (list, groups and invites); send beta emails; build and simulate your routes; issue your boarding card; protect the service against bots, fraud and abuse; and understand usage to improve the product."
    },
    {
      "title": "4. Legal bases",
      "body": "Performance of the Terms of Use (access, routes and card); consent (beta list, emails, the handle on your card and optional product analytics), which you can withdraw at any time; legitimate interest (security and operational metrics); and legal obligations."
    },
    {
      "title": "5. Who we share it with",
      "body": "Only with providers that make the service work: hosting, database, email delivery, bot protection, and blockchain and routing data providers; and, only if you accept optional analytics, PostHog for pseudonymous product analytics. They use the data only for that. We do not sell personal data. We may also share data when required by law or by an authority."
    },
    {
      "title": "6. What is public",
      "body": "Your boarding card lives on a public page with the handle you entered and your route, never amounts or wallet addresses. Transactions you sign are recorded on the blockchain, which is public and cannot be erased by anyone, including FloFi."
    },
    {
      "title": "7. International transfers",
      "body": "Some providers store data outside Brazil. In those cases, the transfer follows LGPD rules."
    },
    {
      "title": "8. How long we keep it",
      "body": "Beta-list entries are kept until the end of the beta or until you ask for erasure. Retention differs for sessions, security, communications and execution records; the periods for each service are detailed below. Execution records are kept as financial records; a single-card attempt FloFi proves was never sent can be deleted from your History (see Execution history and deletion). Some content-free counters and the suppression digest needed to honour your email opt-out have separate retention periods."
    },
    {
      "title": "9. Your rights",
      "body": "You can request access, correction, deletion or portability of your data, withdraw consent, leave the list (\"Unsubscribe\" link in every email) and delete your card. Just write to flofi.xyz@gmail.com. We reply within 15 days."
    },
    {
      "title": "10. Cookies",
      "body": "We use cookies needed to keep your FloFi account session (up to 12 hours) and your chosen language, and usage measurement only when enabled with the applicable controls. We do not use advertising cookies."
    },
    {
      "title": "11. Security",
      "body": "Email access links and their six-digit codes are stored only as cryptographic digests. Invite codes are stored with their issuer and use state for single-use validation and delivery, access is checked on the server on every request, and sign-in attempts are rate limited. No system is 100% secure: if an incident affects you, we will tell you."
    },
    {
      "title": "12. Age",
      "body": "FloFi is not for anyone under 18."
    },
    {
      "title": "13. Changes",
      "body": "We may update this Policy. Material changes are announced on the site and by email."
    },
    {
      "title": "14. Contact",
      "body": "flofi.xyz@gmail.com · Version of December 30, 2026."
    }
  ],
  "PT": [
    {
      "title": "1. Quem cuida dos seus dados",
      "body": "Esta Política explica como a FloFi (flofi.xyz), um projeto desenvolvido pela equipe fundadora da FloFi, trata os seus dados pessoais, seguindo a Lei Geral de Proteção de Dados (LGPD). Contato para qualquer assunto de privacidade: flofi.xyz@gmail.com."
    },
    {
      "title": "2. O que coletamos",
      "body": "E-mail; idioma escolhido; o @ do X que você digitar para o cartão; o endereço público da carteira que você conectar; o que você escreve para a FloFi e os planos simulados; dados de uso do produto quando a funcionalidade de medição aplicável estiver ativada; e dados técnicos dos pedidos, para segurança. Os controles de abuso da campanha guardam um resumo com chave da rede por um dia, em vez do endereço IP. Nunca pedimos nem guardamos chave privada, frase de recuperação ou senha."
    },
    {
      "title": "3. Para que usamos",
      "body": "Para dar acesso ao beta (lista, lotes e convites); enviar os e-mails do beta; montar e simular as suas rotas; emitir o seu cartão de embarque; proteger o serviço contra robôs, fraude e abuso; e entender o uso para melhorar o produto."
    },
    {
      "title": "4. Bases legais",
      "body": "Execução dos Termos de Uso (acesso, rotas e cartão); consentimento (lista beta, e-mails, @ no cartão e análise opcional do produto), que você pode retirar quando quiser; legítimo interesse (segurança e métricas operacionais); e cumprimento de obrigação legal."
    },
    {
      "title": "5. Com quem compartilhamos",
      "body": "Só com fornecedores que fazem o serviço funcionar: hospedagem, banco de dados, envio de e-mail, proteção contra robôs e provedores de dados de blockchain e de rotas; e, só se você aceitar a análise opcional, o PostHog, para análise pseudônima do produto. Eles usam os dados apenas para isso. Não vendemos dados pessoais. Também podemos compartilhar dados quando a lei ou uma autoridade exigir."
    },
    {
      "title": "6. O que fica público",
      "body": "O seu cartão de embarque fica numa página pública com o @ que você digitou e a sua rota, nunca valores ou endereço de carteira. Transações que você assina ficam registradas na blockchain, que é pública e não pode ser apagada por ninguém, nem pela FloFi."
    },
    {
      "title": "7. Transferência internacional",
      "body": "Alguns fornecedores guardam dados fora do Brasil. Nesses casos, a transferência segue as regras da LGPD."
    },
    {
      "title": "8. Por quanto tempo",
      "body": "As inscrições na lista beta ficam até o fim do beta ou até você pedir a exclusão. Os prazos variam para sessões, segurança, comunicações e registros de execução; os períodos de cada serviço estão detalhados abaixo. Os registros de execução são guardados como registros financeiros; uma tentativa de um único cartão que a FloFi prova nunca ter sido enviada pode ser excluída do seu Histórico (veja Histórico de execuções e exclusão). Alguns contadores sem conteúdo e o resumo necessário para respeitar o descadastro de e-mails têm prazos próprios."
    },
    {
      "title": "9. Seus direitos",
      "body": "Você pode pedir acesso, correção, exclusão ou portabilidade dos seus dados, retirar o consentimento, sair da lista (link \"Unsubscribe\" em todo e-mail) e apagar o seu cartão. Basta escrever para flofi.xyz@gmail.com. Respondemos em até 15 dias."
    },
    {
      "title": "10. Cookies",
      "body": "Usamos cookies necessários para manter a sua sessão da conta FloFi (até 12 horas) e o idioma escolhido, e medições de uso apenas quando ativadas com os controles aplicáveis. Não usamos cookies de publicidade."
    },
    {
      "title": "11. Segurança",
      "body": "Links de acesso por e-mail e seus códigos de seis dígitos são guardados só como resumos criptográficos. Códigos de convite são guardados com o emissor e o estado de uso para validação de uso único e envio, o acesso é conferido no servidor a cada pedido e as tentativas de entrada são limitadas. Nenhum sistema é 100% seguro: se houver um incidente que afete você, avisamos."
    },
    {
      "title": "12. Idade",
      "body": "A FloFi não é para menores de 18 anos."
    },
    {
      "title": "13. Mudanças",
      "body": "Podemos atualizar esta Política. Mudanças relevantes são avisadas no site e por e-mail."
    },
    {
      "title": "14. Contato",
      "body": "flofi.xyz@gmail.com · Versão de 30 de dezembro de 2026."
    }
  ]
} as const;

type Paragraphs = { title: string; paragraphs: readonly string[]; id?: string };
const sectionsPT: readonly Paragraphs[] = [
  { title: 'Dados e finalidades', paragraphs: [
    'Quando envia uma mensagem privada a @FloFiAppBot, a FloFi recebe do Telegram o identificador da conta, identificador da atualização, hora e conteúdo enviado. Utilizamos estes dados para responder, compor uma proposta DeFi, evitar mensagens duplicadas, aplicar limites de utilização e manter temporariamente o contexto da conversa. Os identificadores de fornecedor armazenados são protegidos com resumos criptográficos e os dados temporários são cifrados.',
    'Se abrir a FloFi, poderá ligar uma carteira pública e comprovar o seu controlo através de uma assinatura. Os dados de estratégia, simulação, execução e evidências são tratados para apresentar e acompanhar as operações. As transações em blockchain pública podem permanecer visíveis para qualquer pessoa e não podem ser apagadas pela FloFi.',
    'O site pode tratar preferências de interface e dados técnicos de sessão e segurança. Nunca envie chaves privadas nem frases de recuperação ao bot.'
  ] },
  { title: 'Fundamentos jurídicos', paragraphs: [
    'Os dados necessários à resposta e à prestação das funcionalidades solicitadas são tratados para execução do serviço ou de diligências pedidas pelo utilizador, quando aplicável. Identificadores técnicos e registos de segurança são tratados para prevenir abuso, fraude e falhas com base nos interesses legítimos de proteção do serviço, sujeitos aos direitos dos titulares. Notificações opcionais exigem adesão voluntária.'
  ] },
  { title: 'Prazo de conservação no canal Telegram', paragraphs: [
    'Mensagem recebida e respostas pendentes de envio: até 15 minutos em armazenamento temporário da FloFi. Estado temporário da conversa: eliminado após 30 minutos de inatividade. Endereço cifrado para responder: em regra até 48 horas após a última mensagem; uma ligação voluntária a notificações pode prolongar este prazo.',
    'Registos técnicos de eventos sem conteúdo de mensagens: até 8 dias; auditoria sem conteúdo: até 30 dias. Registos de conversas inativas: em regra até 7 dias, com exceções para registos de desistência e retenção técnica aplicável.',
    'Estes prazos dizem respeito ao canal da FloFi. Não abrangem os dados conservados pelo Telegram, os registos públicos de blockchain ou todos os dados de conta, segurança e execução mantidos noutras partes da plataforma.'
  ] },
  { title: 'Terceiros e transferências de dados', id: 'terceiros-transferencias', paragraphs: [
    'O funcionamento pode envolver o Telegram (mensagens), Vercel (site e funções), Railway (API), infraestrutura PostgreSQL/Neon (dados da aplicação) e prestadores de serviços blockchain. Apenas se a interpretação de mensagens por IA estiver ativada, poderá ser utilizado um fornecedor de modelos como a OpenAI. O Telegram trata as mensagens de acordo com as suas próprias políticas.',
    'As contas FloFi usam a Privy como fornecedora do início de sessão e das carteiras incorporadas, ao serviço da FloFi: a Privy trata os identificadores de início de sessão (email, conta Google, endereço de carteira externa) e guarda as chaves das carteiras incorporadas no seu próprio ambiente seguro. Uma chave privada que importe é escrita na página da FloFi e entregue, no seu navegador, diretamente à Privy; nunca é enviada aos servidores da FloFi, guardada nem registada. A FloFi guarda o identificador público do seu utilizador na Privy, os identificadores que a Privy verificou, os endereços públicos e identificadores das suas carteiras na Privy, e as sessões. Se guardar destinatários (Credenciais → Destinatários guardados), a FloFi guarda também, só para a sua conta, cada nome que escolheu e o respetivo endereço público; um nome guardado não prova quem controla um endereço e não autoriza nada. A FloFi não partilha destinatários guardados com fornecedores de modelos de IA: nomes e endereços guardados são substituídos por uma marca neutra antes de uma mensagem ser enviada a um modelo. Pode remover um destinatário guardado a qualquer momento. Eliminar a conta FloFi apaga esses dados na FloFi, mas não o seu utilizador nem as suas carteiras na Privy: para os apagar também, exporte primeiro as carteiras que quiser manter e peça-o através do contacto desta página.',
    'Dependendo dos fornecedores e regiões de alojamento, podem existir transferências internacionais de dados, sujeitas às garantias legais aplicáveis.'
  ] },
  { title: 'Os seus direitos', paragraphs: [
    'Sujeito à legislação aplicável, pode pedir acesso, retificação, eliminação, limitação, portabilidade ou opor-se ao tratamento. Para exercer os direitos, utilize o contacto indicado nesta página. Pode reclamar junto da Comissão Nacional de Proteção de Dados (CNPD), em www.cnpd.pt, ou da autoridade competente.',
    'Para deixar de receber mensagens da FloFi no Telegram, envie STOP. O estado da conversa e o endereço para resposta são apagados, mas certos registos técnicos sem conteúdo podem permanecer até ao fim do prazo indicado.'
  ] },
  { title: 'Campanha Flight FloFi (/board)', id: 'campanha-flight-flofi', paragraphs: [
    'Lista beta: quando entra na lista em flofi.xyz/board, a FloFi guarda o email que indicou (em minúsculas), o idioma da página e a versão do aviso apresentado, para o beta da FloFi e só para isso: avisar quando o seu grupo embarca e reconhecer a sua conta quando entrar com esse email. Base legal: o seu consentimento, dado ao enviar o formulário, que pode retirar a qualquer momento. A FloFi avisa por email quando o seu grupo embarca (ver emails da campanha abaixo). Para limitar abusos do formulário, é guardado durante um dia um resumo com chave (HMAC) da rede do pedido (o endereço IPv4, ou o prefixo /64 de um endereço IPv6) — nunca o próprio endereço.',
    'Cartão de embarque: quando conclui uma simulação com a sua conta FloFi durante a campanha, a FloFi guarda durante duas horas a prova dessa simulação (identificador da conta, da execução, do fluxo e do fluxo de trabalho, e a rota simulada: redes e passos, nunca valores) e, ao emitir o cartão, guarda a rota (redes e passos, nunca valores), o número de embarque e, se o indicar, o seu @ do X. O seu @ e a sua rota só aparecem no painel público de partidas se o escolher; pode retirar essa escolha a qualquer momento. Os convites guardam qual conta usou cada código. Base legal: a execução da campanha que pediu e, para o painel público, o seu consentimento.',
    'Emails da campanha (a partir de 9 de novembro de 2026): a FloFi envia os emails da campanha a partir de hello@flofi.xyz, através da Resend (serviço de email que atua como subcontratante da FloFi; as respostas vão para a caixa da equipa): a confirmação única aos inscritos antigos do Google Forms, a confirmação quando entra na lista, o lembrete na véspera do embarque, o link e o código de embarque do seu grupo, o seu cartão de embarque, a confirmação do próximo voo, os convites da equipa e as atualizações sobre o beta Flight que a equipa escreve a uma pessoa ou a um grupo. Para cada email, a FloFi guarda o seu endereço, o idioma, o tipo de email e o estado de entrega (e, numa atualização da equipa, o assunto e o texto) até 90 dias depois do envio ou da retirada; uma atualização da equipa não enviada em sete dias é retirada; um email ainda não enviado é guardado até ser enviado, retirado ou até o fim do beta. Cada email da campanha tem cancelamento com um clique: a FloFi deixa de lhe enviar emails da campanha e regista um resumo pseudonimizado (SHA-256) do seu endereço para nunca mais lhe escrever (o mesmo resumo faz parte do link de cancelamento de cada email), e só envia o link de embarque que você mesmo pedir. Esse resumo é guardado para respeitar a sua oposição, também depois da eliminação e do fim do beta (base legal: a sua oposição, que a FloFi tem de respeitar). A sua entrada na lista fica até ao fim do beta ou até pedir a eliminação.',
    'Acesso ao embarque: o email do seu grupo traz um link (válido por 72 horas) e um código de seis dígitos (válido por 72 horas desde a geração); um novo código solicitado no Board vale por 15 minutos. Link e código são alternativas: usar um invalida o outro; a FloFi guarda só resumos deles, nunca o link nem o código. Usar um deles prova que lê esse endereço e associa essa entrada da lista à conta FloFi com que entrou (ou, antes de entrar, a um cookie desse navegador durante um dia, associado só quando toca em Embarcar agora com sessão iniciada). Nunca inicia sessão por si, nunca cria conta e nunca associa uma carteira. As tentativas são limitadas (um resumo com chave da sua rede e do endereço, guardado um dia).',
    'Cartão público: o seu cartão de embarque tem uma página pública própria em flofi.xyz/card/… (um link impossível de adivinhar, não indexado por motores de busca) que mostra só o cartão: rota, passos, assento, data e, se o indicou, o seu @ do X, assinalado como digitado por si e não verificado. Nunca mostra o seu email, carteira ou convites. Pode pedir a retirada da página a qualquer momento.',
    'Inscrições antigas do Google Forms: preservamos o endereço original, a data original de inscrição, o idioma quando disponível, a origem e a preferência de consentimento; a data de importação nunca substitui a inscrição original. O envio único do email 0 e os demais emails da campanha respeitam o consentimento e o descadastro.',
    'Conservação e eliminação: as entradas das listas, com os seus links e códigos de acesso, sessões e emails pendentes, são apagadas no fim do beta ou antes, a seu pedido; o cartão, a prova da simulação e o uso de convites são apagados com a sua conta FloFi. A FloFi guarda ainda contadores diários sem conteúdo (eventos da campanha com códigos fechados, sem identidade, endereço, pedido ou rota) durante 13 meses.'

  ] },
  { title: 'Memória e aprendizado do Copilot', id: 'memoria-copilot', paragraphs: [
    'O Copilot aprende de três formas separadas. (1) Dentro da conversa: quando você responde a uma pergunta do FloFi ou corrige como ele entendeu uma rede, um token ou uma ação, o restante da conversa usa esse entendimento. Isso fica só no estado temporário da conversa (no navegador ou, nos canais, no estado cifrado apagado após 30 minutos) e não é guardado, exceto quando você guarda essa conversa no Histórico de conversas do FloFi V2 (abaixo): então uma pergunta em aberto é guardada com ela.',
    '(2) Memória individual: quando o operador ativa esta funcionalidade e a base legal aplicável o permite, o FloFi pode guardar, só para essa carteira — uma carteira comprovada no seu navegador ou, com sessão iniciada numa conta FloFi, a única carteira dessa família de redes nessa conta — (ou só para esta conta do Telegram/WhatsApp), o significado de palavras que você usa (por exemplo, “arb sep” para Arbitrum Sepolia) depois de evidência repetida nas suas próprias interações, e o idioma em que costuma escrever. Guardamos a palavra curta, o que ela significa no vocabulário fechado da FloFi, contagens de evidência e as datas, com a identidade apenas como um resumo criptográfico; nunca mensagens, valores, endereços, destinatários, slippage, saldos, assinaturas ou decisões. Um significado aprendido nunca escolhe sozinho uma rede com fundos reais: o FloFi apenas mostra essa opção primeiro e você decide. Carteiras diferentes e contas de chat diferentes nunca são tratadas como a mesma pessoa.',
    'Conforme a base legal definida pelo responsável, esta memória é ativada por você (consentimento) ou fica ativa até você se opor (legítimo interesse, com o direito de oposição a qualquer momento). Em Configurações → Privacidade e memória (ou, nos canais, com MEMÓRIA, “pausar memória”, “ativar memória”, “esqueça arb”, “esqueça tudo” ou STOP) pode ver o que é guardado e como cada significado surgiu, desligar o aprendizado (o que apaga o que foi aprendido automaticamente), apagar um item ou tudo e baixar uma cópia. Evidência não usada é apagada após 90 dias; um significado não usado, após 365 dias; os eventos estatísticos sem conteúdo, após 90 dias. Na primeira vez que você abre o aplicativo, a FloFi mostra uma vez um aviso de Privacidade e memória. A sua resposta fica num cookie próprio (flofi_privacy_notice) por um ano se você concordar, ou 30 dias para “Agora não”; concordar ativa o aprendizado, com consentimento, apenas para a carteira que você usa nesse momento, e você pode retirar a concordância em Privacidade e memória.',
    '(3) Melhorias globais: separadamente, e só se você ativar “Ajudar a melhorar o glossário compartilhado”, um termo generalizado (como “arb sep → Arbitrum Sepolia”) pode ser sugerido a um operador, sem a sua identidade, e só aparece individualmente quando várias pessoas o sugerem. Nada é publicado por repetição: cada entrada é revista por uma pessoa, avaliada automaticamente e publicada numa versão que pode ser revertida. Os modelos de IA nunca são treinados com os seus dados. A memória nunca autoriza operações: cada proposta mostra como as suas palavras foram lidas e continua exigindo simulação, revisão e a assinatura da sua carteira.'
  ] },
  // BUILD-FLOFI-CONVERSATION-HISTORY-001: the opt-in account history of FloFi V2 (migration 0042). Legal basis and notice date: owner and counsel.
  { title: 'Histórico de conversas (FloFi V2)', id: 'historico-conversas', paragraphs: [
    'No FloFi V2, Recentes lista as suas conversas. A menos que você ative “Guardar minhas conversas” em Configurações → Privacidade e memória, elas ficam só nesta aba do navegador e são esquecidas ao recarregar ou sair. Com sessão iniciada numa conta FloFi e a opção ativada, o FloFi guarda cada nova conversa na sua conta para que você a reabra em qualquer dispositivo: o título, as suas mensagens e as respostas do FloFi, e o plano com, no máximo, uma pergunta em aberto que o FloFi fez para completá-lo (por exemplo, um valor, uma rede ou um destino que faltam). A opção vem desativada, e o FloFi não envia conversas de antes da ativação, nem as de uma visita antes de você entrar, a menos que você escolha guardá-las.',
    'Este navegador também lembra, à parte para cada conta FloFi, o último fluxo que você montou no Canvas ou executou no FloFi V2, para que a próxima visita possa continuá-lo: as etapas, com seus valores e destinatários, e a conversa a que ele pertence, nunca as mensagens. Sem sessão iniciada, ele é um só para todos que usam este navegador sem entrar: num aparelho compartilhado, comece uma nova conversa antes de sair. Isso fica neste aparelho por até 30 dias (depois disso, é removido assim que o FloFi V2 volta a ser aberto aqui) e é removido quando você começa uma nova conversa, sai ou exclui a conta. Um plano feito no chat que não foi executado é esquecido com a conversa, a menos que você guarde as suas conversas.',
    'O FloFi nunca guarda uma mensagem que possa conter uma chave privada, frase de recuperação ou outro segredo, nem nada que possa autorizar, assinar ou executar uma operação (o vínculo de uma revisão, uma cotação, uma aprovação, uma assinatura ou um pedido de carteira); o resumo de uma revisão que o FloFi mostrou no chat é guardado como parte do texto da conversa. Reabrir uma conversa nunca simula, aprova, assina nem envia nada: um plano reaberto precisa ser simulado e revisado de novo, e qualquer operação continua a ser confirmada por você na sua própria carteira.',
    'Títulos, mensagens e planos são cifrados pelo FloFi antes de serem armazenados, com uma chave que o FloFi mantém nos seus servidores; os sistemas do FloFi só os abrem para mostrá-los à sua conta com sessão iniciada. Ficam sem cifra: quando cada conversa foi criada e esteve ativa pela última vez, quantas mensagens tem, se e quando você a fixou ou renomeou, quando cada mensagem foi guardada, e a sua própria escolha. A busca em Recentes procura apenas nos títulos. Guardar conversas não é usado para personalizar o FloFi, treinar modelos, traçar um perfil seu nem alimentar o aprendizado do Copilot, que continuam regidos só pelas próprias configurações acima.',
    'As suas conversas ficam guardadas até você apagá-las, sem prazo automático. Desativar o histórico deixa de guardar novas conversas e não apaga nada. Você pode renomear, fixar e apagar uma conversa, e baixar (JSON) ou apagar todas em Configurações → Privacidade e memória; excluir a sua conta FloFi também as apaga. Apagar uma conversa não afeta planos salvos, registros de execução nem operações em andamento. O arquivo baixado contém tudo o que está guardado de cada conversa. Depois de uma exclusão, cópias cifradas podem permanecer nas cópias de segurança e cópias do banco de dados do provedor até expirarem ou serem apagadas.'
  ] },
  // V2-UX-TRANSFERS-002: private transfer messages (migration 0043). Retention and erasure are owner/counsel decisions (RELEASE-TRANSFER-MESSAGES-0043.md).
  { title: 'Mensagens privadas de transferência', id: 'mensagens-transferencia', paragraphs: [
    'Ao enviar tokens pela FloFi, você pode escrever uma mensagem privada opcional. Ela nunca vai para a blockchain: não entra na transação, nos seus dados nem num memo da Solana, e não faz parte do fluxo, de um plano salvo ou de um link. Num pedido feito no chat, a mensagem é retirada do texto antes de ele ser lido pelo assistente.',
    'A FloFi guarda a mensagem cifrada, com uma chave mantida nos seus servidores, junto com a sua execução dessa transferência, as carteiras de origem e destino, a rede e, depois da confirmação, a transação. Só a carteira que enviou pode lê-la e, depois que a transferência é confirmada, a carteira que recebeu — verificada neste navegador ou vinculada à conta FloFi com sessão iniciada, mesmo que o destinatário só crie a conta depois.',
  ] },
  // BUILD-FLOFI-RECONCILIATION-PRIVACY-UX-001: operator support access and its audit. Periods are proposals under legal review (not enforced yet).
  { title: 'Suporte, acesso de operadores e auditoria', id: 'suporte-auditoria', paragraphs: [
    'Para diagnosticar e recuperar uma execução que você iniciou (por exemplo, verificar se uma transação chegou à rede), operadores autorizados da FloFi — administradores habilitados por carteira, com papel de leitura ou de operação — podem consultar os registros dessa execução: estado, tentativas, hashes de transação, códigos de erro e linha do tempo. Eles nunca veem chave privada, não podem assinar nem enviar transações por você, e as ações de recuperação apenas repetem verificações de leitura na rede ou o arquivamento de evidências.',
    'Para que esse acesso seja responsável, a FloFi mantém uma trilha de auditoria: quem agiu, quando, a ação, a referência da execução e o resultado. Buscas por endereço de carteira guardam só o tipo de identificador e um resumo com chave (nunca o endereço), com uma chave que muda a cada trimestre. Desde 15 de novembro de 2026, notas de operadores e motivos de recuperação ficam separados do registro de auditoria (os anteriores continuam dentro dele) e não devem conter dados pessoais.',
    'Prazos propostos: notas e motivos, 12 meses; resumos de busca, 12 meses após o fim do trimestre (destruindo a chave daquele trimestre); o registro de auditoria das ações sobre uma execução acompanha o registro da execução (máximo proposto de 5 anos). Esses prazos e a base legal (legítimo interesse em proteger e dar suporte ao serviço e em responder a contestações sobre execuções) estão em revisão jurídica e ainda não são aplicados automaticamente; até lá, os registros são mantidos. Cópias de segurança do banco de dados guardam dados apagados até o fim da sua própria janela.',
    'Você pode pedir acesso a esses registros, correção (por meio de uma nota de correção), exclusão quando não houver finalidade legítima de guarda (por exemplo, uma disputa em andamento ou obrigação legal) e oposição, escrevendo para flofi.xyz@gmail.com. Cada pedido é verificado e registrado; transações em blockchain pública não podem ser apagadas por ninguém.'
  ] },
  { title: 'Histórico de execuções e exclusão', id: 'historico-execucoes', paragraphs: [
    'Os registros de uma execução que você inicia, incluindo uma operação de um único cartão confirmada com uma só aprovação na carteira, são guardados como registros financeiros: carteira, estratégia (ativos, valores e eventual destinatário), estados, códigos e, quando houver, hashes de transação. Seguem o prazo proposto e a revisão jurídica descritos acima para os registros de execução; até lá, são guardados. Arquivar apenas oculta um registro do seu Histórico.',
    'Excluir no Histórico remove por completo uma tentativa de um único cartão só quando a FloFi consegue provar que nada foi enviado: a tentativa terminou antes de qualquer pedido à carteira, ou a sua carteira recusou o pedido e a FloFi comprovou na blockchain, depois do prazo em que o pedido expira, que ele nunca foi enviado. Qualquer tentativa assinada, enviada, pendente, incerta, parcial ou concluída é mantida como evidência financeira e pode apenas ser arquivada.',
    'Depois de uma exclusão, a FloFi mantém um registro mínimo e permanente dela (os identificadores da tentativa e da aprovação, o endereço público da carteira, o tipo de exclusão, o estado final e as datas), sem estratégia, valores, destinatários ou hashes, para que a exclusão seja definitiva e para responder a pedidos de titulares. Esse registro está incluído na revisão jurídica acima. As cópias de segurança da base de dados mantêm os dados excluídos até o fim da sua própria janela.'
  ] },
  { title: 'Compra de cripto com dinheiro', id: 'add-funds', paragraphs: [
    'Ao adicionar fundos, o pagamento é feito na página de uma empresa de pagamentos, hoje a MoonPay, acessada por meio da Privy. Essa empresa responde pelo pagamento, pela verificação da sua identidade e pelos documentos que pedir, conforme os termos e a política de privacidade dela. A FloFi nunca recebe seus documentos, seus dados bancários nem seu dinheiro. Para consultar se o pagamento está disponível enquanto você preenche o formulário, e para abri-lo, a Privy e a MoonPay recebem o valor, o ativo, a rede e o endereço da carteira que aparecem ali. Isso se soma aos fornecedores do item 5.',
    `A FloFi guarda, com a sua conta, o valor e a moeda, a forma de pagamento, o ativo, a rede, a carteira, as referências do pagamento, as datas e o estado dele e, quando os fundos chegam, o valor recebido e o hash da transação. Isso serve para acompanhar a compra e avisar quando ela chega. Esses dados são apagados ${RAMP_KEPT_DAYS} dias depois da última mudança da compra, ou quando você exclui sua conta FloFi. A transferência em si fica na blockchain, que é pública e ninguém pode apagar.`
  ] },
  { title: 'Pagamentos agendados na Solana', id: 'pagamentos-agendados-solana', paragraphs: [
    'Quando você agenda pagamentos na Solana, a sua carteira assina cada um deles com antecedência. A FloFi guarda esses pagamentos assinados criptografados até a data de cada um, para enviá-los no dia marcado. Uma assinatura guardada só serve para o pagamento que você assinou: não permite mudar o valor, o ativo, o destinatário nem a rede. Cancelar o plano apaga os pagamentos assinados que ainda não foram enviados, e excluir a sua conta FloFi apaga os da conta e das carteiras vinculadas a ela.',
    'Os dados do plano (endereços da carteira e do destinatário, ativo, valor, datas e estado) são guardados enquanto os depósitos dele não forem recuperados e por mais 90 dias depois disso. Um plano feito sem conta pertence apenas à carteira que o assinou. Pagamentos já enviados ficam na blockchain, que é pública e não pode ser apagada por ninguém.'
  ] },
  { title: 'Segurança e autorização financeira', paragraphs: [
    'O bot apenas prepara propostas. Uma operação exige que o utilizador aceda à FloFi, comprove o controlo da carteira, obtenha uma simulação atualizada, reveja o Strategy Manifest e assine explicitamente na própria carteira. Nenhuma mensagem de Telegram autoriza movimentação de fundos. A partilha do estado de execução de volta ao chat é opcional.'
  ] },
  { title: 'Atualizações', paragraphs: [
    'Esta informação poderá ser atualizada quando mudarem de forma relevante as funcionalidades ou os tratamentos. Revisão: 30 de dezembro de 2026.'
  ] },
];
const sectionsEN: readonly Paragraphs[] = [
  { title: 'Data and purposes', paragraphs: [
    'When you send a private message to @FloFiAppBot, FloFi receives your Telegram technical user ID, update ID, timestamp and message content. We use this to reply, prepare DeFi proposals, deduplicate updates, enforce usage limits and maintain short-lived conversation state. Provider identifiers are stored as cryptographic digests; required transient information is encrypted.',
    'If you open FloFi, you may connect a public wallet and prove that you control it with a signature. Strategy, simulation, execution and evidence information is used to present and track operations. Public blockchain transactions may remain visible to anyone and cannot be deleted by FloFi.',
    'The website may process interface preferences and technical session/security data. Never send private keys or recovery phrases to the bot.'
  ] },
  { title: 'Legal bases', paragraphs: [
    'Information needed to respond and provide requested features is processed for service performance or steps requested before a contract, as applicable. Technical identifiers and security records are processed to prevent abuse, fraud and operational errors under legitimate interests, balanced against data-subject rights. Optional notifications require voluntary opt-in.'
  ] },
  { title: 'Telegram channel retention', paragraphs: [
    'Incoming messages and unsent reply content: up to 15 minutes in FloFi transient storage. Temporary conversation state: erased after 30 minutes of inactivity. Encrypted reply address: generally up to 48 hours after the last message; voluntary notification links may extend this.',
    'Content-free technical event records: up to 8 days; content-free audit records: up to 30 days. Inactive conversation records: generally up to 7 days, with exceptions for opt-outs and applicable technical retention.',
    'These periods apply to the FloFi channel, not to Telegram’s own records, public blockchains or every other account, security and execution record maintained by the platform.'
  ] },
  { title: 'Service providers and transfers', id: 'service-providers', paragraphs: [
    'Services may involve Telegram (messages), Vercel (website/functions), Railway (API), PostgreSQL/Neon (application data) and blockchain providers. Only if AI message interpretation is enabled may a model provider such as OpenAI be used. Telegram processes messages under its own policies.',
    'FloFi accounts use Privy as FloFi’s provider for sign-in and embedded wallets: Privy processes your sign-in identifiers (email, Google account, external wallet address) and keeps your embedded wallets’ keys in its own secure environment. A private key you import is typed into FloFi’s page and handed, in your browser, directly to Privy; it is never sent to FloFi’s servers, stored or logged. FloFi stores your Privy user’s public identifier, the identifiers Privy verified, the public addresses and Privy identifiers of your wallets, and your sessions. If you save recipients (Credentials → Saved recipients), FloFi also stores, for your account only, each name you chose and its public address; a saved name is not proof of who controls an address and authorizes nothing. FloFi does not share saved recipients with AI model providers: saved names and addresses are replaced by a neutral marker before a message is sent to a model. You can remove a saved recipient at any time. Deleting your FloFi account erases those at FloFi but not your Privy user or wallets: to have those erased too, first export any wallet you want to keep, then ask through the contact on this page.',
    'Depending on providers and hosting regions, international data transfers may take place, subject to applicable legal safeguards.'
  ] },
  { title: 'Your rights', paragraphs: [
    'Subject to applicable law, you may request access, correction, erasure, restriction, portability or object to processing. Use the contact on this page. You may lodge a complaint with the Portuguese data protection authority (CNPD), at www.cnpd.pt, or another competent authority.',
    'Send STOP to stop Telegram messaging. Conversation state and the reply address are erased, but certain content-free technical records may remain until the stated retention deadlines.'
  ] },
  { title: 'Flight FloFi campaign (/board)', id: 'flight-flofi', paragraphs: [
    'Beta list: when you join the list at flofi.xyz/board, FloFi stores the email you gave (lower-cased), the page language and the version of the notice shown, for the FloFi beta and only for it: to tell you when your group boards and to recognize your account when you sign in with that email. Legal basis: your consent, given by submitting the form, which you may withdraw at any time. FloFi tells you by email when your group boards (see campaign emails below). To limit abuse of the form, a keyed digest (HMAC) of the request’s network (the IPv4 address, or the /64 prefix of an IPv6 address) — never the address itself — is kept for one day.',
    'Boarding pass: when you complete a simulation with your FloFi account during the campaign, FloFi keeps proof of that simulation for two hours (account, run, flow and workflow identifiers, and the simulated route: networks and steps, never amounts) and, when it issues your pass, stores the route (networks and steps, never amounts), your boarding number and, if you give it, your X handle. Your handle and route appear on the public departures board only if you choose it, and you may withdraw that choice at any time. Invites record which account used each code. Legal basis: running the campaign you asked to join and, for the public board, your consent.',
    'Campaign emails (from 9 November 2026): FloFi sends the campaign’s emails itself, from hello@flofi.xyz, through Resend (an email service acting as FloFi’s processor; replies go to the team’s mailbox): a one-time confirmation for earlier Google Forms signups, a confirmation when you join, a reminder the evening before boarding, your group’s boarding link and code, your boarding card, the next flight’s confirmation, the team’s invitations, and updates about the Flight beta that the team writes to one person or a group. For each email FloFi keeps your address, the language, the kind of email and its delivery status (and, for a team update, its subject and text) until 90 days after it was sent or withdrawn; a team update not sent within seven days is withdrawn; an email not yet sent is kept until it is sent, withdrawn or the beta ends. Every campaign email has a one-click unsubscribe: FloFi then stops campaign email to you and records a pseudonymised digest (SHA-256) of your address so it never writes to you again (the same digest is part of each email’s unsubscribe link), and sends you only the boarding link you ask for yourself. That digest is kept to honour your objection, also after erasure and after the beta ends (legal basis: your objection, which FloFi must respect). Your list entry itself stays until the end of the beta or until you ask for its erasure.',
    'Boarding access: your group’s email carries a link (valid 72 hours) and a six-digit code (valid 72 hours from generation); a new code requested on the Board lasts 15 minutes. Link and code are alternatives: using one invalidates the other; FloFi stores only digests of them, never the link or the code. Using one proves you read that address and attaches that list entry to the FloFi account you are signed in with (or, before you sign in, to a cookie in that browser for one day, attached only when you press Board now signed in). It never signs you in, never creates an account and never links a wallet. Tries are limited (a keyed digest of your network and of the address, kept one day).',
    'Public card: your boarding card has its own public page at flofi.xyz/card/… (an unguessable link, not indexed by search engines) that shows the card only: route, steps, seat, date and, if you gave it, your X handle, marked as typed by you and not verified. It never shows your email, wallet or invites. You can ask for the page to be taken down at any time.',
    'Earlier Google Forms signups: FloFi preserves the original address, signup time, language if known, source and consent. Email 0 and other campaign emails respect consent and unsubscribe choices.',
    'Retention and erasure: list entries, with their access links, codes, sessions and pending emails, are deleted at the end of the beta, or earlier on request; your pass, the simulation proof and invite use are deleted with your FloFi account. FloFi also keeps content-free daily counters (campaign events as closed codes, with no identity, address, request or route) for 13 months.'
  ] },
  { title: 'Copilot memory and learning', id: 'copilot-memory', paragraphs: [
    'The Copilot learns in three separate ways. (1) Within a conversation: when you answer one of FloFi’s questions or correct how it read a network, token or action, the rest of that conversation uses it. This stays in the conversation’s temporary state only (in your browser or, on channels, in the encrypted state erased after 30 minutes) and is not kept, except when you keep that conversation in FloFi V2 Conversation history (below): then an open question is kept with it.',
    '(2) Individual memory: when the operator enables it and the applicable legal basis allows it, FloFi may keep, only for that wallet — a wallet you proved in your browser or, when you are signed in to a FloFi account, that account’s only wallet of that network family — (or only for this Telegram/WhatsApp account), what words you use mean (for example “arb sep” for Arbitrum Sepolia) after repeated evidence in your own interactions, and the language you usually write in. We keep the short word, what it means in FloFi’s closed vocabulary, evidence counts and dates, with your identity only as a cryptographic digest; never messages, amounts, addresses, recipients, slippage, balances, signatures or decisions. A learned meaning never selects a real-funds network on its own: FloFi only shows that option first and you decide. Different wallets and different chat accounts are never treated as the same person.',
    'Depending on the legal basis set by the controller, this memory is turned on by you (consent) or stays on until you object (legitimate interest, with the right to object at any time). In Settings → Privacy & memory (or, on channels, with MEMORY, “memory off”, “memory on”, “forget arb”, “forget everything” or STOP) you can see what is kept and how each meaning came to be, turn learning off (which deletes what was learned automatically), delete one item or everything, and download a copy. Unused evidence is deleted after 90 days; an unused meaning after 365 days; content-free statistical events after 90 days. The first time you open the app, FloFi shows a Privacy & Memory notice once. Your answer is kept in a first-party cookie (flofi_privacy_notice) for a year if you agree, or 30 days for “Not now”; agreeing turns learning on, under consent, only for the wallet you use at that moment, and you can withdraw it in Privacy & memory.',
    '(3) Global improvements: separately, and only if you turn on “Help improve FloFi’s shared glossary”, a generalized term (such as “arb sep → Arbitrum Sepolia”) may be suggested to an operator without your identity, and is listed individually only once several people suggest it. Nothing is published by repetition: every entry is reviewed by a person, evaluated automatically and published in a version that can be rolled back. AI models are never trained on your data. Memory never authorizes anything: every proposal shows how your words were read and still needs a simulation, your review and your wallet’s signature.'
  ] },
  { title: 'Conversation history (FloFi V2)', id: 'conversation-history', paragraphs: [
    'In FloFi V2, Recents lists your conversations. Unless you turn on “Keep my conversations” in Settings → Privacy & memory, they stay in this browser tab only and are forgotten when you reload or leave. When you are signed in to a FloFi account and turn it on, FloFi keeps each new conversation in your account so you can reopen it on any device: its title, your messages and FloFi’s replies, and its plan with, at most, one open question FloFi asked to complete it (for example a missing amount, network or destination). It is off by default, and FloFi does not upload conversations from before you turned it on, or from a visit before you signed in, unless you choose to keep them.',
    'This browser also remembers, separately for each FloFi account, the last workflow you built on the Canvas or ran in FloFi V2, so your next visit can continue it: its steps, with their amounts and recipients, and the conversation it belongs to, never the messages. Without signing in, it is one and the same for everyone who uses this browser signed out: on a shared device, start a new conversation before you leave. It stays on this device for up to 30 days (after that, it is removed as soon as FloFi V2 is opened here again) and is removed when you start a new conversation, sign out or delete the account. A plan made in the chat that never ran is forgotten with its conversation, unless you keep your conversations.',
    'FloFi never keeps a message that may contain a private key, recovery phrase or other secret, nor anything that could authorize, sign or execute an operation (a Review binding, a quote, an approval, a signature or a wallet request); a Review summary FloFi showed in the chat is kept as part of the conversation\'s text. Reopening a conversation never simulates, approves, signs or sends anything: a reopened plan must be simulated and reviewed again, and you still confirm any operation in your own wallet.',
    'Titles, messages and plans are encrypted by FloFi before they are stored, with a key FloFi holds on its servers; FloFi\'s systems open them only to show them to your signed-in account. Stored without encryption: when each conversation was created and last active, how many messages it has, whether and when you pinned or renamed it, when each message was kept, and your choice itself. Search in Recents looks at titles only. Keeping conversations is not used to personalize FloFi, train models, profile you or feed Copilot learning, which remain governed only by their own settings above.',
    'Your conversations are kept until you delete them, with no automatic expiry. Turning history off stops keeping new conversations and deletes nothing. You can rename, pin and delete a conversation, and download (JSON) or delete all of them in Settings → Privacy & memory; deleting your FloFi account deletes them too. Deleting a conversation does not affect saved plans, execution records or operations in progress. The download holds everything kept of each conversation. After a deletion, encrypted copies may remain in the database provider\'s backups and database copies until they expire or are deleted.'
  ] },
  { title: 'Private transfer messages', id: 'transfer-messages', paragraphs: [
    'When you send tokens with FloFi you can write an optional private message. It never goes on the blockchain: it is not in the transaction, its data or a Solana memo, and it is not part of the workflow, a saved plan or a link. In a chat request, the message is taken out of the text before the assistant reads it.',
    'FloFi keeps the message encrypted, with a key it holds on its servers, together with your execution of that transfer, the sending and receiving wallets, the network and, once confirmed, the transaction. Only the wallet that sent it can read it and, once the transfer is confirmed, the wallet that received it — verified in this browser or linked to the signed-in FloFi account, even if the recipient creates their account later.',
  ] },
  { title: 'Support, operator access and audit', id: 'support-audit', paragraphs: [
    'To diagnose and recover an execution you started (for example, to check whether a transaction reached the network), authorized FloFi operators — administrators granted by wallet, with a read-only or operator role — can open that execution’s records: status, attempts, transaction hashes, error codes and timeline. They never see a private key, cannot sign or submit transactions for you, and recovery actions only re-run read-only checks on the network or evidence archiving.',
    'To keep that access accountable, FloFi keeps an audit trail: who acted, when, the action, the execution reference and the outcome. Searches by wallet address store only the identifier type and a keyed fingerprint (never the address), under a key that changes every quarter. Since 15 November 2026, operator notes and recovery reasons are stored separately from the audit record (earlier ones remain inside it) and must not contain personal data.',
    'Proposed periods: notes and reasons, 12 months; search fingerprints, 12 months after the quarter ends (by destroying that quarter’s key); the audit record of actions on an execution follows the execution record (proposed maximum of 5 years). These periods and the legal basis (legitimate interest in securing and supporting the service and in answering disputes about executions) are under legal review and are not enforced automatically yet; until then the records are kept. Database backups keep deleted data until their own window passes.',
    'You can request access to these records, correction (through a correcting note), erasure where no legitimate retention purpose applies (for example an open dispute or a legal obligation) and objection by writing to flofi.xyz@gmail.com. Each request is verified and recorded; public blockchain transactions cannot be erased by anyone.'
  ] },
  { title: 'Execution history and deletion', id: 'execution-history', paragraphs: [
    'The records of an execution you start, including a single-card operation confirmed with one wallet approval, are kept as financial records: wallet, strategy (assets, amounts and any recipient), states, codes and, where there are any, transaction hashes. They follow the proposed period and legal review described above for execution records; until then they are kept. Archive only hides a record from your History.',
    'Delete in History removes a single-card attempt entirely only when FloFi can prove nothing was sent: the attempt ended before any wallet request existed, or your wallet rejected the request and FloFi verified on the blockchain, after the request’s expiry, that it was never sent. Any attempt that was signed, sent, pending, uncertain, partial or completed is kept as financial evidence and can only be archived.',
    'After a deletion, FloFi keeps a minimal, permanent record of it (the attempt and approval identifiers, the public wallet address, the kind of deletion, the final state and the dates), with no strategy, amounts, recipients or hashes, so that the deletion is final and data-subject requests can be answered. That record is part of the legal review above. Database backups keep deleted data until their own window passes.'
  ] },
  { title: 'Buying crypto with money', id: 'add-funds', paragraphs: [
    'When you add funds, the payment is made on the page of a payment company, today MoonPay, reached through Privy. That company is responsible for the payment, for checking your identity and for the documents it asks for, under its own terms and privacy policy. FloFi never receives your documents, your bank details or your money. To check whether the payment is available while you fill in the form, and to open it, Privy and MoonPay receive the amount, the asset, the network and the wallet address shown there. This is in addition to the providers listed in section 5.',
    `FloFi keeps, with your account, the amount and currency, the payment method, the asset, the network, the wallet, the payment references, its dates and state and, when the funds arrive, the amount received and the transaction hash. This is to follow the purchase and tell you when it arrives. It is erased ${RAMP_KEPT_DAYS} days after the last change of the purchase, or when you delete your FloFi account. The transfer itself is on the blockchain, which is public and cannot be erased by anyone.`
  ] },
  { title: 'Scheduled payments on Solana', id: 'scheduled-solana-payments', paragraphs: [
    'When you schedule payments on Solana, your wallet signs each of them in advance. FloFi keeps those signed payments encrypted until each one is due, so it can send them on the day you chose. A stored signature is good only for the payment you signed: it cannot change the amount, the asset, the recipient or the network. Cancelling the plan erases the signed payments not sent yet, and deleting your FloFi account erases those of the account and of the wallets linked to it.',
    'The plan data (your wallet and recipient addresses, asset, amount, dates and state) is kept until its deposits are recovered and for 90 days after that. A plan made without an account belongs only to the wallet that signed it. Payments already sent are on the blockchain, which is public and cannot be erased by anyone.'
  ] },
  { title: 'Wallet security and financial authorization', paragraphs: [
    'The bot only prepares proposals. Any operation requires the user to open FloFi, prove wallet control, obtain a fresh simulation, review the Strategy Manifest and explicitly sign using their own wallet. No Telegram message can authorize a transfer. Sharing execution status with the chat is optional.'
  ] },
  { title: 'Updates', paragraphs: [
    'This notice may be updated when features or processing change materially. Reviewed 30 December 2026.'
  ] },
];
function Policy({ lang, heading, sections }: { lang: 'pt' | 'en'; heading: string; sections: readonly Paragraphs[] }) {
  return <section id={lang} className={styles.language} lang={lang === 'pt' ? 'pt-BR' : 'en'} aria-labelledby={'heading-' + lang}>
    <h2 id={'heading-' + lang} className={styles.languageTitle}>{heading}</h2>
    {sections.filter(section => section.id !== 'add-funds' || rampsConfigured(process.env)).map((section, i) => <section key={section.title} {...section.id ? { id: section.id } : {}}>
      <h3 className={styles.sectionTitle}>{`15.${i + 1}. ${section.title}`}</h3>
      {section.paragraphs.map((paragraph, j) => <p key={j}>{paragraph}</p>)}
    </section>)}
  </section>;
}
export default async function PrivacyPage() {
  const language = await siteLanguage(), PT = language === 'PT';
  const contact = getContact();
  const controller = (process.env.FLOFI_PRIVACY_CONTROLLER_NAME ?? '').trim();
  return <div className={styles.page} lang={PT ? 'pt-BR' : 'en'}>
    <a className={styles.skip} href="#main">{PT ? 'Ir para o conteúdo' : 'Skip to content'}</a>
    <header className={styles.header}>
      <a className={styles.brand} href="/" aria-label={PT ? 'FloFi — início' : 'FloFi — home'}>
        <Image src="/brand/flofi-wordmark-light.png" width={118} height={45} alt="FloFi" priority />
      </a>
      <nav className={styles.headerNav} aria-label={PT ? 'Navegação' : 'Navigation'}>
        <a href="/terms">{PT ? 'Termos' : 'Terms'}</a><a href="/">← FloFi</a><LanguageSwitch language={language} label={PT ? 'Idioma' : 'Language'}/>
      </nav>
    </header>
    <main id="main" className={styles.main}>
      <div className={styles.hero}>
        <span className={styles.kicker}>{PT ? 'FLOFI / PRIVACIDADE' : 'FLOFI / PRIVACY'}</span>
        <h1>{PT ? 'Política de Privacidade' : 'Privacy Policy'}</h1>
        <p>{PT ? 'Beta da FloFi · Versão de 30 de dezembro de 2026' : 'FloFi beta · Version of December 30, 2026'}</p>
      </div>
      <div className={styles.language}>
        {process.env.FLOFI_CLOAK_REVISION && <section id="cloak">
          <h2 className={styles.sectionTitle}>Cloak · Solana Mainnet</h2>
          <p>{PT
            ? 'O navegador usa a assinatura da carteira para abrir a conta privada e criptografar o histórico sincronizado. A FloFi guarda registros criptografados e dados de agendamento, como horários e estado. Use a mesma conta e carteira em outro dispositivo. Apagar o histórico não cancela agendamentos e pode impedir a detecção de pagamentos duplicados.'
            : 'Your browser uses a wallet signature to unlock the private account and encrypt synced history. FloFi stores encrypted records and schedule metadata such as times and status. Use the same account and wallet on another device. Deleting history leaves schedules in place and can prevent duplicate payment detection.'}</p>
          <p>{PT
            ? 'Isso não garante anonimato. Depósitos, saques e saídas de swaps têm uma parte pública. A FloFi e os provedores de RPC podem relacionar leituras à sua conta pelo endereço de rede, horário ou carteira. O Cloak processa consultas e envios, a Jupiter recebe dados da cotação e a Privy processa assinaturas da Carteira FloFi. Informe dados confidenciais apenas na área privada da FloFi.'
            : 'This does not guarantee anonymity. Deposits, withdrawals and swap outputs have a public side. FloFi and RPC providers can link reads to your account through network address, timing or wallet. Cloak processes scans and submissions, Jupiter receives quote parameters and Privy handles FloFi Wallet signatures. Enter confidential details only in the private FloFi interface.'}</p>
          <a href={`https://github.com/FloFi-xyz/FloFi/tree/${process.env.FLOFI_CLOAK_REVISION}`}>{PT ? 'Código-fonte' : 'Source code'}</a>
          {' · '}<a href={`https://github.com/FloFi-xyz/FloFi/blob/${process.env.FLOFI_CLOAK_REVISION}/THIRD_PARTY_NOTICES.md`}>{PT ? 'Licenças' : 'Licenses'}</a>
        </section>}
        {approvedSections[language].map((section, index) => <section key={section.title} aria-labelledby={`privacy-${index + 1}`}>
          <h2 id={`privacy-${index + 1}`} className={styles.sectionTitle}>{section.title}</h2>
          <p>{section.body}</p>
          {index === 9 && <><p>{PT
            ? 'Salvamos a sua escolha neste navegador por um ano. Se aceitar a análise opcional, cookies próprios HttpOnly (flofi_measure, a sua autorização, e flofi_measure_state, por um ano; flofi_measure_runs, por 12 horas; flofi_measure_internal, por um ano, só em navegadores onde uma conta da equipe da FloFi entrou, para não contar visitas sem login feitas ali) vinculam visitas, campanhas e login à simulação, autorização, envio e conclusão de workflows web das suas carteiras vinculadas na Mainnet, criados enquanto esta página estava aberta. Enviamos ao PostHog, na região de hospedagem do projeto da FloFi (UE ou EUA), apenas códigos pseudônimos, a origem da campanha e as etapas, sem endereços, e-mails, valores, hashes, URLs ou gravação da sessão. Os eventos ficam no PostHog pelo prazo de retenção do projeto da FloFi e são apagados a pedido. Pode recusar ou retirar o consentimento aqui a qualquer momento: a retirada interrompe a coleta futura.'
            : 'We keep your choice in this browser for one year. If you accept optional analytics, first-party HttpOnly cookies (flofi_measure, your grant, and flofi_measure_state, for one year; flofi_measure_runs, for 12 hours; flofi_measure_internal, for one year, only in browsers where a FloFi team account signed in, so signed-out visits made there are not counted) link visits, campaigns and sign-in with the simulation, authorization, submission and completion of web workflows from your linked Mainnet wallets created while this page was open. We send PostHog, in the hosting region of FloFi’s project (EU or US), only pseudonymous identifiers, the campaign source and the stages, without addresses, emails, amounts, hashes, URLs or session recordings. Events stay in PostHog for the retention period of FloFi’s project and are deleted on request. Decline or withdraw here at any time: withdrawal stops future collection.'}</p>
            <ChangeCookies label={PT ? 'Alterar preferências de cookies' : 'Change cookie preferences'}/></>}
          {index === 0 && controller ? <p><strong>{PT ? 'Operador legal:' : 'Legal controller:'}</strong> {controller}</p> : null}
          {index === 0 && contact ? <p><strong>{PT ? 'Contato adicional de privacidade:' : 'Additional privacy contact:'}</strong> <a href={contact.href} rel="noopener noreferrer">{contact.label}</a></p> : null}
        </section>)}
      </div>
      {PT ? <Policy lang="pt" heading="15. Informações detalhadas sobre os serviços" sections={sectionsPT}/> : <Policy lang="en" heading="15. Detailed information about the services" sections={sectionsEN}/>}
    </main>
    <footer className={styles.footer}><span>© FloFi</span><span><a href="/">{PT ? 'Início' : 'Home'}</a><a href="/board">Flight FloFi</a><a href="/terms">{PT ? 'Termos' : 'Terms'}</a><a href="#main">{PT ? 'Topo ↑' : 'Top ↑'}</a></span></footer>
  </div>;
}
