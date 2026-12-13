/**
 * What one `config.resolve` of a thread's setting costs through the local kernel: `agent-presets` resolves
 * `agent-presets.preset` for the thread about 20 times per scripted turn (verification/bench/recompute/session.sh).
 *
 *   node verification/bench/recompute/config-resolve.ts [calls=200]
 *
 * One runtime on a temp home, one thread; the first call is not timed. JSON line, no timing assertion.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { connectLocal } from '../../../packages/sdk/src/index.ts'

const calls = Number(process.argv[2] ?? 200)

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-config-resolve-' })
  const client = connectLocal({ home: path.join(root, 'home'), project: null, scripted: [] })
  const samples: Array<number> = []
  yield* Effect.ensuring(
    Effect.promise(async () => {
      const thread = await client.threads.create({ title: 'resolve' })
      const input = { key: 'agent-presets.preset', threadId: thread.id }
      await client.call('config.resolve', input)
      for (let call = 0; call < calls; call++) {
        const start = performance.now()
        await client.call('config.resolve', input)
        samples.push(performance.now() - start)
      }
    }),
    Effect.promise(() => client.close()),
  )
  samples.sort((left, right) => left - right)
  console.log(JSON.stringify({ calls, medianMs: Math.round((samples[Math.floor(samples.length / 2)] ?? 0) * 1000) / 1000 }))
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

Effect.runPromise(program)
