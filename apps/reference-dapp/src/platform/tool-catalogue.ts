// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: every tool a model can call in FloFi, one row each, on every surface: what it is, what it may do, who confirms it and
 * what of its result may reach a model. A tool that is offered and has no row, or a row no surface offers, is a test failure (`tool-catalogue.test.ts`, and
 * the surfaces' own tests against `toolsOn`).
 *
 * It holds no schema, no handler and no wording: each surface keeps the definition it sends and the validator its handler runs, and what a tool of a chat
 * answers a model with is declared beside it (`tool-outputs.ts`). What repeated these facts
 * reads them here: the MCP scopes, timeouts and app-only tools (`mcp/tools.ts`), the toolkit's telemetry categories (`platform/copilot-tools.ts`), and the
 * categories of the agent's other tools with the surfaces that offer what FloFi does for the person itself (`server/copilot-agent.ts`).
 *
 * The closed replay's interpreter is not a tool surface: it is sent the read-only toolkit and answers with an intent. Pure: no import.
 */
export type ToolSurface = 'WEB' | 'TELEGRAM' | 'WHATSAPP' | 'MCP' | /** Called by the in-chat panel, never listed to a model. */ 'MCP_APP';
/** READ changes nothing. ACCOUNT changes a record of the person's account. FINANCIAL starts something only the owner's wallet can finish. */
export type ToolRisk = 'READ' | 'ACCOUNT' | 'FINANCIAL';
/**
 * Who confirms what the call asks for. NONE: it runs at once. BY_OPERATION: a change that is undone as easily as it was made runs at once and the rest waits
 * for the person's button (`domain/account-actions.ts`). CARD: always the person's button on FloFi's card. LINK: a FloFi page where the owner confirms.
 * OWNER_REVIEW: a proposal, its simulation, the Review and the owner's wallet.
 */
export type ToolConfirmation = 'NONE' | 'BY_OPERATION' | 'CARD' | 'LINK' | 'OWNER_REVIEW';
/**
 * What of the result a model may receive. PUBLIC: no account data. CONTEXT: the sanitized context card. STATUS: a state, never a name, address or figure.
 * SHOWN_BY_FLOFI: private; FloFi shows it to the person and the model gets an acknowledgement at most. CONSENTED: linked-wallet data under an MCP grant.
 */
export type ToolPrivacy = 'PUBLIC' | 'CONTEXT' | 'STATUS' | 'SHOWN_BY_FLOFI' | 'CONSENTED';
/** Who must be proven before anything of theirs is read or changed. TURN: nobody beyond the admitted turn. The others are verified by the server, never an argument. */
export type AgentPermission = 'TURN' | /** This browser's verified FloFi session or proven wallet. */ 'OWN_SESSION' | /** The person's own grant to this chat. */ 'TELEGRAM_GRANT';
export type McpToolScope = 'flofi.strategy' | 'flofi.approval' | 'flofi.runs';
/** What a tool that ran out of time may say about its effects (`timeoutResult`, `mcp/tools.ts`). */
export type ToolTimeout = 'READ_ONLY' | 'STATUS_READ' | 'EFFECT_UNKNOWN';
/**
 * What a turn with nothing in progress may start without. PLAN: what changes, removes or finishes work there is, and an outcome to plan for. AUTOMATIONS: creating and changing one. ALLOCATION: a target allocation, tested on past
 * prices or held against the person's portfolio. RISK: what is known of the risks of an asset, an order or a loan, and how a price, its volatility or its beta moved. A model always sees the opener that adds them.
 */
export const TOOL_SETS = ['PLAN', 'AUTOMATIONS', 'ALLOCATION', 'RISK'] as const;
export type ToolSet = (typeof TOOL_SETS)[number];
type Surfaces = Readonly<{ WEB?: AgentPermission; TELEGRAM?: AgentPermission; WHATSAPP?: AgentPermission; MCP?: McpToolScope; MCP_APP?: McpToolScope }>;
export type ToolEntry = { readonly risk: ToolRisk;
  /** Whether FloFi keeps something of the call: a record, a request or a session. A workflow draft is the person's own page, not a record. */ readonly writes: boolean;
  readonly confirmation: ToolConfirmation; /** Where a chat channel confirms in another way than the web: account changes there are links. */ readonly confirmationInChat?: ToolConfirmation;
  readonly privacy: ToolPrivacy;
  /** MODEL: the result goes back into the loop. SURFACE: closed fields go to the surface, which reads, shows, asks and does. */ readonly returns: 'MODEL' | 'SURFACE';
  /** The telemetry category (`toolCategories`). */ readonly category: string;
  /** BUILD-FLOFI-AGENTIC-HARNESS-002 (P02): the set a model opens this tool with, where a turn may start without it (`open_workflow_capabilities`). Absent: offered from the first request. */ readonly set?: ToolSet;
  /** Where it is offered, with the permission or scope it needs there. */ readonly surfaces: Surfaces; readonly timeout: ToolTimeout };

type Extra = Partial<Omit<ToolEntry, 'surfaces' | 'category'>>;
/** A row: a public read with no confirmation, unless `extra` says otherwise. */
const tool = (category: string, surfaces: Surfaces, extra: Extra = {}): ToolEntry => Object.freeze({ risk: 'READ', writes: false, confirmation: 'NONE', privacy: 'PUBLIC', returns: 'MODEL', timeout: 'READ_ONLY',
  ...extra, category, surfaces: Object.freeze(surfaces) });
const WEB: Surfaces = { WEB: 'TURN' }, WEB_TELEGRAM: Surfaces = { WEB: 'TURN', TELEGRAM: 'TURN' }, CHAT: Surfaces = { ...WEB_TELEGRAM, WHATSAPP: 'TURN' };
const OWN: Surfaces = { WEB: 'OWN_SESSION' }, OWN_CHAT: Surfaces = { WEB: 'OWN_SESSION', TELEGRAM: 'TELEGRAM_GRANT' };
const STRATEGY: Surfaces = { MCP: 'flofi.strategy' }, RUNS: Surfaces = { MCP: 'flofi.runs' }, APPROVAL: Surfaces = { MCP: 'flofi.approval' }, PANEL: Surfaces = { MCP_APP: 'flofi.approval' };
const context: Extra = { privacy: 'CONTEXT' }, shown: Extra = { privacy: 'SHOWN_BY_FLOFI', returns: 'SURFACE' }, account: Extra = { ...shown, risk: 'ACCOUNT', writes: true };
const proposal: Extra = { risk: 'FINANCIAL', confirmation: 'OWNER_REVIEW', returns: 'SURFACE' }, consented: Extra = { privacy: 'CONSENTED' }, status: Extra = { ...consented, timeout: 'STATUS_READ' };
const panel: Extra = { risk: 'FINANCIAL', writes: true, confirmation: 'OWNER_REVIEW', privacy: 'SHOWN_BY_FLOFI', timeout: 'EFFECT_UNKNOWN' };

export const TOOL_CATALOGUE = Object.freeze({
  // The read-only toolkit (`platform/copilot-tools.ts`). Two of its ids are also MCP tools, with their own schema and output there.
  get_capabilities: tool('CAPABILITY', { ...CHAT, ...STRATEGY }),
  resolve_asset: tool('ASSET', CHAT),
  find_routes: tool('ROUTE', CHAT),
  get_quote: tool('QUOTE', CHAT),
  get_workflow_context: tool('WORKFLOW', CHAT, context),
  get_wallet_context: tool('WALLET', CHAT, context),
  validate_strategy: tool('VALIDATION', { ...CHAT, ...STRATEGY }, { set: 'PLAN' }),
  plan_goal: tool('PLANNING', CHAT, { set: 'PLAN' }),
  explain_failure: tool('EXPLANATION', CHAT),
  compare_lending_markets: tool('MARKET', CHAT),
  flofi_reference: tool('REFERENCE', CHAT),
  // Market data, prices and yields (`server/copilot-market-tools.ts`, `copilot-price-tool.ts`, `copilot-yield-tools.ts`): one contract, the agent and MCP.
  // The three for Solana alone are MCP's older contract: the general ones take and return the same on `solana`, and the agent has only those.
  discover_solana_tokens: tool('MARKET_DATA', STRATEGY),
  research_solana_token: tool('MARKET_DATA', STRATEGY),
  compare_solana_tokens: tool('MARKET_DATA', STRATEGY),
  discover_tokens: tool('MARKET_DATA', { ...WEB_TELEGRAM, ...STRATEGY }),
  research_token: tool('MARKET_DATA', { ...WEB_TELEGRAM, ...STRATEGY }),
  compare_tokens: tool('MARKET_DATA', { ...WEB_TELEGRAM, ...STRATEGY }),
  get_market_price: tool('PRICE', WEB_TELEGRAM),
  discover_yield_markets: tool('YIELD', { ...WEB_TELEGRAM, ...STRATEGY }),
  compare_yield_markets: tool('YIELD', { ...WEB_TELEGRAM, ...STRATEGY }),
  get_yield_history: tool('YIELD', { ...WEB_TELEGRAM, ...STRATEGY }),
  // BUILD-FLOFI-PRODUCT-RELIABILITY-004 (KAN-116): past daily prices, a pair, a volatility or a beta over time (`server/copilot-price-history-tool.ts`).
  get_price_history: tool('BACKTEST', WEB_TELEGRAM, { set: 'RISK' }),
  // BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: a recurring purchase on past prices (`server/copilot-backtest-tool.ts`). It is asked for beside the automation it may become, so it opens with that set.
  backtest_recurring_buy: tool('BACKTEST', WEB_TELEGRAM, { set: 'AUTOMATIONS' }),
  // BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: target allocations (`server/copilot-allocation-tool.ts`). The test reads public prices alone. The other is about the person's own wallets: FloFi reads and answers, a draft or a
  // Guardian comes only from a button of theirs, and the model hears of neither.
  backtest_allocation: tool('BACKTEST', WEB_TELEGRAM, { set: 'ALLOCATION' }),
  rebalance_portfolio: tool('PORTFOLIO', OWN_CHAT, { ...account, confirmation: 'CARD', confirmationInChat: 'LINK', set: 'ALLOCATION' }),
  // BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001: public facts of one asset, put together from the readers above (`server/copilot-risk-tool.ts`), only when they are asked for. It refuses, scores and starts nothing.
  check_risks: tool('RISK', WEB_TELEGRAM, { set: 'RISK' }),
  // BUILD-FLOFI-AGENTIC-RAG-001: FloFi's documents (`server/copilot-knowledge-tool.ts`), where the deployment has them. Nothing of a document is a figure of now, a permission or a capability.
  search_documents: tool('DOCUMENTATION', WEB_TELEGRAM),
  // The person's own money, account and settings: the model names the operation and never receives what is read.
  get_notification_status: tool('ACCOUNT', OWN, { privacy: 'STATUS' }),
  show_portfolio_report: tool('PORTFOLIO', OWN_CHAT, shown),
  show_portfolio_yield: tool('PORTFOLIO', OWN_CHAT, shown),
  show_activity: tool('ACCOUNT', OWN, shown),
  open_page: tool('ACCOUNT', WEB, { returns: 'SURFACE' }),
  // BUILD-FLOFI-UNIVERSAL-ONRAMP-001: only where a provider is on. It shows a button that opens Add funds; the payment is confirmed there and made on the provider's own page.
  add_funds: tool('ACCOUNT', OWN, { ...account, confirmation: 'CARD' }),
  manage_recipients: tool('ACCOUNT', OWN, { ...account, confirmation: 'BY_OPERATION' }),
  manage_wallets: tool('ACCOUNT', OWN, { ...account, confirmation: 'BY_OPERATION' }),
  manage_plans: tool('ACCOUNT', OWN, { ...account, confirmation: 'BY_OPERATION' }),
  manage_settings: tool('ACCOUNT', OWN, { ...account, confirmation: 'BY_OPERATION' }),
  manage_guardians: tool('PORTFOLIO', OWN_CHAT, { ...account, confirmation: 'CARD', confirmationInChat: 'LINK' }),
  // Automations: a proposal says nothing of the saved ones, so it needs nobody proven; the card's button does.
  propose_automations: tool('WORKFLOW', CHAT, { ...account, confirmation: 'CARD', confirmationInChat: 'LINK', set: 'AUTOMATIONS' }),
  change_automation: tool('WORKFLOW', CHAT, { ...account, confirmation: 'CARD', confirmationInChat: 'LINK', set: 'AUTOMATIONS' }),
  manage_automations: tool('WORKFLOW', CHAT, { ...account, confirmation: 'CARD', confirmationInChat: 'LINK' }),
  // The language of FloFi's own messages in this conversation, which keeps it and nothing else: no record of the person's changes, so there is nobody to prove and nothing to confirm.
  set_reply_language: tool('ACCOUNT', CHAT, { returns: 'SURFACE' }),
  // Workflow capabilities and guided flows: typed arguments FloFi's engine resolves, and a draft or a question as the result.
  open_workflow_capabilities: tool('CAPABILITIES', CHAT),
  propose_workflow_steps: tool('WORKFLOW', CHAT, proposal),
  change_workflow_step: tool('WORKFLOW', CHAT, { ...proposal, set: 'PLAN' }),
  remove_workflow_step: tool('WORKFLOW', CHAT, { ...proposal, set: 'PLAN' }),
  plan_workflow_for_goal: tool('WORKFLOW', CHAT, { ...proposal, set: 'PLAN' }),
  manage_liquidity_position: tool('WORKFLOW', CHAT, { ...proposal, privacy: 'SHOWN_BY_FLOFI', set: 'PLAN' }),
  start_guided_flow: tool('WORKFLOW', WEB_TELEGRAM, { ...proposal, privacy: 'SHOWN_BY_FLOFI' }),
  workflow_lifecycle: tool('WORKFLOW', WEB, proposal),
  // MCP: discovery, authoring, preview and education.
  get_supported_networks: tool('CAPABILITY', STRATEGY),
  get_supported_assets: tool('ASSET', STRATEGY),
  compose_strategy: tool('WORKFLOW', STRATEGY),
  plan_strategy: tool('PLANNING', STRATEGY),
  review_strategy: tool('VALIDATION', STRATEGY),
  simulate_strategy: tool('QUOTE', STRATEGY),
  explain_concept: tool('REFERENCE', STRATEGY),
  explain_strategy: tool('REFERENCE', STRATEGY),
  get_platform_help: tool('REFERENCE', STRATEGY),
  list_automation_types: tool('REFERENCE', STRATEGY),
  // MCP: the account's linked wallets, under the consent of the grant.
  get_account: tool('ACCOUNT', RUNS, consented),
  get_portfolio: tool('PORTFOLIO', RUNS, consented),
  analyze_portfolio: tool('PORTFOLIO', RUNS, consented),
  analyze_solana_portfolio: tool('PORTFOLIO', RUNS, consented),
  compare_portfolio_yield: tool('PORTFOLIO', RUNS, consented),
  list_executions: tool('ACCOUNT', RUNS, status),
  get_execution_status: tool('ACCOUNT', RUNS, status),
  get_evidence: tool('ACCOUNT', RUNS, status),
  get_automation_status: tool('ACCOUNT', RUNS, status),
  list_guardians: tool('ACCOUNT', RUNS, status),
  get_guardian: tool('ACCOUNT', RUNS, status),
  draft_guardian: tool('ACCOUNT', STRATEGY, { confirmation: 'LINK' }),
  propose_guardian_change: tool('ACCOUNT', RUNS, { ...consented, confirmation: 'LINK' }),
  prepare_private_operation: tool('WORKFLOW', STRATEGY, { risk: 'FINANCIAL', confirmation: 'LINK' }),
  // MCP approvals: the ones a model sees, then the in-chat panel's own.
  request_user_approval: tool('WORKFLOW', APPROVAL, { risk: 'FINANCIAL', writes: true, confirmation: 'OWNER_REVIEW', timeout: 'EFFECT_UNKNOWN' }),
  get_approval_status: tool('ACCOUNT', APPROVAL, status),
  list_approvals: tool('ACCOUNT', APPROVAL, status),
  // Withdraws a request that nobody signed: it only takes away, so it runs at once.
  cancel_approval: tool('ACCOUNT', APPROVAL, { ...consented, risk: 'ACCOUNT', writes: true, timeout: 'EFFECT_UNKNOWN' }),
  open_approval_session: tool('WORKFLOW', PANEL, { writes: true, privacy: 'SHOWN_BY_FLOFI', timeout: 'EFFECT_UNKNOWN' }),
  get_execution_progress: tool('ACCOUNT', PANEL, { ...status, privacy: 'SHOWN_BY_FLOFI' }),
  start_wallet_session: tool('WORKFLOW', PANEL, panel),
  confirm_wallet_review: tool('WORKFLOW', PANEL, panel),
  reopen_wallet_request: tool('WORKFLOW', PANEL, { privacy: 'SHOWN_BY_FLOFI' }),
  report_panel_diagnostic: tool('CAPABILITY', PANEL),
} satisfies Readonly<Record<string, ToolEntry>>);
export type ToolId = keyof typeof TOOL_CATALOGUE;
const IDS = Object.freeze(Object.keys(TOOL_CATALOGUE) as ToolId[]);
/** The row of a tool, or null for a name FloFi does not have. */
export const toolEntry = (id: string): ToolEntry | null => Object.hasOwn(TOOL_CATALOGUE, id) ? TOOL_CATALOGUE[id as ToolId] : null;
/** Every tool a surface may offer. What a deployment turns off is still one of them; what is not here is never offered. */
export const toolsOn = (surface: ToolSurface): readonly ToolId[] => IDS.filter(id => toolEntry(id)!.surfaces[surface] !== undefined);
/**
 * BUILD-FLOFI-AGENTIC-HARNESS-002 (P05, P10): what kind of knowledge a tool's answer is, by its category. Only LIVE and ACCOUNT are figures of now, so only they may stand behind a figure in a reply.
 * DOCUMENT: a text somebody wrote and reviewed. HISTORICAL: what past prices give, which says nothing of now. LIVE: the market or the chain, observed at a time the answer states. CAPABILITY: what FloFi can do. ACCOUNT: the person's own state.
 */
export type EvidenceKind = 'DOCUMENT' | 'HISTORICAL' | 'LIVE' | 'CAPABILITY' | 'ACCOUNT';
const EVIDENCE: Readonly<Record<string, EvidenceKind>> = Object.freeze({ REFERENCE: 'DOCUMENT', EXPLANATION: 'DOCUMENT', DOCUMENTATION: 'DOCUMENT', BACKTEST: 'HISTORICAL', ROUTE: 'LIVE', QUOTE: 'LIVE', MARKET: 'LIVE', MARKET_DATA: 'LIVE', PRICE: 'LIVE', YIELD: 'LIVE', RISK: 'LIVE',
  WORKFLOW: 'ACCOUNT', WALLET: 'ACCOUNT', ACCOUNT: 'ACCOUNT', PORTFOLIO: 'ACCOUNT' });
/** A tool FloFi does not have is evidence of nothing current. */
export const evidenceOf = (id: string): EvidenceKind => EVIDENCE[toolEntry(id)?.category ?? ''] ?? 'CAPABILITY';
/** How the call of a tool is confirmed on a surface, or null where it is not offered. */
export function confirmationOn(id: string, surface: ToolSurface): ToolConfirmation | null {
  const entry = toolEntry(id);
  if (entry?.surfaces[surface] === undefined) return null;
  return (surface === 'TELEGRAM' || surface === 'WHATSAPP' ? entry.confirmationInChat : undefined) ?? entry.confirmation;
}
/** The OAuth scope of a tool MCP serves, to a model or to its panel. A name with none is refused when the server's modules load, never at a call. */
export function mcpScopeOf(id: ToolId): McpToolScope {
  const { MCP, MCP_APP } = toolEntry(id)!.surfaces, scope = MCP ?? MCP_APP;
  if (!scope) throw new Error('TOOL_NOT_SERVED_OVER_MCP');
  return scope;
}
