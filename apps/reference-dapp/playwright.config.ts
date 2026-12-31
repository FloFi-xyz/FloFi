// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from '@playwright/test';
import { basename, dirname, join } from 'node:path';
import { existsSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { E2E_APP_ORIGIN, E2E_APP_PORT, e2eNetworkScopeEnv } from './e2e/app-origin';
import { returningVisitor } from './e2e/app-origin';
import { E2E_CARD_ORIGIN } from './e2e/app-origin';
import { MCP_E2E_INVITE } from './e2e/mcp-constants';
import { SERVER_ONLY_WOOVI_APP_ID } from './e2e/card-provider-fixtures';
import { E2E_PORTS } from './e2e/fork/ports';
import { CHANNEL_E2E, channelE2eEnv } from './e2e/channel-constants';

const cache = process.env.BUILD002_BROWSER_CACHE;
if (!cache || basename(cache) !== 'chromium_headless_shell-1243') {
  throw new Error('BUILD002_BROWSER_CACHE must name the verified headless-shell revision 1243');
}
const executablePath = join(cache, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
if (!existsSync(executablePath)) throw new Error('Verified headless-shell executable is missing');
if (process.env.NEXT_TELEMETRY_DISABLED !== '1' || process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD !== '1') {
  throw new Error('BUILD-002 telemetry and browser-download controls are required');
}
// BUILD-003C: E2E serves only committed recordings. Live Base reads are never made from tests.
const observation = process.env.GRYLOO_BASE_OBSERVATION;
if (observation !== undefined && observation !== 'replay') {
  throw new Error('E2E runs only with the recorded Base replay; live Base reads are forbidden in tests');
}

// BUILD-003F: local-fork Mode A always runs on loopback chain 31337. CI uses the MOCKED synthetic fork;
// `replay` serves the committed Base transcript and is an owner-only local acceptance mode.
const modeA = process.env.GRYLOO_MODE_A_E2E ?? 'synthetic';
if (modeA !== 'synthetic' && modeA !== 'replay') throw new Error('GRYLOO_MODE_A_E2E must be synthetic or replay');
if (modeA === 'replay' && process.env.FLOFI_E2E_FORK_PORT) throw Error('REPLAY_PORTS_ARE_PINNED');
const anvil = process.env.GRYLOO_ANVIL_BIN;
if (!anvil || basename(anvil) !== 'anvil' || basename(dirname(anvil)) !== 'foundry-v1.8.3') {
  throw new Error('GRYLOO_ANVIL_BIN must name the verified foundry-v1.8.3/anvil binary');
}
const runtime = process.env.GRYLOO_MODE_A_RUNTIME ?? join(tmpdir(), 'gryloo-build003f-mode-a-e2e');
if (!runtime.startsWith('/')) throw new Error('GRYLOO_MODE_A_RUNTIME must be absolute');
// Test workers inherit the runner environment, so fixtures and servers share one runtime directory.
process.env.GRYLOO_MODE_A_RUNTIME = runtime;
// BUILD-FLOFI-MAINNET-PRODUCT-001: a spec that runs a server handler in the test process (the WhatsApp fixture turns) runs it in the
// network scope of the app server it drives.
Object.assign(process.env, e2eNetworkScopeEnv());
process.env.GRYLOO_MODE_A_E2E = modeA;

const supplyHarness = process.env.GRYLOO_SUPPLY_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_SUPPLY_E2E && !supplyHarness) throw new Error('Supply E2E permits only the MOCKED loopback harness');
const supplyJournal = process.env.GRYLOO_SUPPLY_JOURNAL ?? join(tmpdir(), 'gryloo-build012a-' + Date.now() + '-' + process.pid);
if (supplyHarness) process.env.GRYLOO_SUPPLY_JOURNAL = supplyJournal;
const lendingHarness = process.env.GRYLOO_LENDING_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_LENDING_E2E && !lendingHarness) throw new Error('Lending E2E permits only the MOCKED loopback harness');
const lendingJournal = process.env.GRYLOO_LENDING_JOURNAL ?? join(tmpdir(), 'gryloo-build013-' + Date.now() + '-' + process.pid);
if (lendingHarness) process.env.GRYLOO_LENDING_JOURNAL = lendingJournal;
// BUILD-014: Jupiter/Solana browser tests use only the MOCKED loopback harness; never a public provider or broadcast.
const jupiterHarness = process.env.GRYLOO_JUPITER_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_JUPITER_E2E && !jupiterHarness) throw new Error('Jupiter E2E permits only the MOCKED loopback harness');
const jupiterJournal = process.env.GRYLOO_JUPITER_JOURNAL ?? join(tmpdir(), 'gryloo-build014-' + Date.now() + '-' + process.pid);
if (jupiterHarness) process.env.GRYLOO_JUPITER_JOURNAL = jupiterJournal;
// BUILD-DEMO-001: Solana Devnet browser tests use only the MOCKED loopback harness; never public Devnet or a broadcast.
const devnetHarness = process.env.GRYLOO_SOLANA_DEVNET_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_SOLANA_DEVNET_E2E && !devnetHarness) throw new Error('Solana Devnet E2E permits only the MOCKED loopback harness');
const devnetJournal = process.env.GRYLOO_SOLANA_DEVNET_JOURNAL ?? join(tmpdir(), 'gryloo-demo001-' + Date.now() + '-' + process.pid);
if (devnetHarness) process.env.GRYLOO_SOLANA_DEVNET_JOURNAL = devnetJournal;
// BUILD-SOLANA-MAINNET-001: the same loopback harness also serves a MOCKED copy of the mainnet-beta Orca SOL/USDC pool (`/mainnet-rpc`); its runs use
// their own journal. Nothing reaches a public network; MOCKED evidence only.
const orcaMainnetJournal = process.env.GRYLOO_ORCA_MAINNET_JOURNAL ?? join(tmpdir(), 'gryloo-orca-mainnet-' + Date.now() + '-' + process.pid);
if (devnetHarness) process.env.GRYLOO_ORCA_MAINNET_JOURNAL = orcaMainnetJournal;
// BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: managing Orca positions on the same MOCKED loopback copy of the mainnet-beta pool (8552 `/mainnet-rpc`,
// `/mainnet-control`: positions opened outside FloFi, discovered on the Dashboard and managed by the in-process MOCKED Orca mainnet runtime); never
// a public network or a broadcast. The spec authorizes as the owner through the very runtime the server actions run, so its workers share the
// server's journal (GRYLOO_ORCA_MAINNET_JOURNAL, inherited above).
// BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the registered Meteora pool on the same harness (`/meteora-rpc`, `/meteora-control`), with a journal of its own.
const meteoraJournal = process.env.GRYLOO_METEORA_MAINNET_JOURNAL ?? join(tmpdir(), 'gryloo-meteora-mainnet-' + Date.now() + '-' + process.pid);
if (process.env.FLOFI_ORCA_POSITIONS_E2E) process.env.GRYLOO_METEORA_MAINNET_JOURNAL = meteoraJournal;
const orcaPositionsHarness = process.env.FLOFI_ORCA_POSITIONS_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.FLOFI_ORCA_POSITIONS_E2E && !orcaPositionsHarness) throw new Error('Orca positions E2E permits only the MOCKED loopback harness');
if (orcaPositionsHarness && !devnetHarness) throw new Error('Orca positions E2E runs on the MOCKED Solana loopback harness (GRYLOO_SOLANA_DEVNET_E2E=MOCKED_LOOPBACK_ONLY)');
// BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend and Jupiter Lend on the same loopback harness (8552 `/kamino-rpc`, `/jupiter-lend-rpc` and the
// Lend API loopback `/jupiter-lend-api`, all served from the compiler's MOCKED chains); each protocol's server runtime has its own journal. Never a
// public network, the public Lend API or a broadcast; MOCKED evidence only.
const solanaLendingHarness = process.env.FLOFI_SOLANA_LENDING_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.FLOFI_SOLANA_LENDING_E2E && !solanaLendingHarness) throw new Error('Solana lending E2E permits only the MOCKED loopback harness');
if (solanaLendingHarness && !devnetHarness) throw new Error('Solana lending E2E runs on the MOCKED Solana loopback harness (GRYLOO_SOLANA_DEVNET_E2E=MOCKED_LOOPBACK_ONLY)');
const kaminoLendingJournal = process.env.GRYLOO_KAMINO_LENDING_JOURNAL ?? join(tmpdir(), 'gryloo-kamino-lending-' + Date.now() + '-' + process.pid);
const jupiterLendJournal = process.env.GRYLOO_JUPITER_LEND_JOURNAL ?? join(tmpdir(), 'gryloo-jupiter-lend-' + Date.now() + '-' + process.pid);
if (solanaLendingHarness) { process.env.GRYLOO_KAMINO_LENDING_JOURNAL = kaminoLendingJournal; process.env.GRYLOO_JUPITER_LEND_JOURNAL = jupiterLendJournal; }
// No browser profile reaches public mainnet lending through an inherited environment (the server inherits it): the live flow gates, the owner-execution
// approvals, a mainnet RPC override and the Jupiter API key are refused here, whichever profile runs.
for (const key of ['GRYLOO_KAMINO_LENDING', 'GRYLOO_JUPITER_LEND']) if (process.env[key] === 'live') throw new Error(`Browser E2E refuses an inherited ${key}=live`);
for (const key of ['GRYLOO_KAMINO_OWNER_EXECUTION', 'GRYLOO_JUPITER_LEND_OWNER_EXECUTION', 'GRYLOO_SOLANA_RPC_URL', 'JUPITER_API_KEY'])
  if (process.env[key]) throw new Error(`Browser E2E refuses an inherited ${key}`);

