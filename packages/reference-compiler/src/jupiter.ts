// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_SOLANA_MAINNET as profile, isNoraBrs, solanaSwapTokenOn, solanaTokenOn, type SolanaSwapToken } from '@defi-workflow-engine/action-registry';
import { readExactInputSwap, EXACT_INPUT_SWAP_ACTION, isUniversalQuoteSubject, type SemanticWorkflow,
  type ArtifactSet, type SimulationBundle, type AuthorizationPolicy, type StrategyManifest, type ExecutionPlan } from '@defi-workflow-engine/workflow-contracts';
import { associatedTokenAddress, findProgramAddress, compileMessageV0, decodeLookupTable, decodeTokenAccount, fromBase64, parseMessageV0,
  readU16, readU64, serializeMessageV0, serializeTransaction, sha256Hex, solanaAddress, toBase64,
  u32Bytes, type SolanaInstruction } from './solana.js';
import { assertMessageRoundTrip, assertSolanaSwapReview, verifySignedSolanaSwap, type SignedSolanaTransaction, buildSolanaSwapArtifacts, estimateFee, readSolanaAccounts, readSolanaSwapBalances, requireSolanaSwapRuntime,
  rpcContextValue, setComputeUnitLimit, setComputeUnitPrice, simulateSolanaMessage, solanaSwapArtifactHash, solanaSwapDeltas, solanaSwapHash, solanaTokenAmount, verifySolanaCluster,
  type RawSolanaAccount, type SolanaBalances, type SolanaRouteStep, type SolanaRpc, type SolanaSwapQuote, type SolanaSwapSimulation } from './solana-swap.js';
import { SolanaPlatformFeeRefusal, solanaPlatformFeeInstructions, solanaPlatformFeeRequest, type SolanaPlatformFeeLeg, type SolanaPlatformFeeRequest } from './solana-platform-fee.js';
import { assertKoraMessage, assertKoraQuote, koraAta, koraPaidAccountCreation, koraPaymentInstruction, unsignedTransactionBytes, KORA_BASE_FEE_LAMPORTS,
  KORA_JUPITER_MAX_ACCOUNTS, KORA_MAX_COMPUTE_UNIT_PRICE, KORA_MECHANISM, KORA_TOKEN_PROGRAM, type KoraBuildOptions, type KoraFeeToken, type KoraGasTerms, type KoraPort } from './kora.js';
export { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
export type { SolanaToken, SolanaTokenSymbol } from '@defi-workflow-engine/action-registry';
// Shared Solana swap core, re-exported under its BUILD-014 import path.
export { assertMessageRoundTrip, estimateFee, readSolanaAccounts, setComputeUnitLimit, verifySolanaCluster } from './solana-swap.js';
export type { SolanaBalances, SolanaRpc } from './solana-swap.js';

export type JupiterHttp = (query: Record<string, string>, signal?: AbortSignal) => Promise<unknown>;
export type JupiterIntent = { owner: string; input: SolanaSwapToken; output: SolanaSwapToken; amount: string; slippageBps: number };
export type JupiterRouteStep = SolanaRouteStep;
export type JupiterQuote = SolanaSwapQuote;
export type JupiterSwapArgs = { instruction: 'route-v2' | 'shared-accounts-route-v2'; programAuthorityId: number | null; inAmount: string; quotedOutAmount: string; slippageBps: number; platformFeeBps: number; positiveSlippageBps: number };
export type JupiterInspection = { programs: string[]; computeUnitPrice: string; ownerInputAccount: string; ownerOutputAccount: string;
  wrappedSolAccount: string | null; ensuredAccounts: string[]; swap: JupiterSwapArgs };
export type JupiterSimulation = SolanaSwapSimulation;
export type JupiterReview = { format: 'gryloo.jupiter-review.v1'; workflow: SemanticWorkflow; chain: string; cluster: 'mainnet-beta'; owner: string;
  input: { symbol: string; mint: string; decimals: number }; output: { symbol: string; mint: string; decimals: number };
  amount: string; slippageBps: number; quote: JupiterQuote; routeCommitment: string; inspection: JupiterInspection; lookupTables: Record<string, string[]>;
  blockhash: string; lastValidBlockHeight: number; computeUnitLimit: number; computeUnitPrice: string; estimatedFeeLamports: string;
  message: string; messageHash: string; unsignedTransaction: string; simulationResult: JupiterSimulation; expiresAt: string;
  artifactSet: ArtifactSet; simulation: SimulationBundle; policy: AuthorizationPolicy; manifest: StrategyManifest; plan: ExecutionPlan; commitment: string;
  /** ADR-0010 §4: Pimlico's Kora fee payer fronts the SOL fee; the owner repays `gas.amount` of `gas.token` in this transaction. Absent: SOL. */
  gas?: KoraGasTerms;
  /**
   * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the FloFi platform fee, deducted from the owner's gross amount inside this same transaction: `amount`
   * stays the gross budget the owner entered (the wallet's total input debit), Jupiter swaps `quote.inAmount` = amount − fee, and the leg moves the
   * fee of the input asset to the treasury. Absent: none collected.
   */
  platformFee?: SolanaPlatformFeeLeg };

const P = profile.programs;
const LOOKUP_PROGRAM = 'AddressLookupTab1e1111111111111111111111111';
const fail = (code: string): never => { throw new Error(code); };
const uint = (value: unknown, code: string): string => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) < 1n << 64n ? value : fail(code);
/** The most lookup tables a Jupiter build may name: one per route hop at most (the route plan itself is bounded at 16 hops). */
export const JUPITER_MAX_LOOKUP_TABLES = 16;
const record = (value: unknown, code: string): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(code);
/** Historical names; the hash domains are the shared Solana swap ones. */
export const jupiterHash = solanaSwapHash;
export const jupiterArtifactHash = solanaSwapArtifactHash;

