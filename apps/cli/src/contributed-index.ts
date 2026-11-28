import type { CommandEntry } from './command-table.ts'
import { contributedIndex } from './contributed.gen.ts'

/** A plugin's manifest row marks its everyday commands; every other row leaves the field out (`exactOptionalPropertyTypes`). */
const featuredOf = (entry: { readonly featured?: boolean }): Pick<CommandEntry, 'featured'> => (entry.featured === true ? { featured: true } : {})

export const contributedEntries: ReadonlyArray<CommandEntry> = contributedIndex.map(entry => {
  const replaces = entry.replaces
  const declared: CommandEntry = {
    path: entry.path.join(' '),
    summary: entry.summary,
    target: { kind: 'operations', operations: entry.operations },
    json: entry.json,
    plugin: entry.plugin,
    remote: entry.remote ?? { via: 'remote' },
    ...featuredOf(entry),
  }
  return replaces === undefined ? declared : { ...declared, replaces }
})

export const contributedRoots = [...new Set(contributedIndex.map(entry => entry.path[0]))]
