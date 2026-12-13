import { contribute, contributeEach } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { toolkitDescribe } from './contracts.ts'
import { describeToolkit } from './toolkit.ts'
import { toolkitPanel } from './ui-metadata.ts'

/**
 * The Agent toolkit, ported from `@dshfiles/agent-toolkit` 0.1.0 (MIT): one read operation over the registries other
 * plugins own, and the panel that draws it. It stores nothing and starts nothing, so it is on by default.
 */
export const agentToolkitPlugin = () =>
  definePlugin({
    id: 'agent-toolkit',
    version: '0.1.0',
    operations: [toolkitDescribe],
    setup: Effect.succeed([
      contribute(toolkitDescribe).impl({ name: 'kernel', strength: 'default', run: input => describeToolkit(input) }),
      // Its panel: selected by id, not through `@notrecode/docklayout/contracts`, so a kernel without the layout plugin
      // keeps this entry and the plugin never depends on the layout package.
      contributeEach({
        select: operation => operation.id === 'ui.contributions',
        build: () => ({
          phase: 'finalize',
          name: 'ui-agent-toolkit',
          map: (entries: ReadonlyArray<unknown>, input: { readonly slot?: string | undefined }) =>
            Effect.succeed(input.slot === undefined ? [...entries, toolkitPanel] : entries),
        }),
      }),
    ]),
  })
