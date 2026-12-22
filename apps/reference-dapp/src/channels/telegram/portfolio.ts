// SPDX-License-Identifier: AGPL-3.0-only
// Only the deployment's consent lookup constructs this port. Neither the
// Telegram sender nor a model supplies an account, wallet address or balance.
import { amountSource, type AwaitingAmount } from '../../domain/amount-shortcuts.ts';
import { inertText } from '../../domain/market-intelligence-chat.ts';
import { formatTokenAmount, formatUsdValue, shortAddress, type PortfolioLanguage, type WalletPortfolio } from '../../domain/wallet-portfolio.ts';
import type { PositionWallet } from '../../domain/defi-positions.ts';
import type { PortfolioReadPort } from '../../mcp/account.ts';

export type TelegramPortfolio = {
  readonly tag: string;
  readonly wallets: readonly PositionWallet[];
  readonly port: PortfolioReadPort;
};
export type PortfolioRequest = 'balances' | 'positions' | 'portfolio';

export function portfolioRequest(raw: string): PortfolioRequest | null {
  const words = raw.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/^\/?(portfolio|carteira|carteiras|wallets?)$/.test(words)) return 'portfolio';
  if (/^\/?(balances?|saldos?|tokens?)$/.test(words)) return 'balances';
  if (/^\/?(positions?|posicoes|defi)$/.test(words)) return 'positions';
  if (!/\b(my|mine|i have|i own|i hold|minhas?|meus?|tenho|possuo)\b/.test(words)
    || /\b(swap|bridge|convert|trade|buy|sell|deposit|supply|borrow|repay|send|pay|transfer\w*|withdraw|collect|remove|move|exchange|alert|how to|troca\w*|troque|compr\w*|vend\w*|saca\w*|retir\w*|deposit\w*|envi\w*|manda\w*|pag\w*|resgat\w*|como|what if|what is a|explain)\b|%/.test(words)) return null;
  if (/\b(positions?|posicoes|posicao|defi|pools?|liquidez|liquidity|aave|kamino|orca|uniswap|debt|divida)\b/.test(words)) return 'positions';
  if (/\b(portfolio|carteiras?|wallets?|holdings|patrimonio)\b/.test(words)) return 'portfolio';
  return /\b(balances?|saldos?|tokens?|assets?|ativos?|do i (?:own|have|hold)|tenho|possuo)\b/.test(words) ? 'balances' : null;
}

