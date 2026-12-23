// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Board 06 ("Simular e revisar"): what the whole-workflow Review says the owner is authorizing, in plain words. Presentation only: every value
 * is the Editor's existing Review (`EditorExecutionReview`) — its steps, the first group's prepared calls and fee, and its wallet-request
 * counts. Nothing here quotes, estimates, rounds a limit in the owner's disfavour or decides anything; an amount shown shorter than its full
 * value carries the full value for a tooltip.
 */
import { shortTokenDecimal } from './token-amount-display';
import { CIRCLE_SIGNATURES, feeAmountText, FIRST_BATCH_SIGNATURES, FIRST_USE_SIGNATURES } from './token-fee';
import type { EditorExecutionReview, ReviewAmount } from '../editor/workflow-execution';

/** A catalog key and its parameters; `full` holds the untruncated amounts (tooltip). */
export type ReviewBlockText = { readonly key: string; readonly parameters: readonly string[]; readonly full: string | null };
export type ReviewBlockView = {
  readonly steps: readonly ReviewBlockText[];
  /** The workflow's final asset and its signed minimum (a bridge's exact delivery), or "quoted when due". */
  readonly minimum: ReviewBlockText | null;
  /**
   * The maximum network fee the owner's wallet may pay for the prepared requests ("+ later requests" when a later one is quoted only when due).
   * A request whose fee FloFi must sponsor (REQUIRED) is not counted; an OFFERED one is.
   */
  readonly fee: ReviewBlockText | null;
  /**
   * KAN-20: a Solana Batch Payment whose recipients may need a token account: the deposits at most that its network-fee ceiling includes. Absent
   * for every other Review (EVM Reviews are unchanged).
   */
  readonly feeNote?: ReviewBlockText | null;
  /**
   * One sentence per token approval in the prepared request ("Uniswap uses up to 2 USDC") and per USDC permit a Circle-paid request asks (ADR-0010:
   * Circle's paymaster may take up to its cap); a fallback sentence when none is known.
   */
  readonly permissions: readonly ReviewBlockText[];
  readonly walletRequests: ReviewBlockText;
  /** A one-time account change inside a wallet confirmation (EIP-7702 smart-account upgrade), or null. */
  readonly setup: ReviewBlockText | null;
  /** ADR-0010: a request whose fee is paid in USDC through Circle asks the wallet twice (the permit, then the operation); null otherwise. */
  readonly signatures?: ReviewBlockText | null;
  /**
   * UX-03 (owner guidelines of 21-11-2026): the token approvals of `permissions` as structured rows — "Access to USDC", up to its exact limit,
   * and who may spend it — for a Review that words them per token. The same approvals, limits and spenders as `permissions` (never fewer); every
   * other permission line (an unworded approval, a Circle permit, later steps) stays in `permissions` and is shown beside them.
   */
  readonly access?: readonly ReviewAccessLine[];
  /** The `permissions` lines that are not one of `access` (shown as they are); empty when `access` words every permission. */
  readonly otherPermissions?: readonly ReviewBlockText[];
};
/** One token approval: the token, its limit (rounded UP: a limit is never understated; `full` is exact) and the spender's name. */
export type ReviewAccessLine = { readonly symbol: string; readonly limit: string; readonly full: string | null; readonly spender: string; readonly step: number };

/**
 * UX-01 / UX-03: one step of the whole-workflow Review as structured, presentation-only parts — the action, what it spends (rounded UP), what it is
 * expected to deliver (`receive`: a swap's quoted output, a borrow's or withdrawal's exact delivery), the network and a transfer's recipient. Every
 * value is the Review's own (`ReviewStep`); nothing is quoted, estimated or recomputed here.
 */
export type ReviewStepItem = { readonly index: number; readonly action: string; readonly spend: ReviewAmount | null; readonly receive: ReviewAmount | null;
  /** `expected`: an estimate (shown with "≈"); `exact`: the step's own exact delivery. */
  readonly receiveKind: 'expected' | 'exact' | null;
  readonly network: string; readonly destination: string | null; readonly recipient: string | null; readonly provider: string | null };
export function reviewStepItems(review: EditorExecutionReview): ReviewStepItem[] {
  return review.steps.map(step => {
    const delivers = step.action === 'borrow' || step.action === 'withdraw' || step.action === 'bridge';
    const receive = step.action === 'transfer' || step.action === 'supply' || step.action === 'repay' ? null : step.expected ?? null;
    return { index: step.index, action: step.action, spend: step.spend, receive, receiveKind: receive ? delivers ? 'exact' : 'expected' : null,
      network: step.network, destination: step.destination ?? null, recipient: step.recipient, provider: step.provider };
  });
}

