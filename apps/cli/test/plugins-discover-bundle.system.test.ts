import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { DiscoverAnswer, DiscoverListing } from '@maocode/plugin-manager/cli/discover'
import { recordOutput, scratch } from './harness.ts'

/**
 * `mao plugins discover` out of the shipped bundle (`plans/work/quality-cli-2026-12-01.md`, plugin #9): an installed
 * `mao` has no checkout beside it, so the catalog projection `node --run docs:build` generates must ride inside the
 * bundle — the same way the web UI and the setup app do. The bundle here is a real `apps/cli/build.ts` run into a
 * scratch directory, invoked from outside the repository, because a source run would otherwise hide the bug: it finds
 * the checkout's own projection and never reports a missing one.
 */

const root = new URL('../../../', import.meta.url)

/** The projection `node --run docs:build` writes; gitignored, so a clean checkout has to generate it first. */
const projectionRelative = 'docs/site/src/generated/catalog-projection.json'

interface Run {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** One child process to completion, with what it printed on both streams. */
const run = (options: { readonly command: ReadonlyArray<string>; readonly cwd: string; readonly env?: Record<string, string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const [binary = 'node', ...rest] = options.command
    const child = yield* spawner.spawn(ChildProcess.make(binary, rest, { cwd: options.cwd, env: options.env ?? {}, extendEnv: true }))
    const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))], {
      concurrency: 2,
    })
    return { code: Number(yield* child.exitCode), stdout, stderr }
  })

/** The `$ …` recording line, then stdout, then the rendered `error:`/`hint:` lines when the command failed. */
const recording = (command: string, result: Run) =>
  [
    `$ ${command}`,
    ...(result.stdout.trimEnd() === '' ? [] : [result.stdout.trimEnd()]),
    ...(result.code === 0 ? [] : [`error: exit ${result.code}`, ...(result.stderr.trimEnd() === '' ? [] : [result.stderr.trimEnd()])]),
  ].join('\n')

describe('mao plugins discover from the build', () => {
  it.live(
    'reads the projection embedded in the bundle when the checkout is not beside it',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* path.fromFileUrl(root)
          const dirs = yield* scratch
          const projection = path.join(project, projectionRelative)

          // A clean checkout carries no projection: the docs build writes it before the Astro step, so an out-of-tree
          // `--out-dir` leaves this checkout's site alone while the manifest the CLI build reads appears.
          if (!(yield* fs.exists(projection))) {
            const generated = yield* run({
              command: ['node', path.join(project, 'docs/src/main.ts'), 'build', '--out-dir', path.join(dirs.root, 'docs-site')],
              cwd: project,
              env: { ASTRO_TELEMETRY_DISABLED: '1' },
            })
            assert.strictEqual(generated.code, 0, `the docs build generates the projection this test embeds:\n${generated.stderr.slice(-2000)}`)
          }
          assert.isTrue(yield* fs.exists(projection), `${projectionRelative} is what the CLI build embeds`)

          const dist = path.join(dirs.root, 'dist')
          const built = yield* run({
            command: ['node', path.join(project, 'apps/cli/build.ts'), '--no-binaries', '--no-web', '--out-dir', dist],
            cwd: project,
          })
          assert.strictEqual(built.code, 0, `the bundle builds:\n${built.stderr.slice(-2000)}`)
          // The scratch build never touches the workspace's own dist/: a test that rewrote it would break the `mao`
          // every other file runs beside it.
          const bundle = path.join(dist, 'mao.mjs')
          assert.isTrue(yield* fs.exists(bundle), `apps/cli/build.ts wrote ${bundle}`)

          // A first-time install: a home and a working directory, neither of them the repository.
          const env = { MAOCODE_HOME: dirs.home, HOME: dirs.home }
          const bundleCommand = (args: ReadonlyArray<string>) => ['node', bundle, ...args]
          const bundleRun = (args: ReadonlyArray<string>) => run({ command: bundleCommand(args), cwd: dirs.project, env })

          const one = yield* bundleRun(['plugins', 'discover', 'reviews', '--json'])
          assert.strictEqual(one.code, 0, `a bundle finds its own catalog: ${one.stderr}`)
          const answer = Schema.decodeUnknownSync(Schema.fromJsonString(DiscoverAnswer))(one.stdout)
          assert.strictEqual(answer.catalog, 'embedded', 'the answer names the embedded projection, not a checkout path')
          assert.strictEqual(answer.entry.id, 'reviews')

          const every = yield* bundleRun(['plugins', 'discover', '--json'])
          assert.strictEqual(every.code, 0, every.stderr)
          const listing = Schema.decodeUnknownSync(Schema.fromJsonString(DiscoverListing))(every.stdout)
          assert.strictEqual(listing.catalog, 'embedded')
          assert.include(
            listing.entries.map(row => row.id),
            'reviews',
            `the embedded catalog lists the built-ins: ${every.stdout.slice(0, 400)}`,
          )

          // `--catalog` still wins: an explicit path is read as a path, never silently replaced by the embedded copy.
          const explicit = yield* bundleRun(['plugins', 'discover', 'reviews', '--json', '--catalog', projection])
          assert.strictEqual(explicit.code, 0, explicit.stderr)
          assert.strictEqual(Schema.decodeUnknownSync(Schema.fromJsonString(DiscoverAnswer))(explicit.stdout).catalog, projection)

          // A missing explicit path still fails as a missing file: the embedded copy must not paper over a typo.
          const missing = yield* bundleRun(['plugins', 'discover', 'reviews', '--catalog', path.join(dirs.root, 'nope.json')])
          assert.strictEqual(missing.code, 4, 'a missing --catalog is a missing file')

          const human = yield* bundleRun(['plugins', 'discover', 'reviews'])
          assert.strictEqual(human.code, 0, human.stderr)
          assert.match(human.stdout, /^● reviews |^○ reviews /m, human.stdout)
          assert.notInclude(human.stdout, 'docs/site/src/generated', 'a bundle never prints a path under the checkout')

          // The JSON answers are what the test reads; the recording keeps their head, so the transcript stays readable
          // (the `…` cut is the artifacts/README convention for a long enumeration).
          const head = (text: string, count: number) => {
            const lines = text.trimEnd().split('\n')
            return lines.length <= count ? `${text.trimEnd()}\n` : `${lines.slice(0, count).join('\n')}\n  …\n`
          }

          yield* recordOutput({
            name: 'plugins-discover-bundle',
            command: 'mao plugins discover out of the bundle, from a home outside the checkout',
            text: `${[
              recording(bundleCommand(['plugins', 'discover', 'reviews']).join(' '), human),
              recording(`${bundleCommand(['plugins', 'discover', 'reviews', '--json']).join(' ')}   # head only`, { ...one, stdout: head(one.stdout, 3) }),
              recording(`${bundleCommand(['plugins', 'discover', 'reviews', '--json']).join(' ')} --catalog <catalog>   # head only`, {
                ...explicit,
                stdout: head(explicit.stdout, 3),
              }),
            ].join('\n\n')}\n`,
            replace: [
              [dirs.home, '<home>'],
              [dirs.project, '<project>'],
              [dist, '<dist>'],
              [projection, '<catalog>'],
            ],
          })
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // A docs build when the checkout has no projection yet, a rolldown bundle, and four bundle boots.
    420_000,
  )
})
