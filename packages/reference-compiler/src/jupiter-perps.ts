// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perpetuals on Solana mainnet-beta through the official Perps API.
 *
 * The API builds every transaction and its own signer signs it, so FloFi cannot change a byte. FloFi's job is to refuse anything that is not
 * exactly the operation the owner reviewed:
 *
 *   1. `inspectJupiterPerpsTransaction` decodes the API's transaction against the pinned registry: three signers (owner, keeper, API signer),
 *      only allowlisted programs and Perps instructions, the owner's own token accounts, the derived position account, the registry custodies,
 *      the exact input amount, the declared side and a price limit inside the owner's slippage.
 *   2. `simulateJupiterPerps` runs it read-only (`simulateTransaction`, sigVerify false) and checks what it does to the owner: the exact USDC
 *      spent, the position it leaves, the proceeds of a close. The result is the Review the owner accepts (terms and bounds, not bytes).
 *   3. The API's blockhash lives about 30 seconds, less than a careful Review. So the bytes are built again at Sign:
 *      `prepareJupiterPerpsTransaction` fetches a fresh transaction for the same request, repeats 1 and 2, and refuses any drift beyond the
 *      reviewed bounds. Only then is the owner's wallet asked to sign those exact bytes.
 *   4. `verifySignedJupiterPerps` accepts only the prepared message with a valid owner signature and the API signature untouched.
 *
 * Nothing here signs or sends. Submission is `POST /transaction/execute` (Jupiter's keeper co-signs and broadcasts), once, by the coordinator.
 * USD amounts are the protocol's raw integers with 6 decimals; token amounts are raw units.
 */
import { JUPITER_PERPS_MAINNET as P, jupiterPerpsCollateralCustody, jupiterPerpsMarket, type JupiterPerpsAsset, type JupiterPerpsCustody, type JupiterPerpsMarket,
  type JupiterPerpsSide } from '@defi-workflow-engine/action-registry';
import { isJupiterPerpsNode, readJupiterPerpsNode, type ArtifactSet, type AuthorizationPolicy, type ExecutionPlan, type JupiterPerpsFields, type SemanticWorkflow,
  type SimulationBundle, type StrategyManifest } from '@defi-workflow-engine/workflow-contracts';
import { associatedTokenAddress, base58Encode, decodeLookupTable, decompileMessageV0, findProgramAddress, fromBase64, parseMessageV0, parseTransaction, publicKeyBytes,
  readU64, serializeSignedTransaction, sha256Hex, solanaAddress, toBase64, u64Bytes, verifyEd25519, type LookupTables, type SolanaInstruction } from './solana.js';
import { readSolanaAccounts, simulateSolanaMessage, solanaRecord, solanaSwapArtifactHash, solanaSwapHash, solanaTokenAmount, verifySolanaCluster, type RawSolanaAccount,
  type SolanaRpc } from './solana-swap.js';

const X = P.codePrefix;
/** The pinned registry profile, for the executor (which does not depend on the registry package). */
export const JUPITER_PERPS_PROFILE = P;
/** A refusal the protocol itself gave (its own code and message are kept so the owner reads the protocol's reason, not a guess). */
export class JupiterPerpsRefusal extends Error {
  constructor(code: string, readonly protocolCode: string, readonly protocolMessage: string) { super(`${X}_${code}`); this.name = 'JupiterPerpsRefusal'; }
}
const fail = (code: string, cause?: unknown): never => { throw new Error(`${X}_${code}`, cause === undefined ? undefined : { cause }); };
const utf8 = (text: string) => new TextEncoder().encode(text);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const SIDE_BYTE: Readonly<Record<JupiterPerpsSide, number>> = { long: 1, short: 2 };
const WSOL = 'So11111111111111111111111111111111111111112';

// ---------------------------------------------------------------------------------------------------------------- intent
/** The owner's position account for a market and side: the PDA ['position', owner, pool, custody, collateralCustody, side]. */
export function jupiterPerpsPositionAddress(owner: string, asset: JupiterPerpsAsset, side: JupiterPerpsSide): string {
  const market = jupiterPerpsMarket(asset) ?? fail('MARKET_UNSUPPORTED');
  return findProgramAddress([utf8('position'), publicKeyBytes(owner), publicKeyBytes(P.pool), publicKeyBytes(market.custody.custody),
    publicKeyBytes(jupiterPerpsCollateralCustody(market, side).custody), Uint8Array.of(SIDE_BYTE[side])], P.programs.perps);
}
export type JupiterPerpsIntent = { readonly nodeId: string; readonly fields: JupiterPerpsFields; readonly owner: string; readonly market: JupiterPerpsMarket;
  readonly side: JupiterPerpsSide; readonly custody: JupiterPerpsCustody; readonly collateralCustody: JupiterPerpsCustody;
  /** The position account this operation acts on (derived from the owner, never taken on trust). */
  readonly position: string; readonly ownerUsdcAccount: string; readonly ownerMarketAccount: string };
/** The isolated canonical Perps node resolved against the pinned registry and the connected owner. Nothing is guessed. */
export function jupiterPerpsIntent(workflow: SemanticWorkflow, ownerInput: string): JupiterPerpsIntent {
  const nodes = workflow.nodes.filter(isJupiterPerpsNode);
  if (nodes.length !== 1 || workflow.nodes.some(n => n !== nodes[0] && !n.actionType.startsWith('mock-')) || workflow.resourceEdges.length ||
      workflow.nodes.some(n => n.dependencies.length)) fail('ISOLATED_ONLY');
  let fields: JupiterPerpsFields;
  try { fields = readJupiterPerpsNode(nodes[0]!); } catch (cause) { return fail('DECLARATION_INVALID', cause); }
  if (fields.chain !== P.chain) fail('NETWORK_UNSUPPORTED');
  const market = jupiterPerpsMarket(fields.market) ?? fail('MARKET_UNSUPPORTED');
  const token = fields.operation === 'open' ? fields.collateral : fields.receive;
  if (token.mint !== P.collateral.mint || token.decimals !== P.collateral.decimals) fail('ASSET_UNSUPPORTED');
  if (fields.slippageBps < P.minimumSlippageBps || fields.slippageBps > P.maximumSlippageBps) fail('SLIPPAGE_OUT_OF_RANGE');
  let owner: string;
  try { owner = solanaAddress(ownerInput); } catch { return fail('OWNER_REQUIRED'); }
  const position = jupiterPerpsPositionAddress(owner, market.asset, fields.side);
  // A close names its position account: it must be this owner's account for that market and side, or it is not the owner's to close.
  if (fields.operation === 'close' && fields.position !== position) fail('POSITION_NOT_OWNED');
  const ata = (mint: string) => associatedTokenAddress(owner, mint, P.programs.token, P.programs.associatedToken);
  return { nodeId: nodes[0]!.nodeId, fields, owner, market, side: fields.side, custody: market.custody, collateralCustody: jupiterPerpsCollateralCustody(market, fields.side),
    position, ownerUsdcAccount: ata(P.collateral.mint), ownerMarketAccount: ata(market.custody.mint) };
}

// ---------------------------------------------------------------------------------------------------------------- API port
export type JupiterPerpsHttpRequest = { readonly method: 'GET' | 'POST'; readonly path: string; readonly query?: Readonly<Record<string, string>>;
  readonly body?: Readonly<Record<string, unknown>> };
/** The transport's answer: the HTTP status and the parsed JSON body (null when the body was not JSON). The transport never interprets it. */
export type JupiterPerpsHttpAnswer = { readonly status: number; readonly body: unknown };
export type JupiterPerpsHttp = (request: JupiterPerpsHttpRequest) => Promise<JupiterPerpsHttpAnswer>;
const REFUSALS: Readonly<Record<string, string>> = Object.freeze({ collateral_size_below_minimum: 'COLLATERAL_BELOW_MINIMUM', invalid_leverage: 'LEVERAGE_OUT_OF_RANGE',
  trade_size_exceed_maximum: 'TRADE_SIZE_ABOVE_MAXIMUM', invalid_position: 'POSITION_NOT_FOUND',
  // The API does not say which balance is short (the input token or SOL for fees and rent), so neither is named.
  insufficient_funds: 'INSUFFICIENT_FUNDS' });
async function call(http: JupiterPerpsHttp, request: JupiterPerpsHttpRequest): Promise<Record<string, unknown>> {
  let answer: JupiterPerpsHttpAnswer;
  try { answer = await http(request); } catch (cause) { return fail('API_UNAVAILABLE', cause); }
  const body = answer?.body;
  if (answer?.status === 200) return solanaRecord(body, `${X}_API_RESPONSE_INVALID`);
  // The API answers a request it will not build with 4xx and `{ code, message }`: the protocol's own refusal, shown to the owner as such.
  if (answer?.status >= 400 && answer.status < 500 && body && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string') {
    const { code, message } = body as { code: string; message?: unknown };
    throw new JupiterPerpsRefusal(REFUSALS[code] ?? 'PROTOCOL_REFUSED', code.slice(0, 80), typeof message === 'string' ? message.slice(0, 240) : '');
  }
  return fail('API_UNAVAILABLE', { status: answer?.status });
}
const UNSIGNED = /^(0|[1-9][0-9]{0,19})$/, SIGNED = /^-?(0|[1-9][0-9]{0,19})$/, DECIMAL = /^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,8})?$/;
const text = (value: unknown, pattern: RegExp, code: string): string => typeof value === 'string' && pattern.test(value) ? value : fail(code);
const base58 = (value: unknown, code: string): string => { try { return solanaAddress(value); } catch { return fail(code); } };