/** Read the canonical swap and resolve it against the exact Jupiter Solana profile. */
export function jupiterIntent(workflow: SemanticWorkflow, owner: string): JupiterIntent & { nodeId: string } {
  const nodes = workflow.nodes.filter(n => n.actionType === EXACT_INPUT_SWAP_ACTION && n.chainId.startsWith('solana:'));
  if (nodes.length !== 1 || workflow.nodes.some(n => n !== nodes[0] && !n.actionType.startsWith('mock-'))) fail('SOLANA_SWAP_ISOLATED_ONLY');
  const fields = readExactInputSwap(nodes[0]!);
  if (fields.chain !== profile.chain) fail('SOLANA_CLUSTER_UNSUPPORTED');
  // A listed token, or an exact unlisted mint (CG-005) that `verifyUnlistedMints` reads from the chain before any route is used.
  const input = solanaSwapTokenOn(profile.chain, fields.input.address, fields.input.decimals), output = solanaSwapTokenOn(profile.chain, fields.output.address, fields.output.decimals);
  if (!input || !output || input.mint === output.mint) fail('SOLANA_MINT_UNSUPPORTED');
  if (fields.protocols.join() !== profile.protocol) fail('SOLANA_SWAP_PROVIDER_UNSUPPORTED');
  if (!Number.isSafeInteger(fields.slippageBps) || fields.slippageBps < 1 || fields.slippageBps > profile.maximumSlippageBps) fail('SOLANA_SLIPPAGE_OUT_OF_RANGE');
  return { nodeId: nodes[0]!.nodeId, owner: solanaAddress(owner), input: input!, output: output!, amount: fields.amount, slippageBps: fields.slippageBps };
}
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
/**
 * CG-005: a mint named only by its address (not a listed token) is authority for nothing until the chain says so. Read before any route is used:
 * it must exist as an initialized mint of the classic SPL Token program (the only token program whose accounts and instructions this swap
 * verifies; a Token-2022 mint is refused by name) with exactly the decimals the workflow states. SOL, USDC and USDT were read from mainnet-beta
 * once (jupiter-solana.ts). BUILD-NORA-001: BRS is listed from Nora's documentation and indexer reads, not from that slot read, so it is read from
 * the chain here exactly like an unlisted mint.
 */
export async function verifyUnlistedMints(rpc: SolanaRpc, intent: Pick<JupiterIntent, 'input' | 'output'>): Promise<void> {
  const unlisted = [intent.input, intent.output].filter(token => !solanaTokenOn(profile.chain, token.mint) || isNoraBrs(profile.chain, token.mint));
  if (!unlisted.length) return;
  const { accounts } = await readSolanaAccounts(rpc, unlisted.map(token => token.mint));
  unlisted.forEach((token, i) => {
    const mint = accounts[i];
    if (!mint) return fail('SOLANA_MINT_NOT_FOUND');
    if (mint.owner !== P.token) fail(mint.owner === TOKEN_2022_PROGRAM ? 'SOLANA_TOKEN_PROGRAM_UNSUPPORTED' : 'SOLANA_MINT_INVALID');
    // Mint layout: mint authority (36), supply (8), decimals (u8 at 44), is_initialized (at 45), freeze authority (36) = 82 bytes.
    if (mint.data.length !== 82 || mint.data[45] !== 1) fail('SOLANA_MINT_INVALID');
    if (mint.data[44] !== token.decimals) fail('SOLANA_MINT_DECIMALS_MISMATCH');
  });
}
/** The balance code for a short input: the listed symbol, or TOKEN for an unlisted mint (its short label is not a code). */
const insufficient = (token: SolanaSwapToken) => `JUPITER_INSUFFICIENT_${solanaTokenOn(profile.chain, token.mint) ? token.symbol : 'TOKEN'}`;
/**
 * What every FloFi request to `/build` states, whoever makes it (BUILD-FLOFI-PRODUCT-RELIABILITY-003 P06). `transactionVersion`: FloFi compiles, reviews and signs v0 messages with lookup tables read from
 * the chain; unsaid, Jupiter's default becomes v1 on 2027-02-01, whose answer has neither tables nor compute budget instructions. `dynamicSwap`: a Dynamic Swap (JIT) step chooses its split when the
 * transaction executes, so neither the route a Review shows nor the compute limit its simulation gave would be the one that runs.
 */
export const JUPITER_BUILD_PARAMETERS = Object.freeze({ transactionVersion: '0', dynamicSwap: 'false' } as const);
/** The `ammKey` Jupiter gives a Dynamic Swap step: no account, and no route FloFi asked for. */
const DYNAMIC_SWAP_STEP = 'DynamicSwap11111111111111111111111111111112';
export function jupiterBuildQuery(intent: JupiterIntent): Record<string, string> {
  return { inputMint: intent.input.mint, outputMint: intent.output.mint, amount: intent.amount, taker: intent.owner,
    slippageBps: String(intent.slippageBps), wrapAndUnwrapSol: 'true', maxAccounts: '64', ...JUPITER_BUILD_PARAMETERS };
}

function instruction(value: unknown): SolanaInstruction {
  const ix = record(value, 'JUPITER_INSTRUCTION_INVALID');
  if (!Array.isArray(ix.accounts) || ix.accounts.length > 128) fail('JUPITER_INSTRUCTION_INVALID');
  return { programId: solanaAddress(ix.programId), data: fromBase64(ix.data, 4096),
    accounts: (ix.accounts as unknown[]).map(a => { const m = record(a, 'JUPITER_INSTRUCTION_INVALID');
      if (typeof m.isSigner !== 'boolean' || typeof m.isWritable !== 'boolean') fail('JUPITER_INSTRUCTION_INVALID');
      return { pubkey: solanaAddress(m.pubkey), isSigner: m.isSigner as boolean, isWritable: m.isWritable as boolean }; }) };
}
export type ParsedJupiterBuild = { quote: JupiterQuote; computeBudget: SolanaInstruction[]; setup: SolanaInstruction[]; swap: SolanaInstruction;
  cleanup: SolanaInstruction | null; lookupTableAddresses: string[] };

