// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: execution groups and their user-funded authorization strategies — pure, deterministic, no I/O.
 *
 * A workflow run in mode USER_FUNDED is cut into execution groups. A group is a maximal run of consecutive steps that one wallet can
 * authorize with ONE interaction on ONE chain:
 *
 *   - every step of a group is on the same chain (so the same wallet namespace and the same fee-paying account);
 *   - a bridge ends its group (its output arrives on another chain, later). P0 hotfix (E1): a certified Router bridge (Across, same asset both
 *     sides, paying the owner, on a route the deployment offers: `UserFundedFacts.bridgeRoutes`) is buildable, so Swap → Bridge on one chain is
 *     ONE wallet batch; its group then waits for the verified delivery before it reconciles. Any other bridge is an owner step;
 *   - a step FloFi cannot build exact calls/transactions for (see `USER_FUNDED_BUILDABLE`) is a group of its own, signed through its own
 *     flow exactly as in confirm-each-step mode (`*_OWNER_STEP`);
 *   - a step bound to an earlier step of the SAME group spends that producer's guaranteed output (a swap's signed minimum, a borrow's exact
 *     amount), fixed when the owner signs; anything received above it stays in the owner's wallet.
 *
 * A group is DELAYED when it waits for a cross-chain delivery (it follows a group that ends with a bridge). A delayed group is either signed
 * upfront with amounts fixed to the bridge's guaranteed minimum (`EVM_USER_OPERATION`, `SOLANA_DURABLE_NONCE`: FloFi submits it once the
 * delivery reconciled at or above that minimum, never before and never more), or signed when it becomes due, with the actually delivered
 * amount (`whenDue`). Nothing is ever signed with an estimate.
 *
 * Strategies (gas payer is ALWAYS the run's owner wallet on that chain — invariant S1; no paymaster, sponsor, relayer or FloFi account):
 *
 *   EVM_WALLET_BATCH       EIP-5792 `wallet_sendCalls` (atomic required, no capabilities): one wallet confirmation; the wallet signs and
 *                          sends from the owner's account. A wallet reporting `atomic: ready` upgrades the account to its own smart account
 *                          inside that same confirmation (one-time setup, shown by the wallet). FloFi Wallet reports `supported` only for an
 *                          address already upgraded to a reviewed smart account: its batch is one transaction of that address to itself, which
 *                          the owner confirms in FloFi Wallet, pays in ETH, and FloFi sends (`user-funded/own-batch.ts`).
 *   EVM_USER_OPERATION     an ERC-4337 v0.7 user operation of the owner's own EIP-7702 MetaMask smart account, signed upfront as EIP-712
 *                          typed data (one signature); FloFi relays it through a bundler when due; the EntryPoint charges the gas to the
 *                          owner's account prefund. Needs an upgraded account and a bundler for that chain. Never for a group with an Aave
 *                          step or a swap whose output a later step of the group spends: those need the whole-batch simulation (a wallet
 *                          batch, signed when due).
 *   EVM_OWNER_STEP         the step's own flow (simulate → review → wallet confirmation), one or more confirmations per step.
 *   SOLANA_SIGN_ALL        one wallet prompt signs every transaction of the group (Wallet Standard `solana:signTransaction` with several
 *                          inputs); FloFi submits them in order, each after the previous confirmed. Recent blockhashes: submitted at once.
 *                          BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): FloFi Wallet confirms one transaction per request, so its groups hold ONE step
 *                          each (`FLOFI_SOLANA_GROUP_STEPS`): signed, submitted and reconciled before the next one is prepared. Never atomic.
 *   SOLANA_DURABLE_NONCE   the same, signed upfront with owner-controlled durable nonce accounts (one-time setup transaction, owner-paid
 *                          rent, refundable), so a delayed group stays valid until its delivery; revocable by advancing the nonce.
 *   SOLANA_OWNER_STEP      the step's own flow, one wallet prompt per transaction.
 *
 * The interaction count is reported per wallet and is never rounded down: one interaction is not one signature for every chain (an EVM
 * signature never authorizes a Solana transaction), and a network switch the wallet asks to confirm is counted separately.
 */
import type { StepRequirement, WorkflowRequirement } from '../delegation/steps.ts';

export type Namespace = 'eip155' | 'solana';
/**
 * Final review (P3): who pays a group's network fee as the owner's Review showed it — the owner's ETH, or the owner's USDC through Circle
 * (ADR-0010). A preparation is made only with the reviewed mechanism (anything else is refused before it is stored). Here, beside the plan,
 * so the platform and every surface share it without importing a surface module.
 */