// ---------------------------------------------------------------------------------------------------------------- positions
/** One open position as the Perps API reports it for the owner (USD values raw with 6 decimals; times are Unix seconds). */
export type JupiterPerpsPositionView = { readonly position: string; readonly market: JupiterPerpsAsset; readonly marketLabel: string; readonly side: JupiterPerpsSide;
  readonly collateralSymbol: string; readonly collateralMint: string; readonly leverage: string; readonly sizeUsd: string; readonly sizeTokenAmount: string;
  readonly collateralUsd: string; readonly valueUsd: string; readonly entryPriceUsd: string; readonly markPriceUsd: string; readonly liquidationPriceUsd: string;
  readonly borrowFeesUsd: string; readonly closeFeesUsd: string; readonly pnlBeforeFeesUsd: string; readonly pnlAfterFeesUsd: string; readonly pnlAfterFeesPct: string;
  readonly createdTime: number; readonly updatedTime: number };
export type JupiterPerpsPositions = { readonly owner: string; readonly positions: readonly JupiterPerpsPositionView[]; readonly observedAt: string;
  readonly source: 'JUPITER_PERPS_API' };
/**
 * The owner's open positions (`GET /positions`). Every row must be the owner's own position account for its market and side (the derived
 * PDA) with that side's collateral; a row that is not is refused, never shown. Fully closed positions (size 0) are left out.
 */
export async function readJupiterPerpsPositions(http: JupiterPerpsHttp, ownerInput: string, observedAt: string): Promise<JupiterPerpsPositions> {
  const owner = base58(ownerInput, `${X}_OWNER_REQUIRED`), bad = `${X}_POSITIONS_INVALID`;
  const body = await call(http, { method: 'GET', path: P.endpoints.positions, query: { walletAddress: owner } });
  if (!Array.isArray(body.dataList) || body.dataList.length > 64) fail('POSITIONS_INVALID');
  const positions = (body.dataList as unknown[]).map((item): JupiterPerpsPositionView => {
    const r = solanaRecord(item, bad), market = jupiterPerpsMarket(String(r.asset)) ?? fail('POSITIONS_INVALID');
    const side = r.side === 'long' || r.side === 'short' ? r.side : fail('POSITIONS_INVALID'), collateral = jupiterPerpsCollateralCustody(market, side);
    if (r.positionPubkey !== jupiterPerpsPositionAddress(owner, market.asset, side) || r.assetMint !== market.custody.mint || r.collateralMint !== collateral.mint) fail('POSITIONS_INVALID');
    const time = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fail('POSITIONS_INVALID');
    return { position: r.positionPubkey as string, market: market.asset, marketLabel: market.label, side, collateralSymbol: collateral.symbol, collateralMint: collateral.mint,
      leverage: text(r.leverage, DECIMAL, bad), sizeUsd: text(r.sizeUsd, UNSIGNED, bad), sizeTokenAmount: text(r.sizeTokenAmount, UNSIGNED, bad),
      collateralUsd: text(r.collateralUsd, UNSIGNED, bad), valueUsd: text(r.valueUsd, SIGNED, bad), entryPriceUsd: text(r.entryPriceUsd, UNSIGNED, bad),
      markPriceUsd: text(r.markPriceUsd, UNSIGNED, bad), liquidationPriceUsd: text(r.liquidationPriceUsd, UNSIGNED, bad), borrowFeesUsd: text(r.borrowFeesUsd, UNSIGNED, bad),
      closeFeesUsd: text(r.closeFeesUsd, UNSIGNED, bad), pnlBeforeFeesUsd: text(r.pnlBeforeFeesUsd, SIGNED, bad), pnlAfterFeesUsd: text(r.pnlAfterFeesUsd, SIGNED, bad),
      pnlAfterFeesPct: text(r.pnlAfterFeesPct, DECIMAL, bad), createdTime: time(r.createdTime), updatedTime: time(r.updatedTime) };
  }).filter(p => p.sizeUsd !== '0');
  if (new Set(positions.map(p => p.position)).size !== positions.length) fail('POSITIONS_INVALID');
  return { owner, positions, observedAt, source: 'JUPITER_PERPS_API' };
}
/** The on-chain `Position` account (see the registry for the layout). */
export type JupiterPerpsPositionState = { readonly owner: string; readonly pool: string; readonly custody: string; readonly collateralCustody: string;
  readonly openTime: number; readonly updateTime: number; readonly side: JupiterPerpsSide; readonly priceUsd: string; readonly sizeUsd: string; readonly collateralUsd: string };
export function decodeJupiterPerpsPosition(account: RawSolanaAccount): JupiterPerpsPositionState | null {
  // An account that does not exist (or that a simulated transaction closed) reads as no position.
  if (!account || account.lamports === 0n && account.data.length === 0) return null;
  const d = account.data;
  if (account.owner !== P.programs.perps || d.length < P.positionAccount.minimumSize || hex(d.slice(0, 8)) !== P.positionAccount.discriminator) fail('POSITION_ACCOUNT_INVALID');
  const key = (at: number) => base58Encode(d.slice(at, at + 32)), time = (at: number) => Number(new DataView(d.buffer, d.byteOffset).getBigInt64(at, true));
  const side = d[152] === 1 ? 'long' : d[152] === 2 ? 'short' : fail('POSITION_ACCOUNT_INVALID');
  return { owner: key(8), pool: key(40), custody: key(72), collateralCustody: key(104), openTime: time(136), updateTime: time(144), side,
    priceUsd: readU64(d, 153).toString(), sizeUsd: readU64(d, 161).toString(), collateralUsd: readU64(d, 169).toString() };
}
/** A position account's state must be the intent's own position (owner, pool, custodies, side), or it is refused. */
function ownPosition(state: JupiterPerpsPositionState | null, intent: JupiterPerpsIntent): JupiterPerpsPositionState | null {
  if (state && (state.owner !== intent.owner || state.pool !== P.pool || state.custody !== intent.custody.custody ||
      state.collateralCustody !== intent.collateralCustody.custody || state.side !== intent.side)) fail('POSITION_ACCOUNT_INVALID');
  return state;
}

// ---------------------------------------------------------------------------------------------------------------- API build
/**
 * `averagePriceUsd` is the position's average entry price AFTER the trade (for a new position, the fill price; for an increase, the blend
 * with the existing entry). `fillPriceUsd` is this trade's own price, derived from the quote (size in USD over size in tokens).
 */
export type JupiterPerpsOpenQuote = { readonly averagePriceUsd: string; readonly fillPriceUsd: string; readonly collateralUsdDelta: string; readonly leverage: string; readonly liquidationPriceUsd: string;
  readonly openFeeUsd: string; readonly outstandingBorrowFeeUsd: string; readonly positionCollateralUsd: string; readonly positionSizeUsd: string;
  readonly priceImpactFeeBps: string; readonly priceImpactFeeUsd: string; readonly sizeUsdDelta: string; readonly sizeTokenDelta: string };
export type JupiterPerpsCloseQuote = { readonly closeFeeUsd: string; readonly outstandingBorrowFeeUsd: string; readonly pnlAfterFeesUsd: string; readonly pnlBeforeFeesUsd: string;
  readonly priceImpactFeeBps: string; readonly priceImpactFeeUsd: string; readonly sizeUsdDelta: string; readonly totalFeeUsd: string;
  readonly transferAmountToken: string; readonly transferAmountUsd: string };
type Built = { readonly open: JupiterPerpsOpenQuote | null; readonly close: JupiterPerpsCloseQuote | null; readonly transaction: Uint8Array;
  readonly signatures: readonly Uint8Array[]; readonly message: Uint8Array; readonly blockhash: string; readonly accountRentLamports: string; readonly fetchedAt: string };
