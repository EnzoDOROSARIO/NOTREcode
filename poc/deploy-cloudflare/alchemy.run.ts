import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Alchemy from 'alchemy'
import { Effect } from 'effect'

/**
 * Cloudflare profile: one async Worker routes each installation to its own `ThreadsObject` Durable Object,
 * which hosts the maocode kernel and stores threads in the object's SQLite database.
 * Alchemy bundles `src/worker.ts` itself; `src/build-worker.ts` only reproduces that bundle for local workerd tests.
 */
export const ThreadsWorker = Cloudflare.Worker('MaocodeThreads', {
  main: './src/worker.ts',
  compatibility: { date: '2026-11-01' },
  env: { THREADS: Cloudflare.DurableObject('ThreadsObject') },
})

export type ThreadsWorkerEnv = Cloudflare.InferEnv<typeof ThreadsWorker>

export default Alchemy.Stack(
  'maocode-cloudflare',
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* ThreadsWorker
    return { url: worker.url }
  }),
)
