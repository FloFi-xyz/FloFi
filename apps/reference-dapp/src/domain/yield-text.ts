// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03 to B06): what FloFi says of a yield market, once, for every surface that says it: the chat, Telegram and MCP. What can be done with it here, why
 * not, what makes its rate less comparable, what could not be read, and where a rate comes from and from when. Each sentence is written in both languages, because MCP returns both.
 *
 * Nothing here ranks or recommends. The external provider is named only while a deployment has it on, and never as FloFi's own reading. Pure: no read, clock or model.
 */
import { AAVE_V3_MARKETS, SOLANA_LENDING_PROFILES, solanaLendingAssetOf } from '@defi-workflow-engine/action-registry';
import { networkIdentity } from './network-registry.ts';
import { networkName } from './portfolio-snapshot-text.ts';
import { formatObservedAt } from './wallet-portfolio.ts';
import type { YieldComparisonFlag } from './yield-comparison.ts';
import { aaveSupplyExecution, knownYieldMarketId, solanaSupplyExecution, solanaYieldMarket } from './yield-execution.ts';
import { aaveYieldId, protocolNameOf, solanaLendingYieldId, type YieldExecution, type YieldMarket, type YieldMarketsResult, type YieldSourceStatus } from './yield-market.ts';

export type YieldLanguage = 'EN' | 'PT';
export type Words = { readonly EN: string; readonly PT: string };

// ── What FloFi can do, in words ────────────────────────────────────────────────────────────────────────────────────────────────────
const CLOSED: Readonly<Record<string, Words>> = Object.freeze({
  RESERVE_PAUSED: { EN: 'the protocol has paused this market', PT: 'o protocolo pausou este mercado' }, MARKET_PAUSED: { EN: 'the protocol has paused this market', PT: 'o protocolo pausou este mercado' },
  RESERVE_FROZEN: { EN: 'the protocol has frozen new deposits', PT: 'o protocolo congelou novos depósitos' }, RESERVE_INACTIVE: { EN: 'the protocol has made this market inactive', PT: 'o protocolo desativou este mercado' },
  RESERVE_NOT_ACTIVE: { EN: 'the protocol has made this market inactive', PT: 'o protocolo desativou este mercado' }, MARKET_EMERGENCY_MODE: { EN: 'the protocol is in emergency mode', PT: 'o protocolo está em modo de emergência' },
  SUPPLY_CAP_REACHED: { EN: 'the market reached its deposit limit', PT: 'o mercado atingiu o limite de depósitos' }, OPERATION_UNSUPPORTED: { EN: 'this market takes no deposit through FloFi', PT: 'este mercado não recebe depósitos pela FloFi' },
  RESERVE_IDENTITY_MISMATCH: { EN: 'FloFi could not confirm that this is the market it knows', PT: 'a FloFi não conseguiu confirmar que este é o mercado que ela conhece' },
  DEPLOYMENT_DISABLED: { EN: 'this FloFi does not offer it at the moment', PT: 'esta FloFi não o oferece no momento' }, DEPLOYMENT_NOT_READ: { EN: 'FloFi could not check whether it offers it now', PT: 'a FloFi não conseguiu verificar se o oferece agora' },
});
const CLOSED_OTHER: Words = { EN: 'the market takes no deposit now', PT: 'o mercado não recebe depósitos agora' };
const RESEARCH: Readonly<Record<Extract<YieldExecution, { kind: 'RESEARCH_ONLY' }>['reason'], Words>> = Object.freeze({
  PROTOCOL_NOT_INTEGRATED: { EN: 'FloFi has no integration with this protocol', PT: 'a FloFi não tem integração com este protocolo' }, NETWORK_NOT_SUPPORTED: { EN: 'FloFi does not execute on this network', PT: 'a FloFi não executa nesta rede' },
  MARKET_NOT_REGISTERED: { EN: 'FloFi knows the protocol, but not this market of it', PT: 'a FloFi conhece o protocolo, mas não este mercado dele' }, ASSET_NOT_REGISTERED: { EN: 'FloFi does not support this asset in the protocol', PT: 'a FloFi não aceita este ativo no protocolo' },
  IDENTITY_UNPROVEN: { EN: 'FloFi could not prove which market this is', PT: 'a FloFi não conseguiu provar qual é este mercado' },
});
/** Why FloFi cannot prepare a deposit in a market, as the end of a sentence; null when it can. */
export const whyNotExecutable = (execution: YieldExecution): Words | null => execution.kind === 'EXECUTABLE' ? null : execution.kind === 'CLOSED_NOW' ? CLOSED[execution.reason] ?? CLOSED_OTHER : RESEARCH[execution.reason];
/** The execution state in closed fields and in words. `request` is the sentence FloFi's own grammar reads; it asks for the amount. */
export function executionView(execution: YieldExecution) {
  if (execution.kind === 'EXECUTABLE') return { state: 'EXECUTABLE_IN_FLOFI' as const, action: execution.action, request: execution.request, words: {
    EN: 'Executable in FloFi: FloFi can prepare it, and only the owner’s wallet authorizes it.', PT: 'Executável na FloFi: a FloFi pode prepará-lo, e só a carteira do titular autoriza.' } };
  const why = whyNotExecutable(execution)!;
  return execution.kind === 'CLOSED_NOW' ? { state: 'CLOSED_NOW' as const, reason: execution.reason, words: { EN: `Closed now: ${why.EN}.`, PT: `Fechado agora: ${why.PT}.` } }
    : { state: 'RESEARCH_ONLY' as const, reason: execution.reason, words: { EN: `Research only: ${why.EN}.`, PT: `Só para pesquisa: ${why.PT}.` } };
}
/** What makes a rate less comparable, beside it. That it is variable is said once, of all of them. */
export const YIELD_FLAG_WORDS: Readonly<Record<YieldComparisonFlag, Words | null>> = Object.freeze({ VARIABLE_RATE: null, OUTLIER: { EN: 'unusual rate', PT: 'taxa fora do comum' }, LOW_TVL: { EN: 'small market', PT: 'mercado pequeno' },
  TVL_UNKNOWN: { EN: 'size not known', PT: 'tamanho não informado' }, REWARD_SHARE: { EN: 'part of the rate is rewards that can end', PT: 'parte da taxa são recompensas que podem acabar' } });