export type ReviewedGas = 'NATIVE_WALLET_GAS' | 'CIRCLE_USDC_PAYMASTER' | 'BATCH_SPONSORSHIP_REQUIRED';
export const isReviewedGas = (value: unknown): value is ReviewedGas => value === 'NATIVE_WALLET_GAS' || value === 'CIRCLE_USDC_PAYMASTER' || value === 'BATCH_SPONSORSHIP_REQUIRED';
export const GROUP_STRATEGIES = ['EVM_WALLET_BATCH', 'EVM_USER_OPERATION', 'EVM_OWNER_STEP', 'SOLANA_SIGN_ALL', 'SOLANA_DURABLE_NONCE', 'SOLANA_OWNER_STEP'] as const;
export type GroupStrategy = (typeof GROUP_STRATEGIES)[number];
/** When the group's wallet interaction happens: before anything executes, or when the group becomes due (after its delivery reconciled). */
export type SigningTime = 'UPFRONT' | 'WHEN_DUE';
/** How a step's spend is fixed in what the owner signs. */
export type AmountBasis = 'EXACT' | 'GUARANTEED_MINIMUM' | 'RECONCILED_ACTUAL';

/**
 * The actions the user-funded builders produce exact, owner-signed calls/transactions for (`src/user-funded/*-calls.ts`). Anything else is
 * a group of its own through the step's flow. Keep in step with the builders: a capability is never advertised before it is built.
 */
export const USER_FUNDED_BUILDABLE: Readonly<Record<Namespace, ReadonlySet<string>>> = Object.freeze({
  // `bridge`: only through the narrow per-step rule (`user-funded/bridge-calls.ts`) and only on a route the deployment offers (`bridgeRoutes`).
  eip155: new Set(['swap', 'supply', 'borrow', 'repay', 'withdraw', 'transfer', 'bridge']),
  solana: new Set(['transfer', 'swap']),
});

/** The Aave V3 actions: signed only after their exact calls were simulated on the state they run on (never in an upfront user operation). */
export const AAVE_ACTIONS: ReadonlySet<string> = new Set(['supply', 'borrow', 'repay', 'withdraw']);
/** What the deployment offers (from `user-funded/config.ts`): opted-in chains and chains with an ERC-4337 bundler. */
export type UserFundedFacts = { readonly enabled: boolean; readonly code: string | null; readonly chains: readonly string[]; readonly bundlerChains: readonly string[];
  readonly solanaNonceAccounts: boolean;
  /**
   * P0 hotfix (E1): the certified Router routes (`source>destination`, CAIP-2) a wallet batch may carry a bridge on — both chains opted in with
   * a read RPC and an Across quote provider configured. Absent or empty: every bridge runs through its own flow.
   */
  readonly bridgeRoutes?: readonly string[];
  /**
   * ADR-0010 review (C5): the EVM chains where a group's network fee may be paid from the owner's USDC through Circle when the owner's ETH cannot
   * pay it (operator-enabled, with a bundler and a read RPC). Decided only when a group is prepared, so a plan made before cannot know it: a
   * group there is "at least" one interaction (two signatures — a USDC permit, then the operation — when Circle pays). Absent or empty: native only.
   */
  readonly tokenGasChains?: readonly string[];
  /**
   * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P02): the chains where a FloFi Wallet address that was never upgraded may make its first Batch Payment paid in its own ETH,
   * decided when it is prepared. MASTER-003 (P02): in one transaction of its own that also upgrades it (`user-funded/own-batch.ts`, every EVM chain served), or
   * as one operation where a bundler is configured (`user-funded/first-use.ts`).
   */
  readonly firstUseChains?: readonly string[];
  /**
   * Review B1/LQ1 (ADR-0010 §4, §5): where a step's own flow may pay its fee in a token when the owner's native coin is short — Pimlico's Kora on
   * Solana swaps and transfers (`koraTokenGas`), 0x Gasless on Robinhood Chain ERC-20 swaps (`gaslessSwapChains`). Read only to warn, before the
   * first signature, about later steps on the same chain that still need the native coin (`gas-abstraction/native-later.ts`); never a plan input.
   */
  readonly koraTokenGas?: boolean; readonly gaslessSwapChains?: readonly string[];
  /**
   * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P04): true where a step of a run would be charged FloFi's fee by its own flow here (`runStepCollectsFee`,
   * from the server's own configuration: the local services only). A grouped step may carry no fee, so such a step stays in its own flow for FloFi
   * Wallet: the fee never disappears because of how the wallet signs. Absent (every deployment): a run's step is never charged alone.
   */
  readonly stepFee?: true };
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): how many Solana transactions FloFi Wallet signs in one group. Privy shows one confirmation per
 * transaction and returns a signature only once its own screen is closed, while a blockhash lives about a minute: collecting several signatures
 * before the first is sent would let the later ones expire in the person's hands. One: each is signed, sent and confirmed before the next.
 */
export const FLOFI_SOLANA_GROUP_STEPS = 1;
/**
 * What the owner's wallets can do, as reported in the browser at `/approve` (EIP-5792 `wallet_getCapabilities`, Wallet Standard features).
 * Reports only choose the interaction; every artifact is still verified server-side (signer, account code, calls) before it is used.
 */
