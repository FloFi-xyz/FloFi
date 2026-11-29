// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from './canonical.js';
import type { SemanticWorkflow } from './semantic-workflow.js';
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: one Solana lending operation on Kamino Lend (KLend) or Jupiter Lend, on the same chain-neutral
 * `supply | borrow | repay | withdraw` actions the Aave V3 cards use (so the fee policy, workflow bindings and capabilities apply unchanged).
 * The protocol is the single adapter; the market is the registry's on-chain market address (Kamino reserve, Jupiter Lend Lending account or
 * vault config); the position is either the connected owner's single position in that market (`DEFAULT`, resolved and bound at Review) or
 * an explicit position address. The owner is session state: an authored node never names a wallet. The Aave constructors and readers are
 * separate and unchanged; each family refuses the other's nodes.
 */
export const SOLANA_LENDING_OPERATIONS = ['supply', 'borrow', 'repay', 'withdraw'] as const;
export type SolanaLendingOperation = typeof SOLANA_LENDING_OPERATIONS[number];
export const SOLANA_LENDING_PROTOCOLS = ['kamino-lend', 'jupiter-lend'] as const;
export type SolanaLendingProtocol = typeof SOLANA_LENDING_PROTOCOLS[number];
export const SOLANA_LENDING_ADAPTERS: Readonly<Record<SolanaLendingProtocol, string>> = Object.freeze({ 'kamino-lend': 'kamino.klend', 'jupiter-lend': 'jupiter.lend' });
export const SOLANA_LENDING_TOKEN_PROGRAMS = ['spl-token', 'token-2022'] as const;
export type SolanaLendingTokenProgram = typeof SOLANA_LENDING_TOKEN_PROGRAMS[number];
export const SOLANA_LENDING_AMOUNT_MODES = ['EXACT', 'FULL'] as const;
export type SolanaLendingAmountMode = typeof SOLANA_LENDING_AMOUNT_MODES[number];
/** The connected owner's single position in the market (resolved at Simulate, bound into the Review). */
export const SOLANA_LENDING_DEFAULT_POSITION = 'DEFAULT';
/** Native SOL is lent as wrapped SOL: every reserve and Earn market lists the wSOL mint. */
export const SOLANA_LENDING_WRAPPED_SOL = 'So11111111111111111111111111111111111111112';

export type SolanaLendingFields = {
  readonly chain: string;
  readonly protocol: SolanaLendingProtocol;
  readonly operation: SolanaLendingOperation;
  /** Registry market address (base58): Kamino reserve, Jupiter Lend Lending PDA or vault config PDA. */
  readonly market: string;
  readonly asset: { readonly mint: string; readonly decimals: number; readonly program: SolanaLendingTokenProgram };
  /** Raw token units (uint64, > 0). FULL repay: the owner's spending ceiling; FULL withdraw: the expected amount. */
  readonly amount: string;
  readonly mode: SolanaLendingAmountMode;
  /** `DEFAULT` or the base58 address of the owner's existing position (Kamino obligation, Jupiter Lend vault Position PDA). */
  readonly position: string;
};
type Node = SemanticWorkflow['nodes'][number];
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, CHAIN = /^solana:[1-9A-HJ-NP-Za-km-z]{32}$/, AMOUNT = /^[1-9][0-9]{0,19}$/, U64 = 1n << 64n;
const adapterOf = (node: { readonly adapterConstraints: { readonly adapters: readonly { readonly id: string }[] } }) =>
  node.adapterConstraints.adapters.length === 1 ? node.adapterConstraints.adapters[0]!.id : null;