// CG-009: Market Intelligence browser tests read CoinGecko only from the MOCKED loopback fixture server (e2e/coingecko-harness.mjs, 127.0.0.1:8572),
// on the paid-plan paths (filters, holders, wallet PnL). An inherited CoinGecko key is refused, whichever profile runs: no browser test reads the
// live provider or spends its quota.
const marketHarness = process.env.FLOFI_MARKET_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.FLOFI_MARKET_E2E && !marketHarness) throw new Error('Market Intelligence E2E permits only the MOCKED loopback harness');
if (process.env.COINGECKO_API_KEY) throw new Error('Browser E2E refuses an inherited COINGECKO_API_KEY');

// RH-DEMO-001: Robinhood Testnet self-transfer browser tests use only the MOCKED loopback chain; never the public network or a broadcast.
const robinhoodHarness = process.env.GRYLOO_ROBINHOOD_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_ROBINHOOD_E2E && !robinhoodHarness) throw new Error('Robinhood E2E permits only the MOCKED loopback harness');
const robinhoodJournal = process.env.GRYLOO_ROBINHOOD_JOURNAL ?? join(tmpdir(), 'gryloo-rh-demo-001-' + Date.now() + '-' + process.pid);
if (robinhoodHarness) process.env.GRYLOO_ROBINHOOD_JOURNAL = robinhoodJournal;
// BUILD-RH-002: Robinhood Chain mainnet authoring browser tests read only the committed official registry capture on loopback 8561 (MOCKED);
// never the public registry, a public chain or a broadcast.
const robinhoodMainnetHarness = process.env.GRYLOO_ROBINHOOD_MAINNET_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_ROBINHOOD_MAINNET_E2E && !robinhoodMainnetHarness) throw new Error('Robinhood Chain mainnet E2E permits only the MOCKED loopback harness');
const robinhoodMainnetJournal = join(tmpdir(), 'gryloo-rh-002-' + Date.now() + '-' + process.pid);
// BUILD-BASE-001: Base mainnet authoring browser tests read only FloFi's Base token-list fixture on loopback 8562 (MOCKED); never the public
// list, a public chain or a broadcast.
const baseMainnetHarness = process.env.GRYLOO_BASE_MAINNET_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_BASE_MAINNET_E2E && !baseMainnetHarness) throw new Error('Base mainnet E2E permits only the MOCKED loopback harness');
// BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: managing Uniswap v3 positions on the same MOCKED Base loopback harness (8562 `/__harness/uniswap`: positions
// opened outside FloFi, discovered on the Dashboard and managed by the in-process MOCKED runtime); never a public network or a broadcast. The spec
// authorizes as the owner through the very runtime the server actions run, so its workers share the server's journal (inherited, like the others).
const liquidityPositionsHarness = process.env.FLOFI_LIQUIDITY_POSITIONS_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.FLOFI_LIQUIDITY_POSITIONS_E2E && !liquidityPositionsHarness) throw new Error('Liquidity positions E2E permits only the MOCKED loopback harness');
if (liquidityPositionsHarness && !baseMainnetHarness) throw new Error('Liquidity positions E2E runs on the MOCKED Base mainnet harness (GRYLOO_BASE_MAINNET_E2E=MOCKED_LOOPBACK_ONLY)');
const baseMainnetJournal = (liquidityPositionsHarness ? process.env.GRYLOO_BASE_JOURNAL : undefined) ?? join(tmpdir(), 'gryloo-base-001-' + Date.now() + '-' + process.pid);
if (liquidityPositionsHarness) process.env.GRYLOO_BASE_JOURNAL = baseMainnetJournal;