export type WalletProfile = {
  readonly eip155?: { readonly wallet: 'INJECTED' | 'FLOFI_WALLET';
    /** Per CAIP-2 chain: the wallet's EIP-5792 `atomic` capability status (`domain/wallet-capabilities.ts`). Absent: unknown / not reported. */
    readonly atomic: Readonly<Record<string, 'supported' | 'ready' | 'unsupported'>>;
    /** The wallet signs EIP-712 typed data for the account's own user operations. */
    readonly typedData: boolean };
  readonly solana?: { readonly wallet: 'WALLET_STANDARD' | 'FLOFI_WALLET';
    /** The wallet signs several transactions in one prompt. */
    readonly signMultiple: boolean;
    /** Owner-controlled durable nonce accounts already initialized for this wallet (FloFi reads them on chain). */
    readonly nonceAccounts: number };
};
/** What the owner's wallet returned for a prepared group (verified server-side against the frozen artifact before it is used). */
export type OwnerAnswer = { readonly kind: 'EVM_WALLET_BATCH'; readonly batchId: string } | { readonly kind: 'EVM_USER_OPERATION'; readonly signature: string }
  | { readonly kind: 'SOLANA_SIGN_ALL'; readonly transactions: readonly string[] };
export type GroupStep = { readonly index: number; readonly action: string; readonly amount: AmountBasis; readonly boundTo: number | null };
export type ExecutionGroup = {
  readonly index: number; readonly namespace: Namespace; readonly chain: string; readonly steps: readonly GroupStep[];
  readonly stepFrom: number; readonly stepTo: number;
  readonly strategy: GroupStrategy; readonly signing: SigningTime;
  /** Waits for the cross-chain delivery of this bridge step (its reconciled received amount on this group's chain). */
  readonly awaitsDelivery: number | null;
  /** Wallet interactions this group needs from its owner (never rounded down). */
  readonly interactions: number;
  /** One-time account setup this group may need before its first use (shown by the wallet itself, owner-paid). */
  readonly setup: readonly ('EVM_SMART_ACCOUNT_UPGRADE' | 'SOLANA_NONCE_ACCOUNTS')[];
  /** Why a cheaper strategy was not chosen (closed codes), empty when the best one applies. */
  readonly downgrades: readonly string[];
  /** The fee payer: always the run's owner wallet on this namespace (S1). */
  readonly feePayer: 'OWNER_WALLET';
  /**
   * ADR-0010 review (C5): the network fee of this group may be paid from the owner's USDC through Circle, decided when it is prepared (only if the
   * owner's ETH cannot pay it): it then needs two signatures (a USDC permit, then the operation) instead of one. Absent: native gas only.
   */
  readonly tokenGas?: 'CIRCLE_USDC_PAYMASTER';
};
export type InteractionSummary = {
  readonly upfront: number; readonly whenDue: number;
  readonly perNamespace: Readonly<Partial<Record<Namespace, number>>>;
  /** EVM network changes between consecutive EVM groups (a wallet may ask to confirm each). */
  readonly networkSwitches: number;
  readonly oneTimeSetup: readonly ('EVM_SMART_ACCOUNT_UPGRADE' | 'SOLANA_NONCE_ACCOUNTS')[];
  /**
   * True when a step runs through its own flow (a token approval or a bridge deposit may add a confirmation), or when a group's fee may be paid in
   * USDC through Circle (review C5: one more signature): the count is a minimum.
   */
  readonly atLeast: boolean;
  /** True only when exactly one wallet interaction (one wallet, one chain) authorizes everything. */
  readonly single: boolean;
};
export type GroupPlan = { readonly ok: true; readonly groups: readonly ExecutionGroup[]; readonly interactions: InteractionSummary }
  | { readonly ok: false; readonly code: string; /** Why the steps could not be grouped as required (the planner's own downgrade codes). */ readonly because?: readonly string[] };

const namespaceOfChain = (chain: string): Namespace => chain.startsWith('solana:') ? 'solana' : 'eip155';
/** Default buildability: the action is in `USER_FUNDED_BUILDABLE` and spends at most one asset. Callers may narrow it further per step. */
export const defaultBuildable = (s: StepRequirement): boolean => USER_FUNDED_BUILDABLE[s.namespace].has(s.action) && s.inputs.length <= 1;

/**
 * Consecutive same-chain buildable steps form one candidate group; a bridge closes its group; any other step stands alone. `dependent`: the
 * group was cut from the previous one ONLY because its first step spends an output of that group (a Solana step; see below).
 * KAN-20: a Solana Batch Payment (an `atomic` leg range on Solana) is its own group, cut exactly at its legs: it is prepared as ONE transaction of
 * exactly those legs. EVM steps never meet this cut, so every EVM plan is unchanged.
 */
