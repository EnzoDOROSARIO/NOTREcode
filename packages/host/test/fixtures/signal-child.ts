import { Effect, Fiber, Stream } from 'effect'
import type { HostSignal } from '../../src/contracts.ts'
import { nodeHost } from '../../src/node.ts'

// Waits for one signal (argv[2], SIGTERM by default) through `onSignal`, then exits 7 through `setExitCode`: the parent
// checks both.
const signals: ReadonlyArray<HostSignal> = ['SIGINT', 'SIGTERM', 'SIGKILL', 'SIGHUP', 'SIGUSR2']
const wanted = signals.find(signal => signal === globalThis.process.argv[2]) ?? 'SIGTERM'
const program = Effect.gen(function* () {
  const signal = yield* nodeHost.onSignal(wanted).pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }))
  yield* Effect.sync(() => console.log('ready'))
  const received = yield* Fiber.join(signal)
  yield* Effect.sync(() => console.log(`received ${received._tag === 'Some' ? received.value : 'nothing'}`))
  yield* nodeHost.setExitCode(7)
})

// A signal listener does not keep Node alive; this timer does, until the program ends.
const keepAlive = setInterval(() => {}, 1 << 30)
await Effect.runPromise(program)
clearInterval(keepAlive)
