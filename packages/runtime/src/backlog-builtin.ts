import { definePlugin } from '@notrecode/kernel/plugin'
import { BacklogSettings } from '@notrecode/backlog/settings'
import { Effect } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { Secrets } from './secrets.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * The backlog (`backlog.*`): a board of items linked to threads, runs, reviews and workspaces, with claims, `b:<id>`
 * references and tracker sync. Off by default like the prompt library (its setup migrates SQLite tables); configuring a
 * tracker source turns it on. Tracker tokens resolve through the runtime's `Secrets`, server-side only.
 */
export const backlogBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'backlog',
    description: 'Backlog and kanban: items, claims, item → thread + workspace + agent run → review → done, b:<id> references, GitHub/Linear sync.',
    enabledByDefault: false,
    enabledWhen: config => typeof config === 'object' && config !== null && 'sources' in config,
    config: BacklogSettings,
    manifest: {
      tags: ['collaboration'],
      area: 'general',
      name: 'Backlog',
      requires: { plugins: ['threads', 'runs'] },
      capabilities: { operations: ['backlog.*'], permissions: ['process', 'net'] },
    },
    load: async config => {
      const { backlogPlugin } = await loadPlugin('@notrecode/backlog')
      return [
        definePlugin({
          id: 'backlog',
          version: '0.1.0',
          operations: (await import('@notrecode/backlog/contracts')).operations,
          setup: Effect.gen(function* () {
            const secrets = yield* Secrets
            return yield* backlogPlugin({ ...config, resolveSecret: ref => secrets.resolve(ref) }).setup
          }),
        }),
      ]
    },
  })