/** The API request for an intent: the same request at Review and at Sign. */
export function jupiterPerpsBuildRequest(intent: JupiterPerpsIntent): JupiterPerpsHttpRequest {
  const f = intent.fields, maxSlippageBps = String(f.slippageBps);
  return f.operation === 'open'
    ? { method: 'POST', path: P.endpoints.increase, body: { asset: intent.market.asset, inputToken: P.collateral.symbol, inputTokenAmount: f.collateral.amount,
        leverage: f.leverage, maxSlippageBps, side: f.side, walletAddress: intent.owner } }
    : { method: 'POST', path: P.endpoints.decrease, body: { positionPubkey: intent.position, receiveToken: P.collateral.symbol, entirePosition: true, maxSlippageBps } };
}
async function build(http: JupiterPerpsHttp, intent: JupiterPerpsIntent, fetchedAt: string): Promise<Built> {
  const b = await call(http, jupiterPerpsBuildRequest(intent)), bad = `${X}_API_RESPONSE_INVALID`;
  const q = solanaRecord(b.quote, bad), meta = solanaRecord(b.txMetadata, bad), n = (key: string, pattern = UNSIGNED) => text(q[key], pattern, bad);
  // The API answers with the position it will act on: it must be the owner's derived account, and the side the owner declared.
  if (b.positionPubkey !== intent.position || q.side !== intent.side) fail('POSITION_MISMATCH');
  const tokens = intent.fields.operation === 'open' ? BigInt(n('sizeTokenDelta')) : 0n;
  if (intent.fields.operation === 'open' && tokens === 0n) fail('API_RESPONSE_INVALID');
  const open = intent.fields.operation === 'open' ? { averagePriceUsd: n('averagePriceUsd'),
    fillPriceUsd: (BigInt(n('sizeUsdDelta')) * 10n ** BigInt(intent.custody.decimals) / tokens).toString(), collateralUsdDelta: n('collateralUsdDelta'), leverage: n('leverage', DECIMAL),
    liquidationPriceUsd: n('liquidationPriceUsd'), openFeeUsd: n('openFeeUsd'), outstandingBorrowFeeUsd: n('outstandingBorrowFeeUsd'),
    positionCollateralUsd: n('positionCollateralUsd'), positionSizeUsd: n('positionSizeUsd'), priceImpactFeeBps: n('priceImpactFeeBps'),
    priceImpactFeeUsd: n('priceImpactFeeUsd'), sizeUsdDelta: n('sizeUsdDelta'), sizeTokenDelta: n('sizeTokenDelta') } : null;
  const close = intent.fields.operation === 'close' ? { closeFeeUsd: n('closeFeeUsd'), outstandingBorrowFeeUsd: n('outstandingBorrowFeeUsd'),
    pnlAfterFeesUsd: n('pnlAfterFeesUsd', SIGNED), pnlBeforeFeesUsd: n('pnlBeforeFeesUsd', SIGNED), priceImpactFeeBps: n('priceImpactFeeBps'),
    priceImpactFeeUsd: n('priceImpactFeeUsd'), sizeUsdDelta: n('sizeUsdDelta'), totalFeeUsd: n('totalFeeUsd'), transferAmountToken: n('transferAmountToken'),
    transferAmountUsd: n('transferAmountUsd') } : null;
  if (close && q.transferTokenMint !== P.collateral.mint) fail('API_RESPONSE_INVALID');
  // The size built may not exceed what the owner's input and declared leverage allow (USDC at par, within the owner's slippage): an answer that is
  // consistent with itself but opens more leverage than the owner asked for is refused, since the Review shows the declared leverage.
  if (open && intent.fields.operation === 'open') {
    const [whole, cents = ''] = intent.fields.leverage.split('.'), leverageCents = BigInt(whole!) * 100n + BigInt(cents.padEnd(2, '0').slice(0, 2) || '0');
    const inputUsd = BigInt(intent.fields.collateral.amount) * 1_000_000n / 10n ** BigInt(P.collateral.decimals);
    if (BigInt(open.sizeUsdDelta) * 100n * 10_000n > inputUsd * leverageCents * (10_000n + BigInt(intent.fields.slippageBps))) fail('API_RESPONSE_INVALID');
  }
  let transaction: Uint8Array, parsed: ReturnType<typeof parseTransaction>;
  try { transaction = fromBase64(b.serializedTxBase64, 2048); parsed = parseTransaction(transaction); } catch (cause) { return fail('TRANSACTION_INVALID', cause); }
  return { open, close, transaction, signatures: parsed.signatures, message: parsed.message, blockhash: base58(meta.blockhash, bad),
    accountRentLamports: text(meta.accountRentLamports, UNSIGNED, bad), fetchedAt };
}

// ---------------------------------------------------------------------------------------------------------------- inspection
export type JupiterPerpsInspection = { readonly keeper: string; readonly instructions: readonly { readonly programId: string; readonly name: string }[];
  readonly computeUnitLimit: number; readonly computeUnitPrice: string; readonly feeLamports: string;
  /** The on-chain price limit of the position instruction (worst acceptable entry or exit price, USD 6 decimals). */
  readonly priceLimitUsd: string; readonly sizeUsdDelta: string; readonly requestTime: number;
  /** A long's USDC input is swapped to the market token inside the transaction: the swap's own on-chain minimum output (raw market-token units). */
  readonly preSwapMinimumOut: string | null;
  /** Closing a long converts the collateral token to USDC inside the transaction (`swap_with_token_ledger`). */
  readonly postSwap: boolean };
const eq = (ix: SolanaInstruction, expected: readonly (string | null)[]) =>
  ix.accounts.length === expected.length && expected.every((key, i) => key === null || ix.accounts[i]!.pubkey === key);
/** The `tokenLedger` slot of `instant_increase_position` (Jupiter Perps IDL: account 14, optional, neither mutable nor a signer). */
export const JUPITER_PERPS_INCREASE_TOKEN_LEDGER_INDEX = 14;
/**
 * Build 008 (PR #276 residual finding 1): a short's `instant_increase_position` names a token ledger it does not use (its collateral is the
 * owner's exact USDC, `collateralTokenDelta = Some`), so the API may pass any ledger account — or the program id, Anchor's marker for an absent
 * optional account. Jupiter publishes no derivation for it (the IDL declares no seeds; recorded mainnet opens show one market-independent account
 * for shorts and market-specific ledgers for longs), so FloFi cannot pin one address. It enforces the IDL's own constraints instead: read-only,
 * never a signer, never one of the owner's accounts and never another account of the instruction (no alias of the pool, a custody, the position
 * or the event authority). Anything else is refused before the transaction can be shown for Review or handed to a wallet.
 */
export function shortTokenLedgerAllowed(ix: Pick<SolanaInstruction, 'accounts'>, owned: ReadonlySet<string>, perpsProgram: string): boolean {
  const at = JUPITER_PERPS_INCREASE_TOKEN_LEDGER_INDEX, meta = ix.accounts[at];
  if (!meta || meta.isSigner || meta.isWritable || owned.has(meta.pubkey)) return false;
  return meta.pubkey === perpsProgram || !ix.accounts.some((other, i) => i !== at && other.pubkey === meta.pubkey);
}
/**
 * The API's transaction, decoded and checked against the intent. `referencePriceUsd` is the price the owner is shown (the quote's average
 * own fill price for an open, the position's mark price for a close): the on-chain price limit must sit within the owner's slippage of it.
 */
