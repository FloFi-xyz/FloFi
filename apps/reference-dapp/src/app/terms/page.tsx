// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from 'next';
import Image from 'next/image';
import { LanguageSwitch } from '../../components/flight/language-switch';
import { siteLanguage } from '../../components/site/site-language';
import styles from '../privacy/privacy.module.css';

/** Supplied Flight FloFi canvas, section 05. The unsupported per-route maximum is omitted; see the build report. */
const sections = {
  "EN": [
    {
      "title": "1. Who we are and acceptance",
      "body": "These Terms govern your use of FloFi (flofi.xyz and related services), a project built by the FloFi founding team (\"FloFi\"). By joining the beta or running any route, you confirm that you have read and accept these Terms and the Privacy Policy. If you do not agree, do not use FloFi."
    },
    {
      "title": "2. What FloFi does",
      "body": "FloFi is software that turns a request you write into a plan of steps across third-party protocols and networks, and simulates that plan before you decide. FloFi does not execute anything on its own: a transaction only happens if you review it and sign it in your own wallet."
    },
    {
      "title": "3. What FloFi is not",
      "body": "FloFi does not hold your keys, funds or assets, and has no access to them. FloFi is not a broker, bank, payment institution, asset manager or investment adviser, and nothing on FloFi is investment advice, an offer of any asset or a promise of returns."
    },
    {
      "title": "4. Beta on mainnet",
      "body": "The beta runs on real networks (mainnet), with real assets. It is a test version: it may have bugs, be unavailable, change or end at any time. Only routes and contracts approved by FloFi can be used."
    },
    {
      "title": "5. Your wallet, your decisions",
      "body": "You alone are responsible for your wallet, keys and recovery phrases, and for every transaction you sign. Check each step, amount, network, fee and address before signing. Blockchain transactions are generally irreversible."
    },
    {
      "title": "6. Risks",
      "body": "By using FloFi you acknowledge risks including: bugs or exploits in smart contracts, bridges and protocols; price movements and slippage; variable network fees; bridge delays or failures; network congestion or outages; and total or partial loss of assets. The simulation shows the expected result based on data available at that moment and does not guarantee price, amount received or outcome."
    },
    {
      "title": "7. Third-party services",
      "body": "Routes use third-party protocols, bridges, wallets, data providers and networks that FloFi does not control. Using them is also subject to their own terms. FloFi is not responsible for their failures, changes or downtime."
    },
    {
      "title": "8. Fees",
      "body": "FloFi charges a fee of 0.80% of the eligible amount you bring into an operation, only on operations where charging it is supported and active. It is part of the operation’s own transaction: taken out of the amount in a swap or deposit, or added on top of a transfer, so the recipient receives the exact amount. The Review shows the fee and its amount before you sign; an automation shows it before you authorize it. In a workflow you sign step by step, each step is an operation of its own and may carry its own fee. Network (gas) fees and third-party protocol and bridge fees are separate. They are paid by you and are shown in the simulation whenever available."
    },
    {
      "title": "9. Invites, Founding Member and card",
      "body": "Invites, the Founding Member badge, seat numbers and the boarding card have no monetary value, are not digital assets, grant no right to any payment, token or stake, and may not be sold. The card may show the handle you enter and your route, never amounts or wallet addresses, and stays on a public page until you ask us to remove it. FloFi may cancel invites or access used abusively."
    },
    {
      "title": "10. Eligibility and prohibited use",
      "body": "You must be 18 or older with legal capacity, and not on a sanctions list or in a jurisdiction where use is prohibited. You may not use FloFi for illegal activity, money laundering or fraud, to get around beta limits, or to harm FloFi or others."
    },
    {
      "title": "11. Intellectual property",
      "body": "The FloFi brand, the flight-attendant droplet, the campaign visuals and the software belong to FloFi or its licensors, under the project licenses. You may share your boarding card."
    },
    {
      "title": "12. Liability",
      "body": "To the fullest extent permitted by law, FloFi is not liable for losses arising from decisions and transactions you sign, from the risks above or from third-party services. Nothing in these Terms limits rights you have under the Brazilian Consumer Defense Code or other applicable law."
    },
    {
      "title": "13. Privacy",
      "body": "Your data (email, the handle you enter, connected wallet and product usage) is handled under the Privacy Policy and Brazil's LGPD. You can request access, correction or deletion through the contact below."
    },
    {
      "title": "14. Changes and termination",
      "body": "FloFi may change these Terms, with notice on the site and, for material changes, by email. You can stop using FloFi at any time, and FloFi may suspend or end access for anyone who breaches these Terms."
    },
    {
      "title": "15. Governing law",
      "body": "These Terms are governed by Brazilian law. Consumers may sue in the courts of their home city."
    },
    {
      "title": "16. Contact",
      "body": "flofi.xyz@gmail.com · Version of January 1, 2027."
    }
  ],
  "PT": [
    {
      "title": "1. Quem somos e aceite",
      "body": "Estes Termos regem o uso da FloFi (flofi.xyz e serviços relacionados), um projeto desenvolvido pela equipe fundadora da FloFi (\"FloFi\"). Ao entrar no beta ou executar qualquer rota, você declara que leu e aceita estes Termos e a Política de Privacidade. Se não concordar, não use a FloFi."
    },
    {
      "title": "2. O que a FloFi faz",
      "body": "A FloFi é um software que transforma um pedido escrito por você em um plano de passos em protocolos e redes de terceiros, e simula esse plano antes de você decidir. A FloFi não executa nada por conta própria: toda transação só acontece se você revisar e assinar na sua própria carteira."
    },
    {
      "title": "3. O que a FloFi não é",
      "body": "A FloFi não guarda suas chaves, seus fundos nem seus ativos, e não tem acesso a eles. A FloFi não é corretora, banco, instituição de pagamento, gestora ou consultora de investimentos, e nada na FloFi é recomendação de investimento, oferta de ativo ou promessa de rendimento."
    },
    {
      "title": "4. Beta em mainnet",
      "body": "O beta usa redes reais (mainnet), com ativos reais. É uma versão de teste: pode ter falhas, ficar indisponível, mudar ou ser encerrada a qualquer momento. Só rotas e contratos aprovados pela FloFi podem ser usados."
    },
    {
      "title": "5. Sua carteira, suas decisões",
      "body": "Você é a única pessoa responsável pela sua carteira, suas chaves, frases de recuperação e por cada transação que assina. Confira cada passo, valor, rede, taxa e endereço antes de assinar. Transações em blockchain são, em regra, irreversíveis."
    },
    {
      "title": "6. Riscos",
      "body": "Ao usar a FloFi você reconhece, entre outros, estes riscos: falhas ou ataques em contratos inteligentes, bridges e protocolos; variação de preço e slippage; taxas de rede variáveis; atrasos ou falhas de bridges; congestionamento ou interrupção de redes; perda total ou parcial dos ativos. A simulação mostra o resultado esperado com base nos dados disponíveis no momento e não garante preço, valor recebido nem resultado."
    },
    {
      "title": "7. Serviços de terceiros",
      "body": "As rotas usam protocolos, bridges, carteiras, provedores de dados e redes de terceiros, que a FloFi não controla. O uso desses serviços também segue os termos de cada um. A FloFi não responde por falhas, mudanças ou indisponibilidade desses serviços."
    },
    {
      "title": "8. Taxas",
      "body": "A FloFi cobra uma taxa de 0,80% do valor elegível que você coloca em uma operação, somente nas operações em que a cobrança é suportada e está ativa. Ela faz parte da própria transação da operação: sai do valor em uma troca ou depósito, ou é somada a uma transferência, para que o destinatário receba o valor exato. A revisão mostra a taxa e o valor dela antes de você assinar; uma automação mostra antes de você autorizar. Em um fluxo assinado etapa por etapa, cada etapa é uma operação própria e pode ter a sua taxa. Taxas de rede (gás) e taxas de protocolos e bridges de terceiros são separadas. Elas são pagas por você e aparecem na simulação sempre que disponíveis."
    },
    {
      "title": "9. Convites, Founding Member e cartão",
      "body": "Convites, o selo Founding Member, a numeração de assento e o cartão de embarque não têm valor monetário, não são ativos digitais, não dão direito a nenhum pagamento, token ou participação, e não podem ser vendidos. O cartão pode mostrar o @ que você informar e a sua rota, nunca valores ou endereço de carteira, e fica numa página pública até você pedir a remoção. A FloFi pode cancelar convites ou acessos usados de forma abusiva."
    },
    {
      "title": "10. Quem pode usar e usos proibidos",
      "body": "Para usar a FloFi você precisa ter 18 anos ou mais e capacidade legal, e não pode estar em lista de sanções nem em jurisdição onde o uso seja proibido. É proibido usar a FloFi para atividade ilegal, lavagem de dinheiro, fraude, para burlar limites do beta ou para prejudicar a FloFi ou outras pessoas."
    },
    {
      "title": "11. Propriedade intelectual",
      "body": "A marca FloFi, a gota comissária, o visual da campanha e o software pertencem à FloFi ou a seus licenciadores, nos termos das licenças do projeto. Você pode compartilhar o seu cartão de embarque."
    },
    {
      "title": "12. Responsabilidade",
      "body": "Na máxima extensão permitida pela lei, a FloFi não responde por perdas decorrentes de decisões e transações assinadas por você, de riscos descritos acima ou de serviços de terceiros. Nada nestes Termos limita direitos que o Código de Defesa do Consumidor e a legislação brasileira garantem a você."
    },
    {
      "title": "13. Privacidade",
      "body": "O tratamento dos seus dados (e-mail, @ informado, carteira conectada e uso do produto) segue a Política de Privacidade e a LGPD. Você pode pedir acesso, correção ou exclusão pelo contato abaixo."
    },
    {
      "title": "14. Mudanças e encerramento",
      "body": "A FloFi pode mudar estes Termos, avisando no site e, se houver mudança relevante, por e-mail. Você pode parar de usar a FloFi a qualquer momento, e a FloFi pode suspender ou encerrar o acesso de quem violar estes Termos."
    },
    {
      "title": "15. Lei e foro",
      "body": "Estes Termos seguem a lei brasileira. O consumidor pode usar o foro do seu domicílio."
    },
    {
      "title": "16. Contato",
      "body": "flofi.xyz@gmail.com · Versão de 1º de janeiro de 2027."
    }
  ]
} as const;

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  const PT = await siteLanguage() === 'PT';
  return { title: PT ? 'Termos de Uso | FloFi' : 'Terms of Use | FloFi',
    description: PT ? 'Termos de Uso do beta FloFi, carteiras, rotas e riscos DeFi.' : 'Terms of Use for the FloFi beta, wallets, routes and DeFi risks.',
    alternates: { canonical: 'https://flofi.xyz/terms' } };
}
export default async function TermsPage() {
  const language = await siteLanguage(), PT = language === 'PT';
  return <div className={styles.page} lang={PT ? 'pt-BR' : 'en'}>
    <a className={styles.skip} href="#main">{PT ? 'Ir para o conteúdo' : 'Skip to content'}</a>
    <header className={styles.header}>
      <a className={styles.brand} href="/" aria-label={PT ? 'FloFi — início' : 'FloFi — home'}><Image src="/brand/flofi-wordmark-light.png" width={118} height={45} alt="FloFi" priority/></a>
      <nav className={styles.headerNav} aria-label={PT ? 'Navegação' : 'Navigation'}>
        <a href="/privacy">{PT ? 'Privacidade' : 'Privacy'}</a><a href="/">← FloFi</a><LanguageSwitch language={language} label={PT ? 'Idioma' : 'Language'}/>
      </nav>
    </header>
    <main id="main" className={styles.main}>
      <div className={styles.hero}>
        <span className={styles.kicker}>FLOFI / {PT ? 'TERMOS' : 'TERMS'}</span>
        <h1>{PT ? 'Termos de Uso' : 'Terms of Use'}</h1>
        <p>{PT ? 'Beta da FloFi · Versão de 1º de janeiro de 2027' : 'FloFi beta · Version of January 1, 2027'}</p>
      </div>
      <div className={styles.language}>
        {sections[language].map((section, index) => <section key={section.title} id={index === 5 ? "risks" : undefined} aria-labelledby={`terms-${index + 1}`}>
          <h2 id={`terms-${index + 1}`} className={styles.sectionTitle}>{section.title}</h2>
          <p>{index === 12 ? <>{section.body} <a href="/privacy">{PT ? 'Política de Privacidade' : 'Privacy Policy'}</a></> : section.body}</p>
        </section>)}
      </div>
    </main>
    <footer className={styles.footer}><span>© FloFi</span><span><a href="/board">Flight FloFi</a><a href="/privacy">{PT ? 'Privacidade' : 'Privacy'}</a><a href="#main">{PT ? 'Topo ↑' : 'Top ↑'}</a></span></footer>
  </div>;
}
