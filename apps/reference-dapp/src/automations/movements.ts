// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): one reconciled execution of a strategy as what it moved (`domain/strategy-performance.ts`), read from the execution's own durable record or from the
 * settled facts of its step. What was spent and received is what `amountsFromOwnerRecord` already proves for the next step of a workflow, and FloFi's fee what `collectedFeeOf` already proves for billing:
 * nothing here recomputes either. A quote is read for one thing only, to state how far the result was from it.
 *
 * Null: this record does not prove both sides, or names an asset nobody here can identify. The execution is then counted and its figures are not. Pure.
 */
import { aaveReceipt } from '../domain/aave-receipt.ts';
import { exactCatalogSymbol, resolveNetworkAsset } from '../domain/asset-catalogs.ts';
import { nativeUnitOf, networkIdentity } from '../domain/network-registry.ts';
import { displayPriceAsset, knownPriceDecimals } from '../domain/price-assets.ts';
import { quoteDecimals } from '../domain/public-testnet-swap.ts';
import type { MovedAmount, MovedAsset, Movement, PaidFee } from '../domain/strategy-performance.ts';
import { addressOfKey } from '../delegation/steps.ts';
import { automaticFeeOf, collectedFeeOf } from '../platform-fee/integrated-leg.ts';
import type { SupplyRecord } from '../server/supply-service.ts';
import { amountsFromOwnerRecord } from '../workflow-runs/received-amounts.ts';
import type { StepOutcome } from '../workflow-runs/pg-store.ts';
import { MARKET_NETWORKS, tokenLabel, type MarketToken } from './trigger.ts';

export type Measurable = Movement['kind'];
/** The operations whose result is the strategy's own. Who pays somebody, borrows, repays or gives liquidity has another kind of result. */
export const measurableKind = (action: string): Measurable | null => action === 'swap' ? 'TRADE' : action === 'bridge' ? 'BRIDGE' : action === 'supply' ? 'DEPOSIT' : null;
/** What names the execution: its id, its occurrence, when it was settled and what kind it is. */
export type MovementName = Pick<Movement, 'id' | 'occurrenceId' | 'at' | 'kind'>;
type Known = { readonly symbol?: unknown; readonly decimals?: unknown };

const BITCOIN = 'bip122:000000000019d6689c085ae165831e93', NATIVE_MARK = /^0xe{40}$/i;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fields = (value: unknown): Record<string, unknown> => object(value) ? value : {};
const list = (value: unknown): readonly Record<string, unknown>[] => Array.isArray(value) ? value.filter(object) : [];
const units = (value: unknown): string | null => typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value) ? value : null;
const text = (value: unknown): string | null => typeof value === 'string' && value ? value : null;
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 36;

/** The coin a network charges in. */
export function nativeAsset(chain: string): MovedAsset | null {
  if (chain === BITCOIN) return { key: `${chain}/native:BTC`, symbol: 'BTC', decimals: 8, price: { asset: 'BTC' }, dollar: false };
  const unit = nativeUnitOf(chain), price = displayPriceAsset({ chainId: chain, decimals: unit.decimals, nativeId: unit.symbol });
  if (!networkIdentity(chain)) return null;
  return { key: `${chain}/native:${unit.symbol}`, symbol: unit.symbol, decimals: unit.decimals, price: price === 'ETH' || price === 'SOL' ? { asset: price } : null, dollar: false };
}
/** An asset by the key a step names it by. `known`: what the record says of it, for a token no registry here holds; its identity is always the address, never the symbol, so its label has both. */
export function movedAsset(key: string, known: Known = {}, tokens: readonly MarketToken[] = []): MovedAsset | null {
  const chain = key.slice(0, key.indexOf('/')), address = addressOfKey(key);
  if (/\/native:/.test(key) || NATIVE_MARK.test(address)) return nativeAsset(chain);
  if (!address) return null;
  const evm = chain.startsWith('eip155:'), network = networkIdentity(chain), listed = evm ? resolveNetworkAsset(chain, { address }) : null;
  const own = tokens.find(token => networkIdentity(token.network)?.chain === chain && (evm ? token.mint.toLowerCase() === address.toLowerCase() : token.mint === address));
  const decimals = knownPriceDecimals(chain, address) ?? listed?.decimals ?? (whole(known.decimals) ? known.decimals : null) ?? own?.decimals ?? null;
  if (decimals === null || !network) return null;
  // ETH and SOL are one thing here with their wrapped form, one for one: a step that wraps is no trade.
  const coin = displayPriceAsset({ chainId: chain, decimals, address });
  if (coin === 'ETH' || coin === 'SOL') return nativeAsset(chain);
  const dollar = coin === 'USDC' || coin === 'USDT' || exactCatalogSymbol(chain, address, decimals) === 'USDG';
  const symbol = dollar ? coin ?? 'USDG' : listed?.symbol ?? tokenLabel({ mint: address, symbol: (own?.symbol ?? text(known.symbol))?.replace(/\p{C}/gu, '').slice(0, 20) || null });
  const priced = MARKET_NETWORKS.find(name => networkIdentity(name)?.chain === chain);
  return { key: `${chain}/${evm ? 'erc20' : 'token'}:${evm ? address.toLowerCase() : address}`, symbol, decimals, dollar,
    price: dollar ? null : priced ? { asset: 'TOKEN', token: { network: priced, mint: address, decimals, symbol } } : null };
}
const native = (chain: string, paid: unknown): readonly PaidFee[] => { const asset = nativeAsset(chain), amount = units(paid); return asset && amount && amount !== '0' ? [{ asset, units: amount }] : []; };
/**
 * What an owner-signed execution paid its network. `missing`: a transaction of it has a receipt and its cost is not stated. `unknown`: that, or a record that says nothing of it at all. Gas that somebody
 * else paid is a stated zero: a relayer sent the transaction, or an operator fronted a fee that the owner never paid back.
 */
