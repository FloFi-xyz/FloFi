// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what FloFi says about a person's account in the chat, in both languages, and the content-free line a model may read of each of those messages. The names, addresses
 * and plans are the person's own: they are in the message and on its card, never in the recall. Every sentence about a change is said after the service answered (`accountDone`, `accountProblem`).
 */
import { say } from '../automations/expression';
import type { Language } from '../i18n/language';
import type { AccountPage, AccountWrite, AccountAsk, PlanLeft } from './account-actions';
import type { SavedRecipientEcosystem } from './saved-recipients';
import type { SwapMade } from './last-swap';

type Area = 'RECIPIENTS' | 'WALLETS' | 'PLANS';
type Words = readonly [en: string, pt: string];
/** What a model may read of these messages when the conversation goes back to it: what kind of thing happened, never what was in it. */
export const ACCOUNT_RECALL = Object.freeze({
  SHOWN: 'Flofi showed the user what they asked for of their own account. It is private and is not repeated here.', NOTHING: 'Flofi said there is nothing like that in the user\'s account.',
  REPEAT: 'Flofi showed the user their last swap, which is private, and a button that prepares the same one again. Nothing was prepared yet.',
  EXISTS: 'Flofi said that address is already saved, under a name of the user\'s own.', ALREADY: 'Flofi said it is already that way.', PAGE: 'Flofi showed the user a button that opens the page they asked for.',
  CARD: 'Flofi showed the user a card with the change they asked for. Only the button on it does it, and its contents are private.', CHOICE: 'Flofi asked the user to choose on the screen which one they mean.',
  ASKED: 'Flofi asked the user for what is missing or not valid in a request about their account.', REFUSED: 'Flofi said why it could not do that in the user\'s account. Nothing was changed.',
  FAILED: 'Flofi could not do what the user asked in their account, and said why.', UNKNOWN: 'Flofi could not confirm whether the change was made, and said so.' });
/** One for each change. For a model alone, in English like the ones above, and never shown to a person. */
const DONE_RECALL = Object.freeze({ RECIPIENT_SAVE: 'Flofi saved the contact the user asked for.', RECIPIENT_RENAME: 'Flofi renamed the contact.', RECIPIENT_CHANGE_ADDRESS: 'Flofi changed the address of the contact.',
  RECIPIENT_REMOVE: 'Flofi removed the contact.', WALLET_SELECT: 'Flofi now shows the wallet the user chose.', WALLET_RENAME: 'Flofi renamed the wallet.', WALLET_REMOVE: 'Flofi removed the wallet from its list.', WALLET_CONNECT: 'The user connected a wallet.',
  PLAN_SAVE: 'Flofi saved the plan.', PLAN_RENAME: 'Flofi renamed the plan.', PLAN_DUPLICATE: 'Flofi saved a copy of the plan.', PLAN_ARCHIVE: 'Flofi archived the plan.', PLAN_DELETE: 'Flofi deleted the plan.',
  PLAN_OPEN: 'Flofi opened a saved plan of the user on the Canvas.', PLAN_PREPARE: 'Flofi opened a saved plan of the user to simulate it. The user reviews and signs it.', PLAN_NEW: 'Flofi started a new plan.',
  LANGUAGE: 'Flofi changed the language of the app.', THEME: 'Flofi changed the theme of the app.' }) satisfies Readonly<Record<AccountWrite['op'], string>>;
export const accountRecall = (write: Pick<AccountWrite, 'op'>): string => DONE_RECALL[write.op];

const ECOSYSTEM: Readonly<Record<SavedRecipientEcosystem, 'EVM' | 'Solana' | 'Bitcoin'>> = Object.freeze({ EVM: 'EVM', SOLANA: 'Solana', BITCOIN: 'Bitcoin' });
const an = (ecosystem: SavedRecipientEcosystem): string => ecosystem === 'EVM' ? 'an EVM' : `a ${ECOSYSTEM[ecosystem]}`;
const quoted = (name: string): string => `“${name}”`;
const listed = (names: readonly string[]): string => names.slice(0, 3).map(quoted).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '');
const NOUN: Readonly<Record<Area, readonly [one: Words, all: Words]>> = { RECIPIENTS: [['saved contact', 'contato salvo'], ['saved contacts', 'contatos salvos']], WALLETS: [['wallet', 'carteira'], ['wallets', 'carteiras']], PLANS: [['saved plan', 'plano salvo'], ['saved plans', 'planos salvos']] };
const PAGES: Readonly<Record<AccountPage, Words>> = Object.freeze({ PORTFOLIO: ['Portfolio', 'Portfólio'], SAVED_PLANS: ['Saved plans', 'Planos salvos'], AUTOMATIONS: ['Automations', 'Automações'], GUARDIANS: ['Guardians', 'Guardiões'],
  ASSISTANTS: ['Connected assistants', 'Assistentes conectados'], ACTIVITY: ['Activity', 'Atividade'], WALLETS: ['Wallets', 'Carteiras'], CONTACTS: ['Saved contacts', 'Contatos salvos'], CARDS: ['Cards', 'Cartões'], CREATE_WALLET: ['Create wallet', 'Criar carteira'],
  IMPORT_WALLET: ['Import wallet', 'Importar carteira'], EXPORT_KEY: ['Export a key', 'Exportar uma chave'], SIGN_IN_METHODS: ['Sign-in methods', 'Métodos de login'], PASSKEYS: ['Passkeys', 'Passkeys'], NOTIFICATIONS: ['Notifications', 'Notificações'],
  PRIVACY_AND_MEMORY: ['Privacy and memory', 'Privacidade e memória'], SETTINGS: ['Settings', 'Configurações'], DELETE_ACCOUNT: ['My account', 'Minha conta'], SUPPORT: ['Support', 'Suporte'], DEVELOPERS: ['Developers', 'Desenvolvedores'] });