export function inspectJupiterPerpsTransaction(intent: JupiterPerpsIntent, built: Pick<Built, 'signatures' | 'message' | 'blockhash'>, tables: LookupTables,
  expect: { readonly sizeUsdDelta: string | null; readonly referencePriceUsd: string; readonly now: number }): JupiterPerpsInspection {
  const bad = (cause?: unknown) => fail('TRANSACTION_INVALID', cause);
  let message: ReturnType<typeof parseMessageV0>, instructions: SolanaInstruction[];
  try { message = parseMessageV0(built.message); instructions = decompileMessageV0(message, tables); } catch (cause) { return bad(cause); }
  const { owner, side, custody, collateralCustody } = intent, f = intent.fields, programs = P.programs, long = side === 'long';
  // Exactly three signers: the owner pays the fee and authorizes its own accounts, the keeper co-signs at execution, the API signer has signed.
  const keeper = message.staticKeys[1]!;
  if (message.header[0] !== P.signatures || built.signatures.length !== P.signatures || message.staticKeys[0] !== owner || message.staticKeys[2] !== P.apiSigner ||
      keeper === owner || keeper === P.apiSigner || message.blockhash !== built.blockhash) bad('SIGNERS');
  if (built.signatures[0]!.some(Boolean) || built.signatures[1]!.some(Boolean) || !verifyEd25519(built.signatures[2]!, built.message, P.apiSigner)) fail('API_SIGNATURE_INVALID');
  const ledgers: string[] = [], names: { programId: string; name: string }[] = [], counts: Record<string, number> = {};
  const once = (name: string, programId: string, limit = 1) => { names.push({ programId, name }); if ((counts[name] = (counts[name] ?? 0) + 1) > limit) bad(name); };
  const mine = new Set([owner, intent.ownerUsdcAccount, intent.ownerMarketAccount]);
  let computeUnitLimit = 0, computeUnitPrice = 0n, position: { priceLimit: bigint; size: bigint; requestTime: bigint } | null = null, preSwapMinimumOut: bigint | null = null;
  for (const ix of instructions) {
    const d = ix.data, disc = hex(d.slice(0, 8));
    if (ix.programId === programs.computeBudget && !ix.accounts.length && d[0] === 2 && d.length === 5) {
      once('SetComputeUnitLimit', ix.programId); computeUnitLimit = new DataView(d.buffer, d.byteOffset).getUint32(1, true);
    } else if (ix.programId === programs.computeBudget && !ix.accounts.length && d[0] === 3 && d.length === 9) {
      once('SetComputeUnitPrice', ix.programId); computeUnitPrice = readU64(d, 1);
    } else if (ix.programId === programs.ed25519 && !ix.accounts.length) {
      once('Ed25519Verify', ix.programId, 2);
    } else if (ix.programId === programs.doves && ['cb3b5fb0ec154999', '3d413ce5eb8efa75'].includes(disc)) {
      // Oracle price updates posted by the keeper: they may touch no account of the owner and carry no signer but the keeper.
      once('DovesPriceUpdate', ix.programId, 4);
      if (ix.accounts.some(a => mine.has(a.pubkey) || a.isSigner && a.pubkey !== keeper)) bad('DOVES');
    } else if (ix.programId === programs.associatedToken && d.length === 1 && d[0] === 1) {
      // CreateIdempotent of the owner's own token account for the market token or USDC (payer and wallet are the owner).
      once('CreateAssociatedTokenAccount', ix.programId, 2);
      const mint = ix.accounts[3]?.pubkey, ata = mint === custody.mint ? intent.ownerMarketAccount : mint === P.collateral.mint ? intent.ownerUsdcAccount : bad('ATA');
      if (!eq(ix, [owner, ata, owner, mint!, programs.system, programs.token])) bad('ATA');
    } else if (ix.programId === programs.token && d.length === 1 && d[0] === 17 && long && custody.mint === WSOL && f.operation === 'close') {
      once('SyncNative', ix.programId);
      if (!eq(ix, [intent.ownerMarketAccount])) bad('SYNC_NATIVE');
    } else if (ix.programId === programs.token && d.length === 1 && d[0] === 9 && long && custody.mint === WSOL) {
      // Unwraps the owner's temporary wrapped-SOL account back to the owner.
      once('CloseWrappedSolAccount', ix.programId);
      if (!eq(ix, [intent.ownerMarketAccount, owner, owner])) bad('CLOSE_ACCOUNT');
    } else if (ix.programId === programs.perps && disc === P.instructions.setTokenLedger && d.length === 8 && long) {
      once('set_token_ledger', ix.programId);
      if (!eq(ix, [null, intent.ownerMarketAccount, programs.token]) || position || preSwapMinimumOut !== null) bad('TOKEN_LEDGER');
      ledgers.push(ix.accounts[0]!.pubkey);
    } else if (ix.programId === programs.perps && disc === P.instructions.instantIncreasePositionPreSwap && d.length === 24 && long && f.operation === 'open') {
      // The owner's exact USDC input is swapped to the market token (the collateral of a long) inside the Jupiter pool.
      once('instant_increase_position_pre_swap', ix.programId);
      const usdc = P.collateral;
      if (!eq(ix, [owner, intent.ownerUsdcAccount, intent.ownerMarketAccount, P.transferAuthority, P.perpetuals, P.pool, usdc.custody, usdc.dovesPrice, usdc.tokenAccount,
        custody.custody, custody.dovesPrice, custody.tokenAccount, programs.token, programs.instructionsSysvar, P.eventAuthority, programs.perps]) ||
          ledgers.length !== 1 || position || readU64(d, 8).toString() !== f.collateral.amount) bad('PRE_SWAP');
      preSwapMinimumOut = readU64(d, 16);
    } else if (ix.programId === programs.perps && disc === P.instructions.instantIncreasePosition && f.operation === 'open') {
      once('instant_increase_position', ix.programId);
      // Args: sizeUsdDelta u64, collateralTokenDelta Option<u64>, side u8, priceSlippage u64, requestTime i64. A long funds its collateral
      // only from the pre-swap output (None: the token-ledger delta); a short pays the owner's exact USDC input.
      const some = d[16] === 1, at = some ? 25 : 17;
      if (d.length !== at + 17 || d[16]! > 1 || some === long || some && readU64(d, 17).toString() !== f.collateral.amount || d[at] !== SIDE_BYTE[side]) bad('INCREASE_ARGS');
      if (!eq(ix, [keeper, P.apiSigner, owner, long ? intent.ownerMarketAccount : intent.ownerUsdcAccount, P.perpetuals, P.pool, intent.position, custody.custody,
        custody.dovesPrice, custody.dovesPrice, collateralCustody.custody, collateralCustody.dovesPrice, collateralCustody.dovesPrice, collateralCustody.tokenAccount,
        long ? ledgers[0] ?? bad('TOKEN_LEDGER') : null, programs.perps, programs.token, programs.system, P.eventAuthority, programs.perps]) ||
          long !== (preSwapMinimumOut !== null)) bad('INCREASE_ACCOUNTS');
      if (!long && !shortTokenLedgerAllowed(ix, mine, programs.perps)) bad('SHORT_TOKEN_LEDGER');
      position = { size: readU64(d, 8), priceLimit: readU64(d, at + 1), requestTime: readU64(d, at + 9) };
    } else if (ix.programId === programs.perps && disc === P.instructions.instantDecreasePosition2 && f.operation === 'close') {
      once('instant_decrease_position2', ix.programId);
      // Args: collateralUsdDelta u64 (0), sizeUsdDelta u64 (0), priceSlippage u64, entirePosition Option<bool> (Some(true)), requestTime i64, counter u64.
      if (d.length !== 50 || readU64(d, 8) !== 0n || readU64(d, 16) !== 0n || d[32] !== 1 || d[33] !== 1) bad('DECREASE_ARGS');
      // The proceeds leave the pool in the collateral token, through a one-time request account of this position, to the owner's own account.
      const request = findProgramAddress([utf8('position_request'), publicKeyBytes(intent.position), Uint8Array.from(u64Bytes(readU64(d, 42))), Uint8Array.of(2)], programs.perps);
      if (!eq(ix, [keeper, P.apiSigner, owner, long ? intent.ownerMarketAccount : intent.ownerUsdcAccount, P.transferAuthority, P.perpetuals, P.pool, intent.position,
        custody.custody, custody.dovesPrice, collateralCustody.custody, collateralCustody.dovesPrice, collateralCustody.tokenAccount, collateralCustody.mint, programs.perps,
        request, associatedTokenAddress(request, collateralCustody.mint, programs.token, programs.associatedToken), programs.token, programs.associatedToken, programs.system,
        P.eventAuthority, programs.perps]) || long !== (ledgers.length === 1)) bad('DECREASE_ACCOUNTS');
      position = { size: 0n, priceLimit: readU64(d, 24), requestTime: readU64(d, 34) };
    } else if (ix.programId === programs.perps && disc === P.instructions.swapWithTokenLedger && d.length === 16 && long && f.operation === 'close') {
      // Closing a long: the collateral token just received is swapped to USDC in the Jupiter pool (only what this transaction added).
      once('swap_with_token_ledger', ix.programId);
      const usdc = P.collateral;
      if (!position || !eq(ix, [owner, intent.ownerMarketAccount, intent.ownerUsdcAccount, P.transferAuthority, P.perpetuals, P.pool, custody.custody, custody.dovesPrice,
        custody.tokenAccount, usdc.custody, usdc.dovesPrice, usdc.tokenAccount, ledgers[0] ?? bad('TOKEN_LEDGER'), programs.token, programs.instructionsSysvar,
        P.eventAuthority, programs.perps])) bad('POST_SWAP');
    } else bad({ programId: ix.programId, discriminator: disc });
  }
  const done = position ?? bad('POSITION_INSTRUCTION_MISSING'), postSwap = counts.swap_with_token_ledger === 1;
  if (long && f.operation === 'close' && !postSwap) bad('SHAPE');
  // Cost ceilings: the base fee of three signatures plus a bounded priority fee.
  const priority = (BigInt(computeUnitLimit) * computeUnitPrice + 999_999n) / 1_000_000n;
  if (computeUnitLimit < 1 || computeUnitLimit > P.maximumComputeUnits || priority > BigInt(P.maximumPriorityFeeLamports)) fail('NETWORK_FEE_ABOVE_LIMIT');
  if (expect.sizeUsdDelta !== null && done.size.toString() !== expect.sizeUsdDelta) bad('SIZE');
  // The price limit protects the owner on chain. Buying (open long, close short) it is a ceiling; selling (open short, close long) a floor.
  const reference = BigInt(expect.referencePriceUsd), buying = long === (f.operation === 'open'), slack = BigInt(f.slippageBps + P.priceLimitToleranceBps);
  if (reference <= 0n || (buying ? done.priceLimit * 10_000n > reference * (10_000n + slack) : done.priceLimit * 10_000n < reference * (10_000n - slack))) fail('PRICE_LIMIT_OUTSIDE_SLIPPAGE');
  const requestTime = Number(done.requestTime);
  if (!Number.isSafeInteger(requestTime) || Math.abs(requestTime - Math.floor(expect.now / 1000)) > P.requestTimeToleranceSeconds) fail('REQUEST_STALE');
  return { keeper, instructions: names, computeUnitLimit, computeUnitPrice: computeUnitPrice.toString(),
    feeLamports: (BigInt(P.baseFeeLamports) * BigInt(P.signatures) + priority).toString(), priceLimitUsd: done.priceLimit.toString(), sizeUsdDelta: done.size.toString(),
    requestTime, preSwapMinimumOut: preSwapMinimumOut === null ? null : preSwapMinimumOut.toString(), postSwap };
}
/** Lookup tables are trusted only as read from the chain: owned by the lookup-table program and active. */
async function readLookupTables(rpc: SolanaRpc, message: Uint8Array): Promise<Record<string, string[]>> {
  let addresses: string[];
  try { addresses = parseMessageV0(message).lookups.map(l => l.table); } catch (cause) { return fail('TRANSACTION_INVALID', cause); }
  if (!addresses.length) return {};
  if (addresses.length > 2 || new Set(addresses).size !== addresses.length) fail('TRANSACTION_INVALID', 'LOOKUP_TABLES');
  const { accounts } = await readSolanaAccounts(rpc, addresses);
  return Object.fromEntries(addresses.map((address, i) => {
    const account = accounts[i];
    if (!account || account.owner !== P.programs.addressLookupTable) fail('LOOKUP_TABLE_UNVERIFIED');
    const table = decodeLookupTable(account!.data);
    if (!table.active) fail('LOOKUP_TABLE_UNVERIFIED');
    return [address, table.addresses];
  }));
}

