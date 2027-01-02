// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: who turns fiat money into crypto (and, later, crypto into fiat money) for a person, and what FloFi may ask of each. One row for each provider.
 *
 * A row says what FloFi asks for and never that it can be had now: `availability: 'QUOTE'` means that only the provider's own answer, for this amount, method, asset, network and wallet, makes a purchase
 * possible. FloFi holds no fiat money, charges nothing here and keeps no identity document: the provider takes the payment and identifies the payer on its own page.
 *
 * What a next provider needs (Nora: docs/deploy/RAMP.md): a row, its flag, something that turns its statuses into `RampSignal` (`operation.ts`), and, in the dialog, how its payment is opened and what its page
 * shows (`appv2/add-funds.tsx` knows MoonPay's). The record, the reconciliation on chain and the chat's choice read only this file. Pure: read by the page and by the server alike.
 */
import { baseAssetRegistry, JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';

export type RampDirection = 'ON' | 'OFF';
export type RampEnvironment = 'sandbox' | 'production';
export const RAMP_FIAT = ['BRL'] as const;
export type RampFiat = (typeof RAMP_FIAT)[number];
export const RAMP_METHODS = ['PIX'] as const;
export type RampMethod = (typeof RAMP_METHODS)[number];
/** An exact asset on an exact network: the identity a delivery is checked against, never a symbol. */
export type RampRoute = { readonly id: string; readonly network: string; readonly networkName: string; readonly ecosystem: 'evm' | 'solana'; readonly asset: string; readonly symbol: string; readonly decimals: number };
export type RampProvider = {
  readonly id: string; /** As the person is told. */ readonly name: string;
  readonly directions: readonly RampDirection[]; readonly fiat: readonly RampFiat[]; readonly methods: readonly RampMethod[]; readonly routes: readonly RampRoute[];
  /** Where it is known that a combination can be bought now. QUOTE: only from a live answer of the provider. */ readonly availability: 'QUOTE';
  /** What the provider tells FloFi before the payment. What it does not tell is never estimated: its own page shows it. */ readonly discloses: { readonly receives: boolean; readonly fees: boolean; readonly limits: boolean };
  /** Who can read what became of a payment. BROWSER: only the person's own session with the provider, so it is a hint. The chain decides what arrived either way. */ readonly status: 'BROWSER' | 'SERVER';
  /** The variable that turns it on, for one environment. */ readonly flag: string;
};

const baseUsdc = baseAssetRegistry.USDC.asset;
if (!('address' in baseUsdc)) throw new Error('RAMP_ASSET_INVALID');
const BASE_USDC: RampRoute = Object.freeze({ id: 'base-usdc', network: baseUsdc.chainId, networkName: 'Base', ecosystem: 'evm', asset: baseUsdc.address, symbol: 'USDC', decimals: baseUsdc.decimals });
const SOLANA_USDC: RampRoute = Object.freeze({ id: 'solana-usdc', network: JUPITER_SOLANA_MAINNET.chain, networkName: 'Solana', ecosystem: 'solana', asset: SOLANA_MAINNET_TOKENS.USDC.mint, symbol: 'USDC', decimals: SOLANA_MAINNET_TOKENS.USDC.decimals });

export const PRIVY_MOONPAY = 'privy-moonpay';
export const RAMP_PROVIDERS: readonly RampProvider[] = Object.freeze([
  // MoonPay through Privy's on-ramp (`privy-moonpay.ts`). Privy's quotes carry no rate, fee or net amount, so none is shown here.
  Object.freeze({ id: PRIVY_MOONPAY, name: 'MoonPay', directions: ['ON'], fiat: ['BRL'], methods: ['PIX'], routes: [BASE_USDC, SOLANA_USDC], availability: 'QUOTE',
    discloses: { receives: false, fees: false, limits: false }, status: 'BROWSER', flag: 'FLOFI_RAMP_PRIVY_MOONPAY' } satisfies RampProvider),
]);

/** What a person asks for, in the terms every provider shares. What is null was not said. */
export type RampWish = { readonly direction: RampDirection; readonly fiat: string | null; readonly method: string | null; readonly symbol: string | null; readonly network: string | null };
export type RampOffer = { readonly provider: RampProvider; readonly fiat: RampFiat; readonly method: RampMethod; readonly routes: readonly RampRoute[] };
export type RampChoice = { readonly offers: readonly RampOffer[] } | { readonly offers: readonly []; /** The first thing asked for that no provider here has. */ readonly missing: 'DIRECTION' | 'FIAT' | 'METHOD' | 'ASSET' | 'NETWORK' };
/** The providers that take all of a wish, in the order of the registry. Nothing asked for is ever replaced: the first part nobody has is named instead. */
export function rampChoice(wish: RampWish, providers: readonly RampProvider[]): RampChoice {
  let left = providers.filter(provider => provider.directions.includes(wish.direction));
  if (!left.length) return { offers: [], missing: 'DIRECTION' };
  left = left.filter(provider => wish.fiat === null || (provider.fiat as readonly string[]).includes(wish.fiat));
  if (!left.length) return { offers: [], missing: 'FIAT' };
  left = left.filter(provider => wish.method === null || (provider.methods as readonly string[]).includes(wish.method));
  if (!left.length) return { offers: [], missing: 'METHOD' };
  const has = (test: (route: RampRoute) => boolean) => left.some(provider => provider.routes.some(test));
  const asset = (route: RampRoute) => wish.symbol === null || route.symbol === wish.symbol, network = (route: RampRoute) => wish.network === null || route.networkName.toUpperCase() === wish.network.toUpperCase();
  if (!has(asset)) return { offers: [], missing: 'ASSET' };
  if (!has(route => asset(route) && network(route))) return { offers: [], missing: 'NETWORK' };
  return { offers: left.flatMap(provider => { const routes = provider.routes.filter(route => asset(route) && network(route));
    return routes.length ? [{ provider, fiat: (wish.fiat ?? provider.fiat[0]!) as RampFiat, method: (wish.method ?? provider.methods[0]!) as RampMethod, routes }] : []; }) };
}
export const rampProvider = (id: string): RampProvider | null => RAMP_PROVIDERS.find(provider => provider.id === id) ?? null;
export const rampRoute = (provider: RampProvider, id: string): RampRoute | null => provider.routes.find(route => route.id === id) ?? null;
/** The route of a stored operation, by its exact network and asset. */
export const rampRouteOf = (network: string, asset: string): RampRoute | null => RAMP_PROVIDERS.flatMap(provider => provider.routes).find(route => route.network === network && route.asset === asset) ?? null;
