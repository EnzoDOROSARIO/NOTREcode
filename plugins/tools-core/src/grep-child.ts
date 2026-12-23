import { type ChildEntry, Host, OwnChild } from '@notrecode/host'
import { Data, Effect, Option, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { GrepAnswer, GrepRequest } from './grep-search.ts'

/** The child's source file, and the hidden command a bundle or a binary re-enters it with. */
export const grepEntry: ChildEntry = { file: 'grep-main.ts', hidden: '__grep' }

/** The child gave no answer: it was still searching at the time limit and was killed, or it could not run. */
export class GrepStopped extends Data.TaggedError('GrepStopped')<{ readonly timedOut: boolean; readonly message: string }> {}

/** One search in a process of its own, ended at `timeoutMs` or when the caller stops waiting. */
export type GrepChild = (input: { readonly request: GrepRequest; readonly timeoutMs: number }) => Effect.Effect<GrepAnswer, GrepStopped>

const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(GrepRequest))
const decodeAnswer = Schema.decodeEffect(Schema.fromJsonString(GrepAnswer))

const broken = (error: { readonly message: string }) => new GrepStopped({ timedOut: false, message: error.message })

/**
 * A regex that runs away holds its thread until it ends, and a server has one thread for everybody. In a child it holds
 * only that child, which is killed. `undefined` when this build cannot start one: a host application that embeds the
 * plugin in a bundle of its own has no such entry, and re-entering its script would start the application again.
 */
export const makeGrepChild = Effect.fn('fs grep child make')(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const command = yield* OwnChild.of({
    entry: grepEntry,
    execPath: host.execPath,
    script: globalThis.NOTRE_BUILD_ID === undefined ? undefined : host.script,
    moduleUrl: import.meta.url,
  })
  if (command === undefined) return undefined

  const search: GrepChild = ({ request, timeoutMs }) =>
    Effect.gen(function* () {
      const line = yield* encodeRequest(request)
      const handle = yield* spawner.spawn(
        ChildProcess.make(command.execPath, command.args, {
          stdin: Stream.encodeText(Stream.make(line)),
          // SIGTERM waits for the child's own handler, which never runs while a regex holds its thread.
          killSignal: 'SIGKILL',
        }),
      )
      const [answer, errors, code] = yield* Effect.all(
        [handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.stderr.pipe(Stream.decodeText, Stream.mkString), handle.exitCode],
        { concurrency: 'unbounded' },
      )
      if (code !== 0) return yield* new GrepStopped({ timedOut: false, message: errors.trim().slice(-2_000) || `the search process exited with code ${code}` })

      return yield* decodeAnswer(answer)
    }).pipe(
      Effect.scoped,
      Effect.catch(error => Effect.fail(error._tag === 'GrepStopped' ? error : broken(error))),
      Effect.timeoutOption(timeoutMs),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new GrepStopped({ timedOut: true, message: `the search was stopped after ${timeoutMs / 1_000} s` })),
          onSome: Effect.succeed,
        }),
      ),
      Effect.withSpan('fs grep child', { attributes: { files: request.files.length } }),
    )

  return search
})
