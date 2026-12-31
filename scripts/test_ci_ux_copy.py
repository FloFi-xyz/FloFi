# SPDX-License-Identifier: Apache-2.0
from pathlib import Path
import unittest
from ux_copy_guard import ROOT, changes, inspect, messages


class CopyGuard(unittest.TestCase):
    def test_errors(self):
        for pair in [('Send {0}', 'Enviar'), ('Send', ''), ('RPC_ERROR', None), ('Send', 'ETIMEDOUT')]:
            self.assertIn('ERROR', dict(inspect(*pair)))
        self.assertFalse(list(inspect('Uniswap {0} {1}', 'Uniswap {1} {0}')))
        self.assertFalse(list(inspect('Step {0} failed. Try it again.', 'O passo {0} falhou. Tente o passo {0} de novo.')))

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

    def test_literal_calls(self):
        for line in ["<p>{t('RPC_ERROR')}</p>", "<p>{tr('RPC_ERROR')}</p>", "<p>{failed && tr('RPC_ERROR')}</p>",
                     "<a href=\"https://x.y\">{tr('RPC_ERROR')}</a>", "<i title={tr('RPC_ERROR')}/>"]:
            pair, = messages('appv2/view.tsx', line)
            self.assertIn('ERROR', dict(inspect(*pair)))
        self.assertEqual(len(list(messages('appv2/view.tsx', "{ok ? tr('Ready') : tr('RPC_ERROR')}"))), 2)
        self.assertFalse(list(messages('appv2/view.tsx', "assert('RPC_ERROR'); view.t('RPC_ERROR')")))

    def test_governance_job_runs_it_on_the_branch_diff(self):
        config = (Path(__file__).parents[1] / '.circleci/config.yml').read_text()
        self.assertRegex(config, r'base="\$\(git merge-base FETCH_HEAD HEAD\)"[^#]*?python3 scripts/ux_copy_guard\.py "\$base"')

    def test_incremental(self):
        diff = f"""+++ b/{ROOT}i18n/pt-appv2.ts
-'RPC_ERROR': 'Erro',
+'RPC_ERROR': 'Erro', "Send {{0}}": "Enviar",
"""
        self.assertEqual(list(changes(diff)), [('i18n/pt-appv2.ts', ('Send {0}', 'Enviar'))])
