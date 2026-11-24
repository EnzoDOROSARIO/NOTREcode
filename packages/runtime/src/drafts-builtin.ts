import { DraftsOptions } from '@maocode/drafts/settings'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * Shared drafts (`drafts.*`): real-time co-editing of a prompt, plan or note with a CRDT (Yjs), one bounded update log
 * per draft. Off by default like the prompt library and the backlog: its setup migrates SQLite tables, and only a
 * feature the user asked for should spend storage. `plugins.builtin.drafts.enabled: true` (or
 * `plugins enable drafts`) turns it on; every bound is configurable under `plugins.builtin.drafts.config`.
 */
export const draftsBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'drafts',
    description: 'Shared drafts: several people and agents co-edit one document with a CRDT, with a resumable live feed per draft.',
    enabledByDefault: false,
    config: DraftsOptions,
    manifest: {
      name: 'Drafts',
      capabilities: { operations: ['drafts.*'] },
    },
    // Imported lazily: a boot with drafts off never evaluates Yjs.
    load: async config => [(await import('@maocode/drafts')).makeDraftsPlugin(config)],
  })
