import type { CommandEntry } from './command-table.ts'
import { contributedIndex } from './contributed.gen.ts'

export const contributedEntries: ReadonlyArray<CommandEntry> = contributedIndex.map(entry => {
  const replaces = entry.replaces
  const declared: CommandEntry = {
    path: entry.path.join(' '),
    summary: entry.summary,
    target: { kind: 'operations', operations: entry.operations },
    json: entry.json,
    plugin: entry.plugin,
    remote: entry.remote ?? { via: 'remote' },
  }
  return replaces === undefined ? declared : { ...declared, replaces }
})

export const contributedRoots = [...new Set(contributedIndex.map(entry => entry.path[0]))]
