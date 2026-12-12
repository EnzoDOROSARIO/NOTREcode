import { SpacesOptions } from '@notrecode/spaces/settings'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * Spaces (`spaces.*`): a titled tree of Markdown pages scoped to a thread, a project or the team, which people and agents
 * edit at the same time. Off by default (spaces plan §2.8, lead decision 2026-11-26): it adds fifteen operations to every
 * agent, and a page body is a drafts document while its media goes to the artifacts store, so both are required
 * (`requires.plugins` enables them transitively). `plugins enable spaces` turns it on; `plugins.builtin.spaces.config`
 * holds its bounds. With drafts off the tree's reads keep working and every body operation fails
 * `SpacesDependencyMissing` with the command that enables it, never a half-written page.
 */
export const spacesBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'spaces',
    description:
      'Spaces: a titled tree of Markdown pages shared by a thread, a project or the team; people and agents edit a page at the same time, with a history and a rewind.',
    enabledByDefault: false,
    config: SpacesOptions,
    manifest: {
      tags: ['collaboration'],
      area: 'general',
      name: 'Spaces',
      requires: { plugins: ['drafts', 'artifacts'] },
      capabilities: { operations: ['spaces.*'] },
    },
    // Imported lazily: a boot with spaces off never evaluates the plugin, and enabling it never evaluates Yjs at boot.
    load: async config => {
      const { makeSpacesPlugin } = await loadPlugin('@notrecode/spaces')
      return [makeSpacesPlugin(config)]
    },
  })
