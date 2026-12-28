// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD AAVE-V3-EXPANSION-001: a step's own action declaration.
 *
 * Ordering dependencies (`dependencies` without an output reference: the link the Canvas draws between two sequential steps, created by
 * auto-connect or by hand) are workflow structure, not part of the action a step declares. The canonical decoders compare a node with the
 * node its fields would create, which has no dependencies, so the authoring and display readers decode the step with its pure ordering links
 * set aside. A step that consumes another step's output (an OUTPUT_REFERENCE input, a bound composition) is returned unchanged: its
 * dependencies are part of its declaration. Pure; never changes the workflow itself. An amount that is exact (`exactAmount`) is structure too.
 */
export function ownDeclaration<T>(node: T): T {
  const value = node as unknown as { readonly dependencies?: readonly string[]; readonly inputs?: readonly { readonly kind: string }[] };
  if (!value || value.inputs?.some(input => input.kind === 'OUTPUT_REFERENCE')) return node;
  const exact = exactAmount(node);
  if (!exact && (!Array.isArray(value.dependencies) || !value.dependencies.length)) return node;
  return { ...(node as object), dependencies: [], ...exact ? { lockedParameters: [] } : {} } as T;
}
type Locked = { readonly actionType?: string; readonly inputs?: readonly { readonly name?: string }[]; readonly lockedParameters?: readonly { readonly name?: string }[]; readonly editableBounds?: readonly unknown[] };
/** The steps a funding plan can end in, with the name each gives its amount: a payment, a deposit, or the last bridge of several balances that meet. */
const AMOUNT_OF: Readonly<Record<string, string>> = { 'asset.transfer': 'amount', supply: 'amount', 'asset.bridge': 'amount-in' };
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
