import { DraftsOptions } from '@maocode/drafts/settings'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * Shared drafts (`drafts.*`): real-time co-editing of a prompt, plan or note with a CRDT (Yjs), one bounded update log
 * per draft. On by default (invite-collab lead decision, 2026-11-26): a thread's composer binds to one shared draft as
 * soon as two people watch it, so co-editing is not a special command. Its tables migrate on first use, never at boot;
 * `plugins.builtin.drafts.enabled: false` (or `plugins disable drafts`) turns it off, and every bound is configurable
 * under `plugins.builtin.drafts.config`.
 */
export const draftsBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'drafts',
    description: 'Shared drafts: several people and agents co-edit one document with a CRDT, with a resumable live feed per draft.',
    enabledByDefault: true,
    config: DraftsOptions,
    manifest: {
      name: 'Drafts',
      capabilities: { operations: ['drafts.*'] },
    },
    // Imported lazily: a boot with drafts off never evaluates Yjs.
    load: async config => [(await import('@maocode/drafts')).makeDraftsPlugin(config)],
  })
