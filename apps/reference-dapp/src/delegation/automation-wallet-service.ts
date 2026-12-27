// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): the owner's operations on "Automatic within limits". Nothing here signs with an automation wallet.
 *
 *   preview    can this automation run by itself here, and on what limits, or exactly why not. Nothing is created
 *   prepare    a policy at Privy for exactly this workflow, and the statement the automation wallet signs
 *   complete   the signature, and Privy's own answer that the key and the policy are there → the grant is ACTIVE
 *   create     the rule, paused, and its authorization. It starts when the owner signs the limits with their passkey (`service.ts` review and sign)
 *   revoke     stops FloFi at once; the key leaves the wallet in the owner's browser, and only Privy's answer makes it REVOKED
 *   funds      what the wallet holds against what one run needs; and the way back, signed by the owner, to the owner's own wallet and to no other
 *
 * The rule is the one the ordinary form makes: same input, same validation, same binding and workflow hash. What it repeats is decided there, once.
 */
import { Type, type Static } from '@sinclair/typebox';
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { UNIVERSAL_QUOTE_SUBJECTS } from '@defi-workflow-engine/workflow-contracts';
import { erc7710, verifySolanaCluster } from '@defi-workflow-engine/reference-compiler';
import { bindStrategy, prepareBoundCatalog, type Binding } from '../automations/binding.ts';
import { endsBeforeFirstRun, validateAutomationInput, type ValidatedInput } from '../automations/definition.ts';
import { AMOUNT_SCALE, formatScaled, parseScaled } from '../automations/decimal.ts';
import { bindingViolation } from '../automations/limits.ts';
import { routeStrategy } from '../automations/assets.ts';
import { bindingSpend, planSlippage } from '../automations/plan.ts';
import { nextSlotAfter } from '../automations/schedule.ts';
import { supplyStrategy } from '../automations/supply.ts';
import { compileSchema } from '../engine/strategy-spec';
import { composeWorkflowBound } from '../engine/strategy-engine';
import { integratedFeePlan } from '../platform-fee/integrated.ts';
import { ENGINE_VERSION } from '../platform/index.ts';
import type { AuthorityAdapter } from './adapters.ts';
import { passkeyAnchor } from './adapters.ts';
import { automationWalletGraph, scopeHash, type StepBinding } from './authority.ts';
import { AUTOMATION_WALLET, automationWalletWorkflow, boughtOf, chainIdOf, encodeCall, FEE_SWAP_GAS_USUAL, feeAsset, feeOfCalls, isSolana, maxFeeOf, minimumOfCalls, sameCalls, spentOf, SUPPLY_GAS, SWAP_GAS, SWAP_GAS_USUAL, walletKey, withMargin, type AutomationWalletScope } from './automation-wallet.ts';
import { askRoute } from './automation-wallet-jupiter.ts';
import { prepareSolanaReturn, readSolanaReturn, solanaHoldings, usualSolanaFee } from './automation-wallet-solana-funds.ts';
import { simulatesTogether } from './automation-wallet-driver.ts';
import { isSolanaCall, keptBack, SOLANA_CHAIN } from './automation-wallet-solana.ts';
import { feeProblem } from './automation-wallet-fee.ts';
import { bestQuote, type SwapFee } from './automation-wallet-swap.ts';
import { canonicalJson, domainDigest } from './canonical.ts';
import { buildManifest, manifestHash, type DelegatedAuthorizationManifest, type LimitsInput } from './manifest.ts';
import type { GrantRecord } from './pg-store.ts';
import type { DelegationServiceDeps } from './service.ts';
import { assetKey, requirementOf, type WorkflowRequirement } from './steps.ts';
import type { AutomationWalletFundsView, AutomationWalletPreviewView, CreatedView, GrantView, ManifestView, UnsignedReturnView } from './views.ts';
import type { Owner } from './pg-store.ts';