/** Quote validation: every economic field must equal the semantic intent; the minimum honours the slippage bound. */
export function parseJupiterBuild(value: unknown, intent: JupiterIntent, fetchedAt: string): ParsedJupiterBuild {
  const b = record(value, 'JUPITER_QUOTE_INVALID');
  // Asked for v0; an answer that says it is anything else is not compiled. One that says nothing is v0 (Jupiter named no version before it had two).
  if (b.transactionVersion !== undefined && b.transactionVersion !== 0) fail('JUPITER_TRANSACTION_VERSION_UNSUPPORTED');
  if (b.inputMint !== intent.input.mint) fail('JUPITER_INPUT_MINT_MISMATCH');
  if (b.outputMint !== intent.output.mint) fail('JUPITER_OUTPUT_MINT_MISMATCH');
  if (uint(b.inAmount, 'JUPITER_QUOTE_INVALID') !== intent.amount) fail('JUPITER_INPUT_AMOUNT_MISMATCH');
  if (b.swapMode !== 'ExactIn') fail('JUPITER_SWAP_MODE_UNSUPPORTED');
  if (b.slippageBps !== intent.slippageBps) fail('JUPITER_SLIPPAGE_MISMATCH');
  const out = BigInt(uint(b.outAmount, 'JUPITER_QUOTE_INVALID')), min = BigInt(uint(b.otherAmountThreshold, 'JUPITER_QUOTE_INVALID'));
  if (out <= 0n || min <= 0n || min > out || min < out * BigInt(10_000 - intent.slippageBps) / 10_000n) fail('JUPITER_MINIMUM_OUTPUT_INVALID');
  if (typeof b.priceImpactPct !== 'string' || !/^-?(0|[1-9][0-9]*)(\.[0-9]{1,30})?$/.test(b.priceImpactPct)) fail('JUPITER_QUOTE_INVALID');
  if (!Array.isArray(b.routePlan) || b.routePlan.length < 1 || b.routePlan.length > 16) fail('JUPITER_ROUTE_INVALID');
  const routePlan = (b.routePlan as unknown[]).map(step => {
    const s = record(step, 'JUPITER_ROUTE_INVALID'), info = record(s.swapInfo, 'JUPITER_ROUTE_INVALID');
    if (typeof info.label !== 'string' || info.label.length > 64 || typeof s.bps !== 'number' || !Number.isInteger(s.bps) || s.bps < 1 || s.bps > 10_000 || info.ammKey === DYNAMIC_SWAP_STEP) fail('JUPITER_ROUTE_INVALID');
    return { label: info.label as string, ammKey: solanaAddress(info.ammKey), inputMint: solanaAddress(info.inputMint), outputMint: solanaAddress(info.outputMint),
      inAmount: uint(info.inAmount, 'JUPITER_ROUTE_INVALID'), outAmount: uint(info.outAmount, 'JUPITER_ROUTE_INVALID'), bps: s.bps as number };
  });
  if (routePlan.filter(s => s.inputMint === intent.input.mint).reduce((sum, s) => sum + s.bps, 0) !== 10_000 ||
      !routePlan.some(s => s.outputMint === intent.output.mint)) fail('JUPITER_ROUTE_INVALID');
  if (!Array.isArray(b.computeBudgetInstructions) || !Array.isArray(b.setupInstructions) || !Array.isArray(b.otherInstructions)) fail('JUPITER_INSTRUCTION_INVALID');
  if ((b.otherInstructions as unknown[]).length) fail('JUPITER_UNEXPECTED_INSTRUCTION');
  if (b.tipInstruction !== null && b.tipInstruction !== undefined) fail('JUPITER_TIP_UNSUPPORTED');
  // V2-QA-015: Jupiter uses about one lookup table per route hop, and its route for the same request changes from quote to quote: a 5-hop USDC → SOL
  // route (5 tables) was refused here by a fixed cap of 4, then the next quote passed. The bound is now the route's own (16 hops). A table is still
  // trusted only as read from the chain (`verifyLookupTables`: owned by the lookup-table program, active), and the compiled message must still fit
  // a Solana transaction (SOLANA_TRANSACTION_TOO_LARGE).
  const tables = b.addressesByLookupTableAddress === null ? {} : record(b.addressesByLookupTableAddress, 'JUPITER_LOOKUP_TABLE_INVALID');
  if (Object.keys(tables).length > JUPITER_MAX_LOOKUP_TABLES) fail('JUPITER_LOOKUP_TABLE_INVALID');
  return { quote: { inAmount: intent.amount, outAmount: out.toString(), otherAmountThreshold: min.toString(), priceImpactPct: b.priceImpactPct as string,
      slippageBps: intent.slippageBps, routePlan, fetchedAt },
    computeBudget: (b.computeBudgetInstructions as unknown[]).map(instruction), setup: (b.setupInstructions as unknown[]).map(instruction),
    swap: instruction(b.swapInstruction), cleanup: b.cleanupInstruction === null ? null : instruction(b.cleanupInstruction),
    lookupTableAddresses: Object.keys(tables).map(solanaAddress) };
}

/** Read a verified provider recommendation. Manual limits above 3% require an explicit user choice. */
export async function readJupiterSlippageRecommendation(intent: JupiterIntent, http: JupiterHttp, observedAt: string): Promise<JupiterQuote> {
  const value = record(await http({ ...jupiterBuildQuery(intent), slippageBps: 'rtse' }), 'JUPITER_RTSE_INVALID');
  const slippageBps = value.slippageBps;
  if (typeof slippageBps !== 'number' || !Number.isSafeInteger(slippageBps) || slippageBps < 1 || slippageBps > 300) fail('JUPITER_RTSE_OUT_OF_RANGE');
  const parsed = parseJupiterBuild(value, { ...intent, slippageBps: slippageBps as number }, observedAt);
  const swap = decodeJupiterSwap(parsed.swap.data);
  if (parsed.swap.programId !== P.jupiter || swap.inAmount !== intent.amount || swap.quotedOutAmount !== parsed.quote.outAmount ||
      swap.slippageBps !== slippageBps || swap.platformFeeBps !== 0 || swap.positiveSlippageBps !== 0) fail('JUPITER_RTSE_INVALID');
  return parsed.quote;
}

/** route_v2 / shared_accounts_route_v2: [id: u8 (shared only)] in_amount u64, quoted_out_amount u64, slippage_bps u16, platform_fee_bps u16, positive_slippage_bps u16, route_plan. */
export function decodeJupiterSwap(data: Uint8Array): JupiterSwapArgs {
  const discriminator = Buffer.from(data.slice(0, 8)).toString('hex');
  const shared = discriminator === profile.sharedAccountsRouteV2Discriminator;
  if (!shared && discriminator !== profile.routeV2Discriminator) fail('JUPITER_SWAP_INSTRUCTION_UNSUPPORTED');
  const at = shared ? 9 : 8;
  if (data.length < at + 26) fail('JUPITER_SWAP_INSTRUCTION_UNSUPPORTED');
  return { instruction: shared ? 'shared-accounts-route-v2' : 'route-v2', programAuthorityId: shared ? data[8]! : null,
    inAmount: readU64(data, at).toString(), quotedOutAmount: readU64(data, at + 8).toString(), slippageBps: readU16(data, at + 16),
    platformFeeBps: readU16(data, at + 18), positiveSlippageBps: readU16(data, at + 20) };
}
const ata = (owner: string, mint: string) => associatedTokenAddress(owner, mint, P.token, P.associatedToken);
const meta = (ix: SolanaInstruction, i: number) => ix.accounts[i] ?? fail('JUPITER_INSTRUCTION_ACCOUNTS_INVALID');