// BUILD-UNISWAP-LIQUIDITY-PUBLIC: Base Sepolia Uniswap liquidity browser tests use only the MOCKED loopback chain; never the public network or a broadcast.
const uniswapHarness = process.env.GRYLOO_UNISWAP_LIQUIDITY_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_UNISWAP_LIQUIDITY_E2E && !uniswapHarness) throw new Error('Uniswap liquidity E2E permits only the MOCKED loopback harness');
const uniswapJournal = process.env.GRYLOO_UNISWAP_LIQUIDITY_JOURNAL ?? join(tmpdir(), 'gryloo-unilp-' + Date.now() + '-' + process.pid);
if (uniswapHarness) process.env.GRYLOO_UNISWAP_LIQUIDITY_JOURNAL = uniswapJournal;
// BUILD-ROUTER-001: Cross-chain Router browser tests use only the MOCKED loopback Base/Arbitrum chains and providers; never a public network or a broadcast.
const routerHarness = process.env.GRYLOO_ROUTER_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_ROUTER_E2E && !routerHarness) throw new Error('Router E2E permits only the MOCKED loopback harness');
const routerJournal = process.env.GRYLOO_ROUTER_JOURNAL ?? join(tmpdir(), 'gryloo-router-' + Date.now() + '-' + process.pid);
if (routerHarness) process.env.GRYLOO_ROUTER_JOURNAL = routerJournal;
// BUILD-JOURNEY-001: the permissionless testnet journey runs only on the MOCKED loopback Base Sepolia/Arbitrum Sepolia chains and providers.
// BUILD-CROSSCHAIN-UNIVERSAL-001: the universal Cross-chain Router on its MOCKED loopback chains (five networks) and Relay double.
const universalHarness = process.env.GRYLOO_UNIVERSAL_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_UNIVERSAL_E2E && !universalHarness) throw new Error('Universal router E2E permits only the MOCKED loopback harness');
const universalJournal = process.env.GRYLOO_UNIVERSAL_ROUTER_JOURNAL ?? join(tmpdir(), 'gryloo-universal-' + Date.now() + '-' + process.pid);
if (universalHarness) process.env.GRYLOO_UNIVERSAL_ROUTER_JOURNAL = universalJournal;

const routerTestnetHarness = process.env.GRYLOO_ROUTER_TESTNET_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_ROUTER_TESTNET_E2E && !routerTestnetHarness) throw new Error('Router testnet E2E permits only the MOCKED loopback harness');
const routerTestnetJournal = process.env.GRYLOO_ROUTER_TESTNET_JOURNAL ?? join(tmpdir(), 'gryloo-router-testnet-' + Date.now() + '-' + process.pid);
if (routerTestnetHarness) process.env.GRYLOO_ROUTER_TESTNET_JOURNAL = routerTestnetJournal;

// HOTFIX-WALLET-SELECTOR: Credentials → Add card runs only against the MOCKED loopback Mercado Pago harness and a routed SDK stand-in;
// never Mercado Pago, a real card or a charge.
const cardHarness = process.env.GRYLOO_CARD_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_CARD_E2E && !cardHarness) throw new Error('Card E2E permits only the MOCKED loopback harness');

// BUILD-CLOUD-PARITY-001: the app on the embedded PostgreSQL runtime (the path a Vercel deployment runs) with the MOCKED loopback
// Robinhood chain. A disposable LOOPBACK database is created for the run (e2e/cloud-runtime-setup.ts) and dropped afterwards; the
// server gets no journal directory.
const cloudRuntime = process.env.GRYLOO_CLOUD_RUNTIME_E2E === 'EMBEDDED_LOOPBACK_ONLY';
if (process.env.GRYLOO_CLOUD_RUNTIME_E2E && !cloudRuntime) throw new Error('Cloud runtime E2E permits only the embedded loopback runtime');
// BUILD-ADMIN-001: the private Admin console on the same kind of disposable LOOPBACK database (platform state only; flows stay local). Its
// session key is random per run; the spec grants administrators through the operator CLI's commands, never through the console.
const adminHarness = process.env.FLOFI_ADMIN_E2E === 'LOOPBACK_ONLY';
if (process.env.FLOFI_ADMIN_E2E && !adminHarness) throw new Error('Admin E2E permits only the loopback database');
// BUILD-CHAT-LEARNING-001: the Copilot's learning (private memory, global glossary) on the same kind of disposable LOOPBACK database, with a
// random per-run learning secret; the Copilot answers only from committed replay recordings.
const learningHarness = process.env.FLOFI_LEARNING_E2E === 'LOOPBACK_ONLY';
if (process.env.FLOFI_LEARNING_E2E && !learningHarness) throw new Error('Learning E2E permits only the loopback database');
if (learningHarness && process.env.FLOFI_COPILOT !== 'replay') throw new Error('Learning E2E needs FLOFI_COPILOT=replay');
if ((cloudRuntime || adminHarness || learningHarness) && !process.env.FLOFI_E2E_DATABASE_URL) {
  const server = new URL(process.env.TEST_DATABASE_URL ?? 'invalid:');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(server.hostname)) throw new Error('Cloud runtime E2E needs a loopback TEST_DATABASE_URL');
  server.pathname = `/flofi_e2e_${Date.now()}_${process.pid}`;
  // Test workers inherit it, so the setup, the server and the spec share one database.
  process.env.FLOFI_E2E_DATABASE_URL = server.href;
}

