import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** `node docs/src/main.ts check [...args]`: its exit code and output. */
const check = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const main = path.join(import.meta.dirname, '..', 'src', 'main.ts')
      const handle = yield* spawner.spawn(ChildProcess.make(host.execPath, [main, 'check', ...args], { stdin: 'ignore' }))
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      return { code: yield* handle.exitCode, stdout, stderr }
    }),
  )

describe('docs:check', () => {
  // Nine `mao` boots (a default `plugins list`, then the registry, tools, exposure, commands, settings, plugins and profiles
  // with every built-in on) in parallel: seconds.
  it.live(
    'the committed reference and catalog match what the registry generates, every built-in has a catalog page, every link resolves',
    () =>
      Effect.gen(function* () {
        const result = yield* check([])
        assert.strictEqual(result.code, 0, `${result.stdout}\n${result.stderr}`)
        assert.match(result.stdout, /docs are current: 4 reference files, \d+ catalog pages, \d+ pages render/u)
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )

  // The same boots as above, against a copy of docs/reference with one stale page.
  it.live(
    'fails on a stale reference page and names the file and the command that fixes it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const reference = path.join(import.meta.dirname, '..', 'reference')
        const copy = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-docs-stale-' })
        for (const file of yield* fs.readDirectory(reference)) yield* fs.copyFile(path.join(reference, file), path.join(copy, file))
        const config = path.join(copy, 'config.md')
        yield* fs.writeFileString(config, `${yield* fs.readFileString(config)}\nhand edit\n`)
        const result = yield* check(['--reference-dir', copy])
        assert.strictEqual(result.code, 1, result.stdout)
        assert.match(result.stderr, /stale: (?:\S+, )*docs\/reference\/config\.md/u)
        assert.include(result.stderr, 'Run pnpm run docs:build')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )
})
