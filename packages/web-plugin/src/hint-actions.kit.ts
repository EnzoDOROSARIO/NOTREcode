import { HintActions } from './hint-actions.ts'
import type { KitEntry } from './kit.ts'

// The page runs a hint's button for real, whichever view drew it, so the example only names a step that opens a setting.
const hint = 'No provider answers: set `plugins.builtin.web-search.config.provider`.'

export const hintActionsKit: KitEntry = {
  id: 'hint-actions',
  title: 'Hint actions',
  group: 'Feedback',
  source: "import { HintActions } from '@notrecode/web-plugin/hint-actions'",
  covers: ['@notrecode/web-plugin/hint-actions'],
  description: 'The buttons that take the steps an error names (set a value, enable a plugin, restart the server, open a setting); the page runs them.',
  keywords: ['error', 'fix', 'recovery', 'button'],
  usage: 'h.p.children(error.hint), HintActions.buttons(h, error.hint)',
  examples: [
    {
      id: 'open-setting',
      label: 'A step only a person can finish: it opens the setting',
      states: ['error'],
      code: 'HintActions.buttons(h, hint)',
      render: h => h.div.children(h.p.children(hint), HintActions.buttons(h, hint)),
    },
  ],
}
