// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: one row per tool a model can call. The MCP facts are compared with the tables the server held before they were derived
 * (written out here), so a row that changes a scope, a timeout or what a model may see fails; the agent's surfaces compare `toolsOn` with what they offer.
 */
import { describe, expect, it } from 'vitest';
import { APP_ONLY_TOOLS, APPROVAL_TOOL_NAMES, MCP_TOOL_NAMES, PRIVACY_TOOL_NAMES, timeoutResult, TOOL_SCOPES, type ToolName } from '../mcp/tools';
import { COPILOT_TOOL_DEFINITIONS, COPILOT_TOOL_NAMES, TOOL_CATEGORY } from './copilot-tools';
import { confirmationOn, mcpScopeOf, toolEntry, toolsOn, TOOL_CATALOGUE, type ToolId, type ToolSurface } from './tool-catalogue';

const IDS = Object.keys(TOOL_CATALOGUE) as ToolId[], SURFACES: readonly ToolSurface[] = ['WEB', 'TELEGRAM', 'WHATSAPP', 'MCP', 'MCP_APP'];
const sorted = (names: readonly string[]) => [...names].sort();
/** What the agent adds to the toolkit, as decided for this build: it must have a row before a surface can offer it. */
const AGENT = ['manage_recipients', 'manage_wallets', 'manage_plans', 'manage_settings', 'show_activity', 'open_page', 'add_funds', 'propose_automations', 'change_automation', 'manage_automations', 'set_reply_language', 'manage_guardians',
  'start_guided_flow', 'show_portfolio_report', 'show_portfolio_yield', 'get_notification_status', 'flofi_reference', 'open_workflow_capabilities', 'propose_workflow_steps', 'change_workflow_step', 'remove_workflow_step',
  'plan_workflow_for_goal', 'manage_liquidity_position', 'workflow_lifecycle', 'rebalance_portfolio'];
const MARKET = ['discover_tokens', 'research_token', 'compare_tokens', 'get_market_price', 'discover_yield_markets', 'compare_yield_markets', 'get_yield_history', 'search_documents', 'get_price_history', 'backtest_recurring_buy', 'backtest_allocation', 'check_risks'];

describe('the catalogue', () => {
  it('has a usable name, a surface and a frozen row for every tool', () => {
    for (const id of IDS) {
      const entry = toolEntry(id)!;
      // The agent refuses a call with any other name (`readAgentRound`), and MCP clients take the same.
      expect(id).toMatch(/^[a-z_]{1,64}$/);
      expect(Object.keys(entry.surfaces).length, id).toBeGreaterThan(0);
      expect(entry.category, id).toMatch(/^[A-Z_]+$/);
      expect(Object.isFrozen(entry) && Object.isFrozen(entry.surfaces), id).toBe(true);
    }
    expect(toolEntry('sign_transaction')).toBeNull(); expect(toolEntry('constructor')).toBeNull(); expect(confirmationOn('constructor', 'WEB')).toBeNull();
  });
  it('gives each surface its tools', () => {
    expect(sorted(toolsOn('WEB'))).toEqual(sorted([...COPILOT_TOOL_NAMES, ...MARKET, ...AGENT]));
    // A chat changes no account record by itself: the account tools and the journey's steps are the web's; what is left hands over a link.
    const WEB_ONLY = ['manage_recipients', 'manage_wallets', 'manage_plans', 'manage_settings', 'show_activity', 'open_page', 'add_funds', 'get_notification_status', 'workflow_lifecycle'];
    expect(sorted(toolsOn('TELEGRAM'))).toEqual(sorted([...COPILOT_TOOL_NAMES, ...MARKET, ...AGENT].filter(name => !WEB_ONLY.includes(name))));
    expect(sorted(toolsOn('WHATSAPP'))).toEqual(sorted([...COPILOT_TOOL_NAMES, 'flofi_reference', 'open_workflow_capabilities', 'propose_workflow_steps', 'change_workflow_step', 'remove_workflow_step', 'plan_workflow_for_goal',
      'manage_liquidity_position', 'propose_automations', 'change_automation', 'manage_automations', 'set_reply_language']));
    expect(sorted(toolsOn('MCP'))).toEqual(sorted([...MCP_TOOL_NAMES, ...APPROVAL_TOOL_NAMES, ...PRIVACY_TOOL_NAMES].filter(name => !APP_ONLY_TOOLS.includes(name))));
    expect(sorted(toolsOn('MCP_APP'))).toEqual(sorted(APP_ONLY_TOOLS));
    expect(sorted([...new Set(SURFACES.flatMap(surface => [...toolsOn(surface)]))])).toEqual(sorted(IDS));
    // Replaced by the typed ones above: neither is a tool of any surface.
    for (const gone of ['propose_automation', 'manage_automation', 'show_guardians']) expect(toolEntry(gone), gone).toBeNull();
  });
  it('lets nothing be written or started without the person, except what is listed here', () => {
    for (const id of IDS) for (const surface of SURFACES) {
      const entry = toolEntry(id)!, confirmation = confirmationOn(id, surface);
      if (confirmation === null) continue;
      if (entry.risk === 'FINANCIAL') expect(['LINK', 'OWNER_REVIEW'], `${id} on ${surface}`).toContain(confirmation);
      // Withdrawing a request nobody signed, and the panel's own session, write with no confirmation of their own.
      if (entry.writes && id !== 'cancel_approval' && id !== 'open_approval_session') expect(confirmation, `${id} on ${surface}`).not.toBe('NONE');
      if (entry.risk === 'READ' && surface !== 'MCP') expect(confirmation, `${id} on ${surface}`).toBe('NONE');
      if (entry.risk === 'ACCOUNT' && (surface === 'TELEGRAM' || surface === 'WHATSAPP')) expect(confirmation, `${id} on ${surface}`).toBe('LINK');
    }
    expect(toolEntry('set_reply_language')).toMatchObject({ risk: 'READ', writes: false, confirmation: 'NONE', privacy: 'PUBLIC', returns: 'SURFACE' });
    expect(confirmationOn('manage_guardians', 'WEB')).toBe('CARD'); expect(confirmationOn('manage_guardians', 'TELEGRAM')).toBe('LINK'); expect(confirmationOn('manage_guardians', 'WHATSAPP')).toBeNull();
  });
  it('returns nothing private to a model', () => {
    for (const id of IDS) {
      const { privacy, returns, surfaces } = toolEntry(id)!, chat = surfaces.WEB ?? surfaces.TELEGRAM ?? surfaces.WHATSAPP;
      // Under a grant, linked-wallet data goes to the client's own model; the agent's provider never gets any.
      if (privacy === 'CONSENTED') expect([chat, surfaces.MCP_APP], id).toEqual([undefined, undefined]);
      if (privacy === 'SHOWN_BY_FLOFI' && chat) expect(returns, id).toBe('SURFACE');
      if ((chat === 'OWN_SESSION' || surfaces.TELEGRAM === 'TELEGRAM_GRANT') && returns === 'MODEL') expect(privacy, id).toBe('STATUS');
    }
  });
});