// The real estimate API and public-swap service read only a synthetic HTTPS loopback provider in acceptance.
const swapReadHarness = process.env.FLOFI_SWAP_READ_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.FLOFI_SWAP_READ_E2E && !swapReadHarness) throw Error('Swap read E2E permits only the MOCKED loopback harness');
if (process.env.FLOFI_SWAP_EXECUTION_E2E && (!swapReadHarness || process.env.FLOFI_SWAP_EXECUTION_E2E !== 'MOCKED_LOOPBACK_ONLY')) throw Error('Swap execution E2E requires the MOCKED loopback read harness');
let swapReadEnv: Record<string, string> = {};
if (swapReadHarness) {
  if (!cloudRuntime) throw Error('Swap read E2E requires disposable PostgreSQL');
  const directory = mkdtempSync(join(tmpdir(), 'flofi-swap-read-')), certificate = join(directory, 'cert.pem');
  const generated = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(directory, 'key.pem'), '-out', certificate], { stdio: 'pipe' });
  if (generated.status !== 0) throw Error('READ_HARNESS_CERTIFICATE_FAILED');
  process.env.FLOFI_SWAP_READ_TLS = directory;
  swapReadEnv = { NODE_EXTRA_CA_CERTS: certificate, GRYLOO_PUBLIC_TESTNET: 'record',
    GRYLOO_BASE_SEPOLIA_RPC_URL: 'https://127.0.0.1:8558/base', GRYLOO_ETHEREUM_SEPOLIA_RPC_URL: 'https://127.0.0.1:8558/ethereum' };
}
// BUILD-MCP-002: consumer OAuth, the MCP App test host, /approve and the owner's existing flows on disposable PostgreSQL.
// Loopback chains, a random per-run OAuth secret and a test invite only; no public broadcast.
const mcpHarness = process.env.GRYLOO_MCP_E2E === 'EMBEDDED_LOOPBACK_ONLY';
if (process.env.GRYLOO_MCP_E2E && !mcpHarness) throw new Error('MCP E2E permits only the embedded loopback runtime');
if (mcpHarness && !process.env.FLOFI_E2E_DATABASE_URL) {
  const server = new URL(process.env.TEST_DATABASE_URL ?? 'invalid:');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(server.hostname)) throw new Error('MCP E2E needs a loopback TEST_DATABASE_URL');
  server.pathname = `/flofi_e2e_${Date.now()}_${process.pid}`;
  process.env.FLOFI_E2E_DATABASE_URL = server.href;
}
// BUILD-DEVELOPER-001: the Developer API on the same embedded loopback harness (its database and MOCKED router chains), with loopback
// webhooks only. Per-run secrets generated here are inherited by the workers: the operator CLI digests keys with the developer secret
// and the scheduler call presents the dispatch token. Keys exist only in mode-0600 files under the run's temporary directory.
const developerConsoleHarness = mcpHarness && process.env.FLOFI_E2E_DEVELOPER_CONSOLE === '1';
if (developerConsoleHarness) process.env.FLOFI_E2E_SESSION_SECRET ??= randomBytes(32).toString('hex');
if (mcpHarness) {
  process.env.FLOFI_E2E_DEVELOPER_SECRET ??= randomBytes(32).toString('hex');
  process.env.FLOFI_E2E_DEVELOPER_DISPATCH_TOKEN ??= randomBytes(24).toString('base64url');
}
const mcpServerEnv = mcpHarness ? { FLOFI_RUNTIME: 'embedded', DATABASE_URL: process.env.FLOFI_E2E_DATABASE_URL!, FLOFI_MCP: 'enabled', FLOFI_MCP_OAUTH: 'enabled',
  FLOFI_PUBLIC_ORIGIN: E2E_APP_ORIGIN, FLOFI_MCP_OAUTH_SECRET: randomBytes(32).toString('hex'), FLOFI_MCP_OAUTH_DCR: 'enabled',
  FLOFI_MCP_OAUTH_ACCESS: process.env.FLOFI_MCP_OAUTH_ACCESS ?? 'invite',
  FLOFI_MCP_OAUTH_INVITES: createHash('sha256').update(MCP_E2E_INVITE).digest('hex'), FLOFI_MCP_INFRAME_WALLET_HOSTS: 'flofi-e2e-host',
  ...(developerConsoleHarness ? { FLOFI_DEVELOPER_CONSOLE: 'enabled', FLOFI_DEVELOPER_CONSOLE_TEST_KEYS: 'ALLOW_LOCAL_ONLY',
    FLOFI_SESSION_SECRET: process.env.FLOFI_E2E_SESSION_SECRET! } : {}),
  FLOFI_DEVELOPER: 'enabled', FLOFI_DEVELOPER_SECRET: process.env.FLOFI_E2E_DEVELOPER_SECRET!, FLOFI_DEVELOPER_WEBHOOK_LOOPBACK: 'ALLOW_LOCAL_ONLY',
  FLOFI_DEVELOPER_DISPATCH_TOKEN_SHA256: createHash('sha256').update(process.env.FLOFI_E2E_DEVELOPER_DISPATCH_TOKEN!).digest('hex'),
  GRYLOO_ROUTER_TESTNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_SOLANA_DEVNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY' } : {};

// BUILD-CHANNELS-001: the channels' /approve paths, on the MCP embedded loopback harness (its database, chains and lending harness):
// WhatsApp with the FIXTURE provider (nothing is ever sent to Meta), Telegram against the loopback Bot API double on 8559 (nothing
// reaches Telegram), and the scheduled dispatch behind a per-run bearer. Per-run secrets are generated here and inherited by the
// workers, which sign or authenticate webhook deliveries with them. So are the synthetic chat users: a run never continues a
// conversation an earlier run left in a reused database.
const channelHarness = process.env.GRYLOO_CHANNEL_E2E === CHANNEL_E2E;
if (process.env.GRYLOO_CHANNEL_E2E && !channelHarness) throw new Error('Channel E2E permits only the fixture provider on loopback');
if (channelHarness && !mcpHarness) throw new Error('Channel E2E runs on the MCP embedded loopback harness (GRYLOO_MCP_E2E=EMBEDDED_LOOPBACK_ONLY)');
if (channelHarness) {
  process.env.FLOFI_E2E_WHATSAPP_APP_SECRET ??= randomBytes(16).toString('hex');
  process.env.FLOFI_E2E_WHATSAPP_VERIFY_TOKEN ??= randomBytes(24).toString('base64url');
  process.env.FLOFI_E2E_CHANNEL_SECRET ??= randomBytes(32).toString('hex');
  process.env.FLOFI_E2E_TELEGRAM_TOKEN ??= `7000000001:${randomBytes(30).toString('base64url').slice(0, 35)}`;
  process.env.FLOFI_E2E_TELEGRAM_WEBHOOK_SECRET ??= randomBytes(32).toString('base64url');
  process.env.FLOFI_E2E_CHANNEL_DISPATCH_TOKEN ??= randomBytes(24).toString('base64url');
  process.env.FLOFI_E2E_WHATSAPP_USER ??= `BR.FLOFIE2E${randomBytes(8).toString('hex').toUpperCase()}`;
  process.env.FLOFI_E2E_TELEGRAM_USER ??= String(900_000_000 + randomBytes(4).readUInt32BE() % 99_999_000);
}
const channelServerEnv = channelHarness ? channelE2eEnv() : {};

// BUILD-AUTOMATION-001: Automations on the embedded PostgreSQL runtime with the FIXTURE price source (a per-run JSON file under /tmp the
// specs rewrite; never a live price provider), the deterministic test clock (refused on any hosted deployment) and the bearer-only
// scheduler endpoint. Per-run secrets are generated here and inherited by the workers. No price provider, chat or chain is contacted.
const automationHarness = process.env.GRYLOO_AUTOMATION_E2E === 'FIXTURE_LOOPBACK_ONLY';
if (process.env.GRYLOO_AUTOMATION_E2E && !automationHarness) throw new Error('Automation E2E permits only the fixture price source on loopback');
if (automationHarness && !cloudRuntime && !mcpHarness) throw new Error('Automation E2E runs on an embedded loopback runtime');
if (automationHarness) {
  process.env.FLOFI_E2E_AUTOMATION_SECRET ??= randomBytes(32).toString('hex');
  process.env.FLOFI_E2E_AUTOMATION_DISPATCH_TOKEN ??= randomBytes(24).toString('base64url');
  process.env.FLOFI_E2E_AUTOMATION_PRICES ??= join(mkdtempSync('/tmp/flofi-automation-e2e-'), 'prices.json');
  // ADR-0014: scheduled Solana payments, on the spec's own Solana double (127.0.0.1:8591) and a key of this run. Offered only once the spec applies optional migration 0052.
  process.env.FLOFI_E2E_SCHEDULED_PAYMENTS_KEY ??= randomBytes(32).toString('base64');
}
const automationServerEnv = automationHarness ? { FLOFI_SCHEDULED_PAYMENTS: 'enabled', FLOFI_SCHEDULED_PAYMENTS_KEY: process.env.FLOFI_E2E_SCHEDULED_PAYMENTS_KEY!, FLOFI_SCHEDULED_PAYMENTS_TEST_RPC: 'http://127.0.0.1:8591/', FLOFI_AUTOMATIONS: 'enabled', FLOFI_AUTOMATION_SECRET: process.env.FLOFI_E2E_AUTOMATION_SECRET!,
  FLOFI_PUBLIC_ORIGIN: E2E_APP_ORIGIN, FLOFI_AUTOMATION_TEST_CLOCK: 'enabled', FLOFI_AUTOMATION_PRICE_SOURCE: 'fixture',
  FLOFI_AUTOMATION_PRICE_FIXTURE: process.env.FLOFI_E2E_AUTOMATION_PRICES!,
  FLOFI_AUTOMATION_DISPATCH_TOKEN_SHA256: createHash('sha256').update(process.env.FLOFI_E2E_AUTOMATION_DISPATCH_TOKEN!).digest('hex') } : {};

// BUILD-AUTOMATION-002: delegated execution on the automation harness, against the MOCKED loopback chain doubles (127.0.0.1:8560), a WebAuthn
// virtual authenticator and disposable session signers in a per-run directory under /tmp (mode-0600 keys, never committed). WebAuthn refuses
// IP-address RP ids, so passkeys are bound to http://localhost:<app port>, the same server. No public chain or provider is contacted.
const delegationHarness = process.env.GRYLOO_DELEGATION_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.GRYLOO_DELEGATION_E2E && !delegationHarness) throw new Error('Delegation E2E permits only the MOCKED loopback chains');
if (delegationHarness && !automationHarness) throw new Error('Delegation E2E runs on the automation harness');
if (delegationHarness) {
  process.env.FLOFI_E2E_DELEGATION_DISPATCH_TOKEN ??= randomBytes(24).toString('base64url');
  process.env.FLOFI_E2E_DELEGATED_SIGNER_DIR ??= mkdtempSync('/tmp/flofi-delegation-e2e-');
  // ADR-0012: automation wallets, at the MOCKED loopback Privy stand-in (127.0.0.1:8581) and on the harness's own Base. The app, its secret and FloFi's authorization key are of this run, in memory only.
  process.env.FLOFI_E2E_PRIVY_APP_ID ??= `cme2e${randomBytes(10).toString('hex')}`;
  process.env.FLOFI_E2E_PRIVY_APP_SECRET ??= randomBytes(24).toString('hex');
  process.env.FLOFI_E2E_PRIVY_AUTHORIZATION_KEY ??= generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
}
const automationWalletServerEnv = delegationHarness ? { NEXT_PUBLIC_PRIVY_APP_ID: process.env.FLOFI_E2E_PRIVY_APP_ID!, PRIVY_APP_SECRET: process.env.FLOFI_E2E_PRIVY_APP_SECRET!, PRIVY_API_URL: 'http://127.0.0.1:8581', FLOFI_PRIVY_E2E: 'MOCKED_LOOPBACK_ONLY',
  FLOFI_AUTOMATION_WALLETS: 'enabled', FLOFI_AUTOMATION_WALLET_CHAINS: 'eip155:8453', FLOFI_AUTOMATION_WALLET_SWAPS: 'enabled', FLOFI_AUTOMATION_WALLET_SIGNER_ID: 'signerflofi0000000000001', FLOFI_AUTOMATION_WALLET_KEY: process.env.FLOFI_E2E_PRIVY_AUTHORIZATION_KEY! } : {};
