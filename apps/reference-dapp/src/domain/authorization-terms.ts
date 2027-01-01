// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-006 (P01, P04): what a person agrees to when they start a workflow of several steps, as one document: the wallets, what each step takes and from where, the least it must bring, who is paid,
 * which step waits for which, what may leave each balance in all, how every network fee is paid, and the limit when they gave one.
 *
 * The page that shows the review and the server that starts the run build it with this same function. The server builds it again from the workflow it was sent and refuses anything else than what was shown
 * (`editor/approval.ts`). It is kept with the run (`workflow-runs/run-authorization.ts`), and what is prepared later is compared with it (`changesOf`): something worse than what was agreed is never handed to a
 * wallet before the person agreed to that too.
 *
 * What the workflow itself does not say comes from the plan that was shown (`ShownPlan`): the quotes and the fees. A figure nobody had stays null, is said to be unknown, and binds nothing: it is never a cost of
 * zero and never a guarantee. Those figures are the person's own bounds, so a page that changed them could only change what its own person is asked again about.
 *
 * Pure: no read, no clock, no authority. It signs, approves, reserves and sends nothing.
 */
import type { Workflow } from './initial-workflow';
import { lookupAsset } from './intelligence/asset-resolution';
import { feeOnTopOf } from '../platform-fee/networks';
import type { FeeWay } from './network-fees';
import { nativeCoinOf, networkIdentity, type NetworkIdentity } from './network-registry';
import { exactAmount } from './node-declaration';
import { canonicalStablecoin } from './price-assets';
import { sequenceOrder, stepAssets, type SequenceAsset } from './workflow-sequence';

/** An asset by its key in a portfolio snapshot (`base:0x…`, `solana:native`): a contract, never a name. The symbol is only for a person to read. */
export type TermAsset = { readonly asset: string; readonly symbol: string; readonly decimals: number };
export type TermAmount = TermAsset & { readonly units: string };
export type TermAction = 'SWAP' | 'BRIDGE' | 'TRANSFER' | 'SUPPLY' | 'BORROW' | 'REPAY' | 'WITHDRAW' | 'LIQUIDITY';
export type TermStep = { readonly action: TermAction; readonly network: string; /** Where a bridge ends. */ readonly to: string | null; readonly spends: readonly TermAmount[];
  /** It takes exactly its amount, whatever the steps before it bring. */ readonly exact: boolean;
  /** `expected` and `least`: from the quote that was shown. Null: nobody quoted it. */ readonly brings: (TermAsset & { readonly expected: string | null; readonly least: string | null }) | null;
  /** Somebody else's address. Null: it stays with the owner. */ readonly recipient: string | null; /** The earlier steps that bring what this one spends. */ readonly uses: readonly number[] };
/** How one step pays its network. `asset`: what pays it. `most`: what is set aside of a token for it, or the most of the coin it was estimated at. Null: not known, or out of the trade itself. `usd`: the estimate, in millionths of a dollar. `asks`: what the route charges of the coin beside its gas, already in the rest. */
export type TermFee = { readonly way: FeeWay['kind']; readonly asset: string | null; readonly symbol: string | null; readonly most: string | null; readonly usd: string | null; readonly asks: string | null };
export type AuthorizationTerms = { readonly format: 'flofi.authorization-terms.v1'; readonly wallets: { readonly eip155?: string; readonly solana?: string }; readonly steps: readonly TermStep[];
  /** The most that leaves each balance the wallets have, with FloFi's fee on top of a payment and the fees a token pays. */ readonly budget: readonly TermAmount[];
  /** One for each step. */ readonly fees: readonly TermFee[]; /** Everything it costs beside the amount, in millionths of a dollar. Null: a part of it is not known, and a part is never shown as the whole. */ readonly cost: string | null; /** What the routes keep, which is already out of what arrives. */ readonly routes: TermAmount | null;
  /** The most the person said to spend, fees included, and the most this can take of it. */ readonly limit: (TermAmount & { readonly most: string }) | null; /** The least times a wallet asks. */ readonly walletAsks: number };

/** What the plan that was shown knew beside the workflow: in base units, one entry for each step. */
export type ShownPlan = { readonly brings: readonly ({ readonly expected: string; readonly least: string } | null)[]; readonly fees: readonly TermFee[]; readonly more: readonly number[]; readonly routes: string | null; readonly cost: string | null };
export type ShownLimit = { readonly units: string; readonly most: string };
export type TermWallets = { readonly evm: string | null; readonly solana: string | null };

