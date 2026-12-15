/**
 * What `config.get` costs through the local kernel in a project, alone and as the page asks it: a burst of calls for
 * different keys at once (each web part reads its own setting).
 *
 *   node verification/bench/recompute/config-get.ts [project=.] [runs=20] [burst=8]
 *
 * One runtime on a temp home with `project` as its project; the first call is not timed. JSON line, no timing assertion.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { connectLocal } from '../../../packages/sdk/src/index.ts'

const project = globalThis.process.argv[2] ?? '.'
const runs = Number(globalThis.process.argv[3] ?? 20)
const burst = Number(globalThis.process.argv[4] ?? 8)
const keys = [
  'web.theme',
  'models.fallbacks',
  'agent-presets.preset',
  'reviews.mode',
  'spaces.mediaLimit',
  'portals.maxTtl',
  'ai-accounts.chips',
  'ai-accounts.bar',
]

const median = (values: Array<number>) => Math.round((values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)] ?? 0) * 100) / 100

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-config-get-' })
  const client = connectLocal({ home: path.join(root, 'home'), project: path.resolve(project), scripted: [], config: true })
  const one: Array<number> = []
  const many: Array<number> = []
  yield* Effect.ensuring(
    Effect.promise(async () => {
      const get = (key: string) =>
        client.call('config.get', { key }).catch((error: unknown) => {
          if (key === 'web.theme') console.error(String(error))
          return undefined
        })
      await get('web.theme')
      for (let run = 0; run < runs; run++) {
        const start = performance.now()
        await get('web.theme')
        one.push(performance.now() - start)
      }
      for (let run = 0; run < runs; run++) {
        const start = performance.now()
        await Promise.all(Array.from({ length: burst }, (_, index) => get(keys[index % keys.length] ?? 'web.theme')))
        many.push(performance.now() - start)
      }
    }),
    Effect.promise(() => client.close()),
  )
  console.log(JSON.stringify({ runs, burst, oneMedianMs: median(one), burstMedianMs: median(many) }))
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

Effect.runPromise(program)