const delegationServerEnv = delegationHarness ? { FLOFI_DELEGATION: 'enabled', FLOFI_DELEGATION_HARNESS: 'MOCKED_LOOPBACK_ONLY',
  FLOFI_DELEGATION_HARNESS_URL: 'http://127.0.0.1:8560', FLOFI_PASSKEY_ORIGIN: `http://localhost:${E2E_APP_PORT}`, FLOFI_DELEGATED_SIGNER: 'local-disposable',
  FLOFI_DELEGATED_SIGNER_DIR: process.env.FLOFI_E2E_DELEGATED_SIGNER_DIR!, FLOFI_DELEGATED_EXECUTION: 'enabled',
  FLOFI_DELEGATION_DISPATCH_TOKEN_SHA256: createHash('sha256').update(process.env.FLOFI_E2E_DELEGATION_DISPATCH_TOKEN!).digest('hex') } : {};

// BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: workflow runs on an embedded loopback runtime also serve the Editor's "Run workflow", whose requester is
// the signed-in FloFi account: a per-run session secret (generated here in memory, never written; workers inherit it) seals the account session the
// spec leaves, and approval links point to this app's own loopback origin.
const workflowRunsHarness = process.env.FLOFI_WORKFLOW_RUNS === 'enabled' && (cloudRuntime || mcpHarness);
if (workflowRunsHarness) process.env.FLOFI_E2E_SESSION_SECRET ??= randomBytes(32).toString('hex');
const workflowRunsServerEnv = workflowRunsHarness ? { FLOFI_SESSION_SECRET: process.env.FLOFI_E2E_SESSION_SECRET!, FLOFI_PUBLIC_ORIGIN: E2E_APP_ORIGIN } : {};

