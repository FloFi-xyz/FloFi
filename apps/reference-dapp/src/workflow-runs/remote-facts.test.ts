// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTOMATION-COMPLETE-001: what one process says it can run, read by another one. Anything it does not know is a deployment that runs nothing.
import { describe, expect, it } from 'vitest';
import { readSequencesHeader, sequencesHeader } from './remote-facts';

const NONE = { enabled: false, delegation: null, userFunded: null };
const FACTS = { enabled: true, delegation: null, userFunded: { enabled: true, chains: ['eip155:8453'], bundlerChains: [], solanaNonceAccounts: false, bridgeRoutes: ['eip155:8453>eip155:1'], code: null } } as never;

describe('the facts of the run server in a header', () => {
  it('come back as they were sent, with no delegated run', () => {
    expect(readSequencesHeader(sequencesHeader(FACTS))).toEqual(FACTS); expect(readSequencesHeader(sequencesHeader({ enabled: true, delegation: { any: 'thing' } as never, userFunded: null }))).toEqual({ enabled: true, delegation: null, userFunded: null });
    expect(readSequencesHeader(sequencesHeader({ enabled: false, delegation: null, userFunded: null }))).toEqual(NONE);
  });
  it('are nothing when they are missing, malformed, too long or hold a key this version does not know', () => {
    const sent = JSON.parse(sequencesHeader(FACTS)) as { enabled: boolean; userFunded: object };
    for (const raw of [undefined, null, 1, '', '{', '[]', '"x"', 'x'.repeat(9_000), JSON.stringify({ ...sent, more: 1 }), JSON.stringify({ ...sent, enabled: 'yes' }), JSON.stringify({ ...sent, userFunded: { ...sent.userFunded, key: 'k' } }),
      JSON.stringify({ ...sent, userFunded: { ...sent.userFunded, chains: 'eip155:8453' } }), JSON.stringify({ ...sent, userFunded: { ...sent.userFunded, chains: ['<script>'] } }), JSON.stringify({ ...sent, userFunded: { ...sent.userFunded, solanaNonceAccounts: 1 } })])
      expect(readSequencesHeader(raw), String(raw).slice(0, 80)).toEqual(NONE);
  });
});
