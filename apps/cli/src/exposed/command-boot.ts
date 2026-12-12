import { Effect, Option } from 'effect'
import { commandEntry } from '../command-table.ts'

/**
 * The built-in entries one hand-written command boots, from the operations its command-table row names and the boot set
 * the shipped snapshot records for each of them (`tooling/cli-exposed-snapshot`). Pure data on purpose: a command that
 * boots a runtime reads no manifest and runs no plugin to decide what to boot, so `--help` and every failure path keep
 * costing what they cost. The snapshot is imported on demand: it is 400 KB of exposed operations, and a command that
 * derives nothing (`--help`, a mutation) never parses it.
 *
 * `None` is "boot every enabled entry", and it is the answer whenever the derivation is unsure: a row that names no
 * operation (`ops run`), an operation the snapshot does not know (a plugin file's, an operation with no plan), a
 * mutation (only a query may rerun), or an operation whose plan includes a plugin outside every entry (the runtime's
 * own `runtime.info`, which describes the booted set and would describe a narrowed one). A row that declares its own
 * `boot` (a mutation whose writer owns the list, `config set`) answers with it: there is nothing to derive.
 */
export const commandBuiltins = (options: {
  readonly command: ReadonlyArray<string>
  readonly bundled: boolean
}): Effect.Effect<Option.Option<ReadonlyArray<string>>> =>
  Effect.gen(function* () {
    // From a source checkout the snapshot is the last build's, and a plugin's own edit does not change it: only a bundle
    // may trust it (the same reason `narrowedBuiltins` waits for `NOTRE_BUILD_ID`).
    if (!options.bundled) return Option.none()
    const entry = commandEntry(options.command.join(' '))
    if (entry === undefined) return Option.none()
    // Declared beside the command: a mutation derives no boot set, and the writer that knows what its call needs lists it.
    if (entry.boot !== undefined) return Option.some(entry.boot)
    if (entry.target.kind !== 'operations') return Option.none()
    const { builtinOperations } = yield* Effect.promise(() => import('./builtin-operations.gen.ts'))
    const rows = entry.target.operations.map(operation => builtinOperations.find(each => each.operation === operation))
    if (rows.some(row => row === undefined || row.kind !== 'query' || row.builtins === undefined)) return Option.none()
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
