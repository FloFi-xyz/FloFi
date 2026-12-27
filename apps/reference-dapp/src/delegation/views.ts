// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-002: what the browser receives about delegated execution — plain data, safe for the client bundle. No view carries key
 * material, a session-key reference, an owner signature beyond what the owner just produced, or another owner's data. Amounts are decimal
 * strings in token units (converted with the registry's decimals); native units stay inside the server.
 */
export type PasskeyView = { readonly passkeyId: string; readonly label: string; readonly credentialId: string; readonly createdAt: string; readonly lastUsedAt: string | null;
  readonly revoked: boolean };
export type GrantScopeView = { readonly kind: 'EVM'; readonly router: string; readonly pairs: readonly { readonly input: string; readonly output: string; readonly perCallCap: string }[];
  /** BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: the Aave market the grant may Supply to / Borrow from, per asset and per call. */
  readonly aave?: { readonly pool: string; readonly supply: readonly { readonly asset: string; readonly perCallCap: string }[]; readonly borrow: readonly { readonly asset: string; readonly perCallCap: string; readonly onChainCeiling: string }[] };
  readonly maxCalls: number } | { readonly kind: 'SOLANA'; readonly tokens: readonly { readonly symbol: string; readonly amount: string; readonly tokenAccount: string }[] }
  /** BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: a workflow grant — the exact calls of one run on one chain. */
  | { readonly kind: 'EVM_WORKFLOW'; readonly workflowRunId: string; readonly calls: number; readonly steps: readonly number[] }
  /** ADR-0012: an automation wallet, for one automation. `recipient`: the payee, or the wallet Aave credits. */
  | { readonly kind: 'AUTOMATION_WALLET'; readonly action: 'SEND' | 'DEPOSIT' | 'SWAP'; readonly symbol: string; readonly amount: string; readonly recipient: string; readonly maxNetworkFee: string; readonly feeSymbol: string;
      /** A swap: what it buys, and the least of it one run may bring. */ readonly bought?: { readonly symbol: string; readonly minimum: string } };
export type GrantView = { readonly grantId: string; readonly credentialId: string; readonly walletNamespace: 'eip155' | 'solana'; readonly walletAddress: string;
  readonly chain: string; readonly network: string; readonly mechanism: string; readonly state: string; readonly scope: GrantScopeView; readonly sessionAddress: string;
  readonly commitment: string | null; readonly passkeyId: string | null; readonly verifiedAt: string | null; readonly validFrom: string; readonly expiresAt: string; readonly callsUsed: number;
  readonly interrupted?: boolean; /** An interrupted setup whose permission Privy confirmed is not there. */ readonly absent?: boolean;
  /** Only while PENDING_SIGNATURE: what the wallet must sign to enroll. */
  readonly enrollment: Readonly<Record<string, unknown>> | null;
  /** Also returned for a pending signer removal. For REVOCATION_REQUESTED: what the wallet must sign/send to revoke on-chain. */
  readonly revocation: Readonly<Record<string, unknown>> | null;
  readonly onChain: readonly string[]; readonly application: readonly string[] };
export type CredentialView = { readonly credentialId: string; readonly walletNamespace: 'eip155' | 'solana'; readonly walletAddress: string; readonly label: string;
  readonly grants: readonly GrantView[] };
export type AmountView = { readonly asset: string; readonly symbol: string; readonly chain: string; readonly amount: string };
export type BudgetView = { readonly asset: string; readonly symbol: string; readonly chain: string; readonly maxPerExecution: string;
  readonly periods: readonly { readonly period: 'DAY' | 'WEEK' | 'MONTH'; readonly limit: string; readonly spent: string; readonly reserved: string; readonly remaining: string }[] };
export type ManifestStepView = { readonly stepIndex: number; readonly label: string; readonly chain: string; readonly network: string; readonly credentialId: string;
  readonly grantId: string; readonly walletAddress: string; readonly mechanism: string };
export type ManifestView = { readonly authorizationId: string; readonly revision: number; readonly manifestHash: string; readonly workflowHash: string; readonly chains: readonly string[];
  readonly networks: readonly string[]; readonly actions: readonly string[]; readonly steps: readonly ManifestStepView[];
  readonly assets: readonly { readonly asset: string; readonly symbol: string; readonly chain: string; readonly role: 'INPUT' | 'OUTPUT'; readonly maxPerExecution: string | null;
    readonly budgets: readonly { readonly period: string; readonly amount: string }[] }[];
  readonly recipients: readonly string[]; readonly maxExecutionsPerPeriod: { readonly count: number; readonly period: string } | null; readonly cooldownSeconds: number;
  readonly maxSlippageBps: number; readonly validFrom: string; readonly expiresAt: string; readonly enforcement: Readonly<Record<string, readonly string[]>>;
  readonly trigger?: Pick<import('../automations/views').RuleView, 'timezone' | 'schedule' | 'condition'>;
  readonly setupSignatures: number;
  /** BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: the account health factor every Borrow/Withdraw step must keep (null: no such step). */
  readonly minHealthFactor?: string | null;
  /** ADR-0012: the most one execution may cost in network fees, in `feeSymbol`. */ readonly maxNetworkFee?: string; readonly feeSymbol?: string;
  /** ADR-0012: the least one swap may bring. */ readonly minimumReceive?: { readonly symbol: string; readonly amount: string };
  /** The FloFi fee of one run, taken from what it spends, and what is left to swap. Absent: none. */ readonly platformFee?: { readonly symbol: string; readonly amount: string; readonly net: string } };
export type ExecutionStepView = { readonly step: number; readonly state: string; readonly chain: string; readonly network: string; readonly credentialId: string; readonly grantId: string;
  readonly mechanism: string; readonly grantCommitment: string; readonly submissions: readonly string[]; readonly spent: readonly AmountView[]; readonly received: readonly AmountView[];
  readonly code: string | null; readonly provenance: string | null; /** The FloFi fee inside `spent`, once its own transaction proved it. */ readonly platformFee?: AmountView & { readonly net: string } };
export type ExecutionView = { readonly executionId: string; readonly authorizationId: string; readonly revision: number; readonly ruleId: string | null; readonly occurrenceId: string | null;
  /** BUILD-CHAT-E2E-001: set instead of the rule and occurrence for a conversational workflow run's execution. */
  readonly workflowRunId: string | null;
  readonly state: string; readonly code: string | null; readonly attention: boolean; readonly currentStep: number; readonly stepCount: number; readonly createdAt: string;
  readonly updatedAt: string; readonly settledAt: string | null; readonly evidenceLevel: string | null; readonly steps: readonly ExecutionStepView[] };
export type AuthorizationView = { readonly authorizationId: string; readonly ruleId: string; readonly ruleName: string; readonly state: string; readonly latestRevision: number;
  readonly activeRevision: number | null; readonly manifest: ManifestView; readonly widening: readonly string[]; readonly signedAt: string | null; readonly revokedAt: string | null;
  readonly budget: readonly BudgetView[]; readonly executions: number; readonly lastExecution: ExecutionView | null;
  /** ADR-0012: its automation wallet, and the rule as it is now. Absent for what was authorized before. */
  readonly wallet?: { readonly grantId: string; readonly address: string; readonly state: string; readonly chain: string; readonly network: string };
  readonly rule?: { readonly state: string; readonly version: number; readonly nextEvaluationAt: string | null; readonly timezone: string } };
export type CapabilityRowView = { readonly action: string; readonly network: string; readonly protocol: string; readonly delegated: boolean; readonly mechanism: string | null;
  readonly reason: string | null };
export type DelegationOverviewView = {
  readonly availability: { readonly enabled: boolean; readonly mode: 'PRODUCTION' | 'MOCKED_HARNESS' | null; readonly executor: string | null; readonly enrollment: string | null;
    /** BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: public mainnets this deployment opted into delegated execution (CAIP-2). */
    readonly mainnetChains?: readonly string[];
    /** ADR-0012: null where automatic mode can be chosen, else why not; and the networks it covers. */ readonly automationWallet?: { readonly unavailable: string | null; readonly chains: readonly string[]; /** Whether swaps are turned on there. */ readonly swaps?: boolean } };
  readonly passkeys: readonly PasskeyView[]; readonly credentials: readonly CredentialView[]; readonly authorizations: readonly AuthorizationView[];
  readonly executions: readonly ExecutionView[]; readonly capabilities: readonly CapabilityRowView[];
};
export type PreviewStepView = { readonly index: number; readonly network: string; readonly chain: string; readonly label: string; readonly inputs: readonly AmountView[];
  readonly capability: { readonly delegated: boolean; readonly mechanism: string | null; readonly code: string | null };
  readonly binding: { readonly credentialId: string; readonly grantId: string; readonly walletAddress: string } | null; readonly failure: string | null };
export type RequiredEnrollmentView = { readonly stepIndex: number; readonly namespace: 'eip155' | 'solana'; readonly network: string; readonly mechanism: string | null;
  readonly reason: string };
export type PreviewView = { readonly ok: boolean; readonly workflowHash: string | null; readonly steps: readonly PreviewStepView[];
  readonly requiredEnrollments: readonly RequiredEnrollmentView[]; readonly manifest: ManifestView | null; readonly problem: string | null };
export type ReviewView = { readonly authorizationId: string; readonly revision: number; readonly challenge: string; readonly passkey: { readonly passkeyId: string;
  readonly credentialId: string; readonly rpId: string }; readonly manifest: ManifestView; readonly widening: readonly string[]; readonly envelopeDigest: string };
/** ADR-0012: whether an automation can run by itself, and what it would be allowed to do. */
export type AutomationWalletPreviewView = {
  /** What the FloFi fee would be, on a swap refused here. Never an authorization or evidence of collection. */
  readonly estimate?: { readonly symbol: string; readonly fee: string; readonly net: string };
  readonly ok: boolean; readonly problem: string | null; /** About what one run sets aside for network fees now, in the network's coin; null when it could not be read. */ readonly networkFeeNow?: string | null; readonly automation: { readonly workflowHash: string; readonly chain: string; readonly network: string; readonly symbol: string; readonly amount: string;
  readonly recipient: string; /** What is bought or deposited goes to the owner's own wallet; false: a payment to someone. */ readonly credited: boolean; readonly feeSymbol: string;
  /** A swap: what it buys, and about how much of it one run would bring now (null when no quote could be read). `most`: the highest minimum a run could meet at that price, where slippage counts against it (Solana). */ readonly bought?: { readonly symbol: string; readonly now: string | null; readonly most?: string }; readonly manifest: ManifestView } | null };
export type AutomationWalletFundsView = { readonly grantId: string; readonly wallet: string; readonly chain: string; readonly network: string; readonly symbol: string; readonly token: string; readonly native: string; readonly perExecution: string;
  readonly maxNetworkFee: string; /** On Solana: that ceiling and what the network wants an account to hold, which is not spent. */ readonly keep?: string; readonly executionsFunded: number; readonly feeFunded: boolean;
  /** What pays the fees; and whether it is also what is spent, so there is one balance and not two. */ readonly feeSymbol: string; readonly single: boolean };
/** A transaction the owner signs with the automation wallet to take one asset back. Amounts are native units; `amount` is what they read. */
export type UnsignedReturnView = { readonly grantId: string; readonly wallet: string; readonly to: string; readonly data: string; readonly value: string; readonly chainId: number; readonly nonce: string; readonly gas: string; readonly maxFeePerGas: string;
  readonly maxPriorityFeePerGas: string; readonly symbol: string; readonly amount: string; readonly recipient: string;
  /** Solana: the whole unsigned transaction, in base64. The fields above that belong to the other networks are then zero. */ readonly solana?: string };
export type CreatedView = { readonly ruleId: string; readonly authorizationId: string; readonly manifest: ManifestView };
export type PasskeyOptionsView = { readonly challenge: string; readonly rpId: string; readonly rpName: string; readonly userId: string; readonly userName: string;
  readonly excludeCredentials: readonly string[]; readonly timeoutMs: number };

/**
 * BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: what the owner reviews and signs for a run authorized by workflow grants — one EIP-712 workflow
 * grant per chain (eth_signTypedData_v4 on that chain), whose exact calls are listed for review. No passkey is involved.
 */
export type WalletWorkflowReviewView = {
  readonly authorizationId: string; readonly revision: number; readonly envelopeDigest: string; readonly manifest: ManifestView; readonly expiresAt: string;
  readonly walletSignatures: number;
  readonly grants: readonly { readonly grantId: string; readonly chain: string; readonly chainId: number; readonly network: string; readonly walletAddress: string;
    readonly executor: string; readonly typedData: unknown; readonly digest: string; readonly delegationHash: string; readonly validUntil: string; readonly state: string;
    /** Each exact call, structured for localized display (`label` is the English sentence for channels and logs). */
    readonly calls: readonly { readonly stepIndex: number; readonly kind: 'APPROVE' | 'SWAP' | 'SUPPLY' | 'BORROW'; readonly amount: string; readonly symbol: string;
      readonly minimum: string | null; readonly outputSymbol: string | null; readonly spender: 'UNISWAP_V3_ROUTER' | 'AAVE_V3_POOL' | null; readonly label: string }[] }[];
};
