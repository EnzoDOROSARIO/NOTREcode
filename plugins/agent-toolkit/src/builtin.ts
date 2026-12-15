import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, Schema } from 'effect'

/**
 * The `agent-toolkit` built-in entry, as data, carried by the package it loads (`distribution-entries.ts`), so the runtime
 * imports no implementation of it. On by default: the plugin reads other plugins' registries on request, stores nothing
 * and starts nothing.
 */
export const agentToolkitBuiltin = {
  id: 'agent-toolkit',
  description: 'The Agent toolkit: the tools, plugins, MCP servers, skills, memory and instruction files the agent of a thread can use.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  manifest: { tags: ['agents', 'ui'] as const, area: 'models' as const, name: 'Agent toolkit', capabilities: { operations: ['toolkit.*'] } },
  load: async () => {
    const { agentToolkitPlugin } = await import('./plugin.ts')
    const { toolkitDescribe } = await import('./contracts.ts')
    const plugin = agentToolkitPlugin()
    const exposure = whenLoaded(
      exposeTools({
        name: 'agent-toolkit',
        entries: [
          {
            _tag: 'Tool',
            operation: toolkitDescribe.id,
            // `notre toolkit describe --thread-id <id>`: the Tools table the panel draws, then what the read could not answer.
            render: {
              _tag: 'Table',
              rows: 'tools',
              columns: [
                { label: 'TOOL', value: '{name}' },
                { label: 'SOURCE', value: '{source}' },
                { label: 'ACCESS', value: '{readOnly|yes:read-only}{readOnly|no:may write}' },
                { label: 'OWNER', value: '{ownerName|default:—}' },
                { label: 'DESCRIPTION', value: '{description|firstLine|brief:60}' },
              ],
              empty: 'no tool is offered to this agent; `notre agents list` shows its tool policy.',
              after: [
                { status: '{@count} tool(s) for {agent}[[ in thread {threadId}]]' },
                { status: '[[{gaps|count|unless:0} part(s) unknown: `--json` names each and its next step]]' },
              ],
            },
          },
        ],
      }),
    )
    return [definePlugin({ ...plugin, setup: plugin.setup.pipe(Effect.map(contributions => [...contributions, exposure])) })]
  },
}