// P0 universal execution: user-funded execution groups (the Editor's whole-workflow Review and Authorize, EIP-5792 wallet batches) on the MOCKED
// loopback Base chain double at https://127.0.0.1:8567 (e2e/user-funded-chain-serve.ts), with the per-run certificate of the read harness. The
// browser's wallet is the spec's own double; nothing reaches a public network. A read RPC for user-funded groups, a bundler or a delegation RPC
// inherited from the shell is refused outright (Playwright passes process.env to the app server), and without this harness the feature is off.
const userFundedHarness = process.env.FLOFI_USER_FUNDED_E2E === 'MOCKED_LOOPBACK_ONLY';
if (process.env.FLOFI_USER_FUNDED_E2E && !userFundedHarness) throw new Error('User-funded E2E permits only the MOCKED loopback harness');
if (userFundedHarness && (!swapReadHarness || !baseMainnetHarness || !workflowRunsHarness))
  throw new Error('User-funded E2E needs the swap-read TLS harness, the Base mainnet harness and workflow runs on the loopback runtime');
for (const key of Object.keys(process.env)) if (/^FLOFI_(USER_FUNDED_RPC|BUNDLER_RPC|DELEGATION_RPC)_/.test(key)) throw new Error(`Browser E2E refuses an inherited ${key}`);
// BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the single-card profile only (FLOFI_E2E_SINGLE_CARD), on the user-funded harness above. Its disposable
// database is migrated through this build's certified forward migrations up to `workflow_run_purge` (e2e/cloud-runtime-setup.ts: as an operator release
// leaves it, each fixture checked against the certificate's SHA-256), and its server runs as a deployment does — without the local-fork Mode A runtime
// (never enabled on a hosted deployment), so a Base USDC ⇄ WETH card is the shared owner-wallet catalog swap there, as in production. Every other
// profile, editor-wallet-batch included, keeps the shipped schema and the local-fork runtime.
const singleCardHarness = process.env.FLOFI_E2E_SINGLE_CARD === 'MOCKED_LOOPBACK_ONLY';
if (process.env.FLOFI_E2E_SINGLE_CARD && !singleCardHarness) throw new Error('Single-card E2E permits only the MOCKED loopback harness');
if (singleCardHarness && !userFundedHarness) throw new Error('Single-card E2E runs on the MOCKED user-funded harness (FLOFI_USER_FUNDED_E2E)');
const userFundedServerEnv: Record<string, string> = userFundedHarness ? { FLOFI_USER_FUNDED_EXECUTION: 'enabled', FLOFI_USER_FUNDED_CHAINS: 'eip155:8453',
  FLOFI_USER_FUNDED_RPC_8453: 'https://127.0.0.1:8567/rpc/8453', FLOFI_EDITOR_HANDOFF_MAINNET_NETWORKS: 'base' } : { FLOFI_USER_FUNDED_EXECUTION: 'disabled' };

