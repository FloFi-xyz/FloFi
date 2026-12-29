// SPDX-License-Identifier: AGPL-3.0-only
/** UFA-007 v1. Lower losses win. Financial outcome, operational evidence, time, signatures, steps and dependencies. */
export const ROUTE_WEIGHTS = {
  BALANCED: [40, 25, 15, 12, 8],
  LOWEST_COST: [100, 0, 0, 0, 0],
  MAXIMUM_RECEIVED: [100, 0, 0, 0, 0],
  FASTEST: [0, 0, 100, 0, 0],
  FEWEST_SIGNATURES: [0, 0, 0, 100, 0],
  RELIABILITY_FIRST: [0, 100, 0, 0, 0],
} as const;
export type RouteProfile = keyof typeof ROUTE_WEIGHTS;
export const routeProfiles = Object.keys(ROUTE_WEIGHTS) as RouteProfile[];
export type RouteMetrics = {
  key: string;
  /** Same units across the comparison. Lower is better, hence negative proceeds for a fixed input. */
  loss: bigint;
  conservative: bigint;
  /** Net output for a budget, negative debit for an exact payment. */
  received: bigint;
  priced: boolean;
  reliabilityLoss: number | null;
  seconds: number | null;
  signatures: number;
  complexity: number;
};
const SCALE = 1_000_000n;
const fraction = (n: bigint, half: bigint) => n * SCALE / (n + half);
const compare = (a: bigint, b: bigint) => a < b ? -1 : a > b ? 1 : 0;
const known = (a: number | null, b: number | null) => a === null ? Number(b !== null) : b === null ? -1 : a - b;

/** Explicit preferences are lexicographic. BALANCED breaks their ties. No min/max stretching of small differences. */
export function bestRoute<T extends RouteMetrics>(options: readonly T[], reference: bigint, profile: RouteProfile = 'BALANCED'): T | undefined {
  if (!options.length || reference <= 0n) return;
  const eligible = options.some(item => item.priced) ? options.filter(item => item.priced) : options;
  const floor = eligible.reduce((min, item) => item.loss < min ? item.loss : min, eligible[0]!.loss);
  const score = (item: T) => {
    const financial = (item.loss - floor) * 3n + item.conservative - floor;
    const losses = [fraction(financial * 100n, 4n * reference),
      item.reliabilityLoss === null ? SCALE : fraction(BigInt(item.reliabilityLoss), 1n),
      item.seconds === null ? SCALE : fraction(BigInt(item.seconds), 60n),
      fraction(BigInt(item.signatures - 1), 1n), fraction(BigInt(item.complexity - 1), 2n)];
    return ROUTE_WEIGHTS.BALANCED.reduce<bigint>((sum, weight, i) => sum + BigInt(weight) * losses[i]!, 0n);
  };
  const primary = (a: T, b: T) => {
    switch (profile) {
      case 'LOWEST_COST': return compare(a.loss, b.loss);
      case 'MAXIMUM_RECEIVED': return compare(b.received, a.received);
      case 'FASTEST': return known(a.seconds, b.seconds);
      case 'FEWEST_SIGNATURES': return a.signatures - b.signatures;
      case 'RELIABILITY_FIRST': return known(a.reliabilityLoss, b.reliabilityLoss);
      case 'BALANCED': return 0;
    }
  };
  return eligible.toSorted((a, b) => primary(a, b) || compare(score(a), score(b)) || compare(a.loss, b.loss)
    || compare(a.conservative, b.conservative) || known(a.reliabilityLoss, b.reliabilityLoss) || known(a.seconds, b.seconds)
    || a.signatures - b.signatures || a.complexity - b.complexity || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))[0];
}

/** Never wait for a provider that ignores cancellation. */
export function untilAbort<T>(signal: AbortSignal, work: Promise<T>): Promise<T | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const stop = () => resolve(null);
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, stop).finally(() => signal.removeEventListener('abort', stop));
  });
}