/**
 * A rate as every surface writes it, to two digits, so one position has one rate in a report, a list and a comparison. Null when there is none: a rate that is not known is never 0%, and
 * one too small for two digits is not 0% either.
 */
export function ratePercent(value: string | null | undefined, language: YieldLanguage): string | null {
  const rate = value === null || value === undefined ? Number.NaN : Number(value);
  if (!Number.isFinite(rate)) return null;
  const text = (figure: number) => `${new Intl.NumberFormat(language === 'PT' ? 'pt-BR' : 'en', { maximumFractionDigits: 2 }).format(figure)}%`;
  return rate !== 0 && Math.abs(rate) < 0.005 ? language === 'PT' ? `menos de ${text(0.01)}` : `under ${text(0.01)}` : text(rate);
}

// ── What was read ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Shown while the provider is on, as its data asks for. */
export const YIELD_PROVIDER = Object.freeze({ provider: 'DefiLlama', url: 'https://defillama.com/yields' });
/** The credit line of an answer that shows the provider's figures: the chat links the name to FloFi's own constant above, never to an address found in a text. */
export const YIELD_CREDIT = /^(?:Source|Fonte): DefiLlama\b/m;
export const providerOn = (sources: readonly YieldSourceStatus[]): boolean => sources.some(source => source.source === 'DEFILLAMA' && source.status !== 'DISABLED');
/** Whether something that was asked could not be read, so what is absent from an answer is not known to be absent. */
export const partly = (sources: readonly YieldSourceStatus[]): boolean => sources.some(source => source.status === 'PARTIAL' || source.status === 'UNAVAILABLE');
export const oldList = (sources: readonly YieldSourceStatus[]): boolean => sources.some(source => source.source === 'DEFILLAMA' && source.status === 'STALE');
/** Whether every source that was asked failed, so that an empty list would be a lie. A source this deployment has off was not asked. */
export const nothingRead = (sources: readonly YieldSourceStatus[]): boolean => sources.some(source => source.status === 'UNAVAILABLE') && !sources.some(source => source.status === 'OK' || source.status === 'STALE' || source.status === 'PARTIAL');
/** Whether this deployment has no source of yields at all. */
export const noSource = (sources: readonly YieldSourceStatus[]): boolean => sources.every(source => source.status === 'DISABLED');
/** What could not be read, by its name: whole markets first, then what was read in part. No name at all when only a status says so. */
export function unreadParts(sources: readonly YieldSourceStatus[]): { readonly part: boolean; readonly names: readonly string[] }[] {
  const chain = sources.find(source => source.source === 'FLOFI_ONCHAIN'), of = (status: 'PARTIAL' | 'UNAVAILABLE') => [...new Set((chain?.parts ?? []).filter(part => part.status === status).map(part => `${protocolNameOf(part.protocol)} · ${networkName(part.network)}`))];
  const missing = [...of('UNAVAILABLE'), ...sources.some(source => source.source === 'DEFILLAMA' && source.status === 'UNAVAILABLE') ? [YIELD_PROVIDER.provider] : []], some = of('PARTIAL');
  return [...missing.length ? [{ part: false, names: missing }] : [], ...some.length ? [{ part: true, names: some }] : [], ...chain && partly([chain]) && !of('UNAVAILABLE').length && !some.length ? [{ part: true, names: [] }] : []];
}
/** The same in whole sentences, for an assistant that repeats them. */
export const unreadLines = (sources: readonly YieldSourceStatus[]): Words[] => unreadParts(sources).map(({ part, names }) => !names.length ? { EN: 'Some lending markets could not be read now, so they are missing here.', PT: 'Alguns mercados de empréstimo não puderam ser lidos agora, então faltam aqui.' }
  : part ? { EN: `Read only in part, so some markets are missing here: ${names.join(', ')}.`, PT: `Lidos só em parte, então faltam aqui alguns mercados: ${names.join(', ')}.` }
  : { EN: `Could not be read now, so their markets are missing here: ${names.join(', ')}.`, PT: `Não puderam ser lidos agora, então faltam aqui os mercados deles: ${names.join(', ')}.` });
