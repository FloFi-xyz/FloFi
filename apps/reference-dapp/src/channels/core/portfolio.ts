// SPDX-License-Identifier: AGPL-3.0-only
// Only the deployment's consent lookup constructs this port. Neither the
// Telegram sender nor a model supplies an account, wallet address or balance.
import { distinctWallets, operationWalletAddress, resolveWallet, walletContext, walletKey } from '../../domain/wallet-context.ts';
import { amountSource, type AwaitingAmount } from '../../domain/amount-shortcuts.ts';
import { portfolioFailedText, portfolioHeldNowText, portfolioReportText, portfolioUnreadText } from '../../domain/portfolio-chat.ts';
import { PORTFOLIO_EVM_NETWORKS, type PortfolioIntent } from '../../domain/portfolio-intent.ts';
import type { SnapshotWallet } from '../../domain/portfolio-snapshot.ts';
import type { PortfolioReadResult } from '../../domain/copilot-conversation.ts';
import type { GuardianChannelReads } from '../../domain/guardian-channel.ts';
import { shortAddress, type PortfolioLanguage, type WalletPortfolio } from '../../domain/wallet-portfolio.ts';
import type { PortfolioReadPort, PositionWallet } from '../../domain/defi-positions.ts';

export type TelegramPortfolio = {
  readonly tag: string;
  readonly wallets: readonly PositionWallet[];
  /** BUILD-BITCOIN-WALLET-005: the Bitcoin address the account linked, under the same grant: its balance only, never a position or an amount to spend. */ readonly bitcoin?: string;
  readonly port: PortfolioReadPort;
  /** BUILD-FLOFI-POSITION-GUARDIAN-001: the Guardians of these same wallets, under this same grant. Absent: this deployment does not read them here. */
  readonly guardians?: GuardianChannelReads;
};
function belongs(snapshot: WalletPortfolio, wallet: PositionWallet) {
  const [account] = snapshot.accounts;
  return !snapshot.mocked && snapshot.accounts.length === 1 && account && (wallet.namespace === 'solana'
    ? account.ecosystem === 'solana' && account.address === wallet.address
    : account.ecosystem === 'evm' && account.address.toLowerCase() === wallet.address.toLowerCase());
}
/** The most wallets one snapshot reads (`server/portfolio-service.ts`); the others are counted in the answer, never dropped in silence. */
const MAX_WALLETS = 6;
const EVM: ReadonlySet<string> = new Set(PORTFOLIO_EVM_NETWORKS);
/** The granted wallets one read takes, in the grant's order, and how many are left out. Only when they would not all fit does a question about one network leave the other kind out. */
function readable(granted: readonly PositionWallet[], networks: readonly string[], room = MAX_WALLETS): { readonly wallets: readonly PositionWallet[]; readonly omitted: number } {
  const kinds = new Set(networks.flatMap(network => EVM.has(network) ? ['eip155'] : network === 'solana' ? ['solana'] : []));
  const wanted = granted.length <= room || !kinds.size ? granted : granted.filter(wallet => kinds.has(wallet.namespace)), wallets = wanted.slice(0, room);
  return { wallets, omitted: wanted.length - wallets.length };
}
/**
 * The person's portfolio as this chat says it: the same snapshot and the same figures as the web chat (`domain/portfolio-chat.ts`), for the wallets their grant holds and no other,
 * in plain lines. Price moves and PnL are not read here: they would send the wallet's address to a price provider, which the grant does not say.
 */
