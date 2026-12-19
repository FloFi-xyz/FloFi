// SPDX-License-Identifier: AGPL-3.0-only
import { ownDeclaration } from './node-declaration';
import { createExactInputSwapNode, readExactInputSwap, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { DEFAULT_SLIPPAGE } from './slippage-policy';
import { JUPITER_SOLANA_MAINNET, ORCA_WHIRLPOOLS_DEVNET, SOLANA_MAINNET_TOKENS, solanaSwapRuntime, solanaSwapTokenOn, solanaTokenOn, type SolanaDevnetTokenSymbol,
  type SolanaSwapRuntime, type SolanaSwapToken, type SolanaTokenSymbol } from '@defi-workflow-engine/action-registry';
import { solanaTokenDisplayLabel } from './token-display';

/**
 * Chat and canvas both author the canonical swap. The network selects the runtime below the IR:
 * Solana (mainnet-beta) through Jupiter, or Solana Devnet through Orca Whirlpools with valueless test tokens.
 */
export type SolanaNetwork = 'Solana' | 'Solana Devnet';
export type SolanaSwapSymbol = SolanaTokenSymbol | SolanaDevnetTokenSymbol;
/**
 * CG-005: a Solana mainnet token named by its exact mint and decimals (`mint@decimals`, as the universal bridge writes it), for a token from market
 * data that is not one of the listed symbols. It is never resolved by symbol, and Simulate verifies the mint on chain before any route is used.
 */
export type SolanaTokenReference = `${string}@${number}`;
export type SolanaSwapInput = { network: SolanaNetwork; from: SolanaSwapSymbol | SolanaTokenReference; to: SolanaSwapSymbol | SolanaTokenReference; amount: string; slippage: string };
const TOKEN_REFERENCE = /^([1-9A-HJ-NP-Za-km-z]{32,44})@(0|[1-9][0-9]{0,2})$/;
export const isSolanaTokenReference = (value: string): value is SolanaTokenReference => TOKEN_REFERENCE.test(value);
/** A swap side: a listed symbol of the network, or (mainnet only) an exact `mint@decimals` reference; a listed mint keeps its own decimals. */
function swapToken(runtime: SolanaSwapRuntime, value: string): SolanaSwapToken | undefined {
  if (Object.hasOwn(runtime.tokens, value)) return runtime.tokens[value];
  const reference = TOKEN_REFERENCE.exec(value);
  return reference ? solanaSwapTokenOn(runtime.chain, reference[1]!, Number(reference[2])) ?? undefined : undefined;
}
/** How a swap side reads back from a node: the listed symbol, or the exact `mint@decimals` of an unlisted mint. */
const sideOf = (chain: string, token: SolanaSwapToken): SolanaSwapSymbol | SolanaTokenReference =>
  solanaTokenOn(chain, token.mint) ? token.symbol as SolanaSwapSymbol : `${token.mint}@${token.decimals}`;
export const solanaTokens = Object.keys(SOLANA_MAINNET_TOKENS) as SolanaTokenSymbol[];
const runtimeFor = (network: SolanaNetwork): SolanaSwapRuntime | null =>
  solanaSwapRuntime(network === 'Solana' ? JUPITER_SOLANA_MAINNET.chain : network === 'Solana Devnet' ? ORCA_WHIRLPOOLS_DEVNET.chain : '');
export function solanaTokensFor(network: SolanaNetwork): SolanaSwapSymbol[] { return Object.keys(runtimeFor(network)?.tokens ?? {}) as SolanaSwapSymbol[]; }
/**
 * A swap side as shown: the listed label, or an unlisted mint's verified symbol (with its short mint only when that symbol is shared), else its
 * honest short mint (BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001, P07: `token-display.ts`). Presentation only: the side keeps its exact `mint@decimals`.
 */
export function solanaTokenLabel(network: SolanaNetwork, symbol: string): string {
  const reference = TOKEN_REFERENCE.exec(symbol);
  if (reference) return solanaTokenDisplayLabel(reference[1]!);
  return runtimeFor(network)?.tokens[symbol]?.label ?? symbol;
}
/**
 * P07: a swap side as the cards, canvas and summaries show it: an exact `mint@decimals` reference by its verified label (`token-display.ts`), any
 * listed symbol exactly as before. Presentation only.
 */
export function solanaSideShown(side: string): string {
  const reference = TOKEN_REFERENCE.exec(side);
  return reference ? solanaTokenDisplayLabel(reference[1]!) : side;
}
export function solanaTokenMint(network: SolanaNetwork, symbol: string): string {
  const runtime = runtimeFor(network);
  return runtime ? swapToken(runtime, symbol)?.mint ?? 'unsupported' : 'unsupported';
}
/** Honest, user-facing labels: Devnet never says Jupiter, mainnet always says real funds. */
export function solanaSwapLabels(network: SolanaNetwork): { network: string; provider: string; kind: string; testTokens: boolean } {
  return network === 'Solana Devnet' ? { network: 'Solana Devnet', provider: ORCA_WHIRLPOOLS_DEVNET.providerLabel, kind: 'SOLANA DEVNET · ORCA', testTokens: true }
    : { network: 'Solana', provider: 'Jupiter', kind: 'SOLANA · JUPITER', testTokens: false };
}
export function parseTokenAmount(text: string, decimals: number): string {
  if (typeof text !== 'string' || text.length === 0 || text.length > 40 || !/^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(text)) throw new Error('INVALID_AMOUNT');
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > decimals) throw new Error('AMOUNT_PRECISION');
  const units = BigInt(whole! + fraction.padEnd(decimals, '0'));
  if (units < 1n) throw new Error('AMOUNT_OUT_OF_RANGE');
  return units.toString();
}
export function formatTokenAmount(units: string, decimals: number): string {
  if (!/^(0|[1-9][0-9]*)$/.test(units)) return '--';
  // A token with no decimals has no fractional part: its base units are the amount itself (`slice(-0)` would read the whole string as fraction).
  if (decimals === 0) return units;
  const padded = units.padStart(decimals + 1, '0'), fraction = padded.slice(-decimals).replace(/0+$/, '');
  return padded.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}
