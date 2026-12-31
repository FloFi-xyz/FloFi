// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: the channel layering, checked on the sources.
 *
 *   - Channel Core (`src/channels/core`) is provider-neutral and calls the engine only through the shared platform: no MCP surface, no
 *     provider adapter, no framework; the Copilot service is reached only by the interpreter module.
 *   - Each provider adapter (WhatsApp, Telegram) holds provider concerns only and reaches FloFi through Channel Core and the platform,
 *     never through MCP; the providers reach the network only through Channel Core's provider HTTPS helper.
 *   - No channel module can act with financial authority: nothing reachable from any channel entry point signs, holds or derives a
 *     key, submits a transaction, runs an execution flow, or claims/applies/shares an approval (those are the owner's, on /approve).
 *   - The approval-side paths (the /approve contributor, the status ping and its server action) are model-free, transitively.
 *   - The browser component holds no secret and no server code; it reads the approval secret where /approve's handoff keeps it.
 *   - No channel module writes the generic handoff table: approvals go through the platform's handoff store.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url)), src = resolve(here, '..'), app = resolve(src, '..');
const rel = (file: string) => relative(app, file).replace(/\\/g, '/');
const sourcesIn = (dir: string) => readdirSync(dir).filter(f => /\.tsx?$/.test(f) && !/\.test\.tsx?$|\.test-harness\.ts$/.test(f)).map(f => join(dir, f));
/** `[statement, specifier]` of every static import, re-export, side-effect import and dynamic import of a file. */
const importsOf = (file: string) => {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/^(?:import|export)\b[^;]*?\sfrom\s+'([^']+)';/gms), ...text.matchAll(/^import\s+'([^']+)';/gm), ...text.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)]
    .map(m => [m[0], m[1]!] as const);
};
const target = (file: string, specifier: string) => rel(resolve(dirname(file), specifier));
function resolveFile(file: string, specifier: string): string | null {
  const base = resolve(dirname(file), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) if (existsSync(candidate) && !candidate.endsWith('/')) {
    try { readFileSync(candidate); return candidate; } catch { /* a directory */ }
  }
  return null;
}
/** Every module reachable from `entry` through relative imports, and every package specifier on the way (`stops`: modules not traversed further). */
function closure(entry: string, stops: ReadonlySet<string> = new Set()) {
  const files = new Set<string>(), packages = new Set<string>(), queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    if (stops.has(rel(file))) continue;
    for (const [, specifier] of importsOf(file)) {
      if (!specifier.startsWith('.')) { packages.add(specifier); continue; }
      const next = resolveFile(file, specifier);
      if (next && /\.(?:ts|tsx)$/.test(next)) queue.push(next);
    }
  }
  return { files: [...files].map(rel), packages: [...packages] };
}

/** Like `closure`, through runtime imports only (`import type` / `export type` statements are erased and never load a module). `lazy` false: what loading it loads, without what a call would. */
function runtimeClosure(entry: string, stops: ReadonlySet<string> = new Set(), lazy = true): string[] {
  const files = new Set<string>(), queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    if (stops.has(rel(file))) continue;
    for (const [statement, specifier] of importsOf(file)) {
      if (!specifier.startsWith('.') || /^(?:import|export)\s+type\b/.test(statement) || !lazy && statement.startsWith('import(')) continue;
      const next = resolveFile(file, specifier);
      if (next && /\.(?:ts|tsx)$/.test(next)) queue.push(next);
    }
  }
  return [...files].map(rel);
}