type Node = Workflow['nodes'][number];
const UNITS = /^(?:0|[1-9][0-9]{0,77})$/;
const ACTIONS: Readonly<Record<string, TermAction>> = { 'asset.swap.exact-input': 'SWAP', 'asset.bridge': 'BRIDGE', 'asset.transfer': 'TRANSFER', supply: 'SUPPLY', borrow: 'BORROW', repay: 'REPAY', withdraw: 'WITHDRAW' };
const actionOf = (node: Node): TermAction | null => Object.hasOwn(ACTIONS, node.actionType) ? ACTIONS[node.actionType]! : node.actionType.startsWith('asset.liquidity') ? 'LIQUIDITY' : null;
/** An address as every record of FloFi writes it: lower case on EVM, and exactly as it is on Solana, where the case is part of it. */
const canonical = (address: string) => /^0x/i.test(address) ? address.toLowerCase() : address;
export const termKey = (network: string, address: string | null): string => `${network}:${address === null ? 'native' : canonical(address)}`;
export const termNetwork = (key: string): string => key.slice(0, key.indexOf(':'));
function assetOf(asset: SequenceAsset): (TermAsset & { readonly network: NetworkIdentity }) | null {
  const network = networkIdentity(asset.chainId);
  if (!network) return null;
  const coin = nativeCoinOf(network.chain)?.symbol ?? '', found = lookupAsset(network.key, asset.address === null ? coin : network.catalog ? asset.address : `${asset.address}@${asset.decimals}`);
  return { asset: termKey(network.key, asset.address), symbol: found.kind === 'FOUND' ? found.identity.symbol : asset.address === null ? coin : `${asset.address.slice(0, 4)}…${asset.address.slice(-4)}`, decimals: asset.decimals, network };
}
/** Who a step pays, when that is not its owner. Undefined: it names somebody in a way nobody can read, so the step cannot be agreed to here. */
function recipientOf(node: Node): string | null | undefined {
  const input = node.inputs.find(item => item.name === 'recipient') as { readonly value?: unknown } | undefined, value = input?.value;
  if (!input || value === 'CONNECTED_OWNER' || value === 'CONNECTED_DESTINATION_WALLET') return null;
  const address = typeof value === 'string' ? value : value && typeof value === 'object' ? (value as { readonly address?: unknown }).address : undefined;
  return typeof address === 'string' && address ? canonical(address) : undefined;
}
/** FloFi's fee where it is added on top of what the step sends. Counted whether or not this deployment collects it now: it is a most. */
const feeIn = (asset: string, units: bigint): bigint => feeOnTopOf(units, networkIdentity(asset.slice(0, asset.indexOf(':')))?.chain ?? '');
const onTop = (action: TermAction, asset: string, units: bigint): bigint => action === 'TRANSFER' ? feeIn(asset, units) : 0n;
const positive = (units: bigint) => units > 0n ? units : 0n;

/**
 * The least times a wallet is asked: once for the steps in a row on one EVM network, which a wallet may sign together, once for each on Solana, and once more where a token pays the fee and has to be allowed
 * (`more`). A minimum, and always said as one.
 */
export function signaturesAtLeast(networks: readonly { readonly network: string; readonly solana: boolean }[], more: readonly number[] = []): number {
  return networks.reduce((sum, { network, solana }, at) => { const extra = more[at] ?? 0, joins = !solana && networks[at - 1]?.network === network;
    return sum + (joins ? positiveNumber(extra - (more[at - 1] ?? 0)) : 1 + extra); }, 0);
}
const positiveNumber = (value: number) => Math.max(0, value);

/**
 * The terms of this workflow for these wallets. Null: a step of it moves something FloFi cannot name exactly here, or no wallet is there to take it from, so there is nothing a person could agree to.
 * `shown`: null when nothing was quoted or it is out of date. One for another number of steps is not about this workflow, and is not used.
 */