// ---------------------------------------------------------------------------------------------------------------- simulation
export type JupiterPerpsSimulation = { readonly slot: number; readonly unitsConsumed: number; readonly logs: readonly string[]; readonly ownerLamportsBefore: string;
  readonly ownerLamportsAfter: string; readonly usdcBefore: string; readonly usdcAfter: string;
  readonly positionBefore: JupiterPerpsPositionState | null; readonly positionAfter: JupiterPerpsPositionState | null };
type Checked = { readonly built: Built; readonly inspection: JupiterPerpsInspection; readonly tables: Record<string, string[]>; readonly simulation: JupiterPerpsSimulation;
  readonly mark: JupiterPerpsPositionView | null; readonly minimumReceive: bigint };
const bps = (value: bigint, basisPoints: number) => value * BigInt(10_000 - basisPoints) / 10_000n;
/** Fetch the API's transaction for the intent, inspect it and simulate it read-only against the owner's current state. */
async function buildAndCheck(intent: JupiterPerpsIntent, rpc: SolanaRpc, http: JupiterPerpsHttp, now: number): Promise<Checked> {
  const f = intent.fields, fetchedAt = new Date(now).toISOString();
  // A close is priced against the position's mark price as the API reports it for this owner, read in the same step.
  const mark = f.operation === 'close' ? (await readJupiterPerpsPositions(http, intent.owner, fetchedAt)).positions.find(p => p.position === intent.position) ?? fail('POSITION_NOT_FOUND') : null;
  const built = await build(http, intent, fetchedAt);
  const tables = await readLookupTables(rpc, built.message);
  const inspection = inspectJupiterPerpsTransaction(intent, built, tables, { sizeUsdDelta: built.open?.sizeUsdDelta ?? null,
    referencePriceUsd: built.open?.fillPriceUsd ?? mark!.markPriceUsd, now });
  // The in-transaction swap of a long must be protected on chain for at least the registry's share of the input at the quoted price.
  if (built.open && inspection.preSwapMinimumOut !== null && BigInt(inspection.preSwapMinimumOut) * BigInt(built.open.fillPriceUsd) * 10_000n <
      BigInt(built.open.collateralUsdDelta) * 10n ** BigInt(intent.custody.decimals) * BigInt(P.preSwapMinimumValueBps)) fail('PRE_SWAP_MINIMUM_TOO_LOW');
  const watched = [intent.owner, intent.ownerUsdcAccount, intent.position, intent.ownerMarketAccount];
  const before = await readSolanaAccounts(rpc, watched);
  const usdcBefore = BigInt(solanaTokenAmount(before.accounts[1]!, intent.owner, P.collateral.mint) ?? '0'), lamportsBefore = before.accounts[0]?.lamports ?? 0n;
  const positionBefore = ownPosition(decodeJupiterPerpsPosition(before.accounts[2]!), intent);
  // Shortfalls the owner can fix are named before the simulation would fail on them.
  if (f.operation === 'open' && usdcBefore < BigInt(f.collateral.amount)) fail('INSUFFICIENT_COLLATERAL_BALANCE');
  if (f.operation === 'close' && (!positionBefore || positionBefore.sizeUsd === '0')) fail('POSITION_NOT_FOUND');
  if (lamportsBefore < BigInt(inspection.feeLamports) + BigInt(built.accountRentLamports)) fail('INSUFFICIENT_SOL_FOR_FEES');
  const result = await simulateSolanaMessage(rpc, built.message, watched, X);
  const usdcAfter = BigInt(solanaTokenAmount(result.accounts[1]!, intent.owner, P.collateral.mint) ?? '0'), lamportsAfter = result.accounts[0]?.lamports ?? 0n;
  const positionAfter = ownPosition(decodeJupiterPerpsPosition(result.accounts[2]!), intent);
  // The owner's SOL may only pay the fee and bounded account rent; its market-token balance may never fall (a long is funded by the swap output only).
  if (lamportsAfter + BigInt(inspection.feeLamports) + BigInt(P.maximumAccountRentLamports) < lamportsBefore) fail('SIMULATION_SOL_SPENT_ABOVE_LIMIT');
  if (intent.custody.mint !== WSOL) {
    const held = (account: RawSolanaAccount) => BigInt(solanaTokenAmount(account, intent.owner, intent.custody.mint) ?? '0');
    if (held(result.accounts[3]!) < held(before.accounts[3]!)) fail('SIMULATION_AMOUNT_MISMATCH');
  }
  let minimumReceive = 0n;
  if (f.operation === 'open') {
    const q = built.open!, sizeBefore = BigInt(positionBefore?.sizeUsd ?? '0');
    // Exactly the declared input leaves the owner, the position grows by exactly the quoted size, and its collateral is the quoted one within slippage.
    if (usdcBefore - usdcAfter !== BigInt(f.collateral.amount) || !positionAfter || BigInt(positionAfter.sizeUsd) - sizeBefore !== BigInt(q.sizeUsdDelta) ||
        BigInt(positionAfter.collateralUsd) < bps(BigInt(q.positionCollateralUsd), f.slippageBps)) fail('SIMULATION_AMOUNT_MISMATCH');
  } else {
    minimumReceive = bps(BigInt(built.close!.transferAmountToken), f.slippageBps);
    // The whole position is closed and the owner receives at least the quoted proceeds within slippage.
    if (positionAfter && positionAfter.sizeUsd !== '0' || usdcAfter - usdcBefore < minimumReceive || built.close!.sizeUsdDelta !== positionBefore!.sizeUsd) fail('SIMULATION_AMOUNT_MISMATCH');
  }
  return { built, inspection, tables, mark, minimumReceive, simulation: { slot: before.slot, unitsConsumed: result.unitsConsumed, logs: result.logs,
    ownerLamportsBefore: lamportsBefore.toString(), ownerLamportsAfter: lamportsAfter.toString(), usdcBefore: usdcBefore.toString(), usdcAfter: usdcAfter.toString(),
    positionBefore, positionAfter } };
}

// ---------------------------------------------------------------------------------------------------------------- review
type Token = { readonly symbol: string; readonly mint: string; readonly decimals: number };
export type JupiterPerpsOpenTerms = {
  /** What the owner pays: the input collateral (raw USDC). Not the position size. */
  readonly input: Token & { readonly amount: string }; readonly leverage: string;
  /** What collateralises the position: the market token for a long (the input is swapped inside the transaction), USDC for a short. */
  readonly collateral: Token & { readonly conversion: 'SWAPPED_IN_TRANSACTION' | 'NONE'; readonly minimumConvertedAmount: string | null };
  /** Leveraged notional this transaction adds, and the collateral value it adds before fees (USD). */
  readonly sizeUsdDelta: string; readonly collateralUsdDelta: string; readonly sizeTokenDelta: string;
  /** This trade's estimated fill price, the on-chain worst acceptable price, and the estimated liquidation price of the resulting position. */
  readonly entryPriceUsd: string; readonly priceLimitUsd: string; readonly liquidationPriceUsd: string;
  /** The position after this transaction (a market and side hold ONE position: an existing one is increased). */
  readonly resultingEntryPriceUsd: string; readonly resultingLeverage: string; readonly resultingSizeUsd: string; readonly resultingCollateralUsd: string;
  readonly openFeeUsd: string; readonly priceImpactFeeUsd: string; readonly priceImpactFeeBps: string; readonly outstandingBorrowFeeUsd: string;
  /** The pool's current hourly borrow rate for this side (percent per hour, variable); null when the API did not report it. */
  readonly borrowRateHourlyPercent: string | null;
  /** The owner's position on this market and side before the transaction (null: none is open). */
  readonly existing: { readonly sizeUsd: string; readonly collateralUsd: string; readonly entryPriceUsd: string; readonly openTime: number } | null };