function networkOf(record: Record<string, unknown>, tokens: readonly MarketToken[]): { readonly fees: readonly PaidFee[]; readonly missing: boolean; readonly unknown: boolean } {
  const review = fields(record.review), route = fields(review.route), chain = text(route.sourceChain) ?? text(fields(review.intent).sourceChain) ?? text(review.chain) ?? (object(record.quote) ? `eip155:${String(record.quote.chainId).replace(/^eip155:/, '')}` : null);
  const nothing = { fees: [], missing: false, unknown: true }, observed = list(record.observations), attempts = list(record.attempts), last = observed.at(-1), fees: PaidFee[] = [], seen = new Set<unknown>();
  if (!chain) return nothing;
  let stated = false, missing = false;
  const transaction = (receipt: Record<string, unknown>, cost: unknown, payer: string | null, account: string | null): void => {
    if (seen.has(receipt.transactionHash)) return;
    seen.add(receipt.transactionHash);
    if (payer && account && payer.toLowerCase() !== account.toLowerCase()) stated = true;
    else if (units(cost)) { stated = true; fees.push(...native(chain, cost)); } else missing = true;
  };
  // A lending record keeps the cost of each transaction beside what was read after it; every other one keeps it in the receipt of its attempt.
  for (const item of observed) if (units(item.cost)) { const receipt = fields(item.receipt); transaction(receipt, item.cost, text(receipt.from), text(review.account)); }
  for (const attempt of attempts) if (object(attempt.receipt)) transaction(attempt.receipt, attempt.receipt.gasCostWei, text(attempt.receipt.gasPayer) ?? text(attempt.receipt.from), text(attempt.account) ?? text(fields(attempt.tx).from) ?? text(review.account));
  // The owner paid the network in a token: taken from the trade itself (0x), or beside it (Kora).
  const inToken = (at: string, token: Record<string, unknown>, paid: unknown, inside: boolean) => { const asset = movedAsset(at, token, tokens); if (asset) fees.push({ asset, units: String(paid), ...inside ? { inside: true as const } : {} }); else missing = true; stated = true; };
  const token = fields(fields(fields(record.outcome).gasPaid).paidInToken), address = text(token.token), kora = fields(last?.tokenFee), paid = fields(kora.token), mint = text(paid.mint);
  if (address && units(token.amount)) inToken(`${chain}/erc20:${address}`, token, token.amount, true);
  else if (mint && units(kora.amount)) inToken(`${chain}/token:${mint}`, paid, kora.amount, false);
  // The lamports of that transaction are its operator's. Reverted, so was what the owner would have paid back.
  else if (text(fields(review.gas).feePayer) && last?.feeLamports) { if (/_(?:SWAP|TRANSACTION)_FAILED$/.test(String(last.reason))) stated = true; else missing = true; }
  else for (const lamports of [...attempts.map(attempt => attempt.feeLamports), last?.feeLamports]) if (units(lamports)) { stated = true; fees.push(...native(chain, lamports)); }
  // What a LayerZero send pays for its message, beside what it moves. Its record may not have been able to tell it.
  const messaging = fields(record.source).messagingFee; if (object(messaging)) { if (units(messaging.paid)) fees.push(...native(chain, messaging.paid)); else missing = true; }
  // An approval that an earlier run of the same deposit paid for.
  if (object(record.priorApproval)) missing = true;
  return { fees, missing, unknown: missing || !stated };
}