export function createSolanaSwapNode(nodeId: string, input: SolanaSwapInput): SemanticWorkflow['nodes'][number] {
  const runtime = runtimeFor(input.network);
  if (!runtime) throw new Error('SOLANA_CLUSTER_UNSUPPORTED');
  const from = swapToken(runtime, input.from), to = swapToken(runtime, input.to);
  if (!from || !to) throw new Error('SOLANA_MINT_UNSUPPORTED');
  if (from.mint === to.mint) throw new Error('INVALID_ASSET_PAIR');
  if (!/^[1-9][0-9]{0,3}$/.test(input.slippage) || Number(input.slippage) > runtime.maximumSlippageBps) throw new Error('SOLANA_SLIPPAGE_OUT_OF_RANGE');
  const amount = parseTokenAmount(input.amount, from.decimals);
  if (BigInt(amount) > BigInt(from.maximumAmount)) throw new Error('AMOUNT_OUT_OF_RANGE');
  const maximumAmount = input.network === 'Solana' && BigInt(amount) <= 1_000_000_000_000n ? '1000000000000' : from.maximumAmount;
  return createExactInputSwapNode(nodeId, { chain: runtime.chain, input: { chainId: runtime.chain, address: from.mint, decimals: from.decimals },
    output: { chainId: runtime.chain, address: to.mint, decimals: to.decimals }, amount, slippageBps: Number(input.slippage),
    protocols: [runtime.protocol], maximumAmount });
}
export function solanaSwapDetails(node: SemanticWorkflow['nodes'][number] | { readonly actionType: string; readonly chainId: string }): SolanaSwapInput | null {
  node = ownDeclaration(node);
  if (node.actionType !== 'asset.swap.exact-input' || !node.chainId.startsWith('solana:')) return null;
  try {
    const fields = readExactInputSwap(node as SemanticWorkflow['nodes'][number]);
    const runtime = solanaSwapRuntime(fields.chain), from = solanaSwapTokenOn(fields.chain, fields.input.address, fields.input.decimals),
      to = solanaSwapTokenOn(fields.chain, fields.output.address, fields.output.decimals);
    if (!runtime || !from || !to) return null;
    return { network: runtime.network, from: sideOf(fields.chain, from), to: sideOf(fields.chain, to), amount: formatTokenAmount(fields.amount, from.decimals), slippage: String(fields.slippageBps) };
  } catch { return null; }
}
// BUILD-NORA-001: BRS is a listed Solana mainnet token (SOLANA_MAINNET_TOKENS); Devnet has none, so a Devnet BRS swap stays unsupported.
export const SOLANA_SWAP_PATTERN = /^swap ([0-9]+(?:\.[0-9]+)?) (test )?(SOL|USDC|USDT|BRS|devUSDC|[1-9A-HJ-NP-Za-km-z]{32,44}@[0-9]{1,3}) (?:to|for) (test )?(SOL|USDC|USDT|BRS|devUSDC|[1-9A-HJ-NP-Za-km-z]{32,44}@[0-9]{1,3}) on Solana( Devnet)?(?: (?:with )?slippage ([0-9]+) bps)?$/i;
/**
 * "test"/devUSDC tokens exist only on Devnet; on mainnet they resolve to an unsupported token rather than to a real asset. An exact `mint@decimals`
 * stays exactly as written (base58 is case-sensitive); Devnet refuses it.
 */
export function parseSolanaSwapChat(text: string): SolanaSwapInput | null {
  const match = SOLANA_SWAP_PATTERN.exec(text.trim());
  if (!match) return null;
  const devnet = Boolean(match[6]);
  const token = (test: string | undefined, symbol: string): SolanaSwapSymbol | SolanaTokenReference => {
    if (symbol.includes('@')) return test ? 'devUSDC' : symbol as SolanaTokenReference;
    const upper = symbol.toUpperCase();
    if (devnet) return upper === 'USDC' || upper === 'DEVUSDC' ? 'devUSDC' : upper as SolanaSwapSymbol;
    return test || upper === 'DEVUSDC' ? 'devUSDC' : upper as SolanaSwapSymbol;
  };
  return { network: devnet ? 'Solana Devnet' : 'Solana', from: token(match[2], match[3]!), to: token(match[4], match[5]!), amount: match[1]!, slippage: match[7] ?? DEFAULT_SLIPPAGE };
}
