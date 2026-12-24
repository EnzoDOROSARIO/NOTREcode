/**
 * What reading one thread's settings document costs while other file work keeps Node's four file threads busy: every
 * tool call of an agent asks for its thread's approval mode, which reads that document.
 *
 *   node verification/bench/recompute/config-store-read.ts [reads=60] [jobs=8]
 *
 * On a temp home, times `reads` reads each of a document that is not there and of one that did not change, first with idle
 * file threads and then with `jobs` jobs of about 20 ms queued on them. JSON line, no timing assertion.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Fiber, FileSystem, Stdio } from 'effect'
import type { ConfigTarget } from '@notrecode/runtime-contracts/services'
import { ConfigStores } from '../../../packages/runtime/src/config-store.ts'

const at = (values: ReadonlyArray<number>, part: number) =>
  Math.round((values.toSorted((left, right) => left - right)[Math.floor(values.length * part)] ?? Number.NaN) * 1000) / 1000

/** One job on a file thread: deriving a key runs there, as reading a large file does. */
const job = Effect.gen(function* () {
  const key = yield* Effect.promise(() => crypto.subtle.importKey('raw', new TextEncoder().encode('bench'), 'PBKDF2', false, ['deriveBits']))
  yield* Effect.promise(() => crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(16), iterations: 60_000 }, key, 256))
})

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const reads = Number(args[0] ?? 60)
  const jobs = Number(args[1] ?? 8)
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-config-read-bench-' })
  const store = yield* ConfigStores.file({ home })
  const missing: ConfigTarget = { scope: 'thread', thread: 'missing' }
  const present: ConfigTarget = { scope: 'thread', thread: 'present' }
  yield* store.write(present, { approvals: { mode: 'ask' } })
  // A document changed under two seconds ago is read every time.
  yield* Effect.sleep('2500 millis')
  const timed = (target: ConfigTarget) =>
    Effect.gen(function* () {
      const samples: Array<number> = []
      for (let read = 0; read < reads; read++) {
        const start = performance.now()
        yield* store.read(target)
        samples.push(performance.now() - start)
        yield* Effect.sleep('5 millis')
      }

      return { p50Ms: at(samples, 0.5), p95Ms: at(samples, 0.95) }
    })
  const both = Effect.all({ missing: timed(missing), unchanged: timed(present) })
  const idle = yield* both
  const load = yield* Effect.forkChild(Effect.forEach(Array.from({ length: jobs }), () => Effect.forever(job), { concurrency: 'unbounded', discard: true }))
  yield* Effect.sleep('100 millis')
  const busy = yield* both
  yield* Fiber.interrupt(load)
  console.log(JSON.stringify({ reads, jobs, idle, busy }))
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

Effect.runPromise(program)