describe('what is derived from it is what each surface had', () => {
  it('MCP: the scope of every tool', () => {
    const scopes = { get_supported_networks: 'flofi.strategy', get_supported_assets: 'flofi.strategy', get_capabilities: 'flofi.strategy', compose_strategy: 'flofi.strategy', plan_strategy: 'flofi.strategy',
      validate_strategy: 'flofi.strategy', simulate_strategy: 'flofi.strategy', review_strategy: 'flofi.strategy', get_execution_status: 'flofi.runs', get_evidence: 'flofi.runs', explain_concept: 'flofi.strategy',
      explain_strategy: 'flofi.strategy', get_platform_help: 'flofi.strategy', list_automation_types: 'flofi.strategy', get_automation_status: 'flofi.runs', list_guardians: 'flofi.runs', get_guardian: 'flofi.runs',
      propose_guardian_change: 'flofi.runs', draft_guardian: 'flofi.strategy', get_account: 'flofi.runs', get_portfolio: 'flofi.runs', list_executions: 'flofi.runs', discover_tokens: 'flofi.strategy',
      research_token: 'flofi.strategy', compare_tokens: 'flofi.strategy', analyze_portfolio: 'flofi.runs', discover_solana_tokens: 'flofi.strategy', research_solana_token: 'flofi.strategy',
      compare_solana_tokens: 'flofi.strategy', analyze_solana_portfolio: 'flofi.runs', discover_yield_markets: 'flofi.strategy', compare_yield_markets: 'flofi.strategy', get_yield_history: 'flofi.strategy',
      compare_portfolio_yield: 'flofi.runs', request_user_approval: 'flofi.approval', get_approval_status: 'flofi.approval', open_approval_session: 'flofi.approval', get_execution_progress: 'flofi.approval',
      list_approvals: 'flofi.approval', cancel_approval: 'flofi.approval', start_wallet_session: 'flofi.approval', confirm_wallet_review: 'flofi.approval', reopen_wallet_request: 'flofi.approval',
      report_panel_diagnostic: 'flofi.approval', prepare_private_operation: 'flofi.strategy' };
    expect(TOOL_SCOPES).toEqual(scopes);
    expect(Object.isFrozen(TOOL_SCOPES)).toBe(true);
    expect(() => mcpScopeOf('show_portfolio_report')).toThrow('TOOL_NOT_SERVED_OVER_MCP');
  });
  it('MCP: the panel\'s own tools, and what a timeout may say', () => {
    expect(sorted(APP_ONLY_TOOLS)).toEqual(['confirm_wallet_review', 'get_execution_progress', 'open_approval_session', 'reopen_wallet_request', 'report_panel_diagnostic', 'start_wallet_session']);
    const STATUS = ['get_execution_status', 'get_evidence', 'get_automation_status', 'list_guardians', 'get_guardian', 'list_executions', 'list_approvals', 'get_approval_status', 'get_execution_progress'];
    const UNKNOWN = ['cancel_approval', 'request_user_approval', 'open_approval_session', 'start_wallet_session', 'confirm_wallet_review'];
    for (const name of Object.keys(TOOL_SCOPES) as ToolName[]) {
      expect(toolEntry(name)!.timeout, name).toBe(STATUS.includes(name) ? 'STATUS_READ' : UNKNOWN.includes(name) ? 'EFFECT_UNKNOWN' : 'READ_ONLY');
      // An effect that may have happened is never retried by itself.
      expect(timeoutResult(name, 'MCP_REQUEST_TIMEOUT', null).automaticRetry === false, name).toBe(UNKNOWN.includes(name));
    }
  });
  it('the toolkit: the telemetry category of every tool', () => {
    expect(TOOL_CATEGORY).toEqual({ get_capabilities: 'CAPABILITY', resolve_asset: 'ASSET', find_routes: 'ROUTE', get_quote: 'QUOTE', get_workflow_context: 'WORKFLOW', get_wallet_context: 'WALLET',
      validate_strategy: 'VALIDATION', plan_goal: 'PLANNING', explain_failure: 'EXPLANATION', compare_lending_markets: 'MARKET' });
    expect(COPILOT_TOOL_DEFINITIONS.map(tool => tool.name)).toEqual([...COPILOT_TOOL_NAMES]);
  });
});