export type JupiterPerpsCloseTerms = { readonly receive: Token;
  /** What the read-only simulation credited to the owner (after any in-transaction swap), the API's own quote, and the least the owner accepts. */
  readonly estimatedReceive: string; readonly quotedReceive: string; readonly minimumReceive: string;
  readonly conversion: 'SWAPPED_IN_TRANSACTION' | 'NONE'; readonly collateralSymbol: string;
  readonly sizeUsd: string; readonly collateralUsd: string; readonly entryPriceUsd: string; readonly markPriceUsd: string; readonly priceLimitUsd: string;
  readonly liquidationPriceUsd: string; readonly leverage: string; readonly pnlBeforeFeesUsd: string; readonly pnlAfterFeesUsd: string;
  readonly closeFeeUsd: string; readonly priceImpactFeeUsd: string; readonly outstandingBorrowFeeUsd: string; readonly totalFeeUsd: string; readonly openTime: number };
export type JupiterPerpsNetworkCost = { readonly signatures: number; readonly feeLamports: string; readonly accountRentLamports: string;
  readonly maximumNetworkCostLamports: string; readonly computeUnitLimit: number; readonly computeUnitPrice: string };
/**
 * What the owner accepts. It binds the operation and its bounds, not transaction bytes: the bytes are built again at Sign and must conform
 * (`prepareJupiterPerpsTransaction`). Every figure is an estimate from the protocol's quote and a read-only simulation at `quotedAt`.
 */
export type JupiterPerpsReview = { readonly format: 'flofi.jupiter-perps-review.v1'; readonly workflow: SemanticWorkflow; readonly chain: string;
  readonly cluster: 'mainnet-beta'; readonly network: 'Solana'; readonly protocol: typeof P.protocol; readonly adapterId: typeof P.adapterId;
  readonly providerLabel: typeof P.providerLabel; readonly operation: 'open' | 'close'; readonly owner: string; readonly market: JupiterPerpsAsset;
  readonly marketLabel: string; readonly side: JupiterPerpsSide; readonly position: string; readonly slippageBps: number;
  readonly open: JupiterPerpsOpenTerms | null; readonly close: JupiterPerpsCloseTerms | null; readonly networkCost: JupiterPerpsNetworkCost;
  readonly keeper: string; readonly instructions: readonly { readonly programId: string; readonly name: string }[];
  readonly simulationResult: JupiterPerpsSimulation; readonly quotedAt: string; readonly expiresAt: string;
  /** Hash of the bound terms: the execution plan's payload (the exact bytes are bound later, in the prepared attempt). */
  readonly termsHash: string;
  readonly artifactSet: ArtifactSet; readonly simulation: SimulationBundle; readonly policy: AuthorizationPolicy; readonly manifest: StrategyManifest;
  readonly plan: ExecutionPlan; readonly commitment: string };
const token = (c: JupiterPerpsCustody): Token => ({ symbol: c.symbol, mint: c.mint, decimals: c.decimals });
/** The pool's hourly borrow rate for the side (display only): null when the API does not answer or answers something else. */
async function borrowRate(http: JupiterPerpsHttp, intent: JupiterPerpsIntent): Promise<string | null> {
  try {
    const info = await call(http, { method: 'GET', path: '/pool-info', query: { mint: intent.custody.mint } });
    const rate = info[intent.side === 'long' ? 'longBorrowRatePercent' : 'shortBorrowRatePercent'];
    return typeof rate === 'string' && /^(0|[1-9][0-9]{0,3})(\.[0-9]{1,8})?$/.test(rate) ? rate : null;
  } catch { return null; }
}
function artifacts(intent: JupiterPerpsIntent, workflow: SemanticWorkflow, input: { termsHash: string; quote: unknown; minimumReceive: bigint; maximumNetworkCostLamports: bigint;
  observedAt: string; expiresAt: string }) {
  const chain = P.chain, prefix = P.idPrefix, f = intent.fields, usdc = { chainId: chain, address: P.collateral.mint, decimals: P.collateral.decimals };
  const semanticHash = solanaSwapArtifactHash('semantic-workflow', workflow), adapter = { id: P.adapterId, version: '1.0.0' }, ownerRef = { chainId: chain, address: intent.owner };
  const contracts = [{ chainId: chain, address: P.programs.perps, version: '1.0.0' }];
  const artifactSet: ArtifactSet = { schemaVersion: '1.0.0', artifactSetId: `${prefix}-artifacts`, semanticWorkflowHash: semanticHash,
    artifacts: [{ artifactId: `${prefix}-quote`, nodeId: intent.nodeId, artifactHash: solanaSwapHash({ quote: input.quote, termsHash: input.termsHash }) }] };
  const artifactHash = solanaSwapArtifactHash('artifact-set', artifactSet), minimum = input.minimumReceive.toString();
  const simulation: SimulationBundle = { schemaVersion: '1.0.0', simulationId: `${prefix}-simulation`, semanticWorkflowRevision: workflow.revision,
    semanticWorkflowHash: semanticHash, artifactSetHash: artifactHash, adapters: [adapter], contracts,
    outputs: f.operation === 'close' ? [{ nodeId: intent.nodeId, outputId: 'amount-out', expected: { asset: usdc, amount: minimum }, minimum: { asset: usdc, amount: minimum },
      adverse: { asset: usdc, amount: minimum } }] : [],
    propagatedOutputs: [], failurePaths: [],
    uncertainty: [{ code: 'SOLANA_FINALITY', description: 'Inclusion is a confirmed Solana slot; reconciliation waits for the finalized transaction.' },
      { code: 'PERPS_PRICE_DRIFT', description: 'The oracle price moves between Review and execution; the transaction is built again at Sign and carries the price limit of the owner\'s slippage.' },
      { code: 'PERPS_LIQUIDATION', description: 'A leveraged position can be liquidated by the protocol when the mark price reaches its liquidation price; borrow fees accrue hourly and move that price.' }],
    unsupportedAssumptions: [], freshness: { observedAt: input.observedAt, expiresAt: input.expiresAt, maximumAgeSeconds: P.reviewTtlSeconds } };
  const simulationHash = solanaSwapArtifactHash('simulation-bundle', simulation);
  const spend = f.operation === 'open' ? f.collateral.amount : null;
  const spendLimits = spend ? [{ asset: usdc, maximumAmount: spend, maximumPerStepAmount: spend, maximumCumulativeAmount: spend }] : [];
  const gasBudgets = [{ asset: { chainId: chain, nativeId: 'SOL', decimals: 9 }, maximumAmount: input.maximumNetworkCostLamports.toString() }];
  const recovery = { failurePolicy: 'ABORT' as const, residualAssetRecipient: ownerRef, maximumAttemptsPerStep: 1, requiresHumanReview: true as const };
  const providers = { kind: 'FIXED' as const, providerId: P.adapterId };
  const functionId = f.operation === 'open' ? 'instant_increase_position' : 'instant_decrease_position2';
  // The bound terms identify the authorization (there are no reviewed bytes to take a block height from): their hash as a decimal nonce.
  const nonce = BigInt(input.termsHash).toString();
  const policy: AuthorizationPolicy = { schemaVersion: '1.0.0', policyId: `${prefix}-policy`, semanticWorkflowHash: semanticHash, artifactSetHash: artifactHash, simulationHash,
    requiredAuthorizationClass: 'MODE_A', allowlists: { owners: [ownerRef], accounts: [ownerRef], recipients: [ownerRef], chains: [chain], adapters: [adapter],
      protocols: [P.protocol], contracts, functions: [{ chainId: chain, contract: P.programs.perps, functionId }] },
    budgetReservation: { rule: 'RESERVE_BEFORE_SUBMISSION', concurrentConsumption: 'CUMULATIVE_ACROSS_BRANCHES', implementation: 'NOT_IMPLEMENTED' },
    spendLimits, maximumSlippageBps: f.slippageBps, gasBudgets, feeBudgets: [], oracleRules: [], accountRiskRules: [], checkpointRules: [], providers,
    nonce, deadline: input.expiresAt, revocationEpoch: workflow.revision, recovery, enforcement: 'NOT_ENFORCED' };
  const policyHash = solanaSwapArtifactHash('authorization-policy', policy);
  const manifest: StrategyManifest = { schemaVersion: '1.0.0', manifestId: `${prefix}-manifest`, semanticWorkflowRevision: workflow.revision, semanticWorkflowHash: semanticHash,
    artifactSetHash: artifactHash, simulationHash, policyHash, authorizationMode: 'MODE_A', owner: ownerRef, executor: null, expiresAt: input.expiresAt, nonce,
    revocationEpoch: workflow.revision, spendLimits, maximumSlippageBps: f.slippageBps, gasBudgets, feeBudgets: [], providers, recovery, enforcement: 'NOT_ENFORCED' };
  const manifestHash = solanaSwapArtifactHash('strategy-manifest', manifest);
  const plan: ExecutionPlan = { schemaVersion: '1.0.0', executionPlanId: `${prefix}-plan`, semanticWorkflowHash: semanticHash, manifestHash,
    segments: [{ segmentId: `${prefix}-segment`, chainId: chain, dependencies: [], steps: [{ stepId: `${prefix}-${f.operation}`, nodeId: intent.nodeId, chainId: chain, adapter,
      dependencies: [], requiredAuthorizationClass: 'MODE_A', executionKind: 'DIRECT_TRANSACTION', payloadHash: input.termsHash }] }], checkpointIds: [], enforcement: 'NOT_ENFORCED' };
  solanaSwapArtifactHash('execution-plan', plan);
  return { artifactSet, simulation, policy, manifest, plan };
}
/** The terms a Review binds: what `prepareJupiterPerpsTransaction` must find again in a fresh transaction. */
function termsOf(intent: JupiterPerpsIntent) {
  const f = intent.fields;
  return { protocol: P.protocol, chain: P.chain, owner: intent.owner, operation: f.operation, market: intent.market.asset, side: intent.side, position: intent.position,
    slippageBps: f.slippageBps, ...f.operation === 'open' ? { input: f.collateral, leverage: f.leverage } : { receive: f.receive } };
}
/**
 * Quote, inspect and simulate one Perps operation for the connected owner. Read-only: the API builds a transaction (nothing is sent), the RPC
 * simulates it without signatures. The answer is the Review; a protocol refusal (minimum collateral, leverage range) is a `JupiterPerpsRefusal`.
 */