export const mockedOf = (markets: readonly YieldMarket[]): boolean => markets.some(market => market.mocked === true);
/** Test data says so before anything else, as a preview's lines do. */
export const testLine = (mocked: boolean): Words[] => mocked ? [{ EN: 'Test data, not live rates.', PT: 'Dados de teste, não são taxas reais.' }] : [];
/** Where the rates shown come from and from when, the oldest of each source: a rate without its source and time says nothing. */
export function rateLines(markets: readonly YieldMarket[], sources: readonly YieldSourceStatus[]): Words[] {
  const oldest = (source: YieldMarket['source']) => markets.filter(market => market.source === source).map(market => source === 'DEFILLAMA' ? market.retrievedAt : market.observedAt ?? market.retrievedAt).sort()[0] ?? null;
  const chain = oldest('FLOFI_ONCHAIN'), provider = oldest('DEFILLAMA'), at = (time: string, language: YieldLanguage) => formatObservedAt(time, language) ?? time;
  return [...chain ? [{ EN: `Rates read on chain by FloFi, ${at(chain, 'EN')}.`, PT: `Taxas lidas na rede pela FloFi, ${at(chain, 'PT')}.` }] : [],
    ...provider ? [{ EN: `Rates marked DefiLlama are as DefiLlama stated them, received ${at(provider, 'EN')}.${oldList(sources) ? ' That list is old: it could not be refreshed yet.' : ''}`,
      PT: `As taxas marcadas com DefiLlama são as que a DefiLlama informou, recebidas em ${at(provider, 'PT')}.${oldList(sources) ? ' Essa lista é antiga: ainda não foi possível atualizá-la.' : ''}` }] : []];
}
export const emptyWords = (read: boolean): Words => read ? { EN: 'No market matches.', PT: 'Nenhum mercado corresponde.' } : { EN: 'No market matches among those that could be read.', PT: 'Nenhum mercado corresponde entre os que puderam ser lidos.' };
export const ONLY_CHAIN: Words = { EN: 'Here FloFi lists only the lending markets it reads on chain itself, so others may exist.', PT: 'Aqui a FloFi lista só os mercados de empréstimo que ela mesma lê na rede, então podem existir outros.' };
export const YIELD_STATEMENT: Words = { EN: 'Rates change all the time. A high rate is not a recommendation.', PT: 'As taxas mudam o tempo todo. Uma taxa alta não é uma recomendação.' };
/** Said beside a comparison with what a person holds, when part of their portfolio is not in it. */
export const partialPortfolioLines = (complete: boolean, omittedWallets: number): Words[] => [
  ...complete ? [] : [{ EN: 'Part of your portfolio could not be read or has no price, so assets can be missing here.', PT: 'Parte do seu portfólio não pôde ser lida ou não tem preço, então podem faltar ativos aqui.' }],
  ...omittedWallets ? [{ EN: `Linked wallets not in this comparison: ${omittedWallets}.`, PT: `Carteiras vinculadas fora desta comparação: ${omittedWallets}.` }] : []];