function partition(steps: readonly StepRequirement[], buildable: (s: StepRequirement) => boolean,
  bindings: WorkflowRequirement['bindings'], atomic: NonNullable<WorkflowRequirement['atomic']> = [], solanaSteps = Number.POSITIVE_INFINITY, toppedUp: readonly number[] = []): { readonly members: StepRequirement[]; readonly dependent: boolean }[] {
  const out: { members: StepRequirement[]; dependent: boolean }[] = [];
  let current: StepRequirement[] = [], dependent = false;
  const close = () => { if (current.length) out.push({ members: current, dependent }); current = []; dependent = false; };
  for (const step of steps) {
    const last = current.at(-1);
    // Solana: every transaction of a sign-all group is simulated before the owner signs, so a step that spends the output of an earlier step
    // of the same group (not yet on chain) starts a group of its own. EVM groups keep it: the batch enforces the producer's signed minimum.
    // BUILD-FLOFI-UFA-004: the same for a step whose exact amount the earlier ones complete.
    const dependsInside = step.namespace === 'solana' && (bindings.some(b => b.step === step.index && current.some(c => c.index === b.amountFrom)) || current.length > 0 && toppedUp.includes(step.index));
    const batchStart = step.namespace === 'solana' && atomic.some(a => a.from === step.index);
    const batchEnd = step.namespace === 'solana' && atomic.some(a => a.to === step.index);
    // MASTER-002 (P04): a wallet that signs one Solana transaction per request gets one step per group; a Batch Payment's legs are one transaction already.
    const full = step.namespace === 'solana' && current.length >= solanaSteps && !atomic.some(a => a.from < step.index && step.index <= a.to);
    const sameChainBuildable = last !== undefined && buildable(step) && buildable(last) && last.chain === step.chain && last.action !== 'bridge';
    const joinable = sameChainBuildable && !dependsInside && !batchStart && !full;
    if (!joinable) close();
    current.push(step);
    if (sameChainBuildable && dependsInside && !full) dependent = true;
    if (!buildable(step) || step.action === 'bridge' || batchEnd) close();
  }
  close();
  return out;
}

/**
 * A workflow that is exactly ONE EVM transfer (never a Batch Payment, whose legs are atomic whatever their number): one plain transaction of the
 * owner's own wallet, which needs nothing from EIP-5792 or EIP-7702.
 */
export const isSingleEvmTransfer = (requirement: WorkflowRequirement): boolean => requirement.steps.length === 1 && requirement.steps[0]!.action === 'transfer'
  && requirement.steps[0]!.namespace === 'eip155' && !(requirement.atomic ?? []).length;
/**
 * The execution groups of a workflow for these wallets on this deployment. Without a wallet profile (before `/approve`) the plan assumes the
 * capable wallet families FloFi supports report their documented capabilities, and says so (`assumed`) — the binding plan is the one made
 * with the owner's real wallet.
 *
 * A single EVM transfer (`isSingleEvmTransfer`) for a reported wallet runs through its own flow whatever that wallet can batch: a batch would only
 * add a way to fail. `batchSingleTransfer` keeps it one wallet batch where the batch carries what a plain transaction cannot
 * (`user-funded/single-transfer.ts`: a FloFi fee leg, a fee paid in USDC through Circle, a sponsorship it needs).
 *
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P06): a FloFi Wallet address that is already a reviewed smart account (`supported`) is planned like any wallet
 * that batches; the FloFi fee follows the one rule of every batch (`platform-fee/integrated.ts` `groupFeePlan`). Its steps keep their own flows only
 * where those would charge the fee and the batch might not: this deployment's step flows charge a run's steps (`facts.stepFee`), or the run is ONE
 * Editor card (`ownCardFlow`), whose own flow runs outside any run and collects (`user-funded/flofi-batch.ts`). A Batch Payment has no other way to run.
 */