export async function simulateJupiterPerps(input: { workflow: SemanticWorkflow; owner: string; rpc: SolanaRpc; http: JupiterPerpsHttp; now?: number }): Promise<JupiterPerpsReview> {
  const now = input.now ?? Date.now(), intent = jupiterPerpsIntent(input.workflow, input.owner), f = intent.fields;
  try { await verifySolanaCluster(input.rpc, P.genesisHash); }
  catch (cause) { throw new Error(`${X}_${cause instanceof Error && cause.message === 'SOLANA_WRONG_CLUSTER' ? 'WRONG_CLUSTER' : 'RPC_UNAVAILABLE'}`, { cause }); }
  const [checked, rate] = await Promise.all([buildAndCheck(intent, input.rpc, input.http, now), f.operation === 'open' ? borrowRate(input.http, intent) : null]);
  const { built, inspection, simulation, mark } = checked, before = simulation.positionBefore, long = intent.side === 'long';
  const open: JupiterPerpsOpenTerms | null = built.open && f.operation === 'open' ? { input: { ...token(P.collateral), amount: f.collateral.amount }, leverage: f.leverage,
    collateral: { ...token(intent.collateralCustody), conversion: long ? 'SWAPPED_IN_TRANSACTION' : 'NONE', minimumConvertedAmount: inspection.preSwapMinimumOut },
    sizeUsdDelta: built.open.sizeUsdDelta, collateralUsdDelta: built.open.collateralUsdDelta, sizeTokenDelta: built.open.sizeTokenDelta,
    entryPriceUsd: built.open.fillPriceUsd, priceLimitUsd: inspection.priceLimitUsd, liquidationPriceUsd: built.open.liquidationPriceUsd,
    resultingEntryPriceUsd: built.open.averagePriceUsd, resultingLeverage: built.open.leverage, resultingSizeUsd: built.open.positionSizeUsd, resultingCollateralUsd: built.open.positionCollateralUsd,
    openFeeUsd: built.open.openFeeUsd, priceImpactFeeUsd: built.open.priceImpactFeeUsd, priceImpactFeeBps: built.open.priceImpactFeeBps,
    outstandingBorrowFeeUsd: built.open.outstandingBorrowFeeUsd, borrowRateHourlyPercent: rate,
    existing: before && before.sizeUsd !== '0' ? { sizeUsd: before.sizeUsd, collateralUsd: before.collateralUsd, entryPriceUsd: before.priceUsd, openTime: before.openTime } : null } : null;
  const close: JupiterPerpsCloseTerms | null = built.close && mark ? { receive: token(P.collateral),
    estimatedReceive: (BigInt(simulation.usdcAfter) - BigInt(simulation.usdcBefore)).toString(), quotedReceive: built.close.transferAmountToken,
    minimumReceive: checked.minimumReceive.toString(), conversion: long ? 'SWAPPED_IN_TRANSACTION' : 'NONE', collateralSymbol: intent.collateralCustody.symbol,
    sizeUsd: before!.sizeUsd, collateralUsd: before!.collateralUsd, entryPriceUsd: before!.priceUsd, markPriceUsd: mark.markPriceUsd, priceLimitUsd: inspection.priceLimitUsd,
    liquidationPriceUsd: mark.liquidationPriceUsd, leverage: mark.leverage, pnlBeforeFeesUsd: built.close.pnlBeforeFeesUsd, pnlAfterFeesUsd: built.close.pnlAfterFeesUsd,
    closeFeeUsd: built.close.closeFeeUsd, priceImpactFeeUsd: built.close.priceImpactFeeUsd, outstandingBorrowFeeUsd: built.close.outstandingBorrowFeeUsd,
    totalFeeUsd: built.close.totalFeeUsd, openTime: before!.openTime } : null;
  const maximumNetworkCostLamports = BigInt(P.baseFeeLamports) * BigInt(P.signatures) + BigInt(P.maximumPriorityFeeLamports) + BigInt(P.maximumAccountRentLamports);
  const networkCost: JupiterPerpsNetworkCost = { signatures: P.signatures, feeLamports: inspection.feeLamports, accountRentLamports: built.accountRentLamports,
    maximumNetworkCostLamports: maximumNetworkCostLamports.toString(), computeUnitLimit: inspection.computeUnitLimit, computeUnitPrice: inspection.computeUnitPrice };
  const quotedAt = built.fetchedAt, expiresAt = new Date(now + P.reviewTtlSeconds * 1000).toISOString(), termsHash = solanaSwapHash(termsOf(intent));
  const content: Omit<JupiterPerpsReview, 'commitment'> = { format: 'flofi.jupiter-perps-review.v1', workflow: input.workflow, chain: P.chain, cluster: 'mainnet-beta',
    network: 'Solana', protocol: P.protocol, adapterId: P.adapterId, providerLabel: P.providerLabel, operation: f.operation, owner: intent.owner, market: intent.market.asset,
    marketLabel: intent.market.label, side: intent.side, position: intent.position, slippageBps: f.slippageBps, open, close, networkCost, keeper: inspection.keeper,
    instructions: inspection.instructions, simulationResult: simulation, quotedAt, expiresAt, termsHash,
    ...artifacts(intent, input.workflow, { termsHash, quote: open ?? close, minimumReceive: checked.minimumReceive, maximumNetworkCostLamports, observedAt: quotedAt, expiresAt }) };
  return { ...content, commitment: solanaSwapHash(content) };
}
/** Review/Execute guard: commitment, semantic revision, owner, freshness and the bound terms. */
export function assertJupiterPerpsReview(review: JupiterPerpsReview, workflow: SemanticWorkflow, owner: string, now = Date.now()): JupiterPerpsIntent {
  const { commitment, ...content } = review;
  if (review?.format !== 'flofi.jupiter-perps-review.v1' || solanaSwapHash(content) !== commitment) fail('AUTHORIZATION_INVALID');
  if (solanaSwapArtifactHash('semantic-workflow', workflow) !== review.manifest.semanticWorkflowHash || JSON.stringify(workflow) !== JSON.stringify(review.workflow)) fail('SEMANTIC_REVISION_CHANGED');
  if (owner !== review.owner) fail('WRONG_OWNER');
  if (!(now < Date.parse(review.expiresAt)) || now < Date.parse(review.quotedAt)) fail('REVIEW_EXPIRED');
  const intent = jupiterPerpsIntent(workflow, owner), step = review.plan.segments[0]?.steps[0];
  if (solanaSwapHash(termsOf(intent)) !== review.termsHash || step?.executionKind !== 'DIRECT_TRANSACTION' || step.payloadHash !== review.termsHash || intent.position !== review.position ||
      intent.fields.operation !== review.operation || intent.market.asset !== review.market || intent.side !== review.side) fail('SEMANTIC_REVISION_CHANGED');
  return intent;
}

/**
 * Build 008 (PR #276 residual finding 3): price slippage and fee drift are measured separately (each is shown as itself in the Review), but their
 * combined adverse effect may not exceed the slippage share of notional the owner reviewed: the cost of the fresh fill against the reviewed entry
 * on the owner's adverse side (fresh size × price move ÷ reviewed entry) plus any increase of the open and price-impact fees, in USD (6 decimals),
 * at most reviewed size × slippage. A move in the owner's favour never offsets a fee increase. Before, each could use the whole slippage at once.
 * This bounds the fresh quote the owner signs at Sign; at execution the keeper is bound on chain by the price limit (slippage plus the registry
 * tolerance) and the protocol's actual fees.
 */
