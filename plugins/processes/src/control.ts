import { Clock, Duration, Effect, FileSystem, Option, Schema } from 'effect'
import { ProcessControlFailure } from './contracts.ts'
import { type PingInfo, PingInfo as PingInfoSchema, type ProcessPaths, Registration, type WireRequest, WireResponse } from './protocol.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

const registrationDecoder = Schema.decodeUnknownOption(Schema.fromJsonString(Registration))
const lockDecoder = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ pid: Schema.Int })))
const responseDecoder = Schema.decodeUnknownOption(Schema.fromJsonString(WireResponse))
const pingDecoder = Schema.decodeUnknownOption(Schema.fromJsonString(PingInfoSchema))

const controlFailure = (operation: string, message: string) =>
  new ProcessControlFailure({
    operation,
    message,
    hint: 'The supervisor may have crashed or been upgraded under a running plugin. Retry; if it keeps failing, run processes.shutdown and start the process again.',
  })

interface ExchangeOptions {
  /** How long to wait for the response file before reporting the supervisor as unresponsive. */
  readonly timeoutMs: number
  readonly pollMs?: number
}

export interface SupervisorControl {
  /** `undefined` when the file is missing or is not a complete registration: a supervisor mid-write looks the same. */
  readonly registration: Effect.Effect<typeof Registration.Type | undefined>
  readonly lockedPid: Effect.Effect<number | undefined>
  /** Writes a file the next reader cannot see half-written, then renames it into place. */
  readonly writeAtomic: (pending: string, target: string, content: string) => Effect.Effect<void, { readonly message: string }>
  /**
   * Sends one request through the control directory and waits for its response file. Files, not a socket: no port or
   * credential is involved, and the supervisor can restart between a write and its answer. The wait is bounded, and
   * both files are removed afterwards so the directory does not grow when a caller gives up.
   */
  readonly exchange: (
    request: { readonly op: WireRequest['op']; readonly input: unknown },
    options: ExchangeOptions,
  ) => Effect.Effect<WireResponse, ProcessControlFailure>
  /** The supervisor's answer to `ping`, or `undefined` when nothing reachable answers. */
  readonly ping: (timeoutMs?: number) => Effect.Effect<PingInfo | undefined>
}

/** The control-directory protocol for one installation, over the filesystem the caller already has. */
export const supervisorControl = (fs: FileSystem.FileSystem, paths: ProcessPaths): SupervisorControl => {
  const registration = Effect.gen(function* () {
    if (!(yield* fs.exists(paths.registration).pipe(Effect.orElseSucceed(() => false)))) return undefined
    const text = yield* fs.readFileString(paths.registration).pipe(Effect.orElseSucceed(() => ''))

    return Option.getOrUndefined(registrationDecoder(text))
  })

  const lockedPid = Effect.gen(function* () {
    if (!(yield* fs.exists(paths.lock).pipe(Effect.orElseSucceed(() => false)))) return undefined
    const text = yield* fs.readFileString(paths.lock).pipe(Effect.orElseSucceed(() => ''))

    return Option.match(lockDecoder(text), { onNone: () => undefined, onSome: lock => lock.pid })
  })

  const writeAtomic = (pending: string, target: string, content: string) =>
    Effect.gen(function* () {
      yield* fs.writeFileString(pending, content)
      yield* fs.rename(pending, target)
    })

  const exchange: SupervisorControl['exchange'] = (request, options) =>
    Effect.gen(function* () {
      const id = WallClock.randomId()
      const requestPath = paths.request(id)
      const responsePath = paths.response(id)
      const pollMs = options.pollMs ?? 15
      const deadline = (yield* Clock.currentTimeMillis) + options.timeoutMs
      const cleanup = Effect.all([fs.remove(requestPath, { force: true }), fs.remove(responsePath, { force: true })], { discard: true }).pipe(Effect.ignore)
      const wait = (): Effect.Effect<WireResponse, ProcessControlFailure> =>
        Effect.gen(function* () {
          if (yield* fs.exists(responsePath).pipe(Effect.orElseSucceed(() => false))) {
            const text = yield* fs.readFileString(responsePath).pipe(Effect.orElseSucceed(() => ''))
            return yield* Option.match(responseDecoder(text), {
              onNone: () => controlFailure(request.op, 'could not read the supervisor response'),
              onSome: response => Effect.succeed(response),
            })
          }
          if ((yield* Clock.currentTimeMillis) >= deadline)
            return yield* controlFailure(request.op, `the supervisor did not answer within ${options.timeoutMs} ms`)
          yield* Effect.sleep(Duration.millis(pollMs))
          return yield* wait()
        })
      return yield* Effect.ensuring(
        Effect.gen(function* () {
          const body = JSON.stringify({ id, op: request.op, input: JSON.stringify(request.input) } satisfies WireRequest)
          yield* writeAtomic(paths.pendingRequest(id), requestPath, body).pipe(
            Effect.mapError(error => controlFailure(request.op, `could not write the request: ${error.message}`)),
          )
          return yield* wait()
        }),
        cleanup,
      )
    })

  const ping = (timeoutMs = 1_000) =>
    exchange({ op: 'ping', input: {} }, { timeoutMs }).pipe(
      Effect.flatMap(response => {
        if (!response.ok || response.value === undefined) return Effect.succeed(undefined)
        return Effect.succeed(Option.getOrUndefined(pingDecoder(response.value)))
      }),
      Effect.orElseSucceed((): PingInfo | undefined => undefined),
    )

  return { registration, lockedPid, writeAtomic, exchange, ping }
}