export function planExecutionGroups(requirement: WorkflowRequirement, facts: UserFundedFacts, wallets?: WalletProfile,
  isBuildable: (s: StepRequirement) => boolean | string = defaultBuildable, options: { readonly batchSingleTransfer?: boolean; readonly ownCardFlow?: boolean;
    /** BUILD-FLOFI-UFA-004: steps an earlier delivery only completes (`toppedUpSteps`): simulated on the balance they find, so never signed before it is there. */ readonly toppedUp?: readonly number[] } = {}): GroupPlan {
  /**
   * P0 universal execution: why a step cannot join a batch, as the builder's own closed code (slippage above the batch limit, an Aave beneficiary
   * that is not the owner, native ETH, ...) instead of one generic code on every surface. Null when it can.
   */
  const problemOf = (s: StepRequirement): string | null => {
    if (!defaultBuildable(s)) return `USER_FUNDED_ACTION_NOT_BUILDABLE:${s.action.toUpperCase()}`;
    // P0 hotfix (E1): whatever the caller's predicate says, a bridge joins a batch only on a route this deployment offers.
    if (s.action === 'bridge' && !(facts.bridgeRoutes ?? []).includes(`${s.chain}>${s.destinationChain ?? ''}`)) return 'USER_FUNDED_ACTION_NOT_BUILDABLE:BRIDGE';
    const r = isBuildable(s);
    return r === true ? null : r === false ? `USER_FUNDED_ACTION_NOT_BUILDABLE:${s.action.toUpperCase()}` : r;
  };
  const buildable = (s: StepRequirement) => problemOf(s) === null;
  if (!facts.enabled) return { ok: false, code: facts.code ?? 'USER_FUNDED_NOT_ENABLED' };
  if (requirement.steps.length < 1) return { ok: false, code: 'WORKFLOW_STEPS_EMPTY' };
  const assumed = !wallets;
  const profile: WalletProfile = wallets ?? {
    eip155: { wallet: 'INJECTED', atomic: Object.fromEntries(facts.chains.filter(c => c.startsWith('eip155:')).map(c => [c, 'supported' as const])), typedData: true },
    solana: { wallet: 'WALLET_STANDARD', signMultiple: true, nonceAccounts: 0 },
  };
  const ownTransfer = !assumed && options.batchSingleTransfer !== true && isSingleEvmTransfer(requirement);
  const bindingOf = (index: number) => requirement.bindings.find(b => b.step === index) ?? null;
  const groups: ExecutionGroup[] = [];
  let stepCursor = 0;
  // MASTER-002 (P04): FloFi Wallet's one-step Solana groups, only where this deployment groups Solana steps and grouping one costs FloFi no fee.
  const flofiSolana = profile.solana?.wallet === 'FLOFI_WALLET' && facts.stepFee !== true && facts.chains.some(c => c.startsWith('solana:'));
  for (const { members, dependent } of partition(requirement.steps, buildable, requirement.bindings, requirement.atomic ?? [],
    flofiSolana ? FLOFI_SOLANA_GROUP_STEPS : undefined, options.toppedUp)) {
    const first = members[0]!, chain = first.chain, namespace = namespaceOfChain(chain);
    if (first.index !== stepCursor) return { ok: false, code: 'WORKFLOW_GROUP_ORDER_INVALID' };
    stepCursor = members.at(-1)!.index + 1;
    const previous = groups.at(-1);
    const previousLast = previous ? requirement.steps[previous.stepTo]! : null;
    const awaitsDelivery = previousLast && previousLast.action === 'bridge' && previousLast.destinationChain === chain ? previousLast.index : null;
    const downgrades: string[] = [];
    const chainEnabled = facts.chains.includes(chain);
    if (!chainEnabled) downgrades.push('USER_FUNDED_CHAIN_DISABLED');
    const allBuildable = members.every(buildable);
    if (!allBuildable) { const why = problemOf(members.find(m => !buildable(m))!)!; if (!downgrades.includes(why)) downgrades.push(why); }
    let strategy: GroupStrategy, signing: SigningTime = 'UPFRONT';
    const setup: ExecutionGroup['setup'][number][] = [];
    if (namespace === 'eip155') {
      const evm = profile.eip155;
      const atomic = evm?.atomic[chain] ?? null;
      const holdsPayment = (requirement.atomic ?? []).some(a => first.index <= a.from && a.to <= members.at(-1)!.index);
      // MASTER-002 (P01): FloFi Wallet's own batch (`supported` only: it never upgrades an address by itself), under the rule above.
      // ONE transfer never: its own flow is one plain transaction already, and carries FloFi's fee.
      const floFi = evm?.wallet === 'FLOFI_WALLET', ownFlows = floFi && !holdsPayment && (facts.stepFee === true || options.ownCardFlow === true || isSingleEvmTransfer(requirement));
      const offersBatch = (atomic === 'supported' || atomic === 'ready' && !floFi) && !ownFlows;
      const canBatch = chainEnabled && allBuildable && offersBatch;
      // A user operation needs the account to ALREADY be a smart account (`supported`): a typed-data signature cannot upgrade it, and an
      // operation signed for a plain account is only refused by the bundler after the delivery landed.
      const canUserOp = chainEnabled && allBuildable && evm?.wallet === 'INJECTED' && evm.typedData && facts.bundlerChains.includes(chain) && atomic === 'supported';
      // P0 workflow execution: an Aave step is only ever signed after FloFi simulated its exact calls on the chain state they run on (health factor
      // at least 2.0 after a borrow, the supply cap). A user operation is signed upfront and relayed later, so such a group is a wallet batch
      // prepared, simulated and signed when due instead.
      const aave = members.some(m => AAVE_ACTIONS.has(m.action));
      // A swap whose output a later step of THIS group spends: only the whole-batch simulation proves the owner received all of that output
      // (a fee-on-transfer token delivers less, and the bound step would then spend the owner's other balance of it). A user operation gets
      // bundler estimates at most (a delayed one none), so such a group is a wallet batch simulated and signed when due, like an Aave group.
      const spentSwap = members.some(m => m.action === 'swap' && requirement.bindings.some(b => b.amountFrom === m.index && members.some(c => c.index === b.step)));
      // P0 hotfix (E1): a bridge's Across quote and fill deadline are fixed when it is signed: never a user operation signed upfront and relayed later.
      const bridge = members.some(m => m.action === 'bridge');
      // P05: a plain FloFi Wallet address has no atomic batch, and a Batch Payment is never split into owner steps: on a chain where Circle may pay the fee,
      // the group that holds one runs as ONE atomic operation of the owner's own (EIP-7702) account, prepared, simulated and signed when due. MASTER-002 (P02):
      // so it does where only a bundler is configured (Robinhood Chain, for one): the address then pays that operation in ETH.
      const payment = !canBatch && floFi && chainEnabled && allBuildable && holdsPayment && [...facts.tokenGasChains ?? [], ...facts.firstUseChains ?? []].includes(chain);
      if (payment) { strategy = 'EVM_USER_OPERATION'; signing = 'WHEN_DUE'; }
      else if (awaitsDelivery !== null) {
        const completed = members.some(m => options.toppedUp?.includes(m.index));
        if (canUserOp && !aave && !spentSwap && !bridge && !completed) strategy = 'EVM_USER_OPERATION';
        else {
          if (chainEnabled && allBuildable) downgrades.push(...canUserOp ? [...aave ? ['USER_OPERATION_AAVE_SIGNED_WHEN_DUE'] : [],
            ...spentSwap ? ['USER_OPERATION_SWAP_OUTPUT_SIGNED_WHEN_DUE'] : [], ...completed ? ['USER_OPERATION_BALANCE_SIGNED_WHEN_DUE'] : [], ...bridge ? ['USER_OPERATION_BRIDGE_SIGNED_WHEN_DUE'] : []] : [!facts.bundlerChains.includes(chain) ? 'USER_OPERATION_BUNDLER_UNAVAILABLE'
            : evm?.wallet !== 'INJECTED' || !evm.typedData ? 'WALLET_TYPED_DATA_USER_OPERATION_UNSUPPORTED' : 'EVM_SMART_ACCOUNT_REQUIRED']);
          strategy = canBatch ? 'EVM_WALLET_BATCH' : 'EVM_OWNER_STEP'; signing = 'WHEN_DUE';
        }
      } else if (ownTransfer) strategy = 'EVM_OWNER_STEP';
      else if (canBatch) strategy = 'EVM_WALLET_BATCH';
      else { if (chainEnabled && allBuildable) downgrades.push(atomic === 'unsupported' ? 'WALLET_ATOMIC_BATCH_UNSUPPORTED'
        : floFi && atomic === 'supported' ? 'FLOFI_WALLET_CONFIRMS_EACH_STEP' : 'WALLET_ATOMIC_BATCH_UNKNOWN'); strategy = 'EVM_OWNER_STEP'; }
      if (strategy === 'EVM_WALLET_BATCH' && atomic === 'ready') setup.push('EVM_SMART_ACCOUNT_UPGRADE');
    } else {
      const sol = profile.solana;
      // KAN-20: a Solana Batch Payment group (exactly its legs) is ONE transaction. P05: FloFi Wallet, which signs one transaction per request, signs it
      // bound to the workflow run (`solana-batch-payment`).
      const solanaBatch = (requirement.atomic ?? []).some(a => a.from === first.index && a.to === members.at(-1)!.index);
      const flofiBatch = solanaBatch && sol?.wallet === 'FLOFI_WALLET';
      // MASTER-002 (P04): and any other single step, whose one transaction it signs the same way, unless the step's own flow is where FloFi's fee is
      // charged (`stepFee`): then it stays there, as before.
      const flofiStep = !solanaBatch && flofiSolana;
      const canSignAll = chainEnabled && allBuildable && (sol?.signMultiple === true || flofiBatch || flofiStep);
      // Durable nonces (SOLANA_DURABLE_NONCE) are not offered in this build (ADR-0008): FloFi's Solana builders need the input balance to
      // simulate the exact message, which a post-delivery group does not have yet. Such a group is signed when due (one more interaction).
      if (awaitsDelivery !== null) {
        if (canSignAll) downgrades.push('SOLANA_DURABLE_NONCE_NOT_OFFERED');
        strategy = canSignAll ? 'SOLANA_SIGN_ALL' : 'SOLANA_OWNER_STEP'; signing = 'WHEN_DUE';
      } else strategy = canSignAll ? 'SOLANA_SIGN_ALL' : 'SOLANA_OWNER_STEP';
      if (chainEnabled && allBuildable && !canSignAll) downgrades.push('SOLANA_MULTI_SIGN_UNSUPPORTED');
      // A sign-all group cut from the previous one because its first step spends an output of that group (not on chain when the owner signs, so
      // it could not be simulated): signed when that output landed, one more wallet prompt. Owner steps prompt per step anyway: nothing is added.
      if (dependent && strategy === 'SOLANA_SIGN_ALL') downgrades.push('SOLANA_GROUP_STEP_DEPENDENT');
    }
    const ownerStep = strategy === 'EVM_OWNER_STEP' || strategy === 'SOLANA_OWNER_STEP';
    // An owner step is its flow's own confirmation(s): at least one per step (a token approval may add one more, which the flow shows).
    if (ownerStep) signing = 'WHEN_DUE';
    // Only the first group, or a user operation (relayed by FloFi when due), is signed upfront. A later wallet batch is SENT by the wallet when
    // the owner confirms (it would run before the groups ahead of it) and a Solana blockhash lives about a minute: both are signed when due.
    if (first.index > 0 && (strategy === 'EVM_WALLET_BATCH' || strategy === 'SOLANA_SIGN_ALL')) signing = 'WHEN_DUE';
    const steps: GroupStep[] = members.map(m => {
      const b = bindingOf(m.index);
      const sameGroup = b !== null && b.amountFrom >= first.index;
      // A bridge's delivery is known only once it landed (an owner-step bridge is quoted when it runs; a batched one fills exactly its deposit's
      // output, or is refunded): a step bound to an earlier group spends the reconciled actual amount and is signed when it becomes due.
      const amount: AmountBasis = !b ? 'EXACT' : sameGroup ? 'GUARANTEED_MINIMUM' : 'RECONCILED_ACTUAL';
      return { index: m.index, action: m.action, amount, boundTo: b?.amountFrom ?? null };
    });
    // A step bound to an earlier group that is not this group's own delivery (e.g. two hops back) is resolved when due, from reconciled facts.
    if (signing === 'UPFRONT' && steps.some(s => s.amount === 'RECONCILED_ACTUAL')) {
      downgrades.push('WORKFLOW_BINDING_RESOLVED_WHEN_DUE'); signing = 'WHEN_DUE';
      if (strategy === 'EVM_USER_OPERATION') strategy = profile.eip155?.atomic[chain] === 'supported' || profile.eip155?.atomic[chain] === 'ready' ? 'EVM_WALLET_BATCH' : 'EVM_OWNER_STEP';
    }
    // MASTER-002 (P02): a FloFi Wallet address is planned as one operation only while it was never upgraded, so its owner always answers at least twice: the
    // upgrade, then the payment. MASTER-003 (P07): also where Circle may pay (then a USDC permit comes between them: `tokenGas` says "at least"). A later such
    // group of the same chain finds the address upgraded by the first one, however that was paid: one confirmation, or more if Circle pays (the same "at least").
    const upgraded = groups.some(g => g.chain === chain && g.strategy === 'EVM_USER_OPERATION');
    const interactions = ownerStep ? members.length : strategy === 'EVM_USER_OPERATION' && profile.eip155?.wallet === 'FLOFI_WALLET' && !upgraded ? 2 : 1;
    // ADR-0010 review (C5): a batch or user operation on a chain where Circle may pay the fee: one confirmation if the owner's ETH pays when it is
    // prepared, two signatures if Circle does — not knowable now. MASTER-002 (P01): FloFi Wallet's own batch included (it signs Circle's typed data too).
    // Owner requirement (FloFi Wallet + Circle): a FloFi Wallet group of buildable steps on such a chain stays owner steps (its own flows, the owner's
    // ETH paying, exactly as before) — and, when due, ONLY if the owner's ETH cannot pay it, may run as one Circle-paid operation of the owner's own
    // address instead (three signatures the first time, after the owner agrees to the EIP-7702 upgrade; two afterwards): decided when prepared.
    // P05: a FloFi Wallet user operation is only ever its Batch Payment group (above), whose fee Circle pays wherever it can.
    const tokenGas = (facts.tokenGasChains ?? []).includes(chain) && (strategy === 'EVM_WALLET_BATCH' || strategy === 'EVM_USER_OPERATION'
      || strategy === 'EVM_OWNER_STEP' && profile.eip155?.wallet === 'FLOFI_WALLET' && chainEnabled && allBuildable);
    groups.push({ index: groups.length, namespace, chain, steps, stepFrom: first.index, stepTo: members.at(-1)!.index, strategy, signing, awaitsDelivery,
      interactions, setup: [...new Set(setup)], downgrades: assumed ? [...downgrades, 'WALLET_CAPABILITIES_ASSUMED'] : downgrades, feePayer: 'OWNER_WALLET',
      ...tokenGas ? { tokenGas: 'CIRCLE_USDC_PAYMASTER' as const } : {} });
  }
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment executes only as ONE atomic authorization of the owner's own wallet: all of its legs in
  // one group that is an EIP-5792 atomic wallet batch or the owner's own smart-account operation. Anything else (the wallet reports no atomic batch,
  // a leg FloFi cannot batch, the chain not enabled for user-funded groups) refuses the payment here; it is never split into owner steps.
  // KAN-20: on Solana, a sign-all group that is EXACTLY the batch's legs (prepared as one atomic transaction); the EVM rule is unchanged.
  for (const set of requirement.atomic ?? []) {
    const group = groups.find(g => g.stepFrom <= set.from && set.to <= g.stepTo);
    const atomicGroup = group && (group.namespace === 'solana' ? group.strategy === 'SOLANA_SIGN_ALL' && group.stepFrom === set.from && group.stepTo === set.to
      : group.strategy === 'EVM_WALLET_BATCH' || group.strategy === 'EVM_USER_OPERATION');
    if (!atomicGroup)
      return { ok: false, code: 'BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE', ...group?.downgrades.length ? { because: group.downgrades.filter(d => d !== 'WALLET_CAPABILITIES_ASSUMED') } : {} };
  }
  return { ok: true, groups, interactions: summarize(groups) };
}

