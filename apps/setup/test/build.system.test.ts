import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const packageDirectory = `${import.meta.dirname}/..`
const repositoryRoot = `${import.meta.dirname}/../../..`

/** Run the app's own build script, keeping its exit code and output: a refusal is the subject of two tests below. */
const runBuild = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make(globalThis.process.execPath, [`${packageDirectory}/src/build.ts`, ...args], { cwd: repositoryRoot, stdin: 'ignore' }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      const code = yield* handle.exitCode
      return { code, output: stdout + stderr }
    }),
  )

/** The same, for a test that needs the build to succeed: a non-zero exit dies with the build's own words. */
const build = (args: ReadonlyArray<string> = []) =>
  Effect.flatMap(runBuild(args), result =>
    result.code === 0 ? Effect.succeed(result.output) : Effect.die(new Error(`the setup build exited ${result.code}:\n${result.output.slice(-2000)}`)),
  )

/**
 * What a release binary serves has to satisfy the bridge's own CSP (script-src 'self'): one module script by URL, no
 * inline script, no remote origin, and every referenced asset present in dist/.
 */
describe('the packaged setup app', () => {
  it.live(
    'builds an index.html that loads only same-origin files, with every asset it names on disk',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* build()
        const html = yield* fs.readFileString(path.join(packageDirectory, 'dist', 'index.html'))
        expect(html).toContain('<script type="module"')
        expect(/<script(?![^>]*src=)[^>]*>/u.test(html)).toBe(false)
        expect(/<script(?![^>]*src="\/assets\/)/u.test(html)).toBe(false)
        const references = [...html.matchAll(/(?:src|href)="([^"]+)"/gu)].map(match => match[1] ?? '')
        expect(references.length).toBeGreaterThan(0)
        expect(references.filter(reference => !reference.startsWith('/assets/'))).toEqual([])
        for (const reference of references) expect(yield* fs.exists(path.join(packageDirectory, 'dist', reference)), reference).toBe(true)
        const projection = path.join(repositoryRoot, 'docs', 'site', 'src', 'generated', 'catalog-projection.json')
        expect(yield* fs.exists(path.join(packageDirectory, 'dist', 'catalog.json'))).toBe(yield* fs.exists(projection))
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  // The page's Built-in plugins step reads dist/catalog.json; without it the release answers `mao setup --web` with a
  // notice telling a first-time user to run `docs:build` and rebuild, a step the release cannot ask for. So the release
  // build passes --require-catalog and a missing projection is a failed build, not a published page with no plugins.
  it.live(
    'refuses to build a dist without the catalog when the release requires one',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'setup-build-' })
          const result = yield* runBuild([
            '--require-catalog',
            '--catalog',
            path.join(scratch, 'catalog-projection.json'),
            '--out-dir',
            path.join(scratch, 'dist'),
          ])
          expect(result.code).not.toBe(0)
          expect(result.output).toContain('node --run docs:build')
          expect(yield* fs.exists(path.join(scratch, 'dist', 'index.html'))).toBe(false)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'copies the projection the release requires in as dist/catalog.json',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'setup-build-' })
          const projection = path.join(scratch, 'catalog-projection.json')
          yield* fs.writeFileString(projection, '{"version":1,"builtins":[]}\n')
          yield* build(['--require-catalog', '--catalog', projection, '--out-dir', path.join(scratch, 'dist')])
          expect(yield* fs.readFileString(path.join(scratch, 'dist', 'catalog.json'))).toBe('{"version":1,"builtins":[]}\n')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})