export function authorizationTerms(workflow: Workflow, wallets: TermWallets, shown: ShownPlan | null = null, limit: ShownLimit | null = null): AuthorizationTerms | null {
  const nodes = sequenceOrder(workflow), quoted = shown && validShown(shown, nodes.length) ? shown : null, steps: TermStep[] = [], own = new Map<string, TermAmount>(), arrived = new Map<string, bigint | null>(), used = new Set<'eip155' | 'solana'>();
  if (!nodes.length) return null;
  const take = (amount: TermAmount, units: bigint) => { if (units > 0n) own.set(amount.asset, { ...amount, units: (BigInt(own.get(amount.asset)?.units ?? '0') + units).toString() }); };
  for (const [index, node] of nodes.entries()) {
    const action = actionOf(node), { inputs, output, ownerReceives } = stepAssets(node), recipient = recipientOf(node), network = networkIdentity(node.chainId);
    const spends = inputs.map(input => { const asset = assetOf(input); return asset && { asset: asset.asset, symbol: asset.symbol, decimals: asset.decimals, units: input.amount }; }), brought = output && assetOf(output), draws = action === 'BORROW' || action === 'WITHDRAW';
    if (!action || !network || recipient === undefined || spends.some(item => item === null) || !spends.length && !draws || output && !brought) return null;
    const amounts = spends as TermAmount[], exact = exactAmount(node), figures = quoted?.brings[index] ?? null, uses = steps.flatMap((step, at) => step.brings && step.recipient === null && amounts.some(item => item.asset === step.brings!.asset) ? [at] : []);
    for (const amount of amounts) {
      // A step that is not exact spends no more than what it is given; an exact one takes the rest of its amount from what the wallet has.
      const coming = arrived.has(amount.asset) ? arrived.get(amount.asset)! : undefined, units = BigInt(amount.units);
      take(amount, coming === undefined ? units : exact ? positive(units - (coming ?? 0n)) : 0n);
      if (coming !== undefined) arrived.delete(amount.asset);
      // BUILD-FLOFI-HARDENING-002: FloFi's fee is added on top of a payment, which reaches whom it pays whole, and leaves the same balance. In every other step it is inside the amount.
      take(amount, onTop(action, amount.asset, units));
    }
    if (brought && ownerReceives) { const before = arrived.get(brought.asset), least = figures ? BigInt(figures.least) : null; arrived.set(brought.asset, before === null || least === null ? null : (before ?? 0n) + least); }
    for (const chain of [network, ...brought ? [brought.network] : []]) if (/^(?:solana|eip155):/.test(chain.chain)) used.add(chain.chain.startsWith('solana:') ? 'solana' : 'eip155');
    steps.push({ action, network: network.key, to: brought && brought.network.key !== network.key ? brought.network.key : null, spends: amounts, exact, uses,
      brings: brought ? { asset: brought.asset, symbol: brought.symbol, decimals: brought.decimals, expected: figures?.expected ?? null, least: figures?.least ?? null } : null, recipient: ownerReceives && action !== 'TRANSFER' ? null : recipient });
  }
  const { evm, solana } = wallets;
  if (used.has('eip155') && !evm || used.has('solana') && !solana) return null;
  const last = steps.at(-1)!, spent = last.spends[0] ?? null, fees = quoted?.fees ?? steps.map(() => UNREAD);
  // What is set aside of a token for a fee leaves the same balance as the rest of it.
  for (const fee of fees) if (fee.way === 'TOKEN' && fee.asset && fee.most) { const known = own.get(fee.asset); take(known ?? { asset: fee.asset, symbol: fee.symbol ?? '', decimals: 6, units: '0' }, BigInt(fee.most)); }
  if (limit && (!spent || !UNITS.test(limit.units) || !UNITS.test(limit.most))) return null;
  return { format: 'flofi.authorization-terms.v1', wallets: { ...used.has('eip155') ? { eip155: evm!.toLowerCase() } : {}, ...used.has('solana') ? { solana: solana! } : {} }, steps, budget: [...own.values()], fees, cost: quoted?.cost ?? null,
    routes: quoted?.routes && spent ? { ...spent, units: quoted.routes } : null, limit: limit && spent ? { ...spent, units: limit.units, most: limit.most } : null,
    walletAsks: signaturesAtLeast(steps.map(step => ({ network: step.network, solana: networkIdentity(step.network)!.chain.startsWith('solana:') })), quoted?.more) };
}
const UNREAD: TermFee = Object.freeze({ way: 'UNKNOWN', asset: null, symbol: null, most: null, usd: null, asks: null });
/** Figures a plan could have shown for this many steps. They reach the server from a page, so their form is checked there too. */
function validShown(value: ShownPlan, steps: number): boolean {
  const units = (item: unknown): item is string => typeof item === 'string' && UNITS.test(item), perStep = (list: unknown): list is readonly unknown[] => Array.isArray(list) && list.length === steps;
  return perStep(value.brings) && value.brings.every(item => item === null || units(item?.expected) && units(item.least) && BigInt(item.least) > 0n && BigInt(item.least) <= BigInt(item.expected))
    && perStep(value.more) && value.more.every(item => Number.isInteger(item) && item >= 0 && item <= 2) && (value.routes === null || units(value.routes)) && (value.cost === null || units(value.cost))
    && perStep(value.fees) && value.fees.every(fee => ['NATIVE', 'TOKEN', 'NONE', 'UNKNOWN'].includes(fee?.way) && (fee.most === null || units(fee.most)) && (fee.usd === null || units(fee.usd)) && (fee.asks === null || units(fee.asks))
      && (fee.asset === null || typeof fee.asset === 'string' && /^[a-z0-9-]{2,32}:[0-9A-Za-z]{3,64}$/.test(fee.asset)) && (fee.symbol === null || typeof fee.symbol === 'string' && /^[A-Za-z0-9.]{1,12}$/.test(fee.symbol)));
}
/** What a page sent as what it had shown, or null when it has another form. */
export function shownPlan(value: unknown, steps: number): ShownPlan | null {
  try { return value && typeof value === 'object' && validShown(value as ShownPlan, steps) ? value as ShownPlan : null; } catch { return null; }
}
export function shownLimit(value: unknown): ShownLimit | null {
  const { units, most } = (value && typeof value === 'object' ? value : {}) as Partial<ShownLimit>;
  return typeof units === 'string' && typeof most === 'string' && UNITS.test(units) && UNITS.test(most) && BigInt(units) > 0n ? { units, most } : null;
}

