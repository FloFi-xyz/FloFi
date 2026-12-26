// SPDX-License-Identifier: AGPL-3.0-only
// The card and payment provider secrets stay on the server: no browser module can import a provider adapter or read its keys.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(join(dir, entry.name)) : /\.(?:ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []);
const source = files(SRC).map(path => ({ path: relative(SRC, path), text: readFileSync(path, 'utf8') }));
const browser = source.filter(file => /^\s*(?:\/\/[^\n]*\n\s*)*['"]use client['"]/.test(file.text) || /^(?:components|state|wallet)\//.test(file.path));
const PROVIDER_MODULES = ['card-binding', 'card-provider', 'mercado-pago-card-provider', 'woovi-pix-adapter', 'payment-adapter', 'payment-execution', 'payment-service',
  'payment-flow-service', 'payment-runtime', 'payment-webhook'];

describe('provider credentials never reach the browser', () => {
  it('lets browser modules import provider modules for types only', () => {
    expect(browser.length).toBeGreaterThan(40);
    const offending = browser.flatMap(file => [...file.text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)]
      .filter(match => PROVIDER_MODULES.some(name => match[1]!.endsWith(`/server/${name}`) || match[1]!.endsWith(`/server/${name}.ts`)))
      .map(match => `${file.path}: ${match[0]}`));
    expect(offending).toEqual([]);
  });
  it('names the server-only provider secrets only in server modules', () => {
    const named = source.filter(file => /MERCADO_PAGO_ACCESS_TOKEN|WOOVI_APP_ID/.test(file.text)).map(file => file.path).sort();
    // The Woovi fake names the variable for isolated server tests; it is never a browser module (checked below).
    expect(named).toEqual(['server/card-provider.ts', 'server/mercado-pago-card-provider.ts', 'server/woovi-pix-adapter.ts', 'test-utils/woovi-fake.ts']);
    // BUILD-FLOFI-PRIVY-UX-001: Privy's app id is public (NEXT_PUBLIC_PRIVY_APP_ID, handed to its React provider); its server secret never is.
    // ADR-0012: the Automations setup reads the person's Privy access token in the browser and sends it once to FloFi's server; that is not a provider secret.
    expect(browser.filter(file => /accessToken|appId|api\.woovi|api\.mercadopago\.com\/v1/.test(file.text) && file.path !== 'accounts/privy-client.tsx' && file.path !== 'components/automatic-setup.tsx').map(file => file.path)).toEqual([]);
    expect(source.filter(file => /PRIVY_APP_SECRET/.test(file.text)).map(file => file.path).sort()).toEqual(['accounts/privy-server.ts', 'delegation/config.ts']);
    expect(browser.filter(file => /appSecret|PRIVY_APP_SECRET|PRIVY_VERIFICATION_KEY/.test(file.text)).map(file => file.path)).toEqual([]);
  });
  it('keeps the 0x API key and transport on the server (BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003)', () => {
    // Only the configuration reader names the variable; the key travels as the `0x-api-key` header of the server transport alone.
    expect(source.filter(file => /FLOFI_ZEROX_API_KEY/.test(file.text)).map(file => file.path).sort()).toEqual(['gas-abstraction/config.ts', 'server/robinhood-mainnet.ts']);
    expect(source.filter(file => /'0x-api-key'/.test(file.text)).map(file => file.path)).toEqual(['server/zeroex-gasless/transport.ts']);
    expect(browser.filter(file => /api\.0x\.org|0x-api-key/.test(file.text)).map(file => file.path)).toEqual([]);
    // Browser modules may name the gasless records' types, never import the 0x transport, client or runtime.
    const imports = browser.flatMap(file => [...file.text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)]
      .filter(match => /zeroex-gasless\/|robinhood-mainnet/.test(match[1]!)).map(match => `${file.path}: ${match[0]}`));
    expect(imports).toEqual([]);
  });
  it('keeps the CoinGecko API key and its calls on the server (Build 10, V2 start market cards)', () => {
    // Only the server reader names the variable and CoinGecko's endpoints; the browser reads FloFi's own route and shares only the values' types.
    expect(source.filter(file => /COINGECKO_API_KEY|x-cg-(?:demo|pro)-api-key|api\.coingecko\.com/.test(file.text)).map(file => file.path)).toEqual(['server/market-overview.ts']);

    const imports = browser.flatMap(file => [...file.text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)]
      .filter(match => /server\/(?:market-(?:overview|asset|discovery)|coingecko-onchain|token-intelligence|portfolio-intelligence)/.test(match[1]!)).map(match => `${file.path}: ${match[0]}`));
    expect(imports).toEqual([]);
    // CG-001: the onchain provider takes the key from `coinGeckoConfig` and builds its URLs from the configured base alone.
    expect(source.filter(file => file.path === 'server/coingecko-onchain.ts' && /coinGeckoConfig\(env\)/.test(file.text)).length).toBe(1);
  });
  it('keeps the yield provider\'s host and key in one server module (BUILD-FLOFI-DEFI-INTELLIGENCE-001)', () => {
    expect(source.filter(file => /llama\.fi/.test(file.text)).map(file => file.path)).toEqual(['server/defillama-yields.ts']);
    // One module reads the key and one sends it. The automation worker only asks which mode is on, to say which conditions it can read.
    expect(source.filter(file => /env\.FLOFI_DEFILLAMA_API_KEY/.test(file.text)).map(file => file.path)).toEqual(['server/yield-provider-config.ts']);
    expect(source.filter(file => /yieldProviderConfig\b/.test(file.text)).map(file => file.path).sort()).toEqual(['server/defillama-yields.ts', 'server/yield-provider-config.ts']);
    // Everything else reads yields through the service, and the browser through FloFi's own answers.
    // The chat's test fixture builds the same client over a closed fetch, so tests read what the product reads; no module that ships imports it.
    expect(source.filter(file => /from\s+['"][^'"]*\/defillama-yields(?:\.ts)?['"]/.test(file.text)).map(file => file.path).sort()).toEqual(['server/yield-service.ts', 'test-utils/yield-chat-fixture.ts']);
    expect(source.filter(file => /['"][^'"]*\/yield-(?:chat|provider)-fixture(?:\.ts)?['"]/.test(file.text)).map(file => file.path)).toEqual(['test-utils/yield-chat-fixture.ts']);
    const imports = browser.flatMap(file => [...file.text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)]
      .filter(match => /server\/(?:defillama-yields|yield-service|aave-market-reads)/.test(match[1]!)).map(match => `${file.path}: ${match[0]}`));
    expect(imports).toEqual([]);
  });
});

describe('wallet provider calls FloFi never makes', () => {
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): Privy's SDKs and API also offer a signature over an opaque hash (the only one its Bitcoin wallets can give),
  // a signature or a signing key obtained with the person's own session, and the private key itself. Each would sign or reveal without the person seeing what:
  // blind signing or custody. No module, and no comment, needs to name them.
  it('names no raw-hash signature, no signing key taken from the person\'s session and no private key export, in the app or the backend', () => {
    const backend = files(join(SRC, '..', 'backend')).map(path => ({ path: relative(SRC, path), text: readFileSync(path, 'utf8') }));
    expect(backend.length).toBeGreaterThan(20);
    const refused = /\b(?:useSignRawHash|signRawHash|rawSign|raw_sign|user_jwts|authenticateWithJwt|useAuthorizationSignature|useGetWalletPrivateKey|exportPrivateKey)\b/;
    expect([...source, ...backend].filter(file => refused.test(file.text)).map(file => file.path)).toEqual([]);
  });
});