/** What a page needs said beside its button, when its name does not say it. */
const PAGE_NOTE: Partial<Readonly<Record<AccountPage, Words>>> = { EXPORT_KEY: ['A key is only shown on the export screen. Never paste one here.', 'Uma chave só aparece na tela de exportação. Nunca cole uma aqui.'],
  IMPORT_WALLET: ['A key is only typed on the import screen. Never paste one here.', 'Uma chave só é digitada na tela de importação. Nunca cole uma aqui.'], DELETE_ACCOUNT: ['Deleting your account is done there, by you.', 'Excluir a conta é feito lá, por você.'] };

export const accountPageLabel = (page: AccountPage, language: Language): string => say(language, ...PAGES[page]);
export const accountText = {
  ecosystem: ECOSYSTEM,
  unnamed: (language: Language) => say(language, 'Unnamed plan', 'Plano sem nome'),
  when: (iso: string, language: Language) => { const at = new Date(iso); return Number.isNaN(at.getTime()) ? '' : new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en', { dateStyle: 'medium' }).format(at); },
  /** The name of a copy nobody named, within the length a plan's name may have. */
  copyOf: (name: string, max: number, language: Language) => { const mark = say(language, ' (copy)', ' (cópia)'); return [...name].reduce((kept, char) => kept.length + char.length + mark.length <= max ? kept + char : kept, '').trimEnd() + mark; },
  // Which one
  which: (area: Area, how: 'PART' | 'MISSING' | 'UNKNOWN' | 'GONE', items: readonly { readonly label: string }[], language: Language): string => {
    if (!items.length) return accountText.empty(area, null, language);
    const [one] = NOUN[area], noun = say(language, ...one);
    if (how === 'PART' && items.length === 1) return say(language, `Do you mean ${quoted(items[0]!.label)}?`, `Você quer dizer ${quoted(items[0]!.label)}?`);
    if (how === 'UNKNOWN') return say(language, `There is no ${noun} like that. Which one do you mean?`, `Não há ${noun} assim. Qual você quer dizer?`);
    if (how === 'GONE') return say(language, `That ${noun} is not there any more. Which one do you mean?`, area === 'WALLETS' ? 'Essa carteira não está mais aqui. Qual você quer dizer?' : `Esse ${noun} não está mais aqui. Qual você quer dizer?`);
    return say(language, `Which ${noun}?`, `Qual ${noun}?`);
  },
  here: (area: Area, language: Language) => area === 'RECIPIENTS' ? say(language, 'Here is that contact.', 'Aqui está esse contato.') : area === 'WALLETS' ? say(language, 'Here is that wallet.', 'Aqui está essa carteira.') : say(language, 'Here is that plan.', 'Aqui está esse plano.'),
  /** `wallet`: whose plans were read, said when another wallet is connected too. */
  count: (area: Area, total: number, wallet: string | null, language: Language, unread = false) => { const noun = say(language, ...NOUN[area][total === 1 ? 0 : 1]);
    return [say(language, `You have ${total} ${noun}${wallet ? ` in wallet ${wallet}` : ''}.`, `Você tem ${total} ${noun}${wallet ? ` na carteira ${wallet}` : ''}.`), ...unread ? [accountText.walletsUnread(language)] : []].join(' '); },
  empty: (area: Area, about: string | null, language: Language, unread = false): string => unread ? accountText.walletsUnread(language) : area === 'RECIPIENTS' ? say(language, 'You have no saved contacts yet. Tell me a name and an address to save one.', 'Você ainda não tem contatos salvos. Diga um nome e um endereço para salvar.')
    : area === 'WALLETS' ? say(language, `You have no ${about ? `${ECOSYSTEM[about as SavedRecipientEcosystem]} ` : ''}wallet here yet.`, `Você ainda não tem carteira${about ? ` ${ECOSYSTEM[about as SavedRecipientEcosystem]}` : ''} aqui.`)
    : say(language, `You have no saved plans${about ? ` in wallet ${about}` : ''} yet.`, `Você ainda não tem planos salvos${about ? ` na carteira ${about}` : ''}.`),
  walletsUnread: (language: Language) => say(language, 'The wallets of your account could not be read now.', 'As carteiras da sua conta não puderam ser lidas agora.'),
  // Contacts
  recipientsClosed: (state: 'SIGNED_OUT' | 'UNAVAILABLE' | 'UNREAD', language: Language) => state === 'SIGNED_OUT' ? say(language, 'Sign in to save and use contacts.', 'Entre na sua conta para salvar e usar contatos.')
    : state === 'UNAVAILABLE' ? say(language, 'Saved contacts are not available here yet.', 'Contatos salvos ainda não estão disponíveis aqui.') : say(language, 'Your contacts could not be read now. Try again in a moment.', 'Seus contatos não puderam ser lidos agora. Tente de novo em instantes.'),
  askAddress: (language: Language) => say(language, 'What is the address? Paste it in full.', 'Qual é o endereço? Cole ele completo.'),
  askAddressAgain: (language: Language) => say(language, 'I did not find that address in your messages. Paste it in full.', 'Não encontrei esse endereço nas suas mensagens. Cole ele completo.'),
  notAnAddress: (language: Language) => say(language, 'That is not an EVM, Solana or Bitcoin address. Check it and paste it in full.', 'Isso não é um endereço EVM, Solana ou Bitcoin. Confira e cole ele completo.'),
  otherNetwork: (ecosystem: SavedRecipientEcosystem, named: SavedRecipientEcosystem, language: Language) => say(language, `That is ${an(ecosystem)} address, not ${an(named)} one. Should I save it as ${ECOSYSTEM[ecosystem]}, or will you paste the ${ECOSYSTEM[named]} address?`,
    `Esse endereço é ${ECOSYSTEM[ecosystem]}, não ${ECOSYSTEM[named]}. Salvo como ${ECOSYSTEM[ecosystem]}, ou você cola o endereço ${ECOSYSTEM[named]}?`),
  /** `checksum`: the letters of an EVM address do not agree with each other, which is how a mistyped one shows. */
  notAWallet: (ecosystem: SavedRecipientEcosystem, checksum: boolean, language: Language) => checksum ? say(language, 'A letter of that address looks wrong: its checksum does not match. Copy it again from the wallet and paste it.', 'Uma letra desse endereço parece errada: a verificação dele não confere. Copie de novo da carteira e cole.')
    : say(language, `No wallet uses that ${ECOSYSTEM[ecosystem]} address. Copy it again from the wallet and paste it.`, `Nenhuma carteira usa esse endereço ${ECOSYSTEM[ecosystem]}. Copie de novo da carteira e cole.`),
  isToken: (symbol: string, language: Language) => say(language, `That is the address of the ${symbol} token, not of a wallet. Anything sent there would be lost. Paste the address of the wallet.`, `Esse é o endereço do token ${symbol}, não de uma carteira. O que for enviado para lá se perde. Cole o endereço da carteira.`),
  alreadySaved: (label: string, language: Language) => say(language, `That address is already saved as ${quoted(label)}.`, `Esse endereço já está salvo como ${quoted(label)}.`),
  savedAsOther: (label: string, next: string, language: Language) => say(language, `That address is already saved as ${quoted(label)}. Rename it to ${quoted(next)}?`, `Esse endereço já está salvo como ${quoted(label)}. Renomear para ${quoted(next)}?`),
  // Names
  askName: (area: Area, language: Language) => area === 'RECIPIENTS' ? say(language, 'What name should this contact have?', 'Que nome esse contato deve ter?') : area === 'WALLETS' ? say(language, 'What name should this wallet have?', 'Que nome essa carteira deve ter?') : say(language, 'What name should this plan have?', 'Que nome esse plano deve ter?'),
  nameInvalid: (max: number, language: Language) => say(language, `Use a name of up to ${max} characters, with letters, that is not an address or a key.`, `Use um nome de até ${max} caracteres, com letras, que não seja um endereço nem uma chave.`),
  nameReserved: (name: string, language: Language) => say(language, `${quoted(name)} already means something else in a request, such as a network, a token or your own wallet. What other name should it have?`, `${quoted(name)} já quer dizer outra coisa em um pedido, como uma rede, um token ou a sua carteira. Que outro nome ele deve ter?`),
  nameTaken: (name: string, language: Language) => say(language, `You already have a contact called ${quoted(name)}. What other name should this one have?`, `Você já tem um contato chamado ${quoted(name)}. Que outro nome este deve ter?`),
  sameName: (name: string, language: Language) => say(language, `It is already called ${quoted(name)}.`, `Já se chama ${quoted(name)}.`),
  // Wallets
  receive: (kinds: readonly SavedRecipientEcosystem[], language: Language) => [say(language, kinds.length > 1 ? 'These are your addresses.' : 'This is your address.', kinds.length > 1 ? 'Estes são os seus endereços.' : 'Este é o seu endereço.'),
    ...kinds.includes('EVM') ? [say(language, 'The EVM one is the same on Ethereum, Base, Arbitrum and the other EVM networks.', 'O EVM é o mesmo na Ethereum, Base, Arbitrum e nas outras redes EVM.')] : [],
    ...kinds.includes('SOLANA') ? [say(language, 'The Solana one only receives on Solana.', 'O Solana só recebe na Solana.')] : [], ...kinds.includes('BITCOIN') ? [say(language, 'The Bitcoin one only receives BTC on Bitcoin.', 'O Bitcoin só recebe BTC na rede Bitcoin.')] : []].join(' '),
  inUse: (label: string, language: Language) => say(language, `${quoted(label)} is the wallet in use.`, `${quoted(label)} é a carteira em uso.`),
  bitcoinUsed: (language: Language) => say(language, 'FloFi uses your Bitcoin wallet when a step needs it. There is nothing to switch.', 'O FloFi usa a sua carteira Bitcoin quando uma etapa precisa dela. Não há o que trocar.'),
  bitcoinName: (language: Language) => say(language, 'A Bitcoin wallet keeps its own name here.', 'Uma carteira Bitcoin mantém o próprio nome aqui.'),
  bitcoinConnect: (language: Language) => say(language, 'Bitcoin wallets are connected and removed on the Wallets page.', 'Carteiras Bitcoin são conectadas e removidas na página Carteiras.'),
  walletPage: (op: 'CREATE' | 'IMPORT', language: Language) => op === 'CREATE' ? say(language, 'You create a wallet on its own page.', 'Você cria uma carteira na página dela.') : [say(language, 'You import a wallet on its own page.', 'Você importa uma carteira na página dela.'), say(language, ...PAGE_NOTE.IMPORT_WALLET!)].join(' '),
  walletPageOff: (language: Language) => say(language, 'Creating and importing wallets is not available here yet. You can connect one you have.', 'Criar e importar carteiras ainda não está disponível aqui. Você pode conectar uma que já tem.'),
  walletKept: (language: Language) => say(language, 'That wallet was made in FloFi, so it stays in your account. You can export its key to use it elsewhere.', 'Essa carteira foi criada no FloFi, então fica na sua conta. Você pode exportar a chave para usar em outro lugar.'),
  walletNotSaved: (label: string, language: Language) => say(language, `${quoted(label)} is only connected. FloFi keeps nothing of it to remove.`, `${quoted(label)} está só conectada. O FloFi não guarda nada dela para remover.`),
  // Plans
  plansClosed: (state: 'VERIFY' | 'UNREAD', wallet: string | null, language: Language) => state === 'VERIFY' ? say(language, `Verify ${wallet ? `wallet ${wallet}` : 'your wallet'} to use its saved plans.`, `Verifique ${wallet ? `a carteira ${wallet}` : 'a sua carteira'} para usar os planos salvos dela.`)
    : say(language, 'Your saved plans could not be read now. Try again in a moment.', 'Seus planos salvos não puderam ser lidos agora. Tente de novo em instantes.'),
  planNothing: (language: Language) => say(language, 'There is no plan open yet.', 'Ainda não há um plano aberto.'),
  planIncomplete: (language: Language) => say(language, 'A step still needs its values. Finish it first.', 'Uma etapa ainda precisa dos valores. Termine a etapa primeiro.'),
  planNotSaved: (language: Language) => say(language, 'This plan is not saved yet.', 'Este plano ainda não está salvo.'),
  planOpen: (language: Language) => say(language, 'That plan is already open.', 'Esse plano já está aberto.'),
  planBound: (name: string, bound: readonly string[], language: Language) => say(language, `${quoted(name)} is run by ${listed(bound)}. Delete the automation first, or archive the plan.`, `${quoted(name)} é usado por ${listed(bound)}. Exclua a automação primeiro, ou arquive o plano.`),
  executing: (language: Language) => say(language, 'The plan on the Canvas is running. Wait for it to finish.', 'O plano no Canvas está em execução. Espere terminar.'),
  // Notifications, preferences, activity, pages
  telegram: (op: Extract<AccountAsk, { readonly area: 'NOTIFICATIONS' }>['op'], language: Language) => op === 'STATUS' ? say(language, 'This is your Telegram connection.', 'Esta é a sua conexão com o Telegram.') : op === 'CONNECT_TELEGRAM' ? say(language, 'Connect your Telegram here.', 'Conecte o seu Telegram aqui.')
    : say(language, 'Disconnect your Telegram here.', 'Desconecte o seu Telegram aqui.'),
  languageIs: (value: Language) => say(value, 'FloFi is already in English.', 'O FloFi já está em português.'),
  themeIs: (value: 'light' | 'dark', language: Language) => value === 'dark' ? say(language, 'FloFi is already dark.', 'O FloFi já está escuro.') : say(language, 'FloFi is already light.', 'O FloFi já está claro.'),
  activity: (wallet: string | null, language: Language) => say(language, `Your latest activity${wallet ? ` in wallet ${wallet}` : ''}.`, `Sua atividade mais recente${wallet ? ` na carteira ${wallet}` : ''}.`),
  lastSwap: ({ amount, from, to, network }: SwapMade, at: string | null, wallet: string | null, language: Language) => { const when = at ? accountText.when(at, language) : '';
    return say(language, `Your last swap${wallet ? ` in wallet ${wallet}` : ''}: ${amount} ${from} to ${to} on ${network}${when ? `, ${when}` : ''}. Prepare the same one again? It gets a new quote, and you review and sign it.`,
      `Seu último swap${wallet ? ` na carteira ${wallet}` : ''}: ${amount.replace('.', ',')} ${from} por ${to} na ${network}${when ? `, ${when}` : ''}. Quer montar o mesmo de novo? Ele recebe uma cotação nova, e você revisa e assina.`); },
  noSwap: (wallet: string | null, language: Language) => say(language, `${wallet ? `Wallet ${wallet}` : 'This wallet'} has no completed swap in FloFi yet. To prepare one, tell me the network, the two tokens and the amount.`,
    `${wallet ? `A carteira ${wallet}` : 'Essa carteira'} ainda não fez nenhum swap pela FloFi. Para montar um, me diga a rede, os dois tokens e o valor.`),
  swapUnreadable: (at: string | null, language: Language) => { const when = at ? accountText.when(at, language) : '';
    return say(language, `Your last swap${when ? `, ${when},` : ''} is in your activity, but its tokens and amount cannot be read here. Tell me them and the network, and I prepare it again.`,
      `Seu último swap${when ? `, de ${when},` : ''} está na sua atividade, mas os tokens e o valor dele não podem ser lidos aqui. Me diga quais foram e a rede, e eu monto de novo.`); },
  swapNotAgain: (language: Language) => say(language, 'FloFi could not prepare that swap again now. Nothing changed. Try again in a moment, or tell me the network, the two tokens and the amount.',
    'Não consegui montar esse swap de novo agora. Nada mudou. Tente em instantes ou me diga a rede, os dois tokens e o valor.'),
  swapUnread: (language: Language) => say(language, 'Your activity could not be read now, so I do not know which swap was the last one. Nothing changed. Try again, or tell me the network, the two tokens and the amount.',
    'Não consegui ler a sua atividade agora, então não sei qual foi o último swap. Nada mudou. Tente de novo ou me diga a rede, os dois tokens e o valor.'),
  page: (page: AccountPage, language: Language) => PAGE_NOTE[page] ? say(language, ...PAGE_NOTE[page]!) : say(language, `Open ${PAGES[page][0]} here.`, `Abra ${PAGES[page][1]} aqui.`),
  confirm: (write: AccountWrite, language: Language): string => {
    switch (write.op) {
      case 'RECIPIENT_SAVE': return say(language, 'Save this contact?', 'Salvar este contato?');
      case 'RECIPIENT_RENAME': case 'WALLET_RENAME': return say(language, `Rename ${quoted(write.from)}?`, `Renomear ${quoted(write.from)}?`);
      case 'RECIPIENT_CHANGE_ADDRESS': return say(language, `Change the address of ${quoted(write.label)}? Compare it character by character.`, `Trocar o endereço de ${quoted(write.label)}? Compare caractere por caractere.`);
      case 'RECIPIENT_REMOVE': return say(language, `Remove ${quoted(write.label)} from your contacts?`, `Remover ${quoted(write.label)} dos seus contatos?`);
      case 'WALLET_REMOVE': return say(language, `Remove ${quoted(write.label)} from ${write.device ? 'this device' : 'FloFi'}? The wallet and its funds stay yours.`, `Remover ${quoted(write.label)} ${write.device ? 'deste aparelho' : 'do FloFi'}? A carteira e os fundos continuam seus.`);
      case 'WALLET_SELECT': return say(language, `Use ${quoted(write.label)}?`, `Usar ${quoted(write.label)}?`);
      case 'WALLET_CONNECT': return write.label ? say(language, `${quoted(write.label)} is not connected.`, `${quoted(write.label)} não está conectada.`) : say(language, `Connect ${write.ecosystem ? `your ${ECOSYSTEM[write.ecosystem]} wallet` : 'your wallet'} to continue.`, `Conecte ${write.ecosystem ? `a sua carteira ${ECOSYSTEM[write.ecosystem]}` : 'a sua carteira'} para continuar.`);
      case 'PLAN_SAVE': return say(language, `Save the plan as ${quoted(write.name)}?`, `Salvar o plano como ${quoted(write.name)}?`);
      case 'PLAN_RENAME': return write.from ? say(language, `Rename ${quoted(write.from)}?`, `Renomear ${quoted(write.from)}?`) : say(language, `Name this plan ${quoted(write.name)}?`, `Chamar este plano de ${quoted(write.name)}?`);
      case 'PLAN_DUPLICATE': return say(language, `Copy ${quoted(write.from)}?`, `Copiar ${quoted(write.from)}?`);
      case 'PLAN_ARCHIVE': return say(language, `Archive ${quoted(write.name)}? It leaves this list for good.`, `Arquivar ${quoted(write.name)}? Ele sai desta lista de vez.`);
      case 'PLAN_DELETE': return say(language, `Delete ${quoted(write.name)}? This cannot be undone.`, `Excluir ${quoted(write.name)}? Não dá para desfazer.`);
      case 'PLAN_OPEN': case 'PLAN_PREPARE': case 'PLAN_NEW': return say(language, 'The plan on the Canvas is not finished.', 'O plano no Canvas não está terminado.');
      case 'LANGUAGE': return say(language, 'Change the language?', 'Trocar o idioma?');
      case 'THEME': return say(language, 'Change the theme?', 'Trocar o tema?');
    }
  },
} as const;

/** One card's lines, note and button. `full`: a public address, drawn whole. */
export type AccountConfirmView = { readonly title: string; readonly rows: readonly { readonly label: string; readonly value: string; readonly full?: true }[]; readonly notes: readonly string[]; readonly button: string; readonly danger: boolean };
const boundNote = (bound: readonly string[] | null, language: Language): readonly string[] => bound === null ? [say(language, 'If an automation runs this plan, it will need to be linked again.', 'Se uma automação usa este plano, ela vai precisar ser vinculada de novo.')]
  : bound.length ? [say(language, `${listed(bound)} runs this plan and will need to be linked again.`, `${listed(bound)} usa este plano e vai precisar ser vinculada de novo.`)] : [];
const leftNotes = (leaves: PlanLeft, language: Language): readonly string[] => leaves.as === 'LOST' ? [say(language, 'What is on the Canvas now is discarded.', 'O que está no Canvas agora é descartado.')] : leaves.as === 'NOTHING' ? [] : [
  say(language, `The plan on the Canvas${leaves.name ? `, ${quoted(leaves.name)},` : ''} is saved first.`, `O plano no Canvas${leaves.name ? `, ${quoted(leaves.name)},` : ''} é salvo antes.`),
  ...leaves.settingUp ? [say(language, 'The step still being set up is not kept.', 'A etapa que ainda está sendo configurada não é guardada.')] : [],
  // Saving a plan that did not change is no change to what runs it (`keep`, `state/saved-workflows.ts`).
  ...leaves.bound === null ? [say(language, 'If it changed and an automation runs it, that automation will need to be linked again.', 'Se ele mudou e uma automação usa este plano, ela vai precisar ser vinculada de novo.')]
    : leaves.bound.length ? [say(language, `If it changed, ${listed(leaves.bound)} will need to be linked again.`, `Se ele mudou, ${listed(leaves.bound)} vai precisar ser vinculada de novo.`)] : []];
export function accountConfirmView(write: AccountWrite, language: Language): AccountConfirmView {
  const name = say(language, 'Name', 'Nome'), address = say(language, 'Address', 'Endereço'), now = say(language, 'Now', 'Agora'), next = say(language, 'New', 'Novo'), save = say(language, 'Save', 'Salvar'), rename = say(language, 'Rename', 'Renomear');
  const network = say(language, 'Network', 'Rede'), own = (label: string | null) => label ? [say(language, `This is your own wallet ${quoted(label)}.`, `Esta é a sua própria carteira ${quoted(label)}.`)] : [];
  switch (write.op) {
    case 'RECIPIENT_SAVE': return { title: say(language, 'New contact', 'Novo contato'), rows: [{ label: name, value: write.label }, { label: network, value: ECOSYSTEM[write.ecosystem] }, { label: address, value: write.address, full: true }], notes: own(write.own), button: save, danger: false };
    case 'RECIPIENT_RENAME': case 'WALLET_RENAME': return { title: rename, rows: [{ label: now, value: write.from }, { label: next, value: write.label }, { label: address, value: write.address, full: true }], notes: [], button: rename, danger: false };
    case 'RECIPIENT_CHANGE_ADDRESS': return { title: say(language, 'Change address', 'Trocar endereço'), rows: [{ label: name, value: write.label }, { label: now, value: write.from, full: true }, { label: next, value: write.address, full: true }, { label: network, value: ECOSYSTEM[write.ecosystem] }], notes: own(write.own),
      button: say(language, 'Change address', 'Trocar endereço'), danger: false };
    case 'RECIPIENT_REMOVE': return { title: say(language, 'Remove contact', 'Remover contato'), rows: [{ label: name, value: write.label }, { label: address, value: write.address, full: true }], notes: [], button: say(language, 'Remove', 'Remover'), danger: true };
    case 'WALLET_REMOVE': return { title: say(language, 'Remove wallet', 'Remover carteira'), rows: [{ label: name, value: write.label }, { label: address, value: write.address, full: true }], notes: [], button: say(language, 'Remove', 'Remover'), danger: true };
    case 'WALLET_SELECT': return { title: say(language, 'Use this wallet', 'Usar esta carteira'), rows: [{ label: name, value: write.label }, { label: address, value: write.address, full: true }], notes: [], button: say(language, 'Use', 'Usar'), danger: false };
    case 'WALLET_CONNECT': return { title: say(language, 'Connect wallet', 'Conectar carteira'), rows: write.label && write.address ? [{ label: name, value: write.label }, { label: address, value: write.address, full: true }] : write.ecosystem ? [{ label: network, value: ECOSYSTEM[write.ecosystem] }] : [], notes: [],
      button: say(language, 'Connect wallet', 'Conectar carteira'), danger: false };
    case 'PLAN_SAVE': return { title: say(language, 'Save plan', 'Salvar plano'), rows: [{ label: name, value: write.name }], notes: boundNote(write.bound, language), button: save, danger: false };
    case 'PLAN_RENAME': return { title: say(language, 'Rename plan', 'Renomear plano'), rows: [...write.from ? [{ label: now, value: write.from }] : [], { label: next, value: write.name }], notes: boundNote(write.bound, language), button: rename, danger: false };
    case 'PLAN_DUPLICATE': return { title: say(language, 'Copy plan', 'Copiar plano'), rows: [{ label: say(language, 'Plan', 'Plano'), value: write.from }, { label: say(language, 'Copy', 'Cópia'), value: write.name }], notes: [], button: say(language, 'Copy', 'Copiar'), danger: false };
    case 'PLAN_ARCHIVE': return { title: say(language, 'Archive plan', 'Arquivar plano'), rows: [{ label: name, value: write.name }], notes: [], button: say(language, 'Archive', 'Arquivar'), danger: true };
    case 'PLAN_DELETE': return { title: say(language, 'Delete plan', 'Excluir plano'), rows: [{ label: name, value: write.name }], notes: [], button: say(language, 'Delete', 'Excluir'), danger: true };
    case 'PLAN_OPEN': case 'PLAN_PREPARE': case 'PLAN_NEW': { const lost = write.leaves.as === 'LOST', fresh = write.op === 'PLAN_NEW';
      return { title: fresh ? say(language, 'New plan', 'Novo plano') : say(language, 'Open plan', 'Abrir plano'), rows: fresh ? [] : [{ label: name, value: write.name }], notes: leftNotes(write.leaves, language), danger: lost,
        button: lost ? fresh ? say(language, 'Discard and start', 'Descartar e começar') : say(language, 'Discard and open', 'Descartar e abrir') : fresh ? say(language, 'Save and start', 'Salvar e começar') : say(language, 'Save and open', 'Salvar e abrir') }; }
    case 'LANGUAGE': return { title: say(language, 'Language', 'Idioma'), rows: [{ label: next, value: write.value === 'PT' ? 'Português' : 'English' }], notes: [], button: save, danger: false };
    case 'THEME': return { title: say(language, 'Theme', 'Tema'), rows: [{ label: next, value: write.value === 'dark' ? say(language, 'Dark', 'Escuro') : say(language, 'Light', 'Claro') }], notes: [], button: save, danger: false };
  }
}

/** What was done, in the words of the change itself, once the service answered that it was. `wallet`: whose plans, when two wallets are connected. */
export function accountDone(write: AccountWrite, language: Language, about: { readonly wallet?: string | null; readonly already?: boolean; readonly connected?: string; readonly existing?: string } = {}): string {
  const own = (label: string | null) => label ? say(language, ` It is your own wallet ${quoted(label)}.`, ` É a sua própria carteira ${quoted(label)}.`) : '', where = about.wallet ? say(language, ` in wallet ${about.wallet}`, ` na carteira ${about.wallet}`) : '';
  const rebind = (bound: readonly string[] | null) => bound?.length ? ` ${boundNote(bound, language)[0]}` : '';
  switch (write.op) {
    case 'RECIPIENT_SAVE': return about.already ? accountText.alreadySaved(write.label, language) : say(language, `Saved ${quoted(write.label)}: ${write.address} (${ECOSYSTEM[write.ecosystem]}).`, `Contato ${quoted(write.label)} salvo: ${write.address} (${ECOSYSTEM[write.ecosystem]}).`) + own(write.own);
    case 'RECIPIENT_RENAME': case 'WALLET_RENAME': return say(language, `${quoted(write.from)} is now ${quoted(write.label)}.`, `${quoted(write.from)} agora é ${quoted(write.label)}.`);
    case 'RECIPIENT_CHANGE_ADDRESS': return say(language, `${quoted(about.existing ?? write.label)} is now ${write.address} (${ECOSYSTEM[write.ecosystem]}).`, `${quoted(about.existing ?? write.label)} agora é ${write.address} (${ECOSYSTEM[write.ecosystem]}).`) + own(write.own);
    case 'RECIPIENT_REMOVE': return say(language, `${quoted(write.label)} (${write.address}) is no longer in your contacts.`, `${quoted(write.label)} (${write.address}) não está mais nos seus contatos.`);
    case 'WALLET_REMOVE': return say(language, `${quoted(write.label)} (${write.address}) is no longer ${write.device ? 'on this device' : 'in FloFi'}.`, `${quoted(write.label)} (${write.address}) não está mais ${write.device ? 'neste aparelho' : 'no FloFi'}.`);
    case 'WALLET_SELECT': return say(language, `Now using ${quoted(write.label)}.`, `Agora usando ${quoted(write.label)}.`);
    case 'WALLET_CONNECT': return about.connected ? say(language, `Connected: ${about.connected}.`, `Conectada: ${about.connected}.`) : say(language, 'Wallet connected.', 'Carteira conectada.');
    case 'PLAN_SAVE': return say(language, `Saved as ${quoted(write.name)}${where}.`, `Salvo como ${quoted(write.name)}${where}.`) + rebind(write.bound);
    case 'PLAN_RENAME': return (write.from ? say(language, `${quoted(write.from)} is now ${quoted(write.name)}.`, `${quoted(write.from)} agora é ${quoted(write.name)}.`) : say(language, `This plan is now ${quoted(write.name)}.`, `Este plano agora é ${quoted(write.name)}.`))
      + (write.stored ? rebind(write.bound) : say(language, ' Save it to keep the name.', ' Salve para guardar o nome.'));
    case 'PLAN_DUPLICATE': return say(language, `Copy saved as ${quoted(write.name)}${where}.`, `Cópia salva como ${quoted(write.name)}${where}.`);
    case 'PLAN_ARCHIVE': return say(language, `${quoted(write.name)} archived.`, `${quoted(write.name)} arquivado.`);
    case 'PLAN_DELETE': return say(language, `${quoted(write.name)} deleted.`, `${quoted(write.name)} excluído.`);
    case 'PLAN_OPEN': return say(language, `${quoted(write.name)} is on the Canvas.`, `${quoted(write.name)} está no Canvas.`);
    case 'PLAN_PREPARE': return say(language, `${quoted(write.name)} is open. Its simulation starts if nothing is missing. You review and sign it.`, `${quoted(write.name)} está aberto. A simulação começa se não faltar nada. Você revisa e assina.`);
    case 'PLAN_NEW': return say(language, 'New plan started.', 'Novo plano iniciado.');
    case 'LANGUAGE': return say(write.value, 'FloFi is now in English.', 'O FloFi agora está em português.');
    case 'THEME': return write.value === 'dark' ? say(language, 'FloFi is now dark.', 'O FloFi agora está escuro.') : say(language, 'FloFi is now light.', 'O FloFi agora está claro.');
  }
}

/** Why a change did not happen, by the code of whoever refused it. `null`: not one of these, so the caller's own catalog says it (`components/account/account-messages.ts`). */
export function accountProblem(code: string, language: Language, about: { readonly provider?: string; readonly address?: string; readonly existing?: string } = {}): string | null {
  const { provider = say(language, 'The wallet', 'A carteira') } = about;
  const words: Readonly<Record<string, Words>> = {
    ACCOUNT_SESSION_CHANGED: ['This browser is now signed in to another account. Reload the page.', 'Este navegador agora está em outra conta. Recarregue a página.'],
    ACCOUNT_UNCHECKED: ['Your account could not be checked now, so nothing was changed. Try again in a moment.', 'Sua conta não pôde ser verificada agora, então nada foi alterado. Tente de novo em instantes.'],
    CHANGE_UNCONFIRMED: ['The answer did not arrive, so it is not certain that this was done. Try again: it will not be done twice.', 'A resposta não chegou, então não é certo que isso foi feito. Tente de novo: não será feito duas vezes.'],
    RECIPIENT_HALF_CHANGED: [`This is not finished: the new address is saved as ${quoted(about.existing ?? '')}. Try again to finish it.`, `Isso não terminou: o novo endereço está salvo como ${quoted(about.existing ?? '')}. Tente de novo para terminar.`],
    RECIPIENT_EXISTS: [`That address is already saved${about.existing ? ` as ${quoted(about.existing)}` : ''}.`, `Esse endereço já está salvo${about.existing ? ` como ${quoted(about.existing)}` : ''}.`],
    WALLET_LOADING: ['Your FloFi wallet is still loading here. Try again in a moment.', 'A sua carteira FloFi ainda está carregando aqui. Tente de novo em instantes.'], WALLET_NOT_DETECTED: [`${provider} was not found in this browser.`, `${provider} não foi encontrada neste navegador.`],
    WALLET_REFUSED: [`${provider} did not connect.`, `${provider} não conectou.`], WALLET_OTHER_ADDRESS: [`${provider} connected ${about.address ?? ''}, which is another address. Choose the right one in the wallet.`, `${provider} conectou ${about.address ?? ''}, que é outro endereço. Escolha o certo na carteira.`],
    WALLET_GONE: ['That wallet is not there any more.', 'Essa carteira não está mais aqui.'], WALLET_CHANGED: ['Another wallet is connected now. Switch back to the one these plans are in.', 'Outra carteira está conectada agora. Volte para a carteira desses planos.'], WALLET_REQUIRED: ['Connect your wallet first.', 'Conecte a sua carteira primeiro.'],
    WALLET_SESSION_REQUIRED: ['Verify this wallet on the Saved plans page to change its plans.', 'Verifique esta carteira na página Planos salvos para mudar os planos dela.'], WORKFLOW_BUSY: ['Another change to your plans is being saved. Try again in a moment.', 'Outra mudança nos seus planos está sendo salva. Tente de novo em instantes.'],
    WORKFLOW_VERSION_CONFLICT: ['This plan changed somewhere else in the meantime. Open it again.', 'Este plano mudou em outro lugar nesse meio-tempo. Abra ele de novo.'], WORKFLOW_REVISION_CONFLICT: ['A newer version of this plan is saved. Open it again.', 'Uma versão mais nova deste plano está salva. Abra ela de novo.'],
    WORKFLOW_NOT_FOUND: ['That plan is not saved any more.', 'Esse plano não está mais salvo.'], WORKFLOW_EMPTY: ['There is no step to save yet.', 'Ainda não há etapa para salvar.'], WORKFLOW_INVALID: ['This plan cannot be saved as it is.', 'Este plano não pode ser salvo como está.'],
    WORKFLOW_NOT_KEPT: ['The plan on the Canvas could not be saved, so it stays open.', 'O plano no Canvas não pôde ser salvo, então continua aberto.'], WORKFLOW_NOT_OPENED: ['That plan could not be opened now. What is on the Canvas stays.', 'Esse plano não pôde ser aberto agora. O que está no Canvas continua.'],
    POSITION_WORKFLOW_EXECUTING: ['The plan on the Canvas is running. Wait for it to finish.', 'O plano no Canvas está em execução. Espere terminar.'], CANVAS_CHANGED: ['The plan on the Canvas changed. Ask again.', 'O plano no Canvas mudou. Peça de novo.'],
    RUN_DELETE_REFUSED: ['This plan is linked to an automation or to something that ran. Archive it instead.', 'Este plano está ligado a uma automação ou a algo que foi executado. Arquive em vez de excluir.'], HISTORY_READ_ONLY: ['Plans cannot be archived or deleted right now.', 'Planos não podem ser arquivados nem excluídos agora.'],
  };
  return Object.hasOwn(words, code) ? say(language, ...words[code]!) : null;
}
/** Small words of the cards. */
export const accountLabels = (language: Language) => ({ close: say(language, 'Close', 'Fechar'), copy: say(language, 'Copy', 'Copiar'), copied: say(language, 'Copied', 'Copiado'), open: say(language, 'Open', 'Abrir'), use: say(language, 'Use', 'Usar'), inUse: say(language, 'In use', 'Em uso'), connected: say(language, 'Connected', 'Conectada'),
  yours: say(language, 'Yours', 'Sua'), again: say(language, 'Try again', 'Tentar de novo'), choose: say(language, 'Choose', 'Escolher'), all: say(language, 'See all activity', 'Ver toda a atividade'), nothingYet: say(language, 'Nothing here yet.', 'Nada aqui ainda.'), unread: say(language, 'This could not be read now.', 'Isso não pôde ser lido agora.'),
  noRuns: say(language, 'No sent transaction is listed for this wallet. Check the wallet itself before you try again.', 'Nenhuma transação enviada aparece para esta carteira. Confira na própria carteira antes de tentar de novo.'),
  verify: say(language, 'Verify wallet', 'Verificar carteira'), notVerified: say(language, 'The wallet was not verified, so nothing was saved. Try again when you are ready.', 'A carteira não foi verificada, então nada foi salvo. Tente de novo quando quiser.'),
  verifyWallet: say(language, 'Verify this wallet to see its activity.', 'Verifique esta carteira para ver a atividade dela.'),
  connect: say(language, 'Connect Telegram', 'Conectar Telegram'), disconnect: say(language, 'Disconnect Telegram', 'Desconectar Telegram'), telegramOn: say(language, 'Connected', 'Conectado'), telegramOff: say(language, 'Not connected', 'Não conectado'), telegramEnds: say(language, 'You will stop receiving FloFi alerts on Telegram.', 'Você deixará de receber os alertas do FloFi no Telegram.'), telegramNone: say(language, 'Not available here yet.', 'Ainda não disponível aqui.'),
  noWallet: say(language, 'Connect a wallet first.', 'Conecte uma carteira primeiro.') });
