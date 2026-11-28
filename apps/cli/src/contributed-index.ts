import type { ArgumentCompletion, CommandEntry } from './command-table.ts'
import { contributedIndex } from './contributed.gen.ts'

/** A plugin's manifest row marks its everyday commands; every other row leaves the field out (`exactOptionalPropertyTypes`). */
const featuredOf = (entry: { readonly featured?: boolean }): Pick<CommandEntry, 'featured'> => (entry.featured === true ? { featured: true } : {})

/** The candidates a row's first argument takes (`thread` ids for `threads show`), so `mao __complete` loads no module. */
const completeOf = (entry: { readonly complete?: ArgumentCompletion | undefined }): Pick<CommandEntry, 'complete'> =>
  entry.complete === undefined ? {} : { complete: entry.complete }

/** A streaming row (`threads tail`) is not a REPL slash command; every other row leaves the field out. */
const replOf = (entry: { readonly repl?: boolean | undefined }): Pick<CommandEntry, 'repl'> => (entry.repl === false ? { repl: false } : {})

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
    ...completeOf(entry),
    ...replOf(entry),
  }
  return replaces === undefined ? declared : { ...declared, replaces }
})

export const contributedRoots = [...new Set(contributedIndex.map(entry => entry.path[0]))]