const D = erc7710;
const strict = { additionalProperties: false } as const;
const Decimal = Type.String({ pattern: '^(0|[1-9][0-9]{0,29})(\\.[0-9]{1,18})?$', maxLength: 48 });
const Period = Type.Union([Type.Literal('DAY'), Type.Literal('WEEK'), Type.Literal('MONTH')]);
/** Every limit is the owner's to write. None has a default, and none is optional except how often. */
export const AutomationWalletSourceSchema = Type.Object({ version: Type.Literal(1), automation: Type.Unknown(), terms: Type.Object({ budget: Type.Object({ amount: Decimal, period: Period }, strict),
  maxExecutionsPerPeriod: Type.Union([Type.Object({ count: Type.Integer({ minimum: 1, maximum: 1000 }), period: Period }, strict), Type.Null()]), /** In ETH, or in SOL on Solana, for one execution. */ maxNetworkFee: Decimal, /** Swaps, and only them: the least of what is bought that one run may bring. */ minimumReceived: Type.Optional(Decimal),
  expiresAt: Type.String({ maxLength: 40, pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?Z$' }) }, strict) }, strict);
export type AutomationWalletSource = Static<typeof AutomationWalletSourceSchema>;
const source = compileSchema<AutomationWalletSource>(AutomationWalletSourceSchema);

const refuse = (code: string): never => { throw new Error(code); };
const codeOf = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : fallback;
const ownerKey = (o: Owner) => `${o.namespace}:${o.address}`;
const MAX_EXPIRY_MS = 366 * 86_400_000, ADDRESS = { eip155: /^0x[0-9a-f]{40}$/, solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ };
const display = (amount: bigint, decimals: number) => formatScaled(amount * 10n ** BigInt(AMOUNT_SCALE - decimals), AMOUNT_SCALE);
const units = (value: string, decimals: number, code: string): bigint => { const v = parseScaled(value, decimals); return v === null || v <= 0n ? refuse(code) : v; };
type Read = { readonly v: ValidatedInput; readonly binding: Binding; readonly requirement: WorkflowRequirement; readonly expiresAt: Date; readonly limits: LimitsInput; readonly scope: AutomationWalletScope;
  readonly amount: bigint; readonly recipient: string; readonly asset: string; readonly chain: string };
export type AutomationWalletServiceDeps = DelegationServiceDeps & { readonly adapter: AuthorityAdapter | null; readonly grantView: (g: GrantRecord) => GrantView;
  readonly manifestView: (m: DelegatedAuthorizationManifest, requirement: WorkflowRequirement | null) => ManifestView; readonly networkLabel: (chain: string) => string };

/** A swap that would carry the FloFi fee and cannot run here: what the fee would be is shown, and nothing is created. */
class AutomaticSwapUnavailable extends Error {
  readonly estimate: NonNullable<AutomationWalletPreviewView['estimate']>;
  constructor(estimate: NonNullable<AutomationWalletPreviewView['estimate']>) { super('AUTOMATION_WALLET_SWAPS_OFF'); this.estimate = estimate; }
}

export function createAutomationWalletService(deps: AutomationWalletServiceDeps) {
  const { store, config } = deps;
  const adapter = () => deps.adapter ?? refuse('AUTOMATION_WALLETS_OFF');

  /** What the owner sent, as the one automation and the one permission it asks for. Refuses with the reason a person can act on. */
  async function read(owner: Owner, raw: unknown): Promise<Read> {
    if (!config.wallets?.open) refuse('AUTOMATION_WALLETS_OFF');
    if (!source.check(raw)) return refuse('DELEGATION_INPUT_INVALID');
    const now = deps.now(), { terms } = raw, until = Date.parse(terms.expiresAt), checked = validateAutomationInput(raw.automation, now.getTime());
    if (!checked.ok) return refuse(checked.code);
    if (Number.isNaN(until) || until <= now.getTime() || until - now.getTime() > MAX_EXPIRY_MS) refuse('DELEGATION_EXPIRY_INVALID');
    if (checked.value.expiresAt && until > checked.value.expiresAt.getTime()) refuse('DELEGATION_EXPIRY_INVALID');
    const v = checked.value, action = v.action, expiresAt = new Date(until);
    // A watch and an alert move nothing. A Guardian prepares from a position as it is, and an expression is asked again when its owner opens it: both need the owner there.
    if (v.kind === 'DAILY_WATCH' || !action || v.definition.guardian || v.definition.expression) return refuse('DELEGATION_NOT_APPLICABLE');
    if (action.kind === 'SAVED_WORKFLOW') return refuse('DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED');
    // Bitcoin is another network's coin: what buys or sells it is a bridge, never a swap of this wallet.
    if (action.kind === 'ROUTE' && action.asset === 'BTC') return refuse('AUTOMATION_WALLET_ACTION_UNSUPPORTED');
    const routed = action.kind === 'ROUTE' ? routeStrategy(action) : null;
    if (routed && !routed.ok) return refuse(routed.code);
    const strategy = action.kind === 'SUPPLY' ? supplyStrategy(action, owner.address) : action.kind === 'ROUTE' ? routed!.strategy : action.strategy;
    if (!await prepareBoundCatalog(strategy)) refuse('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
    const bound = bindStrategy(strategy);
    if (!bound.ok) return refuse(bound.code);
    const limit = bindingViolation(v.definition.limits, bindingSpend(bound.binding.strategy), planSlippage(bound.binding.strategy));
    if (limit) refuse(limit);
    if (v.definition.condition && !deps.observable?.(v.definition.condition.asset)) refuse('PRICE_ASSET_NOT_OBSERVABLE');
    const workflow = composeWorkflowBound(bound.binding.strategy, bound.binding.workflowHash);
    if (!workflow.ok) return refuse(workflow.code);
    const composed = requirementOf(workflow);
    if (!composed.ok) return refuse(composed.code);
    // The wallet that owns the automation is the one what is bought or deposited comes back to, so it has to be of the network it runs on.
    const requirement = composed.value, [first] = requirement.steps, output = first?.action === 'swap' ? first.outputs[0] : undefined;
    // The same decision as a manual swap: the canonical fee of what is sold, taken from it, or none while FloFi collects none.
    const plan = output ? integratedFeePlan(process.env, workflow.steps[0]!.workflow, { supported: true, now: now.getTime() }) : null, collected = plan?.kind === 'COLLECT' ? plan : null, sold = first?.inputs[0];
    if (first?.namespace === 'solana' && !config.wallets!.chains.includes(SOLANA_CHAIN)) refuse('AUTOMATION_WALLET_EVM_ONLY');
    if (first && first.namespace !== owner.namespace) refuse('AUTOMATION_WALLET_OWNER_NETWORK');
    if (terms.minimumReceived !== undefined && !output) refuse('DELEGATION_INPUT_INVALID');
    const minimum = output ? terms.minimumReceived === undefined ? null : units(terms.minimumReceived, output.decimals, 'MANIFEST_MINIMUM_REQUIRED').toString() : null,
      charged: SwapFee | null = collected?.namespace === 'eip155' ? { policyId: collected.policyId, treasury: collected.treasury.toLowerCase(), amount: collected.line.fee } : null;
    if (collected && sold && !(config.wallets!.swaps && charged)) {
      // Said only of a swap this deployment could otherwise run: the network, the pair and the slippage are the ones that would be asked for.
      const could = automationWalletWorkflow(requirement, owner.address, { ...config.wallets!, swaps: true }, minimum ?? '1', charged);
      if (could.ok) throw new AutomaticSwapUnavailable({ symbol: sold.symbol, fee: display(BigInt(collected.line.fee), sold.decimals), net: display(BigInt(collected.net), sold.decimals) });
    }
    const capability = automationWalletWorkflow(requirement, owner.address, config.wallets!, minimum, charged);
    if (!capability.ok) return refuse(capability.code);
    // The fee is of exactly what this step sells, or nothing is set up. One that FloFi would owe and cannot take is not left out in silence.
    if (plan?.kind === 'NOT_COLLECTED' || collected && (!sold || collected.treatment !== 'DEDUCTED' || collected.line.chainId !== sold.chain || collected.line.address.toLowerCase() !== sold.address.toLowerCase() || collected.line.decimals !== sold.decimals
      || collected.debit !== sold.amount.toString())) refuse('AUTOMATION_WALLET_SWAPS_OFF');
    if (endsBeforeFirstRun(v.definition.schedule, expiresAt, now.getTime())) refuse('AUTOMATION_EXPIRES_BEFORE_FIRST_RUN');
    const step = requirement.steps[0]!, input = step.inputs[0]!, { need } = capability, fee = units(terms.maxNetworkFee, feeAsset(step.chain).decimals, 'MANIFEST_NETWORK_FEE_REQUIRED');
    const scope: AutomationWalletScope = { mechanism: AUTOMATION_WALLET, kind: 'AUTOMATION_WALLET', chain: step.chain, workflowHash: requirement.workflowHash, calls: need.calls, maxNetworkFee: fee.toString(),
      validFrom: now.toISOString(), expiresAt: expiresAt.toISOString() };
    // One run moves exactly this amount, so that is also the most one run may move.
    const limits: LimitsInput = { assets: [{ asset: assetKey(input), maxPerExecution: need.amount.toString(), budgets: [{ period: terms.budget.period, amount: units(terms.budget.amount, input.decimals, 'MANIFEST_BUDGET_INVALID').toString() }] }],
      maxExecutionsPerPeriod: terms.maxExecutionsPerPeriod, cooldownSeconds: 0, maxSlippageBps: step.slippageBps ?? 0, maxNetworkFee: fee.toString() };
    return { v, binding: { ...bound.binding, engineVersion: ENGINE_VERSION }, requirement, expiresAt, limits, scope, amount: need.amount, recipient: need.recipient, asset: need.asset, chain: step.chain };
  }
  const manifestOf = (owner: Owner, r: Read, bindings: readonly StepBinding[], authorizationId: string): DelegatedAuthorizationManifest => { const now = deps.now(); return buildManifest({ owner: ownerKey(owner), authorizationId, revision: 1, now, validFrom: now,
    expiresAt: r.expiresAt, timezone: r.v.timezone, engineVersion: ENGINE_VERSION, requirement: r.requirement, bindings, limits: r.limits }); };
  /** The limits agree with the automation, checked before a wallet, a policy or a signature exists. */
  function dry(owner: Owner, r: Read): DelegatedAuthorizationManifest {
    const capability = automationWalletWorkflow(r.requirement, owner.address, config.wallets!, minimumOfCalls(r.scope.calls), feeOfCalls(r.scope.calls));
    if (!capability.ok) return refuse(capability.code);
    return manifestOf(owner, r, [{ stepIndex: 0, credentialId: 'preview', grantId: 'preview', mechanism: AUTOMATION_WALLET, chain: r.chain, walletAddress: owner.address, grantCommitment: '0x' + '0'.repeat(64), need: capability.need }], 'dau_preview' + 'a'.repeat(15));
  }
  async function owned(owner: Owner, grantId: string): Promise<{ readonly grant: GrantRecord; readonly scope: AutomationWalletScope }> {
    const grant = await store.grant(owner, grantId) ?? refuse('CREDENTIAL_NOT_FOUND');
    return grant.scope.mechanism === AUTOMATION_WALLET ? { grant, scope: grant.scope } : refuse('CREDENTIAL_MECHANISM_MISMATCH');
  }
  async function recoverable(owner: Owner, grantId: string) {
    const record = await owned(owner, grantId);
    if (!await store.currentWalletGrant(record.grant)) refuse('AUTOMATION_WALLET_IN_USE');
    // A balance read on another cluster is not this wallet's.
    if (isSolana(record.grant.chain)) { await verifySolanaCluster(reader(record.grant.chain).rpc, JUPITER_SOLANA_MAINNET.genesisHash); return record; }
    if (BigInt(String(await reader(record.grant.chain).rpc('eth_chainId', []))) !== BigInt(chainIdOf(record.grant.chain))) refuse('WRONG_PROVIDER_CHAIN');
    return record;
  }
  const tokenOf = (scope: AutomationWalletScope) => spentOf(scope) ?? refuse('AUTOMATION_WALLET_ASSET_UNSUPPORTED');
  const reader = (chain: string) => deps.transport(chain, 'read') ?? refuse('DELEGATION_CHAIN_UNAVAILABLE');
  /** What the executor would set aside for one run now: the gas its calls usually take, with the executor's own margins, and what posting them costs on Base. It helps a person choose a ceiling and decides nothing. */
  async function feeNow(chain: string, calls: AutomationWalletScope['calls'], bid: bigint | null): Promise<string | null> {
    try {
      const [call] = calls;
      // What a swap bids comes with its route. Without one there is no figure of now, and a low one would be signed as a limit that stops every run.
      if (isSolana(chain)) return call && isSolanaCall(call) && (call.kind !== 'JUPITER_SWAP' || bid !== null) ? display(usualSolanaFee(call, bid ?? 0n), 9) : null;
      const t = reader(chain), swapGas = calls.length > 1 && calls.some(c => c.kind === 'UNISWAP_V3_SWAP') && !await simulatesTogether(t) ? SWAP_GAS : withMargin(feeOfCalls(calls) ? FEE_SWAP_GAS_USUAL : SWAP_GAS_USUAL), [price, tip] = (await Promise.all([t.rpc('eth_gasPrice', []), t.rpc('eth_maxPriorityFeePerGas', [])])).map(v => BigInt(String(v))), gas = calls.reduce((n, c) => n + (c.kind === 'AAVE_V3_SUPPLY' ? SUPPLY_GAS : c.kind === 'UNISWAP_V3_SWAP' ? swapGas : withMargin(65_000n)), 0n);
      const posting = chain === 'eip155:8453' ? BigInt(String(await t.rpc('eth_call', [{ to: '0x420000000000000000000000000000000000000f', data: D.selectorOf('getL1FeeUpperBound(uint256)') + (feeOfCalls(calls) ? 1_024 : 256).toString(16).padStart(64, '0') }, 'latest']))) * 2n * BigInt(calls.length) : 0n;
      return display(gas * maxFeeOf(price!, tip!) + posting, 18);
    } catch { return null; }
  }
  /** About what one swap would bring now, for its owner to choose a minimum from. It is shown and never used: each run asks for its own quote. */
  async function boughtNow(r: Read): Promise<{ readonly now: string | null; readonly most?: string; /** What its route bids for a compute unit. */ readonly bid?: bigint }> {
    const bought = boughtOf(r.scope), call = r.scope.calls.at(-1)!;
    if (!bought) return { now: null };
    try {
      if (call.kind === 'JUPITER_SWAP') {
        // The highest minimum a run could meet at this price is what its slippage leaves of it (`askRoute`).
        // Asked for nobody: Jupiter is told whose wallet it is only by a run its owner authorized.
        const route = deps.jupiter ? await askRoute(deps.jupiter, { ...call, minimum: '1', recipient: UNIVERSAL_QUOTE_SUBJECTS.SOLANA }, UNIVERSAL_QUOTE_SUBJECTS.SOLANA, deps.now()) : null;
        return route ? { bid: route.price, now: display(route.quoted, bought.decimals), most: display(route.quoted * BigInt(10_000 - call.slippageBps) / 10_000n, bought.decimals) } : { now: null };
      }
      const quote = call.kind === 'UNISWAP_V3_SWAP' ? await bestQuote(reader(r.chain).rpc, r.chain, call) : null;
      return { now: quote && display(quote.out, bought.decimals) };
    } catch { return { now: null }; }
  }
  const balance = async (chain: string, token: string, who: string) => BigInt(String(await reader(chain).rpc('eth_call', [{ to: token, data: D.selectorOf('balanceOf(address)') + who.slice(2).padStart(64, '0') }, 'latest'])).slice(0, 66));

  // Check again when a pending enrollment or passkey challenge crosses a rollout.
  // Recovery, balance and revocation deliberately do not use this guard.
  function requireEnabled(scope: AutomationWalletScope) {
    if (!config.wallets?.open) return refuse('AUTOMATION_WALLETS_OFF');
    if (!config.wallets.chains.includes(scope.chain)) refuse(isSolana(scope.chain) ? 'AUTOMATION_WALLET_EVM_ONLY' : 'AUTOMATION_WALLET_CHAIN_OFF');
    if (!config.wallets.swaps && minimumOfCalls(scope.calls) !== null) refuse('AUTOMATION_WALLET_SWAPS_OFF');
    const changed = feeProblem(scope, deps.now());
    if (changed) refuse(changed);
  }

  return {
    requireEnabled,
    async requireAccount(owner: Owner, grantId: string) {
      const record = await owned(owner, grantId);
      if (!deps.accountId || record.grant.enrollment.accountId !== deps.accountId) refuse('AUTOMATION_WALLET_FLOFI_ACCOUNT_REQUIRED');
      return record;
    },
    /** Null where automatic mode can be chosen on this deployment; otherwise why not. */
    async unavailable(): Promise<string | null> { return !config.wallets?.open || !deps.adapter ? 'AUTOMATION_WALLETS_OFF' : await store.walletSchemaReady() ? null : 'AUTOMATION_WALLET_SCHEMA_REQUIRED'; },

    async preview(owner: Owner, raw: unknown): Promise<AutomationWalletPreviewView> {
      try {
        const r = await read(owner, raw), manifest = dry(owner, r), token = tokenOf(r.scope), bought = boughtOf(r.scope), { bid, ...brings } = await boughtNow(r), networkFeeNow = await feeNow(r.chain, r.scope.calls, bid ?? null);
        return { ok: true, problem: null, networkFeeNow, automation: { workflowHash: r.requirement.workflowHash, chain: r.chain, network: deps.networkLabel(r.chain), symbol: token.symbol, amount: display(r.amount, token.decimals), recipient: r.recipient,
          credited: r.recipient === owner.address, feeSymbol: feeAsset(r.chain).symbol, ...bought ? { bought: { symbol: bought.symbol, ...brings } } : {}, manifest: deps.manifestView(manifest, r.requirement) } };
      } catch (cause) {
        if (cause instanceof AutomaticSwapUnavailable) return { ok: false, problem: cause.message, automation: null, estimate: cause.estimate };
        return { ok: false, problem: codeOf(cause, 'DELEGATION_INPUT_INVALID'), automation: null };
      }
    },

    async prepare(owner: Owner, input: unknown): Promise<GrantView> {
      const given = input as { source?: unknown; walletAddress?: unknown; accessToken?: unknown; passkeyId?: unknown } | null, wallet = typeof given?.walletAddress === 'string' ? walletKey(owner.namespace === 'solana' ? SOLANA_CHAIN : '', given.walletAddress) : '';
      if (!ADDRESS[owner.namespace].test(wallet) || typeof given?.passkeyId !== 'string') return refuse('DELEGATION_INPUT_INVALID');
      const passkeyId = given.passkeyId;
      const r = await read(owner, given!.source), now = deps.now();
      dry(owner, r);
      const why = await this.unavailable();
      if (why) refuse(why);
      // The wallet FloFi's key can use is never the one that holds everything else, and it never pays itself.
      if (wallet === owner.address) refuse('AUTOMATION_WALLET_SEPARATE_REQUIRED');
      if (wallet === r.recipient) refuse('AUTOMATION_WALLET_PAYS_ITSELF');
      const passkey = await store.passkey(owner, passkeyId);
      if (!passkey || passkey.revokedAt) return refuse('PASSKEY_REQUIRED');
      const transport = reader(r.chain), grantId = deps.newId('grt');
      const reserved = isSolana(r.chain) ? null : await store.sessionNextNonce(r.chain, wallet), scope: AutomationWalletScope = isSolana(r.chain) ? { ...r.scope, wallet } : r.scope;
      if (reserved !== null && reserved > BigInt(String(await transport.rpc('eth_getTransactionCount', [wallet, 'latest'])))) refuse('AUTOMATION_WALLET_NONCE_PENDING');
      const anchor = passkeyAnchor({ owner: ownerKey(owner), grantId, chain: r.chain, walletAddress: wallet, passkeyId: passkey.passkeyId, publicKeySpki: passkey.publicKeySpki });
      const enrollment = await adapter().prepareEnrollment({ accessToken: given?.accessToken, grantId, walletAddress: wallet, chain: r.chain, scope, sessionAddress: wallet, anchor, owner: owner.address }, transport);
      // Keep interrupted setup recoverable until Privy confirms this wallet has no signers.
      for (const old of await store.grants(owner)) if (old.mechanism === AUTOMATION_WALLET && old.walletAddress === wallet && old.state === 'PENDING_SIGNATURE')
        await store.settleEnrollment(owner, old.grantId, old.version, { ok: false, code: 'ENROLLMENT_REPLACED' }, now);
      const credential = await store.credential(owner, { namespace: owner.namespace, address: wallet }, 'Automation wallet', () => deps.newId('crd'), now);
      const grant = await store.insertGrant(owner, { accountId: deps.accountId ?? null, grantId, credentialId: credential.credentialId, chain: r.chain, mechanism: AUTOMATION_WALLET, scope, scopeHash: scopeHash(scope), passkeyId: passkey.passkeyId,
        // The wallet's id and the grant's: a wallet serves one grant after another, never two at once (`credential_grants_automation_wallet`).
        sessionKeyRef: `privy-wallet:${String(enrollment.walletId)}.${grantId}`, sessionAddress: wallet, enrollment, expiresAt: r.expiresAt }, now);
      deps.log('delegation.automation_wallet_prepared', { grant: grantId, chain: r.chain });
      return deps.grantView(grant);
    },

    async complete(owner: Owner, grantId: string, response: unknown): Promise<GrantView> {
      if (!config.wallets?.open) refuse('AUTOMATION_WALLETS_OFF');
      const { grant, scope } = await this.requireAccount(owner, grantId);
      // The same answer asked for twice: a reply that was lost is not a second enrollment.
      if (grant.state === 'ACTIVE') return deps.grantView(grant);
      if (grant.state !== 'PENDING_SIGNATURE') refuse(`CREDENTIAL_${grant.state}`);
      requireEnabled(scope);
      const verified = await adapter().verifyEnrollment(grant, response, reader(grant.chain));
      if (!verified.ok && verified.retryable) refuse(verified.code);
      const settled = await store.settleEnrollment(owner, grantId, grant.version, verified, deps.now());
      if (!verified.ok) refuse(verified.code);
      deps.log('delegation.automation_wallet_enrolled', { grant: grantId });
      return deps.grantView(settled);
    },

    async create(owner: Owner, input: unknown): Promise<CreatedView> {
      const given = input as { source?: unknown; grantId?: unknown; proposalId?: unknown } | null;
      if (typeof given?.grantId !== 'string') return refuse('DELEGATION_INPUT_INVALID');
      const r = await read(owner, given.source), { grant, scope } = await this.requireAccount(owner, given.grantId), now = deps.now(), authorizationId = deps.newId('dau');
      const graph = automationWalletGraph(r.requirement, grant, owner.address, config.wallets!, now.getTime());
      if (!graph.ok) return refuse(graph.failures[0]!.code);
      if (canonicalJson(feeOfCalls(scope.calls)) !== canonicalJson(feeOfCalls(r.scope.calls))) refuse('PLATFORM_FEE_CHANGED');
      // What the wallet signed is what is authorized here: its calls, with the FloFi fee in them, its fee ceiling and its last day are not rewritten afterwards.
      if (scope.maxNetworkFee !== r.scope.maxNetworkFee || scope.expiresAt !== r.scope.expiresAt || !sameCalls(scope.calls, r.scope.calls)) refuse('AUTHORIZATION_WORKFLOW_MISMATCH');
      const ruleId = deps.newId('aut'), schedule = r.v.definition.schedule, proposalId = given.proposalId;
      if (proposalId !== undefined && (typeof proposalId !== 'string' || !/^[a-zA-Z0-9._:-]{1,256}$/.test(proposalId))) return refuse('DELEGATION_INPUT_INVALID');
      const manifest = { ...manifestOf(owner, r, graph.bindings, authorizationId), automation: { ruleId, kind: r.v.kind, definition: r.v.definition } };
      const rule = await deps.automations.createRule({ ruleId, ...proposalId ? { proposal: { id: proposalId, digest: domainDigest('flofi.automatic-proposal.v1', { source: given.source, grantId: given.grantId }) } } : {}, owner, name: r.v.name, kind: r.v.kind, definition: r.v.definition, binding: r.binding, timezone: r.v.timezone, expiresAt: r.expiresAt,
        nextEvaluationAt: schedule ? new Date(nextSlotAfter(schedule, now.getTime()).at) : now, scheduleCursor: schedule ? now : null, delegated: { authorizationId } }, now, 25, async (tx, created) => {
        if (!await store.claimWalletGrant(tx, owner, grant.grantId)) refuse('AUTOMATION_WALLET_IN_USE');
        await store.createAuthorization(tx, owner, { authorizationId, ruleId: created.ruleId, strategy: r.binding.strategy, manifest, manifestHash: manifestHash(manifest) }, now);
      });
      if (rule.authorizationId !== authorizationId) refuse('AUTOMATION_WALLET_IN_USE');
      deps.log('delegation.automation_created', { rule: rule.ruleId, authorization: authorizationId, steps: 1 });
      return { ruleId: rule.ruleId, authorizationId, manifest: deps.manifestView(manifest, r.requirement) };
    },

    async resume(owner: Owner, authorizationId: string, version: number) {
      if (!config.wallets?.open) refuse('AUTOMATION_WALLETS_OFF');
      const now = deps.now(), a = await store.authorization(owner, authorizationId);
      if (!a?.ruleId || a.state !== 'ACTIVE' || !a.activeRevision) return refuse('DELEGATED_AUTHORIZATION_REQUIRED');
      const rev = await store.revision(authorizationId, a.activeRevision), credential = rev?.manifest.credentials[0];
      if (!rev?.passkeyId || credential?.mechanism !== AUTOMATION_WALLET) return refuse('DELEGATED_AUTHORIZATION_REQUIRED');
      const { grant, scope } = await this.requireAccount(owner, credential.grantId), rule = await deps.automations.getRule(owner, a.ruleId);
      if (!rule || rule.authorizationId !== authorizationId || rule.state !== 'PAUSED' || grant.state !== 'ACTIVE' || grant.expiresAt <= now) return refuse('DELEGATED_AUTHORIZATION_REQUIRED');
      // Its authorization is good and this deployment does not serve it now: every due date would only be stopped.
      requireEnabled(scope);
      const passkey = await store.passkey(owner, rev.passkeyId);
      if (!passkey || passkey.revokedAt) return refuse('PASSKEY_REVOKED');
      const schedule = rule.definition.schedule, cursor = Math.max(now.getTime(), rule.scheduleCursor?.getTime() ?? 0);
      await deps.automations.setState(owner, a.ruleId, version, 'ACTIVE', now, schedule
        ? { nextEvaluationAt: new Date(nextSlotAfter(schedule, cursor).at), scheduleCursor: new Date(cursor) }
        : { nextEvaluationAt: now, scheduleCursor: null });
      return { ruleId: a.ruleId };
    },

    /** From this answer on FloFi signs nothing with the wallet. The key itself leaves it in the owner's browser (`credentialRevocationComplete` reads that back). */
    async revoke(owner: Owner, authorizationId: string): Promise<GrantView | null> {
      const a = await store.authorization(owner, authorizationId) ?? refuse('AUTHORIZATION_NOT_FOUND'), revision = await store.revision(authorizationId, a.activeRevision ?? a.latestRevision), credential = revision?.manifest.credentials[0];
      if (credential?.mechanism !== AUTOMATION_WALLET) return refuse('CREDENTIAL_MECHANISM_MISMATCH');
      await store.revoke(owner, authorizationId, 'OWNER_REVOKED', deps.now());
      deps.log('delegation.authorization_revoked', { authorization: authorizationId });
      const { grant } = await owned(owner, credential.grantId);
      if (!await store.currentWalletGrant(grant)) return refuse('AUTOMATION_WALLET_IN_USE');
      return deps.grantView(['ACTIVE', 'UNCERTAIN', 'EXPIRED'].includes(grant.state) ? await store.requestRevocation(owner, grant.grantId, await adapter().prepareRevocation(grant, reader(grant.chain)), deps.now()) : grant);
    },

    async funds(owner: Owner, grantId: string): Promise<AutomationWalletFundsView> {
      const { grant, scope } = await recoverable(owner, grantId), token = tokenOf(scope), fee = feeAsset(grant.chain), one = BigInt(token.amount), [call] = scope.calls, kept = call && isSolanaCall(call) ? keptBack(call) : 0n, most = BigInt(scope.maxNetworkFee);
      const [held, coin] = isSolana(grant.chain) ? await solanaHoldings(reader(grant.chain).rpc, grant.walletAddress, token.native ? null : token.address)
        : await Promise.all([token.native ? 0n : balance(grant.chain, token.address, grant.walletAddress), reader(grant.chain).rpc('eth_getBalance', [grant.walletAddress, 'latest']).then(v => BigInt(String(v)))]);
      // One balance for both: each run then takes its amount and may take its fee.
      const runs = token.native ? (coin > kept ? coin - kept : 0n) / (one + most) : held / one;
      return { grantId, wallet: grant.walletAddress, chain: grant.chain, network: deps.networkLabel(grant.chain), symbol: token.symbol, token: display(token.native ? coin : held, token.decimals), native: display(coin, fee.decimals), perExecution: display(one, token.decimals),
        maxNetworkFee: display(most, fee.decimals), ...kept ? { keep: display(most + kept, fee.decimals) } : {}, executionsFunded: Number(runs > 1_000_000n ? 1_000_000n : runs), feeFunded: token.native || coin >= most + kept, feeSymbol: fee.symbol, single: token.native };
    },

    /** The whole balance of one asset, back to the wallet that owns the automation. The owner signs it in Privy's own screen. */
    async returnPrepare(owner: Owner, grantId: string, asset: unknown): Promise<UnsignedReturnView> {
      const { grant, scope } = await recoverable(owner, grantId), token = tokenOf(scope), t = reader(grant.chain), wallet = grant.walletAddress;
      if (asset !== 'TOKEN' && asset !== 'NATIVE' || asset === 'TOKEN' && token.native) return refuse('DELEGATION_INPUT_INVALID');
      if (isSolana(grant.chain)) { const back = await prepareSolanaReturn(t.rpc, wallet, owner.address, scope, asset), nothing = { to: owner.address, data: '0x', value: '0', chainId: 0, nonce: '0', gas: '0', maxFeePerGas: '0', maxPriorityFeePerGas: '0' }; return { grantId, wallet, ...nothing, symbol: asset === 'TOKEN' ? token.symbol : 'SOL', amount: display(back.amount, asset === 'TOKEN' ? token.decimals : 9), recipient: owner.address, solana: back.transaction }; }
      const [latest, pending, native, price, tip] = (await Promise.all([t.rpc('eth_getTransactionCount', [wallet, 'latest']), t.rpc('eth_getTransactionCount', [wallet, 'pending']), t.rpc('eth_getBalance', [wallet, 'latest']), t.rpc('eth_gasPrice', []),
        t.rpc('eth_maxPriorityFeePerGas', [])])).map(v => BigInt(String(v)));
      // Only replace bytes recorded for this grant, never a different pending owner transaction.
      const submissions = await store.openSubmissions(owner, grantId);
      const stuck = submissions.flatMap(s => s.txs as { nonce: string; raw: string }[]).find(tx => BigInt(tx.nonce) === latest);
      if (pending !== latest && !stuck) refuse('AUTOMATION_WALLET_NONCE_PENDING');
      const prior = stuck && D.decodeSignedEip1559(stuck.raw).tx;
      const bump = (current: bigint, previous?: bigint) => previous !== undefined && previous * 5n / 4n >= current ? previous * 5n / 4n + 1n : current;
      const priority = bump(tip!, prior?.maxPriorityFeePerGas);
      const maxFeePerGas = bump(price! * 2n + priority, prior?.maxFeePerGas), held = asset === 'TOKEN' ? await balance(grant.chain, token.address, wallet) : native!;
      if (held <= 0n) refuse('AUTOMATION_WALLET_EMPTY');
      const move = asset === 'TOKEN' ? { to: token.address, data: encodeCall({ kind: 'ERC20_TRANSFER', token: token.address, recipient: owner.address, amount: held.toString() }).data, value: 0n } : { to: owner.address, data: '0x', value: 1n };
      const gas = BigInt(String(await t.rpc('eth_estimateGas', [{ from: wallet, to: move.to, value: `0x${move.value.toString(16)}`, data: move.data }]).catch(() => refuse('SIMULATION_REVERTED')))) * 3n / 2n;
      // What posting it costs on Base comes out of the same ETH, on top of the gas.
      const posting = grant.chain === 'eip155:8453' ? BigInt(String(await t.rpc('eth_call', [{ to: '0x420000000000000000000000000000000000000f', data: D.selectorOf('getL1FeeUpperBound(uint256)') + (256).toString(16).padStart(64, '0') }, 'latest']))) * 2n : 0n;
      const fee = gas * maxFeePerGas + posting, value = asset === 'NATIVE' ? native! - fee : 0n;
      if (asset === 'NATIVE' ? value <= 0n : native! < fee) refuse('AUTOMATION_WALLET_FEE_LOW');
      return { grantId, wallet, to: move.to, data: move.data, value: value.toString(), chainId: chainIdOf(grant.chain), nonce: latest!.toString(), gas: gas.toString(), maxFeePerGas: maxFeePerGas.toString(), maxPriorityFeePerGas: priority.toString(),
        symbol: asset === 'TOKEN' ? token.symbol : 'ETH', amount: asset === 'TOKEN' ? display(held, token.decimals) : display(value, 18), recipient: owner.address };
    },
    async returnSubmit(owner: Owner, grantId: string, raw: unknown): Promise<{ readonly hash: string }> {
      const { grant, scope } = await recoverable(owner, grantId), token = tokenOf(scope);
      if (isSolana(grant.chain)) {
        const signed = readSolanaReturn(raw, grant.walletAddress, owner.address, scope) ?? refuse('AUTOMATION_WALLET_RETURN_MISMATCH'), t = deps.transport(grant.chain, 'automation-wallet-return') ?? refuse('DELEGATION_CHAIN_UNAVAILABLE');
        try { if (await t.rpc('sendTransaction', [signed.raw, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]) !== signed.signature) refuse('SUBMISSION_BROADCAST_FAILED'); } catch (cause) { throw new Error('SUBMISSION_BROADCAST_FAILED', { cause }); }
        deps.log('delegation.automation_wallet_returned', { grant: grantId });
        return { hash: signed.signature };
      }
      if (typeof raw !== 'string' || !/^0x02[0-9a-fA-F]{100,2000}$/.test(raw)) return refuse('DELEGATION_INPUT_INVALID');
      let signed: ReturnType<typeof D.decodeSignedEip1559>;
      try { signed = D.decodeSignedEip1559(raw); } catch { return refuse('AUTOMATION_WALLET_SIGNATURE_MISMATCH'); }
      const { tx } = signed, home = owner.address.slice(2).padStart(64, '0');
      const back = !token.native && tx.to === token.address ? tx.value === 0n && tx.data.length === 138 && tx.data.startsWith(D.ERC20_TRANSFER_METHOD + home) : tx.to === owner.address && tx.data === '0x' && tx.value > 0n;
      if (signed.from !== grant.walletAddress || tx.chainId !== BigInt(chainIdOf(grant.chain)) || !back) refuse('AUTOMATION_WALLET_RETURN_MISMATCH');
      const t = deps.transport(grant.chain, 'automation-wallet-return') ?? refuse('DELEGATION_CHAIN_UNAVAILABLE');
      try { if (await t.rpc('eth_sendRawTransaction', [raw.toLowerCase()]) !== signed.hash) refuse('SUBMISSION_BROADCAST_FAILED'); }
      // The answer can be lost after the network took it. The bytes are the same, so asking again never pays twice.
      catch (cause) { if ((await t.rpc('eth_getTransactionByHash', [signed.hash]).catch(() => null) as { hash?: string } | null)?.hash !== signed.hash) throw new Error('SUBMISSION_BROADCAST_FAILED', { cause }); }
      deps.log('delegation.automation_wallet_returned', { grant: grantId });
      return { hash: signed.hash };
    },
  };
}
export type AutomationWalletService = ReturnType<typeof createAutomationWalletService>;