export function summarize(groups: readonly ExecutionGroup[]): InteractionSummary {
  const perNamespace: Partial<Record<Namespace, number>> = {};
  let upfront = 0, whenDue = 0, networkSwitches = 0, lastEvmChain: string | null = null;
  for (const g of groups) {
    perNamespace[g.namespace] = (perNamespace[g.namespace] ?? 0) + g.interactions;
    if (g.signing === 'UPFRONT') upfront += g.interactions; else whenDue += g.interactions;
    if (g.namespace === 'eip155') { if (lastEvmChain && lastEvmChain !== g.chain) networkSwitches++; lastEvmChain = g.chain; }
  }
  const oneTimeSetup = [...new Set(groups.flatMap(g => g.setup))];
  // A group whose fee Circle may pay (review C5) may ask one more signature (the USDC permit): its count is a minimum too.
  const atLeast = groups.some(g => g.strategy === 'EVM_OWNER_STEP' || g.strategy === 'SOLANA_OWNER_STEP' || g.tokenGas !== undefined);
  // One interaction means exactly that: one group, one wallet prompt, no setup prompt of its own (an in-confirmation upgrade is not a prompt),
  // and no step whose own flow may ask more than once.
  const single = upfront + whenDue === 1 && !oneTimeSetup.includes('SOLANA_NONCE_ACCOUNTS') && !atLeast;
  return { upfront, whenDue, perNamespace, networkSwitches, oneTimeSetup, single, atLeast };
}