/**
 * A decimal amount with at most 6 significant digits. `down` (a minimum, what the owner receives) never overstates; `up` (what the owner spends
 * or pays at most) never understates. The full value is kept for the tooltip.
 */
export function shortDecimal(units: string, decimals: number, mode: 'down' | 'up'): string {
  // BUILD-FLOFI-LIQUIDITY-RELIABILITY-GLOBAL-PRECISION-001: the one global rule (`token-amount-display.ts`); same digits and directions as before.
  if (!/^[0-9]+$/.test(units)) return units;
  return shortTokenDecimal({ units, decimals }, mode) ?? units;
}
const amount = (a: ReviewAmount, mode: 'down' | 'up') => `${shortDecimal(a.units, a.decimals, mode)} ${a.symbol}`;
/** The full value only when the short one differs from it. */
const fullOf = (values: readonly (ReviewAmount | null | undefined)[], mode: 'down' | 'up'): string | null => {
  const shown = values.filter((v): v is ReviewAmount => Boolean(v));
  return shown.some(v => amount(v, mode) !== v.text) ? shown.map(v => v.text).join(' · ') : null;
};
const text = (key: string, parameters: readonly string[] = [], full: string | null = null): ReviewBlockText => ({ key, parameters, full });

/** A native amount in wei at six significant digits, rounded UP (a ceiling is never understated; a non-zero fee never reads 0). */
const ethUp = (wei: bigint) => `${shortTokenDecimal({ units: wei, decimals: 18 }, 'up')} ETH`;
/** Who a token approval lets spend: the protocol the step's call goes to (a batched bridge is always a direct Across deposit). */
/** Catalog labels of the actions without a sentence of their own (translated where the line is shown). */
const ACTION_LABEL: ReadonlyMap<string, string> = new Map([['add_liquidity', 'Add liquidity'], ['transfer', 'Transfer']]);
const SPENDER: ReadonlyMap<string, string> = new Map([['swap', 'Uniswap'], ['bridge', 'Across'], ['supply', 'Aave'], ['repay', 'Aave']]);

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step's line names its own protocol (the Aave lines below are unchanged).
 * One key per protocol, so no generic pattern can ever match (and re-word) an Aave line.
 */
const SOLANA_LENDING_LINES: Readonly<Record<string, Readonly<Record<'supply' | 'borrow' | 'repay' | 'withdraw', readonly [string, string]>>>> = {
  'Kamino Lend': { supply: ['Supply {0} to Kamino Lend · {1}', 'Supply to Kamino Lend · {0}'], repay: ['Repay {0} to Kamino Lend · {1}', 'Repay to Kamino Lend · {0}'],
    borrow: ['Borrow {0} from Kamino Lend · {1}', 'Borrow from Kamino Lend · {0}'], withdraw: ['Withdraw {0} from Kamino Lend · {1}', 'Withdraw from Kamino Lend · {0}'] },
  'Jupiter Lend': { supply: ['Supply {0} to Jupiter Lend · {1}', 'Supply to Jupiter Lend · {0}'], repay: ['Repay {0} to Jupiter Lend · {1}', 'Repay to Jupiter Lend · {0}'],
    borrow: ['Borrow {0} from Jupiter Lend · {1}', 'Borrow from Jupiter Lend · {0}'], withdraw: ['Withdraw {0} from Jupiter Lend · {1}', 'Withdraw from Jupiter Lend · {0}'] },
};
function solanaLendingLine(step: EditorExecutionReview['steps'][number]): ReviewBlockText | null {
  const lines = step.provider ? SOLANA_LENDING_LINES[step.provider] : undefined;
  if (!lines || !['supply', 'borrow', 'repay', 'withdraw'].includes(step.action)) return null;
  const [withAmount, bare] = lines[step.action as 'supply' | 'borrow' | 'repay' | 'withdraw'];
  // Supply and Repay spend (rounded UP: never understated); Borrow and Withdraw deliver exactly their amount (rounded DOWN).
  const value = step.action === 'supply' || step.action === 'repay' ? step.spend : step.minimum ?? step.expected;
  const mode = step.action === 'supply' || step.action === 'repay' ? 'up' : 'down';
  return value ? text(withAmount, [amount(value, mode), step.network], fullOf([value], mode)) : text(bare, [step.network]);
}
/** One plain line per step: verb, amount, asset, network. */
function stepLine(step: EditorExecutionReview['steps'][number]): ReviewBlockText {
  const spend = step.spend, out = step.minimum ?? step.expected;
  const spent = spend ? amount(spend, 'up') : null, full = fullOf([spend], 'up');
  const lending = solanaLendingLine(step);
  if (lending) return lending;
  switch (step.action) {
    case 'swap': return spent && out ? text('Swap {0} → {1} · {2}', [spent, out.symbol, step.network], full)
      : spent ? text('Swap {0} · {1}', [spent, step.network], full) : text('Swap · {0}', [step.network]);
    case 'bridge': return spent && step.destination ? text('Bridge {0} to {1}', [spent, step.destination], full)
      : text('Bridge from {0} to {1}', [step.network, step.destination ?? '—']);
    case 'supply': return spent ? text('Supply {0} to Aave · {1}', [spent, step.network], full) : text('Supply to Aave · {0}', [step.network]);
    case 'repay': return spent ? text('Repay {0} to Aave · {1}', [spent, step.network], full) : text('Repay to Aave · {0}', [step.network]);
    case 'borrow': return out ? text('Borrow {0} from Aave · {1}', [amount(out, 'down'), step.network], fullOf([out], 'down')) : text('Borrow from Aave · {0}', [step.network]);
    case 'withdraw': return out ? text('Withdraw {0} from Aave · {1}', [amount(out, 'down'), step.network], fullOf([out], 'down')) : text('Withdraw from Aave · {0}', [step.network]);
    // The recipient in full (a shortened address invites look-alike mistakes).
    case 'transfer': return spent && step.recipient ? text('Send {0} to {1} · {2}', [spent, step.recipient, step.network], full)
      : text('Send · {0}', [step.network]);
    default: return spent ? text('{0} {1} · {2}', [ACTION_LABEL.get(step.action) ?? step.action, spent, step.network], full)
      : text('{0} · {1}', [ACTION_LABEL.get(step.action) ?? step.action, step.network]);
  }
}

