# SPDX-License-Identifier: Apache-2.0
import unittest
from ux_copy_guard import ROOT, changes, inspect, messages


class CopyGuard(unittest.TestCase):
    def test_errors(self):
        for pair in [('Send {0}', 'Enviar'), ('Send', ''), ('RPC_ERROR', None), ('Send', 'ETIMEDOUT')]:
            self.assertIn('ERROR', dict(inspect(*pair)))
        self.assertFalse(list(inspect('Uniswap {0} {1}', 'Uniswap {1} {0}')))

    def test_advice_only(self):
        for message in ['Wait. Wait.', 'This deployment', 'analysis ' * 60]:
            self.assertEqual(set(dict(inspect(message, None))), {'WARNING'})

    def test_scope(self):
        for path in ['appv2/view.test.tsx', 'appv2/fixtures/item.tsx', 'components/__fixtures__/card.tsx', 'components/fixtures.ts', 'README.md', 'server/view.tsx']:
            self.assertFalse(list(messages(path, "{tr('RPC_ERROR')}")))
        for line in ["// {tr('RPC_ERROR')}", "const a = 0; // {tr('RPC_ERROR')}", "if (debug) console.log(tr('RPC_ERROR'));",
                     "{/* {tr('RPC_ERROR')} */}", "console.log(tr('RPC_ERROR'))", "const id = 'RPC_ERROR'", "tr(result)"]:
            self.assertFalse(list(messages('appv2/view.tsx', line)))
        self.assertEqual(list(messages('components/chat/view.tsx', "{tr('Send')}")), [('Send', None)])

    def test_direct_jsx(self):
        for alias in ['t', 'tr']:
            line = "<p>{" + alias + "('RPC_ERROR')}</p>"
            pair, = messages('appv2/view.tsx', line)
            self.assertIn('ERROR', dict(inspect(*pair)))

    def test_incremental(self):
        diff = f"""+++ b/{ROOT}i18n/pt-appv2.ts
-'RPC_ERROR': 'Erro',
+'RPC_ERROR': 'Erro', "Send {{0}}": "Enviar",
"""
        self.assertEqual(list(changes(diff)), [('i18n/pt-appv2.ts', ('Send {0}', 'Enviar'))])
