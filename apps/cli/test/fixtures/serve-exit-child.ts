import { Config, Console, Effect } from 'effect'
import { ServeExit } from '../../src/serve-exit.ts'

/**
 * A server's stop in its own process, for `serve-exit.system.test.ts`: `SERVE_EXIT_TEARDOWN=stuck` holds a drive whose
 * teardown never ends, `clean` one that ends at once. The grace comes from `NOTRECODE_SERVE_EXIT_GRACE_MS`.
 */
const program = Effect.gen(function* () {
  const teardown = yield* Config.String('SERVE_EXIT_TEARDOWN')
  const grace = yield* ServeExit.grace
  yield* ServeExit.bounded({
    grace,
    report: line => Console.error(line),
    serving: exit =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() => (teardown === 'stuck' ? Effect.never : Effect.void))
          yield* exit.arm(Effect.succeed(['run-held']))
          yield* Console.log('stopped')
        }),
      ),
  })
})

Effect.runFork(program)
