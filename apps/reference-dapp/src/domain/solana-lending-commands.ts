// SPDX-License-Identifier: AGPL-3.0-only
import { solanaLendingMarketFor, solanaLendingMarketOption, solanaLendingMarketOptions, solanaLendingProtocolLabel, SOLANA_LENDING_NETWORK,
  type SolanaLendingAction, type SolanaLendingMarketOption, type SolanaLendingProtocolId } from './solana-lending-authoring';
import type { CryptoActionInput } from './crypto-action-picker';
import { DEFAULT_SLIPPAGE } from './slippage-policy';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the exact chat grammar of Kamino Lend and Jupiter Lend on Solana (EN and PT), read before the Aave
 * sentences. A sentence names its operation, an amount (or "all" with the bound the owner authorizes), one of SOL / USDC / USDT and the protocol;
 * the market is a registry id, a Jupiter Lend vault pair or "Earn" when the protocol has several for that asset (never guessed). It authors the
 * Canvas card's own command (`ADD_CRYPTO_ACTION` with the protocol and market selection), so chat and Canvas produce the same IR.
 *
 *   supply 100 USDC to Kamino Lend on Solana            deposite 0.5 SOL na Jupiter Lend vault SOL/USDC como colateral
 *   borrow 50 USDC from Jupiter Lend vault SOL/USDC      pegue emprestado 50 USDC da Kamino na Solana
 *   repay 10 USDC to Kamino Lend                         pague tudo de USDC na Kamino no máximo 50.1
 *   repay all USDC to Kamino Lend at most 50.1           retire tudo de SOL da Jupiter Lend vault SOL/USDC esperado 1.5
 *   withdraw all SOL from Jupiter Lend vault 1 expected 1.5
 *
 * Kamino Lend and Jupiter Lend exist only on Solana mainnet-beta in FloFi, so the protocol names its network ("on Solana" is optional); a test
 * network is never one of them. "All" needs its bound: a Repay's ceiling (the most the wallet spends) or a Withdraw's expected amount — without
 * it the sentence is not this grammar (the conversation reads the owner's position and proposes the bound).
 */
const VERBS: readonly (readonly [SolanaLendingAction, string])[] = [
  ['supply', String.raw`supply|deposit|lend|fornecer|forne[çc]a|depositar|deposite|aplicar|aplique|colocar|coloque`],
  ['borrow', String.raw`borrow|(?:pegar|pegue|tomar|tome)\s+emprestado`],
  ['repay', String.raw`repay|pay\s+back|pagar|pague|quitar|quite`],
  ['withdraw', String.raw`withdraw|sacar|saque|retirar|retire|resgatar|resgate`],
];
const PROTOCOL = String.raw`(kamino(?:\s+lend)?|klend|jupiter\s+lend(?:ing)?|jup\s+lend|jlend)`;
const QUANTITY = String.raw`([0-9]+(?:\.[0-9]+)?|all|tudo)(?:\s+(?:of\s+my|my|of|meu|minha|o|a|de|do|da))?`;
const ASSET = String.raw`(SOL|USDC|USDT)(?:\s+(?:debt|loan|d[íi]vida))?`;
const PREPOSITION = String.raw`(?:to|into|on|in|from|at|na|no|em|da|do|pela|pelo|para\s+a|para\s+o)`;
const MARKET = String.raw`(?:\s+(?:(?:market|mercado)\s+)?(kamino-main-(?:sol|usdc|usdt)|jupiter-lend-(?:earn-(?:sol|usdc|usdt)|vault-[12]))` +
  String.raw`|\s+(?:borrow\s+)?(?:vault|cofre)\s+(SOL\/USDC|SOL\/USDT|1|2)|\s+(earn)|\s+main\s+market)?`;
const COLLATERAL = String.raw`(\s+(?:as\s+collateral|como\s+(?:colateral|garantia)))?`;
const NETWORK = String.raw`(?:\s+(?:on|na|em)\s+solana(?:\s+mainnet)?)?`;
const BOUND = String.raw`(?:\s+(at\s+most|spending\s+at\s+most|max(?:imum)?|no\s+m[áa]ximo|at[ée]|expected|esperad[oa]s?)\s+([0-9]+(?:\.[0-9]+)?))?`;
const POSITION = String.raw`(?:\s+(?:position|posi[çc][ãa]o)\s+([1-9A-HJ-NP-Za-km-z]{32,44}))?`;
const SENTENCE = (verbs: string) => new RegExp(String.raw`^(${verbs})\s+${QUANTITY}\s+${ASSET}\s+${PREPOSITION}\s+${PROTOCOL}${MARKET}${COLLATERAL}${NETWORK}${BOUND}${POSITION}\s*[.!]?$`, 'i');
const SENTENCES = VERBS.map(([action, verbs]) => [action, SENTENCE(verbs)] as const);

/** The protocol a written name means ("Kamino", "KLend" → Kamino Lend; "Jupiter Lend", "JLend" → Jupiter Lend), or null. Bare "Jupiter" is the swap aggregator. */
export function solanaLendingProtocolOfName(name: string): SolanaLendingProtocolId | null {
  const value = name.trim().toLowerCase().replace(/\s+/g, ' ');
  if (/^(?:kamino(?: lend)?|klend)$/.test(value)) return 'kamino-lend';
  if (/^(?:jupiter lend(?:ing)?|jup lend|jlend)$/.test(value)) return 'jupiter-lend';
  return null;
}
/** The registry market a written market phrase names for a protocol and action (an id, a vault pair or number, Earn), or a closed refusal code. */
function marketOf(protocol: SolanaLendingProtocolId, action: SolanaLendingAction, symbol: string, id: string | undefined, vault: string | undefined, earn: string | undefined,
  collateral: boolean): SolanaLendingMarketOption {
  const options = solanaLendingMarketOptions(protocol, action);
  let chosen: SolanaLendingMarketOption | null | undefined;
  if (id) chosen = solanaLendingMarketOption(id.toLowerCase(), action);
  else if (vault) {
    const wanted = vault.toUpperCase();
    chosen = options.find(option => option.product === 'JUPITER_VAULT' && (wanted === `${option.collateral?.symbol}/${option.debt?.symbol}` || option.marketId === `jupiter-lend-vault-${wanted}`));
  } else if (earn) chosen = options.find(option => option.product === 'JUPITER_EARN' && option.asset.symbol === symbol);
  else {
    chosen = solanaLendingMarketFor(protocol, action, symbol, collateral && protocol === 'jupiter-lend' ? 'JUPITER_VAULT' : undefined);
    // "Supply 100 USDC to Jupiter Lend as collateral": no market of that asset can back a loan there (only its Earn deposit takes it), so the
    // request is refused as such — never "name the market", which no market answers.
    const forAsset = options.filter(option => option.asset.symbol === symbol);
    if (!chosen) throw new Error(!forAsset.length ? 'SOLANA_LENDING_ASSET_UNSUPPORTED'
      : collateral && !forAsset.some(option => option.collateralEligible) ? 'SOLANA_LENDING_EARN_NOT_COLLATERAL' : 'SOLANA_LENDING_MARKET_REQUIRED');
  }
  if (!chosen || chosen.protocol !== protocol) throw new Error('SOLANA_LENDING_MARKET_UNSUPPORTED');
  if (chosen.asset.symbol !== symbol) throw new Error('SOLANA_LENDING_MARKET_ASSET_MISMATCH');
  // "As collateral" never lands in a Jupiter Lend Earn deposit (it can back no loan).
  if (collateral && !chosen.collateralEligible) throw new Error('SOLANA_LENDING_EARN_NOT_COLLATERAL');
  return chosen;
}
/**
 * A Solana lending chat sentence → the Canvas card's input, or null when the text is not this grammar. A sentence that is this grammar but names an
 * unsupported, ambiguous or inconsistent combination throws its closed `SOLANA_LENDING_*` code (never mapped to a nearby market).
 */
export function parseSolanaLendingChat(text: string): CryptoActionInput | null {
  for (const [action, sentence] of SENTENCES) {
    const match = sentence.exec(text.trim());
    if (!match) continue;
    const [, , quantity, symbolWritten, protocolWritten, id, vault, earn, collateral, boundWord, bound, position] = match;
    const protocol = solanaLendingProtocolOfName(protocolWritten!);
    if (!protocol) return null;
    const symbol = symbolWritten!.toUpperCase(), all = /^(?:all|tudo)$/i.test(quantity!);
    const ceiling = boundWord ? /^(?:at|spending|max|no)/i.test(boundWord) : false, expected = boundWord ? /^(?:expected|esperad)/i.test(boundWord) : false;
    if (all) {
      if (action !== 'repay' && action !== 'withdraw') throw new Error('SOLANA_LENDING_FULL_UNSUPPORTED');
      // "All" without its bound: the conversation reads the position and proposes the bound (never this grammar).
      if (!bound) return null;
      if (action === 'repay' ? !ceiling : !expected) throw new Error('SOLANA_LENDING_FULL_BOUND_INVALID');
    } else if (bound) throw new Error('SOLANA_LENDING_BOUND_UNEXPECTED');
    if (collateral && action !== 'supply' && action !== 'withdraw') throw new Error('SOLANA_LENDING_COLLATERAL_UNEXPECTED');
    const market = marketOf(protocol, action, symbol, id, vault, earn, Boolean(collateral));
    return { selection: { action, network: SOLANA_LENDING_NETWORK, from: market.asset.symbol, protocol, market: market.marketId }, amount: all ? bound! : quantity!,
      slippage: DEFAULT_SLIPPAGE, ...all ? { amountMode: 'FULL' as const } : {}, ...position ? { position } : {} };
  }
  return null;
}

const PREPOSITION_OF: Readonly<Record<SolanaLendingAction, string>> = { supply: 'to', borrow: 'from', repay: 'to', withdraw: 'from' };
/**
 * The canonical English sentence of a Solana lending step (what the Copilot proposes and the grammar above re-reads): it always names the protocol,
 * the registry market and Solana; "all" carries the bound (a Repay's ceiling, a Withdraw's expected amount); an explicit position is kept.
 */
export function solanaLendingSentence(input: { readonly protocol: SolanaLendingProtocolId; readonly action: SolanaLendingAction; readonly marketId: string;
  readonly amount: string; readonly mode?: 'EXACT' | 'FULL'; readonly position?: string }): string {
  const option = solanaLendingMarketOption(input.marketId, input.action);
  if (!option || option.protocol !== input.protocol) throw new Error('SOLANA_LENDING_MARKET_UNSUPPORTED');
  const full = input.mode === 'FULL', label = solanaLendingProtocolLabel(input.protocol)!;
  const bound = full ? input.action === 'repay' ? ` at most ${input.amount}` : ` expected ${input.amount}` : '';
  const position = input.position && input.position !== 'DEFAULT' ? ` position ${input.position}` : '';
  return `${input.action} ${full ? 'all' : input.amount} ${option.asset.symbol} ${PREPOSITION_OF[input.action]} ${label} market ${option.marketId} on Solana${bound}${position}`;
}