// BUILD-COPILOT-001: the Copilot runs in browser tests only on committed replay answers; a live model is never called from tests.
const copilot = process.env.FLOFI_COPILOT;
if (copilot !== undefined && copilot !== 'off' && copilot !== 'replay') throw new Error('Copilot E2E permits only FLOFI_COPILOT=replay');

// BUILD-FLOFI-CI-ARCHITECTURE-002: only the guarded runner's diagnostic render after a screenshot difference sets FLOFI_CANDIDATE_BASELINES.
// Snapshots then live under that empty directory with the e2e/ layout, so every screenshot of the failed tests is written instead of
// compared and the committed baselines are neither read nor written. Certifying runs never set it (scripts/guarded-release-browser.mjs).
const candidateBaselines = process.env.FLOFI_CANDIDATE_BASELINES;
if (candidateBaselines !== undefined && !candidateBaselines.startsWith('/')) throw new Error('FLOFI_CANDIDATE_BASELINES must be absolute');

export default defineConfig({
  testDir: './e2e',
  ...(candidateBaselines ? { snapshotPathTemplate: `${candidateBaselines}/{testFileDir}/{testFileName}-snapshots/{arg}{-projectName}{-snapshotSuffix}{ext}` } : {}),
  ...(cloudRuntime || mcpHarness || adminHarness || learningHarness ? { globalSetup: './e2e/cloud-runtime-setup.ts' } : {}),
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000, toHaveScreenshot: { animations: 'disabled', caret: 'hide', maxDiffPixels: 0 } },
  reporter: 'list',
  use: {
    baseURL: E2E_APP_ORIGIN, storageState: returningVisitor(E2E_APP_ORIGIN),
    browserName: 'chromium',
    headless: true,
    launchOptions: { executablePath },
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    reducedMotion: 'reduce',
    locale: 'en-US',
    serviceWorkers: 'block',
    // A failing test leaves a screenshot (no cost on a pass). Traces stay off: recording them on every run costs ~26% browser time; the
    // guarded runner re-runs a failed test once with a trace instead (scripts/guarded-release-browser.mjs).
    video: 'off', trace: 'off', screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium' }],
  webServer: [...(swapReadHarness ? [{ command: 'node e2e/public-swap-read-serve.ts', url: 'https://127.0.0.1:8558', ignoreHTTPSErrors: true, reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(supplyHarness ? [{ command: 'node e2e/supply-harness.mjs --serve', url: 'http://127.0.0.1:8549', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(lendingHarness || mcpHarness ? [{ command: 'node e2e/lending-harness.mjs --serve', url: 'http://127.0.0.1:8554', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(jupiterHarness ? [{ command: 'node e2e/jupiter-harness.mjs --serve', url: 'http://127.0.0.1:8551', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(marketHarness ? [{ command: 'node e2e/coingecko-harness.mjs --serve', url: 'http://127.0.0.1:8572', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(devnetHarness || mcpHarness ? [{ command: 'node e2e/solana-devnet-harness.mjs --serve', url: 'http://127.0.0.1:8552', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(robinhoodHarness || cloudRuntime ? [{ command: 'node e2e/robinhood-transfer-harness.mjs --serve', url: 'http://127.0.0.1:8553', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(uniswapHarness ? [{ command: 'node e2e/uniswap-liquidity-serve.ts', url: 'http://127.0.0.1:8556', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(routerHarness || routerTestnetHarness || mcpHarness ? [{ command: 'node e2e/router-serve.ts', url: 'http://127.0.0.1:8557', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(universalHarness ? [{ command: 'node e2e/universal-serve.ts', url: 'http://127.0.0.1:8566', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(cardHarness ? [{ command: 'node e2e/card-provider-harness.mjs --serve', url: 'http://127.0.0.1:8555/__harness/health', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(channelHarness ? [{ command: 'node e2e/telegram-bot-serve.ts', url: 'http://127.0.0.1:8559/__flofi/calls', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(delegationHarness ? [{ command: 'node e2e/delegation-chain-serve.ts', url: 'http://127.0.0.1:8560', reuseExistingServer: false, timeout: 30_000 },
      { command: 'node e2e/privy-emulator.ts', url: 'http://127.0.0.1:8581/health', reuseExistingServer: false, timeout: 30_000, env: { FLOFI_PRIVY_E2E_APP_ID: process.env.FLOFI_E2E_PRIVY_APP_ID!, FLOFI_PRIVY_E2E_APP_SECRET: process.env.FLOFI_E2E_PRIVY_APP_SECRET!,
        FLOFI_PRIVY_E2E_AUTHORIZATION_KEY: process.env.FLOFI_E2E_PRIVY_AUTHORIZATION_KEY! } }] : []),
    ...(robinhoodMainnetHarness ? [{ command: 'node e2e/robinhood-mainnet-serve.ts', url: 'http://127.0.0.1:8561', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(baseMainnetHarness ? [{ command: 'node e2e/base-mainnet-serve.ts', url: 'http://127.0.0.1:8562', reuseExistingServer: false, timeout: 30_000 }] : []),
    ...(userFundedHarness ? [{ command: 'node e2e/user-funded-chain-serve.ts', url: 'https://127.0.0.1:8567', ignoreHTTPSErrors: true, reuseExistingServer: false, timeout: 30_000 }] : []), {
    command: modeA === 'synthetic' ? 'node e2e/fork/offline-rehearsal.mjs --serve-synthetic' : 'node e2e/fork/owner-recording.mjs serve-replay',
    url: `http://127.0.0.1:${E2E_PORTS.health}`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { GRYLOO_MODE_A_RUNTIME: runtime, GRYLOO_ANVIL_BIN: anvil,
      ...(modeA === 'replay' && process.env.GRYLOO_MODE_A_TRANSCRIPT ? { GRYLOO_MODE_A_TRANSCRIPT: process.env.GRYLOO_MODE_A_TRANSCRIPT } : {}),
      ...(modeA === 'replay' && process.env.GRYLOO_MODE_A_SYNTHETIC_PINS ? { GRYLOO_MODE_A_SYNTHETIC_PINS: process.env.GRYLOO_MODE_A_SYNTHETIC_PINS } : {}) },
  }, {
    command: 'pnpm --filter @defi-workflow-engine/reference-dapp start',
    url: E2E_APP_ORIGIN,
    reuseExistingServer: false,
    timeout: 60_000,
    // `next start` listens on PORT; FLOFI_E2E_APP_PORT isolates CI from another server on 3000 (release default 3108).
    env: { FLOFI_ENGINEERING_UI: 'LOOPBACK_ONLY', ...e2eNetworkScopeEnv(), PORT: String(E2E_APP_PORT), NEXT_TELEMETRY_DISABLED: '1', PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', GRYLOO_BASE_OBSERVATION: 'replay',
      ...(supplyHarness ? { GRYLOO_SUPPLY_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_SUPPLY_JOURNAL: supplyJournal } : {}),
      ...(lendingHarness ? { GRYLOO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_SUPPLY_JOURNAL: lendingJournal } : {}),
      ...(jupiterHarness ? { GRYLOO_JUPITER_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_JUPITER_JOURNAL: jupiterJournal } : {}),
      ...(marketHarness ? { FLOFI_COINGECKO_HARNESS: 'MOCKED_LOOPBACK_ONLY', COINGECKO_API_PLAN: 'pro' } : {}),
      ...(devnetHarness ? { GRYLOO_SOLANA_DEVNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_SOLANA_DEVNET_JOURNAL: devnetJournal,
        GRYLOO_ORCA_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_ORCA_MAINNET_JOURNAL: orcaMainnetJournal } : {}),
      ...(orcaPositionsHarness ? { GRYLOO_METEORA_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_METEORA_MAINNET_JOURNAL: meteoraJournal } : {}),
      ...(solanaLendingHarness ? { GRYLOO_KAMINO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_KAMINO_LENDING_JOURNAL: kaminoLendingJournal,
        GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_JUPITER_LEND_JOURNAL: jupiterLendJournal } : {}),
      ...(robinhoodHarness ? { GRYLOO_ROBINHOOD_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_ROBINHOOD_JOURNAL: robinhoodJournal } : {}),
      ...(robinhoodMainnetHarness ? { GRYLOO_ROBINHOOD_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_ROBINHOOD_JOURNAL: robinhoodMainnetJournal } : {}),
      ...(baseMainnetHarness ? { GRYLOO_BASE_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_BASE_JOURNAL: baseMainnetJournal } : {}),
      ...(uniswapHarness ? { GRYLOO_UNISWAP_LIQUIDITY_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_UNISWAP_LIQUIDITY_JOURNAL: uniswapJournal } : {}),
      ...(routerHarness ? { GRYLOO_ROUTER_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_ROUTER_JOURNAL: routerJournal } : {}),
      ...(routerTestnetHarness ? { GRYLOO_ROUTER_TESTNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_ROUTER_TESTNET_JOURNAL: routerTestnetJournal } : {}),
      ...(universalHarness ? { GRYLOO_UNIVERSAL_ROUTER_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_UNIVERSAL_ROUTER_JOURNAL: universalJournal } : {}),
      ...(copilot === 'replay' ? { FLOFI_COPILOT: 'replay' } : {}),
      // The payment provider's server-only App ID is present (payments stay off) so the card spec can prove it is never served.
      // BUILD-FLOFI-PRIVY-UX-001: card entry runs on the card origin (the same server under `localhost`), never on the product origin.
      ...(cardHarness ? { GRYLOO_CARD_HARNESS: 'MOCKED_LOOPBACK_ONLY', WOOVI_APP_ID: SERVER_ONLY_WOOVI_APP_ID, WOOVI_ENVIRONMENT: 'sandbox',
        FLOFI_PUBLIC_ORIGIN: E2E_APP_ORIGIN, FLOFI_CARD_ORIGIN: E2E_CARD_ORIGIN } : {}),
      ...(cloudRuntime ? { FLOFI_RUNTIME: 'embedded', DATABASE_URL: process.env.FLOFI_E2E_DATABASE_URL!, GRYLOO_ROBINHOOD_HARNESS: 'MOCKED_LOOPBACK_ONLY' } : {}),
      ...(adminHarness ? { DATABASE_URL: process.env.FLOFI_E2E_DATABASE_URL!, DATABASE_ADMIN_URL: process.env.FLOFI_E2E_DATABASE_URL!, FLOFI_ADMIN: 'enabled', FLOFI_ADMIN_SESSION_SECRET: randomBytes(32).toString('hex') } : {}),
      // BUILD-CHAT-LEARNING-002: persistent automatic learning under the consent basis (the spec opts in through Privacy & memory).
      ...(learningHarness ? { DATABASE_URL: process.env.FLOFI_E2E_DATABASE_URL!, FLOFI_LEARNING: 'enabled', FLOFI_LEARNING_SECRET: randomBytes(32).toString('hex'),
        FLOFI_LEARNING_AUTOMATIC: 'consent' } : {}),
      ...mcpServerEnv, ...swapReadEnv,
      ...channelServerEnv, ...automationServerEnv, ...delegationServerEnv, ...automationWalletServerEnv, ...workflowRunsServerEnv, ...userFundedServerEnv,
      // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the single-card profile's server has no local-fork Mode A runtime (see `singleCardHarness`).
      ...(singleCardHarness ? { GRYLOO_MODE_A: 'off' }
        : { GRYLOO_MODE_A: 'fork', GRYLOO_MODE_A_PROFILE: join(runtime, 'profile.json'), GRYLOO_MODE_A_JOURNAL: join(runtime, 'journal') }) },
  }],
});
