import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Duration, Effect, FileSystem, Option, Path, Schedule, Schema } from 'effect'
import { ProcessesError, processesList, processesShutdown } from '../src/contracts.ts'
import { processPaths, WireResponse } from '../src/protocol.ts'
import { installation, kernelWith } from './harness.ts'

/** The wire carries the domain error as JSON; the client decodes it with the same schema (`decodeFailure`). */
const errorDecoder = Schema.decodeUnknownOption(Schema.fromJsonString(ProcessesError))
const responseDecoder = Schema.decodeUnknownOption(Schema.fromJsonString(WireResponse))

/**
 * Waits for a file the supervisor writes, polling a real directory: the signal is the file itself, never a fixed
 * sleep. Returns `false` when the deadline passes, so a supervisor that never answers fails the assertion below
 * instead of hanging the test.
 */
const waitForFile = (file: string, timeoutMs: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.exists(file).pipe(
      Effect.orElseSucceed(() => false),
      Effect.repeat({ until: (found: boolean) => found, schedule: Schedule.spaced(Duration.millis(25)), times: Math.ceil(timeoutMs / 25) }),
    )
  })

/**
 * A request the supervisor cannot decode is still one somebody waits on: the file protocol answers every request it
 * takes out of the control directory, so a corrupt or foreign request must come back as `{ ok: false }` rather than
 * leave the caller polling until its deadline.
 */
describe('processes supervisor control requests', () => {
  it.live(
    'answers a malformed control request with an error reply instead of leaving the caller waiting',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            // Any call spawns the supervisor; listing needs no process, so this test starts none.
            yield* kernel.invoke(processesList, {})
            const paths = processPaths(path, home)
            const id = 'malformed-request'
            yield* fs.writeFileString(paths.request(id), '{ this is not a control request')
            assert.isTrue(yield* waitForFile(paths.response(id), 3_000), 'the supervisor never answered the request it took')
            const text = yield* fs.readFileString(paths.response(id))
            const response = Option.getOrThrowWith(responseDecoder(text), () => new Error(`unreadable supervisor reply: ${text}`))
            assert.strictEqual(response.id, id)
            assert.isFalse(response.ok)
            const error = Option.getOrThrowWith(errorDecoder(response.error ?? ''), () => new Error(`unreadable supervisor error: ${response.error}`))
            assert.strictEqual(error._tag, 'ProcessRequestInvalid')
            assert.isAbove(error.message.length, 0)
            assert.isAbove(error.hint.length, 0)
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