// ── The registered lending markets ─────────────────────────────────────────────────────────────────────────────────────────────────
type Registered = { readonly id: string; readonly protocol: string; readonly network: string; readonly asset: string };
/** Every lending market FloFi registers, with the one asset a deposit there takes. */
const registeredLending = (): readonly Registered[] => [...AAVE_V3_MARKETS.flatMap(market => { const network = networkIdentity(market.chain)?.key; return network ? market.reserves.map(({ asset }) => ({ id: aaveYieldId(network, asset), protocol: 'aave-v3', network, asset })) : []; }),
  ...SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.flatMap(market => { const asset = solanaYieldMarket(market.id) ? solanaLendingAssetOf(market, 'supply')?.mint : undefined;
    return asset ? [{ id: solanaLendingYieldId(market.id), protocol: profile.protocol as string, network: 'solana', asset }] : []; }))];
/** What a holding is compared with: all of them, so the comparison never rests on a list cut by an order. */
export const registeredLendingIds = (): readonly string[] => registeredLending().map(market => market.id);
/** The registered market a deposit of this asset (by the label FloFi's request writes) goes to, or null when none or more than one would take it. */
export function registeredMarketId(protocol: string, network: string, asset: string): string | null {
  const found = registeredLending().filter(market => {
    if (market.protocol !== protocol || market.network !== network) return false;
    const execution = protocol === 'aave-v3' ? aaveSupplyExecution(network, market.asset) : solanaSupplyExecution(market.id.slice('solana-lending:'.length));
    return execution.kind === 'EXECUTABLE' && execution.asset.toLowerCase() === asset.toLowerCase();
  });
  return found.length === 1 ? found[0]!.id : null;
}
/**
 * A market's id as a conversation's transcript may hold it, and back. The transcript shows no address, so an Aave market goes by the label FloFi's registry gives its asset
 * ("aave-v3:base:USDC") when that label names exactly it; every other id holds no address and stays as it is.
 */
export function transcriptMarketId(id: string): string {
  const [protocol, network, asset] = id.split(':'), symbol = protocol === 'aave-v3' && network && asset ? aaveSupplyExecution(network, asset) : null;
  return symbol?.kind === 'EXECUTABLE' && registeredMarketId('aave-v3', network!, symbol.asset) === id ? `aave-v3:${network}:${symbol.asset}` : id;
}
export function marketIdOf(value: unknown): string | null {
  if (knownYieldMarketId(value)) return value as string;
  const match = typeof value === 'string' ? /^aave-v3:([a-z][a-z0-9-]{1,30}):([A-Za-z0-9.+-]{2,24})$/.exec(value) : null;
  return match ? registeredMarketId('aave-v3', match[1]!, match[2]!) : null;
}
/**
 * The registered markets that were asked for and not read: absent, or without a rate, in a group whose read failed. A stand-in of each, with a rate of zero, tells which holdings
 * have a market nobody could read from the ones that have none; it is compared and never shown.
 */
export function unreadMarkets(result: YieldMarketsResult): YieldMarket[] {
  const failed = new Set(result.sources.flatMap(source => source.parts ?? []).flatMap(part => part.status === 'PARTIAL' || part.status === 'UNAVAILABLE' ? [`${part.protocol}:${part.network}`] : [])), read = new Map(result.markets.map(market => [market.id, market]));
  return registeredLending().filter(({ id, protocol, network }) => failed.has(`${protocol}:${network}`) && (read.get(id)?.apy ?? null) === null && read.get(id)?.execution.kind !== 'CLOSED_NOW').map(({ id, protocol, network, asset }) => ({ id, protocol, network, source: 'FLOFI_ONCHAIN',
    providerId: null, protocolName: protocolNameOf(protocol), symbol: '', tokens: [{ address: asset, symbol: null, verified: true }], address: null, category: 'LENDING', note: null, apy: '0', apyBase: '0', apyReward: null, borrowApy: null, apyMean30d: null, tvlUsd: null, tvlBasis: null,
    stablecoin: null, outlier: false, observedAt: null, retrievedAt: result.observedAt, execution: { kind: 'RESEARCH_ONLY', reason: 'IDENTITY_UNPROVEN' } }));
}
