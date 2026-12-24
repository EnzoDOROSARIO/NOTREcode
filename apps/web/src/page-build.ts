import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { testOwnerVariable } from '@notrecode/host/test-owner'
import { Clock, Config, Console, Effect, FileSystem, Option, Path } from 'effect'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { BuildInputs } from './build-inputs.ts'
import { PageStore } from './page-store.ts'

const packageDirectory = `${import.meta.dirname}/..`

/**
 * The production build of this tree's page, from the machine's store when any checkout already built the same inputs:
 * `<cache>/web-pages/<name>`, written under a temporary name and renamed whole, then only read. A build is found by what
 * it read (`BuildInputs`), not by commit, so an edit no page module sees keeps the page. The test run that asked holds it
 * (`PageStore`) before its path is known to anyone. Prints `PAGE <directory>`.
 */
const pageBuild = Effect.fn('page build')(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(packageDirectory, '../..')
  const cache = yield* Config.String('NOTRECODE_CACHE_DIR').pipe(
    Config.orElse(() => Config.String('HOME').pipe(Config.map(home => path.join(home, '.cache', 'notrecode')))),
  )
  const store = path.join(cache, 'web-pages')
  yield* fs.makeDirectory(store, { recursive: true })
  const owner = yield* Config.option(Config.Int(testOwnerVariable)).pipe(Effect.orElseSucceed(() => Option.none<number>()))
  const holdFor = (directory: string) => (Option.isSome(owner) ? PageStore.hold({ directory, pid: owner.value }) : Effect.void)
  const builds = (yield* fs.readDirectory(store)).filter(name => !name.startsWith('.'))
  const found = yield* Effect.findFirst(builds, name => BuildInputs.current({ root, outDir: path.join(store, name) }))
  if (Option.isSome(found)) {
    const hit = path.join(store, found.value)
    const now = yield* Clock.currentTimeMillis
    yield* fs.utimes(hit, Math.floor(now / 1000), Math.floor(now / 1000)).pipe(Effect.ignore)
    yield* holdFor(hit)
    // Another checkout's clean-up may have taken it just before: then it is built again.
    if (yield* fs.exists(path.join(hit, 'index.html'))) return hit
  }

  const name = WallClock.randomId()
  const staging = path.join(store, `.${name}`)
  const { buildWeb } = yield* Effect.promise(() => import('./build.ts'))
  return yield* Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis
    const files = yield* buildWeb({ write: true, outDir: staging, minify: false })
    const moduleIds = files.flatMap(file => (file.kind === 'chunk' ? file.modules.map(module => module.id) : []))
    yield* BuildInputs.record({ root, outDir: staging, moduleIds, unchangedSince: started })
    yield* holdFor(staging)
    yield* fs.rename(staging, path.join(store, name))
    yield* PageStore.prune({ store, made: name })

    return path.join(store, name)
  }).pipe(Effect.onError(() => fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore)))
})

if (import.meta.main) {
  pageBuild().pipe(
    Effect.flatMap(directory => Console.log(`PAGE ${directory}`)),
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  )
}