function belongs(snapshot: WalletPortfolio, wallet: PositionWallet) {
  const [account] = snapshot.accounts;
  return !snapshot.mocked && snapshot.accounts.length === 1 && account && (wallet.namespace === 'solana'
    ? account.ecosystem === 'solana' && account.address === wallet.address
    : account.ecosystem === 'evm' && account.address.toLowerCase() === wallet.address.toLowerCase());
}
export async function portfolioAnswer(access: TelegramPortfolio, request: PortfolioRequest, language: PortfolioLanguage) {
  const pt = language === 'PT', missing = pt ? 'Dados indisponíveis ou parciais' : 'Unavailable or partial data';
  const lines: string[] = [];
  const walletReport = async (wallet: PositionWallet, i: number) => {
    const rows = [`${pt ? 'Carteira' : 'Wallet'} ${i + 1} · ${wallet.namespace === 'solana' ? 'Solana' : 'EVM'} · ${shortAddress(wallet.address)}`];
    const [portfolio, positions] = await Promise.all([
      request === 'positions' ? null : access.port.balances(wallet).catch(() => null),
      request === 'balances' ? null : access.port.positions?.(wallet).catch(() => null),
    ]);
    if (request !== 'positions') {
      rows.push(pt ? 'Saldos' : 'Balances');
      if (!portfolio || !belongs(portfolio, wallet)) rows.push(missing);
      else {
        const readable = portfolio.networks.filter(n => n.status === 'READ' && n.provenance === 'PUBLIC_MAINNET');
        const holdings = portfolio.holdings.filter(h => h.provenance === 'PUBLIC_MAINNET' && readable.some(n => n.id === h.networkId));
        for (const h of holdings) rows.push(`${h.network} · ${h.displayUnits === null ? '—' : formatTokenAmount(h.displayUnits, h.decimals, language)} ${inertText(h.symbol)}` +
          (h.valueUsd !== null ? ` · ${formatUsdValue(h.valueUsd, language)}` : ''));
        if (readable.length && !holdings.length) rows.push(pt ? 'Sem saldo positivo nos ativos consultados.' : 'No positive balances among checked assets.');
        const gaps = portfolio.networks.filter(n => !readable.includes(n) || n.tokens !== 'ALL' || n.uncheckedTokens);
        if (!readable.length || gaps.length) rows.push([missing, ...gaps.map(n => n.name)].join(' · '));
        if (portfolio.unlisted) rows.push(`${pt ? 'Tokens fora do catálogo' : 'Unlisted tokens'} · ${portfolio.unlisted}`);
        if (holdings.length === portfolio.holdings.length && portfolio.pricedTotalUsd !== null)
          rows.push(`${pt ? 'Ativos com preço' : 'Priced assets'} · ${formatUsdValue(portfolio.pricedTotalUsd, language)}`);
      }
    }
    if (request !== 'balances') {
      rows.push(pt ? 'Posições DeFi' : 'DeFi positions');
      const readable = positions?.filter(scan => scan.provenance === 'PUBLIC_MAINNET' && ['COMPLETE', 'PARTIAL'].includes(scan.status)) ?? [];
      for (const scan of readable) for (const position of scan.positions) {
        const label = position.type === 'VARIABLE_DEBT' ? pt ? 'Dívida' : 'Debt' : position.type === 'SUPPLIED' ? pt ? 'Depósito' : 'Supplied' : pt ? 'Liquidez' : 'Liquidity';
        rows.push(`${scan.protocol} · ${scan.network} · ${label} · ` + position.assets.map(asset =>
          `${asset.units === null ? '—' : formatTokenAmount(asset.units, asset.decimals, language)} ${inertText(asset.symbol)}`).join(' + '));
      }
      if (readable.length && !readable.some(scan => scan.positions.length)) rows.push(pt ? 'Sem posições nos protocolos consultados.' : 'No positions in checked protocols.');
      if (!readable.length || positions?.some(scan => !readable.includes(scan) || scan.status !== 'COMPLETE')) rows.push(missing);
    }
    return rows;
  };
  // Stay within the Dashboard's two concurrent admission slots.
  const started = Date.now();
  for (let i = 0; i < access.wallets.length; i += 2) {
    if (Date.now() - started > 15_000) { lines.push(missing); break; }
    const pair = await Promise.all(access.wallets.slice(i, i + 2).map((w, j) => walletReport(w, i + j)));
    for (const report of pair) lines.push(...report, '');
  }
  return lines.join('\n');
}

/** Use one wallet's balance only. An ambiguous source needs the user's
 * explicit numbered choice, never the first, the largest or an aggregate. */
export async function shareBalance(access: TelegramPortfolio, request: AwaitingAmount, language: PortfolioLanguage, choice?: number) {
  const source = amountSource(request);
  if (!source) return null;
  const eligible = access.wallets.filter(w => w.namespace === (source.ecosystem === 'solana' ? 'solana' : 'eip155'));
  const wallet = choice === undefined ? eligible.length === 1 ? eligible[0] : null : access.wallets[choice - 1];
  if (!wallet || !eligible.includes(wallet)) {
    if (!eligible.length) return null;
    const labels = eligible.map(w => `${language === 'PT' ? 'Carteira' : 'Wallet'} ${access.wallets.indexOf(w) + 1} · ${shortAddress(w.address)}`);
    return { question: [language === 'PT' ? 'Qual saldo quer usar? Responda com “Carteira” e o número.' : 'Which balance should I use? Reply with “Wallet” and its number.', ...labels].join('\n') };
  }
  const portfolio = await access.port.balances(wallet).catch(() => null);
  if (!portfolio || !belongs(portfolio, wallet) || !portfolio.networks.some(n => n.id === source.networkId && n.status === 'READ' && n.provenance === 'PUBLIC_MAINNET')) return null;
  return { wallet, portfolio, label: shortAddress(wallet.address) };
}
