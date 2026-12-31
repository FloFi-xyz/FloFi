// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD AAVE-V3-EXPANSION-001: a step's own action declaration.
 *
 * Ordering dependencies (`dependencies` without an output reference: the link the Canvas draws between two sequential steps, created by
 * auto-connect or by hand) are workflow structure, not part of the action a step declares. The canonical decoders compare a node with the
 * node its fields would create, which has no dependencies, so the authoring and display readers decode the step with its pure ordering links
 * set aside. A step that consumes another step's output (an OUTPUT_REFERENCE input, a bound composition) is returned unchanged: its
 * dependencies are part of its declaration. Pure; never changes the workflow itself. An amount that is exact (`exactAmount`) and a share of
 * what an earlier step delivers (`deliveryShare`) are structure too.
 */
export function ownDeclaration<T>(node: T): T {
  const value = node as unknown as { readonly dependencies?: readonly string[]; readonly inputs?: readonly { readonly kind: string }[] };
  if (!value || value.inputs?.some(input => input.kind === 'OUTPUT_REFERENCE')) return node;
  const exact = exactAmount(node), own = withDeliveryShare(node, null);
  if (own === node && !exact && (!Array.isArray(value.dependencies) || !value.dependencies.length)) return node;
  return { ...(own as object), dependencies: [], ...exact ? { lockedParameters: [] } : {} } as T;
}
type Locked = { readonly actionType?: string; readonly inputs?: readonly { readonly name?: string }[]; readonly lockedParameters?: readonly { readonly name?: string }[]; readonly editableBounds?: readonly unknown[] };
/** The steps a funding plan can end in, with the name each gives its amount: a payment, a deposit, a repayment, or the last bridge of several balances that meet. */
const AMOUNT_OF: Readonly<Record<string, string>> = { 'asset.transfer': 'amount', supply: 'amount', repay: 'amount', 'asset.bridge': 'amount-in' };
const amountName = (node: Locked | null): string | undefined => Object.hasOwn(AMOUNT_OF, node?.actionType ?? '') && !node!.editableBounds?.length ? AMOUNT_OF[node!.actionType!] : undefined;
/**
 * BUILD-FLOFI-UFA-004: a step whose amount is locked (`lockedParameters`, the IR's own word for it) takes exactly that amount from the wallet, whatever the steps before it deliver. Without the lock a step
 * that follows a delivery of its token spends the smaller of the two (`workflow-sequence.ts`), which would pay a person 200 of the 500 that 300 in the wallet and 200 from a bridge were for.
 */
export function exactAmount(node: unknown): boolean {
  const value = node as Locked | null, name = amountName(value);
  return name !== undefined && value!.lockedParameters?.some(item => item.name === name) === true;
}
/** The step with its amount locked as it is now, or without the lock. A step that cannot have one comes back unchanged. */
export function withExactAmount<T>(node: T, exact: boolean): T {
  const value = node as unknown as Locked, name = amountName(value), amount = name === undefined ? undefined : value.inputs?.find(input => input.name === name);
  return !amount || !exact && !exactAmount(node) ? node : { ...(node as object), lockedParameters: exact ? [amount] : [] } as T;
}
const SHARE = 'delivery-share-bps';
type Shared = { readonly inputs?: readonly { readonly name?: string; readonly kind?: string; readonly value?: unknown }[] };
/** Whether this many basis points is a part of a delivery: whole, and less than all of it (all of it is the step's ordinary rule). */
export const validShare = (bps: unknown): bps is number => Number.isInteger(bps) && (bps as number) >= 1 && (bps as number) < 10_000;
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-001 (P03): the part of what an earlier step delivers that this step was asked to use, in basis points; null when its amount is a limit of
 * its own. "50% of what I receive" is half of what arrives. Its amount is then what that part was quoted at: an estimate, never a limit the person set. A run
 * signed at once still never spends above it, since that is what its signature covers.
 */
export function deliveryShare(node: unknown): number | null {
  const input = (node as Shared | null)?.inputs?.find(item => item.name === SHARE);
  return input?.kind === 'INTEGER' && validShare(input.value) ? input.value : null;
}
/** The step with that share, or without one. */
export function withDeliveryShare<T>(node: T, bps: number | null): T {
  const inputs = (node as Shared | null)?.inputs;
  if (!inputs || bps === null && !inputs.some(input => input.name === SHARE)) return node;
  return { ...(node as object), inputs: [...inputs.filter(input => input.name !== SHARE), ...bps === null ? [] : [{ name: SHARE, kind: 'INTEGER', value: bps }]] } as T;
}
