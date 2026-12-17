// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02): the deployment's capability answers (`deploymentCapabilities`, one server action) shared by every store that
 * used to ask its own probe on mount. Asked once per page; kept for the page only while every probe answered (a failed probe — a refusal before
 * sign-in, a momentary outage — makes the next caller ask again, as each store's own probe did). A probe's failure rejects, exactly where the
 * store's own action call rejected before, so each store keeps its existing fallback. Deployment facts only; every operation still checks on the
 * server when it runs.
 */
import { deploymentCapabilities, type CapabilityKey, type CapabilityValue, type DeploymentCapabilities } from '../app/capability-action';

let snapshot: Promise<DeploymentCapabilities> | null = null;

function answers(): Promise<DeploymentCapabilities> {
  if (snapshot) return snapshot;
  const work = deploymentCapabilities();
  snapshot = work;
  work.then(all => { if (snapshot === work && Object.values(all).some(answer => !answer.ok)) snapshot = null; }, () => { if (snapshot === work) snapshot = null; });
  return work;
}

export async function deploymentCapability<K extends CapabilityKey>(key: K): Promise<CapabilityValue<K>> {
  const answer = (await answers())[key];
  if (!answer?.ok) throw new Error('CAPABILITY_UNAVAILABLE');
  return answer.value as CapabilityValue<K>;
}

/** Tests only. */
export function resetCapabilitySnapshot(): void { snapshot = null; }