/** Do not blindly sign: every top-level instruction must match an allowlisted, owner-bound shape. */
export function inspectJupiterInstructions(parsed: ParsedJupiterBuild, intent: JupiterIntent): JupiterInspection {
  const { owner, input, output } = intent;
  const inputAccount = ata(owner, input.mint), outputAccount = ata(owner, output.mint);
  const wrapped = input.native ? inputAccount : output.native ? outputAccount : null;
  let computeUnitPrice = '0';
  if (parsed.computeBudget.length > 1) fail('JUPITER_UNEXPECTED_INSTRUCTION');
  for (const ix of parsed.computeBudget) {
    if (ix.programId !== P.computeBudget || ix.accounts.length || ix.data.length !== 9 || ix.data[0] !== 3) fail('JUPITER_UNEXPECTED_INSTRUCTION');
    computeUnitPrice = readU64(ix.data, 1).toString();
  }
  if (BigInt(computeUnitPrice) > 50_000_000n) fail('JUPITER_PRIORITY_FEE_TOO_HIGH');
  const created: string[] = [];
  let wrappedLamports = 0n, synced = false;
  for (const ix of parsed.setup) {
    if (ix.programId === P.associatedToken) {
      const [payer, account, wallet, mint, system, token] = [0, 1, 2, 3, 4, 5].map(i => meta(ix, i));
      if (ix.data.length !== 1 || ix.data[0] !== 1 || ix.accounts.length !== 6 || payer!.pubkey !== owner || !payer!.isSigner ||
          wallet!.pubkey !== owner || system!.pubkey !== P.system || token!.pubkey !== P.token ||
          ![input.mint, output.mint].includes(mint!.pubkey) || account!.pubkey !== ata(owner, mint!.pubkey)) fail('JUPITER_SETUP_UNEXPECTED');
      created.push(account!.pubkey);
    } else if (ix.programId === P.system) {
      // Wrap exactly the reviewed SOL input from the owner into the owner's own wrapped-SOL account.
      if (!input.native || ix.data.length !== 12 || Buffer.from(ix.data.slice(0, 4)).toString('hex') !== Buffer.from(u32Bytes(2)).toString('hex') ||
          ix.accounts.length !== 2 || meta(ix, 0).pubkey !== owner || meta(ix, 1).pubkey !== wrapped || wrappedLamports) fail('JUPITER_SETUP_UNEXPECTED');
      wrappedLamports = readU64(ix.data, 4);
    } else if (ix.programId === P.token) {
      if (!input.native || ix.data.length !== 1 || ix.data[0] !== 17 || ix.accounts.length !== 1 || meta(ix, 0).pubkey !== wrapped || synced) fail('JUPITER_SETUP_UNEXPECTED');
      synced = true;
    } else fail('JUPITER_SETUP_UNEXPECTED');
  }
  if (input.native && (wrappedLamports !== BigInt(intent.amount) || !synced)) fail('JUPITER_WRAP_AMOUNT_MISMATCH');
  const swap = parsed.swap;
  if (swap.programId !== P.jupiter) fail('JUPITER_PROGRAM_MISMATCH');
  const args = decodeJupiterSwap(swap.data);
  if (args.inAmount !== intent.amount) fail('JUPITER_INPUT_AMOUNT_MISMATCH');
  if (args.quotedOutAmount !== parsed.quote.outAmount || args.slippageBps !== intent.slippageBps) fail('JUPITER_MINIMUM_OUTPUT_INVALID');
  if (args.platformFeeBps !== 0 || args.positiveSlippageBps !== 0) fail('JUPITER_FEE_UNEXPECTED');
  // Leading accounts are fixed by the instruction; output must land in the owner's own token account.
  const authority = args.programAuthorityId === null ? null : findProgramAddress([new TextEncoder().encode('authority'), Uint8Array.of(args.programAuthorityId)], P.jupiter);
  const fixed = authority === null
    ? [owner, inputAccount, outputAccount, input.mint, output.mint, P.token, P.token, P.jupiter, P.jupiterEventAuthority, P.jupiter]
    : [authority, owner, inputAccount, ata(authority, input.mint), ata(authority, output.mint), outputAccount, input.mint, output.mint, P.token, P.token, P.jupiterEventAuthority, P.jupiter];
  const ownerAt = authority === null ? 0 : 1, inputMintAt = authority === null ? 3 : 6;
  fixed.forEach((key, i) => { if (meta(swap, i).pubkey !== key) fail(i === ownerAt ? 'JUPITER_OWNER_MISMATCH' : i === inputMintAt ? 'JUPITER_INPUT_MINT_MISMATCH' :
    i === inputMintAt + 1 ? 'JUPITER_OUTPUT_MINT_MISMATCH' : 'JUPITER_RECIPIENT_UNEXPECTED'); });
  if (!meta(swap, ownerAt).isSigner) fail('JUPITER_OWNER_MISMATCH');
  if (parsed.cleanup) {
    const c = parsed.cleanup;
    if (!wrapped || c.programId !== P.token || c.data.length !== 1 || c.data[0] !== 9 || c.accounts.length !== 3 || meta(c, 0).pubkey !== wrapped ||
        meta(c, 1).pubkey !== owner || meta(c, 2).pubkey !== owner) fail('JUPITER_CLEANUP_UNEXPECTED');
  } else if (wrapped) fail('JUPITER_CLEANUP_MISSING');
  const all = [...parsed.computeBudget, ...parsed.setup, swap, ...parsed.cleanup ? [parsed.cleanup] : []];
  if (all.some(ix => ix.accounts.some(a => a.isSigner && a.pubkey !== owner))) fail('JUPITER_UNEXPECTED_SIGNER');
  return { programs: [...new Set(all.map(ix => ix.programId))], computeUnitPrice, ownerInputAccount: inputAccount, ownerOutputAccount: outputAccount,
    wrappedSolAccount: wrapped, ensuredAccounts: created, swap: args };
}

export function jupiterInstructions(parsed: ParsedJupiterBuild, units: number): SolanaInstruction[] {
  return [setComputeUnitLimit(units), ...parsed.computeBudget, ...parsed.setup, parsed.swap, ...parsed.cleanup ? [parsed.cleanup] : []];
}
export async function readJupiterBalances(rpc: SolanaRpc, intent: JupiterIntent, inspection: Pick<JupiterInspection, 'ownerInputAccount' | 'ownerOutputAccount'>): Promise<SolanaBalances> {
  return readSolanaSwapBalances(rpc, intent, inspection);
}
/** Lookup-table contents come from the chain, never from Jupiter's response. */
export async function verifyLookupTables(rpc: SolanaRpc, addresses: string[]): Promise<Record<string, string[]>> {
  if (!addresses.length) return {};
  const { accounts } = await readSolanaAccounts(rpc, addresses);
  return Object.fromEntries(addresses.map((address, i) => {
    const a = accounts[i];
    if (!a || a.owner !== LOOKUP_PROGRAM) fail('JUPITER_LOOKUP_TABLE_UNVERIFIED');
    const table = decodeLookupTable(a!.data);
    if (!table.active) fail('JUPITER_LOOKUP_TABLE_INACTIVE');
    return [address, table.addresses];
  }));
}
export const jupiterDeltas = (intent: JupiterIntent, pre: SolanaBalances, post: SolanaBalances, fee: bigint, created: bigint) => solanaSwapDeltas(intent, pre, post, fee, created, 'JUPITER');
async function simulateMessage(rpc: SolanaRpc, message: Uint8Array, intent: JupiterIntent, inspection: JupiterInspection, extra: readonly string[] = []) {
  const { unitsConsumed, logs, accounts } = await simulateSolanaMessage(rpc, message, [intent.owner, inspection.ownerInputAccount, inspection.ownerOutputAccount, ...extra], 'JUPITER');
  const [owner, inAccount, outAccount, ...rest] = accounts;
  return { unitsConsumed, logs, owner: owner!, inAccount: inAccount!, outAccount: outAccount!, extra: rest };
}

