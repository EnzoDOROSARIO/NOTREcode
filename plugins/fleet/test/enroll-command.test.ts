import { assert, describe, it } from '@effect/vitest'
import {
  Caller,
  type CallerShape,
  Confirm,
  type ConfirmOptions,
  failure,
  Output,
  type OutputShape,
  Server,
  type ServerShape,
  type ServerTarget,
} from '@notrecode/cli-plugin'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { type OperationDef, type UnaryKind } from '@notrecode/kernel/operation'
import { Deferred, Effect, Exit, Path, Stream } from 'effect'
import { fleetEnrollCommand } from '../src/cli/fleet.ts'
import { fleetWorkers } from '../src/contracts.ts'
import { runWorker } from '../src/worker.ts'
import { live, startCluster } from './cluster.ts'

/**
 * `notre fleet enroll --worker-id <id>` is the command every refusal points at: the coordinator's bound-token message, the
 * worker's `EnrollmentDenied` hint and the drained line all print it, so the flag has to exist and has to bind the token
 * it names. This reads what the command sends to a real coordinator kernel and what a real worker can do with the token.
 */

/** One call the command made on the server, in the order it made them. */
interface ServerCall {
  readonly operation: string
  readonly input: unknown
  readonly target: ServerTarget | undefined
}

/** A failure's own `message`, for whatever a call failed with: the operation's error or the kernel's own. */
const textOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error)

/**
 * The `Server` service a command reaches `notre serve` through, forwarding every call to the cluster's real kernel: what the
 * command sends (its input and the address it aims at) is still the command's own.
 */
const recordingServer = (options: { readonly kernel: KernelShape; readonly calls: Array<ServerCall> }): ServerShape => ({
  invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I, target?: ServerTarget) =>
    Effect.gen(function* () {
      options.calls.push({ operation: operation.id, input, target })
      return yield* options.kernel
        .invoke(operation, input)
        .pipe(Effect.mapError(error => failure(textOf(error), 'Read the failure above, then run `notre fleet workers`.')))
    }),
})

/** A `Caller` that refuses: `fleet.enroll` is served by the coordinator a server hosts, never by a local kernel. */
const neverLocal: CallerShape = {
  remote: false,
  invoke: () => Effect.fail(failure('notre fleet enroll calls operations on the server, not through Caller', 'Run `notre serve` where the fleet is hosted.')),
  invokeTyped: () =>
    Effect.fail(failure('notre fleet enroll calls operations on the server, not through Caller', 'Run `notre serve` where the fleet is hosted.')),
  invokeEncoded: () =>
    Effect.fail(failure('notre fleet enroll calls operations on the server, not through Caller', 'Run `notre serve` where the fleet is hosted.')),
  stream: () => Stream.fail(failure('notre fleet enroll streams nothing', 'Run `notre fleet workers` to see the fleet.')),
  streamEncoded: () => Stream.fail(failure('notre fleet enroll streams nothing', 'Run `notre fleet workers` to see the fleet.')),
}

/** What the command wrote: stdout and stderr kept apart, as a transcript marks the second with `! ` (artifacts/README). */
interface Recorded {
  readonly stdout: Array<string>
  readonly stderr: Array<string>
}

const recordingOutput = (recorded: Recorded): OutputShape => ({
  write: text => Effect.sync(() => void recorded.stdout.push(text)),
  line: text => Effect.sync(() => void recorded.stdout.push(text ?? '')),
  status: text => Effect.sync(() => void recorded.stderr.push(text ?? '')),
  diagnostic: text => Effect.sync(() => void recorded.stderr.push(text)),
})

/** Nobody is asked anything: enrollment issues a token, it confirms nothing, and a refusal must not become a question. */
const neverAsked: (options: ConfirmOptions) => Effect.Effect<boolean, unknown> = () =>
  Effect.fail(failure('notre fleet enroll confirms nothing', 'Run `notre fleet workers` to see the fleet.'))

describe('notre fleet enroll takes --worker-id', () => {
  // 15 s: a real worker over a loopback WebSocket, as the other cluster tests take.
  it.live(
    'binds the token to the id it names, and leaves it reusable without the flag',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: 1 })
          const path = yield* Path.Path
          const calls: Array<ServerCall> = []
          const run = (recorded: Recorded, flags: { readonly workerId?: string }) =>
            fleetEnrollCommand
              .run({ args: {}, flags, prepared: undefined, usage: 'notre fleet enroll' })
              .pipe(
                Effect.provideService(Caller, neverLocal),
                Effect.provideService(Confirm, neverAsked),
                Effect.provideService(Output, recordingOutput(recorded)),
                Effect.provideService(Server, recordingServer({ kernel: cluster.kernel, calls })),
              )

          // With --worker-id: one call carrying the id, and the join line the hints print, with `--id` on it too.
          const bound: Recorded = { stdout: [], stderr: [] }
          yield* run(bound, { workerId: 'wsl-box' })
          assert.deepStrictEqual(
            calls.map(call => call.operation),
            ['fleet.enroll'],
          )
          assert.deepStrictEqual(calls[0]?.input, { workerId: 'wsl-box' }, 'the flag reaches the operation, so the token binds')
          const line = bound.stdout.join('\n')
          assert.match(line, /^notre worker join \S+ --token \S+ --id wsl-box$/mu)
          assert.match(bound.stderr.join('\n'), /bound to wsl-box, spent by its first join; valid for \d+ s/u)
          const [url, token] = [/join (\S+) --token/u.exec(line)?.[1] ?? '', /--token (\S+)/u.exec(line)?.[1] ?? '']

          // The binding is enforced by the coordinator: another id is refused, and the id it was issued for joins.
          const stolen = yield* Effect.exit(
            Effect.scoped(runWorker({ url, token, workerId: 'other', homeDirectory: path.join(cluster.homes, 'other'), slots: 1 })),
          )
          assert.isTrue(Exit.isFailure(stolen), 'a token bound to wsl-box cannot enroll other')
          assert.include(String(stolen), 'EnrollmentDenied')
          assert.include(String(stolen), 'bound to worker wsl-box')
          const joined = yield* Deferred.make<void>()
          yield* Effect.forkScoped(
            Effect.scoped(
              runWorker({
                url,
                token,
                workerId: 'wsl-box',
                homeDirectory: path.join(cluster.homes, 'wsl-box'),
                slots: 1,
                onJoined: Deferred.succeed(joined, undefined),
              }),
            ),
          )
          yield* Deferred.await(joined)
          assert.deepStrictEqual((yield* cluster.kernel.invoke(fleetWorkers, {})).map(worker => worker.id).sort(), ['worker-1', 'wsl-box'])

          // Without the flag: the input stays empty and the line omits `--id`, because no id is bound.
          const reusable: Recorded = { stdout: [], stderr: [] }
          yield* run(reusable, {})
          assert.deepStrictEqual(calls[1]?.input, {}, 'no flag, no binding: the token stays reusable until it expires')
          const plain = reusable.stdout.join('\n')
          assert.match(plain, /^notre worker join \S+ --token \S+$/mu)
          assert.notInclude(plain, '--id')
          assert.match(reusable.stderr.join('\n'), /the token stays valid for \d+ s; run this again for a fresh one/u)
        }),
      ),
    15_000,
  )
})
