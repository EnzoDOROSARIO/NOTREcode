import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const packageDirectory = `${import.meta.dirname}/..`
const repositoryRoot = `${import.meta.dirname}/../../..`

/** Run the app's own build script, failing with its output when it exits non-zero. */
const build = Effect.scoped(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make(globalThis.process.execPath, [`${packageDirectory}/src/build.ts`], { cwd: repositoryRoot, stdin: 'ignore' }),
    )
    const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
      concurrency: 2,
    })
    const code = yield* handle.exitCode
    if (code !== 0) return yield* Effect.die(new Error(`the setup build exited ${code}:\n${(stdout + stderr).slice(-2000)}`))
    return stdout
  }),
).pipe(Effect.provide(NodeServices.layer))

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
        yield* build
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
})