/** The groups' public description (MCP, channels, the review): codes only, never a key, calldata or signature. */
export function describeGroup(g: ExecutionGroup): string {
  const steps = g.stepFrom === g.stepTo ? `step ${g.stepFrom + 1}` : `steps ${g.stepFrom + 1}–${g.stepTo + 1}`;
  const how: Record<GroupStrategy, string> = {
    EVM_WALLET_BATCH: 'one wallet confirmation (atomic batch)', EVM_USER_OPERATION: 'one typed-data signature now; FloFi relays it when the delivery lands',
    EVM_OWNER_STEP: 'one wallet confirmation per step', SOLANA_SIGN_ALL: 'one Solana wallet prompt for every transaction',
    SOLANA_DURABLE_NONCE: 'one Solana wallet prompt now (durable nonces); FloFi submits when the delivery lands', SOLANA_OWNER_STEP: 'one Solana wallet prompt per step',
  };
  // ADR-0010 review (C5): the fee of such a group may be paid from the owner's USDC through Circle — then two signatures, said in words.
  // P05: an operation signed when due is a FloFi Wallet Batch Payment's (any other wallet's is signed upfront). MASTER-002 (P02): without Circle on the
  // chain, its fee is paid in the address's own ETH, and it exists only to upgrade the address the first time.
  if (!g.tokenGas && g.strategy === 'EVM_USER_OPERATION' && g.signing === 'WHEN_DUE')
    return `${steps} on ${g.chain}: one atomic operation signed in FloFi Wallet${g.awaitsDelivery !== null ? ', when the delivery lands' : ''}: every payment, or none; its network fee is paid in ETH by your address (two signatures the first time: a smart-account upgrade you agree to first, then the payment)`;
  if (g.tokenGas && g.strategy === 'EVM_USER_OPERATION' && g.signing === 'WHEN_DUE')
    return `${steps} on ${g.chain}: one atomic operation signed in FloFi Wallet${g.awaitsDelivery !== null ? ', when the delivery lands' : ''}: every payment, or none; its network fee is paid in ETH by your address (two signatures the first time: a smart-account upgrade you agree to first, then the payment), or from your USDC through Circle when your ETH cannot pay it (three signatures the first time, with a USDC permit between them).`;
  const tokenGas = !g.tokenGas ? '' : g.strategy === 'EVM_OWNER_STEP'
    ? ' (when your ETH cannot pay them, FloFi Wallet can pay them in USDC through Circle as one operation instead: three signatures the first time (a smart-account upgrade you agree to first, a USDC permit, then the operation), two afterwards)'
    : ' (in USDC through Circle when your ETH cannot pay them: then two signatures (a USDC permit, then the operation) instead of one)';
  return `${steps} on ${g.chain}: ${how[g.strategy]}${g.signing === 'WHEN_DUE' && g.strategy !== 'EVM_USER_OPERATION' && g.strategy !== 'SOLANA_DURABLE_NONCE' && g.awaitsDelivery !== null ? ', when the delivery lands' : ''}; fees paid by your own wallet${tokenGas}.`;
}