/** A settled read's value, or its own failure (callers judge them in the original sequential order). */
function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}
function swapBudget(intent: JupiterIntent & { nodeId: string }, request: SolanaPlatformFeeRequest | undefined, counterparties: readonly string[]) {
  // The platform fee is deducted from the gross amount: Jupiter quotes and builds the net amount; the owner's total input debit stays the gross.
  const platform = request ? solanaPlatformFeeRequest(request, { owner: intent.owner, counterparties }) : null;
  if (platform && BigInt(platform.amount) >= BigInt(intent.amount)) throw new SolanaPlatformFeeRefusal('PLATFORM_FEE_AMOUNT_INVALID');
  const swapIntent: JupiterIntent & { nodeId: string } = platform ? { ...intent, amount: (BigInt(intent.amount) - BigInt(platform.amount)).toString() } : intent;
  const treasuryKey = platform ? intent.input.native ? platform.treasury : associatedTokenAddress(platform.treasury, intent.input.mint, P.token, P.associatedToken) : null;
  return { swapIntent, platform, treasuryKey };
}
function swapFeeLeg(intent: JupiterIntent, platform: SolanaPlatformFeeRequest | null, treasuryKey: string | null, treasury: RawSolanaAccount) {
  // The treasury must already exist: its System wallet (SOL) or its own classic token account of the input mint (never created at the owner's cost).
  let leg: SolanaPlatformFeeLeg | null = null;
  if (platform) {
    const balance = intent.input.native ? treasury && treasury.owner === P.system && treasury.data.length === 0 ? treasury.lamports : null
      : feeTokenBalance(treasury, platform.treasury, intent.input.mint);
    if (balance === null) throw new SolanaPlatformFeeRefusal('PLATFORM_FEE_TREASURY_ACCOUNT_UNAVAILABLE');
    leg = { policyId: platform.policyId, treasury: platform.treasury, amount: platform.amount, asset: { mint: intent.input.native ? null : intent.input.mint, decimals: intent.input.decimals,
      program: intent.input.native ? 'native' : 'spl-token' }, treasuryAccount: intent.input.native ? null : treasuryKey, tokenProgramId: intent.input.native ? null : P.token,
      treasuryBalanceBefore: balance.toString() };
  }
  return leg;
}
function assertSwapFeeCredit(leg: SolanaPlatformFeeLeg | null, after: RawSolanaAccount) {
  if (leg) {
    const credited = leg.asset.program === 'native' ? after?.lamports ?? 0n : feeTokenBalance(after, leg.treasury, leg.asset.mint!) ?? -1n;
    if (credited - BigInt(leg.treasuryBalanceBefore) !== BigInt(leg.amount)) fail('JUPITER_SIMULATED_PLATFORM_FEE_MISMATCH');
  }
}