export async function portfolioAnswer(access: TelegramPortfolio, intent: PortfolioIntent, language: PortfolioLanguage): Promise<string> {
  if (intent.unread) return portfolioUnreadText(intent.unread, language);
  const read = await grantedReport(access, intent.networks);
  if (!read.ok) return portfolioFailedText(read.code, language);
  const moves = intent.ask === 'MOVERS' || intent.ask === 'PERFORMANCE' || intent.ask === 'PNL';
  // "Connected" and "other" wallets are the web page's words: here every wallet is one the account granted.
  const { wallet, ...rest } = intent, scope = { ...rest, ...typeof wallet === 'number' ? { wallet } : {}, ...moves ? { ask: 'OVERVIEW' as const } : {} };
  const text = portfolioReportText(scope, read.report, language, 'TELEGRAM');
  return moves ? `${portfolioHeldNowText(language)}\n\n${text}` : text;
}
/** One read of the wallets the grant holds, for whichever answer needs it: the portfolio itself, or what its assets could earn (`domain/yield-chat-text.ts`). */
export async function grantedReport(access: TelegramPortfolio, networks: readonly string[] | undefined): Promise<PortfolioReadResult> {
  const bitcoin = access.bitcoin && (!networks?.length || networks.includes('bitcoin')) ? [{ namespace: 'bip122' as const, address: access.bitcoin }] : [];
  // A question about Bitcoin alone needs no other wallet, and none is missing from its answer.
  const { wallets: others, omitted } = bitcoin.length && networks?.length && networks.every(network => network === 'bitcoin') ? { wallets: [], omitted: 0 } : readable(distinctWallets(access.wallets), networks ?? [], MAX_WALLETS - bitcoin.length);
  const wallets = [...others, ...bitcoin], result = await access.port.snapshot?.(wallets.map(({ namespace, address }): SnapshotWallet => ({ namespace, address, verified: true, origin: 'ACCOUNT' })))
    .catch(() => null) ?? null;
  if (!result?.ok) return { ok: false, code: result?.code ?? 'PORTFOLIO_UNAVAILABLE' };
  // Test data, or an answer about any wallet that was not asked for, is never shown as this person's.
  const asked = new Set(wallets.map(walletKey));
  if (result.snapshot.mocked || result.snapshot.wallets.length !== asked.size || distinctWallets(result.snapshot.wallets).length !== asked.size || !result.snapshot.wallets.every(wallet => asked.has(walletKey(wallet)))) return { ok: false, code: 'PORTFOLIO_INVALID_RESPONSE' };
  return { ok: true, report: { snapshot: result.snapshot, omittedWallets: omitted, bitcoin: access.bitcoin ? 'READ' : 'NONE' } };
}


/** Use one wallet's balance only. An ambiguous source needs the user's
 * explicit numbered choice, never the first, the largest or an aggregate. */
export async function shareBalance(access: TelegramPortfolio, request: AwaitingAmount, language: PortfolioLanguage, choice?: number) {
  const source = amountSource(request);
  if (!source) return null;
  const namespace = source.ecosystem === 'solana' ? 'solana' : 'eip155';
  const eligible = distinctWallets(access.wallets).filter(w => w.namespace === namespace && operationWalletAddress(source.ecosystem, w.address));
  const explicit = choice === undefined ? null : access.wallets[choice - 1];
  const context = walletContext(eligible.map(item => ({ ...item, origin: 'ACCOUNT', verified: true, readable: true })));
  const resolution = resolveWallet(context, { chain: source.chain, use: 'READ', enabled: true, address: explicit?.address ?? null });
  const wallet = resolution.kind === 'RESOLVED' && (choice === undefined || explicit?.namespace === namespace)
    ? eligible.find(item => walletKey(item) === walletKey({ namespace, address: resolution.address })) : null;
  if (!wallet) {
    if (!eligible.length) return null;
    const labels = eligible.map(w => `${language === 'PT' ? 'Carteira' : 'Wallet'} ${access.wallets.indexOf(w) + 1} · ${shortAddress(w.address)}`);
    return { question: [language === 'PT' ? 'Qual saldo quer usar? Responda com “Carteira” e o número.' : 'Which balance should I use? Reply with “Wallet” and its number.', ...labels].join('\n') };
  }
  const portfolio = await access.port.balances(wallet).catch(() => null);
  if (!portfolio || !belongs(portfolio, wallet) || !portfolio.networks.some(n => n.id === source.networkId && n.status === 'READ' && n.provenance === 'PUBLIC_MAINNET')) return null;
  return { wallet, portfolio, label: shortAddress(wallet.address) };
}
