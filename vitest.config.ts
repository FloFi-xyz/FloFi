// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * BUILD-FLOFI-ENGINEERING-EFFICIENCY-002: without a results cache (every CI run) Vitest starts larger files first, so a small file that runs for
 * minutes starts last and three workers wait for it. The one such file (161 of the unit run's 719 seconds on CircleCI) starts first; the order of
 * every other file, and which files run, stay Vitest's own.
 */
const SLOW = 'src/server/workflow-visual-image.test.ts';
class SlowFileFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    return [...sorted.filter(file => file.moduleId.endsWith(SLOW)), ...sorted.filter(file => !file.moduleId.endsWith(SLOW))];
  }
}

/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the unit and PostgreSQL suites certify every engine, test networks included, so they run in the isolated
 * engineering scope (`apps/reference-dapp/src/server/network-scope.ts`; ignored on any hosted deployment). Tests of the public, Mainnet-only
 * product select it explicitly (an explicit scope argument, `setActiveNetworkScope`, or an environment without the opt-in).
 */
export default defineConfig({ test: { env: { FLOFI_NETWORK_SCOPE: 'ENGINEERING_TESTNETS' }, sequence: { sequencer: SlowFileFirst } } });
