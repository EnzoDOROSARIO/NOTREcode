import { type ChildEntry, Host, OwnChild } from '@notrecode/host'
import { Data, Effect, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { WalkLine, WalkRequest, walkOfLines } from './walk-lines.ts'
import type { DiskWalk } from './walk.ts'

/** The child's source file, and the hidden command a bundle or a binary re-enters it with. */
const walkEntry: ChildEntry = { file: 'walk-main.ts', hidden: '__disk-walk' }

/** The child ended without a whole answer. */
export class WalkStopped extends Data.TaggedError('WalkStopped')<{ readonly message: string }> {}

export type WalkChild = (request: WalkRequest) => Effect.Effect<DiskWalk, WalkStopped>

const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(WalkRequest))
const decodeLine = Schema.decodeEffect(Schema.fromJsonString(WalkLine))

/**
 * The walk in a process of its own, ended when the caller stops waiting. There a folder is read synchronously, several
 * times faster than one Effect per file, and the server's thread stays free. `undefined` when this build cannot start
 * one (an application that embeds the plugin in a bundle of its own): the caller walks in its own process then.
 */
export const makeWalkChild = Effect.fn('disk walk child make')(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const command = yield* OwnChild.of({
    entry: walkEntry,
    execPath: host.execPath,
    script: globalThis.NOTRE_BUILD_ID === undefined ? undefined : host.script,
    moduleUrl: import.meta.url,
  })
  if (command === undefined) return undefined

  const walk: WalkChild = request =>
    Effect.gen(function* () {
      const input = yield* encodeRequest(request)
      const handle = yield* spawner.spawn(
        ChildProcess.make(command.execPath, command.args, {
          stdin: Stream.encodeText(Stream.make(input)),
          // It only reads, so it needs no goodbye.
          killSignal: 'SIGKILL',
        }),
      )
      const [lines, errors, code] = yield* Effect.all(
        [
          handle.stdout.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.filter(line => line !== ''),
            Stream.mapEffect(line => decodeLine(line)),
            Stream.runCollect,
          ),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: 'unbounded' },
      )
      const answer = Number(code) === 0 ? walkOfLines(lines) : undefined
      if (answer === undefined) return yield* new WalkStopped({ message: errors.trim().slice(-2_000) || `the disk walk process exited with code ${code}` })

      return answer
    }).pipe(
      Effect.scoped,
      Effect.catch(error => Effect.fail(error._tag === 'WalkStopped' ? error : new WalkStopped({ message: error.message }))),
      Effect.withSpan('disk walk child', { attributes: { roots: request.roots.length } }),
    )

  return walk
})
