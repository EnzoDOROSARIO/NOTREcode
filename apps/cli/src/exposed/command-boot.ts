import { Effect, type FileSystem, Option, type Path } from 'effect'
import { commandEntry } from '../command-table.ts'

/**
 * The built-in entries one hand-written command boots, from the operations its command-table row names and the boot set
 * recorded for each of them where it is current (`./manifest-file.ts#currentBootSets`): the shipped snapshot
 * (`tooling/cli-exposed-snapshot`) on an installation whose config names no plugin, else this project's manifest while
 * its key holds. Read, never booted: a command runs no plugin to decide what to boot, so `--help` and every failure path
 * keep costing what they cost. The snapshot is imported on demand: it is 400 KB of exposed operations, and a command
 * that derives nothing (`--help`, a local command) never parses it. Only the manifest's reader loads, never the module
 * that refreshes and writes it (`./manifest.ts`).
 *
 * `None` is "boot every enabled entry", and it is the answer whenever the derivation is unsure: a row that names no
 * operation (`ops run`), no current set (a config write since the manifest was written), an operation the table does
 * not know (a plugin file's, an operation with no plan), a write
 * that may start a run (`./manifest.ts` records no set for it), or an operation whose plan includes a plugin outside every
 * entry (the runtime's own `runtime.info`, which describes the booted set and would describe a narrowed one).
 */
export const commandBuiltins = (options: {
  readonly command: ReadonlyArray<string>
  readonly bundled: boolean
}): Effect.Effect<Option.Option<ReadonlyArray<string>>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    // From a source checkout the snapshot is the last build's, and a plugin's own edit does not change it: only a bundle
    // may trust it (the same reason `narrowedBuiltins` waits for `NOTRE_BUILD_ID`).
    if (!options.bundled) return Option.none()
    const entry = commandEntry(options.command.join(' '))
    if (entry === undefined || entry.target.kind !== 'operations') return Option.none()
    const { manifestFile } = yield* Effect.promise(() => import('./manifest-file.ts'))
    const table = yield* manifestFile.currentBootSets(options.bundled)

    if (table === undefined) return Option.none()
    const rows = entry.target.operations.map(operation => table.find(each => each.operation === operation))
    if (rows.some(row => row?.builtins === undefined)) return Option.none()
    const entries = new Set(rows.flatMap(row => row?.builtins ?? []))
    return entries.size === 0 ? Option.none() : Option.some([...entries].sort())
  })

/**
 * The command this process was started with, from argv: `['threads', 'list', '--json']` is `threads list`. The words
 * before the first flag name a command; a flag's value (`-p`, `--project`) is a word of its own, so the longest table
 * path that matches wins and an unmatched pair names no command at all.
 */
export const invokedCommand = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  const words: Array<string> = []
  for (const arg of args) {
    if (arg.startsWith('-') || words.length === 2) break
    words.push(arg)
  }
  for (const size of [2, 1]) {
    const candidate = words.slice(0, size)
    if (candidate.length === size && commandEntry(candidate.join(' ')) !== undefined) return candidate
  }
  return []
}
