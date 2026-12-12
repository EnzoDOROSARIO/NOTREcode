import { Duration, Effect, Stream } from 'effect'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { processesFollow, processesStart } from '../src/contracts.ts'
import { installation, kernelWith, nodeCommand, script, shutdown } from '../test/harness.ts'

/**
 * What following an idle process costs: N concurrent `processes.follow` streams on one process that never writes, and the
 * CPU time this process spends carrying them. The poll interval is the plugin's own default (100 ms), so the cost is the
 * one `notre processes logs -f` pays while it waits.
 *
 *   node plugins/processes/bench/follow.ts [followers=10] [seconds=3]
 *
 * A bench, not a test: it prints one JSON line and never asserts on time. `process.cpuUsage()` covers this process only,
 * so the supervisor child's own CPU is not in the numbers.
 */

const followers = Number(process.argv[2] ?? 10)
const seconds = Number(process.argv[3] ?? 3)
const program = Effect.gen(function* () {
  const { home } = yield* installation
  const { file, directory } = yield* script('setInterval(() => {}, 1000)\n')
  const kernel = yield* kernelWith(home)
  yield* Effect.ensuring(
    Effect.gen(function* () {
      yield* kernel.invoke(processesStart, { name: 'idle', command: nodeCommand(file), cwd: directory })
      const start = performance.now()
      const cpu = process.cpuUsage()
      const results = yield* Effect.all(
        Array.from({ length: followers }, () =>
          kernel.stream(processesFollow, { name: 'idle', tail: 5 }).pipe(Stream.runCount, Effect.timeoutOption(Duration.seconds(seconds))),
        ),
        { concurrency: 'unbounded' },
      )
      const used = process.cpuUsage(cpu)
      console.log(
        JSON.stringify({
          followers,
          seconds,
          elapsedMs: performance.now() - start,
          cpuUserMs: used.user / 1000,
          cpuSystemMs: used.system / 1000,
          completed: results.length,
        }),
      )
    }),
    shutdown(kernel),
  )
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
await Effect.runPromise(program)