/** The terms in one exact form, without the names that are only for reading: two documents agree when these do. */
export function termsText(terms: AuthorizationTerms): string {
  const named = new Set(['symbol']);
  const write = (value: unknown): string => Array.isArray(value) ? `[${value.map(write).join(',')}]` : value && typeof value === 'object'
    ? `{${Object.entries(value).filter(([key, item]) => !named.has(key) && item !== undefined).toSorted(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => `${JSON.stringify(key)}:${write(item)}`).join(',')}}` : JSON.stringify(value);
  return write(terms);
}
/**
 * BUILD-FLOFI-HARDENING-002 (P01): what these terms take in the very asset of the limit, whoever worked out the rest: the last step's amount, FloFi's fee on top of it, and every network fee that asset pays, the
 * coin's own at the most a wallet is asked to allow. The same contract on the same network, never a symbol or a price: what is paid in another asset has to be converted to be in the limit, nothing here proves
 * that figure, and it is left to the one that was shown (`limit.most`), which can only be more than this.
 */
export function provenSpend(terms: AuthorizationTerms): bigint {
  const { limit } = terms, last = terms.steps.at(-1);
  if (!limit || !last) return 0n;
  return last.spends.filter(item => item.asset === limit.asset).reduce((sum, item) => sum + BigInt(item.units) + onTop(last.action, item.asset, BigInt(item.units)), 0n)
    + terms.fees.filter(fee => fee.asset === limit.asset && fee.most !== null).reduce((sum, fee) => sum + BigInt(fee.most!), 0n);
}
/**
 * Whether the amount the person gave as the most, fees included, holds what this was worked out to take when it was proposed. Unknown fees prove nothing, and neither does a figure below what the terms
 * themselves take in that asset: a page that left a fee out is refused by the server, which asks this too (`editor/approval.ts`).
 */
export const limitHolds = (terms: AuthorizationTerms): boolean => terms.limit === null || terms.fees.every(fee => fee.most !== null) && BigInt(terms.limit.most) >= provenSpend(terms) && BigInt(terms.limit.most) <= BigInt(terms.limit.units);

/** What a group of steps would do, as it was prepared for the wallet. `fee`: the most its network can take, in base units of `asset`. */
export type PreparedTerms = { readonly steps: readonly { readonly index: number; readonly minimum: { readonly asset: string; readonly units: string } | null; readonly recipient: string | null; readonly spend: { readonly asset: string; readonly units: string } | null }[];
  readonly fee: { readonly asset: string; readonly most: string; readonly token: boolean } | null;
  /** BUILD-FLOFI-HARDENING-002: FloFi's fee in the calls of the group, by asset. */ readonly platform?: readonly { readonly asset: string; readonly units: string }[] };
export type TermChange = { readonly step: number; readonly kind: 'MINIMUM' | 'FEE'; /** The last step it is about: a fee is of the whole group. */ readonly through: number; /** Null: it was never shown. */ readonly agreed: string | null; readonly now: string; readonly asset: string; readonly decimals: number; readonly symbol: string };
/**
 * Where a prepared group is worse than what was agreed. An empty list: nothing is. MISMATCH: it is not what was agreed at all (another asset, amount or recipient), and no approval makes it so.
 * A fee is one only when a token pays it, because that takes more of a balance than was said, or when the person gave a limit that holds the fees. The estimate of the network's own coin binds nothing else:
 * the wallet shows that fee and the network decides it.
 */