/** The symbols and decimals a record states beside its own addresses. */
function namesIn(record: Record<string, unknown>): readonly (Known & { readonly address: string })[] {
  const review = fields(record.review), route = fields(review.route), quote = fields(record.quote);
  const stated = [review.input, review.output, review.asset, route.inputToken, route.outputToken].filter(object).map(item => ({ ...item, address: text(item.mint) ?? text(item.address) ?? '' }));
  const own = (address: unknown, symbol: unknown, side: 'input' | 'output') => text(address) ? [{ address: String(address), symbol, decimals: quoteDecimals(quote as unknown as Parameters<typeof quoteDecimals>[0], side) }] : [];
  return [...stated, ...own(quote.inputToken, quote.inputSymbol, 'input'), ...own(quote.outputToken, quote.outputSymbol, 'output')];
}
const same = (a: string, b: string): boolean => a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
type Amounts = { readonly spent: readonly { readonly asset: string; readonly amount: string }[]; readonly received: readonly { readonly asset: string; readonly amount: string }[] };

/** One side of an execution in full, or null when an asset of it cannot be identified. */
function amounts(side: Amounts['spent'], known: ReturnType<typeof namesIn>, tokens: readonly MarketToken[]): readonly MovedAmount[] | null {
  const read = side.filter(({ amount }) => units(amount) && amount !== '0').map(({ asset: key, amount }) => { const asset = movedAsset(key, known.find(item => same(item.address, addressOfKey(key))), tokens); return asset && { asset, units: amount }; });
  return read.every(item => item !== null) ? read : null;
}
/** Exactly one asset left and, unless it was deposited, exactly one came: anything else is no single trade. */
const proven = (name: MovementName, spent: readonly MovedAmount[] | null, received: readonly MovedAmount[] | null): boolean =>
  spent?.length === 1 && received !== null && (name.kind === 'DEPOSIT' || received.length === 1);

/** What an owner-signed execution moved, from its record. */
export function movementOfRecord(record: unknown, name: MovementName, tokens: readonly MarketToken[] = []): Movement | null {
  if (!object(record)) return null;
  const review = fields(record.review), network = networkOf(record, tokens), proved = amountsFromOwnerRecord(record);
  let { spent, received }: Amounts = proved, known = namesIn(record);
  if (name.kind === 'DEPOSIT' && !spent.length && typeof review.asset === 'string' && typeof review.chain === 'string') {
    // An Aave V3 deposit: what its own receipt proves.
    const hash = list(record.attempts).findLast(attempt => attempt.step === 'SUPPLY' && attempt.reconciled === true)?.transactionHash, receipt = typeof hash === 'string' ? aaveReceipt(record as unknown as SupplyRecord, hash) : null;
    if (!receipt?.actual) return null;
    spent = [{ asset: `${review.chain}/erc20:${review.asset}`, amount: receipt.actual }]; received = []; known = [{ address: review.asset, symbol: receipt.symbol, decimals: receipt.decimals }, ...known];
  }
  if (name.kind === 'BRIDGE' && !spent.length) {
    // The certified router's record proves the delivery there, and the debit on its source.
    const source = fields(record.source), intent = fields(review.intent), debit = units(source.ownerDebit) ?? units(source.inputAmount), address = text(intent.inputToken) ?? text(fields(fields(review.route).inputToken).address);
    if (!debit || !address || typeof intent.sourceChain !== 'string') return null;
    spent = [{ asset: `${intent.sourceChain}/erc20:${address}`, amount: debit }];
  }
  const [out, came] = [amounts(spent, known, tokens), amounts(name.kind === 'DEPOSIT' ? [] : received, known, tokens)];
  if (!proven(name, out, came)) return null;
  const fee = collectedFeeOf(record), quote = fields(record.quote), expected = units(fields(review.quote).outAmount) ?? units(quote.expectedOut) ?? null;
  return { ...name, spent: out!, received: came!, networkFees: network.fees, ...network.unknown ? { networkUnknown: true as const } : {},
    // Both integrated flows take it in the asset that is spent.
    ...fee ? { platformFee: { asset: out![0]!.asset, units: fee.amount } } : {}, ...name.kind === 'TRADE' && expected ? { expected } : {} };
}
/** What an execution that did not complete paid its network all the same: a transaction that was mined and reverted, or an approval before a request that was never sent. */
export function feesOfRecord(record: unknown, name: MovementName, tokens: readonly MarketToken[] = []): Movement | null {
  const { fees, missing } = object(record) ? networkOf(record, tokens) : { fees: [], missing: false };
  return fees.length || missing ? { ...name, spent: [], received: [], networkFees: fees, ...missing ? { networkUnknown: true as const } : {} } : null;
}