const CORE = sourcesIn(join(here, 'core')), WHATSAPP = sourcesIn(join(here, 'whatsapp')), TELEGRAM = sourcesIn(join(here, 'telegram'));
const WIRING = sourcesIn(here);
const PACKAGES = /^(?:node:|@defi-workflow-engine\/)/;
const code = (file: string) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('BUILD-CHANNELS-001 channel boundaries', () => {
  it('keeps Channel Core provider-neutral and on the shared platform: no MCP surface, no adapter, no framework', () => {
    expect(CORE.length).toBeGreaterThanOrEqual(14);
    const violations = CORE.flatMap(file => importsOf(file).filter(([, specifier]) => {
      if (PACKAGES.test(specifier)) return false;
      if (!specifier.startsWith('.')) return true;
      const to = target(file, specifier);
      if (/^src\/(?:platform|engine|domain|channels\/core)\//.test(to) || to === 'src/server/deployment.ts') return false;
      // BUILD-ADMIN-AI-PROVIDERS-001: the provider transports (OpenAI, Anthropic) are the same Copilot boundary, reached only by the interpreter.
      // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the conversational agent turn (`server/copilot-agent.ts`) is that same Copilot boundary (a model call over
      // read-only tools that returns words and an untrusted intent), reached only by the interpreter.
      return !((to === 'src/server/copilot-service.ts' || to === 'src/server/copilot-providers.ts' || to === 'src/server/copilot-agent.ts') && rel(file) === 'src/channels/core/interpreter.ts');
    }).map(([, specifier]) => `${rel(file)} → ${specifier}`));
    expect(violations).toEqual([]);
  });

  it('keeps each provider adapter to provider concerns: FloFi only through Channel Core, the registry and the platform, never MCP', () => {
    expect(TELEGRAM.length).toBeGreaterThanOrEqual(6);
    const violations = [...WHATSAPP, ...TELEGRAM].flatMap(file => importsOf(file).filter(([, specifier]) => {
      if (PACKAGES.test(specifier)) return false;
      if (!specifier.startsWith('.')) return true;
      const to = target(file, specifier);
      // A provider never reaches the other provider either.
      if (rel(file).includes('/whatsapp/') && to.startsWith('src/channels/telegram/')) return true;
      if (rel(file).includes('/telegram/') && to.startsWith('src/channels/whatsapp/')) return true;
      return !(/^src\/(?:platform|channels)\//.test(to) || to === 'src/server/deployment.ts');
    }).map(([, specifier]) => `${rel(file)} → ${specifier}`));
    expect(violations).toEqual([]);
    for (const file of [...CORE, ...WHATSAPP, ...TELEGRAM, ...WIRING]) expect(importsOf(file).some(([, s]) => s.startsWith('.') && target(file, s).startsWith('src/mcp/')), rel(file)).toBe(false);
    // The only network access: Channel Core's provider HTTPS helper (fixed origins, no redirects, bounded, classified).
    for (const file of [...WHATSAPP, ...TELEGRAM, ...WIRING, ...CORE].filter(f => !f.endsWith('provider-http.ts')))
      expect(code(file), rel(file)).not.toMatch(/\bfetch\(|node:https?|undici/);
  });

  it('gives no channel module financial authority: no signing, key, transaction submission, execution or approval decision', () => {
    // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the native signing notice delivery is a channel entry too (reached from the server, never the reverse).
    const entries = ['src/channels/http.ts', 'src/channels/dispatch-http.ts', 'src/channels/approval-ping.ts', 'src/channels/approval-profile.ts', 'src/channels/native-signing.ts',
      'src/app/api/channels/whatsapp/route.ts', 'src/app/api/channels/telegram/route.ts', 'src/app/api/channels/dispatch/route.ts', 'src/app/api/channels/health/route.ts'];
    const channelFiles = new Set<string>();
    for (const entry of entries) for (const file of closure(join(app, entry)).files) if (file.startsWith('src/channels/') || file.startsWith('src/app/api/channels/')) channelFiles.add(file);
    expect(channelFiles.size).toBeGreaterThan(30);
    // ...and no channel module reaches FloFi's native signing service (channel code only mints start tokens and posts FloFi's text).
    for (const entry of entries) expect(closure(join(app, entry)).files.filter(f => f.startsWith('src/server/native-signing/')), entry).toEqual([]);
    for (const file of channelFiles) {
      const text = code(join(app, file));
      // Wallet signing, keys and raw transactions.
      expect(text, file).not.toMatch(/eth_sendTransaction|eth_signTypedData|personal_sign|sendRawTransaction|signTransaction|signMessage|privateKeyToAccount|mnemonicToAccount|fromSecretKey|Keypair\b|createWalletClient|\bprivateKey\b/);
      // The owner's decisions on /approve and FloFi's execution: never called by a channel.
      expect(text, file).not.toMatch(/\b(?:claimApproval|applyApproval|shareApproval)\(|runtime\.(?:run|journal)\(|callFlow\(/);
    }
    // Channel code reaches no execution service: only the copilot boundary, the runtime host, the deployment facts, (BUILD-WORKFLOW-
    // VISUAL-PRESENTATION-001) FloFi's shared workflow renderer, (BUILD-BASE-001) the read-only authoring catalogs and (BUILD-ADMIN-001)
    // the Copilot's runtime model-settings lookup, which the wiring passes to the interpreter (a read of `admin_settings_versions`; no flow).
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: plus the ONE shared read-only lending read module (`server/solana-lending-reads.ts`, reached only from the
    // Telegram wiring `channels/lending.ts`): the deterministic Kamino Lend / Jupiter Lend market comparison (a chat reads no owner's positions), read
    // through each protocol's own flow `markets` / `positions` methods (checked below). It never simulates, signs or sends.
    // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: plus the agent turn (`server/copilot-agent.ts`), imported by the interpreter only (checked above): the same
    // model boundary as `copilot-service.ts`, with the same read-only tools. It never simulates, signs or sends either.
    // BUILD-FLOFI-AGENTIC-RAG-001: plus the agent's search of FloFi's published documents (`server/knowledge-documents.ts`): it reads public text from the channel's own database and nothing of a person.
    // BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: plus the agent's backtest of a recurring purchase (`server/copilot-backtest-tool.ts`, checked below): public daily closes and a sum, and nothing of a person.
    const servers = [...channelFiles].flatMap(file => importsOf(join(app, file)).map(([, s]) => s.startsWith('.') ? target(join(app, file), s) : s)).filter(t => t.startsWith('src/server/'));
    // BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: and its test of a target allocation (`server/copilot-allocation-tool.ts`), over the same closes.
    // BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001: and the risks of one asset (`server/copilot-risk-tool.ts`, checked below), from public reads other surfaces make: nothing of a person, and no verdict.
    expect([...new Set(servers)].sort()).toEqual(['src/server/authoring-catalogs.ts', 'src/server/channel-copilot-toolkit.ts', 'src/server/copilot-agent.ts', 'src/server/copilot-allocation-tool.ts', 'src/server/copilot-backtest-tool.ts', 'src/server/copilot-metrics-store.ts', 'src/server/copilot-price-history-tool.ts', 'src/server/copilot-price-tool.ts', 'src/server/copilot-providers.ts', 'src/server/copilot-public-tools.ts', 'src/server/copilot-risk-tool.ts', 'src/server/copilot-runtime.ts', 'src/server/copilot-service.ts',
      'src/server/copilot-yield-tools.ts', 'src/server/deployment.ts', 'src/server/guardian-operation.ts', 'src/server/knowledge-documents.ts', 'src/server/market-intelligence-reads.ts', 'src/server/platform-state-host.ts', 'src/server/portfolio-reads.ts', 'src/server/public-request-limit.ts',
      'src/server/solana-lending-reads.ts', 'src/server/workflow-visual-image.ts', 'src/server/yield-service.ts']);
    // BUILD-FLOFI-PRODUCT-RELIABILITY-004 (KAN-116): and how a price moved (`server/copilot-price-history-tool.ts`), over the same closes.
    const tested = join(app, 'src/server/copilot-backtest-tool.ts'); expect(importsOf(tested).filter(([, s]) => /^\.\.?\//.test(s)).map(([, s]) => target(tested, s)).filter(file => !/^src\/(?:domain|platform|automations)\//.test(file)).sort()).toEqual(['src/platform-fee/activation.ts', 'src/server/price-history.ts', 'src/server/token-risk.ts']);
    // What a compared strategy and the risk tool know of a token is CoinGecko's, through the provider the market tools use, and from nowhere else.
    const stated = join(app, 'src/server/token-risk.ts'); expect(importsOf(stated).map(([, s]) => target(stated, s)).filter(file => !file.startsWith('src/domain/'))).toEqual(['src/server/coingecko-onchain.ts']);
    expect(code(tested)).not.toMatch(/createAutomation|automationOperation|\bfetch\(|principal|walletAddress/i);
    // BUILD-FLOFI-POSITION-GUARDIAN-001 (intentional change of this pin): the Guardians of a chat's granted wallets, through the operations the FloFi app reads them with, reached only from their own
    // wiring, which reads and never changes one: creating, editing, pausing, deleting and preparing are links the owner confirms in FloFi.
    expect([...channelFiles].filter(file => importsOf(join(app, file)).some(([, s]) => s.startsWith('.') && target(join(app, file), s) === 'src/server/guardian-operation.ts'))).toEqual(['src/channels/guardians.ts']);
    expect(code(join(app, 'src/channels/guardians.ts'))).not.toMatch(/createGuardian|editGuardian|changeGuardian|prepareGuardian|automationOperation|setState/);
    // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (intentional change of this pin): the yield markets of a Telegram conversation, through the one read-only yield service every surface shares, reached only
    // from its wiring (`channels/yields.ts`). It knows no owner and reaches no account, wallet, portfolio, workflow or execution code.
    for (const entry of ['src/server/yield-service.ts', 'src/server/copilot-yield-tools.ts', 'src/server/copilot-risk-tool.ts', 'src/state/copilot-yield-reads.ts']) {
      expect([...channelFiles].filter(file => importsOf(join(app, file)).some(([, s]) => s.startsWith('.') && target(join(app, file), s) === entry)), entry).toEqual(['src/channels/yields.ts']);
      expect(code(join(app, entry)), entry).not.toMatch(/eth_sendTransaction|sendRawTransaction|signTransaction|signMessage|sendTransaction|privateKey|createWalletClient|callFlow\(|\.(?:simulate|review|begin|submit|observe)\(/);
      expect(runtimeClosure(join(app, entry), new Set(['src/server/flow-runtime.ts'])).filter(f => /^backend\/|^src\/(?:app|mcp|accounts|workflow-runs)\/|wallet-session|session-principal|server\/portfolio-|approval|native-signing|solana-lending-service|solana-transaction-claim|reference-(?:executor|reconciler)/.test(f)), entry).toEqual([]);
    }
    // BUILD-FLOFI-AI-ORCHESTRATION-001 (intentional change of this pin): the market and price tools of Telegram's agent, the ones the web agent has, reached only from the same wiring. Loading them loads no
    // account, wallet session, flow or approval code; the one MCP module is the read-only market port, whose services load when a tool is called, and the tools never call its portfolio read.
    for (const entry of ['src/server/copilot-public-tools.ts', 'src/server/copilot-price-tool.ts'])
      expect([...channelFiles].filter(file => importsOf(join(app, file)).some(([, s]) => s.startsWith('.') && target(join(app, file), s) === entry)), entry).toEqual(['src/channels/yields.ts']);
    expect(runtimeClosure(join(app, 'src/server/copilot-public-tools.ts'), new Set(), false).filter(f => /^backend\/|^src\/(?:app|mcp|workflow-runs|channels)\/|flow-runtime|wallet-session|session-principal|server\/portfolio-|handoff|approval|native-signing|cloud-api|solana-lending-service|solana-transaction-claim|reference-(?:executor|reconciler)/.test(f))).toEqual(['src/mcp/market.ts']);
    expect(code(join(app, 'src/server/copilot-market-tools.ts'))).not.toMatch(/\.portfolio\b/);
    for (const file of ['src/server/copilot-public-tools.ts', 'src/server/copilot-market-tools.ts', 'src/server/copilot-price-tool.ts', 'src/mcp/market.ts'])
      expect(code(join(app, file)), file).not.toMatch(/eth_sendTransaction|sendRawTransaction|signTransaction|signMessage|sendTransaction|privateKey|createWalletClient|callFlow\(|\.(?:simulate|review|begin|submit)\(/);
    // Only the consent-aware subscription wiring may construct the shared portfolio reader.
    expect([...channelFiles].filter(file => importsOf(join(app, file)).some(([, s]) => s.startsWith('.') && target(join(app, file), s) === 'src/server/portfolio-reads.ts')))
      .toEqual(['src/channels/subscriptions.ts']);
    const portfolio = code(join(app, 'src/server/portfolio-reads.ts'));
    // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (intentional change of this pin): balances are valued, and the snapshot composed, by the canonical service every
    // surface shares (it reads through `wallet-portfolio.ts`); positions stay the same scan. The service and its token discovery only read, too.
    // BUILD-FLOFI-UFA-002 (intentional change of this pin): and what FloFi's own records hold of those wallets, which are SELECTs and nothing else, so that a balance somebody's open work needs is never called free.
    expect([...portfolio.matchAll(/import\('([^']+)'\)/g)].map(m => m[1])).toEqual(['./portfolio-service.ts', './defi-positions.ts', './wallet-holds.ts']);
    for (const file of ['src/server/wallet-holds.ts', 'src/automations/commitments.ts']) expect(code(join(app, file)), file).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|MERGE|LOCK|CALL)\b|\.transaction\(/);
    for (const file of ['src/server/portfolio-service.ts', 'src/server/token-discovery.ts', 'src/server/wallet-portfolio.ts', 'src/server/wallet-holds.ts', 'src/automations/commitments.ts'])
      expect(code(join(app, file)), file).not.toMatch(/eth_sendTransaction|sendRawTransaction|signTransaction|signMessage|sendTransaction|privateKey|createWalletClient|callFlow\(|\.(?:simulate|review|begin|submit)\(/);
    expect(portfolio).not.toMatch(/signTransaction|signMessage|sendTransaction|privateKey|createWalletClient|callFlow\(|\.(?:simulate|review|begin|submit|observe)\(/);
    // Telegram can use the web's public market reads, without any account, wallet, portfolio, workflow or execution endpoint.
    for (const entry of ['src/server/market-intelligence-reads.ts', 'src/server/public-request-limit.ts', 'src/state/copilot-market-reads.ts']) {
      expect([...channelFiles].filter(file => importsOf(join(app, file)).some(([, s]) => s.startsWith('.') && target(join(app, file), s) === entry)))
        .toEqual(['src/channels/route-discovery.ts']);
      expect(runtimeClosure(join(app, entry)).filter(f => /^backend\/|^src\/(?:app|mcp|accounts|workflow-runs)\/|flow-runtime|wallet-session|session-principal|server\/portfolio-intelligence|handoff|approval|native-signing|cloud-api|reference-(?:executor|reconciler)/.test(f))).toEqual([]);
    }
    // That read module is imported by the Telegram wiring only, and asks its flows for nothing but the read-only `markets` and `positions` methods.
    expect([...channelFiles].filter(file => importsOf(join(app, file)).some(([, s]) => s.startsWith('.') && target(join(app, file), s) === 'src/server/solana-lending-reads.ts')))
      .toEqual(['src/channels/lending.ts']);
    const lendingReads = code(join(app, 'src/server/solana-lending-reads.ts'));
    expect([...lendingReads.matchAll(/cloudFlow<[^>]*>\([^,]+,\s*'([a-z]+)'/g)].map(m => m[1]).sort()).toEqual(['markets', 'positions']);
    expect(lendingReads).not.toMatch(/sendTransaction|eth_sendTransaction|signTransaction|signMessage|privateKey|createWalletClient|callFlow\(|\.(?:simulate|review|begin|submit|observe)\(/);
    // Transitively, that read module reaches the deployment facts and the read transport only — never the execution coordinator
    // (`solana-lending-service.ts`), the executor, the reconciler, native signing, a server action or the backend. Its cloud path is the flow
    // client (`flow-runtime.ts`, restricted above to `markets` / `positions`), not traversed further.
    const lendingClosure = closure(join(app, 'src/server/solana-lending-reads.ts'), new Set(['src/server/flow-runtime.ts']));
    expect(lendingClosure.files).toContain('src/server/solana-lending-deployment.ts');
    expect(lendingClosure.files.filter(f => /^backend\/|^src\/app\/|^src\/mcp\/|solana-lending-service|solana-transaction-claim|native-signing|wallet-session|session-principal|handoff|approval/.test(f))).toEqual([]);
    expect(lendingClosure.packages.filter(p => /reference-executor|reference-reconciler|cloud-runtime/.test(p))).toEqual([]);
    // ...and from EVERY channel entry, transitively through runtime imports, the lending execution path (the coordinator, its transaction claims,
    // the lending server action, the client lending store) is reached only through the MCP runtime's flow registry (`backend/flows.ts`, which every
    // flow's service — Solana transfer included — is registered in; channels use it for capability facts and the existing reviewed handoff, never
    // a lending method call) — never through any other module (security review: the read module is not the only way in).
    for (const entry of entries) expect(runtimeClosure(join(app, entry), new Set(['src/server/flow-runtime.ts', 'backend/flows.ts']))
      .filter(f => /solana-lending-service|solana-transaction-claim|app\/solana-lending-action|state\/solana-lending-store/.test(f)), entry).toEqual([]);
    // Authenticated turn wiring can discover real routes without gaining a flow client, wallet principal or transaction path.
    const discovery = closure(join(app, 'src/server/channel-copilot-toolkit.ts')).files;
    expect(discovery.filter(f => /^backend\/|^src\/app\/|flow-runtime|cloud-api|wallet-session|session-principal/.test(f))).toEqual([]);
    for (const file of discovery.filter(f => /^src\/server\/(?:channel-copilot-toolkit|universal-router)/.test(f)))
      expect(code(join(app, file)), file).not.toMatch(/eth_sendTransaction|sendRawTransaction|signTransaction|signMessage|privateKey|createWalletClient|callFlow\(/);
    // BUILD-ADMIN-001: that lookup reaches only the settings store, its validation and the copilot boundary — no flow, runtime, handoff or wallet.
    const settings = closure(join(app, 'src/server/copilot-runtime.ts')).files;
    expect(settings.filter(f => /^backend\/|^src\/app\/|^src\/mcp\/|flow-runtime|cloud-api|handoff|approval|wallet-session|session-principal|platform-state-host/.test(f))).toEqual([]);
    // BUILD-BASE-001: the authoring catalogs only read and validate the official asset catalogs (where the deployment enables each network).
    // Nothing they reach runs a flow, calls the cloud API, is a server action, or touches a handoff, an approval or a wallet session.
    const catalogs = closure(join(app, 'src/server/authoring-catalogs.ts')).files;
    expect(catalogs.filter(f => /^backend\/|^src\/app\/|^src\/mcp\/|flow-runtime|cloud-api|handoff|approval|wallet-session|session-principal/.test(f))).toEqual([]);
    for (const file of catalogs.filter(f => f.startsWith('src/server/') && f !== 'src/server/public-testnet-rpc.ts'))
      expect(code(join(app, file)), file).not.toMatch(/eth_sendTransaction|eth_signTypedData|personal_sign|sendRawTransaction|signTransaction|signMessage|privateKey|createWalletClient|callFlow\(/);
    // The renderer draws the presentation model and nothing else: its whole closure signs nothing, reaches no flow, runtime, handoff,
    // wallet session or network, and holds no secret.
    const renderer = closure(join(app, 'src/server/workflow-visual-image.ts'));
    // Packages: the engine's own (and its schema stack), Next's image renderer, and React's element type.
    expect(renderer.packages.filter(p => !/^(?:node:|@defi-workflow-engine\/|@sinclair\/typebox$|ajv$|next\/og\.js$|react$)/.test(p))).toEqual([]);
    for (const file of renderer.files.filter(f => /^src\/(?:server|platform)\/workflow-visual/.test(f))) {
      const text = code(join(app, file));
      expect(text, file).not.toMatch(/eth_sendTransaction|eth_signTypedData|personal_sign|sendRawTransaction|signTransaction|signMessage|privateKey|createWalletClient/);
      expect(text, file).not.toMatch(/\bfetch\(|node:https?|undici|process\.env|runtime\.|callFlow\(|handoffs?\.|claimApproval|applyApproval|approvalUrl|secret/i);
    }
  });

  it('keeps the agent turn away from execution, wallet and approval code, transitively (BUILD-FLOFI-AGENTIC-INTELLIGENCE-001)', () => {
    const reach = closure(join(app, 'src/server/copilot-agent.ts'));
    expect(reach.files.length).toBeGreaterThan(3);
    expect(reach.files.filter(f => /^src\/(?:backend|channels|app|components|state)\//.test(f) || /wallet-session|handoff|signer/.test(f))).toEqual([]);
    for (const file of ['src/server/copilot-agent.ts', 'src/domain/copilot-agent.ts'])
      expect(code(join(app, file)), file).not.toMatch(/eth_sendTransaction|eth_signTypedData|personal_sign|sendRawTransaction|signTransaction|signMessage|privateKey|createWalletClient/);
  });
  it('keeps the approval-side paths model-free, transitively (contributor, status ping, its server action)', () => {
    const MODEL = new Set(['src/server/copilot-service.ts', 'src/server/copilot-providers.ts', 'src/server/copilot-agent.ts', 'src/channels/core/interpreter.ts', 'src/channels/core/conversation.ts', 'src/app/copilot-action.ts']);
    for (const entry of ['src/channels/approval-profile.ts', 'src/channels/approval-ping.ts', 'src/app/channel-approve-action.ts', 'src/channels/core/notify.ts']) {
      const reach = closure(join(app, entry));
      expect(reach.files.length, entry).toBeGreaterThan(3);
      expect(reach.files.filter(f => MODEL.has(f)), entry).toEqual([]);
      expect(reach.packages.filter(p => /openai|anthropic|@ai-sdk|langchain/i.test(p)), entry).toEqual([]);
    }
  });

  it('keeps the browser ping free of secrets and server code, reading the secret where /approve keeps it', () => {
    const component = readFileSync(join(src, 'components/channel-progress-ping.tsx'), 'utf8'), action = readFileSync(join(src, 'app/channel-approve-action.ts'), 'utf8');
    expect(component).toMatch(/^(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\n)*'use client';/);
    expect(action).toMatch(/^(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\n)*'use server';/);
    expect(importsOf(join(src, 'components/channel-progress-ping.tsx')).map(([, s]) => s).sort()).toEqual(['../app/channel-approve-action', 'react']);
    expect(component).not.toMatch(/process\.env|node:|FLOFI_CHANNEL_SECRET|WHATSAPP_/);
    // The ping reads the very key /approve's handoff component stores the secret under after clearing it from the address bar.
    const handoff = readFileSync(join(src, 'components/approval-handoff.tsx'), 'utf8');
    expect(handoff).toMatch(/const STORAGE_KEY = 'flofi\.approval\.secret';/);
    expect(component).toMatch(/export const APPROVAL_SECRET_STORAGE_KEY = 'flofi\.approval\.secret';/);
    // No client module anywhere names a channel or provider secret, and no channel variable is public.
    const client = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? client(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && /^(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\n)*'use client';/.test(readFileSync(join(dir, e.name), 'utf8')) ? [join(dir, e.name)] : []);
    const clients = client(src);
    expect(clients.length).toBeGreaterThan(5);
    for (const file of clients) expect(readFileSync(file, 'utf8'), rel(file)).not.toMatch(/FLOFI_CHANNEL_|WHATSAPP_|FLOFI_WHATSAPP|TELEGRAM_|FLOFI_TELEGRAM/);
    for (const file of [...CORE, ...WHATSAPP, ...TELEGRAM, ...WIRING]) expect(code(file), rel(file)).not.toMatch(/NEXT_PUBLIC_/);
  });

  it('never writes the generic handoff table directly, and migration 0009 leaves the handoff schema alone', () => {
    for (const file of [...CORE, ...WHATSAPP, ...TELEGRAM, ...WIRING]) expect(code(file), rel(file)).not.toMatch(/mcp_handoffs|mcp_accounts|mcp_grants/);
    const migration = readFileSync(join(app, '..', '..', 'packages/cloud-runtime/migrations/0009_channel_conversations.sql'), 'utf8').replace(/--.*$/gm, '');
    expect(migration).not.toMatch(/\bmcp_|\bALTER\s+TABLE\b|\bDROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT)\b/i);
    expect([...migration.matchAll(/CREATE TABLE (\w+)/g)].map(m => m[1])).toEqual(['channel_conversations', 'channel_events', 'channel_outbox', 'channel_audit']);
  });
});