/** Read-only: Jupiter /build, chain-verified tables, exact v0 message, RPC simulation, review artifacts. Never sends. */
export async function simulateJupiterSwap(workflow: SemanticWorkflow, ownerInput: string, http: JupiterHttp, rpc: SolanaRpc, now = Date.now(),
  options: { readonly platformFee?: SolanaPlatformFeeRequest } = {}): Promise<JupiterReview> {
  if (isUniversalQuoteSubject(ownerInput)) fail('JUPITER_OWNER_INVALID');
  const intent = jupiterIntent(workflow, ownerInput);
  const fetchedAt = new Date(now).toISOString();
  const { platform, swapIntent, treasuryKey } = swapBudget(intent, options.platformFee, []);
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the cluster check (one RPC read) and Jupiter's /build (one HTTPS read) are independent, so they run
  // together; the cluster verdict is still decided first, and nothing from /build is used unless the cluster is mainnet-beta.
  // The fee leg adds the treasury key (and, for a token, its account): a smaller route account budget keeps the message within the size limit.
  const query = platform ? { ...jupiterBuildQuery(swapIntent), maxAccounts: '56' } : jupiterBuildQuery(swapIntent);
  const [cluster, build, mints] = await Promise.allSettled([verifySolanaCluster(rpc, profile.genesisHash), http(query), verifyUnlistedMints(rpc, intent)]);
  settledValue(cluster);
  settledValue(mints);
  const parsed = parseJupiterBuild(settledValue(build), swapIntent, fetchedAt);
  const inspection = inspectJupiterInstructions(parsed, swapIntent);
  // The verified lookup tables, the owner's balances and the latest blockhash are independent reads: asked together, judged in the original order.
  const [tablesRead, balancesRead, latestRead, treasuryRead] = await Promise.allSettled([verifyLookupTables(rpc, parsed.lookupTableAddresses),
    readJupiterBalances(rpc, intent, inspection), rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]),
    treasuryKey ? readSolanaAccounts(rpc, [treasuryKey]) : Promise.resolve(null)]);
  const tables = settledValue(tablesRead), pre = settledValue(balancesRead);
  const leg = swapFeeLeg(intent, platform, treasuryKey, settledValue(treasuryRead)?.accounts[0] ?? null);
  const legInstructions = leg ? solanaPlatformFeeInstructions(leg, intent.owner, inspection.ownerInputAccount, P) : [];
  const allInstructions = (units: number) => [...jupiterInstructions(parsed, units), ...legInstructions];
  if (inspection.wrappedSolAccount && (intent.input.native ? pre.input : pre.output) !== null) fail('JUPITER_WRAPPED_SOL_ACCOUNT_PRESENT');
  if (!intent.input.native && BigInt(pre.input ?? '0') < BigInt(intent.amount)) fail(insufficient(intent.input));
  const latest = rpcContextValue(settledValue(latestRead));
  const blockhash = solanaAddress(latest.blockhash), lastValidBlockHeight = latest.lastValidBlockHeight;
  if (!Number.isSafeInteger(lastValidBlockHeight)) fail('SOLANA_RPC_INVALID');
  const compile = (units: number) => {
    try { return serializeMessageV0(compileMessageV0(intent.owner, allInstructions(units), blockhash, tables)); }
    // A leg that does not fit the transaction is refused as a leg (the swap stays available without collection, and says so), never squeezed.
    catch (cause) { if (leg && cause instanceof Error && /TOO_LARGE/.test(cause.message)) throw new SolanaPlatformFeeRefusal('PLATFORM_FEE_TRANSACTION_TOO_LARGE'); throw cause; }
  };
  const watch = leg ? [treasuryKey!] : [];
  const probe = await simulateMessage(rpc, compile(profile.maximumComputeUnits), intent, inspection, watch);
  const units = Math.min(profile.maximumComputeUnits, Math.ceil(probe.unitsConsumed * 1.2) + 10_000);
  const messageBytes = compile(units);
  assertMessageRoundTrip(messageBytes, allInstructions(units), intent.owner, tables);
  const final = await simulateMessage(rpc, messageBytes, intent, inspection, watch);
  assertSwapFeeCredit(leg, final.extra[0] ?? null);
  const fee = BigInt(estimateFee(units, inspection.computeUnitPrice, profile.baseFeeLamports));
  const post: SolanaBalances = { slot: pre.slot, ownerLamports: final.owner?.lamports.toString() ?? '0',
    input: solanaTokenAmount(final.inAccount, intent.owner, intent.input.mint), output: solanaTokenAmount(final.outAccount, intent.owner, intent.output.mint) };
  // A new owner output token account keeps a refundable rent deposit; the temporary wrapped-SOL account is closed.
  const created = !intent.output.native && pre.output === null ? final.outAccount?.lamports ?? 0n : 0n;
  if (BigInt(pre.ownerLamports) < fee + created + (intent.input.native ? BigInt(intent.amount) : 0n)) fail('JUPITER_INSUFFICIENT_SOL');
  const deltas = jupiterDeltas(intent, pre, post, fee, created);
  // Native legs tolerate whether the simulator debited the fee; token legs must be exact.
  const tolerance = (native: boolean) => native ? fee : 0n;
  if (deltas.inputSpent < BigInt(intent.amount) - tolerance(intent.input.native) || deltas.inputSpent > BigInt(intent.amount) + tolerance(intent.input.native)) fail('JUPITER_SIMULATED_INPUT_MISMATCH');
  if (deltas.outputReceived + tolerance(intent.output.native) < BigInt(parsed.quote.otherAmountThreshold)) fail('JUPITER_SIMULATED_OUTPUT_BELOW_MINIMUM');
  const simulationResult: JupiterSimulation = { slot: pre.slot, unitsConsumed: final.unitsConsumed, logs: final.logs, pre, post,
    inputSpent: deltas.inputSpent.toString(), outputReceived: deltas.outputReceived.toString(), accountCreationLamports: created.toString(), feeLamports: fee.toString() };
  const expiresAt = new Date(now + profile.reviewTtlSeconds * 1000).toISOString();
  const routeCommitment = jupiterHash({ routePlan: parsed.quote.routePlan, swapData: toBase64(parsed.swap.data), swapAccounts: parsed.swap.accounts });
  const message = toBase64(messageBytes), messageHash = sha256Hex(messageBytes);
  const { artifactSet, simulation, policy, manifest, plan } = buildSolanaSwapArtifacts({ runtime: requireSolanaSwapRuntime(profile.chain), workflow,
    nodeId: intent.nodeId, intent, quote: parsed.quote, quoteArtifact: { quote: parsed.quote, routeCommitment, messageHash, tables },
    messageHash, contract: { address: P.jupiter, version: 'jupiter-v6' }, functionId: 'route-v2', maximumNetworkCostLamports: fee + created,
    lastValidBlockHeight: lastValidBlockHeight as number, expiresAt, reviewTtlSeconds: profile.reviewTtlSeconds, ...leg ? { platformFee: { treasury: leg.treasury, amount: leg.amount } } : {} });
  const review: Omit<JupiterReview, 'commitment'> = { format: 'gryloo.jupiter-review.v1', workflow, chain: profile.chain, cluster: 'mainnet-beta', owner: intent.owner,
    input: { symbol: intent.input.symbol, mint: intent.input.mint, decimals: intent.input.decimals },
    output: { symbol: intent.output.symbol, mint: intent.output.mint, decimals: intent.output.decimals },
    amount: intent.amount, slippageBps: intent.slippageBps, quote: parsed.quote, routeCommitment, inspection, lookupTables: tables, blockhash,
    lastValidBlockHeight: lastValidBlockHeight as number, computeUnitLimit: units, computeUnitPrice: inspection.computeUnitPrice,
    estimatedFeeLamports: fee.toString(), message, messageHash, unsignedTransaction: toBase64(serializeTransaction(null, messageBytes)),
    simulationResult, expiresAt, artifactSet, simulation, policy, manifest, plan, ...leg ? { platformFee: leg } : {} };
  return { ...review, commitment: jupiterHash(review) };
}

/** A classic SPL token account's balance for (owner, mint), or null when it does not exist or is not that owner's account of that mint. */
function feeTokenBalance(account: RawSolanaAccount, wallet: string, mint: string): bigint | null {
  if (!account || account.owner !== KORA_TOKEN_PROGRAM || account.data.length !== 165) return null;
  const decoded = decodeTokenAccount(account.data);
  return decoded.owner === wallet && decoded.mint === mint ? decoded.amount : null;
}
/** Kora mode fee tokens in the order a swap tries them: the swap's own input token first (the owner surely holds it), then the configured order. */
export function koraFeeTokenOrder(tokens: readonly KoraFeeToken[], inputMint: string): KoraFeeToken[] {
  return [...tokens.filter(t => t.mint === inputMint), ...tokens.filter(t => t.mint !== inputMint)];
}
/**
 * ADR-0010 §4: the same swap with Pimlico's hosted Kora fee payer, for an owner whose SOL cannot pay the network fee. Called by the gas policy only
 * after the native build failed for lack of SOL; refuses with `KORA_NATIVE_COVERS` when the owner's SOL covers the worst-case native cost (native
 * stays the default and is never switched on a guess). Read-only: Jupiter `/build` (a smaller account budget, so two signatures fit), the chain,
 * one Kora quote per fee token tried. The message names the pinned Kora signer as fee payer (static key 0, its slot left for Kora), hands Kora
 * the rent of the owner's ATA creations (charged in the token fee), caps the priority fee, and ends with the owner's repayment `TransferChecked`
 * of exactly the quoted amount. Never signs or sends; refusals are closed `KORA_*` codes.
 */
