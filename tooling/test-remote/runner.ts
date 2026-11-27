import { type FleetExecInput, fleetExec } from '../../plugins/fleet/src/index.ts'
import { type KernelShape } from '@maocode/kernel'
import { Effect, Schema, Stream } from 'effect'

export class RemoteTestFailure extends Schema.TaggedError<RemoteTestFailure>()('RemoteTestFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const runOnWorker = Effect.fn('remote tests stream')(function* <E, R>(input: {
  readonly kernel: KernelShape
  readonly command: FleetExecInput
  readonly stdout: (text: string) => Effect.Effect<void, E, R>
  readonly stderr: (text: string) => Effect.Effect<void, E, R>
}) {
  let stdout = ''
  let stderr = ''
  const exit = yield* input.kernel.stream(fleetExec, input.command).pipe(
    Stream.tap(event => {
      if (event._tag === 'Stdout') {
        stdout = (stdout + event.text).slice(-4096)
        return input.stdout(event.text)
      }
      if (event._tag === 'Stderr') {
        stderr = (stderr + event.text).slice(-4096)
        return input.stderr(event.text)
      }
      return Effect.void
    }),
    Stream.filter(event => event._tag === 'Exited'),
    Stream.runHead,
  )
  if (exit._tag === 'None')
    return yield* new RemoteTestFailure({ message: 'worker ended the stream without an exit status', hint: 'Retry; if it repeats, check the worker stream.' })
  const status = exit.value
  return {
    exitCode: status.exitCode ?? (status.timedOut ? 124 : 1),
    worker: status.ranOn,
    timedOut: status.timedOut,
    summary: [stderr, stdout].flatMap(tail =>
      tail
        .trim()
        .split('\n')
        .filter(Boolean)
        .slice(-5)
        .map(line => line.slice(0, 240)),
    ),
  }
})
