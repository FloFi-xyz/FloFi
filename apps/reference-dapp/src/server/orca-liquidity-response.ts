// SPDX-License-Identifier: AGPL-3.0-only

/** Projects the Orca record in a status, handoff or composition response. The durable record keeps the exact signed bytes. */
export function orcaLiquidityResponse<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const response = value as Record<string, unknown>;
  if (response.format === 'gryloo.orca-liquidity-run.v1') {
    const attempt = response.attempt;
    if (attempt && typeof attempt === 'object' && 'transaction' in attempt && attempt.transaction !== null) {
      return { ...response, attempt: { ...attempt, transaction: null } } as T;
    }
    return value;
  }
  for (const key of ['record', 'liquidity', 'view'] as const) {
    if (!Object.hasOwn(response, key)) continue;
    const projected = orcaLiquidityResponse(response[key]);
    if (projected !== response[key]) return { ...response, [key]: projected } as T;
  }
  return value;
}
