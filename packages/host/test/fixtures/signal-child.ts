import { Effect, Fiber, Stream } from 'effect'
import { nodeHost } from '../../src/node.ts'

// Waits for one SIGTERM through `onSignal`, then exits 7 through `setExitCode`: the parent checks both.
const program = Effect.gen(function* () {
  const signal = yield* nodeHost.onSignal('SIGTERM').pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }))
  yield* Effect.sync(() => console.log('ready'))
  const received = yield* Fiber.join(signal)
  yield* Effect.sync(() => console.log(`received ${received._tag === 'Some' ? received.value : 'nothing'}`))
  yield* nodeHost.setExitCode(7)
})

// A signal listener does not keep Node alive; this timer does, until the program ends.
const keepAlive = setInterval(() => {}, 1 << 30)
await Effect.runPromise(program)
clearInterval(keepAlive)