/** What an automatic execution moved, from the settled facts of its step (`delegated_execution_steps.reconciliation`). FloFi's fee is inside what it spent. */
export function movementOfSettled(settled: unknown, chain: string, name: MovementName, tokens: readonly MarketToken[] = []): Movement | null {
  const facts = fields(settled), evidence = fields(facts.evidence), sides = { spent: list(facts.spent), received: list(facts.received) } as unknown as Amounts;
  const spent = amounts(sides.spent, [], tokens), received = amounts(name.kind === 'DEPOSIT' ? [] : sides.received, [], tokens);
  if (!proven(name, spent, received)) return null;
  const fee = automaticFeeOf(settled), asset = fee ? movedAsset(`${fee.chain}/erc20:${fee.address}`, fee, tokens) : null, network = native(chain, evidence.networkFee);
  return { ...name, spent: spent!, received: received!, networkFees: network, ...network.length ? {} : { networkUnknown: true as const }, ...fee && asset ? { platformFee: { asset, units: fee.amount } } : {} };
}
/** What an automatic execution that moved nothing paid its network all the same. */
export function feesOfSettled(settled: unknown, chain: string, name: MovementName): Movement | null {
  const networkFees = native(chain, fields(fields(settled).evidence).networkFee);
  return networkFees.length ? { ...name, spent: [], received: [], networkFees } : null;
}
/** What a wallet batch none of whose steps settled paid its network all the same. */
export function feesOfBatch(outcome: StepOutcome, name: MovementName, tokens: readonly MarketToken[] = []): Movement | null {
  const { fees } = batchNetwork(outcome, tokens);
  return fees.length ? { ...name, spent: [], received: [], networkFees: fees } : null;
}
/** A batch's network fee: in the coin of its network, in the token its owner paid it back with, or none when FloFi paid it. */
function batchNetwork(outcome: StepOutcome, tokens: readonly MarketToken[]): { readonly chain: string; readonly fees: readonly PaidFee[]; readonly unknown: boolean } {
  const chain = outcome.transactions[0]?.chain ?? outcome.spent[0]?.asset.split('/')[0] ?? '', gas = outcome.gasPaid, sponsored = (gas as { readonly sponsored?: true } | undefined)?.sponsored === true, token = fields(gas?.paidInToken), address = text(token.token);
  const inToken = address && units(token.amount) ? movedAsset(`${chain}/erc20:${address}`, token, tokens) : null, fees = inToken ? [{ asset: inToken, units: String(token.amount) }] : gas && !sponsored ? native(chain, gas.amount) : [];
  return { chain, fees, unknown: !fees.length && !sponsored };
}

/**
 * What the steps of one wallet batch moved. The batch pays its network and FloFi once, whatever steps it holds: both are on the first of them. FloFi's fee is a transfer of its own there, beside what a
 * step spends, so it joins what left the wallet.
 */
export function movementsOfBatch(steps: readonly { readonly outcome: StepOutcome; readonly name: MovementName }[], tokens: readonly MarketToken[] = []): readonly (Movement | null)[] {
  return steps.map(({ outcome, name }, place) => {
    const { chain, fees, unknown } = batchNetwork(outcome, tokens), spent = amounts(outcome.spent, [], tokens), received = amounts(name.kind === 'DEPOSIT' ? [] : outcome.received, [], tokens);
    if (!proven(name, spent, received)) return null;
    if (place) return { ...name, spent: spent!, received: received!, networkFees: [] };
    const legs = (outcome.platformFee?.legs ?? []).map(leg => { const asset = leg.token ? movedAsset(`${outcome.platformFee!.chain ?? chain}/erc20:${leg.token}`, leg, tokens) : nativeAsset(outcome.platformFee!.chain ?? chain); return asset && { asset, units: leg.amount }; });
    // One fee in the asset the step spends is the plain case. Any other is money this reader cannot place, and it does not guess.
    const [fee] = legs, own = fee && legs.length === 1 && fee.asset.key === spent![0]!.asset.key ? fee : null;
    if (legs.length && !own) return null;
    return { ...name, spent: own ? [{ asset: own.asset, units: (BigInt(spent![0]!.units) + BigInt(own.units)).toString() }] : spent!, received: received!, networkFees: fees,
      ...unknown ? { networkUnknown: true as const } : {}, ...own ? { platformFee: own } : {} };
  });
}
