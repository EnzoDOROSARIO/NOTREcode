import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Schema, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type Ended, runProgram } from '../../tooling/vitest/run-program.ts'
import { CatalogProjection as CatalogProjectionSchema } from '../src/catalog-projection.ts'
import type { CatalogData } from '../src/catalog.ts'
import { program } from '../src/main.ts'

/**
 * The two cases that run the real generator, split out of `catalog-projection.test.ts` (2026-12-08): they generate
 * the manifests twice, so the file is 167 recorded seconds (`results.json`, 84acee08) — over the
 * gate's 90 s per-file cap, and main-check's whole unit project runs it after every push. The pure projection cases stay
 * in `catalog-projection.test.ts`, under the cap, so a landing that changes the catalog sources still runs them.
 *
 * A fresh generation of the manifests the docs site is built from: `node docs/src/main.ts manifests --out-dir <tmp>` runs
 * the registry, the catalog checks and the page generation, and writes the manifests (never the Astro site, which
 * docs/test/build-deterministic.system.test.ts and site.system.test.ts build). A temporary directory keeps two test files
 * and two runs from sharing a tree, and proves the manifest this checkout writes, not one an earlier commit left in the
 * gitignored `docs/site/src/generated/`.
 */
interface Manifests {
  readonly projection: string
  readonly catalog: string
}

/** One way to run the generator into `out`. */
type Generate = (out: string) => Effect.Effect<Ended, unknown, ChildProcessSpawner.ChildProcessSpawner | Path.Path | Scope.Scope>

const env = { ASTRO_TELEMETRY_DISABLED: '1' }

/** The command itself. */
const started =
  (repo: string): Generate =>
  out =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make(host.execPath, [path.join(repo, 'docs/src/main.ts'), 'manifests', '--out-dir', out], {
          cwd: repo,
          stdin: 'ignore',
          env,
          extendEnv: true,
        }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })

      return { code: Number(yield* handle.exitCode), stdout, stderr }
    })

/** The same program in this process; the installation it reads is still a boot of its own, in a process of its own. */
const inProcess =
  (repo: string): Generate =>
  out =>
    runProgram(program, { args: ['manifests', '--out-dir', out], cwd: repo, env })

const runManifests = (repo: string, generate: Generate) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const out = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-docs-manifests-' })
      const { code, stdout, stderr } = yield* generate(out)
      if (code !== 0) return yield* Effect.die(new Error(`node docs/src/main.ts manifests exited ${code}:\n${`${stdout}\n${stderr}`.slice(-2000)}`))
      const built = path.join(out, 'src', 'generated')
      const manifests: Manifests = {
        projection: yield* fs.readFileString(path.join(built, 'catalog-projection.json')),
        catalog: yield* fs.readFileString(path.join(built, 'catalog.json')),
      }
      // Mode `manifests` writes the three manifests and nothing else: no `dist`, no media tree. The site is built and served
      // by docs/test/build-deterministic.system.test.ts and docs/test/site.system.test.ts, never by the unit project.
      for (const entry of ['dist', 'public']) assert.isFalse(yield* fs.exists(path.join(out, entry)), `manifests mode writes no ${entry}/`)

      return manifests
    }),
  )

/** Two fresh generations of this file, side by side, so the two cases pay for them once between them. */
let runs: readonly [Manifests, Manifests] | undefined
const twoRuns = (repo: string) =>
  Effect.gen(function* () {
    runs ??= yield* Effect.all([runManifests(repo, started(repo)), runManifests(repo, inProcess(repo))], { concurrency: 2 })

    return runs
  })

describe('catalog projection generator', () => {
  it.live(
    'the real docs catalog is complete: every entry has its page, use cases, a projectable manifest and present artifacts',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repo = path.resolve(import.meta.dirname, '..', '..')
        const [generated] = yield* twoRuns(repo)
        const projection = yield* Schema.decodeUnknownEffect(CatalogProjectionSchema)(JSON.parse(generated.projection))
        // SAFETY: the generator writes catalog.json from Catalog.data, so it holds exactly CatalogData.
        const catalog = JSON.parse(generated.catalog) as CatalogData
        // A generated manifest older than the shape it decodes with is a stale export: rebuild it, never hand-edit it.
        assert.strictEqual(projection.version, 1, 'run node docs/src/main.ts build after appending catalog-projection.json')
        assert.strictEqual(projection.entries.length, catalog.plugins.length, 'one projection entry per built-in')
        assert.isAbove(catalog.plugins.length, 50, 'the registry lists the built-ins')
        for (const entry of catalog.plugins) {
          const projected = projection.entries.find(candidate => candidate.id === entry.id)
          assert.isDefined(projected, `${entry.id} is projected`)
          if (projected === undefined) continue
          assert.isString(projected.pitch, `${entry.id} has a pitch`)
          assert.isNotEmpty(projected.useCases, `${entry.id} has use cases`)
          assert.isString(projected.readme, `${entry.id} names its README`)
          assert.isFalse(projected.missing.includes('description'), `${entry.id} is described`)
        }
        for (const media of projection.media) {
          assert.isTrue(yield* fs.exists(path.join(repo, media.path)), `${media.path} exists`)
          assert.isAbove(media.bytes, 0)
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    // The first case pays for both runs, each a boot of every built-in in a subprocess: seconds here, minutes when a
    // shard's other workers hold the cores. A subprocess has no clock to fake.
    300_000,
  )

  // Two generator runs, neither of them an Astro build: the registry boots and the pages generate, `dist` never moves.
  // One is the real command, the other the same program in this process; each boots an installation of its own.
  it.live(
    'the generator writes the manifest deterministically: two fresh runs of the same checkout write the same bytes',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path
          const repo = path.resolve(import.meta.dirname, '..', '..')
          const [before, after] = yield* twoRuns(repo)
          assert.match(before.projection, /^\{\n {2}"version": 1,/u)
          assert.strictEqual(after.projection, before.projection)
          assert.strictEqual(after.catalog, before.catalog)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    300_000,
  )
})