export async function simulateKoraJupiterSwap(workflow: SemanticWorkflow, ownerInput: string, http: JupiterHttp, rpc: SolanaRpc, kora: KoraPort, now = Date.now(),
  options: KoraBuildOptions = {}): Promise<JupiterReview> {
  if (isUniversalQuoteSubject(ownerInput)) fail('JUPITER_OWNER_INVALID');
  const intent = jupiterIntent(workflow, ownerInput), owner = intent.owner;
  const { platform, swapIntent, treasuryKey } = swapBudget(intent, options.platformFee, [kora.feePayer, kora.paymentAddress]);
  const fetchedAt = new Date(now).toISOString();
  const [cluster, build, tokensRead, mints] = await Promise.allSettled([verifySolanaCluster(rpc, profile.genesisHash),
    // The platform leg adds the treasury key (and, for a token, its account) as the native path does: the same eight-account smaller route budget.
    http({ ...jupiterBuildQuery(swapIntent), maxAccounts: platform ? String(Number(KORA_JUPITER_MAX_ACCOUNTS) - 8) : KORA_JUPITER_MAX_ACCOUNTS }), kora.tokens(), verifyUnlistedMints(rpc, intent)]);
  settledValue(cluster);
  settledValue(mints);
  const parsed = parseJupiterBuild(settledValue(build), swapIntent, fetchedAt);
  const inspection = inspectJupiterInstructions(parsed, swapIntent);
  const tokens = koraFeeTokenOrder(settledValue(tokensRead), intent.input.mint);
  if (!tokens.length) fail('KORA_FEE_TOKEN_UNSUPPORTED');
  const feeKeys = tokens.flatMap(t => [koraAta(owner, t.mint), koraAta(kora.paymentAddress, t.mint)]);
  const [tablesRead, balancesRead, latestRead, feeRead, rentRead, treasuryRead] = await Promise.allSettled([verifyLookupTables(rpc, parsed.lookupTableAddresses),
    readJupiterBalances(rpc, intent, inspection), rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]), readSolanaAccounts(rpc, feeKeys),
    rpc('getMinimumBalanceForRentExemption', [165, { commitment: 'confirmed' }]), treasuryKey ? readSolanaAccounts(rpc, [treasuryKey]) : Promise.resolve(null)]);
  const tables = settledValue(tablesRead), pre = settledValue(balancesRead);
  const leg = swapFeeLeg(intent, platform, treasuryKey, settledValue(treasuryRead)?.accounts[0] ?? null);
  if (inspection.wrappedSolAccount && (intent.input.native ? pre.input : pre.output) !== null) fail('JUPITER_WRAPPED_SOL_ACCOUNT_PRESENT');
  if (!intent.input.native && BigInt(pre.input ?? '0') < BigInt(intent.amount)) fail(insufficient(intent.input));
  const latest = rpcContextValue(settledValue(latestRead)), feeAccounts = settledValue(feeRead).accounts, rentValue = settledValue(rentRead);
  const blockhash = solanaAddress(latest.blockhash), lastValidBlockHeight = latest.lastValidBlockHeight;
  if (!Number.isSafeInteger(lastValidBlockHeight) || !Number.isSafeInteger(rentValue) || (rentValue as number) <= 0) fail('SOLANA_RPC_INVALID');
  const rent = BigInt(rentValue as number), amount = BigInt(intent.amount);
  // Native first: the owner's SOL that would pay the worst-case native cost (fee at the compute ceiling, the account rent it would advance, any SOL
  // input) keeps the native message. Only a provable shortfall continues.
  // The Kora-funded wrapped-account rent returned on close cannot fund any part of the owner's gross budget.
  if (intent.input.native && BigInt(pre.ownerLamports) < amount) fail('JUPITER_INSUFFICIENT_SOL');
  const nativeWorstCase = BigInt(estimateFee(profile.maximumComputeUnits, inspection.computeUnitPrice, profile.baseFeeLamports)) +
    (!intent.output.native && pre.output === null ? rent : 0n) + (inspection.wrappedSolAccount ? rent : 0n) + (intent.input.native ? amount : 0n);
  if (!options.groupShortfall && BigInt(pre.ownerLamports) >= nativeWorstCase) fail('KORA_NATIVE_COVERS');
  const price = BigInt(inspection.computeUnitPrice) > KORA_MAX_COMPUTE_UNIT_PRICE ? KORA_MAX_COMPUTE_UNIT_PRICE : BigInt(inspection.computeUnitPrice);
  // Kora pays the rent of the ATAs the owner would have paid (the output account, the temporary wrapped-SOL account): it charges it in the fee.
  const body = [...setComputeUnitPrice(price.toString()), ...parsed.setup.map(ix => koraPaidAccountCreation(ix, owner, kora.feePayer)), parsed.swap,
    ...parsed.cleanup ? [parsed.cleanup] : [], ...leg ? solanaPlatformFeeInstructions(leg, owner, inspection.ownerInputAccount, P) : []];
  type Payment = Pick<KoraGasTerms, 'feeAccount' | 'paymentAccount' | 'token'>;
  const instructions = (units: number, payment: Payment, fee: bigint) => [setComputeUnitLimit(units), ...body, koraPaymentInstruction(owner, payment, fee)];
  const compile = (units: number, payment: Payment, fee: bigint) => {
    try {
      const message = serializeMessageV0(compileMessageV0(kora.feePayer, instructions(units, payment, fee), blockhash, tables));
      if (leg) unsignedTransactionBytes(message); // Check the wire limit with both signature slots before simulation.
      return message;
    } catch (cause) {
      if (leg && cause instanceof Error && cause.message === 'SOLANA_TRANSACTION_TOO_LARGE') throw new SolanaPlatformFeeRefusal('PLATFORM_FEE_TRANSACTION_TOO_LARGE');
      throw cause;
    }
  };
  const watch = (payment: Payment) => [...new Set([owner, inspection.ownerInputAccount, inspection.ownerOutputAccount, payment.feeAccount, payment.paymentAccount, ...treasuryKey ? [treasuryKey] : []])];
  const simulate = async (message: Uint8Array, payment: Payment) => {
    const addresses = watch(payment), result = await simulateSolanaMessage(rpc, message, addresses, 'JUPITER');
    return { ...result, at: (address: string) => result.accounts[addresses.indexOf(address)] ?? null };
  };
  // One quote per fee token, in order, until the owner's balance (less what the swap itself spends of that token) covers it.
  const unavailable: string[] = [];
  let chosen: { terms: KoraGasTerms; units: number } | null = null;
  for (const [index, token] of tokens.entries()) {
    const payment: Payment = { feeAccount: koraAta(owner, token.mint), paymentAccount: koraAta(kora.paymentAddress, token.mint), token };
    if (feeTokenBalance(feeAccounts[index * 2 + 1]!, kora.paymentAddress, token.mint) === null) { unavailable.push('KORA_PAYMENT_ACCOUNT_MISSING'); continue; }
    const available = (feeTokenBalance(feeAccounts[index * 2]!, owner, token.mint) ?? 0n) - (token.mint === intent.input.mint ? amount : 0n);
    if (available <= 0n) { unavailable.push('KORA_FEE_TOKEN_BALANCE_INSUFFICIENT'); continue; }
    // The quote is taken on the final shape: same accounts, same instructions, the payment amount a placeholder of the same size.
    const probe = await simulate(compile(profile.maximumComputeUnits, payment, 0n), payment);
    const units = Math.min(profile.maximumComputeUnits, Math.ceil(probe.unitsConsumed * 1.2) + 10_000);
    const quote = assertKoraQuote(await kora.estimate(toBase64(unsignedTransactionBytes(compile(units, payment, 0n))), token.mint), kora);
    if (available < quote.feeInToken) { unavailable.push('KORA_FEE_TOKEN_BALANCE_INSUFFICIENT'); continue; }
    chosen = { units, terms: { mechanism: KORA_MECHANISM, feePayer: kora.feePayer, paymentAddress: kora.paymentAddress, ...payment, token: { symbol: token.symbol, mint: token.mint,
      decimals: token.decimals }, amount: quote.feeInToken.toString(), quotedFeeLamports: quote.feeInLamports.toString(), quotedAt: fetchedAt,
      nativeWorstCaseLamports: nativeWorstCase.toString() } };
    break;
  }
  if (!chosen) return fail(unavailable.includes('KORA_FEE_TOKEN_BALANCE_INSUFFICIENT') ? 'KORA_FEE_TOKEN_BALANCE_INSUFFICIENT' : unavailable[0] ?? 'KORA_FEE_TOKEN_UNSUPPORTED');
  const { terms, units } = chosen, fee = BigInt(terms.amount);
  const messageBytes = compile(units, terms, fee);
  assertKoraMessage(parseMessageV0(messageBytes), tables, owner, terms);
  assertMessageRoundTrip(messageBytes, instructions(units, terms, fee), owner, tables, 'JUPITER', kora.feePayer);
  const unsigned = unsignedTransactionBytes(messageBytes);
  const final = await simulate(messageBytes, terms);
  assertSwapFeeCredit(leg, treasuryKey ? final.at(treasuryKey) : null);
  const post: SolanaBalances = { slot: pre.slot, ownerLamports: final.at(owner)?.lamports.toString() ?? '0',
    input: solanaTokenAmount(final.at(inspection.ownerInputAccount), owner, intent.input.mint), output: solanaTokenAmount(final.at(inspection.ownerOutputAccount), owner, intent.output.mint) };
  // The owner pays no SOL: Kora pays the fee and the rent; the temporary wrapped-SOL account it funded is closed to the owner (that rent is
  // refunded in SOL and was charged in the token fee), so it is not swap output.
  const refund = inspection.wrappedSolAccount ? rent : 0n;
  const lamports = BigInt(post.ownerLamports) - BigInt(pre.ownerLamports) - refund;
  const inputSpent = intent.input.native ? -lamports : BigInt(pre.input ?? '0') - BigInt(post.input ?? '0') - (terms.token.mint === intent.input.mint ? fee : 0n);
  const outputReceived = intent.output.native ? lamports : BigInt(post.output ?? '0') - BigInt(pre.output ?? '0') + (terms.token.mint === intent.output.mint ? fee : 0n);
  if (inputSpent !== amount) fail('JUPITER_SIMULATED_INPUT_MISMATCH');
  if (outputReceived < BigInt(parsed.quote.otherAmountThreshold)) fail('JUPITER_SIMULATED_OUTPUT_BELOW_MINIMUM');
  if (!intent.input.native && !intent.output.native && lamports !== 0n) fail('JUPITER_SIMULATED_INPUT_MISMATCH');
  // The repayment leg moves exactly the reviewed amount from the owner's fee account to the pinned payment account.
  const index = tokens.findIndex(t => t.mint === terms.token.mint);
  const delta = (address: string, wallet: string, before: RawSolanaAccount | undefined) =>
    (feeTokenBalance(final.at(address), wallet, terms.token.mint) ?? 0n) - (feeTokenBalance(before ?? null, wallet, terms.token.mint) ?? 0n);
  const swapLeg = terms.token.mint === intent.input.mint ? -amount : terms.token.mint === intent.output.mint ? outputReceived : 0n;
  if (delta(terms.paymentAccount, kora.paymentAddress, feeAccounts[index * 2 + 1]) !== fee || delta(terms.feeAccount, owner, feeAccounts[index * 2]) !== swapLeg - fee)
    fail('KORA_SIMULATED_PAYMENT_MISMATCH');
  const networkFee = BigInt(estimateFee(units, price.toString(), KORA_BASE_FEE_LAMPORTS));
  const simulationResult: JupiterSimulation = { slot: pre.slot, unitsConsumed: final.unitsConsumed, logs: final.logs, pre, post,
    inputSpent: inputSpent.toString(), outputReceived: outputReceived.toString(), accountCreationLamports: '0', feeLamports: networkFee.toString() };
  const expiresAt = new Date(now + profile.reviewTtlSeconds * 1000).toISOString();
  const routeCommitment = jupiterHash({ routePlan: parsed.quote.routePlan, swapData: toBase64(parsed.swap.data), swapAccounts: parsed.swap.accounts });
  const message = toBase64(messageBytes), messageHash = sha256Hex(messageBytes);
  const { artifactSet, simulation, policy, manifest, plan } = buildSolanaSwapArtifacts({ runtime: requireSolanaSwapRuntime(profile.chain), workflow,
    nodeId: intent.nodeId, intent, quote: parsed.quote, quoteArtifact: { quote: parsed.quote, routeCommitment, messageHash, tables, gas: terms },
    messageHash, contract: { address: P.jupiter, version: 'jupiter-v6' }, functionId: 'route-v2', maximumNetworkCostLamports: 0n,
    lastValidBlockHeight: lastValidBlockHeight as number, expiresAt, reviewTtlSeconds: profile.reviewTtlSeconds,
    ...leg ? { platformFee: { treasury: leg.treasury, amount: leg.amount } } : {}, tokenFee: { mint: terms.token.mint, decimals: terms.token.decimals, amount: terms.amount } });
  const review: Omit<JupiterReview, 'commitment'> = { format: 'gryloo.jupiter-review.v1', workflow, chain: profile.chain, cluster: 'mainnet-beta', owner,
    input: { symbol: intent.input.symbol, mint: intent.input.mint, decimals: intent.input.decimals },
    output: { symbol: intent.output.symbol, mint: intent.output.mint, decimals: intent.output.decimals },
    amount: intent.amount, slippageBps: intent.slippageBps, quote: parsed.quote, routeCommitment, inspection, lookupTables: tables, blockhash,
    lastValidBlockHeight: lastValidBlockHeight as number, computeUnitLimit: units, computeUnitPrice: price.toString(),
    estimatedFeeLamports: networkFee.toString(), message, messageHash, unsignedTransaction: toBase64(unsigned),
    simulationResult, expiresAt, artifactSet, simulation, policy, manifest, plan, gas: terms, ...leg ? { platformFee: leg } : {} };
  return { ...review, commitment: jupiterHash(review) };
}

/** Review/Execute guard: commitment, semantic revision, owner, freshness and blockhash validity. */
export function assertJupiterReview(review: JupiterReview, workflow: SemanticWorkflow, owner: string, blockHeight: number, now = Date.now()): void {
  assertSolanaSwapReview(review, workflow, owner, blockHeight, now, jupiterIntent, 'JUPITER');
}

/** The reviewed message (or it plus verified Lighthouse assertions) with a valid owner signature; anything else fails closed. */
export function verifySignedJupiterTransaction(review: JupiterReview, signedBase64: unknown): SignedSolanaTransaction {
  return verifySignedSolanaSwap(review, signedBase64, 'JUPITER');
}
