import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** `node docs/src/main.ts <mode> [...args]`: its exit code and output. */
const run = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const main = path.join(import.meta.dirname, '..', 'src', 'main.ts')
      const handle = yield* spawner.spawn(ChildProcess.make(host.execPath, [main, ...args], { stdin: 'ignore' }))
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })

      return { code: yield* handle.exitCode, stdout, stderr }
    }),
  )

describe('docs:check', () => {
  // Nine `notre` boots (a default `plugins list`, then the registry, tools, exposure, commands, settings, plugins and profiles
  // with every built-in on) in parallel: seconds.
  it.live(
    'generates the reference, the catalog pages and every link from the registry, with no page checked in to diff',
    () =>
      Effect.gen(function* () {
        const result = yield* run(['check'])
        assert.strictEqual(result.code, 0, `${result.stdout}\n${result.stderr}`)
        assert.match(result.stdout, /docs are current: 3 reference pages generated from the registry, \d+ catalog pages, \d+ pages render/u)
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )

  // The reference pages are gitignored (`docs/reference/*.md`): a hand edit in a checkout is not a diff to report, it is a
  // page the next build rewrites. The sources still have to generate cleanly, which the run above proves.
  it.live(
    'ignores a hand edit to a gitignored reference page instead of failing on a diff nobody commits',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const copy = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-docs-stale-' })
        const generated = yield* run(['reference', '--reference-dir', copy])
        assert.strictEqual(generated.code, 0, `${generated.stdout}\n${generated.stderr}`)
        const config = path.join(copy, 'config.md')
        yield* fs.writeFileString(config, `${yield* fs.readFileString(config)}\nhand edit\n`)
        const result = yield* run(['check', '--reference-dir', copy])
        assert.strictEqual(result.code, 0, `${result.stdout}\n${result.stderr}`)
        assert.match(result.stdout, /docs are current: 3 reference pages generated/u)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )
})