export function withinReviewedSlippage(reviewed: Pick<JupiterPerpsOpenTerms, 'entryPriceUsd' | 'sizeUsdDelta' | 'openFeeUsd' | 'priceImpactFeeUsd'>,
  fresh: Pick<JupiterPerpsOpenQuote, 'fillPriceUsd' | 'sizeUsdDelta' | 'openFeeUsd' | 'priceImpactFeeUsd'>, long: boolean, slippageBps: bigint): boolean {
  const entry = BigInt(reviewed.entryPriceUsd);
  if (entry <= 0n) return false;
  const move = long ? BigInt(fresh.fillPriceUsd) - entry : entry - BigInt(fresh.fillPriceUsd), adverse = move > 0n ? move : 0n;
  const feeDrift = BigInt(fresh.openFeeUsd) + BigInt(fresh.priceImpactFeeUsd) - BigInt(reviewed.openFeeUsd) - BigInt(reviewed.priceImpactFeeUsd), feeIncrease = feeDrift > 0n ? feeDrift : 0n;
  // (size × adverse ÷ entry + feeIncrease) × 10 000 ≤ reviewedSize × slippage, multiplied through by entry to stay exact.
  return (BigInt(fresh.sizeUsdDelta) * adverse + feeIncrease * entry) * 10_000n <= BigInt(reviewed.sizeUsdDelta) * slippageBps * entry;
}

// ---------------------------------------------------------------------------------------------------------------- prepare and sign
/**
 * The exact transaction the owner is asked to sign, built after the owner accepted the Review. `transaction` carries the API signer's signature
 * and empty slots for the owner and the keeper. `absentAfterBlockHeight` is a block height after which its blockhash can no longer land.
 */
export type JupiterPerpsPrepared = { readonly format: 'flofi.jupiter-perps-prepared.v1'; readonly reviewCommitment: string; readonly message: string;
  readonly messageHash: string; readonly transaction: string; readonly apiSignature: string; readonly keeper: string; readonly blockhash: string;
  readonly absentAfterBlockHeight: number; readonly lookupTables: LookupTables; readonly priceLimitUsd: string; readonly feeLamports: string;
  readonly quote: JupiterPerpsOpenQuote | JupiterPerpsCloseQuote; readonly minimumReceive: string; readonly simulationResult: JupiterPerpsSimulation;
  readonly preparedAt: string; readonly signBy: string };
/**
 * Build the transaction again for an accepted Review and refuse any drift beyond what the owner accepted: the same position and (for a close)
 * the same position size; an open's size, entry price, liquidation price and fees within the owner's slippage of the reviewed ones, on the
 * owner's adverse side only; a close's proceeds at least the reviewed minimum; and an untouched pre-existing position.
 */
export async function prepareJupiterPerpsTransaction(input: { review: JupiterPerpsReview; rpc: SolanaRpc; http: JupiterPerpsHttp; now?: number }): Promise<JupiterPerpsPrepared> {
  const now = input.now ?? Date.now(), { review } = input, intent = assertJupiterPerpsReview(review, review.workflow, review.owner, now), s = BigInt(review.slippageBps);
  const { built, inspection, tables, simulation } = await buildAndCheck(intent, input.rpc, input.http, now);
  const up = (reviewed: string) => BigInt(reviewed) * (10_000n + s) / 10_000n, down = (reviewed: string) => BigInt(reviewed) * (10_000n - s) / 10_000n;
  const was = review.simulationResult.positionBefore, is = simulation.positionBefore;
  // The signed on-chain price limit stays within the owner's slippage (plus the registry tolerance) of the price the owner reviewed, not only of the
  // fresh quote, so a move between Review and Sign cannot widen the worst price the owner accepted.
  const reviewedPrice = BigInt(review.open?.entryPriceUsd ?? review.close?.markPriceUsd ?? '0'), limit = BigInt(inspection.priceLimitUsd);
  const buying = (intent.side === 'long') === (intent.fields.operation === 'open'), slack = s + BigInt(P.priceLimitToleranceBps);
  if (reviewedPrice <= 0n || (buying ? limit * 10_000n > reviewedPrice * (10_000n + slack) : limit * 10_000n < reviewedPrice * (10_000n - slack))) fail('QUOTE_DRIFTED');
  if ((was?.sizeUsd ?? '0') !== (is?.sizeUsd ?? '0') || (was?.collateralUsd ?? '0') !== (is?.collateralUsd ?? '0')) fail('POSITION_CHANGED');
  if (review.open && built.open) {
    const r = review.open, q = built.open, long = intent.side === 'long', size = BigInt(q.sizeUsdDelta), fees = BigInt(q.openFeeUsd) + BigInt(q.priceImpactFeeUsd);
    if (size > up(r.sizeUsdDelta) || size < down(r.sizeUsdDelta) || (long ? BigInt(q.fillPriceUsd) > up(r.entryPriceUsd) : BigInt(q.fillPriceUsd) < down(r.entryPriceUsd)) ||
        (long ? BigInt(q.liquidationPriceUsd) > up(r.liquidationPriceUsd) : BigInt(q.liquidationPriceUsd) < down(r.liquidationPriceUsd)) ||
        fees > BigInt(r.openFeeUsd) + BigInt(r.priceImpactFeeUsd) + BigInt(r.sizeUsdDelta) * s / 10_000n) fail('QUOTE_DRIFTED');
      if (!withinReviewedSlippage(r, q, long, s)) fail('QUOTE_DRIFTED');
  } else if (review.close && built.close) {
    if (built.close.sizeUsdDelta !== review.close.sizeUsd) fail('POSITION_CHANGED');
    // The owner accepted a minimum: the fresh quote and the fresh simulation must both still clear it.
    if (BigInt(built.close.transferAmountToken) < BigInt(review.close.minimumReceive) ||
        BigInt(simulation.usdcAfter) - BigInt(simulation.usdcBefore) < BigInt(review.close.minimumReceive)) fail('QUOTE_DRIFTED');
  } else fail('AUTHORIZATION_INVALID');
  // Every blockhash that exists now expires no later than the newest one; the margin covers an API node slightly ahead of this RPC.
  const latest = solanaRecord(solanaRecord(await input.rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]), `${X}_RPC_INVALID`).value, `${X}_RPC_INVALID`);
  if (!Number.isSafeInteger(latest.lastValidBlockHeight)) fail('RPC_INVALID');
  return { format: 'flofi.jupiter-perps-prepared.v1', reviewCommitment: review.commitment, message: toBase64(built.message), messageHash: sha256Hex(built.message),
    transaction: toBase64(built.transaction), apiSignature: base58Encode(built.signatures[2]!), keeper: inspection.keeper, blockhash: built.blockhash,
    absentAfterBlockHeight: (latest.lastValidBlockHeight as number) + 150, lookupTables: tables, priceLimitUsd: inspection.priceLimitUsd, feeLamports: inspection.feeLamports,
    quote: (built.open ?? built.close)!, minimumReceive: review.close?.minimumReceive ?? '0', simulationResult: simulation, preparedAt: built.fetchedAt,
    signBy: new Date(now + P.signWindowSeconds * 1000).toISOString() };
}
/** What the owner signed: its signature (the transaction id on chain) and the exact bytes for Jupiter's execute endpoint. */
export type SignedJupiterPerpsTransaction = { readonly signature: string; readonly transaction: string };
/**
 * The wallet must return exactly the prepared message with a valid owner signature in slot 0 and the API signer's signature unchanged in slot 2.
 * The keeper's slot stays empty (Jupiter fills it at execution). Anything else fails closed; the bytes sent on are rebuilt from verified parts.
 */
export function verifySignedJupiterPerps(prepared: Pick<JupiterPerpsPrepared, 'message' | 'apiSignature'>, owner: string, signedBase64: unknown): SignedJupiterPerpsTransaction {
  let parsed: ReturnType<typeof parseTransaction>;
  try { parsed = parseTransaction(fromBase64(signedBase64, 2048)); } catch { return fail('TRANSACTION_CHANGED'); }
  const message = fromBase64(prepared.message);
  if (parsed.signatures.length !== P.signatures || toBase64(parsed.message) !== prepared.message || base58Encode(parsed.signatures[2]!) !== prepared.apiSignature ||
      !verifyEd25519(parsed.signatures[2]!, message, P.apiSigner)) fail('TRANSACTION_CHANGED');
  if (!verifyEd25519(parsed.signatures[0]!, message, owner)) fail('SIGNATURE_INVALID');
  return { signature: base58Encode(parsed.signatures[0]!), transaction: toBase64(serializeSignedTransaction([parsed.signatures[0]!, null, parsed.signatures[2]!], message)) };
}
/**
 * Submit the owner-signed transaction through Jupiter's documented endpoint (`POST /transaction/execute`): the keeper adds its signature and
 * broadcasts. The transaction id it answers must be the owner's signature. The caller submits once and never through another route.
 */
export async function executeJupiterPerpsTransaction(http: JupiterPerpsHttp, operation: 'open' | 'close', signed: SignedJupiterPerpsTransaction): Promise<{ txid: string }> {
  const answer = await call(http, { method: 'POST', path: P.endpoints.execute, body: { action: P.executeActions[operation], serializedTxBase64: signed.transaction } });
  if (answer.txid !== signed.signature) fail('EXECUTE_ANSWER_INVALID');
  return { txid: signed.signature };
}
