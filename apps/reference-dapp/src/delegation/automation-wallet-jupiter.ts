// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002 (ADR-0012, Solana): the route of one swap, asked of Jupiter's `/build` through FloFi's existing client. Only one instruction of the answer is used,
 * `route_v2`, and only when it is exactly the swap of the grant (`readRoute`). What Jupiter suggests around it (accounts, wrapping, tips) is not: FloFi writes those itself.
 */
import { JUPITER_SOLANA_MAINNET, solanaTokenOn } from '@defi-workflow-engine/action-registry';
import { JUPITER_BUILD_PARAMETERS, parseJupiterBuild, readU64, type JupiterHttp, type SolanaInstruction } from '@defi-workflow-engine/reference-compiler';
import { accountsOf, MAX_UNIT_PRICE, readRoute, SOL_MINT, SOLANA_CHAIN, type SolanaCall } from './automation-wallet-solana.ts';
import { JUPITER_VENUES } from './jupiter-route-idl.ts';

export type JupiterCall = Extract<SolanaCall, { kind: 'JUPITER_SWAP' }>;
export type JupiterRoute = { readonly swap: SolanaInstruction; readonly quoted: bigint; readonly minimum: bigint; readonly price: bigint; readonly tables: readonly string[] };
const fail = (code: string): never => { throw new Error(code); };
export function routeQuery(call: JupiterCall, wallet: string): Record<string, string> {
  const sol = call.outputMint === SOL_MINT;
  return { inputMint: call.inputMint, outputMint: call.outputMint, amount: call.amount, taker: wallet, slippageBps: String(call.slippageBps), wrapAndUnwrapSol: String(sol || call.inputMint === SOL_MINT), maxAccounts: '40', dexes: JUPITER_VENUES, ...JUPITER_BUILD_PARAMETERS,
    ...sol ? { nativeDestinationAccount: call.recipient } : { destinationTokenAccount: accountsOf(call, wallet).destination } };
}
/** A key Jupiter does not take is not an outage: waiting does not mend it, and whoever runs this deployment has to know. */
const denied = (cause: unknown): never => { throw cause instanceof Error && cause.cause instanceof Error && /^JUPITER_HTTP_40[13]$/.test(cause.cause.message) ? new Error('JUPITER_KEY_REFUSED', { cause }) : cause; };
/** What Jupiter pays for this amount now. To show a price before a grant says what is the least, ask with a minimum of 1. */
export async function askRoute(http: JupiterHttp, call: JupiterCall, wallet: string, now: Date): Promise<JupiterRoute> {
  const input = solanaTokenOn(SOLANA_CHAIN, call.inputMint) ?? fail('AUTOMATION_WALLET_PAIR_UNSUPPORTED'), output = solanaTokenOn(SOLANA_CHAIN, call.outputMint) ?? fail('AUTOMATION_WALLET_PAIR_UNSUPPORTED');
  const parsed = parseJupiterBuild(await http(routeQuery(call, wallet)).catch(denied), { owner: wallet, input, output, amount: call.amount, slippageBps: call.slippageBps }, now.toISOString()), quoted = BigInt(parsed.quote.outAmount);
  // Said apart from a route that is not the one asked for: the market is under what the owner accepts, or so near it that the slippage could end there. Jupiter's program counts the slippage from its
  // own quote, so the least it guarantees is that quote less the slippage and never the owner's number itself, as on the other networks.
  if (quoted < BigInt(call.minimum)) fail('SWAP_BELOW_MINIMUM');
  if (quoted * BigInt(10_000 - call.slippageBps) < BigInt(call.minimum) * 10_000n) fail('SWAP_SLIPPAGE_BELOW_MINIMUM');
  const read = readRoute(call, wallet, parsed.swap);
  if (!read || read.quoted !== quoted) return fail('JUPITER_ROUTE_UNEXPECTED');
  const [bid] = parsed.computeBudget, price = bid && bid.programId === JUPITER_SOLANA_MAINNET.programs.computeBudget && bid.data.length === 9 && bid.data[0] === 3 ? readU64(bid.data, 1) : 0n;
  return { swap: parsed.swap, quoted, minimum: read.minimum, price: price > MAX_UNIT_PRICE ? MAX_UNIT_PRICE : price, tables: parsed.lookupTableAddresses };
}
