import { DropOptions } from '@maocode/drop/settings'
import { definePlugin, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect } from 'effect'
import { builtin } from './builtin.ts'
import type { BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

export const dropBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'drop',
    description: 'Send one text, file or sealed secret to a paired device or a participant in a thread.',
    enabledByDefault: false,
    config: DropOptions,
    manifest: {
      name: 'Drop',
      requires: { plugins: ['members'] },
      capabilities: { operations: ['drop.*'] },
    },
    load: async config => {
      const {
        makeDropPlugin,
        dropAccept,
        dropAudit,
        dropDecline,
        dropKeysGet,
        dropKeysRegister,
        dropList,
        dropOpen,
        dropRevoke,
        dropSend,
        dropTargets,
        dropWatch,
      } = await loadPlugin('@maocode/drop')
      const plugin = makeDropPlugin(config)
      const exposure = whenLoaded(
        exposeTools({
          name: 'drop',
          entries: [
            ...[dropAccept, dropAudit, dropKeysGet, dropKeysRegister, dropList, dropOpen, dropRevoke, dropSend].map(operation => ({
              _tag: 'Tool' as const,
              operation: operation.id,
            })),
            { _tag: 'Tool', operation: dropDecline.id, destructive: true },
            { _tag: 'Tool', operation: dropTargets.id, cli: { positional: ['query'] } },
            {
              _tag: 'Resource',
              uri: 'maocode://drop/inbox',
              name: 'Drop inbox',
              description: 'Metadata of the caller’s inbound drops and a live stream of arrivals.',
              read: dropList.id,
              readInput: { box: 'inbox' },
              watch: dropWatch.id,
            },
          ],
        }),
      )
      return [definePlugin({ ...plugin, setup: plugin.setup.pipe(Effect.map(contributions => [...contributions, exposure])) })]
    },
  })
