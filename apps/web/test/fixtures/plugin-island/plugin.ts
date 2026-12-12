import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { definePlugin } from '@notrecode/kernel'
import { Effect } from 'effect'

export default definePlugin({
  id: 'panels',
  version: '0.1.0',
  operations: [],
  setup: Effect.succeed([
    contributeUi({
      plugin: 'panels',
      entries: [{ _tag: 'PanelKind', plugin: 'panels', id: 'hello', title: 'Hello', source: { _tag: 'Island', module: '@fixture/panels/ui/hello' } }],
    }),
  ]),
})