export function reviewBlockView(review: EditorExecutionReview): ReviewBlockView {
  const last = review.steps[review.steps.length - 1];
  const received = last ? last.minimum ?? (last.action === 'bridge' || last.action === 'borrow' || last.action === 'withdraw' ? last.expected : null) : null;
  const minimum = !last ? null : received ? text('{0}', [amount(received, 'down')], fullOf([received], 'down'))
    : ['swap', 'bridge'].includes(last.action) ? text('Quoted when this step becomes due') : null;
  // The fee: the prepared requests' ceilings, summed (every one is paid in ETH on the EVM networks this path batches).
  // BUILD-FLOFI-MAINNET-EXEC-002 review round 2 (ADR-0009): a request whose fee FloFi must sponsor (REQUIRED: nothing is sent unless the wallet
  // takes the sponsored fee) costs the owner no network fee, so its ceiling is not in "Network fee, at most". An OFFERED one stays: the wallet
  // pays it when it cannot take the sponsorship (never understated).
  const owner = review.groups.filter(g => g.fee?.sponsorship !== 'REQUIRED'), sponsored = owner.length < review.groups.length;
  const priced = owner.filter(g => g.fee), total = priced.reduce((sum, g) => sum + BigInt(g.fee!.maxWei), 0n);
  // ADR-0010: a request whose fee is paid in the owner's USDC through Circle (its native balance is short): the permit's cap, in USDC, and who
  // pays it — never added to an ETH amount, never shown as ETH.
  const circle = owner.filter(g => !g.fee && g.gasPayment?.mechanism === 'CIRCLE_USDC_PAYMASTER');
  const usdc = circle.reduce((sum, g) => sum + BigInt(g.gasPayment!.maxFee.amount), 0n);
  const usdcText = circle.length ? `${shortDecimal(usdc.toString(), 6, 'up')} USDC` : null, later = priced.length + circle.length < owner.length;
  // KAN-20: a Solana Batch Payment prepared by this Review: its network fee plus the token-account deposits it may charge, at most, in SOL (rounded
  // UP, never understated); never added to an ETH amount. No EVM group carries `solanaBatch`, so every EVM fee below is unchanged.
  const solana = owner.filter(g => g.solanaBatch);
  const lamports = (pick: (b: NonNullable<EditorExecutionReview['groups'][number]['solanaBatch']>) => string) =>
    solana.reduce((sum, g) => sum + BigInt(pick(g.solanaBatch!)), 0n).toString();
  const solanaFee = solana.length && !priced.length && !circle.length ? text(solana.length < owner.length ? '{0} + later requests, quoted when due' : '{0}',
    [feeAmountText(lamports(b => b.maximumNetworkCostLamports), 'lamports')]) : null;
  const deposits = solana.length ? lamports(b => b.maximumAccountCreationLamports) : '0';
  const fee = solanaFee ?? (owner.length === 0 ? text('None from your wallet: FloFi offers to pay it')
    : usdcText && priced.length ? text(later ? '{0} + {1} — paid from your USDC through Circle + later requests, quoted when due' : '{0} + {1} — paid from your USDC through Circle',
      [ethUp(total), usdcText])
    : usdcText ? text(later ? '{0} — paid from your USDC through Circle + later requests, quoted when due' : '{0} — paid from your USDC through Circle', [usdcText])
    : priced.length === 0 ? text(sponsored ? 'Later requests, quoted when due' : 'Quoted when each request is due')
    : priced.length < owner.length ? text('{0} + later requests, quoted when due', [ethUp(total)]) : text('{0}', [ethUp(total)]));
  // Token permissions: each step whose prepared calls include an approval lets its protocol spend exactly the step's amount.
  // KAN-20: a Solana Batch Payment prepared by this Review asks no token approval (the owner's wallet signs the transfers themselves).
  const prepared = review.groups.filter(g => g.calls || g.solanaBatch);
  const approving = [...new Set(prepared.flatMap(g => (g.calls ?? []).filter(c => c.kind === 'ERC20_APPROVE').map(c => c.step)))].sort((a, b) => a - b);
  const access: ReviewAccessLine[] = [];
  const permissions = approving.flatMap(index => {
    const step = review.steps.find(s => s.index === index);
    if (!step?.spend) return [];
    const spender = step.provider?.replace(/ V\d+$/, '') ?? SPENDER.get(step.action) ?? step.action;
    access.push({ symbol: step.spend.symbol, limit: amount(step.spend, 'up'), full: fullOf([step.spend], 'up'), spender, step: index });
    return [text('{0} uses up to {1}', [spender, amount(step.spend, 'up')], fullOf([step.spend], 'up'))];
  });
  const laterGroups = prepared.length < review.groups.length;
  // An approval this view cannot word (no planned spend) is never hidden behind "no new permission" (fails closed).
  const unworded = approving.length > permissions.length ? [text('A token approval is in this request')] : [];
  // Review UX3 (ADR-0010 §3): a Circle-paid request's USDC permit is a token permission the owner signs (a signature, not a call of the batch):
  // Circle's paymaster may take up to the cap, and what is left stays approved until the owner's next USDC permit — said visibly, never "none".
  const circlePermits = circle.map(g => text('Circle\'s paymaster may take up to {0} for the network fee; what is left stays approved until your next USDC permit',
    [`${shortDecimal(g.gasPayment!.permitCap, 6, 'up')} USDC`]));
  const permissionLines = permissions.length || unworded.length || circlePermits.length
    ? [...permissions, ...unworded, ...circlePermits, ...laterGroups ? [text('Later steps ask when they are due')] : []]
    : [text(laterGroups ? 'Asked when each step is due' : 'No new token permission')];
  const otherPermissions = permissionLines.filter(line => !permissions.includes(line));
  const counts = review.counts;
  return { steps: review.steps.map(stepLine), minimum, fee, permissions: permissionLines, access, otherPermissions,
    ...solana.length ? { feeNote: BigInt(deposits) > 0n ? text('Includes up to {0} in deposits for recipients who need a token account.', [feeAmountText(deposits, 'lamports')]) : null } : {},
    // The one-time smart-account upgrade happens inside a confirmation: it is an account change the owner approves, so it is said here.
    setup: counts.oneTimeSetup.includes('EVM_SMART_ACCOUNT_UPGRADE') || review.groups.some(g => g.firstUse || g.firstBatch || g.gasPayment?.upgrade) ? text('includes a one-time smart-account upgrade of this account') : null,
    // MASTER-003 (P07): as many as that group really asks for. The line said two also when the address is upgraded in the same operation (three).
    signatures: circle.length ? text(CIRCLE_SIGNATURES[circle.some(g => g.gasPayment!.signatures === 3) ? 3 : 2]) : review.groups.some(g => g.firstBatch) ? text(FIRST_BATCH_SIGNATURES)
      : review.groups.some(g => g.firstUse) ? text(FIRST_USE_SIGNATURES) : null,
    walletRequests: counts.networkSwitches > 0
      ? text(counts.atLeast ? 'at least {0} + {1} network switch(es)' : '{0} + {1} network switch(es)', [String(counts.walletPrompts), String(counts.networkSwitches)])
      : counts.atLeast ? text('at least {0}', [String(counts.walletPrompts)]) : text('{0}', [String(counts.walletPrompts)]) };
}
