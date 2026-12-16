// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: a long choice's name and explanation, split from its existing (translated) text; nothing new is worded.
import { describe, expect, it } from 'vitest';
import { translate } from '../i18n/translate';
import { ROUTER_ROUTING_LABEL } from '../domain/router-authoring';
import { UNIVERSAL_BRIDGE_ROUTING_LABEL } from '../domain/universal-bridge-authoring';
import { compactOption } from './compact-options';

describe('APPV2 compact option names', () => {
  it('names a routing choice briefly and keeps its explanation', () => {
    expect(compactOption(ROUTER_ROUTING_LABEL.AUTO)).toEqual({ label: 'Automatic', detail: 'LI.FI first, Across direct if LI.FI has no reconcilable route', kind: 'explanation' });
    expect(compactOption(UNIVERSAL_BRIDGE_ROUTING_LABEL.BEST)).toEqual({ label: 'Automatic', detail: 'The executable route with the highest guaranteed minimum', kind: 'explanation' });
    expect(compactOption(UNIVERSAL_BRIDGE_ROUTING_LABEL.LIFI)).toEqual({ label: 'LI.FI only', detail: 'Quotes; execution not available yet', kind: 'caveat' });
    expect(compactOption(ROUTER_ROUTING_LABEL.ACROSS)).toEqual({ label: 'Across direct only', detail: null, kind: null });
  });
  it('works on the Portuguese text as translated', () => {
    expect(compactOption(translate('PT', ROUTER_ROUTING_LABEL.AUTO)).label).toBe('Automático');
    expect(compactOption(translate('PT', UNIVERSAL_BRIDGE_ROUTING_LABEL.MAYAN))).toEqual({ label: 'Só Mayan', detail: 'Bridges diretas de USDC; as outras rotas são cotações', kind: 'caveat' });
  });
});