export function changesOf(terms: AuthorizationTerms, prepared: PreparedTerms): readonly TermChange[] | 'MISMATCH' {
  const changes: TermChange[] = [];
  for (const { index, minimum, recipient, spend } of prepared.steps) {
    const step = terms.steps[index];
    if (!step || recipient !== null && step.recipient !== null && recipient !== step.recipient || recipient !== null && step.action === 'TRANSFER' && step.recipient === null && !Object.values(terms.wallets).includes(recipient)) return 'MISMATCH';
    const taken = spend && step.spends.find(item => item.asset === spend.asset);
    // A step that spends a delivery can take less than its amount, never more. An exact one takes exactly it.
    if (spend && step.spends.length && (!taken || BigInt(spend.units) > BigInt(taken.units) || step.exact && BigInt(spend.units) !== BigInt(taken.units))) return 'MISMATCH';
    // What was agreed to bring at least something says how much, or it is not what was agreed.
    if (!minimum && step.brings && step.brings.least !== null) return 'MISMATCH';
    if (!minimum || !step.brings) continue;
    if (minimum.asset !== step.brings.asset) return 'MISMATCH';
    // A minimum nobody had shown is agreed to before it is signed, as a lower one is.
    if (step.brings.least === null || BigInt(minimum.units) < BigInt(step.brings.least)) changes.push({ step: index, through: index, kind: 'MINIMUM', agreed: step.brings.least, now: minimum.units, asset: step.brings.asset, decimals: step.brings.decimals, symbol: step.brings.symbol });
  }
  // FloFi's fee is of what the steps spend of an asset together, at the rate that was shown, and in no other asset: more than that was never agreed to.
  for (const { asset, units } of prepared.platform ?? []) {
    const spent = prepared.steps.reduce((sum, { index }) => sum + terms.steps[index]!.spends.filter(item => item.asset === asset).reduce((part, item) => part + BigInt(item.units), 0n), 0n);
    if (BigInt(units) > feeIn(asset, spent)) return 'MISMATCH';
  }
  const { fee } = prepared, first = prepared.steps[0]?.index, through = prepared.steps.at(-1)?.index;
  if (fee && first !== undefined && through !== undefined) {
    const agreed = agreedFee(terms, first, through, fee.asset);
    if ((fee.token || terms.limit) && (agreed === null || BigInt(fee.most) > agreed)) { const named = feeAsset(fee.asset); if (!named) return 'MISMATCH';
      changes.push({ step: first, through, kind: 'FEE', agreed: agreed?.toString() ?? null, now: fee.most, asset: fee.asset, ...named }); }
  }
  return changes;
}
/** What was agreed for the fees that these steps pay with one asset, together. Null: nothing was said of it. */
export function agreedFee(terms: AuthorizationTerms, from: number, through: number, asset: string): bigint | null {
  const same = terms.fees.slice(from, through + 1).filter(fee => fee.asset === asset && fee.most !== null);
  return same.length ? same.reduce((sum, fee) => sum + BigInt(fee.most!), 0n) : null;
}
/** The coin of a network, or a dollar token FloFi knows there. Null: neither, so no fee is paid with it. */
export function feeAsset(asset: string): { readonly symbol: string; readonly decimals: number } | null {
  const network = termNetwork(asset), chain = networkIdentity(network)?.chain, coin = nativeCoinOf(chain);
  if (!chain) return null;
  if (asset === termKey(network, null)) return coin && { symbol: coin.symbol, decimals: coin.decimals };
  const symbol = canonicalStablecoin(chain, asset.slice(network.length + 1), 6);
  return symbol ? { symbol, decimals: 6 } : null;
}
/** The terms with a change the person agreed to in the place of what was there. A fee is the one of all the steps it is about: the first has it, and the others nothing more. */
export function withChanges(terms: AuthorizationTerms, changes: readonly TermChange[]): AuthorizationTerms {
  const least = new Map(changes.filter(change => change.kind === 'MINIMUM').map(change => [change.step, change.now])), fees = changes.filter(change => change.kind === 'FEE');
  return { ...terms, steps: terms.steps.map((step, index) => least.has(index) && step.brings ? { ...step, brings: { ...step.brings, least: least.get(index)! } } : step),
    fees: terms.fees.map((fee, index) => { const change = fees.find(item => item.step <= index && index <= item.through); return change ? { way: change.asset.endsWith(':native') ? 'NATIVE' : 'TOKEN', asset: change.asset, symbol: change.symbol, most: index === change.step ? change.now : '0', usd: null, asks: fee.asks } : fee; }) };
}