/** True for a node of this family: a lending action whose single adapter is a Solana lending adapter. Never true for Aave or swaps. */
export function isSolanaLendingNode(node: { readonly actionType: string; readonly adapterConstraints: { readonly adapters: readonly { readonly id: string }[] } }): boolean {
  const adapter = adapterOf(node);
  return (SOLANA_LENDING_OPERATIONS as readonly string[]).includes(node.actionType) && adapter !== null &&
    Object.values(SOLANA_LENDING_ADAPTERS).includes(adapter);
}
/** The protocol of a Solana lending node, or null for any other node. */
export function solanaLendingProtocolOf(node: { readonly actionType: string; readonly adapterConstraints: { readonly adapters: readonly { readonly id: string }[] } }): SolanaLendingProtocol | null {
  if (!isSolanaLendingNode(node)) return null;
  const adapter = adapterOf(node);
  return SOLANA_LENDING_PROTOCOLS.find(protocol => SOLANA_LENDING_ADAPTERS[protocol] === adapter) ?? null;
}
function validFields(f: SolanaLendingFields): boolean {
  if (!f || typeof f !== 'object' || !CHAIN.test(f.chain) || !SOLANA_LENDING_PROTOCOLS.includes(f.protocol) || !SOLANA_LENDING_OPERATIONS.includes(f.operation) ||
    typeof f.market !== 'string' || !BASE58.test(f.market) || typeof f.amount !== 'string' || !AMOUNT.test(f.amount) || BigInt(f.amount) >= U64 ||
    !SOLANA_LENDING_AMOUNT_MODES.includes(f.mode) || typeof f.position !== 'string') return false;
  if (f.mode === 'FULL' && f.operation !== 'repay' && f.operation !== 'withdraw') return false;
  if (f.position !== SOLANA_LENDING_DEFAULT_POSITION && !BASE58.test(f.position)) return false;
  const a = f.asset;
  return Boolean(a) && typeof a === 'object' && typeof a.mint === 'string' && BASE58.test(a.mint) && a.mint !== f.market && Number.isSafeInteger(a.decimals) &&
    a.decimals >= 0 && a.decimals <= 18 && SOLANA_LENDING_TOKEN_PROGRAMS.includes(a.program);
}
const ordered = (n: Node) => ({ ...n, inputs: [...n.inputs].sort((a, b) => a.name.localeCompare(b.name)) });
export function createSolanaLendingNode(nodeId: string, fields: SolanaLendingFields): Node {
  if (!validFields(fields)) throw new Error('SOLANA_LENDING_FIELDS_INVALID');
  const { chain, protocol, operation } = fields, adapter = SOLANA_LENDING_ADAPTERS[protocol];
  const quantity = { asset: { chainId: chain, address: fields.asset.mint, decimals: fields.asset.decimals }, amount: fields.amount };
  return { nodeId, actionType: operation, actionSchemaVersion: '1.0.0', chainId: chain, requiredCapabilities: [`${protocol}.${operation}`],
    adapterConstraints: { adapters: [{ id: adapter, version: '1.0.0' }], protocols: [protocol] },
    inputs: [{ name: 'amount', kind: 'QUANTITY', value: quantity },
      { name: 'market', kind: 'ACCOUNT', value: { chainId: chain, address: fields.market } },
      { name: 'token-program', kind: 'IDENTIFIER', value: fields.asset.program },
      { name: 'position', kind: 'IDENTIFIER', value: fields.position },
      { name: 'amount-mode', kind: 'IDENTIFIER', value: fields.mode },
      { name: 'owner', kind: 'IDENTIFIER', value: 'CONNECTED_OWNER' }],
    expectedOutputs: [], dependencies: [], userConstraints: [{ kind: 'MAXIMUM_INPUT', quantity }],
    failurePolicy: 'ABORT', requiredAuthorizationClass: 'MODE_A', lockedParameters: [], editableBounds: [] };
}
/** Closed semantic declaration: any extra port, constraint, lock, dependency, beneficiary or non-canonical value is refused. */
export function readSolanaLendingNode(node: Node): SolanaLendingFields {
  const protocol = solanaLendingProtocolOf(node);
  if (!protocol) throw new Error('SOLANA_LENDING_PORTS_INVALID');
  const port = (name: string) => node.inputs.find(p => p.name === name);
  const amount = port('amount'), market = port('market'), program = port('token-program'), position = port('position'), mode = port('amount-mode');
  if (amount?.kind !== 'QUANTITY' || !('address' in amount.value.asset) || amount.value.asset.chainId !== node.chainId || market?.kind !== 'ACCOUNT' ||
      market.value.chainId !== node.chainId || program?.kind !== 'IDENTIFIER' || position?.kind !== 'IDENTIFIER' || mode?.kind !== 'IDENTIFIER')
    throw new Error('SOLANA_LENDING_PORTS_INVALID');
  const fields = { chain: node.chainId, protocol, operation: node.actionType as SolanaLendingOperation, market: market.value.address,
    asset: { mint: amount.value.asset.address, decimals: amount.value.asset.decimals, program: program.value as SolanaLendingTokenProgram },
    amount: amount.value.amount, mode: mode.value as SolanaLendingAmountMode, position: String(position.value) } satisfies SolanaLendingFields;
  let canonical: Node;
  try { canonical = createSolanaLendingNode(node.nodeId, fields); } catch { throw new Error('SOLANA_LENDING_DECLARATION_INVALID'); }
  if (canonicalJson(ordered(node)) !== canonicalJson(ordered(canonical))) throw new Error('SOLANA_LENDING_DECLARATION_INVALID');
  return fields;
}
