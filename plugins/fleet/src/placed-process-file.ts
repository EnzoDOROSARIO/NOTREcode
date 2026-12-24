import { Process } from '@notrecode/processes/contracts'
import { Effect, FileSystem, Option, Schema } from 'effect'
import { makeStagedFile } from './staged-file.ts'

/**
 * The processes last seen running on fleet workers, for the server that starts again while one of those machines is away:
 * without it nothing on this side knows they exist, and a list leaves them out as if nothing ran there. Kept in
 * `<stateDirectory>/fleet/placed-processes.json`; an ended process is not kept, and neither is any `env`, which a person
 * may have put a secret in.
 */

const PlacedFile = Schema.fromJsonString(Schema.Struct({ version: Schema.Literal(1), processes: Schema.Array(Process) }))
const encodePlacedFile = Schema.encodeSync(PlacedFile)
const decodePlacedFile = Schema.decodeUnknownOption(PlacedFile)

const make = Effect.fn('fleet placed processes load')(function* (options: { readonly file: string | undefined }) {
  const { file } = options
  const none: ReadonlyArray<Process> = []
  if (file === undefined) return { last: none, keep: (_processes: ReadonlyArray<Process>) => Effect.void }
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file).pipe(Effect.option)
  const decoded = Option.flatMap(text, decodePlacedFile)
  if (Option.isSome(text) && Option.isNone(decoded))
    yield* Effect.logWarning(`fleet: ${file} holds no readable process list; a process on a machine that is away shows once that machine is back`)
  const last = Option.match(decoded, { onNone: () => none, onSome: found => found.processes })
  const write = yield* makeStagedFile({ file })
  let written = encodePlacedFile({ version: 1, processes: last })

  return {
    last,
    /** Best effort, like the host roster: a read-only directory keeps memory only. The same list is not written again. */
    keep: (processes: ReadonlyArray<Process>) =>
      Effect.suspend(() => {
        const running = processes.filter(record => record.status === 'running' || record.status === 'orphaned').map(record => ({ ...record, env: {} }))
        const next = encodePlacedFile({ version: 1, processes: running })
        if (next === written) return Effect.void
        written = next
        return write(next).pipe(
          Effect.catch(error =>
            Effect.logWarning(`fleet: could not write ${file} (${error.reason._tag}); the list of processes on workers lasts until this server stops`),
          ),
        )
      }),
  }
})

export const PlacedProcessFile = { make }
